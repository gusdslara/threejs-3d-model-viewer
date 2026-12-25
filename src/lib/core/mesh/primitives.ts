import { add, mul, norm, PolyMesh, type Vec3 } from './poly-mesh';

export type MeshPrimitive =
	| 'cube' | 'plane' | 'grid' | 'circle' | 'uvsphere' | 'icosphere' | 'cylinder' | 'cone' | 'torus';

export const MESH_PRIMITIVES: readonly { id: MeshPrimitive; label: string }[] = [
	{ id: 'cube', label: 'Cubo' },
	{ id: 'plane', label: 'Plano' },
	{ id: 'grid', label: 'Grade' },
	{ id: 'circle', label: 'Círculo' },
	{ id: 'uvsphere', label: 'Esfera' },
	{ id: 'icosphere', label: 'Icosfera' },
	{ id: 'cylinder', label: 'Cilindro' },
	{ id: 'cone', label: 'Cone' },
	{ id: 'torus', label: 'Torus' }
];

function lathe(rings: Vec3[][], closeV: boolean, smooth: boolean): PolyMesh {
	const m = new PolyMesh();
	const ids = rings.map((ring) => ring.map((p) => m.addVert(p)));
	const seg = Math.max(...rings.map((r) => r.length));
	const rows = closeV ? rings.length : rings.length - 1;
	for (let r = 0; r < rows; r++) {
		const a = ids[r]!;
		const b = ids[(r + 1) % ids.length]!;
		const v0 = r / rows;
		const v1 = (r + 1) / rows;
		for (let s = 0; s < seg; s++) {
			const t = (s + 1) % seg;
			const u0 = s / seg;
			const u1 = (s + 1) / seg;
			if (a.length === 1) m.addFace([a[0]!, b[s]!, b[t]!], { uv: [(u0 + u1) / 2, v0, u0, v1, u1, v1], smooth });
			else if (b.length === 1) m.addFace([a[s]!, b[0]!, a[t]!], { uv: [u0, v0, (u0 + u1) / 2, v1, u1, v0], smooth });
			else m.addFace([a[s]!, b[s]!, b[t]!, a[t]!], { uv: [u0, v0, u0, v1, u1, v1, u1, v0], smooth });
		}
	}
	return m;
}

const ring = (n: number, radius: number, y: number): Vec3[] =>
	Array.from({ length: n }, (_, i) => {
		const a = (i / n) * Math.PI * 2;
		return [Math.sin(a) * radius, y, Math.cos(a) * radius];
	});

const discUv = (n: number, flip = false): number[] =>
	Array.from({ length: n }, (_, i) => {
		const a = ((flip ? -i : i) / n) * Math.PI * 2;
		return [0.5 + Math.sin(a) * 0.5, 0.5 + Math.cos(a) * 0.5];
	}).flat();

/** Quantos segmentos cada primitiva usa por padrão. */
export function createPrimitive(kind: MeshPrimitive, size = 1, segments = 32): PolyMesh {
	const n = Math.max(3, Math.round(segments));
	const m = new PolyMesh();
	switch (kind) {
		case 'plane':
		case 'grid': {
			const cells = kind === 'plane' ? 1 : Math.max(2, Math.round(n / 3));
			for (let j = 0; j <= cells; j++)
				for (let i = 0; i <= cells; i++) m.addVert([(i / cells - 0.5) * 2 * size, 0, (j / cells - 0.5) * 2 * size]);
			for (let j = 0; j < cells; j++)
				for (let i = 0; i < cells; i++) {
					const a = j * (cells + 1) + i;
					const uv = [[i, j], [i, j + 1], [i + 1, j + 1], [i + 1, j]].flatMap(([x, y]) => [x! / cells, 1 - y! / cells]);
					m.addFace([a, a + cells + 1, a + cells + 2, a + 1], { uv });
				}
			return m;
		}
		case 'circle':
			for (const p of ring(n, size, 0)) m.addVert(p);
			m.addFace(Array.from({ length: n }, (_, i) => i), { uv: discUv(n) });
			return m;
		case 'uvsphere': {
			const rows = Math.max(3, Math.round(n / 2));
			const rings: Vec3[][] = [[[0, size, 0]]];
			for (let r = 1; r < rows; r++) {
				const phi = (r / rows) * Math.PI;
				rings.push(ring(n, Math.sin(phi) * size, Math.cos(phi) * size));
			}
			rings.push([[0, -size, 0]]);
			const s = lathe(rings, false, true);
			for (const f of s.faces) for (let i = 1; i < f.uv.length; i += 2) f.uv[i] = 1 - f.uv[i]!;
			return s;
		}
		case 'cylinder':
		case 'cone': {
			const top = kind === 'cone' ? ([[0, size, 0]] as Vec3[]) : ring(n, size, size);
			const s = lathe([top, ring(n, size, -size)], false, false);
			for (const f of s.faces) f.smooth = true;
			const off = top.length;
			if (off > 1) s.addFace(Array.from({ length: n }, (_, i) => i), { uv: discUv(n) });
			s.addFace(Array.from({ length: n }, (_, i) => off + n - 1 - i), { uv: discUv(n, true) });
			return s;
		}
		case 'torus': {
			const tube = Math.max(3, Math.round(n / 2));
			const rings: Vec3[][] = Array.from({ length: tube }, (_, i) => {
				const a = (-i / tube) * Math.PI * 2;
				return ring(n, size + Math.cos(a) * size * 0.3, Math.sin(a) * size * 0.3);
			});
			return lathe(rings, true, true);
		}
		case 'icosphere': {
			const t = (1 + Math.sqrt(5)) / 2;
			const base: Vec3[] = [
				[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t],
				[0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]
			];
			for (const p of base) m.addVert(mul(norm(p), size));
			let tris = [
				[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
				[3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]
			];
			for (let k = 0; k < (n >= 64 ? 4 : n >= 24 ? 2 : 1); k++) {
				const mids = new Map<string, number>();
				const mid = (a: number, b: number): number => {
					const key = Math.min(a, b) + '_' + Math.max(a, b);
					let id = mids.get(key);
					if (id === undefined) mids.set(key, (id = m.addVert(mul(norm(add(m.getVert(a), m.getVert(b))), size))));
					return id;
				};
				tris = tris.flatMap(([a, b, c]) => {
					const [x, y, z] = [mid(a!, b!), mid(b!, c!), mid(c!, a!)];
					return [[a!, x, z], [b!, y, x], [c!, z, y], [x, y, z]];
				});
			}
			for (const v of tris) {
				const uv = v.map((i) => {
					const p = norm(m.getVert(i));
					return [0.5 + Math.atan2(p[0], p[2]) / (Math.PI * 2), 0.5 + Math.asin(p[1]) / Math.PI];
				});
				// Triângulo que cruza a emenda: leva os cantos para o mesmo lado
				if (Math.max(...uv.map((c) => c[0]!)) - Math.min(...uv.map((c) => c[0]!)) > 0.5)
					for (const c of uv) if (c[0]! < 0.5) c[0]! += 1;
				m.addFace(v, { uv: uv.flat(), smooth: true });
			}
			return m;
		}
		case 'cube':
		default: {
			for (const y of [-1, 1]) for (const z of [-1, 1]) for (const x of [-1, 1]) m.addVert([x * size, y * size, z * size]);
			const quads = [[2, 3, 7, 6], [1, 0, 4, 5], [3, 1, 5, 7], [0, 2, 6, 4], [6, 7, 5, 4], [0, 1, 3, 2]];
			quads.forEach((v, i) => {
				// Folga entre as faces para a pintura de uma não vazar na outra
				const g = 0.015;
				const [u0, w0] = [(i % 3) / 3 + g, Math.floor(i / 3) / 2 + g];
				const [u1, w1] = [(i % 3) / 3 + 1 / 3 - g, Math.floor(i / 3) / 2 + 0.5 - g];
				m.addFace(v, { uv: [u0, w0, u1, w0, u1, w1, u0, w1] });
			});
			return m;
		}
	}
}
