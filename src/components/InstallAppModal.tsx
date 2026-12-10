import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  Loader2,
  MoreVertical,
  RefreshCw,
  Share,
  ShieldCheck,
  Sparkles,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { getAppIconSvgDataUrl, type PwaIconMode } from '../lib/pwaIcons';
import {
  getFormattedAppName,
  hasCompletedAdminInstallReload,
  triggerAdminInstallReloadHandshake,
  usePwaInstall,
} from '../lib/pwaManager';
import { triggerHaptic } from '../lib/haptics';
import { useNativeBackHandler } from '../lib/nativeBackHandler';
import { requestNotificationPermissionOnce } from '../lib/pwaNotifications';

interface InstallAppModalProps {
  isOpen: boolean;
  mode: PwaIconMode;
  siteName?: string;
  onClose: () => void;
}

type ModalPhase =
  | 'idle'
  | 'preparing'
  | 'installing'
  | 'installed'
  | 'fallback'
  | 'checking_update'
  | 'update_available'
  | 'updating'
  | 'up_to_date'
  | 'update_offline';

export const InstallAppModal: React.FC<InstallAppModalProps> = ({
  isOpen,
  mode,
  siteName,
  onClose,
}) => {
  const {
    canInstall,
    isStandalone,
    isIos,
    hasUpdate,
    triggerNativeInstall,
    waitForInstallPrompt,
    checkForPwaUpdate,
    applyPwaUpdate,
  } = usePwaInstall(mode);

  const [phase, setPhase] = useState<ModalPhase>('idle');
  const [progress, setProgress] = useState(0);
  const animTimerRef = useRef<number | null>(null);

  useNativeBackHandler(isOpen, onClose, `install_modal_${mode}`);

  useEffect(() => {
    let active = true;
    if (!isOpen) {
      if (animTimerRef.current !== null) {
        window.clearInterval(animTimerRef.current);
        animTimerRef.current = null;
      }
      setPhase('idle');
      setProgress(0);
      return;
    }

    if (isStandalone) {
      setPhase('checking_update');
      setProgress(0);
      const startedAt = Date.now();
      void checkForPwaUpdate().then((res) => {
        if (!active) return;
        const elapsed = Date.now() - startedAt;
        const waitMs = Math.max(0, 550 - elapsed);
        window.setTimeout(() => {
          if (!active) return;
          if (res.offline) {
            setPhase('update_offline');
          } else if (res.hasUpdate || hasUpdate) {
            setPhase('update_available');
          } else {
            setPhase('up_to_date');
          }
        }, waitMs);
      });
    } else {
      setPhase('idle');
      setProgress(0);
    }

    return () => {
      active = false;
    };
  }, [isOpen, isStandalone, checkForPwaUpdate, hasUpdate]);

  useEffect(() => {
    return () => {
      if (animTimerRef.current !== null) {
        window.clearInterval(animTimerRef.current);
      }
    };
  }, []);

  if (!isOpen) return null;

  const appName = getFormattedAppName(siteName, mode);
  const iconDataUrl = getAppIconSvgDataUrl(mode);
  const isAdmin = mode === 'admin';

  const startProgressAnimation = () => {
    setPhase('installing');
    setProgress(8);
    if (animTimerRef.current !== null) {
      window.clearInterval(animTimerRef.current);
    }

    let pct = 8;
    animTimerRef.current = window.setInterval(() => {
      pct += pct < 45 ? 11 : pct < 82 ? 7 : 6;
      if (pct >= 100) {
        pct = 100;
        setProgress(100);
        if (animTimerRef.current !== null) {
          window.clearInterval(animTimerRef.current);
          animTimerRef.current = null;
        }
        triggerHaptic(15);
        setPhase('installed');
      } else {
        setProgress(pct);
      }
    }, 95);
  };

  const handleInstallClick = async () => {
    triggerHaptic(10);

    if (mode === 'student') {
      void requestNotificationPermissionOnce();
    }

    let readyToPrompt = canInstall;

    // Smart 1-Click Install: if browser prompt hasn't fired yet, wait up to 1500ms for `pwa-prompt-ready`
    if (!readyToPrompt && !isIos) {
      setPhase('preparing');
      const captured = await waitForInstallPrompt(1500);
      readyToPrompt = Boolean(captured);
    }

    if (!readyToPrompt) {
      // If Admin was entered via SPA routing without a fresh /manifest-admin.json boot,
      // perform a single clean reload to /admin?install=1 so Chrome evaluates the Admin manifest freshly.
      if (isAdmin && !isIos && !hasCompletedAdminInstallReload()) {
        triggerAdminInstallReloadHandshake();
        return;
      }
      setPhase('fallback');
      return;
    }

    const outcome = await triggerNativeInstall();
    if (outcome === 'accepted') {
      startProgressAnimation();
    } else if (outcome === 'dismissed') {
      setPhase('idle');
    } else if (outcome === 'unavailable') {
      if (isAdmin && !isIos && !hasCompletedAdminInstallReload()) {
        triggerAdminInstallReloadHandshake();
        return;
      }
      setPhase('fallback');
    }
  };

  const handleStartUpdate = () => {
    triggerHaptic(12);
    setPhase('updating');
    setProgress(10);
    if (animTimerRef.current !== null) {
      window.clearInterval(animTimerRef.current);
    }

    let pct = 10;
    animTimerRef.current = window.setInterval(() => {
      pct += pct < 50 ? 14 : pct < 88 ? 9 : 6;
      if (pct >= 100) {
        pct = 100;
        setProgress(100);
        if (animTimerRef.current !== null) {
          window.clearInterval(animTimerRef.current);
          animTimerRef.current = null;
        }
        triggerHaptic(15);
        void applyPwaUpdate();
      } else {
        setProgress(pct);
      }
    }, 85);
  };

  const statusLabel =
    phase === 'updating'
      ? progress < 45
        ? 'Downloading latest update...'
        : progress < 95
          ? 'Applying update safely...'
          : 'Restarting app...'
      : progress < 38
        ? 'Preparing package...'
        : progress < 96
          ? `Installing ${appName}...`
          : 'Installed Successfully!';

  return (
    <div
      className="fixed inset-0 z-[1000] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
      onClick={() => phase !== 'updating' && onClose()}
      role="dialog"
      aria-modal="true"
      aria-label={isStandalone ? `Update ${appName}` : `Install ${appName}`}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative bg-[#12151C]/95 backdrop-blur-xl border border-white/15 rounded-3xl p-6 max-w-sm w-full shadow-2xl text-white animate-scale-in"
      >
        {/* Close button */}
        <button
          type="button"
          disabled={phase === 'updating'}
          onClick={onClose}
          aria-label="Close popup"
          className="absolute top-4 right-4 w-8 h-8 rounded-full flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-40"
        >
          <X className="w-4 h-4" strokeWidth={2} />
        </button>

        {/* Top: Glowing Custom HD App Icon */}
        <div className="flex flex-col items-center text-center pt-1">
          <div className="relative">
            <div
              className={`absolute -inset-2 rounded-3xl blur-xl opacity-45 pointer-events-none ${
                isAdmin ? 'bg-amber-400/50' : 'bg-blue-500/60'
              }`}
            />
            <img
              src={iconDataUrl}
              alt={appName}
              className="relative w-16 h-16 rounded-2xl shadow-lg border border-white/15 object-cover bg-[#0B0D12]"
            />
          </div>

          <h2 className="mt-4 text-[18px] font-bold tracking-tight text-white leading-snug">
            {isStandalone ? `Update ${appName}` : appName}
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            {isStandalone
              ? 'Offline notes, audio & login stay 100% safe'
              : isAdmin
                ? 'Dedicated Admin Control Center'
                : 'Fast, lightweight native learning app'}
          </p>

          {!isStandalone && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5 text-[11px] font-medium text-slate-300">
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.06] border border-white/10 tabular-nums">
                <Zap className="w-3 h-3 text-cyan-400" strokeWidth={2} />
                ~2 MB
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.06] border border-white/10">
                <WifiOff className="w-3 h-3 text-emerald-400" strokeWidth={2} />
                Offline Ready
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white/[0.06] border border-white/10">
                <Sparkles className="w-3 h-3 text-amber-400" strokeWidth={2} />
                Native 60fps
              </span>
            </div>
          )}
        </div>

        {/* Action / Progress / Update Body */}
        <div className="mt-6">
          {/* BROWSER MODE: INSTALL FLOW */}
          {phase === 'idle' && (
            <button
              type="button"
              onClick={() => void handleInstallClick()}
              className={`w-full h-12 rounded-2xl font-semibold text-sm text-white flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer shadow-lg ${
                isAdmin
                  ? 'bg-gradient-to-r from-indigo-600 via-indigo-500 to-amber-500 hover:brightness-110'
                  : 'bg-gradient-to-r from-blue-600 via-blue-500 to-cyan-500 hover:brightness-110'
              }`}
            >
              <Download className="w-4 h-4" strokeWidth={2.2} />
              <span>Install Now</span>
            </button>
          )}

          {phase === 'preparing' && (
            <div className="w-full h-12 rounded-2xl bg-white/[0.08] border border-white/12 text-slate-100 text-sm font-semibold flex items-center justify-center gap-2.5">
              <Loader2 className="w-4 h-4 text-cyan-400 animate-spin" strokeWidth={2.2} />
              <span>Preparing install...</span>
            </div>
          )}

          {(phase === 'installing' || phase === 'updating') && (
            <div className="space-y-2.5 py-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-200 truncate pr-2">{statusLabel}</span>
                <span className="font-bold text-cyan-400 tabular-nums shrink-0">{progress}%</span>
              </div>
              <div className="h-2.5 w-full rounded-full bg-white/10 overflow-hidden p-[1px]">
                <div
                  className={`h-full rounded-full transition-all duration-150 ease-out ${
                    isAdmin
                      ? 'bg-gradient-to-r from-indigo-400 via-amber-400 to-yellow-300 shadow-[0_0_12px_rgba(251,191,36,0.75)]'
                      : 'bg-gradient-to-r from-blue-500 via-cyan-400 to-sky-300 shadow-[0_0_12px_rgba(56,189,248,0.8)]'
                  }`}
                  style={{ width: `${progress}%` }}
                />
              </div>
              <p className="text-[11px] text-center text-slate-400">
                {phase === 'updating'
                  ? 'Refreshing app shell while keeping your downloaded notes safe...'
                  : 'Setting up home screen icon & offline engine...'}
              </p>
            </div>
          )}

          {phase === 'installed' && (
            <div className="space-y-4">
              <div className="rounded-2xl bg-emerald-500/12 border border-emerald-500/25 px-4 py-3 flex items-center gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" strokeWidth={2} />
                <div className="min-w-0">
                  <p className="text-xs font-bold text-emerald-300">Installed Successfully!</p>
                  <p className="text-[11px] text-slate-300/85 mt-0.5">
                    {appName} is ready on your home screen.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="w-full h-11 rounded-2xl bg-white text-[#0B0D12] hover:bg-slate-100 text-sm font-bold active:scale-[0.98] transition-all cursor-pointer"
              >
                Open / Done
              </button>
            </div>
          )}

          {/* STANDALONE PWA MODE: UPDATE APP FLOW */}
          {phase === 'checking_update' && (
            <div className="rounded-2xl bg-white/[0.05] border border-white/10 px-4 py-5 flex flex-col items-center gap-2.5 text-center">
              <Loader2 className="w-6 h-6 text-cyan-400 animate-spin" strokeWidth={2} />
              <p className="text-sm font-semibold text-slate-100">Checking for updates...</p>
              <p className="text-[11px] text-slate-400">Verifying latest app build</p>
            </div>
          )}

          {phase === 'update_available' && (
            <div className="space-y-4">
              <div className="rounded-2xl bg-blue-500/12 border border-blue-400/30 px-4 py-3 flex items-center gap-3">
                <RefreshCw className="w-5 h-5 text-cyan-400 shrink-0" strokeWidth={2} />
                <div className="min-w-0 text-left">
                  <p className="text-xs font-bold text-cyan-300">New Update Ready!</p>
                  <p className="text-[11px] text-slate-300/85 mt-0.5">
                    Update now for the latest improvements and fixes.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleStartUpdate}
                className={`w-full h-12 rounded-2xl font-semibold text-sm text-white flex items-center justify-center gap-2 active:scale-[0.98] transition-all cursor-pointer shadow-lg ${
                  isAdmin
                    ? 'bg-gradient-to-r from-indigo-600 via-indigo-500 to-amber-500 hover:brightness-110'
                    : 'bg-gradient-to-r from-blue-600 via-blue-500 to-cyan-500 hover:brightness-110'
                }`}
              >
                <RefreshCw className="w-4 h-4" strokeWidth={2.2} />
                <span>Update Now</span>
              </button>
            </div>
          )}

          {phase === 'up_to_date' && (
            <div className="space-y-3.5">
              <div className="rounded-2xl bg-emerald-500/12 border border-emerald-500/25 px-4 py-3.5 flex items-center gap-3">
                <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" strokeWidth={2} />
                <div className="min-w-0 text-left">
                  <p className="text-xs font-bold text-emerald-300">
                    ✓ You are on the latest version!
                  </p>
                  <p className="text-[11px] text-slate-300/85 mt-0.5">
                    {appName} is fully up to date.
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleStartUpdate}
                  className="flex-1 h-11 rounded-2xl bg-white/10 hover:bg-white/15 text-slate-200 text-xs font-semibold flex items-center justify-center gap-1.5 active:scale-[0.98] transition-all cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" strokeWidth={2} />
                  <span>Refresh App</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="flex-1 h-11 rounded-2xl bg-white text-[#0B0D12] hover:bg-slate-100 text-sm font-bold active:scale-[0.98] transition-all cursor-pointer"
                >
                  Done
                </button>
              </div>
            </div>
          )}

          {phase === 'update_offline' && (
            <div className="space-y-3.5">
              <div className="rounded-2xl bg-amber-500/12 border border-amber-500/25 px-4 py-3 flex items-center gap-3">
                <WifiOff className="w-5 h-5 text-amber-400 shrink-0" strokeWidth={2} />
                <div className="min-w-0 text-left">
                  <p className="text-xs font-bold text-amber-300">You&apos;re Offline</p>
                  <p className="text-[11px] text-slate-300/85 mt-0.5">
                    Connect to the internet to check for app updates.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="w-full h-11 rounded-2xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold active:scale-[0.98] transition-all cursor-pointer"
              >
                Got it
              </button>
            </div>
          )}

          {phase === 'fallback' && (
            <div className="space-y-3.5">
              <div className="rounded-2xl bg-white/[0.05] border border-white/10 p-3.5 space-y-2.5 text-left">
                <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
                  <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0" strokeWidth={2} />
                  <span>{isIos ? 'Install on iPhone / iPad' : 'Quick 2-Step Install'}</span>
                </div>

                {isIos ? (
                  <ol className="space-y-2 text-xs text-slate-300 leading-relaxed">
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-blue-500/20 text-blue-300 text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                        1
                      </span>
                      <span className="inline-flex items-center flex-wrap gap-1">
                        Tap the <strong className="text-white">Share</strong> button (
                        <Share className="w-3.5 h-3.5 text-cyan-400 inline" strokeWidth={2} />)
                        below
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-blue-500/20 text-blue-300 text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                        2
                      </span>
                      <span>
                        Tap <strong className="text-white">&quot;Add to Home Screen&quot;</strong>
                      </span>
                    </li>
                  </ol>
                ) : (
                  <ol className="space-y-2 text-xs text-slate-300 leading-relaxed">
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-blue-500/20 text-blue-300 text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                        1
                      </span>
                      <span className="inline-flex items-center flex-wrap gap-1">
                        Tap the top-right{' '}
                        <MoreVertical
                          className="w-3.5 h-3.5 text-cyan-400 inline"
                          strokeWidth={2.2}
                        />{' '}
                        menu in your browser
                      </span>
                    </li>
                    <li className="flex items-start gap-2">
                      <span className="w-5 h-5 rounded-full bg-blue-500/20 text-blue-300 text-[11px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                        2
                      </span>
                      <span>
                        Tap <strong className="text-white">&quot;Install app&quot;</strong> or{' '}
                        <strong className="text-white">&quot;Add to Home screen&quot;</strong>
                      </span>
                    </li>
                  </ol>
                )}
              </div>

              <button
                type="button"
                onClick={onClose}
                className="w-full h-11 rounded-2xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold active:scale-[0.98] transition-all cursor-pointer"
              >
                Got it
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
