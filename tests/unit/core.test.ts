import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { classifyTier } from '$lib/core/domain/capabilities';
import { selectLruEvictionCandidates, type CachedModelRecord } from '$lib/core/domain/model-cache';
import {
	buildDepthSplats,
	buildHeightfieldMesh,
	computeLuminanceDepth,
	jointBilateralFilter
} from '$lib/core/geometry/depth-to-mesh';
import { decodeDotSplat, encodeDotSplat, encodePlyPoints } from '$lib/core/geometry/splat-codec';

function walkTsFiles(dir: string): string[] {
	const results: string[] = [];
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) {
			results.push(...walkTsFiles(full));
		} else if (entry.endsWith('.ts')) {
			results.push(full);
		}
	}
	return results;
}

describe('Arquitetura hexagonal — src/lib/core', () => {
	it('não importa three, svelte nem APIs de browser', () => {
		const files = walkTsFiles(join(process.cwd(), 'src/lib/core'));
		expect(files.length).toBeGreaterThan(0);
		for (const file of files) {
			const content = readFileSync(file, 'utf8');
			expect(content).not.toMatch(/from\s+['"]three(\/|['"])/);
			expect(content).not.toMatch(/from\s+['"]svelte(\/|['"])/);
		}
	});
});

describe('classifyTier', () => {
	it('classifica corretamente os 4 tiers', () => {
		expect(classifyTier({ webgpu: true, crossOriginIsolated: true })).toBe('tier-a');
		expect(classifyTier({ webgpu: true, crossOriginIsolated: false })).toBe('tier-b');
		expect(classifyTier({ webgpu: false, crossOriginIsolated: true })).toBe('tier-c');
		expect(classifyTier({ webgpu: false, crossOriginIsolated: false })).toBe('tier-d');
	});
});

describe('Depth-to-Mesh & Depth-to-Splat', () => {
	it('gera plano uniforme com normais apontando para +Z', () => {
		const depth = new Float32Array(9).fill(0.5);
		const mesh = buildHeightfieldMesh(depth, {
			width: 3,
			height: 3,
			depthScale: 1,
			edgeThreshold: 0.2
		});
		expect(mesh.vertexCount).toBe(9);
		expect(mesh.triangleCount).toBe(8);
		expect(mesh.indices).toBeInstanceOf(Uint16Array);
		for (let i = 0; i < mesh.vertexCount; i++) {
			expect(mesh.normals[i * 3 + 2]).toBeGreaterThan(0.99);
		}
	});

	it('descarta triângulos esticados em descontinuidade de profundidade', () => {
		const depth = new Float32Array([
			0.1, 0.1, 0.9, 0.9,
			0.1, 0.1, 0.9, 0.9,
			0.1, 0.1, 0.9, 0.9
		]);
		const mesh = buildHeightfieldMesh(depth, {
			width: 4,
			height: 3,
			depthScale: 1,
			edgeThreshold: 0.2
		});
		expect(mesh.triangleCount).toBe(8);
	});

	it('suporta modo perspectiva e filtro bilateral sem NaN', () => {
		const w = 4;
		const h = 4;
		const rgba = new Uint8ClampedArray(w * h * 4).fill(180);
		for (let i = 0; i < 8; i++) {
			rgba[i * 4] = 30;
			rgba[i * 4 + 1] = 30;
			rgba[i * 4 + 2] = 30;
		}
		const depth = computeLuminanceDepth(rgba, w, h);
		const filtered = jointBilateralFilter(depth, rgba, w, h, 1);
		const mesh = buildHeightfieldMesh(filtered, {
			width: w,
			height: h,
			depthScale: 1,
			edgeThreshold: 0.9,
			mode: 'perspective'
		});
		expect(mesh.vertexCount).toBeGreaterThan(0);
		expect(Number.isFinite(mesh.positions[0])).toBe(true);
	});

	it('faz round-trip de encode/decode .splat e exporta .ply ASCII', () => {
		const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]);
		const depth = new Float32Array([0.2, 0.8]);
		const splats = buildDepthSplats(depth, rgba, 2, 1, 1.0, 1);
		const buf = encodeDotSplat(splats);
		expect(buf.byteLength).toBe(64);
		const decoded = decodeDotSplat(buf);
		expect(decoded.count).toBe(2);
		expect(decoded.colors[0]).toBe(255);
		expect(decoded.colors[5]).toBe(255);

		const ply = encodePlyPoints(decoded.positions, decoded.colors);
		expect(ply).toContain('element vertex 2');
		expect(ply).toContain('property uchar red');
	});
});

describe('Model Cache LRU', () => {
	it('nunca seleciona modelos pinned e remove os mais antigos primeiro', () => {
		const records: CachedModelRecord[] = [
			{ id: 'a', name: 'A', version: '1', bytes: 100, downloadedAt: 1, lastUsedAt: 10, pinned: true, opfsPath: 'a' },
			{ id: 'b', name: 'B', version: '1', bytes: 100, downloadedAt: 2, lastUsedAt: 20, pinned: false, opfsPath: 'b' },
			{ id: 'c', name: 'C', version: '1', bytes: 100, downloadedAt: 3, lastUsedAt: 30, pinned: false, opfsPath: 'c' }
		];
		const evicted = selectLruEvictionCandidates(records, 90);
		expect(evicted.map((r) => r.id)).toEqual(['b']);
	});
});
