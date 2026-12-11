import { get, ref, set } from 'firebase/database';
import { HAS_RTDB, IS_DEMO_MODE } from '../config';
import type { AiProviderType, StudentApiKeyRecord } from '../types';
import { realtimeDb } from './firebase';
import { getActiveWriteFirebase } from './firebaseManager';
import { offlineDb } from './offlineDb';
import {
  detectEffectiveProvider,
  runDirectTestBatchWithKeys,
  runDirectTestStageWithKeys,
} from './aiRouter';
import {
  pingDirectAiKey,
  sanitizeApiKey,
  type DirectAiKeyCandidate,
} from './directAiClient';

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
    return raw ? raw.slice(0, 140) : 'Rate limit hit — Tap Resume to continue';
  }
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('unauthorized') ||
    lower.includes('permission_denied')
  ) {
    return raw
      ? raw.slice(0, 140)
      : 'API authentication failed — check your key in Profile → Setting → API Setup';
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return 'AI response timed out — Tap Resume to continue';
  }
  if (lower.includes('failed to fetch') || lower.includes('networkerror')) {
    return 'Network disconnected — Tap Resume when back online';
  }

  if (raw.startsWith('{') || raw.includes('"error"') || raw.includes('"code"')) {
    return 'AI server busy — Tap Resume to continue';
  }

  return (raw || 'Something went wrong — Tap Resume to continue')
    .replace(/\s+/g, ' ')
    .slice(0, 140);
}

/**
 * Sends a tiny 1-token real API ping directly from the browser over HTTPS
 * (supports Gemini, Groq, OpenRouter, and Other HTTPS OpenAI-compatible URLs).
 */
export async function testStudentApiKey(
  provider: AiProviderType,
  baseUrl: string,
  apiKey: string
): Promise<{ ok: boolean; message: string }> {
  const cleanKey = sanitizeApiKey(apiKey);
  const resolved = detectEffectiveProvider(provider, baseUrl, cleanKey);

  if (!cleanKey || cleanKey.length < 6) {
    return { ok: false, message: '✗ API key is too short — paste your full key' };
  }
  if (resolved.provider === 'other' && !resolved.baseUrl) {
    return { ok: false, message: '✗ Enter Provider Base URL first' };
  }

  if (IS_DEMO_MODE && cleanKey.toLowerCase().startsWith('demo')) {
    await new Promise((r) => window.setTimeout(r, 700));
    return { ok: true, message: '✓ Connected! This API key is working' };
  }

  const ping = await pingDirectAiKey(resolved.provider, resolved.baseUrl, cleanKey);
  if (ping.ok) {
    return { ok: true, message: '✓ Connected! This API key is working' };
  }
  return { ok: false, message: `✗ ${ping.message}` };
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

function toStudentDirectCandidates(keys: StudentApiKeyRecord[]): DirectAiKeyCandidate[] {
  return keys
    .map((k, idx) => {
      const cleanKey = sanitizeApiKey(k.apiKey || '');
      if (!cleanKey) return null;
      const resolved = detectEffectiveProvider(k.provider, k.baseUrl || '', cleanKey);
      return {
        id: k.id,
        provider: resolved.provider,
        baseUrl: resolved.baseUrl,
        apiKey: cleanKey,
        status: 'active' as const,
        limitHitDate: '',
        displayLabel: `Key ${idx + 1}`,
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);
}

async function applyStudentKeyMetaUpdates(
  ok: boolean,
  meta?: { usedKeyId?: string; limitHitKeyIds?: string[] }
): Promise<void> {
  if (Array.isArray(meta?.limitHitKeyIds) && meta.limitHitKeyIds.length > 0) {
    await Promise.all(
      meta.limitHitKeyIds.map((id) => offlineDb.markStudentApiKeyCooldown(id))
    );
  }
  if (ok && meta?.usedKeyId) {
    void offlineDb.markStudentApiKeyReady(meta.usedKeyId);
  }
}

/**
 * Student BYOK Stage Runner for Create Test ("Check Resources"):
 * Strictly uses ONLY the logged-in student's OWN keys from IndexedDB `student_api_keys`
 * directly over browser HTTPS (NEVER drains Admin keys!).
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
  if (
    IS_DEMO_MODE &&
    keysToTry.length > 0 &&
    keysToTry.every((k) => k.apiKey.trim().toLowerCase().startsWith('demo'))
  ) {
    return {
      ok: true,
      status: 200,
      data: { demoFallback: true as const },
    };
  }

  const defaultIdx = params.stage === 'analyze' ? 0 : params.stage === 'research' ? 1 : 2;
  const result = await runDirectTestStageWithKeys(
    { ...params, preferredKeyIndex: params.preferredKeyIndex ?? defaultIdx },
    toStudentDirectCandidates(keysToTry),
    true
  );

  await applyStudentKeyMetaUpdates(result.ok, result.data._meta);
  return result;
}

/**
 * Student BYOK Rolling Adaptive Batch Generator for Test Play:
 * Strictly uses ONLY the student's OWN keys from IndexedDB `student_api_keys`
 * directly over browser HTTPS (NEVER drains Admin keys!).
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
    throw new Error(
      'Add your free API key in Profile → Setting → API Setup to generate more questions'
    );
  }

  const keysToTry = healthyKeys.length > 0 ? healthyKeys : allKeys;
  if (
    IS_DEMO_MODE &&
    keysToTry.length > 0 &&
    keysToTry.every((k) => k.apiKey.trim().toLowerCase().startsWith('demo'))
  ) {
    return {
      ok: true,
      status: 200,
      data: { demoFallback: true as const },
    };
  }

  const result = await runDirectTestBatchWithKeys(
    { ...params, preferredKeyIndex: params.preferredKeyIndex ?? 0 },
    toStudentDirectCandidates(keysToTry),
    true
  );

  await applyStudentKeyMetaUpdates(result.ok, result.data._meta);
  return result;
}
