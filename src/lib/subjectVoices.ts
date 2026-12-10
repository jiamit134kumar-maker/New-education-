import type { StudioVoiceId, SubjectVoiceMap } from '../types';
import { instantCache } from './instantCache';

const WEB_SETTINGS_LOCAL_KEY = 'sankalp_web_settings_v1';

export interface StudioVoiceMeta {
  id: StudioVoiceId;
  label: string;
  shortName: string;
  gender: 'female' | 'male';
  /** Calibrated Web Speech fallback pitch & rate when offline or playing legacy notes */
  fallbackPitch: number;
  fallbackRate: number;
  stylePrompt: string;
  sampleHindiText: string;
}

export const STUDIO_VOICES: StudioVoiceMeta[] = [
  {
    id: 'Aoede',
    label: 'Aoede (Female - Clear & Energetic)',
    shortName: 'Aoede',
    gender: 'female',
    fallbackPitch: 1.24,
    fallbackRate: 1.02,
    stylePrompt: 'Warm, clear, energetic Indian female documentary educator speaking natural Hindi',
    sampleHindiText: 'हे दोस्तों! आज हम इस कॉन्सेप्ट को बिल्कुल आसान और मज़ेदार तरीके से समझेंगे।',
  },
  {
    id: 'Kore',
    label: 'Kore (Female - Warm Documentary)',
    shortName: 'Kore',
    gender: 'female',
    fallbackPitch: 1.18,
    fallbackRate: 0.96,
    stylePrompt: 'Warm, expressive Indian female documentary narrator explaining science clearly in Hindi',
    sampleHindiText: 'नमस्ते दोस्तों! आइए आज के विषय को एक खूबसूरत कहानी की तरह गहराई से समझें।',
  },
  {
    id: 'Leda',
    label: 'Leda (Female - Soft & Sweet)',
    shortName: 'Leda',
    gender: 'female',
    fallbackPitch: 1.15,
    fallbackRate: 0.93,
    stylePrompt: 'Soft, gentle, sweet Indian female teacher speaking soothing natural Hindi',
    sampleHindiText: 'प्यारे विद्यार्थियों! चलिए शांति और सहजता से आज का पाठ शुरू करते हैं।',
  },
  {
    id: 'Charon',
    label: 'Charon (Male - Deep Documentary)',
    shortName: 'Charon',
    gender: 'male',
    fallbackPitch: 0.82,
    fallbackRate: 0.94,
    stylePrompt: 'Deep, authoritative, captivating Indian male documentary narrator speaking crisp Hindi',
    sampleHindiText: 'हे दोस्तों! आज हम इतिहास और दुनिया के इस रोचक अध्याय को करीब से देखेंगे।',
  },
  {
    id: 'Puck',
    label: 'Puck (Male - Friendly & Modern)',
    shortName: 'Puck',
    gender: 'male',
    fallbackPitch: 0.94,
    fallbackRate: 1.02,
    stylePrompt: 'Friendly, modern, upbeat Indian male educator explaining clearly in conversational Hindi',
    sampleHindiText: 'हे दोस्तों! चलिए इस टॉपिक को एकदम स्मार्ट और आसान अंदाज़ में सीखते हैं।',
  },
  {
    id: 'Fenrir',
    label: 'Fenrir (Male - Calm Mentor)',
    shortName: 'Fenrir',
    gender: 'male',
    fallbackPitch: 0.78,
    fallbackRate: 0.91,
    stylePrompt: 'Calm, wise, steady Indian male mentor teaching thoughtfully in clear Hindi',
    sampleHindiText: 'नमस्ते विद्यार्थियों! आइए ध्यान से इस विषय की हर बारीकी को समझते हैं।',
  },
];

export const VALID_STUDIO_VOICES = new Set<StudioVoiceId>(STUDIO_VOICES.map((v) => v.id));

const VOICE_META_MAP: Record<StudioVoiceId, StudioVoiceMeta> = STUDIO_VOICES.reduce(
  (acc, v) => {
    acc[v.id] = v;
    return acc;
  },
  {} as Record<StudioVoiceId, StudioVoiceMeta>
);

export const DEFAULT_SUBJECT_VOICES: SubjectVoiceMap = {
  Maths: 'Aoede',
  Science: 'Kore',
  Hindi: 'Leda',
  'Social Science': 'Charon',
  English: 'Puck',
  Sanskrit: 'Fenrir',
};

export const FALLBACK_SUBJECT_LIST = [
  'Maths',
  'Science',
  'Social Science',
  'Hindi',
  'English',
  'Sanskrit',
];

export function normalizeStudioVoiceId(raw: unknown, fallback: StudioVoiceId = 'Aoede'): StudioVoiceId {
  if (typeof raw === 'string' && VALID_STUDIO_VOICES.has(raw as StudioVoiceId)) {
    return raw as StudioVoiceId;
  }
  return fallback;
}

export function getStudioVoiceMeta(voiceId: StudioVoiceId | string | undefined | null): StudioVoiceMeta {
  const normalized = normalizeStudioVoiceId(voiceId, 'Aoede');
  return VOICE_META_MAP[normalized] || VOICE_META_MAP.Aoede;
}

export function getVoiceGender(voiceId: StudioVoiceId | string | undefined | null): 'female' | 'male' {
  return getStudioVoiceMeta(voiceId).gender;
}

export function normalizeSubjectVoiceMap(raw: unknown): SubjectVoiceMap {
  const result: SubjectVoiceMap = { ...DEFAULT_SUBJECT_VOICES };
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const cleanKey = k.trim().slice(0, 60);
      if (cleanKey && typeof v === 'string' && VALID_STUDIO_VOICES.has(v as StudioVoiceId)) {
        result[cleanKey] = v as StudioVoiceId;
      }
    }
  }
  return result;
}

/**
 * Matches any Subject Name / ID (Hindi or English aliases like "Math", "गणित", "SST", "Physics")
 * against the Admin's saved `subject_voices` map, falling back cleanly to smart defaults.
 */
export function resolveVoiceForSubject(
  subjectName?: string | null,
  customMap?: SubjectVoiceMap | null
): StudioVoiceId {
  const map = customMap ? normalizeSubjectVoiceMap(customMap) : getStoredSubjectVoices();
  const raw = (subjectName || '').trim();
  if (!raw) return 'Aoede';

  // 1. Exact key match
  if (map[raw] && VALID_STUDIO_VOICES.has(map[raw])) {
    return map[raw];
  }

  // 2. Case-insensitive key match
  const lower = raw.toLowerCase();
  for (const [key, voice] of Object.entries(map)) {
    if (key.toLowerCase() === lower) {
      return voice;
    }
  }

  // 3. Canonical subject alias match
  const aliasMatch = (keywords: string[], canonicalKey: string, defaultVoice: StudioVoiceId) => {
    if (keywords.some((kw) => lower.includes(kw))) {
      for (const [k, v] of Object.entries(map)) {
        if (k.toLowerCase().includes(canonicalKey.toLowerCase())) return v;
      }
      return map[canonicalKey] || defaultVoice;
    }
    return null;
  };

  return (
    aliasMatch(['math', 'गणित', 'algebra', 'geometry', 'trigonometry'], 'Maths', 'Aoede') ||
    aliasMatch(
      ['social', 'sst', 'history', 'geography', 'civics', 'economics', 'सामाजिक', 'इतिहास', 'भूगोल'],
      'Social Science',
      'Charon'
    ) ||
    aliasMatch(
      ['science', 'physics', 'chemistry', 'biology', 'विज्ञान', 'भौतिक', 'रसायन', 'जीव'],
      'Science',
      'Kore'
    ) ||
    aliasMatch(['hindi', 'हिन्दी', 'हिंदी', 'व्याकरण'], 'Hindi', 'Leda') ||
    aliasMatch(['english', 'अंग्रेजी', 'grammar'], 'English', 'Puck') ||
    aliasMatch(['sanskrit', 'संस्कृत'], 'Sanskrit', 'Fenrir') ||
    'Fenrir'
  );
}

interface StoredWebSettingsLocal {
  site_name?: string;
  subject_voices?: SubjectVoiceMap;
  updated_at?: number;
}

function readLocalWebSettings(): StoredWebSettingsLocal {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(WEB_SETTINGS_LOCAL_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as StoredWebSettingsLocal;
  } catch {
    return {};
  }
}

export function mirrorWebSettingsLocal(patch: {
  site_name?: string;
  subject_voices?: SubjectVoiceMap;
}): void {
  if (typeof window === 'undefined') return;
  try {
    const prev = readLocalWebSettings();
    const next: StoredWebSettingsLocal = {
      ...prev,
      ...(patch.site_name !== undefined ? { site_name: patch.site_name } : {}),
      ...(patch.subject_voices !== undefined
        ? { subject_voices: normalizeSubjectVoiceMap(patch.subject_voices) }
        : {}),
      updated_at: Date.now(),
    };
    window.localStorage.setItem(WEB_SETTINGS_LOCAL_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

export function getStoredSubjectVoices(): SubjectVoiceMap {
  const local = readLocalWebSettings();
  if (local.subject_voices && Object.keys(local.subject_voices).length > 0) {
    return normalizeSubjectVoiceMap(local.subject_voices);
  }
  const sec = instantCache.getSecurityConfig();
  if (sec?.subject_voices && Object.keys(sec.subject_voices).length > 0) {
    return normalizeSubjectVoiceMap(sec.subject_voices);
  }
  return { ...DEFAULT_SUBJECT_VOICES };
}
