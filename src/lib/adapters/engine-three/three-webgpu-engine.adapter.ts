import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { PLYLoader } from 'three/addons/loaders/PLYLoader.js';
import { SPZLoader } from 'three/addons/loaders/SPZLoader.js';
import { SPLATLoader } from 'three/addons/loaders/SPLATLoader.js';
import { KSPLATLoader } from 'three/addons/loaders/KSPLATLoader.js';
import { SimplifyModifier } from 'three/addons/modifiers/SimplifyModifier.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/addons/exporters/OBJExporter.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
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
import {
	applySculptBrush,
	applyVertexPaintBrush,
	type SculptBrushKind
} from '$lib/core/geometry/mesh-ops';
import {
	computeAutoSkinWeights,
	createRigPreset,
	weightToHeatmapRgb,
	type RigPresetKind
} from '$lib/core/geometry/rigging';

export type PrimitiveKind = 'cube' | 'sphere' | 'cylinder' | 'torus' | 'plane';
export type TransformMode = 'translate' | 'rotate' | 'scale';

export interface BoneInfo {
	index: number;
	name: string;
	rotation: [number, number, number];
}

export class ThreeWebGPUEngineAdapter implements SceneEnginePort {
	private renderer: WebGPURenderer | null = null;
	private scene = new THREE.Scene();
	private camera = new THREE.PerspectiveCamera(45, 1, 0.05, 500);
	private controls: OrbitControls | null = null;
	private transformControls: TransformControls | null = null;
	private grid: THREE.GridHelper | null = null;
	private modelRoot = new THREE.Group();
	private skeletonHelper: THREE.SkeletonHelper | null = null;
	private activeSkinnedMesh: THREE.SkinnedMesh | null = null;
	private bones: THREE.Bone[] = [];
	private currentSplats: DepthSplatBuffers | null = null;
	private mixer: THREE.AnimationMixer | null = null;
	private clips: THREE.AnimationClip[] = [];
	private demoWaveActive = false;
	private demoWaveTime = 0;

	private raycaster = new THREE.Raycaster();
	private pointer = new THREE.Vector2();
	private resizeObserver: ResizeObserver | null = null;
	private statsListeners = new Set<(stats: SceneStats) => void>();
	private backend: 'webgpu' | 'webgl2' | 'initializing' = 'initializing';
	private rafId: number | null = null;
	private paused = false;
	private wireframe = false;
	private lastFrame = 0;
	private frameCount = 0;
	private fps = 0;
	private container: HTMLElement | null = null;
	private savedOriginalColors = new Map<THREE.BufferGeometry, THREE.BufferAttribute | undefined>();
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

		const transformControls = new TransformControls(this.camera, renderer.domElement);
		transformControls.addEventListener('dragging-changed', (ev) => {
			controls.enabled = !ev.value;
		});
		this.scene.add(transformControls.getHelper());
		this.transformControls = transformControls;

		// Iluminação de estúdio
		const hemi = new THREE.HemisphereLight('#d6e4ff', '#1e222b', 1.45);
		this.scene.add(hemi);

		const key = new THREE.DirectionalLight('#fff6e8', 2.4);
		key.position.set(8, 12, 6);
		this.scene.add(key);

		const rim = new THREE.DirectionalLight('#78a6ff', 1.15);
		rim.position.set(-8, 6, -10);
		this.scene.add(rim);

		const grid = new THREE.GridHelper(24, 24, '#384152', '#232833');
		this.scene.add(grid);
		this.grid = grid;

		this.scene.add(this.modelRoot);

		this.resizeObserver = new ResizeObserver(() => this.handleResize());
		this.resizeObserver.observe(container);

		this.currentStats.backend = this.backend;
		this.emitStats();
		this.startLoop();
		return this.backend;
	}

	get domElement(): HTMLCanvasElement | null {
		return this.renderer?.domElement ?? null;
	}

	private handleResize(): void {
		if (!this.container || !this.renderer) return;
		const w = Math.max(this.container.clientWidth, 1);
		const h = Math.max(this.container.clientHeight, 1);
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
		this.renderer.setSize(w, h, false);
		// setSize apaga o canvas; sem redesenhar aqui ele pisca, ou fica vazio enquanto a IA pausa o desenho
		this.renderer.render(this.scene, this.camera);
	}

	/** Para de desenhar (mantém o último quadro) enquanto a IA usa a GPU e a memória. */
	setPaused(paused: boolean): void {
		this.paused = paused;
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
			if (this.demoWaveActive && this.bones.length > 0) {
				this.demoWaveTime += dt;
				const b1 = this.bones[1];
				const b2 = this.bones[2];
				if (b1) b1.rotation.z = Math.sin(this.demoWaveTime * 2.4) * 0.25;
				if (b2) b2.rotation.z = Math.sin(this.demoWaveTime * 2.4 + 0.8) * 0.35;
			}

			this.controls?.update();
			this.renderer.render(this.scene, this.camera);

			this.frameCount++;
			const elapsed = now - this.lastFrame;
			if (elapsed >= 500) {
				this.fps = Math.round((this.frameCount * 1000) / elapsed);
				this.frameCount = 0;
				this.lastFrame = now;
				this.currentStats.fps = this.fps;
				this.currentStats.drawCalls = this.renderer.info.render.calls ?? 0;
				this.emitStats();
			}
		};
		this.rafId = requestAnimationFrame(tick);
	}

	private clearModel(): void {
		this.transformControls?.detach();
		if (this.skeletonHelper) {
			this.scene.remove(this.skeletonHelper);
			this.skeletonHelper.dispose();
			this.skeletonHelper = null;
		}
		this.activeSkinnedMesh = null;
		this.bones = [];
		this.currentSplats = null;
		this.demoWaveActive = false;
		this.mixer?.stopAllAction();
		this.mixer = null;
		this.clips = [];
		this.savedOriginalColors.clear();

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

	private refreshCounts(): { vertices: number; triangles: number; splats: number } {
		let vertices = 0;
		let triangles = 0;
		let splats = 0;
		this.modelRoot.traverse((child) => {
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
		const mat = new THREE.PointsMaterial({
			size: pointSize,
			vertexColors: true,
			sizeAttenuation: true,
			transparent: true,
			opacity: 0.95
		});
		return new THREE.Points(geo, mat);
	}

	async loadAsset(input: LoadAssetInput): Promise<{ vertices: number; triangles: number; splats: number }> {
		const ext = input.fileName.split('.').pop()?.toLowerCase() ?? 'glb';
		let loaded: THREE.Object3D;
		this.clips = [];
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
				this.clips = gltf.animations ?? [];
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
				this.clips = gltf.animations ?? [];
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

		this.clearModel();
		this.currentSplats = splatData;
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

	setTransformMode(enabled: boolean, mode: TransformMode = 'translate'): void {
		if (!this.transformControls) return;
		if (!enabled) {
			this.transformControls.detach();
			return;
		}
		this.transformControls.setMode(mode);
		if (this.modelRoot.children.length > 0) {
			this.transformControls.attach(this.modelRoot);
		}
	}

	getModelPositionsSnapshot(): { positions: Float32Array; normals: Float32Array } | null {
		const mesh = this.getPrimaryMesh();
		if (!mesh) return null;
		const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
		if (!pos) return null;
		if (!mesh.geometry.getAttribute('normal')) mesh.geometry.computeVertexNormals();
		const norm = mesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
		return {
			positions: new Float32Array(pos.array as Float32Array),
			normals: new Float32Array(norm.array as Float32Array)
		};
	}

	restoreModelPositions(positions: Float32Array, normals: Float32Array): void {
		const mesh = this.getPrimaryMesh();
		if (!mesh) return;
		const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
		const norm = mesh.geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
		if (pos && pos.array.length === positions.length) {
			(pos.array as Float32Array).set(positions);
			pos.needsUpdate = true;
		}
		if (norm && norm.array.length === normals.length) {
			(norm.array as Float32Array).set(normals);
			norm.needsUpdate = true;
		}
		mesh.geometry.computeBoundingSphere();
	}

	applyInteractiveSculpt(
		clientX: number,
		clientY: number,
		kind: SculptBrushKind,
		radius: number,
		strength: number
	): boolean {
		const mesh = this.getPrimaryMesh();
		const el = this.domElement;
		if (!mesh || !el) return false;
		const rect = el.getBoundingClientRect();
		this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
		this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
		this.raycaster.setFromCamera(this.pointer, this.camera);
		const hits = this.raycaster.intersectObject(mesh, false);
		const hit = hits[0];
		if (!hit) return false;

		const localPt = mesh.worldToLocal(hit.point.clone());
		const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
		if (!mesh.geometry.getAttribute('normal')) mesh.geometry.computeVertexNormals();
		const norm = mesh.geometry.getAttribute('normal') as THREE.BufferAttribute;
		const n = hit.face ? hit.face.normal : new THREE.Vector3(0, 1, 0);

		const changed = applySculptBrush(pos.array as Float32Array, norm.array as Float32Array, {
			kind,
			center: [localPt.x, localPt.y, localPt.z],
			normal: [n.x, n.y, n.z],
			radius,
			strength
		});
		if (changed) {
			pos.needsUpdate = true;
			mesh.geometry.computeVertexNormals();
			mesh.geometry.computeBoundingSphere();
		}
		return changed;
	}

	applyInteractivePaint(
		clientX: number,
		clientY: number,
		hexColor: string,
		radius: number,
		opacity: number
	): boolean {
		const mesh = this.getPrimaryMesh();
		const el = this.domElement;
		if (!mesh || !el) return false;
		const rect = el.getBoundingClientRect();
		this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
		this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;
		this.raycaster.setFromCamera(this.pointer, this.camera);
		const hits = this.raycaster.intersectObject(mesh, false);
		const hit = hits[0];
		if (!hit) return false;

		const geo = mesh.geometry;
		const pos = geo.getAttribute('position') as THREE.BufferAttribute;
		let col = geo.getAttribute('color') as THREE.BufferAttribute | undefined;
		if (!col) {
			const white = new Float32Array(pos.count * 3).fill(1);
			col = new THREE.BufferAttribute(white, 3);
			geo.setAttribute('color', col);
		}
		const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
		for (const mat of mats) {
			if ('vertexColors' in mat && !(mat as THREE.MeshStandardMaterial).vertexColors) {
				(mat as THREE.MeshStandardMaterial).vertexColors = true;
				mat.needsUpdate = true;
			}
		}

		const c = new THREE.Color(hexColor);
		const localPt = mesh.worldToLocal(hit.point.clone());
		const changed = applyVertexPaintBrush(
			pos.array as Float32Array,
			col.array as Float32Array,
			[localPt.x, localPt.y, localPt.z],
			radius,
			[c.r, c.g, c.b],
			opacity
		);
		if (changed) {
			col.needsUpdate = true;
		}
		return changed;
	}

	async decimateCurrent(ratio: number): Promise<{ vertices: number; triangles: number; splats: number }> {
		const mesh = this.getPrimaryMesh();
		if (!mesh) return this.refreshCounts();
		const pos = mesh.geometry.getAttribute('position');
		if (!pos) return this.refreshCounts();
		const targetRemove = Math.max(1, Math.floor(pos.count * Math.max(0.05, Math.min(0.85, ratio))));
		const modifier = new SimplifyModifier();
		const simplified = await modifier.modify(mesh.geometry, targetRemove);
		simplified.computeVertexNormals();
		mesh.geometry.dispose();
		mesh.geometry = simplified;
		return this.refreshCounts();
	}

	recalculateNormals(): void {
		this.modelRoot.traverse((child) => {
			if (child instanceof THREE.Mesh) {
				child.geometry.computeVertexNormals();
			}
		});
	}

	setSplatPointSize(size: number): void {
		this.modelRoot.traverse((child) => {
			if (child instanceof THREE.Points && child.material instanceof THREE.PointsMaterial) {
				child.material.size = size;
				child.material.needsUpdate = true;
			}
		});
	}

	setSplatOpacity(opacity: number): void {
		this.modelRoot.traverse((child) => {
			if (child instanceof THREE.Points && child.material instanceof THREE.PointsMaterial) {
				child.material.opacity = opacity;
				child.material.transparent = opacity < 1;
				child.material.needsUpdate = true;
			}
		});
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

	async applyAutoRig(preset: RigPresetKind): Promise<BoneInfo[]> {
		const mesh = this.getPrimaryMesh();
		if (!mesh) throw new Error('Carregue ou crie uma malha antes de aplicar Rigging.');

		const box = new THREE.Box3().setFromObject(mesh);
		const size = box.getSize(new THREE.Vector3());
		const height = Math.max(size.y, 1.0);

		const specs = createRigPreset(preset, height);
		const createdBones: THREE.Bone[] = specs.map((spec) => {
			const b = new THREE.Bone();
			b.name = spec.name;
			b.position.set(spec.position[0], spec.position[1], spec.position[2]);
			return b;
		});

		specs.forEach((spec, idx) => {
			if (spec.parent >= 0) {
				createdBones[spec.parent]?.add(createdBones[idx]!);
			}
		});

		const rootBone = createdBones[0]!;
		rootBone.updateMatrixWorld(true);
		const boneWorldPositions: Array<[number, number, number]> = createdBones.map((b) => {
			const wp = new THREE.Vector3();
			b.getWorldPosition(wp);
			return [wp.x, wp.y, wp.z];
		});
		const boneParents = specs.map((s) => s.parent);

		const geo = mesh.geometry;
		const pos = geo.getAttribute('position') as THREE.BufferAttribute;
		const positionsArr = new Float32Array(pos.array as Float32Array);

		// Executa em Web Worker quando disponível, senão inline
		const skinResult = await new Promise<{ skinIndices: Uint16Array; skinWeights: Float32Array }>((resolve) => {
			try {
				const worker = new Worker(new URL('../../../workers/rigging.worker.ts', import.meta.url), {
					type: 'module'
				});
				worker.onmessage = (ev) => {
					worker.terminate();
					resolve(ev.data as { skinIndices: Uint16Array; skinWeights: Float32Array });
				};
				worker.onerror = () => {
					worker.terminate();
					resolve(computeAutoSkinWeights(positionsArr, boneWorldPositions, boneParents));
				};
				worker.postMessage(
					{ positions: positionsArr, boneWorldPositions, boneParents },
					[positionsArr.buffer]
				);
			} catch {
				resolve(computeAutoSkinWeights(positionsArr, boneWorldPositions, boneParents));
			}
		});

		geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinResult.skinIndices, 4));
		geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinResult.skinWeights, 4));

		const mat = mesh.material;
		const skinned = new THREE.SkinnedMesh(geo, mat);
		skinned.position.copy(mesh.position);
		skinned.rotation.copy(mesh.rotation);
		skinned.scale.copy(mesh.scale);
		skinned.add(rootBone);

		const skeleton = new THREE.Skeleton(createdBones);
		skinned.bind(skeleton);

		if (this.skeletonHelper) {
			this.scene.remove(this.skeletonHelper);
			this.skeletonHelper.dispose();
		}
		this.modelRoot.clear();
		this.modelRoot.add(skinned);
		const helper = new THREE.SkeletonHelper(skinned);
		this.scene.add(helper);

		this.activeSkinnedMesh = skinned;
		this.bones = createdBones;
		this.skeletonHelper = helper;

		return this.getBonesInfo();
	}

	getBonesInfo(): BoneInfo[] {
		return this.bones.map((b, index) => ({
			index,
			name: b.name,
			rotation: [b.rotation.x, b.rotation.y, b.rotation.z]
		}));
	}

	setBoneRotation(index: number, rx: number, ry: number, rz: number): void {
		const b = this.bones[index];
		if (!b) return;
		b.rotation.set(rx, ry, rz);
	}

	showBoneWeightHeatmap(boneIndex: number | null): void {
		const mesh = this.activeSkinnedMesh;
		if (!mesh) return;
		const geo = mesh.geometry;

		if (boneIndex === null) {
			const original = this.savedOriginalColors.get(geo);
			if (original) geo.setAttribute('color', original);
			else geo.deleteAttribute('color');
			const mat = mesh.material as THREE.MeshStandardMaterial;
			if ('vertexColors' in mat) {
				mat.vertexColors = Boolean(original);
				mat.needsUpdate = true;
			}
			return;
		}

		if (!this.savedOriginalColors.has(geo)) {
			this.savedOriginalColors.set(geo, geo.getAttribute('color') as THREE.BufferAttribute | undefined);
		}
		const idxAttr = geo.getAttribute('skinIndex') as THREE.BufferAttribute | undefined;
		const wAttr = geo.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;
		if (!idxAttr || !wAttr) return;

		const colors = new Float32Array(idxAttr.count * 3);
		for (let v = 0; v < idxAttr.count; v++) {
			let wSum = 0;
			for (let k = 0; k < 4; k++) {
				const bIdx = idxAttr.array[v * 4 + k];
				if (bIdx === boneIndex) wSum += Number(wAttr.array[v * 4 + k] ?? 0);
			}
			const [r, g, b] = weightToHeatmapRgb(wSum);
			colors[v * 3] = r;
			colors[v * 3 + 1] = g;
			colors[v * 3 + 2] = b;
		}
		geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
		const mat = mesh.material as THREE.MeshStandardMaterial;
		if ('vertexColors' in mat) {
			mat.vertexColors = true;
			mat.needsUpdate = true;
		}
	}

	setDemoWaveActive(active: boolean): void {
		this.demoWaveActive = active;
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

	async exportCurrent(format: ExportFormat): Promise<Blob> {
		if (format === 'splat') {
			if (this.currentSplats) {
				return new Blob([encodeDotSplat(this.currentSplats)], { type: 'application/octet-stream' });
			}
			const mesh = this.getPrimaryMesh();
			if (mesh) {
				const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
				const count = pos.count;
				const splats: DepthSplatBuffers = {
					positions: new Float32Array(pos.array as Float32Array),
					colors: new Uint8Array(count * 4).fill(210),
					scales: new Float32Array(count * 3).fill(0.03),
					rotations: new Uint8Array(count * 4).fill(128),
					count
				};
				return new Blob([encodeDotSplat(splats)], { type: 'application/octet-stream' });
			}
			throw new Error('Nenhum dado para exportar como .splat.');
		}
		if (format === 'ply') {
			if (this.currentSplats) {
				return new Blob([encodePlyPoints(this.currentSplats.positions, this.currentSplats.colors)], {
					type: 'text/plain;charset=utf-8'
				});
			}
			const mesh = this.getPrimaryMesh();
			if (mesh) {
				const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
				return new Blob([encodePlyPoints(pos.array as Float32Array)], {
					type: 'text/plain;charset=utf-8'
				});
			}
			throw new Error('Nenhum dado para exportar como .ply.');
		}
		if (format === 'glb' || format === 'gltf') {
			const exporter = new GLTFExporter();
			const result = await exporter.parseAsync(this.modelRoot, { binary: format === 'glb' });
			if (result instanceof ArrayBuffer) {
				return new Blob([result], { type: 'model/gltf-binary' });
			}
			return new Blob([JSON.stringify(result, null, 2)], { type: 'model/gltf+json' });
		}
		if (format === 'obj') {
			const text = new OBJExporter().parse(this.modelRoot);
			return new Blob([text], { type: 'text/plain;charset=utf-8' });
		}
		if (format === 'stl') {
			const data = new STLExporter().parse(this.modelRoot, { binary: true });
			return new Blob([data], { type: 'application/octet-stream' });
		}
		throw new Error(`Exportação .${format} indisponível para esta cena.`);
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
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.clearModel();
		this.transformControls?.dispose();
		this.transformControls = null;
		this.controls?.dispose();
		this.controls = null;
		if (this.renderer) {
			this.renderer.domElement.remove();
			this.renderer.dispose();
			this.renderer = null;
		}
	}
}
