import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Download,
  FileDown,
  FileText,
  HardDrive,
  Link2,
  Menu,
  MoreHorizontal,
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
  type ReadingPosition,
} from '../lib/api';
import {
  clearLocalLastRead,
  getLocalArchiveProgress,
  getProgressPercent,
  mergeArchiveProgress,
  removeLocalArchiveProgress,
  saveLocalArchiveProgress,
} from '../lib/readingProgress';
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
import { SearchModal, type SearchMatch } from './SearchModal';
import {
  cacheArchiveOffline,
  getOfflineArchive,
  removeOfflineArchive,
} from '../lib/offlineCache';
import {
  buildDocumentShareUrl,
  copyTextToClipboard,
  downloadArchiveZip,
  downloadCurrentMarkdown,
} from '../lib/download';

interface ReaderViewProps {
  archiveId: string;
  initialFile?: string | null;
  onFileChange?: (filePath: string) => void;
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
  initialFile,
  onFileChange,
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
  const [loadedFile, setLoadedFile] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [docLoading, setDocLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [fmExpanded, setFmExpanded] = useState(false);
  const [headings, setHeadings] = useState<HeadingItem[]>([]);
  const [activeHeading, setActiveHeading] = useState<string>('');
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [docImages, setDocImages] = useState<LightboxImage[]>([]);
  const [isOffline, setIsOffline] = useState(false);
  const [offlineCaching, setOfflineCaching] = useState(false);
  const [offlineProgress, setOfflineProgress] = useState('');
  const [zipExporting, setZipExporting] = useState(false);
  const [zipProgress, setZipProgress] = useState('');
  const [restoreToast, setRestoreToast] = useState<string | null>(null);
  const offlineTextsRef = useRef<Record<string, string>>({});
  const objectUrlsRef = useRef<string[]>([]);

  const articleRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const settingsBtnRef = useRef<HTMLButtonElement>(null);
  const settingsPopoverRef = useRef<HTMLDivElement>(null);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const initialFileRef = useRef<string | null>(initialFile || null);
  const initialFileConsumedRef = useRef(false);
  const progressTimerRef = useRef<number | null>(null);
  const localProgressTimerRef = useRef<number | null>(null);
  const restoreToastTimerRef = useRef<number | null>(null);
  const restoreRetryTimerRef = useRef<number | null>(null);
  const searchFlashTimerRef = useRef<number | null>(null);
  const searchTargetElRef = useRef<HTMLElement | null>(null);
  const pendingSearchRef = useRef<{ path: string; query: string; matchIndex: number } | null>(null);
  const isRestoringRef = useRef(false);
  const userScrolledRef = useRef(false);
  const restoredFileKeyRef = useRef('');
  const positionsRef = useRef<Record<string, ReadingPosition>>({});
  const currentFileRef = useRef('');
  const archiveTitleRef = useRef('');
  const docLoadedRef = useRef(false);
  const dirtyProgressRef = useRef(false);
  const assetUrlsRef = useRef<Record<string, string>>({});
  const attemptedSignRef = useRef<Set<string>>(new Set());

  const dark = isDarkTheme(settings.theme);

  useEffect(() => {
    assetUrlsRef.current = assetUrls;
  }, [assetUrls]);

  useEffect(() => {
    currentFileRef.current = currentFile;
    if (currentFile && onFileChange) {
      onFileChange(currentFile);
    }
  }, [currentFile, onFileChange]);

  useEffect(() => {
    archiveTitleRef.current = manifest?.archive.title || '';
  }, [manifest]);

  const computeScrollState = useCallback((): { headingId: string; ratio: number } => {
    const el = scrollRef.current;
    let ratio = 0;
    if (el) {
      const maxScroll = el.scrollHeight - el.clientHeight;
      ratio = maxScroll > 0 ? Math.min(1, Math.max(0, el.scrollTop / maxScroll)) : 0;
    }
    let headingId = '';
    if (articleRef.current && el) {
      const containerTop = el.getBoundingClientRect().top + 96;
      const nodes = articleRef.current.querySelectorAll('h1[id], h2[id], h3[id]');
      for (const node of nodes) {
        if (node.getBoundingClientRect().top <= containerTop) {
          headingId = node.id;
        } else {
          break;
        }
      }
    }
    return { headingId, ratio };
  }, []);

  const persistProgressNow = useCallback(
    (filePath: string, headingId: string, ratio: number, keepalive = false) => {
      if (!filePath) return;
      const ts = new Date().toISOString();
      positionsRef.current = {
        ...positionsRef.current,
        [filePath]: { heading_id: headingId, scroll_ratio: ratio },
      };
      saveLocalArchiveProgress(archiveId, archiveTitleRef.current, filePath, headingId, ratio, ts);
      dirtyProgressRef.current = false;
      void saveProgress(archiveId, filePath, headingId, ratio, { keepalive }).catch(() => {});
    },
    [archiveId],
  );

  const flushCurrentProgress = useCallback(
    (keepalive = false) => {
      if (progressTimerRef.current !== null) {
        window.clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      if (localProgressTimerRef.current !== null) {
        window.clearTimeout(localProgressTimerRef.current);
        localProgressTimerRef.current = null;
      }
      const file = currentFileRef.current;
      if (!file || !docLoadedRef.current || !dirtyProgressRef.current) return;
      const { headingId, ratio } = computeScrollState();
      persistProgressNow(file, headingId, ratio, keepalive);
    },
    [computeScrollState, persistProgressNow],
  );

  const switchFile = useCallback(
    (nextPath: string) => {
      if (!nextPath || nextPath === currentFileRef.current) return;
      flushCurrentProgress(true);
      restoredFileKeyRef.current = '';
      userScrolledRef.current = false;
      docLoadedRef.current = false;
      setCurrentFile(nextPath);
      const saved = positionsRef.current[nextPath];
      persistProgressNow(nextPath, saved?.heading_id || '', saved?.scroll_ratio || 0, true);
    },
    [flushCurrentProgress, persistProgressNow],
  );

  useEffect(() => {
    function handleVisibility() {
      if (document.visibilityState === 'hidden') {
        flushCurrentProgress(true);
      }
    }
    function handlePageHide() {
      flushCurrentProgress(true);
    }
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('pagehide', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('pagehide', handlePageHide);
      flushCurrentProgress(true);
      if (restoreToastTimerRef.current !== null) {
        window.clearTimeout(restoreToastTimerRef.current);
      }
      if (restoreRetryTimerRef.current !== null) {
        window.clearTimeout(restoreRetryTimerRef.current);
      }
      if (searchFlashTimerRef.current !== null) {
        window.clearTimeout(searchFlashTimerRef.current);
      }
      objectUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      objectUrlsRef.current = [];
    };
  }, [flushCurrentProgress]);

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

  // Close more menu when clicking/tapping outside.
  useEffect(() => {
    if (!moreOpen) return;
    function handleOutside(e: MouseEvent | TouchEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (moreBtnRef.current?.contains(target)) return;
      if (moreMenuRef.current?.contains(target)) return;
      setMoreOpen(false);
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setMoreOpen(false);
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [moreOpen]);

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
      if (moreOpen) {
        setMoreOpen(false);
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
  }, [onRegisterBackHandler, lightboxIdx, searchOpen, moreOpen, settingsOpen, sidebarOpen]);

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
      archiveTitleRef.current = data.archive.title;
      assetUrlsRef.current = data.asset_urls || {};
      attemptedSignRef.current = new Set(Object.keys(data.asset_urls || {}));
      setAssetUrls(data.asset_urls || {});
      const localProg = getLocalArchiveProgress(archiveId);
      const merged = mergeArchiveProgress(data.progress, localProg);
      positionsRef.current = { ...(merged?.positions || {}) };
      const validMdPaths = new Set(
        data.archive.files.filter((f) => f.is_md).map((f) => f.path),
      );
      const requestedInitial =
        !initialFileConsumedRef.current && initialFileRef.current
          ? initialFileRef.current
          : null;
      initialFileConsumedRef.current = true;
      const candidate =
        requestedInitial && validMdPaths.has(requestedInitial)
          ? requestedInitial
          : merged?.current_file || data.archive.entry_file;
      const initial = validMdPaths.has(candidate) ? candidate : data.archive.entry_file;
      setCurrentFile(initial);
      const initialPos = positionsRef.current[initial];
      if (!merged) {
        persistProgressNow(initial, '', 0, false);
      } else {
        saveLocalArchiveProgress(
          archiveId,
          data.archive.title,
          initial,
          initialPos?.heading_id || '',
          initialPos?.scroll_ratio || 0,
          merged.updated_at,
        );
      }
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
        archiveTitleRef.current = cached.manifest.archive.title;
        const localProg = getLocalArchiveProgress(archiveId);
        const merged = mergeArchiveProgress(cached.manifest.progress, localProg);
        positionsRef.current = { ...(merged?.positions || {}) };
        const validMdPaths = new Set(
          cached.manifest.archive.files.filter((f) => f.is_md).map((f) => f.path),
        );
        const requestedInitial =
          !initialFileConsumedRef.current && initialFileRef.current
            ? initialFileRef.current
            : null;
        initialFileConsumedRef.current = true;
        const candidate =
          requestedInitial && validMdPaths.has(requestedInitial)
            ? requestedInitial
            : merged?.current_file || cached.manifest.archive.entry_file;
        setCurrentFile(validMdPaths.has(candidate) ? candidate : cached.manifest.archive.entry_file);
        setError('当前处于离线模式，正在使用本地缓存阅读');
      } else {
        const msg = err instanceof Error ? err.message : '加载文档包失败';
        if (/404|not found|expired|过期/i.test(msg)) {
          removeLocalArchiveProgress(archiveId);
          clearLocalLastRead(archiveId);
        }
        setError(msg);
      }
    } finally {
      setLoading(false);
    }
  }, [archiveId, persistProgressNow]);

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
            const text = offlineTextsRef.current[currentFile];
            setMarkdown(text);
            setLoadedFile(currentFile);
            setDocCache((prev) => ({ ...prev, [currentFile]: text }));
            setFmExpanded(false);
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
          setLoadedFile(currentFile);
          setDocCache((prev) => ({ ...prev, [currentFile]: text }));
          setFmExpanded(false);
        }
      } catch (err) {
        if (!cancelled) {
          if (offlineTextsRef.current[currentFile]) {
            setMarkdown(offlineTextsRef.current[currentFile]);
            setLoadedFile(currentFile);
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

  const scrollToSearchMatch = useCallback(
    (query: string, matchIndex: number): boolean => {
      const articleEl = articleRef.current;
      const scrollEl = scrollRef.current;
      const q = query.trim().toLowerCase();
      if (!articleEl || !scrollEl || !q) return false;

      if (searchTargetElRef.current) {
        searchTargetElRef.current.classList.remove('cr-search-target');
        searchTargetElRef.current = null;
      }
      if (searchFlashTimerRef.current !== null) {
        window.clearTimeout(searchFlashTimerRef.current);
        searchFlashTimerRef.current = null;
      }

      // First try exact text-node matches so Range gives pixel-accurate scroll coordinates.
      const walker = document.createTreeWalker(articleEl, NodeFilter.SHOW_TEXT);
      const hits: Array<{ node: Text; start: number }> = [];
      let currentNode = walker.nextNode();
      while (currentNode) {
        const textNode = currentNode as Text;
        const parentTag = textNode.parentElement?.tagName;
        if (parentTag !== 'STYLE' && parentTag !== 'SCRIPT') {
          const val = (textNode.nodeValue || '').toLowerCase();
          let pos = 0;
          while (pos <= val.length - q.length) {
            const idx = val.indexOf(q, pos);
            if (idx === -1) break;
            hits.push({ node: textNode, start: idx });
            pos = idx + Math.max(1, q.length);
          }
        }
        currentNode = walker.nextNode();
      }

      let targetEl: HTMLElement | null = null;
      let targetTop: number | null = null;
      const scrollerRect = scrollEl.getBoundingClientRect();

      if (hits.length > 0) {
        const chosen = hits[Math.min(Math.max(0, matchIndex), hits.length - 1)];
        const range = document.createRange();
        range.setStart(chosen.node, chosen.start);
        range.setEnd(chosen.node, chosen.start + q.length);
        const rect = range.getBoundingClientRect();
        targetTop = rect.top;
        targetEl =
          chosen.node.parentElement?.closest('h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, tr') ||
          chosen.node.parentElement;
      } else {
        // Fallback for matches spanning inline syntax tokens (e.g., Shiki <span> or bold/code splits).
        const blocks = Array.from(
          articleEl.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, tr'),
        ).filter((el) => (el.textContent || '').toLowerCase().includes(q));
        if (blocks.length > 0) {
          targetEl = blocks[Math.min(Math.max(0, matchIndex), blocks.length - 1)];
          targetTop = targetEl.getBoundingClientRect().top;
        }
      }

      if (targetTop === null) return false;

      userScrolledRef.current = true;
      const offset = Math.max(0, scrollEl.scrollTop + (targetTop - scrollerRect.top) - scrollerRect.height * 0.25);
      scrollEl.scrollTo({ top: offset, behavior: 'smooth' });

      if (targetEl) {
        // Force reflow when re-highlighting the same block consecutively.
        void targetEl.offsetWidth;
        targetEl.classList.add('cr-search-target');
        searchTargetElRef.current = targetEl;
        searchFlashTimerRef.current = window.setTimeout(() => {
          targetEl?.classList.remove('cr-search-target');
          if (searchTargetElRef.current === targetEl) {
            searchTargetElRef.current = null;
          }
          searchFlashTimerRef.current = null;
        }, 2300);
      }

      dirtyProgressRef.current = true;
      window.setTimeout(() => {
        const { headingId, ratio } = computeScrollState();
        persistProgressNow(currentFileRef.current, headingId, ratio, false);
      }, 450);
      return true;
    },
    [computeScrollState, persistProgressNow],
  );

  const handleSelectSearchMatch = useCallback(
    (match: SearchMatch) => {
      if (match.path === currentFileRef.current) {
        if (match.query && match.matchIndex >= 0) {
          window.requestAnimationFrame(() => {
            scrollToSearchMatch(match.query, match.matchIndex);
          });
        }
        return;
      }
      if (match.query && match.matchIndex >= 0) {
        pendingSearchRef.current = {
          path: match.path,
          query: match.query,
          matchIndex: match.matchIndex,
        };
      } else {
        pendingSearchRef.current = null;
      }
      switchFile(match.path);
    },
    [scrollToSearchMatch, switchFile],
  );

  // Restore saved reading position (scroll ratio or heading anchor) once per file load.
  useEffect(() => {
    if (docLoading || !currentFile || !manifest || loadedFile !== currentFile) return;
    const key = `${archiveId}:${currentFile}`;
    if (restoredFileKeyRef.current === key) return;
    restoredFileKeyRef.current = key;
    docLoadedRef.current = true;
    userScrolledRef.current = false;

    const pendingSearch = pendingSearchRef.current;
    if (pendingSearch && pendingSearch.path === currentFile) {
      pendingSearchRef.current = null;
      const rafId = window.requestAnimationFrame(() => {
        const found = scrollToSearchMatch(pendingSearch.query, pendingSearch.matchIndex);
        if (!found) {
          if (restoreRetryTimerRef.current !== null) {
            window.clearTimeout(restoreRetryTimerRef.current);
          }
          restoreRetryTimerRef.current = window.setTimeout(() => {
            restoreRetryTimerRef.current = null;
            scrollToSearchMatch(pendingSearch.query, pendingSearch.matchIndex);
          }, 300);
        }
      });
      return () => {
        window.cancelAnimationFrame(rafId);
      };
    }

    const saved = positionsRef.current[currentFile];
    const applyRestore = (showToast: boolean) => {
      const el = scrollRef.current;
      if (!el || userScrolledRef.current) return;
      isRestoringRef.current = true;
      const maxScroll = el.scrollHeight - el.clientHeight;
      let restoredPct = 0;
      if (saved && saved.scroll_ratio > 0.01 && maxScroll > 0) {
        el.scrollTop = Math.round(saved.scroll_ratio * maxScroll);
        restoredPct = getProgressPercent(saved.scroll_ratio);
      } else if (saved?.heading_id && articleRef.current) {
        const target = articleRef.current.querySelector(`[id="${CSS.escape(saved.heading_id)}"]`);
        if (target) {
          target.scrollIntoView({ behavior: 'auto' });
          const nextMax = el.scrollHeight - el.clientHeight;
          restoredPct = nextMax > 0 ? getProgressPercent(el.scrollTop / nextMax) : 0;
        } else {
          el.scrollTop = 0;
        }
      } else {
        el.scrollTop = 0;
      }
      if (showToast && restoredPct >= 3) {
        setRestoreToast(`已恢复至上次阅读位置（${restoredPct}%）`);
        if (restoreToastTimerRef.current !== null) {
          window.clearTimeout(restoreToastTimerRef.current);
        }
        restoreToastTimerRef.current = window.setTimeout(() => {
          restoreToastTimerRef.current = null;
          setRestoreToast(null);
        }, 2200);
      }
      window.setTimeout(() => {
        isRestoringRef.current = false;
      }, 280);
    };

    const rafId = window.requestAnimationFrame(() => applyRestore(true));
    if (restoreRetryTimerRef.current !== null) {
      window.clearTimeout(restoreRetryTimerRef.current);
    }
    if (saved && (saved.scroll_ratio > 0.01 || saved.heading_id)) {
      restoreRetryTimerRef.current = window.setTimeout(() => {
        restoreRetryTimerRef.current = null;
        if (!userScrolledRef.current) applyRestore(false);
      }, 300);
    }
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [archiveId, currentFile, docLoading, loadedFile, manifest, parsed.body, scrollToSearchMatch]);

  function handleUserScrollStart() {
    userScrolledRef.current = true;
    isRestoringRef.current = false;
  }

  function handleScroll() {
    const detected = detectActiveHeading();
    if (detected) setActiveHeading(detected);
    if (!scrollRef.current || !currentFile || !docLoadedRef.current || isRestoringRef.current) {
      return;
    }
    dirtyProgressRef.current = true;
    if (localProgressTimerRef.current === null) {
      localProgressTimerRef.current = window.setTimeout(() => {
        localProgressTimerRef.current = null;
        const { headingId, ratio } = computeScrollState();
        positionsRef.current = {
          ...positionsRef.current,
          [currentFileRef.current]: { heading_id: headingId, scroll_ratio: ratio },
        };
        saveLocalArchiveProgress(
          archiveId,
          archiveTitleRef.current,
          currentFileRef.current,
          headingId,
          ratio,
        );
      }, 250);
    }
    if (progressTimerRef.current !== null) return;
    progressTimerRef.current = window.setTimeout(() => {
      progressTimerRef.current = null;
      const { headingId, ratio } = computeScrollState();
      persistProgressNow(currentFileRef.current, headingId, ratio, false);
    }, 1500);
  }

  const showNotice = useCallback((msg: string, ms = 2400) => {
    setRestoreToast(msg);
    if (restoreToastTimerRef.current !== null) {
      window.clearTimeout(restoreToastTimerRef.current);
    }
    restoreToastTimerRef.current = window.setTimeout(() => {
      setRestoreToast(null);
      restoreToastTimerRef.current = null;
    }, ms);
  }, []);

  async function handleCopyDocLink() {
    setMoreOpen(false);
    const link = buildDocumentShareUrl(archiveId, currentFileRef.current);
    const ok = await copyTextToClipboard(link);
    showNotice(ok ? '已复制当前文档链接' : '复制失败，请复制浏览器地址栏');
  }

  async function handleDownloadCurrentMd() {
    setMoreOpen(false);
    if (!currentFileRef.current) return;
    try {
      const outcome = await downloadCurrentMarkdown(currentFileRef.current, markdown);
      if (outcome === 'downloaded') {
        showNotice('已开始下载当前 Markdown');
      } else if (outcome === 'native-hint') {
        showNotice('App 端请用 Web 版或分享导出');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '下载当前文件失败');
    }
  }

  async function handleDownloadArchiveZip() {
    if (!manifest || zipExporting) return;
    setMoreOpen(false);
    setZipExporting(true);
    setZipProgress('准备中...');
    showNotice('正在打包文档包…', 6000);
    try {
      const cached = await getOfflineArchive(archiveId);
      const outcome = await downloadArchiveZip(
        manifest,
        ensureSignedUrl,
        cached,
        (done, total) => setZipProgress(`${done}/${total}`),
      );
      if (outcome === 'downloaded') {
        showNotice('已开始下载整包 .zip');
      } else if (outcome === 'native-hint') {
        showNotice('App 端暂不支持直接存文件，请在 Web 端导出');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '打包下载失败');
    } finally {
      setZipExporting(false);
      setZipProgress('');
    }
  }

  async function handleToggleOffline() {
    if (!manifest || offlineCaching) return;
    setMoreOpen(false);
    if (isOffline) {
      await removeOfflineArchive(archiveId);
      offlineTextsRef.current = {};
      setIsOffline(false);
      showNotice('已清除离线缓存');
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
      showNotice('整包已缓存，支持离线阅读');
    } catch (err) {
      setError(err instanceof Error ? err.message : '离线缓存失败');
    } finally {
      setOfflineCaching(false);
      setOfflineProgress('');
    }
  }

  async function togglePin() {
    if (!manifest) return;
    setMoreOpen(false);
    try {
      flushCurrentProgress(true);
      if (manifest.archive.is_pinned) {
        await unpinArchive(archiveId);
        showNotice('已移回临时暂存');
      } else {
        await pinArchive(archiveId);
        showNotice('已转为永久收藏');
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
            onClick={() => {
              flushCurrentProgress(true);
              onBack();
            }}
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
              setMoreOpen(false);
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
            onClick={() => {
              setMoreOpen(false);
              setSettingsOpen((v) => !v);
            }}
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

          <button
            ref={moreBtnRef}
            type="button"
            aria-expanded={moreOpen}
            aria-label="更多操作"
            onClick={() => {
              setSettingsOpen(false);
              setMoreOpen((v) => !v);
            }}
            className={`relative inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs hover:bg-slate-500/10 ${
              moreOpen ? 'cr-badge-pin border-transparent' : 'border-slate-400/30'
            }`}
            title="更多操作（离线、收藏、链接、下载）"
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
            {(isOffline || manifest.archive.is_pinned) && (
              <span
                className="cr-tab-indicator absolute top-1 right-1 h-1.5 w-1.5 rounded-full"
                aria-hidden="true"
              />
            )}
            <span className="hidden sm:inline">
              {offlineCaching ? `缓存 ${offlineProgress}` : zipExporting ? `打包 ${zipProgress}` : '更多'}
            </span>
          </button>

          {moreOpen && (
            <div
              ref={moreMenuRef}
              role="menu"
              onClick={(e) => e.stopPropagation()}
              className="cr-card cr-border pointer-events-auto absolute right-0 top-10 z-50 w-56 rounded-2xl border p-1.5 text-xs shadow-xl"
            >
              <div className="cr-muted flex items-center justify-between px-3 py-1.5 text-[11px]">
                <span>{manifest.archive.is_pinned ? '永久保存' : formatRemaining(manifest.archive.remaining_seconds)}</span>
                {isOffline && <span className="cr-badge-temp rounded-full px-1.5 py-0.5 text-[10px]">已离线</span>}
              </div>
              <div className="cr-border my-1 border-t" />

              <button
                type="button"
                role="menuitem"
                disabled={offlineCaching}
                onClick={() => void handleToggleOffline()}
                className="cr-hover-soft flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition disabled:opacity-50"
              >
                <HardDrive className="h-3.5 w-3.5 shrink-0 opacity-80" />
                <span className="flex-1">
                  {offlineCaching
                    ? `离线缓存中 (${offlineProgress})`
                    : isOffline
                      ? '清除离线缓存'
                      : '离线缓存整包'}
                </span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => void togglePin()}
                className="cr-hover-soft flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition"
              >
                {manifest.archive.is_pinned ? (
                  <>
                    <PinOff className="h-3.5 w-3.5 shrink-0 opacity-80" />
                    <span className="flex-1">取消永久收藏</span>
                  </>
                ) : (
                  <>
                    <Pin className="h-3.5 w-3.5 shrink-0 opacity-80" />
                    <span className="flex-1">转为永久收藏</span>
                  </>
                )}
              </button>

              <div className="cr-border my-1 border-t" />

              <button
                type="button"
                role="menuitem"
                onClick={() => void handleCopyDocLink()}
                className="cr-hover-soft flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition"
              >
                <Link2 className="h-3.5 w-3.5 shrink-0 opacity-80" />
                <span className="flex-1">复制当前文档链接</span>
              </button>

              <button
                type="button"
                role="menuitem"
                disabled={!currentFile || docLoading}
                onClick={() => void handleDownloadCurrentMd()}
                className="cr-hover-soft flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition disabled:opacity-50"
              >
                <FileDown className="h-3.5 w-3.5 shrink-0 opacity-80" />
                <span className="flex-1">下载当前文件 (.md)</span>
              </button>

              <button
                type="button"
                role="menuitem"
                disabled={zipExporting}
                onClick={() => void handleDownloadArchiveZip()}
                className="cr-hover-soft flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5 shrink-0 opacity-80" />
                <span className="flex-1">
                  {zipExporting ? `打包下载中 (${zipProgress})` : '打包下载整包 (.zip)'}
                </span>
              </button>
            </div>
          )}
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
                    switchFile(f.path);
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
          onWheel={handleUserScrollStart}
          onTouchStart={handleUserScrollStart}
          onMouseDown={handleUserScrollStart}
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
                              switchFile(rel);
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

      {restoreToast && (
        <div
          className="cr-card cr-border pointer-events-none fixed bottom-6 left-1/2 z-40 max-w-[90vw] -translate-x-1/2 truncate rounded-full border px-4 py-1.5 text-xs font-medium whitespace-nowrap shadow-lg"
        >
          {restoreToast}
        </div>
      )}

      <SearchModal
        open={searchOpen}
        files={mdFiles.map((f) => f.path)}
        currentFile={currentFile}
        loadedDocs={docCache}
        onSelectMatch={handleSelectSearchMatch}
        onClose={() => setSearchOpen(false)}
      />
    </div>
  );
}
