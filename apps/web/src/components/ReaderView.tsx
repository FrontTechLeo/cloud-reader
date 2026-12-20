import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Download,
  FileText,
  HardDrive,
  Menu,
  Pin,
  PinOff,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkFrontmatter from 'remark-frontmatter';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import rehypeKatex from 'rehype-katex';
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
import {
  FONT_STACKS,
  isDarkTheme,
  type ReaderSettings,
} from '../lib/theme';
import {
  parseFrontmatter,
  readerSanitizeSchema,
  remarkCallout,
  remarkObsidianLinks,
} from '../lib/markdownPlugins';
import { CodeBlock } from './CodeBlock';
import { MermaidBlock } from './MermaidBlock';
import { ImageLightbox, type LightboxImage } from './ImageLightbox';
import { TypographyPopover } from './TypographyPopover';
import { SearchModal } from './SearchModal';
import {
  cacheArchiveOffline,
  getOfflineArchive,
  removeOfflineArchive,
} from '../lib/offlineCache';

interface ReaderViewProps {
  archiveId: string;
  settings: ReaderSettings;
  onChangeSettings: (next: ReaderSettings) => void;
  onBack: () => void;
  onRegisterBackHandler?: (handler: (() => boolean) | null) => void;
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

function extractText(node: unknown): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    return extractText((node as { props?: { children?: unknown } }).props?.children);
  }
  return '';
}

export function ReaderView({
  archiveId,
  settings,
  onChangeSettings,
  onBack,
  onRegisterBackHandler,
}: ReaderViewProps) {
  const [manifest, setManifest] = useState<ManifestResponse | null>(null);
  const [assetUrls, setAssetUrls] = useState<Record<string, string>>({});
  const [docCache, setDocCache] = useState<Record<string, string>>({});
  const [currentFile, setCurrentFile] = useState<string>('');
  const [markdown, setMarkdown] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [docLoading, setDocLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [fmExpanded, setFmExpanded] = useState(false);
  const [headings, setHeadings] = useState<HeadingItem[]>([]);
  const [activeHeading, setActiveHeading] = useState<string>('');
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [docImages, setDocImages] = useState<LightboxImage[]>([]);
  const [isOffline, setIsOffline] = useState(false);
  const [offlineCaching, setOfflineCaching] = useState(false);
  const [offlineProgress, setOfflineProgress] = useState('');
  const offlineTextsRef = useRef<Record<string, string>>({});
  const objectUrlsRef = useRef<string[]>([]);

  const articleRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const settingsBtnRef = useRef<HTMLButtonElement>(null);
  const settingsPopoverRef = useRef<HTMLDivElement>(null);
  const progressTimerRef = useRef<number | null>(null);
  const assetUrlsRef = useRef<Record<string, string>>({});
  const attemptedSignRef = useRef<Set<string>>(new Set());

  const dark = isDarkTheme(settings.theme);

  useEffect(() => {
    assetUrlsRef.current = assetUrls;
  }, [assetUrls]);

  useEffect(() => {
    return () => {
      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
      }
      objectUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      objectUrlsRef.current = [];
    };
  }, []);

  // Global Cmd/Ctrl + K shortcut for in-archive search.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSettingsOpen(false);
        setSearchOpen((v) => !v);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Close typography popover when clicking/tapping anywhere outside the button and popover.
  useEffect(() => {
    if (!settingsOpen) return;
    function handleOutside(e: MouseEvent | TouchEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (settingsBtnRef.current?.contains(target)) return;
      if (settingsPopoverRef.current?.contains(target)) return;
      setSettingsOpen(false);
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setSettingsOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [settingsOpen]);

  // Let Android hardware / edge-swipe back dismiss in-reader overlays before leaving the reader.
  useEffect(() => {
    if (!onRegisterBackHandler) return;
    onRegisterBackHandler(() => {
      if (lightboxIdx !== null) {
        setLightboxIdx(null);
        return true;
      }
      if (searchOpen) {
        setSearchOpen(false);
        return true;
      }
      if (settingsOpen) {
        setSettingsOpen(false);
        return true;
      }
      if (sidebarOpen) {
        setSidebarOpen(false);
        return true;
      }
      return false;
    });
    return () => onRegisterBackHandler(null);
  }, [onRegisterBackHandler, lightboxIdx, searchOpen, settingsOpen, sidebarOpen]);

  const loadManifest = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const cached = await getOfflineArchive(archiveId);
      setIsOffline(Boolean(cached));
      if (cached) {
        offlineTextsRef.current = cached.texts;
      }
      const data = await getManifest(archiveId);
      setManifest(data);
      assetUrlsRef.current = data.asset_urls || {};
      attemptedSignRef.current = new Set(Object.keys(data.asset_urls || {}));
      setAssetUrls(data.asset_urls || {});
      const initial = data.progress?.current_file || data.archive.entry_file;
      setCurrentFile(initial);
    } catch (err) {
      const cached = await getOfflineArchive(archiveId);
      if (cached) {
        setIsOffline(true);
        offlineTextsRef.current = cached.texts;
        setDocCache(cached.texts);
        const blobUrls: Record<string, string> = {};
        for (const [k, b] of Object.entries(cached.blobs)) {
          const u = URL.createObjectURL(b);
          objectUrlsRef.current.push(u);
          blobUrls[k] = u;
        }
        assetUrlsRef.current = blobUrls;
        setAssetUrls(blobUrls);
        setManifest(cached.manifest);
        setCurrentFile(cached.manifest.progress?.current_file || cached.manifest.archive.entry_file);
        setError('当前处于离线模式，正在使用本地缓存阅读');
      } else {
        setError(err instanceof Error ? err.message : '加载文档包失败');
      }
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
        if (offlineTextsRef.current[currentFile] && !navigator.onLine) {
          if (!cancelled) {
            setMarkdown(offlineTextsRef.current[currentFile]);
            setFmExpanded(false);
            if (scrollRef.current) scrollRef.current.scrollTop = 0;
          }
          return;
        }
        const url = await ensureSignedUrl(currentFile);
        if (!url) throw new Error(`未找到文件签名地址：${currentFile}`);
        const res = await fetch(url);
        if (!res.ok) throw new Error(`拉取文档失败 (${res.status})`);
        const text = await res.text();
        if (!cancelled) {
          setMarkdown(text);
          setDocCache((prev) => ({ ...prev, [currentFile]: text }));
          setFmExpanded(false);
          if (scrollRef.current) scrollRef.current.scrollTop = 0;
        }
      } catch (err) {
        if (!cancelled) {
          if (offlineTextsRef.current[currentFile]) {
            setMarkdown(offlineTextsRef.current[currentFile]);
            setError('网络不可用，已切换至离线缓存内容');
          } else {
            setError(err instanceof Error ? err.message : '读取文档失败');
          }
        }
      } finally {
        if (!cancelled) setDocLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [manifest, currentFile, ensureSignedUrl]);

  const parsed = useMemo(() => parseFrontmatter(markdown), [markdown]);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => {
      const hs = extractHeadings(articleRef.current);
      setHeadings(hs);
      setActiveHeading(hs[0]?.id || '');
      const imgs = articleRef.current
        ? Array.from(articleRef.current.querySelectorAll('img')).map((img) => ({
            src: img.currentSrc || img.src,
            alt: img.alt || '',
          }))
        : [];
      setDocImages(imgs);
    });
    return () => window.cancelAnimationFrame(id);
  }, [parsed.body, assetUrls]);

  // Batch-sign relative images when manifest had >150 files.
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

  function detectActiveHeading(): string {
    if (!articleRef.current || !scrollRef.current) return '';
    const containerTop = scrollRef.current.getBoundingClientRect().top + 96;
    const nodes = articleRef.current.querySelectorAll('h1[id], h2[id], h3[id]');
    let current = '';
    for (const el of nodes) {
      if (el.getBoundingClientRect().top <= containerTop) {
        current = el.id;
      } else {
        break;
      }
    }
    return current;
  }

  function handleScroll() {
    const detected = detectActiveHeading();
    if (detected) setActiveHeading(detected);
    if (!scrollRef.current || !currentFile) return;
    if (progressTimerRef.current !== null) return;
    progressTimerRef.current = window.setTimeout(() => {
      progressTimerRef.current = null;
      const el = scrollRef.current;
      if (!el) return;
      const maxScroll = el.scrollHeight - el.clientHeight;
      const ratio = maxScroll > 0 ? el.scrollTop / maxScroll : 0;
      const headingId = detectActiveHeading();
      void saveProgress(archiveId, currentFile, headingId, ratio).catch(() => {});
    }, 2000);
  }

  async function handleToggleOffline() {
    if (!manifest || offlineCaching) return;
    if (isOffline) {
      await removeOfflineArchive(archiveId);
      offlineTextsRef.current = {};
      setIsOffline(false);
      return;
    }
    setOfflineCaching(true);
    setOfflineProgress('准备中...');
    try {
      const record = await cacheArchiveOffline(manifest, ensureSignedUrl, (done, total) => {
        setOfflineProgress(`${done}/${total}`);
      });
      offlineTextsRef.current = record.texts;
      setDocCache((prev) => ({ ...prev, ...record.texts }));
      setIsOffline(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : '离线缓存失败');
    } finally {
      setOfflineCaching(false);
      setOfflineProgress('');
    }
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
      <div className="cr-reader-surface cr-muted flex min-h-screen items-center justify-center text-sm">
        正在加载文档包...
      </div>
    );
  }

  if (!manifest) {
    return (
      <div className="cr-reader-surface flex min-h-screen flex-col items-center justify-center gap-4 p-4">
        <p className="text-sm text-rose-500">{error || '无法打开文档包'}</p>
        <button
          type="button"
          onClick={onBack}
          className="cr-btn-primary rounded-full px-5 py-2 text-sm font-semibold"
        >
          返回书架
        </button>
      </div>
    );
  }

  return (
    <div className="cr-reader-surface safe-area-pad flex h-screen flex-col">
      <header className="cr-header relative z-30 flex h-13 shrink-0 items-center justify-between border-b px-3 backdrop-blur-md sm:px-4">
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg p-1.5 opacity-80 hover:bg-slate-500/10 hover:opacity-100"
            title="返回书架"
          >
            <ArrowLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              setSidebarOpen((v) => !v);
            }}
            className="rounded-lg p-1.5 opacity-80 hover:bg-slate-500/10 lg:hidden"
            title="目录"
          >
            <Menu className="h-5 w-5" />
          </button>
          <h1 className="truncate text-sm font-semibold">{manifest.archive.title}</h1>
          <span className="hidden truncate text-xs opacity-50 sm:inline">/ {currentFile}</span>
        </div>

        <div className="relative flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              setSearchOpen(true);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-400/30 px-2 py-1.5 text-xs hover:bg-slate-500/10"
            title="包内搜索 (Ctrl/Cmd + K)"
          >
            <Search className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">搜索</span>
          </button>

          <button
            ref={settingsBtnRef}
            type="button"
            aria-expanded={settingsOpen}
            aria-label="主题与排版"
            onClick={() => setSettingsOpen((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs hover:bg-slate-500/10 ${
              settingsOpen ? 'cr-badge-pin border-transparent' : 'border-slate-400/30'
            }`}
            title="主题与排版"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">排版</span>
          </button>

          {settingsOpen && (
            <div
              ref={settingsPopoverRef}
              className="pointer-events-auto absolute right-0 top-10 z-50"
              onClick={(e) => e.stopPropagation()}
            >
              <TypographyPopover settings={settings} onChange={onChangeSettings} />
            </div>
          )}

          <span className="cr-muted hidden text-xs md:inline">
            {manifest.archive.is_pinned ? '永久保存' : formatRemaining(manifest.archive.remaining_seconds)}
          </span>
          <button
            type="button"
            onClick={() => void handleToggleOffline()}
            disabled={offlineCaching}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-semibold ${
              isOffline ? 'cr-badge-temp' : 'cr-border border hover:bg-slate-500/10'
            } disabled:opacity-50`}
            title={isOffline ? '点击清除离线缓存' : '一键缓存整包用于离线阅读'}
          >
            {isOffline ? <HardDrive className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
            <span className="hidden sm:inline">
              {offlineCaching ? offlineProgress : isOffline ? '已离线' : '离线'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void togglePin()}
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-semibold ${
              manifest.archive.is_pinned
                ? 'cr-badge-pin'
                : 'cr-border border hover:bg-slate-500/10'
            }`}
          >
            {manifest.archive.is_pinned ? (
              <>
                <PinOff className="h-3.5 w-3.5" /> <span className="hidden sm:inline">取消收藏</span>
              </>
            ) : (
              <>
                <Pin className="h-3.5 w-3.5" /> <span className="hidden sm:inline">转永久</span>
              </>
            )}
          </button>
        </div>
      </header>

      <div className="relative flex min-h-0 flex-1">
        {sidebarOpen && (
          <div
            className="fixed inset-0 z-40 bg-black/40 lg:hidden"
            onClick={() => setSidebarOpen(false)}
          />
        )}
        <aside
          className={`${
            sidebarOpen ? 'fixed inset-y-0 left-0 z-50 flex' : 'hidden'
          } cr-sidebar w-72 shrink-0 flex-col border-r lg:static lg:flex`}
        >
          <div className="cr-border flex items-center justify-between border-b px-3 py-2.5 lg:py-2">
            <span className="text-xs font-semibold uppercase tracking-wide opacity-60">
              文档目录 ({mdFiles.length})
            </span>
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              className="rounded p-1 opacity-70 hover:bg-slate-500/10 lg:hidden"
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
                  className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition ${
                    active
                      ? 'cr-active-nav font-semibold'
                      : 'opacity-80 hover:bg-slate-500/10 hover:opacity-100'
                  }`}
                >
                  <FileText className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{f.path}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <main
          ref={scrollRef}
          onScroll={handleScroll}
          onClick={() => settingsOpen && setSettingsOpen(false)}
          className="min-w-0 flex-1 overflow-y-auto px-4 py-6 sm:px-8 lg:px-12"
        >
          {error && (
            <div className="mx-auto mb-4 rounded-lg bg-rose-500/10 px-4 py-3 text-sm text-rose-600" style={{ maxWidth: settings.width }}>
              {error}
            </div>
          )}

          {docLoading ? (
            <div className="mx-auto space-y-3" style={{ maxWidth: settings.width }}>
              <div className="h-8 w-2/3 animate-pulse rounded bg-slate-400/20" />
              <div className="h-4 w-full animate-pulse rounded bg-slate-400/15" />
              <div className="h-4 w-5/6 animate-pulse rounded bg-slate-400/15" />
            </div>
          ) : (
            <article
              ref={articleRef}
              className="md-prose mx-auto pb-24"
              style={{
                maxWidth: settings.width,
                fontSize: `${settings.fontSize}px`,
                lineHeight: settings.lineHeight,
                fontFamily: FONT_STACKS[settings.fontFamily],
              }}
            >
              {parsed.data && (
                <div className="cr-border mb-6 rounded-xl border bg-slate-500/5 text-xs">
                  <button
                    type="button"
                    onClick={() => setFmExpanded((v) => !v)}
                    className="flex w-full items-center gap-1.5 px-3 py-2 font-medium opacity-75 hover:opacity-100"
                  >
                    {fmExpanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    文档元信息（Frontmatter）
                  </button>
                  {fmExpanded && (
                    <dl className="cr-border grid grid-cols-1 gap-2 border-t px-3 py-2.5 sm:grid-cols-2">
                      {Object.entries(parsed.data).map(([k, v]) => (
                        <div key={k}>
                          <dt className="font-semibold opacity-60">{k}</dt>
                          <dd className="break-all opacity-90">
                            {Array.isArray(v) ? v.join(', ') : String(v)}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>
              )}

              <ReactMarkdown
                remarkPlugins={[remarkFrontmatter, remarkGfm, remarkMath, remarkCallout, remarkObsidianLinks]}
                rehypePlugins={[rehypeRaw, [rehypeSanitize, readerSanitizeSchema], rehypeKatex, rehypeSlug]}
                components={{
                  pre: ({ children }) => <>{children}</>,
                  code: ({ className, children, ...rest }) => {
                    const match = /language-([^\s]+)/.exec(className || '');
                    const raw = extractText(children).replace(/\n$/, '');
                    const isBlock = Boolean(match) || raw.includes('\n');
                    if (isBlock) {
                      const lang = (match?.[1] || '').toLowerCase();
                      if (lang === 'mermaid') {
                        return <MermaidBlock chart={raw} dark={dark} />;
                      }
                      return <CodeBlock code={raw} language={lang} dark={dark} />;
                    }
                    return (
                      <code {...rest} className={className}>
                        {children}
                      </code>
                    );
                  },
                  img: ({ src, alt, ...rest }) => {
                    let resolvedSrc = src || '';
                    if (src && !isExternalHref(src)) {
                      const rel = resolveRelativePath(currentFile, src);
                      if (rel && assetUrls[rel]) {
                        resolvedSrc = assetUrls[rel];
                      }
                    }
                    return (
                      <img
                        {...rest}
                        src={resolvedSrc}
                        alt={alt || ''}
                        loading="lazy"
                        onClick={() => {
                          const idx = docImages.findIndex((i) => i.src === resolvedSrc);
                          setLightboxIdx(idx >= 0 ? idx : 0);
                        }}
                      />
                    );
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
                {parsed.body}
              </ReactMarkdown>
            </article>
          )}
        </main>

        {headings.length > 0 && (
          <aside className="cr-sidebar hidden w-60 shrink-0 overflow-y-auto border-l p-4 xl:block">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide opacity-60">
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
                    onClick={(e) => {
                      e.preventDefault();
                      document.getElementById(h.id)?.scrollIntoView({ behavior: 'smooth' });
                      setActiveHeading(h.id);
                    }}
                    className={`block truncate transition ${
                      activeHeading === h.id
                        ? 'font-semibold'
                        : 'cr-muted hover:opacity-100'
                    }`}
                    style={activeHeading === h.id ? { color: 'var(--cr-primary)' } : undefined}
                  >
                    {h.text}
                  </a>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </div>

      {lightboxIdx !== null && docImages.length > 0 && (
        <ImageLightbox
          images={docImages}
          index={lightboxIdx}
          onChangeIndex={setLightboxIdx}
          onClose={() => setLightboxIdx(null)}
        />
      )}

      <SearchModal
        open={searchOpen}
        files={mdFiles.map((f) => f.path)}
        loadedDocs={docCache}
        onSelectFile={(path) => setCurrentFile(path)}
        onClose={() => setSearchOpen(false)}
      />
    </div>
  );
}
