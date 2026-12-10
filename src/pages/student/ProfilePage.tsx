import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  LogOut,
  Settings,
} from 'lucide-react';
import type { ActivityPoint, ClassDoc, StudentProfile } from '../../types';
import { dataService } from '../../lib/dataService';
import { offlineDb } from '../../lib/offlineDb';
import { UserAvatarWithBadges } from '../../components/UserAvatarWithBadges';

interface ProfilePageProps {
  siteName: string;
  student: StudentProfile;
  onProfileUpdated: (profile: StudentProfile) => void;
  onOpenSettings: () => void;
  onLogout: () => void;
}

function formatReadableDate(tsOrYmd: number | string): string {
  const d =
    typeof tsOrYmd === 'string'
      ? new Date(`${tsOrYmd}T00:00:00`)
      : new Date(tsOrYmd);
  if (Number.isNaN(d.getTime())) return String(tsOrYmd);
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

/**
 * Computes Fritsch-Carlson monotone cubic Bezier SVG path so the curve stays
 * silky smooth (YouTube Studio style) while NEVER overshooting above peak or dipping below 0.
 */
function buildMonotoneCubicPath(
  coords: { x: number; y: number }[],
  width: number
): string {
  const n = coords.length;
  if (n === 0) return '';
  if (n === 1) {
    const y = coords[0].y.toFixed(2);
    return `M 0 ${y} L ${width} ${y}`;
  }
  if (n === 2) {
    return `M ${coords[0].x.toFixed(2)} ${coords[0].y.toFixed(2)} L ${coords[1].x.toFixed(2)} ${coords[1].y.toFixed(2)}`;
  }

  const dx: number[] = new Array(n - 1);
  const slopes: number[] = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    dx[i] = coords[i + 1].x - coords[i].x;
    slopes[i] = dx[i] !== 0 ? (coords[i + 1].y - coords[i].y) / dx[i] : 0;
  }

  const tangents: number[] = new Array(n);
  tangents[0] = slopes[0];
  tangents[n - 1] = slopes[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (slopes[i - 1] * slopes[i] <= 0) {
      tangents[i] = 0;
    } else {
      // Weighted harmonic mean preserves monotonicity and creates natural smooth inflections
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      tangents[i] = (w1 + w2) / (w1 / slopes[i - 1] + w2 / slopes[i]);
    }
  }

  // Clamp tangents to prevent overshoot on steep transitions
  for (let i = 0; i < n - 1; i++) {
    const m = slopes[i];
    if (m === 0) {
      tangents[i] = 0;
      tangents[i + 1] = 0;
    } else {
      const a = tangents[i] / m;
      const b = tangents[i + 1] / m;
      const h = Math.hypot(a, b);
      if (h > 3) {
        const tau = 3 / h;
        tangents[i] = tau * a * m;
        tangents[i + 1] = tau * b * m;
      }
    }
  }

  let d = `M ${coords[0].x.toFixed(2)} ${coords[0].y.toFixed(2)}`;
  for (let i = 0; i < n - 1; i++) {
    const seg = dx[i] / 3;
    const cp1x = coords[i].x + seg;
    const cp1y = coords[i].y + tangents[i] * seg;
    const cp2x = coords[i + 1].x - seg;
    const cp2y = coords[i + 1].y - tangents[i + 1] * seg;
    d += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)}, ${cp2x.toFixed(2)} ${cp2y.toFixed(2)}, ${coords[i + 1].x.toFixed(2)} ${coords[i + 1].y.toFixed(2)}`;
  }
  return d;
}

function formatScoreValue(score: number): string {
  const rounded = Math.round(score * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/**
 * Full-width edge-to-edge YouTube Studio Dynamic Auto-Scaling All-Time Activity Line Graph.
 * 100% offline from IndexedDB; dynamic personal-peak ceiling; trend-synced stroke & gradient;
 * Personal Best gold peak marker; smooth 60fps touch-scrubbing & desktop hover.
 */
const AllTimeActivityGraph: React.FC<{
  points: ActivityPoint[];
  trend: 'up' | 'down' | 'flat';
}> = ({ points, trend }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef<boolean>(false);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const width = 640;
  const height = 180;
  const padLeft = 4;
  const padRight = 38;
  const padTop = 18;
  const padBottom = 14;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const baselineY = padTop + plotH;

  // Dynamic YouTube Studio Auto-Scaling Y-Axis (zero hardcoded 100 cap)
  const { rawMax, dynamicMaxY, midYLabel, peakIdx } = useMemo(() => {
    let maxVal = 0;
    let bestIdx = -1;
    for (let i = 0; i < points.length; i++) {
      const s = Math.max(0, points[i].score);
      if (s > maxVal || (s > 0 && s === maxVal)) {
        maxVal = s;
        bestIdx = i;
      }
    }
    const maxY = maxVal === 0 ? 10 : Math.ceil(maxVal * 1.15);
    return {
      rawMax: maxVal,
      dynamicMaxY: maxY,
      midYLabel: Math.round(maxY / 2),
      peakIdx: maxVal > 0 ? bestIdx : -1,
    };
  }, [points]);

  // Dynamic Trend Palette synced directly with Home Page Header 3-state indicator
  const palette = useMemo(() => {
    if (trend === 'up') {
      return {
        stroke: '#10B981',
        scoreTextClass: 'text-[#10B981]',
        glowColor: 'rgba(16, 185, 129, 0.28)',
        gradTopOpacity: 0.24,
        gradId: 'activityAreaGradUp',
      };
    }
    if (trend === 'down') {
      return {
        stroke: '#EF4444',
        scoreTextClass: 'text-[#EF4444]',
        glowColor: 'rgba(239, 68, 68, 0.28)',
        gradTopOpacity: 0.22,
        gradId: 'activityAreaGradDown',
      };
    }
    return {
      stroke: '#71717A',
      scoreTextClass: 'text-[#71717A] dark:text-[#A1A1AA]',
      glowColor: 'rgba(113, 113, 122, 0.26)',
      gradTopOpacity: 0.18,
      gradId: 'activityAreaGradFlat',
    };
  }, [trend]);

  const coords = useMemo(() => {
    if (points.length === 0) return [];
    const maxIndex = Math.max(1, points.length - 1);
    return points.map((p, idx) => {
      const x =
        points.length === 1 ? padLeft + plotW : padLeft + (idx / maxIndex) * plotW;
      const safeScore = Math.max(0, p.score);
      const y = baselineY - (safeScore / dynamicMaxY) * plotH;
      return { x, y, point: p };
    });
  }, [points, dynamicMaxY, plotW, plotH, baselineY]);

  const linePath = useMemo(() => buildMonotoneCubicPath(coords, padLeft + plotW), [coords, plotW]);

  const areaPath = useMemo(() => {
    if (!linePath || coords.length === 0) return '';
    const startX = coords.length === 1 ? 0 : coords[0].x;
    const endX = coords.length === 1 ? padLeft + plotW : coords[coords.length - 1].x;
    return `${linePath} L ${endX.toFixed(2)} ${baselineY.toFixed(2)} L ${startX.toFixed(2)} ${baselineY.toFixed(2)} Z`;
  }, [linePath, coords, plotW, baselineY]);

  const updateIndexFromClientX = (clientX: number) => {
    const el = containerRef.current;
    if (!el || coords.length === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const startPx = (padLeft / width) * rect.width;
    const spanPx = (plotW / width) * rect.width;
    const relX = Math.min(1, Math.max(0, (clientX - rect.left - startPx) / spanPx));
    const idx = Math.round(relX * (coords.length - 1));
    setActiveIdx((prev) => (prev === idx ? prev : idx));
  };

  const activeCoord =
    activeIdx !== null && coords[activeIdx] ? coords[activeIdx] : null;
  const latestCoord = coords.length > 0 ? coords[coords.length - 1] : null;
  const peakCoord =
    peakIdx >= 0 && coords[peakIdx] ? coords[peakIdx] : null;

  const displayed = activeCoord ? activeCoord.point : latestCoord?.point || null;
  const firstDate = points[0]?.date || '';
  const lastDate = points[points.length - 1]?.date || '';

  const gridLines = [
    { key: 'top', y: padTop, label: dynamicMaxY },
    { key: 'mid', y: padTop + plotH * 0.5, label: midYLabel },
    { key: 'bot', y: baselineY, label: 0 },
  ];

  return (
    <section className="mt-6 pb-2">
      <div className="px-4 md:px-6 flex items-baseline justify-between mb-2">
        <h2 className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
          Activity
        </h2>
        {displayed && (
          <div className="flex items-center gap-1.5 text-xs tabular-nums">
            <span className="text-[#64748B] dark:text-[#AAAAAA]">
              {formatReadableDate(displayed.date)}
            </span>
            <span className="text-[#94A3B8] dark:text-[#52525B]" aria-hidden="true">
              ·
            </span>
            <span className={`font-bold ${palette.scoreTextClass}`}>
              {formatScoreValue(displayed.score)}
            </span>
          </div>
        )}
      </div>

      {/* Edge-to-edge full-width interactive SVG canvas */}
      <div
        ref={containerRef}
        onPointerDown={(e) => {
          scrubbingRef.current = true;
          updateIndexFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (e.pointerType === 'mouse' || scrubbingRef.current || e.buttons > 0) {
            updateIndexFromClientX(e.clientX);
          }
        }}
        onPointerUp={() => {
          scrubbingRef.current = false;
          setActiveIdx(null);
        }}
        onPointerCancel={() => {
          scrubbingRef.current = false;
          setActiveIdx(null);
        }}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') {
            scrubbingRef.current = false;
            setActiveIdx(null);
          }
        }}
        className="relative w-full select-none touch-pan-y cursor-crosshair bg-[#FFFFFF] dark:bg-[#141416] border-y border-[#E5E7EB] dark:border-[#27272A]"
      >
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          className="w-full h-[180px] block overflow-visible"
          role="img"
          aria-label="All-time student activity line graph"
        >
          <defs>
            <linearGradient id={palette.gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={palette.stroke} stopOpacity={palette.gradTopOpacity} />
              <stop offset="100%" stopColor={palette.stroke} stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* Faint hairline horizontal gridlines matching YouTube Pure Dark & Light themes */}
          {gridLines.map((gl) => (
            <line
              key={gl.key}
              x1={0}
              x2={width}
              y1={gl.y}
              y2={gl.y}
              stroke="currentColor"
              className="text-slate-200/80 dark:text-zinc-800/80"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          ))}

          {/* Trend-synced vertical area gradient */}
          {areaPath && <path d={areaPath} fill={`url(#${palette.gradId})`} />}

          {/* Smooth Monotone Cubic Bezier Stroke */}
          {linePath && (
            <path
              d={linePath}
              fill="none"
              stroke={palette.stroke}
              strokeWidth="2.25"
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          )}

          {/* Vertical Scrub Crosshair Hairline */}
          {activeCoord && (
            <line
              x1={activeCoord.x}
              x2={activeCoord.x}
              y1={0}
              y2={height}
              stroke={palette.stroke}
              strokeOpacity="0.45"
              strokeDasharray="3 3"
              strokeWidth="1.25"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>

        {/* Right-Side Subtle Y-Axis Scale Labels (YouTube Studio Style) */}
        {gridLines.map((gl) => (
          <span
            key={`lbl_${gl.key}`}
            style={{ top: `${(gl.y / height) * 100}%` }}
            className="pointer-events-none absolute right-2 -translate-y-1/2 px-1 rounded text-[10px] font-medium tabular-nums leading-none text-[#94A3B8] dark:text-[#71717A] bg-[#FFFFFF]/80 dark:bg-[#141416]/80"
          >
            {gl.label}
          </span>
        ))}

        {/* Personal Best Peak Gold Dot Marker (when rawMax > 0) */}
        {rawMax > 0 && peakCoord && activeIdx !== peakIdx && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute w-2.5 h-2.5 -ml-[5px] -mt-[5px] rounded-full bg-[#F59E0B] ring-4 ring-[#F59E0B]/25 border border-white dark:border-[#141416]"
            style={{
              left: `${(peakCoord.x / width) * 100}%`,
              top: `${(peakCoord.y / height) * 100}%`,
            }}
          />
        )}

        {/* Latest (Today) Subtle Glowing Indicator Dot */}
        {latestCoord && activeCoord === null && peakIdx !== coords.length - 1 && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute w-2.5 h-2.5 -ml-[5px] -mt-[5px] rounded-full border border-white dark:border-[#141416]"
            style={{
              left: `${(latestCoord.x / width) * 100}%`,
              top: `${(latestCoord.y / height) * 100}%`,
              backgroundColor: palette.stroke,
              boxShadow: `0 0 0 4px ${palette.glowColor}`,
            }}
          />
        )}

        {/* Active Scrubbing Glowing Point */}
        {activeCoord && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full border-2 border-white dark:border-[#141416]"
            style={{
              left: `${(activeCoord.x / width) * 100}%`,
              top: `${(activeCoord.y / height) * 100}%`,
              backgroundColor:
                activeIdx === peakIdx && rawMax > 0 ? '#F59E0B' : palette.stroke,
              boxShadow:
                activeIdx === peakIdx && rawMax > 0
                  ? '0 0 0 5px rgba(245, 158, 11, 0.28)'
                  : `0 0 0 5px ${palette.glowColor}`,
            }}
          />
        )}
      </div>

      {/* Bottom Axis Endpoints: Join Date -> Today */}
      <div className="px-4 md:px-6 mt-1.5 flex items-center justify-between text-[11px] font-medium tabular-nums text-[#64748B] dark:text-[#AAAAAA]">
        <span>{firstDate ? formatReadableDate(firstDate) : ''}</span>
        <span>{lastDate ? 'Today' : ''}</span>
      </div>
    </section>
  );
};

export const ProfilePage: React.FC<ProfilePageProps> = ({
  siteName,
  student,
  onProfileUpdated,
  onOpenSettings,
  onLogout,
}) => {
  const [classes, setClasses] = useState<ClassDoc[]>([]);
  const [timeline, setTimeline] = useState<ActivityPoint[]>([]);
  const [ownChatPassword, setOwnChatPassword] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [copiedBanner, setCopiedBanner] = useState(false);

  // First-time User ID & Chat Password Setup Popup
  const [showSetupModal, setShowSetupModal] = useState(false);
  const [setupUserId, setSetupUserId] = useState('');
  const [setupAvailability, setSetupAvailability] = useState<
    'idle' | 'checking' | 'available' | 'taken' | 'invalid'
  >('idle');
  const [setupSuggestions, setSetupSuggestions] = useState<string[]>([]);
  const [setupPassword, setSetupPassword] = useState('');
  const [setupError, setSetupError] = useState<string | null>(null);
  const [setupSaving, setSetupSaving] = useState(false);

  useEffect(() => {
    let active = true;

    void Promise.all([
      dataService.getClassesList(),
      offlineDb.getActivityTimeline(
        student.uid,
        student.joined_at,
        student.progress_score
      ),
      offlineDb.getOwnChatPassword(student.uid),
    ]).then(([classList, points, savedPass]) => {
      if (!active) return;
      setClasses(classList);
      setTimeline(points);
      setOwnChatPassword(savedPass);

      // Show first-time setup popup automatically if User ID & Chat Password not yet locked
      if (!student.user_code_locked) {
        setShowSetupModal(true);
        void dataService
          .generateUniqueUserCodeSuggestions(student.full_name, student.uid)
          .then((sugs) => {
            if (active) setSetupSuggestions(sugs);
          });
      }
    });

    return () => {
      active = false;
    };
  }, [student.uid, student.joined_at, student.progress_score, student.user_code_locked, student.full_name]);

  // Live debounced User ID uniqueness check for first-time setup popup
  useEffect(() => {
    if (!showSetupModal) return;
    const trimmed = setupUserId.trim().toUpperCase();
    if (!trimmed) {
      setSetupAvailability('idle');
      return;
    }
    if (!/^[A-Z0-9_\-]{4,16}$/.test(trimmed)) {
      setSetupAvailability('invalid');
      return;
    }

    setSetupAvailability('checking');
    const timer = window.setTimeout(() => {
      void dataService
        .checkUserCodeAvailability(trimmed, student.uid)
        .then((ok) => {
          setSetupAvailability(ok ? 'available' : 'taken');
        });
    }, 350);

    return () => window.clearTimeout(timer);
  }, [setupUserId, showSetupModal, student.uid]);

  const className = useMemo(() => {
    return classes.find((c) => c.id === student.class_id)?.name || student.class_id;
  }, [classes, student.class_id]);

  // 1-Tap Copy BOTH User ID & Chat Password
  const handleCopyCredentials = async () => {
    const passText = ownChatPassword || 'Not set yet';
    const copyPayload = `User ID: ${student.user_code}\nChat Password: ${passText}`;
    try {
      await navigator.clipboard.writeText(copyPayload);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = copyPayload;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    setCopiedBanner(true);
    window.setTimeout(() => setCopiedBanner(false), 2000);
  };

  const handleSaveFirstTimeSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (setupSaving || setupAvailability !== 'available') return;

    setSetupError(null);
    setSetupSaving(true);
    try {
      const updated = await dataService.setupProfileUserIdAndPassword({
        student,
        userCode: setupUserId,
        plainPassword: setupPassword,
      });
      setOwnChatPassword(setupPassword);
      onProfileUpdated(updated);
      setShowSetupModal(false);
    } catch (err) {
      setSetupError(err instanceof Error ? err.message : 'Unable to save setup');
    } finally {
      setSetupSaving(false);
    }
  };

  return (
    <div className="min-h-screen pb-24 pb-safe md:pb-12 bg-[#FFFFFF] dark:bg-[#0F0F0F]">
      {/* Sticky 56px Frosted Header */}
      <header className="sticky top-0 z-20 h-14 px-4 md:px-6 flex items-center justify-between bg-[#FFFFFF]/85 dark:bg-[#0F0F0F]/85 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <span className="text-[19px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] md:hidden truncate">
          {siteName}
        </span>
        <span className="hidden md:inline text-[18px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
          Profile
        </span>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Setting"
          className="w-9 h-9 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all"
        >
          <Settings className="w-5 h-5" strokeWidth={1.75} />
        </button>
      </header>

      <div className="max-w-3xl mx-auto">
        {/* Profile Hero: Large Circular Avatar + Bold Name + Clickable @UserID */}
        <section className="px-4 pt-7 pb-4 flex flex-col items-center text-center">
          <UserAvatarWithBadges
            uid={student.uid}
            src={student.avatar_url}
            name={student.full_name}
            size="xl"
            imgClassName="border border-[#E5E7EB] dark:border-[#27272A]"
          />

          <h1 className="mt-3.5 text-xl font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
            {student.full_name}
          </h1>

          {/* Clickable @UserID: 1-tap copies BOTH User ID & Chat Password */}
          <button
            type="button"
            onClick={() => void handleCopyCredentials()}
            className="mt-1.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-sm font-semibold text-[#2563EB] dark:text-[#3B82F6] hover:bg-blue-500/10 active:scale-[0.97] transition-all"
          >
            <span className="tabular-nums">@{student.user_code}</span>
            {copiedBanner ? (
              <Check className="w-3.5 h-3.5 text-[#10B981]" strokeWidth={2.2} />
            ) : (
              <Copy className="w-3.5 h-3.5 opacity-75" strokeWidth={1.75} />
            )}
          </button>

          {copiedBanner && (
            <p className="mt-1 text-xs font-medium text-[#10B981] animate-fade-in">
              Copied User ID &amp; Chat Password
            </p>
          )}
        </section>

        {/* Expandable / Collapsible More Information */}
        <section className="px-4 md:px-6 mt-2">
          <div className="rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] overflow-hidden">
            <button
              type="button"
              onClick={() => setMoreOpen((o) => !o)}
              aria-expanded={moreOpen}
              className="w-full h-12 px-4 flex items-center justify-between text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] transition-colors"
            >
              <span>More Information</span>
              <ChevronDown
                className={`w-4 h-4 text-[#64748B] dark:text-[#AAAAAA] transition-transform duration-200 ${
                  moreOpen ? 'rotate-180' : ''
                }`}
                strokeWidth={1.75}
              />
            </button>

            {moreOpen && (
              <div className="px-4 pb-4 pt-1 border-t border-[#E5E7EB] dark:border-[#27272A] space-y-3 text-sm animate-fade-in">
                <div className="flex items-center justify-between pt-2">
                  <span className="text-[#64748B] dark:text-[#AAAAAA]">Mobile</span>
                  <span className="font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
                    +91 {student.mobile_number}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-gray-100 dark:border-zinc-800/70">
                  <span className="text-[#64748B] dark:text-[#AAAAAA]">Class</span>
                  <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                    {className}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-gray-100 dark:border-zinc-800/70">
                  <span className="text-[#64748B] dark:text-[#AAAAAA]">Email</span>
                  <span className="font-medium text-[#0F172A] dark:text-[#F1F1F1] truncate max-w-[210px]">
                    {student.email}
                  </span>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-gray-100 dark:border-zinc-800/70">
                  <span className="text-[#64748B] dark:text-[#AAAAAA]">Join Date</span>
                  <span className="font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
                    {formatReadableDate(student.joined_at)}
                  </span>
                </div>

                <div className="pt-3 border-t border-gray-100 dark:border-zinc-800/70">
                  <button
                    type="button"
                    onClick={onLogout}
                    className="w-full h-11 rounded-xl bg-red-500/10 hover:bg-red-500/15 text-[#EF4444] text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition-all"
                  >
                    <LogOut className="w-4 h-4" strokeWidth={1.75} />
                    <span>Logout</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* Full-Width Edge-to-Edge All-Time Activity Line Graph (Join Date -> Today) */}
        <AllTimeActivityGraph points={timeline} trend={student.progress_trend} />
      </div>

      {/* First-Time Setup Popup: User ID (live uniqueness + 3 suggestions) -> reveals Chat Password -> Save */}
      {showSetupModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm p-4 animate-fade-in">
          <div className="w-[92%] max-w-[360px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 animate-scale-in">
            <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F1F1F1]">
              Set Your Chat Identity
            </h2>
            <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-1 mb-4">
              Choose a unique User ID (cannot be changed later) and your personal Chat Password.
            </p>

            <form onSubmit={handleSaveFirstTimeSetup}>
              <div>
                <label
                  htmlFor="first-setup-userid"
                  className="block text-xs font-medium text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                >
                  User ID
                </label>
                <input
                  id="first-setup-userid"
                  type="text"
                  maxLength={16}
                  value={setupUserId}
                  onChange={(e) => {
                    const clean = e.target.value.toUpperCase().replace(/[^A-Z0-9_\-]/g, '');
                    setSetupUserId(clean);
                    if (setupError) setSetupError(null);
                  }}
                  placeholder="Choose User ID (4-16 chars)"
                  autoFocus
                  className="w-full h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] px-3.5 text-sm font-medium text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-[#2563EB]"
                />

                {/* Live uniqueness indicator */}
                <div className="mt-1.5 min-h-[18px] text-xs font-semibold">
                  {setupAvailability === 'checking' && (
                    <span className="text-[#64748B] dark:text-[#AAAAAA]">Checking...</span>
                  )}
                  {setupAvailability === 'available' && (
                    <span className="text-[#10B981]">✓ Available</span>
                  )}
                  {setupAvailability === 'taken' && (
                    <span className="text-[#EF4444]">✗ Already Taken</span>
                  )}
                  {setupAvailability === 'invalid' && (
                    <span className="text-[#64748B] dark:text-[#AAAAAA]">
                      Use 4–16 letters, numbers, _ or -
                    </span>
                  )}
                </div>

                {/* 3 Unique Suggestion Pills */}
                {setupSuggestions.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {setupSuggestions.map((sug) => (
                      <button
                        key={sug}
                        type="button"
                        onClick={() => {
                          setSetupUserId(sug);
                          setSetupError(null);
                        }}
                        className="px-3 py-1.5 rounded-full text-xs font-semibold border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] text-[#0F172A] dark:text-[#F1F1F1] hover:border-[#2563EB] active:scale-[0.96] transition-all"
                      >
                        @{sug}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Smoothly reveal 4-8 char Chat Password ONLY when User ID is available */}
              {setupAvailability === 'available' && (
                <div className="mt-4 animate-fade-in">
                  <label
                    htmlFor="first-setup-pass"
                    className="block text-xs font-medium text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                  >
                    Chat Password (4–8 characters)
                  </label>
                  <input
                    id="first-setup-pass"
                    type="password"
                    minLength={4}
                    maxLength={8}
                    value={setupPassword}
                    onChange={(e) => {
                      setSetupPassword(e.target.value);
                      if (setupError) setSetupError(null);
                    }}
                    placeholder="Enter 4-8 char password"
                    required
                    className="w-full h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] px-3.5 text-sm text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-[#2563EB]"
                  />
                </div>
              )}

              {setupError && (
                <p className="mt-2.5 text-xs font-medium text-[#EF4444]">{setupError}</p>
              )}

              <button
                type="submit"
                disabled={
                  setupSaving ||
                  setupAvailability !== 'available' ||
                  setupPassword.length < 4 ||
                  setupPassword.length > 8
                }
                className="mt-4 w-full h-11 rounded-xl bg-[#2563EB] hover:bg-blue-700 disabled:opacity-45 text-white text-sm font-semibold active:scale-[0.97] transition-all"
              >
                {setupSaving ? 'Saving...' : 'Save'}
              </button>
            </form>
          </div>
        </div>
      )}

    </div>
  );
};
