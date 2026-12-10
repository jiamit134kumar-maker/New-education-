import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check, X } from 'lucide-react';
import type { StudentProfile, TestReviewLocalRecord } from '../../types';
import { offlineDb } from '../../lib/offlineDb';
import { makeAvatarSvg } from '../../lib/demoData';
import { MathText } from '../../components/MathText';
import { UserAvatarWithBadges } from '../../components/UserAvatarWithBadges';

interface TestReviewPageProps {
  testId: string;
  fallbackTestName: string;
  student: StudentProfile;
  classNameLabel: string;
  onBack: () => void;
}

type ReviewFilter = 'all' | 'wrong' | 'correct';

const OPTION_LABELS: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];

export const TestReviewPage: React.FC<TestReviewPageProps> = ({
  testId,
  fallbackTestName,
  student,
  classNameLabel,
  onBack,
}) => {
  const [review, setReview] = useState<TestReviewLocalRecord | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [filter, setFilter] = useState<ReviewFilter>('all');

  useEffect(() => {
    let active = true;
    void offlineDb
      .getTestReviewLocal(testId)
      .then((rec) => {
        if (!active) return;
        setReview(rec);
        setLoading(false);
      })
      .catch(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [testId]);

  const testTitle = review?.testName || review?.title || fallbackTestName || 'Test Review';
  const displayName = review?.studentName || student.full_name;
  const displayClass = review?.className || classNameLabel;
  const displayScore = review?.score ?? 0;
  const avatarSrc =
    student.avatar_url || makeAvatarSvg(displayName || 'ST', '#2563EB');

  const indexedItems = useMemo(() => {
    const items = Array.isArray(review?.items) ? review.items : [];
    return items.map((item, idx) => ({
      item,
      origIndex: idx,
      isCorrect: item.selectedIndex === item.correctIndex,
    }));
  }, [review?.items]);

  const totalQuestions = review?.totalQuestions ?? indexedItems.length;
  const correctCount =
    review?.correctCount ?? indexedItems.filter((x) => x.isCorrect).length;
  const wrongCount = Math.max(0, indexedItems.length - correctCount);

  const filteredItems = useMemo(() => {
    if (filter === 'wrong') return indexedItems.filter((x) => !x.isCorrect);
    if (filter === 'correct') return indexedItems.filter((x) => x.isCorrect);
    return indexedItems;
  }, [indexedItems, filter]);

  return (
    <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] pb-12">
      {/* Sticky 56px Frosted Header: Left Back Arrow | Center Bold Test Name */}
      <header className="sticky top-0 z-30 h-14 px-3 md:px-6 flex items-center justify-between gap-2 bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to test score"
          className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#1E1E22] active:scale-[0.94] transition-all shrink-0"
        >
          <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
        </button>

        <h1 className="flex-1 text-center text-[15px] md:text-[16px] font-bold tracking-tight font-hindi text-[#0F172A] dark:text-[#F1F1F1] truncate px-2">
          {testTitle}
        </h1>

        <div className="w-10 shrink-0" aria-hidden="true" />
      </header>

      {/* Compact Horizontal Profile Header Strip (Left Avatar | Right Full Name & Total Score • Class) */}
      <div className="w-full border-b border-[#E5E7EB] dark:border-white/10">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center gap-3">
          <UserAvatarWithBadges
            uid={student.uid}
            src={avatarSrc}
            name={displayName}
            size={44}
            imgClassName="ring-1 ring-[#E5E7EB] dark:ring-white/15 bg-[#F8F9FA] dark:bg-[#181818]"
          />
          <div className="min-w-0 flex-1 flex flex-col">
            <p className="text-[15px] font-semibold text-[#0F172A] dark:text-white leading-snug break-words">
              {displayName}
            </p>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="text-sm font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                Total Score: {loading ? '—' : displayScore}
              </span>
              {displayClass && (
                <span className="text-xs font-medium text-[#64748B] dark:text-zinc-400">
                  • {displayClass}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Compact Review Header + 1-Tap Filter Chips (All | Wrong | Correct) */}
      <div className="max-w-2xl mx-auto px-4 pt-3 pb-2.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[14px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
            All Question Review
          </h2>
          {!loading && review && totalQuestions > 0 && (
            <span className="text-xs font-bold tabular-nums px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 shrink-0">
              {correctCount} / {totalQuestions} Correct
            </span>
          )}
        </div>

        {!loading && indexedItems.length > 0 && (
          <div className="flex items-center gap-1.5" role="tablist" aria-label="Filter questions">
            {(
              [
                { id: 'all', label: 'All', count: indexedItems.length },
                { id: 'wrong', label: 'Wrong', count: wrongCount },
                { id: 'correct', label: 'Correct', count: correctCount },
              ] as const
            ).map((chip) => {
              const active = filter === chip.id;
              const activeClass =
                chip.id === 'wrong'
                  ? 'bg-rose-500/20 text-rose-600 dark:text-rose-400 border border-rose-500/40'
                  : chip.id === 'correct'
                    ? 'bg-emerald-500/20 text-emerald-700 dark:text-emerald-400 border border-emerald-500/40'
                    : 'bg-[#0F172A] text-white dark:bg-white dark:text-[#0F0F0F] border border-transparent';
              const idleClass =
                'bg-[#F8F9FA] dark:bg-[#181818] text-[#64748B] dark:text-zinc-400 border border-[#E5E7EB] dark:border-white/10 hover:text-[#0F172A] dark:hover:text-white';

              return (
                <button
                  key={chip.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setFilter(chip.id)}
                  className={`text-xs font-medium px-2.5 py-1 rounded-full tabular-nums transition-colors active:scale-[0.97] ${
                    active ? activeClass : idleClass
                  }`}
                >
                  {chip.label} ({chip.count})
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Sleek, Compact Question-by-Question Review List (100% Local IndexedDB) */}
      <div className="max-w-2xl mx-auto px-4 space-y-2.5">
        {loading ? (
          <div className="space-y-2.5">
            {Array.from({ length: 3 }).map((_, idx) => (
              <div
                key={idx}
                className="rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] p-3.5 space-y-2"
              >
                <div className="h-4 w-4/5 rounded skeleton" />
                <div className="h-9 w-full rounded-lg skeleton" />
                <div className="h-9 w-full rounded-lg skeleton" />
              </div>
            ))}
          </div>
        ) : !review || indexedItems.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#CBD5E1] dark:border-[#2A2A32] bg-[#F8F9FA]/70 dark:bg-[#181818]/70 py-10 px-5 text-center">
            <p className="text-sm font-bold text-[#0F172A] dark:text-[#F1F1F1]">
              Review not stored on this device
            </p>
            <p className="mt-1.5 text-xs leading-relaxed text-[#64748B] dark:text-[#AAAAAA] max-w-xs mx-auto">
              Question-by-question reviews stay private on the phone or browser where you completed the test.
            </p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA]/70 dark:bg-[#181818]/70 py-8 px-4 text-center">
            <p className="text-xs font-semibold text-[#64748B] dark:text-zinc-400">
              {filter === 'wrong'
                ? 'No wrong answers — great job!'
                : 'No correct answers in this test.'}
            </p>
          </div>
        ) : (
          filteredItems.map(({ item, origIndex }) => {
            return (
              <article
                key={item.questionId || origIndex}
                className="rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] p-3.5 space-y-2"
              >
                {/* Compact Question Header & Text */}
                <div className="space-y-0.5">
                  <span className="text-[10.5px] font-bold uppercase tracking-wider text-[#64748B] dark:text-zinc-400 tabular-nums">
                    Question {origIndex + 1}
                  </span>
                  <p className="text-[14.5px] leading-snug font-semibold font-hindi text-[#0F172A] dark:text-white">
                    <MathText text={item.questionText} />
                  </p>
                </div>

                {/* Compact A/B/C/D Options with Emerald Green (Correct ✓) & Rose Red (Wrong ✕) */}
                <div className="space-y-1.5">
                  {item.options.map((optText, optIdx) => {
                    const isCorrectOpt = optIdx === item.correctIndex;
                    const isSelectedOpt = item.selectedIndex === optIdx;
                    const isWrongChosen = isSelectedOpt && !isCorrectOpt;

                    let rowStyle =
                      'bg-[#F8F9FA]/75 dark:bg-[#121215]/80 border border-transparent text-[#64748B] dark:text-[#AAAAAA]';
                    if (isCorrectOpt) {
                      rowStyle =
                        'bg-emerald-500/15 border border-emerald-500/40 text-emerald-700 dark:text-emerald-400';
                    } else if (isWrongChosen) {
                      rowStyle =
                        'bg-rose-500/15 border border-rose-500/40 text-rose-700 dark:text-rose-400';
                    }

                    return (
                      <div
                        key={optIdx}
                        className={`rounded-lg py-2 px-3 flex items-start gap-2 text-[13.5px] leading-snug font-hindi ${rowStyle}`}
                      >
                        <span className="font-bold tabular-nums shrink-0">
                          {OPTION_LABELS[optIdx]}.
                        </span>
                        <span className="flex-1 font-medium">
                          <MathText text={optText} />
                        </span>
                        {isCorrectOpt && (
                          <Check
                            className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600 dark:text-emerald-400"
                            strokeWidth={2.5}
                          />
                        )}
                        {isWrongChosen && (
                          <X
                            className="w-4 h-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400"
                            strokeWidth={2.5}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Subtle Compact Explanation if available */}
                {item.explanation && (
                  <p className="text-[11.5px] leading-relaxed font-hindi text-[#64748B] dark:text-zinc-400 pt-1.5 border-t border-[#E5E7EB]/70 dark:border-[#27272A]/70">
                    <MathText text={item.explanation} />
                  </p>
                )}
              </article>
            );
          })
        )}
      </div>
    </div>
  );
};
