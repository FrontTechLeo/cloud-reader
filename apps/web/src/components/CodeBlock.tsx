import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy } from 'lucide-react';
import { highlightCode } from '../lib/shikiHighlighter';

interface CodeBlockProps {
  code: string;
  language: string;
  dark: boolean;
}

const COLLAPSE_THRESHOLD = 28;

export function CodeBlock({ code, language, dark }: CodeBlockProps) {
  const [html, setHtml] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const lineCount = code.split('\n').length;
  const [collapsed, setCollapsed] = useState(lineCount > COLLAPSE_THRESHOLD);

  useEffect(() => {
    let cancelled = false;
    highlightCode(code, language, dark)
      .then((res) => {
        if (!cancelled) setHtml(res);
      })
      .catch(() => {
        if (!cancelled) setHtml(null);
      });
    return () => {
      cancelled = true;
    };
  }, [code, language, dark]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard denial
    }
  }

  return (
    <div className="cr-border my-4 overflow-hidden rounded-xl border text-sm">
      <div className="cr-sidebar cr-border flex items-center justify-between border-b px-3 py-1.5 text-xs">
        <span className="cr-muted font-mono uppercase">
          {language || 'text'} · {lineCount} 行
        </span>
        <div className="flex items-center gap-1.5">
          {lineCount > COLLAPSE_THRESHOLD && (
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-slate-500/10"
            >
              {collapsed ? (
                <>
                  <ChevronDown className="h-3.5 w-3.5" /> 展开
                </>
              ) : (
                <>
                  <ChevronUp className="h-3.5 w-3.5" /> 折叠
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleCopy()}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-slate-500/10"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-500" /> 已复制
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5" /> 复制
              </>
            )}
          </button>
        </div>
      </div>

      <div className={`overflow-x-auto ${collapsed ? 'max-h-60 overflow-y-hidden' : ''}`}>
        {html ? (
          <div
            className="shiki-container [&_pre]:m-0 [&_pre]:rounded-none [&_pre]:p-4"
            dangerouslySetInnerHTML={{ __html: html }}
          />
        ) : (
          <pre
            className="m-0 overflow-x-auto p-4 font-mono text-xs"
            style={{ backgroundColor: dark ? '#0d1117' : '#f8fafc', color: dark ? '#e6edf3' : '#1f2937' }}
          >
            <code>{code}</code>
          </pre>
        )}
      </div>
    </div>
  );
}
