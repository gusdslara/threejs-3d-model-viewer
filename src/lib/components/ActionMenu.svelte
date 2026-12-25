<script lang="ts" module>
	import type { Eye } from '@lucide/svelte';

	export interface StudioAction {
		id: string;
		label: string;
		title: string;
		icon: typeof Eye;
		run: () => void;
		disabled?: boolean;
		primary?: boolean;
	}
</script>

<script lang="ts">
	import { EllipsisVertical } from '@lucide/svelte';

	let { actions }: { actions: StudioAction[] } = $props();
	let open = $state(false);
	let trigger: HTMLButtonElement | undefined = $state();

	function close() {
		open = false;
		trigger?.focus();
	}
</script>

<svelte:window onkeydown={(e) => open && e.key === 'Escape' && close()} />

<div class="relative">
	<button bind:this={trigger} type="button" aria-label="Mais ações" aria-expanded={open} onclick={() => (open = !open)} class="icon-btn">
		<EllipsisVertical class="h-5 w-5" />
	</button>
	{#if open}
		<button type="button" tabindex="-1" aria-label="Fechar menu" onclick={close} class="fixed inset-0 z-40 cursor-default"></button>
		<ul class="absolute top-full right-0 z-50 mt-1 max-h-[calc(100dvh-4rem)] w-56 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-xl">
			{#each actions as action (action.id)}
				<li>
					<button
						type="button"
						disabled={action.disabled}
						onclick={() => {
							close();
							action.run();
						}}
						class="flex min-h-11 w-full items-center gap-3 rounded-md px-3 text-left text-sm text-ink hover:bg-surface-raised active:bg-surface-raised disabled:opacity-40"
					>
						<action.icon class="h-4 w-4 shrink-0 text-ink-muted" />
						{action.label}
					</button>
				</li>
			{/each}
		</ul>
	{/if}
</div>
