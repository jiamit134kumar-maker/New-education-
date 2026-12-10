import type {
  DiagramArchetype,
  DiagramBlueprint,
  FormulaEntry,
  NoteBlock,
  NoteInlineSegment,
  NotePayload,
  Shape3DType,
} from '../types';

const VALID_ARCHETYPES = new Set<DiagramArchetype>([
  'number_line',
  'geometry_or_graph',
  'flowchart',
  'process_cycle',
  'hierarchy_tree',
  'timeline',
  'comparison_split',
]);

const VALID_3D_SHAPES = new Set<Shape3DType>([
  'cube',
  'cuboid',
  'cylinder',
  'cone',
  'sphere',
  'prism',
  'pyramid',
]);

const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'defs',
  'lineargradient',
  'radialgradient',
  'stop',
  'marker',
  'clippath',
  'title',
  'desc',
]);

const ALLOWED_SVG_ATTRS = new Set([
  'viewbox',
  'xmlns',
  'id',
  'class',
  'data-step',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-miterlimit',
  'paint-order',
  'opacity',
  'transform',
  'd',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'fx',
  'fy',
  'r',
  'rx',
  'ry',
  'width',
  'height',
  'points',
  'pathlength',
  'font-size',
  'font-weight',
  'font-family',
  'text-anchor',
  'dominant-baseline',
  'dx',
  'dy',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientunits',
  'spreadmethod',
  'markerwidth',
  'markerheight',
  'refx',
  'refy',
  'orient',
  'marker-end',
  'marker-start',
  'clip-path',
  'preserveaspectratio',
]);

/**
 * Automatic Repetition-Loop Scrubber:
 * Detects and truncates any LLM repetition loop (>= 4 consecutive repeated words/clauses/lines,
 * e.g. "— चलो। — ठीक। — बस। — हो गया। — चलो। — ठीक। ...") before parsing.
 */
export function scrubRepetitionLoop(raw: string): string {
  if (!raw || typeof raw !== 'string') return '';

  // 1. Strip hidden LLM reasoning <think>...</think> (including truncated unclosed <think>...)
  //    plus normalize line endings & stray markdown fences
  let text = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .replace(/\r\n/g, '\n')
    .replace(/^```(?:json|text|markdown|txt)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  // 2. Truncate Hindi/punctuation filler loops (e.g. "— चलो। — ठीक। — बस।" repeated or >= 4 consecutive short em-dash clauses)
  const fillerLoopMatch = text.match(/(?:[—–-]\s*[^\n—–-]{1,22}[।.!?,]?\s*){5,}/);
  if (fillerLoopMatch && typeof fillerLoopMatch.index === 'number') {
    text = text.slice(0, fillerLoopMatch.index).trim();
  }

  // 3. Detect any 2-80 char substring repeated 4+ times consecutively anywhere in the text
  const repeatedChunkMatch = text.match(/(.{3,80}?)\1{3,}/s);
  if (repeatedChunkMatch && typeof repeatedChunkMatch.index === 'number') {
    const keepOne = repeatedChunkMatch[1];
    text = (text.slice(0, repeatedChunkMatch.index) + keepOne).trim();
  }

  // 4. Line-level deduplication: if the exact same non-empty line appears 4+ times consecutively, stop loop
  const lines = text.split('\n');
  const cleanLines: string[] = [];
  let prevNorm = '';
  let repeatRun = 0;

  for (const line of lines) {
    const norm = line.trim().toLowerCase();
    if (norm && norm === prevNorm) {
      repeatRun += 1;
      if (repeatRun >= 3) {
        break;
      }
      continue;
    }
    repeatRun = 0;
    prevNorm = norm;
    cleanLines.push(line);
  }

  return cleanLines.join('\n').trim();
}

/**
 * Multi-Line KaTeX Block Pre-Pass (`mergeMultilineLatexBlocks`):
 * Runs BEFORE splitting lines in `parseFlatTagNote` and `convertPlainProseToBlocks`.
 * - Collapses multi-line `$$ ... $$` blocks onto a single intact line so equations
 *   never break into separate bullet points.
 * - Collapses multi-line `\begin{cases}...\end{cases}` / `\begin{aligned}...\end{aligned}`
 *   / `\begin{array}...\end{array}` / `\begin{matrix}...\end{matrix}` blocks onto a
 *   single intact `$$...$$` display-math block, auto-repairing missing leading `$$` or stray trailing `$$`.
 */
export function mergeMultilineLatexBlocks(rawText: string): string {
  if (!rawText || typeof rawText !== 'string') return '';

  let text = rawText.replace(/\r\n/g, '\n');

  // 1. Merge multi-line or orphaned \begin{cases|aligned|align|array|pmatrix|bmatrix|vmatrix|matrix}...\end{...}
  //    (handles `\begin{cases}\n a_1x + b_1y = c_1 \\ \n a_2x + b_2y = c_2 \n \end{cases}$$` cleanly!)
  text = text.replace(
    /(\$\$?)?[ \t]*(\\begin\{(cases|aligned|align\*?|array|pmatrix|bmatrix|vmatrix|matrix)\}[\s\S]*?\\end\{\3\})[ \t]*(\$\$?)?/g,
    (_full, _openDelim: string | undefined, envBody: string) => {
      const collapsed = envBody
        .split('\n')
        .map((line) => line.replace(/^\s*(?:[-•*▪]\s+|\d+[.)]\s+)/, '').trim())
        .filter(Boolean)
        .join(' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
      return `\n$$${collapsed}$$\n`;
    }
  );

  // 2. Merge multi-line paired $$ ... $$ blocks onto a single clean line
  text = text.replace(/\$\$([\s\S]*?)\$\$/g, (_full, inner: string) => {
    const collapsed = inner
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (!collapsed) return '';
    return `$$${collapsed}$$`;
  });

  // 3. Clean stray orphaned `$$` on lines that only contain `$$`
  text = text.replace(/^[ \t]*\$\$[ \t]*$/gm, '');

  // 4. Clean excessive blank lines created during normalization
  return text.replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Strict XSS-safe & Offline-safe Inline SVG Sanitizer.
 * - Strips <script>, <iframe>, <foreignObject>, <object>, <embed>, <image>, <use>, <style>, <filter>, <feGaussianBlur>
 * - Strips all on* event handlers and external http/https/javascript/data URLs
 * - Removes heavy black-blob text strokes & enforces crisp readable text labels
 * - Guarantees a valid viewBox="0 0 360 280"
 * - Returns null if the SVG is malformed or empty so broken diagrams gracefully hide
 */
export function sanitizeSvgMarkup(rawSvg: string): string | null {
  if (!rawSvg || typeof rawSvg !== 'string') return null;

  const startIdx = rawSvg.search(/<svg[\s>]/i);
  const endIdx = rawSvg.search(/<\/svg\s*>/i);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) return null;

  let svg = rawSvg.slice(startIdx, endIdx + 6).trim();

  // Strip dangerous container elements AND heavy GPU-blocking <filter>/<feGaussianBlur> chains
  svg = svg
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<filter[\s\S]*?<\/filter>/gi, '')
    .replace(/<fe[a-zA-Z]+[\s\S]*?(?:<\/fe[a-zA-Z]+>|\/?>)/gi, '')
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object[\s\S]*?<\/object>/gi, '')
    .replace(/<embed[\s\S]*?(?:<\/embed>|\/?>)/gi, '')
    .replace(/<image[\s\S]*?(?:<\/image>|\/?>)/gi, '')
    .replace(/<use[\s\S]*?(?:<\/use>|\/?>)/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  // Reconstruct tags strictly from the whitelist of SVG tags & attributes
  let rootHasViewBox = false;
  let validTagCount = 0;

  const sanitized = svg.replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^>]*?)(\/?)>/g,
    (_full, slash: string, rawTagName: string, rawAttrs: string, selfClose: string) => {
      const lowerTag = rawTagName.toLowerCase();
      if (!ALLOWED_SVG_TAGS.has(lowerTag)) {
        return '';
      }
      if (slash === '/') {
        return `</${rawTagName}>`;
      }

      validTagCount += 1;
      const safeAttrs: string[] = [];
      const attrRegex = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let m: RegExpExecArray | null;

      while ((m = attrRegex.exec(rawAttrs)) !== null) {
        const attrName = m[1];
        const lowerAttr = attrName.toLowerCase();
        const attrVal = (m[2] ?? m[3] ?? '').trim();

        // Block event handlers & unsafe URLs unconditionally
        if (lowerAttr.startsWith('on')) continue;
        if (lowerAttr === 'href' || lowerAttr === 'xlink:href' || lowerAttr === 'src') continue;
        if (!ALLOWED_SVG_ATTRS.has(lowerAttr)) continue;

        // Block javascript:, data:, http:, https: or external url() inside any attribute
        if (/(?:javascript:|data:|vbscript:|https?:\/\/)/i.test(attrVal)) continue;
        if (/url\s*\(/i.test(attrVal) && !/^url\(\s*#[a-zA-Z0-9_-]+\s*\)$/i.test(attrVal)) {
          continue;
        }

        // Remove hardcoded pixel width/height on root <svg> so it scales responsively
        if (lowerTag === 'svg' && (lowerAttr === 'width' || lowerAttr === 'height')) {
          continue;
        }
        if (lowerTag === 'svg' && lowerAttr === 'viewbox') {
          rootHasViewBox = true;
        }

        const escapedVal = attrVal.replace(/"/g, '&quot;');
        safeAttrs.push(`${attrName}="${escapedVal}"`);
      }

      if (lowerTag === 'svg') {
        if (!rootHasViewBox) {
          safeAttrs.push('viewBox="0 0 360 280"');
        }
        if (!safeAttrs.some((a) => a.toLowerCase().startsWith('xmlns='))) {
          safeAttrs.push('xmlns="http://www.w3.org/2000/svg"');
        }
        if (!safeAttrs.some((a) => a.toLowerCase().startsWith('preserveaspectratio='))) {
          safeAttrs.push('preserveAspectRatio="xMidYMid meet"');
        }
      }

      const attrStr = safeAttrs.length > 0 ? ` ${safeAttrs.join(' ')}` : '';
      return `<${rawTagName}${attrStr}${selfClose ? ' /' : ''}>`;
    }
  );

  // Strip unwanted full-canvas / dark card background <rect> panels so every SVG stays 100% transparent & borderless
  const vbMatch = sanitized.match(/<svg[^>]*\bviewBox\s*=\s*"([^"]+)"/i);
  const vbParts = vbMatch ? vbMatch[1].trim().split(/[\s,]+/).map(Number) : [];
  const vbWidth = vbParts.length === 4 && Number.isFinite(vbParts[2]) && vbParts[2] > 0 ? vbParts[2] : 360;
  const vbHeight = vbParts.length === 4 && Number.isFinite(vbParts[3]) && vbParts[3] > 0 ? vbParts[3] : 280;

  const borderlessSvg = sanitized.replace(
    /<rect\b([^>]*?)(?:\/>|>\s*<\/rect>)/gi,
    (fullRect, attrs: string) => {
      const getAttr = (name: string): string => {
        const match = attrs.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i'));
        return match ? match[1].trim() : '';
      };

      const fillVal = getAttr('fill').toLowerCase();
      // Never strip hollow wireframe rectangles (e.g. real Math geometry shapes with fill="none")
      if (fillVal === 'none' || fillVal === 'transparent') return fullRect;

      const rawW = getAttr('width');
      const rawH = getAttr('height');
      const isFullPercent =
        rawW === '100%' || rawH === '100%' || (rawW.endsWith('%') && parseFloat(rawW) >= 75);
      const numW = parseFloat(rawW);
      const numH = parseFloat(rawH);
      const numX = parseFloat(getAttr('x') || '0');
      const numY = parseFloat(getAttr('y') || '0');

      const coversCanvas =
        isFullPercent ||
        (Number.isFinite(numW) &&
          Number.isFinite(numH) &&
          numW >= vbWidth * 0.72 &&
          numH >= vbHeight * 0.65 &&
          numX <= vbWidth * 0.2 &&
          numY <= vbHeight * 0.2);

      return coversCanvas ? '' : fullRect;
    }
  );

  // Repair <line> elements whose stroke is url(#...) (0-height objectBoundingBox bug -> invisible in Chrome/Android!), missing, or dark
  const DARK_OR_INVALID_STROKES = new Set([
    '',
    'none',
    'transparent',
    '#000',
    '#000000',
    '#111',
    '#111111',
    '#111827',
    '#0f172a',
    '#1e293b',
    '#0b0b0e',
    'black',
  ]);

  const axisRepairedSvg = borderlessSvg.replace(
    /<line\b([^>]*?)\s*(\/?)>/gi,
    (_full, rawAttrs: string, selfClose: string) => {
      let attrs = rawAttrs;
      const strokeMatch = attrs.match(/\bstroke\s*=\s*"([^"]*)"/i);
      const strokeVal = strokeMatch ? strokeMatch[1].trim().toLowerCase() : '';
      const needsSolidStroke =
        !strokeMatch ||
        strokeVal.startsWith('url(#') ||
        DARK_OR_INVALID_STROKES.has(strokeVal);

      if (needsSolidStroke) {
        if (strokeMatch) {
          attrs = attrs.replace(/\bstroke\s*=\s*"[^"]*"/i, 'stroke="#E2E8F0"');
        } else {
          attrs += ' stroke="#E2E8F0"';
        }
        const swMatch = attrs.match(/\bstroke-width\s*=\s*"([^"]*)"/i);
        const swNum = swMatch ? parseFloat(swMatch[1]) : 0;
        if (!swMatch) {
          attrs += ' stroke-width="3.5"';
        } else if (!Number.isFinite(swNum) || swNum < 2.5) {
          attrs = attrs.replace(/\bstroke-width\s*=\s*"[^"]*"/i, 'stroke-width="3.5"');
        }
        if (!/\bstroke-linecap\s*=/i.test(attrs)) {
          attrs += ' stroke-linecap="round"';
        }
      }

      // Strip stuck opacity="0" or stroke-dashoffset on non-animated lines
      const classMatch = attrs.match(/\bclass\s*=\s*"([^"]*)"/i);
      const cls = classMatch ? classMatch[1] : '';
      const isAnimatedFlow = /\b(?:flow-arrow|wave-line)\b/.test(cls);
      if (!isAnimatedFlow) {
        attrs = attrs
          .replace(/\bstroke-dashoffset\s*=\s*"[^"]*"/gi, '')
          .replace(/\bopacity\s*=\s*"0(?:\.0+)?"/gi, 'opacity="1"');
      }

      return `<line${attrs}${selfClose ? ' /' : ''}>`;
    }
  );

  // Must contain at least root <svg> plus 2 real drawing primitives
  if (validTagCount < 3 || !axisRepairedSvg.startsWith('<svg') || !axisRepairedSvg.endsWith('</svg>')) {
    return null;
  }

  return axisRepairedSvg;
}

const SVG_DARK_INK_SET = new Set([
  '',
  'none',
  'transparent',
  '#000',
  '#000000',
  '#111',
  '#111111',
  '#111827',
  '#0f172a',
  '#1e293b',
  '#0b0b0e',
  'black',
]);

function isStraightAxisPath(d: string): { horizontal: boolean; vertical: boolean; x1: number; y1: number; x2: number; y2: number } | null {
  const clean = d.trim();
  // Match simple straight-line path: M x1 y1 L x2 y2  OR  M x1 y1 H x2  OR  M x1 y1 V y2
  const mlMatch = clean.match(
    /^M\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)\s*L\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)\s*$/i
  );
  if (mlMatch) {
    const x1 = parseFloat(mlMatch[1]);
    const y1 = parseFloat(mlMatch[2]);
    const x2 = parseFloat(mlMatch[3]);
    const y2 = parseFloat(mlMatch[4]);
    return {
      horizontal: Math.abs(y1 - y2) <= 3 && Math.abs(x2 - x1) >= 20,
      vertical: Math.abs(x1 - x2) <= 3 && Math.abs(y2 - y1) >= 20,
      x1,
      y1,
      x2,
      y2,
    };
  }
  const mhMatch = clean.match(
    /^M\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)\s*H\s*(-?\d+(?:\.\d+)?)\s*$/i
  );
  if (mhMatch) {
    const x1 = parseFloat(mhMatch[1]);
    const y1 = parseFloat(mhMatch[2]);
    const x2 = parseFloat(mhMatch[3]);
    return { horizontal: Math.abs(x2 - x1) >= 20, vertical: false, x1, y1, x2, y2: y1 };
  }
  const mvMatch = clean.match(
    /^M\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)\s*V\s*(-?\d+(?:\.\d+)?)\s*$/i
  );
  if (mvMatch) {
    const x1 = parseFloat(mvMatch[1]);
    const y1 = parseFloat(mvMatch[2]);
    const y2 = parseFloat(mvMatch[3]);
    return { horizontal: false, vertical: Math.abs(y2 - y1) >= 20, x1, y1, x2: x1, y2 };
  }
  return null;
}

/**
 * Full DOM-level Diagram SVG Sanitizer & Number-Line Axis Safeguard used across ALL
 * Maths, Science, SST, and History SVGs (and pre-warmed into IndexedDB for 0ms launch):
 * 1) Runs XSS & borderless background-rect sanitizer first.
 * 2) Repairs every <line> and straight axis <path> whose stroke is `url(#...)` (0-height Chrome bug),
 *    missing, or dark ink -> solid high-contrast `#E2E8F0`, `stroke-width="3.5"`, `stroke-linecap="round"`.
 * 3) Strips stuck `opacity="0"` or `stroke-dashoffset` hiding Step 1 axes.
 * 4) Smart Number Line Safeguard: if the SVG shows number-line ticks (`-1`, `0`, `1`, fractions)
 *    without a visible continuous horizontal axis line spanning across them, injects a clean solid
 *    horizontal `<line>` behind the ticks on Step 1 so a Number Line can NEVER render without its line!
 * 5) Ensures progressive `data-step` grouping for legacy SVGs.
 */
export function sanitizeDiagramSvg(rawSvg: string, totalSteps = 1): string {
  const baseSafe = sanitizeSvgMarkup(rawSvg);
  if (!baseSafe) return '';

  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    return baseSafe;
  }

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(baseSafe, 'image/svg+xml');
    const svgEl = doc.querySelector('svg');
    if (!svgEl || doc.querySelector('parsererror')) return baseSafe;

    svgEl.removeAttribute('width');
    svgEl.removeAttribute('height');
    if (!svgEl.getAttribute('preserveAspectRatio')) {
      svgEl.setAttribute('preserveAspectRatio', 'xMidYMid meet');
    }

    const vbRaw = (svgEl.getAttribute('viewBox') || '0 0 360 280').trim();
    const vbParts = vbRaw.split(/[\s,]+/).map(Number);
    const vbW = vbParts.length === 4 && Number.isFinite(vbParts[2]) && vbParts[2] > 0 ? vbParts[2] : 360;
    const vbH = vbParts.length === 4 && Number.isFinite(vbParts[3]) && vbParts[3] > 0 ? vbParts[3] : 280;

    // 1. Strip any full-canvas background <rect> panels (preserving hollow wireframe geometry rects)
    for (const rect of Array.from(svgEl.querySelectorAll('rect'))) {
      if (rect.closest('defs, clipPath, mask')) continue;
      const fill = (rect.getAttribute('fill') || '').trim().toLowerCase();
      if (fill === 'none' || fill === 'transparent') continue;
      const rawW = (rect.getAttribute('width') || '').trim();
      const rawH = (rect.getAttribute('height') || '').trim();
      const isPercentBg =
        rawW === '100%' || rawH === '100%' || (rawW.endsWith('%') && parseFloat(rawW) >= 75);
      const w = parseFloat(rawW);
      const h = parseFloat(rawH);
      const x = parseFloat(rect.getAttribute('x') || '0');
      const y = parseFloat(rect.getAttribute('y') || '0');
      const coversCanvas =
        isPercentBg ||
        (Number.isFinite(w) &&
          Number.isFinite(h) &&
          w >= vbW * 0.72 &&
          h >= vbH * 0.65 &&
          x <= vbW * 0.2 &&
          y <= vbH * 0.2);
      if (coversCanvas) rect.remove();
    }

    // 2. Normalize data-step="0" -> "1"
    svgEl.querySelectorAll('[data-step="0"]').forEach((el) => {
      el.setAttribute('data-step', '1');
    });

    // 3. Repair every <line> and straight axis <path> (fixes invisible stroke="url(#...)" & dark/stuck axes)
    let hasMainHorizontalAxis = false;

    const repairAxisStroke = (el: Element, isLongAxis: boolean) => {
      const stroke = (el.getAttribute('stroke') || '').trim().toLowerCase();
      const cls = el.getAttribute('class') || '';
      const isAnimatedFlow = /\b(?:flow-arrow|wave-line)\b/.test(cls);

      if (stroke.startsWith('url(#') || SVG_DARK_INK_SET.has(stroke)) {
        el.setAttribute('stroke', '#E2E8F0');
        el.setAttribute('stroke-linecap', 'round');
        const sw = parseFloat(el.getAttribute('stroke-width') || '0');
        if (!Number.isFinite(sw) || sw < (isLongAxis ? 3.5 : 2.5)) {
          el.setAttribute('stroke-width', isLongAxis ? '3.5' : '2.8');
        }
      } else if (isLongAxis) {
        const sw = parseFloat(el.getAttribute('stroke-width') || '0');
        if (!Number.isFinite(sw) || sw < 3) {
          el.setAttribute('stroke-width', '3.5');
        }
        if (!el.getAttribute('stroke-linecap')) {
          el.setAttribute('stroke-linecap', 'round');
        }
      }

      if (!isAnimatedFlow) {
        el.removeAttribute('stroke-dashoffset');
        if (el.getAttribute('opacity') === '0') {
          el.setAttribute('opacity', '1');
        }
      }
    };

    const tickVerticalYs: number[] = [];
    const tickVerticalXs: number[] = [];

    for (const line of Array.from(svgEl.querySelectorAll('line'))) {
      const x1 = parseFloat(line.getAttribute('x1') || '0');
      const y1 = parseFloat(line.getAttribute('y1') || '0');
      const x2 = parseFloat(line.getAttribute('x2') || '0');
      const y2 = parseFloat(line.getAttribute('y2') || '0');
      const dx = Math.abs(x2 - x1);
      const dy = Math.abs(y2 - y1);
      const isLongHorizontal = dx >= vbW * 0.45 && dy <= 4;
      const isLongVertical = dy >= vbH * 0.45 && dx <= 4;

      repairAxisStroke(line, isLongHorizontal || isLongVertical);

      if (isLongHorizontal) {
        hasMainHorizontalAxis = true;
        // Make sure the main horizontal axis is visible immediately on Step 1
        const stepAncestor = line.closest('[data-step]');
        if (stepAncestor && stepAncestor.getAttribute('data-step') !== '1') {
          line.setAttribute('data-step', '1');
        }
      } else if (dx <= 2 && dy >= 5 && dy <= 28) {
        // Likely a vertical tick mark on a Number Line
        tickVerticalYs.push((y1 + y2) / 2);
        tickVerticalXs.push((x1 + x2) / 2);
      }
    }

    for (const pathEl of Array.from(svgEl.querySelectorAll('path'))) {
      const d = pathEl.getAttribute('d') || '';
      const straight = isStraightAxisPath(d);
      if (straight && (straight.horizontal || straight.vertical)) {
        const dx = Math.abs(straight.x2 - straight.x1);
        const dy = Math.abs(straight.y2 - straight.y1);
        const isLongHoriz = straight.horizontal && dx >= vbW * 0.45;
        const isLongVert = straight.vertical && dy >= vbH * 0.45;
        repairAxisStroke(pathEl, isLongHoriz || isLongVert);
        if (isLongHoriz) {
          hasMainHorizontalAxis = true;
        }
      } else {
        const stroke = (pathEl.getAttribute('stroke') || '').trim().toLowerCase();
        if (SVG_DARK_INK_SET.has(stroke) && stroke !== '' && stroke !== 'none') {
          pathEl.setAttribute('stroke', '#E2E8F0');
        }
      }
    }

    // Strip heavy filter attributes & fix black-blob <text> / <tspan> labels permanently
    svgEl.querySelectorAll('filter, feGaussianBlur, feDropShadow').forEach((el) => el.remove());
    svgEl.querySelectorAll('[filter]').forEach((el) => el.removeAttribute('filter'));

    const cleanSvgTextEl = (el: Element) => {
      // Permanently eliminate black-blob stroke halos on text
      const strokeVal = (el.getAttribute('stroke') || '').trim().toLowerCase();
      const swVal = parseFloat(el.getAttribute('stroke-width') || '0');
      if (
        SVG_DARK_INK_SET.has(strokeVal) ||
        strokeVal === '#000' ||
        strokeVal === '#000000' ||
        strokeVal === 'black' ||
        (Number.isFinite(swVal) && swVal > 1)
      ) {
        el.removeAttribute('stroke');
        el.removeAttribute('stroke-width');
        el.removeAttribute('paint-order');
      }

      const fillVal = (el.getAttribute('fill') || '').trim().toLowerCase();
      if (!fillVal || SVG_DARK_INK_SET.has(fillVal)) {
        el.setAttribute('fill', '#F8FAFC');
      }

      const fsVal = parseFloat(el.getAttribute('font-size') || '0');
      if (!Number.isFinite(fsVal) || fsVal < 14) {
        el.setAttribute('font-size', '14');
      }
      if (!el.getAttribute('font-weight')) {
        el.setAttribute('font-weight', '600');
      }
      el.setAttribute('font-family', "system-ui, -apple-system, 'Noto Sans Devanagari', sans-serif");
    };

    // Also strip any stray raw $ delimiters inside SVG <text> labels
    const numericLabels: Array<{ x: number; y: number; text: string }> = [];
    for (const tspanEl of Array.from(svgEl.querySelectorAll('tspan'))) {
      cleanSvgTextEl(tspanEl);
    }
    for (const textEl of Array.from(svgEl.querySelectorAll('text'))) {
      cleanSvgTextEl(textEl);
      if (textEl.textContent && textEl.textContent.includes('$')) {
        textEl.textContent = textEl.textContent.replace(/\$+/g, '');
      }
      const txt = (textEl.textContent || '').trim();
      const tx = parseFloat(textEl.getAttribute('x') || 'NaN');
      const ty = parseFloat(textEl.getAttribute('y') || 'NaN');
      if (
        Number.isFinite(tx) &&
        Number.isFinite(ty) &&
        /^[+-]?\d+(?:\/\d+)?$/.test(txt)
      ) {
        numericLabels.push({ x: tx, y: ty, text: txt });
      }
    }

    // 4. Smart Number Line Safeguard: if ticks/labels indicate a Number Line with NO visible horizontal line, inject one!
    const hasZeroTick = numericLabels.some((l) => l.text === '0');
    const hasSignedOrAdjacentTick = numericLabels.some(
      (l) => l.text === '-1' || l.text === '1' || l.text === '-2' || l.text === '2' || l.text.includes('/')
    );
    const looksLikeNumberLine =
      (hasZeroTick && hasSignedOrAdjacentTick && numericLabels.length >= 2) ||
      tickVerticalYs.length >= 3;

    if (looksLikeNumberLine && !hasMainHorizontalAxis) {
      let axisY = Math.round(vbH * 0.52);
      if (tickVerticalYs.length >= 2) {
        // Median Y of vertical tick marks -> exact axis centerline!
        const sortedYs = [...tickVerticalYs].sort((a, b) => a - b);
        axisY = Math.round(sortedYs[Math.floor(sortedYs.length / 2)]);
      } else if (numericLabels.length >= 2) {
        // Labels typically sit ~18px below the horizontal axis line
        const sortedLabelYs = numericLabels.map((l) => l.y).sort((a, b) => a - b);
        axisY = Math.max(30, Math.round(sortedLabelYs[Math.floor(sortedLabelYs.length / 2)] - 18));
      }

      const allXs = [
        ...tickVerticalXs,
        ...numericLabels.map((l) => l.x),
      ].filter((x) => Number.isFinite(x));
      const minX = allXs.length > 0 ? Math.max(20, Math.min(...allXs) - 26) : 26;
      const maxX = allXs.length > 0 ? Math.min(vbW - 20, Math.max(...allXs) + 26) : vbW - 26;

      const ns = 'http://www.w3.org/2000/svg';
      const injectedLine = doc.createElementNS(ns, 'line');
      injectedLine.setAttribute('x1', String(Math.round(minX)));
      injectedLine.setAttribute('y1', String(axisY));
      injectedLine.setAttribute('x2', String(Math.round(maxX)));
      injectedLine.setAttribute('y2', String(axisY));
      injectedLine.setAttribute('stroke', '#E2E8F0');
      injectedLine.setAttribute('stroke-width', '3.5');
      injectedLine.setAttribute('stroke-linecap', 'round');
      injectedLine.setAttribute('data-step', '1');

      const step1Group = svgEl.querySelector('g[data-step="1"]');
      if (step1Group) {
        step1Group.insertBefore(injectedLine, step1Group.firstChild);
      } else {
        const defsEl = svgEl.querySelector('defs');
        if (defsEl && defsEl.nextSibling) {
          svgEl.insertBefore(injectedLine, defsEl.nextSibling);
        } else {
          svgEl.insertBefore(injectedLine, svgEl.firstChild);
        }
      }
    }

    // 5. Fallback grouping for legacy SVGs that lack explicit data-step attributes
    const existingSteps = svgEl.querySelectorAll('[data-step]');
    if (existingSteps.length === 0 && totalSteps > 1) {
      const skipTags = new Set(['defs', 'title', 'desc', 'metadata', 'style']);
      const drawables = Array.from(svgEl.children).filter(
        (el) => !skipTags.has(el.tagName.toLowerCase())
      );
      if (drawables.length > 0) {
        drawables.forEach((el, idx) => {
          const assignedStep = Math.min(
            totalSteps,
            Math.floor((idx * totalSteps) / drawables.length) + 1
          );
          el.setAttribute('data-step', String(assignedStep));
        });
      }
    }

    const serializer = new XMLSerializer();
    return serializer.serializeToString(svgEl);
  } catch {
    return baseSafe;
  }
}

/**
 * Preserves **bold** spans cleanly while removing stray markdown hashes/fences.
 * Keeps $...$ LaTeX intact for KaTeX rendering!
 */
export function parseBoldSegmentsPreserveMath(raw: unknown): NoteInlineSegment[] {
  const str = scrubRepetitionLoop(String(raw ?? ''))
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[`~]/g, '')
    .trim();

  if (!str) return [];

  const segments: NoteInlineSegment[] = [];
  const boldRegex = /\*\*([^*]+?)\*\*/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = boldRegex.exec(str)) !== null) {
    if (match.index > lastIndex) {
      const plain = str.slice(lastIndex, match.index).replace(/\*/g, '');
      if (plain) segments.push({ text: plain });
    }
    const boldText = match[1].replace(/\*/g, '').trim();
    if (boldText) {
      segments.push({ text: boldText, bold: true });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < str.length) {
    const tail = str.slice(lastIndex).replace(/\*/g, '');
    if (tail) segments.push({ text: tail });
  }

  return segments.filter((s) => s.text.length > 0);
}

function cleanHeaderLine(raw: string): string {
  return raw
    .replace(/\*\*([^*]+?)\*\*/g, '$1')
    .replace(/[*#_`~]/g, '')
    .trim();
}

function makeSlug(topic: string, fallback = 'notes'): string {
  const ascii = topic
    .toLowerCase()
    .replace(/[^a-z0-9\s_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2)
    .slice(0, 2)
    .join('_');
  if (ascii) return ascii.slice(0, 28);
  const fb = fallback
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  return fb || 'notes';
}

function resolveShapeKey(rawKey: string): Shape3DType | null {
  const key = rawKey.toLowerCase().trim();
  if (VALID_3D_SHAPES.has(key as Shape3DType)) return key as Shape3DType;
  if (key.includes('cuboid') || key.includes('घनाभ')) return 'cuboid';
  if (key.includes('cube') || key.includes('घन')) return 'cube';
  if (key.includes('cylinder') || key.includes('बेलन')) return 'cylinder';
  if (key.includes('cone') || key.includes('शंकु')) return 'cone';
  if (key.includes('sphere') || key.includes('गोला')) return 'sphere';
  if (key.includes('prism') || key.includes('प्रि')) return 'prism';
  if (key.includes('pyramid') || key.includes('पिरामिड')) return 'pyramid';
  return null;
}

const FLAT_TAG_REGEX =
  /\[\[(TITLE|HEADING|POINTS|DEF|FORMULA|EXAMPLE|VVI|TABLE|EXPERIMENT|SVG|REVISION|3D(?::[a-zA-Z0-9_\s-]+)?)\]\]/gi;

export function hasFlatSectionTags(text: string): boolean {
  if (!text) return false;
  return /\[\[(?:TITLE|HEADING|POINTS|DEF|FORMULA|EXAMPLE|VVI|TABLE|EXPERIMENT|SVG|REVISION|3D(?::[a-zA-Z0-9_\s-]+)?)\]\]/i.test(
    text
  );
}

/**
 * Parses the Clean Flat Section-Tag Note Format into strongly typed NoteBlock[] items.
 * Zero nested JSON -> immune to unclosed braces or JSON quote escaping crashes!
 */
export function parseFlatTagNote(
  rawInput: string,
  fallbackTopic = 'Chapter Notes',
  fallbackSlug = 'notes'
): NotePayload {
  const cleaned = mergeMultilineLatexBlocks(scrubRepetitionLoop(rawInput));
  const blocks: NoteBlock[] = [];
  let topicName = fallbackTopic;

  const matches: Array<{ tag: string; start: number; contentStart: number }> = [];
  FLAT_TAG_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = FLAT_TAG_REGEX.exec(cleaned)) !== null) {
    matches.push({
      tag: m[1].trim().toUpperCase(),
      start: m.index,
      contentStart: m.index + m[0].length,
    });
  }

  for (let i = 0; i < matches.length; i++) {
    const curr = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].start : cleaned.length;
    const rawBody = cleaned.slice(curr.contentStart, nextStart).trim();
    if (!rawBody) continue;

    if (curr.tag === 'TITLE') {
      const firstLine = cleanHeaderLine(rawBody.split('\n')[0] || '');
      if (firstLine) topicName = firstLine;
      continue;
    }

    if (curr.tag === 'HEADING') {
      const lines = rawBody
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const headingLine = cleanHeaderLine((lines[0] || '').replace(/^[★◆■●]+\s*/, ''));
      if (headingLine) blocks.push({ type: 'heading', text: headingLine });
      if (lines.length > 1) {
        const rest = lines.slice(1).join(' ');
        const segs = parseBoldSegmentsPreserveMath(rest);
        if (segs.length > 0) blocks.push({ type: 'paragraph', segments: segs });
      }
      continue;
    }

    if (curr.tag === 'POINTS') {
      const lines = rawBody
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const items: NoteInlineSegment[][] = [];
      for (const line of lines) {
        const isSubArrow = /^(?:➜|→|➔|->)\s*/.test(line);
        const stripped = isSubArrow
          ? `➜ ${line.replace(/^(?:➜|→|➔|->)\s*/, '').trim()}`
          : line.replace(/^(?:\d+[.)]\s+|[-•*▪]\s+)/, '').trim();
        const segs = parseBoldSegmentsPreserveMath(stripped);
        if (segs.length > 0) items.push(segs);
      }
      if (items.length > 0) {
        blocks.push({ type: 'bullets', items, ordered: false });
      }
      continue;
    }

    if (curr.tag === 'DEF') {
      const lines = rawBody
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      for (const line of lines) {
        const parts = line.split('::');
        if (parts.length >= 2) {
          const title = cleanHeaderLine(parts[0]);
          const body = parts.slice(1).join('::').trim();
          const segs = parseBoldSegmentsPreserveMath(body);
          if (segs.length > 0) {
            blocks.push({
              type: 'definition',
              title: title || 'परिभाषा (Definition)',
              segments: segs,
            });
          }
        } else {
          const segs = parseBoldSegmentsPreserveMath(line);
          if (segs.length > 0) {
            blocks.push({
              type: 'definition',
              title: 'परिभाषा (Definition)',
              segments: segs,
            });
          }
        }
      }
      continue;
    }

    if (curr.tag === 'FORMULA') {
      const lines = rawBody
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const entries: FormulaEntry[] = [];
      const plainLines: string[] = [];

      for (const line of lines) {
        const cleanLine = line.replace(/^(?:\d+[.)]\s+|[-•]\s+)/, '').trim();
        const parts = cleanLine.split('::').map((p) => p.trim());
        if (parts.length >= 3) {
          entries.push({
            label: cleanHeaderLine(parts[0]),
            formula: parts[1],
            meaning: parts.slice(2).join(' — ').trim(),
          });
          plainLines.push(`${cleanHeaderLine(parts[0])}: ${parts[1]} (${parts.slice(2).join(' ')})`);
        } else if (parts.length === 2) {
          entries.push({
            label: cleanHeaderLine(parts[0]),
            formula: parts[1],
          });
          plainLines.push(`${cleanHeaderLine(parts[0])}: ${parts[1]}`);
        } else if (cleanLine) {
          entries.push({ formula: cleanLine });
          plainLines.push(cleanLine);
        }
      }

      if (entries.length > 0) {
        blocks.push({
          type: 'formula',
          title: 'मुख्य सूत्र / नियम (Formulas)',
          lines: plainLines,
          entries,
        });
      }
      continue;
    }

    if (curr.tag === 'EXAMPLE') {
      // Format: प्रश्न :: दिया है -> सूत्र -> हल -> अंतिम उत्तर (or multi-line)
      const parts = rawBody.split('::').map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        const question = parts[0].replace(/^उदाहरण\s*\d*\s*[:：-]?\s*/i, '').trim();
        const solutionRaw = parts.slice(1).join('\n');
        const stepPieces = solutionRaw
          .split(/\s*->\s*|\s*→\s*|\n+/)
          .map((s) => s.trim())
          .filter(Boolean);
        let answer = '';
        const steps: string[] = [];
        for (const piece of stepPieces) {
          if (/^(?:अंतिम\s*)?उत्तर\s*[:：-]|^answer\s*[:：-]/i.test(piece)) {
            answer = piece.replace(/^(?:अंतिम\s*)?उत्तर\s*[:：-]?\s*|^answer\s*[:：-]?\s*/i, '').trim();
          } else {
            steps.push(piece);
          }
        }
        blocks.push({
          type: 'example',
          title: 'उदाहरण (Solved Example)',
          question,
          steps,
          ...(answer ? { answer } : {}),
          segments: parseBoldSegmentsPreserveMath(`${question}\n${solutionRaw}`),
        });
      } else {
        const exLines = rawBody
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean);
        const question = exLines[0] || '';
        const steps = exLines.slice(1);
        blocks.push({
          type: 'example',
          title: 'उदाहरण (Solved Example)',
          question,
          steps,
          segments: parseBoldSegmentsPreserveMath(rawBody),
        });
      }
      continue;
    }

    if (curr.tag === 'VVI') {
      const lines = rawBody
        .split('\n')
        .map((l) => l.replace(/^(?:\d+[.)]\s+|[-•★*]\s+|VVI\s*[:：-]?\s*)/i, '').trim())
        .filter(Boolean);
      const joined = lines.join(' • ');
      const segs = parseBoldSegmentsPreserveMath(joined);
      if (segs.length > 0) {
        blocks.push({
          type: 'exam_important',
          title: '★ VVI (Board Exam Gold)',
          segments: segs,
        });
      }
      continue;
    }

    if (curr.tag === 'TABLE') {
      const rawLines = rawBody
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !/^[-|:\s]+$/.test(l));
      const parsedRows = rawLines
        .map((l) =>
          l
            .replace(/^\|/, '')
            .replace(/\|$/, '')
            .split('|')
            .map((cell) => cell.trim())
        )
        .filter((r) => r.length >= 2 && r.some(Boolean));

      if (parsedRows.length >= 2) {
        blocks.push({
          type: 'table',
          headers: parsedRows[0],
          rows: parsedRows.slice(1),
        });
      }
      continue;
    }

    if (curr.tag === 'EXPERIMENT') {
      const parts = rawBody.split('::').map((p) => p.trim());
      if (parts.length >= 5) {
        blocks.push({
          type: 'experiment',
          title: cleanHeaderLine(parts[0]) || 'प्रयोग (Experiment)',
          materials: parts[1].replace(/^सामग्री\s*[:：-]?\s*/i, '').trim(),
          method: parts[2].replace(/^विधि\s*[:：-]?\s*/i, '').trim(),
          observation: parts[3].replace(/^अवलोकन\s*[:：-]?\s*/i, '').trim(),
          conclusion: parts.slice(4).join(' ').replace(/^निष्कर्ष\s*[:：-]?\s*/i, '').trim(),
        });
      } else {
        // Fallback label parsing across newlines
        const findField = (labelRe: RegExp) => {
          const line = rawBody.split('\n').find((l) => labelRe.test(l));
          return line ? line.replace(labelRe, '').trim() : '';
        };
        const title = cleanHeaderLine(parts[0] || rawBody.split('\n')[0] || 'प्रयोग (Experiment)');
        blocks.push({
          type: 'experiment',
          title,
          materials: findField(/^सामग्री\s*[:：-]?\s*/i) || parts[1] || 'आवश्यक प्रयोगशाला उपकरण एवं पदार्थ।',
          method: findField(/^विधि\s*[:：-]?\s*/i) || parts[2] || rawBody,
          observation: findField(/^अवलोकन\s*[:：-]?\s*/i) || parts[3] || 'रासायनिक/भौतिक परिवर्तन स्पष्ट रूप से दिखाई देता है।',
          conclusion: findField(/^निष्कर्ष\s*[:：-]?\s*/i) || parts[4] || 'इस प्रयोग से सिद्धांत की पुष्टि होती है।',
        });
      }
      continue;
    }

    if (curr.tag.startsWith('3D')) {
      const shapeSuffix = curr.tag.includes(':') ? curr.tag.split(':')[1] : '';
      const shape = resolveShapeKey(shapeSuffix || rawBody) || 'cube';
      const parts = rawBody.split('::').map((p) => p.trim());
      const title = cleanHeaderLine(parts[0] || `3D ${shape.toUpperCase()}`);
      const stepsRaw = parts.slice(1).join('::');
      const steps = stepsRaw
        .split('||')
        .map((s) => s.trim())
        .filter(Boolean);
      blocks.push({
        type: 'diagram_3d',
        shape,
        title,
        steps:
          steps.length > 0
            ? steps
            : [
                `${title} को उंगली से घुमाकर सभी छह दिशाओं से इसके फलक, किनारे और शीर्ष देखें।`,
                'इसके मुख्य सूत्र लंबाई (l), चौड़ाई (b), ऊँचाई (h) या त्रिज्या (r) पर आधारित होते हैं।',
              ],
      });
      continue;
    }

    if (curr.tag === 'SVG') {
      const svgStart = rawBody.search(/<svg[\s>]/i);
      const svgEnd = rawBody.search(/<\/svg\s*>/i);
      if (svgStart !== -1 && svgEnd !== -1 && svgEnd > svgStart) {
        const beforeSvg = rawBody.slice(0, svgStart).replace(/::\s*$/, '').trim();
        const rawSvg = rawBody.slice(svgStart, svgEnd + 6);
        const afterSvg = rawBody.slice(svgEnd + 6).replace(/^\s*::/, '').trim();
        const safeSvg = sanitizeSvgMarkup(rawSvg);
        if (safeSvg) {
          const title = cleanHeaderLine(beforeSvg) || 'Interactive Diagram';
          const steps = afterSvg
            .split('||')
            .map((s) => s.trim())
            .filter(Boolean);
          blocks.push({
            type: 'diagram_svg',
            title,
            svg: safeSvg,
            steps:
              steps.length > 0
                ? steps
                : [
                    `${title} के सभी भागों और तीर की दिशा को ध्यान से समझें।`,
                    'Pause बटन दबाकर किसी भी चरण को रोकें और लेबल पढ़कर याद करें।',
                  ],
          });
        }
      }
      continue;
    }

    if (curr.tag === 'REVISION') {
      const lines = rawBody
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const items: NoteInlineSegment[][] = [];
      for (const line of lines) {
        const stripped = line.replace(/^(?:\d+[.)]\s+|[-•*▪]\s+)/, '').trim();
        const segs = parseBoldSegmentsPreserveMath(stripped);
        if (segs.length > 0) items.push(segs);
      }
      if (items.length > 0) {
        blocks.push({
          type: 'revision',
          title: '2-मिनट Quick Revision',
          items,
        });
      }
      continue;
    }
  }

  return {
    id: `note_${Date.now()}`,
    topic_name: topicName,
    short_slug: makeSlug(topicName, fallbackSlug),
    blocks,
    raw_flat_text: cleaned,
  };
}

/**
 * Strips raw JSON wrappers if an older or quirky AI call accidentally dumped `{ "topic_name": ... }`
 * and extracts readable blocks safely so raw JSON NEVER appears on screen.
 */
function tryExtractLegacyJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{') && !trimmed.includes('"topic_name"') && !trimmed.includes('"blocks"')) {
    return null;
  }
  try {
    const first = trimmed.indexOf('{');
    const last = trimmed.lastIndexOf('}');
    if (first !== -1 && last > first) {
      return JSON.parse(trimmed.slice(first, last + 1)) as Record<string, unknown>;
    }
  } catch {
    // Broken truncated JSON -> salvage readable strings safely instead of dumping raw JSON!
    const salvaged: Record<string, unknown> = {};
    const topicMatch = trimmed.match(/"topic_name"\s*:\s*"([^"]+)"/);
    if (topicMatch) salvaged.topic_name = topicMatch[1];

    const textMatches = Array.from(trimmed.matchAll(/"(?:text|content|heading|title)"\s*:\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g))
      .map((m) => m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').trim())
      .filter((s) => s.length >= 4 && !/^(heading|paragraph|definition|formula|example|bullets|exam_important)$/i.test(s));

    if (textMatches.length > 0) {
      salvaged.blocks = textMatches.slice(0, 30).map((t) => ({
        type: 'paragraph',
        segments: parseBoldSegmentsPreserveMath(t),
      }));
      return salvaged;
    }
  }
  return null;
}

/**
 * Universal Markdown + Symbolic Line Parser:
 * Handles standard Markdown (`## `, `### `, `- `, `1. `, `$$...$$`, pipe tables, inline `<svg>`)
 * AND symbolic Indian coaching copy lines (`★ `, `◆ `, `• `, `➜ `, `→ `, `➤ `, `⚡ `, `❖ `, `✓ `, `∴ `)
 * so valid AI output from Groq, OpenRouter, Gemini, or any custom provider is NEVER lost!
 */
function convertPlainProseToBlocks(raw: string): NoteBlock[] {
  const scrubbed = mergeMultilineLatexBlocks(scrubRepetitionLoop(raw));
  if (!scrubbed) return [];

  const blocks: NoteBlock[] = [];
  // Extract inline <svg>...</svg> blocks cleanly while keeping positional order using tokens
  const extractedSvgs: string[] = [];
  const withSvgTokens = scrubbed.replace(/<svg[\s\S]*?<\/svg>/gi, (svgMatch) => {
    const safe = sanitizeSvgMarkup(svgMatch);
    if (!safe) return '';
    const idx = extractedSvgs.push(safe) - 1;
    return `\n__INLINE_SVG_TOKEN_${idx}__\n`;
  });

  const lines = withSvgTokens
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  let pendingBullets: NoteInlineSegment[][] = [];
  let pendingRevision: NoteInlineSegment[][] = [];
  let pendingTableRows: string[][] = [];

  const flushBullets = () => {
    if (pendingBullets.length > 0) {
      blocks.push({ type: 'bullets', items: pendingBullets, ordered: false });
      pendingBullets = [];
    }
  };

  const flushRevision = () => {
    if (pendingRevision.length > 0) {
      blocks.push({
        type: 'revision',
        title: '2-मिनट Quick Revision',
        items: pendingRevision,
      });
      pendingRevision = [];
    }
  };

  const flushTable = () => {
    if (pendingTableRows.length >= 2) {
      blocks.push({
        type: 'table',
        headers: pendingTableRows[0],
        rows: pendingTableRows.slice(1),
      });
    } else if (pendingTableRows.length === 1) {
      const segs = parseBoldSegmentsPreserveMath(pendingTableRows[0].join(' | '));
      if (segs.length > 0) blocks.push({ type: 'paragraph', segments: segs });
    }
    pendingTableRows = [];
  };

  const flushAll = () => {
    flushBullets();
    flushRevision();
    flushTable();
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Skip raw JSON punctuation / boilerplate lines
    if (
      /^[{}\[\],"]+$/.test(line) ||
      /^"(?:topic_name|short_slug|blocks|segments|items|type)"\s*:/.test(line) ||
      /^---+$/.test(line)
    ) {
      continue;
    }

    // Inline SVG token
    const svgTokenMatch = line.match(/^__INLINE_SVG_TOKEN_(\d+)__$/);
    if (svgTokenMatch) {
      flushAll();
      const svgIdx = Number(svgTokenMatch[1]);
      const svgMarkup = extractedSvgs[svgIdx];
      if (svgMarkup) {
        blocks.push({
          type: 'diagram_svg',
          title: 'Interactive Diagram',
          svg: svgMarkup,
          steps: [
            'आरेख के सभी मुख्य भागों और लेबल को ध्यान से समझें।',
            'Pause बटन दबाकर प्रत्येक चरण को रोकें और दोहराएँ।',
          ],
        });
      }
      continue;
    }

    // Markdown pipe table row
    if (line.includes('|') && line.split('|').filter((c) => c.trim()).length >= 2) {
      if (/^[-|:\s]+$/.test(line)) continue;
      flushBullets();
      flushRevision();
      const cells = line
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim());
      if (cells.length >= 2) {
        pendingTableRows.push(cells);
        continue;
      }
    } else if (pendingTableRows.length > 0) {
      flushTable();
    }

    // Display math formula line: $$...$$ or ❖ ...
    if (/^\$\$[\s\S]+\$\$$/.test(line) || /^❖\s*/.test(line)) {
      flushAll();
      const cleanedFormula = line.replace(/^❖\s*/, '').trim();
      const colonIdx = cleanedFormula.indexOf(':');
      const hasLabel = colonIdx > 0 && colonIdx < 40 && !cleanedFormula.slice(0, colonIdx).includes('$');
      const label = hasLabel ? cleanHeaderLine(cleanedFormula.slice(0, colonIdx)) : undefined;
      const expr = hasLabel ? cleanedFormula.slice(colonIdx + 1).trim() : cleanedFormula;
      blocks.push({
        type: 'formula',
        title: label || 'मुख्य सूत्र (Formula)',
        lines: [cleanedFormula],
        entries: [{ ...(label ? { label } : {}), formula: expr }],
      });
      continue;
    }

    // VVI / Exam-Gold line: ⚡ ... or ★ VVI ...
    if (/^⚡\s*/.test(line) || /^★\s*(?:VVI|Exam|परीक्षा)/i.test(line)) {
      flushAll();
      const body = line.replace(/^(?:⚡|★)\s*/, '').trim();
      const segs = parseBoldSegmentsPreserveMath(body);
      if (segs.length > 0) {
        blocks.push({
          type: 'exam_important',
          title: '⚡ VVI (Board Exam Gold)',
          segments: segs,
        });
      }
      continue;
    }

    // Definition line: ➤ ...
    if (/^➤\s*/.test(line)) {
      flushAll();
      const body = line.replace(/^➤\s*/, '').trim();
      const colonIdx = body.indexOf(':');
      const hasTitle = colonIdx > 0 && colonIdx < 48 && !body.slice(0, colonIdx).includes('$');
      const title = hasTitle ? cleanHeaderLine(body.slice(0, colonIdx)) : 'परिभाषा (Definition)';
      const content = hasTitle ? body.slice(colonIdx + 1).trim() : body;
      const segs = parseBoldSegmentsPreserveMath(content || body);
      if (segs.length > 0) {
        blocks.push({
          type: 'definition',
          title,
          segments: segs,
        });
      }
      continue;
    }

    // Revision / Checkmark line: ✓ ...
    if (/^[✓✔✅]\s*/.test(line)) {
      flushBullets();
      flushTable();
      const body = line.replace(/^[✓✔✅]\s*/, '').trim();
      const segs = parseBoldSegmentsPreserveMath(body);
      if (segs.length > 0) pendingRevision.push(segs);
      continue;
    }

    // Heading lines: ## / ### / ★ / ◆ / bold-only short header line
    if (
      /^#{1,4}\s+/.test(line) ||
      /^[★◆]\s+/.test(line) ||
      (/^\*\*[^*]{3,80}\*\*[:：]?$/.test(line) && !line.includes('$')) ||
      /^\d+\.\s+[^।.]{3,75}$/.test(line)
    ) {
      flushAll();
      const text = cleanHeaderLine(line.replace(/^[★◆]+\s*/, '').replace(/[:：]$/, ''));
      if (text) blocks.push({ type: 'heading', text });
      continue;
    }

    // Sub-bullet arrow lines (➜ / →)
    if (/^(?:➜|→|➔|->)\s+/.test(line)) {
      flushRevision();
      flushTable();
      const stripped = `➜ ${line.replace(/^(?:➜|→|➔|->)\s+/, '').trim()}`;
      const segs = parseBoldSegmentsPreserveMath(stripped);
      if (segs.length > 0) pendingBullets.push(segs);
      continue;
    }

    // Conclusion / Therefore answer line: ∴ ...
    if (/^∴\s*/.test(line)) {
      flushRevision();
      flushTable();
      const stripped = `∴ ${line.replace(/^∴\s*/, '').trim()}`;
      const segs = parseBoldSegmentsPreserveMath(stripped);
      if (segs.length > 0) pendingBullets.push(segs);
      continue;
    }

    // Standard bullet / numbered lines: • / - / * / ▪ / 1.
    if (/^[-•*▪]\s+/.test(line) || /^\d+[.)]\s+/.test(line)) {
      flushRevision();
      flushTable();
      const stripped = line.replace(/^(?:[-•*▪]\s+|\d+[.)]\s+)/, '').trim();
      const segs = parseBoldSegmentsPreserveMath(stripped);
      if (segs.length > 0) pendingBullets.push(segs);
      continue;
    }

    flushAll();
    const segs = parseBoldSegmentsPreserveMath(line);
    if (segs.length > 0) blocks.push({ type: 'paragraph', segments: segs });
  }

  flushAll();
  return blocks;
}

export const MIN_SUBSTANTIVE_NOTE_BLOCKS = 4;

/**
 * Counts truly substantive, readable note blocks (excluding empty stubs or 1-line placeholders)
 * so the Minimum Quality Gate (>= 4 blocks) guarantees students never receive a 1-line stub note.
 */
export function countSubstantiveNoteBlocks(blocks: NoteBlock[]): number {
  if (!Array.isArray(blocks) || blocks.length === 0) return 0;
  let count = 0;

  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'heading' && b.text?.trim().length >= 2) {
      count += 1;
    } else if (
      (b.type === 'paragraph' || b.type === 'definition' || b.type === 'exam_important') &&
      Array.isArray(b.segments) &&
      b.segments.map((s) => s.text).join('').trim().length >= 8
    ) {
      count += 1;
    } else if (
      (b.type === 'bullets' || b.type === 'revision') &&
      Array.isArray(b.items) &&
      b.items.length > 0
    ) {
      // Count multi-point bullet lists as substantive (1 per list, or +1 if >= 3 points)
      count += b.items.length >= 3 ? 2 : 1;
    } else if (b.type === 'formula' && ((b.entries?.length || 0) > 0 || (b.lines?.length || 0) > 0)) {
      count += 1;
    } else if (
      b.type === 'example' &&
      (Boolean(b.question?.trim()) || (b.steps?.length || 0) > 0 || (b.segments?.length || 0) > 0)
    ) {
      count += 1;
    } else if (b.type === 'table' && b.headers.length >= 2 && b.rows.length >= 1) {
      count += 1;
    } else if (b.type === 'experiment' && Boolean(b.method?.trim() || b.conclusion?.trim())) {
      count += 1;
    } else if (b.type === 'diagram_svg' && Boolean(b.svg?.trim())) {
      count += 1;
    } else if (b.type === 'diagram_blueprint' && Boolean(b.blueprint?.archetype)) {
      count += 1;
    } else if (b.type === 'diagram_3d' && Boolean(b.shape)) {
      count += 1;
    }
  }

  return count;
}

/**
 * Validates and normalizes a structured `DiagramBlueprint` object so every
 * archetype renders cleanly at 60fps with guaranteed non-empty Hindi steps.
 */
export function sanitizeDiagramBlueprint(raw: unknown, fallbackTitle = 'Interactive Diagram'): DiagramBlueprint | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const archetypeRaw = String(obj.archetype || '').trim().toLowerCase() as DiagramArchetype;
  if (!VALID_ARCHETYPES.has(archetypeRaw)) return null;

  const title = cleanHeaderLine(String(obj.title || fallbackTitle)) || fallbackTitle;
  const rawSteps = Array.isArray(obj.steps)
    ? obj.steps.map((s) => scrubRepetitionLoop(String(s ?? '')).trim()).filter(Boolean)
    : [];

  const nodes = Array.isArray(obj.nodes)
    ? obj.nodes
        .filter((n): n is Record<string, unknown> => Boolean(n && typeof n === 'object'))
        .slice(0, 12)
        .map((n, idx) => ({
          id: String(n.id || `n${idx + 1}`).trim(),
          label: cleanHeaderLine(String(n.label || `चरण ${idx + 1}`)).slice(0, 64),
          ...(typeof n.sublabel === 'string' && n.sublabel.trim()
            ? { sublabel: cleanHeaderLine(n.sublabel).slice(0, 80) }
            : {}),
          ...(typeof n.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(n.color.trim())
            ? { color: n.color.trim() }
            : {}),
          stepIndex: Math.max(0, Number.isFinite(Number(n.stepIndex)) ? Math.floor(Number(n.stepIndex)) : idx),
          ...(typeof n.iconEmoji === 'string' && n.iconEmoji.trim()
            ? { iconEmoji: n.iconEmoji.trim().slice(0, 4) }
            : {}),
          ...(typeof n.iconifyIcon === 'string' && /^[a-z0-9-]+:[a-z0-9-]+$/i.test(n.iconifyIcon.trim())
            ? { iconifyIcon: n.iconifyIcon.trim().toLowerCase() }
            : {}),
          ...(typeof n.parentId === 'string' && n.parentId.trim()
            ? { parentId: n.parentId.trim() }
            : {}),
          ...(n.column === 'left' || n.column === 'right'
            ? { column: n.column as 'left' | 'right' }
            : {}),
          ...(typeof n.year === 'string' && n.year.trim()
            ? { year: cleanHeaderLine(n.year).slice(0, 24) }
            : {}),
        }))
    : undefined;

  const edges = Array.isArray(obj.edges)
    ? obj.edges
        .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
        .slice(0, 18)
        .map((e, idx) => ({
          from: String(e.from || '').trim(),
          to: String(e.to || '').trim(),
          ...(typeof e.label === 'string' && e.label.trim()
            ? { label: cleanHeaderLine(e.label).slice(0, 40) }
            : {}),
          stepIndex: Math.max(0, Number.isFinite(Number(e.stepIndex)) ? Math.floor(Number(e.stepIndex)) : idx),
        }))
        .filter((e) => e.from && e.to)
    : undefined;

  const points = Array.isArray(obj.points)
    ? obj.points
        .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
        .slice(0, 16)
        .map((p, idx) => ({
          ...(typeof p.id === 'string' && p.id.trim() ? { id: p.id.trim() } : {}),
          x: Number.isFinite(Number(p.x)) ? Number(p.x) : 0,
          y: Number.isFinite(Number(p.y)) ? Number(p.y) : 0,
          ...(typeof p.label === 'string' && p.label.trim()
            ? { label: cleanHeaderLine(p.label).slice(0, 32) }
            : {}),
          ...(typeof p.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(p.color.trim())
            ? { color: p.color.trim() }
            : {}),
          stepIndex: Math.max(0, Number.isFinite(Number(p.stepIndex)) ? Math.floor(Number(p.stepIndex)) : idx),
        }))
    : undefined;

  const segments = Array.isArray(obj.segments)
    ? obj.segments
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
        .slice(0, 16)
        .map((s, idx) => ({
          x1: Number.isFinite(Number(s.x1)) ? Number(s.x1) : 0,
          y1: Number.isFinite(Number(s.y1)) ? Number(s.y1) : 0,
          x2: Number.isFinite(Number(s.x2)) ? Number(s.x2) : 1,
          y2: Number.isFinite(Number(s.y2)) ? Number(s.y2) : 1,
          ...(typeof s.label === 'string' && s.label.trim()
            ? { label: cleanHeaderLine(s.label).slice(0, 36) }
            : {}),
          ...(typeof s.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(s.color.trim())
            ? { color: s.color.trim() }
            : {}),
          ...(s.dashed ? { dashed: true } : {}),
          ...(s.arrow ? { arrow: true } : {}),
          stepIndex: Math.max(0, Number.isFinite(Number(s.stepIndex)) ? Math.floor(Number(s.stepIndex)) : idx),
        }))
    : undefined;

  const circles = Array.isArray(obj.circles)
    ? obj.circles
        .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
        .slice(0, 8)
        .map((c, idx) => ({
          cx: Number.isFinite(Number(c.cx)) ? Number(c.cx) : 0,
          cy: Number.isFinite(Number(c.cy)) ? Number(c.cy) : 0,
          r: Number.isFinite(Number(c.r)) && Number(c.r) > 0 ? Number(c.r) : 2,
          ...(typeof c.label === 'string' && c.label.trim()
            ? { label: cleanHeaderLine(c.label).slice(0, 36) }
            : {}),
          ...(typeof c.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(c.color.trim())
            ? { color: c.color.trim() }
            : {}),
          stepIndex: Math.max(0, Number.isFinite(Number(c.stepIndex)) ? Math.floor(Number(c.stepIndex)) : idx),
        }))
    : undefined;

  const labels = Array.isArray(obj.labels)
    ? obj.labels
        .filter((l): l is Record<string, unknown> => Boolean(l && typeof l === 'object'))
        .slice(0, 12)
        .map((l, idx) => ({
          x: Number.isFinite(Number(l.x)) ? Number(l.x) : 0,
          y: Number.isFinite(Number(l.y)) ? Number(l.y) : 0,
          text: cleanHeaderLine(String(l.text || '')).slice(0, 48),
          ...(typeof l.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(l.color.trim())
            ? { color: l.color.trim() }
            : {}),
          stepIndex: Math.max(0, Number.isFinite(Number(l.stepIndex)) ? Math.floor(Number(l.stepIndex)) : idx),
        }))
        .filter((l) => l.text.length > 0)
    : undefined;

  // Validate minimum archetype content
  if (
    (archetypeRaw === 'flowchart' ||
      archetypeRaw === 'process_cycle' ||
      archetypeRaw === 'hierarchy_tree' ||
      archetypeRaw === 'timeline' ||
      archetypeRaw === 'comparison_split') &&
    (!nodes || nodes.length < 2)
  ) {
    return null;
  }

  if (
    archetypeRaw === 'geometry_or_graph' &&
    (!points || points.length === 0) &&
    (!segments || segments.length === 0) &&
    (!circles || circles.length === 0)
  ) {
    return null;
  }

  // Guarantee non-empty conversational Hindi steps (minimum 15 chars each!)
  const maxStepInContent = Math.max(
    ...(nodes?.map((n) => n.stepIndex) || [0]),
    ...(edges?.map((e) => e.stepIndex) || [0]),
    ...(points?.map((p) => p.stepIndex) || [0]),
    ...(segments?.map((s) => s.stepIndex) || [0]),
    ...(circles?.map((c) => c.stepIndex) || [0]),
    archetypeRaw === 'number_line' ? 3 : 2
  );
  const desiredCount = Math.max(rawSteps.length, Math.min(7, maxStepInContent + 1), 2);
  const steps: string[] = [];
  for (let i = 0; i < desiredCount; i++) {
    const candidate = rawSteps[i] || '';
    if (candidate.length >= 15) {
      steps.push(candidate);
    } else {
      const matchingNode = nodes?.find((n) => n.stepIndex === i) || nodes?.[i];
      if (matchingNode) {
        const detail = matchingNode.sublabel ? ` — ${matchingNode.sublabel}` : '';
        steps.push(
          `${matchingNode.label}${detail}। इस चरण को आरेख में ध्यान से देखकर समझें।`
        );
      } else if (candidate.length > 0) {
        steps.push(`${candidate} — इस मुख्य बिंदु को आरेख के साथ अच्छी तरह समझें।`);
      } else {
        steps.push(`${title} के चरण ${i + 1} में दिखाए गए भाग और संबंध को ध्यान से समझें।`);
      }
    }
  }

  const axesRaw = obj.axes && typeof obj.axes === 'object' ? (obj.axes as Record<string, unknown>) : null;
  const axes = axesRaw
    ? {
        show: axesRaw.show !== false,
        ...(Number.isFinite(Number(axesRaw.xMin)) ? { xMin: Number(axesRaw.xMin) } : {}),
        ...(Number.isFinite(Number(axesRaw.xMax)) ? { xMax: Number(axesRaw.xMax) } : {}),
        ...(Number.isFinite(Number(axesRaw.yMin)) ? { yMin: Number(axesRaw.yMin) } : {}),
        ...(Number.isFinite(Number(axesRaw.yMax)) ? { yMax: Number(axesRaw.yMax) } : {}),
        ...(typeof axesRaw.xLabel === 'string' ? { xLabel: cleanHeaderLine(axesRaw.xLabel).slice(0, 12) } : {}),
        ...(typeof axesRaw.yLabel === 'string' ? { yLabel: cleanHeaderLine(axesRaw.yLabel).slice(0, 12) } : {}),
      }
    : undefined;

  return {
    archetype: archetypeRaw,
    title,
    steps,
    ...(Number.isFinite(Number(obj.min)) ? { min: Number(obj.min) } : {}),
    ...(Number.isFinite(Number(obj.max)) ? { max: Number(obj.max) } : {}),
    ...(Number.isFinite(Number(obj.denominator)) && Number(obj.denominator) > 0
      ? { denominator: Math.min(12, Math.max(1, Math.round(Number(obj.denominator)))) }
      : {}),
    ...(Number.isFinite(Number(obj.targetValue)) ? { targetValue: Number(obj.targetValue) } : {}),
    ...(typeof obj.targetLabel === 'string' && obj.targetLabel.trim()
      ? { targetLabel: cleanHeaderLine(obj.targetLabel).slice(0, 24) }
      : {}),
    ...(obj.jumpDirection === 'left' || obj.jumpDirection === 'right'
      ? { jumpDirection: obj.jumpDirection }
      : {}),
    ...(Number.isFinite(Number(obj.jumpCount)) && Number(obj.jumpCount) > 0
      ? { jumpCount: Math.min(10, Math.round(Number(obj.jumpCount))) }
      : {}),
    ...(axes ? { axes } : {}),
    ...(points && points.length > 0 ? { points } : {}),
    ...(segments && segments.length > 0 ? { segments } : {}),
    ...(circles && circles.length > 0 ? { circles } : {}),
    ...(labels && labels.length > 0 ? { labels } : {}),
    ...(obj.polygonFill &&
    typeof obj.polygonFill === 'object' &&
    Array.isArray((obj.polygonFill as { points?: unknown[] }).points) &&
    (obj.polygonFill as { points: unknown[] }).points.length >= 3
      ? {
          polygonFill: {
            points: (obj.polygonFill as { points: Array<{ x?: unknown; y?: unknown }> }).points
              .slice(0, 12)
              .map((pt) => ({
                x: Number.isFinite(Number(pt?.x)) ? Number(pt.x) : 0,
                y: Number.isFinite(Number(pt?.y)) ? Number(pt.y) : 0,
              })),
            ...(typeof (obj.polygonFill as { color?: unknown }).color === 'string' &&
            /^#[0-9a-fA-F]{3,8}$/.test(String((obj.polygonFill as { color: string }).color).trim())
              ? { color: String((obj.polygonFill as { color: string }).color).trim() }
              : {}),
            stepIndex: Math.max(
              0,
              Number.isFinite(Number((obj.polygonFill as { stepIndex?: unknown }).stepIndex))
                ? Math.floor(Number((obj.polygonFill as { stepIndex: number }).stepIndex))
                : 0
            ),
          },
        }
      : {}),
    ...(Array.isArray(obj.formulaOverlays)
      ? {
          formulaOverlays: obj.formulaOverlays
            .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
            .slice(0, 6)
            .map((f, idx) => ({
              text: cleanHeaderLine(String(f.text || '')).slice(0, 80),
              ...(Number.isFinite(Number(f.x)) ? { x: Number(f.x) } : {}),
              ...(Number.isFinite(Number(f.y)) ? { y: Number(f.y) } : {}),
              ...(typeof f.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(f.color.trim())
                ? { color: f.color.trim() }
                : {}),
              stepIndex: Math.max(
                0,
                Number.isFinite(Number(f.stepIndex)) ? Math.floor(Number(f.stepIndex)) : idx
              ),
            }))
            .filter((f) => f.text.length > 0),
        }
      : {}),
    ...(nodes && nodes.length > 0 ? { nodes } : {}),
    ...(edges && edges.length > 0 ? { edges } : {}),
    ...(typeof obj.leftTitle === 'string' && obj.leftTitle.trim()
      ? { leftTitle: cleanHeaderLine(obj.leftTitle).slice(0, 36) }
      : {}),
    ...(typeof obj.rightTitle === 'string' && obj.rightTitle.trim()
      ? { rightTitle: cleanHeaderLine(obj.rightTitle).slice(0, 36) }
      : {}),
  };
}

/**
 * Universal Defensive Note Parser (Dual-Format Backward Compatible):
 * - Parses new Flat Section-Tag notes ([[TITLE]], [[HEADING]], [[POINTS]], [[DEF]], [[FORMULA]], [[EXAMPLE]], [[VVI]], [[TABLE]], [[EXPERIMENT]], [[3D:...]], [[SVG]], [[REVISION]])
 * - Cleanly supports legacy JSON NotePayload objects & arrays
 * - Automatically scrubs LLM repetition loops & strips any broken JSON wrapper
 */
export function parseDefensiveNotePayload(
  input: unknown,
  fallbackTopic = 'Chapter Notes',
  fallbackSlug = 'notes'
): NotePayload {
  if (typeof input === 'string') {
    const scrubbed = scrubRepetitionLoop(input);
    if (hasFlatSectionTags(scrubbed)) {
      return parseFlatTagNote(scrubbed, fallbackTopic, fallbackSlug);
    }
    const legacyObj = tryExtractLegacyJsonObject(scrubbed);
    if (legacyObj) {
      return parseDefensiveNotePayload(legacyObj, fallbackTopic, fallbackSlug);
    }
    return {
      id: `note_${Date.now()}`,
      topic_name: fallbackTopic,
      short_slug: makeSlug(fallbackTopic, fallbackSlug),
      blocks: convertPlainProseToBlocks(scrubbed),
      raw_flat_text: scrubbed,
    };
  }

  if (input && typeof input === 'object') {
    const obj = input as Record<string, unknown>;

    // If raw_flat_text is stored on the NotePayload and blocks are empty or caller wants flat parse
    if (
      typeof obj.raw_flat_text === 'string' &&
      hasFlatSectionTags(obj.raw_flat_text) &&
      (!Array.isArray(obj.blocks) || obj.blocks.length === 0)
    ) {
      const parsed = parseFlatTagNote(
        obj.raw_flat_text,
        typeof obj.topic_name === 'string' ? obj.topic_name : fallbackTopic,
        typeof obj.short_slug === 'string' ? obj.short_slug : fallbackSlug
      );
      return {
        ...parsed,
        id: typeof obj.id === 'string' && obj.id ? obj.id : parsed.id,
      };
    }

    const topicName =
      typeof obj.topic_name === 'string' && obj.topic_name.trim()
        ? cleanHeaderLine(scrubRepetitionLoop(obj.topic_name))
        : fallbackTopic;
    const shortSlug =
      typeof obj.short_slug === 'string' && obj.short_slug.trim()
        ? makeSlug(obj.short_slug, fallbackSlug)
        : makeSlug(topicName, fallbackSlug);

    // If raw text came back wrapped in { raw_flat_text / rawTextFallback / text }
    const rawFallback =
      typeof obj.raw_flat_text === 'string'
        ? obj.raw_flat_text
        : typeof obj.rawTextFallback === 'string'
          ? obj.rawTextFallback
          : '';
    if (rawFallback && hasFlatSectionTags(rawFallback) && !Array.isArray(obj.blocks)) {
      const parsed = parseFlatTagNote(rawFallback, topicName, shortSlug);
      return {
        ...parsed,
        id: typeof obj.id === 'string' && obj.id ? obj.id : parsed.id,
      };
    }

    const blocks = Array.isArray(obj.blocks) ? sanitizeBlockList(obj.blocks) : [];
    return {
      id: typeof obj.id === 'string' && obj.id ? obj.id : `note_${Date.now()}`,
      topic_name: topicName,
      short_slug: shortSlug,
      blocks,
      ...(typeof obj.raw_flat_text === 'string' ? { raw_flat_text: obj.raw_flat_text } : {}),
    };
  }

  return {
    id: `note_${Date.now()}`,
    topic_name: fallbackTopic,
    short_slug: makeSlug(fallbackTopic, fallbackSlug),
    blocks: [],
  };
}

/**
 * Scrubs and normalizes a raw NoteBlock[] array, preventing any block containing
 * raw `{ "topic_name": ... }` JSON or repetition loops from leaking to the UI.
 */
export function sanitizeBlockList(rawBlocks: unknown[]): NoteBlock[] {
  if (!Array.isArray(rawBlocks)) return [];
  const out: NoteBlock[] = [];

  for (const raw of rawBlocks) {
    if (typeof raw === 'string') {
      const scrubbed = scrubRepetitionLoop(raw);
      if (hasFlatSectionTags(scrubbed)) {
        out.push(...parseFlatTagNote(scrubbed).blocks);
        continue;
      }
      const legacyObj = tryExtractLegacyJsonObject(scrubbed);
      if (legacyObj && Array.isArray(legacyObj.blocks)) {
        out.push(...sanitizeBlockList(legacyObj.blocks));
        continue;
      }
      const segs = parseBoldSegmentsPreserveMath(scrubbed);
      if (segs.length > 0) out.push({ type: 'paragraph', segments: segs });
      continue;
    }

    if (!raw || typeof raw !== 'object') continue;
    const b = raw as Record<string, unknown>;
    const rawType = String(b.type || b.kind || '').toLowerCase().trim();

    // Check if a legacy paragraph accidentally contains raw flat-tag text or raw JSON
    if (rawType === 'paragraph' && Array.isArray(b.segments)) {
      const joined = (b.segments as Array<{ text?: string }>)
        .map((s) => s?.text || '')
        .join('');
      if (hasFlatSectionTags(joined)) {
        out.push(...parseFlatTagNote(joined).blocks);
        continue;
      }
      if (joined.trim().startsWith('{') && joined.includes('"topic_name"')) {
        const salvaged = tryExtractLegacyJsonObject(joined);
        if (salvaged && Array.isArray(salvaged.blocks)) {
          out.push(...sanitizeBlockList(salvaged.blocks));
        }
        continue;
      }
    }

    const sanitizeBlockAudio = (rawAudio: unknown) => {
      if (!rawAudio || typeof rawAudio !== 'object') return undefined;
      const a = rawAudio as Record<string, unknown>;
      const urls = Array.isArray(a.stepAudioUrls)
        ? a.stepAudioUrls.map((u) => (typeof u === 'string' ? u.trim() : ''))
        : [];
      if (urls.length === 0 || !urls.some(Boolean)) return undefined;
      const allowedVoices = new Set(['Aoede', 'Kore', 'Leda', 'Charon', 'Puck', 'Fenrir']);
      const voiceId = (
        typeof a.voiceId === 'string' && allowedVoices.has(a.voiceId) ? a.voiceId : 'Aoede'
      ) as 'Aoede' | 'Kore' | 'Leda' | 'Charon' | 'Puck' | 'Fenrir';
      const gender: 'female' | 'male' =
        a.gender === 'male' || voiceId === 'Charon' || voiceId === 'Puck' || voiceId === 'Fenrir'
          ? 'male'
          : 'female';
      return {
        voiceId,
        gender,
        stepAudioUrls: urls,
        ...(Array.isArray(a.publicIds)
          ? { publicIds: a.publicIds.filter((p): p is string => typeof p === 'string') }
          : {}),
        createdAt: Number.isFinite(Number(a.createdAt)) ? Number(a.createdAt) : Date.now(),
      };
    };

    if (rawType === 'diagram_3d') {
      const shape = resolveShapeKey(String(b.shape || 'cube')) || 'cube';
      const title = cleanHeaderLine(String(b.title || `3D ${shape}`));
      const steps = Array.isArray(b.steps)
        ? b.steps.map((s) => scrubRepetitionLoop(String(s))).filter(Boolean)
        : [];
      const audio = sanitizeBlockAudio(b.audio);
      out.push({
        type: 'diagram_3d',
        shape,
        title,
        steps:
          steps.length > 0
            ? steps
            : [`${title} को उंगली से घुमाकर सभी छह दिशाओं से देखें।`],
        ...(audio ? { audio } : {}),
      });
      continue;
    }

    if (rawType === 'diagram_svg') {
      const safeSvg = sanitizeSvgMarkup(String(b.svg || ''));
      if (!safeSvg) continue;
      const title = cleanHeaderLine(String(b.title || 'Interactive Diagram'));
      const steps = Array.isArray(b.steps)
        ? b.steps.map((s) => scrubRepetitionLoop(String(s))).filter(Boolean)
        : [];
      const audio = sanitizeBlockAudio(b.audio);
      out.push({
        type: 'diagram_svg',
        title,
        svg: safeSvg,
        steps:
          steps.length > 0
            ? steps
            : [`${title} के सभी भागों और तीर की दिशा को ध्यान से समझें।`],
        ...(audio ? { audio } : {}),
      });
      continue;
    }

    if (rawType === 'diagram_blueprint') {
      const bp = sanitizeDiagramBlueprint(
        b.blueprint ?? b,
        cleanHeaderLine(String(b.title || 'Interactive Diagram'))
      );
      if (!bp) continue;
      const title = cleanHeaderLine(String(b.title || bp.title || 'Interactive Diagram'));
      const audio = sanitizeBlockAudio(b.audio);
      out.push({
        type: 'diagram_blueprint',
        title,
        blueprint: bp,
        steps: bp.steps,
        ...(audio ? { audio } : {}),
      });
      continue;
    }

    if (rawType === 'table') {
      const headers = Array.isArray(b.headers)
        ? b.headers.map((h) => scrubRepetitionLoop(String(h))).filter(Boolean)
        : [];
      const rows = Array.isArray(b.rows)
        ? b.rows
            .map((r) => {
              if (Array.isArray(r)) return r;
              if (r && typeof r === 'object' && Array.isArray((r as { cells?: unknown }).cells)) {
                return (r as { cells: unknown[] }).cells;
              }
              return null;
            })
            .filter((r): r is unknown[] => Array.isArray(r))
            .map((r) => r.map((c) => scrubRepetitionLoop(String(c))))
        : [];
      if (headers.length >= 2 && rows.length > 0) {
        out.push({
          type: 'table',
          ...(typeof b.title === 'string' && b.title.trim() ? { title: cleanHeaderLine(b.title) } : {}),
          headers,
          rows,
        });
      }
      continue;
    }

    if (rawType === 'experiment') {
      out.push({
        type: 'experiment',
        title: cleanHeaderLine(String(b.title || 'प्रयोग (Experiment)')),
        materials: scrubRepetitionLoop(String(b.materials || '')),
        method: scrubRepetitionLoop(String(b.method || '')),
        observation: scrubRepetitionLoop(String(b.observation || '')),
        conclusion: scrubRepetitionLoop(String(b.conclusion || '')),
      });
      continue;
    }

    if (rawType === 'revision') {
      const items = extractSafeItems(b);
      if (items.length > 0) {
        out.push({
          type: 'revision',
          title: cleanHeaderLine(String(b.title || '2-मिनट Quick Revision')),
          items,
        });
      }
      continue;
    }

    const headingText = cleanHeaderLine(String(b.heading ?? b.title ?? ''));

    if (rawType === 'heading' || rawType === 'title' || rawType === 'subheading') {
      const text = cleanHeaderLine(
        scrubRepetitionLoop(String(b.heading ?? b.title ?? b.text ?? b.content ?? ''))
      );
      if (text) out.push({ type: 'heading', text });
      continue;
    }

    if (rawType === 'definition' || rawType === 'def') {
      const segs = extractSafeSegments(b);
      if (segs.length > 0) {
        out.push({
          type: 'definition',
          title: headingText || 'परिभाषा (Definition)',
          segments: segs,
        });
      }
      continue;
    }

    if (rawType === 'formula' || rawType === 'rule' || rawType === 'rules' || rawType === 'equation') {
      const entries: FormulaEntry[] | undefined = Array.isArray(b.entries)
        ? (b.entries as FormulaEntry[])
            .filter((e) => e && typeof e.formula === 'string' && e.formula.trim())
            .map((e) => ({
              ...(e.label ? { label: cleanHeaderLine(e.label) } : {}),
              formula: scrubRepetitionLoop(e.formula),
              ...(e.meaning ? { meaning: scrubRepetitionLoop(e.meaning) } : {}),
            }))
        : undefined;
      const lines = extractSafeLines(b);
      if ((entries && entries.length > 0) || lines.length > 0) {
        out.push({
          type: 'formula',
          title: headingText || 'सूत्र / नियम (Formula)',
          lines: lines.length > 0 ? lines : (entries || []).map((e) => e.formula),
          ...(entries && entries.length > 0 ? { entries } : {}),
        });
      }
      continue;
    }

    if (
      rawType === 'exam_important' ||
      rawType === 'important' ||
      rawType === 'exam' ||
      rawType === 'vvi' ||
      rawType === 'tip'
    ) {
      const segs = extractSafeSegments(b);
      if (segs.length > 0) {
        out.push({
          type: 'exam_important',
          title: headingText || '★ VVI (Exam Important)',
          segments: segs,
        });
      }
      continue;
    }

    if (rawType === 'example' || rawType === 'examples' || rawType === 'solved_example') {
      const segs = extractSafeSegments(b);
      const items = extractSafeItems(b);
      const question = typeof b.question === 'string' ? scrubRepetitionLoop(b.question) : undefined;
      const steps = Array.isArray(b.steps)
        ? b.steps.map((s) => scrubRepetitionLoop(String(s))).filter(Boolean)
        : undefined;
      const answer = typeof b.answer === 'string' ? scrubRepetitionLoop(b.answer) : undefined;
      if (question || (steps && steps.length > 0) || segs.length > 0 || items.length > 0) {
        out.push({
          type: 'example',
          title: headingText || 'उदाहरण (Solved Example)',
          ...(question ? { question } : {}),
          ...(steps && steps.length > 0 ? { steps } : {}),
          ...(answer ? { answer } : {}),
          ...(segs.length > 0 ? { segments: segs } : {}),
          ...(items.length > 0 ? { items } : {}),
        });
      }
      continue;
    }

    if (rawType === 'bullets' || rawType === 'list' || rawType === 'points') {
      if (headingText) out.push({ type: 'heading', text: headingText });
      const items = extractSafeItems(b);
      if (items.length > 0) {
        out.push({ type: 'bullets', items, ordered: Boolean(b.ordered ?? true) });
      }
      continue;
    }

    // Fallback paragraph/generic block
    if (headingText) out.push({ type: 'heading', text: headingText });
    const bodySegs = extractSafeSegments(b);
    if (bodySegs.length > 0) out.push({ type: 'paragraph', segments: bodySegs });
    const bulletItems = extractSafeItems(b);
    if (bulletItems.length > 0) out.push({ type: 'bullets', items: bulletItems, ordered: true });
  }

  return out;
}

function extractSafeSegments(obj: Record<string, unknown>): NoteInlineSegment[] {
  if (Array.isArray(obj.segments)) {
    const out: NoteInlineSegment[] = [];
    for (const item of obj.segments) {
      if (typeof item === 'string') {
        out.push(...parseBoldSegmentsPreserveMath(item));
      } else if (item && typeof item === 'object') {
        const sObj = item as { text?: unknown; content?: unknown; bold?: unknown; underline?: unknown };
        const rawText = scrubRepetitionLoop(String(sObj.text ?? sObj.content ?? ''));
        if (!rawText) continue;
        if (sObj.bold || sObj.underline) {
          out.push({
            text: rawText.replace(/\*/g, ''),
            ...(sObj.bold ? { bold: true } : {}),
            ...(sObj.underline ? { underline: true } : {}),
          });
        } else {
          out.push(...parseBoldSegmentsPreserveMath(rawText));
        }
      }
    }
    if (out.length > 0) return out;
  }
  const fallback = obj.content ?? obj.text ?? obj.body ?? obj.description ?? obj.explanation;
  if (typeof fallback === 'string' && fallback.trim()) {
    return parseBoldSegmentsPreserveMath(fallback);
  }
  return [];
}

function extractSafeItems(obj: Record<string, unknown>): NoteInlineSegment[][] {
  const rawList = obj.items ?? obj.points ?? obj.bullets ?? obj.examples;
  if (!Array.isArray(rawList)) return [];
  const rows: NoteInlineSegment[][] = [];
  for (const row of rawList) {
    if (Array.isArray(row)) {
      const segs = extractSafeSegments({ segments: row });
      if (segs.length > 0) rows.push(segs);
    } else if (typeof row === 'string') {
      const segs = parseBoldSegmentsPreserveMath(row);
      if (segs.length > 0) rows.push(segs);
    } else if (row && typeof row === 'object') {
      const rObj = row as Record<string, unknown>;
      if (Array.isArray(rObj.cells)) {
        const segs = extractSafeSegments({ segments: rObj.cells });
        if (segs.length > 0) rows.push(segs);
        continue;
      }
      const label = cleanHeaderLine(String(rObj.title ?? rObj.heading ?? rObj.name ?? ''));
      const bodySegs = extractSafeSegments(rObj);
      const combined: NoteInlineSegment[] = [];
      if (label) combined.push({ text: `${label}: `, bold: true });
      combined.push(...bodySegs);
      if (combined.length > 0) rows.push(combined);
    }
  }
  return rows;
}

function extractSafeLines(obj: Record<string, unknown>): string[] {
  const rawLines = obj.lines ?? obj.formulas ?? obj.points ?? obj.items;
  if (Array.isArray(rawLines)) {
    const out: string[] = [];
    for (const entry of rawLines) {
      if (typeof entry === 'string') {
        const clean = scrubRepetitionLoop(entry);
        if (clean) out.push(clean);
      } else if (Array.isArray(entry)) {
        const joined = extractSafeSegments({ segments: entry })
          .map((s) => s.text)
          .join('')
          .trim();
        if (joined) out.push(joined);
      } else if (entry && typeof entry === 'object') {
        const eObj = entry as Record<string, unknown>;
        if (Array.isArray(eObj.cells)) {
          const joined = extractSafeSegments({ segments: eObj.cells })
            .map((s) => s.text)
            .join('')
            .trim();
          if (joined) out.push(joined);
          continue;
        }
        const clean = scrubRepetitionLoop(String(eObj.text ?? eObj.formula ?? eObj.content ?? ''));
        if (clean) out.push(clean);
      }
    }
    if (out.length > 0) return out;
  }
  const single = scrubRepetitionLoop(String(obj.content ?? obj.text ?? obj.body ?? ''));
  return single ? single.split('\n').map((l) => l.trim()).filter(Boolean) : [];
}

/**
 * Extracts clean plain-text context from any NotePayload (for Homework generation / Regeneration).
 */
export function extractPlainTextFromNote(note: NotePayload | null): string {
  if (!note) return '';
  if (note.raw_flat_text && note.raw_flat_text.trim()) {
    return note.raw_flat_text
      .replace(/<svg[\s\S]*?<\/svg>/gi, '[Diagram]')
      .slice(0, 5500);
  }
  const parts: string[] = [note.topic_name];
  for (const b of note.blocks) {
    if (b.type === 'heading') parts.push(b.text);
    else if (b.type === 'paragraph' || b.type === 'definition' || b.type === 'exam_important') {
      parts.push(b.segments.map((s) => s.text).join(''));
    } else if (b.type === 'formula') {
      parts.push(b.lines.join(' | '));
    } else if (b.type === 'example') {
      if (b.question) parts.push(b.question);
      if (b.steps?.length) parts.push(b.steps.join(' -> '));
      if (b.answer) parts.push(`उत्तर: ${b.answer}`);
      if (b.segments?.length) parts.push(b.segments.map((s) => s.text).join(''));
      if (b.items?.length) {
        parts.push(b.items.map((row) => row.map((s) => s.text).join('')).join('; '));
      }
    } else if (b.type === 'bullets' || b.type === 'revision') {
      parts.push(b.items.map((row) => row.map((s) => s.text).join('')).join('; '));
    } else if (b.type === 'table') {
      parts.push([b.headers.join(' | '), ...b.rows.map((r) => r.join(' | '))].join('\n'));
    } else if (b.type === 'experiment') {
      parts.push(`${b.title}: ${b.materials} | ${b.method} | ${b.observation} | ${b.conclusion}`);
    } else if (
      b.type === 'diagram_3d' ||
      b.type === 'diagram_svg' ||
      b.type === 'diagram_blueprint'
    ) {
      parts.push(`${b.title}: ${b.steps.join(' ')}`);
    }
  }
  return parts.join('\n').slice(0, 5500);
}
