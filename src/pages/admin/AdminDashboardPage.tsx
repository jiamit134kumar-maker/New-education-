import React, { useCallback, useEffect, useState } from 'react';
import { Award, BookOpen, Crown, GraduationCap, Loader2, Menu, Trophy, User } from 'lucide-react';
import type { DashboardStats } from '../../types';
import { dataService } from '../../lib/dataService';
import { instantCache } from '../../lib/instantCache';
import { usePullToRefresh } from '../../hooks/usePullToRefresh';
import { fetchLiveWeeklyTop3, useLeaderboardBadges } from '../../lib/leaderboardBadges';
import { UserAvatarWithBadges } from '../../components/UserAvatarWithBadges';

interface AdminDashboardPageProps {
  onOpenMenu: () => void;
}

export const AdminDashboardPage: React.FC<AdminDashboardPageProps> = ({
  onOpenMenu,
}) => {
  const [stats, setStats] = useState<DashboardStats | null>(() =>
    instantCache.getDashboardStats()
  );
  const [loading, setLoading] = useState<boolean>(() => !instantCache.getDashboardStats());
  const { weekKey, weeklyTop3List } = useLeaderboardBadges();

  const loadDashboardStats = useCallback(async () => {
    const [data] = await Promise.all([
      dataService.getAdminDashboardStats(),
      fetchLiveWeeklyTop3(),
    ]);
    setStats(data);
    instantCache.setDashboardStats(data);
    setLoading(false);
  }, []);

  const { pullDistance, isRefreshing, progress, handlers: ptrHandlers } = usePullToRefresh({
    onRefresh: loadDashboardStats,
  });

  useEffect(() => {
    let active = true;

    void Promise.all([
      dataService.getAdminDashboardStats(),
      fetchLiveWeeklyTop3(),
    ]).then(([data]) => {
      if (!active) return;
      setStats(data);
      instantCache.setDashboardStats(data);
      setLoading(false);
    });

    // Silent background 30-day RTDB chat auto-cleanup (once per 24h)
    void dataService.runSilent30DayChatCleanup();

    return () => {
      active = false;
    };
  }, []);

  // Peak-based dynamic progress percentages (strictly 0% -> 100% empty track, zero residual dot)
  const activeCount = stats?.total_students ?? 0;
  const effectivePeakActive = Math.max(stats?.peak_students ?? 0, activeCount);
  const activeBarPercent =
    activeCount === 0 || effectivePeakActive === 0
      ? 0
      : Math.min(100, (activeCount / effectivePeakActive) * 100);

  const exitCount = stats?.total_exit_students ?? 0;
  const effectivePeakExit = Math.max(stats?.peak_exit_students ?? 0, exitCount);
  const exitBarPercent =
    exitCount === 0 || effectivePeakExit === 0
      ? 0
      : Math.min(100, (exitCount / effectivePeakExit) * 100);

  return (
    <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] pb-10" {...ptrHandlers}>
      {/* Sticky 56px Header */}
      <header className="sticky top-0 z-20 h-14 px-3 md:px-6 flex items-center justify-between bg-white/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="Open menu"
          className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all"
        >
          <Menu className="w-5 h-5" strokeWidth={1.75} />
        </button>

        <h1 className="text-[17px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
          Dashboard
        </h1>

        <div className="w-10" aria-hidden="true" />
      </header>

      {/* Smooth 60fps Mobile Pull-to-Refresh Indicator */}
      <div
        aria-hidden={!isRefreshing && pullDistance === 0}
        className="flex items-center justify-center overflow-hidden transition-[height,opacity] duration-200 ease-out"
        style={{
          height: isRefreshing || pullDistance > 0 ? `${Math.max(pullDistance, isRefreshing ? 44 : 0)}px` : '0px',
          opacity: isRefreshing ? 1 : progress,
        }}
      >
        <div className="w-8 h-8 rounded-full bg-[#F8F9FA] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-center text-[#2563EB] dark:text-[#3B82F6]">
          <Loader2
            className={`w-4 h-4 ${isRefreshing ? 'animate-spin' : ''}`}
            style={
              isRefreshing
                ? undefined
                : { transform: `rotate(${Math.round(progress * 240)}deg)` }
            }
            strokeWidth={2}
          />
        </div>
      </div>

      <div className="px-4 py-4 space-y-3.5 max-w-3xl mx-auto">
        {loading || !stats ? (
          <>
            <div className="h-24 rounded-2xl skeleton" />
            <div className="grid grid-cols-2 gap-3.5">
              <div className="aspect-square rounded-2xl skeleton" />
              <div className="aspect-square rounded-2xl skeleton" />
            </div>
            <div className="h-24 rounded-2xl skeleton" />
            <div className="grid grid-cols-2 gap-3.5">
              <div className="aspect-square rounded-2xl skeleton" />
              <div className="aspect-square rounded-2xl skeleton" />
            </div>
          </>
        ) : (
          <>
            {/* Row 1: Full-width Card — All Student + Peak-Based Dynamic Progress Bar */}
            <div className="rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  All Student
                </span>
                <span className="text-2xl font-bold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
                  {stats.total_students}
                </span>
              </div>
              <div className="mt-3.5">
                <div className="w-full h-1.5 rounded-full bg-gray-100 dark:bg-zinc-800 overflow-hidden">
                  {activeBarPercent > 0 && (
                    <div
                      className="h-full rounded-full bg-[#10B981] transition-all duration-500"
                      style={{ width: `${activeBarPercent}%` }}
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Row 2: 2-Column Square Cards — Total Subject | Total Class (100% live counts) */}
            <div className="grid grid-cols-2 gap-3.5">
              <div className="aspect-square rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] flex flex-col justify-between">
                <div className="w-10 h-10 rounded-xl bg-blue-500/10 text-[#2563EB] dark:text-[#3B82F6] flex items-center justify-center">
                  <BookOpen className="w-5 h-5" strokeWidth={1.75} />
                </div>
                <div>
                  <p className="text-3xl font-bold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
                    {stats.total_subjects}
                  </p>
                  <p className="text-sm font-medium text-[#64748B] dark:text-[#AAAAAA] mt-1">
                    Total Subject
                  </p>
                </div>
              </div>

              <div className="aspect-square rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] flex flex-col justify-between">
                <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-[#10B981] flex items-center justify-center">
                  <GraduationCap className="w-5 h-5" strokeWidth={1.75} />
                </div>
                <div>
                  <p className="text-3xl font-bold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
                    {stats.total_classes}
                  </p>
                  <p className="text-sm font-medium text-[#64748B] dark:text-[#AAAAAA] mt-1">
                    Total Class
                  </p>
                </div>
              </div>
            </div>

            {/* Row 3: Full-width Card — Total Exit Student + Peak-Based Progress Bar (0 = 100% empty track) */}
            <div className="rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  Total Exit Student
                </span>
                <div className="flex items-baseline gap-2">
                  {stats.total_exit_students === 0 && (
                    <span className="text-xs font-medium text-[#64748B] dark:text-[#AAAAAA]">
                      None
                    </span>
                  )}
                  <span className="text-2xl font-bold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
                    {stats.total_exit_students}
                  </span>
                </div>
              </div>
              <div className="mt-3.5">
                <div className="w-full h-1.5 rounded-full bg-gray-100 dark:bg-zinc-800 overflow-hidden">
                  {exitBarPercent > 0 && (
                    <div
                      className="h-full rounded-full bg-[#EF4444] transition-all duration-500"
                      style={{ width: `${exitBarPercent}%` }}
                    />
                  )}
                </div>
              </div>
            </div>

            {/* Row 4: 2-Column Square Performer Cards — Best Score | Last Week Top (Real students or clean zero-data state) */}
            <div className="grid grid-cols-2 gap-3.5">
              <div className="aspect-square rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] flex flex-col justify-between">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]">
                    Best Score
                  </span>
                  <span className="w-8 h-8 rounded-full bg-amber-500/12 text-[#F59E0B] flex items-center justify-center">
                    <Trophy className="w-4 h-4" strokeWidth={1.75} />
                  </span>
                </div>

                {stats.best_score_student ? (
                  <div className="flex flex-col items-start gap-2.5">
                    <UserAvatarWithBadges
                      uid={stats.best_score_student.uid}
                      src={stats.best_score_student.avatar_url}
                      name={stats.best_score_student.name}
                      size={44}
                    />
                    <p className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1] leading-snug line-clamp-2">
                      {stats.best_score_student.name}
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col items-start gap-2.5">
                    <div className="w-11 h-11 rounded-full bg-zinc-500/10 text-zinc-400 flex items-center justify-center">
                      <User className="w-5 h-5" strokeWidth={1.75} />
                    </div>
                    <p className="text-sm font-medium text-[#64748B] dark:text-[#AAAAAA]">
                      No data yet
                    </p>
                  </div>
                )}
              </div>

              <div className="aspect-square rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] flex flex-col justify-between">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]">
                    Last Week Top
                  </span>
                  <span className="w-8 h-8 rounded-full bg-blue-500/12 text-[#2563EB] dark:text-[#3B82F6] flex items-center justify-center">
                    <Award className="w-4 h-4" strokeWidth={1.75} />
                  </span>
                </div>

                {stats.weekly_top_student ? (
                  <div className="flex flex-col items-start gap-2.5">
                    <UserAvatarWithBadges
                      uid={stats.weekly_top_student.uid}
                      src={stats.weekly_top_student.avatar_url}
                      name={stats.weekly_top_student.name}
                      size={44}
                    />
                    <p className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1] leading-snug line-clamp-2">
                      {stats.weekly_top_student.name}
                    </p>
                  </div>
                ) : (
                  <div className="flex flex-col items-start gap-2.5">
                    <div className="w-11 h-11 rounded-full bg-zinc-500/10 text-zinc-400 flex items-center justify-center">
                      <User className="w-5 h-5" strokeWidth={1.75} />
                    </div>
                    <p className="text-sm font-medium text-[#64748B] dark:text-[#AAAAAA]">
                      No data yet
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Row 5: Live Weekly IST Top 3 (#1, #2, #3 — 0 Firestore Reads via RTDB) */}
            <div className="rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818]">
              <div className="flex items-center justify-between gap-2 mb-3">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-8 h-8 rounded-full bg-amber-500/12 text-[#F59E0B] flex items-center justify-center shrink-0">
                    <Crown className="w-4 h-4" strokeWidth={1.75} />
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] leading-tight">
                      Weekly Top 3
                    </h2>
                    <p className="text-[11px] font-medium tabular-nums text-[#64748B] dark:text-[#AAAAAA]">
                      {weekKey} · IST Live
                    </p>
                  </div>
                </div>
              </div>

              {weeklyTop3List.length > 0 ? (
                <div className="divide-y divide-[#E5E7EB]/80 dark:divide-[#27272A]/80">
                  {weeklyTop3List.slice(0, 3).map((entry, idx) => {
                    const rank = idx + 1;
                    const rankColor =
                      rank === 1
                        ? 'text-amber-600 dark:text-amber-400'
                        : rank === 2
                          ? 'text-slate-500 dark:text-slate-300'
                          : 'text-orange-600 dark:text-orange-400';

                    return (
                      <div
                        key={entry.uid}
                        className="py-2.5 first:pt-1 last:pb-0.5 flex items-center gap-3"
                      >
                        <span className={`w-7 text-xs font-extrabold tabular-nums shrink-0 ${rankColor}`}>
                          #{rank}
                        </span>
                        <UserAvatarWithBadges
                          uid={entry.uid}
                          src={entry.avatar}
                          name={entry.name}
                          size={40}
                        />
                        <p className="flex-1 min-w-0 text-[14px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] truncate">
                          {entry.name}
                        </p>
                        <span className="text-[14px] font-bold tabular-nums text-emerald-600 dark:text-emerald-400 shrink-0">
                          {entry.score}
                        </span>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs font-medium text-[#64748B] dark:text-[#AAAAAA] py-2">
                  No weekly scores recorded yet for {weekKey}.
                </p>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
