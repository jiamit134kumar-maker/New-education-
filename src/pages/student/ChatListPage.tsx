import React, { useEffect, useState } from 'react';
import { Check, MessageCircle, Plus, X } from 'lucide-react';
import type { ChatListItem, StudentProfile } from '../../types';
import { dataService } from '../../lib/dataService';
import { ChatRoomPage } from './ChatRoomPage';
import { UserAvatarWithBadges } from '../../components/UserAvatarWithBadges';

interface ChatListPageProps {
  siteName: string;
  student: StudentProfile;
  chats: ChatListItem[];
  loading: boolean;
  activeDesktopChatId: string | null;
  onSelectChatMobile: (chat: ChatListItem) => void;
  onSelectChatDesktop: (chat: ChatListItem | null) => void;
  onRefreshChats: () => void;
}

function formatChatListTime(ts: number): string {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const isToday =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();

  if (isToday) {
    return new Intl.DateTimeFormat('en-IN', {
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(d);
  }
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
  }).format(d);
}

export const ChatListPage: React.FC<ChatListPageProps> = ({
  siteName,
  student,
  chats,
  loading,
  activeDesktopChatId,
  onSelectChatMobile,
  onSelectChatDesktop,
  onRefreshChats,
}) => {
  const [showAddModal, setShowAddModal] = useState(false);
  const [userIdInput, setUserIdInput] = useState('');
  const [lookupStatus, setLookupStatus] = useState<'idle' | 'checking' | 'found' | 'not_found'>('idle');
  const [passwordInput, setPasswordInput] = useState('');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // 400ms debounced live User ID lookup
  useEffect(() => {
    const trimmed = userIdInput.trim();
    if (!trimmed) {
      setLookupStatus('idle');
      return;
    }

    setLookupStatus('checking');
    const timer = window.setTimeout(() => {
      void dataService.lookupUserByCode(trimmed, student.uid).then((res) => {
        setLookupStatus(res.found ? 'found' : 'not_found');
      });
    }, 400);

    return () => window.clearTimeout(timer);
  }, [userIdInput, student.uid]);

  const handleOpenAddModal = () => {
    setUserIdInput('');
    setPasswordInput('');
    setLookupStatus('idle');
    setSaveError(null);
    setShowAddModal(true);
  };

  const handleSaveUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || lookupStatus !== 'found') return;

    setSaveError(null);
    setSaving(true);
    try {
      const res = await dataService.addPersonalContact(
        student,
        userIdInput.trim(),
        passwordInput
      );
      if (!res.ok) {
        setSaveError(res.error || 'Failed to add user');
        return;
      }
      setShowAddModal(false);
      onRefreshChats();
    } finally {
      setSaving(false);
    }
  };

  const handleRowClick = (chat: ChatListItem) => {
    if (window.innerWidth >= 768) {
      onSelectChatDesktop(chat);
    } else {
      onSelectChatMobile(chat);
    }
  };

  const activeDesktopChat =
    chats.find((c) => c.chat_id === activeDesktopChatId) || null;

  return (
    <div className="min-h-screen md:h-screen md:flex md:overflow-hidden bg-[#FFFFFF] dark:bg-[#0F0F0F]">
      {/* Left Column: Chat List (Full width on mobile, 340px split-pane on desktop) */}
      <div className="w-full md:w-[340px] md:shrink-0 md:border-r md:border-[#E5E7EB] md:dark:border-[#27272A] md:flex md:flex-col md:h-screen pb-20 md:pb-0">
        {/* Sticky 56px Header */}
        <header className="sticky top-0 z-20 h-14 px-4 flex items-center justify-between bg-[#FFFFFF]/85 dark:bg-[#0F0F0F]/85 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A] shrink-0">
          <span className="text-[19px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] md:hidden">
            {siteName}
          </span>
          <span className="hidden md:inline text-[18px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
            Chat
          </span>

          <button
            type="button"
            onClick={handleOpenAddModal}
            aria-label="Add User"
            className="w-9 h-9 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all"
          >
            <Plus className="w-5 h-5" strokeWidth={2} />
          </button>
        </header>

        {/* WhatsApp-Style Chat Rows */}
        <div className="flex-1 overflow-y-auto divide-y divide-gray-100 dark:divide-zinc-800/70">
          {loading ? (
            Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="px-4 py-3 flex items-center gap-3.5">
                <div className="w-12 h-12 rounded-full skeleton shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-36 rounded skeleton" />
                  <div className="h-3 w-48 rounded skeleton" />
                </div>
              </div>
            ))
          ) : chats.length === 0 ? (
            <div className="px-6 py-16 text-center text-sm text-[#64748B] dark:text-[#AAAAAA]">
              No chats yet. Tap + to connect with a classmate.
            </div>
          ) : (
            chats.map((chat) => {
              const isSelectedDesktop = activeDesktopChatId === chat.chat_id;
              return (
                <button
                  key={chat.chat_id}
                  type="button"
                  onClick={() => handleRowClick(chat)}
                  className={`w-full px-4 py-3 flex items-center gap-3.5 text-left transition-colors ${
                    isSelectedDesktop
                      ? 'md:bg-[#F1F5F9] md:dark:bg-[#1E1E22]'
                      : 'hover:bg-[#F8F9FA] dark:hover:bg-[#181818] active:bg-[#F1F5F9] dark:active:bg-[#242424]'
                  }`}
                >
                  <UserAvatarWithBadges
                    uid={chat.type === 'personal' ? chat.peer_uid : undefined}
                    src={chat.avatar_url}
                    name={chat.name}
                    size={48}
                    showBadges={chat.type === 'personal'}
                  />

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] truncate">
                        {chat.name}
                      </span>
                      {chat.type === 'group' && (
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-blue-500/10 text-[#2563EB] dark:text-[#3B82F6] shrink-0">
                          Group
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] truncate mt-0.5 font-hindi">
                      {chat.last_message || 'Start chatting'}
                    </p>
                  </div>

                  <div className="flex flex-col items-end justify-center gap-1.5 shrink-0">
                    <span className="text-[11px] tabular-nums text-[#64748B] dark:text-[#AAAAAA]">
                      {formatChatListTime(chat.last_message_at)}
                    </span>
                    {chat.unread_count > 0 && (
                      <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-blue-500 text-white text-[11px] font-bold tabular-nums flex items-center justify-center">
                        {chat.unread_count > 99 ? '99+' : chat.unread_count}
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Desktop Right Split-Pane (WhatsApp Web Style) */}
      <div className="hidden md:flex md:flex-1 md:flex-col md:h-screen bg-[#F8F9FA] dark:bg-[#0B0B0D]">
        {activeDesktopChat ? (
          <ChatRoomPage
            key={activeDesktopChat.chat_id}
            student={student}
            chat={activeDesktopChat}
            isDesktopSplit={true}
            onBack={() => onSelectChatDesktop(null)}
            onChatListChanged={onRefreshChats}
            onChatRemoved={(removedId) => {
              if (activeDesktopChatId === removedId) {
                onSelectChatDesktop(null);
              }
              onRefreshChats();
            }}
          />
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center px-8">
            <div className="w-14 h-14 rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] mb-3.5">
              <MessageCircle className="w-6 h-6" strokeWidth={1.75} />
            </div>
            <p className="text-base font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
              Select a conversation
            </p>
            <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-1">
              Choose a group or personal chat from the left list
            </p>
          </div>
        )}
      </div>

      {/* + Add User Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-sm p-4 animate-fade-in"
          onClick={() => setShowAddModal(false)}
        >
          <div
            className="w-[92%] max-w-[360px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                Add User
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <form onSubmit={handleSaveUser}>
              <div>
                <label
                  htmlFor="add-user-id"
                  className="block text-xs font-medium text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                >
                  User ID
                </label>
                <input
                  id="add-user-id"
                  type="text"
                  value={userIdInput}
                  onChange={(e) => {
                    setUserIdInput(e.target.value.toUpperCase());
                    if (saveError) setSaveError(null);
                  }}
                  placeholder="e.g. EDU1045"
                  autoFocus
                  className="w-full h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] px-3.5 text-sm font-medium text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-[#2563EB]"
                />
              </div>

              {/* Split Status (Left) + Password Input (Right, active when User ID found) */}
              <div className="mt-3 flex items-center justify-between gap-3">
                <div className="min-w-[110px] text-xs font-semibold">
                  {lookupStatus === 'checking' && (
                    <span className="text-[#64748B] dark:text-[#AAAAAA]">Checking...</span>
                  )}
                  {lookupStatus === 'found' && (
                    <span className="text-[#10B981] inline-flex items-center gap-1">
                      <Check className="w-3.5 h-3.5" strokeWidth={2.5} />
                      <span>Available</span>
                    </span>
                  )}
                  {lookupStatus === 'not_found' && (
                    <span className="text-[#EF4444]">✗ Not Found</span>
                  )}
                </div>

                <input
                  type="password"
                  maxLength={8}
                  disabled={lookupStatus !== 'found'}
                  value={passwordInput}
                  onChange={(e) => {
                    setPasswordInput(e.target.value);
                    if (saveError) setSaveError(null);
                  }}
                  placeholder="Password (4-8)"
                  className="flex-1 h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] px-3 text-sm text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-[#2563EB] disabled:opacity-45 disabled:cursor-not-allowed"
                />
              </div>

              {saveError && (
                <p className="mt-2.5 text-xs font-medium text-[#EF4444]">{saveError}</p>
              )}

              <button
                type="submit"
                disabled={saving || lookupStatus !== 'found' || passwordInput.length < 4}
                className="mt-4 w-full h-11 rounded-xl bg-[#2563EB] hover:bg-blue-700 disabled:opacity-50 text-white text-sm font-semibold active:scale-[0.97] transition-all"
              >
                {saving ? 'Saving...' : 'Save'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
