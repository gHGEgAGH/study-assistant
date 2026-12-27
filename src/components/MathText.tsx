import React, { useEffect, useState } from 'react';
import katex from 'katex';
import { MermaidBlock } from './MermaidBlock';

interface MathTextProps {
  content: string;
  className?: string;
}

type TableAlign = 'left' | 'center' | 'right';

type TopSegment =
  | { type: 'code'; lang: string; body: string }
  | { type: 'display-math'; expr: string }
  | { type: 'text'; text: string };

type TextBlock =
  | { type: 'spacer' }
  | { type: 'h3'; text: string }
  | { type: 'h4'; text: string }
  | { type: 'image'; alt: string; url: string }
  | { type: 'table'; headers: string[]; alignments: TableAlign[]; rows: string[][] }
  | { type: 'paragraph'; text: string };

type InlineToken =
  | { type: 'code'; text: string }
  | { type: 'image'; alt: string; url: string }
  | { type: 'display-math'; expr: string }
  | { type: 'inline-math'; expr: string }
  | { type: 'strong'; text: string }
  | { type: 'text'; text: string };

const STANDALONE_IMAGE_RE = /^!\[([^\]\n]*)\]\(([^\s)\n]+)(?:\s+"[^"\n]*")?\)$/;
const UNICODE_MATH_SYMBOL_RE = /([∞μ→←↔≤≥≠×÷±∈∉⊂⊆∪∩∑∏√≈≡])/g;
const SENTENCE_BREAK_CJK_RE = /[。？！；]/;

function isSafeHttpsImageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' &&
      Boolean(parsed.hostname) &&
      !parsed.username &&
      !parsed.password
    );
  } catch {
    return false;
  }
}

/**
 * Top-level block tokenizer:
 * 1) Strictly extracts fenced code blocks (``` or ~~~) FIRST so math delimiters ($...$) inside code are never touched.
 * 2) Extracts display math blocks ($$...$$ and \[...\]) SECOND.
 * 3) Leaves everything else as text segments for table/heading/paragraph parsing.
 */
function splitTopLevelSegments(rawContent: string): TopSegment[] {
  const content = rawContent.replace(/\r\n?/g, '\n');
  const lines = content.split('\n');
  const segments: TopSegment[] = [];
  let textBuf: string[] = [];

  const flushText = () => {
    if (textBuf.length === 0) return;
    const chunk = textBuf.join('\n');
    textBuf = [];
    // Within non-code text, extract display math blocks ($$...$$ or \[...\])
    const displayRe = /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\])/g;
    let lastIdx = 0;
    let match: RegExpExecArray | null;
    while ((match = displayRe.exec(chunk)) !== null) {
      if (match.index > lastIdx) {
        segments.push({ type: 'text', text: chunk.slice(lastIdx, match.index) });
      }
      const raw = match[0];
      const expr = raw.startsWith('$$') ? raw.slice(2, -2) : raw.slice(2, -2);
      if (expr.trim()) {
        segments.push({ type: 'display-math', expr });
      } else {
        segments.push({ type: 'text', text: raw });
      }
      lastIdx = match.index + raw.length;
    }
    if (lastIdx < chunk.length) {
      segments.push({ type: 'text', text: chunk.slice(lastIdx) });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const openMatch = line.match(/^[ \t]*(`{3,}|~{3,})([^\n]*)$/);
    if (openMatch) {
      const fence = openMatch[1];
      const fenceChar = fence[0];
      const fenceLen = fence.length;
      const rest = openMatch[2].trim();

      // Handle single-line fenced block like ```cpp int x = 1; ```
      if (rest.endsWith(fence) && rest.length > fenceLen) {
        flushText();
        const innerSingle = rest.slice(0, -fenceLen).trim();
        const firstSpace = innerSingle.indexOf(' ');
        const lang = firstSpace > 0 ? innerSingle.slice(0, firstSpace).trim() : '';
        const body = firstSpace > 0 ? innerSingle.slice(firstSpace + 1).trim() : innerSingle;
        segments.push({ type: 'code', lang, body });
        continue;
      }

      // Scan forward for matching closing fence
      const closeRe = new RegExp(`^[ \\t]*${fenceChar}{${fenceLen},}[ \\t]*$`);
      let closeIdx = -1;
      for (let j = i + 1; j < lines.length; j += 1) {
        if (closeRe.test(lines[j])) {
          closeIdx = j;
          break;
        }
      }

      if (closeIdx !== -1) {
        flushText();
        const lang = rest.split(/\s+/)[0] || '';
        const body = lines.slice(i + 1, closeIdx).join('\n');
        segments.push({ type: 'code', lang, body });
        i = closeIdx;
        continue;
      }
    }

    textBuf.push(line);
  }

  flushText();
  return segments;
}

function hasUnescapedCharAhead(str: string, startIndex: number, target: string): boolean {
  for (let i = startIndex; i < str.length; i += 1) {
    const ch = str[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === target) return true;
  }
  return false;
}

function splitTableRow(rawLine: string): string[] {
  let line = rawLine.trim();
  if (line.startsWith('|')) {
    line = line.slice(1);
  }
  if (line.endsWith('|') && !line.endsWith('\\|')) {
    line = line.slice(0, -1);
  }

  const cells: string[] = [];
  let current = '';
  let inInlineMath = false;
  let inInlineCode = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];

    if (ch === '\\' && i + 1 < line.length) {
      const next = line[i + 1];
      if (next === '|') {
        current += '|';
        i += 1;
        continue;
      }
      current += ch + next;
      i += 1;
      continue;
    }

    if (ch === '`' && !inInlineMath) {
      if (inInlineCode) {
        inInlineCode = false;
      } else if (hasUnescapedCharAhead(line, i + 1, '`')) {
        inInlineCode = true;
      }
      current += ch;
      continue;
    }

    if (ch === '$' && !inInlineCode) {
      if (inInlineMath) {
        inInlineMath = false;
      } else if (hasUnescapedCharAhead(line, i + 1, '$')) {
        inInlineMath = true;
      }
      current += ch;
      continue;
    }

    if (ch === '|' && !inInlineMath && !inInlineCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  cells.push(current.trim());
  return cells;
}

function parseTableSeparator(rawLine: string): TableAlign[] | null {
  const trimmed = rawLine.trim();
  if (!trimmed.includes('|')) return null;

  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;

  // Tolerate Unicode dashes (— / –) and stray spaces inside separator cells
  const cellRe = cells.length === 1 ? /^:?[-—–\s]{3,}:?$/ : /^:?[-—–\s]+:?$/;
  const alignments: TableAlign[] = [];

  for (const rawCell of cells) {
    const cell = rawCell.trim();
    if (!cell || !/[-—–]/.test(cell) || !cellRe.test(cell)) return null;
    const leftColon = cell.startsWith(':');
    const rightColon = cell.endsWith(':');
    if (leftColon && rightColon) {
      alignments.push('center');
    } else if (rightColon) {
      alignments.push('right');
    } else {
      alignments.push('left');
    }
  }

  return alignments;
}

function parseTableHeader(rawLine: string, sepAlignments: TableAlign[]): {
  headers: string[];
  alignments: TableAlign[];
} | null {
  const trimmed = rawLine.trim();
  if (!trimmed.includes('|')) return null;

  const cells = splitTableRow(trimmed);
  if (cells.length === 0) return null;
  if (cells.length === 1 && !(trimmed.startsWith('|') && trimmed.endsWith('|'))) {
    return null;
  }

  // Tolerate off-by-one separator columns from LLM output instead of degrading to raw `|` text
  if (Math.abs(cells.length - sepAlignments.length) > 2) {
    return null;
  }

  const colCount = Math.max(cells.length, sepAlignments.length);
  const headers = Array.from({ length: colCount }, (_, idx) => cells[idx] ?? '');
  const alignments = Array.from({ length: colCount }, (_, idx) => sepAlignments[idx] ?? 'left');
  return { headers, alignments };
}

function parseTextBlocks(segment: string): TextBlock[] {
  const lines = segment.replace(/\r\n?/g, '\n').split('\n');
  const blocks: TextBlock[] = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      blocks.push({ type: 'spacer' });
      continue;
    }

    // Markdown GFM pipe table: header row + separator row + 0..N body rows
    if (i + 1 < lines.length) {
      const sepAlignments = parseTableSeparator(lines[i + 1]);
      if (sepAlignments) {
        const parsedHeader = parseTableHeader(line, sepAlignments);
        if (parsedHeader) {
          const { headers, alignments } = parsedHeader;
          const rows: string[][] = [];
          let j = i + 2;
          while (j < lines.length) {
            const bodyLine = lines[j];
            const bodyTrimmed = bodyLine.trim();
            if (
              !bodyTrimmed ||
              !bodyTrimmed.includes('|') ||
              bodyTrimmed.startsWith('## ') ||
              bodyTrimmed.startsWith('### ')
            ) {
              break;
            }
            // Skip duplicate separator lines if model emitted them inside table body
            if (parseTableSeparator(bodyLine)) {
              j += 1;
              continue;
            }
            const parsedRow = splitTableRow(bodyLine);
            const normalizedRow = Array.from(
              { length: headers.length },
              (_, colIdx) => parsedRow[colIdx] ?? ''
            );
            rows.push(normalizedRow);
            j += 1;
          }

          blocks.push({ type: 'table', headers, alignments, rows });
          i = j - 1;
          continue;
        }
      }
    }

    if (trimmed.startsWith('### ')) {
      blocks.push({ type: 'h4', text: trimmed.slice(4) });
      continue;
    }

    if (trimmed.startsWith('## ')) {
      blocks.push({ type: 'h3', text: trimmed.slice(3) });
      continue;
    }

    const imgMatch = trimmed.match(STANDALONE_IMAGE_RE);
    if (imgMatch && isSafeHttpsImageUrl(imgMatch[2])) {
      blocks.push({ type: 'image', alt: imgMatch[1].trim(), url: imgMatch[2].trim() });
      continue;
    }

    blocks.push({ type: 'paragraph', text: line });
  }

  return blocks;
}

interface SafeMathImageProps {
  src: string;
  alt: string;
  inline?: boolean;
}

const SafeMathImage: React.FC<SafeMathImageProps> = ({ src, alt, inline = false }) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (failed) {
    if (inline) {
      return (
        <span className="inline-block rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] px-2 py-0.5 text-xs text-[var(--text-muted)]">
          [图片加载失败{alt ? `：${alt}` : ''}]
        </span>
      );
    }
    return (
      <div className="my-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 py-2.5 text-xs text-[var(--text-muted)]">
        配图暂无法加载{alt ? `（${alt}）` : ''}
      </div>
    );
  }

  if (inline) {
    return (
      <span className="inline-block my-1.5 rounded-lg border border-[#d1d5db] bg-[#ffffff] p-1.5 align-middle max-w-full">
        <img
          src={src}
          alt={alt || '题目配图'}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="max-w-full h-auto max-h-[420px] object-contain rounded block"
        />
      </span>
    );
  }

  return (
    <figure className="diagram-wrap my-3 rounded-xl border border-[#d1d5db] bg-[#ffffff] p-2.5 sm:p-3 flex flex-col items-center gap-1.5 print-avoid-break">
      <img
        src={src}
        alt={alt || '题目配图'}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
        className="max-w-full h-auto max-h-[520px] object-contain rounded"
      />
      {alt && (
        <figcaption className="text-[11px] text-[#4b5563] text-center">{alt}</figcaption>
      )}
    </figure>
  );
};

function sanitizeLatexExpr(raw: string): string {
  return raw
    .trim()
    .replace(/\^\{\s*\\wedge\s*\}/g, '^')
    .replace(/\\wedge\s*(?=\d)/g, '^')
    .replace(/∞/g, '\\infty ')
    .replace(/≤/g, '\\le ')
    .replace(/≥/g, '\\ge ')
    .replace(/≠/g, '\\ne ')
    .replace(/→/g, '\\rightarrow ')
    .replace(/×/g, '\\times ')
    .replace(/μ/g, '\\mu ');
}

function renderLatexSpan(expr: string, displayMode: boolean, key: string) {
  const cleaned = sanitizeLatexExpr(expr);
  if (!cleaned) return null;

  try {
    // Use `output: 'html'` to avoid hidden `.katex-mathml` duplicate glyphs in print/PDF extractors
    const html = katex.renderToString(cleaned, {
      displayMode,
      output: 'html',
      throwOnError: false,
      strict: false,
      trust: false,
    });
    if (displayMode) {
      return (
        <div
          key={key}
          className="katex-display my-3 px-3 py-2.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] overflow-x-auto text-[var(--text-primary)]"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    }
    return (
      <span
        key={key}
        className="inline-block align-baseline mx-0.5 text-[var(--text-primary)]"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  } catch {
    return (
      <code
        key={key}
        className="font-mono text-xs bg-[var(--bg-subtle)] text-[var(--text-primary)] px-1.5 py-0.5 rounded"
      >
        {cleaned}
      </code>
    );
  }
}

function renderTextWithMathSymbols(text: string, baseKey: string): React.ReactNode {
  if (!UNICODE_MATH_SYMBOL_RE.test(text)) {
    return text;
  }
  UNICODE_MATH_SYMBOL_RE.lastIndex = 0;
  const parts = text.split(UNICODE_MATH_SYMBOL_RE);
  return parts.map((part, idx) => {
    if (!part) return null;
    if (idx % 2 === 1) {
      return (
        <span key={`${baseKey}-sym-${idx}`} className="math-sym">
          {part}
        </span>
      );
    }
    return <React.Fragment key={`${baseKey}-t-${idx}`}>{part}</React.Fragment>;
  });
}

function isLikelyValidInlineMath(expr: string): boolean {
  const trimmed = expr.trim();
  if (!trimmed) return false;
  // Guard against accidental pairing across full Chinese sentences
  if (SENTENCE_BREAK_CJK_RE.test(trimmed)) return false;
  // Unmatched trailing/leading stray bracket artifacts like "]cwnd=8KB" should not become raw garbage
  return true;
}

/**
 * Tokenizes a single line with strict precedence:
 * 1) Inline code (`...`) FIRST — math inside inline code is never parsed.
 * 2) Inline images (![...](...)) SECOND.
 * 3) Display/inline math ($$...$$, \(...\), $...$) THIRD with escaped \$ and stray-$ tolerance.
 * 4) Bold (**...**) FOURTH.
 */
function tokenizeInline(line: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let i = 0;
  let plainBuf = '';

  const flushPlain = () => {
    if (!plainBuf) return;
    // Strip stray unpaired escaped/naked `$` before punctuation like `$=(3,3,2)` or `$]cwnd` only if clearly broken?
    // Keep normal text untouched, unescape `\$` -> `$`
    tokens.push({ type: 'text', text: plainBuf });
    plainBuf = '';
  };

  while (i < line.length) {
    const ch = line[i];

    // Escaped dollar `\$` -> literal `$`
    if (ch === '\\' && line[i + 1] === '$') {
      plainBuf += '$';
      i += 2;
      continue;
    }

    // 1. Inline code: `...` (takes strict priority over math)
    if (ch === '`') {
      const endTick = line.indexOf('`', i + 1);
      if (endTick > i + 1) {
        flushPlain();
        tokens.push({ type: 'code', text: line.slice(i + 1, endTick) });
        i = endTick + 1;
        continue;
      }
    }

    // 2. Inline image: ![alt](https://...)
    if (ch === '!' && line[i + 1] === '[') {
      const sub = line.slice(i);
      const imgMatch = sub.match(/^!\[([^\]\n]*)\]\(([^\s)\n]+)(?:\s+"[^"\n]*")?\)/);
      if (imgMatch && isSafeHttpsImageUrl(imgMatch[2])) {
        flushPlain();
        tokens.push({ type: 'image', alt: imgMatch[1].trim(), url: imgMatch[2].trim() });
        i += imgMatch[0].length;
        continue;
      }
    }

    // 3a. Inline display math: $$...$$
    if (ch === '$' && line[i + 1] === '$') {
      const closeIdx = line.indexOf('$$', i + 2);
      if (closeIdx > i + 2) {
        const expr = line.slice(i + 2, closeIdx);
        if (expr.trim()) {
          flushPlain();
          tokens.push({ type: 'display-math', expr });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // 3b. LaTeX \( ... \)
    if (ch === '\\' && line[i + 1] === '(') {
      const closeIdx = line.indexOf('\\)', i + 2);
      if (closeIdx > i + 2) {
        const expr = line.slice(i + 2, closeIdx);
        if (isLikelyValidInlineMath(expr)) {
          flushPlain();
          tokens.push({ type: 'inline-math', expr });
          i = closeIdx + 2;
          continue;
        }
      }
    }

    // 3c. Inline math: $...$
    if (ch === '$') {
      // Find matching unescaped closing `$` on the same line
      let closeIdx = -1;
      for (let j = i + 1; j < line.length; j += 1) {
        if (line[j] === '\\') {
          j += 1;
          continue;
        }
        if (line[j] === '$') {
          closeIdx = j;
          break;
        }
      }

      if (closeIdx > i + 1) {
        const candidate = line.slice(i + 1, closeIdx);
        if (isLikelyValidInlineMath(candidate)) {
          flushPlain();
          tokens.push({ type: 'inline-math', expr: candidate });
          i = closeIdx + 1;
          continue;
        }
      } else {
        // Unpaired stray `$` (e.g. broken model output like `$=(3,3,2)` or `$=1801` or `$]cwnd`):
        // If immediately followed by `=`, `(`, or digits/identifier without a closing `$`, drop the broken delimiter
        // so raw `$` does not leak onto the exam paper.
        const nextCh = line[i + 1] || '';
        if (nextCh === '=' || nextCh === ']' || nextCh === '(') {
          i += 1;
          continue;
        }
      }
    }

    // 4. Bold: **...**
    if (ch === '*' && line[i + 1] === '*') {
      const closeIdx = line.indexOf('**', i + 2);
      if (closeIdx > i + 2) {
        flushPlain();
        tokens.push({ type: 'strong', text: line.slice(i + 2, closeIdx) });
        i = closeIdx + 2;
        continue;
      }
    }

    plainBuf += ch;
    i += 1;
  }

  flushPlain();
  return tokens;
}

function renderInlineMathAndEmphasis(line: string, lineKey: string): React.ReactNode[] {
  const tokens = tokenizeInline(line);
  return tokens.map((tok, idx) => {
    const key = `${lineKey}-${idx}`;
    switch (tok.type) {
      case 'code':
        return (
          <code
            key={key}
            className="font-mono text-[0.875em] bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-subtle)] px-1.5 py-0.5 rounded"
          >
            {tok.text}
          </code>
        );
      case 'image':
        return <SafeMathImage key={key} src={tok.url} alt={tok.alt} inline />;
      case 'display-math':
        return renderLatexSpan(tok.expr, true, key);
      case 'inline-math':
        return renderLatexSpan(tok.expr, false, key);
      case 'strong':
        return (
          <strong key={key} className="font-semibold text-[var(--text-primary)]">
            {renderInlineMathAndEmphasis(tok.text, `${key}-b`)}
          </strong>
        );
      default:
        return (
          <React.Fragment key={key}>{renderTextWithMathSymbols(tok.text, key)}</React.Fragment>
        );
    }
  });
}

const MathTextInner: React.FC<MathTextProps> = ({ content, className = '' }) => {
  if (!content) return null;

  const segments = splitTopLevelSegments(content);

  return (
    <div className={`math-text-root space-y-3 leading-[1.75] text-[var(--text-primary)] ${className}`}>
      {segments.map((seg, segIdx) => {
        if (seg.type === 'code') {
          if (seg.lang.toLowerCase() === 'mermaid' && seg.body.trim()) {
            return <MermaidBlock key={`mermaid-${segIdx}`} code={seg.body} />;
          }

          return (
            <div
              key={`code-${segIdx}`}
              className="code-block print-avoid-break my-3 rounded-xl overflow-hidden border border-[var(--border-subtle)] bg-[var(--code-bg)]"
            >
              {seg.lang && (
                <div className="code-block-lang px-4 py-1.5 text-[11px] font-mono text-slate-400 border-b border-white/10">
                  {seg.lang}
                </div>
              )}
              <pre className="overflow-x-auto p-4 text-[13px] leading-6 text-[var(--code-text)] font-mono">
                <code>{seg.body}</code>
              </pre>
            </div>
          );
        }

        if (seg.type === 'display-math') {
          return renderLatexSpan(seg.expr, true, `dm-${segIdx}`);
        }

        const blocks = parseTextBlocks(seg.text);
        return (
          <div key={`txt-${segIdx}`} className="math-text-section space-y-2.5">
            {blocks.map((block, bIdx) => {
              const blockKey = `${segIdx}-${bIdx}`;
              switch (block.type) {
                case 'spacer':
                  return <div key={`sp-${blockKey}`} className="math-spacer h-1.5" />;
                case 'h4':
                  return (
                    <h4
                      key={`h4-${blockKey}`}
                      className="text-sm font-semibold text-[var(--text-primary)] pt-2"
                    >
                      {renderInlineMathAndEmphasis(block.text, `h4-${blockKey}`)}
                    </h4>
                  );
                case 'h3':
                  return (
                    <h3
                      key={`h3-${blockKey}`}
                      className="text-base font-semibold text-[var(--text-primary)] pt-3"
                    >
                      {renderInlineMathAndEmphasis(block.text, `h3-${blockKey}`)}
                    </h3>
                  );
                case 'image':
                  return (
                    <SafeMathImage
                      key={`img-${blockKey}`}
                      src={block.url}
                      alt={block.alt}
                    />
                  );
                case 'table':
                  return (
                    <div
                      key={`tbl-${blockKey}`}
                      className="table-wrap math-table-wrap my-3 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] print-avoid-break"
                    >
                      <table className="w-full border-collapse text-[13px] leading-relaxed">
                        <thead>
                          <tr className="bg-[var(--bg-subtle)] border-b border-[var(--border-strong)]">
                            {block.headers.map((cell, cIdx) => (
                              <th
                                key={`th-${cIdx}`}
                                style={{ textAlign: block.alignments[cIdx] || 'left' }}
                                className="px-3 py-2 font-semibold text-[var(--text-primary)] border-r last:border-r-0 border-[var(--border-subtle)]"
                              >
                                {renderInlineMathAndEmphasis(cell, `th-${blockKey}-${cIdx}`)}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {block.rows.map((row, rIdx) => (
                            <tr
                              key={`tr-${rIdx}`}
                              className="border-b last:border-b-0 border-[var(--border-subtle)] odd:bg-[var(--bg-surface)] even:bg-[var(--bg-subtle)]/40"
                            >
                              {row.map((cell, cIdx) => (
                                <td
                                  key={`td-${cIdx}`}
                                  style={{ textAlign: block.alignments[cIdx] || 'left' }}
                                  className="px-3 py-2 text-[var(--text-primary)] border-r last:border-r-0 border-[var(--border-subtle)] align-top"
                                >
                                  {renderInlineMathAndEmphasis(
                                    cell,
                                    `td-${blockKey}-${rIdx}-${cIdx}`
                                  )}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                default:
                  return (
                    <p key={`p-${blockKey}`} className="whitespace-pre-wrap">
                      {renderInlineMathAndEmphasis(block.text, `p-${blockKey}`)}
                    </p>
                  );
              }
            })}
          </div>
        );
      })}
    </div>
  );
};

export const MathText = React.memo(MathTextInner);
MathText.displayName = 'MathText';
