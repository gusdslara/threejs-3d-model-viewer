/** Modificadores não destrutivos: a malha original nunca muda, cada um gera uma nova. */
import {
	add, cross, dot, edgeKey, edgeVerts, len, lerp3, mul, norm, sub, PolyMesh, triangulateFace,
	type EdgeKey, type Face, type Vec3
} from './poly-mesh';
import { bevelEdges, flipFaces, mergeByDistance, randomizeVerts, recalcNormals, smoothVerts, triangulate } from './edit-ops';
import { selectAll, selectEdges } from './selection';
import { voxelRemesh } from './remesh';

export type ModifierKind =
	| 'subsurf' | 'mirror' | 'array' | 'solidify' | 'bevel' | 'boolean' | 'decimate' | 'remesh' | 'displace' | 'smooth'
	| 'deform' | 'screw' | 'wireframe' | 'weld' | 'triangulate' | 'cast' | 'wave';

export type ParamValue = number | boolean | string;

export type ParamSpec =
	| { key: string; label: string; type: 'number'; default: number; min: number; max: number; step: number }
	| { key: string; label: string; type: 'bool'; default: boolean }
	| { key: string; label: string; type: 'select'; default: string; options: { value: string; label: string }[] }
	| { key: string; label: string; type: 'object'; default: string };

export interface Modifier {
	id: string;
	kind: ModifierKind;
	enabled: boolean;
	params: Record<string, ParamValue>;
}

export type BooleanOp = 'union' | 'difference' | 'intersect';

export interface ModifierContext {
	/** Malha de outro objeto, já no espaço local deste. */
	otherMesh?(id: string): PolyMesh | null;
	boolean?(a: PolyMesh, b: PolyMesh, op: BooleanOp): PolyMesh;
	time?: number;
}

const num = (key: string, label: string, def: number, min: number, max: number, step: number): ParamSpec => ({
	key, label, type: 'number', default: def, min, max, step
});
const flag = (key: string, label: string, def: boolean): ParamSpec => ({ key, label, type: 'bool', default: def });
const choice = (key: string, label: string, def: string, options: [string, string][]): ParamSpec => ({
	key, label, type: 'select', default: def, options: options.map(([value, text]) => ({ value, label: text }))
});
const axis = (def: string): ParamSpec => choice('axis', 'Eixo', def, [['0', 'X'], ['1', 'Y'], ['2', 'Z']]);

export const MODIFIERS: Record<ModifierKind, { label: string; params: ParamSpec[] }> = {
	subsurf: { label: 'Subdivision Surface', params: [num('levels', 'Níveis', 2, 1, 5, 1), choice('type', 'Tipo', 'catmull', [['catmull', 'Catmull-Clark'], ['simple', 'Simples']])] },
	mirror: { label: 'Mirror', params: [flag('x', 'X', true), flag('y', 'Y', false), flag('z', 'Z', false), flag('bisect', 'Cortar no meio', false), num('merge', 'Distância de solda', 0.001, 0, 0.1, 0.001)] },
	array: { label: 'Array', params: [num('count', 'Cópias', 3, 1, 100, 1), num('x', 'Deslocamento X', 1.1, -10, 10, 0.05), num('y', 'Deslocamento Y', 0, -10, 10, 0.05), num('z', 'Deslocamento Z', 0, -10, 10, 0.05), flag('relative', 'Relativo ao tamanho', true), num('rotate', 'Giro em Y (graus)', 0, -180, 180, 1), flag('merge', 'Soldar', false)] },
	solidify: { label: 'Solidify', params: [num('thickness', 'Espessura', 0.1, -2, 2, 0.01), num('offset', 'Desvio', -1, -1, 1, 0.1)] },
	bevel: { label: 'Bevel', params: [num('width', 'Largura', 0.05, 0, 2, 0.01), num('segments', 'Segmentos', 2, 1, 8, 1), num('angle', 'Ângulo mínimo', 30, 0, 180, 1)] },
	boolean: { label: 'Boolean', params: [choice('op', 'Operação', 'difference', [['difference', 'Diferença'], ['union', 'União'], ['intersect', 'Interseção']]), { key: 'target', label: 'Objeto', type: 'object', default: '' }] },
	decimate: { label: 'Decimate', params: [num('ratio', 'Proporção', 0.5, 0.01, 1, 0.01)] },
	remesh: { label: 'Remesh (Voxel)', params: [num('resolution', 'Resolução', 48, 8, 160, 1), flag('smooth', 'Sombreado suave', true)] },
	displace: { label: 'Displace', params: [num('strength', 'Força', 0.2, -3, 3, 0.01), num('scale', 'Escala do ruído', 1.5, 0.05, 20, 0.05), num('detail', 'Detalhe', 3, 1, 6, 1), num('seed', 'Semente', 0, 0, 100, 1)] },
	smooth: { label: 'Smooth', params: [num('factor', 'Fator', 0.5, 0, 1, 0.05), num('repeat', 'Repetir', 5, 1, 50, 1)] },
	deform: { label: 'Simple Deform', params: [choice('mode', 'Modo', 'twist', [['twist', 'Torcer'], ['bend', 'Dobrar'], ['taper', 'Afinar'], ['stretch', 'Esticar']]), axis('1'), num('angle', 'Ângulo', 45, -720, 720, 1), num('factor', 'Fator', 0.5, -3, 3, 0.05)] },
	screw: { label: 'Screw', params: [axis('1'), num('angle', 'Ângulo', 360, -3600, 3600, 5), num('steps', 'Passos', 16, 2, 256, 1), num('rise', 'Avanço', 0, -10, 10, 0.05)] },
	wireframe: { label: 'Wireframe', params: [num('thickness', 'Espessura', 0.04, 0.001, 1, 0.005)] },
	weld: { label: 'Weld', params: [num('distance', 'Distância', 0.001, 0, 1, 0.001)] },
	triangulate: { label: 'Triangulate', params: [] },
	cast: { label: 'Cast', params: [choice('shape', 'Forma', 'sphere', [['sphere', 'Esfera'], ['cylinder', 'Cilindro'], ['cube', 'Cubo']]), num('factor', 'Fator', 0.5, -2, 2, 0.05), num('radius', 'Raio (0 = automático)', 0, 0, 10, 0.05)] },
	wave: { label: 'Wave', params: [num('height', 'Altura', 0.2, -2, 2, 0.01), num('length', 'Comprimento', 1, 0.05, 10, 0.05), num('speed', 'Velocidade', 1, -10, 10, 0.1)] }
};

export function createModifier(kind: ModifierKind, id: string): Modifier {
	return { id, kind, enabled: true, params: Object.fromEntries(MODIFIERS[kind].params.map((p) => [p.key, p.default])) };
}

/** Limite para um valor exagerado não travar a aba. */
export const MAX_FACES = 600_000;

export function applyModifiers(base: PolyMesh, list: readonly Modifier[], ctx: ModifierContext = {}): PolyMesh {
	let m = base;
	for (const mod of list) if (mod.enabled) m = applyModifier(m, mod, ctx);
	if (m !== base && m.autoSmooth !== base.autoSmooth) {
		m.autoSmooth = base.autoSmooth;
	}
	return m;
}

export function applyModifier(src: PolyMesh, mod: Modifier, ctx: ModifierContext = {}): PolyMesh {
	const n = (k: string): number => Number(mod.params[k] ?? 0);
	const on = (k: string): boolean => Boolean(mod.params[k]);
	if (!src.faces.length && mod.kind !== 'screw') return src;
	switch (mod.kind) {
		case 'subsurf': {
			let m = src;
			for (let i = 0; i < n('levels') && m.faces.length * 4 <= MAX_FACES; i++) m = catmullClark(m, mod.params.type === 'simple');
			return m;
		}
		case 'mirror': {
			let m = src.clone();
			(['x', 'y', 'z'] as const).forEach((k, a) => {
				if (!on(k)) return;
				if (on('bisect')) {
					m.faces = m.faces.filter((f) => m.faceCenter(f)[a]! >= -1e-6);
					for (const f of m.faces) for (const v of f.v) if (m.pos[v * 3 + a]! < 0) m.pos[v * 3 + a] = 0;
					m.touch();
					m.compact();
				}
				// Faces inteiras no plano do espelho virariam paredes internas
				m.faces = m.faces.filter((f) => !f.v.every((v) => Math.abs(m.pos[v * 3 + a]!) <= n('merge')));
				m.touch();
				const other = m.clone();
				for (let i = a; i < other.pos.length; i += 3) other.pos[i]! *= -1;
				flipFaces(other, other.faces.keys());
				other.groups = mirrorGroups(other.groups);
				const near: number[] = [];
				for (let v = 0; v < m.vertCount; v++) if (Math.abs(m.pos[v * 3 + a]!) <= n('merge')) near.push(v, v + m.vertCount);
				for (const v of near) (v < m.vertCount ? m : other).pos[(v % m.vertCount) * 3 + a] = 0;
				m.append(other);
				mergeByDistance(m, near, Math.max(n('merge'), 1e-6));
			});
			return m;
		}
		case 'array': {
			const count = Math.min(Math.round(n('count')), Math.floor(MAX_FACES / src.faces.length));
			const { min, max } = src.bounds();
			const step: Vec3 = [n('x'), n('y'), n('z')];
			if (on('relative')) for (let k = 0; k < 3; k++) step[k]! *= max[k]! - min[k]! || 1;
			const m = src.clone();
			const turn = (n('rotate') * Math.PI) / 180;
			for (let i = 1; i < count; i++) {
				const copy = src.clone();
				const [cos, sin] = [Math.cos(turn * i), Math.sin(turn * i)];
				for (let v = 0; v < copy.vertCount; v++) {
					const [x, y, z] = copy.getVert(v);
					copy.setVert(v, [x * cos + z * sin + step[0] * i, y + step[1] * i, z * cos - x * sin + step[2] * i]);
				}
				m.append(copy);
			}
			if (on('merge')) mergeByDistance(m, Array.from({ length: m.vertCount }, (_, i) => i), 1e-3);
			return m;
		}
		case 'solidify':
			return solidify(src, n('thickness'), n('offset'));
		case 'bevel': {
			const m = src.clone();
			const limit = Math.cos((n('angle') * Math.PI) / 180);
			const sharp = [...m.topology().edges].filter(
				([, e]) => e.faces.length === 2 && dot(m.faceNormal(m.faces[e.faces[0]!]!), m.faceNormal(m.faces[e.faces[1]!]!)) < limit
			);
			if (sharp.length && n('width') > 0) bevelEdges(m, selectEdges(m, sharp.map(([k]) => k)), { width: n('width'), segments: n('segments') });
			return m;
		}
		case 'boolean': {
			const other = ctx.otherMesh?.(String(mod.params.target));
			return other && ctx.boolean ? ctx.boolean(src, other, mod.params.op as BooleanOp) : src;
		}
		case 'decimate':
			return decimate(src, n('ratio'));
		case 'remesh':
			return voxelRemesh(src, n('resolution'), on('smooth'));
		case 'displace': {
			const m = src.clone();
			const normals = m.vertNormals();
			for (let v = 0; v < m.vertCount; v++) {
				const p = m.getVert(v);
				const h = fbm(p.map((x) => x * n('scale') + n('seed') * 17.3) as Vec3, n('detail')) * n('strength');
				m.setVert(v, add(p, [normals[v * 3]! * h, normals[v * 3 + 1]! * h, normals[v * 3 + 2]! * h]));
			}
			return m;
		}
		case 'smooth': {
			const m = src.clone();
			smoothVerts(m, Array.from({ length: m.vertCount }, (_, i) => i), { factor: n('factor'), repeat: n('repeat') });
			return m;
		}
		case 'deform':
			return simpleDeform(src, String(mod.params.mode), Number(mod.params.axis) as 0 | 1 | 2, (n('angle') * Math.PI) / 180, n('factor'));
		case 'screw':
			return screw(src, Number(mod.params.axis) as 0 | 1 | 2, (n('angle') * Math.PI) / 180, Math.round(n('steps')), n('rise'));
		case 'wireframe':
			return wireframe(src, n('thickness'));
		case 'weld': {
			const m = src.clone();
			mergeByDistance(m, Array.from({ length: m.vertCount }, (_, i) => i), n('distance'));
			return m;
		}
		case 'triangulate': {
			const m = src.clone();
			triangulate(m, selectAll(m));
			return m;
		}
		case 'cast': {
			const m = src.clone();
			const { min, max } = m.bounds();
			const c = lerp3(min, max, 0.5);
			let r = n('radius');
			if (!r) for (let v = 0; v < m.vertCount; v++) r += len(sub(m.getVert(v), c)) / m.vertCount;
			for (let v = 0; v < m.vertCount; v++) {
				const p = m.getVert(v);
				const d = sub(p, c);
				let target: Vec3;
				if (mod.params.shape === 'cube') target = mul(d, r / (Math.max(...d.map(Math.abs)) || 1));
				else if (mod.params.shape === 'cylinder') {
					const h = Math.hypot(d[0], d[2]) || 1;
					target = [(d[0] / h) * r, d[1], (d[2] / h) * r];
				} else target = mul(norm(d), r);
				m.setVert(v, lerp3(p, add(c, target), n('factor')));
			}
			return m;
		}
		case 'wave': {
			const m = src.clone();
			for (let v = 0; v < m.vertCount; v++) {
				const d = Math.hypot(m.pos[v * 3]!, m.pos[v * 3 + 2]!);
				m.pos[v * 3 + 1]! += Math.sin((d / Math.max(n('length'), 0.01)) * Math.PI * 2 - (ctx.time ?? 0) * n('speed') * Math.PI * 2) * n('height');
			}
			return m;
		}
	}
}

/** Left/Right (e .L/.R) trocam de lado no espelho, como no Blender. */
export function mirrorName(name: string): string {
	const swaps: [RegExp, string][] = [[/Left/, 'Right'], [/Right/, 'Left'], [/([._])L$/, '$1R'], [/([._])R$/, '$1L']];
	for (const [from, to] of swaps) if (from.test(name)) return name.replace(from, to);
	return name;
}

function mirrorGroups(groups: Record<string, number[]>): Record<string, number[]> {
	return Object.fromEntries(Object.entries(groups).map(([k, w]) => [mirrorName(k) in groups ? mirrorName(k) : k, w]));
}

export function catmullClark(src: PolyMesh, simple = false): PolyMesh {
	const topo = src.topology();
	const m = new PolyMesh();
	m.color = src.color ? [] : null;
	const n = src.vertCount;
	const centers = src.faces.map((f) => src.faceCenter(f));
	const names = Object.keys(src.groups);
	const weights: number[][] = names.map(() => []);
	const put = (p: Vec3, from: [number, number][]): number => {
		const id = m.pos.length / 3;
		m.pos.push(p[0], p[1], p[2]);
		if (m.color) for (let k = 0; k < 3; k++) m.color.push(from.reduce((s, [v, w]) => s + src.color![v * 3 + k]! * w, 0));
		names.forEach((g, i) => weights[i]!.push(from.reduce((s, [v, w]) => s + src.groups[g]![v]! * w, 0)));
		return id;
	};
	const rim = (k: EdgeKey): boolean => topo.edges.get(k)!.faces.length !== 2;
	for (let v = 0; v < n; v++) {
		const p = src.getVert(v);
		const edges = topo.vertEdges[v]!;
		const border = edges.filter(rim);
		let q = p;
		if (!simple && border.length === 2) {
			const ends = border.map((k) => {
				const [a, b] = edgeVerts(k);
				return src.getVert(a === v ? b : a);
			});
			q = add(mul(p, 0.75), mul(add(ends[0]!, ends[1]!), 0.125));
		} else if (!simple && !border.length && edges.length > 2) {
			const k = edges.length;
			let f: Vec3 = [0, 0, 0];
			for (const fi of topo.vertFaces[v]!) f = add(f, mul(centers[fi]!, 1 / k));
			let r: Vec3 = [0, 0, 0];
			for (const e of edges) {
				const [a, b] = edgeVerts(e);
				r = add(r, mul(add(src.getVert(a), src.getVert(b)), 0.5 / k));
			}
			q = mul(add(add(f, mul(r, 2)), mul(p, k - 3)), 1 / k);
		}
		put(q, [[v, 1]]);
	}
	const mids = new Map<EdgeKey, number>();
	for (const [k, e] of topo.edges) {
		let p = lerp3(src.getVert(e.a), src.getVert(e.b), 0.5);
		if (!simple && e.faces.length === 2) p = add(mul(p, 0.5), mul(add(centers[e.faces[0]!]!, centers[e.faces[1]!]!), 0.25));
		mids.set(k, put(p, [[e.a, 0.5], [e.b, 0.5]]));
		if (src.seams.has(k)) m.seams.add(edgeKey(e.a, mids.get(k)!)).add(edgeKey(e.b, mids.get(k)!));
	}
	src.faces.forEach((f, fi) => {
		const c = f.v.length;
		const center = put(centers[fi]!, f.v.map((v) => [v, 1 / c]));
		let cu = 0;
		let cw = 0;
		for (let i = 0; i < c; i++) {
			cu += f.uv[i * 2]! / c;
			cw += f.uv[i * 2 + 1]! / c;
		}
		const mid = (i: number): [number, number] => {
			const a = ((i + c) % c) * 2;
			const b = ((i + 1) % c) * 2;
			return [(f.uv[a]! + f.uv[b]!) / 2, (f.uv[a + 1]! + f.uv[b + 1]!) / 2];
		};
		f.v.forEach((v, i) => {
			const prev = f.v[(i + c - 1) % c]!;
			const next = f.v[(i + 1) % c]!;
			m.faces.push({
				v: [v, mids.get(edgeKey(v, next))!, center, mids.get(edgeKey(prev, v))!],
				uv: [f.uv[i * 2]!, f.uv[i * 2 + 1]!, ...mid(i), cu, cw, ...mid(i - 1)],
				mat: f.mat,
				smooth: simple ? f.smooth : true
			});
		});
	});
	names.forEach((g, i) => (m.groups[g] = weights[i]!));
	return m;
}

function solidify(src: PolyMesh, thickness: number, offset: number): PolyMesh {
	const m = src.clone();
	const normals = src.vertNormals();
	const inner = src.clone();
	const move = (t: PolyMesh, d: number): void => {
		for (let i = 0; i < t.pos.length; i++) t.pos[i]! += normals[i]! * d;
	};
	move(m, (thickness * (offset + 1)) / 2);
	move(inner, (thickness * (offset - 1)) / 2);
	flipFaces(inner, inner.faces.keys());
	const base = m.append(inner);
	for (const e of src.topology().edges.values()) {
		if (e.faces.length !== 1) continue;
		const f = src.faces[e.faces[0]!]!;
		const [a, b] = f.v[(f.v.indexOf(e.a) + 1) % f.v.length] === e.b ? [e.a, e.b] : [e.b, e.a];
		m.addFace([b, a, a + base, b + base], { mat: f.mat, smooth: false });
	}
	if (thickness < 0) flipFaces(m, m.faces.keys());
	m.touch();
	return m;
}

function wireframe(src: PolyMesh, thickness: number): PolyMesh {
	const m = new PolyMesh();
	const h = thickness / 2;
	const normals = src.vertNormals();
	for (const e of src.topology().edges.values()) {
		const a = src.getVert(e.a);
		const b = src.getVert(e.b);
		const d = norm(sub(b, a));
		let up = norm(add([normals[e.a * 3]!, normals[e.a * 3 + 1]!, normals[e.a * 3 + 2]!], [normals[e.b * 3]!, normals[e.b * 3 + 1]!, normals[e.b * 3 + 2]!]));
		if (len(cross(d, up)) < 1e-3) up = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
		const s = norm(cross(d, up));
		const t = cross(s, d);
		const id = m.vertCount;
		// As barras avançam meia espessura para fechar os cantos
		for (const p of [sub(a, mul(d, h)), add(b, mul(d, h))])
			for (const [x, y] of [[-h, -h], [h, -h], [h, h], [-h, h]] as const) m.addVert(add(p, add(mul(s, x), mul(t, y))));
		const mat = e.faces.length ? src.faces[e.faces[0]!]!.mat : 0;
		for (const q of [[0, 1, 2, 3], [7, 6, 5, 4], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]])
			m.addFace(q.map((i) => id + i).reverse(), { mat, uv: [0, 0, 1, 0, 1, 1, 0, 1] });
	}
	if (m.signedVolume() < 0) flipFaces(m, m.faces.keys());
	return m;
}

function simpleDeform(src: PolyMesh, mode: string, ax: 0 | 1 | 2, angle: number, factor: number): PolyMesh {
	const m = src.clone();
	const { min, max } = m.bounds();
	const size = max[ax] - min[ax] || 1;
	const u = ((ax + 1) % 3) as 0 | 1 | 2;
	const w = ((ax + 2) % 3) as 0 | 1 | 2;
	for (let v = 0; v < m.vertCount; v++) {
		const p = m.getVert(v);
		const t = (p[ax] - min[ax]) / size - 0.5;
		const q: Vec3 = [...p];
		if (mode === 'twist') {
			const a = angle * t;
			q[u] = p[u] * Math.cos(a) - p[w] * Math.sin(a);
			q[w] = p[u] * Math.sin(a) + p[w] * Math.cos(a);
		} else if (mode === 'taper') {
			q[u] = p[u] * (1 + factor * t);
			q[w] = p[w] * (1 + factor * t);
		} else if (mode === 'stretch') {
			q[ax] = p[ax] * (1 + factor);
			const s = 1 / Math.sqrt(Math.max(1 + factor * (1 - 4 * t * t), 0.05));
			q[u] = p[u] * s;
			q[w] = p[w] * s;
		} else if (Math.abs(angle) > 1e-5) {
			const r = size / angle;
			const a = angle * t;
			q[ax] = (r - p[u]) * Math.sin(a) + (min[ax] + max[ax]) / 2;
			q[u] = r - (r - p[u]) * Math.cos(a);
		}
		m.setVert(v, q);
	}
	return m;
}

function screw(src: PolyMesh, ax: 0 | 1 | 2, angle: number, steps: number, rise: number): PolyMesh {
	const m = src.clone();
	const profile = [...src.topology().edges.values()].filter((e) => e.faces.length < 2);
	if (!profile.length) return src;
	m.faces = [];
	m.wires = [];
	m.touch();
	const n = src.vertCount;
	const u = (ax + 1) % 3;
	const w = (ax + 2) % 3;
	const full = Math.abs(Math.abs(angle) - Math.PI * 2) < 1e-6 && Math.abs(rise) < 1e-6;
	for (let s = 1; s <= steps - (full ? 1 : 0); s++) {
		const a = (angle * s) / steps;
		for (let v = 0; v < n; v++) {
			const p = src.getVert(v);
			const q: Vec3 = [...p];
			q[u] = p[u]! * Math.cos(a) - p[w]! * Math.sin(a);
			q[w] = p[u]! * Math.sin(a) + p[w]! * Math.cos(a);
			q[ax]! += (rise * s) / steps;
			m.addVert(q, [[v, 1]]);
		}
	}
	for (let s = 0; s < steps; s++) {
		const a = s * n;
		const b = full && s === steps - 1 ? 0 : (s + 1) * n;
		for (const e of profile) m.addFace([e.a + a, e.b + a, e.b + b, e.a + b], { smooth: true, uv: [s / steps, 0, s / steps, 1, (s + 1) / steps, 1, (s + 1) / steps, 0] });
	}
	m.touch();
	mergeByDistance(m, Array.from({ length: m.vertCount }, (_, i) => i), 1e-6);
	recalcNormals(m);
	return m;
}

// ------------------------------------------------------------------ Ruído

const hash = (x: number, y: number, z: number): number => {
	let h = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 2147483647);
	h = Math.imul(h ^ (h >>> 13), 1274126177);
	return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
};

export function valueNoise(p: Vec3): number {
	const i = p.map(Math.floor) as Vec3;
	const f = p.map((x, k) => x - i[k]!) as Vec3;
	const s = f.map((t) => t * t * t * (t * (t * 6 - 15) + 10)) as Vec3;
	let out = 0;
	for (let c = 0; c < 8; c++) {
		const [x, y, z] = [c & 1, (c >> 1) & 1, (c >> 2) & 1];
		out += hash(i[0] + x, i[1] + y, i[2] + z) * (x ? s[0] : 1 - s[0]) * (y ? s[1] : 1 - s[1]) * (z ? s[2] : 1 - s[2]);
	}
	return out * 2 - 1;
}

function fbm(p: Vec3, octaves: number): number {
	let sum = 0;
	let amp = 0.5;
	for (let o = 0; o < Math.round(octaves); o++) {
		sum += valueNoise(p) * amp;
		p = mul(p, 2.03);
		amp /= 2;
	}
	return sum;
}

// ------------------------------------------------------------------ Decimate (quádricas de erro)

export function decimate(src: PolyMesh, ratio: number): PolyMesh {
	if (ratio >= 1) return src;
	const tris: (number[] | null)[] = [];
	const uvs: number[][] = [];
	const meta: Face[] = [];
	for (const f of src.faces) {
		const t = triangulateFace(src, f);
		for (let i = 0; i < t.length; i += 3) {
			const c = [t[i]!, t[i + 1]!, t[i + 2]!];
			tris.push(c.map((x) => f.v[x]!));
			uvs.push(c.flatMap((x) => [f.uv[x * 2]!, f.uv[x * 2 + 1]!]));
			meta.push(f);
		}
	}
	const m = src.clone();
	const n = m.vertCount;
	const q = new Float64Array(n * 10);
	const plane = (v: number, a: number, b: number, c: number, d: number, w: number): void => {
		const k = [a * a, a * b, a * c, a * d, b * b, b * c, b * d, c * c, c * d, d * d];
		for (let i = 0; i < 10; i++) q[v * 10 + i]! += k[i]! * w;
	};
	const near: Set<number>[] = Array.from({ length: n }, () => new Set());
	const count = new Map<EdgeKey, number>();
	tris.forEach((t, i) => {
		const p = t!.map((v) => m.getVert(v));
		const c = cross(sub(p[1]!, p[0]!), sub(p[2]!, p[0]!));
		const area = len(c);
		const nn = norm(c);
		for (const v of t!) {
			plane(v, nn[0], nn[1], nn[2], -dot(nn, p[0]!), area);
			near[v]!.add(i);
		}
		for (let k = 0; k < 3; k++) {
			const key = edgeKey(t![k]!, t![(k + 1) % 3]!);
			count.set(key, (count.get(key) ?? 0) + 1);
		}
	});
	// Bordas abertas ganham um plano extra para o contorno não encolher
	tris.forEach((t) => {
		for (let k = 0; k < 3; k++) {
			const [a, b] = [t![k]!, t![(k + 1) % 3]!];
			if (count.get(edgeKey(a, b)) !== 1) continue;
			const p = t!.map((v) => m.getVert(v));
			const d = sub(m.getVert(b), m.getVert(a));
			const nn = norm(cross(d, cross(sub(p[1]!, p[0]!), sub(p[2]!, p[0]!))));
			for (const v of [a, b]) plane(v, nn[0], nn[1], nn[2], -dot(nn, m.getVert(a)), dot(d, d) * 10);
		}
	});
	const err = (a: number, b: number, p: Vec3): number => {
		const s = Array.from({ length: 10 }, (_, i) => q[a * 10 + i]! + q[b * 10 + i]!);
		const [x, y, z] = p;
		return s[0]! * x * x + 2 * s[1]! * x * y + 2 * s[2]! * x * z + 2 * s[3]! * x + s[4]! * y * y + 2 * s[5]! * y * z + 2 * s[6]! * y + s[7]! * z * z + 2 * s[8]! * z + s[9]!;
	};
	type Item = { cost: number; a: number; b: number; p: Vec3; stamp: number };
	const stamp = new Uint32Array(n);
	const heap: Item[] = [];
	const push = (x: Item): void => {
		let i = heap.push(x) - 1;
		while (i > 0 && heap[(i - 1) >> 1]!.cost > x.cost) {
			heap[i] = heap[(i - 1) >> 1]!;
			i = (i - 1) >> 1;
		}
		heap[i] = x;
	};
	const pop = (): Item => {
		const top = heap[0]!;
		const x = heap.pop()!;
		if (heap.length) {
			let i = 0;
			for (;;) {
				let c = i * 2 + 1;
				if (c >= heap.length) break;
				if (c + 1 < heap.length && heap[c + 1]!.cost < heap[c]!.cost) c++;
				if (heap[c]!.cost >= x.cost) break;
				heap[i] = heap[c]!;
				i = c;
			}
			heap[i] = x;
		}
		return top;
	};
	const queue = (a: number, b: number): void => {
		const [pa, pb] = [m.getVert(a), m.getVert(b)];
		const best = [pa, pb, lerp3(pa, pb, 0.5)].map((p) => ({ p, cost: err(a, b, p) })).reduce((x, y) => (y.cost < x.cost ? y : x));
		push({ cost: best.cost + dot(sub(pa, pb), sub(pa, pb)) * 1e-9, a, b, p: best.p, stamp: stamp[a]! + stamp[b]! });
	};
	for (const k of count.keys()) queue(...edgeVerts(k));
	const dead = new Uint8Array(n);
	let alive = tris.length;
	const target = Math.max(4, Math.round(tris.length * ratio));
	while (alive > target && heap.length) {
		const { a, b, p, stamp: s } = pop();
		if (dead[a] || dead[b] || s !== stamp[a]! + stamp[b]!) continue;
		const shared = [...near[a]!].filter((t) => near[b]!.has(t));
		const ring = (v: number): Set<number> => new Set([...near[v]!].flatMap((t) => tris[t]!));
		const rb = ring(b);
		// Mais vizinhos em comum que faces apagadas: colapsar criaria geometria impossível
		if ([...ring(a)].filter((v) => v !== a && v !== b && rb.has(v)).length !== shared.length) continue;
		const flips = [...near[a]!, ...near[b]!].some((t) => {
			const v = tris[t]!;
			if (shared.includes(t)) return false;
			const old = v.map((x) => m.getVert(x));
			const now = v.map((x, i) => (x === a || x === b ? p : old[i]!));
			const n0 = cross(sub(old[1]!, old[0]!), sub(old[2]!, old[0]!));
			const n1 = cross(sub(now[1]!, now[0]!), sub(now[2]!, now[0]!));
			return dot(norm(n0), norm(n1)) < 0.2;
		});
		if (flips) continue;
		m.setVert(a, p);
		for (let i = 0; i < 10; i++) q[a * 10 + i]! += q[b * 10 + i]!;
		for (const t of shared) {
			for (const v of tris[t]!) near[v]!.delete(t);
			tris[t] = null;
			alive--;
		}
		for (const t of near[b]!) {
			tris[t] = tris[t]!.map((v) => (v === b ? a : v));
			near[a]!.add(t);
		}
		dead[b] = 1;
		stamp[a]!++;
		for (const v of ring(a)) if (v !== a) queue(a, v);
	}
	m.faces = tris.flatMap((t, i) => (t ? [{ v: t, uv: uvs[i]!, mat: meta[i]!.mat, smooth: meta[i]!.smooth }] : []));
	m.wires = [];
	m.seams.clear();
	m.touch();
	m.compact();
	return m;
}

export { randomizeVerts };
