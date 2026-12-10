import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  FileText,
  Globe,
  Image as ImageIcon,
  Loader2,
  Plus,
  X,
} from 'lucide-react';
import type {
  CreateTestDraftCheckpoint,
  StudentProfile,
  SubjectItem,
  TestFeedCardItem,
} from '../types';
import { compressImageFile } from '../lib/cloudinary';
import { markFilePickerOpen } from '../lib/nativeBackHandler';
import { offlineDb } from '../lib/offlineDb';
import {
  formatCleanStudentAiError,
  getOrderedStudentApiKeys,
  incrementStudentDailyTestCreateCount,
} from '../lib/studentAiRouter';
import { testFeedService } from '../lib/testFeedService';
import { CustomSelect } from './CustomSelect';

interface CreateTestModalProps {
  isOpen: boolean;
  student: StudentProfile;
  classNameLabel: string;
  subjects: SubjectItem[];
  onClose: () => void;
  onTestCreated: (card: TestFeedCardItem) => void;
  onStartTest: (testId: string) => void;
}

type LocalSourceKind = 'image' | 'pdf' | 'url';

interface LocalSourceItem {
  id: string;
  kind: LocalSourceKind;
  label: string;
  progress: number; // 0..100
  loading: boolean;
  // Image-only temporary in-memory fields (NEVER uploaded to DB!)
  base64?: string;
  mimeType?: string;
  objectUrl?: string;
  // PDF-only temporary in-memory extracted text (capped 12,000 chars)
  extractedText?: string;
  // URL-only field
  url?: string;
}

type StageStatus = 'idle' | 'active' | 'done' | 'error';

/**
 * Lightweight, safe client-side PDF plain-text extractor (0 network calls, 0 server upload).
 * Extracts readable text literals from PDF streams & falls back cleanly to filename metadata
 * for scanned/compressed PDFs, capped strictly at 12,000 characters.
 */
async function extractPdfTextLocally(
  file: File,
  onProgress: (pct: number) => void
): Promise<string> {
  onProgress(18);
  const buffer = await file.arrayBuffer();
  onProgress(52);

  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('latin1');
  const raw = decoder.decode(bytes.subarray(0, Math.min(bytes.length, 2_500_000)));
  onProgress(76);

  const chunks: string[] = [];
  // Extract text tokens inside PDF text blocks (Tj / TJ / parentheses literals)
  const literalRegex = /\(([^()\\]{2,240}(?:\\.[^()\\]{0,120})*)\)/g;
  let match: RegExpExecArray | null;
  let collectedLen = 0;

  while ((match = literalRegex.exec(raw)) !== null && collectedLen < 12_000) {
    const cleaned = match[1]
      .replace(/\\n/g, ' ')
      .replace(/\\r/g, ' ')
      .replace(/\\t/g, ' ')
      .replace(/\\([()\\])/g, '$1')
      .replace(/[^\x20-\x7E\u0900-\u097F]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (cleaned.length >= 3 && /[A-Za-z\u0900-\u097F]/.test(cleaned)) {
      chunks.push(cleaned);
      collectedLen += cleaned.length + 1;
    }
  }

  onProgress(100);
  const joined = chunks.join(' ').slice(0, 12_000).trim();
  if (joined.length >= 40) return joined;
  return `PDF Study Document: ${file.name}`;
}

function normalizeSafeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export const CreateTestModal: React.FC<CreateTestModalProps> = ({
  isOpen,
  student,
  classNameLabel,
  subjects,
  onClose,
  onTestCreated,
  onStartTest,
}) => {
  const defaultSubject = subjects[0]?.name || 'Maths';

  const [subject, setSubject] = useState<string>(defaultSubject);
  const [questionCountStr, setQuestionCountStr] = useState<string>('10');
  const [testName, setTestName] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [fromClassBook, setFromClassBook] = useState<boolean>(true);
  const [lessonName, setLessonName] = useState<string>('');

  // Multi-source local strip (max 5 sources — strictly in-memory!)
  const [sources, setSources] = useState<LocalSourceItem[]>([]);
  const sourcesRef = useRef<LocalSourceItem[]>([]);
  sourcesRef.current = sources;

  const [chooserOpen, setChooserOpen] = useState(false);
  const [urlInputOpen, setUrlInputOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [previewUrlTarget, setPreviewUrlTarget] = useState<string | null>(null);

  // 3-Stage Check Resources Engine state (Checkpointed & Resumable!)
  const [runningCheck, setRunningCheck] = useState(false);
  const [stagesVisible, setStagesVisible] = useState(false);
  const [stage1, setStage1] = useState<StageStatus>('idle');
  const [stage2, setStage2] = useState<StageStatus>('idle');
  const [stage3, setStage3] = useState<StageStatus>('idle');
  const [formError, setFormError] = useState<string | null>(null);
  const [createdTestId, setCreatedTestId] = useState<string | null>(null);
  const [parallelActive, setParallelActive] = useState(false);

  // Persisted Stage 1 & Stage 2 Checkpoints (never lose completed stages on Retry/Resume!)
  const checkpointRef = useRef<{
    stage1Done: boolean;
    stage2Done: boolean;
    cleanedTopic: string;
    extractedSummary: string;
    researchSummary: string;
  }>({
    stage1Done: false,
    stage2Done: false,
    cleanedTopic: '',
    extractedSummary: '',
    researchSummary: '',
  });

  const abortRef = useRef<AbortController | null>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);

  const subjectOptions = useMemo(() => {
    const names = subjects.map((s) => s.name).filter(Boolean);
    if (names.length > 0) return names;
    return ['Maths', 'Science', 'Hindi', 'English', 'Social Science'];
  }, [subjects]);

  // Strict immediate memory cleanup for all local PDF text & Image ObjectURLs/base64
  const purgeAllLocalSourcesFromMemory = () => {
    for (const src of sourcesRef.current) {
      if (src.objectUrl) {
        try {
          URL.revokeObjectURL(src.objectUrl);
        } catch {
          // ignore
        }
      }
      src.base64 = undefined;
      src.extractedText = undefined;
    }
    setSources([]);
  };

  const resetCheckpoints = (clearStoredDraft = true) => {
    checkpointRef.current = {
      stage1Done: false,
      stage2Done: false,
      cleanedTopic: '',
      extractedSummary: '',
      researchSummary: '',
    };
    setStagesVisible(false);
    setStage1('idle');
    setStage2('idle');
    setStage3('idle');
    setParallelActive(false);
    setFormError(null);
    if (clearStoredDraft) {
      void offlineDb.clearCreateTestDraft();
    }
  };

  const invalidateCheckpointOnEdit = () => {
    if (
      checkpointRef.current.stage1Done ||
      checkpointRef.current.stage2Done ||
      stagesVisible
    ) {
      resetCheckpoints(true);
    } else if (formError) {
      setFormError(null);
    }
  };

  // Hydrate unfinished resumable checkpoint draft if present, or reset cleanly on open
  useEffect(() => {
    if (isOpen) {
      let active = true;
      setFormError(null);
      setRunningCheck(false);
      setCreatedTestId(null);
      setChooserOpen(false);
      setUrlInputOpen(false);
      setPreviewUrlTarget(null);
      setParallelActive(false);

      void offlineDb.getCreateTestDraft(student.uid).then((draft) => {
        if (!active) return;
        if (draft && (draft.stage1Done || draft.stage2Done)) {
          setSubject(
            subjectOptions.includes(draft.subject)
              ? draft.subject
              : subjectOptions[0] || 'Maths'
          );
          setQuestionCountStr(String(draft.totalQuestions || 10));
          setTestName(draft.title || '');
          setDescription(draft.description || '');
          setFromClassBook(Boolean(draft.fromClassBook));
          setLessonName(draft.lesson || '');
          checkpointRef.current = {
            stage1Done: Boolean(draft.stage1Done),
            stage2Done: Boolean(draft.stage2Done),
            cleanedTopic: draft.cleanedTopic || '',
            extractedSummary: draft.extractedSummary || '',
            researchSummary: draft.researchSummary || '',
          };
          setStagesVisible(true);
          setStage1(draft.stage1Done ? 'done' : 'idle');
          setStage2(draft.stage2Done ? 'done' : 'idle');
          setStage3('idle');
        } else {
          setSubject(subjectOptions[0] || 'Maths');
          setQuestionCountStr('10');
          setTestName('');
          setDescription('');
          setFromClassBook(true);
          setLessonName('');
          checkpointRef.current = {
            stage1Done: false,
            stage2Done: false,
            cleanedTopic: '',
            extractedSummary: '',
            researchSummary: '',
          };
          setStagesVisible(false);
          setStage1('idle');
          setStage2('idle');
          setStage3('idle');
        }
      });

      return () => {
        active = false;
      };
    } else {
      abortRef.current?.abort();
      purgeAllLocalSourcesFromMemory();
    }
  }, [isOpen, student.uid, subjectOptions]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      purgeAllLocalSourcesFromMemory();
    };
  }, []);

  if (!isOpen) return null;

  const handleCloseClean = () => {
    abortRef.current?.abort();
    purgeAllLocalSourcesFromMemory();
    onClose();
  };

  const clampQuestionCount = (raw: string): number => {
    const parsed = parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return 10;
    return Math.max(5, Math.min(30, parsed));
  };

  const handleRemoveSource = (id: string) => {
    invalidateCheckpointOnEdit();
    setSources((prev) => {
      const target = prev.find((s) => s.id === id);
      if (target?.objectUrl) {
        try {
          URL.revokeObjectURL(target.objectUrl);
        } catch {
          // ignore
        }
      }
      return prev.filter((s) => s.id !== id);
    });
  };

  const handlePickImage = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    setChooserOpen(false);
    if (files.length === 0) return;
    invalidateCheckpointOnEdit();

    const slotsLeft = Math.max(0, 5 - sourcesRef.current.length);
    const chosen = files.slice(0, slotsLeft);

    for (let i = 0; i < chosen.length; i++) {
      const file = chosen[i];
      if (!file.type.startsWith('image/')) continue;

      const id = `src_img_${Date.now()}_${i}`;
      const objectUrl = URL.createObjectURL(file);

      setSources((prev) => [
        ...prev,
        {
          id,
          kind: 'image',
          label: file.name,
          progress: 28,
          loading: true,
          objectUrl,
        },
      ]);

      try {
        const compressed = await compressImageFile(file, 960, 0.75);
        setSources((prev) =>
          prev.map((item) =>
            item.id === id
              ? {
                  ...item,
                  base64: compressed.base64,
                  mimeType: compressed.mimeType,
                  progress: 100,
                  loading: false,
                }
              : item
          )
        );
      } catch {
        handleRemoveSource(id);
        setFormError('Could not process selected image.');
      }
    }
  };

  const handlePickPdf = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    setChooserOpen(false);
    if (files.length === 0) return;
    invalidateCheckpointOnEdit();

    const slotsLeft = Math.max(0, 5 - sourcesRef.current.length);
    const chosen = files.slice(0, slotsLeft);

    for (let i = 0; i < chosen.length; i++) {
      const file = chosen[i];
      const id = `src_pdf_${Date.now()}_${i}`;

      setSources((prev) => [
        ...prev,
        {
          id,
          kind: 'pdf',
          label: file.name,
          progress: 10,
          loading: true,
        },
      ]);

      try {
        const text = await extractPdfTextLocally(file, (pct) => {
          setSources((prev) =>
            prev.map((item) => (item.id === id ? { ...item, progress: pct } : item))
          );
        });
        setSources((prev) =>
          prev.map((item) =>
            item.id === id
              ? {
                  ...item,
                  extractedText: text,
                  progress: 100,
                  loading: false,
                }
              : item
          )
        );
      } catch {
        handleRemoveSource(id);
        setFormError('Could not read selected PDF file.');
      }
    }
  };

  const handleSaveUrlSource = (e: React.FormEvent) => {
    e.preventDefault();
    if (sourcesRef.current.length >= 5) {
      setUrlInputOpen(false);
      return;
    }
    const safe = normalizeSafeUrl(urlDraft);
    if (!safe) {
      setUrlError('Please enter a valid web URL (e.g. https://...)');
      return;
    }
    invalidateCheckpointOnEdit();
    setSources((prev) => [
      ...prev,
      {
        id: `src_url_${Date.now()}`,
        kind: 'url',
        label: 'Source URL',
        url: safe,
        progress: 100,
        loading: false,
      },
    ]);
    setUrlDraft('');
    setUrlError(null);
    setUrlInputOpen(false);
  };

  const persistCheckpoint = async (
    cleanTitle: string,
    cleanDesc: string,
    cleanLesson: string,
    qCount: number
  ) => {
    const draft: CreateTestDraftCheckpoint = {
      id: 'active_draft',
      uid: student.uid,
      subject,
      totalQuestions: qCount,
      title: cleanTitle,
      description: cleanDesc,
      fromClassBook,
      lesson: fromClassBook ? cleanLesson : '',
      stage1Done: checkpointRef.current.stage1Done,
      stage2Done: checkpointRef.current.stage2Done,
      cleanedTopic: checkpointRef.current.cleanedTopic,
      extractedSummary: checkpointRef.current.extractedSummary,
      researchSummary: checkpointRef.current.researchSummary,
      updatedAt: Date.now(),
    };
    await offlineDb.saveCreateTestDraft(draft);
  };

  const handleCheckResources = async () => {
    if (runningCheck) return;
    if (createdTestId) {
      onStartTest(createdTestId);
      return;
    }

    const cleanTitle = testName.trim();
    const cleanDesc = description.trim();
    const cleanLesson = lessonName.trim();
    const qCount = clampQuestionCount(questionCountStr);
    setQuestionCountStr(String(qCount));

    if (cleanTitle.length < 2) {
      setFormError('Please enter a Test Name.');
      return;
    }
    if (fromClassBook && cleanLesson.length === 0 && cleanDesc.length === 0 && sources.length === 0) {
      setFormError('Please enter Lesson name or describe the topic.');
      return;
    }
    if (sources.some((s) => s.loading)) {
      setFormError('Please wait until attached sources finish reading.');
      return;
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setFormError('Network disconnected — Tap Resume when back online');
      return;
    }

    // Check student's local BYOK keys (never drains Admin keys!)
    const { allKeys, healthyKeys } = await getOrderedStudentApiKeys();
    if (allKeys.length === 0) {
      setFormError('Add your free API key first in Profile → Setting → API Setup');
      return;
    }

    const useParallelMode = healthyKeys.length >= 2;
    setParallelActive(useParallelMode);
    setFormError(null);
    setRunningCheck(true);
    setStagesVisible(true);

    // Keep already-completed emerald ✓ stages untouched when Resuming!
    if (!checkpointRef.current.stage1Done) {
      setStage1('active');
      setStage2('idle');
      setStage3('idle');
    } else if (!checkpointRef.current.stage2Done) {
      setStage1('done');
      setStage2('active');
      setStage3(useParallelMode ? 'active' : 'idle');
    } else {
      setStage1('done');
      setStage2('done');
      setStage3('active');
    }

    const controller = new AbortController();
    abortRef.current = controller;

    // Gather temporary in-memory source payloads
    const imagePayloads = sources
      .filter((s) => s.kind === 'image' && s.base64)
      .map((s) => ({ base64: s.base64!, mimeType: s.mimeType || 'image/jpeg' }));
    const pdfTexts = sources
      .filter((s) => s.kind === 'pdf' && s.extractedText)
      .map((s) => s.extractedText!);
    const urlList = sources
      .filter((s) => s.kind === 'url' && s.url)
      .map((s) => s.url!);

    try {
      // STAGE 1: Analyzing Entered Information & Sources (SKIP if already checkpointed ✓!)
      if (!checkpointRef.current.stage1Done) {
        setStage1('active');
        const s1 = await testFeedService.runCreateTestStage1Analyze({
          title: cleanTitle,
          subject,
          className: classNameLabel,
          description: cleanDesc,
          lesson: fromClassBook ? cleanLesson : '',
          fromClassBook,
          totalQuestions: qCount,
          sourceTexts: pdfTexts,
          sourceUrls: urlList,
          images: imagePayloads,
          preferredKeyIndex: 0,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        checkpointRef.current.stage1Done = true;
        checkpointRef.current.cleanedTopic = s1.cleanedTopic || cleanTitle;
        checkpointRef.current.extractedSummary = s1.extractedSummary || cleanDesc || cleanTitle;
        await persistCheckpoint(cleanTitle, cleanDesc, cleanLesson, qCount);
        setStage1('done');
      }

      const effectiveTopic = checkpointRef.current.cleanedTopic || cleanTitle;
      const effectiveExtracted =
        checkpointRef.current.extractedSummary || cleanDesc || cleanTitle;
      const weakTopics = await testFeedService.getLocalWeakSubjects(student);

      // PARALLEL MULTI-KEY MODE (2+ healthy student keys):
      // Run Stage 2 (Research on Key #2) AND Stage 3 Question Drafting (Key #3/Key #1) in parallel!
      if (useParallelMode && !checkpointRef.current.stage2Done) {
        setStage2('active');
        setStage3('active');
        const draftTestId = `test_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

        const [stage2Res, stage3DraftRes] = await Promise.allSettled([
          testFeedService.runCreateTestStage2Research({
            title: effectiveTopic,
            subject,
            className: classNameLabel,
            description: cleanDesc,
            lesson: fromClassBook ? cleanLesson : '',
            fromClassBook,
            totalQuestions: qCount,
            extractedSummary: effectiveExtracted,
            preferredKeyIndex: 1,
            signal: controller.signal,
          }),
          testFeedService.runCreateTestStage3DraftQuestions({
            testId: draftTestId,
            title: cleanTitle,
            subject,
            className: classNameLabel,
            description: cleanDesc,
            fromClassBook,
            lesson: fromClassBook ? cleanLesson : '',
            totalQuestions: qCount,
            contextSummary: effectiveExtracted,
            weakTopics,
            preferredKeyIndex: healthyKeys.length >= 3 ? 2 : 0,
            signal: controller.signal,
          }),
        ]);

        if (controller.signal.aborted) return;

        // Save Stage 2 checkpoint immediately if Stage 2 succeeded (even if Stage 3 paused!)
        if (stage2Res.status === 'fulfilled') {
          checkpointRef.current.stage2Done = true;
          checkpointRef.current.researchSummary = stage2Res.value;
          await persistCheckpoint(cleanTitle, cleanDesc, cleanLesson, qCount);
          setStage2('done');
        } else {
          setStage2('error');
        }

        // If both succeeded -> Publish immediately!
        if (stage2Res.status === 'fulfilled' && stage3DraftRes.status === 'fulfilled') {
          const { card } = await testFeedService.publishPreparedTest({
            testId: draftTestId,
            student,
            classId: student.class_id,
            className: classNameLabel,
            title: cleanTitle,
            subject,
            description: cleanDesc,
            fromClassBook,
            lesson: fromClassBook ? cleanLesson : '',
            totalQuestions: qCount,
            sourceContextSummary: checkpointRef.current.researchSummary || effectiveExtracted,
            questions: stage3DraftRes.value,
          });
          if (controller.signal.aborted) return;

          setStage3('done');
          setCreatedTestId(card.id);
          await incrementStudentDailyTestCreateCount(student.uid);
          await offlineDb.clearCreateTestDraft();
          onTestCreated(card);
          purgeAllLocalSourcesFromMemory();
          return;
        }

        // Partial or full failure in parallel step -> keep completed green ✓ stages & expose Resume!
        if (stage2Res.status === 'fulfilled' && stage3DraftRes.status === 'rejected') {
          setStage3('error');
          throw stage3DraftRes.reason;
        }
        if (stage2Res.status === 'rejected') {
          setStage3(stage3DraftRes.status === 'rejected' ? 'error' : 'idle');
          throw stage2Res.reason;
        }
      }

      // SINGLE-KEY SEQUENTIAL MODE (or Resuming from Stage 3 after Stage 2 ✓!)
      // STAGE 2: Research Concept & Knowledge Base (SKIP if already checkpointed ✓!)
      if (!checkpointRef.current.stage2Done) {
        setStage2('active');
        const researchedSummary = await testFeedService.runCreateTestStage2Research({
          title: effectiveTopic,
          subject,
          className: classNameLabel,
          description: cleanDesc,
          lesson: fromClassBook ? cleanLesson : '',
          fromClassBook,
          totalQuestions: qCount,
          extractedSummary: effectiveExtracted,
          preferredKeyIndex: useParallelMode ? 1 : 0,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;

        checkpointRef.current.stage2Done = true;
        checkpointRef.current.researchSummary = researchedSummary;
        await persistCheckpoint(cleanTitle, cleanDesc, cleanLesson, qCount);
        setStage2('done');
      }

      // STAGE 3: Preparing First 5 Adaptive Questions + Publish to RTDB
      setStage3('active');
      const { card } = await testFeedService.runCreateTestStage3AndPublish({
        student,
        classId: student.class_id,
        className: classNameLabel,
        title: cleanTitle,
        subject,
        description: cleanDesc,
        fromClassBook,
        lesson: fromClassBook ? cleanLesson : '',
        totalQuestions: qCount,
        sourceContextSummary:
          checkpointRef.current.researchSummary || effectiveExtracted,
        weakTopics,
        preferredKeyIndex: useParallelMode ? (healthyKeys.length >= 3 ? 2 : 1) : 0,
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;

      setStage3('done');
      setCreatedTestId(card.id);
      // Increment today's 3-test creation quota ONLY when Stage 3 completes & publishes!
      await incrementStudentDailyTestCreateCount(student.uid);
      await offlineDb.clearCreateTestDraft();
      onTestCreated(card);

      // STRICT IMMEDIATE MEMORY CLEANUP: 0 MB left behind after Stage 3 completes!
      purgeAllLocalSourcesFromMemory();
    } catch (err) {
      if (err instanceof Error && err.message === 'CANCELLED') return;
      setFormError(formatCleanStudentAiError(err));
      setStage1((s) => (s === 'active' ? 'error' : s));
      setStage2((s) => (s === 'active' ? 'error' : s));
      setStage3((s) => (s === 'active' ? 'error' : s));
    } finally {
      setRunningCheck(false);
    }
  };

  const renderStageIcon = (status: StageStatus) => {
    if (status === 'done') {
      return <CheckCircle2 className="w-[18px] h-[18px] text-emerald-500 shrink-0" strokeWidth={2} />;
    }
    if (status === 'active') {
      return (
        <Loader2
          className="w-[18px] h-[18px] text-blue-600 dark:text-blue-400 animate-spin shrink-0"
          strokeWidth={2}
        />
      );
    }
    if (status === 'error') {
      return <AlertCircle className="w-[18px] h-[18px] text-rose-500 shrink-0" strokeWidth={2} />;
    }
    return (
      <span className="w-[18px] h-[18px] rounded-full border-2 border-[#CBD5E1] dark:border-[#3F3F46] shrink-0" />
    );
  };

  const isLockedAfterCreation = Boolean(createdTestId) || runningCheck;

  return (
    <div className="fixed inset-0 z-50 bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col overflow-hidden animate-fade-in">
      {/* Hidden local file pickers (0 Firebase/Cloudinary upload) */}
      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        multiple
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => void handlePickPdf(e)}
        className="hidden"
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        onClick={(e) => e.stopPropagation()}
        onChange={(e) => void handlePickImage(e)}
        className="hidden"
      />

      {/* Sticky 56px Header */}
      <header className="sticky top-0 z-10 h-14 px-4 md:px-6 bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-between gap-3">
        <h1 className="text-[14px] md:text-[15px] font-semibold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate">
          Enter all information for create test
        </h1>
        <button
          type="button"
          onClick={handleCloseClean}
          aria-label="Close create test"
          className="w-9 h-9 -mr-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.94] transition-all shrink-0"
        >
          <X className="w-5 h-5" strokeWidth={1.75} />
        </button>
      </header>

      {/* Scrollable Form Body */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-2xl mx-auto w-full px-4 py-4 space-y-4 pb-8">
          {/* Row 1: Subject Dropdown + Questions Count (5..30) */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="create-test-subject"
                className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
              >
                Choose Subject
              </label>
              <CustomSelect
                id="create-test-subject"
                title="Choose Subject"
                disabled={isLockedAfterCreation}
                value={subject}
                onChange={(val) => {
                  setSubject(val);
                  invalidateCheckpointOnEdit();
                }}
                triggerClassName="w-full h-12 px-3 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] focus:outline-none focus:border-[#2563EB] disabled:opacity-60 flex items-center justify-between gap-2 text-left cursor-pointer"
                options={subjectOptions.map((name) => ({ value: name, label: name }))}
              />
            </div>

            <div>
              <label
                htmlFor="create-test-questions"
                className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
              >
                Questions (Max 30)
              </label>
              <input
                id="create-test-questions"
                type="number"
                inputMode="numeric"
                min={5}
                max={30}
                disabled={isLockedAfterCreation}
                value={questionCountStr}
                onChange={(e) => {
                  setQuestionCountStr(e.target.value);
                  invalidateCheckpointOnEdit();
                }}
                onBlur={() => setQuestionCountStr(String(clampQuestionCount(questionCountStr)))}
                placeholder="5 - 30"
                className="w-full h-12 px-3.5 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] text-sm font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1] focus:outline-none focus:border-[#2563EB] disabled:opacity-60"
              />
            </div>
          </div>

          {/* Row 2: Full-width Test Name */}
          <div>
            <label
              htmlFor="create-test-name"
              className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
            >
              Test Name
            </label>
            <input
              id="create-test-name"
              type="text"
              maxLength={100}
              disabled={isLockedAfterCreation}
              value={testName}
              onChange={(e) => {
                setTestName(e.target.value);
                invalidateCheckpointOnEdit();
              }}
              placeholder="e.g., Number System Chapter Quiz"
              className="w-full h-12 px-3.5 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] text-sm font-medium font-hindi text-[#0F172A] dark:text-[#F1F1F1] placeholder:font-sans placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB] disabled:opacity-60"
            />
          </div>

          {/* Row 3: Full-width Describe Topic */}
          <div>
            <label
              htmlFor="create-test-desc"
              className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
            >
              Describe Topic
            </label>
            <textarea
              id="create-test-desc"
              disabled={isLockedAfterCreation}
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                invalidateCheckpointOnEdit();
              }}
              placeholder="Mention key subtopics, formulas, or exam focus..."
              className="w-full min-h-[88px] p-3.5 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] text-sm font-hindi text-[#0F172A] dark:text-[#F1F1F1] placeholder:font-sans placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB] resize-y leading-relaxed disabled:opacity-60"
            />
          </div>

          {/* Row 4: From Class Book? (Yes/No segmented pill) + Enter Lesson */}
          <div className="grid grid-cols-2 gap-3 items-end">
            <div>
              <span className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5">
                From Class Book?
              </span>
              <div className="h-12 p-1 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] grid grid-cols-2 gap-1">
                <button
                  type="button"
                  disabled={isLockedAfterCreation}
                  onClick={() => {
                    setFromClassBook(true);
                    invalidateCheckpointOnEdit();
                  }}
                  className={`rounded-lg text-xs font-semibold transition-all ${
                    fromClassBook
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#64748B] dark:text-[#AAAAAA]'
                  }`}
                >
                  Yes
                </button>
                <button
                  type="button"
                  disabled={isLockedAfterCreation}
                  onClick={() => {
                    setFromClassBook(false);
                    invalidateCheckpointOnEdit();
                  }}
                  className={`rounded-lg text-xs font-semibold transition-all ${
                    !fromClassBook
                      ? 'bg-[#2563EB] text-white shadow-sm'
                      : 'text-[#64748B] dark:text-[#AAAAAA]'
                  }`}
                >
                  No
                </button>
              </div>
            </div>

            <div>
              <label
                htmlFor="create-test-lesson"
                className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
              >
                Enter Lesson
              </label>
              <input
                id="create-test-lesson"
                type="text"
                maxLength={100}
                disabled={!fromClassBook || isLockedAfterCreation}
                value={lessonName}
                onChange={(e) => {
                  setLessonName(e.target.value);
                  invalidateCheckpointOnEdit();
                }}
                placeholder={fromClassBook ? 'e.g., Lesson 1' : 'Not from book'}
                className={`w-full h-12 px-3.5 rounded-xl border text-sm font-medium font-hindi placeholder:font-sans focus:outline-none transition-all ${
                  fromClassBook
                    ? 'border-blue-500/40 bg-[#F8F9FA] dark:bg-[#181818] text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:border-[#2563EB]'
                    : 'border-[#E5E7EB] dark:border-[#27272A] bg-[#F1F5F9]/60 dark:bg-[#141414] text-[#94A3B8] dark:text-[#555555] cursor-not-allowed'
                }`}
              />
            </div>
          </div>

          {/* Row 5: Horizontal Scrollable Multi-Source Strip (Max 5 Sources) */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]">
                Study Sources (Optional · {sources.length}/5)
              </span>
            </div>

            <div className="flex items-center gap-3 overflow-x-auto no-scrollbar py-1">
              {sources.map((src) => (
                <div
                  key={src.id}
                  onClick={() => {
                    if (src.kind === 'url' && src.url) {
                      setPreviewUrlTarget(src.url);
                    }
                  }}
                  role={src.kind === 'url' ? 'button' : undefined}
                  tabIndex={src.kind === 'url' ? 0 : undefined}
                  className={`w-[96px] h-[96px] rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] relative shrink-0 flex flex-col items-center justify-center p-2 overflow-hidden ${
                    src.kind === 'url'
                      ? 'cursor-pointer hover:border-blue-500/60 active:scale-[0.97] transition-all'
                      : ''
                  }`}
                >
                  {!isLockedAfterCreation && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveSource(src.id);
                      }}
                      aria-label="Remove source"
                      className="absolute top-1.5 right-1.5 z-10 w-5 h-5 rounded-full bg-black/65 text-white flex items-center justify-center hover:bg-black/85 active:scale-[0.92]"
                    >
                      <X className="w-3 h-3" strokeWidth={2.2} />
                    </button>
                  )}

                  {src.kind === 'image' && (
                    <>
                      {src.objectUrl && (
                        <img
                          src={src.objectUrl}
                          alt="Attached study page"
                          className="absolute inset-0 w-full h-full object-cover"
                        />
                      )}
                      {src.loading && (
                        <span className="relative z-10 px-1.5 py-0.5 rounded-full bg-black/70 text-white text-[10px] font-bold tabular-nums">
                          {src.progress}%
                        </span>
                      )}
                    </>
                  )}

                  {src.kind === 'pdf' && (
                    <>
                      <div className="w-9 h-9 rounded-xl bg-rose-500/15 text-rose-500 flex items-center justify-center">
                        <FileText className="w-5 h-5" strokeWidth={1.75} />
                      </div>
                      <p className="mt-1.5 text-[10px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] text-center line-clamp-2 leading-tight w-full">
                        {src.label}
                      </p>
                      {src.loading && (
                        <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded-full bg-blue-600 text-white text-[9px] font-bold tabular-nums">
                          {src.progress}%
                        </span>
                      )}
                    </>
                  )}

                  {src.kind === 'url' && (
                    <>
                      <div className="w-9 h-9 rounded-xl bg-blue-500/15 text-blue-600 dark:text-blue-400 flex items-center justify-center">
                        <Globe className="w-5 h-5" strokeWidth={1.75} />
                      </div>
                      <p className="mt-1.5 text-[11px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] text-center">
                        Source URL
                      </p>
                    </>
                  )}
                </div>
              ))}

              {/* Trailing "+" Add Source Tile */}
              {sources.length < 5 && !isLockedAfterCreation && (
                <button
                  type="button"
                  onClick={() => setChooserOpen(true)}
                  className="w-[96px] h-[96px] rounded-2xl border-2 border-dashed border-gray-300 dark:border-zinc-700 hover:border-blue-500 bg-[#F8F9FA]/60 dark:bg-[#181818]/60 flex flex-col items-center justify-center gap-1 shrink-0 cursor-pointer text-[#64748B] dark:text-[#AAAAAA] hover:text-blue-600 dark:hover:text-blue-400 active:scale-[0.97] transition-all"
                >
                  <Plus className="w-5 h-5" strokeWidth={1.75} />
                  <span className="text-[11px] font-semibold">Add Source</span>
                </button>
              )}
            </div>
          </div>

          {formError && (
            <p className="text-xs font-medium text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
              <AlertCircle className="w-3.5 h-3.5 shrink-0" strokeWidth={2} />
              <span>{formError}</span>
            </p>
          )}
        </div>
      </div>

      {/* Bottom Sticky Action Dock */}
      <div className="sticky bottom-0 z-10 border-t border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF]/95 dark:bg-[#181818]/95 backdrop-blur-md">
        <div className="max-w-2xl mx-auto w-full p-4 space-y-3">
          {/* 3-Stage Live Progress Card (Checkpointed & Resumable) */}
          {stagesVisible && (
            <div className="rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#121212] p-3 space-y-2.5 text-xs font-medium animate-fade-in">
              {(parallelActive || (!runningCheck && !createdTestId && stage1 === 'done')) && (
                <div className="flex items-center justify-between text-[11px] pb-0.5">
                  <span className="font-semibold text-[#64748B] dark:text-[#AAAAAA]">
                    {parallelActive && runningCheck
                      ? 'Multi-Key Parallel Boost Active'
                      : stage1 === 'done' && !createdTestId
                        ? 'Checkpoint saved'
                        : ''}
                  </span>
                  {!runningCheck && !createdTestId && stage1 === 'done' && (
                    <button
                      type="button"
                      onClick={() => resetCheckpoints(true)}
                      className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 hover:underline"
                    >
                      Start Fresh
                    </button>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2.5">
                {renderStageIcon(stage1)}
                <span
                  className={
                    stage1 === 'done'
                      ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                      : stage1 === 'error'
                        ? 'text-rose-500'
                        : stage1 === 'active'
                          ? 'text-[#0F172A] dark:text-[#F1F1F1] font-semibold'
                          : 'text-[#64748B] dark:text-[#AAAAAA]'
                  }
                >
                  Analyzing Entered Information &amp; Sources
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                {renderStageIcon(stage2)}
                <span
                  className={
                    stage2 === 'done'
                      ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                      : stage2 === 'error'
                        ? 'text-rose-500'
                        : stage2 === 'active'
                          ? 'text-[#0F172A] dark:text-[#F1F1F1] font-semibold'
                          : 'text-[#64748B] dark:text-[#AAAAAA]'
                  }
                >
                  Researching Concept &amp; Knowledge Base
                </span>
              </div>

              <div className="flex items-center gap-2.5">
                {renderStageIcon(stage3)}
                <span
                  className={
                    stage3 === 'done'
                      ? 'text-emerald-600 dark:text-emerald-400 font-semibold'
                      : stage3 === 'error'
                        ? 'text-rose-500'
                        : stage3 === 'active'
                          ? 'text-[#0F172A] dark:text-[#F1F1F1] font-semibold'
                          : 'text-[#64748B] dark:text-[#AAAAAA]'
                  }
                >
                  Preparing First 5 Adaptive Questions
                </span>
              </div>
            </div>
          )}

          {/* Full-Width Primary Button ("Check Resources" -> "Resume from Stage 2/3" -> "Get Start") */}
          <button
            type="button"
            disabled={runningCheck}
            onClick={() => void handleCheckResources()}
            className={`w-full h-12 rounded-xl font-semibold text-[15px] text-white flex items-center justify-center gap-2 shadow-md active:scale-[0.98] transition-all disabled:opacity-65 ${
              createdTestId
                ? 'bg-emerald-600 hover:bg-emerald-700'
                : 'bg-[#2563EB] hover:bg-blue-700'
            }`}
          >
            {runningCheck ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                <span>
                  {checkpointRef.current.stage1Done
                    ? 'Resuming Resources...'
                    : 'Checking Resources...'}
                </span>
              </>
            ) : createdTestId ? (
              <span>Get Start</span>
            ) : stage1 === 'done' && stage2 !== 'done' ? (
              <span>Resume from Stage 2</span>
            ) : stage1 === 'done' && stage2 === 'done' && stage3 !== 'done' ? (
              <span>Resume from Stage 3</span>
            ) : stage1 === 'error' ? (
              <span>Retry Check Resources</span>
            ) : (
              <span>Check Resources</span>
            )}
          </button>
        </div>
      </div>

      {/* 3-Option Source Chooser Modal (PDF | Image | URL) */}
      {chooserOpen && (
        <div
          className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setChooserOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[90%] max-w-[340px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 shadow-2xl animate-scale-in"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                Add Study Source
              </h2>
              <button
                type="button"
                onClick={() => setChooserOpen(false)}
                aria-label="Close source chooser"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  markFilePickerOpen(20_000);
                  pdfInputRef.current?.click();
                }}
                className="h-24 rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] hover:border-blue-500 flex flex-col items-center justify-center gap-2 active:scale-[0.96] transition-all"
              >
                <FileText className="w-6 h-6 text-rose-500" strokeWidth={1.75} />
                <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  PDF
                </span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  markFilePickerOpen(20_000);
                  imageInputRef.current?.click();
                }}
                className="h-24 rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] hover:border-blue-500 flex flex-col items-center justify-center gap-2 active:scale-[0.96] transition-all"
              >
                <ImageIcon className="w-6 h-6 text-emerald-500" strokeWidth={1.75} />
                <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  Image
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setChooserOpen(false);
                  setUrlDraft('');
                  setUrlError(null);
                  setUrlInputOpen(true);
                }}
                className="h-24 rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] hover:border-blue-500 flex flex-col items-center justify-center gap-2 active:scale-[0.96] transition-all"
              >
                <Globe className="w-6 h-6 text-blue-500" strokeWidth={1.75} />
                <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  URL
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Centered URL Input Modal */}
      {urlInputOpen && (
        <div
          className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setUrlInputOpen(false)}
        >
          <form
            onSubmit={handleSaveUrlSource}
            onClick={(e) => e.stopPropagation()}
            className="w-[92%] max-w-[360px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 shadow-2xl animate-scale-in"
          >
            <div className="flex items-center justify-between mb-3.5">
              <h2 className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                Add Source URL
              </h2>
              <button
                type="button"
                onClick={() => setUrlInputOpen(false)}
                aria-label="Close URL modal"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <input
              type="text"
              autoFocus
              value={urlDraft}
              onChange={(e) => {
                setUrlDraft(e.target.value);
                setUrlError(null);
              }}
              placeholder="https://example.com/chapter-notes"
              className="w-full h-11 px-3.5 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#121212] text-sm text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB]"
            />

            {urlError && (
              <p className="mt-2 text-xs font-medium text-rose-500">{urlError}</p>
            )}

            <button
              type="submit"
              className="mt-4 w-full h-11 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-semibold active:scale-[0.98] transition-all"
            >
              Save
            </button>
          </form>
        </div>
      )}

      {/* Tiny "Open URL?" Popup when tapping a "Source URL" tile */}
      {previewUrlTarget && (
        <div
          className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setPreviewUrlTarget(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[88%] max-w-[330px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 shadow-2xl animate-scale-in"
          >
            <div className="flex items-center justify-between mb-2">
              <h3 className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                Open URL?
              </h3>
              <button
                type="button"
                onClick={() => setPreviewUrlTarget(null)}
                aria-label="Close Open URL dialog"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] break-all line-clamp-3">
              {previewUrlTarget}
            </p>

            <div className="mt-4 flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setPreviewUrlTarget(null)}
                className="flex-1 h-10 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1]"
              >
                Cancel
              </button>
              <a
                href={previewUrlTarget}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setPreviewUrlTarget(null)}
                className="flex-1 h-10 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
              >
                <span>Open Link</span>
                <ExternalLink className="w-3.5 h-3.5" strokeWidth={2} />
              </a>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
