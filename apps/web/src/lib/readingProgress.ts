import type { LastRead, ReadingPosition, ReadingProgress } from './api';

const LAST_READ_KEY = 'cloud-reader:last-read:v1';
const ARCHIVE_PROGRESS_PREFIX = 'cloud-reader:progress:v1:';

export interface LocalArchiveProgress {
  current_file: string;
  positions: Record<string, ReadingPosition>;
  updated_at: string;
}

function parseTime(iso?: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function clampRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 0;
  return Math.min(1, Math.max(0, ratio));
}

export function getProgressPercent(ratio: number): number {
  return Math.round(clampRatio(ratio) * 100);
}

export function getLocalLastRead(): LastRead | null {
  try {
    const raw = window.localStorage.getItem(LAST_READ_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LastRead>;
    if (!parsed.archive_id || !parsed.file_path) return null;
    return {
      archive_id: parsed.archive_id,
      title: parsed.title || '',
      file_path: parsed.file_path,
      heading_id: parsed.heading_id || '',
      scroll_ratio: clampRatio(Number(parsed.scroll_ratio ?? 0)),
      updated_at: parsed.updated_at || new Date(0).toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveLocalLastRead(item: LastRead): void {
  try {
    const next: LastRead = {
      ...item,
      scroll_ratio: clampRatio(item.scroll_ratio),
    };
    window.localStorage.setItem(LAST_READ_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function clearLocalLastRead(archiveId?: string): void {
  try {
    if (!archiveId) {
      window.localStorage.removeItem(LAST_READ_KEY);
      return;
    }
    const existing = getLocalLastRead();
    if (existing?.archive_id === archiveId) {
      window.localStorage.removeItem(LAST_READ_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getLocalArchiveProgress(archiveId: string): LocalArchiveProgress | null {
  try {
    const raw = window.localStorage.getItem(ARCHIVE_PROGRESS_PREFIX + archiveId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LocalArchiveProgress>;
    if (!parsed.current_file) return null;
    return {
      current_file: parsed.current_file,
      positions: parsed.positions && typeof parsed.positions === 'object' ? parsed.positions : {},
      updated_at: parsed.updated_at || new Date(0).toISOString(),
    };
  } catch {
    return null;
  }
}

export function saveLocalArchiveProgress(
  archiveId: string,
  title: string,
  filePath: string,
  headingId: string,
  scrollRatio: number,
  updatedAt?: string,
): void {
  const ratio = clampRatio(scrollRatio);
  const ts = updatedAt || new Date().toISOString();
  try {
    const existing = getLocalArchiveProgress(archiveId);
    const next: LocalArchiveProgress = {
      current_file: filePath,
      positions: {
        ...(existing?.positions || {}),
        [filePath]: { heading_id: headingId, scroll_ratio: ratio },
      },
      updated_at: ts,
    };
    window.localStorage.setItem(ARCHIVE_PROGRESS_PREFIX + archiveId, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
  saveLocalLastRead({
    archive_id: archiveId,
    title,
    file_path: filePath,
    heading_id: headingId,
    scroll_ratio: ratio,
    updated_at: ts,
  });
}

export function removeLocalArchiveProgress(archiveId: string): void {
  try {
    window.localStorage.removeItem(ARCHIVE_PROGRESS_PREFIX + archiveId);
  } catch {
    // ignore storage errors
  }
  clearLocalLastRead(archiveId);
}

export function mergeArchiveProgress(
  cloud: ReadingProgress | null | undefined,
  local: LocalArchiveProgress | null | undefined,
): LocalArchiveProgress | null {
  if (!cloud && !local) return null;
  if (!cloud) return local || null;
  if (!local) {
    return {
      current_file: cloud.current_file,
      positions: cloud.positions || {},
      updated_at: cloud.updated_at,
    };
  }
  const cloudNewer = parseTime(cloud.updated_at) >= parseTime(local.updated_at);
  return {
    current_file: cloudNewer ? cloud.current_file : local.current_file,
    positions: cloudNewer
      ? { ...local.positions, ...(cloud.positions || {}) }
      : { ...(cloud.positions || {}), ...local.positions },
    updated_at: cloudNewer ? cloud.updated_at : local.updated_at,
  };
}

export function pickNewerLastRead(
  cloud: LastRead | null | undefined,
  local: LastRead | null | undefined,
): LastRead | null {
  if (!cloud && !local) return null;
  if (!cloud) return local || null;
  if (!local) return cloud;
  return parseTime(cloud.updated_at) >= parseTime(local.updated_at) ? cloud : local;
}

export function formatRelativeTime(iso?: string): string {
  const ms = parseTime(iso);
  if (!ms) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay === 1) return '昨天';
  if (diffDay < 30) return `${diffDay} 天前`;
  const d = new Date(ms);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
