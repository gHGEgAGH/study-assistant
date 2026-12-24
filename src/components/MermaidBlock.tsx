import React, { useEffect, useState } from 'react';

interface MermaidBlockProps {
  code: string;
}

type MermaidApi = typeof import('mermaid')['default'];

const MAX_SVG_CACHE_ENTRIES = 200;
const svgCache = new Map<string, string>();

let mermaidLoadPromise: Promise<MermaidApi> | null = null;
let mermaidInitialized = false;
let renderQueue: Promise<void> = Promise.resolve();
let renderSeq = 0;

function loadMermaid(): Promise<MermaidApi> {
  if (!mermaidLoadPromise) {
    mermaidLoadPromise = import('mermaid')
      .then((mod) => {
        const api = mod.default;
        if (!mermaidInitialized) {
          api.initialize({
            startOnLoad: false,
            securityLevel: 'strict',
            theme: 'neutral',
            fontFamily:
              '-apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif',
            flowchart: {
              htmlLabels: false,
              useMaxWidth: true,
            },
            sequence: {
              useMaxWidth: true,
            },
            state: {
              useMaxWidth: true,
            },
            suppressErrorRendering: true,
          });
          mermaidInitialized = true;
        }
        return api;
      })
      .catch((err) => {
        mermaidLoadPromise = null;
        throw err;
      });
  }
  return mermaidLoadPromise;
}

function enqueueRender<T>(task: () => Promise<T>): Promise<T> {
  const next = renderQueue.then(task, task);
  renderQueue = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

function cacheSvg(key: string, svg: string): void {
  if (svgCache.size >= MAX_SVG_CACHE_ENTRIES) {
    const oldestKey = svgCache.keys().next().value;
    if (oldestKey !== undefined) {
      svgCache.delete(oldestKey);
    }
  }
  svgCache.set(key, svg);
}

const MermaidBlockInner: React.FC<MermaidBlockProps> = ({ code }) => {
  const normalizedCode = code.replace(/\r\n?/g, '\n').trim();
  const [svg, setSvg] = useState<string>(() => svgCache.get(normalizedCode) || '');
  const [errorMsg, setErrorMsg] = useState<string>('');

  useEffect(() => {
    if (!normalizedCode) {
      setSvg('');
      setErrorMsg('空图示定义');
      return;
    }

    const cached = svgCache.get(normalizedCode);
    if (cached) {
      setSvg(cached);
      setErrorMsg('');
      return;
    }

    let cancelled = false;
    setSvg('');
    setErrorMsg('');

    void enqueueRender(async () => {
      if (cancelled) return;

      const hitAfterWait = svgCache.get(normalizedCode);
      if (hitAfterWait) {
        if (!cancelled) {
          setSvg(hitAfterWait);
          setErrorMsg('');
        }
        return;
      }

      const renderId = `mermaid-svg-${++renderSeq}-${Date.now().toString(36)}`;
      try {
        const mermaid = await loadMermaid();
        if (cancelled) return;
        const result = await mermaid.render(renderId, normalizedCode);
        const renderedSvg = result?.svg?.trim() || '';
        if (!renderedSvg) {
          throw new Error('渲染结果为空');
        }
        cacheSvg(normalizedCode, renderedSvg);
        if (!cancelled) {
          setSvg(renderedSvg);
          setErrorMsg('');
        }
      } catch (err) {
        if (!cancelled) {
          setSvg('');
          setErrorMsg(err instanceof Error ? err.message : '语法解析失败');
        }
      } finally {
        if (typeof document !== 'undefined') {
          document.getElementById(`d${renderId}`)?.remove();
        }
      }
    });

    return () => {
      cancelled = true;
    };
  }, [normalizedCode]);

  if (errorMsg) {
    return (
      <div className="my-3 rounded-xl border border-amber-500/35 bg-[var(--bg-subtle)] overflow-hidden print-avoid-break">
        <div className="px-3.5 py-2 text-xs text-amber-700 dark:text-amber-300 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
          <span>结构图渲染失败，已降级展示原始结构文本</span>
          <span className="font-mono text-[10px] opacity-75">mermaid</span>
        </div>
        <pre className="overflow-x-auto p-3.5 text-[12px] leading-6 text-[var(--text-primary)] font-mono">
          <code>{normalizedCode}</code>
        </pre>
      </div>
    );
  }

  if (!svg) {
    return (
      <div className="mermaid-diagram-frame my-3 rounded-xl border p-4 text-center text-xs text-[#6b7280] print-avoid-break">
        正在渲染结构示意图...
      </div>
    );
  }

  return (
    <div
      className="mermaid-diagram-frame my-3 rounded-xl border overflow-x-auto p-3 sm:p-4 print-avoid-break"
      role="img"
      aria-label="结构示意图"
    >
      <div
        className="mermaid-diagram-svg"
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  );
};

export const MermaidBlock = React.memo(MermaidBlockInner);
MermaidBlock.displayName = 'MermaidBlock';
