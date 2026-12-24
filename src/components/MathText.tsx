import React from 'react';
import katex from 'katex';

interface MathTextProps {
  content: string;
  className?: string;
}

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
      const subParts = part.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
      subParts.forEach((sub, subIdx) => {
        const subKey = `${key}-${subIdx}`;
        if (sub.startsWith('**') && sub.endsWith('**') && sub.length > 4) {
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
        if (seg.startsWith('```') && seg.endsWith('```')) {
          const lines = seg.slice(3, -3).split('\n');
          const lang = lines[0]?.trim() || '';
          const codeBody = lines.slice(lang ? 1 : 0).join('\n');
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

        const lines = seg.split('\n');
        return (
          <div key={`txt-${segIdx}`} className="space-y-2.5">
            {lines.map((line, lIdx) => {
              const trimmed = line.trim();
              if (!trimmed) return <div key={`sp-${lIdx}`} className="h-1.5" />;
              if (trimmed.startsWith('### ')) {
                return (
                  <h4
                    key={`h4-${lIdx}`}
                    className="text-sm font-semibold text-[var(--text-primary)] pt-2"
                  >
                    {renderInlineMathAndEmphasis(trimmed.slice(4), `h4-${segIdx}-${lIdx}`)}
                  </h4>
                );
              }
              if (trimmed.startsWith('## ')) {
                return (
                  <h3
                    key={`h3-${lIdx}`}
                    className="text-base font-semibold text-[var(--text-primary)] pt-3"
                  >
                    {renderInlineMathAndEmphasis(trimmed.slice(3), `h3-${segIdx}-${lIdx}`)}
                  </h3>
                );
              }
              return (
                <p key={`p-${lIdx}`} className="whitespace-pre-wrap">
                  {renderInlineMathAndEmphasis(line, `p-${segIdx}-${lIdx}`)}
                </p>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};

export const MathText = React.memo(MathTextInner);
MathText.displayName = 'MathText';
