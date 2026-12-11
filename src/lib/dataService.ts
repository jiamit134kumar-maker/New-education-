import {
  signInWithPopup,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  get,
  limitToLast,
  off,
  onChildAdded,
  onChildChanged,
  onChildRemoved,
  onValue,
  push,
  query,
  ref,
  remove,
  runTransaction,
  set,
  update,
} from 'firebase/database';
import { ADMIN_EMAIL, HAS_RTDB, IS_DEMO_MODE } from '../config';
import { instantCache } from './instantCache';
import { recordOrphanedProfilePhoto } from './cloudinary';
import {
  countUnreadMessagesForStudent,
  getChatLastReadAt,
  markChatRead,
} from './chatReadTracker';
import {
  mirrorWebSettingsLocal,
  normalizeStudioVoiceId,
  normalizeSubjectVoiceMap,
} from './subjectVoices';
import type {
  AdminToolId,
  AdminUploadEntry,
  AdminUserSession,
  AutoHomeworkItem,
  ChatGroup,
  ChatListItem,
  ChatMessage,
  ChatReplyPreview,
  ClassDoc,
  DailyContentDoc,
  DashboardStats,
  DiagramBlueprint,
  HomeworkAttemptStats,
  LiveBanner,
  NoteBlock,
  NoteInlineSegment,
  NotePayload,
  PersonalContact,
  PinnedGroupMessage,
  PromoBanner,
  RegularHomeworkItem,
  SecurityConfig,
  StudentProfile,
  StudioVoiceId,
  SubjectIconKey,
  SubjectItem,
  SubjectVoiceMap,
  TeacherRecord,
  VerificationResult,
} from '../types';
import {
  DEMO_CHAT_GROUPS,
  DEMO_CHAT_PASSWORD_HASH,
  DEMO_CLASSES,
  DEMO_DASHBOARD_STATS,
  DEMO_LIVE_BANNER,
  DEMO_PROMO_BANNERS,
  DEMO_SECURITY_CONFIG,
  DEMO_STUDENTS,
  DEMO_TEACHERS,
  buildDemoDailyContent,
  buildDemoInitialMessages,
  buildDemoPersonalContacts,
  encodeTeacherEmailKey,
  getTodayDateStr,
  getTodayIST,
  hasVerifiedLiveDailyContent,
  isSubjectActiveTodayIST,
  makeAvatarSvg,
} from './demoData';
import {
  OperationType,
  firebaseAuth,
  firestoreDb,
  googleAuthProvider,
  handleFirestoreError,
  realtimeDb,
} from './firebase';
import {
  countSubstantiveNoteBlocks,
  MIN_SUBSTANTIVE_NOTE_BLOCKS,
  parseDefensiveNotePayload,
  sanitizeDiagramBlueprint,
  sanitizeDiagramSvg,
} from './noteParser';
import { sha256Hex, verifySha256 } from './hash';
import { offlineDb } from './offlineDb';
import { isExactNextISTDay, recordStudentScoreDelta } from './leaderboardBadges';
import {
  convertRawTextToNoteBlocks,
  formatAiErrorMessage,
  routeGenerateNotes,
  routeResearchTextTopic,
  routeStage1Scan,
  routeStage2Notes,
  routeStage2Research,
  routeStage3Combined,
  routeStage3Diagrams,
  routeStage3Homework,
  routeVerifyAnswer,
  type RouterMetaResponse,
} from './aiRouter';
import { sanitizeBlockList } from './noteParser';
import { evictCachedMediaByUrl } from './garbageCollector';
import {
  estimatePayloadBytes,
  getActiveWriteFirebase,
  getAllReadableFirebases,
  restoreFromFirestore,
  sanitizeForFirestore,
  trackFirebaseBytes,
} from './firebaseManager';

const DEMO_STORE_KEY = 'sankalp_demo_state_v1';
const CLEANUP_KEY = 'last_chat_cleanup';
const SECURITY_SESSION_KEY = 'sankalp_security_config_v1';

interface DemoState {
  banner: LiveBanner;
  promoBanners?: PromoBanner[];
  teachers?: TeacherRecord[];
  security: SecurityConfig;
  classes: ClassDoc[];
  students: StudentProfile[];
  dashboardStats: DashboardStats;
  groups: ChatGroup[];
  personalContacts: Record<string, PersonalContact[]>;
  messages: Record<string, ChatMessage[]>;
  dailyImageCounts: Record<string, number>;
  hwStats?: Record<string, HomeworkAttemptStats>;
  currentDemoUid: string | null;
}

function loadDemoState(): DemoState {
  try {
    const raw = localStorage.getItem(DEMO_STORE_KEY);
    if (raw) {
      return JSON.parse(raw) as DemoState;
    }
  } catch {
    // ignore corrupt localStorage
  }

  const defaultStudent = DEMO_STUDENTS[0];
  const initialContacts = buildDemoPersonalContacts(defaultStudent.uid);
  const initialMessages = buildDemoInitialMessages(
    defaultStudent.uid,
    defaultStudent.full_name,
    defaultStudent.avatar_url
  );

  const fresh: DemoState = {
    banner: DEMO_LIVE_BANNER,
    promoBanners: DEMO_PROMO_BANNERS,
    teachers: DEMO_TEACHERS,
    security: DEMO_SECURITY_CONFIG,
    classes: DEMO_CLASSES,
    students: DEMO_STUDENTS,
    dashboardStats: DEMO_DASHBOARD_STATS,
    groups: DEMO_CHAT_GROUPS,
    personalContacts: {
      [defaultStudent.uid]: initialContacts,
    },
    messages: initialMessages,
    dailyImageCounts: {},
    currentDemoUid: null,
  };
  saveDemoState(fresh);
  return fresh;
}

function saveDemoState(state: DemoState): void {
  try {
    localStorage.setItem(DEMO_STORE_KEY, JSON.stringify(state));
  } catch {
    // ignore quota errors
  }
}

// In-memory subscribers for local/fallback real-time chat updates when RTDB is not configured
const demoChatListeners = new Map<string, Set<(msgs: ChatMessage[]) => void>>();

function notifyDemoChat(chatId: string, messages: ChatMessage[]) {
  const listeners = demoChatListeners.get(chatId);
  if (!listeners) return;
  for (const cb of listeners) {
    cb([...messages].sort((a, b) => a.created_at - b.created_at));
  }
}

function ensureLocalChatSeeded(student: StudentProfile): DemoState {
  const state = loadDemoState();
  if (!state.personalContacts[student.uid]) {
    const seededContacts = buildDemoPersonalContacts(student.uid);
    state.personalContacts[student.uid] = seededContacts;
    if (seededContacts[0] && !state.messages[seededContacts[0].chat_id]) {
      const seededMsgs = buildDemoInitialMessages(
        student.uid,
        student.full_name,
        student.avatar_url
      );
      state.messages[seededContacts[0].chat_id] =
        seededMsgs[seededContacts[0].chat_id] || [];
    }
    saveDemoState(state);
  }
  return state;
}

export interface AuthUserBasic {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
}

export type StudentStatusCheckResult =
  | { state: 'new'; authUser: AuthUserBasic }
  | { state: 'active'; profile: StudentProfile }
  | { state: 'frozen'; profile: StudentProfile }
  | { state: 'exited'; profile: StudentProfile };

export const dataService = {
  // =========================================================================
  // 1. LIVE BANNER (RTDB when configured, graceful local cache fallback)
  // =========================================================================
  async getLiveBanner(): Promise<LiveBanner> {
    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      void offlineDb.setCachedBanner(state.banner);
      return state.banner;
    }

    const cached = await offlineDb.getCachedBanner();
    try {
      const snap = await get(ref(realtimeDb, 'live_banner'));
      if (snap.exists()) {
        const banner = snap.val() as LiveBanner;
        void offlineDb.setCachedBanner(banner);
        return banner;
      }
    } catch {
      if (cached) return cached;
    }
    return cached || DEMO_LIVE_BANNER;
  },

  // =========================================================================
  // 2. SECURITY CONFIG (Firestore app_security/config, cached in sessionStorage)
  // =========================================================================
  async getSecurityConfig(): Promise<SecurityConfig> {
    try {
      const cached = sessionStorage.getItem(SECURITY_SESSION_KEY);
      if (cached) return JSON.parse(cached) as SecurityConfig;
    } catch {
      // ignore
    }

    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      sessionStorage.setItem(SECURITY_SESSION_KEY, JSON.stringify(state.security));
      mirrorWebSettingsLocal({
        site_name: state.security.site_name,
        subject_voices: normalizeSubjectVoiceMap(state.security.subject_voices),
      });
      return state.security;
    }

    const path = 'app_security/config';
    try {
      const snap = await getDoc(doc(firestoreDb, 'app_security', 'config'));
      if (snap.exists()) {
        const cfg = snap.data() as SecurityConfig;
        sessionStorage.setItem(SECURITY_SESSION_KEY, JSON.stringify(cfg));
        mirrorWebSettingsLocal({
          site_name: cfg.site_name,
          subject_voices: normalizeSubjectVoiceMap(cfg.subject_voices),
        });
        return cfg;
      }
    } catch (error) {
      if (navigator.onLine) {
        handleFirestoreError(error, OperationType.GET, path);
      }
    }
    return DEMO_SECURITY_CONFIG;
  },

  // =========================================================================
  // 3. AUTHENTICATION & ACCOUNT STATUS GATE (Firebase Auth + Firestore)
  // =========================================================================
  async signInWithGoogleStudent(demoModeAccount?: 'existing' | 'new'): Promise<AuthUserBasic> {
    if (IS_DEMO_MODE) {
      const state = loadDemoState();
      const registeredUid = localStorage.getItem('sankalp_demo_registered');
      if (demoModeAccount === 'new' || (!registeredUid && !state.currentDemoUid)) {
        const uid = `stu_demo_${Date.now()}`;
        return {
          uid,
          email: `student.${Math.floor(100 + Math.random() * 900)}@gmail.com`,
          displayName: '',
          photoURL: makeAvatarSvg('ST', '#2563EB'),
        };
      }
      const existing =
        state.students.find((s) => s.uid === (state.currentDemoUid || registeredUid)) ||
        state.students[0];
      return {
        uid: existing.uid,
        email: existing.email,
        displayName: existing.full_name,
        photoURL: existing.avatar_url,
      };
    }

    if (!firebaseAuth || !googleAuthProvider) {
      throw new Error('Firebase Auth is not configured.');
    }

    const result = await signInWithPopup(firebaseAuth, googleAuthProvider);
    const fbUser: FirebaseUser = result.user;

    return {
      uid: fbUser.uid,
      email: fbUser.email || '',
      displayName: fbUser.displayName || '',
      photoURL:
        fbUser.photoURL || makeAvatarSvg(fbUser.displayName || 'ST', '#2563EB'),
    };
  },

  async checkStudentStatus(authUser: AuthUserBasic): Promise<StudentStatusCheckResult> {
    if (IS_DEMO_MODE) {
      const state = loadDemoState();
      const student = state.students.find((s) => s.uid === authUser.uid);
      if (!student) {
        return { state: 'new', authUser };
      }

      if (student.status === 'frozen') {
        if (student.frozen_until && student.frozen_until <= Date.now()) {
          student.status = 'active';
          student.frozen_until = null;
          saveDemoState(state);
        } else {
          return { state: 'frozen', profile: student };
        }
      }

      if (student.status === 'exited') {
        return { state: 'exited', profile: student };
      }

      state.currentDemoUid = student.uid;
      saveDemoState(state);
      await offlineDb.saveCachedProfile(student);
      return { state: 'active', profile: student };
    }

    if (!firestoreDb) throw new Error('Firestore not initialized');

    const path = `students/${authUser.uid}`;
    const refDoc = doc(firestoreDb, 'students', authUser.uid);
    let snap;
    try {
      snap = await getDoc(refDoc);
    } catch (error) {
      const cached = await offlineDb.getCachedProfile(authUser.uid);
      if (cached && !navigator.onLine) {
        return { state: 'active', profile: cached };
      }
      handleFirestoreError(error, OperationType.GET, path);
    }

    if (!snap.exists()) {
      return { state: 'new', authUser };
    }

    const profile = {
      uid: authUser.uid,
      ...(snap.data() as Omit<StudentProfile, 'uid'>),
    };

    if (profile.status === 'frozen') {
      if (profile.frozen_until && profile.frozen_until <= Date.now()) {
        try {
          await updateDoc(refDoc, { status: 'active', frozen_until: null });
        } catch (error) {
          handleFirestoreError(error, OperationType.UPDATE, path);
        }
        profile.status = 'active';
        profile.frozen_until = null;
      } else {
        return { state: 'frozen', profile };
      }
    }

    if (profile.status === 'exited') {
      if (firebaseAuth) await signOut(firebaseAuth);
      return { state: 'exited', profile };
    }

    await offlineDb.saveCachedProfile(profile);
    return { state: 'active', profile };
  },

  async signOutStudent(uid?: string): Promise<void> {
    if (uid) {
      await offlineDb.clearCachedProfile(uid);
    }
    if (IS_DEMO_MODE) {
      const state = loadDemoState();
      state.currentDemoUid = null;
      saveDemoState(state);
      return;
    }
    if (firebaseAuth) {
      await signOut(firebaseAuth);
    }
  },

  // =========================================================================
  // 4. PROFILE SETUP (Page 1)
  // =========================================================================
  async getClassesList(): Promise<ClassDoc[]> {
    const cached = await offlineDb.getCachedClasses();
    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      void offlineDb.saveCachedClasses(state.classes);
      return state.classes;
    }

    if (cached.length > 0 && !navigator.onLine) {
      return cached;
    }

    const path = 'classes';
    try {
      const snap = await getDocs(collection(firestoreDb, path));
      const classes: ClassDoc[] = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<ClassDoc, 'id'>) }))
        .sort((a, b) => a.sort_order - b.sort_order);
      if (classes.length > 0) {
        void offlineDb.saveCachedClasses(classes);
        return classes;
      }
    } catch (error) {
      if (navigator.onLine) {
        handleFirestoreError(error, OperationType.LIST, path);
      }
    }
    return cached.length ? cached : DEMO_CLASSES;
  },

  async completeStudentProfile(params: {
    authUser: AuthUserBasic;
    fullName: string;
    classId: string;
    mobileNumber: string;
  }): Promise<StudentProfile> {
    const cleanName = params.fullName.trim().slice(0, 100);
    const cleanMobile = params.mobileNumber.replace(/\D/g, '').slice(0, 10);
    const userCode = `EDU${Math.floor(1000 + Math.random() * 9000)}`;
    const initials = cleanName
      .split(/\s+/)
      .map((w) => w[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();

    const safeAvatar =
      params.authUser.photoURL && params.authUser.photoURL.length <= 2048
        ? params.authUser.photoURL
        : makeAvatarSvg(initials || 'ST', '#2563EB');

    const profile: StudentProfile = {
      uid: params.authUser.uid,
      user_code: userCode,
      email: params.authUser.email,
      full_name: cleanName,
      class_id: params.classId,
      mobile_number: cleanMobile,
      avatar_url: safeAvatar,
      chat_password_hash: DEMO_CHAT_PASSWORD_HASH,
      status: 'active',
      frozen_until: null,
      exited_at: null,
      progress_score: 0,
      weekly_score: 0,
      progress_trend: 'flat',
      joined_at: Date.now(),
    };

    if (IS_DEMO_MODE) {
      const state = loadDemoState();
      state.students = [profile, ...state.students.filter((s) => s.uid !== profile.uid)];
      state.dashboardStats.total_students += 1;
      state.currentDemoUid = profile.uid;
      const seededContacts = buildDemoPersonalContacts(profile.uid);
      state.personalContacts[profile.uid] = seededContacts;
      if (seededContacts[0]) {
        const seededMsgs = buildDemoInitialMessages(
          profile.uid,
          profile.full_name,
          profile.avatar_url
        );
        state.messages[seededContacts[0].chat_id] =
          seededMsgs[seededContacts[0].chat_id] || [];
      }
      saveDemoState(state);
      try {
        localStorage.setItem('sankalp_demo_registered', profile.uid);
      } catch {
        // ignore
      }
      await offlineDb.saveCachedProfile(profile);
      return profile;
    }

    if (firestoreDb) {
      const studentPath = `students/${profile.uid}`;
      try {
        await setDoc(doc(firestoreDb, 'students', profile.uid), profile);
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, studentPath);
      }

      // Atomically increment dashboard_stats.total_students if stats doc exists
      try {
        await updateDoc(doc(firestoreDb, 'app_meta', 'dashboard_stats'), {
          total_students: increment(1),
        });
      } catch {
        // Fresh database may not have dashboard_stats seeded yet
      }
    }

    if (HAS_RTDB && realtimeDb) {
      await set(ref(realtimeDb, `user_codes/${userCode}`), {
        uid: profile.uid,
        full_name: profile.full_name,
        avatar_url: profile.avatar_url,
        chat_password_hash: profile.chat_password_hash,
      });
    } else {
      ensureLocalChatSeeded(profile);
    }

    await offlineDb.saveCachedProfile(profile);
    return profile;
  },

  // =========================================================================
  // 5. HOME SUBJECTS — 0-READ CACHE-FIRST + STRICT CLASS ISOLATION
  // =========================================================================
  async enrichSubjectsWithTodayTopics(cls: ClassDoc): Promise<ClassDoc> {
    const todayIST = getTodayIST();
    const enriched = await Promise.all(
      (cls.subjects || []).map(async (sub) => {
        const cachedDaily = await offlineDb.getCachedDailyContent(
          `${cls.id}_${sub.id}_${todayIST}`
        );
        const cachedHasLive = hasVerifiedLiveDailyContent(cachedDaily);
        const cachedTopic = cachedDaily?.note?.topic_name?.trim();

        // 1. If local IndexedDB has verified live content for today IST, surface it immediately (0 Firestore reads)
        if (cachedHasLive) {
          return {
            ...sub,
            last_live_date: todayIST,
            has_live_content: true,
            today_class_status: true,
            has_new_note: true,
            today_topic: cachedTopic || sub.today_topic?.trim() || '',
          };
        }

        // 2. If today's cached daily record explicitly exists as empty (deleted / no content today), force inactive
        if (cachedDaily && !cachedHasLive) {
          return {
            ...sub,
            today_class_status: false,
            has_new_note: false,
            has_live_content: false,
            today_topic: '',
            ...(sub.last_live_date === todayIST ? { last_live_date: '' } : {}),
          };
        }

        // 3. Strictly verify subject metadata against Today's IST date (0 extra Firestore reads)
        if (!isSubjectActiveTodayIST(sub, todayIST)) {
          return {
            ...sub,
            today_class_status: false,
            has_new_note: false,
            has_live_content: false,
            today_topic: '',
          };
        }

        return {
          ...sub,
          today_class_status: true,
          has_new_note: true,
          has_live_content: true,
        };
      })
    );
    return { ...cls, subjects: enriched };
  },

  async getClassSubjectsCacheFirst(
    classId: string,
    onFreshData?: (cls: ClassDoc) => void
  ): Promise<ClassDoc | null> {
    const cached = await offlineDb.getCachedClass(classId);

    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const found = state.classes.find((c) => c.id === classId) || state.classes[0];
      if (found) {
        const enriched = await this.enrichSubjectsWithTodayTopics(found);
        void offlineDb.saveCachedClass(enriched);
        return enriched;
      }
      return cached ? this.enrichSubjectsWithTodayTopics(cached) : null;
    }

    const syncRemote = async () => {
      if (!navigator.onLine || !firestoreDb) return;
      let remoteVersion = 0;
      if (HAS_RTDB && realtimeDb) {
        try {
          const verSnap = await get(ref(realtimeDb, `meta/versions/${classId}`));
          if (verSnap.exists()) {
            remoteVersion = Number(verSnap.val()) || 0;
          }
        } catch {
          // ignore RTDB version check error
        }
      }
      const localVersion = (await offlineDb.getMeta<number>(`ver_class_${classId}`)) || 0;

      if (!cached || remoteVersion > localVersion) {
        const path = `classes/${classId}`;
        try {
          const snap = await getDoc(doc(firestoreDb, 'classes', classId));
          if (snap.exists()) {
            const cls: ClassDoc = await this.enrichSubjectsWithTodayTopics({
              id: snap.id,
              ...(snap.data() as Omit<ClassDoc, 'id'>),
            });
            await offlineDb.saveCachedClass(cls);
            await offlineDb.setMeta(`ver_class_${classId}`, remoteVersion || Date.now());
            onFreshData?.(cls);
            return;
          }
        } catch (error) {
          if (!cached) {
            handleFirestoreError(error, OperationType.GET, path);
          }
        }
      }
    };

    if (cached) {
      void syncRemote();
      return this.enrichSubjectsWithTodayTopics(cached);
    }

    await syncRemote();
    const afterSync = await offlineDb.getCachedClass(classId);
    if (afterSync) return this.enrichSubjectsWithTodayTopics(afterSync);

    // Fallback default syllabus preview until Admin seeds Firestore classes
    const fallbackClass =
      DEMO_CLASSES.find((c) => c.id === classId) || DEMO_CLASSES[0];
    return fallbackClass;
  },

  async forceRefreshClassSubjects(classId: string): Promise<ClassDoc | null> {
    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const found = state.classes.find((c) => c.id === classId) || state.classes[0];
      if (!found) return null;
      const enriched = await this.enrichSubjectsWithTodayTopics(found);
      await offlineDb.saveCachedClass(enriched);
      return enriched;
    }

    if (!navigator.onLine) {
      const cached = await offlineDb.getCachedClass(classId);
      return cached ? this.enrichSubjectsWithTodayTopics(cached) : null;
    }

    try {
      const snap = await getDoc(doc(firestoreDb, 'classes', classId));
      if (snap.exists()) {
        const cls: ClassDoc = await this.enrichSubjectsWithTodayTopics({
          id: snap.id,
          ...(snap.data() as Omit<ClassDoc, 'id'>),
        });
        await offlineDb.saveCachedClass(cls);
        await offlineDb.setMeta(`ver_class_${classId}`, Date.now());
        return cls;
      }
    } catch {
      // Fall back silently to local cache if network hiccups during pull-to-refresh
    }

    const cached = await offlineDb.getCachedClass(classId);
    return cached ? this.enrichSubjectsWithTodayTopics(cached) : null;
  },

  /**
   * Quiet background pre-cache of today's notes & homework for all subjects in a student's class.
   * Performs 0 Firestore reads for subjects already cached for today's version.
   */
  async precacheTodayClassContent(classId: string, subjects: SubjectItem[]): Promise<void> {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (!classId || !Array.isArray(subjects) || subjects.length === 0) return;

    const today = getTodayDateStr();
    let remoteVersion = 0;
    if (!IS_DEMO_MODE && HAS_RTDB && realtimeDb) {
      try {
        const verSnap = await get(ref(realtimeDb, `meta/versions/${classId}`));
        if (verSnap.exists()) remoteVersion = Number(verSnap.val()) || 0;
      } catch {
        // ignore
      }
    }

    for (const sub of subjects) {
      if (typeof navigator !== 'undefined' && !navigator.onLine) break;
      const key = `${classId}_${sub.id}_${today}`;
      try {
        const cached = await offlineDb.getCachedDailyContent(key);
        const localVer = (await offlineDb.getMeta<number>(`ver_daily_${key}`)) || 0;
        if (cached && (IS_DEMO_MODE || remoteVersion <= localVer)) {
          continue; // Already cached & up to date -> 0 reads
        }
        await this.getDailyContent(classId, sub.id, today);
      } catch {
        // Silently ignore individual subject pre-cache errors
      }
    }
  },

  // =========================================================================
  // 6. SUBJECT DETAIL — BUNDLED 1-READ DAILY CONTENT + STRICT CLASS ISOLATION
  // =========================================================================
  async getDailyContent(
    classId: string,
    subjectId: string,
    date: string
  ): Promise<DailyContentDoc> {
    const key = `${classId}_${subjectId}_${date}`;
    const cached = await offlineDb.getCachedDailyContent(key);

    if (IS_DEMO_MODE || !firestoreDb) {
      if (cached) return cached;
      const docData = buildDemoDailyContent(classId, subjectId, date);
      void offlineDb.saveCachedDailyContent(docData);
      return docData;
    }

    let remoteVersion = 0;
    if (navigator.onLine && HAS_RTDB && realtimeDb) {
      try {
        const verSnap = await get(ref(realtimeDb, `meta/versions/${classId}`));
        if (verSnap.exists()) remoteVersion = Number(verSnap.val()) || 0;
      } catch {
        // ignore
      }
    }
    const localVersion = (await offlineDb.getMeta<number>(`ver_daily_${key}`)) || 0;

    if (cached && (!navigator.onLine || remoteVersion <= localVersion)) {
      return cached;
    }

    if (navigator.onLine) {
      const path = `daily_content/${key}`;
      const readableShards = getAllReadableFirebases();
      let lastErr: unknown = null;
      for (const shard of readableShards) {
        if (!shard.firestore) continue;
        try {
          const snap = await getDoc(doc(shard.firestore, 'daily_content', key));
          if (snap.exists()) {
            const restored = restoreFromFirestore(
              snap.data() as Omit<DailyContentDoc, 'key' | 'class_id' | 'subject_id' | 'date'>
            );
            const data: DailyContentDoc = {
              key,
              class_id: classId,
              subject_id: subjectId,
              date,
              ...restored,
            };
            await offlineDb.saveCachedDailyContent(data);
            await offlineDb.setMeta(`ver_daily_${key}`, remoteVersion || Date.now());
            return data;
          }
        } catch (error) {
          lastErr = error;
        }
      }
      if (lastErr && !cached) {
        handleFirestoreError(lastErr, OperationType.GET, path);
      }
    }

    if (cached) return cached;

    // Clean empty-day document when no notes or homework exist on the selected date
    return {
      key,
      class_id: classId,
      subject_id: subjectId,
      date,
      note: null,
      auto_homework: [],
      regular_homework: [],
    };
  },

  async recordStudentActivity(
    uid: string,
    activityType: 'note_read' | 'hw_correct' | 'hw_wrong',
    uniqueId: string,
    points: number
  ): Promise<StudentProfile | null> {
    // Prevent score farming: note_read and hw_correct can only award points ONCE per unique item
    if (activityType === 'note_read' || activityType === 'hw_correct') {
      const seenKey = `act_${uid}_${activityType}_${uniqueId}`;
      const alreadyDone = await offlineDb.getMeta<boolean>(seenKey);
      if (alreadyDone) return offlineDb.getCachedProfile(uid);
      await offlineDb.setMeta(seenKey, true);
    }

    // Exact scoring bounds: +10 correct, -2.5 wrong (1/4 negative marking), 0 unattempted
    const safePoints = Math.max(-10, Math.min(10, Math.round(points * 10) / 10));
    if (safePoints === 0) return offlineDb.getCachedProfile(uid);

    const today = getTodayDateStr();
    const cached = await offlineDb.getCachedProfile(uid);

    // Silent Internal Auto-Homework Consistency Reward (IST YYYY-MM-DD, 100% internal — ZERO UI clutter)
    const isHomeworkActivity = activityType === 'hw_correct' || activityType === 'hw_wrong';
    let silentMilestoneBonus = 0;
    let nextHwDate = cached?.last_hw_date;
    let nextHwStreak = cached?.hw_streak_days;
    let nextHwMilestone = cached?.last_hw_milestone_awarded;

    if (isHomeworkActivity) {
      const todayIST = getTodayIST();
      const consistencyKey = `hw_consistency_${uid}`;
      const storedConsistency = await offlineDb.getMeta<{
        last_hw_date?: string;
        hw_streak_days?: number;
        last_hw_milestone_awarded?: number;
      }>(consistencyKey);

      const prevDate = storedConsistency?.last_hw_date || cached?.last_hw_date || '';
      let streak = storedConsistency?.hw_streak_days ?? cached?.hw_streak_days ?? 0;
      let lastMilestone =
        storedConsistency?.last_hw_milestone_awarded ?? cached?.last_hw_milestone_awarded ?? 0;

      if (todayIST === prevDate) {
        // Already submitted Auto-Homework today (IST) -> do NOT double-increment streak
        streak = Math.max(1, streak);
      } else if (prevDate && isExactNextISTDay(prevDate, todayIST)) {
        // Exact consecutive calendar day (IST) -> increment streak
        streak = Math.max(1, streak) + 1;
      } else {
        // First submission or missed 1+ days -> reset streak to 1
        streak = 1;
        lastMilestone = 0;
      }

      // Silent +10 points strictly once at 3 days, 7 days, and every 7-day multiple (14, 21, 28...)
      const isMilestoneDay = streak === 3 || (streak >= 7 && streak % 7 === 0);
      if (isMilestoneDay && streak > lastMilestone) {
        silentMilestoneBonus = 10;
        lastMilestone = streak;
      }

      nextHwDate = todayIST;
      nextHwStreak = streak;
      nextHwMilestone = lastMilestone;

      await offlineDb.setMeta(consistencyKey, {
        last_hw_date: nextHwDate,
        hw_streak_days: nextHwStreak,
        last_hw_milestone_awarded: nextHwMilestone,
      });
    }

    const totalScoreDelta = Math.round((safePoints + silentMilestoneBonus) * 10) / 10;

    // 1. Update local IndexedDB daily Activity Graph timeline + net trend (0 reads/writes)
    const { todayScore, weeklyAvg, trend } = await offlineDb.recordDailyActivityPoint(
      uid,
      today,
      safePoints,
      cached?.progress_score || 0
    );

    const nextTotalScore = isHomeworkActivity
      ? Math.max(0, Math.round(((cached?.total_test_score || 0) + totalScoreDelta) * 10) / 10)
      : cached?.total_test_score;

    let updatedProfile: StudentProfile | null = null;
    if (cached) {
      updatedProfile = {
        ...cached,
        progress_score: todayScore,
        weekly_score: weeklyAvg,
        progress_trend: trend,
        ...(isHomeworkActivity
          ? {
              total_test_score: nextTotalScore,
              last_hw_date: nextHwDate,
              hw_streak_days: nextHwStreak,
              last_hw_milestone_awarded: nextHwMilestone,
            }
          : {}),
      };
      await offlineDb.saveCachedProfile(updatedProfile);
    }

    // Update unlimited All-Time Total & Weekly IST Score + 1KB RTDB Badge Registry (0 Firestore reads!)
    if (isHomeworkActivity && totalScoreDelta !== 0) {
      const displayName = cached?.full_name || 'Student';
      const displayAvatar = cached?.avatar_url || makeAvatarSvg(displayName, '#2563EB');
      void recordStudentScoreDelta({
        uid,
        name: displayName,
        avatar: displayAvatar,
        userCode: cached?.user_code,
        className: cached?.class_id,
        delta: totalScoreDelta,
      });
    }

    if (IS_DEMO_MODE) {
      const state = loadDemoState();
      const stu = state.students.find((s) => s.uid === uid);
      if (stu) {
        stu.progress_score = todayScore;
        stu.weekly_score = weeklyAvg;
        stu.progress_trend = trend;
        if (isHomeworkActivity) {
          stu.total_test_score = nextTotalScore;
          stu.last_hw_date = nextHwDate;
          stu.hw_streak_days = nextHwStreak;
          stu.last_hw_milestone_awarded = nextHwMilestone;
        }
        updatedProfile = { ...stu };
        saveDemoState(state);
      }
      return updatedProfile;
    }

    // 2. Sync summary scores to Firestore: immediate for homework results, once/day for note_read
    const syncKey = `last_summary_sync_${uid}`;
    const lastSyncedDay = await offlineDb.getMeta<string>(syncKey);
    const shouldSyncNow =
      activityType === 'hw_correct' ||
      activityType === 'hw_wrong' ||
      lastSyncedDay !== today;

    if (shouldSyncNow && firestoreDb && navigator.onLine) {
      const path = `students/${uid}`;
      const baseProgress = cached?.progress_score || 0;
      const baseWeekly = cached?.weekly_score || 0;
      const boundedProgress =
        Math.round(
          Math.min(100, Math.max(0, Math.min(baseProgress + 10, Math.max(baseProgress - 10, todayScore)))) * 10
        ) / 10;
      const boundedWeekly =
        Math.round(
          Math.min(100, Math.max(0, Math.min(baseWeekly + 10, Math.max(baseWeekly - 10, weeklyAvg)))) * 10
        ) / 10;
      try {
        await updateDoc(doc(firestoreDb, 'students', uid), {
          progress_score: boundedProgress,
          weekly_score: boundedWeekly,
          progress_trend: trend,
          ...(isHomeworkActivity
            ? {
                total_test_score: nextTotalScore ?? 0,
                last_hw_date: nextHwDate || today,
                hw_streak_days: nextHwStreak ?? 1,
                last_hw_milestone_awarded: nextHwMilestone ?? 0,
              }
            : {}),
        });
        await offlineDb.setMeta(syncKey, today);
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path);
      }
    }

    return updatedProfile;
  },

  // =========================================================================
  // 6B. PROFILE PAGE — USER ID UNIQUENESS, FIRST-TIME SETUP & PENCIL EDIT
  // =========================================================================
  async checkUserCodeAvailability(rawCode: string, currentUid: string): Promise<boolean> {
    const code = rawCode.trim().toUpperCase();
    if (!/^[A-Z0-9_\-]{4,16}$/.test(code)) return false;

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const taken = state.students.some(
        (s) => s.user_code.toUpperCase() === code && s.uid !== currentUid
      );
      return !taken;
    }

    try {
      const snap = await get(ref(realtimeDb, `user_codes/${code}`));
      if (!snap.exists()) return true;
      const val = snap.val() as { uid?: string };
      return val.uid === currentUid;
    } catch {
      return false;
    }
  },

  async generateUniqueUserCodeSuggestions(
    fullName: string,
    currentUid: string
  ): Promise<string[]> {
    const cleanBase = fullName
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '')
      .slice(0, 8);
    const prefix = cleanBase.length >= 3 ? cleanBase : 'STUDENT';
    const yearSuffix = String(new Date().getFullYear()).slice(-2);

    const candidates = [
      `${prefix}${Math.floor(10 + Math.random() * 89)}`,
      `${prefix}_${yearSuffix}${Math.floor(1 + Math.random() * 9)}`,
      `${prefix.slice(0, 5)}${Math.floor(100 + Math.random() * 899)}`,
      `${prefix}_${Math.floor(100 + Math.random() * 899)}`,
      `EDU_${prefix.slice(0, 5)}${Math.floor(10 + Math.random() * 89)}`,
    ];

    const unique: string[] = [];
    for (const c of candidates) {
      if (unique.length >= 3) break;
      const code = c.slice(0, 16);
      if (unique.includes(code)) continue;
      const available = await this.checkUserCodeAvailability(code, currentUid);
      if (available) unique.push(code);
    }
    return unique;
  },

  async setupProfileUserIdAndPassword(params: {
    student: StudentProfile;
    userCode: string;
    plainPassword: string;
  }): Promise<StudentProfile> {
    const code = params.userCode.trim().toUpperCase();
    if (!/^[A-Z0-9_\-]{4,16}$/.test(code)) {
      throw new Error('User ID must be 4–16 letters, numbers, _ or -');
    }
    if (params.plainPassword.length < 4 || params.plainPassword.length > 8) {
      throw new Error('Chat Password must be 4 to 8 characters');
    }

    const available = await this.checkUserCodeAvailability(code, params.student.uid);
    if (!available) {
      throw new Error('This User ID is already taken');
    }

    const passwordHash = await sha256Hex(params.plainPassword);
    const oldCode = params.student.user_code;

    const updated: StudentProfile = {
      ...params.student,
      user_code: code,
      chat_password_hash: passwordHash,
      user_code_locked: true,
    };

    if (IS_DEMO_MODE) {
      const state = loadDemoState();
      state.students = state.students.map((s) => (s.uid === updated.uid ? updated : s));
      saveDemoState(state);
    } else if (firestoreDb) {
      const path = `students/${updated.uid}`;
      try {
        await updateDoc(doc(firestoreDb, 'students', updated.uid), {
          user_code: code,
          chat_password_hash: passwordHash,
          user_code_locked: true,
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path);
      }
    }

    if (HAS_RTDB && realtimeDb) {
      if (oldCode && oldCode.toUpperCase() !== code) {
        void remove(ref(realtimeDb, `user_codes/${oldCode.toUpperCase()}`)).catch(() => {});
      }
      await set(ref(realtimeDb, `user_codes/${code}`), {
        uid: updated.uid,
        full_name: updated.full_name,
        avatar_url: updated.avatar_url,
        chat_password_hash: passwordHash,
      });
    }

    // Store user's own chat password ONLY locally on their device in IndexedDB for 1-tap copy
    await offlineDb.saveOwnChatPassword(updated.uid, params.plainPassword);
    await offlineDb.saveCachedProfile(updated);
    return updated;
  },

  async updateStudentProfile(params: {
    student: StudentProfile;
    fullName: string;
    avatarUrl: string;
    newChatPassword?: string;
  }): Promise<StudentProfile> {
    const cleanName = params.fullName.trim().slice(0, 100);
    if (cleanName.length < 2) {
      throw new Error('Full Name must be at least 2 characters');
    }

    const safeAvatar =
      params.avatarUrl && params.avatarUrl.length <= 2048
        ? params.avatarUrl
        : params.student.avatar_url;

    let nextHash = params.student.chat_password_hash;
    if (params.newChatPassword && params.newChatPassword.length > 0) {
      if (params.newChatPassword.length < 4 || params.newChatPassword.length > 8) {
        throw new Error('Chat Password must be 4 to 8 characters');
      }
      nextHash = await sha256Hex(params.newChatPassword);
    }

    const updated: StudentProfile = {
      ...params.student,
      full_name: cleanName,
      avatar_url: safeAvatar,
      chat_password_hash: nextHash,
    };

    if (IS_DEMO_MODE) {
      const state = loadDemoState();
      state.students = state.students.map((s) => (s.uid === updated.uid ? updated : s));
      saveDemoState(state);
    } else if (firestoreDb) {
      const path = `students/${updated.uid}`;
      try {
        await updateDoc(doc(firestoreDb, 'students', updated.uid), {
          full_name: cleanName,
          avatar_url: safeAvatar,
          chat_password_hash: nextHash,
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path);
      }
    }

    if (HAS_RTDB && realtimeDb) {
      await set(ref(realtimeDb, `user_codes/${updated.user_code.toUpperCase()}`), {
        uid: updated.uid,
        full_name: cleanName,
        avatar_url: safeAvatar,
        chat_password_hash: nextHash,
      });
    }

    if (params.newChatPassword && params.newChatPassword.length >= 4) {
      await offlineDb.saveOwnChatPassword(updated.uid, params.newChatPassword);
    }
    if (safeAvatar !== params.student.avatar_url) {
      void evictCachedMediaByUrl(params.student.avatar_url);
      void recordOrphanedProfilePhoto({
        url: params.student.avatar_url,
        uid: updated.uid,
      });
    }
    instantCache.setStudentProfile(updated);
    await offlineDb.saveCachedProfile(updated);
    return updated;
  },

  // =========================================================================
  // 7. ZERO-STORAGE ANSWER PHOTO VERIFICATION (Server-Side Gemini Vision)
  // =========================================================================
  async verifyAnswerPhoto(params: {
    imageBase64: string;
    mimeType: string;
    questionText: string;
    expectedAnswer: string;
  }): Promise<VerificationResult> {
    const { ok, data } = await routeVerifyAnswer(params);

    if (data.demoFallback) {
      await new Promise((r) => window.setTimeout(r, 1100));
      const hasAnswer = Boolean(params.expectedAnswer?.trim());
      // Realistic demo evaluator (alternates clearly so both Correct and Wrong + Look More can be tested when no API key is set)
      const isCorrect = params.imageBase64.length % 2 === 0;
      if (isCorrect) {
        const reason = hasAnswer
          ? `शाबाश! आपकी कॉपी में लिखा गया अंतिम उत्तर (${params.expectedAnswer}) और हल करने की विधि बिल्कुल सही है।`
          : 'शाबाश! आपने प्रश्न को सही सूत्र और स्वच्छ चरणों के साथ हल किया है।';
        return {
          isCorrect: true,
          shortReason: reason,
          stepByStepSolution: hasAnswer
            ? `सही उत्तर: ${params.expectedAnswer}\nसभी चरण क्रमबद्ध और स्पष्ट हैं।`
            : 'आपके द्वारा लिखे गए सभी चरण बिल्कुल सही हैं।',
          feedback: reason,
        };
      }

      const shortReason =
        'आपकी कॉपी के अंतिम चरण में गणना या चिह्न (sign) की हल्की त्रुटि है, जिससे उत्तर अपेक्षित मान से मेल नहीं खा रहा।';
      const stepByStepSolution = hasAnswer
        ? `प्रश्न: ${params.questionText}\n\nचरण 1: दिए गए मानों और सूत्र को साफ़-साफ़ लिखें।\nचरण 2: प्रत्येक पद को सावधानी से सरल करें और चिह्न (+ / -) की जाँच करें।\nचरण 3: अंतिम सही उत्तर प्राप्त होता है — ${params.expectedAnswer}।`
        : `प्रश्न: ${params.questionText}\n\nचरण 1: प्रश्न के मुख्य तथ्य और सूत्र लिखें।\nचरण 2: क्रमबद्ध गणना करके अंतिम उत्तर की दोबारा पुष्टि करें।`;
      return {
        isCorrect: false,
        shortReason,
        stepByStepSolution,
        feedback: shortReason,
      };
    }

    if (!ok || data.error) {
      throw new Error(data.error || 'Could not verify answer photo.');
    }

    const shortReason =
      (data.shortReason || data.feedback || '').trim() ||
      (data.isCorrect
        ? 'शाबाश! आपका उत्तर और हल करने की विधि बिल्कुल सही है।'
        : 'उत्तर में त्रुटि है। कृपया गणना के चरण दोबारा जांचें।');

    const stepByStepSolution =
      (data.stepByStepSolution || '').trim() ||
      (params.expectedAnswer
        ? `सही उत्तर: ${params.expectedAnswer}`
        : 'कृपया सूत्र और प्रत्येक चरण को क्रमबद्ध रूप से हल करें।');

    return {
      isCorrect: Boolean(data.isCorrect),
      shortReason,
      stepByStepSolution,
      feedback: shortReason,
    };
  },

  // =========================================================================
  // 8. WHATSAPP-STYLE CHAT SYSTEM (RTDB + IndexedDB Offline Cache)
  // =========================================================================
  async getChatList(student: StudentProfile): Promise<ChatListItem[]> {
    const isStudentInGroup = (g: ChatGroup): boolean => {
      if (g.excluded_members && g.excluded_members[student.uid] === true) return false;
      if (g.scope === 'all') return true;
      if (g.class_id && g.class_id === student.class_id) return true;
      if (Array.isArray(g.member_ids) && g.member_ids.includes(student.uid)) return true;
      return false;
    };

    const resolveGroupMemberCount = (g: ChatGroup, knownStudents?: StudentProfile[]): number => {
      const excluded = g.excluded_members || {};
      if (knownStudents && knownStudents.length > 0) {
        const activeSet = new Set<string>();
        for (const s of knownStudents) {
          if (s.status === 'exited') continue;
          if (excluded[s.uid] === true) continue;
          if (g.scope === 'all') {
            activeSet.add(s.uid);
          } else if (g.class_id && s.class_id === g.class_id) {
            activeSet.add(s.uid);
          } else if (Array.isArray(g.member_ids) && g.member_ids.includes(s.uid)) {
            activeSet.add(s.uid);
          }
        }
        return activeSet.size;
      }

      const rawIds = Array.isArray(g.member_ids) ? g.member_ids : [];
      const activeIdsCount = rawIds.filter((uid) => excluded[uid] !== true).length;
      const storedCount = typeof g.member_count === 'number' && Number.isFinite(g.member_count) ? g.member_count : 0;
      const isLegacyDummySeed =
        (storedCount === 164 || storedCount === 158 || storedCount === 486) &&
        activeIdsCount > 0 &&
        activeIdsCount < 50;

      if (isLegacyDummySeed) {
        return activeIdsCount;
      }
      if (storedCount > 0) {
        return storedCount;
      }
      return Math.max(activeIdsCount, isStudentInGroup(g) ? 1 : 0);
    };

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = ensureLocalChatSeeded(student);
      const demoPool: StudentProfile[] = DEMO_STUDENTS.some((s) => s.uid === student.uid)
        ? DEMO_STUDENTS
        : [...DEMO_STUDENTS, student];
      const visibleGroups = state.groups.filter((g) => isStudentInGroup(g));
      const personal = state.personalContacts[student.uid] || [];

      const items: ChatListItem[] = [
        ...visibleGroups.map((g) => {
          const lastReadAt = getChatLastReadAt(student.uid, g.id);
          const msgs = state.messages[g.id] || [];
          const computedUnread =
            g.last_message_at > lastReadAt
              ? countUnreadMessagesForStudent(msgs, student.uid, lastReadAt)
              : 0;
          return {
            chat_id: g.id,
            type: 'group' as const,
            name: g.name,
            avatar_url: g.avatar_url,
            last_message: g.last_message,
            last_message_at: g.last_message_at,
            unread_count: lastReadAt > 0 ? computedUnread : Math.max(g.unread_count || 0, computedUnread),
            member_count: resolveGroupMemberCount(g, demoPool),
            frozen_until: g.frozen_until ?? null,
            blocked_members: g.blocked_members || {},
            pinnedMessage: g.pinnedMessage ?? null,
          };
        }),
        ...personal.map((p) => {
          const lastReadAt = getChatLastReadAt(student.uid, p.chat_id);
          const msgs = state.messages[p.chat_id] || [];
          const computedUnread =
            p.last_message_at > lastReadAt
              ? countUnreadMessagesForStudent(msgs, student.uid, lastReadAt)
              : 0;
          return {
            chat_id: p.chat_id,
            type: 'personal' as const,
            name: p.peer_name,
            avatar_url: p.peer_avatar_url,
            last_message: p.last_message,
            last_message_at: p.last_message_at,
            unread_count:
              lastReadAt >= p.last_message_at
                ? 0
                : Math.max(p.unread_count || 0, computedUnread),
            peer_uid: p.peer_uid,
            peer_user_code: p.peer_user_code,
            blocked_by: p.blocked_by,
          };
        }),
      ].sort((a, b) => b.last_message_at - a.last_message_at);

      void offlineDb.setMeta(`chat_list_${student.uid}`, items);
      return items;
    }

    const cached = (await offlineDb.getMeta<ChatListItem[]>(`chat_list_${student.uid}`)) || [];
    if (!navigator.onLine) return cached;

    try {
      const [grpSnap, personalSnap] = await Promise.all([
        get(ref(realtimeDb, 'chat_groups')),
        get(ref(realtimeDb, `personal_contacts/${student.uid}`)),
      ]);

      const items: ChatListItem[] = [];
      if (grpSnap.exists()) {
        const groupsObj = grpSnap.val() as Record<string, ChatGroup>;
        for (const [id, g] of Object.entries(groupsObj)) {
          if (g && isStudentInGroup(g)) {
            items.push({
              chat_id: id,
              type: 'group',
              name: g.name,
              avatar_url: g.avatar_url || makeAvatarSvg(g.name, '#2563EB'),
              last_message: g.last_message || '',
              last_message_at: g.last_message_at || 0,
              unread_count: 0,
              member_count: resolveGroupMemberCount(g),
              frozen_until: g.frozen_until ?? null,
              blocked_members: g.blocked_members || {},
              pinnedMessage: g.pinnedMessage ?? null,
            });
          }
        }
      }

      if (personalSnap.exists()) {
        const personalObj = personalSnap.val() as Record<string, PersonalContact>;
        for (const [chatId, p] of Object.entries(personalObj)) {
          items.push({
            chat_id: chatId,
            type: 'personal',
            name: p.peer_name,
            avatar_url: p.peer_avatar_url || makeAvatarSvg(p.peer_name, '#10B981'),
            last_message: p.last_message || '',
            last_message_at: p.last_message_at || 0,
            unread_count: p.unread_count || 0,
            peer_uid: p.peer_uid,
            peer_user_code: p.peer_user_code,
            blocked_by: p.blocked_by,
          });
        }
      }

      // Compute exact unread counts via lightweight one-shot RTDB reads ONLY for chats
      // whose last_message_at is newer than the student's local lastReadAt (0 persistent sockets, 0 Firestore reads!)
      await Promise.all(
        items.map(async (item) => {
          const lastReadAt = getChatLastReadAt(student.uid, item.chat_id);
          if (!item.last_message_at || item.last_message_at <= lastReadAt) {
            item.unread_count = 0;
            return;
          }
          try {
            const msgSnap = await get(
              query(ref(realtimeDb!, `chat_messages/${item.chat_id}`), limitToLast(25))
            );
            if (msgSnap.exists()) {
              const rawMsgs = Object.values(
                (msgSnap.val() || {}) as Record<string, Partial<ChatMessage>>
              );
              const computed = countUnreadMessagesForStudent(rawMsgs, student.uid, lastReadAt);
              item.unread_count =
                item.type === 'personal'
                  ? Math.max(computed, item.unread_count || 0)
                  : computed;
            } else {
              item.unread_count = item.type === 'personal' ? item.unread_count || 0 : 0;
            }
          } catch {
            // Keep existing personal unread_count or 0 on transient read failure
          }
        })
      );

      items.sort((a, b) => b.last_message_at - a.last_message_at);
      void offlineDb.setMeta(`chat_list_${student.uid}`, items);
      return items;
    } catch {
      return cached;
    }
  },

  async lookupUserByCode(
    rawCode: string,
    currentUid: string
  ): Promise<{
    found: boolean;
    uid?: string;
    full_name?: string;
    avatar_url?: string;
    chat_password_hash?: string;
    user_code?: string;
  }> {
    const code = rawCode.trim().toUpperCase();
    if (!code) return { found: false };

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const target = state.students.find(
        (s) => s.user_code.toUpperCase() === code && s.uid !== currentUid && s.status !== 'exited'
      );
      if (!target) return { found: false };
      return {
        found: true,
        uid: target.uid,
        full_name: target.full_name,
        avatar_url: target.avatar_url,
        chat_password_hash: target.chat_password_hash,
        user_code: target.user_code,
      };
    }

    const snap = await get(ref(realtimeDb, `user_codes/${code}`));
    if (!snap.exists()) return { found: false };
    const val = snap.val() as {
      uid: string;
      full_name: string;
      avatar_url: string;
      chat_password_hash: string;
    };
    if (val.uid === currentUid) return { found: false };
    return { found: true, ...val, user_code: code };
  },

  async addPersonalContact(
    student: StudentProfile,
    targetCode: string,
    plainPassword: string
  ): Promise<{ ok: boolean; error?: string; chat?: ChatListItem }> {
    const lookup = await this.lookupUserByCode(targetCode, student.uid);
    if (!lookup.found || !lookup.uid || !lookup.chat_password_hash) {
      return { ok: false, error: 'User ID not found' };
    }

    if (plainPassword.length < 4 || plainPassword.length > 8) {
      return { ok: false, error: 'Password must be 4 to 8 characters' };
    }

    const validPass = await verifySha256(plainPassword, lookup.chat_password_hash);
    if (!validPass) {
      return { ok: false, error: 'Wrong password' };
    }

    const chatId = ['p', ...[student.uid, lookup.uid].sort()].join('_');
    const now = Date.now();

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = ensureLocalChatSeeded(student);
      const existingList = state.personalContacts[student.uid] || [];
      if (existingList.some((c) => c.chat_id === chatId)) {
        return { ok: false, error: 'User already in your chat list' };
      }
      if (existingList.length >= 20) {
        return { ok: false, error: 'Maximum 20 personal contacts reached' };
      }

      const newContact: PersonalContact = {
        chat_id: chatId,
        peer_uid: lookup.uid,
        peer_user_code: lookup.user_code || targetCode.toUpperCase(),
        peer_name: lookup.full_name || 'Student',
        peer_avatar_url: lookup.avatar_url || makeAvatarSvg('ST', '#10B981'),
        last_message: 'Say hi to start chatting',
        last_message_at: now,
        unread_count: 0,
      };
      state.personalContacts[student.uid] = [newContact, ...existingList];
      saveDemoState(state);

      return {
        ok: true,
        chat: {
          chat_id: chatId,
          type: 'personal',
          name: newContact.peer_name,
          avatar_url: newContact.peer_avatar_url,
          last_message: newContact.last_message,
          last_message_at: newContact.last_message_at,
          unread_count: 0,
          peer_uid: newContact.peer_uid,
          peer_user_code: newContact.peer_user_code,
        },
      };
    }

    const myContactsSnap = await get(ref(realtimeDb, `personal_contacts/${student.uid}`));
    const myContacts = myContactsSnap.exists()
      ? (myContactsSnap.val() as Record<string, PersonalContact>)
      : {};

    if (myContacts[chatId]) {
      return { ok: false, error: 'User already in your chat list' };
    }
    if (Object.keys(myContacts).length >= 20) {
      return { ok: false, error: 'Maximum 20 personal contacts reached' };
    }

    const myEntry: PersonalContact = {
      chat_id: chatId,
      peer_uid: lookup.uid,
      peer_user_code: lookup.user_code || targetCode.toUpperCase(),
      peer_name: lookup.full_name || 'Student',
      peer_avatar_url: lookup.avatar_url || makeAvatarSvg('ST', '#10B981'),
      last_message: '',
      last_message_at: now,
      unread_count: 0,
    };

    const peerEntry: PersonalContact = {
      chat_id: chatId,
      peer_uid: student.uid,
      peer_user_code: student.user_code,
      peer_name: student.full_name,
      peer_avatar_url: student.avatar_url,
      last_message: '',
      last_message_at: now,
      unread_count: 0,
    };

    await Promise.all([
      set(ref(realtimeDb, `personal_contacts/${student.uid}/${chatId}`), myEntry),
      set(ref(realtimeDb, `personal_contacts/${lookup.uid}/${chatId}`), peerEntry),
    ]);

    return {
      ok: true,
      chat: {
        chat_id: chatId,
        type: 'personal',
        name: myEntry.peer_name,
        avatar_url: myEntry.peer_avatar_url,
        last_message: myEntry.last_message,
        last_message_at: myEntry.last_message_at,
        unread_count: 0,
        peer_uid: myEntry.peer_uid,
        peer_user_code: myEntry.peer_user_code,
      },
    };
  },

  subscribeChatMessages(
    chatId: string,
    currentUid: string,
    chatType: 'group' | 'personal',
    onUpdate: (messages: ChatMessage[]) => void
  ): () => void {
    let active = true;
    const msgMap = new Map<string, ChatMessage>();

    const emit = () => {
      if (!active) return;
      const list = Array.from(msgMap.values()).sort((a, b) => a.created_at - b.created_at);
      onUpdate(list);
    };

    // 1. Instant 0ms IndexedDB render
    void offlineDb.getCachedMessages(chatId).then((cached) => {
      if (!active) return;
      for (const m of cached) {
        msgMap.set(m.id, m);
      }
      if (cached.length > 0) emit();
    });

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const existing = state.messages[chatId] || [];
      let changed = false;

      if (chatType === 'group') {
        const grp = state.groups.find((g) => g.id === chatId);
        if (grp && grp.unread_count > 0) {
          grp.unread_count = 0;
          changed = true;
        }
      } else {
        const contacts = state.personalContacts[currentUid] || [];
        const contact = contacts.find((c) => c.chat_id === chatId);
        if (contact && contact.unread_count > 0) {
          contact.unread_count = 0;
          changed = true;
        }
        for (const m of existing) {
          if (m.sender_id !== currentUid && !m.is_seen) {
            m.is_seen = true;
            changed = true;
          }
        }
      }

      if (changed) saveDemoState(state);

      for (const m of existing) {
        msgMap.set(m.id, m);
        void offlineDb.saveChatMessage(m);
      }
      emit();

      const listener = (freshMsgs: ChatMessage[]) => {
        if (!active) return;
        msgMap.clear();
        for (const m of freshMsgs) {
          msgMap.set(m.id, m);
          void offlineDb.saveChatMessage(m);
        }
        emit();
      };

      if (!demoChatListeners.has(chatId)) {
        demoChatListeners.set(chatId, new Set());
      }
      demoChatListeners.get(chatId)!.add(listener);

      return () => {
        active = false;
        demoChatListeners.get(chatId)?.delete(listener);
      };
    }

    if (chatType === 'personal') {
      void update(ref(realtimeDb, `personal_contacts/${currentUid}/${chatId}`), {
        unread_count: 0,
      }).catch(() => {});
    }

    const msgQuery = query(ref(realtimeDb, `chat_messages/${chatId}`), limitToLast(50));

    const handleSnap = (snap: { key: string | null; val: () => unknown }) => {
      if (!active || !snap.key) return;
      const val = snap.val() as Omit<ChatMessage, 'id'>;
      const msg: ChatMessage = { id: snap.key, ...val };
      msgMap.set(msg.id, msg);
      void offlineDb.saveChatMessage(msg);

      if (chatType === 'personal' && msg.sender_id !== currentUid && !msg.is_seen && realtimeDb) {
        void update(ref(realtimeDb, `chat_messages/${chatId}/${msg.id}`), {
          is_seen: true,
        }).catch(() => {});
      }
      emit();
    };

    const handleRemoved = (snap: { key: string | null }) => {
      if (!active || !snap.key) return;
      msgMap.delete(snap.key);
      void offlineDb.deleteChatMessage(snap.key);
      emit();
    };

    onChildAdded(msgQuery, handleSnap);
    onChildChanged(msgQuery, handleSnap);
    onChildRemoved(msgQuery, handleRemoved);

    // STRICT DETACH on unmount / back / chat switch
    return () => {
      active = false;
      off(msgQuery, 'child_added', handleSnap);
      off(msgQuery, 'child_changed', handleSnap);
      off(msgQuery, 'child_removed', handleRemoved);
    };
  },

  async getDailyPersonalImageCount(uid: string): Promise<number> {
    const today = getTodayDateStr();
    const key = `${uid}_${today}`;
    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      return state.dailyImageCounts[key] || 0;
    }
    try {
      const snap = await get(ref(realtimeDb, `personal_image_limits/${uid}/${today}`));
      return snap.exists() ? Number(snap.val()) || 0 : 0;
    } catch {
      return 0;
    }
  },

  async commitChatMessage(params: {
    chatId: string;
    chatType: 'group' | 'personal';
    peerUid?: string;
    sender: StudentProfile;
    text: string;
    imageUrl?: string;
    imagePublicId?: string;
    localBlobKey?: string;
    replyTo?: ChatReplyPreview;
    clientMsgId?: string;
    createdAt?: number;
  }): Promise<ChatMessage> {
    const now = params.createdAt || Date.now();
    const previewText = params.text.trim() || (params.imageUrl ? 'Photo' : '');

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = ensureLocalChatSeeded(params.sender);
      const msgId = params.clientMsgId || `msg_${now}_${Math.floor(Math.random() * 1000)}`;
      const msg: ChatMessage = {
        id: msgId,
        chat_id: params.chatId,
        sender_id: params.sender.uid,
        sender_name: params.sender.full_name,
        sender_avatar: params.sender.avatar_url,
        sender_role: 'student',
        sender_is_admin: false,
        text: params.text.trim(),
        image_url: params.imageUrl,
        image_public_id: params.imagePublicId,
        local_blob_key: params.localBlobKey,
        ...(params.replyTo ? { reply_to: params.replyTo } : {}),
        created_at: now,
        is_seen: false,
      };

      const existing = state.messages[params.chatId] || [];
      if (!existing.some((m) => m.id === msgId)) {
        state.messages[params.chatId] = [...existing, msg];
      }

      if (params.chatType === 'group') {
        const grp = state.groups.find((g) => g.id === params.chatId);
        if (grp) {
          grp.last_message = previewText;
          grp.last_message_at = now;
        }
      } else {
        const contacts = state.personalContacts[params.sender.uid] || [];
        const contact = contacts.find((c) => c.chat_id === params.chatId);
        if (contact) {
          contact.last_message = previewText;
          contact.last_message_at = now;
        }
        if (params.imageUrl) {
          const countKey = `${params.sender.uid}_${getTodayDateStr()}`;
          state.dailyImageCounts[countKey] = (state.dailyImageCounts[countKey] || 0) + 1;
        }
      }

      saveDemoState(state);
      markChatRead(params.sender.uid, params.chatId, now);
      void trackFirebaseBytes('rtdb', estimatePayloadBytes(msg));
      await offlineDb.saveChatMessage(msg);
      notifyDemoChat(params.chatId, state.messages[params.chatId]);
      return msg;
    }

    const activeRtdb = getActiveWriteFirebase().rtdb || realtimeDb;
    const msgRef = params.clientMsgId
      ? ref(activeRtdb, `chat_messages/${params.chatId}/${params.clientMsgId}`)
      : push(ref(activeRtdb, `chat_messages/${params.chatId}`));
    const payload: Omit<ChatMessage, 'id'> = {
      chat_id: params.chatId,
      sender_id: params.sender.uid,
      sender_name: params.sender.full_name,
      sender_avatar: params.sender.avatar_url,
      sender_role: 'student',
      sender_is_admin: false,
      text: params.text.trim(),
      ...(params.imageUrl ? { image_url: params.imageUrl } : {}),
      ...(params.imagePublicId ? { image_public_id: params.imagePublicId } : {}),
      ...(params.replyTo ? { reply_to: params.replyTo } : {}),
      created_at: now,
      is_seen: false,
    };

    await set(msgRef, payload);
    void trackFirebaseBytes('rtdb', estimatePayloadBytes(payload));

    if (params.chatType === 'group') {
      await update(ref(realtimeDb, `chat_groups/${params.chatId}`), {
        last_message: previewText,
        last_message_at: now,
      });
    } else {
      await update(ref(realtimeDb, `personal_contacts/${params.sender.uid}/${params.chatId}`), {
        last_message: previewText,
        last_message_at: now,
      });
      if (params.peerUid) {
        const peerRef = ref(realtimeDb, `personal_contacts/${params.peerUid}/${params.chatId}`);
        const peerSnap = await get(peerRef);
        const currentUnread = peerSnap.exists()
          ? Number((peerSnap.val() as PersonalContact).unread_count || 0)
          : 0;
        await update(peerRef, {
          last_message: previewText,
          last_message_at: now,
          unread_count: currentUnread + 1,
        });
      }
      if (params.imageUrl) {
        const today = getTodayDateStr();
        const cur = await this.getDailyPersonalImageCount(params.sender.uid);
        await set(ref(realtimeDb, `personal_image_limits/${params.sender.uid}/${today}`), cur + 1);
      }
    }

    const committed: ChatMessage = {
      id: msgRef.key || `msg_${now}`,
      ...payload,
      local_blob_key: params.localBlobKey,
    };
    markChatRead(params.sender.uid, params.chatId, now);
    await offlineDb.saveChatMessage(committed);
    return committed;
  },

  async toggleBlockPersonalContact(
    currentUid: string,
    chatId: string,
    block: boolean
  ): Promise<void> {
    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const contacts = state.personalContacts[currentUid] || [];
      const target = contacts.find((c) => c.chat_id === chatId);
      if (target) {
        target.blocked_by = { ...(target.blocked_by || {}), [currentUid]: block };
        saveDemoState(state);
      }
      return;
    }

    await update(ref(realtimeDb, `personal_contacts/${currentUid}/${chatId}/blocked_by`), {
      [currentUid]: block,
    });
  },

  async removePersonalContact(currentUid: string, chatId: string): Promise<void> {
    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      state.personalContacts[currentUid] = (state.personalContacts[currentUid] || []).filter(
        (c) => c.chat_id !== chatId
      );
      saveDemoState(state);
      return;
    }

    await remove(ref(realtimeDb, `personal_contacts/${currentUid}/${chatId}`));
  },

  // =========================================================================
  // 9. ADMIN PANEL (/admin) — LIVE FIRESTORE + INITIAL BOOTSTRAP SEED
  // =========================================================================
  async seedInitialFirestoreDataIfEmpty(): Promise<void> {
    if (IS_DEMO_MODE || !firestoreDb) return;

    try {
      const statsRef = doc(firestoreDb, 'app_meta', 'dashboard_stats');
      const statsSnap = await getDoc(statsRef);
      if (!statsSnap.exists()) {
        await setDoc(statsRef, {
          total_students: 0,
          peak_students: 0,
          student_growth_percent: 0,
          total_subjects: 0,
          total_classes: 0,
          total_exit_students: 0,
          peak_exit_students: 0,
          exit_percent: 0,
          best_score_student: null,
          weekly_top_student: null,
        });
      }

      const secRef = doc(firestoreDb, 'app_security', 'config');
      const secSnap = await getDoc(secRef);
      if (!secSnap.exists()) {
        await setDoc(secRef, DEMO_SECURITY_CONFIG);
      }

      const classesSnap = await getDocs(collection(firestoreDb, 'classes'));
      if (classesSnap.empty) {
        const today = getTodayDateStr();
        for (const cls of DEMO_CLASSES) {
          await setDoc(
            doc(firestoreDb, 'classes', cls.id),
            sanitizeForFirestore({
              name: cls.name,
              sort_order: cls.sort_order,
              subjects: cls.subjects,
            })
          );
          // Seed initial Maths & Science daily content for today
          for (const subId of ['maths', 'science']) {
            const sample = buildDemoDailyContent(cls.id, subId, today);
            await setDoc(
              doc(firestoreDb, 'daily_content', sample.key),
              sanitizeForFirestore({
                class_id: sample.class_id,
                subject_id: sample.subject_id,
                date: sample.date,
                note: sample.note,
                auto_homework: sample.auto_homework,
                regular_homework: sample.regular_homework,
              })
            );
          }
        }
      }
    } catch {
      // Non-fatal bootstrap
    }
  },

  async signInAdminWithGoogle(): Promise<AdminUserSession> {
    const ALL_TOOLS: AdminToolId[] = [
      'dashboard',
      'students',
      'upload',
      'class_subject',
      'group_chat',
      'setting',
    ];

    if (IS_DEMO_MODE) {
      return {
        uid: 'master_admin_demo',
        email: ADMIN_EMAIL,
        role: 'master_admin',
        displayName: 'Master Admin',
        allowedClasses: [],
        allowedTools: ALL_TOOLS,
        firstLoginDone: true,
      };
    }

    if (!firebaseAuth || !googleAuthProvider) {
      throw new Error('Firebase Auth is not configured.');
    }

    const result = await signInWithPopup(firebaseAuth, googleAuthProvider);
    const email = (result.user.email || '').trim().toLowerCase();

    // 1. Immutable Master Admin check (ADMIN_EMAIL hard-locked in src/config.ts)
    if (email === ADMIN_EMAIL.toLowerCase()) {
      void this.seedInitialFirestoreDataIfEmpty();
      return {
        uid: result.user.uid,
        email: result.user.email || ADMIN_EMAIL,
        role: 'master_admin',
        displayName: result.user.displayName || 'Master Admin',
        allowedClasses: [],
        allowedTools: ALL_TOOLS,
        firstLoginDone: true,
      };
    }

    // 2. Registered Teacher check (Firestore teachers/{encodedEmail})
    if (firestoreDb && email) {
      try {
        const encodedKey = encodeTeacherEmailKey(email);
        const teacherSnap = await getDoc(doc(firestoreDb, 'teachers', encodedKey));
        if (teacherSnap.exists()) {
          const tData = teacherSnap.data() as Partial<TeacherRecord>;
          const classesList = Array.isArray(tData.allowedClasses) ? tData.allowedClasses : [];
          const subj =
            typeof tData.assignedSubject === 'string' ? tData.assignedSubject.trim() : '';
          const tools: AdminToolId[] = Array.isArray(tData.allowedTools)
            ? tData.allowedTools.filter(
                (t): t is AdminToolId =>
                  t === 'dashboard' ||
                  t === 'students' ||
                  t === 'upload' ||
                  t === 'class_subject' ||
                  t === 'group_chat' ||
                  t === 'setting'
              )
            : ['upload'];

          if (classesList.length > 0 && subj.length > 0) {
            return {
              uid: result.user.uid,
              email: result.user.email || email,
              role: 'teacher',
              displayName: tData.name || result.user.displayName || 'Teacher',
              allowedClasses: classesList,
              assignedSubject: subj,
              allowedTools: tools.length > 0 ? tools : ['upload'],
              firstLoginDone: Boolean(tData.firstLoginDone),
              teacherDocId: encodedKey,
            };
          }
        }
      } catch {
        // Fall through to Access Denied
      }
    }

    await signOut(firebaseAuth);
    throw new Error('Access Denied');
  },

  async signOutAdmin(): Promise<void> {
    if (!IS_DEMO_MODE && firebaseAuth) {
      await signOut(firebaseAuth);
    }
  },

  computeDashboardStatsFromEntities(
    classesList: ClassDoc[],
    studentsList: StudentProfile[],
    storedMeta: Partial<DashboardStats> | null
  ): DashboardStats {
    const totalClasses = classesList.length;
    const totalSubjects = classesList.reduce(
      (sum, c) => sum + (Array.isArray(c.subjects) ? c.subjects.length : 0),
      0
    );

    const activeStudents = studentsList.filter((s) => s.status !== 'exited');
    const exitStudents = studentsList.filter((s) => s.status === 'exited');

    const activeCount = activeStudents.length;
    const exitCount = exitStudents.length;

    const peakStudents = Math.max(
      typeof storedMeta?.peak_students === 'number' ? storedMeta.peak_students : 0,
      activeCount
    );
    const peakExitStudents = Math.max(
      typeof storedMeta?.peak_exit_students === 'number' ? storedMeta.peak_exit_students : 0,
      exitCount
    );

    const studentGrowthPercent =
      activeCount === 0 || peakStudents === 0
        ? 0
        : Math.min(100, Math.round((activeCount / peakStudents) * 100));
    const exitPercent =
      exitCount === 0 || peakExitStudents === 0
        ? 0
        : Math.min(100, Math.round((exitCount / peakExitStudents) * 100));

    let bestScoreStudent: DashboardStats['best_score_student'] = null;
    let weeklyTopStudent: DashboardStats['weekly_top_student'] = null;

    for (const s of activeStudents) {
      const pScore = Number(s.progress_score) || 0;
      if (pScore > 0 && (!bestScoreStudent || pScore > bestScoreStudent.score)) {
        bestScoreStudent = {
          uid: s.uid,
          name: s.full_name,
          avatar_url: s.avatar_url,
          score: pScore,
        };
      }
      const wScore = Number(s.weekly_score) || 0;
      if (wScore > 0 && (!weeklyTopStudent || wScore > weeklyTopStudent.score)) {
        weeklyTopStudent = {
          uid: s.uid,
          name: s.full_name,
          avatar_url: s.avatar_url,
          score: wScore,
        };
      }
    }

    return {
      total_students: activeCount,
      peak_students: peakStudents,
      student_growth_percent: studentGrowthPercent,
      total_subjects: totalSubjects,
      total_classes: totalClasses,
      total_exit_students: exitCount,
      peak_exit_students: peakExitStudents,
      exit_percent: exitPercent,
      best_score_student: bestScoreStudent,
      weekly_top_student: weeklyTopStudent,
    };
  },

  async getAdminDashboardStats(): Promise<DashboardStats> {
    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const computed = this.computeDashboardStatsFromEntities(
        state.classes,
        state.students,
        state.dashboardStats
      );
      state.dashboardStats = computed;
      saveDemoState(state);
      return computed;
    }

    const statsPath = 'app_meta/dashboard_stats';
    let storedMeta: Partial<DashboardStats> | null = null;
    try {
      const snap = await getDoc(doc(firestoreDb, 'app_meta', 'dashboard_stats'));
      if (snap.exists()) {
        storedMeta = snap.data() as Partial<DashboardStats>;
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, statsPath);
    }

    const [classesRes, studentsRes] = await Promise.all([
      getDocs(collection(firestoreDb, 'classes'))
        .then((snap) =>
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<ClassDoc, 'id'>),
          }))
        )
        .catch(() => [] as ClassDoc[]),
      getDocs(collection(firestoreDb, 'students'))
        .then((snap) =>
          snap.docs.map((d) => ({
            uid: d.id,
            ...(d.data() as Omit<StudentProfile, 'uid'>),
          }))
        )
        .catch(() => null as StudentProfile[] | null),
    ]);

    if (studentsRes !== null) {
      const computed = this.computeDashboardStatsFromEntities(
        classesRes,
        studentsRes,
        storedMeta
      );

      // Persist latest real counts & peak watermarks cleanly (non-fatal if non-master teacher)
      void setDoc(doc(firestoreDb, 'app_meta', 'dashboard_stats'), computed).catch(() => {});
      return computed;
    }

    // Fallback if a restricted teacher cannot list students directly: use live classes + stored counters (never fake names)
    const activeCount = Math.max(0, Number(storedMeta?.total_students) || 0);
    const exitCount = Math.max(0, Number(storedMeta?.total_exit_students) || 0);
    const peakStudents = Math.max(Number(storedMeta?.peak_students) || 0, activeCount);
    const peakExitStudents = Math.max(Number(storedMeta?.peak_exit_students) || 0, exitCount);
    const totalSubjects = classesRes.reduce(
      (sum, c) => sum + (Array.isArray(c.subjects) ? c.subjects.length : 0),
      0
    );

    return {
      total_students: activeCount,
      peak_students: peakStudents,
      student_growth_percent:
        activeCount === 0 || peakStudents === 0
          ? 0
          : Math.min(100, Math.round((activeCount / peakStudents) * 100)),
      total_subjects: totalSubjects,
      total_classes: classesRes.length,
      total_exit_students: exitCount,
      peak_exit_students: peakExitStudents,
      exit_percent:
        exitCount === 0 || peakExitStudents === 0
          ? 0
          : Math.min(100, Math.round((exitCount / peakExitStudents) * 100)),
      best_score_student:
        storedMeta?.best_score_student && storedMeta.best_score_student.score > 0
          ? storedMeta.best_score_student
          : null,
      weekly_top_student:
        storedMeta?.weekly_top_student && storedMeta.weekly_top_student.score > 0
          ? storedMeta.weekly_top_student
          : null,
    };
  },

  async runSilent30DayChatCleanup(): Promise<void> {
    const today = getTodayDateStr();
    try {
      if (localStorage.getItem(CLEANUP_KEY) === today) return;
      localStorage.setItem(CLEANUP_KEY, today);
    } catch {
      return;
    }

    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      for (const chatId of Object.keys(state.messages)) {
        state.messages[chatId] = state.messages[chatId].filter((m) => m.created_at >= cutoff);
      }
      saveDemoState(state);
      return;
    }

    if (!navigator.onLine) return;
    try {
      const snap = await get(ref(realtimeDb, 'chat_messages'));
      if (!snap.exists()) return;
      const allChats = snap.val() as Record<string, Record<string, { created_at?: number }>>;
      const deletions: Promise<void>[] = [];
      for (const [chatId, msgs] of Object.entries(allChats)) {
        for (const [msgId, msg] of Object.entries(msgs || {})) {
          if (msg.created_at && msg.created_at < cutoff) {
            deletions.push(remove(ref(realtimeDb, `chat_messages/${chatId}/${msgId}`)));
          }
        }
      }
      await Promise.all(deletions);
    } catch {
      // Silent background sweep
    }
  },

  async getAllStudentsForAdmin(): Promise<StudentProfile[]> {
    const now = Date.now();
    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      let dirty = false;
      for (const s of state.students) {
        if (s.status === 'frozen' && s.frozen_until && s.frozen_until <= now) {
          s.status = 'active';
          s.frozen_until = null;
          dirty = true;
        }
      }
      if (dirty) saveDemoState(state);
      return [...state.students].sort((a, b) => b.joined_at - a.joined_at);
    }

    const path = 'students';
    let snap;
    try {
      snap = await getDocs(collection(firestoreDb, path));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }

    const list: StudentProfile[] = [];
    for (const d of snap.docs) {
      const s = { uid: d.id, ...(d.data() as Omit<StudentProfile, 'uid'>) };
      if (s.status === 'frozen' && s.frozen_until && s.frozen_until <= now) {
        s.status = 'active';
        s.frozen_until = null;
        void updateDoc(doc(firestoreDb, 'students', s.uid), {
          status: 'active',
          frozen_until: null,
        }).catch(() => {});
      }
      list.push(s);
    }
    return list.sort((a, b) => b.joined_at - a.joined_at);
  },

  async freezeStudent(uid: string, frozenUntil: number): Promise<void> {
    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const s = state.students.find((x) => x.uid === uid);
      if (s) {
        s.status = 'frozen';
        s.frozen_until = frozenUntil;
        saveDemoState(state);
      }
      return;
    }

    const path = `students/${uid}`;
    try {
      await updateDoc(doc(firestoreDb, 'students', uid), {
        status: 'frozen',
        frozen_until: frozenUntil,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  },

  async unfreezeStudent(uid: string): Promise<void> {
    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const s = state.students.find((x) => x.uid === uid);
      if (s) {
        s.status = 'active';
        s.frozen_until = null;
        saveDemoState(state);
      }
      return;
    }

    const path = `students/${uid}`;
    try {
      await updateDoc(doc(firestoreDb, 'students', uid), {
        status: 'active',
        frozen_until: null,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  },

  async exitStudent(uid: string): Promise<void> {
    const exitedAt = Date.now();
    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const s = state.students.find((x) => x.uid === uid);
      if (s && s.status !== 'exited') {
        s.status = 'exited';
        s.frozen_until = null;
        s.exited_at = exitedAt;
        state.dashboardStats = this.computeDashboardStatsFromEntities(
          state.classes,
          state.students,
          state.dashboardStats
        );
        saveDemoState(state);
      }
      return;
    }

    const path = `students/${uid}`;
    try {
      await updateDoc(doc(firestoreDb, 'students', uid), {
        status: 'exited',
        frozen_until: null,
        exited_at: exitedAt,
      });
      void this.getAdminDashboardStats().catch(() => {});
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  },

  async recoverStudent(uid: string): Promise<void> {
    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const s = state.students.find((x) => x.uid === uid);
      if (s && s.status === 'exited') {
        s.status = 'active';
        s.exited_at = null;
        state.dashboardStats = this.computeDashboardStatsFromEntities(
          state.classes,
          state.students,
          state.dashboardStats
        );
        saveDemoState(state);
      }
      return;
    }

    const path = `students/${uid}`;
    try {
      await updateDoc(doc(firestoreDb, 'students', uid), {
        status: 'active',
        exited_at: null,
      });
      void this.getAdminDashboardStats().catch(() => {});
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  },

  // =========================================================================
  // 10. RTDB HOMEWORK ANALYTICS (hw_stats/{hwId} — 0 Firestore Reads)
  // =========================================================================
  async recordHomeworkAttemptStat(hwId: string, isCorrect: boolean): Promise<void> {
    const cleanId = hwId.replace(/[.#$/[\]]/g, '_');
    if (!cleanId) return;

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const map = state.hwStats || {};
      const existing = map[cleanId] || { attempted: 0, correct: 0, wrong: 0 };
      map[cleanId] = {
        attempted: existing.attempted + 1,
        correct: existing.correct + (isCorrect ? 1 : 0),
        wrong: existing.wrong + (isCorrect ? 0 : 1),
      };
      state.hwStats = map;
      saveDemoState(state);
      return;
    }

    try {
      const statRef = ref(realtimeDb, `hw_stats/${cleanId}`);
      await runTransaction(statRef, (current: HomeworkAttemptStats | null) => {
        const cur = current || { attempted: 0, correct: 0, wrong: 0 };
        return {
          attempted: (Number(cur.attempted) || 0) + 1,
          correct: (Number(cur.correct) || 0) + (isCorrect ? 1 : 0),
          wrong: (Number(cur.wrong) || 0) + (isCorrect ? 0 : 1),
        };
      });
    } catch {
      // Non-critical analytics write
    }
  },

  async getHomeworkAttemptStats(
    hwIds: string[]
  ): Promise<Record<string, HomeworkAttemptStats>> {
    const result: Record<string, HomeworkAttemptStats> = {};
    if (hwIds.length === 0) return result;

    const zeroStat = (): HomeworkAttemptStats => ({ attempted: 0, correct: 0, wrong: 0 });

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const map = state.hwStats || {};
      hwIds.forEach((id) => {
        const cleanId = id.replace(/[.#$/[\]]/g, '_');
        result[id] = map[cleanId] || zeroStat();
      });
      return result;
    }

    await Promise.all(
      hwIds.map(async (id) => {
        const cleanId = id.replace(/[.#$/[\]]/g, '_');
        try {
          const snap = await get(ref(realtimeDb!, `hw_stats/${cleanId}`));
          if (snap.exists()) {
            const val = snap.val() as Partial<HomeworkAttemptStats>;
            result[id] = {
              attempted: Number(val.attempted) || 0,
              correct: Number(val.correct) || 0,
              wrong: Number(val.wrong) || 0,
            };
          } else {
            result[id] = zeroStat();
          }
        } catch {
          result[id] = zeroStat();
        }
      })
    );

    return result;
  },

  // =========================================================================
  // 11. ADMIN UPLOAD PAGE, NOTES ANALYZER & HOMEWORK ANALYZER
  // =========================================================================
  filterAdminCleanList24h(
    entries: AdminUploadEntry[],
    session: AdminUserSession
  ): AdminUploadEntry[] {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const scoped = entries.filter((entry) => {
      if (session.role === 'teacher') {
        if (!session.allowedClasses.includes(entry.class_id)) return false;
        if (session.assignedSubject && entry.subject_id !== session.assignedSubject) {
          return false;
        }
      }
      // Keep active generating/error entries and anything created within ~24h
      return entry.status !== 'ready' || entry.created_at >= cutoff;
    });

    // Latest-only per (class_id, subject_id) so newer uploads automatically hide older ones from Admin list
    // while NEVER deleting older uploads from Firestore (30-day Student history remains intact)
    const latestByPair = new Map<string, AdminUploadEntry>();
    for (const entry of scoped) {
      const pairKey = `${entry.class_id}__${entry.subject_id}`;
      const existing = latestByPair.get(pairKey);
      if (!existing || entry.created_at >= existing.created_at) {
        latestByPair.set(pairKey, entry);
      }
    }

    return Array.from(latestByPair.values()).sort((a, b) => b.created_at - a.created_at);
  },

  async getAdminRecentUploads(
    session: AdminUserSession,
    classes: ClassDoc[]
  ): Promise<AdminUploadEntry[]> {
    const cached = await offlineDb.getAdminUploads();
    const today = getTodayDateStr();
    const mergedMap = new Map<string, AdminUploadEntry>();
    for (const item of cached) {
      mergedMap.set(item.id, item);
    }

    const classLookup = new Map<string, ClassDoc>();
    for (const c of classes) classLookup.set(c.id, c);

    // If Admin upload cache is empty on first open, hydrate today's existing active daily_content
    if (cached.length === 0) {
      const targetClasses =
        session.role === 'teacher'
          ? classes.filter((c) => session.allowedClasses.includes(c.id))
          : classes;

      const samplePairs: Array<{ cls: ClassDoc; subjectId: string; subjectName: string }> = [];
      for (const cls of targetClasses) {
        const subjects =
          session.role === 'teacher' && session.assignedSubject
            ? cls.subjects.filter((s) => s.id === session.assignedSubject)
            : cls.subjects.filter((s) => s.today_class_status || s.has_new_note).slice(0, 2);
        for (const subj of subjects) {
          samplePairs.push({ cls, subjectId: subj.id, subjectName: subj.name });
        }
      }

      const now = Date.now();
      for (let i = 0; i < Math.min(samplePairs.length, 6); i++) {
        const pair = samplePairs[i];
        const key = `${pair.cls.id}_${pair.subjectId}_${today}`;
        let daily: DailyContentDoc | null = null;

        if (!IS_DEMO_MODE && firestoreDb && navigator.onLine) {
          try {
            const snap = await getDoc(doc(firestoreDb, 'daily_content', key));
            if (snap.exists()) {
              const restored = restoreFromFirestore(
                snap.data() as Omit<DailyContentDoc, 'key' | 'class_id' | 'subject_id' | 'date'>
              );
              daily = {
                key,
                class_id: pair.cls.id,
                subject_id: pair.subjectId,
                date: today,
                ...restored,
              };
            }
          } catch {
            // fallback below
          }
        }

        if (!daily) {
          const idbDoc = await offlineDb.getCachedDailyContent(key);
          daily = idbDoc || buildDemoDailyContent(pair.cls.id, pair.subjectId, today);
        }

        if (daily.note) {
          const entry: AdminUploadEntry = {
            id: `upload_${pair.cls.id}_${pair.subjectId}_${today}`,
            class_id: pair.cls.id,
            class_name: pair.cls.name,
            subject_id: pair.subjectId,
            subject_name: pair.subjectName,
            date: today,
            topic_name: daily.note.topic_name,
            short_slug: daily.note.short_slug,
            note: daily.note,
            auto_homework: daily.auto_homework || [],
            regular_homework: daily.regular_homework || [],
            status: 'ready',
            created_at: now - i * 18 * 60 * 1000,
            updated_at: now - i * 18 * 60 * 1000,
            regen_status: 'idle',
          };
          mergedMap.set(entry.id, entry);
        }
      }

      const hydrated = Array.from(mergedMap.values());
      if (hydrated.length > 0) {
        await offlineDb.saveAdminUploads(hydrated);
      }
    }

    // Ensure class/subject labels are fresh
    const allEntries = Array.from(mergedMap.values()).map((e) => {
      const cls = classLookup.get(e.class_id);
      const subj = cls?.subjects.find((s) => s.id === e.subject_id);
      return {
        ...e,
        class_name: cls?.name || e.class_name,
        subject_name: subj?.name || e.subject_name,
      };
    });

    return this.filterAdminCleanList24h(allEntries, session);
  },

  async generateNotesAndHomework(params: {
    images: Array<{ base64: string; mimeType: string }>;
    className: string;
    subjectName: string;
    topicHint?: string;
    mode: 'scan' | 'regenerate';
    existingNoteText?: string;
    signal?: AbortSignal;
    onNotesStepDone?: () => void;
  }): Promise<{
    isValidStudyContent: boolean;
    rejectReason?: string;
    detectedSubject?: string;
    note: NotePayload | null;
    autoHomework: AutoHomeworkItem[];
  }> {
    const stripMd = (val: unknown): string =>
      String(val ?? '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/[*#_`~]/g, '')
        .trim();

    const sanitizeBlocks = (rawBlocks: unknown[]): NoteBlock[] => sanitizeBlockList(rawBlocks);

    const buildDemoResult = async (): Promise<{
      isValidStudyContent: boolean;
      rejectReason?: string;
      detectedSubject?: string;
      note: NotePayload;
      autoHomework: AutoHomeworkItem[];
    }> => {
      // Realistic 3-second staged AI generation in Demo Mode
      await new Promise((r) => window.setTimeout(r, 1700));
      if (params.signal?.aborted) {
        throw new Error('CANCELLED');
      }
      params.onNotesStepDone?.();
      await new Promise((r) => window.setTimeout(r, 1300));
      if (params.signal?.aborted) {
        throw new Error('CANCELLED');
      }

      const nowId = Date.now();
      const topicBase =
        params.topicHint?.trim() ||
        (params.subjectName.toLowerCase().includes('math')
          ? 'Chapter-1: संख्या पद्धति (Number System)'
          : params.subjectName.toLowerCase().includes('sci')
            ? 'प्रकाश का परावर्तन और अपवर्तन (Light)'
            : `${params.subjectName} — मुख्य अध्याय नोट्स`);

      const regenSuffix = params.mode === 'regenerate' ? ' (संशोधित संस्करण)' : '';
      const cleanTopic = topicBase.includes('संशोधित')
        ? topicBase
        : `${topicBase}${regenSuffix}`;

      const slug =
        params.subjectName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '') || 'notes';

      const isMath = /math|गणित|algebra|geometry|mensuration/i.test(
        `${params.subjectName} ${cleanTopic}`
      );

      const demoDiagramBlock: NoteBlock = isMath
        ? {
            type: 'diagram_3d',
            shape: 'cylinder',
            title: 'लम्ब वृत्तीय बेलन (3D Cylinder)',
            steps: [
              'बेलन के ऊपर और नीचे दो समान वृत्ताकार आधार होते हैं जिनकी त्रिज्या $r$ होती है।',
              'बेलन की ऊँचाई $h$ दोनों वृत्ताकार आधारों के बीच की लम्बवत दूरी है।',
              'वक्र पृष्ठ का क्षेत्रफल $\\text{CSA} = 2\\pi rh$ तथा कुल पृष्ठ क्षेत्रफल $\\text{TSA} = 2\\pi r(r + h)$ होता है।',
              'बेलन का आयतन $V = \\pi r^2 h$ होता है।',
            ],
          }
        : {
            type: 'diagram_svg',
            title: 'प्रकाश-संश्लेषण (Photosynthesis) — सजीव आरेख',
            svg: `<svg viewBox="0 0 600 340" xmlns="http://www.w3.org/2000/svg"><g data-step="1"><circle cx="95" cy="70" r="34" fill="#F59E0B" opacity="0.9"/><path d="M136 90 L225 145" stroke="#F59E0B" stroke-width="3" fill="none" class="flow-arrow"/><text x="46" y="124" font-size="14" font-weight="700" fill="#B45309">सूर्य का प्रकाश</text></g><g data-step="2"><path d="M295 270 L295 190" stroke="#0EA5E9" stroke-width="4" fill="none" class="flow-arrow"/><circle cx="295" cy="240" r="5" fill="#0EA5E9" class="pulse-dot"/><text x="236" y="302" font-size="14" font-weight="700" fill="#0369A1">जड़ से जल (H₂O)</text></g><g data-step="3"><ellipse cx="300" cy="155" rx="96" ry="44" fill="#10B981" opacity="0.88" stroke="#047857" stroke-width="2.5"/><path d="M210 155 L390 155" stroke="#ECFDF5" stroke-width="2" fill="none"/><text x="242" y="160" font-size="15" font-weight="700" fill="#FFFFFF">क्लोरोफिल (पत्ती)</text><path d="M165 170 L204 160" stroke="#64748B" stroke-width="3" fill="none" class="flow-arrow"/><text x="64" y="182" font-size="14" font-weight="700" fill="#334155">CO₂ गैस</text></g><g data-step="4"><path d="M398 145 L485 110" stroke="#2563EB" stroke-width="3.5" fill="none" class="flow-arrow"/><circle cx="468" cy="117" r="5" fill="#2563EB" class="pulse-dot"/><text x="442" y="96" font-size="14" font-weight="700" fill="#1D4ED8">ऑक्सीजन (O₂)</text><path d="M398 170 L482 205" stroke="#059669" stroke-width="3.5" fill="none" class="flow-arrow"/><text x="435" y="232" font-size="14" font-weight="700" fill="#047857">ग्लूकोज (C₆H₁₂O₆)</text></g></svg>`,
            steps: [
              'चरण 1: सूर्य का प्रकाश पत्ती की सतह पर स्थित क्लोरोफिल द्वारा अवशोषित होता है।',
              'चरण 2: पौधे की जड़ें मिट्टी से जल ($H_2O$) और खनिज लवण पत्ती तक पहुँचाती हैं।',
              'चरण 3: पत्ती के रंध्रों (Stomata) से वायुमंडलीय कार्बन डाइऑक्साइड ($CO_2$) प्रवेश करती है।',
              'चरण 4: अभिक्रिया के बाद ग्लूकोज ($C_6H_{12}O_6$) बनता है और ऑक्सीजन ($O_2$) बाहर निकलती है।',
            ],
          };

      const note: NotePayload = {
        id: `note_${nowId}`,
        topic_name: cleanTopic,
        short_slug: `${slug}_${String(nowId).slice(-4)}`,
        blocks: [
          { type: 'heading', text: '1. परिचय एवं मूल अवधारणा' },
          {
            type: 'definition',
            title: 'परिभाषा (Definition)',
            segments: [
              { text: `${cleanTopic}: `, bold: true },
              {
                text:
                  params.mode === 'regenerate'
                    ? 'यह संशोधित नोट्स कक्षा के बोर्ड लेक्चर को और अधिक सरल, चरणबद्ध तथा परीक्षा-उपयोगी रूप में प्रस्तुत करते हैं।'
                    : 'कक्षा में पढ़ाए गए मुख्य सिद्धांतों को सरल हिंदी कॉपी शैली में व्यवस्थित किया गया है ताकि छात्र पूरा अध्याय आसानी से दोहरा सकें।',
              },
            ],
          },
          { type: 'heading', text: '2. मुख्य बिंदु (Key Concepts)' },
          {
            type: 'bullets',
            ordered: true,
            items: [
              [
                { text: 'मूल नियम: ', bold: true },
                { text: 'प्रत्येक प्रश्न हल करने से पहले दिए गए मान (Given Values) और मात्रक स्पष्ट लिखें।' },
              ],
              [
                { text: 'चरणबद्ध विधि: ', bold: true },
                { text: 'हर गणना को नई पंक्ति में क्रमशः लिखने से बोर्ड परीक्षा में पूरे अंक मिलते हैं।' },
              ],
              [
                { text: 'त्वरित जाँच: ', bold: true },
                { text: 'अंतिम उत्तर को स्पष्ट रेखांकित करें और चिह्न ($+ / -$) की दोबारा पुष्टि करें।' },
              ],
            ],
          },
          {
            type: 'formula',
            title: 'मुख्य सूत्र (Important Formulas)',
            lines: isMath
              ? ['$a^m \\times a^n = a^{m+n}$', '$\\frac{a^m}{a^n} = a^{m-n}$', '$V = \\pi r^2 h$']
              : ['$6CO_2 + 6H_2O \\xrightarrow{\\text{प्रकाश}} C_6H_{12}O_6 + 6O_2$'],
            entries: isMath
              ? [
                  { formula: '$a^m \\times a^n = a^{m+n}$', meaning: 'समान आधार पर गुणा करने पर घातें जुड़ती हैं' },
                  { formula: '$\\frac{a^m}{a^n} = a^{m-n}$', meaning: 'समान आधार पर भाग देने पर घातें घटती हैं' },
                  { formula: '$V = \\pi r^2 h$', meaning: 'बेलन का आयतन (त्रिज्या $r$, ऊँचाई $h$)' },
                ]
              : [
                  {
                    formula: '$6CO_2 + 6H_2O \\xrightarrow{\\text{सूर्य का प्रकाश}} C_6H_{12}O_6 + 6O_2$',
                    meaning: 'प्रकाश-संश्लेषण का संतुलित रासायनिक समीकरण',
                  },
                ],
          },
          demoDiagramBlock,
          {
            type: 'example',
            title: 'हल किया गया उदाहरण (Solved Example)',
            question: isMath
              ? 'मान ज्ञात कीजिए: $(3^{-2} \\times 3^{5}) \\div 3^{4}$'
              : 'यदि किसी पौधे को अंधेरे कमरे में रखा जाए, तो प्रकाश-संश्लेषण पर क्या प्रभाव पड़ेगा?',
            steps: isMath
              ? [
                  'घातांक नियम $a^m \\times a^n = a^{m+n}$ लगाने पर: $3^{-2+5} \\div 3^4 = 3^3 \\div 3^4$',
                  'भाग नियम $a^m \\div a^n = a^{m-n}$ लगाने पर: $3^{3-4} = 3^{-1}$',
                  'ऋणात्मक घात $a^{-1} = \\frac{1}{a}$ लगाने पर: $\\frac{1}{3}$',
                ]
              : [
                  'प्रकाश-संश्लेषण की प्रकाश अभिक्रिया केवल सूर्य के प्रकाश की उपस्थिति में होती है।',
                  'अंधेरे में क्लोरोफिल सक्रिय नहीं हो पाता, जिससे ग्लूकोज ($C_6H_{12}O_6$) का निर्माण रुक जाता है।',
                ],
            answer: isMath ? '$\\frac{1}{3}$' : 'प्रकाश के अभाव में प्रकाश-संश्लेषण की क्रिया रुक जाएगी।',
          },
          {
            type: 'exam_important',
            title: 'Exam VVI — Bihar Board Gold Point',
            segments: [
              { text: 'बोर्ड परीक्षा टिप: ', bold: true },
              {
                text: 'इस अध्याय से 1-अंक के वस्तुनिष्ठ तथा 3 व 5 अंकों के सीधे प्रश्न पूछे जाते हैं। परिभाषा, सूत्र और आरेख का प्रतिदिन अभ्यास करें।',
              },
            ],
          },
          {
            type: 'revision',
            title: '2-Minute Quick Revision',
            items: isMath
              ? [
                  [{ text: 'समान आधार के गुणा में घातें जुड़ती हैं ($a^m \\times a^n = a^{m+n}$)।' }],
                  [{ text: 'ऋणात्मक घात का व्युत्क्रम: $a^{-n} = \\frac{1}{a^n}$।' }],
                  [{ text: 'बेलन का आयतन $V = \\pi r^2 h$ तथा वक्र पृष्ठ $2\\pi rh$।' }],
                ]
              : [
                  [{ text: 'प्रकाश-संश्लेषण के लिए सूर्य का प्रकाश, क्लोरोफिल, $CO_2$ और $H_2O$ आवश्यक हैं।' }],
                  [{ text: 'इस क्रिया का मुख्य उत्पाद ग्लूकोज ($C_6H_{12}O_6$) और सह-उत्पाद $O_2$ है।' }],
                ],
          },
        ],
      };

      const autoHomework: AutoHomeworkItem[] = [
        {
          id: `hw_auto_${nowId}_1`,
          question_text: isMath
            ? 'सरल कीजिए: $(2^{-3} \\times 2^{6}) \\div 2^{4}$ का मान ज्ञात कीजिए।'
            : `${cleanTopic} की मुख्य परिभाषा लिखिए और संतुलित समीकरण स्पष्ट कीजिए।`,
          expected_answer: isMath ? '1/2' : 'सटीक परिभाषा एवं सही समीकरण',
        },
        {
          id: `hw_auto_${nowId}_2`,
          question_text: `दिए गए सूत्र का उपयोग करके कक्षा ${params.className} का एक अभ्यास प्रश्न चरणबद्ध हल कीजिए।`,
          expected_answer: 'सही सूत्र के साथ चरणबद्ध हल',
        },
      ];

      return {
        isValidStudyContent: true,
        rejectReason: '',
        detectedSubject: params.subjectName,
        note,
        autoHomework,
      };
    };

    const { ok, data } = await routeGenerateNotes({
      images: params.images,
      className: params.className,
      subjectName: params.subjectName,
      topicHint: params.topicHint || '',
      mode: params.mode,
      existingNoteText: params.existingNoteText || '',
      signal: params.signal,
    });

    if (data.demoFallback) {
      return buildDemoResult();
    }

    if (!ok || data.error) {
      throw new Error(data.error || 'AI generation failed.');
    }

    // Study-content validation check (for scan mode)
    if (params.mode === 'scan' && data.isValidStudyContent === false) {
      return {
        isValidStudyContent: false,
        rejectReason:
          stripMd(data.rejectReason) ||
          'This photo does not appear to contain readable study notes or textbook content.',
        detectedSubject: '',
        note: null,
        autoHomework: [],
      };
    }

    params.onNotesStepDone?.();
    const nowId = Date.now();
    const defensive = parseDefensiveNotePayload({
      topic_name: data.topic_name || params.topicHint || `${params.subjectName} Notes`,
      short_slug: data.short_slug || params.subjectName,
      blocks: Array.isArray(data.blocks) ? data.blocks : [],
      raw_flat_text: data.raw_flat_text,
    });
    const cleanTopic = defensive.topic_name || params.topicHint || `${params.subjectName} Notes`;
    const cleanSlug = defensive.short_slug || 'notes';
    if (countSubstantiveNoteBlocks(defensive.blocks) < MIN_SUBSTANTIVE_NOTE_BLOCKS) {
      throw new Error('AI returned incomplete notes (< 4 sections) — Tap Retry');
    }
    const safeBlocks: NoteBlock[] = defensive.blocks;

    const autoHomework: AutoHomeworkItem[] = (
      Array.isArray(data.auto_homework) ? data.auto_homework : []
    )
      .slice(0, 5)
      .map((item, idx) => ({
        id: `hw_auto_${nowId}_${idx + 1}`,
        question_text: stripMd(item.question_text),
        expected_answer: stripMd(item.expected_answer),
      }))
      .filter((item) => item.question_text.length > 0);

    return {
      isValidStudyContent: true,
      rejectReason: '',
      detectedSubject: stripMd(data.detectedSubject) || '',
      note: {
        id: `note_${nowId}`,
        topic_name: cleanTopic,
        short_slug: cleanSlug,
        blocks: safeBlocks,
        ...(defensive.raw_flat_text ? { raw_flat_text: defensive.raw_flat_text } : {}),
      },
      autoHomework,
    };
  },

  /**
   * Built-In Diagram Quality Self-Check:
   * Automatically sanitizes every generated 2.5D SVG diagram (solid straight axes, zero opaque blue/dark boxes,
   * clean titles & steps) before Notes are marked complete.
   */
  selfCheckNoteDiagrams(note: NotePayload): NotePayload {
    if (!note || !Array.isArray(note.blocks)) return note;
    const checkedBlocks: NoteBlock[] = note.blocks.map((block) => {
      if (block.type === 'diagram_svg') {
        const cleanTitle = (block.title || 'इंटरैक्टिव आरेख')
          .replace(/\$\$/g, '')
          .replace(/^\$+/, '')
          .replace(/\$+$/, '')
          .trim();
        const safeSteps = Array.isArray(block.steps) && block.steps.length > 0
          ? block.steps.map((s) => String(s || '').trim()).filter(Boolean)
          : [`${cleanTitle} के मुख्य भागों और सिद्धांत को ध्यान से समझें।`];
        const sanitizedSvg = sanitizeDiagramSvg(block.svg || '', safeSteps.length);
        return {
          ...block,
          title: cleanTitle,
          svg: sanitizedSvg,
          steps: safeSteps,
        };
      }
      if (block.type === 'diagram_3d') {
        const cleanTitle = (block.title || '3D ज्यामितीय आकृति')
          .replace(/\$\$/g, '')
          .replace(/^\$+/, '')
          .replace(/\$+$/, '')
          .trim();
        return { ...block, title: cleanTitle };
      }
      return block;
    });
    return { ...note, blocks: checkedBlocks };
  },

  /**
   * Smart In-Modal Text Source Topic & Syllabus Scope Research (1 Focused Call)
   */
  async researchTextTopic(params: {
    textPrompt: string;
    className: string;
    subjectName: string;
    preferredKeyIndex?: number;
    signal?: AbortSignal;
  }): Promise<{
    topicName: string;
    detectedSubject: string;
    scopeSummary: string;
    researchedContent: string;
    meta?: RouterMetaResponse;
  }> {
    const stripMd = (val: unknown): string =>
      String(val ?? '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/[*#_`~]/g, '')
        .trim();

    const { ok, status, data } = await routeResearchTextTopic({
      ...params,
      preferredKeyIndex: params.preferredKeyIndex ?? 0,
    });

    if (data.demoFallback) {
      await new Promise((r) => window.setTimeout(r, 950));
      if (params.signal?.aborted) throw new Error('CANCELLED');
      const firstLine = params.textPrompt.trim().split('\n')[0].slice(0, 90);
      return {
        topicName: firstLine || `${params.subjectName} — मुख्य अध्याय`,
        detectedSubject: params.subjectName,
        scopeSummary: `${params.className} ${params.subjectName}: "${firstLine}" के तय पाठ्यक्रम, प्रमुख परिभाषाएँ और सूत्र तैयार हैं।`,
        researchedContent: `शिक्षक का निर्देश व सीमा: ${params.textPrompt.trim()}\nमुख्य बिंदु: इस विषय की मानक परिभाषा, आवश्यक नियम, सूत्र एवं परीक्षा-उपयोगी उदाहरण तय सीमा के भीतर संकलित किए गए हैं।`,
        meta: { usedKeyLabel: 'Demo Mode' },
      };
    }

    if (!ok || data.error) {
      throw new Error(formatAiErrorMessage(data.error || 'Topic research failed.', status));
    }

    return {
      topicName: stripMd(data.topicName) || params.textPrompt.trim().split('\n')[0].slice(0, 90),
      detectedSubject: stripMd(data.detectedSubject) || params.subjectName,
      scopeSummary:
        stripMd(data.scopeSummary) ||
        `${params.className} ${params.subjectName} — पाठ्यक्रम और मुख्य सूत्र तैयार।`,
      researchedContent:
        stripMd(data.researchedContent) ||
        stripMd(data.rawTextFallback) ||
        params.textPrompt.trim(),
      meta: data._meta,
    };
  },

  /**
   * API Call #1 (0% -> 48%) — Combined Stage 1 Source Analysis + Stage 2 Topic Research
   */
  async runAiStage1Scan(params: {
    images: Array<{ base64: string; mimeType: string }>;
    urls?: string[];
    texts?: string[];
    sourceLabels?: string[];
    className: string;
    subjectName: string;
    topicHint?: string;
    preferredKeyIndex?: number;
    signal?: AbortSignal;
  }): Promise<{
    isValidStudyContent: boolean;
    rejectReason: string;
    detectedSubject: string;
    topicName: string;
    extractedText: string;
    researchBrief: string;
    sourceSummaries: string[];
    meta?: RouterMetaResponse;
  }> {
    const stripMd = (val: unknown): string =>
      String(val ?? '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/[*#_`~]/g, '')
        .trim();

    const defaultSummaries =
      params.sourceLabels && params.sourceLabels.length > 0
        ? params.sourceLabels.map((l) => `${l} Complete`)
        : [
            ...(params.images || []).map((_, i) => `Image ${i + 1} Complete`),
            ...(params.urls || []).map((_, i) => `URL ${i + 1} Complete`),
            ...(params.texts || []).map((_, i) => `Text ${i + 1} Complete`),
          ];

    const { ok, status, data } = await routeStage1Scan({
      ...params,
      preferredKeyIndex: params.preferredKeyIndex ?? 0,
    });

    if (data.demoFallback) {
      await new Promise((r) => window.setTimeout(r, 850));
      if (params.signal?.aborted) throw new Error('CANCELLED');
      const textSnippet = (params.texts || []).join(' ').trim();
      const firstLine = textSnippet ? textSnippet.split('\n')[0].trim().slice(0, 70) : '';
      const topicName =
        params.topicHint?.trim() ||
        firstLine ||
        (params.subjectName.toLowerCase().includes('math')
          ? 'Chapter-1: संख्या पद्धति (Number System)'
          : params.subjectName.toLowerCase().includes('sci')
            ? 'प्रकाश का परावर्तन और अपवर्तन (Light)'
            : params.subjectName.toLowerCase().includes('hindi') ||
                params.subjectName.includes('हिंदी') ||
                params.subjectName.includes('हिन्दी')
              ? 'समास एवं इसके भेद'
              : `${params.subjectName} — मुख्य अध्याय नोट्स`);
      const extracted =
        textSnippet ||
        `${topicName} — कक्षा ${params.className} बोर्ड लेक्चर के मुख्य बिंदु, परिभाषाएँ एवं महत्वपूर्ण सूत्र।`;
      return {
        isValidStudyContent: true,
        rejectReason: '',
        detectedSubject: params.subjectName,
        topicName,
        extractedText: extracted,
        researchBrief: `${topicName} (${params.className} ${params.subjectName}) — NCERT एवं बिहार बोर्ड पाठ्यक्रम के अनुसार परिचय, मानक परिभाषा, सभी मुख्य प्रकार, महत्वपूर्ण नियम व सूत्र, हल किए गए उदाहरण तथा 2.5D डायग्राम योजना। ${extracted}`,
        sourceSummaries: defaultSummaries,
        meta: { usedKeyLabel: 'Demo Mode' },
      };
    }

    if (!ok || data.error) {
      throw new Error(formatAiErrorMessage(data.error || 'Source analysis failed.', status));
    }

    const fallbackRaw =
      stripMd(data.extractedText) ||
      stripMd(data.rawTextFallback) ||
      (params.texts || []).join('\n').trim() ||
      (params.urls || []).join('\n').trim();

    const cleanTopic =
      stripMd(data.topicName) || params.topicHint?.trim() || `${params.subjectName} Notes`;
    const cleanExtracted = fallbackRaw || `${params.subjectName} — ${params.className}`;
    const cleanResearch = stripMd(data.researchBrief) || cleanExtracted;
    const cleanSummaries =
      Array.isArray(data.sourceSummaries) && data.sourceSummaries.length > 0
        ? data.sourceSummaries.map((s) => stripMd(s)).filter(Boolean)
        : defaultSummaries;

    return {
      isValidStudyContent: true,
      rejectReason: '',
      detectedSubject: stripMd(data.detectedSubject) || params.subjectName,
      topicName: cleanTopic,
      extractedText: cleanExtracted,
      researchBrief: cleanResearch,
      sourceSummaries: cleanSummaries,
      meta: data._meta,
    };
  },

  /**
   * Stage 2 (25% -> 50%) — Deep NCERT / Bihar Board Concept Research (Key #2)
   */
  async runAiStage2Research(params: {
    extractedText: string;
    topicName: string;
    subjectName: string;
    className: string;
    urls?: string[];
    texts?: string[];
    preferredKeyIndex?: number;
    signal?: AbortSignal;
  }): Promise<{
    topicName: string;
    researchBrief: string;
  }> {
    const stripMd = (val: unknown): string =>
      String(val ?? '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/[*#_`~]/g, '')
        .trim();

    const { ok, status, data } = await routeStage2Research({
      ...params,
      preferredKeyIndex: params.preferredKeyIndex ?? 1,
    });

    if (data.demoFallback) {
      await new Promise((r) => window.setTimeout(r, 900));
      if (params.signal?.aborted) throw new Error('CANCELLED');
      return {
        topicName: params.topicName,
        researchBrief: `${params.topicName} (${params.className} ${params.subjectName}) — NCERT एवं बिहार बोर्ड पाठ्यक्रम के अनुसार परिचय, मानक परिभाषा, सभी मुख्य प्रकार, महत्वपूर्ण नियम व सूत्र, 4-5 हल किए गए उदाहरण तथा बोर्ड परीक्षा के प्रमुख बिंदु। ${params.extractedText}`,
      };
    }

    if (!ok || data.error) {
      throw new Error(formatAiErrorMessage(data.error || 'Concept research failed.', status));
    }

    return {
      topicName: stripMd(data.topicName) || params.topicName,
      researchBrief:
        stripMd(data.researchBrief) ||
        stripMd(data.rawTextFallback) ||
        params.extractedText ||
        params.topicName,
    };
  },

  /**
   * Stage 3A (Parallel Worker A, 50% -> 100%) — Rich 6-10 Section Hindi Notes
   */
  async runAiStage2Notes(params: {
    extractedText: string;
    researchBrief?: string;
    topicName: string;
    subjectName: string;
    className: string;
    topicHint?: string;
    preferredKeyIndex?: number;
    signal?: AbortSignal;
  }): Promise<NotePayload> {
    const stripMd = (val: unknown): string =>
      String(val ?? '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/[*#_`~]/g, '')
        .trim();

    const { ok, status, data } = await routeStage2Notes({
      ...params,
      preferredKeyIndex: params.preferredKeyIndex ?? 1,
    });

    if (data.demoFallback) {
      await new Promise((r) => window.setTimeout(r, 1100));
      if (params.signal?.aborted) throw new Error('CANCELLED');
      const nowId = Date.now();
      const cleanTopic =
        params.topicHint?.trim() || params.topicName || `${params.subjectName} Notes`;
      const slug =
        params.subjectName
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '') || 'notes';
      const isMath = /math|गणित|algebra|geometry|mensuration/i.test(
        `${params.subjectName} ${cleanTopic}`
      );
      const demoDiagram: NoteBlock = isMath
        ? {
            type: 'diagram_3d',
            shape: 'cone',
            title: 'लम्ब वृत्तीय शंकु (3D Cone)',
            steps: [
              'शंकु का आधार वृत्ताकार होता है जिसकी त्रिज्या $r$ होती है।',
              'तिर्यक ऊँचाई $l = \\sqrt{r^2 + h^2}$ होती है।',
              'वक्र पृष्ठ क्षेत्रफल $\\text{CSA} = \\pi r l$ तथा आयतन $V = \\frac{1}{3}\\pi r^2 h$ होता है।',
            ],
          }
        : {
            type: 'diagram_svg',
            title: 'प्रकाश का परावर्तन (Reflection of Light)',
            svg: `<svg viewBox="0 0 600 340" xmlns="http://www.w3.org/2000/svg"><g data-step="1"><rect x="110" y="245" width="380" height="16" rx="4" fill="#94A3B8"/><line x1="110" y1="245" x2="490" y2="245" stroke="#0F172A" stroke-width="3"/><text x="235" y="292" font-size="15" font-weight="700" fill="#334155">समतल दर्पण (Plane Mirror)</text></g><g data-step="2"><line x1="300" y1="60" x2="300" y2="245" stroke="#64748B" stroke-width="2.5" stroke-dasharray="7 6"/><text x="308" y="82" font-size="14" font-weight="700" fill="#475569">अभिलंब (Normal)</text></g><g data-step="3"><path d="M150 95 L300 245" stroke="#2563EB" stroke-width="4" fill="none" class="flow-arrow"/><circle cx="225" cy="170" r="5" fill="#2563EB" class="pulse-dot"/><text x="95" y="85" font-size="14" font-weight="700" fill="#1D4ED8">आपतित किरण</text><text x="256" y="198" font-size="15" font-weight="700" fill="#1D4ED8">∠i</text></g><g data-step="4"><path d="M300 245 L450 95" stroke="#10B981" stroke-width="4" fill="none" class="flow-arrow"/><circle cx="375" cy="170" r="5" fill="#10B981" class="pulse-dot"/><text x="415" y="85" font-size="14" font-weight="700" fill="#047857">परावर्तित किरण</text><text x="322" y="198" font-size="15" font-weight="700" fill="#047857">∠r</text></g></svg>`,
            steps: [
              'चरण 1: चिकनी पॉलिश की हुई सतह समतल दर्पण (Plane Mirror) का कार्य करती है।',
              'चरण 2: आपतन बिंदु पर दर्पण के लम्बवत खींची गई रेखा को अभिलंब (Normal) कहते हैं।',
              'चरण 3: दर्पण की ओर आने वाली किरण आपतित किरण है जो अभिलंब से आपतन कोण $\\angle i$ बनाती है।',
              'चरण 4: टकराकर लौटने वाली परावर्तित किरण कोण $\\angle r$ बनाती है तथा $\\angle i = \\angle r$ होता है।',
            ],
          };

      return {
        id: `note_${nowId}`,
        topic_name: cleanTopic,
        short_slug: `${slug}_${String(nowId).slice(-4)}`,
        blocks: [
          { type: 'heading', text: '1. परिचय (Introduction)' },
          {
            type: 'paragraph',
            segments: [
              { text: `${cleanTopic} `, bold: true },
              {
                text: `कक्षा ${params.className} के बिहार बोर्ड एवं NCERT पाठ्यक्रम का अत्यंत महत्वपूर्ण अध्याय है। नीचे पूरे विषय को सरल हिंदी कॉपी शैली में समझाया गया है।`,
              },
            ],
          },
          {
            type: 'definition',
            title: '2. परिभाषा (Definition)',
            segments: [
              { text: `${cleanTopic}: `, bold: true },
              {
                text: 'किसी विषय की मूल अवधारणा, नियमों और संरचना को सटीक शब्दों में स्पष्ट करने वाले मानक कथन को परिभाषा कहते हैं।',
              },
            ],
          },
          { type: 'heading', text: '3. मुख्य प्रकार एवं महत्वपूर्ण बिंदु' },
          {
            type: 'bullets',
            ordered: true,
            items: [
              [
                { text: 'पहला मुख्य बिंदु: ', bold: true },
                { text: 'प्रत्येक प्रश्न हल करने से पहले मूल नियम और परिभाषा को स्पष्ट रूप से समझें।' },
              ],
              [
                { text: 'दूसरा मुख्य बिंदु: ', bold: true },
                { text: 'प्रमुख भेदों और गुणों को तुलनात्मक रूप से याद रखने से वस्तुनिष्ठ प्रश्न तुरंत हल होते हैं।' },
              ],
              [
                { text: 'चरणबद्ध लेखन: ', bold: true },
                { text: 'बोर्ड परीक्षा में प्रत्येक उत्तर को शीर्षक, सूत्र और उदाहरण के साथ लिखने पर पूरे अंक मिलते हैं।' },
              ],
            ],
          },
          {
            type: 'formula',
            title: '4. मुख्य सूत्र एवं नियम',
            lines: isMath
              ? ['$(a + b)^2 = a^2 + 2ab + b^2$', '$l = \\sqrt{r^2 + h^2}$', '$V = \\frac{1}{3}\\pi r^2 h$']
              : ['$\\angle i = \\angle r$', '$\\frac{1}{f} = \\frac{1}{v} + \\frac{1}{u}$'],
            entries: isMath
              ? [
                  { formula: '$(a + b)^2 = a^2 + 2ab + b^2$', meaning: 'बीजगणितीय सर्वसमिका' },
                  { formula: '$l = \\sqrt{r^2 + h^2}$', meaning: 'शंकु की तिर्यक ऊँचाई' },
                  { formula: '$V = \\frac{1}{3}\\pi r^2 h$', meaning: 'शंकु का आयतन' },
                ]
              : [
                  { formula: '$\\angle i = \\angle r$', meaning: 'परावर्तन का नियम: आपतन कोण = परावर्तन कोण' },
                  { formula: '$\\frac{1}{f} = \\frac{1}{v} + \\frac{1}{u}$', meaning: 'गोलीय दर्पण सूत्र' },
                ],
          },
          demoDiagram,
          {
            type: 'example',
            title: '5. हल किया गया उदाहरण',
            question: isMath
              ? 'यदि शंकु की त्रिज्या $r = 6\\text{ cm}$ तथा ऊँचाई $h = 8\\text{ cm}$ है, तो तिर्यक ऊँचाई $l$ ज्ञात कीजिए।'
              : 'यदि किसी समतल दर्पण पर आपतन कोण $\\angle i = 35^\\circ$ है, तो परावर्तन कोण कितना होगा?',
            steps: isMath
              ? [
                  'दिया है: $r = 6\\text{ cm}$, $h = 8\\text{ cm}$',
                  'सूत्र: $l = \\sqrt{r^2 + h^2} = \\sqrt{6^2 + 8^2} = \\sqrt{36 + 64} = \\sqrt{100}$',
                ]
              : [
                  'परावर्तन के नियम के अनुसार: आपतन कोण = परावर्तन कोण ($\\angle i = \\angle r$)',
                  'अतः $\\angle r = 35^\\circ$',
                ],
            answer: isMath ? '$l = 10\\text{ cm}$' : '$\\angle r = 35^\\circ$',
          },
          {
            type: 'exam_important',
            title: 'Exam VVI — Bihar Board Gold Points',
            segments: [
              { text: 'बोर्ड परीक्षा टिप: ', bold: true },
              {
                text: 'इस अध्याय से 1-अंक के बहुविकल्पीय तथा 3 व 5 अंकों के सीधे प्रश्न पूछे जाते हैं। परिभाषा, सूत्र और नामांकित आरेख अवश्य याद रखें।',
              },
            ],
          },
          {
            type: 'revision',
            title: '2-Minute Quick Revision',
            items: [
              [{ text: 'मुख्य परिभाषा को 2 पंक्तियों में याद रखें।' }],
              [{ text: 'सभी सूत्रों के मात्रक और चिह्न ध्यान से लिखें।' }],
              [{ text: 'इंटरैक्टिव आरेख को खोलकर सभी चरणों को दोहराएँ।' }],
            ],
          },
        ],
      };
    }

    if (!ok || data.error) {
      throw new Error(formatAiErrorMessage(data.error || 'Notes generation failed.', status));
    }

    const nowId = Date.now();
    const defensive = parseDefensiveNotePayload({
      topic_name: data.topic_name || params.topicHint?.trim() || params.topicName || `${params.subjectName} Notes`,
      short_slug: data.short_slug || params.subjectName,
      blocks: Array.isArray(data.blocks) ? data.blocks : [],
      raw_flat_text: data.raw_flat_text || data.rawTextFallback,
    });

    const primaryCount = countSubstantiveNoteBlocks(defensive.blocks);
    const researchParsed =
      primaryCount >= MIN_SUBSTANTIVE_NOTE_BLOCKS
        ? null
        : params.researchBrief && params.researchBrief.trim().length >= 240
          ? parseDefensiveNotePayload({
              topic_name: defensive.topic_name,
              short_slug: defensive.short_slug,
              raw_flat_text: params.researchBrief,
            })
          : null;

    const finalBlocks =
      primaryCount >= MIN_SUBSTANTIVE_NOTE_BLOCKS
        ? defensive.blocks
        : researchParsed && countSubstantiveNoteBlocks(researchParsed.blocks) >= MIN_SUBSTANTIVE_NOTE_BLOCKS
          ? researchParsed.blocks
          : [];

    if (countSubstantiveNoteBlocks(finalBlocks) < MIN_SUBSTANTIVE_NOTE_BLOCKS) {
      throw new Error('AI returned incomplete notes (< 4 sections) — Tap Retry');
    }

    const rawNote: NotePayload = {
      id: `note_${nowId}`,
      topic_name: defensive.topic_name,
      short_slug: defensive.short_slug,
      blocks: finalBlocks,
      ...(defensive.raw_flat_text ? { raw_flat_text: defensive.raw_flat_text } : {}),
    };

    return this.selfCheckNoteDiagrams(rawNote);
  },

  /**
   * API Call #2 (Single-Key Combined Stage 3) — Generates BOTH Auto-Homework AND Full Notes + 2.5D Diagrams in ONE Call
   */
  async runAiStage3Combined(params: {
    extractedText: string;
    researchBrief?: string;
    topicName: string;
    subjectName: string;
    className: string;
    topicHint?: string;
    preferredKeyIndex?: number;
    signal?: AbortSignal;
  }): Promise<{
    note: NotePayload;
    autoHomework: AutoHomeworkItem[];
    meta?: RouterMetaResponse;
  }> {
    const stripMd = (val: unknown): string =>
      String(val ?? '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/[*#_`~]/g, '')
        .trim();

    const { ok, status, data } = await routeStage3Combined({
      ...params,
      preferredKeyIndex: params.preferredKeyIndex ?? 0,
    });

    if (data.demoFallback) {
      const [demoNote, demoHw] = await Promise.all([
        this.runAiStage2Notes(params),
        this.runAiStage3Homework(params),
      ]);
      return {
        note: this.selfCheckNoteDiagrams(demoNote),
        autoHomework: demoHw,
        meta: { usedKeyLabel: 'Demo Mode' },
      };
    }

    if (!ok || data.error) {
      throw new Error(
        formatAiErrorMessage(data.error || 'Combined Notes & Homework generation failed.', status)
      );
    }

    const nowId = Date.now();
    const defensive = parseDefensiveNotePayload({
      topic_name:
        data.topic_name || params.topicHint?.trim() || params.topicName || `${params.subjectName} Notes`,
      short_slug: data.short_slug || params.subjectName,
      blocks: Array.isArray(data.blocks) ? data.blocks : [],
      raw_flat_text: data.raw_flat_text || data.rawTextFallback,
    });

    const primaryCount = countSubstantiveNoteBlocks(defensive.blocks);
    const researchParsed =
      primaryCount >= MIN_SUBSTANTIVE_NOTE_BLOCKS
        ? null
        : params.researchBrief && params.researchBrief.trim().length >= 240
          ? parseDefensiveNotePayload({
              topic_name: defensive.topic_name,
              short_slug: defensive.short_slug,
              raw_flat_text: params.researchBrief,
            })
          : null;

    const finalBlocks =
      primaryCount >= MIN_SUBSTANTIVE_NOTE_BLOCKS
        ? defensive.blocks
        : researchParsed && countSubstantiveNoteBlocks(researchParsed.blocks) >= MIN_SUBSTANTIVE_NOTE_BLOCKS
          ? researchParsed.blocks
          : [];

    if (countSubstantiveNoteBlocks(finalBlocks) < MIN_SUBSTANTIVE_NOTE_BLOCKS) {
      throw new Error('AI returned incomplete notes (< 4 sections) — Tap Retry');
    }

    const note = this.selfCheckNoteDiagrams({
      id: `note_${nowId}`,
      topic_name: defensive.topic_name,
      short_slug: defensive.short_slug,
      blocks: finalBlocks,
      ...(defensive.raw_flat_text ? { raw_flat_text: defensive.raw_flat_text } : {}),
    });

    const parsedHw = (Array.isArray(data.auto_homework) ? data.auto_homework : [])
      .slice(0, 5)
      .map((item, idx) => ({
        id: `hw_auto_${nowId}_${idx + 1}`,
        question_text: stripMd(item.question_text),
        expected_answer: stripMd(item.expected_answer),
        ...(item.step_by_step_solution
          ? { step_by_step_solution: stripMd(item.step_by_step_solution) }
          : {}),
      }))
      .filter((item) => item.question_text.length > 0);

    const autoHomework: AutoHomeworkItem[] =
      parsedHw.length > 0
        ? parsedHw
        : [
            {
              id: `hw_auto_${nowId}_1`,
              question_text: `${params.topicName} की परिभाषा एवं मुख्य बिंदुओं को उदाहरण सहित लिखिए।`,
              expected_answer: `${params.topicName} की सही परिभाषा, मुख्य बिंदु और उदाहरण।`,
              step_by_step_solution: `चरण 1: ${params.topicName} की मानक परिभाषा लिखें।\nचरण 2: मुख्य प्रकार और 2 स्पष्ट उदाहरण लिखें।`,
            },
          ];

    return { note, autoHomework, meta: data._meta };
  },

  /**
   * Dedicated Lightweight Interactive Diagram Blueprint Generator (Stage 3C):
   * Calls direct browser AI router (`routeStage3Diagrams`) to produce 1-2 crisp 7-archetype JSON blueprints.
   */
  async runAiStage3Diagrams(params: {
    extractedText?: string;
    researchBrief?: string;
    topicName: string;
    subjectName: string;
    className: string;
    preferredKeyIndex?: number;
    signal?: AbortSignal;
  }): Promise<{ diagrams: DiagramBlueprint[]; meta?: RouterMetaResponse }> {
    try {
      const { ok, data } = await routeStage3Diagrams(params);
      if (data.demoFallback) {
        const lower = `${params.topicName} ${params.subjectName}`.toLowerCase();
        const isNumberLine =
          /परिमेय|rational|number\s*line|संख्या\s*रेखा|पूर्णांक|integer/.test(lower);
        const demoBp: DiagramBlueprint = isNumberLine
          ? {
              archetype: 'number_line',
              title: `${params.topicName} — संख्या रेखा`,
              min: -2,
              max: 2,
              denominator: 4,
              targetValue: -0.75,
              targetLabel: '-3/4',
              jumpDirection: 'left',
              jumpCount: 3,
              steps: [
                'सबसे पहले एक सीधी संख्या रेखा खींचते हैं जिसके बीच में शून्य, दाईं ओर धनात्मक और बाईं ओर ऋणात्मक संख्याएँ होती हैं।',
                'चूँकि हर 4 है, इसलिए 0 और -1 के बीच की दूरी को 4 बराबर भागों में बाँटते हैं।',
                'अब शून्य से बाईं ओर 3 बराबर छलाँग लगाते हैं क्योंकि अंश ऋणात्मक 3 है।',
                'तीसरे चिह्न पर हमें सटीक बिंदु -3/4 प्राप्त हो जाता है।',
              ],
            }
          : {
              archetype: 'flowchart',
              title: `${params.topicName} — चरणबद्ध समझ`,
              nodes: [
                {
                  id: 'n1',
                  label: 'मुख्य अवधारणा',
                  sublabel: params.topicName.slice(0, 32),
                  color: '#38BDF8',
                  iconEmoji: '📘',
                  stepIndex: 0,
                },
                {
                  id: 'n2',
                  label: 'प्रमुख नियम / सिद्धांत',
                  sublabel: 'मानक सूत्र व प्रक्रिया',
                  color: '#34D399',
                  iconEmoji: '⚙️',
                  stepIndex: 1,
                },
                {
                  id: 'n3',
                  label: 'उदाहरण व अनुप्रयोग',
                  sublabel: 'परीक्षा आधारित अभ्यास',
                  color: '#FBBF24',
                  iconEmoji: '✨',
                  stepIndex: 2,
                },
                {
                  id: 'n4',
                  label: 'निष्कर्ष (VVI)',
                  sublabel: 'त्वरित पुनरावृत्ति बिंदु',
                  color: '#A78BFA',
                  iconEmoji: '🎯',
                  stepIndex: 3,
                },
              ],
              edges: [
                { from: 'n1', to: 'n2', label: 'आधार', stepIndex: 1 },
                { from: 'n2', to: 'n3', label: 'प्रयोग', stepIndex: 2 },
                { from: 'n3', to: 'n4', label: 'परिणाम', stepIndex: 3 },
              ],
              steps: [
                `${params.topicName} की मूल अवधारणा को सबसे पहले आसान भाषा में समझते हैं।`,
                'इसके मुख्य नियम और सिद्धांत ही इस पूरे अध्याय का आधार बनते हैं।',
                'उदाहरणों के माध्यम से नियम का सीधा प्रयोग करने पर सवाल आसानी से हल होते हैं।',
                'अंत में परीक्षा के लिए महत्वपूर्ण निष्कर्ष को दोहराकर पक्का कर लें।',
              ],
            };
        return { diagrams: [demoBp], meta: { usedKeyLabel: 'Demo Mode' } };
      }

      if (!ok || data.error || !Array.isArray(data.diagrams)) {
        return { diagrams: [], meta: data._meta };
      }

      const clean = data.diagrams
        .map((item) => sanitizeDiagramBlueprint(item, params.topicName))
        .filter((bp): bp is DiagramBlueprint => Boolean(bp))
        .slice(0, 2);

      return { diagrams: clean, meta: data._meta };
    } catch {
      return { diagrams: [] };
    }
  },

  /**
   * Cleanly injects 1-2 dedicated `diagram_blueprint` blocks into a NotePayload
   * right before `revision`, replacing weak raw SVG stubs while preserving 3D solids.
   */
  mergeDiagramBlueprintsIntoNote(
    note: NotePayload,
    blueprints: DiagramBlueprint[]
  ): NotePayload {
    if (!blueprints || blueprints.length === 0) return note;

    const existingBlocks = Array.isArray(note.blocks) ? note.blocks : [];
    const filtered = existingBlocks.filter(
      (b) => b.type !== 'diagram_blueprint' && b.type !== 'diagram_svg'
    );

    const newDiagramBlocks: NoteBlock[] = blueprints.map((bp) => ({
      type: 'diagram_blueprint',
      title: bp.title || note.topic_name,
      blueprint: bp,
      steps: bp.steps,
    }));

    const revIdx = filtered.findIndex((b) => b.type === 'revision');
    const merged =
      revIdx >= 0
        ? [
            ...filtered.slice(0, revIdx),
            ...newDiagramBlocks,
            ...filtered.slice(revIdx),
          ]
        : [...filtered, ...newDiagramBlocks];

    return {
      ...note,
      blocks: merged,
    };
  },

  /**
   * Stage 3B (Parallel Worker B when 2+ Keys Active, OR Homework-Only Retry) — Deep Conceptual AI Homework
   */
  async runAiStage3Homework(params: {
    noteText?: string;
    extractedText?: string;
    researchBrief?: string;
    topicName: string;
    subjectName: string;
    className: string;
    preferredKeyIndex?: number;
    signal?: AbortSignal;
  }): Promise<AutoHomeworkItem[]> {
    const stripMd = (val: unknown): string =>
      String(val ?? '')
        .replace(/```[\s\S]*?```/g, '')
        .replace(/[*#_`~]/g, '')
        .trim();

    const { ok, status, data } = await routeStage3Homework({
      ...params,
      preferredKeyIndex: params.preferredKeyIndex ?? 1,
    });

    if (data.demoFallback) {
      await new Promise((r) => window.setTimeout(r, 900));
      if (params.signal?.aborted) throw new Error('CANCELLED');
      const nowId = Date.now();
      return [
        {
          id: `hw_auto_${nowId}_1`,
          question_text: `${params.topicName} की मुख्य परिभाषा लिखिए और दो सरल उदाहरणों द्वारा स्पष्ट कीजिए।`,
          expected_answer: 'सटीक परिभाषा एवं दो सही उदाहरण',
          step_by_step_solution:
            'चरण 1: पहले अध्याय की मानक परिभाषा लिखें।\nचरण 2: पाठ्यपुस्तक से दो स्पष्ट उदाहरण प्रस्तुत करें।',
        },
        {
          id: `hw_auto_${nowId}_2`,
          question_text: `${params.topicName} के सभी मुख्य प्रकारों / नियमों का संक्षिप्त वर्णन कीजिए।`,
          expected_answer: 'मुख्य प्रकारों एवं नियमों का क्रमबद्ध स्पष्टीकरण',
          step_by_step_solution:
            'चरण 1: सभी मुख्य प्रकारों के नाम क्रमशः लिखें।\nचरण 2: प्रत्येक प्रकार के सामने एक-एक मुख्य पहचान व उदाहरण लिखें।',
        },
      ];
    }

    if (!ok || data.error) {
      throw new Error(formatAiErrorMessage(data.error || 'Homework generation failed.', status));
    }

    const nowId = Date.now();
    const parsedHw = (Array.isArray(data.auto_homework) ? data.auto_homework : [])
      .slice(0, 5)
      .map((item, idx) => ({
        id: `hw_auto_${nowId}_${idx + 1}`,
        question_text: stripMd(item.question_text),
        expected_answer: stripMd(item.expected_answer),
        ...(item.step_by_step_solution
          ? { step_by_step_solution: stripMd(item.step_by_step_solution) }
          : {}),
      }))
      .filter((item) => item.question_text.length > 0);

    if (parsedHw.length > 0) return parsedHw;

    return [
      {
        id: `hw_auto_${nowId}_1`,
        question_text: `${params.topicName} की परिभाषा एवं मुख्य बिंदुओं को उदाहरण सहित लिखिए।`,
        expected_answer: `${params.topicName} की सही परिभाषा, मुख्य बिंदु और उदाहरण।`,
        step_by_step_solution: `चरण 1: ${params.topicName} की मानक परिभाषा लिखें।\nचरण 2: मुख्य प्रकार और 2 स्पष्ट उदाहरण लिखें।`,
      },
    ];
  },

  async publishAdminUploadToLive(entry: AdminUploadEntry): Promise<void> {
    const key = `${entry.class_id}_${entry.subject_id}_${entry.date}`;
    const existingLocal = await offlineDb.getCachedDailyContent(key);

    // Append safely if another topic was already uploaded on the SAME day (never overwrite earlier same-day work)
    let existingRemote: DailyContentDoc | null = null;
    if (!IS_DEMO_MODE && firestoreDb && navigator.onLine) {
      try {
        const snap = await getDoc(doc(firestoreDb, 'daily_content', key));
        if (snap.exists()) {
          const restored = restoreFromFirestore(
            snap.data() as Omit<DailyContentDoc, 'key' | 'class_id' | 'subject_id' | 'date'>
          );
          existingRemote = {
            key,
            class_id: entry.class_id,
            subject_id: entry.subject_id,
            date: entry.date,
            ...restored,
          };
        }
      } catch {
        // use local fallback
      }
    }

    const baseDoc = existingRemote || existingLocal;
    const isSameNoteId = Boolean(baseDoc?.note && entry.note && baseDoc.note.id === entry.note.id);

    let mergedNote: NotePayload | null = entry.note || baseDoc?.note || null;
    if (baseDoc?.note && entry.note && !isSameNoteId) {
      // Preserve earlier same-day note blocks cleanly above the newly appended topic
      const combinedBlocks: NoteBlock[] = [
        ...baseDoc.note.blocks,
        { type: 'heading', text: entry.note.topic_name },
        ...entry.note.blocks,
      ];
      const mergedFlat = [baseDoc.note.raw_flat_text, entry.note.raw_flat_text]
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .join('\n\n');
      mergedNote = {
        ...entry.note,
        blocks: combinedBlocks,
        ...(mergedFlat ? { raw_flat_text: mergedFlat } : {}),
      };
    }

    const mergeUnique = <T extends { id: string }>(
      prev: T[],
      next: T[],
      cap: number
    ): T[] => {
      const map = new Map<string, T>();
      for (const item of prev) map.set(item.id, item);
      for (const item of next) map.set(item.id, item);
      return Array.from(map.values()).slice(0, cap);
    };

    const mergedAutoHw = mergeUnique(
      baseDoc?.auto_homework || [],
      entry.auto_homework || [],
      20
    );
    const mergedRegularHw = mergeUnique(
      baseDoc?.regular_homework || [],
      entry.regular_homework || [],
      30
    );

    const bundledDoc: DailyContentDoc = {
      key,
      class_id: entry.class_id,
      subject_id: entry.subject_id,
      date: entry.date,
      note: mergedNote,
      auto_homework: mergedAutoHw,
      regular_homework: mergedRegularHw,
    };

    // ADMIN UPLOAD SAFETY GUARD:
    // Failed, cancelled, generating, unapproved drafts, or empty content payloads MUST NEVER
    // write last_live_date = todayIST or flip a subject's Home status to "• Yes".
    if (entry.status !== 'ready') {
      return;
    }

    const hasVerifiedContent = hasVerifiedLiveDailyContent(bundledDoc);
    const todayIST = getTodayIST();
    const isPublishedForTodayIST = entry.date === todayIST;

    // 1. Update local IndexedDB cache immediately
    await offlineDb.saveCachedDailyContent(bundledDoc);

    // 2. Update Class subject card ONLY if verified approved/live note or live homework exists
    const nowVer = Date.now();
    const publishedTopic = (entry.note?.topic_name || entry.topic_name || '').trim();
    const applyLiveSubjectUpdate = (s: SubjectItem): SubjectItem => {
      if (s.id !== entry.subject_id || !hasVerifiedContent) return s;
      const shouldUpdateLiveDate = !s.last_live_date || entry.date >= s.last_live_date;
      const nextLiveDate = shouldUpdateLiveDate ? entry.date : s.last_live_date;
      if (isPublishedForTodayIST) {
        return {
          ...s,
          last_live_date: todayIST,
          has_live_content: true,
          today_class_status: true,
          has_new_note: true,
          ...(publishedTopic ? { today_topic: publishedTopic } : {}),
        };
      }
      return {
        ...s,
        ...(nextLiveDate ? { last_live_date: nextLiveDate } : {}),
      };
    };

    if (hasVerifiedContent) {
      const cachedClass = await offlineDb.getCachedClass(entry.class_id);
      if (cachedClass) {
        const updatedSubjects = cachedClass.subjects.map(applyLiveSubjectUpdate);
        await offlineDb.saveCachedClass({ ...cachedClass, subjects: updatedSubjects });
      }
    }

    if (IS_DEMO_MODE || !firestoreDb) {
      if (hasVerifiedContent) {
        const state = loadDemoState();
        const cls = state.classes.find((c) => c.id === entry.class_id);
        if (cls) {
          cls.subjects = cls.subjects.map(applyLiveSubjectUpdate);
          saveDemoState(state);
        }
      }
      void trackFirebaseBytes('firestore', estimatePayloadBytes(bundledDoc));
      return;
    }

    // 3. Write bundled daily_content to active Firestore shard (NEVER touches earlier dates -> 30-day history preserved!)
    // CRITICAL: Always pass through sanitizeForFirestore() so nested arrays (bullets/tables) and undefined values NEVER crash setDoc()!
    const dailyPath = `daily_content/${key}`;
    const activeWriteDb = getActiveWriteFirebase().firestore || firestoreDb;
    const dailyPayload = sanitizeForFirestore({
      class_id: bundledDoc.class_id,
      subject_id: bundledDoc.subject_id,
      date: bundledDoc.date,
      note: bundledDoc.note,
      auto_homework: bundledDoc.auto_homework,
      regular_homework: bundledDoc.regular_homework,
    });
    try {
      await setDoc(doc(activeWriteDb, 'daily_content', key), dailyPayload);
      void trackFirebaseBytes('firestore', estimatePayloadBytes(dailyPayload));
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, dailyPath);
    }

    // 4. Update classes/{classId} ONLY when verified live Note or Homework exists
    if (hasVerifiedContent) {
      try {
        const clsRef = doc(firestoreDb, 'classes', entry.class_id);
        const clsSnap = await getDoc(clsRef);
        if (clsSnap.exists()) {
          const clsData = clsSnap.data() as Omit<ClassDoc, 'id'>;
          const nextSubjects = (clsData.subjects || []).map(applyLiveSubjectUpdate);
          await updateDoc(clsRef, sanitizeForFirestore({ subjects: nextSubjects }));
        }
      } catch {
        // Non-fatal if teacher lacks class update permission or class not seeded yet
      }
    }

    // 5. Initialize brand-new AI Homework stats strictly at 0/0/0 in RTDB & bump class cache version
    if (HAS_RTDB && realtimeDb) {
      try {
        await set(ref(realtimeDb, `meta/versions/${entry.class_id}`), nowVer);
      } catch {
        // Non-fatal
      }

      if (Array.isArray(entry.auto_homework) && entry.auto_homework.length > 0) {
        await Promise.all(
          entry.auto_homework.map(async (hw) => {
            const cleanId = hw.id.replace(/[.#$/[\]]/g, '_');
            if (!cleanId) return;
            try {
              await runTransaction(
                ref(realtimeDb!, `hw_stats/${cleanId}`),
                (current: HomeworkAttemptStats | null) =>
                  current || { attempted: 0, correct: 0, wrong: 0 }
              );
            } catch {
              // Non-fatal
            }
          })
        );
      }
    }
    await offlineDb.setMeta(`ver_daily_${key}`, nowVer);
    await offlineDb.setMeta(`ver_class_${entry.class_id}`, nowVer);
  },

  async approveRegeneratedNoteLive(
    entry: AdminUploadEntry,
    newNote: NotePayload
  ): Promise<void> {
    const key = `${entry.class_id}_${entry.subject_id}_${entry.date}`;
    const cached = await offlineDb.getCachedDailyContent(key);

    const updatedDoc: DailyContentDoc = {
      key,
      class_id: entry.class_id,
      subject_id: entry.subject_id,
      date: entry.date,
      note: newNote,
      auto_homework: entry.auto_homework || cached?.auto_homework || [],
      regular_homework: entry.regular_homework || cached?.regular_homework || [],
    };

    await offlineDb.saveCachedDailyContent(updatedDoc);
    const nowVer = Date.now();
    const todayIST = getTodayIST();
    const hasVerifiedContent = hasVerifiedLiveDailyContent(updatedDoc);
    const isTodayEntry = entry.date === todayIST;
    const approvedTopic = (newNote.topic_name || entry.topic_name || '').trim();

    if (hasVerifiedContent && isTodayEntry) {
      const cachedClass = await offlineDb.getCachedClass(entry.class_id);
      if (cachedClass) {
        const updatedSubjects = cachedClass.subjects.map((s) =>
          s.id === entry.subject_id
            ? {
                ...s,
                last_live_date: todayIST,
                has_live_content: true,
                today_class_status: true,
                has_new_note: true,
                ...(approvedTopic ? { today_topic: approvedTopic } : {}),
              }
            : s
        );
        await offlineDb.saveCachedClass({ ...cachedClass, subjects: updatedSubjects });
      }
    }

    if (!IS_DEMO_MODE && firestoreDb) {
      const dailyPath = `daily_content/${key}`;
      const activeWriteDb = getActiveWriteFirebase().firestore || firestoreDb;
      try {
        await setDoc(
          doc(activeWriteDb, 'daily_content', key),
          sanitizeForFirestore({
            class_id: updatedDoc.class_id,
            subject_id: updatedDoc.subject_id,
            date: updatedDoc.date,
            note: updatedDoc.note,
            auto_homework: updatedDoc.auto_homework,
            regular_homework: updatedDoc.regular_homework,
          })
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, dailyPath);
      }

      if (hasVerifiedContent && isTodayEntry) {
        try {
          const clsRef = doc(firestoreDb, 'classes', entry.class_id);
          const clsSnap = await getDoc(clsRef);
          if (clsSnap.exists()) {
            const clsData = clsSnap.data() as Omit<ClassDoc, 'id'>;
            const nextSubjects = (clsData.subjects || []).map((s) =>
              s.id === entry.subject_id
                ? {
                    ...s,
                    last_live_date: todayIST,
                    has_live_content: true,
                    today_class_status: true,
                    has_new_note: true,
                    ...(approvedTopic ? { today_topic: approvedTopic } : {}),
                  }
                : s
            );
            await updateDoc(clsRef, sanitizeForFirestore({ subjects: nextSubjects }));
          }
        } catch {
          // non-fatal
        }
      }
    }

    if (HAS_RTDB && realtimeDb) {
      try {
        await set(ref(realtimeDb, `meta/versions/${entry.class_id}`), nowVer);
      } catch {
        // ignore
      }
    }
    await offlineDb.setMeta(`ver_daily_${key}`, nowVer);
    await offlineDb.setMeta(`ver_class_${entry.class_id}`, nowVer);
  },

  async deleteAdminUploadFromLive(entry: AdminUploadEntry): Promise<void> {
    const key = `${entry.class_id}_${entry.subject_id}_${entry.date}`;
    const emptyDoc: DailyContentDoc = {
      key,
      class_id: entry.class_id,
      subject_id: entry.subject_id,
      date: entry.date,
      note: null,
      auto_homework: [],
      regular_homework: [],
    };

    await offlineDb.saveCachedDailyContent(emptyDoc);

    const isTodayEntry = entry.date === getTodayIST();
    const cachedClass = await offlineDb.getCachedClass(entry.class_id);
    if (cachedClass) {
      const updatedSubjects = cachedClass.subjects.map((s) =>
        s.id === entry.subject_id
          ? {
              ...s,
              has_new_note: false,
              ...(isTodayEntry
                ? {
                    today_class_status: false,
                    today_topic: '',
                    last_live_date: '',
                    has_live_content: false,
                  }
                : {}),
            }
          : s
      );
      await offlineDb.saveCachedClass({ ...cachedClass, subjects: updatedSubjects });
    }

    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const cls = state.classes.find((c) => c.id === entry.class_id);
      if (cls) {
        cls.subjects = cls.subjects.map((s) =>
          s.id === entry.subject_id
            ? {
                ...s,
                has_new_note: false,
                ...(isTodayEntry
                  ? {
                      today_class_status: false,
                      today_topic: '',
                      last_live_date: '',
                      has_live_content: false,
                    }
                  : {}),
              }
            : s
        );
        saveDemoState(state);
      }
      return;
    }

    const dailyPath = `daily_content/${key}`;
    try {
      await setDoc(
        doc(firestoreDb, 'daily_content', key),
        sanitizeForFirestore({
          class_id: emptyDoc.class_id,
          subject_id: emptyDoc.subject_id,
          date: emptyDoc.date,
          note: null,
          auto_homework: [],
          regular_homework: [],
        })
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, dailyPath);
    }

    try {
      const clsRef = doc(firestoreDb, 'classes', entry.class_id);
      const clsSnap = await getDoc(clsRef);
      if (clsSnap.exists()) {
        const clsData = clsSnap.data() as Omit<ClassDoc, 'id'>;
        const nextSubjects = (clsData.subjects || []).map((s) =>
          s.id === entry.subject_id
            ? {
                ...s,
                has_new_note: false,
                ...(isTodayEntry
                  ? {
                      today_class_status: false,
                      today_topic: '',
                      last_live_date: '',
                      has_live_content: false,
                    }
                  : {}),
              }
            : s
        );
        await updateDoc(clsRef, sanitizeForFirestore({ subjects: nextSubjects }));
      }
    } catch {
      // non-fatal
    }

    const nowVer = Date.now();
    if (HAS_RTDB && realtimeDb) {
      try {
        await set(ref(realtimeDb, `meta/versions/${entry.class_id}`), nowVer);
      } catch {
        // ignore
      }
    }
    await offlineDb.setMeta(`ver_daily_${key}`, nowVer);
    await offlineDb.setMeta(`ver_class_${entry.class_id}`, nowVer);
  },

  // =========================================================================
  // 12. ADMIN SETTING (Banner | Ownership | Web Setting | Main Banner)
  // =========================================================================

  /** Safe URL normalizer: auto-prepends https:// and blocks unsafe schemes */
  normalizeOptionalLinkUrl(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return '';
      }
      return parsed.toString();
    } catch {
      return '';
    }
  },

  // --- TAB 1: Promo Banners (RTDB promo_banners — 0 Firestore reads) ---
  async getPromoBanners(): Promise<PromoBanner[]> {
    const cached = await offlineDb.getCachedPromoBanners();

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const list = Array.isArray(state.promoBanners)
        ? state.promoBanners
        : DEMO_PROMO_BANNERS;
      if (!state.promoBanners) {
        state.promoBanners = list;
        saveDemoState(state);
      }
      const sorted = [...list].sort((a, b) => a.created_at - b.created_at);
      void offlineDb.setCachedPromoBanners(sorted);
      return sorted;
    }

    try {
      const snap = await get(ref(realtimeDb, 'promo_banners'));
      if (snap.exists()) {
        const raw = snap.val() as Record<string, PromoBanner>;
        const list = Object.values(raw || {})
          .filter((b) => b && typeof b.image_url === 'string')
          .sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
        void offlineDb.setCachedPromoBanners(list);
        return list;
      }
      void offlineDb.setCachedPromoBanners([]);
      return [];
    } catch {
      return cached || [];
    }
  },

  async savePromoBanner(params: {
    id?: string;
    image_url: string;
    public_id?: string;
    link_url?: string;
    created_at?: number;
  }): Promise<PromoBanner> {
    const id = params.id || `banner_${Date.now()}`;
    const safeLink = this.normalizeOptionalLinkUrl(params.link_url || '');
    const record: PromoBanner = {
      id,
      image_url: params.image_url,
      ...(params.public_id ? { public_id: params.public_id } : {}),
      link_url: safeLink,
      created_at: params.created_at || Date.now(),
    };

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const existing = Array.isArray(state.promoBanners)
        ? state.promoBanners
        : [...DEMO_PROMO_BANNERS];
      const idx = existing.findIndex((b) => b.id === id);
      const oldUrl = idx >= 0 ? existing[idx].image_url : null;
      if (idx >= 0) existing[idx] = record;
      else existing.push(record);
      state.promoBanners = existing;
      saveDemoState(state);
      void trackFirebaseBytes('rtdb', estimatePayloadBytes(record));
      await offlineDb.setCachedPromoBanners(existing);
      if (oldUrl && oldUrl !== record.image_url) {
        void evictCachedMediaByUrl(oldUrl);
      }
      return record;
    }

    const cachedBefore = (await offlineDb.getCachedPromoBanners()) || [];
    const oldBanner = cachedBefore.find((b) => b.id === id);
    await set(ref(realtimeDb, `promo_banners/${id}`), record);
    void trackFirebaseBytes('rtdb', estimatePayloadBytes(record));
    const next = [...cachedBefore.filter((b) => b.id !== id), record].sort(
      (a, b) => a.created_at - b.created_at
    );
    await offlineDb.setCachedPromoBanners(next);
    if (oldBanner?.image_url && oldBanner.image_url !== record.image_url) {
      void evictCachedMediaByUrl(oldBanner.image_url);
    }
    return record;
  },

  async deletePromoBanner(bannerId: string): Promise<void> {
    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const existing = Array.isArray(state.promoBanners)
        ? state.promoBanners
        : [...DEMO_PROMO_BANNERS];
      const removed = existing.find((b) => b.id === bannerId);
      const next = existing.filter((b) => b.id !== bannerId);
      state.promoBanners = next;
      saveDemoState(state);
      await offlineDb.setCachedPromoBanners(next);
      if (removed?.image_url) void evictCachedMediaByUrl(removed.image_url);
      return;
    }

    const cached = (await offlineDb.getCachedPromoBanners()) || [];
    const removed = cached.find((b) => b.id === bannerId);
    await remove(ref(realtimeDb, `promo_banners/${bannerId}`));
    await offlineDb.setCachedPromoBanners(cached.filter((b) => b.id !== bannerId));
    if (removed?.image_url) void evictCachedMediaByUrl(removed.image_url);
  },

  // --- TAB 4: Main Banner (RTDB live_banner — 0 Firestore reads) ---
  async saveLiveBanner(banner: LiveBanner): Promise<LiveBanner> {
    const slots = (banner.slots || []).slice(0, 4);
    const morningSlot = slots[0];
    const eveningSlot = slots[1];

    const normalized: LiveBanner = {
      site_name: banner.site_name.trim() || 'Sankalp Coaching',
      today_status: banner.today_status,
      morning_timing: morningSlot
        ? morningSlot.enabled
          ? morningSlot.timing.trim() || 'Yes'
          : 'No'
        : banner.morning_timing,
      evening_timing: eveningSlot
        ? eveningSlot.enabled
          ? eveningSlot.timing.trim() || 'Yes'
          : 'No'
        : banner.evening_timing,
      today_notice: banner.today_notice.trim(),
      updated_at: Date.now(),
      slots,
    };

    await offlineDb.setCachedBanner(normalized);

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      state.banner = normalized;
      saveDemoState(state);
      return normalized;
    }

    await set(ref(realtimeDb, 'live_banner'), normalized);
    return normalized;
  },

  // --- TAB 2: Ownership / Teachers (Firestore teachers/{encodedEmail}) ---
  async getTeachers(): Promise<TeacherRecord[]> {
    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const list = Array.isArray(state.teachers) ? state.teachers : DEMO_TEACHERS;
      if (!state.teachers) {
        state.teachers = list;
        saveDemoState(state);
      }
      return [...list].sort((a, b) => b.createdAt - a.createdAt);
    }

    const path = 'teachers';
    try {
      const snap = await getDocs(collection(firestoreDb, path));
      return snap.docs
        .map((d) => ({
          id: d.id,
          ...(d.data() as Omit<TeacherRecord, 'id'>),
        }))
        .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  },

  async saveTeacher(params: {
    email: string;
    name: string;
    allowedClasses: string[];
    assignedSubject: string;
    allowedTools: AdminToolId[];
    firstLoginDone?: boolean;
    createdAt?: number;
  }): Promise<TeacherRecord> {
    const cleanEmail = params.email.trim().toLowerCase();
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Please enter a valid email address.');
    }
    if (cleanEmail === ADMIN_EMAIL.toLowerCase()) {
      throw new Error('Master Admin already has full access');
    }

    const cleanName = params.name.trim().slice(0, 100);
    if (cleanName.length < 2) {
      throw new Error('Please enter the teacher name.');
    }
    const classesList = Array.from(new Set(params.allowedClasses.filter(Boolean))).slice(0, 20);
    if (classesList.length === 0) {
      throw new Error('Please select at least one class.');
    }
    const singleSubject = params.assignedSubject.trim();
    if (!singleSubject) {
      throw new Error('Please select one assigned subject.');
    }
    const cleanTools = Array.from(new Set(params.allowedTools));
    if (cleanTools.length === 0) {
      throw new Error('Please select at least one Admin tool.');
    }

    const encodedId = encodeTeacherEmailKey(cleanEmail);
    const record: TeacherRecord = {
      id: encodedId,
      email: cleanEmail,
      name: cleanName,
      allowedClasses: classesList,
      assignedSubject: singleSubject,
      allowedTools: cleanTools,
      firstLoginDone: Boolean(params.firstLoginDone),
      createdAt: params.createdAt || Date.now(),
    };

    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const list = Array.isArray(state.teachers) ? [...state.teachers] : [...DEMO_TEACHERS];
      const idx = list.findIndex((t) => t.id === encodedId);
      if (idx >= 0) list[idx] = record;
      else list.unshift(record);
      state.teachers = list;
      saveDemoState(state);
      return record;
    }

    const path = `teachers/${encodedId}`;
    try {
      await setDoc(doc(firestoreDb, 'teachers', encodedId), {
        email: record.email,
        name: record.name,
        allowedClasses: record.allowedClasses,
        assignedSubject: record.assignedSubject,
        allowedTools: record.allowedTools,
        firstLoginDone: record.firstLoginDone,
        createdAt: record.createdAt,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }

    return record;
  },

  async deleteTeacher(encodedEmailId: string): Promise<void> {
    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const list = Array.isArray(state.teachers) ? state.teachers : [...DEMO_TEACHERS];
      state.teachers = list.filter((t) => t.id !== encodedEmailId);
      saveDemoState(state);
      return;
    }

    const path = `teachers/${encodedEmailId}`;
    try {
      await deleteDoc(doc(firestoreDb, 'teachers', encodedEmailId));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  },

  async markTeacherFirstLoginDone(encodedEmailId: string): Promise<void> {
    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const list = Array.isArray(state.teachers) ? state.teachers : [];
      const found = list.find((t) => t.id === encodedEmailId);
      if (found) {
        found.firstLoginDone = true;
        saveDemoState(state);
      }
      return;
    }

    const path = `teachers/${encodedEmailId}`;
    try {
      await updateDoc(doc(firestoreDb, 'teachers', encodedEmailId), {
        firstLoginDone: true,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  },

  // --- Live Add Class & Live Add Subject (Writes to Firestore + Bumps RTDB Version) ---
  async addClassLive(rawName: string): Promise<ClassDoc> {
    const cleanName = rawName.trim().slice(0, 60);
    if (!cleanName) throw new Error('Enter a valid class name.');

    const existing = await this.getClassesList();
    const baseSlug = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48);
    const id =
      existing.some((c) => c.id === baseSlug) || !baseSlug
        ? `${baseSlug || 'class'}_${String(Date.now()).slice(-4)}`
        : baseSlug;

    const maxOrder = existing.reduce((m, c) => Math.max(m, c.sort_order || 0), 0);
    const newClass: ClassDoc = {
      id,
      name: cleanName,
      sort_order: Math.min(100, maxOrder + 1),
      subjects: [],
    };

    await offlineDb.saveCachedClass(newClass);

    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      state.classes = [...state.classes, newClass];
      state.dashboardStats.total_classes = state.classes.length;
      saveDemoState(state);
      return newClass;
    }

    const path = `classes/${id}`;
    try {
      await setDoc(doc(firestoreDb, 'classes', id), {
        name: newClass.name,
        sort_order: newClass.sort_order,
        subjects: [],
      });
      void updateDoc(doc(firestoreDb, 'app_meta', 'dashboard_stats'), {
        total_classes: increment(1),
      }).catch(() => {});
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, path);
    }

    if (HAS_RTDB && realtimeDb) {
      try {
        await set(ref(realtimeDb, `meta/versions/${id}`), Date.now());
      } catch {
        // ignore
      }
    }

    return newClass;
  },

  async addSubjectToClassesLive(
    classIds: string[],
    rawSubjectName: string
  ): Promise<SubjectItem> {
    const cleanName = rawSubjectName.trim().slice(0, 60);
    if (!cleanName) throw new Error('Enter a valid subject name.');
    if (classIds.length === 0) throw new Error('Select at least one class first.');

    const slug =
      cleanName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 40) || `subject_${String(Date.now()).slice(-4)}`;

    const lower = cleanName.toLowerCase();
    let icon_key: SubjectIconKey = 'book';
    let accent_color = '#2563EB';
    if (lower.includes('math')) {
      icon_key = 'calculator';
      accent_color = '#2563EB';
    } else if (lower.includes('phy') || lower.includes('atom')) {
      icon_key = 'atom';
      accent_color = '#0EA5E9';
    } else if (lower.includes('sci') || lower.includes('chem') || lower.includes('bio')) {
      icon_key = 'flask';
      accent_color = '#10B981';
    } else if (lower.includes('eng')) {
      icon_key = 'languages';
      accent_color = '#6366F1';
    } else if (lower.includes('soc') || lower.includes('geo') || lower.includes('hist')) {
      icon_key = 'globe';
      accent_color = '#0EA5E9';
    } else if (lower.includes('sans') || lower.includes('art')) {
      icon_key = 'pen';
      accent_color = '#EC4899';
    } else if (lower.includes('hin')) {
      icon_key = 'book';
      accent_color = '#F59E0B';
    }

    const newSubject: SubjectItem = {
      id: slug,
      name: cleanName,
      icon_key,
      accent_color,
      today_class_status: false,
      has_new_note: false,
    };

    const nowVer = Date.now();

    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      for (const cls of state.classes) {
        if (!classIds.includes(cls.id)) continue;
        if (!cls.subjects.some((s) => s.id === newSubject.id)) {
          cls.subjects = [...cls.subjects, newSubject].slice(0, 20);
          await offlineDb.saveCachedClass(cls);
        }
      }
      saveDemoState(state);
      return newSubject;
    }

    for (const cid of classIds) {
      const path = `classes/${cid}`;
      try {
        const clsRef = doc(firestoreDb, 'classes', cid);
        const snap = await getDoc(clsRef);
        if (!snap.exists()) continue;
        const clsData = snap.data() as Omit<ClassDoc, 'id'>;
        const currentSubjects = Array.isArray(clsData.subjects) ? clsData.subjects : [];
        if (currentSubjects.some((s) => s.id === newSubject.id)) continue;
        const nextSubjects = [...currentSubjects, newSubject].slice(0, 20);
        await updateDoc(clsRef, { subjects: nextSubjects });
        await offlineDb.saveCachedClass({
          id: cid,
          name: clsData.name,
          sort_order: clsData.sort_order,
          subjects: nextSubjects,
        });
        if (HAS_RTDB && realtimeDb) {
          void set(ref(realtimeDb, `meta/versions/${cid}`), nowVer).catch(() => {});
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, path);
      }
    }

    void this.getAdminDashboardStats().catch(() => {});
    return newSubject;
  },

  // --- TAB 3: Web Setting (Master Admin ONLY) ---
  async saveWebSettings(params: {
    siteName: string;
    newAdminPassword?: string;
    newWebsitePassword?: string;
    openAdmission: boolean;
    importantPassword: boolean;
    subjectVoices?: SubjectVoiceMap;
  }): Promise<{ security: SecurityConfig; banner: LiveBanner }> {
    const cleanSiteName = params.siteName.trim().slice(0, 80);
    if (!cleanSiteName) {
      throw new Error('Website Name cannot be empty.');
    }

    const adminPass = (params.newAdminPassword || '').trim();
    if (adminPass && adminPass.length < 4) {
      throw new Error('Admin Password must be at least 4 characters.');
    }

    const webPass = (params.newWebsitePassword || '').trim();
    if (webPass && webPass.length < 4) {
      throw new Error('Website Password must be at least 4 characters.');
    }

    const currentSec = await this.getSecurityConfig();
    const currentBanner = await this.getLiveBanner();

    const nextAdminHash = adminPass
      ? await sha256Hex(adminPass)
      : currentSec.admin_passcode_hash;
    const nextEntryHash = webPass
      ? await sha256Hex(webPass)
      : currentSec.entry_password_hash;

    const resolvedSubjectVoices = normalizeSubjectVoiceMap(
      params.subjectVoices ?? currentSec.subject_voices
    );

    const updatedSecurity: SecurityConfig = {
      site_name: cleanSiteName,
      open_admission: params.openAdmission,
      entry_password_enabled: params.importantPassword,
      entry_password_hash: nextEntryHash,
      admin_passcode_hash: nextAdminHash,
      admin_email: ADMIN_EMAIL,
      subject_voices: resolvedSubjectVoices,
    };

    const updatedBanner: LiveBanner = {
      ...currentBanner,
      site_name: cleanSiteName,
      updated_at: Date.now(),
    };

    try {
      sessionStorage.setItem(SECURITY_SESSION_KEY, JSON.stringify(updatedSecurity));
    } catch {
      // ignore
    }
    instantCache.setSecurityConfig(updatedSecurity);
    mirrorWebSettingsLocal({
      site_name: cleanSiteName,
      subject_voices: resolvedSubjectVoices,
    });
    await offlineDb.setCachedBanner(updatedBanner);

    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      state.security = updatedSecurity;
      state.banner = updatedBanner;
      saveDemoState(state);
      return { security: updatedSecurity, banner: updatedBanner };
    }

    const path = 'app_security/config';
    try {
      await setDoc(doc(firestoreDb, 'app_security', 'config'), updatedSecurity);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }

    if (HAS_RTDB && realtimeDb) {
      try {
        await update(ref(realtimeDb, 'live_banner'), {
          site_name: cleanSiteName,
          updated_at: updatedBanner.updated_at,
        });
      } catch {
        // non-fatal
      }
    }

    return { security: updatedSecurity, banner: updatedBanner };
  },

  async saveSubjectVoice(
    subjectName: string,
    voiceId: StudioVoiceId
  ): Promise<SecurityConfig> {
    const cleanSubject = subjectName.trim().slice(0, 60);
    if (!cleanSubject) {
      throw new Error('Please choose a valid subject.');
    }
    const normalizedVoice = normalizeStudioVoiceId(voiceId, 'Aoede');
    const currentSec = await this.getSecurityConfig();
    const mergedVoices: SubjectVoiceMap = {
      ...normalizeSubjectVoiceMap(currentSec.subject_voices),
      [cleanSubject]: normalizedVoice,
    };

    const updatedSecurity: SecurityConfig = {
      ...(currentSec.site_name ? { site_name: currentSec.site_name } : {}),
      ...(typeof currentSec.open_admission === 'boolean'
        ? { open_admission: currentSec.open_admission }
        : {}),
      entry_password_enabled: Boolean(currentSec.entry_password_enabled),
      entry_password_hash: currentSec.entry_password_hash,
      admin_passcode_hash: currentSec.admin_passcode_hash,
      admin_email: currentSec.admin_email || ADMIN_EMAIL,
      subject_voices: mergedVoices,
    };

    try {
      sessionStorage.setItem(SECURITY_SESSION_KEY, JSON.stringify(updatedSecurity));
    } catch {
      // ignore
    }
    instantCache.setSecurityConfig(updatedSecurity);
    mirrorWebSettingsLocal({
      site_name: updatedSecurity.site_name,
      subject_voices: mergedVoices,
    });

    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      state.security = updatedSecurity;
      saveDemoState(state);
      return updatedSecurity;
    }

    const path = 'app_security/config';
    try {
      await setDoc(doc(firestoreDb, 'app_security', 'config'), updatedSecurity);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }

    return updatedSecurity;
  },

  // =========================================================================
  // 13. ADMIN CLASS & SUBJECT MANAGER (Firestore classes + RTDB version bump)
  // =========================================================================
  async renameClassLive(classId: string, rawName: string): Promise<ClassDoc> {
    const cleanName = rawName.trim().slice(0, 60);
    if (!cleanName) throw new Error('Class name cannot be empty.');

    const nowVer = Date.now();

    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const target = state.classes.find((c) => c.id === classId);
      if (!target) throw new Error('Class not found.');
      target.name = cleanName;
      saveDemoState(state);
      await offlineDb.saveCachedClass(target);
      return { ...target };
    }

    const path = `classes/${classId}`;
    try {
      const clsRef = doc(firestoreDb, 'classes', classId);
      const snap = await getDoc(clsRef);
      if (!snap.exists()) throw new Error('Class not found.');
      const clsData = snap.data() as Omit<ClassDoc, 'id'>;
      await updateDoc(clsRef, { name: cleanName });
      const updated: ClassDoc = {
        id: classId,
        name: cleanName,
        sort_order: clsData.sort_order,
        subjects: clsData.subjects || [],
      };
      await offlineDb.saveCachedClass(updated);
      if (HAS_RTDB && realtimeDb) {
        void set(ref(realtimeDb, `meta/versions/${classId}`), nowVer).catch(() => {});
      }
      return updated;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  },

  async deleteClassLive(classId: string): Promise<void> {
    await offlineDb.deleteCachedClass(classId);

    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      state.classes = state.classes.filter((c) => c.id !== classId);
      state.dashboardStats.total_classes = state.classes.length;
      saveDemoState(state);
      return;
    }

    const path = `classes/${classId}`;
    try {
      await deleteDoc(doc(firestoreDb, 'classes', classId));
      void updateDoc(doc(firestoreDb, 'app_meta', 'dashboard_stats'), {
        total_classes: increment(-1),
      }).catch(() => {});
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }

    if (HAS_RTDB && realtimeDb) {
      void set(ref(realtimeDb, `meta/versions/${classId}`), Date.now()).catch(() => {});
    }
  },

  async renameSubjectLive(
    classId: string,
    subjectId: string,
    rawName: string
  ): Promise<ClassDoc> {
    const cleanName = rawName.trim().slice(0, 60);
    if (!cleanName) throw new Error('Subject name cannot be empty.');
    const nowVer = Date.now();

    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const target = state.classes.find((c) => c.id === classId);
      if (!target) throw new Error('Class not found.');
      target.subjects = target.subjects.map((s) =>
        s.id === subjectId ? { ...s, name: cleanName } : s
      );
      saveDemoState(state);
      await offlineDb.saveCachedClass(target);
      return { ...target };
    }

    const path = `classes/${classId}`;
    try {
      const clsRef = doc(firestoreDb, 'classes', classId);
      const snap = await getDoc(clsRef);
      if (!snap.exists()) throw new Error('Class not found.');
      const clsData = snap.data() as Omit<ClassDoc, 'id'>;
      const nextSubjects = (clsData.subjects || []).map((s) =>
        s.id === subjectId ? { ...s, name: cleanName } : s
      );
      await updateDoc(clsRef, { subjects: nextSubjects });
      const updated: ClassDoc = {
        id: classId,
        name: clsData.name,
        sort_order: clsData.sort_order,
        subjects: nextSubjects,
      };
      await offlineDb.saveCachedClass(updated);
      if (HAS_RTDB && realtimeDb) {
        void set(ref(realtimeDb, `meta/versions/${classId}`), nowVer).catch(() => {});
      }
      return updated;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  },

  async deleteSubjectLive(classId: string, subjectId: string): Promise<ClassDoc> {
    const nowVer = Date.now();

    if (IS_DEMO_MODE || !firestoreDb) {
      const state = loadDemoState();
      const target = state.classes.find((c) => c.id === classId);
      if (!target) throw new Error('Class not found.');
      target.subjects = target.subjects.filter((s) => s.id !== subjectId);
      saveDemoState(state);
      await offlineDb.saveCachedClass(target);
      return { ...target };
    }

    const path = `classes/${classId}`;
    try {
      const clsRef = doc(firestoreDb, 'classes', classId);
      const snap = await getDoc(clsRef);
      if (!snap.exists()) throw new Error('Class not found.');
      const clsData = snap.data() as Omit<ClassDoc, 'id'>;
      const nextSubjects = (clsData.subjects || []).filter((s) => s.id !== subjectId);
      await updateDoc(clsRef, { subjects: nextSubjects });
      const updated: ClassDoc = {
        id: classId,
        name: clsData.name,
        sort_order: clsData.sort_order,
        subjects: nextSubjects,
      };
      await offlineDb.saveCachedClass(updated);
      if (HAS_RTDB && realtimeDb) {
        void set(ref(realtimeDb, `meta/versions/${classId}`), nowVer).catch(() => {});
      }
      void this.getAdminDashboardStats().catch(() => {});
      return updated;
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, path);
    }
  },

  // =========================================================================
  // 14. ADMIN GROUP CHAT MANAGER (RTDB chat_groups + chat_messages — 0 Firestore reads for Chat)
  // =========================================================================
  async getAllChatGroupsForAdmin(): Promise<ChatGroup[]> {
    const now = Date.now();

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      if (!Array.isArray(state.groups) || state.groups.length === 0) {
        state.groups = [...DEMO_CHAT_GROUPS];
        saveDemoState(state);
      }
      let dirty = false;
      for (const g of state.groups) {
        if (g.frozen_until && g.frozen_until <= now) {
          g.frozen_until = null;
          dirty = true;
        }
      }
      if (dirty) saveDemoState(state);
      return [...state.groups].sort(
        (a, b) => (b.last_message_at || b.created_at || 0) - (a.last_message_at || a.created_at || 0)
      );
    }

    try {
      const snap = await get(ref(realtimeDb, 'chat_groups'));
      if (!snap.exists()) return [];
      const raw = snap.val() as Record<string, ChatGroup>;
      const list: ChatGroup[] = [];
      for (const [id, g] of Object.entries(raw || {})) {
        if (!g) continue;
        let frozenUntil = g.frozen_until ?? null;
        if (frozenUntil && frozenUntil <= now) {
          frozenUntil = null;
          void update(ref(realtimeDb, `chat_groups/${id}`), { frozen_until: null }).catch(() => {});
        }
        list.push({
          ...g,
          id,
          avatar_url: g.avatar_url || makeAvatarSvg(g.name || 'GR', '#2563EB'),
          member_ids: Array.isArray(g.member_ids) ? g.member_ids : [],
          blocked_members: g.blocked_members || {},
          excluded_members: g.excluded_members || {},
          frozen_until: frozenUntil,
          member_count: g.member_count || (Array.isArray(g.member_ids) ? g.member_ids.length : 1),
          last_message: g.last_message || '',
          last_message_at: g.last_message_at || g.created_at || 0,
          unread_count: g.unread_count || 0,
        });
      }
      return list.sort(
        (a, b) => (b.last_message_at || b.created_at || 0) - (a.last_message_at || a.created_at || 0)
      );
    } catch {
      return [];
    }
  },

  subscribeGroupMeta(
    groupId: string,
    onUpdate: (group: ChatGroup | null) => void
  ): () => void {
    let active = true;

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const emitDemo = () => {
        if (!active) return;
        const state = loadDemoState();
        const found = state.groups.find((g) => g.id === groupId) || null;
        if (found && found.frozen_until && found.frozen_until <= Date.now()) {
          found.frozen_until = null;
          saveDemoState(state);
        }
        onUpdate(found ? { ...found } : null);
      };
      emitDemo();
      const timer = window.setInterval(emitDemo, 2500);
      return () => {
        active = false;
        window.clearInterval(timer);
      };
    }

    const groupRef = ref(realtimeDb, `chat_groups/${groupId}`);
    const handleVal = (snap: { exists: () => boolean; val: () => unknown }) => {
      if (!active) return;
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      const g = snap.val() as ChatGroup;
      let frozenUntil = g.frozen_until ?? null;
      if (frozenUntil && frozenUntil <= Date.now() && realtimeDb) {
        frozenUntil = null;
        void update(ref(realtimeDb, `chat_groups/${groupId}`), { frozen_until: null }).catch(
          () => {}
        );
      }
      onUpdate({
        ...g,
        id: groupId,
        member_ids: Array.isArray(g.member_ids) ? g.member_ids : [],
        blocked_members: g.blocked_members || {},
        excluded_members: g.excluded_members || {},
        frozen_until: frozenUntil,
        pinnedMessage: g.pinnedMessage ?? null,
      });
    };

    onValue(groupRef, handleVal);
    return () => {
      active = false;
      off(groupRef, 'value', handleVal);
    };
  },

  async createChatGroup(params: {
    name: string;
    avatar_url?: string;
    class_id?: string;
    member_ids?: string[];
    member_count?: number;
  }): Promise<ChatGroup> {
    const cleanName = params.name.trim().slice(0, 80);
    if (!cleanName) throw new Error('Group name is required.');

    const cleanClassId = params.class_id?.trim() || '';
    const memberIds = Array.from(new Set(params.member_ids || []));

    if (!cleanClassId && memberIds.length === 0) {
      throw new Error('Select a Class or at least one Student.');
    }

    const scope: 'all' | 'class' | 'custom' = cleanClassId ? 'class' : 'custom';
    const now = Date.now();
    const id = `grp_${now}_${Math.floor(Math.random() * 1000)}`;
    const group: ChatGroup = {
      id,
      name: cleanName,
      scope,
      ...(cleanClassId ? { class_id: cleanClassId } : {}),
      member_ids: memberIds,
      blocked_members: {},
      excluded_members: {},
      frozen_until: null,
      created_at: now,
      avatar_url: params.avatar_url || makeAvatarSvg(cleanName.slice(0, 2).toUpperCase(), '#2563EB'),
      member_count: Math.max(1, params.member_count ?? memberIds.length),
      last_message: 'Group created',
      last_message_at: now,
      unread_count: 0,
    };

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      state.groups = [group, ...(state.groups || [])];
      state.messages[id] = [];
      saveDemoState(state);
      return group;
    }

    await set(ref(realtimeDb, `chat_groups/${id}`), group);
    return group;
  },

  async updateChatGroupMeta(
    groupId: string,
    patch: { name?: string; avatar_url?: string }
  ): Promise<void> {
    const cleanPatch: Partial<ChatGroup> = {};
    if (patch.name !== undefined) {
      const n = patch.name.trim().slice(0, 80);
      if (!n) throw new Error('Group name cannot be empty.');
      cleanPatch.name = n;
    }
    if (patch.avatar_url !== undefined) {
      cleanPatch.avatar_url = patch.avatar_url;
    }

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const target = state.groups.find((g) => g.id === groupId);
      if (target) {
        const oldAvatar = target.avatar_url;
        Object.assign(target, cleanPatch);
        saveDemoState(state);
        if (cleanPatch.avatar_url && oldAvatar && oldAvatar !== cleanPatch.avatar_url) {
          void evictCachedMediaByUrl(oldAvatar);
        }
      }
      return;
    }

    let oldAvatarUrl: string | null = null;
    if (cleanPatch.avatar_url !== undefined) {
      try {
        const prevSnap = await get(ref(realtimeDb, `chat_groups/${groupId}/avatar_url`));
        if (prevSnap.exists()) oldAvatarUrl = String(prevSnap.val() || '');
      } catch {
        // ignore lookup failure
      }
    }
    await update(ref(realtimeDb, `chat_groups/${groupId}`), cleanPatch);
    if (cleanPatch.avatar_url && oldAvatarUrl && oldAvatarUrl !== cleanPatch.avatar_url) {
      void evictCachedMediaByUrl(oldAvatarUrl);
    }
  },

  async updateChatGroupMembers(
    groupId: string,
    params: {
      member_ids: string[];
      excluded_members: Record<string, boolean>;
      member_count: number;
    }
  ): Promise<void> {
    const cleanIds = Array.from(new Set(params.member_ids));

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const target = state.groups.find((g) => g.id === groupId);
      if (target) {
        target.member_ids = cleanIds;
        target.excluded_members = params.excluded_members;
        target.member_count = Math.max(0, params.member_count);
        saveDemoState(state);
      }
      return;
    }

    await update(ref(realtimeDb, `chat_groups/${groupId}`), {
      member_ids: cleanIds,
      excluded_members: params.excluded_members,
      member_count: Math.max(0, params.member_count),
    });
  },

  async syncChatGroupMemberCount(groupId: string, memberCount: number): Promise<void> {
    const safeCount = Math.max(0, Math.floor(memberCount));
    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const target = state.groups.find((g) => g.id === groupId);
      if (target && target.member_count !== safeCount) {
        target.member_count = safeCount;
        saveDemoState(state);
      }
      return;
    }
    try {
      await update(ref(realtimeDb, `chat_groups/${groupId}`), {
        member_count: safeCount,
      });
    } catch {
      // Non-fatal background sync
    }
  },

  async toggleBlockGroupMember(
    groupId: string,
    uid: string,
    blocked: boolean
  ): Promise<void> {
    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const target = state.groups.find((g) => g.id === groupId);
      if (target) {
        const nextMap = { ...(target.blocked_members || {}) };
        if (blocked) nextMap[uid] = true;
        else delete nextMap[uid];
        target.blocked_members = nextMap;
        saveDemoState(state);
      }
      return;
    }

    const memberRef = ref(realtimeDb, `chat_groups/${groupId}/blocked_members/${uid}`);
    if (blocked) {
      await set(memberRef, true);
    } else {
      await remove(memberRef);
    }
  },

  async removeStudentFromGroup(groupId: string, uid: string): Promise<void> {
    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const target = state.groups.find((g) => g.id === groupId);
      if (target) {
        target.member_ids = (target.member_ids || []).filter((id) => id !== uid);
        if (target.scope === 'class' || target.scope === 'all' || target.class_id) {
          target.excluded_members = { ...(target.excluded_members || {}), [uid]: true };
        }
        target.member_count = Math.max(0, (target.member_count || 1) - 1);
        saveDemoState(state);
      }
      return;
    }

    const snap = await get(ref(realtimeDb, `chat_groups/${groupId}`));
    if (!snap.exists()) return;
    const g = snap.val() as ChatGroup;
    const nextIds = (Array.isArray(g.member_ids) ? g.member_ids : []).filter((id) => id !== uid);
    const nextExcluded = { ...(g.excluded_members || {}) };
    if (g.scope === 'class' || g.scope === 'all' || g.class_id) {
      nextExcluded[uid] = true;
    }
    await update(ref(realtimeDb, `chat_groups/${groupId}`), {
      member_ids: nextIds,
      excluded_members: nextExcluded,
      member_count: Math.max(0, (g.member_count || 1) - 1),
    });
  },

  async setGroupFreeze(groupId: string, frozenUntil: number | null): Promise<void> {
    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const target = state.groups.find((g) => g.id === groupId);
      if (target) {
        target.frozen_until = frozenUntil;
        saveDemoState(state);
      }
      return;
    }

    await update(ref(realtimeDb, `chat_groups/${groupId}`), {
      frozen_until: frozenUntil,
    });
  },

  async deleteChatGroup(groupId: string): Promise<void> {
    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      state.groups = state.groups.filter((g) => g.id !== groupId);
      delete state.messages[groupId];
      saveDemoState(state);
      return;
    }

    await Promise.all([
      remove(ref(realtimeDb, `chat_groups/${groupId}`)),
      remove(ref(realtimeDb, `chat_messages/${groupId}`)),
    ]);
  },

  async deleteChatMessageForEveryone(chatId: string, messageId: string): Promise<void> {
    await offlineDb.deleteChatMessage(messageId);

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const next = (state.messages[chatId] || []).filter((m) => m.id !== messageId);
      state.messages[chatId] = next;
      const grp = state.groups.find((g) => g.id === chatId);
      if (grp) {
        const last = next[next.length - 1];
        grp.last_message = last ? last.text || (last.image_url ? 'Photo' : '') : '';
        grp.last_message_at = last ? last.created_at : grp.created_at || Date.now();
      }
      saveDemoState(state);
      notifyDemoChat(chatId, next);
      return;
    }

    await remove(ref(realtimeDb, `chat_messages/${chatId}/${messageId}`));
  },

  async editChatMessageText(
    chatId: string,
    messageId: string,
    newText: string
  ): Promise<void> {
    const clean = newText.trim();
    if (!clean) return;
    const editedAt = Date.now();

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const list = state.messages[chatId] || [];
      const updatedList = list.map((m) =>
        m.id === messageId ? { ...m, text: clean, edited_at: editedAt } : m
      );
      state.messages[chatId] = updatedList;
      const last = updatedList[updatedList.length - 1];
      if (last && last.id === messageId) {
        const grp = state.groups.find((g) => g.id === chatId);
        if (grp) grp.last_message = clean;
      }
      saveDemoState(state);
      const target = updatedList.find((m) => m.id === messageId);
      if (target) await offlineDb.saveChatMessage(target);
      notifyDemoChat(chatId, updatedList);
      return;
    }

    await update(ref(realtimeDb, `chat_messages/${chatId}/${messageId}`), {
      text: clean,
      edited_at: editedAt,
    });
  },

  async setGroupPinnedMessage(
    groupId: string,
    pinned: PinnedGroupMessage | null
  ): Promise<void> {
    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const target = state.groups.find((g) => g.id === groupId);
      if (target) {
        target.pinnedMessage = pinned;
        saveDemoState(state);
      }
      return;
    }

    const pinRef = ref(realtimeDb, `chat_groups/${groupId}/pinnedMessage`);
    if (pinned) {
      await set(pinRef, pinned);
    } else {
      await remove(pinRef);
    }
  },

  async sendAdminGroupMessage(params: {
    groupId: string;
    senderUid: string;
    senderName: string;
    senderAvatar: string;
    text: string;
    imageUrl?: string;
    imagePublicId?: string;
    localBlobKey?: string;
    replyTo?: ChatReplyPreview;
    clientMsgId?: string;
    createdAt?: number;
  }): Promise<ChatMessage> {
    const now = params.createdAt || Date.now();
    const previewText = params.text.trim() || (params.imageUrl ? 'Photo' : '');

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const msgId = params.clientMsgId || `msg_${now}_${Math.floor(Math.random() * 1000)}`;
      const msg: ChatMessage = {
        id: msgId,
        chat_id: params.groupId,
        sender_id: params.senderUid,
        sender_name: params.senderName,
        sender_avatar: params.senderAvatar,
        sender_role: 'admin',
        sender_is_admin: true,
        text: params.text.trim(),
        image_url: params.imageUrl,
        image_public_id: params.imagePublicId,
        local_blob_key: params.localBlobKey,
        ...(params.replyTo ? { reply_to: params.replyTo } : {}),
        created_at: now,
        is_seen: true,
      };
      const existing = state.messages[params.groupId] || [];
      if (!existing.some((m) => m.id === msgId)) {
        state.messages[params.groupId] = [...existing, msg];
      }
      const grp = state.groups.find((g) => g.id === params.groupId);
      if (grp) {
        grp.last_message = previewText;
        grp.last_message_at = now;
      }
      saveDemoState(state);
      void trackFirebaseBytes('rtdb', estimatePayloadBytes(msg));
      await offlineDb.saveChatMessage(msg);
      notifyDemoChat(params.groupId, state.messages[params.groupId]);
      return msg;
    }

    const activeRtdb = getActiveWriteFirebase().rtdb || realtimeDb;
    const msgRef = params.clientMsgId
      ? ref(activeRtdb, `chat_messages/${params.groupId}/${params.clientMsgId}`)
      : push(ref(activeRtdb, `chat_messages/${params.groupId}`));
    const payload: Omit<ChatMessage, 'id'> = {
      chat_id: params.groupId,
      sender_id: params.senderUid,
      sender_name: params.senderName,
      sender_avatar: params.senderAvatar,
      sender_role: 'admin',
      sender_is_admin: true,
      text: params.text.trim(),
      ...(params.imageUrl ? { image_url: params.imageUrl } : {}),
      ...(params.imagePublicId ? { image_public_id: params.imagePublicId } : {}),
      ...(params.replyTo ? { reply_to: params.replyTo } : {}),
      created_at: now,
      is_seen: true,
    };

    await set(msgRef, payload);
    void trackFirebaseBytes('rtdb', estimatePayloadBytes(payload));
    await update(ref(realtimeDb, `chat_groups/${params.groupId}`), {
      last_message: previewText,
      last_message_at: now,
    });

    const committed: ChatMessage = {
      id: msgRef.key || params.clientMsgId || `msg_${now}`,
      ...payload,
      local_blob_key: params.localBlobKey,
    };
    await offlineDb.saveChatMessage(committed);
    return committed;
  },

  /**
   * Flushes a single deterministic outbox record to RTDB (or Demo storage) using `clientMsgId`
   * as the exact RTDB key so neither foreground sync nor SW background sync can create duplicates.
   */
  async flushQueuedOutboxMessage(params: {
    clientMsgId: string;
    groupId: string;
    chatType: 'group' | 'personal' | 'admin_group';
    peerUid?: string;
    messagePayload: Omit<ChatMessage, 'id'>;
    previewText: string;
  }): Promise<ChatMessage> {
    const { clientMsgId, groupId, chatType, peerUid, messagePayload, previewText } = params;
    const now = messagePayload.created_at || Date.now();

    if (IS_DEMO_MODE || !HAS_RTDB || !realtimeDb) {
      const state = loadDemoState();
      const msg: ChatMessage = { id: clientMsgId, ...messagePayload };
      const existing = state.messages[groupId] || [];
      if (!existing.some((m) => m.id === clientMsgId)) {
        state.messages[groupId] = [...existing, msg];
      }
      if (chatType === 'group' || chatType === 'admin_group') {
        const grp = state.groups.find((g) => g.id === groupId);
        if (grp) {
          grp.last_message = previewText;
          grp.last_message_at = now;
        }
      } else {
        const contacts = state.personalContacts[messagePayload.sender_id] || [];
        const contact = contacts.find((c) => c.chat_id === groupId);
        if (contact) {
          contact.last_message = previewText;
          contact.last_message_at = now;
        }
      }
      saveDemoState(state);
      await offlineDb.saveChatMessage(msg);
      notifyDemoChat(groupId, state.messages[groupId]);
      return msg;
    }

    const activeRtdb = getActiveWriteFirebase().rtdb || realtimeDb;
    const msgRef = ref(activeRtdb, `chat_messages/${groupId}/${clientMsgId}`);
    await set(msgRef, messagePayload);
    void trackFirebaseBytes('rtdb', estimatePayloadBytes(messagePayload));

    if (chatType === 'group' || chatType === 'admin_group') {
      await update(ref(realtimeDb, `chat_groups/${groupId}`), {
        last_message: previewText,
        last_message_at: now,
      });
    } else {
      await update(ref(realtimeDb, `personal_contacts/${messagePayload.sender_id}/${groupId}`), {
        last_message: previewText,
        last_message_at: now,
      });
      if (peerUid) {
        const peerRef = ref(realtimeDb, `personal_contacts/${peerUid}/${groupId}`);
        const peerSnap = await get(peerRef);
        const currentUnread = peerSnap.exists()
          ? Number((peerSnap.val() as PersonalContact).unread_count || 0)
          : 0;
        await update(peerRef, {
          last_message: previewText,
          last_message_at: now,
          unread_count: currentUnread + 1,
        });
      }
    }

    const committed: ChatMessage = { id: clientMsgId, ...messagePayload };
    await offlineDb.saveChatMessage(committed);
    return committed;
  },
};
