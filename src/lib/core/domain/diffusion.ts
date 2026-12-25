/** Ruído gaussiano determinístico: a mesma semente gera sempre a mesma imagem. */
export function gaussianNoise(count: number, seed: number): Float32Array {
	let state = seed >>> 0;
	const random = (): number => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const out = new Float32Array(count);
	for (let i = 0; i < count; i += 2) {
		const r = Math.sqrt(-2 * Math.log(1 - random()));
		const theta = 2 * Math.PI * random();
		out[i] = r * Math.cos(theta);
		if (i + 1 < count) out[i + 1] = r * Math.sin(theta);
	}
	return out;
}

/** Sigma do passo t=999 (betas scaled_linear 0.00085–0.012), usado pelos modelos de 1 passo. */
export const SIGMA_MAX = 14.6146;

/** Ajusta os tokens CLIP para 77 posições, preservando o token final. */
export function padClipTokens(ids: readonly number[], padId: number, length = 77): Int32Array {
	const out = new Int32Array(length).fill(padId);
	const kept = ids.slice(0, length);
	const last = ids[ids.length - 1];
	if (ids.length > length && last !== undefined) kept[length - 1] = last;
	out.set(kept);
	return out;
}

/** RGB planar [-1..1] para RGBA. Lança erro se a GPU devolveu imagem inválida (NaN ou cor única). */
export function planarToRgba(data: ArrayLike<number>, width: number, height: number): Uint8ClampedArray<ArrayBuffer> {
	const size = width * height;
	const out = new Uint8ClampedArray(size * 4);
	let min = Infinity;
	let max = -Infinity;
	for (let i = 0; i < size; i++) {
		for (let c = 0; c < 3; c++) {
			const v = data[c * size + i] ?? 0;
			if (!Number.isFinite(v)) throw new Error('A imagem gerada saiu com valores inválidos.');
			if (v < min) min = v;
			if (v > max) max = v;
			out[i * 4 + c] = (v / 2 + 0.5) * 255;
		}
		out[i * 4 + 3] = 255;
	}
	if (max - min < 0.02) throw new Error('A imagem gerada saiu em branco.');
	return out;
}
