import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, X } from 'lucide-react';
import type { DiagramBlueprint, DiagramStudioAudio, Shape3DType } from '../types';
import type { PrewarmedStepData } from '../lib/notePrewarmCache';
import { ambientAudioEngine } from '../lib/ambientAudioEngine';
import { sanitizeDiagramSvg } from '../lib/noteParser';
import {
  buildDocumentaryIntroText,
  buildDocumentaryStepSpokenText,
  getCachedOrFetchDiagramAudioUrl,
  stripStepPrefix,
} from '../lib/studioVoiceEngine';
import { getVoiceGender, resolveVoiceForSubject } from '../lib/subjectVoices';
import {
  cancelAllTeacherSpeech,
  claimGestureSpeechSession,
  isSpeechSynthesisSupported,
  speakTeacherStep,
  type SpeechSessionHandle,
  type VoiceNarratorCallbacks,
} from '../lib/voiceNarrator';
import { HologramTeacherStage } from './HologramTeacherStage';
import { MathText } from './MathText';
import { SHAPE_3D_META, Shape3DCanvas } from './Shape3DCanvas';
import { UniversalDiagramRenderer } from './UniversalDiagramRenderer';
import { triggerHaptic } from '../lib/haptics';
import { useNativeBackHandler } from '../lib/nativeBackHandler';

export type InteractiveDiagramPayload =
  | {
      kind: '3d';
      shape: Shape3DType;
      title: string;
      steps: string[];
      subjectName?: string;
      audio?: DiagramStudioAudio;
      prewarmedSteps?: PrewarmedStepData[];
      prewarmedIntro?: PrewarmedStepData;
    }
  | {
      kind: 'svg';
      title: string;
      svg: string;
      steps: string[];
      subjectName?: string;
      audio?: DiagramStudioAudio;
      prewarmedSvg?: string;
      prewarmedSteps?: PrewarmedStepData[];
      prewarmedIntro?: PrewarmedStepData;
    }
  | {
      kind: 'blueprint';
      title: string;
      blueprint: DiagramBlueprint;
      steps: string[];
      subjectName?: string;
      audio?: DiagramStudioAudio;
      prewarmedSteps?: PrewarmedStepData[];
      prewarmedIntro?: PrewarmedStepData;
    };

interface InteractiveDiagramModalProps {
  diagram: InteractiveDiagramPayload | null;
  onClose: () => void;
}

const FALLBACK_STEP_DURATION_MS = 5_800;
const MIN_CONTENT_STEP_MS = 2_800;
const MIN_INTRO_STEP_MS = 2_200;
const STEP_SETTLE_GAP_MS = 220; // Calm settle gap between steps — eliminates rapid Step 2-5 skipping
const TTS_START_FAILSAFE_MS = 320;

const CAPTION_ENTRANCE_CLASSES = [
  'doc-caption-slide-left',
  'doc-caption-rise-bottom',
  'doc-caption-pop-in',
] as const;

/**
 * Splits a caption into atomic tokens so `$...$` / `$$...$$` LaTeX and `**...**` bold highlights
 * are NEVER broken mid-syntax during word-by-word documentary kinetic captions.
 */
function tokenizeCaptionForTyping(text: string): string[] {
  if (!text) return [];
  const atomicSplitRegex = /(\$\$[\s\S]+?\$\$|\$(?:\\.|[^$\\])+\$|\*\*[^*]+?\*\*)/g;
  const parts = text.split(atomicSplitRegex);
  const tokens: string[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 1) {
      tokens.push(part);
    } else {
      const words = part.match(/\S+\s*/g);
      if (words) {
        tokens.push(...words);
      } else {
        tokens.push(part);
      }
    }
  }
  return tokens;
}

/**
 * Automatically fixes missing spaces around parentheses in bilingual Hindi/English captions
 * (e.g., `(Ionic Bond)में` -> `(Ionic Bond) में`) while leaving `$...$` LaTeX blocks untouched.
 */
function fixCaptionSpacing(raw: string): string {
  if (!raw) return '';
  const mathSplit = raw.split(/(\$\$[\s\S]*?\$\$|\$[^$]+?\$)/g);
  return mathSplit
    .map((part, idx) => {
      if (idx % 2 === 1) return part; // Preserve LaTeX math untouched
      return part
        .replace(/\)([\u0900-\u097FA-Za-z0-9])/g, ') $1')
        .replace(/([\u0900-\u097F])\(/g, '$1 (')
        .replace(/\s{2,}/g, ' ');
    })
    .join('');
}

/**
 * Guarantees every content step is clean, prefix-free (ZERO "चरण 1:" / "Step 1:"),
 * properly spaced, and non-empty so blank captions are impossible.
 */
function ensureCleanContentSteps(diagram: InteractiveDiagramPayload | null): string[] {
  if (!diagram) return [];
  const rawSteps = Array.isArray(diagram.steps) ? diagram.steps : [];
  const blueprintNodes = diagram.kind === 'blueprint' ? diagram.blueprint.nodes || [] : [];
  const baseCount = Math.max(
    1,
    rawSteps.length,
    diagram.kind === 'blueprint' ? diagram.blueprint.steps.length : 0
  );

  const out: string[] = [];
  for (let i = 0; i < baseCount; i++) {
    const rawCandidate = (
      rawSteps[i] ||
      (diagram.kind === 'blueprint' ? diagram.blueprint.steps[i] : '') ||
      ''
    ).trim();
    const candidate = fixCaptionSpacing(stripStepPrefix(rawCandidate));

    if (candidate.length >= 12) {
      out.push(candidate);
      continue;
    }

    const nodeForStep = blueprintNodes.find((n) => n.stepIndex === i) || blueprintNodes[i];
    if (nodeForStep) {
      const sub = nodeForStep.sublabel ? ` — ${nodeForStep.sublabel}` : '';
      out.push(fixCaptionSpacing(`**${nodeForStep.label}**${sub}। आइए इसे ध्यान से समझते हैं।`));
    } else if (candidate.length > 0) {
      out.push(fixCaptionSpacing(`${candidate} — इस मुख्य बिंदु को आरेख के साथ ध्यान से समझें।`));
    } else if (diagram.kind === '3d') {
      out.push(fixCaptionSpacing(`${diagram.title} को उंगली से घुमाकर सभी छह दिशाओं से ध्यान से देखें।`));
    } else {
      out.push(fixCaptionSpacing(`${diagram.title} के इस मुख्य हिस्से और इसके संबंध को ध्यान से समझें।`));
    }
  }

  return out;
}

/**
 * Renders documentary kinetic caption with glowing amber/cyan highlights on `**key terms**`
 * and crisp KaTeX formulas via `<MathText>`.
 */
const DocumentaryKineticCaption: React.FC<{ text: string }> = ({ text }) => {
  if (!text) return null;
  const safeText = fixCaptionSpacing(text);
  const segments = safeText.split(/(\*\*[^*]+?\*\*)/g);
  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.startsWith('**') && seg.endsWith('**') && seg.length > 4) {
          const inner = seg.slice(2, -2);
          return (
            <span
              key={idx}
              className="text-amber-300 font-bold"
              style={{ textShadow: '0 0 18px rgba(251, 191, 36, 0.35)' }}
            >
              <MathText text={inner} />
            </span>
          );
        }
        return <MathText key={idx} text={seg} />;
      })}
    </>
  );
};

export const InteractiveDiagramModal: React.FC<InteractiveDiagramModalProps> = ({
  diagram,
  onClose,
}) => {
  // Display Step 0 = Pure Documentary Intro Showcase (Glowing Topic Title ONLY, zero diagram drawn yet)
  // Display Steps 1..N = Content Steps 1..N with synchronized live drawing
  const [displayStep, setDisplayStep] = useState(0);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [hasAudioStarted, setHasAudioStarted] = useState(false);
  const [liveProgress, setLiveProgress] = useState(0);
  const [stepCompleted, setStepCompleted] = useState(false);
  const [playbackFinished, setPlaybackFinished] = useState(false);
  const [captionForcedFull, setCaptionForcedFull] = useState(false);
  const [playbackRunId, setPlaybackRunId] = useState(0);

  // Refs for bulletproof playback token lock & 60fps AnalyserNode lip-sync
  const playbackTokenRef = useRef(0);
  const mouthLevelRef = useRef(0);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const captionScrollRef = useRef<HTMLDivElement | null>(null);
  const speechSessionRef = useRef<SpeechSessionHandle | null>(null);
  const studioAudioElRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const advanceTimerRef = useRef<number | null>(null);
  const isPlayingRef = useRef(true);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);

  const contentSteps = useMemo(() => ensureCleanContentSteps(diagram), [diagram]);
  const totalContentSteps = Math.max(1, contentSteps.length);
  const totalDisplaySteps = totalContentSteps + 1; // Step 0 Intro + Steps 1..N

  const introCaptionText = useMemo(
    () => (diagram ? buildDocumentaryIntroText(diagram.title) : ''),
    [diagram]
  );

  // Resolve active voice & Dual 3D Hologram gender (Female Cyan/Violet vs Male Electric-Blue/Gold)
  const resolvedVoiceId = useMemo(() => {
    if (diagram?.audio?.voiceId) return diagram.audio.voiceId;
    return resolveVoiceForSubject(diagram?.subjectName || '');
  }, [diagram]);

  const voiceGender: 'female' | 'male' = useMemo(() => {
    if (diagram?.audio?.gender) return diagram.audio.gender;
    return getVoiceGender(resolvedVoiceId);
  }, [diagram, resolvedVoiceId]);

  const preparedSvg = useMemo(() => {
    if (!diagram || diagram.kind !== 'svg') return '';
    if (diagram.prewarmedSvg) return diagram.prewarmedSvg;
    return sanitizeDiagramSvg(diagram.svg, totalContentSteps);
  }, [diagram, totalContentSteps]);

  const currentCaptionText =
    displayStep === 0
      ? introCaptionText
      : contentSteps[Math.min(displayStep - 1, contentSteps.length - 1)] || '';

  const captionTokens = useMemo(
    () => tokenizeCaptionForTyping(currentCaptionText),
    [currentCaptionText]
  );

  const clearAdvanceTimer = useCallback(() => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
  }, []);

  const stopAllActiveAudio = useCallback(() => {
    clearAdvanceTimer();
    mouthLevelRef.current = 0;

    if (studioAudioElRef.current) {
      const el = studioAudioElRef.current;
      el.onended = null;
      el.onerror = null;
      el.ontimeupdate = null;
      el.onplay = null;
      try {
        el.pause();
        el.currentTime = 0;
      } catch {
        // ignore
      }
      studioAudioElRef.current = null;
    }

    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
      analyserRef.current = null;
    }

    if (speechSessionRef.current) {
      speechSessionRef.current.cancel();
      speechSessionRef.current = null;
    }
    cancelAllTeacherSpeech();
    setIsSpeaking(false);
    ambientAudioEngine.setTeacherSpeaking(false);
  }, [clearAdvanceTimer]);

  const handleClose = useCallback(() => {
    playbackTokenRef.current += 1;
    stopAllActiveAudio();
    ambientAudioEngine.stop();
    onClose();
  }, [onClose, stopAllActiveAudio]);

  useNativeBackHandler(Boolean(diagram), handleClose, 'interactive_diagram_modal');

  /**
   * Advances to the next step ONLY if `myToken` still matches `playbackTokenRef.current`.
   * Includes a 220ms calm settle gap so Step 2-5 auto-skipping is impossible.
   */
  const scheduleTokenLockedAdvance = useCallback(
    (myToken: number, fromDisplayStep: number) => {
      if (myToken !== playbackTokenRef.current || !isPlayingRef.current) return;
      setStepCompleted(true);
      setLiveProgress(1);
      setIsSpeaking(false);
      mouthLevelRef.current = 0;
      ambientAudioEngine.setTeacherSpeaking(false);

      clearAdvanceTimer();
      advanceTimerRef.current = window.setTimeout(() => {
        advanceTimerRef.current = null;
        if (myToken !== playbackTokenRef.current || !isPlayingRef.current) return;

        if (fromDisplayStep < totalDisplaySteps - 1) {
          ambientAudioEngine.playStepTransitionSfx();
          setDisplayStep(fromDisplayStep + 1);
        } else {
          // Stop cleanly on final step -> header button turns into "Replay"
          setPlaybackFinished(true);
          setIsPlaying(false);
          isPlayingRef.current = false;
          ambientAudioEngine.pause();
        }
      }, STEP_SETTLE_GAP_MS);
    },
    [clearAdvanceTimer, totalDisplaySteps]
  );

  const jumpToDisplayStep = useCallback(
    (targetStep: number) => {
      const clamped = Math.max(0, Math.min(totalDisplaySteps - 1, targetStep));
      playbackTokenRef.current += 1;
      stopAllActiveAudio();
      ambientAudioEngine.start();
      ambientAudioEngine.resume();
      ambientAudioEngine.playStepTransitionSfx();

      setPlaybackFinished(false);
      setStepCompleted(false);
      setHasAudioStarted(false);
      setLiveProgress(0);
      setCaptionForcedFull(false);
      setIsPlaying(true);
      isPlayingRef.current = true;
      setDisplayStep(clamped);
      setPlaybackRunId((r) => r + 1);
    },
    [stopAllActiveAudio, totalDisplaySteps]
  );

  const togglePlayPause = useCallback(() => {
    triggerHaptic(10);
    if (!isPlayingRef.current && playbackFinished) {
      // Full Replay from Step 0 Intro Showcase
      jumpToDisplayStep(0);
      return;
    }

    const next = !isPlayingRef.current;
    isPlayingRef.current = next;
    setIsPlaying(next);

    if (next) {
      ambientAudioEngine.start();
      ambientAudioEngine.resume();
      if (stepCompleted && !playbackFinished) {
        scheduleTokenLockedAdvance(playbackTokenRef.current, displayStep);
      } else if (studioAudioElRef.current) {
        if (audioCtxRef.current?.state === 'suspended') {
          void audioCtxRef.current.resume().catch(() => {});
        }
        void studioAudioElRef.current.play().catch(() => {});
        setIsSpeaking(true);
        ambientAudioEngine.setTeacherSpeaking(true);
      } else if (speechSessionRef.current) {
        speechSessionRef.current.resume();
      }
    } else {
      clearAdvanceTimer();
      mouthLevelRef.current = 0;
      ambientAudioEngine.pause();
      if (studioAudioElRef.current) {
        try {
          studioAudioElRef.current.pause();
        } catch {
          // ignore
        }
      }
      speechSessionRef.current?.pause();
      setIsSpeaking(false);
    }
  }, [
    clearAdvanceTimer,
    displayStep,
    jumpToDisplayStep,
    playbackFinished,
    scheduleTokenLockedAdvance,
    stepCompleted,
  ]);

  // Reset player cleanly when a new diagram opens
  useEffect(() => {
    if (!diagram) {
      playbackTokenRef.current += 1;
      stopAllActiveAudio();
      ambientAudioEngine.stop();
      return;
    }
    playbackTokenRef.current += 1;
    stopAllActiveAudio();
    isPlayingRef.current = true;
    setIsPlaying(true);
    setDisplayStep(0);
    setIsSpeaking(false);
    setHasAudioStarted(false);
    setLiveProgress(0);
    setStepCompleted(false);
    setPlaybackFinished(false);
    setCaptionForcedFull(false);
    ambientAudioEngine.start();
  }, [diagram, stopAllActiveAudio]);

  // Clean unmount + background tab pause
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden && isPlayingRef.current) {
        isPlayingRef.current = false;
        setIsPlaying(false);
        playbackTokenRef.current += 1;
        stopAllActiveAudio();
        ambientAudioEngine.pause();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      playbackTokenRef.current += 1;
      stopAllActiveAudio();
      ambientAudioEngine.stop();
    };
  }, [stopAllActiveAudio]);

  // Lock page scroll + Keyboard navigation (Esc, Space, Left/Right Arrows)
  useEffect(() => {
    if (!diagram) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleClose();
      } else if (e.key === ' ') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === 'ArrowRight') {
        if (displayStep < totalDisplaySteps - 1) jumpToDisplayStep(displayStep + 1);
      } else if (e.key === 'ArrowLeft') {
        if (displayStep > 0) jumpToDisplayStep(displayStep - 1);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [diagram, displayStep, handleClose, jumpToDisplayStep, togglePlayPause, totalDisplaySteps]);

  // =========================================================================
  // TOKEN-LOCKED HYBRID STUDIO AUDIO + ANALYSERNODE LIP-SYNC + FALLBACK ENGINE
  // =========================================================================
  useEffect(() => {
    if (!diagram) return;

    const myToken = ++playbackTokenRef.current;
    stopAllActiveAudio();

    setHasAudioStarted(false);
    setLiveProgress(0);
    setStepCompleted(false);
    setCaptionForcedFull(false);
    setIsSpeaking(false);

    const minGuardMs = displayStep === 0 ? MIN_INTRO_STEP_MS : MIN_CONTENT_STEP_MS;
    const stepStartedAt = performance.now();
    let rafId = 0;
    let failsafeTimerId = 0;

    // 320ms start fail-safe guarantees captions & animations NEVER stay blank
    failsafeTimerId = window.setTimeout(() => {
      if (myToken !== playbackTokenRef.current) return;
      setHasAudioStarted(true);
    }, TTS_START_FAILSAFE_MS);

    const startClockFallback = (durationMs: number, animateSyntheticVoice: boolean) => {
      if (myToken !== playbackTokenRef.current) return;
      const targetDur = Math.max(minGuardMs, durationMs);
      let elapsed = 0;
      let lastTs = performance.now();
      setHasAudioStarted(true);
      if (animateSyntheticVoice) {
        setIsSpeaking(true);
        ambientAudioEngine.setTeacherSpeaking(true);
      }

      const tickClock = (now: number) => {
        if (myToken !== playbackTokenRef.current) return;
        const dt = Math.min(100, Math.max(0, now - lastTs));
        lastTs = now;

        if (isPlayingRef.current) {
          elapsed += dt;
          const ratio = Math.min(1, elapsed / targetDur);
          setLiveProgress(ratio);
          if (animateSyntheticVoice) {
            const t = now * 0.001;
            mouthLevelRef.current =
              0.24 +
              Math.abs(Math.sin(t * 9.5)) * 0.42 +
              Math.abs(Math.sin(t * 17.3)) * 0.22;
          } else {
            mouthLevelRef.current = 0;
          }

          if (ratio >= 1 && now - stepStartedAt >= minGuardMs) {
            scheduleTokenLockedAdvance(myToken, displayStep);
            return;
          }
        } else {
          mouthLevelRef.current = 0;
        }

        rafId = window.requestAnimationFrame(tickClock);
      };

      rafId = window.requestAnimationFrame(tickClock);
    };

    const startOfflineWebSpeechFallback = () => {
      if (myToken !== playbackTokenRef.current) return;

      const spokenText =
        displayStep === 0
          ? introCaptionText
          : buildDocumentaryStepSpokenText(
              currentCaptionText,
              displayStep === totalDisplaySteps - 1
            );

      const prewarmedSentences =
        displayStep === 0
          ? diagram.prewarmedIntro?.spokenSentences
          : diagram.prewarmedSteps?.[displayStep - 1]?.spokenSentences;

      if (!isSpeechSynthesisSupported() || !spokenText.trim()) {
        startClockFallback(
          Math.max(minGuardMs, Math.min(8500, currentCaptionText.length * 60 + 1600)),
          true
        );
        return;
      }

      let speechFinished = false;
      let speechRatio = 0;
      let estDurationMs = Math.max(
        minGuardMs,
        displayStep === 0
          ? diagram.prewarmedIntro?.estimatedDurationMs || 3200
          : diagram.prewarmedSteps?.[displayStep - 1]?.estimatedDurationMs || FALLBACK_STEP_DURATION_MS
      );

      let localElapsed = 0;
      let lastTs = performance.now();
      let speakingNow = false;

      const runWebSpeechRaf = (now: number) => {
        if (myToken !== playbackTokenRef.current) return;
        const dt = Math.min(100, Math.max(0, now - lastTs));
        lastTs = now;

        if (isPlayingRef.current) {
          localElapsed += dt;
          const wallElapsed = now - stepStartedAt;
          const clockRatio = Math.min(1, localElapsed / Math.max(minGuardMs, estDurationMs));

          if (speechFinished) {
            const nextRatio = Math.min(1, Math.max(speechRatio, clockRatio * 1.15));
            setLiveProgress(nextRatio);
            mouthLevelRef.current = 0;
            if (nextRatio >= 0.98 && Math.max(localElapsed, wallElapsed) >= minGuardMs) {
              scheduleTokenLockedAdvance(myToken, displayStep);
              return;
            }
          } else {
            const combined = Math.min(0.96, Math.max(speechRatio, clockRatio * 0.94));
            setLiveProgress(combined);
            if (speakingNow) {
              const t = now * 0.001;
              mouthLevelRef.current =
                0.28 +
                Math.abs(Math.sin(t * 10.4)) * 0.45 +
                Math.abs(Math.sin(t * 18.7)) * 0.22;
            } else {
              mouthLevelRef.current = 0.05;
            }
          }
        } else {
          mouthLevelRef.current = 0;
        }

        rafId = window.requestAnimationFrame(runWebSpeechRaf);
      };

      const callbacks: VoiceNarratorCallbacks = {
        onSpeechStart: () => {
          if (myToken !== playbackTokenRef.current) return;
          window.clearTimeout(failsafeTimerId);
          setHasAudioStarted(true);
          speakingNow = true;
          setIsSpeaking(true);
          ambientAudioEngine.setTeacherSpeaking(true);
        },
        onSpeakingChange: (speaking) => {
          if (myToken !== playbackTokenRef.current) return;
          speakingNow = speaking;
          setIsSpeaking(speaking);
          ambientAudioEngine.setTeacherSpeaking(speaking);
        },
        onSpeechProgress: (p) => {
          if (myToken !== playbackTokenRef.current) return;
          speechRatio = Math.max(speechRatio, Math.min(1, p));
        },
        onStepSpeechComplete: () => {
          if (myToken !== playbackTokenRef.current) return;
          window.clearTimeout(failsafeTimerId);
          setHasAudioStarted(true);
          speakingNow = false;
          speechFinished = true;
          speechRatio = 1;
          setIsSpeaking(false);
          mouthLevelRef.current = 0;
          ambientAudioEngine.setTeacherSpeaking(false);
        },
        onUnavailable: () => {
          if (myToken !== playbackTokenRef.current) return;
          window.clearTimeout(failsafeTimerId);
          window.cancelAnimationFrame(rafId);
          speechSessionRef.current = null;
          startClockFallback(estDurationMs, true);
        },
      };

      // Claim synchronous gesture session on Step 0 if launched inside user click
      let session: SpeechSessionHandle | null = null;
      if (displayStep === 0) {
        session = claimGestureSpeechSession(introCaptionText, callbacks);
      }

      if (!session) {
        session = speakTeacherStep({
          text: spokenText,
          stepIndex: displayStep,
          totalSteps: totalDisplaySteps,
          topicTitle: diagram.title,
          prewarmedSentences,
          voiceGender,
          studioVoiceId: resolvedVoiceId,
          skipAutoGreeting: true,
          ...callbacks,
        });
      }

      speechSessionRef.current = session;
      estDurationMs = Math.max(minGuardMs, session.estimatedDurationMs);
      if (session.hasStarted()) {
        window.clearTimeout(failsafeTimerId);
        setHasAudioStarted(true);
      }
      if (!isPlayingRef.current) {
        session.pause();
      }
      rafId = window.requestAnimationFrame(runWebSpeechRaf);
    };

    const launchStepAudio = async () => {
      const remoteUrl = diagram.audio?.stepAudioUrls?.[displayStep] || '';
      if (!remoteUrl) {
        startOfflineWebSpeechFallback();
        return;
      }

      const localOrCachedUrl = await getCachedOrFetchDiagramAudioUrl(remoteUrl, diagram.title);
      if (myToken !== playbackTokenRef.current) return;

      if (!localOrCachedUrl) {
        startOfflineWebSpeechFallback();
        return;
      }

      const audio = new Audio(localOrCachedUrl);
      audio.crossOrigin = 'anonymous';
      audio.preload = 'auto';
      studioAudioElRef.current = audio;

      // Connect Web Audio API AnalyserNode (fftSize = 64) for real-time 60fps Hologram Lip-Sync!
      let analyser: AnalyserNode | null = null;
      let freqBins: Uint8Array<ArrayBuffer> | null = null;
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const source = ctx.createMediaElementSource(audio);
          const node = ctx.createAnalyser();
          node.fftSize = 64;
          node.smoothingTimeConstant = 0.55;
          source.connect(node);
          node.connect(ctx.destination);
          audioCtxRef.current = ctx;
          analyserRef.current = node;
          analyser = node;
          freqBins = new Uint8Array(new ArrayBuffer(node.frequencyBinCount));
        }
      } catch {
        // Non-fatal: still play audio cleanly with smooth amplitude fallback
      }

      const tickStudioAudio = () => {
        if (myToken !== playbackTokenRef.current) return;
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
        if (dur > 0) {
          setLiveProgress(Math.max(0, Math.min(1, audio.currentTime / dur)));
        }

        if (!audio.paused && !audio.ended) {
          if (analyser && freqBins) {
            analyser.getByteFrequencyData(freqBins);
            let sum = 0;
            // Focus on voice fundamental + formants bins (1..14)
            const endBin = Math.min(freqBins.length, 16);
            for (let i = 1; i < endBin; i++) sum += freqBins[i];
            const avg = sum / Math.max(1, endBin - 1);
            mouthLevelRef.current = Math.min(1, avg / 115);
          } else {
            const t = performance.now() * 0.001;
            mouthLevelRef.current = 0.32 + Math.abs(Math.sin(t * 12)) * 0.52;
          }
        } else {
          mouthLevelRef.current = 0;
        }

        rafId = window.requestAnimationFrame(tickStudioAudio);
      };

      audio.onplay = () => {
        if (myToken !== playbackTokenRef.current) return;
        window.clearTimeout(failsafeTimerId);
        setHasAudioStarted(true);
        setIsSpeaking(true);
        ambientAudioEngine.setTeacherSpeaking(true);
      };

      audio.onended = () => {
        if (myToken !== playbackTokenRef.current) return;
        window.cancelAnimationFrame(rafId);
        setLiveProgress(1);
        mouthLevelRef.current = 0;
        setIsSpeaking(false);
        ambientAudioEngine.setTeacherSpeaking(false);

        const elapsed = performance.now() - stepStartedAt;
        const remainingGuard = Math.max(0, minGuardMs - elapsed);
        if (remainingGuard > 40) {
          advanceTimerRef.current = window.setTimeout(() => {
            if (myToken !== playbackTokenRef.current) return;
            scheduleTokenLockedAdvance(myToken, displayStep);
          }, remainingGuard);
        } else {
          scheduleTokenLockedAdvance(myToken, displayStep);
        }
      };

      audio.onerror = () => {
        if (myToken !== playbackTokenRef.current) return;
        window.cancelAnimationFrame(rafId);
        // Cleanly fall back to offline gender-matched Web Speech — NEVER auto-skip on error!
        startOfflineWebSpeechFallback();
      };

      if (isPlayingRef.current) {
        try {
          if (audioCtxRef.current?.state === 'suspended') {
            await audioCtxRef.current.resume().catch(() => {});
          }
          await audio.play();
          if (myToken !== playbackTokenRef.current) return;
          rafId = window.requestAnimationFrame(tickStudioAudio);
        } catch {
          if (myToken !== playbackTokenRef.current) return;
          startOfflineWebSpeechFallback();
        }
      } else {
        setHasAudioStarted(true);
      }
    };

    void launchStepAudio();

    return () => {
      window.clearTimeout(failsafeTimerId);
      window.cancelAnimationFrame(rafId);
      clearAdvanceTimer();
      stopAllActiveAudio();
    };
  }, [
    clearAdvanceTimer,
    currentCaptionText,
    diagram,
    displayStep,
    introCaptionText,
    playbackRunId,
    resolvedVoiceId,
    scheduleTokenLockedAdvance,
    stopAllActiveAudio,
    totalDisplaySteps,
    voiceGender,
  ]);

  // Progressive Blackboard Step-by-Step Reveal for Legacy Custom SVGs (only active on displayStep >= 1)
  useEffect(() => {
    if (!diagram || diagram.kind !== 'svg' || displayStep === 0 || !stageRef.current) return;
    const nodes = stageRef.current.querySelectorAll<SVGElement>('[data-step]');
    if (nodes.length === 0) return;

    nodes.forEach((el) => {
      const parsed = Number.parseInt(el.getAttribute('data-step') || '1', 10);
      const stepVal = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
      el.classList.remove('step-hidden', 'step-completed', 'step-active-draw');

      if (stepVal > displayStep) {
        el.classList.add('step-hidden');
      } else if (stepVal < displayStep) {
        el.classList.add('step-completed');
      } else {
        void el.getBoundingClientRect();
        el.classList.add('step-active-draw');
      }
    });
  }, [diagram, preparedSvg, displayStep]);

  // Auto-scroll caption smoothly if multi-line
  const progressPct = Math.max(0, Math.min(100, liveProgress * 100));
  const revealedCount =
    captionForcedFull || stepCompleted
      ? captionTokens.length
      : !hasAudioStarted
        ? 0
        : Math.min(
            captionTokens.length,
            Math.max(1, Math.ceil(Math.min(1, liveProgress * 1.06) * captionTokens.length))
          );

  const visibleCaption = revealedCount > 0 ? captionTokens.slice(0, revealedCount).join('') : '';
  const isCaptionTyping =
    isPlaying &&
    hasAudioStarted &&
    !captionForcedFull &&
    !stepCompleted &&
    revealedCount < captionTokens.length;

  useEffect(() => {
    const el = captionScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }, [revealedCount, displayStep]);

  // Invisible Stories-style Tap Navigation (Left 35% = Previous, Right 65% = Next)
  // ZERO visible side arrows! Preserves 3D canvas drag-to-rotate cleanly.
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const down = pointerDownPosRef.current;
    pointerDownPosRef.current = null;
    if (!down) return;
    const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    // Ignore drags (e.g., rotating 3D canvas)
    if (dist > 10) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / Math.max(1, rect.width);

    if (relX < 0.35) {
      // Left 35% -> Previous Step
      if (displayStep > 0) {
        jumpToDisplayStep(displayStep - 1);
      } else {
        jumpToDisplayStep(0);
      }
    } else {
      // Right 65% -> Next Step
      if (displayStep < totalDisplaySteps - 1) {
        jumpToDisplayStep(displayStep + 1);
      }
    }
  };

  if (!diagram) return null;

  const meta3D = diagram.kind === '3d' ? SHAPE_3D_META[diagram.shape] : null;
  const cleanAriaTitle = diagram.title.replace(/\$+/g, '').trim() || 'Interactive Diagram';
  const entranceClass = CAPTION_ENTRANCE_CLASSES[displayStep % CAPTION_ENTRANCE_CLASSES.length];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={cleanAriaTitle}
      className="fixed inset-0 z-[70] h-[100dvh] w-full bg-[#000000] text-white flex flex-col select-none overflow-hidden animate-fade-in"
    >
      {/* 1. STRICT 3-Item Top Header: [X Close] | [Topic Title via MathText] | [Pause / Play / Replay] (ZERO sound icons) */}
      <header className="pt-safe shrink-0 bg-[#000000]/95 backdrop-blur-md">
        <div className="h-14 px-3 md:px-6 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={handleClose}
          aria-label="Close interactive diagram"
          className="w-9 h-9 rounded-full flex items-center justify-center text-white hover:bg-white/10 active:scale-95 transition-all shrink-0"
        >
          <X className="w-5 h-5" strokeWidth={1.75} />
        </button>

        <h2 className="text-[15px] md:text-[16px] font-bold tracking-tight text-white truncate px-2 font-hindi">
          <MathText text={diagram.title} />
        </h2>

        <button
          type="button"
          onClick={togglePlayPause}
          aria-label={
            isPlaying
              ? 'Pause animation'
              : playbackFinished
                ? 'Replay animation'
                : 'Play animation'
          }
          className="h-9 px-3.5 rounded-full bg-white/10 hover:bg-white/20 text-white text-xs font-semibold inline-flex items-center gap-1.5 active:scale-95 transition-all shrink-0 whitespace-nowrap"
        >
          {isPlaying ? (
            <>
              <Pause className="w-3.5 h-3.5" strokeWidth={2} />
              <span>Pause</span>
            </>
          ) : (
            <>
              <Play className="w-3.5 h-3.5 fill-current" strokeWidth={2} />
              <span>{playbackFinished ? 'Replay' : 'Play'}</span>
            </>
          )}
        </button>
        </div>
      </header>

      {/* 2. Top Stories Progress Bar (Step 0 Intro + Steps 1..N; tap any segment to jump cleanly) */}
      <div
        className="shrink-0 px-3 md:px-6 pt-1 pb-2 flex items-center gap-1.5 max-w-3xl mx-auto w-full"
        role="tablist"
        aria-label="Documentary segments"
      >
        {Array.from({ length: totalDisplaySteps }).map((_, segIdx) => {
          const fillWidth =
            segIdx < displayStep ? 100 : segIdx === displayStep ? progressPct : 0;

          return (
            <button
              key={segIdx}
              type="button"
              role="tab"
              aria-selected={segIdx === displayStep}
              aria-label={segIdx === 0 ? 'Intro' : `Segment ${segIdx}`}
              onClick={() => jumpToDisplayStep(segIdx)}
              className="py-1 flex-1 flex items-center cursor-pointer focus:outline-none"
            >
              <span className="h-[3px] w-full rounded-full bg-white/20 overflow-hidden block">
                <span
                  className={`block h-full rounded-full transition-[width] duration-75 ease-linear ${
                    segIdx < displayStep || (segIdx === displayStep && stepCompleted)
                      ? 'bg-white'
                      : voiceGender === 'male'
                        ? 'bg-amber-400'
                        : 'bg-cyan-400'
                  }`}
                  style={{ width: `${fillWidth}%` }}
                />
              </span>
            </button>
          );
        })}
      </div>

      {/* 3. Center Pitch-Black Documentary Stage (Invisible Left 35% Prev / Right 65% Next Tap Zones — ZERO visible arrows) */}
      <div
        onPointerDown={handleStagePointerDown}
        onPointerUp={handleStagePointerUp}
        className="flex-1 min-h-0 w-full flex flex-col items-center justify-center px-3 py-1 relative overflow-hidden doc-living-grid cursor-pointer"
      >
        {displayStep === 0 ? (
          /* STEP 0 (PURE INTRO SHOWCASE): Glowing Topic Title ONLY over living grid — ZERO diagram drawn yet! */
          <div className="w-full max-w-2xl px-6 text-center flex flex-col items-center justify-center doc-intro-title">
            <div
              className={`w-16 h-[2.5px] rounded-full mb-6 ${
                voiceGender === 'male'
                  ? 'bg-gradient-to-r from-sky-400 via-amber-400 to-sky-400'
                  : 'bg-gradient-to-r from-cyan-400 via-violet-400 to-cyan-400'
              }`}
            />
            <h1
              className="text-[26px] sm:text-[34px] md:text-[38px] font-extrabold leading-snug text-white font-hindi tracking-tight"
              style={{
                textShadow:
                  voiceGender === 'male'
                    ? '0 0 32px rgba(56, 189, 248, 0.45)'
                    : '0 0 32px rgba(34, 211, 238, 0.45)',
              }}
            >
              <MathText text={diagram.title} />
            </h1>
            <div
              className={`w-24 h-[2px] rounded-full mt-6 opacity-75 ${
                voiceGender === 'male'
                  ? 'bg-gradient-to-r from-transparent via-amber-400 to-transparent'
                  : 'bg-gradient-to-r from-transparent via-violet-400 to-transparent'
              }`}
            />
          </div>
        ) : diagram.kind === '3d' ? (
          <div className="w-full max-w-xl flex-1 min-h-[200px] flex flex-col items-center justify-center">
            <div className="w-full flex-1 min-h-[190px] max-h-[50dvh] flex items-center justify-center">
              <Shape3DCanvas shape={diagram.shape} isPlaying={isPlaying} />
            </div>
            {meta3D && (
              <p className="mt-1 text-[11.5px] font-medium text-zinc-400 text-center font-hindi tabular-nums">
                Drag to rotate 360° · {meta3D.summary}
              </p>
            )}
          </div>
        ) : diagram.kind === 'blueprint' ? (
          <div className="w-full h-full max-w-[580px] max-h-[54dvh] flex items-center justify-center">
            <UniversalDiagramRenderer
              blueprint={diagram.blueprint}
              activeStepIndex={displayStep - 1}
              stepProgress={liveProgress}
              isPaused={!isPlaying}
            />
          </div>
        ) : (
          <div
            ref={stageRef}
            data-active-step={String(displayStep)}
            className={`interactive-svg-stage progressive-blackboard w-full h-full flex items-center justify-center [&>svg]:w-full [&>svg]:h-full [&>svg]:max-w-[560px] [&>svg]:max-h-[52dvh] [&>svg]:object-contain ${
              !isPlaying ? 'diagram-paused' : ''
            }`}
            dangerouslySetInnerHTML={{ __html: preparedSvg }}
          />
        )}
      </div>

      {/* 4. Bottom-Anchored Documentary Kinetic Captions (ZERO "Step X of Y"!) + Dual 60fps 3D Hologram AI Teacher */}
      <div className="shrink-0 w-full px-4 pt-2 pb-[max(1.25rem,env(safe-area-inset-bottom))] bg-gradient-to-t from-black via-black/95 to-transparent">
        <div className="w-full max-w-3xl mx-auto flex items-end gap-3">
          {/* Left Bigger Kinetic Motion Caption Column */}
          <div
            onClick={(e) => {
              e.stopPropagation();
              if (!captionForcedFull) setCaptionForcedFull(true);
            }}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter') setCaptionForcedFull(true);
            }}
            aria-label="Tap to reveal full explanation"
            className="flex-1 min-w-0 flex flex-col justify-end pb-1 cursor-pointer focus:outline-none"
          >
            <div
              key={displayStep}
              ref={captionScrollRef}
              className={`max-h-[30dvh] min-h-[2.6em] overflow-y-auto no-scrollbar ${entranceClass}`}
            >
              <p className="text-[20px] sm:text-[22px] leading-[1.54] font-semibold text-white tracking-[0.01em] font-hindi">
                {visibleCaption && <DocumentaryKineticCaption text={visibleCaption} />}
                {isCaptionTyping && (
                  <span
                    aria-hidden="true"
                    className={`inline-block w-[2.5px] h-[0.95em] ml-1 align-middle animate-pulse ${
                      voiceGender === 'male' ? 'bg-amber-400' : 'bg-cyan-400'
                    }`}
                  />
                )}
              </p>
            </div>
          </div>

          {/* Right Dual 60fps 3D Hologram AI Teacher (Auto-Matches Subject Voice Gender + Real-Time Lip-Sync) */}
          <HologramTeacherStage
            gender={voiceGender}
            isSpeaking={isSpeaking || isCaptionTyping}
            isPaused={!isPlaying}
            mouthLevelRef={mouthLevelRef}
          />
        </div>
      </div>
    </div>
  );
};
