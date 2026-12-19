import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, FileText, Menu, Pin, PinOff, X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import rehypeSlug from 'rehype-slug';
import {
  getManifest,
  pinArchive,
  saveProgress,
  signAssets,
  unpinArchive,
  type ArchiveFile,
  type ManifestResponse,
} from '../lib/api';
import { formatRemaining, isExternalHref, resolveRelativePath } from '../lib/paths';

interface ReaderViewProps {
  archiveId: string;
  onBack: () => void;
}

interface HeadingItem {
  id: string;
  text: string;
  level: number;
}

function extractHeadings(container: HTMLElement | null): HeadingItem[] {
  if (!container) return [];
  const nodes = container.querySelectorAll('h1[id], h2[id], h3[id]');
  return Array.from(nodes).map((el) => ({
    id: el.id,
    text: (el.textContent || '').trim(),
    level: Number(el.tagName.slice(1)),
  }));
}

export function ReaderView({ archiveId, onBack }: ReaderViewProps) {
  const [manifest, setManifest] = useState<ManifestResponse | null>(null);
  const [assetUrls, setAssetUrls] = useState<Record<string, string>>({});
  const [currentFile, setCurrentFile] = useState<string>('');
  const [markdown, setMarkdown] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [docLoading, setDocLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [headings, setHeadings] = useState<HeadingItem[]>([]);
  const articleRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const progressTimerRef = useRef<number | null>(null);
  const assetUrlsRef = useRef<Record<string, string>>({});
  const attemptedSignRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    assetUrlsRef.current = assetUrls;
  }, [assetUrls]);

  useEffect(() => {
    return () => {
      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
      }
    };
  }, []);

  const loadManifest = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await getManifest(archiveId);
      setManifest(data);
      assetUrlsRef.current = data.asset_urls || {};
      attemptedSignRef.current = new Set(Object.keys(data.asset_urls || {}));
      setAssetUrls(data.asset_urls || {});
      const initial = data.progress?.current_file || data.archive.entry_file;
      setCurrentFile(initial);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载文档包失败');
    } finally {
      setLoading(false);
    }
  }, [archiveId]);

  useEffect(() => {
    void loadManifest();
  }, [loadManifest]);

  const ensureSignedUrl = useCallback(
    async (relPath: string): Promise<string | null> => {
      if (assetUrlsRef.current[relPath]) return assetUrlsRef.current[relPath];
      const res = await signAssets(archiveId, [relPath]);
      const url = res.asset_urls[relPath];
      if (url) {
        setAssetUrls((prev) => {
          const next = { ...prev, ...res.asset_urls };
          assetUrlsRef.current = next;
          return next;
        });
        return url;
      }
      return null;
    },
    [archiveId],
  );

  useEffect(() => {
    if (!manifest || !currentFile) return;
    let cancelled = false;
    setDocLoading(true);
    setError(null);
    (async () => {
      try {
        const url = await ensureSignedUrl(currentFile);
        if (!url) throw new Error(`未找到文件签名地址：${currentFile}`);
        const res = await fetch(url);
        if (!res.ok) throw new Error(`拉取文档失败 (${res.status})`);
        const text = await res.text();
        if (!cancelled) {
          setMarkdown(text);
          if (scrollRef.current) scrollRef.current.scrollTop = 0;
        }
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '读取文档失败');
      } finally {
        if (!cancelled) setDocLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [manifest, currentFile, ensureSignedUrl]);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      setHeadings(extractHeadings(articleRef.current));
    });
    return () => window.cancelAnimationFrame(id);
  }, [markdown]);

  // Batch-sign relative images when manifest had >150 files (asset_urls wasn't fully pre-signed).
  useEffect(() => {
    if (!manifest) return;
    const missing = manifest.archive.files
      .filter((f) => !f.is_md && !assetUrlsRef.current[f.path] && !attemptedSignRef.current.has(f.path))
      .slice(0, 100)
      .map((f) => f.path);
    if (missing.length === 0) return;
    missing.forEach((p) => attemptedSignRef.current.add(p));
    let cancelled = false;
    signAssets(archiveId, missing)
      .then((res) => {
        if (!cancelled && res.asset_urls) {
          setAssetUrls((prev) => {
            const next = { ...prev, ...res.asset_urls };
            assetUrlsRef.current = next;
            return next;
          });
        }
      })
      .catch(() => {
        // leave missing URLs unresolved without looping
      });
    return () => {
      cancelled = true;
    };
  }, [manifest, archiveId]);

  const mdFiles = useMemo<ArchiveFile[]>(
    () => (manifest?.archive.files || []).filter((f) => f.is_md),
    [manifest],
  );
  const fileSet = useMemo(
    () => new Set((manifest?.archive.files || []).map((f) => f.path)),
    [manifest],
  );

  function handleScroll() {
    if (!scrollRef.current || !currentFile) return;
    if (progressTimerRef.current !== null) return;
    progressTimerRef.current = window.setTimeout(() => {
      progressTimerRef.current = null;
      const el = scrollRef.current;
      if (!el) return;
      const maxScroll = el.scrollHeight - el.clientHeight;
      const ratio = maxScroll > 0 ? el.scrollTop / maxScroll : 0;
      void saveProgress(archiveId, currentFile, '', ratio).catch(() => {});
    }, 2000);
  }

  async function togglePin() {
    if (!manifest) return;
    try {
      if (manifest.archive.is_pinned) {
        await unpinArchive(archiveId);
      } else {
        await pinArchive(archiveId);
      }
      await loadManifest();
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换收藏状态失败');
    }
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 text-sm text-slate-500">
        正在加载文档包...
      </div>
    );
  }

  if (!manifest) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50 p-4">
        <p className="text-sm text-rose-600">{error || '无法打开文档包'}</p>
        <button
          type="button"
          onClick={onBack}
          className="rounded-lg bg-indigo-600 px-4 py-2 text-sm text-white"
        >
          返回书架
        </button>
      </div>
    );
  }

  return (
    <div className="safe-area-pad flex h-screen flex-col bg-white">
      <header className="flex h-13 shrink-0 items-center justify-between border-b border-slate-200 px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
            title="返回书架"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => setSidebarOpen((v) => !v)}
            className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
            title="目录"
          >
            <Menu className="h-5 w-5" />
          </button>
          <h1 className="truncate text-sm font-semibold text-slate-900">
            {manifest.archive.title}
          </h1>
          <span className="hidden truncate text-xs text-slate-400 sm:inline">
            / {currentFile}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden text-xs text-slate-500 md:inline">
            {manifest.archive.is_pinned ? '永久保存' : formatRemaining(manifest.archive.remaining_seconds)}
          </span>
          <button
            type="button"
            onClick={() => void togglePin()}
            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium ${
              manifest.archive.is_pinned
                ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                : 'border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            {manifest.archive.is_pinned ? (
              <>
                <PinOff className="h-3.5 w-3.5" /> 取消收藏
              </>
            ) : (
              <>
                <Pin className="h-3.5 w-3.5" /> 转永久
              </>
            )}
          </button>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1">
        {/* File Tree Drawer (mobile/tablet portrait) & Persistent Sidebar (tablet landscape / desktop) */}
        {sidebarOpen && (
          <div
            className="fixed inset-0 z-20 bg-black/30 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}
        <aside
          className={`${
            sidebarOpen ? 'fixed inset-y-0 left-0 z-30 flex' : 'hidden'
          } w-72 shrink-0 flex-col border-r border-slate-200 bg-slate-50 lg:static lg:flex`}
        >
          <div className="flex items-center justify-between border-b border-slate-200 px-3 py-2.5 lg:py-2">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              文档目录 ({mdFiles.length})
            </span>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              className="rounded p-1 text-slate-500 hover:bg-slate-200 lg:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <nav className="flex-1 overflow-y-auto p-2">
            {mdFiles.map((f) => {
              const active = f.path === currentFile;
              return (
                <button
                  key={f.path}
                  type="button"
                  onClick={() => {
                    setCurrentFile(f.path);
                    setSidebarOpen(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                    active
                      ? 'bg-indigo-100 font-medium text-indigo-800'
                      : 'text-slate-700 hover:bg-slate-200/70'
                  }`}
                >
                  <FileText className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{f.path}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Main Reading Pane */}
        <main
          ref={scrollRef}
          onScroll={handleScroll}
          className="min-w-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8 lg:px-12"
        >
          {error && (
            <div className="mx-auto mb-4 max-w-[72ch] rounded-lg bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {error}
            </div>
          )}
          {docLoading ? (
            <div className="mx-auto max-w-[72ch] space-y-3">
              <div className="h-8 w-2/3 animate-pulse rounded bg-slate-200" />
              <div className="h-4 w-full animate-pulse rounded bg-slate-100" />
              <div className="h-4 w-5/6 animate-pulse rounded bg-slate-100" />
            </div>
          ) : (
            <article ref={articleRef} className="md-prose mx-auto max-w-[72ch] pb-24">
              <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                rehypePlugins={[rehypeRaw, rehypeSanitize, rehypeSlug]}
                components={{
                  img: ({ src, alt, ...rest }) => {
                    let resolvedSrc = src || '';
                    if (src && !isExternalHref(src)) {
                      const rel = resolveRelativePath(currentFile, src);
                      if (rel && assetUrls[rel]) {
                        resolvedSrc = assetUrls[rel];
                      }
                    }
                    return <img {...rest} src={resolvedSrc} alt={alt || ''} loading="lazy" />;
                  },
                  a: ({ href, children, ...rest }) => {
                    if (href && !isExternalHref(href)) {
                      const rel = resolveRelativePath(currentFile, href);
                      if (rel && fileSet.has(rel)) {
                        return (
                          <a
                            {...rest}
                            href={`#${rel}`}
                            onClick={(e) => {
                              e.preventDefault();
                              setCurrentFile(rel);
                            }}
                          >
                            {children}
                          </a>
                        );
                      }
                    }
                    return (
                      <a {...rest} href={href} target="_blank" rel="noopener noreferrer">
                        {children}
                      </a>
                    );
                  },
                }}
              >
                {markdown}
              </ReactMarkdown>
            </article>
          )}
        </main>

        {/* Right TOC Outline (tablet landscape wide / desktop) */}
        {headings.length > 0 && (
          <aside className="hidden w-60 shrink-0 overflow-y-auto border-l border-slate-200 bg-slate-50/50 p-4 xl:block">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
              本页大纲
            </div>
            <ul className="space-y-1.5 text-xs">
              {headings.map((h) => (
                <li
                  key={h.id}
                  style={{ paddingLeft: `${Math.max(0, h.level - 1) * 12}px` }}
                >
                  <a
                    href={`#${h.id}`}
                    className="block truncate text-slate-600 hover:text-indigo-600"
                  >
                    {h.text}
                  </a>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>
    </div>
  );
}
