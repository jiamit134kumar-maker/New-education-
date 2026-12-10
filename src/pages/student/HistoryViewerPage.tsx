import React, { useEffect, useState } from 'react';
import { ArrowLeft, Check, Download, Trash2 } from 'lucide-react';
import type { DownloadedNoteRecord } from '../../types';
import { offlineDb } from '../../lib/offlineDb';
import { exportNoteToPdf } from '../../lib/pdfExport';
import {
  cleanupNotePrewarmOnExit,
  prewarmNoteInBackground,
} from '../../lib/notePrewarmCache';
import { NoteBlocksView } from '../../components/NoteBlockRenderer';
import { MathText } from '../../components/MathText';

interface HistoryViewerPageProps {
  siteName: string;
  record: DownloadedNoteRecord;
  onBack: () => void;
  onDeleted: (deletedId: string) => void;
}

const FONT_SIZE_KEY = 'sankalp_note_font_size';

export const HistoryViewerPage: React.FC<HistoryViewerPageProps> = ({
  siteName,
  record,
  onBack,
  onDeleted,
}) => {
  const [fontSize, setFontSize] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(FONT_SIZE_KEY));
      if (saved >= 14 && saved <= 22) return saved;
    } catch {
      // ignore
    }
    return 16;
  });

  const [scrollPercent, setScrollPercent] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const updateFontSize = (delta: number) => {
    setFontSize((prev) => {
      const next = Math.min(22, Math.max(14, prev + delta));
      try {
        localStorage.setItem(FONT_SIZE_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  useEffect(() => {
    let rafId = 0;
    const handleScroll = () => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const docEl = document.documentElement;
        const maxScroll = docEl.scrollHeight - docEl.clientHeight;
        if (maxScroll <= 0) {
          setScrollPercent(100);
        } else {
          setScrollPercent(Math.min(100, Math.max(0, (window.scrollY / maxScroll) * 100)));
        }
      });
    };

    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', handleScroll);
    };
  }, []);

  // Pre-warm offline diagram audio, Iconify icons & speech queues cleanly
  useEffect(() => {
    void prewarmNoteInBackground(record.note, record.subject_name);
    const onPageHide = () => {
      void cleanupNotePrewarmOnExit(record.id);
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      void cleanupNotePrewarmOnExit(record.id);
    };
  }, [record]);

  useEffect(() => {
    if (!confirmOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !deleting) {
        setConfirmOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmOpen, deleting]);

  const handleDownloadPdf = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      await exportNoteToPdf(siteName, record.subject_name, record.date, record.note);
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
      await offlineDb.deleteDownloadedNote(record.id);
      setConfirmOpen(false);
      onDeleted(record.id);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="min-h-screen notebook-paper pb-28">
      {/* Sticky 56px Header + Thin Reading Progress Line */}
      <header className="sticky top-0 z-20 bg-[#FFFFFF]/90 dark:bg-[#0F0F0F]/90 backdrop-blur-md border-b border-[#E5E7EB] dark:border-[#27272A]">
        <div className="h-14 px-3 md:px-6 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to History"
            className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all shrink-0"
          >
            <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
          </button>

          <h1 className="text-[16px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate font-hindi">
            <MathText text={record.note.topic_name} />
          </h1>

          {/* Compact Segmented A- | A+ Font Size Controls */}
          <div className="flex items-center rounded-full border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#181818] overflow-hidden shrink-0">
            <button
              type="button"
              onClick={() => updateFontSize(-1)}
              disabled={fontSize <= 14}
              aria-label="Decrease font size"
              className="px-2.5 h-8 text-xs font-bold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-gray-200/70 dark:hover:bg-[#242424] disabled:opacity-35 transition-colors"
            >
              A-
            </button>
            <span className="w-px h-4 bg-[#E5E7EB] dark:bg-[#27272A]" />
            <button
              type="button"
              onClick={() => updateFontSize(1)}
              disabled={fontSize >= 22}
              aria-label="Increase font size"
              className="px-2.5 h-8 text-xs font-bold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-gray-200/70 dark:hover:bg-[#242424] disabled:opacity-35 transition-colors"
            >
              A+
            </button>
          </div>
        </div>

        {/* Razor-thin 2.5px Reading Progress Line */}
        <div className="h-[2.5px] w-full bg-transparent overflow-hidden">
          <div
            className="h-full bg-[#2563EB] dark:bg-[#3B82F6] transition-[width] duration-75"
            style={{ width: `${scrollPercent}%` }}
          />
        </div>
      </header>

      {/* Identical Hindi Copy / Notebook Content Body */}
      <article
        className="max-w-2xl mx-auto px-5 md:px-8 py-6 font-hindi space-y-5 text-[#1E293B] dark:text-[#E5E7EB] notebook-copy-page"
        style={{ fontSize: `${fontSize}px` }}
      >
        <div className="pb-2.5 border-b border-[#E5E7EB] dark:border-[#27272A]">
          <h2 className="text-[1.3em] font-bold text-[#0F172A] dark:text-[#FFFFFF] leading-snug">
            <MathText text={record.note.topic_name} />
          </h2>
          <p className="font-sans text-xs font-medium text-[#64748B] dark:text-[#AAAAAA] mt-1 tabular-nums">
            {record.subject_name} · {record.date}
          </p>
        </div>

        <NoteBlocksView
          blocks={record.note.blocks}
          rawFlatText={record.note.raw_flat_text}
          noteId={record.id}
          noteTopic={record.note.topic_name}
          subjectName={record.subject_name}
        />
      </article>

      {/* Bottom-Left Fixed Action Bar: Delete (Confirm Popup) & Download PDF */}
      <div className="fixed bottom-5 left-4 md:bottom-7 md:left-8 z-20 flex items-center gap-2.5">
        <button
          type="button"
          onClick={() => setConfirmOpen(true)}
          className="h-11 px-4 rounded-xl bg-[#FFFFFF]/95 dark:bg-[#181818]/95 backdrop-blur-md border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 text-sm font-semibold flex items-center gap-2 shadow-sm active:scale-[0.97] transition-all"
        >
          <Trash2 className="w-4 h-4" strokeWidth={1.75} />
          <span>Delete</span>
        </button>

        <button
          type="button"
          onClick={() => void handleDownloadPdf()}
          disabled={downloading}
          className="h-11 px-4 rounded-xl bg-[#2563EB] hover:bg-blue-700 text-white text-sm font-semibold flex items-center gap-2 shadow-sm active:scale-[0.97] transition-all disabled:opacity-70"
        >
          {downloaded ? (
            <>
              <Check className="w-4 h-4" strokeWidth={2.2} />
              <span>Downloaded</span>
            </>
          ) : (
            <>
              <Download className="w-4 h-4" strokeWidth={1.85} />
              <span>Download</span>
            </>
          )}
        </button>
      </div>

      {/* Delete Confirmation Popup */}
      {confirmOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
          onClick={() => {
            if (!deleting) setConfirmOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-history-note-title"
            className="w-full max-w-sm rounded-2xl bg-[#FFFFFF] dark:bg-[#181818] border border-[#E5E7EB] dark:border-[#27272A] p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2
              id="delete-history-note-title"
              className="text-[16px] font-bold text-[#0F172A] dark:text-[#F1F1F1]"
            >
              Delete Saved Note?
            </h2>
            <p className="mt-2 text-sm text-[#64748B] dark:text-[#AAAAAA] leading-relaxed">
              Remove{' '}
              <span className="font-semibold text-[#0F172A] dark:text-[#F1F1F1] font-hindi">
                <MathText text={record.topic_name} />
              </span>{' '}
              from your offline History on this device?
            </p>

            <div className="mt-5 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                disabled={deleting}
                className="h-10 px-4 rounded-xl border border-[#E5E7EB] dark:border-[#27272A] bg-[#F8F9FA] dark:bg-[#242424] text-sm font-semibold text-[#0F172A] dark:text-[#F1F1F1] hover:bg-gray-200/70 dark:hover:bg-[#2E2E2E] active:scale-[0.98] transition-all disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                disabled={deleting}
                className="h-10 px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-sm font-semibold active:scale-[0.98] transition-all disabled:opacity-60"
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
