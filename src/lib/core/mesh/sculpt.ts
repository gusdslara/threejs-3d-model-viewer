/** Pincéis de escultura, cor e peso sobre a malha poligonal. */
import { edgeVerts, triangulateFace, type PolyMesh, type Vec3 } from './poly-mesh';

export type SculptKind =
	| 'draw' | 'clay' | 'crease' | 'inflate' | 'blob' | 'layer' | 'smooth' | 'flatten' | 'fill' | 'scrape' | 'pinch'
	| 'grab' | 'snake' | 'thumb' | 'twist' | 'mask';

export const SCULPT_BRUSHES: readonly { id: SculptKind; label: string; key?: string }[] = [
	{ id: 'draw', label: 'Desenhar', key: 'x' },
	{ id: 'clay', label: 'Argila', key: 'c' },
	{ id: 'crease', label: 'Vinco' },
	{ id: 'inflate', label: 'Inflar', key: 'i' },
	{ id: 'blob', label: 'Bolha' },
	{ id: 'layer', label: 'Camada', key: 'l' },
	{ id: 'smooth', label: 'Suavizar', key: 's' },
	{ id: 'flatten', label: 'Achatar' },
	{ id: 'fill', label: 'Preencher' },
	{ id: 'scrape', label: 'Raspar' },
	{ id: 'pinch', label: 'Beliscar', key: 'p' },
	{ id: 'grab', label: 'Agarrar', key: 'g' },
	{ id: 'snake', label: 'Puxar (Snake Hook)', key: 'k' },
	{ id: 'thumb', label: 'Polegar' },
	{ id: 'twist', label: 'Torcer' },
	{ id: 'mask', label: 'Máscara', key: 'm' }
];

export const MASK_GROUP = '.mask';

export interface Dab {
	center: Vec3;
	normal: Vec3;
	radius: number;
	strength: number;
	invert: boolean;
	/** Movimento do cursor no espaço local desde a última aplicação. */
	delta: Vec3;
}

const falloff = (d: number, r: number): number => {
	const t = 1 - d / r;
	return t <= 0 ? 0 : t * t * (3 - 2 * t);
};

export class SculptStroke {
	readonly normals: Float32Array;
	private readonly near: number[][];
	private readonly vertFaces: number[][];
	private readonly start: Float32Array;
	private readonly layer: Float32Array;
	/** Pesos do primeiro toque, por simetria: Agarrar move sempre os mesmos vértices. */
	private grabbed = new Map<number, [number, number][]>();

	constructor(private readonly m: PolyMesh, private readonly kind: SculptKind) {
		const topo = m.topology();
		this.vertFaces = topo.vertFaces;
		this.near = topo.vertEdges.map((keys, v) => keys.map((k) => { const [a, b] = edgeVerts(k); return a === v ? b : a; }));
		this.normals = m.vertNormals();
		this.start = Float32Array.from(m.pos);
		this.layer = new Float32Array(kind === 'layer' ? m.vertCount : 0);
		if (kind === 'mask') m.groups[MASK_GROUP] ??= new Array<number>(m.vertCount).fill(0);
	}

	/** Aplica o pincel; devolve os vértices alterados. slot distingue os lados da simetria. */
	dab(d: Dab, slot = 0): number[] {
		const pos = this.m.pos;
		const [cx, cy, cz] = d.center;
		const mask = this.m.groups[MASK_GROUP];
		const sticky = this.kind === 'grab' || this.kind === 'thumb' || this.kind === 'twist';
		let hits = sticky ? this.grabbed.get(slot) : undefined;
		if (!hits) {
			hits = [];
			const r2 = d.radius * d.radius;
			for (let i = 0, v = 0; i < pos.length; i += 3, v++) {
				const x = pos[i]! - cx;
				const y = pos[i + 1]! - cy;
				const z = pos[i + 2]! - cz;
				const q = x * x + y * y + z * z;
				if (q >= r2) continue;
				const free = this.kind === 'mask' ? 1 : 1 - (mask?.[v] ?? 0);
				const w = falloff(Math.sqrt(q), d.radius) * free;
				if (w > 0) hits.push([v, w]);
			}
			if (sticky) this.grabbed.set(slot, hits);
		}
		if (!hits.length) return [];
		const sign = d.invert ? -1 : 1;
		const s = d.strength;
		const step = d.radius * s * 0.12 * sign;

		// Normal e centro médios da área tocada
		let nx = 0, ny = 0, nz = 0, ax = 0, ay = 0, az = 0, sum = 0;
		for (const [v, w] of hits) {
			nx += this.normals[v * 3]! * w;
			ny += this.normals[v * 3 + 1]! * w;
			nz += this.normals[v * 3 + 2]! * w;
			ax += pos[v * 3]! * w;
			ay += pos[v * 3 + 1]! * w;
			az += pos[v * 3 + 2]! * w;
			sum += w;
		}
		const l = Math.hypot(nx, ny, nz) || 1;
		nx /= l; ny /= l; nz /= l;
		ax /= sum; ay /= sum; az /= sum;

		const next = this.kind === 'smooth' ? this.smoothed(hits, Math.min(1, s)) : null;
		hits.forEach(([v, w], k) => {
			const i = v * 3;
			const x = pos[i]!, y = pos[i + 1]!, z = pos[i + 2]!;
			switch (this.kind) {
				case 'draw':
					pos[i] = x + nx * step * w; pos[i + 1] = y + ny * step * w; pos[i + 2] = z + nz * step * w;
					break;
				case 'clay': {
					// Sobe até um plano acima da superfície, preenchendo os vales primeiro
					const h = (x - ax) * nx + (y - ay) * ny + (z - az) * nz;
					const lift = Math.max(0, d.radius * 0.18 * s - h * sign) * w * 0.35 * sign;
					pos[i] = x + nx * lift; pos[i + 1] = y + ny * lift; pos[i + 2] = z + nz * lift;
					break;
				}
				case 'inflate':
				case 'blob': {
					const grow = this.kind === 'blob' ? w * 0.18 * s * sign : 0;
					pos[i] = x + this.normals[i]! * step * w + (x - cx) * grow;
					pos[i + 1] = y + this.normals[i + 1]! * step * w + (y - cy) * grow;
					pos[i + 2] = z + this.normals[i + 2]! * step * w + (z - cz) * grow;
					break;
				}
				case 'layer': {
					const height = Math.min(d.radius * 0.25 * s, this.layer[v]! + d.radius * 0.1 * w);
					this.layer[v] = Math.max(this.layer[v]!, Math.min(height, d.radius * 0.25 * s * Math.min(1, w * 3)));
					for (let c = 0; c < 3; c++) pos[i + c] = this.start[i + c]! + this.normals[i + c]! * this.layer[v]! * sign;
					break;
				}
				case 'crease':
				case 'pinch': {
					const pull = w * s * 0.18 * (this.kind === 'pinch' ? sign : 1);
					const h = (x - cx) * nx + (y - cy) * ny + (z - cz) * nz;
					const depth = this.kind === 'crease' ? -step * w * w * 1.4 : 0;
					pos[i] = x - (x - cx - nx * h) * pull + nx * depth;
					pos[i + 1] = y - (y - cy - ny * h) * pull + ny * depth;
					pos[i + 2] = z - (z - cz - nz * h) * pull + nz * depth;
					break;
				}
				case 'flatten':
				case 'fill':
				case 'scrape': {
					const h = (x - ax) * nx + (y - ay) * ny + (z - az) * nz;
					if ((this.kind === 'fill' && h > 0) || (this.kind === 'scrape' && h < 0)) break;
					const q = h * w * Math.min(1, s) * 0.6;
					pos[i] = x - nx * q; pos[i + 1] = y - ny * q; pos[i + 2] = z - nz * q;
					break;
				}
				case 'smooth':
					pos[i] = next![k * 3]!; pos[i + 1] = next![k * 3 + 1]!; pos[i + 2] = next![k * 3 + 2]!;
					break;
				case 'grab':
				case 'snake':
				case 'thumb': {
					const [dx, dy, dz] = d.delta;
					const out = this.kind === 'thumb' ? dx * d.normal[0] + dy * d.normal[1] + dz * d.normal[2] : 0;
					pos[i] = x + (dx - d.normal[0] * out) * w; pos[i + 1] = y + (dy - d.normal[1] * out) * w; pos[i + 2] = z + (dz - d.normal[2] * out) * w;
					break;
				}
				case 'twist': {
					const [ux, uy, uz] = d.normal;
					const a = ((d.delta[0] + d.delta[1] + d.delta[2]) / d.radius) * w;
					const [px, py, pz] = [x - cx, y - cy, z - cz];
					const dotp = px * ux + py * uy + pz * uz;
					const [co, si] = [Math.cos(a), Math.sin(a)];
					pos[i] = cx + px * co + (uy * pz - uz * py) * si + ux * dotp * (1 - co);
					pos[i + 1] = cy + py * co + (uz * px - ux * pz) * si + uy * dotp * (1 - co);
					pos[i + 2] = cz + pz * co + (ux * py - uy * px) * si + uz * dotp * (1 - co);
					break;
				}
				case 'mask':
					mask![v] = Math.max(0, Math.min(1, mask![v]! + w * s * sign * 0.6));
					break;
			}
		});
		const touched = hits.map((h) => h[0]);
		if (this.kind !== 'mask' && this.kind !== 'layer') this.updateNormals(touched);
		return touched;
	}

	private smoothed(hits: [number, number][], s: number): Float32Array {
		const pos = this.m.pos;
		const out = new Float32Array(hits.length * 3);
		hits.forEach(([v, w], k) => {
			const near = this.near[v]!;
			for (let c = 0; c < 3; c++) {
				let sum = 0;
				for (const o of near) sum += pos[o * 3 + c]!;
				out[k * 3 + c] = near.length ? pos[v * 3 + c]! + (sum / near.length - pos[v * 3 + c]!) * w * s : pos[v * 3 + c]!;
			}
		});
		return out;
	}

	private updateNormals(verts: number[]): void {
		for (const v of verts) {
			let x = 0, y = 0, z = 0;
			for (const fi of this.vertFaces[v]!) {
				const n = this.m.faceNormalRaw(this.m.faces[fi]!);
				x += n[0]; y += n[1]; z += n[2];
			}
			const l = Math.hypot(x, y, z) || 1;
			this.normals[v * 3] = x / l;
			this.normals[v * 3 + 1] = y / l;
			this.normals[v * 3 + 2] = z / l;
		}
	}
}

export type PaintBlend = 'mix' | 'add' | 'multiply' | 'blur';

export interface PaintDab {
	center: Vec3;
	radius: number;
	strength: number;
	blend: PaintBlend;
}

function nearVerts(m: PolyMesh, c: Vec3, radius: number): [number, number][] {
	const out: [number, number][] = [];
	for (let v = 0, i = 0; i < m.pos.length; i += 3, v++) {
		const q = Math.hypot(m.pos[i]! - c[0], m.pos[i + 1]! - c[1], m.pos[i + 2]! - c[2]);
		if (q < radius) out.push([v, falloff(q, radius)]);
	}
	return out;
}

const blendValue = (old: number, value: number, w: number, blend: PaintBlend): number =>
	blend === 'add' ? Math.min(1, old + value * w) : blend === 'multiply' ? old * (1 - w + value * w) : old + (value - old) * w;

/** Pinta cor linear por vértice. */
export function paintVerts(m: PolyMesh, rgb: Vec3, d: PaintDab): boolean {
	const hits = nearVerts(m, d.center, d.radius);
	if (!hits.length) return false;
	m.color ??= new Array<number>(m.pos.length).fill(1);
	const avg = [0, 1, 2].map((k) => hits.reduce((s, [v]) => s + m.color![v * 3 + k]!, 0) / hits.length);
	for (const [v, w] of hits)
		for (let k = 0; k < 3; k++) {
			const i = v * 3 + k;
			m.color[i] = blendValue(m.color[i]!, d.blend === 'blur' ? avg[k]! : rgb[k]!, w * d.strength, d.blend);
		}
	return true;
}

/** Pinta o peso de um osso; os outros grupos cedem espaço para a soma continuar 1. */
export function paintWeights(m: PolyMesh, group: string, value: number, d: PaintDab, normalize = true): boolean {
	const hits = nearVerts(m, d.center, d.radius);
	if (!hits.length) return false;
	const target = (m.groups[group] ??= new Array<number>(m.vertCount).fill(0));
	const avg = hits.reduce((s, [v]) => s + target[v]!, 0) / hits.length;
	const others = Object.entries(m.groups).filter(([k]) => k !== group && !k.startsWith('.'));
	for (const [v, w] of hits) {
		target[v] = Math.max(0, Math.min(1, blendValue(target[v]!, d.blend === 'blur' ? avg : value, w * d.strength, d.blend)));
		if (!normalize) continue;
		const rest = others.reduce((s, [, g]) => s + g[v]!, 0);
		if (rest > 1e-6) for (const [, g] of others) g[v]! *= (1 - target[v]!) / rest;
	}
	return true;
}

// ------------------------------------------------------------------ Pintura de textura

export interface TexelBuffer {
	width: number;
	height: number;
	data: Uint8ClampedArray;
}

export interface TextureDab {
	center: Vec3;
	radius: number;
	strength: number;
	hardness: number;
	/** Cor em sRGB 0–255; null suaviza. */
	color: Vec3 | null;
	blend: PaintBlend;
	/** Só pinta faces viradas para quem olha. */
	view?: Vec3;
}

/**
 * Pinta direto no espaço 3D: cada texel é medido pela distância real até o pincel,
 * então o traço atravessa costuras de UV sem emenda. Devolve o retângulo alterado.
 */
export function paintTexture(m: PolyMesh, tex: TexelBuffer, d: TextureDab, material = -1): { x: number; y: number; w: number; h: number } | null {
	const { width: W, height: H, data } = tex;
	const r2 = d.radius * d.radius;
	let x0 = W, y0 = H, x1 = -1, y1 = -1;
	const source = d.color ? null : data.slice();
	const seen = new Set<number>();
	for (const f of m.faces) {
		if (material >= 0 && f.mat !== material) continue;
		let near = Infinity;
		const lo: Vec3 = [Infinity, Infinity, Infinity];
		const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
		for (const v of f.v) for (let k = 0; k < 3; k++) {
			lo[k] = Math.min(lo[k]!, m.pos[v * 3 + k]!);
			hi[k] = Math.max(hi[k]!, m.pos[v * 3 + k]!);
		}
		near = 0;
		for (let k = 0; k < 3; k++) near += Math.max(lo[k]! - d.center[k]!, 0, d.center[k]! - hi[k]!) ** 2;
		if (near > r2) continue;
		if (d.view) {
			const n = m.faceNormalRaw(f);
			if (n[0] * d.view[0] + n[1] * d.view[1] + n[2] * d.view[2] > 0) continue;
		}
		const t = triangulateFace(m, f);
		for (let i = 0; i < t.length; i += 3) {
			const c = [t[i]!, t[i + 1]!, t[i + 2]!];
			const px = c.map((k) => f.uv[k * 2]! * W - 0.5);
			const py = c.map((k) => (1 - f.uv[k * 2 + 1]!) * H - 0.5);
			const p = c.map((k) => m.getVert(f.v[k]!));
			const area = (px[1]! - px[0]!) * (py[2]! - py[0]!) - (px[2]! - px[0]!) * (py[1]! - py[0]!);
			if (Math.abs(area) < 1e-9) continue;
			// Um texel e meio de folga cobre a borda da ilha e evita linhas na costura
			const pad = 1.5;
			const edges = [0, 1, 2].map((k) => Math.hypot(px[(k + 2) % 3]! - px[(k + 1) % 3]!, py[(k + 2) % 3]! - py[(k + 1) % 3]!));
			const tol = edges.map((e) => (-pad * e) / Math.abs(area));
			const [bx0, bx1] = [Math.max(0, Math.floor(Math.min(...px) - pad)), Math.min(W - 1, Math.ceil(Math.max(...px) + pad))];
			const [by0, by1] = [Math.max(0, Math.floor(Math.min(...py) - pad)), Math.min(H - 1, Math.ceil(Math.max(...py) + pad))];
			for (let y = by0; y <= by1; y++)
				for (let x = bx0; x <= bx1; x++) {
					const a = ((px[1]! - x) * (py[2]! - y) - (px[2]! - x) * (py[1]! - y)) / area;
					const b = ((px[2]! - x) * (py[0]! - y) - (px[0]! - x) * (py[2]! - y)) / area;
					const g = 1 - a - b;
					if (a < tol[0]! || b < tol[1]! || g < tol[2]!) continue;
					let q = 0;
					for (let k = 0; k < 3; k++) q += (p[0]![k]! * a + p[1]![k]! * b + p[2]![k]! * g - d.center[k]!) ** 2;
					if (q >= r2) continue;
					const id = y * W + x;
					if (seen.has(id)) continue;
					seen.add(id);
					const dist = Math.sqrt(q) / d.radius;
					const w = (dist <= d.hardness ? 1 : falloff(dist - d.hardness, 1 - d.hardness)) * d.strength;
					const o = id * 4;
					for (let k = 0; k < 3; k++) {
						let target: number;
						if (d.color) target = d.color[k]!;
						else {
							target = 0;
							let used = 0;
							for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) {
								const [sx, sy] = [x + u, y + v];
								if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
								target += source![(sy * W + sx) * 4 + k]!;
								used++;
							}
							target /= used;
						}
						data[o + k] = blendValue(data[o + k]! / 255, target / 255, w, d.color ? d.blend : 'mix') * 255;
					}
					data[o + 3] = 255;
					x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
				}
		}
	}
	return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
