// Where the ORIGINAL file lives. It is never uploaded:
//   * temporary: only in this tab (object URL), gone after a reload;
//   * on this device: IndexedDB (the browser's storage for this site), so it
//     plays again after a reload or offline. Another device asks for the file.
// Learner recordings stay on this device too.
import Dexie, { type EntityTable } from 'dexie';

export interface StoredMedia {
  materialId: string;
  blob: Blob;
  name: string;
  size: number;
  type: string;
  savedAt: string;
}

export interface StoredRecording {
  id: string;
  materialId: string;
  segmentId: string | null; // null = a free A-B / position recording
  start: number | null;
  end: number | null;
  blob: Blob;
  mime: string;
  durationMs: number;
  createdAt: string;
}

class ShadowingDB extends Dexie {
  media!: EntityTable<StoredMedia, 'materialId'>;
  recordings!: EntityTable<StoredRecording, 'id'>;
  constructor() {
    // own database: the offline-capture database keeps its version history untouched
    super('french-shadowing');
    this.version(1).stores({ media: 'materialId', recordings: 'id, materialId, segmentId, createdAt' });
  }
}

export const shadowingDB = new ShadowingDB();

/** Files picked in this tab (temporary playback), by material id. */
const sessionFiles = new Map<string, File | Blob>();

export function rememberSessionFile(materialId: string, file: File | Blob): void {
  sessionFiles.set(materialId, file);
}

export function sessionFile(materialId: string): File | Blob | null {
  return sessionFiles.get(materialId) ?? null;
}

export async function saveOnDevice(materialId: string, file: File | Blob, name: string): Promise<void> {
  await shadowingDB.media.put({ materialId, blob: file, name, size: file.size, type: file.type, savedAt: new Date().toISOString() });
}

export async function deviceFile(materialId: string): Promise<StoredMedia | null> {
  return (await shadowingDB.media.get(materialId)) ?? null;
}

export async function removeFromDevice(materialId: string): Promise<void> {
  await shadowingDB.media.delete(materialId);
}

export async function deviceMaterialIds(): Promise<Set<string>> {
  return new Set((await shadowingDB.media.toCollection().primaryKeys()) as string[]);
}

/** Space used / available for this site, when the browser tells. */
export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    return e && typeof e.usage === 'number' && typeof e.quota === 'number' ? { usage: e.usage, quota: e.quota } : null;
  } catch {
    return null;
  }
}

/** Ask the browser not to evict saved files under storage pressure. */
export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

export async function recordingsOf(materialId: string): Promise<StoredRecording[]> {
  const rows = await shadowingDB.recordings.where({ materialId }).toArray();
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function saveRecording(r: StoredRecording): Promise<void> {
  await shadowingDB.recordings.put(r);
}

export async function deleteRecording(id: string): Promise<void> {
  await shadowingDB.recordings.delete(id);
}

export async function deleteMaterialLocal(materialId: string): Promise<void> {
  sessionFiles.delete(materialId);
  await shadowingDB.media.delete(materialId);
  await shadowingDB.recordings.where({ materialId }).delete();
}
