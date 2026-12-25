import * as THREE from 'three';
import { EditorViewport, objectMatrix, transformMesh, type EditorHost, type EditorMode, type Shading, type ViewState } from '$lib/adapters/editor/viewport';
import { TransformSession, type Constraint, type PivotMode, type TransformKind } from '$lib/adapters/editor/transform-session';
import { buildExport, importScene } from '$lib/adapters/editor/scene-io';
import { editKeys, insertKey, poseAt } from '$lib/core/editor/animation';
import {
	createImage, createMaterial, createObject, descendants, DocHistory, emptyDoc, findObject, IDENTITY, newId, patchObject, removeObjects, uniqueName,
	type AnimProp, type EdBone, type EditorDoc, type EdObject, type GuideData, type ImageDoc, type LightType, type MaterialDoc, type ObjectKind, type Transform
} from '$lib/core/editor/document';
import { canRun, defaultParams, findOperator, MESH_OPERATORS } from '$lib/core/editor/operators';
import { MultiTap } from '$lib/core/editor/multi-tap';
import { loadDoc, saveDoc } from '$lib/core/editor/serialize';
import { createNode, defaultGraph, imageFor, setNodeValue, type PropValue, type ShaderGraph } from '$lib/core/editor/shader-graph';
import * as ops from '$lib/core/mesh/edit-ops';
import { applyModifier, createModifier, mirrorName, type Modifier, type ModifierKind, type ParamSpec, type ParamValue } from '$lib/core/mesh/modifiers';
import { PolyMesh, type EdgeKey, type Vec3 } from '$lib/core/mesh/poly-mesh';
import { createMannequin } from '$lib/core/mesh/mannequin';
import { createPrimitive, MESH_PRIMITIVES, type MeshPrimitive } from '$lib/core/mesh/primitives';
import { paintTexture, paintVerts, paintWeights, SCULPT_BRUSHES, SculptStroke, type PaintBlend, type SculptKind } from '$lib/core/mesh/sculpt';
import * as pick from '$lib/core/mesh/selection';
import type { SelectMode, Selection } from '$lib/core/mesh/selection';
import { autoWeights, presetBones, type RigPreset } from '$lib/core/mesh/skinning';
import { curvePath, extrudeOutline, facingSide, fromPlane, latheProfile, planeOf, simplifyPath, toPlane, tubePath, type SketchKind, type SketchPlane, type Vec2, type ViewSide } from '$lib/core/mesh/sketch';
import { smartProject } from '$lib/core/mesh/uv';

export type Tool = 'select' | 'box' | 'move' | 'rotate' | 'scale' | 'knife' | 'cursor' | 'draw';
export type StartKind = 'cube' | 'sculpt' | 'symmetric' | 'draw' | 'guide' | 'mannequin' | 'empty';
export type PaintChannel = 'color' | 'roughness' | 'metallic' | 'emission' | 'bump';
export type Dock = 'none' | 'nodes' | 'uv' | 'timeline';

interface Snapshot {
	doc: EditorDoc;
	selected: ReadonlySet<string>;
	active: string | null;
	mode: EditorMode;
	sel: Selection;
	bone: string | null;
}

interface LastOp {
	label: string;
	specs: ParamSpec[];
	params: Record<string, ParamValue>;
	before: Snapshot;
	run(params: Record<string, ParamValue>): void;
}

export interface ModalState {
	kind: TransformKind;
	constraint: Constraint;
	typed: string;
}

export interface SketchState {
	plane: SketchPlane;
	side: ViewSide;
	points: Vec2[];
	past: Vec2[][];
}

export const SIDE_LABELS: Record<ViewSide, string> = { front: 'Frente', back: 'Trás', right: 'Direita', left: 'Esquerda', top: 'Topo', bottom: 'Baixo' };
const SIDES: Record<ViewSide, { dir: Vec3; rot: Vec3 }> = {
	front: { dir: [0, 0, 1], rot: [0, 0, 0] }, back: { dir: [0, 0, -1], rot: [0, Math.PI, 0] },
	right: { dir: [1, 0, 0], rot: [0, Math.PI / 2, 0] }, left: { dir: [-1, 0, 0], rot: [0, -Math.PI / 2, 0] },
	top: { dir: [0, 1, 0], rot: [-Math.PI / 2, 0, 0] }, bottom: { dir: [0, -1, 0], rot: [Math.PI / 2, 0, 0] }
};

export const MODE_LABELS: Record<EditorMode, string> = {
	object: 'Objeto', edit: 'Edição', sculpt: 'Escultura', vertex: 'Pintar vértices', texture: 'Pintar textura', weight: 'Pintar pesos', pose: 'Pose'
};

/** O que enquadrar numa cena vazia. */
const BLANK = new THREE.Box3(new THREE.Vector3(-0.8, 0, -0.8), new THREE.Vector3(0.8, 1.6, 0.8));
const BRUSH_MODES: readonly EditorMode[] = ['sculpt', 'vertex', 'texture', 'weight'];
const rgb = (hex: string): Vec3 => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Vec3;
const linear = (hex: string): Vec3 => new THREE.Color(hex).toArray() as Vec3;

export class EditorState {
	doc = $state.raw<EditorDoc>(emptyDoc());
	selected = $state.raw<ReadonlySet<string>>(new Set());
	active = $state<string | null>(null);
	mode = $state<EditorMode>('object');
	sel = $state.raw<Selection>(pick.emptySelection());
	selectMode = $state<SelectMode>('vert');
	shading = $state<Shading>('solid');
	xray = $state(false);
	overlays = $state(true);
	ortho = $state(false);
	tool = $state<Tool>('select');
	/** Nos modos de pincel: o arrasto pinta (true) ou gira a câmera (false). */
	brushOn = $state(true);
	bone = $state<string | null>(null);
	bonePart = $state<'head' | 'tail' | 'both'>('both');
	ikChain = $state(0);
	cursor = $state.raw<Vec3>([0, 0, 0]);
	pivotMode = $state<PivotMode>('median');
	snap = $state(false);
	proportional = $state(false);
	proportionalSize = $state(1);
	modal = $state.raw<ModalState | null>(null);
	lastOp = $state.raw<LastOp | null>(null);
	box = $state.raw<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
	knife = $state.raw<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
	/** Toques somam à seleção, como segurar Shift. */
	multi = $state(false);
	sketch = $state.raw<SketchState | null>(null);
	sketchKind = $state<SketchKind>('solid');
	/** Desenhar metade e espelhar a outra. */
	sketchMirror = $state(false);
	/** Traço à mão livre em andamento. */
	sketchDraft = $state.raw<Vec2[] | null>(null);
	/** Muda quando a câmera mexe: quem desenha por cima da cena se reposiciona. */
	viewTick = $state(0);
	/** Lado de onde se olha, ou null com a vista inclinada. */
	side = $state<ViewSide | null>(null);
	/** Um dedo (ou o botão esquerdo) desliza a vista em vez de girar. */
	viewLock = $state(false);
	/** Onde abrir o menu de contexto. */
	context = $state.raw<{ x: number; y: number } | null>(null);
	dock = $state<Dock>('none');
	message = $state<string | null>(null);
	canUndo = $state(false);
	canRedo = $state(false);

	sculptBrush = $state<SculptKind>('draw');
	brushRadius = $state(50);
	brushStrength = $state(0.5);
	brushInvert = $state(false);
	symmetry = $state.raw<[boolean, boolean, boolean]>([true, false, false]);
	paintColor = $state('#4f8cff');
	paintBlend = $state<PaintBlend>('mix');
	paintHardness = $state(0.4);
	paintValue = $state(1);
	paintChannel = $state<PaintChannel>('color');
	textureSize = $state(1024);
	materialSlot = $state(0);

	frame = $state(1);
	playing = $state(false);
	autoKey = $state(false);

	private view: EditorViewport | null = null;
	private host: EditorHost | null = null;
	private readonly history = new DocHistory<Snapshot>();
	private session: TransformSession | null = null;
	private sessionFrom: { x: number; y: number } | null = null;
	private sessionBefore: Snapshot | null = null;
	private pointer = { x: 0, y: 0 };
	private press: { x: number; y: number; id: number; shift: boolean; moved: boolean; touch: boolean } | null = null;
	private gizmoBusy = false;
	private stroke: {
		before: Snapshot; id: string; mesh: PolyMesh; sculpt?: SculptStroke; image?: ImageDoc; last: { x: number; y: number }; anchor?: Vec3; prev?: Vec3; size?: { world: number; local: number }; invert: boolean; smooth: boolean; dirty: boolean;
	} | null = null;
	private playTimer = 0;
	private clipboard = $state.raw<EdObject[]>([]);
	private on = false;
	private readonly taps = new MultiTap();
	private autoOrtho = false;
	private penSeen = false;
	private lastClick = { x: 0, y: 0, at: 0 };
	private holdTimer: ReturnType<typeof setTimeout> | undefined;
	private sketchDrag: { index: number | null; path: Vec2[] } | null = null;

	readonly object = $derived(findObject(this.doc, this.active));
	readonly isBrush = $derived(BRUSH_MODES.includes(this.mode));
	readonly armature = $derived(this.object?.kind === 'armature' ? this.object : findObject(this.doc, this.object?.armature ?? null));
	readonly material = $derived.by((): MaterialDoc | undefined => {
		const id = this.object?.materials[Math.min(this.materialSlot, (this.object?.materials.length ?? 1) - 1)];
		return this.doc.materials.find((m) => m.id === id);
	});
	/** Modos que fazem sentido para o objeto ativo. */
	readonly modes = $derived.by((): EditorMode[] => {
		if (this.object?.kind === 'mesh') return ['object', 'edit', 'sculpt', 'vertex', 'texture', ...(this.armature ? (['weight'] as const) : [])];
		if (this.object?.kind === 'armature') return ['object', 'edit', 'pose'];
		return ['object'];
	});

	// ---------------------------------------------------------------- Ciclo de vida

	attach(host: EditorHost): void {
		this.host = host;
		this.view ??= this.createView(host);
	}

	private createView(host: EditorHost): EditorViewport {
		const view = new EditorViewport(host);
		const g = view.gizmo;
		let start = new THREE.Matrix4();
		g.addEventListener('dragging-changed', (e) => (host.controls.enabled = !e.value));
		g.addEventListener('mouseDown', () => {
			this.gizmoBusy = true;
			this.press = null;
			this.sessionBefore = this.snapshot();
			this.session = this.newSession();
			view.pivot.updateMatrix();
			start = view.pivot.matrix.clone().invert();
		});
		g.addEventListener('objectChange', () => {
			if (!this.session) return;
			view.pivot.updateMatrix();
			this.applySession(view.pivot.matrix.clone().multiply(start));
		});
		g.addEventListener('mouseUp', () => this.finishSession(true));
		g.addEventListener('change', () => host.refresh());
		host.controls.addEventListener('change', () => this.on && this.cameraMoved());
		return view;
	}

	/** Entra no espaço de edição. */
	open(): void {
		this.on = true;
		// Como no Blender: o botão do meio gira a câmera
		this.host!.controls.mouseButtons.MIDDLE = THREE.MOUSE.ROTATE;
		this.overlays = true;
		this.applyLock();
		this.sync();
		this.cameraMoved();
		if (this.wantsHome) this.home();
		this.wantsHome = false;
	}

	close(): void {
		if (!this.on) return;
		this.cancelModal();
		this.stop();
		this.setMode('object');
		this.set('tool', 'select');
		this.context = null;
		if (this.autoOrtho) this.leaveOrtho();
		this.on = false;
		this.host!.controls.mouseButtons.MIDDLE = THREE.MOUSE.DOLLY;
		this.host!.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
		this.host!.controls.touches.ONE = THREE.TOUCH.ROTATE;
		this.view?.idle();
	}

	get hasContent(): boolean {
		return this.doc.objects.length > 0;
	}

	/** Recebe um modelo aberto ou gerado fora do editor. */
	adopt(root: THREE.Object3D, name: string, clips: readonly THREE.AnimationClip[] = []): void {
		const got = importScene(root, name, clips);
		this.reset();
		this.doc = { ...emptyDoc(), objects: got.objects.map((o, i) => ({ ...o, name: got.objects.findIndex((x) => x.name === o.name) < i ? o.name + '.' + String(i).padStart(3, '0') : o.name })), materials: got.materials, images: got.images, tracks: got.tracks, end: got.end || 120 };
		if (got.end) this.dock = 'timeline';
		const first = this.doc.objects.find((o) => o.mesh);
		if (first) {
			this.selected = new Set([first.id]);
			this.active = first.id;
		}
		if (got.materials.length) this.shading = 'material';
	}

	/** Cena nova do Blender: um cubo pronto para editar. */
	startWithCube(): void {
		this.reset();
		const cube = createObject('mesh', 'Cubo', { mesh: createPrimitive('cube', 1, 1), pos: [0, 1, 0] });
		this.doc = { ...emptyDoc(), objects: [cube] };
		this.selected = new Set([cube.id]);
		this.active = cube.id;
		this.wantsHome = true;
	}

	/** Pontos de partida do botão Novo modelo. */
	startWith(kind: StartKind): void {
		if (kind === 'cube') return this.startWithCube();
		this.reset();
		this.shading = 'solid';
		this.wantsHome = true;
		if (kind === 'sculpt') {
			const ball = createModifier('remesh', 'r');
			ball.params.resolution = 56;
			const clay = applyModifier(createPrimitive('uvsphere', 1, 32), ball);
			// O Remesh deixa degraus rasos: de volta à esfera exata
			for (let v = 0; v < clay.vertCount; v++) clay.setVert(v, new THREE.Vector3(...clay.getVert(v)).normalize().toArray() as Vec3);
			this.insert(createObject('mesh', 'Escultura', { mesh: clay, pos: [0, 1, 0] }));
			this.mode = 'sculpt';
			this.brushOn = true;
		} else if (kind === 'mannequin') {
			this.insert(createObject('mesh', 'Boneco', { mesh: createMannequin(2) }));
		} else if (kind === 'symmetric') {
			const mesh = createPrimitive('cube', 1, 1);
			ops.bisect(mesh, pick.emptySelection(), { point: [0, 0, 0], normal: [1, 0, 0], clearInner: true, clearOuter: false, fill: false });
			const smooth = createModifier('subsurf', newId('mod'));
			for (const f of mesh.faces) f.smooth = true;
			this.insert(createObject('mesh', 'Modelo', { mesh, pos: [0, 1, 0], modifiers: [createModifier('mirror', newId('mod')), smooth] }));
			this.mode = 'edit';
			this.selectMode = 'face';
		}
		this.flags();
	}

	private wantsHome = false;

	/** Enquadra a cena inteira num ângulo de três quartos. */
	home(): void {
		const ids = this.doc.objects.filter((o) => !o.guide).map((o) => o.id);
		const box = this.view?.boxOf(ids.length ? ids : this.doc.objects.map((o) => o.id));
		this.view?.lookFrom([0.62, 0.42, 0.9], box?.isEmpty() ? BLANK : box!);
	}

	/** Acrescenta um modelo à cena atual. */
	merge(root: THREE.Object3D, name: string, clips: readonly THREE.AnimationClip[] = []): void {
		const got = importScene(root, name, clips);
		this.record('Importar', () => {
			let doc = { ...this.doc, materials: [...this.doc.materials, ...got.materials], images: [...this.doc.images, ...got.images], tracks: [...this.doc.tracks, ...got.tracks], end: Math.max(this.doc.end, got.end) };
			for (const o of got.objects) doc = { ...doc, objects: [...doc.objects, { ...o, name: uniqueName(doc, o.name) }] };
			this.doc = doc;
			this.select(got.objects.map((o) => o.id));
		});
	}

	reset(): void {
		this.stop();
		this.session = null;
		this.modal = null;
		this.lastOp = null;
		this.sketch = this.sketchDraft = this.context = null;
		this.tool = 'select';
		this.cursor = [0, 0, 0];
		this.dock = 'none';
		this.sketchKind = 'solid';
		this.sketchMirror = false;
		this.multi = false;
		this.doc = emptyDoc();
		this.selected = new Set();
		this.active = null;
		this.mode = 'object';
		this.sel = pick.emptySelection();
		this.bone = null;
		this.frame = 1;
		this.history.clear();
		this.flags();
		this.sync();
	}

	async load(buffer: ArrayBuffer): Promise<void> {
		const doc = await loadDoc(buffer);
		this.reset();
		this.doc = doc;
		this.shading = 'material';
		this.sync();
	}

	save(): Promise<Uint8Array<ArrayBuffer>> {
		return saveDoc(this.doc);
	}

	export(): ReturnType<typeof buildExport> {
		return buildExport(this.view!, this.host!.renderer, this.doc, this.frame);
	}

	render(width: number, height: number): Promise<Blob> {
		return this.view!.still(this.doc.objects.find((o) => o.kind === 'camera' && o.visible), width, height);
	}

	dispose(): void {
		this.stop();
		this.view?.dispose();
		this.view = null;
	}

	private viewState(): ViewState {
		return {
			doc: this.doc, selected: this.selected, active: this.active, mode: this.mode, sel: this.sel, selectMode: this.selectMode, shading: this.shading,
			xray: this.xray, overlays: this.overlays, bone: this.bone, frame: this.frame, cursor: this.cursor
		};
	}

	/** Leva o estado para a tela. Chamado depois de cada mudança. */
	sync(): void {
		if (!this.view || !this.on) return;
		this.view.sync(this.viewState());
		if (this.view.problem) this.message = this.view.problem;
		this.placeGizmo();
	}

	private placeGizmo(): void {
		const v = this.view!;
		const kind = ({ move: 'translate', rotate: 'rotate', scale: 'scale' } as const)[this.tool as 'move'];
		if (!kind || this.isBrush || this.gizmoBusy || this.modal) {
			if (!this.gizmoBusy) v.gizmo.detach();
			return;
		}
		const s = this.newSession();
		if (s.empty) {
			v.gizmo.detach();
			return;
		}
		v.pivot.position.copy(s.pivot);
		v.pivot.rotation.set(0, 0, 0);
		v.pivot.scale.set(1, 1, 1);
		v.pivot.updateMatrixWorld();
		v.gizmo.camera = this.host!.camera();
		v.gizmo.setMode(kind);
		v.gizmo.setTranslationSnap(this.snap ? 0.25 : null);
		v.gizmo.setRotationSnap(this.snap ? Math.PI / 36 : null);
		v.gizmo.setScaleSnap(this.snap ? 0.1 : null);
		v.gizmo.attach(v.pivot);
	}

	// ---------------------------------------------------------------- Histórico

	private snapshot(): Snapshot {
		return { doc: this.doc, selected: this.selected, active: this.active, mode: this.mode, sel: this.sel, bone: this.bone };
	}

	private restore(s: Snapshot): void {
		Object.assign(this, { doc: s.doc, selected: s.selected, active: s.active, mode: s.mode, sel: s.sel, bone: s.bone });
	}

	private flags(): void {
		this.canUndo = this.history.canUndo;
		this.canRedo = this.history.canRedo;
	}

	/** Executa uma mudança e guarda o antes. Se der erro, nada muda. */
	record(label: string, change: () => void): boolean {
		const before = this.snapshot();
		try {
			change();
		} catch (err) {
			this.restore(before);
			this.message = err instanceof Error ? err.message : String(err);
			this.sync();
			return false;
		}
		this.history.push(label, before);
		this.lastOp = null;
		this.flags();
		this.sync();
		return true;
	}

	/** Como record, mas com parâmetros ajustáveis depois. */
	private perform(label: string, specs: ParamSpec[], params: Record<string, ParamValue>, run: LastOp['run']): boolean {
		const before = this.snapshot();
		if (!this.record(label, () => run(params))) return false;
		if (specs.length) this.lastOp = { label, specs, params, before, run };
		return true;
	}

	adjustLast(key: string, value: ParamValue): void {
		const op = this.lastOp;
		if (!op) return;
		const now = this.snapshot();
		const params = { ...op.params, [key]: value };
		this.restore(op.before);
		try {
			op.run(params);
			this.lastOp = { ...op, params };
			this.message = null;
		} catch (err) {
			this.restore(now);
			this.message = err instanceof Error ? err.message : String(err);
		}
		this.sync();
	}

	undo(): void {
		if (this.sketch?.past.length) return this.undoPoint();
		this.step(this.history.undo(this.snapshot()), 'Desfeito');
	}

	redo(): void {
		this.step(this.history.redo(this.snapshot()), 'Refeito');
	}

	private step(e: { label: string; state: Snapshot } | null, verb: string): void {
		this.cancelModal();
		if (!e) return;
		this.restore(e.state);
		this.lastOp = null;
		this.message = verb + ': ' + e.label;
		this.flags();
		this.sync();
	}

	// ---------------------------------------------------------------- Seleção e modos

	setMode(mode: EditorMode): void {
		if (mode === this.mode || !this.modes.includes(mode)) return;
		this.cancelModal();
		this.lastOp = null;
		const o = this.object;
		if ((mode === 'edit' || mode === 'sculpt') && (o?.mesh?.faces.length ?? 0) > 250_000) {
			this.message = 'Malha muito densa para editar aqui. Aplique um Decimate antes.';
			return;
		}
		this.mode = mode;
		if (mode === 'edit' && o?.mesh) this.sel = pick.emptySelection();
		if ((mode === 'edit' || mode === 'pose') && o?.kind === 'armature') this.bone ??= o.bones?.[0]?.name ?? null;
		if (mode === 'weight') this.bone = this.armature?.bones?.some((b) => b.name === this.bone) ? this.bone : (this.armature?.bones?.[0]?.name ?? null);
		if (this.isBrush && ['move', 'rotate', 'scale', 'box', 'knife', 'cursor'].includes(this.tool)) this.tool = 'select';
		this.brushOn = true;
		this.view?.showBrush(this.active ?? '', null, 0);
		if (mode === 'texture') this.ensurePaintTarget();
		this.sync();
	}

	select(ids: Iterable<string>, active?: string | null): void {
		this.selected = new Set(ids);
		this.active = active !== undefined ? active : ([...this.selected].pop() ?? null);
		this.materialSlot = 0;
		this.sync();
	}

	setSelectMode(mode: SelectMode): void {
		const m = this.object?.mesh;
		if (m) {
			// Vértices soltos podem formar arestas e faces ao trocar de modo
			this.sel = pick.convertSelection(m, this.sel, mode);
		}
		this.selectMode = mode;
		this.sync();
	}

	setSel(sel: Selection): void {
		this.sel = sel;
		this.lastOp = null;
		this.sync();
	}

	selectAll(on: boolean): void {
		if (this.mode === 'object') this.select(on ? this.doc.objects.filter((o) => o.visible && !o.guide?.locked).map((o) => o.id) : [], on ? this.active : null);
		else if (this.mode === 'edit' && this.object?.mesh) this.setSel(on ? pick.selectAll(this.object.mesh) : pick.emptySelection());
	}

	selectMore(kind: 'invert' | 'grow' | 'shrink' | 'linked' | 'loop' | 'ring' | 'boundary' | 'sharp'): void {
		const m = this.object?.mesh;
		if (this.mode === 'object' && kind === 'invert') return this.select(this.doc.objects.filter((o) => !this.selected.has(o.id) && !o.guide?.locked).map((o) => o.id));
		if (this.mode !== 'edit' || !m) return;
		const s = this.sel;
		const edges = m.topology().edges;
		const table = {
			invert: () => pick.invertSelection(m, s, this.selectMode),
			grow: () => pick.growSelection(m, s),
			shrink: () => pick.shrinkSelection(m, s),
			linked: () => pick.linkedSelection(m, s.verts),
			loop: () => pick.selectEdges(m, [...s.edges].flatMap((e) => pick.edgeLoop(m, e))),
			ring: () => pick.selectEdges(m, [...s.edges].flatMap((e) => pick.edgeRing(m, e).edges)),
			boundary: () => pick.selectEdges(m, [...edges].filter(([, e]) => e.faces.length === 1).map(([k]) => k)),
			sharp: () => pick.selectEdges(m, [...edges].filter(([, e]) => {
				if (e.faces.length !== 2) return false;
				const [a, b] = e.faces.map((f) => m.faceNormal(m.faces[f]!)) as [Vec3, Vec3];
				return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < Math.cos(Math.PI / 6);
			}).map(([k]) => k))
		};
		const next = table[kind]();
		const count = (x: Selection): number => x.verts.size + x.edges.size + x.faces.size;
		if (kind === 'boundary' && !count(next)) this.message = 'A malha não tem bordas abertas.';
		else if (kind === 'sharp' && !count(next)) this.message = 'A malha não tem arestas vivas.';
		else if (count(next) === count(s) && kind !== 'invert') this.message = 'Nada mais para selecionar.';
		this.setSel(next);
	}

	// ---------------------------------------------------------------- Operadores de malha

	setMesh(mesh: PolyMesh, id = this.active!): void {
		this.doc = patchObject(this.doc, id, { mesh });
	}

	runOperator(id: string): void {
		const o = this.object;
		if (this.mode !== 'edit' || !o?.mesh) return;
		const op = findOperator(id);
		if (id === 'loop-cut' && !this.sel.edges.size) {
			// Como no Blender: sem aresta escolhida, corta o anel que está sob o cursor
			const edge = this.view!.pickElement(o.id, o.mesh, 'edge', this.pointer.x, this.pointer.y, 60, this.xray);
			if (edge !== null) this.setSel(pick.selectEdges(o.mesh, [edge as EdgeKey]));
		}
		if (!canRun(op, this.sel)) {
			this.message = op.label + ': selecione ' + { vert: 'algum vértice', edge: 'alguma aresta', face: 'alguma face' }[op.needs!] + ' antes.';
			return;
		}
		const world = objectMatrix(this.doc, o);
		const cursor = new THREE.Vector3(...this.cursor).applyMatrix4(world.invert()).toArray() as Vec3;
		const axes = this.view!.viewAxes(o.id);
		const ok = this.perform(op.label, op.params ?? [], defaultParams(op, { mesh: o.mesh, sel: this.sel }), (p) => {
			const base = this.object!.mesh!;
			const mesh = base.clone();
			const sel = op.run({ mesh, sel: pick.cloneSelection(this.sel), mode: this.selectMode, cursor, view: [axes.right, axes.up] }, p);
			if (!mesh.pos.every(Number.isFinite)) throw new Error(op.label + ' gerou pontos inválidos; nada foi alterado.');
			this.setMesh(mesh);
			this.sel = sel;
		});
		if (ok) this.explain(op.label, op.menu, id, o.mesh);
		if (ok && op.thenMove) this.beginModal('move', true, op.id === 'extrude');
	}

	/** Resultados que não aparecem na cena ganham um aviso, para o botão não parecer quebrado. */
	private explain(label: string, menu: string, id: string, before: PolyMesh): void {
		const now = this.object!.mesh!;
		if (id.startsWith('seam')) this.message = now.seams.size ? now.seams.size + ' arestas com costura.' : 'Nenhuma costura na malha.';
		else if (menu === 'UV') this.message = label + ': pronto. Veja no Editor de UV.';
		else if (now.faces.length === before.faces.length && now.pos.length === before.pos.length && now.wires.length === before.wires.length && now.pos.every((x, i) => x === before.pos[i])
			&& now.faces.every((f, i) => f.smooth === before.faces[i]!.smooth && f.v.every((v, k) => v === before.faces[i]!.v[k]))) this.message = label + ': nada para mudar aqui.';
	}

	separate(by: 'selection' | 'loose' | 'material'): void {
		const o = this.object;
		if (!o?.mesh) return;
		this.record('Separar', () => {
			const m = o.mesh!;
			let groups: number[][];
			if (by === 'selection') {
				if (!this.sel.faces.size) throw new Error('Selecione as faces que vão para o novo objeto.');
				groups = [m.faces.map((_, i) => i).filter((i) => !this.sel.faces.has(i)), [...this.sel.faces]];
			} else if (by === 'loose') groups = ops.looseParts(m);
			else groups = [...new Set(m.faces.map((f) => f.mat))].map((k) => m.faces.flatMap((f, i) => (f.mat === k ? [i] : [])));
			groups = groups.filter((g) => g.length);
			if (groups.length < 2) throw new Error('Só há uma parte: nada para separar.');
			this.setMesh(ops.extractFaces(m, groups[0]!));
			for (const g of groups.slice(1)) {
				const piece = { ...o, id: newId('mesh'), name: uniqueName(this.doc, o.name), mesh: ops.extractFaces(m, g) };
				this.doc = { ...this.doc, objects: [...this.doc.objects, piece] };
			}
			this.sel = pick.emptySelection();
		});
	}

	// ---------------------------------------------------------------- Objetos

	addMesh(kind: MeshPrimitive): void {
		const label = MESH_PRIMITIVES.find((p) => p.id === kind)!.label;
		const specs: ParamSpec[] = [
			{ key: 'size', label: 'Tamanho', type: 'number', default: 1, min: 0.01, max: 20, step: 0.05 },
			...(kind === 'cube' || kind === 'plane' ? [] : [{ key: 'segments', label: 'Segmentos', type: 'number', default: 32, min: 3, max: 128, step: 1 } as ParamSpec])
		];
		const inEdit = this.mode === 'edit' && Boolean(this.object?.mesh);
		this.perform('Adicionar ' + label, specs, { size: 1, segments: 32 }, (p) => {
			const mesh = createPrimitive(kind, Number(p.size), Number(p.segments));
			if (inEdit) {
				const o = this.object!;
				const local = objectMatrix(this.doc, o).invert().multiply(new THREE.Matrix4().makeTranslation(...this.cursor));
				const next = o.mesh!.clone();
				const start = next.faces.length;
				next.append(transformMesh(mesh, local));
				this.setMesh(next);
				this.sel = pick.selectFaces(next, next.faces.map((_, i) => i).slice(start));
				return;
			}
			this.insert(createObject('mesh', uniqueName(this.doc, label), { mesh, pos: [...this.cursor] }));
		});
	}

	addMannequin(): void {
		this.record('Adicionar Boneco', () => this.insert(createObject('mesh', uniqueName(this.doc, 'Boneco'), { mesh: createMannequin(2), pos: [...this.cursor] })));
	}

	/** Prepara a prancheta: vista de frente, pronta para contornar. */
	drawFrom(side: ViewSide): void {
		const guide = this.guides.find((o) => this.guideSide(o) === side);
		this.lookFrom(side, guide ? this.view!.boxOf([guide.id]) : this.doc.objects.length ? null : BLANK);
		this.set('tool', 'draw');
	}

	private insert(o: EdObject): void {
		this.mode = 'object';
		this.sketch = null;
		if (this.tool === 'draw') this.tool = 'select';
		this.doc = { ...this.doc, objects: [...this.doc.objects, o] };
		this.selected = new Set([o.id]);
		this.active = o.id;
	}

	addObject(kind: Exclude<ObjectKind, 'mesh'>, light: LightType = 'point'): void {
		const at = this.cursor;
		const label = { light: { point: 'Luz pontual', sun: 'Sol', spot: 'Spot', area: 'Luz de área' }[light], camera: 'Câmera', armature: 'Armature', empty: 'Vazio' }[kind];
		this.record('Adicionar ' + label, () => {
			const o = createObject(kind, uniqueName(this.doc, label), { pos: [...at] });
			if (kind === 'light') {
				o.light = { type: light, color: '#ffffff', power: light === 'sun' ? 3 : 500, angle: 45, size: light === 'area' ? 1 : 0.1 };
				o.pos = [at[0] + 2, at[1] + 4, at[2] + 2];
				if (light !== 'point') o.rot = lookRotation(o.pos, at);
			} else if (kind === 'camera') {
				const cam = this.host!.camera();
				o.pos = cam.position.toArray() as Vec3;
				const e = new THREE.Euler().setFromQuaternion(cam.quaternion);
				o.rot = [e.x, e.y, e.z];
				o.fov = 45;
			} else if (kind === 'armature') {
				o.bones = presetBones('single', 1);
				o.pose = {};
				this.bone = o.bones[0]!.name;
			}
			this.insert(o);
		});
	}

	deleteSelected(): void {
		if (this.mode === 'edit' && this.object?.kind === 'armature') return this.deleteBone();
		if (this.mode !== 'object' || !this.selected.size) return;
		this.record('Apagar', () => {
			this.doc = dropGuideImages(this.doc, removeObjects(this.doc, this.selected));
			this.selected = new Set();
			this.active = null;
		});
	}

	duplicate(): void {
		if (!this.selected.size) return;
		const ok = this.record('Duplicar', () => this.pasteAll(this.doc.objects.filter((o) => this.selected.has(o.id))));
		if (ok) this.beginModal('move', true);
	}

	get canPaste(): boolean {
		return this.clipboard.length > 0;
	}

	copy(): void {
		this.clipboard = this.doc.objects.filter((o) => this.selected.has(o.id));
		this.message = this.clipboard.length + ' objeto(s) copiado(s)';
	}

	paste(): void {
		if (this.clipboard.length) this.record('Colar', () => this.pasteAll(this.clipboard));
	}

	private pasteAll(list: EdObject[]): void {
		const map = new Map(list.map((o) => [o.id, newId(o.kind)]));
		for (const o of list) {
			const copy: EdObject = { ...o, id: map.get(o.id)!, name: uniqueName(this.doc, o.name), parent: map.get(o.parent ?? '') ?? o.parent, armature: map.get(o.armature ?? '') ?? o.armature };
			this.doc = { ...this.doc, objects: [...this.doc.objects, copy], tracks: [...this.doc.tracks, ...this.doc.tracks.filter((t) => t.object === o.id).map((t) => ({ ...t, object: copy.id }))] };
		}
		this.selected = new Set(map.values());
		this.active = map.get(this.active ?? '') ?? [...map.values()].pop() ?? null;
	}

	join(): void {
		const target = this.object;
		const others = this.doc.objects.filter((o) => this.selected.has(o.id) && o.id !== this.active && o.mesh);
		if (!target?.mesh || !others.length) {
			this.message = 'Selecione duas ou mais malhas; a última selecionada recebe as outras.';
			return;
		}
		this.record('Juntar', () => {
			const mesh = target.mesh!.clone();
			const materials = target.materials.length ? [...target.materials] : [];
			const inv = objectMatrix(this.doc, target).invert();
			for (const o of others) {
				const piece = transformMesh(o.mesh!, inv.clone().multiply(objectMatrix(this.doc, o)));
				const slots = o.materials.map((id) => {
					if (!materials.includes(id)) materials.push(id);
					return materials.indexOf(id);
				});
				for (const f of piece.faces) f.mat = slots[f.mat] ?? slots[0] ?? 0;
				mesh.append(piece);
			}
			this.doc = removeObjects(patchObject(this.doc, target.id, { mesh, materials }), new Set(others.map((o) => o.id)));
			this.selected = new Set([target.id]);
		});
	}

	quickBoolean(op: 'union' | 'difference' | 'intersect'): void {
		const target = this.object;
		const tools = this.doc.objects.filter((o) => this.selected.has(o.id) && o.id !== this.active && o.mesh);
		if (!target?.mesh || !tools.length) {
			this.message = 'Selecione o objeto que corta e, por último, o que será cortado.';
			return;
		}
		this.record('Boolean', () => {
			for (const t of tools) {
				const mod = createModifier('boolean', newId('mod'));
				mod.params = { op, target: t.id };
				const o = findObject(this.doc, target.id)!;
				this.doc = patchObject(patchObject(this.doc, target.id, { modifiers: [...o.modifiers, mod] }), t.id, { visible: false });
			}
			this.selected = new Set([target.id]);
		});
	}

	setParent(clear = false): void {
		const others = [...this.selected].filter((id) => id !== this.active);
		const ids = clear ? [...this.selected] : others;
		if (!ids.length || (!clear && !this.active)) {
			this.message = 'Selecione os filhos e, por último, o pai.';
			return;
		}
		if (clear && !ids.some((id) => findObject(this.doc, id)?.parent)) return this.need('O que está selecionado não tem pai.');
		this.record(clear ? 'Soltar do pai' : 'Definir pai', () => {
			for (const id of ids) {
				if (!clear && descendants(this.doc, id).has(this.active!)) throw new Error('Um filho não pode ser pai do próprio pai.');
				this.reparent(id, clear ? null : this.active);
			}
		});
	}

	parentTo(parent: string | null): void {
		const id = this.active;
		if (id) this.record('Definir pai', () => this.reparent(id, parent));
	}

	/** Troca o pai sem mover o objeto na tela. */
	private reparent(id: string, parent: string | null): void {
		const o = findObject(this.doc, id)!;
		const world = objectMatrix(this.doc, o);
		const p = findObject(this.doc, parent);
		const local = p ? objectMatrix(this.doc, p).invert().multiply(world) : world;
		this.doc = patchObject(this.doc, id, { parent, ...decompose(local) });
	}

	applyTransform(what: 'all' | 'pos' | 'rot' | 'scale'): void {
		this.record('Aplicar transformação', () => {
			for (const id of this.selected) {
				const o = findObject(this.doc, id);
				if (!o?.mesh) continue;
				const keep: Transform = { pos: what === 'all' || what === 'pos' ? [0, 0, 0] : o.pos, rot: what === 'all' || what === 'rot' ? [0, 0, 0] : o.rot, scale: what === 'all' || what === 'scale' ? [1, 1, 1] : o.scale };
				const matrix = compose(keep).invert().multiply(compose(o));
				for (const child of this.doc.objects.filter((c) => c.parent === id)) this.doc = patchObject(this.doc, child.id, decompose(matrix.clone().multiply(compose(child))));
				this.doc = patchObject(this.doc, id, { mesh: transformMesh(o.mesh, matrix), ...keep });
			}
		});
	}

	setOrigin(to: 'center' | 'bottom' | 'cursor'): void {
		this.record('Definir origem', () => {
			for (const id of this.selected) {
				const o = findObject(this.doc, id);
				if (!o?.mesh?.vertCount) continue;
				const { min, max } = o.mesh.bounds();
				let c: Vec3 = [(min[0] + max[0]) / 2, to === 'bottom' ? min[1] : (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
				if (to === 'cursor') c = new THREE.Vector3(...this.cursor).applyMatrix4(objectMatrix(this.doc, o).invert()).toArray() as Vec3;
				const pos = new THREE.Vector3(...c).applyMatrix4(compose(o)).toArray() as Vec3;
				this.doc = patchObject(this.doc, id, { mesh: transformMesh(o.mesh, new THREE.Matrix4().makeTranslation(-c[0], -c[1], -c[2])), pos });
			}
		});
	}

	/** `angle` abaixo de 180 mantém vivas as arestas mais fechadas que isso (Auto Smooth). */
	shade(smooth: boolean, angle = 180): void {
		this.record(!smooth ? 'Sombreado plano' : angle < 180 ? 'Suavizar por ângulo' : 'Sombreado suave', () => {
			for (const id of this.selected) {
				const m = findObject(this.doc, id)?.mesh?.clone();
				if (!m) continue;
				for (const f of m.faces) f.smooth = smooth;
				m.autoSmooth = angle;
				this.setMesh(m, id);
			}
		});
	}

	hide(all: boolean): void {
		this.record(all ? 'Mostrar tudo' : 'Ocultar', () => {
			this.doc = { ...this.doc, objects: this.doc.objects.map((o) => (all ? { ...o, visible: true } : this.selected.has(o.id) ? { ...o, visible: false } : o)) };
			if (!all) this.selected = new Set();
		});
	}

	patch(id: string, patch: Partial<EdObject>, label = 'Propriedade'): void {
		this.coalesce(label + id + Object.keys(patch).join(), label, () => (this.doc = patchObject(this.doc, id, patch)));
	}

	private lastEdit = { key: '', at: 0 };

	/** Arrastar um campo gera dezenas de mudanças: viram uma só entrada no histórico. */
	coalesce(key: string, label: string, change: () => void): void {
		const now = performance.now();
		if (this.lastEdit.key === key && now - this.lastEdit.at < 700 && this.history.canUndo) {
			change();
			this.sync();
		} else this.record(label, change);
		this.lastEdit = { key, at: now };
	}

	setTransform(prop: AnimProp, axis: number, value: number): void {
		const o = this.object;
		if (!o || !Number.isFinite(value)) return;
		if (this.mode === 'pose' && this.bone) {
			const old = o.pose?.[this.bone] ?? IDENTITY;
			const next = [...old[prop]] as Vec3;
			next[axis] = value;
			return this.patch(o.id, { pose: { ...o.pose, [this.bone]: { ...old, [prop]: next } } }, 'Pose');
		}
		const next = [...o[prop]] as Vec3;
		next[axis] = value;
		this.patch(o.id, { [prop]: next }, 'Transformação');
	}

	// ---------------------------------------------------------------- Modificadores

	addModifier(kind: ModifierKind): void {
		const o = this.object;
		if (!o?.mesh) return;
		const mod = createModifier(kind, newId('mod'));
		if (kind === 'boolean') mod.params.target = this.doc.objects.find((x) => x.mesh && x.id !== o.id)?.id ?? '';
		this.record('Adicionar modificador', () => (this.doc = patchObject(this.doc, o.id, { modifiers: [...o.modifiers, mod] })));
	}

	changeModifier(id: string, patch: Partial<Modifier>): void {
		const o = this.object;
		if (o) this.patch(o.id, { modifiers: o.modifiers.map((m) => (m.id === id ? { ...m, ...patch } : m)) }, 'Modificador ' + id);
	}

	moveModifier(id: string, by: -1 | 1): void {
		const o = this.object;
		if (!o) return;
		const list = [...o.modifiers];
		const i = list.findIndex((m) => m.id === id);
		if (!list[i + by]) return;
		[list[i], list[i + by]] = [list[i + by]!, list[i]!];
		this.record('Reordenar modificador', () => (this.doc = patchObject(this.doc, o.id, { modifiers: list })));
	}

	removeModifier(id: string): void {
		const o = this.object;
		if (o) this.record('Remover modificador', () => (this.doc = patchObject(this.doc, o.id, { modifiers: o.modifiers.filter((m) => m.id !== id) })));
	}

	/** Aplica do primeiro até o escolhido, como o Blender recomenda. */
	applyModifierNow(id: string): void {
		const o = this.object;
		if (!o?.mesh || !this.view) return;
		this.record('Aplicar modificador', () => {
			const i = o.modifiers.findIndex((m) => m.id === id);
			const mesh = this.view!.evaluated(this.doc, { ...o, modifiers: o.modifiers.slice(0, i + 1) }, this.frame);
			if (this.view!.problem) throw new Error(this.view!.problem);
			this.doc = patchObject(this.doc, o.id, { mesh: mesh.clone(), modifiers: o.modifiers.slice(i + 1) });
			this.sel = pick.emptySelection();
		});
	}

	/** Refaz a malha para esculpir com densidade uniforme. */
	remesh(resolution: number): void {
		const o = this.object;
		if (!o?.mesh) return;
		this.record('Remesh', () => {
			const mod = createModifier('remesh', 'r');
			mod.params.resolution = resolution;
			this.setMesh(applyModifier(o.mesh!, mod));
		});
	}

	// ---------------------------------------------------------------- Materiais, nós e imagens

	addMaterial(): void {
		const o = this.object;
		if (!o?.mesh) return;
		this.record('Novo material', () => {
			const color = o.mesh!.color && !o.materials.length;
			const m = createMaterial('Material ' + (this.doc.materials.length + 1), color ? vertexColorGraph() : defaultGraph());
			this.doc = patchObject({ ...this.doc, materials: [...this.doc.materials, m] }, o.id, { materials: [...o.materials, m.id] });
			this.materialSlot = o.materials.length;
			if (this.shading === 'solid' || this.shading === 'wireframe') this.shading = 'material';
		});
	}

	useMaterial(id: string): void {
		const o = this.object;
		if (!o) return;
		this.record('Trocar material', () => {
			const list = [...o.materials];
			list[Math.min(this.materialSlot, list.length)] = id;
			this.doc = patchObject(this.doc, o.id, { materials: list });
		});
	}

	removeSlot(): void {
		const o = this.object;
		if (!o?.mesh || !o.materials.length) return;
		this.record('Remover material', () => {
			const slot = Math.min(this.materialSlot, o.materials.length - 1);
			const mesh = o.mesh!.clone();
			for (const f of mesh.faces) if (f.mat >= slot && f.mat > 0) f.mat--;
			this.doc = patchObject(this.doc, o.id, { mesh, materials: o.materials.filter((_, i) => i !== slot) });
			this.materialSlot = 0;
		});
	}

	/** Usa o material atual nas faces selecionadas. */
	assignMaterial(): void {
		const m = this.object?.mesh?.clone();
		if (!m || !this.sel.faces.size) {
			this.message = 'Selecione faces no modo Edição para receber o material.';
			return;
		}
		this.record('Atribuir material', () => {
			for (const f of this.sel.faces) m.faces[f]!.mat = this.materialSlot;
			this.setMesh(m);
		});
	}

	setGraph(id: string, graph: ShaderGraph, label = 'Editar nós', key = ''): void {
		const change = (): void => void (this.doc = { ...this.doc, materials: this.doc.materials.map((m) => (m.id === id ? { ...m, graph } : m)) });
		if (key) this.coalesce(id + key, label, change);
		else this.record(label, change);
	}

	setSurface(key: string, value: PropValue): void {
		const m = this.material;
		const bsdf = m?.graph.nodes.find((n) => n.type === 'principled');
		if (m && bsdf) this.setGraph(m.id, setNodeValue(m.graph, bsdf.id, key, value), 'Material', key);
	}

	renameMaterial(name: string): void {
		const id = this.material?.id;
		if (id) this.coalesce('nome' + id, 'Renomear material', () => (this.doc = { ...this.doc, materials: this.doc.materials.map((m) => (m.id === id ? { ...m, name } : m)) }));
	}

	private async readImage(file: Blob, name: string, limit: number): Promise<ImageDoc | null> {
		try {
			const bmp = await createImageBitmap(file);
			const k = Math.min(1, limit / Math.max(bmp.width, bmp.height));
			const canvas = document.createElement('canvas');
			canvas.width = Math.round(bmp.width * k);
			canvas.height = Math.round(bmp.height * k);
			const ctx = canvas.getContext('2d')!;
			ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
			bmp.close();
			return { id: newId('img'), name, width: canvas.width, height: canvas.height, data: ctx.getImageData(0, 0, canvas.width, canvas.height).data as Uint8ClampedArray<ArrayBuffer>, srgb: true };
		} catch {
			this.message = 'Não foi possível abrir essa imagem. Use JPG, PNG ou WebP.';
			return null;
		}
	}

	async addImage(file: Blob, name: string): Promise<string | null> {
		const im = await this.readImage(file, name, 2048);
		if (im) this.record('Abrir imagem', () => (this.doc = { ...this.doc, images: [...this.doc.images, im] }));
		return im?.id ?? null;
	}

	// ---------------------------------------------------------------- Imagens de guia

	readonly guides = $derived(this.doc.objects.filter((o) => o.guide));

	/** Lado de onde uma guia é vista de frente. */
	guideSide(o: EdObject): ViewSide | null {
		return facingSide(new THREE.Vector3(0, 0, 1).transformDirection(objectMatrix(this.doc, o)).toArray() as Vec3);
	}

	/** Põe a imagem de pé no lado escolhido e olha para ela. Se já houver uma guia ali, troca a imagem. */
	async addGuide(file: Blob, name: string, side: ViewSide): Promise<boolean> {
		const im = await this.readImage(file, name, 1400);
		if (!im) return false;
		const aspect = im.width / im.height;
		const old = this.guides.find((o) => this.guideSide(o) === side);
		const flat = side === 'top' || side === 'bottom';
		this.record(old ? 'Trocar guia' : 'Imagem de guia', () => {
			const images = [...this.doc.images, im];
			if (old) {
				this.doc = dropGuideImages(this.doc, patchObject({ ...this.doc, images }, old.id, { guide: { ...old.guide!, image: im.id, aspect } }));
				return;
			}
			const box = this.view?.boxOf(this.doc.objects.filter((o) => o.mesh && o.visible).map((o) => o.id));
			const other = this.guides[0]?.guide;
			const span = box && !box.isEmpty() ? box.getSize(new THREE.Vector3()) : null;
			// As vistas precisam combinar: mesma altura de frente e de lado, mesma largura de cima
			const size = Math.max(flat ? (other ? other.size * other.aspect : (span?.x ?? 2)) / aspect : (other?.size ?? span?.y ?? 2), 0.05);
			const base = box && span ? box.min.y : 0;
			const o = createObject('empty', uniqueName(this.doc, 'Guia ' + SIDE_LABELS[side].toLowerCase()), {
				pos: [0, flat ? 0 : base + size / 2, 0], rot: [...SIDES[side].rot],
				guide: { image: im.id, aspect, size, opacity: 0.6, depth: 'back', locked: true, alignedOnly: true }
			});
			this.doc = { ...this.doc, images, objects: [...this.doc.objects, o] };
		});
		this.overlays = true;
		this.wantsHome = false;
		this.showGuide(this.guides.find((o) => this.guideSide(o) === side)?.id ?? null);
		return true;
	}

	/** Vai para a vista da guia e a enquadra. */
	showGuide(id: string | null): void {
		const o = findObject(this.doc, id);
		const side = o && this.guideSide(o);
		if (!o || !this.view) return;
		if (!o.visible) this.patch(o.id, { visible: true }, 'Visibilidade');
		if (side) this.lookFrom(side, this.view.boxOf([o.id]));
	}

	patchGuide(id: string, patch: Partial<GuideData>): void {
		const g = findObject(this.doc, id)?.guide;
		if (g) this.patch(id, { guide: { ...g, ...patch } }, 'Guia');
	}

	removeGuide(id: string): void {
		this.record('Remover guia', () => {
			this.doc = dropGuideImages(this.doc, removeObjects(this.doc, new Set([id])));
			this.selected = new Set([...this.selected].filter((x) => x !== id));
			if (this.active === id) this.active = null;
		});
	}

	// ---------------------------------------------------------------- Desenhar forma

	/** O espelho vale nas vistas em que a largura do desenho é o eixo X. */
	get canMirrorSketch(): boolean {
		return this.sketch !== null && !['left', 'right'].includes(this.sketch.side) && this.mode === 'object';
	}

	private startSketch(): void {
		if (this.mode !== 'object' && this.mode !== 'edit') this.setMode('object');
		if (this.mode === 'edit' && !this.object?.mesh) this.setMode('object');
		if (!this.side) this.lookFrom('front');
		const side = this.side ?? 'front';
		this.sketch = { plane: planeOf(side, [...this.cursor]), side, points: [], past: [] };
	}

	private sketchAt(x: number, y: number): Vec2 | null {
		const { plane } = this.sketch!;
		const n = new THREE.Vector3(...plane.n);
		const hit = this.view!.ray(x, y).intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, new THREE.Vector3(...plane.origin)), new THREE.Vector3());
		if (!hit) return null;
		const q = toPlane(plane, hit.toArray() as Vec3);
		if (this.snap) return [Math.round(q[0] * 4) / 4, Math.round(q[1] * 4) / 4];
		// Perto da linha do meio, encosta nela: a peça fecha sem furo
		const axis = this.sketchKind === 'lathe' || (this.sketchMirror && this.canMirrorSketch);
		if (axis && Math.abs(this.sketchScreen([0, q[1]]).x - x) < 10) q[0] = 0;
		return q;
	}

	/** Posição na janela de um ponto do desenho. */
	sketchScreen(p: Vec2): { x: number; y: number } {
		void this.viewTick;
		return this.view!.screen(new THREE.Vector3(...fromPlane(this.sketch!.plane, p)));
	}

	private nearPoint(x: number, y: number, reach: number): number {
		return this.sketch!.points.findIndex((p) => {
			const q = this.sketchScreen(p);
			return Math.hypot(q.x - x, q.y - y) < reach;
		});
	}

	private setPoints(points: Vec2[]): void {
		const s = this.sketch!;
		this.sketch = { ...s, points, past: [...s.past, s.points] };
	}

	undoPoint(): void {
		const s = this.sketch;
		if (s?.past.length) this.sketch = { ...s, points: s.past.at(-1)!, past: s.past.slice(0, -1) };
	}

	private sketchDown(touch: boolean): boolean {
		const at = this.sketchAt(this.pointer.x, this.pointer.y);
		if (!at) return false;
		const near = this.nearPoint(this.pointer.x, this.pointer.y, touch ? 24 : 10);
		this.sketchDrag = { index: near >= 0 ? near : null, path: [at] };
		return true;
	}

	private sketchMove(): void {
		const d = this.sketchDrag;
		const at = this.sketchAt(this.pointer.x, this.pointer.y);
		if (!d || !at || !this.press?.moved) return;
		d.path.push(at);
		if (d.index === null) this.sketchDraft = [...d.path];
		else {
			const s = this.sketch!;
			// O primeiro movimento guarda o antes; os outros só atualizam
			if (d.path.length === 2) this.setPoints(s.points);
			this.sketch = { ...this.sketch!, points: s.points.map((p, i) => (i === d.index ? at : p)) };
		}
	}

	private sketchUp(moved: boolean, touch: boolean): void {
		const d = this.sketchDrag!;
		const s = this.sketch!;
		this.sketchDrag = null;
		this.sketchDraft = null;
		if (d.index !== null) {
			if (!moved && d.index === 0 && s.points.length > 2) this.finishSketch(true);
			return;
		}
		if (!moved) return this.setPoints([...s.points, d.path[0]!]);
		const [a, b] = [this.sketchScreen(d.path[0]!), this.sketchScreen(d.path.at(-1)!)];
		// Tolerância de poucos pixels, na escala em que se está vendo
		const line = simplifyPath(d.path, this.view!.brushSize('', fromPlane(s.plane, d.path[0]!), 3).world);
		const first = s.points.length ? this.sketchScreen(s.points[0]!) : a;
		const closes = Math.hypot(first.x - b.x, first.y - b.y) < (touch ? 28 : 14) && s.points.length + line.length > 3;
		this.setPoints([...s.points, ...(closes ? line.slice(0, -1) : line)]);
		if (closes) this.finishSketch(true);
	}

	/** Transforma o desenho em malha; os parâmetros continuam ajustáveis no painel da última operação. */
	finishSketch(closed = false): void {
		const s = this.sketch;
		if (!s) return;
		const kind = this.sketchKind;
		const need = kind === 'solid' ? 3 : 2;
		if (s.points.length < need) {
			this.message = 'Marque pelo menos ' + need + ' pontos.';
			return;
		}
		const inEdit = this.mode === 'edit' && Boolean(this.object?.mesh);
		const mirror = this.sketchMirror && this.canMirrorSketch && kind !== 'lathe';
		let base = s.points;
		if (mirror) {
			const sign = base.reduce((sum, p) => sum + p[0], 0) < 0 ? -1 : 1;
			base = base.map((p) => (p[0] * sign < 0 ? [0, p[1]] : p));
		}
		const reach = Math.max(...[0, 1].map((k) => Math.max(...base.map((p) => p[k]!)) - Math.min(...base.map((p) => p[k]!))), 0.01);
		const nice = (x: number): number => Number(x.toPrecision(2));
		const number = (key: string, label: string, min: number, max: number, step: number, def: number): ParamSpec => ({ key, label, type: 'number', default: def, min, max, step });
		const curve = number('curve', 'Arredondar (1 = reto)', 1, 8, 1, 1);
		const specs: ParamSpec[] = kind === 'solid'
			? [number('thickness', 'Espessura', 0, 20, 0.02, nice(reach * 0.25)), curve]
			: kind === 'lathe'
				? [number('segments', 'Lados', 3, 128, 1, 32), curve, { key: 'caps', label: 'Tampas', type: 'select', default: 'both', options: [{ value: 'both', label: 'As duas' }, { value: 'bottom', label: 'Só embaixo' }, { value: 'none', label: 'Nenhuma' }] }]
				: [number('radius', 'Raio', 0.002, 5, 0.01, nice(reach * 0.05)), number('sides', 'Lados', 3, 48, 1, 12), number('curve', 'Arredondar (1 = reto)', 1, 8, 1, 3)];
		const label = { solid: 'Forma', lathe: 'Peça torneada', tube: 'Tubo' }[kind];
		const ok = this.perform('Desenhar: ' + label, specs, Object.fromEntries(specs.map((x) => [x.key, x.default])), (p) => {
			const plane = inEdit ? s.plane : planeOf(s.side);
			const path = curvePath(base, Number(p.curve), closed || kind === 'solid').map((q): Vec2 => (mirror && Math.sign(q[0]) * Math.sign(base.reduce((sum, b) => sum + b[0], 0)) < 0 ? [0, q[1]] : q));
			const mesh = kind === 'solid' ? extrudeOutline(path, plane, Number(p.thickness)) : kind === 'lathe' ? latheProfile(path, plane, Number(p.segments), closed, p.caps as 'both') : tubePath(path, plane, Number(p.radius), Number(p.sides), closed);
			if (inEdit) {
				const o = this.object!;
				const next = o.mesh!.clone();
				const start = next.faces.length;
				next.append(transformMesh(mesh, objectMatrix(this.doc, o).invert()));
				this.setMesh(next);
				this.sel = pick.selectFaces(next, next.faces.map((_, i) => i).slice(start));
				return;
			}
			this.insert(createObject('mesh', uniqueName(this.doc, label), { mesh, pos: [...s.plane.origin], modifiers: mirror ? [createModifier('mirror', newId('mod'))] : [] }));
		});
		if (!ok) return;
		this.sketch = null;
		this.tool = 'select';
		this.sync();
	}

	// ---------------------------------------------------------------- Atalhos de modelagem

	readonly hasMirror = $derived(Boolean(this.object?.modifiers.some((m) => m.kind === 'mirror')));
	readonly hasSubsurf = $derived(Boolean(this.object?.modifiers.some((m) => m.kind === 'subsurf')));

	/** Liga: corta no meio e espelha, para modelar só um lado. Desliga: junta as duas metades. */
	toggleSymmetry(): void {
		const o = this.object;
		if (!o?.mesh) return this.need('Selecione uma malha antes.');
		const mod = o.modifiers.find((m) => m.kind === 'mirror');
		if (mod) return this.applyModifierNow(mod.id);
		this.record('Simetria', () => {
			const mesh = o.mesh!.clone();
			if (mesh.bounds().min[0] < -1e-5) ops.bisect(mesh, pick.emptySelection(), { point: [0, 0, 0], normal: [1, 0, 0], clearInner: true, clearOuter: false, fill: false });
			if (!mesh.faces.length) throw new Error('A malha está toda do lado -X da origem. Use Objeto › Origem › No centro da malha antes.');
			this.sel = pick.emptySelection();
			this.doc = patchObject(this.doc, o.id, { mesh, modifiers: [createModifier('mirror', newId('mod')), ...o.modifiers] });
		});
	}

	/** Liga ou tira a superfície de subdivisão. */
	toggleSubsurf(): void {
		const o = this.object;
		if (!o?.mesh) return this.need('Selecione uma malha antes.');
		const mods = o.modifiers.filter((m) => m.kind !== 'subsurf');
		this.record(mods.length < o.modifiers.length ? 'Tirar suavização' : 'Suavizar', () => {
			if (mods.length < o.modifiers.length) {
				this.doc = patchObject(this.doc, o.id, { modifiers: mods });
				return;
			}
			const mesh = o.mesh!.clone();
			for (const f of mesh.faces) f.smooth = true;
			this.doc = patchObject(this.doc, o.id, { mesh, modifiers: [...o.modifiers, createModifier('subsurf', newId('mod'))] });
		});
	}

	need(text: string): void {
		this.message = text;
	}

	/** Tamanho real do objeto ativo, com modificadores e escala. */
	dimensions(): Vec3 | null {
		const o = this.object;
		if (!o?.mesh?.vertCount || !this.view) return null;
		const { min, max } = this.view.evaluated(this.doc, o, this.frame).bounds();
		return [0, 1, 2].map((k) => Math.abs((max[k]! - min[k]!) * o.scale[k]!)) as Vec3;
	}

	setDimension(axis: number, value: number): void {
		const now = this.dimensions()?.[axis];
		if (now && value > 0) this.setTransform('scale', axis, (this.object!.scale[axis]! * value) / now);
	}

	/** Encosta a base do que está selecionado no chão. */
	dropToFloor(): void {
		if (!this.selected.size) return this.need('Selecione um objeto antes.');
		this.record('Colocar no chão', () => {
			for (const id of this.selected) {
				const o = findObject(this.doc, id);
				const box = this.view!.boxOf([id]);
				if (!o || box.isEmpty() || (o.parent && this.selected.has(o.parent))) continue;
				const world = new THREE.Matrix4().makeTranslation(0, -box.min.y, 0).multiply(objectMatrix(this.doc, o));
				const p = findObject(this.doc, o.parent);
				this.doc = patchObject(this.doc, id, { pos: decompose(p ? objectMatrix(this.doc, p).invert().multiply(world) : world).pos });
			}
		});
	}

	/** Liga uma imagem à cor base, criando a UV se faltar. */
	useBaseImage(image: string): void {
		const o = this.object;
		const m = this.material;
		const bsdf = m?.graph.nodes.find((n) => n.type === 'principled');
		if (!o?.mesh || !m || !bsdf) return;
		this.record('Imagem na cor base', () => {
			if (!hasUv(o.mesh!)) {
				const mesh = o.mesh!.clone();
				smartProject(mesh, mesh.faces.keys(), { angle: 66, margin: 0.01 });
				this.setMesh(mesh);
			}
			const node = createNode('image', newId('n'), bsdf.x - 320, bsdf.y - 120, { image });
			const graph = { nodes: [...m.graph.nodes, node], links: [...m.graph.links.filter((l) => l.to !== bsdf.id || l.in !== 'color'), { from: node.id, out: 'color', to: bsdf.id, in: 'color' }] };
			this.doc = { ...this.doc, materials: this.doc.materials.map((x) => (x.id === m.id ? { ...x, graph } : x)) };
		});
	}

	/** Garante material, UV e imagem para o canal pintado. */
	ensurePaintTarget(): void {
		const o = this.object;
		if (!o?.mesh) return;
		const input = { color: 'color', roughness: 'roughness', metallic: 'metallic', emission: 'emission', bump: 'normal' }[this.paintChannel];
		const current = this.material;
		if (current && imageFor(current.graph, input) && hasUv(o.mesh)) return;
		this.record('Preparar textura', () => {
			let mat = current;
			if (!mat) {
				mat = createMaterial('Material ' + (this.doc.materials.length + 1));
				this.doc = patchObject({ ...this.doc, materials: [...this.doc.materials, mat] }, o.id, { materials: [mat.id] });
			}
			if (!hasUv(o.mesh!)) {
				const mesh = o.mesh!.clone();
				smartProject(mesh, mesh.faces.keys(), { angle: 66, margin: 0.01 });
				this.setMesh(mesh);
				this.message = 'UV criada automaticamente (Smart UV Project).';
			}
			if (imageFor(mat.graph, input)) return;
			const bsdf = mat.graph.nodes.find((n) => n.type === 'principled');
			if (!bsdf) throw new Error('O material precisa de um nó Principled BSDF para receber pintura.');
			const old = bsdf.values[input];
			const fill: Vec3 = this.paintChannel === 'bump' ? [128, 128, 128] : this.paintChannel === 'emission' ? [0, 0, 0] : typeof old === 'string' ? rgb(old) : [0, 0, 0].map(() => Math.round(Number(old ?? 0) * 255)) as Vec3;
			const im = createImage(mat.name + ' ' + this.paintChannel, this.textureSize, fill, input === 'color' || input === 'emission');
			const node = createNode('image', newId('n'), bsdf.x - 320, bsdf.y + ['color', 'roughness', 'metallic', 'emission', 'normal'].indexOf(input) * 130 - 120, { image: im.id });
			const nodes = [...mat.graph.nodes, node];
			const links = mat.graph.links.filter((l) => l.to !== bsdf.id || l.in !== input);
			if (input === 'normal') {
				const bump = createNode('bump', newId('n'), bsdf.x - 150, node.y, { strength: 1 });
				nodes.push(bump);
				links.push({ from: node.id, out: 'color', to: bump.id, in: 'height' }, { from: bump.id, out: 'normal', to: bsdf.id, in: 'normal' });
			} else links.push({ from: node.id, out: 'color', to: bsdf.id, in: input });
			const id = mat.id;
			const graph = this.paintChannel === 'emission' && !Number(bsdf.values.emissionStrength) ? setNodeValue({ nodes, links }, bsdf.id, 'emissionStrength', 1) : { nodes, links };
			this.doc = { ...this.doc, images: [...this.doc.images, im], materials: this.doc.materials.map((m) => (m.id === id ? { ...m, graph } : m)) };
		});
	}

	setPaintChannel(channel: PaintChannel): void {
		this.paintChannel = channel;
		this.ensurePaintTarget();
	}

	private paintImage(): ImageDoc | undefined {
		const input = { color: 'color', roughness: 'roughness', metallic: 'metallic', emission: 'emission', bump: 'normal' }[this.paintChannel];
		const id = this.material && imageFor(this.material.graph, input);
		return this.doc.images.find((i) => i.id === id);
	}

	private paintRgb(): Vec3 {
		if (this.paintChannel === 'color' || this.paintChannel === 'emission') return rgb(this.paintColor);
		const g = Math.round(this.paintValue * 255);
		return [g, g, g];
	}

	/** Balde: preenche a textura, a cor de vértice ou o peso inteiro. */
	fillPaint(): void {
		const o = this.object;
		if (!o?.mesh) return;
		if (this.mode === 'texture') {
			const im = this.paintImage();
			if (!im) return;
			const c = this.paintRgb();
			this.record('Preencher', () => {
				const data = new Uint8ClampedArray(im.data.length);
				for (let i = 0; i < data.length; i += 4) data.set([...c, 255], i);
				this.doc = { ...this.doc, images: this.doc.images.map((x) => (x.id === im.id ? { ...im, data } : x)) };
			});
			return;
		}
		const m = o.mesh.clone();
		if (this.mode === 'vertex') m.color = Array.from({ length: m.vertCount }, () => linear(this.paintColor)).flat();
		else if (this.mode === 'weight' && this.bone) {
			for (const k of Object.keys(m.groups)) if (!k.startsWith('.') && this.paintValue === 1) m.groups[k]!.fill(0);
			m.groups[this.bone] = new Array<number>(m.vertCount).fill(this.paintValue);
		} else if (this.mode === 'sculpt') delete m.groups['.mask'];
		this.record('Preencher', () => this.setMesh(m));
	}

	// ---------------------------------------------------------------- Armature

	addRig(preset: RigPreset): void {
		const target = this.object?.mesh ? this.object : undefined;
		this.record('Criar esqueleto', () => {
			const box = target ? this.view!.boxOf([target.id]) : null;
			const h = box ? Math.max(box.max.y - box.min.y, 0.01) : 2;
			const pos: Vec3 = box ? [(box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2] : [...this.cursor];
			const bones = presetBones(preset, h, box ? box.max.x - box.min.x : 0);
			const arm = createObject('armature', uniqueName(this.doc, 'Armature'), { pos, bones, pose: {} });
			this.insert(arm);
			this.bone = bones[0]!.name;
			if (target) this.bindTo(target.id, arm.id);
		});
	}

	private bindTo(meshId: string, armId: string): void {
		const arm = findObject(this.doc, armId)!;
		const o = findObject(this.doc, meshId)!;
		const mesh = o.mesh!.clone();
		const m = objectMatrix(this.doc, arm).invert().multiply(objectMatrix(this.doc, o));
		autoWeights(mesh, arm.bones!, (p) => new THREE.Vector3(...p).applyMatrix4(m).toArray() as Vec3);
		this.doc = patchObject(this.doc, meshId, { mesh, armature: armId });
		if (o.parent !== armId) this.reparent(meshId, armId);
	}

	/** Prende as malhas selecionadas à armature, com pesos automáticos. */
	bindSkin(): void {
		const arm = this.doc.objects.find((o) => o.kind === 'armature' && this.selected.has(o.id)) ?? this.armature;
		const meshes = this.doc.objects.filter((o) => o.mesh && (this.selected.has(o.id) || (o.id === this.active && arm)));
		if (!arm || !meshes.length) {
			this.message = 'Selecione a malha e a armature.';
			return;
		}
		this.record('Pesos automáticos', () => meshes.forEach((m) => this.bindTo(m.id, arm.id)));
	}

	private freeBone(o: EdObject, name: string): string {
		const used = new Set(o.bones!.map((b) => b.name));
		const base = name.replace(/\.\d{3}$/, '');
		for (let i = 1; ; i++) {
			const n = base + '.' + String(i).padStart(3, '0');
			if (!used.has(n)) return n;
		}
	}

	extrudeBone(): void {
		const o = this.object;
		const b = o?.bones?.find((x) => x.name === this.bone);
		if (!o?.bones || !b) return;
		const from = this.bonePart === 'head' ? b.head : b.tail;
		const next: EdBone = { name: this.freeBone(o, b.name), parent: this.bonePart === 'head' ? b.parent : b.name, head: [...from], tail: [...from] };
		const ok = this.record('Extrudar osso', () => {
			this.doc = patchObject(this.doc, o.id, { bones: [...o.bones!, next] });
			this.bone = next.name;
			this.bonePart = 'tail';
		});
		if (ok) this.beginModal('move', true);
	}

	deleteBone(): void {
		const o = this.object;
		const b = o?.bones?.find((x) => x.name === this.bone);
		if (!o?.bones || !b) return;
		this.record('Apagar osso', () => {
			this.doc = patchObject(this.doc, o.id, { bones: o.bones!.filter((x) => x !== b).map((x) => (x.parent === b.name ? { ...x, parent: b.parent } : x)) });
			this.bone = b.parent ?? this.object?.bones?.[0]?.name ?? null;
		});
	}

	renameBone(name: string): void {
		const arm = this.armature;
		const old = this.bone;
		if (!arm?.bones || !old || !name || arm.bones.some((b) => b.name === name)) return;
		this.record('Renomear osso', () => {
			const { [old]: pose, ...rest } = arm.pose ?? {};
			this.doc = patchObject(this.doc, arm.id, {
				bones: arm.bones!.map((b) => ({ ...b, name: b.name === old ? name : b.name, parent: b.parent === old ? name : b.parent })),
				pose: pose ? { ...rest, [name]: pose } : rest
			});
			this.doc = {
				...this.doc,
				tracks: this.doc.tracks.map((t) => (t.object === arm.id && t.bone === old ? { ...t, bone: name } : t)),
				objects: this.doc.objects.map((o) => {
					if (o.armature !== arm.id || !o.mesh?.groups[old]) return o;
					const mesh = o.mesh.clone();
					mesh.groups[name] = mesh.groups[old]!;
					delete mesh.groups[old];
					return { ...o, mesh };
				})
			};
			this.bone = name;
		});
	}

	/** Copia os ossos .L para .R (ou o contrário) espelhando em X. */
	symmetrizeBones(): void {
		const o = this.object;
		if (!o?.bones) return;
		this.record('Simetrizar ossos', () => {
			const flip = (p: Vec3): Vec3 => [-p[0], p[1], p[2]];
			const made = o.bones!.filter((b) => /\.L$/.test(b.name)).map((b) => ({ name: mirrorName(b.name), parent: b.parent && mirrorName(b.parent), head: flip(b.head), tail: flip(b.tail) }));
			if (!made.length) throw new Error('Nenhum osso termina em .L.');
			this.doc = patchObject(this.doc, o.id, { bones: [...o.bones!.filter((b) => !made.some((m) => m.name === b.name)), ...made] });
		});
	}

	clearPose(all: boolean): void {
		const o = this.object;
		if (!o?.bones) return;
		const { [this.bone ?? '']: _drop, ...rest } = o.pose ?? {};
		void _drop;
		this.record('Limpar pose', () => (this.doc = patchObject(this.doc, o.id, { pose: all ? {} : rest })));
	}

	selectBone(name: string, part: 'head' | 'tail' | 'both' = 'both'): void {
		this.bone = name;
		this.bonePart = part;
		this.sync();
	}

	// ---------------------------------------------------------------- Mover, girar, escalar

	private newSession(): TransformSession {
		return new TransformSession(this.view!, this.host!.camera(), this.viewState(), {
			pivot: this.pivotMode, proportional: this.proportional ? this.proportionalSize : 0, bonePart: this.mode === 'edit' ? this.bonePart : 'both', ikChain: this.mode === 'pose' ? this.ikChain : 0
		});
	}

	/** G/R/S: segue o ponteiro até confirmar. chained = faz parte da operação anterior (Extrude). */
	beginModal(kind: TransformKind, chained = false, alongNormal = false): void {
		if (this.isBrush || !this.view) return;
		if (this.modal) this.applySession(new THREE.Matrix4());
		const s = this.newSession();
		if (s.empty) {
			this.message = 'Nada selecionado.';
			return;
		}
		this.sessionBefore = chained ? null : this.modal ? this.sessionBefore : this.snapshot();
		this.session = s;
		this.sessionFrom = null;
		this.modal = { kind, constraint: { axis: alongNormal && s.normal.lengthSq() > 1e-6 ? 'normal' : null, plane: false }, typed: '' };
		this.view.gizmo.detach();
		this.host!.controls.enabled = false;
	}

	setConstraint(axis: 0 | 1 | 2, plane: boolean): void {
		if (!this.modal) return;
		const c = this.modal.constraint;
		this.modal = { ...this.modal, constraint: c.axis === axis && c.plane === plane ? { axis: null, plane: false } : { axis, plane } };
		this.updateModal();
	}

	typeModal(text: string): void {
		if (!this.modal) return;
		this.modal = { ...this.modal, typed: text };
		this.updateModal();
	}

	private updateModal(snap = this.snap): void {
		if (!this.modal || !this.session) return;
		const typed = /^-?\d*\.?\d+$/.test(this.modal.typed) ? Number(this.modal.typed) : null;
		const from = this.sessionFrom ?? this.pointer;
		this.applySession(this.session.matrix(this.modal.kind, from, this.sessionFrom ? this.pointer : from, this.modal.constraint, snap, typed));
	}

	private applySession(m: THREE.Matrix4): void {
		const s = this.session!;
		const doc = s.apply(m);
		if (s.mesh) {
			const o = this.object!;
			const light = s.mesh.faces.length < 3000 && o.modifiers.some((x) => x.enabled);
			if (light) {
				// Malha leve: mostra os modificadores acompanhando o gesto
				this.doc = patchObject(this.doc, o.id, { mesh: s.mesh.clone() });
				this.view!.sync(this.viewState());
			} else {
				if (!o.modifiers.some((x) => x.enabled)) this.view!.liveMesh(o.id, s.mesh, 'shape');
				this.view!.liveOverlay(s.mesh);
				this.host!.refresh();
			}
			return;
		}
		this.doc = doc;
		if (this.mode === 'edit') this.view!.sync(this.viewState());
		else {
			this.view!.applyTransforms(doc);
			this.host!.refresh();
		}
	}

	private finishSession(keep: boolean): void {
		const s = this.session;
		if (!s) return;
		const label = this.modal ? { move: 'Mover', rotate: 'Girar', scale: 'Escalar' }[this.modal.kind] : 'Transformar';
		this.session = null;
		this.modal = null;
		this.gizmoBusy = false;
		this.host!.controls.enabled = true;
		if (!keep) {
			// Cancelar um Extrude mantém as faces novas no lugar, como no Blender
			s.apply(new THREE.Matrix4());
			if (this.sessionBefore) this.restore(this.sessionBefore);
			else if (s.mesh) this.setMesh(s.mesh.clone());
			else this.doc = s.apply(new THREE.Matrix4());
		} else {
			if (s.mesh) this.setMesh(s.mesh);
			if (this.sessionBefore) this.history.push(label, this.sessionBefore);
			if (this.sessionBefore) this.lastOp = null;
			if (this.autoKey) this.keySelected();
		}
		this.sessionBefore = null;
		this.flags();
		this.sync();
	}

	confirmModal(): void {
		if (this.modal) this.finishSession(true);
	}

	cancelModal(): void {
		if (this.modal) this.finishSession(false);
	}

	// ---------------------------------------------------------------- Ponteiro

	/** Devolve true quando o editor usa o gesto e a câmera não deve girar. */
	pointerDown(e: PointerEvent): boolean {
		if (!this.on) return false;
		this.pointer = { x: e.clientX, y: e.clientY };
		const touch = e.pointerType === 'touch';
		if (e.pointerType === 'pen') this.penSeen = true;
		if (touch) this.taps.press(e.pointerId, e.clientX, e.clientY, e.timeStamp);
		clearTimeout(this.holdTimer);
		this.context = null;
		if (!e.isPrimary) {
			// Segundo dedo: vira gesto de câmera
			this.press = null;
			this.sketchDrag = this.sketchDraft = null;
			this.box = this.knife = null;
			if (this.stroke) this.endStroke(false);
			return false;
		}
		if (this.modal) {
			if (e.button === 2) this.cancelModal();
			else if (touch) this.sessionFrom = { ...this.pointer };
			else this.confirmModal();
			return true;
		}
		this.press = { ...this.pointer, id: e.pointerId, shift: e.shiftKey, moved: false, touch };
		if (e.button !== 0) return false;
		if (touch && !this.isBrush && this.tool !== 'draw') {
			// Segurar o dedo faz o papel do botão direito
			this.holdTimer = setTimeout(() => {
				const p = this.press;
				if (!p || p.moved || this.modal || this.gizmoBusy) return;
				this.press = null;
				this.box = this.knife = null;
				this.openContext(p.x, p.y, true);
			}, 500);
		}
		// Com caneta em uso, a caneta pinta e o dedo gira a câmera
		if (this.isBrush && this.brushOn && !e.altKey && !(touch && this.penSeen)) return this.beginStroke(e);
		if (this.tool === 'draw' && this.sketch) return !e.altKey && !(touch && this.penSeen) && this.sketchDown(touch);
		if (this.tool === 'box') {
			this.box = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY };
			return true;
		}
		if (this.tool === 'knife' && this.mode === 'edit') {
			this.knife = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY };
			return true;
		}
		return false;
	}

	pointerMove(e: PointerEvent): void {
		if (!this.on) return;
		if (e.pointerType === 'touch') this.taps.move(e.pointerId, e.clientX, e.clientY);
		if (!e.isPrimary) return;
		const p = this.press;
		this.pointer = { x: e.clientX, y: e.clientY };
		if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > (p.touch ? 10 : 4)) p.moved = true;
		if (this.modal) {
			if (e.pointerType === 'touch' && !this.sessionFrom) return;
			this.sessionFrom ??= { ...this.pointer };
			this.updateModal(this.snap !== e.ctrlKey);
			return;
		}
		if (this.sketchDrag) this.sketchMove();
		else if (this.box) this.box = { ...this.box, x1: e.clientX, y1: e.clientY };
		else if (this.knife) this.knife = { ...this.knife, x1: e.clientX, y1: e.clientY };
		else if (this.stroke) this.continueStroke(e);
		else if (this.isBrush && this.brushOn && this.active && e.pointerType !== 'touch') this.hoverBrush();
	}

	pointerUp(e: PointerEvent): void {
		if (!this.on) return;
		clearTimeout(this.holdTimer);
		if (e.type === 'pointercancel') this.taps.cancel();
		const fingers = e.pointerType === 'touch' ? this.taps.release(e.pointerId, e.timeStamp) : 0;
		if (fingers > 1) {
			this.press = null;
			if (this.modal) this.cancelModal();
			else if (fingers === 2) this.undo();
			else this.redo();
			return;
		}
		if (!e.isPrimary) return;
		const p = this.press;
		this.press = null;
		if (this.modal) {
			if (e.pointerType === 'touch' && this.sessionFrom) this.confirmModal();
			return;
		}
		if (this.stroke) return this.endStroke(true);
		if (this.sketchDrag) {
			if (e.type !== 'pointercancel') return this.sketchUp(Boolean(p?.moved), e.pointerType === 'touch');
			this.sketchDrag = this.sketchDraft = null;
			return;
		}
		if (this.box) {
			const b = this.box;
			this.box = null;
			if (p?.moved) return this.selectBox({ x0: Math.min(b.x0, b.x1), y0: Math.min(b.y0, b.y1), x1: Math.max(b.x0, b.x1), y1: Math.max(b.y0, b.y1) }, p.shift || this.multi);
		}
		if (this.knife) {
			const k = this.knife;
			this.knife = null;
			if (p?.moved) this.cutLine(k);
			return;
		}
		if (this.gizmoBusy) return;
		if (!p || p.moved || this.isBrush || e.type === 'pointercancel') return;
		if (e.button === 2) return this.openContext(p.x, p.y, p.touch);
		if (e.button !== 0) return;
		const last = this.lastClick;
		const twice = e.timeStamp - last.at < 350 && Math.hypot(p.x - last.x, p.y - last.y) < (p.touch ? 24 : 6);
		this.lastClick = { x: p.x, y: p.y, at: twice ? 0 : e.timeStamp };
		const shift = p.shift || this.multi;
		const before = this.active;
		// Dois toques: laço de arestas na edição; no modo objeto, entra na edição
		this.click(p.x, p.y, shift, p.touch, e.altKey || (twice && this.mode === 'edit' && this.object?.kind === 'mesh'), e.ctrlKey);
		if (twice && this.mode === 'object' && this.tool !== 'cursor' && !shift && this.active && this.active === before && this.object?.mesh) this.setMode('edit');
	}

	private openContext(x: number, y: number, touch: boolean): void {
		if (this.tool === 'draw') return;
		if (this.mode === 'object') {
			const id = this.view!.pickObject(this.doc, x, y, touch ? 26 : 14);
			if (id && !this.selected.has(id)) this.select([id]);
		} else if (this.mode === 'edit' && !this.sel.verts.size) this.click(x, y, false, touch, false, false);
		this.context = { x, y };
	}

	private click(x: number, y: number, shift: boolean, touch: boolean, alt: boolean, ctrl: boolean): void {
		const v = this.view!;
		const slop = touch ? 26 : 14;
		const o = this.object;
		if (this.tool === 'cursor') {
			const id = v.pickObject(this.doc, x, y, 0);
			const hit = id ? v.hitMesh(id, x, y) : null;
			if (hit) this.cursor = new THREE.Vector3(...hit.point).applyMatrix4(v.worldMatrix(id!)).toArray() as Vec3;
			else {
				const q = v.ray(x, y).intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
				if (q) this.cursor = q.toArray() as Vec3;
			}
			return this.sync();
		}
		if ((this.mode === 'pose' || this.mode === 'edit') && o?.kind === 'armature') {
			const name = v.pickBone(o.id, x, y, slop);
			if (name) this.selectBone(name);
			return;
		}
		if (this.mode === 'edit' && o?.mesh) {
			const m = o.mesh;
			const hit = v.pickElement(o.id, m, this.selectMode === 'face' ? 'face' : alt ? 'edge' : this.selectMode, x, y, slop, this.xray);
			if (hit === null) {
				if (!shift) this.setSel(pick.emptySelection());
				return;
			}
			if (alt) {
				const edge = this.selectMode === 'face' ? pick.faceEdges(m.faces[hit]!.v)[0]! : hit;
				const loop = pick.selectEdges(m, ctrl ? pick.edgeRing(m, edge).edges : pick.edgeLoop(m, edge));
				return this.setSel(shift ? merge(m, this.sel, loop) : loop);
			}
			const field = { vert: 'verts', edge: 'edges', face: 'faces' }[this.selectMode] as keyof Selection;
			const set = new Set<number>(shift ? this.sel[field] : []);
			if (shift && set.has(hit)) set.delete(hit);
			else {
				set.delete(hit);
				set.add(hit);
			}
			return this.setSel(this.selectMode === 'vert' ? pick.selectVerts(m, set) : this.selectMode === 'edge' ? pick.selectEdges(m, set) : pick.selectFaces(m, set));
		}
		const id = v.pickObject(this.doc, x, y, slop);
		if (!id) {
			if (!shift) this.select([]);
			return;
		}
		if (!shift) return this.select([id]);
		const next = new Set(this.selected);
		if (next.has(id) && this.active === id) {
			next.delete(id);
			return this.select(next);
		}
		next.add(id);
		this.select(next, id);
	}

	private selectBox(b: { x0: number; y0: number; x1: number; y1: number }, extend: boolean): void {
		const v = this.view!;
		const o = this.object;
		if (this.mode === 'edit' && o?.mesh) {
			const m = o.mesh;
			const verts = v.boxVerts(o.id, m, b, this.xray);
			let s = pick.selectVerts(m, verts);
			if (this.selectMode !== 'vert') s = pick.convertSelection(m, s, this.selectMode);
			return this.setSel(extend ? merge(m, this.sel, s) : s);
		}
		const ids = this.doc.objects.filter((x) => {
			if (!x.visible || x.guide?.locked) return false;
			const c = v.boxOf([x.id]).getCenter(new THREE.Vector3());
			const q = v.screen(c);
			return q.z < 1 && q.x >= b.x0 && q.x <= b.x1 && q.y >= b.y0 && q.y <= b.y1;
		}).map((x) => x.id);
		this.select(extend ? [...this.selected, ...ids] : ids);
	}

	/** Faca: corta as faces pela linha desenhada na tela (só a seleção, se houver). */
	private cutLine(k: { x0: number; y0: number; x1: number; y1: number }): void {
		const o = this.object;
		if (!o?.mesh) return;
		const inv = this.view!.worldMatrix(o.id).invert();
		const a = this.view!.ray(k.x0, k.y0);
		const b = this.view!.ray(k.x1, k.y1);
		const [p0, p1, p2] = [a.at(1, new THREE.Vector3()), b.at(1, new THREE.Vector3()), a.at(5, new THREE.Vector3())].map((p) => p.applyMatrix4(inv)) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
		const normal = p1.clone().sub(p0).cross(p2.sub(p0)).normalize();
		this.record('Faca', () => {
			const mesh = o.mesh!.clone();
			this.sel = ops.bisect(mesh, this.sel, { point: p0.toArray() as Vec3, normal: normal.toArray() as Vec3, clearInner: false, clearOuter: false, fill: false });
			this.setMesh(mesh);
			if (this.selectMode === 'face') this.selectMode = 'edge';
		});
	}

	// ---------------------------------------------------------------- Pincéis

	private hoverBrush(): void {
		const hit = this.view!.hitMesh(this.active!, this.pointer.x, this.pointer.y);
		this.view!.showBrush(this.active!, hit, hit ? this.view!.brushSize(this.active!, hit.point, this.brushRadius).world : 0, this.mode === 'sculpt' ? '#ffffff' : this.paintColor);
	}

	private beginStroke(e: PointerEvent): boolean {
		const o = this.object;
		if (!o?.mesh) return false;
		const hit = this.view!.hitMesh(o.id, e.clientX, e.clientY);
		// Fora do modelo o arrasto continua girando a câmera
		if (!hit) return false;
		if (this.mode === 'weight' && !this.bone) {
			this.message = 'Escolha um osso para pintar os pesos.';
			return true;
		}
		const before = this.snapshot();
		const smooth = this.mode === 'sculpt' && e.shiftKey;
		const mesh = this.mode === 'texture' ? o.mesh : o.mesh.clone();
		const base = this.mode === 'texture' ? this.paintImage() : undefined;
		if (this.mode === 'texture' && !base) {
			this.ensurePaintTarget();
			return true;
		}
		this.stroke = {
			before, id: o.id, mesh, last: { x: e.clientX, y: e.clientY }, invert: this.brushInvert !== e.ctrlKey, smooth, dirty: false,
			sculpt: this.mode === 'sculpt' ? new SculptStroke(mesh, smooth ? 'smooth' : this.sculptBrush) : undefined,
			image: base ? { ...base, data: base.data.slice() } : undefined
		};
		this.dab(e.clientX, e.clientY, e.pressure || 0.5, e.pointerType === 'pen');
		return true;
	}

	private continueStroke(e: PointerEvent): void {
		const s = this.stroke!;
		const drag = this.mode === 'sculpt' && !s.smooth && ['grab', 'snake', 'thumb', 'twist'].includes(this.sculptBrush);
		const dist = Math.hypot(e.clientX - s.last.x, e.clientY - s.last.y);
		const gap = Math.max(2, this.brushRadius * 0.22);
		if (!drag && dist < gap) return;
		const n = drag ? 1 : Math.min(10, Math.floor(dist / gap));
		const from = s.last;
		for (let i = 1; i <= n; i++) this.dab(from.x + ((e.clientX - from.x) * i) / n, from.y + ((e.clientY - from.y) * i) / n, e.pressure || 0.5, e.pointerType === 'pen');
		s.last = { x: e.clientX, y: e.clientY };
	}

	private dab(x: number, y: number, pressure: number, pen: boolean): void {
		const s = this.stroke!;
		const v = this.view!;
		const strength = this.brushStrength * (pen ? pressure * 2 : 1);
		const sticky = Boolean(s.sculpt) && !s.smooth && ['grab', 'snake', 'thumb', 'twist'].includes(this.sculptBrush);
		let hit = sticky && s.anchor ? null : v.hitMesh(s.id, x, y);
		if (sticky) {
			if (hit) {
				s.anchor = hit.point;
				s.prev = hit.point;
				s.size = v.brushSize(s.id, hit.point, this.brushRadius);
				this.strokeNormal = hit.normal;
			}
			if (!s.anchor) return;
			const at = v.dragPoint(s.id, s.anchor, x, y);
			const delta: Vec3 = [at[0] - s.prev![0], at[1] - s.prev![1], at[2] - s.prev![2]];
			hit = { point: this.sculptBrush === 'snake' ? s.prev! : s.anchor, normal: this.strokeNormal, face: 0, distance: 0 };
			s.prev = at;
			this.sculptDab(hit.point, hit.normal, s.size!.local, strength, delta);
		} else {
			if (!hit) return;
			const size = v.brushSize(s.id, hit.point, this.brushRadius);
			v.showBrush(s.id, hit, size.world, this.mode === 'sculpt' ? '#ffffff' : this.paintColor);
			if (s.sculpt) this.sculptDab(hit.point, hit.normal, size.local, strength, [0, 0, 0]);
			else for (const m of this.mirrors()) {
				const center = m(hit.point);
				if (this.mode === 'vertex') s.dirty = paintVerts(s.mesh, linear(this.paintColor), { center, radius: size.local, strength, blend: this.paintBlend }) || s.dirty;
				else if (this.mode === 'weight') s.dirty = paintWeights(s.mesh, this.bone!, this.paintValue, { center, radius: size.local, strength, blend: this.paintBlend }) || s.dirty;
				else if (s.image) {
					const box = paintTexture(s.mesh, s.image, { center, radius: size.local, strength, hardness: this.paintHardness, color: this.paintBlend === 'blur' ? null : this.paintRgb(), blend: this.paintBlend, view: m(v.viewAxes(s.id).look) }, this.object!.materials.length > 1 ? this.materialSlot : -1);
					if (box) {
						s.dirty = true;
						v.updateTexture(s.image, box);
					}
				}
			}
			if (this.mode === 'vertex' || this.mode === 'weight') v.liveMesh(s.id, s.mesh, 'color');
			this.host!.refresh();
		}
	}

	private strokeNormal: Vec3 = [0, 0, 1];

	private mirrors(): ((p: Vec3) => Vec3)[] {
		let list: ((p: Vec3) => Vec3)[] = [(p) => p];
		this.symmetry.forEach((on, k) => {
			if (!on) return;
			const flip = (p: Vec3): Vec3 => p.map((x, i) => (i === k ? -x : x)) as Vec3;
			list = [...list, ...list.map((f) => (p: Vec3) => flip(f(p)))];
		});
		// Peso com simetria exigiria trocar também o osso; pinta só o lado tocado
		return this.mode === 'weight' ? list.slice(0, 1) : list;
	}

	private sculptDab(center: Vec3, normal: Vec3, radius: number, strength: number, delta: Vec3): void {
		const s = this.stroke!;
		this.mirrors().forEach((m, slot) => {
			const hit = s.sculpt!.dab({ center: m(center), normal: m(normal), radius, strength, invert: s.invert, delta: m(delta) }, slot);
			if (hit.length) s.dirty = true;
		});
		this.view!.liveMesh(s.id, s.mesh, this.sculptBrush === 'mask' && !s.smooth ? 'color' : 'shape', s.sculpt!.normals);
	}

	private endStroke(keep: boolean): void {
		const s = this.stroke!;
		this.stroke = null;
		if (!keep || !s.dirty) {
			this.restore(s.before);
			if (s.image) this.doc = { ...this.doc, images: this.doc.images.map((i) => (i.id === s.image!.id ? { ...i } : i)) };
			if (s.dirty) this.doc = patchObject(this.doc, s.id, { mesh: findObject(this.doc, s.id)!.mesh!.clone() });
			return this.sync();
		}
		if (s.image) this.doc = { ...this.doc, images: this.doc.images.map((i) => (i.id === s.image!.id ? s.image! : i)) };
		else this.setMesh(s.mesh, s.id);
		const label = this.mode === 'sculpt' ? (SCULPT_BRUSHES.find((b) => b.id === this.sculptBrush)?.label ?? 'Esculpir') : 'Pintar';
		this.history.push(label, s.before);
		this.lastOp = null;
		this.flags();
		this.sync();
	}

	// ---------------------------------------------------------------- Vista

	/** Vista alinhada: sem perspectiva, para medir e contornar. Girar a câmera volta ao normal. */
	lookFrom(dir: ViewSide, box: THREE.Box3 | null = null): void {
		if (!this.view) return;
		const fresh = !this.ortho;
		if (fresh) {
			this.ortho = true;
			this.host!.setOrtho(true);
		}
		this.view.lookFrom(SIDES[dir].dir, box);
		// Só agora: durante a troca a câmera ainda está inclinada
		if (fresh) {
			this.autoOrtho = true;
			this.sync();
		}
		this.cameraMoved();
	}

	/** Volta à vista livre em perspectiva. */
	lookFree(): void {
		if (this.ortho) this.leaveOrtho();
		this.home();
	}

	private leaveOrtho(): void {
		this.autoOrtho = false;
		this.ortho = false;
		this.host!.setOrtho(false);
		this.sync();
	}

	private cameraMoved(): void {
		const { controls } = this.host!;
		const c = this.host!.camera().position;
		const side = facingSide([c.x - controls.target.x, c.y - controls.target.y, c.z - controls.target.z]);
		this.viewTick++;
		if (this.autoOrtho && !side) return this.leaveOrtho();
		if (side === this.side) return this.view?.alignGrid(this.ortho ? side : null);
		this.side = side;
		this.view?.alignGrid(this.ortho ? side : null);
	}

	toggleLock(): void {
		this.viewLock = !this.viewLock;
		this.applyLock();
		this.message = this.viewLock ? 'Vista travada: arrastar desliza em vez de girar.' : 'Vista destravada.';
	}

	private applyLock(): void {
		const { controls } = this.host!;
		controls.mouseButtons.LEFT = this.viewLock ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
		controls.touches.ONE = this.viewLock ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
	}

	frameSelected(): void {
		const o = this.object;
		const ids = this.selected.size ? this.selected : this.doc.objects.map((x) => x.id);
		const box = this.mode === 'edit' && o?.mesh && this.sel.verts.size ? this.view?.boxOf([o.id], this.sel.verts, o.mesh) : this.view?.boxOf(ids);
		if (box) this.view!.lookFrom(null, box);
	}

	toggleOrtho(): void {
		this.ortho = !this.ortho;
		this.autoOrtho = false;
		this.host?.setOrtho(this.ortho);
		this.sync();
		this.cameraMoved();
	}

	setShading(s: Shading): void {
		this.shading = s;
		this.sync();
	}

	set<K extends 'xray' | 'overlays' | 'tool' | 'pivotMode' | 'snap'>(key: K, value: this[K]): void {
		this[key] = value;
		if (key === 'tool') {
			this.sketch = this.sketchDraft = this.sketchDrag = null;
			if (value === 'draw') this.startSketch();
		}
		this.sync();
	}

	/** Objetos e cursor: encaixes do menu Shift+S. */
	snapTo(what: 'cursor-origin' | 'cursor-selected' | 'selected-cursor'): void {
		if (what === 'cursor-origin') this.cursor = [0, 0, 0];
		else if (what === 'cursor-selected') this.cursor = this.newSession().pivot.toArray() as Vec3;
		else return void this.record('Seleção para o cursor', () => {
			const s = this.newSession();
			const move = new THREE.Vector3(...this.cursor).sub(s.pivot);
			this.doc = s.apply(new THREE.Matrix4().makeTranslation(move));
			if (s.mesh) this.setMesh(s.mesh);
		});
		this.sync();
	}

	// ---------------------------------------------------------------- Animação

	setFrame(frame: number): void {
		this.frame = Math.max(this.doc.start, Math.min(this.doc.end, Math.round(frame)));
		this.doc = poseAt(this.doc, this.frame);
		this.sync();
	}

	play(): void {
		if (this.playing) return this.stop();
		this.playing = true;
		const t0 = performance.now() - ((this.frame - this.doc.start) / this.doc.fps) * 1000;
		const waves = this.doc.objects.some((o) => o.modifiers.some((m) => m.kind === 'wave' && m.enabled));
		const tick = (now: number): void => {
			if (!this.playing) return;
			const length = this.doc.end - this.doc.start + 1;
			const at = this.doc.start + ((((now - t0) / 1000) * this.doc.fps) % length);
			this.frame = Math.floor(at);
			const posed = poseAt(this.doc, Math.min(at, this.doc.end));
			if (waves) this.view?.sync({ ...this.viewState(), doc: posed });
			else this.view?.applyTransforms(posed);
			this.host?.refresh();
			this.playTimer = requestAnimationFrame(tick);
		};
		this.playTimer = requestAnimationFrame(tick);
	}

	stop(): void {
		if (!this.playing) return;
		cancelAnimationFrame(this.playTimer);
		this.playing = false;
		this.setFrame(this.frame);
	}

	/** I: grava posição, rotação e escala do que está selecionado no quadro atual. */
	keySelected(props: AnimProp[] = ['pos', 'rot', 'scale']): void {
		if (this.mode !== 'object' && this.mode !== 'pose') return;
		const targets: { id: string; bone?: string; t: Transform }[] = [];
		const o = this.object;
		if (this.mode === 'pose' && o?.bones) {
			const names = this.ikChain > 0 ? o.bones.map((b) => b.name) : this.bone ? [this.bone] : [];
			for (const bone of names) targets.push({ id: o.id, bone, t: o.pose?.[bone] ?? IDENTITY });
		} else for (const id of this.selected) targets.push({ id, t: findObject(this.doc, id)! });
		if (!targets.length) {
			this.message = 'Selecione o que quer animar.';
			return;
		}
		this.record('Inserir keyframe', () => {
			for (const x of targets) for (const p of props) this.doc = insertKey(this.doc, x.id, x.bone, p, this.frame, x.t[p]);
		});
		this.message = 'Keyframe no quadro ' + this.frame;
	}

	/** Quadros com keyframe do que está selecionado. */
	keyFrames(): number[] {
		return [...new Set(this.doc.tracks.filter(this.isTarget).flatMap((t) => t.keys.map((k) => k.frame)))].sort((a, b) => a - b);
	}

	private isTarget = (t: { object: string; bone?: string }): boolean => (this.mode === 'pose' ? t.object === this.active : this.selected.has(t.object) || this.doc.objects.some((o) => o.armature === t.object && this.selected.has(o.id)));

	deleteKey(frame = this.frame): void {
		this.record('Apagar keyframe', () => (this.doc = editKeys(this.doc, this.isTarget, (k) => k.filter((x) => x.frame !== frame))));
	}

	moveKey(from: number, to: number): void {
		if (from === to) return;
		this.record('Mover keyframe', () => (this.doc = editKeys(this.doc, this.isTarget, (k) => (k.some((x) => x.frame === from) ? [...k.filter((x) => x.frame !== to && x.frame !== from), { ...k.find((x) => x.frame === from)!, frame: to }] : k))));
	}

	setEase(ease: 'bezier' | 'linear' | 'constant'): void {
		this.record('Interpolação', () => (this.doc = editKeys(this.doc, this.isTarget, (k) => k.map((x) => ({ ...x, ease })))));
	}

	setRange(patch: Partial<Pick<EditorDoc, 'start' | 'end' | 'fps' | 'world'>>): void {
		this.coalesce('cena' + Object.keys(patch).join(), 'Cena', () => {
			const next = { ...this.doc, ...patch };
			if (next.end > next.start && next.fps >= 1 && next.end <= 5000) this.doc = next;
		});
	}

	// ---------------------------------------------------------------- Teclado

	/** Atalhos do Blender. Devolve true se a tecla foi usada. */
	key(e: KeyboardEvent): boolean {
		if (!this.on) return false;
		const k = e.key.toLowerCase();
		const ctrl = e.ctrlKey || e.metaKey;
		if (this.modal) {
			if (k === 'escape') this.cancelModal();
			else if (k === 'enter' || k === ' ') this.confirmModal();
			else if (k === 'x' || k === 'y' || k === 'z') this.setConstraint({ x: 0, y: 1, z: 2 }[k] as 0 | 1 | 2, e.shiftKey);
			else if (k === 'backspace') this.typeModal(this.modal.typed.slice(0, -1));
			else if (/^[\d.]$/.test(k)) this.typeModal(this.modal.typed + k);
			else if (k === '-') this.typeModal(this.modal.typed.startsWith('-') ? this.modal.typed.slice(1) : '-' + this.modal.typed);
			else if (k === 'g' && this.modal.kind === 'move' && this.mode === 'edit') {
				this.cancelModal();
				this.runOperator('edge-slide');
			} else if (k === 'g' || k === 'r' || k === 's') this.beginModal(({ g: 'move', r: 'rotate', s: 'scale' } as const)[k]);
			return true;
		}
		if (this.sketch && !ctrl && ['escape', 'enter', 'backspace'].includes(k)) {
			if (k === 'escape') this.set('tool', 'select');
			else if (k === 'enter') this.finishSketch();
			else this.undoPoint();
			return true;
		}
		if (ctrl && k === 'z') {
			if (e.shiftKey) this.redo();
			else this.undo();
			return true;
		}
		const combo = (ctrl ? 'ctrl+' : '') + (e.altKey ? 'alt+' : '') + (e.shiftKey ? 'shift+' : '') + k;
		const view: Record<string, () => void> = {
			Numpad1: () => this.lookFrom(ctrl ? 'back' : 'front'), Numpad3: () => this.lookFrom(ctrl ? 'left' : 'right'), Numpad7: () => this.lookFrom(ctrl ? 'bottom' : 'top'),
			Numpad5: () => this.toggleOrtho(), NumpadDecimal: () => this.frameSelected()
		};
		if (view[e.code]) {
			view[e.code]!();
			return true;
		}
		const common: Record<string, () => void> = {
			tab: () => this.setMode(this.mode === 'edit' ? 'object' : 'edit'),
			'ctrl+tab': () => this.setMode(this.object?.kind === 'armature' ? (this.mode === 'pose' ? 'object' : 'pose') : this.mode === 'sculpt' ? 'object' : 'sculpt'),
			'.': () => this.frameSelected(), home: () => this.frameSelected(), 'alt+z': () => this.set('xray', !this.xray), ' ': () => this.play(),
			arrowleft: () => this.setFrame(this.frame - 1), arrowright: () => this.setFrame(this.frame + 1),
			z: () => this.setShading(({ wireframe: 'solid', solid: 'material', material: 'rendered', rendered: 'wireframe' } as const)[this.shading])
		};
		const move: Record<string, () => void> = {
			g: () => this.beginModal('move'), r: () => this.beginModal('rotate'), s: () => this.beginModal('scale'), b: () => this.set('tool', this.tool === 'box' ? 'select' : 'box'), w: () => this.set('tool', 'select'),
			d: () => this.set('tool', this.tool === 'draw' ? 'select' : 'draw'),
			a: () => this.selectAll(true), 'alt+a': () => this.selectAll(false), 'ctrl+i': () => this.selectMore('invert')
		};
		const object: Record<string, () => void> = {
			x: () => this.deleteSelected(), delete: () => this.deleteSelected(), 'shift+d': () => this.duplicate(), 'ctrl+j': () => this.join(), 'ctrl+p': () => this.setParent(), 'alt+p': () => this.setParent(true),
			'ctrl+a': () => this.applyTransform('all'), h: () => this.hide(false), 'alt+h': () => this.hide(true), i: () => this.keySelected(), 'alt+i': () => this.deleteKey(), 'ctrl+c': () => this.copy(), 'shift+c': () => this.snapTo('cursor-origin')
		};
		const edit: Record<string, () => void> = {
			'1': () => this.setSelectMode('vert'), '2': () => this.setSelectMode('edge'), '3': () => this.setSelectMode('face'), o: () => (this.proportional = !this.proportional), k: () => this.set('tool', this.tool === 'knife' ? 'select' : 'knife'),
			l: () => this.selectMore('linked'), 'ctrl+l': () => this.selectMore('linked'), 'ctrl++': () => this.selectMore('grow'), 'ctrl+-': () => this.selectMore('shrink'), p: () => this.separate('selection'),
			x: () => this.runOperator('delete-' + { vert: 'verts', edge: 'edges', face: 'faces' }[this.selectMode]), delete: () => this.runOperator('delete-' + { vert: 'verts', edge: 'edges', face: 'faces' }[this.selectMode]),
			...Object.fromEntries(MESH_OPERATORS.filter((op) => op.key && !op.key.includes(' ')).map((op) => [op.key!, () => this.runOperator(op.id)]))
		};
		const bones: Record<string, () => void> = { e: () => this.extrudeBone(), x: () => this.deleteBone(), delete: () => this.deleteBone() };
		const pose: Record<string, () => void> = { i: () => this.keySelected(), 'alt+i': () => this.deleteKey(), 'alt+r': () => this.clearPose(false) };
		const brush: Record<string, () => void> = {
			f: () => (this.brushRadius = Math.min(300, Math.round(this.brushRadius * 1.25))), 'shift+f': () => (this.brushRadius = Math.max(5, Math.round(this.brushRadius / 1.25))),
			'[': () => (this.brushRadius = Math.max(5, this.brushRadius - 10)), ']': () => (this.brushRadius = Math.min(300, this.brushRadius + 10)), 'ctrl+x': () => this.fillPaint(),
			...(this.mode === 'sculpt' ? Object.fromEntries(SCULPT_BRUSHES.filter((b) => b.key).map((b) => [b.key!, () => (this.sculptBrush = b.id)])) : {})
		};
		const table = this.isBrush ? { ...common, ...brush } : { ...common, ...move, ...(this.mode === 'object' ? object : this.mode === 'pose' ? pose : this.object?.kind === 'armature' ? bones : edit) };
		const run = table[combo];
		run?.();
		return Boolean(run);
	}
}

/** Tira do documento as imagens que só serviam a guias removidas. */
function dropGuideImages(before: EditorDoc, after: EditorDoc): EditorDoc {
	const used = new Set(after.objects.map((o) => o.guide?.image));
	const gone = new Set(before.objects.map((o) => o.guide?.image).filter((id) => id && !used.has(id)));
	return gone.size ? { ...after, images: after.images.filter((i) => !gone.has(i.id)) } : after;
}

function merge(m: PolyMesh, a: Selection, b: Selection): Selection {
	return { verts: new Set([...a.verts, ...b.verts]), edges: new Set([...a.edges, ...b.edges]), faces: new Set([...a.faces, ...b.faces]) };
}

function compose(t: Transform): THREE.Matrix4 {
	return new THREE.Matrix4().compose(new THREE.Vector3(...t.pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(...t.rot)), new THREE.Vector3(...t.scale));
}

function decompose(m: THREE.Matrix4): Transform {
	const [p, q, s] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
	m.decompose(p, q, s);
	const e = new THREE.Euler().setFromQuaternion(q);
	return { pos: p.toArray() as Vec3, rot: [e.x, e.y, e.z], scale: s.toArray() as Vec3 };
}

/** Rotação que aponta -Z de from para to. */
function lookRotation(from: Vec3, to: Vec3): Vec3 {
	const m = new THREE.Matrix4().lookAt(new THREE.Vector3(...from), new THREE.Vector3(...to), new THREE.Vector3(0, 1, 0));
	const e = new THREE.Euler().setFromRotationMatrix(m);
	return [e.x, e.y, e.z];
}

function hasUv(m: PolyMesh): boolean {
	return m.faces.some((f) => f.uv.some((x) => x !== 0));
}

function vertexColorGraph(): ShaderGraph {
	const g = defaultGraph();
	return { nodes: [...g.nodes, createNode('vertexColor', 'cor', -260, -60)], links: [...g.links, { from: 'cor', out: 'color', to: 'bsdf', in: 'color' }] };
}
