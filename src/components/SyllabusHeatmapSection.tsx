import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Clock,
  Grid2x2,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import type {
  SyllabusHeatmapModuleItem,
  SyllabusHeatmapResponse,
  SyllabusHeatmapStatus,
} from '../types';

interface SyllabusHeatmapSectionProps {
  heatmap: SyllabusHeatmapResponse | null;
  loading: boolean;
  error: string;
  onRefresh: () => void;
  onPracticeModule?: (subject: string, subModule: string) => void;
}

const STATUS_META: Record<
  SyllabusHeatmapStatus,
  {
    label: string;
    cardClass: string;
    badgeClass: string;
    dotClass: string;
  }
> = {
  blind_spot: {
    label: '盲区未测',
    cardClass:
      'border-slate-300/80 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-900/40 hover:border-[var(--accent)]/60',
    badgeClass: 'bg-slate-500/15 text-slate-700 dark:text-slate-300',
    dotClass: 'bg-slate-400',
  },
  weak: {
    label: '薄弱待攻',
    cardClass:
      'border-rose-500/35 bg-rose-500/8 hover:border-rose-500/70',
    badgeClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-300',
    dotClass: 'bg-rose-500',
  },
  stale: {
    label: '久未复习',
    cardClass:
      'border-amber-500/35 bg-amber-500/8 hover:border-amber-500/70',
    badgeClass: 'bg-amber-500/15 text-amber-800 dark:text-amber-300',
    dotClass: 'bg-amber-500',
  },
  normal: {
    label: '稳步巩固',
    cardClass:
      'border-sky-500/30 bg-sky-500/6 hover:border-sky-500/60',
    badgeClass: 'bg-sky-500/15 text-sky-700 dark:text-sky-300',
    dotClass: 'bg-sky-500',
  },
  solid: {
    label: '掌握扎实',
    cardClass:
      'border-emerald-500/35 bg-emerald-500/8 hover:border-emerald-500/70',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    dotClass: 'bg-emerald-500',
  },
};

export const SyllabusHeatmapSection: React.FC<SyllabusHeatmapSectionProps> = ({
  heatmap,
  loading,
  error,
  onRefresh,
  onPracticeModule,
}) => {
  const [selectedSubject, setSelectedSubject] = useState<string>('all');

  const visibleSubjects = useMemo(() => {
    if (!heatmap) return [];
    if (selectedSubject === 'all') return heatmap.subjects;
    return heatmap.subjects.filter((s) => s.subject === selectedSubject);
  }, [heatmap, selectedSubject]);

  const handleTileClick = (item: SyllabusHeatmapModuleItem) => {
    onPracticeModule?.(item.subject, item.subModule);
  };

  return (
    <section className="academic-card rounded-2xl p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Grid2x2 className="w-4 h-4 text-[var(--accent-text)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              分科考纲模块热力矩阵（盲区诊断）
            </h3>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            聚合已测题量、错题与薄弱点掌握度及 SRS 记忆卡成熟度；点击任意模块直达出卷页预填该模块专项测验。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {heatmap && heatmap.subjects.length > 1 && (
            <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setSelectedSubject('all')}
                className={`min-h-[30px] px-2.5 py-1 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
                  selectedSubject === 'all'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                全部科目
              </button>
              {heatmap.subjects.map((g) => (
                <button
                  key={g.subject}
                  type="button"
                  onClick={() => setSelectedSubject(g.subject)}
                  className={`min-h-[30px] px-2.5 py-1 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
                    selectedSubject === g.subject
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {g.subject}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="min-h-[34px] px-2.5 py-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-secondary)] inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>
      </div>

      {/* 图例与汇总计数 */}
      {heatmap && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-[var(--text-secondary)] tabular-nums">
          {(
            [
              { key: 'blind_spot', count: heatmap.summary.blindSpotCount },
              { key: 'weak', count: heatmap.summary.weakCount },
              { key: 'stale', count: heatmap.summary.staleCount },
              { key: 'normal', count: heatmap.summary.normalCount },
              { key: 'solid', count: heatmap.summary.solidCount },
            ] as Array<{ key: SyllabusHeatmapStatus; count: number }>
          ).map(({ key, count }) => (
            <span key={key} className="inline-flex items-center gap-1.5">
              <span className={`w-2 h-2 rounded-full ${STATUS_META[key].dotClass}`} />
              <span>
                {STATUS_META[key].label} <strong className="text-[var(--text-primary)]">{count}</strong>
              </span>
            </span>
          ))}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-600 dark:text-rose-300 flex items-center justify-between gap-2">
          <span>{error}</span>
          <button
            type="button"
            onClick={onRefresh}
            className="px-2.5 py-1 rounded-lg border border-rose-500/30 hover:bg-rose-500/10 whitespace-nowrap"
          >
            重试
          </button>
        </div>
      )}

      {loading && !heatmap ? (
        <div className="py-8 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
          <span>正在聚合考纲模块热力矩阵...</span>
        </div>
      ) : !heatmap || visibleSubjects.length === 0 ? (
        <div className="py-6 text-center text-xs text-[var(--text-muted)]">
          暂无启用科目的考纲模块配置，可在「设置 → 科目管理」中配置子模块。
        </div>
      ) : (
        <div className="space-y-4">
          {visibleSubjects.map((group) => (
            <div key={group.subject} className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  {group.subject}
                </span>
                <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                  {group.modules.length} 个考纲模块
                </span>
              </div>

              {group.modules.length === 0 ? (
                <div className="p-3 rounded-xl academic-subtle text-xs text-[var(--text-muted)]">
                  该科目暂未配置细分考纲模块。
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                  {group.modules.map((mod) => {
                    const meta = STATUS_META[mod.status];
                    return (
                      <button
                        key={`${mod.subject}-${mod.subModule}`}
                        type="button"
                        onClick={() => handleTileClick(mod)}
                        className={`group text-left rounded-xl border p-3.5 space-y-2.5 transition-all cursor-pointer ${meta.cardClass}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-xs font-semibold text-[var(--text-primary)] leading-snug line-clamp-2">
                            {mod.subModule}
                          </div>
                          <span
                            className={`shrink-0 px-2 py-0.5 rounded-md text-[10px] font-semibold whitespace-nowrap ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                        </div>

                        <div className="grid grid-cols-2 gap-x-2 gap-y-1 text-[11px] text-[var(--text-secondary)] tabular-nums">
                          <span>
                            掌握度：
                            <strong className="text-[var(--text-primary)]">
                              {mod.avgMastery !== null ? `${mod.avgMastery}%` : '—'}
                            </strong>
                          </span>
                          <span>
                            已测题：
                            <strong className="text-[var(--text-primary)]">{mod.questionCount}</strong>
                          </span>
                          <span>
                            错题：
                            <strong
                              className={
                                mod.unmasteredWrongCount > 0
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-[var(--text-primary)]'
                              }
                            >
                              {mod.wrongCount}
                            </strong>
                            {mod.unmasteredWrongCount > 0 && (
                              <span className="text-[10px] text-rose-600/90 dark:text-rose-400/90">
                                ({mod.unmasteredWrongCount}待)
                              </span>
                            )}
                          </span>
                          <span>
                            记忆卡：
                            <strong className="text-[var(--text-primary)]">
                              {mod.matureCardCount}/{mod.cardCount}
                            </strong>
                          </span>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]/70 text-[11px]">
                          <span className="text-[var(--text-muted)] inline-flex items-center gap-1 tabular-nums truncate">
                            <Clock className="w-3 h-3 shrink-0" />
                            {mod.daysSinceLastPractice !== null
                              ? mod.daysSinceLastPractice === 0
                                ? '今天已练'
                                : `${mod.daysSinceLastPractice} 天前`
                              : '尚未练习'}
                          </span>
                          <span className="text-[var(--accent-text)] font-medium inline-flex items-center gap-0.5 opacity-80 group-hover:opacity-100 whitespace-nowrap">
                            专项练
                            <ArrowUpRight className="w-3 h-3" />
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
