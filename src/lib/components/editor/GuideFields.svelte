<script lang="ts">
	import RangeField from '$lib/components/RangeField.svelte';
	import type { EdObject, GuideDepth } from '$lib/core/editor/document';
	import type { EditorState } from '$lib/state/editor.svelte';
	import NumberField from './NumberField.svelte';

	let { ed, o }: { ed: EditorState; o: EdObject } = $props();
	const g = $derived(o.guide!);
	const flat = $derived(['top', 'bottom'].includes(ed.guideSide(o) ?? ''));
	const check = 'flex min-h-8 items-center gap-2 text-xs text-ink-muted coarse:min-h-11';

	function move(axis: number, value: number) {
		const pos: [number, number, number] = [...o.pos];
		pos[axis] = value;
		ed.patch(o.id, { pos }, 'Mover guia');
	}
</script>

<RangeField label="Opacidade" min={0.05} max={1} step={0.05} value={g.opacity} oninput={(v) => ed.patchGuide(o.id, { opacity: v })} />
<NumberField label="Altura" value={g.size} min={0.01} step={0.05} onchange={(v) => ed.patchGuide(o.id, { size: v })} />
<NumberField label={ed.guideSide(o) === 'right' || ed.guideSide(o) === 'left' ? 'Deslocar (Z)' : 'Deslocar (X)'} value={o.pos[ed.guideSide(o) === 'right' || ed.guideSide(o) === 'left' ? 2 : 0]} step={0.02} onchange={(v) => move(ed.guideSide(o) === 'right' || ed.guideSide(o) === 'left' ? 2 : 0, v)} />
<NumberField label={flat ? 'Deslocar (Z)' : 'Deslocar (Y)'} value={o.pos[flat ? 2 : 1]} step={0.02} onchange={(v) => move(flat ? 2 : 1, v)} />
<label class="flex min-h-8 items-center justify-between gap-2 text-xs text-ink-muted coarse:min-h-11">Posição
	<select value={g.depth} onchange={(e) => ed.patchGuide(o.id, { depth: e.currentTarget.value as GuideDepth })} class="field w-36"><option value="back">Atrás</option><option value="front">Na frente</option><option value="normal">Na cena</option></select>
</label>
<label class={check}><input type="checkbox" checked={g.alignedOnly} onchange={(e) => ed.patchGuide(o.id, { alignedOnly: e.currentTarget.checked })} class="h-4 w-4 accent-accent" />Só na vista dela</label>
<label class={check}><input type="checkbox" checked={g.locked} onchange={(e) => ed.patchGuide(o.id, { locked: e.currentTarget.checked })} class="h-4 w-4 accent-accent" />Travada (toques passam por ela)</label>
