export interface IsoSurface {
	/** Posições em coordenadas de grade [0..n-1] */
	positions: Float32Array;
	indices: Uint32Array;
}

/**
 * Naive Surface Nets: extrai a superfície field = 0 de uma grade n³ (positivo = dentro).
 * Índice da grade: x + y*n + z*n². Faces saem com a normal para fora.
 */
export function surfaceNets(field: Float32Array, n: number): IsoSurface {
	if (field.length !== n * n * n) throw new Error(`Campo com ${field.length} valores, esperado ${n ** 3}`);
	const strideY = n;
	const strideZ = n * n;
	const at = (i: number): number => field[i] ?? -1;
	const cellVertex = new Int32Array(field.length).fill(-1);
	const positions: number[] = [];
	const indices: number[] = [];

	const corner = new Float64Array(8);
	for (let z = 0; z < n - 1; z++) {
		for (let y = 0; y < n - 1; y++) {
			for (let x = 0; x < n - 1; x++) {
				const base = x + y * strideY + z * strideZ;
				let inside = 0;
				for (let c = 0; c < 8; c++) {
					const v = at(base + (c & 1) + ((c >> 1) & 1) * strideY + ((c >> 2) & 1) * strideZ);
					corner[c] = v;
					if (v > 0) inside++;
				}
				if (inside === 0 || inside === 8) continue;

				let sx = 0;
				let sy = 0;
				let sz = 0;
				let hits = 0;
				for (let c = 0; c < 8; c++) {
					for (let axis = 0; axis < 3; axis++) {
						const bit = 1 << axis;
						if (c & bit) continue;
						const a = corner[c] ?? 0;
						const b = corner[c | bit] ?? 0;
						if (a > 0 === b > 0) continue;
						const t = a / (a - b);
						sx += (c & 1) + (axis === 0 ? t : 0);
						sy += ((c >> 1) & 1) + (axis === 1 ? t : 0);
						sz += ((c >> 2) & 1) + (axis === 2 ? t : 0);
						hits++;
					}
				}
				cellVertex[base] = positions.length / 3;
				positions.push(x + sx / hits, y + sy / hits, z + sz / hits);
			}
		}
	}

	const quad = (a: number, b: number, c: number, d: number, flip: boolean): void => {
		const va = cellVertex[a] ?? -1;
		const vb = cellVertex[b] ?? -1;
		const vc = cellVertex[c] ?? -1;
		const vd = cellVertex[d] ?? -1;
		if (flip) indices.push(va, vc, vb, va, vd, vc);
		else indices.push(va, vb, vc, va, vc, vd);
	};

	for (let z = 1; z < n - 1; z++) {
		for (let y = 1; y < n - 1; y++) {
			for (let x = 1; x < n - 1; x++) {
				const i = x + y * strideY + z * strideZ;
				const inside = at(i) > 0;
				if (inside !== at(i + 1) > 0) {
					quad(i - strideY - strideZ, i - strideZ, i, i - strideY, !inside);
				}
				if (inside !== at(i + strideY) > 0) {
					quad(i - strideZ - 1, i - 1, i, i - strideZ, !inside);
				}
				if (inside !== at(i + strideZ) > 0) {
					quad(i - 1 - strideY, i - strideY, i, i - 1, !inside);
				}
			}
		}
	}

	return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

/** Marca a borda da grade como "fora", para a malha sempre sair fechada. */
export function sealGridBorder(field: Float32Array, n: number): void {
	const last = n - 1;
	for (let z = 0; z < n; z++) {
		for (let y = 0; y < n; y++) {
			for (let x = 0; x < n; x++) {
				// Dois níveis: as faces só são emitidas a partir do índice 1
				if (x <= 1 || y <= 1 || z <= 1 || x >= last - 1 || y >= last - 1 || z >= last - 1) {
					const i = x + y * n + z * n * n;
					field[i] = Math.min(field[i] ?? -1, -1e-3);
				}
			}
		}
	}
}

/** Remove fragmentos soltos com menos de `minRatio` dos triângulos do maior pedaço. */
export function dropSmallComponents(surface: IsoSurface, minRatio = 0.02): IsoSurface {
	const vertexCount = surface.positions.length / 3;
	const parent = new Int32Array(vertexCount);
	for (let i = 0; i < vertexCount; i++) parent[i] = i;
	const find = (start: number): number => {
		let i = start;
		while (parent[i] !== i) {
			parent[i] = parent[parent[i] ?? i] ?? i;
			i = parent[i] ?? i;
		}
		return i;
	};
	const { indices, positions } = surface;
	for (let i = 0; i < indices.length; i += 3) {
		const a = find(indices[i] ?? 0);
		parent[find(indices[i + 1] ?? 0)] = a;
		parent[find(indices[i + 2] ?? 0)] = a;
	}
	const faces = new Int32Array(vertexCount);
	let largest = 0;
	for (let i = 0; i < indices.length; i += 3) {
		const root = find(indices[i] ?? 0);
		const total = (faces[root] ?? 0) + 1;
		faces[root] = total;
		if (total > largest) largest = total;
	}

	const remap = new Int32Array(vertexCount).fill(-1);
	const keptPositions: number[] = [];
	const keptIndices: number[] = [];
	for (let i = 0; i < indices.length; i += 3) {
		if ((faces[find(indices[i] ?? 0)] ?? 0) < largest * minRatio) continue;
		for (let k = 0; k < 3; k++) {
			const old = indices[i + k] ?? 0;
			if (remap[old] === -1) {
				remap[old] = keptPositions.length / 3;
				keptPositions.push(positions[old * 3] ?? 0, positions[old * 3 + 1] ?? 0, positions[old * 3 + 2] ?? 0);
			}
			keptIndices.push(remap[old] ?? 0);
		}
	}
	return { positions: new Float32Array(keptPositions), indices: new Uint32Array(keptIndices) };
}
