import { get, ref, set } from 'firebase/database';
import { HAS_RTDB, IS_DEMO_MODE } from '../config';
import type { AiProviderType, StudentApiKeyRecord } from '../types';
import { realtimeDb } from './firebase';
import { getActiveWriteFirebase } from './firebaseManager';
import { offlineDb } from './offlineDb';
import { detectEffectiveProvider, safeParseAiJson } from './aiRouter';

export const MAX_DAILY_TESTS_PER_STUDENT = 3;

export function getTodayYYYYMMDD(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

export function maskStudentApiKey(rawKey: string): string {
  const k = (rawKey || '').trim();
  if (k.length <= 8) return `${k.slice(0, 2)}••••${k.slice(-2)}`;
  return `${k.slice(0, 4)}••••${k.slice(-4)}`;
}

/**
 * Maps ANY AI / HTTP / raw JSON error into a crisp, friendly 1-line student message.
 * STRICTLY NEVER exposes raw JSON like {"error":{"code":503...}} on screen!
 */
export function formatCleanStudentAiError(err: unknown, httpStatus?: number): string {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return 'Network disconnected — Tap Resume when back online';
  }
  const raw = (err instanceof Error ? err.message : String(err || '')).trim();
  const lower = raw.toLowerCase();

  if (
    httpStatus === 503 ||
    lower.includes('503') ||
    lower.includes('unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('high demand')
  ) {
    return 'AI server busy (503) — Tap Resume to continue';
  }
  if (
    httpStatus === 429 ||
    lower.includes('429') ||
    lower.includes('quota') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted')
  ) {
    return 'Rate limit hit — Tap Resume to continue';
  }
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('invalid api key') ||
    lower.includes('unauthorized') ||
    lower.includes('permission_denied')
  ) {
    return 'Invalid API key — check your key in Profile → Setting → API Setup';
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return 'AI response timed out — Tap Resume to continue';
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror')) {
    return 'Network disconnected — Tap Resume when back online';
  }

  // Strip any accidental JSON braces/payloads completely
  if (raw.startsWith('{') || raw.includes('"error"') || raw.includes('"code"')) {
    return 'AI server busy — Tap Resume to continue';
  }

  return (raw || 'Something went wrong — Tap Resume to continue')
    .replace(/\s+/g, ' ')
    .slice(0, 120);
}

/**
 * Sends a tiny 1-token real API ping via `/api/student/ai-test`
 * (supports Gemini, OpenRouter, and Other HTTPS OpenAI-compatible URLs).
 */
export async function testStudentApiKey(
  provider: AiProviderType,
  baseUrl: string,
  apiKey: string
): Promise<{ ok: boolean; message: string }> {
  const cleanKey = (apiKey || '').trim();
  const resolved = detectEffectiveProvider(provider, baseUrl, cleanKey);

  if (!cleanKey || cleanKey.length < 6) {
    return { ok: false, message: '✗ Invalid API key or URL' };
  }
  if (resolved.provider === 'other' && !resolved.baseUrl) {
    return { ok: false, message: '✗ Enter Provider Base URL first' };
  }

  // Seamless Demo Mode test key support when user tries `demo...` in Demo Mode
  if (IS_DEMO_MODE && cleanKey.toLowerCase().startsWith('demo')) {
    await new Promise((r) => window.setTimeout(r, 700));
    return { ok: true, message: '✓ Connected! This API key is working' };
  }

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 16_000);
    let resp: Response;
    try {
      resp = await fetch('/api/student/ai-test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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
      return { ok: true, message: '✓ Connected! This API key is working' };
    }

    const errMsg = data.error || data.message || '';
    if (errMsg && !errMsg.startsWith('{') && !errMsg.includes('"code"')) {
      return { ok: false, message: `✗ ${errMsg.slice(0, 90)}` };
    }
    return { ok: false, message: '✗ Invalid API key or URL' };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, message: '✗ Connection timed out while testing key' };
    }
    return { ok: false, message: '✗ Invalid API key or URL' };
  }
}

/**
 * Checks student's daily test creation count for today (YYYYMMDD).
 * Synced across IndexedDB `daily_test_creates` + 1-time RTDB `test_daily_quota/{uid}/{date}`
 * (0 Firestore reads, 0 persistent listeners!).
 */
export async function getStudentDailyTestCreateCount(uid: string): Promise<number> {
  const today = getTodayYYYYMMDD();
  const localCount = await offlineDb.getDailyTestCreateCount(uid, today);

  if (IS_DEMO_MODE || !HAS_RTDB || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return localCount;
  }

  try {
    const active = getActiveWriteFirebase();
    const targetRtdb = active.rtdb || realtimeDb;
    if (!targetRtdb) return localCount;

    const snap = await get(ref(targetRtdb, `test_daily_quota/${uid}/${today}`));
    if (snap.exists()) {
      const remoteCount = Math.max(0, Number(snap.val()) || 0);
      const merged = Math.max(localCount, remoteCount);
      if (merged !== localCount) {
        await offlineDb.setDailyTestCreateCount(uid, today, merged);
      }
      return merged;
    }
  } catch {
    // Offline/network fallback to local count
  }

  return localCount;
}

/**
 * Increments student's daily created-test count (+1) ONLY when Stage 3 completes & publishes.
 */
export async function incrementStudentDailyTestCreateCount(uid: string): Promise<number> {
  const today = getTodayYYYYMMDD();
  const current = await getStudentDailyTestCreateCount(uid);
  const next = current + 1;

  await offlineDb.setDailyTestCreateCount(uid, today, next);

  if (!IS_DEMO_MODE && HAS_RTDB && (typeof navigator === 'undefined' || navigator.onLine)) {
    try {
      const active = getActiveWriteFirebase();
      const targetRtdb = active.rtdb || realtimeDb;
      if (targetRtdb) {
        await set(ref(targetRtdb, `test_daily_quota/${uid}/${today}`), next);
      }
    } catch {
      // Non-fatal; local quota is already persisted
    }
  }

  return next;
}

/**
 * Returns student's saved BYOK keys ordered with healthy ('ready') keys first.
 */
export async function getOrderedStudentApiKeys(): Promise<{
  allKeys: StudentApiKeyRecord[];
  healthyKeys: StudentApiKeyRecord[];
}> {
  const allKeys = await offlineDb.getStudentApiKeys();
  const healthyKeys = allKeys.filter((k) => k.status === 'ready');
  return { allKeys, healthyKeys };
}

function serializeKeysForServer(
  keys: StudentApiKeyRecord[],
  preferredKeyIndex = 0
): Array<{ id: string; provider: AiProviderType; baseUrl: string; apiKey: string }> {
  if (keys.length === 0) return [];
  const start = Math.max(0, Math.floor(preferredKeyIndex)) % keys.length;
  const rotated = [...keys.slice(start), ...keys.slice(0, start)];
  return rotated.map((k) => {
    const resolved = detectEffectiveProvider(k.provider, k.baseUrl || '', k.apiKey || '');
    return {
      id: k.id,
      provider: resolved.provider,
      baseUrl: resolved.baseUrl,
      apiKey: k.apiKey,
    };
  });
}

async function postStudentAi<
  TResponse extends {
    demoFallback?: boolean;
    error?: string;
    _meta?: { usedKeyId?: string; limitHitKeyIds?: string[]; usedFallbackModel?: string };
  },
>(
  endpoint: string,
  payload: Record<string, unknown>,
  keys: StudentApiKeyRecord[],
  preferredKeyIndex: number,
  signal?: AbortSignal
): Promise<{ ok: boolean; status: number; data: TResponse }> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    throw new Error('Network disconnected — Tap Resume when back online');
  }

  // If student saved a Demo Mode test key (`demo...`) while in Demo Mode, return clean demoFallback
  if (
    IS_DEMO_MODE &&
    keys.length > 0 &&
    keys.every((k) => k.apiKey.trim().toLowerCase().startsWith('demo'))
  ) {
    return {
      ok: true,
      status: 200,
      data: { demoFallback: true } as TResponse,
    };
  }

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) throw new Error('CANCELLED');
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const timeoutId = window.setTimeout(() => controller.abort(), 300_000);

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        ...payload,
        requireStudentKeys: true,
        studentKeys: serializeKeysForServer(keys, preferredKeyIndex),
      }),
    });
  } catch (err) {
    if (signal?.aborted) throw new Error('CANCELLED');
    throw new Error(formatCleanStudentAiError(err));
  } finally {
    window.clearTimeout(timeoutId);
    signal?.removeEventListener('abort', onExternalAbort);
  }

  let data: TResponse = {} as TResponse;
  try {
    const rawText = await response.text();
    if (rawText.trim()) {
      data = safeParseAiJson<TResponse>(rawText);
    }
  } catch {
    data = { error: formatCleanStudentAiError(`HTTP ${response.status}`, response.status) } as TResponse;
  }

  // Mark any rate-limited (429) student keys as 'cooldown' in local IndexedDB
  if (Array.isArray(data._meta?.limitHitKeyIds) && data._meta!.limitHitKeyIds.length > 0) {
    await Promise.all(
      data._meta!.limitHitKeyIds.map((id) => offlineDb.markStudentApiKeyCooldown(id))
    );
  }
  if (response.ok && data._meta?.usedKeyId) {
    void offlineDb.markStudentApiKeyReady(data._meta.usedKeyId);
  }

  return { ok: response.ok, status: response.status, data };
}

/**
 * Student BYOK Stage Runner for Create Test ("Check Resources"):
 * Strictly uses ONLY the logged-in student's OWN keys from IndexedDB `student_api_keys`
 * (NEVER drains Admin keys!).
 */
export async function studentRouteGenerateTestStage(params: {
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
  const { allKeys, healthyKeys } = await getOrderedStudentApiKeys();
  if (allKeys.length === 0) {
    throw new Error('Add your free API key first in Profile → Setting → API Setup');
  }

  const keysToTry = healthyKeys.length > 0 ? healthyKeys : allKeys;
  const defaultIdx = params.stage === 'analyze' ? 0 : params.stage === 'research' ? 1 : 2;

  return postStudentAi<{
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
    _meta?: { usedKeyId?: string; limitHitKeyIds?: string[]; usedFallbackModel?: string };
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
    },
    keysToTry,
    params.preferredKeyIndex ?? defaultIdx,
    params.signal
  );
}

/**
 * Student BYOK Rolling Adaptive Batch Generator for Test Play:
 * Strictly uses ONLY the student's OWN keys from IndexedDB `student_api_keys`
 * (NEVER drains Admin keys!).
 */
export async function studentRouteGenerateTestBatch(params: {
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
  const { allKeys, healthyKeys } = await getOrderedStudentApiKeys();
  if (allKeys.length === 0) {
    throw new Error('Add your free API key in Profile → Setting → API Setup to generate more questions');
  }

  const keysToTry = healthyKeys.length > 0 ? healthyKeys : allKeys;

  return postStudentAi<{
    demoFallback?: boolean;
    error?: string;
    questions?: Array<{
      questionText?: string;
      options?: string[];
      correctIndex?: number;
      difficulty?: string;
      explanation?: string;
    }>;
    _meta?: { usedKeyId?: string; limitHitKeyIds?: string[]; usedFallbackModel?: string };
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
    },
    keysToTry,
    params.preferredKeyIndex ?? 0,
    params.signal
  );
}
