import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ExternalLink,
  Loader2,
  X,
} from 'lucide-react';
import type { AiProviderType, StudentApiKeyRecord } from '../../types';
import { offlineDb } from '../../lib/offlineDb';
import {
  maskStudentApiKey,
  testStudentApiKey,
} from '../../lib/studentAiRouter';

import { detectEffectiveProvider, GROQ_CHAT_ENDPOINT } from '../../lib/aiRouter';
import { sanitizeApiKey } from '../../lib/directAiClient';

interface StudentApiSetupPageProps {
  redirectNotice?: string;
  onBack: () => void;
}

const PROVIDER_TABS: Array<{ id: AiProviderType; label: string }> = [
  { id: 'gemini', label: 'Gemini' },
  { id: 'groq', label: 'Groq' },
  { id: 'openrouter', label: 'OpenRouter' },
  { id: 'other', label: 'Other' },
];

function providerDisplayName(provider: AiProviderType): string {
  if (provider === 'gemini') return 'Gemini';
  if (provider === 'groq') return 'Groq';
  if (provider === 'openrouter') return 'OpenRouter';
  return 'Other';
}

function getSafeHttpsUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export const StudentApiSetupPage: React.FC<StudentApiSetupPageProps> = ({
  redirectNotice,
  onBack,
}) => {
  const [provider, setProvider] = useState<AiProviderType>('gemini');
  const [baseUrl, setBaseUrl] = useState('');
  const [apiKey, setApiKey] = useState('');

  const [testing, setTesting] = useState(false);
  const [testedOk, setTestedOk] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  const [savedKeys, setSavedKeys] = useState<StudentApiKeyRecord[]>([]);
  const [loadingKeys, setLoadingKeys] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<StudentApiKeyRecord | null>(null);
  const [bannerNotice, setBannerNotice] = useState<string | null>(redirectNotice || null);

  useEffect(() => {
    setBannerNotice(redirectNotice || null);
  }, [redirectNotice]);

  const loadKeys = async () => {
    const rows = await offlineDb.getStudentApiKeys();
    setSavedKeys(rows);
    setLoadingKeys(false);
  };

  useEffect(() => {
    void loadKeys();
  }, []);

  const resetTestState = () => {
    if (testedOk) setTestedOk(false);
    if (statusMessage) setStatusMessage(null);
  };

  const handleSelectProvider = (next: AiProviderType) => {
    setProvider(next);
    setBaseUrl(next === 'groq' ? GROQ_CHAT_ENDPOINT : '');
    setApiKey('');
    setTestedOk(false);
    setStatusMessage(null);
  };

  const getKeyHref = useMemo(() => {
    if (provider === 'gemini') return 'https://aistudio.google.com/app/apikey';
    if (provider === 'groq') return 'https://console.groq.com/keys';
    if (provider === 'openrouter') return 'https://openrouter.ai/keys';
    return getSafeHttpsUrl(baseUrl);
  }, [provider, baseUrl]);

  const handleTestOrSave = async () => {
    if (testing || saving) return;

    // If already tested & verified -> Save directly to local IndexedDB (0 Firebase cost!)
    if (testedOk) {
      const cleanKey = sanitizeApiKey(apiKey);
      const resolved = detectEffectiveProvider(provider, baseUrl, cleanKey);

      const duplicate = savedKeys.some(
        (k) => k.provider === resolved.provider && sanitizeApiKey(k.apiKey) === cleanKey
      );
      if (duplicate) {
        setStatusMessage({
          type: 'error',
          text: '✗ This API key is already saved',
        });
        setTestedOk(false);
        return;
      }

      setSaving(true);
      try {
        const record: StudentApiKeyRecord = {
          id: `stu_key_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          provider: resolved.provider,
          baseUrl: resolved.baseUrl,
          apiKey: cleanKey,
          status: 'ready',
          createdAt: Date.now(),
        };
        await offlineDb.saveStudentApiKey(record);
        await loadKeys();

        setApiKey('');
        if (provider === 'other') setBaseUrl('');
        setTestedOk(false);
        setBannerNotice(null);
        setStatusMessage({
          type: 'success',
          text: '✓ Saved securely on your device',
        });
      } catch {
        setStatusMessage({
          type: 'error',
          text: '✗ Unable to save API key locally',
        });
      } finally {
        setSaving(false);
      }
      return;
    }

    // Otherwise run real 1-token Test ping
    const cleanKey = sanitizeApiKey(apiKey);
    if (!cleanKey) {
      setStatusMessage({
        type: 'error',
        text: '✗ Paste your API key first',
      });
      return;
    }
    if (provider === 'other' && !getSafeHttpsUrl(baseUrl)) {
      setStatusMessage({
        type: 'error',
        text: '✗ Enter a valid https:// Provider Base URL first',
      });
      return;
    }

    setTesting(true);
    setStatusMessage(null);
    try {
      const res = await testStudentApiKey(
        provider,
        provider === 'other' ? baseUrl.trim() : '',
        cleanKey
      );
      if (res.ok) {
        setTestedOk(true);
        setStatusMessage({ type: 'success', text: res.message });
      } else {
        setTestedOk(false);
        setStatusMessage({ type: 'error', text: res.message });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    await offlineDb.deleteStudentApiKey(deleteTarget.id);
    setDeleteTarget(null);
    await loadKeys();
  };

  return (
    <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col">
      {/* Sticky 56px Frosted Header */}
      <header className="sticky top-0 z-20 h-14 px-4 md:px-6 flex items-center justify-between bg-[#FFFFFF]/85 dark:bg-[#0F0F0F]/85 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to Setting"
          className="w-9 h-9 -ml-1.5 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.94] transition-all"
        >
          <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
        </button>

        <h1 className="text-[16px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
          API Setup
        </h1>

        <div className="w-9 h-9" aria-hidden="true" />
      </header>

      {/* Optional Redirect Toast/Banner when routed from Test Feed "+" */}
      {bannerNotice && (
        <div className="max-w-2xl mx-auto w-full px-4 pt-3">
          <div className="rounded-xl px-3.5 py-2.5 border border-blue-500/30 bg-blue-500/10 flex items-center justify-between gap-2 text-xs font-semibold text-blue-700 dark:text-blue-300 animate-fade-in">
            <span>{bannerNotice}</span>
            <button
              type="button"
              onClick={() => setBannerNotice(null)}
              aria-label="Dismiss notice"
              className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-blue-500/15 shrink-0"
            >
              <X className="w-3.5 h-3.5" strokeWidth={2} />
            </button>
          </div>
        </div>
      )}

      {/* Provider Navigation Bar directly below Header */}
      <div className="w-full border-b border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818]">
        <nav
          aria-label="API Provider"
          className="flex px-2 max-w-2xl mx-auto"
        >
          {PROVIDER_TABS.map((tab) => {
            const active = provider === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectProvider(tab.id)}
                className={`flex-1 h-11 text-sm font-semibold relative transition-colors ${
                  active
                    ? 'text-[#2563EB] dark:text-[#3B82F6]'
                    : 'text-[#64748B] dark:text-[#AAAAAA] hover:text-[#0F172A] dark:hover:text-[#F1F1F1]'
                }`}
              >
                <span>{tab.label}</span>
                {active && (
                  <span className="absolute bottom-0 left-3 right-3 h-[2.5px] rounded-full bg-[#2563EB] dark:bg-[#3B82F6]" />
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* Input Section */}
      <div className="px-4 py-4 space-y-3.5 max-w-2xl mx-auto w-full">
        {/* Conditional URL Input ONLY when "Other" tab is active */}
        {provider === 'other' && (
          <div className="animate-fade-in">
            <label
              htmlFor="student-api-base-url"
              className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
            >
              Provider Base URL
            </label>
            <input
              id="student-api-base-url"
              type="url"
              value={baseUrl}
              onChange={(e) => {
                const val = e.target.value;
                setBaseUrl(val);
                if (val.toLowerCase().includes('api.groq.com')) {
                  setProvider('groq');
                  setBaseUrl(GROQ_CHAT_ENDPOINT);
                }
                resetTestState();
              }}
              placeholder="https://api.example.com/v1/chat/completions"
              autoComplete="off"
              className="w-full h-12 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-3.5 text-sm text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-blue-500/25 focus:border-[#2563EB]"
            />
          </div>
        )}

        {/* Full-Width API Key Input */}
        <div>
          <label
            htmlFor="student-api-key-input"
            className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
          >
            {providerDisplayName(provider)} API Key
          </label>
          <input
            id="student-api-key-input"
            type="password"
            value={apiKey}
            onChange={(e) => {
              const val = e.target.value;
              setApiKey(val);
              if (provider === 'other' && val.trim().startsWith('gsk_')) {
                setProvider('groq');
                setBaseUrl(GROQ_CHAT_ENDPOINT);
              }
              resetTestState();
            }}
            placeholder={
              provider === 'groq'
                ? 'gsk_...'
                : provider === 'gemini'
                  ? 'AIzaSy...'
                  : provider === 'openrouter'
                    ? 'sk-or-v1-...'
                    : 'Paste your API key here...'
            }
            autoComplete="off"
            spellCheck={false}
            className="w-full h-12 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-3.5 text-sm font-mono text-[#0F172A] dark:text-[#F1F1F1] placeholder:font-sans placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-blue-500/25 focus:border-[#2563EB]"
          />
        </div>

        {/* 2 Action Buttons in One Horizontal Row */}
        <div className="grid grid-cols-2 gap-3">
          {/* Left Button: Get API Key */}
          {getKeyHref ? (
            <a
              href={getKeyHref}
              target="_blank"
              rel="noopener noreferrer"
              className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all"
            >
              <span>Get API Key</span>
              <ExternalLink className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
            </a>
          ) : (
            <button
              type="button"
              onClick={() =>
                setStatusMessage({
                  type: 'error',
                  text: '✗ Enter URL first',
                })
              }
              className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all"
            >
              <span>Get API Key</span>
              <ExternalLink className="w-3.5 h-3.5 opacity-80" strokeWidth={1.75} />
            </button>
          )}

          {/* Right Button: Test -> morphs cleanly into Save */}
          <button
            type="button"
            disabled={testing || saving}
            onClick={() => void handleTestOrSave()}
            className={`h-11 rounded-xl text-white text-sm font-semibold flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all disabled:opacity-60 ${
              testedOk
                ? 'bg-emerald-600 hover:bg-emerald-700'
                : 'bg-[#2563EB] hover:bg-blue-700'
            }`}
          >
            {testing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                <span>Testing...</span>
              </>
            ) : saving ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                <span>Saving...</span>
              </>
            ) : testedOk ? (
              <>
                <Check className="w-4 h-4" strokeWidth={2.2} />
                <span>Save</span>
              </>
            ) : (
              <span>Test</span>
            )}
          </button>
        </div>

        {/* Crisp 1-line Test / Save Status */}
        {statusMessage && (
          <p
            className={`text-xs font-semibold animate-fade-in ${
              statusMessage.type === 'success'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {statusMessage.text}
          </p>
        )}

        {/* Tiny Muted Helper Line */}
        <p className="text-[11px] text-[#64748B] dark:text-[#AAAAAA]">
          100% Free — Get your free key, paste above, test &amp; save
        </p>
      </div>

      {/* Thin Full-Width Horizontal Divider */}
      <div className="w-full border-b border-[#E5E7EB] dark:border-[#27272A] my-2" />

      {/* Saved Student API Keys List */}
      <div className="px-4 pt-2 pb-12 space-y-2.5 max-w-2xl mx-auto w-full">
        {loadingKeys ? (
          <div className="space-y-2.5">
            <div className="h-14 rounded-xl skeleton" />
            <div className="h-14 rounded-xl skeleton" />
          </div>
        ) : savedKeys.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#CBD5E1] dark:border-[#27272A] bg-[#F8F9FA]/60 dark:bg-[#181818]/60 py-8 px-4 text-center">
            <p className="text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
              No API keys saved yet
            </p>
            <p className="mt-1 text-[11px] text-[#64748B] dark:text-[#AAAAAA]">
              Add 1 key to create tests, or 2+ keys for parallel super-fast generation.
            </p>
          </div>
        ) : (
          savedKeys.map((keyRec) => {
            const isReady = keyRec.status === 'ready';
            return (
              <div
                key={keyRec.id}
                className="rounded-xl px-3.5 py-3 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] flex items-center justify-between gap-2"
              >
                {/* Left: Provider Name + tiny live status dot */}
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-sm font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                    {providerDisplayName(keyRec.provider)}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                      isReady
                        ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400'
                        : 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        isReady ? 'bg-emerald-500' : 'bg-amber-500'
                      }`}
                    />
                    <span>{isReady ? 'Ready' : 'Cooldown'}</span>
                  </span>
                </div>

                {/* Center: Masked API Key */}
                <span className="font-mono text-xs text-[#64748B] dark:text-[#AAAAAA] truncate text-center flex-1">
                  {maskStudentApiKey(keyRec.apiKey)}
                </span>

                {/* Right: Crisp Circular "X" Delete Button */}
                <button
                  type="button"
                  onClick={() => setDeleteTarget(keyRec)}
                  aria-label={`Delete ${providerDisplayName(keyRec.provider)} API key`}
                  className="w-8 h-8 rounded-full flex items-center justify-center text-rose-500 hover:bg-rose-500/15 active:scale-[0.94] transition-all shrink-0"
                >
                  <X className="w-4 h-4" strokeWidth={2} />
                </button>
              </div>
            );
          })
        )}
      </div>

      {/* Confirm Delete Modal */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          onClick={() => setDeleteTarget(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[90%] max-w-[330px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 shadow-2xl animate-scale-in"
          >
            <h2 className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1]">
              Remove API Key?
            </h2>
            <p className="mt-1.5 text-xs text-[#64748B] dark:text-[#AAAAAA] leading-relaxed">
              Delete{' '}
              <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                {providerDisplayName(deleteTarget.provider)}
              </span>{' '}
              (<span className="font-mono">{maskStudentApiKey(deleteTarget.apiKey)}</span>) from
              this device?
            </p>
            <div className="mt-4 grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="h-10 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1] active:scale-[0.97] transition-all"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                className="h-10 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold active:scale-[0.97] transition-all"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
