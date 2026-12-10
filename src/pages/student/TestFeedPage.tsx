import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Loader2, Plus, Search, Trophy, User, X } from 'lucide-react';
import type {
  StudentProfile,
  SubjectItem,
  TestFeedCardItem,
  TestLeaderboardEntry,
} from '../../types';
import { instantCache } from '../../lib/instantCache';
import { offlineDb } from '../../lib/offlineDb';
import { testFeedService } from '../../lib/testFeedService';
import {
  getStudentDailyTestCreateCount,
  MAX_DAILY_TESTS_PER_STUDENT,
} from '../../lib/studentAiRouter';
import { TopperCoverflowDeck } from '../../components/TopperCoverflowDeck';
import { TestInfoModal } from '../../components/TestInfoModal';
import { CreateTestModal } from '../../components/CreateTestModal';
import { UserAvatarWithBadges } from '../../components/UserAvatarWithBadges';
import { showStudentStatusBarNotification } from '../../lib/pwaNotifications';

interface TestFeedPageProps {
  student: StudentProfile;
  subjects: SubjectItem[];
  reloadTrigger?: number;
  onStartTest: (testId: string) => void;
  onRedirectToApiSetup: (notice: string) => void;
}

type FilterMenuKey = 'class' | 'subject' | 'lesson' | null;

function formatClassLabel(classId: string): string {
  const m = classId.match(/class[_\s-]*(\d+)/i);
  if (m) return `Class ${m[1]}`;
  return classId.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export const TestFeedPage: React.FC<TestFeedPageProps> = ({
  student,
  subjects,
  reloadTrigger = 0,
  onStartTest,
  onRedirectToApiSetup,
}) => {
  // 0ms synchronous hydration from instantCache
  const [top7, setTop7] = useState<TestLeaderboardEntry[]>(() =>
    instantCache.getTestLeaderboardTop7()
  );
  const [rawFeed, setRawFeed] = useState<TestFeedCardItem[]>(() =>
    instantCache.getTestFeedCards()
  );
  const [playedIds, setPlayedIds] = useState<string[]>(() =>
    instantCache.getPlayedTestIds()
  );
  const [totalStudents, setTotalStudents] = useState<number>(
    () => instantCache.getTotalStudentsCount() ?? 0
  );
  const [weakSubjects, setWeakSubjects] = useState<string[]>([]);
  const [initialLoading, setInitialLoading] = useState<boolean>(
    () => instantCache.getTestFeedCards().length === 0 && instantCache.getTestLeaderboardTop7().length === 0
  );

  // Filters & Smooth Sliding Search
  const [filterClass, setFilterClass] = useState<string>('all');
  const [filterSubject, setFilterSubject] = useState<string>('all');
  const [filterLesson, setFilterLesson] = useState<string>('all');
  const [openFilterMenu, setOpenFilterMenu] = useState<FilterMenuKey>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Modals
  const [selectedTestInfo, setSelectedTestInfo] = useState<TestFeedCardItem | null>(null);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [checkingCreateGate, setCheckingCreateGate] = useState(false);
  const [dailyLimitNotice, setDailyLimitNotice] = useState<string | null>(null);

  // 60fps Pull-to-Refresh state
  const [pullDistance, setPullDistance] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const touchStartYRef = useRef<number | null>(null);
  const knownTestIdsRef = useRef<Set<string> | null>(null);

  const loadFeed = useCallback(async () => {
    const [bundle, weak] = await Promise.all([
      testFeedService.fetchTestFeedBundle(student),
      testFeedService.getLocalWeakSubjects(student),
    ]);

    // Level-1 Zero-Read Notification: detect newly published tests vs previous snapshot
    if (knownTestIdsRef.current !== null) {
      const newlyPublished = bundle.feed.find(
        (card) =>
          !knownTestIdsRef.current!.has(card.id) &&
          card.creator?.uid !== student.uid &&
          !bundle.playedIds.includes(card.id)
      );
      if (newlyPublished) {
        void showStudentStatusBarNotification({
          kind: 'test',
          title: 'New Test Published',
          body: `${newlyPublished.title} • ${newlyPublished.subject}`,
          tag: `test_${newlyPublished.id}`,
          route: '/?tab=test',
        });
      }
    }
    knownTestIdsRef.current = new Set(bundle.feed.map((c) => c.id));

    setTop7(bundle.top7);
    setRawFeed(bundle.feed);
    setPlayedIds(bundle.playedIds);
    setTotalStudents(bundle.totalStudents);
    setWeakSubjects(weak);
    setInitialLoading(false);
  }, [student]);

  useEffect(() => {
    let active = true;
    // Hydrate IndexedDB cache first if instantCache was empty
    void offlineDb.getCachedTestFeed().then((localCards) => {
      if (active && localCards.length > 0 && rawFeed.length === 0) {
        setRawFeed(localCards);
        setInitialLoading(false);
      }
    });
    void loadFeed();
    return () => {
      active = false;
    };
  }, [loadFeed, reloadTrigger]);

  useEffect(() => {
    if (searchOpen) {
      window.setTimeout(() => searchInputRef.current?.focus(), 140);
    }
  }, [searchOpen]);

  // Close open filter popover on outside click
  useEffect(() => {
    if (!openFilterMenu) return;
    const close = () => setOpenFilterMenu(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [openFilterMenu]);

  const handlePullRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await loadFeed();
    } finally {
      setRefreshing(false);
      setPullDistance(0);
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (window.scrollY <= 2 && !refreshing) {
      touchStartYRef.current = e.touches[0].clientY;
    } else {
      touchStartYRef.current = null;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (touchStartYRef.current === null || refreshing) return;
    const delta = e.touches[0].clientY - touchStartYRef.current;
    if (delta > 0 && window.scrollY <= 2) {
      setPullDistance(Math.min(72, Math.round(delta * 0.45)));
    } else {
      setPullDistance(0);
    }
  };

  const handleTouchEnd = () => {
    if (pullDistance >= 48) {
      void handlePullRefresh();
    } else {
      setPullDistance(0);
    }
    touchStartYRef.current = null;
  };

  // Dynamic filter dropdown options derived from the 7-day in-memory feed (0 extra DB reads!)
  const classOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of rawFeed) {
      if (c.className) set.add(c.className);
    }
    return Array.from(set).sort();
  }, [rawFeed]);

  const subjectOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of rawFeed) {
      if (filterClass !== 'all' && c.className !== filterClass) continue;
      if (c.subject) set.add(c.subject);
    }
    return Array.from(set).sort();
  }, [rawFeed, filterClass]);

  const lessonOptions = useMemo(() => {
    const set = new Set<string>();
    for (const c of rawFeed) {
      if (filterClass !== 'all' && c.className !== filterClass) continue;
      if (filterSubject !== 'all' && c.subject !== filterSubject) continue;
      if (c.lesson) set.add(c.lesson);
    }
    return Array.from(set).sort();
  }, [rawFeed, filterClass, filterSubject]);

  const playedSet = useMemo(() => new Set(playedIds), [playedIds]);

  // Client-side YouTube-Style Interest Algorithm + live filter & search match boosting
  const displayedCards = useMemo(() => {
    const ranked = testFeedService.rankTestFeedForStudent({
      cards: rawFeed,
      student,
      playedIds,
      weakSubjects,
    });

    const filtered = ranked.filter((card) => {
      if (filterClass !== 'all' && card.className !== filterClass) return false;
      if (filterSubject !== 'all' && card.subject !== filterSubject) return false;
      if (filterLesson !== 'all' && card.lesson !== filterLesson) return false;
      return true;
    });

    const q = searchQuery.trim().toLowerCase();
    if (!q) return filtered;

    const scoredMatches: Array<{ card: TestFeedCardItem; matchScore: number }> = [];
    for (const card of filtered) {
      const title = card.title.toLowerCase();
      const subj = card.subject.toLowerCase();
      const cls = card.className.toLowerCase();
      const lesson = (card.lesson || '').toLowerCase();
      const desc = (card.description || '').toLowerCase();

      let score = 0;
      if (title.startsWith(q)) score += 100;
      else if (title.includes(q)) score += 70;
      if (lesson.includes(q)) score += 55;
      if (subj.includes(q)) score += 45;
      if (cls.includes(q)) score += 35;
      if (desc.includes(q)) score += 20;

      if (score > 0) {
        scoredMatches.push({ card, matchScore: score });
      }
    }

    return scoredMatches
      .sort((a, b) => b.matchScore - a.matchScore)
      .map((item) => item.card);
  }, [
    rawFeed,
    student,
    playedIds,
    weakSubjects,
    filterClass,
    filterSubject,
    filterLesson,
    searchQuery,
  ]);

  const studentClassLabel = useMemo(() => formatClassLabel(student.class_id), [student.class_id]);

  return (
    <div
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] pb-24 md:pb-12"
    >
      {/* 60fps Pull-to-Refresh Indicator */}
      {(pullDistance > 8 || refreshing) && (
        <div
          style={{ height: refreshing ? 44 : pullDistance }}
          className="flex items-center justify-center overflow-hidden transition-[height] duration-200"
        >
          <Loader2
            className={`w-5 h-5 text-[#2563EB] dark:text-[#3B82F6] ${
              refreshing ? 'animate-spin' : ''
            }`}
            strokeWidth={2}
          />
        </div>
      )}

      {/* A. Top Hero — Interactive 7-Card Fanned Coverflow Topper Deck (NO Standard Top Header!) */}
      <TopperCoverflowDeck entries={top7} />

      {/* B. "Create a New Test" Row + Full-Width Hairline Divider */}
      <div className="max-w-3xl mx-auto px-4 pt-2.5 pb-3 flex items-center justify-between">
        <span className="text-[15px] font-semibold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
          Create a New Test
        </span>
        <button
          type="button"
          disabled={checkingCreateGate}
          onClick={() => {
            if (checkingCreateGate) return;
            setCheckingCreateGate(true);
            void (async () => {
              try {
                // Check 1 — Student has at least 1 local BYOK API key?
                const keys = await offlineDb.getStudentApiKeys();
                if (keys.length === 0) {
                  onRedirectToApiSetup('Add your free API key first to create a test');
                  return;
                }
                // Check 2 — Daily 3-Test Creation Limit per student UID (Playing stays UNLIMITED!)
                const createdToday = await getStudentDailyTestCreateCount(student.uid);
                if (createdToday >= MAX_DAILY_TESTS_PER_STUDENT) {
                  setDailyLimitNotice(
                    `Daily limit reached (${MAX_DAILY_TESTS_PER_STUDENT}/${MAX_DAILY_TESTS_PER_STUDENT} tests created today). You can still play unlimited tests!`
                  );
                  return;
                }
                setCreateModalOpen(true);
              } finally {
                setCheckingCreateGate(false);
              }
            })();
          }}
          aria-label="Create a new test"
          className="w-9 h-9 rounded-full bg-[#2563EB] hover:bg-blue-700 disabled:opacity-65 text-white flex items-center justify-center shadow-sm active:scale-[0.95] transition-all"
        >
          {checkingCreateGate ? (
            <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
          ) : (
            <Plus className="w-5 h-5" strokeWidth={2} />
          )}
        </button>
      </div>

      <div className="w-full border-b border-[#E5E7EB] dark:border-[#27272A]" />

      {/* C. Filter & Smooth Sliding Search Bar */}
      <div className="max-w-3xl mx-auto px-4 py-2.5 relative">
        <div className="flex items-center justify-between gap-2 relative min-h-[36px]">
          {/* Scrollable Filter Chips */}
          <div
            className={`flex items-center gap-2 overflow-x-auto no-scrollbar transition-opacity duration-200 ${
              searchOpen ? 'opacity-0 pointer-events-none' : 'opacity-100'
            }`}
          >
            {/* Class Filter Pill */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpenFilterMenu((prev) => (prev === 'class' ? null : 'class'));
              }}
              className={`h-8 px-3 rounded-full border text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                filterClass !== 'all'
                  ? 'border-blue-500/60 bg-blue-600/10 text-blue-600 dark:text-blue-400'
                  : 'border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] text-[#0F172A] dark:text-[#F1F1F1]'
              }`}
            >
              <span>{filterClass === 'all' ? 'Class' : filterClass}</span>
              <ChevronDown className="w-3.5 h-3.5 opacity-70" strokeWidth={1.75} />
            </button>

            {/* Subject Filter Pill */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpenFilterMenu((prev) => (prev === 'subject' ? null : 'subject'));
              }}
              className={`h-8 px-3 rounded-full border text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors ${
                filterSubject !== 'all'
                  ? 'border-blue-500/60 bg-blue-600/10 text-blue-600 dark:text-blue-400'
                  : 'border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] text-[#0F172A] dark:text-[#F1F1F1]'
              }`}
            >
              <span>{filterSubject === 'all' ? 'Sub' : filterSubject}</span>
              <ChevronDown className="w-3.5 h-3.5 opacity-70" strokeWidth={1.75} />
            </button>

            {/* Lesson Filter Pill */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setOpenFilterMenu((prev) => (prev === 'lesson' ? null : 'lesson'));
              }}
              className={`h-8 px-3 rounded-full border text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 max-w-[140px] transition-colors ${
                filterLesson !== 'all'
                  ? 'border-blue-500/60 bg-blue-600/10 text-blue-600 dark:text-blue-400'
                  : 'border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] text-[#0F172A] dark:text-[#F1F1F1]'
              }`}
            >
              <span className="truncate">{filterLesson === 'all' ? 'Lesson' : filterLesson}</span>
              <ChevronDown className="w-3.5 h-3.5 opacity-70 shrink-0" strokeWidth={1.75} />
            </button>
          </div>

          {/* Right Search Icon Button */}
          <button
            type="button"
            onClick={() => {
              setOpenFilterMenu(null);
              setSearchOpen(true);
            }}
            aria-label="Search tests"
            className={`w-[34px] h-[34px] shrink-0 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#181818] active:scale-[0.94] transition-all ${
              searchOpen ? 'opacity-0 pointer-events-none' : 'opacity-100'
            }`}
          >
            <Search className="w-[18px] h-[18px]" strokeWidth={1.75} />
          </button>

          {/* Smooth Sliding Inline Full-Width Search Input */}
          <div
            className={`absolute inset-y-0 right-0 flex items-center transition-all duration-300 ease-out overflow-hidden ${
              searchOpen ? 'w-full opacity-100' : 'w-0 opacity-0 pointer-events-none'
            }`}
          >
            <div className="w-full h-9 rounded-full border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-3.5 flex items-center gap-2 focus-within:border-[#2563EB]">
              <Search className="w-4 h-4 text-[#64748B] dark:text-[#AAAAAA] shrink-0" strokeWidth={1.75} />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search lesson, topic, subject, class..."
                className="flex-1 bg-transparent text-sm text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none min-w-0"
              />
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSearchOpen(false);
                }}
                aria-label="Close search"
                className="w-6 h-6 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-black/5 dark:hover:bg-white/10 shrink-0"
              >
                <X className="w-3.5 h-3.5" strokeWidth={2} />
              </button>
            </div>
          </div>
        </div>

        {/* Clean Dropdown Popover for Active Filter Pill */}
        {openFilterMenu && !searchOpen && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute left-4 right-4 top-[50px] z-30 max-w-xs rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] shadow-xl p-1.5 max-h-60 overflow-y-auto animate-fade-in"
          >
            {openFilterMenu === 'class' && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setFilterClass('all');
                    setFilterSubject('all');
                    setFilterLesson('all');
                    setOpenFilterMenu(null);
                  }}
                  className={`w-full px-3 py-2 rounded-xl text-left text-xs font-semibold flex items-center justify-between ${
                    filterClass === 'all'
                      ? 'bg-blue-600/10 text-blue-600 dark:text-blue-400'
                      : 'text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]'
                  }`}
                >
                  <span>All Classes</span>
                  {filterClass === 'all' && <Check className="w-3.5 h-3.5" strokeWidth={2} />}
                </button>
                {classOptions.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => {
                      setFilterClass(opt);
                      setFilterSubject('all');
                      setFilterLesson('all');
                      setOpenFilterMenu(null);
                    }}
                    className={`w-full px-3 py-2 rounded-xl text-left text-xs font-medium flex items-center justify-between ${
                      filterClass === opt
                        ? 'bg-blue-600/10 text-blue-600 dark:text-blue-400 font-semibold'
                        : 'text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]'
                    }`}
                  >
                    <span>{opt}</span>
                    {filterClass === opt && <Check className="w-3.5 h-3.5" strokeWidth={2} />}
                  </button>
                ))}
              </>
            )}

            {openFilterMenu === 'subject' && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setFilterSubject('all');
                    setFilterLesson('all');
                    setOpenFilterMenu(null);
                  }}
                  className={`w-full px-3 py-2 rounded-xl text-left text-xs font-semibold flex items-center justify-between ${
                    filterSubject === 'all'
                      ? 'bg-blue-600/10 text-blue-600 dark:text-blue-400'
                      : 'text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]'
                  }`}
                >
                  <span>All Subjects</span>
                  {filterSubject === 'all' && <Check className="w-3.5 h-3.5" strokeWidth={2} />}
                </button>
                {subjectOptions.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => {
                      setFilterSubject(opt);
                      setFilterLesson('all');
                      setOpenFilterMenu(null);
                    }}
                    className={`w-full px-3 py-2 rounded-xl text-left text-xs font-medium flex items-center justify-between ${
                      filterSubject === opt
                        ? 'bg-blue-600/10 text-blue-600 dark:text-blue-400 font-semibold'
                        : 'text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]'
                    }`}
                  >
                    <span>{opt}</span>
                    {filterSubject === opt && <Check className="w-3.5 h-3.5" strokeWidth={2} />}
                  </button>
                ))}
              </>
            )}

            {openFilterMenu === 'lesson' && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setFilterLesson('all');
                    setOpenFilterMenu(null);
                  }}
                  className={`w-full px-3 py-2 rounded-xl text-left text-xs font-semibold flex items-center justify-between ${
                    filterLesson === 'all'
                      ? 'bg-blue-600/10 text-blue-600 dark:text-blue-400'
                      : 'text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]'
                  }`}
                >
                  <span>All Lessons</span>
                  {filterLesson === 'all' && <Check className="w-3.5 h-3.5" strokeWidth={2} />}
                </button>
                {lessonOptions.length === 0 ? (
                  <p className="px-3 py-2 text-xs text-[#64748B] dark:text-[#AAAAAA]">
                    No lessons available
                  </p>
                ) : (
                  lessonOptions.map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => {
                        setFilterLesson(opt);
                        setOpenFilterMenu(null);
                      }}
                      className={`w-full px-3 py-2 rounded-xl text-left text-xs font-medium flex items-center justify-between gap-2 ${
                        filterLesson === opt
                          ? 'bg-blue-600/10 text-blue-600 dark:text-blue-400 font-semibold'
                          : 'text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]'
                      }`}
                    >
                      <span className="truncate">{opt}</span>
                      {filterLesson === opt && (
                        <Check className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
                      )}
                    </button>
                  ))
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* D. 7-Day Algorithm-Ranked Test Feed Cards */}
      <div className="max-w-3xl mx-auto px-4 pt-1.5 space-y-3.5">
        {initialLoading ? (
          <div className="space-y-3.5">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div
                key={idx}
                className="rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] space-y-3"
              >
                <div className="flex items-center justify-between">
                  <div className="h-5 w-44 rounded skeleton" />
                  <div className="h-4 w-12 rounded skeleton" />
                </div>
                <div className="h-16 w-full rounded-xl skeleton" />
                <div className="h-2 w-full rounded-full skeleton" />
              </div>
            ))}
          </div>
        ) : displayedCards.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[#CBD5E1] dark:border-[#27272A] bg-[#F8F9FA]/60 dark:bg-[#181818]/60 py-14 px-6 text-center">
            <p className="text-sm font-bold text-[#0F172A] dark:text-[#F1F1F1]">
              {searchQuery || filterClass !== 'all' || filterSubject !== 'all' || filterLesson !== 'all'
                ? 'No matching tests found'
                : 'No active tests in the last 7 days'}
            </p>
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#AAAAAA]">
              Tap + above to create a custom adaptive test in seconds.
            </p>
          </div>
        ) : (
          displayedCards.map((card) => {
            const isPlayed = playedSet.has(card.id);
            const denominator = Math.max(totalStudents, card.uniquePlayedCount, 1);
            const fillPct =
              card.uniquePlayedCount > 0
                ? Math.max(2, Math.min(100, Math.round((card.uniquePlayedCount / denominator) * 100)))
                : 0;

            const rank1 = card.top3.find((t) => t.rank === 1) || card.top3[0] || null;
            const rank2 = card.top3.find((t) => t.rank === 2) || card.top3[1] || null;
            const rank3 = card.top3.find((t) => t.rank === 3) || card.top3[2] || null;

            return (
              <article
                key={card.id}
                role="button"
                tabIndex={0}
                onClick={() => {
                  if (isPlayed) {
                    onStartTest(card.id);
                  } else {
                    setSelectedTestInfo(card);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    if (isPlayed) {
                      onStartTest(card.id);
                    } else {
                      setSelectedTestInfo(card);
                    }
                  }
                }}
                className="rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] space-y-3 cursor-pointer hover:border-blue-500/40 active:scale-[0.99] transition-all"
              >
                {/* ROW 1 — Topic Name + Played Pill | Question Count */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <h3 className="text-[15px] md:text-[16px] font-bold tracking-tight font-hindi text-[#0F172A] dark:text-[#F1F1F1] truncate">
                      {card.title}
                    </h3>
                    {isPlayed && (
                      <span className="shrink-0 text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                        ✓ Played
                      </span>
                    )}
                  </div>
                  <span className="text-sm font-bold tabular-nums text-blue-600 dark:text-blue-400 shrink-0">
                    {card.totalQuestions} Qs
                  </span>
                </div>

                {/* ROW 2 — Split Metadata Left (~36%) + ALWAYS 3-Card Static Mini Podium Right (~64%) */}
                <div className="flex items-center justify-between gap-2.5">
                  <div className="w-[36%] min-w-0 flex flex-col justify-center space-y-1">
                    <p className="text-xs font-semibold text-[#0F172A]/90 dark:text-[#F1F1F1]/90 truncate">
                      Sub - {card.subject}
                    </p>
                    <p className="text-xs font-medium text-[#64748B] dark:text-[#AAAAAA] truncate">
                      Class - {card.className.replace(/^Class\s*/i, '') || card.className}
                    </p>
                  </div>

                  <div className="w-[64%] min-w-0">
                    <div className="grid grid-cols-3 gap-1.5 items-end">
                      {/* Left: #2 */}
                      <div className="rounded-xl p-1.5 min-h-[78px] border border-[#E5E7EB] dark:border-[#2A2A32] bg-[#F8F9FA]/85 dark:bg-[#121212]/80 flex flex-col items-center justify-between text-center min-w-0">
                        <span className="text-[9px] font-bold text-slate-500 dark:text-slate-300 tabular-nums">
                          #2
                        </span>
                        {rank2 ? (
                          <>
                            <UserAvatarWithBadges
                              uid={rank2.uid}
                              src={rank2.avatarUrl}
                              name={rank2.name}
                              size="xs"
                              className="mt-1"
                            />
                            <span className="mt-1 text-[10px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] truncate w-full">
                              {rank2.name.split(' ')[0]}
                            </span>
                            <span className="text-[10px] font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                              {rank2.score}
                            </span>
                          </>
                        ) : (
                          <>
                            <div className="w-6 h-6 rounded-full bg-[#E5E7EB]/70 dark:bg-[#23232A] text-[#94A3B8] dark:text-[#71717A] flex items-center justify-center mt-1">
                              <User className="w-3 h-3" strokeWidth={1.75} />
                            </div>
                            <span className="mt-1 text-[9.5px] font-medium leading-tight text-[#64748B] dark:text-[#8E8E98] line-clamp-2">
                              Waiting Winner
                            </span>
                          </>
                        )}
                      </div>

                      {/* Center: #1 (slightly taller with subtle gold border) */}
                      <div className="rounded-xl px-1.5 pt-2 pb-1.5 min-h-[84px] border border-amber-500/45 bg-[#F8F9FA] dark:bg-[#141418] flex flex-col items-center justify-between text-center min-w-0">
                        <span className="text-[9px] font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                          #1
                        </span>
                        {rank1 ? (
                          <>
                            <UserAvatarWithBadges
                              uid={rank1.uid}
                              src={rank1.avatarUrl}
                              name={rank1.name}
                              size="xs"
                              className="mt-1"
                              imgClassName="ring-1 ring-amber-500/45"
                            />
                            <span className="mt-1 text-[10px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] truncate w-full">
                              {rank1.name.split(' ')[0]}
                            </span>
                            <span className="text-[10px] font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                              {rank1.score}
                            </span>
                          </>
                        ) : (
                          <>
                            <div className="w-6 h-6 rounded-full bg-amber-500/12 text-amber-500/80 flex items-center justify-center mt-1">
                              <Trophy className="w-3 h-3" strokeWidth={1.75} />
                            </div>
                            <span className="mt-1 text-[9.5px] font-medium leading-tight text-[#64748B] dark:text-[#8E8E98] line-clamp-2">
                              Waiting Winner
                            </span>
                          </>
                        )}
                      </div>

                      {/* Right: #3 */}
                      <div className="rounded-xl p-1.5 min-h-[78px] border border-[#E5E7EB] dark:border-[#2A2A32] bg-[#F8F9FA]/85 dark:bg-[#121212]/80 flex flex-col items-center justify-between text-center min-w-0">
                        <span className="text-[9px] font-bold text-orange-600 dark:text-orange-400 tabular-nums">
                          #3
                        </span>
                        {rank3 ? (
                          <>
                            <UserAvatarWithBadges
                              uid={rank3.uid}
                              src={rank3.avatarUrl}
                              name={rank3.name}
                              size="xs"
                              className="mt-1"
                            />
                            <span className="mt-1 text-[10px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] truncate w-full">
                              {rank3.name.split(' ')[0]}
                            </span>
                            <span className="text-[10px] font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                              {rank3.score}
                            </span>
                          </>
                        ) : (
                          <>
                            <div className="w-6 h-6 rounded-full bg-[#E5E7EB]/70 dark:bg-[#23232A] text-[#94A3B8] dark:text-[#71717A] flex items-center justify-center mt-1">
                              <User className="w-3 h-3" strokeWidth={1.75} />
                            </div>
                            <span className="mt-1 text-[9.5px] font-medium leading-tight text-[#64748B] dark:text-[#8E8E98] line-clamp-2">
                              Waiting Winner
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>

                {/* ROW 3 — Full-Width Participation Progress Bar (0% completely empty with ZERO residual dot!) */}
                <div className="pt-0.5 space-y-1">
                  <div className="w-full h-[5px] rounded-full bg-gray-200 dark:bg-zinc-800 overflow-hidden">
                    {fillPct > 0 && (
                      <div
                        className="h-full rounded-full bg-[#2563EB] dark:bg-[#3B82F6] transition-all duration-500"
                        style={{ width: `${fillPct}%` }}
                      />
                    )}
                  </div>
                  <div className="flex justify-end">
                    <span className="text-[10px] font-medium tabular-nums text-[#64748B] dark:text-[#AAAAAA]">
                      {card.uniquePlayedCount} / {denominator} played
                    </span>
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>

      {/* Test Information Popup (0ms, 0 extra reads) */}
      <TestInfoModal
        test={selectedTestInfo}
        onClose={() => setSelectedTestInfo(null)}
        onStartTest={(testId) => {
          setSelectedTestInfo(null);
          onStartTest(testId);
        }}
      />

      {/* Full-Screen "Create a New Test" AI Studio */}
      <CreateTestModal
        isOpen={createModalOpen}
        student={student}
        classNameLabel={studentClassLabel}
        subjects={subjects}
        onClose={() => setCreateModalOpen(false)}
        onTestCreated={(newCard) => {
          setRawFeed((prev) => [newCard, ...prev.filter((c) => c.id !== newCard.id)]);
        }}
        onStartTest={(newTestId) => {
          setCreateModalOpen(false);
          onStartTest(newTestId);
        }}
      />

      {/* Daily 3-Test Creation Limit Notice Modal */}
      {dailyLimitNotice && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setDailyLimitNotice(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[90%] max-w-[340px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 shadow-2xl animate-scale-in"
          >
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                Daily Limit Reached
              </h2>
              <button
                type="button"
                onClick={() => setDailyLimitNotice(null)}
                aria-label="Close notice"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>
            <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] leading-relaxed">
              {dailyLimitNotice}
            </p>
            <button
              type="button"
              onClick={() => setDailyLimitNotice(null)}
              className="mt-4 w-full h-10 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold active:scale-[0.98] transition-all"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
