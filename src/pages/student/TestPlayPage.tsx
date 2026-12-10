import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2, X } from 'lucide-react';
import type {
  StudentProfile,
  TestFeedCardItem,
  TestQuestionItem,
  TestScoreEntry,
  WordDictionaryEntry,
} from '../../types';
import {
  cleanWordToken,
  computeAdaptiveDifficulty,
  testPlayService,
} from '../../lib/testPlayService';
import {
  formatMathForPlainText,
  MathText,
  normalizeLegacyMath,
} from '../../components/MathText';
import { triggerHaptic } from '../../lib/haptics';
import { runWithOfflineRetryTimeout } from '../../lib/offlineAction';

interface TestPlayPageProps {
  student: StudentProfile;
  classNameLabel: string;
  test: TestFeedCardItem;
  initialQuestions: TestQuestionItem[];
  onExit: () => void;
  onCompleted: (result: {
    testId: string;
    finalScore: number;
    updatedStudent: StudentProfile;
    scores: TestScoreEntry[];
    updatedCard: TestFeedCardItem;
  }) => void;
}

const OPTION_LABELS: Array<'A' | 'B' | 'C' | 'D'> = ['A', 'B', 'C', 'D'];
const AUTO_ADVANCE_MS = 3000;
const LONG_PRESS_MS = 450;

interface WordPopupState {
  displayWord: string;
  loading: boolean;
  entry: WordDictionaryEntry | null;
}

/**
 * Renders text as inline tokenized words so students can Long-Press (mobile, 450ms)
 * or Right-Click (desktop) any word to inspect its Hindi <-> English meaning
 * without triggering native mobile text-selection/copy popups.
 */
const InteractiveWordText: React.FC<{
  text: string;
  contextSentence: string;
  onLookupWord: (word: string, contextSentence: string) => void;
  longPressFlagRef: React.MutableRefObject<boolean>;
  isTyping?: boolean;
}> = ({ text, contextSentence, onLookupWord, longPressFlagRef, isTyping = false }) => {
  const timerRef = useRef<number | null>(null);
  const startPointRef = useRef<{ x: number; y: number } | null>(null);

  const clearLongPress = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    startPointRef.current = null;
  }, []);

  useEffect(() => clearLongPress, [clearLongPress]);

  // While actively typing, render readable Unicode math so incomplete `$...` never flashes raw LaTeX.
  // Once typing completes, split math spans (`$$...$$` / `$...$`) into crisp KaTeX while preserving word-level lookup.
  const segments = useMemo(() => {
    if (isTyping) {
      return [{ isMath: false, value: formatMathForPlainText(text) }];
    }
    const normalized = normalizeLegacyMath(text);
    const out: Array<{ isMath: boolean; value: string }> = [];
    const regex = /(\$\$[\s\S]+?\$\$|\$(?:\\\$|[^$\n])+?\$)/g;
    let last = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(normalized)) !== null) {
      if (match.index > last) {
        out.push({ isMath: false, value: normalized.slice(last, match.index) });
      }
      out.push({ isMath: true, value: match[0] });
      last = match.index + match[0].length;
    }
    if (last < normalized.length) {
      out.push({ isMath: false, value: normalized.slice(last) });
    }
    return out;
  }, [text, isTyping]);

  return (
    <>
      {segments.map((seg, sIdx) => {
        if (seg.isMath) {
          return <MathText key={`m-${sIdx}`} text={seg.value} />;
        }
        const tokens = seg.value.split(/(\s+)/);
        return (
          <React.Fragment key={`t-${sIdx}`}>
            {tokens.map((token, idx) => {
              if (!token || /^\s+$/.test(token)) {
                return <React.Fragment key={idx}>{token}</React.Fragment>;
              }
              const cleaned = cleanWordToken(token);
              if (!cleaned) {
                return <React.Fragment key={idx}>{token}</React.Fragment>;
              }

              return (
                <span
                  key={idx}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    onLookupWord(cleaned, contextSentence);
                  }}
                  onTouchStart={(e) => {
                    if (e.touches.length !== 1) return;
                    const touch = e.touches[0];
                    startPointRef.current = { x: touch.clientX, y: touch.clientY };
                    clearLongPress();
                    startPointRef.current = { x: touch.clientX, y: touch.clientY };
                    timerRef.current = window.setTimeout(() => {
                      longPressFlagRef.current = true;
                      timerRef.current = null;
                      onLookupWord(cleaned, contextSentence);
                    }, LONG_PRESS_MS);
                  }}
                  onTouchMove={(e) => {
                    if (!startPointRef.current || e.touches.length !== 1) return;
                    const dx = Math.abs(e.touches[0].clientX - startPointRef.current.x);
                    const dy = Math.abs(e.touches[0].clientY - startPointRef.current.y);
                    if (dx > 10 || dy > 10) {
                      clearLongPress();
                    }
                  }}
                  onTouchEnd={clearLongPress}
                  onTouchCancel={clearLongPress}
                  className="select-none cursor-pointer rounded hover:bg-blue-500/10 active:bg-blue-500/15 transition-colors"
                  style={{ WebkitTouchCallout: 'none', WebkitUserSelect: 'none' }}
                >
                  {token}
                </span>
              );
            })}
          </React.Fragment>
        );
      })}
    </>
  );
};

export const TestPlayPage: React.FC<TestPlayPageProps> = ({
  student,
  classNameLabel,
  test,
  initialQuestions,
  onExit,
  onCompleted,
}) => {
  const totalQuestions = Math.max(initialQuestions.length, test.totalQuestions);

  const [questions, setQuestions] = useState<TestQuestionItem[]>(initialQuestions);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selections, setSelections] = useState<Array<number | null>>(() =>
    Array.from({ length: totalQuestions }, () => null)
  );

  // Fast left-to-right typing animation state
  // stage: 0 = typing question, 1..4 = typing option 0..3, 5 = fully revealed
  const [typingStage, setTypingStage] = useState<number>(0);
  const [typedChars, setTypedChars] = useState<number>(0);

  // Silent 3-second auto-advance countdown state
  const [countdownKey, setCountdownKey] = useState<number>(0);
  const [countdownActive, setCountdownActive] = useState<boolean>(false);
  const [countdownProgress, setCountdownProgress] = useState<number>(100);

  // Exit confirmation modal
  const [exitModalOpen, setExitModalOpen] = useState<boolean>(false);

  // Word Meaning Dictionary Popup
  const [wordPopup, setWordPopup] = useState<WordPopupState | null>(null);
  const wordAbortRef = useRef<AbortController | null>(null);
  const longPressFlagRef = useRef<boolean>(false);

  // Rolling background batch fetcher refs & waiting state
  const isFetchingBatchRef = useRef<boolean>(false);
  const batchAbortRef = useRef<AbortController | null>(null);
  const [batchWaitingError, setBatchWaitingError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const submittedRef = useRef<boolean>(false);

  const currentQuestion = questions[currentIndex] || null;
  const currentSelected = selections[currentIndex] ?? null;

  // Pause auto-advance while word dictionary popup or exit confirm modal is open
  const isModalPaused = Boolean(wordPopup || exitModalOpen);

  const scrollCanvasRef = useRef<HTMLDivElement>(null);

  // Reset typing animation & scroll position cleanly whenever moving to a new question
  useEffect(() => {
    setTypingStage(0);
    setTypedChars(0);
    setCountdownActive(false);
    setCountdownProgress(100);
    if (scrollCanvasRef.current) {
      scrollCanvasRef.current.scrollTop = 0;
    }
  }, [currentIndex]);

  // Fast left-to-right typing effect (~15ms per char: question first, then options A -> B -> C -> D)
  useEffect(() => {
    if (!currentQuestion || typingStage >= 5 || submitting) return;

    const targetText =
      typingStage === 0
        ? currentQuestion.questionText
        : currentQuestion.options[typingStage - 1] || '';

    if (typedChars >= targetText.length) {
      const nextStageTimer = window.setTimeout(() => {
        setTypingStage((s) => s + 1);
        setTypedChars(0);
      }, 35);
      return () => window.clearTimeout(nextStageTimer);
    }

    const stepChars = targetText.length > 90 ? 2 : 1;
    const intervalMs = typingStage === 0 ? 15 : 13;
    const timer = window.setTimeout(() => {
      setTypedChars((c) => Math.min(targetText.length, c + stepChars));
    }, intervalMs);

    return () => window.clearTimeout(timer);
  }, [currentQuestion, typingStage, typedChars, submitting]);

  // 1-Tap Skip Typing: immediately reveals full question + all 4 options
  const skipTypingImmediately = useCallback(() => {
    if (typingStage < 5) {
      setTypingStage(5);
      setTypedChars(0);
    }
  }, [typingStage]);

  // Rolling Background Adaptive Question Batch Engine (0-second waiting!)
  const triggerBackgroundBatchIfNeeded = useCallback(async () => {
    if (submitting || submittedRef.current) return;
    if (isFetchingBatchRef.current) return;
    if (questions.length >= totalQuestions) return;

    const remainingAhead = questions.length - 1 - currentIndex;
    if (remainingAhead > 4) return;

    isFetchingBatchRef.current = true;
    setBatchWaitingError(null);

    const controller = new AbortController();
    batchAbortRef.current = controller;

    // Compute live adaptive difficulty strictly silently from student's recent answers
    const recentOutcomes: boolean[] = [];
    for (let i = Math.max(0, currentIndex - 3); i <= currentIndex; i++) {
      const q = questions[i];
      const sel = selections[i];
      if (q && sel !== null && sel !== undefined) {
        recentOutcomes.push(sel === q.correctIndex);
      }
    }
    const targetDifficulty = computeAdaptiveDifficulty(recentOutcomes);
    const batchCount = Math.min(5, totalQuestions - questions.length);

    try {
      const added = await testPlayService.fetchRollingQuestionBatch({
        test,
        existingQuestions: questions,
        targetDifficulty,
        count: batchCount,
        signal: controller.signal,
      });

      if (!controller.signal.aborted && added.length > 0) {
        setQuestions((prev) => {
          const existingIds = new Set(prev.map((p) => p.id));
          const uniqueAdded = added.filter((a) => !existingIds.has(a.id));
          return uniqueAdded.length > 0 ? [...prev, ...uniqueAdded] : prev;
        });
      } else if (!controller.signal.aborted && currentIndex >= questions.length) {
        setBatchWaitingError('Could not load the next questions right now.');
      }
    } catch {
      if (!controller.signal.aborted && currentIndex >= questions.length) {
        setBatchWaitingError('Network error while preparing next questions.');
      }
    } finally {
      isFetchingBatchRef.current = false;
      if (batchAbortRef.current === controller) {
        batchAbortRef.current = null;
      }
    }
  }, [questions, totalQuestions, currentIndex, selections, test, submitting]);

  useEffect(() => {
    void triggerBackgroundBatchIfNeeded();
  }, [triggerBackgroundBatchIfNeeded]);

  // Abort any in-flight background requests on unmount
  useEffect(() => {
    return () => {
      batchAbortRef.current?.abort();
      wordAbortRef.current?.abort();
    };
  }, []);

  // Final submission & sync handler
  const finishTest = useCallback(
    async (finalQuestions: TestQuestionItem[], finalSelections: Array<number | null>) => {
      if (submittedRef.current) return;
      submittedRef.current = true;
      batchAbortRef.current?.abort();
      wordAbortRef.current?.abort();
      setSubmitting(true);

      try {
        const synced = await runWithOfflineRetryTimeout(
          () =>
            testPlayService.completeTestAndSync({
              test,
              student,
              classNameLabel,
              questions: finalQuestions,
              selections: finalSelections.slice(0, finalQuestions.length),
            }),
          { timeoutMs: 4000 }
        );
        onCompleted({
          testId: test.id,
          finalScore: synced.finalScore,
          updatedStudent: synced.updatedStudent,
          scores: synced.scores,
          updatedCard: synced.updatedCard,
        });
      } catch {
        submittedRef.current = false;
        setSubmitting(false);
      }
    },
    [test, student, classNameLabel, onCompleted]
  );

  // Silent 3-second Auto-Advance Timer (pauses cleanly if dictionary or exit modal opens)
  useEffect(() => {
    if (!countdownActive || isModalPaused || submitting) return;

    const startTime = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const pct = Math.max(0, 100 - (elapsed / AUTO_ADVANCE_MS) * 100);
      setCountdownProgress(pct);

      if (elapsed >= AUTO_ADVANCE_MS) {
        setCountdownActive(false);
        const isLast = currentIndex + 1 >= totalQuestions;
        if (isLast) {
          void finishTest(questions.slice(0, totalQuestions), selections);
        } else {
          setCurrentIndex((prev) => prev + 1);
        }
        return;
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    countdownActive,
    countdownKey,
    isModalPaused,
    submitting,
    currentIndex,
    totalQuestions,
    questions,
    selections,
    finishTest,
  ]);

  // Handle 1-tap silent option selection (NEVER reveals right/wrong!)
  const handleSelectOption = (optionIdx: number) => {
    if (longPressFlagRef.current) {
      longPressFlagRef.current = false;
      return;
    }
    if (submitting || !currentQuestion) return;
    triggerHaptic(10);

    // Immediately reveal all text if student tapped while still typing
    if (typingStage < 5) {
      setTypingStage(5);
    }

    setSelections((prev) => {
      const next = [...prev];
      next[currentIndex] = optionIdx;
      return next;
    });

    // Start (or smoothly restart if student switched choice) the 3-second auto-advance
    setCountdownProgress(100);
    setCountdownActive(true);
    setCountdownKey((k) => k + 1);
  };

  // Long-Press / Right-Click Word Meaning Lookup
  const handleLookupWord = useCallback(async (word: string, contextSentence: string) => {
    wordAbortRef.current?.abort();
    const controller = new AbortController();
    wordAbortRef.current = controller;

    setWordPopup({
      displayWord: word,
      loading: true,
      entry: null,
    });

    try {
      const entry = await testPlayService.lookupWordMeaning(
        word,
        contextSentence,
        controller.signal
      );
      if (!controller.signal.aborted) {
        setWordPopup({
          displayWord: entry.displayWord || word,
          loading: false,
          entry,
        });
      }
    } catch (err) {
      if (err instanceof Error && err.message === 'CANCELLED') return;
      if (!controller.signal.aborted) {
        setWordPopup({
          displayWord: word,
          loading: false,
          entry: {
            word: word.toLowerCase(),
            displayWord: word,
            translation: 'Unavailable',
            meaning: 'Could not look up meaning right now. Try again shortly.',
            lastUsedAt: Date.now(),
          },
        });
      }
    }
  }, []);

  const closeWordPopup = () => {
    wordAbortRef.current?.abort();
    setWordPopup(null);
  };

  const handleConfirmExit = () => {
    batchAbortRef.current?.abort();
    wordAbortRef.current?.abort();
    setExitModalOpen(false);
    onExit();
  };

  const progressPct = Math.min(100, Math.round(((currentIndex + 1) / totalQuestions) * 100));

  // Derive visible slices for smooth left-to-right typing effect
  const visibleQuestionText = currentQuestion
    ? typingStage === 0
      ? currentQuestion.questionText.slice(0, typedChars)
      : currentQuestion.questionText
    : '';

  return (
    <div
      className="flex flex-col h-[100dvh] overflow-hidden bg-[#FFFFFF] dark:bg-[#0F0F0F] select-none"
      onClick={() => {
        if (typingStage < 5 && !wordPopup && !exitModalOpen) {
          skipTypingImmediately();
        }
      }}
    >
      {/* Fixed-in-flow 56px Header + 3px Progress Bar (shrink-0, NEVER overlaps question text!) */}
      <header className="shrink-0 z-30 bg-[#FFFFFF]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md">
        <div className="h-14 px-3 md:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setExitModalOpen(true);
              }}
              aria-label="Exit test"
              className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#1E1E22] active:scale-[0.94] transition-all shrink-0"
            >
              <X className="w-5 h-5" strokeWidth={1.75} />
            </button>
            <h1 className="text-[15px] md:text-[16px] font-bold tracking-tight font-hindi text-[#0F172A] dark:text-[#F1F1F1] truncate">
              {test.title}
            </h1>
          </div>

          <span className="text-xs font-medium tabular-nums text-[#64748B] dark:text-[#AAAAAA] shrink-0">
            {test.uniquePlayedCount} played
          </span>
        </div>

        {/* Slim 3px Full-Width Progress Bar directly attached below Header */}
        <div className="w-full h-[3px] bg-[#E5E7EB] dark:bg-[#27272A] overflow-hidden">
          <div
            className="h-full bg-[#2563EB] dark:bg-[#3B82F6] transition-all duration-300 ease-out"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </header>

      {/* Dedicated Scrollable Question/Options Canvas starting cleanly BELOW progress bar */}
      <div ref={scrollCanvasRef} className="flex-1 overflow-y-auto overscroll-contain">
        <main className="w-full max-w-2xl mx-auto pt-6 px-5 md:px-8 pb-24 flex flex-col min-h-full">
        {submitting ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center py-20">
            <Loader2 className="w-7 h-7 text-[#2563EB] dark:text-[#3B82F6] animate-spin" strokeWidth={2} />
            <p className="mt-4 text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
              Calculating your score...
            </p>
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#AAAAAA]">
              Syncing leaderboard and saving your private review locally
            </p>
          </div>
        ) : !currentQuestion ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center py-20 space-y-4">
            {batchWaitingError ? (
              <>
                <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  {batchWaitingError}
                </p>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void triggerBackgroundBatchIfNeeded();
                    }}
                    className="h-10 px-5 rounded-xl bg-[#2563EB] text-white text-xs font-semibold active:scale-[0.97] transition-all"
                  >
                    Retry Next Batch
                  </button>
                  {questions.length > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void finishTest(questions, selections);
                      }}
                      className="h-10 px-5 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1]"
                    >
                      Submit {questions.length} Qs
                    </button>
                  )}
                </div>
              </>
            ) : (
              <>
                <Loader2 className="w-6 h-6 text-[#2563EB] dark:text-[#3B82F6] animate-spin" strokeWidth={2} />
                <p className="text-sm font-medium text-[#64748B] dark:text-[#AAAAAA]">
                  Preparing next adaptive question...
                </p>
              </>
            )}
          </div>
        ) : (
          <div className="space-y-7">
            {/* Micro Question Counter */}
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#AAAAAA] tabular-nums">
                Question {currentIndex + 1} of {totalQuestions}
              </span>
              {typingStage < 5 && (
                <span className="text-[11px] font-medium text-[#94A3B8] dark:text-[#71717A]">
                  Tap anywhere to skip typing
                </span>
              )}
            </div>

            {/* Borderless Natural Question Text */}
            <div className="text-[19px] md:text-[21px] font-bold leading-[1.65] font-hindi text-[#0F172A] dark:text-[#F1F1F1]">
              <InteractiveWordText
                text={visibleQuestionText}
                contextSentence={currentQuestion.questionText}
                onLookupWord={(w, ctx) => void handleLookupWord(w, ctx)}
                longPressFlagRef={longPressFlagRef}
                isTyping={typingStage === 0}
              />
              {typingStage === 0 && (
                <span
                  aria-hidden="true"
                  className="inline-block w-[2px] h-[1.05em] bg-[#2563EB] dark:bg-[#3B82F6] ml-0.5 align-middle animate-pulse"
                />
              )}
            </div>

            {/* Borderless Natural Options List (A, B, C, D) */}
            <div className="space-y-2 pt-1">
              {currentQuestion.options.map((optText, idx) => {
                const optionStage = idx + 1;
                const isStarted = typingStage >= optionStage;
                if (!isStarted) return null;

                const displayedOpt =
                  typingStage === optionStage
                    ? optText.slice(0, typedChars)
                    : optText;
                const isSelected = currentSelected === idx;

                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleSelectOption(idx);
                    }}
                    className={`w-full text-left py-3.5 px-4 rounded-xl flex items-start gap-3 transition-all duration-150 focus:outline-none active:scale-[0.995] ${
                      isSelected
                        ? 'bg-blue-600/15 text-blue-600 dark:text-blue-400 border-l-[3px] border-blue-500 pl-[13px]'
                        : 'text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#181818]'
                    }`}
                  >
                    <span
                      className={`text-[15px] md:text-[16px] font-bold tabular-nums shrink-0 leading-[1.6] ${
                        isSelected
                          ? 'text-blue-600 dark:text-blue-400'
                          : 'text-[#64748B] dark:text-[#AAAAAA]'
                      }`}
                    >
                      {OPTION_LABELS[idx]}.
                    </span>
                    <span className="text-[15.5px] md:text-[16.5px] font-medium leading-[1.6] font-hindi flex-1">
                      <InteractiveWordText
                        text={displayedOpt}
                        contextSentence={`${currentQuestion.questionText} — ${optText}`}
                        onLookupWord={(w, ctx) => void handleLookupWord(w, ctx)}
                        longPressFlagRef={longPressFlagRef}
                        isTyping={typingStage === optionStage}
                      />
                      {typingStage === optionStage && (
                        <span
                          aria-hidden="true"
                          className="inline-block w-[2px] h-[1em] bg-[#2563EB] dark:bg-[#3B82F6] ml-0.5 align-middle animate-pulse"
                        />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        </main>
      </div>

      {/* Subtle 3-Second Silent Auto-Advance Indicator at Bottom */}
      {countdownActive && !submitting && (
        <div className="fixed inset-x-0 bottom-0 z-30 pointer-events-none">
          <div className="pb-2.5 text-center">
            <span className="text-[11px] font-medium text-[#64748B] dark:text-[#AAAAAA]">
              {isModalPaused
                ? 'Paused'
                : currentIndex + 1 >= totalQuestions
                  ? 'Finishing test...'
                  : 'Next question...'}
            </span>
          </div>
          <div className="w-full h-[2px] bg-[#E5E7EB]/70 dark:bg-[#27272A]/70 overflow-hidden">
            <div
              className="h-full bg-[#2563EB] dark:bg-[#3B82F6]"
              style={{ width: `${countdownProgress}%` }}
            />
          </div>
        </div>
      )}

      {/* Centered Frosted Long-Press Word Meaning Dictionary Popup */}
      {wordPopup && (
        <div
          onClick={closeWordPopup}
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px] flex items-center justify-center p-4 animate-fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[90%] max-w-[340px] rounded-2xl border border-[#E5E7EB] dark:border-[#2A2A32] bg-[#FFFFFF]/95 dark:bg-[#181818]/95 backdrop-blur-xl shadow-2xl p-4 space-y-3"
          >
            {/* Top Row: Bold Tapped Word Left | Translated Word Pill + X Right */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-[16px] font-bold font-hindi text-[#0F172A] dark:text-[#F1F1F1] truncate">
                {wordPopup.displayWord}
              </span>

              <div className="flex items-center gap-1.5 shrink-0">
                {wordPopup.loading ? (
                  <span className="h-5 w-16 rounded-full skeleton inline-block" />
                ) : (
                  wordPopup.entry?.translation && (
                    <span className="text-xs font-bold font-hindi text-blue-600 dark:text-blue-400 bg-blue-600/10 px-2.5 py-0.5 rounded-full max-w-[140px] truncate">
                      {wordPopup.entry.translation}
                    </span>
                  )
                )}
                <button
                  type="button"
                  onClick={closeWordPopup}
                  aria-label="Close meaning popup"
                  className="w-7 h-7 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
                >
                  <X className="w-4 h-4" strokeWidth={2} />
                </button>
              </div>
            </div>

            {/* Body: Crisp 1-3 Line Meaning Explanation */}
            {wordPopup.loading ? (
              <div className="space-y-2 py-1">
                <div className="h-3.5 w-full rounded skeleton" />
                <div className="h-3.5 w-4/5 rounded skeleton" />
              </div>
            ) : (
              <p className="text-[13.5px] leading-[1.65] font-hindi text-[#334155] dark:text-[#D4D4D8]">
                {wordPopup.entry?.meaning}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Centered Exit Confirmation Modal */}
      {exitModalOpen && (
        <div
          onClick={() => setExitModalOpen(false)}
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4 animate-fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[90%] max-w-[340px] rounded-2xl border border-[#E5E7EB] dark:border-[#2A2A32] bg-[#FFFFFF] dark:bg-[#181818] shadow-2xl p-5 space-y-4"
          >
            <div className="space-y-1">
              <h2 className="text-[17px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
                Exit Test?
              </h2>
              <p className="text-xs leading-relaxed text-[#64748B] dark:text-[#AAAAAA]">
                Your progress won&apos;t be saved.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setExitModalOpen(false)}
                className="h-10 px-4 rounded-xl border border-[#E5E7EB] dark:border-[#2A2A32] text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.97] transition-all"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmExit}
                className="h-10 px-4 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold active:scale-[0.97] transition-all"
              >
                Exit
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
