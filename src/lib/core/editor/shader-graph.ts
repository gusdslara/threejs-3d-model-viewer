/** Grafo de nós de material: dados puros. Quem transforma em shader é o adaptador da engine. */
export type SocketType = 'float' | 'color' | 'vector' | 'shader';

export interface SocketDef {
	key: string;
	label: string;
	type: SocketType;
	/** Valor usado sem ligação; sockets de vetor sem valor usam a coordenada padrão. */
	default?: number | string | [number, number, number];
	min?: number;
	max?: number;
	step?: number;
}

export interface PropDef {
	key: string;
	label: string;
	type: 'select' | 'image' | 'ramp' | 'number' | 'color' | 'bool';
	default: PropValue;
	options?: { value: string; label: string }[];
}

export interface RampStop {
	at: number;
	color: string;
}

export type PropValue = number | string | boolean | [number, number, number] | RampStop[];

export interface NodeDef {
	label: string;
	category: 'Entrada' | 'Textura' | 'Cor' | 'Vetor' | 'Conversor' | 'Shader' | 'Saída';
	inputs: SocketDef[];
	outputs: SocketDef[];
	props: PropDef[];
}

export interface GraphNode {
	id: string;
	type: NodeType;
	x: number;
	y: number;
	values: Record<string, PropValue>;
}

export interface GraphLink {
	from: string;
	out: string;
	to: string;
	in: string;
}

export interface ShaderGraph {
	nodes: GraphNode[];
	links: GraphLink[];
}

const f = (key: string, label: string, def: number, min = 0, max = 1, step = 0.01): SocketDef => ({ key, label, type: 'float', default: def, min, max, step });
const c = (key: string, label: string, def: string): SocketDef => ({ key, label, type: 'color', default: def });
const v = (key: string, label: string, def?: [number, number, number]): SocketDef => ({ key, label, type: 'vector', default: def });
const out = (key: string, label: string, type: SocketType): SocketDef => ({ key, label, type });
const pick = (key: string, label: string, def: string, options: [string, string][]): PropDef => ({
	key, label, type: 'select', default: def, options: options.map(([value, text]) => ({ value, label: text }))
});
const facColor = [out('fac', 'Fator', 'float'), out('color', 'Cor', 'color')];

export const NODES = {
	output: { label: 'Saída do material', category: 'Saída', inputs: [{ key: 'surface', label: 'Superfície', type: 'shader' }, v('displacement', 'Deslocamento', [0, 0, 0])], outputs: [], props: [] },
	principled: {
		label: 'Principled BSDF', category: 'Shader',
		inputs: [
			c('color', 'Cor base', '#cccccc'), f('metallic', 'Metálico', 0), f('roughness', 'Rugosidade', 0.5), f('ior', 'IOR', 1.5, 1, 2.33), f('alpha', 'Alfa', 1),
			v('normal', 'Normal'), f('coat', 'Verniz', 0), f('coatRoughness', 'Rugosidade do verniz', 0.03), f('sheen', 'Sheen', 0), f('transmission', 'Transmissão', 0),
			c('emission', 'Cor da emissão', '#ffffff'), f('emissionStrength', 'Força da emissão', 0, 0, 50, 0.1)
		],
		outputs: [out('bsdf', 'BSDF', 'shader')], props: []
	},
	emission: { label: 'Emissão', category: 'Shader', inputs: [c('color', 'Cor', '#ffffff'), f('strength', 'Força', 1, 0, 50, 0.1)], outputs: [out('bsdf', 'Emissão', 'shader')], props: [] },
	mixShader: { label: 'Misturar shaders', category: 'Shader', inputs: [f('fac', 'Fator', 0.5), { key: 'a', label: 'Shader', type: 'shader' }, { key: 'b', label: 'Shader', type: 'shader' }], outputs: [out('bsdf', 'Shader', 'shader')], props: [] },

	image: { label: 'Textura de imagem', category: 'Textura', inputs: [v('vector', 'Vetor')], outputs: [out('color', 'Cor', 'color'), out('alpha', 'Alfa', 'float')], props: [{ key: 'image', label: 'Imagem', type: 'image', default: '' }, pick('filter', 'Interpolação', 'linear', [['linear', 'Linear'], ['nearest', 'Pixelado']])] },
	noise: { label: 'Ruído', category: 'Textura', inputs: [v('vector', 'Vetor'), f('scale', 'Escala', 5, 0, 100, 0.1), f('detail', 'Detalhe', 3, 1, 8, 1), f('roughness', 'Rugosidade', 0.5), f('distortion', 'Distorção', 0, 0, 5)], outputs: facColor, props: [] },
	voronoi: { label: 'Voronoi', category: 'Textura', inputs: [v('vector', 'Vetor'), f('scale', 'Escala', 5, 0, 100, 0.1), f('randomness', 'Aleatoriedade', 1)], outputs: [out('distance', 'Distância', 'float'), out('color', 'Cor', 'color')], props: [] },
	wave: { label: 'Onda', category: 'Textura', inputs: [v('vector', 'Vetor'), f('scale', 'Escala', 5, 0, 100, 0.1), f('distortion', 'Distorção', 0, 0, 20, 0.1)], outputs: facColor, props: [pick('type', 'Tipo', 'bands', [['bands', 'Faixas'], ['rings', 'Anéis']]), pick('axis', 'Direção', 'x', [['x', 'X'], ['y', 'Y'], ['z', 'Z']])] },
	checker: { label: 'Xadrez', category: 'Textura', inputs: [v('vector', 'Vetor'), c('a', 'Cor 1', '#e7e7e7'), c('b', 'Cor 2', '#333333'), f('scale', 'Escala', 5, 0, 100, 0.1)], outputs: [out('color', 'Cor', 'color'), out('fac', 'Fator', 'float')], props: [] },
	brick: { label: 'Tijolos', category: 'Textura', inputs: [v('vector', 'Vetor'), c('a', 'Cor 1', '#a4462f'), c('b', 'Cor 2', '#7c2f20'), c('mortar', 'Argamassa', '#b9b2a6'), f('scale', 'Escala', 5, 0, 100, 0.1), f('size', 'Junta', 0.03, 0, 0.2, 0.005)], outputs: [out('color', 'Cor', 'color'), out('fac', 'Fator', 'float')], props: [] },
	gradient: { label: 'Gradiente', category: 'Textura', inputs: [v('vector', 'Vetor')], outputs: facColor, props: [pick('type', 'Tipo', 'linear', [['linear', 'Linear'], ['radial', 'Radial'], ['spherical', 'Esférico']])] },

	texcoord: { label: 'Coordenada de textura', category: 'Entrada', inputs: [], outputs: [out('uv', 'UV', 'vector'), out('object', 'Objeto', 'vector'), out('normal', 'Normal', 'vector'), out('world', 'Mundo', 'vector')], props: [] },
	vertexColor: { label: 'Cor de vértice', category: 'Entrada', inputs: [], outputs: [out('color', 'Cor', 'color')], props: [] },
	value: { label: 'Valor', category: 'Entrada', inputs: [], outputs: [out('value', 'Valor', 'float')], props: [{ key: 'value', label: 'Valor', type: 'number', default: 0.5 }] },
	rgb: { label: 'RGB', category: 'Entrada', inputs: [], outputs: [out('color', 'Cor', 'color')], props: [{ key: 'color', label: 'Cor', type: 'color', default: '#4f8cff' }] },
	fresnel: { label: 'Fresnel', category: 'Entrada', inputs: [f('ior', 'IOR', 1.45, 1, 4)], outputs: [out('fac', 'Fator', 'float')], props: [] },
	time: { label: 'Tempo', category: 'Entrada', inputs: [f('speed', 'Velocidade', 1, -10, 10, 0.1)], outputs: [out('value', 'Segundos', 'float')], props: [] },

	mix: { label: 'Misturar cor', category: 'Cor', inputs: [f('fac', 'Fator', 0.5), c('a', 'A', '#808080'), c('b', 'B', '#ffffff')], outputs: [out('color', 'Cor', 'color')], props: [pick('mode', 'Modo', 'mix', [['mix', 'Misturar'], ['multiply', 'Multiplicar'], ['add', 'Somar'], ['subtract', 'Subtrair'], ['screen', 'Tela'], ['overlay', 'Sobrepor'], ['difference', 'Diferença'], ['darken', 'Escurecer'], ['lighten', 'Clarear']])] },
	ramp: { label: 'Rampa de cor', category: 'Conversor', inputs: [f('fac', 'Fator', 0.5)], outputs: [out('color', 'Cor', 'color')], props: [{ key: 'stops', label: 'Rampa', type: 'ramp', default: [{ at: 0, color: '#000000' }, { at: 1, color: '#ffffff' }] }, pick('interpolation', 'Interpolação', 'linear', [['linear', 'Linear'], ['ease', 'Suave'], ['constant', 'Constante']])] },
	hsv: { label: 'Matiz/Saturação/Valor', category: 'Cor', inputs: [f('hue', 'Matiz', 0.5), f('saturation', 'Saturação', 1, 0, 2), f('value', 'Valor', 1, 0, 2), c('color', 'Cor', '#cccccc')], outputs: [out('color', 'Cor', 'color')], props: [] },
	brightContrast: { label: 'Brilho/Contraste', category: 'Cor', inputs: [c('color', 'Cor', '#cccccc'), f('bright', 'Brilho', 0, -1, 1), f('contrast', 'Contraste', 0, -1, 1)], outputs: [out('color', 'Cor', 'color')], props: [] },
	gamma: { label: 'Gama', category: 'Cor', inputs: [c('color', 'Cor', '#cccccc'), f('gamma', 'Gama', 1, 0.01, 5)], outputs: [out('color', 'Cor', 'color')], props: [] },
	invert: { label: 'Inverter', category: 'Cor', inputs: [f('fac', 'Fator', 1), c('color', 'Cor', '#000000')], outputs: [out('color', 'Cor', 'color')], props: [] },

	mapping: { label: 'Mapeamento', category: 'Vetor', inputs: [v('vector', 'Vetor'), v('location', 'Posição', [0, 0, 0]), v('rotation', 'Rotação (graus)', [0, 0, 0]), v('scale', 'Escala', [1, 1, 1])], outputs: [out('vector', 'Vetor', 'vector')], props: [] },
	bump: { label: 'Relevo (Bump)', category: 'Vetor', inputs: [f('height', 'Altura', 0), f('strength', 'Força', 1, 0, 5)], outputs: [out('normal', 'Normal', 'vector')], props: [] },
	normalMap: { label: 'Mapa de normal', category: 'Vetor', inputs: [c('color', 'Cor', '#8080ff'), f('strength', 'Força', 1, 0, 5)], outputs: [out('normal', 'Normal', 'vector')], props: [] },

	math: { label: 'Matemática', category: 'Conversor', inputs: [f('a', 'A', 0.5, -100, 100), f('b', 'B', 0.5, -100, 100)], outputs: [out('value', 'Valor', 'float')], props: [pick('op', 'Operação', 'add', [['add', 'Somar'], ['subtract', 'Subtrair'], ['multiply', 'Multiplicar'], ['divide', 'Dividir'], ['power', 'Potência'], ['minimum', 'Mínimo'], ['maximum', 'Máximo'], ['greater', 'Maior que'], ['less', 'Menor que'], ['sine', 'Seno'], ['cosine', 'Cosseno'], ['absolute', 'Absoluto'], ['fract', 'Fração'], ['floor', 'Arredondar para baixo'], ['modulo', 'Módulo']]), { key: 'clamp', label: 'Limitar 0–1', type: 'bool', default: false }] },
	vectorMath: { label: 'Matemática vetorial', category: 'Conversor', inputs: [v('a', 'A', [0, 0, 0]), v('b', 'B', [0, 0, 0])], outputs: [out('vector', 'Vetor', 'vector'), out('value', 'Valor', 'float')], props: [pick('op', 'Operação', 'add', [['add', 'Somar'], ['subtract', 'Subtrair'], ['multiply', 'Multiplicar'], ['cross', 'Produto vetorial'], ['dot', 'Produto escalar'], ['length', 'Comprimento'], ['normalize', 'Normalizar']])] },
	mapRange: { label: 'Mapear intervalo', category: 'Conversor', inputs: [f('value', 'Valor', 0.5, -100, 100), f('fromMin', 'De mín.', 0, -100, 100), f('fromMax', 'De máx.', 1, -100, 100), f('toMin', 'Para mín.', 0, -100, 100), f('toMax', 'Para máx.', 1, -100, 100)], outputs: [out('value', 'Valor', 'float')], props: [] },
	separate: { label: 'Separar RGB/XYZ', category: 'Conversor', inputs: [v('vector', 'Vetor', [0, 0, 0])], outputs: [out('x', 'R / X', 'float'), out('y', 'G / Y', 'float'), out('z', 'B / Z', 'float')], props: [] },
	combine: { label: 'Combinar RGB/XYZ', category: 'Conversor', inputs: [f('x', 'R / X', 0, -100, 100), f('y', 'G / Y', 0, -100, 100), f('z', 'B / Z', 0, -100, 100)], outputs: [out('vector', 'Vetor', 'vector')], props: [] }
} satisfies Record<string, NodeDef>;

export type NodeType = keyof typeof NODES;

export const nodeDef = (type: NodeType): NodeDef => NODES[type];

export function createNode(type: NodeType, id: string, x = 0, y = 0, values: Record<string, PropValue> = {}): GraphNode {
	const def = nodeDef(type);
	const base: Record<string, PropValue> = {};
	for (const s of [...def.inputs, ...def.props]) if (s.default !== undefined) base[s.key] = structuredCopy(s.default);
	return { id, type, x, y, values: { ...base, ...values } };
}

const structuredCopy = (value: PropValue): PropValue => (typeof value === 'object' ? (JSON.parse(JSON.stringify(value)) as PropValue) : value);

export function defaultGraph(values: Record<string, PropValue> = {}): ShaderGraph {
	return {
		nodes: [createNode('principled', 'bsdf', 0, 0, values), createNode('output', 'out', 260, 0)],
		links: [{ from: 'bsdf', out: 'bsdf', to: 'out', in: 'surface' }]
	};
}

/** Existe caminho de a até b seguindo as ligações? */
function reaches(g: ShaderGraph, a: string, b: string): boolean {
	const stack = [a];
	const seen = new Set<string>();
	while (stack.length) {
		const n = stack.pop()!;
		if (n === b) return true;
		if (seen.has(n)) continue;
		seen.add(n);
		for (const l of g.links) if (l.from === n) stack.push(l.to);
	}
	return false;
}

/** Liga dois sockets. Uma entrada aceita uma ligação; ciclos e shader com valor são recusados. */
export function connect(g: ShaderGraph, link: GraphLink): ShaderGraph | null {
	const from = g.nodes.find((n) => n.id === link.from);
	const to = g.nodes.find((n) => n.id === link.to);
	if (!from || !to) return null;
	const o = nodeDef(from.type).outputs.find((s) => s.key === link.out);
	const i = nodeDef(to.type).inputs.find((s) => s.key === link.in);
	if (!o || !i || (o.type === 'shader') !== (i.type === 'shader') || reaches(g, link.to, link.from)) return null;
	return { nodes: g.nodes, links: [...g.links.filter((l) => l.to !== link.to || l.in !== link.in), link] };
}

export function removeNodes(g: ShaderGraph, ids: ReadonlySet<string>): ShaderGraph {
	const drop = new Set([...ids].filter((id) => g.nodes.find((n) => n.id === id)?.type !== 'output'));
	return { nodes: g.nodes.filter((n) => !drop.has(n.id)), links: g.links.filter((l) => !drop.has(l.from) && !drop.has(l.to)) };
}

export function setNodeValue(g: ShaderGraph, id: string, key: string, value: PropValue): ShaderGraph {
	return { ...g, nodes: g.nodes.map((n) => (n.id === id ? { ...n, values: { ...n.values, [key]: value } } : n)) };
}

/** Imagem que alimenta direto uma entrada do Principled (é onde a pintura de textura escreve). */
export function imageFor(g: ShaderGraph, input: string): string | null {
	const bsdf = g.nodes.find((n) => n.type === 'principled');
	const link = g.links.find((l) => l.to === bsdf?.id && l.in === input);
	let node = g.nodes.find((n) => n.id === link?.from);
	// Mapa de normal ou relevo ficam entre a imagem e o Principled
	if (node?.type === 'normalMap' || node?.type === 'bump') {
		const inner = g.links.find((l) => l.to === node!.id && (l.in === 'color' || l.in === 'height'));
		node = g.nodes.find((n) => n.id === inner?.from);
	}
	return node?.type === 'image' && node.values.image ? String(node.values.image) : null;
}
