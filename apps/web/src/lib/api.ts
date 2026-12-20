import { getIdToken } from './firebase';

const API_BASE = ((import.meta.env.VITE_API_BASE_URL as string | undefined) || '').replace(/\/+$/, '');

export function prewarmApi(): void {
  // Fire-and-forget wake-up so Cloud Run scales up while user browses cached shelf.
  fetch(`${API_BASE}/health`, { method: 'GET', cache: 'no-store' }).catch(() => {});
}

export interface ArchiveFile {
  path: string;
  mime: string;
  size: number;
  is_md: boolean;
}

export const DEFAULT_COLLECTION_ID = 'default';

export interface Collection {
  id: string;
  uid: string;
  name: string;
  description?: string;
  created_at?: string;
  updated_at?: string;
}

export interface ArchiveListItem {
  id: string;
  title: string;
  collection_id?: string;
  entry_file: string;
  is_pinned: boolean;
  file_count: number;
  total_bytes: number;
  created_at: string;
  pinned_at?: string;
  expires_at?: string;
  remaining_seconds?: number;
}

export interface InitArchiveResponse {
  archive_id: string;
  gcs_prefix: string;
  expires_at: string;
  uploads: Array<{
    path: string;
    url: string;
    headers: Record<string, string>;
  }>;
}

export interface ReadingPosition {
  heading_id: string;
  scroll_ratio: number;
}

export interface ReadingProgress {
  uid: string;
  archive_id: string;
  current_file: string;
  positions: Record<string, ReadingPosition>;
  updated_at: string;
}

export interface LastRead {
  archive_id: string;
  title: string;
  file_path: string;
  heading_id: string;
  scroll_ratio: number;
  updated_at: string;
}

export interface ManifestResponse {
  archive: ArchiveListItem & { files: ArchiveFile[] };
  progress: ReadingProgress | null;
  asset_urls: Record<string, string>;
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
  });

  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore non-json error body
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export function listArchives(
  tab: 'temp' | 'pinned',
  collectionId?: string,
): Promise<{ tab: string; items: ArchiveListItem[]; last_read?: LastRead | null }> {
  const params = new URLSearchParams({ tab });
  if (collectionId && collectionId !== 'all') {
    params.set('collection_id', collectionId);
  }
  return apiFetch(`/api/archives?${params.toString()}`);
}

export function listCollections(): Promise<{ items: Collection[] }> {
  return apiFetch('/api/collections');
}

export function createCollection(name: string, description = ''): Promise<Collection> {
  return apiFetch('/api/collections', {
    method: 'POST',
    body: JSON.stringify({ name, description }),
  });
}

export function updateCollection(
  id: string,
  name: string,
  description = '',
): Promise<Collection> {
  return apiFetch(`/api/collections/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name, description }),
  });
}

export function deleteCollection(id: string): Promise<{ id: string; deleted: boolean }> {
  return apiFetch(`/api/collections/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function moveArchiveCollection(
  archiveId: string,
  collectionId: string,
): Promise<{ archive_id: string; collection_id: string }> {
  return apiFetch(`/api/archives/${encodeURIComponent(archiveId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ collection_id: collectionId }),
  });
}

export function initArchive(
  title: string,
  files: Array<{ path: string; size: number; mime: string }>,
  collectionId?: string,
): Promise<InitArchiveResponse> {
  return apiFetch('/api/archives/init', {
    method: 'POST',
    body: JSON.stringify({
      title,
      files,
      ...(collectionId ? { collection_id: collectionId } : {}),
    }),
  });
}

export function completeArchive(id: string, entryFile?: string): Promise<{ archive_id: string; status: string; entry_file: string }> {
  return apiFetch(`/api/archives/${encodeURIComponent(id)}/complete`, {
    method: 'POST',
    body: JSON.stringify(entryFile ? { entry_file: entryFile } : {}),
  });
}

export function getManifest(id: string): Promise<ManifestResponse> {
  return apiFetch(`/api/archives/${encodeURIComponent(id)}/manifest`);
}

export function signAssets(id: string, paths: string[]): Promise<{ asset_urls: Record<string, string> }> {
  return apiFetch(`/api/archives/${encodeURIComponent(id)}/sign-assets`, {
    method: 'POST',
    body: JSON.stringify({ paths }),
  });
}

export function pinArchive(id: string): Promise<{ archive_id: string; is_pinned: boolean }> {
  return apiFetch(`/api/archives/${encodeURIComponent(id)}/pin`, { method: 'POST' });
}

export function unpinArchive(id: string): Promise<{ archive_id: string; is_pinned: boolean }> {
  return apiFetch(`/api/archives/${encodeURIComponent(id)}/unpin`, { method: 'POST' });
}

export function deleteArchive(id: string): Promise<{ archive_id: string; deleted: boolean }> {
  return apiFetch(`/api/archives/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function saveProgress(
  id: string,
  filePath: string,
  headingId: string,
  scrollRatio: number,
  options?: { keepalive?: boolean },
): Promise<{ status: string; updated_at?: string }> {
  return apiFetch(`/api/archives/${encodeURIComponent(id)}/progress`, {
    method: 'PUT',
    keepalive: options?.keepalive,
    body: JSON.stringify({
      file_path: filePath,
      heading_id: headingId,
      scroll_ratio: scrollRatio,
    }),
  });
}
