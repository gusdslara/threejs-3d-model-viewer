/** Arquivo .studio3d: JSON com malhas, nós, modificadores, imagens e animação. */
import { PolyMesh } from '../mesh/poly-mesh';
import { emptyDoc, type EditorDoc, type EdObject, type ImageDoc } from './document';

export const PROJECT_EXT = 'studio3d';

interface PackedMesh {
	pos: number[];
	/** Quantidade de cantos por face, depois os índices em sequência. */
	sizes: number[];
	v: number[];
	uv: number[];
	mat: number[];
	smooth: number[];
	wires: [number, number][];
	color: number[] | null;
	groups: Record<string, number[]>;
	seams: number[];
	autoSmooth?: number;
}

const round = (x: number): number => Math.round(x * 1e6) / 1e6;

export function packMesh(m: PolyMesh): PackedMesh {
	return {
		pos: m.pos.map(round),
		sizes: m.faces.map((f) => f.v.length),
		v: m.faces.flatMap((f) => f.v),
		uv: m.faces.flatMap((f) => f.uv.map(round)),
		mat: m.faces.map((f) => f.mat),
		smooth: m.faces.map((f) => (f.smooth ? 1 : 0)),
		wires: m.wires,
		color: m.color?.map(round) ?? null,
		groups: Object.fromEntries(Object.entries(m.groups).map(([k, w]) => [k, w.map(round)])),
		seams: [...m.seams],
		autoSmooth: m.autoSmooth
	};
}

export function unpackMesh(p: PackedMesh): PolyMesh {
	const m = new PolyMesh();
	m.pos = p.pos;
	let at = 0;
	m.faces = p.sizes.map((n, i) => {
		const face = { v: p.v.slice(at, at + n), uv: p.uv.slice(at * 2, (at + n) * 2), mat: p.mat[i] ?? 0, smooth: Boolean(p.smooth[i]) };
		at += n;
		return face;
	});
	if (m.faces.some((f) => f.v.some((v) => !(v >= 0 && v < m.vertCount)))) throw new Error('Projeto corrompido: face aponta para vértice inexistente.');
	m.wires = p.wires;
	m.color = p.color;
	m.groups = p.groups;
	m.seams = new Set(p.seams);
	m.autoSmooth = p.autoSmooth ?? 180;
	return m;
}

function toBase64(bytes: Uint8Array): string {
	let s = '';
	for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(s);
}

const fromBase64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));

async function pump(data: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(stream)).arrayBuffer());
}

export async function saveDoc(doc: EditorDoc): Promise<Uint8Array<ArrayBuffer>> {
	const json = JSON.stringify({
		format: 'studio3d',
		version: 1,
		...doc,
		objects: doc.objects.map((o) => ({ ...o, mesh: o.mesh ? packMesh(o.mesh) : undefined })),
		images: doc.images.map((i) => ({ ...i, data: toBase64(new Uint8Array(i.data.buffer, i.data.byteOffset, i.data.byteLength)) }))
	});
	return pump(new TextEncoder().encode(json), new CompressionStream('gzip'));
}

export async function loadDoc(buffer: ArrayBuffer): Promise<EditorDoc> {
	const text = new TextDecoder().decode(await pump(new Uint8Array(buffer), new DecompressionStream('gzip')));
	const raw = JSON.parse(text) as EditorDoc & { format?: string; version?: number };
	if (raw.format !== 'studio3d') throw new Error('Este arquivo não é um projeto do 3D Studio.');
	if ((raw.version ?? 0) > 1) throw new Error('Projeto criado em uma versão mais nova do 3D Studio.');
	const { objects, materials, images, tracks, world, fps, start, end } = { ...emptyDoc(), ...raw };
	return {
		materials, tracks, world, fps, start, end,
		objects: objects.map((o): EdObject => ({ ...o, mesh: o.mesh ? unpackMesh(o.mesh as unknown as PackedMesh) : undefined })),
		images: images.map((i): ImageDoc => ({ ...i, data: new Uint8ClampedArray(fromBase64(i.data as unknown as string).buffer) }))
	};
}
