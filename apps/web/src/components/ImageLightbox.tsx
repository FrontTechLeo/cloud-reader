import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Check, ChevronLeft, ChevronRight, Download, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { downloadImageFromUrl, inferImageFilename } from '../lib/download';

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

interface Point {
  x: number;
  y: number;
}

interface Sample extends Point {
  t: number;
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
  axis: 'none' | 'pan' | 'swipe-x' | 'pull-y' | 'ignore';
  samples: Sample[];
}

const MIN_SCALE = 1;
const MAX_SCALE = 5;
const ZOOM_EPS = 1.02;
const RUBBER_MIN_SCALE = 0.72;
const RUBBER_MAX_SCALE = 6.2;
const DOUBLE_TAP_DELAY_MS = 300;
const DOUBLE_TAP_DIST_PX = 36;
const TAP_MOVE_THRESHOLD_PX = 10;
const SWIPE_NAV_THRESHOLD_PX = 64;
const SWIPE_NAV_VELOCITY = 0.35; // px/ms
const DISMISS_DRAG_THRESHOLD_PX = 120;
const DISMISS_VELOCITY = 0.55; // px/ms
const PAN_RESIST_RANGE = 96;
const HINT_AUTO_HIDE_MS = 3200;
const TRANSITION_CURVE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const RESET_VIEW: ViewState = { scale: 1, tx: 0, ty: 0 };

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function dist(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Diminishing rubber-band resistance outside [min, max]. */
function rubberBand(value: number, min: number, max: number, range: number): number {
  if (value < min) {
    const over = min - value;
    return min - (over * range) / (over + range);
  }
  if (value > max) {
    const over = value - max;
    return max + (over * range) / (over + range);
  }
  return value;
}

function calcVelocity(samples: Sample[]): { vx: number; vy: number } {
  if (samples.length < 2) return { vx: 0, vy: 0 };
  const last = samples[samples.length - 1];
  // Find the earliest sample within the last ~120ms for a smooth velocity estimate.
  let first = samples[0];
  for (let i = samples.length - 2; i >= 0; i--) {
    if (last.t - samples[i].t <= 120) {
      first = samples[i];
    } else {
      break;
    }
  }
  const dt = last.t - first.t;
  if (dt <= 8) return { vx: 0, vy: 0 };
  return {
    vx: (last.x - first.x) / dt,
    vy: (last.y - first.y) / dt,
  };
}

function safeSetPointerCapture(el: HTMLDivElement, pointerId: number) {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Some Android WebViews throw on concurrent multi-touch pointer IDs.
  }
}

function safeReleasePointerCapture(el: HTMLDivElement, pointerId: number) {
  try {
    if (el.hasPointerCapture(pointerId)) {
      el.releasePointerCapture(pointerId);
    }
  } catch {
    // Ignore release errors for already-cancelled pointers.
  }
}

export function ImageLightbox({ images, index, onChangeIndex, onClose }: ImageLightboxProps) {
  const [view, setView] = useState<ViewState>(RESET_VIEW);
  const [animating, setAnimating] = useState(false);
  const [backdropOpacity, setBackdropOpacity] = useState(1);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [hintVisible, setHintVisible] = useState(true);
  const [pulling, setPulling] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloaded, setDownloaded] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const viewRef = useRef<ViewState>(RESET_VIEW);
  const pointersRef = useRef<Map<number, Point>>(new Map());
  const pinchRef = useRef<PinchAnchor | null>(null);
  const dragRef = useRef<DragAnchor | null>(null);
  const lastTapRef = useRef<{ time: number; x: number; y: number; onImage: boolean } | null>(null);
  const singleTapTimerRef = useRef<number | null>(null);
  const animRafRef = useRef<number | null>(null);
  const momentumRafRef = useRef<number | null>(null);
  const prevIndexRef = useRef(index);

  const current = images[index];
  const isZoomed = view.scale > ZOOM_EPS;

  const stopMotion = useCallback(() => {
    if (animRafRef.current !== null) {
      cancelAnimationFrame(animRafRef.current);
      animRafRef.current = null;
    }
    if (momentumRafRef.current !== null) {
      cancelAnimationFrame(momentumRafRef.current);
      momentumRafRef.current = null;
    }
  }, []);

  const clearSingleTapTimer = useCallback(() => {
    if (singleTapTimerRef.current !== null) {
      window.clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }
  }, []);

  const commitView = useCallback((next: ViewState) => {
    viewRef.current = next;
    setView(next);
  }, []);

  const animateToView = useCallback(
    (next: ViewState, nextBackdrop = 1) => {
      stopMotion();
      setAnimating(true);
      setBackdropOpacity(nextBackdrop);
      // Defer transform commit by one frame so WebViews mount CSS transition reliably.
      animRafRef.current = requestAnimationFrame(() => {
        animRafRef.current = null;
        commitView(next);
      });
    },
    [commitView, stopMotion],
  );

  // Lock background document scrolling while the lightbox is open.
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
      stopMotion();
      clearSingleTapTimer();
    };
  }, [clearSingleTapTimer, stopMotion]);

  // Auto-hide the gesture hint after a few seconds so it never obstructs long images.
  useEffect(() => {
    const timer = window.setTimeout(() => setHintVisible(false), HINT_AUTO_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, []);

  // Reset transform on image change with a subtle slide-in when navigating left/right.
  useEffect(() => {
    const prevIdx = prevIndexRef.current;
    prevIndexRef.current = index;
    pointersRef.current.clear();
    pinchRef.current = null;
    dragRef.current = null;
    clearSingleTapTimer();
    stopMotion();
    setPulling(false);
    setBackdropOpacity(1);

    if (prevIdx !== index && stageRef.current) {
      const dir = index > prevIdx ? 1 : -1;
      const offset = Math.min(80, stageRef.current.clientWidth * 0.16) * dir;
      setAnimating(false);
      commitView({ scale: 1, tx: offset, ty: 0 });
      animRafRef.current = requestAnimationFrame(() => {
        animRafRef.current = null;
        animateToView(RESET_VIEW, 1);
      });
    } else {
      setAnimating(false);
      commitView(RESET_VIEW);
    }
  }, [animateToView, clearSingleTapTimer, commitView, index, stopMotion]);

  const getBounds = useCallback((scale: number): { maxTx: number; maxTy: number; baseW: number; baseH: number; stageW: number; stageH: number } => {
    const stage = stageRef.current;
    const img = imgRef.current;
    const stageW = stage?.clientWidth ?? window.innerWidth;
    const stageH = stage?.clientHeight ?? window.innerHeight;
    const baseW = img?.offsetWidth || stageW;
    const baseH = img?.offsetHeight || stageH;
    const maxTx = Math.max(0, (baseW * scale - stageW) / 2);
    const maxTy = Math.max(0, (baseH * scale - stageH) / 2);
    return { maxTx, maxTy, baseW, baseH, stageW, stageH };
  }, []);

  const clampTranslation = useCallback(
    (scale: number, tx: number, ty: number, allowRubber = false): ViewState => {
      const s = allowRubber
        ? rubberBand(scale, MIN_SCALE, MAX_SCALE, 0.35)
        : clamp(scale, MIN_SCALE, MAX_SCALE);

      const clampedScaleForBounds = clamp(s, MIN_SCALE, MAX_SCALE);
      if (!allowRubber && clampedScaleForBounds <= ZOOM_EPS) {
        return RESET_VIEW;
      }
      if (s <= 1) {
        return { scale: s, tx: allowRubber ? tx * 0.25 : 0, ty: allowRubber ? ty * 0.25 : 0 };
      }
      const { maxTx, maxTy } = getBounds(clampedScaleForBounds);
      return {
        scale: allowRubber ? clamp(s, RUBBER_MIN_SCALE, RUBBER_MAX_SCALE) : s,
        tx: allowRubber
          ? rubberBand(tx, -maxTx, maxTx, PAN_RESIST_RANGE)
          : clamp(tx, -maxTx, maxTx),
        ty: allowRubber
          ? rubberBand(ty, -maxTy, maxTy, PAN_RESIST_RANGE)
          : clamp(ty, -maxTy, maxTy),
      };
    },
    [getBounds],
  );

  const getSmartDoubleTapScale = useCallback((): number => {
    const { baseW, stageW } = getBounds(1);
    const fillWidthRatio = baseW > 0 ? stageW / baseW : 1;
    // Tall/narrow screenshots zoom to fill screen width; standard slides zoom to 2.5x.
    return clamp(Math.max(2.5, fillWidthRatio), 2, 4);
  }, [getBounds]);

  const zoomAtPoint = useCallback(
    (nextScaleRaw: number, clientX?: number, clientY?: number, animate = true) => {
      const stage = stageRef.current;
      const prev = viewRef.current;
      const nextScale = clamp(nextScaleRaw, MIN_SCALE, MAX_SCALE);
      let target: ViewState;
      if (nextScale <= ZOOM_EPS) {
        target = RESET_VIEW;
      } else if (!stage || clientX === undefined || clientY === undefined) {
        const ratio = nextScale / prev.scale;
        target = clampTranslation(nextScale, prev.tx * ratio, prev.ty * ratio, false);
      } else {
        const rect = stage.getBoundingClientRect();
        const cx = clientX - (rect.left + rect.width / 2);
        const cy = clientY - (rect.top + rect.height / 2);
        const ratio = nextScale / prev.scale;
        const nextTx = cx - (cx - prev.tx) * ratio;
        const nextTy = cy - (cy - prev.ty) * ratio;
        target = clampTranslation(nextScale, nextTx, nextTy, false);
      }
      if (animate) {
        animateToView(target, 1);
      } else {
        stopMotion();
        setAnimating(false);
        commitView(target);
      }
    },
    [animateToView, clampTranslation, commitView, stopMotion],
  );

  const startMomentum = useCallback(
    (vxInit: number, vyInit: number) => {
      stopMotion();
      let vx = vxInit;
      let vy = vyInit;
      let lastTime = performance.now();
      setAnimating(false);

      const step = (now: number) => {
        const dt = Math.min(32, Math.max(1, now - lastTime));
        lastTime = now;
        const friction = Math.pow(0.92, dt / 16);
        vx *= friction;
        vy *= friction;

        const cur = viewRef.current;
        const { maxTx, maxTy } = getBounds(cur.scale);
        const rawTx = cur.tx + vx * dt;
        const rawTy = cur.ty + vy * dt;
        const nextTx = clamp(rawTx, -maxTx, maxTx);
        const nextTy = clamp(rawTy, -maxTy, maxTy);

        if (nextTx !== rawTx) vx = 0;
        if (nextTy !== rawTy) vy = 0;

        commitView({ scale: cur.scale, tx: nextTx, ty: nextTy });

        if (Math.hypot(vx, vy) > 0.03) {
          momentumRafRef.current = requestAnimationFrame(step);
        } else {
          momentumRafRef.current = null;
        }
      };

      momentumRafRef.current = requestAnimationFrame(step);
    },
    [commitView, getBounds, stopMotion],
  );

  // Desktop keyboard shortcuts.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft' && index > 0) {
        onChangeIndex(index - 1);
      } else if (e.key === 'ArrowRight' && index < images.length - 1) {
        onChangeIndex(index + 1);
      } else if (e.key === '+' || e.key === '=') {
        zoomAtPoint(viewRef.current.scale + 0.5);
      } else if (e.key === '-') {
        zoomAtPoint(viewRef.current.scale - 0.5);
      } else if (e.key === '0') {
        animateToView(RESET_VIEW, 1);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [animateToView, index, images.length, onChangeIndex, onClose, zoomAtPoint]);

  // Attach non-passive wheel listener so wheel zooming never scrolls the page underneath.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const factor = e.deltaY < 0 ? 1.18 : 1 / 1.18;
      zoomAtPoint(viewRef.current.scale * factor, e.clientX, e.clientY, false);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [zoomAtPoint]);

  function isPointInsideImage(clientX: number, clientY: number): boolean {
    const img = imgRef.current;
    if (!img) return false;
    const r = img.getBoundingClientRect();
    return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
  }

  function beginPinch() {
    const pts = Array.from(pointersRef.current.values());
    if (pts.length < 2) return;
    clearSingleTapTimer();
    stopMotion();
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
    setPulling(false);
    setAnimating(false);
    setBackdropOpacity(1);
  }

  function handlePointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    e.stopPropagation();
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    stopMotion();
    safeSetPointerCapture(e.currentTarget, e.pointerId);
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pointersRef.current.size === 1) {
      dragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        startTx: viewRef.current.tx,
        startTy: viewRef.current.ty,
        axis: viewRef.current.scale > ZOOM_EPS ? 'pan' : 'none',
        samples: [{ x: e.clientX, y: e.clientY, t: performance.now() }],
      };
      setAnimating(false);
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

      const rawScale = p.startScale * (curDist / p.startDist);
      const nextScale = clamp(rubberBand(rawScale, MIN_SCALE, MAX_SCALE, 0.4), RUBBER_MIN_SCALE, RUBBER_MAX_SCALE);
      const rect = stageRef.current.getBoundingClientRect();
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const relX = p.startMidX - centerX;
      const relY = p.startMidY - centerY;
      const scaleRatio = nextScale / p.startScale;
      const nextTx = relX - (relX - p.startTx) * scaleRatio + (curMidX - p.startMidX);
      const nextTy = relY - (relY - p.startTy) * scaleRatio + (curMidY - p.startMidY);
      commitView(clampTranslation(nextScale, nextTx, nextTy, true));
      return;
    }

    if (pointersRef.current.size === 1 && dragRef.current) {
      const drag = dragRef.current;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      const now = performance.now();
      drag.samples.push({ x: e.clientX, y: e.clientY, t: now });
      if (drag.samples.length > 8) drag.samples.shift();

      if (Math.hypot(dx, dy) > TAP_MOVE_THRESHOLD_PX) {
        if (drag.axis === 'none') {
          if (viewRef.current.scale > ZOOM_EPS) {
            drag.axis = 'pan';
          } else if (Math.abs(dx) > Math.abs(dy) * 1.15) {
            drag.axis = 'swipe-x';
          } else if (dy > 0) {
            drag.axis = 'pull-y';
            setPulling(true);
          } else {
            drag.axis = 'ignore';
          }
        }
      }

      if (drag.axis === 'pan') {
        commitView(clampTranslation(viewRef.current.scale, drag.startTx + dx, drag.startTy + dy, true));
      } else if (drag.axis === 'swipe-x') {
        const atLeftEdge = index === 0 && dx > 0;
        const atRightEdge = index === images.length - 1 && dx < 0;
        const dampedDx = atLeftEdge || atRightEdge ? dx * 0.32 : dx;
        commitView({ scale: 1, tx: dampedDx, ty: 0 });
      } else if (drag.axis === 'pull-y') {
        const pullY = Math.max(0, dy);
        const pullScale = clamp(1 - pullY / 900, 0.62, 1);
        const nextOpacity = clamp(1 - pullY / 420, 0.2, 1);
        setBackdropOpacity(nextOpacity);
        commitView({ scale: pullScale, tx: dx * 0.45, ty: pullY });
      }
    }
  }

  function handlePointerCancel(e: ReactPointerEvent<HTMLDivElement>) {
    if (!pointersRef.current.has(e.pointerId)) return;
    e.stopPropagation();
    safeReleasePointerCapture(e.currentTarget, e.pointerId);
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size === 0) {
      pinchRef.current = null;
      dragRef.current = null;
      setPulling(false);
      // Snap back cleanly without triggering tap, double-tap, swipe, or dismiss.
      const clamped = clampTranslation(viewRef.current.scale, viewRef.current.tx, viewRef.current.ty, false);
      animateToView(clamped, 1);
    }
  }

  function handlePointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    if (!pointersRef.current.has(e.pointerId)) return;
    e.stopPropagation();
    safeReleasePointerCapture(e.currentTarget, e.pointerId);
    const hadSingleDrag = pointersRef.current.size === 1 && dragRef.current !== null;
    const prevPinch = pinchRef.current !== null;
    pointersRef.current.delete(e.pointerId);

    if (pointersRef.current.size === 1) {
      // Smoothly transition from 2-finger pinch back to 1-finger pan.
      const remaining = Array.from(pointersRef.current.values())[0];
      pinchRef.current = null;
      dragRef.current = {
        startX: remaining.x,
        startY: remaining.y,
        startTx: viewRef.current.tx,
        startTy: viewRef.current.ty,
        axis: viewRef.current.scale > ZOOM_EPS ? 'pan' : 'none',
        samples: [{ x: remaining.x, y: remaining.y, t: performance.now() }],
      };
      return;
    }

    if (pointersRef.current.size > 0) return;

    pinchRef.current = null;
    const drag = dragRef.current;
    dragRef.current = null;
    setPulling(false);

    if (prevPinch || !hadSingleDrag || !drag) {
      // Release from pinch: spring back within valid [1x, 5x] & exact viewport edges.
      const snapped = clampTranslation(viewRef.current.scale, viewRef.current.tx, viewRef.current.ty, false);
      animateToView(snapped, 1);
      return;
    }

    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const d = Math.hypot(dx, dy);
    const { vx, vy } = calcVelocity(drag.samples);

    // 1. Pull-down to dismiss
    if (drag.axis === 'pull-y') {
      if (dy > DISMISS_DRAG_THRESHOLD_PX || vy > DISMISS_VELOCITY) {
        onClose();
        return;
      }
      animateToView(RESET_VIEW, 1);
      return;
    }

    // 2. Horizontal swipe navigation at 1x
    if (drag.axis === 'swipe-x') {
      if ((dx < -SWIPE_NAV_THRESHOLD_PX || vx < -SWIPE_NAV_VELOCITY) && index < images.length - 1) {
        onChangeIndex(index + 1);
        return;
      }
      if ((dx > SWIPE_NAV_THRESHOLD_PX || vx > SWIPE_NAV_VELOCITY) && index > 0) {
        onChangeIndex(index - 1);
        return;
      }
      animateToView(RESET_VIEW, 1);
      return;
    }

    // 3. Zoomed pan: snap back if overscrolled, otherwise glide with inertia.
    if (drag.axis === 'pan' && d >= TAP_MOVE_THRESHOLD_PX) {
      const clamped = clampTranslation(viewRef.current.scale, viewRef.current.tx, viewRef.current.ty, false);
      const overscrolled =
        Math.abs(clamped.tx - viewRef.current.tx) > 0.5 ||
        Math.abs(clamped.ty - viewRef.current.ty) > 0.5 ||
        Math.abs(clamped.scale - viewRef.current.scale) > 0.005;
      if (overscrolled) {
        animateToView(clamped, 1);
      } else if (Math.hypot(vx, vy) > 0.12) {
        startMomentum(vx, vy);
      }
      return;
    }

    // 4. Tap / Double-tap disambiguation
    if (d < TAP_MOVE_THRESHOLD_PX) {
      const now = Date.now();
      const onImage = isPointInsideImage(e.clientX, e.clientY);
      const last = lastTapRef.current;

      if (
        last &&
        last.onImage &&
        onImage &&
        now - last.time < DOUBLE_TAP_DELAY_MS &&
        Math.hypot(e.clientX - last.x, e.clientY - last.y) < DOUBLE_TAP_DIST_PX
      ) {
        clearSingleTapTimer();
        lastTapRef.current = null;
        if (viewRef.current.scale > ZOOM_EPS) {
          animateToView(RESET_VIEW, 1);
        } else {
          zoomAtPoint(getSmartDoubleTapScale(), e.clientX, e.clientY, true);
        }
        return;
      }

      lastTapRef.current = { time: now, x: e.clientX, y: e.clientY, onImage };
      clearSingleTapTimer();
      singleTapTimerRef.current = window.setTimeout(() => {
        singleTapTimerRef.current = null;
        if (!onImage && viewRef.current.scale <= ZOOM_EPS) {
          onClose();
        } else {
          setChromeVisible((v) => !v);
        }
      }, DOUBLE_TAP_DELAY_MS);
    }
  }

  if (!current) return null;

  const showChrome = chromeVisible && !pulling;
  const imgStyle: CSSProperties = {
    transform: `translate3d(${view.tx}px, ${view.ty}px, 0) scale(${view.scale})`,
    transformOrigin: 'center center',
    willChange: 'transform',
    transition: animating ? `transform 260ms ${TRANSITION_CURVE}` : 'none',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col text-white"
      style={{
        backgroundColor: `rgba(0, 0, 0, ${backdropOpacity})`,
        transition: animating ? `background-color 240ms ${TRANSITION_CURVE}` : 'none',
      }}
    >
      {/* Top toolbar */}
      <div
        className={`pointer-events-auto absolute top-0 right-0 left-0 z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/70 to-transparent px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-4 pl-[max(1rem,env(safe-area-inset-left))] transition-opacity duration-200 ${
          showChrome ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        <span className="truncate text-xs text-white/85">
          {index + 1} / {images.length}
          {current.alt ? ` · ${current.alt}` : ''}
        </span>
        <div className="flex shrink-0 items-center gap-1.5">
          <span className="min-w-10 text-center text-[11px] text-white/80 tabular-nums">
            {Math.round(view.scale * 100)}%
          </span>
          <button
            type="button"
            onClick={() => zoomAtPoint(viewRef.current.scale - 0.5)}
            disabled={view.scale <= MIN_SCALE}
            className="rounded-lg bg-white/15 p-2 backdrop-blur-xs hover:bg-white/25 disabled:opacity-35"
            title="缩小 (-)"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => zoomAtPoint(viewRef.current.scale + 0.5)}
            disabled={view.scale >= MAX_SCALE}
            className="rounded-lg bg-white/15 p-2 backdrop-blur-xs hover:bg-white/25 disabled:opacity-35"
            title="放大 (+)"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => animateToView(RESET_VIEW, 1)}
            disabled={!isZoomed && view.tx === 0 && view.ty === 0}
            className="rounded-lg bg-white/15 p-2 backdrop-blur-xs hover:bg-white/25 disabled:opacity-35"
            title="重置缩放 (0)"
          >
            <RotateCcw className="h-4 w-4" />
          </button>
          <button
            type="button"
            disabled={downloading}
            onClick={() => {
              if (!current || downloading) return;
              setDownloading(true);
              const fname = inferImageFilename(current.src, current.alt, index);
              void downloadImageFromUrl(current.src, fname)
                .then((outcome) => {
                  if (outcome === 'downloaded' || outcome === 'shared') {
                    setDownloaded(true);
                    window.setTimeout(() => setDownloaded(false), 1800);
                  }
                })
                .catch(() => {
                  // silently ignore transient fetch errors
                })
                .finally(() => setDownloading(false));
            }}
            className="rounded-lg bg-white/15 p-2 backdrop-blur-xs hover:bg-white/25 disabled:opacity-40"
            title="保存原图"
            aria-label="保存原图"
          >
            {downloaded ? <Check className="h-4 w-4 text-emerald-400" /> : <Download className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-white/15 p-2 backdrop-blur-xs hover:bg-white/25"
            title="关闭 (Esc)"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Full-bleed gesture stage */}
      <div
        ref={stageRef}
        className="relative flex flex-1 items-center justify-center overflow-hidden select-none"
        style={{ touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      >
        {index > 0 && !isZoomed && showChrome && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex(index - 1);
            }}
            className="absolute left-3 z-10 rounded-full bg-white/15 p-2 backdrop-blur-xs hover:bg-white/30"
            title="上一张 (←)"
          >
            <ChevronLeft className="h-6 w-6" />
          </button>
        )}

        <img
          ref={imgRef}
          src={current.src}
          alt={current.alt}
          draggable={false}
          style={imgStyle}
          className="max-h-full max-w-full object-contain"
        />

        {index < images.length - 1 && !isZoomed && showChrome && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onChangeIndex(index + 1);
            }}
            className="absolute right-3 z-10 rounded-full bg-white/15 p-2 backdrop-blur-xs hover:bg-white/30"
            title="下一张 (→)"
          >
            <ChevronRight className="h-6 w-6" />
          </button>
        )}
      </div>

      {/* Bottom gesture hint (auto-fades after 3.2s, also follows chrome visibility) */}
      <div
        className={`pointer-events-none absolute right-0 bottom-0 left-0 z-20 flex justify-center bg-gradient-to-t from-black/60 to-transparent px-4 pt-6 pb-[max(0.75rem,env(safe-area-inset-bottom))] transition-opacity duration-300 ${
          showChrome && hintVisible ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <span className="rounded-full bg-black/50 px-3 py-1 text-[11px] text-white/75 backdrop-blur-xs">
          双击放大/还原 · 双指缩放 · 下拉关闭 · 单击隐显工具栏
        </span>
      </div>
    </div>
  );
}
