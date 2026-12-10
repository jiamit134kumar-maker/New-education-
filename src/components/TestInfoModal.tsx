import React from 'react';
import { X } from 'lucide-react';
import type { TestFeedCardItem } from '../types';
import { UserAvatarWithBadges } from './UserAvatarWithBadges';

interface TestInfoModalProps {
  test: TestFeedCardItem | null;
  onClose: () => void;
  onStartTest: (testId: string) => void;
}

function formatPublishedDate(ts: number): string {
  try {
    return new Date(ts).toLocaleDateString('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return '';
  }
}

export const TestInfoModal: React.FC<TestInfoModalProps> = ({
  test,
  onClose,
  onStartTest,
}) => {
  if (!test) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="test-info-modal-title"
        onClick={(e) => e.stopPropagation()}
        className="w-[92%] max-w-[380px] rounded-2xl p-5 bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] shadow-2xl animate-scale-in"
      >
        {/* Header Row */}
        <div className="flex items-center justify-between gap-2">
          <h2
            id="test-info-modal-title"
            className="text-[16px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]"
          >
            Test Information
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close test information"
            className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.94] transition-all"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>

        {/* Creator Profile Block */}
        <div className="flex items-center gap-3.5 py-3.5 my-2.5 border-y border-[#E5E7EB] dark:border-[#27272A]">
          <UserAvatarWithBadges
            uid={test.creator.uid}
            src={test.creator.avatarUrl}
            name={test.creator.name}
            size={52}
            imgClassName="ring-2 ring-[#E5E7EB] dark:ring-[#27272A]"
          />
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1] truncate">
              {test.creator.name}
            </p>
            {test.creator.userCode && (
              <p className="text-[12px] font-medium text-blue-600 dark:text-blue-400 truncate">
                @{test.creator.userCode}
              </p>
            )}
            <span className="mt-1 inline-flex items-center px-2 py-0.5 rounded-full bg-[#F8F9FA] dark:bg-[#242424] border border-[#E5E7EB] dark:border-[#2E2E36] text-[11px] font-semibold text-[#64748B] dark:text-[#AAAAAA] tabular-nums">
              Score: {test.creator.score}
            </span>
          </div>
        </div>

        {/* Key-Value Details List */}
        <div className="divide-y divide-[#E5E7EB] dark:divide-[#27272A] text-sm">
          <div className="py-2.5 flex items-center justify-between gap-3">
            <span className="text-[#64748B] dark:text-[#AAAAAA]">Test Created By</span>
            <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1] truncate max-w-[190px] text-right">
              {test.creator.name}
            </span>
          </div>

          <div className="py-2.5 flex items-center justify-between gap-3">
            <span className="text-[#64748B] dark:text-[#AAAAAA]">Total Play</span>
            <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1] tabular-nums">
              {test.uniquePlayedCount}
            </span>
          </div>

          <div className="py-2.5 flex items-center justify-between gap-3">
            <span className="text-[#64748B] dark:text-[#AAAAAA]">Total Questions</span>
            <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1] tabular-nums">
              {test.totalQuestions}
            </span>
          </div>

          <div className="py-2.5 flex items-center justify-between gap-3">
            <span className="text-[#64748B] dark:text-[#AAAAAA]">Published Date</span>
            <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1] tabular-nums">
              {formatPublishedDate(test.createdAt)}
            </span>
          </div>

          <div className="py-2.5 flex items-center justify-between gap-3">
            <span className="text-[#64748B] dark:text-[#AAAAAA]">Highest Score</span>
            <span className="font-semibold text-emerald-600 dark:text-emerald-400 tabular-nums">
              {test.highestScore}
            </span>
          </div>
        </div>

        {/* Bottom Primary Start Button */}
        <button
          type="button"
          onClick={() => onStartTest(test.id)}
          className="w-full h-12 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white font-semibold text-[15px] mt-4 shadow-md active:scale-[0.98] transition-all"
        >
          Start
        </button>
      </div>
    </div>
  );
};
