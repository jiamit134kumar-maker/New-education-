import React from 'react';
import {
  BookOpen,
  LayoutDashboard,
  MessageSquare,
  RefreshCw,
  Settings,
  Smartphone,
  Upload,
  Users,
  X,
} from 'lucide-react';
import type { AdminPage, AdminToolId } from '../../types';
import { triggerHaptic } from '../../lib/haptics';
import { useNativeBackHandler } from '../../lib/nativeBackHandler';
import { usePwaInstall } from '../../lib/pwaManager';

interface AdminDrawerProps {
  isOpen: boolean;
  activePage: Exclude<AdminPage, 'login'>;
  isMasterAdmin: boolean;
  allowedTools: AdminToolId[];
  onClose: () => void;
  onNavigate: (page: Exclude<AdminPage, 'login'>) => void;
  onOpenInstallApp?: () => void;
}

export const AdminDrawer: React.FC<AdminDrawerProps> = ({
  isOpen,
  activePage,
  isMasterAdmin,
  allowedTools,
  onClose,
  onNavigate,
  onOpenInstallApp,
}) => {
  const { isStandalone, hasUpdate } = usePwaInstall('admin');

  useNativeBackHandler(isOpen, onClose, 'admin_drawer');

  if (!isOpen) return null;

  const allItems: {
    id: Exclude<AdminPage, 'login'>;
    label: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  }[] = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'students', label: 'Student Management', icon: Users },
    { id: 'upload', label: 'Upload Page', icon: Upload },
    { id: 'class_subject', label: 'Class & Subject Manager', icon: BookOpen },
    { id: 'group_chat', label: 'Group Chat Manager', icon: MessageSquare },
    { id: 'setting', label: 'Setting', icon: Settings },
  ];

  const items = isMasterAdmin
    ? allItems
    : allItems.filter((item) => allowedTools.includes(item.id));

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-sm animate-fade-in"
      onClick={onClose}
    >
      <aside
        className="w-[260px] max-w-[80vw] h-full bg-[#FFFFFF] dark:bg-[#181818] border-r border-[#E5E7EB] dark:border-[#27272A] flex flex-col pt-safe pb-safe animate-slide-in-left"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="h-14 px-4 flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#27272A] shrink-0">
          <span className="text-base font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
            Admin Panel
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close menu"
            className="w-9 h-9 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>

        <nav className="p-3 space-y-1 flex-1 overflow-y-auto">
          {items.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  triggerHaptic(10);
                  onNavigate(item.id);
                  onClose();
                }}
                className={`w-full h-11 px-3.5 rounded-xl flex items-center gap-3 text-sm transition-colors ${
                  active
                    ? 'bg-blue-500/10 text-[#2563EB] dark:text-[#3B82F6] font-semibold'
                    : 'text-[#0F172A] dark:text-[#F1F1F1] font-medium hover:bg-[#F8F9FA] dark:hover:bg-[#242424]'
                }`}
              >
                <Icon className="w-5 h-5" strokeWidth={1.75} />
                <span>{item.label}</span>
              </button>
            );
          })}

          {onOpenInstallApp && (
            <>
              <div className="my-2 border-t border-[#E5E7EB] dark:border-[#27272A]" />
              <button
                type="button"
                onClick={() => {
                  triggerHaptic(10);
                  onClose();
                  onOpenInstallApp();
                }}
                className="w-full h-11 px-3.5 rounded-xl flex items-center justify-between gap-2 text-sm font-medium text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] transition-colors"
              >
                <span className="flex items-center gap-3 min-w-0">
                  {isStandalone ? (
                    <RefreshCw
                      className={`w-5 h-5 shrink-0 ${
                        hasUpdate
                          ? 'text-cyan-500 dark:text-cyan-400'
                          : 'text-emerald-500 dark:text-emerald-400'
                      }`}
                      strokeWidth={1.9}
                    />
                  ) : (
                    <Smartphone
                      className="w-5 h-5 shrink-0 text-amber-500 dark:text-amber-400"
                      strokeWidth={1.85}
                    />
                  )}
                  <span className="truncate">{isStandalone ? 'Update App' : 'Install App'}</span>
                </span>
                {isStandalone && hasUpdate && (
                  <span className="shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full bg-blue-500 text-white shadow-[0_0_10px_rgba(59,130,246,0.65)]">
                    New
                  </span>
                )}
              </button>
            </>
          )}
        </nav>
      </aside>
    </div>
  );
};
