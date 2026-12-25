export type SculptBrushKind = 'inflate' | 'smooth' | 'flatten' | 'pinch';

export interface SculptParams {
	kind: SculptBrushKind;
	center: [number, number, number];
	normal: [number, number, number];
	radius: number;
	strength: number;
}

/**
 * Aplica um stroke de sculpt direto em um buffer de posições (Float32Array),
 * retornando true se algum vértice foi alterado.
 */
export function applySculptBrush(
	positions: Float32Array,
	normals: Float32Array,
	params: SculptParams
): boolean {
	const count = Math.floor(positions.length / 3);
	const r2 = params.radius * params.radius;
	const [cx, cy, cz] = params.center;
	const [nx, ny, nz] = params.normal;

	let changed = false;
	const affected: number[] = [];
	let avgX = 0;
	let avgY = 0;
	let avgZ = 0;

	for (let i = 0; i < count; i++) {
		const dx = (positions[i * 3] ?? 0) - cx;
		const dy = (positions[i * 3 + 1] ?? 0) - cy;
		const dz = (positions[i * 3 + 2] ?? 0) - cz;
		const d2 = dx * dx + dy * dy + dz * dz;
		if (d2 <= r2) {
			affected.push(i);
			avgX += positions[i * 3] ?? 0;
			avgY += positions[i * 3 + 1] ?? 0;
			avgZ += positions[i * 3 + 2] ?? 0;
		}
	}

	if (affected.length === 0) return false;
	avgX /= affected.length;
	avgY /= affected.length;
	avgZ /= affected.length;

	for (const i of affected) {
		const px = positions[i * 3] ?? 0;
		const py = positions[i * 3 + 1] ?? 0;
		const pz = positions[i * 3 + 2] ?? 0;
		const dist = Math.hypot(px - cx, py - cy, pz - cz);
		const t = 1 - dist / params.radius;
		const falloff = t * t * (3 - 2 * t) * params.strength;

		if (params.kind === 'inflate') {
			const vnx = normals[i * 3] ?? nx;
			const vny = normals[i * 3 + 1] ?? ny;
			const vnz = normals[i * 3 + 2] ?? nz;
			positions[i * 3] = px + vnx * falloff * 0.12;
			positions[i * 3 + 1] = py + vny * falloff * 0.12;
			positions[i * 3 + 2] = pz + vnz * falloff * 0.12;
		} else if (params.kind === 'smooth') {
			positions[i * 3] = px + (avgX - px) * falloff * 0.35;
			positions[i * 3 + 1] = py + (avgY - py) * falloff * 0.35;
			positions[i * 3 + 2] = pz + (avgZ - pz) * falloff * 0.35;
		} else if (params.kind === 'flatten') {
			const planeDist = (px - cx) * nx + (py - cy) * ny + (pz - cz) * nz;
			positions[i * 3] = px - nx * planeDist * falloff * 0.5;
			positions[i * 3 + 1] = py - ny * planeDist * falloff * 0.5;
			positions[i * 3 + 2] = pz - nz * planeDist * falloff * 0.5;
		} else if (params.kind === 'pinch') {
			positions[i * 3] = px + (cx - px) * falloff * 0.25;
			positions[i * 3 + 1] = py + (cy - py) * falloff * 0.25;
			positions[i * 3 + 2] = pz + (cz - pz) * falloff * 0.25;
		}
		changed = true;
	}
	return changed;
}

/**
 * Pinta vertex colors dentro do raio do pincel com falloff suave.
 */
export function applyVertexPaintBrush(
	positions: Float32Array,
	colors: Float32Array,
	center: [number, number, number],
	radius: number,
	rgb: [number, number, number],
	opacity: number
): boolean {
	const count = Math.floor(positions.length / 3);
	const r2 = radius * radius;
	const [cx, cy, cz] = center;
	let changed = false;

	for (let i = 0; i < count; i++) {
		const dx = (positions[i * 3] ?? 0) - cx;
		const dy = (positions[i * 3 + 1] ?? 0) - cy;
		const dz = (positions[i * 3 + 2] ?? 0) - cz;
		const d2 = dx * dx + dy * dy + dz * dz;
		if (d2 > r2) continue;
		const dist = Math.sqrt(d2);
		const falloff = (1 - dist / radius) * Math.max(0.05, Math.min(1, opacity));
		colors[i * 3] = (colors[i * 3] ?? 1) * (1 - falloff) + rgb[0] * falloff;
		colors[i * 3 + 1] = (colors[i * 3 + 1] ?? 1) * (1 - falloff) + rgb[1] * falloff;
		colors[i * 3 + 2] = (colors[i * 3 + 2] ?? 1) * (1 - falloff) + rgb[2] * falloff;
		changed = true;
	}
	return changed;
}
