/**
 * Operações de edição de malha. Todas alteram a malha recebida (já clonada por quem chama)
 * e devolvem a nova seleção.
 */
import {
	add, cross, dot, edgeKey, edgeVerts, len, lerp3, mul, norm, sub, PolyMesh, triangulateFace,
	type EdgeKey, type Face, type Vec3
} from './poly-mesh';
import {
	edgeRing, emptySelection, faceEdges, linkedSelection, selectAll, selectEdges, selectFaces, selectVerts, type Selection
} from './selection';

const uvAt = (f: Face, i: number): [number, number] => [f.uv[i * 2]!, f.uv[i * 2 + 1]!];

function remapSelection(m: PolyMesh, map: Int32Array, verts: Iterable<number>): Selection {
	return selectVerts(m, [...verts].map((v) => map[v] ?? -1).filter((v) => v >= 0));
}

/** Limpa a malha preservando faces escolhidas na seleção. */
function finishFaces(m: PolyMesh, faces: Iterable<number>): Selection {
	const chosen = new Set([...faces].map((i) => m.faces[i]));
	m.compact();
	return selectFaces(m, m.faces.flatMap((f, i) => (chosen.has(f) ? [i] : [])));
}

// ------------------------------------------------------------------ Extrusão

/** Extrude: região de faces, senão arestas, senão vértices. Os vértices novos ficam no mesmo lugar. */
export function extrudeRegion(m: PolyMesh, sel: Selection): Selection {
	const topo = m.topology();
	if (sel.faces.size) {
		const border: { a: number; b: number; face: Face; i: number }[] = [];
		const dup = new Map<number, number>();
		let hasNeighbor = false;
		for (const fi of sel.faces) {
			const f = m.faces[fi]!;
			f.v.forEach((a, i) => {
				const b = f.v[(i + 1) % f.v.length]!;
				const around = topo.edges.get(edgeKey(a, b))!.faces;
				if (around.some((x) => !sel.faces.has(x))) hasNeighbor = true;
				if (around.filter((x) => sel.faces.has(x)).length === 1) border.push({ a, b, face: f, i });
			});
		}
		// Região solta (um plano): fecha o fundo com uma cópia invertida
		if (!hasNeighbor && border.length) {
			for (const fi of sel.faces) {
				const f = m.faces[fi]!;
				const uv: number[] = [];
				for (let i = f.v.length - 1; i >= 0; i--) uv.push(...uvAt(f, i));
				m.addFace(f.v.slice().reverse(), { uv, mat: f.mat, smooth: f.smooth });
			}
		}
		const need = new Set<number>();
		for (const e of border) need.add(e.a).add(e.b);
		for (const v of sel.verts) if ((topo.vertFaces[v] ?? []).some((x) => !sel.faces.has(x))) need.add(v);
		if (!hasNeighbor) for (const v of sel.verts) need.add(v);
		for (const v of need) dup.set(v, m.dupVert(v));
		const to = (v: number): number => dup.get(v) ?? v;
		const oldUv = border.map((e) => [uvAt(e.face, e.i), uvAt(e.face, (e.i + 1) % e.face.v.length)] as const);
		for (const fi of sel.faces) m.faces[fi]!.v = m.faces[fi]!.v.map(to);
		border.forEach((e, k) => {
			const [ua, ub] = oldUv[k]!;
			m.addFace([e.a, e.b, to(e.b), to(e.a)], { uv: [...ua, ...ub, ...ub, ...ua], mat: e.face.mat, smooth: e.face.smooth });
		});
		m.touch();
		return finishFaces(m, sel.faces);
	}
	const dup = new Map<number, number>();
	for (const v of sel.verts) dup.set(v, m.dupVert(v));
	const fresh: EdgeKey[] = [];
	const covered = new Set<number>();
	for (const key of sel.edges) {
		const e = topo.edges.get(key);
		if (!e) continue;
		const face = e.faces.length ? m.faces[e.faces[0]!]! : null;
		// Sentido contrário ao da face vizinha, para as normais combinarem
		const i = face ? face.v.indexOf(e.a) : -1;
		const [a, b] = face && face.v[(i + 1) % face.v.length] === e.b ? [e.b, e.a] : [e.a, e.b];
		m.addFace([a, b, dup.get(b)!, dup.get(a)!], { mat: face?.mat, smooth: face?.smooth });
		fresh.push(edgeKey(dup.get(a)!, dup.get(b)!));
		covered.add(a).add(b);
	}
	for (const [v, d] of dup) if (!covered.has(v)) m.wires.push([v, d]);
	m.touch();
	return fresh.length ? selectEdges(m, fresh) : selectVerts(m, dup.values());
}

export function extrudeIndividual(m: PolyMesh, sel: Selection, p: { offset: number }): Selection {
	const topo = m.topology();
	const loose = new Set([...sel.faces].filter((fi) => faceEdges(m.faces[fi]!.v).every((k) => topo.edges.get(k)!.faces.length === 1)));
	for (const fi of sel.faces) {
		const f = m.faces[fi]!;
		const old = f.v;
		const move = mul(m.faceNormal(f), p.offset);
		const top = old.map((v) => m.addVert(add(m.getVert(v), move), [[v, 1]]));
		if (loose.has(fi)) m.addFace(old.slice().reverse(), { mat: f.mat, smooth: f.smooth });
		old.forEach((a, i) => {
			const j = (i + 1) % old.length;
			m.addFace([a, old[j]!, top[j]!, top[i]!], {
				uv: [...uvAt(f, i), ...uvAt(f, j), ...uvAt(f, j), ...uvAt(f, i)],
				mat: f.mat,
				smooth: f.smooth
			});
		});
		f.v = top;
	}
	m.touch();
	return finishFaces(m, sel.faces);
}

export function insetFaces(m: PolyMesh, sel: Selection, p: { thickness: number; depth: number; individual: boolean }): Selection {
	if (!sel.faces.size) return sel;
	const jobs = p.individual ? [...sel.faces].map((f) => [f]) : [[...sel.faces]];
	const done: number[] = [];
	for (const faces of jobs) {
		const set = new Set(faces);
		const topo = m.topology();
		const inward = new Map<number, Vec3[]>();
		const normals = new Map<number, Vec3>();
		const border: { a: number; b: number; f: Face; i: number }[] = [];
		for (const fi of faces) {
			const f = m.faces[fi]!;
			const n = m.faceNormal(f);
			f.v.forEach((a, i) => {
				const b = f.v[(i + 1) % f.v.length]!;
				normals.set(a, add(normals.get(a) ?? [0, 0, 0], n));
				if (topo.edges.get(edgeKey(a, b))!.faces.some((x) => x !== fi && set.has(x))) return;
				const dir = norm(cross(n, sub(m.getVert(b), m.getVert(a))));
				for (const v of [a, b]) inward.set(v, [...(inward.get(v) ?? []), dir]);
				border.push({ a, b, f, i });
			});
		}
		const dup = new Map<number, number>();
		for (const [v, n] of normals) {
			const dirs = inward.get(v) ?? [];
			const lift = mul(norm(n), p.depth);
			let shift: Vec3 = [0, 0, 0];
			if (dirs.length === 1) shift = mul(dirs[0]!, p.thickness);
			else if (dirs.length > 1) shift = mul(add(dirs[0]!, dirs[1]!), p.thickness / Math.max(1 + dot(dirs[0]!, dirs[1]!), 0.15));
			if (dirs.length) dup.set(v, m.addVert(add(add(m.getVert(v), shift), lift), [[v, 1]]));
			else if (p.depth) m.setVert(v, add(m.getVert(v), lift));
		}
		const uvs = border.map((e) => {
			// UV do anel: anda da borda em direção ao centro na mesma proporção da espessura
			const c: [number, number] = [0, 0];
			e.f.v.forEach((_, k) => ((c[0] += uvAt(e.f, k)[0] / e.f.v.length), (c[1] += uvAt(e.f, k)[1] / e.f.v.length)));
			const mid = m.faceCenter(e.f);
			const inner = (v: number, k: number): [number, number] => {
				const [u, w] = uvAt(e.f, k);
				const t = Math.min(1, len(sub(m.getVert(dup.get(v)!), m.getVert(v))) / (len(sub(mid, m.getVert(v))) || 1));
				return [u + (c[0] - u) * t, w + (c[1] - w) * t];
			};
			const j = (e.i + 1) % e.f.v.length;
			return { a: uvAt(e.f, e.i), b: uvAt(e.f, j), ia: inner(e.a, e.i), ib: inner(e.b, j), j };
		});
		border.forEach((e, k) => {
			const u = uvs[k]!;
			m.addFace([e.a, e.b, dup.get(e.b)!, dup.get(e.a)!], { uv: [...u.a, ...u.b, ...u.ib, ...u.ia], mat: e.f.mat, smooth: e.f.smooth });
		});
		border.forEach((e, k) => {
			const u = uvs[k]!;
			e.f.uv.splice(e.i * 2, 2, ...u.ia);
			e.f.uv.splice(u.j * 2, 2, ...u.ib);
		});
		for (const fi of faces) m.faces[fi]!.v = m.faces[fi]!.v.map((v) => dup.get(v) ?? v);
		m.touch();
		done.push(...faces);
	}
	return finishFaces(m, done);
}

// ------------------------------------------------------------------ Bevel

/** Cantos ao redor de um vértice, em ordem; null se a vizinhança não for uma superfície simples. */
function vertFan(m: PolyMesh, v: number, faces: number[]): { face: number; prev: number; next: number }[] | null {
	const byNext = new Map<number, { face: number; prev: number; next: number }>();
	const prevs = new Set<number>();
	for (const fi of faces) {
		const ring = m.faces[fi]!.v;
		const i = ring.indexOf(v);
		const corner = { face: fi, prev: ring[(i + ring.length - 1) % ring.length]!, next: ring[(i + 1) % ring.length]! };
		if (byNext.has(corner.next)) return null;
		byNext.set(corner.next, corner);
		prevs.add(corner.prev);
	}
	const start = [...byNext.values()].find((c) => !prevs.has(c.next)) ?? [...byNext.values()][0];
	const out: { face: number; prev: number; next: number }[] = [];
	let cur = start;
	while (cur && out.length < faces.length) {
		out.push(cur);
		cur = byNext.get(cur.prev);
		if (cur === start) break;
	}
	return out.length === faces.length ? out : null;
}

/** UV de um ponto qualquer, prolongando o mapeamento plano de uma face. */
function uvOn(m: PolyMesh, f: Face, p: Vec3): [number, number] {
	const o = m.getVert(f.v[0]!);
	let best = { area: 0, i: 1 };
	for (let i = 1; i + 1 < f.v.length; i++) {
		const area = len(cross(sub(m.getVert(f.v[i]!), o), sub(m.getVert(f.v[i + 1]!), o)));
		if (area > best.area) best = { area, i };
	}
	if (best.area < 1e-14) return uvAt(f, 0) as [number, number];
	const a = sub(m.getVert(f.v[best.i]!), o);
	const b = sub(m.getVert(f.v[best.i + 1]!), o);
	const n = cross(a, b);
	const d = sub(p, o);
	const s = dot(cross(d, b), n) / dot(n, n);
	const t = dot(cross(a, d), n) / dot(n, n);
	const [u0, ua, ub] = [uvAt(f, 0), uvAt(f, best.i), uvAt(f, best.i + 1)];
	return [0, 1].map((k) => u0[k]! + (ua[k]! - u0[k]!) * s + (ub[k]! - u0[k]!) * t) as [number, number];
}

export function bevelEdges(m: PolyMesh, sel: Selection, p: { width: number; segments: number; vertices?: boolean }): Selection {
	const topo = m.topology();
	const bevel = new Set<EdgeKey>();
	if (!p.vertices) for (const k of sel.edges) if (topo.edges.get(k)?.faces.length === 2) bevel.add(k);
	const touched = new Set<number>();
	if (p.vertices) for (const v of sel.verts) touched.add(v);
	else for (const k of bevel) for (const v of edgeVerts(k)) touched.add(v);
	const segments = Math.max(1, Math.round(p.segments));
	const fans = new Map<number, { face: number; prev: number; next: number }[]>();
	for (const v of touched) {
		const fan = vertFan(m, v, topo.vertFaces[v]!);
		if (fan) fans.set(v, fan);
		else {
			touched.delete(v);
			for (const k of topo.vertEdges[v]!) bevel.delete(k);
		}
	}
	if (!fans.size || (!p.vertices && !bevel.size)) return sel;

	// A largura não pode passar da metade da aresta mais curta que ela consome
	let width = p.width;
	for (const v of touched)
		for (const k of topo.vertEdges[v]!) {
			const [a, b] = edgeVerts(k);
			const both = touched.has(a) && touched.has(b);
			width = Math.min(width, len(sub(m.getVert(a), m.getVert(b))) * (both ? 0.49 : 0.98));
		}

	const slid = new Map<string, number>();
	const slide = (v: number, to: number): number => {
		const id = v + '>' + to;
		let made = slid.get(id);
		if (made === undefined) {
			const p0 = m.getVert(v);
			const d = sub(m.getVert(to), p0);
			const l = len(d) || 1;
			// Distância perpendicular às arestas chanfradas vizinhas
			let s = 1;
			for (const k of topo.vertEdges[v]!) {
				if (!bevel.has(k)) continue;
				const [a, b] = edgeVerts(k);
				const o = norm(sub(m.getVert(a === v ? b : a), p0));
				s = Math.min(s, Math.max(0.35, len(cross(o, mul(d, 1 / l)))));
			}
			const t = Math.min(width / s / l, touched.has(to) ? 0.499 : 0.999);
			slid.set(id, (made = m.addVert(add(p0, mul(d, t)), [[v, 1 - t], [to, t]])));
		}
		return made;
	};
	const original = m.faces.slice();
	const corners = new Map<string, number[]>();
	const corner = (fi: number, v: number): number[] => {
		const id = fi + ':' + v;
		let pts = corners.get(id);
		if (pts) return pts;
		const c = fans.get(v)!.find((x) => x.face === fi)!;
		const kPrev = bevel.has(edgeKey(v, c.prev));
		const kNext = bevel.has(edgeKey(v, c.next));
		if (kPrev && kNext) {
			const p0 = m.getVert(v);
			const a = norm(sub(m.getVert(c.prev), p0));
			const b = norm(sub(m.getVert(c.next), p0));
			const s = Math.max(len(cross(a, b)), 0.2);
			pts = [m.addVert(add(p0, mul(add(a, b), width / s)), [[v, 1]])];
		} else if (kPrev) pts = [slide(v, c.next)];
		else if (kNext) pts = [slide(v, c.prev)];
		else {
			const slides = (to: number): boolean =>
				Boolean(p.vertices) || topo.edges.get(edgeKey(v, to))!.faces.some((x) => {
					const o = fans.get(v)!.find((y) => y.face === x)!;
					return bevel.has(edgeKey(v, o.prev)) || bevel.has(edgeKey(v, o.next));
				});
			pts = [];
			if (slides(c.prev)) pts.push(slide(v, c.prev));
			if (!slides(c.prev) || !slides(c.next)) pts.push(v);
			if (slides(c.next)) pts.push(slide(v, c.next));
		}
		corners.set(id, pts);
		return pts;
	};
	/** Pontos do arco entre dois pontos, curvado em direção ao vértice original. */
	const arcs = new Map<string, number[]>();
	const arc = (v: number, a: number, b: number): number[] => {
		if (a === b) return [a];
		const id = v + ':' + Math.min(a, b) + ':' + Math.max(a, b);
		let pts = arcs.get(id);
		if (!pts) {
			const lo = Math.min(a, b);
			const hi = Math.max(a, b);
			pts = [lo];
			for (let s = 1; s < segments; s++) {
				const t = s / segments;
				const q = lerp3(lerp3(m.getVert(lo), m.getVert(v), t), lerp3(m.getVert(v), m.getVert(hi), t), t);
				pts.push(m.addVert(q, [[v, 1]]));
			}
			pts.push(hi);
			arcs.set(id, pts);
		}
		return pts[0] === a ? pts : pts.slice().reverse();
	};
	const made: number[] = [];
	const affected = new Set<number>();
	for (const v of fans.keys()) for (const fi of topo.vertFaces[v]!) affected.add(fi);
	const plan = [...affected].map((fi) => {
		const f = original[fi]!;
		const v: number[] = [];
		const uv: number[] = [];
		f.v.forEach((x, i) => {
			const pts = fans.has(x) ? corner(fi, x) : [x];
			for (const q of pts) {
				v.push(q);
				uv.push(...(q === x ? uvAt(f, i) : uvOn(m, f, m.getVert(q))));
			}
		});
		return { f, v, uv };
	});
	for (const k of bevel) {
		const e = topo.edges.get(k)!;
		const [f1, f2] = e.faces as [number, number];
		const r = original[f1]!.v;
		const [a, b] = r[(r.indexOf(e.a) + 1) % r.length] === e.b ? [e.a, e.b] : [e.b, e.a];
		// Em f1 a aresta vai de a para b; em f2, de b para a
		const pa = arc(a, corner(f1, a)[0]!, corner(f2, a)[0]!);
		const pb = arc(b, corner(f1, b)[0]!, corner(f2, b)[0]!);
		const n = Math.max(pa.length, pb.length) - 1;
		const at = (list: number[], i: number): number => list[Math.min(i, list.length - 1)]!;
		for (let i = 0; i < n; i++) {
			const strip = [at(pb, i), at(pa, i), at(pa, i + 1), at(pb, i + 1)];
			made.push(m.addFace(strip, { mat: original[f1]!.mat, smooth: segments > 1, uv: strip.flatMap((q) => uvOn(m, original[f1]!, m.getVert(q))) }));
		}
	}
	for (const [v, fan] of fans) {
		const ring: number[] = [];
		fan.forEach((c, i) => {
			const pts = corner(c.face, v).slice().reverse();
			const nextCorner = fan[(i + 1) % fan.length]!;
			// O leque anda de next para prev; entre dois cantos separados por chanfro entra o arco
			for (const q of pts) if (ring[ring.length - 1] !== q) ring.push(q);
			if (bevel.has(edgeKey(v, c.prev)) && nextCorner.next === c.prev) {
				const to = corner(nextCorner.face, v);
				for (const q of arc(v, pts[pts.length - 1]!, to[to.length - 1]!).slice(1)) if (ring[ring.length - 1] !== q) ring.push(q);
			}
		});
		while (ring.length > 1 && ring[0] === ring[ring.length - 1]) ring.pop();
		if (new Set(ring).size < 3 || ring.length !== new Set(ring).size) continue;
		const face = m.addFace(ring.slice().reverse(), { mat: original[fan[0]!.face]!.mat, smooth: segments > 1 });
		// O canto olha para o mesmo lado das faces originais
		let ref: Vec3 = [0, 0, 0];
		for (const c of fan) ref = add(ref, faceNormalOf(m, original[c.face]!.v));
		if (dot(m.faceNormal(m.faces[face]!), ref) < 0) m.faces[face]!.v.reverse();
		m.faces[face]!.uv = m.faces[face]!.v.flatMap((q) => uvOn(m, original[fan[0]!.face]!, m.getVert(q)));
		made.push(face);
	}
	for (const { f, v, uv } of plan) {
		f.v = v;
		f.uv = uv;
	}
	m.touch();
	return finishFaces(m, made);
}

const faceNormalOf = (m: PolyMesh, v: number[]): Vec3 => m.faceNormal({ v, uv: [], mat: 0, smooth: false });

// ------------------------------------------------------------------ Cortes

/** Insere um vértice em uma aresta, em todas as faces que a usam. */
export function splitEdge(m: PolyMesh, key: EdgeKey, t: number, faces: Iterable<number>): number {
	const [a, b] = edgeVerts(key);
	const mid = m.addVert(lerp3(m.getVert(a), m.getVert(b), t), [[a, 1 - t], [b, t]]);
	for (const fi of faces) {
		const f = m.faces[fi]!;
		for (let i = 0; i < f.v.length; i++) {
			const j = (i + 1) % f.v.length;
			if (edgeKey(f.v[i]!, f.v[j]!) !== key) continue;
			const s = f.v[i] === a ? t : 1 - t;
			const [u0, w0] = uvAt(f, i);
			const [u1, w1] = uvAt(f, j);
			f.v.splice(i + 1, 0, mid);
			f.uv.splice((i + 1) * 2, 0, u0 + (u1 - u0) * s, w0 + (w1 - w0) * s);
			break;
		}
	}
	if (m.seams.delete(key)) m.seams.add(edgeKey(a, mid)).add(edgeKey(mid, b));
	const w = m.wires.findIndex(([x, y]) => edgeKey(x, y) === key);
	if (w >= 0) m.wires.splice(w, 1, [a, mid], [mid, b]);
	return mid;
}

/** Corta uma face em duas ligando dois cantos. */
export function splitFace(m: PolyMesh, fi: number, a: number, b: number): number | null {
	const f = m.faces[fi]!;
	let i = f.v.indexOf(a);
	let j = f.v.indexOf(b);
	if (i < 0 || j < 0 || i === j) return null;
	if (i > j) [i, j] = [j, i];
	if (j - i < 2 || (i === 0 && j === f.v.length - 1)) return null;
	const v = f.v.slice(i, j + 1);
	const uv = f.uv.slice(i * 2, (j + 1) * 2);
	f.v.splice(i + 1, j - i - 1);
	f.uv.splice((i + 1) * 2, (j - i - 1) * 2);
	return m.addFace(v, { uv, mat: f.mat, smooth: f.smooth });
}

export function loopCut(m: PolyMesh, key: EdgeKey, p: { cuts: number; slide: number }): Selection {
	const ring = edgeRing(m, key);
	if (!ring.faces.length) return emptySelection();
	const topo = m.topology();
	const cuts = Math.max(1, Math.round(p.cuts));
	// Orienta todas as arestas do anel para o mesmo lado, para o deslize ser coerente
	const side = new Map<number, 0 | 1>();
	const [s0, s1] = edgeVerts(ring.edges[0]!);
	side.set(s0, 0).set(s1, 1);
	ring.faces.forEach((fi) => {
		const v = m.faces[fi]!.v;
		for (let r = 0; r < 2; r++)
			v.forEach((a, i) => {
				const b = v[(i + 1) % 4]!;
				if (ring.edges.includes(edgeKey(a, b))) return;
				if (side.has(a) && !side.has(b)) side.set(b, side.get(a)!);
				if (side.has(b) && !side.has(a)) side.set(a, side.get(b)!);
			});
	});
	const mids = new Map<EdgeKey, number[]>();
	for (const k of ring.edges) {
		let [a, b] = edgeVerts(k);
		if (side.get(a) === 1) [a, b] = [b, a];
		const list: number[] = [];
		let from = a;
		for (let c = 1; c <= cuts; c++) {
			const target = Math.min(0.999, Math.max(0.001, c / (cuts + 1) + (p.slide * 0.5) / cuts));
			const prev = c === 1 ? 0 : Math.min(0.999, Math.max(0.001, (c - 1) / (cuts + 1) + (p.slide * 0.5) / cuts));
			const local = (target - prev) / (1 - prev);
			const kk = edgeKey(from, b);
			const mid = splitEdge(m, kk, edgeVerts(kk)[0] === from ? local : 1 - local, topo.edges.get(k)!.faces);
			list.push(mid);
			from = mid;
		}
		mids.set(k, list);
	}
	const fresh: EdgeKey[] = [];
	ring.faces.forEach((fi, i) => {
		const a = mids.get(ring.edges[i]!)!;
		const b = mids.get(ring.edges[(i + 1) % ring.edges.length]!)!;
		// Depois de cada corte, o próximo par pode ter ficado em qualquer das duas metades
		const parts = [fi];
		for (let c = 0; c < cuts; c++) {
			const host = parts.find((x) => m.faces[x]!.v.includes(a[c]!) && m.faces[x]!.v.includes(b[c]!));
			if (host === undefined) continue;
			const cut = splitFace(m, host, a[c]!, b[c]!);
			if (cut !== null) parts.push(cut);
			fresh.push(edgeKey(a[c]!, b[c]!));
		}
	});
	m.touch();
	return selectEdges(m, fresh);
}

export function subdivide(m: PolyMesh, sel: Selection, p: { cuts: number; smooth: number }): Selection {
	let faces = new Set(sel.faces);
	let edges = new Set(sel.edges);
	for (let step = 0; step < Math.max(1, Math.round(p.cuts)); step++) {
		const topo = m.topology();
		const normals = p.smooth ? m.vertNormals() : null;
		const mids = new Map<EdgeKey, number>();
		const nextEdges = new Set<EdgeKey>();
		for (const k of edges) {
			const e = topo.edges.get(k);
			if (!e) continue;
			const mid = splitEdge(m, k, 0.5, e.faces);
			if (normals) {
				// Abaula pela diferença das normais das pontas
				const n = (v: number): Vec3 => [normals[v * 3]!, normals[v * 3 + 1]!, normals[v * 3 + 2]!];
				const d = sub(m.getVert(e.b), m.getVert(e.a));
				const push = (dot(n(e.b), d) - dot(n(e.a), d)) / 8;
				m.setVert(mid, add(m.getVert(mid), mul(norm(add(n(e.a), n(e.b))), push * p.smooth)));
			}
			mids.set(k, mid);
			nextEdges.add(edgeKey(e.a, mid)).add(edgeKey(mid, e.b));
		}
		const midSet = new Set(mids.values());
		const next = new Set<number>();
		for (const fi of faces) {
			const f = m.faces[fi]!;
			const n = f.v.length;
			const at = (i: number): [number, number, number] => [f.v[(i + n) % n]!, f.uv[((i + n) % n) * 2]!, f.uv[((i + n) % n) * 2 + 1]!];
			const slots = f.v.flatMap((v, i) => (midSet.has(v) ? [i] : []));
			if (slots.length * 2 !== n) {
				next.add(fi);
				continue;
			}
			const put = (list: [number, number, number][]): void => {
				next.add(m.addFace(list.map((x) => x[0]), { uv: list.flatMap((x) => [x[1], x[2]]), mat: f.mat, smooth: f.smooth }));
			};
			const old = { v: f.v, uv: f.uv };
			if (slots.length === 3) {
				const s = slots.map(at);
				slots.forEach((i, k) => put([at(i), at(i + 1), s[(k + 1) % 3]!]));
				f.v = s.map((x) => x[0]);
				f.uv = s.flatMap((x) => [x[1], x[2]]);
				next.add(fi);
			} else {
				let c: Vec3 = [0, 0, 0];
				let u = 0;
				let w = 0;
				for (const i of slots) {
					c = add(c, mul(m.getVert(at(i)[0]), 1 / slots.length));
					u += at(i)[1] / slots.length;
					w += at(i)[2] / slots.length;
				}
				const center: [number, number, number] = [m.addVert(c, slots.map((i) => [at(i)[0], 1 / slots.length])), u, w];
				const quads = slots.map((i) => [at(i), at(i + 1), at(i + 2), center]);
				quads.slice(1).forEach(put);
				f.v = quads[0]!.map((x) => x[0]);
				f.uv = quads[0]!.flatMap((x) => [x[1], x[2]]);
				next.add(fi);
			}
			void old;
		}
		m.touch();
		faces = next;
		edges = faces.size ? new Set([...faces].flatMap((fi) => faceEdges(m.faces[fi]!.v))) : nextEdges;
	}
	return faces.size ? finishFaces(m, faces) : selectEdges(m, edges);
}

/** Corta por um plano; opcionalmente apaga um lado e tampa o corte. */
export function bisect(
	m: PolyMesh,
	sel: Selection,
	p: { point: Vec3; normal: Vec3; clearInner: boolean; clearOuter: boolean; fill: boolean }
): Selection {
	const n = norm(p.normal);
	const eps = 1e-6;
	const dist = (v: number): number => dot(sub(m.getVert(v), p.point), n);
	const topo = m.topology();
	const scope = sel.faces.size ? sel.faces : new Set(m.faces.map((_, i) => i));
	const on = new Set<number>();
	const d = Array.from({ length: m.vertCount }, (_, v) => dist(v));
	d.forEach((x, v) => Math.abs(x) <= eps && on.add(v));
	for (const [key, e] of topo.edges) {
		if (!e.faces.some((f) => scope.has(f))) continue;
		const da = d[e.a]!;
		const db = d[e.b]!;
		if (Math.abs(da) <= eps || Math.abs(db) <= eps || da * db > 0) continue;
		on.add(splitEdge(m, key, da / (da - db), e.faces));
	}
	const fresh: EdgeKey[] = [];
	const sideOf = (v: number): number => (on.has(v) ? 0 : Math.sign(dist(v)));
	const queue = [...scope];
	while (queue.length) {
		const fi = queue.pop()!;
		const f = m.faces[fi]!;
		const hits = f.v.flatMap((v, i) => (on.has(v) ? [i] : []));
		for (let a = 0; a < hits.length; a++) {
			const i = hits[a]!;
			const j = hits[(a + 1) % hits.length]!;
			if (hits.length < 2 || i === j) break;
			const va = f.v[i]!;
			const vb = f.v[j]!;
			if ((i + 1) % f.v.length === j || (j + 1) % f.v.length === i) {
				fresh.push(edgeKey(va, vb));
				continue;
			}
			// Só corta se os dois trechos ficam em lados opostos
			const s1 = sideOf(f.v[(i + 1) % f.v.length]!);
			const s2 = sideOf(f.v[(j + 1) % f.v.length]!);
			if (s1 === s2) continue;
			const cut = splitFace(m, fi, va, vb);
			fresh.push(edgeKey(va, vb));
			if (cut !== null) queue.push(fi, cut);
			break;
		}
	}
	m.touch();
	if (p.clearInner || p.clearOuter) {
		m.faces = m.faces.filter((f) => {
			const s = f.v.reduce((sum, v) => sum + (on.has(v) ? 0 : dist(v)), 0);
			return !((s > 0 && p.clearOuter) || (s < 0 && p.clearInner));
		});
		m.touch();
	}
	const cap: number[] = [];
	if (p.fill && (p.clearInner || p.clearOuter)) {
		const open = new Set(fresh.filter((k) => m.topology().edges.get(k)?.faces.length === 1));
		for (const loop of chainEdges(open)) if (loop.closed) cap.push(capLoop(m, loop.verts));
	}
	m.touch();
	if (cap.length) return finishFaces(m, cap);
	const keep = new Set(fresh.flatMap(edgeVerts));
	const map = m.compact();
	return selectEdges(m, [...keep].length ? fresh.map((k) => { const [a, b] = edgeVerts(k); return edgeKey(map[a]!, map[b]!); }).filter((k) => k >= 0) : []);
}

/** Tampa um contorno, com a face virada para o lado certo em relação aos vizinhos. */
function capLoop(m: PolyMesh, verts: number[]): number {
	const topo = m.topology();
	const [a, b] = [verts[0]!, verts[1]!];
	const near = topo.edges.get(edgeKey(a, b))?.faces[0];
	let ring = verts;
	let like: Face | undefined;
	if (near !== undefined) {
		like = m.faces[near]!;
		const i = like.v.indexOf(a);
		if (like.v[(i + 1) % like.v.length] === b) ring = verts.slice().reverse();
	}
	return m.addFace(ring, { mat: like?.mat, smooth: false });
}

/** Encadeia arestas em linhas ou laços. */
export function chainEdges(edges: Iterable<EdgeKey>): { verts: number[]; closed: boolean }[] {
	const next = new Map<number, number[]>();
	for (const k of edges) {
		const [a, b] = edgeVerts(k);
		next.set(a, [...(next.get(a) ?? []), b]);
		next.set(b, [...(next.get(b) ?? []), a]);
	}
	const seen = new Set<number>();
	const out: { verts: number[]; closed: boolean }[] = [];
	const starts = [...next.keys()].sort((a, b) => (next.get(a)!.length === 1 ? 0 : 1) - (next.get(b)!.length === 1 ? 0 : 1));
	for (const s of starts) {
		if (seen.has(s)) continue;
		const verts = [s];
		seen.add(s);
		let cur = s;
		for (;;) {
			const n = next.get(cur)!.find((x) => !seen.has(x));
			if (n === undefined) break;
			verts.push(n);
			seen.add(n);
			cur = n;
		}
		out.push({ verts, closed: verts.length > 2 && next.get(cur)!.includes(s) });
	}
	return out;
}

// ------------------------------------------------------------------ Preencher e ligar

export function makeFace(m: PolyMesh, sel: Selection): Selection {
	const verts = [...sel.verts];
	if (verts.length === 2) {
		const key = edgeKey(verts[0]!, verts[1]!);
		if (!m.topology().edges.has(key)) m.wires.push([verts[0]!, verts[1]!]);
		m.touch();
		return selectEdges(m, [key]);
	}
	if (verts.length < 3) return sel;
	const chains = chainEdges(sel.edges);
	const made: number[] = [];
	if (chains.length === 1 && chains[0]!.verts.length === verts.length) made.push(capLoop(m, chains[0]!.verts));
	else {
		// Sem contorno pronto: ordena por ângulo em volta do centro
		const c = mul(verts.reduce<Vec3>((s, v) => add(s, m.getVert(v)), [0, 0, 0]), 1 / verts.length);
		let n: Vec3 = [0, 0, 0];
		const d = verts.map((v) => sub(m.getVert(v), c));
		for (let i = 0; i < d.length && len(n) < 1e-9; i++) for (let j = i + 1; j < d.length && len(n) < 1e-9; j++) n = cross(d[i]!, d[j]!);
		n = norm(n);
		const u = norm(d[0]!);
		const w = cross(n, u);
		const angle = new Map(verts.map((v, i) => [v, Math.atan2(dot(d[i]!, w), dot(d[i]!, u))]));
		made.push(capLoop(m, verts.sort((a, b) => angle.get(a)! - angle.get(b)!)));
	}
	const used = new Set(made.flatMap((i) => faceEdges(m.faces[i]!.v)));
	m.wires = m.wires.filter(([a, b]) => !used.has(edgeKey(a, b)));
	m.touch();
	return selectFaces(m, made);
}

export function fillHoles(m: PolyMesh, sel: Selection): Selection {
	const topo = m.topology();
	const open = [...topo.edges].filter(([, e]) => e.faces.length === 1 && (!sel.verts.size || (sel.verts.has(e.a) && sel.verts.has(e.b)))).map(([k]) => k);
	const made = chainEdges(open).filter((c) => c.closed).map((c) => capLoop(m, c.verts));
	m.touch();
	return selectFaces(m, made);
}

export function bridgeLoops(m: PolyMesh, sel: Selection, p: { twist: number }): Selection {
	// Duas regiões de faces viram dois contornos: as faces saem e o túnel entra
	if (sel.faces.size) {
		const topo = m.topology();
		const border = [...sel.edges].filter((k) => topo.edges.get(k)!.faces.filter((f) => sel.faces.has(f)).length === 1);
		const drop = new Set([...sel.faces].map((i) => m.faces[i]));
		if (chainEdges(border).length === 2) m.faces = m.faces.filter((f) => !drop.has(f));
		m.touch();
		sel = { ...sel, edges: new Set(border) };
	}
	const loops = chainEdges(sel.edges);
	if (loops.length !== 2) throw new Error('Selecione exatamente dois laços de arestas (ou duas faces) para ligar.');
	const [a, b] = loops as [(typeof loops)[0], (typeof loops)[0]];
	const closed = a.closed && b.closed;
	const [big, small] = a.verts.length >= b.verts.length ? [a.verts, b.verts] : [b.verts, a.verts];
	const n = big.length;
	const k = small.length;
	const cost = (list: number[]): number => big.reduce((s, v, i) => s + len(sub(m.getVert(v), m.getVert(list[Math.floor((i * k) / n) % k]!))), 0);
	let best = small;
	let bestCost = Infinity;
	for (const base of [small, small.slice().reverse()]) {
		for (let r = 0; r < (closed ? k : 1); r++) {
			const list = [...base.slice(r), ...base.slice(0, r)];
			const c = cost(list);
			if (c < bestCost) [best, bestCost] = [list, c];
		}
	}
	const twist = closed ? ((Math.round(p.twist) % k) + k) % k : 0;
	best = [...best.slice(twist), ...best.slice(0, twist)];
	const made: number[] = [];
	const near = m.topology().edges.get(edgeKey(big[0]!, big[1]!))?.faces[0];
	const f = near === undefined ? undefined : m.faces[near]!;
	const flip = f ? f.v[(f.v.indexOf(big[0]!) + 1) % f.v.length] === big[1] : false;
	for (let i = 0; i < (closed ? n : n - 1); i++) {
		const j = (i + 1) % n;
		const bi = best[Math.floor((i * k) / n) % k]!;
		const bj = best[j === 0 ? 0 : Math.floor((j * k) / n) % k]!;
		const quad = bi === bj ? [big[i]!, big[j]!, bi] : [big[i]!, big[j]!, bj, bi];
		made.push(m.addFace(flip ? quad.reverse() : quad, { mat: f?.mat, smooth: f?.smooth }));
	}
	m.touch();
	return finishFaces(m, made);
}

export function connectVerts(m: PolyMesh, sel: Selection): Selection {
	const fresh: EdgeKey[] = [];
	for (let fi = 0, n = m.faces.length; fi < n; fi++) {
		const hits = m.faces[fi]!.v.filter((v) => sel.verts.has(v));
		if (hits.length === 2 && splitFace(m, fi, hits[0]!, hits[1]!) !== null) fresh.push(edgeKey(hits[0]!, hits[1]!));
	}
	m.touch();
	return fresh.length ? selectEdges(m, fresh) : sel;
}

// ------------------------------------------------------------------ Apagar, dissolver e mesclar

export type DeleteKind = 'verts' | 'edges' | 'faces' | 'only-faces';

export function deleteElements(m: PolyMesh, sel: Selection, kind: DeleteKind): Selection {
	const topo = m.topology();
	const drop = new Set<number>();
	if (kind === 'verts') for (const v of sel.verts) topo.vertFaces[v]?.forEach((f) => drop.add(f));
	else if (kind === 'edges') for (const k of sel.edges) topo.edges.get(k)?.faces.forEach((f) => drop.add(f));
	else for (const f of sel.faces) drop.add(f);
	const orphan = new Set<EdgeKey>();
	for (const [k, e] of topo.edges) {
		if (!e.faces.length || !e.faces.every((f) => drop.has(f))) continue;
		if (kind === 'only-faces' || (kind === 'edges' && !sel.edges.has(k))) orphan.add(k);
	}
	m.faces = m.faces.filter((_, i) => !drop.has(i));
	m.wires = m.wires.filter(([a, b]) => (kind === 'verts' ? !sel.verts.has(a) && !sel.verts.has(b) : kind !== 'edges' || !sel.edges.has(edgeKey(a, b))));
	for (const k of orphan) m.wires.push(edgeVerts(k));
	m.touch();
	m.compact();
	return emptySelection();
}

/** Une faces vizinhas em uma só, removendo as arestas internas escolhidas. */
function mergeAcross(m: PolyMesh, edges: Set<EdgeKey>): Set<Face> {
	const topo = m.topology();
	const parent = m.faces.map((_, i) => i);
	const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
	const inner = new Set<EdgeKey>();
	for (const k of edges) {
		const e = topo.edges.get(k);
		if (e?.faces.length !== 2) continue;
		parent[find(e.faces[0]!)] = find(e.faces[1]!);
		inner.add(k);
	}
	const sets = new Map<number, number[]>();
	m.faces.forEach((_, i) => sets.set(find(i), [...(sets.get(find(i)) ?? []), i]));
	const drop = new Set<number>();
	const made = new Set<Face>();
	for (const list of sets.values()) {
		if (list.length < 2) continue;
		const member = new Set(list);
		const next = new Map<number, { to: number; uv: [number, number] }>();
		let simple = true;
		for (const fi of list) {
			const f = m.faces[fi]!;
			f.v.forEach((a, i) => {
				const b = f.v[(i + 1) % f.v.length]!;
				const k = edgeKey(a, b);
				if (topo.edges.get(k)!.faces.filter((x) => member.has(x)).length > 1) return;
				if (next.has(a)) simple = false;
				next.set(a, { to: b, uv: uvAt(f, i) });
			});
		}
		const start = next.keys().next().value;
		if (!simple || start === undefined) continue;
		const v: number[] = [];
		const uv: number[] = [];
		let cur = start;
		while (next.has(cur) && v.length <= next.size) {
			v.push(cur);
			uv.push(...next.get(cur)!.uv);
			cur = next.get(cur)!.to;
			if (cur === start) break;
		}
		// Furo no meio: um polígono só não representa a região
		if (v.length !== next.size) continue;
		const f = m.faces[list[0]!]!;
		list.forEach((x) => drop.add(x));
		const face: Face = { v, uv, mat: f.mat, smooth: f.smooth };
		made.add(face);
	}
	m.faces = [...m.faces.filter((_, i) => !drop.has(i)), ...made];
	m.touch();
	return made;
}

/** Tira vértices que ficaram no meio de uma linha, com só duas arestas. */
function dropStraightVerts(m: PolyMesh, candidates: Iterable<number>): void {
	const topo = m.topology();
	for (const v of candidates) {
		if (topo.vertEdges[v]?.length !== 2) continue;
		const faces = topo.vertFaces[v]!;
		if (faces.some((fi) => m.faces[fi]!.v.length <= 3)) continue;
		for (const fi of faces) {
			const f = m.faces[fi]!;
			const i = f.v.indexOf(v);
			f.v.splice(i, 1);
			f.uv.splice(i * 2, 2);
		}
	}
	m.touch();
}

export function dissolve(m: PolyMesh, sel: Selection, mode: 'vert' | 'edge' | 'face'): Selection {
	const topo = m.topology();
	let edges: Set<EdgeKey>;
	if (mode === 'face') edges = new Set([...sel.edges].filter((k) => topo.edges.get(k)!.faces.every((f) => sel.faces.has(f))));
	else if (mode === 'edge') edges = sel.edges;
	else edges = new Set([...sel.verts].flatMap((v) => topo.vertEdges[v] ?? []));
	const verts = new Set([...edges].flatMap(edgeVerts));
	const made = mergeAcross(m, edges);
	dropStraightVerts(m, mode === 'vert' ? sel.verts : verts);
	return finishFaces(m, m.faces.flatMap((f, i) => (made.has(f) ? [i] : [])));
}

export type MergeKind = 'center' | 'first' | 'last' | 'collapse';

export function mergeVerts(m: PolyMesh, sel: Selection, kind: MergeKind): Selection {
	const groups: number[][] = [];
	if (kind === 'collapse') {
		const rest = new Set(sel.verts);
		const topo = m.topology();
		for (const s of sel.verts) {
			if (!rest.has(s)) continue;
			const stack = [s];
			const list: number[] = [];
			while (stack.length) {
				const v = stack.pop()!;
				if (!rest.delete(v)) continue;
				list.push(v);
				for (const k of topo.vertEdges[v]!) if (sel.edges.has(k)) stack.push(...edgeVerts(k));
			}
			groups.push(list);
		}
	} else groups.push([...sel.verts]);
	const to = new Map<number, number>();
	const keep: number[] = [];
	for (const g of groups) {
		if (!g.length) continue;
		const target = kind === 'last' ? g[g.length - 1]! : g[0]!;
		if (kind === 'center' || kind === 'collapse') m.setVert(target, mul(g.reduce<Vec3>((s, v) => add(s, m.getVert(v)), [0, 0, 0]), 1 / g.length));
		for (const v of g) to.set(v, target);
		keep.push(target);
	}
	m.remap((v) => to.get(v) ?? v);
	const map = m.compact(keep);
	return remapSelection(m, map, keep);
}

/** Solda vértices próximos; devolve quantos sumiram. */
export function mergeByDistance(m: PolyMesh, verts: Iterable<number>, distance: number): { removed: number; map: Int32Array } {
	const cell = Math.max(distance, 1e-9);
	const grid = new Map<string, number[]>();
	const to = new Map<number, number>();
	for (const v of verts) {
		const p = m.getVert(v);
		const [x, y, z] = p.map((q) => Math.floor(q / cell)) as Vec3;
		let hit: number | undefined;
		for (let i = -1; i <= 1 && hit === undefined; i++)
			for (let j = -1; j <= 1 && hit === undefined; j++)
				for (let k = -1; k <= 1 && hit === undefined; k++)
					hit = grid.get([x + i, y + j, z + k].join())?.find((o) => len(sub(m.getVert(o), p)) <= distance);
		if (hit !== undefined) to.set(v, hit);
		else {
			const key = [x, y, z].join();
			grid.set(key, [...(grid.get(key) ?? []), v]);
		}
	}
	m.remap((v) => to.get(v) ?? v);
	return { removed: to.size, map: m.compact() };
}

// ------------------------------------------------------------------ Normais e faces

export function flipFaces(m: PolyMesh, faces: Iterable<number>): void {
	for (const fi of faces) {
		const f = m.faces[fi]!;
		const uv: number[] = [];
		for (let i = f.v.length - 1; i >= 0; i--) uv.push(...uvAt(f, i));
		f.v.reverse();
		f.uv = uv;
	}
	m.touch();
}

/** Deixa as faces vizinhas no mesmo sentido e cada parte fechada virada para fora. */
export function recalcNormals(m: PolyMesh, inside = false): void {
	const topo = m.topology();
	const seen = new Uint8Array(m.faces.length);
	const dir = (fi: number, k: EdgeKey): boolean => {
		const v = m.faces[fi]!.v;
		const [a, b] = edgeVerts(k);
		return v[(v.indexOf(a) + 1) % v.length] === b;
	};
	for (let s = 0; s < m.faces.length; s++) {
		if (seen[s]) continue;
		const part: number[] = [];
		const flip = new Set<number>();
		const stack = [s];
		seen[s] = 1;
		while (stack.length) {
			const fi = stack.pop()!;
			part.push(fi);
			for (const k of faceEdges(m.faces[fi]!.v)) {
				const around = topo.edges.get(k)!.faces;
				if (around.length !== 2) continue;
				const o = around[0] === fi ? around[1]! : around[0]!;
				if (seen[o]) continue;
				seen[o] = 1;
				const same = dir(fi, k) === dir(o, k);
				if (same !== flip.has(fi)) flip.add(o);
				stack.push(o);
			}
		}
		flipFaces(m, flip);
		const piece = new PolyMesh();
		piece.pos = m.pos;
		piece.faces = part.map((i) => m.faces[i]!);
		// Volume em relação ao centro da parte, para funcionar também com malhas abertas
		const c = mul(piece.faces.reduce<Vec3>((q, f) => add(q, m.faceCenter(f)), [0, 0, 0]), 1 / part.length);
		const volume = piece.faces.reduce((q, f) => q + dot(sub(m.faceCenter(f), c), m.faceNormalRaw(f)), 0);
		if (volume < 0 !== inside && Math.abs(volume) > 1e-12) flipFaces(m, part);
	}
	m.touch();
}

export function triangulate(m: PolyMesh, sel: Selection): Selection {
	const made: number[] = [];
	for (const fi of sel.faces) {
		const f = m.faces[fi]!;
		const t = triangulateFace(m, f);
		const tris = Array.from({ length: t.length / 3 }, (_, i) => t.slice(i * 3, i * 3 + 3));
		const build = (c: number[]): Pick<Face, 'v' | 'uv'> => ({ v: c.map((i) => f.v[i]!), uv: c.flatMap((i) => uvAt(f, i)) });
		const parts = tris.map(build);
		parts.slice(1).forEach((q) => made.push(m.addFace(q.v, { uv: q.uv, mat: f.mat, smooth: f.smooth })));
		Object.assign(f, parts[0]);
		made.push(fi);
	}
	m.touch();
	return selectFaces(m, made);
}

export function trisToQuads(m: PolyMesh, sel: Selection, p: { angle: number }): Selection {
	const topo = m.topology();
	const limit = Math.cos((p.angle * Math.PI) / 180);
	const options: { k: EdgeKey; score: number; faces: number[] }[] = [];
	for (const [k, e] of topo.edges) {
		if (e.faces.length !== 2 || !e.faces.every((f) => sel.faces.has(f) && m.faces[f]!.v.length === 3)) continue;
		const [f, g] = e.faces.map((i) => m.faces[i]!) as [Face, Face];
		if (dot(m.faceNormal(f), m.faceNormal(g)) < limit) continue;
		const c = f.v.find((v) => v !== e.a && v !== e.b)!;
		const d = g.v.find((v) => v !== e.a && v !== e.b)!;
		const quad = [e.a, c, e.b, d].map((v) => m.getVert(v));
		let worst = 0;
		for (let i = 0; i < 4; i++) {
			const u = norm(sub(quad[(i + 3) % 4]!, quad[i]!));
			const w = norm(sub(quad[(i + 1) % 4]!, quad[i]!));
			worst = Math.max(worst, Math.abs(Math.acos(Math.max(-1, Math.min(1, dot(u, w)))) - Math.PI / 2));
		}
		if (worst < Math.PI / 3) options.push({ k, score: worst, faces: e.faces });
	}
	options.sort((a, b) => a.score - b.score);
	const used = new Set<number>();
	const pick = new Set<EdgeKey>();
	for (const o of options) {
		if (o.faces.some((f) => used.has(f))) continue;
		o.faces.forEach((f) => used.add(f));
		pick.add(o.k);
	}
	const rest = new Set([...sel.faces].filter((f) => !used.has(f)).map((f) => m.faces[f]!));
	const made = mergeAcross(m, pick);
	return finishFaces(m, m.faces.flatMap((f, i) => (made.has(f) || rest.has(f) ? [i] : [])));
}

export function pokeFaces(m: PolyMesh, sel: Selection, p: { offset: number }): Selection {
	const made: number[] = [];
	for (const fi of sel.faces) {
		const f = m.faces[fi]!;
		const n = f.v.length;
		const c = m.addVert(add(m.faceCenter(f), mul(m.faceNormal(f), p.offset)), f.v.map((v) => [v, 1 / n]));
		const u: [number, number] = [0, 0];
		f.v.forEach((_, i) => ((u[0] += uvAt(f, i)[0] / n), (u[1] += uvAt(f, i)[1] / n)));
		const parts = f.v.map((a, i) => ({ v: [a, f.v[(i + 1) % n]!, c], uv: [...uvAt(f, i), ...uvAt(f, (i + 1) % n), ...u] }));
		parts.slice(1).forEach((q) => made.push(m.addFace(q.v, { uv: q.uv, mat: f.mat, smooth: f.smooth })));
		Object.assign(f, parts[0]);
		made.push(fi);
	}
	m.touch();
	return selectFaces(m, made);
}

// ------------------------------------------------------------------ Copiar, separar e deformar

export function extractFaces(m: PolyMesh, faces: Iterable<number>): PolyMesh {
	const out = m.clone();
	const keep = new Set(faces);
	out.faces = out.faces.filter((_, i) => keep.has(i));
	out.wires = [];
	out.touch();
	out.compact();
	return out;
}

export function duplicateElements(m: PolyMesh, sel: Selection): Selection {
	if (!sel.faces.size) {
		const dup = new Map([...sel.verts].map((v) => [v, m.dupVert(v)] as const));
		for (const k of sel.edges) {
			const [a, b] = edgeVerts(k);
			m.wires.push([dup.get(a)!, dup.get(b)!]);
		}
		m.touch();
		return selectVerts(m, dup.values());
	}
	const start = m.faces.length;
	m.append(extractFaces(m, sel.faces));
	return selectFaces(m, m.faces.map((_, i) => i).slice(start));
}

/** Solta as faces escolhidas do resto, sem apagar nada (Rasgar/Dividir). */
export function splitOff(m: PolyMesh, sel: Selection): Selection {
	const start = m.faces.length - sel.faces.size;
	const piece = extractFaces(m, sel.faces);
	m.faces = m.faces.filter((_, i) => !sel.faces.has(i));
	m.touch();
	m.append(piece);
	m.compact();
	return selectFaces(m, m.faces.map((_, i) => i).slice(start));
}

export function looseParts(m: PolyMesh): number[][] {
	const topo = m.topology();
	const seen = new Set<number>();
	const parts: number[][] = [];
	for (let i = 0; i < m.vertCount; i++) {
		if (seen.has(i) || !topo.vertFaces[i]!.length) continue;
		const s = linkedSelection(m, [i]);
		for (const v of s.verts) seen.add(v);
		parts.push([...s.faces]);
	}
	return parts;
}

export function smoothVerts(m: PolyMesh, verts: Iterable<number>, p: { factor: number; repeat: number }): void {
	const topo = m.topology();
	const list = [...verts];
	for (let r = 0; r < Math.round(p.repeat); r++) {
		const next = list.map((v): Vec3 => {
			const near = topo.vertEdges[v] ?? [];
			// Na borda, só a borda puxa: o contorno não encolhe para dentro
			const rim = near.filter((k) => topo.edges.get(k)!.faces.length === 1);
			const use = rim.length ? rim : near;
			if (!use.length) return m.getVert(v);
			let c: Vec3 = [0, 0, 0];
			for (const k of use) {
				const [a, b] = edgeVerts(k);
				c = add(c, m.getVert(a === v ? b : a));
			}
			return lerp3(m.getVert(v), mul(c, 1 / use.length), p.factor);
		});
		list.forEach((v, i) => m.setVert(v, next[i]!));
	}
}

export function shrinkFatten(m: PolyMesh, verts: Iterable<number>, offset: number): void {
	const n = m.vertNormals();
	for (const v of verts) m.setVert(v, add(m.getVert(v), [n[v * 3]! * offset, n[v * 3 + 1]! * offset, n[v * 3 + 2]! * offset]));
}

export function toSphere(m: PolyMesh, verts: Iterable<number>, factor: number): void {
	const list = [...verts];
	const c = mul(list.reduce<Vec3>((s, v) => add(s, m.getVert(v)), [0, 0, 0]), 1 / Math.max(list.length, 1));
	const r = list.reduce((s, v) => s + len(sub(m.getVert(v), c)), 0) / Math.max(list.length, 1);
	for (const v of list) m.setVert(v, lerp3(m.getVert(v), add(c, mul(norm(sub(m.getVert(v), c)), r)), factor));
}

export function randomizeVerts(m: PolyMesh, verts: Iterable<number>, p: { amount: number; seed: number }): void {
	let s = (Math.round(p.seed) * 2654435761 + 1) >>> 0;
	const rnd = (): number => {
		s = (s + 0x6d2b79f5) >>> 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
	};
	for (const v of verts) m.setVert(v, add(m.getVert(v), [rnd() * p.amount, rnd() * p.amount, rnd() * p.amount]));
}

export function mirrorVerts(m: PolyMesh, sel: Selection, axis: 0 | 1 | 2): void {
	for (const v of sel.verts) m.pos[v * 3 + axis]! *= -1;
	flipFaces(m, sel.faces);
}

/** Copia um lado para o outro ao longo do eixo. */
export function symmetrize(m: PolyMesh, axis: 0 | 1 | 2, positive: boolean): Selection {
	const normal: Vec3 = [0, 0, 0];
	normal[axis] = positive ? 1 : -1;
	bisect(m, emptySelection(), { point: [0, 0, 0], normal, clearInner: true, clearOuter: false, fill: false });
	const other = m.clone();
	mirrorVerts(other, selectAll(other), axis);
	m.append(other);
	mergeByDistance(m, Array.from({ length: m.vertCount }, (_, i) => i), 1e-5);
	return selectAll(m);
}

/** Gira a seleção em passos, ligando cada cópia à anterior (Spin/Screw). */
export function spin(m: PolyMesh, sel: Selection, p: { axis: 0 | 1 | 2; angle: number; steps: number; rise: number; center: Vec3 }): Selection {
	const steps = Math.max(1, Math.round(p.steps));
	const a = ((p.angle * Math.PI) / 180) / steps;
	const [u, w] = [(p.axis + 1) % 3, (p.axis + 2) % 3] as [number, number];
	let cur = sel;
	for (let s = 0; s < steps; s++) {
		cur = extrudeRegion(m, cur);
		for (const v of cur.verts) {
			const q = sub(m.getVert(v), p.center);
			const r: Vec3 = [...q];
			r[u] = q[u]! * Math.cos(a) - q[w]! * Math.sin(a);
			r[w] = q[u]! * Math.sin(a) + q[w]! * Math.cos(a);
			r[p.axis]! += p.rise / steps;
			m.setVert(v, add(r, p.center));
		}
	}
	const touched = m.vertCount;
	mergeByDistance(m, Array.from({ length: touched }, (_, i) => i), 1e-5);
	recalcNormals(m);
	return emptySelection();
}

/** Desliza vértices selecionados ao longo das arestas que saem da seleção. */
export function edgeSlide(m: PolyMesh, sel: Selection, factor: number): void {
	const topo = m.topology();
	const moves = new Map<number, Vec3>();
	for (const loop of chainEdges(sel.edges)) {
		let ref: Vec3 | null = null;
		for (const v of loop.verts) {
			const outs = topo.vertEdges[v]!.filter((k) => !sel.edges.has(k)).map((k) => {
				const [a, b] = edgeVerts(k);
				return sub(m.getVert(a === v ? b : a), m.getVert(v));
			});
			if (!outs.length) continue;
			ref ??= outs[0]!;
			const r: Vec3 = factor >= 0 ? ref : mul(ref, -1);
			const best = outs.reduce((x, y) => (dot(norm(y), r) > dot(norm(x), r) ? y : x));
			if (dot(best, r) > 0) {
				moves.set(v, add(m.getVert(v), mul(best, Math.min(0.999, Math.abs(factor)))));
				ref = factor >= 0 ? best : mul(best, -1);
			}
		}
	}
	for (const [v, q] of moves) m.setVert(v, q);
}
