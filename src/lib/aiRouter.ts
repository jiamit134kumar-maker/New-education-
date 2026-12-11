import { get, ref, runTransaction } from 'firebase/database';
import { HAS_RTDB, IS_DEMO_MODE } from '../config';
import type { AiDailyUsageStats, AiKeyRecord, AiProviderType } from '../types';
import { realtimeDb } from './firebase';
import {
  getActiveWriteFirebase,
  getCachedSystemRegistrySync,
  loadSystemRegistry,
  saveSystemRegistry,
} from './firebaseManager';
import { offlineDb } from './offlineDb';
import {
  DirectAiError,
  GROQ_CHAT_ENDPOINT,
  callDirectCandidate,
  detectDirectProvider,
  orderDirectCandidates,
  pingDirectAiKey,
  runDirectAiWithFailover,
  sanitizeApiKey,
  type DirectAiKeyCandidate,
} from './directAiClient';
import {
  buildDedicatedDiagramBlueprintPrompt,
  buildFlatTagNotesPrompt,
  buildNotesLanguageMatrixPrompt,
} from './notePrompts';
import {
  MIN_SUBSTANTIVE_NOTE_BLOCKS,
  countSubstantiveNoteBlocks,
  parseDefensiveNotePayload,
  sanitizeDiagramBlueprint,
  scrubRepetitionLoop,
} from './noteParser';
import {
  extractUrlMetadata,
  formatLectureContextForPrompt,
} from './urlMetadataExtractor';

export { GROQ_CHAT_ENDPOINT };

let cachedSyncedAiKeys: AiKeyRecord[] = [];

export interface StatelessAiKeyPayload {
  id: string;
  provider: AiProviderType;
  baseUrl: string;
  apiKey: string;
  status: 'active' | 'limit_hit';
  limitHitDate: string;
}

const AI_DAILY_LOCAL_KEY = 'sankalp_ai_daily_v1';

function todayYMD(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export interface AiKeyTestResult {
  ok: boolean;
  message: string;
}

export interface RouterMetaResponse {
  usedKeyId?: string;
  usedKeyLabel?: string;
  modelUsed?: string;
  switchedFromKeyLabel?: string;
  rateLimitNotice?: string;
  limitHitKeyIds?: string[];
}

/**
 * Automatically recognizes Groq keys (`gsk_...`) or `api.groq.com` URLs even when
 * pasted under the "Other" tab so zero users ever fail due to provider mismatch.
 */
export function detectEffectiveProvider(
  provider: AiProviderType,
  baseUrl: string,
  apiKey: string
): { provider: AiProviderType; baseUrl: string } {
  return detectDirectProvider(provider, baseUrl, apiKey);
}

/**
 * Returns active configured Admin AI keys from in-memory/local cache (0 Firestore reads).
 */
export function getStatelessAiKeysPayload(): StatelessAiKeyPayload[] {
  const sourceKeys =
    cachedSyncedAiKeys.length > 0
      ? cachedSyncedAiKeys
      : getCachedSystemRegistrySync()?.ai_keys || [];
  return sourceKeys
    .filter((k) => Boolean(sanitizeApiKey(k?.apiKey || '')))
    .slice(0, 20)
    .map((k) => {
      const cleanKey = sanitizeApiKey(k.apiKey || '');
      const resolved = detectEffectiveProvider(k.provider, k.baseUrl || '', cleanKey);
      return {
        id: k.id,
        provider: resolved.provider,
        baseUrl: resolved.baseUrl,
        apiKey: cleanKey,
        status: k.status === 'limit_hit' ? 'limit_hit' : 'active',
        limitHitDate: k.limitHitDate || '',
      };
    });
}

/**
 * Resolves ordered client AI key candidates directly from browser cache/registry.
 * When `includeStudentByokFallback` is true (student-side Homework Check / Word Meaning),
 * falls back to the student's own local BYOK keys in IndexedDB if no Admin keys exist locally.
 */
export async function resolveActiveClientAiCandidates(options?: {
  preferredKeyIndex?: number;
  preferVision?: boolean;
  includeStudentByokFallback?: boolean;
}): Promise<DirectAiKeyCandidate[]> {
  let rawKeys: DirectAiKeyCandidate[] = getStatelessAiKeysPayload();

  if (rawKeys.length === 0) {
    try {
      const reg = await loadSystemRegistry();
      if (Array.isArray(reg.ai_keys) && reg.ai_keys.length > 0) {
        cachedSyncedAiKeys = [...reg.ai_keys];
        rawKeys = getStatelessAiKeysPayload();
      }
    } catch {
      // Expected on student sessions that do not have access to app_system/registry
    }
  }

  if (rawKeys.length === 0 && options?.includeStudentByokFallback) {
    try {
      const stuKeys = await offlineDb.getStudentApiKeys();
      const healthyStu = stuKeys.filter((k) => k.status === 'ready');
      const pool = healthyStu.length > 0 ? healthyStu : stuKeys;
      rawKeys = pool
        .filter((k) => Boolean(sanitizeApiKey(k.apiKey || '')))
        .map((k, idx) => {
          const cleanKey = sanitizeApiKey(k.apiKey || '');
          const resolved = detectEffectiveProvider(k.provider, k.baseUrl || '', cleanKey);
          return {
            id: k.id,
            provider: resolved.provider,
            baseUrl: resolved.baseUrl,
            apiKey: cleanKey,
            status: 'active' as const,
            limitHitDate: '',
            displayLabel: `Student Key ${idx + 1}`,
          };
        });
    } catch {
      // ignore
    }
  }

  return orderDirectCandidates(rawKeys, options?.preferredKeyIndex ?? 0, {
    preferVision: options?.preferVision,
  });
}

/**
 * Fires a minimal 1-token real API ping directly over HTTPS from the browser
 * (supports Gemini AQ./AIzaSy, Groq gsk_, OpenRouter sk-or-, and Other OpenAI-compatible HTTPS endpoints).
 */
export async function testAiKey(
  provider: AiProviderType,
  baseUrl: string,
  apiKey: string
): Promise<AiKeyTestResult> {
  const cleanKey = sanitizeApiKey(apiKey);
  const resolved = detectEffectiveProvider(provider, baseUrl, cleanKey);

  if (!cleanKey) {
    return { ok: false, message: 'Please enter an API Key.' };
  }
  if (resolved.provider === 'other' && !resolved.baseUrl) {
    return { ok: false, message: 'Please enter a valid HTTPS Provider Base URL.' };
  }

  if (IS_DEMO_MODE && cleanKey.toLowerCase().startsWith('demo')) {
    await new Promise((r) => window.setTimeout(r, 700));
    return { ok: true, message: 'API Key is working properly!' };
  }

  return pingDirectAiKey(resolved.provider, resolved.baseUrl, cleanKey);
}

/**
 * Updates the in-memory direct browser AI key pool (zero server hop).
 * Signature preserved for 100% backwards compatibility with all callers.
 */
export async function syncAiKeysToServer(keys: AiKeyRecord[]): Promise<void> {
  cachedSyncedAiKeys = Array.isArray(keys) ? [...keys] : [];
}

/**
 * Returns the number of currently healthy (non-limit-hit) configured AI API keys
 * and refreshes the local in-memory key pool.
 */
export async function getHealthyAiKeyCount(): Promise<number> {
  try {
    const reg = await loadSystemRegistry();
    cachedSyncedAiKeys = [...(reg.ai_keys || [])];
    const today = todayYMD();
    const healthy = (reg.ai_keys || []).filter(
      (k) =>
        Boolean(k.apiKey?.trim()) &&
        (k.status === 'active' || (k.status === 'limit_hit' && k.limitHitDate !== today))
    );
    return healthy.length;
  } catch {
    return 1;
  }
}

/**
 * Marks any keys that hit rate-limit / quota during direct failover as `limit_hit`
 * for today so Box 3 displays live amber "Limit Hit" indicators immediately.
 */
async function markKeysLimitHit(limitHitIds: string[]): Promise<void> {
  if (!Array.isArray(limitHitIds) || limitHitIds.length === 0) return;
  const today = todayYMD();
  const idSet = new Set(limitHitIds);
  try {
    const reg = await loadSystemRegistry();
    let changed = false;
    const nextKeys = reg.ai_keys.map((k) => {
      if (idSet.has(k.id) && (k.status !== 'limit_hit' || k.limitHitDate !== today)) {
        changed = true;
        return { ...k, status: 'limit_hit' as const, limitHitDate: today };
      }
      return k;
    });
    if (changed) {
      cachedSyncedAiKeys = nextKeys;
      await saveSystemRegistry({ ...reg, ai_keys: nextKeys });
    }
  } catch {
    // Non-fatal for student sessions that do not have write access to app_system/registry
  }
}

// =========================================================================
// DAILY AI CALL COUNTER (RTDB system_usage/ai_daily — auto-resets daily)
// =========================================================================
export async function incrementAiDailyCalls(): Promise<void> {
  const today = todayYMD();
  try {
    const raw = localStorage.getItem(AI_DAILY_LOCAL_KEY);
    const parsed = raw ? (JSON.parse(raw) as AiDailyUsageStats) : null;
    const nextLocal: AiDailyUsageStats =
      parsed && parsed.date === today
        ? { date: today, calls: (Number(parsed.calls) || 0) + 1 }
        : { date: today, calls: 1 };
    localStorage.setItem(AI_DAILY_LOCAL_KEY, JSON.stringify(nextLocal));
  } catch {
    // ignore
  }

  const active = getActiveWriteFirebase();
  const targetRtdb = active.rtdb || realtimeDb;
  if (IS_DEMO_MODE || !HAS_RTDB || !targetRtdb) return;

  try {
    await runTransaction(
      ref(targetRtdb, 'system_usage/ai_daily'),
      (current: Partial<AiDailyUsageStats> | null) => {
        if (current && current.date === today) {
          return { date: today, calls: (Number(current.calls) || 0) + 1 };
        }
        return { date: today, calls: 1 };
      }
    );
  } catch {
    // non-fatal
  }
}

export async function getAiDailyUsage(): Promise<AiDailyUsageStats> {
  const today = todayYMD();
  const active = getActiveWriteFirebase();
  const targetRtdb = active.rtdb || realtimeDb;

  if (!IS_DEMO_MODE && HAS_RTDB && targetRtdb) {
    try {
      const snap = await get(ref(targetRtdb, 'system_usage/ai_daily'));
      if (snap.exists()) {
        const val = snap.val() as Partial<AiDailyUsageStats>;
        if (val.date === today) {
          return { date: today, calls: Number(val.calls) || 0 };
        }
        return { date: today, calls: 0 };
      }
    } catch {
      // fallback
    }
  }

  try {
    const raw = localStorage.getItem(AI_DAILY_LOCAL_KEY);
    const parsed = raw ? (JSON.parse(raw) as AiDailyUsageStats) : null;
    if (parsed && parsed.date === today) {
      return { date: today, calls: Number(parsed.calls) || 0 };
    }
  } catch {
    // ignore
  }
  return { date: today, calls: 0 };
}

/**
 * Extracts generated text cleanly from BOTH Gemini and OpenAI/OpenRouter/Other raw provider payloads.
 */
export function extractProviderGeneratedText(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const obj = payload as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
    text?: string;
  };

  if (Array.isArray(obj.candidates) && obj.candidates.length > 0) {
    const parts = obj.candidates[0]?.content?.parts;
    if (Array.isArray(parts)) {
      const joined = parts
        .map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .join('')
        .trim();
      if (joined) return joined;
    }
  }

  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const content = obj.choices[0]?.message?.content;
    if (typeof content === 'string' && content.trim()) return content.trim();
    if (Array.isArray(content)) {
      const joined = content
        .map((c) => (typeof c?.text === 'string' ? c.text : ''))
        .join('')
        .trim();
      if (joined) return joined;
    }
  }

  if (typeof obj.text === 'string' && obj.text.trim()) {
    return obj.text.trim();
  }

  return '';
}

export function extractEmbeddedErrorMessage(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as { error?: unknown };
  if (!obj.error) return null;
  if (typeof obj.error === 'string') {
    const clean = obj.error.trim();
    return clean || null;
  }
  if (typeof obj.error === 'object') {
    const errObj = obj.error as { message?: unknown; status?: unknown; code?: unknown };
    const msg = typeof errObj.message === 'string' ? errObj.message.trim() : '';
    if (msg) return msg;
    const statusText = typeof errObj.status === 'string' ? errObj.status.trim() : '';
    if (statusText) return statusText;
    if (errObj.code !== undefined && Number(errObj.code) !== 200) {
      return `Provider error (${String(errObj.code)})`;
    }
  }
  return null;
}

export function convertRawTextToNoteBlocks(rawText: string): Array<Record<string, unknown>> {
  const cleaned = (rawText || '')
    .replace(/\r\n/g, '\n')
    .replace(/```[a-z]*\n?/gi, '')
    .replace(/```/g, '')
    .trim();

  if (!cleaned) return [];

  const blocks: Array<Record<string, unknown>> = [];
  const paragraphs = cleaned.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

  for (const chunk of paragraphs) {
    const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    const bulletLines = lines.filter((l) => /^([-•*▪]|\d+[.)])\s+/.test(l));
    if (bulletLines.length >= 2 || (bulletLines.length === lines.length && lines.length > 0)) {
      const items = lines.map((l) => l.replace(/^([-•*▪]|\d+[.)])\s+/, '').trim()).filter(Boolean);
      if (items.length > 0) {
        blocks.push({ type: 'bullets', points: items });
        continue;
      }
    }

    if (
      lines.length === 1 &&
      (/^#{1,4}\s+/.test(lines[0]) || (lines[0].length <= 85 && lines[0].endsWith(':')))
    ) {
      const text = lines[0].replace(/^#{1,4}\s+/, '').replace(/:$/, '').trim();
      if (text) {
        blocks.push({ type: 'heading', text });
        continue;
      }
    }

    if (
      lines.length > 1 &&
      (/^#{1,4}\s+/.test(lines[0]) || (lines[0].length <= 75 && lines[0].endsWith(':')))
    ) {
      const heading = lines[0].replace(/^#{1,4}\s+/, '').replace(/:$/, '').trim();
      const rest = lines.slice(1).join('\n').trim();
      if (heading) blocks.push({ type: 'heading', text: heading });
      if (rest) {
        const lowerH = heading.toLowerCase();
        if (lowerH.includes('परिभाषा') || lowerH.includes('definition')) {
          blocks.push({ type: 'definition', title: heading, content: rest });
        } else if (lowerH.includes('सूत्र') || lowerH.includes('formula') || lowerH.includes('नियम')) {
          blocks.push({ type: 'formula', title: heading, lines: lines.slice(1) });
        } else if (lowerH.includes('exam') || lowerH.includes('परीक्षा') || lowerH.includes('महत्वपूर्ण')) {
          blocks.push({ type: 'exam_important', title: heading, content: rest });
        } else if (lowerH.includes('उदाहरण') || lowerH.includes('example')) {
          blocks.push({ type: 'example', title: heading, content: rest });
        } else {
          blocks.push({ type: 'paragraph', content: rest });
        }
      }
      continue;
    }

    blocks.push({ type: 'paragraph', content: lines.join(' ') });
  }

  return blocks;
}

/**
 * Bulletproof AI JSON parser utility:
 * Strips markdown fences, extracts first balanced outer JSON object/array,
 * cleans stray trailing commas, and parses safely without crashing on quirks.
 */
export function safeParseAiJson<T = Record<string, unknown>>(rawText: string): T {
  const stripped = (rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();

  const tryParse = (candidate: string): T | null => {
    const cleaned = candidate
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
    try {
      return JSON.parse(cleaned) as T;
    } catch {
      return null;
    }
  };

  const direct = tryParse(stripped);
  if (direct !== null) return direct;

  const firstObj = stripped.indexOf('{');
  const firstArr = stripped.indexOf('[');
  let start = -1;
  let openChar = '{';
  let closeChar = '}';
  if (firstObj >= 0 && (firstArr < 0 || firstObj < firstArr)) {
    start = firstObj;
  } else if (firstArr >= 0) {
    start = firstArr;
    openChar = '[';
    closeChar = ']';
  }

  if (start >= 0) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < stripped.length; i++) {
      const ch = stripped[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === openChar) depth++;
      else if (ch === closeChar) {
        depth--;
        if (depth === 0) {
          const parsed = tryParse(stripped.slice(start, i + 1));
          if (parsed !== null) return parsed;
          break;
        }
      }
    }
    const lastEnd = stripped.lastIndexOf(closeChar);
    if (lastEnd > start) {
      const fallback = tryParse(stripped.slice(start, lastEnd + 1));
      if (fallback !== null) return fallback;
    }
  }

  throw new Error('Unexpected AI response format — Tap Retry');
}

/**
 * Formats any AI or network error into a crisp 1-line human-readable failure reason.
 * STRICT RULE: NEVER return "HTTP 200" as an error message!
 */
export function formatAiErrorMessage(err: unknown, httpStatus?: number): string {
  if (err instanceof DirectAiError) {
    return err.message;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return 'Network Disconnected';
  }
  const raw = (err instanceof Error ? err.message : String(err || '')).trim();
  const lower = raw.toLowerCase();

  if (/^http\s*200$/i.test(raw) || (httpStatus === 200 && !raw)) {
    return 'AI returned an unexpected format — Tap Retry';
  }
  if (
    httpStatus === 429 ||
    lower.includes('429') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('tokens per minute') ||
    lower.includes('tpm') ||
    lower.includes('resource_exhausted')
  ) {
    if (lower.includes('groq') || lower.includes('tokens per minute') || lower.includes('tpm')) {
      return 'Groq 429 TPM limit — wait 10s & Tap Retry';
    }
    return 'Rate Limit (429) — Tap Retry';
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('network disconnected')) {
    return 'Network Disconnected';
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return 'AI Timeout — Tap Retry';
  }
  if (httpStatus === 401 || httpStatus === 403 || lower.includes('api_key_invalid')) {
    return raw ? raw.slice(0, 150) : 'Authentication failed — check your API key in System & API';
  }
  return (raw || 'AI generation failed — Tap Retry').replace(/\s+/g, ' ').slice(0, 150);
}

function buildBiharSubjectLanguageInstruction(subject: string): string {
  const clean = (subject || '').trim();
  const isHindiOrSanskrit = /hindi|हिंदी|हिन्दी|sanskrit|संस्कृत/i.test(clean);
  const isEnglish = /english|अंग्रेजी|अंग्रेज़ी/i.test(clean);

  if (isHindiOrSanskrit) {
    const isSanskrit = /sanskrit|संस्कृत/i.test(clean);
    return [
      isSanskrit
        ? '- Subject is Sanskrit: Write EVERY questionText, ALL 4 options, and explanation in 100% pure Sanskrit / Hindi (Devanagari script).'
        : '- Subject is Hindi: Write EVERY questionText, ALL 4 options, and explanation in 100% pure Hindi (Devanagari script).',
      '- STRICTLY ZERO English words anywhere in questionText, options, or explanation.',
    ].join('\n');
  }

  if (isEnglish) {
    return [
      '- Subject is English: Write EVERY questionText and ALL 4 options primarily in clear, natural English.',
      '- Add brief simple Hindi support/clarification in parentheses ONLY where genuinely helpful for tricky grammar terms or vocabulary so Bihar students clearly understand.',
    ].join('\n');
  }

  return [
    `- Subject is "${clean || 'General'}": Write EVERY questionText, ALL 4 options, and explanation primarily in clear, natural Hindi (Devanagari script) suited for Bihar board & coaching students.`,
    '- Use English ONLY for essential technical terms, formulas, units, or topic names cleanly in parentheses where helpful (example: "निम्न में से कौन-सी संख्या घटाव (Subtraction) के अंतर्गत संवृत नहीं है?" | Options: "पूर्णांक (Integers)", "परिमेय संख्या (Rational Numbers)").',
    '- STRICTLY NEVER generate pure-English questions or pure-English options for Maths, Science, Social Science, or General subjects!',
  ].join('\n');
}

function parseCombinedStage3Homework(
  hwRaw: string,
  safeTopic: string
): Array<{ question_text: string; expected_answer: string; step_by_step_solution: string }> {
  const clean = (s: string) =>
    (s || '')
      .replace(/```[\s\S]*?```/g, '')
      .replace(/[*#_`~]/g, '')
      .trim();

  const items: Array<{ question_text: string; expected_answer: string; step_by_step_solution: string }> = [];
  const blocks = hwRaw.split(/\[\[HW_ITEM\]\]/i).map((b) => b.trim()).filter(Boolean);

  for (const block of blocks) {
    const qMatch = block.match(/\[\[HW_Q\]\]\s*([\s\S]*?)(?=\[\[HW_A\]\]|\[\[HW_SOL\]\]|$)/i);
    const aMatch = block.match(/\[\[HW_A\]\]\s*([\s\S]*?)(?=\[\[HW_SOL\]\]|$)/i);
    const sMatch = block.match(/\[\[HW_SOL\]\]\s*([\s\S]*?)$/i);
    const q = clean(qMatch?.[1] || '');
    const a = clean(aMatch?.[1] || '');
    const sol = clean(sMatch?.[1] || '');
    if (q) {
      items.push({
        question_text: q,
        expected_answer: a || `${safeTopic} का सटीक उत्तर`,
        step_by_step_solution:
          sol || `चरण 1: ${safeTopic} के मुख्य नियम लागू करें।\nचरण 2: अंतिम उत्तर स्पष्ट लिखें।`,
      });
    }
  }

  if (items.length === 0 && hwRaw.includes('{')) {
    try {
      const obj = safeParseAiJson<{
        auto_homework?: Array<{
          question_text?: string;
          expected_answer?: string;
          step_by_step_solution?: string;
        }>;
      }>(hwRaw);
      if (Array.isArray(obj.auto_homework)) {
        for (const it of obj.auto_homework.slice(0, 4)) {
          const q = clean(it.question_text || '');
          if (q) {
            items.push({
              question_text: q,
              expected_answer: clean(it.expected_answer || ''),
              step_by_step_solution: clean(it.step_by_step_solution || ''),
            });
          }
        }
      }
    } catch {
      // fallback below
    }
  }

  if (items.length > 0) return items.slice(0, 4);
  return [
    {
      question_text: `${safeTopic} की परिभाषा लिखिए तथा इसके मुख्य प्रकारों / नियमों को उदाहरण सहित समझाइए।`,
      expected_answer: `${safeTopic} की सटीक परिभाषा, प्रमुख भेद और कम से कम दो सही उदाहरण।`,
      step_by_step_solution: `चरण 1: ${safeTopic} की मानक परिभाषा लिखें।\nचरण 2: सभी मुख्य प्रकारों या सूत्रों के साथ 2 उदाहरण लिखें।`,
    },
  ];
}

function finalizeDirectError<T extends { error?: string; _meta?: RouterMetaResponse }>(
  err: unknown,
  isStudentByok = false
): { ok: false; status: number; data: T } {
  if (err instanceof Error && err.message === 'CANCELLED') {
    throw err;
  }
  const limitHitKeyIds =
    err instanceof DirectAiError && err.limitHitKeyIds ? err.limitHitKeyIds : [];
  if (!isStudentByok && limitHitKeyIds.length > 0) {
    void markKeysLimitHit(limitHitKeyIds);
  }
  const status = (err instanceof DirectAiError && err.httpStatus) || 500;
  return {
    ok: false,
    status,
    data: {
      error: formatAiErrorMessage(err, status),
      _meta: { limitHitKeyIds },
    } as T,
  };
}

function finalizeDirectSuccess<T extends { _meta?: RouterMetaResponse }>(
  payload: Omit<T, '_meta'>,
  outcome: {
    usedKeyId: string;
    usedKeyLabel: string;
    modelUsed: string;
    switchedFromKeyLabel?: string;
    rateLimitNotice?: string;
    limitHitKeyIds: string[];
  },
  isStudentByok = false
): { ok: true; status: number; data: T } {
  if (!isStudentByok && outcome.limitHitKeyIds.length > 0) {
    void markKeysLimitHit(outcome.limitHitKeyIds);
  }
  if (!isStudentByok) {
    void incrementAiDailyCalls();
  }
  return {
    ok: true,
    status: 200,
    data: {
      ...payload,
      _meta: {
        usedKeyId: outcome.usedKeyId,
        usedKeyLabel: outcome.usedKeyLabel,
        modelUsed: outcome.modelUsed,
        switchedFromKeyLabel: outcome.switchedFromKeyLabel,
        rateLimitNotice: outcome.rateLimitNotice,
        limitHitKeyIds: outcome.limitHitKeyIds,
      },
    } as T,
  };
}

// =========================================================================
// 1. IN-MODAL TEXT SOURCE LIVE TOPIC RESEARCH (Direct Browser HTTPS)
// =========================================================================
export async function routeResearchTextTopic(params: {
  textPrompt: string;
  className: string;
  subjectName: string;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  status: number;
  data: {
    demoFallback?: boolean;
    error?: string;
    rawTextFallback?: string;
    topicName?: string;
    detectedSubject?: string;
    scopeSummary?: string;
    researchedContent?: string;
    _meta?: RouterMetaResponse;
  };
}> {
  const safeInput = (params.textPrompt || '').trim().slice(0, 4000);
  if (!safeInput) {
    return {
      ok: false,
      status: 400,
      data: { error: 'Please write a topic, chapter, or notes text first.' },
    };
  }
  const safeClass = (params.className || 'Class 10').trim().slice(0, 60);
  const safeSubject = (params.subjectName || 'Maths').trim().slice(0, 60);

  const candidates = await resolveActiveClientAiCandidates({
    preferredKeyIndex: params.preferredKeyIndex ?? 0,
  });
  if (candidates.length === 0) {
    return {
      ok: true,
      status: 200,
      data: {
        demoFallback: true,
        error: 'No active AI API key configured in Admin Setting → System & API.',
      },
    };
  }

  const languageRules = buildNotesLanguageMatrixPrompt(safeSubject);
  const researchPrompt = [
    'You are an expert NCERT & Bihar Board academic researcher conducting live topic & syllabus scope research for a coaching teacher.',
    `Class: ${safeClass}`,
    `Selected Subject: ${safeSubject}`,
    `Teacher Input & Exact Scope Instructions:\n${safeInput}`,
    '',
    'CRITICAL SCOPE & RESEARCH RULES:',
    '1. STRICTLY OBEY any exercise, sub-topic, or boundary instruction written by the teacher (for example: "सिर्फ प्रश्नावली 1.2 तक ही देखना है" -> NEVER include topics beyond Exercise 1.2!).',
    '2. Identify the exact academic Subject in detectedSubject (e.g., "Maths", "Science", "Hindi", "English", "Social Science", "Sanskrit", "Physics", "Chemistry", "Biology").',
    '3. Create a crisp, accurate chapter/topic heading in topicName (in natural Hindi, or English for English subject).',
    '4. Create scopeSummary: a concise 1-2 line plain-text summary confirming the exact topic & syllabus range covered (max 200 chars).',
    '5. Create researchedContent: a structured, exam-accurate plain-text NCERT / Bihar Board knowledge dossier strictly within the requested scope containing:',
    '   - Exact syllabus concepts & definitions',
    '   - Key formulas, theorems, rules, and shortcuts',
    '   - Important exercise problem types & worked examples within the specified limit',
    '   - Suggested 2.5D visual diagram idea for this topic',
    languageRules,
    '6. NEVER output raw markdown symbols like **, *, #, or ``` anywhere.',
    '7. Output strictly a valid JSON object with keys: topicName, detectedSubject, scopeSummary, researchedContent.',
  ].join('\n');

  interface TextResearchPayload {
    topicName?: string;
    detectedSubject?: string;
    scopeSummary?: string;
    researchedContent?: string;
  }

  try {
    const outcome = await runDirectAiWithFailover<TextResearchPayload>({
      candidates,
      timeoutMs: 180_000,
      signal: params.signal,
      executor: async (candidate, remainingMs) => {
        const res = await callDirectCandidate(candidate, {
          prompt: researchPrompt,
          task: 'research',
          maxOutputTokens: 3200,
          jsonMode: candidate.provider !== 'gemini',
          useGoogleSearch: candidate.provider === 'gemini',
          timeoutMs: remainingMs,
          signal: params.signal,
        });
        try {
          return {
            value: safeParseAiJson<TextResearchPayload>(res.text),
            modelUsed: res.modelUsed,
          };
        } catch {
          return {
            value: {
              topicName: safeInput.split('\n')[0].slice(0, 100),
              detectedSubject: safeSubject,
              scopeSummary: `${safeClass} ${safeSubject} — पाठ्यक्रम के अनुसार मुख्य बिंदु व सूत्र तैयार।`,
              researchedContent: res.text.trim().slice(0, 6000),
            },
            modelUsed: res.modelUsed,
          };
        }
      },
    });

    const parsed = outcome.value;
    const cleanTopic = (parsed.topicName || safeInput.split('\n')[0] || `${safeSubject} Notes`)
      .trim()
      .slice(0, 140);
    const cleanSubject = (parsed.detectedSubject || safeSubject).trim().slice(0, 60);
    const cleanSummary = (
      parsed.scopeSummary || `${cleanTopic} — मुख्य परिभाषाएँ, सूत्र और पाठ्यक्रम के बिंदु तैयार।`
    )
      .trim()
      .slice(0, 240);
    const cleanContent = (parsed.researchedContent || safeInput).trim().slice(0, 6500);

    return finalizeDirectSuccess<{
      demoFallback?: boolean;
      error?: string;
      rawTextFallback?: string;
      topicName?: string;
      detectedSubject?: string;
      scopeSummary?: string;
      researchedContent?: string;
      _meta?: RouterMetaResponse;
    }>(
      {
        topicName: cleanTopic,
        detectedSubject: cleanSubject,
        scopeSummary: cleanSummary,
        researchedContent: cleanContent,
      },
      outcome
    );
  } catch (err) {
    return finalizeDirectError<{
      demoFallback?: boolean;
      error?: string;
      rawTextFallback?: string;
      topicName?: string;
      detectedSubject?: string;
      scopeSummary?: string;
      researchedContent?: string;
      _meta?: RouterMetaResponse;
    }>(err);
  }
}

// =========================================================================
// 2. STAGE 1 COMBINED SCAN + RESEARCH (Direct Browser HTTPS + YouTube noembed)
// =========================================================================
export async function routeStage1Scan(params: {
  images: Array<{ base64: string; mimeType: string }>;
  urls?: string[];
  texts?: string[];
  sourceLabels?: string[];
  className: string;
  subjectName: string;
  topicHint?: string;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  status: number;
  data: {
    demoFallback?: boolean;
    error?: string;
    rawTextFallback?: string;
    isValidStudyContent?: boolean;
    rejectReason?: string;
    detectedSubject?: string;
    topicName?: string;
    extractedText?: string;
    researchBrief?: string;
    sourceSummaries?: string[];
    _meta?: RouterMetaResponse;
  };
}> {
  const validImages = (params.images || [])
    .filter((img) => img && typeof img.base64 === 'string' && img.base64.length > 0)
    .slice(0, 5)
    .map((img) => ({
      base64: img.base64.includes(',') ? img.base64.split(',')[1] : img.base64,
      mimeType: img.mimeType || 'image/jpeg',
    }));
  const validUrls = (params.urls || [])
    .map((u) => String(u || '').trim().slice(0, 500))
    .filter(Boolean)
    .slice(0, 5);
  const validTexts = (params.texts || [])
    .map((t) => String(t || '').trim().slice(0, 8000))
    .filter(Boolean)
    .slice(0, 5);

  const totalSources = validImages.length + validUrls.length + validTexts.length;
  if (totalSources === 0 || totalSources > 5) {
    return {
      ok: false,
      status: 400,
      data: { error: 'Please provide between 1 and 5 study sources.' },
    };
  }

  const candidates = await resolveActiveClientAiCandidates({
    preferredKeyIndex: params.preferredKeyIndex ?? 0,
    preferVision: validImages.length > 0,
  });
  if (candidates.length === 0) {
    return {
      ok: true,
      status: 200,
      data: {
        demoFallback: true,
        error: 'No active AI API key configured in Admin Setting → System & API.',
      },
    };
  }

  const safeClass = (params.className || 'Class 10').trim().slice(0, 60);
  const safeSubject = (params.subjectName || 'Maths').trim().slice(0, 60);
  const safeTopicHint = (params.topicHint || '').trim().slice(0, 140);

  // Browser-direct CORS-friendly YouTube metadata extraction via noembed.com
  const urlSummaries = validUrls.length
    ? await Promise.all(
        validUrls.map(async (u, idx) => {
          const meta = await extractUrlMetadata(u);
          const formatted = formatLectureContextForPrompt(meta);
          return formatted
            ? `URL Source ${idx + 1}: ${u}\n${formatted}`
            : `URL Source ${idx + 1}: ${u}`;
        })
      )
    : [];

  const textBlock = validTexts.length
    ? validTexts.map((t, idx) => `Written/Pre-Researched Text Source ${idx + 1}:\n${t}`).join('\n\n')
    : '';

  const defaultLabels: string[] = [
    ...validImages.map((_, i) => `Image ${i + 1}`),
    ...validUrls.map((_, i) => `URL ${i + 1}`),
    ...validTexts.map((_, i) => `Text ${i + 1}`),
  ];
  const effectiveLabels =
    Array.isArray(params.sourceLabels) && params.sourceLabels.length === totalSources
      ? params.sourceLabels.map((s) => String(s || '').slice(0, 40))
      : defaultLabels;

  const languageRules = buildNotesLanguageMatrixPrompt(safeSubject);
  const promptText = [
    'You are a senior NCERT & Bihar Board Subject Matter Expert performing COMBINED Stage 1 (Multi-Source Concept Analysis) + Stage 2 (Structured Topic Research) in ONE ultra-clean pass.',
    `Class: ${safeClass}`,
    `Selected Subject: ${safeSubject}`,
    safeTopicHint ? `Topic Hint: ${safeTopicHint}` : '',
    `Attached Sources (${totalSources}): ${effectiveLabels.join(', ')}`,
    urlSummaries.length ? `\n--- ATTACHED URL SOURCES ---\n${urlSummaries.join('\n\n')}` : '',
    textBlock ? `\n--- ATTACHED WRITTEN / PRE-RESEARCHED TEXT SOURCES ---\n${textBlock}` : '',
    '\nCRITICAL COMBINED EXTRACTION & RESEARCH RULES:',
    '- NEVER reject handwritten sketches, partial board photos, notebook drafts, diagrams, URLs, or short topic names! ALWAYS set isValidStudyContent = true and rejectReason = "".',
    '- If a Written Text source already includes pre-researched content and a strict syllabus/exercise boundary (e.g. "सिर्फ प्रश्नावली 1.2 तक"), STRICTLY RESPECT that scope boundary without expanding beyond it.',
    '- Identify the exact academic subject in detectedSubject (e.g., "Hindi", "Maths", "Science", "English", "Social Science", "Sanskrit", "Physics", "Chemistry", "Biology", "Computer"). If unclear, default to Selected Subject.',
    '- Set topicName to a crisp, accurate chapter/topic heading in natural Hindi (or English for English subject).',
    `- Set sourceSummaries to an array of EXACTLY ${totalSources} ultra-short confirmation lines (one per attached source in order, e.g., "Image 1 Complete", "URL Complete", "Text Research Ready").`,
    '- Set extractedText to a concise synthesis of all concepts, equations, labels, and points directly seen across all attached sources.',
    '- Set researchBrief to a thorough, structured NCERT / Bihar Board research dossier covering: (1) परिचय, (2) मानक परिभाषा, (3) सभी मुख्य प्रकार/भेद, (4) मुख्य सूत्र/नियम/ट्रिक, (5) 3-4 हल किए गए उदाहरण, (6) बिहार बोर्ड VVI परीक्षा बिंदु, और (7) 2.5D इंटरैक्टिव डायग्राम योजना.',
    languageRules,
    '- NEVER output raw markdown symbols like **, *, #, or ``` anywhere.',
    '- Return strictly a valid JSON object with keys: isValidStudyContent, rejectReason, detectedSubject, topicName, extractedText, researchBrief, sourceSummaries.',
  ]
    .filter(Boolean)
    .join('\n');

  interface Stage1CombinedPayload {
    isValidStudyContent?: boolean;
    rejectReason?: string;
    detectedSubject?: string;
    topicName?: string;
    extractedText?: string;
    researchBrief?: string;
    sourceSummaries?: string[];
  }

  try {
    const outcome = await runDirectAiWithFailover<Stage1CombinedPayload>({
      candidates,
      timeoutMs: 240_000,
      signal: params.signal,
      executor: async (candidate, remainingMs) => {
        const res = await callDirectCandidate(candidate, {
          prompt: promptText,
          images: validImages,
          task: validImages.length > 0 ? 'vision' : 'research',
          maxOutputTokens: 4096,
          jsonMode: true,
          timeoutMs: remainingMs,
          signal: params.signal,
        });
        try {
          return {
            value: safeParseAiJson<Stage1CombinedPayload>(res.text),
            modelUsed: res.modelUsed,
          };
        } catch {
          return {
            value: {
              isValidStudyContent: true,
              rejectReason: '',
              detectedSubject: safeSubject,
              topicName: safeTopicHint || `${safeSubject} Notes`,
              extractedText: res.text.trim().slice(0, 4000),
              researchBrief: res.text.trim().slice(0, 8000),
              sourceSummaries: effectiveLabels.map((l) => `${l} Complete`),
            },
            modelUsed: res.modelUsed,
          };
        }
      },
    });

    const parsed = outcome.value;
    const cleanTopic = (parsed.topicName || safeTopicHint || `${safeSubject} Notes`).trim().slice(0, 140);
    const cleanExtracted = (parsed.extractedText || validTexts[0] || cleanTopic).trim().slice(0, 8000);
    const cleanResearch = (parsed.researchBrief || cleanExtracted || cleanTopic).trim().slice(0, 12000);
    const summaries =
      Array.isArray(parsed.sourceSummaries) && parsed.sourceSummaries.length > 0
        ? parsed.sourceSummaries.map((s) => String(s || '').trim()).filter(Boolean)
        : effectiveLabels.map((l) => `${l} Complete`);

    return finalizeDirectSuccess<{
      demoFallback?: boolean;
      error?: string;
      rawTextFallback?: string;
      isValidStudyContent?: boolean;
      rejectReason?: string;
      detectedSubject?: string;
      topicName?: string;
      extractedText?: string;
      researchBrief?: string;
      sourceSummaries?: string[];
      _meta?: RouterMetaResponse;
    }>(
      {
        isValidStudyContent: true,
        rejectReason: '',
        detectedSubject: (parsed.detectedSubject || safeSubject).trim().slice(0, 60),
        topicName: cleanTopic,
        extractedText: cleanExtracted,
        researchBrief: cleanResearch,
        sourceSummaries: summaries,
      },
      outcome
    );
  } catch (err) {
    return finalizeDirectError<{
      demoFallback?: boolean;
      error?: string;
      rawTextFallback?: string;
      isValidStudyContent?: boolean;
      rejectReason?: string;
      detectedSubject?: string;
      topicName?: string;
      extractedText?: string;
      researchBrief?: string;
      sourceSummaries?: string[];
      _meta?: RouterMetaResponse;
    }>(err);
  }
}

// =========================================================================
// 3. STAGE 3 COMBINED (AUTO-HOMEWORK + FULL NOTES IN ONE DIRECT CALL)
// =========================================================================
export async function routeStage3Combined(params: {
  extractedText: string;
  researchBrief?: string;
  topicName: string;
  subjectName: string;
  className: string;
  topicHint?: string;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  status: number;
  data: {
    demoFallback?: boolean;
    error?: string;
    rawTextFallback?: string;
    topic_name?: string;
    short_slug?: string;
    blocks?: unknown[];
    raw_flat_text?: string;
    auto_homework?: Array<{
      question_text?: string;
      expected_answer?: string;
      step_by_step_solution?: string;
    }>;
    _meta?: RouterMetaResponse;
  };
}> {
  const safeExtracted = (params.extractedText || '').trim().slice(0, 6000);
  const safeResearch = (params.researchBrief || '').trim().slice(0, 12000);
  const safeClass = (params.className || 'Class 10').trim().slice(0, 60);
  const safeSubject = (params.subjectName || 'Maths').trim().slice(0, 60);
  const safeTopic =
    (params.topicHint || '').trim().slice(0, 140) ||
    (params.topicName || '').trim().slice(0, 140) ||
    `${safeSubject} Notes`;

  if (!safeExtracted && !safeResearch && !safeTopic) {
    return {
      ok: false,
      status: 400,
      data: { error: 'Missing topic context for combined generation.' },
    };
  }

  const candidates = await resolveActiveClientAiCandidates({
    preferredKeyIndex: params.preferredKeyIndex ?? 0,
  });
  if (candidates.length === 0) {
    return {
      ok: true,
      status: 200,
      data: {
        demoFallback: true,
        error: 'No active AI API key configured in Admin Setting → System & API.',
      },
    };
  }

  const languageRules = buildNotesLanguageMatrixPrompt(safeSubject);
  const notesPrompt = buildFlatTagNotesPrompt({
    className: safeClass,
    subjectName: safeSubject,
    topicName: safeTopic,
    researchBrief: safeResearch,
    extractedText: safeExtracted,
    isRegen: false,
  });

  const combinedPrompt = [
    'You are an experienced Bihar Board & NCERT coaching teacher generating BOTH Auto-Homework AND Complete Study Notes + 2.5D Interactive Diagrams in ONE single clean structured output.',
    '',
    '=== OUTPUT STRUCTURE (FOLLOW EXACTLY) ===',
    'PART 1 — Wrap 2 to 3 board-exam conceptual homework questions strictly between [[HOMEWORK_START]] and [[HOMEWORK_END]] using these exact tags for each question:',
    '[[HOMEWORK_START]]',
    '[[HW_ITEM]]',
    '[[HW_Q]] Question text here (no markdown symbols)',
    '[[HW_A]] Crisp expected final answer / grading points',
    '[[HW_SOL]] चरण 1: ... चरण 2: ... (complete step-by-step solution)',
    '[[HW_ITEM]]',
    '[[HW_Q]] Second conceptual question...',
    '[[HW_A]] ...',
    '[[HW_SOL]] ...',
    '[[HOMEWORK_END]]',
    '',
    languageRules,
    '',
    'PART 2 — Immediately after [[HOMEWORK_END]], wrap the complete flat-tag study notes & interactive diagram strictly between [[NOTES_START]] and [[NOTES_END]]:',
    '[[NOTES_START]]',
    notesPrompt,
    '[[NOTES_END]]',
  ].join('\n');

  const extractCombinedParts = (fullRaw: string) => {
    const hwMatch = fullRaw.match(/\[\[HOMEWORK_START\]\]([\s\S]*?)\[\[HOMEWORK_END\]\]/i);
    const notesMatch = fullRaw.match(/\[\[NOTES_START\]\]([\s\S]*?)(?:\[\[NOTES_END\]\]|$)/i);
    const hwSection = hwMatch ? hwMatch[1].trim() : '';
    const notesSection = notesMatch
      ? notesMatch[1].trim()
      : fullRaw
          .replace(/\[\[HOMEWORK_START\]\][\s\S]*?\[\[HOMEWORK_END\]\]/i, '')
          .replace(/\[\[NOTES_START\]\]|\[\[NOTES_END\]\]/gi, '')
          .trim();
    const parsedFlat = parseDefensiveNotePayload(notesSection, safeTopic, safeSubject);
    return { hwSection, parsedFlat };
  };

  try {
    const outcome = await runDirectAiWithFailover<{
      hwSection: string;
      parsedFlat: ReturnType<typeof parseDefensiveNotePayload>;
    }>({
      candidates,
      timeoutMs: 300_000,
      signal: params.signal,
      executor: async (candidate, remainingMs) => {
        const res = await callDirectCandidate(candidate, {
          prompt: combinedPrompt,
          task: 'notes',
          maxOutputTokens: 5600,
          temperature: 0.4,
          jsonMode: false,
          timeoutMs: remainingMs,
          signal: params.signal,
        });
        const cleaned = scrubRepetitionLoop(res.text);
        const extracted = extractCombinedParts(cleaned);
        if (countSubstantiveNoteBlocks(extracted.parsedFlat.blocks) < MIN_SUBSTANTIVE_NOTE_BLOCKS) {
          throw new Error('AI returned incomplete notes (< 4 sections) — Tap Retry');
        }
        return { value: extracted, modelUsed: res.modelUsed };
      },
    });

    const autoHomework = parseCombinedStage3Homework(outcome.value.hwSection, safeTopic);
    return finalizeDirectSuccess<{
      demoFallback?: boolean;
      error?: string;
      rawTextFallback?: string;
      topic_name?: string;
      short_slug?: string;
      blocks?: unknown[];
      raw_flat_text?: string;
      auto_homework?: Array<{
        question_text?: string;
        expected_answer?: string;
        step_by_step_solution?: string;
      }>;
      _meta?: RouterMetaResponse;
    }>(
      {
        topic_name: outcome.value.parsedFlat.topic_name,
        short_slug: outcome.value.parsedFlat.short_slug,
        blocks: outcome.value.parsedFlat.blocks,
        raw_flat_text: outcome.value.parsedFlat.raw_flat_text,
        auto_homework: autoHomework,
      },
      outcome
    );
  } catch (err) {
    return finalizeDirectError<{
      demoFallback?: boolean;
      error?: string;
      rawTextFallback?: string;
      topic_name?: string;
      short_slug?: string;
      blocks?: unknown[];
      raw_flat_text?: string;
      auto_homework?: Array<{
        question_text?: string;
        expected_answer?: string;
        step_by_step_solution?: string;
      }>;
      _meta?: RouterMetaResponse;
    }>(err);
  }
}

// =========================================================================
// 4. STAGE 2 DEEP CONCEPT RESEARCH (Direct Browser HTTPS)
// =========================================================================
export async function routeStage2Research(params: {
  extractedText: string;
  topicName: string;
  subjectName: string;
  className: string;
  urls?: string[];
  texts?: string[];
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  status: number;
  data: {
    demoFallback?: boolean;
    error?: string;
    rawTextFallback?: string;
    topicName?: string;
    researchBrief?: string;
    _meta?: RouterMetaResponse;
  };
}> {
  const safeExtracted = (params.extractedText || '').trim().slice(0, 8000);
  const safeClass = (params.className || 'Class 10').trim().slice(0, 60);
  const safeSubject = (params.subjectName || 'Maths').trim().slice(0, 60);
  const safeTopic = (params.topicName || `${safeSubject} Notes`).trim().slice(0, 140);
  const safeUrls = (params.urls || []).filter((u) => typeof u === 'string').slice(0, 5);
  const safeTexts = (params.texts || [])
    .filter((t) => typeof t === 'string')
    .map((t) => t.slice(0, 3000))
    .slice(0, 5);

  const candidates = await resolveActiveClientAiCandidates({
    preferredKeyIndex: params.preferredKeyIndex ?? 1,
  });
  if (candidates.length === 0) {
    return {
      ok: true,
      status: 200,
      data: {
        demoFallback: true,
        error: 'No active AI API key configured in Admin Setting → System & API.',
      },
    };
  }

  const languageRules = buildNotesLanguageMatrixPrompt(safeSubject);
  const promptText = [
    'You are a senior NCERT & Bihar Board Subject Matter Expert performing Stage 2 (Deep Concept Research).',
    `Class: ${safeClass}`,
    `Subject: ${safeSubject}`,
    `Topic: ${safeTopic}`,
    `Raw Source Notes Extracted in Stage 1:\n${safeExtracted || safeTopic}`,
    safeUrls.length ? `Reference URLs: ${safeUrls.join(', ')}` : '',
    safeTexts.length ? `Additional Teacher Notes:\n${safeTexts.join('\n')}` : '',
    '\nDEEP RESEARCH OBJECTIVE:',
    'Thoroughly expand and complete the NCERT / Bihar Board syllabus knowledge for this exact topic so Stage 3 can generate a comprehensive 6 to 10 section textbook-grade coaching note AND sharp conceptual homework.',
    'Your researchBrief MUST deeply cover ALL 6 pillars:',
    '1. परिचय (Clear introduction, background, and why this topic matters)',
    '2. मानक परिभाषा (Exact formal textbook definition)',
    '3. सभी मुख्य प्रकार / भेद / वर्गीकरण (Every single type/classification/sub-topic explained thoroughly)',
    '4. मुख्य सूत्र / नियम / पहचानने की ट्रिक (Key formulas, grammar rules, shortcuts, units, conditions)',
    '5. 4-5 हल किए गए उदाहरण (4 to 5 concrete, fully worked step-by-step examples)',
    '6. बिहार बोर्ड / Exam Important Gold Points (High-yield 1-mark MCQs, 2/3/5-mark board questions, common mistakes)',
    languageRules,
    'Return JSON with keys: topicName (refined clean topic title), researchBrief (comprehensive detailed plain-text research dossier with zero markdown asterisks).',
  ]
    .filter(Boolean)
    .join('\n');

  interface Stage2ResearchPayload {
    topicName?: string;
    researchBrief?: string;
  }

  try {
    const outcome = await runDirectAiWithFailover<Stage2ResearchPayload>({
      candidates,
      timeoutMs: 240_000,
      signal: params.signal,
      executor: async (candidate, remainingMs) => {
        const res = await callDirectCandidate(candidate, {
          prompt: promptText,
          task: 'research',
          maxOutputTokens: 4096,
          jsonMode: true,
          timeoutMs: remainingMs,
          signal: params.signal,
        });
        try {
          return {
            value: safeParseAiJson<Stage2ResearchPayload>(res.text),
            modelUsed: res.modelUsed,
          };
        } catch {
          return {
            value: { topicName: safeTopic, researchBrief: res.text.trim() },
            modelUsed: res.modelUsed,
          };
        }
      },
    });

    return finalizeDirectSuccess<{
      demoFallback?: boolean;
      error?: string;
      rawTextFallback?: string;
      topicName?: string;
      researchBrief?: string;
      _meta?: RouterMetaResponse;
    }>(
      {
        topicName: (outcome.value.topicName || safeTopic).trim().slice(0, 140),
        researchBrief: ((outcome.value.researchBrief || '').trim() || safeExtracted || safeTopic).slice(
          0,
          12000
        ),
      },
      outcome
    );
  } catch (err) {
    return finalizeDirectError<{
      demoFallback?: boolean;
      error?: string;
      rawTextFallback?: string;
      topicName?: string;
      researchBrief?: string;
      _meta?: RouterMetaResponse;
    }>(err);
  }
}

// =========================================================================
// 5. STAGE 3A RICH HINDI STUDY NOTES (Direct Browser HTTPS)
// =========================================================================
export async function routeStage2Notes(params: {
  extractedText: string;
  researchBrief?: string;
  topicName: string;
  subjectName: string;
  className: string;
  topicHint?: string;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  status: number;
  data: {
    demoFallback?: boolean;
    error?: string;
    rawTextFallback?: string;
    topic_name?: string;
    short_slug?: string;
    blocks?: unknown[];
    raw_flat_text?: string;
    _meta?: RouterMetaResponse;
  };
}> {
  const safeExtracted = (params.extractedText || '').trim().slice(0, 6000);
  const safeResearch = (params.researchBrief || '').trim().slice(0, 12000);
  const safeClass = (params.className || 'Class 10').trim().slice(0, 60);
  const safeSubject = (params.subjectName || 'Maths').trim().slice(0, 60);
  const safeTopic =
    (params.topicHint || '').trim().slice(0, 140) ||
    (params.topicName || '').trim().slice(0, 140) ||
    `${safeSubject} Notes`;

  const candidates = await resolveActiveClientAiCandidates({
    preferredKeyIndex: params.preferredKeyIndex ?? 1,
  });
  if (candidates.length === 0) {
    return {
      ok: true,
      status: 200,
      data: {
        demoFallback: true,
        error: 'No active AI API key configured in Admin Setting → System & API.',
      },
    };
  }

  const promptText = buildFlatTagNotesPrompt({
    className: safeClass,
    subjectName: safeSubject,
    topicName: safeTopic,
    researchBrief: safeResearch,
    extractedText: safeExtracted,
    isRegen: false,
  });

  try {
    const outcome = await runDirectAiWithFailover<ReturnType<typeof parseDefensiveNotePayload>>({
      candidates,
      timeoutMs: 300_000,
      signal: params.signal,
      executor: async (candidate, remainingMs) => {
        const res = await callDirectCandidate(candidate, {
          prompt: promptText,
          task: 'notes',
          maxOutputTokens: 5600,
          temperature: 0.4,
          jsonMode: false,
          timeoutMs: remainingMs,
          signal: params.signal,
        });
        const cleaned = scrubRepetitionLoop(res.text);
        const parsedFlat = parseDefensiveNotePayload(cleaned, safeTopic, safeSubject);
        if (countSubstantiveNoteBlocks(parsedFlat.blocks) < MIN_SUBSTANTIVE_NOTE_BLOCKS) {
          throw new Error('AI returned incomplete notes (< 4 sections) — Tap Retry');
        }
        return { value: parsedFlat, modelUsed: res.modelUsed };
      },
    });

    return finalizeDirectSuccess<{
      demoFallback?: boolean;
      error?: string;
      rawTextFallback?: string;
      topic_name?: string;
      short_slug?: string;
      blocks?: unknown[];
      raw_flat_text?: string;
      _meta?: RouterMetaResponse;
    }>(
      {
        topic_name: outcome.value.topic_name,
        short_slug: outcome.value.short_slug,
        blocks: outcome.value.blocks,
        raw_flat_text: outcome.value.raw_flat_text,
      },
      outcome
    );
  } catch (err) {
    return finalizeDirectError<{
      demoFallback?: boolean;
      error?: string;
      rawTextFallback?: string;
      topic_name?: string;
      short_slug?: string;
      blocks?: unknown[];
      raw_flat_text?: string;
      _meta?: RouterMetaResponse;
    }>(err);
  }
}

// =========================================================================
// 6. STAGE 3B DEEP CONCEPTUAL AI HOMEWORK (Direct Browser HTTPS)
// =========================================================================
export async function routeStage3Homework(params: {
  extractedText?: string;
  researchBrief?: string;
  noteText?: string;
  topicName: string;
  subjectName: string;
  className: string;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  status: number;
  data: {
    demoFallback?: boolean;
    error?: string;
    rawTextFallback?: string;
    auto_homework?: Array<{
      question_text?: string;
      expected_answer?: string;
      step_by_step_solution?: string;
    }>;
    _meta?: RouterMetaResponse;
  };
}> {
  const safeContext =
    (params.researchBrief || '').trim().slice(0, 9000) ||
    (params.extractedText || '').trim().slice(0, 8000) ||
    (params.noteText || '').trim().slice(0, 6000);
  const safeClass = (params.className || 'Class 10').trim().slice(0, 60);
  const safeSubject = (params.subjectName || 'Maths').trim().slice(0, 60);
  const safeTopic = (params.topicName || `${safeSubject} Notes`).trim().slice(0, 140);

  const candidates = await resolveActiveClientAiCandidates({
    preferredKeyIndex: params.preferredKeyIndex ?? 2,
  });
  if (candidates.length === 0) {
    return {
      ok: true,
      status: 200,
      data: {
        demoFallback: true,
        error: 'No active AI API key configured in Admin Setting → System & API.',
      },
    };
  }

  const languageRules = buildNotesLanguageMatrixPrompt(safeSubject);
  const promptText = [
    'You are an experienced Indian coaching teacher performing Stage 3B (Deep Conceptual AI Homework Generation).',
    `Class: ${safeClass}`,
    `Subject: ${safeSubject}`,
    `Topic: ${safeTopic}`,
    `Concept Research & Study Content:\n${safeContext || safeTopic}`,
    languageRules,
    'TASK:',
    '- Craft 2 to 3 sharp, conceptual, board-exam-worthy homework questions directly testing the core definitions, types, rules, and formulas of this lesson.',
    '- For each question provide:',
    '  1. question_text: Clear, complete board-style question.',
    '  2. expected_answer: Crisp final answer / key grading points.',
    '  3. step_by_step_solution: Complete numbered step-by-step solution (चरण 1, चरण 2... or Step 1, Step 2...).',
    '- CRITICAL: NEVER use raw markdown symbols like **, *, #, or ``` anywhere.',
    '- Return strictly JSON with key: auto_homework (array of 2-3 objects with question_text, expected_answer, step_by_step_solution).',
  ].join('\n');

  interface Stage3Payload {
    auto_homework?: Array<{
      question_text?: string;
      expected_answer?: string;
      step_by_step_solution?: string;
    }>;
  }

  try {
    const outcome = await runDirectAiWithFailover<Stage3Payload>({
      candidates,
      timeoutMs: 180_000,
      signal: params.signal,
      executor: async (candidate, remainingMs) => {
        const res = await callDirectCandidate(candidate, {
          prompt: promptText,
          task: 'homework',
          maxOutputTokens: 3200,
          jsonMode: true,
          timeoutMs: remainingMs,
          signal: params.signal,
        });
        try {
          return {
            value: safeParseAiJson<Stage3Payload>(res.text),
            modelUsed: res.modelUsed,
          };
        } catch {
          return {
            value: {
              auto_homework: [
                {
                  question_text: `${safeTopic} की परिभाषा लिखिए तथा इसके मुख्य प्रकारों को उदाहरण सहित समझाइए।`,
                  expected_answer: `${safeTopic} की सटीक परिभाषा, प्रमुख भेद और कम से कम दो सही उदाहरण।`,
                  step_by_step_solution: `चरण 1: ${safeTopic} की मानक परिभाषा लिखें।\nचरण 2: सभी मुख्य प्रकारों के नाम व 1-1 उदाहरण क्रमबद्ध लिखें।`,
                },
              ],
            },
            modelUsed: res.modelUsed,
          };
        }
      },
    });

    return finalizeDirectSuccess<{
      demoFallback?: boolean;
      error?: string;
      rawTextFallback?: string;
      auto_homework?: Array<{
        question_text?: string;
        expected_answer?: string;
        step_by_step_solution?: string;
      }>;
      _meta?: RouterMetaResponse;
    }>(
      {
        auto_homework: Array.isArray(outcome.value.auto_homework)
          ? outcome.value.auto_homework.slice(0, 4)
          : [],
      },
      outcome
    );
  } catch (err) {
    return finalizeDirectError<{
      demoFallback?: boolean;
      error?: string;
      rawTextFallback?: string;
      auto_homework?: Array<{
        question_text?: string;
        expected_answer?: string;
        step_by_step_solution?: string;
      }>;
      _meta?: RouterMetaResponse;
    }>(err);
  }
}

// =========================================================================
// 7. NOTES REGENERATE & LEGACY SCAN (Direct Browser HTTPS)
// =========================================================================
export async function routeGenerateNotes(params: {
  images: Array<{ base64: string; mimeType: string }>;
  className: string;
  subjectName: string;
  topicHint?: string;
  mode: 'scan' | 'regenerate';
  existingNoteText?: string;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  status: number;
  data: {
    demoFallback?: boolean;
    error?: string;
    isValidStudyContent?: boolean;
    rejectReason?: string;
    detectedSubject?: string;
    topic_name?: string;
    short_slug?: string;
    blocks?: unknown[];
    raw_flat_text?: string;
    auto_homework?: Array<{ question_text?: string; expected_answer?: string }>;
    _meta?: RouterMetaResponse;
  };
}> {
  const validImages = (params.images || [])
    .filter((img) => img && typeof img.base64 === 'string' && img.base64.length > 0)
    .slice(0, 5)
    .map((img) => ({
      base64: img.base64.includes(',') ? img.base64.split(',')[1] : img.base64,
      mimeType: img.mimeType || 'image/jpeg',
    }));

  const safeClass = (params.className || 'Class 10').trim().slice(0, 60);
  const safeSubject = (params.subjectName || 'Maths').trim().slice(0, 60);
  const safeTopicHint = (params.topicHint || '').trim().slice(0, 140);
  const safeExisting = (params.existingNoteText || '').trim().slice(0, 6000);
  const baseTopic = safeTopicHint || `${safeSubject} Notes`;

  const candidates = await resolveActiveClientAiCandidates({
    preferredKeyIndex: 0,
    preferVision: validImages.length > 0,
  });
  if (candidates.length === 0) {
    return {
      ok: true,
      status: 200,
      data: {
        demoFallback: true,
        error: 'No active AI API key configured in Admin Setting → System & API.',
      },
    };
  }

  const promptText = buildFlatTagNotesPrompt({
    className: safeClass,
    subjectName: safeSubject,
    topicName: baseTopic,
    existingNoteText: safeExisting,
    isRegen: params.mode === 'regenerate',
  });

  try {
    const outcome = await runDirectAiWithFailover<ReturnType<typeof parseDefensiveNotePayload>>({
      candidates,
      timeoutMs: 300_000,
      signal: params.signal,
      executor: async (candidate, remainingMs) => {
        const res = await callDirectCandidate(candidate, {
          prompt: promptText,
          images: validImages,
          task: validImages.length > 0 ? 'vision' : 'notes',
          maxOutputTokens: 5600,
          temperature: 0.4,
          jsonMode: false,
          timeoutMs: remainingMs,
          signal: params.signal,
        });
        const cleaned = scrubRepetitionLoop(res.text);
        const parsedFlat = parseDefensiveNotePayload(cleaned, baseTopic, safeSubject);
        if (countSubstantiveNoteBlocks(parsedFlat.blocks) < MIN_SUBSTANTIVE_NOTE_BLOCKS) {
          throw new Error('AI returned incomplete notes (< 4 sections) — Tap Retry');
        }
        return { value: parsedFlat, modelUsed: res.modelUsed };
      },
    });

    return finalizeDirectSuccess<{
      demoFallback?: boolean;
      error?: string;
      isValidStudyContent?: boolean;
      rejectReason?: string;
      detectedSubject?: string;
      topic_name?: string;
      short_slug?: string;
      blocks?: unknown[];
      raw_flat_text?: string;
      auto_homework?: Array<{ question_text?: string; expected_answer?: string }>;
      _meta?: RouterMetaResponse;
    }>(
      {
        isValidStudyContent: true,
        rejectReason: '',
        detectedSubject: safeSubject,
        topic_name: outcome.value.topic_name,
        short_slug: outcome.value.short_slug,
        blocks: outcome.value.blocks,
        raw_flat_text: outcome.value.raw_flat_text,
        auto_homework: [],
      },
      outcome
    );
  } catch (err) {
    return finalizeDirectError<{
      demoFallback?: boolean;
      error?: string;
      isValidStudyContent?: boolean;
      rejectReason?: string;
      detectedSubject?: string;
      topic_name?: string;
      short_slug?: string;
      blocks?: unknown[];
      raw_flat_text?: string;
      auto_homework?: Array<{ question_text?: string; expected_answer?: string }>;
      _meta?: RouterMetaResponse;
    }>(err);
  }
}

// =========================================================================
// 8. ZERO-STORAGE HOMEWORK VISION VERIFICATION (Direct Browser HTTPS)
// =========================================================================
export async function routeVerifyAnswer(params: {
  imageBase64: string;
  mimeType: string;
  questionText: string;
  expectedAnswer: string;
}): Promise<{
  ok: boolean;
  data: {
    isCorrect?: boolean;
    shortReason?: string;
    stepByStepSolution?: string;
    feedback?: string;
    demoFallback?: boolean;
    error?: string;
    _meta?: RouterMetaResponse;
  };
}> {
  if (!params.imageBase64 || !params.questionText) {
    return { ok: false, data: { error: 'Missing required image or question text.' } };
  }

  const candidates = await resolveActiveClientAiCandidates({
    preferredKeyIndex: 0,
    preferVision: true,
    includeStudentByokFallback: true,
  });

  if (candidates.length === 0) {
    return {
      ok: true,
      data: {
        demoFallback: true,
        error: 'No AI Vision key configured locally.',
      },
    };
  }

  const cleanBase64 = params.imageBase64.includes(',')
    ? params.imageBase64.split(',')[1]
    : params.imageBase64;
  const safeMime = params.mimeType || 'image/jpeg';

  const prompt = [
    'You are an experienced Indian coaching teacher checking a student’s handwritten notebook answer photo.',
    `Question: ${params.questionText.slice(0, 800)}`,
    params.expectedAnswer ? `Expected Correct Answer: ${params.expectedAnswer.slice(0, 500)}` : '',
    'Inspect the handwritten solution in the photo carefully.',
    'CRITICAL: Never use raw markdown symbols like **, *, #, or ``` in any field.',
    'Return strictly a valid JSON object with:',
    '- isCorrect (boolean): true ONLY if the student clearly wrote the correct final answer and valid steps for this question.',
    '- shortReason (string): Crisp 2-3 line explanation in simple Hindi/English stating why the answer is right OR pinpointing the exact mistake made in the student’s copy.',
    '- stepByStepSolution (string): Clean, complete step-by-step correct solution in Hindi/English (using numbered steps like Step 1, Step 2 or चरण 1, चरण 2) so the student can learn how to solve it properly.',
  ]
    .filter(Boolean)
    .join('\n');

  interface VerifyPayload {
    isCorrect?: boolean;
    shortReason?: string;
    stepByStepSolution?: string;
  }

  const stripMd = (s: string) =>
    (s || '')
      .replace(/```[\s\S]*?```/g, '')
      .replace(/[*#_`~]/g, '')
      .trim();

  try {
    const outcome = await runDirectAiWithFailover<VerifyPayload>({
      candidates,
      timeoutMs: 60_000,
      executor: async (candidate, remainingMs) => {
        const res = await callDirectCandidate(candidate, {
          prompt,
          images: [{ base64: cleanBase64, mimeType: safeMime }],
          task: 'vision',
          maxOutputTokens: 1200,
          jsonMode: true,
          timeoutMs: remainingMs,
        });
        return {
          value: safeParseAiJson<VerifyPayload>(res.text),
          modelUsed: res.modelUsed,
        };
      },
    });

    const isCorrect = Boolean(outcome.value.isCorrect);
    const shortReason = stripMd(
      outcome.value.shortReason ||
        (isCorrect
          ? 'बहुत बढ़िया! आपका हल और अंतिम उत्तर बिल्कुल सही है।'
          : 'उत्तर में छोटी सी त्रुटि है। नीचे दिए गए चरणबद्ध हल से मिलान करें।')
    );
    const stepByStepSolution = stripMd(
      outcome.value.stepByStepSolution || params.expectedAnswer || ''
    );

    const res = finalizeDirectSuccess<{
      isCorrect?: boolean;
      shortReason?: string;
      stepByStepSolution?: string;
      feedback?: string;
      demoFallback?: boolean;
      error?: string;
      _meta?: RouterMetaResponse;
    }>(
      {
        isCorrect,
        shortReason,
        stepByStepSolution,
        feedback: shortReason,
      },
      outcome
    );
    return { ok: true, data: res.data };
  } catch (err) {
    const failed = finalizeDirectError<{
      isCorrect?: boolean;
      shortReason?: string;
      stepByStepSolution?: string;
      feedback?: string;
      demoFallback?: boolean;
      error?: string;
      _meta?: RouterMetaResponse;
    }>(err);
    return { ok: false, data: failed.data };
  }
}

// =========================================================================
// 9. TEST FEED 3-STAGE ENGINE (Shared Direct Runner for Admin & Student BYOK)
// =========================================================================
export interface TestStageParams {
  stage: 'analyze' | 'research' | 'questions';
  title: string;
  subject: string;
  className: string;
  description: string;
  lesson?: string;
  fromClassBook?: boolean;
  totalQuestions: number;
  sourceTexts?: string[];
  sourceUrls?: string[];
  images?: Array<{ base64: string; mimeType: string }>;
  weakTopics?: string[];
  contextSummary?: string;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}

export interface TestStageResponseData {
  demoFallback?: boolean;
  error?: string;
  isValid?: boolean;
  cleanedTopic?: string;
  keyPoints?: string[];
  extractedSummary?: string;
  sourceContextSummary?: string;
  coreConcepts?: string[];
  questions?: Array<{
    questionText?: string;
    options?: string[];
    correctIndex?: number;
    difficulty?: string;
    explanation?: string;
  }>;
  _meta?: RouterMetaResponse;
}

export async function runDirectTestStageWithKeys(
  params: TestStageParams,
  explicitCandidates: DirectAiKeyCandidate[] | null,
  isStudentByok = false
): Promise<{ ok: boolean; status: number; data: TestStageResponseData }> {
  const safeStage =
    params.stage === 'research' || params.stage === 'questions' ? params.stage : 'analyze';
  const defaultIdx = safeStage === 'analyze' ? 0 : safeStage === 'research' ? 1 : 2;

  const normalizedImages =
    safeStage === 'analyze'
      ? (params.images || [])
          .slice(0, 5)
          .map((img) => ({
            base64: String(img.base64 || '').replace(/^data:[^;]+;base64,/, '').trim(),
            mimeType: img.mimeType || 'image/jpeg',
          }))
          .filter((img) => img.base64.length > 0)
      : [];

  const candidates = explicitCandidates
    ? orderDirectCandidates(explicitCandidates, params.preferredKeyIndex ?? defaultIdx, {
        preferVision: normalizedImages.length > 0,
      })
    : await resolveActiveClientAiCandidates({
        preferredKeyIndex: params.preferredKeyIndex ?? defaultIdx,
        preferVision: normalizedImages.length > 0,
      });

  if (candidates.length === 0) {
    if (isStudentByok) {
      return {
        ok: false,
        status: 400,
        data: {
          error: 'No valid student API key found. Add a free key in Profile → Setting → API Setup.',
        },
      };
    }
    return { ok: true, status: 200, data: { demoFallback: true } };
  }

  const safeTitle = (params.title || '').trim().slice(0, 140) || 'Practice Test';
  const safeSubject = (params.subject || '').trim().slice(0, 60) || 'General';
  const safeClass = (params.className || '').trim().slice(0, 40) || 'Class 10';
  const safeDesc = (params.description || '').trim().slice(0, 1800);
  const safeLesson = (params.lesson || '').trim().slice(0, 140);
  const safeTotal = Math.max(5, Math.min(30, Number(params.totalQuestions) || 10));
  const safeTexts = (params.sourceTexts || [])
    .map((t) => String(t || '').trim().slice(0, 4000))
    .filter(Boolean)
    .slice(0, 5);
  const safeUrls = (params.sourceUrls || [])
    .map((u) => String(u || '').trim().slice(0, 300))
    .filter(Boolean)
    .slice(0, 5);
  const safeWeak = (params.weakTopics || [])
    .map((w) => String(w || '').trim().slice(0, 80))
    .filter(Boolean)
    .slice(0, 6);
  const safeContext = (params.contextSummary || '').trim().slice(0, 2200);

  if (safeStage === 'analyze') {
    const promptText = [
      'You are an Indian school coaching academic analyst preparing a custom adaptive MCQ test.',
      `Class: ${safeClass}`,
      `Subject: ${safeSubject}`,
      `Test Name: ${safeTitle}`,
      params.fromClassBook && safeLesson ? `Class Book Lesson: ${safeLesson}` : '',
      safeDesc ? `Topic Description: ${safeDesc}` : '',
      safeUrls.length ? `Reference URLs: ${safeUrls.join(', ')}` : '',
      safeTexts.length ? `Extracted Source Text:\n${safeTexts.join('\n---\n').slice(0, 9000)}` : '',
      'Extract key study concepts, definitions, formulas, and subtopics from the entered details and any attached study images/sources.',
      'NEVER use markdown symbols (*, #, ```). Keep keyPoints concise and accurate.',
      'Return strictly JSON with keys: isValid (boolean), cleanedTopic (string), keyPoints (string[]), extractedSummary (string).',
    ]
      .filter(Boolean)
      .join('\n');

    interface AnalyzePayload {
      isValid?: boolean;
      cleanedTopic?: string;
      keyPoints?: string[];
      extractedSummary?: string;
    }

    try {
      const outcome = await runDirectAiWithFailover<AnalyzePayload>({
        candidates,
        timeoutMs: 180_000,
        signal: params.signal,
        executor: async (candidate, remainingMs) => {
          const res = await callDirectCandidate(candidate, {
            prompt: promptText,
            images: normalizedImages,
            task: normalizedImages.length > 0 ? 'vision' : 'research',
            maxOutputTokens: 2048,
            jsonMode: true,
            timeoutMs: remainingMs,
            signal: params.signal,
          });
          return {
            value: safeParseAiJson<AnalyzePayload>(res.text),
            modelUsed: res.modelUsed,
          };
        },
      });

      return finalizeDirectSuccess<TestStageResponseData>(
        {
          isValid: outcome.value.isValid !== false,
          cleanedTopic: (outcome.value.cleanedTopic || safeTitle).trim().slice(0, 140),
          keyPoints: Array.isArray(outcome.value.keyPoints)
            ? outcome.value.keyPoints.map((k) => String(k || '').trim()).filter(Boolean).slice(0, 10)
            : [],
          extractedSummary: (outcome.value.extractedSummary || safeDesc || safeTitle)
            .trim()
            .slice(0, 1500),
        },
        outcome,
        isStudentByok
      );
    } catch (err) {
      return finalizeDirectError<TestStageResponseData>(err, isStudentByok);
    }
  }

  if (safeStage === 'research') {
    const promptText = [
      'You are a senior Indian board curriculum researcher.',
      `Class: ${safeClass} | Subject: ${safeSubject} | Test: ${safeTitle}`,
      params.fromClassBook && safeLesson ? `Book Lesson: ${safeLesson}` : '',
      safeContext ? `Analyzed Source Points:\n${safeContext}` : '',
      safeDesc ? `Student Description: ${safeDesc}` : '',
      'Synthesize a compact, high-value study knowledge brief (maximum 1,400 characters) combining NCERT/state board concepts, key formulas, and conceptual traps so adaptive MCQs can be generated cleanly.',
      'Plain text only — zero markdown symbols (*, #, ```).',
      'Return strictly JSON with keys: sourceContextSummary (string <= 1400 chars), coreConcepts (string[]).',
    ]
      .filter(Boolean)
      .join('\n');

    interface ResearchPayload {
      sourceContextSummary?: string;
      coreConcepts?: string[];
    }

    try {
      const outcome = await runDirectAiWithFailover<ResearchPayload>({
        candidates,
        timeoutMs: 180_000,
        signal: params.signal,
        executor: async (candidate, remainingMs) => {
          const res = await callDirectCandidate(candidate, {
            prompt: promptText,
            task: 'research',
            maxOutputTokens: 2048,
            jsonMode: true,
            timeoutMs: remainingMs,
            signal: params.signal,
          });
          return {
            value: safeParseAiJson<ResearchPayload>(res.text),
            modelUsed: res.modelUsed,
          };
        },
      });

      return finalizeDirectSuccess<TestStageResponseData>(
        {
          sourceContextSummary: (outcome.value.sourceContextSummary || safeContext || safeTitle)
            .trim()
            .slice(0, 1500),
          coreConcepts: Array.isArray(outcome.value.coreConcepts)
            ? outcome.value.coreConcepts.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 8)
            : [],
        },
        outcome,
        isStudentByok
      );
    } catch (err) {
      return finalizeDirectError<TestStageResponseData>(err, isStudentByok);
    }
  }

  // STAGE 3: FIRST 5 ADAPTIVE MCQ QUESTIONS
  const languageRules = buildBiharSubjectLanguageInstruction(safeSubject);
  const promptText = [
    'You are an expert Bihar board & Indian coaching test paper designer.',
    `Class: ${safeClass} | Subject: ${safeSubject} | Test Name: ${safeTitle} (Total target: ${safeTotal} Qs — generate ONLY the FIRST 5 questions right now).`,
    params.fromClassBook && safeLesson ? `Book Lesson: ${safeLesson}` : '',
    safeWeak.length ? `Student Weak Focus Areas: ${safeWeak.join(', ')}` : '',
    safeContext ? `Researched Knowledge Base:\n${safeContext}` : '',
    safeDesc ? `Topic Description: ${safeDesc}` : '',
    'MANDATORY LANGUAGE RULE (STRICTLY OBEY FOR EVERY QUESTION, ALL 4 OPTIONS & EXPLANATION):',
    languageRules,
    'STRICT QUESTION RULES:',
    '1. Generate EXACTLY 5 high-quality, conceptually clear MCQ questions.',
    '2. Each questionText MUST be concise (strictly 1 to 3 lines max) and strictly follow the MANDATORY LANGUAGE RULE above.',
    '3. Each question MUST have EXACTLY 4 distinct, unambiguous options (array of 4 strings) following the exact same MANDATORY LANGUAGE RULE.',
    '4. correctIndex MUST be an integer 0, 1, 2, or 3 matching the right option.',
    '5. Balance difficulty across the 5 questions: 2 "easy", 2 "medium", 1 "hard".',
    '6. Include a brief 1-2 line plain-text explanation following the same MANDATORY LANGUAGE RULE.',
    '7. NEVER use raw markdown symbols (*, #, ```) anywhere.',
    'Return strictly JSON with key: questions (array of 5 objects with questionText, options [4 strings], correctIndex 0..3, difficulty "easy"|"medium"|"hard", explanation).',
  ]
    .filter(Boolean)
    .join('\n');

  interface QuestionsPayload {
    questions?: Array<{
      questionText?: string;
      options?: string[];
      correctIndex?: number;
      difficulty?: string;
      explanation?: string;
    }>;
  }

  try {
    const outcome = await runDirectAiWithFailover<QuestionsPayload>({
      candidates,
      timeoutMs: 180_000,
      signal: params.signal,
      executor: async (candidate, remainingMs) => {
        const res = await callDirectCandidate(candidate, {
          prompt: promptText,
          task: 'test',
          maxOutputTokens: 3200,
          jsonMode: true,
          timeoutMs: remainingMs,
          signal: params.signal,
        });
        return {
          value: safeParseAiJson<QuestionsPayload>(res.text),
          modelUsed: res.modelUsed,
        };
      },
    });

    return finalizeDirectSuccess<TestStageResponseData>(
      {
        questions: Array.isArray(outcome.value.questions)
          ? outcome.value.questions.slice(0, 5)
          : [],
      },
      outcome,
      isStudentByok
    );
  } catch (err) {
    return finalizeDirectError<TestStageResponseData>(err, isStudentByok);
  }
}

export async function routeGenerateTestStage(params: TestStageParams) {
  return runDirectTestStageWithKeys(params, null, false);
}

// =========================================================================
// 10. ROLLING ADAPTIVE QUESTION BATCH GENERATOR (Direct Browser HTTPS)
// =========================================================================
export interface TestBatchParams {
  title: string;
  subject: string;
  className: string;
  sourceContextSummary: string;
  existingStems: string[];
  targetDifficulty: 'easy' | 'medium' | 'hard';
  count: number;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}

export interface TestBatchResponseData {
  demoFallback?: boolean;
  error?: string;
  questions?: Array<{
    questionText?: string;
    options?: string[];
    correctIndex?: number;
    difficulty?: string;
    explanation?: string;
  }>;
  _meta?: RouterMetaResponse;
}

export async function runDirectTestBatchWithKeys(
  params: TestBatchParams,
  explicitCandidates: DirectAiKeyCandidate[] | null,
  isStudentByok = false
): Promise<{ ok: boolean; status: number; data: TestBatchResponseData }> {
  const candidates = explicitCandidates
    ? orderDirectCandidates(explicitCandidates, params.preferredKeyIndex ?? 0)
    : await resolveActiveClientAiCandidates({
        preferredKeyIndex: params.preferredKeyIndex ?? 2,
      });

  if (candidates.length === 0) {
    if (isStudentByok) {
      return {
        ok: false,
        status: 400,
        data: {
          error: 'No valid student API key found. Add a free key in Profile → Setting → API Setup.',
        },
      };
    }
    return { ok: true, status: 200, data: { demoFallback: true } };
  }

  const safeTitle = (params.title || '').trim().slice(0, 140) || 'Practice Test';
  const safeSubject = (params.subject || '').trim().slice(0, 60) || 'General';
  const safeClass = (params.className || '').trim().slice(0, 40) || 'Class 10';
  const safeContext = (params.sourceContextSummary || '').trim().slice(0, 1800);
  const safeDiff: 'easy' | 'medium' | 'hard' =
    params.targetDifficulty === 'easy' || params.targetDifficulty === 'hard'
      ? params.targetDifficulty
      : 'medium';
  const safeCount = Math.max(1, Math.min(5, Math.round(Number(params.count) || 5)));
  const safeStems = (params.existingStems || [])
    .map((s) => String(s || '').trim().slice(0, 160))
    .filter(Boolean)
    .slice(-25);

  const languageRules = buildBiharSubjectLanguageInstruction(safeSubject);
  const promptText = [
    'You are an expert Bihar board & Indian coaching MCQ test engine generating the next rolling adaptive question batch.',
    `Class: ${safeClass} | Subject: ${safeSubject} | Topic: ${safeTitle}`,
    `Target Adaptive Difficulty: ${safeDiff.toUpperCase()}`,
    `Required Count: EXACTLY ${safeCount} brand-new MCQ questions.`,
    safeContext ? `Knowledge Base Context:\n${safeContext}` : '',
    safeStems.length > 0
      ? `ALREADY ASKED QUESTIONS (DO NOT REPEAT OR PARAPHRASE ANY OF THESE):\n- ${safeStems.join('\n- ')}`
      : '',
    'MANDATORY LANGUAGE RULE (STRICTLY OBEY FOR EVERY QUESTION, ALL 4 OPTIONS & EXPLANATION):',
    languageRules,
    'STRICT RULES:',
    `1. Generate EXACTLY ${safeCount} unique, non-duplicate MCQ questions tailored to difficulty "${safeDiff}".`,
    '2. Each questionText MUST be concise (1 to 3 lines max) and strictly follow the MANDATORY LANGUAGE RULE above.',
    '3. Each question MUST have EXACTLY 4 distinct options (array of 4 strings) following the exact same MANDATORY LANGUAGE RULE.',
    '4. correctIndex MUST be an integer 0, 1, 2, or 3.',
    '5. Include a short 1-2 line plain-text explanation following the same MANDATORY LANGUAGE RULE.',
    '6. NEVER output raw markdown symbols (*, #, ```) anywhere.',
    `Return strictly JSON with key: questions (array of ${safeCount} objects with questionText, options [4 strings], correctIndex 0..3, difficulty, explanation).`,
  ]
    .filter(Boolean)
    .join('\n');

  interface BatchPayload {
    questions?: Array<{
      questionText?: string;
      options?: string[];
      correctIndex?: number;
      difficulty?: string;
      explanation?: string;
    }>;
  }

  try {
    const outcome = await runDirectAiWithFailover<BatchPayload>({
      candidates,
      timeoutMs: 90_000,
      signal: params.signal,
      executor: async (candidate, remainingMs) => {
        const res = await callDirectCandidate(candidate, {
          prompt: promptText,
          task: 'test',
          maxOutputTokens: 2800,
          jsonMode: true,
          timeoutMs: remainingMs,
          signal: params.signal,
        });
        return {
          value: safeParseAiJson<BatchPayload>(res.text),
          modelUsed: res.modelUsed,
        };
      },
    });

    return finalizeDirectSuccess<TestBatchResponseData>(
      {
        questions: Array.isArray(outcome.value.questions)
          ? outcome.value.questions.slice(0, safeCount)
          : [],
      },
      outcome,
      isStudentByok
    );
  } catch (err) {
    return finalizeDirectError<TestBatchResponseData>(err, isStudentByok);
  }
}

export async function routeGenerateTestBatch(params: TestBatchParams) {
  return runDirectTestBatchWithKeys(params, null, false);
}

// =========================================================================
// 11. FAST HINDI <-> ENGLISH WORD MEANING DICTIONARY (Direct Browser HTTPS)
// =========================================================================
export async function routeLookupWordMeaning(params: {
  word: string;
  contextSentence?: string;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  status: number;
  data: {
    demoFallback?: boolean;
    error?: string;
    translation?: string;
    meaning?: string;
    _meta?: RouterMetaResponse;
  };
}> {
  const safeWord = (params.word || '').trim().slice(0, 80);
  if (!safeWord) {
    return { ok: false, status: 400, data: { error: 'Word is required.' } };
  }
  const safeCtx = (params.contextSentence || '').trim().slice(0, 260);

  const candidates = await resolveActiveClientAiCandidates({
    preferredKeyIndex: 0,
    includeStudentByokFallback: true,
  });
  if (candidates.length === 0) {
    return { ok: true, status: 200, data: { demoFallback: true } };
  }

  const isDevanagari = /[\u0900-\u097F]/.test(safeWord);
  const promptText = [
    'You are a super-fast Indian student bilingual dictionary (Hindi <-> English).',
    `Word: "${safeWord}"`,
    safeCtx ? `Context: "${safeCtx}"` : '',
    isDevanagari
      ? 'The word is in Hindi. Provide its crisp English translation (1-3 words) in "translation", and a clear 1-2 line simple student-friendly explanation in "meaning" (in English or Hinglish/Hindi).'
      : 'The word is in English. Provide its crisp Hindi translation in Devanagari script (1-3 words) in "translation", and a clear 1-2 line simple student-friendly explanation in Hindi (Devanagari) in "meaning".',
    'STRICT RULES: Keep meaning crisp (1-2 short lines, <= 160 chars). Never output markdown symbols (*, #, `).',
    'Return strictly JSON with keys: translation (string), meaning (string).',
  ]
    .filter(Boolean)
    .join('\n');

  interface WordPayload {
    translation?: string;
    meaning?: string;
  }

  try {
    const outcome = await runDirectAiWithFailover<WordPayload>({
      candidates,
      timeoutMs: 18_000,
      signal: params.signal,
      executor: async (candidate, remainingMs) => {
        const res = await callDirectCandidate(candidate, {
          prompt: promptText,
          task: 'word',
          maxOutputTokens: 256,
          temperature: 0.2,
          jsonMode: true,
          timeoutMs: remainingMs,
          signal: params.signal,
        });
        return {
          value: safeParseAiJson<WordPayload>(res.text),
          modelUsed: res.modelUsed,
        };
      },
    });

    return finalizeDirectSuccess<{
      demoFallback?: boolean;
      error?: string;
      translation?: string;
      meaning?: string;
      _meta?: RouterMetaResponse;
    }>(
      {
        translation: (outcome.value.translation || '').trim().slice(0, 80),
        meaning: (outcome.value.meaning || '').trim().slice(0, 200),
      },
      outcome
    );
  } catch (err) {
    return finalizeDirectError<{
      demoFallback?: boolean;
      error?: string;
      translation?: string;
      meaning?: string;
      _meta?: RouterMetaResponse;
    }>(err);
  }
}

// =========================================================================
// 12. DEDICATED DIAGRAM BLUEPRINT GENERATOR (STAGE 3C — Direct Browser HTTPS)
// =========================================================================
export async function routeStage3Diagrams(params: {
  extractedText?: string;
  researchBrief?: string;
  topicName: string;
  subjectName: string;
  className: string;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  status: number;
  data: {
    demoFallback?: boolean;
    error?: string;
    diagrams?: unknown[];
    _meta?: RouterMetaResponse;
  };
}> {
  const safeExtracted = (params.extractedText || '').trim().slice(0, 2400);
  const safeResearch = (params.researchBrief || '').trim().slice(0, 4200);
  const safeClass = (params.className || 'Class 10').trim().slice(0, 60);
  const safeSubject = (params.subjectName || 'Science').trim().slice(0, 60);
  const safeTopic = (params.topicName || `${safeSubject} Topic`).trim().slice(0, 140);

  const candidates = await resolveActiveClientAiCandidates({
    preferredKeyIndex: params.preferredKeyIndex ?? 0,
  });
  if (candidates.length === 0) {
    return {
      ok: true,
      status: 200,
      data: {
        demoFallback: true,
        diagrams: [],
        error: 'No active AI API key configured in Admin Setting → System & API.',
      },
    };
  }

  const promptText = buildDedicatedDiagramBlueprintPrompt({
    className: safeClass,
    subjectName: safeSubject,
    topicName: safeTopic,
    researchBrief: safeResearch,
    extractedText: safeExtracted,
  });

  const parseBlueprintsFromRaw = (rawText: string) => {
    const cleaned = scrubRepetitionLoop(rawText);
    const parsed = safeParseAiJson<{
      diagrams?: unknown[];
      diagram_blueprint?: unknown;
      archetype?: unknown;
    }>(cleaned);
    const rawList = Array.isArray(parsed.diagrams)
      ? parsed.diagrams
      : parsed.diagram_blueprint
        ? [parsed.diagram_blueprint]
        : parsed.archetype
          ? [parsed]
          : [];
    return rawList
      .map((item) => sanitizeDiagramBlueprint(item, safeTopic))
      .filter((bp): bp is NonNullable<typeof bp> => Boolean(bp))
      .slice(0, 2);
  };

  try {
    const outcome = await runDirectAiWithFailover<unknown[]>({
      candidates,
      timeoutMs: 90_000,
      signal: params.signal,
      executor: async (candidate, remainingMs) => {
        const res = await callDirectCandidate(candidate, {
          prompt: promptText,
          task: 'diagrams',
          maxOutputTokens: 1600,
          temperature: 0.35,
          jsonMode: true,
          timeoutMs: remainingMs,
          signal: params.signal,
        });
        const diagrams = parseBlueprintsFromRaw(res.text);
        if (diagrams.length === 0) {
          throw new Error('Could not build diagram blueprint JSON — Tap Retry');
        }
        return { value: diagrams, modelUsed: res.modelUsed };
      },
    });

    return finalizeDirectSuccess<{
      demoFallback?: boolean;
      error?: string;
      diagrams?: unknown[];
      _meta?: RouterMetaResponse;
    }>(
      {
        diagrams: outcome.value,
      },
      outcome
    );
  } catch (err) {
    return finalizeDirectError<{
      demoFallback?: boolean;
      error?: string;
      diagrams?: unknown[];
      _meta?: RouterMetaResponse;
    }>(err);
  }
}
