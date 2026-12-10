export const DEFAULT_OFFLINE_TOAST =
  'No internet connection — please try again when online';

export class OfflineActionError extends Error {
  readonly isOfflineError = true;
  constructor(message = DEFAULT_OFFLINE_TOAST) {
    super(message);
    this.name = 'OfflineActionError';
  }
}

type ToastListener = (message: string) => void;
const toastListeners = new Set<ToastListener>();

export function showGlobalOfflineToast(message = DEFAULT_OFFLINE_TOAST): void {
  toastListeners.forEach((fn) => {
    try {
      fn(message);
    } catch {
      // ignore
    }
  });
}

export function subscribeGlobalToast(listener: ToastListener): () => void {
  toastListeners.add(listener);
  return () => {
    toastListeners.delete(listener);
  };
}

function isLikelyNetworkError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (!err) return false;
  if (err instanceof OfflineActionError) return true;
  const msg =
    typeof err === 'string'
      ? err
      : err instanceof Error
        ? `${err.name} ${err.message}`
        : String(err);
  const lower = msg.toLowerCase();
  return (
    lower.includes('network') ||
    lower.includes('offline') ||
    lower.includes('failed to fetch') ||
    lower.includes('timeout') ||
    lower.includes('unavailable') ||
    lower.includes('client is offline') ||
    lower.includes('disconnected')
  );
}

/**
 * Wraps non-queueable live mutations (Edit Profile, Edit Message, Save Settings, Submit Test)
 * with a strict 2500ms timeout race so offline clicks never hang with an infinite spinner.
 * Automatically triggers the crisp global top toast when offline or timed out.
 */
export async function runWithOfflineRetryTimeout<T>(
  action: () => Promise<T>,
  options?: {
    timeoutMs?: number;
    offlineMessage?: string;
    silentToast?: boolean;
  }
): Promise<T> {
  const timeoutMs = options?.timeoutMs ?? 2500;
  const offlineMessage = options?.offlineMessage ?? DEFAULT_OFFLINE_TOAST;

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    // Brief visual feedback (~400ms) so the tap registers cleanly, then stop spinner and toast
    await new Promise((r) => window.setTimeout(r, 400));
    if (!options?.silentToast) {
      showGlobalOfflineToast(offlineMessage);
    }
    throw new OfflineActionError(offlineMessage);
  }

  let timer: number | undefined;
  try {
    const result = await Promise.race<T>([
      action(),
      new Promise<T>((_, reject) => {
        timer = window.setTimeout(() => {
          reject(new OfflineActionError(offlineMessage));
        }, timeoutMs);
      }),
    ]);
    return result;
  } catch (err) {
    if (isLikelyNetworkError(err)) {
      if (!options?.silentToast) {
        showGlobalOfflineToast(offlineMessage);
      }
      throw err instanceof OfflineActionError ? err : new OfflineActionError(offlineMessage);
    }
    throw err;
  } finally {
    if (timer !== undefined) {
      window.clearTimeout(timer);
    }
  }
}
