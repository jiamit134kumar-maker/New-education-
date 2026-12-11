import type { AiProviderType } from '../types';

export const GROQ_CHAT_ENDPOINT = 'https://api.groq.com/openai/v1/chat/completions';
const OPENROUTER_PATH = ['api', 'v1', 'chat', 'completions'].join('/');
export const OPENROUTER_CHAT_ENDPOINT = `https://openrouter.ai/${OPENROUTER_PATH}`;
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export type DirectAiProvider = AiProviderType;

export type DirectAiTask =
  | 'ping'
  | 'research'
  | 'notes'
  | 'diagrams'
  | 'homework'
  | 'vision'
  | 'test'
  | 'word';

export interface DirectAiImageInput {
  base64: string;
  mimeType: string;
}

export interface DirectAiKeyCandidate {
  id: string;
  provider: DirectAiProvider;
  baseUrl: string;
  apiKey: string;
  status?: 'active' | 'limit_hit';
  limitHitDate?: string;
  cooldownUntil?: number;
  displayLabel?: string;
}

export class DirectAiError extends Error {
  httpStatus?: number;
  provider?: DirectAiProvider;
  isRateLimit: boolean;
  isAuthError: boolean;
  isNetworkError: boolean;
  isTimeout: boolean;
  isModelNotFound: boolean;
  isDailyQuota: boolean;
  limitHitKeyIds?: string[];

  constructor(
    message: string,
    opts?: {
      httpStatus?: number;
      provider?: DirectAiProvider;
      isRateLimit?: boolean;
      isAuthError?: boolean;
      isNetworkError?: boolean;
      isTimeout?: boolean;
      isModelNotFound?: boolean;
      isDailyQuota?: boolean;
      limitHitKeyIds?: string[];
    }
  ) {
    super(message);
    this.name = 'DirectAiError';
    this.httpStatus = opts?.httpStatus;
    this.provider = opts?.provider;
    this.isRateLimit = Boolean(opts?.isRateLimit);
    this.isAuthError = Boolean(opts?.isAuthError);
    this.isNetworkError = Boolean(opts?.isNetworkError);
    this.isTimeout = Boolean(opts?.isTimeout);
    this.isModelNotFound = Boolean(opts?.isModelNotFound);
    this.isDailyQuota = Boolean(opts?.isDailyQuota);
    this.limitHitKeyIds = opts?.limitHitKeyIds;
  }
}

export function directTodayYMD(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Strips whitespace, invisible zero-width characters (\u200B-\u200D\uFEFF),
 * and accidental surrounding quotes/backticks from copied API keys.
 */
export function sanitizeApiKey(rawKey: string): string {
  return (rawKey || '')
    .replace(/[\u200B-\u200D\uFEFF\s]/g, '')
    .replace(/^[`'"]+|[`'"]+$/g, '');
}

/**
 * Automatically recognizes Groq (`gsk_...`), OpenRouter (`sk-or-...`),
 * Other HTTPS OpenAI-compatible URLs, and Gemini (`AIzaSy...` & `AQ.`) keys cleanly.
 */
export function detectDirectProvider(
  provider: DirectAiProvider,
  baseUrl: string,
  apiKey: string
): { provider: DirectAiProvider; baseUrl: string } {
  const cleanKey = sanitizeApiKey(apiKey);
  const cleanUrl = (baseUrl || '').trim();
  const lowerUrl = cleanUrl.toLowerCase();

  if (
    provider === 'groq' ||
    cleanKey.startsWith('gsk_') ||
    lowerUrl.includes('api.groq.com')
  ) {
    return { provider: 'groq', baseUrl: GROQ_CHAT_ENDPOINT };
  }
  if (
    provider === 'openrouter' ||
    cleanKey.startsWith('sk-or-') ||
    lowerUrl.includes('openrouter.ai')
  ) {
    return { provider: 'openrouter', baseUrl: OPENROUTER_CHAT_ENDPOINT };
  }
  if (provider === 'other') {
    return { provider: 'other', baseUrl: cleanUrl };
  }
  return { provider: 'gemini', baseUrl: '' };
}

/**
 * Strict HTTPS validation for user-configured "Other" OpenAI-compatible endpoints.
 * Blocks non-HTTPS, credentials inside URL, localhost, loopback, and private IPs.
 */
export function validateDirectExternalBaseUrl(
  rawUrl: string
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed || trimmed.length > 512) {
    return { ok: false, error: 'Please enter a valid HTTPS Provider Base URL.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Invalid Provider Base URL format.' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: 'Provider Base URL must start with https://' };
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
    host.startsWith('[') ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
  ) {
    return { ok: false, error: 'Private or local hostnames are not permitted.' };
  }

  // Normalize bare `/v1` or `/v1/` base URLs to `/v1/chat/completions` for convenience
  let finalUrl = parsed.toString();
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  const apiV1Suffix = `/${['api', 'v1'].join('/')}`;
  if (cleanPath === '/v1' || cleanPath === '/openai/v1' || cleanPath === apiV1Suffix) {
    parsed.pathname = `${cleanPath}/chat/completions`;
    finalUrl = parsed.toString();
  }

  return { ok: true, url: finalUrl };
}

function extractRawProviderErrorText(payload: unknown): string {
  if (!payload) return '';
  if (typeof payload === 'string') return payload.trim();
  if (typeof payload !== 'object') return '';

  const obj = payload as Record<string, unknown>;
  if (typeof obj.error === 'string') return obj.error.trim();
  if (obj.error && typeof obj.error === 'object') {
    const errObj = obj.error as Record<string, unknown>;
    if (typeof errObj.message === 'string' && errObj.message.trim()) {
      return errObj.message.trim();
    }
    if (typeof errObj.status === 'string' && errObj.status.trim()) {
      return errObj.status.trim();
    }
  }
  if (typeof obj.message === 'string' && obj.message.trim()) {
    return obj.message.trim();
  }
  return '';
}

function getProviderDisplayLabel(provider: DirectAiProvider): string {
  if (provider === 'groq') return 'Groq';
  if (provider === 'openrouter') return 'OpenRouter';
  if (provider === 'gemini') return 'Gemini';
  return 'AI Provider';
}

function buildDirectAiError(params: {
  provider: DirectAiProvider;
  apiKey: string;
  httpStatus?: number;
  rawMessage?: string;
  isNetworkError?: boolean;
  isTimeout?: boolean;
}): DirectAiError {
  const { provider, httpStatus, rawMessage = '', isNetworkError, isTimeout } = params;
  const providerLabel = getProviderDisplayLabel(provider);
  const cleanRaw = rawMessage.replace(/\s+/g, ' ').trim();
  const lower = cleanRaw.toLowerCase();

  if (isTimeout) {
    return new DirectAiError(`${providerLabel} timed out — please try again.`, {
      provider,
      httpStatus: 504,
      isTimeout: true,
    });
  }

  if (isNetworkError || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    const offline = typeof navigator !== 'undefined' && !navigator.onLine;
    return new DirectAiError(
      offline
        ? 'You are offline — connect to test API key.'
        : 'Network/CORS error reaching provider. Check internet.',
      {
        provider,
        isNetworkError: true,
      }
    );
  }

  const isAuthStatus =
    httpStatus === 401 ||
    httpStatus === 403 ||
    (httpStatus === 400 &&
      (lower.includes('api key') ||
        lower.includes('api_key_invalid') ||
        lower.includes('invalid key') ||
        lower.includes('authentication') ||
        lower.includes('unauthenticated')));

  const isRateLimit =
    httpStatus === 429 ||
    lower.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('quota') ||
    lower.includes('resource_exhausted') ||
    lower.includes('tokens per minute') ||
    lower.includes('too many requests');

  const isDailyQuota =
    isRateLimit &&
    (lower.includes('per day') ||
      lower.includes('daily') ||
      lower.includes('rpd') ||
      lower.includes('billing') ||
      lower.includes('exceeded your current quota') ||
      lower.includes('free_tier_requests'));

  const isModelNotFound =
    httpStatus === 404 ||
    lower.includes('not found') ||
    lower.includes('not_found') ||
    lower.includes('model_not_found') ||
    lower.includes('does not exist') ||
    lower.includes('decommissioned');

  if (isRateLimit) {
    return new DirectAiError(
      cleanRaw
        ? `${providerLabel} ${httpStatus || 429}: ${cleanRaw.slice(0, 120)}`
        : `${providerLabel} 429: Rate limit hit — wait briefly or switch key.`,
      {
        provider,
        httpStatus: httpStatus || 429,
        isRateLimit: true,
        isDailyQuota,
      }
    );
  }

  if (isAuthStatus) {
    const statusTag = httpStatus ? ` ${httpStatus}` : '';
    return new DirectAiError(
      cleanRaw
        ? `${providerLabel}${statusTag}: ${cleanRaw.slice(0, 140)}`
        : `${providerLabel}${statusTag}: Authentication failed — check API key.`,
      {
        provider,
        httpStatus,
        isAuthError: true,
      }
    );
  }

  if (httpStatus === 503 || httpStatus === 502 || lower.includes('overloaded') || lower.includes('high demand')) {
    return new DirectAiError(`${providerLabel} ${httpStatus || 503}: Server temporarily busy — retrying.`, {
      provider,
      httpStatus: httpStatus || 503,
      isRateLimit: true,
    });
  }

  return new DirectAiError(
    cleanRaw
      ? `${providerLabel}${httpStatus ? ` ${httpStatus}` : ''}: ${cleanRaw.slice(0, 150)}`
      : httpStatus
        ? `${providerLabel} HTTP ${httpStatus} error`
        : `${providerLabel} request failed — please try again.`,
    {
      provider,
      httpStatus,
      isModelNotFound,
    }
  );
}

async function fetchWithAbortTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<Response> {
  if (externalSignal?.aborted) {
    throw new Error('CANCELLED');
  }

  const controller = new AbortController();
  let timedOut = false;

  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(2000, timeoutMs));

  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } catch (err) {
    if (externalSignal?.aborted) {
      throw new Error('CANCELLED');
    }
    if (timedOut) {
      throw new Error('AI_TIMEOUT');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onExternalAbort);
  }
}

function extractGeminiTextFromResponse(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const obj = payload as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const parts = obj.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return '';
  return parts
    .map((p) => (typeof p?.text === 'string' ? p.text : ''))
    .join('')
    .trim();
}

function extractOpenAiTextFromResponse(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const obj = payload as {
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; text?: string }>;
      };
    }>;
  };
  const content = obj.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((c) => (typeof c?.text === 'string' ? c.text : ''))
      .join('')
      .trim();
  }
  return '';
}

export interface DirectCallOptions {
  prompt: string;
  images?: DirectAiImageInput[];
  task: DirectAiTask;
  maxOutputTokens?: number;
  temperature?: number;
  jsonMode?: boolean;
  useGoogleSearch?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface DirectSingleCallResult {
  text: string;
  modelUsed: string;
}

/**
 * Direct browser HTTPS call to Google Gemini REST API (`generativelanguage.googleapis.com`).
 * Uses the official `x-goog-api-key` header so BOTH Google AI Studio `AQ.` Auth keys
 * and legacy `AIzaSy...` keys work identically in the browser with CORS.
 */
export async function callDirectGemini(
  apiKey: string,
  options: DirectCallOptions
): Promise<DirectSingleCallResult> {
  const cleanKey = sanitizeApiKey(apiKey);
  const models =
    options.task === 'ping'
      ? ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash']
      : ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];

  const parts: Array<
    { text: string } | { inlineData: { mimeType: string; data: string } }
  > = [];

  for (const img of options.images || []) {
    const cleanB64 = (img.base64 || '').replace(/^data:[^;]+;base64,/, '').trim();
    if (!cleanB64) continue;
    parts.push({
      inlineData: {
        mimeType: img.mimeType || 'image/jpeg',
        data: cleanB64,
      },
    });
  }
  parts.push({ text: options.prompt });

  const generationConfig: Record<string, unknown> = {};
  if (typeof options.maxOutputTokens === 'number' && options.maxOutputTokens > 0) {
    generationConfig.maxOutputTokens = options.maxOutputTokens;
  }
  if (typeof options.temperature === 'number') {
    generationConfig.temperature = options.temperature;
  }
  // Gemini REST rejects combining google_search tool with responseMimeType: application/json
  if (options.jsonMode && !options.useGoogleSearch) {
    generationConfig.responseMimeType = 'application/json';
  }

  const geminiHeaders: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-goog-api-key': cleanKey,
  };

  let lastErr: DirectAiError | null = null;

  for (const model of models) {
    const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
    const bodyObj: Record<string, unknown> = {
      contents: [{ role: 'user', parts }],
      ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
    };
    if (options.useGoogleSearch) {
      bodyObj.tools = [{ google_search: {} }];
    }

    let resp: Response;
    try {
      resp = await fetchWithAbortTimeout(
        endpoint,
        {
          method: 'POST',
          headers: geminiHeaders,
          body: JSON.stringify(bodyObj),
        },
        options.timeoutMs ?? 90_000,
        options.signal
      );
    } catch (err) {
      if (err instanceof Error && err.message === 'CANCELLED') throw err;
      const isTimeout = err instanceof Error && err.message === 'AI_TIMEOUT';
      throw buildDirectAiError({
        provider: 'gemini',
        apiKey: cleanKey,
        isTimeout,
        isNetworkError: !isTimeout,
      });
    }

    const rawBody = await resp.text().catch(() => '');
    let parsedJson: unknown = null;
    try {
      parsedJson = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      parsedJson = null;
    }

    if (!resp.ok) {
      const rawMsg = extractRawProviderErrorText(parsedJson) || rawBody.slice(0, 200);
      const errObj = buildDirectAiError({
        provider: 'gemini',
        apiKey: cleanKey,
        httpStatus: resp.status,
        rawMessage: rawMsg,
      });
      lastErr = errObj;

      // If google_search tool caused 400 on this model, retry once without google_search
      if (resp.status === 400 && options.useGoogleSearch && !errObj.isAuthError) {
        const fallbackBody: Record<string, unknown> = {
          contents: [{ role: 'user', parts }],
          generationConfig: options.jsonMode
            ? { ...generationConfig, responseMimeType: 'application/json' }
            : generationConfig,
        };
        try {
          const retryResp = await fetchWithAbortTimeout(
            endpoint,
            {
              method: 'POST',
              headers: geminiHeaders,
              body: JSON.stringify(fallbackBody),
            },
            options.timeoutMs ?? 90_000,
            options.signal
          );
          if (retryResp.ok) {
            const retryJson = await retryResp.json().catch(() => null);
            const retryText = extractGeminiTextFromResponse(retryJson);
            if (retryText) return { text: retryText, modelUsed: model };
          }
        } catch {
          // fall through to normal model fallback
        }
      }

      if (errObj.isAuthError) {
        throw errObj;
      }
      if (errObj.isModelNotFound || resp.status === 503 || resp.status === 500 || resp.status === 429) {
        continue;
      }
      throw errObj;
    }

    const text = extractGeminiTextFromResponse(parsedJson);
    if (!text) {
      // On a lightweight connectivity ping, HTTP 200 with a candidates array proves the key works
      if (
        options.task === 'ping' &&
        parsedJson &&
        typeof parsedJson === 'object' &&
        Array.isArray((parsedJson as { candidates?: unknown[] }).candidates)
      ) {
        return { text: 'OK', modelUsed: model };
      }
      lastErr = new DirectAiError('Gemini returned an empty response — retrying.', {
        provider: 'gemini',
      });
      continue;
    }
    return { text, modelUsed: model };
  }

  throw lastErr || new DirectAiError('Gemini request failed.', { provider: 'gemini' });
}

function getOpenAiModelCandidates(
  provider: Exclude<DirectAiProvider, 'gemini'>,
  task: DirectAiTask,
  hasImages: boolean
): string[] {
  if (provider === 'groq') {
    if (hasImages || task === 'vision') {
      return [
        'meta-llama/llama-4-scout-17b-16e-instruct',
        'meta-llama/llama-4-maverick-17b-128e-instruct',
      ];
    }
    if (task === 'ping') {
      return ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'llama-3.1-8b-instant'];
    }
    if (task === 'research') {
      return ['groq/compound', 'openai/gpt-oss-120b', 'llama-3.3-70b-versatile'];
    }
    return ['openai/gpt-oss-120b', 'llama-3.3-70b-versatile'];
  }

  if (provider === 'openrouter') {
    if (hasImages || task === 'vision') {
      return ['google/gemini-2.5-flash', 'openai/gpt-4o-mini'];
    }
    if (task === 'ping') {
      return ['google/gemini-2.5-flash', 'meta-llama/llama-3.3-70b-instruct:free', 'openai/gpt-4o-mini'];
    }
    return ['google/gemini-2.5-flash', 'meta-llama/llama-3.3-70b-instruct:free'];
  }

  return ['gpt-4o-mini', 'gpt-4o'];
}

/**
 * Direct browser HTTPS call to Groq, OpenRouter, or Other OpenAI-compatible chat/completions endpoints.
 */
export async function callDirectOpenAiCompatible(
  provider: Exclude<DirectAiProvider, 'gemini'>,
  baseUrl: string,
  apiKey: string,
  options: DirectCallOptions
): Promise<DirectSingleCallResult> {
  const cleanKey = sanitizeApiKey(apiKey);
  let endpoint = GROQ_CHAT_ENDPOINT;

  if (provider === 'groq') {
    endpoint = GROQ_CHAT_ENDPOINT;
  } else if (provider === 'openrouter') {
    endpoint = OPENROUTER_CHAT_ENDPOINT;
  } else {
    const valid = validateDirectExternalBaseUrl(baseUrl);
    if (!valid.ok) {
      throw new DirectAiError(valid.error, { provider: 'other', isAuthError: true });
    }
    endpoint = valid.url;
  }

  const validImages = (options.images || [])
    .map((img) => ({
      base64: (img.base64 || '').replace(/^data:[^;]+;base64,/, '').trim(),
      mimeType: img.mimeType || 'image/jpeg',
    }))
    .filter((img) => img.base64.length > 0);

  const hasImages = validImages.length > 0;
  const models = getOpenAiModelCandidates(provider, options.task, hasImages);

  const userContent: string | Array<Record<string, unknown>> = hasImages
    ? [
        { type: 'text', text: options.prompt },
        ...validImages.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.mimeType};base64,${img.base64}` },
        })),
      ]
    : options.prompt;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${cleanKey}`,
  };
  if (provider === 'openrouter') {
    if (typeof window !== 'undefined' && window.location?.origin) {
      headers['HTTP-Referer'] = window.location.origin;
    }
    headers['X-Title'] = 'Sankalp Coaching';
  }

  let lastErr: DirectAiError | null = null;

  for (const model of models) {
    const buildBody = (includeGroqReasoningFlags: boolean, includeJsonFormat: boolean) => {
      const body: Record<string, unknown> = {
        model,
        messages: [{ role: 'user', content: userContent }],
      };
      if (typeof options.maxOutputTokens === 'number' && options.maxOutputTokens > 0) {
        body.max_tokens = options.maxOutputTokens;
      }
      if (typeof options.temperature === 'number') {
        body.temperature = options.temperature;
      }
      if (includeJsonFormat && options.jsonMode && !hasImages && model !== 'groq/compound') {
        body.response_format = { type: 'json_object' };
      }
      if (
        includeGroqReasoningFlags &&
        options.task !== 'ping' &&
        provider === 'groq' &&
        model.startsWith('openai/gpt-oss')
      ) {
        body.include_reasoning = false;
        body.reasoning_effort = 'low';
      }
      return body;
    };

    const executeAttempt = async (
      includeReasoningFlags: boolean,
      includeJsonFormat: boolean
    ): Promise<{ ok: boolean; status: number; rawBody: string; parsedJson: unknown }> => {
      let resp: Response;
      try {
        resp = await fetchWithAbortTimeout(
          endpoint,
          {
            method: 'POST',
            headers,
            body: JSON.stringify(buildBody(includeReasoningFlags, includeJsonFormat)),
          },
          options.timeoutMs ?? 90_000,
          options.signal
        );
      } catch (err) {
        if (err instanceof Error && err.message === 'CANCELLED') throw err;
        const isTimeout = err instanceof Error && err.message === 'AI_TIMEOUT';
        throw buildDirectAiError({
          provider,
          apiKey: cleanKey,
          isTimeout,
          isNetworkError: !isTimeout,
        });
      }

      const rawBody = await resp.text().catch(() => '');
      let parsedJson: unknown = null;
      try {
        parsedJson = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        parsedJson = null;
      }
      return { ok: resp.ok, status: resp.status, rawBody, parsedJson };
    };

    let attempt = await executeAttempt(true, Boolean(options.jsonMode));

    // Some models reject `include_reasoning`, `reasoning_effort`, or `response_format` with HTTP 400
    if (!attempt.ok && attempt.status === 400) {
      const msgLower = (extractRawProviderErrorText(attempt.parsedJson) || attempt.rawBody).toLowerCase();
      if (
        msgLower.includes('reasoning') ||
        msgLower.includes('response_format') ||
        msgLower.includes('json_object')
      ) {
        attempt = await executeAttempt(false, false);
      }
    }

    // OpenRouter occasionally returns HTTP 200 with `{ error: { message, code } }`
    const embeddedError = extractRawProviderErrorText(attempt.parsedJson);
    if (!attempt.ok || (embeddedError && !extractOpenAiTextFromResponse(attempt.parsedJson))) {
      const errObj = buildDirectAiError({
        provider,
        apiKey: cleanKey,
        httpStatus: attempt.ok ? 400 : attempt.status,
        rawMessage: embeddedError || attempt.rawBody.slice(0, 200),
      });
      lastErr = errObj;

      if (errObj.isAuthError) {
        throw errObj;
      }
      if (errObj.isModelNotFound || attempt.status === 503 || attempt.status === 500 || attempt.status === 400) {
        continue;
      }
      throw errObj;
    }

    const text = extractOpenAiTextFromResponse(attempt.parsedJson);
    if (!text) {
      if (
        options.task === 'ping' &&
        attempt.parsedJson &&
        typeof attempt.parsedJson === 'object' &&
        Array.isArray((attempt.parsedJson as { choices?: unknown[] }).choices)
      ) {
        return { text: 'OK', modelUsed: model };
      }
      lastErr = new DirectAiError(`${getProviderDisplayLabel(provider)} returned an empty response.`, {
        provider,
      });
      continue;
    }
    return { text, modelUsed: model };
  }

  throw lastErr || new DirectAiError('AI provider request failed.', { provider });
}

/**
 * Direct minimal HTTPS ping from the browser to verify Gemini (`AQ.` & `AIzaSy...`),
 * Groq (`gsk_...`), OpenRouter (`sk-or-...`), or Other HTTPS OpenAI-compatible API keys.
 */
export async function pingDirectAiKey(
  provider: DirectAiProvider,
  baseUrl: string,
  apiKey: string
): Promise<{ ok: boolean; message: string }> {
  const cleanKey = sanitizeApiKey(apiKey);
  const resolved = detectDirectProvider(provider, baseUrl, cleanKey);

  if (!cleanKey || cleanKey.length < 6) {
    return { ok: false, message: 'Please enter a valid API Key.' };
  }
  if (resolved.provider === 'other') {
    const check = validateDirectExternalBaseUrl(resolved.baseUrl);
    if (!check.ok) {
      return { ok: false, message: check.error };
    }
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { ok: false, message: 'You are offline — connect to test API key.' };
  }

  try {
    if (resolved.provider === 'gemini') {
      try {
        await callDirectGemini(cleanKey, {
          prompt: 'Reply OK',
          task: 'ping',
          maxOutputTokens: 64,
          timeoutMs: 16_000,
        });
      } catch (gemErr) {
        // If generateContent failed due to 404/model restriction, verify key via GET /v1beta/models?pageSize=1
        if (gemErr instanceof DirectAiError && gemErr.isModelNotFound) {
          const listResp = await fetchWithAbortTimeout(
            `${GEMINI_API_BASE}?pageSize=1`,
            {
              method: 'GET',
              headers: { 'x-goog-api-key': cleanKey },
            },
            12_000
          );
          if (listResp.ok) {
            return { ok: true, message: 'API Key is working properly!' };
          }
          const rawText = await listResp.text().catch(() => '');
          let parsedErr: unknown = null;
          try {
            parsedErr = rawText ? JSON.parse(rawText) : null;
          } catch {
            parsedErr = null;
          }
          throw buildDirectAiError({
            provider: 'gemini',
            apiKey: cleanKey,
            httpStatus: listResp.status,
            rawMessage: extractRawProviderErrorText(parsedErr) || rawText.slice(0, 180),
          });
        }
        throw gemErr;
      }
    } else {
      await callDirectOpenAiCompatible(resolved.provider, resolved.baseUrl, cleanKey, {
        prompt: 'Reply OK',
        task: 'ping',
        maxOutputTokens: 5,
        temperature: 0,
        timeoutMs: 16_000,
      });
    }
    return { ok: true, message: 'API Key is working properly!' };
  } catch (err) {
    if (err instanceof DirectAiError) {
      return { ok: false, message: err.message };
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return { ok: false, message: 'You are offline — connect to test API key.' };
    }
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Network/CORS error reaching provider. Check internet.',
    };
  }
}

export interface DirectFailoverResult<T> {
  value: T;
  usedKeyId: string;
  usedKeyLabel: string;
  modelUsed: string;
  switchedFromKeyLabel?: string;
  rateLimitNotice?: string;
  limitHitKeyIds: string[];
}

const keyCooldownMap = new Map<string, number>();

export function orderDirectCandidates(
  rawKeys: DirectAiKeyCandidate[],
  preferredKeyIndex = 0,
  options?: { preferVision?: boolean }
): DirectAiKeyCandidate[] {
  const today = directTodayYMD();
  const now = Date.now();
  const healthy: DirectAiKeyCandidate[] = [];
  const cooling: DirectAiKeyCandidate[] = [];

  rawKeys.forEach((raw, idx) => {
    const cleanKey = sanitizeApiKey(raw.apiKey || '');
    if (!cleanKey) return;
    const resolved = detectDirectProvider(raw.provider, raw.baseUrl || '', cleanKey);
    const isStaleLimitHit = raw.status === 'limit_hit' && raw.limitHitDate && raw.limitHitDate !== today;
    const activeStatus: 'active' | 'limit_hit' =
      raw.status === 'limit_hit' && !isStaleLimitHit ? 'limit_hit' : 'active';

    const entry: DirectAiKeyCandidate = {
      id: raw.id || `key_${idx}`,
      provider: resolved.provider,
      baseUrl: resolved.baseUrl,
      apiKey: cleanKey,
      status: activeStatus,
      limitHitDate: activeStatus === 'limit_hit' ? raw.limitHitDate || today : '',
      displayLabel: raw.displayLabel || `Key ${idx + 1}`,
    };

    if (entry.status !== 'active') return;
    const cooldownUntil = keyCooldownMap.get(entry.id) || 0;
    if (cooldownUntil > now) {
      cooling.push(entry);
    } else {
      healthy.push(entry);
    }
  });

  const rotate = (list: DirectAiKeyCandidate[]) => {
    if (list.length <= 1) return list;
    const start = Math.max(0, Math.floor(preferredKeyIndex)) % list.length;
    return [...list.slice(start), ...list.slice(0, start)];
  };

  let orderedHealthy = rotate(healthy);
  if (options?.preferVision && orderedHealthy.length > 1) {
    const geminiFirst = orderedHealthy.filter((k) => k.provider === 'gemini');
    const rest = orderedHealthy.filter((k) => k.provider !== 'gemini');
    orderedHealthy = [...geminiFirst, ...rest];
  }

  return [...orderedHealthy, ...rotate(cooling)];
}

/**
 * Resilient multi-key browser failover executor:
 * - Rotates cleanly across all active Gemini, Groq, OpenRouter, and Other keys
 * - Immediately fails over on 429/503/401/403/500
 * - Performs automatic exponential backoff retry on transient 429/503 when all keys are briefly throttled
 */
export async function runDirectAiWithFailover<T>(params: {
  candidates: DirectAiKeyCandidate[];
  timeoutMs?: number;
  signal?: AbortSignal;
  executor: (
    candidate: DirectAiKeyCandidate,
    remainingMs: number
  ) => Promise<{ value: T; modelUsed?: string }>;
}): Promise<DirectFailoverResult<T>> {
  const deadlineMs = Date.now() + (params.timeoutMs ?? 300_000);
  const backoffDelays = [2500, 5000];
  const limitHitKeyIds: string[] = [];
  const deadKeyIds = new Set<string>();
  let switchedFromKeyLabel: string | undefined;
  let rateLimitNotice: string | undefined;
  let lastError: unknown = null;

  for (let round = 0; round <= backoffDelays.length; round++) {
    let sawTransient = false;

    for (const candidate of params.candidates) {
      if (params.signal?.aborted) {
        throw new Error('CANCELLED');
      }
      if (deadKeyIds.has(candidate.id)) continue;

      const remainingMs = deadlineMs - Date.now();
      if (remainingMs <= 1000) {
        throw new DirectAiError('AI Timeout — please tap Retry.', { isTimeout: true });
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
        if (err instanceof Error && err.message === 'CANCELLED') {
          throw err;
        }
        lastError = err;

        const isDirect = err instanceof DirectAiError;
        if (isDirect && err.isTimeout) {
          throw err;
        }

        if (isDirect && err.isNetworkError) {
          // Network offline/blocked affects all keys — fail immediately with clear message
          throw err;
        }

        const isRateLimit = isDirect && err.isRateLimit;
        const isDailyQuota = isDirect && err.isDailyQuota;
        const isAuth = isDirect && err.isAuthError;

        if (isRateLimit && !switchedFromKeyLabel) {
          switchedFromKeyLabel = candidate.displayLabel || 'Key 1';
        }

        if (isDailyQuota || isAuth) {
          deadKeyIds.add(candidate.id);
          if (!limitHitKeyIds.includes(candidate.id)) {
            limitHitKeyIds.push(candidate.id);
          }
        } else if (isRateLimit) {
          sawTransient = true;
          keyCooldownMap.set(candidate.id, Date.now() + 60_000);
          if (!limitHitKeyIds.includes(candidate.id)) {
            limitHitKeyIds.push(candidate.id);
          }
        }
      }
    }

    if (!sawTransient || round >= backoffDelays.length) {
      break;
    }

    const delay = backoffDelays[round];
    if (deadlineMs - Date.now() <= delay + 1500) {
      break;
    }
    await new Promise<void>((resolve, reject) => {
      const t = window.setTimeout(() => {
        params.signal?.removeEventListener('abort', onAbort);
        resolve();
      }, delay);
      const onAbort = () => {
        window.clearTimeout(t);
        reject(new Error('CANCELLED'));
      };
      params.signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  if (lastError instanceof DirectAiError) {
    lastError.limitHitKeyIds = limitHitKeyIds;
    throw lastError;
  }
  const msg = lastError instanceof Error ? lastError.message : 'AI generation failed — Tap Retry';
  throw new DirectAiError(msg, { limitHitKeyIds });
}

/**
 * Helper to execute a single candidate text/vision request on whichever provider it uses.
 */
export async function callDirectCandidate(
  candidate: DirectAiKeyCandidate,
  options: DirectCallOptions
): Promise<DirectSingleCallResult> {
  if (candidate.provider === 'gemini') {
    return callDirectGemini(candidate.apiKey, options);
  }
  return callDirectOpenAiCompatible(
    candidate.provider,
    candidate.baseUrl,
    candidate.apiKey,
    options
  );
}

// =========================================================================
// DIRECT BROWSER GEMINI STUDIO VOICE TTS + PCM-TO-WAV CONVERTER
// =========================================================================
const ALLOWED_STUDIO_TTS_VOICES = new Set([
  'Aoede',
  'Kore',
  'Leda',
  'Puck',
  'Charon',
  'Fenrir',
]);

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function parseSampleRateFromMime(mimeType: string): number {
  const m = /rate=(\d{4,6})/i.exec(mimeType || '');
  if (m) {
    const parsed = Number(m[1]);
    if (parsed >= 8000 && parsed <= 48000) return parsed;
  }
  return 24000;
}

/**
 * Wraps raw signed 16-bit PCM bytes into a standard 44-byte RIFF/WAV container
 * directly inside the browser using DataView (zero backend required!).
 */
export function wrapPcmBytesInWav(
  pcmBytes: Uint8Array,
  sampleRate = 24000,
  numChannels = 1,
  bitsPerSample = 16
): Uint8Array {
  // If already starts with "RIFF", keep intact
  if (
    pcmBytes.length >= 4 &&
    pcmBytes[0] === 0x52 &&
    pcmBytes[1] === 0x49 &&
    pcmBytes[2] === 0x46 &&
    pcmBytes[3] === 0x46
  ) {
    return pcmBytes;
  }

  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const blockAlign = numChannels * (bitsPerSample / 8);
  const dataSize = pcmBytes.length;

  const wavBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(wavBuffer);
  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);

  const out = new Uint8Array(wavBuffer);
  out.set(pcmBytes, 44);
  return out;
}

export function pcmToWavBase64(pcmBase64: string, sampleRate = 24000): string {
  const pcmBytes = base64ToUint8Array(pcmBase64);
  const wavBytes = wrapPcmBytesInWav(pcmBytes, sampleRate, 1, 16);
  return uint8ArrayToBase64(wavBytes);
}

/**
 * Direct browser HTTPS call to Gemini Studio Voice TTS (`gemini-2.5-flash-preview-tts`).
 * Returns browser-ready WAV/audio bytes with automatic multi-key failover across Gemini keys.
 */
export async function callDirectGeminiTts(params: {
  text: string;
  voiceName: string;
  candidates: DirectAiKeyCandidate[];
  signal?: AbortSignal;
}): Promise<{
  bytes: Uint8Array;
  mimeType: string;
  usedKeyId: string;
  limitHitKeyIds: string[];
} | null> {
  const cleanText = (params.text || '').trim().slice(0, 880);
  if (!cleanText) return null;

  const voiceName = ALLOWED_STUDIO_TTS_VOICES.has(params.voiceName)
    ? params.voiceName
    : 'Aoede';

  const geminiKeys = orderDirectCandidates(
    params.candidates.filter((c) => c.provider === 'gemini'),
    0
  );
  if (geminiKeys.length === 0) return null;

  const ttsPrompt = `Speak the following Indian classroom coaching documentary explanation in warm, natural, clear, enthusiastic Hindi (Hinglish for English/science terms) with smooth expressive pacing and zero robotic pauses:\n\n${cleanText}`;
  const ttsModels = ['gemini-2.5-flash-preview-tts'];
  const limitHitKeyIds: string[] = [];

  for (const candidate of geminiKeys) {
    const cleanKey = sanitizeApiKey(candidate.apiKey);
    for (const model of ttsModels) {
      const endpoint = `${GEMINI_API_BASE}/${encodeURIComponent(model)}:generateContent`;
      try {
        const resp = await fetchWithAbortTimeout(
          endpoint,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': cleanKey,
            },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: ttsPrompt }] }],
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName },
                  },
                },
              },
            }),
          },
          30_000,
          params.signal
        );

        if (!resp.ok) {
          if (resp.status === 404) continue;
          if (resp.status === 429 || resp.status === 401 || resp.status === 403) {
            limitHitKeyIds.push(candidate.id);
            keyCooldownMap.set(candidate.id, Date.now() + 60_000);
          }
          break;
        }

        const data = (await resp.json().catch(() => null)) as {
          candidates?: Array<{
            content?: {
              parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }>;
            };
          }>;
        } | null;

        const parts = data?.candidates?.[0]?.content?.parts || [];
        const audioPart = parts.find((p) => Boolean(p?.inlineData?.data));
        if (!audioPart?.inlineData?.data) continue;

        const rawBytes = base64ToUint8Array(audioPart.inlineData.data);
        const rawMime = (audioPart.inlineData.mimeType || '').toLowerCase();
        const isAlreadyCompressed =
          rawMime.includes('audio/mpeg') ||
          rawMime.includes('audio/mp3') ||
          rawMime.includes('audio/ogg') ||
          rawMime.includes('audio/webm');

        const finalBytes = isAlreadyCompressed
          ? rawBytes
          : wrapPcmBytesInWav(rawBytes, parseSampleRateFromMime(rawMime), 1, 16);
        const finalMime = isAlreadyCompressed ? rawMime : 'audio/wav';

        return {
          bytes: finalBytes,
          mimeType: finalMime,
          usedKeyId: candidate.id,
          limitHitKeyIds,
        };
      } catch (err) {
        if (err instanceof Error && err.message === 'CANCELLED') throw err;
        break;
      }
    }
  }

  return null;
}
