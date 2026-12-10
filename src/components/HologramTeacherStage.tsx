import React, { useEffect, useRef } from 'react';

interface HologramTeacherStageProps {
  gender: 'female' | 'male';
  isSpeaking: boolean;
  isPaused?: boolean;
  /**
   * 0.0 -> 1.0 real-time audio amplitude ref updated at 60fps by Web Audio AnalyserNode
   * (or smooth synthetic speech envelope in Web Speech offline fallback).
   * Mutated directly via RAF with ZERO React re-renders!
   */
  mouthLevelRef: React.MutableRefObject<number>;
}

const EQ_BAR_COUNT = 24;
const EQ_ANGLES = Array.from({ length: EQ_BAR_COUNT }, (_, i) => (i * 360) / EQ_BAR_COUNT);

/**
 * J.A.R.V.I.S. / Gemini-Live 3D Holographic AI Energy Orb (60fps GPU-only, 0 KB assets, 100% offline)
 * - Auto-matches active Subject Studio Voice gender:
 *     • Female (`Aoede`, `Kore`, `Leda`): Radiant Cyan (#22D3EE) & Violet (#A855F7) energy core.
 *     • Male (`Charon`, `Puck`, `Fenrir`): Radiant Electric-Blue (#38BDF8) & Gold (#FBBF24) energy core.
 * - Real-time 60fps audio reactivity driven directly from `mouthLevelRef` via RAF (zero React re-renders):
 *     • 3 multi-layered tilted 3D rotating orbital energy rings + orbiting plasma satellites
 *     • Translucent glowing plasma core with specular glass highlight & inner harmonic ripple
 *     • 24-bar circular sound-wave equalizer halo dancing with every spoken syllable
 *     • Calm floating breath animation when paused or idle
 * - Zero heavy SVG `<feGaussianBlur>` filters so budget Android devices maintain locked 60fps.
 */
export const HologramTeacherStage: React.FC<HologramTeacherStageProps> = ({
  gender,
  isSpeaking,
  isPaused = false,
  mouthLevelRef,
}) => {
  const isFemale = gender !== 'male';
  const uid = isFemale ? 'jarvisF' : 'jarvisM';

  // Color tokens tuned for maximum OLED clarity on pitch-black stage
  const cPrimary = isFemale ? '#22D3EE' : '#38BDF8';
  const cSecondary = isFemale ? '#A855F7' : '#FBBF24';
  const cCoreLight = isFemale ? '#ECFEFF' : '#FFFBEB';
  const cCoreMid = isFemale ? '#67E8F9' : '#7DD3FC';
  const cHalo = isFemale ? '#C084FC' : '#FCD34D';

  // Direct DOM refs for 60fps zero-rerender GPU animation
  const orbFloatRef = useRef<SVGGElement | null>(null);
  const coreScaleRef = useRef<SVGGElement | null>(null);
  const corePulseRingRef = useRef<SVGCircleElement | null>(null);
  const auraGlowRef = useRef<SVGCircleElement | null>(null);
  const ring1Ref = useRef<SVGGElement | null>(null);
  const ring2Ref = useRef<SVGGElement | null>(null);
  const ring3Ref = useRef<SVGGElement | null>(null);
  const sat1Ref = useRef<SVGCircleElement | null>(null);
  const sat2Ref = useRef<SVGCircleElement | null>(null);
  const eqBarsRef = useRef<(SVGLineElement | null)[]>([]);
  const baseGlowRef = useRef<SVGEllipseElement | null>(null);

  const speakingRef = useRef(isSpeaking);
  const pausedRef = useRef(isPaused);
  speakingRef.current = isSpeaking;
  pausedRef.current = isPaused;

  useEffect(() => {
    let rafId = 0;
    let smoothed = 0;
    let angle1 = 0;
    let angle2 = 60;
    let angle3 = 140;
    let lastTime = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.004, (now - lastTime) / 1000));
      lastTime = now;
      const t = now * 0.001;

      const speaking = speakingRef.current && !pausedRef.current;
      const rawAmp = speaking ? Math.max(0.1, Math.min(1, mouthLevelRef.current || 0)) : 0;
      const alpha = rawAmp > smoothed ? 0.38 : 0.16;
      smoothed += (rawAmp - smoothed) * alpha;

      // Calm floating levitation
      const floatAmp = pausedRef.current ? 1.4 : speaking ? 2.4 : 1.9;
      const floatSpeed = pausedRef.current ? 1.3 : 2.1;
      const floatY = Math.sin(t * floatSpeed) * floatAmp;
      if (orbFloatRef.current) {
        orbFloatRef.current.setAttribute('transform', `translate(0 ${floatY.toFixed(2)})`);
      }

      // Spin 3D orbital rings smoothly (faster when speaking, serene when paused)
      const speedMul = pausedRef.current ? 0.25 : 1 + smoothed * 1.45;
      angle1 = (angle1 + dt * 52 * speedMul) % 360;
      angle2 = (angle2 - dt * 38 * speedMul + 360) % 360;
      angle3 = (angle3 + dt * 29 * speedMul) % 360;

      // Dynamic core breathing + vocal expansion
      const idleBreath = Math.sin(t * 2.4) * 0.035;
      const coreScale = 1 + idleBreath + smoothed * 0.17;
      if (coreScaleRef.current) {
        coreScaleRef.current.setAttribute(
          'transform',
          `translate(64 60) scale(${coreScale.toFixed(3)}) translate(-64 -60)`
        );
      }

      if (corePulseRingRef.current) {
        const pulseR = 23 + smoothed * 11 + Math.sin(t * 5.2) * (speaking ? 2 : 0.7);
        corePulseRingRef.current.setAttribute('r', pulseR.toFixed(2));
        corePulseRingRef.current.setAttribute(
          'stroke-opacity',
          (0.28 + smoothed * 0.62).toFixed(3)
        );
      }

      if (auraGlowRef.current) {
        const auraR = 38 + smoothed * 10 + Math.sin(t * 2.2) * 1.6;
        auraGlowRef.current.setAttribute('r', auraR.toFixed(2));
        auraGlowRef.current.setAttribute('opacity', (0.48 + smoothed * 0.42).toFixed(3));
      }

      // Tilted 3D orbital planes rotating smoothly around center (64, 60)
      if (ring1Ref.current) {
        const tilt1 = 26 + smoothed * 8;
        ring1Ref.current.setAttribute(
          'transform',
          `translate(64 60) rotate(${(tilt1 + Math.sin(t * 1.2) * 5).toFixed(2)}) scale(1 ${(0.38 + smoothed * 0.06).toFixed(3)}) rotate(${angle1.toFixed(2)})`
        );
      }
      if (ring2Ref.current) {
        const tilt2 = -34 - smoothed * 7;
        ring2Ref.current.setAttribute(
          'transform',
          `translate(64 60) rotate(${(tilt2 + Math.cos(t * 1.1) * 5).toFixed(2)}) scale(1 ${(0.44 + smoothed * 0.05).toFixed(3)}) rotate(${angle2.toFixed(2)})`
        );
      }
      if (ring3Ref.current) {
        const tilt3 = 78 + Math.sin(t * 0.9) * 6;
        ring3Ref.current.setAttribute(
          'transform',
          `translate(64 60) rotate(${tilt3.toFixed(2)}) scale(1 0.34) rotate(${angle3.toFixed(2)})`
        );
      }

      // Orbiting satellites on ring 1 & ring 2
      if (sat1Ref.current) {
        const rad1 = (angle1 * Math.PI) / 180;
        const sx = 64 + Math.cos(rad1) * 43;
        const sy = 60 + Math.sin(rad1) * 18;
        sat1Ref.current.setAttribute('cx', sx.toFixed(2));
        sat1Ref.current.setAttribute('cy', sy.toFixed(2));
      }
      if (sat2Ref.current) {
        const rad2 = (angle2 * Math.PI) / 180;
        const sx = 64 + Math.cos(rad2) * 39;
        const sy = 60 - Math.sin(rad2) * 20;
        sat2Ref.current.setAttribute('cx', sx.toFixed(2));
        sat2Ref.current.setAttribute('cy', sy.toFixed(2));
      }

      // 24-Bar Circular Sound-Wave Equalizer Halo
      const innerR = 30.5;
      for (let i = 0; i < EQ_BAR_COUNT; i++) {
        const bar = eqBarsRef.current[i];
        if (!bar) continue;
        const deg = EQ_ANGLES[i];
        const rad = (deg * Math.PI) / 180;
        // Multi-harmonic organic vocal wave around the perimeter
        const wave =
          0.5 +
          0.28 * Math.sin(t * 8.5 + i * 0.72) +
          0.22 * Math.cos(t * 13.2 - i * 1.15);
        const barLen = speaking
          ? 3.2 + smoothed * (6.5 + wave * 13.5)
          : 2.2 + Math.sin(t * 2.2 + i * 0.45) * 1.1;
        const outerR = innerR + barLen;

        const x1 = 64 + Math.cos(rad) * innerR;
        const y1 = 60 + Math.sin(rad) * innerR;
        const x2 = 64 + Math.cos(rad) * outerR;
        const y2 = 60 + Math.sin(rad) * outerR;

        bar.setAttribute('x1', x1.toFixed(2));
        bar.setAttribute('y1', y1.toFixed(2));
        bar.setAttribute('x2', x2.toFixed(2));
        bar.setAttribute('y2', y2.toFixed(2));
        bar.setAttribute(
          'stroke-opacity',
          (speaking ? 0.42 + smoothed * 0.55 * (0.65 + wave * 0.35) : 0.24).toFixed(3)
        );
      }

      // Projector base shadow-glow reacts softly with float height
      if (baseGlowRef.current) {
        const baseRx = 31 + smoothed * 5 - floatY * 0.6;
        baseGlowRef.current.setAttribute('rx', baseRx.toFixed(2));
        baseGlowRef.current.setAttribute('opacity', (0.55 + smoothed * 0.35).toFixed(3));
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [mouthLevelRef]);

  return (
    <div
      className="relative shrink-0 w-[96px] h-[116px] sm:w-[114px] sm:h-[132px] select-none pointer-events-none flex items-end justify-center"
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 128 144"
        className="w-full h-full overflow-visible"
        role="presentation"
      >
        <defs>
          {/* Ambient radial aura behind orb */}
          <radialGradient id={`${uid}-aura`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={cPrimary} stopOpacity="0.62" />
            <stop offset="48%" stopColor={cSecondary} stopOpacity="0.28" />
            <stop offset="100%" stopColor={cSecondary} stopOpacity="0" />
          </radialGradient>

          {/* Translucent 3D plasma sphere gradient */}
          <radialGradient id={`${uid}-core`} cx="36%" cy="32%" r="68%">
            <stop offset="0%" stopColor={cCoreLight} stopOpacity="0.98" />
            <stop offset="28%" stopColor={cCoreMid} stopOpacity="0.92" />
            <stop offset="68%" stopColor={cPrimary} stopOpacity="0.72" />
            <stop offset="100%" stopColor={cSecondary} stopOpacity="0.88" />
          </radialGradient>

          {/* Inner plasma swirl highlight */}
          <linearGradient id={`${uid}-ring-grad`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={cPrimary} stopOpacity="0.95" />
            <stop offset="50%" stopColor={cCoreLight} stopOpacity="0.9" />
            <stop offset="100%" stopColor={cSecondary} stopOpacity="0.95" />
          </linearGradient>

          {/* Projector base cone */}
          <linearGradient id={`${uid}-beam`} x1="50%" y1="100%" x2="50%" y2="0%">
            <stop offset="0%" stopColor={cPrimary} stopOpacity="0.42" />
            <stop offset="65%" stopColor={cSecondary} stopOpacity="0.12" />
            <stop offset="100%" stopColor={cPrimary} stopOpacity="0" />
          </linearGradient>

          {/* Base disc glow */}
          <radialGradient id={`${uid}-base`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={cCoreLight} stopOpacity="0.88" />
            <stop offset="45%" stopColor={cPrimary} stopOpacity="0.52" />
            <stop offset="100%" stopColor={cSecondary} stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Holographic projector beam from base */}
        <polygon
          points="36,126 92,126 104,68 24,68"
          fill={`url(#${uid}-beam)`}
          opacity="0.65"
        />

        {/* Grounded levitation projector ring */}
        <ellipse
          ref={baseGlowRef}
          cx="64"
          cy="126"
          rx="32"
          ry="8.5"
          fill={`url(#${uid}-base)`}
          opacity="0.6"
        />
        <ellipse
          cx="64"
          cy="126"
          rx="26"
          ry="5.5"
          fill="none"
          stroke={cPrimary}
          strokeWidth="1.25"
          strokeOpacity="0.6"
          strokeDasharray="6 4"
        />
        <ellipse
          cx="64"
          cy="126"
          rx="14"
          ry="3"
          fill="none"
          stroke={cSecondary}
          strokeWidth="1"
          strokeOpacity="0.7"
        />

        {/* Floating J.A.R.V.I.S. 3D Holographic Energy Orb Assembly */}
        <g ref={orbFloatRef}>
          {/* Ambient holographic glow */}
          <circle
            ref={auraGlowRef}
            cx="64"
            cy="60"
            r="40"
            fill={`url(#${uid}-aura)`}
            opacity="0.55"
          />

          {/* 24-Bar Circular Sound-Wave Equalizer Halo */}
          <g>
            {EQ_ANGLES.map((deg, i) => {
              const rad = (deg * Math.PI) / 180;
              const x1 = 64 + Math.cos(rad) * 30.5;
              const y1 = 60 + Math.sin(rad) * 30.5;
              const x2 = 64 + Math.cos(rad) * 33;
              const y2 = 60 + Math.sin(rad) * 33;
              return (
                <line
                  key={deg}
                  ref={(el) => {
                    eqBarsRef.current[i] = el;
                  }}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke={i % 2 === 0 ? cPrimary : cHalo}
                  strokeWidth="2.1"
                  strokeLinecap="round"
                  strokeOpacity="0.3"
                />
              );
            })}
          </g>

          {/* Outer Tilted 3D Orbital Ring 3 (Steep Meridian) */}
          <g ref={ring3Ref} transform="translate(64 60) rotate(78) scale(1 0.34)">
            <circle
              cx="0"
              cy="0"
              r="45"
              fill="none"
              stroke={cSecondary}
              strokeWidth="1.3"
              strokeOpacity="0.55"
              strokeDasharray="10 6 3 6"
            />
          </g>

          {/* Tilted 3D Orbital Ring 2 (Counter-rotating Telemetry Ring) */}
          <g ref={ring2Ref} transform="translate(64 60) rotate(-34) scale(1 0.44)">
            <circle
              cx="0"
              cy="0"
              r="42"
              fill="none"
              stroke={`url(#${uid}-ring-grad)`}
              strokeWidth="1.9"
              strokeOpacity="0.82"
              strokeDasharray="24 8 6 8"
            />
            <circle
              cx="0"
              cy="0"
              r="36"
              fill="none"
              stroke={cHalo}
              strokeWidth="0.9"
              strokeOpacity="0.55"
              strokeDasharray="4 6"
            />
          </g>

          {/* Reactive Vocal Shockwave Ring */}
          <circle
            ref={corePulseRingRef}
            cx="64"
            cy="60"
            r="24"
            fill="none"
            stroke={cPrimary}
            strokeWidth="1.6"
            strokeOpacity="0.35"
          />

          {/* Glowing 3D Translucent Plasma Core */}
          <g ref={coreScaleRef}>
            {/* Core outer glass rim */}
            <circle
              cx="64"
              cy="60"
              r="21.5"
              fill={`url(#${uid}-core)`}
              stroke={cCoreLight}
              strokeWidth="1.15"
              strokeOpacity="0.72"
            />

            {/* Internal geometric neural core lines */}
            <circle
              cx="64"
              cy="60"
              r="14.5"
              fill="none"
              stroke={cCoreLight}
              strokeWidth="0.95"
              strokeOpacity="0.5"
              strokeDasharray="5 4"
            />
            <circle
              cx="64"
              cy="60"
              r="8.5"
              fill={cCoreLight}
              fillOpacity="0.38"
            />
            <circle
              cx="64"
              cy="60"
              r="4.2"
              fill={cCoreLight}
              fillOpacity="0.95"
            />

            {/* Crisp specular glass highlight (3D spherical depth) */}
            <path
              d="M 52 50 A 15 15 0 0 1 68 43"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeOpacity="0.75"
            />
          </g>

          {/* Tilted 3D Orbital Ring 1 (Foreground Primary Energy Ring) */}
          <g ref={ring1Ref} transform="translate(64 60) rotate(26) scale(1 0.38)">
            <circle
              cx="0"
              cy="0"
              r="46"
              fill="none"
              stroke={`url(#${uid}-ring-grad)`}
              strokeWidth="2.2"
              strokeOpacity="0.92"
              strokeDasharray="34 10 8 10"
            />
            <circle
              cx="46"
              cy="0"
              r="2.6"
              fill={cCoreLight}
            />
            <circle
              cx="-46"
              cy="0"
              r="2.2"
              fill={cHalo}
            />
          </g>

          {/* Luminous Orbiting Energy Satellites */}
          <circle ref={sat1Ref} cx="107" cy="60" r="2.6" fill={cCoreLight} opacity="0.92" />
          <circle ref={sat2Ref} cx="25" cy="60" r="2.2" fill={cHalo} opacity="0.88" />
        </g>
      </svg>
    </div>
  );
};
