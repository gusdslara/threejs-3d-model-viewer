<script lang="ts">
	import { ArrowDown, ArrowUp, Box, Camera, ChevronRight, Eye, EyeOff, Image as ImageIcon, Lightbulb, Palette, Plus, Bone, Trash2, Waypoints, Wrench, ListTree, SlidersHorizontal, Pipette, Check, Locate } from '@lucide/svelte';
	import RangeField from '$lib/components/RangeField.svelte';
	import { descendants, IDENTITY, type EdObject } from '$lib/core/editor/document';
	import { canRun, MESH_OPERATORS, type OpMenu } from '$lib/core/editor/operators';
	import { nodeDef } from '$lib/core/editor/shader-graph';
	import { MODIFIERS, type ModifierKind } from '$lib/core/mesh/modifiers';
	import { SCULPT_BRUSHES } from '$lib/core/mesh/sculpt';
	import { RIG_PRESETS } from '$lib/core/mesh/skinning';
	import type { PaintChannel } from '$lib/state/editor.svelte';
	import type { StudioState } from '$lib/state/studio.svelte';
	import GuideFields from './GuideFields.svelte';
	import NumberField from './NumberField.svelte';
	import ParamField from './ParamField.svelte';
	import SocketValue from './SocketValue.svelte';

	let { studio, onsave }: { studio: StudioState; onsave: () => void } = $props();
	const ed = $derived(studio.editor);
	const o = $derived(ed.object);

	type Tab = 'tool' | 'scene' | 'object' | 'modifiers' | 'material';
	let tab = $state<Tab>('tool');
	let imageInput: HTMLInputElement | undefined = $state();
	let remeshSize = $state(64);
	let renderSize = $state('1920x1080');
	let opMenu = $state<OpMenu>('Malha');

	const tabs: { id: Tab; label: string; icon: typeof Box }[] = [
		{ id: 'tool', label: 'Ferramenta', icon: SlidersHorizontal },
		{ id: 'scene', label: 'Cena', icon: ListTree },
		{ id: 'object', label: 'Objeto', icon: Box },
		{ id: 'modifiers', label: 'Modific.', icon: Wrench },
		{ id: 'material', label: 'Material', icon: Palette }
	];
	const kinds = { mesh: Box, light: Lightbulb, camera: Camera, armature: Bone, empty: Locate };
	const opMenus: OpMenu[] = ['Malha', 'Vértice', 'Aresta', 'Face', 'UV', 'Apagar'];
	const channels: { id: PaintChannel; label: string }[] = [
		{ id: 'color', label: 'Cor' }, { id: 'roughness', label: 'Rugosidade' }, { id: 'metallic', label: 'Metálico' }, { id: 'emission', label: 'Emissão' }, { id: 'bump', label: 'Relevo' }
	];
	const deg = (r: number) => (r * 180) / Math.PI;

	/** Objetos em ordem de árvore, com o nível de cada um. */
	const tree = $derived.by(() => {
		const out: { o: EdObject; depth: number; icon: typeof Box }[] = [];
		const walk = (parent: string | null, depth: number) => {
			for (const x of ed.doc.objects) if (x.parent === parent) {
				out.push({ o: x, depth, icon: kinds[x.kind] });
				walk(x.id, depth + 1);
			}
		};
		walk(null, 0);
		return out;
	});
	const pose = $derived(ed.mode === 'pose' && ed.bone ? (o?.pose?.[ed.bone] ?? IDENTITY) : null);
	const transform = $derived(pose ?? o);
	const size = $derived(ed.dimensions());
	const light = $derived(o?.light);
	const mat = $derived(ed.material);
	const bsdf = $derived(ed.material?.graph.nodes.find((n) => n.type === 'principled'));
	const others = $derived(ed.doc.objects.filter((x) => x.kind === 'mesh' && x.id !== o?.id).map((x) => ({ id: x.id, name: x.name })));

	function pickRow(e: MouseEvent, id: string) {
		if (ed.mode !== 'object') ed.setMode('object');
		if (e.shiftKey || e.ctrlKey) ed.select(ed.selected.has(id) ? [...ed.selected].filter((x) => x !== id) : [...ed.selected, id]);
		else ed.select([id]);
	}

	async function openImage(e: Event) {
		const input = e.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		input.value = '';
		const m = ed.material;
		if (!file || !m || !bsdf) return;
		const id = await ed.addImage(file, file.name);
		if (id) ed.useBaseImage(id);
	}
</script>

{#snippet transformFields()}
	{#if transform}
		{#each [{ key: 'pos', label: 'Posição', step: 0.1 }, { key: 'rot', label: 'Rotação (graus)', step: 5 }, { key: 'scale', label: 'Escala', step: 0.1 }] as const as f (f.key)}
			<div>
				<p class="mb-0.5 text-xs text-ink-muted">{f.label}</p>
				<div class="grid grid-cols-3 gap-1">
					{#each [0, 1, 2] as i (i)}
						<NumberField bare label="{f.label} {'XYZ'[i]}" step={f.step} value={f.key === 'rot' ? deg(transform.rot[i]!) : transform[f.key][i]!} onchange={(v) => ed.setTransform(f.key, i, f.key === 'rot' ? (v * Math.PI) / 180 : v)} />
					{/each}
				</div>
			</div>
		{/each}
	{/if}
{/snippet}

{#snippet boneList()}
	{#if ed.armature?.bones}
		<div class="max-h-48 overflow-y-auto rounded-md border border-border-subtle" data-scroll role="listbox" aria-label="Ossos">
			{#each ed.armature.bones as b (b.name)}
				<button type="button" role="option" aria-selected={ed.bone === b.name} onclick={() => ed.selectBone(b.name)} class="flex min-h-8 w-full items-center gap-2 px-2.5 text-left text-xs coarse:min-h-11 {ed.bone === b.name ? 'bg-accent/20 text-ink' : 'text-ink-muted hover:bg-surface-raised'}">
					<Bone class="h-3.5 w-3.5 shrink-0" />{b.name}
				</button>
			{/each}
		</div>
	{/if}
{/snippet}

{#snippet nothing(text: string)}<p class="py-3 text-center text-xs text-ink-muted">{text}</p>{/snippet}

<div role="tablist" aria-label="Propriedades" class="mb-3 grid grid-cols-5 gap-0.5 rounded-lg border border-border-subtle bg-canvas p-0.5">
	{#each tabs as t (t.id)}
		<button type="button" role="tab" aria-selected={tab === t.id} onclick={() => (tab = t.id)} class="flex min-h-10 min-w-0 flex-col items-center justify-center gap-0.5 rounded-md text-[10px] leading-none coarse:min-h-11 {tab === t.id ? 'bg-surface-raised text-ink' : 'text-ink-muted hover:text-ink'}">
			<t.icon class="h-4 w-4" />{t.label}
		</button>
	{/each}
</div>

<div role="tabpanel" class="space-y-3">
	{#if tab === 'tool'}
		{#if !o}
			{@render nothing('Selecione um objeto na cena ou adicione um pelo menu Adicionar.')}
		{:else if ed.mode === 'object'}
			{@render transformFields()}
			<div class="grid grid-cols-2 gap-1.5">
				<button type="button" class="btn" onclick={() => ed.shade(true)}>Suave</button>
				<button type="button" class="btn" onclick={() => ed.shade(false)}>Plano</button>
				<button type="button" class="btn col-span-2" onclick={() => ed.shade(true, 35)}>Suavizar por ângulo</button>
				<button type="button" class="btn" onclick={() => ed.applyTransform('all')}>Aplicar transf.</button>
				<button type="button" class="btn" onclick={() => ed.setOrigin('center')}>Centrar origem</button>
			</div>
			<label class="block space-y-1 text-xs text-ink-muted">
				Girar e escalar em torno de
				<select value={ed.pivotMode} onchange={(e) => ed.set('pivotMode', e.currentTarget.value as typeof ed.pivotMode)} class="field">
					<option value="median">Centro da seleção</option><option value="active">Objeto ativo</option><option value="individual">Origens individuais</option><option value="cursor">Cursor 3D</option>
				</select>
			</label>
		{:else if ed.mode === 'edit' && o.kind === 'mesh'}
			<p class="font-mono text-xs text-ink-muted">{ed.sel.verts.size}/{o.mesh?.vertCount} vértices · {ed.sel.edges.size} arestas · {ed.sel.faces.size}/{o.mesh?.faces.length} faces</p>
			<div class="grid grid-cols-3 gap-1" role="group" aria-label="Grupo de ferramentas">
				{#each opMenus as m (m)}<button type="button" aria-pressed={opMenu === m} onclick={() => (opMenu = m)} class="btn px-1 {opMenu === m ? 'btn-on' : ''}">{m}</button>{/each}
			</div>
			<div class="grid grid-cols-2 gap-1.5">
				{#each MESH_OPERATORS.filter((x) => x.menu === opMenu) as op (op.id)}
					<button type="button" disabled={!canRun(op, ed.sel)} onclick={() => ed.runOperator(op.id)} class="btn px-1.5">{op.label}</button>
				{/each}
			</div>
			<label class="check-row"><input type="checkbox" bind:checked={ed.proportional} />Edição proporcional</label>
			{#if ed.proportional}<RangeField label="Alcance" min={0.05} max={5} step={0.05} bind:value={ed.proportionalSize} />{/if}
		{:else if ed.mode === 'sculpt'}
			<div class="grid grid-cols-2 gap-1.5" role="group" aria-label="Pincéis">
				{#each SCULPT_BRUSHES as b (b.id)}<button type="button" aria-pressed={ed.sculptBrush === b.id} onclick={() => (ed.sculptBrush = b.id)} class="btn px-1.5 {ed.sculptBrush === b.id ? 'btn-on' : ''}">{b.label}</button>{/each}
			</div>
			<RangeField label="Raio (px)" min={5} max={300} step={1} display={String(ed.brushRadius)} bind:value={ed.brushRadius} />
			<RangeField label="Força" min={0.02} max={1} step={0.02} bind:value={ed.brushStrength} />
			<div class="flex gap-1.5" role="group" aria-label="Simetria">
				{#each [0, 1, 2] as i (i)}<button type="button" aria-pressed={ed.symmetry[i]} onclick={() => (ed.symmetry = ed.symmetry.map((x, k) => (k === i ? !x : x)) as [boolean, boolean, boolean])} class="btn flex-1 {ed.symmetry[i] ? 'btn-on' : ''}">Simetria {'XYZ'[i]}</button>{/each}
			</div>
			<button type="button" class="btn w-full" onclick={() => ed.fillPaint()}>Limpar máscara</button>
			<div class="space-y-1 border-t border-border-subtle pt-2">
				<RangeField label="Remesh" min={16} max={160} step={4} display={String(remeshSize)} bind:value={remeshSize} />
				<button type="button" class="btn w-full" onclick={() => ed.remesh(remeshSize)}>Refazer malha para esculpir</button>
				<p class="text-xs text-ink-muted">{o.mesh?.faces.length.toLocaleString('pt-BR')} faces.{(o.mesh?.faces.length ?? 0) < 4000 ? ' Poucas faces deixam o pincel duro: refaça a malha antes.' : ''}</p>
			</div>
		{:else if ed.isBrush}
			{#if ed.mode === 'texture'}
				<label class="block space-y-1 text-xs text-ink-muted">Canal
					<select value={ed.paintChannel} onchange={(e) => ed.setPaintChannel(e.currentTarget.value as PaintChannel)} class="field">
						{#each channels as ch (ch.id)}<option value={ch.id}>{ch.label}</option>{/each}
					</select>
				</label>
				<label class="block space-y-1 text-xs text-ink-muted">Tamanho da textura nova
					<select bind:value={ed.textureSize} class="field">{#each [512, 1024, 2048] as s (s)}<option value={s}>{s} × {s}</option>{/each}</select>
				</label>
			{/if}
			{#if ed.mode === 'weight'}{@render boneList()}{/if}
			{#if ed.mode === 'vertex' || (ed.mode === 'texture' && (ed.paintChannel === 'color' || ed.paintChannel === 'emission'))}
				<label class="flex min-h-8 items-center justify-between text-xs text-ink-muted coarse:min-h-11">Cor
					<input type="color" bind:value={ed.paintColor} class="h-8 w-20 cursor-pointer rounded border border-border bg-canvas coarse:h-11" />
				</label>
			{:else}
				<RangeField label={ed.mode === 'weight' ? 'Peso' : 'Valor'} min={0} max={1} step={0.05} bind:value={ed.paintValue} />
			{/if}
			<RangeField label="Raio (px)" min={5} max={300} step={1} display={String(ed.brushRadius)} bind:value={ed.brushRadius} />
			<RangeField label="Força" min={0.02} max={1} step={0.02} bind:value={ed.brushStrength} />
			{#if ed.mode === 'texture'}<RangeField label="Dureza" min={0} max={1} step={0.05} bind:value={ed.paintHardness} />{/if}
			<label class="block space-y-1 text-xs text-ink-muted">Mistura
				<select bind:value={ed.paintBlend} class="field"><option value="mix">Normal</option><option value="add">Somar</option><option value="multiply">Multiplicar</option><option value="blur">Borrar</option></select>
			</label>
			<button type="button" class="btn w-full" onclick={() => ed.fillPaint()}>Preencher tudo</button>
		{:else if o.kind === 'armature'}
			{@render boneList()}
			{#if ed.bone}
				<label class="block space-y-1 text-xs text-ink-muted">Nome do osso
					<input type="text" value={ed.bone} onchange={(e) => ed.renameBone(e.currentTarget.value.trim())} class="field" />
				</label>
			{/if}
			{#if ed.mode === 'pose'}
				{@render transformFields()}
				<RangeField label="IK (ossos)" min={0} max={6} step={1} display={ed.ikChain ? String(ed.ikChain) : 'desl.'} bind:value={ed.ikChain} />
				<p class="text-xs text-ink-muted">Com IK ligado, mover um osso dobra os que vêm antes dele.</p>
				<div class="grid grid-cols-2 gap-1.5">
					<button type="button" class="btn" onclick={() => ed.keySelected()}>Inserir keyframe</button>
					<button type="button" class="btn" onclick={() => ed.clearPose(true)}>Limpar pose</button>
				</div>
			{:else}
				<div class="flex gap-1.5" role="group" aria-label="Parte do osso">
					{#each [['head', 'Base'], ['both', 'Osso'], ['tail', 'Ponta']] as const as [id, label] (id)}<button type="button" aria-pressed={ed.bonePart === id} onclick={() => ed.bone && ed.selectBone(ed.bone, id)} class="btn flex-1 {ed.bonePart === id ? 'btn-on' : ''}">{label}</button>{/each}
				</div>
				<div class="grid grid-cols-2 gap-1.5">
					<button type="button" class="btn" onclick={() => ed.extrudeBone()}>Extrudar osso</button>
					<button type="button" class="btn" onclick={() => ed.symmetrizeBones()}>Simetrizar</button>
				</div>
			{/if}
		{/if}
	{:else if tab === 'scene'}
		<label class="block space-y-1 text-xs text-ink-muted">Nome do projeto<input type="text" value={studio.activeAssetName} onchange={(e) => (studio.activeAssetName = e.currentTarget.value.trim() || studio.activeAssetName)} class="field" /></label>
		{#if !tree.length}{@render nothing('Cena vazia.')}{/if}
		<ul aria-label="Objetos da cena" class="max-h-64 overflow-y-auto rounded-md border border-border-subtle" data-scroll>
			{#each tree as row (row.o.id)}
				<li class="flex items-center {ed.active === row.o.id ? 'bg-accent/25' : ed.selected.has(row.o.id) ? 'bg-accent/10' : ''}">
					<button type="button" aria-pressed={ed.selected.has(row.o.id)} onclick={(e) => pickRow(e, row.o.id)} style:padding-left="{8 + row.depth * 14}px" class="flex min-h-8 min-w-0 flex-1 items-center gap-2 text-left text-xs coarse:min-h-11 {row.o.visible ? 'text-ink' : 'text-ink-dim'}">
						<row.icon class="h-3.5 w-3.5 shrink-0 text-ink-muted" /><span class="truncate">{row.o.name}</span>
					</button>
					<button type="button" aria-label="{row.o.visible ? 'Ocultar' : 'Mostrar'} {row.o.name}" onclick={() => ed.patch(row.o.id, { visible: !row.o.visible }, 'Visibilidade')} class="icon-btn">
						{#if row.o.visible}<Eye class="h-3.5 w-3.5" />{:else}<EyeOff class="h-3.5 w-3.5" />{/if}
					</button>
				</li>
			{/each}
		</ul>
		<section class="space-y-1.5 border-t border-border-subtle pt-2">
			<h3 class="text-xs font-semibold text-ink">Mundo</h3>
			<label class="flex min-h-8 items-center justify-between text-xs text-ink-muted coarse:min-h-11">Cor do fundo
				<input type="color" value={ed.doc.world.color} oninput={(e) => ed.setRange({ world: { ...ed.doc.world, color: e.currentTarget.value } })} class="h-7 w-14 cursor-pointer rounded border border-border bg-canvas coarse:h-11 coarse:w-16" />
			</label>
			<RangeField label="Luz ambiente" min={0} max={5} step={0.05} value={ed.doc.world.strength} oninput={(v) => ed.setRange({ world: { ...ed.doc.world, strength: v } })} />
			<p class="text-xs text-ink-muted">O mundo e as luzes aparecem no sombreado Renderizado.</p>
		</section>
		<section class="space-y-1.5 border-t border-border-subtle pt-2">
			<h3 class="text-xs font-semibold text-ink">Renderizar imagem</h3>
			<div class="flex gap-1.5">
				<select bind:value={renderSize} aria-label="Tamanho da imagem" class="field">{#each ['1280x720', '1920x1080', '1080x1080', '1080x1920', '2560x1440'] as s (s)}<option value={s}>{s.replace('x', ' × ')}</option>{/each}</select>
				<button type="button" class="btn shrink-0" onclick={() => void studio.renderImage(...(renderSize.split('x').map(Number) as [number, number]))}><Camera class="h-4 w-4" />Render PNG</button>
			</div>
		</section>
		<button type="button" class="btn w-full" onclick={onsave}>Baixar projeto (.studio3d)</button>
	{:else if !o}
		{@render nothing('Nenhum objeto selecionado.')}
	{:else if tab === 'object'}
		<label class="block space-y-1 text-xs text-ink-muted">Nome<input type="text" value={o.name} onchange={(e) => ed.patch(o.id, { name: e.currentTarget.value.trim() || o.name }, 'Renomear')} class="field" /></label>
		{#if ed.mode !== 'pose'}{@render transformFields()}{/if}
		{#if o.guide}<GuideFields {ed} {o} />{/if}
		{#if size}
			<div>
				<p class="mb-0.5 text-xs text-ink-muted">Dimensões</p>
				<div class="grid grid-cols-3 gap-1">
					{#each [0, 1, 2] as i (i)}<NumberField bare label="Dimensão {'XYZ'[i]}" min={0} value={size[i]!} onchange={(v) => ed.setDimension(i, v)} />{/each}
				</div>
			</div>
			<button type="button" class="btn w-full" onclick={() => ed.dropToFloor()}>Colocar no chão</button>
		{/if}
		{#if light}
			<label class="block space-y-1 text-xs text-ink-muted">Tipo de luz
				<select value={light.type} onchange={(e) => ed.patch(o.id, { light: { ...light, type: e.currentTarget.value as typeof light.type } }, 'Luz')} class="field"><option value="point">Pontual</option><option value="sun">Sol</option><option value="spot">Spot</option><option value="area">Área</option></select>
			</label>
			<label class="flex min-h-8 items-center justify-between text-xs text-ink-muted coarse:min-h-11">Cor<input type="color" value={light.color} oninput={(e) => ed.patch(o.id, { light: { ...light, color: e.currentTarget.value } }, 'Luz')} class="h-7 w-14 rounded border border-border bg-canvas coarse:h-11 coarse:w-16" /></label>
			<RangeField label="Potência" min={0} max={light.type === 'sun' ? 20 : 3000} step={light.type === 'sun' ? 0.1 : 10} display={String(light.power)} value={light.power} oninput={(v) => ed.patch(o.id, { light: { ...light, power: v } }, 'Luz')} />
			{#if light.type === 'spot'}<RangeField label="Abertura" min={5} max={160} step={1} display="{light.angle}°" value={light.angle} oninput={(v) => ed.patch(o.id, { light: { ...light, angle: v } }, 'Luz')} />{/if}
		{/if}
		{#if o.kind === 'camera'}<RangeField label="Campo de visão" min={10} max={120} step={1} display="{o.fov}°" value={o.fov ?? 45} oninput={(v) => ed.patch(o.id, { fov: v }, 'Câmera')} />{/if}
		{#if o.kind === 'mesh'}
			<section class="space-y-1.5 border-t border-border-subtle pt-2">
				<h3 class="text-xs font-semibold text-ink">Esqueleto</h3>
				{#if ed.armature}
					<p class="text-xs text-ink-muted">Deformado por <strong class="font-medium text-ink">{ed.armature.name}</strong>. Selecione a armature e entre em Pose para mexer.</p>
					<div class="grid grid-cols-2 gap-1.5">
						<button type="button" class="btn" onclick={() => ed.armature && (ed.select([ed.armature.id]), ed.setMode('pose'))}>Ir para a pose</button>
						<button type="button" class="btn" onclick={() => ed.patch(o.id, { armature: undefined }, 'Soltar esqueleto')}>Soltar</button>
					</div>
				{:else}
					<div class="grid grid-cols-2 gap-1.5">{#each RIG_PRESETS as r (r.id)}<button type="button" class="btn" onclick={() => ed.addRig(r.id)}>{r.label}</button>{/each}</div>
					<p class="text-xs text-ink-muted">Cria os ossos no tamanho do modelo e calcula os pesos.</p>
				{/if}
			</section>
		{/if}
		<label class="block space-y-1 text-xs text-ink-muted">Pai
			<select value={o.parent ?? ''} onchange={(e) => ed.parentTo(e.currentTarget.value || null)} class="field">
				<option value="">Nenhum</option>
				{#each ed.doc.objects.filter((x) => x.id !== o.id && !descendants(ed.doc, o.id).has(x.id)) as x (x.id)}<option value={x.id}>{x.name}</option>{/each}
			</select>
		</label>
	{:else if o.kind !== 'mesh'}
		{@render nothing('Só malhas têm modificadores e materiais.')}
	{:else if tab === 'modifiers'}
		<div class="grid grid-cols-2 gap-1.5">
			<button type="button" aria-pressed={ed.hasMirror} onclick={() => ed.toggleSymmetry()} class="btn {ed.hasMirror ? 'btn-on' : ''}">Simetria</button>
			<button type="button" aria-pressed={ed.hasSubsurf} onclick={() => ed.toggleSubsurf()} class="btn {ed.hasSubsurf ? 'btn-on' : ''}">Suavizar</button>
		</div>
		<select aria-label="Adicionar modificador" value="" onchange={(e) => { if (e.currentTarget.value) ed.addModifier(e.currentTarget.value as ModifierKind); e.currentTarget.value = ''; }} class="field">
			<option value="">Adicionar modificador…</option>
			{#each Object.entries(MODIFIERS) as [id, m] (id)}<option value={id}>{m.label}</option>{/each}
		</select>
		{#if !o.modifiers.length}{@render nothing('Modificadores mudam a forma sem alterar a malha original.')}{/if}
		{#each o.modifiers as m, i (m.id)}
			<details open class="group card p-0">
				<summary class="flex min-h-9 list-none items-center gap-1 pl-2.5 text-xs font-medium text-ink coarse:min-h-11 [&::-webkit-details-marker]:hidden">
					<ChevronRight class="h-3.5 w-3.5 shrink-0 text-ink-muted group-open:rotate-90" /><span class="min-w-0 flex-1 truncate">{MODIFIERS[m.kind].label}</span>
				</summary>
				<div class="flex border-y border-border-subtle">
					<button type="button" class="icon-btn" aria-label={m.enabled ? 'Desligar' : 'Ligar'} onclick={() => ed.changeModifier(m.id, { enabled: !m.enabled })}>{#if m.enabled}<Eye class="h-4 w-4" />{:else}<EyeOff class="h-4 w-4" />{/if}</button>
					<button type="button" class="icon-btn" aria-label="Subir" disabled={i === 0} onclick={() => ed.moveModifier(m.id, -1)}><ArrowUp class="h-4 w-4" /></button>
					<button type="button" class="icon-btn" aria-label="Descer" disabled={i === o.modifiers.length - 1} onclick={() => ed.moveModifier(m.id, 1)}><ArrowDown class="h-4 w-4" /></button>
					<button type="button" class="icon-btn" aria-label="Remover modificador" onclick={() => ed.removeModifier(m.id)}><Trash2 class="h-4 w-4" /></button>
					<button type="button" class="btn ml-auto border-transparent bg-transparent" onclick={() => ed.applyModifierNow(m.id)}><Check class="h-3.5 w-3.5" />Aplicar</button>
				</div>
				<div class="px-2.5 py-1.5">
					{#each MODIFIERS[m.kind].params as spec (spec.key)}
						<ParamField {spec} objects={others} value={m.params[spec.key]} onchange={(v) => ed.changeModifier(m.id, { params: { ...m.params, [spec.key]: v } })} />
					{/each}
				</div>
			</details>
		{/each}
	{:else}
		<div class="flex flex-wrap gap-1" role="group" aria-label="Materiais do objeto">
			{#each o.materials as id, i (i)}
				<button type="button" aria-pressed={ed.materialSlot === i} onclick={() => (ed.materialSlot = i)} class="btn max-w-full {ed.materialSlot === i ? 'btn-on' : ''}"><span class="truncate">{ed.doc.materials.find((m) => m.id === id)?.name}</span></button>
			{/each}
			<button type="button" class="btn" onclick={() => ed.addMaterial()}><Plus class="h-4 w-4" />Novo material</button>
		</div>
		{#if mat}
			<input type="text" aria-label="Nome do material" value={mat.name} oninput={(e) => ed.renameMaterial(e.currentTarget.value)} class="field" />
			{#if ed.doc.materials.length > 1}
				<select aria-label="Usar outro material" value={mat.id} onchange={(e) => ed.useMaterial(e.currentTarget.value)} class="field">{#each ed.doc.materials as m (m.id)}<option value={m.id}>{m.name}</option>{/each}</select>
			{/if}
			<div class="grid grid-cols-2 gap-1.5">
				<button type="button" class="btn" onclick={() => (ed.dock = ed.dock === 'nodes' ? 'none' : 'nodes')}><Waypoints class="h-4 w-4" />Editar nós</button>
				<button type="button" class="btn" disabled={!bsdf} onclick={() => imageInput?.click()}><ImageIcon class="h-4 w-4" />Imagem na cor</button>
				<button type="button" class="btn" disabled={ed.mode !== 'edit' || !ed.sel.faces.size} onclick={() => ed.assignMaterial()}><Pipette class="h-4 w-4" />Atribuir às faces</button>
				<button type="button" class="btn" onclick={() => ed.removeSlot()}><Trash2 class="h-4 w-4" />Remover</button>
			</div>
			<input bind:this={imageInput} type="file" accept="image/*" class="hidden" onchange={openImage} />
			{#if bsdf}
				<div>
					{#each nodeDef('principled').inputs as s (s.key)}
						{#if mat.graph.links.some((l) => l.to === bsdf.id && l.in === s.key)}
							<p class="flex min-h-8 items-center justify-between text-xs text-ink-muted coarse:min-h-11">{s.label}<span class="text-accent">ligado a um nó</span></p>
						{:else if s.default !== undefined}
							<SocketValue socket={s} value={bsdf.values[s.key]} onchange={(v) => ed.setSurface(s.key, v)} />
						{/if}
					{/each}
				</div>
			{:else}<p class="text-xs text-ink-muted">Este material não usa Principled BSDF: edite pelos nós.</p>{/if}
		{:else}{@render nothing('Sem material: o objeto usa o cinza padrão.')}{/if}
	{/if}
</div>
