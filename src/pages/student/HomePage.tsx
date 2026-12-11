import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, Minus, TrendingDown, TrendingUp } from 'lucide-react';
import type { LiveBanner, PromoBanner, StudentProfile, SubjectItem } from '../../types';
import { SubjectIcon } from '../../components/Icons';
import { MainBannerCard } from '../../components/MainBannerCard';
import { usePullToRefresh } from '../../hooks/usePullToRefresh';
import { getTodayIST, isSubjectActiveTodayIST } from '../../lib/demoData';

interface HomePageProps {
  banner: LiveBanner;
  promoBanners?: PromoBanner[];
  student: StudentProfile | null;
  subjects: SubjectItem[];
  loadingSubjects: boolean;
  onOpenAuthGate: () => void;
  onSelectSubject: (subject: SubjectItem) => void;
  onRefreshHome?: () => Promise<void>;
}

function getSafeExternalUrl(raw?: string): string | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

export const HomePage: React.FC<HomePageProps> = ({
  banner,
  promoBanners = [],
  student,
  subjects,
  loadingSubjects,
  onOpenAuthGate,
  onSelectSubject,
  onRefreshHome,
}) => {
  const [failedBannerIds, setFailedBannerIds] = useState<Set<string>>(() => new Set());
  const markBannerFailed = useCallback((id: string) => {
    setFailedBannerIds((prev) => {
      if (prev.has(id)) return prev;
      const next = new Set(prev);
      next.add(id);
      return next;
    });
  }, []);

  useEffect(() => {
    const handleOnline = () => {
      setFailedBannerIds((prev) => (prev.size > 0 ? new Set() : prev));
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, []);

  const validPromoBanners = useMemo(
    () =>
      promoBanners.filter((pb) => {
        if (!pb?.id || failedBannerIds.has(pb.id)) return false;
        const url = typeof pb.image_url === 'string' ? pb.image_url.trim() : '';
        return (
          url.length > 0 &&
          (url.startsWith('https://') ||
            url.startsWith('http://') ||
            url.startsWith('data:image/') ||
            url.startsWith('/'))
        );
      }),
    [promoBanners, failedBannerIds]
  );

  const totalSlides = 1 + validPromoBanners.length;
  const [activeSlide, setActiveSlide] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [todayIST, setTodayIST] = useState<string>(() => getTodayIST());
  const touchStartXRef = useRef<number | null>(null);

  // Pure local midnight-IST auto-flip (0 Firestore reads) so cards flip to "• No" at 12:00 AM IST
  useEffect(() => {
    const syncTodayIST = () => {
      const next = getTodayIST();
      setTodayIST((prev) => (prev === next ? prev : next));
    };
    const intervalId = window.setInterval(syncTodayIST, 30_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncTodayIST();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const { pullDistance, isRefreshing, progress, handlers: ptrHandlers } = usePullToRefresh({
    onRefresh: onRefreshHome,
  });

  useEffect(() => {
    if (activeSlide >= totalSlides) {
      setActiveSlide(0);
    }
  }, [activeSlide, totalSlides]);

  // Smooth 5-second auto-advance (pauses on hover/touch; disabled when 0 promo banners)
  useEffect(() => {
    if (totalSlides < 2 || isPaused) return;
    const timer = window.setInterval(() => {
      setActiveSlide((prev) => (prev + 1) % totalSlides);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [totalSlides, isPaused]);

  const handleCarouselTouchStart = (e: React.TouchEvent) => {
    setIsPaused(true);
    touchStartXRef.current = e.touches[0]?.clientX ?? null;
  };

  const handleCarouselTouchEnd = (e: React.TouchEvent) => {
    const startX = touchStartXRef.current;
    const endX = e.changedTouches[0]?.clientX ?? null;
    touchStartXRef.current = null;
    setIsPaused(false);

    if (startX === null || endX === null || totalSlides < 2) return;
    const delta = endX - startX;
    if (Math.abs(delta) < 40) return;
    if (delta < 0) {
      setActiveSlide((prev) => (prev + 1) % totalSlides);
    } else {
      setActiveSlide((prev) => (prev - 1 + totalSlides) % totalSlides);
    }
  };

  // Real 3-state progress trend (strictly visual, neutral flat when no activity data yet)
  const effectiveTrend: 'up' | 'down' | 'flat' =
    !student ||
    student.progress_trend === 'flat' ||
    (student.progress_trend === 'up' && student.progress_score <= 0 && student.weekly_score <= 0)
      ? 'flat'
      : student.progress_trend;

  return (
    <div className="min-h-screen pb-24 md:pb-10" {...ptrHandlers}>
      {/* Sticky 56px High-Opacity Frosted Header (prevents bright banner color bleed) */}
      <header className="sticky top-0 z-20 pt-safe bg-white/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <div className="h-14 px-4 md:px-6 flex items-center justify-between">
        <span className="text-[19px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate md:hidden">
          {banner.site_name}
        </span>
        <span className="hidden md:inline text-[18px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
          Home
        </span>

        {student ? (
          /* Strictly visual 3-state Progress Trend Indicator — NO click handler, NO mini popup */
          <div
            aria-label={
              effectiveTrend === 'up'
                ? 'Progress trending up'
                : effectiveTrend === 'down'
                  ? 'Progress trending down'
                  : 'No progress trend yet'
            }
            className={`w-9 h-9 rounded-full flex items-center justify-center select-none ${
              effectiveTrend === 'up'
                ? 'bg-emerald-500/15 text-emerald-500'
                : effectiveTrend === 'down'
                  ? 'bg-rose-500/15 text-rose-500'
                  : 'bg-zinc-500/15 text-zinc-400'
            }`}
          >
            {effectiveTrend === 'up' ? (
              <TrendingUp className="w-[19px] h-[19px]" strokeWidth={2} />
            ) : effectiveTrend === 'down' ? (
              <TrendingDown className="w-[19px] h-[19px]" strokeWidth={2} />
            ) : (
              <Minus className="w-[19px] h-[19px]" strokeWidth={2.25} />
            )}
          </div>
        ) : (
          <button
            type="button"
            onClick={onOpenAuthGate}
            className="text-xs font-semibold px-3.5 py-2 min-h-[36px] rounded-full bg-[#0F172A] text-white dark:bg-white dark:text-[#0F0F0F] active:scale-[0.97] transition-all duration-150 whitespace-nowrap shrink-0"
          >
            Register / Sign In
          </button>
        )}
        </div>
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

      <div className="max-w-4xl mx-auto">
        {/* Full-Width Live Coaching Banner / Touch-Swipeable Carousel (RTDB) */}
        <section
          className="mx-4 md:mx-6 mt-3"
          onMouseEnter={() => setIsPaused(true)}
          onMouseLeave={() => setIsPaused(false)}
          onTouchStart={handleCarouselTouchStart}
          onTouchEnd={handleCarouselTouchEnd}
        >
          {totalSlides === 1 ? (
            <MainBannerCard banner={banner} />
          ) : (
            <>
              <div className="overflow-hidden rounded-2xl">
                <div
                  className="flex transition-transform duration-500 ease-out"
                  style={{ transform: `translateX(-${activeSlide * 100}%)` }}
                >
                  {/* Slide 1: ALWAYS live Main Banner */}
                  <div className="w-full shrink-0">
                    <MainBannerCard banner={banner} className="h-full" />
                  </div>

                  {/* Slides 2+: Promo Image Banners (16:9 + object-top prevents awkward cropping) */}
                  {validPromoBanners.map((pb) => {
                    const safeHref = getSafeExternalUrl(pb.link_url);
                    const imgEl = (
                      <div className="w-full aspect-[16/9] rounded-2xl overflow-hidden border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818]">
                        <img
                          src={pb.image_url}
                          alt="Coaching announcement banner"
                          loading="lazy"
                          decoding="async"
                          onError={() => markBannerFailed(pb.id)}
                          className="w-full h-full object-cover object-top"
                        />
                      </div>
                    );

                    return (
                      <div key={pb.id} className="w-full shrink-0">
                        {safeHref ? (
                          <a
                            href={safeHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block w-full active:scale-[0.99] transition-transform"
                          >
                            {imgEl}
                          </a>
                        ) : (
                          imgEl
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Minimal Centered Indicator Dots (ONLY when 2+ slides exist) */}
              <div className="mt-2.5 flex items-center justify-center gap-1.5">
                {Array.from({ length: totalSlides }).map((_, idx) => (
                  <button
                    key={idx}
                    type="button"
                    aria-label={`Go to slide ${idx + 1}`}
                    onClick={() => setActiveSlide(idx)}
                    className={`h-1.5 rounded-full transition-all duration-300 ${
                      activeSlide === idx
                        ? 'w-5 bg-[#2563EB] dark:bg-[#3B82F6]'
                        : 'w-1.5 bg-[#CBD5E1] dark:bg-zinc-700'
                    }`}
                  />
                ))}
              </div>
            </>
          )}
        </section>

        {/* Subject Cards Grid (2-col mobile, 3/4-col desktop, strict class isolation) */}
        <section className="px-4 md:px-6 mt-4 grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5">
          {loadingSubjects
            ? Array.from({ length: 4 }).map((_, idx) => (
                <div
                  key={idx}
                  className="aspect-square rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] p-4 flex flex-col justify-between bg-[#FFFFFF] dark:bg-[#181818]"
                >
                  <div className="w-11 h-11 rounded-xl skeleton" />
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="h-4 w-20 rounded-md skeleton" />
                      <div className="h-3.5 w-9 rounded-md skeleton" />
                    </div>
                    <div className="h-3 w-28 rounded-md skeleton" />
                  </div>
                </div>
              ))
            : subjects.map((subject) => {
                const isActiveToday = isSubjectActiveTodayIST(subject, todayIST);
                const topicCaption = isActiveToday
                  ? subject.today_topic?.trim() || 'Notes available'
                  : 'No class today';

                return (
                  <button
                    key={subject.id}
                    type="button"
                    onClick={() => onSelectSubject(subject)}
                    className="aspect-square rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] hover:border-blue-500/40 dark:hover:border-blue-400/40 active:scale-[0.98] transition-all duration-150 flex flex-col justify-between text-left relative"
                  >
                    {/* Top Row: Accent-tinted Subject Icon + tiny NEW indicator dot (strictly today IST live content) */}
                    <div className="flex items-start justify-between w-full">
                      <div
                        className="w-11 h-11 rounded-xl flex items-center justify-center"
                        style={{ backgroundColor: `${subject.accent_color}18` }}
                      >
                        <SubjectIcon
                          iconKey={subject.icon_key}
                          color={subject.accent_color}
                          className="w-5 h-5"
                        />
                      </div>
                      {isActiveToday && (
                        <span
                          title="New note available"
                          className="inline-flex items-center gap-1 text-[10px] font-bold tracking-tight text-[#2563EB] dark:text-[#3B82F6]"
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-[#2563EB] dark:bg-[#3B82F6]" />
                          NEW
                        </span>
                      )}
                    </div>

                    {/* Bottom Area: Subject Name + Status on ONE line, Today's Topic directly beneath */}
                    <div className="w-full min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <h2 className="text-[15px] sm:text-[16px] font-semibold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate">
                          {subject.name}
                        </h2>
                        <span className="inline-flex items-center gap-1 text-xs font-semibold shrink-0">
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              isActiveToday
                                ? 'bg-[#10B981]'
                                : 'bg-[#94A3B8] dark:bg-[#64748B]'
                            }`}
                          />
                          <span
                            className={
                              isActiveToday
                                ? 'text-[#10B981]'
                                : 'text-[#64748B] dark:text-[#AAAAAA]'
                            }
                          >
                            {isActiveToday ? 'Yes' : 'No'}
                          </span>
                        </span>
                      </div>

                      <p
                        className={`mt-1.5 text-xs truncate font-hindi ${
                          isActiveToday
                            ? 'text-[#64748B] dark:text-[#AAAAAA]'
                            : 'text-[#94A3B8] dark:text-zinc-500'
                        }`}
                      >
                        {topicCaption}
                      </p>
                    </div>
                  </button>
                );
              })}
        </section>
      </div>
    </div>
  );
};
