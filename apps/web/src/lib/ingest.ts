import { completeArchive, initArchive } from './api';

export interface LocalAsset {
  path: string;
  mime: string;
  data: Blob;
  size: number;
}

export interface UploadProgress {
  phase: 'preparing' | 'uploading' | 'finalizing' | 'done';
  completedFiles: number;
  totalFiles: number;
  uploadedBytes: number;
  totalBytes: number;
  currentFile?: string;
}

const IGNORED_SEGMENTS = new Set(['.git', 'node_modules', '__MACOSX']);
const IGNORED_FILES = new Set(['.DS_Store', 'Thumbs.db']);

export function shouldIgnorePath(relPath: string): boolean {
  const parts = relPath.split('/');
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (!seg || IGNORED_SEGMENTS.has(seg)) return true;
    if (i === parts.length - 1 && IGNORED_FILES.has(seg)) return true;
  }
  return false;
}

export function isMarkdownFile(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.mdx');
}

export function guessMime(relPath: string, fallback = ''): string {
  if (fallback && fallback !== 'application/octet-stream') return fallback;
  const lower = relPath.toLowerCase();
  if (isMarkdownFile(lower)) return 'text/markdown';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.txt')) return 'text/plain';
  if (lower.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}

async function normalizeMarkdownBlob(raw: Blob): Promise<Blob> {
  const buf = await raw.arrayBuffer();
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return new Blob([text], { type: 'text/markdown' });
  } catch {
    // Fallback for legacy GB18030 Chinese markdown files.
    const text = new TextDecoder('gb18030').decode(buf);
    return new Blob([text], { type: 'text/markdown' });
  }
}

function stripCommonRoot(assets: LocalAsset[]): { title: string; assets: LocalAsset[] } {
  if (assets.length === 0) return { title: 'untitled', assets };
  const firstParts = assets.map((a) => a.path.split('/'));
  if (firstParts.every((p) => p.length > 1 && p[0] === firstParts[0][0])) {
    const rootName = firstParts[0][0];
    return {
      title: rootName,
      assets: assets.map((a) => ({
        ...a,
        path: a.path.slice(rootName.length + 1),
      })),
    };
  }
  const firstMd = assets.find((a) => isMarkdownFile(a.path)) || assets[0];
  const baseName = firstMd.path.split('/').pop() || 'markdown-bundle';
  return {
    title: baseName.replace(/\.(md|markdown|mdx|zip)$/i, ''),
    assets,
  };
}

async function prepareAsset(path: string, blob: Blob, fallbackMime = ''): Promise<LocalAsset> {
  const clean = path.replace(/\\/g, '/').replace(/^\/+/, '');
  const data = isMarkdownFile(clean) ? await normalizeMarkdownBlob(blob) : blob;
  return {
    path: clean,
    mime: guessMime(clean, fallbackMime),
    data,
    size: data.size,
  };
}

async function extractZipFile(file: File): Promise<LocalAsset[]> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(file);
  const assets: LocalAsset[] = [];
  const entries = Object.values(zip.files);
  for (const entry of entries) {
    if (entry.dir) continue;
    const rel = entry.name.replace(/\\/g, '/').replace(/^\/+/, '');
    if (shouldIgnorePath(rel)) continue;
    const blob = await entry.async('blob');
    assets.push(await prepareAsset(rel, blob));
  }
  return assets;
}

interface EntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (cb: (f: File) => void, err?: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (cb: (entries: EntryLike[]) => void, err?: (e: unknown) => void) => void };
}

async function walkEntry(entry: EntryLike, prefix: string, out: LocalAsset[]): Promise<void> {
  const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
  if (entry.isDirectory && entry.createReader) {
    if (shouldIgnorePath(`${rel}/placeholder`)) return;
    const reader = entry.createReader();
    const children: EntryLike[] = [];
    while (true) {
      const batch = await new Promise<EntryLike[]>((resolve, reject) => {
        reader.readEntries(resolve, reject);
      });
      if (batch.length === 0) break;
      children.push(...batch);
    }
    for (const child of children) {
      await walkEntry(child, rel, out);
    }
    return;
  }

  if (entry.isFile && entry.file) {
    if (shouldIgnorePath(rel)) return;
    const file = await new Promise<File>((resolve, reject) => entry.file!(resolve, reject));
    if (file.name.toLowerCase().endsWith('.zip')) {
      const zipped = await extractZipFile(file);
      out.push(...zipped);
      return;
    }
    out.push(await prepareAsset(rel, file, file.type));
  }
}

export async function collectFromDataTransfer(dt: DataTransfer): Promise<{ title: string; assets: LocalAsset[] }> {
  const collected: LocalAsset[] = [];
  const items = Array.from(dt.items || []);
  const entries: EntryLike[] = [];
  for (const item of items) {
    const maybe = (item as DataTransferItem & { webkitGetAsEntry?: () => EntryLike | null }).webkitGetAsEntry?.();
    if (maybe) entries.push(maybe);
  }

  if (entries.length > 0) {
    for (const entry of entries) {
      await walkEntry(entry, '', collected);
    }
  } else {
    return collectFromFileList(dt.files);
  }
  return stripCommonRoot(collected);
}

export async function collectFromFileList(list: FileList | File[]): Promise<{ title: string; assets: LocalAsset[] }> {
  const files = Array.from(list);
  const collected: LocalAsset[] = [];
  let zipTitle = '';

  for (const file of files) {
    if (file.name.toLowerCase().endsWith('.zip')) {
      if (!zipTitle) zipTitle = file.name.replace(/\.zip$/i, '');
      const zipped = await extractZipFile(file);
      collected.push(...zipped);
      continue;
    }
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    if (shouldIgnorePath(rel)) continue;
    collected.push(await prepareAsset(rel, file, file.type));
  }

  const stripped = stripCommonRoot(collected);
  return {
    title: zipTitle && files.length === 1 ? zipTitle : stripped.title,
    assets: stripped.assets,
  };
}

async function putWithRetry(url: string, headers: Record<string, string>, body: Blob, retries = 2): Promise<void> {
  let attempt = 0;
  while (true) {
    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers,
        body,
      });
      if (!res.ok) {
        throw new Error(`GCS 上传失败 (${res.status})`);
      }
      return;
    } catch (err) {
      attempt += 1;
      if (attempt > retries) throw err;
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
}

export async function uploadBundle(
  title: string,
  assets: LocalAsset[],
  onProgress: (p: UploadProgress) => void,
  collectionId?: string,
): Promise<string> {
  if (assets.length === 0) throw new Error('未检测到可上传的文件');
  if (assets.length > 500) throw new Error(`文件数超过上限（${assets.length} / 500）`);
  const totalBytes = assets.reduce((sum, a) => sum + a.size, 0);
  if (totalBytes > 100 * 1024 * 1024) throw new Error('总大小超过 100 MB 上限');

  onProgress({
    phase: 'preparing',
    completedFiles: 0,
    totalFiles: assets.length,
    uploadedBytes: 0,
    totalBytes,
  });

  const init = await initArchive(
    title,
    assets.map((a) => ({ path: a.path, size: a.size, mime: a.mime })),
    collectionId,
  );

  const byPath = new Map(assets.map((a) => [a.path, a]));
  const queue = [...init.uploads];
  let completedFiles = 0;
  let uploadedBytes = 0;
  const concurrency = Math.min(6, queue.length);

  async function worker() {
    while (queue.length > 0) {
      const job = queue.shift();
      if (!job) return;
      const asset = byPath.get(job.path);
      if (!asset) continue;
      onProgress({
        phase: 'uploading',
        completedFiles,
        totalFiles: assets.length,
        uploadedBytes,
        totalBytes,
        currentFile: job.path,
      });
      await putWithRetry(job.url, job.headers, asset.data, 2);
      completedFiles += 1;
      uploadedBytes += asset.size;
      onProgress({
        phase: 'uploading',
        completedFiles,
        totalFiles: assets.length,
        uploadedBytes,
        totalBytes,
        currentFile: job.path,
      });
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  onProgress({
    phase: 'finalizing',
    completedFiles,
    totalFiles: assets.length,
    uploadedBytes,
    totalBytes,
  });
  await completeArchive(init.archive_id);

  onProgress({
    phase: 'done',
    completedFiles,
    totalFiles: assets.length,
    uploadedBytes,
    totalBytes,
  });

  return init.archive_id;
}
