<script lang="ts" module>
	export interface MenuItem {
		label: string;
		key?: string;
		disabled?: boolean;
		/** Falta alguma coisa: fica apagado, mas ao tocar explica o que falta. */
		dim?: boolean;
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

	let { sections, onpick }: { sections: MenuSection[]; onpick: () => void } = $props();
</script>

{#each sections as s, i (i)}
	{#if s.title}<p class="px-2.5 pt-2 pb-1 text-[11px] font-semibold text-ink-muted">{s.title}</p>{:else if i > 0}<hr class="my-1 border-border-subtle" />{/if}
	{#each s.items as item (item.label)}
		<button
			type="button"
			role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
			aria-checked={item.checked}
			disabled={item.disabled}
			onclick={() => {
				onpick();
				item.run();
			}}
			class="flex min-h-8 w-full items-center gap-2 rounded-md px-2.5 text-left text-xs hover:bg-surface-raised focus-visible:bg-surface-raised active:bg-surface-raised disabled:opacity-40 coarse:min-h-11 coarse:text-sm {item.dim ? 'text-ink-muted' : ''}"
		>
			{#if item.checked !== undefined}<Check class="h-3.5 w-3.5 shrink-0 text-accent {item.checked ? '' : 'invisible'}" />{/if}
			<span class="min-w-0 flex-1">{item.label}</span>
			{#if item.key}<kbd class="font-mono text-[11px] text-ink-muted coarse:hidden">{item.key}</kbd>{/if}
		</button>
	{/each}
{/each}
