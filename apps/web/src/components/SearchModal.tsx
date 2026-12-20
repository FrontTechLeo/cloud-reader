import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Search, X } from 'lucide-react';

export interface SearchMatch {
  path: string;
  query: string;
  /** 0-based occurrence index inside rendered text; -1 for file-only match. */
  matchIndex: number;
  heading?: string;
  snippet?: string;
}

interface SearchModalProps {
  open: boolean;
  files: string[];
  currentFile?: string;
  loadedDocs: Record<string, string>;
  onSelectMatch: (match: SearchMatch) => void;
  onClose: () => void;
}

const MAX_MATCHES_PER_FILE = 8;
const MAX_TOTAL_RESULTS = 30;

function stripMarkdownLine(line: string): string {
  return line
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s?/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_~`]+/g, '')
    .trim();
}

function collectFileMatches(path: string, content: string, query: string): SearchMatch[] {
  const qLower = query.toLowerCase();
  const lines = content.split(/\r?\n/);
  const out: SearchMatch[] = [];
  let inFrontmatter = false;
  let heading = '';
  let occurrence = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    if (i === 0 && rawLine.trim() === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (rawLine.trim() === '---') {
        inFrontmatter = false;
      }
      continue;
    }

    const headingMatch = /^#{1,6}\s+(.+)$/.exec(rawLine.trim());
    if (headingMatch) {
      heading = stripMarkdownLine(headingMatch[1]);
    }

    const clean = stripMarkdownLine(rawLine);
    if (!clean) continue;
    const cleanLower = clean.toLowerCase();
    let pos = 0;
    while (pos <= cleanLower.length - qLower.length) {
      const idx = cleanLower.indexOf(qLower, pos);
      if (idx === -1) break;
      if (out.length < MAX_MATCHES_PER_FILE) {
        const start = Math.max(0, idx - 24);
        const end = Math.min(clean.length, idx + query.length + 56);
        const prefix = start > 0 ? '…' : '';
        const suffix = end < clean.length ? '…' : '';
        out.push({
          path,
          query,
          matchIndex: occurrence,
          heading: heading && heading !== clean ? heading : undefined,
          snippet: `${prefix}${clean.slice(start, end)}${suffix}`,
        });
      }
      occurrence += 1;
      pos = idx + Math.max(1, qLower.length);
    }
  }
  return out;
}

function renderHighlightedSnippet(text: string, query: string) {
  const q = query.trim();
  if (!q) return text;
  const lower = text.toLowerCase();
  const qLower = q.toLowerCase();
  const parts: Array<{ text: string; hit: boolean }> = [];
  let cursor = 0;
  while (cursor < text.length) {
    const idx = lower.indexOf(qLower, cursor);
    if (idx === -1) {
      parts.push({ text: text.slice(cursor), hit: false });
      break;
    }
    if (idx > cursor) {
      parts.push({ text: text.slice(cursor, idx), hit: false });
    }
    parts.push({ text: text.slice(idx, idx + q.length), hit: true });
    cursor = idx + q.length;
  }
  return parts.map((p, i) =>
    p.hit ? (
      <mark key={i} className="cr-search-mark">
        {p.text}
      </mark>
    ) : (
      <span key={i}>{p.text}</span>
    ),
  );
}

export function SearchModal({
  open,
  files,
  currentFile,
  loadedDocs,
  onSelectMatch,
  onClose,
}: SearchModalProps) {
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const orderedFiles = useMemo(() => {
    if (!currentFile) return files;
    return [currentFile, ...files.filter((f) => f !== currentFile)];
  }, [files, currentFile]);

  const results = useMemo<SearchMatch[]>(() => {
    const q = query.trim();
    if (!q) {
      return orderedFiles.slice(0, 12).map((path) => ({
        path,
        query: '',
        matchIndex: -1,
      }));
    }

    const qLower = q.toLowerCase();
    const out: SearchMatch[] = [];

    for (const path of orderedFiles) {
      if (out.length >= MAX_TOTAL_RESULTS) break;
      const content = loadedDocs[path] || '';
      const contentMatches = content ? collectFileMatches(path, content, q) : [];
      if (contentMatches.length > 0) {
        out.push(...contentMatches.slice(0, MAX_TOTAL_RESULTS - out.length));
      } else if (path.toLowerCase().includes(qLower)) {
        out.push({
          path,
          query: q,
          matchIndex: -1,
        });
      }
    }
    return out;
  }, [query, orderedFiles, loadedDocs]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-20"
      onClick={onClose}
    >
      <div
        className="cr-card cr-border w-full max-w-xl overflow-hidden rounded-2xl border shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="cr-border flex items-center gap-2 border-b px-4 py-3">
          <Search className="cr-muted h-4 w-4 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索文件名或已加载文档内容..."
            className="flex-1 bg-transparent text-sm outline-none"
          />
          <button type="button" onClick={onClose} className="cr-muted rounded p-1 hover:bg-slate-500/10">
            <X className="h-4 w-4" />
          </button>
        </div>

        <ul className="max-h-80 overflow-y-auto p-2">
          {results.length === 0 ? (
            <li className="cr-muted p-6 text-center text-xs">未找到匹配内容</li>
          ) : (
            results.map((r, idx) => (
              <li key={`${r.path}::${r.matchIndex}::${idx}`}>
                <button
                  type="button"
                  onClick={() => {
                    onSelectMatch(r);
                    onClose();
                  }}
                  className="flex w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left hover:bg-slate-500/10"
                >
                  <FileText className="mt-0.5 h-4 w-4 shrink-0" style={{ color: 'var(--cr-primary)' }} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium">
                        {r.heading || r.path}
                      </span>
                      {r.path === currentFile && (
                        <span className="cr-badge-temp shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-semibold">
                          当前
                        </span>
                      )}
                    </div>
                    {r.heading && (
                      <div className="cr-muted truncate text-[11px]">{r.path}</div>
                    )}
                    {r.snippet && (
                      <div className="cr-muted mt-0.5 line-clamp-2 text-xs leading-relaxed">
                        {renderHighlightedSnippet(r.snippet, r.query)}
                      </div>
                    )}
                  </div>
                </button>
              </li>
            ))
          )}
        </ul>
      </div>
    </div>
  );
}
