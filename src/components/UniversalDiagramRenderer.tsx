import React, { useEffect, useId, useMemo, useState } from 'react';
import type { DiagramBlueprint, DiagramBlueprintNode } from '../types';
import {
  getCachedIconifyDataUriSync,
  prefetchIconifyIcon,
  resolveIconifyIconForNode,
} from '../lib/iconifyCache';

interface UniversalDiagramRendererProps {
  blueprint: DiagramBlueprint;
  /** 0-based active content step index in Interactive Player */
  activeStepIndex?: number;
  /** 0..1 live progress within active step (synced with studio audio / clock) */
  stepProgress?: number;
  /** When true (inline preview on Notes Page), shows every element cleanly at full clarity */
  staticPreview?: boolean;
  /** Freezes CSS draw animations when paused */
  isPaused?: boolean;
  className?: string;
}

const PALETTE = [
  '#38BDF8', // sky-400
  '#34D399', // emerald-400
  '#FBBF24', // amber-400
  '#A78BFA', // violet-400
  '#FB7185', // rose-400
  '#2DD4BF', // teal-400
  '#F97316', // orange-500
];

const FONT_STACK = "system-ui, -apple-system, 'Noto Sans Devanagari', sans-serif";

function pickColor(explicit: string | undefined, idx: number): string {
  if (explicit && /^#[0-9a-fA-F]{3,8}$/.test(explicit)) return explicit;
  return PALETTE[idx % PALETTE.length];
}

/**
 * Clean Hindi/English word wrapper that prevents text clipping or overlap inside SVG nodes.
 */
function wrapLabel(text: string, maxCharsPerLine: number, maxLines = 2): string[] {
  const clean = (text || '').replace(/\$+/g, '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxCharsPerLine) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
      if (lines.length === maxLines - 1) {
        break;
      }
    }
  }

  if (current) {
    if (lines.length >= maxLines) {
      lines[maxLines - 1] = `${lines[maxLines - 1]} ${current}`;
    } else {
      lines.push(current);
    }
  }

  const consumedWords = lines.join(' ').split(' ').length;
  if (consumedWords < words.length && lines.length > 0) {
    const rest = words.slice(consumedWords).join(' ');
    const last = `${lines[lines.length - 1]} ${rest}`;
    lines[lines.length - 1] =
      last.length > maxCharsPerLine + 5 ? `${last.slice(0, maxCharsPerLine + 3)}…` : last;
  } else if (lines.length > 0) {
    const last = lines[lines.length - 1];
    if (last.length > maxCharsPerLine + 6) {
      lines[lines.length - 1] = `${last.slice(0, maxCharsPerLine + 4)}…`;
    }
  }

  return lines.slice(0, maxLines);
}

/**
 * Cinematic Spotlight step state:
 * - Future elements: hidden (`opacity: 0`)
 * - Active step elements: crisp 100% luminance with pop/draw animation
 * - Past completed elements: gentle documentary dim (`opacity: 0.46`) so student eyes lock onto current step!
 * - In `staticPreview`: full 100% clarity everywhere.
 */
function getStepState(
  elStepIndex: number,
  activeStepIndex: number,
  staticPreview: boolean
): { visible: boolean; isActive: boolean; isPast: boolean; className: string; opacity: number } {
  if (staticPreview) {
    return { visible: true, isActive: false, isPast: false, className: 'udr-step-done', opacity: 1 };
  }
  const safeElStep = Math.max(0, Math.floor(elStepIndex || 0));
  if (safeElStep > activeStepIndex) {
    return { visible: false, isActive: false, isPast: false, className: 'udr-step-hidden', opacity: 0 };
  }
  if (safeElStep === activeStepIndex) {
    return { visible: true, isActive: true, isPast: false, className: 'udr-step-active', opacity: 1 };
  }
  return { visible: true, isActive: false, isPast: true, className: 'udr-step-done', opacity: 0.46 };
}

function renderMultilineText(
  lines: string[],
  x: number,
  startY: number,
  lineHeight: number,
  opts: {
    fontSize: number;
    fontWeight?: number;
    fill?: string;
    anchor?: 'start' | 'middle' | 'end';
  }
) {
  const { fontSize, fontWeight = 600, fill = '#F8FAFC', anchor = 'middle' } = opts;
  return lines.map((line, i) => (
    <text
      key={i}
      x={x}
      y={startY + i * lineHeight}
      textAnchor={anchor}
      dominantBaseline="middle"
      fill={fill}
      fontSize={fontSize}
      fontWeight={fontWeight}
      fontFamily={FONT_STACK}
    >
      {line}
    </text>
  ));
}

/**
 * Loads cached or remote Free Iconify HD vector SVGs for blueprint nodes.
 */
function useResolvedNodeIcons(nodes: DiagramBlueprintNode[] | undefined): Record<string, string> {
  const iconKeys = useMemo(() => {
    const out: Record<string, string> = {};
    (nodes || []).forEach((n, idx) => {
      const key = resolveIconifyIconForNode(n.iconifyIcon, n.label || '', n.sublabel || '');
      if (key) out[n.id || String(idx)] = key;
    });
    return out;
  }, [nodes]);

  const [uriMap, setUriMap] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = {};
    for (const [nodeId, key] of Object.entries(iconKeys)) {
      const cached = getCachedIconifyDataUriSync(key);
      if (cached) initial[nodeId] = cached;
    }
    return initial;
  });

  useEffect(() => {
    let active = true;
    const entries = Object.entries(iconKeys);
    if (entries.length === 0) return;

    const immediate: Record<string, string> = {};
    const missing: Array<[string, string]> = [];
    for (const [nodeId, key] of entries) {
      const cached = getCachedIconifyDataUriSync(key);
      if (cached) {
        immediate[nodeId] = cached;
      } else {
        missing.push([nodeId, key]);
      }
    }
    if (Object.keys(immediate).length > 0) {
      setUriMap((prev) => ({ ...prev, ...immediate }));
    }

    if (missing.length === 0) return;
    void Promise.all(
      missing.map(async ([nodeId, key]) => {
        const uri = await prefetchIconifyIcon(key);
        if (uri && active) {
          setUriMap((prev) => (prev[nodeId] === uri ? prev : { ...prev, [nodeId]: uri }));
        }
      })
    );

    return () => {
      active = false;
    };
  }, [iconKeys]);

  return uriMap;
}

/**
 * 3Blue1Brown Live Maths Geometry Auto-Upgrade:
 * Upgrades boring plain flowchart boxes for Heron's Formula (`हीरोन का सूत्र`),
 * Triangle Area, or Pythagoras into glowing live laser-drawn geometric constructions!
 */
function maybeUpgradeMathsGeometryBlueprint(bp: DiagramBlueprint): DiagramBlueprint {
  const combinedText = `${bp.title || ''} ${(bp.steps || []).join(' ')}`.toLowerCase();

  // Only upgrade flowchart/hierarchy diagrams that are actually geometric Maths theorems
  if (bp.archetype !== 'flowchart' && bp.archetype !== 'hierarchy_tree') {
    return bp;
  }

  const isHeron =
    combinedText.includes('heron') ||
    combinedText.includes('हीरोन') ||
    combinedText.includes('अर्ध-परिमाप') ||
    combinedText.includes('semi-perimeter');

  if (isHeron) {
    const totalSteps = Math.max(4, bp.steps?.length || 4);
    const lastIdx = totalSteps - 1;
    return {
      ...bp,
      archetype: 'geometry_or_graph',
      axes: { show: false, xMin: -1, xMax: 9, yMin: -1.5, yMax: 6.5 },
      points: [
        { x: 1, y: 1, label: 'A', color: '#38BDF8', stepIndex: 0 },
        { x: 7.4, y: 1, label: 'B', color: '#34D399', stepIndex: 0 },
        { x: 3.6, y: 5.2, label: 'C', color: '#FBBF24', stepIndex: 0 },
      ],
      segments: [
        { x1: 1, y1: 1, x2: 7.4, y2: 1, label: 'भुजा c', color: '#38BDF8', stepIndex: 0 },
        { x1: 7.4, y1: 1, x2: 3.6, y2: 5.2, label: 'भुजा a', color: '#34D399', stepIndex: 1 },
        { x1: 3.6, y1: 5.2, x2: 1, y2: 1, label: 'भुजा b', color: '#FBBF24', stepIndex: 1 },
      ],
      polygonFill: {
        points: [
          { x: 1, y: 1 },
          { x: 7.4, y: 1 },
          { x: 3.6, y: 5.2 },
        ],
        color: '#22D3EE',
        stepIndex: Math.min(2, lastIdx),
      },
      formulaOverlays: [
        {
          text: 's = (a + b + c) / 2',
          x: 4.2,
          y: 0.05,
          color: '#FBBF24',
          stepIndex: Math.min(2, lastIdx),
        },
        {
          text: 'क्षेत्रफल = √[ s(s-a)(s-b)(s-c) ]',
          x: 4.2,
          y: -0.95,
          color: '#34D399',
          stepIndex: lastIdx,
        },
      ],
      labels: [
        { x: 4.0, y: 2.55, text: '△ ABC क्षेत्रफल', color: '#E0F2FE', stepIndex: Math.min(2, lastIdx) },
      ],
    };
  }

  const isPythagoras =
    combinedText.includes('pythagoras') ||
    combinedText.includes('पाइथागोरस') ||
    (combinedText.includes('कर्ण') && combinedText.includes('लंब'));

  if (isPythagoras) {
    const totalSteps = Math.max(4, bp.steps?.length || 4);
    const lastIdx = totalSteps - 1;
    return {
      ...bp,
      archetype: 'geometry_or_graph',
      axes: { show: false, xMin: -1, xMax: 8, yMin: -1.4, yMax: 6 },
      points: [
        { x: 1.5, y: 1, label: 'B (90°)', color: '#38BDF8', stepIndex: 0 },
        { x: 6.5, y: 1, label: 'C', color: '#34D399', stepIndex: 0 },
        { x: 1.5, y: 4.8, label: 'A', color: '#FBBF24', stepIndex: 1 },
      ],
      segments: [
        { x1: 1.5, y1: 1, x2: 6.5, y2: 1, label: 'आधार (b)', color: '#34D399', stepIndex: 0 },
        { x1: 1.5, y1: 1, x2: 1.5, y2: 4.8, label: 'लंब (p)', color: '#38BDF8', stepIndex: 1 },
        { x1: 1.5, y1: 4.8, x2: 6.5, y2: 1, label: 'कर्ण (h)', color: '#FBBF24', stepIndex: Math.min(2, lastIdx) },
      ],
      polygonFill: {
        points: [
          { x: 1.5, y: 1 },
          { x: 6.5, y: 1 },
          { x: 1.5, y: 4.8 },
        ],
        color: '#38BDF8',
        stepIndex: Math.min(2, lastIdx),
      },
      formulaOverlays: [
        {
          text: 'h² = p² + b²  (कर्ण² = लंब² + आधार²)',
          x: 3.8,
          y: -0.5,
          color: '#FBBF24',
          stepIndex: lastIdx,
        },
      ],
    };
  }

  return bp;
}

/**
 * Computes gentle Spotlight Camera CSS transform (`scale(1.08) translate(dx%, dy%)`)
 * pointing toward the active step's normalized focal coordinates (0..1, 0..1).
 */
function buildCameraTransform(
  focusNorm: { x: number; y: number } | null,
  staticPreview: boolean
): React.CSSProperties {
  if (staticPreview || !focusNorm) {
    return {
      transform: 'scale(1) translate3d(0%, 0%, 0)',
      transition: 'transform 680ms cubic-bezier(0.22, 1, 0.36, 1)',
    };
  }
  const scale = 1.085;
  // Clamp pan gently so nothing ever leaves viewport bounds
  const dx = Math.max(-5.5, Math.min(5.5, (0.5 - focusNorm.x) * 14));
  const dy = Math.max(-5.5, Math.min(5.5, (0.5 - focusNorm.y) * 14));
  return {
    transform: `scale(${scale}) translate3d(${dx.toFixed(2)}%, ${dy.toFixed(2)}%, 0)`,
    transition: 'transform 680ms cubic-bezier(0.22, 1, 0.36, 1)',
    willChange: 'transform',
  };
}

/* ============================================================================
 * 1. NUMBER LINE ARCHETYPE (0px Math Precision + Spotlight Camera)
 * ========================================================================== */
const NumberLineScene: React.FC<{
  bp: DiagramBlueprint;
  activeStep: number;
  staticPreview: boolean;
  markerId: string;
}> = ({ bp, activeStep, staticPreview, markerId }) => {
  const W = 520;
  const H = 260;
  const axisY = 148;
  const padX = 46;
  const spanW = W - padX * 2;

  const rawMin = typeof bp.min === 'number' && Number.isFinite(bp.min) ? bp.min : -2;
  const rawMax = typeof bp.max === 'number' && Number.isFinite(bp.max) ? bp.max : 2;
  const minVal = Math.min(rawMin, rawMax - 1);
  const maxVal = Math.max(rawMax, minVal + 1);
  const range = Math.max(1, maxVal - minVal);
  const toX = (val: number) => padX + ((val - minVal) / range) * spanW;

  const denom =
    typeof bp.denominator === 'number' && bp.denominator > 1
      ? Math.min(10, Math.round(bp.denominator))
      : 1;

  const integers: number[] = [];
  for (let n = Math.ceil(minVal); n <= Math.floor(maxVal); n++) {
    integers.push(n);
  }

  const targetVal =
    typeof bp.targetValue === 'number' && Number.isFinite(bp.targetValue)
      ? Math.max(minVal, Math.min(maxVal, bp.targetValue))
      : 0;
  const targetX = toX(targetVal);
  const zeroVal = minVal <= 0 && maxVal >= 0 ? 0 : minVal;
  const jumpDir: 'left' | 'right' =
    bp.jumpDirection || (targetVal < zeroVal ? 'left' : 'right');
  const stepUnit = 1 / denom;
  const autoJumps = Math.max(1, Math.min(8, Math.round(Math.abs(targetVal - zeroVal) / stepUnit)));
  const jumpCount =
    typeof bp.jumpCount === 'number' && bp.jumpCount > 0
      ? Math.min(8, Math.round(bp.jumpCount))
      : autoJumps;

  const subTicks: number[] = [];
  if (denom > 1) {
    const startInt =
      jumpDir === 'left' ? Math.floor(Math.min(zeroVal, targetVal)) : Math.floor(zeroVal);
    const endInt =
      jumpDir === 'left' ? Math.ceil(zeroVal) : Math.ceil(Math.max(zeroVal, targetVal));
    for (let base = startInt; base < endInt; base++) {
      for (let k = 1; k < denom; k++) {
        const v = base + k / denom;
        if (v > minVal && v < maxVal) subTicks.push(v);
      }
    }
  }

  const s0 = getStepState(0, activeStep, staticPreview);
  const s1 = getStepState(1, activeStep, staticPreview);
  const s2 = getStepState(2, activeStep, staticPreview);
  const s3 = getStepState(Math.min(3, Math.max(0, bp.steps.length - 1)), activeStep, staticPreview);

  const focusNorm =
    activeStep >= 2
      ? { x: targetX / W, y: 0.48 }
      : { x: 0.5, y: 0.56 };

  return (
    <div className="w-full h-full flex items-center justify-center" style={buildCameraTransform(focusNorm, staticPreview)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full" preserveAspectRatio="xMidYMid meet">
        <defs>
          <marker
            id={`${markerId}-end`}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 1 1 L 9 5 L 1 9 z" fill="#E2E8F0" />
          </marker>
        </defs>

        {/* Step 0: Solid Bright Horizontal Axis + Integer Ticks */}
        <g className={s0.className} style={{ opacity: s0.visible ? (activeStep >= 3 ? 0.65 : 1) : 0 }}>
          <line
            x1={padX - 20}
            y1={axisY}
            x2={W - padX + 20}
            y2={axisY}
            stroke="#E2E8F0"
            strokeWidth="3.5"
            strokeLinecap="round"
            markerStart={`url(#${markerId}-end)`}
            markerEnd={`url(#${markerId}-end)`}
            pathLength={100}
            className={s0.isActive ? 'udr-draw-stroke' : undefined}
          />
          {integers.map((n) => {
            const x = toX(n);
            const isZero = n === 0;
            return (
              <g key={n}>
                <line
                  x1={x}
                  y1={axisY - (isZero ? 14 : 10)}
                  x2={x}
                  y2={axisY + (isZero ? 14 : 10)}
                  stroke={isZero ? '#38BDF8' : '#E2E8F0'}
                  strokeWidth={isZero ? '3.5' : '2.5'}
                  strokeLinecap="round"
                />
                <text
                  x={x}
                  y={axisY + 34}
                  textAnchor="middle"
                  fill={isZero ? '#38BDF8' : '#F8FAFC'}
                  fontSize={isZero ? 16 : 15}
                  fontWeight={700}
                  fontFamily={FONT_STACK}
                >
                  {n}
                </text>
              </g>
            );
          })}
        </g>

        {/* Step 1: Equal Denominator Sub-Divisions */}
        {subTicks.length > 0 && (
          <g className={s1.className} style={{ opacity: s1.opacity }}>
            {subTicks.map((val, idx) => {
              const x = toX(val);
              return (
                <line
                  key={idx}
                  x1={x}
                  y1={axisY - 7}
                  x2={x}
                  y2={axisY + 7}
                  stroke="#34D399"
                  strokeWidth="2.5"
                  strokeLinecap="round"
                />
              );
            })}
            <text
              x={W / 2}
              y={axisY + 66}
              textAnchor="middle"
              fill="#94A3B8"
              fontSize={13.5}
              fontWeight={600}
              fontFamily={FONT_STACK}
            >
              प्रत्येक इकाई को {denom} बराबर भागों में बाँटा गया है
            </text>
          </g>
        )}

        {/* Step 2: Smooth Animated Jump Arcs */}
        <g className={s2.className} style={{ opacity: s2.opacity }}>
          {Array.from({ length: jumpCount }).map((_, i) => {
            const dirSign = jumpDir === 'left' ? -1 : 1;
            const v1 = zeroVal + dirSign * i * stepUnit;
            const v2 = zeroVal + dirSign * (i + 1) * stepUnit;
            const x1 = toX(v1);
            const x2 = toX(v2);
            const midX = (x1 + x2) / 2;
            const arcTopY = axisY - Math.max(26, Math.min(48, Math.abs(x2 - x1) * 0.65));
            return (
              <g key={i}>
                <path
                  d={`M ${x1} ${axisY - 6} Q ${midX} ${arcTopY} ${x2} ${axisY - 6}`}
                  fill="none"
                  stroke="#FBBF24"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  pathLength={100}
                  className={s2.isActive ? 'udr-draw-stroke' : undefined}
                />
                <text
                  x={midX}
                  y={arcTopY - 4}
                  textAnchor="middle"
                  fill="#FDE68A"
                  fontSize={12.5}
                  fontWeight={700}
                  fontFamily={FONT_STACK}
                >
                  {i + 1}
                </text>
              </g>
            );
          })}
        </g>

        {/* Step 3: Highlighted Target Point & Clean Callout */}
        <g className={s3.className} style={{ opacity: s3.opacity }}>
          <circle cx={targetX} cy={axisY} r={15} fill="#38BDF8" fillOpacity={0.24} />
          <circle cx={targetX} cy={axisY} r={7.5} fill="#38BDF8" stroke="#FFFFFF" strokeWidth="2.2" />
          <line
            x1={targetX}
            y1={axisY - 14}
            x2={targetX}
            y2={58}
            stroke="#38BDF8"
            strokeWidth="2"
            strokeDasharray="4 4"
          />
          <rect
            x={Math.max(16, Math.min(W - 126, targetX - 55))}
            y={24}
            width={110}
            height={34}
            rx={10}
            fill="#0F172A"
            stroke="#38BDF8"
            strokeWidth="2"
          />
          <text
            x={Math.max(71, Math.min(W - 71, targetX))}
            y={42}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="#FFFFFF"
            fontSize={15}
            fontWeight={700}
            fontFamily={FONT_STACK}
          >
            {bp.targetLabel || String(targetVal)}
          </text>
        </g>
      </svg>
    </div>
  );
};

/* ============================================================================
 * 2. GEOMETRY OR GRAPH ARCHETYPE (3Blue1Brown Live Glowing Geometry + Formula Overlays)
 * ========================================================================== */
const GeometryOrGraphScene: React.FC<{
  bp: DiagramBlueprint;
  activeStep: number;
  staticPreview: boolean;
  markerId: string;
}> = ({ bp, activeStep, staticPreview, markerId }) => {
  const W = 520;
  const H = 360;
  const pad = 42;

  const points = bp.points || [];
  const segments = bp.segments || [];
  const circles = bp.circles || [];
  const labels = bp.labels || [];
  const formulaOverlays = bp.formulaOverlays || [];
  const polygonFill = bp.polygonFill;

  const bounds = useMemo(() => {
    const xs: number[] = [];
    const ys: number[] = [];
    points.forEach((p) => {
      xs.push(p.x);
      ys.push(p.y);
    });
    segments.forEach((s) => {
      xs.push(s.x1, s.x2);
      ys.push(s.y1, s.y2);
    });
    circles.forEach((c) => {
      xs.push(c.cx - c.r, c.cx + c.r);
      ys.push(c.cy - c.r, c.cy + c.r);
    });
    labels.forEach((l) => {
      xs.push(l.x);
      ys.push(l.y);
    });
    formulaOverlays.forEach((f) => {
      if (typeof f.x === 'number') xs.push(f.x);
      if (typeof f.y === 'number') ys.push(f.y);
    });
    polygonFill?.points?.forEach((pt) => {
      xs.push(pt.x);
      ys.push(pt.y);
    });

    const xMin = bp.axes?.xMin ?? (xs.length ? Math.min(-1, Math.floor(Math.min(...xs) - 1)) : -5);
    const xMax = bp.axes?.xMax ?? (xs.length ? Math.max(1, Math.ceil(Math.max(...xs) + 1)) : 5);
    const yMin = bp.axes?.yMin ?? (ys.length ? Math.min(-1, Math.floor(Math.min(...ys) - 1)) : -5);
    const yMax = bp.axes?.yMax ?? (ys.length ? Math.max(1, Math.ceil(Math.max(...ys) + 1)) : 5);
    return {
      xMin,
      xMax: Math.max(xMin + 2, xMax),
      yMin,
      yMax: Math.max(yMin + 2, yMax),
    };
  }, [bp.axes, circles, formulaOverlays, labels, points, polygonFill, segments]);

  const toX = (x: number) =>
    pad + ((x - bounds.xMin) / (bounds.xMax - bounds.xMin)) * (W - pad * 2);
  const toY = (y: number) =>
    H - pad - ((y - bounds.yMin) / (bounds.yMax - bounds.yMin)) * (H - pad * 2);
  const scaleR = (r: number) =>
    (r / Math.max(bounds.xMax - bounds.xMin, bounds.yMax - bounds.yMin)) *
    Math.min(W - pad * 2, H - pad * 2);

  const showAxes = bp.axes?.show !== false;
  const originX = Math.max(pad, Math.min(W - pad, toX(0)));
  const originY = Math.max(pad, Math.min(H - pad, toY(0)));
  const axesStep = getStepState(0, activeStep, staticPreview);

  // Compute active focal coordinate for cinematic spotlight zoom
  const focusNorm = useMemo(() => {
    const activeFormula = formulaOverlays.find((f) => f.stepIndex === activeStep);
    if (activeFormula) {
      const fx = typeof activeFormula.x === 'number' ? activeFormula.x : (bounds.xMin + bounds.xMax) / 2;
      const fy = typeof activeFormula.y === 'number' ? activeFormula.y : bounds.yMin + 1;
      return { x: toX(fx) / W, y: toY(fy) / H };
    }
    const activeSeg = segments.find((s) => s.stepIndex === activeStep);
    if (activeSeg) {
      return {
        x: ((toX(activeSeg.x1) + toX(activeSeg.x2)) / 2) / W,
        y: ((toY(activeSeg.y1) + toY(activeSeg.y2)) / 2) / H,
      };
    }
    const activePt = points.find((p) => p.stepIndex === activeStep);
    if (activePt) return { x: toX(activePt.x) / W, y: toY(activePt.y) / H };
    return { x: 0.5, y: 0.5 };
  }, [activeStep, formulaOverlays, points, segments, bounds]);

  return (
    <div className="w-full h-full flex items-center justify-center" style={buildCameraTransform(focusNorm, staticPreview)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full" preserveAspectRatio="xMidYMid meet">
        <defs>
          <marker
            id={`${markerId}-arrow`}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto"
          >
            <path d="M 1 1 L 9 5 L 1 9 z" fill="#E2E8F0" />
          </marker>
          <linearGradient id={`${markerId}-polyGrad`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={polygonFill?.color || '#22D3EE'} stopOpacity="0.34" />
            <stop offset="100%" stopColor="#A855F7" stopOpacity="0.14" />
          </linearGradient>
        </defs>

        {/* Subtle grid + Bright Cartesian Axes */}
        {showAxes && (
          <g className={axesStep.className} style={{ opacity: axesStep.visible ? (activeStep > 0 && !staticPreview ? 0.55 : 1) : 0 }}>
            {Array.from({ length: Math.min(13, Math.floor(bounds.xMax - bounds.xMin) + 1) }).map(
              (_, idx) => {
                const xv = Math.ceil(bounds.xMin) + idx;
                if (xv > bounds.xMax) return null;
                const sx = toX(xv);
                return (
                  <g key={`gx-${xv}`}>
                    <line x1={sx} y1={pad} x2={sx} y2={H - pad} stroke="#1E293B" strokeWidth="1" />
                    {xv !== 0 && (
                      <text
                        x={sx}
                        y={originY + 18}
                        textAnchor="middle"
                        fill="#94A3B8"
                        fontSize={12}
                        fontWeight={600}
                        fontFamily={FONT_STACK}
                      >
                        {xv}
                      </text>
                    )}
                  </g>
                );
              }
            )}
            {Array.from({ length: Math.min(13, Math.floor(bounds.yMax - bounds.yMin) + 1) }).map(
              (_, idx) => {
                const yv = Math.ceil(bounds.yMin) + idx;
                if (yv > bounds.yMax) return null;
                const sy = toY(yv);
                return (
                  <g key={`gy-${yv}`}>
                    <line x1={pad} y1={sy} x2={W - pad} y2={sy} stroke="#1E293B" strokeWidth="1" />
                    {yv !== 0 && (
                      <text
                        x={originX - 14}
                        y={sy + 4}
                        textAnchor="end"
                        fill="#94A3B8"
                        fontSize={12}
                        fontWeight={600}
                        fontFamily={FONT_STACK}
                      >
                        {yv}
                      </text>
                    )}
                  </g>
                );
              }
            )}
            <line
              x1={pad - 12}
              y1={originY}
              x2={W - pad + 14}
              y2={originY}
              stroke="#E2E8F0"
              strokeWidth="3.2"
              strokeLinecap="round"
              markerEnd={`url(#${markerId}-arrow)`}
            />
            <line
              x1={originX}
              y1={H - pad + 12}
              x2={originX}
              y2={pad - 14}
              stroke="#E2E8F0"
              strokeWidth="3.2"
              strokeLinecap="round"
              markerEnd={`url(#${markerId}-arrow)`}
            />
            <text x={W - pad + 18} y={originY + 4} fill="#E2E8F0" fontSize={14} fontWeight={700} fontFamily={FONT_STACK}>
              {bp.axes?.xLabel || 'X'}
            </text>
            <text x={originX + 10} y={pad - 14} fill="#E2E8F0" fontSize={14} fontWeight={700} fontFamily={FONT_STACK}>
              {bp.axes?.yLabel || 'Y'}
            </text>
          </g>
        )}

        {/* 3Blue1Brown Smooth Translucent Glowing Polygon Area Fill */}
        {polygonFill && polygonFill.points.length >= 3 && (() => {
          const st = getStepState(polygonFill.stepIndex, activeStep, staticPreview);
          const ptsAttr = polygonFill.points.map((pt) => `${toX(pt.x)},${toY(pt.y)}`).join(' ');
          return (
            <g className={st.className} style={{ opacity: st.visible ? (st.isActive ? 1 : 0.72) : 0 }}>
              <polygon
                points={ptsAttr}
                fill={`url(#${markerId}-polyGrad)`}
                stroke={polygonFill.color || '#22D3EE'}
                strokeWidth="1.5"
                strokeOpacity="0.65"
              />
            </g>
          );
        })()}

        {/* Circles */}
        {circles.map((c, idx) => {
          const st = getStepState(c.stepIndex, activeStep, staticPreview);
          const color = pickColor(c.color, idx);
          const cx = toX(c.cx);
          const cy = toY(c.cy);
          const r = Math.max(16, scaleR(c.r));
          return (
            <g key={`c-${idx}`} className={st.className} style={{ opacity: st.visible ? (st.isActive ? 1 : 0.75) : 0 }}>
              <circle
                cx={cx}
                cy={cy}
                r={r}
                fill={color}
                fillOpacity={0.14}
                stroke={color}
                strokeWidth="3.2"
                pathLength={100}
                className={st.isActive ? 'udr-draw-stroke' : undefined}
              />
              {c.label && (
                <text
                  x={cx}
                  y={cy - r - 10}
                  textAnchor="middle"
                  fill={color}
                  fontSize={14}
                  fontWeight={700}
                  fontFamily={FONT_STACK}
                >
                  {c.label}
                </text>
              )}
            </g>
          );
        })}

        {/* Laser-Drawn Glowing Segments / Triangle Sides */}
        {segments.map((s, idx) => {
          const st = getStepState(s.stepIndex, activeStep, staticPreview);
          const color = pickColor(s.color, idx);
          const x1 = toX(s.x1);
          const y1 = toY(s.y1);
          const x2 = toX(s.x2);
          const y2 = toY(s.y2);
          const midX = (x1 + x2) / 2;
          const midY = (y1 + y2) / 2;
          const pillW = Math.max(76, Math.min(160, (s.label || '').length * 7.6 + 22));

          return (
            <g key={`seg-${idx}`} className={st.className} style={{ opacity: st.visible ? (st.isActive ? 1 : 0.78) : 0 }}>
              {/* Subtle neon halo underneath */}
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={color}
                strokeOpacity={0.28}
                strokeWidth="9"
                strokeLinecap="round"
              />
              <line
                x1={x1}
                y1={y1}
                x2={x2}
                y2={y2}
                stroke={color}
                strokeWidth="3.6"
                strokeLinecap="round"
                strokeDasharray={s.dashed ? '6 5' : undefined}
                markerEnd={s.arrow ? `url(#${markerId}-arrow)` : undefined}
                pathLength={100}
                className={st.isActive && !s.dashed ? 'udr-draw-stroke' : undefined}
              />
              {s.label && (
                <g>
                  <rect
                    x={Math.max(12, Math.min(W - pillW - 12, midX - pillW / 2))}
                    y={Math.max(12, midY - 26)}
                    width={pillW}
                    height={23}
                    rx={7}
                    fill="#090D16"
                    fillOpacity={0.94}
                    stroke={color}
                    strokeWidth="1.2"
                  />
                  <text
                    x={Math.max(12 + pillW / 2, Math.min(W - 12 - pillW / 2, midX))}
                    y={Math.max(23.5, midY - 14.5)}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fill="#F8FAFC"
                    fontSize={12.5}
                    fontWeight={700}
                    fontFamily={FONT_STACK}
                  >
                    {s.label.slice(0, 22)}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {/* Vertices / Points */}
        {points.map((p, idx) => {
          const st = getStepState(p.stepIndex, activeStep, staticPreview);
          const color = pickColor(p.color, idx + 2);
          const sx = toX(p.x);
          const sy = toY(p.y);
          const labelOnLeft = sx > W - 110;
          return (
            <g key={`pt-${idx}`} className={st.className} style={{ opacity: st.visible ? (st.isActive ? 1 : 0.85) : 0 }}>
              <circle cx={sx} cy={sy} r={12} fill={color} fillOpacity={0.24} />
              <circle cx={sx} cy={sy} r={5.5} fill={color} stroke="#FFFFFF" strokeWidth="2.2" />
              {p.label && (
                <text
                  x={labelOnLeft ? sx - 13 : sx + 13}
                  y={sy - 10}
                  textAnchor={labelOnLeft ? 'end' : 'start'}
                  fill="#FFFFFF"
                  fontSize={14}
                  fontWeight={700}
                  fontFamily={FONT_STACK}
                >
                  {p.label}
                </text>
              )}
            </g>
          );
        })}

        {/* Standalone Labels */}
        {labels.map((l, idx) => {
          const st = getStepState(l.stepIndex, activeStep, staticPreview);
          const color = pickColor(l.color, idx + 1);
          const sx = Math.max(60, Math.min(W - 60, toX(l.x)));
          const sy = Math.max(24, Math.min(H - 20, toY(l.y)));
          return (
            <g key={`lbl-${idx}`} className={st.className} style={{ opacity: st.opacity }}>
              <text
                x={sx}
                y={sy}
                textAnchor="middle"
                fill={color}
                fontSize={14.5}
                fontWeight={700}
                fontFamily={FONT_STACK}
              >
                {l.text}
              </text>
            </g>
          );
        })}

        {/* 3Blue1Brown Glowing Formula Overlays */}
        {formulaOverlays.map((f, idx) => {
          const st = getStepState(f.stepIndex, activeStep, staticPreview);
          const color = pickColor(f.color, idx + 2);
          const fx = typeof f.x === 'number' ? f.x : (bounds.xMin + bounds.xMax) / 2;
          const fy = typeof f.y === 'number' ? f.y : bounds.yMin + 0.8 + idx * 0.85;
          const sx = Math.max(120, Math.min(W - 120, toX(fx)));
          const sy = Math.max(24, Math.min(H - 22, toY(fy)));
          const boxW = Math.max(150, Math.min(W - 32, f.text.length * 8.4 + 28));
          return (
            <g key={`form-${idx}`} className={st.className} style={{ opacity: st.visible ? (st.isActive ? 1 : 0.78) : 0 }}>
              <rect
                x={sx - boxW / 2}
                y={sy - 16}
                width={boxW}
                height={32}
                rx={10}
                fill="#090E1A"
                fillOpacity={0.95}
                stroke={color}
                strokeWidth={st.isActive ? '2.2' : '1.4'}
              />
              <text
                x={sx}
                y={sy + 1}
                textAnchor="middle"
                dominantBaseline="middle"
                fill={color}
                fontSize={14}
                fontWeight={700}
                fontFamily={FONT_STACK}
              >
                {f.text}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

/* ============================================================================
 * VISUAL-FIRST ANIMATED SCIENCE & CHEMISTRY ENGINE
 * Renders true animated 60fps SVG scenes (Atoms/Molecules/Ions, Photosynthesis,
 * Electric Circuit, Cell Biology) paired with spacious non-clipped Iconify cards!
 * ========================================================================== */
type ScienceVisualKind = 'atoms_ions' | 'photosynthesis' | 'electric_circuit' | 'cell_biology';

function detectScienceVisualKind(bp: DiagramBlueprint): ScienceVisualKind | null {
  if (bp.archetype === 'number_line' || bp.archetype === 'geometry_or_graph') return null;
  const corpus = [
    bp.title || '',
    bp.leftTitle || '',
    bp.rightTitle || '',
    ...(bp.nodes || []).map((n) => `${n.label} ${n.sublabel || ''}`),
    ...(bp.steps || []),
  ]
    .join(' ')
    .toLowerCase();

  if (
    /(परमाणु|अणु|आयन|इलेक्ट्रॉन|प्रोटॉन|न्यूट्रॉन|आबंध|संयोजक|नाभिक|atom|molecule|ionic|covalent|ion\b|electron|proton|neutron|bonding|na\+|cl-|nacl)/.test(
      corpus
    )
  ) {
    return 'atoms_ions';
  }
  if (
    /(प्रकाश\s*संश्लेषण|क्लोरोफिल|स्टोमेटा|हरितलवक|photosynthesis|chlorophyll|chloroplast|stomata)/.test(
      corpus
    )
  ) {
    return 'photosynthesis';
  }
  if (
    /(विद्युत\s*परिपथ|ओम\s*का\s*नियम|प्रतिरोध|विद्युत\s*धारा|electric\s*circuit|ohm'?s\s*law|resistor|voltage|ammeter)/.test(
      corpus
    )
  ) {
    return 'electric_circuit';
  }
  if (
    /(कोशिका|माइटोकॉन्ड्रिया|केन्द्रक|केंद्रक|राइबोसोम|कोशिका\s*झिल्ली|mitochondria|cytoplasm|ribosome|cell\s*membrane|plant\s*cell|animal\s*cell)/.test(
      corpus
    )
  ) {
    return 'cell_biology';
  }
  return null;
}

function cleanCardText(text?: string): string {
  return (text || '').replace(/\$+/g, '').replace(/\s+/g, ' ').trim();
}

const ScienceVisualScene: React.FC<{
  kind: ScienceVisualKind;
  bp: DiagramBlueprint;
  activeStep: number;
  staticPreview: boolean;
}> = ({ kind, bp, activeStep, staticPreview }) => {
  const nodes = (bp.nodes || []).slice(0, 8);
  const iconMap = useResolvedNodeIcons(nodes);

  // Determine the focused node(s) for the current step so we never cram 8 tiny boxes
  const focusedNodes = useMemo(() => {
    if (staticPreview) return nodes.slice(0, 3);
    const exact = nodes.filter((n) => Math.max(0, Math.floor(n.stepIndex || 0)) === activeStep);
    if (exact.length > 0) return exact.slice(0, 2);
    const fallback = nodes[Math.min(Math.max(0, activeStep), Math.max(0, nodes.length - 1))];
    return fallback ? [fallback] : [];
  }, [activeStep, nodes, staticPreview]);

  // Normalized stage focus phase (0, 1, 2) synced with activeStep
  const phase = staticPreview ? -1 : activeStep % 3;

  return (
    <div className="w-full h-full flex flex-col items-center justify-between gap-2.5 px-2 py-1 overflow-hidden">
      {/* Upper Visual-First Animated Scientific Illustration Stage */}
      <div className="w-full flex-1 min-h-[155px] flex items-center justify-center relative">
        {kind === 'atoms_ions' && (
          <svg
            viewBox="0 0 540 240"
            className="w-full h-full max-h-[250px]"
            preserveAspectRatio="xMidYMid meet"
          >
            <defs>
              <radialGradient id="sci-nuc" cx="40%" cy="35%" r="65%">
                <stop offset="0%" stopColor="#FEF08A" />
                <stop offset="45%" stopColor="#F97316" />
                <stop offset="100%" stopColor="#EA580C" />
              </radialGradient>
              <radialGradient id="sci-na" cx="35%" cy="35%" r="65%">
                <stop offset="0%" stopColor="#BAE6FD" />
                <stop offset="65%" stopColor="#0284C7" />
                <stop offset="100%" stopColor="#0C4A6E" />
              </radialGradient>
              <radialGradient id="sci-cl" cx="35%" cy="35%" r="65%">
                <stop offset="0%" stopColor="#A7F3D0" />
                <stop offset="65%" stopColor="#059669" />
                <stop offset="100%" stopColor="#064E3B" />
              </radialGradient>
            </defs>

            {/* Zone 1 (Left): Glowing Atom Nucleus + Orbiting Electrons */}
            <g
              style={{
                opacity: phase === -1 || phase === 0 ? 1 : 0.45,
                transition: 'opacity 360ms ease',
              }}
            >
              <rect
                x="14"
                y="14"
                width="216"
                height="212"
                rx="18"
                fill="#0A1222"
                stroke={phase === 0 ? '#38BDF8' : '#1E293B'}
                strokeWidth={phase === 0 ? '2.2' : '1.2'}
              />
              <text
                x="122"
                y="34"
                textAnchor="middle"
                fill="#7DD3FC"
                fontSize="12"
                fontWeight="700"
                fontFamily={FONT_STACK}
              >
                परमाणु (Atom)
              </text>

              {/* Elliptical 3D Electron Orbits */}
              <g transform="translate(122 126)">
                <ellipse
                  cx="0"
                  cy="0"
                  rx="70"
                  ry="26"
                  fill="none"
                  stroke="#38BDF8"
                  strokeOpacity="0.55"
                  strokeWidth="1.6"
                  transform="rotate(-24)"
                />
                <ellipse
                  cx="0"
                  cy="0"
                  rx="70"
                  ry="26"
                  fill="none"
                  stroke="#A78BFA"
                  strokeOpacity="0.55"
                  strokeWidth="1.6"
                  transform="rotate(34)"
                />
                <ellipse
                  cx="0"
                  cy="0"
                  rx="48"
                  ry="48"
                  fill="none"
                  stroke="#22D3EE"
                  strokeOpacity="0.32"
                  strokeWidth="1.3"
                  strokeDasharray="4 4"
                />

                {/* Orbiting Electron 1 */}
                <g>
                  <animateTransform
                    attributeName="transform"
                    type="rotate"
                    from="0"
                    to="360"
                    dur="4.6s"
                    repeatCount="indefinite"
                  />
                  <circle cx="48" cy="0" r="6" fill="#22D3EE" />
                  <text x="48" y="3" textAnchor="middle" fill="#082F49" fontSize="8" fontWeight="800">
                    e⁻
                  </text>
                </g>

                {/* Orbiting Electron 2 */}
                <g transform="rotate(34)">
                  <circle cx="70" cy="0" r="5.5" fill="#C084FC">
                    <animateMotion
                      dur="3.6s"
                      repeatCount="indefinite"
                      path="M 70 0 A 70 26 0 1 1 -70 0 A 70 26 0 1 1 70 0"
                    />
                  </circle>
                </g>

                {/* Orbiting Electron 3 */}
                <g transform="rotate(-24)">
                  <circle cx="-70" cy="0" r="5.5" fill="#38BDF8">
                    <animateMotion
                      dur="4.1s"
                      repeatCount="indefinite"
                      path="M -70 0 A 70 26 0 1 1 70 0 A 70 26 0 1 1 -70 0"
                    />
                  </circle>
                </g>

                {/* Glowing Nucleus (Protons + Neutrons) */}
                <circle cx="0" cy="0" r="24" fill="#F97316" fillOpacity="0.22" />
                <circle cx="0" cy="0" r="16" fill="url(#sci-nuc)" stroke="#FDE047" strokeWidth="1.5" />
                <text
                  x="0"
                  y="3.5"
                  textAnchor="middle"
                  fill="#431407"
                  fontSize="10"
                  fontWeight="800"
                  fontFamily={FONT_STACK}
                >
                  p⁺ n⁰
                </text>
              </g>

              <text
                x="122"
                y="212"
                textAnchor="middle"
                fill="#CBD5E1"
                fontSize="11"
                fontWeight="600"
                fontFamily={FONT_STACK}
              >
                नाभिक (Nucleus) + कक्षा (e⁻)
              </text>
            </g>

            {/* Zone 2 (Right Top): Glowing Ionic Electron Transfer Na+ -> Cl- */}
            <g
              style={{
                opacity: phase === -1 || phase === 1 || phase === 2 ? 1 : 0.45,
                transition: 'opacity 360ms ease',
              }}
            >
              <rect
                x="246"
                y="14"
                width="280"
                height="212"
                rx="18"
                fill="#0A1222"
                stroke={phase === 1 || phase === 2 ? '#FBBF24' : '#1E293B'}
                strokeWidth={phase === 1 || phase === 2 ? '2.2' : '1.2'}
              />
              <text
                x="386"
                y="34"
                textAnchor="middle"
                fill="#FDE68A"
                fontSize="12"
                fontWeight="700"
                fontFamily={FONT_STACK}
              >
                आयन व आबंध (Ion &amp; Bond)
              </text>

              {/* Na+ Cation */}
              <g transform="translate(306 116)">
                <circle cx="0" cy="0" r="34" fill="none" stroke="#38BDF8" strokeOpacity="0.45" strokeDasharray="5 4" />
                <circle cx="0" cy="0" r="24" fill="url(#sci-na)" stroke="#7DD3FC" strokeWidth="2" />
                <text x="0" y="5" textAnchor="middle" fill="#FFFFFF" fontSize="15" fontWeight="800">
                  Na⁺
                </text>
                <text x="0" y="50" textAnchor="middle" fill="#7DD3FC" fontSize="11" fontWeight="700" fontFamily={FONT_STACK}>
                  धनायन (Cation)
                </text>
              </g>

              {/* Glowing Curved Electron Transfer Bridge Na+ --e---> Cl- */}
              <path
                d="M 332 94 Q 386 48 440 94"
                fill="none"
                stroke="#FBBF24"
                strokeWidth="2.8"
                strokeLinecap="round"
                strokeDasharray="6 4"
                className="flow-arrow"
              />
              <polygon points="444,96 434,88 437,98" fill="#FBBF24" />
              {/* Traveling Glowing Electron Dot */}
              <circle r="6" fill="#FDE047" stroke="#78350F" strokeWidth="1.2">
                <animateMotion
                  dur="2.2s"
                  repeatCount="indefinite"
                  path="M 332 94 Q 386 48 440 94"
                />
              </circle>
              <rect x="355" y="56" width="62" height="20" rx="10" fill="#451A03" stroke="#FBBF24" strokeWidth="1.2" />
              <text x="386" y="69.5" textAnchor="middle" fill="#FEF08A" fontSize="10.5" fontWeight="800">
                1 e⁻ दान
              </text>

              {/* Cl- Anion */}
              <g transform="translate(466 116)">
                <circle cx="0" cy="0" r="36" fill="none" stroke="#34D399" strokeOpacity="0.55" strokeWidth="1.5" />
                <circle cx="0" cy="0" r="24" fill="url(#sci-cl)" stroke="#6EE7B7" strokeWidth="2" />
                <text x="0" y="5" textAnchor="middle" fill="#FFFFFF" fontSize="15" fontWeight="800">
                  Cl⁻
                </text>
                <text x="0" y="50" textAnchor="middle" fill="#6EE7B7" fontSize="11" fontWeight="700" fontFamily={FONT_STACK}>
                  ऋणायन (Anion)
                </text>
              </g>

              {/* Bottom Ionic Compound Badge */}
              <rect x="314" y="186" width="144" height="26" rx="13" fill="#0F172A" stroke="#34D399" strokeWidth="1.4" />
              <text x="386" y="203" textAnchor="middle" fill="#ECFDF5" fontSize="12" fontWeight="700" fontFamily={FONT_STACK}>
                Na⁺ + Cl⁻ → NaCl
              </text>
            </g>
          </svg>
        )}

        {kind === 'photosynthesis' && (
          <svg
            viewBox="0 0 540 230"
            className="w-full h-full max-h-[240px]"
            preserveAspectRatio="xMidYMid meet"
          >
            <defs>
              <radialGradient id="sci-sun" cx="45%" cy="45%" r="55%">
                <stop offset="0%" stopColor="#FEF08A" />
                <stop offset="60%" stopColor="#F59E0B" />
                <stop offset="100%" stopColor="#D97706" />
              </radialGradient>
              <linearGradient id="sci-leaf" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#34D399" />
                <stop offset="100%" stopColor="#059669" />
              </linearGradient>
            </defs>

            {/* Glowing Sun */}
            <g transform="translate(76 62)" style={{ opacity: phase === -1 || phase === 0 ? 1 : 0.5 }}>
              <circle cx="0" cy="0" r="36" fill="#FBBF24" fillOpacity="0.16" />
              <circle cx="0" cy="0" r="24" fill="url(#sci-sun)" stroke="#FEF08A" strokeWidth="2" />
              <text x="0" y="4" textAnchor="middle" fill="#451A03" fontSize="11" fontWeight="800" fontFamily={FONT_STACK}>
                सूर्य
              </text>
            </g>

            {/* Light Ray Arrow -> Leaf */}
            <path
              d="M 106 76 L 204 114"
              fill="none"
              stroke="#FBBF24"
              strokeWidth="3"
              strokeDasharray="6 5"
              className="flow-arrow"
            />
            <text x="150" y="84" textAnchor="middle" fill="#FDE68A" fontSize="11.5" fontWeight="700" fontFamily={FONT_STACK}>
              सूर्य का प्रकाश
            </text>

            {/* CO2 + H2O Inputs */}
            <g style={{ opacity: phase === -1 || phase === 0 || phase === 1 ? 1 : 0.5 }}>
              <rect x="26" y="148" width="96" height="30" rx="15" fill="#0F172A" stroke="#38BDF8" strokeWidth="1.8" />
              <text x="74" y="167" textAnchor="middle" fill="#BAE6FD" fontSize="12" fontWeight="700">
                CO₂ + H₂O
              </text>
              <path
                d="M 124 162 L 204 146"
                fill="none"
                stroke="#38BDF8"
                strokeWidth="2.6"
                strokeDasharray="6 4"
                className="flow-arrow"
              />
            </g>

            {/* Central Glowing Chlorophyll Leaf */}
            <g transform="translate(270 128)" style={{ opacity: phase === -1 || phase === 1 ? 1 : 0.65 }}>
              <path
                d="M -64 6 C -48 -54, 42 -58, 72 -6 C 46 56, -42 58, -64 6 Z"
                fill="url(#sci-leaf)"
                stroke="#A7F3D0"
                strokeWidth="2.4"
              />
              <line x1="-58" y1="5" x2="62" y2="-4" stroke="#ECFDF5" strokeWidth="2.2" strokeLinecap="round" />
              <text x="4" y="-12" textAnchor="middle" fill="#022C22" fontSize="12" fontWeight="800" fontFamily={FONT_STACK}>
                क्लोरोफिल
              </text>
              <text x="4" y="24" textAnchor="middle" fill="#ECFDF5" fontSize="11" fontWeight="700">
                Chloroplast
              </text>
            </g>

            {/* Outputs: O2 + Glucose */}
            <g style={{ opacity: phase === -1 || phase === 2 ? 1 : 0.5 }}>
              <path
                d="M 342 116 L 408 82"
                fill="none"
                stroke="#34D399"
                strokeWidth="2.8"
                strokeDasharray="6 4"
                className="flow-arrow"
              />
              <rect x="410" y="58" width="112" height="34" rx="14" fill="#064E3B" stroke="#34D399" strokeWidth="1.8" />
              <text x="466" y="79" textAnchor="middle" fill="#ECFDF5" fontSize="12" fontWeight="800">
                O₂ (ऑक्सीजन)
              </text>

              <path
                d="M 342 138 L 408 164"
                fill="none"
                stroke="#FBBF24"
                strokeWidth="2.8"
                strokeDasharray="6 4"
                className="flow-arrow"
              />
              <rect x="394" y="148" width="132" height="36" rx="14" fill="#451A03" stroke="#FBBF24" strokeWidth="1.8" />
              <text x="460" y="170" textAnchor="middle" fill="#FEF3C7" fontSize="11.5" fontWeight="800">
                C₆H₁₂O₆ (ग्लूकोज़)
              </text>
            </g>
          </svg>
        )}

        {kind === 'electric_circuit' && (
          <svg
            viewBox="0 0 540 230"
            className="w-full h-full max-h-[240px]"
            preserveAspectRatio="xMidYMid meet"
          >
            {/* Closed Glowing Circuit Wire */}
            <rect
              x="76"
              y="44"
              width="388"
              height="144"
              rx="22"
              fill="none"
              stroke="#38BDF8"
              strokeWidth="3.2"
              strokeOpacity="0.82"
            />
            {/* Animated Flowing Current Electrons */}
            <circle r="5.5" fill="#FDE047">
              <animateMotion
                dur="4.4s"
                repeatCount="indefinite"
                path="M 76 66 L 76 166 Q 76 188 98 188 L 442 188 Q 464 188 464 166 L 464 66 Q 464 44 442 44 L 98 44 Q 76 44 76 66"
              />
            </circle>
            <circle r="5.5" fill="#22D3EE">
              <animateMotion
                dur="4.4s"
                begin="-2.2s"
                repeatCount="indefinite"
                path="M 76 66 L 76 166 Q 76 188 98 188 L 442 188 Q 464 188 464 166 L 464 66 Q 464 44 442 44 L 98 44 Q 76 44 76 66"
              />
            </circle>

            {/* Left Battery */}
            <g transform="translate(76 116)">
              <rect x="-34" y="-26" width="68" height="52" rx="12" fill="#0F172A" stroke="#38BDF8" strokeWidth="2" />
              <line x1="-16" y1="-8" x2="16" y2="-8" stroke="#FBBF24" strokeWidth="3.5" strokeLinecap="round" />
              <line x1="-9" y1="8" x2="9" y2="8" stroke="#94A3B8" strokeWidth="3.5" strokeLinecap="round" />
              <text x="20" y="-12" fill="#FBBF24" fontSize="11" fontWeight="800">+</text>
              <text x="20" y="14" fill="#94A3B8" fontSize="12" fontWeight="800">−</text>
            </g>

            {/* Top Resistor Zigzag */}
            <g transform="translate(270 44)">
              <rect x="-56" y="-18" width="112" height="36" rx="10" fill="#0F172A" stroke="#A78BFA" strokeWidth="1.8" />
              <polyline
                points="-40,0 -30,-9 -18,9 -6,-9 6,9 18,-9 30,9 40,0"
                fill="none"
                stroke="#C084FC"
                strokeWidth="2.8"
                strokeLinejoin="round"
              />
              <text x="0" y="-24" textAnchor="middle" fill="#DDD6FE" fontSize="11.5" fontWeight="700" fontFamily={FONT_STACK}>
                प्रतिरोध (R)
              </text>
            </g>

            {/* Right Glowing Bulb */}
            <g transform="translate(464 116)">
              <circle cx="0" cy="0" r="34" fill="#FBBF24" fillOpacity="0.22" />
              <circle cx="0" cy="0" r="22" fill="#451A03" stroke="#FBBF24" strokeWidth="2.4" />
              <path d="M -8 6 Q 0 -10 8 6" fill="none" stroke="#FEF08A" strokeWidth="2.4" />
              <text x="0" y="42" textAnchor="middle" fill="#FEF08A" fontSize="11" fontWeight="700" fontFamily={FONT_STACK}>
                बल्ब (Load)
              </text>
            </g>

            {/* Bottom Formula Pill */}
            <rect x="200" y="172" width="140" height="30" rx="15" fill="#0F172A" stroke="#34D399" strokeWidth="1.8" />
            <text x="270" y="191" textAnchor="middle" fill="#6EE7B7" fontSize="13" fontWeight="800">
              V = I × R
            </text>
          </svg>
        )}

        {kind === 'cell_biology' && (
          <svg
            viewBox="0 0 540 230"
            className="w-full h-full max-h-[240px]"
            preserveAspectRatio="xMidYMid meet"
          >
            <defs>
              <radialGradient id="sci-cell-bg" cx="50%" cy="50%" r="55%">
                <stop offset="0%" stopColor="#0F2942" />
                <stop offset="100%" stopColor="#0A1324" />
              </radialGradient>
            </defs>
            {/* Outer Cell Membrane */}
            <ellipse cx="270" cy="116" rx="194" ry="96" fill="url(#sci-cell-bg)" stroke="#34D399" strokeWidth="3.5" />
            <ellipse cx="270" cy="116" rx="184" ry="86" fill="none" stroke="#2DD4BF" strokeOpacity="0.35" strokeDasharray="6 5" />

            {/* Central Glowing Nucleus */}
            <g transform="translate(260 112)">
              <circle cx="0" cy="0" r="42" fill="#3B0764" stroke="#A78BFA" strokeWidth="2.6" />
              <circle cx="0" cy="0" r="15" fill="#C084FC" fillOpacity="0.65" />
              <text x="0" y="30" textAnchor="middle" fill="#EDE9FE" fontSize="11.5" fontWeight="800" fontFamily={FONT_STACK}>
                केन्द्रक (Nucleus)
              </text>
            </g>

            {/* Mitochondria */}
            <g transform="translate(148 92) rotate(-18)">
              <rect x="-32" y="-14" width="64" height="28" rx="14" fill="#7C2D12" stroke="#FB923C" strokeWidth="2" />
              <path d="M -22 0 Q -14 -8 -6 0 T 10 0 T 22 0" fill="none" stroke="#FDBA74" strokeWidth="2" />
            </g>
            <text x="148" y="132" textAnchor="middle" fill="#FDBA74" fontSize="11" fontWeight="700" fontFamily={FONT_STACK}>
              माइटोकॉन्ड्रिया
            </text>

            {/* Vacuole */}
            <ellipse cx="386" cy="126" rx="38" ry="26" fill="#0C4A6E" stroke="#38BDF8" strokeWidth="2" />
            <text x="386" y="130" textAnchor="middle" fill="#BAE6FD" fontSize="11" fontWeight="700" fontFamily={FONT_STACK}>
              रिक्तिका
            </text>

            {/* Ribosome dots */}
            <circle cx="192" cy="164" r="4" fill="#34D399" />
            <circle cx="206" cy="172" r="4" fill="#34D399" />
            <circle cx="348" cy="70" r="4" fill="#34D399" />
            <text x="372" y="64" fill="#6EE7B7" fontSize="10.5" fontWeight="700" fontFamily={FONT_STACK}>
              राइबोसोम
            </text>
          </svg>
        )}
      </div>

      {/* Bottom Spacious Non-Clipped Focus Card(s) with Large HD Iconify Icons */}
      {focusedNodes.length > 0 && (
        <div
          className={`w-full grid gap-2 shrink-0 ${
            focusedNodes.length > 1 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'
          }`}
        >
          {focusedNodes.map((node, idx) => {
            const accent = pickColor(node.color, activeStep + idx);
            const iconUri = iconMap[node.id || String(idx)];
            const titleText = cleanCardText(node.label);
            const subText = cleanCardText(node.sublabel);
            return (
              <div
                key={node.id || idx}
                className="flex items-center gap-3 px-3.5 py-2.5 rounded-2xl bg-[#0F172A]/95 border text-left udr-step-active"
                style={{ borderColor: accent }}
              >
                <div
                  className="w-10 h-10 rounded-xl shrink-0 flex items-center justify-center"
                  style={{ backgroundColor: `${accent}22`, border: `1px solid ${accent}55` }}
                >
                  {iconUri ? (
                    <img src={iconUri} alt="" className="w-7 h-7 object-contain" />
                  ) : (
                    <span className="text-lg leading-none">{node.iconEmoji || '⚛️'}</span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] sm:text-[14.5px] font-bold text-white leading-snug break-words font-hindi">
                    {titleText}
                  </div>
                  {subText && (
                    <div className="text-[12.5px] text-slate-300 leading-snug break-words font-hindi mt-0.5">
                      {subText}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

/* ============================================================================
 * 3. FLOWCHART ARCHETYPE (Responsive Full-Wrap Cards + Large Iconify HD + Spotlight)
 * ========================================================================== */
const FlowchartScene: React.FC<{
  bp: DiagramBlueprint;
  activeStep: number;
  staticPreview: boolean;
  markerId: string;
}> = ({ bp, activeStep, staticPreview }) => {
  const nodes = (bp.nodes || []).slice(0, 8);
  const iconMap = useResolvedNodeIcons(nodes);
  const activeCardRef = React.useRef<HTMLDivElement | null>(null);

  const edgeMap = useMemo(() => {
    const map = new Map<string, string>();
    (bp.edges || []).forEach((e) => {
      if (e.label) map.set(`${e.from}->${e.to}`, cleanCardText(e.label));
    });
    return map;
  }, [bp.edges]);

  useEffect(() => {
    if (staticPreview || !activeCardRef.current) return;
    activeCardRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [activeStep, staticPreview]);

  return (
    <div className="w-full h-full overflow-y-auto no-scrollbar px-2 py-1.5 flex flex-col items-center justify-start">
      <div className="w-full max-w-[500px] flex flex-col items-stretch gap-1.5 my-auto">
        {nodes.map((node, idx) => {
          const st = getStepState(node.stepIndex, activeStep, staticPreview);
          if (!st.visible) return null;
          const color = pickColor(node.color, idx);
          const iconUri = iconMap[node.id || String(idx)];
          const prevNode = idx > 0 ? nodes[idx - 1] : null;
          const edgeLabel = prevNode ? edgeMap.get(`${prevNode.id}->${node.id}`) : undefined;

          return (
            <React.Fragment key={node.id || idx}>
              {idx > 0 && (
                <div
                  className={`flex flex-col items-center justify-center py-0.5 ${st.className}`}
                  style={{ opacity: st.opacity }}
                >
                  <div className="w-[2.5px] h-3 rounded-full" style={{ backgroundColor: color }} />
                  {edgeLabel && (
                    <span
                      className="px-2.5 py-0.5 my-0.5 rounded-full text-[11.5px] font-semibold text-slate-200 bg-[#0A101F] border leading-snug text-center break-words max-w-[92%] font-hindi"
                      style={{ borderColor: st.isActive ? color : '#334155' }}
                    >
                      {edgeLabel}
                    </span>
                  )}
                  <svg width="12" height="8" viewBox="0 0 12 8" className="shrink-0">
                    <path d="M1 1 L6 7 L11 1" fill="none" stroke={color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </div>
              )}

              <div
                ref={st.isActive ? activeCardRef : undefined}
                className={`flex items-center gap-3 px-3.5 py-2.5 rounded-2xl bg-[#0F172A] border-l-4 border transition-all duration-300 ${st.className}`}
                style={{
                  opacity: st.opacity,
                  borderColor: st.isActive ? color : `${color}66`,
                  borderLeftColor: color,
                  transform: st.isActive && !staticPreview ? 'scale(1.015)' : 'scale(1)',
                }}
              >
                <div
                  className="w-10 h-10 rounded-xl shrink-0 flex items-center justify-center"
                  style={{ backgroundColor: `${color}1F`, border: `1px solid ${color}44` }}
                >
                  {iconUri ? (
                    <img src={iconUri} alt="" className="w-7 h-7 object-contain" />
                  ) : (
                    <span className="text-[17px] leading-none">{node.iconEmoji || `${idx + 1}`}</span>
                  )}
                </div>
                <div className="min-w-0 flex-1 text-left">
                  <div className="text-[13.5px] sm:text-[14.5px] font-bold text-white leading-snug break-words font-hindi">
                    {cleanCardText(node.label)}
                  </div>
                  {node.sublabel && (
                    <div className="text-[12.5px] text-slate-300 leading-snug break-words font-hindi mt-0.5">
                      {cleanCardText(node.sublabel)}
                    </div>
                  )}
                </div>
              </div>
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};

/* ============================================================================
 * 4. PROCESS CYCLE ARCHETYPE (Full-Wrap foreignObject Cards + Iconify HD + Spotlight)
 * ========================================================================== */
const ProcessCycleScene: React.FC<{
  bp: DiagramBlueprint;
  activeStep: number;
  staticPreview: boolean;
  markerId: string;
}> = ({ bp, activeStep, staticPreview, markerId }) => {
  const W = 580;
  const H = 430;
  const cx = W / 2;
  const cy = H / 2;
  const nodes = (bp.nodes || []).slice(0, 6);
  const iconMap = useResolvedNodeIcons(nodes);
  const count = Math.max(2, nodes.length);
  const rx = count <= 4 ? 174 : 186;
  const ry = count <= 4 ? 132 : 140;

  const positioned = nodes.map((node, i) => {
    const angle = -Math.PI / 2 + (i * 2 * Math.PI) / count;
    const x = cx + Math.cos(angle) * rx;
    const y = cy + Math.sin(angle) * ry;
    const w = count <= 4 ? 176 : 164;
    const labelLen = cleanCardText(node.label).length;
    const subLen = cleanCardText(node.sublabel).length;
    const h = Math.max(76, Math.min(114, 54 + Math.ceil(labelLen / 18) * 16 + Math.ceil(subLen / 22) * 14));
    return { node, angle, x, y, w, h, color: pickColor(node.color, i), idx: i };
  });

  const focusNorm = useMemo(() => {
    const active = positioned.find((p) => p.node.stepIndex === activeStep);
    if (!active) return { x: 0.5, y: 0.5 };
    return { x: active.x / W, y: active.y / H };
  }, [activeStep, positioned]);

  return (
    <div className="w-full h-full flex items-center justify-center" style={buildCameraTransform(focusNorm, staticPreview)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-full" preserveAspectRatio="xMidYMid meet">
        <defs>
          <marker
            id={`${markerId}-cyc`}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto"
          >
            <path d="M 1 1 L 9 5 L 1 9 z" fill="#38BDF8" />
          </marker>
        </defs>

        {/* Center Topic Medallion */}
        <g className={getStepState(0, activeStep, staticPreview).className}>
          <circle
            cx={cx}
            cy={cy}
            r={54}
            fill="#0F172A"
            stroke="#334155"
            strokeWidth="2"
            strokeDasharray="4 4"
          />
          <foreignObject x={cx - 46} y={cy - 44} width={92} height={88}>
            <div className="w-full h-full flex items-center justify-center text-center px-1">
              <span className="text-[12px] font-bold text-sky-300 leading-snug break-words font-hindi">
                {cleanCardText(bp.title)}
              </span>
            </div>
          </foreignObject>
        </g>

        {/* Gated Curved Connecting Arcs */}
        {positioned.map((curr, i) => {
          const next = positioned[(i + 1) % positioned.length];
          const edgeObj = bp.edges?.find((e) => e.from === curr.node.id && e.to === next.node.id);
          const edgeStep = Math.max(
            edgeObj?.stepIndex ?? next.node.stepIndex,
            curr.node.stepIndex,
            next.node.stepIndex
          );
          const st = getStepState(edgeStep, activeStep, staticPreview);
          if (!st.visible) return null;

          const a1 = curr.angle + 0.36;
          const a2 =
            (i + 1 === positioned.length ? curr.angle + (2 * Math.PI) / count : next.angle) - 0.36;
          const midA = (a1 + a2) / 2;

          const x1 = cx + Math.cos(a1) * rx;
          const y1 = cy + Math.sin(a1) * ry;
          const x2 = cx + Math.cos(a2) * rx;
          const y2 = cy + Math.sin(a2) * ry;
          const ctrlX = cx + Math.cos(midA) * (rx + 28);
          const ctrlY = cy + Math.sin(midA) * (ry + 24);

          return (
            <g key={`arc-${i}`} className={st.className} style={{ opacity: st.opacity }}>
              <path
                d={`M ${x1} ${y1} Q ${ctrlX} ${ctrlY} ${x2} ${y2}`}
                fill="none"
                stroke={curr.color}
                strokeWidth="2.8"
                strokeLinecap="round"
                markerEnd={`url(#${markerId}-cyc)`}
                pathLength={100}
                className={st.isActive ? 'udr-draw-stroke' : undefined}
              />
            </g>
          );
        })}

        {/* Full-Wrap Cycle Nodes (ZERO Clipped Text) */}
        {positioned.map((p) => {
          const st = getStepState(p.node.stepIndex, activeStep, staticPreview);
          if (!st.visible) return null;
          const iconUri = iconMap[p.node.id || String(p.idx)];
          return (
            <g key={p.node.id || p.idx} className={st.className} style={{ opacity: st.opacity }}>
              <rect
                x={p.x - p.w / 2}
                y={p.y - p.h / 2}
                width={p.w}
                height={p.h}
                rx={14}
                fill="#0F172A"
                stroke={p.color}
                strokeWidth={st.isActive ? '3' : '1.8'}
              />
              <foreignObject
                x={p.x - p.w / 2 + 6}
                y={p.y - p.h / 2 + 4}
                width={p.w - 12}
                height={p.h - 8}
              >
                <div className="w-full h-full flex flex-col items-center justify-center text-center gap-0.5 px-1">
                  {iconUri ? (
                    <img src={iconUri} alt="" className="w-6 h-6 object-contain shrink-0" />
                  ) : p.node.iconEmoji ? (
                    <span className="text-[14px] leading-none">{p.node.iconEmoji}</span>
                  ) : null}
                  <div className="text-[12.5px] font-bold text-white leading-snug break-words font-hindi">
                    {cleanCardText(p.node.label)}
                  </div>
                  {p.node.sublabel && (
                    <div className="text-[11px] text-slate-300 leading-tight break-words font-hindi">
                      {cleanCardText(p.node.sublabel)}
                    </div>
                  )}
                </div>
              </foreignObject>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

/* ============================================================================
 * 5. HIERARCHY TREE ARCHETYPE (Full-Wrap foreignObject Nodes + Iconify HD)
 * ========================================================================== */
const HierarchyTreeScene: React.FC<{
  bp: DiagramBlueprint;
  activeStep: number;
  staticPreview: boolean;
}> = ({ bp, activeStep, staticPreview }) => {
  const W = 580;
  const nodes = (bp.nodes || []).slice(0, 10);
  const iconMap = useResolvedNodeIcons(nodes);

  const layout = useMemo(() => {
    const idSet = new Set(nodes.map((n) => n.id));
    const rootNode = nodes.find((n) => !n.parentId || !idSet.has(n.parentId)) || nodes[0];
    const childrenMap = new Map<string, DiagramBlueprintNode[]>();
    nodes.forEach((n) => {
      if (n.id === rootNode?.id) return;
      const pid = n.parentId && idSet.has(n.parentId) ? n.parentId : rootNode?.id || '';
      const arr = childrenMap.get(pid) || [];
      arr.push(n);
      childrenMap.set(pid, arr);
    });

    const levels: DiagramBlueprintNode[][] = [];
    if (rootNode) {
      levels.push([rootNode]);
      let curr = [rootNode];
      while (curr.length > 0 && levels.length < 4) {
        const next: DiagramBlueprintNode[] = [];
        curr.forEach((n) => {
          const kids = childrenMap.get(n.id) || [];
          next.push(...kids);
        });
        if (next.length > 0) levels.push(next);
        curr = next;
      }
    }

    const posMap = new Map<
      string,
      {
        node: DiagramBlueprintNode;
        x: number;
        y: number;
        w: number;
        h: number;
        color: string;
        parentId?: string;
      }
    >();

    let cursorY = 16;
    const gapY = 44;

    levels.forEach((lvlNodes, lvlIdx) => {
      const count = lvlNodes.length;
      const padX = 14;
      const gapX = 12;
      const availW = W - padX * 2 - gapX * (count - 1);
      const boxW = Math.min(lvlIdx === 0 ? 300 : 185, Math.max(118, availW / count));
      const totalRowW = boxW * count + gapX * (count - 1);
      const startX = (W - totalRowW) / 2;
      const charsPerLine = Math.max(12, Math.floor((boxW - 18) / 7.5));

      const heights = lvlNodes.map((n) => {
        const titleLines = Math.max(1, Math.ceil(cleanCardText(n.label).length / charsPerLine));
        const subLines = n.sublabel ? Math.ceil(cleanCardText(n.sublabel).length / (charsPerLine + 2)) : 0;
        return Math.max(66, 26 + titleLines * 19 + subLines * 16);
      });
      const rowH = Math.max(...heights);

      lvlNodes.forEach((n, i) => {
        const resolvedParent =
          lvlIdx === 0
            ? undefined
            : n.parentId && idSet.has(n.parentId)
              ? n.parentId
              : rootNode?.id;
        posMap.set(n.id, {
          node: n,
          x: startX + i * (boxW + gapX),
          y: cursorY,
          w: boxW,
          h: rowH,
          color: pickColor(n.color, lvlIdx === 0 ? 0 : i + 1),
          parentId: resolvedParent,
        });
      });

      cursorY += rowH + gapY;
    });

    return { posMap, totalH: Math.max(250, cursorY - gapY + 20) };
  }, [nodes]);

  const items = Array.from(layout.posMap.values());
  const focusNorm = useMemo(() => {
    const active = items.find((i) => i.node.stepIndex === activeStep);
    if (!active) return { x: 0.5, y: 0.5 };
    return { x: (active.x + active.w / 2) / W, y: (active.y + active.h / 2) / layout.totalH };
  }, [activeStep, items, layout.totalH]);

  return (
    <div className="w-full h-full flex items-center justify-center" style={buildCameraTransform(focusNorm, staticPreview)}>
      <svg
        viewBox={`0 0 ${W} ${layout.totalH}`}
        className="w-full h-full"
        preserveAspectRatio="xMidYMid meet"
      >
        {items.map((item) => {
          if (!item.parentId) return null;
          const parent = layout.posMap.get(item.parentId);
          if (!parent) return null;
          const gatedStep = Math.max(item.node.stepIndex, parent.node.stepIndex);
          const st = getStepState(gatedStep, activeStep, staticPreview);
          if (!st.visible) return null;
          const x1 = parent.x + parent.w / 2;
          const y1 = parent.y + parent.h;
          const x2 = item.x + item.w / 2;
          const y2 = item.y;
          const midY = (y1 + y2) / 2;

          return (
            <path
              key={`conn-${item.node.id}`}
              d={`M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`}
              fill="none"
              stroke={item.color}
              strokeOpacity={0.85}
              strokeWidth="2.5"
              strokeLinecap="round"
              pathLength={100}
              style={{ opacity: st.opacity }}
              className={`${st.className} ${st.isActive ? 'udr-draw-stroke' : ''}`}
            />
          );
        })}

        {items.map((item) => {
          const st = getStepState(item.node.stepIndex, activeStep, staticPreview);
          if (!st.visible) return null;
          const iconUri = iconMap[item.node.id];
          return (
            <g key={item.node.id} className={st.className} style={{ opacity: st.opacity }}>
              <rect
                x={item.x}
                y={item.y}
                width={item.w}
                height={item.h}
                rx={14}
                fill="#0F172A"
                stroke={item.color}
                strokeWidth={st.isActive ? '3' : '1.8'}
              />
              <foreignObject x={item.x + 6} y={item.y + 4} width={item.w - 12} height={item.h - 8}>
                <div className="w-full h-full flex flex-col items-center justify-center text-center gap-0.5 px-1">
                  {iconUri ? (
                    <img src={iconUri} alt="" className="w-5 h-5 object-contain shrink-0" />
                  ) : item.node.iconEmoji ? (
                    <span className="text-[13px] leading-none">{item.node.iconEmoji}</span>
                  ) : null}
                  <div className="text-[13px] font-bold text-white leading-snug break-words font-hindi">
                    {cleanCardText(item.node.label)}
                  </div>
                  {item.node.sublabel && (
                    <div className="text-[11.5px] text-slate-300 leading-snug break-words font-hindi">
                      {cleanCardText(item.node.sublabel)}
                    </div>
                  )}
                </div>
              </foreignObject>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

/* ============================================================================
 * 6. TIMELINE ARCHETYPE (Responsive Chronological Spine + Full-Wrap Cards)
 * ========================================================================== */
const TimelineScene: React.FC<{
  bp: DiagramBlueprint;
  activeStep: number;
  staticPreview: boolean;
}> = ({ bp, activeStep, staticPreview }) => {
  const nodes = (bp.nodes || []).slice(0, 7);
  const iconMap = useResolvedNodeIcons(nodes);
  const activeRowRef = React.useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (staticPreview || !activeRowRef.current) return;
    activeRowRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [activeStep, staticPreview]);

  return (
    <div className="w-full h-full overflow-y-auto no-scrollbar px-2 py-1.5 flex flex-col items-center">
      <div className="w-full max-w-[520px] flex flex-col gap-2.5 my-auto relative">
        {nodes.map((node, idx) => {
          const st = getStepState(node.stepIndex, activeStep, staticPreview);
          if (!st.visible) return null;
          const color = pickColor(node.color, idx);
          const iconUri = iconMap[node.id || String(idx)];
          const yearBadge = cleanCardText(node.year) || `#${idx + 1}`;

          return (
            <div
              key={node.id || idx}
              ref={st.isActive ? activeRowRef : undefined}
              className={`flex items-stretch gap-2.5 ${st.className}`}
              style={{ opacity: st.opacity }}
            >
              {/* Left Date / Step Pill + Glowing Spine Dot */}
              <div className="w-[82px] sm:w-[92px] shrink-0 flex items-center justify-end gap-2 relative">
                <span
                  className="px-2 py-1 rounded-xl text-[11.5px] font-bold text-center leading-tight break-words bg-[#0F172A] border font-hindi"
                  style={{ borderColor: color, color }}
                >
                  {yearBadge}
                </span>
                <span
                  className="w-3.5 h-3.5 rounded-full shrink-0 border-2 border-black"
                  style={{ backgroundColor: color }}
                />
              </div>

              {/* Right Full-Wrap Card */}
              <div
                className="flex-1 min-w-0 flex items-center gap-2.5 px-3 py-2.5 rounded-2xl bg-[#0F172A] border text-left"
                style={{ borderColor: st.isActive ? color : `${color}77` }}
              >
                {iconUri ? (
                  <img src={iconUri} alt="" className="w-7 h-7 object-contain shrink-0" />
                ) : node.iconEmoji ? (
                  <span className="text-[16px] shrink-0 leading-none">{node.iconEmoji}</span>
                ) : null}
                <div className="min-w-0 flex-1">
                  <div className="text-[13.5px] font-bold text-white leading-snug break-words font-hindi">
                    {cleanCardText(node.label)}
                  </div>
                  {node.sublabel && (
                    <div className="text-[12.5px] text-slate-300 leading-snug break-words font-hindi mt-0.5">
                      {cleanCardText(node.sublabel)}
                    </div>
                  )}
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

/* ============================================================================
 * 7. COMPARISON SPLIT ARCHETYPE (Zero-Clipped Responsive 2-Column Flex Cards)
 * ========================================================================== */
const ComparisonSplitScene: React.FC<{
  bp: DiagramBlueprint;
  activeStep: number;
  staticPreview: boolean;
}> = ({ bp, activeStep, staticPreview }) => {
  const nodes = bp.nodes || [];
  const iconMap = useResolvedNodeIcons(nodes);
  const activeRowRef = React.useRef<HTMLDivElement | null>(null);

  const leftNodes = nodes.filter((n, i) => (n.column ? n.column === 'left' : i % 2 === 0)).slice(0, 6);
  const rightNodes = nodes.filter((n, i) => (n.column ? n.column === 'right' : i % 2 === 1)).slice(0, 6);
  const rowCount = Math.max(leftNodes.length, rightNodes.length);
  const headerState = getStepState(0, activeStep, staticPreview);

  useEffect(() => {
    if (staticPreview || !activeRowRef.current) return;
    activeRowRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [activeStep, staticPreview]);

  return (
    <div className="w-full h-full overflow-y-auto no-scrollbar px-1.5 sm:px-2 py-1.5 flex flex-col items-center">
      <div className="w-full max-w-[560px] flex flex-col gap-2.5 my-auto">
        {/* Full Unwrapped Bilingual Column Headers — NEVER Truncated! */}
        <div className={`grid grid-cols-2 gap-2.5 ${headerState.className}`}>
          <div className="px-3 py-2.5 rounded-xl bg-[#0C4A6E]/90 border border-sky-400/80 text-center flex items-center justify-center min-h-[44px]">
            <span className="text-[13.5px] sm:text-[14.5px] font-bold text-sky-100 leading-snug break-words font-hindi">
              {cleanCardText(bp.leftTitle) || 'पक्ष 1'}
            </span>
          </div>
          <div className="px-3 py-2.5 rounded-xl bg-[#78350F]/90 border border-amber-400/80 text-center flex items-center justify-center min-h-[44px]">
            <span className="text-[13.5px] sm:text-[14.5px] font-bold text-amber-100 leading-snug break-words font-hindi">
              {cleanCardText(bp.rightTitle) || 'पक्ष 2'}
            </span>
          </div>
        </div>

        {/* Comparison Rows with Zero Text Clipping */}
        {Array.from({ length: rowCount }).map((_, idx) => {
          const ln = leftNodes[idx];
          const rn = rightNodes[idx];
          const lState = ln ? getStepState(ln.stepIndex, activeStep, staticPreview) : null;
          const rState = rn ? getStepState(rn.stepIndex, activeStep, staticPreview) : null;
          if (!lState?.visible && !rState?.visible) return null;
          const isRowActive = Boolean(lState?.isActive || rState?.isActive);

          return (
            <div
              key={idx}
              ref={isRowActive ? activeRowRef : undefined}
              className="grid grid-cols-2 gap-2.5 items-stretch"
            >
              {/* Left Column Cell */}
              <div>
                {ln && lState?.visible && (
                  <div
                    className={`h-full flex flex-col justify-center gap-1 px-3 py-2.5 rounded-2xl bg-[#0F172A] border text-left transition-all duration-300 ${lState.className}`}
                    style={{
                      opacity: lState.opacity,
                      borderColor: lState.isActive ? '#38BDF8' : 'rgba(56, 189, 248, 0.4)',
                    }}
                  >
                    <div className="flex items-start gap-2">
                      {iconMap[ln.id] ? (
                        <img src={iconMap[ln.id]} alt="" className="w-6 h-6 object-contain shrink-0 mt-0.5" />
                      ) : ln.iconEmoji ? (
                        <span className="text-[15px] leading-none shrink-0 mt-0.5">{ln.iconEmoji}</span>
                      ) : null}
                      <span className="text-[13px] sm:text-[14px] font-bold text-white leading-snug break-words font-hindi">
                        {cleanCardText(ln.label)}
                      </span>
                    </div>
                    {ln.sublabel && (
                      <div className="text-[12px] sm:text-[13px] text-slate-300 leading-snug break-words font-hindi">
                        {cleanCardText(ln.sublabel)}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Right Column Cell */}
              <div>
                {rn && rState?.visible && (
                  <div
                    className={`h-full flex flex-col justify-center gap-1 px-3 py-2.5 rounded-2xl bg-[#0F172A] border text-left transition-all duration-300 ${rState.className}`}
                    style={{
                      opacity: rState.opacity,
                      borderColor: rState.isActive ? '#FBBF24' : 'rgba(251, 191, 36, 0.4)',
                    }}
                  >
                    <div className="flex items-start gap-2">
                      {iconMap[rn.id] ? (
                        <img src={iconMap[rn.id]} alt="" className="w-6 h-6 object-contain shrink-0 mt-0.5" />
                      ) : rn.iconEmoji ? (
                        <span className="text-[15px] leading-none shrink-0 mt-0.5">{rn.iconEmoji}</span>
                      ) : null}
                      <span className="text-[13px] sm:text-[14px] font-bold text-white leading-snug break-words font-hindi">
                        {cleanCardText(rn.label)}
                      </span>
                    </div>
                    {rn.sublabel && (
                      <div className="text-[12px] sm:text-[13px] text-slate-300 leading-snug break-words font-hindi">
                        {cleanCardText(rn.sublabel)}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

export const UniversalDiagramRenderer: React.FC<UniversalDiagramRendererProps> = ({
  blueprint,
  activeStepIndex = 0,
  staticPreview = false,
  isPaused = false,
  className = '',
}) => {
  const reactId = useId().replace(/:/g, '');
  const markerId = `udr-${reactId}`;

  const effectiveBlueprint = useMemo(
    () => maybeUpgradeMathsGeometryBlueprint(blueprint),
    [blueprint]
  );

  const scienceVisualKind = useMemo(
    () => detectScienceVisualKind(effectiveBlueprint),
    [effectiveBlueprint]
  );

  return (
    <div
      className={`udr-stage w-full h-full flex items-center justify-center overflow-hidden ${
        isPaused ? 'diagram-paused' : ''
      } ${className}`.trim()}
    >
      {effectiveBlueprint.archetype === 'number_line' ? (
        <NumberLineScene
          bp={effectiveBlueprint}
          activeStep={activeStepIndex}
          staticPreview={staticPreview}
          markerId={markerId}
        />
      ) : effectiveBlueprint.archetype === 'geometry_or_graph' ? (
        <GeometryOrGraphScene
          bp={effectiveBlueprint}
          activeStep={activeStepIndex}
          staticPreview={staticPreview}
          markerId={markerId}
        />
      ) : scienceVisualKind ? (
        <ScienceVisualScene
          kind={scienceVisualKind}
          bp={effectiveBlueprint}
          activeStep={activeStepIndex}
          staticPreview={staticPreview}
        />
      ) : effectiveBlueprint.archetype === 'flowchart' ? (
        <FlowchartScene
          bp={effectiveBlueprint}
          activeStep={activeStepIndex}
          staticPreview={staticPreview}
          markerId={markerId}
        />
      ) : effectiveBlueprint.archetype === 'process_cycle' ? (
        <ProcessCycleScene
          bp={effectiveBlueprint}
          activeStep={activeStepIndex}
          staticPreview={staticPreview}
          markerId={markerId}
        />
      ) : effectiveBlueprint.archetype === 'hierarchy_tree' ? (
        <HierarchyTreeScene
          bp={effectiveBlueprint}
          activeStep={activeStepIndex}
          staticPreview={staticPreview}
        />
      ) : effectiveBlueprint.archetype === 'timeline' ? (
        <TimelineScene
          bp={effectiveBlueprint}
          activeStep={activeStepIndex}
          staticPreview={staticPreview}
        />
      ) : effectiveBlueprint.archetype === 'comparison_split' ? (
        <ComparisonSplitScene
          bp={effectiveBlueprint}
          activeStep={activeStepIndex}
          staticPreview={staticPreview}
        />
      ) : null}
    </div>
  );
};
