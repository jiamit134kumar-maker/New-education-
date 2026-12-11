import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  buildDedicatedDiagramBlueprintPrompt,
  buildFlatTagNotesPrompt,
} from './src/lib/notePrompts';
import {
  countSubstantiveNoteBlocks,
  MIN_SUBSTANTIVE_NOTE_BLOCKS,
  parseDefensiveNotePayload,
  sanitizeDiagramBlueprint,
  scrubRepetitionLoop,
} from './src/lib/noteParser';
import {
  extractYouTubeVideoId,
  formatLectureContextForPrompt,
} from './src/lib/urlMetadataExtractor';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MASTER_ADMIN_EMAIL = (
  process.env.VITE_ADMIN_EMAIL || 'jiamit134kumar@gmail.com'
).toLowerCase();

let FIREBASE_WEB_API_KEY = process.env.VITE_FIREBASE_API_KEY || '';
if (!FIREBASE_WEB_API_KEY) {
  const candidateConfigPaths = [
    path.join(__dirname, 'firebase-applet-config.json'),
    path.join(process.cwd(), 'firebase-applet-config.json'),
  ];
  for (const cfgPath of candidateConfigPaths) {
    try {
      if (!fs.existsSync(cfgPath)) continue;
      const rawCfg = fs.readFileSync(cfgPath, 'utf8');
      const parsedCfg = JSON.parse(rawCfg) as { apiKey?: string };
      if (parsedCfg.apiKey && !parsedCfg.apiKey.startsWith('YOUR_')) {
        FIREBASE_WEB_API_KEY = parsedCfg.apiKey;
        break;
      }
    } catch {
      // Try next fallback path or run in Demo Mode
    }
  }
}

async function verifyMasterAdminRequest(req: express.Request): Promise<boolean> {
  // In Demo Mode (no Firebase web API key configured), enforce same-origin request
  if (!FIREBASE_WEB_API_KEY) {
    const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toString().split(',')[0].trim();
    const origin = (req.headers.origin || '').toString();
    if (!origin) return true;
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }

  const authHeader = (req.headers.authorization || '').toString();
  if (!authHeader.startsWith('Bearer ')) return false;
  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length > 4096) return false;

  try {
    const resp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
      }
    );
    if (!resp.ok) return false;
    const data = (await resp.json()) as {
      users?: Array<{ email?: string; emailVerified?: boolean }>;
    };
    const user = data.users?.[0];
    return Boolean(
      user?.emailVerified &&
        typeof user.email === 'string' &&
        user.email.toLowerCase() === MASTER_ADMIN_EMAIL
    );
  } catch {
    return false;
  }
}

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '8mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

// =========================================================================
// MULTI-PROVIDER AI FAILOVER RUNTIME POOL & SSRF-SAFE URL VALIDATION
// =========================================================================
const GROQ_CHAT_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const OPENROUTER_CHAT_ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';

type ServerAiProvider = 'gemini' | 'groq' | 'openrouter' | 'other';

interface ServerAiKeyEntry {
  id: string;
  provider: ServerAiProvider;
  baseUrl: string;
  apiKey: string;
  status: 'active' | 'limit_hit';
  limitHitDate: string;
  cooldownUntil?: number;
  displayLabel?: string;
}

function normalizeServerProvider(
  rawProvider: unknown,
  rawBaseUrl: string,
  rawApiKey: string
): { provider: ServerAiProvider; baseUrl: string } {
  const key = (rawApiKey || '').trim();
  const url = (rawBaseUrl || '').trim();
  const lowerUrl = url.toLowerCase();

  if (rawProvider === 'groq' || key.startsWith('gsk_') || lowerUrl.includes('api.groq.com')) {
    return { provider: 'groq', baseUrl: GROQ_CHAT_ENDPOINT };
  }
  if (rawProvider === 'openrouter' || key.startsWith('sk-or-')) {
    return { provider: 'openrouter', baseUrl: '' };
  }
  if (rawProvider === 'other') {
    return { provider: 'other', baseUrl: url };
  }
  return { provider: 'gemini', baseUrl: '' };
}

function resolveOpenAiEndpoint(provider: Exclude<ServerAiProvider, 'gemini'>, baseUrl: string): string {
  if (provider === 'groq') return GROQ_CHAT_ENDPOINT;
  if (provider === 'openrouter') return OPENROUTER_CHAT_ENDPOINT;
  return baseUrl;
}

let serverAiKeyPool: ServerAiKeyEntry[] = [];

function serverTodayYMD(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * SSRF Guard for user-configured custom OpenAI-compatible provider URLs:
 * - Strictly HTTPS only
 * - Blocks loopback, localhost, link-local metadata, IPv6/IPv4 literals & RFC1918 ranges
 */
function validateExternalAiBaseUrl(rawUrl: string): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed || trimmed.length > 512) {
    return { ok: false, error: 'Provider Base URL is required.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid Provider Base URL format.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Provider Base URL must use https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Credentials inside URL are not allowed.' };
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    !host.includes('.') ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host.startsWith('[')
  ) {
    return { ok: false, error: 'Private or local hostnames are not permitted.' };
  }

  // Block raw IPv4 addresses (including 127.x, 10.x, 172.16-31.x, 192.168.x, 169.254.x)
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    return { ok: false, error: 'Direct IP addresses are not permitted; use a public HTTPS domain.' };
  }

  return { ok: true, url: parsed.toString() };
}

function isFailoverTriggerError(err: unknown, httpStatus?: number): boolean {
  if (httpStatus && [401, 402, 403, 429, 500, 502, 503, 504].includes(httpStatus)) {
    return true;
  }
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('resource_exhausted') ||
    msg.includes('limit') ||
    msg.includes('api_key_invalid') ||
    msg.includes('permission_denied') ||
    msg.includes('unauthorized') ||
    msg.includes('401') ||
    msg.includes('403')
  );
}

function is503HighDemandError(err: unknown, httpStatus?: number): boolean {
  if (httpStatus === 503 || httpStatus === 502) return true;
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('high demand')
  );
}

function is404ModelNotFoundError(err: unknown, httpStatus?: number): boolean {
  if (httpStatus === 404) return true;
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return msg.includes('404') || msg.includes('not_found') || msg.includes('is not found');
}

function is429RateLimitError(err: unknown, httpStatus?: number): boolean {
  if (httpStatus === 429) return true;
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('429') ||
    msg.includes('quota') ||
    msg.includes('rate limit') ||
    msg.includes('resource_exhausted')
  );
}

function formatServerAiError(err: unknown, httpStatus?: number): string {
  const raw = (err instanceof Error ? err.message : String(err || '')).trim();
  const lower = raw.toLowerCase();
  if (raw === 'AI_TIMEOUT' || lower.includes('timed out') || lower.includes('timeout')) {
    return 'AI response timed out — Tap Resume to continue';
  }
  if (is503HighDemandError(err, httpStatus)) {
    return 'AI server busy (503) — Tap Resume to continue';
  }
  if (is429RateLimitError(err, httpStatus)) {
    if (lower.includes('groq') || lower.includes('tokens per minute') || lower.includes('tpm')) {
      return 'Groq 429 TPM limit — wait 10s & Tap Retry';
    }
    return 'Rate limit hit (429) — Tap Resume to continue';
  }
  if (
    httpStatus === 401 ||
    httpStatus === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('unauthorized') ||
    lower.includes('permission_denied')
  ) {
    return 'Invalid API Key — Check your API Setup';
  }
  if (lower.includes('enotfound') || lower.includes('econnreset') || lower.includes('fetch failed')) {
    return 'Network Disconnected — Tap Resume when back online';
  }
  if (raw.startsWith('{') || raw.includes('"error"') || raw.includes('"code"')) {
    return 'AI server temporarily unavailable — Tap Resume to continue';
  }
  return (raw || 'AI generation failed — Tap Resume to continue').replace(/\s+/g, ' ').slice(0, 140);
}

function sanitizeEphemeralStudentKeys(rawKeys: unknown): ServerAiKeyEntry[] {
  if (!Array.isArray(rawKeys)) return [];
  const out: ServerAiKeyEntry[] = [];
  for (const raw of rawKeys.slice(0, 12)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const apiKey = typeof item.apiKey === 'string' ? item.apiKey.trim() : '';
    const id = typeof item.id === 'string' ? item.id.trim().slice(0, 64) : `stu_${out.length}`;
    const rawBaseUrl = typeof item.baseUrl === 'string' ? item.baseUrl.trim().slice(0, 512) : '';
    if (!apiKey || apiKey.length < 6) continue;
    const resolved = normalizeServerProvider(item.provider, rawBaseUrl, apiKey);
    if (resolved.provider === 'other') {
      const check = validateExternalAiBaseUrl(resolved.baseUrl);
      if (!check.ok) continue;
      out.push({ id, provider: 'other', baseUrl: check.url, apiKey, status: 'active', limitHitDate: '' });
    } else {
      out.push({
        id,
        provider: resolved.provider,
        baseUrl: resolved.baseUrl,
        apiKey,
        status: 'active',
        limitHitDate: '',
      });
    }
  }
  return out;
}

function sanitizeRequestAiKeys(rawKeys: unknown): ServerAiKeyEntry[] {
  if (!Array.isArray(rawKeys)) return [];
  const out: ServerAiKeyEntry[] = [];
  for (const raw of rawKeys.slice(0, 20)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const apiKey = typeof item.apiKey === 'string' ? item.apiKey.trim() : '';
    const id =
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim().slice(0, 64)
        : `req_${out.length}`;
    const rawBaseUrl = typeof item.baseUrl === 'string' ? item.baseUrl.trim().slice(0, 512) : '';
    if (!apiKey || apiKey.length < 6) continue;
    const resolved = normalizeServerProvider(item.provider, rawBaseUrl, apiKey);
    if (resolved.provider === 'other') {
      const check = validateExternalAiBaseUrl(resolved.baseUrl);
      if (!check.ok) continue;
      out.push({
        id,
        provider: 'other',
        baseUrl: check.url,
        apiKey,
        status: item.status === 'limit_hit' ? 'limit_hit' : 'active',
        limitHitDate: typeof item.limitHitDate === 'string' ? item.limitHitDate : '',
      });
    } else {
      out.push({
        id,
        provider: resolved.provider,
        baseUrl: resolved.baseUrl,
        apiKey,
        status: item.status === 'limit_hit' ? 'limit_hit' : 'active',
        limitHitDate: typeof item.limitHitDate === 'string' ? item.limitHitDate : '',
      });
    }
  }
  return out;
}

function isDailyQuotaExhaustedError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('per day') ||
    msg.includes('daily') ||
    msg.includes('rpd') ||
    msg.includes('billing') ||
    msg.includes('exceeded your current quota') ||
    msg.includes('free_tier_requests')
  );
}

function isAuthKeyInvalidError(err: unknown, httpStatus?: number): boolean {
  if (httpStatus === 401 || httpStatus === 403) return true;
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return (
    msg.includes('api_key_invalid') ||
    msg.includes('invalid api key') ||
    msg.includes('permission_denied') ||
    msg.includes('unauthorized')
  );
}

/**
 * Smart 429 / 503 High-Demand & Model Fallback Wrapper for Gemini:
 * 1. For user-added personal BYOK keys: starts with 'gemini-2.5-flash', then falls back to 'gemini-2.5-flash-lite'
 *    (higher free RPM/RPD quota) on 429, 503, or 404.
 * 2. For built-in env key: starts with 'gemini-4-hydrogen', then falls back to 'gemini-2.5-flash' -> 'gemini-2.5-flash-lite'.
 * 3. Automatically strips unsupported config fields per model (temperature on gemini-4-*, thinkingConfig on 2.5-flash-lite).
 */
async function callGeminiWithSmart503Fallback(params: {
  apiKey: string;
  contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'];
  config?: Parameters<GoogleGenAI['models']['generateContent']>[0]['config'];
  timeoutMs: number;
  isEnvKey?: boolean;
}): Promise<{ text: string; modelUsed: string }> {
  const ai = new GoogleGenAI({
    apiKey: params.apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  const runOnce = async (model: string, remainingMs: number) => {
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => reject(new Error('AI_TIMEOUT')), Math.max(1500, remainingMs));
    });
    let effectiveConfig = params.config ? { ...params.config } : undefined;
    if (effectiveConfig) {
      if (model.startsWith('gemini-4-') && 'temperature' in effectiveConfig) {
        delete (effectiveConfig as Record<string, unknown>).temperature;
      }
      if (
        (model === 'gemini-2.5-flash-lite' || model === 'gemini-2.5-flash') &&
        'thinkingConfig' in effectiveConfig
      ) {
        delete (effectiveConfig as Record<string, unknown>).thinkingConfig;
      }
    }
    try {
      const response = await Promise.race([
        ai.models.generateContent({
          model,
          contents: params.contents,
          ...(effectiveConfig ? { config: effectiveConfig } : {}),
        }),
        timeoutPromise,
      ]);
      return (response.text ?? '').trim();
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  };

  const deadline = Date.now() + params.timeoutMs;
  const modelsToTry = params.isEnvKey
    ? ['gemini-4-hydrogen', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']
    : ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-4-hydrogen'];
  let lastErr: unknown = null;

  for (let i = 0; i < modelsToTry.length; i++) {
    const model = modelsToTry[i];
    const remaining = deadline - Date.now();
    if (remaining <= 1000) throw new Error('AI_TIMEOUT');

    try {
      const text = await runOnce(model, remaining);
      return { text, modelUsed: model };
    } catch (err) {
      lastErr = err;
      const status =
        (err as { status?: number; httpStatus?: number })?.status ??
        (err as { httpStatus?: number })?.httpStatus;

      // On primary model 503 high-demand spike -> brief 2s wait & retry once before falling back
      if (i === 0 && is503HighDemandError(err, status) && deadline - Date.now() > 4000) {
        await new Promise((r) => setTimeout(r, 2000));
        try {
          const retryText = await runOnce(model, deadline - Date.now());
          return { text: retryText, modelUsed: model };
        } catch (retryErr) {
          lastErr = retryErr;
          continue;
        }
      }

      // If 503, 404 model unavailable, OR 429 rate-limit -> fall back to higher-quota flash-lite model on the same key!
      if (
        is503HighDemandError(err, status) ||
        is404ModelNotFoundError(err, status) ||
        is429RateLimitError(err, status)
      ) {
        continue;
      }

      // For 401 / 403 / timeout / invalid arg -> bubble up immediately so caller can rotate keys
      throw err;
    }
  }

  throw lastErr || new Error('AI server busy (503) — Tap Resume to continue');
}

/**
 * Bulletproof AI JSON extractor & parser:
 * - Strips BOM, control chars, and markdown code fences
 * - Finds the first balanced outer JSON object or array (respecting string escapes)
 * - Removes stray trailing commas before } or ]
 */
function safeParseAiJson(raw: string): Record<string, unknown> {
  const stripped = (raw || '')
    .replace(/^\uFEFF/, '')
    .replace(/```(?:json)?/gi, '')
    .replace(/```/g, '')
    .trim();

  const tryParse = (candidate: string): Record<string, unknown> | null => {
    const cleaned = candidate
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
    try {
      const parsed = JSON.parse(cleaned) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
      if (Array.isArray(parsed)) {
        return { items: parsed };
      }
      return null;
    } catch {
      return null;
    }
  };

  const direct = tryParse(stripped);
  if (direct) return direct;

  // Balanced brace/bracket extraction ignoring characters inside JSON strings
  const firstObj = stripped.indexOf('{');
  const firstArr = stripped.indexOf('[');
  let start = -1;
  let openChar = '{';
  let closeChar = '}';
  if (firstObj >= 0 && (firstArr < 0 || firstObj < firstArr)) {
    start = firstObj;
    openChar = '{';
    closeChar = '}';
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
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === openChar) {
        depth++;
      } else if (ch === closeChar) {
        depth--;
        if (depth === 0) {
          const slice = stripped.slice(start, i + 1);
          const extracted = tryParse(slice);
          if (extracted) return extracted;
          break;
        }
      }
    }

    // Fallback to outer lastIndexOf slice
    const lastEnd = stripped.lastIndexOf(closeChar);
    if (lastEnd > start) {
      const fallback = tryParse(stripped.slice(start, lastEnd + 1));
      if (fallback) return fallback;
    }
  }

  throw new Error('Invalid AI JSON response — Tap Retry');
}

function extractJsonObject(raw: string): Record<string, unknown> {
  return safeParseAiJson(raw);
}

function getOrderedCandidateKeys(
  preferredKeyIndex = 0,
  options?: { preferVision?: boolean; requestKeys?: unknown }
): ServerAiKeyEntry[] {
  const today = serverTodayYMD();
  const now = Date.now();
  const healthyUserKeys: ServerAiKeyEntry[] = [];
  const coolingUserKeys: ServerAiKeyEntry[] = [];

  // Stateless cold-start safety: prefer request-supplied keys first, then merge synced in-memory pool
  const requestPool = sanitizeRequestAiKeys(options?.requestKeys);
  const mergedPool: ServerAiKeyEntry[] = [];
  const seenApiKeys = new Set<string>();

  for (const key of requestPool) {
    const trimmed = key.apiKey.trim();
    if (!trimmed || seenApiKeys.has(trimmed)) continue;
    seenApiKeys.add(trimmed);
    mergedPool.push(key);
  }
  for (const key of serverAiKeyPool) {
    const trimmed = key.apiKey.trim();
    if (!trimmed || seenApiKeys.has(trimmed)) continue;
    seenApiKeys.add(trimmed);
    mergedPool.push(key);
  }

  mergedPool.forEach((key, poolIdx) => {
    // Reset stale limit_hit from previous calendar days
    if (key.status === 'limit_hit' && key.limitHitDate !== today) {
      key.status = 'active';
      key.limitHitDate = '';
      key.cooldownUntil = 0;
    }
    key.displayLabel = `Key ${poolIdx + 1}`;
    if (key.status === 'active' && key.apiKey.trim()) {
      if (key.cooldownUntil && key.cooldownUntil > now) {
        coolingUserKeys.push(key);
      } else {
        healthyUserKeys.push(key);
      }
    }
  });

  const rotateList = (list: ServerAiKeyEntry[]): ServerAiKeyEntry[] => {
    if (list.length <= 1) return list;
    const startIdx = Math.max(0, Math.floor(preferredKeyIndex)) % list.length;
    return [...list.slice(startIdx), ...list.slice(0, startIdx)];
  };

  let orderedHealthy = rotateList(healthyUserKeys);
  if (options?.preferVision && orderedHealthy.length > 1) {
    // Prefer vision-native Gemini keys first when multimodal photos are attached
    const visionFirst = orderedHealthy.filter((k) => k.provider === 'gemini');
    const rest = orderedHealthy.filter((k) => k.provider !== 'gemini');
    orderedHealthy = [...visionFirst, ...rest];
  }

  const candidates: ServerAiKeyEntry[] = [...orderedHealthy, ...rotateList(coolingUserKeys)];

  const envGeminiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (envGeminiKey && envGeminiKey !== 'MY_GEMINI_API_KEY' && !seenApiKeys.has(envGeminiKey)) {
    candidates.push({
      id: '__env_gemini__',
      provider: 'gemini',
      baseUrl: '',
      apiKey: envGeminiKey,
      status: 'active',
      limitHitDate: '',
      displayLabel: mergedPool.length > 0 ? 'Backup Key' : 'Key 1',
    });
  }

  return candidates;
}

interface QuotaResilienceResult<T> {
  value: T;
  usedKeyId: string;
  usedKeyLabel: string;
  modelUsed: string;
  switchedFromKeyLabel?: string;
  rateLimitNotice?: string;
  limitHitKeyIds: string[];
}

/**
 * Ultra-Resilient Multi-Key & Backoff Executor:
 * - Tries all ordered healthy keys first (Gemini, OpenRouter, Groq/Other)
 * - On transient 429/503: places key on 65s cooldown (NOT day-long lock) and switches immediately to next healthy key
 * - On daily quota exhaustion or invalid auth: marks key limit_hit for today
 * - If all keys hit transient 429/503: performs up to 2 automatic retries with exponential backoff (3.5s -> 7s)
 */
async function runWithQuotaResilience<T>(params: {
  candidates: ServerAiKeyEntry[];
  deadlineMs: number;
  executor: (
    candidate: ServerAiKeyEntry,
    remainingMs: number
  ) => Promise<{ value: T; modelUsed?: string }>;
}): Promise<QuotaResilienceResult<T>> {
  const backoffDelaysMs = [3500, 7000];
  const limitHitKeyIds: string[] = [];
  let switchedFromKeyLabel: string | undefined;
  let rateLimitNotice: string | undefined;
  let lastError: unknown = null;

  for (let round = 0; round <= backoffDelaysMs.length; round++) {
    let sawTransient = false;

    for (const candidate of params.candidates) {
      const remainingMs = params.deadlineMs - Date.now();
      if (remainingMs <= 1000) {
        throw new Error('AI_TIMEOUT');
      }
      // Skip keys that were explicitly invalidated during an earlier round
      if (candidate.id !== '__env_gemini__' && candidate.status === 'limit_hit') {
        continue;
      }

      try {
        const { value, modelUsed } = await params.executor(candidate, remainingMs);
        const usedKeyLabel = candidate.displayLabel || 'Key 1';
        if (switchedFromKeyLabel && switchedFromKeyLabel !== usedKeyLabel) {
          rateLimitNotice = `Rate limit hit on ${switchedFromKeyLabel} — Switched to ${usedKeyLabel}`;
        }
        return {
          value,
          usedKeyId: candidate.id,
          usedKeyLabel,
          modelUsed: modelUsed || '',
          switchedFromKeyLabel,
          rateLimitNotice,
          limitHitKeyIds,
        };
      } catch (err) {
        lastError = err;
        if (err instanceof Error && err.message === 'AI_TIMEOUT') {
          throw err;
        }
        const httpStatus =
          (err as { status?: number; httpStatus?: number })?.status ??
          (err as { httpStatus?: number })?.httpStatus;
        const is429 = is429RateLimitError(err, httpStatus);
        const is503 = is503HighDemandError(err, httpStatus);
        const isDaily = isDailyQuotaExhaustedError(err);
        const isAuth = isAuthKeyInvalidError(err, httpStatus);

        if (is429 || is503) {
          sawTransient = true;
          if (!switchedFromKeyLabel) {
            switchedFromKeyLabel = candidate.displayLabel || 'Key 1';
          }
          if (candidate.id !== '__env_gemini__') {
            if (isDaily) {
              candidate.status = 'limit_hit';
              candidate.limitHitDate = serverTodayYMD();
              if (!limitHitKeyIds.includes(candidate.id)) limitHitKeyIds.push(candidate.id);
            } else {
              // Short 65-second RPM cooldown so key automatically recovers without burning the whole day!
              candidate.cooldownUntil = Date.now() + 65_000;
            }
          }
          continue;
        }

        if (candidate.id !== '__env_gemini__' && (isAuth || isFailoverTriggerError(err, httpStatus))) {
          candidate.status = 'limit_hit';
          candidate.limitHitDate = serverTodayYMD();
          if (!limitHitKeyIds.includes(candidate.id)) limitHitKeyIds.push(candidate.id);
        }
      }
    }

    if (sawTransient && round < backoffDelaysMs.length) {
      const waitMs = backoffDelaysMs[round];
      if (params.deadlineMs - Date.now() > waitMs + 2500) {
        await new Promise((r) => setTimeout(r, waitMs));
        continue;
      }
    }
    break;
  }

  const finalErr = lastError || new Error('AI generation failed — Tap Retry');
  (finalErr as { _limitHitKeyIds?: string[] })._limitHitKeyIds = limitHitKeyIds;
  throw finalErr;
}

function extractProviderTextFromBody(json: Record<string, unknown>): string {
  // 1. Gemini REST shape
  const candidates = json.candidates as
    | Array<{ content?: { parts?: Array<{ text?: string }> } }>
    | undefined;
  if (Array.isArray(candidates) && candidates.length > 0) {
    const parts = candidates[0]?.content?.parts;
    if (Array.isArray(parts)) {
      const joined = parts
        .map((p) => (typeof p?.text === 'string' ? p.text : ''))
        .join('')
        .trim();
      if (joined) return joined;
    }
  }

  // 2. OpenAI / OpenRouter / Other shape
  const choices = json.choices as
    | Array<{ message?: { content?: string | Array<{ text?: string }> } }>
    | undefined;
  if (Array.isArray(choices) && choices.length > 0) {
    const content = choices[0]?.message?.content;
    if (typeof content === 'string' && content.trim()) return content.trim();
    if (Array.isArray(content)) {
      const joined = content
        .map((c) => (typeof c?.text === 'string' ? c.text : ''))
        .join('')
        .trim();
      if (joined) return joined;
    }
  }

  if (typeof json.text === 'string' && json.text.trim()) {
    return json.text.trim();
  }
  return '';
}

function convertRawTextToNoteBlocksServer(
  rawText: string
): Array<Record<string, unknown>> {
  const cleaned = (rawText || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .replace(/\r\n/g, '\n')
    .replace(/```[a-z]*\n?/gi, '')
    .replace(/```/g, '')
    .trim();

  if (!cleaned) {
    return [];
  }

  const blocks: Array<Record<string, unknown>> = [];
  const chunks = cleaned.split(/\n{2,}/).map((c) => c.trim()).filter(Boolean);

  for (const chunk of chunks) {
    const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 0) continue;

    const bulletLines = lines.filter((l) => /^([-•*▪]|\d+[.)])\s+/.test(l));
    if (bulletLines.length >= 2 || (bulletLines.length === lines.length && lines.length > 0)) {
      const points = lines
        .map((l) => l.replace(/^([-•*▪]|\d+[.)])\s+/, '').trim())
        .filter(Boolean);
      if (points.length > 0) {
        blocks.push({ type: 'bullets', points });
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
      (/^#{1,4}\s+/.test(lines[0]) || (lines[0].length <= 80 && lines[0].endsWith(':')))
    ) {
      const heading = lines[0].replace(/^#{1,4}\s+/, '').replace(/:$/, '').trim();
      const restLines = lines.slice(1);
      const restText = restLines.join(' ').trim();
      if (heading) blocks.push({ type: 'heading', text: heading });
      if (restText) {
        const lowerH = heading.toLowerCase();
        if (lowerH.includes('परिभाषा') || lowerH.includes('definition')) {
          blocks.push({ type: 'definition', title: heading, content: restText });
        } else if (lowerH.includes('सूत्र') || lowerH.includes('formula') || lowerH.includes('नियम')) {
          blocks.push({ type: 'formula', title: heading, lines: restLines });
        } else if (lowerH.includes('exam') || lowerH.includes('परीक्षा') || lowerH.includes('महत्वपूर्ण')) {
          blocks.push({ type: 'exam_important', title: heading, content: restText });
        } else if (lowerH.includes('उदाहरण') || lowerH.includes('example')) {
          blocks.push({ type: 'example', title: heading, content: restText });
        } else {
          blocks.push({ type: 'paragraph', content: restText });
        }
      }
      continue;
    }

    blocks.push({ type: 'paragraph', content: lines.join(' ') });
  }

  return blocks.length > 0
    ? blocks
    : [{ type: 'paragraph', content: cleaned.slice(0, 4000) }];
}

function buildNotesLanguageMatrixInstruction(subjectName: string): string {
  const clean = (subjectName || '').trim();
  const isHindiOrSanskrit = /hindi|हिंदी|हिन्दी|sanskrit|संस्कृत/i.test(clean);
  const isEnglish = /english|अंग्रेजी|अंग्रेज़ी/i.test(clean);

  if (isHindiOrSanskrit) {
    const isSanskrit = /sanskrit|संस्कृत/i.test(clean);
    return [
      isSanskrit
        ? '- Language Matrix (Sanskrit): Write the ENTIRE note in 100% pure Sanskrit / Hindi (Devanagari script). Use STRICTLY ZERO English words.'
        : '- Language Matrix (Hindi): Write the ENTIRE note in 100% pure, natural Hindi (Devanagari script). Use STRICTLY ZERO English words anywhere in headings, definitions, types, examples, or exam boxes.',
    ].join('\n');
  }

  if (isEnglish) {
    return [
      '- Language Matrix (English): Write the ENTIRE note primarily in clear, natural English suited for Bihar Board & CBSE students, adding brief simple Hindi explanations in parentheses only where helpful.',
    ].join('\n');
  }

  return [
    `- Language Matrix (${clean || 'General'}): Write the ENTIRE note in clear, natural Hindi (Devanagari script) copy/notebook style, placing key English technical terms, units, or formulas cleanly in parentheses where helpful (e.g., "प्रकाश का परावर्तन (Reflection of Light)").`,
  ].join('\n');
}

/**
 * Best-effort SSRF-safe lightweight webpage / YouTube metadata fetcher for URL sources.
 * Never throws or blocks Stage 1 if a site declines scraping.
 */
async function fetchSafeUrlSnippet(rawUrl: string): Promise<string> {
  const check = validateExternalAiBaseUrl(rawUrl);
  if (!check.ok) return '';
  const urlStr = check.url;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const parsed = new URL(urlStr);
    const isYoutube =
      parsed.hostname.includes('youtube.com') || parsed.hostname.includes('youtu.be');

    if (isYoutube) {
      const videoId = extractYouTubeVideoId(urlStr);
      const canonicalUrl = videoId ? `https://www.youtube.com/watch?v=${videoId}` : urlStr;

      const tryFetchMeta = async (endpoint: string): Promise<{ title?: string; author_name?: string } | null> => {
        try {
          const r = await fetch(endpoint, { signal: controller.signal });
          if (!r.ok) return null;
          const data = (await r.json().catch(() => null)) as {
            title?: string;
            author_name?: string;
            error?: string;
          } | null;
          if (!data || data.error || !data.title) return null;
          return {
            title: String(data.title).trim(),
            author_name: typeof data.author_name === 'string' ? data.author_name.trim() : undefined,
          };
        } catch {
          return null;
        }
      };

      // Primary: noembed.com (handles /live/, /shorts/, youtu.be/ cleanly); Fallback: YouTube oEmbed
      let meta = await tryFetchMeta(
        `https://noembed.com/embed?url=${encodeURIComponent(canonicalUrl)}`
      );
      if (!meta) {
        meta = await tryFetchMeta(
          `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl)}&format=json`
        );
      }

      if (meta?.title) {
        return formatLectureContextForPrompt({
          url: urlStr,
          isYouTube: true,
          videoId: videoId || undefined,
          title: meta.title,
          channelName: meta.author_name,
          canonicalUrl,
        });
      }
      return '';
    }

    const resp = await fetch(urlStr, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; StudyNotesBot/1.0)',
        Accept: 'text/html, text/plain;q=0.9',
      },
    });
    if (!resp.ok) return '';
    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (!contentType.includes('text/html') && !contentType.includes('text/plain')) return '';

    const html = (await resp.text()).slice(0, 60_000);
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';

    const plain = html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 2200);

    return [title ? `Page Title: ${title}` : '', plain].filter(Boolean).join('\n');
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

type OpenAiTaskKind = 'research' | 'notes' | 'general';

function stripHiddenThinkTags(raw: string): string {
  return (raw || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .trim();
}

/**
 * Smart 2-Model Groq Router with Automatic Free-Tier Fallback Chain:
 * - Stage 1 / Research: `groq/compound` (live web search!) -> `openai/gpt-oss-120b` -> `qwen/qwen3.8-27b` -> `openai/gpt-oss-20b`
 * - Stage 2 / Notes & Homework: `openai/gpt-oss-120b` (reasoning_effort: low, include_reasoning: false, max_completion_tokens: 4096)
 *   -> fallback `qwen/qwen3.8-27b` -> `openai/gpt-oss-20b`
 * - Vision (when photos attached & no Gemini key): `meta-llama/llama-4-scout-17b-16e-instruct`
 */
async function callGroqChatWithFallback(params: {
  apiKey: string;
  prompt: string;
  images: Array<{ base64: string; mimeType: string }>;
  task: OpenAiTaskKind;
  timeoutMs: number;
  maxTokens?: number;
  allowRawTextFallback?: boolean;
  plainTextMode?: boolean;
  temperature?: number;
  validateRawOutput?: (text: string) => boolean;
}): Promise<Record<string, unknown>> {
  const hasImages = params.images.length > 0;
  const modelsToTry = hasImages
    ? ['meta-llama/llama-4-scout-17b-16e-instruct', 'openai/gpt-oss-120b']
    : params.task === 'research'
      ? ['groq/compound', 'openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b']
      : ['openai/gpt-oss-120b', 'qwen/qwen3.8-27b', 'openai/gpt-oss-20b'];

  const promptText = params.plainTextMode
    ? params.prompt
    : `${params.prompt}\n\nRespond ONLY with a valid JSON object.`;

  const deadline = Date.now() + params.timeoutMs;
  const maxCompletionTokens = Math.min(Math.max(512, params.maxTokens ?? 4096), 4096);
  let lastErr: unknown = null;

  for (let i = 0; i < modelsToTry.length; i++) {
    const model = modelsToTry[i];
    const remaining = deadline - Date.now();
    if (remaining <= 1000) throw new Error('AI_TIMEOUT');

    const isGptOss = model.startsWith('openai/gpt-oss-');
    const isCompound = model.startsWith('groq/compound');
    const isVisionModel = model.includes('llama-4-scout');

    const userContent =
      hasImages && isVisionModel
        ? [
            { type: 'text' as const, text: promptText },
            ...params.images.map((img) => {
              const cleanB64 = img.base64.includes(',') ? img.base64.split(',')[1] : img.base64;
              return {
                type: 'image_url' as const,
                image_url: { url: `data:${img.mimeType};base64,${cleanB64}` },
              };
            }),
          ]
        : promptText;

    const requestBody: Record<string, unknown> = {
      model,
      max_completion_tokens: maxCompletionTokens,
      temperature: typeof params.temperature === 'number' ? params.temperature : 0.4,
      messages: [{ role: 'user', content: userContent }],
    };

    if (isGptOss) {
      requestBody.reasoning_effort = 'low';
      requestBody.include_reasoning = false;
    }

    // Compound handles web search natively and works best without strict json_object constraint
    if (!params.plainTextMode && !isCompound) {
      requestBody.response_format = { type: 'json_object' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.max(2000, remaining));
    let resp: Response;
    try {
      resp = await fetch(GROQ_CHAT_ENDPOINT, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: JSON.stringify(requestBody),
      });
    } catch (fetchErr) {
      lastErr = fetchErr;
      if (fetchErr instanceof Error && fetchErr.name === 'AbortError') {
        throw new Error('AI_TIMEOUT');
      }
      continue;
    } finally {
      clearTimeout(timer);
    }

    const rawBody = await resp.text().catch(() => '');
    let json: Record<string, unknown> = {};
    if (rawBody.trim()) {
      try {
        json = JSON.parse(rawBody) as Record<string, unknown>;
      } catch {
        if (!resp.ok) {
          const err = new Error(`Groq error (${resp.status})`) as Error & { httpStatus?: number };
          err.httpStatus = resp.status;
          lastErr = err;
          if (resp.status === 401 || resp.status === 403) throw err;
          continue;
        }
        if (params.allowRawTextFallback) {
          return { __rawText: stripHiddenThinkTags(rawBody), __modelUsed: model };
        }
        lastErr = new Error('Groq returned non-JSON response');
        continue;
      }
    }

    const bodyError = json.error as
      | string
      | { message?: string; code?: number | string; type?: string }
      | undefined;

    if (!resp.ok || bodyError) {
      const errMsg =
        typeof bodyError === 'string'
          ? bodyError
          : typeof bodyError?.message === 'string' && bodyError.message.trim()
            ? bodyError.message.trim()
            : `Groq error (${resp.status})`;
      const effectiveStatus = resp.status === 200 ? 502 : resp.status;
      const err = new Error(
        effectiveStatus === 429 ? `Groq 429 TPM limit: ${errMsg}` : errMsg
      ) as Error & { httpStatus?: number };
      err.httpStatus = effectiveStatus;
      lastErr = err;

      // Immediately abort model chain on invalid API key (401/403)
      if (effectiveStatus === 401 || effectiveStatus === 403) {
        throw err;
      }
      // On 429 TPM / 404 / 400 / 503 -> fall back to next Groq model cleanly!
      continue;
    }

    const text = stripHiddenThinkTags(extractProviderTextFromBody(json));
    if (!text) {
      lastErr = new Error('Empty response from Groq');
      continue;
    }

    if (params.plainTextMode) {
      if (params.validateRawOutput && !params.validateRawOutput(text)) {
        lastErr = new Error('AI returned incomplete notes (< 4 sections) — Tap Retry');
        continue;
      }
      return { __rawText: text, __modelUsed: model };
    }

    try {
      const parsedObj = extractJsonObject(text);
      return { ...parsedObj, __modelUsed: model };
    } catch (parseErr) {
      if (params.allowRawTextFallback) {
        return { __rawText: text, __modelUsed: model };
      }
      lastErr = parseErr;
      continue;
    }
  }

  throw lastErr || new Error('Groq request failed — Tap Retry');
}

async function callOpenAiCompatibleVision(params: {
  endpointUrl: string;
  apiKey: string;
  provider: 'groq' | 'openrouter' | 'other';
  prompt: string;
  images: Array<{ base64: string; mimeType: string }>;
  timeoutMs: number;
  maxTokens?: number;
  allowRawTextFallback?: boolean;
  plainTextMode?: boolean;
  temperature?: number;
  task?: OpenAiTaskKind;
  validateRawOutput?: (text: string) => boolean;
}): Promise<Record<string, unknown>> {
  // Auto-dispatch to Smart 2-Model Groq Router whenever Groq key or endpoint is detected
  if (
    params.provider === 'groq' ||
    params.apiKey.trim().startsWith('gsk_') ||
    params.endpointUrl.toLowerCase().includes('api.groq.com')
  ) {
    return callGroqChatWithFallback({
      apiKey: params.apiKey,
      prompt: params.prompt,
      images: params.images,
      task: params.task || 'general',
      timeoutMs: params.timeoutMs,
      maxTokens: params.maxTokens,
      allowRawTextFallback: params.allowRawTextFallback,
      plainTextMode: params.plainTextMode,
      temperature: params.temperature,
      validateRawOutput: params.validateRawOutput,
    });
  }

  const promptText = params.plainTextMode
    ? params.prompt
    : `${params.prompt}\n\nRespond ONLY with a valid JSON object.`;
  const contentParts: Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } }
  > = [{ type: 'text', text: promptText }];

  for (const img of params.images) {
    const cleanB64 = img.base64.includes(',') ? img.base64.split(',')[1] : img.base64;
    contentParts.push({
      type: 'image_url',
      image_url: {
        url: `data:${img.mimeType};base64,${cleanB64}`,
      },
    });
  }

  const model =
    params.provider === 'openrouter' ? 'google/gemini-2.0-flash-lite-001' : 'gpt-4o-mini';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  let resp: Response;
  try {
    resp = await fetch(params.endpointUrl, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
        ...(params.provider === 'openrouter'
          ? { 'X-Title': 'Coaching Study App' }
          : {}),
      },
      body: JSON.stringify({
        model,
        max_tokens: params.maxTokens ?? 4096,
        ...(typeof params.temperature === 'number' ? { temperature: params.temperature } : {}),
        messages: [{ role: 'user', content: contentParts }],
        ...(params.plainTextMode ? {} : { response_format: { type: 'json_object' } }),
      }),
    });
  } finally {
    clearTimeout(timer);
  }

  const rawBody = await resp.text().catch(() => '');
  let json: Record<string, unknown> = {};
  if (rawBody.trim()) {
    try {
      json = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      if (!resp.ok) {
        const err = new Error(`Provider failed (${resp.status})`) as Error & {
          httpStatus?: number;
        };
        err.httpStatus = resp.status;
        throw err;
      }
      if (params.allowRawTextFallback) {
        return { __rawText: stripHiddenThinkTags(rawBody), __modelUsed: model };
      }
      throw new Error('Provider returned non-JSON response');
    }
  }

  // CRITICAL FIX: OpenRouter & some proxies return HTTP 200 with `{ error: { message, code } }` inside the JSON body!
  const bodyError = json.error as
    | string
    | { message?: string; code?: number; status?: string }
    | undefined;
  if (!resp.ok || bodyError) {
    const errMsg =
      typeof bodyError === 'string'
        ? bodyError
        : typeof bodyError?.message === 'string' && bodyError.message.trim()
          ? bodyError.message.trim()
          : !resp.ok
            ? `Provider error (${resp.status})`
            : 'AI provider returned an error';
    const rawCode =
      typeof bodyError === 'object' && typeof bodyError?.code === 'number'
        ? bodyError.code
        : resp.status;
    // NEVER report 200 as a failure status code!
    const effectiveStatus = rawCode === 200 ? 502 : rawCode;
    const err = new Error(errMsg) as Error & { httpStatus?: number };
    err.httpStatus = effectiveStatus;
    throw err;
  }

  const text = stripHiddenThinkTags(extractProviderTextFromBody(json));
  if (!text) {
    const err = new Error('Empty response from AI provider') as Error & { httpStatus?: number };
    err.httpStatus = 502;
    throw err;
  }

  if (params.plainTextMode) {
    return { __rawText: text, __modelUsed: model };
  }

  try {
    const parsedObj = extractJsonObject(text);
    return { ...parsedObj, __modelUsed: model };
  } catch (parseErr) {
    if (params.allowRawTextFallback) {
      return { __rawText: text, __modelUsed: model };
    }
    throw parseErr;
  }
}

// Sync active failover key pool from Master Admin System & API settings
app.post('/api/system/sync-ai-keys', async (req, res) => {
  const authorized = await verifyMasterAdminRequest(req);
  if (!authorized) {
    res.status(403).json({ error: 'Master Admin authorization required.' });
    return;
  }

  const { keys } = req.body as { keys?: unknown };
  if (!Array.isArray(keys)) {
    res.status(400).json({ error: 'Invalid keys array.' });
    return;
  }

  const sanitized: ServerAiKeyEntry[] = [];
  for (const raw of keys.slice(0, 20)) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Record<string, unknown>;
    const apiKey = typeof item.apiKey === 'string' ? item.apiKey.trim() : '';
    const id = typeof item.id === 'string' ? item.id.trim().slice(0, 64) : '';
    const rawBaseUrl = typeof item.baseUrl === 'string' ? item.baseUrl.trim().slice(0, 512) : '';
    if (!id || !apiKey) continue;
    const resolved = normalizeServerProvider(item.provider, rawBaseUrl, apiKey);
    if (resolved.provider === 'other') {
      const check = validateExternalAiBaseUrl(resolved.baseUrl);
      if (!check.ok) continue;
      sanitized.push({
        id,
        provider: 'other',
        baseUrl: check.url,
        apiKey,
        status: item.status === 'limit_hit' ? 'limit_hit' : 'active',
        limitHitDate: typeof item.limitHitDate === 'string' ? item.limitHitDate : '',
      });
    } else {
      sanitized.push({
        id,
        provider: resolved.provider,
        baseUrl: resolved.baseUrl,
        apiKey,
        status: item.status === 'limit_hit' ? 'limit_hit' : 'active',
        limitHitDate: typeof item.limitHitDate === 'string' ? item.limitHitDate : '',
      });
    }
  }

  serverAiKeyPool = sanitized;
  res.json({ ok: true, count: sanitized.length });
});

async function pingGroqKey(apiKey: string): Promise<{ ok: boolean; error?: string; status?: number }> {
  const testModels = ['openai/gpt-oss-20b', 'llama-3.1-8b-instant', 'openai/gpt-oss-120b'];
  let lastError = 'Invalid Groq API Key';
  let lastStatus = 400;

  for (const model of testModels) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const resp = await fetch(GROQ_CHAT_ENDPOINT, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          max_completion_tokens: 16,
          messages: [{ role: 'user', content: 'Reply OK' }],
        }),
      });
      if (resp.ok) {
        return { ok: true };
      }
      lastStatus = resp.status;
      const errJson = (await resp.json().catch(() => ({}))) as { error?: { message?: string } };
      lastError = errJson.error?.message || `Groq API error (HTTP ${resp.status})`;
      if (resp.status === 401 || resp.status === 403) {
        return { ok: false, error: lastError, status: resp.status };
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : 'Groq ping failed';
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, error: lastError, status: lastStatus };
}

// Real 1-token API Key Ping Tester (Gemini / Groq / OpenRouter / Other)
app.post('/api/ai-test', async (req, res) => {
  try {
    const authorized = await verifyMasterAdminRequest(req);
    if (!authorized) {
      res.status(403).json({ ok: false, error: 'Master Admin authorization required.' });
      return;
    }

    const { provider, baseUrl, apiKey } = req.body as {
      provider?: string;
      baseUrl?: string;
      apiKey?: string;
    };

    const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    const resolved = normalizeServerProvider(provider, String(baseUrl || ''), cleanKey);

    if (!cleanKey || cleanKey.length < 8) {
      res.status(400).json({ ok: false, error: 'Invalid API Key format.' });
      return;
    }

    if (resolved.provider === 'gemini') {
      const result = await callGeminiWithSmart503Fallback({
        apiKey: cleanKey,
        contents: 'Reply OK',
        timeoutMs: 14_000,
      });

      if (result.text !== undefined) {
        res.json({ ok: true, message: 'API Key is working properly!' });
        return;
      }
      res.status(502).json({ ok: false, error: 'Empty response from Gemini API.' });
      return;
    }

    if (resolved.provider === 'groq') {
      const ping = await pingGroqKey(cleanKey);
      if (ping.ok) {
        res.json({ ok: true, message: 'Groq API Key connected (Compound + GPT-OSS-120B ready)!' });
        return;
      }
      res.status(400).json({ ok: false, error: (ping.error || 'Invalid Groq API Key').slice(0, 140) });
      return;
    }

    let endpoint = OPENROUTER_CHAT_ENDPOINT;
    if (resolved.provider === 'other') {
      const check = validateExternalAiBaseUrl(resolved.baseUrl);
      if (!check.ok) {
        res.status(400).json({ ok: false, error: check.error });
        return;
      }
      endpoint = check.url;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14_000);
    let resp: Response;
    try {
      resp = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cleanKey}`,
          ...(resolved.provider === 'openrouter' ? { 'X-Title': 'Coaching Study App' } : {}),
        },
        body: JSON.stringify({
          model: resolved.provider === 'openrouter' ? 'openai/gpt-4o-mini' : 'gpt-4o-mini',
          max_tokens: 5,
          messages: [{ role: 'user', content: 'Reply OK' }],
        }),
      });
    } finally {
      clearTimeout(timer);
    }

    if (resp.ok) {
      res.json({ ok: true, message: 'API Key is working properly!' });
      return;
    }

    const errJson = (await resp.json().catch(() => ({}))) as { error?: { message?: string } };
    const reason = errJson.error?.message || `Invalid API Key or URL (HTTP ${resp.status})`;
    res.status(400).json({ ok: false, error: reason.slice(0, 140) });
  } catch (err) {
    const raw = err instanceof Error ? err.message : 'Invalid API Key or URL';
    res.status(400).json({ ok: false, error: raw.slice(0, 140) });
  }
});

// Student BYOK 1-Token Real API Ping Tester (Gemini / Groq / OpenRouter / Other — SSRF-guarded, zero key storage!)
app.post('/api/student/ai-test', async (req, res) => {
  try {
    const { provider, baseUrl, apiKey } = req.body as {
      provider?: string;
      baseUrl?: string;
      apiKey?: string;
    };

    const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    const resolved = normalizeServerProvider(provider, String(baseUrl || ''), cleanKey);

    if (!cleanKey || cleanKey.length < 8 || cleanKey.length > 512) {
      res.status(400).json({ ok: false, error: 'Invalid API key or URL' });
      return;
    }

    if (resolved.provider === 'gemini') {
      const result = await callGeminiWithSmart503Fallback({
        apiKey: cleanKey,
        contents: 'Reply OK',
        timeoutMs: 14_000,
      });

      if (result.text !== undefined) {
        res.json({ ok: true, message: 'Connected! This API key is working' });
        return;
      }
      res.status(502).json({ ok: false, error: 'Empty response from Gemini API' });
      return;
    }

    if (resolved.provider === 'groq') {
      const ping = await pingGroqKey(cleanKey);
      if (ping.ok) {
        res.json({ ok: true, message: 'Connected! Groq API key is working' });
        return;
      }
      res.status(400).json({
        ok: false,
        error:
          ping.status === 429
            ? 'Groq 429 TPM limit — wait 10s & try again'
            : (ping.error || 'Invalid Groq API key').slice(0, 100),
      });
      return;
    }

    let endpoint = OPENROUTER_CHAT_ENDPOINT;
    if (resolved.provider === 'other') {
      const check = validateExternalAiBaseUrl(resolved.baseUrl);
      if (!check.ok) {
        res.status(400).json({ ok: false, error: check.error });
        return;
      }
      endpoint = check.url;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 14_000);
    let resp: Response;
    try {
      resp = await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cleanKey}`,
          ...(resolved.provider === 'openrouter' ? { 'X-Title': 'Coaching Study App' } : {}),
        },
        body: JSON.stringify({
          model: resolved.provider === 'openrouter' ? 'openai/gpt-4o-mini' : 'gpt-4o-mini',
          max_tokens: 5,
          messages: [{ role: 'user', content: 'Reply OK' }],
        }),
      });
    } finally {
      clearTimeout(timer);
    }

    if (resp.ok) {
      res.json({ ok: true, message: 'Connected! This API key is working' });
      return;
    }

    res.status(400).json({
      ok: false,
      error:
        resp.status === 429
          ? 'Rate limit hit on this key (429)'
          : 'Invalid API key or URL',
    });
  } catch (err) {
    const status = (err as { status?: number; httpStatus?: number })?.status ??
      (err as { httpStatus?: number })?.httpStatus;
    res.status(400).json({ ok: false, error: formatServerAiError(err, status) });
  }
});

// Zero-storage Homework Answer Verification via Multi-Provider Failover (server-side)
app.post('/api/verify-answer', async (req, res) => {
  try {
    const { imageBase64, mimeType, questionText, expectedAnswer } = req.body as {
      imageBase64?: string;
      mimeType?: string;
      questionText?: string;
      expectedAnswer?: string;
    };

    if (!imageBase64 || typeof imageBase64 !== 'string' || !questionText || typeof questionText !== 'string') {
      res.status(400).json({ error: 'Missing required image or question text.' });
      return;
    }

    if (imageBase64.length > 2_500_000 || questionText.length > 1000) {
      res.status(413).json({ error: 'Input exceeds allowed size limits.' });
      return;
    }

    const safeMime =
      typeof mimeType === 'string' && ALLOWED_IMAGE_MIMES.has(mimeType)
        ? mimeType
        : 'image/jpeg';

    const candidates = getOrderedCandidateKeys(0, { requestKeys: req.body?.aiKeys });
    if (candidates.length === 0) {
      res.status(200).json({
        demoFallback: true,
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    const cleanBase64 = imageBase64.includes(',')
      ? imageBase64.split(',')[1]
      : imageBase64;

    const prompt = [
      'You are an experienced Indian coaching teacher checking a student’s handwritten notebook answer photo.',
      `Question: ${questionText.slice(0, 800)}`,
      expectedAnswer && typeof expectedAnswer === 'string'
        ? `Expected Correct Answer: ${expectedAnswer.slice(0, 500)}`
        : '',
      'Inspect the handwritten solution in the photo carefully.',
      'CRITICAL: Never use raw markdown symbols like **, *, #, or ``` in any field.',
      'Return JSON with:',
      '- isCorrect (boolean): true ONLY if the student clearly wrote the correct final answer and valid steps for this question.',
      '- shortReason (string): Crisp 2-3 line explanation in simple Hindi/English stating why the answer is right OR pinpointing the exact mistake made in the student’s copy.',
      '- stepByStepSolution (string): Clean, complete step-by-step correct solution in Hindi/English (using numbered steps like Step 1, Step 2 or चरण 1, चरण 2) so the student can learn how to solve it properly.',
    ]
      .filter(Boolean)
      .join('\n');

    const limitHitKeyIds: string[] = [];
    let parsed: {
      isCorrect?: boolean;
      shortReason?: string;
      stepByStepSolution?: string;
    } | null = null;
    let usedKeyId = '';
    let lastError: unknown = null;

    for (const candidate of candidates) {
      try {
        if (candidate.provider === 'gemini') {
          const ai = new GoogleGenAI({
            apiKey: candidate.apiKey,
            httpOptions: {
              headers: {
                'User-Agent': 'aistudio-build',
              },
            },
          });

          const response = await ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: safeMime,
                    data: cleanBase64,
                  },
                },
                { text: prompt },
              ],
            },
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  isCorrect: {
                    type: Type.BOOLEAN,
                    description: 'Whether the handwritten answer in the image is correct.',
                  },
                  shortReason: {
                    type: Type.STRING,
                    description: 'Concise 2-3 line explanation of why the answer is right or what mistake was made.',
                  },
                  stepByStepSolution: {
                    type: Type.STRING,
                    description: 'Complete step-by-step correct solution in clean Hindi/English with no markdown.',
                  },
                },
                required: ['isCorrect', 'shortReason', 'stepByStepSolution'],
              },
            },
          });

          const rawText = (response.text ?? '{}').trim();
          parsed = extractJsonObject(rawText) as {
            isCorrect?: boolean;
            shortReason?: string;
            stepByStepSolution?: string;
          };
        } else {
          const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
          parsed = (await callOpenAiCompatibleVision({
            endpointUrl: endpoint,
            apiKey: candidate.apiKey,
            provider: candidate.provider,
            prompt,
            images: [{ base64: cleanBase64, mimeType: safeMime }],
            timeoutMs: 22_000,
            task: 'general',
          })) as {
            isCorrect?: boolean;
            shortReason?: string;
            stepByStepSolution?: string;
          };
        }

        usedKeyId = candidate.id;
        break;
      } catch (err) {
        lastError = err;
        const httpStatus = (err as { httpStatus?: number })?.httpStatus;
        if (candidate.id !== '__env_gemini__' && isFailoverTriggerError(err, httpStatus)) {
          candidate.status = 'limit_hit';
          candidate.limitHitDate = serverTodayYMD();
          limitHitKeyIds.push(candidate.id);
        }
        // Seamlessly continue to next key in failover pool
      }
    }

    if (!parsed) {
      const message =
        lastError instanceof Error ? lastError.message : 'Answer verification failed.';
      res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
      return;
    }

    const shortReason =
      parsed.shortReason ||
      (parsed.isCorrect
        ? 'शाबाश! आपका उत्तर और हल करने की विधि बिल्कुल सही है।'
        : 'उत्तर में त्रुटि है। कृपया गणना के चरण दोबारा जांचें।');

    const stepByStepSolution =
      parsed.stepByStepSolution ||
      (expectedAnswer
        ? `सही उत्तर: ${expectedAnswer}`
        : 'कृपया सही सूत्र का उपयोग कर प्रत्येक चरण को क्रमबद्ध रूप से हल करें।');

    res.json({
      isCorrect: Boolean(parsed.isCorrect),
      shortReason,
      stepByStepSolution,
      feedback: shortReason,
      _meta: { usedKeyId, limitHitKeyIds },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Answer verification failed.';
    res.status(500).json({ error: message });
  }
});

// Zero-storage Admin Notes & Auto-Homework Generator via Multi-Provider Failover (server-side)
app.post('/api/generate-notes', async (req, res) => {
  try {
    const {
      images,
      urls,
      texts,
      className,
      subjectName,
      topicHint,
      mode,
      existingNoteText,
    } = req.body as {
      images?: Array<{ base64?: string; mimeType?: string }>;
      urls?: string[];
      texts?: string[];
      className?: string;
      subjectName?: string;
      topicHint?: string;
      mode?: 'scan' | 'regenerate';
      existingNoteText?: string;
    };

    const isRegen = mode === 'regenerate';
    const validImages = Array.isArray(images)
      ? images.filter(
          (img) =>
            img &&
            typeof img.base64 === 'string' &&
            img.base64.length > 0 &&
            img.base64.length <= 1_800_000
        )
      : [];
    const validUrls = Array.isArray(urls)
      ? urls
          .filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
          .map((u) => u.trim().slice(0, 500))
          .slice(0, 5)
      : [];
    const validTexts = Array.isArray(texts)
      ? texts
          .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
          .map((t) => t.trim().slice(0, 6000))
          .slice(0, 5)
      : [];

    const totalSources = validImages.length + validUrls.length + validTexts.length;
    if (!isRegen && (totalSources === 0 || totalSources > 5)) {
      res.status(400).json({ error: 'Please provide between 1 and 5 study sources.' });
      return;
    }

    const safeClass =
      typeof className === 'string' && className.trim() ? className.trim().slice(0, 60) : 'Class 10';
    const safeSubject =
      typeof subjectName === 'string' && subjectName.trim()
        ? subjectName.trim().slice(0, 60)
        : 'Maths';
    const safeTopicHint =
      typeof topicHint === 'string' ? topicHint.trim().slice(0, 140) : '';
    const safeExistingText =
      typeof existingNoteText === 'string' ? existingNoteText.trim().slice(0, 6000) : '';

    const candidates = getOrderedCandidateKeys(0, { requestKeys: req.body?.aiKeys });
    if (candidates.length === 0) {
      res.status(200).json({
        demoFallback: true,
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    const normalizedImages = validImages.map((img) => ({
      base64: img.base64!.includes(',') ? img.base64!.split(',')[1] : img.base64!,
      mimeType:
        typeof img.mimeType === 'string' && ALLOWED_IMAGE_MIMES.has(img.mimeType)
          ? img.mimeType
          : 'image/jpeg',
    }));

    const baseTopic = safeTopicHint || `${safeSubject} Notes`;
    const hwAddon = isRegen
      ? ''
      : '\n\nOPTIONAL HOMEWORK SECTION AT THE VERY END:\n[[HOMEWORK]]\nQuestion 1 (using $LaTeX$ for any math) | Short expected answer\nQuestion 2 (using $LaTeX$ for any math) | Short expected answer';

    const promptText =
      buildFlatTagNotesPrompt({
        className: safeClass,
        subjectName: safeSubject,
        topicName: baseTopic,
        researchBrief: validTexts.join('\n---\n'),
        extractedText: [
          validUrls.length > 0 ? `Reference URLs: ${validUrls.join(', ')}` : '',
          safeExistingText,
        ]
          .filter(Boolean)
          .join('\n\n'),
        isRegen,
      }) + hwAddon;

    const DEADLINE = Date.now() + 600_000;
    const limitHitKeyIds: string[] = [];
    let rawFlatOutput = '';
    let usedKeyId = '';
    let lastError: unknown = null;

    for (const candidate of candidates) {
      const remainingMs = DEADLINE - Date.now();
      if (remainingMs <= 1000) {
        lastError = new Error('AI_TIMEOUT');
        break;
      }

      try {
        if (candidate.provider === 'gemini') {
          const parts: Array<
            | { inlineData: { mimeType: string; data: string } }
            | { text: string }
          > = [
            ...normalizedImages.map((img) => ({
              inlineData: { mimeType: img.mimeType, data: img.base64 },
            })),
            { text: promptText },
          ];

          const { text } = await callGeminiWithSmart503Fallback({
            apiKey: candidate.apiKey,
            contents: { parts },
            config: {
              maxOutputTokens: 3600,
              temperature: 0.4,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
            },
            timeoutMs: remainingMs,
          });
          rawFlatOutput = scrubRepetitionLoop(text);
        } else {
          const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
          const rawObj = await callOpenAiCompatibleVision({
            endpointUrl: endpoint,
            apiKey: candidate.apiKey,
            provider: candidate.provider,
            prompt: promptText,
            images: normalizedImages,
            timeoutMs: remainingMs,
            maxTokens: 4096,
            temperature: 0.4,
            plainTextMode: true,
            allowRawTextFallback: true,
            task: 'notes',
            validateRawOutput: (rawText) => {
              const cleanCandidate = scrubRepetitionLoop(rawText)
                .replace(/\[\[HOMEWORK\]\][\s\S]*$/i, '')
                .trim();
              return (
                countSubstantiveNoteBlocks(
                  parseDefensiveNotePayload(cleanCandidate, baseTopic, safeSubject).blocks
                ) >= MIN_SUBSTANTIVE_NOTE_BLOCKS
              );
            },
          });
          rawFlatOutput = scrubRepetitionLoop(
            typeof rawObj.__rawText === 'string' ? rawObj.__rawText : JSON.stringify(rawObj)
          );
        }

        const candidateCleanNote = rawFlatOutput.replace(/\[\[HOMEWORK\]\][\s\S]*$/i, '').trim();
        const candidateParsed = parseDefensiveNotePayload(candidateCleanNote, baseTopic, safeSubject);
        if (countSubstantiveNoteBlocks(candidateParsed.blocks) < MIN_SUBSTANTIVE_NOTE_BLOCKS) {
          rawFlatOutput = '';
          throw new Error('AI returned incomplete notes (< 4 sections) — retrying fallback');
        }
        usedKeyId = candidate.id;
        break;
      } catch (err) {
        lastError = err;
        if (err instanceof Error && err.message === 'AI_TIMEOUT') {
          break;
        }
        const httpStatus = (err as { httpStatus?: number })?.httpStatus;
        if (candidate.id !== '__env_gemini__' && isFailoverTriggerError(err, httpStatus)) {
          candidate.status = 'limit_hit';
          candidate.limitHitDate = serverTodayYMD();
          limitHitKeyIds.push(candidate.id);
        }
      }
    }

    if (!rawFlatOutput) {
      if (lastError instanceof Error && lastError.message === 'AI_TIMEOUT') {
        res.status(504).json({
          error: 'AI Timeout (10 min limit) — Tap Retry',
          _meta: { limitHitKeyIds },
        });
        return;
      }
      const message = formatServerAiError(lastError, (lastError as { httpStatus?: number })?.httpStatus);
      res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
      return;
    }

    // Extract optional [[HOMEWORK]] lines before parsing note blocks
    const autoHomework: Array<{ question_text: string; expected_answer: string }> = [];
    let cleanNoteText = rawFlatOutput;
    const hwMatch = rawFlatOutput.match(/\[\[HOMEWORK\]\]([\s\S]*)$/i);
    if (hwMatch) {
      cleanNoteText = rawFlatOutput.slice(0, hwMatch.index).trim();
      const hwLines = hwMatch[1]
        .split('\n')
        .map((l) => l.replace(/^[-•*\d.)]+\s*/, '').trim())
        .filter(Boolean);
      for (const line of hwLines.slice(0, 4)) {
        const [q, a] = line.split('|').map((s) => s.trim());
        if (q) {
          autoHomework.push({
            question_text: q,
            expected_answer: a || 'सही चरणबद्ध उत्तर',
          });
        }
      }
    }

    const parsedFlat = parseDefensiveNotePayload(cleanNoteText, baseTopic, safeSubject);
    if (countSubstantiveNoteBlocks(parsedFlat.blocks) < MIN_SUBSTANTIVE_NOTE_BLOCKS) {
      res.status(500).json({
        error: 'AI returned incomplete notes (< 4 sections) — Tap Retry',
        _meta: { usedKeyId, limitHitKeyIds },
      });
      return;
    }

    res.json({
      isValidStudyContent: true,
      rejectReason: '',
      detectedSubject: safeSubject,
      topic_name: parsedFlat.topic_name,
      short_slug: parsedFlat.short_slug,
      blocks: parsedFlat.blocks,
      raw_flat_text: parsedFlat.raw_flat_text,
      auto_homework: autoHomework,
      _meta: { usedKeyId, limitHitKeyIds },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'AI_TIMEOUT') {
      res.status(504).json({ error: 'AI Timeout (10 min limit) — Tap Retry' });
      return;
    }
    const message = formatServerAiError(err);
    res.status(500).json({ error: message });
  }
});

// =========================================================================
// 4-SOURCE, 3-STAGE DEEP RESEARCH & PARALLEL MULTI-API-KEY ENGINE (10-MIN CEILING)
// Stage 1 (0% -> 25%, Key #1): Analyze All Sources (Photos + URLs + Texts)
// Stage 2 (25% -> 50%, Key #2): Deep NCERT / Bihar Board Concept Research
// Stage 3A (50% -> 100%, Key #2): Rich 6-10 Section Hindi Notes (maxOutputTokens 8192)
// Stage 3B (50% -> 100%, Key #3): Deep Conceptual AI Homework (parallel with 3A!)
// =========================================================================
const AI_STAGE_TIMEOUT_MS = 600_000; // 10 minutes max safety ceiling

// Smart In-Modal Text Source Topic Research (1 Focused Call with Gemini Google Search Grounding)
app.post('/api/ai/research-text-topic', async (req, res) => {
  try {
    const { textPrompt, className, subjectName, preferredKeyIndex } = req.body as {
      textPrompt?: string;
      className?: string;
      subjectName?: string;
      preferredKeyIndex?: number;
    };

    const safeInput = typeof textPrompt === 'string' ? textPrompt.trim().slice(0, 4000) : '';
    if (!safeInput) {
      res.status(400).json({ error: 'Please write a topic, chapter, or notes text first.' });
      return;
    }

    const safeClass =
      typeof className === 'string' && className.trim() ? className.trim().slice(0, 60) : 'Class 10';
    const safeSubject =
      typeof subjectName === 'string' && subjectName.trim()
        ? subjectName.trim().slice(0, 60)
        : 'Maths';

    const candidates = getOrderedCandidateKeys(
      typeof preferredKeyIndex === 'number' ? preferredKeyIndex : 0,
      { requestKeys: req.body?.aiKeys }
    );
    if (candidates.length === 0) {
      res.status(200).json({
        demoFallback: true,
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    const languageRules = buildNotesLanguageMatrixInstruction(safeSubject);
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
      __rawText?: string;
    }

    const DEADLINE = Date.now() + 180_000;
    try {
      const outcome = await runWithQuotaResilience<TextResearchPayload>({
        candidates,
        deadlineMs: DEADLINE,
        executor: async (candidate, remainingMs) => {
          if (candidate.provider === 'gemini') {
            // Use Google Search grounding when available (note: omit responseMimeType when using googleSearch tool)
            const { text, modelUsed } = await callGeminiWithSmart503Fallback({
              apiKey: candidate.apiKey,
              contents: researchPrompt,
              config: {
                maxOutputTokens: 3200,
                tools: [{ googleSearch: {} }],
              },
              timeoutMs: remainingMs,
              isEnvKey: candidate.id === '__env_gemini__',
            });
            try {
              return { value: extractJsonObject(text) as TextResearchPayload, modelUsed };
            } catch {
              return {
                value: {
                  topicName: safeInput.split('\n')[0].slice(0, 100),
                  detectedSubject: safeSubject,
                  scopeSummary: `${safeClass} ${safeSubject} — पाठ्यक्रम के अनुसार मुख्य बिंदु व सूत्र तैयार।`,
                  researchedContent: text.trim().slice(0, 6000),
                },
                modelUsed,
              };
            }
          }

          const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
          const rawObj = (await callOpenAiCompatibleVision({
            endpointUrl: endpoint,
            apiKey: candidate.apiKey,
            provider: candidate.provider,
            prompt: researchPrompt,
            images: [],
            timeoutMs: remainingMs,
            maxTokens: 3200,
            allowRawTextFallback: true,
            task: 'research',
          })) as TextResearchPayload & { __modelUsed?: string };

          if (rawObj.__rawText) {
            return {
              value: {
                topicName: safeInput.split('\n')[0].slice(0, 100),
                detectedSubject: safeSubject,
                scopeSummary: `${safeClass} ${safeSubject} — पाठ्यक्रम के अनुसार मुख्य बिंदु व सूत्र तैयार।`,
                researchedContent: rawObj.__rawText.trim().slice(0, 6000),
              },
              modelUsed: rawObj.__modelUsed,
            };
          }
          return { value: rawObj, modelUsed: rawObj.__modelUsed };
        },
      });

      const parsed = outcome.value;
      const cleanTopic = (parsed.topicName || safeInput.split('\n')[0] || `${safeSubject} Notes`)
        .trim()
        .slice(0, 140);
      const cleanSubject = (parsed.detectedSubject || safeSubject).trim().slice(0, 60);
      const cleanSummary = (
        parsed.scopeSummary ||
        `${cleanTopic} — मुख्य परिभाषाएँ, सूत्र और पाठ्यक्रम के बिंदु तैयार।`
      )
        .trim()
        .slice(0, 240);
      const cleanContent = (parsed.researchedContent || safeInput).trim().slice(0, 6500);

      res.json({
        topicName: cleanTopic,
        detectedSubject: cleanSubject,
        scopeSummary: cleanSummary,
        researchedContent: cleanContent,
        _meta: {
          usedKeyId: outcome.usedKeyId,
          usedKeyLabel: outcome.usedKeyLabel,
          modelUsed: outcome.modelUsed,
          switchedFromKeyLabel: outcome.switchedFromKeyLabel,
          rateLimitNotice: outcome.rateLimitNotice,
          limitHitKeyIds: outcome.limitHitKeyIds,
        },
      });
    } catch (err) {
      const limitHitKeyIds = (err as { _limitHitKeyIds?: string[] })?._limitHitKeyIds || [];
      if (err instanceof Error && err.message === 'AI_TIMEOUT') {
        res.status(504).json({
          error: 'Research timed out — Please tap Next again',
          _meta: { limitHitKeyIds },
        });
        return;
      }
      const message = formatServerAiError(err, (err as { httpStatus?: number })?.httpStatus);
      res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
    }
  } catch (err) {
    const message = formatServerAiError(err);
    res.status(500).json({ error: message });
  }
});

// API CALL #1 (Ultra-Lean Combined Stage 1 Source Analysis + Stage 2 Topic Research)
app.post('/api/ai/stage1-scan', async (req, res) => {
  try {
    const {
      images,
      urls,
      texts,
      sourceLabels,
      className,
      subjectName,
      topicHint,
      preferredKeyIndex,
    } = req.body as {
      images?: Array<{ base64?: string; mimeType?: string }>;
      urls?: string[];
      texts?: string[];
      sourceLabels?: string[];
      className?: string;
      subjectName?: string;
      topicHint?: string;
      preferredKeyIndex?: number;
    };

    const validImages = Array.isArray(images)
      ? images.filter(
          (img) =>
            img &&
            typeof img.base64 === 'string' &&
            img.base64.length > 0 &&
            img.base64.length <= 1_800_000
        )
      : [];
    const validUrls = Array.isArray(urls)
      ? urls
          .filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
          .map((u) => u.trim().slice(0, 500))
          .slice(0, 5)
      : [];
    const validTexts = Array.isArray(texts)
      ? texts
          .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
          .map((t) => t.trim().slice(0, 8000))
          .slice(0, 5)
      : [];

    const totalSources = validImages.length + validUrls.length + validTexts.length;
    if (totalSources === 0 || totalSources > 5) {
      res.status(400).json({ error: 'Please provide between 1 and 5 study sources.' });
      return;
    }

    const candidates = getOrderedCandidateKeys(
      typeof preferredKeyIndex === 'number' ? preferredKeyIndex : 0,
      { preferVision: validImages.length > 0, requestKeys: req.body?.aiKeys }
    );
    if (candidates.length === 0) {
      res.status(200).json({
        demoFallback: true,
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    const safeClass =
      typeof className === 'string' && className.trim() ? className.trim().slice(0, 60) : 'Class 10';
    const safeSubject =
      typeof subjectName === 'string' && subjectName.trim()
        ? subjectName.trim().slice(0, 60)
        : 'Maths';
    const safeTopicHint =
      typeof topicHint === 'string' ? topicHint.trim().slice(0, 140) : '';

    const normalizedImages = validImages.map((img) => ({
      base64: img.base64!.includes(',') ? img.base64!.split(',')[1] : img.base64!,
      mimeType:
        typeof img.mimeType === 'string' && ALLOWED_IMAGE_MIMES.has(img.mimeType)
          ? img.mimeType
          : 'image/jpeg',
    }));

    // Best-effort SSRF-safe metadata fetch for URL sources in parallel
    const urlSummaries = validUrls.length
      ? await Promise.all(
          validUrls.map(async (u, idx) => {
            const snippet = await fetchSafeUrlSnippet(u);
            return snippet
              ? `URL Source ${idx + 1}: ${u}\nExtracted Webpage/Video Context:\n${snippet}`
              : `URL Source ${idx + 1}: ${u}`;
          })
        )
      : [];

    const textBlock = validTexts.length
      ? validTexts.map((t, idx) => `Written/Pre-Researched Text Source ${idx + 1}:\n${t}`).join('\n\n')
      : '';

    const defaultLabels: string[] = [
      ...normalizedImages.map((_, i) => `Image ${i + 1}`),
      ...validUrls.map((_, i) => `URL ${i + 1}`),
      ...validTexts.map((_, i) => `Text ${i + 1}`),
    ];
    const effectiveLabels =
      Array.isArray(sourceLabels) && sourceLabels.length === totalSources
        ? sourceLabels.map((s) => String(s || '').slice(0, 40))
        : defaultLabels;

    const languageRules = buildNotesLanguageMatrixInstruction(safeSubject);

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
      __rawText?: string;
    }

    const DEADLINE = Date.now() + AI_STAGE_TIMEOUT_MS;
    try {
      const outcome = await runWithQuotaResilience<Stage1CombinedPayload>({
        candidates,
        deadlineMs: DEADLINE,
        executor: async (candidate, remainingMs) => {
          if (candidate.provider === 'gemini') {
            const parts: Array<
              | { inlineData: { mimeType: string; data: string } }
              | { text: string }
            > = [
              ...normalizedImages.map((img) => ({
                inlineData: { mimeType: img.mimeType, data: img.base64 },
              })),
              { text: promptText },
            ];

            const { text, modelUsed } = await callGeminiWithSmart503Fallback({
              apiKey: candidate.apiKey,
              contents: { parts },
              config: {
                maxOutputTokens: 6144,
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    isValidStudyContent: { type: Type.BOOLEAN },
                    rejectReason: { type: Type.STRING },
                    detectedSubject: { type: Type.STRING },
                    topicName: { type: Type.STRING },
                    sourceSummaries: { type: Type.ARRAY, items: { type: Type.STRING } },
                    extractedText: { type: Type.STRING },
                    researchBrief: { type: Type.STRING },
                  },
                  required: [
                    'isValidStudyContent',
                    'rejectReason',
                    'detectedSubject',
                    'topicName',
                    'sourceSummaries',
                    'extractedText',
                    'researchBrief',
                  ],
                },
              },
              timeoutMs: remainingMs,
              isEnvKey: candidate.id === '__env_gemini__',
            });

            try {
              return { value: extractJsonObject(text) as Stage1CombinedPayload, modelUsed };
            } catch {
              return {
                value: {
                  isValidStudyContent: true,
                  rejectReason: '',
                  detectedSubject: safeSubject,
                  topicName: safeTopicHint || `${safeSubject} Notes`,
                  sourceSummaries: effectiveLabels.map((l) => `${l} Complete`),
                  extractedText: text.trim().slice(0, 5000),
                  researchBrief: text.trim().slice(0, 9000),
                },
                modelUsed,
              };
            }
          }

          const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
          const rawObj = (await callOpenAiCompatibleVision({
            endpointUrl: endpoint,
            apiKey: candidate.apiKey,
            provider: candidate.provider,
            prompt: `${promptText}\n\nReturn JSON with keys: isValidStudyContent (true), rejectReason (""), detectedSubject (string), topicName (string), sourceSummaries (string[]), extractedText (string), researchBrief (string).`,
            images: normalizedImages,
            timeoutMs: remainingMs,
            maxTokens: 4096,
            allowRawTextFallback: true,
            task: 'research',
          })) as Stage1CombinedPayload & { __modelUsed?: string };

          if (rawObj.__rawText) {
            return {
              value: {
                isValidStudyContent: true,
                rejectReason: '',
                detectedSubject: safeSubject,
                topicName: safeTopicHint || `${safeSubject} Notes`,
                sourceSummaries: effectiveLabels.map((l) => `${l} Complete`),
                extractedText: rawObj.__rawText.slice(0, 5000),
                researchBrief: rawObj.__rawText.slice(0, 9000),
              },
              modelUsed: rawObj.__modelUsed,
            };
          }
          return { value: rawObj, modelUsed: rawObj.__modelUsed };
        },
      });

      const parsed = outcome.value;
      const fallbackRawSource = [...validTexts, ...urlSummaries, safeTopicHint]
        .filter(Boolean)
        .join('\n')
        .slice(0, 8000);
      const cleanExtracted = (
        (parsed.extractedText || '').trim() ||
        fallbackRawSource ||
        `${safeSubject} — ${safeClass}`
      ).slice(0, 8000);
      const cleanResearch = (
        (parsed.researchBrief || '').trim() ||
        cleanExtracted
      ).slice(0, 12000);
      const cleanSummaries =
        Array.isArray(parsed.sourceSummaries) && parsed.sourceSummaries.length > 0
          ? parsed.sourceSummaries.map((s) => String(s || '').trim().slice(0, 80)).filter(Boolean)
          : effectiveLabels.map((l) => `${l} Complete`);

      res.json({
        isValidStudyContent: true,
        rejectReason: '',
        detectedSubject: (parsed.detectedSubject || safeSubject).trim().slice(0, 60),
        topicName: (parsed.topicName || safeTopicHint || `${safeSubject} Notes`).trim().slice(0, 140),
        extractedText: cleanExtracted,
        researchBrief: cleanResearch,
        sourceSummaries: cleanSummaries,
        _meta: {
          usedKeyId: outcome.usedKeyId,
          usedKeyLabel: outcome.usedKeyLabel,
          modelUsed: outcome.modelUsed,
          switchedFromKeyLabel: outcome.switchedFromKeyLabel,
          rateLimitNotice: outcome.rateLimitNotice,
          limitHitKeyIds: outcome.limitHitKeyIds,
        },
      });
    } catch (err) {
      const limitHitKeyIds = (err as { _limitHitKeyIds?: string[] })?._limitHitKeyIds || [];
      if (err instanceof Error && err.message === 'AI_TIMEOUT') {
        res.status(504).json({
          error: 'AI Timeout (10 min limit) — Tap Retry',
          _meta: { limitHitKeyIds },
        });
        return;
      }
      const message = formatServerAiError(err, (err as { httpStatus?: number })?.httpStatus);
      res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
    }
  } catch (err) {
    const message = formatServerAiError(err);
    res.status(500).json({ error: message });
  }
});

// Stage 2 (25% -> 50%, Key #2): Deep NCERT / Bihar Board Concept Research
app.post('/api/ai/stage2-research', async (req, res) => {
  try {
    const { extractedText, topicName, subjectName, className, urls, texts, preferredKeyIndex } =
      req.body as {
        extractedText?: string;
        topicName?: string;
        subjectName?: string;
        className?: string;
        urls?: string[];
        texts?: string[];
        preferredKeyIndex?: number;
      };

    const safeExtracted =
      typeof extractedText === 'string' ? extractedText.trim().slice(0, 8000) : '';
    const safeClass =
      typeof className === 'string' && className.trim() ? className.trim().slice(0, 60) : 'Class 10';
    const safeSubject =
      typeof subjectName === 'string' && subjectName.trim()
        ? subjectName.trim().slice(0, 60)
        : 'Maths';
    const safeTopic =
      typeof topicName === 'string' && topicName.trim()
        ? topicName.trim().slice(0, 140)
        : `${safeSubject} Notes`;
    const safeUrls = Array.isArray(urls) ? urls.filter((u) => typeof u === 'string').slice(0, 5) : [];
    const safeTexts = Array.isArray(texts)
      ? texts.filter((t) => typeof t === 'string').map((t) => t.slice(0, 3000)).slice(0, 5)
      : [];

    const candidates = getOrderedCandidateKeys(
      typeof preferredKeyIndex === 'number' ? preferredKeyIndex : 1,
      { requestKeys: req.body?.aiKeys }
    );
    if (candidates.length === 0) {
      res.status(200).json({
        demoFallback: true,
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    const languageRules = buildNotesLanguageMatrixInstruction(safeSubject);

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
      '3. सभी मुख्य प्रकार / भेद / वर्गीकरण (Every single type/classification/sub-topic explained thoroughly with distinguishing traits — e.g., if topic is समास, cover all 6 types with rules & examples; if Maths/Science, cover all cases/laws/properties)',
      '4. मुख्य सूत्र / नियम / पहचानने की ट्रिक (Key formulas, grammar rules, shortcuts, units, conditions)',
      '5. 4-5 हल किए गए उदाहरण (4 to 5 concrete, fully worked step-by-step examples)',
      '6. बिहार बोर्ड / Exam Important Gold Points (High-yield 1-mark MCQs, 2/3/5-mark board questions, common mistakes to avoid)',
      languageRules,
      'Return JSON with keys: topicName (refined clean topic title), researchBrief (comprehensive detailed plain-text research dossier with zero markdown asterisks).',
    ]
      .filter(Boolean)
      .join('\n');

    interface Stage2ResearchPayload {
      topicName?: string;
      researchBrief?: string;
      __rawText?: string;
    }

    const DEADLINE = Date.now() + AI_STAGE_TIMEOUT_MS;
    const limitHitKeyIds: string[] = [];
    let parsed: Stage2ResearchPayload | null = null;
    let usedKeyId = '';
    let lastError: unknown = null;

    for (const candidate of candidates) {
      const remainingMs = DEADLINE - Date.now();
      if (remainingMs <= 1000) {
        lastError = new Error('AI_TIMEOUT');
        break;
      }

      try {
        if (candidate.provider === 'gemini') {
          const { text } = await callGeminiWithSmart503Fallback({
            apiKey: candidate.apiKey,
            contents: promptText,
            config: {
              maxOutputTokens: 8192,
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  topicName: { type: Type.STRING },
                  researchBrief: { type: Type.STRING },
                },
                required: ['topicName', 'researchBrief'],
              },
            },
            timeoutMs: remainingMs,
          });

          try {
            parsed = extractJsonObject(text) as Stage2ResearchPayload;
          } catch {
            parsed = { topicName: safeTopic, researchBrief: text.trim() };
          }
        } else {
          const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
          const rawObj = (await callOpenAiCompatibleVision({
            endpointUrl: endpoint,
            apiKey: candidate.apiKey,
            provider: candidate.provider,
            prompt: promptText,
            images: [],
            timeoutMs: remainingMs,
            maxTokens: 4096,
            allowRawTextFallback: true,
            task: 'research',
          })) as Stage2ResearchPayload;

          if (rawObj.__rawText) {
            parsed = { topicName: safeTopic, researchBrief: rawObj.__rawText };
          } else {
            parsed = rawObj;
          }
        }

        usedKeyId = candidate.id;
        break;
      } catch (err) {
        lastError = err;
        if (err instanceof Error && err.message === 'AI_TIMEOUT') break;
        const httpStatus = (err as { httpStatus?: number })?.httpStatus;
        if (candidate.id !== '__env_gemini__' && isFailoverTriggerError(err, httpStatus)) {
          candidate.status = 'limit_hit';
          candidate.limitHitDate = serverTodayYMD();
          limitHitKeyIds.push(candidate.id);
        }
      }
    }

    if (!parsed) {
      if (lastError instanceof Error && lastError.message === 'AI_TIMEOUT') {
        res.status(504).json({
          error: 'AI Timeout (10 min limit) — Tap Retry',
          _meta: { limitHitKeyIds },
        });
        return;
      }
      const message = formatServerAiError(lastError, (lastError as { httpStatus?: number })?.httpStatus);
      res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
      return;
    }

    res.json({
      topicName: (parsed.topicName || safeTopic).trim().slice(0, 140),
      researchBrief: ((parsed.researchBrief || '').trim() || safeExtracted || safeTopic).slice(0, 12000),
      _meta: { usedKeyId, limitHitKeyIds },
    });
  } catch (err) {
    const message = formatServerAiError(err);
    res.status(500).json({ error: message });
  }
});

// API CALL #2 (Single-Key Combined Stage 3 = Auto-Homework + Full Study Notes & 2.5D Diagrams in ONE Response)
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
        step_by_step_solution: sol || `चरण 1: ${safeTopic} के मुख्य नियम लागू करें।\nचरण 2: अंतिम उत्तर स्पष्ट लिखें।`,
      });
    }
  }

  // Try JSON fallback if AI wrote JSON inside HOMEWORK_START..END
  if (items.length === 0 && hwRaw.includes('{')) {
    try {
      const obj = extractJsonObject(hwRaw) as {
        auto_homework?: Array<{
          question_text?: string;
          expected_answer?: string;
          step_by_step_solution?: string;
        }>;
      };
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
      // ignore and fall back cleanly below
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

app.post('/api/ai/stage3-combined', async (req, res) => {
  try {
    const {
      extractedText,
      researchBrief,
      topicName,
      subjectName,
      className,
      topicHint,
      preferredKeyIndex,
    } = req.body as {
      extractedText?: string;
      researchBrief?: string;
      topicName?: string;
      subjectName?: string;
      className?: string;
      topicHint?: string;
      preferredKeyIndex?: number;
    };

    const safeExtracted =
      typeof extractedText === 'string' ? extractedText.trim().slice(0, 6000) : '';
    const safeResearch =
      typeof researchBrief === 'string' ? researchBrief.trim().slice(0, 12000) : '';
    const safeClass =
      typeof className === 'string' && className.trim() ? className.trim().slice(0, 60) : 'Class 10';
    const safeSubject =
      typeof subjectName === 'string' && subjectName.trim()
        ? subjectName.trim().slice(0, 60)
        : 'Maths';
    const safeTopic =
      typeof topicHint === 'string' && topicHint.trim()
        ? topicHint.trim().slice(0, 140)
        : typeof topicName === 'string' && topicName.trim()
          ? topicName.trim().slice(0, 140)
          : `${safeSubject} Notes`;

    if (!safeExtracted && !safeResearch && !safeTopic) {
      res.status(400).json({ error: 'Missing topic context for combined generation.' });
      return;
    }

    const candidates = getOrderedCandidateKeys(
      typeof preferredKeyIndex === 'number' ? preferredKeyIndex : 0,
      { requestKeys: req.body?.aiKeys }
    );
    if (candidates.length === 0) {
      res.status(200).json({
        demoFallback: true,
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    const languageRules = buildNotesLanguageMatrixInstruction(safeSubject);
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

    const DEADLINE = Date.now() + AI_STAGE_TIMEOUT_MS;
    try {
      const outcome = await runWithQuotaResilience<{
        hwSection: string;
        parsedFlat: ReturnType<typeof parseDefensiveNotePayload>;
      }>({
        candidates,
        deadlineMs: DEADLINE,
        executor: async (candidate, remainingMs) => {
          let cleaned = '';
          let modelUsed = '';

          if (candidate.provider === 'gemini') {
            const gemRes = await callGeminiWithSmart503Fallback({
              apiKey: candidate.apiKey,
              contents: combinedPrompt,
              config: {
                maxOutputTokens: 5400,
                temperature: 0.4,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              },
              timeoutMs: remainingMs,
              isEnvKey: candidate.id === '__env_gemini__',
            });
            cleaned = scrubRepetitionLoop(gemRes.text);
            modelUsed = gemRes.modelUsed;
          } else {
            const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
            const rawObj = await callOpenAiCompatibleVision({
              endpointUrl: endpoint,
              apiKey: candidate.apiKey,
              provider: candidate.provider,
              prompt: combinedPrompt,
              images: [],
              timeoutMs: remainingMs,
              maxTokens: 4096,
              temperature: 0.4,
              plainTextMode: true,
              allowRawTextFallback: true,
              task: 'notes',
              validateRawOutput: (rawText) => {
                const candidateParts = extractCombinedParts(scrubRepetitionLoop(rawText));
                return (
                  countSubstantiveNoteBlocks(candidateParts.parsedFlat.blocks) >=
                  MIN_SUBSTANTIVE_NOTE_BLOCKS
                );
              },
            });
            cleaned = scrubRepetitionLoop(
              typeof rawObj.__rawText === 'string' ? rawObj.__rawText : JSON.stringify(rawObj)
            );
            modelUsed = typeof rawObj.__modelUsed === 'string' ? rawObj.__modelUsed : '';
          }

          if (!cleaned.trim()) throw new Error('Empty combined output from AI provider');
          const extracted = extractCombinedParts(cleaned);

          // STRICT MINIMUM QUALITY GATE (>= 4 substantive blocks)
          if (countSubstantiveNoteBlocks(extracted.parsedFlat.blocks) < MIN_SUBSTANTIVE_NOTE_BLOCKS) {
            throw new Error('AI returned incomplete notes (< 4 sections) — Tap Retry');
          }

          return { value: extracted, modelUsed };
        },
      });

      const autoHomework = parseCombinedStage3Homework(outcome.value.hwSection, safeTopic);
      const parsedFlat = outcome.value.parsedFlat;

      res.json({
        topic_name: parsedFlat.topic_name,
        short_slug: parsedFlat.short_slug,
        blocks: parsedFlat.blocks,
        raw_flat_text: parsedFlat.raw_flat_text,
        auto_homework: autoHomework,
        _meta: {
          usedKeyId: outcome.usedKeyId,
          usedKeyLabel: outcome.usedKeyLabel,
          modelUsed: outcome.modelUsed,
          switchedFromKeyLabel: outcome.switchedFromKeyLabel,
          rateLimitNotice: outcome.rateLimitNotice,
          limitHitKeyIds: outcome.limitHitKeyIds,
        },
      });
    } catch (err) {
      const limitHitKeyIds = (err as { _limitHitKeyIds?: string[] })?._limitHitKeyIds || [];
      if (err instanceof Error && err.message === 'AI_TIMEOUT') {
        res.status(504).json({
          error: 'AI Timeout (10 min limit) — Tap Retry',
          _meta: { limitHitKeyIds },
        });
        return;
      }
      const message = formatServerAiError(err, (err as { httpStatus?: number })?.httpStatus);
      res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
    }
  } catch (err) {
    const message = formatServerAiError(err);
    res.status(500).json({ error: message });
  }
});

// Stage 3A (Parallel Worker A when 2+ Keys Active, OR Notes-Only Retry): Rich 6-10 Section NCERT/Bihar Board Notes
app.post('/api/ai/stage2-notes', async (req, res) => {
  try {
    const {
      extractedText,
      researchBrief,
      topicName,
      subjectName,
      className,
      topicHint,
      preferredKeyIndex,
    } = req.body as {
      extractedText?: string;
      researchBrief?: string;
      topicName?: string;
      subjectName?: string;
      className?: string;
      topicHint?: string;
      preferredKeyIndex?: number;
    };

    const safeExtracted =
      typeof extractedText === 'string' ? extractedText.trim().slice(0, 6000) : '';
    const safeResearch =
      typeof researchBrief === 'string' ? researchBrief.trim().slice(0, 12000) : '';
    const safeClass =
      typeof className === 'string' && className.trim() ? className.trim().slice(0, 60) : 'Class 10';
    const safeSubject =
      typeof subjectName === 'string' && subjectName.trim()
        ? subjectName.trim().slice(0, 60)
        : 'Maths';
    const safeTopic =
      typeof topicHint === 'string' && topicHint.trim()
        ? topicHint.trim().slice(0, 140)
        : typeof topicName === 'string' && topicName.trim()
          ? topicName.trim().slice(0, 140)
          : `${safeSubject} Notes`;

    if (!safeExtracted && !safeResearch && !safeTopic) {
      res.status(400).json({ error: 'Missing topic context for note generation.' });
      return;
    }

    const candidates = getOrderedCandidateKeys(
      typeof preferredKeyIndex === 'number' ? preferredKeyIndex : 0,
      { requestKeys: req.body?.aiKeys }
    );
    if (candidates.length === 0) {
      res.status(200).json({
        demoFallback: true,
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    const promptText = buildFlatTagNotesPrompt({
      className: safeClass,
      subjectName: safeSubject,
      topicName: safeTopic,
      researchBrief: safeResearch,
      extractedText: safeExtracted,
      isRegen: false,
    });

    const DEADLINE = Date.now() + AI_STAGE_TIMEOUT_MS;
    try {
      const outcome = await runWithQuotaResilience<ReturnType<typeof parseDefensiveNotePayload>>({
        candidates,
        deadlineMs: DEADLINE,
        executor: async (candidate, remainingMs) => {
          let cleaned = '';
          let modelUsed = '';

          if (candidate.provider === 'gemini') {
            const gemRes = await callGeminiWithSmart503Fallback({
              apiKey: candidate.apiKey,
              contents: promptText,
              config: {
                maxOutputTokens: 4096,
                temperature: 0.4,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              },
              timeoutMs: remainingMs,
              isEnvKey: candidate.id === '__env_gemini__',
            });
            cleaned = scrubRepetitionLoop(gemRes.text);
            modelUsed = gemRes.modelUsed;
          } else {
            const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
            const rawObj = await callOpenAiCompatibleVision({
              endpointUrl: endpoint,
              apiKey: candidate.apiKey,
              provider: candidate.provider,
              prompt: promptText,
              images: [],
              timeoutMs: remainingMs,
              maxTokens: 4096,
              temperature: 0.4,
              plainTextMode: true,
              allowRawTextFallback: true,
              task: 'notes',
              validateRawOutput: (rawText) => {
                const candidateParsed = parseDefensiveNotePayload(
                  scrubRepetitionLoop(rawText),
                  safeTopic,
                  safeSubject
                );
                return (
                  countSubstantiveNoteBlocks(candidateParsed.blocks) >=
                  MIN_SUBSTANTIVE_NOTE_BLOCKS
                );
              },
            });
            cleaned = scrubRepetitionLoop(
              typeof rawObj.__rawText === 'string' ? rawObj.__rawText : JSON.stringify(rawObj)
            );
            modelUsed = typeof rawObj.__modelUsed === 'string' ? rawObj.__modelUsed : '';
          }

          if (!cleaned.trim()) throw new Error('Empty note output from AI provider');
          const parsedFlat = parseDefensiveNotePayload(cleaned, safeTopic, safeSubject);

          // STRICT MINIMUM QUALITY GATE (>= 4 substantive blocks)
          if (countSubstantiveNoteBlocks(parsedFlat.blocks) < MIN_SUBSTANTIVE_NOTE_BLOCKS) {
            throw new Error('AI returned incomplete notes (< 4 sections) — Tap Retry');
          }

          return { value: parsedFlat, modelUsed };
        },
      });

      const parsedFlat = outcome.value;

      res.json({
        topic_name: parsedFlat.topic_name,
        short_slug: parsedFlat.short_slug,
        blocks: parsedFlat.blocks,
        raw_flat_text: parsedFlat.raw_flat_text,
        _meta: {
          usedKeyId: outcome.usedKeyId,
          usedKeyLabel: outcome.usedKeyLabel,
          modelUsed: outcome.modelUsed,
          switchedFromKeyLabel: outcome.switchedFromKeyLabel,
          rateLimitNotice: outcome.rateLimitNotice,
          limitHitKeyIds: outcome.limitHitKeyIds,
        },
      });
    } catch (err) {
      const limitHitKeyIds = (err as { _limitHitKeyIds?: string[] })?._limitHitKeyIds || [];
      if (err instanceof Error && err.message === 'AI_TIMEOUT') {
        res.status(504).json({
          error: 'AI Timeout (10 min limit) — Tap Retry',
          _meta: { limitHitKeyIds },
        });
        return;
      }
      const message = formatServerAiError(err, (err as { httpStatus?: number })?.httpStatus);
      res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
    }
  } catch (err) {
    const message = formatServerAiError(err);
    res.status(500).json({ error: message });
  }
});

// Stage 3C (Dedicated Fast Interactive Diagram Blueprint Call ~800-1200 tokens):
// Outputs 1-2 structured JSON `diagram_blueprint` objects using our 7 Universal Archetypes
app.post('/api/ai/stage3-diagrams', async (req, res) => {
  try {
    const {
      extractedText,
      researchBrief,
      topicName,
      subjectName,
      className,
      preferredKeyIndex,
    } = req.body as {
      extractedText?: string;
      researchBrief?: string;
      topicName?: string;
      subjectName?: string;
      className?: string;
      preferredKeyIndex?: number;
    };

    const safeExtracted =
      typeof extractedText === 'string' ? extractedText.trim().slice(0, 2400) : '';
    const safeResearch =
      typeof researchBrief === 'string' ? researchBrief.trim().slice(0, 4200) : '';
    const safeClass =
      typeof className === 'string' && className.trim() ? className.trim().slice(0, 60) : 'Class 10';
    const safeSubject =
      typeof subjectName === 'string' && subjectName.trim()
        ? subjectName.trim().slice(0, 60)
        : 'Science';
    const safeTopic =
      typeof topicName === 'string' && topicName.trim()
        ? topicName.trim().slice(0, 140)
        : `${safeSubject} Topic`;

    const candidates = getOrderedCandidateKeys(
      typeof preferredKeyIndex === 'number' ? preferredKeyIndex : 0,
      { requestKeys: req.body?.aiKeys }
    );
    if (candidates.length === 0) {
      res.status(200).json({
        demoFallback: true,
        diagrams: [],
        error: 'AI key is not configured on the server.',
      });
      return;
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
      const parsed = extractJsonObject(cleaned) as {
        diagrams?: unknown[];
        diagram_blueprint?: unknown;
        archetype?: unknown;
      };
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

    const DEADLINE = Date.now() + 90_000;
    try {
      const outcome = await runWithQuotaResilience({
        candidates,
        deadlineMs: DEADLINE,
        executor: async (candidate, remainingMs) => {
          let rawText = '';
          let modelUsed = '';

          if (candidate.provider === 'gemini') {
            const gemRes = await callGeminiWithSmart503Fallback({
              apiKey: candidate.apiKey,
              contents: promptText,
              config: {
                responseMimeType: 'application/json',
                maxOutputTokens: 1600,
                temperature: 0.35,
                thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              },
              timeoutMs: remainingMs,
              isEnvKey: candidate.id === '__env_gemini__',
            });
            rawText = gemRes.text;
            modelUsed = gemRes.modelUsed;
          } else {
            const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
            const rawObj = await callOpenAiCompatibleVision({
              endpointUrl: endpoint,
              apiKey: candidate.apiKey,
              provider: candidate.provider,
              prompt: promptText,
              images: [],
              timeoutMs: remainingMs,
              maxTokens: 1600,
              temperature: 0.35,
              plainTextMode: false,
              allowRawTextFallback: true,
              task: 'notes',
              validateRawOutput: (txt) => {
                try {
                  return parseBlueprintsFromRaw(txt).length > 0;
                } catch {
                  return false;
                }
              },
            });
            rawText =
              typeof rawObj.__rawText === 'string' ? rawObj.__rawText : JSON.stringify(rawObj);
            modelUsed = typeof rawObj.__modelUsed === 'string' ? rawObj.__modelUsed : '';
          }

          const diagrams = parseBlueprintsFromRaw(rawText);
          if (diagrams.length === 0) {
            throw new Error('Could not build diagram blueprint JSON — Tap Retry');
          }
          return { value: diagrams, modelUsed };
        },
      });

      res.json({
        diagrams: outcome.value,
        _meta: {
          usedKeyId: outcome.usedKeyId,
          usedKeyLabel: outcome.usedKeyLabel,
          modelUsed: outcome.modelUsed,
          switchedFromKeyLabel: outcome.switchedFromKeyLabel,
          rateLimitNotice: outcome.rateLimitNotice,
          limitHitKeyIds: outcome.limitHitKeyIds,
        },
      });
    } catch (err) {
      const limitHitKeyIds = (err as { _limitHitKeyIds?: string[] })?._limitHitKeyIds || [];
      const message = formatServerAiError(err, (err as { httpStatus?: number })?.httpStatus);
      res.status(500).json({ error: message, diagrams: [], _meta: { limitHitKeyIds } });
    }
  } catch (err) {
    const message = formatServerAiError(err);
    res.status(500).json({ error: message, diagrams: [] });
  }
});

// Stage 3B (Parallel Worker B when 2+ Keys Active, OR Homework-Only Retry): Deep Conceptual AI Homework
app.post('/api/ai/stage3-homework', async (req, res) => {
  try {
    const {
      extractedText,
      researchBrief,
      noteText,
      topicName,
      subjectName,
      className,
      preferredKeyIndex,
    } = req.body as {
      extractedText?: string;
      researchBrief?: string;
      noteText?: string;
      topicName?: string;
      subjectName?: string;
      className?: string;
      preferredKeyIndex?: number;
    };

    const safeContext =
      typeof researchBrief === 'string' && researchBrief.trim()
        ? researchBrief.trim().slice(0, 9000)
        : typeof extractedText === 'string' && extractedText.trim()
          ? extractedText.trim().slice(0, 8000)
          : typeof noteText === 'string'
            ? noteText.trim().slice(0, 6000)
            : '';
    const safeClass =
      typeof className === 'string' && className.trim() ? className.trim().slice(0, 60) : 'Class 10';
    const safeSubject =
      typeof subjectName === 'string' && subjectName.trim()
        ? subjectName.trim().slice(0, 60)
        : 'Maths';
    const safeTopic =
      typeof topicName === 'string' && topicName.trim()
        ? topicName.trim().slice(0, 140)
        : `${safeSubject} Notes`;

    if (!safeContext && !safeTopic) {
      res.status(400).json({ error: 'Missing topic context for homework generation.' });
      return;
    }

    const candidates = getOrderedCandidateKeys(
      typeof preferredKeyIndex === 'number' ? preferredKeyIndex : 1,
      { requestKeys: req.body?.aiKeys }
    );
    if (candidates.length === 0) {
      res.status(200).json({
        demoFallback: true,
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    const languageRules = buildNotesLanguageMatrixInstruction(safeSubject);

    const promptText = [
      'You are an experienced Indian coaching teacher performing Stage 3B (Parallel Worker B — Deep Conceptual AI Homework Generation).',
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
    ].join('\n');

    interface Stage3Payload {
      auto_homework?: Array<{
        question_text?: string;
        expected_answer?: string;
        step_by_step_solution?: string;
      }>;
      __rawText?: string;
    }

    const DEADLINE = Date.now() + AI_STAGE_TIMEOUT_MS;
    try {
      const outcome = await runWithQuotaResilience<Stage3Payload>({
        candidates,
        deadlineMs: DEADLINE,
        executor: async (candidate, remainingMs) => {
          if (candidate.provider === 'gemini') {
            const { text, modelUsed } = await callGeminiWithSmart503Fallback({
              apiKey: candidate.apiKey,
              contents: promptText,
              config: {
                maxOutputTokens: 3200,
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    auto_homework: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          question_text: { type: Type.STRING },
                          expected_answer: { type: Type.STRING },
                          step_by_step_solution: { type: Type.STRING },
                        },
                        required: ['question_text', 'expected_answer', 'step_by_step_solution'],
                      },
                    },
                  },
                  required: ['auto_homework'],
                },
              },
              timeoutMs: remainingMs,
              isEnvKey: candidate.id === '__env_gemini__',
            });

            try {
              return { value: extractJsonObject(text) as Stage3Payload, modelUsed };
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
                modelUsed,
              };
            }
          }

          const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
          const rawObj = (await callOpenAiCompatibleVision({
            endpointUrl: endpoint,
            apiKey: candidate.apiKey,
            provider: candidate.provider,
            prompt: `${promptText}\n\nReturn JSON with key: auto_homework (array of 2-3 objects with question_text, expected_answer, step_by_step_solution).`,
            images: [],
            timeoutMs: remainingMs,
            maxTokens: 3200,
            allowRawTextFallback: true,
            task: 'notes',
          })) as Stage3Payload & { __modelUsed?: string };

          if (rawObj.__rawText) {
            return {
              value: {
                auto_homework: [
                  {
                    question_text: `${safeTopic} की मुख्य अवधारणा और नियम को उदाहरण सहित स्पष्ट कीजिए।`,
                    expected_answer: rawObj.__rawText.slice(0, 240),
                    step_by_step_solution: rawObj.__rawText.slice(0, 900),
                  },
                ],
              },
              modelUsed: rawObj.__modelUsed,
            };
          }
          return { value: rawObj, modelUsed: rawObj.__modelUsed };
        },
      });

      res.json({
        auto_homework: Array.isArray(outcome.value.auto_homework)
          ? outcome.value.auto_homework
          : [],
        _meta: {
          usedKeyId: outcome.usedKeyId,
          usedKeyLabel: outcome.usedKeyLabel,
          modelUsed: outcome.modelUsed,
          switchedFromKeyLabel: outcome.switchedFromKeyLabel,
          rateLimitNotice: outcome.rateLimitNotice,
          limitHitKeyIds: outcome.limitHitKeyIds,
        },
      });
    } catch (err) {
      const limitHitKeyIds = (err as { _limitHitKeyIds?: string[] })?._limitHitKeyIds || [];
      if (err instanceof Error && err.message === 'AI_TIMEOUT') {
        res.status(504).json({
          error: 'AI Timeout (10 min limit) — Tap Retry',
          _meta: { limitHitKeyIds },
        });
        return;
      }
      const message = formatServerAiError(err, (err as { httpStatus?: number })?.httpStatus);
      res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
    }
  } catch (err) {
    const message = formatServerAiError(err);
    res.status(500).json({ error: message });
  }
});

// =========================================================================
// TEST FEED PHASE A — 3-STAGE ADAPTIVE TEST GENERATION (analyze | research | questions)
// =========================================================================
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

app.post('/api/ai/generate-test-questions', async (req, res) => {
  try {
    const {
      stage,
      title,
      subject,
      className,
      description,
      lesson,
      fromClassBook,
      totalQuestions,
      sourceTexts,
      sourceUrls,
      images,
      weakTopics,
      contextSummary,
      preferredKeyIndex,
      studentKeys,
      requireStudentKeys,
    } = req.body as {
      stage?: 'analyze' | 'research' | 'questions';
      title?: string;
      subject?: string;
      className?: string;
      description?: string;
      lesson?: string;
      fromClassBook?: boolean;
      totalQuestions?: number;
      sourceTexts?: string[];
      sourceUrls?: string[];
      images?: Array<{ base64?: string; mimeType?: string }>;
      weakTopics?: string[];
      contextSummary?: string;
      preferredKeyIndex?: number;
      studentKeys?: unknown;
      requireStudentKeys?: boolean;
    };

    const safeStage = stage === 'research' || stage === 'questions' ? stage : 'analyze';
    const defaultKeyIdx = safeStage === 'analyze' ? 0 : safeStage === 'research' ? 1 : 2;

    const isStudentByok = Boolean(requireStudentKeys) || Array.isArray(studentKeys);
    const candidates = isStudentByok
      ? sanitizeEphemeralStudentKeys(studentKeys)
      : getOrderedCandidateKeys(
          typeof preferredKeyIndex === 'number' ? preferredKeyIndex : defaultKeyIdx,
          { requestKeys: req.body?.aiKeys }
        );

    if (candidates.length === 0) {
      if (isStudentByok) {
        res.status(400).json({
          error: 'No valid student API key found. Add a free key in Profile → Setting → API Setup.',
        });
        return;
      }
      res.json({ demoFallback: true });
      return;
    }

    const safeTitle = (title || '').trim().slice(0, 140) || 'Practice Test';
    const safeSubject = (subject || '').trim().slice(0, 60) || 'General';
    const safeClass = (className || '').trim().slice(0, 40) || 'Class 10';
    const safeDesc = (description || '').trim().slice(0, 1800);
    const safeLesson = (lesson || '').trim().slice(0, 140);
    const safeTotal = Math.max(5, Math.min(30, Number(totalQuestions) || 10));
    const safeTexts = (Array.isArray(sourceTexts) ? sourceTexts : [])
      .map((t) => String(t || '').trim().slice(0, 4000))
      .filter(Boolean)
      .slice(0, 5);
    const safeUrls = (Array.isArray(sourceUrls) ? sourceUrls : [])
      .map((u) => String(u || '').trim().slice(0, 300))
      .filter(Boolean)
      .slice(0, 5);
    const safeWeak = (Array.isArray(weakTopics) ? weakTopics : [])
      .map((w) => String(w || '').trim().slice(0, 80))
      .filter(Boolean)
      .slice(0, 6);
    const safeContext = (contextSummary || '').trim().slice(0, 2200);

    const normalizedImages =
      safeStage === 'analyze'
        ? (Array.isArray(images) ? images : [])
            .slice(0, 5)
            .map((img) => ({
              base64: String(img.base64 || '').replace(/^data:[^;]+;base64,/, '').trim(),
              mimeType: img.mimeType || 'image/jpeg',
            }))
            .filter((img) => img.base64.length > 0)
        : [];

    const DEADLINE = Date.now() + 600_000;
    const limitHitKeyIds: string[] = [];
    let usedKeyId = '';
    let lastError: unknown = null;

    if (safeStage === 'analyze') {
      const promptText = [
        'You are an Indian school coaching academic analyst preparing a custom adaptive MCQ test.',
        `Class: ${safeClass}`,
        `Subject: ${safeSubject}`,
        `Test Name: ${safeTitle}`,
        fromClassBook && safeLesson ? `Class Book Lesson: ${safeLesson}` : '',
        safeDesc ? `Topic Description: ${safeDesc}` : '',
        safeUrls.length ? `Reference URLs: ${safeUrls.join(', ')}` : '',
        safeTexts.length ? `Extracted Source Text:\n${safeTexts.join('\n---\n').slice(0, 9000)}` : '',
        'Extract key study concepts, definitions, formulas, and subtopics from the entered details and any attached study images/sources.',
        'NEVER use markdown symbols (*, #, ```). Keep keyPoints concise and accurate.',
      ]
        .filter(Boolean)
        .join('\n');

      interface AnalyzePayload {
        isValid?: boolean;
        cleanedTopic?: string;
        keyPoints?: string[];
        extractedSummary?: string;
      }
      let parsed: AnalyzePayload | null = null;

      for (const candidate of candidates) {
        const remainingMs = DEADLINE - Date.now();
        if (remainingMs <= 1000) {
          lastError = new Error('AI_TIMEOUT');
          break;
        }
        try {
          if (candidate.provider === 'gemini') {
            const parts: Array<
              { inlineData: { mimeType: string; data: string } } | { text: string }
            > = [
              ...normalizedImages.map((img) => ({
                inlineData: { mimeType: img.mimeType, data: img.base64 },
              })),
              { text: promptText },
            ];
            const gemRes = await callGeminiWithSmart503Fallback({
              apiKey: candidate.apiKey,
              contents: { parts },
              config: {
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    isValid: { type: Type.BOOLEAN },
                    cleanedTopic: { type: Type.STRING },
                    keyPoints: { type: Type.ARRAY, items: { type: Type.STRING } },
                    extractedSummary: { type: Type.STRING },
                  },
                  required: ['isValid', 'cleanedTopic', 'keyPoints', 'extractedSummary'],
                },
              },
              timeoutMs: remainingMs,
            });
            parsed = extractJsonObject(gemRes.text || '{}') as AnalyzePayload;
          } else {
            const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
            parsed = (await callOpenAiCompatibleVision({
              endpointUrl: endpoint,
              apiKey: candidate.apiKey,
              provider: candidate.provider,
              prompt: `${promptText}\n\nReturn JSON with keys: isValid (boolean), cleanedTopic (string), keyPoints (string[]), extractedSummary (string).`,
              images: normalizedImages,
              timeoutMs: remainingMs,
              task: 'research',
            })) as AnalyzePayload;
          }
          usedKeyId = candidate.id;
          break;
        } catch (err) {
          lastError = err;
          if (err instanceof Error && err.message === 'AI_TIMEOUT') break;
          const httpStatus = (err as { status?: number; httpStatus?: number })?.status ??
            (err as { httpStatus?: number })?.httpStatus;
          if (candidate.id !== '__env_gemini__' && isFailoverTriggerError(err, httpStatus)) {
            if (!isStudentByok) {
              candidate.status = 'limit_hit';
              candidate.limitHitDate = serverTodayYMD();
            }
            if (is429RateLimitError(err, httpStatus) || !isStudentByok) {
              limitHitKeyIds.push(candidate.id);
            }
          }
        }
      }

      if (!parsed) {
        const message = formatServerAiError(lastError, (lastError as { httpStatus?: number })?.httpStatus);
        res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
        return;
      }

      res.json({
        isValid: parsed.isValid !== false,
        cleanedTopic: (parsed.cleanedTopic || safeTitle).trim().slice(0, 140),
        keyPoints: Array.isArray(parsed.keyPoints)
          ? parsed.keyPoints.map((k) => String(k || '').trim()).filter(Boolean).slice(0, 10)
          : [],
        extractedSummary: (parsed.extractedSummary || safeDesc || safeTitle).trim().slice(0, 1500),
        _meta: { usedKeyId, limitHitKeyIds },
      });
      return;
    }

    if (safeStage === 'research') {
      const promptText = [
        'You are a senior Indian board curriculum researcher.',
        `Class: ${safeClass} | Subject: ${safeSubject} | Test: ${safeTitle}`,
        fromClassBook && safeLesson ? `Book Lesson: ${safeLesson}` : '',
        safeContext ? `Analyzed Source Points:\n${safeContext}` : '',
        safeDesc ? `Student Description: ${safeDesc}` : '',
        'Synthesize a compact, high-value study knowledge brief (maximum 1,400 characters) combining NCERT/state board concepts, key formulas, and conceptual traps so adaptive MCQs can be generated cleanly.',
        'Plain text only — zero markdown symbols (*, #, ```).',
      ]
        .filter(Boolean)
        .join('\n');

      interface ResearchPayload {
        sourceContextSummary?: string;
        coreConcepts?: string[];
      }
      let parsed: ResearchPayload | null = null;

      for (const candidate of candidates) {
        const remainingMs = DEADLINE - Date.now();
        if (remainingMs <= 1000) {
          lastError = new Error('AI_TIMEOUT');
          break;
        }
        try {
          if (candidate.provider === 'gemini') {
            const gemRes = await callGeminiWithSmart503Fallback({
              apiKey: candidate.apiKey,
              contents: promptText,
              config: {
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.OBJECT,
                  properties: {
                    sourceContextSummary: { type: Type.STRING },
                    coreConcepts: { type: Type.ARRAY, items: { type: Type.STRING } },
                  },
                  required: ['sourceContextSummary', 'coreConcepts'],
                },
              },
              timeoutMs: remainingMs,
            });
            parsed = extractJsonObject(gemRes.text || '{}') as ResearchPayload;
          } else {
            const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
            parsed = (await callOpenAiCompatibleVision({
              endpointUrl: endpoint,
              apiKey: candidate.apiKey,
              provider: candidate.provider,
              prompt: `${promptText}\n\nReturn JSON with keys: sourceContextSummary (string <= 1400 chars), coreConcepts (string[]).`,
              images: [],
              timeoutMs: remainingMs,
              task: 'research',
            })) as ResearchPayload;
          }
          usedKeyId = candidate.id;
          break;
        } catch (err) {
          lastError = err;
          if (err instanceof Error && err.message === 'AI_TIMEOUT') break;
          const httpStatus = (err as { status?: number; httpStatus?: number })?.status ??
            (err as { httpStatus?: number })?.httpStatus;
          if (candidate.id !== '__env_gemini__' && isFailoverTriggerError(err, httpStatus)) {
            if (!isStudentByok) {
              candidate.status = 'limit_hit';
              candidate.limitHitDate = serverTodayYMD();
            }
            if (is429RateLimitError(err, httpStatus) || !isStudentByok) {
              limitHitKeyIds.push(candidate.id);
            }
          }
        }
      }

      if (!parsed) {
        const message = formatServerAiError(lastError, (lastError as { httpStatus?: number })?.httpStatus);
        res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
        return;
      }

      res.json({
        sourceContextSummary: (parsed.sourceContextSummary || safeContext || safeTitle)
          .trim()
          .slice(0, 1500),
        coreConcepts: Array.isArray(parsed.coreConcepts)
          ? parsed.coreConcepts.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 8)
          : [],
        _meta: { usedKeyId, limitHitKeyIds },
      });
      return;
    }

    // STAGE 3: GENERATE FIRST 5 ADAPTIVE MCQ QUESTIONS
    const languageRules = buildBiharSubjectLanguageInstruction(safeSubject);
    const promptText = [
      'You are an expert Bihar board & Indian coaching test paper designer.',
      `Class: ${safeClass} | Subject: ${safeSubject} | Test Name: ${safeTitle} (Total target: ${safeTotal} Qs — generate ONLY the FIRST 5 questions right now).`,
      fromClassBook && safeLesson ? `Book Lesson: ${safeLesson}` : '',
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
    let parsed: QuestionsPayload | null = null;

    for (const candidate of candidates) {
      const remainingMs = DEADLINE - Date.now();
      if (remainingMs <= 1000) {
        lastError = new Error('AI_TIMEOUT');
        break;
      }
      try {
        if (candidate.provider === 'gemini') {
          const gemRes = await callGeminiWithSmart503Fallback({
            apiKey: candidate.apiKey,
            contents: promptText,
            config: {
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  questions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        questionText: { type: Type.STRING },
                        options: { type: Type.ARRAY, items: { type: Type.STRING } },
                        correctIndex: { type: Type.INTEGER },
                        difficulty: { type: Type.STRING },
                        explanation: { type: Type.STRING },
                      },
                      required: [
                        'questionText',
                        'options',
                        'correctIndex',
                        'difficulty',
                        'explanation',
                      ],
                    },
                  },
                },
                required: ['questions'],
              },
            },
            timeoutMs: remainingMs,
          });
          parsed = extractJsonObject(gemRes.text || '{}') as QuestionsPayload;
        } else {
          const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
          parsed = (await callOpenAiCompatibleVision({
            endpointUrl: endpoint,
            apiKey: candidate.apiKey,
            provider: candidate.provider,
            prompt: `${promptText}\n\nReturn JSON with key: questions (array of 5 objects with questionText, options [4 strings], correctIndex 0..3, difficulty "easy"|"medium"|"hard", explanation).`,
            images: [],
            timeoutMs: remainingMs,
            task: 'notes',
          })) as QuestionsPayload;
        }
        usedKeyId = candidate.id;
        break;
      } catch (err) {
        lastError = err;
        if (err instanceof Error && err.message === 'AI_TIMEOUT') break;
        const httpStatus = (err as { status?: number; httpStatus?: number })?.status ??
          (err as { httpStatus?: number })?.httpStatus;
        if (candidate.id !== '__env_gemini__' && isFailoverTriggerError(err, httpStatus)) {
          if (!isStudentByok) {
            candidate.status = 'limit_hit';
            candidate.limitHitDate = serverTodayYMD();
          }
          if (is429RateLimitError(err, httpStatus) || !isStudentByok) {
            limitHitKeyIds.push(candidate.id);
          }
        }
      }
    }

    if (!parsed) {
      const message = formatServerAiError(lastError, (lastError as { httpStatus?: number })?.httpStatus);
      res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
      return;
    }

    res.json({
      questions: Array.isArray(parsed.questions) ? parsed.questions.slice(0, 5) : [],
      _meta: { usedKeyId, limitHitKeyIds },
    });
  } catch (err) {
    const message = formatServerAiError(err);
    res.status(500).json({ error: message });
  }
});

// =========================================================================
// TEST FEED PHASE B — ROLLING ADAPTIVE QUESTION BATCH GENERATOR
// =========================================================================
app.post('/api/ai/generate-test-batch', async (req, res) => {
  try {
    const {
      title,
      subject,
      className,
      sourceContextSummary,
      existingStems,
      targetDifficulty,
      count,
      preferredKeyIndex,
      studentKeys,
      requireStudentKeys,
    } = req.body as {
      title?: string;
      subject?: string;
      className?: string;
      sourceContextSummary?: string;
      existingStems?: string[];
      targetDifficulty?: 'easy' | 'medium' | 'hard';
      count?: number;
      preferredKeyIndex?: number;
      studentKeys?: unknown;
      requireStudentKeys?: boolean;
    };

    const isStudentByok = Boolean(requireStudentKeys) || Array.isArray(studentKeys);
    const candidates = isStudentByok
      ? sanitizeEphemeralStudentKeys(studentKeys)
      : getOrderedCandidateKeys(
          typeof preferredKeyIndex === 'number' ? preferredKeyIndex : 2,
          { requestKeys: req.body?.aiKeys }
        );
    if (candidates.length === 0) {
      if (isStudentByok) {
        res.status(400).json({
          error: 'No valid student API key found. Add a free key in Profile → Setting → API Setup.',
        });
        return;
      }
      res.json({ demoFallback: true });
      return;
    }

    const safeTitle = (title || '').trim().slice(0, 140) || 'Practice Test';
    const safeSubject = (subject || '').trim().slice(0, 60) || 'General';
    const safeClass = (className || '').trim().slice(0, 40) || 'Class 10';
    const safeContext = (sourceContextSummary || '').trim().slice(0, 1800);
    const safeDiff: 'easy' | 'medium' | 'hard' =
      targetDifficulty === 'easy' || targetDifficulty === 'hard' ? targetDifficulty : 'medium';
    const safeCount = Math.max(1, Math.min(5, Math.round(Number(count) || 5)));
    const safeStems = (Array.isArray(existingStems) ? existingStems : [])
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

    const DEADLINE = Date.now() + 90_000;
    const limitHitKeyIds: string[] = [];
    let parsed: BatchPayload | null = null;
    let usedKeyId = '';
    let lastError: unknown = null;

    for (const candidate of candidates) {
      const remainingMs = DEADLINE - Date.now();
      if (remainingMs <= 1000) {
        lastError = new Error('AI_TIMEOUT');
        break;
      }
      try {
        if (candidate.provider === 'gemini') {
          const gemRes = await callGeminiWithSmart503Fallback({
            apiKey: candidate.apiKey,
            contents: promptText,
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  questions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        questionText: { type: Type.STRING },
                        options: { type: Type.ARRAY, items: { type: Type.STRING } },
                        correctIndex: { type: Type.INTEGER },
                        difficulty: { type: Type.STRING },
                        explanation: { type: Type.STRING },
                      },
                      required: [
                        'questionText',
                        'options',
                        'correctIndex',
                        'difficulty',
                        'explanation',
                      ],
                    },
                  },
                },
                required: ['questions'],
              },
            },
            timeoutMs: remainingMs,
          });
          parsed = extractJsonObject(gemRes.text || '{}') as BatchPayload;
        } else {
          const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
          parsed = (await callOpenAiCompatibleVision({
            endpointUrl: endpoint,
            apiKey: candidate.apiKey,
            provider: candidate.provider,
            prompt: `${promptText}\n\nReturn JSON with key: questions (array of ${safeCount} objects with questionText, options [4 strings], correctIndex 0..3, difficulty, explanation).`,
            images: [],
            timeoutMs: remainingMs,
            task: 'notes',
          })) as BatchPayload;
        }
        usedKeyId = candidate.id;
        break;
      } catch (err) {
        lastError = err;
        if (err instanceof Error && err.message === 'AI_TIMEOUT') break;
        const httpStatus = (err as { status?: number; httpStatus?: number })?.status ??
          (err as { httpStatus?: number })?.httpStatus;
        if (candidate.id !== '__env_gemini__' && isFailoverTriggerError(err, httpStatus)) {
          if (!isStudentByok) {
            candidate.status = 'limit_hit';
            candidate.limitHitDate = serverTodayYMD();
          }
          if (is429RateLimitError(err, httpStatus) || !isStudentByok) {
            limitHitKeyIds.push(candidate.id);
          }
        }
      }
    }

    if (!parsed) {
      const message = formatServerAiError(lastError, (lastError as { httpStatus?: number })?.httpStatus);
      res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
      return;
    }

    res.json({
      questions: Array.isArray(parsed.questions) ? parsed.questions.slice(0, safeCount) : [],
      _meta: { usedKeyId, limitHitKeyIds },
    });
  } catch (err) {
    const message = formatServerAiError(err);
    res.status(500).json({ error: message });
  }
});

// =========================================================================
// TEST FEED PHASE B — FAST HINDI <-> ENGLISH WORD MEANING DICTIONARY
// =========================================================================
app.post('/api/ai/word-meaning', async (req, res) => {
  try {
    const { word, contextSentence } = req.body as {
      word?: string;
      contextSentence?: string;
    };

    const safeWord = (word || '').trim().slice(0, 80);
    if (!safeWord) {
      res.status(400).json({ error: 'Word is required.' });
      return;
    }
    const safeCtx = (contextSentence || '').trim().slice(0, 260);

    const candidates = getOrderedCandidateKeys(0, { requestKeys: req.body?.aiKeys });
    if (candidates.length === 0) {
      res.json({ demoFallback: true });
      return;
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
    ]
      .filter(Boolean)
      .join('\n');

    interface WordPayload {
      translation?: string;
      meaning?: string;
    }

    const DEADLINE = Date.now() + 18_000;
    const limitHitKeyIds: string[] = [];
    let parsed: WordPayload | null = null;
    let usedKeyId = '';
    let lastError: unknown = null;

    for (const candidate of candidates) {
      const remainingMs = DEADLINE - Date.now();
      if (remainingMs <= 1000) {
        lastError = new Error('AI_TIMEOUT');
        break;
      }
      try {
        if (candidate.provider === 'gemini') {
          const ai = new GoogleGenAI({
            apiKey: candidate.apiKey,
            httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
          });
          let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
          const timeoutPromise = new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(() => reject(new Error('AI_TIMEOUT')), remainingMs);
          });
          let response;
          try {
            response = await Promise.race([
              ai.models.generateContent({
                model: 'gemini-4-hydrogen',
                contents: promptText,
                config: {
                  thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
                  responseMimeType: 'application/json',
                  responseSchema: {
                    type: Type.OBJECT,
                    properties: {
                      translation: { type: Type.STRING },
                      meaning: { type: Type.STRING },
                    },
                    required: ['translation', 'meaning'],
                  },
                },
              }),
              timeoutPromise,
            ]);
          } finally {
            if (timeoutHandle) clearTimeout(timeoutHandle);
          }
          parsed = extractJsonObject((response.text ?? '{}').trim()) as WordPayload;
        } else {
          const endpoint = resolveOpenAiEndpoint(candidate.provider, candidate.baseUrl);
          parsed = (await callOpenAiCompatibleVision({
            endpointUrl: endpoint,
            apiKey: candidate.apiKey,
            provider: candidate.provider,
            prompt: `${promptText}\n\nReturn JSON with keys: translation (string), meaning (string).`,
            images: [],
            timeoutMs: remainingMs,
            task: 'general',
          })) as WordPayload;
        }
        usedKeyId = candidate.id;
        break;
      } catch (err) {
        lastError = err;
        if (err instanceof Error && err.message === 'AI_TIMEOUT') break;
        const httpStatus = (err as { httpStatus?: number })?.httpStatus;
        if (candidate.id !== '__env_gemini__' && isFailoverTriggerError(err, httpStatus)) {
          candidate.status = 'limit_hit';
          candidate.limitHitDate = serverTodayYMD();
          limitHitKeyIds.push(candidate.id);
        }
      }
    }

    if (!parsed) {
      const message = formatServerAiError(lastError, (lastError as { httpStatus?: number })?.httpStatus);
      res.status(500).json({ error: message, _meta: { limitHitKeyIds } });
      return;
    }

    res.json({
      translation: String(parsed.translation || '').trim().slice(0, 60),
      meaning: String(parsed.meaning || '').trim().slice(0, 260),
      _meta: { usedKeyId, limitHitKeyIds },
    });
  } catch (err) {
    const message = formatServerAiError(err);
    res.status(500).json({ error: message });
  }
});

// =========================================================================
// ADMIN-ONCE GEMINI HD STUDIO TTS GENERATOR (Subject-Wise 6 Voices)
// =========================================================================
const ALLOWED_STUDIO_TTS_VOICES = new Set([
  'Aoede',
  'Kore',
  'Leda',
  'Charon',
  'Puck',
  'Fenrir',
]);

function wrapRawPcmInWavHeader(pcmBuffer: Buffer, sampleRate = 24000, numChannels = 1, bitsPerSample = 16): Buffer {
  // If already starts with "RIFF", return as-is
  if (
    pcmBuffer.length >= 12 &&
    pcmBuffer.toString('ascii', 0, 4) === 'RIFF' &&
    pcmBuffer.toString('ascii', 8, 12) === 'WAVE'
  ) {
    return pcmBuffer;
  }
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = pcmBuffer.length;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcmBuffer]);
}

function parseSampleRateFromMime(mimeType: string): number {
  const m = /rate=(\d{4,6})/i.exec(mimeType || '');
  if (m) {
    const parsed = Number(m[1]);
    if (parsed >= 8000 && parsed <= 48000) return parsed;
  }
  return 24000;
}

app.post('/api/gemini/tts', async (req, res) => {
  try {
    const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    const rawVoice = typeof req.body?.voiceName === 'string' ? req.body.voiceName.trim() : 'Aoede';
    const voiceName = ALLOWED_STUDIO_TTS_VOICES.has(rawVoice) ? rawVoice : 'Aoede';

    if (!rawText) {
      res.status(400).json({ error: 'Text is required for studio voice generation.' });
      return;
    }

    const cleanText = rawText.slice(0, 900);
    const ttsPrompt = `Speak the following Indian classroom coaching documentary explanation in warm, natural, clear, enthusiastic Hindi (Hinglish for English/science terms) with smooth expressive pacing and zero robotic pauses:\n\n${cleanText}`;

    // Collect available Gemini keys: request-supplied keys first (Vercel cold-start safe), then synced pool + server env fallback
    const today = serverTodayYMD();
    const now = Date.now();
    const requestGeminiKeys = sanitizeRequestAiKeys(req.body?.aiKeys);
    const mergedTtsPool: ServerAiKeyEntry[] = [];
    const seenTtsApiKeys = new Set<string>();
    for (const k of [...requestGeminiKeys, ...serverAiKeyPool]) {
      const trimmed = k.apiKey.trim();
      if (!trimmed || seenTtsApiKeys.has(trimmed)) continue;
      seenTtsApiKeys.add(trimmed);
      mergedTtsPool.push(k);
    }
    const geminiCandidates: ServerAiKeyEntry[] = mergedTtsPool.filter(
      (k) =>
        k.provider === 'gemini' &&
        k.apiKey &&
        (k.status !== 'limit_hit' || k.limitHitDate !== today) &&
        (!k.cooldownUntil || k.cooldownUntil <= now)
    );
    const envGeminiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (
      envGeminiKey &&
      envGeminiKey !== 'MY_GEMINI_API_KEY' &&
      !geminiCandidates.some((k) => k.apiKey === envGeminiKey)
    ) {
      geminiCandidates.push({
        id: '__env_gemini__',
        provider: 'gemini',
        baseUrl: '',
        apiKey: envGeminiKey,
        status: 'active',
        limitHitDate: '',
      });
    }

    if (geminiCandidates.length === 0) {
      res.status(503).json({
        error: 'No active Gemini API key configured for Studio Voice TTS.',
        fallbackRequired: true,
      });
      return;
    }

    const ttsModels = ['gemini-2.5-flash-preview-tts', 'gemini-3.8-flash-lite-tts'];
    let lastErr: unknown = null;

    for (const candidate of geminiCandidates) {
      const ai = new GoogleGenAI({
        apiKey: candidate.apiKey,
        apiVersion: 'v1beta',
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      for (const modelName of ttsModels) {
        try {
          const timeoutPromise = new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('AI_TIMEOUT')), 28_000)
          );
          const response = await Promise.race([
            ai.models.generateContent({
              model: modelName,
              contents: [{ parts: [{ text: ttsPrompt }] }],
              config: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName },
                  },
                },
              },
            }),
            timeoutPromise,
          ]);

          const parts = response.candidates?.[0]?.content?.parts || [];
          const audioPart = parts.find(
            (p: { inlineData?: { data?: string; mimeType?: string } }) =>
              Boolean(p?.inlineData?.data)
          ) as { inlineData?: { data?: string; mimeType?: string } } | undefined;

          if (!audioPart?.inlineData?.data) {
            throw new Error('Empty audio payload from Gemini TTS.');
          }

          const rawBuf = Buffer.from(audioPart.inlineData.data, 'base64');
          const rawMime = (audioPart.inlineData.mimeType || '').toLowerCase();
          const sampleRate = parseSampleRateFromMime(rawMime);

          // Wrap raw PCM/L16 in valid WAV header so browser AudioContext & <audio> always decode cleanly
          const isAlreadyCompressed =
            rawMime.includes('audio/mpeg') ||
            rawMime.includes('audio/mp3') ||
            rawMime.includes('audio/ogg') ||
            rawMime.includes('audio/webm');

          const finalBuf = isAlreadyCompressed
            ? rawBuf
            : wrapRawPcmInWavHeader(rawBuf, sampleRate, 1, 16);
          const finalMime = isAlreadyCompressed ? rawMime : 'audio/wav';

          res.json({
            ok: true,
            audioBase64: finalBuf.toString('base64'),
            mimeType: finalMime,
            voiceName,
            model: modelName,
          });
          return;
        } catch (err) {
          lastErr = err;
          if (is404ModelNotFoundError(err)) {
            continue; // Try fallback TTS model
          }
          if (candidate.id !== '__env_gemini__' && isFailoverTriggerError(err)) {
            candidate.status = 'limit_hit';
            candidate.limitHitDate = today;
          }
          break; // Move to next key
        }
      }
    }

    res.status(503).json({
      error: formatServerAiError(lastErr),
      fallbackRequired: true,
    });
  } catch (err) {
    res.status(500).json({ error: formatServerAiError(err), fallbackRequired: true });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

if (!process.env.VERCEL) {
  startServer();
}

export { app };
export default app;
