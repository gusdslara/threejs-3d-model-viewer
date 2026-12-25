export type RigPresetKind = 'humanoid' | 'arm' | 'quadruped';

export interface BoneSpec {
	name: string;
	parent: number; // -1 para raiz
	position: [number, number, number];
}

export interface AutoSkinResult {
	skinIndices: Uint16Array; // 4 influências por vértice
	skinWeights: Float32Array; // 4 pesos normalizados por vértice (soma = 1)
}

export function createRigPreset(preset: RigPresetKind, height = 2.0): BoneSpec[] {
	const s = height / 2;
	if (preset === 'arm') {
		return [
			{ name: 'Root', parent: -1, position: [0, 0, 0] },
			{ name: 'UpperArm', parent: 0, position: [0, 0.7 * s, 0] },
			{ name: 'Forearm', parent: 1, position: [0, 0.7 * s, 0] },
			{ name: 'Hand', parent: 2, position: [0, 0.6 * s, 0] }
		];
	}
	if (preset === 'quadruped') {
		return [
			{ name: 'Pelvis', parent: -1, position: [0, 0.9 * s, 0] },
			{ name: 'Spine', parent: 0, position: [0, 0.1 * s, 0.7 * s] },
			{ name: 'Neck', parent: 1, position: [0, 0.3 * s, 0.5 * s] },
			{ name: 'Head', parent: 2, position: [0, 0.2 * s, 0.3 * s] },
			{ name: 'Tail', parent: 0, position: [0, 0.1 * s, -0.6 * s] }
		];
	}
	// humanoid
	return [
		{ name: 'Hips', parent: -1, position: [0, 0.95 * s, 0] },
		{ name: 'Spine', parent: 0, position: [0, 0.35 * s, 0] },
		{ name: 'Chest', parent: 1, position: [0, 0.35 * s, 0] },
		{ name: 'Head', parent: 2, position: [0, 0.3 * s, 0] },
		{ name: 'LeftArm', parent: 2, position: [-0.35 * s, 0.1 * s, 0] },
		{ name: 'RightArm', parent: 2, position: [0.35 * s, 0.1 * s, 0] },
		{ name: 'LeftLeg', parent: 0, position: [-0.18 * s, -0.55 * s, 0] },
		{ name: 'RightLeg', parent: 0, position: [0.18 * s, -0.55 * s, 0] }
	];
}

function distToSegmentSq(
	px: number,
	py: number,
	pz: number,
	ax: number,
	ay: number,
	az: number,
	bx: number,
	by: number,
	bz: number
): number {
	const abx = bx - ax;
	const aby = by - ay;
	const abz = bz - az;
	const apx = px - ax;
	const apy = py - ay;
	const apz = pz - az;
	const abLenSq = abx * abx + aby * aby + abz * abz;
	const t = abLenSq > 1e-8 ? Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / abLenSq)) : 0;
	const cx = ax + abx * t - px;
	const cy = ay + aby * t - py;
	const cz = az + abz * t - pz;
	return cx * cx + cy * cy + cz * cz;
}

/**
 * Calcula pesos automáticos de skinning (inverso de distância ao quadrado até cada segmento de osso),
 * mantendo as 4 maiores influências e normalizando para soma 1.0 por vértice.
 */
export function computeAutoSkinWeights(
	positions: Float32Array,
	boneWorldPositions: Array<[number, number, number]>,
	boneParents: number[]
): AutoSkinResult {
	const vertexCount = Math.floor(positions.length / 3);
	const boneCount = boneWorldPositions.length;
	const skinIndices = new Uint16Array(vertexCount * 4);
	const skinWeights = new Float32Array(vertexCount * 4);

	if (boneCount === 0) return { skinIndices, skinWeights };

	for (let v = 0; v < vertexCount; v++) {
		const px = positions[v * 3] ?? 0;
		const py = positions[v * 3 + 1] ?? 0;
		const pz = positions[v * 3 + 2] ?? 0;

		const weights: Array<{ idx: number; w: number }> = [];
		for (let b = 0; b < boneCount; b++) {
			const cur = boneWorldPositions[b] ?? [0, 0, 0];
			const pIdx = boneParents[b] ?? -1;
			const par = pIdx >= 0 ? (boneWorldPositions[pIdx] ?? cur) : cur;
			const d2 = distToSegmentSq(px, py, pz, par[0], par[1], par[2], cur[0], cur[1], cur[2]);
			const w = 1 / (d2 + 0.015);
			weights.push({ idx: b, w });
		}

		weights.sort((a, b) => b.w - a.w);
		const top = weights.slice(0, 4);
		const sum = top.reduce((acc, item) => acc + item.w, 0) || 1;

		for (let k = 0; k < 4; k++) {
			const item = top[k];
			skinIndices[v * 4 + k] = item ? item.idx : 0;
			skinWeights[v * 4 + k] = item ? item.w / sum : 0;
		}
	}

	return { skinIndices, skinWeights };
}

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
