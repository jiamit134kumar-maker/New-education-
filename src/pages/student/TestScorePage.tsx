import React, { useEffect, useMemo, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import type {
  StudentProfile,
  TestFeedCardItem,
  TestLeaderboardEntry,
  TestReviewLocalRecord,
  TestScoreEntry,
} from '../../types';
import { testPlayService } from '../../lib/testPlayService';
import { TopperCoverflowDeck } from '../../components/TopperCoverflowDeck';
import { UserAvatarWithBadges } from '../../components/UserAvatarWithBadges';
import { makeAvatarSvg } from '../../lib/demoData';

interface TestScorePageProps {
  testId: string;
  student: StudentProfile;
  initialCard?: TestFeedCardItem | null;
  initialScores?: TestScoreEntry[] | null;
  onClose: () => void;
  onOpenReview: (testName: string) => void;
}

export const TestScorePage: React.FC<TestScorePageProps> = ({
  testId,
  student,
  initialCard = null,
  initialScores = null,
  onClose,
  onOpenReview,
}) => {
  const [card, setCard] = useState<TestFeedCardItem | null>(initialCard);
  const [scores, setScores] = useState<TestScoreEntry[]>(initialScores || []);
  const [localReview, setLocalReview] = useState<TestReviewLocalRecord | null>(null);
  const [loading, setLoading] = useState<boolean>(!initialScores);

  useEffect(() => {
    let active = true;
    void testPlayService
      .fetchTestScoreBoard(testId, student)
      .then((res) => {
        if (!active) return;
        if (res.card) setCard(res.card);
        if (res.scores.length > 0 || !initialScores) {
          setScores(res.scores);
        }
        setLocalReview(res.localReview);
        setLoading(false);
      })
      .catch(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [testId, student, initialScores]);

  // Sort all participants by score desc (tie-break by earliest submission) and assign true rank
  const rankedScores = useMemo(() => {
    const sorted = [...scores].sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return (a.playedAt || 0) - (b.playedAt || 0);
    });
    return sorted.map((entry, idx) => ({
      ...entry,
      rank: idx + 1,
    }));
  }, [scores]);

  // Map Test-Specific Top 7 into TopperCoverflowDeck entries
  const top7Entries = useMemo<TestLeaderboardEntry[]>(() => {
    return rankedScores.slice(0, 7).map((entry) => ({
      rank: entry.rank,
      uid: entry.uid,
      name: entry.name,
      userCode: '',
      className: entry.className || card?.className || '',
      avatarUrl: entry.avatarUrl || makeAvatarSvg(entry.name || 'ST', '#2563EB'),
      totalTestScore: entry.score,
    }));
  }, [rankedScores, card?.className]);

  // Dream11-style deduplicated leaderboard: logged-in student pinned ONCE at top, strictly filtered out below
  const myEntry = useMemo(
    () => rankedScores.find((s) => s.uid === student.uid) || null,
    [rankedScores, student.uid]
  );

  const otherParticipants = useMemo(
    () => rankedScores.filter((s) => s.uid !== student.uid),
    [rankedScores, student.uid]
  );

  const myRealRank = myEntry?.rank ?? null;
  const myDisplayScore = myEntry?.score ?? localReview?.score ?? 0;
  const myDisplayAvatar =
    myEntry?.avatarUrl ||
    student.avatar_url ||
    makeAvatarSvg(student.full_name || 'ST', '#2563EB');

  const testTitle = card?.title || localReview?.testName || 'Test Score';

  return (
    <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] pb-14 relative">
      {/* Floating Top-Right Circular "X" Close Button */}
      <button
        type="button"
        onClick={onClose}
        aria-label="Close score page"
        className="fixed top-4 right-4 z-50 w-10 h-10 rounded-full border border-[#E5E7EB] dark:border-[#2A2A32] bg-[#FFFFFF]/90 dark:bg-[#181818]/90 backdrop-blur-md text-[#0F172A] dark:text-[#F1F1F1] flex items-center justify-center shadow-sm hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.94] transition-all"
      >
        <X className="w-5 h-5" strokeWidth={1.75} />
      </button>

      {/* Top Hero — Reused 7-Card Fanned Coverflow Topper Deck (Test-Specific Top 7) */}
      <div className="pt-2">
        {loading && top7Entries.length === 0 ? (
          <div className="w-full h-[252px] md:h-[296px] flex items-center justify-center px-4">
            <div className="w-[124px] md:w-[148px] aspect-[9/16] rounded-2xl skeleton" />
          </div>
        ) : (
          <TopperCoverflowDeck entries={top7Entries} />
        )}
      </div>

      {/* Divider Line #1 — Full-Width Edge-to-Edge below Top-7 Coverflow Podium Deck */}
      <div className="w-full border-t border-[#E5E7EB] dark:border-white/10 mt-2 mb-4" />

      {/* Stylized Bracket Summary Block ([ ... ]) */}
      <div className="max-w-2xl mx-auto px-4">
        <section
          aria-label="Your Test Score Summary"
          className="rounded-2xl border-l-[3px] border-r-[3px] border-blue-500/75 bg-[#F8F9FA]/85 dark:bg-[#181818]/80 px-5 py-4 space-y-3"
        >
          <div className="flex items-center justify-between gap-4">
            <span className="text-xs font-medium text-[#64748B] dark:text-[#AAAAAA]">
              Your Name
            </span>
            <span className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1] truncate text-right">
              {student.full_name}
            </span>
          </div>

          <div className="border-t border-[#E5E7EB]/80 dark:border-[#27272A]/80" />

          <div className="flex items-center justify-between gap-4">
            <span className="text-xs font-medium text-[#64748B] dark:text-[#AAAAAA]">
              Your Total Score
            </span>
            <span className="text-[20px] font-extrabold tabular-nums text-emerald-600 dark:text-emerald-400 leading-none">
              {myDisplayScore}
            </span>
          </div>
        </section>
      </div>

      {/* Divider Line #2 — Full-Width Edge-to-Edge below Your Name / Your Total Score section */}
      <div className="w-full border-t border-[#E5E7EB] dark:border-white/10 my-4" />

      {/* Dream11-Style Single-Row Deduplicated Leaderboard */}
      <section aria-label="Test Leaderboard" className="max-w-2xl mx-auto">
        {/* Pinned Top Row — Logged-in Student rendered EXACTLY ONCE (ONLY Clickable Row!) */}
        <div className="px-4">
          <button
            type="button"
            onClick={() => onOpenReview(testTitle)}
            className="w-full rounded-2xl border border-blue-500/45 bg-blue-600/10 hover:bg-blue-600/15 px-4 py-3.5 flex items-center gap-3 text-left cursor-pointer active:scale-[0.99] transition-all"
          >
            <span className="w-9 text-sm font-extrabold tabular-nums text-blue-600 dark:text-blue-400 shrink-0">
              {myRealRank ? `#${myRealRank}` : '—'}
            </span>

            <UserAvatarWithBadges
              uid={student.uid}
              src={myDisplayAvatar}
              name={student.full_name}
              size={38}
              imgClassName="ring-2 ring-blue-500/40"
            />

            <div className="flex-1 min-w-0">
              <p className="text-[14.5px] font-bold text-[#0F172A] dark:text-[#F1F1F1] truncate">
                {student.full_name}
              </p>
              <p className="text-[11.5px] font-semibold text-blue-600 dark:text-blue-400 flex items-center gap-0.5 mt-0.5">
                <span className="truncate">Tap to view All Questions</span>
                <ChevronRight className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
              </p>
            </div>

            <span className="text-[16px] font-extrabold tabular-nums text-emerald-600 dark:text-emerald-400 shrink-0">
              {myDisplayScore}
            </span>
          </button>
        </div>

        {/* Remaining Participants (currentUser strictly filtered out, true ranks preserved, NON-CLICKABLE) */}
        {loading && rankedScores.length === 0 ? (
          <div className="px-4 mt-3">
            <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] overflow-hidden divide-y divide-[#E5E7EB] dark:divide-[#27272A]">
              {Array.from({ length: 5 }).map((_, idx) => (
                <div key={idx} className="px-4 py-3 flex items-center gap-3">
                  <div className="w-8 h-4 rounded skeleton" />
                  <div className="w-9 h-9 rounded-full skeleton shrink-0" />
                  <div className="flex-1 h-4 rounded skeleton" />
                  <div className="w-10 h-4 rounded skeleton" />
                </div>
              ))}
            </div>
          </div>
        ) : otherParticipants.length > 0 ? (
          <>
            <p className="text-xs font-medium text-[#64748B] dark:text-zinc-500 px-4 mt-3 mb-1.5">
              All Participants
            </p>
            <div className="px-4">
              <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] overflow-hidden divide-y divide-[#E5E7EB]/80 dark:divide-[#27272A]/80">
                {otherParticipants.map((row) => {
                  const rank = row.rank;
                  const rankColorClass =
                    rank === 1
                      ? 'text-amber-600 dark:text-amber-400'
                      : rank === 2
                        ? 'text-slate-500 dark:text-slate-300'
                        : rank === 3
                          ? 'text-orange-600 dark:text-orange-400'
                          : 'text-[#64748B] dark:text-[#AAAAAA]';

                  return (
                    <div
                      key={row.uid}
                      className="px-4 py-3 flex items-center gap-3 select-none"
                    >
                      <span
                        className={`w-9 text-xs font-bold tabular-nums shrink-0 ${rankColorClass}`}
                      >
                        #{rank}
                      </span>

                      <UserAvatarWithBadges
                        uid={row.uid}
                        src={row.avatarUrl || makeAvatarSvg(row.name || 'ST', '#2563EB')}
                        name={row.name}
                        size={36}
                        imgClassName="bg-[#F8F9FA] dark:bg-[#242424]"
                      />

                      <p className="flex-1 min-w-0 text-[14px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] truncate">
                        {row.name}
                      </p>

                      <span className="text-[14px] font-bold tabular-nums text-[#0F172A] dark:text-[#F1F1F1] shrink-0">
                        {row.score}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        ) : rankedScores.length === 0 ? (
          <div className="px-4 mt-3">
            <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] py-10 px-4 text-center">
              <p className="text-xs font-medium text-[#64748B] dark:text-[#AAAAAA]">
                No leaderboard scores available yet.
              </p>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
};
