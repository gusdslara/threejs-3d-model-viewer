<script lang="ts">
	import { Trash2, X } from '@lucide/svelte';
	import { formatBytesHuman } from '$lib/core/domain/model-cache';
	import type { WorkspaceMode } from '$lib/core/domain/mode';
	import type { SavedProjectMeta } from '$lib/core/domain/project';
	import type { StudioState } from '$lib/state/studio.svelte';

	let { studio, onopen }: { studio: StudioState; onopen: (project: SavedProjectMeta, mode: WorkspaceMode) => void } = $props();

	const close = () => (studio.libraryOpen = false);
</script>

<svelte:window onkeydown={(e) => e.key === 'Escape' && close()} />

<div class="fixed inset-0 z-50 flex justify-end bg-black/60">
	<button type="button" tabindex="-1" aria-label="Fechar" onclick={close} class="absolute inset-0 cursor-default"></button>
	<div
		role="dialog"
		aria-modal="true"
		aria-labelledby="library-title"
		class="relative flex h-full w-full max-w-md flex-col border-border bg-surface pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] sm:border-l"
	>
		<div class="flex shrink-0 items-center justify-between gap-2 border-b border-border py-1.5 pr-1.5 pl-4">
			<div class="min-w-0">
				<h2 id="library-title" class="text-sm font-semibold">Biblioteca Local</h2>
				<p class="truncate text-xs text-ink-muted">Modelos salvos neste navegador</p>
			</div>
			<button type="button" aria-label="Fechar Biblioteca" onclick={close} class="icon-btn">
				<X class="h-5 w-5" />
			</button>
		</div>

		<div class="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-3">
			{#each studio.savedProjects as project (project.id)}
				<div class="card">
					<div class="flex items-center justify-between gap-2">
						<div class="min-w-0">
							<p class="truncate text-sm font-medium text-ink">{project.name}</p>
							<p class="truncate text-xs text-ink-muted">{project.fileName} · {formatBytesHuman(project.byteSize)}</p>
						</div>
						<button
							type="button"
							aria-label="Remover {project.name}"
							title="Remover"
							onclick={() => void studio.deleteSavedProject(project.id)}
							class="icon-btn hover:text-danger"
						>
							<Trash2 class="h-4 w-4" />
						</button>
					</div>
					<div class="mt-2 grid grid-cols-2 gap-1.5">
						<button type="button" onclick={() => onopen(project, 'view')} class="btn">Visualizar</button>
						<button type="button" onclick={() => onopen(project, 'edit')} class="btn btn-primary">Editar</button>
					</div>
				</div>
			{:else}
				<p class="rounded-lg border border-dashed border-border bg-canvas p-6 text-center text-xs text-ink-muted">
					Nenhum modelo salvo ainda. Use <strong>Salvar</strong> para guardar o modelo atual aqui.
				</p>
			{/each}
		</div>
	</div>
</div>
