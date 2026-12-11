import { useCallback, useEffect, useState } from 'react';
import {
  getStaticIconPath,
  renderIconToPngDataUrl,
  type PwaIconMode,
} from './pwaIcons';

/**
 * Dual-PWA Dynamic Manifest, Unified 1-Click Install & Live In-App Update Engine
 * - Enables ONE website to install as TWO completely independent standalone apps:
 *     1) Student App: "{siteName} App"  (id: "/sankalp-student-app", start_url: "/", scope: "/")
 *     2) Admin App:   "{siteName} Admin" (id: "/sankalp-admin-app", start_url: "/admin", scope: "/admin")
 * - Reads `window.__deferredInstallPrompt` captured by the ultra-early <head> script in index.html
 *   so zero `beforeinstallprompt` events are ever missed before React boots.
 * - Tracks live Service Worker updates (`hasUpdate`, `checkForPwaUpdate`, `applyPwaUpdate`)
 *   so installed standalone PWAs switch from "Install App" to "Update App" while 100% preserving
 *   IndexedDB notes, audio, chat outbox, and login state.
 */

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

declare global {
  interface Window {
    __deferredInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

const INSTALLED_KEY_PREFIX = 'sankalp_pwa_installed_v2_';
const LEGACY_INSTALLED_KEY = 'pwa_installed';

let deferredPrompt: BeforeInstallPromptEvent | null = null;
let initialized = false;
let currentManifestBlobUrl: string | null = null;
let lastManifestSignature = '';

// Live Service Worker Update State
let activeRegistration: ServiceWorkerRegistration | null = null;
let waitingWorker: ServiceWorker | null = null;
let hasUpdateFlag = false;
let isCheckingUpdateFlag = false;
let userInitiatedReload = false;

const listeners = new Set<() => void>();

function notifyListeners(): void {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // ignore subscriber errors
    }
  });
}

function readCapturedPrompt(): BeforeInstallPromptEvent | null {
  if (deferredPrompt) return deferredPrompt;
  if (typeof window !== 'undefined' && window.__deferredInstallPrompt) {
    deferredPrompt = window.__deferredInstallPrompt;
    return deferredPrompt;
  }
  return null;
}

function clearCapturedPrompt(): void {
  deferredPrompt = null;
  if (typeof window !== 'undefined') {
    window.__deferredInstallPrompt = null;
  }
}

function safeGetLocal(key: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeSetLocal(key: string, val: string): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(key, val);
    }
  } catch {
    // ignore
  }
}

export function isRunningStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const mqStandalone = window.matchMedia?.('(display-mode: standalone)').matches === true;
    const mqMinimal = window.matchMedia?.('(display-mode: minimal-ui)').matches === true;
    const iosStandalone =
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
    return mqStandalone || mqMinimal || iosStandalone;
  } catch {
    return false;
  }
}

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return (
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

export function isIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|Chrome|Android/i.test(ua);
  return isIosDevice() && isSafari;
}

export function isAndroidDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent || '');
}

export function getInstalledFlag(mode: PwaIconMode): boolean {
  if (isRunningStandalone()) return true;
  if (safeGetLocal(`${INSTALLED_KEY_PREFIX}${mode}`) === '1') return true;
  if (mode === 'student' && safeGetLocal(LEGACY_INSTALLED_KEY) === '1') return true;
  return false;
}

export function markModeInstalled(mode: PwaIconMode): void {
  safeSetLocal(`${INSTALLED_KEY_PREFIX}${mode}`, '1');
  if (mode === 'student') {
    safeSetLocal(LEGACY_INSTALLED_KEY, '1');
  }
  notifyListeners();
}

function bindRegistrationListeners(reg: ServiceWorkerRegistration): void {
  activeRegistration = reg;

  if (reg.waiting && navigator.serviceWorker.controller) {
    waitingWorker = reg.waiting;
    hasUpdateFlag = true;
    notifyListeners();
  }

  reg.addEventListener('updatefound', () => {
    const installing = reg.installing;
    if (!installing) return;
    installing.addEventListener('statechange', () => {
      if (installing.state === 'installed' && navigator.serviceWorker.controller) {
        waitingWorker = reg.waiting || installing;
        hasUpdateFlag = true;
        notifyListeners();
      }
    });
  });
}

const SW_AUTO_RELOAD_GUARD_KEY = 'sankalp_sw_controller_reloaded_v8';

function attachServiceWorkerUpdateTracker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

  const hadInitialController = Boolean(navigator.serviceWorker.controller);

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (userInitiatedReload) {
      userInitiatedReload = false;
      window.location.reload();
      return;
    }
    if (!hadInitialController) return;
    try {
      if (window.sessionStorage.getItem(SW_AUTO_RELOAD_GUARD_KEY) === '1') {
        return;
      }
      window.sessionStorage.setItem(SW_AUTO_RELOAD_GUARD_KEY, '1');
    } catch {
      // sessionStorage unavailable — avoid infinite loop by skipping auto-reload
      return;
    }
    window.location.reload();
  });

  void navigator.serviceWorker
    .getRegistration()
    .then((reg) => {
      if (reg) {
        bindRegistrationListeners(reg);
      } else {
        return navigator.serviceWorker.ready.then((readyReg) => {
          bindRegistrationListeners(readyReg);
        });
      }
    })
    .catch(() => {
      // Non-fatal in environments without SW support
    });
}

export function initPwaManager(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  // Hydrate any prompt already captured by the ultra-early <head> script
  readCapturedPrompt();

  window.addEventListener('beforeinstallprompt', (event: Event) => {
    event.preventDefault();
    const bip = event as BeforeInstallPromptEvent;
    deferredPrompt = bip;
    window.__deferredInstallPrompt = bip;
    notifyListeners();
  });

  window.addEventListener('pwa-prompt-ready', () => {
    readCapturedPrompt();
    notifyListeners();
  });

  const handleInstalled = () => {
    const mode: PwaIconMode =
      window.location.pathname === '/admin' || window.location.pathname.startsWith('/admin/')
        ? 'admin'
        : 'student';
    clearCapturedPrompt();
    markModeInstalled(mode);
  };

  window.addEventListener('appinstalled', handleInstalled);
  window.addEventListener('pwa-installed', handleInstalled);

  attachServiceWorkerUpdateTracker();
}

export function getDeferredInstallPrompt(): BeforeInstallPromptEvent | null {
  return readCapturedPrompt();
}

/**
 * Waits up to `timeoutMs` (default 1500ms) for `beforeinstallprompt` / `pwa-prompt-ready`
 * when Chrome Android is still evaluating installability right after navigation.
 */
export function waitForInstallPrompt(
  timeoutMs = 1500
): Promise<BeforeInstallPromptEvent | null> {
  const existing = readCapturedPrompt();
  if (existing) return Promise.resolve(existing);
  if (typeof window === 'undefined' || isIosDevice()) return Promise.resolve(null);

  return new Promise((resolve) => {
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('pwa-prompt-ready', onReady);
      window.removeEventListener('beforeinstallprompt', onBip);
      window.clearTimeout(timer);
    };

    const finish = (evt: BeforeInstallPromptEvent | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(evt);
    };

    const onReady = () => {
      const prompt = readCapturedPrompt();
      if (prompt) finish(prompt);
    };

    const onBip = (event: Event) => {
      event.preventDefault();
      const bip = event as BeforeInstallPromptEvent;
      deferredPrompt = bip;
      window.__deferredInstallPrompt = bip;
      notifyListeners();
      finish(bip);
    };

    window.addEventListener('pwa-prompt-ready', onReady);
    window.addEventListener('beforeinstallprompt', onBip);

    const timer = window.setTimeout(() => {
      finish(readCapturedPrompt());
    }, timeoutMs);
  });
}

export async function triggerNativeInstall(
  mode: PwaIconMode
): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const promptEvt = readCapturedPrompt();
  if (!promptEvt) return 'unavailable';

  try {
    await promptEvt.prompt();
    const choice = await promptEvt.userChoice;
    clearCapturedPrompt();
    if (choice.outcome === 'accepted') {
      markModeInstalled(mode);
      return 'accepted';
    }
    notifyListeners();
    return 'dismissed';
  } catch {
    clearCapturedPrompt();
    notifyListeners();
    return 'unavailable';
  }
}

/**
 * Checks with the Service Worker for a newer app build.
 * Preserves 100% of IndexedDB notes/audio/outbox/auth — only inspects the SW lifecycle.
 */
export async function checkForPwaUpdate(): Promise<{
  hasUpdate: boolean;
  offline?: boolean;
}> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return { hasUpdate: hasUpdateFlag, offline: true };
  }
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return { hasUpdate: false };
  }

  isCheckingUpdateFlag = true;
  notifyListeners();

  try {
    const reg = activeRegistration || (await navigator.serviceWorker.getRegistration()) || null;
    if (!reg) {
      return { hasUpdate: false };
    }
    if (!activeRegistration) {
      bindRegistrationListeners(reg);
    }

    if (reg.waiting) {
      waitingWorker = reg.waiting;
      hasUpdateFlag = true;
      return { hasUpdate: true };
    }

    await reg.update();

    const candidate = reg.installing || reg.waiting;
    if (candidate) {
      if (candidate.state === 'installed') {
        waitingWorker = reg.waiting || candidate;
        hasUpdateFlag = true;
        return { hasUpdate: true };
      }

      const becameInstalled = await new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (val: boolean) => {
          if (settled) return;
          settled = true;
          resolve(val);
        };
        const timer = window.setTimeout(() => finish(Boolean(reg.waiting)), 4000);
        candidate.addEventListener('statechange', () => {
          if (candidate.state === 'installed' || candidate.state === 'activated') {
            window.clearTimeout(timer);
            finish(true);
          } else if (candidate.state === 'redundant') {
            window.clearTimeout(timer);
            finish(false);
          }
        });
      });

      if (becameInstalled) {
        waitingWorker = reg.waiting || candidate;
        hasUpdateFlag = true;
        return { hasUpdate: true };
      }
    }

    return { hasUpdate: hasUpdateFlag };
  } catch {
    return { hasUpdate: hasUpdateFlag };
  } finally {
    isCheckingUpdateFlag = false;
    notifyListeners();
  }
}

/**
 * Applies a pending PWA update cleanly:
 *  - Clears ONLY stale app-shell/runtime CacheStorage entries (`sankalp-shell-*`, `sankalp-runtime-*`)
 *  - NEVER touches IndexedDB (`downloaded_notes`, audio blobs, chat cache, chat outbox) or `localStorage` auth!
 *  - Activates the waiting Service Worker via `SKIP_WAITING` and reloads cleanly.
 */
export async function applyPwaUpdate(): Promise<void> {
  if (typeof window === 'undefined') return;

  try {
    if ('caches' in window) {
      const names = await caches.keys();
      await Promise.all(
        names
          .filter(
            (name) =>
              name.startsWith('sankalp-shell-') || name.startsWith('sankalp-runtime-')
          )
          .map((name) => caches.delete(name))
      );
    }
  } catch {
    // non-fatal cache cleanup
  }

  userInitiatedReload = true;

  try {
    const reg = activeRegistration || (await navigator.serviceWorker?.getRegistration());
    const targetWaiting = waitingWorker || reg?.waiting || null;
    if (targetWaiting) {
      targetWaiting.postMessage({ type: 'SKIP_WAITING' });
      window.setTimeout(() => {
        if (userInitiatedReload) {
          userInitiatedReload = false;
          window.location.reload();
        }
      }, 1200);
      return;
    }
  } catch {
    // fall through to clean reload
  }

  userInitiatedReload = false;
  window.location.reload();
}

export function getFormattedAppName(siteName: string | undefined, mode: PwaIconMode): string {
  const cleanName = (siteName || 'Sankalp Coaching').trim() || 'Sankalp Coaching';
  return mode === 'admin' ? `${cleanName} Admin` : `${cleanName} App`;
}

function upsertHeadLink(rel: string, attrs: Record<string, string>): HTMLLinkElement {
  let link = document.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
  if (!link) {
    link = document.createElement('link');
    link.rel = rel;
    document.head.appendChild(link);
  }
  for (const [k, v] of Object.entries(attrs)) {
    link.setAttribute(k, v);
  }
  return link;
}

function upsertMetaTag(name: string, content: string): void {
  let meta = document.querySelector<HTMLMetaElement>(`meta[name="${name}"]`);
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = name;
    document.head.appendChild(meta);
  }
  meta.content = content;
}

const ADMIN_RELOAD_HANDSHAKE_KEY = 'sankalp_admin_install_reloaded_v1';

export function hasCompletedAdminInstallReload(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    return window.sessionStorage.getItem(ADMIN_RELOAD_HANDSHAKE_KEY) === '1';
  } catch {
    return false;
  }
}

export function markAdminInstallReloadHandled(): void {
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem(ADMIN_RELOAD_HANDSHAKE_KEY, '1');
    }
  } catch {
    // ignore
  }
}

/**
 * Triggers a clean full-page load on `/admin?install=1` so Chrome Android freshly evaluates
 * `/manifest-admin.json` (`id: "/sankalp-admin-app"`) and fires `beforeinstallprompt` as a
 * SECOND completely independent app alongside the Student App on the same phone.
 */
export function triggerAdminInstallReloadHandshake(): void {
  if (typeof window === 'undefined') return;
  markAdminInstallReloadHandled();
  window.location.href = '/admin?install=1';
}

/**
 * Syncs Dual-PWA manifest link, favicon, apple-touch-icon, and document title for
 * Student (`{siteName} App`, `/manifest.json`, id: `/sankalp-student-app`) or
 * Admin (`{siteName} Admin`, `/manifest-admin.json`, id: `/sankalp-admin-app`).
 * Always keeps `<link rel="manifest">` pointing to the static HTTPS manifest file
 * (never a `blob:` URL) so Chrome Android WebAPK installation remains 100% reliable.
 */
export async function syncDynamicManifest(
  siteName: string | undefined,
  mode: PwaIconMode
): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  const cleanName = (siteName || 'Sankalp Coaching').trim() || 'Sankalp Coaching';
  const appName = getFormattedAppName(cleanName, mode);
  const signature = `${mode}::${cleanName}`;

  document.title = mode === 'admin' ? `${cleanName} Admin` : cleanName;
  upsertMetaTag('apple-mobile-web-app-title', appName);

  // Always point to static HTTPS manifest file so Chrome Android mints two independent WebAPKs
  const targetManifestHref = mode === 'admin' ? '/manifest-admin.json' : '/manifest.json';
  const existingManifest = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
  if (!existingManifest || existingManifest.getAttribute('href') !== targetManifestHref) {
    upsertHeadLink('manifest', { href: targetManifestHref });
  }

  const staticSvgIcon = getStaticIconPath(mode);
  const svgIconLink = document.querySelector<HTMLLinkElement>(
    'link[rel="icon"][type="image/svg+xml"]'
  );
  if (svgIconLink) {
    svgIconLink.href = staticSvgIcon;
  } else {
    upsertHeadLink('icon', { type: 'image/svg+xml', href: staticSvgIcon });
  }

  const staticPng192 = mode === 'admin' ? '/icons/admin-192.png' : '/icons/student-192.png';
  const pngIconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"][type="image/png"]');
  if (pngIconLink && pngIconLink.getAttribute('href') !== staticPng192) {
    pngIconLink.href = staticPng192;
  }

  if (signature === lastManifestSignature) {
    return;
  }
  lastManifestSignature = signature;

  if (currentManifestBlobUrl) {
    try {
      URL.revokeObjectURL(currentManifestBlobUrl);
    } catch {
      // ignore
    }
    currentManifestBlobUrl = null;
  }

  try {
    const png180 = await renderIconToPngDataUrl(mode, 180);
    if (png180.startsWith('data:image/png')) {
      upsertHeadLink('apple-touch-icon', { sizes: '180x180', href: png180 });
    }
  } catch {
    // non-fatal
  }
}

export function usePwaInstall(mode: PwaIconMode) {
  const [, setTick] = useState(0);

  useEffect(() => {
    initPwaManager();
    const bump = () => setTick((t) => t + 1);
    listeners.add(bump);

    const mq = window.matchMedia?.('(display-mode: standalone)');
    if (mq && typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', bump);
    }
    return () => {
      listeners.delete(bump);
      if (mq && typeof mq.removeEventListener === 'function') {
        mq.removeEventListener('change', bump);
      }
    };
  }, [mode]);

  const isStandalone = isRunningStandalone();
  const isInstalled = getInstalledFlag(mode);
  const canInstall = Boolean(readCapturedPrompt()) && !isStandalone;

  const triggerInstall = useCallback(async () => {
    return triggerNativeInstall(mode);
  }, [mode]);

  return {
    canInstall,
    isStandalone,
    isInstalled,
    hasUpdate: hasUpdateFlag,
    isCheckingUpdate: isCheckingUpdateFlag,
    isIos: isIosDevice(),
    isIosSafari: isIosSafari(),
    isAndroid: isAndroidDevice(),
    triggerNativeInstall: triggerInstall,
    waitForInstallPrompt,
    checkForPwaUpdate,
    applyPwaUpdate,
  };
}
