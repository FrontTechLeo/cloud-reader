import type { ManifestResponse } from './api';

const DB_NAME = 'cloud-reader-offline';
const DB_VERSION = 1;
const STORE_NAME = 'archives';
const DOWNLOAD_CONCURRENCY = 6;

export interface OfflineArchiveRecord {
  id: string;
  cachedAt: string;
  manifest: ManifestResponse;
  texts: Record<string, string>;
  blobs: Record<string, Blob>;
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getOfflineArchive(id: string): Promise<OfflineArchiveRecord | null> {
  try {
    const db = await openDB();
    return await new Promise<OfflineArchiveRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve((req.result as OfflineArchiveRecord | undefined) || null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function removeOfflineArchive(id: string): Promise<void> {
  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function cacheArchiveOffline(
  manifest: ManifestResponse,
  resolveUrl: (relPath: string) => Promise<string | null>,
  onProgress?: (done: number, total: number) => void,
): Promise<OfflineArchiveRecord> {
  const files = manifest.archive.files;
  const queue = [...files];
  const texts: Record<string, string> = {};
  const blobs: Record<string, Blob> = {};
  let done = 0;

  const workers = Math.min(DOWNLOAD_CONCURRENCY, Math.max(1, queue.length));
  async function runWorker() {
    while (queue.length > 0) {
      const f = queue.shift();
      if (!f) return;
      const url = await resolveUrl(f.path);
      if (url) {
        const res = await fetch(url);
        if (res.ok) {
          if (f.is_md) {
            texts[f.path] = await res.text();
          } else {
            blobs[f.path] = await res.blob();
          }
        }
      }
      done += 1;
      onProgress?.(done, files.length);
    }
  }

  await Promise.all(Array.from({ length: workers }, () => runWorker()));

  const record: OfflineArchiveRecord = {
    id: manifest.archive.id,
    cachedAt: new Date().toISOString(),
    manifest,
    texts,
    blobs,
  };

  const db = await openDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return record;
}
