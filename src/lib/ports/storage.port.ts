import type { SavedProjectMeta } from '$lib/core/domain/project';

export interface ProjectStoragePort {
	listProjects(): Promise<SavedProjectMeta[]>;
	saveProject(meta: SavedProjectMeta, data: ArrayBuffer): Promise<void>;
	readProjectData(meta: SavedProjectMeta): Promise<ArrayBuffer>;
	deleteProject(id: string): Promise<void>;
}
