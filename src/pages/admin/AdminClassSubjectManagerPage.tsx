import React, { useEffect, useRef, useState } from 'react';
import { Loader2, Menu, Pencil, Plus, Trash2, X } from 'lucide-react';
import type { ClassDoc, SubjectItem } from '../../types';
import { dataService } from '../../lib/dataService';

interface AdminClassSubjectManagerPageProps {
  onOpenMenu: () => void;
  onClassesChanged?: () => Promise<void> | void;
}

type ContextTarget =
  | { kind: 'class'; cls: ClassDoc; x: number; y: number }
  | { kind: 'subject'; cls: ClassDoc; subject: SubjectItem; x: number; y: number };

export const AdminClassSubjectManagerPage: React.FC<AdminClassSubjectManagerPageProps> = ({
  onOpenMenu,
  onClassesChanged,
}) => {
  const [classes, setClasses] = useState<ClassDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<string | null>(null);

  // Add Class / Add Subject popups
  const [addClassOpen, setAddClassOpen] = useState(false);
  const [addClassInput, setAddClassInput] = useState('');
  const [addSubjectForClass, setAddSubjectForClass] = useState<ClassDoc | null>(null);
  const [addSubjectInput, setAddSubjectInput] = useState('');

  // Floating Context Menu (Long-Press / Right-Click)
  const [contextTarget, setContextTarget] = useState<ContextTarget | null>(null);

  // Edit / Delete Confirm Modals
  const [editTarget, setEditTarget] = useState<
    | { kind: 'class'; cls: ClassDoc }
    | { kind: 'subject'; cls: ClassDoc; subject: SubjectItem }
    | null
  >(null);
  const [editNameInput, setEditNameInput] = useState('');

  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'class'; cls: ClassDoc }
    | { kind: 'subject'; cls: ClassDoc; subject: SubjectItem }
    | null
  >(null);

  const [busy, setBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // Long-press timer + 10px scroll-movement guard refs
  const longPressTimerRef = useRef<number | null>(null);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchStartPosRef.current = null;
  };

  useEffect(() => {
    return () => clearLongPress();
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 2400);
    return () => window.clearTimeout(t);
  }, [toast]);

  const loadClasses = async () => {
    setLoading(true);
    try {
      const list = await dataService.getClassesList();
      setClasses(list);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadClasses();
  }, []);

  const openContextAt = (
    target:
      | { kind: 'class'; cls: ClassDoc }
      | { kind: 'subject'; cls: ClassDoc; subject: SubjectItem },
    rawX: number,
    rawY: number
  ) => {
    const menuWidth = 176;
    const menuHeight = 52;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
    const clampedX = Math.max(12, Math.min(vw - menuWidth - 12, rawX - menuWidth / 2));
    const clampedY = Math.max(68, Math.min(vh - menuHeight - 16, rawY - menuHeight - 10));
    setContextTarget({ ...target, x: clampedX, y: clampedY });
  };

  const handleTouchStart = (
    e: React.TouchEvent,
    target:
      | { kind: 'class'; cls: ClassDoc }
      | { kind: 'subject'; cls: ClassDoc; subject: SubjectItem }
  ) => {
    clearLongPress();
    const touch = e.touches[0];
    if (!touch) return;
    const startX = touch.clientX;
    const startY = touch.clientY;
    touchStartPosRef.current = { x: startX, y: startY };

    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    longPressTimerRef.current = window.setTimeout(() => {
      openContextAt(target, rect.left + rect.width / 2, rect.top);
      touchStartPosRef.current = null;
    }, 500);
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    const start = touchStartPosRef.current;
    const touch = e.touches[0];
    if (!start || !touch) return;
    const dx = Math.abs(touch.clientX - start.x);
    const dy = Math.abs(touch.clientY - start.y);
    // 10px scroll-movement guard so horizontal scrolling never accidentally triggers long-press
    if (dx > 10 || dy > 10) {
      clearLongPress();
    }
  };

  const handleContextMenu = (
    e: React.MouseEvent,
    target:
      | { kind: 'class'; cls: ClassDoc }
      | { kind: 'subject'; cls: ClassDoc; subject: SubjectItem }
  ) => {
    e.preventDefault();
    openContextAt(target, e.clientX, e.clientY);
  };

  // --- CRUD Actions ---
  const handleAddClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const trimmed = addClassInput.trim();
    if (!trimmed) {
      setModalError('Please enter a class name.');
      return;
    }
    setBusy(true);
    setModalError(null);
    try {
      const created = await dataService.addClassLive(trimmed);
      setClasses((prev) => [...prev, created]);
      setAddClassInput('');
      setAddClassOpen(false);
      await onClassesChanged?.();
      setToast(`${created.name} added live`);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to add class.');
    } finally {
      setBusy(false);
    }
  };

  const handleAddSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !addSubjectForClass) return;
    const trimmed = addSubjectInput.trim();
    if (!trimmed) {
      setModalError('Please enter a subject name.');
      return;
    }
    setBusy(true);
    setModalError(null);
    try {
      const created = await dataService.addSubjectToClassesLive([addSubjectForClass.id], trimmed);
      const refreshed = await dataService.getClassesList();
      setClasses(refreshed);
      setAddSubjectInput('');
      setAddSubjectForClass(null);
      await onClassesChanged?.();
      setToast(`${created.name} added live`);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to add subject.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !editTarget) return;
    const trimmed = editNameInput.trim();
    if (!trimmed) {
      setModalError('Name cannot be empty.');
      return;
    }
    setBusy(true);
    setModalError(null);
    try {
      if (editTarget.kind === 'class') {
        const updated = await dataService.renameClassLive(editTarget.cls.id, trimmed);
        setClasses((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        setToast('Class updated');
      } else {
        const updated = await dataService.renameSubjectLive(
          editTarget.cls.id,
          editTarget.subject.id,
          trimmed
        );
        setClasses((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        setToast('Subject updated');
      }
      setEditTarget(null);
      await onClassesChanged?.();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to save changes.');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (busy || !deleteTarget) return;
    setBusy(true);
    setModalError(null);
    try {
      if (deleteTarget.kind === 'class') {
        await dataService.deleteClassLive(deleteTarget.cls.id);
        setClasses((prev) => prev.filter((c) => c.id !== deleteTarget.cls.id));
        setToast(`${deleteTarget.cls.name} deleted`);
      } else {
        const updated = await dataService.deleteSubjectLive(
          deleteTarget.cls.id,
          deleteTarget.subject.id
        );
        setClasses((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        setToast(`${deleteTarget.subject.name} deleted`);
      }
      setDeleteTarget(null);
      await onClassesChanged?.();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Failed to delete.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] text-[#0F172A] dark:text-[#F1F1F1]">
      {/* Sticky 56px Frosted Header */}
      <header className="sticky top-0 z-30 h-14 px-3 flex items-center justify-between bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="Open menu"
          className="w-10 h-10 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#181818] active:scale-[0.97] transition"
        >
          <Menu className="w-5 h-5" strokeWidth={1.75} />
        </button>
        <h1 className="text-[16px] font-bold tracking-tight">Class &amp; Subject Manager</h1>
        <div className="w-10" />
      </header>

      {/* Matrix-Row Layout: Sticky Left Classes + Horizontal Scrollable Subject Strip */}
      <main className="px-3 py-4 space-y-3 max-w-5xl mx-auto pb-16">
        {loading ? (
          <div className="space-y-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-3">
                <div className="w-[96px] h-11 rounded-xl skeleton shrink-0" />
                <div className="flex-1 flex items-center gap-2.5 overflow-hidden">
                  <div className="w-20 h-10 rounded-xl skeleton shrink-0" />
                  <div className="w-24 h-10 rounded-xl skeleton shrink-0" />
                  <div className="w-20 h-10 rounded-xl skeleton shrink-0" />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <>
            {classes.map((cls) => (
              <div key={cls.id} className="flex items-center gap-3">
                {/* Left Sticky Class Chip */}
                <div
                  role="button"
                  tabIndex={0}
                  onTouchStart={(e) => handleTouchStart(e, { kind: 'class', cls })}
                  onTouchMove={handleTouchMove}
                  onTouchEnd={clearLongPress}
                  onTouchCancel={clearLongPress}
                  onContextMenu={(e) => handleContextMenu(e, { kind: 'class', cls })}
                  className="sticky left-0 z-10 min-w-[92px] h-11 px-3.5 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#181818] font-bold text-sm flex items-center justify-center shadow-sm select-none shrink-0 cursor-pointer active:scale-[0.97] transition"
                >
                  <span className="truncate max-w-[116px]">{cls.name}</span>
                </div>

                {/* Right Horizontal Scrollable Subject Strip */}
                <div className="flex-1 flex items-center gap-2.5 overflow-x-auto no-scrollbar py-1">
                  {cls.subjects.map((subject) => {
                    const isActiveToday = Boolean(subject.today_class_status);
                    return (
                      <div
                        key={subject.id}
                        role="button"
                        tabIndex={0}
                        onTouchStart={(e) =>
                          handleTouchStart(e, { kind: 'subject', cls, subject })
                        }
                        onTouchMove={handleTouchMove}
                        onTouchEnd={clearLongPress}
                        onTouchCancel={clearLongPress}
                        onContextMenu={(e) =>
                          handleContextMenu(e, { kind: 'subject', cls, subject })
                        }
                        className={`h-10 px-3.5 rounded-xl border text-sm whitespace-nowrap flex items-center justify-center select-none shrink-0 cursor-pointer active:scale-[0.97] transition ${
                          isActiveToday
                            ? 'bg-blue-600/15 dark:bg-blue-500/20 border-blue-500/60 text-blue-600 dark:text-blue-400 font-semibold'
                            : 'bg-[#F8F9FA]/70 dark:bg-[#181818]/60 border-[#E5E7EB]/70 dark:border-[#27272A] text-[#64748B]/65 dark:text-[#AAAAAA]/55 font-medium'
                        }`}
                      >
                        {subject.name}
                      </div>
                    );
                  })}

                  {/* End-of-Row + Add Subject Button */}
                  <button
                    type="button"
                    aria-label={`Add subject to ${cls.name}`}
                    onClick={() => {
                      setAddSubjectForClass(cls);
                      setAddSubjectInput('');
                      setModalError(null);
                    }}
                    className="w-10 h-10 rounded-xl border border-dashed border-[#CBD5E1] dark:border-[#3F3F46] text-[#64748B] dark:text-[#AAAAAA] hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:border-[#3B82F6] dark:hover:text-[#3B82F6] flex items-center justify-center shrink-0 active:scale-[0.95] transition"
                  >
                    <Plus className="w-4 h-4" strokeWidth={2} />
                  </button>
                </div>
              </div>
            ))}

            {/* Bottom of Left Class Column + Add Class Button */}
            <div className="pt-1">
              <button
                type="button"
                onClick={() => {
                  setAddClassInput('');
                  setModalError(null);
                  setAddClassOpen(true);
                }}
                className="min-w-[92px] h-11 px-3.5 rounded-xl border border-dashed border-[#CBD5E1] dark:border-[#3F3F46] text-[#0F172A] dark:text-[#F1F1F1] hover:border-[#2563EB] hover:text-[#2563EB] dark:hover:border-[#3B82F6] dark:hover:text-[#3B82F6] flex items-center justify-center gap-1.5 text-sm font-semibold active:scale-[0.97] transition"
              >
                <Plus className="w-4 h-4" strokeWidth={2} />
                <span>Class</span>
              </button>
            </div>
          </>
        )}

        {/* Subtle Footer Hint */}
        <p className="pt-6 text-center text-xs text-[#64748B] dark:text-[#AAAAAA]">
          Long-press (or right-click) any Class or Subject to Edit or Delete
        </p>
      </main>

      {/* ================================================================= */}
      {/* FLOATING CONTEXT ACTION POPOVER (EDIT | DELETE)                   */}
      {/* ================================================================= */}
      {contextTarget && (
        <div
          className="fixed inset-0 z-50"
          onClick={() => setContextTarget(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setContextTarget(null);
          }}
        >
          <div
            style={{ left: `${contextTarget.x}px`, top: `${contextTarget.y}px` }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-50 flex items-center gap-1.5 p-1.5 rounded-xl bg-[#FFFFFF] dark:bg-[#1E1E22] border border-[#E5E7EB] dark:border-[#323238] shadow-xl animate-scale-in"
          >
            <button
              type="button"
              onClick={() => {
                const t = contextTarget;
                setContextTarget(null);
                setModalError(null);
                if (t.kind === 'class') {
                  setEditTarget({ kind: 'class', cls: t.cls });
                  setEditNameInput(t.cls.name);
                } else {
                  setEditTarget({ kind: 'subject', cls: t.cls, subject: t.subject });
                  setEditNameInput(t.subject.name);
                }
              }}
              className="h-9 px-3 rounded-lg hover:bg-[#F8F9FA] dark:hover:bg-[#2A2A30] text-xs font-semibold inline-flex items-center gap-1.5 text-[#0F172A] dark:text-[#F1F1F1] active:scale-[0.96] transition"
            >
              <Pencil className="w-3.5 h-3.5 text-[#2563EB] dark:text-[#3B82F6]" strokeWidth={1.75} />
              <span>Edit</span>
            </button>
            <div className="w-px h-5 bg-[#E5E7EB] dark:bg-[#323238]" />
            <button
              type="button"
              onClick={() => {
                const t = contextTarget;
                setContextTarget(null);
                setModalError(null);
                if (t.kind === 'class') {
                  setDeleteTarget({ kind: 'class', cls: t.cls });
                } else {
                  setDeleteTarget({ kind: 'subject', cls: t.cls, subject: t.subject });
                }
              }}
              className="h-9 px-3 rounded-lg hover:bg-red-500/10 text-xs font-semibold inline-flex items-center gap-1.5 text-[#EF4444] active:scale-[0.96] transition"
            >
              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>Delete</span>
            </button>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* ADD CLASS POPUP                                                   */}
      {/* ================================================================= */}
      {addClassOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !busy && setAddClassOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[360px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4 animate-scale-in"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">Add Class</h2>
              <button
                type="button"
                disabled={busy}
                onClick={() => setAddClassOpen(false)}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <form onSubmit={handleAddClass} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5">
                  Class Name
                </label>
                <input
                  type="text"
                  autoFocus
                  maxLength={60}
                  value={addClassInput}
                  onChange={(e) => {
                    setAddClassInput(e.target.value);
                    setModalError(null);
                  }}
                  placeholder="e.g., Class 11"
                  className="w-full h-11 px-3.5 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                />
              </div>

              {modalError && <p className="text-xs font-medium text-[#EF4444]">{modalError}</p>}

              <button
                type="submit"
                disabled={busy || !addClassInput.trim()}
                className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Save</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* ADD SUBJECT POPUP                                                 */}
      {/* ================================================================= */}
      {addSubjectForClass && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !busy && setAddSubjectForClass(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[360px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4 animate-scale-in"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold">Add Subject</h2>
                <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-0.5">
                  {addSubjectForClass.name}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => setAddSubjectForClass(null)}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <form onSubmit={handleAddSubject} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5">
                  Subject Name
                </label>
                <input
                  type="text"
                  autoFocus
                  maxLength={60}
                  value={addSubjectInput}
                  onChange={(e) => {
                    setAddSubjectInput(e.target.value);
                    setModalError(null);
                  }}
                  placeholder="e.g., Physics"
                  className="w-full h-11 px-3.5 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                />
              </div>

              {modalError && <p className="text-xs font-medium text-[#EF4444]">{modalError}</p>}

              <button
                type="submit"
                disabled={busy || !addSubjectInput.trim()}
                className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Save</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* RENAME (EDIT) POPUP                                               */}
      {/* ================================================================= */}
      {editTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !busy && setEditTarget(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[360px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4 animate-scale-in"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold">
                {editTarget.kind === 'class' ? 'Edit Class' : 'Edit Subject'}
              </h2>
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditTarget(null)}
                aria-label="Close"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
              >
                <X className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-3.5">
              <div>
                <label className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5">
                  {editTarget.kind === 'class' ? 'Class Name' : 'Subject Name'}
                </label>
                <input
                  type="text"
                  autoFocus
                  maxLength={60}
                  value={editNameInput}
                  onChange={(e) => {
                    setEditNameInput(e.target.value);
                    setModalError(null);
                  }}
                  className="w-full h-11 px-3.5 rounded-xl text-sm bg-[#F8F9FA] dark:bg-[#0F0F0F] border border-[#E5E7EB] dark:border-[#27272A] focus:outline-none focus:border-[#2563EB] dark:focus:border-[#3B82F6]"
                />
              </div>

              {modalError && <p className="text-xs font-medium text-[#EF4444]">{modalError}</p>}

              <button
                type="submit"
                disabled={busy || !editNameInput.trim()}
                className="w-full h-11 rounded-xl bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Save</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ================================================================= */}
      {/* DELETE SAFETY CONFIRM POPUP                                       */}
      {/* ================================================================= */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => !busy && setDeleteTarget(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[350px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 space-y-4 animate-scale-in"
          >
            <div>
              <h3 className="text-base font-bold">
                Delete {deleteTarget.kind === 'class' ? deleteTarget.cls.name : deleteTarget.subject.name}?
              </h3>
              <p className="text-xs text-[#64748B] dark:text-[#AAAAAA] mt-1.5 leading-relaxed">
                Delete{' '}
                {deleteTarget.kind === 'class' ? deleteTarget.cls.name : deleteTarget.subject.name}{' '}
                permanently from database and live website?
              </p>
            </div>

            {modalError && <p className="text-xs font-medium text-[#EF4444]">{modalError}</p>}

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => setDeleteTarget(null)}
                className="h-10 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] text-sm font-semibold active:scale-[0.97] transition"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleConfirmDelete}
                className="h-10 rounded-xl bg-[#EF4444] hover:bg-red-600 text-white text-sm font-semibold flex items-center justify-center gap-1.5 active:scale-[0.97] transition"
              >
                {busy && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Floating Toast */}
      {toast && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl bg-[#0F172A] dark:bg-[#F1F1F1] text-white dark:text-[#0F172A] text-xs font-semibold shadow-lg">
          {toast}
        </div>
      )}
    </div>
  );
};
