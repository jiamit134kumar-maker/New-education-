import React, { useEffect, useState } from 'react';
import type { AllTimeTop7Rank, WeeklyTop3Rank } from '../types';
import { useLeaderboardBadges } from '../lib/leaderboardBadges';

export type AvatarBadgeSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | number;

export interface UserAvatarWithBadgesProps {
  uid?: string | null;
  src?: string | null;
  name: string;
  size?: AvatarBadgeSize;
  /** Applied to the outer relative wrapper (or sizing overrides if needed) */
  className?: string;
  /** Applied directly to the circular avatar <img> / fallback circle (e.g., border / ring classes) */
  imgClassName?: string;
  /** Set false for non-student avatars such as Group chat icons */
  showBadges?: boolean;
}

export interface ResilientAvatarProps {
  src?: string | null;
  name: string;
  className?: string;
  textClassName?: string;
}

const SIZE_TO_PX: Record<Exclude<AvatarBadgeSize, number>, number> = {
  xs: 24,
  sm: 28,
  md: 40,
  lg: 56,
  xl: 88,
};

const SIZE_TO_CLASS: Record<Exclude<AvatarBadgeSize, number>, string> = {
  xs: 'w-6 h-6',
  sm: 'w-7 h-7',
  md: 'w-10 h-10',
  lg: 'w-14 h-14',
  xl: 'w-[88px] h-[88px]',
};

const AVATAR_GRADIENTS = [
  'from-blue-600 to-indigo-600',
  'from-emerald-600 to-teal-600',
  'from-violet-600 to-purple-600',
  'from-sky-600 to-cyan-600',
  'from-amber-600 to-orange-600',
  'from-rose-600 to-pink-600',
];

function getCleanInitials(name: string): string {
  const clean = (name || '').trim();
  if (!clean) return 'U';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const a = Array.from(parts[0])[0] || '';
    const b = Array.from(parts[1])[0] || '';
    return `${a}${b}`.toUpperCase() || 'U';
  }
  const chars = Array.from(parts[0]);
  return chars.slice(0, 2).join('').toUpperCase() || 'U';
}

function getGradientForName(name: string): string {
  const str = (name || 'U').trim();
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length];
}

function isUsableAvatarSrc(src: string | null | undefined): src is string {
  if (!src || typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined') return false;
  return (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('/')
  );
}

/**
 * Lightweight universal circular avatar that NEVER renders a broken dark box or alt-text glitch.
 * Falls back immediately to a centered vibrant gradient badge with crisp initials when `src` is
 * missing, invalid, or fails to load offline (`onError`).
 */
export const ResilientAvatar: React.FC<ResilientAvatarProps> = ({
  src,
  name,
  className = 'w-10 h-10',
  textClassName = 'text-xs',
}) => {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [src]);

  const canRenderImg = isUsableAvatarSrc(src) && !imgError;

  if (canRenderImg) {
    return (
      <img
        src={src}
        alt={name}
        referrerPolicy="no-referrer"
        onError={() => setImgError(true)}
        className={`rounded-full object-cover block shrink-0 bg-[#182032] ${className}`}
      />
    );
  }

  return (
    <span
      role="img"
      aria-label={name}
      className={`rounded-full shrink-0 inline-flex items-center justify-center font-bold text-white tracking-tight select-none bg-gradient-to-br ${getGradientForName(
        name
      )} ${className} ${textClassName}`}
    >
      {getCleanInitials(name)}
    </span>
  );
};

function getAllTimeBadgeClass(rank: AllTimeTop7Rank): string {
  if (rank === 1) return 'bg-gradient-to-br from-amber-300 to-yellow-500 text-zinc-950';
  if (rank === 2) return 'bg-gradient-to-br from-slate-100 to-slate-400 text-zinc-950';
  if (rank === 3) return 'bg-gradient-to-br from-orange-300 to-amber-600 text-zinc-950';
  return 'bg-gradient-to-br from-sky-400 to-indigo-500 text-white';
}

function getWeeklyCrownClass(rank: WeeklyTop3Rank): string {
  if (rank === 1) return 'bg-gradient-to-br from-yellow-300 to-amber-500 text-zinc-950';
  if (rank === 2) return 'bg-gradient-to-br from-zinc-100 to-slate-400 text-zinc-950';
  return 'bg-gradient-to-br from-amber-300 to-orange-500 text-zinc-950';
}

export const UserAvatarWithBadges: React.FC<UserAvatarWithBadgesProps> = ({
  uid,
  src,
  name,
  size = 'md',
  className = '',
  imgClassName = '',
  showBadges = true,
}) => {
  const { allTimeTop7, weeklyTop3, isCurrentWeek } = useLeaderboardBadges();

  const resolvedPx = typeof size === 'number' ? size : SIZE_TO_PX[size];
  const sizeClass = typeof size === 'number' ? '' : SIZE_TO_CLASS[size];
  const inlineSizeStyle =
    typeof size === 'number' ? { width: `${size}px`, height: `${size}px` } : undefined;

  const isLarge = resolvedPx >= 52;
  const isMini = resolvedPx < 28;

  const cleanUid = uid ? String(uid).trim() : '';
  const allTimeRank: AllTimeTop7Rank | undefined =
    showBadges && cleanUid ? allTimeTop7[cleanUid] : undefined;
  const weeklyRank: WeeklyTop3Rank | undefined =
    showBadges && cleanUid && isCurrentWeek ? weeklyTop3[cleanUid] : undefined;

  const fallbackTextSize =
    resolvedPx >= 72
      ? 'text-2xl'
      : resolvedPx >= 48
        ? 'text-base'
        : resolvedPx >= 32
          ? 'text-xs'
          : 'text-[10px]';

  const rankBadgeDim = isLarge
    ? 'w-5 h-5 text-[10px]'
    : isMini
      ? 'w-3.5 h-3.5 text-[8px]'
      : 'w-4 h-4 text-[9px]';

  const crownBadgeDim = isLarge
    ? 'w-5 h-5'
    : isMini
      ? 'w-3.5 h-3.5'
      : 'w-4 h-4';

  const crownSvgDim = isLarge
    ? 'w-3 h-3'
    : isMini
      ? 'w-2 h-2'
      : 'w-2.5 h-2.5';

  const ringClass = isMini
    ? 'ring-[1.5px] ring-white dark:ring-[#0B0D12]'
    : 'ring-2 ring-white dark:ring-[#0B0D12]';

  return (
    <span
      style={inlineSizeStyle}
      className={`relative inline-flex shrink-0 overflow-visible select-none ${sizeClass} ${className}`}
    >
      <ResilientAvatar
        src={src}
        name={name || 'Student'}
        className={`w-full h-full ${imgClassName}`}
        textClassName={fallbackTextSize}
      />

      {/* Weekly Top-3 Crown Medal Badge — Top-Right Corner (Zero Overlap with Bottom-Right Rank) */}
      {weeklyRank && (
        <span
          aria-label={`Weekly Top ${weeklyRank}`}
          title={`Weekly #${weeklyRank}`}
          className={`pointer-events-none absolute -top-1 -right-1 z-10 rounded-full flex items-center justify-center shadow-sm ${crownBadgeDim} ${ringClass} ${getWeeklyCrownClass(
            weeklyRank
          )}`}
        >
          <svg
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
            className={crownSvgDim}
          >
            <path d="M3.5 18.5h17a1 1 0 0 0 1-1v-1.2a.8.8 0 0 0-.8-.8H3.3a.8.8 0 0 0-.8.8v1.2a1 1 0 0 0 1 1Zm-.2-4.3h17.4l1.3-7.6a.7.7 0 0 0-1.1-.68l-4.25 3.1-3.95-5.2a.85.85 0 0 0-1.4 0l-3.95 5.2-4.25-3.1A.7.7 0 0 0 2 6.6l1.3 7.6Z" />
          </svg>
        </span>
      )}

      {/* All-Time Top-7 Rank Badge — Bottom-Right Corner */}
      {allTimeRank && (
        <span
          aria-label={`All-Time Rank ${allTimeRank}`}
          title={`All-Time #${allTimeRank}`}
          className={`pointer-events-none absolute -bottom-0.5 -right-0.5 z-10 rounded-full font-extrabold tabular-nums flex items-center justify-center leading-none shadow-sm ${rankBadgeDim} ${ringClass} ${getAllTimeBadgeClass(
            allTimeRank
          )}`}
        >
          {allTimeRank}
        </span>
      )}
    </span>
  );
};
