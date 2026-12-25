import type { SavedProjectMeta } from '$lib/core/domain/project';
import type { ProjectStoragePort } from '$lib/ports/storage.port';

const DB_NAME = 'studio3d-catalog';
const DB_VERSION = 1;
const STORE_PROJECTS = 'projects';
const STORE_BLOBS = 'blobs';

function openDb(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const req = indexedDB.open(DB_NAME, DB_VERSION);
		req.onupgradeneeded = () => {
			const db = req.result;
			if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
				db.createObjectStore(STORE_PROJECTS, { keyPath: 'id' });
			}
			if (!db.objectStoreNames.contains(STORE_BLOBS)) {
				db.createObjectStore(STORE_BLOBS);
			}
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

async function writeOpfs(path: string, data: ArrayBuffer): Promise<boolean> {
	try {
		if (!navigator.storage?.getDirectory) return false;
		const root = await navigator.storage.getDirectory();
		const parts = path.split('/').filter(Boolean);
		const fileName = parts.pop();
		if (!fileName) return false;
		let dir = root;
		for (const part of parts) {
			dir = await dir.getDirectoryHandle(part, { create: true });
		}
		const handle = await dir.getFileHandle(fileName, { create: true });
		const writable = await handle.createWritable();
		await writable.write(data);
		await writable.close();
		return true;
	} catch {
		return false;
	}
}

async function readOpfs(path: string): Promise<ArrayBuffer | null> {
	try {
		if (!navigator.storage?.getDirectory) return null;
		const root = await navigator.storage.getDirectory();
		const parts = path.split('/').filter(Boolean);
		const fileName = parts.pop();
		if (!fileName) return null;
		let dir = root;
		for (const part of parts) {
			dir = await dir.getDirectoryHandle(part, { create: false });
		}
		const handle = await dir.getFileHandle(fileName, { create: false });
		const file = await handle.getFile();
		return await file.arrayBuffer();
	} catch {
		return null;
	}
}

async function deleteOpfs(path: string): Promise<void> {
	try {
		if (!navigator.storage?.getDirectory) return;
		const root = await navigator.storage.getDirectory();
		const parts = path.split('/').filter(Boolean);
		const fileName = parts.pop();
		if (!fileName) return;
		let dir = root;
		for (const part of parts) {
			dir = await dir.getDirectoryHandle(part, { create: false });
		}
		await dir.removeEntry(fileName);
	} catch {
		// Arquivo já pode não existir
	}
}

export class LocalProjectStorageAdapter implements ProjectStoragePort {
	async listProjects(): Promise<SavedProjectMeta[]> {
		const db = await openDb();
		return new Promise((resolve, reject) => {
			const tx = db.transaction(STORE_PROJECTS, 'readonly');
			const req = tx.objectStore(STORE_PROJECTS).getAll();
			req.onsuccess = () => {
				const list = (req.result as SavedProjectMeta[]).sort((a, b) => b.updatedAt - a.updatedAt);
				resolve(list);
			};
			req.onerror = () => reject(req.error);
		});
	}

	async saveProject(meta: SavedProjectMeta, data: ArrayBuffer): Promise<void> {
		const storedInOpfs = await writeOpfs(meta.opfsPath, data);
		const db = await openDb();
		await new Promise<void>((resolve, reject) => {
			const tx = db.transaction([STORE_PROJECTS, STORE_BLOBS], 'readwrite');
			tx.objectStore(STORE_PROJECTS).put(meta);
			if (!storedInOpfs) {
				tx.objectStore(STORE_BLOBS).put(data, meta.id);
			}
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
		});
	}

	async readProjectData(meta: SavedProjectMeta): Promise<ArrayBuffer> {
		const fromOpfs = await readOpfs(meta.opfsPath);
		if (fromOpfs) return fromOpfs;

		const db = await openDb();
		return new Promise((resolve, reject) => {
			const tx = db.transaction(STORE_BLOBS, 'readonly');
			const req = tx.objectStore(STORE_BLOBS).get(meta.id);
			req.onsuccess = () => {
				if (req.result instanceof ArrayBuffer) {
					resolve(req.result);
				} else {
					reject(new Error(`Dados do projeto "${meta.name}" não encontrados no storage local.`));
				}
			};
			req.onerror = () => reject(req.error);
		});
	}

	async deleteProject(id: string): Promise<void> {
		const db = await openDb();
		const meta = await new Promise<SavedProjectMeta | undefined>((resolve) => {
			const tx = db.transaction(STORE_PROJECTS, 'readonly');
			const req = tx.objectStore(STORE_PROJECTS).get(id);
			req.onsuccess = () => resolve(req.result as SavedProjectMeta | undefined);
			req.onerror = () => resolve(undefined);
		});

		if (meta?.opfsPath) {
			await deleteOpfs(meta.opfsPath);
		}

		await new Promise<void>((resolve, reject) => {
			const tx = db.transaction([STORE_PROJECTS, STORE_BLOBS], 'readwrite');
			tx.objectStore(STORE_PROJECTS).delete(id);
			tx.objectStore(STORE_BLOBS).delete(id);
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
		});
	}
}
