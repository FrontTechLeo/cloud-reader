import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Clock, LogOut, Pin, PinOff, RefreshCw, Trash2 } from 'lucide-react';
import {
  deleteArchive,
  listArchives,
  pinArchive,
  unpinArchive,
  type ArchiveListItem,
} from '../lib/api';
import { formatBytes, formatRemaining } from '../lib/paths';
import { UploadPanel } from './UploadPanel';

interface ShelfViewProps {
  userEmail: string | null;
  onLogout: () => void;
  onOpenArchive: (id: string) => void;
}

export function ShelfView({ userEmail, onLogout, onOpenArchive }: ShelfViewProps) {
  const [tab, setTab] = useState<'temp' | 'pinned'>('temp');
  const [items, setItems] = useState<ArchiveListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listArchives(tab);
      setItems(res.items || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载书架失败');
    } finally {
      setLoading(false);
    }
  }, [tab]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleTogglePin(item: ArchiveListItem) {
    setBusyId(item.id);
    try {
      if (item.is_pinned) {
        await unpinArchive(item.id);
      } else {
        await pinArchive(item.id);
      }
      await load();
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
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="safe-area-pad min-h-screen bg-slate-50">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-600 text-white">
              <BookOpen className="h-4 w-4" />
            </div>
            <span className="text-base font-semibold text-slate-900">Cloud Reader</span>
          </div>
          <div className="flex items-center gap-3">
            {userEmail && <span className="hidden text-xs text-slate-500 sm:inline">{userEmail}</span>}
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100"
            >
              <LogOut className="h-3.5 w-3.5" />
              退出
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        <UploadPanel
          onUploaded={(archiveId) => {
            setTab('temp');
            onOpenArchive(archiveId);
          }}
        />

        <div className="mb-4 flex items-center justify-between">
          <div className="inline-flex rounded-xl bg-slate-200/80 p-1">
            <button
              type="button"
              onClick={() => setTab('temp')}
              className={`rounded-lg px-4 py-1.5 text-sm font-medium transition ${
                tab === 'temp' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              临时暂存
            </button>
            <button
              type="button"
              onClick={() => setTab('pinned')}
              className={`rounded-lg px-4 py-1.5 text-sm font-medium transition ${
                tab === 'pinned' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              永久收藏
            </button>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>

        {error && (
          <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            {error}
          </div>
        )}

        {loading ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-32 animate-pulse rounded-2xl bg-slate-200/70" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center text-sm text-slate-500">
            {tab === 'temp' ? '暂无临时文档包，拖入文件夹或 .zip 开始阅读吧。' : '暂无永久收藏的文档包。'}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {items.map((item) => (
              <div
                key={item.id}
                className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 shadow-xs transition hover:border-indigo-300 hover:shadow-sm"
              >
                <button
                  type="button"
                  onClick={() => onOpenArchive(item.id)}
                  className="text-left"
                >
                  <h3 className="line-clamp-1 text-base font-semibold text-slate-900">
                    {item.title}
                  </h3>
                  <p className="mt-1 line-clamp-1 text-xs text-slate-500">
                    入口：{item.entry_file}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                    <span>{item.file_count} 个文件</span>
                    <span>·</span>
                    <span>{formatBytes(item.total_bytes)}</span>
                  </div>
                </button>

                <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs ${
                      item.is_pinned
                        ? 'bg-emerald-50 text-emerald-700'
                        : 'bg-amber-50 text-amber-700'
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
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-indigo-600 disabled:opacity-40"
                    >
                      {item.is_pinned ? <PinOff className="h-4 w-4" /> : <Pin className="h-4 w-4" />}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === item.id}
                      onClick={() => void handleDelete(item)}
                      title="删除文档包"
                      className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
