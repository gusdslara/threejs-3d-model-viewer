<script lang="ts">
	import { DEMO_MODELS } from '$lib/state/studio.svelte';

	let { label, action, onopen }: { label: string; action: string; onopen: (id: string) => void } = $props();
	let selected = $state('millennium-falcon');
</script>

<div class="flex gap-1.5">
	<select bind:value={selected} aria-label={label} class="field flex-1">
		{#each DEMO_MODELS as demo (demo.id)}
			<option value={demo.id}>{demo.name}</option>
		{/each}
	</select>
	<button type="button" onclick={() => onopen(selected)} class="btn shrink-0">{action}</button>
</div>
