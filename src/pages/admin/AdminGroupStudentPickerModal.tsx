import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Ban, Check, Search, ShieldCheck, X } from 'lucide-react';
import type { ClassDoc, StudentProfile } from '../../types';
import { UserAvatarWithBadges } from '../../components/UserAvatarWithBadges';

interface AdminGroupStudentPickerModalProps {
  isOpen: boolean;
  title?: string;
  students: StudentProfile[];
  classes: ClassDoc[];
  initialSelectedIds: string[];
  /** When true (All Members mode), selected members sort to TOP and Long-Press/Right-Click enables Block/Unblock */
  membersMode?: boolean;
  blockedMembers?: Record<string, boolean>;
  onToggleBlockMember?: (student: StudentProfile, nextBlocked: boolean) => Promise<void> | void;
  onClose: () => void;
  onConfirm: (selectedIds: string[]) => void;
}

export const AdminGroupStudentPickerModal: React.FC<AdminGroupStudentPickerModalProps> = ({
  isOpen,
  students,
  classes,
  initialSelectedIds,
  membersMode = false,
  blockedMembers = {},
  onToggleBlockMember,
  onClose,
  onConfirm,
}) => {
  const [selectedSet, setSelectedSet] = useState<Set<string>>(new Set(initialSelectedIds));
  const [searchQuery, setSearchQuery] = useState('');
  const [contextStudent, setContextStudent] = useState<{
    student: StudentProfile;
    x: number;
    y: number;
  } | null>(null);

  const longPressTimerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const longPressTriggeredRef = useRef(false);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchStartRef.current = null;
  };

  useEffect(() => {
    if (isOpen) {
      setSelectedSet(new Set(initialSelectedIds));
      setSearchQuery('');
      setContextStudent(null);
    }
    return () => clearLongPress();
  }, [isOpen, initialSelectedIds]);

  const classMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of classes) map.set(c.id, c.name);
    return map;
  }, [classes]);

  const activeStudents = useMemo(
    () => students.filter((s) => s.status !== 'exited'),
    [students]
  );

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const matched = q
      ? activeStudents.filter(
          (s) =>
            s.full_name.toLowerCase().includes(q) ||
            s.user_code.toLowerCase().includes(q) ||
            `@${s.user_code.toLowerCase()}`.includes(q)
        )
      : activeStudents;

    if (!membersMode) {
      return [...matched].sort((a, b) => a.full_name.localeCompare(b.full_name));
    }

    // All Members mode: currently active group members appear at TOP with ✓, unselected below
    const initSet = new Set(initialSelectedIds);
    return [...matched].sort((a, b) => {
      const aIn = initSet.has(a.uid) ? 0 : 1;
      const bIn = initSet.has(b.uid) ? 0 : 1;
      if (aIn !== bIn) return aIn - bIn;
      return a.full_name.localeCompare(b.full_name);
    });
  }, [activeStudents, searchQuery, membersMode, initialSelectedIds]);

  if (!isOpen) return null;

  const allActiveSelected =
    activeStudents.length > 0 && activeStudents.every((s) => selectedSet.has(s.uid));

  const handleToggleSelectAll = () => {
    if (allActiveSelected) {
      setSelectedSet(new Set());
    } else {
      setSelectedSet(new Set(activeStudents.map((s) => s.uid)));
    }
  };

  const handleToggleOne = (uid: string) => {
    if (longPressTriggeredRef.current) {
      longPressTriggeredRef.current = false;
      return;
    }
    setSelectedSet((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  const openBlockPopover = (student: StudentProfile, rawX: number, rawY: number) => {
    if (!membersMode || !onToggleBlockMember) return;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
    const w = 160;
    const h = 48;
    const x = Math.max(12, Math.min(vw - w - 12, rawX - w / 2));
    const y = Math.max(68, Math.min(vh - h - 16, rawY - h - 8));
    setContextStudent({ student, x, y });
  };

  const handleRowTouchStart = (e: React.TouchEvent, student: StudentProfile) => {
    if (!membersMode || !onToggleBlockMember) return;
    clearLongPress();
    longPressTriggeredRef.current = false;
    const touch = e.touches[0];
    if (!touch) return;
    touchStartRef.current = { x: touch.clientX, y: touch.clientY };
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      openBlockPopover(student, rect.left + rect.width / 2, rect.top + 20);
      touchStartRef.current = null;
    }, 500);
  };

  const handleRowTouchMove = (e: React.TouchEvent) => {
    const start = touchStartRef.current;
    const touch = e.touches[0];
    if (!start || !touch) return;
    if (Math.abs(touch.clientX - start.x) > 10 || Math.abs(touch.clientY - start.y) > 10) {
      clearLongPress();
    }
  };

  const handleRowContextMenu = (e: React.MouseEvent, student: StudentProfile) => {
    if (!membersMode || !onToggleBlockMember) return;
    e.preventDefault();
    openBlockPopover(student, e.clientX, e.clientY);
  };

  const canDone = membersMode ? true : selectedSet.size >= 1;

  return (
    <div className="fixed inset-0 z-[60] bg-[#FFFFFF] dark:bg-[#0F0F0F] text-[#0F172A] dark:text-[#F1F1F1] flex flex-col animate-fade-in">
      {/* Top Bar: Left = Select All | Right = ✕ */}
      <header className="h-14 px-3 flex items-center justify-between border-b border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md shrink-0">
        <button
          type="button"
          onClick={handleToggleSelectAll}
          className="h-9 px-3 rounded-xl text-xs font-semibold bg-[#2563EB]/10 dark:bg-[#3B82F6]/15 text-[#2563EB] dark:text-[#3B82F6] active:scale-[0.97] transition"
        >
          {allActiveSelected ? 'Deselect All' : 'Select All'}
        </button>

        <span className="text-xs font-semibold tabular-nums text-[#64748B] dark:text-[#AAAAAA]">
          {selectedSet.size} selected
        </span>

        <button
          type="button"
          onClick={onClose}
          aria-label="Close student picker"
          className="w-10 h-10 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#181818]"
        >
          <X className="w-5 h-5" strokeWidth={1.75} />
        </button>
      </header>

      {/* Search Bar directly below top bar */}
      <div className="px-3 py-2.5 border-b border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#0F0F0F] shrink-0">
        <div className="max-w-3xl mx-auto relative">
          <Search
            className="w-4 h-4 text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            strokeWidth={1.75}
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by Name or @UserID"
            className="w-full h-11 pl-10 pr-3.5 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
          />
        </div>
        {membersMode && (
          <p className="max-w-3xl mx-auto text-[11px] text-[#64748B] dark:text-[#AAAAAA] mt-1.5 px-1">
            Tap to add/remove members · Long-press (or right-click) to Block or Unblock sending
          </p>
        )}
      </div>

      {/* Full-Width Student Rows */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto divide-y divide-gray-100 dark:divide-zinc-800/80">
          {filteredStudents.length === 0 ? (
            <div className="px-6 py-16 text-center text-sm text-[#64748B] dark:text-[#AAAAAA]">
              No matching students found.
            </div>
          ) : (
            filteredStudents.map((stu) => {
              const isSelected = selectedSet.has(stu.uid);
              const isMuted = Boolean(blockedMembers[stu.uid]);
              const clsName = classMap.get(stu.class_id) || stu.class_id;

              return (
                <button
                  key={stu.uid}
                  type="button"
                  onClick={() => handleToggleOne(stu.uid)}
                  onTouchStart={(e) => handleRowTouchStart(e, stu)}
                  onTouchMove={handleRowTouchMove}
                  onTouchEnd={clearLongPress}
                  onTouchCancel={clearLongPress}
                  onContextMenu={(e) => handleRowContextMenu(e, stu)}
                  className={`w-full px-4 py-3 flex items-center gap-3 text-left select-none transition-colors ${
                    isSelected
                      ? 'bg-[#2563EB]/[0.06] dark:bg-[#3B82F6]/[0.1]'
                      : 'hover:bg-[#F8F9FA] dark:hover:bg-[#181818]'
                  }`}
                >
                  {/* Selection Checkmark Circle */}
                  <span
                    className={`w-5 h-5 rounded-full border flex items-center justify-center shrink-0 transition ${
                      isSelected
                        ? 'bg-[#2563EB] border-[#2563EB] text-white'
                        : 'border-[#CBD5E1] dark:border-[#3F3F46]'
                    }`}
                  >
                    {isSelected && <Check className="w-3.5 h-3.5" strokeWidth={2.5} />}
                  </span>

                  {/* Avatar */}
                  <UserAvatarWithBadges
                    uid={stu.uid}
                    src={stu.avatar_url}
                    name={stu.full_name}
                    size="md"
                  />

                  {/* Bold Name + @UserID + optional Muted indicator */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] truncate">
                        {stu.full_name}
                      </span>
                      {isMuted && (
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-400 shrink-0">
                          Muted
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] tabular-nums truncate">
                      @{stu.user_code}
                    </p>
                  </div>

                  {/* Far-Right Class */}
                  <span className="text-xs font-medium text-[#64748B] dark:text-[#AAAAAA] shrink-0">
                    {clsName}
                  </span>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Bottom Bar: Solid Done button */}
      <div className="p-3 border-t border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] shrink-0">
        <div className="max-w-3xl mx-auto">
          <button
            type="button"
            disabled={!canDone}
            onClick={() => onConfirm(Array.from(selectedSet))}
            className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-white text-sm font-semibold active:scale-[0.98] transition"
          >
            Done
          </button>
        </div>
      </div>

      {/* Long-Press / Right-Click Block / Unblock Floating Popover */}
      {contextStudent && onToggleBlockMember && (
        <div
          className="fixed inset-0 z-[70]"
          onClick={() => setContextStudent(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setContextStudent(null);
          }}
        >
          <div
            style={{ left: `${contextStudent.x}px`, top: `${contextStudent.y}px` }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-[70] p-1.5 rounded-xl bg-[#FFFFFF] dark:bg-[#1E1E22] border border-[#E5E7EB] dark:border-[#323238] shadow-xl animate-scale-in"
          >
            {blockedMembers[contextStudent.student.uid] ? (
              <button
                type="button"
                onClick={() => {
                  const s = contextStudent.student;
                  setContextStudent(null);
                  void onToggleBlockMember(s, false);
                }}
                className="h-9 px-3.5 rounded-lg hover:bg-[#F8F9FA] dark:hover:bg-[#2A2A30] text-xs font-semibold text-[#10B981] inline-flex items-center gap-2 whitespace-nowrap"
              >
                <ShieldCheck className="w-4 h-4" strokeWidth={1.75} />
                <span>Unblock Sending</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  const s = contextStudent.student;
                  setContextStudent(null);
                  void onToggleBlockMember(s, true);
                }}
                className="h-9 px-3.5 rounded-lg hover:bg-amber-500/10 text-xs font-semibold text-amber-600 dark:text-amber-400 inline-flex items-center gap-2 whitespace-nowrap"
              >
                <Ban className="w-4 h-4" strokeWidth={1.75} />
                <span>Block Sending</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
