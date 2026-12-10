import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  Download,
  Loader2,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import type { NotePayload } from '../../types';
import { exportNoteToPdf } from '../../lib/pdfExport';
import {
  cleanupNotePrewarmOnExit,
  prewarmNoteInBackground,
} from '../../lib/notePrewarmCache';
import { NoteBlocksView } from '../../components/NoteBlockRenderer';
import { MathText } from '../../components/MathText';
import { useAdminUploadQueue } from './AdminUploadQueueContext';

interface AdminNotesAnalyzerPageProps {
  entryId: string;
  onBack: () => void;
}

const NotebookBody: React.FC<{
  note: NotePayload;
  subjectName: string;
  date: string;
}> = ({ note, subjectName, date }) => {
  useEffect(() => {
    void prewarmNoteInBackground(note, subjectName);
    return () => {
      void cleanupNotePrewarmOnExit(note.id);
    };
  }, [note, subjectName]);

  return (
    <article className="max-w-2xl mx-auto px-5 md:px-8 py-6 font-hindi space-y-5 text-[16px] text-[#1E293B] dark:text-[#E5E7EB] notebook-copy-page">
      <div className="pb-2.5 border-b border-[#E5E7EB] dark:border-[#27272A]">
        <h2 className="text-[1.3em] font-bold text-[#0F172A] dark:text-[#FFFFFF] leading-snug">
          <MathText text={note.topic_name} />
        </h2>
        <p className="font-sans text-xs font-medium text-[#64748B] dark:text-[#AAAAAA] mt-1 tabular-nums">
          {subjectName} · {date}
        </p>
      </div>

      <NoteBlocksView
        blocks={note.blocks}
        rawFlatText={note.raw_flat_text}
        noteId={note.id}
        noteTopic={note.topic_name}
        subjectName={subjectName}
      />
    </article>
  );
};

export const AdminNotesAnalyzerPage: React.FC<AdminNotesAnalyzerPageProps> = ({
  entryId,
  onBack,
}) => {
  const {
    siteName,
    getEntryById,
    startRegenerateNote,
    approveRegeneratedNote,
    discardRegeneratedNote,
    deleteUploadEntry,
  } = useAdminUploadQueue();

  const entry = getEntryById(entryId);

  const [regenOverlayDismissed, setRegenOverlayDismissed] = useState(false);
  const [approving, setApproving] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Reset dismissed state whenever regeneration stops
  useEffect(() => {
    if (entry?.regen_status !== 'generating') {
      setRegenOverlayDismissed(false);
    }
  }, [entry?.regen_status]);

  if (!entry || !entry.note) {
    return (
      <div className="min-h-screen bg-[#FFFFFF] dark:bg-[#0F0F0F] flex flex-col">
        <header className="sticky top-0 z-20 h-14 px-3 md:px-6 flex items-center justify-between bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to Upload Page"
            className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424]"
          >
            <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
          </button>
          <h1 className="text-[16px] font-bold text-[#0F172A] dark:text-[#F1F1F1]">Notes</h1>
          <div className="w-10" />
        </header>
        <div className="flex-1 flex items-center justify-center p-6 text-sm text-[#64748B] dark:text-[#AAAAAA]">
          Note not available.
        </div>
      </div>
    );
  }

  const isRegenerating = entry.regen_status === 'generating';
  const candidateMeaningfulBlocks = Array.isArray(entry.regen_candidate_note?.blocks)
    ? entry.regen_candidate_note!.blocks.filter((b) => {
        if (!b) return false;
        if (b.type === 'heading') return Boolean(b.text?.trim());
        if (b.type === 'paragraph' || b.type === 'definition' || b.type === 'exam_important') {
          return Array.isArray(b.segments) && b.segments.some((s) => s.text?.trim().length >= 4);
        }
        if (b.type === 'bullets' || b.type === 'revision') {
          return Array.isArray(b.items) && b.items.length > 0;
        }
        if (b.type === 'formula') {
          return (b.entries && b.entries.length > 0) || (b.lines && b.lines.length > 0);
        }
        if (b.type === 'example') {
          return Boolean(b.question || b.steps?.length || b.segments?.length || b.items?.length);
        }
        return true;
      }).length
    : 0;
  const hasInvalidCandidateStub =
    entry.regen_status === 'preview' && candidateMeaningfulBlocks < 3;
  const isApprovalPreview =
    entry.regen_status === 'preview' &&
    Boolean(entry.regen_candidate_note) &&
    candidateMeaningfulBlocks >= 3;
  const showRegenErrorBanner = entry.regen_status === 'error' || hasInvalidCandidateStub;
  const displayedNote = isApprovalPreview
    ? entry.regen_candidate_note!
    : entry.note;

  const handleStartRegenerate = () => {
    setRegenOverlayDismissed(false);
    startRegenerateNote(entry.id);
  };

  const handleApprove = async () => {
    if (approving) return;
    setApproving(true);
    try {
      await approveRegeneratedNote(entry.id);
    } finally {
      setApproving(false);
    }
  };

  const handleDownloadPdf = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      await exportNoteToPdf(siteName, entry.subject_name, entry.date, displayedNote);
      setDownloaded(true);
      window.setTimeout(() => setDownloaded(false), 2000);
    } finally {
      setDownloading(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    try {
      await deleteUploadEntry(entry.id);
      setConfirmDeleteOpen(false);
      onBack();
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="min-h-screen notebook-paper pb-28 relative">
      {/* Top 56px Sticky Frosted Header */}
      <header className="sticky top-0 z-20 h-14 px-3 md:px-6 flex items-center justify-between gap-2 bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to Upload Page"
          className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all shrink-0"
        >
          <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
        </button>

        <h1 className="text-[16px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate font-hindi">
          {displayedNote.topic_name}
        </h1>

        <div className="w-10 shrink-0" />
      </header>

      {/* Subtle top strip if regenerating in background after dismissing overlay */}
      {isRegenerating && regenOverlayDismissed && (
        <div className="max-w-2xl mx-auto px-4 pt-3">
          <div className="rounded-xl px-3.5 py-2.5 bg-blue-500/10 border border-blue-500/25 flex items-center justify-between gap-2 text-xs font-semibold text-[#2563EB] dark:text-[#3B82F6]">
            <div className="flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={2} />
              <span>Generating new version in background...</span>
            </div>
            <button
              type="button"
              onClick={() => setRegenOverlayDismissed(false)}
              className="underline"
            >
              View
            </button>
          </div>
        </div>
      )}

      {/* Subtle status strip when viewing regenerated candidate before Approval */}
      {isApprovalPreview && (
        <div className="max-w-2xl mx-auto px-4 pt-3">
          <div className="rounded-xl px-3.5 py-2.5 bg-emerald-500/10 border border-emerald-500/25 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
            Previewing newly generated note — tap Approve to publish live to students, or Discard to keep the previous version.
          </div>
        </div>
      )}

      {/* Regeneration error banner (blocks Approve on failed or < 3-block stub results) */}
      {showRegenErrorBanner && (
        <div className="max-w-2xl mx-auto px-4 pt-3">
          <div className="rounded-xl px-3.5 py-2.5 bg-rose-500/10 border border-rose-500/30 flex items-center justify-between gap-2.5 text-xs font-semibold text-rose-600 dark:text-rose-400">
            <span className="flex items-center gap-1.5 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
              <span className="leading-snug">
                {entry.regen_error ||
                  'Regeneration returned incomplete notes (< 3 sections). Previous live note kept safe.'}
              </span>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleStartRegenerate}
                className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[11px] font-semibold active:scale-95 transition-all"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => discardRegeneratedNote(entry.id)}
                className="px-2.5 py-1 rounded-lg border border-rose-500/35 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 text-[11px] font-semibold active:scale-95 transition-all"
              >
                Discard
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Hindi Copy / Notebook Content Body */}
      <NotebookBody
        note={displayedNote}
        subjectName={entry.subject_name}
        date={entry.date}
      />

      {/* Bottom Floating Toolbox OR Approval Bar */}
      {isApprovalPreview ? (
        <div className="fixed bottom-4 left-4 right-4 md:bottom-6 z-20 max-w-lg mx-auto">
          <div className="p-2 rounded-2xl bg-[#FFFFFF]/95 dark:bg-[#181818]/95 backdrop-blur-md border border-[#E5E7EB] dark:border-[#27272A] shadow-lg grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={approving}
              onClick={() => discardRegeneratedNote(entry.id)}
              className="h-11 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-gray-200/70 dark:hover:bg-[#2E2E2E] active:scale-[0.97] transition-all disabled:opacity-50"
            >
              Discard
            </button>

            <button
              type="button"
              disabled={approving}
              onClick={() => void handleApprove()}
              className="h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold flex items-center justify-center gap-1.5 active:scale-[0.97] transition-all disabled:opacity-60"
            >
              {approving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                  <span>Publishing...</span>
                </>
              ) : (
                <>
                  <Check className="w-4 h-4" strokeWidth={2.2} />
                  <span>Approve</span>
                </>
              )}
            </button>
          </div>
        </div>
      ) : (
        <div className="fixed bottom-4 left-4 right-4 md:bottom-6 z-20 max-w-xl mx-auto">
          <div className="p-2 rounded-2xl bg-[#FFFFFF]/95 dark:bg-[#181818]/95 backdrop-blur-md border border-[#E5E7EB] dark:border-[#27272A] shadow-lg grid grid-cols-3 gap-2">
            {/* 1. Re-Generate */}
            <button
              type="button"
              disabled={isRegenerating}
              onClick={handleStartRegenerate}
              className="h-11 px-2 rounded-xl bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200/80 dark:border-indigo-800/60 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-950/80 text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 active:scale-[0.97] transition-all disabled:opacity-55 whitespace-nowrap"
            >
              <RefreshCw
                className={`w-4 h-4 shrink-0 ${isRegenerating ? 'animate-spin' : ''}`}
                strokeWidth={1.75}
              />
              <span>Re-Generate</span>
            </button>

            {/* 2. Delete */}
            <button
              type="button"
              onClick={() => setConfirmDeleteOpen(true)}
              className="h-11 px-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200/80 dark:border-rose-900/60 text-rose-600 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-950/70 text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 active:scale-[0.97] transition-all whitespace-nowrap"
            >
              <Trash2 className="w-4 h-4 shrink-0" strokeWidth={1.75} />
              <span>Delete</span>
            </button>

            {/* 3. Download */}
            <button
              type="button"
              disabled={downloading}
              onClick={() => void handleDownloadPdf()}
              className="h-11 px-2 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-xs sm:text-sm font-semibold flex items-center justify-center gap-1.5 active:scale-[0.97] transition-all disabled:opacity-65 whitespace-nowrap"
            >
              {downloaded ? (
                <>
                  <Check className="w-4 h-4 shrink-0" strokeWidth={2.2} />
                  <span>Saved</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4 shrink-0" strokeWidth={1.85} />
                  <span>Download</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Re-Generate Blur Overlay (Closable to finish in Global Background Queue) */}
      {isRegenerating && !regenOverlayDismissed && (
        <div className="fixed inset-0 z-40 backdrop-blur-md bg-black/25 dark:bg-black/50 flex items-center justify-center p-4 animate-fade-in">
          <div className="relative w-full max-w-[280px] rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-6 shadow-xl flex flex-col items-center text-center animate-scale-in">
            <button
              type="button"
              onClick={() => setRegenOverlayDismissed(true)}
              aria-label="Continue generating in background"
              className="absolute top-3 right-3 w-8 h-8 rounded-full flex items-center justify-center text-[#64748B] dark:text-[#AAAAAA] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] transition-colors"
            >
              <X className="w-4 h-4" strokeWidth={1.75} />
            </button>

            <div className="w-12 h-12 rounded-full bg-blue-500/10 flex items-center justify-center text-[#2563EB] dark:text-[#3B82F6] mb-3.5">
              <Loader2 className="w-6 h-6 animate-spin" strokeWidth={2} />
            </div>
            <p className="text-[15px] font-bold text-[#0F172A] dark:text-[#F1F1F1]">
              Generating...
            </p>
            <p className="mt-1 text-xs text-[#64748B] dark:text-[#AAAAAA]">
              Students continue viewing the current note until you approve.
            </p>
          </div>
        </div>
      )}

      {/* Safety Delete Confirm Popup */}
      {confirmDeleteOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          onClick={() => {
            if (!deleting) setConfirmDeleteOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-delete-note-title"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 shadow-xl animate-scale-in"
          >
            <h2
              id="admin-delete-note-title"
              className="text-base font-bold text-[#0F172A] dark:text-[#F1F1F1]"
            >
              Delete Note?
            </h2>
            <p className="mt-2 text-sm text-[#64748B] dark:text-[#AAAAAA] leading-relaxed">
              This will permanently remove{' '}
              <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1] font-hindi">
                {entry.topic_name}
              </span>{' '}
              from the Admin Panel and the Student Website.
            </p>

            <div className="mt-5 flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDeleteOpen(false)}
                className="h-10 px-4 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] active:scale-[0.97] transition-all disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={() => void handleConfirmDelete()}
                className="h-10 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold active:scale-[0.97] transition-all disabled:opacity-60"
              >
                {deleting ? 'Deleting...' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
