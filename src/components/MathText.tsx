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
          className="katex-display my-2 overflow-x-auto"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    }
    return (
      <span
        key={key}
        className="inline-block align-middle"
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  } catch {
    return (
      <code key={key} className="font-mono text-xs bg-slate-100 px-1 py-0.5 rounded">
        {expr}
      </code>
    );
  }
}

function renderInlineMathAndEmphasis(line: string, lineKey: string): React.ReactNode[] {
  // Split by $$...$$ or $...$
  const parts = line.split(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g);
  const nodes: React.ReactNode[] = [];

  parts.forEach((part, idx) => {
    const key = `${lineKey}-${idx}`;
    if (part.startsWith('$$') && part.endsWith('$$') && part.length > 4) {
      nodes.push(renderLatexSpan(part.slice(2, -2), true, key));
    } else if (part.startsWith('$') && part.endsWith('$') && part.length > 2) {
      nodes.push(renderLatexSpan(part.slice(1, -1), false, key));
    } else if (part) {
      // Render **bold** and `inline code` safely as React elements
      const subParts = part.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
      subParts.forEach((sub, subIdx) => {
        const subKey = `${key}-${subIdx}`;
        if (sub.startsWith('**') && sub.endsWith('**') && sub.length > 4) {
          nodes.push(
            <strong key={subKey} className="font-semibold text-slate-900">
              {sub.slice(2, -2)}
            </strong>
          );
        } else if (sub.startsWith('`') && sub.endsWith('`') && sub.length > 2) {
          nodes.push(
            <code
              key={subKey}
              className="font-mono text-[0.875em] bg-slate-100 text-slate-800 px-1.5 py-0.5 rounded"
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

export const MathText: React.FC<MathTextProps> = ({ content, className = '' }) => {
  if (!content) return null;

  // First separate fenced code blocks ```lang ... ``` and display math blocks $$...$$
  const segments = content.split(/(```[\s\S]*?```|\$\$[\s\S]+?\$\$)/g);

  return (
    <div className={`space-y-2 leading-relaxed text-slate-800 ${className}`}>
      {segments.map((seg, segIdx) => {
        if (seg.startsWith('```') && seg.endsWith('```')) {
          const lines = seg.slice(3, -3).split('\n');
          const lang = lines[0]?.trim() || '';
          const codeBody = lines.slice(lang ? 1 : 0).join('\n');
          return (
            <pre
              key={`code-${segIdx}`}
              className="my-2 overflow-x-auto rounded-lg border border-slate-200 bg-slate-900 p-3.5 text-xs leading-5 text-slate-100 font-mono"
            >
              <code>{codeBody}</code>
            </pre>
          );
        }

        if (seg.startsWith('$$') && seg.endsWith('$$') && seg.length > 4) {
          return renderLatexSpan(seg.slice(2, -2), true, `dm-${segIdx}`);
        }

        const lines = seg.split('\n');
        return (
          <div key={`txt-${segIdx}`} className="space-y-1.5">
            {lines.map((line, lIdx) => {
              const trimmed = line.trim();
              if (!trimmed) return <div key={`sp-${lIdx}`} className="h-1" />;
              if (trimmed.startsWith('### ')) {
                return (
                  <h4 key={`h4-${lIdx}`} className="text-sm font-semibold text-slate-900 pt-1">
                    {renderInlineMathAndEmphasis(trimmed.slice(4), `h4-${segIdx}-${lIdx}`)}
                  </h4>
                );
              }
              if (trimmed.startsWith('## ')) {
                return (
                  <h3 key={`h3-${lIdx}`} className="text-base font-semibold text-slate-900 pt-2">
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
