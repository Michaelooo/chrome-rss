import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { X, ChevronLeft, ChevronRight, ZoomIn, ZoomOut, ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

export interface LightboxImage {
  src: string;
  alt?: string;
}

interface ImageLightboxProps {
  images: LightboxImage[];
  activeIndex: number | null;
  onIndexChange: (index: number) => void;
  onClose: () => void;
}

export const ImageLightbox: React.FC<ImageLightboxProps> = ({
  images,
  activeIndex,
  onIndexChange,
  onClose,
}) => {
  const { t } = useTranslation();
  const [zoomed, setZoomed] = useState(false);

  const current = activeIndex !== null ? images[activeIndex] : null;
  const hasMultiple = images.length > 1;

  useEffect(() => {
    setZoomed(false);
  }, [activeIndex]);

  useEffect(() => {
    if (activeIndex === null) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowLeft' && hasMultiple) {
        event.preventDefault();
        onIndexChange((activeIndex - 1 + images.length) % images.length);
      } else if (event.key === 'ArrowRight' && hasMultiple) {
        event.preventDefault();
        onIndexChange((activeIndex + 1) % images.length);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeIndex, hasMultiple, images.length, onClose, onIndexChange]);

  if (!current || activeIndex === null) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/85 backdrop-blur-sm overscroll-contain"
      onClick={e => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={t('articleReader.imagePreviewAlt')}
    >
      {/* Top control strip */}
      <div className="absolute inset-x-0 top-0 flex items-center justify-between px-5 py-3.5 text-white/90">
        <span className="tabular-nums rounded-full bg-white/10 px-3 py-1 text-xs font-medium backdrop-blur">
          {activeIndex + 1} / {images.length}
        </span>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoomed(z => !z)}
            title={t('articleReader.zoomToggle')}
            className="rounded-lg bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
          >
            {zoomed ? <ZoomOut className="h-4 w-4" /> : <ZoomIn className="h-4 w-4" />}
          </button>
          <a
            href={current.src}
            target="_blank"
            rel="noopener noreferrer"
            title={t('articleReader.openInNewTab')}
            className="rounded-lg bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
          >
            <ExternalLink className="h-4 w-4" />
          </a>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('articleReader.closeImagePreview')}
            className="rounded-lg bg-white/10 p-2 text-white transition-colors hover:bg-white/20"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Navigation buttons */}
      {hasMultiple && (
        <>
          <button
            type="button"
            aria-label={t('articleReader.prevImage')}
            onClick={() => onIndexChange((activeIndex - 1 + images.length) % images.length)}
            className="absolute left-4 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2.5 text-white transition-colors hover:bg-white/20"
          >
            <ChevronLeft className="h-5 w-5" />
          </button>
          <button
            type="button"
            aria-label={t('articleReader.nextImage')}
            onClick={() => onIndexChange((activeIndex + 1) % images.length)}
            className="absolute right-4 top-1/2 -translate-y-1/2 rounded-full bg-white/10 p-2.5 text-white transition-colors hover:bg-white/20"
          >
            <ChevronRight className="h-5 w-5" />
          </button>
        </>
      )}

      {/* Image stage */}
      <div
        className={cn(
          'flex max-h-[84vh] max-w-[90vw] overflow-auto overscroll-contain p-2',
          zoomed ? 'items-start justify-start cursor-zoom-out' : 'items-center justify-center'
        )}
        onClick={e => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <img
          src={current.src}
          alt={current.alt || t('articleReader.imagePreviewAlt')}
          referrerPolicy="no-referrer"
          onClick={() => setZoomed(z => !z)}
          className={cn(
            'rounded-lg object-contain shadow-2xl transition-all duration-200',
            zoomed
              ? 'max-h-none max-w-none w-auto min-w-[min(140vw,1200px)] cursor-zoom-out'
              : 'max-h-[80vh] max-w-[86vw] cursor-zoom-in'
          )}
        />
      </div>

      {current.alt && (
        <p className="absolute bottom-4 max-w-2xl truncate rounded-full bg-black/60 px-4 py-1.5 text-xs text-white/90 backdrop-blur">
          {current.alt}
        </p>
      )}
    </div>,
    document.body
  );
};
