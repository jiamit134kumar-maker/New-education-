import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Download, RotateCw, X } from 'lucide-react';
import { formatMessageTime } from './ChatMessageBubble';
import { useNativeBackHandler } from '../lib/nativeBackHandler';

export interface LightboxImageInfo {
  src: string;
  senderName: string;
  timestamp: number;
}

interface ChatMediaLightboxProps {
  image: LightboxImageInfo;
  onClose: () => void;
}

export const ChatMediaLightbox: React.FC<ChatMediaLightboxProps> = ({ image, onClose }) => {
  const [rotation, setRotation] = useState(0);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [downloading, setDownloading] = useState(false);

  const lastTapRef = useRef<number>(0);
  const pinchStartDistRef = useRef<number | null>(null);
  const pinchStartScaleRef = useRef<number>(1);
  const dragStartRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  useNativeBackHandler(true, onClose, 'chat_media_lightbox');

  // Close on Escape
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const toggleDoubleTapZoom = () => {
    if (scale > 1.05) {
      setScale(1);
      setOffset({ x: 0, y: 0 });
    } else {
      setScale(2.5);
      setOffset({ x: 0, y: 0 });
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchStartDistRef.current = Math.hypot(dx, dy);
      pinchStartScaleRef.current = scale;
      dragStartRef.current = null;
      return;
    }

    if (e.touches.length === 1) {
      const now = Date.now();
      if (now - lastTapRef.current < 280) {
        lastTapRef.current = 0;
        toggleDoubleTapZoom();
        return;
      }
      lastTapRef.current = now;

      if (scale > 1.05) {
        dragStartRef.current = {
          x: e.touches[0].clientX,
          y: e.touches[0].clientY,
          ox: offset.x,
          oy: offset.y,
        };
      }
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartDistRef.current) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const nextScale = Math.max(1, Math.min(4, pinchStartScaleRef.current * (dist / pinchStartDistRef.current)));
      setScale(nextScale);
      if (nextScale <= 1.02) {
        setOffset({ x: 0, y: 0 });
      }
      return;
    }

    if (e.touches.length === 1 && dragStartRef.current && scale > 1.05) {
      const dx = e.touches[0].clientX - dragStartRef.current.x;
      const dy = e.touches[0].clientY - dragStartRef.current.y;
      setOffset({
        x: dragStartRef.current.ox + dx,
        y: dragStartRef.current.oy + dy,
      });
    }
  };

  const handleTouchEnd = () => {
    pinchStartDistRef.current = null;
    dragStartRef.current = null;
    if (scale <= 1.05) {
      setScale(1);
      setOffset({ x: 0, y: 0 });
    }
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (scale <= 1.05) return;
    e.preventDefault();
    dragStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      ox: offset.x,
      oy: offset.y,
    };
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (!dragStartRef.current || scale <= 1.05) return;
    setOffset({
      x: dragStartRef.current.ox + (e.clientX - dragStartRef.current.x),
      y: dragStartRef.current.oy + (e.clientY - dragStartRef.current.y),
    });
  };

  const handleMouseUp = () => {
    dragStartRef.current = null;
  };

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      const safeName = image.senderName.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 20) || 'photo';
      const fileName = `chat_${safeName}_${image.timestamp}.jpg`;

      if (image.src.startsWith('blob:') || image.src.startsWith('data:')) {
        const a = document.createElement('a');
        a.href = image.src;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        return;
      }

      const resp = await fetch(image.src);
      const blob = await resp.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 2500);
    } catch {
      // Fallback direct download anchor
      const a = document.createElement('a');
      a.href = image.src;
      a.download = `chat_photo_${image.timestamp}.jpg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[80] bg-black flex flex-col select-none animate-fade-in"
      onClick={onClose}
    >
      {/* Semi-transparent dark top bar */}
      <div
        className="h-14 px-2.5 md:px-4 flex items-center justify-between bg-black/60 backdrop-blur-md border-b border-white/10 shrink-0 z-10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onClose}
            aria-label="Back"
            className="w-10 h-10 rounded-full flex items-center justify-center text-white hover:bg-white/15 active:scale-[0.95] transition shrink-0"
          >
            <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
          </button>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-white truncate">
              {image.senderName}
              <span className="mx-1.5 text-white/50">·</span>
              <span className="text-xs font-normal text-white/80 tabular-nums">
                {formatMessageTime(image.timestamp)}
              </span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setRotation((r) => (r + 90) % 360)}
            aria-label="Rotate image 90 degrees"
            title="Rotate"
            className="w-10 h-10 rounded-full flex items-center justify-center text-white hover:bg-white/15 active:scale-[0.95] transition"
          >
            <RotateCw className="w-[18px] h-[18px]" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={() => void handleDownload()}
            disabled={downloading}
            aria-label="Download image"
            title="Download"
            className="w-10 h-10 rounded-full flex items-center justify-center text-white hover:bg-white/15 active:scale-[0.95] transition disabled:opacity-50"
          >
            <Download className="w-[18px] h-[18px]" strokeWidth={1.75} />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lightbox"
            title="Close"
            className="w-10 h-10 rounded-full flex items-center justify-center text-white hover:bg-white/15 active:scale-[0.95] transition"
          >
            <X className="w-5 h-5" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Interactive Zoom / Pan / Rotate Canvas */}
      <div
        className="flex-1 overflow-hidden flex items-center justify-center touch-none p-2 md:p-6"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseUp}
        onDoubleClick={(e) => {
          e.stopPropagation();
          toggleDoubleTapZoom();
        }}
      >
        <img
          src={image.src}
          alt="Full screen preview"
          referrerPolicy="no-referrer"
          draggable={false}
          onClick={(e) => e.stopPropagation()}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale}) rotate(${rotation}deg)`,
            transition: dragStartRef.current || pinchStartDistRef.current ? 'none' : 'transform 180ms ease-out',
            cursor: scale > 1.05 ? 'grab' : 'zoom-in',
          }}
          className="max-w-full max-h-[82vh] object-contain rounded-lg select-none"
        />
      </div>
    </div>
  );
};
