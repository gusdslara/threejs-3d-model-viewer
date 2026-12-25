/** Transforma o grafo de nós em material TSL (roda em WebGPU e WebGL2) e assa grafos em textura. */
import * as THREE from 'three';
import { MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, NodeMaterial, RenderTarget, type WebGPURenderer } from 'three/webgpu';
import * as TSL from 'three/tsl';
import { imageFor, nodeDef, type GraphNode, type PropValue, type RampStop, type ShaderGraph, type SocketType } from '$lib/core/editor/shader-graph';

// Os tipos do TSL não descrevem nós montados dinamicamente
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any;
const T = TSL as unknown as Record<string, Node>;

interface Shader {
	color: Node; roughness: Node; metallic: Node; ior: Node; alpha: Node; coat: Node; coatRoughness: Node;
	sheen: Node; transmission: Node; emissive: Node; normal: Node | null;
}

export type TextureLookup = (id: string, filter: 'linear' | 'nearest') => THREE.Texture | null;

const hex = (value: PropValue | undefined): Node => {
	const col = new THREE.Color(String(value ?? '#000000'));
	return T.vec3(col.r, col.g, col.b);
};

class Compiler {
	private memo = new Map<string, Node>();
	usesTransmission = false;
	usesAlpha = false;

	constructor(private readonly g: ShaderGraph, private readonly textures: TextureLookup) {}

	private node(id: string): GraphNode | undefined {
		return this.g.nodes.find((n) => n.id === id);
	}

	linked(id: string, key: string): boolean {
		return this.g.links.some((l) => l.to === id && l.in === key);
	}

	private convert(value: Node, from: SocketType, to: SocketType): Node {
		if (from === to || (from !== 'float' && to !== 'float')) return value;
		if (to === 'float') return from === 'color' ? T.luminance(value) : value.x.add(value.y).add(value.z).div(3);
		return T.vec3(value);
	}

	input(n: GraphNode, key: string, coords: 'uv' | 'object' = 'uv'): Node {
		const def = nodeDef(n.type).inputs.find((s) => s.key === key)!;
		const link = this.g.links.find((l) => l.to === n.id && l.in === key);
		const source = link && this.node(link.from);
		if (link && source) {
			const type = nodeDef(source.type).outputs.find((s) => s.key === link.out)?.type ?? 'float';
			return this.convert(this.output(source, link.out), type, def.type);
		}
		const value = n.values[key];
		if (def.type === 'float') return T.float(Number(value ?? 0));
		if (def.type === 'color') return hex(value);
		if (Array.isArray(value)) return T.vec3(...(value as [number, number, number]));
		return coords === 'uv' ? T.vec3(T.uv(), 0) : T.positionGeometry;
	}

	output(n: GraphNode, key: string): Node {
		const id = n.id + ':' + key;
		if (!this.memo.has(id)) this.memo.set(id, this.build(n, key));
		return this.memo.get(id);
	}

	private build(n: GraphNode, key: string): Node {
		const i = (k: string, coords?: 'uv' | 'object'): Node => this.input(n, k, coords);
		const p = (k: string): string => String(n.values[k]);
		switch (n.type) {
			case 'image': {
				const tex = this.textures(p('image'), p('filter') as 'linear' | 'nearest');
				if (!tex) return key === 'alpha' ? T.float(1) : T.vec3(1, 0, 1);
				const s = T.texture(tex, i('vector').xy);
				return key === 'alpha' ? s.a : s.rgb;
			}
			case 'noise': {
				let q = i('vector', 'object').mul(i('scale'));
				if (this.linked(n.id, 'distortion') || Number(n.values.distortion)) q = q.add(T.mx_noise_vec3(q).mul(i('distortion')));
				const octaves = Math.max(1, Math.round(Number(n.values.detail)));
				const fn = (o: Node): Node => T.mx_fractal_noise_float(q.add(o), octaves, 2, i('roughness'), 1).mul(0.5).add(0.5).clamp(0, 1);
				return key === 'fac' ? fn(T.vec3(0)) : T.vec3(fn(T.vec3(0)), fn(T.vec3(17.1, 3.7, 9.2)), fn(T.vec3(5.3, 31.9, 13.4)));
			}
			case 'voronoi': {
				const q = i('vector', 'object').mul(i('scale'));
				return key === 'distance' ? T.mx_worley_noise_float(q, i('randomness')) : T.mx_worley_noise_vec3(q, i('randomness'));
			}
			case 'wave': {
				const q = i('vector', 'object').mul(i('scale'));
				const base = p('type') === 'rings' ? T.length(q) : q[p('axis')];
				const s = T.sin(base.mul(Math.PI * 2).add(T.mx_noise_float(q).mul(i('distortion')))).mul(0.5).add(0.5);
				return key === 'fac' ? s : T.vec3(s);
			}
			case 'checker': {
				const q = i('vector', 'object').mul(i('scale')).add(1e-4).floor();
				const s = q.x.add(q.y).add(q.z).mod(2).abs();
				return key === 'fac' ? s : T.mix(i('a'), i('b'), s);
			}
			case 'brick': {
				const q = i('vector').xy.mul(i('scale')).mul(T.vec2(1, 2));
				const row = q.y.floor();
				const cell = T.vec2(q.x.add(row.mod(2).mul(0.5)), q.y);
				const edge = cell.fract();
				const m = i('size');
				const inside = T.step(m, edge.x).mul(T.step(m.mul(2), edge.y));
				const tint = T.mx_cell_noise_float(T.vec3(cell.floor(), 0.5));
				return key === 'fac' ? inside.oneMinus() : T.mix(i('mortar'), T.mix(i('a'), i('b'), tint), inside);
			}
			case 'gradient': {
				const q = i('vector', 'object');
				const s = p('type') === 'linear' ? q.x : p('type') === 'radial' ? T.atan(q.z, q.x).div(Math.PI * 2).add(0.5) : T.length(q).oneMinus();
				return key === 'fac' ? s.clamp(0, 1) : T.vec3(s.clamp(0, 1));
			}
			case 'texcoord':
				return key === 'uv' ? T.vec3(T.uv(), 0) : key === 'object' ? T.positionGeometry : key === 'normal' ? T.normalGeometry : T.positionWorld;
			case 'vertexColor':
				return T.attribute('color', 'vec3');
			case 'value':
				return T.float(Number(n.values.value));
			case 'rgb':
				return hex(n.values.color);
			case 'fresnel': {
				const eta = i('ior');
				const f0 = eta.sub(1).div(eta.add(1)).pow(2);
				const facing = T.dot(T.normalView, T.positionViewDirection).abs().oneMinus();
				return f0.add(f0.oneMinus().mul(facing.pow(5)));
			}
			case 'time':
				return T.time.mul(i('speed'));
			case 'mix': {
				const [a, b, k] = [i('a'), i('b'), i('fac').clamp(0, 1)];
				const blend: Record<string, () => Node> = {
					mix: () => b, multiply: () => a.mul(b), add: () => a.add(b), subtract: () => a.sub(b),
					screen: () => a.oneMinus().mul(b.oneMinus()).oneMinus(), difference: () => a.sub(b).abs(),
					overlay: () => T.mix(a.mul(b).mul(2), a.oneMinus().mul(b.oneMinus()).mul(2).oneMinus(), T.step(0.5, a)),
					darken: () => T.min(a, b), lighten: () => T.max(a, b)
				};
				return T.mix(a, (blend[p('mode')] ?? blend.mix!)(), k);
			}
			case 'ramp': {
				const x = i('fac').clamp(0, 1);
				const stops = [...(n.values.stops as RampStop[])].sort((a, b) => a.at - b.at);
				let col = hex(stops[0]?.color);
				for (let s = 1; s < stops.length; s++) {
					const [a, b] = [stops[s - 1]!.at, Math.max(stops[s]!.at, stops[s - 1]!.at + 1e-4)];
					const t = p('interpolation') === 'constant' ? T.step(b, x) : p('interpolation') === 'ease' ? T.smoothstep(a, b, x) : x.sub(a).div(b - a).clamp(0, 1);
					col = T.mix(col, hex(stops[s]!.color), t);
				}
				return col;
			}
			case 'hsv':
				return T.saturation(T.hue(i('color'), i('hue').sub(0.5).mul(Math.PI * 2)), i('saturation')).mul(i('value')).max(0);
			case 'brightContrast': {
				const k = i('contrast');
				return i('color').mul(k.add(1)).add(i('bright').sub(k.mul(0.5))).max(0);
			}
			case 'gamma':
				return i('color').max(0).pow(T.vec3(i('gamma')));
			case 'invert':
				return T.mix(i('color'), i('color').oneMinus(), i('fac'));
			case 'mapping': {
				let q = i('vector').mul(i('scale'));
				const r = i('rotation').mul(Math.PI / 180);
				if (this.linked(n.id, 'rotation') || (n.values.rotation as number[]).some(Boolean)) {
					const spin = (a: Node, b: Node, t: Node): [Node, Node] => [a.mul(T.cos(t)).sub(b.mul(T.sin(t))), a.mul(T.sin(t)).add(b.mul(T.cos(t)))];
					const [y1, z1] = spin(q.y, q.z, r.x);
					const [z2, x2] = spin(z1, q.x, r.y);
					const [x3, y3] = spin(x2, y1, r.z);
					q = T.vec3(x3, y3, z2);
				}
				return q.add(i('location'));
			}
			case 'bump': {
				// Perturba a normal pela variação da altura na tela: serve para qualquer textura procedural
				const h = i('height').mul(i('strength')).mul(0.05);
				const dx = T.dFdx(T.positionView);
				const dy = T.dFdy(T.positionView);
				const nv = T.normalView;
				const r1 = dy.cross(nv);
				const r2 = nv.cross(dx);
				const det = dx.dot(r1).mul(T.faceDirection);
				const grad = det.sign().mul(T.dFdx(h).mul(r1).add(T.dFdy(h).mul(r2)));
				return det.abs().mul(nv).sub(grad).normalize();
			}
			case 'normalMap':
				return T.normalMap(i('color'), T.vec2(i('strength')));
			case 'math': {
				const [a, b] = [i('a'), i('b')];
				const table: Record<string, () => Node> = {
					add: () => a.add(b), subtract: () => a.sub(b), multiply: () => a.mul(b), divide: () => a.div(T.select(b.equal(0), 1e-6, b)),
					power: () => a.max(0).pow(b), minimum: () => T.min(a, b), maximum: () => T.max(a, b), greater: () => T.select(a.greaterThan(b), 1, 0),
					less: () => T.select(a.lessThan(b), 1, 0), sine: () => T.sin(a), cosine: () => T.cos(a), absolute: () => a.abs(), fract: () => a.fract(),
					floor: () => a.floor(), modulo: () => a.mod(b)
				};
				const r = table[p('op')]!();
				return n.values.clamp ? r.clamp(0, 1) : r;
			}
			case 'vectorMath': {
				const [a, b] = [i('a'), i('b')];
				const table: Record<string, () => Node> = {
					add: () => a.add(b), subtract: () => a.sub(b), multiply: () => a.mul(b), cross: () => a.cross(b), normalize: () => a.normalize(),
					dot: () => T.vec3(a.dot(b)), length: () => T.vec3(T.length(a))
				};
				const r = table[p('op')]!();
				return key === 'value' ? (['dot', 'length'].includes(p('op')) ? r.x : T.length(r)) : r;
			}
			case 'mapRange': {
				const t = i('value').sub(i('fromMin')).div(i('fromMax').sub(i('fromMin')));
				return T.mix(i('toMin'), i('toMax'), t.clamp(0, 1));
			}
			case 'separate':
				return i('vector')[key];
			case 'combine':
				return T.vec3(i('x'), i('y'), i('z'));
			default:
				return T.float(0);
		}
	}

	shader(n: GraphNode | undefined): Shader {
		const black: Shader = {
			color: T.vec3(0), roughness: T.float(1), metallic: T.float(0), ior: T.float(1.5), alpha: T.float(1), coat: T.float(0), coatRoughness: T.float(0),
			sheen: T.float(0), transmission: T.float(0), emissive: T.vec3(0), normal: null
		};
		if (!n) return black;
		if (n.type === 'emission') return { ...black, emissive: this.input(n, 'color').mul(this.input(n, 'strength')) };
		if (n.type === 'mixShader') {
			const side = (k: string): Shader => this.shader(this.node(this.g.links.find((l) => l.to === n.id && l.in === k)?.from ?? ''));
			const [a, b, t] = [side('a'), side('b'), this.input(n, 'fac').clamp(0, 1)];
			const out = { ...a };
			for (const k of Object.keys(a) as (keyof Shader)[]) out[k] = k === 'normal' ? (a.normal ?? b.normal) : T.mix(a[k], b[k], t);
			return out;
		}
		if (n.type !== 'principled') return black;
		const used = (k: string, off: number): boolean => this.linked(n.id, k) || Number(n.values[k]) !== off;
		if (used('transmission', 0)) this.usesTransmission = true;
		if (used('alpha', 1)) this.usesAlpha = true;
		return {
			color: this.input(n, 'color'), roughness: this.input(n, 'roughness').clamp(0.02, 1), metallic: this.input(n, 'metallic').clamp(0, 1), ior: this.input(n, 'ior'),
			alpha: this.input(n, 'alpha').clamp(0, 1), coat: this.input(n, 'coat'), coatRoughness: this.input(n, 'coatRoughness'), sheen: this.input(n, 'sheen'),
			transmission: this.input(n, 'transmission'), emissive: this.input(n, 'emission').mul(this.input(n, 'emissionStrength')),
			normal: this.linked(n.id, 'normal') ? this.input(n, 'normal') : null
		};
	}
}

export function compileMaterial(g: ShaderGraph, textures: TextureLookup): NodeMaterial {
	const c = new Compiler(g, textures);
	const out = g.nodes.find((n) => n.type === 'output');
	const surface = g.links.find((l) => l.to === out?.id && l.in === 'surface');
	const s = c.shader(g.nodes.find((n) => n.id === surface?.from));
	const m = new MeshPhysicalNodeMaterial() as MeshPhysicalNodeMaterial & Record<string, Node>;
	m.side = THREE.DoubleSide;
	m.colorNode = s.color;
	m.roughnessNode = s.roughness;
	m.metalnessNode = s.metallic;
	m.iorNode = s.ior;
	m.emissiveNode = s.emissive;
	if (s.normal) m.normalNode = s.normal;
	const bsdf = g.nodes.filter((n) => n.type === 'principled');
	const on = (k: string): boolean => bsdf.some((n) => c.linked(n.id, k) || Number(n.values[k]) > 0);
	if (on('coat')) {
		m.clearcoatNode = s.coat;
		m.clearcoatRoughnessNode = s.coatRoughness;
	}
	if (on('sheen')) m.sheenNode = T.vec3(s.sheen);
	if (c.usesTransmission) {
		m.transmissionNode = s.transmission;
		m.thicknessNode = T.float(0.2);
	}
	if (c.usesAlpha) {
		m.opacityNode = s.alpha;
		m.transparent = true;
	}
	if (out && c.linked(out.id, 'displacement')) m.positionNode = T.positionLocal.add(T.normalLocal.mul(c.input(out, 'displacement').x));
	return m;
}

export type InputSource = { kind: 'const'; value: PropValue } | { kind: 'image'; image: string } | { kind: 'bake' };

/** Como exportar uma entrada do Principled: valor fixo, imagem direta ou precisa assar. */
export function inputSource(g: ShaderGraph, key: string): InputSource {
	const bsdf = g.nodes.find((n) => n.type === 'principled');
	if (!bsdf) return { kind: 'bake' };
	const link = g.links.find((l) => l.to === bsdf.id && l.in === key);
	if (!link) return { kind: 'const', value: bsdf.values[key] ?? 0 };
	const image = imageFor(g, key);
	const source = g.nodes.find((n) => n.id === link.from)!;
	const imageNode = source.type === 'normalMap' ? g.nodes.find((n) => n.id === g.links.find((l) => l.to === source.id && l.in === 'color')?.from) : source;
	const plain = imageNode?.type === 'image' && !g.links.some((l) => l.to === imageNode.id);
	return image && plain && source.type !== 'bump' && link.out !== 'alpha' ? { kind: 'image', image } : { kind: 'bake' };
}

/** Desenha uma entrada do material no espaço de UV e lê os pixels. */
export async function bakeInput(renderer: WebGPURenderer, geometry: THREE.BufferGeometry, g: ShaderGraph, key: string, size: number, textures: TextureLookup, material: number): Promise<Uint8ClampedArray<ArrayBuffer>> {
	const c = new Compiler(g, textures);
	const bsdf = g.nodes.find((n) => n.type === 'principled');
	const surface = c.shader(g.nodes.find((n) => n.id === g.links.find((l) => l.in === 'surface')?.from));
	let value: Node;
	if (key === 'height') {
		const link = g.links.find((l) => l.to === bsdf?.id && l.in === 'normal');
		const bump = g.nodes.find((n) => n.id === link?.from && n.type === 'bump');
		value = bump ? c.input(bump, 'height').mul(c.input(bump, 'strength')) : T.float(0);
	} else value = surface[key as keyof Shader];
	const isColor = key === 'color' || key === 'emissive';
	const mat = new MeshBasicNodeMaterial() as MeshBasicNodeMaterial & Record<string, Node>;
	mat.side = THREE.DoubleSide;
	mat.toneMapped = false;
	mat.colorNode = isColor ? T.sRGBTransferOETF(value.clamp(0, 1)) : T.vec3(value);
	mat.vertexNode = T.vec4(T.uv().x.mul(2).sub(1), T.uv().y.mul(2).sub(1), 0.5, 1);
	const only = geometry.clone();
	const group = geometry.groups.find((x) => x.materialIndex === material);
	only.clearGroups();
	if (group) only.setDrawRange(group.start, group.count);
	const mesh = new THREE.Mesh(only, mat);
	mesh.frustumCulled = false;
	const scene = new THREE.Scene();
	scene.add(mesh);
	const target = new RenderTarget(size, size, { type: THREE.UnsignedByteType, depthBuffer: false });
	const before = renderer.getRenderTarget();
	renderer.setRenderTarget(target);
	renderer.setClearColor(0x000000, 0);
	renderer.render(scene, new THREE.OrthographicCamera());
	renderer.setRenderTarget(before);
	const raw = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size)) as Uint8Array;
	target.dispose();
	mat.dispose();
	only.dispose();
	// WebGPU alinha cada linha em 256 bytes
	const webgpu = Boolean((renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend);
	const stride = webgpu ? Math.ceil((size * 4) / 256) * 256 : size * 4;
	const out = new Uint8ClampedArray(size * size * 4);
	// Em WebGL a primeira linha lida é a de baixo; em WebGPU, a de cima
	const flip = !webgpu;
	for (let y = 0; y < size; y++) {
		const row = flip ? size - 1 - y : y;
		out.set(raw.subarray(row * stride, row * stride + size * 4), y * size * 4);
	}
	padIslands(out, size, 4);
	return out;
}

/** Estica a cor das ilhas para fora, para o filtro da textura não puxar o fundo na costura. */
export function padIslands(data: Uint8ClampedArray, size: number, steps: number): void {
	for (let s = 0; s < steps; s++) {
		const alpha = data.slice();
		for (let y = 0; y < size; y++)
			for (let x = 0; x < size; x++) {
				const o = (y * size + x) * 4;
				if (alpha[o + 3]) continue;
				for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
					const [u, w] = [x + dx, y + dy];
					if (u < 0 || w < 0 || u >= size || w >= size) continue;
					const q = (w * size + u) * 4;
					if (!alpha[q + 3]) continue;
					for (let k = 0; k < 4; k++) data[o + k] = alpha[q + k]!;
					break;
				}
			}
	}
	for (let i = 3; i < data.length; i += 4) data[i] = 255;
}

/** Mapa de normal a partir de um mapa de altura. */
export function heightToNormal(height: Uint8ClampedArray, size: number, strength = 4): Uint8ClampedArray<ArrayBuffer> {
	const out = new Uint8ClampedArray(height.length);
	const h = (x: number, y: number): number => height[(Math.max(0, Math.min(size - 1, y)) * size + Math.max(0, Math.min(size - 1, x))) * 4]! / 255;
	for (let y = 0; y < size; y++)
		for (let x = 0; x < size; x++) {
			const dx = (h(x - 1, y) - h(x + 1, y)) * strength;
			const dy = (h(x, y + 1) - h(x, y - 1)) * strength;
			const l = Math.hypot(dx, dy, 1);
			out.set([(dx / l) * 127.5 + 127.5, (dy / l) * 127.5 + 127.5, (1 / l) * 127.5 + 127.5, 255], (y * size + x) * 4);
		}
	return out;
}
