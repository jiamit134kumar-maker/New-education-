import type {
  DiagramStudioAudio,
  NoteBlock,
  NotePayload,
  StudioVoiceId,
} from '../types';
import { uploadAudioToCloudinary } from './cloudinary';
import { getAdminAuthHeaders, getStatelessAiKeysPayload } from './aiRouter';
import { offlineDb } from './offlineDb';
import {
  getStudioVoiceMeta,
  getVoiceGender,
  resolveVoiceForSubject,
} from './subjectVoices';
import {
  cancelAllTeacherSpeech,
  normalizeSnippetForHindiSpeech,
  testGenderFallbackVoice,
} from './voiceNarrator';

/**
 * Admin-Once Gemini HD Studio Audio Engine
 * - During Admin Upload or Notes Analyzer Re-Generate, generates crisp Hindi documentary
 *   audio ONCE per diagram step via `/api/gemini/tts` using the Subject's mapped Studio Voice.
 * - Compresses audio client-side to lightweight Mono (~120–180 KB total across all steps)
 *   and uploads ONCE to Cloudinary so 500+ students make ZERO Gemini TTS API calls.
 * - Caches blobs in IndexedDB `diagram_audio_cache` for instant 0ms offline playback
 *   with automatic 30-day expiry cleanup.
 */

const memoryBlobUrlCache = new Map<string, string>();
const inflightFetchMap = new Map<string, Promise<string | null>>();
let activeTestAudioEl: HTMLAudioElement | null = null;

/**
 * Strips any legacy "चरण 1:", "चरण 2:", "Step 1:", "Step 2:" prefix from diagram captions & voice text.
 */
export function stripStepPrefix(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/^\s*(?:चरण|step|stage|भाग)\s*\d+\s*(?:of\s*\d+)?\s*[:：.\-–—]?\s*/i, '')
    .trim();
}

/**
 * Builds the warm documentary Step 0 Intro greeting for a diagram topic.
 */
export function buildDocumentaryIntroText(topicTitle: string): string {
  const cleanTopic = normalizeSnippetForHindiSpeech(stripStepPrefix(topicTitle))
    .replace(/[।.?!]+$/g, '')
    .trim();
  if (cleanTopic) {
    return `हे दोस्तों! आज हम आसान तरीके से समझेंगे ${cleanTopic}।`;
  }
  return 'हे दोस्तों! चलिए आज का यह कॉन्सेप्ट बिल्कुल आसान तरीके से समझते हैं।';
}

/**
 * Prepares clean spoken Hindi documentary script for a single content step (Steps 1..N).
 */
export function buildDocumentaryStepSpokenText(
  rawStepText: string,
  isFinalStep: boolean
): string {
  const cleaned = normalizeSnippetForHindiSpeech(stripStepPrefix(rawStepText));
  if (!cleaned) return '';
  if (isFinalStep && !cleaned.includes('होमवर्क') && !cleaned.includes('अभ्यास')) {
    return `${cleaned} तो देखा दोस्तों, यह कितना आसान था!`;
  }
  return cleaned;
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function encodeMonoWav16Bit(samples: Float32Array, sampleRate: number): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/**
 * Compresses studio WAV audio client-side into lightweight 12kHz Mono WAV (~24 KB/sec,
 * or ~120-200 KB total across all steps) with zero external WASM dependencies and 100%
 * cross-browser compatibility (iOS Safari + Android Chrome + Desktop).
 */
async function compressStudioAudioBlob(rawBytes: Uint8Array, rawMime: string): Promise<Blob> {
  const originalBlob = new Blob([rawBytes.slice().buffer], { type: rawMime || 'audio/wav' });
  if (typeof window === 'undefined') return originalBlob;

  // If already tiny compressed audio (< 48 KB), keep as-is
  if (
    originalBlob.size <= 48 * 1024 &&
    (rawMime.includes('webm') || rawMime.includes('ogg') || rawMime.includes('mpeg'))
  ) {
    return originalBlob;
  }

  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    const OfflineCtx =
      window.OfflineAudioContext ||
      (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
        .webkitOfflineAudioContext;

    if (!AudioCtx || !OfflineCtx) return originalBlob;

    const ctx = new AudioCtx();
    let decoded: AudioBuffer;
    try {
      const copyBuf = rawBytes.slice().buffer;
      decoded = await ctx.decodeAudioData(copyBuf);
    } finally {
      void ctx.close().catch(() => {});
    }

    // Target 12kHz Mono — crystal clear voice band (6kHz Nyquist) at 50% size of 24kHz!
    const targetRate = 12000;
    const targetLength = Math.max(1, Math.ceil(decoded.duration * targetRate));
    const offline = new OfflineCtx(1, targetLength, targetRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0);

    const rendered = await offline.startRendering();
    const channelData = rendered.getChannelData(0);

    // Trim trailing silence to save extra KB
    let endIdx = channelData.length;
    while (endIdx > targetRate * 0.25 && Math.abs(channelData[endIdx - 1]) < 0.004) {
      endIdx -= 1;
    }
    const trimmed = channelData.subarray(0, Math.min(channelData.length, endIdx + Math.floor(targetRate * 0.12)));

    const compactWav = encodeMonoWav16Bit(trimmed, targetRate);
    return compactWav.size < originalBlob.size ? compactWav : originalBlob;
  } catch {
    return originalBlob;
  }
}

/**
 * Calls server `/api/gemini/tts` for one step and returns a compressed ready-to-upload audio Blob.
 */
async function synthesizeStepViaServer(
  text: string,
  voiceId: StudioVoiceId
): Promise<Blob | null> {
  if (!text.trim()) return null;
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 30_000);
    let resp: Response;
    const headers = await getAdminAuthHeaders();
    const aiKeys = getStatelessAiKeysPayload();
    try {
      resp = await fetch('/api/gemini/tts', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          text: text.trim().slice(0, 880),
          voiceName: voiceId,
          ...(aiKeys.length > 0 ? { aiKeys } : {}),
        }),
        signal: controller.signal,
      });
    } finally {
      window.clearTimeout(timer);
    }

    if (!resp.ok) return null;
    const data = (await resp.json().catch(() => null)) as {
      ok?: boolean;
      audioBase64?: string;
      mimeType?: string;
    } | null;

    if (!data?.ok || !data.audioBase64) return null;
    const bytes = base64ToUint8Array(data.audioBase64);
    return await compressStudioAudioBlob(bytes, data.mimeType || 'audio/wav');
  } catch {
    return null;
  }
}

/**
 * ADMIN-ONCE STUDIO AUDIO GENERATOR:
 * Walks all diagram blocks in a newly generated Note, generates Gemini HD Studio audio
 * for Step 0 (Intro) + Steps 1..N using the Subject's mapped Studio Voice, uploads ONCE
 * to Cloudinary, pre-caches in local IndexedDB, and attaches `audio: DiagramStudioAudio`
 * directly inside each diagram block.
 *
 * Strictly fail-safe: if Gemini TTS quota or network is unavailable, returns the original
 * note untouched so Upload/Re-Generate NEVER fails and students fall back seamlessly to
 * offline gender-matched Web Speech API!
 */
export async function generateDiagramStudioAudioForNote(
  note: NotePayload,
  subjectName: string,
  onProgress?: (label: string, ratio0to1: number) => void
): Promise<NotePayload> {
  if (!note?.blocks?.length) return note;

  const voiceId = resolveVoiceForSubject(subjectName);
  const gender = getVoiceGender(voiceId);

  type DiagramRef = {
    blockIdx: number;
    block: Extract<NoteBlock, { type: 'diagram_blueprint' | 'diagram_svg' | 'diagram_3d' }>;
  };

  const targets: DiagramRef[] = [];
  note.blocks.forEach((blk, bIdx) => {
    if (
      (blk.type === 'diagram_blueprint' ||
        blk.type === 'diagram_svg' ||
        blk.type === 'diagram_3d') &&
      Array.isArray(blk.steps) &&
      blk.steps.length > 0
    ) {
      targets.push({ blockIdx: bIdx, block: blk });
    }
  });

  if (targets.length === 0) return note;

  const clonedBlocks: NoteBlock[] = note.blocks.map((b) => ({ ...b }));
  const totalStepsAcrossAll = targets.reduce((acc, t) => acc + t.block.steps.length + 1, 0);
  let completedUnits = 0;

  for (const target of targets) {
    const title = target.block.title || note.topic_name || 'Topic';
    const contentSteps = target.block.steps.map((s) => stripStepPrefix(s)).filter(Boolean);
    if (contentSteps.length === 0) continue;

    // Build script array: [Step 0 Intro, Step 1, Step 2, ..., Step N]
    const scripts: string[] = [
      buildDocumentaryIntroText(title),
      ...contentSteps.map((txt, idx) =>
        buildDocumentaryStepSpokenText(txt, idx === contentSteps.length - 1)
      ),
    ];

    const stepAudioUrls: string[] = [];
    const publicIds: string[] = [];
    let generatedAny = false;
    let consecutiveFailures = 0;

    for (let i = 0; i < scripts.length; i++) {
      onProgress?.(
        `Recording ${voiceId} Studio Voice (${Math.min(completedUnits + 1, totalStepsAcrossAll)}/${totalStepsAcrossAll})...`,
        completedUnits / Math.max(1, totalStepsAcrossAll)
      );

      if (consecutiveFailures >= 2) {
        stepAudioUrls.push('');
        completedUnits += 1;
        continue;
      }

      const audioBlob = await synthesizeStepViaServer(scripts[i], voiceId);
      if (!audioBlob) {
        consecutiveFailures += 1;
        stepAudioUrls.push('');
        completedUnits += 1;
        continue;
      }

      consecutiveFailures = 0;
      try {
        const uploaded = await uploadAudioToCloudinary(audioBlob);
        stepAudioUrls.push(uploaded.secure_url);
        if (uploaded.public_id) publicIds.push(uploaded.public_id);
        generatedAny = true;

        void offlineDb.saveCachedDiagramAudio({
          url: uploaded.secure_url,
          blob: audioBlob,
          noteId: note.id || note.topic_name || '',
        });
      } catch {
        stepAudioUrls.push('');
      }
      completedUnits += 1;
    }

    if (generatedAny) {
      const studioAudio: DiagramStudioAudio = {
        voiceId,
        gender,
        stepAudioUrls,
        publicIds,
        createdAt: Date.now(),
      };
      const blk = clonedBlocks[target.blockIdx];
      if (
        blk.type === 'diagram_blueprint' ||
        blk.type === 'diagram_svg' ||
        blk.type === 'diagram_3d'
      ) {
        blk.audio = studioAudio;
      }
    }
  }

  onProgress?.('Studio Voice ready!', 1);
  return { ...note, blocks: clonedBlocks };
}

/**
 * Instant 0ms IndexedDB-first audio loader for Student Diagram Player & silent pre-warmer.
 * Returns a local `blob:` URL (or inline `data:` URL) ready for `<audio src={...}>`.
 */
export async function getCachedOrFetchDiagramAudioUrl(
  remoteUrl: string,
  noteId?: string
): Promise<string | null> {
  const cleanUrl = (remoteUrl || '').trim();
  if (!cleanUrl) return null;
  if (cleanUrl.startsWith('data:') || cleanUrl.startsWith('blob:')) return cleanUrl;

  const mem = memoryBlobUrlCache.get(cleanUrl);
  if (mem) return mem;

  // 1. Check IndexedDB `diagram_audio_cache` first (0ms offline hit!)
  try {
    const cached = await offlineDb.getCachedDiagramAudio(cleanUrl);
    if (cached?.blob) {
      const objUrl = URL.createObjectURL(cached.blob);
      memoryBlobUrlCache.set(cleanUrl, objUrl);
      return objUrl;
    }
  } catch {
    // proceed to network
  }

  // 2. Deduplicated network fetch + store in IndexedDB
  const existing = inflightFetchMap.get(cleanUrl);
  if (existing) return existing;

  const req = (async () => {
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
      const resp = await fetch(cleanUrl);
      if (!resp.ok) return null;
      const blob = await resp.blob();
      if (!blob || blob.size < 100) return null;

      void offlineDb.saveCachedDiagramAudio({
        url: cleanUrl,
        blob,
        noteId,
      });

      const objUrl = URL.createObjectURL(blob);
      memoryBlobUrlCache.set(cleanUrl, objUrl);
      return objUrl;
    } catch {
      return null;
    } finally {
      inflightFetchMap.delete(cleanUrl);
    }
  })();

  inflightFetchMap.set(cleanUrl, req);
  return req;
}

/**
 * Stops any playing Admin Voice Test sample immediately.
 */
export function stopStudioVoiceTestSample(): void {
  if (activeTestAudioEl) {
    try {
      activeTestAudioEl.pause();
      activeTestAudioEl.currentTime = 0;
    } catch {
      // ignore
    }
    activeTestAudioEl = null;
  }
  cancelAllTeacherSpeech();
}

/**
 * Plays a crisp 2-second Hindi sample for the Admin "Choose Your Subject Voice -> Test" button.
 * Tries real Gemini Studio HD voice first, falling back smoothly to gender-matched Web Speech API.
 */
export async function testStudioVoiceSample(
  voiceId: StudioVoiceId,
  onDone?: () => void
): Promise<void> {
  stopStudioVoiceTestSample();
  const meta = getStudioVoiceMeta(voiceId);

  const blob = await synthesizeStepViaServer(meta.sampleHindiText, meta.id);
  if (blob) {
    const objUrl = URL.createObjectURL(blob);
    const audio = new Audio(objUrl);
    activeTestAudioEl = audio;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (activeTestAudioEl === audio) activeTestAudioEl = null;
      URL.revokeObjectURL(objUrl);
      onDone?.();
    };
    audio.onended = finish;
    audio.onerror = () => {
      URL.revokeObjectURL(objUrl);
      if (activeTestAudioEl === audio) activeTestAudioEl = null;
      if (!settled) {
        settled = true;
        testGenderFallbackVoice(meta.gender, meta.sampleHindiText, onDone);
      }
    };
    try {
      await audio.play();
      return;
    } catch {
      URL.revokeObjectURL(objUrl);
      if (activeTestAudioEl === audio) activeTestAudioEl = null;
    }
  }

  // Seamless offline/no-key fallback matched to exact voice gender
  testGenderFallbackVoice(meta.gender, meta.sampleHindiText, onDone);
}
