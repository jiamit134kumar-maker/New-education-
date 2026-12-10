import type { StudioVoiceId, TeacherVoicePresetId } from '../types';
import { getVoiceGender } from './subjectVoices';

const DEFAULT_FALLBACK_PRESET: TeacherVoicePresetId = 'female_priya';

/**
 * Option A: 100% Offline 60fps Smooth 6-Voice Classroom Teacher Narrator (Web Speech API, ₹0)
 * - 6 Admin-configurable Voice Presets (3 Female + 3 Male) with strict gender voice filtering & calibrated pitch/rate
 * - Classroom Storytelling Flow:
 *     Step 1 Intro: "हे दोस्तों! आज हम सीखेंगे [topic]। चलिए इसे बिल्कुल आसान तरीके से शुरू करते हैं। "
 *     Final Step Outro: " तो देखा दोस्तों, यह कितना आसान था! अब आपको जो होमवर्क मिला है, उसे भी ऐसे ही हल करके चेक ज़रूर कराइएगा।"
 * - NEVER splits on commas (`,`) -> zero choppy pauses! Splits only on full sentence endings (`।`, `?`, `!`) with 90ms smooth transition
 * - TRUE `onstart`-locked sync: emits `onSpeechStart` the exact millisecond word #1 is spoken
 * - Zero-CPU pre-warmed sentence playback + synchronous Android Chrome user-gesture unlock + 15s freeze watchdog
 */

export interface TeacherVoicePresetMeta {
  id: TeacherVoicePresetId;
  label: string;
  gender: 'female' | 'male';
  pitch: number;
  rate: number;
  sampleText: string;
}

export const TEACHER_VOICE_PRESETS: TeacherVoicePresetMeta[] = [
  {
    id: 'female_priya',
    label: 'Priya (Female - Sweet & Warm)',
    gender: 'female',
    pitch: 1.22,
    rate: 0.98,
    sampleText: 'हे दोस्तों! मैं प्रिया हूँ। चलिए आज का टॉपिक बिल्कुल आसान तरीके से समझते हैं।',
  },
  {
    id: 'female_ananya',
    label: 'Ananya (Female - Clear & Energetic)',
    gender: 'female',
    pitch: 1.28,
    rate: 1.04,
    sampleText: 'हे दोस्तों! मैं अनन्या हूँ। आज हम इसे बहुत ही मज़ेदार और सरल तरीके से सीखेंगे।',
  },
  {
    id: 'female_meera',
    label: 'Meera (Female - Soft & Calm)',
    gender: 'female',
    pitch: 1.15,
    rate: 0.92,
    sampleText: 'नमस्ते बच्चों! मैं मीरा हूँ। आइए शांति से हर एक स्टेप को अच्छे से समझते हैं।',
  },
  {
    id: 'male_aarav',
    label: 'Aarav (Male - Deep & Clear)',
    gender: 'male',
    pitch: 0.84,
    rate: 0.96,
    sampleText: 'हे दोस्तों! मैं आरव हूँ। चलिए आज के कॉन्सेप्ट को साफ़ और आसान भाषा में समझते हैं।',
  },
  {
    id: 'male_rohan',
    label: 'Rohan (Male - Friendly & Energetic)',
    gender: 'male',
    pitch: 0.92,
    rate: 1.03,
    sampleText: 'हे दोस्तों! मैं रोहन हूँ। आज हम इसे बिल्कुल आसान ट्रिक के साथ सीखने वाले हैं।',
  },
  {
    id: 'male_vikram',
    label: 'Vikram (Male - Calm Mentor)',
    gender: 'male',
    pitch: 0.78,
    rate: 0.91,
    sampleText: 'नमस्ते विद्यार्थियों! मैं विक्रम हूँ। आइए आज का पाठ ध्यान से और गहराई से समझें।',
  },
];

const PRESET_MAP: Record<TeacherVoicePresetId, TeacherVoicePresetMeta> = TEACHER_VOICE_PRESETS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<TeacherVoicePresetId, TeacherVoicePresetMeta>
);

export function getVoicePresetMeta(
  presetId?: TeacherVoicePresetId | null,
  genderOverride?: 'female' | 'male'
): TeacherVoicePresetMeta {
  if (genderOverride === 'male') return PRESET_MAP.male_aarav;
  if (genderOverride === 'female') return PRESET_MAP.female_priya;
  if (presetId && PRESET_MAP[presetId]) return PRESET_MAP[presetId];
  return PRESET_MAP[DEFAULT_FALLBACK_PRESET];
}

const SENTENCE_TRANSITION_MS = 90;
const PULSE_INTERVAL_MS = 165;
const FINAL_STEP_OUTRO =
  ' तो देखा दोस्तों, यह कितना आसान था! अब आपको जो होमवर्क मिला है, उसे भी ऐसे ही हल करके चेक ज़रूर कराइएगा।';

const MALE_VOICE_MARKER = /(?:^|[\s_-])(hib|hie|hemant|madhur|prabhat|ravi|male)(?:$|[\s_-])/i;
const FEMALE_VOICE_MARKER =
  /(?:^|[\s_-])(hia|hid|swara|lekha|heera|kalpana|neerja|ananya|priya|meera|female)(?:$|[\s_-])/i;

const FEMALE_PRIORITY_PATTERNS: RegExp[] = [
  /hi-in-x-hia-local/i,
  /hi-in-x-hid-local/i,
  /hi-in-x-hia-network/i,
  /hi-in-x-hid-network/i,
  /microsoft\s*swara/i,
  /swara/i,
  /lekha/i,
  /heera/i,
  /kalpana/i,
  /neerja/i,
  /hia|hid|female/i,
  /google\s*हिन्दी/i,
  /google\s*hindi/i,
];

const MALE_PRIORITY_PATTERNS: RegExp[] = [
  /hi-in-x-hib-local/i,
  /hi-in-x-hie-local/i,
  /microsoft\s*madhur/i,
  /madhur/i,
  /hemant/i,
  /prabhat/i,
  /hib|hie|male/i,
];

const cachedVoiceByGender: Record<'female' | 'male', SpeechSynthesisVoice | null> = {
  female: null,
  male: null,
};

let engineInitialized = false;
let activeUtteranceHold: SpeechSynthesisUtterance | null = null;
let globalSessionCounter = 0;

export interface DeviceHindiVoiceAvailability {
  hasVoicesLoaded: boolean;
  totalHindiVoices: number;
  hasFemaleHindiVoice: boolean;
  onlySingleMaleVoice: boolean;
}

/**
 * Inspects installed browser/Android TTS voices to determine whether a genuine
 * Indian Female Hindi voice pack (`hia`, `hid`, `Swara`, `Lekha`, `Heera`, `Kalpana`, `Neerja`)
 * is available, or whether the device only exposes a single default/male Hindi voice.
 */
export function detectDeviceFemaleHindiAvailability(): DeviceHindiVoiceAvailability {
  if (!isSpeechSynthesisSupported()) {
    return {
      hasVoicesLoaded: false,
      totalHindiVoices: 0,
      hasFemaleHindiVoice: false,
      onlySingleMaleVoice: false,
    };
  }

  const allVoices = window.speechSynthesis.getVoices() || [];
  if (allVoices.length === 0) {
    return {
      hasVoicesLoaded: false,
      totalHindiVoices: 0,
      hasFemaleHindiVoice: false,
      onlySingleMaleVoice: false,
    };
  }

  const hindiVoices = allVoices.filter((v) => {
    const lang = (v.lang || '').toLowerCase().replace('_', '-');
    return lang === 'hi' || lang.startsWith('hi-');
  });

  const explicitFemaleVoices = hindiVoices.filter((v) => {
    const combined = `${v.name || ''} ${v.voiceURI || ''}`;
    return !MALE_VOICE_MARKER.test(combined) && FEMALE_VOICE_MARKER.test(combined);
  });

  const explicitMaleVoices = hindiVoices.filter((v) => {
    const combined = `${v.name || ''} ${v.voiceURI || ''}`;
    return MALE_VOICE_MARKER.test(combined);
  });

  const hasFemaleHindiVoice = explicitFemaleVoices.length > 0;
  const onlySingleMaleVoice =
    !hasFemaleHindiVoice &&
    ((hindiVoices.length === 1 && (explicitMaleVoices.length === 1 || !hasFemaleHindiVoice)) ||
      (hindiVoices.length > 0 && explicitMaleVoices.length === hindiVoices.length));

  return {
    hasVoicesLoaded: true,
    totalHindiVoices: hindiVoices.length,
    hasFemaleHindiVoice,
    onlySingleMaleVoice,
  };
}

export interface VoiceNarratorCallbacks {
  onSpeechStart?: () => void;
  onSpeakingChange?: (isSpeaking: boolean) => void;
  onSpeechProgress?: (progress0to1: number) => void;
  onSpeechPulse?: () => void;
  onStepSpeechComplete?: () => void;
  onUnavailable?: () => void;
}

export interface SpeechSessionHandle {
  sessionId: number;
  stepText: string;
  estimatedDurationMs: number;
  attachCallbacks: (callbacks: VoiceNarratorCallbacks) => void;
  pause: () => void;
  resume: () => void;
  cancel: () => void;
  hasStarted: () => boolean;
  isCompleted: () => boolean;
  isUnavailable: () => boolean;
}

let pendingGestureSession: SpeechSessionHandle | null = null;

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof window.SpeechSynthesisUtterance !== 'undefined'
  );
}

function scoreVoiceForGender(v: SpeechSynthesisVoice, gender: 'female' | 'male'): number {
  const lang = (v.lang || '').toLowerCase().replace('_', '-');
  const isHindi = lang === 'hi' || lang.startsWith('hi-');
  if (!isHindi) return 0;

  const combined = `${v.name || ''} ${v.voiceURI || ''}`;
  const localBonus = v.localService ? 90 : 0;

  if (gender === 'female') {
    // Strictly exclude male Hindi voices whenever any female/neutral hi voice exists
    if (MALE_VOICE_MARKER.test(combined)) {
      return 10;
    }
    for (let i = 0; i < FEMALE_PRIORITY_PATTERNS.length; i++) {
      if (FEMALE_PRIORITY_PATTERNS[i].test(combined)) {
        return 1500 + localBonus - i * 25;
      }
    }
    return 560 + localBonus + (lang === 'hi-in' ? 30 : 0);
  }

  // Male preset: strictly exclude female markers whenever a male hi voice exists
  if (FEMALE_VOICE_MARKER.test(combined)) {
    return 10;
  }
  for (let i = 0; i < MALE_PRIORITY_PATTERNS.length; i++) {
    if (MALE_PRIORITY_PATTERNS[i].test(combined)) {
      return 1500 + localBonus - i * 25;
    }
  }
  return 560 + localBonus + (lang === 'hi-in' ? 30 : 0);
}

export function selectPreferredTeacherVoice(
  presetId?: TeacherVoicePresetId | null
): SpeechSynthesisVoice | null {
  if (!isSpeechSynthesisSupported()) return null;

  const preset = getVoicePresetMeta(presetId);
  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) return cachedVoiceByGender[preset.gender];

  let best: SpeechSynthesisVoice | null = null;
  let bestScore = 0;

  for (const v of voices) {
    const sc = scoreVoiceForGender(v, preset.gender);
    if (sc > bestScore) {
      bestScore = sc;
      best = v;
    }
  }

  if (best && bestScore > 0) {
    cachedVoiceByGender[preset.gender] = best;
  }
  return cachedVoiceByGender[preset.gender];
}

export function initVoiceEngine(): void {
  if (engineInitialized || !isSpeechSynthesisSupported()) return;
  engineInitialized = true;

  const scan = () => {
    try {
      selectPreferredTeacherVoice('female_priya');
      selectPreferredTeacherVoice('male_aarav');
    } catch {
      // non-fatal
    }
  };

  scan();

  try {
    const synth = window.speechSynthesis;
    if (typeof synth.addEventListener === 'function') {
      synth.addEventListener('voiceschanged', scan);
    } else {
      const prev = synth.onvoiceschanged;
      synth.onvoiceschanged = (ev) => {
        cachedVoiceByGender.female = null;
        cachedVoiceByGender.male = null;
        scan();
        if (typeof prev === 'function') {
          prev.call(synth, ev);
        }
      };
    }
  } catch {
    // non-fatal
  }

  window.setTimeout(scan, 200);
  window.setTimeout(scan, 600);
  window.setTimeout(scan, 1500);

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        cancelAllTeacherSpeech();
      }
    });
  }
}

/**
 * Normalizes any Hindi/English/LaTeX math/chemistry snippet into smooth spoken Hindi.
 */
export function normalizeSnippetForHindiSpeech(rawText: string): string {
  if (!rawText) return '';

  let s = rawText
    .replace(/\r\n/g, ' ')
    .replace(/\n+/g, ' ')
    .replace(/\*\*([^*]+?)\*\*/g, '$1')
    .replace(/__([^_]+?)__/g, '$1')
    .replace(/^\s*(?:चरण|step)\s*\d+\s*[:：.-]\s*/i, '')
    .trim();

  for (let pass = 0; pass < 3; pass++) {
    s = s.replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|boldsymbol|rm)\s*\{([^{}]*)\}/g, '$1');
  }

  // Chemistry formulas first
  s = s
    .replace(/\bC_?\{?6\}?H_?\{?12\}?O_?\{?6\}?\b|C₆H₁₂O₆/g, ' ग्लूकोज़ ')
    .replace(/\bH_?\{?2\}?SO_?\{?4\}?\b|H₂SO₄/g, ' एच टू एस ओ फोर ')
    .replace(/\bH_?\{?2\}?O\b|H₂O/g, ' एच टू ओ ')
    .replace(/\bCO_?\{?2\}?\b|CO₂/g, ' सी ओ टू ')
    .replace(/\bO_?\{?2\}?\b|O₂/g, ' ओ टू ')
    .replace(/\bH_?\{?2\}?\b|H₂/g, ' एच टू ')
    .replace(/\bN_?\{?2\}?\b|N₂/g, ' एन टू ')
    .replace(/\bNaCl\b/g, ' एन ए सी एल ')
    .replace(/\bHCl\b/g, ' एच सी एल ')
    .replace(/\bNaOH\b/g, ' एन ए ओ एच ');

  s = s.replace(/\$\$/g, ' ').replace(/\$/g, ' ');
  s = s.replace(/\\(?:left|right|big|Big|bigg|Bigg|displaystyle|textstyle|quad|qquad|,|;|!)/g, ' ');

  for (let pass = 0; pass < 3; pass++) {
    s = s.replace(/-\s*\\d?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, ' माइनस $1 बटा $2 ');
    s = s.replace(/\\d?frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g, ' $1 बटा $2 ');
  }

  s = s
    .replace(/\\sqrt\s*\{([^{}]+)\}/g, ' रूट $1 ')
    .replace(/√\s*\(([^)]+)\)/g, ' रूट $1 ')
    .replace(/√\s*([a-zA-Z0-9]+)/g, ' रूट $1 ');

  s = s
    .replace(/([a-zA-Z0-9\u0900-\u097F)]+)\s*\^\s*\{?\s*2\s*\}?/g, '$1 स्क्वायर ')
    .replace(/([a-zA-Z0-9\u0900-\u097F)]+)\s*²/g, '$1 स्क्वायर ')
    .replace(/([a-zA-Z0-9\u0900-\u097F)]+)\s*\^\s*\{?\s*3\s*\}?/g, '$1 क्यूब ')
    .replace(/([a-zA-Z0-9\u0900-\u097F)]+)\s*³/g, '$1 क्यूब ')
    .replace(
      /([a-zA-Z0-9\u0900-\u097F)]+)\s*\^\s*\{?\s*-\s*([a-zA-Z0-9]+)\s*\}?/g,
      '$1 की घात माइनस $2 '
    )
    .replace(
      /([a-zA-Z0-9\u0900-\u097F)]+)\s*\^\s*\{?\s*([a-zA-Z0-9]+)\s*\}?/g,
      '$1 की घात $2 '
    );

  // Plain fractions: -3/4 -> "माइनस 3 बटा 4", 2/3 -> "2 बटा 3"
  s = s
    .replace(/(^|[\s(=,;:])-\s*(\d+)\s*\/\s*(\d+)(?=[\s).,;।?!:]|$)/g, '$1 माइनस $2 बटा $3 ')
    .replace(/(^|[\s(=,;:])(\d+)\s*\/\s*(\d+)(?=[\s).,;।?!:]|$)/g, '$1 $2 बटा $3 ');

  s = s
    .replace(/(\d)\s*-\s*(\d)/g, '$1 माइनस $2')
    .replace(/(^|[\s(=,;:\[])-\s*(\d+(?:\.\d+)?)(?=[\s).,;।?!:\]]|$)/g, '$1 माइनस $2');

  // Remove decorative parentheses around English scientific terms so flow stays smooth
  s = s.replace(/\(\s*([A-Za-z][A-Za-z0-9\s-]{1,40})\s*\)/g, ' $1 ');

  s = s
    .replace(/\\times|×/g, ' गुणा ')
    .replace(/\\div|÷/g, ' भाग ')
    .replace(/\\pm|±/g, ' प्लस माइनस ')
    .replace(/\\neq|≠/g, ' बराबर नहीं ')
    .replace(/\\leq|≤/g, ' छोटा या बराबर ')
    .replace(/\\geq|≥/g, ' बड़ा या बराबर ')
    .replace(/\\approx|≈/g, ' लगभग बराबर ')
    .replace(/\\rightarrow|\\to|→|->/g, ', ')
    .replace(/\\pi|π/g, ' पाई ')
    .replace(/\\theta|θ/g, ' थीटा ')
    .replace(/°|\\circ/g, ' डिग्री ')
    .replace(/=/g, ' बराबर ')
    .replace(/\s*\+\s*/g, ' प्लस ');

  s = s
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/[\\{}[\]^_$|★•▪▶▸►]/g, ' ')
    .replace(/[()]/g, ' ')
    .replace(/\s+([।,?!.])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return s;
}

/**
 * Formats a diagram step into warm classroom storytelling Hindi:
 * - Step 1: Friendly intro naming the topic
 * - Middle Steps: Smooth conversational Hindi preserving English terms naturally
 * - Final Step: Warm homework reminder outro
 */
export function formatStepForNaturalHindiSpeech(
  rawText: string,
  stepIndex: number,
  totalSteps = 1,
  topicTitle = '',
  skipAutoGreeting = false
): string {
  const body = normalizeSnippetForHindiSpeech(rawText);
  if (!body) return '';

  const parts: string[] = [];

  if (!skipAutoGreeting && stepIndex === 0 && !body.startsWith('हे दोस्तों')) {
    const spokenTopic = normalizeSnippetForHindiSpeech(topicTitle).replace(/[।.?!]+$/g, '').trim();
    if (spokenTopic) {
      parts.push(`हे दोस्तों! आज हम आसान तरीके से समझेंगे ${spokenTopic}।`);
    } else {
      parts.push('हे दोस्तों! चलिए आज का टॉपिक बिल्कुल आसान तरीके से समझते हैं।');
    }
  }

  parts.push(body);

  if (!skipAutoGreeting && stepIndex === Math.max(0, totalSteps - 1) && !body.includes('होमवर्क')) {
    parts.push(FINAL_STEP_OUTRO.trim());
  }

  return parts.join(' ').replace(/\s{2,}/g, ' ').trim();
}

/**
 * NEVER splits on commas (`,`)! Splits ONLY on full sentence endings (`।`, `?`, `!`, non-decimal `.`)
 * so speech flows smoothly like butter with zero choppy pauses and zero 15s Chrome freezes.
 */
export function splitIntoSmoothSentences(formattedText: string): string[] {
  if (!formattedText) return [];

  const sentences = formattedText
    .split(/(?<=[।?!])\s+|(?<!\d)\.(?!\d)\s+/)
    .map((c) => c.trim())
    .filter((c) => c.replace(/[।.,?!;\s]/g, '').length > 0);

  return sentences.length > 0 ? sentences : [formattedText.trim()];
}

export function estimateSpeechDurationMs(sentences: string[], rate = 0.98): number {
  const totalChars = sentences.reduce((sum, c) => sum + c.length, 0);
  const pauseMs = Math.max(0, sentences.length - 1) * SENTENCE_TRANSITION_MS;
  const charsPerSec = 14.2 * Math.max(0.75, Math.min(1.25, rate));
  const speakingMs = (totalChars / charsPerSec) * 1000;
  return Math.max(2400, Math.round(speakingMs + pauseMs));
}

export function cancelAllTeacherSpeech(): void {
  globalSessionCounter += 1;
  activeUtteranceHold = null;
  pendingGestureSession = null;
  if (isSpeechSynthesisSupported()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // non-fatal
    }
  }
}

/**
 * Plays a crisp 2-second Hindi classroom sample for the Admin "Test" button.
 */
export function testTeacherVoicePreset(
  presetId: TeacherVoicePresetId,
  onDone?: () => void
): void {
  if (!isSpeechSynthesisSupported()) {
    onDone?.();
    return;
  }

  cancelAllTeacherSpeech();
  const preset = getVoicePresetMeta(presetId);
  const utterance = new window.SpeechSynthesisUtterance(preset.sampleText);
  const voice = selectPreferredTeacherVoice(preset.id);

  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang || 'hi-IN';
  } else {
    utterance.lang = 'hi-IN';
  }
  utterance.rate = preset.rate;
  utterance.pitch = preset.pitch;
  utterance.volume = 1.0;

  activeUtteranceHold = utterance;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    activeUtteranceHold = null;
    onDone?.();
  };

  utterance.onend = finish;
  utterance.onerror = finish;
  window.setTimeout(finish, 6500);

  try {
    window.speechSynthesis.speak(utterance);
  } catch {
    finish();
  }
}

/**
 * Plays a gender-matched Hindi sample using offline Web Speech API when Studio TTS is offline.
 */
export function testGenderFallbackVoice(
  gender: 'female' | 'male',
  sampleText?: string,
  onDone?: () => void
): void {
  const presetId: TeacherVoicePresetId = gender === 'male' ? 'male_aarav' : 'female_priya';
  if (!isSpeechSynthesisSupported()) {
    onDone?.();
    return;
  }

  cancelAllTeacherSpeech();
  const preset = getVoicePresetMeta(presetId, gender);
  const utterance = new window.SpeechSynthesisUtterance(sampleText || preset.sampleText);
  const voice = selectPreferredTeacherVoice(preset.id);

  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang || 'hi-IN';
  } else {
    utterance.lang = 'hi-IN';
  }
  utterance.rate = preset.rate;
  utterance.pitch = preset.pitch;
  utterance.volume = 1.0;

  activeUtteranceHold = utterance;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    activeUtteranceHold = null;
    onDone?.();
  };

  utterance.onend = finish;
  utterance.onerror = finish;
  window.setTimeout(finish, 6500);

  try {
    window.speechSynthesis.speak(utterance);
  } catch {
    finish();
  }
}

interface InternalStartOptions {
  text: string;
  stepIndex: number;
  totalSteps: number;
  topicTitle?: string;
  prewarmedSentences?: string[];
  synchronousGestureStart: boolean;
  voiceGender?: 'female' | 'male';
  studioVoiceId?: StudioVoiceId;
  skipAutoGreeting?: boolean;
  callbacks?: VoiceNarratorCallbacks;
}

function createAndStartSpeechSession(opts: InternalStartOptions): SpeechSessionHandle {
  initVoiceEngine();

  const resolvedGender =
    opts.voiceGender || (opts.studioVoiceId ? getVoiceGender(opts.studioVoiceId) : 'female');
  const preset = getVoicePresetMeta(undefined, resolvedGender);
  const sentences =
    opts.prewarmedSentences && opts.prewarmedSentences.length > 0
      ? opts.prewarmedSentences
      : splitIntoSmoothSentences(
          formatStepForNaturalHindiSpeech(
            opts.text,
            opts.stepIndex,
            opts.totalSteps,
            opts.topicTitle || '',
            Boolean(opts.skipAutoGreeting)
          )
        );

  const estimatedDurationMs = estimateSpeechDurationMs(sentences, preset.rate);
  const totalChars = Math.max(1, sentences.reduce((sum, c) => sum + c.length, 0));

  let callbacks: VoiceNarratorCallbacks = opts.callbacks || {};
  const sessionId = ++globalSessionCounter;

  let sentenceIndex = 0;
  let completedChars = 0;
  let cancelled = false;
  let paused = false;
  let completed = false;
  let unavailable = false;
  let currentlySpeaking = false;
  let hasStartedAny = false;
  let latestProgress = 0;

  let transitionTimerId: number | null = null;
  let watchdogTimerId: number | null = null;
  let stallGuardTimerId: number | null = null;
  let pulseIntervalId: number | null = null;

  const clearAllTimers = () => {
    if (transitionTimerId !== null) {
      window.clearTimeout(transitionTimerId);
      transitionTimerId = null;
    }
    if (watchdogTimerId !== null) {
      window.clearTimeout(watchdogTimerId);
      watchdogTimerId = null;
    }
    if (stallGuardTimerId !== null) {
      window.clearTimeout(stallGuardTimerId);
      stallGuardTimerId = null;
    }
    if (pulseIntervalId !== null) {
      window.clearInterval(pulseIntervalId);
      pulseIntervalId = null;
    }
  };

  const isAlive = () =>
    !cancelled && !completed && !unavailable && sessionId === globalSessionCounter;

  const emitSpeaking = (speaking: boolean) => {
    currentlySpeaking = speaking;
    callbacks.onSpeakingChange?.(speaking);
  };

  const emitProgress = (p: number) => {
    const clamped = Math.max(latestProgress, Math.min(1, p));
    latestProgress = clamped;
    callbacks.onSpeechProgress?.(clamped);
  };

  const stopPulseEmitter = () => {
    if (pulseIntervalId !== null) {
      window.clearInterval(pulseIntervalId);
      pulseIntervalId = null;
    }
  };

  const startPulseEmitter = (chunkStartTs: number, chunkLen: number, chunkEstMs: number) => {
    stopPulseEmitter();
    pulseIntervalId = window.setInterval(() => {
      if (!isAlive() || paused || !currentlySpeaking) {
        stopPulseEmitter();
        return;
      }
      callbacks.onSpeechPulse?.();
      const elapsed = performance.now() - chunkStartTs;
      const chunkRatio = Math.min(0.95, elapsed / Math.max(500, chunkEstMs));
      const overall = (completedChars + chunkLen * chunkRatio) / totalChars;
      emitProgress(Math.min(0.97, overall));
    }, PULSE_INTERVAL_MS);
  };

  const finishStepCleanly = () => {
    if (!isAlive()) return;
    completed = true;
    clearAllTimers();
    activeUtteranceHold = null;
    if (pendingGestureSession?.sessionId === sessionId) {
      pendingGestureSession = null;
    }
    emitProgress(1);
    emitSpeaking(false);
    callbacks.onStepSpeechComplete?.();
  };

  const markUnavailable = () => {
    if (!isAlive()) return;
    unavailable = true;
    clearAllTimers();
    activeUtteranceHold = null;
    if (pendingGestureSession?.sessionId === sessionId) {
      pendingGestureSession = null;
    }
    emitSpeaking(false);
    callbacks.onUnavailable?.();
  };

  const speakSentenceAt = (idx: number) => {
    if (!isAlive() || paused) return;
    if (idx >= sentences.length) {
      finishStepCleanly();
      return;
    }

    const sentenceText = sentences[idx];
    const charsPerSec = 14.2 * Math.max(0.75, Math.min(1.25, preset.rate));
    const chunkEstMs = Math.max(1000, Math.round((sentenceText.length / charsPerSec) * 1000));

    const utterance = new window.SpeechSynthesisUtterance(sentenceText);
    const voice = selectPreferredTeacherVoice(preset.id);
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang || 'hi-IN';
    } else {
      utterance.lang = 'hi-IN';
    }
    utterance.rate = preset.rate;
    utterance.pitch = preset.pitch;
    utterance.volume = 1.0;

    activeUtteranceHold = utterance;
    let settled = false;
    let chunkStartTs = performance.now();

    const advanceAfterSentence = () => {
      if (settled || !isAlive()) return;
      settled = true;
      stopPulseEmitter();
      if (watchdogTimerId !== null) {
        window.clearTimeout(watchdogTimerId);
        watchdogTimerId = null;
      }
      if (stallGuardTimerId !== null) {
        window.clearTimeout(stallGuardTimerId);
        stallGuardTimerId = null;
      }

      completedChars += sentenceText.length;
      sentenceIndex = idx + 1;
      emitProgress(Math.min(0.99, completedChars / totalChars));

      if (sentenceIndex >= sentences.length) {
        finishStepCleanly();
        return;
      }

      if (paused) {
        emitSpeaking(false);
        return;
      }

      // Ultra-smooth 90ms transition between full sentences (keeps speaking glow steady!)
      transitionTimerId = window.setTimeout(() => {
        transitionTimerId = null;
        if (!isAlive() || paused) return;
        speakSentenceAt(sentenceIndex);
      }, SENTENCE_TRANSITION_MS);
    };

    // Guard for devices where speechSynthesis exists but silently never starts
    if (idx === 0 && !hasStartedAny) {
      if (stallGuardTimerId !== null) window.clearTimeout(stallGuardTimerId);
      stallGuardTimerId = window.setTimeout(() => {
        if (!isAlive() || hasStartedAny || paused) return;
        const synth = window.speechSynthesis;
        if (!synth.speaking && !synth.pending) {
          markUnavailable();
        }
      }, 2200);
    }

    // Chrome 15-second freeze watchdog
    if (watchdogTimerId !== null) window.clearTimeout(watchdogTimerId);
    const watchdogMs = Math.min(14_500, chunkEstMs + 4200);
    watchdogTimerId = window.setTimeout(() => {
      if (settled || !isAlive() || paused) return;
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
      advanceAfterSentence();
    }, watchdogMs);

    utterance.onstart = () => {
      if (!isAlive()) return;
      const isFirstStart = !hasStartedAny;
      hasStartedAny = true;
      chunkStartTs = performance.now();
      if (stallGuardTimerId !== null) {
        window.clearTimeout(stallGuardTimerId);
        stallGuardTimerId = null;
      }
      if (isFirstStart) {
        callbacks.onSpeechStart?.();
      }
      emitSpeaking(true);
      callbacks.onSpeechPulse?.();
      startPulseEmitter(chunkStartTs, sentenceText.length, chunkEstMs);
    };

    utterance.onboundary = (event) => {
      if (!isAlive() || paused) return;
      callbacks.onSpeechPulse?.();
      if (typeof event.charIndex === 'number' && event.charIndex >= 0) {
        const overall =
          (completedChars + Math.min(sentenceText.length, event.charIndex)) / totalChars;
        emitProgress(Math.min(0.98, overall));
      }
    };

    utterance.onend = () => {
      advanceAfterSentence();
    };

    utterance.onerror = (ev) => {
      if (settled || !isAlive()) return;
      const errCode = ev?.error || '';
      if (errCode === 'interrupted' || errCode === 'canceled') {
        return;
      }
      if (!hasStartedAny) {
        markUnavailable();
      } else {
        advanceAfterSentence();
      }
    };

    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      markUnavailable();
    }
  };

  const handle: SpeechSessionHandle = {
    sessionId,
    stepText: opts.text,
    estimatedDurationMs,
    attachCallbacks: (nextCallbacks) => {
      callbacks = nextCallbacks;
      if (unavailable) {
        callbacks.onUnavailable?.();
      } else if (completed) {
        callbacks.onSpeechStart?.();
        callbacks.onSpeechProgress?.(1);
        callbacks.onSpeakingChange?.(false);
        callbacks.onStepSpeechComplete?.();
      } else {
        if (hasStartedAny) {
          callbacks.onSpeechStart?.();
        }
        callbacks.onSpeakingChange?.(currentlySpeaking);
        callbacks.onSpeechProgress?.(latestProgress);
      }
    },
    pause: () => {
      if (!isAlive() || paused) return;
      paused = true;
      clearAllTimers();
      emitSpeaking(false);
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    },
    resume: () => {
      if (!isAlive() || !paused) return;
      paused = false;
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
      speakSentenceAt(sentenceIndex);
    },
    cancel: () => {
      cancelled = true;
      paused = false;
      clearAllTimers();
      activeUtteranceHold = null;
      if (pendingGestureSession?.sessionId === sessionId) {
        pendingGestureSession = null;
      }
      if (sessionId === globalSessionCounter) {
        globalSessionCounter += 1;
      }
      emitSpeaking(false);
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    },
    hasStarted: () => hasStartedAny,
    isCompleted: () => completed,
    isUnavailable: () => unavailable,
  };

  if (!isSpeechSynthesisSupported() || sentences.length === 0) {
    unavailable = true;
    window.setTimeout(() => callbacks.onUnavailable?.(), 0);
    return handle;
  }

  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }

  if (opts.synchronousGestureStart) {
    // CRITICAL FOR ANDROID CHROME: invoke speak() synchronously inside user click stack for 0ms start!
    speakSentenceAt(0);
  } else {
    transitionTimerId = window.setTimeout(() => {
      transitionTimerId = null;
      if (isAlive() && !paused) {
        speakSentenceAt(0);
      }
    }, 25);
  }

  return handle;
}

/**
 * Call SYNCHRONOUSLY inside onClick when tapping a diagram preview card.
 * Uses pre-warmed sentences when available for ZERO parsing delay on Android Chrome!
 */
export function unlockSpeechOnUserGesture(
  firstStepRawText: string,
  options?: {
    totalSteps?: number;
    topicTitle?: string;
    prewarmedSentences?: string[];
    voiceGender?: 'female' | 'male';
    studioVoiceId?: StudioVoiceId;
    skipAutoGreeting?: boolean;
    callbacks?: VoiceNarratorCallbacks;
  }
): SpeechSessionHandle | null {
  if (!isSpeechSynthesisSupported() || !firstStepRawText.trim()) {
    pendingGestureSession = null;
    return null;
  }
  const session = createAndStartSpeechSession({
    text: firstStepRawText,
    stepIndex: 0,
    totalSteps: options?.totalSteps ?? 1,
    topicTitle: options?.topicTitle ?? '',
    prewarmedSentences: options?.prewarmedSentences,
    voiceGender: options?.voiceGender,
    studioVoiceId: options?.studioVoiceId,
    skipAutoGreeting: options?.skipAutoGreeting,
    synchronousGestureStart: true,
    callbacks: options?.callbacks,
  });
  pendingGestureSession = session;
  return session;
}

export function claimGestureSpeechSession(
  expectedFirstStepText: string,
  callbacks: VoiceNarratorCallbacks
): SpeechSessionHandle | null {
  if (!pendingGestureSession) return null;
  if (pendingGestureSession.stepText !== expectedFirstStepText) {
    pendingGestureSession.cancel();
    pendingGestureSession = null;
    return null;
  }
  const claimed = pendingGestureSession;
  pendingGestureSession = null;
  claimed.attachCallbacks(callbacks);
  return claimed;
}

export function speakTeacherStep(options: {
  text: string;
  stepIndex: number;
  totalSteps: number;
  topicTitle?: string;
  prewarmedSentences?: string[];
  synchronous?: boolean;
  voiceGender?: 'female' | 'male';
  studioVoiceId?: StudioVoiceId;
  skipAutoGreeting?: boolean;
} & VoiceNarratorCallbacks): SpeechSessionHandle {
  return createAndStartSpeechSession({
    text: options.text,
    stepIndex: options.stepIndex,
    totalSteps: options.totalSteps,
    topicTitle: options.topicTitle,
    prewarmedSentences: options.prewarmedSentences,
    voiceGender: options.voiceGender,
    studioVoiceId: options.studioVoiceId,
    skipAutoGreeting: options.skipAutoGreeting,
    synchronousGestureStart: Boolean(options.synchronous),
    callbacks: {
      onSpeechStart: options.onSpeechStart,
      onSpeakingChange: options.onSpeakingChange,
      onSpeechProgress: options.onSpeechProgress,
      onSpeechPulse: options.onSpeechPulse,
      onStepSpeechComplete: options.onStepSpeechComplete,
      onUnavailable: options.onUnavailable,
    },
  });
}
