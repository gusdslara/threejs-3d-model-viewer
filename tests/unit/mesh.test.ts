import { describe, expect, test } from 'vitest';
import * as ops from '../../src/lib/core/mesh/edit-ops';
import { fromTriangles, PolyMesh, toRenderBuffers, edgeKey } from '../../src/lib/core/mesh/poly-mesh';
import { createPrimitive, MESH_PRIMITIVES } from '../../src/lib/core/mesh/primitives';
import { edgeLoop, edgeRing, emptySelection, selectAll, selectEdges, selectFaces, selectVerts } from '../../src/lib/core/mesh/selection';

/** Euler e arestas: 2 faces por aresta com sentidos opostos em malha fechada. */
function audit(m: PolyMesh) {
	const dirs = new Map<string, number>();
	for (const f of m.faces) f.v.forEach((a, i) => {
		const k = a + '>' + f.v[(i + 1) % f.v.length];
		dirs.set(k, (dirs.get(k) ?? 0) + 1);
	});
	let open = 0;
	let bad = 0;
	for (const [k, n] of dirs) {
		const [a, b] = k.split('>');
		if (n > 1) bad++;
		if (!dirs.has(b + '>' + a)) open++;
	}
	for (const f of m.faces) {
		if (f.uv.length !== f.v.length * 2) bad++;
		if (f.v.some((v) => v < 0 || v >= m.vertCount)) bad++;
	}
	return { open, bad, chi: m.vertCount - m.topology().edges.size + m.faces.length };
}
const closed = { open: 0, bad: 0, chi: 2 };
const top = (m: PolyMesh) => m.faces.findIndex((f) => m.faceNormal(f)[1] > 0.9);
const cube = () => createPrimitive('cube');

describe('primitivas', () => {
	for (const { id } of MESH_PRIMITIVES)
		test(id, () => {
			const m = createPrimitive(id);
			const a = audit(m);
			expect(a.bad).toBe(0);
			if (['plane', 'grid', 'circle'].includes(id)) expect(m.faceNormal(m.faces[0]!)[1]).toBeCloseTo(1);
			else {
				expect(a.open).toBe(0);
				expect(a.chi).toBe(id === 'torus' ? 0 : 2);
				expect(m.signedVolume()).toBeGreaterThan(0);
			}
		});
});

describe('operações', () => {
	test('extrude de face mantém o sólido fechado e soma o volume', () => {
		const m = cube();
		const s = ops.extrudeRegion(m, selectFaces(m, [top(m)]));
		for (const v of s.verts) m.pos[v * 3 + 1]! += 1;
		expect(audit(m)).toEqual(closed);
		expect(m.faces.length).toBe(10);
		expect(m.signedVolume()).toBeCloseTo(12);
	});
	test('extrude de plano solto vira caixa fechada', () => {
		const m = createPrimitive('plane');
		const s = ops.extrudeRegion(m, selectAll(m));
		for (const v of s.verts) m.pos[v * 3 + 1]! += 1;
		expect(audit(m)).toEqual(closed);
		expect(m.signedVolume()).toBeCloseTo(4);
	});
	test('extrude individual e inset (região e individual)', () => {
		let m = cube();
		ops.extrudeIndividual(m, selectAll(m), { offset: 0.5 });
		expect(audit(m)).toEqual(closed);
		expect(m.signedVolume()).toBeCloseTo(8 + 6 * 2);
		m = cube();
		const s = ops.insetFaces(m, selectFaces(m, [top(m)]), { thickness: 0.25, depth: 0, individual: false });
		expect(audit(m)).toEqual(closed);
		expect(m.signedVolume()).toBeCloseTo(8);
		const area = Math.hypot(...m.faceNormalRaw(m.faces[[...s.faces][0]!]!));
		expect(area).toBeCloseTo(1.5 * 1.5);
		m = createPrimitive('grid');
		ops.insetFaces(m, selectAll(m), { thickness: 0.02, depth: 0, individual: true });
		expect(audit(m).bad).toBe(0);
	});
	test('bevel: uma aresta, todas, com segmentos, e em vértices', () => {
		const one = cube();
		ops.bevelEdges(one, selectEdges(one, [edgeKey(2, 3)]), { width: 0.2, segments: 1 });
		expect(audit(one)).toEqual(closed);
		expect(one.signedVolume()).toBeCloseTo(8 - 0.2 * 0.2 * 0.5 * 2);
		for (const segments of [1, 3]) {
			const all = cube();
			ops.bevelEdges(all, selectAll(all), { width: 0.2, segments });
			expect(audit(all)).toEqual(closed);
			expect(all.signedVolume()).toBeLessThan(8);
			expect(all.signedVolume()).toBeGreaterThan(7);
		}
		const v = cube();
		ops.bevelEdges(v, selectVerts(v, [0]), { width: 0.5, segments: 1, vertices: true });
		expect(audit(v)).toEqual(closed);
		expect(v.signedVolume()).toBeCloseTo(8 - 0.125 / 6);
		const sphere = createPrimitive('uvsphere', 1, 12);
		ops.bevelEdges(sphere, selectEdges(sphere, edgeLoop(sphere, edgeKey(13, 14))), { width: 0.05, segments: 2 });
		expect(audit(sphere)).toEqual(closed);
	});
	test('loop cut em 1 e 3 cortes, com deslize', () => {
		for (const cuts of [1, 3]) {
			const m = cube();
			const s = ops.loopCut(m, edgeKey(0, 2), { cuts, slide: 0.3 });
			expect(audit(m)).toEqual(closed);
			expect(m.faces.length).toBe(6 + 4 * cuts);
			expect(s.edges.size).toBe(4 * cuts);
			expect(m.signedVolume()).toBeCloseTo(8);
			const heights = new Set([...s.verts].map((v) => m.pos[v * 3 + 2]!.toFixed(4)));
			expect(heights.size).toBe(cuts);
		}
	});
	test('subdividir tudo e só uma face', () => {
		const m = cube();
		ops.subdivide(m, selectAll(m), { cuts: 2, smooth: 0 });
		expect(audit(m)).toEqual(closed);
		expect(m.faces.length).toBe(96);
		const p = cube();
		ops.subdivide(p, selectFaces(p, [top(p)]), { cuts: 1, smooth: 0 });
		expect(audit(p)).toEqual(closed);
		expect(p.faces.length).toBe(9);
	});
	test('bisect corta, apaga um lado e tampa', () => {
		const m = createPrimitive('uvsphere');
		const full = m.signedVolume();
		ops.bisect(m, emptySelection(), { point: [0, 0.03, 0], normal: [0.2, 1, 0.1], clearInner: true, clearOuter: false, fill: true });
		expect(audit(m)).toEqual(closed);
		expect(m.signedVolume()).toBeGreaterThan(full * 0.4);
		expect(m.signedVolume()).toBeLessThan(full * 0.55);
	});
	test('apagar e preencher de volta; ligar duas faces cria túnel', () => {
		const m = cube();
		ops.deleteElements(m, selectFaces(m, [top(m)]), 'faces');
		expect(audit(m).open).toBe(4);
		ops.fillHoles(m, emptySelection());
		expect(audit(m)).toEqual(closed);
		expect(m.signedVolume()).toBeCloseTo(8);
		const t = cube();
		const bottom = t.faces.findIndex((f) => t.faceNormal(f)[1] < -0.9);
		ops.insetFaces(t, selectFaces(t, [top(t), bottom]), { thickness: 0.5, depth: 0, individual: true });
		const inner = t.faces.flatMap((f, i) => (Math.abs(t.faceNormal(f)[1]) > 0.9 && Math.hypot(...t.faceNormalRaw(f)) < 1.01 && f.v.every((v) => Math.abs(t.pos[v * 3]!) < 0.6 && Math.abs(t.pos[v * 3 + 2]!) < 0.6) ? [i] : []));
		expect(inner.length).toBe(2);
		ops.bridgeLoops(t, selectFaces(t, inner), { twist: 0 });
		expect(audit(t)).toEqual({ open: 0, bad: 0, chi: 0 });
		expect(t.signedVolume()).toBeCloseTo(6);
	});
	test('dissolver, mesclar, conectar, triangular e voltar a quads', () => {
		let m = cube();
		ops.subdivide(m, selectAll(m), { cuts: 1, smooth: 0 });
		const up = m.faces.flatMap((f, i) => (m.faceNormal(f)[1] > 0.9 ? [i] : []));
		ops.dissolve(m, selectFaces(m, up), 'face');
		expect(audit(m)).toEqual(closed);
		expect(m.faces.length).toBe(21);
		m = cube();
		ops.mergeVerts(m, selectFaces(m, [top(m)]), 'center');
		expect(audit(m)).toEqual(closed);
		expect(m.vertCount).toBe(5);
		m = cube();
		ops.triangulate(m, selectAll(m));
		expect(m.faces.length).toBe(12);
		ops.trisToQuads(m, selectAll(m), { angle: 40 });
		expect(m.faces.length).toBe(6);
		expect(audit(m)).toEqual(closed);
		const f = m.faces[0]!;
		ops.connectVerts(m, selectVerts(m, [f.v[0]!, f.v[2]!]));
		expect(m.faces.length).toBe(7);
		ops.pokeFaces(m, selectAll(m), { offset: 0.1 });
		expect(audit(m)).toEqual(closed);
	});
	test('normais: recalcular conserta faces viradas', () => {
		const m = createPrimitive('uvsphere');
		ops.flipFaces(m, [1, 5, 40, 41]);
		expect(audit(m).bad).toBeGreaterThan(0);
		ops.recalcNormals(m);
		expect(audit(m)).toEqual(closed);
		expect(m.signedVolume()).toBeGreaterThan(0);
	});
	test('simetrizar, spin e separar partes', () => {
		const m = createPrimitive('uvsphere');
		m.pos[3 * 40]! += 0.3;
		ops.symmetrize(m, 0, true);
		expect(audit(m)).toEqual(closed);
		const p = new PolyMesh();
		p.addVert([1, 0, 0]); p.addVert([1, 1, 0]);
		p.wires.push([0, 1]);
		ops.spin(p, selectAll(p), { axis: 1, angle: 360, steps: 16, rise: 0, center: [0, 0, 0] });
		expect(p.faces.length).toBe(16);
		expect(audit(p).open).toBe(32);
		const two = cube();
		two.append(createPrimitive('icosphere'));
		expect(ops.looseParts(two).length).toBe(2);
	});
	test('laço e anel de arestas', () => {
		const m = createPrimitive('uvsphere', 1, 16);
		expect(edgeLoop(m, edgeKey(17, 18)).length).toBe(16);
		expect(edgeRing(m, edgeKey(17, 18)).edges.length).toBe(7);
		expect(edgeRing(cube(), edgeKey(0, 2)).closed).toBe(true);
	});
	test('cor e pesos acompanham vértices novos', () => {
		const m = cube();
		m.color = new Array(24).fill(0).map((_, i) => (i < 12 ? 0 : 1));
		m.groups.Osso = [0, 0, 0, 0, 1, 1, 1, 1];
		ops.subdivide(m, selectAll(m), { cuts: 1, smooth: 0 });
		expect(m.color!.length).toBe(m.pos.length);
		expect(m.groups.Osso!.length).toBe(m.vertCount);
		expect(m.groups.Osso).toContain(0.5);
	});
	test('triângulos importados soldam e o desenho separa só onde precisa', () => {
		const b = toRenderBuffers(cube());
		expect(b.positions.length / 3).toBe(24);
		const back = fromTriangles({ positions: b.positions, indices: b.indices, uvs: b.uvs });
		expect(audit(back)).toEqual(closed);
		expect(back.vertCount).toBe(8);
	});
});
