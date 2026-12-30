import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Columns2,
  History,
  Loader2,
  Trash2,
  X,
} from 'lucide-react';
import { deleteStudyReport, fetchStudyReports } from '../lib/studyApi';
import type {
  GoalGapEvaluationReport,
  StudyQualityAiReport,
  StudyReportRecord,
  StudyReportType,
} from '../types';

interface StudyReportsHistoryDrawerProps {
  open: boolean;
  token: string;
  refreshSeq?: number;
  initialType?: StudyReportType;
  onClose: () => void;
  onNotify?: (type: 'success' | 'error', message: string) => void;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export const StudyReportsHistoryDrawer: React.FC<StudyReportsHistoryDrawerProps> = ({
  open,
  token,
  refreshSeq = 0,
  initialType = 'quality_weekly',
  onClose,
  onNotify,
}) => {
  const [reportType, setReportType] = useState<StudyReportType>(initialType);
  const [reports, setReports] = useState<StudyReportRecord[]>([]);
  const [tableMissing, setTableMissing] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [compareMode, setCompareMode] = useState(false);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadReports = useCallback(async () => {
    if (!token || !open) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetchStudyReports(token, { type: reportType, limit: 20 });
      setTableMissing(Boolean(res.tableMissing));
      const list = Array.isArray(res.reports) ? res.reports : [];
      setReports(list);
      setSelectedId((prev) =>
        prev && list.some((r) => r.id === prev) ? prev : list[0]?.id ?? null
      );
      setCompareIds((prev) => prev.filter((id) => list.some((r) => r.id === id)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '加载历史报告失败');
    } finally {
      setLoading(false);
    }
  }, [token, open, reportType]);

  useEffect(() => {
    if (open) {
      void loadReports();
    }
  }, [open, loadReports, refreshSeq]);

  const activeReport = useMemo(
    () => reports.find((r) => r.id === selectedId) || reports[0] || null,
    [reports, selectedId]
  );

  const comparedReports = useMemo(
    () =>
      compareIds
        .map((id) => reports.find((r) => r.id === id))
        .filter((r): r is StudyReportRecord => Boolean(r)),
    [compareIds, reports]
  );

  const toggleCompareId = (id: string) => {
    setCompareIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 2) return [prev[1], id];
      return [...prev, id];
    });
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await deleteStudyReport(token, id);
      setReports((prev) => {
        const next = prev.filter((r) => r.id !== id);
        if (selectedId === id) {
          setSelectedId(next[0]?.id ?? null);
        }
        return next;
      });
      setCompareIds((prev) => prev.filter((x) => x !== id));
      setConfirmDeleteId(null);
      onNotify?.('success', '已删除该条历史归档报告');
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '删除历史报告失败');
    } finally {
      setDeletingId(null);
    }
  };

  if (!open) return null;

  const renderReportDetail = (rec: StudyReportRecord) => {
    const snap = rec.snapshot_json || {};
    if (rec.report_type === 'quality_weekly') {
      const r = rec.report_json as unknown as StudyQualityAiReport;
      return (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="academic-subtle rounded-xl p-2.5">
              <div className="text-[10px] text-[var(--text-muted)]">周期有效时长</div>
              <div className="text-sm font-semibold text-[var(--text-primary)] tabular-nums">
                {Number(snap.totalMinutes ?? 0)} 分钟
              </div>
            </div>
            <div className="academic-subtle rounded-xl p-2.5">
              <div className="text-[10px] text-[var(--text-muted)]">输入 / 输出比</div>
              <div className="text-sm font-semibold text-[var(--text-primary)] tabular-nums">
                {Number(snap.inputRatioPct ?? 0)}% / {Number(snap.outputRatioPct ?? 0)}%
              </div>
            </div>
            <div className="academic-subtle rounded-xl p-2.5">
              <div className="text-[10px] text-[var(--text-muted)]">连续打卡</div>
              <div className="text-sm font-semibold text-[var(--text-primary)] tabular-nums">
                {Number(snap.streakDays ?? 0)} 天
              </div>
            </div>
            <div className="academic-subtle rounded-xl p-2.5">
              <div className="text-[10px] text-[var(--text-muted)]">三维综合分</div>
              <div className="text-sm font-semibold text-[var(--text-primary)] tabular-nums">
                {snap.overallCompositeScore !== null && snap.overallCompositeScore !== undefined
                  ? `${snap.overallCompositeScore} 分`
                  : '数据不足'}
              </div>
            </div>
          </div>

          {r?.learningAnalyst && (
            <div className="space-y-2">
              <div className="font-semibold text-[var(--text-primary)]">学习质量归因</div>
              <p className="text-[var(--text-primary)] leading-relaxed">{r.learningAnalyst.summary}</p>
              <p className="text-[var(--text-secondary)] leading-relaxed">
                时间诊断：{r.learningAnalyst.time_io_diagnosis}
              </p>
              <p className="text-[var(--text-secondary)] leading-relaxed">
                三维掌握度：{r.learningAnalyst.mastery_3d_diagnosis}
              </p>
            </div>
          )}

          {r?.reviewScheduler && (
            <div className="space-y-1.5 pt-2 border-t border-[var(--border-subtle)]">
              <div className="font-semibold text-[var(--text-primary)]">复习调度建议</div>
              <p className="text-[var(--text-secondary)]">{r.reviewScheduler.schedule_pressure_note}</p>
              {Array.isArray(r.reviewScheduler.priority_review_items) &&
                r.reviewScheduler.priority_review_items.length > 0 && (
                  <ul className="space-y-1 text-[var(--text-secondary)]">
                    {r.reviewScheduler.priority_review_items.slice(0, 5).map((item, idx) => (
                      <li key={idx}>
                        · <strong className="text-[var(--text-primary)]">{item.subject} · {item.knowledge_point}</strong>：{item.reason}
                      </li>
                    ))}
                  </ul>
                )}
            </div>
          )}

          {r?.studyPlanner && (
            <div className="space-y-1.5 pt-2 border-t border-[var(--border-subtle)]">
              <div className="font-semibold text-[var(--text-primary)]">目标对齐</div>
              <p className="text-[var(--text-secondary)]">{r.studyPlanner.alignment_with_goal}</p>
            </div>
          )}
        </div>
      );
    }

    const g = rec.report_json as unknown as GoalGapEvaluationReport;
    return (
      <div className="space-y-4 text-xs">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
          <div className="academic-subtle rounded-xl p-2.5">
            <div className="text-[10px] text-[var(--text-muted)]">目标院校/专业</div>
            <div className="text-xs font-semibold text-[var(--text-primary)] truncate">
              {String(snap.target_school || '未填')} {String(snap.target_major || '')}
            </div>
          </div>
          <div className="academic-subtle rounded-xl p-2.5">
            <div className="text-[10px] text-[var(--text-muted)]">目标总分</div>
            <div className="text-sm font-semibold text-[var(--text-primary)] tabular-nums">
              {snap.target_score ? `${snap.target_score} 分` : '未设'}
            </div>
          </div>
          <div className="academic-subtle rounded-xl p-2.5">
            <div className="text-[10px] text-[var(--text-muted)]">预估复试线</div>
            <div className="text-sm font-semibold text-[var(--text-primary)] tabular-nums">
              {snap.estimated_retest_line ? `${snap.estimated_retest_line} 分` : '未设'}
            </div>
          </div>
        </div>

        {g?.positive_feedback && (
          <div className="space-y-1">
            <div className="font-semibold text-emerald-700 dark:text-emerald-300">正向进展反馈</div>
            <p className="text-[var(--text-primary)] leading-relaxed">{g.positive_feedback}</p>
          </div>
        )}
        {g?.score_gap_summary && (
          <div className="space-y-1">
            <div className="font-semibold text-[var(--text-primary)]">目标差距判断</div>
            <p className="text-[var(--text-secondary)] leading-relaxed">{g.score_gap_summary}</p>
          </div>
        )}
        {Array.isArray(g?.subject_gaps) && g.subject_gaps.length > 0 && (
          <div className="space-y-1.5 pt-2 border-t border-[var(--border-subtle)]">
            <div className="font-semibold text-[var(--text-primary)]">分科差距明细</div>
            <div className="divide-y divide-[var(--border-subtle)]">
              {g.subject_gaps.map((s, idx) => (
                <div key={idx} className="py-1.5 flex items-start justify-between gap-2">
                  <div>
                    <span className="font-medium text-[var(--text-primary)]">{s.subject}</span>
                    <span className="ml-2 text-[var(--text-muted)]">{s.gap_status}</span>
                    <p className="text-[var(--text-secondary)] mt-0.5">{s.feedback}</p>
                  </div>
                  <span className="shrink-0 tabular-nums text-[var(--text-muted)]">
                    {s.study_minutes_30d}m
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 sm:p-5 border-b border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-[var(--accent-text)]" />
            <h3 className="text-sm sm:text-base font-semibold text-[var(--text-primary)]">
              历史 AI 报告归档（回看 / 对比 / 管理）
            </h3>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => {
                  setReportType('quality_weekly');
                  setCompareIds([]);
                }}
                className={`px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap ${
                  reportType === 'quality_weekly'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                学习质量周报
              </button>
              <button
                type="button"
                onClick={() => {
                  setReportType('goal_gap');
                  setCompareIds([]);
                }}
                className={`px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap ${
                  reportType === 'goal_gap'
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)]'
                }`}
              >
                目标差距评估
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                setCompareMode((v) => !v);
                setCompareIds([]);
              }}
              className={`min-h-[34px] px-3 py-1 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap ${
                compareMode
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                  : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              {compareMode ? '退出对比' : '双报告对比'}
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="关闭历史报告抽屉"
              className="p-2 rounded-xl border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-5">
          {tableMissing && (
            <div className="mb-4 p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                尚未检测到 <code className="font-mono">study_reports</code> 归档表。请先在 Supabase SQL Editor 执行 <code className="font-mono">20261230_batch5_past_exam_logs_and_reports.sql</code>，此后每次生成的报告将自动永久归档。
              </span>
            </div>
          )}

          {errorMsg && (
            <div className="mb-4 p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-600 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
              <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
              <span>正在加载历史归档报告...</span>
            </div>
          ) : reports.length === 0 ? (
            <div className="py-16 text-center space-y-2">
              <History className="w-8 h-8 text-[var(--text-muted)] mx-auto opacity-60" />
              <p className="text-xs text-[var(--text-secondary)]">
                暂无已归档的{reportType === 'quality_weekly' ? '学习质量报告' : '目标差距评估'}。
              </p>
              <p className="text-[11px] text-[var(--text-muted)]">
                生成一次报告后系统会自动持久化归档到这里，刷新页面不会丢失。
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Left list */}
              <div className="lg:col-span-4 space-y-2">
                {compareMode && (
                  <p className="text-[11px] text-[var(--accent-text)] font-medium">
                    请勾选 2 份报告进行并排对比（已选 {compareIds.length}/2）
                  </p>
                )}
                {reports.map((rec) => {
                  const isActive = !compareMode && activeReport?.id === rec.id;
                  const isCompared = compareMode && compareIds.includes(rec.id);
                  return (
                    <div
                      key={rec.id}
                      onClick={() => {
                        if (compareMode) {
                          toggleCompareId(rec.id);
                        } else {
                          setSelectedId(rec.id);
                          setConfirmDeleteId(null);
                        }
                      }}
                      className={`p-3 rounded-xl border cursor-pointer transition-all space-y-1.5 ${
                        isActive || isCompared
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2 min-w-0">
                          {compareMode && (
                            <input
                              type="checkbox"
                              checked={isCompared}
                              onChange={() => {}}
                              className="mt-0.5 rounded accent-[var(--accent)]"
                            />
                          )}
                          <div className="text-xs font-semibold text-[var(--text-primary)] line-clamp-2">
                            {rec.title || '学习分析报告'}
                          </div>
                        </div>

                        {confirmDeleteId === rec.id ? (
                          <div
                            className="inline-flex items-center gap-1 shrink-0"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              disabled={deletingId === rec.id}
                              onClick={() => void handleDelete(rec.id)}
                              className="px-2 py-0.5 rounded bg-rose-600 text-white text-[10px] font-semibold"
                            >
                              {deletingId === rec.id ? '...' : '确认'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] text-[10px] text-[var(--text-secondary)]"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setConfirmDeleteId(rec.id);
                            }}
                            aria-label="删除此历史报告"
                            className="p-1 text-[var(--text-muted)] hover:text-rose-500 shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="text-[10px] text-[var(--text-muted)] tabular-nums flex items-center justify-between gap-2">
                        <span>{formatDateTime(rec.created_at)}</span>
                        {rec.period_start && rec.period_end && (
                          <span>
                            {rec.period_start.slice(5)} ~ {rec.period_end.slice(5)}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Right detail or comparison */}
              <div className="lg:col-span-8">
                {compareMode ? (
                  comparedReports.length < 2 ? (
                    <div className="academic-subtle rounded-2xl p-8 text-center text-xs text-[var(--text-muted)]">
                      请在左侧选择 2 份历史报告，系统将并排展示周期指标与诊断结论变化。
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {comparedReports.map((rec) => (
                        <div
                          key={rec.id}
                          className="academic-card rounded-2xl p-4 space-y-3 border border-[var(--border-subtle)]"
                        >
                          <div className="pb-2 border-b border-[var(--border-subtle)]">
                            <div className="text-xs font-semibold text-[var(--text-primary)]">
                              {rec.title}
                            </div>
                            <div className="text-[10px] text-[var(--text-muted)] tabular-nums mt-0.5">
                              {formatDateTime(rec.created_at)}
                            </div>
                          </div>
                          {renderReportDetail(rec)}
                        </div>
                      ))}
                    </div>
                  )
                ) : activeReport ? (
                  <div className="academic-card rounded-2xl p-5 space-y-4">
                    <div className="pb-3 border-b border-[var(--border-subtle)] space-y-1">
                      <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                        {activeReport.title}
                      </h4>
                      <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                        生成于 {formatDateTime(activeReport.created_at)}
                        {activeReport.period_start && activeReport.period_end
                          ? ` · 统计周期 ${activeReport.period_start} 至 ${activeReport.period_end}`
                          : ''}
                      </div>
                    </div>
                    {renderReportDetail(activeReport)}
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
