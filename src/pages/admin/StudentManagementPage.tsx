import React, { useEffect, useMemo, useState } from 'react';
import { Menu, Search, X } from 'lucide-react';
import type { ClassDoc, StudentProfile } from '../../types';
import { dataService } from '../../lib/dataService';
import { UserAvatarWithBadges } from '../../components/UserAvatarWithBadges';
import { instantCache } from '../../lib/instantCache';

interface StudentManagementPageProps {
  onOpenMenu: () => void;
}

function formatShortDate(ts: number | null): string {
  if (!ts) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: '2-digit',
  }).format(new Date(ts));
}

function formatFullDateTime(ts: number | null): string {
  if (!ts) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(ts));
}

export const StudentManagementPage: React.FC<StudentManagementPageProps> = ({
  onOpenMenu,
}) => {
  const [students, setStudents] = useState<StudentProfile[]>(() =>
    instantCache.getStudentsList()
  );
  const [classes, setClasses] = useState<ClassDoc[]>(() => instantCache.getClassesList());
  const [loading, setLoading] = useState<boolean>(
    () => instantCache.getStudentsList().length === 0
  );

  const [subTab, setSubTab] = useState<'active' | 'exit'>('active');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedClassFilter, setSelectedClassFilter] = useState<string>('all');

  // Bottom-sheet student drawer
  const [selectedStudent, setSelectedStudent] = useState<StudentProfile | null>(null);
  const [showFreezePicker, setShowFreezePicker] = useState(false);
  const [customFreezeDate, setCustomFreezeDate] = useState('');
  const [actionBusy, setActionBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void Promise.all([
      dataService.getAllStudentsForAdmin(),
      dataService.getClassesList(),
    ]).then(([studentList, classList]) => {
      if (!active) return;
      setStudents(studentList);
      setClasses(classList);
      instantCache.setStudentsList(studentList);
      instantCache.setClassesList(classList);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const classMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of classes) map.set(c.id, c.name);
    return map;
  }, [classes]);

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return students.filter((s) => {
      const inTab =
        subTab === 'active'
          ? s.status === 'active' || s.status === 'frozen'
          : s.status === 'exited';
      if (!inTab) return false;

      if (selectedClassFilter !== 'all' && s.class_id !== selectedClassFilter) {
        return false;
      }

      if (q) {
        const matchName = s.full_name.toLowerCase().includes(q);
        const matchCode = s.user_code.toLowerCase().includes(q);
        if (!matchName && !matchCode) return false;
      }

      return true;
    });
  }, [students, subTab, selectedClassFilter, searchQuery]);

  const openStudentSheet = (stu: StudentProfile) => {
    setSelectedStudent(stu);
    setShowFreezePicker(false);
    setCustomFreezeDate('');
  };

  const closeStudentSheet = () => {
    setSelectedStudent(null);
    setShowFreezePicker(false);
  };

  const handleFreezeForMs = async (msFromNow: number) => {
    if (!selectedStudent || actionBusy) return;
    const until = Date.now() + msFromNow;
    setActionBusy(true);
    try {
      await dataService.freezeStudent(selectedStudent.uid, until);
      setStudents((prev) =>
        prev.map((s) =>
          s.uid === selectedStudent.uid
            ? { ...s, status: 'frozen', frozen_until: until }
            : s
        )
      );
      closeStudentSheet();
    } finally {
      setActionBusy(false);
    }
  };

  const handleFreezeCustomDate = async () => {
    if (!selectedStudent || !customFreezeDate || actionBusy) return;
    const targetTs = new Date(`${customFreezeDate}T23:59:59`).getTime();
    if (Number.isNaN(targetTs) || targetTs <= Date.now()) return;
    setActionBusy(true);
    try {
      await dataService.freezeStudent(selectedStudent.uid, targetTs);
      setStudents((prev) =>
        prev.map((s) =>
          s.uid === selectedStudent.uid
            ? { ...s, status: 'frozen', frozen_until: targetTs }
            : s
        )
      );
      closeStudentSheet();
    } finally {
      setActionBusy(false);
    }
  };

  const handleUnfreeze = async () => {
    if (!selectedStudent || actionBusy) return;
    setActionBusy(true);
    try {
      await dataService.unfreezeStudent(selectedStudent.uid);
      setStudents((prev) =>
        prev.map((s) =>
          s.uid === selectedStudent.uid
            ? { ...s, status: 'active', frozen_until: null }
            : s
        )
      );
      closeStudentSheet();
    } finally {
      setActionBusy(false);
    }
  };

  const handleExit = async () => {
    if (!selectedStudent || actionBusy) return;
    const exitedAt = Date.now();
    setActionBusy(true);
    try {
      await dataService.exitStudent(selectedStudent.uid);
      setStudents((prev) =>
        prev.map((s) =>
          s.uid === selectedStudent.uid
            ? { ...s, status: 'exited', frozen_until: null, exited_at: exitedAt }
            : s
        )
      );
      closeStudentSheet();
    } finally {
      setActionBusy(false);
    }
  };

  const handleRecover = async () => {
    if (!selectedStudent || actionBusy) return;
    setActionBusy(true);
    try {
      await dataService.recoverStudent(selectedStudent.uid);
      setStudents((prev) =>
        prev.map((s) =>
          s.uid === selectedStudent.uid
            ? { ...s, status: 'active', exited_at: null }
            : s
        )
      );
      closeStudentSheet();
    } finally {
      setActionBusy(false);
    }
  };

  const tomorrowStr = new Date(Date.now() + 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  return (
    <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] pb-10">
      {/* Sticky 56px Header */}
      <header className="sticky top-0 z-20 bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <div className="h-14 px-3 md:px-6 flex items-center justify-between">
          <button
            type="button"
            onClick={onOpenMenu}
            aria-label="Open menu"
            className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all"
          >
            <Menu className="w-5 h-5" strokeWidth={1.75} />
          </button>

          <h1 className="text-[17px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate">
            Student Management
          </h1>

          <button
            type="button"
            onClick={() => {
              setSearchOpen((prev) => {
                if (prev) {
                  setSearchQuery('');
                  setSelectedClassFilter('all');
                }
                return !prev;
              });
            }}
            aria-label="Search students"
            className="w-10 h-10 -mr-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all"
          >
            {searchOpen ? (
              <X className="w-5 h-5" strokeWidth={1.75} />
            ) : (
              <Search className="w-5 h-5" strokeWidth={1.75} />
            )}
          </button>
        </div>

        {/* Slide-open Search Bar + Class Filter Chips */}
        {searchOpen && (
          <div className="px-4 pb-3 pt-1 max-w-3xl mx-auto space-y-2.5 animate-fade-in">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search by Name or User ID..."
              autoFocus
              className="w-full h-10 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] px-3.5 text-sm text-[#0F172A] dark:text-[#F1F1F1] placeholder:text-[#94A3B8] focus:outline-none focus:border-[#2563EB]"
            />

            <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
              <button
                type="button"
                onClick={() => setSelectedClassFilter('all')}
                className={`px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  selectedClassFilter === 'all'
                    ? 'bg-[#0F172A] text-white dark:bg-white dark:text-[#0F0F0F]'
                    : 'bg-[#F8F9FA] dark:bg-[#181818] text-[#64748B] dark:text-[#AAAAAA] border border-[#E5E7EB] dark:border-[#27272A]'
                }`}
              >
                All
              </button>
              {classes.map((cls) => (
                <button
                  key={cls.id}
                  type="button"
                  onClick={() => setSelectedClassFilter(cls.id)}
                  className={`px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                    selectedClassFilter === cls.id
                      ? 'bg-[#0F172A] text-white dark:bg-white dark:text-[#0F0F0F]'
                      : 'bg-[#F8F9FA] dark:bg-[#181818] text-[#64748B] dark:text-[#AAAAAA] border border-[#E5E7EB] dark:border-[#27272A]'
                  }`}
                >
                  {cls.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Sub-Navigation Tabs: Active | Exit */}
        <div className="grid grid-cols-2 max-w-3xl mx-auto">
          <button
            type="button"
            onClick={() => setSubTab('active')}
            className={`relative h-11 text-sm font-semibold transition-colors ${
              subTab === 'active'
                ? 'text-[#0F172A] dark:text-[#F1F1F1]'
                : 'text-[#64748B] dark:text-[#AAAAAA]'
            }`}
          >
            Active
            {subTab === 'active' && (
              <span className="absolute bottom-0 left-0 right-0 h-[2.5px] bg-[#2563EB] dark:bg-[#3B82F6]" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setSubTab('exit')}
            className={`relative h-11 text-sm font-semibold transition-colors ${
              subTab === 'exit'
                ? 'text-[#0F172A] dark:text-[#F1F1F1]'
                : 'text-[#64748B] dark:text-[#AAAAAA]'
            }`}
          >
            Exit
            {subTab === 'exit' && (
              <span className="absolute bottom-0 left-0 right-0 h-[2.5px] bg-[#2563EB] dark:bg-[#3B82F6]" />
            )}
          </button>
        </div>
      </header>

      {/* Borderless Full-Width Student Rows */}
      <div className="max-w-3xl mx-auto divide-y divide-gray-100 dark:divide-zinc-800/70">
        {loading ? (
          Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="px-4 py-3.5 flex items-center gap-3">
              <div className="w-10 h-10 rounded-full skeleton shrink-0" />
              <div className="flex-1 h-4 rounded skeleton" />
              <div className="w-16 h-3 rounded skeleton" />
            </div>
          ))
        ) : filteredStudents.length === 0 ? (
          <div className="px-6 py-16 text-center text-sm text-[#64748B] dark:text-[#AAAAAA]">
            No students found in {subTab === 'active' ? 'Active' : 'Exit'}.
          </div>
        ) : (
          filteredStudents.map((stu) => (
            <button
              key={stu.uid}
              type="button"
              onClick={() => openStudentSheet(stu)}
              className="w-full px-4 py-3.5 flex items-center gap-3 text-left hover:bg-[#F8F9FA] dark:hover:bg-[#181818] active:bg-[#F1F5F9] dark:active:bg-[#242424] transition-colors"
            >
              <UserAvatarWithBadges
                uid={stu.uid}
                src={stu.avatar_url}
                name={stu.full_name}
                size="md"
              />

              {/* Middle-Left: Name + subtle Frozen badge ONLY if frozen */}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F1F1] truncate">
                    {stu.full_name}
                  </span>
                  {stu.status === 'frozen' && (
                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-500/15 text-[#F59E0B] shrink-0">
                      Frozen
                    </span>
                  )}
                </div>
              </div>

              {/* Middle-Right: Compact Inline Progress Bar + % (Active tab ONLY — hidden in Exit tab) */}
              {subTab === 'active' && (
                <div className="flex items-center gap-2 shrink-0">
                  <div className="w-14 sm:w-20 h-1.5 rounded-full bg-gray-200 dark:bg-zinc-800 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#2563EB] dark:bg-[#3B82F6]"
                      style={{ width: `${Math.min(100, Math.max(0, stu.progress_score))}%` }}
                    />
                  </div>
                  <span className="text-xs font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1] w-8 text-right">
                    {stu.progress_score}%
                  </span>
                </div>
              )}

              {/* Far-Right: Join Date (Active) / Exit Date (Exit) */}
              <span className="text-xs tabular-nums text-[#64748B] dark:text-[#AAAAAA] whitespace-nowrap shrink-0 pl-1">
                {subTab === 'active'
                  ? formatShortDate(stu.joined_at)
                  : formatShortDate(stu.exited_at)}
              </span>
            </button>
          ))
        )}
      </div>

      {/* Bottom-Sheet Student Action Drawer (Mobile bottom sheet / Desktop modal) */}
      {selectedStudent && (
        <div
          className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/45 backdrop-blur-sm animate-fade-in"
          onClick={closeStudentSheet}
        >
          <div
            className="relative w-full md:max-w-[420px] rounded-t-3xl md:rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border-t md:border border-[#E5E7EB] dark:border-[#27272A] p-5 pb-7 md:pb-5 animate-slide-up md:animate-scale-in"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Mobile Drag Handle */}
            <div className="w-10 h-1 rounded-full bg-gray-300 dark:bg-zinc-700 mx-auto mb-3 md:hidden" />

            {/* Top-Right Close Button */}
            <button
              type="button"
              onClick={closeStudentSheet}
              aria-label="Close"
              className="absolute top-4 right-4 w-9 h-9 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
            >
              <X className="w-4 h-4" strokeWidth={2} />
            </button>

            {/* Centered Avatar + Vertically Stacked Profile Details */}
            <div className="flex flex-col items-center text-center pt-1">
              <UserAvatarWithBadges
                uid={selectedStudent.uid}
                src={selectedStudent.avatar_url}
                name={selectedStudent.full_name}
                size={64}
              />
              <h2 className="mt-3 text-lg font-bold text-[#0F172A] dark:text-[#F1F1F1]">
                {selectedStudent.full_name}
              </h2>
            </div>

            <div className="mt-5 space-y-2.5 text-sm divide-y divide-gray-100 dark:divide-zinc-800/70">
              <div className="flex items-center justify-between pt-1">
                <span className="text-[#64748B] dark:text-[#AAAAAA]">Class</span>
                <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
                  {classMap.get(selectedStudent.class_id) || selectedStudent.class_id}
                </span>
              </div>
              <div className="flex items-center justify-between pt-2.5">
                <span className="text-[#64748B] dark:text-[#AAAAAA]">Mobile Number</span>
                <span className="font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
                  +91 {selectedStudent.mobile_number}
                </span>
              </div>
              <div className="flex items-center justify-between pt-2.5">
                <span className="text-[#64748B] dark:text-[#AAAAAA]">Join Date</span>
                <span className="font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
                  {formatShortDate(selectedStudent.joined_at)}
                </span>
              </div>
              <div className="flex items-center justify-between pt-2.5">
                <span className="text-[#64748B] dark:text-[#AAAAAA]">User ID</span>
                <span className="font-semibold tabular-nums text-[#0F172A] dark:text-[#F1F1F1]">
                  {selectedStudent.user_code}
                </span>
              </div>
              <div className="flex items-center justify-between pt-2.5">
                <span className="text-[#64748B] dark:text-[#AAAAAA]">Email</span>
                <span className="font-medium text-[#0F172A] dark:text-[#F1F1F1] truncate max-w-[220px]">
                  {selectedStudent.email}
                </span>
              </div>
              <div className="flex items-center justify-between pt-2.5">
                <span className="text-[#64748B] dark:text-[#AAAAAA]">Status</span>
                <span
                  className={`font-semibold capitalize ${
                    selectedStudent.status === 'active'
                      ? 'text-[#10B981]'
                      : selectedStudent.status === 'frozen'
                        ? 'text-[#F59E0B]'
                        : 'text-[#EF4444]'
                  }`}
                >
                  {selectedStudent.status}
                  {selectedStudent.status === 'frozen' && selectedStudent.frozen_until
                    ? ` (until ${formatFullDateTime(selectedStudent.frozen_until)})`
                    : ''}
                </span>
              </div>
            </div>

            {/* Inline Quick Freeze Duration Picker */}
            {showFreezePicker && selectedStudent.status === 'active' && (
              <div className="mt-4 p-3.5 rounded-2xl bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] space-y-3 animate-fade-in">
                <p className="text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA]">
                  Select Freeze Duration
                </p>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleFreezeForMs(1 * 24 * 60 * 60 * 1000)}
                    className="h-9 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:border-[#F59E0B]"
                  >
                    1 Day
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleFreezeForMs(3 * 24 * 60 * 60 * 1000)}
                    className="h-9 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:border-[#F59E0B]"
                  >
                    3 Days
                  </button>
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleFreezeForMs(7 * 24 * 60 * 60 * 1000)}
                    className="h-9 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] text-xs font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:border-[#F59E0B]"
                  >
                    7 Days
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    min={tomorrowStr}
                    value={customFreezeDate}
                    onChange={(e) => setCustomFreezeDate(e.target.value)}
                    className="flex-1 h-9 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] px-3 text-xs tabular-nums text-[#0F172A] dark:text-[#F1F1F1]"
                  />
                  <button
                    type="button"
                    disabled={!customFreezeDate || actionBusy}
                    onClick={() => void handleFreezeCustomDate()}
                    className="h-9 px-3.5 rounded-xl bg-[#F59E0B] text-white text-xs font-semibold disabled:opacity-45"
                  >
                    Apply
                  </button>
                </div>
              </div>
            )}

            {/* Bottom Action Buttons */}
            {selectedStudent.status === 'exited' ? (
              <div className="grid grid-cols-2 gap-2.5 mt-6">
                <button
                  type="button"
                  onClick={closeStudentSheet}
                  className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] active:scale-[0.97] transition-all"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleRecover()}
                  className="h-11 rounded-xl bg-[#10B981] hover:bg-emerald-600 text-white text-sm font-semibold active:scale-[0.97] transition-all disabled:opacity-50"
                >
                  Recover
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2.5 mt-6">
                <button
                  type="button"
                  onClick={closeStudentSheet}
                  className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] active:scale-[0.97] transition-all"
                >
                  Cancel
                </button>

                {selectedStudent.status === 'frozen' ? (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleUnfreeze()}
                    className="h-11 rounded-xl bg-emerald-500/15 text-[#059669] dark:text-emerald-400 text-sm font-semibold active:scale-[0.97] transition-all disabled:opacity-50"
                  >
                    Unfreeze
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => setShowFreezePicker((p) => !p)}
                    className="h-11 rounded-xl bg-amber-500/15 text-[#D97706] dark:text-[#F59E0B] text-sm font-semibold active:scale-[0.97] transition-all disabled:opacity-50"
                  >
                    Freeze
                  </button>
                )}

                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={() => void handleExit()}
                  className="h-11 rounded-xl bg-[#EF4444] hover:bg-red-600 text-white text-sm font-semibold active:scale-[0.97] transition-all disabled:opacity-50"
                >
                  Exit
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
