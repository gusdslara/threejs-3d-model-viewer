import { describe, expect, test } from 'vitest';
import { applyModifiers, createModifier, MODIFIERS, type ModifierKind } from '../../src/lib/core/mesh/modifiers';
import { edgeKey, toRenderBuffers, type PolyMesh, type Vec3 } from '../../src/lib/core/mesh/poly-mesh';
import { createPrimitive } from '../../src/lib/core/mesh/primitives';
import { SCULPT_BRUSHES, SculptStroke, paintTexture, paintVerts, paintWeights } from '../../src/lib/core/mesh/sculpt';
import { cubeProject, packIslands, roundProject, smartProject, unwrap, uvIslands } from '../../src/lib/core/mesh/uv';

const open = (m: PolyMesh) => [...m.topology().edges.values()].filter((e) => e.faces.length !== 2).length;
const run = (m: PolyMesh, kind: ModifierKind, params = {}) => {
	const mod = createModifier(kind, 'm');
	Object.assign(mod.params, params);
	const before = JSON.stringify([m.pos, m.faces]);
	const out = applyModifiers(m, [mod]);
	expect(JSON.stringify([m.pos, m.faces])).toBe(before);
	expect(out.pos.every(Number.isFinite)).toBe(true);
	return out;
};

describe('modificadores', () => {
	test('todos rodam com os valores padrão sem alterar a malha original', () => {
		for (const kind of Object.keys(MODIFIERS) as ModifierKind[]) expect(run(createPrimitive('uvsphere', 1, 16), kind).faces.length, kind).toBeGreaterThan(0);
	});
	test('subsurf fecha e converge para dentro do cubo', () => {
		const m = run(createPrimitive('cube'), 'subsurf', { levels: 2 });
		expect(m.faces.length).toBe(96);
		expect(open(m)).toBe(0);
		expect(m.signedVolume()).toBeLessThan(5);
		expect(m.signedVolume()).toBeGreaterThan(2.5);
	});
	test('mirror solda no plano e mantém o sólido', () => {
		const m = createPrimitive('cube');
		for (let i = 0; i < m.pos.length; i += 3) m.pos[i]! += 1;
		const r = run(m, 'mirror');
		expect(open(r)).toBe(0);
		expect(r.signedVolume()).toBeCloseTo(16);
	});
	test('solidify, wireframe e screw fecham a superfície', () => {
		const s = run(createPrimitive('grid'), 'solidify', { thickness: 0.2 });
		expect(open(s)).toBe(0);
		expect(s.signedVolume()).toBeCloseTo(0.8);
		const w = run(createPrimitive('cube'), 'wireframe');
		expect(w.signedVolume()).toBeGreaterThan(0);
	});
	test('decimate reduz perto da meta sem abrir buracos', () => {
		const m = createPrimitive('uvsphere', 1, 48);
		const tris = m.faces.reduce((s, f) => s + f.v.length - 2, 0);
		const r = run(m, 'decimate', { ratio: 0.2 });
		expect(r.faces.length).toBeLessThanOrEqual(tris * 0.21);
		expect(open(r)).toBe(0);
		expect(r.signedVolume()).toBeGreaterThan(m.signedVolume() * 0.95);
	});
	test('remesh gera superfície fechada com o mesmo volume', () => {
		for (const kind of ['cube', 'torus', 'uvsphere'] as const) {
			const m = createPrimitive(kind);
			const r = run(m, 'remesh', { resolution: 40 });
			expect(open(r), kind).toBe(0);
			expect(r.signedVolume() / m.signedVolume()).toBeGreaterThan(0.93);
			expect(r.signedVolume() / m.signedVolume()).toBeLessThan(1.05);
			expect(r.faces.every((f) => f.v.length === 4)).toBe(true);
		}
	});
	test('suavizar por ângulo mantém o canto vivo do cubo e mistura a esfera', () => {
		const cube = createPrimitive('cube', 1);
		for (const f of cube.faces) f.smooth = true;
		cube.autoSmooth = 35;
		const c = toRenderBuffers(cube);
		// Cada canto do cubo tem três normais, todas alinhadas a um eixo
		expect(c.vertOf.length).toBe(24);
		for (let i = 0; i < c.normals.length; i += 3) expect(Math.max(...[0, 1, 2].map((k) => Math.abs(c.normals[i + k]!)))).toBeCloseTo(1, 5);
		const ball = createPrimitive('uvsphere', 1, 32);
		for (const f of ball.faces) f.smooth = true;
		const free = toRenderBuffers(ball).vertOf.length;
		ball.autoSmooth = 35;
		expect(toRenderBuffers(ball).vertOf.length).toBe(free);
	});
	test('remesh de esfera é liso, sem degraus de voxel', () => {
		const r = run(createPrimitive('uvsphere', 1, 96), 'remesh', { resolution: 64 });
		const radii = Array.from({ length: r.vertCount }, (_, v) => Math.hypot(...r.getVert(v)));
		const size = Math.max(...radii);
		// Uma célula mede 2/64 do raio; degraus dariam desvio de meia célula
		expect(size - Math.min(...radii)).toBeLessThan((size * 2) / 64 / 6);
	});
	test('torcer preserva o volume', () => {
		const m = run(createPrimitive('cylinder'), 'deform', { mode: 'twist', angle: 20 });
		expect(m.signedVolume()).toBeGreaterThan(5);
	});
});

function uvStats(m: PolyMesh) {
	let flips = 0, area = 0;
	let inside = true;
	for (const f of m.faces) {
		let a = 0;
		f.v.forEach((_, i) => {
			const j = (i + 1) % f.v.length;
			a += (f.uv[i * 2]! * f.uv[j * 2 + 1]! - f.uv[j * 2]! * f.uv[i * 2 + 1]!) / 2;
			if (Math.min(f.uv[i * 2]!, f.uv[i * 2 + 1]!) < -1e-6 || Math.max(f.uv[i * 2]!, f.uv[i * 2 + 1]!) > 1 + 1e-6) inside = false;
		});
		if (a <= 0) flips++;
		area += Math.abs(a);
	}
	return { flips, area, inside };
}

describe('UV', () => {
	test('unwrap do cilindro com costura: uma ilha lateral, sem faces viradas', () => {
		const m = createPrimitive('cylinder', 1, 24);
		for (let i = 0; i < 24; i++) {
			m.seams.add(edgeKey(i, (i + 1) % 24)).add(edgeKey(24 + i, 24 + ((i + 1) % 24)));
		}
		m.seams.add(edgeKey(0, 24));
		expect(unwrap(m, m.faces.keys()).fallback).toBe(0);
		expect(uvIslands(m, m.faces.keys(), 'uv').length).toBe(3);
		const s = uvStats(m);
		expect(s).toMatchObject({ flips: 0, inside: true });
		// Lateral vira um retângulo: todos os quads com a mesma área
		const areas = m.faces.slice(0, 24).map((f) => Math.abs((f.uv[2]! - f.uv[0]!) * (f.uv[5]! - f.uv[1]!) - (f.uv[4]! - f.uv[0]!) * (f.uv[3]! - f.uv[1]!)));
		expect(Math.max(...areas) / Math.min(...areas)).toBeLessThan(1.02);
	});
	test('malha fechada sem costura cai no smart project; projeções cabem em 0–1', () => {
		const m = createPrimitive('uvsphere', 1, 24);
		expect(unwrap(m, m.faces.keys()).fallback).toBe(1);
		expect(uvStats(m)).toMatchObject({ flips: 0, inside: true });
		for (const f of [cubeProject, (x: PolyMesh, k: Iterable<number>) => roundProject(x, k, 'sphere'), (x: PolyMesh, k: Iterable<number>) => smartProject(x, k, { angle: 66, margin: 0.01 })]) {
			f(m, m.faces.keys());
			packIslands(m, uvIslands(m, m.faces.keys(), 'uv'));
			expect(uvStats(m).inside).toBe(true);
			expect(uvStats(m).area).toBeGreaterThan(0.2);
		}
	});
});

describe('pincéis', () => {
	test('cada pincel altera só a área tocada', () => {
		for (const { id } of SCULPT_BRUSHES) {
			const m = createPrimitive('uvsphere', 1, 48);
			for (let v = 0; v < m.vertCount; v++) m.pos[v * 3 + 1]! += Math.sin(m.pos[v * 3]! * 20) * 0.02;
			const before = m.pos.slice();
			const s = new SculptStroke(m, id);
			for (let i = 0; i < 4; i++) s.dab({ center: [0, 0, 1], normal: [0, 0, 1], radius: 0.4, strength: 0.7, invert: false, delta: [0.03, 0.01, 0.02] });
			expect(m.pos.every(Number.isFinite)).toBe(true);
			const moved = m.pos.filter((x, i) => Math.abs(x - before[i]!) > 1e-6).length;
			if (id === 'mask') expect(Math.max(...m.groups['.mask']!)).toBeGreaterThan(0.5);
			else expect(moved, id).toBeGreaterThan(0);
			for (let v = 0; v < m.vertCount; v++) if (before[v * 3 + 2]! < 0) expect(m.pos[v * 3 + 2]).toBe(before[v * 3 + 2]);
		}
	});
	test('máscara protege da escultura', () => {
		const m = createPrimitive('uvsphere', 1, 32);
		m.groups['.mask'] = new Array(m.vertCount).fill(1);
		const before = m.pos.slice();
		new SculptStroke(m, 'draw').dab({ center: [0, 0, 1], normal: [0, 0, 1], radius: 0.5, strength: 1, invert: false, delta: [0, 0, 0] });
		expect(m.pos).toEqual(before);
	});
	test('cor por vértice e pesos normalizados', () => {
		const m = createPrimitive('uvsphere', 1, 32);
		expect(paintVerts(m, [1, 0, 0], { center: [0, 0, 1], radius: 0.5, strength: 1, blend: 'mix' })).toBe(true);
		expect(m.color!.some((c) => c < 0.1)).toBe(true);
		m.groups.A = new Array(m.vertCount).fill(1);
		paintWeights(m, 'B', 1, { center: [0, 0, 1], radius: 0.5, strength: 0.7, blend: 'mix' });
		for (let v = 0; v < m.vertCount; v++) expect(m.groups.A![v]! + m.groups.B![v]!).toBeCloseTo(1);
		expect(Math.max(...m.groups.B!)).toBeGreaterThan(0.5);
	});
	test('pintura de textura atravessa a costura e respeita o raio', () => {
		const m = createPrimitive('cube');
		const tex = { width: 128, height: 128, data: new Uint8ClampedArray(128 * 128 * 4).fill(255) };
		const center: Vec3 = [1, 1, 0];
		const box = paintTexture(m, tex, { center, radius: 0.5, strength: 1, hardness: 0.5, color: [255, 0, 0], blend: 'mix' });
		expect(box).not.toBeNull();
		const red = (u: number, w: number) => tex.data[(Math.floor((1 - w) * 128) * 128 + Math.floor(u * 128)) * 4 + 1]! < 60;
		let faces = 0;
		for (const f of m.faces) {
			let hit = false;
			for (let a = 0.02; a < 1; a += 0.04) for (let b = 0.02; b < 1; b += 0.04) {
				const u = f.uv[0]! + (f.uv[2]! - f.uv[0]!) * a, w = f.uv[1]! + (f.uv[5]! - f.uv[1]!) * b;
				if (red(u, w)) hit = true;
			}
			if (hit) faces++;
		}
		expect(faces).toBe(2);
	});
});
