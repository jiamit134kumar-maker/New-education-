import type { NoteBlock, NotePayload } from '../types';
import { prefetchIconifyIcon, resolveIconifyIconForNode } from './iconifyCache';
import { offlineDb } from './offlineDb';
import { sanitizeBlockList, sanitizeDiagramSvg } from './noteParser';
import {
  buildDocumentaryIntroText,
  buildDocumentaryStepSpokenText,
  getCachedOrFetchDiagramAudioUrl,
  stripStepPrefix,
} from './studioVoiceEngine';
import { getVoiceGender, resolveVoiceForSubject } from './subjectVoices';
import {
  estimateSpeechDurationMs,
  initVoiceEngine,
  selectPreferredTeacherVoice,
  splitIntoSmoothSentences,
} from './voiceNarrator';

export interface PrewarmedStepData {
  spokenSentences: string[];
  estimatedDurationMs: number;
}

export interface PrewarmedDiagramData {
  key: string;
  kind: 'svg' | '3d' | 'blueprint';
  title: string;
  sanitizedSvg?: string;
  steps: PrewarmedStepData[];
  introStep: PrewarmedStepData;
}

export interface NotePrewarmCacheRecord {
  noteId: string;
  voiceId: string;
  diagrams: Record<string, PrewarmedDiagramData>;
  prewarmedAt: number;
}

const memoryPrewarmMap = new Map<string, NotePrewarmCacheRecord>();
const activeNoteIds = new Set<string>();

export function buildDiagramPrewarmKey(
  kind: 'svg' | '3d' | 'blueprint',
  title: string,
  firstStep = '',
  index = 0
): string {
  const cleanTitle = title.trim().slice(0, 64);
  const cleanStep = firstStep.trim().slice(0, 48);
  return `${kind}:${index}:${cleanTitle}:${cleanStep}`;
}

function prewarmBlocksForNote(
  noteId: string,
  rawBlocks: unknown[],
  fallbackTopic = '',
  subjectName = ''
): {
  record: NotePrewarmCacheRecord;
  audioUrlsToFetch: string[];
  iconifyKeysToFetch: string[];
} {
  const voiceId = resolveVoiceForSubject(subjectName);
  const normalized: NoteBlock[] = sanitizeBlockList(rawBlocks);
  const diagrams: Record<string, PrewarmedDiagramData> = {};
  const audioUrlsToFetch: string[] = [];
  const iconifyKeysToFetch = new Set<string>();

  let diagramCounter = 0;
  for (const block of normalized) {
    if (
      block.type !== 'diagram_svg' &&
      block.type !== 'diagram_3d' &&
      block.type !== 'diagram_blueprint'
    ) {
      continue;
    }

    const idx = diagramCounter++;
    const title = (block.title || fallbackTopic || 'Interactive Diagram').trim();
    const rawSteps =
      Array.isArray(block.steps) && block.steps.length > 0
        ? block.steps.map((s) => stripStepPrefix(s)).filter(Boolean)
        : [
            block.type === 'diagram_3d'
              ? `${title} को उंगली से घुमाकर सभी छह दिशाओं से ध्यान से देखें।`
              : `${title} के सभी मुख्य हिस्सों को ध्यान से समझें।`,
          ];
    const totalSteps = Math.max(1, rawSteps.length);

    // Pre-warm Step 0 Intro + Steps 1..N fallback sentences
    const introSentences = splitIntoSmoothSentences(buildDocumentaryIntroText(title));
    const introStep: PrewarmedStepData = {
      spokenSentences: introSentences,
      estimatedDurationMs: estimateSpeechDurationMs(introSentences, 0.98),
    };

    const prewarmedSteps: PrewarmedStepData[] = rawSteps.map((stepText, stepIdx) => {
      const formatted = buildDocumentaryStepSpokenText(stepText, stepIdx === totalSteps - 1);
      const spokenSentences = splitIntoSmoothSentences(formatted);
      const estimatedDurationMs = estimateSpeechDurationMs(spokenSentences, 0.98);
      return {
        spokenSentences,
        estimatedDurationMs,
      };
    });

    // Collect Cloudinary Studio Audio URLs for instant 0ms IndexedDB pre-fetch
    if (block.audio?.stepAudioUrls?.length) {
      for (const u of block.audio.stepAudioUrls) {
        if (u && typeof u === 'string' && u.startsWith('http')) {
          audioUrlsToFetch.push(u);
        }
      }
    }

    // Collect Free Iconify HD vector keys for Science/SST/Bio blueprint nodes
    if (block.type === 'diagram_blueprint' && block.blueprint?.nodes?.length) {
      for (const node of block.blueprint.nodes) {
        const iconKey = resolveIconifyIconForNode(
          node.iconifyIcon,
          node.label || '',
          node.sublabel || ''
        );
        if (iconKey) iconifyKeysToFetch.add(iconKey);
      }
    }

    const kind: 'svg' | '3d' | 'blueprint' =
      block.type === 'diagram_svg'
        ? 'svg'
        : block.type === 'diagram_blueprint'
          ? 'blueprint'
          : '3d';
    const key = buildDiagramPrewarmKey(kind, title, rawSteps[0] || '', idx);
    const sanitizedSvg =
      block.type === 'diagram_svg' ? sanitizeDiagramSvg(block.svg, totalSteps) : undefined;

    const entry: PrewarmedDiagramData = {
      key,
      kind,
      title,
      sanitizedSvg,
      steps: prewarmedSteps,
      introStep,
    };

    diagrams[key] = entry;
    const titleKey = `${kind}:title:${title.slice(0, 64)}`;
    if (!diagrams[titleKey]) {
      diagrams[titleKey] = entry;
    }
  }

  return {
    record: {
      noteId,
      voiceId,
      diagrams,
      prewarmedAt: Date.now(),
    },
    audioUrlsToFetch,
    iconifyKeysToFetch: Array.from(iconifyKeysToFetch),
  };
}

/**
 * Synchronous 0ms memory lookup used when opening a diagram player.
 */
export function getPrewarmedDiagramSync(
  noteId: string | undefined,
  kind: 'svg' | '3d' | 'blueprint',
  title: string,
  firstStep = '',
  index = 0
): PrewarmedDiagramData | null {
  if (!noteId) return null;
  const rec = memoryPrewarmMap.get(noteId);
  if (!rec) return null;

  const exactKey = buildDiagramPrewarmKey(kind, title, firstStep, index);
  if (rec.diagrams[exactKey]) return rec.diagrams[exactKey];

  const titleKey = `${kind}:title:${title.trim().slice(0, 64)}`;
  return rec.diagrams[titleKey] || null;
}

/**
 * SILENT BACKGROUND PRE-WARM (The exact millisecond a Note opens):
 * 1. Pre-fetches & saves all Cloudinary Studio Audio files into IndexedDB `diagram_audio_cache`
 *    so tapping Play starts in 0ms even offline!
 * 2. Pre-fetches & saves all Free Iconify HD vectors into IndexedDB `iconify_svg_cache`.
 * 3. Pre-computes documentary spoken fallback sentences & warms browser TTS voices.
 */
export async function prewarmNoteInBackground(
  note: NotePayload | null | undefined,
  subjectName = ''
): Promise<void> {
  if (!note || !note.id) return;
  const noteId = note.id;
  activeNoteIds.add(noteId);

  try {
    initVoiceEngine();
    const voiceId = resolveVoiceForSubject(subjectName);
    const gender = getVoiceGender(voiceId);
    selectPreferredTeacherVoice(gender === 'male' ? 'male_aarav' : 'female_priya');

    const { record, audioUrlsToFetch, iconifyKeysToFetch } = prewarmBlocksForNote(
      noteId,
      note.blocks || [],
      note.topic_name || '',
      subjectName
    );

    if (activeNoteIds.has(noteId)) {
      memoryPrewarmMap.set(noteId, record);
      if (Object.keys(record.diagrams).length > 0) {
        void offlineDb.saveTempPrewarm(record);
      }
    }

    // Fire silent parallel background pre-fetches for Studio Audio & Iconify HD Icons
    const runMediaPrewarm = async () => {
      if (!activeNoteIds.has(noteId)) return;

      // Pre-fetch Studio Audio files in gentle batches of 2 so page scroll stays 60fps
      for (let i = 0; i < audioUrlsToFetch.length; i += 2) {
        if (!activeNoteIds.has(noteId)) break;
        const batch = audioUrlsToFetch.slice(i, i + 2);
        await Promise.allSettled(
          batch.map((url) => getCachedOrFetchDiagramAudioUrl(url, noteId))
        );
      }

      // Pre-fetch Iconify HD SVGs
      for (let i = 0; i < iconifyKeysToFetch.length; i += 3) {
        if (!activeNoteIds.has(noteId)) break;
        const batch = iconifyKeysToFetch.slice(i, i + 3);
        await Promise.allSettled(batch.map((iconKey) => prefetchIconifyIcon(iconKey)));
      }
    };

    const win =
      typeof window !== 'undefined'
        ? (window as Window & {
            requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
          })
        : null;

    if (win && typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(
        () => {
          void runMediaPrewarm();
        },
        { timeout: 300 }
      );
    } else {
      window.setTimeout(() => {
        void runMediaPrewarm();
      }, 24);
    }
  } catch {
    // Non-fatal background prewarm
  }
}

/**
 * Smart Auto-Cleanup on Note Exit:
 * - If the note IS saved in `downloaded_notes`, preserve its pre-warmed IndexedDB record.
 * - If NOT downloaded, delete temporary pre-warm text metadata (audio blobs stay in `diagram_audio_cache`
 *   for fast re-open and are swept globally after 30 days by `garbageCollector.ts`).
 */
export async function cleanupNotePrewarmOnExit(noteId: string | undefined): Promise<void> {
  if (!noteId) return;
  activeNoteIds.delete(noteId);
  memoryPrewarmMap.delete(noteId);

  try {
    const isDownloaded = await offlineDb.isNoteDownloaded(noteId);
    if (!isDownloaded) {
      await offlineDb.deleteTempPrewarm(noteId);
    }
  } catch {
    // Non-fatal cleanup
  }
}

/**
 * Startup Orphan Sweep for temporary pre-warm entries.
 */
export async function sweepStaleTempPrewarmCache(): Promise<void> {
  try {
    const [tempIds, downloadedNotes] = await Promise.all([
      offlineDb.getAllTempPrewarmIds(),
      offlineDb.getDownloadedNotes(),
    ]);
    if (tempIds.length === 0) return;

    const downloadedSet = new Set(downloadedNotes.map((n) => n.id));
    for (const id of tempIds) {
      if (!downloadedSet.has(id) && !activeNoteIds.has(id)) {
        await offlineDb.deleteTempPrewarm(id);
      }
    }
  } catch {
    // Non-fatal startup sweep
  }
}
