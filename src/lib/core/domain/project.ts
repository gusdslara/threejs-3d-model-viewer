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

export interface HistoryCommand {
	readonly label: string;
	readonly byteSize: number;
	execute(): void | Promise<void>;
	undo(): void | Promise<void>;
}

export class HistoryStack {
	private undoList: HistoryCommand[] = [];
	private redoList: HistoryCommand[] = [];
	private totalBytes = 0;

	constructor(private readonly maxBytes = 256 * 1024 * 1024) {}

	get canUndo(): boolean {
		return this.undoList.length > 0;
	}

	get canRedo(): boolean {
		return this.redoList.length > 0;
	}

	get size(): number {
		return this.undoList.length;
	}

	get usedBytes(): number {
		return this.totalBytes;
	}

	push(cmd: HistoryCommand): void {
		this.undoList.push(cmd);
		this.totalBytes += cmd.byteSize;
		this.redoList = [];
		while (this.totalBytes > this.maxBytes && this.undoList.length > 1) {
			const removed = this.undoList.shift();
			if (removed) this.totalBytes -= removed.byteSize;
		}
	}

	async undo(): Promise<HistoryCommand | null> {
		const cmd = this.undoList.pop();
		if (!cmd) return null;
		await cmd.undo();
		this.redoList.push(cmd);
		return cmd;
	}

	async redo(): Promise<HistoryCommand | null> {
		const cmd = this.redoList.pop();
		if (!cmd) return null;
		await cmd.execute();
		this.undoList.push(cmd);
		return cmd;
	}

	clear(): void {
		this.undoList = [];
		this.redoList = [];
		this.totalBytes = 0;
	}
}
