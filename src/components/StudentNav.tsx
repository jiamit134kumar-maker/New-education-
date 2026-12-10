import React from 'react';
import { Clock, Flame, Home, MessageCircle, User } from 'lucide-react';
import type { StudentTab } from '../types';
import { triggerHaptic } from '../lib/haptics';

interface StudentNavProps {
  siteName: string;
  activeTab: StudentTab;
  totalUnreadChat: number;
  onSelectTab: (tab: StudentTab) => void;
}

const NAV_ITEMS: {
  id: StudentTab;
  label: string;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
}[] = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'chat', label: 'Chat', icon: MessageCircle },
  { id: 'test_feed', label: 'Test Feed', icon: Flame },
  { id: 'profile', label: 'Profile', icon: User },
  { id: 'history', label: 'History', icon: Clock },
];

export const DesktopSidebar: React.FC<StudentNavProps> = ({
  siteName,
  activeTab,
  totalUnreadChat,
  onSelectTab,
}) => {
  return (
    <aside className="hidden md:flex md:flex-col md:fixed md:inset-y-0 md:left-0 md:w-[220px] bg-[#FFFFFF] dark:bg-[#0F0F0F] border-r border-[#E5E7EB] dark:border-[#27272A] z-30">
      <div className="h-14 px-5 flex items-center border-b border-[#E5E7EB] dark:border-[#27272A]">
        <span className="text-[18px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate">
          {siteName}
        </span>
      </div>

      <nav className="flex-1 p-3 space-y-1">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          const isTestFeed = item.id === 'test_feed';
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                triggerHaptic(10);
                onSelectTab(item.id);
              }}
              className={`w-full h-11 px-3.5 rounded-xl flex items-center justify-between text-sm font-medium transition-colors ${
                active && isTestFeed
                  ? 'bg-blue-600/15 text-blue-600 dark:text-blue-400 font-semibold'
                  : active
                    ? 'bg-[#F1F5F9] dark:bg-[#242424] text-[#0F172A] dark:text-[#F1F1F1] font-semibold'
                    : 'text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#181818] hover:text-[#0F172A] dark:hover:text-[#F1F1F1]'
              }`}
            >
              <span className="flex items-center gap-3">
                <Icon
                  className={`w-[20px] h-[20px] ${
                    active ? 'text-[#2563EB] dark:text-[#3B82F6]' : ''
                  }`}
                  strokeWidth={active ? 2.1 : 1.75}
                />
                <span>{item.label}</span>
              </span>
              {item.id === 'chat' && totalUnreadChat > 0 && (
                <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-blue-500 text-white text-[11px] font-bold tabular-nums flex items-center justify-center">
                  {totalUnreadChat > 99 ? '99+' : totalUnreadChat}
                </span>
              )}
            </button>
          );
        })}
      </nav>
    </aside>
  );
};

export const MobileBottomNav: React.FC<Omit<StudentNavProps, 'siteName'>> = ({
  activeTab,
  totalUnreadChat,
  onSelectTab,
}) => {
  return (
    <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-t border-[#E5E7EB] dark:border-[#27272A] pb-safe">
      <div className="grid grid-cols-5 h-[60px]">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          const isTestFeed = item.id === 'test_feed';
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                triggerHaptic(10);
                onSelectTab(item.id);
              }}
              className="relative flex flex-col items-center justify-center gap-0.5 min-h-[44px] active:scale-[0.95] transition-transform"
            >
              <div
                className={`relative flex items-center justify-center transition-colors ${
                  isTestFeed && active
                    ? 'bg-blue-600/15 text-blue-600 dark:text-blue-400 rounded-xl px-2.5 py-0.5'
                    : ''
                }`}
              >
                <Icon
                  className={`w-[22px] h-[22px] ${
                    active && isTestFeed
                      ? 'text-blue-600 dark:text-blue-400'
                      : active
                        ? 'text-[#0F172A] dark:text-[#F1F1F1]'
                        : 'text-[#64748B] dark:text-[#AAAAAA]'
                  }`}
                  strokeWidth={active ? 2.15 : 1.75}
                />
                {item.id === 'chat' && totalUnreadChat > 0 && (
                  <span className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-blue-500 text-white text-[10px] font-bold tabular-nums flex items-center justify-center">
                    {totalUnreadChat > 99 ? '99+' : totalUnreadChat}
                  </span>
                )}
              </div>
              <span
                className={`text-[11px] leading-none whitespace-nowrap ${
                  active && isTestFeed
                    ? 'font-semibold text-blue-600 dark:text-blue-400'
                    : active
                      ? 'font-semibold text-[#0F172A] dark:text-[#F1F1F1]'
                      : 'font-medium text-[#64748B] dark:text-[#AAAAAA]'
                }`}
              >
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );
};
