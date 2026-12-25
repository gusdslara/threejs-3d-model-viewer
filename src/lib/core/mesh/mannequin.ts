import { surfaceNets } from '../geometry/surface-nets';
import { add, dot, len, mul, PolyMesh, sub, type Vec3 } from './poly-mesh';
import { addSurfaceQuads } from './remesh';

/** Uma cápsula de raio variável: ponta, ponta, raio em cada uma. Alturas de 0 a 1. */
type Limb = [Vec3, Vec3, number, number];

const BODY: Limb[] = [
	[[0, 0.92, 0.005], [0, 0.955, 0], 0.052, 0.05],
	[[0, 0.82, 0], [0, 0.9, 0], 0.028, 0.026],
	[[0, 0.72, 0], [0, 0.78, 0], 0.078, 0.07],
	[[0, 0.56, 0], [0, 0.68, 0], 0.07, 0.066]
];
/** Metade de +X; a outra é espelhada. */
const SIDE: Limb[] = [
	[[0.05, 0.79, 0], [0.1, 0.8, 0], 0.048, 0.038],
	[[0.1, 0.8, 0], [0.26, 0.8, 0], 0.036, 0.027],
	[[0.26, 0.8, 0], [0.41, 0.8, 0], 0.028, 0.019],
	[[0.42, 0.8, 0], [0.48, 0.8, 0], 0.024, 0.014],
	[[0.05, 0.54, 0], [0.06, 0.28, 0], 0.062, 0.038],
	[[0.06, 0.28, 0], [0.06, 0.06, 0], 0.039, 0.025],
	[[0.06, 0.028, -0.01], [0.06, 0.022, 0.08], 0.028, 0.02]
];

function capsule(p: Vec3, [a, b, ra, rb]: Limb): number {
	const d = sub(b, a);
	const t = Math.max(0, Math.min(1, dot(sub(p, a), d) / (dot(d, d) || 1)));
	return len(sub(p, add(a, mul(d, t)))) - (ra + (rb - ra) * t);
}

/** Boneco em pose T, na proporção do esqueleto Humanoide: base para esculpir e animar. */
export function createMannequin(height: number, resolution = 110): PolyMesh {
	const n = resolution + 6;
	const cell = 1.04 / resolution;
	const origin: Vec3 = [-cell * (n - 1) / 2, -cell * 3, -cell * (n - 1) / 2];
	const field = new Float32Array(n * n * n).fill(1);
	const soft = 0.022;
	// Longe de uma parte ela não influi: cada uma só percorre a própria vizinhança, e só do lado +X
	const reach = 0.05;
	const first = Math.floor((n - 1) / 2);
	for (const limb of [...BODY, ...SIDE]) {
		const [a, b, ra, rb] = limb;
		const r = Math.max(ra, rb) + reach;
		const lo = [0, 1, 2].map((k) => Math.max(k ? 0 : first, Math.floor((Math.min(a[k]!, b[k]!) - r - origin[k]!) / cell)));
		const hi = [0, 1, 2].map((k) => Math.min(n - 1, Math.ceil((Math.max(a[k]!, b[k]!) + r - origin[k]!) / cell)));
		for (let z = lo[2]!; z <= hi[2]!; z++) for (let y = lo[1]!; y <= hi[1]!; y++) for (let x = lo[0]!; x <= hi[0]!; x++) {
			const i = x + y * n + z * n * n;
			const d = field[i]!;
			// União suave: ombros e quadris se fundem em vez de formar vincos
			const c = capsule([Math.abs(origin[0] + x * cell), origin[1] + y * cell, origin[2] + z * cell], limb);
			const k = Math.max(soft - Math.abs(d - c), 0) / soft;
			field[i] = Math.min(d, c) - (k * k * soft) / 4;
		}
	}
	for (let z = 0; z < n; z++) for (let y = 0; y < n; y++) for (let x = 0; x < n / 2; x++) {
		const row = y * n + z * n * n;
		field[x + row] = field[n - 1 - x + row]!;
	}
	for (let i = 0; i < field.length; i++) field[i]! /= -cell;
	const iso = surfaceNets(field, n);
	const m = new PolyMesh();
	for (let i = 0; i < iso.positions.length; i += 3) {
		const g: Vec3 = [iso.positions[i]!, iso.positions[i + 1]!, iso.positions[i + 2]!];
		m.pos.push(...mul(add(mul(g, cell), origin), height));
	}
	addSurfaceQuads(m, iso.indices, true);
	return m;
}
