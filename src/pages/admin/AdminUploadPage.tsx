import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  Circle,
  FileText,
  Globe,
  Image as ImageIcon,
  Link2,
  Loader2,
  Lock,
  Menu,
  Play,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import type { AdminUploadEntry, UploadSourceItem } from '../../types';
import { compressImageFile } from '../../lib/cloudinary';
import { dataService } from '../../lib/dataService';
import { extractUrlMetadata } from '../../lib/urlMetadataExtractor';
import {
  useAdminUploadQueue,
  type CompressedScanImage,
  type DraftScanJobState,
} from './AdminUploadQueueContext';
import { CustomSelect } from '../../components/CustomSelect';

interface AdminUploadPageProps {
  onOpenMenu: () => void;
  onOpenNotesAnalyzer: (entryId: string) => void;
  onOpenHomeworkAnalyzer: (entryId: string) => void;
}

/** Normalizes common Indian coaching subject names so Maths/Math don't false-alarm while Hindi/Maths clearly mismatch */
function normalizeSubjectKey(raw: string): string {
  const s = raw.toLowerCase().trim().replace(/[^a-z0-9\u0900-\u097f]+/g, ' ');
  if (!s) return '';
  if (/(^|\s)(math|maths|mathematics|ganit|गणित)(\s|$)/.test(s)) return 'maths';
  if (/(^|\s)(social science|social studies|sst|samajik|सामाजिक)(\s|$)/.test(s)) {
    return 'social_science';
  }
  if (/(^|\s)(science|sci|vigyan|विज्ञान)(\s|$)/.test(s)) return 'science';
  if (/(^|\s)(hindi|हिन्दी|हिंदी)(\s|$)/.test(s)) return 'hindi';
  if (/(^|\s)(english|eng|अंग्रेजी|अंग्रेज़ी)(\s|$)/.test(s)) return 'english';
  if (/(^|\s)(physics|phy|भौतिक|भौतिकी)(\s|$)/.test(s)) return 'physics';
  if (/(^|\s)(chemistry|chem|रसायन)(\s|$)/.test(s)) return 'chemistry';
  if (/(^|\s)(biology|bio|जीव)(\s|$)/.test(s)) return 'biology';
  if (/(^|\s)(sanskrit|संस्कृत)(\s|$)/.test(s)) return 'sanskrit';
  if (/(^|\s)(computer|comp|cs|it|कंप्यूटर)(\s|$)/.test(s)) return 'computer';
  if (/(^|\s)(history|इतिहास)(\s|$)/.test(s)) return 'history';
  if (/(^|\s)(geography|geo|भूगोल)(\s|$)/.test(s)) return 'geography';
  if (/(^|\s)(civics|polity|नागरिक)(\s|$)/.test(s)) return 'civics';
  if (/(^|\s)(economics|eco|अर्थशास्त्र)(\s|$)/.test(s)) return 'economics';
  return s.replace(/\s+/g, '_');
}

const AutoExpandTextarea: React.FC<{
  value: string;
  onChange: (val: string) => void;
  placeholder: string;
  index: number;
  canRemove: boolean;
  onRemove: () => void;
}> = ({ value, onChange, placeholder, index, canRemove, onRemove }) => {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(46, el.scrollHeight)}px`;
  }, [value]);

  return (
    <div className="relative flex items-start gap-2">
      <textarea
        ref={ref}
        rows={1}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={`Manual homework question ${index + 1}`}
        className="w-full resize-none overflow-hidden rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-3.5 py-2.5 text-sm font-hindi text-[#0F172A] dark:text-[#F1F1F1] placeholder:font-sans placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB] transition-colors leading-relaxed"
      />
      {canRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label="Remove homework box"
          className="mt-1.5 w-8 h-8 rounded-full shrink-0 flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-500 transition-colors"
        >
          <X className="w-4 h-4" strokeWidth={1.75} />
        </button>
      )}
    </div>
  );
};

export const AdminUploadPage: React.FC<AdminUploadPageProps> = ({
  onOpenMenu,
  onOpenNotesAnalyzer,
  onOpenHomeworkAnalyzer,
}) => {
  const {
    session,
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
  } = useAdminUploadQueue();

  const isTeacher = session.role === 'teacher';

  // Header Smart Filter state
  const [filterClassId, setFilterClassId] = useState<string>('all');
  const [filterSubjectId, setFilterSubjectId] = useState<string>(
    isTeacher && session.assignedSubject ? session.assignedSubject : 'all'
  );
  const [filterModalOpen, setFilterModalOpen] = useState(false);
  const [draftFilterClass, setDraftFilterClass] = useState<string>('all');
  const [draftFilterSubject, setDraftFilterSubject] = useState<string>('all');

  // Tabs: Note | Homework
  const [activeTab, setActiveTab] = useState<'note' | 'homework'>('note');

  // 4-Option Upload Source Chooser Modal (Camera | Gallery | URL | Text)
  const [captureModalOpen, setCaptureModalOpen] = useState(false);
  const [chooserMode, setChooserMode] = useState<'initial' | 'append'>('initial');
  const [compressing, setCompressing] = useState(false);

  // URL Input Modal & Smart In-Modal Researched Text Entry Modal
  const [urlModalOpen, setUrlModalOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [textModalOpen, setTextModalOpen] = useState(false);
  const [textDraft, setTextDraft] = useState('');
  const [textError, setTextError] = useState<string | null>(null);
  const [textResearchStage, setTextResearchStage] = useState<
    'idle' | 'researching' | 'complete' | 'error'
  >('idle');
  const [textResearchStep, setTextResearchStep] = useState<1 | 2>(1);
  const [textResearchResult, setTextResearchResult] = useState<{
    topicName: string;
    detectedSubject: string;
    scopeSummary: string;
    researchedContent: string;
  } | null>(null);
  const textResearchAbortRef = useRef<AbortController | null>(null);
  const [previewSource, setPreviewSource] = useState<UploadSourceItem | null>(null);

  // Full-Screen AI Scan & Homework Entry Popup
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [scanSources, setScanSources] = useState<UploadSourceItem[]>([]);
  const [scanClassId, setScanClassId] = useState<string>('');
  const [scanSubjectId, setScanSubjectId] = useState<string>('');
  const [subjectTouchedByUser, setSubjectTouchedByUser] = useState(false);
  const [topicName, setTopicName] = useState<string>('');
  const [topicTouchedByUser, setTopicTouchedByUser] = useState(false);
  const [manualHwList, setManualHwList] = useState<string[]>(['']);
  const [savingDraft, setSavingDraft] = useState(false);
  const [scanFormError, setScanFormError] = useState<string | null>(null);
  const [offlineToast, setOfflineToast] = useState<string | null>(null);

  const showOfflineToast = () => {
    setOfflineToast('Internet required for this action');
    window.setTimeout(() => setOfflineToast(null), 2600);
  };

  // Synchronous double-tap lock for Save button
  const saveLockRef = useRef<boolean>(false);

  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const replacePhotoInputRef = useRef<HTMLInputElement>(null);
  const textEntryAreaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (textModalOpen) {
      window.setTimeout(() => textEntryAreaRef.current?.focus(), 60);
    }
  }, [textModalOpen]);

  // Resolve Teacher's locked single subject name
  const teacherLockedSubjectName = useMemo(() => {
    if (!isTeacher || !session.assignedSubject) return '';
    for (const cls of scopedClasses) {
      const found = cls.subjects.find((s) => s.id === session.assignedSubject);
      if (found) return found.name;
    }
    return session.assignedSubject.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }, [isTeacher, session.assignedSubject, scopedClasses]);

  // Dynamic subjects for Header Filter Modal
  const filterModalSubjects = useMemo(() => {
    const map = new Map<string, string>();
    const pool =
      draftFilterClass === 'all'
        ? scopedClasses
        : scopedClasses.filter((c) => c.id === draftFilterClass);
    for (const cls of pool) {
      for (const s of cls.subjects) {
        if (!map.has(s.id)) map.set(s.id, s.name);
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [scopedClasses, draftFilterClass]);

  // Subjects available inside the AI Scan Popup for the chosen scanClassId
  const scanClassObj = useMemo(
    () => scopedClasses.find((c) => c.id === scanClassId) || scopedClasses[0] || null,
    [scopedClasses, scanClassId]
  );

  const scanSubjects = useMemo(() => {
    if (!scanClassObj) return [];
    if (isTeacher && session.assignedSubject) {
      return scanClassObj.subjects.filter((s) => s.id === session.assignedSubject);
    }
    return scanClassObj.subjects;
  }, [scanClassObj, isTeacher, session.assignedSubject]);

  const scanSubjectObj = useMemo(
    () => scanSubjects.find((s) => s.id === scanSubjectId) || scanSubjects[0] || null,
    [scanSubjects, scanSubjectId]
  );

  const hasActiveFilter =
    filterClassId !== 'all' || (!isTeacher && filterSubjectId !== 'all');

  const filteredEntries = useMemo(() => {
    return visibleEntries.filter((entry) => {
      if (filterClassId !== 'all' && entry.class_id !== filterClassId) return false;
      if (isTeacher && session.assignedSubject) {
        if (entry.subject_id !== session.assignedSubject) return false;
      } else if (filterSubjectId !== 'all' && entry.subject_id !== filterSubjectId) {
        return false;
      }
      return true;
    });
  }, [visibleEntries, filterClassId, filterSubjectId, isTeacher, session.assignedSubject]);

  const editingEntry = editingEntryId ? getEntryById(editingEntryId) : undefined;

  const activeJob: DraftScanJobState | undefined = useMemo(() => {
    if (activeJobId && draftJobs[activeJobId]) {
      return draftJobs[activeJobId];
    }
    if (editingEntry) {
      const hasNote = Boolean(editingEntry.note);
      const hasHw = Boolean(editingEntry.auto_homework && editingEntry.auto_homework.length > 0);
      const stageNum = editingEntry.generation_stage || 1;
      const inferredStage1Done =
        editingEntry.status === 'ready' || stageNum >= 2 || hasNote || hasHw;
      return {
        jobId: editingEntry.checkpoint_job_id || editingEntry.id,
        status: editingEntry.status,
        currentStage: stageNum,
        stageLabel:
          editingEntry.stage_label ||
          (editingEntry.status === 'ready'
            ? 'All Content Ready'
            : editingEntry.status === 'error'
              ? editingEntry.error_message || 'Generation failed — Tap Retry'
              : 'Analyzing Sources...'),
        progress:
          editingEntry.status === 'ready'
            ? 100
            : Math.max(0, Math.min(100, Math.round(editingEntry.generation_progress ?? 12))),
        stage1Done: inferredStage1Done,
        stage2Done: inferredStage1Done,
        notesDone: hasNote,
        hwDone: hasHw,
        diagramsDone: editingEntry.status === 'ready' || hasNote,
        activeKeyLabel: editingEntry.active_key_label || 'Key 1 Active',
        failedWorker:
          editingEntry.status === 'error'
            ? hasNote && hasHw
              ? 'publish'
              : hasNote && !hasHw
                ? 'homework'
                : !hasNote && hasHw
                  ? 'notes'
                  : inferredStage1Done
                    ? 'combined_stage3'
                    : 'stage1'
            : undefined,
        topicName: editingEntry.topic_name.includes('Generating...')
          ? undefined
          : editingEntry.topic_name,
        note: editingEntry.note,
        autoHomework: editingEntry.auto_homework || [],
        error: editingEntry.error_message,
      };
    }
    return undefined;
  }, [activeJobId, draftJobs, editingEntry]);

  const hasStartedJob = Boolean(activeJobId || editingEntryId);
  const isInvalidImage = activeJob?.status === 'invalid';

  // Detect subject mismatch immediately after Stage 1 completes (even while Stages 2/3 run)
  const subjectMismatch = useMemo(() => {
    if (!activeJob || activeJob.status === 'invalid') return null;
    const detected = (activeJob.detectedSubject || '').trim();
    const selected = (scanSubjectObj?.name || teacherLockedSubjectName || '').trim();
    if (!detected || !selected) return null;

    const detectedKey = normalizeSubjectKey(detected);
    const selectedKey = normalizeSubjectKey(selected);
    if (!detectedKey || !selectedKey || detectedKey === selectedKey) return null;

    const matchedSubject = !isTeacher
      ? scanSubjects.find((s) => {
          const sk = normalizeSubjectKey(s.name);
          return sk === detectedKey || sk.includes(detectedKey) || detectedKey.includes(sk);
        }) || null
      : null;

    return {
      detected,
      selected,
      matchedSubject,
    };
  }, [activeJob, scanSubjectObj?.name, teacherLockedSubjectName, isTeacher, scanSubjects]);

  // Auto-select detected Subject ONLY for Master Admin (NEVER overwrite a Normal Teacher's locked assignedSubject!)
  useEffect(() => {
    if (!scanModalOpen || isTeacher || subjectTouchedByUser) return;
    if (!activeJob?.stage1Done || !activeJob?.detectedSubject) return;
    const detectedKey = normalizeSubjectKey(activeJob.detectedSubject);
    if (!detectedKey) return;
    const matched = scanSubjects.find((s) => {
      const sk = normalizeSubjectKey(s.name);
      return sk === detectedKey || sk.includes(detectedKey) || detectedKey.includes(sk);
    });
    if (matched && matched.id !== scanSubjectId) {
      setScanSubjectId(matched.id);
    }
  }, [
    scanModalOpen,
    isTeacher,
    subjectTouchedByUser,
    activeJob?.stage1Done,
    activeJob?.detectedSubject,
    scanSubjects,
    scanSubjectId,
  ]);

  // Auto-fill editable Topic Name as soon as Stage 1 detects it (unless user edited it)
  useEffect(() => {
    const detectedTopic = activeJob?.note?.topic_name || activeJob?.topicName;
    if (scanModalOpen && detectedTopic && !topicTouchedByUser) {
      setTopicName(detectedTopic);
    }
  }, [scanModalOpen, activeJob?.note?.topic_name, activeJob?.topicName, topicTouchedByUser]);

  const openFilterModal = () => {
    setDraftFilterClass(filterClassId);
    setDraftFilterSubject(
      isTeacher && session.assignedSubject ? session.assignedSubject : filterSubjectId
    );
    setFilterModalOpen(true);
  };

  const handleApplyHeaderFilter = (e: React.FormEvent) => {
    e.preventDefault();
    setFilterClassId(draftFilterClass);
    setFilterSubjectId(
      isTeacher && session.assignedSubject ? session.assignedSubject : draftFilterSubject
    );
    setFilterModalOpen(false);
  };

  const handleResetHeaderFilter = () => {
    setFilterClassId('all');
    setDraftFilterClass('all');
    const resetSubj = isTeacher && session.assignedSubject ? session.assignedSubject : 'all';
    setFilterSubjectId(resetSubj);
    setDraftFilterSubject(resetSubj);
    setFilterModalOpen(false);
  };

  const resolveDefaultClassAndSubject = () => {
    const chosenClass =
      (filterClassId !== 'all' && scopedClasses.find((c) => c.id === filterClassId)) ||
      scopedClasses[0] ||
      null;

    let chosenSubject = null;
    if (chosenClass) {
      if (isTeacher && session.assignedSubject) {
        chosenSubject =
          chosenClass.subjects.find((s) => s.id === session.assignedSubject) ||
          chosenClass.subjects[0] ||
          null;
      } else if (filterSubjectId !== 'all') {
        chosenSubject =
          chosenClass.subjects.find((s) => s.id === filterSubjectId) ||
          chosenClass.subjects[0] ||
          null;
      } else {
        chosenSubject = chosenClass.subjects[0] || null;
      }
    }

    return { chosenClass, chosenSubject };
  };

  const compressFiles = async (files: File[], maxCount: number): Promise<CompressedScanImage[]> => {
    const picked = files.slice(0, maxCount);
    const compressedList: CompressedScanImage[] = [];
    for (let i = 0; i < picked.length; i++) {
      const f = picked[i];
      if (!f.type.startsWith('image/')) continue;
      // Fast zero-storage compression (~70-110 KB/page, maxWidth 960px, quality 0.72)
      const res = await compressImageFile(f, 960, 0.72);
      compressedList.push({
        id: `scan_img_${Date.now()}_${i}`,
        base64: res.base64,
        mimeType: res.mimeType,
        previewUrl: res.base64,
      });
    }
    return compressedList;
  };

  const extractSourcesPayload = (sources: UploadSourceItem[]) => {
    const images: CompressedScanImage[] = [];
    const urls: string[] = [];
    const texts: string[] = [];
    const sourceLabels: string[] = [];
    let imgIdx = 0;
    let urlIdx = 0;
    let txtIdx = 0;

    for (const s of sources) {
      if (s.kind === 'image') {
        imgIdx += 1;
        images.push({
          id: s.id,
          base64: s.base64,
          mimeType: s.mimeType,
          previewUrl: s.previewUrl,
        });
        sourceLabels.push(`Image ${imgIdx}`);
      } else if (s.kind === 'url') {
        urlIdx += 1;
        urls.push(s.url);
        sourceLabels.push(urlIdx === 1 ? 'URL' : `URL ${urlIdx}`);
      } else if (s.kind === 'text') {
        txtIdx += 1;
        if (s.researchedContent) {
          texts.push(
            `[PRE-RESEARCHED TOPIC & SCOPE]\nTeacher Instruction: ${s.text}\nVerified Scope Summary: ${s.researchedSummary || ''}\nResearched Syllabus Content:\n${s.researchedContent}`
          );
          sourceLabels.push('Text Research');
        } else {
          texts.push(s.text);
          sourceLabels.push(txtIdx === 1 ? 'Text' : `Text ${txtIdx}`);
        }
      }
    }
    return { images, urls, texts, sourceLabels };
  };

  const closeScanPopupCleanly = () => {
    // Only cancel an unsaved brand-new draft! Closing a re-opened saved queue row keeps background generation running.
    if (!editingEntryId && activeJobId && activeJob?.status === 'generating') {
      cancelScanJob(activeJobId);
    }
    saveLockRef.current = false;
    setSavingDraft(false);
    setScanModalOpen(false);
    setScanSources([]);
    setPreviewSource(null);
    setActiveJobId(null);
    setEditingEntryId(null);
  };

  const openPendingEntryInPopup = async (entry: AdminUploadEntry) => {
    const jobKey = entry.checkpoint_job_id || entry.id;
    const cleanTopic = entry.topic_name.includes('Generating...') ? '' : entry.topic_name;
    const existingManualHw =
      entry.regular_homework && entry.regular_homework.length > 0
        ? entry.regular_homework.map((r) => r.question_text)
        : [''];

    saveLockRef.current = false;
    setSavingDraft(false);
    setEditingEntryId(entry.id);
    setActiveJobId(jobKey);
    setScanClassId(entry.class_id);
    setScanSubjectId(entry.subject_id);
    setTopicName(cleanTopic);
    setTopicTouchedByUser(Boolean(cleanTopic));
    setManualHwList(existingManualHw);
    setScanSources([]);
    setPreviewSource(null);
    setScanFormError(null);
    setScanModalOpen(true);

    // Hydrate persisted scan sources (Images, URLs, Texts) & manual homework from IndexedDB ai_upload_jobs
    try {
      const cp = await loadUploadJobCheckpoint(entry.id, entry.checkpoint_job_id);
      if (!cp) return;
      const hydratedSources: UploadSourceItem[] = [];
      (cp.images || []).forEach((img, idx) => {
        if (!img?.base64) return;
        hydratedSources.push({
          id: `hydrated_img_${idx}_${cp.updatedAt}`,
          kind: 'image',
          base64: img.base64,
          mimeType: img.mimeType || 'image/jpeg',
          previewUrl: img.base64,
        });
      });
      (cp.urls || []).forEach((url, idx) => {
        if (!url?.trim()) return;
        hydratedSources.push({
          id: `hydrated_url_${idx}_${cp.updatedAt}`,
          kind: 'url',
          url: url.trim(),
        });
      });
      (cp.texts || []).forEach((text, idx) => {
        if (!text?.trim()) return;
        hydratedSources.push({
          id: `hydrated_txt_${idx}_${cp.updatedAt}`,
          kind: 'text',
          text: text.trim(),
        });
      });
      if (hydratedSources.length > 0) {
        setScanSources(hydratedSources.slice(0, 5));
      }
      if (
        entry.regular_homework.length === 0 &&
        cp.manualHomework &&
        cp.manualHomework.length > 0
      ) {
        setManualHwList(cp.manualHomework);
      }
    } catch {
      // Non-fatal if IndexedDB read fails
    }
  };

  /**
   * PASSIVE 5-SOURCE STAGING (ZERO API CALLS UNTIL ADMIN TAPS "Start"!):
   * Adding sources stages them cleanly in the modal without firing or cancelling any API requests.
   */
  const openOrAppendSources = (addedSources: UploadSourceItem[], suggestedTopic?: string) => {
    if (addedSources.length === 0) return;

    if (chooserMode === 'append' && scanModalOpen) {
      if (hasStartedJob) return;
      const remaining = Math.max(0, 5 - scanSources.length);
      if (remaining === 0) return;
      const merged = [...scanSources, ...addedSources.slice(0, remaining)];
      setScanSources(merged);
      setScanFormError(null);
      if (suggestedTopic && !topicName.trim() && !topicTouchedByUser) {
        setTopicName(suggestedTopic);
      }
      return;
    }

    const initialSources = addedSources.slice(0, 5);
    const { chosenClass, chosenSubject } = resolveDefaultClassAndSubject();
    const clsId = chosenClass?.id || 'class_10';
    const subjId = chosenSubject?.id || session.assignedSubject || 'maths';

    saveLockRef.current = false;
    setSavingDraft(false);
    setEditingEntryId(null);
    setActiveJobId(null); // Staged passively — waiting for Admin to tap "Start"
    setScanSources(initialSources);
    setScanClassId(clsId);
    setScanSubjectId(subjId);
    setSubjectTouchedByUser(false);
    setTopicName(suggestedTopic || '');
    setTopicTouchedByUser(false);
    setManualHwList(['']);
    setScanFormError(null);
    setScanModalOpen(true);
  };

  /**
   * Explicitly starts the ultra-lean 2-call AI pipeline ONLY when Admin taps "Start".
   * Immediately locks "+ Add" and source delete buttons and transforms "Start" -> "Save".
   */
  const handleStartGeneration = () => {
    if (hasStartedJob || scanSources.length === 0) return;
    if (!navigator.onLine) {
      showOfflineToast();
      return;
    }
    const targetClass = scanClassObj;
    const targetSubject = scanSubjectObj;
    if (!targetClass || !targetSubject) {
      setScanFormError('Please select a Class and Subject before starting.');
      return;
    }

    const jobId = `job_${Date.now()}`;
    setScanFormError(null);
    setActiveJobId(jobId);

    const { images, urls, texts, sourceLabels } = extractSourcesPayload(scanSources);
    startScanJob({
      jobId,
      images,
      urls,
      texts,
      sourceLabels,
      className: targetClass.name,
      subjectName: targetSubject.name,
      topicHint: topicTouchedByUser ? topicName.trim() : topicName.trim() || undefined,
    });
  };

  const handleImageFilesPicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    setCaptureModalOpen(false);
    if (fileList.length === 0) return;

    const maxAllowed =
      chooserMode === 'append' && scanModalOpen ? Math.max(0, 5 - scanSources.length) : 5;
    if (maxAllowed === 0) return;

    setCompressing(true);
    try {
      const compressed = await compressFiles(fileList, maxAllowed);
      if (compressed.length === 0) return;

      const items: UploadSourceItem[] = compressed.map((img) => ({
        id: img.id,
        kind: 'image',
        base64: img.base64,
        mimeType: img.mimeType,
        previewUrl: img.previewUrl,
      }));
      openOrAppendSources(items);
    } finally {
      setCompressing(false);
    }
  };

  const handleAddUrlSource = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = urlDraft.trim();
    if (!raw) {
      setUrlError('Please enter a webpage or YouTube URL.');
      return;
    }
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    let parsed: URL;
    try {
      parsed = new URL(candidate);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Invalid protocol');
      }
    } catch {
      setUrlError('Enter a valid URL (e.g., https://youtube.com/...)');
      return;
    }

    const cleanUrl = parsed.toString();
    const itemId = `scan_url_${Date.now()}`;
    const newItem: UploadSourceItem = {
      id: itemId,
      kind: 'url',
      url: cleanUrl,
    };
    setUrlDraft('');
    setUrlError(null);
    setUrlModalOpen(false);
    openOrAppendSources([newItem]);

    // Real-time YouTube / Webpage metadata fetch (noembed.com -> oEmbed fallback)
    void extractUrlMetadata(cleanUrl).then((meta) => {
      if (!meta.title && !meta.videoId) return;
      setScanSources((prev) =>
        prev.map((src) =>
          src.id === itemId && src.kind === 'url'
            ? {
                ...src,
                videoTitle: meta.title || src.videoTitle,
                channelName: meta.channelName || src.channelName,
                videoId: meta.videoId || src.videoId,
              }
            : src
        )
      );
      if (meta.title) {
        setTopicName((curr) => (curr.trim() ? curr : meta.title!.slice(0, 120)));
      }
    });
  };

  const closeTextModalCleanly = () => {
    textResearchAbortRef.current?.abort();
    textResearchAbortRef.current = null;
    setTextModalOpen(false);
    setTextResearchStage('idle');
    setTextResearchStep(1);
    setTextResearchResult(null);
    setTextError(null);
  };

  /**
   * Smart In-Modal Live Topic Research:
   * - Clicking "Next" keeps the Text modal open and runs 1 focused research call respecting exact scope/exercise limits.
   * - Once complete, transforms "Next" into "Save".
   */
  const handleRunTextTopicResearch = async () => {
    const clean = textDraft.trim();
    if (clean.length < 3) {
      setTextError('Please write a topic name, chapter, or syllabus instruction.');
      return;
    }
    if (!navigator.onLine) {
      showOfflineToast();
      return;
    }

    textResearchAbortRef.current?.abort();
    const ctrl = new AbortController();
    textResearchAbortRef.current = ctrl;

    setTextError(null);
    setTextResearchStage('researching');
    setTextResearchStep(1);
    setTextResearchResult(null);

    const stepTimer = window.setTimeout(() => {
      setTextResearchStep(2);
    }, 1500);

    const { chosenClass, chosenSubject } = resolveDefaultClassAndSubject();
    const clsName = (scanModalOpen ? scanClassObj?.name : chosenClass?.name) || 'Class 10';
    const subjName =
      (scanModalOpen ? scanSubjectObj?.name : chosenSubject?.name) ||
      teacherLockedSubjectName ||
      'Maths';

    try {
      const res = await dataService.researchTextTopic({
        textPrompt: clean,
        className: clsName,
        subjectName: subjName,
        preferredKeyIndex: 0,
        signal: ctrl.signal,
      });
      if (ctrl.signal.aborted) return;
      setTextResearchResult({
        topicName: res.topicName,
        detectedSubject: res.detectedSubject,
        scopeSummary: res.scopeSummary,
        researchedContent: res.researchedContent,
      });
      setTextResearchStage('complete');
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setTextResearchStage('error');
      setTextError(
        err instanceof Error ? err.message : 'Unable to research topic — Please tap Next again.'
      );
    } finally {
      window.clearTimeout(stepTimer);
    }
  };

  const handleSaveResearchedTextSource = () => {
    const clean = textDraft.trim();
    if (!clean || !textResearchResult) return;

    const newItem: UploadSourceItem = {
      id: `scan_text_${Date.now()}`,
      kind: 'text',
      text: clean,
      researchedSummary: textResearchResult.scopeSummary,
      researchedContent: textResearchResult.researchedContent,
    };
    const suggestedTopic = textResearchResult.topicName;
    setTextDraft('');
    closeTextModalCleanly();
    openOrAppendSources([newItem], suggestedTopic);
  };

  const handleReplaceInvalidImages = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (fileList.length === 0) return;

    const compressed = await compressFiles(fileList, 5);
    if (compressed.length === 0) return;

    if (activeJobId) cancelScanJob(activeJobId);
    const items: UploadSourceItem[] = compressed.map((img) => ({
      id: img.id,
      kind: 'image',
      base64: img.base64,
      mimeType: img.mimeType,
      previewUrl: img.previewUrl,
    }));
    setScanSources(items);
    setActiveJobId(null);
    setTopicName('');
    setTopicTouchedByUser(false);
    setScanFormError(null);
  };

  const handleRemoveSource = (sourceId: string) => {
    // Locked once generation has started so active batch never corrupts mid-run
    if (hasStartedJob) return;
    const next = scanSources.filter((s) => s.id !== sourceId);
    setScanSources(next);
    if (previewSource?.id === sourceId) setPreviewSource(null);
  };

  const handleSaveDraft = async () => {
    // Strict double-tap Save protection (synchronous ref + disabled state)
    if (saveLockRef.current || savingDraft || !activeJobId || isInvalidImage) return;
    const targetClass = scanClassObj;
    const targetSubject = scanSubjectObj;

    if (!targetClass || !targetSubject) {
      setScanFormError('Please select a Class and Subject before saving.');
      return;
    }

    saveLockRef.current = true;
    setSavingDraft(true);
    setScanFormError(null);
    try {
      const { images, urls, texts } = extractSourcesPayload(scanSources);
      await commitDraftToQueue({
        jobId: activeJobId,
        existingEntryId: editingEntryId || undefined,
        classId: targetClass.id,
        className: targetClass.name,
        subjectId: targetSubject.id,
        subjectName: targetSubject.name,
        topicName,
        regularHomeworkTexts: manualHwList,
        images,
        urls,
        texts,
      });
      setScanModalOpen(false);
      setScanSources([]);
      setPreviewSource(null);
      setActiveJobId(null);
      setEditingEntryId(null);
    } catch (err) {
      setScanFormError(err instanceof Error ? err.message : 'Unable to save upload.');
    } finally {
      saveLockRef.current = false;
      setSavingDraft(false);
    }
  };

  const handleRowClick = (entry: AdminUploadEntry) => {
    if (entry.status !== 'ready') {
      void openPendingEntryInPopup(entry);
      return;
    }
    if (activeTab === 'note') {
      onOpenNotesAnalyzer(entry.id);
    } else {
      onOpenHomeworkAnalyzer(entry.id);
    }
  };

  return (
    <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] pb-12">
      {/* Hidden Zero-Storage File Inputs */}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(e) => void handleImageFilesPicked(e)}
        className="hidden"
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => void handleImageFilesPicked(e)}
        className="hidden"
      />
      <input
        ref={replacePhotoInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => void handleReplaceInvalidImages(e)}
        className="hidden"
      />

      {/* A. Sticky 56px Frosted Header */}
      <header className="sticky top-0 z-20 h-14 px-3 md:px-6 flex items-center justify-between bg-[#FFFFFF]/85 dark:bg-[#0F0F0F]/85 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="Open menu"
          className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all"
        >
          <Menu className="w-5 h-5" strokeWidth={1.75} />
        </button>

        <h1 className="text-[17px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
          Upload Page
        </h1>

        <button
          type="button"
          onClick={openFilterModal}
          aria-label="Filter uploads"
          className="relative w-10 h-10 -mr-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all"
        >
          <SlidersHorizontal className="w-5 h-5" strokeWidth={1.75} />
          {hasActiveFilter && (
            <span className="absolute top-2 right-2 w-2 h-2 rounded-full bg-[#2563EB] dark:bg-[#3B82F6] ring-2 ring-[#FFFFFF] dark:ring-[#0F0F0F]" />
          )}
        </button>
      </header>

      {/* B. Full-Width + Upload Dropzone */}
      <div className="max-w-4xl mx-auto">
        <button
          type="button"
          disabled={compressing}
          onClick={() => {
            if (!navigator.onLine) {
              showOfflineToast();
              return;
            }
            setChooserMode('initial');
            setCaptureModalOpen(true);
          }}
          className="w-[calc(100%-2rem)] mx-4 mt-4 h-36 rounded-2xl border-2 border-dashed border-gray-300 dark:border-zinc-700 bg-[#F8F9FA]/70 dark:bg-[#181818]/70 hover:border-blue-500/60 flex flex-col items-center justify-center gap-2 cursor-pointer active:scale-[0.99] transition-all disabled:opacity-60"
        >
          {compressing ? (
            <>
              <Loader2 className="w-7 h-7 text-[#2563EB] animate-spin" strokeWidth={1.75} />
              <span className="text-sm font-medium text-[#64748B] dark:text-[#AAAAAA]">
                Compressing photo...
              </span>
            </>
          ) : (
            <>
              <div className="w-11 h-11 rounded-full bg-[#FFFFFF] dark:bg-[#242424] border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1]">
                <Plus className="w-6 h-6" strokeWidth={1.75} />
              </div>
              <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                Upload Notes
              </span>
            </>
          )}
        </button>

        {/* D. Hairline -> Note | Homework Tabs -> Hairline */}
        <div className="mt-5 border-y border-[#E5E7EB] dark:border-[#27272A] grid grid-cols-2">
          <button
            type="button"
            onClick={() => setActiveTab('note')}
            className={`relative h-12 text-sm font-semibold transition-colors ${
              activeTab === 'note'
                ? 'text-[#0F172A] dark:text-[#F1F1F1]'
                : 'text-[#64748B] dark:text-[#AAAAAA] hover:text-[#0F172A] dark:hover:text-[#F1F1F1]'
            }`}
          >
            <span>Note</span>
            {activeTab === 'note' && (
              <span className="absolute bottom-0 left-6 right-6 h-[2.5px] rounded-full bg-[#2563EB] dark:bg-[#3B82F6]" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('homework')}
            className={`relative h-12 text-sm font-semibold transition-colors ${
              activeTab === 'homework'
                ? 'text-[#0F172A] dark:text-[#F1F1F1]'
                : 'text-[#64748B] dark:text-[#AAAAAA] hover:text-[#0F172A] dark:hover:text-[#F1F1F1]'
            }`}
          >
            <span>Homework</span>
            {activeTab === 'homework' && (
              <span className="absolute bottom-0 left-6 right-6 h-[2.5px] rounded-full bg-[#2563EB] dark:bg-[#3B82F6]" />
            )}
          </button>
        </div>

        {/* Clean Single-Row List (~24h Latest-Only per Class+Subject) */}
        {loading ? (
          <div className="divide-y divide-[#E5E7EB] dark:divide-[#27272A] px-4">
            {Array.from({ length: 4 }).map((_, idx) => (
              <div key={idx} className="h-14 flex items-center justify-between gap-4">
                <div className="h-6 w-16 rounded-lg skeleton" />
                <div className="h-4 w-24 rounded skeleton" />
                <div className="h-4 flex-1 max-w-[200px] rounded skeleton" />
              </div>
            ))}
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="px-6 py-16 text-center">
            <p className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
              No uploads in the last 24 hours
            </p>
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#AAAAAA]">
              Tap + above to upload photos, URLs, or text and publish notes &amp; homework.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#E5E7EB] dark:divide-[#27272A]">
            {filteredEntries.map((entry) => {
              const isGenerating = entry.status === 'generating';
              const isInvalid = entry.status === 'invalid';
              const isError = entry.status === 'error';
              const isNonReady = isGenerating || isInvalid || isError;
              const hasPendingApproval = entry.regen_status === 'preview';

              const progressPct = Math.max(
                0,
                Math.min(100, Math.round(entry.generation_progress ?? 12))
              );

              return (
                <div
                  key={entry.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => handleRowClick(entry)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleRowClick(entry);
                    }
                  }}
                  className="px-4 py-3.5 transition-colors hover:bg-[#F8F9FA] dark:hover:bg-[#181818] cursor-pointer active:bg-gray-100 dark:active:bg-[#202020]"
                >
                  <div className="grid grid-cols-[auto_minmax(0,0.85fr)_minmax(0,1.55fr)] items-center gap-2.5">
                    {/* Left: Compact Class Pill */}
                    <span className="px-2.5 py-1 rounded-lg bg-[#F8F9FA] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1] whitespace-nowrap tabular-nums">
                      {entry.class_name}
                    </span>

                    {/* Center: Bold Subject Name */}
                    <span className="text-sm font-bold text-[#0F172A] dark:text-[#F1F1F1] truncate">
                      {entry.subject_name}
                    </span>

                    {/* Right: Topic Name + Status Pill + 1-Tap Cancel/Delete (X) */}
                    <div className="flex items-center justify-end gap-1.5 min-w-0">
                      {!isNonReady && (
                        <span className="text-sm font-medium text-[#64748B] dark:text-[#AAAAAA] font-hindi truncate">
                          {entry.topic_name}
                        </span>
                      )}

                      {isGenerating && (
                        <>
                          <span className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 text-[11px] font-semibold whitespace-nowrap">
                            <Loader2 className="w-3 h-3 animate-spin" strokeWidth={2} />
                            <span>Coming Soon</span>
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              cancelPendingUploadEntry(entry.id);
                            }}
                            aria-label="Cancel and delete pending upload"
                            title="Cancel & delete"
                            className="shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-rose-500/15 hover:text-rose-500 active:scale-[0.94] transition-all"
                          >
                            <X className="w-3.5 h-3.5" strokeWidth={2} />
                          </button>
                        </>
                      )}

                      {isInvalid && (
                        <>
                          <span
                            title={entry.error_message || 'No study content detected'}
                            className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[11px] font-semibold whitespace-nowrap"
                          >
                            <AlertCircle className="w-3 h-3" strokeWidth={2} />
                            <span>Invalid Image</span>
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              cancelPendingUploadEntry(entry.id);
                            }}
                            aria-label="Delete invalid upload"
                            title="Delete"
                            className="shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-rose-500/15 hover:text-rose-500 active:scale-[0.94] transition-all"
                          >
                            <X className="w-3.5 h-3.5" strokeWidth={2} />
                          </button>
                        </>
                      )}

                      {isError && (
                        <>
                          <span
                            title={entry.error_message || 'Failed'}
                            className="text-[11px] font-semibold text-rose-600 dark:text-rose-400 whitespace-nowrap"
                          >
                            Failed
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!navigator.onLine) {
                                showOfflineToast();
                                return;
                              }
                              retryUploadEntry(entry.id);
                            }}
                            className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-full bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 text-[11px] font-semibold active:scale-[0.96] transition-all"
                          >
                            <RefreshCw className="w-3 h-3" strokeWidth={2} />
                            <span>Retry</span>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              cancelPendingUploadEntry(entry.id);
                            }}
                            aria-label="Delete failed upload"
                            title="Delete"
                            className="shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-rose-500/15 hover:text-rose-500 active:scale-[0.94] transition-all"
                          >
                            <X className="w-3.5 h-3.5" strokeWidth={2} />
                          </button>
                        </>
                      )}

                      {!isNonReady && activeTab === 'note' && hasPendingApproval && (
                        <span
                          className="shrink-0 w-2 h-2 rounded-full bg-emerald-500"
                          title="New version ready to approve"
                        />
                      )}
                    </div>
                  </div>

                  {/* Full-width sleek 4px live Progress Bar directly beneath every "Coming Soon" row */}
                  {isGenerating && (
                    <div className="mt-2.5 space-y-1">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="font-medium text-[#64748B] dark:text-[#AAAAAA] truncate">
                          {entry.stage_label || 'Generating Notes & Homework...'}
                        </span>
                        <span className="shrink-0 font-semibold text-[#0F172A] dark:text-[#F1F1F1] tabular-nums">
                          {progressPct}%
                        </span>
                      </div>
                      <div className="w-full h-1 rounded-full bg-[#E5E7EB] dark:bg-[#27272A] overflow-hidden">
                        <div
                          className={`h-full rounded-full bg-gradient-to-r transition-all duration-500 ease-out ${
                            progressPct >= 100
                              ? 'from-emerald-500 to-emerald-400'
                              : 'from-blue-500 to-blue-600'
                          }`}
                          style={{ width: `${Math.max(4, progressPct)}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Crisp 1-line real failure reason directly beneath Failed / Invalid rows */}
                  {(isError || isInvalid) && entry.error_message && (
                    <p className="mt-1.5 text-[11px] font-medium text-rose-600/90 dark:text-rose-400/90 truncate">
                      {entry.error_message}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Header Smart Filter Modal (Role-Scoped) */}
      {filterModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setFilterModalOpen(false)}
        >
          <form
            onSubmit={handleApplyHeaderFilter}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 shadow-xl animate-scale-in"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                Filter Uploads
              </h2>
              <button
                type="button"
                onClick={() => setFilterModalOpen(false)}
                aria-label="Close filter"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <div className="space-y-4">
              <div>
                <label
                  htmlFor="admin-upload-filter-class"
                  className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                >
                  Class
                </label>
                <CustomSelect
                  id="admin-upload-filter-class"
                  title="Filter by Class"
                  value={draftFilterClass}
                  onChange={(val) => {
                    setDraftFilterClass(val);
                    if (!isTeacher) setDraftFilterSubject('all');
                  }}
                  options={[
                    { value: 'all', label: isTeacher ? 'All Assigned Classes' : 'All Classes' },
                    ...scopedClasses.map((cls) => ({ value: cls.id, label: cls.name })),
                  ]}
                />
              </div>

              <div>
                <label
                  htmlFor="admin-upload-filter-subject"
                  className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                >
                  Subject
                </label>

                {isTeacher ? (
                  <div className="h-11 px-3.5 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#121212] flex items-center justify-between text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                    <span>{teacherLockedSubjectName}</span>
                    <Lock className="w-4 h-4 text-[#64748B] dark:text-[#AAAAAA]" strokeWidth={1.75} />
                  </div>
                ) : (
                  <CustomSelect
                    id="admin-upload-filter-subject"
                    title="Filter by Subject"
                    value={draftFilterSubject}
                    onChange={(val) => setDraftFilterSubject(val)}
                    options={[
                      { value: 'all', label: 'All Subjects' },
                      ...filterModalSubjects.map((s) => ({ value: s.id, label: s.name })),
                    ]}
                  />
                )}
              </div>
            </div>

            <div className="mt-6 flex items-center gap-2.5">
              {!isTeacher || scopedClasses.length > 1 ? (
                <button
                  type="button"
                  onClick={handleResetHeaderFilter}
                  className="flex-1 h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] active:scale-[0.97] transition-all"
                >
                  Reset
                </button>
              ) : null}
              <button
                type="submit"
                className="flex-1 h-11 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-semibold active:scale-[0.97] transition-all"
              >
                Apply
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 4-Option Upload Source Modal (Camera | Gallery | URL | Text) */}
      {captureModalOpen && (
        <div
          className="fixed inset-0 z-[60] bg-black/45 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setCaptureModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[92%] max-w-[360px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 shadow-xl animate-scale-in"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                Upload Notes Source
              </h2>
              <button
                type="button"
                onClick={() => setCaptureModalOpen(false)}
                aria-label="Close modal"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => cameraInputRef.current?.click()}
                className="h-24 rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] hover:border-[#2563EB] flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-all"
              >
                <Camera className="w-6 h-6 text-[#2563EB] dark:text-[#3B82F6]" strokeWidth={1.75} />
                <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  Camera
                </span>
              </button>

              <button
                type="button"
                onClick={() => galleryInputRef.current?.click()}
                className="h-24 rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] hover:border-[#10B981] flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-all"
              >
                <ImageIcon className="w-6 h-6 text-[#10B981]" strokeWidth={1.75} />
                <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  Gallery
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setCaptureModalOpen(false);
                  setUrlDraft('');
                  setUrlError(null);
                  setUrlModalOpen(true);
                }}
                className="h-24 rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] hover:border-violet-500 flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-all"
              >
                <Globe className="w-6 h-6 text-violet-600 dark:text-violet-400" strokeWidth={1.75} />
                <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  URL
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setCaptureModalOpen(false);
                  setTextDraft('');
                  setTextError(null);
                  setTextModalOpen(true);
                }}
                className="h-24 rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] hover:border-amber-500 flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-all"
              >
                <FileText className="w-6 h-6 text-amber-600 dark:text-amber-400" strokeWidth={1.75} />
                <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  Text
                </span>
              </button>
            </div>
            <p className="mt-3 text-center text-[11px] text-[#64748B] dark:text-[#AAAAAA]">
              Add up to 5 sources (Photos, URLs, or Text)
            </p>
          </div>
        </div>
      )}

      {/* URL Source Input Modal */}
      {urlModalOpen && (
        <div
          className="fixed inset-0 z-[60] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setUrlModalOpen(false)}
        >
          <form
            onSubmit={handleAddUrlSource}
            onClick={(e) => e.stopPropagation()}
            className="w-[92%] max-w-[380px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 shadow-xl animate-scale-in"
          >
            <div className="flex items-center justify-between mb-3.5">
              <div className="flex items-center gap-2">
                <Link2 className="w-4 h-4 text-violet-600 dark:text-violet-400" strokeWidth={2} />
                <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                  Add Source URL
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setUrlModalOpen(false)}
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
                if (urlError) setUrlError(null);
              }}
              placeholder="Enter YouTube or webpage URL"
              className="w-full h-11 px-3.5 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#121212] text-sm text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:border-violet-500"
            />
            {urlError && (
              <p className="mt-2 text-xs font-medium text-rose-500">{urlError}</p>
            )}

            <div className="mt-4 flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => setUrlModalOpen(false)}
                className="flex-1 h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] active:scale-[0.97] transition-all"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 h-11 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-semibold active:scale-[0.97] transition-all"
              >
                Add
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Full-Screen Text Entry Modal with In-Modal Live Topic Research */}
      {textModalOpen && (
        <div className="fixed inset-0 z-[60] bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col overflow-hidden animate-fade-in">
          <div className="sticky top-0 z-10 h-14 px-3 md:px-6 bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <FileText
                className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0"
                strokeWidth={1.75}
              />
              <h2 className="text-[16px] font-bold text-[#0F172A] dark:text-[#F1F1F1] truncate">
                Write Notes / Topic Text
              </h2>
            </div>
            <button
              type="button"
              onClick={closeTextModalCleanly}
              aria-label="Close text entry"
              className="w-10 h-10 -mr-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
            >
              <X className="w-5 h-5" strokeWidth={1.75} />
            </button>
          </div>

          <div className="flex-1 flex flex-col max-w-2xl w-full mx-auto px-4 md:px-6 py-4 min-h-0 gap-3">
            <textarea
              ref={textEntryAreaRef}
              value={textDraft}
              disabled={textResearchStage === 'researching'}
              onChange={(e) => {
                setTextDraft(e.target.value);
                if (textError) setTextError(null);
                if (textResearchStage !== 'idle') {
                  setTextResearchStage('idle');
                  setTextResearchResult(null);
                }
              }}
              placeholder="Write topic/chapter and exact syllabus boundary (e.g., Class 9 Maths Chapter 1 Number System — सिर्फ प्रश्नावली 1.2 तक ही देखना है)..."
              className="flex-1 w-full resize-none rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] p-4 text-[15px] font-hindi leading-relaxed text-[#0F172A] dark:text-[#F1F1F1] placeholder:font-sans placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB] disabled:opacity-70"
            />

            {/* Live In-Modal Research Micro-Status */}
            {textResearchStage === 'researching' && (
              <div className="rounded-xl border border-blue-500/25 bg-blue-500/8 dark:bg-blue-500/12 px-3.5 py-2.5 flex items-center gap-2.5 animate-fade-in">
                <Loader2
                  className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6] animate-spin shrink-0"
                  strokeWidth={2}
                />
                <span className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  {textResearchStep === 1
                    ? 'Researching topic & syllabus scope...'
                    : 'Collecting key concepts, formulas & exercises...'}
                </span>
              </div>
            )}

            {textResearchStage === 'complete' && textResearchResult && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 space-y-1 animate-fade-in">
                <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="w-4 h-4 shrink-0" strokeWidth={2} />
                  <span>✓ Research Complete</span>
                </div>
                <p className="text-xs font-hindi leading-relaxed text-[#0F172A] dark:text-[#E2E8F0] line-clamp-2">
                  {textResearchResult.scopeSummary}
                </p>
              </div>
            )}

            {textError && (
              <p className="text-xs font-medium text-rose-500">{textError}</p>
            )}
          </div>

          <div className="sticky bottom-0 z-10 px-4 md:px-6 py-3.5 bg-[#FFFFFF]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md border-t border-[#E5E7EB] dark:border-[#27272A]">
            <div className="max-w-2xl mx-auto">
              {textResearchStage === 'complete' && textResearchResult ? (
                <button
                  type="button"
                  onClick={handleSaveResearchedTextSource}
                  className="w-full h-12 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition-all"
                >
                  <Check className="w-4 h-4" strokeWidth={2.25} />
                  <span>Save</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleRunTextTopicResearch()}
                  disabled={textDraft.trim().length < 3 || textResearchStage === 'researching'}
                  className="w-full h-12 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {textResearchStage === 'researching' ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                      <span>Researching...</span>
                    </>
                  ) : (
                    <span>Next</span>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Quick Source Preview Modal (when tapping a URL or Text tile inside Upload Popup) */}
      {previewSource && previewSource.kind !== 'image' && (
        <div
          className="fixed inset-0 z-[65] bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setPreviewSource(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[92%] max-w-md max-h-[75vh] flex flex-col rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 shadow-xl animate-scale-in"
          >
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                {previewSource.kind === 'url' ? (
                  <Link2 className="w-4 h-4 text-violet-600 dark:text-violet-400" strokeWidth={2} />
                ) : (
                  <FileText className="w-4 h-4 text-amber-600 dark:text-amber-400" strokeWidth={2} />
                )}
                <h3 className="text-sm font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                  {previewSource.kind === 'url' ? 'Source URL' : 'Text Source'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setPreviewSource(null)}
                aria-label="Close preview"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <div className="overflow-y-auto rounded-xl bg-[#F8F9FA] dark:bg-[#121212] border border-[#E5E7EB] dark:border-[#27272A] p-3.5 text-sm text-[#0F172A] dark:text-[#F1F1F1] break-words whitespace-pre-wrap font-hindi leading-relaxed">
              {previewSource.kind === 'url' ? previewSource.url : previewSource.text}
            </div>
          </div>
        </div>
      )}

      {/* C. Full-Screen AI Scan & Homework Entry Popup */}
      {scanModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col overflow-hidden animate-fade-in">
          {/* Top Sticky Popup Header */}
          <div className="sticky top-0 z-10 h-14 px-3 md:px-6 bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={closeScanPopupCleanly}
              aria-label="Close scan popup"
              className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
            >
              <X className="w-5 h-5" strokeWidth={1.75} />
            </button>

            <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F8F9FA] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1] truncate">
              <span>{scanClassObj?.name || 'Class'}</span>
              <span className="text-[#94A3B8]">•</span>
              <span>{scanSubjectObj?.name || teacherLockedSubjectName || 'Subject'}</span>
              {isTeacher && <Lock className="w-3 h-3 text-[#64748B] ml-0.5" strokeWidth={1.75} />}
            </div>

            <div className="w-10" />
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 overflow-y-auto">
            <div className="max-w-2xl mx-auto px-4 md:px-6 py-4 space-y-5 pb-28">
              {/* Quick 1-Tap Class & Subject Context Pickers */}
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wide text-[#64748B] dark:text-[#AAAAAA] mb-1">
                      Class
                    </label>
                    <CustomSelect
                      title="Choose Class"
                      value={scanClassObj?.id || ''}
                      onChange={(nextCid) => {
                        setScanClassId(nextCid);
                        const nextCls = scopedClasses.find((c) => c.id === nextCid);
                        if (nextCls && !isTeacher) {
                          const keepSubj = nextCls.subjects.some((s) => s.id === scanSubjectId);
                          if (!keepSubj && nextCls.subjects[0]) {
                            setScanSubjectId(nextCls.subjects[0].id);
                          }
                        }
                      }}
                      triggerClassName="w-full h-10 px-3 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] focus:outline-none focus:border-[#2563EB] flex items-center justify-between gap-2 text-left cursor-pointer"
                      options={scopedClasses.map((cls) => ({ value: cls.id, label: cls.name }))}
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold uppercase tracking-wide text-[#64748B] dark:text-[#AAAAAA] mb-1">
                      Subject
                    </label>
                    {isTeacher ? (
                      <div className="h-10 px-3 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] flex items-center justify-between text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                        <span className="truncate">{teacherLockedSubjectName}</span>
                        <Lock className="w-3.5 h-3.5 text-[#64748B] shrink-0" strokeWidth={1.75} />
                      </div>
                    ) : (
                      <CustomSelect
                        title="Choose Subject"
                        value={scanSubjectObj?.id || ''}
                        onChange={(val) => {
                          setScanSubjectId(val);
                          setSubjectTouchedByUser(true);
                        }}
                        triggerClassName="w-full h-10 px-3 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] focus:outline-none focus:border-[#2563EB] flex items-center justify-between gap-2 text-left cursor-pointer"
                        options={scanSubjects.map((s) => ({ value: s.id, label: s.name }))}
                      />
                    )}
                  </div>
                </div>

                {/* FIX 2: Crisp Non-Blocking Amber Subject Mismatch Warning Pill */}
                {subjectMismatch && (
                  <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 flex items-center justify-between gap-2 animate-fade-in">
                    <div className="flex items-center gap-2 min-w-0">
                      <AlertTriangle
                        className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0"
                        strokeWidth={2}
                      />
                      <span className="text-xs font-semibold text-amber-800 dark:text-amber-300 truncate">
                        Warning: Detected {subjectMismatch.detected} (Selected:{' '}
                        {subjectMismatch.selected})
                      </span>
                    </div>

                    {!isTeacher && subjectMismatch.matchedSubject && (
                      <button
                        type="button"
                        onClick={() => setScanSubjectId(subjectMismatch.matchedSubject!.id)}
                        className="shrink-0 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-[11px] font-semibold active:scale-[0.96] transition-all"
                      >
                        Switch to {subjectMismatch.matchedSubject.name}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* FIX 1: Crisp Rose Invalid Study Content Alert Banner */}
              {isInvalidImage && (
                <div className="rounded-2xl border border-rose-500/35 bg-rose-500/10 p-3.5 space-y-2.5 animate-fade-in">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle
                      className="w-5 h-5 text-rose-500 shrink-0 mt-0.5"
                      strokeWidth={2}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-bold text-rose-600 dark:text-rose-400">
                        No study content detected in this image
                      </p>
                      {activeJob?.rejectReason && (
                        <p className="mt-0.5 text-xs text-rose-700/90 dark:text-rose-300/90 leading-relaxed">
                          {activeJob.rejectReason}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="pl-7">
                    <button
                      type="button"
                      onClick={() => replacePhotoInputRef.current?.click()}
                      className="px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold active:scale-[0.97] transition-all"
                    >
                      Choose Another Photo
                    </button>
                  </div>
                </div>
              )}

              {/* Editable Topic / Chapter Name Input */}
              <div>
                <label
                  htmlFor="scan-topic-input"
                  className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                >
                  Topic / Chapter Name
                </label>
                <input
                  id="scan-topic-input"
                  type="text"
                  value={topicName}
                  onChange={(e) => {
                    setTopicName(e.target.value);
                    setTopicTouchedByUser(true);
                  }}
                  placeholder={
                    activeJob?.status === 'generating'
                      ? 'Auto-detecting topic name...'
                      : 'Enter chapter or topic name'
                  }
                  className="w-full h-11 px-3.5 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] text-sm font-medium font-hindi text-[#0F172A] dark:text-[#F1F1F1] placeholder:font-sans placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB]"
                />
              </div>

              {/* Horizontal Source Strip (Photos + URLs + Researched Text + "+ Add" tile, max 5) */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]">
                    Uploaded Sources ({scanSources.length}/5)
                  </span>
                  {!hasStartedJob && scanSources.length > 0 && (
                    <span className="text-[11px] font-medium text-[#64748B] dark:text-[#AAAAAA]">
                      Add all sources, then tap Start
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3 overflow-x-auto pb-1 no-scrollbar">
                  {scanSources.map((src) => {
                    const isStage1Scanning =
                      hasStartedJob &&
                      activeJob?.status === 'generating' &&
                      !activeJob.stage1Done;
                    const isSourceDone =
                      hasStartedJob &&
                      (Boolean(activeJob?.stage1Done) || activeJob?.status === 'ready');

                    const renderStatusBadge = (onPhoto: boolean) => {
                      if (isSourceDone) {
                        return (
                          <span className="absolute top-1.5 left-1.5 z-10 w-5 h-5 rounded-full bg-emerald-500 text-white flex items-center justify-center shadow-sm">
                            <Check className="w-3 h-3" strokeWidth={2.75} />
                          </span>
                        );
                      }
                      if (isStage1Scanning) {
                        return (
                          <span className="absolute top-1.5 left-1.5 z-10 px-1.5 py-0.5 rounded-md bg-blue-600 text-white text-[9.5px] font-bold tracking-tight animate-pulse shadow-sm">
                            Scanning...
                          </span>
                        );
                      }
                      return (
                        <span
                          className={`absolute top-1.5 left-1.5 z-10 px-1.5 py-0.5 rounded-md text-[9.5px] font-semibold tracking-tight ${
                            onPhoto
                              ? 'bg-black/65 text-white'
                              : 'bg-white/90 dark:bg-zinc-900/90 text-[#475569] dark:text-[#CBD5E1] border border-[#E5E7EB] dark:border-[#27272A]'
                          }`}
                        >
                          Ready
                        </span>
                      );
                    };

                    if (src.kind === 'image') {
                      return (
                        <div
                          key={src.id}
                          className={`relative w-28 h-36 rounded-2xl overflow-hidden border bg-black/5 dark:bg-white/5 shrink-0 ${
                            isInvalidImage
                              ? 'border-rose-500/70'
                              : isSourceDone
                                ? 'border-emerald-500/50'
                                : 'border-[#E5E7EB] dark:border-[#27272A]'
                          }`}
                        >
                          <img
                            src={src.previewUrl}
                            alt="Uploaded notes page"
                            className="w-full h-full object-cover"
                          />

                          {renderStatusBadge(true)}

                          {/* Sleek top-to-bottom glowing cyan/blue scanning laser during Stage 1 */}
                          {isStage1Scanning && (
                            <div className="absolute inset-0 pointer-events-none overflow-hidden bg-blue-950/15">
                              <div
                                className="animate-scan-beam absolute left-0 right-0 h-[3px] bg-gradient-to-r from-transparent via-cyan-400 to-transparent"
                                style={{
                                  boxShadow:
                                    '0 0 14px 4px rgba(56, 189, 248, 0.85), 0 0 28px 8px rgba(37, 99, 235, 0.45)',
                                }}
                              />
                            </div>
                          )}

                          {!hasStartedJob && (
                            <button
                              type="button"
                              onClick={() => handleRemoveSource(src.id)}
                              aria-label="Remove image"
                              className="absolute top-1.5 right-1.5 z-10 w-6 h-6 rounded-full bg-black/65 text-white flex items-center justify-center hover:bg-black/85 active:scale-[0.94] transition-all"
                            >
                              <X className="w-3.5 h-3.5" strokeWidth={2} />
                            </button>
                          )}
                        </div>
                      );
                    }

                    if (src.kind === 'url') {
                      let hostLabel = src.url;
                      try {
                        hostLabel = new URL(src.url).hostname.replace(/^www\./, '');
                      } catch {
                        // fallback to raw URL
                      }
                      return (
                        <div
                          key={src.id}
                          role="button"
                          tabIndex={0}
                          onClick={() => setPreviewSource(src)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setPreviewSource(src);
                            }
                          }}
                          className="relative w-28 h-36 rounded-2xl p-2.5 pt-8 border border-violet-500/30 bg-violet-500/8 dark:bg-violet-500/12 flex flex-col justify-between shrink-0 cursor-pointer hover:border-violet-500/60 transition-colors"
                        >
                          {renderStatusBadge(false)}

                          <div className="w-7 h-7 rounded-xl bg-violet-500/15 flex items-center justify-center text-violet-600 dark:text-violet-400">
                            <Link2 className="w-3.5 h-3.5" strokeWidth={2} />
                          </div>

                          <div className="min-w-0 space-y-0.5">
                            <p className="text-[11px] font-bold text-[#0F172A] dark:text-[#F1F1F1] truncate">
                              {src.videoId ? 'YouTube Lecture' : 'Source URL'}
                            </p>
                            <p className="text-[10.5px] leading-snug text-[#64748B] dark:text-[#AAAAAA] line-clamp-2 break-words font-hindi">
                              {src.videoTitle || hostLabel}
                            </p>
                          </div>

                          {!hasStartedJob && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRemoveSource(src.id);
                              }}
                              aria-label="Remove URL source"
                              className="absolute top-1.5 right-1.5 z-10 w-6 h-6 rounded-full bg-black/65 text-white flex items-center justify-center hover:bg-black/85 active:scale-[0.94] transition-all"
                            >
                              <X className="w-3.5 h-3.5" strokeWidth={2} />
                            </button>
                          )}
                        </div>
                      );
                    }

                    return (
                      <div
                        key={src.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => setPreviewSource(src)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setPreviewSource(src);
                          }
                        }}
                        className="relative w-28 h-36 rounded-2xl p-2.5 pt-8 border border-amber-500/30 bg-amber-500/8 dark:bg-amber-500/12 flex flex-col justify-between shrink-0 cursor-pointer hover:border-amber-500/60 transition-colors"
                      >
                        {renderStatusBadge(false)}

                        <div className="w-7 h-7 rounded-xl bg-amber-500/15 flex items-center justify-center text-amber-600 dark:text-amber-400">
                          <FileText className="w-3.5 h-3.5" strokeWidth={2} />
                        </div>

                        <div className="min-w-0 space-y-0.5">
                          <p className="text-[11px] font-bold text-[#0F172A] dark:text-[#F1F1F1] truncate">
                            {src.researchedContent ? 'Researched' : 'Text Source'}
                          </p>
                          <p className="text-[10.5px] leading-snug text-[#64748B] dark:text-[#AAAAAA] font-hindi line-clamp-2">
                            {src.researchedSummary || src.text}
                          </p>
                        </div>

                        {!hasStartedJob && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRemoveSource(src.id);
                            }}
                            aria-label="Remove text source"
                            className="absolute top-1.5 right-1.5 z-10 w-6 h-6 rounded-full bg-black/65 text-white flex items-center justify-center hover:bg-black/85 active:scale-[0.94] transition-all"
                          >
                            <X className="w-3.5 h-3.5" strokeWidth={2} />
                          </button>
                        )}
                      </div>
                    );
                  })}

                  {!hasStartedJob && scanSources.length < 5 && (
                    <button
                      type="button"
                      onClick={() => {
                        setChooserMode('append');
                        setCaptureModalOpen(true);
                      }}
                      aria-label="Add more sources"
                      className="w-24 h-36 rounded-2xl border-2 border-dashed border-gray-300 dark:border-zinc-700 bg-[#F8F9FA]/60 dark:bg-[#181818]/60 hover:border-blue-500/60 flex flex-col items-center justify-center gap-1.5 text-[#64748B] dark:text-[#AAAAAA] shrink-0 active:scale-[0.97] transition-all"
                    >
                      <Plus className="w-5 h-5" strokeWidth={1.75} />
                      <span className="text-[11px] font-semibold">Add</span>
                    </button>
                  )}
                </div>
              </div>

              {/* 3-Stage Transparent Live Pipeline Box + Live Active Key Indicator & Progress Bar */}
              {!hasStartedJob ? (
                <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-4 py-3.5 flex items-center gap-3">
                  <Sparkles className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6] shrink-0" strokeWidth={2} />
                  <p className="text-xs font-medium text-[#475569] dark:text-[#AAAAAA] leading-relaxed">
                    {scanSources.length === 0
                      ? 'Add at least 1 source (Photo, URL, or Text), then tap Start.'
                      : `${scanSources.length} ${scanSources.length === 1 ? 'source' : 'sources'} ready. Add up to 5 sources or tap Start below to generate Notes & Homework.`}
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  {(() => {
                    const isFailed = activeJob?.status === 'error';
                    const isComplete = activeJob?.status === 'ready';
                    const s1Done = Boolean(activeJob?.stage1Done || isComplete);
                    const s2Done = Boolean(activeJob?.stage2Done || isComplete);
                    const hwDone = Boolean(activeJob?.hwDone || isComplete);
                    const notesDone = Boolean(activeJob?.notesDone || isComplete);
                    const diagramsDone = Boolean(activeJob?.diagramsDone || isComplete);
                    const s3Done = hwDone && notesDone && diagramsDone;

                    const s1Failed = isFailed && !s1Done;
                    const s3Active = s2Done && !s3Done && !isFailed && !isInvalidImage;
                    const diagramsActive = s3Active && notesDone && hwDone && !diagramsDone;

                    // Compact per-source sub-lines for Stage 1
                    const fallbackSourceLines = scanSources.map((src, i) => {
                      if (src.kind === 'image') return `Image ${i + 1}`;
                      if (src.kind === 'url') return 'URL';
                      return src.researchedContent ? 'Text Research' : 'Text';
                    });
                    const sourceLines =
                      activeJob?.sourceSummaries && activeJob.sourceSummaries.length > 0
                        ? activeJob.sourceSummaries
                        : fallbackSourceLines.map((label) =>
                            s1Done
                              ? label === 'Text Research'
                                ? 'Text Research Ready'
                                : `${label} Complete`
                              : `${label}...`
                          );

                    const retryLabel =
                      activeJob?.failedWorker === 'notes'
                        ? 'Retry Notes Only'
                        : activeJob?.failedWorker === 'homework'
                          ? 'Retry Homework Only'
                          : activeJob?.failedWorker === 'stage1'
                            ? 'Retry Source Analysis'
                            : activeJob?.failedWorker === 'publish'
                              ? 'Retry Publish'
                              : 'Retry Failed Step';

                    const handleRetryFailedStep = () => {
                      if (!navigator.onLine) {
                        showOfflineToast();
                        return;
                      }
                      if (editingEntryId) {
                        retryUploadEntry(editingEntryId);
                      } else if (activeJobId) {
                        retryDraftJob(activeJobId);
                      }
                    };

                    return (
                      <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] p-3.5 space-y-3.5">
                        {/* STAGE 1: Analyzing Sources */}
                        <div className="space-y-1">
                          <div className="flex items-center gap-2.5">
                            {s1Done ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" strokeWidth={2.2} />
                            ) : s1Failed || isInvalidImage ? (
                              <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" strokeWidth={2} />
                            ) : (
                              <Loader2
                                className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6] animate-spin shrink-0"
                                strokeWidth={2.2}
                              />
                            )}
                            <span
                              className={`text-xs font-bold ${
                                s1Done
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : s1Failed || isInvalidImage
                                    ? 'text-rose-500'
                                    : 'text-[#0F172A] dark:text-[#F1F1F1]'
                              }`}
                            >
                              {s1Done
                                ? '✓ Sources Analyzed'
                                : s1Failed
                                  ? 'Source Analysis Failed'
                                  : 'Analyzing Sources...'}
                            </span>
                          </div>
                          {sourceLines.length > 0 && (
                            <div className="pl-6 flex flex-wrap gap-x-3 gap-y-0.5">
                              {sourceLines.map((line, idx) => (
                                <span
                                  key={idx}
                                  className={`text-[11px] leading-snug ${
                                    s1Done
                                      ? 'text-emerald-700/90 dark:text-emerald-400/90'
                                      : 'text-[#64748B] dark:text-[#AAAAAA]'
                                  }`}
                                >
                                  {s1Done ? `✓ ${line.replace(/^✓\s*/, '')}` : line}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* STAGE 2: Researching Data */}
                        <div className="space-y-1">
                          <div className="flex items-center gap-2.5">
                            {s2Done ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" strokeWidth={2.2} />
                            ) : !s1Done ? (
                              <Circle className="w-4 h-4 text-[#CBD5E1] dark:text-zinc-600 shrink-0" strokeWidth={2} />
                            ) : (
                              <Loader2
                                className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6] animate-spin shrink-0"
                                strokeWidth={2.2}
                              />
                            )}
                            <span
                              className={`text-xs font-bold ${
                                s2Done
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : !s1Done
                                    ? 'text-[#94A3B8] dark:text-zinc-500'
                                    : 'text-[#0F172A] dark:text-[#F1F1F1]'
                              }`}
                            >
                              {s2Done ? '✓ Research Data Ready' : 'Researching Data...'}
                            </span>
                          </div>
                          {(s1Done || activeJob?.topicName) && (
                            <div className="pl-6 space-y-0.5 text-[11px] text-[#64748B] dark:text-[#AAAAAA]">
                              <p className="font-hindi truncate">
                                Researching: {activeJob?.topicName || topicName || scanSubjectObj?.name}
                              </p>
                              <p>
                                {s2Done
                                  ? '✓ Formulas, syllabus points & 2.5D diagram plan structured'
                                  : 'Structuring formulas, points & 2.5D diagram plan...'}
                              </p>
                            </div>
                          )}
                        </div>

                        {/* STAGE 3: Generating Homework & Notes */}
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-2.5">
                            {s3Done ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" strokeWidth={2.2} />
                            ) : !s2Done ? (
                              <Circle className="w-4 h-4 text-[#CBD5E1] dark:text-zinc-600 shrink-0" strokeWidth={2} />
                            ) : isFailed || isInvalidImage ? (
                              <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" strokeWidth={2} />
                            ) : (
                              <Loader2
                                className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6] animate-spin shrink-0"
                                strokeWidth={2.2}
                              />
                            )}
                            <span
                              className={`text-xs font-bold ${
                                s3Done
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : !s2Done
                                    ? 'text-[#94A3B8] dark:text-zinc-500'
                                    : isFailed || isInvalidImage
                                      ? 'text-rose-500'
                                      : 'text-[#0F172A] dark:text-[#F1F1F1]'
                              }`}
                            >
                              {s3Done
                                ? '✓ All Content Ready'
                                : isFailed
                                  ? 'Generation Paused — Ready to Resume'
                                  : 'Generating Homework & Notes...'}
                            </span>
                          </div>

                          <div className="pl-6 space-y-1 text-[11px]">
                            <div className="flex items-center gap-1.5">
                              {hwDone ? (
                                <span className="font-medium text-emerald-700 dark:text-emerald-400">
                                  ✓ Homework Generated
                                </span>
                              ) : isFailed && s2Done ? (
                                <span className="font-medium text-rose-500">
                                  Homework Pending
                                </span>
                              ) : s3Active ? (
                                <span className="inline-flex items-center gap-1.5 text-[#475569] dark:text-[#CBD5E1]">
                                  <Loader2 className="w-3 h-3 animate-spin text-[#2563EB]" strokeWidth={2} />
                                  Homework Generating...
                                </span>
                              ) : (
                                <span className="text-[#94A3B8] dark:text-zinc-500">
                                  Homework Queued
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5">
                              {notesDone ? (
                                <span className="font-medium text-emerald-700 dark:text-emerald-400">
                                  ✓ Notes Generated
                                </span>
                              ) : isFailed && s2Done ? (
                                <span className="font-medium text-rose-500">
                                  Notes Pending
                                </span>
                              ) : s3Active ? (
                                <span className="inline-flex items-center gap-1.5 text-[#475569] dark:text-[#CBD5E1]">
                                  <Loader2 className="w-3 h-3 animate-spin text-[#2563EB]" strokeWidth={2} />
                                  Notes Generating...
                                </span>
                              ) : (
                                <span className="text-[#94A3B8] dark:text-zinc-500">
                                  Notes Queued
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-1.5">
                              {diagramsDone ? (
                                <span className="font-medium text-emerald-700 dark:text-emerald-400">
                                  ✓ Ready
                                </span>
                              ) : isFailed && s2Done ? (
                                <span className="font-medium text-rose-500">
                                  Interactive Diagrams Pending
                                </span>
                              ) : diagramsActive ? (
                                <span className="inline-flex items-center gap-1.5 text-[#475569] dark:text-[#CBD5E1]">
                                  <Loader2 className="w-3 h-3 animate-spin text-[#2563EB]" strokeWidth={2} />
                                  Interactive Diagrams Crafting...
                                </span>
                              ) : (
                                <span className="text-[#94A3B8] dark:text-zinc-500">
                                  Interactive Diagrams Queued
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Resumable Retry Failed Step Button (Works for BOTH unsaved draft AND saved entry!) */}
                        {isFailed && activeJob?.error && (
                          <div className="pt-1 border-t border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-between gap-2.5 flex-wrap">
                            <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                              {activeJob.error}
                            </p>
                            <button
                              type="button"
                              onClick={handleRetryFailedStep}
                              className="shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold active:scale-[0.96] transition-all"
                            >
                              <RefreshCw className="w-3.5 h-3.5" strokeWidth={2} />
                              <span>{retryLabel}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Full-Width Sleek 6px Live Progress Bar + Live Active Key Indicator */}
                  {activeJob && !isInvalidImage && (() => {
                    const pct = Math.max(0, Math.min(100, Math.round(activeJob.progress ?? 0)));
                    const isComplete = pct >= 100 && activeJob.status === 'ready';
                    const isFailed = activeJob.status === 'error';
                    const keyStatusText = activeJob.rateLimitNotice
                      ? activeJob.rateLimitNotice
                      : isComplete
                        ? `${activeJob.activeKeyLabel || 'Key 1 Active'} • Ready to save`
                        : activeJob.activeKeyLabel || 'Key 1 Active';
                    return (
                      <div className="space-y-1.5 px-0.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span
                            className={`font-medium truncate ${
                              activeJob.rateLimitNotice
                                ? 'text-amber-600 dark:text-amber-400'
                                : isFailed
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : isComplete
                                    ? 'text-emerald-600 dark:text-emerald-400'
                                    : 'text-[#64748B] dark:text-[#AAAAAA]'
                            }`}
                          >
                            {keyStatusText}
                          </span>
                          <span className="shrink-0 font-semibold text-[#0F172A] dark:text-[#F1F1F1] tabular-nums">
                            {pct}%
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-[#E5E7EB] dark:bg-[#27272A] overflow-hidden">
                          <div
                            className={`h-full rounded-full bg-gradient-to-r transition-all duration-500 ease-out ${
                              isFailed
                                ? 'from-rose-500 to-rose-600'
                                : isComplete
                                  ? 'from-emerald-500 to-emerald-400'
                                  : 'from-blue-500 to-blue-600'
                            }`}
                            style={{ width: `${Math.max(4, pct)}%` }}
                          />
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}

              {/* Teacher's Manual Regular Homework Section (available immediately while staging or generating) */}
              <div className="space-y-3">
                <label className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]">
                  Regular Class Homework
                </label>

                <div className="space-y-2.5">
                  {manualHwList.map((text, idx) => (
                    <AutoExpandTextarea
                      key={idx}
                      index={idx}
                      value={text}
                      onChange={(val) =>
                        setManualHwList((prev) => prev.map((item, i) => (i === idx ? val : item)))
                      }
                      placeholder={`Write homework question ${idx + 1}...`}
                      canRemove={manualHwList.length > 1}
                      onRemove={() =>
                        setManualHwList((prev) => prev.filter((_, i) => i !== idx))
                      }
                    />
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => setManualHwList((prev) => [...prev, ''])}
                  className="text-xs font-semibold px-3.5 py-2 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] text-[#0F172A] dark:text-[#F1F1F1] inline-flex items-center gap-1.5 active:scale-[0.97] transition-all"
                >
                  <Plus className="w-3.5 h-3.5" strokeWidth={2} />
                  <span>Add New</span>
                </button>
              </div>

              {scanFormError && (
                <p className="text-xs font-medium text-rose-500">{scanFormError}</p>
              )}
            </div>
          </div>

          {/* Bottom Fixed Primary Action Button: "Start" (during staging) -> "Save" (once started) */}
          <div className="sticky bottom-0 z-10 px-4 md:px-6 py-3.5 bg-[#FFFFFF]/95 dark:bg-[#0F0F0F]/95 backdrop-blur-md border-t border-[#E5E7EB] dark:border-[#27272A]">
            <div className="max-w-2xl mx-auto">
              {!hasStartedJob ? (
                <button
                  type="button"
                  disabled={scanSources.length === 0}
                  onClick={handleStartGeneration}
                  className="w-full h-12 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <Play className="w-4 h-4 fill-current" strokeWidth={2} />
                  <span>Start</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={savingDraft || isInvalidImage}
                  onClick={() => void handleSaveDraft()}
                  className="w-full h-12 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition-all disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {savingDraft ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <span>Save</span>
                  )}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Non-blocking Offline Action Toast */}
      {offlineToast && (
        <div
          role="status"
          className="fixed bottom-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-900 text-xs font-medium shadow-md animate-fade-in whitespace-nowrap"
        >
          {offlineToast}
        </div>
      )}
    </div>
  );
};
