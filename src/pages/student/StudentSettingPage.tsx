import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  Check,
  ChevronRight,
  KeyRound,
  Pencil,
  RefreshCw,
  Smartphone,
} from 'lucide-react';
import type { StudentProfile } from '../../types';
import { offlineDb } from '../../lib/offlineDb';
import { triggerHaptic } from '../../lib/haptics';
import { usePwaInstall } from '../../lib/pwaManager';
import {
  getNotificationPermission,
  requestNotificationPermissionDirect,
} from '../../lib/pwaNotifications';
import { EditProfileModal } from '../../components/EditProfileModal';
import { InstallAppModal } from '../../components/InstallAppModal';

interface StudentSettingPageProps {
  student: StudentProfile;
  siteName?: string;
  onBack: () => void;
  onOpenApiSetup: () => void;
  onProfileUpdated: (profile: StudentProfile) => void;
}

export const StudentSettingPage: React.FC<StudentSettingPageProps> = ({
  student,
  siteName,
  onBack,
  onOpenApiSetup,
  onProfileUpdated,
}) => {
  const [showEditModal, setShowEditModal] = useState(false);
  const [showInstallModal, setShowInstallModal] = useState(false);
  const [activeKeyCount, setActiveKeyCount] = useState<number | null>(null);
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermission()
  );
  const [requestingNotif, setRequestingNotif] = useState(false);
  const { isStandalone, hasUpdate } = usePwaInstall('student');

  useEffect(() => {
    let active = true;
    void offlineDb.getStudentApiKeys().then((keys) => {
      if (active) {
        setActiveKeyCount(keys.length);
      }
    });
    const syncPerm = () => setNotifPerm(getNotificationPermission());
    window.addEventListener('focus', syncPerm);
    return () => {
      active = false;
      window.removeEventListener('focus', syncPerm);
    };
  }, []);

  const handleEnableNotifications = async () => {
    if (requestingNotif || notifPerm === 'granted' || notifPerm === 'unsupported') return;
    triggerHaptic(10);
    setRequestingNotif(true);
    try {
      const next = await requestNotificationPermissionDirect();
      setNotifPerm(next);
    } finally {
      setRequestingNotif(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] pb-10">
      {/* Sticky 56px Frosted Header */}
      <header className="sticky top-0 z-20 pt-safe bg-[#FFFFFF]/85 dark:bg-[#0F0F0F]/85 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <div className="h-14 px-4 md:px-6 flex items-center justify-between">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to Profile"
            className="w-9 h-9 -ml-1.5 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.94] transition-all"
          >
            <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
          </button>

          <h1 className="text-[16px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
            Setting
          </h1>

          <div className="w-9 h-9" aria-hidden="true" />
        </div>
      </header>

      {/* Setting Options */}
      <div className="px-4 py-4 space-y-3 max-w-2xl mx-auto">
        {/* Row 1: Edit Profile (opens exact existing Edit Profile Modal) */}
        <button
          type="button"
          onClick={() => setShowEditModal(true)}
          className="w-full rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] flex items-center justify-between gap-3 text-left hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.99] transition-all"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-blue-500/10 text-[#2563EB] dark:text-[#3B82F6] flex items-center justify-center shrink-0">
              <Pencil className="w-[18px] h-[18px]" strokeWidth={1.75} />
            </div>
            <div className="min-w-0">
              <p className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1] leading-snug">
                Edit Profile
              </p>
              <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-0.5 truncate">
                Update photo, name &amp; chat password
              </p>
            </div>
          </div>
          <ChevronRight
            className="w-5 h-5 text-[#94A3B8] dark:text-[#71717A] shrink-0"
            strokeWidth={1.75}
          />
        </button>

        {/* Row 2: API Setup (opens Student BYOK API Setup Page) */}
        <button
          type="button"
          onClick={onOpenApiSetup}
          className="w-full rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] flex items-center justify-between gap-3 text-left hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.99] transition-all"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <KeyRound className="w-[18px] h-[18px]" strokeWidth={1.75} />
            </div>
            <div className="min-w-0">
              <p className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1] leading-snug">
                API Setup
              </p>
              <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-0.5 truncate">
                Add your free Gemini / OpenRouter keys for creating tests
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {activeKeyCount !== null && (
              <span
                className={`text-[11px] font-semibold tabular-nums px-2.5 py-0.5 rounded-full whitespace-nowrap ${
                  activeKeyCount > 0
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                    : 'bg-[#F1F5F9] dark:bg-[#27272A] text-[#64748B] dark:text-[#AAAAAA]'
                }`}
              >
                {activeKeyCount} Active
              </span>
            )}
            <ChevronRight
              className="w-5 h-5 text-[#94A3B8] dark:text-[#71717A]"
              strokeWidth={1.75}
            />
          </div>
        </button>

        {/* Row 3: Install App (Browser) <-> Update App (Standalone Installed PWA) */}
        <button
          type="button"
          onClick={() => {
            triggerHaptic(10);
            setShowInstallModal(true);
          }}
          className="w-full rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] flex items-center justify-between gap-3 text-left hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.99] transition-all"
        >
          <div className="flex items-center gap-3.5 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                isStandalone
                  ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400'
                  : 'bg-blue-500/15 text-blue-500 dark:text-blue-400'
              }`}
            >
              {isStandalone ? (
                <RefreshCw className="w-[18px] h-[18px]" strokeWidth={1.9} />
              ) : (
                <Smartphone className="w-[18px] h-[18px]" strokeWidth={1.85} />
              )}
            </div>
            <div className="min-w-0">
              <p className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1] leading-snug">
                {isStandalone ? 'Update App' : 'Install App'}
              </p>
              <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-0.5 truncate">
                {isStandalone
                  ? 'Check for latest app updates'
                  : 'Install lightweight native app on your phone'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isStandalone && hasUpdate && (
              <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-blue-500 text-white shadow-[0_0_10px_rgba(59,130,246,0.65)] whitespace-nowrap">
                New Update
              </span>
            )}
            <ChevronRight
              className="w-5 h-5 text-[#94A3B8] dark:text-[#71717A]"
              strokeWidth={1.75}
            />
          </div>
        </button>

        {/* Row 4: Notifications Status / 1-Tap Enable */}
        {notifPerm !== 'unsupported' && (
          <div className="w-full rounded-2xl p-4 border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] flex items-center justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
                <Bell className="w-[18px] h-[18px]" strokeWidth={1.85} />
              </div>
              <div className="min-w-0">
                <p className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1] leading-snug">
                  Notifications
                </p>
                <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-0.5 truncate">
                  {notifPerm === 'granted'
                    ? 'Chat, class notes & test alerts active'
                    : notifPerm === 'denied'
                      ? 'Blocked in browser settings — allow in Site Info'
                      : 'Get instant alerts for chat, notes & tests'}
                </p>
              </div>
            </div>

            <div className="shrink-0">
              {notifPerm === 'granted' ? (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 whitespace-nowrap">
                  <Check className="w-3 h-3" strokeWidth={2.5} />
                  Enabled
                </span>
              ) : notifPerm === 'denied' ? (
                <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400 whitespace-nowrap">
                  Blocked
                </span>
              ) : (
                <button
                  type="button"
                  disabled={requestingNotif}
                  onClick={() => void handleEnableNotifications()}
                  className="h-8 px-3.5 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold active:scale-[0.96] transition disabled:opacity-60"
                >
                  {requestingNotif ? '...' : 'Enable'}
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Exact Existing Edit Profile Modal */}
      <EditProfileModal
        isOpen={showEditModal}
        student={student}
        onClose={() => setShowEditModal(false)}
        onProfileUpdated={onProfileUpdated}
      />

      {/* Play Store-Style Install App / Update App Popup */}
      <InstallAppModal
        isOpen={showInstallModal}
        mode="student"
        siteName={siteName}
        onClose={() => setShowInstallModal(false)}
      />
    </div>
  );
};
