import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { ChevronLeft, ChevronRight, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';

export interface LightboxImage {
  src: string;
  alt: string;
}

interface ImageLightboxProps {
  images: LightboxImage[];
  index: number;
  onChangeIndex: (i: number) => void;
  onClose: () => void;
}

interface ViewState {
  scale: number;
  tx: number;
  ty: number;
}

interface PinchAnchor {
  startDist: number;
  startScale: number;
  startTx: number;
  startTy: number;
  startMidX: number;
  startMidY: number;
}

interface DragAnchor {
  startX: number;
  startY: number;
  startTx: number;
  startTy: number;
}

const MIN_SCALE = 1;
const MAX_SCALE = 5;
const DOUBLE_TAP_SCALE = 2.5;

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function ImageLightbox({ images, index, onChangeIndex, onClose }: ImageLightboxProps) {
  const [view, setView] = useState<ViewState>({ scale: 1, tx: 0, ty: 0 });
  const [gesturing, setGesturing] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const viewRef = useRef<ViewState>(view);
  const pointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<PinchAnchor | null>(null);
  const dragRef = useRef<DragAnchor | null>(null);
  const movedRef = useRef(false);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);

  const current = images[index];

  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  useEffect(() => {
    setView({ scale: 1, tx: 0, ty: 0 });
    pointersRef.current.clear();
    pinchRef.current = null;
    dragRef.current = null;
    setGesturing(false);
  }, [index]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowLeft' && index > 0) onChangeIndex(index - 1);
      if (e.key === 'ArrowRight' && index < images.length - 1) onChangeIndex(index + 1);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, images.length, onChangeIndex, onClose]);

  const clampTranslation = useCallback((scale: number, tx: number, ty: number): ViewState => {
    const s = clamp(scale, MIN_SCALE, MAX_SCALE);
    if (s <= 1.001) {
      return { scale: 1, tx: 0, ty: 0 };
    }
    const stage = stageRef.current;
    const img = imgRef.current;
    if (!stage || !img) {
      return { scale: s, tx, ty };
    }
    const stageRect = stage.getBoundingClientRect();
    const baseW = img.offsetWidth || stageRect.width;
    const baseH = img.offsetHeight || stageRect.height;
    const maxTx = Math.max(0, (baseW * s - stageRect.width) / 2 + 40);
    const maxTy = Math.max(0, (baseH * s - stageRect.height) / 2 + 40);
    return {
      scale: s,
      tx: clamp(tx, -maxTx, maxTx),
      ty: clamp(ty, -maxTy, maxTy),
    };
  }, []);

  const zoomAtPoint = useCallback(
    (nextScaleRaw: number, clientX?: number, clientY?: number) => {
      const stage = stageRef.current;
      const prev = viewRef.current;
      const nextScale = clamp(nextScaleRaw, MIN_SCALE, MAX_SCALE);
      if (!stage || clientX === undefined || clientY === undefined) {
        setView(clampTranslation(nextScale, prev.tx, prev.ty));
        return;
      }
      const rect = stage.getBoundingClientRect();
      const cx = clientX - (rect.left + rect.width / 2);
      const cy = clientY - (rect.top + rect.height / 2);
      const ratio = nextScale / prev.scale;
      const nextTx = cx - (cx - prev.tx) * ratio;
      const nextTy = cy - (cy - prev.ty) * ratio;
      setView(clampTranslation(nextScale, nextTx, nextTy));
    },
    [clampTranslation],
  );

  function beginPinch() {
    const pts = Array.from(pointersRef.current.values());
    if (pts.length < 2) return;
    const d = Math.max(10, dist(pts[0], pts[1]));
    const midX = (pts[0].x + pts[1].x) / 2;
    const midY = (pts[0].y + pts[1].y) / 2;
    pinchRef.current = {
      startDist: d,
      startScale: viewRef.current.scale,
      startTx: viewRef.current.tx,
      startTy: viewRef.current.ty,
      startMidX: midX,
      startMidY: midY,
    };
    dragRef.current = null;
    movedRef.current = true;
    setGesturing(true);
  }

  function handlePointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    e.stopPropagation();
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 1) {
      movedRef.current = false;
      dragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        startTx: viewRef.current.tx,
        startTy: viewRef.current.ty,
      };
      setGesturing(true);
    } else if (pointersRef.current.size === 2) {
      beginPinch();
    }
  }

  function handlePointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!pointersRef.current.has(e.pointerId)) return;
    e.stopPropagation();
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size >= 2 && pinchRef.current && stageRef.current) {
      const pts = Array.from(pointersRef.current.values());
      const curDist = Math.max(10, dist(pts[0], pts[1]));
      const curMidX = (pts[0].x + pts[1].x) / 2;
      const curMidY = (pts[0].y + pts[1].y) / 2;
      const p = pinchRef.current;

      const nextScale = clamp(p.startScale * (curDist / p.startDist), MIN_SCALE, MAX_SCALE);
      const rect = stageRef.current.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const relX = p.startMidX - centerX;
      const relY = p.startMidY - centerY;
      const scaleRatio = nextScale / p.startScale;
      const nextTx = relX - (relX - p.startTx) * scaleRatio + (curMidX - p.startMidX);
      const nextTy = relY - (relY - p.startTy) * scaleRatio + (curMidY - p.startMidY);
      setView(clampTranslation(nextScale, nextTx, nextTy));
      movedRef.current = true;
      return;
    }

    if (pointersRef.current.size === 1 && dragRef.current) {
      const dx = e.clientX - dragRef.current.startX;
      const dy = e.clientY - dragRef.current.startY;
      if (Math.hypot(dx, dy) > 8) {
        movedRef.current = true;
      }
      if (viewRef.current.scale > 1.01) {
        setView(
          clampTranslation(
            viewRef.current.scale,
            dragRef.current.startTx + dx,
            dragRef.current.startTy + dy,
          ),
        );
      }
    }
  }

  function handlePointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    if (!pointersRef.current.has(e.pointerId)) return;
    e.stopPropagation();
    const hadSingleDrag = pointersRef.current.size === 1 && dragRef.current;
    const prevPinch = pinchRef.current !== null;
    pointersRef.current.delete(e.pointerId);

    if (pointersRef.current.size === 1) {
      // Transition smoothly from pinch back to 1-finger pan.
      const remaining = Array.from(pointersRef.current.values())[0];
      pinchRef.current = null;
      dragRef.current = {
        startX: remaining.x,
        startY: remaining.y,
        startTx: viewRef.current.tx,
        startTy: viewRef.current.ty,
      };
      return;
    }

    if (pointersRef.current.size === 0) {
      pinchRef.current = null;
      const drag = dragRef.current;
      dragRef.current = null;
      setGesturing(false);

      if (hadSingleDrag && !prevPinch && drag) {
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        const d = Math.hypot(dx, dy);

        // Horizontal swipe at 1x navigates between images.
        if (viewRef.current.scale <= 1.05 && Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          if (dx < 0 && index < images.length - 1) {
            onChangeIndex(index + 1);
            return;
          }
          if (dx > 0 && index > 0) {
            onChangeIndex(index - 1);
            return;
          }
        }

        // Double-tap toggles zoom cleanly around the tapped point.
        if (d < 16) {
          const now = Date.now();
          const last = lastTapRef.current;
          if (last && now - last.time < 280 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 28) {
            lastTapRef.current = null;
            if (viewRef.current.scale > 1.05) {
              setView({ scale: 1, tx: 0, ty: 0 });
            } else {
              zoomAtPoint(DOUBLE_TAP_SCALE, e.clientX, e.clientY);
            }
            return;
          }
          lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
        }
      }
    }
  }

  function handleWheel(e: ReactWheelEvent<HTMLDivElement>) {
    if (e.deltaY === 0) return;
    e.stopPropagation();
    const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
    zoomAtPoint(viewRef.current.scale * factor, e.clientX, e.clientY);
  }

  if (!current) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/95 text-white"
      onClick={() => {
        if (!movedRef.current) onClose();
      }}
    >
      <div
        className="flex shrink-0 items-center justify-between px-4 py-3"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="truncate text-xs text-slate-300">
          {index + 1} / {images.length} {current.alt ? `· ${current.alt}` : ''}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="min-w-10 text-center text-[11px] text-slate-300 tabular-nums">
            {Math.round(view.scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => zoomAtPoint(view.scale - 0.5)}
            disabled={view.scale <= MIN_SCALE}
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20 disabled:opacity-40"
            title="缩小"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => zoomAtPoint(view.scale + 0.5)}
            disabled={view.scale >= MAX_SCALE}
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20 disabled:opacity-40"
            title="放大"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setView({ scale: 1, tx: 0, ty: 0 })}
            disabled={view.scale <= 1.01 && view.tx === 0 && view.ty === 0}
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20 disabled:opacity-40"
            title="重置缩放"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20"
            title="关闭 (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div
        ref={stageRef}
        className="relative flex flex-1 items-center justify-center overflow-hidden p-4 select-none"
        style={{ touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onWheel={handleWheel}
        onClick={(e) => e.stopPropagation()}
      >
        {index > 0 && view.scale <= 1.05 && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex(index - 1);
            }}
            className="absolute left-3 z-10 rounded-full bg-white/15 p-2 hover:bg-white/30"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}

        <img
          ref={imgRef}
          src={current.src}
          alt={current.alt}
          draggable={false}
          style={{
            transform: `translate3d(${view.tx}px, ${view.ty}px, 0) scale(${view.scale})`,
            transformOrigin: 'center center',
            willChange: 'transform',
          }}
          className={`max-h-full max-w-full rounded object-contain ${
            gesturing ? '' : 'transition-transform duration-150 ease-out'
          }`}
        />

        {index < images.length - 1 && view.scale <= 1.05 && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex(index + 1);
            }}
            className="absolute right-3 z-10 rounded-full bg-white/15 p-2 hover:bg-white/30"
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
      </div>

      <div className="shrink-0 pb-3 text-center text-[11px] text-slate-400">
        支持双指捏合缩放 · 双击放大/还原 · 放大后可拖动查看细节
      </div>
    </div>
  );
}
