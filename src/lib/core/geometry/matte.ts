/**
 * Zera no recorte as manchas soltas, mantendo as regiões com pelo menos `minRatio` da maior.
 * Sem isso, um ponto perdido no fundo muda o enquadramento do objeto e vira geometria.
 */
export function keepMainRegions(alpha: Uint8Array, width: number, height: number, minRatio = 0.05): Uint8Array {
	const labels = new Int32Array(width * height);
	const sizes = [0];
	const stack: number[] = [];
	for (let start = 0; start < alpha.length; start++) {
		if ((alpha[start] ?? 0) < 24 || labels[start]) continue;
		const label = sizes.length;
		let size = 0;
		labels[start] = label;
		stack.push(start);
		for (let i = stack.pop(); i !== undefined; i = stack.pop()) {
			size++;
			const x = i % width;
			const near = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width];
			for (const j of near) {
				if (j < 0 || j >= alpha.length || labels[j] || (alpha[j] ?? 0) < 24) continue;
				labels[j] = label;
				stack.push(j);
			}
		}
		sizes.push(size);
	}
	const minimum = sizes.reduce((a, b) => Math.max(a, b), 0) * minRatio;
	return alpha.map((a, i) => ((sizes[labels[i] ?? 0] ?? 0) >= minimum && labels[i] ? a : 0));
}
