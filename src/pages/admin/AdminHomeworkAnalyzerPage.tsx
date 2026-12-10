import React, { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import type { HomeworkAttemptStats } from '../../types';
import { dataService } from '../../lib/dataService';
import { MathText } from '../../components/MathText';
import { useAdminUploadQueue } from './AdminUploadQueueContext';

interface AdminHomeworkAnalyzerPageProps {
  entryId: string;
  onBack: () => void;
}

export const AdminHomeworkAnalyzerPage: React.FC<AdminHomeworkAnalyzerPageProps> = ({
  entryId,
  onBack,
}) => {
  const { getEntryById } = useAdminUploadQueue();
  const entry = getEntryById(entryId);

  const [statsByHw, setStatsByHw] = useState<Record<string, HomeworkAttemptStats>>({});
  const [loadingStats, setLoadingStats] = useState(true);

  useEffect(() => {
    if (!entry) return;
    let active = true;
    const hwIds = entry.auto_homework.map((h) => h.id);
    setLoadingStats(true);

    void dataService.getHomeworkAttemptStats(hwIds).then((map) => {
      if (!active) return;
      setStatsByHw(map);
      setLoadingStats(false);
    });

    return () => {
      active = false;
    };
  }, [entry?.id, entry?.auto_homework.length]);

  if (!entry) {
    return (
      <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col">
        <header className="sticky top-0 z-20 h-14 px-3 md:px-6 flex items-center justify-between bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to Upload Page"
            className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
          >
            <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
          </button>
          <h1 className="text-[16px] font-bold text-[#0F172A] dark:text-[#F1F1F1]">Homework</h1>
          <div className="w-10" />
        </header>
        <div className="flex-1 flex items-center justify-center p-6 text-sm text-[#64748B] dark:text-[#AAAAAA]">
          Homework entry not found.
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] pb-12">
      {/* Top 56px Sticky Frosted Header */}
      <header className="sticky top-0 z-20 h-14 px-3 md:px-6 flex items-center justify-between gap-2 bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to Upload Page"
          className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all shrink-0"
        >
          <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
        </button>

        <h1 className="text-[16px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate font-hindi">
          {entry.topic_name}
        </h1>

        <div className="w-10 shrink-0" />
      </header>

      {/* Body */}
      <div className="max-w-3xl mx-auto px-4 py-5 space-y-6 pb-12">
        {/* Section 1: Teacher's Manual Homework (Smart Hide when empty) */}
        {entry.regular_homework.length > 0 && (
          <section>
            <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F1F1F1] mb-3">
              Teacher Homework
            </h2>

            <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] p-4">
              <ol className="space-y-3 text-[15px] text-[#0F172A] dark:text-[#F1F1F1] font-hindi">
                {entry.regular_homework.map((hw, idx) => (
                  <li key={hw.id} className="flex items-start gap-3">
                    <span className="font-sans font-bold text-sm text-[#64748B] dark:text-[#AAAAAA] tabular-nums shrink-0 mt-0.5">
                      {idx + 1}.
                    </span>
                    <span className="leading-relaxed">
                      <MathText text={hw.question_text} />
                    </span>
                  </li>
                ))}
              </ol>
            </div>
          </section>
        )}

        {/* Section 2: AI Auto-Generated Homework + Live RTDB hw_stats/{hwId} */}
        <section>
          <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F1F1F1] mb-3">
            AI Auto Homework
          </h2>

          {entry.auto_homework.length === 0 ? (
            <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] p-4 text-sm text-[#64748B] dark:text-[#AAAAAA]">
              No AI auto-generated homework for this topic.
            </div>
          ) : (
            <div className="space-y-3.5">
              {entry.auto_homework.map((hw, idx) => {
                const stats = statsByHw[hw.id] || { attempted: 0, correct: 0, wrong: 0 };
                const correctPct =
                  stats.attempted > 0 ? Math.min(100, (stats.correct / stats.attempted) * 100) : 0;
                const wrongPct =
                  stats.attempted > 0 ? Math.min(100 - correctPct, (stats.wrong / stats.attempted) * 100) : 0;

                return (
                  <div
                    key={hw.id}
                    className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] p-4"
                  >
                    <div className="flex items-start gap-2.5 text-[15px] font-medium text-[#0F172A] dark:text-[#F1F1F1] font-hindi">
                      <span className="font-sans text-sm font-bold text-[#2563EB] dark:text-[#3B82F6] tabular-nums shrink-0 mt-0.5">
                        {idx + 1}.
                      </span>
                      <span className="leading-relaxed">
                        <MathText text={hw.question_text} />
                      </span>
                    </div>

                    {/* Single-Line Compact Live Analytics + Slim 3px Accuracy Bar */}
                    <div className="mt-3 pt-2.5 border-t border-[#E5E7EB] dark:border-[#27272A]">
                      {loadingStats ? (
                        <div className="space-y-2.5">
                          <div className="h-4 w-full rounded skeleton" />
                          <div className="h-[3px] w-full rounded-full skeleton" />
                        </div>
                      ) : (
                        <>
                          <div className="flex items-center justify-between gap-2 text-xs whitespace-nowrap tabular-nums">
                            <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                              Done: {stats.attempted}
                            </span>

                            <span className="inline-flex items-center gap-1.5 text-emerald-500 font-medium">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                              <span>Correct: {stats.correct}</span>
                            </span>

                            <span className="inline-flex items-center gap-1.5 text-rose-500 font-medium">
                              <span className="w-1.5 h-1.5 rounded-full bg-rose-500 shrink-0" />
                              <span>Wrong: {stats.wrong}</span>
                            </span>
                          </div>

                          {/* Slim 3px Accuracy Progress Bar */}
                          <div className="mt-2.5 h-[3px] w-full rounded-full overflow-hidden flex bg-gray-200 dark:bg-zinc-800/60">
                            {stats.attempted > 0 && correctPct > 0 && (
                              <div
                                className="h-full bg-emerald-500 transition-all duration-300"
                                style={{ width: `${correctPct}%` }}
                              />
                            )}
                            {stats.attempted > 0 && wrongPct > 0 && (
                              <div
                                className="h-full bg-rose-500 transition-all duration-300"
                                style={{ width: `${wrongPct}%` }}
                              />
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
