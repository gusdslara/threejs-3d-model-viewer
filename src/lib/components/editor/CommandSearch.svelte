<script lang="ts">
	import type { EditorState } from '$lib/state/editor.svelte';
	import Dialog from '../Dialog.svelte';
	import { allCommands, type EditorUi } from './menus';

	let { ed, ui, onclose }: { ed: EditorState; ui: EditorUi; onclose: () => void } = $props();

	let query = $state('');
	let at = $state(0);
	let list: HTMLUListElement | undefined = $state();
	const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
	const commands = $derived(allCommands(ed, ui));
	const found = $derived.by(() => {
		const words = plain(query).split(/\s+/).filter(Boolean);
		const hits = commands.filter((c) => words.every((w) => plain(c.item.label + ' ' + c.group).includes(w)));
		// Nome que começa com o que foi digitado vem antes
		return hits.sort((a, b) => Number(plain(b.item.label).startsWith(words[0] ?? '')) - Number(plain(a.item.label).startsWith(words[0] ?? '')));
	});

	function run(i: number) {
		const c = found[i];
		if (!c) return;
		onclose();
		c.item.run();
	}

	function keys(e: KeyboardEvent) {
		if (e.key === 'Enter') run(at);
		else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') at = Math.max(0, Math.min(found.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)));
		else return;
		e.preventDefault();
		list?.children[at]?.scrollIntoView({ block: 'nearest' });
	}
</script>

<Dialog title="Buscar comando" {onclose}>
	<!-- svelte-ignore a11y_autofocus -->
	<input type="text" autofocus autocomplete="off" aria-label="Buscar comando" placeholder="Ex.: extrudar, simetria, esfera" bind:value={query} oninput={() => (at = 0)} onkeydown={keys} class="field sticky top-0 z-10 min-h-9 w-full coarse:min-h-11" />
	<ul bind:this={list} class="mt-2 h-[min(22rem,45dvh)] overflow-y-auto overscroll-contain">
		{#each found as c, i (c.group + c.item.label)}
			<li>
				<button type="button" tabindex="-1" onclick={() => run(i)} class="flex min-h-9 w-full items-center gap-2 rounded-md px-2.5 text-left text-xs hover:bg-surface-raised coarse:min-h-11 coarse:text-sm {i === at ? 'bg-surface-raised' : ''} {c.item.dim ? 'text-ink-muted' : ''}">
					<span class="min-w-0 flex-1 truncate">{c.item.label}</span>
					<span class="max-w-32 truncate text-[11px] text-ink-muted">{c.group}</span>
					{#if c.item.key}<kbd class="font-mono text-[11px] text-ink-muted coarse:hidden">{c.item.key}</kbd>{/if}
				</button>
			</li>
		{:else}
			<li class="py-6 text-center text-xs text-ink-muted">Nada com esse nome neste modo. Outros modos têm outros comandos.</li>
		{/each}
	</ul>
</Dialog>
