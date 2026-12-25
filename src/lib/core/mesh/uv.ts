/** Abertura de UV: projeções, smart project, unwrap conforme (LSCM) e empacotamento de ilhas. */
import { add, cross, dot, edgeKey, len, norm, sub, triangulateFace, type Face, type PolyMesh, type Vec3 } from './poly-mesh';
import { faceEdges } from './selection';

type Uv = [number, number];

function frame(n: Vec3): [Vec3, Vec3] {
	const up: Vec3 = Math.abs(n[1]) < 0.99 ? [0, 1, 0] : [0, 0, -1];
	const u = norm(cross(up, n));
	return [u, cross(n, u)];
}

/** Projeta faces em um plano; view = [direita, cima]. */
export function projectPlanar(m: PolyMesh, faces: Iterable<number>, view: [Vec3, Vec3]): void {
	for (const fi of faces) {
		const f = m.faces[fi]!;
		f.uv = f.v.flatMap((v) => [dot(m.getVert(v), view[0]), dot(m.getVert(v), view[1])]);
	}
}

export function cubeProject(m: PolyMesh, faces: Iterable<number>): void {
	for (const fi of faces) {
		const n = m.faceNormal(m.faces[fi]!);
		const k = [0, 1, 2].reduce((a, b) => (Math.abs(n[b]!) > Math.abs(n[a]!) ? b : a));
		const main: Vec3 = [0, 0, 0];
		main[k] = Math.sign(n[k]!) || 1;
		projectPlanar(m, [fi], frame(main));
	}
}

export function roundProject(m: PolyMesh, faces: Iterable<number>, kind: 'sphere' | 'cylinder'): void {
	const { min, max } = m.bounds();
	const c = add(min, sub(max, min).map((x) => x / 2) as Vec3);
	const h = max[1] - min[1] || 1;
	for (const fi of faces) {
		const f = m.faces[fi]!;
		const uv = f.v.map((v): Uv => {
			const d = sub(m.getVert(v), c);
			return [0.5 + Math.atan2(d[0], d[2]) / (Math.PI * 2), kind === 'sphere' ? 0.5 + Math.asin(Math.max(-1, Math.min(1, d[1] / (len(d) || 1)))) / Math.PI : (d[1] + h / 2) / h];
		});
		if (Math.max(...uv.map((x) => x[0])) - Math.min(...uv.map((x) => x[0])) > 0.5) for (const x of uv) if (x[0] < 0.5) x[0] += 1;
		f.uv = uv.flat();
	}
}

/** Ilhas de faces: ligadas por arestas sem costura (e, opcionalmente, com UV contínua). */
export function uvIslands(m: PolyMesh, faces: Iterable<number>, by: 'seams' | 'uv'): number[][] {
	const topo = m.topology();
	const scope = new Set(faces);
	const seen = new Set<number>();
	const out: number[][] = [];
	const cornerUv = (fi: number, v: number): Uv => {
		const f = m.faces[fi]!;
		const i = f.v.indexOf(v);
		return [f.uv[i * 2]!, f.uv[i * 2 + 1]!];
	};
	for (const s of scope) {
		if (seen.has(s)) continue;
		const part: number[] = [];
		const stack = [s];
		seen.add(s);
		while (stack.length) {
			const fi = stack.pop()!;
			part.push(fi);
			for (const k of faceEdges(m.faces[fi]!.v)) {
				if (by === 'seams' && m.seams.has(k)) continue;
				const e = topo.edges.get(k)!;
				for (const o of e.faces) {
					if (!scope.has(o) || seen.has(o)) continue;
					if (by === 'uv' && [e.a, e.b].some((v) => { const [p, q] = [cornerUv(fi, v), cornerUv(o, v)]; return Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]) > 1e-5; })) continue;
					seen.add(o);
					stack.push(o);
				}
			}
		}
		out.push(part);
	}
	return out;
}

/** Ajusta e encaixa as ilhas no quadrado 0–1, com a mesma densidade de textura em todas. */
export function packIslands(m: PolyMesh, islands: number[][], margin = 0.01): void {
	const boxes = islands.map((faces) => {
		let area3 = 0;
		let area2 = 0;
		const pts: Uv[] = [];
		for (const fi of faces) {
			const f = m.faces[fi]!;
			area3 += len(m.faceNormalRaw(f));
			for (let i = 0; i < f.v.length; i++) {
				const j = (i + 1) % f.v.length;
				area2 += (f.uv[i * 2]! * f.uv[j * 2 + 1]! - f.uv[j * 2]! * f.uv[i * 2 + 1]!) / 2;
				pts.push([f.uv[i * 2]!, f.uv[i * 2 + 1]!]);
			}
		}
		const scale = Math.abs(area2) > 1e-14 ? Math.sqrt(area3 / Math.abs(area2)) : 1;
		let best = { a: 0, w: Infinity, h: Infinity, x: 0, y: 0 };
		for (let k = 0; k < 18; k++) {
			const a = (k * Math.PI) / 36;
			const xs = pts.map((p) => (p[0] * Math.cos(a) - p[1] * Math.sin(a)) * scale);
			const ys = pts.map((p) => (p[0] * Math.sin(a) + p[1] * Math.cos(a)) * scale);
			const [x, y] = [xs.reduce((q, v) => Math.min(q, v), Infinity), ys.reduce((q, v) => Math.min(q, v), Infinity)];
			const w = xs.reduce((q, v) => Math.max(q, v), -Infinity) - x;
			const h = ys.reduce((q, v) => Math.max(q, v), -Infinity) - y;
			if (w * h < best.w * best.h * 0.999) best = { a, w, h, x, y };
		}
		return { faces, scale, ...best };
	});
	boxes.sort((a, b) => b.h - a.h);
	const total = boxes.reduce((s, b) => s + b.w * b.h, 0) || 1;
	const place = (side: number): { x: number; y: number }[] | null => {
		const gap = side * margin;
		const spots: { x: number; y: number }[] = [];
		let x = gap;
		let y = gap;
		let row = 0;
		for (const b of boxes) {
			if (b.w + gap * 2 > side) return null;
			if (x + b.w + gap > side) {
				x = gap;
				y += row + gap;
				row = 0;
			}
			if (y + b.h + gap > side) return null;
			spots.push({ x, y });
			x += b.w + gap;
			row = Math.max(row, b.h);
		}
		return spots;
	};
	let side = Math.sqrt(total) * 1.02;
	let spots = place(side);
	while (!spots && side < 1e9) spots = place((side *= 1.03));
	boxes.forEach((b, i) => {
		const s = spots?.[i] ?? { x: 0, y: 0 };
		for (const fi of b.faces) {
			const uv = m.faces[fi]!.uv;
			for (let k = 0; k < uv.length; k += 2) {
				const [u, w] = [uv[k]! * b.scale, uv[k + 1]! * b.scale];
				uv[k] = (u * Math.cos(b.a) - w * Math.sin(b.a) - b.x + s.x) / side;
				uv[k + 1] = (u * Math.sin(b.a) + w * Math.cos(b.a) - b.y + s.y) / side;
			}
		}
	});
}

export function smartProject(m: PolyMesh, faces: Iterable<number>, p: { angle: number; margin: number }): void {
	const rest = new Set(faces);
	const topo = m.topology();
	const limit = Math.cos((p.angle * Math.PI) / 180);
	const normals = m.faces.map((f) => m.faceNormal(f));
	const order = [...rest].sort((a, b) => len(m.faceNormalRaw(m.faces[b]!)) - len(m.faceNormalRaw(m.faces[a]!)));
	const islands: number[][] = [];
	for (const s of order) {
		if (!rest.delete(s)) continue;
		const part = [s];
		for (let i = 0; i < part.length; i++) {
			for (const k of faceEdges(m.faces[part[i]!]!.v)) {
				if (m.seams.has(k)) continue;
				for (const o of topo.edges.get(k)!.faces) {
					if (rest.has(o) && dot(normals[o]!, normals[s]!) >= limit) {
						rest.delete(o);
						part.push(o);
					}
				}
			}
		}
		const n = norm(part.reduce<Vec3>((q, fi) => add(q, m.faceNormalRaw(m.faces[fi]!)), [0, 0, 0]));
		projectPlanar(m, part, frame(n));
		islands.push(part);
	}
	packIslands(m, islands, p.margin);
}

/** Unwrap com costuras: mapa conforme por mínimos quadrados (LSCM) em cada ilha. */
export function unwrap(m: PolyMesh, faces: Iterable<number>, margin = 0.01): { fallback: number } {
	const scope = [...faces];
	const topo = m.topology();
	const done: number[][] = [];
	let fallback = 0;
	for (const island of uvIslands(m, scope, 'seams')) {
		const inside = new Set(island);
		// Cada lado de uma costura vira um ponto de UV diferente
		const ids = new Map<string, number>();
		const owner: number[] = [];
		const parent: number[] = [];
		const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x]!)));
		const slot = (fi: number, v: number): number => {
			const key = fi + ':' + v;
			let id = ids.get(key);
			if (id === undefined) {
				ids.set(key, (id = owner.length));
				owner.push(v);
				parent.push(id);
			}
			return id;
		};
		let open = false;
		for (const fi of island) {
			const f: Face = m.faces[fi]!;
			for (const v of f.v) slot(fi, v);
			f.v.forEach((a, i) => {
				const b = f.v[(i + 1) % f.v.length]!;
				const k = edgeKey(a, b);
				const others = m.seams.has(k) ? [] : topo.edges.get(k)!.faces.filter((x) => x !== fi && inside.has(x));
				if (!others.length) open = true;
				for (const o of others) for (const v of [a, b]) parent[find(slot(fi, v))] = find(slot(o, v));
			});
		}
		if (!open) {
			// Superfície fechada sem costura não abre em um plano
			fallback++;
			smartProject(m, island, { angle: 66, margin });
			done.push(...uvIslands(m, island, 'uv'));
			continue;
		}
		const index = new Map<number, number>();
		for (let i = 0; i < owner.length; i++) {
			const r = find(i);
			if (!index.has(r)) index.set(r, index.size);
		}
		const count = index.size;
		const verts = new Array<number>(count);
		for (const [r, i] of index) verts[i] = owner[r]!;
		const at = (fi: number, v: number): number => index.get(find(ids.get(fi + ':' + v)!))!;

		const rows: { i: [number, number, number]; re: number[]; im: number[] }[] = [];
		for (const fi of island) {
			const f = m.faces[fi]!;
			const t = triangulateFace(m, f);
			for (let k = 0; k < t.length; k += 3) {
				const c = [f.v[t[k]!]!, f.v[t[k + 1]!]!, f.v[t[k + 2]!]!];
				const [p0, p1, p2] = c.map((v) => m.getVert(v)) as [Vec3, Vec3, Vec3];
				const e1 = sub(p1, p0);
				const x1 = len(e1);
				const u = norm(e1);
				const n = norm(cross(e1, sub(p2, p0)));
				const x2 = dot(sub(p2, p0), u);
				const y2 = dot(sub(p2, p0), cross(n, u));
				const s = 1 / Math.sqrt(Math.max(x1 * y2, 1e-12));
				rows.push({
					i: c.map((v) => at(fi, v)) as [number, number, number],
					re: [(x2 - x1) * s, -x2 * s, x1 * s],
					im: [y2 * s, -y2 * s, 0]
				});
			}
		}
		// Ponto de partida: projeção no plano médio; os dois mais distantes ficam presos
		const [fu, fw] = frame(norm(island.reduce<Vec3>((q, fi) => add(q, m.faceNormalRaw(m.faces[fi]!)), [0, 0, 1e-9])));
		const x = new Float64Array(count * 2);
		verts.forEach((v, i) => {
			x[i * 2] = dot(m.getVert(v), fu);
			x[i * 2 + 1] = dot(m.getVert(v), fw);
		});
		const far = (from: number): number => verts.reduce((b, v, i) => (len(sub(m.getVert(v), m.getVert(verts[from]!))) > len(sub(m.getVert(verts[b]!), m.getVert(verts[from]!))) ? i : b), from);
		const pinA = far(0);
		let pinB = far(pinA);
		if (pinA === pinB) pinB = pinA === 0 ? count - 1 : 0;
		x.set([0, 0], pinA * 2);
		x.set([len(sub(m.getVert(verts[pinB]!), m.getVert(verts[pinA]!))) || 1, 0], pinB * 2);
		const fixed = (i: number): boolean => i === pinA || i === pinB;
		const apply = (v: Float64Array): Float64Array => {
			const out = new Float64Array(v.length);
			for (const r of rows) {
				let a = 0;
				let b = 0;
				for (let k = 0; k < 3; k++) {
					const [u, w] = [v[r.i[k]! * 2]!, v[r.i[k]! * 2 + 1]!];
					a += r.re[k]! * u - r.im[k]! * w;
					b += r.im[k]! * u + r.re[k]! * w;
				}
				for (let k = 0; k < 3; k++) {
					out[r.i[k]! * 2]! += r.re[k]! * a + r.im[k]! * b;
					out[r.i[k]! * 2 + 1]! += r.re[k]! * b - r.im[k]! * a;
				}
			}
			for (const p of [pinA, pinB]) out[p * 2] = out[p * 2 + 1] = 0;
			return out;
		};
		const diag = new Float64Array(count * 2).fill(1e-12);
		for (const r of rows) for (let k = 0; k < 3; k++) for (const o of [0, 1]) diag[r.i[k]! * 2 + o]! += r.re[k]! ** 2 + r.im[k]! ** 2;
		// Gradiente conjugado com pré-condicionador diagonal
		const r = apply(x).map((v) => -v);
		let z = r.map((v, i) => v / diag[i]!);
		const d = z.slice();
		let rz = r.reduce((s, v, i) => s + v * z[i]!, 0);
		const stop = rz * 1e-14;
		for (let it = 0; it < Math.min(3000, count * 4) && rz > stop && rz > 1e-20; it++) {
			const q = apply(d);
			const alpha = rz / (d.reduce((s, v, i) => s + v * q[i]!, 0) || 1e-30);
			for (let i = 0; i < x.length; i++) {
				if (!fixed(i >> 1)) x[i]! += alpha * d[i]!;
				r[i]! -= alpha * q[i]!;
			}
			z = r.map((v, i) => v / diag[i]!);
			const next = r.reduce((s, v, i) => s + v * z[i]!, 0);
			for (let i = 0; i < d.length; i++) d[i] = z[i]! + (next / rz) * d[i]!;
			rz = next;
		}
		for (const fi of island) {
			const f = m.faces[fi]!;
			f.uv = f.v.flatMap((v) => [x[at(fi, v) * 2]!, x[at(fi, v) * 2 + 1]!]);
		}
		done.push(island);
	}
	packIslands(m, done, margin);
	return { fallback };
}

/** Marca costuras nas arestas com ângulo forte. */
export function seamsFromAngle(m: PolyMesh, angle: number): void {
	const limit = Math.cos((angle * Math.PI) / 180);
	for (const [k, e] of m.topology().edges) {
		if (e.faces.length === 2 && dot(m.faceNormal(m.faces[e.faces[0]!]!), m.faceNormal(m.faces[e.faces[1]!]!)) < limit) m.seams.add(k);
	}
}
