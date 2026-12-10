import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, GraduationCap, Loader2 } from 'lucide-react';
import type { AdminPage, AdminUserSession } from '../../types';
import { AdminLoginPage } from './AdminLoginPage';
import { AdminDashboardPage } from './AdminDashboardPage';
import { StudentManagementPage } from './StudentManagementPage';
import { AdminUploadPage } from './AdminUploadPage';
import { AdminNotesAnalyzerPage } from './AdminNotesAnalyzerPage';
import { AdminHomeworkAnalyzerPage } from './AdminHomeworkAnalyzerPage';
import { AdminClassSubjectManagerPage } from './AdminClassSubjectManagerPage';
import { AdminGroupChatManagerPage } from './AdminGroupChatManagerPage';
import { AdminSettingPage } from './AdminSettingPage';
import { AdminDrawer } from './AdminDrawer';
import { AdminUploadQueueProvider, useAdminUploadQueue } from './AdminUploadQueueContext';
import { dataService } from '../../lib/dataService';
import { loadPublicRuntimeRouting, loadSystemRegistry } from '../../lib/firebaseManager';
import { setActiveCloudinaryConfig } from '../../lib/cloudinary';
import { syncAiKeysToServer } from '../../lib/aiRouter';
import { instantCache } from '../../lib/instantCache';
import { markAdminInstallReloadHandled, syncDynamicManifest } from '../../lib/pwaManager';
import { flushChatOutbox, syncOutboxAuthMeta } from '../../lib/offlineOutbox';
import { InstallAppModal } from '../../components/InstallAppModal';
import { AppSplashScreen } from '../../components/AppSplashScreen';

interface AdminAuthenticatedShellProps {
  session: AdminUserSession;
  page: Exclude<AdminPage, 'login'>;
  drawerOpen: boolean;
  notesAnalyzerEntryId: string | null;
  homeworkAnalyzerEntryId: string | null;
  onSetPage: (page: Exclude<AdminPage, 'login'>) => void;
  onSetDrawerOpen: (open: boolean) => void;
  onSetNotesAnalyzerEntryId: (id: string | null) => void;
  onSetHomeworkAnalyzerEntryId: (id: string | null) => void;
  onCompleteTeacherWelcome: () => void;
}

const AdminAuthenticatedShell: React.FC<AdminAuthenticatedShellProps> = ({
  session,
  page,
  drawerOpen,
  notesAnalyzerEntryId,
  homeworkAnalyzerEntryId,
  onSetPage,
  onSetDrawerOpen,
  onSetNotesAnalyzerEntryId,
  onSetHomeworkAnalyzerEntryId,
  onCompleteTeacherWelcome,
}) => {
  const { siteName, classes, refreshClasses, updateSiteName } = useAdminUploadQueue();
  const [confirmingWelcome, setConfirmingWelcome] = useState(false);
  const [installModalOpen, setInstallModalOpen] = useState(false);

  const isMasterAdmin = session.role === 'master_admin';

  // Keep Admin PWA Manifest dynamically synced with latest coaching site_name & sync outbox auth meta
  useEffect(() => {
    void syncDynamicManifest(siteName, 'admin');
    void syncOutboxAuthMeta();
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      void flushChatOutbox();
    }
  }, [siteName]);

  // Complete 1-tap Admin PWA reload-to-install handshake (/admin?install=1)
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('install') === '1') {
        markAdminInstallReloadHandled();
        setInstallModalOpen(true);
        window.history.replaceState({}, '', '/admin');
      }
    } catch {
      // ignore
    }
  }, []);

  // Hydrate runtime Cloudinary preset + (Master Admin ONLY) Firebase shards & AI failover pool
  useEffect(() => {
    let active = true;
    const hydrateIntegrations = async () => {
      if (isMasterAdmin) {
        try {
          const reg = await loadSystemRegistry();
          if (!active) return;
          const activeCloud =
            reg.cloudinary_profiles.find((c) => c.id === reg.active_cloudinary_id) ||
            reg.cloudinary_profiles[0];
          if (activeCloud?.cloudName && activeCloud?.uploadPreset) {
            setActiveCloudinaryConfig(activeCloud.cloudName, activeCloud.uploadPreset);
          }
          if (reg.ai_keys.length > 0) {
            void syncAiKeysToServer(reg.ai_keys);
          }
          return;
        } catch {
          // fall back to public runtime routing
        }
      }
      const rt = await loadPublicRuntimeRouting();
      if (!active) return;
      if (rt.active_cloudinary_cloudName && rt.active_cloudinary_preset) {
        setActiveCloudinaryConfig(
          rt.active_cloudinary_cloudName,
          rt.active_cloudinary_preset
        );
      }
    };
    void hydrateIntegrations();
    return () => {
      active = false;
    };
  }, [isMasterAdmin]);

  const resolvedClassNames = useMemo(() => {
    return session.allowedClasses
      .map((cid) => classes.find((c) => c.id === cid)?.name || cid)
      .join(', ');
  }, [classes, session.allowedClasses]);

  const resolvedSubjectName = useMemo(() => {
    if (!session.assignedSubject) return '';
    for (const cls of classes) {
      const found = cls.subjects.find((s) => s.id === session.assignedSubject);
      if (found) return found.name;
    }
    return session.assignedSubject;
  }, [classes, session.assignedSubject]);

  // First-time Teacher Login Welcome Screen
  if (session.role === 'teacher' && !session.firstLoginDone) {
    const handleDone = async () => {
      if (confirmingWelcome) return;
      setConfirmingWelcome(true);
      try {
        if (session.teacherDocId) {
          await dataService.markTeacherFirstLoginDone(session.teacherDocId);
        }
      } catch {
        // Proceed cleanly even if offline
      } finally {
        setConfirmingWelcome(false);
        onCompleteTeacherWelcome();
      }
    };

    return (
      <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] text-[#0F172A] dark:text-[#F1F1F1] flex items-center justify-center p-4">
        <div className="w-full max-w-[380px] rounded-2xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] p-6 space-y-5">
          <div className="space-y-1 text-center">
            <h1 className="text-xl font-bold tracking-tight">
              Welcome, {session.displayName}
            </h1>
            <p className="text-xs text-[#64748B] dark:text-[#AAAAAA]">
              Your teaching workspace is ready
            </p>
          </div>

          <div className="rounded-xl bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] divide-y divide-[#E5E7EB] dark:divide-[#27272A]">
            <div className="p-3.5 flex items-start gap-3">
              <GraduationCap
                className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6] mt-0.5 shrink-0"
                strokeWidth={1.75}
              />
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#AAAAAA]">
                  Classes
                </p>
                <p className="text-sm font-semibold mt-0.5">
                  {resolvedClassNames || 'Assigned Classes'}
                </p>
              </div>
            </div>

            <div className="p-3.5 flex items-start gap-3">
              <BookOpen
                className="w-4 h-4 text-[#2563EB] dark:text-[#3B82F6] mt-0.5 shrink-0"
                strokeWidth={1.75}
              />
              <div className="min-w-0">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B] dark:text-[#AAAAAA]">
                  Subject
                </p>
                <p className="text-sm font-semibold mt-0.5">
                  {resolvedSubjectName || 'Assigned Subject'}
                </p>
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={confirmingWelcome}
            onClick={handleDone}
            className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition"
          >
            {confirmingWelcome && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>Done</span>
          </button>
        </div>
      </div>
    );
  }

  // Enforce RBAC page access for Normal Teachers
  const effectivePage: Exclude<AdminPage, 'login'> =
    isMasterAdmin || session.allowedTools.includes(page)
      ? page
      : session.allowedTools[0] || 'upload';

  if (notesAnalyzerEntryId) {
    return (
      <AdminNotesAnalyzerPage
        entryId={notesAnalyzerEntryId}
        onBack={() => onSetNotesAnalyzerEntryId(null)}
      />
    );
  }

  if (homeworkAnalyzerEntryId) {
    return (
      <AdminHomeworkAnalyzerPage
        entryId={homeworkAnalyzerEntryId}
        onBack={() => onSetHomeworkAnalyzerEntryId(null)}
      />
    );
  }

  return (
    <>
      {effectivePage === 'dashboard' && (
        <AdminDashboardPage onOpenMenu={() => onSetDrawerOpen(true)} />
      )}
      {effectivePage === 'students' && (
        <StudentManagementPage onOpenMenu={() => onSetDrawerOpen(true)} />
      )}
      {effectivePage === 'upload' && (
        <AdminUploadPage
          onOpenMenu={() => onSetDrawerOpen(true)}
          onOpenNotesAnalyzer={(entryId) => onSetNotesAnalyzerEntryId(entryId)}
          onOpenHomeworkAnalyzer={(entryId) => onSetHomeworkAnalyzerEntryId(entryId)}
        />
      )}
      {effectivePage === 'class_subject' && (
        <AdminClassSubjectManagerPage
          onOpenMenu={() => onSetDrawerOpen(true)}
          onClassesChanged={refreshClasses}
        />
      )}
      {effectivePage === 'group_chat' && (
        <AdminGroupChatManagerPage
          session={session}
          onOpenMenu={() => onSetDrawerOpen(true)}
        />
      )}
      {effectivePage === 'setting' && (
        <AdminSettingPage
          session={session}
          onOpenMenu={() => onSetDrawerOpen(true)}
          onClassesChanged={refreshClasses}
          onSiteNameChanged={(newName) => {
            updateSiteName(newName);
            void syncDynamicManifest(newName, 'admin');
          }}
        />
      )}

      <AdminDrawer
        isOpen={drawerOpen}
        activePage={effectivePage}
        isMasterAdmin={isMasterAdmin}
        allowedTools={session.allowedTools}
        onClose={() => onSetDrawerOpen(false)}
        onOpenInstallApp={() => setInstallModalOpen(true)}
        onNavigate={(target) => {
          if (!isMasterAdmin && !session.allowedTools.includes(target)) return;
          onSetNotesAnalyzerEntryId(null);
          onSetHomeworkAnalyzerEntryId(null);
          onSetPage(target);
        }}
      />

      <InstallAppModal
        isOpen={installModalOpen}
        mode="admin"
        siteName={siteName}
        onClose={() => setInstallModalOpen(false)}
      />
    </>
  );
};

export const AdminPanel: React.FC = () => {
  const [session, setSession] = useState<AdminUserSession | null>(() =>
    instantCache.getAdminSession()
  );
  const [page, setPage] = useState<AdminPage>(() => {
    const cached = instantCache.getAdminSession();
    if (!cached) return 'login';
    return cached.role === 'master_admin'
      ? 'dashboard'
      : cached.allowedTools[0] || 'upload';
  });
  const [drawerOpen, setDrawerOpen] = useState(false);

  // Full-screen Analyzer sub-views (Drawer hidden when active)
  const [notesAnalyzerEntryId, setNotesAnalyzerEntryId] = useState<string | null>(null);
  const [homeworkAnalyzerEntryId, setHomeworkAnalyzerEntryId] = useState<string | null>(null);

  const bootAdminSiteName =
    instantCache.getSecurityConfig()?.site_name ||
    instantCache.getLiveBanner()?.site_name ||
    'Sankalp Coaching';

  useEffect(() => {
    void syncDynamicManifest(bootAdminSiteName, 'admin');
  }, [bootAdminSiteName]);

  if (page === 'login' || !session) {
    return (
      <>
        <AdminLoginPage
          onSuccess={(authSession) => {
            setSession(authSession);
            instantCache.setAdminSession(authSession);
            const initialPage: Exclude<AdminPage, 'login'> =
              authSession.role === 'master_admin'
                ? 'dashboard'
                : authSession.allowedTools[0] || 'upload';
            setPage(initialPage);
          }}
        />
        <AppSplashScreen mode="admin" siteName={bootAdminSiteName} />
      </>
    );
  }

  return (
    <AdminUploadQueueProvider session={session}>
      <AdminAuthenticatedShell
        session={session}
        page={page}
        drawerOpen={drawerOpen}
        notesAnalyzerEntryId={notesAnalyzerEntryId}
        homeworkAnalyzerEntryId={homeworkAnalyzerEntryId}
        onSetPage={(next) => setPage(next)}
        onSetDrawerOpen={setDrawerOpen}
        onSetNotesAnalyzerEntryId={setNotesAnalyzerEntryId}
        onSetHomeworkAnalyzerEntryId={setHomeworkAnalyzerEntryId}
        onCompleteTeacherWelcome={() => {
          setSession((prev) => {
            if (!prev) return prev;
            const next = { ...prev, firstLoginDone: true };
            instantCache.setAdminSession(next);
            return next;
          });
        }}
      />
      <AppSplashScreen mode="admin" siteName={bootAdminSiteName} />
    </AdminUploadQueueProvider>
  );
};
