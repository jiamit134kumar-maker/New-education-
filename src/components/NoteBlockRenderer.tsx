import React, { Suspense, lazy, useMemo, useState } from 'react';
import type { NoteBlock, NoteInlineSegment } from '../types';
import { MathText } from './MathText';
import { SHAPE_3D_META, Shape3DCanvas } from './Shape3DCanvas';
import type { InteractiveDiagramPayload } from './InteractiveDiagramModal';

const InteractiveDiagramModal = lazy(() =>
  import('./InteractiveDiagramModal').then((m) => ({ default: m.InteractiveDiagramModal }))
);
import {
  parseBoldSegmentsPreserveMath,
  parseDefensiveNotePayload,
  sanitizeBlockList,
  sanitizeDiagramSvg,
  scrubRepetitionLoop,
} from '../lib/noteParser';
import { getPrewarmedDiagramSync } from '../lib/notePrewarmCache';
import { buildDocumentaryIntroText } from '../lib/studioVoiceEngine';
import { getVoiceGender, resolveVoiceForSubject } from '../lib/subjectVoices';
import { unlockSpeechOnUserGesture } from '../lib/voiceNarrator';
import { UniversalDiagramRenderer } from './UniversalDiagramRenderer';

/**
 * Strips stray markdown code fences / heading hashes / raw asterisks while
 * cleanly preserving `**bold**` spans and `$...$` math spans.
 */
export function parseInlineBoldSegments(raw: unknown): NoteInlineSegment[] {
  return parseBoldSegmentsPreserveMath(String(raw ?? ''));
}

export function cleanPlainText(raw: unknown): string {
  return scrubRepetitionLoop(
    String(raw ?? '')
      .replace(/```[\s\S]*?```/g, '')
      .replace(/\*\*([^*]+?)\*\*/g, '$1')
      .replace(/[#_`~]/g, '')
      .trim()
  );
}

/**
 * Universal Defensive Note Block Normalizer:
 * Delegates to noteParser.sanitizeBlockList so legacy JSON blocks,
 * raw JSON leaks, repetition loops, tables, experiments, 3D/SVG diagrams,
 * and quick revision blocks are always rendered cleanly.
 */
export function normalizeNoteBlocks(rawBlocks: unknown[]): NoteBlock[] {
  return sanitizeBlockList(rawBlocks);
}

/**
 * Renders inline segments cleanly with KaTeX math support, converting `bold` to <strong>
 * and ensuring zero raw markdown asterisks.
 */
export const RenderNoteSegments: React.FC<{ segments?: NoteInlineSegment[] }> = ({ segments }) => {
  if (!Array.isArray(segments) || segments.length === 0) return null;
  return (
    <>
      {segments.map((seg, idx) => {
        const text = (seg?.text ?? '').replace(/\*\*/g, '');
        if (!text) return null;
        if (seg.bold) {
          return (
            <strong
              key={idx}
              className={`font-bold text-[#0F172A] dark:text-[#FFFFFF] ${
                seg.underline
                  ? 'underline underline-offset-4 decoration-[#2563EB]/60 decoration-2'
                  : ''
              }`}
            >
              <MathText text={text} />
            </strong>
          );
        }
        return (
          <span
            key={idx}
            className={
              seg.underline
                ? 'underline underline-offset-4 decoration-[#2563EB]/60 decoration-2'
                : ''
            }
          >
            <MathText text={text} />
          </span>
        );
      })}
    </>
  );
};

/**
 * Shared Universal Open Color-Coded Topper's Copy Renderer used across:
 * - Student Notes Preview
 * - Admin Notes Analyzer
 * - Student History Viewer (100% Offline)
 */
export const NoteBlocksView: React.FC<{
  blocks: unknown[];
  rawFlatText?: string;
  noteId?: string;
  noteTopic?: string;
  subjectName?: string;
}> = ({ blocks, rawFlatText, noteId, noteTopic, subjectName }) => {
  const [activeDiagram, setActiveDiagram] = useState<InteractiveDiagramPayload | null>(null);

  const normalized = useMemo(() => {
    const direct = sanitizeBlockList(blocks);
    if (direct.length > 0) return direct;
    if (rawFlatText && rawFlatText.trim()) {
      return parseDefensiveNotePayload({ blocks: [], raw_flat_text: rawFlatText }).blocks;
    }
    return [];
  }, [blocks, rawFlatText]);

  const diagramIndexByBlockIdx = useMemo(() => {
    const map = new Map<number, number>();
    let counter = 0;
    normalized.forEach((b, i) => {
      if (
        b.type === 'diagram_blueprint' ||
        b.type === 'diagram_svg' ||
        b.type === 'diagram_3d'
      ) {
        map.set(i, counter++);
      }
    });
    return map;
  }, [normalized]);

  if (normalized.length === 0) {
    return (
      <p className="leading-[1.85] text-[#64748B] dark:text-[#AAAAAA]">
        नोट्स की सामग्री लोड हो रही है...
      </p>
    );
  }

  return (
    <>
      <div className="space-y-3">
        {normalized.map((block, idx) => {
          /* 1. ★ Clean Sky-Blue Symbolic Heading (Zero Box / Zero Card) */
          if (block.type === 'heading') {
            const cleanHeading = block.text.replace(/^[★◆]+\s*/, '').trim();
            return (
              <h3
                key={idx}
                className="text-[18px] font-bold text-sky-600 dark:text-sky-400 mt-6 first:mt-1 mb-2 flex items-start gap-2 tracking-tight leading-snug"
              >
                <span className="text-sky-500 dark:text-sky-400 shrink-0 select-none" aria-hidden="true">
                  ★
                </span>
                <span className="flex-1">
                  <MathText text={cleanHeading} />
                </span>
              </h3>
            );
          }

          /* 2. Open Notebook Paragraph */
          if (block.type === 'paragraph') {
            return (
              <p
                key={idx}
                className="text-[15.5px] leading-[1.75] text-[#1E293B] dark:text-[#E5E7EB]"
              >
                <RenderNoteSegments segments={block.segments} />
              </p>
            );
          }

          /* 3. Clean Symbolic Points (• Main Bullet + Indented ➜ Sub-Points + ∴ Conclusions) */
          if (block.type === 'bullets') {
            return (
              <ul key={idx} className="space-y-2 my-2">
                {block.items.map((segments, i) => {
                  const firstText = (segments[0]?.text || '').trimStart();
                  const isSubArrow = /^(?:➜|→|➔)\s*/.test(firstText);
                  const isTherefore = /^∴\s*/.test(firstText);

                  const cleanedSegments: NoteInlineSegment[] =
                    isSubArrow || isTherefore
                      ? segments.map((seg, sIdx) =>
                          sIdx === 0
                            ? {
                                ...seg,
                                text: seg.text.replace(/^\s*(?:➜|→|➔|∴)\s*/, ''),
                              }
                            : seg
                        )
                      : segments;

                  if (isSubArrow) {
                    return (
                      <li
                        key={i}
                        className="flex items-start gap-2 pl-5 text-[15px] leading-[1.68] text-zinc-600 dark:text-zinc-300"
                      >
                        <span
                          className="text-sky-500 dark:text-sky-400 font-bold shrink-0 mt-[0.04em] select-none"
                          aria-hidden="true"
                        >
                          ➜
                        </span>
                        <span className="flex-1">
                          <RenderNoteSegments segments={cleanedSegments} />
                        </span>
                      </li>
                    );
                  }

                  if (isTherefore) {
                    return (
                      <li
                        key={i}
                        className="flex items-start gap-2 pl-3 text-[15.5px] leading-[1.7] font-semibold text-emerald-700 dark:text-emerald-400"
                      >
                        <span className="shrink-0 select-none" aria-hidden="true">
                          ∴
                        </span>
                        <span className="flex-1">
                          <RenderNoteSegments segments={cleanedSegments} />
                        </span>
                      </li>
                    );
                  }

                  return (
                    <li
                      key={i}
                      className="flex items-start gap-2.5 text-[15.5px] leading-[1.72] text-[#1E293B] dark:text-[#E5E7EB]"
                    >
                      <span
                        className="text-sky-600 dark:text-sky-400 font-bold shrink-0 mt-[0.02em] select-none"
                        aria-hidden="true"
                      >
                        •
                      </span>
                      <span className="flex-1">
                        <RenderNoteSegments segments={cleanedSegments} />
                      </span>
                    </li>
                  );
                })}
              </ul>
            );
          }

          /* 4. ➤ Box-Free Symbolic Definition (Whisper-Thin Left Accent Only, 100% Transparent BG) */
          if (block.type === 'definition') {
            return (
              <div
                key={idx}
                className="border-l-2 border-sky-500/55 pl-3 py-0.5 my-3 bg-transparent"
              >
                <div className="flex items-start gap-1.5 text-[15.5px] font-bold text-sky-700 dark:text-sky-400 mb-0.5 leading-snug">
                  <span className="shrink-0 select-none" aria-hidden="true">
                    ➤
                  </span>
                  <span>
                    <MathText text={block.title || 'परिभाषा (Definition)'} />
                  </span>
                </div>
                <p className="text-[15.5px] leading-[1.75] text-[#0F172A] dark:text-[#F1F1F1] pl-5">
                  <RenderNoteSegments segments={block.segments} />
                </p>
              </div>
            );
          }

          /* 5. ❖ Box-Free KaTeX Formula Block (100% Transparent BG, Zero Tinted Box) */
          if (block.type === 'formula') {
            const entries = block.entries && block.entries.length > 0 ? block.entries : null;
            return (
              <div
                key={idx}
                className="border-l-2 border-cyan-500/50 pl-3 py-0.5 my-3 bg-transparent space-y-1.5"
              >
                <div className="flex items-center gap-1.5 text-[15px] font-bold text-cyan-700 dark:text-cyan-400">
                  <span className="shrink-0 select-none" aria-hidden="true">
                    ❖
                  </span>
                  <span>
                    <MathText text={block.title || 'मुख्य सूत्र (Formula)'} />
                  </span>
                </div>

                {entries ? (
                  <div className="space-y-2 pl-4">
                    {entries.map((entry, i) => (
                      <div key={i} className="space-y-0.5">
                        <div className="text-[16px] font-semibold text-[#0F172A] dark:text-cyan-200 leading-[1.75] overflow-x-auto">
                          {entry.label && (
                            <span className="text-zinc-600 dark:text-zinc-300 font-semibold mr-1.5">
                              <MathText text={`${entry.label}:`} />
                            </span>
                          )}
                          <MathText text={entry.formula} />
                        </div>
                        {entry.meaning && (
                          <p className="text-[14.5px] leading-[1.65] text-zinc-600 dark:text-zinc-300 flex items-start gap-1.5">
                            <span className="text-cyan-500 shrink-0" aria-hidden="true">
                              ➜
                            </span>
                            <span className="flex-1">
                              <MathText text={entry.meaning} />
                            </span>
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="space-y-1.5 pl-4 text-[16px] font-semibold text-[#0F172A] dark:text-cyan-200 tabular-nums">
                    {block.lines.map((line, i) => (
                      <div key={i} className="leading-[1.75] overflow-x-auto">
                        <MathText text={line} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          }

          /* 6. ★ Box-Free Copy-Style Solved Example (• दिया है / ➜ हल / ∴ उत्तर) */
          if (block.type === 'example') {
            const hasStructuredSteps = Boolean(
              block.question || (block.steps && block.steps.length > 0) || block.answer
            );
            return (
              <div
                key={idx}
                className="border-l-2 border-violet-500/45 pl-3 py-0.5 my-3.5 bg-transparent space-y-1.5"
              >
                <div className="flex items-center gap-1.5 text-[15.5px] font-bold text-violet-700 dark:text-violet-400">
                  <span className="shrink-0 select-none" aria-hidden="true">
                    ★
                  </span>
                  <span>
                    <MathText text={block.title || 'उदाहरण (Solved Example)'} />
                  </span>
                </div>

                {hasStructuredSteps ? (
                  <div className="space-y-1.5 pl-1">
                    {block.question && (
                      <p className="flex items-start gap-2 text-[15.5px] font-semibold leading-[1.72] text-[#0F172A] dark:text-[#FFFFFF]">
                        <span className="text-violet-500 dark:text-violet-400 shrink-0" aria-hidden="true">
                          •
                        </span>
                        <span className="flex-1">
                          <MathText text={block.question} />
                        </span>
                      </p>
                    )}
                    {block.steps && block.steps.length > 0 && (
                      <ul className="space-y-1.5 pl-4">
                        {block.steps.map((step, sIdx) => {
                          const isGivenOrFormula = /^(?:दिया है|ज्ञात करना|सूत्र|given|formula)/i.test(
                            step.trim()
                          );
                          return (
                            <li
                              key={sIdx}
                              className="flex items-start gap-2 text-[15px] leading-[1.7] text-[#1E293B] dark:text-zinc-200"
                            >
                              <span
                                className="text-sky-500 dark:text-sky-400 font-bold shrink-0 mt-[0.04em] select-none"
                                aria-hidden="true"
                              >
                                {isGivenOrFormula ? '•' : '➜'}
                              </span>
                              <span className="flex-1 overflow-x-auto">
                                <MathText text={step} />
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                    {block.answer && (
                      <div className="pt-0.5 pl-4 flex items-start gap-2 text-[15.5px] font-bold text-emerald-700 dark:text-emerald-400 leading-[1.7]">
                        <span className="shrink-0 select-none" aria-hidden="true">
                          ∴
                        </span>
                        <span className="flex-1">
                          <span>उत्तर: </span>
                          <MathText text={block.answer} />
                        </span>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    {block.segments && block.segments.length > 0 && (
                      <p className="text-[15.5px] leading-[1.75] text-[#0F172A] dark:text-[#F1F1F1]">
                        <RenderNoteSegments segments={block.segments} />
                      </p>
                    )}
                    {block.items && block.items.length > 0 && (
                      <ul className="space-y-1.5 pl-3">
                        {block.items.map((segments, i) => (
                          <li key={i} className="flex items-start gap-2 text-[15px]">
                            <span className="text-violet-600 dark:text-violet-400 font-bold shrink-0">
                              ➜
                            </span>
                            <span className="leading-[1.72] text-[#0F172A] dark:text-[#F1F1F1] flex-1">
                              <RenderNoteSegments segments={segments} />
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
              </div>
            );
          }

          /* 7. ⚡ Box-Free Amber Exam-Gold VVI Highlight (100% Transparent BG, Zero Tinted Box) */
          if (block.type === 'exam_important') {
            const cleanVviTitle = (block.title || 'VVI (Board Exam Gold)')
              .replace(/^[★⚡]+\s*/, '')
              .trim();
            return (
              <div
                key={idx}
                className="border-l-2 border-amber-500/65 pl-3 py-0.5 my-3 bg-transparent"
              >
                <div className="flex items-center gap-1.5 text-[15px] font-bold text-amber-600 dark:text-amber-400 mb-0.5">
                  <span className="shrink-0 select-none" aria-hidden="true">
                    ⚡
                  </span>
                  <span>
                    <MathText text={cleanVviTitle} />
                  </span>
                </div>
                <p className="text-[15.5px] leading-[1.75] text-[#0F172A] dark:text-[#F1F1F1] pl-5">
                  <RenderNoteSegments segments={block.segments} />
                </p>
              </div>
            );
          }

          /* 8. Clean Minimal Comparison Table */
          if (block.type === 'table') {
            return (
              <div key={idx} className="my-4 space-y-1.5">
                {block.title && (
                  <div className="flex items-center gap-1.5 text-[15.5px] font-bold text-sky-600 dark:text-sky-400">
                    <span aria-hidden="true">◆</span>
                    <MathText text={block.title} />
                  </div>
                )}
                <div className="overflow-x-auto border-y border-[#CBD5E1]/70 dark:border-zinc-800">
                  <table className="w-full text-left border-collapse text-[14.5px]">
                    <thead>
                      <tr className="border-b border-[#CBD5E1]/80 dark:border-zinc-700/80">
                        {block.headers.map((header, hIdx) => (
                          <th
                            key={hIdx}
                            className="px-2.5 py-2 font-bold text-sky-700 dark:text-sky-300 align-top"
                          >
                            <MathText text={header} />
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0]/70 dark:divide-zinc-800/80">
                      {block.rows.map((row, rIdx) => (
                        <tr key={rIdx} className="bg-transparent">
                          {row.map((cell, cIdx) => (
                            <td
                              key={cIdx}
                              className="px-2.5 py-2 leading-[1.68] text-[#1E293B] dark:text-[#E5E7EB] align-top"
                            >
                              <MathText text={cell} />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          }

          /* 9. ◆ Box-Free 4-Step Science / Chemistry Experiment (100% Transparent BG) */
          if (block.type === 'experiment') {
            const rows: Array<{ sym: string; label: string; value?: string }> = [
              { sym: '•', label: 'सामग्री', value: block.materials },
              { sym: '•', label: 'विधि', value: block.method },
              { sym: '➜', label: 'प्रेक्षण', value: block.observation },
              { sym: '∴', label: 'निष्कर्ष', value: block.conclusion },
            ].filter((r) => Boolean(r.value && r.value.trim()));

            return (
              <div
                key={idx}
                className="border-l-2 border-teal-500/55 pl-3 py-0.5 my-3.5 bg-transparent space-y-1.5"
              >
                <div className="flex items-center gap-1.5 text-[15.5px] font-bold text-teal-700 dark:text-teal-400">
                  <span className="shrink-0 select-none" aria-hidden="true">
                    ◆
                  </span>
                  <span>
                    <MathText text={block.title || 'प्रयोग (Experiment)'} />
                  </span>
                </div>
                <div className="space-y-1 pl-2">
                  {rows.map((row, rIdx) => (
                    <p
                      key={rIdx}
                      className="flex items-start gap-2 text-[15px] leading-[1.72] text-[#1E293B] dark:text-[#E5E7EB]"
                    >
                      <span className="text-teal-600 dark:text-teal-400 font-bold shrink-0">
                        {row.sym}
                      </span>
                      <span className="flex-1">
                        <strong className="font-bold text-teal-800 dark:text-teal-300">
                          {row.label}:{' '}
                        </strong>
                        <MathText text={row.value!} />
                      </span>
                    </p>
                  ))}
                </div>
              </div>
            );
          }

          /* 10. Clean Inline 3D Math Shape Preview (Borderless Dark Stage + Tap to Play Interactive) */
          if (block.type === 'diagram_3d') {
            const meta = SHAPE_3D_META[block.shape] || SHAPE_3D_META.cube;
            const title = block.title || noteTopic || meta.hindiName;
            const diagramIdx = diagramIndexByBlockIdx.get(idx) ?? 0;
            const handleOpen = () => {
              const stepsArr =
                block.steps && block.steps.length > 0
                  ? block.steps
                  : [`${title} को उंगली से घुमाकर सभी छह दिशाओं से ध्यान से देखें।`];
              const firstStep = stepsArr[0];
              const prewarmed = getPrewarmedDiagramSync(
                noteId,
                '3d',
                title,
                firstStep,
                diagramIdx
              );
              const hasStudioIntro = Boolean(block.audio?.stepAudioUrls?.[0]);
              if (!hasStudioIntro) {
                const introText = buildDocumentaryIntroText(title);
                const vId = block.audio?.voiceId || resolveVoiceForSubject(subjectName || '');
                unlockSpeechOnUserGesture(introText, {
                  totalSteps: stepsArr.length + 1,
                  topicTitle: title,
                  prewarmedSentences: prewarmed?.introStep?.spokenSentences,
                  voiceGender: block.audio?.gender || getVoiceGender(vId),
                  studioVoiceId: vId,
                  skipAutoGreeting: true,
                });
              }
              setActiveDiagram({
                kind: '3d',
                shape: block.shape,
                title,
                steps: stepsArr,
                subjectName,
                audio: block.audio,
                prewarmedSteps: prewarmed?.steps,
                prewarmedIntro: prewarmed?.introStep,
              });
            };

            return (
              <div key={idx} className="my-4">
                <button
                  type="button"
                  onClick={handleOpen}
                  aria-label={`Open interactive 3D ${title}`}
                  className="block w-full rounded-xl bg-black border border-zinc-800/80 p-2.5 cursor-pointer hover:border-sky-500/60 transition-colors overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
                >
                  <div className="h-44 sm:h-48 w-full flex items-center justify-center">
                    <Shape3DCanvas
                      shape={block.shape}
                      staticPreview
                      className="w-full h-full pointer-events-none"
                    />
                  </div>
                </button>
                <p className="mt-1.5 text-center text-[11.5px] font-medium text-zinc-500 dark:text-zinc-400">
                  Tap to Play Interactive
                </p>
              </div>
            );
          }

          /* 11. Clean Inline 2.5D Animated SVG Preview (Borderless Dark Stage + Tap to Play Interactive) */
          if (block.type === 'diagram_svg') {
            const totalSteps = Math.max(1, block.steps?.length || 1);
            const title = block.title || noteTopic || 'Interactive Diagram';
            const diagramIdx = diagramIndexByBlockIdx.get(idx) ?? 0;
            const stepsArr =
              block.steps && block.steps.length > 0
                ? block.steps
                : [`${title} के सभी लेबल और तीर की दिशा को ध्यान से समझें।`];
            const firstStep = stepsArr[0];
            const prewarmedInline = getPrewarmedDiagramSync(
              noteId,
              'svg',
              title,
              firstStep,
              diagramIdx
            );
            const safeSvg =
              prewarmedInline?.sanitizedSvg || sanitizeDiagramSvg(block.svg, totalSteps);
            if (!safeSvg) return null;

            const handleOpen = () => {
              const prewarmed = getPrewarmedDiagramSync(
                noteId,
                'svg',
                title,
                firstStep,
                diagramIdx
              );
              const hasStudioIntro = Boolean(block.audio?.stepAudioUrls?.[0]);
              if (!hasStudioIntro) {
                const introText = buildDocumentaryIntroText(title);
                const vId = block.audio?.voiceId || resolveVoiceForSubject(subjectName || '');
                unlockSpeechOnUserGesture(introText, {
                  totalSteps: stepsArr.length + 1,
                  topicTitle: title,
                  prewarmedSentences: prewarmed?.introStep?.spokenSentences,
                  voiceGender: block.audio?.gender || getVoiceGender(vId),
                  studioVoiceId: vId,
                  skipAutoGreeting: true,
                });
              }
              setActiveDiagram({
                kind: 'svg',
                svg: safeSvg,
                prewarmedSvg: prewarmed?.sanitizedSvg || safeSvg,
                title,
                steps: stepsArr,
                subjectName,
                audio: block.audio,
                prewarmedSteps: prewarmed?.steps,
                prewarmedIntro: prewarmed?.introStep,
              });
            };

            return (
              <div key={idx} className="my-4">
                <button
                  type="button"
                  onClick={handleOpen}
                  aria-label={`Open interactive diagram ${title}`}
                  className="block w-full rounded-xl bg-black border border-zinc-800/80 p-2.5 cursor-pointer hover:border-sky-500/60 transition-colors overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
                >
                  <div className="h-48 sm:h-52 w-full flex items-center justify-center">
                    <div
                      className="diagram-paused w-full h-full flex items-center justify-center pointer-events-none [&_svg]:w-full [&_svg]:h-full [&_svg]:object-contain"
                      dangerouslySetInnerHTML={{ __html: safeSvg }}
                    />
                  </div>
                </button>
                <p className="mt-1.5 text-center text-[11.5px] font-medium text-zinc-500 dark:text-zinc-400">
                  Tap to Play Interactive
                </p>
              </div>
            );
          }

          /* 11B. Clean Inline Universal Auto-Layout Diagram Blueprint Preview (7 Archetypes) */
          if (block.type === 'diagram_blueprint') {
            const title = block.title || block.blueprint?.title || noteTopic || 'Interactive Diagram';
            const diagramIdx = diagramIndexByBlockIdx.get(idx) ?? 0;
            const stepsArr =
              block.steps && block.steps.length > 0
                ? block.steps
                : block.blueprint.steps && block.blueprint.steps.length > 0
                  ? block.blueprint.steps
                  : [`${title} के सभी चरणों और मुख्य संबंध को ध्यान से समझें।`];
            const firstStep = stepsArr[0];

            const handleOpen = () => {
              const prewarmed = getPrewarmedDiagramSync(
                noteId,
                'blueprint',
                title,
                firstStep,
                diagramIdx
              );
              const hasStudioIntro = Boolean(block.audio?.stepAudioUrls?.[0]);
              if (!hasStudioIntro) {
                const introText = buildDocumentaryIntroText(title);
                const vId = block.audio?.voiceId || resolveVoiceForSubject(subjectName || '');
                unlockSpeechOnUserGesture(introText, {
                  totalSteps: stepsArr.length + 1,
                  topicTitle: title,
                  prewarmedSentences: prewarmed?.introStep?.spokenSentences,
                  voiceGender: block.audio?.gender || getVoiceGender(vId),
                  studioVoiceId: vId,
                  skipAutoGreeting: true,
                });
              }
              setActiveDiagram({
                kind: 'blueprint',
                blueprint: block.blueprint,
                title,
                steps: stepsArr,
                subjectName,
                audio: block.audio,
                prewarmedSteps: prewarmed?.steps,
                prewarmedIntro: prewarmed?.introStep,
              });
            };

            return (
              <div key={idx} className="my-4">
                <button
                  type="button"
                  onClick={handleOpen}
                  aria-label={`Open interactive diagram ${title}`}
                  className="block w-full rounded-xl bg-black border border-zinc-800/80 p-2.5 cursor-pointer hover:border-sky-500/60 transition-colors overflow-hidden focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
                >
                  <div className="h-52 sm:h-56 w-full flex items-center justify-center pointer-events-none">
                    <UniversalDiagramRenderer
                      blueprint={block.blueprint}
                      staticPreview
                    />
                  </div>
                </button>
                <p className="mt-1.5 text-center text-[11.5px] font-medium text-zinc-500 dark:text-zinc-400">
                  Tap to Play Interactive
                </p>
              </div>
            );
          }

          /* 12. ✓ Clean Symbolic 2-Minute Quick Revision Strip */
          if (block.type === 'revision') {
            return (
              <div
                key={idx}
                className="mt-6 pt-3.5 border-t border-dashed border-emerald-500/35 space-y-2"
              >
                <div className="flex items-center gap-1.5 text-[16px] font-bold text-emerald-700 dark:text-emerald-400">
                  <span className="shrink-0 select-none" aria-hidden="true">
                    ★
                  </span>
                  <MathText text={block.title || '2-Minute Quick Revision'} />
                </div>
                <ul className="space-y-1.5">
                  {block.items.map((segments, rIdx) => (
                    <li
                      key={rIdx}
                      className="flex items-start gap-2.5 text-[15px] leading-[1.7] text-[#1E293B] dark:text-[#E5E7EB]"
                    >
                      <span
                        className="text-emerald-600 dark:text-emerald-400 font-bold shrink-0 mt-[0.02em] select-none"
                        aria-hidden="true"
                      >
                        ✓
                      </span>
                      <span className="flex-1">
                        <RenderNoteSegments segments={segments} />
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          }

          return null;
        })}
      </div>

      {/* Full-Screen Interactive 2D/3D Player Modal (mounts fresh per open for instant 0ms Step 1 gesture audio handoff) */}
      {activeDiagram && (
        <Suspense fallback={<div className="fixed inset-0 z-[100] bg-[#0B0F17]" />}>
          <InteractiveDiagramModal
            diagram={activeDiagram}
            onClose={() => setActiveDiagram(null)}
          />
        </Suspense>
      )}
    </>
  );
};
