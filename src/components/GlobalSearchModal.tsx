import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookMarked,
  BookOpen,
  BrainCircuit,
  CornerDownLeft,
  Layers,
  Library,
  Loader2,
  ScrollText,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { getSubjectColorStyle } from '../lib/subjects';
import type { SubjectConfig } from '../types';

export type GlobalSearchCategory =
  | 'material_chunk'
  | 'past_exam'
  | 'wrong_question'
  | 'weak_point'
  | 'targeted_review'
  | 'knowledge_card';

export interface GlobalSearchResultItem {
  id: string;
  type: GlobalSearchCategory;
  title: string;
  snippet: string;
  subject: string;
  createdAt?: string;
  meta?: Record<string, string | number | boolean | null | undefined>;
}

interface GlobalSearchApiResponse {
  query: string;
  subject: string;
  total: number;
  groups: Record<GlobalSearchCategory, GlobalSearchResultItem[]>;
  items: GlobalSearchResultItem[];
}

interface GlobalSearchModalProps {
  open: boolean;
  onClose: () => void;
  token: string;
  subjects: SubjectConfig[];
  onNavigateResult: (item: GlobalSearchResultItem, query: string) => void;
}

const CATEGORY_META: Array<{
  type: GlobalSearchCategory;
  label: string;
  actionHint: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { type: 'wrong_question', label: '错题本', actionHint: '定位错题', Icon: BookMarked },
  { type: 'weak_point', label: '薄弱知识点', actionHint: '查漏补缺', Icon: BrainCircuit },
  { type: 'knowledge_card', label: '知识点记忆卡', actionHint: '打开卡库', Icon: Layers },
  { type: 'past_exam', label: '历年真题库', actionHint: '打开该卷', Icon: ScrollText },
  { type: 'targeted_review', label: '专题串讲归档', actionHint: '查看讲义', Icon: Sparkles },
  { type: 'material_chunk', label: '教辅资料切片', actionHint: '展开章节', Icon: Library },
];

function renderHighlightedText(text: string, keyword: string): React.ReactNode {
  const cleanQ = keyword.trim();
  if (!cleanQ || !text) return text;
  const escaped = cleanQ.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = text.split(regex);
  if (parts.length <= 1) return text;
  const lowerQ = cleanQ.toLowerCase();
  return parts.map((part, idx) =>
    part.toLowerCase() === lowerQ ? (
      <mark
        key={idx}
        className="px-0.5 rounded bg-amber-300/60 dark:bg-amber-500/35 text-[var(--text-primary)] font-semibold"
      >
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export const GlobalSearchModal: React.FC<GlobalSearchModalProps> = ({
  open,
  onClose,
  token,
  subjects,
  onNavigateResult,
}) => {
  const [queryInput, setQueryInput] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [response, setResponse] = useState<GlobalSearchApiResponse | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const requestSeqRef = useRef(0);

  const enabledSubjects = useMemo(() => {
    const active = subjects.filter((s) => s.enabled);
    return (active.length > 0 ? active : subjects).map((s) => s.name);
  }, [subjects]);

  // Flatten visible items in category display order for keyboard navigation
  const flatItems = useMemo<GlobalSearchResultItem[]>(() => {
    if (!response?.groups) return [];
    const list: GlobalSearchResultItem[] = [];
    for (const meta of CATEGORY_META) {
      const group = response.groups[meta.type];
      if (Array.isArray(group) && group.length > 0) {
        list.push(...group);
      }
    }
    return list;
  }, [response]);

  // Auto-focus when opened
  useEffect(() => {
    if (!open) return;
    setActiveIndex(0);
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [open]);

  // 250ms debounced search
  useEffect(() => {
    if (!open || !token) return;
    const trimmed = queryInput.trim().slice(0, 60);
    if (!trimmed) {
      requestSeqRef.current += 1;
      setLoading(false);
      setError('');
      setResponse(null);
      setActiveIndex(0);
      return;
    }

    const seq = ++requestSeqRef.current;
    const controller = new AbortController();
    setLoading(true);
    setError('');

    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        params.set('q', trimmed);
        if (subjectFilter) params.set('subject', subjectFilter);
        const res = await apiFetch<GlobalSearchApiResponse>(
          `/api/search?${params.toString()}`,
          token,
          { signal: controller.signal }
        );
        if (seq !== requestSeqRef.current) return;
        setResponse(res);
        setActiveIndex(0);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        if (err instanceof Error && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : '检索失败，请稍后重试');
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
        }
      }
    }, 250);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, token, queryInput, subjectFilter]);

  // Keep active keyboard-selected item scrolled into view
  useEffect(() => {
    if (!open || flatItems.length === 0) return;
    const el = itemRefs.current[activeIndex];
    if (el) {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, open, flatItems.length]);

  const handleSelect = (item: GlobalSearchResultItem) => {
    const usedQuery = response?.query || queryInput.trim();
    onNavigateResult(item, usedQuery);
    onClose();
  };

  // Keyboard navigation inside modal
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (flatItems.length === 0) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((prev) => (prev + 1) % flatItems.length);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
      } else if (e.key === 'Enter' && !e.isComposing) {
        const current = flatItems[activeIndex];
        if (current) {
          e.preventDefault();
          handleSelect(current);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, flatItems, activeIndex, response, queryInput]);

  if (!open) return null;

  let runningIdx = 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-start justify-center px-3 sm:px-6 pt-[8vh] sm:pt-[10vh] pb-6 no-print"
      role="dialog"
      aria-modal="true"
      aria-label="全局知识检索"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xl overflow-hidden flex flex-col max-h-[78vh]">
        {/* Search Input Header */}
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center gap-2.5">
          {loading ? (
            <Loader2 className="w-4 h-4 text-[var(--accent)] animate-spin shrink-0" />
          ) : (
            <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
          )}
          <input
            ref={inputRef}
            type="text"
            value={queryInput}
            maxLength={60}
            onChange={(e) => setQueryInput(e.target.value)}
            placeholder="搜索错题、薄弱点、记忆卡、历年真题、串讲讲义、教辅切片..."
            className="flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none min-w-0"
          />
          {queryInput && (
            <button
              type="button"
              onClick={() => {
                setQueryInput('');
                inputRef.current?.focus();
              }}
              aria-label="清空搜索词"
              className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[10px] font-mono text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            ESC
          </button>
        </div>

        {/* Optional Subject Filter Chips */}
        <div className="px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 flex items-center gap-1.5 overflow-x-auto">
          <span className="text-[11px] text-[var(--text-muted)] shrink-0 mr-1">科目：</span>
          <button
            type="button"
            onClick={() => setSubjectFilter('')}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap transition-colors ${
              subjectFilter === ''
                ? 'bg-[var(--accent)] text-white shadow-xs'
                : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            全部科目
          </button>
          {enabledSubjects.map((subj) => (
            <button
              key={subj}
              type="button"
              onClick={() => setSubjectFilter((prev) => (prev === subj ? '' : subj))}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-medium whitespace-nowrap transition-colors ${
                subjectFilter === subj
                  ? 'bg-[var(--accent)] text-white shadow-xs'
                  : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              {subj}
            </button>
          ))}
        </div>

        {/* Results Body */}
        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          {error && (
            <div className="p-3 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {!queryInput.trim() ? (
            <div className="py-10 px-4 text-center space-y-2.5">
              <div className="w-10 h-10 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
                <BookOpen className="w-5 h-5" />
              </div>
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                跨模块全局知识检索
              </div>
              <p className="text-xs text-[var(--text-muted)] max-w-md mx-auto leading-relaxed">
                输入知识点、公式、真题年份或错因关键词（1~60 字），并行检索教辅切片、历年真题、错题本、薄弱点、专题串讲与 SRS 记忆卡，点击即可直达对应页面。
              </p>
            </div>
          ) : loading && !response ? (
            <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
              <span>正在并行检索 6 大知识库...</span>
            </div>
          ) : response && flatItems.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-1.5">
              <div className="text-sm font-medium text-[var(--text-primary)]">
                未找到与“{response.query}”匹配的内容
              </div>
              <p className="text-xs text-[var(--text-muted)]">
                可尝试缩短关键词、切换「全部科目」或换用更通用的知识点名称。
              </p>
            </div>
          ) : response ? (
            <div className="space-y-3.5">
              {CATEGORY_META.map(({ type, label, actionHint, Icon }) => {
                const items = response.groups[type] || [];
                if (items.length === 0) return null;
                return (
                  <div key={type} className="space-y-1">
                    <div className="px-2 flex items-center justify-between text-[11px] font-semibold text-[var(--text-muted)]">
                      <span className="inline-flex items-center gap-1.5">
                        <Icon className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                        <span>{label}</span>
                      </span>
                      <span className="tabular-nums">{items.length} 条命中</span>
                    </div>
                    <div className="space-y-1">
                      {items.map((item) => {
                        const idx = runningIdx++;
                        const isActive = idx === activeIndex;
                        const subjectStyle = item.subject
                          ? getSubjectColorStyle(item.subject, subjects)
                          : null;
                        return (
                          <button
                            key={`${item.type}_${item.id}`}
                            ref={(el) => {
                              itemRefs.current[idx] = el;
                            }}
                            type="button"
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => handleSelect(item)}
                            className={`w-full text-left px-3 py-2.5 rounded-xl border transition-colors flex items-start justify-between gap-3 ${
                              isActive
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)]/70'
                                : 'border-transparent hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {item.subject && subjectStyle && (
                                  <span
                                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border shrink-0 ${subjectStyle.badge}`}
                                  >
                                    {item.subject}
                                  </span>
                                )}
                                <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                                  {renderHighlightedText(item.title, response.query)}
                                </span>
                              </div>
                              {item.snippet && (
                                <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                                  {renderHighlightedText(item.snippet, response.query)}
                                </p>
                              )}
                            </div>
                            <span
                              className={`text-[10px] font-medium shrink-0 inline-flex items-center gap-1 mt-0.5 ${
                                isActive ? 'text-[var(--accent-text)]' : 'text-[var(--text-muted)]'
                              }`}
                            >
                              <span>{actionHint}</span>
                              {isActive && <CornerDownLeft className="w-3 h-3" />}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>

        {/* Footer Shortcut Hints */}
        <div className="px-4 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
          <div className="flex items-center gap-3">
            <span>↑↓ 选择</span>
            <span>↵ 直达</span>
            <span>Esc 关闭</span>
          </div>
          {response && (
            <span className="tabular-nums">
              共命中 {response.total} 条（每类最多 5 条）
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
