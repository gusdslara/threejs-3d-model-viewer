import type { DepthResult } from '$lib/core/domain/neural-jobs';
import { normalizeDepthPercentiles } from '$lib/core/geometry/depth-to-mesh';

export interface DepthMap {
	depth: Float32Array;
	width: number;
	height: number;
	previewDataUrl: string;
}

function makePreviewDataUrl(depth: Float32Array, width: number, height: number): string {
	const canvas = document.createElement('canvas');
	canvas.width = width;
	canvas.height = height;
	const ctx = canvas.getContext('2d');
	if (!ctx) return '';
	const imgData = ctx.createImageData(width, height);
	for (let i = 0; i < width * height; i++) {
		const v = Math.max(0, Math.min(255, Math.round((depth[i] ?? 0) * 255)));
		// Paleta perceptualmente limpa (azul escuro -> ciano -> branco)
		imgData.data[i * 4] = Math.round(v * 0.88);
		imgData.data[i * 4 + 1] = Math.round(v * 0.94);
		imgData.data[i * 4 + 2] = Math.min(255, Math.round(v * 1.05 + 10));
		imgData.data[i * 4 + 3] = 255;
	}
	ctx.putImageData(imgData, 0, 0);
	return canvas.toDataURL('image/png');
}

function resampleDepth(
	src: Float32Array,
	srcW: number,
	srcH: number,
	dstW: number,
	dstH: number
): Float32Array {
	const out = new Float32Array(dstW * dstH);
	for (let y = 0; y < dstH; y++) {
		const sy = (y / Math.max(dstH - 1, 1)) * (srcH - 1);
		const y0 = Math.floor(sy);
		const y1 = Math.min(srcH - 1, y0 + 1);
		const fy = sy - y0;
		for (let x = 0; x < dstW; x++) {
			const sx = (x / Math.max(dstW - 1, 1)) * (srcW - 1);
			const x0 = Math.floor(sx);
			const x1 = Math.min(srcW - 1, x0 + 1);
			const fx = sx - x0;

			const v00 = src[y0 * srcW + x0] ?? 0;
			const v10 = src[y0 * srcW + x1] ?? 0;
			const v01 = src[y1 * srcW + x0] ?? 0;
			const v11 = src[y1 * srcW + x1] ?? 0;

			const top = v00 * (1 - fx) + v10 * fx;
			const bot = v01 * (1 - fx) + v11 * fx;
			out[y * dstW + x] = top * (1 - fy) + bot * fy;
		}
	}
	return out;
}

/** Normaliza a saída do modelo e ajusta para a resolução da malha. */
export function toDepthMap(raw: DepthResult, targetSize: number): DepthMap {
	const normalized = normalizeDepthPercentiles(raw.depth, 0.02, 0.98);
	const aspect = raw.width / Math.max(raw.height, 1);
	const width = aspect >= 1 ? targetSize : Math.max(24, Math.round(targetSize * aspect));
	const height = aspect >= 1 ? Math.max(24, Math.round(targetSize / aspect)) : targetSize;
	const depth = resampleDepth(normalized, raw.width, raw.height, width, height);
	return { depth, width, height, previewDataUrl: makePreviewDataUrl(depth, width, height) };
}
