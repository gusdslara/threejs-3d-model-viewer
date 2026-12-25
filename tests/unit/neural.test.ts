import { describe, expect, it } from 'vitest';
import { gaussianNoise, padClipTokens, planarToRgba } from '$lib/core/domain/diffusion';
import { modelsForOutput, toSentence } from '$lib/core/domain/generation';
import { sliceAttention, splitOnnxWeights } from '$lib/core/domain/onnx-graph';
import { keepMainRegions } from '$lib/core/geometry/matte';
import { buildHeightfieldMesh } from '$lib/core/geometry/depth-to-mesh';
import { dropSmallComponents, sealGridBorder, surfaceNets } from '$lib/core/geometry/surface-nets';
import { createGridSampler, samplePointFeatures, tripoToYUp } from '$lib/core/geometry/triplane';

function sphereField(n: number, spheres: Array<[number, number, number, number]>): Float32Array {
	const field = new Float32Array(n ** 3);
	for (let z = 0; z < n; z++)
		for (let y = 0; y < n; y++)
			for (let x = 0; x < n; x++)
				field[x + y * n + z * n * n] = Math.max(
					...spheres.map(([cx, cy, cz, r]) => r - Math.hypot(x - cx, y - cy, z - cz))
				);
	return field;
}

function signedVolume(p: Float32Array, idx: Uint32Array): number {
	let v = 0;
	for (let i = 0; i < idx.length; i += 3) {
		const [a, b, c] = [idx[i]! * 3, idx[i + 1]! * 3, idx[i + 2]! * 3];
		v +=
			(p[a]! * (p[b + 1]! * p[c + 2]! - p[b + 2]! * p[c + 1]!) +
				p[a + 1]! * (p[b + 2]! * p[c]! - p[b]! * p[c + 2]!) +
				p[a + 2]! * (p[b]! * p[c + 1]! - p[b + 1]! * p[c]!)) /
			6;
	}
	return v;
}

/** Fechada = cada aresta dirigida tem exatamente a oposta. */
function openEdges(idx: Uint32Array): number {
	const edges = new Map<string, number>();
	for (let i = 0; i < idx.length; i += 3)
		for (let k = 0; k < 3; k++) {
			const a = idx[i + k]!;
			const b = idx[i + ((k + 1) % 3)]!;
			edges.set(`${a},${b}`, (edges.get(`${a},${b}`) ?? 0) + 1);
		}
	let open = 0;
	for (const [key, count] of edges) {
		const [a, b] = key.split(',');
		if (edges.get(`${b},${a}`) !== count) open++;
	}
	return open;
}

describe('surfaceNets', () => {
	it('extrai uma esfera fechada, com volume certo e normais para fora', () => {
		const s = surfaceNets(sphereField(32, [[15.5, 15.5, 15.5, 9]]), 32);
		expect(openEdges(s.indices)).toBe(0);
		const expected = (4 / 3) * Math.PI * 9 ** 3;
		expect(Math.abs(signedVolume(s.positions, s.indices) / expected - 1)).toBeLessThan(0.03);
	});

	it('fecha a malha quando o volume encosta na borda da grade', () => {
		const field = sphereField(24, [[2, 12, 12, 8]]);
		sealGridBorder(field, 24);
		const s = surfaceNets(field, 24);
		expect(s.indices.length).toBeGreaterThan(0);
		expect(openEdges(s.indices)).toBe(0);
	});

	it('descarta fragmentos soltos e mantém o objeto', () => {
		const s = surfaceNets(sphereField(48, [[20, 20, 20, 14], [43, 43, 43, 1.5]]), 48);
		const cleaned = dropSmallComponents(s);
		expect(cleaned.indices.length).toBeLessThan(s.indices.length);
		expect(Math.max(...cleaned.positions)).toBeLessThan(36);
	});
});

describe('relevo por profundidade', () => {
	it('o topo da malha usa o topo da imagem (v = 0 com flipY = false)', () => {
		const m = buildHeightfieldMesh(new Float32Array(16).fill(0.5), { width: 4, height: 4, depthScale: 1, edgeThreshold: 1 });
		for (let i = 0; i < m.vertexCount; i++) expect(m.uvs[i * 2 + 1]).toBeCloseTo((1 - m.positions[i * 3 + 1]!) / 2, 5);
	});
});

describe('triplano', () => {
	const size = 8;
	const data = Float32Array.from({ length: 3 * 2 * size * size }, (_, i) => Math.sin(i * 1.7));
	const plane = { data, channels: 2, size };

	it('a grade regular dá o mesmo resultado que a amostragem ponto a ponto', () => {
		const n = 5;
		const grid = new Float32Array(n ** 3 * 6);
		createGridSampler(plane, n)(0, n ** 3, grid);
		const points = new Float32Array(n ** 3 * 3);
		for (let i = 0; i < n ** 3; i++) {
			points[i * 3] = ((i % n) / (n - 1)) * 2 - 1;
			points[i * 3 + 1] = ((Math.floor(i / n) % n) / (n - 1)) * 2 - 1;
			points[i * 3 + 2] = (Math.floor(i / (n * n)) / (n - 1)) * 2 - 1;
		}
		samplePointFeatures(plane, points).forEach((v, i) => expect(grid[i]).toBeCloseTo(v, 5));
	});

	it('no centro de um texel devolve o próprio valor (align_corners=false)', () => {
		const at = (t: number): number => ((t + 0.5) / size) * 2 - 1;
		const f = samplePointFeatures(plane, new Float32Array([at(3), at(5), at(1)]));
		expect(f[0]).toBeCloseTo(data[5 * size + 3]!, 5);
		expect(f[2]).toBeCloseTo(data[2 * size * size + 1 * size + 3]!, 5);
		expect(f[4]).toBeCloseTo(data[4 * size * size + 1 * size + 5]!, 5);
	});

	it('troca os eixos: frente +X vira +Z, topo +Z vira +Y', () => {
		const p = new Float32Array([1, 2, 3]);
		tripoToYUp(p);
		expect([...p]).toEqual([2, 3, 1]);
	});
});

describe('difusão', () => {
	it('ruído é determinístico por semente e tem média 0 e desvio 1', () => {
		const a = gaussianNoise(16384, 7);
		expect(gaussianNoise(16384, 7)).toEqual(a);
		expect(gaussianNoise(16384, 8)).not.toEqual(a);
		const mean = a.reduce((s, v) => s + v, 0) / a.length;
		const std = Math.sqrt(a.reduce((s, v) => s + (v - mean) ** 2, 0) / a.length);
		expect(Math.abs(mean)).toBeLessThan(0.03);
		expect(Math.abs(std - 1)).toBeLessThan(0.03);
	});

	it('ajusta tokens para 77 e preserva o token final ao cortar', () => {
		expect([...padClipTokens([1, 2, 9], 0, 5)]).toEqual([1, 2, 9, 0, 0]);
		expect([...padClipTokens([1, 2, 3, 4, 5, 9], 0, 4)]).toEqual([1, 2, 3, 9]);
	});

	it('recusa imagem inválida ou em branco vinda da GPU', () => {
		expect(() => planarToRgba(new Float32Array(12), 2, 2)).toThrow(/em branco/);
		expect(() => planarToRgba(new Float32Array(12).fill(NaN), 2, 2)).toThrow(/inválidos/);
	});
});

describe('recorte e tradução', () => {
	it('remove manchas soltas do recorte e mantém o objeto', () => {
		const alpha = new Uint8Array(400);
		for (let y = 5; y < 15; y++) for (let x = 5; x < 15; x++) alpha[y * 20 + x] = 255;
		alpha[0] = 200;
		alpha[399] = 200;
		const out = keepMainRegions(alpha, 20, 20);
		expect(out[0]).toBe(0);
		expect(out[399]).toBe(0);
		expect(out.filter((v) => v === 255).length).toBe(100);
	});

	it('manda frases completas ao tradutor', () => {
		expect(toSentence(' um robô azul ')).toBe('Um robô azul.');
		expect(toSentence('Um robô!')).toBe('Um robô!');
	});
});

describe('pesos fora do grafo ONNX', () => {
	const varint = (v: number): number[] => (v < 128 ? [v] : [(v % 128) | 128, ...varint(Math.floor(v / 128))]);
	const block = (id: number, body: number[]): number[] => [...varint(id * 8 + 2), ...varint(body.length), ...body];
	const text = (s: string): number[] => [...new TextEncoder().encode(s)];
	const weights = Array.from({ length: 8000 }, (_, i) => (i * 7) % 251);
	const small = [1, 2, 3, 4];
	const tensor = (name: string, raw: number[]): number[] => [8, 100, 16, 1, ...block(8, text(name)), ...block(9, raw)];
	const node = block(1, block(4, text('MatMul')));
	const model = Uint8Array.from([
		8, 8,
		...block(7, [...node, ...block(5, tensor('grande', weights)), ...block(5, tensor('pequeno', small))]),
		...block(8, [16, 17])
	]);

	it('aponta para os bytes certos do arquivo original e mantém o resto', () => {
		const { graph, externalBytes } = splitOnnxWeights(model, 'weights');
		expect(externalBytes).toBe(8000);
		expect(graph.length).toBeLessThan(400);
		const asText = new TextDecoder('latin1').decode(graph);
		const offset = Number(/offset\x12.(\d+)/.exec(asText)?.[1]);
		expect(/length\x12.(\d+)/.exec(asText)?.[1]).toBe('8000');
		expect([...model.subarray(offset, offset + 8000)]).toEqual(weights);
		expect(asText).toContain('MatMul');
		expect(asText).toContain('pequeno');
	});

	it('fatia só a atenção escolhida e preserva o nome do resultado', () => {
		const op = (type: string, inputs: string[], output: string): number[] =>
			block(1, [...inputs.flatMap((i) => block(1, text(i))), ...block(2, text(output)), ...block(4, text(type))]);
		const attention = (n: string): number[] => [
			...op('MatMul', ['q', 'k'], `${n}/s`),
			...op('Softmax', [`${n}/s`], `${n}/w`),
			...op('MatMul', [`${n}/w`, 'v'], `${n}/out`)
		];
		const source = Uint8Array.from(block(7, [...attention('/attn1'), ...attention('/attn2')]));
		const { graph, sliced } = sliceAttention(source, 4, (name) => name.startsWith('/attn1'));
		const asText = new TextDecoder('latin1').decode(graph);
		expect(sliced).toBe(1);
		expect(asText.match(/Softmax/g)).toHaveLength(5);
		expect(asText).not.toContain('/attn1/s\x12');
		expect(asText).toContain('/attn1/out');
		expect(asText).toContain('/attn2/s');
	});

	it('recusa arquivo cortado', () => {
		expect(() => splitOnnxWeights(model.subarray(0, 500), 'weights')).toThrow(/ONNX/);
	});
});

describe('catálogo', () => {
	it('cena usa só modelos de profundidade; objeto oferece o TripoSR', () => {
		expect(modelsForOutput('scene').every((m) => m.task === 'image-to-depth')).toBe(true);
		expect(modelsForOutput('mesh').some((m) => m.id === 'triposr')).toBe(true);
	});
});
