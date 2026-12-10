/**
 * Subtle Native Android Haptic Feedback Utility (Zero-Crash, Zero-Latency)
 * Used on Bottom-Tab switches, Chat Send, Test option tap, Diagram Play/Pause, and Install completion.
 */

export function triggerHaptic(pattern: number | number[] = 10): void {
  if (typeof navigator === 'undefined') return;
  try {
    if (typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // Silently ignore browsers/iOS where vibrate is unsupported or blocked
  }
}
