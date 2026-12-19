import { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Search, X } from 'lucide-react';
import MiniSearch from 'minisearch';

interface SearchDoc {
  id: string;
  title: string;
  content: string;
}

interface SearchModalProps {
  open: boolean;
  files: string[];
  loadedDocs: Record<string, string>;
  onSelectFile: (path: string) => void;
  onClose: () => void;
}

export function SearchModal({ open, files, loadedDocs, onSelectFile, onClose }: SearchModalProps) {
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

  const index = useMemo(() => {
    const ms = new MiniSearch<SearchDoc>({
      fields: ['title', 'content'],
      storeFields: ['title', 'content'],
      searchOptions: { prefix: true, fuzzy: 0.2, boost: { title: 2 } },
    });
    const docs: SearchDoc[] = files.map((path) => ({
      id: path,
      title: path,
      content: loadedDocs[path] || '',
    }));
    ms.addAll(docs);
    return ms;
  }, [files, loadedDocs]);

  const results = useMemo(() => {
    const q = query.trim();
    if (!q) return files.slice(0, 12).map((id) => ({ id, snippet: '' }));
    return index.search(q).slice(0, 20).map((r) => {
      const content = String(r.content || '');
      const lower = content.toLowerCase();
      const idx = lower.indexOf(q.toLowerCase());
      const snippet =
        idx >= 0
          ? content.slice(Math.max(0, idx - 30), idx + 80).replace(/\s+/g, ' ')
          : content.slice(0, 90).replace(/\s+/g, ' ');
      return { id: String(r.id), snippet };
    });
  }, [query, files, index]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-20"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-3">
          <Search className="h-4 w-4 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索文件名或已加载文档内容..."
            className="flex-1 text-sm outline-none"
          />
          <button type="button" onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100">
            <X className="h-4 w-4" />
          </button>
        </div>

        <ul className="max-h-80 overflow-y-auto p-2">
          {results.length === 0 ? (
            <li className="p-6 text-center text-xs text-slate-500">未找到匹配内容</li>
          ) : (
            results.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  onClick={() => {
                    onSelectFile(r.id);
                    onClose();
                  }}
                  className="flex w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left hover:bg-indigo-50"
                >
                  <FileText className="mt-0.5 h-4 w-4 shrink-0 text-indigo-500" />
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-slate-800">{r.id}</div>
                    {r.snippet && (
                      <div className="line-clamp-1 text-xs text-slate-500">{r.snippet}</div>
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
