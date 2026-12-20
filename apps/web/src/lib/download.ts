import JSZip from 'jszip';
import { Capacitor } from '@capacitor/core';
import type { ManifestResponse } from './api';
import type { OfflineArchiveRecord } from './offlineCache';

const EXPORT_CONCURRENCY = 6;

export type ExportOutcome = 'downloaded' | 'shared' | 'native-hint';

export function sanitizeFilename(name: string, fallback = 'document'): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '');
  return cleaned || fallback;
}

function getBaseName(relPath: string): string {
  const parts = relPath.split('/').filter(Boolean);
  return parts[parts.length - 1] || 'document.md';
}

export function inferImageFilename(src: string, alt: string, index: number): string {
  const cleanAlt = sanitizeFilename(alt || '', '');
  let ext = '';
  try {
    const pathname = new URL(src, window.location.href).pathname;
    const match = pathname.match(/\.([a-zA-Z0-9]{2,5})$/);
    if (match) ext = match[1].toLowerCase();
  } catch {
    // ignore invalid URLs
  }
  if (!ext || ext === 'bin') ext = 'png';
  const base = cleanAlt ? cleanAlt.replace(/\.[a-zA-Z0-9]{2,5}$/, '') : `image-${index + 1}`;
  return `${sanitizeFilename(base, `image-${index + 1}`)}.${ext}`;
}

export async function triggerBlobDownload(blob: Blob, filename: string): Promise<ExportOutcome> {
  const safeName = sanitizeFilename(filename);

  // On native Capacitor WebView, <a download> is often ignored; prefer Web Share when available.
  if (Capacitor.isNativePlatform()) {
    try {
      const file = new File([blob], safeName, { type: blob.type || 'application/octet-stream' });
      const nav = navigator as Navigator & {
        canShare?: (data: ShareData) => boolean;
      };
      if (typeof nav.share === 'function' && (!nav.canShare || nav.canShare({ files: [file] }))) {
        await nav.share({ files: [file], title: safeName });
        return 'shared';
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return 'shared';
      }
      // Fall through to standard hint if share is unsupported.
    }
    return 'native-hint';
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = safeName;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return 'downloaded';
}

export async function downloadCurrentMarkdown(
  filePath: string,
  content: string,
): Promise<ExportOutcome> {
  const base = getBaseName(filePath);
  const filename = base.toLowerCase().endsWith('.md') ? base : `${base}.md`;
  const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
  return triggerBlobDownload(blob, filename);
}

export async function downloadImageFromUrl(
  src: string,
  filename: string,
): Promise<ExportOutcome> {
  const res = await fetch(src);
  if (!res.ok) {
    throw new Error(`图片拉取失败 (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  return triggerBlobDownload(blob, filename);
}

export async function downloadArchiveZip(
  manifest: ManifestResponse,
  ensureSignedUrl: (relPath: string) => Promise<string | null>,
  offlineRecord: OfflineArchiveRecord | null,
  onProgress?: (done: number, total: number) => void,
): Promise<ExportOutcome> {
  const files = manifest.archive.files || [];
  if (files.length === 0) {
    throw new Error('文档包内没有可导出的文件');
  }
  const zip = new JSZip();
  let done = 0;
  onProgress?.(0, files.length);

  let cursor = 0;
  async function worker() {
    while (cursor < files.length) {
      const idx = cursor++;
      const f = files[idx];
      if (f.is_md && offlineRecord?.texts[f.path] !== undefined) {
        zip.file(f.path, offlineRecord.texts[f.path]);
      } else if (offlineRecord?.blobs[f.path]) {
        zip.file(f.path, offlineRecord.blobs[f.path]);
      } else {
        const url = await ensureSignedUrl(f.path);
        if (!url) {
          throw new Error(`无法获取文件地址：${f.path}`);
        }
        const res = await fetch(url);
        if (!res.ok) {
          throw new Error(`下载失败：${f.path} (HTTP ${res.status})`);
        }
        const blob = await res.blob();
        zip.file(f.path, blob);
      }
      done += 1;
      onProgress?.(done, files.length);
    }
  }

  const workers = Array.from(
    { length: Math.min(EXPORT_CONCURRENCY, files.length) },
    () => worker(),
  );
  await Promise.all(workers);

  const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const zipName = `${sanitizeFilename(manifest.archive.title, 'cloud-reader-archive')}.zip`;
  return triggerBlobDownload(zipBlob, zipName);
}

export function buildDocumentShareUrl(archiveId: string, filePath?: string): string {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('archive', archiveId);
  if (filePath) {
    url.searchParams.set('file', filePath);
  }
  return url.toString();
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below.
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
