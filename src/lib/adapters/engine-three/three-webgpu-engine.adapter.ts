import * as THREE from 'three';
import { SpriteNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { float, instancedBufferAttribute, uniform, uv } from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { SPZLoader } from 'three/addons/loaders/SPZLoader.js';
import { SPLATLoader } from 'three/addons/loaders/SPLATLoader.js';
import { KSPLATLoader } from 'three/addons/loaders/KSPLATLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { PLYExporter } from 'three/addons/exporters/PLYExporter.js';
import type { EditorHost } from '$lib/adapters/editor/viewport';
import type { GeneratedMesh } from '$lib/core/domain/neural-jobs';
import type { ExportFormat, SceneStats } from '$lib/core/domain/mode';
import type { LoadAssetInput, SceneEnginePort } from '$lib/ports/scene-engine.port';
import {
	buildDepthSplats,
	buildHeightfieldMesh,
	computeLuminanceDepth,
	jointBilateralFilter,
	type DepthSplatBuffers
} from '$lib/core/geometry/depth-to-mesh';
import { decodeDotSplat, encodeDotSplat, encodePlyPoints } from '$lib/core/geometry/splat-codec';
export type PrimitiveKind = 'cube' | 'sphere' | 'cylinder' | 'torus' | 'plane';
const WAKE_EVENTS = ['pointerdown', 'pointerup', 'click', 'wheel', 'keydown', 'keyup', 'input', 'change'] as const;

export class ThreeWebGPUEngineAdapter implements SceneEnginePort {
	private renderer: WebGPURenderer | null = null;
	private scene = new THREE.Scene();
	private camera = new THREE.PerspectiveCamera(45, 1, 0.05, 500);
	private controls: OrbitControls | null = null;
	private ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
	private orthoOn = false;
	private studioLights: THREE.Object3D[] = [];
	private countsDirty = false;
	private readonly splatSize = uniform(0.035);
	private readonly splatOpacity = uniform(0.95);
	private grid: THREE.GridHelper | null = null;
	private modelRoot = new THREE.Group();
	private currentSplats: DepthSplatBuffers | null = null;
	private mixer: THREE.AnimationMixer | null = null;
	private clips: THREE.AnimationClip[] = [];
	private resizeObserver: ResizeObserver | null = null;
	private statsListeners = new Set<(stats: SceneStats) => void>();
	private backend: 'webgpu' | 'webgl2' | 'initializing' = 'initializing';
	private rafId: number | null = null;
	private paused = false;
	private wireframe = false;
	private lastFrame = 0;
	/** Até quando desenhar; cena parada não gasta GPU nem bateria. */
	private awakeUntil = 0;
	private resting = true;
	private readonly wake = (): void => this.invalidate();
	private readonly wakeOnHover = (e: PointerEvent): void => {
		if (e.buttons || e.target === this.renderer?.domElement) this.invalidate();
	};
	private frameCount = 0;
	private fps = 0;
	private container: HTMLElement | null = null;
	private currentStats: SceneStats = {
		triangles: 0,
		vertices: 0,
		splats: 0,
		drawCalls: 0,
		backend: 'initializing',
		fps: 0
	};

	async mount(container: HTMLElement): Promise<'webgpu' | 'webgl2'> {
		this.container = container;
		this.scene.background = new THREE.Color('#0f1115');
		this.camera.position.set(5, 4, 9);

		const renderer = new WebGPURenderer({ antialias: true });
		renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
		renderer.toneMapping = THREE.ACESFilmicToneMapping;
		renderer.toneMappingExposure = 1.1;
		await renderer.init();

		const isWebGpu = Boolean((renderer.backend as { isWebGPUBackend?: boolean })?.isWebGPUBackend);
		this.backend = isWebGpu ? 'webgpu' : 'webgl2';
		this.renderer = renderer;

		const width = Math.max(container.clientWidth, 1);
		const height = Math.max(container.clientHeight, 1);
		renderer.setSize(width, height, false);
		renderer.domElement.style.width = '100%';
		renderer.domElement.style.height = '100%';
		renderer.domElement.style.display = 'block';
		container.appendChild(renderer.domElement);

		this.camera.aspect = width / height;
		this.camera.updateProjectionMatrix();

		const controls = new OrbitControls(this.camera, renderer.domElement);
		controls.enableDamping = true;
		controls.dampingFactor = 0.06;
		controls.target.set(0, 1, 0);
		controls.update();
		this.controls = controls;

		// Iluminação de estúdio
		const hemi = new THREE.HemisphereLight('#d6e4ff', '#1e222b', 1.45);
		this.scene.add(hemi);

		const key = new THREE.DirectionalLight('#fff6e8', 2.4);
		key.position.set(8, 12, 6);
		this.scene.add(key);

		const rim = new THREE.DirectionalLight('#78a6ff', 1.15);
		rim.position.set(-8, 6, -10);
		this.scene.add(rim);
		this.studioLights = [hemi, key, rim];

		const grid = new THREE.GridHelper(24, 24, '#384152', '#232833');
		this.scene.add(grid);
		this.grid = grid;

		this.scene.add(this.modelRoot);

		this.resizeObserver = new ResizeObserver(() => this.handleResize());
		this.resizeObserver.observe(container);

		// Todo ajuste na tela começa por um destes eventos; o que é assíncrono chama invalidate()
		for (const type of WAKE_EVENTS) window.addEventListener(type, this.wake, { capture: true, passive: true });
		window.addEventListener('pointermove', this.wakeOnHover, { capture: true, passive: true });
		document.addEventListener('visibilitychange', this.wake);

		this.currentStats.backend = this.backend;
		this.emitStats();
		this.startLoop();
		return this.backend;
	}

	get domElement(): HTMLCanvasElement | null {
		return this.renderer?.domElement ?? null;
	}

	/** Pede para redesenhar; a folga cobre recursos que ficam prontos um pouco depois. */
	invalidate(): void {
		this.awakeUntil = performance.now() + 400;
	}

	private handleResize(): void {
		if (!this.container || !this.renderer) return;
		const w = Math.max(this.container.clientWidth, 1);
		const h = Math.max(this.container.clientHeight, 1);
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
		this.ortho.left = this.ortho.bottom * (w / h);
		this.ortho.right = this.ortho.top * (w / h);
		this.ortho.updateProjectionMatrix();
		this.renderer.setSize(w, h, false);
		// setSize apaga o canvas; sem redesenhar aqui ele pisca, ou fica vazio enquanto a IA pausa o desenho
		this.renderer.render(this.scene, this.activeCamera);
	}

	private get activeCamera(): THREE.PerspectiveCamera | THREE.OrthographicCamera {
		return this.orthoOn ? this.ortho : this.camera;
	}

	/** O que o editor precisa da engine para desenhar na mesma cena. */
	editorHost(): EditorHost {
		return {
			scene: this.scene,
			root: this.modelRoot,
			renderer: this.renderer!,
			controls: this.controls!,
			studioLights: this.studioLights,
			camera: () => this.activeCamera,
			setOrtho: (on) => this.setOrtho(on),
			refresh: () => {
				this.countsDirty = true;
				this.invalidate();
			},
			redraw: () => this.invalidate()
		};
	}

	/** Troca de projeção mantendo o enquadramento. */
	private setOrtho(on: boolean): void {
		if (!this.controls || on === this.orthoOn) return;
		const target = this.controls.target;
		const half = Math.tan((this.camera.fov * Math.PI) / 360);
		if (on) {
			const h = half * this.camera.position.distanceTo(target);
			this.ortho.top = h;
			this.ortho.bottom = -h;
			this.ortho.left = -h * this.camera.aspect;
			this.ortho.right = h * this.camera.aspect;
			this.ortho.zoom = 1;
			this.ortho.position.copy(this.camera.position);
		} else {
			const dir = this.ortho.position.clone().sub(target).normalize();
			this.camera.position.copy(target).addScaledVector(dir, this.ortho.top / this.ortho.zoom / half);
		}
		this.orthoOn = on;
		this.activeCamera.updateProjectionMatrix();
		this.controls.object = this.activeCamera;
		this.controls.update();
	}

	/** Para de desenhar (mantém o último quadro) enquanto a IA usa a GPU e a memória. */
	setPaused(paused: boolean): void {
		this.paused = paused;
		this.invalidate();
	}

	private startLoop(): void {
		this.lastFrame = performance.now();
		let prev = this.lastFrame;
		const tick = (now: number) => {
			if (!this.renderer) return;
			this.rafId = requestAnimationFrame(tick);
			if (document.hidden || this.paused) return;

			const dt = Math.min((now - prev) / 1000, 0.1);
			prev = now;

			if (this.mixer) this.mixer.update(dt);
			if (this.controls?.update() || this.mixer) this.invalidate();
			if (now > this.awakeUntil) {
				this.resting = true;
				if (this.countsDirty) this.refreshCounts();
				return;
			}
			if (this.resting) {
				// O tempo parado não entra na conta de quadros por segundo
				this.resting = false;
				this.lastFrame = now;
				this.frameCount = 0;
			}
			this.renderer.render(this.scene, this.activeCamera);

			this.frameCount++;
			const elapsed = now - this.lastFrame;
			if (elapsed >= 500) {
				this.fps = Math.round((this.frameCount * 1000) / elapsed);
				this.frameCount = 0;
				this.lastFrame = now;
				this.currentStats.fps = this.fps;
				this.currentStats.drawCalls = this.renderer.info.render.calls ?? 0;
				if (this.countsDirty) this.refreshCounts();
				else this.emitStats();
			}
		};
		this.rafId = requestAnimationFrame(tick);
	}

	private clearModel(): void {
		this.currentSplats = null;
		this.mixer?.stopAllAction();
		this.mixer = null;
		this.clips = [];

		// O editor cuida da própria limpeza
		this.modelRoot.getObjectByName('editor')?.removeFromParent();
		this.modelRoot.traverse((obj) => {
			if (obj instanceof THREE.Mesh || obj instanceof THREE.Points) {
				obj.geometry?.dispose();
				const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
				for (const mat of mats) {
					if (!mat) continue;
					for (const value of Object.values(mat)) {
						if (value instanceof THREE.Texture) value.dispose();
					}
					mat.dispose();
				}
			}
		});
		this.modelRoot.clear();
		this.modelRoot.position.set(0, 0, 0);
		this.modelRoot.rotation.set(0, 0, 0);
		this.modelRoot.scale.set(1, 1, 1);
	}

	private fitCameraToObject(object: THREE.Object3D): void {
		const box = new THREE.Box3().setFromObject(object);
		if (box.isEmpty()) return;
		const size = box.getSize(new THREE.Vector3());
		const center = box.getCenter(new THREE.Vector3());

		object.position.sub(center);
		object.position.y += size.y / 2;

		const maxDim = Math.max(size.x, size.y, size.z, 0.5);
		const dist = maxDim * 1.9;
		this.camera.position.set(dist * 0.8, maxDim * 0.75, dist);
		if (this.controls) {
			this.controls.target.set(0, size.y * 0.45, 0);
			this.controls.maxDistance = Math.max(maxDim * 10, 25);
			this.controls.update();
		}
	}

	/** Troca o que está carregado pelo conteúdo do editor. */
	handOver(): THREE.Group {
		this.clearModel();
		return this.modelRoot;
	}

	get root(): THREE.Group {
		return this.modelRoot;
	}

	/** Raiz com a animação desfeita, na pose em que o arquivo foi salvo. */
	restRoot(): THREE.Group {
		this.mixer?.stopAllAction();
		this.modelRoot.updateMatrixWorld(true);
		return this.modelRoot;
	}

	get animations(): readonly THREE.AnimationClip[] {
		return this.clips;
	}

	private refreshCounts(): { vertices: number; triangles: number; splats: number } {
		this.invalidate();
		this.countsDirty = false;
		let vertices = 0;
		let triangles = 0;
		let splats = 0;
		this.modelRoot.traverse((child) => {
			// Nomes com ponto são contornos e ajudas do editor
			if (child.name.startsWith('.')) return;
			if (child instanceof THREE.Mesh) {
				const geo = child.geometry as THREE.BufferGeometry;
				const pos = geo.getAttribute('position');
				if (pos) vertices += pos.count;
				if (geo.index) triangles += geo.index.count / 3;
				else if (pos) triangles += pos.count / 3;
			} else if (child instanceof THREE.Points) {
				const pos = child.geometry.getAttribute('position');
				if (pos) splats += pos.count;
			}
		});
		const counts = {
			vertices: Math.round(vertices),
			triangles: Math.round(triangles),
			splats: Math.round(splats)
		};
		this.currentStats = {
			...this.currentStats,
			...counts,
			backend: this.backend
		};
		this.emitStats();
		return counts;
	}

	private getPrimaryMesh(): THREE.Mesh | null {
		let found: THREE.Mesh | null = null;
		this.modelRoot.traverse((child) => {
			if (!found && child instanceof THREE.Mesh) found = child;
		});
		return found;
	}

	private buildPointsFromSplats(splats: DepthSplatBuffers, pointSize = 0.035): THREE.Points {
		const geo = new THREE.BufferGeometry();
		geo.setAttribute('position', new THREE.BufferAttribute(splats.positions.slice(), 3));
		const rgb = new Float32Array(splats.count * 3);
		for (let i = 0; i < splats.count; i++) {
			rgb[i * 3] = (splats.colors[i * 4] ?? 200) / 255;
			rgb[i * 3 + 1] = (splats.colors[i * 4 + 1] ?? 200) / 255;
			rgb[i * 3 + 2] = (splats.colors[i * 4 + 2] ?? 200) / 255;
		}
		geo.setAttribute('color', new THREE.BufferAttribute(rgb, 3));
		return new THREE.Points(geo, new THREE.PointsMaterial({ size: pointSize, vertexColors: true }));
	}

	/** O WebGPURenderer desenha THREE.Points com 1 px; cada ponto vira um disco instanciado de tamanho real. */
	private drawPoints(object: THREE.Object3D): void {
		const list: THREE.Points[] = [];
		object.traverse((c) => c instanceof THREE.Points && list.push(c));
		for (const p of list) {
			const pos = p.geometry.getAttribute('position');
			const col = p.geometry.getAttribute('color');
			const source = p.material as THREE.PointsMaterial;
			const xyz = new Float32Array(pos.count * 3);
			const rgb = new Float32Array(pos.count * 3);
			for (let i = 0; i < pos.count; i++) {
				xyz.set([pos.getX(i), pos.getY(i), pos.getZ(i)], i * 3);
				rgb.set(col ? [col.getX(i), col.getY(i), col.getZ(i)] : source.color.toArray(), i * 3);
			}
			this.splatSize.value = source.size;
			const mat = new SpriteNodeMaterial({ transparent: true, alphaTest: 0.02 });
			mat.positionNode = instancedBufferAttribute(new THREE.InstancedBufferAttribute(xyz, 3)) as never;
			mat.colorNode = instancedBufferAttribute(new THREE.InstancedBufferAttribute(rgb, 3)) as never;
			mat.scaleNode = this.splatSize;
			mat.opacityNode = uv().sub(0.5).length().lessThan(0.5).select(this.splatOpacity, float(0)) as never;
			const sprite = new THREE.Sprite(mat as unknown as THREE.SpriteMaterial) as THREE.Sprite & { count: number };
			sprite.name = '.splats';
			sprite.count = pos.count;
			sprite.frustumCulled = false;
			source.visible = false;
			p.add(sprite);
		}
	}

	/** Lê um arquivo sem mexer na cena. */
	async parseAsset(input: LoadAssetInput): Promise<{ object: THREE.Object3D; clips: THREE.AnimationClip[]; splats: DepthSplatBuffers | null }> {
		const ext = input.fileName.split('.').pop()?.toLowerCase() ?? 'glb';
		let loaded: THREE.Object3D;
		let clips: THREE.AnimationClip[] = [];
		let splatData: DepthSplatBuffers | null = null;

		if (ext === 'splat') {
			const buf = input.buffer ?? (input.url ? await (await fetch(input.url)).arrayBuffer() : null);
			if (!buf) throw new Error('Nenhum dado .splat fornecido.');
			try {
				splatData = decodeDotSplat(buf);
				loaded = this.buildPointsFromSplats(splatData, 0.04);
			} catch {
				const geo = new SPLATLoader().parse(buf);
				loaded = new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.03, vertexColors: Boolean(geo.getAttribute('color')) }));
			}
		} else if (ext === 'spz') {
			const buf = input.buffer ?? (input.url ? await (await fetch(input.url)).arrayBuffer() : null);
			if (!buf) throw new Error('Nenhum dado .spz fornecido.');
			const geo = await new SPZLoader().parse(buf);
			if (!geo) throw new Error('Falha ao decodificar arquivo .spz.');
			loaded = new THREE.Points(
				geo,
				new THREE.PointsMaterial({ size: 0.03, vertexColors: Boolean(geo.getAttribute('color')) })
			);
		} else if (ext === 'ksplat') {
			const buf = input.buffer ?? (input.url ? await (await fetch(input.url)).arrayBuffer() : null);
			if (!buf) throw new Error('Nenhum dado .ksplat fornecido.');
			const geo = new KSPLATLoader().parse(buf);
			loaded = new THREE.Points(
				geo,
				new THREE.PointsMaterial({ size: 0.03, vertexColors: Boolean(geo.getAttribute('color')) })
			);
		} else if (input.url) {
			if (ext === 'gltf' || ext === 'glb') {
				const gltf = await new GLTFLoader().loadAsync(input.url);
				loaded = gltf.scene;
				clips = gltf.animations ?? [];
			} else if (ext === 'obj') {
				loaded = await new OBJLoader().loadAsync(input.url);
			} else if (ext === 'stl') {
				const geo = await new STLLoader().loadAsync(input.url);
				geo.computeVertexNormals();
				loaded = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#c8d1e0', roughness: 0.55, metalness: 0.1 }));
			} else if (ext === 'ply') {
				const geo = await new PLYLoader().loadAsync(input.url);
				geo.computeVertexNormals();
				const hasColor = Boolean(geo.getAttribute('color'));
				loaded = geo.index
					? new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: hasColor ? '#ffffff' : '#c8d1e0', vertexColors: hasColor, roughness: 0.6 }))
					: new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.025, vertexColors: hasColor }));
			} else {
				throw new Error(`Formato .${ext} não suportado.`);
			}
		} else if (input.buffer) {
			if (ext === 'glb' || ext === 'gltf') {
				const gltf = await new GLTFLoader().parseAsync(input.buffer, '');
				loaded = gltf.scene;
				clips = gltf.animations ?? [];
			} else if (ext === 'obj') {
				loaded = new OBJLoader().parse(new TextDecoder().decode(input.buffer));
			} else if (ext === 'stl') {
				const geo = new STLLoader().parse(input.buffer);
				geo.computeVertexNormals();
				loaded = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#c8d1e0', roughness: 0.55, metalness: 0.1 }));
			} else if (ext === 'ply') {
				const geo = new PLYLoader().parse(input.buffer);
				geo.computeVertexNormals();
				const hasColor = Boolean(geo.getAttribute('color'));
				loaded = geo.index
					? new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: hasColor ? '#ffffff' : '#c8d1e0', vertexColors: hasColor, roughness: 0.6 }))
					: new THREE.Points(geo, new THREE.PointsMaterial({ size: 0.025, vertexColors: hasColor }));
			} else {
				throw new Error(`Formato .${ext} não suportado.`);
			}
		} else {
			throw new Error('Nenhum arquivo ou URL informado.');
		}
		return { object: loaded, clips, splats: splatData };
	}

	async loadAsset(input: LoadAssetInput): Promise<{ vertices: number; triangles: number; splats: number }> {
		const { object: loaded, clips, splats } = await this.parseAsset(input);
		this.clearModel();
		this.clips = clips;
		this.currentSplats = splats;
		this.drawPoints(loaded);
		this.modelRoot.add(loaded);
		this.applyWireframe(this.wireframe);
		this.fitCameraToObject(loaded);

		if (this.clips.length > 0) {
			this.mixer = new THREE.AnimationMixer(loaded);
			this.mixer.clipAction(this.clips[0]!).play();
		}

		return this.refreshCounts();
	}

	clearScene(): { vertices: number; triangles: number; splats: number } {
		this.clearModel();
		this.camera.position.set(5, 4, 9);
		if (this.controls) {
			this.controls.target.set(0, 1, 0);
			this.controls.update();
		}
		return this.refreshCounts();
	}

	/** Mostra uma malha gerada por IA (cores sRGB por vértice), ou os mesmos vértices como splats. */
	showGeneratedMesh(
		data: GeneratedMesh,
		output: 'mesh' | 'splat'
	): { vertices: number; triangles: number; splats: number } {
		this.clearModel();
		if (output === 'splat') {
			const count = data.positions.length / 3;
			const colors = new Uint8Array(count * 4);
			const rotations = new Uint8Array(count * 4);
			for (let i = 0; i < count; i++) {
				for (let c = 0; c < 3; c++) colors[i * 4 + c] = Math.round((data.colors[i * 3 + c] ?? 0) * 255);
				colors[i * 4 + 3] = 255;
				rotations.set([255, 128, 128, 128], i * 4);
			}
			const splats: DepthSplatBuffers = {
				positions: data.positions,
				colors,
				scales: new Float32Array(count * 3).fill(data.cellSize * 0.75),
				rotations,
				count
			};
			this.currentSplats = splats;
			const points = this.buildPointsFromSplats(splats, data.cellSize * 1.6);
			this.drawPoints(points);
			this.modelRoot.add(points);
			this.fitCameraToObject(points);
			return this.refreshCounts();
		}

		const linear = new Float32Array(data.colors.length);
		const color = new THREE.Color();
		for (let i = 0; i < linear.length; i += 3) {
			color.setRGB(data.colors[i] ?? 0, data.colors[i + 1] ?? 0, data.colors[i + 2] ?? 0, THREE.SRGBColorSpace);
			color.toArray(linear, i);
		}
		const geo = new THREE.BufferGeometry();
		geo.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
		geo.setAttribute('color', new THREE.BufferAttribute(linear, 3));
		geo.setIndex(new THREE.BufferAttribute(data.indices, 1));
		geo.computeVertexNormals();
		const mesh = new THREE.Mesh(
			geo,
			new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0 })
		);
		this.modelRoot.add(mesh);
		this.applyWireframe(this.wireframe);
		this.fitCameraToObject(mesh);
		return this.refreshCounts();
	}

	spawnPrimitive(kind: PrimitiveKind): { vertices: number; triangles: number; splats: number } {
		let geo: THREE.BufferGeometry;
		switch (kind) {
			case 'sphere':
				geo = new THREE.SphereGeometry(1.1, 48, 32);
				break;
			case 'cylinder':
				geo = new THREE.CylinderGeometry(0.75, 0.75, 2.0, 32, 16);
				break;
			case 'torus':
				geo = new THREE.TorusGeometry(0.95, 0.34, 24, 64);
				break;
			case 'plane':
				geo = new THREE.PlaneGeometry(2.6, 2.6, 32, 32);
				break;
			case 'cube':
			default:
				geo = new THREE.BoxGeometry(1.6, 1.6, 1.6, 12, 12, 12);
		}
		const mat = new THREE.MeshStandardMaterial({
			color: '#d4dbe8',
			roughness: 0.48,
			metalness: 0.12
		});
		const mesh = new THREE.Mesh(geo, mat);
		this.clearModel();
		this.modelRoot.add(mesh);
		this.applyWireframe(this.wireframe);
		this.fitCameraToObject(mesh);
		return this.refreshCounts();
	}

	setSplatPointSize(size: number): void {
		this.splatSize.value = size;
	}

	setSplatOpacity(opacity: number): void {
		this.splatOpacity.value = opacity;
	}

	async generateFromImage(
		file: Blob,
		output: 'mesh' | 'splat',
		options: { depthScale: number; edgeThreshold: number; gridSize: number; mode: 'heightfield' | 'perspective'; invert: boolean },
		externalDepth?: { depth: Float32Array; width: number; height: number }
	): Promise<{ vertices: number; triangles: number; splats: number }> {
		const imgUrl = URL.createObjectURL(file);
		try {
			const img = await new Promise<HTMLImageElement>((resolve, reject) => {
				const el = new Image();
				el.onload = () => resolve(el);
				el.onerror = () => reject(new Error('Falha ao decodificar imagem.'));
				el.src = imgUrl;
			});

			const aspect = img.width / Math.max(img.height, 1);
			const w = externalDepth ? externalDepth.width : aspect >= 1 ? options.gridSize : Math.max(16, Math.round(options.gridSize * aspect));
			const h = externalDepth ? externalDepth.height : aspect >= 1 ? Math.max(16, Math.round(options.gridSize / aspect)) : options.gridSize;

			const canvas = document.createElement('canvas');
			canvas.width = w;
			canvas.height = h;
			const ctx = canvas.getContext('2d');
			if (!ctx) throw new Error('Canvas 2D indisponível.');
			ctx.drawImage(img, 0, 0, w, h);
			const imgData = ctx.getImageData(0, 0, w, h);

			const rawDepth = externalDepth ? externalDepth.depth : computeLuminanceDepth(imgData.data, w, h);
			const smoothDepth = jointBilateralFilter(rawDepth, imgData.data, w, h, externalDepth ? 1 : 2, 1.5, 0.14);

			this.clearModel();

			if (output === 'splat') {
				const splats = buildDepthSplats(smoothDepth, imgData.data, w, h, options.depthScale, 1);
				this.currentSplats = splats;
				const pts = this.buildPointsFromSplats(splats, 0.045);
				this.drawPoints(pts);
				this.modelRoot.add(pts);
				this.fitCameraToObject(pts);
				return this.refreshCounts();
			}

			const buffers = buildHeightfieldMesh(smoothDepth, {
				width: w,
				height: h,
				depthScale: options.depthScale,
				edgeThreshold: options.edgeThreshold,
				invert: options.invert,
				mode: options.mode
			});

			const geo = new THREE.BufferGeometry();
			geo.setAttribute('position', new THREE.BufferAttribute(buffers.positions, 3));
			geo.setAttribute('normal', new THREE.BufferAttribute(buffers.normals, 3));
			geo.setAttribute('uv', new THREE.BufferAttribute(buffers.uvs, 2));
			geo.setIndex(new THREE.BufferAttribute(buffers.indices, 1));

			const texCanvas = document.createElement('canvas');
			texCanvas.width = Math.min(img.width, 1024);
			texCanvas.height = Math.min(img.height, 1024);
			texCanvas.getContext('2d')?.drawImage(img, 0, 0, texCanvas.width, texCanvas.height);
			const tex = new THREE.CanvasTexture(texCanvas);
			tex.colorSpace = THREE.SRGBColorSpace;
			tex.flipY = false;
			tex.needsUpdate = true;

			const mesh = new THREE.Mesh(
				geo,
				new THREE.MeshStandardMaterial({
					map: tex,
					side: THREE.DoubleSide,
					roughness: 0.65,
					metalness: 0.05
				})
			);
			this.modelRoot.add(mesh);
			this.applyWireframe(this.wireframe);
			this.fitCameraToObject(mesh);
			return this.refreshCounts();
		} finally {
			URL.revokeObjectURL(imgUrl);
		}
	}

	private applyWireframe(enabled: boolean): void {
		this.modelRoot.traverse((child) => {
			if (child instanceof THREE.Mesh) {
				const mats = Array.isArray(child.material) ? child.material : [child.material];
				for (const mat of mats) {
					if ('wireframe' in mat) {
						(mat as THREE.MeshStandardMaterial).wireframe = enabled;
						mat.needsUpdate = true;
					}
				}
			}
		});
	}

	setWireframe(enabled: boolean): void {
		this.wireframe = enabled;
		this.applyWireframe(enabled);
	}

	setAutoRotate(enabled: boolean): void {
		if (this.controls) {
			this.controls.autoRotate = enabled;
			this.controls.autoRotateSpeed = 1.6;
		}
	}

	setExposure(value: number): void {
		if (this.renderer) {
			this.renderer.toneMappingExposure = value;
		}
	}

	setShowGrid(enabled: boolean): void {
		if (this.grid) {
			this.grid.visible = enabled;
		}
	}

	resetCamera(): void {
		this.fitCameraToObject(this.modelRoot);
	}

	/** Exporta o que está aberto ou, com root, a cena montada pelo editor. */
	async exportCurrent(format: ExportFormat, root: THREE.Object3D = this.modelRoot, clips: THREE.AnimationClip[] = this.clips): Promise<Blob> {
		const splats = root === this.modelRoot ? this.currentSplats : null;
		if (format === 'splat') {
			const data = splats ?? this.splatsFrom(root);
			if (!data.count) throw new Error('Nenhum dado para exportar como .splat.');
			return new Blob([encodeDotSplat(data)], { type: 'application/octet-stream' });
		}
		if (format === 'ply') {
			if (splats) return new Blob([encodePlyPoints(splats.positions, splats.colors)], { type: 'text/plain;charset=utf-8' });
			const text = new PLYExporter().parse(root, () => undefined, {}) as string | null;
			if (!text) throw new Error('Nenhum dado para exportar como .ply.');
			return new Blob([text], { type: 'text/plain;charset=utf-8' });
		}
		if (format === 'glb' || format === 'gltf') {
			const result = await new GLTFExporter().parseAsync(root, { binary: format === 'glb', animations: clips });
			if (result instanceof ArrayBuffer) return new Blob([result], { type: 'model/gltf-binary' });
			return new Blob([JSON.stringify(result, null, 2)], { type: 'model/gltf+json' });
		}
		if (format === 'obj') return new Blob([new OBJExporter().parse(root)], { type: 'text/plain;charset=utf-8' });
		if (format === 'stl') return new Blob([new STLExporter().parse(root, { binary: true })], { type: 'application/octet-stream' });
		throw new Error(`Exportação .${format} indisponível para esta cena.`);
	}

	/** Um splat por vértice de todas as malhas, com a cor do vértice quando existe. */
	private splatsFrom(root: THREE.Object3D): DepthSplatBuffers {
		const xyz: number[] = [];
		const rgba: number[] = [];
		const p = new THREE.Vector3();
		const c = new THREE.Color();
		root.updateMatrixWorld(true);
		root.traverse((m) => {
			if (!(m instanceof THREE.Mesh) || m.name.startsWith('.')) return;
			const pos = m.geometry.getAttribute('position');
			const col = m.geometry.getAttribute('color');
			const base = (Array.isArray(m.material) ? m.material[0] : m.material) as THREE.MeshStandardMaterial;
			for (let i = 0; i < pos.count; i++) {
				p.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
				xyz.push(p.x, p.y, p.z);
				if (col) c.fromBufferAttribute(col as THREE.BufferAttribute, i);
				else c.copy(base.color ?? c.set('#d2d2d2'));
				const [r, g, b] = c.clone().convertLinearToSRGB().toArray() as [number, number, number];
				rgba.push(r * 255, g * 255, b * 255, 255);
			}
		});
		const count = xyz.length / 3;
		const rotations = new Uint8Array(count * 4).fill(128);
		for (let i = 0; i < count; i++) rotations[i * 4] = 255;
		return { positions: new Float32Array(xyz), colors: new Uint8Array(rgba.map((x) => Math.max(0, Math.min(255, Math.round(x))))), scales: new Float32Array(count * 3).fill(0.03), rotations, count };
	}

	onStats(cb: (stats: SceneStats) => void): () => void {
		this.statsListeners.add(cb);
		cb(this.currentStats);
		return () => this.statsListeners.delete(cb);
	}

	private emitStats(): void {
		for (const cb of this.statsListeners) {
			cb({ ...this.currentStats });
		}
	}

	dispose(): void {
		if (this.rafId !== null) {
			cancelAnimationFrame(this.rafId);
			this.rafId = null;
		}
		for (const type of WAKE_EVENTS) window.removeEventListener(type, this.wake, { capture: true });
		window.removeEventListener('pointermove', this.wakeOnHover, { capture: true });
		document.removeEventListener('visibilitychange', this.wake);
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.clearModel();
		this.controls?.dispose();
		this.controls = null;
		if (this.renderer) {
			this.renderer.domElement.remove();
			this.renderer.dispose();
			this.renderer = null;
		}
	}
}
