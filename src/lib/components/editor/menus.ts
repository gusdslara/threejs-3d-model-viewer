import { MESH_PRIMITIVES } from '$lib/core/mesh/primitives';
import { RIG_PRESETS } from '$lib/core/mesh/skinning';
import { canRun, MESH_OPERATORS, type OpMenu } from '$lib/core/editor/operators';
import { MODE_LABELS, type EditorState } from '$lib/state/editor.svelte';
import type { MenuItem, MenuSection } from './PopMenu.svelte';

/** "ctrl+shift+b" → "Ctrl Shift B" */
export const keyLabel = (key?: string): string | undefined => key?.split('+').map((k) => k.charAt(0).toUpperCase() + k.slice(1)).join(' ');

/** O que a página abre em nome do editor. */
export interface EditorUi {
	importModel(): void;
	guide(): void;
	search(): void;
	help(): void;
}

const PICK = 'Selecione um objeto antes.';
const PICK_TWO = 'Selecione dois ou mais objetos antes (com Shift, ou ligando "Somar à seleção").';

/** Sem o que a ação precisa, o item fica apagado e explica o que falta. */
const needs = (ed: EditorState, missing: boolean, why: string, item: MenuItem): MenuItem => (missing ? { ...item, dim: true, run: () => ed.need(why) } : item);

export function addMenu(ed: EditorState, ui: EditorUi): MenuSection[] {
	return [
		{ items: [
			{ label: 'Desenhar forma…', key: 'D', run: () => ed.set('tool', 'draw') },
			{ label: 'Imagem de guia…', run: ui.guide },
			{ label: 'Importar modelo…', run: ui.importModel }
		] },
		{ title: 'Malha', items: MESH_PRIMITIVES.map((p) => ({ label: p.label, run: () => ed.addMesh(p.id) })).concat({ label: 'Boneco base', run: () => ed.addMannequin() }) },
		{ title: 'Luz', items: ([['point', 'Luz pontual'], ['sun', 'Sol'], ['spot', 'Spot'], ['area', 'Luz de área']] as const).map(([id, label]) => ({ label, run: () => ed.addObject('light', id) })) },
		{ title: 'Outros', items: [
			{ label: 'Armature (osso)', run: () => ed.addObject('armature') },
			{ label: 'Câmera na vista atual', run: () => ed.addObject('camera') },
			{ label: 'Vazio', run: () => ed.addObject('empty') }
		] }
	];
}

export function selectMenu(ed: EditorState): MenuSection[] {
	const edit = ed.mode === 'edit' && ed.object?.kind === 'mesh';
	return [
		{ items: [
			{ label: 'Tudo', key: 'A', run: () => ed.selectAll(true) },
			{ label: 'Nada', key: 'Alt A', run: () => ed.selectAll(false) },
			{ label: 'Inverter', key: 'Ctrl I', run: () => ed.selectMore('invert') }
		] },
		...(edit ? [{ items: [
			needs(ed, !ed.sel.edges.size, 'Selecione alguma aresta antes.', { label: 'Laço de arestas', key: 'Alt clique', run: () => ed.selectMore('loop') }),
			needs(ed, !ed.sel.edges.size, 'Selecione alguma aresta antes.', { label: 'Anel de arestas', run: () => ed.selectMore('ring') }),
			needs(ed, !ed.sel.verts.size, 'Selecione algum vértice antes.', { label: 'Conectados', key: 'L', run: () => ed.selectMore('linked') }),
			{ label: 'Mais', key: 'Ctrl +', run: () => ed.selectMore('grow') },
			{ label: 'Menos', key: 'Ctrl -', run: () => ed.selectMore('shrink') },
			{ label: 'Bordas abertas', run: () => ed.selectMore('boundary') },
			{ label: 'Arestas vivas', run: () => ed.selectMore('sharp') }
		] }] : [])
	];
}

const operators = (ed: EditorState, menu: OpMenu): MenuItem[] =>
	MESH_OPERATORS.filter((o) => o.menu === menu).map((o) => ({ label: o.label, key: keyLabel(o.key), dim: !canRun(o, ed.sel), run: () => ed.runOperator(o.id) }));

export function meshMenus(ed: EditorState): { label: string; sections: MenuSection[] }[] {
	const menus: OpMenu[] = ['Malha', 'Vértice', 'Aresta', 'Face', 'UV', 'Apagar'];
	return menus.map((label) => ({
		label,
		sections: [
			{ items: operators(ed, label) },
			...(label === 'Malha' ? [{ title: 'Separar em objetos', items: [
				needs(ed, !ed.sel.faces.size, 'Selecione alguma face antes.', { label: 'Seleção', key: 'P', run: () => ed.separate('selection') }),
				{ label: 'Partes soltas', run: () => ed.separate('loose') },
				{ label: 'Por material', run: () => ed.separate('material') }
			] }] : [])
		]
	}));
}

export function objectMenu(ed: EditorState): MenuSection[] {
	const none = !ed.selected.size;
	const many = ed.selected.size < 2;
	return [
		{ items: [
			needs(ed, none, PICK, { label: 'Duplicar', key: 'Shift D', run: () => ed.duplicate() }),
			needs(ed, many, PICK_TWO, { label: 'Juntar', key: 'Ctrl J', run: () => ed.join() }),
			{ label: 'Entrar na edição', key: 'Tab', dim: !ed.modes.includes('edit'), run: () => (ed.modes.includes('edit') ? ed.setMode('edit') : ed.need('Selecione uma malha antes.')) },
			needs(ed, none, PICK, { label: 'Copiar', key: 'Ctrl C', run: () => ed.copy() }),
			needs(ed, !ed.canPaste, 'Copie um objeto antes.', { label: 'Colar', key: 'Ctrl V', run: () => ed.paste() }),
			needs(ed, none, PICK, { label: 'Colocar no chão', run: () => ed.dropToFloor() }),
			needs(ed, none, PICK, { label: 'Apagar', key: 'X', run: () => ed.deleteSelected() }),
			needs(ed, none, PICK, { label: 'Ocultar', key: 'H', run: () => ed.hide(false) }),
			{ label: 'Mostrar tudo', key: 'Alt H', run: () => ed.hide(true) }
		] },
		{ title: 'Facilitar a modelagem', items: [
			{ label: 'Simetria: modelar um lado só', checked: ed.hasMirror, run: () => ed.toggleSymmetry() },
			{ label: 'Suavizar (subdivisão)', checked: ed.hasSubsurf, run: () => ed.toggleSubsurf() }
		] },
		{ title: 'Boolean (o último selecionado é cortado)', items: [
			needs(ed, many, PICK_TWO, { label: 'Diferença', run: () => ed.quickBoolean('difference') }),
			needs(ed, many, PICK_TWO, { label: 'União', run: () => ed.quickBoolean('union') }),
			needs(ed, many, PICK_TWO, { label: 'Interseção', run: () => ed.quickBoolean('intersect') })
		] },
		{ title: 'Sombreado', items: [
			needs(ed, none, PICK, { label: 'Suave', run: () => ed.shade(true) }),
			needs(ed, none, PICK, { label: 'Suavizar por ângulo (35°)', run: () => ed.shade(true, 35) }),
			needs(ed, none, PICK, { label: 'Plano', run: () => ed.shade(false) })
		] },
		{ title: 'Aplicar', items: [
			needs(ed, none, PICK, { label: 'Todas as transformações', key: 'Ctrl A', run: () => ed.applyTransform('all') }),
			needs(ed, none, PICK, { label: 'Rotação', run: () => ed.applyTransform('rot') }),
			needs(ed, none, PICK, { label: 'Escala', run: () => ed.applyTransform('scale') })
		] },
		{ title: 'Origem', items: [
			needs(ed, none, PICK, { label: 'No centro da malha', run: () => ed.setOrigin('center') }),
			needs(ed, none, PICK, { label: 'Na base', run: () => ed.setOrigin('bottom') }),
			needs(ed, none, PICK, { label: 'No cursor 3D', run: () => ed.setOrigin('cursor') })
		] },
		{ title: 'Pai e filhos', items: [
			needs(ed, many, PICK_TWO, { label: 'Definir pai', key: 'Ctrl P', run: () => ed.setParent() }),
			needs(ed, none, PICK, { label: 'Soltar do pai', key: 'Alt P', run: () => ed.setParent(true) })
		] },
		{ title: 'Criar esqueleto', items: [
			...RIG_PRESETS.map((r) => ({ label: r.label, run: () => ed.addRig(r.id) })),
			needs(ed, many, PICK_TWO, { label: 'Prender com pesos automáticos', run: () => ed.bindSkin() })
		] },
		{ title: 'Cursor 3D', items: [
			{ label: 'Cursor para a origem', key: 'Shift C', run: () => ed.snapTo('cursor-origin') },
			needs(ed, none, PICK, { label: 'Cursor para a seleção', run: () => ed.snapTo('cursor-selected') }),
			needs(ed, none, PICK, { label: 'Seleção para o cursor', run: () => ed.snapTo('selected-cursor') })
		] }
	];
}

export function boneMenu(ed: EditorState): MenuSection[] {
	return ed.mode === 'pose'
		? [{ items: [
			needs(ed, !ed.bone, 'Selecione um osso antes.', { label: 'Limpar pose do osso', key: 'Alt R', run: () => ed.clearPose(false) }),
			{ label: 'Limpar toda a pose', run: () => ed.clearPose(true) },
			needs(ed, !ed.bone, 'Selecione um osso antes.', { label: 'Inserir keyframe', key: 'I', run: () => ed.keySelected() })
		] }]
		: [{ items: [
			needs(ed, !ed.bone, 'Selecione um osso antes.', { label: 'Extrudar osso', key: 'E', run: () => ed.extrudeBone() }),
			{ label: 'Simetrizar (.L para .R)', run: () => ed.symmetrizeBones() },
			needs(ed, !ed.bone, 'Selecione um osso antes.', { label: 'Apagar osso', key: 'X', run: () => ed.deleteBone() })
		] }];
}

const QUICK: Record<'vert' | 'edge' | 'face', string[]> = {
	vert: ['extrude', 'merge', 'connect', 'fill', 'bevel-verts', 'smooth-verts', 'delete-verts', 'dissolve'],
	edge: ['extrude', 'bevel', 'loop-cut', 'subdivide', 'bridge', 'edge-slide', 'fill', 'delete-edges', 'dissolve'],
	face: ['extrude', 'inset', 'extrude-normal', 'subdivide', 'poke', 'bridge', 'duplicate', 'delete-faces']
};

/** Botão direito ou dedo parado: só o que serve para o que está ali. */
export function contextMenu(ed: EditorState, ui: EditorUi): MenuSection[] {
	if (ed.mode === 'pose' || (ed.mode === 'edit' && ed.object?.kind === 'armature')) return boneMenu(ed);
	const frame: MenuItem = { label: 'Enquadrar', key: '.', run: () => ed.frameSelected() };
	if (ed.mode === 'edit') return [
		{ title: { vert: 'Vértices', edge: 'Arestas', face: 'Faces' }[ed.selectMode], items: QUICK[ed.selectMode].map((id) => MESH_OPERATORS.find((o) => o.id === id)!).map((o) => ({ label: o.label, key: keyLabel(o.key), dim: !canRun(o, ed.sel), run: () => ed.runOperator(o.id) })) },
		{ items: [
			{ label: 'Laço de arestas', key: 'Alt clique', dim: !ed.sel.edges.size, run: () => (ed.sel.edges.size ? ed.selectMore('loop') : ed.need('Selecione alguma aresta antes.')) },
			{ label: 'Conectados', key: 'L', dim: !ed.sel.verts.size, run: () => (ed.sel.verts.size ? ed.selectMore('linked') : ed.need('Selecione algum vértice antes.')) },
			frame,
			{ label: 'Sair da edição', key: 'Tab', run: () => ed.setMode('object') }
		] }
	];
	if (!ed.selected.size) return [...addMenu(ed, ui).slice(0, 2), { items: [frame] }];
	const mesh = ed.object?.kind === 'mesh';
	return [
		{ title: ed.object?.name, items: [
			...(ed.modes.includes('edit') ? [{ label: 'Editar', key: 'Tab', run: () => ed.setMode('edit') }] : []),
			...(mesh ? [{ label: 'Esculpir', key: 'Ctrl Tab', run: () => ed.setMode('sculpt') }] : []),
			{ label: 'Duplicar', key: 'Shift D', run: () => ed.duplicate() },
			...(ed.selected.size > 1 ? [{ label: 'Juntar', key: 'Ctrl J', run: () => ed.join() }] : []),
			{ label: 'Colocar no chão', run: () => ed.dropToFloor() },
			frame,
			{ label: 'Ocultar', key: 'H', run: () => ed.hide(false) },
			{ label: 'Apagar', key: 'X', run: () => ed.deleteSelected() }
		] },
		...(mesh ? [{ items: [
			{ label: 'Simetria: modelar um lado só', checked: ed.hasMirror, run: () => ed.toggleSymmetry() },
			{ label: 'Suavizar (subdivisão)', checked: ed.hasSubsurf, run: () => ed.toggleSubsurf() }
		] }] : [])
	];
}

/** Tudo o que o modo atual oferece, para a busca. */
export function allCommands(ed: EditorState, ui: EditorUi): { group: string; item: MenuItem }[] {
	const mesh = ed.mode === 'edit' && ed.object?.kind === 'mesh';
	const groups: { label: string; sections: MenuSection[] }[] = [
		{ label: 'Modo', sections: [{ items: ed.modes.filter((m) => m !== ed.mode).map((m) => ({ label: 'Modo ' + MODE_LABELS[m], run: () => ed.setMode(m) })) }] },
		...(mesh ? meshMenus(ed) : ed.mode === 'object' ? [{ label: 'Objeto', sections: objectMenu(ed) }] : ed.mode === 'pose' || ed.mode === 'edit' ? [{ label: 'Ossos', sections: boneMenu(ed) }] : []),
		...(mesh || ed.mode === 'object' ? [{ label: 'Adicionar', sections: addMenu(ed, ui) }, { label: 'Selecionar', sections: selectMenu(ed) }] : []),
		{ label: 'Vista', sections: viewMenu(ed, ui).map((s) => ({ ...s, items: s.items.filter((i) => i.run !== ui.search) })) }
	];
	return groups.flatMap((g) => g.sections.flatMap((s) => s.items.map((item) => ({ group: s.title && s.title !== g.label ? g.label + ' › ' + s.title : g.label, item }))));
}

export function viewMenu(ed: EditorState, ui: EditorUi): MenuSection[] {
	const dock = (d: 'nodes' | 'uv' | 'timeline') => (): void => void (ed.dock = ed.dock === d ? 'none' : d);
	return [
		{ items: [
			{ label: 'Buscar comando…', key: 'F3', run: ui.search },
			{ label: 'Gestos e atalhos', key: '?', run: ui.help }
		] },
		{ title: 'Vista', items: [
			{ label: 'Frente', key: 'Num 1', run: () => ed.lookFrom('front') },
			{ label: 'Direita', key: 'Num 3', run: () => ed.lookFrom('right') },
			{ label: 'De cima', key: 'Num 7', run: () => ed.lookFrom('top') },
			{ label: 'Atrás', key: 'Ctrl Num 1', run: () => ed.lookFrom('back') },
			{ label: 'Esquerda', key: 'Ctrl Num 3', run: () => ed.lookFrom('left') },
			{ label: 'De baixo', key: 'Ctrl Num 7', run: () => ed.lookFrom('bottom') },
			{ label: 'Livre em perspectiva', run: () => ed.lookFree() },
			{ label: 'Travar giro da vista', checked: ed.viewLock, run: () => ed.toggleLock() },
			{ label: 'Enquadrar seleção', key: '.', run: () => ed.frameSelected() },
			{ label: 'Ortográfica', key: 'Num 5', checked: ed.ortho, run: () => ed.toggleOrtho() },
			{ label: 'Raio X', key: 'Alt Z', checked: ed.xray, run: () => ed.set('xray', !ed.xray) },
			{ label: 'Ajudas na cena', checked: ed.overlays, run: () => ed.set('overlays', !ed.overlays) }
		] },
		{ title: 'Editores', items: [
			{ label: 'Nós do material', checked: ed.dock === 'nodes', run: dock('nodes') },
			{ label: 'Editor de UV', checked: ed.dock === 'uv', run: dock('uv') },
			{ label: 'Linha do tempo', checked: ed.dock === 'timeline', run: dock('timeline') }
		] }
	];
}
