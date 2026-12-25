/** Metade da aresta do cubo que o TripoSR reconstrói. */
export const TRIPOSR_RADIUS = 0.87;
/** Densidade que separa dentro de fora no TripoSR. */
export const TRIPOSR_THRESHOLD = 25;

export interface Triplane {
	/** [3, channels, size, size] */
	data: Float32Array;
	channels: number;
	size: number;
}

/** Amostra bilinear de um plano (equivale a grid_sample com align_corners=false e borda zero). */
function samplePlane(
	plane: Triplane,
	planeIndex: number,
	u: number,
	v: number,
	out: Float32Array,
	offset: number
): void {
	const { data, channels, size } = plane;
	const px = ((u + 1) * size - 1) / 2;
	const py = ((v + 1) * size - 1) / 2;
	const x0 = Math.floor(px);
	const y0 = Math.floor(py);
	const fx = px - x0;
	const fy = py - y0;
	out.fill(0, offset, offset + channels);
	for (let k = 0; k < 4; k++) {
		const x = x0 + (k & 1);
		const y = y0 + (k >> 1);
		if (x < 0 || y < 0 || x >= size || y >= size) continue;
		const w = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy);
		let src = planeIndex * channels * size * size + y * size + x;
		for (let c = 0; c < channels; c++) {
			out[offset + c] = (out[offset + c] ?? 0) + w * (data[src] ?? 0);
			src += size * size;
		}
	}
}

/** Features de pontos arbitrários (xyz em [-1..1]): planos XY, XZ e YZ concatenados. */
export function samplePointFeatures(plane: Triplane, points: Float32Array): Float32Array {
	const count = points.length / 3;
	const c = plane.channels;
	const out = new Float32Array(count * c * 3);
	for (let i = 0; i < count; i++) {
		const x = points[i * 3] ?? 0;
		const y = points[i * 3 + 1] ?? 0;
		const z = points[i * 3 + 2] ?? 0;
		samplePlane(plane, 0, x, y, out, i * c * 3);
		samplePlane(plane, 1, x, z, out, i * c * 3 + c);
		samplePlane(plane, 2, y, z, out, i * c * 3 + c * 2);
	}
	return out;
}

/**
 * Prepara a leitura de uma grade regular n³: como os pontos são alinhados aos eixos,
 * cada plano é reamostrado uma vez só e as features viram simples cópias.
 */
export function createGridSampler(
	plane: Triplane,
	n: number
): (start: number, count: number, out: Float32Array) => void {
	const c = plane.channels;
	const planes = [0, 1, 2].map((p) => {
		const table = new Float32Array(n * n * c);
		for (let v = 0; v < n; v++) {
			for (let u = 0; u < n; u++) {
				samplePlane(plane, p, (u / (n - 1)) * 2 - 1, (v / (n - 1)) * 2 - 1, table, (v * n + u) * c);
			}
		}
		return table;
	}) as [Float32Array, Float32Array, Float32Array];

	return (start, count, out) => {
		for (let i = 0; i < count; i++) {
			const g = start + i;
			const x = g % n;
			const y = Math.floor(g / n) % n;
			const z = Math.floor(g / (n * n));
			const o = i * c * 3;
			const xy = (y * n + x) * c;
			const xz = (z * n + x) * c;
			const yz = (z * n + y) * c;
			for (let k = 0; k < c; k++) {
				out[o + k] = planes[0][xy + k] ?? 0;
				out[o + c + k] = planes[1][xz + k] ?? 0;
				out[o + c * 2 + k] = planes[2][yz + k] ?? 0;
			}
		}
	};
}

/** Eixos do TripoSR (frente +X, topo +Z) para os do app (frente +Z, topo +Y). */
export function tripoToYUp(positions: Float32Array): void {
	for (let i = 0; i < positions.length; i += 3) {
		const x = positions[i] ?? 0;
		const y = positions[i + 1] ?? 0;
		const z = positions[i + 2] ?? 0;
		positions[i] = y;
		positions[i + 1] = z;
		positions[i + 2] = x;
	}
}
