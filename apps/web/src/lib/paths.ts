export function isExternalHref(href: string): boolean {
  return /^(https?:|mailto:|tel:|data:|blob:|#)/i.test(href.trim());
}

/**
 * Resolves a relative link/image path against the current Markdown file's directory.
 * Safely decodes URI components for Chinese/space filenames.
 */
export function resolveRelativePath(currentMdPath: string, rawTarget: string): string | null {
  const withoutHash = rawTarget.split('#')[0].split('?')[0].trim();
  if (!withoutHash) return null;

  let decoded = withoutHash;
  try {
    decoded = decodeURIComponent(withoutHash);
  } catch {
    // keep raw string if malformed percent-encoding
  }

  const baseParts = currentMdPath.includes('/')
    ? currentMdPath.split('/').slice(0, -1)
    : [];

  const target = decoded.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = decoded.startsWith('/') ? [] : [...baseParts];

  for (const seg of target.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.length > 0 ? parts.join('/') : null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRemaining(seconds?: number): string {
  if (seconds == null) return '永久保存';
  if (seconds <= 0) return '即将过期';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  if (days > 0) return `剩余 ${days} 天 ${hours} 小时`;
  if (hours > 0) return `剩余 ${hours} 小时`;
  const mins = Math.max(1, Math.floor(seconds / 60));
  return `剩余 ${mins} 分钟`;
}
