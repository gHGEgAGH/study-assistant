import React, { useEffect, useState } from 'react';
import katex from 'katex';
import { MermaidBlock } from './MermaidBlock';

interface MathTextProps {
  content: string;
  className?: string;
}

type TableAlign = 'left' | 'center' | 'right';

type TextBlock =
  | { type: 'spacer' }
  | { type: 'h3'; text: string }
  | { type: 'h4'; text: string }
  | { type: 'image'; alt: string; url: string }
  | { type: 'table'; headers: string[]; alignments: TableAlign[]; rows: string[][] }
  | { type: 'paragraph'; text: string };

const STANDALONE_IMAGE_RE = /^!\[([^\]\n]*)\]\(([^\s)\n]+)(?:\s+"[^"\n]*")?\)$/;
const INLINE_TOKEN_RE = /(!\[[^\]\n]*\]\([^\s)\n]+(?:\s+"[^"\n]*")?\)|\*\*[^*]+\*\*|`[^`]+`)/g;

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

  const cellRe = cells.length === 1 ? /^:?-{3,}:?$/ : /^:?-+:?$/;
  const alignments: TableAlign[] = [];

  for (const cell of cells) {
    if (!cellRe.test(cell)) return null;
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

function isValidTableHeader(rawLine: string, expectedCols: number): string[] | null {
  const trimmed = rawLine.trim();
  if (!trimmed.includes('|')) return null;

  const cells = splitTableRow(trimmed);
  if (cells.length !== expectedCols) return null;
  if (cells.length === 1 && !(trimmed.startsWith('|') && trimmed.endsWith('|'))) {
    return null;
  }
  return cells;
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

    // Markdown pipe table: header row + separator row + 0..N body rows
    if (i + 1 < lines.length) {
      const alignments = parseTableSeparator(lines[i + 1]);
      if (alignments) {
        const headers = isValidTableHeader(line, alignments.length);
        if (headers) {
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
    <figure className="my-3 rounded-xl border border-[#d1d5db] bg-[#ffffff] p-2.5 sm:p-3 flex flex-col items-center gap-1.5 print-avoid-break">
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

function renderLatexSpan(expr: string, displayMode: boolean, key: string) {
  try {
    const html = katex.renderToString(expr.trim(), {
      displayMode,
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
        className="inline-block align-middle mx-0.5 text-[var(--text-primary)]"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  } catch {
    return (
      <code
        key={key}
        className="font-mono text-xs bg-[var(--bg-subtle)] text-[var(--text-primary)] px-1.5 py-0.5 rounded"
      >
        {expr}
      </code>
    );
  }
}

function renderInlineMathAndEmphasis(line: string, lineKey: string): React.ReactNode[] {
  const parts = line.split(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g);
  const nodes: React.ReactNode[] = [];

  parts.forEach((part, idx) => {
    const key = `${lineKey}-${idx}`;
    if (part.startsWith('$$') && part.endsWith('$$') && part.length > 4) {
      nodes.push(renderLatexSpan(part.slice(2, -2), true, key));
    } else if (part.startsWith('$') && part.endsWith('$') && part.length > 2) {
      nodes.push(renderLatexSpan(part.slice(1, -1), false, key));
    } else if (part) {
      const subParts = part.split(INLINE_TOKEN_RE);
      subParts.forEach((sub, subIdx) => {
        const subKey = `${key}-${subIdx}`;
        if (!sub) return;
        const imgMatch = sub.match(STANDALONE_IMAGE_RE);
        if (imgMatch && isSafeHttpsImageUrl(imgMatch[2])) {
          nodes.push(
            <SafeMathImage
              key={subKey}
              src={imgMatch[2].trim()}
              alt={imgMatch[1].trim()}
              inline
            />
          );
        } else if (sub.startsWith('**') && sub.endsWith('**') && sub.length > 4) {
          nodes.push(
            <strong key={subKey} className="font-semibold text-[var(--text-primary)]">
              {sub.slice(2, -2)}
            </strong>
          );
        } else if (sub.startsWith('`') && sub.endsWith('`') && sub.length > 2) {
          nodes.push(
            <code
              key={subKey}
              className="font-mono text-[0.875em] bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-subtle)] px-1.5 py-0.5 rounded"
            >
              {sub.slice(1, -1)}
            </code>
          );
        } else {
          nodes.push(<React.Fragment key={subKey}>{sub}</React.Fragment>);
        }
      });
    }
  });

  return nodes;
}

const MathTextInner: React.FC<MathTextProps> = ({ content, className = '' }) => {
  if (!content) return null;

  const segments = content.split(/(```[\s\S]*?```|\$\$[\s\S]+?\$\$)/g);

  return (
    <div className={`space-y-3 leading-[1.75] text-[var(--text-primary)] ${className}`}>
      {segments.map((seg, segIdx) => {
        if (seg.startsWith('```') && seg.endsWith('```') && seg.length >= 6) {
          const inner = seg.slice(3, -3).replace(/\r\n?/g, '\n');
          const firstNewline = inner.indexOf('\n');
          const lang = firstNewline === -1 ? '' : inner.slice(0, firstNewline).trim();
          const rawBody = firstNewline === -1 ? inner : inner.slice(firstNewline + 1);
          const codeBody = rawBody.replace(/\n$/, '');

          if (lang.toLowerCase() === 'mermaid' && codeBody.trim()) {
            return <MermaidBlock key={`mermaid-${segIdx}`} code={codeBody} />;
          }

          return (
            <div
              key={`code-${segIdx}`}
              className="my-3 rounded-xl overflow-hidden border border-[var(--border-subtle)] bg-[var(--code-bg)]"
            >
              {lang && (
                <div className="px-4 py-1.5 text-[11px] font-mono text-slate-400 border-b border-white/10">
                  {lang}
                </div>
              )}
              <pre className="overflow-x-auto p-4 text-[13px] leading-6 text-[var(--code-text)] font-mono">
                <code>{codeBody}</code>
              </pre>
            </div>
          );
        }

        if (seg.startsWith('$$') && seg.endsWith('$$') && seg.length > 4) {
          return renderLatexSpan(seg.slice(2, -2), true, `dm-${segIdx}`);
        }

        const blocks = parseTextBlocks(seg);
        return (
          <div key={`txt-${segIdx}`} className="space-y-2.5">
            {blocks.map((block, bIdx) => {
              const blockKey = `${segIdx}-${bIdx}`;
              switch (block.type) {
                case 'spacer':
                  return <div key={`sp-${blockKey}`} className="h-1.5" />;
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
                      className="math-table-wrap my-3 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] print-avoid-break"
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
