import { get, ref, runTransaction } from 'firebase/database';
import { HAS_RTDB, IS_DEMO_MODE } from '../config';
import type { AiDailyUsageStats, AiKeyRecord, AiProviderType } from '../types';
import { firebaseAuth, realtimeDb } from './firebase';
import {
  getActiveWriteFirebase,
  getCachedSystemRegistrySync,
  loadSystemRegistry,
  saveSystemRegistry,
} from './firebaseManager';

export async function getAdminAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const token = await firebaseAuth?.currentUser?.getIdToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  } catch {
    // ignore in Demo Mode
  }
  return headers;
}

let cachedSyncedAiKeys: AiKeyRecord[] = [];

export interface StatelessAiKeyPayload {
  id: string;
  provider: AiProviderType;
  baseUrl: string;
  apiKey: string;
  status: 'active' | 'limit_hit';
  limitHitDate: string;
}

/**
 * Returns active configured AI keys from in-memory/local cache (0 Firestore reads)
 * so stateless Vercel Serverless functions work reliably on cold starts.
 */
export function getStatelessAiKeysPayload(): StatelessAiKeyPayload[] {
  const sourceKeys =
    cachedSyncedAiKeys.length > 0
      ? cachedSyncedAiKeys
      : getCachedSystemRegistrySync()?.ai_keys || [];
  return sourceKeys
    .filter((k) => Boolean(k?.apiKey?.trim()))
    .slice(0, 20)
    .map((k) => {
      const resolved = detectEffectiveProvider(k.provider, k.baseUrl || '', k.apiKey || '');
      return {
        id: k.id,
        provider: resolved.provider,
        baseUrl: resolved.baseUrl,
        apiKey: k.apiKey.trim(),
        status: k.status === 'limit_hit' ? 'limit_hit' : 'active',
        limitHitDate: k.limitHitDate || '',
      };
    });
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

export const GROQ_CHAT_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';

/**
 * Automatically recognizes Groq keys (`gsk_...`) or `api.groq.com` URLs even when
 * pasted under the "Other" tab so zero users ever fail due to provider mismatch.
 */
export function detectEffectiveProvider(
  provider: AiProviderType,
  baseUrl: string,
  apiKey: string
): { provider: AiProviderType; baseUrl: string } {
  const cleanKey = (apiKey || '').trim();
  const cleanUrl = (baseUrl || '').trim();
  const lowerUrl = cleanUrl.toLowerCase();

  if (
    provider === 'groq' ||
    cleanKey.startsWith('gsk_') ||
    lowerUrl.includes('api.groq.com')
  ) {
    return { provider: 'groq', baseUrl: GROQ_CHAT_ENDPOINT };
  }
  if (provider === 'openrouter' || cleanKey.startsWith('sk-or-')) {
    return { provider: 'openrouter', baseUrl: '' };
  }
  if (provider === 'other') {
    return { provider: 'other', baseUrl: cleanUrl };
  }
  return { provider: 'gemini', baseUrl: '' };
}

/**
 * Fires a minimal 1-token real API ping through the backend proxy `/api/ai-test`
 * (supports Gemini, Groq, OpenRouter, and Other OpenAI-compatible HTTPS endpoints).
 */
export async function testAiKey(
  provider: AiProviderType,
  baseUrl: string,
  apiKey: string
): Promise<AiKeyTestResult> {
  const cleanKey = (apiKey || '').trim();
  const resolved = detectEffectiveProvider(provider, baseUrl, cleanKey);

  if (!cleanKey) {
    return { ok: false, message: 'Please enter an API Key.' };
  }
  if (resolved.provider === 'other' && !resolved.baseUrl) {
    return { ok: false, message: 'Please enter a valid HTTPS Provider Base URL.' };
  }

  // Smooth Demo Mode handshake when testing with demo_* placeholder keys
  if (IS_DEMO_MODE && cleanKey.toLowerCase().startsWith('demo')) {
    await new Promise((r) => window.setTimeout(r, 1100));
    return { ok: true, message: 'API Key is working properly!' };
  }

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 16_000);
    let resp: Response;
    const headers = await getAdminAuthHeaders();
    try {
      resp = await fetch('/api/ai-test', {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          provider: resolved.provider,
          baseUrl: resolved.baseUrl,
          apiKey: cleanKey,
        }),
      });
    } finally {
      window.clearTimeout(timer);
    }

    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      message?: string;
      error?: string;
    };

    if (resp.ok && data.ok) {
      return {
        ok: true,
        message: data.message || 'API Key is working properly!',
      };
    }

    return {
      ok: false,
      message: data.error || data.message || 'Invalid API Key or URL',
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, message: 'Connection timed out while testing API Key.' };
    }
    return { ok: false, message: 'Unable to reach AI verification endpoint.' };
  }
}

/**
 * Syncs Master Admin's configured failover key pool to the Express backend runtime
 * so both Admin Upload Scanner and Student Answer Checker seamlessly rotate across
 * Key 1 -> Key 2 -> Key 3 without ever exposing secret keys to students.
 */
export async function syncAiKeysToServer(keys: AiKeyRecord[]): Promise<void> {
  cachedSyncedAiKeys = Array.isArray(keys) ? [...keys] : [];
  try {
    const headers = await getAdminAuthHeaders();
    await fetch('/api/system/sync-ai-keys', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        keys: keys.map((k) => {
          const resolved = detectEffectiveProvider(k.provider, k.baseUrl || '', k.apiKey || '');
          return {
            id: k.id,
            provider: resolved.provider,
            baseUrl: resolved.baseUrl,
            apiKey: k.apiKey,
            status: k.status,
            limitHitDate: k.limitHitDate || '',
          };
        }),
      }),
    });
  } catch {
    // Non-fatal if offline
  }
}

/**
 * Returns the number of currently healthy (non-limit-hit) configured AI API keys,
 * and ensures the backend Express key pool is synced so parallel multi-key workers
 * always dispatch simultaneously to distinct keys (Key 1 & Key 2, or Key 2 & Key 3).
 */
export async function getHealthyAiKeyCount(): Promise<number> {
  try {
    const reg = await loadSystemRegistry();
    const today = todayYMD();
    const healthy = (reg.ai_keys || []).filter(
      (k) =>
        Boolean(k.apiKey?.trim()) &&
        (k.status === 'active' || (k.status === 'limit_hit' && k.limitHitDate !== today))
    );
    if (healthy.length > 0 && navigator.onLine) {
      await syncAiKeysToServer(reg.ai_keys);
    }
    return healthy.length;
  } catch {
    return 1;
  }
}

/**
 * Marks any keys that hit rate-limit / quota during server-side failover as `limit_hit`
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

export interface RouterMetaResponse {
  usedKeyId?: string;
  usedKeyLabel?: string;
  modelUsed?: string;
  switchedFromKeyLabel?: string;
  rateLimitNotice?: string;
  limitHitKeyIds?: string[];
}

// Generous 10-minute maximum safety ceiling (zero premature 90s cutoffs)
const STAGE_FETCH_TIMEOUT_MS = 600_000;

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

  // 1. Gemini response shape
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

  // 2. OpenAI / OpenRouter / Other response shape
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

/**
 * Extracts a real human-readable error message from a JSON body that may carry
 * `{ error: { message: "..." } }` even on HTTP 200 (common on OpenRouter).
 */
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

/**
 * Fallback converter: if a quirky provider returns plain readable text instead of JSON,
 * cleanly splits headings, bullet lists, and paragraphs into structured NoteBlock objects
 * so generation NEVER crashes or leaves blank lines.
 */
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

    // Detect bullet group
    const bulletLines = lines.filter((l) => /^([-•*▪]|\d+[.)])\s+/.test(l));
    if (bulletLines.length >= 2 || (bulletLines.length === lines.length && lines.length > 0)) {
      const items = lines.map((l) => l.replace(/^([-•*▪]|\d+[.)])\s+/, '').trim()).filter(Boolean);
      if (items.length > 0) {
        blocks.push({ type: 'bullets', points: items });
        continue;
      }
    }

    // Detect heading (short single line or starts with #)
    if (lines.length === 1 && (/^#{1,4}\s+/.test(lines[0]) || (lines[0].length <= 85 && lines[0].endsWith(':')))) {
      const text = lines[0].replace(/^#{1,4}\s+/, '').replace(/:$/, '').trim();
      if (text) {
        blocks.push({ type: 'heading', text });
        continue;
      }
    }

    // Check first line as heading + rest as body
    if (lines.length > 1 && (/^#{1,4}\s+/.test(lines[0]) || (lines[0].length <= 75 && lines[0].endsWith(':')))) {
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
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return 'Network Disconnected';
  }
  const raw = (err instanceof Error ? err.message : String(err || '')).trim();
  const lower = raw.toLowerCase();

  // Never show "HTTP 200" as an error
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
    return 'AI Timeout (10 min limit) — Tap Retry';
  }
  if (httpStatus === 401 || httpStatus === 403 || lower.includes('api_key_invalid')) {
    return 'Invalid API Key — Check System & API';
  }
  return (raw || 'AI generation failed — Tap Retry').replace(/\s+/g, ' ').slice(0, 140);
}

async function postAiStage<
  TResponse extends {
    demoFallback?: boolean;
    error?: string;
    rawTextFallback?: string;
    _meta?: RouterMetaResponse;
  },
>(
  endpoint: string,
  payload: Record<string, unknown>,
  timeoutMessage: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; status: number; data: TResponse }> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Network Disconnected');
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) {
      throw new Error('CANCELLED');
    }
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timeoutId = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, STAGE_FETCH_TIMEOUT_MS);

  let response: Response;
  try {
    const headers = await getAdminAuthHeaders();
    const aiKeys = getStatelessAiKeysPayload();
    const requestPayload =
      aiKeys.length > 0 && !('aiKeys' in payload)
        ? { ...payload, aiKeys }
        : payload;
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      signal: controller.signal,
      body: JSON.stringify(requestPayload),
    });
  } catch (err) {
    if (timedOut) {
      throw new Error(timeoutMessage);
    }
    if (signal?.aborted) {
      throw new Error('CANCELLED');
    }
    throw new Error(formatAiErrorMessage(err));
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
  }

  let data: TResponse = {} as TResponse;
  const rawText = await response.text().catch(() => '');
  const trimmed = rawText.trim();

  if (trimmed) {
    try {
      const parsed = safeParseAiJson<Record<string, unknown>>(trimmed);
      // Extract nested `{ error: { message } }` returned with HTTP 200 (e.g., OpenRouter)
      const embeddedErr = extractEmbeddedErrorMessage(parsed);
      if (embeddedErr) {
        data = {
          ...parsed,
          error: embeddedErr,
        } as TResponse;
      } else {
        // Also unwrap raw Gemini/OpenAI envelope if ever returned directly
        const innerText = extractProviderGeneratedText(parsed);
        if (innerText && !('blocks' in parsed) && !('extractedText' in parsed) && !('researchBrief' in parsed) && !('auto_homework' in parsed) && !('questions' in parsed)) {
          try {
            data = safeParseAiJson<TResponse>(innerText);
          } catch {
            data = {
              ...parsed,
              rawTextFallback: innerText,
            } as TResponse;
          }
        } else {
          data = parsed as TResponse;
        }
      }
    } catch {
      // NEVER throw "HTTP 200" as an error!
      if (response.ok) {
        // HTTP 200 with plain readable text -> pass as rawTextFallback so callers can gracefully structure it
        if (!trimmed.startsWith('<!DOCTYPE') && !trimmed.startsWith('<html')) {
          data = { rawTextFallback: trimmed } as TResponse;
        } else {
          data = {
            error: 'AI server returned an HTML page — Tap Retry',
          } as TResponse;
        }
      } else {
        data = {
          error: formatAiErrorMessage(`Server error (${response.status})`, response.status),
        } as TResponse;
      }
    }
  } else if (!response.ok) {
    data = {
      error: formatAiErrorMessage(`Server error (${response.status})`, response.status),
    } as TResponse;
  }

  if (data._meta?.limitHitKeyIds?.length) {
    void markKeysLimitHit(data._meta.limitHitKeyIds);
  }
  if (response.ok && !data.demoFallback && !data.error) {
    void incrementAiDailyCalls();
  }

  return { ok: response.ok && !data.error, status: response.status, data };
}

/**
 * In-Modal Text Source Live Topic Research (1 Focused Call with Gemini Google Search Grounding)
 */
export async function routeResearchTextTopic(params: {
  textPrompt: string;
  className: string;
  subjectName: string;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}) {
  return postAiStage<{
    demoFallback?: boolean;
    error?: string;
    rawTextFallback?: string;
    topicName?: string;
    detectedSubject?: string;
    scopeSummary?: string;
    researchedContent?: string;
    _meta?: RouterMetaResponse;
  }>(
    '/api/ai/research-text-topic',
    {
      textPrompt: params.textPrompt,
      className: params.className,
      subjectName: params.subjectName,
      preferredKeyIndex: params.preferredKeyIndex ?? 0,
    },
    'Research timed out — Please tap Next again',
    params.signal
  );
}

/**
 * API Call #1 (Combined Stage 1 Source Analysis + Stage 2 Topic Research)
 */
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
}) {
  return postAiStage<{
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
    '/api/ai/stage1-scan',
    {
      images: params.images || [],
      urls: params.urls || [],
      texts: params.texts || [],
      sourceLabels: params.sourceLabels || [],
      className: params.className,
      subjectName: params.subjectName,
      topicHint: params.topicHint || '',
      preferredKeyIndex: params.preferredKeyIndex ?? 0,
    },
    'AI Timeout (10 min limit) — Tap Retry',
    params.signal
  );
}

/**
 * API Call #2 (Single-Key Combined Stage 3 — Auto-Homework + Full Study Notes & 2.5D Diagrams in ONE Call)
 */
export async function routeStage3Combined(params: {
  extractedText: string;
  researchBrief?: string;
  topicName: string;
  subjectName: string;
  className: string;
  topicHint?: string;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}) {
  return postAiStage<{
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
    '/api/ai/stage3-combined',
    {
      extractedText: params.extractedText,
      researchBrief: params.researchBrief || '',
      topicName: params.topicName,
      subjectName: params.subjectName,
      className: params.className,
      topicHint: params.topicHint || '',
      preferredKeyIndex: params.preferredKeyIndex ?? 0,
    },
    'AI Timeout (10 min limit) — Tap Retry',
    params.signal
  );
}

/**
 * Stage 2 (25% -> 50%) — Deep NCERT / Bihar Board Concept Research (Key #2, 10-min safety ceiling)
 */
export async function routeStage2Research(params: {
  extractedText: string;
  topicName: string;
  subjectName: string;
  className: string;
  urls?: string[];
  texts?: string[];
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}) {
  return postAiStage<{
    demoFallback?: boolean;
    error?: string;
    rawTextFallback?: string;
    topicName?: string;
    researchBrief?: string;
    _meta?: RouterMetaResponse;
  }>(
    '/api/ai/stage2-research',
    {
      extractedText: params.extractedText,
      topicName: params.topicName,
      subjectName: params.subjectName,
      className: params.className,
      urls: params.urls || [],
      texts: params.texts || [],
      preferredKeyIndex: params.preferredKeyIndex ?? 1,
    },
    'AI Timeout (10 min limit) — Tap Retry',
    params.signal
  );
}

/**
 * Stage 3A (Parallel Worker A, 50% -> 100%) — Rich 6-10 Section Hindi Notes (Key #2, 10-min safety ceiling)
 */
export async function routeStage2Notes(params: {
  extractedText: string;
  researchBrief?: string;
  topicName: string;
  subjectName: string;
  className: string;
  topicHint?: string;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}) {
  return postAiStage<{
    demoFallback?: boolean;
    error?: string;
    rawTextFallback?: string;
    topic_name?: string;
    short_slug?: string;
    blocks?: unknown[];
    raw_flat_text?: string;
    _meta?: RouterMetaResponse;
  }>(
    '/api/ai/stage2-notes',
    {
      extractedText: params.extractedText,
      researchBrief: params.researchBrief || '',
      topicName: params.topicName,
      subjectName: params.subjectName,
      className: params.className,
      topicHint: params.topicHint || '',
      preferredKeyIndex: params.preferredKeyIndex ?? 1,
    },
    'AI Timeout (10 min limit) — Tap Retry',
    params.signal
  );
}

/**
 * Stage 3B (Parallel Worker B, 50% -> 100%) — Deep Conceptual AI Homework (Key #3, runs simultaneously with Worker A!)
 */
export async function routeStage3Homework(params: {
  extractedText?: string;
  researchBrief?: string;
  noteText?: string;
  topicName: string;
  subjectName: string;
  className: string;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}) {
  return postAiStage<{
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
    '/api/ai/stage3-homework',
    {
      extractedText: params.extractedText || '',
      researchBrief: params.researchBrief || '',
      noteText: params.noteText || '',
      topicName: params.topicName,
      subjectName: params.subjectName,
      className: params.className,
      preferredKeyIndex: params.preferredKeyIndex ?? 2,
    },
    'AI Timeout (10 min limit) — Tap Retry',
    params.signal
  );
}

/**
 * Unified AI Router call for Admin Notes Regeneration & legacy scan.
 * Routes through `/api/generate-notes` with server-side Multi-Provider Auto-Failover
 * and 10-minute safety ceiling.
 */
export async function routeGenerateNotes(params: {
  images: Array<{ base64: string; mimeType: string }>;
  className: string;
  subjectName: string;
  topicHint?: string;
  mode: 'scan' | 'regenerate';
  existingNoteText?: string;
  signal?: AbortSignal;
}) {
  return postAiStage<{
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
    '/api/generate-notes',
    {
      images: params.images,
      className: params.className,
      subjectName: params.subjectName,
      topicHint: params.topicHint || '',
      mode: params.mode,
      existingNoteText: params.existingNoteText || '',
    },
    'AI Timeout (10 min limit) — Tap Retry',
    params.signal
  );
}

/**
 * Unified AI Router call for Student Subject Detail Answer Verification.
 * Routes through `/api/verify-answer` with server-side Multi-Provider Auto-Failover.
 */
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
  const headers = await getAdminAuthHeaders();
  const aiKeys = getStatelessAiKeysPayload();
  const response = await fetch('/api/verify-answer', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...params,
      ...(aiKeys.length > 0 ? { aiKeys } : {}),
    }),
  });

  const data = (await response.json().catch(() => ({}))) as {
    isCorrect?: boolean;
    shortReason?: string;
    stepByStepSolution?: string;
    feedback?: string;
    demoFallback?: boolean;
    error?: string;
    _meta?: RouterMetaResponse;
  };

  if (data._meta?.limitHitKeyIds?.length) {
    void markKeysLimitHit(data._meta.limitHitKeyIds);
  }
  if (response.ok && !data.demoFallback && !data.error) {
    void incrementAiDailyCalls();
  }

  return { ok: response.ok, data };
}

/**
 * Unified AI Router call for Test Feed "Create a New Test" 3-Stage Engine:
 * - stage: 'analyze' (Key #1) -> 'research' (Key #2) -> 'questions' (Key #3)
 * Uses server-side Multi-Provider Auto-Failover & 10-minute safety ceiling.
 */
export async function routeGenerateTestStage(params: {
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
}) {
  const defaultIdx = params.stage === 'analyze' ? 0 : params.stage === 'research' ? 1 : 2;
  return postAiStage<{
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
  }>(
    '/api/ai/generate-test-questions',
    {
      stage: params.stage,
      title: params.title,
      subject: params.subject,
      className: params.className,
      description: params.description,
      lesson: params.lesson || '',
      fromClassBook: Boolean(params.fromClassBook),
      totalQuestions: params.totalQuestions,
      sourceTexts: params.sourceTexts || [],
      sourceUrls: params.sourceUrls || [],
      images: params.images || [],
      weakTopics: params.weakTopics || [],
      contextSummary: params.contextSummary || '',
      preferredKeyIndex: params.preferredKeyIndex ?? defaultIdx,
    },
    'AI Timeout (10 min limit) — Tap Retry',
    params.signal
  );
}

/**
 * Rolling Adaptive Background Question Batch Generator (Phase B):
 * Generates the next 1..5 unique MCQs silently while student plays.
 */
export async function routeGenerateTestBatch(params: {
  title: string;
  subject: string;
  className: string;
  sourceContextSummary: string;
  existingStems: string[];
  targetDifficulty: 'easy' | 'medium' | 'hard';
  count: number;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}) {
  return postAiStage<{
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
  }>(
    '/api/ai/generate-test-batch',
    {
      title: params.title,
      subject: params.subject,
      className: params.className,
      sourceContextSummary: params.sourceContextSummary,
      existingStems: params.existingStems,
      targetDifficulty: params.targetDifficulty,
      count: params.count,
      preferredKeyIndex: params.preferredKeyIndex ?? 2,
    },
    'AI Timeout (10 min limit) — Tap Retry',
    params.signal
  );
}

/**
 * Fast Hindi <-> English Word Meaning Dictionary Lookup (Phase B):
 * Tiny ~30-token structured lookup for Test Play long-press popup.
 */
export async function routeLookupWordMeaning(params: {
  word: string;
  contextSentence?: string;
  signal?: AbortSignal;
}) {
  return postAiStage<{
    demoFallback?: boolean;
    error?: string;
    translation?: string;
    meaning?: string;
    _meta?: RouterMetaResponse;
  }>(
    '/api/ai/word-meaning',
    {
      word: params.word,
      contextSentence: params.contextSentence || '',
    },
    'Word lookup timed out',
    params.signal
  );
}

/**
 * Dedicated Lightweight Diagram Blueprint Generator (Stage 3C):
 * ~800-1200 tokens -> returns 1-2 structured `DiagramBlueprint` specs rendered at 60fps.
 */
export async function routeStage3Diagrams(params: {
  extractedText?: string;
  researchBrief?: string;
  topicName: string;
  subjectName: string;
  className: string;
  preferredKeyIndex?: number;
  signal?: AbortSignal;
}) {
  return postAiStage<{
    demoFallback?: boolean;
    error?: string;
    diagrams?: unknown[];
    _meta?: RouterMetaResponse;
  }>(
    '/api/ai/stage3-diagrams',
    {
      extractedText: params.extractedText || '',
      researchBrief: params.researchBrief || '',
      topicName: params.topicName,
      subjectName: params.subjectName,
      className: params.className,
      preferredKeyIndex: params.preferredKeyIndex ?? 0,
    },
    'Diagram crafting timed out',
    params.signal
  );
}


