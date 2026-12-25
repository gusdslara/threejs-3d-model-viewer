import { surfaceNets } from '../geometry/surface-nets';
import { add, cross, dot, len, mul, PolyMesh, sub, triangulateFace, type Vec3 } from './poly-mesh';

function closestOnTriangle(p: Vec3, a: Vec3, b: Vec3, c: Vec3): Vec3 {
	const ab = sub(b, a);
	const ac = sub(c, a);
	const ap = sub(p, a);
	const d1 = dot(ab, ap);
	const d2 = dot(ac, ap);
	if (d1 <= 0 && d2 <= 0) return a;
	const bp = sub(p, b);
	const d3 = dot(ab, bp);
	const d4 = dot(ac, bp);
	if (d3 >= 0 && d4 <= d3) return b;
	const vc = d1 * d4 - d3 * d2;
	if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, mul(ab, d1 / (d1 - d3)));
	const cp = sub(p, c);
	const d5 = dot(ab, cp);
	const d6 = dot(ac, cp);
	if (d6 >= 0 && d5 <= d6) return c;
	const vb = d5 * d2 - d1 * d6;
	if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, mul(ac, d2 / (d2 - d6)));
	const va = d3 * d6 - d5 * d4;
	if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add(b, mul(sub(c, b), (d4 - d3) / (d4 - d3 + d5 - d6)));
	const s = 1 / (va + vb + vc || 1);
	return add(a, add(mul(ab, vb * s), mul(ac, vc * s)));
}

/** Junta os pares de triângulos de surfaceNets de volta em quads. */
export function addSurfaceQuads(m: PolyMesh, indices: Uint32Array, smooth: boolean): void {
	for (let i = 0; i + 5 < indices.length; i += 6) {
		const q = Array.from(indices.subarray(i, i + 6));
		const extra = q.slice(3).find((v) => !q.slice(0, 3).includes(v));
		if (extra === undefined) continue;
		const second = q.slice(3);
		const k = second.indexOf(extra);
		const before = second[(k + 2) % 3]!;
		const v = q.slice(0, 3);
		v.splice(v.indexOf(before) + 1, 0, extra);
		m.addFace(v, { smooth });
	}
}

/** Refaz a malha em quads de tamanho uniforme, a partir da distância até a superfície. */
export function voxelRemesh(src: PolyMesh, resolution: number, smooth: boolean): PolyMesh {
	const { min, max } = src.bounds();
	const inner = Math.max(8, Math.min(160, Math.round(resolution)));
	const cell = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / inner || 1;
	const n = inner + 5;
	// Meio passo irregular evita raios passando exatamente por arestas
	const origin = min.map((x, k) => x - cell * (2 + 0.0137 * (k + 1))) as Vec3;
	const dist = new Float32Array(n * n * n).fill(3);
	const cells = new Float32Array(n * n * n);
	const tint = src.color ? new Int32Array(n * n * n).fill(-1) : null;
	const at = (x: number, y: number, z: number): number => x + y * n + z * n * n;
	const clampCell = (v: number): number => Math.max(0, Math.min(n - 1, v));
	for (const f of src.faces) {
		const t = triangulateFace(src, f);
		for (let i = 0; i < t.length; i += 3) {
			const ids = [f.v[t[i]!]!, f.v[t[i + 1]!]!, f.v[t[i + 2]!]!];
			const [a, b, c] = ids.map((v) => mul(sub(src.getVert(v), origin), 1 / cell)) as [Vec3, Vec3, Vec3];
			const lo = [0, 1, 2].map((k) => clampCell(Math.floor(Math.min(a[k]!, b[k]!, c[k]!) - 1.5)));
			const hi = [0, 1, 2].map((k) => clampCell(Math.ceil(Math.max(a[k]!, b[k]!, c[k]!) + 1.5)));
			for (let z = lo[2]!; z <= hi[2]!; z++)
				for (let y = lo[1]!; y <= hi[1]!; y++)
					for (let x = lo[0]!; x <= hi[0]!; x++) {
						const p: Vec3 = [x, y, z];
						const d = len(sub(p, closestOnTriangle(p, a, b, c)));
						const id = at(x, y, z);
						if (d >= dist[id]!) continue;
						dist[id] = d;
						if (tint) tint[id] = ids.reduce((r, v, k) => (len(sub([a, b, c][k]!, p)) < len(sub([a, b, c][ids.indexOf(r)]!, p)) ? v : r), ids[0]!);
					}
			// Cruzamentos de raios ao longo de X contam dentro/fora
			const nn = cross(sub(b, a), sub(c, a));
			if (Math.abs(nn[0]) < 1e-12) continue;
			const e = (p: Vec3, q: Vec3, y: number, z: number): number => (q[1] - p[1]) * (z - p[2]) - (q[2] - p[2]) * (y - p[1]);
			for (let z = lo[2]!; z <= hi[2]!; z++)
				for (let y = lo[1]!; y <= hi[1]!; y++) {
					const [e0, e1, e2] = [e(a, b, y, z), e(b, c, y, z), e(c, a, y, z)];
					if (!((e0 >= 0 && e1 >= 0 && e2 >= 0) || (e0 <= 0 && e1 <= 0 && e2 <= 0))) continue;
					const hitX = a[0] + (-nn[1] * (y - a[1]) - nn[2] * (z - a[2])) / nn[0];
					cells[at(clampCell(Math.ceil(hitX)), y, z)]! += Math.sign(nn[0]);
				}
		}
	}
	for (let z = 0; z < n; z++)
		for (let y = 0; y < n; y++) {
			let wind = 0;
			for (let x = 0; x < n; x++) {
				const id = at(x, y, z);
				wind += cells[id]!;
				if (Math.round(wind) === 0) dist[id] = -dist[id]!;
			}
		}
	const iso = surfaceNets(dist, n);
	const m = new PolyMesh();
	if (tint) m.color = [];
	for (let i = 0; i < iso.positions.length; i += 3) {
		const g = [iso.positions[i]!, iso.positions[i + 1]!, iso.positions[i + 2]!] as Vec3;
		m.pos.push(...add(mul(g, cell), origin));
		if (tint) {
			const v = tint[at(Math.round(g[0]), Math.round(g[1]), Math.round(g[2]))]!;
			for (let k = 0; k < 3; k++) m.color!.push(v < 0 ? 1 : src.color![v * 3 + k]!);
		}
	}
	addSurfaceQuads(m, iso.indices, smooth);
	return m;
}
