import React, { useEffect, useRef, useState } from 'react';
import { Wifi, WifiOff } from 'lucide-react';
import { subscribeGlobalToast } from '../lib/offlineAction';
import { attachOutboxServiceWorkerListener, flushChatOutbox } from '../lib/offlineOutbox';

/**
 * SINGLE Sleek Top Floating Network Status Pill (WhatsApp / Telegram style)
 * - Positioned at `top: calc(env(safe-area-inset-top) + 8px)`, `z-[9999]`, `pointer-events-none`.
 * - Offline: Compact frosted dark pill with pulsing rose dot (`Offline Mode`).
 * - Back Online: Brief emerald pill (`Back Online`) that auto-hides after 2.5s while flushing
 *   queued offline chat messages automatically.
 * - Also displays crisp global offline-action feedback toasts (`No internet connection...`)
 *   when a user attempts a live mutation offline.
 */
export const NetworkStatusBar: React.FC = () => {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [showBackOnline, setShowBackOnline] = useState(false);
  const [actionToast, setActionToast] = useState<string | null>(null);

  const onlineTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    attachOutboxServiceWorkerListener();

    const handleOffline = () => {
      if (onlineTimerRef.current !== null) {
        window.clearTimeout(onlineTimerRef.current);
        onlineTimerRef.current = null;
      }
      setIsOnline(false);
      setShowBackOnline(false);
    };

    const handleOnline = () => {
      setIsOnline(true);
      setShowBackOnline(true);
      void flushChatOutbox();

      if (onlineTimerRef.current !== null) {
        window.clearTimeout(onlineTimerRef.current);
      }
      onlineTimerRef.current = window.setTimeout(() => {
        setShowBackOnline(false);
        onlineTimerRef.current = null;
      }, 2500);
    };

    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    if (navigator.onLine) {
      void flushChatOutbox();
    }

    const unsubToast = subscribeGlobalToast((msg) => {
      setActionToast(msg);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      toastTimerRef.current = window.setTimeout(() => {
        setActionToast(null);
        toastTimerRef.current = null;
      }, 3000);
    });

    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
      unsubToast();
      if (onlineTimerRef.current !== null) window.clearTimeout(onlineTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showPill = !isOnline || showBackOnline || Boolean(actionToast);
  if (!showPill) return null;

  return (
    <div
      style={{ top: 'calc(env(safe-area-inset-top, 0px) + 8px)' }}
      className="fixed inset-x-0 z-[9999] flex flex-col items-center gap-1.5 px-3 pointer-events-none"
      role="status"
      aria-live="polite"
    >
      {(!isOnline || showBackOnline) && (
        <div
          className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full backdrop-blur-md shadow-lg border text-[12px] font-semibold tracking-tight transition-all duration-300 animate-fade-in ${
            !isOnline
              ? 'bg-[#121622]/90 border-rose-500/35 text-rose-100'
              : 'bg-emerald-950/90 border-emerald-400/35 text-emerald-100'
          }`}
        >
          {!isOnline ? (
            <>
              <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse shrink-0" />
              <WifiOff className="w-3.5 h-3.5 text-rose-400 shrink-0" strokeWidth={2} />
              <span>Offline Mode</span>
            </>
          ) : (
            <>
              <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" />
              <Wifi className="w-3.5 h-3.5 text-emerald-400 shrink-0" strokeWidth={2} />
              <span>Back Online</span>
            </>
          )}
        </div>
      )}

      {actionToast && (
        <div className="max-w-[92vw] sm:max-w-md px-3.5 py-2 rounded-full bg-[#121826]/95 border border-white/15 backdrop-blur-md shadow-xl text-white text-[12px] font-medium text-center animate-fade-in">
          {actionToast}
        </div>
      )}
    </div>
  );
};
