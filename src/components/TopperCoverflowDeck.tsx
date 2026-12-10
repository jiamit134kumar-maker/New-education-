import React, { useEffect, useMemo, useState } from 'react';
import { Trophy, User } from 'lucide-react';
import type { TestLeaderboardEntry } from '../types';
import { UserAvatarWithBadges } from './UserAvatarWithBadges';

interface TopperCoverflowDeckProps {
  entries: TestLeaderboardEntry[];
}

interface DeckCardSlot {
  rank: number; // 1..7
  entry: TestLeaderboardEntry | null;
}

// Physical coverflow slots for ranks #1..#7:
// #1 Center Front (0) | 3 Fanned Right (+1, +2, +3) | 3 Fanned Left (-1, -2, -3)
// Symmetric podium order: #1 center, #2 right-1, #3 left-1, #4 right-2, #5 left-2, #6 right-3, #7 left-3
const BASE_SLOTS: number[] = [0, 1, -1, 2, -2, 3, -3];

export const TopperCoverflowDeck: React.FC<TopperCoverflowDeckProps> = ({ entries }) => {
  // ALWAYS construct ALL 7 slots (#1 through #7), filling empty positions with "Waiting Winner"
  const deckSlots = useMemo<DeckCardSlot[]>(() => {
    const sorted = [...entries]
      .filter((e) => Boolean(e && e.uid))
      .sort((a, b) => b.totalTestScore - a.totalTestScore)
      .slice(0, 7);

    return Array.from({ length: 7 }, (_, idx) => {
      const rank = idx + 1;
      const entry = sorted[idx] ? { ...sorted[idx], rank } : null;
      return { rank, entry };
    });
  }, [entries]);

  const [focusedRank, setFocusedRank] = useState<number>(1);
  const [interactionTick, setInteractionTick] = useState<number>(0);
  const [isDesktop, setIsDesktop] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.matchMedia('(min-width: 768px)').matches : false
  );

  // Responsive breakpoint listener so all 7 9:16 portrait cards fit cleanly on 360px mobile & laptop
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  // 12-second idle auto-return animation smoothly sliding #1 back into Center Front
  useEffect(() => {
    if (focusedRank === 1) return;
    const timer = window.setTimeout(() => {
      setFocusedRank(1);
    }, 12_000);
    return () => window.clearTimeout(timer);
  }, [focusedRank, interactionTick]);

  // Compute physical slot (-3..+3) for each of the 7 ranks; tapping any side card swaps it to Center Front (0)
  const slotByRank = useMemo(() => {
    const map = new Map<number, number>();
    for (let i = 0; i < 7; i++) {
      map.set(i + 1, BASE_SLOTS[i]);
    }
    if (focusedRank !== 1 && map.has(focusedRank)) {
      const targetPrevSlot = map.get(focusedRank)!;
      map.set(focusedRank, 0);
      map.set(1, targetPrevSlot);
    }
    return map;
  }, [focusedRank]);

  const getSlotStyle = (slot: number): React.CSSProperties => {
    const absSlot = Math.abs(slot);
    const sign = slot < 0 ? -1 : 1;

    if (absSlot === 0) {
      return {
        transform: 'translateX(0px) scale(1)',
        zIndex: 30,
        opacity: 1,
      };
    }

    // Tuned for 9:16 portrait cards (124px mobile / 148px desktop) so all 3 left & 3 right peek cleanly on 360px
    const offsetMobile = absSlot === 1 ? 54 : absSlot === 2 ? 96 : 130;
    const offsetDesktop = absSlot === 1 ? 76 : absSlot === 2 ? 136 : 188;
    const tx = sign * (isDesktop ? offsetDesktop : offsetMobile);
    const scale = absSlot === 1 ? 0.88 : absSlot === 2 ? 0.77 : 0.66;
    const opacity = absSlot === 1 ? 0.92 : absSlot === 2 ? 0.78 : 0.62;
    const zIndex = absSlot === 1 ? 20 : absSlot === 2 ? 10 : 0;

    return {
      transform: `translateX(${tx}px) scale(${scale})`,
      zIndex,
      opacity,
    };
  };

  return (
    <section
      aria-label="Top 7 Test Performers"
      className="w-full pt-4 pb-3 overflow-hidden relative h-[252px] md:h-[296px] flex items-center justify-center bg-gradient-to-b from-blue-600/5 via-transparent to-transparent select-none"
    >
      <div className="relative w-full max-w-3xl h-full flex items-center justify-center">
        {deckSlots.map(({ rank, entry }) => {
          const slot = slotByRank.get(rank) ?? 0;
          const isCenter = slot === 0;
          const isRankOne = rank === 1;
          const isRightSide = slot > 0;
          const isLeftSide = slot < 0;

          const borderClass = isCenter
            ? isRankOne
              ? 'border-[1.5px] border-amber-500/60 shadow-xl shadow-amber-500/10'
              : 'border-[1.5px] border-blue-500/55 shadow-xl shadow-blue-500/10'
            : 'border border-[#E5E7EB] dark:border-[#2A2A32] shadow-md';

          const rankBadgeClass = isRankOne
            ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
            : rank === 2
              ? 'bg-slate-500/15 text-slate-600 dark:text-slate-300'
              : rank === 3
                ? 'bg-orange-500/15 text-orange-600 dark:text-orange-400'
                : 'bg-blue-500/12 text-blue-600 dark:text-blue-400';

          return (
            <button
              key={`deck_rank_${rank}`}
              type="button"
              onClick={() => {
                setFocusedRank(rank);
                setInteractionTick((t) => t + 1);
              }}
              aria-label={
                entry
                  ? `Rank ${rank} ${entry.name}, score ${entry.totalTestScore}`
                  : `Rank ${rank} Waiting Winner`
              }
              style={getSlotStyle(slot)}
              className={`absolute w-[124px] md:w-[148px] aspect-[9/16] rounded-2xl bg-[#FFFFFF] dark:bg-[#1C1C21] p-3 flex flex-col items-center justify-between text-center transition-all duration-300 ease-out cursor-pointer focus:outline-none ${borderClass}`}
            >
              {/* Top: Crisp Rank Pill (aligned to peeking outer corner on side cards, centered on Center Front) */}
              <div
                className={`w-full flex items-center ${
                  isCenter
                    ? 'justify-center'
                    : isRightSide
                      ? 'justify-end'
                      : isLeftSide
                        ? 'justify-start'
                        : 'justify-center'
                }`}
              >
                <span
                  className={`text-[10.5px] md:text-[11px] font-bold px-2 py-0.5 rounded-full tabular-nums leading-tight ${rankBadgeClass}`}
                >
                  #{rank}
                </span>
              </div>

              {/* Upper-Middle: Direct Circular Profile Avatar (populated) OR Muted Icon (Waiting Winner) */}
              {entry ? (
                <UserAvatarWithBadges
                  uid={entry.uid}
                  src={entry.avatarUrl}
                  name={entry.name}
                  size={isCenter ? (isDesktop ? 56 : 52) : isDesktop ? 52 : 46}
                  imgClassName={
                    isCenter
                      ? `ring-2 ${isRankOne ? 'ring-amber-500/50' : 'ring-blue-500/40'}`
                      : 'ring-1 ring-[#E5E7EB] dark:ring-[#2E2E38]'
                  }
                />
              ) : (
                <div
                  className={`rounded-full shrink-0 flex items-center justify-center border border-dashed ${
                    isRankOne
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-500/80'
                      : 'border-[#CBD5E1] dark:border-[#34343E] bg-[#F8F9FA] dark:bg-[#24242A] text-[#94A3B8] dark:text-[#71717A]'
                  } ${
                    isCenter
                      ? 'w-[50px] h-[50px] md:w-[54px] md:h-[54px]'
                      : 'w-[44px] h-[44px] md:w-[50px] md:h-[50px]'
                  }`}
                >
                  {isRankOne ? (
                    <Trophy className="w-5 h-5" strokeWidth={1.75} />
                  ) : (
                    <User className="w-5 h-5" strokeWidth={1.75} />
                  )}
                </div>
              )}

              {/* Lower-Middle + Bottom: Bold Name + Score OR "Waiting Winner" */}
              {entry ? (
                <div className="w-full space-y-1">
                  <p className="w-full text-[13px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate">
                    {entry.name}
                  </p>
                  <p
                    className={`text-[18px] font-extrabold tabular-nums leading-none ${
                      isRankOne
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-[#2563EB] dark:text-[#3B82F6]'
                    }`}
                  >
                    {entry.totalTestScore}
                  </p>
                </div>
              ) : (
                <div className="w-full space-y-1">
                  <p className="w-full text-[11px] font-semibold leading-tight text-[#64748B] dark:text-[#8E8E98]">
                    Waiting Winner
                  </p>
                  <p className="text-xs font-semibold tabular-nums text-[#94A3B8] dark:text-[#52525B] leading-none">
                    —
                  </p>
                </div>
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
};
