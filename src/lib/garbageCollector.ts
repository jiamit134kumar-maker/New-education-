import { offlineDb } from './offlineDb';
import {
  purgeExpiredServerDiagramAudio,
  purgeLocalExpiredOrphanedProfilePhotos,
} from './cloudinary';
import { sweepStaleTempPrewarmCache } from './notePrewarmCache';

/**
 * Silent Daily Auto-Cleanup (Garbage Collector)
 * - Runs once per 24 hours on idle background thread without blocking initial paint.
 * - Cleans expired local caches:
 *     1) Replaced profile photos (>24h old) evicted from local CacheStorage
 *     2) Temporary pre-warmed subject caches (preserves downloaded_notes!)
 *     3) Cached chat messages & chat image blobs (>30 days old, LRU 50MB cap)
 *     4) Cached Studio Diagram Audio blobs (>30 days old) + server audio registry (>30d)
 *     5) Expired temporary local test caches
 * - STRICTLY PROTECTS:
 *     • `downloaded_notes` (permanently saved offline notes in Student History)
 *     • `total_score`, `activity_history`, and Top-7 leaderboard records
 *     • Auth session & student profile data
 */

const LAST_GC_KEY = 'sankalp_last_silent_gc_v2';
const GC_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

export interface GarbageCollectorSummary {
  ran: boolean;
  purgedOrphanedProfiles24h: number;
  purgedTempPrewarm: number;
  purgedDiagramAudio30d: number;
  purgedServerAudio30d: number;
  purgedExpiredTests: number;
}

/**
 * Immediately evict a replaced/deleted media URL (profile photo, banner, chat image)
 * from local browser CacheStorage and IndexedDB chat image cache so stale blobs never pile up.
 */
export async function evictCachedMediaByUrl(url: string | null | undefined): Promise<void> {
  const cleanUrl = (url || '').trim();
  if (!cleanUrl || !cleanUrl.startsWith('http')) return;

  try {
    if (typeof caches !== 'undefined') {
      const cacheNames = await caches.keys();
      await Promise.all(
        cacheNames.map(async (name) => {
          try {
            const cache = await caches.open(name);
            await cache.delete(cleanUrl, { ignoreSearch: true });
          } catch {
            // Non-fatal per-cache eviction
          }
        })
      );
    }
  } catch {
    // CacheStorage may be unavailable
  }

  try {
    await offlineDb.deleteChatImageByKey(cleanUrl);
  } catch {
    // Non-fatal IndexedDB cleanup
  }
}

export async function runSilentDailyGarbageCollector(
  force = false
): Promise<GarbageCollectorSummary> {
  const empty: GarbageCollectorSummary = {
    ran: false,
    purgedOrphanedProfiles24h: 0,
    purgedTempPrewarm: 0,
    purgedDiagramAudio30d: 0,
    purgedServerAudio30d: 0,
    purgedExpiredTests: 0,
  };

  if (typeof window === 'undefined') return empty;

  try {
    const lastRun = Number(window.localStorage.getItem(LAST_GC_KEY) || '0');
    if (!force && lastRun > 0 && Date.now() - lastRun < GC_INTERVAL_MS) {
      return empty;
    }
    window.localStorage.setItem(LAST_GC_KEY, String(Date.now()));
  } catch {
    // Proceed even if localStorage is restricted
  }

  let purgedOrphanedProfiles24h = 0;
  let purgedTempPrewarm = 0;
  let purgedDiagramAudio30d = 0;
  let purgedServerAudio30d = 0;
  let purgedExpiredTests = 0;

  try {
    // 1. 24-Hour Replaced Profile Photos local cache eviction
    purgedOrphanedProfiles24h = await purgeLocalExpiredOrphanedProfilePhotos().catch(() => 0);

    // 2. Temporary Pre-Warm Subject Media Sweep (preserves downloaded_notes!)
    await sweepStaleTempPrewarmCache()
      .then(() => {
        purgedTempPrewarm = 1;
      })
      .catch(() => {});

    // 3. 30-Day Chat Image Blobs & LRU 50MB cap + 30-Day Studio Diagram Audio Blobs
    await offlineDb.runChatLruCleanup().catch(() => {});
    purgedDiagramAudio30d = await offlineDb.purgeExpiredDiagramAudioCache().catch(() => 0);
    purgedExpiredTests = await offlineDb.purgeExpiredLocalTests().catch(() => 0);

    // 4. 30-Day Server Diagram Audio Registry Sweep (Admin/online only, non-fatal)
    if (typeof navigator === 'undefined' || navigator.onLine) {
      purgedServerAudio30d = await purgeExpiredServerDiagramAudio().catch(() => 0);
    }
  } catch {
    // Silent non-fatal garbage collector
  }

  return {
    ran: true,
    purgedOrphanedProfiles24h,
    purgedTempPrewarm,
    purgedDiagramAudio30d,
    purgedServerAudio30d,
    purgedExpiredTests,
  };
}

export function scheduleSilentDailyGarbageCollector(): () => void {
  if (typeof window === 'undefined') return () => {};
  let cancelled = false;

  const timer = window.setTimeout(() => {
    if (cancelled) return;
    const win = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    };
    const execute = () => {
      if (!cancelled) {
        void runSilentDailyGarbageCollector(false);
      }
    };
    if (typeof win.requestIdleCallback === 'function') {
      win.requestIdleCallback(execute, { timeout: 5000 });
    } else {
      execute();
    }
  }, 4500);

  return () => {
    cancelled = true;
    window.clearTimeout(timer);
  };
}
