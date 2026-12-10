import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type {
  AdminUploadEntry,
  AdminUserSession,
  AiFailedWorker,
  AiPipelineStage,
  AiUploadJobCheckpoint,
  AutoHomeworkItem,
  ClassDoc,
  NotePayload,
  RegularHomeworkItem,
} from '../../types';
import { dataService } from '../../lib/dataService';
import { formatAiErrorMessage, getHealthyAiKeyCount } from '../../lib/aiRouter';
import { getTodayDateStr } from '../../lib/demoData';
import { offlineDb } from '../../lib/offlineDb';
import { instantCache } from '../../lib/instantCache';
import { extractPlainTextFromNote } from '../../lib/noteParser';
import { generateDiagramStudioAudioForNote } from '../../lib/studioVoiceEngine';

export const AI_STAGE_LABELS: Record<AiPipelineStage, string> = {
  1: 'Analyzing Sources...',
  2: 'Researching Data...',
  3: 'Generating Homework & Notes...',
};

export interface CompressedScanImage {
  id: string;
  base64: string;
  mimeType: string;
  previewUrl: string;
}

export interface DraftScanJobState {
  jobId: string;
  status: 'generating' | 'ready' | 'invalid' | 'error';
  currentStage: AiPipelineStage;
  stageLabel: string;
  progress: number;
  stage1Done?: boolean;
  stage2Done?: boolean;
  notesDone: boolean;
  hwDone: boolean;
  diagramsDone?: boolean;
  sourceSummaries?: string[];
  activeKeyLabel?: string;
  rateLimitNotice?: string;
  failedWorker?: AiFailedWorker;
  topicName?: string;
  note: NotePayload | null;
  autoHomework: AutoHomeworkItem[];
  detectedSubject?: string;
  rejectReason?: string;
  error?: string;
}

interface PendingLinkedSave {
  entryId: string;
  customTopicName: string;
  regularHomework: RegularHomeworkItem[];
}

interface AdminUploadQueueContextValue {
  session: AdminUserSession;
  siteName: string;
  classes: ClassDoc[];
  scopedClasses: ClassDoc[];
  loading: boolean;
  /** Visible ~24h latest-only entries scoped to the signed-in admin/teacher */
  visibleEntries: AdminUploadEntry[];
  getEntryById: (entryId: string) => AdminUploadEntry | undefined;
  /** Draft AI scan job tracking (non-blocking) */
  draftJobs: Record<string, DraftScanJobState>;
  startScanJob: (params: {
    jobId: string;
    images: CompressedScanImage[];
    urls?: string[];
    texts?: string[];
    sourceLabels?: string[];
    className: string;
    subjectName: string;
    topicHint?: string;
  }) => void;
  retryDraftJob: (jobId: string) => void;
  cancelScanJob: (jobId: string) => void;
  commitDraftToQueue: (params: {
    jobId: string;
    existingEntryId?: string;
    classId: string;
    className: string;
    subjectId: string;
    subjectName: string;
    topicName: string;
    regularHomeworkTexts: string[];
    images: CompressedScanImage[];
    urls?: string[];
    texts?: string[];
  }) => Promise<AdminUploadEntry>;
  loadUploadJobCheckpoint: (
    entryId: string,
    checkpointJobId?: string
  ) => Promise<AiUploadJobCheckpoint | null>;
  retryUploadEntry: (entryId: string) => void;
  cancelPendingUploadEntry: (entryId: string) => void;
  startRegenerateNote: (entryId: string) => void;
  approveRegeneratedNote: (entryId: string) => Promise<void>;
  discardRegeneratedNote: (entryId: string) => void;
  deleteUploadEntry: (entryId: string) => Promise<void>;
  refreshClasses: () => Promise<void>;
  updateSiteName: (name: string) => void;
}

const AdminUploadQueueContext = createContext<AdminUploadQueueContextValue | null>(null);

function extractPlainNoteText(note: NotePayload | null): string {
  return extractPlainTextFromNote(note);
}

export const AdminUploadQueueProvider: React.FC<{
  session: AdminUserSession;
  children: React.ReactNode;
}> = ({ session, children }) => {
  // Instant 0ms synchronous boot from localStorage snapshot
  const [siteName, setSiteName] = useState(
    () => instantCache.getLiveBanner()?.site_name || 'Sankalp Coaching'
  );
  const [classes, setClasses] = useState<ClassDoc[]>(() => instantCache.getClassesList());
  const [rawEntries, setRawEntries] = useState<AdminUploadEntry[]>(() =>
    instantCache.getUploadList()
  );
  const [loading, setLoading] = useState<boolean>(
    () => instantCache.getUploadList().length === 0 && instantCache.getClassesList().length === 0
  );
  const [draftJobs, setDraftJobs] = useState<Record<string, DraftScanJobState>>({});

  // Keep refs synchronized for async background completions
  const rawEntriesRef = useRef<AdminUploadEntry[]>(rawEntries);
  rawEntriesRef.current = rawEntries;

  const draftJobsRef = useRef<Record<string, DraftScanJobState>>({});
  draftJobsRef.current = draftJobs;

  const linkedSavesRef = useRef<Map<string, PendingLinkedSave>>(new Map());
  const abortControllersByJobRef = useRef<Map<string, AbortController>>(new Map());
  const abortControllersByEntryRef = useRef<Map<string, AbortController>>(new Map());

  // RAM mirror for fast access (persisted copy also stays in IndexedDB ai_upload_jobs until 100% LIVE)
  const ramImagesByEntryRef = useRef<
    Map<string, Array<{ base64: string; mimeType: string }>>
  >(new Map());
  const ramExtraSourcesByEntryRef = useRef<
    Map<string, { urls: string[]; texts: string[] }>
  >(new Map());

  const persistEntries = useCallback((updater: (prev: AdminUploadEntry[]) => AdminUploadEntry[]) => {
    setRawEntries((prev) => {
      const next = updater(prev);
      rawEntriesRef.current = next;
      instantCache.setUploadList(next);
      void offlineDb.saveAdminUploads(next);
      return next;
    });
  }, []);

  useEffect(() => {
    let active = true;
    const bootstrap = async () => {
      const hasCached = rawEntriesRef.current.length > 0;
      if (!hasCached) setLoading(true);
      try {
        const [banner, clsList] = await Promise.all([
          dataService.getLiveBanner(),
          dataService.getClassesList(),
        ]);
        if (!active) return;
        const resolvedSite = banner.site_name || 'Sankalp Coaching';
        setSiteName(resolvedSite);
        instantCache.setLiveBanner(banner);
        setClasses(clsList);
        instantCache.setClassesList(clsList);

        const recent = await dataService.getAdminRecentUploads(session, clsList);
        if (!active) return;
        setRawEntries(recent);
        rawEntriesRef.current = recent;
        instantCache.setUploadList(recent);
      } finally {
        if (active) setLoading(false);
      }
    };

    void bootstrap();
    return () => {
      active = false;
    };
  }, [session]);

  const scopedClasses = useMemo(() => {
    if (session.role === 'master_admin') return classes;
    return classes
      .filter((c) => session.allowedClasses.includes(c.id))
      .map((c) => ({
        ...c,
        subjects: session.assignedSubject
          ? c.subjects.filter((s) => s.id === session.assignedSubject)
          : c.subjects,
      }));
  }, [classes, session]);

  const visibleEntries = useMemo(
    () => dataService.filterAdminCleanList24h(rawEntries, session),
    [rawEntries, session]
  );

  const getEntryById = useCallback(
    (entryId: string) => rawEntries.find((e) => e.id === entryId),
    [rawEntries]
  );

  const finalizeQueuedEntry = useCallback(
    async (
      entryId: string,
      generatedNote: NotePayload,
      autoHomework: AutoHomeworkItem[],
      customTopicName?: string,
      checkpointIdToClear?: string
    ) => {
      // Ensure entry wasn't cancelled while AI was running
      if (!rawEntriesRef.current.some((item) => item.id === entryId)) {
        return;
      }

      const cleanCustomTopic = customTopicName?.trim();
      const finalNote: NotePayload = cleanCustomTopic
        ? { ...generatedNote, topic_name: cleanCustomTopic }
        : generatedNote;

      const uiJobKey = checkpointIdToClear || entryId;

      // Show "Publishing live..." at 96% right before writing to Firebase
      persistEntries((prev) =>
        prev.map((item) =>
          item.id === entryId
            ? {
                ...item,
                status: 'generating',
                generation_stage: 3,
                stage_label: 'Publishing live...',
                generation_progress: 96,
                error_message: undefined,
                updated_at: Date.now(),
              }
            : item
        )
      );
      setDraftJobs((prev) => {
        const cur = prev[uiJobKey];
        if (!cur) return prev;
        return {
          ...prev,
          [uiJobKey]: {
            ...cur,
            status: 'generating',
            currentStage: 3,
            stageLabel: 'Publishing live...',
            progress: 96,
            notesDone: true,
            hwDone: true,
            topicName: finalNote.topic_name,
            note: finalNote,
            autoHomework,
            error: undefined,
          },
        };
      });

      let completedEntry: AdminUploadEntry | null = null;
      const existingTarget = rawEntriesRef.current.find((item) => item.id === entryId);
      if (existingTarget) {
        completedEntry = {
          ...existingTarget,
          topic_name: finalNote.topic_name,
          short_slug: finalNote.short_slug,
          note: finalNote,
          auto_homework: autoHomework,
          status: 'ready',
          generation_stage: undefined,
          stage_label: undefined,
          generation_progress: 100,
          checkpoint_job_id: undefined,
          error_message: undefined,
          updated_at: Date.now(),
        };
      }

      if (completedEntry) {
        try {
          await dataService.publishAdminUploadToLive(completedEntry);

          // 100% LIVE published -> mark row ready and ONLY NOW delete temporary scan photos & checkpoint!
          persistEntries((prev) =>
            prev.map((item) => (item.id === entryId ? completedEntry! : item))
          );

          setDraftJobs((prev) => {
            if (!prev[uiJobKey]) return prev;
            return {
              ...prev,
              [uiJobKey]: {
                ...prev[uiJobKey],
                status: 'ready',
                currentStage: 3,
                stageLabel: 'Published live!',
                progress: 100,
                notesDone: true,
                hwDone: true,
                topicName: finalNote.topic_name,
                note: finalNote,
                autoHomework,
                error: undefined,
              },
            };
          });

          ramImagesByEntryRef.current.delete(entryId);
          ramExtraSourcesByEntryRef.current.delete(entryId);
          void offlineDb.deleteAiUploadJob(entryId);
          if (checkpointIdToClear && checkpointIdToClear !== entryId) {
            void offlineDb.deleteAiUploadJob(checkpointIdToClear);
          }
        } catch (err) {
          const msg = formatAiErrorMessage(
            err instanceof Error ? err.message : 'Failed to publish to live database.'
          );

          // Preserve full checkpoint in IndexedDB at 95% so Retry skips AI and ONLY retries publish!
          const existingCp =
            (await offlineDb.getAiUploadJob(uiJobKey)) ||
            (await offlineDb.getAiUploadJob(entryId));
          const ramImages = ramImagesByEntryRef.current.get(entryId) || [];
          const ramExtra = ramExtraSourcesByEntryRef.current.get(entryId);
          await offlineDb.saveAiUploadJob({
            ...(existingCp || {
              id: uiJobKey,
              entryId,
              classId: completedEntry.class_id,
              className: completedEntry.class_name,
              subjectId: completedEntry.subject_id,
              subjectName: completedEntry.subject_name,
              images: ramImages,
              urls: ramExtra?.urls || [],
              texts: ramExtra?.texts || [],
              manualHomework: completedEntry.regular_homework.map((r) => r.question_text),
              createdAt: completedEntry.created_at,
            }),
            id: uiJobKey,
            entryId,
            topicName: finalNote.topic_name,
            note: finalNote,
            autoHomework,
            notesDone: true,
            hwDone: true,
            stage1Done: true,
            stage2Done: true,
            failedWorker: 'publish',
            stage: 3,
            progress: 95,
            stageLabel: 'Publishing failed — Tap Retry Publish',
            status: 'error',
            error: msg,
            updatedAt: Date.now(),
          });

          setDraftJobs((prev) => ({
            ...prev,
            [uiJobKey]: {
              jobId: uiJobKey,
              status: 'error',
              currentStage: 3,
              stageLabel: 'Publishing failed — Tap Retry Publish',
              progress: 95,
              stage1Done: true,
              stage2Done: true,
              notesDone: true,
              hwDone: true,
              sourceSummaries: prev[uiJobKey]?.sourceSummaries || existingCp?.sourceSummaries,
              activeKeyLabel: prev[uiJobKey]?.activeKeyLabel || existingCp?.activeKeyLabel,
              failedWorker: 'publish',
              topicName: finalNote.topic_name,
              note: finalNote,
              autoHomework,
              detectedSubject: prev[uiJobKey]?.detectedSubject || '',
              error: msg,
            },
          }));

          persistEntries((prev) =>
            prev.map((item) =>
              item.id === entryId
                ? {
                    ...item,
                    topic_name: finalNote.topic_name,
                    short_slug: finalNote.short_slug,
                    note: finalNote,
                    auto_homework: autoHomework,
                    status: 'error',
                    generation_stage: 3,
                    stage_label: 'Publishing failed — Tap Retry',
                    generation_progress: 95,
                    checkpoint_job_id: uiJobKey,
                    error_message: msg,
                    updated_at: Date.now(),
                  }
                : item
            )
          );
        }
      }
    },
    [persistEntries]
  );

  /**
   * Ultra-Lean 2-Call API Quota Optimizer Pipeline:
   * - API Call #1 (0% -> 48%): Combined Stage 1 Source Analysis + Stage 2 Structured Topic Research
   * - API Call #2 (48% -> 95%):
   *     - 1 Active Key: Polite 2.5s pacing delay -> ONE combined call for BOTH Homework + Full Notes & 2.5D Diagrams
   *     - 2+ Active Keys: TRUE PARALLEL split — Key 1 (Notes + Diagrams) + Key 2 (Homework) simultaneously (1 call per key!)
   * - Publish (95% -> 100%): Publishes bundled daily_content LIVE and cleans temp scan images.
   * On Retry, resumes strictly from the exact failed step/worker without repeating any completed call.
   */
  const runCheckpointedPipeline = useCallback(
    async (params: {
      checkpointId: string;
      draftJobId?: string;
      entryId?: string;
      images: Array<{ base64: string; mimeType: string }>;
      urls?: string[];
      texts?: string[];
      sourceLabels?: string[];
      className: string;
      subjectName: string;
      topicHint?: string;
      existingCheckpoint?: AiUploadJobCheckpoint | null;
      signal: AbortSignal;
    }) => {
      const {
        checkpointId,
        draftJobId,
        className,
        subjectName,
        topicHint,
        existingCheckpoint,
        signal,
      } = params;

      const resolvedImages =
        params.images.length > 0 ? params.images : existingCheckpoint?.images || [];
      const resolvedUrls =
        params.urls && params.urls.length > 0 ? params.urls : existingCheckpoint?.urls || [];
      const resolvedTexts =
        params.texts && params.texts.length > 0 ? params.texts : existingCheckpoint?.texts || [];

      const uiJobKey = draftJobId || checkpointId;

      const resolveEntryId = (): string | undefined => {
        if (params.entryId) return params.entryId;
        if (draftJobId) return linkedSavesRef.current.get(draftJobId)?.entryId;
        return linkedSavesRef.current.get(checkpointId)?.entryId;
      };

      const sleepAbortable = (ms: number) =>
        new Promise<void>((resolve, reject) => {
          if (signal.aborted) {
            reject(new Error('CANCELLED'));
            return;
          }
          const timer = window.setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            window.clearTimeout(timer);
            reject(new Error('CANCELLED'));
          };
          signal.addEventListener('abort', onAbort, { once: true });
        });

      let currentProgress = existingCheckpoint?.progress ?? 6;
      let progressCap = 44;
      let currentStageState: AiPipelineStage = existingCheckpoint?.stage || 1;
      let currentLabelState = existingCheckpoint?.stageLabel || AI_STAGE_LABELS[1];
      let currentKeyLabel = existingCheckpoint?.activeKeyLabel || 'Key 1 Active';
      let currentRateNotice = existingCheckpoint?.rateLimitNotice;
      let pipelineDone = false;

      const broadcastProgress = (
        stage: AiPipelineStage,
        progress: number,
        label: string,
        patch?: Partial<DraftScanJobState>,
        entryPatch?: Partial<AdminUploadEntry>
      ) => {
        currentStageState = stage;
        currentProgress = Math.max(currentProgress, Math.min(100, Math.round(progress)));
        currentLabelState = label;
        if (patch?.activeKeyLabel) currentKeyLabel = patch.activeKeyLabel;
        if (patch && 'rateLimitNotice' in patch) currentRateNotice = patch.rateLimitNotice;

        setDraftJobs((prev) => {
          const cur: DraftScanJobState = prev[uiJobKey] || {
            jobId: uiJobKey,
            status: 'generating',
            currentStage: stage,
            stageLabel: label,
            progress: currentProgress,
            stage1Done: Boolean(existingCheckpoint?.stage1Done || existingCheckpoint?.extractedText),
            stage2Done: Boolean(existingCheckpoint?.stage2Done || existingCheckpoint?.researchBrief),
            notesDone: Boolean(existingCheckpoint?.notesDone && existingCheckpoint?.note),
            hwDone: Boolean(
              existingCheckpoint?.hwDone && existingCheckpoint?.autoHomework?.length
            ),
            diagramsDone: Boolean(existingCheckpoint?.diagramsDone),
            sourceSummaries: existingCheckpoint?.sourceSummaries,
            activeKeyLabel: currentKeyLabel,
            rateLimitNotice: currentRateNotice,
            topicName: existingCheckpoint?.note?.topic_name || existingCheckpoint?.topicName,
            note: existingCheckpoint?.note || null,
            autoHomework: existingCheckpoint?.autoHomework || [],
            detectedSubject: existingCheckpoint?.detectedSubject || '',
          };
          return {
            ...prev,
            [uiJobKey]: {
              ...cur,
              status: 'generating',
              currentStage: stage,
              stageLabel: label,
              progress: currentProgress,
              activeKeyLabel: currentKeyLabel,
              rateLimitNotice: currentRateNotice,
              failedWorker: undefined,
              error: undefined,
              ...patch,
            },
          };
        });

        const linkedEntryId = resolveEntryId();
        if (linkedEntryId) {
          persistEntries((prev) =>
            prev.map((item) =>
              item.id === linkedEntryId
                ? {
                    ...item,
                    status: 'generating',
                    generation_stage: stage,
                    stage_label: label,
                    generation_progress: currentProgress,
                    active_key_label: currentKeyLabel,
                    checkpoint_job_id: checkpointId,
                    error_message: undefined,
                    ...entryPatch,
                    updated_at: Date.now(),
                  }
                : item
            )
          );
        }
      };

      const trickleTimer = window.setInterval(() => {
        if (pipelineDone || signal.aborted) return;
        if (currentProgress < progressCap) {
          const step = progressCap - currentProgress > 12 ? 2 : 1;
          broadcastProgress(currentStageState, currentProgress + step, currentLabelState);
        }
      }, 1300);

      let cp: AiUploadJobCheckpoint = existingCheckpoint
        ? {
            ...existingCheckpoint,
            id: checkpointId,
            entryId: params.entryId || existingCheckpoint.entryId,
            className: existingCheckpoint.className || className,
            subjectName: existingCheckpoint.subjectName || subjectName,
            topicHint: topicHint ?? existingCheckpoint.topicHint,
            images: resolvedImages.length > 0 ? resolvedImages : existingCheckpoint.images,
            urls: resolvedUrls.length > 0 ? resolvedUrls : existingCheckpoint.urls,
            texts: resolvedTexts.length > 0 ? resolvedTexts : existingCheckpoint.texts,
            stage1Done: Boolean(existingCheckpoint.stage1Done || existingCheckpoint.extractedText),
            stage2Done: Boolean(existingCheckpoint.stage2Done || existingCheckpoint.researchBrief),
            notesDone: Boolean(existingCheckpoint.notesDone || existingCheckpoint.note),
            hwDone: Boolean(
              existingCheckpoint.hwDone ||
                (existingCheckpoint.autoHomework && existingCheckpoint.autoHomework.length > 0)
            ),
            diagramsDone: Boolean(existingCheckpoint.diagramsDone),
            status: 'generating',
            failedWorker: undefined,
            error: undefined,
            updatedAt: Date.now(),
          }
        : {
            id: checkpointId,
            entryId: params.entryId,
            className,
            subjectName,
            topicHint,
            images: resolvedImages,
            urls: resolvedUrls,
            texts: resolvedTexts,
            stage: 1,
            progress: 8,
            stageLabel: AI_STAGE_LABELS[1],
            stage1Done: false,
            stage2Done: false,
            notesDone: false,
            hwDone: false,
            diagramsDone: false,
            activeKeyLabel: 'Key 1 Active',
            status: 'generating',
            updatedAt: Date.now(),
          };

      let justRanCall1 = false;

      try {
        // =================================================================
        // API CALL #1 (0% -> 48%): COMBINED STAGE 1 ANALYSIS + STAGE 2 RESEARCH
        // =================================================================
        if (!cp.extractedText || !cp.researchBrief) {
          justRanCall1 = true;
          progressCap = 44;
          broadcastProgress(1, Math.max(8, currentProgress), AI_STAGE_LABELS[1], {
            activeKeyLabel: 'Key 1 Active',
            rateLimitNotice: undefined,
          });
          await offlineDb.saveAiUploadJob({
            ...cp,
            stage: 1,
            progress: currentProgress,
            stageLabel: AI_STAGE_LABELS[1],
            activeKeyLabel: 'Key 1 Active',
            status: 'generating',
            createdAt: cp.createdAt || Date.now(),
            updatedAt: Date.now(),
          });

          if (
            resolvedImages.length === 0 &&
            resolvedUrls.length === 0 &&
            resolvedTexts.length === 0
          ) {
            throw new Error('Source missing — please add a photo, URL, or text source.');
          }

          const s1 = await dataService.runAiStage1Scan({
            images: resolvedImages,
            urls: resolvedUrls,
            texts: resolvedTexts,
            sourceLabels: params.sourceLabels,
            className: cp.className,
            subjectName: cp.subjectName,
            topicHint: cp.topicHint,
            preferredKeyIndex: 0,
            signal,
          });

          if (signal.aborted) throw new Error('CANCELLED');

          const call1KeyLabel = s1.meta?.usedKeyLabel
            ? `${s1.meta.usedKeyLabel} Active`
            : 'Key 1 Active';
          const call1RateNotice = s1.meta?.rateLimitNotice;

          // Briefly show Stage 2 Research Data Ready transition so user sees clear progression
          cp = {
            ...cp,
            stage: 2,
            progress: 48,
            stageLabel: 'Research Data Ready',
            isValidStudyContent: true,
            stage1Done: true,
            stage2Done: true,
            detectedSubject: s1.detectedSubject,
            topicName: s1.topicName,
            extractedText: s1.extractedText,
            researchBrief: s1.researchBrief,
            sourceSummaries: s1.sourceSummaries,
            activeKeyLabel: call1KeyLabel,
            rateLimitNotice: call1RateNotice,
            updatedAt: Date.now(),
          };
          await offlineDb.saveAiUploadJob(cp);

          broadcastProgress(
            2,
            48,
            'Research Data Ready',
            {
              stage1Done: true,
              stage2Done: true,
              sourceSummaries: s1.sourceSummaries,
              detectedSubject: s1.detectedSubject,
              topicName: s1.topicName,
              activeKeyLabel: call1KeyLabel,
              rateLimitNotice: call1RateNotice,
            },
            s1.topicName
              ? {
                  topic_name:
                    rawEntriesRef.current
                      .find((e) => e.id === resolveEntryId())
                      ?.topic_name.includes('Generating...')
                      ? s1.topicName
                      : undefined,
                }
              : undefined
          );
        }

        // =================================================================
        // API CALL #2 (48% -> 95%): STAGE 3 HOMEWORK + FULL NOTES & 2.5D DIAGRAMS
        // =================================================================
        const stage3HealthyKeys = await getHealthyAiKeyCount();
        const needNotes = !cp.notesDone || !cp.note;
        const needHomework = !cp.hwDone || !cp.autoHomework || cp.autoHomework.length === 0;

        const baseExtracted = cp.extractedText || cp.topicName || cp.subjectName;
        const baseTopic =
          cp.note?.topic_name || cp.topicName || cp.topicHint || `${cp.subjectName} Notes`;

        if (needNotes && needHomework && stage3HealthyKeys < 2) {
          // ---------------------------------------------------------------
          // SINGLE-KEY OPTIMIZED PATH (Strictly 2 API Calls Total!)
          // Wait a polite 2.5s RPM cooldown if Call #1 just finished, then run ONE combined call!
          // ---------------------------------------------------------------
          if (justRanCall1) {
            progressCap = 52;
            broadcastProgress(3, Math.max(50, currentProgress), AI_STAGE_LABELS[3], {
              stage1Done: true,
              stage2Done: true,
              sourceSummaries: cp.sourceSummaries,
              activeKeyLabel: 'Key 1 Active • Pacing RPM',
            });
            await sleepAbortable(2500);
          }

          progressCap = 92;
          broadcastProgress(3, Math.max(52, currentProgress), AI_STAGE_LABELS[3], {
            stage1Done: true,
            stage2Done: true,
            sourceSummaries: cp.sourceSummaries,
            activeKeyLabel: 'Key 1 Active',
            detectedSubject: cp.detectedSubject,
            topicName: baseTopic,
          });

          const combined = await dataService.runAiStage3Combined({
            extractedText: baseExtracted,
            researchBrief: cp.researchBrief,
            topicName: baseTopic,
            subjectName: cp.subjectName,
            className: cp.className,
            topicHint: cp.topicHint,
            preferredKeyIndex: 0,
            signal,
          });

          if (signal.aborted) throw new Error('CANCELLED');

          const call2KeyLabel = combined.meta?.usedKeyLabel
            ? `${combined.meta.usedKeyLabel} Active`
            : 'Key 1 Active';
          cp = {
            ...cp,
            stage: 3,
            topicName: combined.note.topic_name,
            note: combined.note,
            autoHomework: combined.autoHomework,
            notesDone: true,
            hwDone: true,
            stage1Done: true,
            stage2Done: true,
            activeKeyLabel: call2KeyLabel,
            rateLimitNotice: combined.meta?.rateLimitNotice,
            progress: 95,
            stageLabel: 'All Content Ready',
            updatedAt: Date.now(),
          };
          await offlineDb.saveAiUploadJob(cp);

          broadcastProgress(
            3,
            95,
            'All Content Ready',
            {
              stage1Done: true,
              stage2Done: true,
              notesDone: true,
              hwDone: true,
              note: combined.note,
              autoHomework: combined.autoHomework,
              topicName: combined.note.topic_name,
              activeKeyLabel: call2KeyLabel,
              rateLimitNotice: combined.meta?.rateLimitNotice,
            },
            {
              note: combined.note,
              short_slug: combined.note.short_slug,
              auto_homework: combined.autoHomework,
            }
          );
        } else if (needNotes || needHomework) {
          // ---------------------------------------------------------------
          // 2+ ACTIVE KEYS PARALLEL SPLIT OR GRANULAR SINGLE-WORKER RETRY
          // Key 1 = Notes + 2.5D Diagrams | Key 2 = Homework (1 call per key!)
          // ---------------------------------------------------------------
          const notesKeyIndex = 0;
          const hwKeyIndex = stage3HealthyKeys >= 2 ? 1 : 0;
          const activeStage3KeyLabel =
            needNotes && needHomework && stage3HealthyKeys >= 2
              ? 'Keys 1 & 2 Active'
              : needNotes
                ? `Key ${notesKeyIndex + 1} Active`
                : `Key ${hwKeyIndex + 1} Active`;

          const initialStage3Progress = !needNotes || !needHomework ? 74 : 52;
          progressCap = !needNotes || !needHomework ? 92 : 84;

          broadcastProgress(
            3,
            Math.max(initialStage3Progress, currentProgress),
            AI_STAGE_LABELS[3],
            {
              stage1Done: true,
              stage2Done: true,
              sourceSummaries: cp.sourceSummaries,
              detectedSubject: cp.detectedSubject,
              topicName: baseTopic,
              notesDone: !needNotes,
              hwDone: !needHomework,
              note: cp.note || null,
              autoHomework: cp.autoHomework || [],
              activeKeyLabel: activeStage3KeyLabel,
            }
          );

          let notesErr: unknown = null;
          let hwErr: unknown = null;

          const runNotesWorker = async () => {
            try {
              const generatedNote = await dataService.runAiStage2Notes({
                extractedText: baseExtracted,
                researchBrief: cp.researchBrief,
                topicName: baseTopic,
                subjectName: cp.subjectName,
                className: cp.className,
                topicHint: cp.topicHint,
                preferredKeyIndex: notesKeyIndex,
                signal,
              });
              if (signal.aborted) throw new Error('CANCELLED');
              cp = {
                ...cp,
                stage: 3,
                topicName: generatedNote.topic_name,
                note: generatedNote,
                notesDone: true,
                progress: cp.hwDone ? 95 : 78,
                stageLabel: cp.hwDone ? 'All Content Ready' : AI_STAGE_LABELS[3],
                updatedAt: Date.now(),
              };
              await offlineDb.saveAiUploadJob(cp);

              progressCap = cp.hwDone ? 95 : 92;
              broadcastProgress(
                3,
                cp.hwDone ? 95 : 78,
                cp.hwDone ? 'All Content Ready' : AI_STAGE_LABELS[3],
                {
                  notesDone: true,
                  note: generatedNote,
                  topicName: generatedNote.topic_name,
                },
                {
                  note: generatedNote,
                  short_slug: generatedNote.short_slug,
                }
              );
            } catch (err) {
              notesErr = err;
            }
          };

          const runHomeworkWorker = async () => {
            try {
              const generatedHw = await dataService.runAiStage3Homework({
                extractedText: baseExtracted,
                researchBrief: cp.researchBrief,
                noteText: cp.note ? extractPlainNoteText(cp.note) : undefined,
                topicName: baseTopic,
                subjectName: cp.subjectName,
                className: cp.className,
                preferredKeyIndex: hwKeyIndex,
                signal,
              });
              if (signal.aborted) throw new Error('CANCELLED');
              cp = {
                ...cp,
                stage: 3,
                autoHomework: generatedHw,
                hwDone: true,
                progress: cp.notesDone ? 95 : 78,
                stageLabel: cp.notesDone ? 'All Content Ready' : AI_STAGE_LABELS[3],
                updatedAt: Date.now(),
              };
              await offlineDb.saveAiUploadJob(cp);

              progressCap = cp.notesDone ? 95 : 92;
              broadcastProgress(
                3,
                cp.notesDone ? 95 : 78,
                cp.notesDone ? 'All Content Ready' : AI_STAGE_LABELS[3],
                {
                  hwDone: true,
                  autoHomework: generatedHw,
                },
                {
                  auto_homework: generatedHw,
                }
              );
            } catch (err) {
              hwErr = err;
            }
          };

          if (needNotes && needHomework && stage3HealthyKeys >= 2) {
            await Promise.all([runHomeworkWorker(), runNotesWorker()]);
          } else {
            if (needHomework) await runHomeworkWorker();
            if (!signal.aborted && needNotes) await runNotesWorker();
          }

          if (signal.aborted) throw new Error('CANCELLED');

          if (notesErr || hwErr) {
            const primaryErr = notesErr || hwErr;
            if (primaryErr instanceof Error && primaryErr.message === 'CANCELLED') {
              throw primaryErr;
            }
            throw primaryErr instanceof Error
              ? primaryErr
              : new Error(String(primaryErr || 'AI generation failed.'));
          }
        }

        let finalNote = cp.note;
        if (!finalNote) {
          throw new Error('Generated note missing — Tap Retry');
        }

        // =================================================================
        // DEDICATED STAGE 3C (88% -> 95%): INTERACTIVE DIAGRAM BLUEPRINT CALL
        // Fast ~800-1200 token call crafting 1-2 universal 7-archetype diagrams
        // =================================================================
        const alreadyHas3D = finalNote.blocks.some((b) => b.type === 'diagram_3d');
        const alreadyHasBlueprint = finalNote.blocks.some((b) => b.type === 'diagram_blueprint');
        if (!cp.diagramsDone && !alreadyHasBlueprint && !alreadyHas3D) {
          progressCap = 94;
          broadcastProgress(3, Math.max(88, currentProgress), 'Interactive Diagrams Crafting...', {
            stage1Done: true,
            stage2Done: true,
            notesDone: true,
            hwDone: true,
            diagramsDone: false,
            note: finalNote,
            autoHomework: cp.autoHomework || [],
            topicName: finalNote.topic_name,
          });

          try {
            const diagramRes = await dataService.runAiStage3Diagrams({
              extractedText: baseExtracted,
              researchBrief: cp.researchBrief,
              topicName: finalNote.topic_name,
              subjectName: cp.subjectName,
              className: cp.className,
              preferredKeyIndex: stage3HealthyKeys >= 2 ? 1 : 0,
              signal,
            });
            if (signal.aborted) throw new Error('CANCELLED');
            if (diagramRes.diagrams.length > 0) {
              finalNote = dataService.mergeDiagramBlueprintsIntoNote(
                finalNote,
                diagramRes.diagrams
              );
            }
          } catch (diagErr) {
            if (diagErr instanceof Error && diagErr.message === 'CANCELLED') {
              throw diagErr;
            }
            // Non-fatal: never block publishing verified Notes & Homework if diagram call glitches
          }

          cp = {
            ...cp,
            note: finalNote,
            diagramsDone: true,
            progress: 95,
            stageLabel: 'All Content Ready',
            updatedAt: Date.now(),
          };
          await offlineDb.saveAiUploadJob(cp);
        }

        // =================================================================
        // DEDICATED STAGE 3D (95% -> 99%): ADMIN-ONCE GEMINI HD STUDIO AUDIO
        // Generates crisp documentary voice ONCE per diagram & uploads to Cloudinary
        // so 500+ students make ZERO Gemini TTS calls!
        // =================================================================
        const hasDiagramWithoutAudio = finalNote.blocks.some(
          (b) =>
            (b.type === 'diagram_blueprint' ||
              b.type === 'diagram_svg' ||
              b.type === 'diagram_3d') &&
            (!b.audio || !b.audio.stepAudioUrls?.some(Boolean))
        );
        if (hasDiagramWithoutAudio && finalNote && !signal.aborted) {
          const noteForAudio = finalNote;
          progressCap = 99;
          try {
            finalNote = await generateDiagramStudioAudioForNote(
              noteForAudio,
              cp.subjectName,
              (label, ratio) => {
                if (signal.aborted) return;
                broadcastProgress(
                  3,
                  Math.min(99, 95 + Math.round(ratio * 4)),
                  label,
                  {
                    stage1Done: true,
                    stage2Done: true,
                    notesDone: true,
                    hwDone: true,
                    diagramsDone: true,
                    note: noteForAudio,
                    autoHomework: cp.autoHomework || [],
                    topicName: noteForAudio.topic_name,
                  }
                );
              }
            );
            if (!signal.aborted) {
              cp = {
                ...cp,
                note: finalNote,
                progress: 99,
                updatedAt: Date.now(),
              };
              await offlineDb.saveAiUploadJob(cp);
            }
          } catch {
            // Non-fatal: Diagram Player seamlessly falls back to gender-matched offline speech
          }
        }

        const finalHomework = cp.autoHomework || [];

        // =================================================================
        // READY / PUBLISH LIVE (95% -> 100%)
        // =================================================================
        pipelineDone = true;
        cp = {
          ...cp,
          stage: 3,
          progress: 100,
          stageLabel: 'All Content Ready',
          stage1Done: true,
          stage2Done: true,
          notesDone: true,
          hwDone: true,
          diagramsDone: true,
          failedWorker: undefined,
          status: 'ready',
          updatedAt: Date.now(),
        };
        await offlineDb.saveAiUploadJob(cp);

        setDraftJobs((prev) => ({
          ...prev,
          [uiJobKey]: {
            jobId: uiJobKey,
            status: 'ready',
            currentStage: 3,
            stageLabel: 'All Content Ready',
            progress: 100,
            stage1Done: true,
            stage2Done: true,
            notesDone: true,
            hwDone: true,
            diagramsDone: true,
            sourceSummaries: cp.sourceSummaries,
            activeKeyLabel: cp.activeKeyLabel || currentKeyLabel,
            rateLimitNotice: cp.rateLimitNotice,
            topicName: finalNote.topic_name,
            note: finalNote,
            autoHomework: finalHomework,
            detectedSubject: cp.detectedSubject || '',
          },
        }));

        const linked =
          (draftJobId ? linkedSavesRef.current.get(draftJobId) : undefined) ||
          linkedSavesRef.current.get(checkpointId);
        if (linked) {
          if (draftJobId) linkedSavesRef.current.delete(draftJobId);
          linkedSavesRef.current.delete(checkpointId);
          await finalizeQueuedEntry(
            linked.entryId,
            finalNote,
            finalHomework,
            linked.customTopicName,
            checkpointId
          );
        } else if (params.entryId) {
          const target = rawEntriesRef.current.find((e) => e.id === params.entryId);
          const customTopic =
            target && !target.topic_name.includes('Generating...')
              ? target.topic_name
              : undefined;
          await finalizeQueuedEntry(
            params.entryId,
            finalNote,
            finalHomework,
            customTopic,
            checkpointId
          );
        }
      } catch (err) {
        pipelineDone = true;
        if (err instanceof Error && err.message === 'CANCELLED') {
          if (draftJobId) linkedSavesRef.current.delete(draftJobId);
          linkedSavesRef.current.delete(checkpointId);
          return;
        }

        const msg = formatAiErrorMessage(err);
        const preservedStage1 = Boolean(cp.extractedText && cp.researchBrief);
        const preservedNotesDone = Boolean(cp.notesDone && cp.note);
        const preservedHwDone = Boolean(cp.hwDone && cp.autoHomework && cp.autoHomework.length > 0);
        const failedStage: AiPipelineStage = !preservedStage1 ? 1 : 3;
        const failedWorker: AiFailedWorker = !preservedStage1
          ? 'stage1'
          : preservedHwDone && !preservedNotesDone
            ? 'notes'
            : preservedNotesDone && !preservedHwDone
              ? 'homework'
              : 'combined_stage3';

        const pausedProgress = !preservedStage1
          ? Math.max(12, Math.min(40, currentProgress))
          : preservedNotesDone || preservedHwDone
            ? 78
            : Math.max(54, Math.min(72, currentProgress));

        await offlineDb.saveAiUploadJob({
          ...cp,
          stage: failedStage,
          progress: pausedProgress,
          stageLabel: msg,
          stage1Done: preservedStage1,
          stage2Done: preservedStage1,
          notesDone: preservedNotesDone,
          hwDone: preservedHwDone,
          failedWorker,
          activeKeyLabel: currentKeyLabel,
          rateLimitNotice: currentRateNotice,
          status: 'error',
          error: msg,
          updatedAt: Date.now(),
        });

        setDraftJobs((prev) => ({
          ...prev,
          [uiJobKey]: {
            jobId: uiJobKey,
            status: 'error',
            currentStage: failedStage,
            stageLabel: msg,
            progress: pausedProgress,
            stage1Done: preservedStage1,
            stage2Done: preservedStage1,
            notesDone: preservedNotesDone,
            hwDone: preservedHwDone,
            sourceSummaries: cp.sourceSummaries,
            activeKeyLabel: currentKeyLabel,
            rateLimitNotice: currentRateNotice,
            failedWorker,
            topicName: cp.note?.topic_name || cp.topicName,
            note: cp.note || null,
            autoHomework: cp.autoHomework || [],
            detectedSubject: cp.detectedSubject || '',
            error: msg,
          },
        }));

        const linkedEntryId = resolveEntryId();
        if (draftJobId) linkedSavesRef.current.delete(draftJobId);
        linkedSavesRef.current.delete(checkpointId);
        if (linkedEntryId) {
          persistEntries((prev) =>
            prev.map((item) =>
              item.id === linkedEntryId
                ? {
                    ...item,
                    note: cp.note || item.note,
                    auto_homework:
                      cp.autoHomework && cp.autoHomework.length > 0
                        ? cp.autoHomework
                        : item.auto_homework,
                    status: 'error',
                    generation_stage: failedStage,
                    stage_label: msg,
                    generation_progress: pausedProgress,
                    active_key_label: currentKeyLabel,
                    checkpoint_job_id: checkpointId,
                    error_message: msg,
                    updated_at: Date.now(),
                  }
                : item
            )
          );
        }
      } finally {
        pipelineDone = true;
        window.clearInterval(trickleTimer);
      }
    },
    [finalizeQueuedEntry, persistEntries]
  );

  const cancelScanJob = useCallback((jobId: string) => {
    const ctrl = abortControllersByJobRef.current.get(jobId);
    if (ctrl) {
      ctrl.abort();
      abortControllersByJobRef.current.delete(jobId);
    }
    linkedSavesRef.current.delete(jobId);
    // Cancel deletes temporary scan photos & checkpoint immediately
    void offlineDb.deleteAiUploadJob(jobId);
  }, []);

  const startScanJob = useCallback(
    (params: {
      jobId: string;
      images: CompressedScanImage[];
      urls?: string[];
      texts?: string[];
      sourceLabels?: string[];
      className: string;
      subjectName: string;
      topicHint?: string;
    }) => {
      const {
        jobId,
        images,
        urls = [],
        texts = [],
        sourceLabels,
        className,
        subjectName,
        topicHint,
      } = params;
      const controller = new AbortController();
      abortControllersByJobRef.current.set(jobId, controller);

      const initialJob: DraftScanJobState = {
        jobId,
        status: 'generating',
        currentStage: 1,
        stageLabel: AI_STAGE_LABELS[1],
        progress: 8,
        stage1Done: false,
        stage2Done: false,
        notesDone: false,
        hwDone: false,
        activeKeyLabel: 'Key 1 Active',
        note: null,
        autoHomework: [],
      };

      setDraftJobs((prev) => ({ ...prev, [jobId]: initialJob }));

      const payloadImages = images.map((img) => ({
        base64: img.base64,
        mimeType: img.mimeType,
      }));

      void runCheckpointedPipeline({
        checkpointId: jobId,
        draftJobId: jobId,
        images: payloadImages,
        urls,
        texts,
        sourceLabels,
        className,
        subjectName,
        topicHint,
        signal: controller.signal,
      }).finally(() => {
        abortControllersByJobRef.current.delete(jobId);
      });
    },
    [runCheckpointedPipeline]
  );

  /**
   * Granular Resumable Retry for an unsaved Draft Popup:
   * Resumes strictly from the failed step without resetting completed stages!
   */
  const retryDraftJob = useCallback(
    (jobId: string) => {
      abortControllersByJobRef.current.get(jobId)?.abort();
      const controller = new AbortController();
      abortControllersByJobRef.current.set(jobId, controller);

      void (async () => {
        const savedCheckpoint = await offlineDb.getAiUploadJob(jobId);
        if (!savedCheckpoint) {
          abortControllersByJobRef.current.delete(jobId);
          return;
        }
        await runCheckpointedPipeline({
          checkpointId: jobId,
          draftJobId: jobId,
          images: savedCheckpoint.images || [],
          urls: savedCheckpoint.urls || [],
          texts: savedCheckpoint.texts || [],
          className: savedCheckpoint.className,
          subjectName: savedCheckpoint.subjectName,
          topicHint: savedCheckpoint.topicHint,
          existingCheckpoint: savedCheckpoint,
          signal: controller.signal,
        });
      })().finally(() => {
        abortControllersByJobRef.current.delete(jobId);
      });
    },
    [runCheckpointedPipeline]
  );

  const loadUploadJobCheckpoint = useCallback(
    async (entryId: string, checkpointJobId?: string): Promise<AiUploadJobCheckpoint | null> => {
      const byCp = checkpointJobId ? await offlineDb.getAiUploadJob(checkpointJobId) : null;
      if (byCp) return byCp;
      const byEntry = await offlineDb.getAiUploadJob(entryId);
      if (byEntry) return byEntry;

      // Fallback from RAM refs + entry metadata if IndexedDB record hasn't flushed yet
      const entry = rawEntriesRef.current.find((e) => e.id === entryId);
      if (!entry) return null;
      const ramImages = ramImagesByEntryRef.current.get(entryId) || [];
      const ramExtra = ramExtraSourcesByEntryRef.current.get(entryId);
      return {
        id: checkpointJobId || entry.checkpoint_job_id || entryId,
        entryId,
        classId: entry.class_id,
        className: entry.class_name,
        subjectId: entry.subject_id,
        subjectName: entry.subject_name,
        topicName: entry.topic_name.includes('Generating...') ? '' : entry.topic_name,
        images: ramImages,
        urls: ramExtra?.urls || [],
        texts: ramExtra?.texts || [],
        manualHomework: entry.regular_homework.map((r) => r.question_text),
        stage: entry.generation_stage || 1,
        status: entry.status,
        progress: entry.generation_progress ?? 0,
        stageLabel: entry.stage_label || '',
        notesDone: Boolean(entry.note),
        hwDone: Boolean(entry.auto_homework && entry.auto_homework.length > 0),
        note: entry.note,
        autoHomework: entry.auto_homework,
        error: entry.error_message,
        createdAt: entry.created_at,
        updatedAt: entry.updated_at,
      };
    },
    []
  );

  const commitDraftToQueue = useCallback(
    async (params: {
      jobId: string;
      existingEntryId?: string;
      classId: string;
      className: string;
      subjectId: string;
      subjectName: string;
      topicName: string;
      regularHomeworkTexts: string[];
      images: CompressedScanImage[];
      urls?: string[];
      texts?: string[];
    }): Promise<AdminUploadEntry> => {
      const job = draftJobsRef.current[params.jobId];
      if (job && job.status === 'invalid') {
        throw new Error(job.rejectReason || 'No study content found in this source.');
      }

      const now = Date.now();
      const today = getTodayDateStr();
      const existingEntry = params.existingEntryId
        ? rawEntriesRef.current.find((e) => e.id === params.existingEntryId)
        : undefined;
      const entryId = existingEntry?.id || `upload_${params.classId}_${params.subjectId}_${now}`;

      const cleanManualHwTexts = params.regularHomeworkTexts
        .map((t) => t.trim())
        .filter(Boolean);

      const regularHomework: RegularHomeworkItem[] = cleanManualHwTexts.map((text, idx) => ({
        id: existingEntry?.regular_homework[idx]?.id || `hw_reg_${now}_${idx + 1}`,
        question_text: text,
      }));

      const rawImages = params.images.map((i) => ({
        base64: i.base64,
        mimeType: i.mimeType,
      }));
      const rawUrls = (params.urls || []).map((u) => u.trim()).filter(Boolean);
      const rawTexts = (params.texts || []).map((t) => t.trim()).filter(Boolean);

      ramImagesByEntryRef.current.set(entryId, rawImages);
      ramExtraSourcesByEntryRef.current.set(entryId, { urls: rawUrls, texts: rawTexts });

      const customTopic = params.topicName.trim();

      // ALWAYS persist full upload sources, manual homework & checkpoint in IndexedDB BEFORE publishing
      // so zero sources or checkpoints are EVER lost if publish fails or popup closes!
      const existingCp =
        (await offlineDb.getAiUploadJob(params.jobId)) ||
        (existingEntry ? await offlineDb.getAiUploadJob(existingEntry.id) : null);

      const persistedCheckpoint: AiUploadJobCheckpoint = {
        ...(existingCp || {
          id: params.jobId,
          stage: job?.currentStage || existingEntry?.generation_stage || 1,
          status:
            job?.status ||
            existingEntry?.status ||
            'generating',
          createdAt: existingEntry?.created_at || now,
        }),
        id: params.jobId,
        entryId,
        classId: params.classId,
        className: params.className,
        subjectId: params.subjectId,
        subjectName: params.subjectName,
        topicHint: customTopic || existingCp?.topicHint || undefined,
        topicName: customTopic || job?.topicName || existingCp?.topicName || undefined,
        images: rawImages.length > 0 ? rawImages : existingCp?.images || [],
        urls: rawUrls.length > 0 ? rawUrls : existingCp?.urls || [],
        texts: rawTexts.length > 0 ? rawTexts : existingCp?.texts || [],
        manualHomework: cleanManualHwTexts,
        stage: job?.currentStage || existingCp?.stage || existingEntry?.generation_stage || 1,
        progress: job?.progress ?? existingCp?.progress ?? existingEntry?.generation_progress ?? 10,
        stageLabel:
          job?.stageLabel || existingCp?.stageLabel || existingEntry?.stage_label || AI_STAGE_LABELS[1],
        notesDone: Boolean(job?.notesDone || existingCp?.notesDone || job?.note || existingCp?.note),
        hwDone: Boolean(
          job?.hwDone ||
            existingCp?.hwDone ||
            job?.autoHomework?.length ||
            existingCp?.autoHomework?.length
        ),
        note: job?.note || existingCp?.note || existingEntry?.note || undefined,
        autoHomework:
          job?.autoHomework?.length
            ? job.autoHomework
            : existingCp?.autoHomework?.length
              ? existingCp.autoHomework
              : existingEntry?.auto_homework?.length
                ? existingEntry.auto_homework
                : undefined,
        status:
          job?.status === 'ready'
            ? 'ready'
            : job?.status === 'error'
              ? 'error'
              : existingEntry?.status === 'error' && !job
                ? 'error'
                : 'generating',
        error: job?.error || (existingEntry?.status === 'error' ? existingEntry.error_message : undefined),
        createdAt: existingCp?.createdAt || existingEntry?.created_at || now,
        updatedAt: now,
      };
      await offlineDb.saveAiUploadJob(persistedCheckpoint);

      const upsertEntry = (nextEntry: AdminUploadEntry) => {
        persistEntries((prev) =>
          prev.some((e) => e.id === nextEntry.id)
            ? prev.map((e) => (e.id === nextEntry.id ? nextEntry : e))
            : [nextEntry, ...prev]
        );
      };

      // Case 1: Re-saving an existing queued/failed entry whose AI is already ready OR saving a new ready draft
      const readyNoteSource = job?.status === 'ready' && job.note ? job.note : null;
      if (readyNoteSource) {
        const finalNote: NotePayload = customTopic
          ? { ...readyNoteSource, topic_name: customTopic }
          : readyNoteSource;

        const readyEntry: AdminUploadEntry = {
          id: entryId,
          class_id: params.classId,
          class_name: params.className,
          subject_id: params.subjectId,
          subject_name: params.subjectName,
          date: existingEntry?.date || today,
          topic_name: finalNote.topic_name,
          short_slug: finalNote.short_slug,
          note: finalNote,
          auto_homework: job?.autoHomework || existingEntry?.auto_homework || [],
          regular_homework: regularHomework,
          status: 'generating',
          generation_stage: 3,
          stage_label: 'Publishing live...',
          generation_progress: 96,
          checkpoint_job_id: params.jobId,
          created_at: existingEntry?.created_at || now,
          updated_at: now,
          regen_status: 'idle',
        };

        upsertEntry(readyEntry);

        // Reuse finalizeQueuedEntry so 96% -> 100% live publish & checkpoint cleanup behave identically!
        await finalizeQueuedEntry(
          entryId,
          finalNote,
          readyEntry.auto_homework,
          customTopic || undefined,
          params.jobId
        );

        return rawEntriesRef.current.find((e) => e.id === entryId) || readyEntry;
      }

      // Case 2: Saving an entry currently in error state (preserves checkpoint & error so Retry works anytime)
      if ((job && job.status === 'error') || (!job && existingEntry?.status === 'error')) {
        const errorEntry: AdminUploadEntry = {
          id: entryId,
          class_id: params.classId,
          class_name: params.className,
          subject_id: params.subjectId,
          subject_name: params.subjectName,
          date: existingEntry?.date || today,
          topic_name:
            customTopic ||
            job?.topicName ||
            existingEntry?.topic_name ||
            `${params.subjectName} Notes`,
          short_slug:
            job?.note?.short_slug || existingEntry?.short_slug || params.subjectId,
          note: job?.note || existingEntry?.note || null,
          auto_homework:
            job?.autoHomework?.length
              ? job.autoHomework
              : existingEntry?.auto_homework || [],
          regular_homework: regularHomework,
          status: 'error',
          generation_stage: job?.currentStage || existingEntry?.generation_stage || 1,
          stage_label: job?.stageLabel || existingEntry?.stage_label,
          generation_progress: job?.progress ?? existingEntry?.generation_progress ?? 0,
          checkpoint_job_id: params.jobId,
          error_message:
            job?.error || existingEntry?.error_message || 'AI generation failed — Tap Retry',
          created_at: existingEntry?.created_at || now,
          updated_at: now,
          regen_status: 'idle',
        };
        upsertEntry(errorEntry);
        return errorEntry;
      }

      // Case 3: Non-blocking save WHILE AI is still generating -> shows "Coming Soon" + live Progress Bar immediately!
      const currentStage: AiPipelineStage =
        job?.currentStage || existingEntry?.generation_stage || 1;
      const pendingEntry: AdminUploadEntry = {
        id: entryId,
        class_id: params.classId,
        class_name: params.className,
        subject_id: params.subjectId,
        subject_name: params.subjectName,
        date: existingEntry?.date || today,
        topic_name:
          customTopic ||
          job?.topicName ||
          (existingEntry && !existingEntry.topic_name.includes('Generating...')
            ? existingEntry.topic_name
            : `${params.subjectName} — Generating...`),
        short_slug: existingEntry?.short_slug || params.subjectId,
        note: job?.note || existingEntry?.note || null,
        auto_homework:
          job?.autoHomework?.length
            ? job.autoHomework
            : existingEntry?.auto_homework || [],
        regular_homework: regularHomework,
        status: 'generating',
        generation_stage: currentStage,
        stage_label:
          job?.stageLabel || existingEntry?.stage_label || AI_STAGE_LABELS[currentStage],
        generation_progress: job?.progress ?? existingEntry?.generation_progress ?? 12,
        checkpoint_job_id: params.jobId,
        created_at: existingEntry?.created_at || now,
        updated_at: now,
        regen_status: 'idle',
      };

      linkedSavesRef.current.set(params.jobId, {
        entryId,
        customTopicName: customTopic,
        regularHomework,
      });

      upsertEntry(pendingEntry);
      return pendingEntry;
    },
    [finalizeQueuedEntry, persistEntries]
  );

  /**
   * True Checkpointed Resume on Retry:
   * - Loads persisted Checkpoint (including persisted scan `images`, `extractedText`, `note`, `autoHomework`, `manualHomework`) from IndexedDB `ai_upload_jobs`
   * - If publish failed at 95–96% with Notes & Homework already done, skips Stages 1–3 completely and ONLY retries Firestore publish in < 1s!
   * - Otherwise resumes strictly the unfinished Stage or Parallel Worker without wasting completed work.
   */
  const retryUploadEntry = useCallback(
    (entryId: string) => {
      const target = rawEntriesRef.current.find((e) => e.id === entryId);
      if (!target) return;

      abortControllersByEntryRef.current.get(entryId)?.abort();
      const controller = new AbortController();
      abortControllersByEntryRef.current.set(entryId, controller);

      const checkpointKey = target.checkpoint_job_id || entryId;

      void (async () => {
        const savedCheckpoint =
          (await offlineDb.getAiUploadJob(checkpointKey)) ||
          (await offlineDb.getAiUploadJob(entryId));

        const ramImages = ramImagesByEntryRef.current.get(entryId) || [];
        const ramExtra = ramExtraSourcesByEntryRef.current.get(entryId);
        const persistedImages = savedCheckpoint?.images || [];
        const availableImages = persistedImages.length > 0 ? persistedImages : ramImages;
        const availableUrls =
          savedCheckpoint?.urls && savedCheckpoint.urls.length > 0
            ? savedCheckpoint.urls
            : ramExtra?.urls || [];
        const availableTexts =
          savedCheckpoint?.texts && savedCheckpoint.texts.length > 0
            ? savedCheckpoint.texts
            : ramExtra?.texts || [];

        const readyNote = savedCheckpoint?.note || target.note;
        const readyHw =
          savedCheckpoint?.autoHomework && savedCheckpoint.autoHomework.length > 0
            ? savedCheckpoint.autoHomework
            : target.auto_homework;

        const hasNote = Boolean(readyNote);
        const hasHw = Boolean((readyHw && readyHw.length > 0) || savedCheckpoint?.hwDone);
        const hasExtracted = Boolean(savedCheckpoint?.extractedText);
        const hasResearch = Boolean(savedCheckpoint?.researchBrief);

        const resumeStage: AiPipelineStage =
          hasNote && hasHw
            ? 3
            : hasResearch || hasNote || hasHw
              ? 3
              : hasExtracted
                ? 2
                : 1;
        const resumeProgress =
          hasNote && hasHw
            ? 96
            : hasNote || hasHw
              ? 75
              : hasResearch
                ? 50
                : hasExtracted
                  ? 25
                  : 10;
        const resumeLabel =
          hasNote && hasHw
            ? 'Publishing live...'
            : hasNote
              ? 'Notes ready — generating Homework...'
              : hasHw
                ? 'Homework ready — generating Notes...'
                : hasResearch
                  ? AI_STAGE_LABELS[3]
                  : hasExtracted
                    ? AI_STAGE_LABELS[2]
                    : AI_STAGE_LABELS[1];

        // Sync both list row AND draftJobs immediately so any open hydrated popup switches to live progress!
        setDraftJobs((prev) => ({
          ...prev,
          [checkpointKey]: {
            jobId: checkpointKey,
            status: 'generating',
            currentStage: resumeStage,
            stageLabel: resumeLabel,
            progress: resumeProgress,
            notesDone: hasNote,
            hwDone: hasHw,
            topicName: readyNote?.topic_name || savedCheckpoint?.topicName || target.topic_name,
            note: readyNote || null,
            autoHomework: readyHw || [],
            detectedSubject: savedCheckpoint?.detectedSubject || prev[checkpointKey]?.detectedSubject || '',
            error: undefined,
          },
        }));

        persistEntries((prev) =>
          prev.map((item) =>
            item.id === entryId
              ? {
                  ...item,
                  status: 'generating',
                  generation_stage: resumeStage,
                  stage_label: resumeLabel,
                  generation_progress: resumeProgress,
                  checkpoint_job_id: checkpointKey,
                  error_message: undefined,
                  updated_at: Date.now(),
                }
              : item
          )
        );

        // SMART 96% RETRY: Notes & Homework already generated -> skip ALL AI stages and ONLY publish live!
        if (readyNote && hasHw) {
          await finalizeQueuedEntry(
            entryId,
            readyNote,
            readyHw || [],
            target.topic_name.includes('Generating...') ? undefined : target.topic_name,
            checkpointKey
          );
          abortControllersByEntryRef.current.delete(entryId);
          return;
        }

        if (
          savedCheckpoint ||
          availableImages.length > 0 ||
          availableUrls.length > 0 ||
          availableTexts.length > 0 ||
          target.note
        ) {
          const fallbackCp: AiUploadJobCheckpoint | null =
            savedCheckpoint ||
            (target.note
              ? {
                  id: checkpointKey,
                  entryId,
                  classId: target.class_id,
                  className: target.class_name,
                  subjectId: target.subject_id,
                  subjectName: target.subject_name,
                  topicName: target.note.topic_name,
                  extractedText: extractPlainNoteText(target.note),
                  researchBrief: extractPlainNoteText(target.note),
                  images: availableImages,
                  urls: availableUrls,
                  texts: availableTexts,
                  manualHomework: target.regular_homework.map((r) => r.question_text),
                  stage: 3,
                  progress: 75,
                  stageLabel: 'Notes ready — generating Homework...',
                  notesDone: true,
                  hwDone: false,
                  status: 'generating',
                  isValidStudyContent: true,
                  note: target.note,
                  createdAt: target.created_at,
                  updatedAt: Date.now(),
                }
              : null);

          await runCheckpointedPipeline({
            checkpointId: checkpointKey,
            draftJobId: checkpointKey,
            entryId,
            images: availableImages,
            urls: availableUrls,
            texts: availableTexts,
            className: target.class_name,
            subjectName: target.subject_name,
            topicHint: target.topic_name.replace(/ — Generating\.\.\.$/, ''),
            existingCheckpoint: fallbackCp,
            signal: controller.signal,
          });
          abortControllersByEntryRef.current.delete(entryId);
          return;
        }

        // Case 3: Legacy failed entry with no checkpoint/images -> clean regenerate fallback
        try {
          const res = await dataService.generateNotesAndHomework({
            images: [],
            className: target.class_name,
            subjectName: target.subject_name,
            topicHint: target.topic_name.replace(/ — Generating\.\.\.$/, ''),
            mode: 'regenerate',
            existingNoteText: extractPlainNoteText(target.note),
            signal: controller.signal,
          });
          abortControllersByEntryRef.current.delete(entryId);
          if (!res.note) throw new Error('Retry produced empty note.');
          await finalizeQueuedEntry(
            entryId,
            res.note,
            res.autoHomework,
            target.topic_name.includes('Generating...') ? undefined : target.topic_name,
            checkpointKey
          );
        } catch (err) {
          abortControllersByEntryRef.current.delete(entryId);
          if (err instanceof Error && err.message === 'CANCELLED') return;
          const msg = formatAiErrorMessage(err);
          persistEntries((prev) =>
            prev.map((item) =>
              item.id === entryId
                ? {
                    ...item,
                    status: 'error',
                    error_message: msg,
                    updated_at: Date.now(),
                  }
                : item
            )
          );
        }
      })();
    },
    [finalizeQueuedEntry, persistEntries, runCheckpointedPipeline]
  );

  /** 1-tap cancel & remove for any Generating ("Coming Soon"), Invalid Image, or Failed row */
  const cancelPendingUploadEntry = useCallback(
    (entryId: string) => {
      const target = rawEntriesRef.current.find((e) => e.id === entryId);
      const entryCtrl = abortControllersByEntryRef.current.get(entryId);
      if (entryCtrl) {
        entryCtrl.abort();
        abortControllersByEntryRef.current.delete(entryId);
      }

      for (const [jobId, linked] of linkedSavesRef.current.entries()) {
        if (linked.entryId === entryId) {
          linkedSavesRef.current.delete(jobId);
          const jobCtrl = abortControllersByJobRef.current.get(jobId);
          if (jobCtrl) {
            jobCtrl.abort();
            abortControllersByJobRef.current.delete(jobId);
          }
          void offlineDb.deleteAiUploadJob(jobId);
        }
      }

      // Immediately purge temporary scan photos & checkpoint on X Cancel
      void offlineDb.deleteAiUploadJob(entryId);
      if (target?.checkpoint_job_id) {
        void offlineDb.deleteAiUploadJob(target.checkpoint_job_id);
      }
      ramImagesByEntryRef.current.delete(entryId);
      ramExtraSourcesByEntryRef.current.delete(entryId);
      persistEntries((prev) => prev.filter((item) => item.id !== entryId));
    },
    [persistEntries]
  );

  const startRegenerateNote = useCallback(
    (entryId: string) => {
      const target = rawEntriesRef.current.find((e) => e.id === entryId);
      if (!target || target.regen_status === 'generating') return;

      // OLD note remains LIVE on Student Website while regenerating!
      persistEntries((prev) =>
        prev.map((item) =>
          item.id === entryId
            ? {
                ...item,
                regen_status: 'generating',
                regen_error: undefined,
                updated_at: Date.now(),
              }
            : item
        )
      );

      const ramImages = ramImagesByEntryRef.current.get(entryId) || [];

      void dataService
        .generateNotesAndHomework({
          images: ramImages,
          className: target.class_name,
          subjectName: target.subject_name,
          topicHint: target.topic_name,
          mode: 'regenerate',
          existingNoteText: extractPlainNoteText(target.note),
        })
        .then(async ({ note }) => {
          const meaningfulCount = Array.isArray(note?.blocks)
            ? note.blocks.filter((b) => {
                if (!b) return false;
                if (b.type === 'heading') return Boolean(b.text?.trim());
                if (b.type === 'paragraph' || b.type === 'definition' || b.type === 'exam_important') {
                  return Array.isArray(b.segments) && b.segments.some((s) => s.text?.trim().length >= 4);
                }
                if (b.type === 'bullets' || b.type === 'revision') {
                  return Array.isArray(b.items) && b.items.length > 0;
                }
                if (b.type === 'formula') {
                  return (b.entries && b.entries.length > 0) || (b.lines && b.lines.length > 0);
                }
                if (b.type === 'example') {
                  return Boolean(b.question || b.steps?.length || b.segments?.length || b.items?.length);
                }
                return true;
              }).length
            : 0;

          if (!note || meaningfulCount < 3) {
            throw new Error(
              'Regeneration returned incomplete notes (< 3 sections). Your current live note is untouched — tap Retry.'
            );
          }

          const noteWithStudioAudio = await generateDiagramStudioAudioForNote(
            note,
            target.subject_name
          ).catch(() => note);

          persistEntries((prev) =>
            prev.map((item) =>
              item.id === entryId
                ? {
                    ...item,
                    regen_status: 'preview',
                    regen_candidate_note: noteWithStudioAudio,
                    regen_error: undefined,
                    updated_at: Date.now(),
                  }
                : item
            )
          );
        })
        .catch((err) => {
          const msg = formatAiErrorMessage(err);
          persistEntries((prev) =>
            prev.map((item) =>
              item.id === entryId
                ? {
                    ...item,
                    regen_status: 'error',
                    regen_candidate_note: null,
                    regen_error: msg,
                    updated_at: Date.now(),
                  }
                : item
            )
          );
        });
    },
    [persistEntries]
  );

  const approveRegeneratedNote = useCallback(
    async (entryId: string) => {
      const target = rawEntriesRef.current.find((e) => e.id === entryId);
      if (!target || !target.regen_candidate_note) return;

      const approvedNote = target.regen_candidate_note;
      await dataService.approveRegeneratedNoteLive(target, approvedNote);

      persistEntries((prev) =>
        prev.map((item) =>
          item.id === entryId
            ? {
                ...item,
                topic_name: approvedNote.topic_name,
                short_slug: approvedNote.short_slug,
                note: approvedNote,
                regen_status: 'idle',
                regen_candidate_note: null,
                regen_error: undefined,
                updated_at: Date.now(),
              }
            : item
        )
      );
    },
    [persistEntries]
  );

  const discardRegeneratedNote = useCallback(
    (entryId: string) => {
      persistEntries((prev) =>
        prev.map((item) =>
          item.id === entryId
            ? {
                ...item,
                regen_status: 'idle',
                regen_candidate_note: null,
                regen_error: undefined,
              }
            : item
        )
      );
    },
    [persistEntries]
  );

  const deleteUploadEntry = useCallback(
    async (entryId: string) => {
      const target = rawEntriesRef.current.find((e) => e.id === entryId);
      if (!target) return;

      await dataService.deleteAdminUploadFromLive(target);
      ramImagesByEntryRef.current.delete(entryId);
      ramExtraSourcesByEntryRef.current.delete(entryId);
      void offlineDb.deleteAiUploadJob(entryId);
      if (target.checkpoint_job_id) {
        void offlineDb.deleteAiUploadJob(target.checkpoint_job_id);
      }
      persistEntries((prev) => prev.filter((item) => item.id !== entryId));
    },
    [persistEntries]
  );

  const refreshClasses = useCallback(async () => {
    const clsList = await dataService.getClassesList();
    setClasses(clsList);
    instantCache.setClassesList(clsList);
  }, []);

  const updateSiteName = useCallback((name: string) => {
    const clean = name.trim();
    if (clean) setSiteName(clean);
  }, []);

  const value = useMemo<AdminUploadQueueContextValue>(
    () => ({
      session,
      siteName,
      classes,
      scopedClasses,
      loading,
      visibleEntries,
      getEntryById,
      draftJobs,
      startScanJob,
      retryDraftJob,
      cancelScanJob,
      commitDraftToQueue,
      loadUploadJobCheckpoint,
      retryUploadEntry,
      cancelPendingUploadEntry,
      startRegenerateNote,
      approveRegeneratedNote,
      discardRegeneratedNote,
      deleteUploadEntry,
      refreshClasses,
      updateSiteName,
    }),
    [
      session,
      siteName,
      classes,
      scopedClasses,
      loading,
      visibleEntries,
      getEntryById,
      draftJobs,
      startScanJob,
      retryDraftJob,
      cancelScanJob,
      commitDraftToQueue,
      loadUploadJobCheckpoint,
      retryUploadEntry,
      cancelPendingUploadEntry,
      startRegenerateNote,
      approveRegeneratedNote,
      discardRegeneratedNote,
      deleteUploadEntry,
      refreshClasses,
      updateSiteName,
    ]
  );

  return (
    <AdminUploadQueueContext.Provider value={value}>
      {children}
    </AdminUploadQueueContext.Provider>
  );
};

export function useAdminUploadQueue(): AdminUploadQueueContextValue {
  const ctx = useContext(AdminUploadQueueContext);
  if (!ctx) {
    throw new Error('useAdminUploadQueue must be used within AdminUploadQueueProvider');
  }
  return ctx;
}
