import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from 'lucide-react';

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

export function ImageLightbox({ images, index, onChangeIndex, onClose }: ImageLightboxProps) {
  const [scale, setScale] = useState(1);
  const current = images[index];

  useEffect(() => {
    setScale(1);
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

  if (!current) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/90 text-white"
      onClick={onClose}
    >
      <div
        className="flex items-center justify-between px-4 py-3"
        onClick={(e) => e.stopPropagation()}
      >
        <span className="text-xs text-slate-300">
          {index + 1} / {images.length} {current.alt ? `· ${current.alt}` : ''}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setScale((s) => Math.max(0.5, s - 0.25))}
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20"
            title="缩小"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setScale((s) => Math.min(4, s + 0.25))}
            className="rounded-lg bg-white/10 p-1.5 hover:bg-white/20"
            title="放大"
          >
            <ZoomIn className="h-4 w-4" />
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

      <div className="relative flex flex-1 items-center justify-center overflow-auto p-4">
        {index > 0 && (
          <button
            type="button"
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
          src={current.src}
          alt={current.alt}
          onClick={(e) => e.stopPropagation()}
          style={{ transform: `scale(${scale})` }}
          className="max-h-full max-w-full rounded object-contain transition-transform"
        />

        {index < images.length - 1 && (
          <button
            type="button"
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
    </div>
  );
}
