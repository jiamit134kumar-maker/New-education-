import {
  deleteApp,
  getApps,
  initializeApp,
  type FirebaseApp,
} from 'firebase/app';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  setDoc,
  type Firestore,
} from 'firebase/firestore';
import {
  get,
  getDatabase,
  ref,
  remove,
  runTransaction,
  set,
  type Database,
} from 'firebase/database';
import { CLOUDINARY_CONFIG, FIREBASE_CONFIG, HAS_RTDB, IS_DEMO_MODE } from '../config';
import type {
  CloudinaryProfile,
  FirebaseCleanItem,
  FirebaseConfigFields,
  FirebaseProfile,
  FirebaseUsageStats,
  PublicRuntimeRouting,
  SystemRegistryDoc,
} from '../types';
import {
  OperationType,
  firebaseApp,
  firebaseAuth,
  firestoreDb,
  handleFirestoreError,
  realtimeDb,
} from './firebase';
import { offlineDb } from './offlineDb';

const SYSTEM_REGISTRY_LOCAL_KEY = 'sankalp_system_registry_v1';
const FIREBASE_USAGE_LOCAL_KEY = 'sankalp_firebase_usage_v1';
const DEMO_STORE_KEY = 'sankalp_demo_state_v1';

export interface FirebaseShardInstance {
  profileId: string;
  app: FirebaseApp | null;
  firestore: Firestore | null;
  rtdb: Database | null;
}

export interface ConnectionTestResult {
  ok: boolean;
  line1: string;
  line2: string;
}

const shardInstances = new Map<string, FirebaseShardInstance>();
let cachedRegistry: SystemRegistryDoc | null = null;
let activeFirebaseIdRuntime = 'firebase_1';

export function estimatePayloadBytes(payload: unknown): number {
  try {
    const serialized = typeof payload === 'string' ? payload : JSON.stringify(payload ?? '');
    if (typeof Blob !== 'undefined') {
      return new Blob([serialized]).size;
    }
    return serialized.length;
  } catch {
    return 0;
  }
}

export function buildPrimaryFirebaseProfile(): FirebaseProfile {
  return {
    id: 'firebase_1',
    label: 'Firebase 1',
    isPrimary: true,
    createdAt: 1700000000000,
    config: {
      apiKey: FIREBASE_CONFIG.apiKey || '',
      authDomain: FIREBASE_CONFIG.authDomain || '',
      databaseURL: FIREBASE_CONFIG.databaseURL || '',
      projectId: FIREBASE_CONFIG.projectId || '',
      storageBucket: FIREBASE_CONFIG.storageBucket || '',
      messagingSenderId: FIREBASE_CONFIG.messagingSenderId || '',
      appId: FIREBASE_CONFIG.appId || '',
      firestoreDatabaseId: FIREBASE_CONFIG.firestoreDatabaseId || '(default)',
    },
  };
}

export function buildPrimaryCloudinaryProfile(): CloudinaryProfile {
  return {
    id: 'cloudinary_1',
    label: 'Cloudinary 1',
    cloudName: CLOUDINARY_CONFIG.cloudName || '',
    uploadPreset: CLOUDINARY_CONFIG.uploadPreset || '',
    apiKey: '',
    createdAt: 1700000000000,
  };
}

function buildDefaultRegistry(): SystemRegistryDoc {
  const primaryFb = buildPrimaryFirebaseProfile();
  const primaryCloud = buildPrimaryCloudinaryProfile();
  const hasDefaultCloud = Boolean(primaryCloud.cloudName || primaryCloud.uploadPreset);
  return {
    firebase_profiles: [primaryFb],
    active_firebase_id: primaryFb.id,
    cloudinary_profiles: hasDefaultCloud ? [primaryCloud] : [primaryCloud],
    active_cloudinary_id: primaryCloud.id,
    ai_keys: [],
    updated_at: Date.now(),
  };
}

function normalizeRegistry(raw?: Partial<SystemRegistryDoc> | null): SystemRegistryDoc {
  const base = buildDefaultRegistry();
  const primaryFb = buildPrimaryFirebaseProfile();

  const fbList = Array.isArray(raw?.firebase_profiles) ? [...raw.firebase_profiles] : [];
  const hasPrimary = fbList.some((p) => p.id === 'firebase_1' || p.isPrimary);
  const normalizedFb: FirebaseProfile[] = hasPrimary
    ? fbList.map((p) =>
        p.id === 'firebase_1'
          ? {
              ...p,
              isPrimary: true,
              config: {
                ...primaryFb.config,
                ...p.config,
                apiKey: p.config?.apiKey || primaryFb.config.apiKey,
                projectId: p.config?.projectId || primaryFb.config.projectId,
              },
            }
          : p
      )
    : [primaryFb, ...fbList];

  const cloudList =
    Array.isArray(raw?.cloudinary_profiles) && raw.cloudinary_profiles.length > 0
      ? [...raw.cloudinary_profiles]
      : base.cloudinary_profiles;

  const activeFbId =
    raw?.active_firebase_id && normalizedFb.some((p) => p.id === raw.active_firebase_id)
      ? raw.active_firebase_id
      : 'firebase_1';

  const activeCloudId =
    raw?.active_cloudinary_id && cloudList.some((c) => c.id === raw.active_cloudinary_id)
      ? raw.active_cloudinary_id
      : cloudList[0].id;

  const today = new Date().toISOString().slice(0, 10);
  const normalizedKeys = (Array.isArray(raw?.ai_keys) ? raw.ai_keys : []).map((k) => {
    // Automatically reset 'limit_hit' status on a new calendar day
    if (k.status === 'limit_hit' && k.limitHitDate && k.limitHitDate !== today) {
      return { ...k, status: 'active' as const, limitHitDate: '' };
    }
    return k;
  });

  return {
    firebase_profiles: normalizedFb,
    active_firebase_id: activeFbId,
    cloudinary_profiles: cloudList,
    active_cloudinary_id: activeCloudId,
    ai_keys: normalizedKeys,
    updated_at: Number(raw?.updated_at) || Date.now(),
  };
}

function getOrCreateSecondaryShard(profile: FirebaseProfile): FirebaseShardInstance {
  if (profile.id === 'firebase_1' || profile.isPrimary) {
    return getPrimaryFirebase();
  }

  const existing = shardInstances.get(profile.id);
  if (existing) return existing;

  if (IS_DEMO_MODE || !profile.config.apiKey || !profile.config.projectId) {
    const fallback: FirebaseShardInstance = {
      profileId: profile.id,
      app: firebaseApp,
      firestore: firestoreDb,
      rtdb: realtimeDb,
    };
    shardInstances.set(profile.id, fallback);
    return fallback;
  }

  try {
    const appName = `shard_${profile.id}`;
    const already = getApps().find((a) => a.name === appName);
    const app = already || initializeApp(profile.config, appName);
    const db = profile.config.firestoreDatabaseId
      ? getFirestore(app, profile.config.firestoreDatabaseId)
      : getFirestore(app);
    const rtdb = profile.config.databaseURL ? getDatabase(app, profile.config.databaseURL) : null;
    const shard: FirebaseShardInstance = {
      profileId: profile.id,
      app,
      firestore: db,
      rtdb,
    };
    shardInstances.set(profile.id, shard);
    return shard;
  } catch {
    return getPrimaryFirebase();
  }
}

export function getPrimaryFirebase(): FirebaseShardInstance & { auth: typeof firebaseAuth } {
  return {
    profileId: 'firebase_1',
    app: firebaseApp,
    auth: firebaseAuth,
    firestore: firestoreDb,
    rtdb: realtimeDb,
  };
}

export function getActiveFirebaseId(): string {
  return activeFirebaseIdRuntime;
}

/**
 * All NEW writes (new notes, homework, chat messages, uploads) target the currently active Firebase profile.
 */
export function getActiveWriteFirebase(): FirebaseShardInstance {
  if (activeFirebaseIdRuntime === 'firebase_1' || !cachedRegistry) {
    return getPrimaryFirebase();
  }
  const activeProfile = cachedRegistry.firebase_profiles.find(
    (p) => p.id === activeFirebaseIdRuntime
  );
  if (!activeProfile) return getPrimaryFirebase();
  return getOrCreateSecondaryShard(activeProfile);
}

/**
 * Multi-Firebase Data Continuity:
 * Reads check the active Firebase FIRST, then transparently fall back to older saved Firebase profiles
 * (including Primary Firebase 1) so 100% of historical student data remains accessible forever.
 */
export function getAllReadableFirebases(): FirebaseShardInstance[] {
  const ordered: FirebaseShardInstance[] = [];
  const seen = new Set<string>();

  const active = getActiveWriteFirebase();
  ordered.push(active);
  seen.add(active.profileId);

  if (cachedRegistry) {
    for (const profile of cachedRegistry.firebase_profiles) {
      if (seen.has(profile.id)) continue;
      seen.add(profile.id);
      ordered.push(getOrCreateSecondaryShard(profile));
    }
  }

  if (!seen.has('firebase_1')) {
    ordered.push(getPrimaryFirebase());
  }

  return ordered;
}

export function applyRegistryRuntime(registry: SystemRegistryDoc): void {
  cachedRegistry = registry;
  activeFirebaseIdRuntime = registry.active_firebase_id || 'firebase_1';
  // Warm active secondary shard lazily if non-primary
  if (activeFirebaseIdRuntime !== 'firebase_1') {
    const activeProfile = registry.firebase_profiles.find(
      (p) => p.id === activeFirebaseIdRuntime
    );
    if (activeProfile) {
      getOrCreateSecondaryShard(activeProfile);
    }
  }
}

function readLocalRegistry(): SystemRegistryDoc | null {
  try {
    const raw = localStorage.getItem(SYSTEM_REGISTRY_LOCAL_KEY);
    if (raw) {
      return normalizeRegistry(JSON.parse(raw) as Partial<SystemRegistryDoc>);
    }
  } catch {
    // ignore corrupt localStorage
  }
  return null;
}

export function getCachedSystemRegistrySync(): SystemRegistryDoc | null {
  return cachedRegistry || readLocalRegistry();
}

function writeLocalRegistry(registry: SystemRegistryDoc): void {
  try {
    localStorage.setItem(SYSTEM_REGISTRY_LOCAL_KEY, JSON.stringify(registry));
  } catch {
    // ignore quota errors
  }
}

/**
 * Master-Admin-ONLY: Loads full system integration registry from Primary Firestore `app_system/registry`.
 */
export async function loadSystemRegistry(): Promise<SystemRegistryDoc> {
  if (IS_DEMO_MODE || !firestoreDb) {
    const local = readLocalRegistry() || buildDefaultRegistry();
    writeLocalRegistry(local);
    applyRegistryRuntime(local);
    return local;
  }

  const path = 'app_system/registry';
  try {
    const snap = await getDoc(doc(firestoreDb, 'app_system', 'registry'));
    if (snap.exists()) {
      const normalized = normalizeRegistry(snap.data() as Partial<SystemRegistryDoc>);
      writeLocalRegistry(normalized);
      applyRegistryRuntime(normalized);
      return normalized;
    }
  } catch (error) {
    const local = readLocalRegistry();
    if (local) {
      applyRegistryRuntime(local);
      return local;
    }
    if (navigator.onLine) {
      handleFirestoreError(error, OperationType.GET, path);
    }
  }

  const fresh = readLocalRegistry() || buildDefaultRegistry();
  applyRegistryRuntime(fresh);
  return fresh;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (!val || typeof val !== 'object') return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Recursively prepares any JS object/array for Cloud Firestore `setDoc` / `updateDoc`:
 * 1. Strips all keys whose value is `undefined` (Firestore crashes on `undefined`).
 * 2. Replaces `NaN` / `Infinity` / `-Infinity` with `0`.
 * 3. Converts ANY nested array (`Array` directly inside `Array`, e.g. Note bullets/tables)
 *    into a Firestore-safe object wrapper `{ cells: [...] }` (recursively sanitized).
 * 4. Leaves non-plain class instances (e.g. Firestore FieldValue/Timestamp/Date) untouched.
 */
export function sanitizeForFirestore<T>(value: T): T {
  if (value === null || value === undefined) {
    return null as unknown as T;
  }
  if (typeof value === 'number') {
    return (Number.isFinite(value) ? value : 0) as unknown as T;
  }
  if (typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      if (item === undefined) continue;
      if (Array.isArray(item)) {
        // Firestore strictly forbids nested arrays -> wrap cleanly as { cells: [...] }
        out.push({ cells: sanitizeForFirestore(item) });
      } else {
        out.push(sanitizeForFirestore(item));
      }
    }
    return out as unknown as T;
  }
  if (isPlainObject(value)) {
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      clean[k] = sanitizeForFirestore(v);
    }
    return clean as T;
  }
  // Preserve Firestore FieldValue sentinels (increment, serverTimestamp) & Dates untouched
  return value;
}

/**
 * Transparently restores `{ cells: [...] }` wrappers produced by `sanitizeForFirestore`
 * back into native nested JS arrays when reading `daily_content` documents from Firestore.
 */
export function restoreFromFirestore<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => {
      if (isPlainObject(item)) {
        const keys = Object.keys(item);
        if (keys.length === 1 && keys[0] === 'cells' && Array.isArray(item.cells)) {
          return restoreFromFirestore(item.cells);
        }
      }
      return restoreFromFirestore(item);
    }) as unknown as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = restoreFromFirestore(v);
    }
    return out as T;
  }
  return value;
}

/**
 * Master-Admin-ONLY: Saves full registry to `app_system/registry` AND syncs non-secret
 * public routing fields to `app_routing/public_runtime` (NEVER exposing secret API keys!).
 */
export async function saveSystemRegistry(next: SystemRegistryDoc): Promise<SystemRegistryDoc> {
  const normalized = normalizeRegistry({ ...next, updated_at: Date.now() });
  writeLocalRegistry(normalized);
  applyRegistryRuntime(normalized);

  const activeCloud =
    normalized.cloudinary_profiles.find((c) => c.id === normalized.active_cloudinary_id) ||
    normalized.cloudinary_profiles[0];

  const publicRuntime: PublicRuntimeRouting = {
    active_firebase_id: normalized.active_firebase_id,
    active_cloudinary_cloudName: (activeCloud?.cloudName || '').trim(),
    active_cloudinary_preset: (activeCloud?.uploadPreset || '').trim(),
    updated_at: normalized.updated_at,
  };

  if (IS_DEMO_MODE || !firestoreDb) {
    await offlineDb.setMeta('public_runtime_routing', publicRuntime);
    return normalized;
  }

  try {
    await setDoc(doc(firestoreDb, 'app_system', 'registry'), sanitizeForFirestore(normalized));
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'app_system/registry');
  }

  try {
    await setDoc(doc(firestoreDb, 'app_routing', 'public_runtime'), sanitizeForFirestore(publicRuntime));
  } catch {
    // Non-fatal if routing doc rules not yet deployed
  }

  await offlineDb.setMeta('public_runtime_routing', publicRuntime);
  return normalized;
}

/**
 * Safe public bootstrap loader for Students & Teachers:
 * Reads ONLY `app_routing/public_runtime` (zero secret API keys exposed!).
 */
export async function loadPublicRuntimeRouting(): Promise<PublicRuntimeRouting> {
  const cached = await offlineDb.getMeta<PublicRuntimeRouting>('public_runtime_routing');
  const fallback: PublicRuntimeRouting = cached || {
    active_firebase_id: 'firebase_1',
    active_cloudinary_cloudName: CLOUDINARY_CONFIG.cloudName || '',
    active_cloudinary_preset: CLOUDINARY_CONFIG.uploadPreset || '',
    updated_at: 0,
  };

  if (IS_DEMO_MODE || !firestoreDb || !navigator.onLine) {
    const localReg = readLocalRegistry();
    if (localReg) {
      const activeCloud =
        localReg.cloudinary_profiles.find((c) => c.id === localReg.active_cloudinary_id) ||
        localReg.cloudinary_profiles[0];
      return {
        active_firebase_id: localReg.active_firebase_id || 'firebase_1',
        active_cloudinary_cloudName: activeCloud?.cloudName || fallback.active_cloudinary_cloudName,
        active_cloudinary_preset: activeCloud?.uploadPreset || fallback.active_cloudinary_preset,
        updated_at: localReg.updated_at,
      };
    }
    return fallback;
  }

  try {
    const snap = await getDoc(doc(firestoreDb, 'app_routing', 'public_runtime'));
    if (snap.exists()) {
      const data = snap.data() as PublicRuntimeRouting;
      activeFirebaseIdRuntime = data.active_firebase_id || 'firebase_1';
      await offlineDb.setMeta('public_runtime_routing', data);
      return data;
    }
  } catch {
    // Gracefully fall back to cached/env config
  }
  return fallback;
}

/**
 * Runs a REAL live connection handshake against a candidate Firebase configuration:
 * - Initializes temporary named secondary app
 * - Tests RTDB write + read + delete at `_health_check/ping` AND Firestore connectivity
 * - ALWAYS destroys temporary app in `finally` to prevent leaks or duplicate-app crashes
 */
export async function testFirebaseConnection(
  draftConfig: FirebaseConfigFields
): Promise<ConnectionTestResult> {
  const clean: FirebaseConfigFields = {
    apiKey: (draftConfig.apiKey || '').trim(),
    authDomain: (draftConfig.authDomain || '').trim(),
    databaseURL: (draftConfig.databaseURL || '').trim(),
    projectId: (draftConfig.projectId || '').trim(),
    storageBucket: (draftConfig.storageBucket || '').trim(),
    messagingSenderId: (draftConfig.messagingSenderId || '').trim(),
    appId: (draftConfig.appId || '').trim(),
    firestoreDatabaseId: (draftConfig.firestoreDatabaseId || '').trim() || undefined,
  };

  if (
    !clean.apiKey ||
    !clean.authDomain ||
    !clean.databaseURL ||
    !clean.projectId ||
    !clean.storageBucket ||
    !clean.messagingSenderId ||
    !clean.appId
  ) {
    return {
      ok: false,
      line1: 'Connection Failed: All Firebase configuration fields are required.',
      line2: 'Please paste complete values from Firebase Console -> Project Settings.',
    };
  }

  if (!clean.databaseURL.startsWith('https://')) {
    return {
      ok: false,
      line1: 'Connection Failed: Invalid Database URL format.',
      line2: 'Database URL must start with https:// (e.g., https://your-db.firebaseio.com).',
    };
  }

  // In Demo Mode, simulate realistic 1.2s verification handshake
  if (IS_DEMO_MODE) {
    await new Promise((r) => window.setTimeout(r, 1200));
    if (clean.apiKey.length < 8 || clean.projectId.length < 3) {
      return {
        ok: false,
        line1: 'Connection Failed: Invalid API Key or Project ID.',
        line2: 'Please verify your Firebase credentials and try again.',
      };
    }
    return {
      ok: true,
      line1: 'Connection Successful! Firestore & RTDB are working properly.',
      line2: 'You can safely use this Firebase.',
    };
  }

  const tempName = `test_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
  let tempApp: FirebaseApp | null = null;

  const withTimeout = <T,>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
    Promise.race([
      promise,
      new Promise<never>((_, reject) =>
        window.setTimeout(() => reject(new Error(`${label} timed out after ${ms / 1000}s.`)), ms)
      ),
    ]);

  try {
    tempApp = initializeApp(clean, tempName);

    // 1. Verify Firestore connectivity
    const tempFirestore = clean.firestoreDatabaseId
      ? getFirestore(tempApp, clean.firestoreDatabaseId)
      : getFirestore(tempApp);

    const fsPingRef = doc(tempFirestore, '_health_check', `ping_${Date.now()}`);
    try {
      await withTimeout(
        setDoc(fsPingRef, { ok: true, ts: Date.now() }),
        9000,
        'Firestore write'
      );
      await withTimeout(getDocFromServer(fsPingRef), 7000, 'Firestore read');
      await deleteDoc(fsPingRef).catch(() => {});
    } catch (fsErr) {
      const msg = fsErr instanceof Error ? fsErr.message : String(fsErr);
      // If Firestore rules block _health_check write on an existing locked project, probe test/connection read
      if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('missing or insufficient')) {
        await withTimeout(
          getDocFromServer(doc(tempFirestore, 'test', 'connection')),
          8000,
          'Firestore handshake'
        );
      } else {
        throw new Error(`Firestore check failed: ${msg}`);
      }
    }

    // 2. Verify RTDB write + read + immediate delete at _health_check/ping
    const tempRtdb = getDatabase(tempApp, clean.databaseURL);
    const rtdbPingRef = ref(tempRtdb, `_health_check/ping_${Date.now()}`);
    await withTimeout(
      set(rtdbPingRef, { ok: true, ts: Date.now() }),
      9000,
      'RTDB write'
    );
    const rtdbSnap = await withTimeout(get(rtdbPingRef), 7000, 'RTDB read');
    await remove(rtdbPingRef).catch(() => {});

    if (!rtdbSnap.exists()) {
      throw new Error('RTDB readback returned empty response.');
    }

    return {
      ok: true,
      line1: 'Connection Successful! Firestore & RTDB are working properly.',
      line2: 'You can safely use this Firebase.',
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Unable to reach Firebase services.';
    const concise = rawMsg.replace(/^Firebase:\s*/i, '').slice(0, 120);
    return {
      ok: false,
      line1: `Connection Failed: ${concise}`,
      line2: 'Verify API Key, Database URL, Project ID, and Realtime Database rules.',
    };
  } finally {
    if (tempApp) {
      try {
        await deleteApp(tempApp);
      } catch {
        // Ignore teardown errors
      }
    }
  }
}

// =========================================================================
// LIVE STORAGE USAGE TRACKER (RTDB system_usage/firebase — 0 Firestore reads)
// =========================================================================
function readLocalFirebaseUsage(): FirebaseUsageStats {
  try {
    const raw = localStorage.getItem(FIREBASE_USAGE_LOCAL_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<FirebaseUsageStats>;
      return {
        firestore_bytes: Math.max(0, Number(parsed.firestore_bytes) || 0),
        rtdb_bytes: Math.max(0, Number(parsed.rtdb_bytes) || 0),
        updated_at: Number(parsed.updated_at) || Date.now(),
      };
    }
  } catch {
    // ignore
  }
  // Compute real byte estimate from existing local demo state if present
  try {
    const demoRaw = localStorage.getItem(DEMO_STORE_KEY);
    if (demoRaw) {
      const parsed = JSON.parse(demoRaw) as Record<string, unknown>;
      const fsBytes = estimatePayloadBytes({
        classes: parsed.classes,
        students: parsed.students,
        teachers: parsed.teachers,
        security: parsed.security,
        dashboardStats: parsed.dashboardStats,
      });
      const rtdbBytes = estimatePayloadBytes({
        banner: parsed.banner,
        promoBanners: parsed.promoBanners,
        groups: parsed.groups,
        personalContacts: parsed.personalContacts,
        messages: parsed.messages,
        hwStats: parsed.hwStats,
      });
      const initial: FirebaseUsageStats = {
        firestore_bytes: fsBytes,
        rtdb_bytes: rtdbBytes,
        updated_at: Date.now(),
      };
      writeLocalFirebaseUsage(initial);
      return initial;
    }
  } catch {
    // ignore
  }
  return { firestore_bytes: 0, rtdb_bytes: 0, updated_at: Date.now() };
}

function writeLocalFirebaseUsage(stats: FirebaseUsageStats): void {
  try {
    localStorage.setItem(FIREBASE_USAGE_LOCAL_KEY, JSON.stringify(stats));
  } catch {
    // ignore
  }
}

export async function getFirebaseUsageStats(): Promise<FirebaseUsageStats> {
  const active = getActiveWriteFirebase();
  const targetRtdb = active.rtdb || realtimeDb;

  if (IS_DEMO_MODE || !HAS_RTDB || !targetRtdb) {
    return readLocalFirebaseUsage();
  }

  try {
    const snap = await get(ref(targetRtdb, 'system_usage/firebase'));
    if (snap.exists()) {
      const val = snap.val() as Partial<FirebaseUsageStats>;
      const stats: FirebaseUsageStats = {
        firestore_bytes: Math.max(0, Number(val.firestore_bytes) || 0),
        rtdb_bytes: Math.max(0, Number(val.rtdb_bytes) || 0),
        updated_at: Number(val.updated_at) || Date.now(),
      };
      writeLocalFirebaseUsage(stats);
      return stats;
    }
  } catch {
    // fall back to local cache
  }
  return readLocalFirebaseUsage();
}

export async function trackFirebaseBytes(
  target: 'firestore' | 'rtdb',
  deltaBytes: number
): Promise<void> {
  if (!Number.isFinite(deltaBytes) || deltaBytes === 0) return;

  const local = readLocalFirebaseUsage();
  const nextLocal: FirebaseUsageStats = {
    firestore_bytes:
      target === 'firestore'
        ? Math.max(0, Math.round(local.firestore_bytes + deltaBytes))
        : local.firestore_bytes,
    rtdb_bytes:
      target === 'rtdb'
        ? Math.max(0, Math.round(local.rtdb_bytes + deltaBytes))
        : local.rtdb_bytes,
    updated_at: Date.now(),
  };
  writeLocalFirebaseUsage(nextLocal);

  const active = getActiveWriteFirebase();
  const targetRtdb = active.rtdb || realtimeDb;
  if (IS_DEMO_MODE || !HAS_RTDB || !targetRtdb) return;

  try {
    await runTransaction(
      ref(targetRtdb, 'system_usage/firebase'),
      (current: Partial<FirebaseUsageStats> | null) => {
        const prevFs = Math.max(0, Number(current?.firestore_bytes) || 0);
        const prevRtdb = Math.max(0, Number(current?.rtdb_bytes) || 0);
        return {
          firestore_bytes:
            target === 'firestore' ? Math.max(0, Math.round(prevFs + deltaBytes)) : prevFs,
          rtdb_bytes:
            target === 'rtdb' ? Math.max(0, Math.round(prevRtdb + deltaBytes)) : prevRtdb,
          updated_at: Date.now(),
        };
      }
    );
  } catch {
    // Non-fatal telemetry update
  }
}

// =========================================================================
// FULL-SCREEN "CLEAN FIREBASE" LISTING & PERMANENT DELETION
// =========================================================================
function toYMD(ts: number): string {
  const d = new Date(ts || Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function listCleanableFirebaseItems(): Promise<FirebaseCleanItem[]> {
  const items: FirebaseCleanItem[] = [];

  if (IS_DEMO_MODE || !firestoreDb) {
    try {
      const raw = localStorage.getItem(DEMO_STORE_KEY);
      const demo = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};

      // 1. Chat Messages
      const messagesMap = (demo.messages || {}) as Record<
        string,
        Array<{ id: string; text?: string; sender_name?: string; created_at?: number; image_url?: string }>
      >;
      for (const [chatId, list] of Object.entries(messagesMap)) {
        if (!Array.isArray(list)) continue;
        for (const msg of list) {
          const ts = Number(msg.created_at) || Date.now();
          items.push({
            id: `chat:${chatId}:${msg.id}`,
            category: 'chat',
            title: msg.text?.trim() || (msg.image_url ? 'Image Message' : 'Chat Message'),
            subtitle: `${msg.sender_name || 'Member'} · ${chatId}`,
            date: toYMD(ts),
            timestamp: ts,
            bytes: estimatePayloadBytes(msg),
            refPath: `chat_messages/${chatId}/${msg.id}`,
            source: 'rtdb',
            meta: { chatId, msgId: msg.id },
          });
        }
      }

      // 2. Notes & HW from IndexedDB admin uploads / daily_content
      const uploads = await offlineDb.getAdminUploads();
      for (const u of uploads) {
        const ts = u.created_at || Date.now();
        const key = `${u.class_id}_${u.subject_id}_${u.date}`;
        items.push({
          id: `notes:${key}:${u.id}`,
          category: 'notes_hw',
          title: u.topic_name || `${u.subject_name} Notes`,
          subtitle: `${u.class_name} · ${u.subject_name}`,
          date: u.date || toYMD(ts),
          timestamp: ts,
          bytes: estimatePayloadBytes(u),
          refPath: `daily_content/${key}`,
          source: 'firestore',
          meta: { docKey: key, uploadId: u.id },
        });
      }

      // 3. Activity Logs (hwStats & dailyImageCounts)
      const hwStats = (demo.hwStats || {}) as Record<string, unknown>;
      for (const [hwId, stat] of Object.entries(hwStats)) {
        items.push({
          id: `act:hw:${hwId}`,
          category: 'activity',
          title: `Homework Stat (${hwId})`,
          subtitle: 'RTDB Activity Log',
          date: toYMD(Date.now()),
          timestamp: Date.now(),
          bytes: estimatePayloadBytes(stat),
          refPath: `hw_stats/${hwId}`,
          source: 'rtdb',
          meta: { hwId },
        });
      }
    } catch {
      // ignore
    }

    return items.sort((a, b) => b.timestamp - a.timestamp);
  }

  const active = getActiveWriteFirebase();
  const targetDb = active.firestore || firestoreDb;
  const targetRtdb = active.rtdb || realtimeDb;

  // 1. RTDB Chat Messages
  if (HAS_RTDB && targetRtdb) {
    try {
      const chatSnap = await get(ref(targetRtdb, 'chat_messages'));
      if (chatSnap.exists()) {
        const chats = chatSnap.val() as Record<
          string,
          Record<string, { text?: string; sender_name?: string; created_at?: number; image_url?: string }>
        >;
        for (const [chatId, msgs] of Object.entries(chats || {})) {
          for (const [msgId, msg] of Object.entries(msgs || {})) {
            if (!msg || typeof msg !== 'object') continue;
            const ts = Number(msg.created_at) || Date.now();
            items.push({
              id: `chat:${chatId}:${msgId}`,
              category: 'chat',
              title: msg.text?.trim() || (msg.image_url ? 'Image Message' : 'Chat Message'),
              subtitle: `${msg.sender_name || 'Member'} · ${chatId}`,
              date: toYMD(ts),
              timestamp: ts,
              bytes: estimatePayloadBytes(msg),
              refPath: `chat_messages/${chatId}/${msgId}`,
              source: 'rtdb',
              profileId: active.profileId,
              meta: { chatId, msgId },
            });
          }
        }
      }
    } catch {
      // non-fatal
    }

    // 3. RTDB Activity Logs (hw_stats & personal_image_limits)
    try {
      const hwSnap = await get(ref(targetRtdb, 'hw_stats'));
      if (hwSnap.exists()) {
        const map = hwSnap.val() as Record<string, unknown>;
        for (const [hwId, val] of Object.entries(map || {})) {
          items.push({
            id: `act:hw:${hwId}`,
            category: 'activity',
            title: `Homework Stat (${hwId})`,
            subtitle: 'RTDB Activity Log',
            date: toYMD(Date.now()),
            timestamp: Date.now(),
            bytes: estimatePayloadBytes(val),
            refPath: `hw_stats/${hwId}`,
            source: 'rtdb',
            profileId: active.profileId,
            meta: { hwId },
          });
        }
      }
    } catch {
      // non-fatal
    }

    try {
      const imgLimSnap = await get(ref(targetRtdb, 'personal_image_limits'));
      if (imgLimSnap.exists()) {
        const usersMap = imgLimSnap.val() as Record<string, Record<string, number>>;
        for (const [uid, dates] of Object.entries(usersMap || {})) {
          for (const [dateStr, count] of Object.entries(dates || {})) {
            const ts = Date.parse(`${dateStr}T00:00:00`) || Date.now();
            items.push({
              id: `act:lim:${uid}:${dateStr}`,
              category: 'activity',
              title: `Daily Image Limit Log (${count})`,
              subtitle: `User ${uid.slice(0, 8)} · ${dateStr}`,
              date: dateStr,
              timestamp: ts,
              bytes: estimatePayloadBytes({ uid, dateStr, count }),
              refPath: `personal_image_limits/${uid}/${dateStr}`,
              source: 'rtdb',
              profileId: active.profileId,
            });
          }
        }
      }
    } catch {
      // non-fatal
    }
  }

  // 2. Firestore Notes & HW (daily_content)
  if (targetDb) {
    try {
      const snap = await getDocs(collection(targetDb, 'daily_content'));
      snap.forEach((docSnap) => {
        const data = docSnap.data() as {
          class_id?: string;
          subject_id?: string;
          date?: string;
          note?: { topic_name?: string } | null;
          auto_homework?: unknown[];
          regular_homework?: unknown[];
        };
        const dateStr = data.date || toYMD(Date.now());
        const ts = Date.parse(`${dateStr}T12:00:00`) || Date.now();
        items.push({
          id: `notes:${docSnap.id}`,
          category: 'notes_hw',
          title: data.note?.topic_name || `${data.subject_id || 'Subject'} Daily Content`,
          subtitle: `${data.class_id || ''} · ${data.subject_id || ''}`,
          date: dateStr,
          timestamp: ts,
          bytes: estimatePayloadBytes(data),
          refPath: `daily_content/${docSnap.id}`,
          source: 'firestore',
          profileId: active.profileId,
          meta: { docKey: docSnap.id },
        });
      });
    } catch {
      // non-fatal
    }
  }

  return items.sort((a, b) => b.timestamp - a.timestamp);
}

export async function deleteCleanableFirebaseItems(
  selectedItems: FirebaseCleanItem[]
): Promise<FirebaseUsageStats> {
  if (selectedItems.length === 0) return getFirebaseUsageStats();

  let freedFirestoreBytes = 0;
  let freedRtdbBytes = 0;

  if (IS_DEMO_MODE || !firestoreDb) {
    try {
      const raw = localStorage.getItem(DEMO_STORE_KEY);
      const demo = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      const messagesMap = (demo.messages || {}) as Record<string, Array<{ id: string }>>;
      const hwStats = (demo.hwStats || {}) as Record<string, unknown>;
      const adminUploads = await offlineDb.getAdminUploads();
      const deletedUploadIds = new Set<string>();

      for (const item of selectedItems) {
        if (item.category === 'chat' && item.meta?.chatId && item.meta?.msgId) {
          const arr = messagesMap[item.meta.chatId];
          if (Array.isArray(arr)) {
            messagesMap[item.meta.chatId] = arr.filter((m) => m.id !== item.meta!.msgId);
          }
          await offlineDb.deleteChatMessage(item.meta.msgId);
          freedRtdbBytes += item.bytes;
        } else if (item.category === 'notes_hw') {
          if (item.meta?.uploadId) deletedUploadIds.add(item.meta.uploadId);
          freedFirestoreBytes += item.bytes;
        } else if (item.category === 'activity' && item.meta?.hwId) {
          delete hwStats[item.meta.hwId];
          freedRtdbBytes += item.bytes;
        }
      }

      demo.messages = messagesMap;
      demo.hwStats = hwStats;
      localStorage.setItem(DEMO_STORE_KEY, JSON.stringify(demo));

      if (deletedUploadIds.size > 0) {
        await offlineDb.saveAdminUploads(
          adminUploads.filter((u) => !deletedUploadIds.has(u.id))
        );
      }
    } catch {
      // ignore
    }

    if (freedFirestoreBytes > 0) await trackFirebaseBytes('firestore', -freedFirestoreBytes);
    if (freedRtdbBytes > 0) await trackFirebaseBytes('rtdb', -freedRtdbBytes);
    return getFirebaseUsageStats();
  }

  const active = getActiveWriteFirebase();
  const targetDb = active.firestore || firestoreDb;
  const targetRtdb = active.rtdb || realtimeDb;

  for (const item of selectedItems) {
    try {
      if (item.source === 'rtdb' && targetRtdb) {
        await remove(ref(targetRtdb, item.refPath));
        if (item.category === 'chat' && item.meta?.msgId) {
          await offlineDb.deleteChatMessage(item.meta.msgId);
        }
        freedRtdbBytes += item.bytes;
      } else if (item.source === 'firestore' && targetDb && item.meta?.docKey) {
        await deleteDoc(doc(targetDb, 'daily_content', item.meta.docKey));
        freedFirestoreBytes += item.bytes;
      }
    } catch {
      // Continue deleting remaining selected items
    }
  }

  // Also clear matching entries from local admin uploads cache
  const deletedDocKeys = new Set(
    selectedItems
      .filter((i) => i.category === 'notes_hw' && i.meta?.docKey)
      .map((i) => i.meta!.docKey)
  );
  if (deletedDocKeys.size > 0) {
    const uploads = await offlineDb.getAdminUploads();
    await offlineDb.saveAdminUploads(
      uploads.filter((u) => !deletedDocKeys.has(`${u.class_id}_${u.subject_id}_${u.date}`))
    );
  }

  if (freedFirestoreBytes > 0) await trackFirebaseBytes('firestore', -freedFirestoreBytes);
  if (freedRtdbBytes > 0) await trackFirebaseBytes('rtdb', -freedRtdbBytes);

  return getFirebaseUsageStats();
}
