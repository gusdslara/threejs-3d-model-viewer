import { MESH_PRIMITIVES } from '$lib/core/mesh/primitives';
import { RIG_PRESETS } from '$lib/core/mesh/skinning';
import { canRun, MESH_OPERATORS, type OpMenu } from '$lib/core/editor/operators';
import type { EditorState } from '$lib/state/editor.svelte';
import type { MenuItem, MenuSection } from './PopMenu.svelte';

/** "ctrl+shift+b" → "Ctrl Shift B" */
export const keyLabel = (key?: string): string | undefined => key?.split('+').map((k) => k.charAt(0).toUpperCase() + k.slice(1)).join(' ');

export function addMenu(ed: EditorState, onimport: () => void): MenuSection[] {
	return [
		{ title: 'Malha', items: MESH_PRIMITIVES.map((p) => ({ label: p.label, run: () => ed.addMesh(p.id) })) },
		{ title: 'Luz', items: ([['point', 'Luz pontual'], ['sun', 'Sol'], ['spot', 'Spot'], ['area', 'Luz de área']] as const).map(([id, label]) => ({ label, run: () => ed.addObject('light', id) })) },
		{ title: 'Outros', items: [
			{ label: 'Armature (osso)', run: () => ed.addObject('armature') },
			{ label: 'Câmera na vista atual', run: () => ed.addObject('camera') },
			{ label: 'Vazio', run: () => ed.addObject('empty') },
			{ label: 'Importar modelo…', run: onimport }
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
			{ label: 'Laço de arestas', key: 'Alt clique', disabled: !ed.sel.edges.size, run: () => ed.selectMore('loop') },
			{ label: 'Anel de arestas', disabled: !ed.sel.edges.size, run: () => ed.selectMore('ring') },
			{ label: 'Conectados', key: 'L', disabled: !ed.sel.verts.size, run: () => ed.selectMore('linked') },
			{ label: 'Mais', key: 'Ctrl +', run: () => ed.selectMore('grow') },
			{ label: 'Menos', key: 'Ctrl -', run: () => ed.selectMore('shrink') },
			{ label: 'Bordas abertas', run: () => ed.selectMore('boundary') },
			{ label: 'Arestas vivas', run: () => ed.selectMore('sharp') }
		] }] : [])
	];
}

const operators = (ed: EditorState, menu: OpMenu): MenuItem[] =>
	MESH_OPERATORS.filter((o) => o.menu === menu).map((o) => ({ label: o.label, key: keyLabel(o.key), disabled: !canRun(o, ed.sel), run: () => ed.runOperator(o.id) }));

export function meshMenus(ed: EditorState): { label: string; sections: MenuSection[] }[] {
	const menus: OpMenu[] = ['Malha', 'Vértice', 'Aresta', 'Face', 'UV', 'Apagar'];
	return menus.map((label) => ({
		label,
		sections: [
			{ items: operators(ed, label) },
			...(label === 'Malha' ? [{ title: 'Separar em objetos', items: [
				{ label: 'Seleção', key: 'P', disabled: !ed.sel.faces.size, run: () => ed.separate('selection') },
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
			{ label: 'Duplicar', key: 'Shift D', disabled: none, run: () => ed.duplicate() },
			{ label: 'Juntar', key: 'Ctrl J', disabled: many, run: () => ed.join() },
			{ label: 'Apagar', key: 'X', disabled: none, run: () => ed.deleteSelected() },
			{ label: 'Ocultar', key: 'H', disabled: none, run: () => ed.hide(false) },
			{ label: 'Mostrar tudo', key: 'Alt H', run: () => ed.hide(true) }
		] },
		{ title: 'Boolean (o último selecionado é cortado)', items: [
			{ label: 'Diferença', disabled: many, run: () => ed.quickBoolean('difference') },
			{ label: 'União', disabled: many, run: () => ed.quickBoolean('union') },
			{ label: 'Interseção', disabled: many, run: () => ed.quickBoolean('intersect') }
		] },
		{ title: 'Sombreado', items: [
			{ label: 'Suave', disabled: none, run: () => ed.shade(true) },
			{ label: 'Suavizar por ângulo (35°)', disabled: none, run: () => ed.shade(true, 35) },
			{ label: 'Plano', disabled: none, run: () => ed.shade(false) }
		] },
		{ title: 'Aplicar', items: [
			{ label: 'Todas as transformações', key: 'Ctrl A', disabled: none, run: () => ed.applyTransform('all') },
			{ label: 'Rotação', disabled: none, run: () => ed.applyTransform('rot') },
			{ label: 'Escala', disabled: none, run: () => ed.applyTransform('scale') }
		] },
		{ title: 'Origem', items: [
			{ label: 'No centro da malha', disabled: none, run: () => ed.setOrigin('center') },
			{ label: 'Na base', disabled: none, run: () => ed.setOrigin('bottom') },
			{ label: 'No cursor 3D', disabled: none, run: () => ed.setOrigin('cursor') }
		] },
		{ title: 'Pai e filhos', items: [
			{ label: 'Definir pai', key: 'Ctrl P', disabled: many, run: () => ed.setParent() },
			{ label: 'Soltar do pai', key: 'Alt P', disabled: none, run: () => ed.setParent(true) }
		] },
		{ title: 'Criar esqueleto', items: [
			...RIG_PRESETS.map((r) => ({ label: r.label, run: () => ed.addRig(r.id) })),
			{ label: 'Prender com pesos automáticos', disabled: many, run: () => ed.bindSkin() }
		] },
		{ title: 'Cursor 3D', items: [
			{ label: 'Cursor para a origem', key: 'Shift C', run: () => ed.snapTo('cursor-origin') },
			{ label: 'Cursor para a seleção', disabled: none, run: () => ed.snapTo('cursor-selected') },
			{ label: 'Seleção para o cursor', disabled: none, run: () => ed.snapTo('selected-cursor') }
		] }
	];
}

export function boneMenu(ed: EditorState): MenuSection[] {
	return ed.mode === 'pose'
		? [{ items: [
			{ label: 'Limpar pose do osso', key: 'Alt R', disabled: !ed.bone, run: () => ed.clearPose(false) },
			{ label: 'Limpar toda a pose', run: () => ed.clearPose(true) },
			{ label: 'Inserir keyframe', key: 'I', disabled: !ed.bone, run: () => ed.keySelected() }
		] }]
		: [{ items: [
			{ label: 'Extrudar osso', key: 'E', disabled: !ed.bone, run: () => ed.extrudeBone() },
			{ label: 'Simetrizar (.L para .R)', run: () => ed.symmetrizeBones() },
			{ label: 'Apagar osso', key: 'X', disabled: !ed.bone, run: () => ed.deleteBone() }
		] }];
}

export function viewMenu(ed: EditorState): MenuSection[] {
	const dock = (d: 'nodes' | 'uv' | 'timeline') => (): void => void (ed.dock = ed.dock === d ? 'none' : d);
	return [
		{ title: 'Vista', items: [
			{ label: 'Frente', key: 'Num 1', run: () => ed.lookFrom('front') },
			{ label: 'Direita', key: 'Num 3', run: () => ed.lookFrom('right') },
			{ label: 'De cima', key: 'Num 7', run: () => ed.lookFrom('top') },
			{ label: 'Atrás', run: () => ed.lookFrom('back') },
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
