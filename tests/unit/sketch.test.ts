import { describe, expect, test } from 'vitest';
import { MultiTap } from '../../src/lib/core/editor/multi-tap';
import { createMannequin } from '../../src/lib/core/mesh/mannequin';
import { applyModifier, createModifier } from '../../src/lib/core/mesh/modifiers';
import { dot, sub, type PolyMesh, type Vec3 } from '../../src/lib/core/mesh/poly-mesh';
import { crossesItself, curvePath, extrudeOutline, facingSide, fromPlane, latheProfile, planeOf, simplifyPath, toPlane, tubePath, type Vec2, type ViewSide } from '../../src/lib/core/mesh/sketch';

const closedSolid = (m: PolyMesh) => [...m.topology().edges.values()].every((e) => e.faces.length === 2);
const L: Vec2[] = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 3], [0, 3]];

describe('desenhar forma', () => {
	test('os planos batem com o lado de quem olha', () => {
		for (const s of ['front', 'back', 'right', 'left', 'top', 'bottom'] as ViewSide[]) {
			const p = planeOf(s, [1, 2, 3]);
			expect(facingSide(p.n)).toBe(s);
			expect(toPlane(p, fromPlane(p, [0.3, -2]))).toEqual([expect.closeTo(0.3), expect.closeTo(-2)]);
		}
		expect(facingSide([1, 1, 1])).toBeNull();
	});

	test('contorno côncavo vira sólido fechado com o volume certo, em qualquer sentido e vista', () => {
		for (const side of ['front', 'right', 'top'] as ViewSide[]) for (const pts of [L, [...L].reverse()]) {
			const m = extrudeOutline(pts, planeOf(side), 0.5);
			expect(closedSolid(m)).toBe(true);
			expect(m.signedVolume()).toBeCloseTo(2, 5);
		}
		expect(extrudeOutline(L, planeOf('front'), 0).faces).toHaveLength(1);
	});

	test('contorno que cruza ele mesmo é recusado com explicação', () => {
		const bow: Vec2[] = [[0, 0], [1, 1], [1, 0], [0, 1]];
		expect(crossesItself(bow)).toBe(true);
		expect(() => extrudeOutline(bow, planeOf('front'), 1)).toThrow(/cruza/);
		expect(() => extrudeOutline(L.slice(0, 2), planeOf('front'), 1)).toThrow(/três/);
	});

	test('meia forma espelhada fecha sem parede no meio', () => {
		const half = extrudeOutline([[0, 0], [1, 0], [0.5, 2], [0, 2]], planeOf('front'), 0.4);
		const mod = createModifier('mirror', 'm');
		const full = applyModifier(half, mod);
		expect(closedSolid(full)).toBe(true);
		expect(full.signedVolume()).toBeCloseTo(half.signedVolume() * 2, 5);
		expect(full.faces.some((f) => f.v.every((v) => Math.abs(full.pos[v * 3]!) < 1e-6))).toBe(false);
	});

	test('torno: cilindro com volume e normais para fora; ponta no eixo vira cone', () => {
		const m = latheProfile([[1, 0], [1, 2]], planeOf('front'), 96, false, 'both');
		expect(closedSolid(m)).toBe(true);
		expect(m.signedVolume()).toBeCloseTo(Math.PI * 2, 1);
		const open = latheProfile([[1, 0], [1, 2]], planeOf('front'), 16, false, 'bottom');
		expect(open.faces.filter((f) => f.v.length === 16)).toHaveLength(1);
		expect(closedSolid(latheProfile([[0, 2], [1, 0]], planeOf('front'), 24, false, 'both'))).toBe(true);
		expect(() => latheProfile([[0, 0], [0, 1]], planeOf('front'), 8, false, 'both')).toThrow(/linha do meio/);
	});

	test('tubo mantém o raio nas dobras e fecha as pontas', () => {
		const path: Vec2[] = [[0, 0], [2, 0], [2, 2]];
		const m = tubePath(path, planeOf('front'), 0.1, 12, false);
		expect(closedSolid(m)).toBe(true);
		expect(m.signedVolume()).toBeGreaterThan(0);
		for (let v = 0; v < 12; v++) expect(Math.hypot(m.pos[v * 3 + 1]!, m.pos[v * 3 + 2]!)).toBeCloseTo(0.1, 5);
		expect(closedSolid(tubePath([[0, 0], [2, 0], [2, 2], [0, 2]], planeOf('front'), 0.1, 8, true))).toBe(true);
	});

	test('traço à mão livre fica com poucos pontos; a curva passa por todos eles', () => {
		const line = Array.from({ length: 200 }, (_, i): Vec2 => [i / 100, Math.abs(i - 100) / 100]);
		expect(simplifyPath(line, 0.01)).toHaveLength(3);
		const curved = curvePath(L, 4, true);
		expect(curved).toHaveLength(L.length * 4);
		for (const p of L) expect(curved.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-9)).toBe(true);
	});
});

test('boneco base é uma peça só, fechada, simétrica e com a altura pedida', () => {
	const m = createMannequin(1.8, 90);
	const { min, max } = m.bounds();
	expect(max[1] - min[1]).toBeGreaterThan(1.7);
	expect(max[1] - min[1]).toBeLessThan(1.95);
	expect(min[1]).toBeCloseTo(0, 1);
	expect(Math.abs(max[0] + min[0])).toBeLessThan(1e-3);
	expect(closedSolid(m)).toBe(true);
	const out = m.faces.filter((f) => {
		const c = m.faceCenter(f);
		return c[1] > 1.72 && dot(m.faceNormal(f), sub(c, [0, 1.68, 0] as Vec3)) > 0;
	});
	expect(out.length).toBeGreaterThan(20);
	const seen = new Set([0]);
	const around = new Map<number, number[]>();
	for (const f of m.faces) for (const v of f.v) around.set(v, [...(around.get(v) ?? []), ...f.v]);
	for (const v of seen) for (const w of around.get(v)!) seen.add(w);
	expect(seen.size).toBe(m.vertCount);
});

describe('toque com vários dedos', () => {
	const run = (steps: (t: MultiTap) => void, at = 200) => {
		const t = new MultiTap();
		t.press(1, 0, 0, 0);
		t.press(2, 50, 0, 20);
		steps(t);
		t.release(1, at - 10);
		return t.release(2, at);
	};
	test('conta os dedos de um toque curto', () => {
		expect(run(() => undefined)).toBe(2);
		expect(run((t) => { t.press(3, 90, 0, 30); t.release(3, 100); })).toBe(3);
	});
	test('pinça, demora e um dedo só não contam', () => {
		expect(run((t) => t.move(2, 90, 0))).toBe(0);
		expect(run(() => undefined, 900)).toBe(0);
		const t = new MultiTap();
		t.press(1, 0, 0, 0);
		expect(t.release(1, 50)).toBe(0);
	});
});
