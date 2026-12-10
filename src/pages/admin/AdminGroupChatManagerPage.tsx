import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  ImagePlus,
  Loader2,
  Lock,
  Menu,
  MessageCircle,
  Plus,
  X,
} from 'lucide-react';
import type { AdminUserSession, ChatGroup, ClassDoc, StudentProfile } from '../../types';
import { dataService } from '../../lib/dataService';
import { instantCache } from '../../lib/instantCache';
import { compressImageFile, uploadImageToCloudinary } from '../../lib/cloudinary';
import { isFilePickerActive, markFilePickerOpen } from '../../lib/nativeBackHandler';
import { AdminGroupChatRoom } from './AdminGroupChatRoom';
import { AdminGroupStudentPickerModal } from './AdminGroupStudentPickerModal';
import { CustomSelect } from '../../components/CustomSelect';
import { ResilientAvatar } from '../../components/UserAvatarWithBadges';

interface AdminGroupChatManagerPageProps {
  session: AdminUserSession;
  onOpenMenu: () => void;
}

function formatGroupTime(ts: number): string {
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

export const AdminGroupChatManagerPage: React.FC<AdminGroupChatManagerPageProps> = ({
  session,
  onOpenMenu,
}) => {
  const [groups, setGroups] = useState<ChatGroup[]>(() => instantCache.getGroupsList());
  const [students, setStudents] = useState<StudentProfile[]>(() =>
    instantCache.getStudentsList()
  );
  const [classes, setClasses] = useState<ClassDoc[]>(() => instantCache.getClassesList());
  const [loading, setLoading] = useState<boolean>(
    () => instantCache.getGroupsList().length === 0
  );

  const [activeMobileGroupId, setActiveMobileGroupId] = useState<string | null>(null);
  const [activeDesktopGroupId, setActiveDesktopGroupId] = useState<string | null>(null);

  // + Create Group Popup State
  const [createOpen, setCreateOpen] = useState(false);
  const [groupName, setGroupName] = useState('');
  const [logoFile, setLogoFile] = useState<File | null>(null);
  const [logoPreview, setLogoPreview] = useState<string>('');
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string>('');
  const [studentPickerOpen, setStudentPickerOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);

  const loadAll = useCallback(async () => {
    const [grpList, stuList, clsList] = await Promise.all([
      dataService.getAllChatGroupsForAdmin(),
      dataService.getAllStudentsForAdmin().catch(() => [] as StudentProfile[]),
      dataService.getClassesList(),
    ]);
    const reconciledGroups = grpList.map((g) => {
      if (stuList.length === 0) return g;
      const excluded = g.excluded_members || {};
      const activeSet = new Set<string>();
      for (const s of stuList) {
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
      const exactCount = activeSet.size;
      if (g.member_count !== exactCount) {
        void dataService.syncChatGroupMemberCount(g.id, exactCount);
        return { ...g, member_count: exactCount };
      }
      return g;
    });

    setGroups(reconciledGroups);
    setStudents(stuList);
    setClasses(clsList);
    instantCache.setGroupsList(reconciledGroups);
    if (stuList.length > 0) instantCache.setStudentsList(stuList);
    if (clsList.length > 0) instantCache.setClassesList(clsList);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const refreshGroupsOnly = useCallback(async () => {
    const grpList = await dataService.getAllChatGroupsForAdmin();
    setGroups(grpList);
    instantCache.setGroupsList(grpList);
  }, []);

  const classMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of classes) m.set(c.id, c.name);
    return m;
  }, [classes]);

  const getScopePill = (g: ChatGroup): string => {
    if (g.scope === 'all') return 'All';
    if (g.class_id) return classMap.get(g.class_id) || 'Class';
    return 'Custom';
  };

  const openCreateModal = () => {
    setGroupName('');
    setLogoFile(null);
    setLogoPreview('');
    setSelectedStudentIds([]);
    setSelectedClassId('');
    setCreateError(null);
    setCreateOpen(true);
  };

  const handlePickLogo = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (logoPreview && logoPreview.startsWith('blob:')) {
      URL.revokeObjectURL(logoPreview);
    }
    setLogoFile(file);
    setLogoPreview(URL.createObjectURL(file));
  };

  useEffect(() => {
    return () => {
      if (logoPreview && logoPreview.startsWith('blob:')) {
        URL.revokeObjectURL(logoPreview);
      }
    };
  }, [logoPreview]);

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setCreateError(null);

    const trimmedName = groupName.trim();
    if (!trimmedName) {
      setCreateError('Please enter a Group Name.');
      return;
    }
    if (!selectedClassId && selectedStudentIds.length === 0) {
      setCreateError('Choose a Class or select at least 1 Student.');
      return;
    }

    setCreating(true);
    try {
      let avatarUrl: string | undefined;
      if (logoFile) {
        const compressed = await compressImageFile(logoFile, 512, 0.78);
        const uploaded = await uploadImageToCloudinary(compressed.blob, () => {});
        avatarUrl = uploaded.secure_url;
      }

      // Compute combined member count across class + explicit students
      const memberUidSet = new Set<string>(selectedStudentIds);
      if (selectedClassId) {
        for (const s of students) {
          if (s.status !== 'exited' && s.class_id === selectedClassId) {
            memberUidSet.add(s.uid);
          }
        }
      }

      const created = await dataService.createChatGroup({
        name: trimmedName,
        avatar_url: avatarUrl,
        class_id: selectedClassId || undefined,
        member_ids: selectedStudentIds,
        member_count: Math.max(1, memberUidSet.size),
      });

      setGroups((prev) => [created, ...prev]);
      setCreateOpen(false);
      if (window.innerWidth >= 768) {
        setActiveDesktopGroupId(created.id);
      }
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Failed to create group.');
    } finally {
      setCreating(false);
    }
  };

  const handleRowClick = (group: ChatGroup) => {
    if (window.innerWidth >= 768) {
      setActiveDesktopGroupId(group.id);
    } else {
      setActiveMobileGroupId(group.id);
    }
  };

  const activeMobileGroup = groups.find((g) => g.id === activeMobileGroupId) || null;
  const activeDesktopGroup = groups.find((g) => g.id === activeDesktopGroupId) || null;

  // Mobile full-screen drill-down into Admin Group Chat Room
  if (activeMobileGroup) {
    return (
      <AdminGroupChatRoom
        key={activeMobileGroup.id}
        session={session}
        group={activeMobileGroup}
        students={students}
        classes={classes}
        isDesktopSplit={false}
        onBack={() => setActiveMobileGroupId(null)}
        onGroupsChanged={() => void refreshGroupsOnly()}
        onGroupDeleted={(deletedId) => {
          setActiveMobileGroupId(null);
          setActiveDesktopGroupId((cur) => (cur === deletedId ? null : cur));
          setGroups((prev) => prev.filter((g) => g.id !== deletedId));
        }}
      />
    );
  }

  return (
    <div className="min-h-screen md:h-screen md:flex md:overflow-hidden bg-[#FFFFFF] dark:bg-[#0F0F0F] text-[#0F172A] dark:text-[#F1F1F1]">
      <input
        ref={logoInputRef}
        type="file"
        accept="image/*"
        onClick={(e) => e.stopPropagation()}
        onChange={handlePickLogo}
        className="hidden"
      />

      {/* Left Pane: Admin Group List (Full width on Mobile, 340px split-pane on Desktop) */}
      <div className="w-full md:w-[340px] md:shrink-0 md:border-r md:border-[#E5E7EB] md:dark:border-[#27272A] md:flex md:flex-col md:h-screen">
        {/* Sticky 56px Frosted Header */}
        <header className="sticky top-0 z-20 h-14 px-3 flex items-center justify-between bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A] shrink-0">
          <button
            type="button"
            onClick={onOpenMenu}
            aria-label="Open menu"
            className="w-10 h-10 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#181818] active:scale-[0.97] transition"
          >
            <Menu className="w-5 h-5" strokeWidth={1.75} />
          </button>

          <h1 className="text-[16px] font-bold tracking-tight truncate">Group Chat Manager</h1>

          <button
            type="button"
            onClick={openCreateModal}
            aria-label="Create Group"
            className="w-9 h-9 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition"
          >
            <Plus className="w-5 h-5" strokeWidth={2} />
          </button>
        </header>

        {/* WhatsApp Clean Group Rows */}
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
          ) : groups.length === 0 ? (
            <div className="px-6 py-16 text-center text-sm text-[#64748B] dark:text-[#AAAAAA]">
              No groups created yet. Tap + to create a coaching group.
            </div>
          ) : (
            groups.map((grp) => {
              const isSelectedDesktop = activeDesktopGroupId === grp.id;
              const isFrozen = Boolean(grp.frozen_until && grp.frozen_until > Date.now());
              return (
                <button
                  key={grp.id}
                  type="button"
                  onClick={() => handleRowClick(grp)}
                  className={`w-full px-4 py-3 flex items-center gap-3.5 text-left transition-colors ${
                    isSelectedDesktop
                      ? 'md:bg-[#F1F5F9] md:dark:bg-[#1E1E22]'
                      : 'hover:bg-[#F8F9FA] dark:hover:bg-[#181818] active:bg-[#F1F5F9] dark:active:bg-[#242424]'
                  }`}
                >
                  <ResilientAvatar
                    src={grp.avatar_url}
                    name={grp.name}
                    className="w-12 h-12"
                    textClassName="text-sm"
                  />

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] truncate">
                        {grp.name}
                      </span>
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-blue-500/10 text-[#2563EB] dark:text-[#3B82F6] shrink-0">
                        {getScopePill(grp)}
                      </span>
                      {isFrozen && (
                        <Lock className="w-3 h-3 text-amber-500 shrink-0" strokeWidth={2} />
                      )}
                    </div>
                    <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] truncate mt-0.5 font-hindi">
                      {grp.last_message || 'No messages yet'}
                    </p>
                  </div>

                  <div className="flex flex-col items-end justify-center gap-1.5 shrink-0">
                    <span className="text-[11px] tabular-nums text-[#64748B] dark:text-[#AAAAAA]">
                      {formatGroupTime(grp.last_message_at || grp.created_at || 0)}
                    </span>
                    {grp.unread_count > 0 && (
                      <span className="min-w-[20px] h-5 px-1.5 rounded-full bg-[#10B981] text-white text-[11px] font-bold tabular-nums flex items-center justify-center">
                        {grp.unread_count}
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
        {activeDesktopGroup ? (
          <AdminGroupChatRoom
            key={activeDesktopGroup.id}
            session={session}
            group={activeDesktopGroup}
            students={students}
            classes={classes}
            isDesktopSplit={true}
            onBack={() => setActiveDesktopGroupId(null)}
            onGroupsChanged={() => void refreshGroupsOnly()}
            onGroupDeleted={(deletedId) => {
              setActiveDesktopGroupId((cur) => (cur === deletedId ? null : cur));
              setGroups((prev) => prev.filter((g) => g.id !== deletedId));
            }}
          />
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center px-8">
            <div className="w-14 h-14 rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] mb-3.5">
              <MessageCircle className="w-6 h-6" strokeWidth={1.75} />
            </div>
            <p className="text-base font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
              Select a group chat
            </p>
            <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-1">
              Manage members, moderate messages, or post official coaching notices
            </p>
          </div>
        )}
      </div>

      {/* ================================================================= */}
      {/* + CREATE GROUP POPUP                                              */}
      {/* ================================================================= */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-3 animate-fade-in"
          onClick={(e) => {
            if (e.target !== e.currentTarget || creating || isFilePickerActive()) return;
            setCreateOpen(false);
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-[94%] max-w-[400px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4 animate-scale-in"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Create Group</h2>
              <button
                type="button"
                disabled={creating}
                onClick={() => setCreateOpen(false)}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <form onSubmit={handleCreateGroup} className="space-y-4">
              {/* Top Row: Circular 52px Group Logo Upload + Group Name input */}
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    markFilePickerOpen(20_000);
                    logoInputRef.current?.click();
                  }}
                  aria-label="Upload group logo"
                  className="w-[52px] h-[52px] rounded-full border-2 border-dashed border-[#CBD5E1] dark:border-[#3F3F46] bg-[#F8F9FA] dark:bg-[#0F0F0F] hover:border-[#2563EB] flex items-center justify-center overflow-hidden shrink-0 active:scale-[0.96] transition"
                >
                  {logoPreview ? (
                    <ResilientAvatar
                      src={logoPreview}
                      name={groupName || 'Group'}
                      className="w-full h-full"
                      textClassName="text-sm"
                    />
                  ) : (
                    <ImagePlus className="w-5 h-5 text-[#64748B] dark:text-[#AAAAAA]" strokeWidth={1.75} />
                  )}
                </button>

                <input
                  type="text"
                  maxLength={80}
                  value={groupName}
                  onChange={(e) => {
                    setGroupName(e.target.value);
                    setCreateError(null);
                  }}
                  placeholder="Group Name"
                  className="flex-1 h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] px-3.5 text-sm focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                />
              </div>

              {/* Row 2: Choose Students (Optional) */}
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-medium text-[#0F172A] dark:text-[#F1F1F1]">
                  Choose Students
                </span>
                <button
                  type="button"
                  onClick={() => setStudentPickerOpen(true)}
                  className="h-10 px-3.5 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] hover:border-[#2563EB] text-xs font-semibold inline-flex items-center gap-1.5 text-[#0F172A] dark:text-[#F1F1F1] active:scale-[0.97] transition"
                >
                  <span className="tabular-nums">
                    {selectedStudentIds.length > 0
                      ? `${selectedStudentIds.length} selected`
                      : 'Select'}
                  </span>
                  <ChevronRight className="w-3.5 h-3.5 text-[#64748B]" />
                </button>
              </div>

              {/* Row 3: Choose Class (Optional) */}
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-medium text-[#0F172A] dark:text-[#F1F1F1]">
                  Choose Class
                </span>
                <CustomSelect
                  title="Choose Class"
                  ariaLabel="Choose Class"
                  value={selectedClassId}
                  onChange={(val) => {
                    setSelectedClassId(val);
                    setCreateError(null);
                  }}
                  className="min-w-[148px] max-w-[195px]"
                  triggerClassName="w-full h-10 px-3 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#0F0F0F] text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1] focus:outline-none focus:border-[#2563EB] flex items-center justify-between gap-2 text-left cursor-pointer"
                  options={[
                    { value: '', label: 'None (Optional)' },
                    ...classes.map((c) => ({ value: c.id, label: c.name })),
                  ]}
                />
              </div>

              {createError && <p className="text-xs font-medium text-[#EF4444]">{createError}</p>}

              <button
                type="submit"
                disabled={
                  creating ||
                  !groupName.trim() ||
                  (!selectedClassId && selectedStudentIds.length === 0)
                }
                className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition"
              >
                {creating && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{creating ? 'Saving...' : 'Save'}</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Full-Screen Student Picker for Create Group */}
      <AdminGroupStudentPickerModal
        isOpen={studentPickerOpen}
        students={students}
        classes={classes}
        initialSelectedIds={selectedStudentIds}
        membersMode={false}
        onClose={() => setStudentPickerOpen(false)}
        onConfirm={(ids) => {
          setSelectedStudentIds(ids);
          setStudentPickerOpen(false);
          setCreateError(null);
        }}
      />
    </div>
  );
};
