export interface DepthToMeshOptions {
	width: number;
	height: number;
	depthScale: number;
	edgeThreshold: number;
	invert?: boolean;
	aspect?: number;
	mode?: 'heightfield' | 'perspective';
	fovDeg?: number;
}

export interface DepthMeshBuffers {
	positions: Float32Array;
	normals: Float32Array;
	uvs: Float32Array;
	indices: Uint16Array | Uint32Array;
	vertexCount: number;
	triangleCount: number;
}

export interface DepthSplatBuffers {
	positions: Float32Array;
	colors: Uint8Array; // RGBA 4 bytes por splat
	scales: Float32Array; // 3 floats por splat
	rotations: Uint8Array; // quaternion uint8 (xyzw)
	count: number;
}

/**
 * Estima um mapa de profundidade relativo [0..1] a partir da luminância RGBA
 * (modo instantâneo offline quando nenhum modelo neural ONNX foi baixado).
 */
export function computeLuminanceDepth(rgba: Uint8ClampedArray, width: number, height: number): Float32Array {
	const count = width * height;
	const depth = new Float32Array(count);
	for (let i = 0; i < count; i++) {
		const r = (rgba[i * 4] ?? 0) / 255;
		const g = (rgba[i * 4 + 1] ?? 0) / 255;
		const b = (rgba[i * 4 + 2] ?? 0) / 255;
		const a = (rgba[i * 4 + 3] ?? 255) / 255;
		const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
		depth[i] = lum * a;
	}
	return normalizeDepthPercentiles(depth, 0.02, 0.98);
}

/**
 * Normalização robusta por percentis (ex.: p2–p98) para evitar que outliers achatem a cena.
 */
export function normalizeDepthPercentiles(
	depth: Float32Array,
	pLow = 0.02,
	pHigh = 0.98
): Float32Array {
	if (depth.length === 0) return new Float32Array(0);
	const sampleStep = Math.max(1, Math.floor(depth.length / 4096));
	const samples: number[] = [];
	for (let i = 0; i < depth.length; i += sampleStep) {
		samples.push(depth[i] ?? 0);
	}
	samples.sort((a, b) => a - b);
	const lo = samples[Math.floor(samples.length * pLow)] ?? 0;
	const hi = samples[Math.min(samples.length - 1, Math.floor(samples.length * pHigh))] ?? 1;
	const span = hi - lo || 1;
	const out = new Float32Array(depth.length);
	for (let i = 0; i < depth.length; i++) {
		const v = ((depth[i] ?? 0) - lo) / span;
		out[i] = v < 0 ? 0 : v > 1 ? 1 : v;
	}
	return out;
}

/**
 * Joint Bilateral Filter simplificado guiado por luminância RGB para suavizar ruído
 * preservando bordas nítidas de objetos.
 */
export function jointBilateralFilter(
	depth: Float32Array,
	rgba: Uint8ClampedArray,
	width: number,
	height: number,
	radius = 2,
	sigmaSpatial = 1.6,
	sigmaRange = 0.12
): Float32Array {
	const out = new Float32Array(depth.length);
	const invS2 = 1 / (2 * sigmaSpatial * sigmaSpatial);
	const invR2 = 1 / (2 * sigmaRange * sigmaRange);

	const lumAt = (x: number, y: number): number => {
		const i = (y * width + x) * 4;
		return (
			(0.2126 * (rgba[i] ?? 0) + 0.7152 * (rgba[i + 1] ?? 0) + 0.0722 * (rgba[i + 2] ?? 0)) / 255
		);
	};

	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const cIdx = y * width + x;
			const cLum = lumAt(x, y);
			let sumW = 0;
			let sumV = 0;
			for (let dy = -radius; dy <= radius; dy++) {
				const ny = y + dy;
				if (ny < 0 || ny >= height) continue;
				for (let dx = -radius; dx <= radius; dx++) {
					const nx = x + dx;
					if (nx < 0 || nx >= width) continue;
					const nLum = lumAt(nx, ny);
					const dSpace2 = dx * dx + dy * dy;
					const dRange = nLum - cLum;
					const w = Math.exp(-dSpace2 * invS2 - dRange * dRange * invR2);
					sumW += w;
					sumV += w * (depth[ny * width + nx] ?? 0);
				}
			}
			out[cIdx] = sumW > 0 ? sumV / sumW : (depth[cIdx] ?? 0);
		}
	}
	return out;
}

/**
 * Converte um depth map normalizado [0..1] (heightfield ou perspectiva pinhole) em malha 3D indexada,
 * removendo arestas esticadas em descontinuidades e compactando vértices órfãos.
 */
export function buildHeightfieldMesh(
	depth: Float32Array,
	options: DepthToMeshOptions
): DepthMeshBuffers {
	const {
		width,
		height,
		depthScale,
		edgeThreshold,
		invert = false,
		mode = 'heightfield',
		fovDeg = 52
	} = options;
	const aspect = options.aspect ?? width / height;

	if (depth.length !== width * height) {
		throw new Error(`Tamanho de depth (${depth.length}) incompatível com ${width}x${height}`);
	}

	const rawIndices: number[] = [];
	const used = new Uint8Array(width * height);

	const sample = (x: number, y: number): number => {
		const v = depth[y * width + x] ?? 0;
		return invert ? 1 - v : v;
	};

	const passesEdge = (a: number, b: number, c: number): boolean => {
		const da = invert ? 1 - (depth[a] ?? 0) : (depth[a] ?? 0);
		const db = invert ? 1 - (depth[b] ?? 0) : (depth[b] ?? 0);
		const dc = invert ? 1 - (depth[c] ?? 0) : (depth[c] ?? 0);
		const maxDiff = Math.max(Math.abs(da - db), Math.abs(db - dc), Math.abs(dc - da));
		return maxDiff <= edgeThreshold;
	};

	for (let y = 0; y < height - 1; y++) {
		for (let x = 0; x < width - 1; x++) {
			const i0 = y * width + x;
			const i1 = i0 + 1;
			const i2 = i0 + width;
			const i3 = i2 + 1;

			if (passesEdge(i0, i2, i1)) {
				rawIndices.push(i0, i2, i1);
				used[i0] = used[i2] = used[i1] = 1;
			}
			if (passesEdge(i1, i2, i3)) {
				rawIndices.push(i1, i2, i3);
				used[i1] = used[i2] = used[i3] = 1;
			}
		}
	}

	const remap = new Int32Array(width * height).fill(-1);
	let vertexCount = 0;
	for (let i = 0; i < used.length; i++) {
		if (used[i]) {
			remap[i] = vertexCount++;
		}
	}

	const positions = new Float32Array(vertexCount * 3);
	const normals = new Float32Array(vertexCount * 3);
	const uvs = new Float32Array(vertexCount * 2);

	const tanHalfFov = Math.tan((fovDeg * Math.PI) / 360);
	const zNear = 1.2;

	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const oldIdx = y * width + x;
			const newIdx = remap[oldIdx] ?? -1;
			if (newIdx === -1) continue;

			const u = width > 1 ? x / (width - 1) : 0;
			const v = height > 1 ? y / (height - 1) : 0;
			const d = sample(x, y);

			if (mode === 'perspective') {
				const zDist = zNear + (1 - d) * Math.max(depthScale, 0.1) * 1.4;
				const nx = (u - 0.5) * 2 * aspect * tanHalfFov;
				const ny = (0.5 - v) * 2 * tanHalfFov;
				positions[newIdx * 3] = nx * zDist;
				positions[newIdx * 3 + 1] = ny * zDist;
				positions[newIdx * 3 + 2] = -zDist + zNear + depthScale * 0.5;
			} else {
				positions[newIdx * 3] = (u - 0.5) * aspect * 2;
				positions[newIdx * 3 + 1] = (0.5 - v) * 2;
				positions[newIdx * 3 + 2] = d * depthScale;
			}

			uvs[newIdx * 2] = u;
			uvs[newIdx * 2 + 1] = v; // convenção glTF (textura com flipY = false): v = 0 no topo
		}
	}

	const indices =
		vertexCount <= 65535
			? new Uint16Array(rawIndices.length)
			: new Uint32Array(rawIndices.length);

	for (let i = 0; i < rawIndices.length; i++) {
		indices[i] = remap[rawIndices[i] ?? 0] ?? 0;
	}

	// Normais ponderadas por área pós-corte de descontinuidade
	for (let i = 0; i < indices.length; i += 3) {
		const a = indices[i] ?? 0;
		const b = indices[i + 1] ?? 0;
		const c = indices[i + 2] ?? 0;

		const ax = positions[a * 3] ?? 0;
		const ay = positions[a * 3 + 1] ?? 0;
		const az = positions[a * 3 + 2] ?? 0;
		const bx = (positions[b * 3] ?? 0) - ax;
		const by = (positions[b * 3 + 1] ?? 0) - ay;
		const bz = (positions[b * 3 + 2] ?? 0) - az;
		const cx = (positions[c * 3] ?? 0) - ax;
		const cy = (positions[c * 3 + 1] ?? 0) - ay;
		const cz = (positions[c * 3 + 2] ?? 0) - az;

		const nx = by * cz - bz * cy;
		const ny = bz * cx - bx * cz;
		const nz = bx * cy - by * cx;

		for (const idx of [a, b, c]) {
			normals[idx * 3] = (normals[idx * 3] ?? 0) + nx;
			normals[idx * 3 + 1] = (normals[idx * 3 + 1] ?? 0) + ny;
			normals[idx * 3 + 2] = (normals[idx * 3 + 2] ?? 0) + nz;
		}
	}

	for (let i = 0; i < vertexCount; i++) {
		const x = normals[i * 3] ?? 0;
		const y = normals[i * 3 + 1] ?? 0;
		const z = normals[i * 3 + 2] ?? 0;
		const len = Math.hypot(x, y, z) || 1;
		normals[i * 3] = x / len;
		normals[i * 3 + 1] = y / len;
		normals[i * 3 + 2] = z / len;
	}

	return {
		positions,
		normals,
		uvs,
		indices,
		vertexCount,
		triangleCount: Math.floor(indices.length / 3)
	};
}

/**
 * Converte RGB + Depth em pseudo-Gaussian Splats (nuvem orientada e colorida)
 * sem depender de download multi-GB.
 */
export function buildDepthSplats(
	depth: Float32Array,
	rgba: Uint8ClampedArray,
	width: number,
	height: number,
	depthScale = 1.0,
	stride = 1
): DepthSplatBuffers {
	const outW = Math.ceil(width / stride);
	const outH = Math.ceil(height / stride);
	const count = outW * outH;
	const aspect = width / height;
	const baseScale = Math.max(0.008, (2 * aspect) / Math.max(outW, 1) * 0.85);

	const positions = new Float32Array(count * 3);
	const colors = new Uint8Array(count * 4);
	const scales = new Float32Array(count * 3);
	const rotations = new Uint8Array(count * 4);

	let k = 0;
	for (let y = 0; y < height; y += stride) {
		for (let x = 0; x < width; x += stride) {
			const idx = y * width + x;
			const u = width > 1 ? x / (width - 1) : 0;
			const v = height > 1 ? y / (height - 1) : 0;
			const d = depth[idx] ?? 0;

			positions[k * 3] = (u - 0.5) * aspect * 2;
			positions[k * 3 + 1] = (0.5 - v) * 2;
			positions[k * 3 + 2] = d * depthScale;

			colors[k * 4] = rgba[idx * 4] ?? 200;
			colors[k * 4 + 1] = rgba[idx * 4 + 1] ?? 200;
			colors[k * 4 + 2] = rgba[idx * 4 + 2] ?? 200;
			colors[k * 4 + 3] = rgba[idx * 4 + 3] ?? 255;

			scales[k * 3] = baseScale;
			scales[k * 3 + 1] = baseScale;
			scales[k * 3 + 2] = baseScale * 0.5;

			// Quaternion identidade (0, 0, 0, 1) codificado em uint8 [0..255]
			rotations[k * 4] = 255;
			rotations[k * 4 + 1] = 128;
			rotations[k * 4 + 2] = 128;
			rotations[k * 4 + 3] = 128;
			k++;
		}
	}

	return { positions, colors, scales, rotations, count: k };
}
