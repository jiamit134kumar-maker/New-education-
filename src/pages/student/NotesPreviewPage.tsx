import React, { useEffect, useState } from 'react';
import { ArrowLeft, Check, Download } from 'lucide-react';
import type { NotePayload } from '../../types';
import { offlineDb } from '../../lib/offlineDb';
import { exportNoteToPdf } from '../../lib/pdfExport';
import {
  cleanupNotePrewarmOnExit,
  prewarmNoteInBackground,
} from '../../lib/notePrewarmCache';
import { NoteBlocksView } from '../../components/NoteBlockRenderer';
import { MathText } from '../../components/MathText';

interface NotesPreviewPageProps {
  siteName: string;
  classId: string;
  subjectId: string;
  subjectName: string;
  date: string;
  note: NotePayload;
  onBack: () => void;
}

const FONT_SIZE_KEY = 'sankalp_note_font_size';

export const NotesPreviewPage: React.FC<NotesPreviewPageProps> = ({
  siteName,
  classId,
  subjectId,
  subjectName,
  date,
  note,
  onBack,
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

  // Instant background pre-warm for studio audio, Iconify HD icons & voice queues
  useEffect(() => {
    void prewarmNoteInBackground(note, subjectName);
    const onPageHide = () => {
      void cleanupNotePrewarmOnExit(note.id);
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      void cleanupNotePrewarmOnExit(note.id);
    };
  }, [note, subjectName]);

  const handleDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      await offlineDb.saveDownloadedNote({
        id: note.id,
        subject_id: subjectId,
        subject_name: subjectName,
        class_id: classId,
        date,
        topic_name: note.topic_name,
        short_slug: note.short_slug,
        note,
        downloaded_at: Date.now(),
      });
      await exportNoteToPdf(siteName, subjectName, date, note);
      setDownloaded(true);
      window.setTimeout(() => setDownloaded(false), 2000);
    } finally {
      setDownloading(false);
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
            aria-label="Back to Subject"
            className="w-10 h-10 -ml-1 rounded-full flex items-center justify-center text-[#0F172A] dark:text-[#F1F1F1] hover:bg-[#F8F9FA] dark:hover:bg-[#242424] active:scale-[0.95] transition-all shrink-0"
          >
            <ArrowLeft className="w-5 h-5" strokeWidth={1.75} />
          </button>

          <h1 className="text-[16px] font-bold tracking-tight text-[#0F172A] dark:text-[#F1F1F1] truncate font-hindi">
            <MathText text={note.topic_name} />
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

      {/* Hindi Copy / Notebook Content Body */}
      <article
        className="max-w-2xl mx-auto px-5 md:px-8 py-6 font-hindi space-y-5 text-[#1E293B] dark:text-[#E5E7EB] notebook-copy-page"
        style={{ fontSize: `${fontSize}px` }}
      >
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

      {/* Bottom-Right Floating Download Icon FAB */}
      <button
        type="button"
        onClick={() => void handleDownload()}
        disabled={downloading}
        aria-label="Download note as PDF"
        className="fixed bottom-6 right-5 md:bottom-8 md:right-8 w-[52px] h-[52px] rounded-full bg-[#2563EB] hover:bg-blue-700 text-white shadow-lg flex items-center justify-center active:scale-[0.94] transition-all duration-150 disabled:opacity-70"
      >
        {downloaded ? (
          <Check className="w-5 h-5" strokeWidth={2.2} />
        ) : (
          <Download className="w-5 h-5" strokeWidth={2} />
        )}
      </button>
    </div>
  );
};
