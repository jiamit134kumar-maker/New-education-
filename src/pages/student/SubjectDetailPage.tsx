import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  BookOpen,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  Image as ImageIcon,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AutoHomeworkItem,
  DailyContentDoc,
  HomeworkAttemptStatus,
  NotePayload,
  StudentProfile,
  SubjectItem,
  VerificationResult,
} from '../../types';
import { markFilePickerOpen } from '../../lib/nativeBackHandler';
import { dataService } from '../../lib/dataService';
import { formatYYYYMMDD, getTodayDateStr } from '../../lib/demoData';
import { compressImageFile } from '../../lib/cloudinary';
import { offlineDb } from '../../lib/offlineDb';
import { exportNoteToPdf } from '../../lib/pdfExport';
import { MathText } from '../../components/MathText';

interface SubjectDetailPageProps {
  siteName: string;
  student: StudentProfile;
  subject: SubjectItem;
  selectedDate: string;
  onChangeDate: (date: string) => void;
  onBack: () => void;
  onPreviewNote: (note: NotePayload, date: string) => void;
  onStudentUpdated?: (updated: StudentProfile) => void;
}

interface AnswerCheckerSession {
  hw: AutoHomeworkItem;
  previewUrl: string;
  checking: boolean;
  result: VerificationResult | null;
  error: string | null;
  showSolution: boolean;
}

function getDateFromDaysAgo(daysAgo: number): string {
  const clamped = Math.min(30, Math.max(0, Math.floor(daysAgo)));
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - clamped);
  return formatYYYYMMDD(d);
}

function getDaysAgoFromDate(dateStr: string): number {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return 0;
  const target = new Date(parts[0], parts[1] - 1, parts[2]);
  target.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const diffDays = Math.round((today.getTime() - target.getTime()) / (24 * 60 * 60 * 1000));
  return Math.min(30, Math.max(0, diffDays));
}

function formatFriendlyDate(dateStr: string): string {
  const parts = dateStr.split('-').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return dateStr;
  const d = new Date(parts[0], parts[1] - 1, parts[2]);
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export const SubjectDetailPage: React.FC<SubjectDetailPageProps> = ({
  siteName,
  student,
  subject,
  selectedDate,
  onChangeDate,
  onBack,
  onPreviewNote,
  onStudentUpdated,
}) => {
  const [content, setContent] = useState<DailyContentDoc | null>(null);
  const [loading, setLoading] = useState(true);

  // Days 1-30 Days Ago smart filter modal
  const [showDaysModal, setShowDaysModal] = useState(false);
  const [draftDaysAgo, setDraftDaysAgo] = useState<number>(0);
  const [daysInputText, setDaysInputText] = useState<string>('');

  // Download progress state
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [downloadDoneName, setDownloadDoneName] = useState<string | null>(null);

  // Auto-Homework 2-option picker, persistent attempt status, and Full-Screen AI Checker
  const [activeHwForUpload, setActiveHwForUpload] = useState<AutoHomeworkItem | null>(null);
  const [attemptMap, setAttemptMap] = useState<Record<string, HomeworkAttemptStatus>>({});
  const [checkerSession, setCheckerSession] = useState<AnswerCheckerSession | null>(null);
  const [offlineToast, setOfflineToast] = useState<string | null>(null);

  const showOfflineToast = () => {
    setOfflineToast('Internet required for this action');
    window.setTimeout(() => setOfflineToast(null), 2600);
  };

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const activePreviewUrlRef = useRef<string | null>(null);

  const todayStr = getTodayDateStr();

  // Revoke any active Object URL on unmount to guarantee zero memory retention
  useEffect(() => {
    return () => {
      if (activePreviewUrlRef.current) {
        URL.revokeObjectURL(activePreviewUrlRef.current);
        activePreviewUrlRef.current = null;
      }
    };
  }, []);

  // Load persisted Auto-Homework attempt states from IndexedDB
  useEffect(() => {
    let active = true;
    void offlineDb.getHomeworkAttemptMap(student.uid).then((map) => {
      if (active) setAttemptMap(map);
    });
    return () => {
      active = false;
    };
  }, [student.uid]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setDownloadDoneName(null);
    void dataService
      .getDailyContent(student.class_id, subject.id, selectedDate)
      .then((docData) => {
        if (!active) return;
        setContent(docData);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [student.class_id, subject.id, selectedDate]);

  const handleOpenDaysModal = () => {
    const currentDaysAgo = getDaysAgoFromDate(selectedDate);
    setDraftDaysAgo(currentDaysAgo);
    setDaysInputText(currentDaysAgo === 0 ? '' : String(currentDaysAgo));
    setShowDaysModal(true);
  };

  const handleDaysAgoInputChange = (raw: string) => {
    const digitsOnly = raw.replace(/[^0-9]/g, '');
    if (!digitsOnly) {
      setDaysInputText('');
      setDraftDaysAgo(0);
      return;
    }
    const parsed = parseInt(digitsOnly, 10);
    if (Number.isNaN(parsed) || parsed <= 0) {
      setDaysInputText('1');
      setDraftDaysAgo(1);
      return;
    }
    const clamped = Math.min(30, Math.max(1, parsed));
    setDaysInputText(String(clamped));
    setDraftDaysAgo(clamped);
  };

  const handleSelectQuickDays = (days: number) => {
    setDraftDaysAgo(days);
    setDaysInputText(days === 0 ? '' : String(days));
  };

  const resolvedDraftDateStr = getDateFromDaysAgo(draftDaysAgo);
  const resolvedPreviewLabel =
    draftDaysAgo === 0
      ? `Today · ${formatFriendlyDate(resolvedDraftDateStr)}`
      : draftDaysAgo === 1
        ? `Yesterday · ${formatFriendlyDate(resolvedDraftDateStr)}`
        : `${draftDaysAgo} days ago · ${formatFriendlyDate(resolvedDraftDateStr)}`;

  const handleApplyFilter = () => {
    const targetDate = getDateFromDaysAgo(draftDaysAgo);
    onChangeDate(targetDate);
    setShowDaysModal(false);
  };

  const handlePreviewNoteClick = () => {
    if (!content?.note) return;
    void dataService
      .recordStudentActivity(student.uid, 'note_read', content.note.id, 2)
      .then((updated) => {
        if (updated) onStudentUpdated?.(updated);
      });
    onPreviewNote(content.note, selectedDate);
  };

  const handleDownloadNote = async () => {
    if (!content?.note || downloading) return;
    setDownloading(true);
    setDownloadProgress(15);
    setDownloadDoneName(null);

    try {
      // Step 1 (0-40%): Save offline in IndexedDB
      await offlineDb.saveDownloadedNote({
        id: content.note.id,
        subject_id: subject.id,
        subject_name: subject.name,
        class_id: student.class_id,
        date: selectedDate,
        topic_name: content.note.topic_name,
        short_slug: content.note.short_slug,
        note: content.note,
        downloaded_at: Date.now(),
      });
      setDownloadProgress(40);

      // Step 2 (40-100%): Generate & download Hindi copy-style PDF
      const filename = await exportNoteToPdf(
        siteName,
        subject.name,
        selectedDate,
        content.note,
        (pct) => setDownloadProgress(pct)
      );

      setDownloadDoneName(filename);
      window.setTimeout(() => {
        setDownloading(false);
        setDownloadProgress(0);
      }, 900);
    } catch {
      setDownloading(false);
      setDownloadProgress(0);
    }
  };

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    const hw = activeHwForUpload;
    setActiveHwForUpload(null);

    if (!file || !hw) return;

    // Prevent re-uploading once solved correctly
    if (attemptMap[hw.id] === 'correct') return;

    // Revoke any stale preview URL first
    if (activePreviewUrlRef.current) {
      URL.revokeObjectURL(activePreviewUrlRef.current);
      activePreviewUrlRef.current = null;
    }

    const previewUrl = URL.createObjectURL(file);
    activePreviewUrlRef.current = previewUrl;

    setCheckerSession({
      hw,
      previewUrl,
      checking: true,
      result: null,
      error: null,
      showSolution: false,
    });

    // Strict zero-storage in-memory compression -> AI verify -> immediate base64 discard
    let base64Temp: string | null = null;
    try {
      const compressed = await compressImageFile(file, 960, 0.75);
      base64Temp = compressed.base64;

      const result = await dataService.verifyAnswerPhoto({
        imageBase64: base64Temp,
        mimeType: compressed.mimeType,
        questionText: hw.question_text,
        expectedAnswer: hw.expected_answer,
      });

      // Immediately release base64 string from memory
      base64Temp = null;

      // Live wiring: RTDB hw_stats, persistent IndexedDB attempt state, and 1/4 negative marking (+10 / -2.5)
      void dataService.recordHomeworkAttemptStat(hw.id, result.isCorrect);

      const nextStatus: HomeworkAttemptStatus = result.isCorrect ? 'correct' : 'wrong';
      const updatedAttemptMap = await offlineDb.setHomeworkAttemptStatus(
        student.uid,
        hw.id,
        nextStatus
      );
      setAttemptMap(updatedAttemptMap);

      const updatedProfile = await dataService.recordStudentActivity(
        student.uid,
        result.isCorrect ? 'hw_correct' : 'hw_wrong',
        hw.id,
        result.isCorrect ? 10 : -2.5
      );
      if (updatedProfile) {
        onStudentUpdated?.(updatedProfile);
      }

      setCheckerSession((prev) =>
        prev && prev.hw.id === hw.id
          ? {
              ...prev,
              checking: false,
              result,
              error: null,
              showSolution: false,
            }
          : prev
      );
    } catch (err) {
      base64Temp = null;
      const msg = err instanceof Error ? err.message : 'Unable to verify photo. Please try again.';
      setCheckerSession((prev) =>
        prev && prev.hw.id === hw.id
          ? {
              ...prev,
              checking: false,
              result: null,
              error: msg,
            }
          : prev
      );
    }
  };

  const handleCloseCheckerDone = () => {
    if (checkerSession?.previewUrl) {
      URL.revokeObjectURL(checkerSession.previewUrl);
    }
    if (activePreviewUrlRef.current) {
      URL.revokeObjectURL(activePreviewUrlRef.current);
      activePreviewUrlRef.current = null;
    }
    setCheckerSession(null);
  };

  const isEmptyDay =
    !loading &&
    content !== null &&
    !content.note &&
    content.auto_homework.length === 0 &&
    content.regular_homework.length === 0;

  return (
    <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] pb-12">
      {/* Hidden zero-storage camera & gallery inputs */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onClick={(e) => e.stopPropagation()}
        onChange={handleFilePicked}
        className="hidden"
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        onClick={(e) => e.stopPropagation()}
        onChange={handleFilePicked}
        className="hidden"
      />

      {/* Sticky 56px Header */}
      <header className="sticky top-0 z-20 h-14 px-3 md:px-6 flex items-center justify-between bg-white/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to Home"
          className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all"
        >
          <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
        </button>

        <h1 className="text-[17px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate px-2">
          {subject.name}
        </h1>

        <button
          type="button"
          onClick={handleOpenDaysModal}
          className="h-9 px-3 rounded-full border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1] flex items-center gap-1.5 active:scale-[0.97] transition-all whitespace-nowrap shrink-0"
        >
          <Calendar className="w-3.5 h-3.5" strokeWidth={1.75} />
          <span>Days</span>
        </button>
      </header>

      <div className="max-w-3xl mx-auto px-4 md:px-6 pt-4">
        {loading ? (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3">
              <div className="h-11 rounded-xl skeleton" />
              <div className="h-11 rounded-xl skeleton" />
            </div>
            <div className="h-7 w-32 rounded-lg skeleton mt-6" />
            <div className="h-28 rounded-2xl skeleton" />
            <div className="space-y-2.5">
              <div className="h-5 w-full rounded skeleton" />
              <div className="h-5 w-5/6 rounded skeleton" />
            </div>
          </div>
        ) : isEmptyDay ? (
          /* Clean Empty-Day State (e.g., holiday or date with no recorded class) */
          <div className="mt-4 rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-6 py-10 text-center">
            <div className="w-12 h-12 mx-auto rounded-full bg-zinc-500/10 text-[#64748B] dark:text-[#AAAAAA] flex items-center justify-center mb-3.5">
              <Calendar className="w-5 h-5" strokeWidth={1.75} />
            </div>
            <p className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
              No class or notes recorded on {formatFriendlyDate(selectedDate)}
            </p>
            <p className="mt-1.5 text-xs text-[#64748B] dark:text-[#AAAAAA]">
              Use Days filter to check another date within the last 30 days.
            </p>
            {selectedDate !== todayStr && (
              <button
                type="button"
                onClick={() => onChangeDate(todayStr)}
                className="mt-5 px-5 h-10 rounded-full bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-semibold active:scale-[0.97] transition-all"
              >
                Back to Today
              </button>
            )}
          </div>
        ) : (
          <>
            {/* Notes Action Row (1 horizontal row with 2 equal buttons) */}
            {downloading ? (
              <div className="rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] p-3.5">
                <div className="flex items-center justify-between text-xs font-semibold mb-2">
                  <span className="text-[#0F172A] dark:text-[#F1F1F1]">
                    {downloadProgress < 45 ? 'Saving offline...' : 'Preparing PDF...'}
                  </span>
                  <span className="tabular-nums text-[#2563EB] dark:text-[#3B82F6]">
                    {downloadProgress}%
                  </span>
                </div>
                <div className="w-full h-2.5 rounded-full bg-gray-200 dark:bg-zinc-800 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#2563EB] transition-all duration-200 ease-out"
                    style={{ width: `${downloadProgress}%` }}
                  />
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  disabled={!content?.note}
                  onClick={handlePreviewNoteClick}
                  className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] flex items-center justify-center gap-2 active:scale-[0.97] transition-all disabled:opacity-45 whitespace-nowrap"
                >
                  <BookOpen className="w-4 h-4" strokeWidth={1.75} />
                  <span>Preview Note</span>
                </button>

                <button
                  type="button"
                  disabled={!content?.note}
                  onClick={() => void handleDownloadNote()}
                  className="h-11 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.97] transition-all disabled:opacity-45 whitespace-nowrap"
                >
                  <Download className="w-4 h-4" strokeWidth={1.75} />
                  <span>Download</span>
                </button>
              </div>
            )}

            {downloadDoneName && !downloading && (
              <p className="mt-2 text-xs font-medium text-[#10B981] flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={2} />
                <span>Saved offline &amp; downloaded {downloadDoneName}</span>
              </p>
            )}

            {/* Homework Section */}
            <section className="mt-6">
              <h2 className="text-xl font-bold text-[#0F172A] dark:text-[#F1F1F1] underline underline-offset-8 decoration-2 decoration-blue-500/70 mb-5">
                Home Work
              </h2>

              {/* Part 1: Auto-Generated Homework (ONLY items with Upload Answer button) */}
              {content && content.auto_homework.length > 0 && (
                <div className="space-y-3.5 mb-5">
                  {content.auto_homework.map((hw) => {
                    const attemptStatus: HomeworkAttemptStatus =
                      attemptMap[hw.id] || 'unattempted';

                    return (
                      <div
                        key={hw.id}
                        className="rounded-2xl p-4 bg-[#F8F9FA] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A]"
                      >
                        <div className="flex items-start gap-2.5 text-[15px] font-medium text-[#0F172A] dark:text-[#F1F1F1] font-hindi">
                          <span className="text-[#2563EB] dark:text-[#3B82F6] font-bold mt-0.5">
                            •
                          </span>
                          <span>
                            <MathText text={hw.question_text} />
                          </span>
                        </div>

                        <div className="mt-3.5 pl-4 flex flex-wrap items-center gap-2.5">
                          {attemptStatus === 'correct' ? (
                            /* Locked Green Tick Badge — cannot re-upload once solved */
                            <span className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/15 text-emerald-500 font-semibold text-sm select-none">
                              <Check className="w-4 h-4" strokeWidth={2.5} />
                              <span>Correct</span>
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  if (!navigator.onLine) {
                                    showOfflineToast();
                                    return;
                                  }
                                  setActiveHwForUpload(hw);
                                }}
                                className="h-10 px-4 rounded-xl bg-[#0F172A] dark:bg-white text-white dark:text-[#0F0F0F] text-sm font-semibold inline-flex items-center gap-2 active:scale-[0.97] transition-all"
                              >
                                <Upload className="w-4 h-4" strokeWidth={1.75} />
                                <span>Upload Answer</span>
                              </button>

                              {attemptStatus === 'wrong' && (
                                <span className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-500/15 text-rose-500 text-xs font-semibold select-none">
                                  <X className="w-3.5 h-3.5" strokeWidth={2.5} />
                                  <span>Incorrect</span>
                                </span>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Part 2: Regular Class Homework (STRICTLY NO Upload Answer button) */}
              {content && content.regular_homework.length > 0 && (
                <ol className="space-y-3 text-[15px] text-[#0F172A] dark:text-[#F1F1F1] font-hindi">
                  {content.regular_homework.map((item, idx) => (
                    <li
                      key={item.id}
                      className="flex items-start gap-3 py-1"
                    >
                      <span className="font-sans font-semibold tabular-nums text-[#64748B] dark:text-[#AAAAAA] shrink-0">
                        {idx + 1}.
                      </span>
                      <span className="leading-relaxed">
                        <MathText text={item.question_text} />
                      </span>
                    </li>
                  ))}
                </ol>
              )}

              {content &&
                content.auto_homework.length === 0 &&
                content.regular_homework.length === 0 && (
                  <p className="text-sm text-[#64748B] dark:text-[#AAAAAA] py-4">
                    No homework assigned for {formatFriendlyDate(selectedDate)}.
                  </p>
                )}
            </section>
          </>
        )}
      </div>

      {/* UPGRADE 1: Select Day Modal (1-30 Days Ago Smart Input + Live Resolved Date Preview) */}
      {showDaysModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm p-4 animate-fade-in"
          onClick={() => setShowDaysModal(false)}
        >
          <div
            className="w-[90%] max-w-[340px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                Select Day
              </h3>
              <button
                type="button"
                onClick={() => setShowDaysModal(false)}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            {/* Top Quick Chips: Today & Yesterday */}
            <div className="flex items-center gap-2 mb-4">
              <button
                type="button"
                onClick={() => handleSelectQuickDays(0)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                  draftDaysAgo === 0
                    ? 'bg-[#2563EB] text-white'
                    : 'bg-[#F8F9FA] dark:bg-[#242424] text-[#0F172A] dark:text-[#F1F1F1] border border-[#E5E7EB] dark:border-[#27272A]'
                }`}
              >
                Today
              </button>
              <button
                type="button"
                onClick={() => handleSelectQuickDays(1)}
                className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors ${
                  draftDaysAgo === 1
                    ? 'bg-[#2563EB] text-white'
                    : 'bg-[#F8F9FA] dark:bg-[#242424] text-[#0F172A] dark:text-[#F1F1F1] border border-[#E5E7EB] dark:border-[#27272A]'
                }`}
              >
                Yesterday
              </button>
            </div>

            {/* Days Ago (1 - 30) Numeric Input Row */}
            <div className="flex items-center justify-between gap-3 py-3 border-y border-[#E5E7EB] dark:border-[#27272A]">
              <label
                htmlFor="subject-days-ago-input"
                className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]"
              >
                Days Ago
              </label>
              <input
                id="subject-days-ago-input"
                type="number"
                inputMode="numeric"
                min={1}
                max={30}
                placeholder="1 - 30"
                value={daysInputText}
                onChange={(e) => handleDaysAgoInputChange(e.target.value)}
                className="w-28 h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] px-3 text-center text-sm font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB]"
              />
            </div>

            {/* Live Resolved Date Preview */}
            <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] text-right mt-1.5 tabular-nums">
              {resolvedPreviewLabel}
            </p>

            <button
              type="button"
              onClick={handleApplyFilter}
              className="mt-4 w-full h-11 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-semibold active:scale-[0.97] transition-all"
            >
              Filter
            </button>
          </div>
        </div>
      )}

      {/* Upload Answer 2-Option Picker Modal (Camera / Gallery) */}
      {activeHwForUpload && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm p-4 animate-fade-in"
          onClick={() => setActiveHwForUpload(null)}
        >
          <div
            className="w-[90%] max-w-[320px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                Upload Answer
              </h3>
              <button
                type="button"
                onClick={() => setActiveHwForUpload(null)}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  markFilePickerOpen(20_000);
                  cameraInputRef.current?.click();
                }}
                className="h-24 rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] hover:border-[#2563EB] flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-all"
              >
                <Camera className="w-6 h-6 text-[#2563EB] dark:text-[#3B82F6]" strokeWidth={1.75} />
                <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  Camera
                </span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  markFilePickerOpen(20_000);
                  galleryInputRef.current?.click();
                }}
                className="h-24 rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] hover:border-[#2563EB] flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-all"
              >
                <ImageIcon className="w-6 h-6 text-[#10B981]" strokeWidth={1.75} />
                <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  Gallery
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* UPGRADE 2: Full-Screen Distraction-Free AI Answer Checker Modal */}
      {checkerSession && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Answer Checker"
          className="fixed inset-0 z-50 bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col animate-fade-in"
        >
          {/* Main Content Area (Edge-to-edge on mobile, centered max-w-xl on desktop) */}
          <div className="flex-1 overflow-y-auto px-4 md:px-6 pt-6 pb-8">
            <div className="max-w-xl mx-auto w-full flex flex-col">
              {/* Top Section — Natural Aspect-Ratio Photo Preview (16:9 or 9:16) + Scanning Beam */}
              <div className="flex justify-center">
                <div className="relative inline-flex max-w-full max-h-[38vh] rounded-2xl overflow-hidden border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818]">
                  <img
                    src={checkerSession.previewUrl}
                    alt="Uploaded handwritten solution"
                    className="block max-h-[38vh] w-auto max-w-full object-contain"
                  />

                  {/* Glowing Cyan/Blue AI Scanning Laser Beam (active ONLY while checking) */}
                  {checkerSession.checking && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 bg-sky-500/8"
                    >
                      <div className="animate-scan-beam absolute left-0 right-0 h-14 -translate-y-1/2">
                        <div className="w-full h-full bg-gradient-to-b from-transparent via-cyan-400/25 to-transparent" />
                        <div className="absolute top-1/2 left-0 right-0 h-[2.5px] -translate-y-1/2 bg-gradient-to-r from-cyan-400/30 via-cyan-300 to-blue-400/30 shadow-[0_0_16px_3px_rgba(34,211,238,0.85)]" />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Middle Section — Checking State -> Result State */}
              <div className="mt-6">
                {checkerSession.checking ? (
                  <div className="py-8 text-center">
                    <p className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] animate-pulse">
                      Your answer is checking...
                    </p>
                  </div>
                ) : checkerSession.error ? (
                  <div className="rounded-2xl p-4 bg-rose-500/10 border border-rose-500/25 flex items-start gap-3">
                    <AlertCircle className="w-5 h-5 text-rose-500 shrink-0 mt-0.5" strokeWidth={2} />
                    <div>
                      <p className="text-sm font-bold text-rose-600 dark:text-rose-400">
                        Verification Failed
                      </p>
                      <p className="mt-1 text-sm text-[#0F172A] dark:text-[#F1F1F1]">
                        {checkerSession.error}
                      </p>
                    </div>
                  </div>
                ) : checkerSession.result ? (
                  checkerSession.result.isCorrect ? (
                    /* Case 1 — CORRECT */
                    <div className="rounded-2xl p-5 bg-[#F8F9FA] dark:bg-[#181818] border border-emerald-500/25">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
                          <CheckCircle2 className="w-6 h-6 shrink-0" strokeWidth={2} />
                          <span className="text-lg font-bold tracking-tight">Correct!</span>
                        </div>
                        <span className="inline-flex items-center px-3 py-1 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-xs font-bold tabular-nums shrink-0">
                          +10 pts
                        </span>
                      </div>

                      <p className="mt-3 text-[15px] leading-relaxed text-[#0F172A] dark:text-[#F1F1F1] font-hindi">
                        <MathText text={checkerSession.result.shortReason} />
                      </p>
                    </div>
                  ) : (
                    /* Case 2 — WRONG (Solution STRICTLY HIDDEN behind Look More Accordion) */
                    <div className="rounded-2xl p-5 bg-[#F8F9FA] dark:bg-[#181818] border border-rose-500/25">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 text-rose-600 dark:text-rose-400">
                          <XCircle className="w-6 h-6 shrink-0" strokeWidth={2} />
                          <span className="text-lg font-bold tracking-tight">Wrong Answer</span>
                        </div>
                        <span className="inline-flex items-center px-3 py-1 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 text-xs font-bold tabular-nums shrink-0">
                          -2.5 pts
                        </span>
                      </div>

                      <p className="mt-3 text-[15px] leading-relaxed text-[#0F172A] dark:text-[#F1F1F1] font-hindi">
                        <MathText text={checkerSession.result.shortReason} />
                      </p>

                      {/* Tonal Look More / Look Less Toggle Button */}
                      <div className="mt-4">
                        <button
                          type="button"
                          onClick={() =>
                            setCheckerSession((prev) =>
                              prev ? { ...prev, showSolution: !prev.showSolution } : prev
                            )
                          }
                          aria-expanded={checkerSession.showSolution}
                          className="inline-flex items-center gap-1.5 px-4 h-10 rounded-xl bg-[#FFFFFF] dark:bg-[#242424] border border-[#E5E7EB] dark:border-[#27272A] hover:bg-[#F1F5F9] dark:hover:bg-[#2E2E32] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] active:scale-[0.98] transition-all"
                        >
                          <span>{checkerSession.showSolution ? 'Look Less' : 'Look More'}</span>
                          <ChevronDown
                            className={`w-4 h-4 transition-transform duration-300 ${
                              checkerSession.showSolution ? 'rotate-180' : ''
                            }`}
                            strokeWidth={2}
                          />
                        </button>
                      </div>

                      {/* Smooth Slide-Open Step-by-Step Solution Card */}
                      <div
                        className={`grid transition-all duration-300 ease-out ${
                          checkerSession.showSolution
                            ? 'grid-rows-[1fr] opacity-100 mt-3.5'
                            : 'grid-rows-[0fr] opacity-0 mt-0'
                        }`}
                      >
                        <div className="overflow-hidden">
                          <div className="rounded-xl p-4 bg-blue-500/6 dark:bg-blue-500/10 border border-blue-500/20">
                            <p className="text-xs font-bold uppercase tracking-wide text-[#2563EB] dark:text-[#3B82F6] mb-2">
                              Step-by-Step Solution
                            </p>
                            <p className="text-[14.5px] leading-relaxed text-[#0F172A] dark:text-[#F1F1F1] font-hindi whitespace-pre-line">
                              <MathText text={checkerSession.result.stepByStepSolution} />
                            </p>
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                ) : null}
              </div>
            </div>
          </div>

          {/* Bottom-Right Compact Done Button (appears once checking finishes) */}
          {!checkerSession.checking && (
            <div className="shrink-0 border-t border-[#E5E7EB] dark:border-[#27272A] bg-white/95 dark:bg-[#0F0F0F]/95 px-4 md:px-6 py-4 pb-safe">
              <div className="max-w-xl mx-auto w-full flex justify-end">
                <button
                  type="button"
                  onClick={handleCloseCheckerDone}
                  className="px-6 h-11 rounded-full bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold shadow-md active:scale-[0.97] transition-all"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {offlineToast && (
        <div
          role="status"
          className="fixed bottom-12 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-medium shadow-md animate-fade-in whitespace-nowrap"
        >
          {offlineToast}
        </div>
      )}
    </div>
  );
};
