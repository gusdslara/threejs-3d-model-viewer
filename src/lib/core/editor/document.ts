/**
 * Documento do editor. Tudo aqui é tratado como imutável: mudar algo cria um registro novo,
 * então desfazer é só voltar à referência anterior.
 */
import type { Modifier } from '../mesh/modifiers';
import type { PolyMesh, Vec3 } from '../mesh/poly-mesh';
import { defaultGraph, type ShaderGraph } from './shader-graph';

export type ObjectKind = 'mesh' | 'light' | 'camera' | 'armature' | 'empty';
export type LightType = 'point' | 'sun' | 'spot' | 'area';

export interface Transform {
	pos: Vec3;
	/** Euler XYZ em radianos. */
	rot: Vec3;
	scale: Vec3;
}

export interface EdBone {
	name: string;
	parent: string | null;
	head: Vec3;
	tail: Vec3;
}

export interface LightData {
	type: LightType;
	color: string;
	power: number;
	/** Abertura do spot, em graus. */
	angle: number;
	size: number;
}

export type GuideDepth = 'back' | 'normal' | 'front';

/** Imagem de guia: aparece só ao editar, nunca na exportação nem no render. */
export interface GuideData {
	image: string;
	/** Largura dividida pela altura. */
	aspect: number;
	/** Altura em unidades da cena, antes da escala do objeto. */
	size: number;
	opacity: number;
	depth: GuideDepth;
	/** Travada: toques na cena passam por ela. */
	locked: boolean;
	/** Só aparece olhando de frente para ela. */
	alignedOnly: boolean;
}

export interface EdObject extends Transform {
	id: string;
	name: string;
	kind: ObjectKind;
	parent: string | null;
	visible: boolean;
	mesh?: PolyMesh;
	modifiers: Modifier[];
	materials: string[];
	/** Armature que deforma esta malha. */
	armature?: string;
	light?: LightData;
	fov?: number;
	guide?: GuideData;
	bones?: EdBone[];
	pose?: Record<string, Transform>;
}

export interface MaterialDoc {
	id: string;
	name: string;
	graph: ShaderGraph;
}

export interface ImageDoc {
	id: string;
	name: string;
	width: number;
	height: number;
	data: Uint8ClampedArray<ArrayBuffer>;
	srgb: boolean;
}

export type AnimProp = 'pos' | 'rot' | 'scale';
export type Ease = 'bezier' | 'linear' | 'constant';

export interface Keyframe {
	frame: number;
	value: Vec3;
	ease: Ease;
}

export interface Track {
	object: string;
	bone?: string;
	prop: AnimProp;
	keys: Keyframe[];
}

export interface EditorDoc {
	objects: EdObject[];
	materials: MaterialDoc[];
	images: ImageDoc[];
	tracks: Track[];
	world: { color: string; strength: number };
	fps: number;
	start: number;
	end: number;
}

let counter = 0;
export const newId = (prefix: string): string => prefix + '-' + Date.now().toString(36) + (counter++).toString(36);

export const IDENTITY: Transform = { pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1] };

export function emptyDoc(): EditorDoc {
	return { objects: [], materials: [], images: [], tracks: [], world: { color: '#20242c', strength: 1 }, fps: 24, start: 1, end: 120 };
}

export function createObject(kind: ObjectKind, name: string, patch: Partial<EdObject> = {}): EdObject {
	return { id: newId(kind), name, kind, parent: null, visible: true, modifiers: [], materials: [], pos: [0, 0, 0], rot: [0, 0, 0], scale: [1, 1, 1], ...patch };
}

export function createMaterial(name: string, graph = defaultGraph()): MaterialDoc {
	return { id: newId('mat'), name, graph };
}

export function createImage(name: string, size: number, color: Vec3 = [255, 255, 255], srgb = true): ImageDoc {
	const data = new Uint8ClampedArray(size * size * 4);
	for (let i = 0; i < data.length; i += 4) data.set([color[0], color[1], color[2], 255], i);
	return { id: newId('img'), name, width: size, height: size, data, srgb };
}

/** Nome livre no estilo do Blender: Cubo, Cubo.001, Cubo.002… */
export function uniqueName(doc: EditorDoc, wanted: string): string {
	const base = wanted.replace(/\.\d{3,}$/, '');
	const used = new Set(doc.objects.map((o) => o.name));
	if (!used.has(wanted)) return wanted;
	for (let i = 1; ; i++) {
		const name = base + '.' + String(i).padStart(3, '0');
		if (!used.has(name)) return name;
	}
}

export const findObject = (doc: EditorDoc, id: string | null): EdObject | undefined => doc.objects.find((o) => o.id === id);

export function patchObject(doc: EditorDoc, id: string, patch: Partial<EdObject>): EditorDoc {
	return { ...doc, objects: doc.objects.map((o) => (o.id === id ? { ...o, ...patch } : o)) };
}

export function descendants(doc: EditorDoc, id: string): Set<string> {
	const out = new Set<string>();
	const stack = [id];
	while (stack.length) {
		const p = stack.pop()!;
		for (const o of doc.objects) if (o.parent === p && !out.has(o.id)) {
			out.add(o.id);
			stack.push(o.id);
		}
	}
	return out;
}

export function removeObjects(doc: EditorDoc, ids: ReadonlySet<string>): EditorDoc {
	return {
		...doc,
		objects: doc.objects
			.filter((o) => !ids.has(o.id))
			.map((o) => (ids.has(o.parent ?? '') || ids.has(o.armature ?? '') ? { ...o, parent: ids.has(o.parent ?? '') ? null : o.parent, armature: ids.has(o.armature ?? '') ? undefined : o.armature } : o)),
		tracks: doc.tracks.filter((t) => !ids.has(t.object))
	};
}

/** Histórico por instantâneos; limita a quantidade e a memória ocupada por texturas pintadas. */
export class DocHistory<T extends { doc: EditorDoc }> {
	private past: { label: string; state: T }[] = [];
	private future: { label: string; state: T }[] = [];

	constructor(private readonly maxEntries = 80, private readonly maxImageBytes = 192 * 1024 * 1024) {}

	get canUndo(): boolean {
		return this.past.length > 0;
	}
	get canRedo(): boolean {
		return this.future.length > 0;
	}

	push(label: string, before: T): void {
		this.past.push({ label, state: before });
		this.future = [];
		const seen = new Set<unknown>();
		let bytes = 0;
		let keep = this.past.length;
		while (keep > 0) {
			for (const im of this.past[keep - 1]!.state.doc.images) if (!seen.has(im.data)) {
				seen.add(im.data);
				bytes += im.data.byteLength;
			}
			if (bytes > this.maxImageBytes && keep < this.past.length) break;
			keep--;
		}
		this.past.splice(0, Math.max(keep, this.past.length - this.maxEntries));
	}

	undo(now: T): { label: string; state: T } | null {
		const e = this.past.pop();
		if (!e) return null;
		this.future.push({ label: e.label, state: now });
		return e;
	}

	redo(now: T): { label: string; state: T } | null {
		const e = this.future.pop();
		if (!e) return null;
		this.past.push({ label: e.label, state: now });
		return e;
	}

	clear(): void {
		this.past = [];
		this.future = [];
	}
}
