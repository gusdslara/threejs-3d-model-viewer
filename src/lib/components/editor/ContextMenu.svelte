<script lang="ts">
	import type { EditorState } from '$lib/state/editor.svelte';
	import MenuList from './MenuList.svelte';
	import { contextMenu, type EditorUi } from './menus';

	let { ed, ui }: { ed: EditorState; ui: EditorUi } = $props();

	const close = () => (ed.context = null);

	/** Abre junto do dedo ou do cursor, sem sair da tela. */
	function place(el: HTMLDivElement) {
		const at = ed.context!;
		el.showPopover();
		el.style.left = Math.max(6, Math.min(at.x, innerWidth - el.offsetWidth - 6)) + 'px';
		el.style.top = Math.max(6, Math.min(at.y, innerHeight - el.offsetHeight - 6)) + 'px';
	}
</script>

{#key ed.context}
	{#if ed.context}
		<div
			{@attach place}
			popover="auto"
			role="menu"
			aria-label="Ações rápidas"
			ontoggle={(e) => e.newState === 'closed' && close()}
			class="fixed inset-auto m-0 max-h-[70dvh] w-60 overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface p-1 text-ink shadow-xl"
		>
			<MenuList sections={contextMenu(ed, ui)} onpick={close} />
		</div>
	{/if}
{/key}
