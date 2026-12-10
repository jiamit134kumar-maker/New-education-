import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, SlidersHorizontal, X } from 'lucide-react';
import type { ClassDoc, DownloadedNoteRecord } from '../../types';
import { offlineDb } from '../../lib/offlineDb';
import { CustomSelect } from '../../components/CustomSelect';

interface HistoryPageProps {
  siteName: string;
  reloadTrigger?: number;
  onOpenNote: (record: DownloadedNoteRecord) => void;
}

interface HistoryFilters {
  classId: string;
  subjectId: string;
  date: string;
}

const EMPTY_FILTERS: HistoryFilters = {
  classId: 'all',
  subjectId: 'all',
  date: '',
};

function formatClassFallback(classId: string): string {
  const cleaned = classId.replace(/[_-]+/g, ' ').trim();
  return cleaned.replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatCompactDate(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00`);
  if (Number.isNaN(d.getTime())) return ymd;
  return new Intl.DateTimeFormat('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

export const HistoryPage: React.FC<HistoryPageProps> = ({
  siteName,
  reloadTrigger = 0,
  onOpenNote,
}) => {
  const [notes, setNotes] = useState<DownloadedNoteRecord[]>([]);
  const [classNameMap, setClassNameMap] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);

  const [appliedFilters, setAppliedFilters] = useState<HistoryFilters>(EMPTY_FILTERS);
  const [draftFilters, setDraftFilters] = useState<HistoryFilters>(EMPTY_FILTERS);
  const [filterOpen, setFilterOpen] = useState(false);

  // 100% Offline load from IndexedDB (0 Firestore reads)
  useEffect(() => {
    let active = true;

    const loadOfflineHistory = async () => {
      const [downloaded, cachedClasses] = await Promise.all([
        offlineDb.getDownloadedNotes(),
        offlineDb.getCachedClasses(),
      ]);
      if (!active) return;

      const map: Record<string, string> = {};
      cachedClasses.forEach((cls: ClassDoc) => {
        map[cls.id] = cls.name;
      });

      setClassNameMap(map);
      setNotes(downloaded);
      setLoading(false);
    };

    void loadOfflineHistory();
    return () => {
      active = false;
    };
  }, [reloadTrigger]);

  // Distinct Classes strictly from the student's own saved IndexedDB notes
  const savedClasses = useMemo(() => {
    const seen = new Map<string, string>();
    for (const item of notes) {
      if (!seen.has(item.class_id)) {
        seen.set(item.class_id, classNameMap[item.class_id] || formatClassFallback(item.class_id));
      }
    }
    return Array.from(seen.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }, [notes, classNameMap]);

  // Dynamic Subjects strictly for the selected draft Class (from saved IndexedDB notes)
  const availableSubjectsForDraftClass = useMemo(() => {
    const seen = new Map<string, string>();
    for (const item of notes) {
      if (draftFilters.classId !== 'all' && item.class_id !== draftFilters.classId) {
        continue;
      }
      if (!seen.has(item.subject_id)) {
        seen.set(item.subject_id, item.subject_name);
      }
    }
    return Array.from(seen.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [notes, draftFilters.classId]);

  const filteredNotes = useMemo(() => {
    return notes.filter((item) => {
      if (appliedFilters.classId !== 'all' && item.class_id !== appliedFilters.classId) {
        return false;
      }
      if (appliedFilters.subjectId !== 'all' && item.subject_id !== appliedFilters.subjectId) {
        return false;
      }
      if (appliedFilters.date && item.date !== appliedFilters.date) {
        return false;
      }
      return true;
    });
  }, [notes, appliedFilters]);

  const hasActiveFilters =
    appliedFilters.classId !== 'all' ||
    appliedFilters.subjectId !== 'all' ||
    Boolean(appliedFilters.date);

  const openFilterModal = () => {
    setDraftFilters(appliedFilters);
    setFilterOpen(true);
  };

  const handleDraftClassChange = (nextClassId: string) => {
    // Check if current draft subject exists in the new class
    const subjectStillValid =
      draftFilters.subjectId === 'all' ||
      notes.some(
        (n) =>
          (nextClassId === 'all' || n.class_id === nextClassId) &&
          n.subject_id === draftFilters.subjectId
      );
    setDraftFilters((prev) => ({
      ...prev,
      classId: nextClassId,
      subjectId: subjectStillValid ? prev.subjectId : 'all',
    }));
  };

  const handleApplyFilter = (e: React.FormEvent) => {
    e.preventDefault();
    setAppliedFilters(draftFilters);
    setFilterOpen(false);
  };

  const handleResetFilter = () => {
    setDraftFilters(EMPTY_FILTERS);
    setAppliedFilters(EMPTY_FILTERS);
    setFilterOpen(false);
  };

  useEffect(() => {
    if (!filterOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilterOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [filterOpen]);

  return (
    <div className="min-h-screen pb-24 md:pb-10 bg-[#FFFFFF] dark:bg-[#0F0F0F]">
      {/* Sticky 56px Frosted Header */}
      <header className="sticky top-0 z-20 h-14 px-4 md:px-6 bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-between gap-3">
        <span className="md:hidden text-[17px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate">
          {siteName}
        </span>
        <span className="hidden md:block text-[17px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1]">
          History
        </span>

        <button
          type="button"
          onClick={openFilterModal}
          className={`h-9 px-3.5 rounded-xl border text-[13px] font-semibold flex items-center gap-1.5 active:scale-[0.97] transition-all ${
            hasActiveFilters
              ? 'bg-blue-50 dark:bg-blue-950/40 border-[#2563EB]/40 text-[#2563EB] dark:text-[#3B82F6]'
              : 'bg-[#F8F9FA] dark:bg-[#181818] border-[#E5E7EB] dark:border-[#27272A] text-[#0F172A] dark:text-[#F1F1F1] hover:bg-gray-100 dark:hover:bg-[#242424]'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" strokeWidth={1.85} />
          <span>Filter</span>
          {hasActiveFilters && (
            <span className="w-1.5 h-1.5 rounded-full bg-[#2563EB] dark:bg-[#3B82F6]" />
          )}
        </button>
      </header>

      {/* Main Content */}
      <div className="max-w-3xl mx-auto">
        {loading ? (
          <div className="divide-y divide-[#E5E7EB] dark:divide-[#27272A] px-4 md:px-6">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="h-14 flex items-center justify-between gap-3">
                <div className="h-3.5 w-20 rounded skeleton-shimmer" />
                <div className="h-3.5 flex-1 max-w-[200px] rounded skeleton-shimmer" />
                <div className="h-3.5 w-20 rounded skeleton-shimmer" />
              </div>
            ))}
          </div>
        ) : filteredNotes.length === 0 ? (
          <div className="px-6 py-20 text-center flex flex-col items-center">
            <div className="w-12 h-12 rounded-2xl bg-[#F8F9FA] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] mb-3.5">
              <BookOpen className="w-5 h-5" strokeWidth={1.75} />
            </div>
            <p className="text-[15px] font-semibold text-[#0F172A] dark:text-[#F1F1F1]">
              {notes.length === 0 ? 'No saved notes yet' : 'No matching notes found'}
            </p>
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#AAAAAA] max-w-xs">
              {notes.length === 0
                ? 'Notes you download from any subject appear here for instant offline reading.'
                : 'Try adjusting or resetting your selected filters.'}
            </p>
            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilter}
                className="mt-4 h-9 px-4 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-xs font-semibold active:scale-[0.98] transition-all"
              >
                Reset
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-[#E5E7EB] dark:divide-[#27272A]">
            {filteredNotes.map((rec) => (
              <button
                key={rec.id}
                type="button"
                onClick={() => onOpenNote(rec)}
                className="w-full min-h-[56px] px-4 md:px-6 py-3.5 flex items-center gap-3 text-left hover:bg-[#F8F9FA] dark:hover:bg-[#181818] active:bg-gray-100 dark:active:bg-[#202020] transition-colors"
              >
                <span className="shrink-0 w-[86px] sm:w-[120px] text-[13px] font-semibold text-[#2563EB] dark:text-[#3B82F6] truncate">
                  {rec.subject_name}
                </span>

                <span className="w-px h-3.5 bg-[#E5E7EB] dark:bg-[#27272A] shrink-0" />

                <span className="flex-1 min-w-0 text-[14px] font-medium text-[#0F172A] dark:text-[#F1F1F1] font-hindi truncate">
                  {rec.topic_name}
                </span>

                <span className="shrink-0 text-[12px] font-medium text-[#64748B] dark:text-[#AAAAAA] tabular-nums">
                  {formatCompactDate(rec.date)}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Filter Popup Modal */}
      {filterOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => setFilterOpen(false)}
        >
          <form
            onSubmit={handleApplyFilter}
            role="dialog"
            aria-modal="true"
            aria-labelledby="history-filter-title"
            className="w-full max-w-sm rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h2
                id="history-filter-title"
                className="text-[16px] font-bold text-[#0F172A] dark:text-[#F1F1F1]"
              >
                Filter History
              </h2>
              <button
                type="button"
                onClick={() => setFilterOpen(false)}
                aria-label="Close filter"
                className="w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] transition-colors"
              >
                <X className="w-4 h-4" strokeWidth={1.85} />
              </button>
            </div>

            <div className="space-y-4">
              {/* Class (strictly from student's own saved IndexedDB classes) */}
              <div>
                <label
                  htmlFor="history-filter-class"
                  className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                >
                  Class
                </label>
                <CustomSelect
                  id="history-filter-class"
                  title="Filter by Class"
                  value={draftFilters.classId}
                  onChange={(val) => handleDraftClassChange(val)}
                  options={[
                    { value: 'all', label: 'All Classes' },
                    ...savedClasses.map((cls) => ({ value: cls.id, label: cls.name })),
                  ]}
                />
              </div>

              {/* Subject (dynamically filtered for selected Class) */}
              <div>
                <label
                  htmlFor="history-filter-subject"
                  className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                >
                  Subject
                </label>
                <CustomSelect
                  id="history-filter-subject"
                  title="Filter by Subject"
                  value={draftFilters.subjectId}
                  onChange={(val) =>
                    setDraftFilters((prev) => ({ ...prev, subjectId: val }))
                  }
                  options={[
                    { value: 'all', label: 'All Subjects' },
                    ...availableSubjectsForDraftClass.map((subj) => ({
                      value: subj.id,
                      label: subj.name,
                    })),
                  ]}
                />
              </div>

              {/* Date */}
              <div>
                <label
                  htmlFor="history-filter-date"
                  className="block text-xs font-semibold text-[#64748B] dark:text-[#AAAAAA] mb-1.5"
                >
                  Date
                </label>
                <input
                  id="history-filter-date"
                  type="date"
                  value={draftFilters.date}
                  onChange={(e) =>
                    setDraftFilters((prev) => ({ ...prev, date: e.target.value }))
                  }
                  className="w-full h-11 px-3 rounded-xl bg-[#F8F9FA] dark:bg-[#121212] border border-[#E5E7EB] dark:border-[#27272A] text-sm font-medium text-[#0F172A] dark:text-[#F1F1F1] tabular-nums focus:outline-none focus:border-[#2563EB]"
                />
              </div>
            </div>

            <div className="mt-6 flex items-center gap-2.5">
              <button
                type="button"
                onClick={handleResetFilter}
                className="flex-1 h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-gray-200/70 dark:hover:bg-[#2E2E2E] active:scale-[0.98] transition-all"
              >
                Reset
              </button>
              <button
                type="submit"
                className="flex-1 h-11 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-semibold active:scale-[0.98] transition-all"
              >
                Filter
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
