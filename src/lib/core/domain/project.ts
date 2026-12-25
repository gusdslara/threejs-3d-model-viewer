import type { AssetKind } from './mode';

export type ProjectOrigin = 'demo' | 'imported' | 'generated';

export interface SavedProjectMeta {
	id: string;
	name: string;
	kind: AssetKind;
	origin: ProjectOrigin;
	fileName: string;
	byteSize: number;
	createdAt: number;
	updatedAt: number;
	opfsPath: string;
}
