/**
 * Converte um peso de skinning [0..1] para cor RGB heatmap (azul -> ciano -> verde -> amarelo -> vermelho).
 */
export function weightToHeatmapRgb(w: number): [number, number, number] {
	const t = Math.max(0, Math.min(1, w));
	if (t < 0.25) {
		const k = t / 0.25;
		return [0, k, 1];
	}
	if (t < 0.5) {
		const k = (t - 0.25) / 0.25;
		return [0, 1, 1 - k];
	}
	if (t < 0.75) {
		const k = (t - 0.5) / 0.25;
		return [k, 1, 0];
	}
	const k = (t - 0.75) / 0.25;
	return [1, 1 - k, 0];
}
