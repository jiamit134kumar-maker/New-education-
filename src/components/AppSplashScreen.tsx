import React, { useEffect, useState } from 'react';
import { getAppIconSvgDataUrl, type PwaIconMode } from '../lib/pwaIcons';
import { isRunningStandalone } from '../lib/pwaManager';

interface AppSplashScreenProps {
  mode: PwaIconMode;
  siteName?: string;
}

const SPLASH_SHOWN_SESSION_KEY = 'sankalp_splash_shown_v1';

/**
 * 0.55s Branded Dark Splash Screen for Standalone PWA Cold Start
 * - Eliminates any white browser flash with deep obsidian (#0B0D12) backdrop.
 * - Shows custom built-in Student or Admin HD logo + coaching site name and fades out at 60fps.
 */
export const AppSplashScreen: React.FC<AppSplashScreenProps> = ({ mode, siteName }) => {
  const [mounted, setMounted] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    if (!isRunningStandalone()) return false;
    try {
      if (window.sessionStorage.getItem(SPLASH_SHOWN_SESSION_KEY) === '1') {
        return false;
      }
      window.sessionStorage.setItem(SPLASH_SHOWN_SESSION_KEY, '1');
      return true;
    } catch {
      return false;
    }
  });
  const [fadingOut, setFadingOut] = useState(false);

  useEffect(() => {
    if (!mounted) return;
    const fadeTimer = window.setTimeout(() => {
      setFadingOut(true);
    }, 420);
    const unmountTimer = window.setTimeout(() => {
      setMounted(false);
    }, 680);
    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(unmountTimer);
    };
  }, [mounted]);

  if (!mounted) return null;

  const cleanName = (siteName || 'Sankalp Coaching').trim() || 'Sankalp Coaching';
  const iconDataUrl = getAppIconSvgDataUrl(mode);

  return (
    <div
      aria-hidden="true"
      className={`fixed inset-0 z-[2000] bg-[#0B0D12] flex flex-col items-center justify-center px-6 transition-opacity duration-250 ease-out ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <div className="relative flex flex-col items-center">
        <div
          className={`absolute -inset-6 rounded-full blur-2xl opacity-35 pointer-events-none ${
            mode === 'admin' ? 'bg-amber-400/45' : 'bg-blue-500/55'
          }`}
        />
        <img
          src={iconDataUrl}
          alt=""
          className="relative w-20 h-20 rounded-[22px] shadow-2xl border border-white/10"
        />
        <p className="relative mt-4 text-[17px] font-bold tracking-tight text-white">
          {mode === 'admin' ? `${cleanName} Admin` : cleanName}
        </p>
      </div>
    </div>
  );
};
