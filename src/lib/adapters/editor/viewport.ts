/** Mostra o documento do editor na cena Three.js e responde o que está sob o cursor. */
import * as THREE from 'three';
import { LineBasicNodeMaterial, MeshBasicNodeMaterial, PMREMGenerator, PointsNodeMaterial, type WebGPURenderer } from 'three/webgpu';
import * as TSL from 'three/tsl';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { MeshBVH } from 'three-mesh-bvh';
import { IDENTITY, type EditorDoc, type EdObject, type ImageDoc, type MaterialDoc } from '$lib/core/editor/document';
import { applyModifiers, type Modifier } from '$lib/core/mesh/modifiers';
import type { ViewSide } from '$lib/core/mesh/sketch';
import { toRenderBuffers, type EdgeKey, type PolyMesh, type RenderBuffers, type Vec3 } from '$lib/core/mesh/poly-mesh';
import { MASK_GROUP } from '$lib/core/mesh/sculpt';
import type { SelectMode, Selection } from '$lib/core/mesh/selection';
import { weightToHeatmapRgb } from '$lib/core/geometry/rigging';
import { meshBoolean } from './boolean';
import { compileMaterial, type TextureLookup } from './material-compiler';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any;
const T = TSL as unknown as Record<string, Node>;

export type EditorMode = 'object' | 'edit' | 'sculpt' | 'vertex' | 'texture' | 'weight' | 'pose';
export type Shading = 'wireframe' | 'solid' | 'material' | 'rendered';

export interface EditorHost {
	scene: THREE.Scene;
	root: THREE.Group;
	renderer: WebGPURenderer;
	controls: OrbitControls;
	studioLights: THREE.Object3D[];
	camera(): THREE.PerspectiveCamera | THREE.OrthographicCamera;
	setOrtho(on: boolean): void;
	/** A malha mudou: redesenha e reconta as estatísticas. */
	refresh(): void;
	/** Só a aparência mudou. */
	redraw(): void;
}

export interface ViewState {
	doc: EditorDoc;
	selected: ReadonlySet<string>;
	active: string | null;
	mode: EditorMode;
	sel: Selection;
	selectMode: SelectMode;
	shading: Shading;
	xray: boolean;
	overlays: boolean;
	bone: string | null;
	frame: number;
	cursor: Vec3;
}

interface Rec {
	obj: THREE.Object3D;
	mesh?: THREE.Mesh | THREE.SkinnedMesh;
	outline?: THREE.Mesh;
	helper?: THREE.Object3D;
	light?: THREE.Light;
	bones?: Map<string, THREE.Bone>;
	buffers?: RenderBuffers;
	shown?: PolyMesh;
	key?: string;
	colorKey?: unknown;
	material?: unknown;
	bvh?: MeshBVH;
	guide?: THREE.Mesh;
}

const ORANGE = new THREE.Color('#ff9d2e');
const WHITE = new THREE.Color('#ffffff');
const DARK = new THREE.Color('#0b0d11');
/** Cinza médio: arestas escuras da edição precisam aparecer também contra o fundo. */
const EDIT_BACKGROUND = '#414753';
/** Aproxima o ponto da câmera sem mudar onde ele cai na tela, para não brigar com a face embaixo. */
const towardCamera = (): Node => {
	const v = T.positionView as Node;
	const ortho = (T.cameraProjectionMatrix as Node).element(3).element(3);
	const near = T.vec4(v.mul(0.998), 1);
	const flat = T.vec4(v.add(T.vec3(0, 0, 0.01)), 1);
	return (T.cameraProjectionMatrix as Node).mul(T.mix(near, flat, ortho));
};
/** Guia no fundo: fica no lugar certo da tela, mas atrás de tudo. */
const atFarPlane = (): Node => {
	const clip = (T.cameraProjectionMatrix as Node).mul(T.vec4(T.positionView, 1)).toVar();
	return T.vec4(clip.xy, clip.w.mul(0.99999), clip.w);
};
const SEAM = new THREE.Color('#ff4040');

let ids = 0;
const refs = new WeakMap<object, number>();
/** Identidade estável de um registro imutável, para montar chaves de cache. */
const ref = (o: object | undefined): number => {
	if (!o) return 0;
	if (!refs.has(o)) refs.set(o, ++ids);
	return refs.get(o)!;
};

export function objectMatrix(doc: EditorDoc, o: EdObject): THREE.Matrix4 {
	const local = new THREE.Matrix4().compose(
		new THREE.Vector3(...o.pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(...o.rot)), new THREE.Vector3(...o.scale)
	);
	const parent = o.parent ? doc.objects.find((x) => x.id === o.parent) : undefined;
	return parent ? objectMatrix(doc, parent).multiply(local) : local;
}

export function transformMesh(m: PolyMesh, matrix: THREE.Matrix4): PolyMesh {
	const out = m.clone();
	const p = new THREE.Vector3();
	for (let v = 0; v < out.vertCount; v++) {
		p.set(...out.getVert(v)).applyMatrix4(matrix);
		out.setVert(v, [p.x, p.y, p.z]);
	}
	if (matrix.determinant() < 0) {
		for (const f of out.faces) {
			f.v.reverse();
			const uv: number[] = [];
			for (let i = f.uv.length - 2; i >= 0; i -= 2) uv.push(f.uv[i]!, f.uv[i + 1]!);
			f.uv = uv;
		}
		out.touch();
	}
	return out;
}

export class EditorViewport {
	readonly gizmo: TransformControls;
	readonly pivot = new THREE.Object3D();
	private readonly root = new THREE.Group();
	private readonly overlay = new THREE.Group();
	private readonly recs = new Map<string, Rec>();
	private readonly evalCache = new WeakMap<PolyMesh, { key: string; out: PolyMesh }>();
	private readonly materials = new Map<string, { graph: unknown; images: string; mat: THREE.Material }>();
	private readonly textures = new Map<string, { data: unknown; tex: THREE.CanvasTexture; ctx: CanvasRenderingContext2D }>();
	private readonly solid = new THREE.MeshStandardMaterial({ color: '#b4bac4', roughness: 0.62, metalness: 0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
	private readonly painted = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.8, vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
	private readonly wire = new THREE.MeshBasicMaterial({ color: '#9aa4b5', wireframe: true });
	private readonly outlineMat: MeshBasicNodeMaterial;
	private readonly faceMat = new MeshBasicNodeMaterial({ color: '#ff9d2e', transparent: true, opacity: 0.28, side: THREE.DoubleSide, depthWrite: false });
	private readonly brushRing: THREE.Line;
	private readonly cursorMark: THREE.Object3D;
	private env: THREE.Texture | null = null;
	private overlayKey = '';
	private state: ViewState | null = null;
	/** Erro de um modificador ou material, para a interface mostrar. */
	problem: string | null = null;

	constructor(private readonly host: EditorHost) {
		this.root.name = 'editor';
		host.scene.add(this.overlay, this.pivot);
		this.gizmo = new TransformControls(host.camera(), host.renderer.domElement);
		// Alças maiores para o dedo
		this.gizmo.setSize(matchMedia('(pointer: coarse)').matches ? 1.2 : 0.85);
		host.scene.add(this.gizmo.getHelper());
		this.outlineMat = new MeshBasicNodeMaterial({ color: ORANGE, side: THREE.BackSide, transparent: true });
		(this.outlineMat as Node).positionNode = T.positionLocal.add(T.attribute('vn', 'vec3').mul(T.uniform(0.004).onObjectUpdate(({ object, camera }: Node) => {
			const scale = object.getWorldScale(new THREE.Vector3());
			const size = Math.max((scale.x + scale.y + scale.z) / 3, 1e-6);
			const reach = camera.isOrthographicCamera ? (camera.top - camera.bottom) / camera.zoom : camera.position.distanceTo(object.getWorldPosition(new THREE.Vector3()));
			return (reach * 0.0035) / size;
		})));
		const circle = Array.from({ length: 49 }, (_, i) => new THREE.Vector3(Math.cos((i / 24) * Math.PI), Math.sin((i / 24) * Math.PI), 0));
		this.brushRing = new THREE.Line(new THREE.BufferGeometry().setFromPoints(circle), new THREE.LineBasicMaterial({ color: '#ffffff', depthTest: false, transparent: true }));
		this.brushRing.visible = false;
		this.brushRing.renderOrder = 20;
		this.cursorMark = this.lines([[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1]], '#ff5a5a', false);
		host.scene.add(this.brushRing, this.cursorMark);
	}

	/** Coloca o editor na cena; os objetos ficam na raiz do modelo, então valem também em Visualizar. */
	attach(): void {
		if (this.root.parent !== this.host.root) this.host.root.add(this.root);
	}

	private lines(points: Vec3[], color: string, depthTest = true): THREE.LineSegments {
		const g = new THREE.BufferGeometry().setFromPoints(points.map((p) => new THREE.Vector3(...p)));
		const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, depthTest, transparent: !depthTest }));
		l.renderOrder = depthTest ? 0 : 15;
		return l;
	}

	// ---------------------------------------------------------------- Texturas e materiais

	texture(im: ImageDoc): THREE.CanvasTexture {
		let t = this.textures.get(im.id);
		if (!t || t.ctx.canvas.width !== im.width || t.ctx.canvas.height !== im.height) {
			t?.tex.dispose();
			const canvas = document.createElement('canvas');
			canvas.width = im.width;
			canvas.height = im.height;
			const tex = new THREE.CanvasTexture(canvas);
			tex.colorSpace = im.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
			tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
			tex.anisotropy = 4;
			t = { data: null, tex, ctx: canvas.getContext('2d', { willReadFrequently: true })! };
			this.textures.set(im.id, t);
		}
		if (t.data !== im.data) {
			t.ctx.putImageData(new ImageData(im.data, im.width, im.height), 0, 0);
			t.data = im.data;
			t.tex.needsUpdate = true;
		}
		return t.tex;
	}

	/** Atualiza só o retângulo pintado, sem esperar o fim do traço. */
	updateTexture(im: ImageDoc, box: { x: number; y: number; w: number; h: number }): void {
		this.host.redraw();
		const t = this.textures.get(im.id);
		if (!t) return;
		t.ctx.putImageData(new ImageData(im.data, im.width, im.height), 0, 0, box.x, box.y, box.w, box.h);
		t.data = im.data;
		t.tex.needsUpdate = true;
	}

	lookup(doc: EditorDoc): TextureLookup {
		return (id, filter) => {
			const im = doc.images.find((x) => x.id === id);
			if (!im) return null;
			const tex = this.texture(im);
			const mag = filter === 'nearest' ? THREE.NearestFilter : THREE.LinearFilter;
			if (tex.magFilter !== mag) {
				tex.magFilter = mag;
				tex.needsUpdate = true;
			}
			return tex;
		};
	}

	private material(doc: EditorDoc, m: MaterialDoc | undefined): THREE.Material {
		if (!m) return this.solid;
		const images = m.graph.nodes.filter((n) => n.type === 'image').map((n) => {
			const im = doc.images.find((x) => x.id === n.values.image);
			return im ? im.id + im.width + 'x' + im.height : '-';
		}).join();
		const hit = this.materials.get(m.id);
		if (hit && hit.graph === m.graph && hit.images === images) return hit.mat;
		let mat: THREE.Material;
		try {
			mat = compileMaterial(m.graph, this.lookup(doc));
			mat.name = m.name;
		} catch (err) {
			this.problem = 'Material "' + m.name + '": ' + (err instanceof Error ? err.message : String(err));
			mat = new THREE.MeshBasicMaterial({ color: '#ff00ff' });
		}
		hit?.mat.dispose();
		this.materials.set(m.id, { graph: m.graph, images, mat });
		return mat;
	}

	// ---------------------------------------------------------------- Malhas

	private modifierKey(doc: EditorDoc, o: EdObject, list: readonly Modifier[], frame: number): string {
		return list.filter((x) => x.enabled).map((x) => {
			const target = x.kind === 'boolean' ? doc.objects.find((t) => t.id === x.params.target) : undefined;
			const extra = target ? [ref(target.mesh), ref(target.modifiers), objectMatrix(doc, target).elements.map((e) => e.toFixed(4)), objectMatrix(doc, o).elements.map((e) => e.toFixed(4))] : [];
			return JSON.stringify([x.kind, x.params, extra, x.kind === 'wave' ? frame : 0]);
		}).join('|');
	}

	/** Malha com os modificadores aplicados. */
	evaluated(doc: EditorDoc, o: EdObject, frame: number, depth = 0): PolyMesh {
		const base = o.mesh!;
		if (!o.modifiers.some((x) => x.enabled)) return base;
		const key = this.modifierKey(doc, o, o.modifiers, frame);
		const hit = this.evalCache.get(base);
		if (hit?.key === key) return hit.out;
		let out = base;
		try {
			out = applyModifiers(base, o.modifiers, {
				time: frame / doc.fps,
				boolean: meshBoolean,
				otherMesh: (id) => {
					const t = doc.objects.find((x) => x.id === id);
					if (!t?.mesh || t.id === o.id || depth > 3) return null;
					return transformMesh(this.evaluated(doc, t, frame, depth + 1), objectMatrix(doc, o).invert().multiply(objectMatrix(doc, t)));
				}
			});
		} catch (err) {
			this.problem = 'Modificador em "' + o.name + '": ' + (err instanceof Error ? err.message : String(err));
		}
		this.evalCache.set(base, { key, out });
		return out;
	}

	geometryOf(m: PolyMesh): { geometry: THREE.BufferGeometry; buffers: RenderBuffers } {
		const b = toRenderBuffers(m);
		const g = new THREE.BufferGeometry();
		g.setAttribute('position', new THREE.BufferAttribute(b.positions, 3));
		g.setAttribute('normal', new THREE.BufferAttribute(b.normals, 3));
		g.setAttribute('uv', new THREE.BufferAttribute(b.uvs, 2));
		// Sempre presente: materiais com o nó Cor de vértice leem este atributo
		g.setAttribute('color', new THREE.BufferAttribute(b.colors ?? new Float32Array(b.positions.length).fill(1), 3));
		const vn = m.vertNormals();
		const smooth = new Float32Array(b.positions.length);
		b.vertOf.forEach((v, i) => smooth.set([vn[v * 3]!, vn[v * 3 + 1]!, vn[v * 3 + 2]!], i * 3));
		g.setAttribute('vn', new THREE.BufferAttribute(smooth, 3));
		g.setIndex(new THREE.BufferAttribute(b.indices, 1));
		for (const x of b.groups) g.addGroup(x.start, x.count, x.material);
		return { geometry: g, buffers: b };
	}

	/** Pesos dos grupos de vértices → até quatro ossos por vértice de desenho. */
	skin(g: THREE.BufferGeometry, m: PolyMesh, vertOf: Uint32Array, names: string[]): void {
		const list = names.map((n) => m.groups[n]);
		const index = new Uint16Array(vertOf.length * 4);
		const weight = new Float32Array(vertOf.length * 4);
		vertOf.forEach((v, i) => {
			const top = list.map((w, b) => [w?.[v] ?? 0, b] as const).filter((x) => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, 4);
			const sum = top.reduce((s, x) => s + x[0], 0);
			if (!sum) weight[i * 4] = 1;
			top.forEach(([w, b], k) => {
				index[i * 4 + k] = b;
				weight[i * 4 + k] = w / sum;
			});
		});
		g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(index, 4));
		g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weight, 4));
	}

	private disposeRec(r: Rec): void {
		(r.guide?.material as THREE.Material | undefined)?.dispose();
		r.obj.removeFromParent();
		r.obj.traverse((x) => {
			if ((x as THREE.Mesh).geometry) (x as THREE.Mesh).geometry.dispose();
			if ((x as THREE.SkinnedMesh).isSkinnedMesh) (x as THREE.SkinnedMesh).skeleton.dispose();
		});
		(r.light as THREE.PointLight | undefined)?.dispose?.();
	}

	// ---------------------------------------------------------------- Sincronização

	sync(s: ViewState): void {
		this.host.redraw();
		this.state = s;
		this.problem = null;
		this.attach();
		const { doc } = s;
		this.setXray(s.xray && s.overlays);
		const alive = new Set(doc.objects.map((o) => o.id));
		for (const [id, r] of this.recs) if (!alive.has(id)) {
			this.disposeRec(r);
			this.recs.delete(id);
		}
		for (const o of doc.objects) {
			let r = this.recs.get(o.id);
			if (!r) {
				r = { obj: new THREE.Group() };
				r.obj.userData.id = o.id;
				this.recs.set(o.id, r);
			}
			r.obj.name = o.name;
		}
		for (const o of doc.objects) {
			const r = this.recs.get(o.id)!;
			const parent = (o.parent && this.recs.get(o.parent)?.obj) || this.root;
			if (r.obj.parent !== parent) parent.add(r.obj);
		}
		this.applyTransforms(doc);
		for (const o of doc.objects) if (o.kind === 'armature') this.syncArmature(o, s);
		this.root.updateMatrixWorld(true);
		for (const o of doc.objects) {
			const r = this.recs.get(o.id)!;
			if (o.kind === 'mesh') this.syncMesh(o, r, s);
			else if (o.guide) this.syncGuide(o, r, s);
			else if (o.kind !== 'armature') this.syncHelper(o, r, s);
			r.obj.visible = o.visible;
		}
		this.syncWorld(s);
		this.syncOverlay(s);
		this.cursorMark.position.set(...s.cursor);
		this.cursorMark.scale.setScalar(0.12);
		this.cursorMark.visible = s.overlays && (s.mode === 'object' || s.mode === 'edit');
		this.host.refresh();
	}

	/** Só posições, rotações, escalas e poses: usado ao arrastar e ao tocar a animação. */
	applyTransforms(doc: EditorDoc): void {
		this.host.redraw();
		for (const o of doc.objects) {
			const r = this.recs.get(o.id);
			if (!r) continue;
			r.obj.position.set(...o.pos);
			r.obj.rotation.set(...o.rot);
			r.obj.scale.set(...o.scale);
			if (r.bones && o.bones) for (const b of o.bones) {
				const bone = r.bones.get(b.name);
				if (!bone) continue;
				const parent = o.bones.find((x) => x.name === b.parent);
				const pose = this.state?.mode === 'edit' && this.state.active === o.id ? IDENTITY : (o.pose?.[b.name] ?? IDENTITY);
				const base = parent ? [b.head[0] - parent.head[0], b.head[1] - parent.head[1], b.head[2] - parent.head[2]] : b.head;
				bone.position.set(base[0]! + pose.pos[0], base[1]! + pose.pos[1], base[2]! + pose.pos[2]);
				bone.rotation.set(...pose.rot);
				bone.scale.set(...pose.scale);
			}
		}
	}

	private syncMesh(o: EdObject, r: Rec, s: ViewState): void {
		const { doc } = s;
		const active = s.active === o.id;
		const brush = active && (s.mode === 'sculpt' || s.mode === 'vertex' || s.mode === 'texture' || s.mode === 'weight');
		// Pincéis trabalham na malha original; o resto mostra o resultado dos modificadores
		const shown = brush ? o.mesh! : this.evaluated(doc, o, s.frame);
		const arm = o.armature ? doc.objects.find((x) => x.id === o.armature) : undefined;
		const armRec = arm && this.recs.get(arm.id);
		const skinned = Boolean(armRec?.bones?.size) && !brush && !(active && s.mode === 'edit');
		const key = [ref(shown), skinned ? ref(arm!.bones!) : 0].join();
		if (r.key !== key) {
			r.mesh?.geometry.dispose();
			r.mesh?.removeFromParent();
			r.outline?.removeFromParent();
			const { geometry, buffers } = this.geometryOf(shown);
			r.buffers = buffers;
			r.shown = shown;
			r.bvh = undefined;
			r.key = key;
			r.colorKey = undefined;
			r.material = undefined;
			if (skinned) {
				const names = arm!.bones!.map((b) => b.name);
				this.skin(geometry, shown, buffers.vertOf, names);
				const mesh = new THREE.SkinnedMesh(geometry, this.solid);
				mesh.frustumCulled = false;
				const armWorld = armRec!.obj.matrixWorld;
				const inverses = arm!.bones!.map((b) => armWorld.clone().multiply(new THREE.Matrix4().makeTranslation(...b.head)).invert());
				r.obj.add(mesh);
				mesh.updateMatrixWorld(true);
				mesh.bind(new THREE.Skeleton(names.map((n) => armRec!.bones!.get(n)!), inverses), mesh.matrixWorld.clone());
				r.mesh = mesh;
				r.outline = undefined;
			} else {
				r.mesh = new THREE.Mesh(geometry, this.solid);
				r.obj.add(r.mesh);
				r.outline = new THREE.Mesh(geometry, this.outlineMat);
				r.outline.raycast = () => undefined;
				r.outline.name = '.contorno';
				// Depois das malhas translúcidas: o miolo é barrado pela profundidade delas
				r.outline.renderOrder = 5;
				r.obj.add(r.outline);
			}
			r.mesh.castShadow = r.mesh.receiveShadow = true;
		}
		const mesh = r.mesh!;
		if (r.outline) r.outline.visible = s.overlays && s.mode === 'object' && s.selected.has(o.id);
		this.syncColors(o, r, s, brush);

		const mats = o.materials.map((id) => doc.materials.find((m) => m.id === id));
		const real = s.shading === 'material' || s.shading === 'rendered' || (active && s.mode === 'texture');
		const heat = active && (s.mode === 'weight' || s.mode === 'vertex' || (s.mode === 'sculpt' && Boolean(shown.groups[MASK_GROUP])));
		let next: THREE.Material | THREE.Material[];
		if (heat) next = this.painted;
		else if (s.shading === 'wireframe') next = this.wire;
		else if (real && mats.length) next = mats.length === 1 && r.buffers!.groups.every((g) => g.material === 0) ? this.material(doc, mats[0]) : Array.from({ length: Math.max(mats.length, ...r.buffers!.groups.map((g) => g.material + 1)) }, (_, i) => this.material(doc, mats[Math.min(i, mats.length - 1)]));
		else next = shown.color ? this.painted : this.solid;
		mesh.material = next;
	}

	/** Cor de desenho: pintura do vértice, mapa de peso ou máscara de escultura. */
	private syncColors(o: EdObject, r: Rec, s: ViewState, brush: boolean): void {
		const m = r.shown!;
		const weight = brush && s.mode === 'weight' ? (m.groups[s.bone ?? ''] ?? []) : null;
		const mask = brush && s.mode === 'sculpt' ? m.groups[MASK_GROUP] : undefined;
		const key = weight ? 'w' + s.bone + ref(m) : mask ? 'm' + ref(m) : 'c' + ref(m);
		if (r.colorKey === key) return;
		r.colorKey = key;
		this.paintColors(r, m, weight, mask);
	}

	private paintColors(r: Rec, m: PolyMesh, weight: number[] | null, mask: number[] | undefined): void {
		const attr = r.mesh!.geometry.getAttribute('color') as THREE.BufferAttribute;
		const a = attr.array as Float32Array;
		r.buffers!.vertOf.forEach((v, i) => {
			let c: ArrayLike<number>;
			if (weight) c = weightToHeatmapRgb(weight[v] ?? 0);
			else {
				const k = mask ? 1 - (mask[v] ?? 0) * 0.75 : 1;
				const base = mask && !m.color ? 0.45 : 1;
				c = [0, 1, 2].map((x) => (m.color?.[v * 3 + x] ?? base) * k);
			}
			a[i * 3] = c[0]!;
			a[i * 3 + 1] = c[1]!;
			a[i * 3 + 2] = c[2]!;
		});
		attr.needsUpdate = true;
	}

	/** Durante o traço: atualiza posições, normais e cores sem refazer a geometria. */
	liveMesh(id: string, m: PolyMesh, what: 'shape' | 'color', normals?: Float32Array): void {
		this.host.redraw();
		const r = this.recs.get(id);
		if (!r?.mesh || !r.buffers || r.buffers.vertOf.length === 0) return;
		const s = this.state!;
		if (what === 'color') {
			this.paintColors(r, m, s.mode === 'weight' ? (m.groups[s.bone ?? ''] ?? []) : null, s.mode === 'sculpt' ? m.groups[MASK_GROUP] : undefined);
			if (r.mesh.material !== this.painted) r.mesh.material = this.painted;
			this.host.refresh();
			return;
		}
		const g = r.mesh.geometry;
		const pos = g.getAttribute('position') as THREE.BufferAttribute;
		const nor = g.getAttribute('normal') as THREE.BufferAttribute;
		const vn = normals ?? m.vertNormals();
		const p = pos.array as Float32Array;
		const q = nor.array as Float32Array;
		r.buffers.vertOf.forEach((v, i) => {
			for (let k = 0; k < 3; k++) {
				p[i * 3 + k] = m.pos[v * 3 + k]!;
				q[i * 3 + k] = vn[v * 3 + k]!;
			}
		});
		const { indices, faceOf } = r.buffers;
		for (let t = 0; t < faceOf.length; t++) {
			const f = m.faces[faceOf[t]!]!;
			if (f.smooth) continue;
			const n = m.faceNormal(f);
			for (let k = 0; k < 3; k++) q.set(n, indices[t * 3 + k]! * 3);
		}
		pos.needsUpdate = nor.needsUpdate = true;
		g.computeBoundingSphere();
		r.bvh?.refit();
		this.host.refresh();
	}

	/** Raio X: a malha fica translúcida e deixa ver a guia e o que está atrás. */
	private setXray(on: boolean): void {
		for (const m of [this.solid, this.painted]) if (m.transparent !== on) {
			m.transparent = on;
			m.opacity = on ? 0.45 : 1;
			m.needsUpdate = true;
		}
	}

	private syncGuide(o: EdObject, r: Rec, s: ViewState): void {
		const g = o.guide!;
		const im = s.doc.images.find((x) => x.id === g.image);
		const key = [g.image, ref(im?.data), g.aspect, g.size, g.depth, g.alignedOnly].join();
		if (r.key !== key) {
			r.key = key;
			r.guide?.geometry.dispose();
			(r.guide?.material as THREE.Material | undefined)?.dispose();
			r.guide?.removeFromParent();
			r.helper?.removeFromParent();
			const [w, h] = [g.size * g.aspect, g.size];
			const mat = new MeshBasicNodeMaterial({ transparent: true, side: THREE.DoubleSide, depthWrite: false, depthTest: g.depth !== 'front', toneMapped: false });
			const color = im ? (T.texture as Node)(this.texture(im)) : T.vec4(1, 0, 1, 1);
			const opacity = T.uniform(g.opacity);
			// Perto de alinhada aparece inteira; de lado, some para não atrapalhar
			const facing = (T.normalView as Node).z.abs();
			const node = mat as Node;
			node.colorNode = color.rgb;
			node.opacityNode = color.a.mul(opacity).mul(g.alignedOnly ? facing.smoothstep(0.97, 0.995) : 1);
			if (g.depth === 'back') node.vertexNode = atFarPlane();
			mat.userData.opacity = opacity;
			r.guide = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
			r.guide.name = '.guia';
			r.guide.renderOrder = g.depth === 'front' ? 12 : -5;
			r.guide.raycast = () => undefined;
			const c: Vec3[] = [[-w / 2, -h / 2, 0], [w / 2, -h / 2, 0], [w / 2, h / 2, 0], [-w / 2, h / 2, 0]];
			r.helper = this.lines(c.flatMap((p, i) => [p, c[(i + 1) % 4]!]), '#ff9d2e', false);
			r.obj.add(r.guide, r.helper);
		}
		(r.guide!.material as THREE.Material).userData.opacity.value = g.opacity;
		r.guide!.visible = s.overlays;
		r.helper!.visible = s.overlays && s.selected.has(o.id);
	}

	private syncHelper(o: EdObject, r: Rec, s: ViewState): void {
		const key = JSON.stringify([o.light, o.fov, o.kind]);
		if (r.key !== key) {
			r.helper?.removeFromParent();
			r.light?.removeFromParent();
			r.key = key;
			r.light = undefined;
			let pts: Vec3[];
			if (o.kind === 'light') {
				const l = o.light!;
				const color = new THREE.Color(l.color);
				const spot = (l.angle * Math.PI) / 360;
				if (l.type === 'sun') r.light = new THREE.DirectionalLight(color, l.power);
				else if (l.type === 'spot') r.light = new THREE.SpotLight(color, l.power * 0.08, 0, spot, 0.3);
				else if (l.type === 'area') r.light = new THREE.SpotLight(color, l.power * 0.08, 0, Math.PI / 2.2, 1);
				else r.light = new THREE.PointLight(color, l.power * 0.08);
				if (r.light instanceof THREE.DirectionalLight || r.light instanceof THREE.SpotLight) {
					// As luzes apontam para -Z do objeto, como no Blender
					r.light.target.position.set(0, 0, -1);
					r.light.add(r.light.target);
				}
				r.light.castShadow = true;
				const shadow = (r.light as THREE.SpotLight).shadow;
				shadow.mapSize.set(1024, 1024);
				shadow.bias = -0.0005;
				shadow.normalBias = 0.02;
				if (shadow.camera instanceof THREE.OrthographicCamera) Object.assign(shadow.camera, { left: -12, right: 12, top: 12, bottom: -12, near: -20, far: 60 });
				if (l.size) (shadow as { radius: number }).radius = 1 + l.size * 4;
				r.obj.add(r.light);
				const ring: Vec3[] = [];
				for (let i = 0; i < 16; i++) for (const k of [i, i + 1]) ring.push([Math.cos((k / 8) * Math.PI) * 0.15, Math.sin((k / 8) * Math.PI) * 0.15, 0]);
				const reach = l.type === 'point' ? 0.15 : 0.9;
				pts = [...ring, ...ring.map(([x, y]): Vec3 => [x, 0, y]), [0, 0, 0], [0, 0, -reach]];
				if (l.type === 'spot') for (let i = 0; i < 4; i++) pts.push([0, 0, 0], [Math.cos((i * Math.PI) / 2) * Math.tan(spot) * 0.9, Math.sin((i * Math.PI) / 2) * Math.tan(spot) * 0.9, -0.9]);
			} else if (o.kind === 'camera') {
				const h = Math.tan(((o.fov ?? 45) * Math.PI) / 360) * 0.8;
				const w = h * 1.777;
				const c: Vec3[] = [[-w, -h, -0.8], [w, -h, -0.8], [w, h, -0.8], [-w, h, -0.8]];
				pts = c.flatMap((p, i) => [[0, 0, 0] as Vec3, p, p, c[(i + 1) % 4]!]);
				pts.push([-w * 0.5, h * 1.15, -0.8], [0, h * 1.7, -0.8], [0, h * 1.7, -0.8], [w * 0.5, h * 1.15, -0.8], [w * 0.5, h * 1.15, -0.8], [-w * 0.5, h * 1.15, -0.8]);
			} else pts = [[-0.5, 0, 0], [0.5, 0, 0], [0, -0.5, 0], [0, 0.5, 0], [0, 0, -0.5], [0, 0, 0.5]];
			r.helper = this.lines(pts, '#0b0d11');
			r.obj.add(r.helper);
		}
		r.helper!.visible = s.overlays;
		((r.helper as THREE.LineSegments).material as THREE.LineBasicMaterial).color.copy(s.selected.has(o.id) ? ORANGE : new THREE.Color('#a9b2c1'));
		if (r.light) r.light.visible = s.shading === 'rendered';
	}

	private syncArmature(o: EdObject, s: ViewState): void {
		const r = this.recs.get(o.id)!;
		const list = o.bones ?? [];
		const key = String(ref(list));
		if (r.key !== key) {
			r.key = key;
			r.obj.children.filter((c) => (c as THREE.Bone).isBone || c === r.helper).forEach((c) => c.removeFromParent());
			r.bones = new Map(list.map((b) => {
				const bone = new THREE.Bone();
				bone.name = b.name;
				return [b.name, bone];
			}));
			for (const b of list) (b.parent ? (r.bones.get(b.parent) ?? r.obj) : r.obj).add(r.bones.get(b.name)!);
			for (const b of list) {
				const tail = new THREE.Vector3(b.tail[0] - b.head[0], b.tail[1] - b.head[1], b.tail[2] - b.head[2]);
				const l = tail.length() || 0.01;
				const side = l * 0.1;
				const mid: Vec3[] = [[side, side, 0], [-side, side, 0], [-side, -side, 0], [side, -side, 0]].map(([x, y]) => [x!, l * 0.12, y!]);
				const pts = mid.flatMap((p, i) => [[0, 0, 0] as Vec3, p, p, mid[(i + 1) % 4]!, p, [0, l, 0] as Vec3]);
				const shape = this.lines(pts, '#ffffff', false);
				shape.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tail.clone().normalize());
				shape.name = '.osso';
				r.bones.get(b.name)!.add(shape);
			}
			this.applyTransforms(s.doc);
		}
		for (const [name, bone] of r.bones ?? []) {
			const shape = bone.children.find((c) => c.name === '.osso') as THREE.LineSegments | undefined;
			if (!shape) continue;
			shape.visible = s.overlays;
			const picking = s.active === o.id && (s.mode === 'pose' || s.mode === 'edit');
			(shape.material as THREE.LineBasicMaterial).color.set(picking && s.bone === name ? '#4fd1ff' : s.selected.has(o.id) ? '#ff9d2e' : '#cfd6e2');
		}
	}

	private syncWorld(s: ViewState): void {
		const { scene, renderer, studioLights } = this.host;
		const rendered = s.shading === 'rendered';
		const lit = rendered || s.shading === 'material';
		for (const l of studioLights) l.visible = !rendered;
		if (lit && !this.env) {
			const gen = new PMREMGenerator(renderer);
			this.env = gen.fromScene(new RoomEnvironment(), 0.04).texture;
		}
		scene.environment = lit ? this.env : null;
		scene.environmentIntensity = rendered ? s.doc.world.strength * 0.35 : 0.6;
		(scene.background as THREE.Color).set(rendered ? s.doc.world.color : EDIT_BACKGROUND);
		(this.grid?.material as THREE.LineBasicMaterial | undefined)?.color.setScalar(rendered ? 1 : 2.4);
		renderer.shadowMap.enabled = true;
	}

	private get grid(): THREE.GridHelper | undefined {
		return this.host.scene.children.find((c) => c.type === 'GridHelper') as THREE.GridHelper | undefined;
	}

	/** De frente ou de lado, a grade do chão vira um risco: ela gira para ficar de frente para a vista. */
	alignGrid(side: ViewSide | null): void {
		this.grid?.rotation.set(side === 'front' || side === 'back' ? Math.PI / 2 : 0, 0, side === 'right' || side === 'left' ? Math.PI / 2 : 0);
		this.host.redraw();
	}

	/** Ao sair do editor: some com gizmos e contornos, mantém os objetos. */
	idle(): void {
		this.host.redraw();
		if (!this.state) return;
		this.gizmo.detach();
		this.brushRing.visible = this.cursorMark.visible = false;
		this.sync({ ...this.state, mode: 'object', selected: new Set(), active: null, overlays: false, shading: this.state.shading === 'solid' || this.state.shading === 'wireframe' ? 'material' : this.state.shading });
		this.cursorMark.visible = false;
		if (this.state.shading !== 'rendered') (this.host.scene.background as THREE.Color).set('#0f1115');
		this.alignGrid(null);
		(this.grid?.material as THREE.LineBasicMaterial | undefined)?.color.setScalar(1);
	}

	// ---------------------------------------------------------------- Malha de edição

	private syncOverlay(s: ViewState): void {
		const o = s.mode === 'edit' ? s.doc.objects.find((x) => x.id === s.active) : undefined;
		const m = o?.mesh;
		const key = m && s.overlays ? [ref(m), ref(s.sel), s.selectMode, s.xray].join() : '';
		if (key === this.overlayKey) {
			if (o) this.placeOverlay(o.id);
			return;
		}
		this.overlayKey = key;
		this.clearOverlay();
		if (!o || !m || !key) return;
		this.buildOverlay(m, s);
		this.placeOverlay(o.id);
	}

	private clearOverlay(): void {
		for (const c of [...this.overlay.children]) {
			c.removeFromParent();
			(c as THREE.Mesh).geometry?.dispose();
			if (c instanceof THREE.Sprite) c.material.dispose();
		}
	}

	private placeOverlay(id: string): void {
		const r = this.recs.get(id);
		if (!r) return;
		r.obj.updateWorldMatrix(true, false);
		this.overlay.matrixAutoUpdate = false;
		this.overlay.matrix.copy(r.obj.matrixWorld);
		this.overlay.matrixWorldNeedsUpdate = true;
	}

	/** Arrastando vértices: refaz só as linhas e os pontos. */
	liveOverlay(m: PolyMesh): void {
		if (!this.state) return;
		this.clearOverlay();
		this.buildOverlay(m, this.state);
		this.overlayKey = 'vivo';
	}

	private buildOverlay(m: PolyMesh, s: ViewState): void {
		const { sel } = s;
		const edges = m.topology().edges;
		const pos = new Float32Array(edges.size * 6);
		const col = new Float32Array(edges.size * 6);
		let i = 0;
		for (const [k, e] of edges) {
			pos.set([...m.getVert(e.a), ...m.getVert(e.b)], i * 6);
			const on = sel.edges.has(k);
			const base = m.seams.has(k) ? SEAM : DARK;
			const ca = on || (s.selectMode === 'vert' && sel.verts.has(e.a)) ? ORANGE : base;
			const cb = on || (s.selectMode === 'vert' && sel.verts.has(e.b)) ? ORANGE : base;
			col.set([ca.r, ca.g, ca.b, cb.r, cb.g, cb.b], i * 6);
			i++;
		}
		const lg = new THREE.BufferGeometry();
		lg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
		lg.setAttribute('color', new THREE.BufferAttribute(col, 3));
		const lineMat = new LineBasicNodeMaterial({ vertexColors: true, depthTest: !s.xray, transparent: s.xray });
		(lineMat as Node).vertexNode = towardCamera();
		const lines = new THREE.LineSegments(lg, lineMat);
		lines.frustumCulled = false;
		lines.renderOrder = 5;
		this.overlay.add(lines);

		if (sel.faces.size) {
			const piece = toRenderBuffers(Object.assign(Object.create(Object.getPrototypeOf(m) as object) as PolyMesh, { pos: m.pos, color: null, groups: {}, faces: [...sel.faces].map((f) => m.faces[f]!) }));
			const fg = new THREE.BufferGeometry();
			fg.setAttribute('position', new THREE.BufferAttribute(piece.positions, 3));
			fg.setIndex(new THREE.BufferAttribute(piece.indices, 1));
			this.faceMat.depthTest = !s.xray;
			const faces = new THREE.Mesh(fg, this.faceMat);
			faces.frustumCulled = false;
			faces.renderOrder = 4;
			this.overlay.add(faces);
		}
		if (s.selectMode === 'edge') return;
		const dots = s.selectMode === 'vert' ? Array.from({ length: m.vertCount }, (_, v) => ({ p: m.getVert(v), on: sel.verts.has(v) })) : m.faces.length <= 20_000 ? m.faces.map((f, k) => ({ p: m.faceCenter(f), on: sel.faces.has(k) })) : [];
		if (!dots.length) return;
		const dp = new Float32Array(dots.length * 3);
		const dc = new Float32Array(dots.length * 3);
		dots.forEach((d, k) => {
			dp.set(d.p, k * 3);
			(d.on ? ORANGE : s.selectMode === 'vert' ? DARK : WHITE).toArray(dc, k * 3);
		});
		// Pontos maiores que 1 px só existem como sprites instanciados no WebGPURenderer
		const mat = new PointsNodeMaterial({ size: s.selectMode === 'vert' ? 6 : 4, sizeAttenuation: false, depthTest: !s.xray, transparent: true }) as PointsNodeMaterial & Record<string, Node>;
		mat.positionNode = T.instancedBufferAttribute(new THREE.InstancedBufferAttribute(dp, 3));
		mat.colorNode = T.instancedBufferAttribute(new THREE.InstancedBufferAttribute(dc, 3));
		const sprite = new THREE.Sprite(mat as unknown as THREE.SpriteMaterial) as THREE.Sprite & { count: number };
		sprite.count = dots.length;
		sprite.frustumCulled = false;
		sprite.renderOrder = 6;
		this.overlay.add(sprite);
	}

	// ---------------------------------------------------------------- O que está sob o cursor

	ndc(x: number, y: number): THREE.Vector2 {
		const r = this.host.renderer.domElement.getBoundingClientRect();
		return new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
	}

	ray(x: number, y: number): THREE.Ray {
		const c = new THREE.Raycaster();
		const cam = this.host.camera();
		cam.updateMatrixWorld();
		c.setFromCamera(this.ndc(x, y), cam);
		return c.ray;
	}

	worldMatrix(id: string): THREE.Matrix4 {
		const o = this.recs.get(id)?.obj;
		o?.updateWorldMatrix(true, false);
		return o?.matrixWorld.clone() ?? new THREE.Matrix4();
	}

	/** Ponto local arrastado no plano da câmera que passa por start. */
	dragPoint(id: string, start: Vec3, x: number, y: number): Vec3 {
		const world = this.worldMatrix(id);
		const p = new THREE.Vector3(...start).applyMatrix4(world);
		const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.host.camera().getWorldDirection(new THREE.Vector3()), p);
		const q = this.ray(x, y).intersectPlane(plane, new THREE.Vector3()) ?? p;
		return q.applyMatrix4(world.invert()).toArray() as Vec3;
	}

	/** Raio do pincel em pixels → unidades do mundo e do objeto, na profundidade do ponto. */
	brushSize(id: string, point: Vec3, pixels: number): { world: number; local: number } {
		const matrix = this.worldMatrix(id);
		const cam = this.host.camera();
		const h = this.host.renderer.domElement.getBoundingClientRect().height;
		const p = new THREE.Vector3(...point).applyMatrix4(matrix);
		const span = cam instanceof THREE.OrthographicCamera ? (cam.top - cam.bottom) / cam.zoom : 2 * Math.tan((cam.fov * Math.PI) / 360) * p.distanceTo(cam.position);
		const world = (pixels / h) * span;
		return { world, local: world / (matrix.getMaxScaleOnAxis() || 1) };
	}

	/** Direita e cima da câmera e direção do olhar, no espaço do objeto. */
	viewAxes(id: string): { right: Vec3; up: Vec3; look: Vec3 } {
		const inv = this.worldMatrix(id).invert();
		const e = this.host.camera().matrixWorld;
		const dir = (k: number): Vec3 => new THREE.Vector3().setFromMatrixColumn(e, k).transformDirection(inv).toArray() as Vec3;
		const back = dir(2);
		return { right: dir(0), up: dir(1), look: [-back[0], -back[1], -back[2]] };
	}

	/** Olha ao longo de um eixo; null mantém a direção e só enquadra. */
	lookFrom(dir: Vec3 | null, box: THREE.Box3 | null): void {
		const { controls } = this.host;
		const cam = this.host.camera();
		const target = box && !box.isEmpty() ? box.getCenter(new THREE.Vector3()) : controls.target.clone();
		const full = box && !box.isEmpty() ? box.getSize(new THREE.Vector3()) : null;
		const screen = this.host.renderer.domElement.getBoundingClientRect();
		// Numa tela estreita é a largura que limita
		const reach = full ? Math.max(full.length() * 2.1 * Math.max(1, (0.75 * screen.height) / Math.max(screen.width, 1)), 0.5) : cam.position.distanceTo(controls.target);
		const d = dir ? new THREE.Vector3(...dir) : cam.position.clone().sub(controls.target).normalize();
		// Direto de cima, OrbitControls precisa de um desvio mínimo para ter um "para cima"
		if (Math.abs(d.y) > 0.999) d.z += 1e-4;
		controls.target.copy(target);
		cam.position.copy(target).addScaledVector(d.normalize(), reach);
		if (cam instanceof THREE.OrthographicCamera && box) {
			// De frente dá para medir: preenche o espaço livre entre as barras
			const [w, h] = !dir || !full ? [0, 0] : dir[0] ? [full.z, full.y] : dir[1] ? [full.x, full.z] : [full.x, full.y];
			const free = [Math.max(screen.width - 130, 80), Math.max(screen.height - (screen.height < 420 ? 130 : 250), 80)] as const;
			const tight = Math.max(h / free[1], w / free[0]) * screen.height * 1.04;
			cam.zoom = (cam.top - cam.bottom) / (tight || reach);
			cam.updateProjectionMatrix();
		}
		controls.maxDistance = Math.max(reach * 20, 100);
		controls.update();
		this.host.refresh();
	}

	boxOf(idList: Iterable<string>, verts?: Iterable<number>, m?: PolyMesh): THREE.Box3 {
		const box = new THREE.Box3();
		for (const id of idList) {
			const r = this.recs.get(id);
			if (!r) continue;
			if (verts && m) {
				const w = this.worldMatrix(id);
				for (const v of verts) box.expandByPoint(new THREE.Vector3(...m.getVert(v)).applyMatrix4(w));
			} else if (r.mesh ?? r.guide) box.union(new THREE.Box3().setFromObject((r.mesh ?? r.guide)!));
			else box.expandByPoint(new THREE.Vector3().setFromMatrixPosition(this.worldMatrix(id)));
		}
		return box;
	}

	/** Renderiza uma imagem parada pela câmera da cena (ou pela vista atual). */
	async still(camera: EdObject | undefined, width: number, height: number): Promise<Blob> {
		const { renderer, scene } = this.host;
		const s = this.state!;
		let cam = this.host.camera().clone();
		if (camera) {
			cam = new THREE.PerspectiveCamera(camera.fov ?? 45, width / height, 0.05, 1000);
			this.worldMatrix(camera.id).decompose(cam.position, cam.quaternion, new THREE.Vector3());
		} else if (cam instanceof THREE.PerspectiveCamera) cam.aspect = width / height;
		cam.updateProjectionMatrix();
		cam.updateMatrixWorld();
		const ratio = renderer.getPixelRatio();
		const size = renderer.getSize(new THREE.Vector2());
		const hidden = scene.children.filter((c) => c.visible && ((c as THREE.GridHelper).type === 'GridHelper' || c === this.gizmo.getHelper()));
		this.sync({ ...s, mode: 'object', overlays: false, shading: 'rendered' });
		hidden.forEach((c) => (c.visible = false));
		const canvas = renderer.domElement;
		const style = [canvas.style.width, canvas.style.height];
		try {
			renderer.setPixelRatio(1);
			renderer.setSize(width, height, false);
			// Duas passadas: a primeira compila materiais e sombras
			await renderer.compileAsync(scene, cam);
			renderer.render(scene, cam);
			renderer.render(scene, cam);
			return await new Promise<Blob>((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error('O navegador não devolveu a imagem.'))), 'image/png'));
		} finally {
			renderer.setPixelRatio(ratio);
			renderer.setSize(size.x, size.y, false);
			[canvas.style.width, canvas.style.height] = style as [string, string];
			hidden.forEach((c) => (c.visible = true));
			this.sync(s);
		}
	}

	/** Projeta um ponto do mundo em pixels da tela. */
	screen(p: THREE.Vector3): { x: number; y: number; z: number } {
		const r = this.host.renderer.domElement.getBoundingClientRect();
		const q = p.clone().project(this.host.camera());
		return { x: r.left + ((q.x + 1) / 2) * r.width, y: r.top + ((1 - q.y) / 2) * r.height, z: q.z };
	}

	hitMesh(id: string, x: number, y: number): { point: Vec3; normal: Vec3; face: number; distance: number } | null {
		const r = this.recs.get(id);
		if (!r?.mesh || !r.buffers?.indices.length || !r.obj.visible) return null;
		r.bvh ??= new MeshBVH(r.mesh.geometry, { indirect: true });
		const world = this.worldMatrix(id);
		const ray = this.ray(x, y);
		const local = ray.clone().applyMatrix4(world.clone().invert());
		const hit = r.bvh.raycastFirst(local, THREE.DoubleSide);
		if (!hit || hit.faceIndex === undefined || hit.faceIndex === null) return null;
		const n = hit.face!.normal;
		return {
			point: hit.point.toArray() as Vec3,
			normal: n.dot(local.direction) > 0 ? [-n.x, -n.y, -n.z] : [n.x, n.y, n.z],
			face: r.buffers.faceOf[hit.faceIndex]!,
			distance: hit.point.clone().applyMatrix4(world).distanceTo(ray.origin)
		};
	}

	pickObject(doc: EditorDoc, x: number, y: number, slop: number): string | null {
		let best: { id: string; d: number } | null = null;
		for (const o of doc.objects) {
			if (!o.visible) continue;
			if (o.guide) {
				const d = o.guide.locked ? null : this.hitGuide(o, x, y);
				if (d !== null && (!best || d < best.d)) best = { id: o.id, d };
				continue;
			}
			if (o.kind === 'mesh') {
				const h = this.hitMesh(o.id, x, y);
				if (h && (!best || h.distance < best.d)) best = { id: o.id, d: h.distance };
				continue;
			}
			const near = o.kind === 'armature' ? this.pickBone(o.id, x, y, slop) !== null : (() => {
				const q = this.screen(new THREE.Vector3().setFromMatrixPosition(this.worldMatrix(o.id)));
				return q.z < 1 && Math.hypot(q.x - x, q.y - y) < slop + 8;
			})();
			// Luzes, câmeras e ossos ganham da malha atrás deles
			if (near) return o.id;
		}
		return best?.id ?? null;
	}

	/** Distância até uma guia destravada; as de fundo perdem para qualquer objeto. */
	private hitGuide(o: EdObject, x: number, y: number): number | null {
		const ray = this.ray(x, y);
		const p = ray.clone().applyMatrix4(this.worldMatrix(o.id).invert()).intersectPlane(new THREE.Plane(new THREE.Vector3(0, 0, 1), 0), new THREE.Vector3());
		const g = o.guide!;
		if (!p || Math.abs(p.x) > (g.size * g.aspect) / 2 || Math.abs(p.y) > g.size / 2) return null;
		return g.depth === 'front' ? 0 : g.depth === 'back' ? 1e9 : p.applyMatrix4(this.worldMatrix(o.id)).distanceTo(ray.origin);
	}

	pickBone(id: string, x: number, y: number, slop: number): string | null {
		const r = this.recs.get(id);
		let best: { name: string; d: number } | null = null;
		for (const [name, bone] of r?.bones ?? []) {
			bone.updateWorldMatrix(true, true);
			const shape = bone.children.find((c) => c.name === '.osso') as THREE.LineSegments | undefined;
			if (!shape) continue;
			const p = shape.geometry.getAttribute('position');
			const tail = new THREE.Vector3().fromBufferAttribute(p, 5).applyMatrix4(shape.matrixWorld);
			const a = this.screen(new THREE.Vector3().setFromMatrixPosition(shape.matrixWorld));
			const b = this.screen(tail);
			const d = segmentDistance(x, y, a, b).d;
			if (a.z < 1 && d < slop + 4 && (!best || d < best.d)) best = { name, d };
		}
		return best?.name ?? null;
	}

	/** Vértice, aresta ou face mais próxima do cursor, respeitando o que está escondido atrás. */
	pickElement(id: string, m: PolyMesh, mode: SelectMode, x: number, y: number, slop: number, xray: boolean): number | EdgeKey | null {
		const world = this.worldMatrix(id);
		const cage = this.cageHit(id, m, x, y, world);
		if (mode === 'face') return cage?.face ?? null;
		const cam = this.host.camera();
		const eye = new THREE.Vector3().setFromMatrixPosition(cam.matrixWorld);
		const project = this.projector(world);
		const visible = (v: THREE.Vector3): boolean => {
			if (xray) return true;
			const q = this.screen(v);
			const h = this.cageHit(id, m, q.x, q.y, world);
			const d = v.distanceTo(eye);
			return !h || h.distance >= d - Math.max(d * 0.004, 1e-4);
		};
		const found: { key: number; d: number; at: THREE.Vector3 }[] = [];
		if (mode === 'vert') {
			for (let v = 0; v < m.vertCount; v++) {
				const p = project(m.pos[v * 3]!, m.pos[v * 3 + 1]!, m.pos[v * 3 + 2]!);
				const d = Math.hypot(p.x - x, p.y - y);
				if (p.z < 1 && d < slop) found.push({ key: v, d, at: new THREE.Vector3(...m.getVert(v)).applyMatrix4(world) });
			}
		} else {
			for (const [k, e] of m.topology().edges) {
				const a = project(...m.getVert(e.a));
				const b = project(...m.getVert(e.b));
				if (a.z >= 1 || b.z >= 1) continue;
				const { d, t } = segmentDistance(x, y, a, b);
				if (d < slop) found.push({ key: k, d, at: new THREE.Vector3(...m.getVert(e.a)).lerp(new THREE.Vector3(...m.getVert(e.b)), t).applyMatrix4(world) });
			}
		}
		found.sort((a, b) => a.d - b.d);
		return found.slice(0, 24).find((f) => visible(f.at))?.key ?? null;
	}

	private cage: { mesh: PolyMesh; stamp: number; geometry: THREE.BufferGeometry; faceOf: Uint32Array; bvh: MeshBVH } | null = null;

	/** Raio contra a malha base (sem modificadores), que é a que se edita. */
	private cageHit(id: string, m: PolyMesh, x: number, y: number, world: THREE.Matrix4): { face: number; distance: number } | null {
		void id;
		if (!m.faces.length) return null;
		if (this.cage?.mesh !== m) {
			this.cage?.geometry.dispose();
			const { geometry, buffers } = this.geometryOf(m);
			this.cage = { mesh: m, stamp: 0, geometry, faceOf: buffers.faceOf, bvh: new MeshBVH(geometry, { indirect: true }) };
		}
		const ray = this.ray(x, y);
		const hit = this.cage.bvh.raycastFirst(ray.clone().applyMatrix4(world.clone().invert()), THREE.DoubleSide);
		if (!hit) return null;
		return { face: this.cage.faceOf[hit.faceIndex!]!, distance: hit.point.applyMatrix4(world).distanceTo(ray.origin) };
	}

	private projector(world: THREE.Matrix4): (x: number, y: number, z: number) => { x: number; y: number; z: number } {
		const cam = this.host.camera();
		const e = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).multiply(world).elements;
		const r = this.host.renderer.domElement.getBoundingClientRect();
		return (x, y, z) => {
			const w = e[3]! * x + e[7]! * y + e[11]! * z + e[15]!;
			if (w <= 0) return { x: -1e6, y: -1e6, z: 2 };
			return {
				x: r.left + (((e[0]! * x + e[4]! * y + e[8]! * z + e[12]!) / w + 1) / 2) * r.width,
				y: r.top + ((1 - (e[1]! * x + e[5]! * y + e[9]! * z + e[13]!) / w) / 2) * r.height,
				z: (e[2]! * x + e[6]! * y + e[10]! * z + e[14]!) / w
			};
		};
	}

	/** Seleção por retângulo. */
	boxVerts(id: string, m: PolyMesh, box: { x0: number; y0: number; x1: number; y1: number }, xray: boolean): number[] {
		const world = this.worldMatrix(id);
		const project = this.projector(world);
		const eye = new THREE.Vector3().setFromMatrixPosition(this.host.camera().matrixWorld);
		const out: number[] = [];
		for (let v = 0; v < m.vertCount; v++) {
			const p = project(m.pos[v * 3]!, m.pos[v * 3 + 1]!, m.pos[v * 3 + 2]!);
			if (p.z >= 1 || p.x < box.x0 || p.x > box.x1 || p.y < box.y0 || p.y > box.y1) continue;
			if (!xray) {
				const d = new THREE.Vector3(...m.getVert(v)).applyMatrix4(world).distanceTo(eye);
				const h = this.cageHit(id, m, p.x, p.y, world);
				if (h && h.distance < d - Math.max(d * 0.004, 1e-4)) continue;
			}
			out.push(v);
		}
		return out;
	}

	showBrush(id: string, hit: { point: Vec3; normal: Vec3 } | null, radius: number, color = '#ffffff'): void {
		this.brushRing.visible = Boolean(hit);
		if (hit) {
			const world = this.worldMatrix(id);
			this.brushRing.position.set(...hit.point).applyMatrix4(world);
			const n = new THREE.Vector3(...hit.normal).transformDirection(world);
			this.brushRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
			this.brushRing.scale.setScalar(radius);
			(this.brushRing.material as THREE.LineBasicMaterial).color.set(color);
		}
		this.host.refresh();
	}

	record(id: string): { mesh?: THREE.Mesh; buffers?: RenderBuffers; shown?: PolyMesh } | undefined {
		return this.recs.get(id);
	}

	dispose(): void {
		this.clearOverlay();
		for (const r of this.recs.values()) this.disposeRec(r);
		this.recs.clear();
		for (const t of this.textures.values()) t.tex.dispose();
		for (const m of this.materials.values()) m.mat.dispose();
		this.cage?.geometry.dispose();
		this.env?.dispose();
		this.gizmo.detach();
		this.gizmo.dispose();
		this.gizmo.getHelper().removeFromParent();
		this.root.removeFromParent();
		this.overlay.removeFromParent();
		this.brushRing.removeFromParent();
		this.cursorMark.removeFromParent();
	}
}

function segmentDistance(x: number, y: number, a: { x: number; y: number }, b: { x: number; y: number }): { d: number; t: number } {
	const [dx, dy] = [b.x - a.x, b.y - a.y];
	const l = dx * dx + dy * dy;
	const t = l ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l)) : 0;
	return { d: Math.hypot(a.x + dx * t - x, a.y + dy * t - y), t };
}
