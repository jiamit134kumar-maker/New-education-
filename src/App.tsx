import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import type {
  ChatListItem,
  DownloadedNoteRecord,
  LiveBanner,
  NotePayload,
  PromoBanner,
  SecurityConfig,
  StudentProfile,
  StudentTab,
  SubjectItem,
  TestFeedCardItem,
  TestQuestionItem,
  TestScoreEntry,
} from './types';
import { dataService, type AuthUserBasic } from './lib/dataService';
import { firebaseAuth } from './lib/firebase';
import { IS_DEMO_MODE } from './config';
import {
  DEMO_LIVE_BANNER,
  DEMO_SECURITY_CONFIG,
  getTodayDateStr,
  makeAvatarSvg,
} from './lib/demoData';
import { offlineDb } from './lib/offlineDb';
import { instantCache } from './lib/instantCache';
import { loadPublicRuntimeRouting } from './lib/firebaseManager';
import { setActiveCloudinaryConfig } from './lib/cloudinary';
import { scheduleSilentDailyGarbageCollector } from './lib/garbageCollector';
import { testPlayService } from './lib/testPlayService';
import { cancelAllTeacherSpeech, initVoiceEngine } from './lib/voiceNarrator';
import { mirrorWebSettingsLocal, normalizeSubjectVoiceMap } from './lib/subjectVoices';
import { sweepStaleTempPrewarmCache } from './lib/notePrewarmCache';
import {
  initLeaderboardBadgesSubscription,
  refreshLeaderboardBadgesNow,
} from './lib/leaderboardBadges';
import { isRunningStandalone, syncDynamicManifest } from './lib/pwaManager';
import {
  dismissStandaloneNotifOptIn,
  requestNotificationPermissionOnce,
  shouldShowStandaloneNotifOptIn,
  showStudentStatusBarNotification,
} from './lib/pwaNotifications';
import { getTodayIST, isSubjectActiveTodayIST } from './lib/demoData';
import { flushChatOutbox, syncOutboxAuthMeta } from './lib/offlineOutbox';
import { NetworkStatusBar } from './components/NetworkStatusBar';
import { PwaInstallBanner } from './components/PwaInstallBanner';
import { AuthGateModal } from './components/AuthGateModal';
import { AccountStatusScreen } from './components/AccountStatusScreen';
import { DesktopSidebar, MobileBottomNav } from './components/StudentNav';
import { HomePage } from './pages/student/HomePage';
import { Loader2 } from 'lucide-react';

// Lazy-loaded heavy routes/views for 2x faster mobile startup (cached automatically by sw.js)
const AdminPanel = lazy(() =>
  import('./pages/admin/AdminPanel').then((m) => ({ default: m.AdminPanel }))
);
const SubjectDetailPage = lazy(() =>
  import('./pages/student/SubjectDetailPage').then((m) => ({ default: m.SubjectDetailPage }))
);
const NotesPreviewPage = lazy(() =>
  import('./pages/student/NotesPreviewPage').then((m) => ({ default: m.NotesPreviewPage }))
);
const ChatListPage = lazy(() =>
  import('./pages/student/ChatListPage').then((m) => ({ default: m.ChatListPage }))
);
const ChatRoomPage = lazy(() =>
  import('./pages/student/ChatRoomPage').then((m) => ({ default: m.ChatRoomPage }))
);
const ProfilePage = lazy(() =>
  import('./pages/student/ProfilePage').then((m) => ({ default: m.ProfilePage }))
);
const HistoryPage = lazy(() =>
  import('./pages/student/HistoryPage').then((m) => ({ default: m.HistoryPage }))
);
const HistoryViewerPage = lazy(() =>
  import('./pages/student/HistoryViewerPage').then((m) => ({ default: m.HistoryViewerPage }))
);
const TestFeedPage = lazy(() =>
  import('./pages/student/TestFeedPage').then((m) => ({ default: m.TestFeedPage }))
);
const TestPlayPage = lazy(() =>
  import('./pages/student/TestPlayPage').then((m) => ({ default: m.TestPlayPage }))
);
const TestScorePage = lazy(() =>
  import('./pages/student/TestScorePage').then((m) => ({ default: m.TestScorePage }))
);
const TestReviewPage = lazy(() =>
  import('./pages/student/TestReviewPage').then((m) => ({ default: m.TestReviewPage }))
);
const ProfileSetupPage = lazy(() =>
  import('./pages/student/ProfileSetupPage').then((m) => ({ default: m.ProfileSetupPage }))
);
const StudentApiSetupPage = lazy(() =>
  import('./pages/student/StudentApiSetupPage').then((m) => ({
    default: m.StudentApiSetupPage,
  }))
);
const StudentSettingPage = lazy(() =>
  import('./pages/student/StudentSettingPage').then((m) => ({ default: m.StudentSettingPage }))
);

type ActiveTestFlow =
  | { mode: 'loading'; testId: string }
  | { mode: 'error'; testId: string; message: string }
  | { mode: 'play'; testId: string; card: TestFeedCardItem; questions: TestQuestionItem[] }
  | { mode: 'score'; testId: string; card: TestFeedCardItem | null; scores: TestScoreEntry[] | null }
  | {
      mode: 'review';
      testId: string;
      testName: string;
      card: TestFeedCardItem | null;
      scores: TestScoreEntry[] | null;
    };

function formatStudentClassLabel(classId: string): string {
  const m = classId.match(/class[_\s-]*(\d+)/i);
  if (m) return `Class ${m[1]}`;
  return classId.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function isAdminPath(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.location.pathname === '/admin' ||
    window.location.pathname.startsWith('/admin/')
  );
}

export default function App() {
  const [isAdminRoute, setIsAdminRoute] = useState<boolean>(isAdminPath);

  // Instant 0ms synchronous hydration from localStorage boot snapshot
  const [banner, setBanner] = useState<LiveBanner>(
    () => instantCache.getLiveBanner() || DEMO_LIVE_BANNER
  );
  const [promoBanners, setPromoBanners] = useState<PromoBanner[]>(() =>
    instantCache.getPromoBanners()
  );
  const [securityConfig, setSecurityConfig] = useState<SecurityConfig>(
    () => instantCache.getSecurityConfig() || DEMO_SECURITY_CONFIG
  );

  // Auth & Student state (0ms instant logged-in restore)
  const [student, setStudent] = useState<StudentProfile | null>(() =>
    instantCache.getStudentProfile()
  );
  const [pendingSetupUser, setPendingSetupUser] = useState<AuthUserBasic | null>(null);
  const [blockedAccount, setBlockedAccount] = useState<{
    mode: 'frozen' | 'exited';
    profile: StudentProfile;
  } | null>(null);

  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authLoading, setAuthLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Student Navigation State
  const [activeTab, setActiveTab] = useState<StudentTab>('home');
  const [subjects, setSubjects] = useState<SubjectItem[]>(() => {
    const cachedStu = instantCache.getStudentProfile();
    return instantCache.getClassSubjects(cachedStu?.class_id || 'class_10');
  });
  const [loadingSubjects, setLoadingSubjects] = useState<boolean>(() => {
    const cachedStu = instantCache.getStudentProfile();
    return instantCache.getClassSubjects(cachedStu?.class_id || 'class_10').length === 0;
  });

  // Subject Detail (Page 3) & Notes Preview (Page 4)
  const [selectedSubject, setSelectedSubject] = useState<SubjectItem | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>(getTodayDateStr);
  const [previewNote, setPreviewNote] = useState<{
    note: NotePayload;
    date: string;
  } | null>(null);

  // Chat State (Pages 5 & 6)
  const [chats, setChats] = useState<ChatListItem[]>(() => {
    const cachedStu = instantCache.getStudentProfile();
    return cachedStu ? instantCache.getChatList(cachedStu.uid) : [];
  });
  const [loadingChats, setLoadingChats] = useState(false);
  const [mobileActiveChat, setMobileActiveChat] = useState<ChatListItem | null>(null);
  const [desktopActiveChatId, setDesktopActiveChatId] = useState<string | null>(null);

  // History Viewer State (Offline IndexedDB)
  const [selectedHistoryNote, setSelectedHistoryNote] =
    useState<DownloadedNoteRecord | null>(null);
  const [historyReloadTrigger, setHistoryReloadTrigger] = useState(0);

  // Test Feed Phase B Interactive Flow (Play -> Score -> All Question Review)
  const [activeTestFlow, setActiveTestFlow] = useState<ActiveTestFlow | null>(null);
  const [testFeedReloadTrigger, setTestFeedReloadTrigger] = useState(0);

  // Student Setting & API Setup Pages (Bottom Nav HIDDEN)
  const [studentSettingsScreen, setStudentSettingsScreen] = useState<{
    view: 'setting' | 'api_setup';
    notice?: string;
  } | null>(null);

  // Subtle 1-time notification opt-in bar inside an already-installed standalone Student PWA
  const [showNotifOptIn, setShowNotifOptIn] = useState<boolean>(
    () => !isAdminPath() && isRunningStandalone() && shouldShowStandaloneNotifOptIn()
  );

  // Dynamic Student Manifest Sync (updates "{site_name} App" + HD Canvas PNG icons whenever site_name or route changes)
  useEffect(() => {
    if (isAdminRoute) return;
    void syncDynamicManifest(banner.site_name, 'student');
  }, [isAdminRoute, banner.site_name]);

  // Deep-Link Routing from Service Worker Notification Click (`/?tab=chat`, `/?tab=home`, `/?tab=test`)
  useEffect(() => {
    if (isAdminRoute || typeof window === 'undefined') return;

    const applyDeepLinkTab = (rawTab: string | null) => {
      if (!rawTab) return;
      const normalized = rawTab.toLowerCase();
      const target: StudentTab | null =
        normalized === 'chat'
          ? 'chat'
          : normalized === 'test' || normalized === 'test_feed'
            ? 'test_feed'
            : normalized === 'home'
              ? 'home'
              : normalized === 'profile'
                ? 'profile'
                : normalized === 'history'
                  ? 'history'
                  : null;
      if (!target) return;
      setSelectedSubject(null);
      setPreviewNote(null);
      setMobileActiveChat(null);
      setSelectedHistoryNote(null);
      setActiveTestFlow(null);
      setStudentSettingsScreen(null);
      setActiveTab(target);
    };

    const params = new URLSearchParams(window.location.search);
    const initialTab = params.get('tab');
    if (initialTab) {
      applyDeepLinkTab(initialTab);
      try {
        window.history.replaceState(window.history.state, '', window.location.pathname);
      } catch {
        // ignore
      }
    }

    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; tab?: string } | null;
      if (data?.type === 'NAVIGATE_TAB' && typeof data.tab === 'string') {
        applyDeepLinkTab(data.tab);
      }
    };

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', onSwMessage);
    }
    return () => {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', onSwMessage);
      }
    };
  }, [isAdminRoute]);

  // Sync route on browser back/forward + boot offline voice engine, outbox sync & temp prewarm orphan sweep
  useEffect(() => {
    initVoiceEngine();
    void sweepStaleTempPrewarmCache();
    void syncOutboxAuthMeta();
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      void flushChatOutbox();
    }
    const onPop = () => {
      cancelAllTeacherSpeech();
      setIsAdminRoute(isAdminPath());
    };
    window.addEventListener('popstate', onPop);
    scheduleSilentDailyGarbageCollector();
    const unsubLeaderboardBadges = initLeaderboardBadgesSubscription();
    return () => {
      window.removeEventListener('popstate', onPop);
      unsubLeaderboardBadges();
    };
  }, []);

  // Initial load: cached banner + live Firebase Auth session + security config
  useEffect(() => {
    if (isAdminRoute) return;

    let active = true;

    const bootstrap = async () => {
      const [cachedBanner, cachedPromos] = await Promise.all([
        offlineDb.getCachedBanner(),
        offlineDb.getCachedPromoBanners(),
      ]);
      if (!active) return;
      if (cachedBanner) {
        setBanner(cachedBanner);
        instantCache.setLiveBanner(cachedBanner);
      }
      if (cachedPromos) {
        setPromoBanners(cachedPromos);
        instantCache.setPromoBanners(cachedPromos);
      }

      if (IS_DEMO_MODE) {
        const cachedProfile = await offlineDb.getCachedProfile();
        if (active && cachedProfile) {
          const statusRes = await dataService.checkStudentStatus({
            uid: cachedProfile.uid,
            email: cachedProfile.email,
            displayName: cachedProfile.full_name,
            photoURL: cachedProfile.avatar_url,
          });
          if (!active) return;
          if (statusRes.state === 'active') {
            setStudent(statusRes.profile);
            instantCache.setStudentProfile(statusRes.profile);
          } else if (statusRes.state === 'frozen' || statusRes.state === 'exited') {
            instantCache.clearStudentSession();
            setStudent(null);
            setBlockedAccount({ mode: statusRes.state, profile: statusRes.profile });
          }
        }
      }

      // Skip live remote fetches when strictly offline (instantCache + IndexedDB already rendered!)
      if (!navigator.onLine) return;

      const [liveBanner, livePromos, secCfg, publicRouting] = await Promise.all([
        dataService.getLiveBanner(),
        dataService.getPromoBanners(),
        dataService.getSecurityConfig(),
        loadPublicRuntimeRouting(),
      ]);
      if (publicRouting.active_cloudinary_cloudName && publicRouting.active_cloudinary_preset) {
        setActiveCloudinaryConfig(
          publicRouting.active_cloudinary_cloudName,
          publicRouting.active_cloudinary_preset
        );
      }
      if (!active) return;
      const mergedBanner: LiveBanner = secCfg.site_name
        ? { ...liveBanner, site_name: secCfg.site_name }
        : liveBanner;
      setBanner(mergedBanner);
      setPromoBanners(livePromos);
      setSecurityConfig(secCfg);
      instantCache.setLiveBanner(mergedBanner);
      instantCache.setPromoBanners(livePromos);
      instantCache.setSecurityConfig(secCfg);
      mirrorWebSettingsLocal({
        site_name: secCfg.site_name,
        subject_voices: normalizeSubjectVoiceMap(secCfg.subject_voices),
      });
    };

    void bootstrap();

    if (!IS_DEMO_MODE && firebaseAuth) {
      const unsubAuth = onAuthStateChanged(firebaseAuth, (fbUser) => {
        if (!active) return;
        if (!fbUser) {
          // Never log out an offline student just because Firebase Auth cannot reach network
          if (!navigator.onLine && instantCache.getStudentProfile()) {
            return;
          }
          instantCache.clearStudentSession();
          setStudent(null);
          return;
        }
        const basic: AuthUserBasic = {
          uid: fbUser.uid,
          email: fbUser.email || '',
          displayName: fbUser.displayName || '',
          photoURL:
            fbUser.photoURL || makeAvatarSvg(fbUser.displayName || 'ST', '#2563EB'),
        };
        void syncOutboxAuthMeta();
        if (!navigator.onLine) {
          // Offline with active cached Firebase Auth user -> keep instant cached profile
          void offlineDb.getCachedProfile(fbUser.uid).then((localProf) => {
            if (active && localProf) {
              setStudent(localProf);
              instantCache.setStudentProfile(localProf);
            }
          });
          return;
        }
        void Promise.all([
          dataService.checkStudentStatus(basic),
          dataService.getSecurityConfig(),
        ])
          .then(([statusRes, secCfg]) => {
            if (!active) return;
            instantCache.setSecurityConfig(secCfg);
            if (statusRes.state === 'new') {
              if (secCfg.open_admission === false) {
                void dataService.signOutStudent(basic.uid);
                setPendingSetupUser(null);
                setAuthError('Admissions are currently closed. Please contact Coaching Admin.');
                return;
              }
              setPendingSetupUser(statusRes.authUser);
            } else if (statusRes.state === 'active') {
              setPendingSetupUser(null);
              setStudent(statusRes.profile);
              instantCache.setStudentProfile(statusRes.profile);
            } else if (statusRes.state === 'frozen' || statusRes.state === 'exited') {
              instantCache.clearStudentSession();
              setStudent(null);
              setBlockedAccount({ mode: statusRes.state, profile: statusRes.profile });
            }
          })
          .catch(() => {
            // Handled via structured Firestore error handler
          });
      });

      return () => {
        active = false;
        unsubAuth();
      };
    }

    return () => {
      active = false;
    };
  }, [isAdminRoute]);

  // Load subjects (0ms Instant Cache + IndexedDB + Background RTDB version sync)
  useEffect(() => {
    if (isAdminRoute) return;

    let active = true;
    const targetClassId = student?.class_id || 'class_10';
    const instantSubs = instantCache.getClassSubjects(targetClassId);
    if (instantSubs.length > 0) {
      setSubjects(instantSubs);
      setLoadingSubjects(false);
    } else {
      setLoadingSubjects(true);
    }

    void dataService
      .getClassSubjectsCacheFirst(targetClassId, (freshClass) => {
        if (active) {
          // Level-1 Zero-Read Notification: detect newly uploaded Today's IST Notes/Homework
          const todayIst = getTodayIST();
          const prevMap = new Map(instantCache.getClassSubjects(targetClassId).map((s) => [s.id, s]));
          const newlyUpdatedSub = freshClass.subjects.find((sub) => {
            if (!isSubjectActiveTodayIST(sub)) return false;
            const prev = prevMap.get(sub.id);
            if (!prev) return false;
            return !isSubjectActiveTodayIST(prev);
          });
          if (newlyUpdatedSub && student) {
            const label = newlyUpdatedSub.today_topic?.trim()
              ? `${newlyUpdatedSub.today_topic.trim()} — Today's class is live`
              : "Today's Notes & Homework are live";
            void showStudentStatusBarNotification({
              kind: 'class_note',
              title: `${newlyUpdatedSub.name} — New Class`,
              body: label,
              tag: `class_${targetClassId}_${newlyUpdatedSub.id}_${todayIst}`,
              route: '/?tab=home',
            });
          }

          setSubjects(freshClass.subjects);
          instantCache.setClassSubjects(targetClassId, freshClass.subjects);
        }
      })
      .then((cls) => {
        if (!active) return;
        const list = cls?.subjects || [];
        if (list.length > 0 || instantSubs.length === 0) {
          setSubjects(list);
          if (list.length > 0) {
            instantCache.setClassSubjects(targetClassId, list);
          }
        }
        setLoadingSubjects(false);
      });

    return () => {
      active = false;
    };
  }, [student?.class_id, isAdminRoute]);

  // Quiet background auto pre-cache of Today's Notes & Homework for 100% offline reading
  useEffect(() => {
    if (isAdminRoute || !student || activeTab !== 'home' || subjects.length === 0) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    let cancelled = false;
    const runPrecache = () => {
      if (cancelled || !navigator.onLine) return;
      void dataService.precacheTodayClassContent(student.class_id, subjects);
    };

    const timer = window.setTimeout(() => {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (typeof win.requestIdleCallback === 'function') {
        win.requestIdleCallback(runPrecache, { timeout: 3000 });
      } else {
        runPrecache();
      }
    }, 1500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isAdminRoute, student, activeTab, subjects]);

  const handleRefreshHome = useCallback(async () => {
    const targetClassId = student?.class_id || 'class_10';
    const [liveBanner, livePromos, secCfg, freshClass] = await Promise.all([
      dataService.getLiveBanner(),
      dataService.getPromoBanners(),
      dataService.getSecurityConfig(),
      dataService.forceRefreshClassSubjects(targetClassId),
    ]);

    const mergedBanner: LiveBanner = {
      ...liveBanner,
      site_name: secCfg.site_name || liveBanner.site_name,
    };
    setBanner(mergedBanner);
    setPromoBanners(livePromos);
    setSecurityConfig(secCfg);
    instantCache.setLiveBanner(mergedBanner);
    instantCache.setPromoBanners(livePromos);
    instantCache.setSecurityConfig(secCfg);
    mirrorWebSettingsLocal({
      site_name: secCfg.site_name,
      subject_voices: normalizeSubjectVoiceMap(secCfg.subject_voices),
    });
    if (freshClass) {
      setSubjects(freshClass.subjects);
      instantCache.setClassSubjects(targetClassId, freshClass.subjects);
    }
  }, [student?.class_id]);

  // Refresh chat list when logged in (0ms instant snapshot + silent background update)
  const notifyNewUnreadChatIfNeeded = useCallback(
    (prevList: ChatListItem[], nextList: ChatListItem[]) => {
      const prevById = new Map(prevList.map((c) => [c.chat_id, c]));
      const activeChatId = mobileActiveChat?.chat_id || desktopActiveChatId || null;
      const recentThreshold = Date.now() - 15 * 60 * 1000;

      for (const next of nextList) {
        if ((next.unread_count || 0) <= 0) continue;
        const prev = prevById.get(next.chat_id);
        const unreadIncreased = (next.unread_count || 0) > (prev?.unread_count || 0);
        const newerTimestamp = (next.last_message_at || 0) > (prev?.last_message_at || 0);
        const freshOnFirstBoot =
          prevList.length === 0 && (next.last_message_at || 0) >= recentThreshold;
        const isCurrentlyViewing =
          activeTab === 'chat' &&
          activeChatId === next.chat_id &&
          typeof document !== 'undefined' &&
          !document.hidden;

        if ((unreadIncreased || newerTimestamp || freshOnFirstBoot) && !isCurrentlyViewing) {
          void showStudentStatusBarNotification({
            kind: 'chat',
            title: next.name,
            body: next.last_message || 'New message received',
            tag: `chat_list_${next.chat_id}_${next.last_message_at || next.unread_count}`,
            route: '/?tab=chat',
          });
          break;
        }
      }
    },
    [activeTab, desktopActiveChatId, mobileActiveChat?.chat_id]
  );

  const refreshChats = useCallback(async () => {
    if (!student) return;
    const prevList = instantCache.getChatList(student.uid);
    const list = await dataService.getChatList(student);
    notifyNewUnreadChatIfNeeded(prevList, list);
    setChats(list);
    instantCache.setChatList(student.uid, list);
  }, [notifyNewUnreadChatIfNeeded, student]);

  useEffect(() => {
    if (!student || isAdminRoute) return;

    // Force-refresh Top-7 & Weekly Top-3 avatar badges once Firebase Auth is ready
    void refreshLeaderboardBadgesNow(true);

    const cachedList = instantCache.getChatList(student.uid);
    if (cachedList.length > 0) {
      setChats(cachedList);
      setLoadingChats(false);
    } else {
      setLoadingChats(true);
    }
    void dataService.getChatList(student).then((list) => {
      notifyNewUnreadChatIfNeeded(cachedList, list);
      if (list.length > 0 || cachedList.length === 0) {
        setChats(list);
        instantCache.setChatList(student.uid, list);
      }
      setLoadingChats(false);
    });

    // Lightweight visibility-aware unread & notification sync (one-shot RTDB get(), 0 persistent sockets, 0 Firestore reads!)
    const syncChatsQuietly = () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      void refreshChats();
    };

    const intervalId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      syncChatsQuietly();
    }, 25_000);

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncChatsQuietly();
      }
    };

    window.addEventListener('focus', syncChatsQuietly);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener('focus', syncChatsQuietly);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [student, isAdminRoute, notifyNewUnreadChatIfNeeded, refreshChats]);

  const handleContinueWithGoogle = async () => {
    if (authLoading) return;
    setAuthError(null);
    setAuthLoading(true);
    try {
      const authUser = await dataService.signInWithGoogleStudent();
      const [status, latestSec] = await Promise.all([
        dataService.checkStudentStatus(authUser),
        dataService.getSecurityConfig(),
      ]);
      setSecurityConfig(latestSec);

      if (status.state === 'new') {
        if (latestSec.open_admission === false) {
          await dataService.signOutStudent(authUser.uid);
          setAuthError('Admissions are currently closed. Please contact Coaching Admin.');
          return;
        }
        setAuthModalOpen(false);
        setPendingSetupUser(status.authUser);
      } else if (status.state === 'active') {
        setAuthModalOpen(false);
        setStudent(status.profile);
        instantCache.setStudentProfile(status.profile);
      } else if (status.state === 'frozen' || status.state === 'exited') {
        setAuthModalOpen(false);
        instantCache.clearStudentSession();
        setBlockedAccount({ mode: status.state, profile: status.profile });
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setAuthLoading(false);
    }
  };

  const handleSelectTab = (tab: StudentTab) => {
    if (!student) {
      setAuthModalOpen(true);
      return;
    }
    setSelectedSubject(null);
    setPreviewNote(null);
    setMobileActiveChat(null);
    setSelectedHistoryNote(null);
    setActiveTestFlow(null);
    setStudentSettingsScreen(null);
    setActiveTab(tab);
    if (tab === 'chat') {
      void refreshChats();
    }
    if (tab === 'history') {
      setHistoryReloadTrigger((n) => n + 1);
    }
  };

  // Already-Played Entry Router for Test Feed Phase B (0 Firestore reads)
  const handleOpenTest = useCallback(
    async (testId: string) => {
      if (!student) {
        setAuthModalOpen(true);
        return;
      }

      // Instant 0ms fast-path if already known played locally
      const instantPlayed = instantCache.getPlayedTestIds();
      if (instantPlayed.includes(testId)) {
        const cachedCard =
          instantCache.getTestFeedCards().find((c) => c.id === testId) || null;
        setActiveTestFlow({ mode: 'score', testId, card: cachedCard, scores: null });
        return;
      }

      setActiveTestFlow({ mode: 'loading', testId });
      try {
        const entry = await testPlayService.resolveTestEntry(testId, student);
        if (entry.mode === 'score') {
          setActiveTestFlow({ mode: 'score', testId, card: entry.card, scores: null });
          return;
        }
        if (!entry.card || entry.questions.length === 0) {
          setActiveTestFlow({
            mode: 'error',
            testId,
            message: 'Questions for this test are not available offline right now.',
          });
          return;
        }
        setActiveTestFlow({
          mode: 'play',
          testId,
          card: entry.card,
          questions: entry.questions,
        });
      } catch {
        setActiveTestFlow({
          mode: 'error',
          testId,
          message: 'Could not open this test. Please check your connection and try again.',
        });
      }
    },
    [student]
  );

  const handleSelectSubject = (subject: SubjectItem) => {
    if (!student) {
      setAuthModalOpen(true);
      return;
    }
    setSelectedDate(getTodayDateStr());
    setSelectedSubject(subject);
  };

  // =========================================================================
  // ADMIN PANEL ROUTE (/admin)
  // =========================================================================
  if (isAdminRoute) {
    return (
      <>
        <Suspense fallback={<div className="min-h-screen bg-[#0B0F17]" />}>
          <AdminPanel />
        </Suspense>
        <NetworkStatusBar />
      </>
    );
  }

  // =========================================================================
  // STUDENT APP SCREENS (PwaInstallBanner mounted stably at root, excluded from /admin)
  // =========================================================================
  const renderStudentScreen = () => {
  // =========================================================================
  // ACCOUNT FROZEN / DELETED GATE
  // =========================================================================
  if (blockedAccount) {
    return (
      <AccountStatusScreen
        mode={blockedAccount.mode}
        profile={blockedAccount.profile}
        onBack={() => {
          void dataService.signOutStudent(blockedAccount.profile.uid);
          setBlockedAccount(null);
          setStudent(null);
        }}
      />
    );
  }

  // =========================================================================
  // PAGE 1 — FIRST-TIME PROFILE SETUP
  // =========================================================================
  if (pendingSetupUser) {
    return (
      <ProfileSetupPage
        siteName={banner.site_name}
        authUser={pendingSetupUser}
        onComplete={(profile) => {
          setPendingSetupUser(null);
          setStudent(profile);
          instantCache.setStudentProfile(profile);
          setActiveTab('home');
        }}
      />
    );
  }

  // =========================================================================
  // PAGE 4 — NOTES PREVIEW (Bottom Nav HIDDEN)
  // =========================================================================
  if (student && selectedSubject && previewNote) {
    return (
      <NotesPreviewPage
        siteName={banner.site_name}
        classId={student.class_id}
        subjectId={selectedSubject.id}
        subjectName={selectedSubject.name}
        date={previewNote.date}
        note={previewNote.note}
        onBack={() => setPreviewNote(null)}
      />
    );
  }

  // =========================================================================
  // PAGE 3 — SUBJECT DETAIL (Bottom Nav HIDDEN)
  // =========================================================================
  if (student && selectedSubject) {
    return (
      <SubjectDetailPage
        siteName={banner.site_name}
        student={student}
        subject={selectedSubject}
        selectedDate={selectedDate}
        onChangeDate={setSelectedDate}
        onBack={() => setSelectedSubject(null)}
        onPreviewNote={(note, date) => setPreviewNote({ note, date })}
        onStudentUpdated={(updated) => {
          setStudent(updated);
          instantCache.setStudentProfile(updated);
        }}
      />
    );
  }

  // =========================================================================
  // PAGE 6 — MOBILE FULL-SCREEN CHAT ROOM (Bottom Nav HIDDEN)
  // =========================================================================
  if (student && activeTab === 'chat' && mobileActiveChat) {
    return (
      <ChatRoomPage
        key={mobileActiveChat.chat_id}
        student={student}
        chat={mobileActiveChat}
        onBack={() => {
          setMobileActiveChat(null);
          void refreshChats();
        }}
        onChatListChanged={() => void refreshChats()}
        onChatRemoved={() => {
          setMobileActiveChat(null);
          void refreshChats();
        }}
      />
    );
  }

  // =========================================================================
  // HISTORY NOTEBOOK VIEWER (Bottom Nav HIDDEN, 100% Offline)
  // =========================================================================
  if (student && activeTab === 'history' && selectedHistoryNote) {
    return (
      <HistoryViewerPage
        siteName={banner.site_name}
        record={selectedHistoryNote}
        onBack={() => setSelectedHistoryNote(null)}
        onDeleted={() => {
          setSelectedHistoryNote(null);
          setHistoryReloadTrigger((n) => n + 1);
        }}
      />
    );
  }

  // =========================================================================
  // TEST FEED PHASE B — PLAY, SCORE & ALL QUESTION REVIEW (Bottom Nav HIDDEN)
  // =========================================================================
  if (student && activeTestFlow) {
    const studentClassLabel = formatStudentClassLabel(student.class_id);

    if (activeTestFlow.mode === 'loading') {
      return (
        <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col items-center justify-center px-6 text-center">
          <Loader2
            className="w-7 h-7 text-[#2563EB] dark:text-[#3B82F6] animate-spin"
            strokeWidth={2}
          />
          <p className="mt-3 text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
            Opening test...
          </p>
        </div>
      );
    }

    if (activeTestFlow.mode === 'error') {
      return (
        <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col items-center justify-center px-6 text-center">
          <p className="text-sm font-bold text-[#0F172A] dark:text-[#F1F1F1]">
            {activeTestFlow.message}
          </p>
          <button
            type="button"
            onClick={() => setActiveTestFlow(null)}
            className="mt-5 h-10 px-5 rounded-xl bg-[#2563EB] text-white text-xs font-semibold active:scale-[0.97] transition-all"
          >
            Back to Test Feed
          </button>
        </div>
      );
    }

    if (activeTestFlow.mode === 'play') {
      return (
        <TestPlayPage
          key={activeTestFlow.testId}
          student={student}
          classNameLabel={studentClassLabel}
          test={activeTestFlow.card}
          initialQuestions={activeTestFlow.questions}
          onExit={() => setActiveTestFlow(null)}
          onCompleted={(result) => {
            setStudent(result.updatedStudent);
            instantCache.setStudentProfile(result.updatedStudent);
            setTestFeedReloadTrigger((n) => n + 1);
            setActiveTestFlow({
              mode: 'score',
              testId: result.testId,
              card: result.updatedCard,
              scores: result.scores,
            });
          }}
        />
      );
    }

    if (activeTestFlow.mode === 'score') {
      return (
        <TestScorePage
          key={activeTestFlow.testId}
          testId={activeTestFlow.testId}
          student={student}
          initialCard={activeTestFlow.card}
          initialScores={activeTestFlow.scores}
          onClose={() => {
            setActiveTestFlow(null);
            setTestFeedReloadTrigger((n) => n + 1);
          }}
          onOpenReview={(testName) =>
            setActiveTestFlow({
              mode: 'review',
              testId: activeTestFlow.testId,
              testName,
              card: activeTestFlow.card,
              scores: activeTestFlow.scores,
            })
          }
        />
      );
    }

    return (
      <TestReviewPage
        key={activeTestFlow.testId}
        testId={activeTestFlow.testId}
        fallbackTestName={activeTestFlow.testName}
        student={student}
        classNameLabel={studentClassLabel}
        onBack={() =>
          setActiveTestFlow({
            mode: 'score',
            testId: activeTestFlow.testId,
            card: activeTestFlow.card,
            scores: activeTestFlow.scores,
          })
        }
      />
    );
  }

  // =========================================================================
  // STUDENT SETTING & API SETUP PAGES (Bottom Nav HIDDEN)
  // =========================================================================
  if (student && studentSettingsScreen) {
    if (studentSettingsScreen.view === 'api_setup') {
      return (
        <StudentApiSetupPage
          redirectNotice={studentSettingsScreen.notice}
          onBack={() => setStudentSettingsScreen({ view: 'setting' })}
        />
      );
    }

    return (
      <StudentSettingPage
        student={student}
        siteName={banner.site_name}
        onBack={() => setStudentSettingsScreen(null)}
        onOpenApiSetup={() => setStudentSettingsScreen({ view: 'api_setup' })}
        onProfileUpdated={(updatedProfile) => {
          setStudent(updatedProfile);
          instantCache.setStudentProfile(updatedProfile);
        }}
      />
    );
  }

  // =========================================================================
  // MAIN STUDENT SHELL (Pages 2, 5, Test Feed, Profile, History)
  // =========================================================================
  const totalUnreadChat = chats.reduce((sum, c) => sum + (c.unread_count || 0), 0);

  return (
    <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F]">
      <DesktopSidebar
        siteName={banner.site_name}
        activeTab={activeTab}
        totalUnreadChat={totalUnreadChat}
        onSelectTab={handleSelectTab}
      />

      <main className="md:pl-[220px]">
        {activeTab === 'home' && (
          <HomePage
            banner={banner}
            promoBanners={promoBanners}
            student={student}
            subjects={subjects}
            loadingSubjects={loadingSubjects}
            onOpenAuthGate={() => {
              setAuthError(null);
              setAuthModalOpen(true);
            }}
            onSelectSubject={handleSelectSubject}
            onRefreshHome={handleRefreshHome}
          />
        )}

        {activeTab === 'chat' && student && (
          <ChatListPage
            siteName={banner.site_name}
            student={student}
            chats={chats}
            loading={loadingChats}
            activeDesktopChatId={desktopActiveChatId}
            onSelectChatMobile={(chat) => setMobileActiveChat(chat)}
            onSelectChatDesktop={(chat) =>
              setDesktopActiveChatId(chat ? chat.chat_id : null)
            }
            onRefreshChats={() => void refreshChats()}
          />
        )}

        {activeTab === 'test_feed' && student && (
          <TestFeedPage
            student={student}
            subjects={subjects}
            reloadTrigger={testFeedReloadTrigger}
            onStartTest={(testId) => void handleOpenTest(testId)}
            onRedirectToApiSetup={(notice) => {
              setActiveTab('profile');
              setStudentSettingsScreen({ view: 'api_setup', notice });
            }}
          />
        )}

        {activeTab === 'profile' && student && (
          <ProfilePage
            siteName={banner.site_name}
            student={student}
            onProfileUpdated={(updatedProfile) => {
              setStudent(updatedProfile);
              instantCache.setStudentProfile(updatedProfile);
            }}
            onOpenSettings={() => setStudentSettingsScreen({ view: 'setting' })}
            onLogout={() => {
              void dataService.signOutStudent(student.uid);
              instantCache.clearStudentSession();
              setStudent(null);
              setActiveTab('home');
              setChats([]);
              setDesktopActiveChatId(null);
              setMobileActiveChat(null);
              setSelectedSubject(null);
              setPreviewNote(null);
              setSelectedHistoryNote(null);
              setActiveTestFlow(null);
              setStudentSettingsScreen(null);
            }}
          />
        )}

        {activeTab === 'history' && student && (
          <HistoryPage
            siteName={banner.site_name}
            reloadTrigger={historyReloadTrigger}
            onOpenNote={(rec) => setSelectedHistoryNote(rec)}
          />
        )}
      </main>

      <MobileBottomNav
        activeTab={activeTab}
        totalUnreadChat={totalUnreadChat}
        onSelectTab={handleSelectTab}
      />

      <AuthGateModal
        isOpen={authModalOpen}
        siteName={banner.site_name}
        securityConfig={securityConfig}
        loading={authLoading}
        error={authError}
        onClose={() => setAuthModalOpen(false)}
        onContinueWithGoogle={() => void handleContinueWithGoogle()}
      />
    </div>
  );
  };

  return (
    <>
      <Suspense fallback={<div className="min-h-screen bg-[#0B0F17]" />}>
        {renderStudentScreen()}
      </Suspense>
      <NetworkStatusBar />
      <PwaInstallBanner siteName={banner.site_name} />
      {showNotifOptIn && student && (
        <div
          role="status"
          className="fixed bottom-[72px] md:bottom-4 left-3 right-3 md:left-auto md:right-4 z-[900] max-w-sm mx-auto md:mx-0 animate-fade-in"
        >
          <div className="bg-[#12151C]/95 backdrop-blur-xl border border-white/15 rounded-2xl px-3.5 py-2.5 shadow-xl flex items-center justify-between gap-2.5 text-white">
            <div className="min-w-0">
              <p className="text-xs font-bold truncate">Enable Class &amp; Chat Alerts</p>
              <p className="text-[11px] text-slate-300/85 truncate">
                Get status-bar alerts for new notes, tests &amp; chats
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => {
                  dismissStandaloneNotifOptIn();
                  setShowNotifOptIn(false);
                }}
                className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-slate-400 hover:text-white transition"
              >
                Later
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowNotifOptIn(false);
                  void requestNotificationPermissionOnce();
                }}
                className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-[11px] font-semibold text-white active:scale-95 transition"
              >
                Allow
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
