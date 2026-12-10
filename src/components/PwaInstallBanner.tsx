import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Share, X } from 'lucide-react';
import { getAppIconSvgDataUrl } from '../lib/pwaIcons';
import {
  getFormattedAppName,
  isIosSafari,
  isRunningStandalone,
  usePwaInstall,
} from '../lib/pwaManager';
import { triggerHaptic } from '../lib/haptics';
import { requestNotificationPermissionOnce } from '../lib/pwaNotifications';

const PWA_BANNER_SHOWN_KEY = 'pwa_banner_shown';
const AUTO_DISMISS_MS = 10_000;
const IOS_TIP_DISMISS_MS = 8_000;

function safeGetSession(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSetSession(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch {
    // ignore storage errors
  }
}

interface PwaInstallBannerProps {
  siteName?: string;
}

export const PwaInstallBanner: React.FC<PwaInstallBannerProps> = ({ siteName }) => {
  const { canInstall, isInstalled, isStandalone, triggerNativeInstall } = usePwaInstall('student');

  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);
  const [iosTipExpanded, setIosTipExpanded] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [barCycleKey, setBarCycleKey] = useState(0);
  const [barDurationMs, setBarDurationMs] = useState(AUTO_DISMISS_MS);
  const [barStarted, setBarStarted] = useState(false);

  const dismissTimerRef = useRef<number | null>(null);
  const exitTimerRef = useRef<number | null>(null);
  const rafRef = useRef<number | null>(null);

  const clearTimers = useCallback(() => {
    if (dismissTimerRef.current !== null) {
      window.clearTimeout(dismissTimerRef.current);
      dismissTimerRef.current = null;
    }
    if (exitTimerRef.current !== null) {
      window.clearTimeout(exitTimerRef.current);
      exitTimerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const dismissBanner = useCallback(() => {
    clearTimers();
    setVisible(false);
    exitTimerRef.current = window.setTimeout(() => {
      setMounted(false);
      exitTimerRef.current = null;
    }, 320);
  }, [clearTimers]);

  const startAutoDismissCountdown = useCallback(
    (durationMs: number) => {
      if (dismissTimerRef.current !== null) {
        window.clearTimeout(dismissTimerRef.current);
      }
      setBarDurationMs(durationMs);
      setBarStarted(false);
      setBarCycleKey((k) => k + 1);

      rafRef.current = window.requestAnimationFrame(() => {
        rafRef.current = window.requestAnimationFrame(() => {
          setBarStarted(true);
        });
      });

      dismissTimerRef.current = window.setTimeout(() => {
        dismissBanner();
      }, durationMs);
    },
    [dismissBanner]
  );

  const revealBanner = useCallback(() => {
    if (isRunningStandalone() || isInstalled) return;
    if (safeGetSession(PWA_BANNER_SHOWN_KEY) === '1') return;

    safeSetSession(PWA_BANNER_SHOWN_KEY, '1');
    setMounted(true);

    rafRef.current = window.requestAnimationFrame(() => {
      setVisible(true);
      startAutoDismissCountdown(AUTO_DISMISS_MS);
    });
  }, [isInstalled, startAutoDismissCountdown]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isStandalone || isInstalled) {
      if (mounted) dismissBanner();
      return;
    }

    if (canInstall) {
      revealBanner();
      return;
    }

    let iosDelayTimer: number | null = null;
    if (isIosSafari() && safeGetSession(PWA_BANNER_SHOWN_KEY) !== '1') {
      iosDelayTimer = window.setTimeout(() => {
        iosDelayTimer = null;
        revealBanner();
      }, 1200);
    }

    return () => {
      if (iosDelayTimer !== null) {
        window.clearTimeout(iosDelayTimer);
      }
    };
  }, [canInstall, isInstalled, isStandalone, mounted, dismissBanner, revealBanner]);

  useEffect(() => {
    return () => clearTimers();
  }, [clearTimers]);

  const handleInstallClick = async () => {
    triggerHaptic(10);
    void requestNotificationPermissionOnce();

    if (canInstall) {
      if (dismissTimerRef.current !== null) {
        window.clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
      }
      setInstalling(true);
      try {
        const outcome = await triggerNativeInstall();
        if (outcome === 'accepted') {
          triggerHaptic(15);
        }
      } finally {
        setInstalling(false);
        dismissBanner();
      }
      return;
    }

    // Mobile Safari inline 1-line guidance & extend timer by 8 seconds
    if (!iosTipExpanded) {
      setIosTipExpanded(true);
      startAutoDismissCountdown(IOS_TIP_DISMISS_MS);
    } else {
      dismissBanner();
    }
  };

  if (!mounted) return null;

  const titleText = getFormattedAppName(siteName, 'student');
  const iconDataUrl = getAppIconSvgDataUrl('student');

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed top-3 left-3 right-3 z-[999] max-w-md mx-auto pt-safe transition-all duration-300 ease-out ${
        visible
          ? 'translate-y-0 opacity-100 pointer-events-auto'
          : '-translate-y-[120%] opacity-0 pointer-events-none'
      }`}
    >
      <div className="bg-[#14171F]/95 backdrop-blur-md border border-white/15 rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-3.5 py-2.5 flex items-center gap-3">
          <img
            src={iconDataUrl}
            alt="App icon"
            className="w-9 h-9 rounded-xl shrink-0 object-cover bg-[#0B0D12] border border-white/10"
          />

          <div className="min-w-0 flex-1">
            <p className="text-[13px] font-bold text-white leading-tight truncate">
              {titleText}
            </p>
            <p className="text-[11px] text-slate-300/85 leading-snug truncate mt-0.5">
              Fast offline access &amp; smooth experience
            </p>
          </div>

          <button
            type="button"
            disabled={installing}
            onClick={() => void handleInstallClick()}
            className="px-3 py-1.5 rounded-full text-xs font-semibold bg-blue-600 hover:bg-blue-500 active:scale-95 text-white shrink-0 transition-all disabled:opacity-70 cursor-pointer"
          >
            {installing ? 'Opening...' : 'Install'}
          </button>

          <button
            type="button"
            onClick={dismissBanner}
            aria-label="Dismiss install notification"
            className="w-7 h-7 -mr-1 rounded-full flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 shrink-0 transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" strokeWidth={2} />
          </button>
        </div>

        {iosTipExpanded && (
          <div className="px-3.5 pb-2.5 pt-0.5 flex items-center gap-1.5 text-[11px] font-medium text-blue-200 border-t border-white/10">
            <Share className="w-3.5 h-3.5 text-blue-400 shrink-0" strokeWidth={2} />
            <span className="truncate">Tap Share ↑ → Add to Home Screen</span>
          </div>
        )}

        {/* Whisper-thin 2px glowing blue countdown progress bar */}
        <div className="h-[2px] w-full bg-white/10 overflow-hidden">
          <div
            key={barCycleKey}
            className="h-full bg-gradient-to-r from-blue-400 via-blue-500 to-cyan-400 shadow-[0_0_8px_rgba(59,130,246,0.9)] origin-left"
            style={{
              width: barStarted ? '0%' : '100%',
              transitionProperty: 'width',
              transitionTimingFunction: 'linear',
              transitionDuration: barStarted ? `${barDurationMs}ms` : '0ms',
            }}
          />
        </div>
      </div>
    </div>
  );
};
