import { jsPDF } from 'jspdf';
import type { NoteInlineSegment, NotePayload } from '../types';
import { formatMathForPlainText } from '../components/MathText';
import { renderShape3DDataUrl, SHAPE_3D_META } from '../components/Shape3DCanvas';
import { parseDefensiveNotePayload, sanitizeSvgMarkup } from './noteParser';

function slugifyWord(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-');
}

const STOP_WORDS = new Set([
  'the',
  'of',
  'and',
  'in',
  'to',
  'a',
  'an',
  'for',
  'chapter',
  'unit',
  'part',
  'class',
]);

export function buildPdfFilename(siteName: string, note: NotePayload): string {
  const siteSlug = slugifyWord(siteName) || 'coaching';

  let shortWord = slugifyWord(note.short_slug || '');
  if (!shortWord) {
    const words = note.topic_name
      .split(/[\s\-_:()]+/)
      .map((w) => slugifyWord(w))
      .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
    shortWord = words[0] || 'notes';
  } else {
    shortWord = shortWord.split('-')[0] || shortWord;
  }

  return `${siteSlug}_${shortWord}.pdf`;
}

function cleanMathText(raw: string): string {
  return formatMathForPlainText(raw);
}

function segmentsToPlainText(segments: NoteInlineSegment[]): string {
  return cleanMathText(segments.map((s) => s.text).join(''));
}

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      continue;
    }
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines.length ? lines : [''];
}

function loadImageWithTimeout(src: string, timeoutMs = 2500): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);

    img.onload = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        resolve(img);
      }
    };
    img.onerror = () => {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        resolve(null);
      }
    };
    img.src = src;
  });
}

async function rasterizeSvgForPdf(svgMarkup: string): Promise<HTMLImageElement | null> {
  const safe = sanitizeSvgMarkup(svgMarkup);
  if (!safe) return null;
  try {
    // Ensure xmlns is present for standalone SVG image rendering
    const withXmlns = /xmlns=/.test(safe)
      ? safe
      : safe.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
    const blob = new Blob([withXmlns], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      return await loadImageWithTimeout(url, 2500);
    } finally {
      URL.revokeObjectURL(url);
    }
  } catch {
    return null;
  }
}

/**
 * Generates a crisp multi-page Hindi copy-style PDF using browser-native
 * Noto Sans Devanagari HarfBuzz text shaping on high-DPI Canvas pages,
 * packaged cleanly via jsPDF so Devanagari conjuncts, Unicode math, tables,
 * experiments, quick revision, and 2D/3D diagram snapshots render flawlessly.
 */
export async function exportNoteToPdf(
  siteName: string,
  subjectName: string,
  dateStr: string,
  note: NotePayload,
  onProgress?: (pct: number) => void
): Promise<string> {
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }

  onProgress?.(45);

  const pageWidth = 1240; // A4 @ 150 DPI
  const pageHeight = 1754;
  const marginX = 96;
  const contentWidth = pageWidth - marginX * 2;
  const bottomLimit = pageHeight - 110;

  const pages: HTMLCanvasElement[] = [];

  const createPage = (pageNum: number) => {
    const canvas = document.createElement('canvas');
    canvas.width = pageWidth;
    canvas.height = pageHeight;
    const ctx = canvas.getContext('2d')!;

    // Warm notebook paper background
    ctx.fillStyle = '#FFFEFA';
    ctx.fillRect(0, 0, pageWidth, pageHeight);

    // Subtle horizontal ruled notebook lines
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
    ctx.lineWidth = 1;
    for (let y = 160; y < pageHeight - 70; y += 44) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(pageWidth, y);
      ctx.stroke();
    }

    // Subtle vertical left copy margin rule
    ctx.strokeStyle = 'rgba(239, 68, 68, 0.14)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(marginX - 24, 118);
    ctx.lineTo(marginX - 24, pageHeight - 70);
    ctx.stroke();

    // Top header band
    ctx.fillStyle = '#0F172A';
    ctx.font = '700 28px "Inter", sans-serif';
    ctx.fillText(siteName, marginX, 78);

    ctx.fillStyle = '#64748B';
    ctx.font = '500 22px "Inter", sans-serif';
    const metaText = `${subjectName}  ·  ${dateStr}`;
    const metaWidth = ctx.measureText(metaText).width;
    ctx.fillText(metaText, pageWidth - marginX - metaWidth, 78);

    // Divider under header
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(marginX, 102);
    ctx.lineTo(pageWidth - marginX, 102);
    ctx.stroke();

    // Footer page number
    ctx.fillStyle = '#94A3B8';
    ctx.font = '500 20px "Inter", sans-serif';
    const footer = `Page ${pageNum}`;
    const footerW = ctx.measureText(footer).width;
    ctx.fillText(footer, pageWidth - marginX - footerW, pageHeight - 44);

    pages.push(canvas);
    return ctx;
  };

  let ctx = createPage(1);
  let y = 162;

  const ensureSpace = (needed: number) => {
    if (y + needed > bottomLimit) {
      ctx = createPage(pages.length + 1);
      y = 162;
    }
  };

  // Helper to draw an open left-accent section
  const drawLeftBarSection = (opts: {
    barColor: string;
    bgColor?: string;
    titleColor: string;
    title: string;
    lines: Array<{ text: string; color?: string; font?: string }>;
  }) => {
    const lineHeight = 42;
    const sectionH = 44 + Math.max(1, opts.lines.length) * lineHeight + 18;
    ensureSpace(Math.min(sectionH + 16, 460));

    // If section is very tall, paginate line by line; otherwise draw clean accent strip
    if (y + sectionH <= bottomLimit) {
      if (opts.bgColor) {
        ctx.fillStyle = opts.bgColor;
        roundRect(ctx, marginX, y - 24, contentWidth, sectionH, 12);
        ctx.fill();
      }
      ctx.fillStyle = opts.barColor;
      ctx.fillRect(marginX, y - 24, 6, sectionH);

      ctx.fillStyle = opts.titleColor;
      ctx.font = '700 24px "Noto Sans Devanagari", "Inter", sans-serif';
      ctx.fillText(opts.title, marginX + 24, y + 10);

      let innerY = y + 50;
      for (const item of opts.lines) {
        ctx.fillStyle = item.color || '#0F172A';
        ctx.font = item.font || '400 25px "Noto Sans Devanagari", "Inter", sans-serif';
        ctx.fillText(item.text, marginX + 24, innerY);
        innerY += lineHeight;
      }
      y += sectionH + 12;
      return;
    }

    // Multi-page fallback for tall blocks
    ensureSpace(64);
    ctx.fillStyle = opts.barColor;
    ctx.fillRect(marginX, y - 22, 6, 44);
    ctx.fillStyle = opts.titleColor;
    ctx.font = '700 24px "Noto Sans Devanagari", "Inter", sans-serif';
    ctx.fillText(opts.title, marginX + 24, y + 10);
    y += 48;

    for (const item of opts.lines) {
      ensureSpace(lineHeight + 8);
      ctx.fillStyle = opts.barColor;
      ctx.fillRect(marginX, y - 28, 6, lineHeight);
      ctx.fillStyle = item.color || '#0F172A';
      ctx.font = item.font || '400 25px "Noto Sans Devanagari", "Inter", sans-serif';
      ctx.fillText(item.text, marginX + 24, y);
      y += lineHeight;
    }
    y += 14;
  };

  // Topic Title
  ctx.fillStyle = '#0F172A';
  ctx.font = '700 38px "Noto Sans Devanagari", "Inter", sans-serif';
  const titleLines = wrapLines(ctx, cleanMathText(note.topic_name), contentWidth);
  for (const line of titleLines) {
    ctx.fillText(line, marginX, y);
    y += 52;
  }

  // Underline beneath topic
  ctx.strokeStyle = '#2563EB';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(marginX, y - 24);
  ctx.lineTo(marginX + Math.min(360, contentWidth), y - 24);
  ctx.stroke();
  y += 22;

  // Resolve blocks defensively (including raw_flat_text fallback)
  const parsed = parseDefensiveNotePayload({
    topic_name: note.topic_name,
    short_slug: note.short_slug,
    blocks: note.blocks,
    raw_flat_text: note.raw_flat_text,
  });
  const safeBlocks = parsed.blocks;

  for (const block of safeBlocks) {
    if (block.type === 'heading') {
      ensureSpace(76);
      y += 14;
      ctx.fillStyle = '#1D4ED8';
      ctx.font = '700 30px "Noto Sans Devanagari", "Inter", sans-serif';
      const lines = wrapLines(ctx, cleanMathText(block.text), contentWidth);
      for (const line of lines) {
        ctx.fillText(line, marginX, y);
        y += 42;
      }
      ctx.strokeStyle = 'rgba(37, 99, 235, 0.28)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(marginX, y - 24);
      ctx.lineTo(pageWidth - marginX, y - 24);
      ctx.stroke();
      y += 8;
    } else if (block.type === 'paragraph') {
      ctx.fillStyle = '#1E293B';
      ctx.font = '400 26px "Noto Sans Devanagari", "Inter", sans-serif';
      const lines = wrapLines(ctx, segmentsToPlainText(block.segments), contentWidth);
      for (const line of lines) {
        ensureSpace(44);
        ctx.fillText(line, marginX, y);
        y += 44;
      }
      y += 10;
    } else if (block.type === 'bullets') {
      const isOrdered = block.ordered !== false;
      ctx.font = '400 26px "Noto Sans Devanagari", "Inter", sans-serif';
      for (let itemIdx = 0; itemIdx < block.items.length; itemIdx++) {
        const item = block.items[itemIdx];
        const lines = wrapLines(ctx, segmentsToPlainText(item), contentWidth - 44);
        for (let i = 0; i < lines.length; i++) {
          ensureSpace(44);
          if (i === 0) {
            ctx.fillStyle = '#2563EB';
            ctx.font = '700 24px "Inter", sans-serif';
            ctx.fillText(isOrdered ? `${itemIdx + 1}.` : '•', marginX + 2, y);
            ctx.font = '400 26px "Noto Sans Devanagari", "Inter", sans-serif';
            ctx.fillStyle = '#1E293B';
          }
          ctx.fillText(lines[i], marginX + 42, y);
          y += 44;
        }
        y += 6;
      }
      y += 8;
    } else if (block.type === 'definition') {
      ctx.font = '400 25px "Noto Sans Devanagari", "Inter", sans-serif';
      const bodyLines = wrapLines(ctx, segmentsToPlainText(block.segments), contentWidth - 40);
      drawLeftBarSection({
        barColor: '#0EA5E9',
        titleColor: '#0369A1',
        title: cleanMathText(block.title || 'परिभाषा (Definition)'),
        lines: bodyLines.map((text) => ({ text })),
      });
    } else if (block.type === 'exam_important') {
      ctx.font = '400 25px "Noto Sans Devanagari", "Inter", sans-serif';
      const bodyLines = wrapLines(ctx, segmentsToPlainText(block.segments), contentWidth - 40);
      drawLeftBarSection({
        barColor: '#F59E0B',
        bgColor: '#FFFBEB',
        titleColor: '#B45309',
        title: `★ ${cleanMathText(block.title || 'Exam VVI Point')}`,
        lines: bodyLines.map((text) => ({ text })),
      });
    } else if (block.type === 'formula') {
      const styledLines: Array<{ text: string; color?: string; font?: string }> = [];
      if (block.entries && block.entries.length > 0) {
        for (const entry of block.entries) {
          ctx.font = '700 26px "Noto Sans Devanagari", "Inter", sans-serif';
          const fLines = wrapLines(ctx, cleanMathText(entry.formula), contentWidth - 40);
          fLines.forEach((t) =>
            styledLines.push({
              text: t,
              color: '#065F46',
              font: '700 26px "Noto Sans Devanagari", "Inter", sans-serif',
            })
          );
          if (entry.meaning) {
            ctx.font = '400 23px "Noto Sans Devanagari", "Inter", sans-serif';
            const mLines = wrapLines(ctx, cleanMathText(entry.meaning), contentWidth - 40);
            mLines.forEach((t) =>
              styledLines.push({
                text: t,
                color: '#334155',
                font: '400 23px "Noto Sans Devanagari", "Inter", sans-serif',
              })
            );
          }
        }
      } else {
        ctx.font = '600 26px "Noto Sans Devanagari", "Inter", sans-serif';
        for (const rawLine of block.lines) {
          const wrapped = wrapLines(ctx, cleanMathText(rawLine), contentWidth - 40);
          wrapped.forEach((t) =>
            styledLines.push({
              text: t,
              color: '#065F46',
              font: '600 26px "Noto Sans Devanagari", "Inter", sans-serif',
            })
          );
        }
      }

      drawLeftBarSection({
        barColor: '#10B981',
        bgColor: '#ECFDF5',
        titleColor: '#047857',
        title: cleanMathText(block.title || 'मुख्य सूत्र (Formula)'),
        lines: styledLines,
      });
    } else if (block.type === 'example') {
      const styledLines: Array<{ text: string; color?: string; font?: string }> = [];
      ctx.font = '600 25px "Noto Sans Devanagari", "Inter", sans-serif';
      if (block.question) {
        wrapLines(ctx, cleanMathText(block.question), contentWidth - 40).forEach((t) =>
          styledLines.push({
            text: t,
            color: '#0F172A',
            font: '600 25px "Noto Sans Devanagari", "Inter", sans-serif',
          })
        );
      }
      ctx.font = '400 24px "Noto Sans Devanagari", "Inter", sans-serif';
      if (block.steps && block.steps.length > 0) {
        block.steps.forEach((step, idx) => {
          wrapLines(ctx, `${idx + 1}. ${cleanMathText(step)}`, contentWidth - 40).forEach((t) =>
            styledLines.push({
              text: t,
              color: '#1E293B',
              font: '400 24px "Noto Sans Devanagari", "Inter", sans-serif',
            })
          );
        });
      }
      if (block.answer) {
        ctx.font = '700 25px "Noto Sans Devanagari", "Inter", sans-serif';
        wrapLines(ctx, `उत्तर: ${cleanMathText(block.answer)}`, contentWidth - 40).forEach((t) =>
          styledLines.push({
            text: t,
            color: '#047857',
            font: '700 25px "Noto Sans Devanagari", "Inter", sans-serif',
          })
        );
      }
      if (styledLines.length === 0) {
        ctx.font = '400 25px "Noto Sans Devanagari", "Inter", sans-serif';
        if (block.segments?.length) {
          wrapLines(ctx, segmentsToPlainText(block.segments), contentWidth - 40).forEach((t) =>
            styledLines.push({ text: t })
          );
        }
        if (block.items?.length) {
          block.items.forEach((item, i) => {
            wrapLines(ctx, `${i + 1}. ${segmentsToPlainText(item)}`, contentWidth - 40).forEach(
              (t) => styledLines.push({ text: t })
            );
          });
        }
      }

      drawLeftBarSection({
        barColor: '#8B5CF6',
        titleColor: '#6D28D9',
        title: cleanMathText(block.title || 'उदाहरण (Solved Example)'),
        lines: styledLines,
      });
    } else if (block.type === 'experiment') {
      const styledLines: Array<{ text: string; color?: string; font?: string }> = [];
      const fields: Array<[string, string | undefined]> = [
        ['सामग्री', block.materials],
        ['विधि', block.method],
        ['प्रेक्षण', block.observation],
        ['निष्कर्ष', block.conclusion],
      ];
      ctx.font = '400 24px "Noto Sans Devanagari", "Inter", sans-serif';
      for (const [label, val] of fields) {
        if (!val?.trim()) continue;
        wrapLines(ctx, `${label}: ${cleanMathText(val)}`, contentWidth - 40).forEach((t) =>
          styledLines.push({
            text: t,
            color: '#1E293B',
            font: '400 24px "Noto Sans Devanagari", "Inter", sans-serif',
          })
        );
      }
      drawLeftBarSection({
        barColor: '#14B8A6',
        bgColor: '#F0FDFA',
        titleColor: '#0F766E',
        title: cleanMathText(block.title || 'प्रयोग (Experiment)'),
        lines: styledLines,
      });
    } else if (block.type === 'table') {
      const colCount = Math.max(1, block.headers.length);
      const colW = contentWidth / colCount;
      if (block.title) {
        ensureSpace(50);
        ctx.fillStyle = '#1D4ED8';
        ctx.font = '700 24px "Noto Sans Devanagari", "Inter", sans-serif';
        ctx.fillText(cleanMathText(block.title), marginX, y);
        y += 34;
      }

      const drawRow = (cells: string[], isHeader: boolean, rowIndex: number) => {
        ctx.font = isHeader
          ? '700 22px "Noto Sans Devanagari", "Inter", sans-serif'
          : '400 22px "Noto Sans Devanagari", "Inter", sans-serif';
        const wrappedCols = cells.map((c) => wrapLines(ctx, cleanMathText(c), colW - 24));
        const maxLines = Math.max(1, ...wrappedCols.map((l) => l.length));
        const rowH = maxLines * 34 + 20;
        ensureSpace(rowH + 6);

        ctx.fillStyle = isHeader ? '#EFF6FF' : rowIndex % 2 === 1 ? '#F8FAFC' : '#FFFFFF';
        ctx.fillRect(marginX, y - 22, contentWidth, rowH);
        ctx.strokeStyle = '#CBD5E1';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(marginX, y - 22, contentWidth, rowH);

        for (let c = 0; c < colCount; c++) {
          if (c > 0) {
            ctx.beginPath();
            ctx.moveTo(marginX + c * colW, y - 22);
            ctx.lineTo(marginX + c * colW, y - 22 + rowH);
            ctx.stroke();
          }
          ctx.fillStyle = isHeader ? '#0F172A' : '#1E293B';
          const colLines = wrappedCols[c] || [''];
          colLines.forEach((line, lIdx) => {
            ctx.fillText(line, marginX + c * colW + 12, y + 6 + lIdx * 34);
          });
        }
        y += rowH;
      };

      drawRow(block.headers, true, 0);
      block.rows.forEach((row, rIdx) => drawRow(row, false, rIdx));
      y += 22;
    } else if (block.type === 'diagram_3d') {
      const boxH = 380;
      ensureSpace(boxH + 24);
      const meta = SHAPE_3D_META[block.shape] || SHAPE_3D_META.cube;
      const title = cleanMathText(block.title || meta.hindiName);

      ctx.fillStyle = '#F8FAFC';
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 2;
      roundRect(ctx, marginX, y - 20, contentWidth, boxH, 16);
      ctx.fill();
      ctx.stroke();

      const dataUrl = renderShape3DDataUrl(block.shape, 640, 380);
      const img = dataUrl ? await loadImageWithTimeout(dataUrl, 2000) : null;
      if (img) {
        const drawW = 500;
        const drawH = 295;
        ctx.drawImage(img, marginX + (contentWidth - drawW) / 2, y - 6, drawW, drawH);
      }

      ctx.fillStyle = '#0F172A';
      ctx.font = '700 24px "Noto Sans Devanagari", "Inter", sans-serif';
      ctx.fillText(title, marginX + 24, y + boxH - 54);
      ctx.fillStyle = '#64748B';
      ctx.font = '400 20px "Noto Sans Devanagari", "Inter", sans-serif';
      ctx.fillText(meta.summary, marginX + 24, y + boxH - 26);
      y += boxH + 16;
    } else if (block.type === 'diagram_svg') {
      const boxH = 400;
      ensureSpace(boxH + 24);
      const title = cleanMathText(block.title || 'Diagram');

      ctx.fillStyle = '#FFFFFF';
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 2;
      roundRect(ctx, marginX, y - 20, contentWidth, boxH, 16);
      ctx.fill();
      ctx.stroke();

      const img = await rasterizeSvgForPdf(block.svg);
      if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
        const maxW = contentWidth - 80;
        const maxH = 290;
        const scale = Math.min(maxW / img.naturalWidth, maxH / img.naturalHeight);
        const drawW = img.naturalWidth * scale;
        const drawH = img.naturalHeight * scale;
        ctx.drawImage(
          img,
          marginX + (contentWidth - drawW) / 2,
          y - 2 + (maxH - drawH) / 2,
          drawW,
          drawH
        );
      }

      ctx.fillStyle = '#0F172A';
      ctx.font = '700 24px "Noto Sans Devanagari", "Inter", sans-serif';
      ctx.fillText(title, marginX + 24, y + boxH - 54);
      if (block.steps[0]) {
        ctx.fillStyle = '#64748B';
        ctx.font = '400 20px "Noto Sans Devanagari", "Inter", sans-serif';
        ctx.fillText(cleanMathText(block.steps[0]).slice(0, 78), marginX + 24, y + boxH - 26);
      }
      y += boxH + 16;
    } else if (block.type === 'diagram_blueprint') {
      const stepsToPrint = (block.steps || []).slice(0, 6);
      const boxH = 84 + stepsToPrint.length * 36;
      ensureSpace(boxH + 24);
      const title = cleanMathText(block.title || block.blueprint?.title || 'Interactive Diagram');

      ctx.fillStyle = '#F8FAFC';
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 2;
      roundRect(ctx, marginX, y - 20, contentWidth, boxH, 16);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#0F172A';
      ctx.font = '700 24px "Noto Sans Devanagari", "Inter", sans-serif';
      ctx.fillText(title, marginX + 24, y + 18);

      ctx.fillStyle = '#334155';
      ctx.font = '400 20px "Noto Sans Devanagari", "Inter", sans-serif';
      stepsToPrint.forEach((st, sIdx) => {
        ctx.fillText(
          `${sIdx + 1}. ${cleanMathText(st).slice(0, 78)}`,
          marginX + 28,
          y + 58 + sIdx * 34
        );
      });
      y += boxH + 16;
    } else if (block.type === 'revision') {
      ensureSpace(90);
      y += 10;
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.45)';
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(marginX, y - 24);
      ctx.lineTo(pageWidth - marginX, y - 24);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = '#047857';
      ctx.font = '700 26px "Noto Sans Devanagari", "Inter", sans-serif';
      ctx.fillText(cleanMathText(block.title || '2-Minute Quick Revision'), marginX, y + 10);
      y += 48;

      ctx.font = '400 24px "Noto Sans Devanagari", "Inter", sans-serif';
      for (const item of block.items) {
        const lines = wrapLines(ctx, segmentsToPlainText(item), contentWidth - 40);
        for (let i = 0; i < lines.length; i++) {
          ensureSpace(40);
          if (i === 0) {
            ctx.fillStyle = '#10B981';
            ctx.fillText('✓', marginX + 4, y);
            ctx.fillStyle = '#1E293B';
          }
          ctx.fillText(lines[i], marginX + 36, y);
          y += 40;
        }
        y += 4;
      }
      y += 10;
    }
  }

  onProgress?.(75);

  const pdf = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'a4',
    compress: true,
  });

  const pdfW = pdf.internal.pageSize.getWidth();
  const pdfH = pdf.internal.pageSize.getHeight();

  pages.forEach((canvas, idx) => {
    if (idx > 0) pdf.addPage();
    const imgData = canvas.toDataURL('image/jpeg', 0.9);
    pdf.addImage(imgData, 'JPEG', 0, 0, pdfW, pdfH);
  });

  onProgress?.(95);

  const filename = buildPdfFilename(siteName, note);
  pdf.save(filename);
  onProgress?.(100);
  return filename;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
