import { edgeKey, edgeVerts, type EdgeKey, type PolyMesh } from './poly-mesh';

export type SelectMode = 'vert' | 'edge' | 'face';

export interface Selection {
	verts: Set<number>;
	edges: Set<EdgeKey>;
	faces: Set<number>;
}

export const emptySelection = (): Selection => ({ verts: new Set(), edges: new Set(), faces: new Set() });
export const cloneSelection = (s: Selection): Selection => ({
	verts: new Set(s.verts),
	edges: new Set(s.edges),
	faces: new Set(s.faces)
});

export const faceEdges = (v: number[]): EdgeKey[] => v.map((a, i) => edgeKey(a, v[(i + 1) % v.length]!));

export function selectVerts(m: PolyMesh, verts: Iterable<number>): Selection {
	const s = emptySelection();
	for (const v of verts) s.verts.add(v);
	for (const [key, e] of m.topology().edges) if (s.verts.has(e.a) && s.verts.has(e.b)) s.edges.add(key);
	m.faces.forEach((f, i) => {
		if (f.v.every((v) => s.verts.has(v))) s.faces.add(i);
	});
	return s;
}

export function selectEdges(m: PolyMesh, edges: Iterable<EdgeKey>): Selection {
	const s = emptySelection();
	const all = m.topology().edges;
	for (const key of edges) {
		if (!all.has(key)) continue;
		s.edges.add(key);
		for (const v of edgeVerts(key)) s.verts.add(v);
	}
	m.faces.forEach((f, i) => {
		if (faceEdges(f.v).every((k) => s.edges.has(k))) s.faces.add(i);
	});
	return s;
}

export function selectFaces(m: PolyMesh, faces: Iterable<number>): Selection {
	const s = emptySelection();
	for (const i of faces) {
		const f = m.faces[i];
		if (!f) continue;
		s.faces.add(i);
		for (const v of f.v) s.verts.add(v);
		for (const k of faceEdges(f.v)) s.edges.add(k);
	}
	return s;
}

export function selectAll(m: PolyMesh): Selection {
	return selectVerts(m, Array.from({ length: m.vertCount }, (_, i) => i));
}

export function convertSelection(m: PolyMesh, s: Selection, mode: SelectMode): Selection {
	return mode === 'vert' ? selectVerts(m, s.verts) : mode === 'edge' ? selectEdges(m, s.edges) : selectFaces(m, s.faces);
}

export function invertSelection(m: PolyMesh, s: Selection, mode: SelectMode): Selection {
	if (mode === 'vert') return selectVerts(m, Array.from({ length: m.vertCount }, (_, i) => i).filter((v) => !s.verts.has(v)));
	if (mode === 'edge') return selectEdges(m, [...m.topology().edges.keys()].filter((k) => !s.edges.has(k)));
	return selectFaces(m, m.faces.map((_, i) => i).filter((i) => !s.faces.has(i)));
}

export function growSelection(m: PolyMesh, s: Selection): Selection {
	const out = new Set(s.verts);
	for (const e of m.topology().edges.values()) {
		if (s.verts.has(e.a)) out.add(e.b);
		if (s.verts.has(e.b)) out.add(e.a);
	}
	return selectVerts(m, out);
}

export function shrinkSelection(m: PolyMesh, s: Selection): Selection {
	const out = new Set(s.verts);
	for (const e of m.topology().edges.values()) {
		if (!s.verts.has(e.a)) out.delete(e.b);
		if (!s.verts.has(e.b)) out.delete(e.a);
	}
	return selectVerts(m, out);
}

/** Tudo que está ligado à seleção; com stopAtSeams, respeita as costuras de UV. */
export function linkedSelection(m: PolyMesh, seeds: Iterable<number>): Selection {
	const topo = m.topology();
	const out = new Set<number>();
	const stack = [...seeds];
	while (stack.length) {
		const v = stack.pop()!;
		if (out.has(v)) continue;
		out.add(v);
		for (const key of topo.vertEdges[v] ?? []) {
			const [a, b] = edgeVerts(key);
			stack.push(a === v ? b : a);
		}
	}
	return selectVerts(m, out);
}

/** Anel: arestas opostas atravessando quads. */
export function edgeRing(m: PolyMesh, start: EdgeKey): { edges: EdgeKey[]; faces: number[]; closed: boolean } {
	const topo = m.topology();
	const first = topo.edges.get(start);
	if (!first) return { edges: [], faces: [], closed: false };
	const walk = (face: number | undefined): { edges: EdgeKey[]; faces: number[]; closed: boolean } => {
		const edges: EdgeKey[] = [];
		const faces: number[] = [];
		const seen = new Set<number>();
		let key = start;
		let fi = face;
		while (fi !== undefined && !seen.has(fi) && m.faces[fi]!.v.length === 4) {
			seen.add(fi);
			const fe = faceEdges(m.faces[fi]!.v);
			key = fe[(fe.indexOf(key) + 2) % 4]!;
			faces.push(fi);
			if (key === start) return { edges, faces, closed: true };
			edges.push(key);
			const e = topo.edges.get(key)!;
			fi = e.faces.length === 2 ? e.faces.find((x) => x !== fi) : undefined;
		}
		return { edges, faces, closed: false };
	};
	const a = walk(first.faces[0]);
	if (a.closed) return { edges: [start, ...a.edges], faces: a.faces, closed: true };
	const b = walk(first.faces[1]);
	return { edges: [...b.edges.reverse(), start, ...a.edges], faces: [...b.faces.reverse(), ...a.faces], closed: false };
}

/** Laço: segue a aresta em linha reta por vértices de quatro arestas (ou pela borda). */
export function edgeLoop(m: PolyMesh, start: EdgeKey): EdgeKey[] {
	const topo = m.topology();
	const first = topo.edges.get(start);
	if (!first) return [];
	const border = first.faces.length < 2;
	const out = new Set([start]);
	for (const from of [first.a, first.b]) {
		let key = start;
		let v = from;
		for (;;) {
			const around = topo.vertEdges[v]!;
			const faces = new Set(topo.edges.get(key)!.faces);
			const next: EdgeKey[] = border
				? around.filter((k) => k !== key && topo.edges.get(k)!.faces.length < 2)
				: around.length === 4
					? around.filter((k) => k !== key && !topo.edges.get(k)!.faces.some((f) => faces.has(f)))
					: [];
			if (next.length !== 1 || out.has(next[0]!)) break;
			key = next[0]!;
			out.add(key);
			const [a, b] = edgeVerts(key);
			v = a === v ? b : a;
		}
	}
	return [...out];
}
