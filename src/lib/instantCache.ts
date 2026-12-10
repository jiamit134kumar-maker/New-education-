import type {
  AdminUploadEntry,
  AdminUserSession,
  ChatGroup,
  ChatListItem,
  ClassDoc,
  DashboardStats,
  LiveBanner,
  PromoBanner,
  SecurityConfig,
  StudentProfile,
  SubjectItem,
  TestFeedCardItem,
  TestLeaderboardEntry,
} from '../types';
import { getTodayIST, normalizeSubjectForTodayIST } from './demoData';

const KEYS = {
  // Student instant 0ms boot snapshots
  studentProfile: 'sankalp_ic_user_profile_v1',
  liveBanner: 'sankalp_ic_live_banner_v1',
  promoBanners: 'sankalp_ic_promo_banners_v1',
  securityConfig: 'sankalp_ic_security_config_v1',
  classSubjects: 'sankalp_ic_class_subjects_v1',
  chatList: 'sankalp_ic_chat_list_v1',

  // Admin instant 0ms boot snapshots
  adminSession: 'sankalp_ic_admin_session_v1',
  dashboardStats: 'sankalp_ic_dashboard_stats_v1',
  classesList: 'sankalp_ic_classes_list_v1',
  studentsList: 'sankalp_ic_students_list_v1',
  uploadList: 'sankalp_ic_upload_list_v1',
  groupsList: 'sankalp_ic_groups_list_v1',

  // Test Feed 0ms instant boot snapshots
  testLeaderboardTop7: 'sankalp_ic_test_top7_v1',
  testFeedCards: 'sankalp_ic_test_feed_v1',
  playedTestIds: 'sankalp_ic_played_tests_v1',
  totalStudentsCount: 'sankalp_ic_total_students_v1',
} as const;

function readJson<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return;
  try {
    const serialized = JSON.stringify(value);
    // Keep every boot snapshot strictly lightweight (< 450 KB)
    if (serialized.length > 450_000) return;
    window.localStorage.setItem(key, serialized);
  } catch {
    // Gracefully ignore storage quota / private mode errors
  }
}

function removeKey(key: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

export const instantCache = {
  // ---- Student Boot Snapshots ----
  getStudentProfile(): StudentProfile | null {
    return readJson<StudentProfile>(KEYS.studentProfile);
  },
  setStudentProfile(profile: StudentProfile | null): void {
    if (!profile) {
      removeKey(KEYS.studentProfile);
      return;
    }
    writeJson(KEYS.studentProfile, profile);
  },

  getLiveBanner(): LiveBanner | null {
    return readJson<LiveBanner>(KEYS.liveBanner);
  },
  setLiveBanner(banner: LiveBanner): void {
    writeJson(KEYS.liveBanner, banner);
  },

  getPromoBanners(): PromoBanner[] {
    return readJson<PromoBanner[]>(KEYS.promoBanners) || [];
  },
  setPromoBanners(banners: PromoBanner[]): void {
    writeJson(KEYS.promoBanners, banners.slice(0, 12));
  },

  getSecurityConfig(): SecurityConfig | null {
    return readJson<SecurityConfig>(KEYS.securityConfig);
  },
  setSecurityConfig(cfg: SecurityConfig): void {
    writeJson(KEYS.securityConfig, cfg);
  },

  getClassSubjects(classId: string): SubjectItem[] {
    const map = readJson<Record<string, SubjectItem[]>>(KEYS.classSubjects);
    if (!map || !Array.isArray(map[classId])) return [];
    const todayIST = getTodayIST();
    return map[classId].map((sub) => normalizeSubjectForTodayIST(sub, todayIST));
  },
  setClassSubjects(classId: string, subjects: SubjectItem[]): void {
    const map = readJson<Record<string, SubjectItem[]>>(KEYS.classSubjects) || {};
    map[classId] = subjects;
    writeJson(KEYS.classSubjects, map);
  },

  getChatList(uid: string): ChatListItem[] {
    const cached = readJson<{ uid: string; items: ChatListItem[] }>(KEYS.chatList);
    if (!cached || cached.uid !== uid || !Array.isArray(cached.items)) return [];
    return cached.items;
  },
  setChatList(uid: string, items: ChatListItem[]): void {
    writeJson(KEYS.chatList, { uid, items: items.slice(0, 50) });
  },

  clearStudentSession(): void {
    removeKey(KEYS.studentProfile);
    removeKey(KEYS.chatList);
  },

  // ---- Admin Boot Snapshots ----
  getAdminSession(): AdminUserSession | null {
    return readJson<AdminUserSession>(KEYS.adminSession);
  },
  setAdminSession(session: AdminUserSession | null): void {
    if (!session) {
      removeKey(KEYS.adminSession);
      return;
    }
    writeJson(KEYS.adminSession, session);
  },

  getDashboardStats(): DashboardStats | null {
    return readJson<DashboardStats>(KEYS.dashboardStats);
  },
  setDashboardStats(stats: DashboardStats): void {
    writeJson(KEYS.dashboardStats, stats);
  },

  getClassesList(): ClassDoc[] {
    return readJson<ClassDoc[]>(KEYS.classesList) || [];
  },
  setClassesList(classes: ClassDoc[]): void {
    writeJson(KEYS.classesList, classes);
  },

  getStudentsList(): StudentProfile[] {
    return readJson<StudentProfile[]>(KEYS.studentsList) || [];
  },
  setStudentsList(students: StudentProfile[]): void {
    writeJson(KEYS.studentsList, students.slice(0, 300));
  },

  getUploadList(): AdminUploadEntry[] {
    return readJson<AdminUploadEntry[]>(KEYS.uploadList) || [];
  },
  setUploadList(entries: AdminUploadEntry[]): void {
    // Store latest 40 recent upload entries compactly for instant 0ms Admin Upload Page boot
    writeJson(KEYS.uploadList, entries.slice(0, 40));
  },

  getGroupsList(): ChatGroup[] {
    return readJson<ChatGroup[]>(KEYS.groupsList) || [];
  },
  setGroupsList(groups: ChatGroup[]): void {
    writeJson(KEYS.groupsList, groups.slice(0, 80));
  },

  // ---- Test Feed 0ms Boot Snapshots ----
  getTestLeaderboardTop7(): TestLeaderboardEntry[] {
    return readJson<TestLeaderboardEntry[]>(KEYS.testLeaderboardTop7) || [];
  },
  setTestLeaderboardTop7(entries: TestLeaderboardEntry[]): void {
    writeJson(KEYS.testLeaderboardTop7, entries.slice(0, 7));
  },

  getTestFeedCards(): TestFeedCardItem[] {
    const now = Date.now();
    const list = readJson<TestFeedCardItem[]>(KEYS.testFeedCards) || [];
    return list.filter((c) => !c.expiresAt || c.expiresAt > now);
  },
  setTestFeedCards(cards: TestFeedCardItem[]): void {
    writeJson(KEYS.testFeedCards, cards.slice(0, 80));
  },

  getPlayedTestIds(): string[] {
    return readJson<string[]>(KEYS.playedTestIds) || [];
  },
  setPlayedTestIds(ids: string[]): void {
    writeJson(KEYS.playedTestIds, Array.from(new Set(ids)).slice(0, 400));
  },

  getTotalStudentsCount(): number | null {
    const val = readJson<number>(KEYS.totalStudentsCount);
    return typeof val === 'number' && val >= 0 ? val : null;
  },
  setTotalStudentsCount(count: number): void {
    if (Number.isFinite(count) && count >= 0) {
      writeJson(KEYS.totalStudentsCount, Math.round(count));
    }
  },
};
