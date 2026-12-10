import { useEffect, useRef } from 'react';

/**
 * Native Android Hardware Back-Button Stack Manager
 * - Pushes a lightweight history state whenever a modal, drawer, lightbox, or diagram player opens.
 * - Pressing Android's hardware/gesture Back button closes ONLY the topmost active overlay
 *   instead of abruptly exiting the standalone PWA.
 * - Closing programmatically (via X button or backdrop) cleanly cleans up its history entry
 *   without triggering other overlays.
 * - Includes a global File Picker / Camera Guard so opening Android's native gallery or camera
 *   picker NEVER falsely triggers modal dismissal via stray popstate/focus events.
 */

interface OverlayEntry {
  id: string;
  onClose: () => void;
}

const overlayStack: OverlayEntry[] = [];
let listenerAttached = false;
let suppressNextPopCount = 0;

// Global guard protecting open modals during native OS file picker / camera sessions
let filePickerGuardUntil = 0;
let filePickerFocusListenerAttached = false;

function handleWindowFocusAfterPicker(): void {
  if (filePickerGuardUntil > Date.now()) {
    // Keep a short 650ms grace window after returning from OS gallery/camera
    filePickerGuardUntil = Date.now() + 650;
  }
}

export function markFilePickerOpen(maxDurationMs = 15_000): void {
  filePickerGuardUntil = Date.now() + maxDurationMs;
  if (!filePickerFocusListenerAttached && typeof window !== 'undefined') {
    filePickerFocusListenerAttached = true;
    window.addEventListener('focus', handleWindowFocusAfterPicker, true);
  }
}

export function markFilePickerClosed(graceMs = 500): void {
  filePickerGuardUntil = Date.now() + graceMs;
}

export function isFilePickerActive(): boolean {
  return Date.now() < filePickerGuardUntil;
}

function handleWindowPopState(): void {
  if (suppressNextPopCount > 0) {
    suppressNextPopCount -= 1;
    return;
  }

  // Ignore stray popstate events emitted by mobile browsers when returning from OS file picker
  if (isFilePickerActive()) {
    const topEntry = overlayStack[overlayStack.length - 1];
    if (topEntry && typeof window !== 'undefined') {
      try {
        window.history.pushState(
          { ...(window.history.state || {}), __nativeOverlayId: topEntry.id },
          '',
          window.location.href
        );
      } catch {
        // ignore restricted history environments
      }
    }
    return;
  }

  const top = overlayStack.pop();
  if (top) {
    try {
      top.onClose();
    } catch {
      // ignore close handler errors
    }
  }
}

function ensurePopStateListener(): void {
  if (listenerAttached || typeof window === 'undefined') return;
  listenerAttached = true;
  window.addEventListener('popstate', handleWindowPopState);
}

/**
 * Registers an overlay/modal with the Android hardware back-button stack while `isOpen` is true.
 */
export function useNativeBackHandler(
  isOpen: boolean,
  onClose: () => void,
  overlayKey: string
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    ensurePopStateListener();

    const id = `${overlayKey}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const entry: OverlayEntry = {
      id,
      onClose: () => onCloseRef.current(),
    };

    overlayStack.push(entry);

    try {
      window.history.pushState(
        { ...(window.history.state || {}), __nativeOverlayId: id },
        '',
        window.location.href
      );
    } catch {
      // Ignore restricted history environments
    }

    return () => {
      const idx = overlayStack.findIndex((item) => item.id === id);
      if (idx !== -1) {
        // Overlay was closed programmatically (not via hardware back button)
        overlayStack.splice(idx, 1);
        try {
          if (
            window.history.state &&
            (window.history.state as { __nativeOverlayId?: string }).__nativeOverlayId === id
          ) {
            suppressNextPopCount += 1;
            window.history.back();
          }
        } catch {
          // ignore
        }
      }
    };
  }, [isOpen, overlayKey]);
}
