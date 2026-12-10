import { useEffect, useState } from 'react';
import { get, increment as rtdbIncrement, ref, set, update } from 'firebase/database';
import { HAS_RTDB, IS_DEMO_MODE } from '../config';
import type {
  AllTimeTop7Rank,
  LeaderboardBadgesRegistry,
  TestLeaderboardEntry,
  WeeklyScoreEntry,
  WeeklyTop3Rank,
} from '../types';
import { realtimeDb } from './firebase';
import {
  estimatePayloadBytes,
  getActiveWriteFirebase,
  trackFirebaseBytes,
} from './firebaseManager';
import { makeAvatarSvg } from './demoData';

const BADGES_STORAGE_KEY = 'sankalp_leaderboard_badges';
const DEMO_WEEKLY_SCORES_KEY = 'sankalp_demo_weekly_scores_v1';
const DEMO_TEST_FEED_KEY = 'sankalp_demo_test_feed_v1';

/**
 * Pure IST (Asia/Kolkata) ISO-8601 week key helper (e.g. "2026-W50").
 * Automatically rolls over every Monday 12:00 AM IST with zero cron jobs or servers.
 */
export function getCurrentISTWeekKey(now: Date = new Date()): string {
  let year: number;
  let month: number;
  let day: number;

  try {
    const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
    const parts = ymd.split('-').map((n) => Number(n));
    if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
      [year, month, day] = parts;
    } else {
      throw new Error('Invalid IST format');
    }
  } catch {
    // Pure UTC+05:30 fallback
    const ist = new Date(now.getTime() + 330 * 60 * 1000);
    year = ist.getUTCFullYear();
    month = ist.getUTCMonth() + 1;
    day = ist.getUTCDate();
  }

  // ISO-8601 week calculation anchored to IST calendar date (Monday = 1 .. Sunday = 7)
  const utcDate = new Date(Date.UTC(year, month - 1, day));
  const dayNum = utcDate.getUTCDay() || 7;
  utcDate.setUTCDate(utcDate.getUTCDate() + 4 - dayNum);
  const isoYear = utcDate.getUTCFullYear();
  const yearStart = new Date(Date.UTC(isoYear, 0, 1));
  const weekNo = Math.ceil(((utcDate.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);

  return `${isoYear}-W${String(weekNo).padStart(2, '0')}`;
}

/**
 * Checks whether `todayYmd` (YYYY-MM-DD) is strictly the exact next calendar day after `prevYmd`.
 */
export function isExactNextISTDay(prevYmd: string, todayYmd: string): boolean {
  if (!prevYmd || !todayYmd) return false;
  const p = prevYmd.split('-').map(Number);
  const t = todayYmd.split('-').map(Number);
  if (p.length !== 3 || t.length !== 3 || p.some(Number.isNaN) || t.some(Number.isNaN)) {
    return false;
  }
  const prevMs = Date.UTC(p[0], p[1] - 1, p[2]);
  const todayMs = Date.UTC(t[0], t[1] - 1, t[2]);
  return todayMs - prevMs === 86_400_000;
}

function getTargetRtdb() {
  const active = getActiveWriteFirebase();
  return active.rtdb || realtimeDb;
}

function createEmptyRegistry(weekKey: string = getCurrentISTWeekKey()): LeaderboardBadgesRegistry {
  return {
    weekKey,
    allTimeTop7: {},
    weeklyTop3: {},
    weeklyTop3List: [],
    updatedAt: 0,
  };
}

function normalizeRegistry(raw: unknown): LeaderboardBadgesRegistry {
  const currentWeek = getCurrentISTWeekKey();
  if (!raw || typeof raw !== 'object') {
    return createEmptyRegistry(currentWeek);
  }
  const obj = raw as Record<string, unknown>;
  const weekKey = typeof obj.weekKey === 'string' && obj.weekKey.trim() ? obj.weekKey.trim() : currentWeek;

  const allTimeTop7: Record<string, AllTimeTop7Rank> = {};
  if (obj.allTimeTop7 && typeof obj.allTimeTop7 === 'object') {
    for (const [uid, rankVal] of Object.entries(obj.allTimeTop7 as Record<string, unknown>)) {
      const r = Number(rankVal);
      if (uid && Number.isInteger(r) && r >= 1 && r <= 7) {
        allTimeTop7[uid] = r as AllTimeTop7Rank;
      }
    }
  }

  // If the stored weekKey is from a previous IST week, treat weeklyTop3 immediately as empty
  const isSameWeek = weekKey === currentWeek;
  const weeklyTop3: Record<string, WeeklyTop3Rank> = {};
  if (isSameWeek && obj.weeklyTop3 && typeof obj.weeklyTop3 === 'object') {
    for (const [uid, rankVal] of Object.entries(obj.weeklyTop3 as Record<string, unknown>)) {
      const r = Number(rankVal);
      if (uid && Number.isInteger(r) && r >= 1 && r <= 3) {
        weeklyTop3[uid] = r as WeeklyTop3Rank;
      }
    }
  }

  const weeklyTop3List: WeeklyScoreEntry[] = [];
  if (isSameWeek && Array.isArray(obj.weeklyTop3List)) {
    for (const item of obj.weeklyTop3List.slice(0, 3)) {
      if (!item || typeof item !== 'object') continue;
      const e = item as Partial<WeeklyScoreEntry>;
      if (!e.uid) continue;
      weeklyTop3List.push({
        uid: String(e.uid),
        name: String(e.name || 'Student'),
        avatar: String(e.avatar || makeAvatarSvg(String(e.name || 'ST'), '#2563EB')),
        score: Math.max(0, Math.round((Number(e.score) || 0) * 10) / 10),
        updatedAt: Number(e.updatedAt) || 0,
      });
    }
  }

  return {
    weekKey,
    allTimeTop7,
    weeklyTop3,
    weeklyTop3List,
    updatedAt: Number(obj.updatedAt) || 0,
  };
}

function readCachedRegistry(): LeaderboardBadgesRegistry {
  if (typeof window === 'undefined') return createEmptyRegistry();
  try {
    const raw = window.localStorage.getItem(BADGES_STORAGE_KEY);
    if (!raw) return createEmptyRegistry();
    return normalizeRegistry(JSON.parse(raw));
  } catch {
    return createEmptyRegistry();
  }
}

function writeCachedRegistry(registry: LeaderboardBadgesRegistry): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(BADGES_STORAGE_KEY, JSON.stringify(registry));
  } catch {
    // ignore storage quota errors
  }
}

function buildDemoSeedIfNeeded(): LeaderboardBadgesRegistry {
  const weekKey = getCurrentISTWeekKey();
  const existing = readCachedRegistry();
  if (
    existing.weekKey === weekKey &&
    (Object.keys(existing.allTimeTop7).length > 0 || Object.keys(existing.weeklyTop3).length > 0)
  ) {
    return existing;
  }

  // Pull demo top7 from demo test feed store if available, else default demo toppers
  let demoTop7: TestLeaderboardEntry[] = [];
  try {
    const rawFeed = window.localStorage.getItem(DEMO_TEST_FEED_KEY);
    if (rawFeed) {
      const parsed = JSON.parse(rawFeed) as { top7?: TestLeaderboardEntry[] };
      if (Array.isArray(parsed.top7)) {
        demoTop7 = parsed.top7;
      }
    }
  } catch {
    // ignore
  }

  if (demoTop7.length === 0) {
    demoTop7 = [
      { rank: 1, uid: 'demo_stu_top1', name: 'Aarav Sharma', userCode: 'AARAV10', className: 'Class 10', avatarUrl: makeAvatarSvg('Aarav Sharma', '#F59E0B'), totalTestScore: 550 },
      { rank: 2, uid: 'demo_stu_top2', name: 'Priya Patel', userCode: 'PRIYA10', className: 'Class 10', avatarUrl: makeAvatarSvg('Priya Patel', '#2563EB'), totalTestScore: 520 },
      { rank: 3, uid: 'demo_stu_top3', name: 'Rohan Verma', userCode: 'ROHAN09', className: 'Class 9', avatarUrl: makeAvatarSvg('Rohan Verma', '#10B981'), totalTestScore: 495 },
      { rank: 4, uid: 'demo_stu_top4', name: 'Ananya Gupta', userCode: 'ANANYA8', className: 'Class 8', avatarUrl: makeAvatarSvg('Ananya Gupta', '#8B5CF6'), totalTestScore: 470 },
      { rank: 5, uid: 'demo_stu_top5', name: 'Kabir Yadav', userCode: 'KABIR10', className: 'Class 10', avatarUrl: makeAvatarSvg('Kabir Yadav', '#EC4899'), totalTestScore: 445 },
      { rank: 6, uid: 'demo_stu_top6', name: 'Neha Singh', userCode: 'NEHA09', className: 'Class 9', avatarUrl: makeAvatarSvg('Neha Singh', '#0EA5E9'), totalTestScore: 420 },
      { rank: 7, uid: 'demo_stu_top7', name: 'Vikram Tiwari', userCode: 'VIKRAM8', className: 'Class 8', avatarUrl: makeAvatarSvg('Vikram Tiwari', '#14B8A6'), totalTestScore: 398 },
    ];
  }

  const allTimeTop7: Record<string, AllTimeTop7Rank> = {};
  demoTop7.slice(0, 7).forEach((entry, idx) => {
    allTimeTop7[entry.uid] = (idx + 1) as AllTimeTop7Rank;
  });

  const now = Date.now();
  const weeklyMap = loadDemoWeeklyMap(weekKey);
  if (Object.keys(weeklyMap).length === 0) {
    weeklyMap['demo_stu_top2'] = {
      uid: 'demo_stu_top2',
      name: 'Priya Patel',
      avatar: makeAvatarSvg('Priya Patel', '#2563EB'),
      score: 180,
      updatedAt: now - 3600_000,
    };
    weeklyMap['demo_stu_top1'] = {
      uid: 'demo_stu_top1',
      name: 'Aarav Sharma',
      avatar: makeAvatarSvg('Aarav Sharma', '#F59E0B'),
      score: 165,
      updatedAt: now - 2400_000,
    };
    weeklyMap['demo_stu_1'] = {
      uid: 'demo_stu_1',
      name: 'Aarav Sharma',
      avatar: makeAvatarSvg('AS', '#2563EB'),
      score: 140,
      updatedAt: now - 1200_000,
    };
    saveDemoWeeklyMap(weekKey, weeklyMap);
  }

  const { weeklyTop3, weeklyTop3List } = computeWeeklyTop3FromMap(weeklyMap);
  const seeded: LeaderboardBadgesRegistry = {
    weekKey,
    allTimeTop7,
    weeklyTop3,
    weeklyTop3List,
    updatedAt: now,
  };
  writeCachedRegistry(seeded);
  return seeded;
}

function loadDemoWeeklyMap(weekKey: string): Record<string, WeeklyScoreEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(DEMO_WEEKLY_SCORES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Record<string, WeeklyScoreEntry>>;
    return parsed[weekKey] && typeof parsed[weekKey] === 'object' ? { ...parsed[weekKey] } : {};
  } catch {
    return {};
  }
}

function saveDemoWeeklyMap(weekKey: string, map: Record<string, WeeklyScoreEntry>): void {
  if (typeof window === 'undefined') return;
  try {
    // Keep only current week to keep localStorage tiny
    window.localStorage.setItem(DEMO_WEEKLY_SCORES_KEY, JSON.stringify({ [weekKey]: map }));
  } catch {
    // ignore
  }
}

function computeAllTimeTop7Map(
  entries: TestLeaderboardEntry[]
): Record<string, AllTimeTop7Rank> {
  const map: Record<string, AllTimeTop7Rank> = {};
  const sorted = [...entries]
    .filter((e) => Boolean(e && e.uid) && (Number(e.totalTestScore) || 0) > 0)
    .sort((a, b) => (Number(b.totalTestScore) || 0) - (Number(a.totalTestScore) || 0))
    .slice(0, 7);

  sorted.forEach((entry, idx) => {
    map[entry.uid] = (idx + 1) as AllTimeTop7Rank;
  });
  return map;
}

function computeWeeklyTop3FromMap(rawMap: Record<string, Partial<WeeklyScoreEntry>>): {
  weeklyTop3: Record<string, WeeklyTop3Rank>;
  weeklyTop3List: WeeklyScoreEntry[];
} {
  const list: WeeklyScoreEntry[] = Object.entries(rawMap || {})
    .map(([uid, item]) => ({
      uid: String(item?.uid || uid),
      name: String(item?.name || 'Student'),
      avatar: String(item?.avatar || makeAvatarSvg(String(item?.name || 'ST'), '#2563EB')),
      score: Math.round((Number(item?.score) || 0) * 10) / 10,
      updatedAt: Number(item?.updatedAt) || 0,
    }))
    .filter((e) => Boolean(e.uid) && e.score > 0)
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.updatedAt - b.updatedAt;
    })
    .slice(0, 3);

  const weeklyTop3: Record<string, WeeklyTop3Rank> = {};
  list.forEach((entry, idx) => {
    weeklyTop3[entry.uid] = (idx + 1) as WeeklyTop3Rank;
  });

  return { weeklyTop3, weeklyTop3List: list };
}

// =========================================================================
// MODULE-LEVEL 0ms REACTIVE STORE & SINGLE APP-BOOT RTDB SUBSCRIPTION
// =========================================================================
let currentRegistry: LeaderboardBadgesRegistry = IS_DEMO_MODE
  ? buildDemoSeedIfNeeded()
  : readCachedRegistry();

const listeners = new Set<() => void>();
let rtdbSubscribed = false;
let lastBadgesFetchAt = 0;
let publishDebounceTimer: number | null = null;
const BADGES_REFRESH_COOLDOWN_MS = 5 * 60 * 1000;

function notifyListeners(): void {
  listeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // isolate subscriber error
    }
  });
}

function setRegistryLocal(next: LeaderboardBadgesRegistry): void {
  currentRegistry = normalizeRegistry(next);
  writeCachedRegistry(currentRegistry);
  notifyListeners();
}

/**
 * Forces or throttled-refreshes the global All-Time Top-7 & Weekly Top-3 badge registry
 * from RTDB (0 Firestore reads). Automatically falls back to `test_leaderboard_top7` +
 * `weekly_scores/{weekKey}` if `leaderboard_badges/current` has not been published yet.
 */
export async function refreshLeaderboardBadgesNow(force = false): Promise<void> {
  if (IS_DEMO_MODE) {
    setRegistryLocal(buildDemoSeedIfNeeded());
    return;
  }
  const targetRtdb = getTargetRtdb();
  if (!HAS_RTDB || !targetRtdb) return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;

  const now = Date.now();
  const hasAnyCached =
    Object.keys(currentRegistry.allTimeTop7).length > 0 ||
    Object.keys(currentRegistry.weeklyTop3).length > 0;
  const minCooldown = hasAnyCached ? BADGES_REFRESH_COOLDOWN_MS : 10_000;
  if (!force && now - lastBadgesFetchAt < minCooldown) return;

  try {
    const snap = await get(ref(targetRtdb, 'leaderboard_badges/current'));
    let normalized = snap.exists()
      ? normalizeRegistry(snap.val())
      : createEmptyRegistry(getCurrentISTWeekKey());

    const weekKey = getCurrentISTWeekKey();
    const missingTop7 = Object.keys(normalized.allTimeTop7).length === 0;
    const missingWeekly =
      normalized.weekKey !== weekKey || Object.keys(normalized.weeklyTop3).length === 0;

    if (missingTop7 || missingWeekly) {
      const [top7Snap, weeklySnap] = await Promise.all([
        missingTop7 ? get(ref(targetRtdb, 'test_leaderboard_top7')).catch(() => null) : Promise.resolve(null),
        missingWeekly ? get(ref(targetRtdb, `weekly_scores/${weekKey}`)).catch(() => null) : Promise.resolve(null),
      ]);

      if (top7Snap && top7Snap.exists()) {
        const raw = top7Snap.val();
        const arr = (Array.isArray(raw) ? raw : Object.values(raw || {})) as TestLeaderboardEntry[];
        normalized = {
          ...normalized,
          allTimeTop7: computeAllTimeTop7Map(arr),
        };
      }

      if (weeklySnap && weeklySnap.exists()) {
        const { weeklyTop3, weeklyTop3List } = computeWeeklyTop3FromMap(
          weeklySnap.val() as Record<string, Partial<WeeklyScoreEntry>>
        );
        normalized = {
          ...normalized,
          weekKey,
          weeklyTop3,
          weeklyTop3List,
        };
      }
    }

    lastBadgesFetchAt = Date.now();
    setRegistryLocal(normalized);
  } catch {
    // Do NOT advance lastBadgesFetchAt on auth/network error so post-login refresh succeeds immediately
  }
}

/**
 * 100-Connection RTDB Safety: Uses lightweight one-shot RTDB get() on boot +
 * 5-minute throttled tab-return refresh instead of a persistent onValue socket.
 * Keeps 0 persistent RTDB connections outside the active Chat Room and 0 Firestore reads!
 */
export function initLeaderboardBadgesSubscription(): () => void {
  if (IS_DEMO_MODE) {
    setRegistryLocal(buildDemoSeedIfNeeded());
    return () => {};
  }

  if (rtdbSubscribed) {
    return () => {};
  }

  const targetRtdb = getTargetRtdb();
  if (!HAS_RTDB || !targetRtdb) {
    return () => {};
  }

  rtdbSubscribed = true;

  void refreshLeaderboardBadgesNow(true);

  const handleVisibility = () => {
    if (document.visibilityState === 'visible') {
      void refreshLeaderboardBadgesNow(false);
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibility);
  }

  return () => {
    rtdbSubscribed = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibility);
    }
  };
}

export function getLeaderboardBadgesSync(): LeaderboardBadgesRegistry {
  const currentWeek = getCurrentISTWeekKey();
  if (currentRegistry.weekKey !== currentWeek) {
    // Immediate client-side Monday 12:00 AM IST rollover guard
    return {
      ...currentRegistry,
      weekKey: currentWeek,
      weeklyTop3: {},
      weeklyTop3List: [],
    };
  }
  return currentRegistry;
}

/**
 * Global 0ms React Hook returning the live All-Time Top-7 & Weekly IST Top-3 maps.
 */
export function useLeaderboardBadges(): {
  weekKey: string;
  allTimeTop7: Record<string, AllTimeTop7Rank>;
  weeklyTop3: Record<string, WeeklyTop3Rank>;
  weeklyTop3List: WeeklyScoreEntry[];
  isCurrentWeek: boolean;
} {
  const [snapshot, setSnapshot] = useState<LeaderboardBadgesRegistry>(() =>
    getLeaderboardBadgesSync()
  );

  useEffect(() => {
    setSnapshot(getLeaderboardBadgesSync());
    const onChange = () => setSnapshot(getLeaderboardBadgesSync());
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  const currentWeek = getCurrentISTWeekKey();
  const isCurrentWeek = snapshot.weekKey === currentWeek;

  return {
    weekKey: currentWeek,
    allTimeTop7: snapshot.allTimeTop7,
    weeklyTop3: isCurrentWeek ? snapshot.weeklyTop3 : {},
    weeklyTop3List: isCurrentWeek ? snapshot.weeklyTop3List || [] : [],
    isCurrentWeek,
  };
}

/**
 * Syncs freshly fetched All-Time Top 7 into local badge cache immediately (0 extra writes).
 */
export function syncAllTimeTop7IntoLocalBadges(top7: TestLeaderboardEntry[]): void {
  if (!Array.isArray(top7) || top7.length === 0) return;
  const allTimeTop7 = computeAllTimeTop7Map(top7);
  setRegistryLocal({
    ...getLeaderboardBadgesSync(),
    allTimeTop7,
    updatedAt: Date.now(),
  });
}

/**
 * Reads live Weekly Top 3 directly from RTDB `weekly_scores/{weekKey}` (0 Firestore reads!)
 * Used by Admin Dashboard pull-to-refresh or cold boot when `leaderboard_badges/current` has no list yet.
 */
export async function fetchLiveWeeklyTop3(): Promise<{
  weekKey: string;
  top3: WeeklyScoreEntry[];
}> {
  const weekKey = getCurrentISTWeekKey();

  if (IS_DEMO_MODE) {
    const seeded = buildDemoSeedIfNeeded();
    return { weekKey, top3: seeded.weeklyTop3List || [] };
  }

  const cached = getLeaderboardBadgesSync();
  const targetRtdb = getTargetRtdb();
  if (!HAS_RTDB || !targetRtdb || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return { weekKey, top3: cached.weeklyTop3List || [] };
  }

  try {
    const snap = await get(ref(targetRtdb, `weekly_scores/${weekKey}`));
    if (!snap.exists()) {
      return { weekKey, top3: [] };
    }
    const { weeklyTop3, weeklyTop3List } = computeWeeklyTop3FromMap(
      snap.val() as Record<string, Partial<WeeklyScoreEntry>>
    );
    setRegistryLocal({
      ...cached,
      weekKey,
      weeklyTop3,
      weeklyTop3List,
      updatedAt: Date.now(),
    });
    return { weekKey, top3: weeklyTop3List };
  } catch {
    return { weekKey, top3: cached.weeklyTop3List || [] };
  }
}

/**
 * Core Score Engine Hook (0 Firestore Reads!):
 * Whenever ANY student earns/updates points (Auto-Homework, Silent HW Consistency +10, or Test Feed):
 *  1. Atomically increments RTDB `weekly_scores/{weekKey}/{uid}` -> { uid, name, avatar, score, updatedAt }
 *  2. Optionally updates All-Time Total (`student_test_totals/{uid}` + `test_leaderboard_top7`) when called from Homework
 *  3. Debounces & atomically publishes ONE compact ~1KB RTDB node `leaderboard_badges/current`
 *     containing `weekKey`, `allTimeTop7`, `weeklyTop3`, and `weeklyTop3List`.
 */
export async function recordStudentScoreDelta(params: {
  uid: string;
  name: string;
  avatar: string;
  userCode?: string;
  className?: string;
  delta: number;
  knownAllTimeTop7?: TestLeaderboardEntry[];
  skipAllTimeTotalIncrement?: boolean;
}): Promise<void> {
  const delta = Math.round(params.delta * 10) / 10;
  if (!params.uid || delta === 0) return;

  const weekKey = getCurrentISTWeekKey();
  const now = Date.now();
  const safeAvatar = params.avatar || makeAvatarSvg(params.name || 'ST', '#2563EB');

  // Demo Mode: update localStorage weekly_scores + badges synchronously
  if (IS_DEMO_MODE) {
    const weeklyMap = loadDemoWeeklyMap(weekKey);
    const prev = weeklyMap[params.uid];
    const nextScore = Math.max(0, Math.round(((prev?.score || 0) + delta) * 10) / 10);
    weeklyMap[params.uid] = {
      uid: params.uid,
      name: params.name,
      avatar: safeAvatar,
      score: nextScore,
      updatedAt: now,
    };
    saveDemoWeeklyMap(weekKey, weeklyMap);

    let allTimeTop7 = getLeaderboardBadgesSync().allTimeTop7;
    if (params.knownAllTimeTop7 && params.knownAllTimeTop7.length > 0) {
      allTimeTop7 = computeAllTimeTop7Map(params.knownAllTimeTop7);
    } else if (!params.skipAllTimeTotalIncrement) {
      try {
        const rawFeed = window.localStorage.getItem(DEMO_TEST_FEED_KEY);
        if (rawFeed) {
          const store = JSON.parse(rawFeed) as {
            top7?: TestLeaderboardEntry[];
            studentTotals?: Record<string, number>;
          };
          store.studentTotals = store.studentTotals || {};
          const prevTot = store.studentTotals[params.uid] || 0;
          const nextTot = Math.max(0, Math.round((prevTot + delta) * 10) / 10);
          store.studentTotals[params.uid] = nextTot;

          const topMap = new Map<string, TestLeaderboardEntry>();
          (store.top7 || []).forEach((e) => topMap.set(e.uid, e));
          const existingEntry = topMap.get(params.uid);
          topMap.set(params.uid, {
            rank: 1,
            uid: params.uid,
            name: params.name,
            userCode: params.userCode || existingEntry?.userCode || '',
            className: params.className || existingEntry?.className || '',
            avatarUrl: safeAvatar,
            totalTestScore: nextTot,
          });
          const sortedTop7 = Array.from(topMap.values())
            .sort((a, b) => b.totalTestScore - a.totalTestScore)
            .slice(0, 7)
            .map((e, i) => ({ ...e, rank: i + 1 }));
          store.top7 = sortedTop7;
          window.localStorage.setItem(DEMO_TEST_FEED_KEY, JSON.stringify(store));
          allTimeTop7 = computeAllTimeTop7Map(sortedTop7);
        }
      } catch {
        // ignore demo store update error
      }
    }

    const { weeklyTop3, weeklyTop3List } = computeWeeklyTop3FromMap(weeklyMap);
    setRegistryLocal({
      weekKey,
      allTimeTop7,
      weeklyTop3,
      weeklyTop3List,
      updatedAt: now,
    });
    return;
  }

  const targetRtdb = getTargetRtdb();
  if (!HAS_RTDB || !targetRtdb || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return;
  }

  try {
    // 1. Atomic RTDB increment for weekly_scores/{weekKey}/{uid}
    await update(ref(targetRtdb, `weekly_scores/${weekKey}/${params.uid}`), {
      uid: params.uid,
      name: params.name,
      avatar: safeAvatar,
      score: rtdbIncrement(delta),
      updatedAt: now,
    });
    void trackFirebaseBytes('rtdb', 120);

    // 2. If triggered by Homework / Silent Consistency (not Test Play which already updated All-Time),
    //    increment student_test_totals/{uid} & refresh test_leaderboard_top7 in RTDB (0 Firestore reads!)
    let latestTop7: TestLeaderboardEntry[] | null = params.knownAllTimeTop7 || null;
    if (!params.skipAllTimeTotalIncrement) {
      const [totalSnap, top7Snap] = await Promise.all([
        get(ref(targetRtdb, `student_test_totals/${params.uid}`)).catch(() => null),
        get(ref(targetRtdb, 'test_leaderboard_top7')).catch(() => null),
      ]);
      const prevTotal = totalSnap && totalSnap.exists() ? Number(totalSnap.val()) || 0 : 0;
      const nextTotal = Math.max(0, Math.round((prevTotal + delta) * 10) / 10);
      await set(ref(targetRtdb, `student_test_totals/${params.uid}`), nextTotal);

      const topMap = new Map<string, TestLeaderboardEntry>();
      if (top7Snap && top7Snap.exists()) {
        const raw = top7Snap.val();
        const arr = Array.isArray(raw) ? raw : Object.values(raw || {});
        arr.forEach((item: Partial<TestLeaderboardEntry>) => {
          if (item && item.uid) {
            topMap.set(String(item.uid), {
              rank: Number(item.rank) || 1,
              uid: String(item.uid),
              name: String(item.name || 'Student'),
              userCode: String(item.userCode || ''),
              className: String(item.className || ''),
              avatarUrl: String(
                item.avatarUrl || makeAvatarSvg(String(item.name || 'ST'), '#2563EB')
              ),
              totalTestScore: Number(item.totalTestScore) || 0,
            });
          }
        });
      }

      const prevSelf = topMap.get(params.uid);
      topMap.set(params.uid, {
        rank: 1,
        uid: params.uid,
        name: params.name,
        userCode: params.userCode || prevSelf?.userCode || '',
        className: params.className || prevSelf?.className || '',
        avatarUrl: safeAvatar,
        totalTestScore: nextTotal,
      });

      latestTop7 = Array.from(topMap.values())
        .sort((a, b) => b.totalTestScore - a.totalTestScore)
        .slice(0, 7)
        .map((e, i) => ({ ...e, rank: i + 1 }));

      await set(ref(targetRtdb, 'test_leaderboard_top7'), latestTop7);
    }

    // 3. Debounced atomic recompute & publish of compact 1KB `leaderboard_badges/current`
    const publishBadges = async () => {
      try {
        const [weeklySnap, top7Snap] = await Promise.all([
          get(ref(targetRtdb, `weekly_scores/${weekKey}`)).catch(() => null),
          latestTop7
            ? Promise.resolve(null)
            : get(ref(targetRtdb, 'test_leaderboard_top7')).catch(() => null),
        ]);

        const weeklyMap =
          weeklySnap && weeklySnap.exists()
            ? (weeklySnap.val() as Record<string, Partial<WeeklyScoreEntry>>)
            : {};
        const { weeklyTop3, weeklyTop3List } = computeWeeklyTop3FromMap(weeklyMap);

        let allTimeEntries: TestLeaderboardEntry[] = latestTop7 || [];
        if (allTimeEntries.length === 0 && top7Snap && top7Snap.exists()) {
          const raw = top7Snap.val();
          const arr = Array.isArray(raw) ? raw : Object.values(raw || {});
          allTimeEntries = arr
            .filter((x: Partial<TestLeaderboardEntry>) => Boolean(x && x.uid))
            .map((x: Partial<TestLeaderboardEntry>, i: number) => ({
              rank: Number(x.rank) || i + 1,
              uid: String(x.uid),
              name: String(x.name || 'Student'),
              userCode: String(x.userCode || ''),
              className: String(x.className || ''),
              avatarUrl: String(x.avatarUrl || ''),
              totalTestScore: Number(x.totalTestScore) || 0,
            }));
        }

        const allTimeTop7 =
          allTimeEntries.length > 0
            ? computeAllTimeTop7Map(allTimeEntries)
            : getLeaderboardBadgesSync().allTimeTop7;

        const payload: LeaderboardBadgesRegistry = {
          weekKey,
          allTimeTop7,
          weeklyTop3,
          weeklyTop3List,
          updatedAt: Date.now(),
        };

        await set(ref(targetRtdb, 'leaderboard_badges/current'), payload);
        void trackFirebaseBytes('rtdb', estimatePayloadBytes(payload));
        setRegistryLocal(payload);
      } catch {
        // Non-fatal background recompute
      }
    };

    if (typeof window !== 'undefined') {
      if (publishDebounceTimer !== null) {
        window.clearTimeout(publishDebounceTimer);
      }
      publishDebounceTimer = window.setTimeout(() => {
        publishDebounceTimer = null;
        void publishBadges();
      }, 250);
    } else {
      await publishBadges();
    }
  } catch {
    // Non-fatal offline/network error
  }
}
