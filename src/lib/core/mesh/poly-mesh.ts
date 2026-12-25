/**
 * Malha poligonal editável (n-gons), com UV por canto, material e suavização por face,
 * cor e pesos por vértice. É a fonte da verdade do editor; triângulos são só para desenhar.
 */
export type Vec3 = [number, number, number];
export type EdgeKey = number;

export interface Face {
	v: number[];
	/** Dois números por canto, na ordem de v. */
	uv: number[];
	mat: number;
	smooth: boolean;
}

export interface Edge {
	a: number;
	b: number;
	faces: number[];
}

export interface Topology {
	edges: Map<EdgeKey, Edge>;
	vertFaces: number[][];
	vertEdges: EdgeKey[][];
}

const EDGE_STRIDE = 2 ** 26;

export function edgeKey(a: number, b: number): EdgeKey {
	return a < b ? a * EDGE_STRIDE + b : b * EDGE_STRIDE + a;
}

export function edgeVerts(key: EdgeKey): [number, number] {
	return [Math.floor(key / EDGE_STRIDE), key % EDGE_STRIDE];
}

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0]
];
export const len = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: Vec3): Vec3 => {
	const l = len(a);
	return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};
export const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => [
	a[0] + (b[0] - a[0]) * t,
	a[1] + (b[1] - a[1]) * t,
	a[2] + (b[2] - a[2]) * t
];

/** Origem de um vértice novo: de quais vértices ele herda cor e pesos. */
export type Blend = [vertex: number, weight: number][];

export class PolyMesh {
	pos: number[] = [];
	faces: Face[] = [];
	/** Arestas sem face (contornos desenhados antes de preencher). */
	wires: [number, number][] = [];
	/** RGB linear por vértice, ou null se nunca foi pintada. */
	color: number[] | null = null;
	/** Grupos de vértices: nome do osso → peso por vértice. */
	groups: Record<string, number[]> = {};
	seams = new Set<EdgeKey>();
	/** Faces suaves só se misturam até este ângulo, em graus; 180 mistura tudo. */
	autoSmooth = 180;
	private topo: Topology | null = null;

	get vertCount(): number {
		return this.pos.length / 3;
	}

	clone(): PolyMesh {
		const m = new PolyMesh();
		m.autoSmooth = this.autoSmooth;
		m.pos = this.pos.slice();
		m.faces = this.faces.map((f) => ({ v: f.v.slice(), uv: f.uv.slice(), mat: f.mat, smooth: f.smooth }));
		m.wires = this.wires.map((w) => [w[0], w[1]]);
		m.color = this.color ? this.color.slice() : null;
		m.groups = Object.fromEntries(Object.entries(this.groups).map(([k, w]) => [k, w.slice()]));
		m.seams = new Set(this.seams);
		return m;
	}

	/** Chamar depois de mudar faces ou arestas. */
	touch(): void {
		this.topo = null;
	}

	getVert(i: number): Vec3 {
		return [this.pos[i * 3]!, this.pos[i * 3 + 1]!, this.pos[i * 3 + 2]!];
	}

	setVert(i: number, p: Vec3): void {
		this.pos[i * 3] = p[0];
		this.pos[i * 3 + 1] = p[1];
		this.pos[i * 3 + 2] = p[2];
	}

	addVert(p: Vec3, from: Blend = []): number {
		const index = this.vertCount;
		this.pos.push(p[0], p[1], p[2]);
		if (this.color) {
			const c: Vec3 = from.length ? [0, 0, 0] : [1, 1, 1];
			for (const [v, w] of from) for (let k = 0; k < 3; k++) c[k]! += (this.color[v * 3 + k] ?? 1) * w;
			this.color.push(...c);
		}
		for (const weights of Object.values(this.groups)) {
			weights.push(from.reduce((sum, [v, w]) => sum + (weights[v] ?? 0) * w, 0));
		}
		return index;
	}

	dupVert(i: number): number {
		return this.addVert(this.getVert(i), [[i, 1]]);
	}

	addFace(v: number[], like?: Partial<Face>): number {
		this.faces.push({
			v,
			uv: like?.uv && like.uv.length === v.length * 2 ? like.uv.slice() : new Array<number>(v.length * 2).fill(0),
			mat: like?.mat ?? 0,
			smooth: like?.smooth ?? false
		});
		return this.faces.length - 1;
	}

	topology(): Topology {
		if (this.topo) return this.topo;
		const edges = new Map<EdgeKey, Edge>();
		const vertFaces: number[][] = Array.from({ length: this.vertCount }, () => []);
		const vertEdges: EdgeKey[][] = Array.from({ length: this.vertCount }, () => []);
		const link = (a: number, b: number, face: number): void => {
			const key = edgeKey(a, b);
			let e = edges.get(key);
			if (!e) {
				e = { a: Math.min(a, b), b: Math.max(a, b), faces: [] };
				edges.set(key, e);
				vertEdges[a]!.push(key);
				vertEdges[b]!.push(key);
			}
			if (face >= 0) e.faces.push(face);
		};
		this.faces.forEach((f, fi) => {
			for (let i = 0; i < f.v.length; i++) {
				vertFaces[f.v[i]!]!.push(fi);
				link(f.v[i]!, f.v[(i + 1) % f.v.length]!, fi);
			}
		});
		for (const [a, b] of this.wires) link(a, b, -1);
		this.topo = { edges, vertFaces, vertEdges };
		return this.topo;
	}

	/** Normal de Newell com comprimento proporcional à área. */
	faceNormalRaw(f: Face): Vec3 {
		let x = 0;
		let y = 0;
		let z = 0;
		const p = this.pos;
		for (let i = 0; i < f.v.length; i++) {
			const a = f.v[i]! * 3;
			const b = f.v[(i + 1) % f.v.length]! * 3;
			x += (p[a + 1]! - p[b + 1]!) * (p[a + 2]! + p[b + 2]!);
			y += (p[a + 2]! - p[b + 2]!) * (p[a]! + p[b]!);
			z += (p[a]! - p[b]!) * (p[a + 1]! + p[b + 1]!);
		}
		return [x / 2, y / 2, z / 2];
	}

	faceNormal(f: Face): Vec3 {
		return norm(this.faceNormalRaw(f));
	}

	faceCenter(f: Face): Vec3 {
		let c: Vec3 = [0, 0, 0];
		for (const v of f.v) c = add(c, this.getVert(v));
		return mul(c, 1 / f.v.length);
	}

	/** Normais por vértice, ponderadas pela área das faces. */
	vertNormals(): Float32Array {
		const out = new Float32Array(this.pos.length);
		for (const f of this.faces) {
			const n = this.faceNormalRaw(f);
			for (const v of f.v) for (let k = 0; k < 3; k++) out[v * 3 + k]! += n[k]!;
		}
		for (let i = 0; i < out.length; i += 3) {
			const l = Math.hypot(out[i]!, out[i + 1]!, out[i + 2]!) || 1;
			out[i]! /= l;
			out[i + 1]! /= l;
			out[i + 2]! /= l;
		}
		return out;
	}

	/** Remove faces degeneradas e, por padrão, vértices soltos; devolve o mapa antigo → novo (-1 = removido). */
	compact(keep: Iterable<number> = []): Int32Array {
		const seen = new Set<string>();
		this.faces = this.faces.filter((f) => {
			const v: number[] = [];
			const uv: number[] = [];
			f.v.forEach((x, i) => {
				if (x === f.v[(i + 1) % f.v.length] && f.v.length > 1) return;
				v.push(x);
				uv.push(f.uv[i * 2]!, f.uv[i * 2 + 1]!);
			});
			if (v.length < 3 || new Set(v).size < 3) return false;
			const id = v.slice().sort((a, b) => a - b).join();
			if (seen.has(id)) return false;
			seen.add(id);
			f.v = v;
			f.uv = uv;
			return true;
		});
		const used = new Uint8Array(this.vertCount);
		for (const f of this.faces) for (const v of f.v) used[v] = 1;
		for (const [a, b] of this.wires) used[a] = used[b] = 1;
		for (const v of keep) used[v] = 1;
		const map = new Int32Array(this.vertCount).fill(-1);
		const pos: number[] = [];
		const color: number[] | null = this.color ? [] : null;
		const groups = Object.fromEntries(Object.keys(this.groups).map((k) => [k, [] as number[]]));
		let n = 0;
		for (let i = 0; i < used.length; i++) {
			if (!used[i]) continue;
			map[i] = n++;
			pos.push(this.pos[i * 3]!, this.pos[i * 3 + 1]!, this.pos[i * 3 + 2]!);
			if (color) color.push(this.color![i * 3]!, this.color![i * 3 + 1]!, this.color![i * 3 + 2]!);
			for (const [k, w] of Object.entries(this.groups)) groups[k]!.push(w[i] ?? 0);
		}
		this.pos = pos;
		this.color = color;
		this.groups = groups;
		for (const f of this.faces) f.v = f.v.map((v) => map[v]!);
		this.wires = this.wires.map(([a, b]) => [map[a]!, map[b]!]);
		const seams = new Set<EdgeKey>();
		for (const key of this.seams) {
			const [a, b] = edgeVerts(key);
			if ((map[a] ?? -1) >= 0 && (map[b] ?? -1) >= 0) seams.add(edgeKey(map[a]!, map[b]!));
		}
		this.seams = seams;
		this.touch();
		return map;
	}

	/** Troca vértices (vários podem ir para o mesmo) e limpa o que ficou degenerado. */
	remap(target: (v: number) => number): void {
		for (const f of this.faces) f.v = f.v.map(target);
		const seen = new Set<EdgeKey>();
		this.wires = this.wires
			.map(([a, b]): [number, number] => [target(a), target(b)])
			.filter(([a, b]) => a !== b && !seen.has(edgeKey(a, b)) && Boolean(seen.add(edgeKey(a, b))));
		const seams = new Set<EdgeKey>();
		for (const key of this.seams) {
			const [a, b] = edgeVerts(key);
			if (target(a) !== target(b)) seams.add(edgeKey(target(a), target(b)));
		}
		this.seams = seams;
		this.touch();
	}

	append(other: PolyMesh, matOffset = 0): number {
		const base = this.vertCount;
		this.autoSmooth = Math.min(this.autoSmooth, other.autoSmooth);
		if (other.color && !this.color) this.color = new Array<number>(this.pos.length).fill(1);
		for (const name of Object.keys(other.groups)) this.groups[name] ??= new Array<number>(base).fill(0);
		for (const v of other.pos) this.pos.push(v);
		if (this.color) {
			for (let i = 0; i < other.pos.length; i++) this.color.push(other.color?.[i] ?? 1);
		}
		for (const [name, weights] of Object.entries(this.groups)) {
			for (let i = 0; i < other.vertCount; i++) weights.push(other.groups[name]?.[i] ?? 0);
		}
		for (const f of other.faces) {
			this.faces.push({ v: f.v.map((v) => v + base), uv: f.uv.slice(), mat: f.mat + matOffset, smooth: f.smooth });
		}
		for (const [a, b] of other.wires) this.wires.push([a + base, b + base]);
		for (const key of other.seams) {
			const [a, b] = edgeVerts(key);
			this.seams.add(edgeKey(a + base, b + base));
		}
		this.touch();
		return base;
	}

	bounds(): { min: Vec3; max: Vec3 } {
		const min: Vec3 = [Infinity, Infinity, Infinity];
		const max: Vec3 = [-Infinity, -Infinity, -Infinity];
		for (let i = 0; i < this.pos.length; i++) {
			const k = i % 3;
			min[k] = Math.min(min[k]!, this.pos[i]!);
			max[k] = Math.max(max[k]!, this.pos[i]!);
		}
		return this.pos.length ? { min, max } : { min: [0, 0, 0], max: [0, 0, 0] };
	}

	signedVolume(): number {
		let volume = 0;
		for (const f of this.faces) {
			const a = this.getVert(f.v[0]!);
			for (let i = 1; i < f.v.length - 1; i++) {
				volume += dot(a, cross(this.getVert(f.v[i]!), this.getVert(f.v[i + 1]!))) / 6;
			}
		}
		return volume;
	}
}

/** Triangula um polígono; devolve índices dos cantos (não dos vértices). */
export function triangulateFace(m: PolyMesh, f: Face): number[] {
	const n = f.v.length;
	if (n === 3) return [0, 1, 2];
	const normal = m.faceNormal(f);
	const ax = Math.abs(normal[0]);
	const ay = Math.abs(normal[1]);
	const az = Math.abs(normal[2]);
	// Projeta no plano do eixo dominante, mantendo o sentido anti-horário
	const [u, w, flip] =
		ax >= ay && ax >= az ? [1, 2, normal[0] < 0] : ay >= az ? [2, 0, normal[1] < 0] : [0, 1, normal[2] < 0];
	const px = f.v.map((v) => m.pos[v * 3 + u]!);
	const py = f.v.map((v) => m.pos[v * 3 + w]! * (flip ? -1 : 1));
	const area = (a: number, b: number, c: number): number =>
		(px[b]! - px[a]!) * (py[c]! - py[a]!) - (px[c]! - px[a]!) * (py[b]! - py[a]!);
	if (n === 4) {
		const canA = area(0, 1, 2) > 0 && area(0, 2, 3) > 0;
		const canB = area(1, 2, 3) > 0 && area(1, 3, 0) > 0;
		const d = (i: number, j: number): number => len(sub(m.getVert(f.v[i]!), m.getVert(f.v[j]!)));
		return canA && (!canB || d(0, 2) <= d(1, 3) + 1e-9) ? [0, 1, 2, 0, 2, 3] : canB ? [1, 2, 3, 1, 3, 0] : [0, 1, 2, 0, 2, 3];
	}
	const ring = Array.from({ length: n }, (_, i) => i);
	const out: number[] = [];
	let guard = n * n;
	while (ring.length > 3 && guard-- > 0) {
		let clipped = false;
		for (let i = 0; i < ring.length; i++) {
			const a = ring[(i + ring.length - 1) % ring.length]!;
			const b = ring[i]!;
			const c = ring[(i + 1) % ring.length]!;
			if (area(a, b, c) <= 1e-14) continue;
			const blocked = ring.some(
				(q) => q !== a && q !== b && q !== c && area(a, b, q) >= 0 && area(b, c, q) >= 0 && area(c, a, q) >= 0
			);
			if (blocked) continue;
			out.push(a, b, c);
			ring.splice(i, 1);
			clipped = true;
			break;
		}
		if (!clipped) break;
	}
	for (let i = 1; i < ring.length - 1; i++) out.push(ring[0]!, ring[i]!, ring[i + 1]!);
	return out;
}

export interface RenderBuffers {
	positions: Float32Array;
	normals: Float32Array;
	uvs: Float32Array;
	colors: Float32Array | null;
	indices: Uint32Array;
	/** Vértice de desenho → vértice da malha. */
	vertOf: Uint32Array;
	/** Triângulo → face. */
	faceOf: Uint32Array;
	groups: { start: number; count: number; material: number }[];
}

/** Normal de um canto somando só as faces vizinhas dentro do ângulo de suavização. */
function creasedNormals(m: PolyMesh): (face: number, v: number) => Vec3 {
	const limit = Math.cos((m.autoSmooth * Math.PI) / 180) - 1e-6;
	const { vertFaces } = m.topology();
	const raw = m.faces.map((f) => m.faceNormalRaw(f));
	const unit = raw.map(norm);
	return (face, v) => {
		let sum: Vec3 = [0, 0, 0];
		for (const other of vertFaces[v]!) if (other === face || (m.faces[other]!.smooth && dot(unit[face]!, unit[other]!) >= limit)) sum = add(sum, raw[other]!);
		return norm(sum);
	};
}

/** Buffers de desenho: divide vértices só onde há costura de UV, canto vivo ou face plana. */
export function toRenderBuffers(m: PolyMesh): RenderBuffers {
	const vn = m.vertNormals();
	const crease = m.autoSmooth < 180 ? creasedNormals(m) : null;
	const order = m.faces.map((_, i) => i).sort((a, b) => m.faces[a]!.mat - m.faces[b]!.mat || a - b);
	const positions: number[] = [];
	const normals: number[] = [];
	const uvs: number[] = [];
	const colors: number[] | null = m.color ? [] : null;
	const vertOf: number[] = [];
	const indices: number[] = [];
	const faceOf: number[] = [];
	const groups: RenderBuffers['groups'] = [];
	const shared = new Map<string, number>();
	for (const fi of order) {
		const f = m.faces[fi]!;
		const fnorm = f.smooth ? null : m.faceNormal(f);
		const corner = f.v.map((v, i) => {
			const u = f.uv[i * 2]!;
			const w = f.uv[i * 2 + 1]!;
			const own = fnorm ?? (crease ? crease(fi, v) : null);
			let key = f.smooth ? v + '|' + Math.round(u * 1e5) + '|' + Math.round(w * 1e5) : '';
			if (key && own) for (const x of own) key += '|' + Math.round(x * 500);
			const hit = key ? shared.get(key) : undefined;
			if (hit !== undefined) return hit;
			const id = vertOf.length;
			if (key) shared.set(key, id);
			vertOf.push(v);
			positions.push(m.pos[v * 3]!, m.pos[v * 3 + 1]!, m.pos[v * 3 + 2]!);
			if (own) normals.push(...own);
			else normals.push(vn[v * 3]!, vn[v * 3 + 1]!, vn[v * 3 + 2]!);
			uvs.push(u, w);
			if (colors) colors.push(m.color![v * 3]!, m.color![v * 3 + 1]!, m.color![v * 3 + 2]!);
			return id;
		});
		const tris = triangulateFace(m, f);
		const last = groups[groups.length - 1];
		if (last && last.material === f.mat) last.count += tris.length;
		else groups.push({ start: indices.length, count: tris.length, material: f.mat });
		for (let i = 0; i < tris.length; i += 3) {
			indices.push(corner[tris[i]!]!, corner[tris[i + 1]!]!, corner[tris[i + 2]!]!);
			faceOf.push(fi);
		}
	}
	return {
		positions: new Float32Array(positions),
		normals: new Float32Array(normals),
		uvs: new Float32Array(uvs),
		colors: colors ? new Float32Array(colors) : null,
		indices: new Uint32Array(indices),
		vertOf: new Uint32Array(vertOf),
		faceOf: new Uint32Array(faceOf),
		groups
	};
}

export interface TriangleSource {
	positions: ArrayLike<number>;
	indices?: ArrayLike<number> | null;
	uvs?: ArrayLike<number> | null;
	colors?: ArrayLike<number> | null;
	colorSize?: number;
	smooth?: boolean;
	/** Normais do arquivo: se cantos na mesma posição divergem, a malha tem arestas vivas. */
	normals?: ArrayLike<number> | null;
	materialOf?: (triangle: number) => number;
}

/** Converte triângulos importados, soldando vértices na mesma posição para a malha ficar editável. */
export function fromTriangles(src: TriangleSource): PolyMesh {
	const m = new PolyMesh();
	const count = src.positions.length / 3;
	let size = 0;
	for (let i = 0; i < src.positions.length; i++) size = Math.max(size, Math.abs(src.positions[i]!));
	const q = 1 / Math.max(size * 1e-6, 1e-9);
	const seen = new Map<string, number>();
	const map = new Uint32Array(count);
	const first: number[] = [];
	if (src.colors) m.color = [];
	const cs = src.colorSize ?? 3;
	for (let i = 0; i < count; i++) {
		const x = src.positions[i * 3]!;
		const y = src.positions[i * 3 + 1]!;
		const z = src.positions[i * 3 + 2]!;
		const key = Math.round(x * q) + ',' + Math.round(y * q) + ',' + Math.round(z * q);
		let id = seen.get(key);
		if (id !== undefined && src.normals && m.autoSmooth === 180) {
			const j = first[id]!;
			const n = src.normals;
			if (n[i * 3]! * n[j * 3]! + n[i * 3 + 1]! * n[j * 3 + 1]! + n[i * 3 + 2]! * n[j * 3 + 2]! < 0.85) m.autoSmooth = 35;
		}
		if (id === undefined) {
			first.push(i);
			id = m.pos.length / 3;
			seen.set(key, id);
			m.pos.push(x, y, z);
			if (src.colors) for (let k = 0; k < 3; k++) m.color!.push(src.colors[i * cs + k] ?? 1);
		}
		map[i] = id;
	}
	const total = src.indices ? src.indices.length : count;
	for (let i = 0; i + 2 < total; i += 3) {
		const c = [0, 1, 2].map((k) => (src.indices ? src.indices[i + k]! : i + k));
		const v = c.map((x) => map[x]!);
		if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue;
		m.faces.push({
			v,
			uv: c.flatMap((x) => (src.uvs ? [src.uvs[x * 2]!, src.uvs[x * 2 + 1]!] : [0, 0])),
			mat: src.materialOf?.(i / 3) ?? 0,
			smooth: src.smooth ?? true
		});
	}
	return m;
}
