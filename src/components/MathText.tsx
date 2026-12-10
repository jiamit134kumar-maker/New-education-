import React, { useMemo } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';

interface MathTextProps {
  text: string;
  className?: string;
  /** Render **bold** spans cleanly alongside KaTeX math */
  parseBold?: boolean;
  /** Force entire string as display LaTeX formula if no $ delimiters present */
  asFormula?: boolean;
}

const CHEMICAL_FORMULA_MAP: Array<[RegExp, string]> = [
  [/\bC6H12O6\b/g, '$\\text{C}_6\\text{H}_{12}\\text{O}_6$'],
  [/\bH2SO4\b/g, '$\\text{H}_2\\text{SO}_4$'],
  [/\bCaCO3\b/g, '$\\text{CaCO}_3$'],
  [/\bCa\(OH\)2\b/g, '$\\text{Ca(OH)}_2$'],
  [/\bNaHCO3\b/g, '$\\text{NaHCO}_3$'],
  [/\bNa2CO3\b/g, '$\\text{Na}_2\\text{CO}_3$'],
  [/\bFe2O3\b/g, '$\\text{Fe}_2\\text{O}_3$'],
  [/\bFe3O4\b/g, '$\\text{Fe}_3\\text{O}_4$'],
  [/\bCuSO4\b/g, '$\\text{CuSO}_4$'],
  [/\bAgNO3\b/g, '$\\text{AgNO}_3$'],
  [/\bHNO3\b/g, '$\\text{HNO}_3$'],
  [/\bNH3\b/g, '$\\text{NH}_3$'],
  [/\bCH4\b/g, '$\\text{CH}_4$'],
  [/\bH2O2\b/g, '$\\text{H}_2\\text{O}_2$'],
  [/\bH2O\b/g, '$\\text{H}_2\\text{O}$'],
  [/\bCO2\b/g, '$\\text{CO}_2$'],
  [/\bSO2\b/g, '$\\text{SO}_2$'],
  [/\bNO2\b/g, '$\\text{NO}_2$'],
  [/\bO2\b/g, '$\\text{O}_2$'],
  [/\bH2\b/g, '$\\text{H}_2$'],
  [/\bN2\b/g, '$\\text{N}_2$'],
  [/\bCl2\b/g, '$\\text{Cl}_2$'],
  [/\bMgO\b/g, '$\\text{MgO}$'],
];

/**
 * Normalizes plain-text math expressions outside existing $...$ / $$...$$ blocks
 * so ugly code syntax like 3^(-2), 3^5, (2/5), sqrt(x), and H2O auto-upgrade
 * into true NCERT textbook KaTeX typography.
 */
function normalizePlainSegment(seg: string): string {
  let s = seg;

  // 1. Convert bracketed/chained math expressions containing ^ or ÷ or × or /
  // e.g. [(3^(-2) × 3^5) ÷ 3^4] or (2/5)^(-3)
  s = s.replace(
    /\[\s*([0-9a-zA-Z()^+\-*/×÷.\s]+?)\s*\]/g,
    (full, inner: string) => {
      if (!/[\^×÷/]/.test(inner)) return full;
      const converted = plainExprToLatex(inner);
      return `$\\left[${converted}\\right]$`;
    }
  );

  // 2. Convert parenthesized fraction raised to a power: (2/5)^(-3) or (a/b)^n
  s = s.replace(
    /\(\s*([-+]?[0-9a-zA-Z]+)\s*\/\s*([0-9a-zA-Z]+)\s*\)\s*\^\s*(?:\(\s*([-+]?[0-9a-zA-Z]+)\s*\)|\{([^}]+)\}|([-+]?[0-9a-zA-Z]+))/g,
    (_m, num: string, den: string, p1?: string, p2?: string, p3?: string) => {
      const exp = (p1 ?? p2 ?? p3 ?? '').trim();
      return `$\\left(\\frac{${num}}{${den}}\\right)^{${exp}}$`;
    }
  );

  // 3. Convert standalone exponents: 3^(-2), x^2, a^{m+n}, 10^-5, (x+1)^2
  s = s.replace(
    /(\([0-9a-zA-Z+\-*/.\s]+\)|[0-9a-zA-Z]+)\s*\^\s*(?:\(\s*([-+]?[0-9a-zA-Z+\-*/]+)\s*\)|\{([^}]+)\}|([-+]?[0-9a-zA-Z]+))/g,
    (_m, base: string, p1?: string, p2?: string, p3?: string) => {
      const exp = (p1 ?? p2 ?? p3 ?? '').trim();
      return `$${base}^{${exp}}$`;
    }
  );

  // 4. Convert sqrt(expr) -> $\sqrt{expr}$
  s = s.replace(/sqrt\(\s*([^)]+?)\s*\)/gi, (_m, inner: string) => {
    return `$\\sqrt{${plainExprToLatex(inner)}}$`;
  });

  // 5. Convert standalone simple numeric fractions in parentheses like (2/5), (-3/7)
  // Avoid converting dates like (12/05/2026)
  s = s.replace(
    /\(\s*([-+]?\d{1,4})\s*\/\s*(\d{1,4})\s*\)/g,
    (_m, num: string, den: string) => `$\\frac{${num}}{${den}}$`
  );

  // 5b. Auto-wrap naked LaTeX commands (\frac{, \left(, \sqrt{, \times, \div, \rightarrow, etc.)
  // that leaked outside $...$ delimiters so raw LaTeX NEVER appears on screen!
  if (/\\(?:frac|left|right|sqrt|times|div|cdot|pm|rightarrow|Rightarrow|leq|geq|neq|text|mathrm)\b/.test(s)) {
    s = s.replace(
      /(?:[=+\-<>]\s*)?(?:\\(?:left|right|frac|sqrt|times|div|cdot|pm|rightarrow|Rightarrow|leq|geq|neq|text|mathrm)[^\u0900-\u097F\n$]*?)(?=(?:\s+[\u0900-\u097F]|[,;।!?]\s|$|\n))/g,
      (match) => {
        const clean = match.trim();
        if (!clean || clean.includes('$')) return match;
        return `$${clean}$`;
      }
    );
  }

  // 6. Convert common chemical formulas (H2O, CO2, Fe3O4, H2SO4, etc.)
  for (const [pattern, replacement] of CHEMICAL_FORMULA_MAP) {
    s = s.replace(pattern, replacement);
  }

  return s;
}

function plainExprToLatex(expr: string): string {
  let out = expr.trim();
  // Replace parenthesized fractions first
  out = out.replace(
    /\(\s*([-+]?[0-9a-zA-Z]+)\s*\/\s*([0-9a-zA-Z]+)\s*\)/g,
    '\\left(\\frac{$1}{$2}\\right)'
  );
  // Replace simple fractions a/b
  out = out.replace(/\b([-+]?\d+)\s*\/\s*(\d+)\b/g, '\\frac{$1}{$2}');
  // Replace exponents with parentheses: ^(-2) -> ^{-2}
  out = out.replace(/\^\s*\(\s*([^)]+?)\s*\)/g, '^{$1}');
  // Replace bare exponents: ^-2 or ^5 -> ^{-2} or ^{5}
  out = out.replace(/\^\s*([-+]?[0-9a-zA-Z]+)/g, '^{$1}');
  // Replace multiplication/division symbols
  out = out.replace(/×/g, ' \\times ').replace(/÷/g, ' \\div ').replace(/->/g, ' \\rightarrow ');
  return out;
}

/**
 * Repairs unclosed/multi-line $...$ blocks BEFORE KaTeX tokenization:
 * 1. Collapses stray newlines inside $$...$$ and $...$ into single spaces.
 * 2. Line-by-line auto-repair: if any line has an odd number of unescaped single "$",
 *    appends the missing closing "$" at the end of that line.
 */
function repairBrokenLatexDelimiters(raw: string): string {
  // Normalize \[...\] and \(...\) first
  let text = raw
    .replace(/\r\n/g, '\n')
    .replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => `$$${inner}$$`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => `$${inner}$`);

  // 0. Auto-repair multi-line or orphaned \begin{cases|aligned|align|matrix|pmatrix|bmatrix|array}...\end{...}
  //    (fixes `\begin{cases} ... \end{cases}$$` missing opening $$ or split across lines)
  text = text.replace(
    /(\$\$?)?\s*(\\begin\{(cases|aligned|align\*?|array|pmatrix|bmatrix|vmatrix|matrix)\}[\s\S]*?\\end\{\3\})\s*(\$\$?)?/g,
    (_m, _openDelim: string | undefined, envBody: string) => {
      const collapsed = envBody.replace(/\s*\n+\s*/g, ' ').replace(/\s{2,}/g, ' ').trim();
      return `$$${collapsed}$$`;
    }
  );

  // 0b. Heal orphan single-line `\begin{cases}` or `\end{cases}$$` remnants from previously split lines
  if (/\\begin\{cases\}/.test(text) && !/\\end\{cases\}/.test(text)) {
    text = text.replace(/\\begin\{cases\}/g, '').replace(/\$\$/g, '');
  }
  if (/\\end\{cases\}/.test(text) && !/\\begin\{cases\}/.test(text)) {
    text = text.replace(/\\end\{cases\}/g, '').replace(/\$\$/g, '');
  }

  // 1. Collapse newlines inside paired $$...$$ blocks
  text = text.replace(/\$\$([\s\S]*?)\$\$/g, (_m, inner: string) => {
    const flat = inner.replace(/\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    return `$$${flat}$$`;
  });

  // 2. Collapse newlines inside paired $...$ blocks (only when closing $ exists within 260 chars & no double newline paragraph break)
  text = text.replace(/(?<!\$)\$(?!\$)((?:\\.|[^$\\]){1,260}?)\$(?!\$)/g, (full, inner: string) => {
    if (inner.includes('\n\n')) return full;
    if (!inner.includes('\n')) return full;
    const flat = inner.replace(/\n+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    return `$${flat}$`;
  });

  // 3. Strip lone orphan trailing/leading $$ that have no matching pair on the same line
  const lines = text.split('\n');
  const repairedLines = lines.map((line) => {
    if (!line.includes('$')) return line;
    let working = line;
    const ddMatches = working.match(/\$\$/g);
    if (ddMatches && ddMatches.length % 2 === 1) {
      // If line contains LaTeX commands, wrap cleanly; otherwise strip the stray $$
      const stripped = working.replace(/\$\$/g, '').trim();
      if (/\\[a-zA-Z]+/.test(stripped) && !stripped.includes('$')) {
        working = `$$${stripped}$$`;
      } else {
        working = stripped;
      }
    }

    // Count unescaped single $ (ignoring $$ pairs and \$)
    const withoutDisplay = working.replace(/\$\$[\s\S]*?\$\$/g, '').replace(/\\\$/g, '');
    let singleCount = 0;
    for (let i = 0; i < withoutDisplay.length; i++) {
      if (withoutDisplay[i] === '$') {
        if (withoutDisplay[i + 1] === '$') {
          i += 1;
        } else {
          singleCount += 1;
        }
      }
    }
    if (singleCount % 2 === 1) {
      return `${working.trimEnd()}$`;
    }
    return working;
  });

  return repairedLines.join('\n');
}

/**
 * Balances stray unclosed braces `{}` or orphan `\left` / `\right` inside a LaTeX math token
 * so KaTeX renders cleanly instead of outputting red raw error text.
 */
function sanitizeLatexToken(latex: string): string {
  let out = latex.replace(/\r?\n+/g, ' ').trim();

  // Balance curly braces
  let openBraces = 0;
  for (let i = 0; i < out.length; i++) {
    if (out[i] === '\\') {
      i += 1;
      continue;
    }
    if (out[i] === '{') openBraces += 1;
    else if (out[i] === '}') openBraces = Math.max(0, openBraces - 1);
  }
  if (openBraces > 0) {
    out += '}'.repeat(openBraces);
  }

  // Balance \left and \right counts
  const leftCount = (out.match(/\\left(?![a-zA-Z])/g) || []).length;
  const rightCount = (out.match(/\\right(?![a-zA-Z])/g) || []).length;
  if (leftCount > rightCount) {
    out += ' \\right.'.repeat(leftCount - rightCount);
  } else if (rightCount > leftCount) {
    out = '\\left. '.repeat(rightCount - leftCount) + out;
  }

  // Guard incomplete trailing \frac{a} missing second argument
  out = out.replace(/\\frac\s*\{([^{}]*)\}\s*$/g, '\\frac{$1}{}');

  return out;
}

export function normalizeLegacyMath(input: string): string {
  if (!input) return '';
  const text = repairBrokenLatexDelimiters(input);

  // Split by existing $$...$$ or $...$ blocks so we NEVER double-wrap existing LaTeX
  const tokenRegex = /(\$\$[\s\S]+?\$\$|\$(?:\\.|[^$\\])+\$)/g;
  const parts = text.split(tokenRegex);
  return parts
    .map((part, idx) => {
      // Odd indices are matched LaTeX blocks
      if (idx % 2 === 1) return part;
      return normalizePlainSegment(part);
    })
    .join('');
}

const SUPERSCRIPT_MAP: Record<string, string> = {
  '0': '⁰',
  '1': '¹',
  '2': '²',
  '3': '³',
  '4': '⁴',
  '5': '⁵',
  '6': '⁶',
  '7': '⁷',
  '8': '⁸',
  '9': '⁹',
  '+': '⁺',
  '-': '⁻',
  '(': '⁽',
  ')': '⁾',
  n: 'ⁿ',
  i: 'ⁱ',
};

const SUBSCRIPT_MAP: Record<string, string> = {
  '0': '₀',
  '1': '₁',
  '2': '₂',
  '3': '₃',
  '4': '₄',
  '5': '₅',
  '6': '₆',
  '7': '₇',
  '8': '₈',
  '9': '₉',
  '+': '₊',
  '-': '₋',
};

function toUnicodeSuper(s: string): string {
  return s
    .split('')
    .map((ch) => SUPERSCRIPT_MAP[ch] ?? ch)
    .join('');
}

function toUnicodeSub(s: string): string {
  return s
    .split('')
    .map((ch) => SUBSCRIPT_MAP[ch] ?? ch)
    .join('');
}

/**
 * Converts LaTeX math strings into clean readable Unicode math for Canvas PDF export
 * and plain-text summaries (zero raw $, \frac, or ^ code syntax).
 */
export function formatMathForPlainText(input: string): string {
  if (!input) return '';
  let out = input
    .replace(/\$\$/g, '')
    .replace(/\$/g, '')
    .replace(/\\left/g, '')
    .replace(/\\right/g, '')
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/\\mathrm\{([^}]*)\}/g, '$1')
    .replace(/\\mathbf\{([^}]*)\}/g, '$1')
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '($1/$2)')
    .replace(/\\sqrt\{([^}]*)\}/g, '√($1)')
    .replace(/\\times/g, '×')
    .replace(/\\cdot/g, '·')
    .replace(/\\div/g, '÷')
    .replace(/\\pm/g, '±')
    .replace(/\\rightarrow|\\to/g, '→')
    .replace(/\\leftarrow/g, '←')
    .replace(/\\Rightarrow/g, '⇒')
    .replace(/\\leq|\\le/g, '≤')
    .replace(/\\geq|\\ge/g, '≥')
    .replace(/\\neq|\\ne/g, '≠')
    .replace(/\\approx/g, '≈')
    .replace(/\\pi/g, 'π')
    .replace(/\\theta/g, 'θ')
    .replace(/\\alpha/g, 'α')
    .replace(/\\beta/g, 'β')
    .replace(/\\gamma/g, 'γ')
    .replace(/\\Delta/g, 'Δ')
    .replace(/\\Omega/g, 'Ω')
    .replace(/\\degree|\^\\circ/g, '°')
    .replace(/\\infty/g, '∞')
    .replace(/\^\{([^}]+)\}/g, (_m, g: string) => toUnicodeSuper(g))
    .replace(/\^\(([^)]+)\)/g, (_m, g: string) => toUnicodeSuper(g))
    .replace(/\^([-+]?[0-9n])/g, (_m, g: string) => toUnicodeSuper(g))
    .replace(/_\{([^}]+)\}/g, (_m, g: string) => toUnicodeSub(g))
    .replace(/_([0-9])/g, (_m, g: string) => toUnicodeSub(g))
    .replace(/\\[a-zA-Z]+/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return out;
}

interface ParsedToken {
  kind: 'text' | 'inline-math' | 'display-math';
  value: string;
}

function tokenizeMath(input: string, asFormula?: boolean): ParsedToken[] {
  const trimmed = input.trim();
  if (!trimmed) return [];

  // If caller explicitly marked this as a formula and it has no $ delimiters,
  // render as math ONLY when it contains LaTeX commands or clear math operators without heavy Devanagari prose
  if (asFormula && !trimmed.includes('$')) {
    const hasDevanagari = /[\u0900-\u097F]/.test(trimmed);
    const hasLatexCmd = /\\[a-zA-Z]+/.test(trimmed);
    if (!hasDevanagari && (hasLatexCmd || /[=^_×÷/]/.test(trimmed))) {
      return [{ kind: 'inline-math', value: plainExprToLatex(trimmed) }];
    }
  }

  const normalized = normalizeLegacyMath(input);
  const regex = /(\$\$[\s\S]+?\$\$|\$(?:\\.|[^$\\])+\$)/g;
  const tokens: ParsedToken[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(normalized)) !== null) {
    if (match.index > lastIdx) {
      tokens.push({ kind: 'text', value: normalized.slice(lastIdx, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith('$$') && raw.endsWith('$$')) {
      tokens.push({ kind: 'display-math', value: raw.slice(2, -2).trim() });
    } else {
      tokens.push({ kind: 'inline-math', value: raw.slice(1, -1).trim() });
    }
    lastIdx = match.index + raw.length;
  }

  if (lastIdx < normalized.length) {
    tokens.push({ kind: 'text', value: normalized.slice(lastIdx) });
  }

  return tokens;
}

function renderBoldTextNodes(text: string, keyPrefix: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const boldRegex = /\*\*([^*]+?)\*\*/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let count = 0;

  while ((match = boldRegex.exec(text)) !== null) {
    if (match.index > lastIdx) {
      const plain = text.slice(lastIdx, match.index).replace(/\*/g, '');
      if (plain) nodes.push(<React.Fragment key={`${keyPrefix}-p-${count++}`}>{plain}</React.Fragment>);
    }
    const boldInner = match[1].replace(/\*/g, '');
    if (boldInner) {
      nodes.push(
        <strong
          key={`${keyPrefix}-b-${count++}`}
          className="font-bold text-[#0F172A] dark:text-[#FFFFFF]"
        >
          {boldInner}
        </strong>
      );
    }
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < text.length) {
    const tail = text.slice(lastIdx).replace(/\*/g, '');
    if (tail) nodes.push(<React.Fragment key={`${keyPrefix}-t-${count++}`}>{tail}</React.Fragment>);
  }

  return nodes;
}

export const MathText: React.FC<MathTextProps> = ({
  text,
  className = '',
  parseBold = false,
  asFormula = false,
}) => {
  const renderedParts = useMemo(() => {
    if (!text) return [];
    const tokens = tokenizeMath(text, asFormula);
    return tokens.map((tok, idx) => {
      if (tok.kind === 'text') {
        const cleaned = parseBold ? tok.value : tok.value.replace(/\*/g, '');
        return { kind: 'text' as const, value: cleaned, key: `t-${idx}` };
      }
      try {
        const safeLatex = sanitizeLatexToken(tok.value);
        const html = katex.renderToString(safeLatex, {
          displayMode: tok.kind === 'display-math',
          throwOnError: false,
          strict: false,
          trust: false, // Strict XSS safeguard: blocks \href, \url, \htmlClass, \htmlStyle
          output: 'htmlAndMathml',
        });
        return {
          kind: tok.kind,
          html,
          key: `m-${idx}`,
        };
      } catch {
        return {
          kind: 'text' as const,
          value: formatMathForPlainText(tok.value),
          key: `f-${idx}`,
        };
      }
    });
  }, [text, parseBold, asFormula]);

  if (!text) return null;

  return (
    <span className={`math-text-inline ${className}`.trim()}>
      {renderedParts.map((part) => {
        if (part.kind === 'text') {
          if (parseBold && part.value.includes('**')) {
            return <React.Fragment key={part.key}>{renderBoldTextNodes(part.value, part.key)}</React.Fragment>;
          }
          return <React.Fragment key={part.key}>{part.value}</React.Fragment>;
        }
        if (part.kind === 'display-math') {
          return (
            <span
              key={part.key}
              className="block my-1.5 overflow-x-auto no-scrollbar"
              dangerouslySetInnerHTML={{ __html: part.html }}
            />
          );
        }
        return (
          <span
            key={part.key}
            className="inline-block align-baseline mx-[1px]"
            dangerouslySetInnerHTML={{ __html: part.html }}
          />
        );
      })}
    </span>
  );
};
