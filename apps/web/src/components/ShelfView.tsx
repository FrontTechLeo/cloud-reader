import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Clock,
  Folder,
  FolderCog,
  LogOut,
  Palette,
  Pin,
  PinOff,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import {
  DEFAULT_COLLECTION_ID,
  deleteArchive,
  listArchives,
  listCollections,
  moveArchiveCollection,
  pinArchive,
  unpinArchive,
  type ArchiveListItem,
  type Collection,
  type LastRead,
} from '../lib/api';
import {
  formatRelativeTime,
  getLocalArchiveProgress,
  getLocalLastRead,
  getProgressPercent,
  pickNewerLastRead,
  removeLocalArchiveProgress,
  saveLocalLastRead,
} from '../lib/readingProgress';
import { formatBytes, formatRemaining } from '../lib/paths';
import {
  ALL_THEMES,
  THEME_LABELS,
  THEME_SWATCHES,
  type ReaderSettings,
} from '../lib/theme';
import { UploadPanel } from './UploadPanel';
import { CollectionManagerModal } from './CollectionManagerModal';

const SHELF_CACHE_PREFIX = 'cloud-reader:shelf-cache:v1:';
const COLLECTIONS_CACHE_KEY = 'cloud-reader:collections:v1';
const SHELF_FILTER_KEY = 'cloud-reader:shelf-filter:v1';
const FALLBACK_DEFAULT_COLLECTION: Collection = {
  id: DEFAULT_COLLECTION_ID,
  uid: '',
  name: '默认',
  description: '未指定集合的文档默认保存在这里',
};

function readShelfFilter(): { tab: 'temp' | 'pinned'; collection: string } {
  try {
    const raw = window.localStorage.getItem(SHELF_FILTER_KEY);
    if (!raw) return { tab: 'temp', collection: 'all' };
    const parsed = JSON.parse(raw) as { tab?: string; collection?: string };
    return {
      tab: parsed.tab === 'pinned' ? 'pinned' : 'temp',
      collection: typeof parsed.collection === 'string' && parsed.collection ? parsed.collection : 'all',
    };
  } catch {
    return { tab: 'temp', collection: 'all' };
  }
}

function writeShelfFilter(tab: 'temp' | 'pinned', collection: string): void {
  try {
    window.localStorage.setItem(SHELF_FILTER_KEY, JSON.stringify({ tab, collection }));
  } catch {
    // ignore storage errors
  }
}

function readCollectionsCache(): Collection[] {
  try {
    const raw = window.localStorage.getItem(COLLECTIONS_CACHE_KEY);
    if (!raw) return [FALLBACK_DEFAULT_COLLECTION];
    const parsed = JSON.parse(raw) as Collection[];
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // ignore storage errors
  }
  return [FALLBACK_DEFAULT_COLLECTION];
}

function writeCollectionsCache(items: Collection[]): void {
  try {
    window.localStorage.setItem(COLLECTIONS_CACHE_KEY, JSON.stringify(items));
  } catch {
    // ignore storage errors
  }
}

function readShelfCache(tab: 'temp' | 'pinned'): ArchiveListItem[] | null {
  try {
    const raw = window.localStorage.getItem(SHELF_CACHE_PREFIX + tab);
    if (!raw) return null;
    return JSON.parse(raw) as ArchiveListItem[];
  } catch {
    return null;
  }
}

function writeShelfCache(tab: 'temp' | 'pinned', items: ArchiveListItem[]): void {
  try {
    window.localStorage.setItem(SHELF_CACHE_PREFIX + tab, JSON.stringify(items));
  } catch {
    // ignore storage errors
  }
}

interface ShelfViewProps {
  userEmail: string | null;
  settings: ReaderSettings;
  onChangeSettings: (next: ReaderSettings) => void;
  onLogout: () => void;
  onOpenArchive: (id: string) => void;
  onRegisterBackHandler?: (handler: (() => boolean) | null) => void;
}

export function ShelfView({
  userEmail,
  settings,
  onChangeSettings,
  onLogout,
  onOpenArchive,
  onRegisterBackHandler,
}: ShelfViewProps) {
  const initialFilter = useMemo(() => readShelfFilter(), []);
  const [tab, setTab] = useState<'temp' | 'pinned'>(initialFilter.tab);
  const [items, setItems] = useState<ArchiveListItem[]>(() => readShelfCache(initialFilter.tab) || []);
  const [otherTabCount, setOtherTabCount] = useState<number | null>(() => {
    const other = initialFilter.tab === 'temp' ? 'pinned' : 'temp';
    const cached = readShelfCache(other);
    return cached ? cached.length : null;
  });
  const [loading, setLoading] = useState(() => readShelfCache(initialFilter.tab) === null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [themeMenuOpen, setThemeMenuOpen] = useState(false);
  const [collectionModalOpen, setCollectionModalOpen] = useState(false);
  const [collections, setCollections] = useState<Collection[]>(() => readCollectionsCache());
  const [selectedCollection, setSelectedCollection] = useState<string>(initialFilter.collection);
  const [lastRead, setLastRead] = useState<LastRead | null>(() => getLocalLastRead());

  useEffect(() => {
    writeShelfFilter(tab, selectedCollection);
  }, [tab, selectedCollection]);

  const loadOtherTabCount = useCallback(async () => {
    const other = tab === 'temp' ? 'pinned' : 'temp';
    const cached = readShelfCache(other);
    if (cached) setOtherTabCount(cached.length);
    try {
      const res = await listArchives(other);
      const next = res.items || [];
      writeShelfCache(other, next);
      setOtherTabCount(next.length);
    } catch {
      // keep cached count on transient errors
    }
  }, [tab]);

  const loadCollections = useCallback(async () => {
    try {
      const res = await listCollections();
      const next = res.items?.length ? res.items : [FALLBACK_DEFAULT_COLLECTION];
      setCollections(next);
      writeCollectionsCache(next);
      setSelectedCollection((cur) =>
        cur === 'all' || next.some((c) => c.id === cur) ? cur : 'all',
      );
    } catch {
      // keep cached collections on transient errors
    }
  }, []);

  const load = useCallback(async (showSkeleton = false) => {
    const cached = readShelfCache(tab);
    if (cached && !showSkeleton) {
      setItems(cached);
      setLoading(false);
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const res = await listArchives(tab);
      const next = res.items || [];
      setItems(next);
      writeShelfCache(tab, next);
      const mergedLast = pickNewerLastRead(res.last_read, getLocalLastRead());
      setLastRead(mergedLast);
      if (mergedLast) {
        saveLocalLastRead(mergedLast);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载书架失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [tab]);

  useEffect(() => {
    void load();
    void loadOtherTabCount();
  }, [load, loadOtherTabCount]);

  useEffect(() => {
    void loadCollections();
  }, [loadCollections]);

  useEffect(() => {
    if (!onRegisterBackHandler) return;
    onRegisterBackHandler(() => {
      if (collectionModalOpen) {
        setCollectionModalOpen(false);
        return true;
      }
      if (themeMenuOpen) {
        setThemeMenuOpen(false);
        return true;
      }
      return false;
    });
    return () => onRegisterBackHandler(null);
  }, [onRegisterBackHandler, collectionModalOpen, themeMenuOpen]);

  const collectionCounts = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of items) {
      const cid = item.collection_id || DEFAULT_COLLECTION_ID;
      map[cid] = (map[cid] || 0) + 1;
    }
    return map;
  }, [items]);

  const tempCount = tab === 'temp' ? items.length : otherTabCount;
  const pinnedCount = tab === 'pinned' ? items.length : otherTabCount;

  const filteredItems = useMemo(() => {
    if (selectedCollection === 'all') return items;
    return items.filter(
      (item) => (item.collection_id || DEFAULT_COLLECTION_ID) === selectedCollection,
    );
  }, [items, selectedCollection]);

  async function handleMoveCollection(item: ArchiveListItem, collectionId: string) {
    setBusyId(item.id);
    setError(null);
    try {
      await moveArchiveCollection(item.id, collectionId);
      setItems((prev) => {
        const next = prev.map((it) =>
          it.id === item.id ? { ...it, collection_id: collectionId } : it,
        );
        writeShelfCache(tab, next);
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '移动集合失败');
    } finally {
      setBusyId(null);
    }
  }

  async function handleTogglePin(item: ArchiveListItem) {
    setBusyId(item.id);
    try {
      if (item.is_pinned) {
        await unpinArchive(item.id);
      } else {
        await pinArchive(item.id);
      }
      await load(true);
      void loadOtherTabCount();
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(item: ArchiveListItem) {
    if (!window.confirm(`确定删除「${item.title}」吗？此操作无法撤销。`)) return;
    setBusyId(item.id);
    try {
      await deleteArchive(item.id);
      removeLocalArchiveProgress(item.id);
      setLastRead(getLocalLastRead());
      await load(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="cr-surface safe-area-pad min-h-screen">
      <header className="cr-header sticky top-0 z-20 border-b backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="cr-btn-primary flex h-9 w-9 items-center justify-center rounded-xl shadow-xs">
              <BookOpen className="h-4.5 w-4.5" />
            </div>
            <span className="text-base font-bold tracking-tight">Cloud Reader</span>
          </div>

          <div className="relative flex items-center gap-2 sm:gap-3">
            {userEmail && (
              <span className="cr-muted hidden text-xs sm:inline">{userEmail}</span>
            )}

            <button
              type="button"
              onClick={() => setThemeMenuOpen((v) => !v)}
              className="cr-btn-ghost inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold"
              title="切换主题"
            >
              <Palette className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{THEME_LABELS[settings.theme].replace('（默认）', '')}</span>
            </button>

            {themeMenuOpen && (
              <div className="cr-card cr-border absolute right-0 top-10 z-30 w-48 space-y-1 rounded-2xl border p-2 shadow-xl">
                {ALL_THEMES.map((t) => {
                  const sw = THEME_SWATCHES[t];
                  const active = settings.theme === t;
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => {
                        onChangeSettings({ ...settings, theme: t });
                        setThemeMenuOpen(false);
                      }}
                      className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs font-medium transition ${
                        active ? 'cr-badge-pin' : 'hover:bg-slate-500/10'
                      }`}
                    >
                      <span
                        className="h-3 w-3 shrink-0 rounded-full"
                        style={{ backgroundColor: sw.primary }}
                      />
                      <span className="truncate">{THEME_LABELS[t]}</span>
                    </button>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={onLogout}
              className="cr-border inline-flex items-center gap-1 rounded-full border px-3 py-1.5 text-xs hover:bg-slate-500/10"
            >
              <LogOut className="h-3.5 w-3.5" />
              退出
            </button>
          </div>
        </div>
      </header>

      <main
        className="mx-auto max-w-6xl px-4 py-6 sm:px-6"
        onClick={() => themeMenuOpen && setThemeMenuOpen(false)}
      >
        {lastRead && (() => {
          const pct = getProgressPercent(lastRead.scroll_ratio);
          const relTime = formatRelativeTime(lastRead.updated_at);
          return (
            <button
              type="button"
              onClick={() => onOpenArchive(lastRead.archive_id)}
              className="cr-card cr-border mb-5 flex w-full flex-col gap-3 rounded-2xl border p-4 text-left shadow-xs transition hover:shadow-md sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="cr-badge-pin inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-semibold">
                    <BookOpen className="h-3 w-3" /> 继续阅读
                  </span>
                  {relTime && <span className="cr-muted">{relTime}</span>}
                </div>
                <div className="mt-1.5 truncate text-base font-bold">
                  {lastRead.title || '未命名文档包'}
                </div>
                <div className="cr-muted mt-0.5 truncate text-xs">
                  上次阅读：{lastRead.file_path}
                </div>
                <div className="mt-2.5 flex items-center gap-2.5">
                  <div className="cr-sidebar h-1.5 flex-1 overflow-hidden rounded-full">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${pct}%`,
                        backgroundColor: 'var(--cr-primary)',
                      }}
                    />
                  </div>
                  <span className="cr-muted shrink-0 text-xs font-medium tabular-nums">
                    {pct}%
                  </span>
                </div>
              </div>
              <span className="cr-btn-primary inline-flex shrink-0 items-center justify-center gap-1 rounded-full px-4 py-2 text-xs font-semibold sm:text-sm">
                继续阅读
                <ArrowRight className="h-4 w-4" />
              </span>
            </button>
          );
        })()}

        <UploadPanel
          collections={collections}
          defaultCollectionId={
            selectedCollection === 'all' ? DEFAULT_COLLECTION_ID : selectedCollection
          }
          onUploaded={(archiveId) => {
            setTab('temp');
            onOpenArchive(archiveId);
          }}
        />

        <div className="cr-border mb-2.5 flex items-center justify-between border-b">
          <div className="flex items-center gap-5" role="tablist" aria-label="文档分类">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'temp'}
              onClick={() => setTab('temp')}
              className={`relative inline-flex items-center gap-1.5 px-0.5 pt-1 pb-2.5 text-sm font-semibold transition ${
                tab === 'temp' ? '' : 'cr-muted hover:opacity-85'
              }`}
            >
              临时暂存
              {tempCount !== null && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium tabular-nums ${
                    tab === 'temp' ? 'cr-badge-pin' : 'cr-badge-temp'
                  }`}
                >
                  {tempCount}
                </span>
              )}
              {tab === 'temp' && (
                <span className="cr-tab-indicator absolute right-0 -bottom-px left-0 h-0.5 rounded-full" />
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'pinned'}
              onClick={() => setTab('pinned')}
              className={`relative inline-flex items-center gap-1.5 px-0.5 pt-1 pb-2.5 text-sm font-semibold transition ${
                tab === 'pinned' ? '' : 'cr-muted hover:opacity-85'
              }`}
            >
              永久收藏
              {pinnedCount !== null && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium tabular-nums ${
                    tab === 'pinned' ? 'cr-badge-pin' : 'cr-badge-temp'
                  }`}
                >
                  {pinnedCount}
                </span>
              )}
              {tab === 'pinned' && (
                <span className="cr-tab-indicator absolute right-0 -bottom-px left-0 h-0.5 rounded-full" />
              )}
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              void load(false);
              void loadOtherTabCount();
              void loadCollections();
            }}
            className="cr-muted cr-hover-soft mb-1 inline-flex h-8 w-8 items-center justify-center rounded-lg transition"
            title="刷新"
            aria-label="刷新书架"
          >
            <RefreshCw className={`h-4 w-4 ${loading || refreshing ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="mb-4 flex items-center gap-2">
          <div className="cr-no-scrollbar cr-fade-right flex flex-1 items-center gap-1.5 overflow-x-auto pr-4">
            <button
              type="button"
              onClick={() => setSelectedCollection('all')}
              className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition ${
                selectedCollection === 'all'
                  ? 'cr-col-chip-active font-semibold'
                  : 'cr-muted cr-hover-soft border-transparent'
              }`}
            >
              全部
              <span className="text-[10px] tabular-nums opacity-75">{items.length}</span>
            </button>
            {collections.map((c) => {
              const active = selectedCollection === c.id;
              const count = collectionCounts[c.id] || 0;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setSelectedCollection(c.id)}
                  className={`inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1 text-xs transition ${
                    active
                      ? 'cr-col-chip-active font-semibold'
                      : 'cr-muted cr-hover-soft border-transparent'
                  }`}
                >
                  <Folder className="h-3 w-3" />
                  {c.name}
                  <span className="text-[10px] tabular-nums opacity-75">{count}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => setCollectionModalOpen(true)}
            className="cr-card cr-border cr-muted inline-flex shrink-0 items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium transition hover:opacity-90"
            title="管理集合"
          >
            <FolderCog className="h-3.5 w-3.5" />
            管理
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-rose-300/60 bg-rose-500/10 px-4 py-3 text-sm text-rose-500">
            {error}
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="cr-card h-32 animate-pulse rounded-2xl border opacity-70" />
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="cr-card cr-border cr-muted rounded-2xl border border-dashed p-12 text-center text-sm">
            {selectedCollection !== 'all' ? (
              <div className="flex flex-col items-center gap-3">
                <span>当前集合下暂无文档包，可切换其他集合或上传至此集合。</span>
                <button
                  type="button"
                  onClick={() => setSelectedCollection('all')}
                  className="cr-btn-ghost rounded-full px-3.5 py-1.5 text-xs font-semibold"
                >
                  查看全部集合
                </button>
              </div>
            ) : tab === 'temp' ? (
              '暂无临时文档包，拖入文件夹或 .zip 开始阅读吧。'
            ) : (
              '暂无永久收藏的文档包。'
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredItems.map((item) => {
              const localProg = getLocalArchiveProgress(item.id);
              const savedFile = localProg?.current_file;
              const savedPos = savedFile ? localProg?.positions[savedFile] : undefined;
              const savedPct = savedPos ? getProgressPercent(savedPos.scroll_ratio) : 0;
              const itemCollectionId = item.collection_id || DEFAULT_COLLECTION_ID;
              return (
              <div
                key={item.id}
                className="cr-card cr-border flex flex-col justify-between rounded-2xl border p-4 shadow-xs transition hover:shadow-md"
              >
                <button
                  type="button"
                  onClick={() => onOpenArchive(item.id)}
                  className="text-left"
                >
                  <h3 className="line-clamp-1 text-base font-bold">{item.title}</h3>
                  <p className="cr-muted mt-1 line-clamp-1 text-xs">
                    {savedFile
                      ? `上次：${savedFile}${savedPct > 0 ? ` · ${savedPct}%` : ''}`
                      : `入口：${item.entry_file}`}
                  </p>
                </button>

                <div className="cr-muted mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <span>{item.file_count} 个文件</span>
                  <span>·</span>
                  <span>{formatBytes(item.total_bytes)}</span>
                  <span>·</span>
                  <label className="inline-flex items-center gap-1">
                    <Folder className="h-3 w-3 shrink-0" />
                    <select
                      value={itemCollectionId}
                      disabled={busyId === item.id}
                      onChange={(e) => void handleMoveCollection(item, e.target.value)}
                      aria-label={`移动「${item.title}」到集合`}
                      className="cr-input max-w-36 rounded-md border px-1.5 py-0.5 text-[11px] font-medium outline-none"
                    >
                      {collections.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="cr-border mt-3 flex items-center justify-between border-t pt-2.5">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                      item.is_pinned ? 'cr-badge-pin' : 'cr-badge-temp'
                    }`}
                  >
                    {item.is_pinned ? (
                      <>
                        <Pin className="h-3 w-3" /> 永久保存
                      </>
                    ) : (
                      <>
                        <Clock className="h-3 w-3" /> {formatRemaining(item.remaining_seconds)}
                      </>
                    )}
                  </span>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleTogglePin(item)}
                      title={item.is_pinned ? '取消永久保存' : '转为永久保存'}
                      className="cr-muted rounded-lg p-1.5 hover:bg-slate-500/10 disabled:opacity-40"
                    >
                      {item.is_pinned ? (
                        <PinOff className="h-4 w-4" />
                      ) : (
                        <Pin className="h-4 w-4" />
                      )}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleDelete(item)}
                      title="删除文档包"
                      className="cr-muted rounded-lg p-1.5 hover:bg-rose-500/10 hover:text-rose-500 disabled:opacity-40"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
              );
            })}
          </div>
        )}
      </main>

      <CollectionManagerModal
        open={collectionModalOpen}
        collections={collections}
        onChanged={async (deletedId) => {
          if (deletedId && selectedCollection === deletedId) {
            setSelectedCollection('all');
          }
          await loadCollections();
          await load(true);
        }}
        onClose={() => setCollectionModalOpen(false)}
      />
    </div>
  );
}
