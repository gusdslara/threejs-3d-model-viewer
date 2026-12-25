import type { DepthSplatBuffers } from './depth-to-mesh';

/**
 * Serializa splats para o formato binário padrão `.splat` (32 bytes por splat):
 * - position: 3x float32 (12 bytes)
 * - scale: 3x float32 (12 bytes)
 * - rgba: 4x uint8 (4 bytes)
 * - rotation (w, x, y, z): 4x uint8 (4 bytes)
 */
export function encodeDotSplat(splats: DepthSplatBuffers): ArrayBuffer {
	const strideBytes = 32;
	const buf = new ArrayBuffer(splats.count * strideBytes);
	const view = new DataView(buf);
	const u8 = new Uint8Array(buf);

	for (let i = 0; i < splats.count; i++) {
		const o = i * strideBytes;
		view.setFloat32(o + 0, splats.positions[i * 3] ?? 0, true);
		view.setFloat32(o + 4, splats.positions[i * 3 + 1] ?? 0, true);
		view.setFloat32(o + 8, splats.positions[i * 3 + 2] ?? 0, true);

		view.setFloat32(o + 12, splats.scales[i * 3] ?? 0.02, true);
		view.setFloat32(o + 16, splats.scales[i * 3 + 1] ?? 0.02, true);
		view.setFloat32(o + 20, splats.scales[i * 3 + 2] ?? 0.02, true);

		u8[o + 24] = splats.colors[i * 4] ?? 255;
		u8[o + 25] = splats.colors[i * 4 + 1] ?? 255;
		u8[o + 26] = splats.colors[i * 4 + 2] ?? 255;
		u8[o + 27] = splats.colors[i * 4 + 3] ?? 255;

		u8[o + 28] = splats.rotations[i * 4] ?? 255;
		u8[o + 29] = splats.rotations[i * 4 + 1] ?? 128;
		u8[o + 30] = splats.rotations[i * 4 + 2] ?? 128;
		u8[o + 31] = splats.rotations[i * 4 + 3] ?? 128;
	}
	return buf;
}

/**
 * Decodifica o formato binário padrão `.splat` (32 bytes por splat).
 */
export function decodeDotSplat(buffer: ArrayBuffer): DepthSplatBuffers {
	const strideBytes = 32;
	const count = Math.floor(buffer.byteLength / strideBytes);
	const view = new DataView(buffer);
	const u8 = new Uint8Array(buffer);

	const positions = new Float32Array(count * 3);
	const scales = new Float32Array(count * 3);
	const colors = new Uint8Array(count * 4);
	const rotations = new Uint8Array(count * 4);

	for (let i = 0; i < count; i++) {
		const o = i * strideBytes;
		positions[i * 3] = view.getFloat32(o + 0, true);
		positions[i * 3 + 1] = view.getFloat32(o + 4, true);
		positions[i * 3 + 2] = view.getFloat32(o + 8, true);

		scales[i * 3] = view.getFloat32(o + 12, true);
		scales[i * 3 + 1] = view.getFloat32(o + 16, true);
		scales[i * 3 + 2] = view.getFloat32(o + 20, true);

		colors[i * 4] = u8[o + 24] ?? 255;
		colors[i * 4 + 1] = u8[o + 25] ?? 255;
		colors[i * 4 + 2] = u8[o + 26] ?? 255;
		colors[i * 4 + 3] = u8[o + 27] ?? 255;

		rotations[i * 4] = u8[o + 28] ?? 255;
		rotations[i * 4 + 1] = u8[o + 29] ?? 128;
		rotations[i * 4 + 2] = u8[o + 30] ?? 128;
		rotations[i * 4 + 3] = u8[o + 31] ?? 128;
	}

	return { positions, colors, scales, rotations, count };
}

/**
 * Serializa splats ou nuvem de pontos em `.ply` ASCII compatível com visualizadores 3D.
 */
export function encodePlyPoints(positions: Float32Array, colors?: Uint8Array): string {
	const count = Math.floor(positions.length / 3);
	const hasColors = Boolean(colors && colors.length >= count * 4);
	const header = [
		'ply',
		'format ascii 1.0',
		`element vertex ${count}`,
		'property float x',
		'property float y',
		'property float z',
		...(hasColors
			? ['property uchar red', 'property uchar green', 'property uchar blue']
			: []),
		'end_header'
	].join('\n');

	const lines = [header];
	for (let i = 0; i < count; i++) {
		const x = (positions[i * 3] ?? 0).toFixed(5);
		const y = (positions[i * 3 + 1] ?? 0).toFixed(5);
		const z = (positions[i * 3 + 2] ?? 0).toFixed(5);
		if (hasColors && colors) {
			lines.push(`${x} ${y} ${z} ${colors[i * 4] ?? 200} ${colors[i * 4 + 1] ?? 200} ${colors[i * 4 + 2] ?? 200}`);
		} else {
			lines.push(`${x} ${y} ${z}`);
		}
	}
	return lines.join('\n') + '\n';
}
