import { useEffect, useId, useState } from 'react';
import { Maximize2, Minimize2, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';

interface MermaidBlockProps {
  chart: string;
  dark: boolean;
}

export function MermaidBlock({ chart, dark }: MermaidBlockProps) {
  const uid = useId().replace(/[:]/g, '_');
  const [svg, setSvg] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [scale, setScale] = useState(1);
  const [fullscreen, setFullscreen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    import('mermaid')
      .then(async ({ default: mermaid }) => {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: dark ? 'dark' : 'default',
        });
        const res = await mermaid.render(`mmd_${uid}`, chart);
        if (!cancelled) {
          setSvg(res.svg);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Mermaid 渲染失败');
      });
    return () => {
      cancelled = true;
    };
  }, [chart, dark, uid]);

  const controls = (
    <div className="cr-card cr-border flex items-center gap-1 rounded-lg border px-1.5 py-1 text-xs shadow-xs">
      <button type="button" onClick={() => setScale((s) => Math.max(0.4, s - 0.2))} className="rounded p-1 hover:bg-slate-500/10" title="缩小">
        <ZoomOut className="h-3.5 w-3.5" />
      </button>
      <span className="min-w-10 text-center">{Math.round(scale * 100)}%</span>
      <button type="button" onClick={() => setScale((s) => Math.min(3, s + 0.2))} className="rounded p-1 hover:bg-slate-500/10" title="放大">
        <ZoomIn className="h-3.5 w-3.5" />
      </button>
      <button type="button" onClick={() => setScale(1)} className="rounded p-1 hover:bg-slate-500/10" title="重置">
        <RotateCcw className="h-3.5 w-3.5" />
      </button>
      <button type="button" onClick={() => setFullscreen((v) => !v)} className="rounded p-1 hover:bg-slate-500/10" title="全屏切换">
        {fullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
      </button>
    </div>
  );

  if (error) {
    return (
      <div className="my-4 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
        <p className="font-semibold">Mermaid 图表语法错误：{error}</p>
        <pre className="mt-2 overflow-x-auto">{chart}</pre>
      </div>
    );
  }

  const content = (
    <div className="overflow-auto p-4 text-center">
      {svg ? (
        <div
          className="inline-block transition-transform"
          style={{ transform: `scale(${scale})`, transformOrigin: 'top center' }}
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      ) : (
        <div className="cr-muted py-6 text-xs">正在渲染图表...</div>
      )}
    </div>
  );

  if (fullscreen) {
    return (
      <div className="fixed inset-0 z-50 flex flex-col bg-slate-950/90 p-4">
        <div className="mb-2 flex justify-end">{controls}</div>
        <div className="cr-card flex-1 overflow-auto rounded-xl p-4">{content}</div>
      </div>
    );
  }

  return (
    <div className="cr-card cr-border my-4 overflow-hidden rounded-xl border">
      <div className="cr-border cr-sidebar flex items-center justify-between border-b px-3 py-1.5 text-xs">
        <span className="cr-muted">Mermaid 图表</span>
        {controls}
      </div>
      {content}
    </div>
  );
}
