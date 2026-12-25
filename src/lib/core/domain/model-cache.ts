export interface CachedModelRecord {
	id: string;
	name: string;
	version: string;
	bytes: number;
	downloadedAt: number;
	lastUsedAt: number;
	pinned: boolean;
	opfsPath: string;
	sha256?: string;
}

/**
 * Seleciona quais modelos não fixados (`pinned === false`) podem ser removidos por LRU
 * para liberar pelo menos `bytesToFree`.
 */
export function selectLruEvictionCandidates(
	records: readonly CachedModelRecord[],
	bytesToFree: number
): CachedModelRecord[] {
	if (bytesToFree <= 0) return [];
	const candidates = records
		.filter((r) => !r.pinned)
		.slice()
		.sort((a, b) => a.lastUsedAt - b.lastUsedAt);

	const selected: CachedModelRecord[] = [];
	let freed = 0;
	for (const rec of candidates) {
		selected.push(rec);
		freed += rec.bytes;
		if (freed >= bytesToFree) break;
	}
	return selected;
}

export function formatBytesHuman(bytes: number): string {
	if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
	if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${bytes} B`;
}
