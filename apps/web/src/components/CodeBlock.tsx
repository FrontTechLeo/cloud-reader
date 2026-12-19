import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, Copy } from 'lucide-react';
import { codeToHtml } from 'shiki';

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
    codeToHtml(code, {
      lang: language || 'text',
      theme: dark ? 'github-dark' : 'github-light',
    })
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
    <div className="my-4 overflow-hidden rounded-xl border border-slate-300/60 bg-slate-900/5 text-sm dark:border-slate-700">
      <div className="flex items-center justify-between border-b border-slate-300/50 bg-slate-100/80 px-3 py-1.5 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300">
        <span className="font-mono uppercase">{language || 'text'} · {lineCount} 行</span>
        <div className="flex items-center gap-1.5">
          {lineCount > COLLAPSE_THRESHOLD && (
            <button
              type="button"
              onClick={() => setCollapsed((v) => !v)}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-slate-200/70 dark:hover:bg-slate-700"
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
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-slate-200/70 dark:hover:bg-slate-700"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-600" /> 已复制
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
          <pre className="m-0 overflow-x-auto p-4 font-mono text-xs">
            <code>{code}</code>
          </pre>
        )}
      </div>
    </div>
  );
}
