/**
 * Level-1 Zero-Server Mobile Status-Bar Notifications
 * - ₹0 cost, 0 Cloud Functions, 0 extra Firestore reads.
 * - Piggybacks directly on existing live RTDB/Firestore listeners.
 * - Uses ServiceWorkerRegistration.showNotification() with tag deduplication and
 *   click-to-open deep links (`/?tab=chat`, `/?tab=home`, `/?tab=test`).
 */

export type StudentNotifKind = 'chat' | 'class_note' | 'test';

export interface StudentNotifPayload {
  kind: StudentNotifKind;
  title: string;
  body: string;
  tag: string;
  route: '/?tab=chat' | '/?tab=home' | '/?tab=test';
}

const PROMPTED_KEY = 'sankalp_notif_prompted_v1';
const OPT_IN_DISMISSED_KEY = 'sankalp_notif_optin_dismissed_v1';
const SEEN_SESSION_KEY = 'sankalp_notif_seen_tags_v1';

const seenTagsMemory = new Set<string>();

function loadSeenTags(): Set<string> {
  if (seenTagsMemory.size > 0 || typeof window === 'undefined') return seenTagsMemory;
  try {
    const raw = window.sessionStorage.getItem(SEEN_SESSION_KEY);
    if (raw) {
      const arr = JSON.parse(raw) as string[];
      if (Array.isArray(arr)) {
        arr.forEach((t) => seenTagsMemory.add(t));
      }
    }
  } catch {
    // ignore
  }
  return seenTagsMemory;
}

function markTagSeen(tag: string): void {
  seenTagsMemory.add(tag);
  if (typeof window === 'undefined') return;
  try {
    const arr = Array.from(seenTagsMemory).slice(-80);
    window.sessionStorage.setItem(SEEN_SESSION_KEY, JSON.stringify(arr));
  } catch {
    // ignore
  }
}

export function isNotificationSupported(): boolean {
  return typeof window !== 'undefined' && 'Notification' in window;
}

export function getNotificationPermission(): NotificationPermission | 'unsupported' {
  if (!isNotificationSupported()) return 'unsupported';
  return Notification.permission;
}

/**
 * Politely requests notification permission ONCE (only right after Install tap or opt-in accept).
 */
export async function requestNotificationPermissionOnce(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (!isNotificationSupported()) return 'unsupported';
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }

  try {
    if (window.localStorage.getItem(PROMPTED_KEY) === '1') {
      return Notification.permission;
    }
    window.localStorage.setItem(PROMPTED_KEY, '1');
  } catch {
    // ignore storage failures
  }

  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

/**
 * Direct user-initiated notification permission request (used by the Setting -> Notifications toggle).
 */
export async function requestNotificationPermissionDirect(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (!isNotificationSupported()) return 'unsupported';
  if (Notification.permission === 'granted' || Notification.permission === 'denied') {
    return Notification.permission;
  }
  try {
    window.localStorage.setItem(PROMPTED_KEY, '1');
  } catch {
    // ignore
  }
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function shouldShowStandaloneNotifOptIn(): boolean {
  if (!isNotificationSupported()) return false;
  if (Notification.permission !== 'default') return false;
  try {
    if (window.localStorage.getItem(PROMPTED_KEY) === '1') return false;
    if (window.localStorage.getItem(OPT_IN_DISMISSED_KEY) === '1') return false;
  } catch {
    return false;
  }
  return true;
}

export function dismissStandaloneNotifOptIn(): void {
  try {
    window.localStorage.setItem(OPT_IN_DISMISSED_KEY, '1');
  } catch {
    // ignore
  }
}

/**
 * Fires a crisp native mobile status-bar notification via the active Service Worker.
 * Silently deduplicates by `tag` so rapid syncs never spam the student's phone.
 */
export async function showStudentStatusBarNotification(
  payload: StudentNotifPayload
): Promise<boolean> {
  if (!isNotificationSupported()) return false;
  if (Notification.permission !== 'granted') return false;

  const seen = loadSeenTags();
  if (seen.has(payload.tag)) return false;
  markTagSeen(payload.tag);

  const options: NotificationOptions = {
    body: payload.body.slice(0, 140),
    icon: '/icon-student.svg',
    badge: '/pwa-192x192.png',
    tag: payload.tag,
    data: {
      url: payload.route,
      kind: payload.kind,
    },
  };

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.ready;
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(payload.title, options);
        return true;
      }
    }
  } catch {
    // Fall back to direct Notification constructor
  }

  try {
    const n = new Notification(payload.title, options);
    n.onclick = () => {
      window.focus();
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}
