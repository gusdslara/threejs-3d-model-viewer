import { computeAutoSkinWeights } from '../lib/core/geometry/rigging';

interface RiggingWorkerRequest {
	positions: Float32Array;
	boneWorldPositions: Array<[number, number, number]>;
	boneParents: number[];
}

self.addEventListener('message', (event: MessageEvent<RiggingWorkerRequest>) => {
	const { positions, boneWorldPositions, boneParents } = event.data;
	const result = computeAutoSkinWeights(positions, boneWorldPositions, boneParents);
	(self as unknown as Worker).postMessage(result, [
		result.skinIndices.buffer,
		result.skinWeights.buffer
	]);
});
