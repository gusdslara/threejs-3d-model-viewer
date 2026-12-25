<script lang="ts">
	import { X } from '@lucide/svelte';
	import type { Snippet } from 'svelte';

	interface Props {
		title: string;
		wide?: boolean;
		onclose: () => void;
		children: Snippet;
	}

	let { title, wide = false, onclose, children }: Props = $props();
	const id = $props.id();

	function show(el: HTMLDialogElement) {
		el.showModal();
	}
</script>

<dialog
	{@attach show}
	aria-labelledby={id}
	{onclose}
	onclick={(e) => e.target === e.currentTarget && onclose()}
	class="m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl border border-border bg-surface p-0 text-ink shadow-xl backdrop:bg-black/60 open:flex {wide ? 'max-w-2xl' : 'max-w-lg'}"
>
	<div class="flex shrink-0 items-center justify-between border-b border-border-subtle py-1 pr-1 pl-4">
		<h2 {id} class="text-sm font-semibold">{title}</h2>
		<button type="button" aria-label="Fechar" onclick={onclose} class="icon-btn"><X class="h-5 w-5" /></button>
	</div>
	<div class="min-h-0 overflow-y-auto overscroll-contain p-3">{@render children()}</div>
</dialog>
