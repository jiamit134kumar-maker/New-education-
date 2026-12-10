import React, { useEffect, useRef, useState } from 'react';
import { Check, Clock, Reply } from 'lucide-react';
import type { ChatMessage } from '../types';
import { offlineDb } from '../lib/offlineDb';
import { makeAvatarSvg } from '../lib/demoData';
import { triggerHaptic } from '../lib/haptics';
import { MessageTicks } from './Icons';
import type { LightboxImageInfo } from './ChatMediaLightbox';
import { UserAvatarWithBadges } from './UserAvatarWithBadges';

export function formatMessageTime(ts: number): string {
  return new Intl.DateTimeFormat('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ts));
}

export function getDateKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

export function getDateDividerLabel(ts: number): string {
  const now = new Date();
  const todayKey = getDateKey(now.getTime());
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayKey = getDateKey(yest.getTime());
  const targetKey = getDateKey(ts);

  if (targetKey === todayKey) return 'Today';
  if (targetKey === yesterdayKey) return 'Yesterday';

  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(new Date(ts));
}

/**
 * Computes consistent 2-letter initials (e.g., "Amit Mishra" -> "AM", "Admin" -> "AD")
 * and returns the provided avatarUrl if present, otherwise a deterministic SVG avatar.
 */
export function getConsistentAvatarUrl(
  avatarUrl: string | undefined | null,
  name: string,
  colorHex = '#2563EB'
): string {
  if (avatarUrl && avatarUrl.trim().length > 0) return avatarUrl;
  const parts = (name || 'U').trim().split(/\s+/).filter(Boolean);
  const initials =
    parts.length >= 2
      ? `${parts[0][0]}${parts[1][0]}`.toUpperCase()
      : (parts[0] || 'US').slice(0, 2).toUpperCase();
  return makeAvatarSvg(initials, colorHex);
}

/**
 * Backward-compatible role resolution for Chat messages:
 * respects explicit sender_role, falling back cleanly to sender_is_admin.
 */
export function resolveMessageRole(msg: ChatMessage): 'student' | 'admin' {
  if (msg.sender_role === 'admin' || msg.sender_role === 'student') {
    return msg.sender_role;
  }
  return msg.sender_is_admin ? 'admin' : 'student';
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderHighlightedSegment(
  text: string,
  searchQuery?: string,
  keyPrefix = ''
): React.ReactNode {
  const q = searchQuery?.trim();
  if (!q) return text;
  const regex = new RegExp(`(${escapeRegExp(q)})`, 'gi');
  const parts = text.split(regex);
  return parts.map((part, idx) =>
    part.toLowerCase() === q.toLowerCase() ? (
      <mark
        key={`${keyPrefix}_hl_${idx}`}
        className="bg-amber-300/75 dark:bg-amber-500/45 text-inherit rounded px-0.5"
      >
        {part}
      </mark>
    ) : (
      <React.Fragment key={`${keyPrefix}_tx_${idx}`}>{part}</React.Fragment>
    )
  );
}

/** Auto-linkifies http://, https://, and www. URLs with optional local search highlight */
function renderLinkifiedText(text: string, searchQuery?: string): React.ReactNode {
  const urlRegex = /(https?:\/\/[^\s]+|www\.[^\s]+)/gi;
  const parts = text.split(urlRegex);
  return parts.map((part, i) => {
    if (/^(https?:\/\/|www\.)/i.test(part)) {
      const href = part.toLowerCase().startsWith('http') ? part : `https://${part}`;
      return (
        <a
          key={`url_${i}`}
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="text-[#2563EB] dark:text-[#60A5FA] underline underline-offset-2 break-all hover:opacity-80"
        >
          {renderHighlightedSegment(part, searchQuery, `u${i}`)}
        </a>
      );
    }
    return (
      <React.Fragment key={`seg_${i}`}>
        {renderHighlightedSegment(part, searchQuery, `s${i}`)}
      </React.Fragment>
    );
  });
}

interface ChatMessageBubbleProps {
  msg: ChatMessage;
  chatType: 'group' | 'personal';
  viewerRole: 'student' | 'admin';
  viewerUid: string;
  viewerName: string;
  viewerAvatar: string;
  isSenderMuted?: boolean;
  searchQuery?: string;
  isHighlighted?: boolean;
  selectionMode?: boolean;
  isSelected?: boolean;
  canSwipeReply?: boolean;
  onOpenImage: (info: LightboxImageInfo) => void;
  onOpenActions: (
    msg: ChatMessage,
    anchorRect: DOMRect,
    clickPoint?: { x: number; y: number }
  ) => void;
  onEnterSelectionMode?: (msg: ChatMessage) => void;
  onToggleSelect?: (msg: ChatMessage) => void;
  onSwipeReply?: (msg: ChatMessage) => void;
}

const SWIPE_TRIGGER_PX = 48;
const SWIPE_MAX_PX = 68;
const LONG_PRESS_MS = 500;
const MOVE_GUARD_PX = 10;

export const ChatMessageBubble: React.FC<ChatMessageBubbleProps> = ({
  msg,
  chatType,
  viewerRole,
  viewerUid,
  viewerName,
  viewerAvatar,
  isSenderMuted = false,
  searchQuery,
  isHighlighted = false,
  selectionMode = false,
  isSelected = false,
  canSwipeReply = true,
  onOpenImage,
  onOpenActions,
  onEnterSelectionMode,
  onToggleSelect,
  onSwipeReply,
}) => {
  const [resolvedImgSrc, setResolvedImgSrc] = useState<string>(msg.image_url || '');
  const [swipeOffset, setSwipeOffset] = useState<number>(0);
  const [isSwiping, setIsSwiping] = useState<boolean>(false);

  const longPressTimerRef = useRef<number | null>(null);
  const gestureRef = useRef<{
    startX: number;
    startY: number;
    lockedAxis: 'none' | 'x' | 'y';
    hapticFired: boolean;
    didSwipe: boolean;
    longPressFired: boolean;
  }>({
    startX: 0,
    startY: 0,
    lockedAxis: 'none',
    hapticFired: false,
    didSwipe: false,
    longPressFired: false,
  });

  // Resolve cached IndexedDB image blob for instant offline display
  useEffect(() => {
    if (!msg.image_url) {
      setResolvedImgSrc('');
      return;
    }
    let revokeUrl: string | null = null;
    let active = true;

    const load = async () => {
      const cacheKey = msg.local_blob_key || msg.image_public_id || msg.id;
      const cachedBlob = await offlineDb.getChatImageBlob(cacheKey);
      if (cachedBlob && active) {
        revokeUrl = URL.createObjectURL(cachedBlob);
        setResolvedImgSrc(revokeUrl);
        return;
      }

      if (msg.image_url && active) {
        setResolvedImgSrc(msg.image_url);
        if (!msg.image_url.startsWith('blob:') && navigator.onLine) {
          try {
            const resp = await fetch(msg.image_url);
            if (resp.ok) {
              const blob = await resp.blob();
              await offlineDb.saveChatImageBlob(cacheKey, msg.chat_id, blob);
            }
          } catch {
            // ignore offline/CORS fetch error
          }
        }
      }
    };

    void load();
    return () => {
      active = false;
      if (revokeUrl) URL.revokeObjectURL(revokeUrl);
    };
  }, [msg.id, msg.image_url, msg.local_blob_key, msg.image_public_id, msg.chat_id]);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => clearLongPress();
  }, []);

  // Role-aware alignment & ADMIN badge rules
  const msgRole = resolveMessageRole(msg);
  const isOwn = msg.sender_id === viewerUid && msgRole === viewerRole;
  const showAdminBadge =
    viewerRole === 'student' ? !isOwn && msgRole === 'admin' : msgRole === 'admin';

  const ownAvatar = getConsistentAvatarUrl(viewerAvatar, viewerName, '#2563EB');
  const otherAvatar = getConsistentAvatarUrl(
    msg.sender_avatar,
    msg.sender_name,
    msgRole === 'admin' ? '#2563EB' : '#10B981'
  );

  const hasImage = Boolean(resolvedImgSrc);
  const hasText = Boolean(msg.text && msg.text.trim().length > 0);
  const hasReply = Boolean(msg.reply_to);
  const isUploading = typeof msg.upload_progress === 'number' && msg.upload_progress < 100;
  const isBorderlessImageOnly = hasImage && !hasText && !hasReply;

  const showSenderHeader =
    viewerRole === 'admin' ? true : chatType === 'group' && !isOwn;

  // Unified Touch Gesture Handler:
  // 1) Long-press (500ms, 10px scroll guard) on ANY message -> enters WhatsApp Multi-Select Mode
  // 2) Right-swipe (>48px, vertical scroll lock) -> smooth Swipe-to-Reply
  const handleTouchStart = (e: React.TouchEvent) => {
    if (msg.pending) return;
    const touch = e.touches[0];
    if (!touch) return;

    clearLongPress();
    gestureRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      lockedAxis: 'none',
      hapticFired: false,
      didSwipe: false,
      longPressFired: false,
    };

    if (!selectionMode && onEnterSelectionMode) {
      longPressTimerRef.current = window.setTimeout(() => {
        gestureRef.current.longPressFired = true;
        triggerHaptic(12);
        onEnterSelectionMode(msg);
      }, LONG_PRESS_MS);
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (msg.pending) return;
    const touch = e.touches[0];
    if (!touch) return;
    const g = gestureRef.current;
    const dx = touch.clientX - g.startX;
    const dy = touch.clientY - g.startY;

    if (Math.abs(dx) > MOVE_GUARD_PX || Math.abs(dy) > MOVE_GUARD_PX) {
      clearLongPress();
    }

    if (selectionMode || !canSwipeReply || !onSwipeReply) return;

    if (g.lockedAxis === 'none') {
      if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
        g.lockedAxis = 'y';
        return;
      }
      if (dx > 12 && Math.abs(dx) > Math.abs(dy) * 1.35) {
        g.lockedAxis = 'x';
        setIsSwiping(true);
      } else {
        return;
      }
    }

    if (g.lockedAxis !== 'x') return;

    const clamped = Math.max(0, Math.min(SWIPE_MAX_PX, dx * 0.78));
    g.didSwipe = clamped > 8;
    setSwipeOffset(clamped);

    if (clamped >= SWIPE_TRIGGER_PX && !g.hapticFired) {
      g.hapticFired = true;
      triggerHaptic(10);
    }
  };

  const handleTouchEnd = () => {
    clearLongPress();
    const g = gestureRef.current;
    if (g.lockedAxis === 'x' && swipeOffset >= SWIPE_TRIGGER_PX && onSwipeReply && canSwipeReply) {
      onSwipeReply(msg);
    }
    if (isSwiping || swipeOffset !== 0) {
      setIsSwiping(false);
      setSwipeOffset(0);
    }
    g.lockedAxis = 'none';
  };

  // Desktop mouse long-press (500ms) for multi-select parity
  const handleMouseDown = (e: React.MouseEvent) => {
    if (msg.pending || e.button !== 0 || selectionMode || !onEnterSelectionMode) return;
    clearLongPress();
    gestureRef.current.longPressFired = false;
    gestureRef.current.startX = e.clientX;
    gestureRef.current.startY = e.clientY;
    longPressTimerRef.current = window.setTimeout(() => {
      gestureRef.current.longPressFired = true;
      triggerHaptic(12);
      onEnterSelectionMode(msg);
    }, LONG_PRESS_MS);
  };

  const handleMouseMove = (e: React.MouseEvent) => {
    if (longPressTimerRef.current === null) return;
    if (
      Math.abs(e.clientX - gestureRef.current.startX) > MOVE_GUARD_PX ||
      Math.abs(e.clientY - gestureRef.current.startY) > MOVE_GUARD_PX
    ) {
      clearLongPress();
    }
  };

  const handleRowClick = (e: React.MouseEvent) => {
    if (msg.pending) return;
    if (gestureRef.current.longPressFired || gestureRef.current.didSwipe) {
      gestureRef.current.longPressFired = false;
      gestureRef.current.didSwipe = false;
      return;
    }
    if (selectionMode && onToggleSelect) {
      e.stopPropagation();
      onToggleSelect(msg);
    }
  };

  const handleImageClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (gestureRef.current.longPressFired || gestureRef.current.didSwipe) {
      gestureRef.current.longPressFired = false;
      gestureRef.current.didSwipe = false;
      return;
    }
    if (selectionMode && onToggleSelect) {
      onToggleSelect(msg);
      return;
    }
    if (resolvedImgSrc) {
      onOpenImage({
        src: resolvedImgSrc,
        senderName: isOwn ? viewerName : msg.sender_name,
        timestamp: msg.created_at,
      });
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    if (msg.pending) return;
    e.preventDefault();
    e.stopPropagation();
    if (selectionMode && onToggleSelect) {
      onToggleSelect(msg);
      return;
    }
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    onOpenActions(msg, rect, { x: e.clientX, y: e.clientY });
  };

  // Text bubble: 1-Tap opens sleek vertical action menu (or toggles selection in Multi-Select Mode)
  const handleBubbleTap = (e: React.MouseEvent) => {
    if (msg.pending) return;
    if (gestureRef.current.longPressFired || gestureRef.current.didSwipe) {
      gestureRef.current.longPressFired = false;
      gestureRef.current.didSwipe = false;
      return;
    }
    if (selectionMode && onToggleSelect) {
      e.stopPropagation();
      onToggleSelect(msg);
      return;
    }
    const sel = window.getSelection?.()?.toString();
    if (sel && sel.length > 0) return;
    e.stopPropagation();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    onOpenActions(msg, rect, { x: e.clientX, y: e.clientY });
  };

  const renderSenderNameRow = (extraClass = 'mb-1') => {
    if (!showSenderHeader) return null;
    return (
      <div
        className={`flex items-center gap-1.5 ${extraClass} ${
          isOwn ? 'justify-end' : 'justify-start'
        }`}
      >
        <span className="text-[11px] font-semibold text-[#2563EB] dark:text-[#60A5FA] truncate max-w-[170px]">
          {isOwn ? viewerName : msg.sender_name}
        </span>
        {showAdminBadge && (
          <span className="text-[9px] font-bold uppercase tracking-wide px-1.5 py-[1px] rounded bg-blue-500/15 text-[#2563EB] dark:bg-blue-500/20 dark:text-[#60A5FA]">
            Admin
          </span>
        )}
        {viewerRole === 'admin' && !isOwn && isSenderMuted && (
          <span className="text-[9px] font-semibold px-1.5 py-[1px] rounded bg-amber-500/15 text-amber-600 dark:text-amber-400">
            Muted
          </span>
        )}
      </div>
    );
  };

  const swipeProgress = Math.min(1, swipeOffset / SWIPE_TRIGGER_PX);

  return (
    <div
      onClick={handleRowClick}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={clearLongPress}
      onMouseLeave={clearLongPress}
      className={`relative flex items-center overflow-visible rounded-xl transition-colors select-none ${
        selectionMode ? 'cursor-pointer' : ''
      } ${
        isSelected
          ? 'bg-blue-500/18 dark:bg-blue-500/22 -mx-2 px-2 py-1'
          : isHighlighted
            ? 'bg-blue-500/[0.07] dark:bg-blue-400/[0.1] -mx-1.5 px-1.5 py-0.5'
            : ''
      }`}
    >
      {/* Subtle Reply Icon Peek on Swipe-to-Reply */}
      {swipeOffset > 4 && (
        <div
          style={{
            opacity: swipeProgress,
            transform: `scale(${0.7 + swipeProgress * 0.3})`,
          }}
          className="absolute left-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-blue-500/15 dark:bg-blue-500/25 border border-blue-400/40 flex items-center justify-center text-[#2563EB] dark:text-[#60A5FA] pointer-events-none"
        >
          <Reply className="w-4 h-4" strokeWidth={2.2} />
        </div>
      )}

      {/* Multi-Select Circular Checkbox Indicator */}
      {selectionMode && (
        <div className="mr-2 shrink-0 flex items-center justify-center">
          <span
            className={`w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors ${
              isSelected
                ? 'bg-[#2563EB] border-[#2563EB] text-white'
                : 'border-[#94A3B8] dark:border-white/30 bg-transparent'
            }`}
          >
            {isSelected && <Check className="w-3 h-3" strokeWidth={3} />}
          </span>
        </div>
      )}

      <div
        style={{
          transform: swipeOffset > 0 ? `translate3d(${swipeOffset}px, 0, 0)` : undefined,
          transition: isSwiping ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        }}
        className={`flex-1 min-w-0 flex items-end gap-2.5 overflow-visible pr-1 ${
          isOwn ? 'justify-end' : 'justify-start'
        }`}
      >
        {/* Incoming Left Avatar */}
        {!isOwn && (
          <UserAvatarWithBadges
            uid={msgRole === 'student' ? msg.sender_id : undefined}
            src={otherAvatar}
            name={msg.sender_name}
            size="sm"
            showBadges={msgRole === 'student'}
            className="mb-0.5 overflow-visible"
            imgClassName="ring-1 ring-black/5 dark:ring-white/10"
          />
        )}

        {/* Message Body */}
        {isBorderlessImageOnly ? (
          <div className={`flex flex-col max-w-[240px] ${isOwn ? 'items-end' : 'items-start'}`}>
            {showSenderHeader && renderSenderNameRow('mb-1 px-1')}
            <div
              onContextMenu={handleContextMenu}
              onClick={handleImageClick}
              className="relative rounded-2xl overflow-hidden max-w-[240px] shadow-sm cursor-pointer bg-black/5 dark:bg-white/5 select-none active:scale-[0.99] transition-transform"
            >
              <img
                src={resolvedImgSrc}
                alt="Shared photo"
                referrerPolicy="no-referrer"
                className="w-full h-auto max-h-[280px] min-w-[140px] object-cover block"
              />

              {isUploading && (
                <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-black/70 backdrop-blur-sm text-white text-[11px] font-semibold tabular-nums">
                  {msg.upload_progress}%
                </div>
              )}

              <div className="absolute bottom-1.5 right-1.5 px-2 py-0.5 rounded-full bg-black/55 backdrop-blur-sm text-white flex items-center gap-1 text-[10px] tabular-nums">
                <span>{formatMessageTime(msg.created_at)}</span>
                {isOwn &&
                  (msg.pending || msg.pending_offline ? (
                    <Clock
                      className="w-3 h-3 text-white/85 shrink-0"
                      strokeWidth={2}
                      aria-label="Queued offline"
                    />
                  ) : (
                    <MessageTicks
                      type={chatType}
                      isSeen={viewerRole === 'admin' ? true : msg.is_seen}
                      isOutgoingBubble={true}
                      onImageOverlay={true}
                    />
                  ))}
              </div>
            </div>
          </div>
        ) : (
          <div
            onClick={handleBubbleTap}
            onContextMenu={handleContextMenu}
            className={`max-w-[78%] md:max-w-[65%] cursor-pointer transition-colors ${
              hasImage ? 'p-1.5' : 'px-3.5 py-2'
            } ${
              isOwn
                ? 'bg-[#EBF3FF] border border-[#DBEAFE] text-[#0F172A] dark:bg-[#23262F] dark:border-[#323642] dark:text-[#F1F1F1] rounded-2xl rounded-br-sm'
                : 'bg-white border border-gray-200 text-[#0F172A] dark:bg-[#18181B] dark:border-[#27272A] dark:text-[#F1F1F1] rounded-2xl rounded-bl-sm'
            }`}
          >
            {showSenderHeader && renderSenderNameRow(hasImage ? 'px-2 pt-1 mb-1' : 'mb-1')}

            {msg.reply_to && (
              <div
                className={`mb-1.5 px-2.5 py-1.5 rounded-lg border-l-[3px] border-[#2563EB] dark:border-[#60A5FA] ${
                  isOwn
                    ? 'bg-[#DBEAFE]/70 dark:bg-white/[0.06]'
                    : 'bg-[#F8F9FA] dark:bg-white/[0.05]'
                } ${hasImage ? 'mx-1 mt-0.5' : ''}`}
              >
                <p className="text-[11px] font-semibold text-[#2563EB] dark:text-[#60A5FA] truncate">
                  {msg.reply_to.sender_name}
                </p>
                <p className="text-[12px] text-[#475569] dark:text-[#B5B8C2] truncate">
                  {msg.reply_to.text || (msg.reply_to.has_image ? 'Photo' : 'Message')}
                </p>
              </div>
            )}

            {hasImage && (
              <div
                onClick={handleImageClick}
                className="relative rounded-xl overflow-hidden max-w-[240px] mb-1.5 bg-black/5 dark:bg-white/5 select-none"
              >
                <img
                  src={resolvedImgSrc}
                  alt="Shared photo"
                  referrerPolicy="no-referrer"
                  className="w-full h-auto max-h-[260px] object-cover block"
                />
                {isUploading && (
                  <div className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-black/70 backdrop-blur-sm text-white text-[11px] font-semibold tabular-nums">
                    {msg.upload_progress}%
                  </div>
                )}
              </div>
            )}

            {hasText && (
              <p
                className={`chat-message-text text-[14.5px] leading-relaxed whitespace-pre-wrap break-words font-hindi select-text ${
                  hasImage ? 'px-2 pt-0.5' : ''
                }`}
              >
                {renderLinkifiedText(msg.text, searchQuery)}
              </p>
            )}

            <div
              className={`mt-1 flex items-center justify-end gap-1 text-[10px] tabular-nums text-[#64748B] dark:text-[#9CA3AF] ${
                hasImage ? 'px-2 pb-0.5' : ''
              }`}
            >
              {msg.edited_at && <span className="italic opacity-80">edited</span>}
              <span>{formatMessageTime(msg.created_at)}</span>
              {isOwn &&
                (msg.pending || msg.pending_offline ? (
                  <Clock
                    className="w-3 h-3 opacity-80 shrink-0"
                    strokeWidth={2}
                    aria-label="Queued offline"
                  />
                ) : (
                  <MessageTicks
                    type={chatType}
                    isSeen={viewerRole === 'admin' ? true : msg.is_seen}
                    isOutgoingBubble={true}
                  />
                ))}
            </div>
          </div>
        )}

        {/* Outgoing Right Avatar */}
        {isOwn && (
          <UserAvatarWithBadges
            uid={viewerRole === 'student' ? viewerUid : undefined}
            src={ownAvatar}
            name={viewerName}
            size="sm"
            showBadges={viewerRole === 'student'}
            className="mb-0.5 overflow-visible"
            imgClassName="ring-1 ring-black/5 dark:ring-white/10"
          />
        )}
      </div>
    </div>
  );
};
