<script lang="ts" module>
	export interface MenuItem {
		label: string;
		key?: string;
		disabled?: boolean;
		checked?: boolean;
		run: () => void;
	}
	export interface MenuSection {
		title?: string;
		items: MenuItem[];
	}
</script>

<script lang="ts">
	import { Check } from '@lucide/svelte';
	import type { Snippet } from 'svelte';

	interface Props {
		label: string;
		sections: MenuSection[];
		class?: string;
		children?: Snippet;
	}

	let { label, sections, class: cls = 'btn', children }: Props = $props();

	const id = $props.id();
	let button: HTMLButtonElement | undefined = $state();
	let pop: HTMLDivElement | undefined = $state();
	let open = $state(false);

	function place() {
		if (!button || !pop) return;
		const b = button.getBoundingClientRect();
		const w = pop.offsetWidth;
		const below = innerHeight - b.bottom - 12;
		const up = below < 220 && b.top > below;
		pop.style.left = Math.max(6, Math.min(b.left, innerWidth - w - 6)) + 'px';
		pop.style.maxHeight = (up ? b.top - 12 : below) + 'px';
		pop.style.top = up ? 'auto' : b.bottom + 4 + 'px';
		pop.style.bottom = up ? innerHeight - b.top + 4 + 'px' : 'auto';
	}

	function arrows(e: KeyboardEvent) {
		if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
		e.preventDefault();
		e.stopPropagation();
		const list = [...pop!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
		const i = list.indexOf(document.activeElement as HTMLButtonElement);
		list[(i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length]?.focus();
	}
</script>

<button bind:this={button} type="button" popovertarget={id} aria-label={label} aria-haspopup="menu" aria-expanded={open} title={label} class="{cls} {open ? 'text-ink' : ''}">
	{#if children}{@render children()}{:else}{label}{/if}
</button>
<div
	bind:this={pop}
	{id}
	popover="auto"
	role="menu"
	tabindex="-1"
	aria-label={label}
	onkeydown={arrows}
	ontoggle={(e) => {
		open = e.newState === 'open';
		if (open) place();
	}}
	class="fixed inset-auto m-0 w-64 max-w-[calc(100vw-12px)] overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface p-1 text-ink shadow-xl"
>
	{#if open}
		{#each sections as s, i (i)}
			{#if s.title}<p class="px-2.5 pt-2 pb-1 text-[11px] font-semibold text-ink-muted">{s.title}</p>{:else if i > 0}<hr class="my-1 border-border-subtle" />{/if}
			{#each s.items as item (item.label)}
				<button
					type="button"
					role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
					aria-checked={item.checked}
					disabled={item.disabled}
					onclick={() => {
						pop?.hidePopover();
						item.run();
					}}
					class="flex min-h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-xs hover:bg-surface-raised focus-visible:bg-surface-raised active:bg-surface-raised disabled:opacity-40 coarse:min-h-11 coarse:text-sm"
				>
					{#if item.checked !== undefined}<Check class="h-3.5 w-3.5 shrink-0 text-accent {item.checked ? '' : 'invisible'}" />{/if}
					<span class="min-w-0 flex-1">{item.label}</span>
					{#if item.key}<kbd class="font-mono text-[11px] text-ink-muted coarse:hidden">{item.key}</kbd>{/if}
				</button>
			{/each}
		{/each}
	{/if}
</div>
