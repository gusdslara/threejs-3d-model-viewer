/**
 * Operadores do modo de edição. Cada um declara menu, atalho e parâmetros; a interface e o
 * painel "Ajustar última operação" são gerados daqui.
 */
import * as ops from '../mesh/edit-ops';
import type { ParamSpec, ParamValue } from '../mesh/modifiers';
import { edgeVerts, len, mul, sub, add, type PolyMesh, type Vec3 } from '../mesh/poly-mesh';
import { selectAll, selectVerts, type SelectMode, type Selection } from '../mesh/selection';
import * as uv from '../mesh/uv';

export interface OpContext {
	mesh: PolyMesh;
	sel: Selection;
	mode: SelectMode;
	/** Cursor 3D no espaço do objeto. */
	cursor: Vec3;
	/** Direita e cima da câmera no espaço do objeto. */
	view: [Vec3, Vec3];
}

export type OpMenu = 'Malha' | 'Vértice' | 'Aresta' | 'Face' | 'UV' | 'Apagar';

export interface MeshOperator {
	id: string;
	label: string;
	menu: OpMenu;
	key?: string;
	params?: ParamSpec[];
	/** O que precisa estar selecionado; sem isso o botão fica desligado. */
	needs?: 'vert' | 'edge' | 'face';
	/** Depois de rodar, entra em mover (como o Extrude). */
	thenMove?: boolean;
	run(c: OpContext, p: Record<string, ParamValue>): Selection;
}

const num = (key: string, label: string, def: number, min: number, max: number, step = 0.01): ParamSpec => ({ key, label, type: 'number', default: def, min, max, step });
const flag = (key: string, label: string, def: boolean): ParamSpec => ({ key, label, type: 'bool', default: def });
const axis = (def = '0'): ParamSpec => ({ key: 'axis', label: 'Eixo', type: 'select', default: def, options: ['X', 'Y', 'Z'].map((label, i) => ({ value: String(i), label })) });
const n = (p: Record<string, ParamValue>, k: string): number => Number(p[k]);
const ax = (p: Record<string, ParamValue>): 0 | 1 | 2 => Number(p.axis) as 0 | 1 | 2;

/** Faces escolhidas ou, sem seleção, todas. */
const scope = (c: OpContext): Selection => (c.sel.faces.size ? c.sel : selectAll(c.mesh));
const same = (c: OpContext, change: () => void): Selection => {
	change();
	return c.sel;
};

/** Tamanho típico das arestas escolhidas, para os valores iniciais combinarem com o modelo. */
export function typicalSize(m: PolyMesh, s: Selection): number {
	const edges = s.edges.size ? [...s.edges] : [...m.topology().edges.keys()];
	const list = edges.slice(0, 500).map((k) => {
		const [a, b] = edgeVerts(k);
		return len(sub(m.getVert(a), m.getVert(b)));
	});
	return list.length ? list.reduce((x, y) => x + y, 0) / list.length : 1;
}

const relative = (label: string, def: number, min = 0, max = 1): ParamSpec => num('amount', label, def, min, max, 0.01);

export const MESH_OPERATORS: readonly MeshOperator[] = [
	{ id: 'extrude', label: 'Extrudar', menu: 'Malha', key: 'e', needs: 'vert', thenMove: true, run: (c) => ops.extrudeRegion(c.mesh, c.sel) },
	{ id: 'extrude-normal', label: 'Extrudar pela normal', menu: 'Face', needs: 'face', params: [num('offset', 'Distância', 0.3, -10, 10)], run: (c, p) => {
		const s = ops.extrudeRegion(c.mesh, c.sel);
		// Só o topo sobe: as normais são medidas nas faces selecionadas
		const lift = new Map<number, Vec3>();
		for (const fi of s.faces) for (const v of c.mesh.faces[fi]!.v) lift.set(v, add(lift.get(v) ?? [0, 0, 0], c.mesh.faceNormalRaw(c.mesh.faces[fi]!)));
		for (const [v, d] of lift) c.mesh.setVert(v, add(c.mesh.getVert(v), mul(d, n(p, 'offset') / (len(d) || 1))));
		return s;
	} },
	{ id: 'extrude-individual', label: 'Extrudar faces individuais', menu: 'Face', needs: 'face', params: [num('offset', 'Distância', 0.2, -10, 10)], run: (c, p) => ops.extrudeIndividual(c.mesh, c.sel, { offset: n(p, 'offset') }) },
	{ id: 'inset', label: 'Inset', menu: 'Face', key: 'i', needs: 'face', params: [num('thickness', 'Espessura', 0.15, 0, 5), num('depth', 'Profundidade', 0, -5, 5), flag('individual', 'Individual', false)], run: (c, p) => ops.insetFaces(c.mesh, c.sel, { thickness: n(p, 'thickness'), depth: n(p, 'depth'), individual: Boolean(p.individual) }) },
	{ id: 'bevel', label: 'Bevel', menu: 'Aresta', key: 'ctrl+b', needs: 'edge', params: [num('width', 'Largura', 0.15, 0, 5), num('segments', 'Segmentos', 1, 1, 12, 1)], run: (c, p) => ops.bevelEdges(c.mesh, c.sel, { width: n(p, 'width'), segments: n(p, 'segments') }) },
	{ id: 'bevel-verts', label: 'Bevel de vértices', menu: 'Vértice', key: 'ctrl+shift+b', needs: 'vert', params: [num('width', 'Largura', 0.15, 0, 5)], run: (c, p) => ops.bevelEdges(c.mesh, c.sel, { width: n(p, 'width'), segments: 1, vertices: true }) },
	{ id: 'loop-cut', label: 'Loop Cut', menu: 'Aresta', key: 'ctrl+r', needs: 'edge', params: [num('cuts', 'Cortes', 1, 1, 50, 1), num('slide', 'Deslizar', 0, -1, 1)], run: (c, p) => {
		const key = [...c.sel.edges].pop()!;
		return ops.loopCut(c.mesh, key, { cuts: n(p, 'cuts'), slide: n(p, 'slide') });
	} },
	{ id: 'subdivide', label: 'Subdividir', menu: 'Aresta', needs: 'edge', params: [num('cuts', 'Níveis', 1, 1, 5, 1), num('smooth', 'Suavidade', 0, 0, 1, 0.05)], run: (c, p) => ops.subdivide(c.mesh, c.sel, { cuts: n(p, 'cuts'), smooth: n(p, 'smooth') }) },
	{ id: 'bisect', label: 'Bisect (cortar por plano)', menu: 'Malha', params: [axis(), num('offset', 'Posição', 0, -10, 10), flag('inner', 'Apagar lado negativo', false), flag('outer', 'Apagar lado positivo', false), flag('fill', 'Tampar', true)], run: (c, p) => {
		const normal: Vec3 = [0, 0, 0];
		normal[ax(p)] = 1;
		return ops.bisect(c.mesh, c.sel, { point: mul(normal, n(p, 'offset')), normal, clearInner: Boolean(p.inner), clearOuter: Boolean(p.outer), fill: Boolean(p.fill) });
	} },
	{ id: 'spin', label: 'Spin', menu: 'Malha', needs: 'vert', params: [axis('1'), num('angle', 'Ângulo', 90, -360, 360, 1), num('steps', 'Passos', 9, 1, 128, 1), num('rise', 'Avanço', 0, -10, 10)], run: (c, p) => ops.spin(c.mesh, c.sel, { axis: ax(p), angle: n(p, 'angle'), steps: n(p, 'steps'), rise: n(p, 'rise'), center: c.cursor }) },
	{ id: 'duplicate', label: 'Duplicar', menu: 'Malha', key: 'shift+d', needs: 'vert', thenMove: true, run: (c) => ops.duplicateElements(c.mesh, c.sel) },
	{ id: 'split', label: 'Dividir (soltar faces)', menu: 'Malha', key: 'y', needs: 'face', thenMove: true, run: (c) => ops.splitOff(c.mesh, c.sel) },
	{ id: 'symmetrize', label: 'Simetrizar', menu: 'Malha', params: [axis(), flag('positive', 'Copiar do lado positivo', true)], run: (c, p) => ops.symmetrize(c.mesh, ax(p), Boolean(p.positive)) },
	{ id: 'mirror', label: 'Espelhar', menu: 'Malha', key: 'ctrl+m', needs: 'vert', params: [axis()], run: (c, p) => same(c, () => ops.mirrorVerts(c.mesh, c.sel, ax(p))) },
	{ id: 'smooth-verts', label: 'Suavizar vértices', menu: 'Vértice', needs: 'vert', params: [num('factor', 'Fator', 0.5, 0, 1), num('repeat', 'Repetir', 1, 1, 50, 1)], run: (c, p) => same(c, () => ops.smoothVerts(c.mesh, c.sel.verts, { factor: n(p, 'factor'), repeat: n(p, 'repeat') })) },
	{ id: 'shrink', label: 'Encolher/Engordar', menu: 'Vértice', key: 'alt+s', needs: 'vert', params: [num('offset', 'Distância', 0.1, -5, 5)], run: (c, p) => same(c, () => ops.shrinkFatten(c.mesh, c.sel.verts, n(p, 'offset'))) },
	{ id: 'to-sphere', label: 'Para esfera', menu: 'Vértice', key: 'alt+shift+s', needs: 'vert', params: [num('factor', 'Fator', 1, 0, 1)], run: (c, p) => same(c, () => ops.toSphere(c.mesh, c.sel.verts, n(p, 'factor'))) },
	{ id: 'randomize', label: 'Randomizar', menu: 'Vértice', needs: 'vert', params: [relative('Quantidade', 0.05), num('seed', 'Semente', 0, 0, 1000, 1)], run: (c, p) => same(c, () => ops.randomizeVerts(c.mesh, c.sel.verts, { amount: n(p, 'amount'), seed: n(p, 'seed') })) },
	{ id: 'merge', label: 'Mesclar', menu: 'Vértice', key: 'm', needs: 'vert', params: [{ key: 'kind', label: 'Onde', type: 'select', default: 'center', options: [{ value: 'center', label: 'No centro' }, { value: 'first', label: 'No primeiro' }, { value: 'last', label: 'No último' }, { value: 'collapse', label: 'Colapsar' }] }], run: (c, p) => ops.mergeVerts(c.mesh, c.sel, p.kind as ops.MergeKind) },
	{ id: 'merge-distance', label: 'Mesclar por distância', menu: 'Vértice', params: [num('distance', 'Distância', 0.001, 0, 1, 0.001)], run: (c, p) => {
		const { map } = ops.mergeByDistance(c.mesh, c.sel.verts.size ? c.sel.verts : selectAll(c.mesh).verts, n(p, 'distance'));
		return selectVerts(c.mesh, [...c.sel.verts].map((v) => map[v]!).filter((v) => v >= 0));
	} },
	{ id: 'connect', label: 'Ligar vértices', menu: 'Vértice', key: 'j', needs: 'vert', run: (c) => ops.connectVerts(c.mesh, c.sel) },
	{ id: 'fill', label: 'Criar face/aresta', menu: 'Face', key: 'f', needs: 'vert', run: (c) => ops.makeFace(c.mesh, c.sel) },
	{ id: 'fill-holes', label: 'Tampar buracos', menu: 'Face', run: (c) => ops.fillHoles(c.mesh, c.sel) },
	{ id: 'bridge', label: 'Ligar laços (Bridge)', menu: 'Aresta', needs: 'edge', params: [num('twist', 'Torção', 0, -32, 32, 1)], run: (c, p) => ops.bridgeLoops(c.mesh, c.sel, { twist: n(p, 'twist') }) },
	{ id: 'edge-slide', label: 'Deslizar aresta', menu: 'Aresta', key: 'g g', needs: 'edge', params: [num('factor', 'Fator', 0.25, -1, 1)], run: (c, p) => same(c, () => ops.edgeSlide(c.mesh, c.sel, n(p, 'factor'))) },
	{ id: 'triangulate', label: 'Triangular', menu: 'Face', key: 'ctrl+t', needs: 'face', run: (c) => ops.triangulate(c.mesh, c.sel) },
	{ id: 'tris-quads', label: 'Triângulos para quads', menu: 'Face', key: 'alt+j', needs: 'face', params: [num('angle', 'Ângulo máximo', 40, 0, 180, 1)], run: (c, p) => ops.trisToQuads(c.mesh, c.sel, { angle: n(p, 'angle') }) },
	{ id: 'poke', label: 'Poke', menu: 'Face', needs: 'face', params: [num('offset', 'Altura', 0, -5, 5)], run: (c, p) => ops.pokeFaces(c.mesh, c.sel, { offset: n(p, 'offset') }) },
	{ id: 'shade-smooth', label: 'Sombreado suave', menu: 'Face', run: (c) => same(c, () => scope(c).faces.forEach((f) => (c.mesh.faces[f]!.smooth = true))) },
	{ id: 'shade-flat', label: 'Sombreado plano', menu: 'Face', run: (c) => same(c, () => scope(c).faces.forEach((f) => (c.mesh.faces[f]!.smooth = false))) },
	{ id: 'normals-out', label: 'Recalcular normais', menu: 'Malha', key: 'shift+n', params: [flag('inside', 'Para dentro', false)], run: (c, p) => same(c, () => ops.recalcNormals(c.mesh, Boolean(p.inside))) },
	{ id: 'normals-flip', label: 'Inverter normais', menu: 'Malha', needs: 'face', run: (c) => same(c, () => ops.flipFaces(c.mesh, c.sel.faces)) },
	{ id: 'seam-mark', label: 'Marcar costura', menu: 'UV', needs: 'edge', run: (c) => same(c, () => c.sel.edges.forEach((k) => c.mesh.seams.add(k))) },
	{ id: 'seam-clear', label: 'Limpar costura', menu: 'UV', needs: 'edge', run: (c) => same(c, () => c.sel.edges.forEach((k) => c.mesh.seams.delete(k))) },
	{ id: 'seam-angle', label: 'Costuras por ângulo', menu: 'UV', params: [num('angle', 'Ângulo', 40, 1, 180, 1)], run: (c, p) => same(c, () => uv.seamsFromAngle(c.mesh, n(p, 'angle'))) },
	{ id: 'uv-unwrap', label: 'Unwrap', menu: 'UV', key: 'u', params: [num('margin', 'Margem', 0.01, 0, 0.1, 0.002)], run: (c, p) => same(c, () => uv.unwrap(c.mesh, scope(c).faces, n(p, 'margin'))) },
	{ id: 'uv-smart', label: 'Smart UV Project', menu: 'UV', params: [num('angle', 'Limite de ângulo', 66, 1, 89, 1), num('margin', 'Margem', 0.01, 0, 0.1, 0.002)], run: (c, p) => same(c, () => uv.smartProject(c.mesh, scope(c).faces, { angle: n(p, 'angle'), margin: n(p, 'margin') })) },
	{ id: 'uv-cube', label: 'Projeção em cubo', menu: 'UV', run: (c) => same(c, () => projectAndPack(c, (f) => uv.cubeProject(c.mesh, f))) },
	{ id: 'uv-cylinder', label: 'Projeção em cilindro', menu: 'UV', run: (c) => same(c, () => uv.roundProject(c.mesh, scope(c).faces, 'cylinder')) },
	{ id: 'uv-sphere', label: 'Projeção em esfera', menu: 'UV', run: (c) => same(c, () => uv.roundProject(c.mesh, scope(c).faces, 'sphere')) },
	{ id: 'uv-view', label: 'Projetar da vista', menu: 'UV', run: (c) => same(c, () => projectAndPack(c, (f) => uv.projectPlanar(c.mesh, f, c.view))) },
	{ id: 'uv-pack', label: 'Empacotar ilhas', menu: 'UV', params: [num('margin', 'Margem', 0.01, 0, 0.1, 0.002)], run: (c, p) => same(c, () => uv.packIslands(c.mesh, uv.uvIslands(c.mesh, scope(c).faces, 'uv'), n(p, 'margin'))) },
	{ id: 'delete-verts', label: 'Apagar vértices', menu: 'Apagar', needs: 'vert', run: (c) => ops.deleteElements(c.mesh, c.sel, 'verts') },
	{ id: 'delete-edges', label: 'Apagar arestas', menu: 'Apagar', needs: 'edge', run: (c) => ops.deleteElements(c.mesh, c.sel, 'edges') },
	{ id: 'delete-faces', label: 'Apagar faces', menu: 'Apagar', needs: 'face', run: (c) => ops.deleteElements(c.mesh, c.sel, 'faces') },
	{ id: 'delete-only-faces', label: 'Apagar só as faces', menu: 'Apagar', needs: 'face', run: (c) => ops.deleteElements(c.mesh, c.sel, 'only-faces') },
	{ id: 'dissolve', label: 'Dissolver', menu: 'Apagar', key: 'ctrl+x', needs: 'vert', run: (c) => ops.dissolve(c.mesh, c.sel, c.mode) }
];

function projectAndPack(c: OpContext, project: (faces: Set<number>) => void): void {
	const faces = scope(c).faces;
	project(faces);
	uv.packIslands(c.mesh, uv.uvIslands(c.mesh, faces, 'uv'));
}

export const findOperator = (id: string): MeshOperator => MESH_OPERATORS.find((o) => o.id === id)!;

/** Valores iniciais; larguras e distâncias acompanham o tamanho do que está selecionado. */
export function defaultParams(op: MeshOperator, c: { mesh: PolyMesh; sel: Selection }): Record<string, ParamValue> {
	const size = typicalSize(c.mesh, c.sel);
	const scaled = new Set(['width', 'thickness', 'amount']);
	return Object.fromEntries((op.params ?? []).map((p) => {
		const isLength = p.type === 'number' && (scaled.has(p.key) || (p.key === 'offset' && op.id !== 'bisect'));
		return [p.key, isLength ? Number((Number(p.default) * Math.min(size, 10)).toPrecision(2)) : p.default];
	}));
}

export function canRun(op: MeshOperator, s: Selection): boolean {
	return !op.needs || (op.needs === 'vert' ? s.verts : op.needs === 'edge' ? s.edges : s.faces).size > 0;
}
