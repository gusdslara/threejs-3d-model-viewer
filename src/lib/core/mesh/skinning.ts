import type { EdBone } from '../editor/document';
import { add, dot, len, mul, sub, type PolyMesh, type Vec3 } from './poly-mesh';

export type RigPreset = 'single' | 'humanoid' | 'quadruped' | 'arm';

export const RIG_PRESETS: readonly { id: RigPreset; label: string }[] = [
	{ id: 'single', label: 'Osso único' },
	{ id: 'humanoid', label: 'Humanoide' },
	{ id: 'quadruped', label: 'Quadrúpede' },
	{ id: 'arm', label: 'Braço' }
];

/** Ossos em proporção da altura (y de 0 a 1); .L fica em +X, como no Blender. */
const side = (list: [string, string | null, Vec3, Vec3][]): [string, string | null, Vec3, Vec3][] =>
	['L', 'R'].flatMap((s) => list.map(([n, p, a, b]): [string, string | null, Vec3, Vec3] => {
		const f = s === 'L' ? 1 : -1;
		return [n + '.' + s, p && (p.startsWith('=') ? p.slice(1) : p + '.' + s), [a[0] * f, a[1], a[2]], [b[0] * f, b[1], b[2]]];
	}));

const PRESETS: Record<RigPreset, [string, string | null, Vec3, Vec3][]> = {
	single: [['Osso', null, [0, 0, 0], [0, 1, 0]]],
	arm: [['Braço', null, [0, 0, 0], [0, 0.42, 0]], ['Antebraço', 'Braço', [0, 0.42, 0], [0, 0.8, 0]], ['Mão', 'Antebraço', [0, 0.8, 0], [0, 1, 0]]],
	humanoid: [
		['Quadril', null, [0, 0.52, 0], [0, 0.6, 0]], ['Coluna', 'Quadril', [0, 0.6, 0], [0, 0.7, 0]], ['Peito', 'Coluna', [0, 0.7, 0], [0, 0.82, 0]],
		['Pescoço', 'Peito', [0, 0.82, 0], [0, 0.87, 0]], ['Cabeça', 'Pescoço', [0, 0.87, 0], [0, 1, 0]],
		...side([
			['Ombro', '=Peito', [0.02, 0.8, 0], [0.1, 0.8, 0]], ['Braço', 'Ombro', [0.1, 0.8, 0], [0.26, 0.8, 0]], ['Antebraço', 'Braço', [0.26, 0.8, 0], [0.41, 0.8, 0]], ['Mão', 'Antebraço', [0.41, 0.8, 0], [0.5, 0.8, 0]],
			['Coxa', '=Quadril', [0.06, 0.52, 0], [0.06, 0.28, 0]], ['Canela', 'Coxa', [0.06, 0.28, 0], [0.06, 0.05, 0]], ['Pé', 'Canela', [0.06, 0.05, 0], [0.06, 0.01, 0.09]]
		])
	],
	quadruped: [
		['Quadril', null, [0, 0.72, -0.35], [0, 0.74, 0]], ['Peito', 'Quadril', [0, 0.74, 0], [0, 0.74, 0.35]], ['Pescoço', 'Peito', [0, 0.74, 0.35], [0, 0.92, 0.5]], ['Cabeça', 'Pescoço', [0, 0.92, 0.5], [0, 0.92, 0.7]], ['Cauda', 'Quadril', [0, 0.72, -0.35], [0, 0.6, -0.65]],
		...side([['PataF', '=Peito', [0.12, 0.7, 0.33], [0.12, 0.36, 0.33]], ['CanelaF', 'PataF', [0.12, 0.36, 0.33], [0.12, 0, 0.35]], ['PataT', '=Quadril', [0.12, 0.7, -0.33], [0.12, 0.36, -0.36]], ['CanelaT', 'PataT', [0.12, 0.36, -0.36], [0.12, 0, -0.33]]])
	]
};

export function presetBones(preset: RigPreset, height: number, width = 0): EdBone[] {
	// Braços acompanham a largura do modelo, para caber em personagens largos ou estreitos
	const wx = preset === 'humanoid' && width > 0 ? width : height;
	const place = (p: Vec3): Vec3 => [p[0] * wx, p[1] * height, p[2] * height];
	return PRESETS[preset].map(([name, parent, head, tail]) => ({ name, parent, head: place(head), tail: place(tail) }));
}

function distanceToBone(p: Vec3, b: EdBone): number {
	const d = sub(b.tail, b.head);
	const t = Math.max(0, Math.min(1, dot(sub(p, b.head), d) / (dot(d, d) || 1)));
	return len(sub(p, add(b.head, mul(d, t))));
}

/** Pesos automáticos: quatro ossos mais próximos, com queda forte e suavização pela superfície. */
export function autoWeights(m: PolyMesh, bones: readonly EdBone[], toBoneSpace: (p: Vec3) => Vec3): void {
	const n = m.vertCount;
	const table = bones.map(() => new Float32Array(n));
	for (let v = 0; v < n; v++) {
		const p = toBoneSpace(m.getVert(v));
		const near = bones.map((b, i) => [1 / (distanceToBone(p, b) ** 4 + 1e-8), i] as const).sort((a, b) => b[0] - a[0]).slice(0, 4);
		const sum = near.reduce((s, x) => s + x[0], 0);
		for (const [w, i] of near) table[i]![v] = w / sum;
	}
	// Suaviza só entre vizinhos próximos: numa aresta longa os dois lados têm ossos diferentes de propósito
	const { min, max } = m.bounds();
	const reach = len(sub(max, min)) * 0.04;
	const edges = [...m.topology().edges.values()].map((e) => ({ a: e.a, b: e.b, k: Math.exp(-((len(sub(m.getVert(e.a), m.getVert(e.b))) / reach) ** 2)) })).filter((e) => e.k > 0.01);
	for (let pass = 0; pass < 3; pass++) {
		const degree = new Float32Array(n).fill(1);
		for (const e of edges) {
			degree[e.a]! += e.k;
			degree[e.b]! += e.k;
		}
		table.forEach((w, i) => {
			const next = w.slice();
			for (const e of edges) {
				next[e.a]! += w[e.b]! * e.k;
				next[e.b]! += w[e.a]! * e.k;
			}
			for (let v = 0; v < n; v++) next[v]! /= degree[v]!;
			table[i] = next;
		});
	}
	const hidden = Object.fromEntries(Object.entries(m.groups).filter(([k]) => k.startsWith('.')));
	m.groups = { ...hidden, ...Object.fromEntries(bones.map((b, i) => [b.name, Array.from(table[i]!)])) };
}
