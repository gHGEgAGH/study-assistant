import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  BookOpenCheck,
  CalendarPlus,
  CheckCircle2,
  Flame,
  History,
  Layers,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Target,
  TrendingUp,
} from 'lucide-react';
import {
  fetchExamSubmissions,
  fetchStudyAnalytics,
  fetchStudyGoalConfig,
  fetchSyllabusHeatmap,
  generateStudyQualityAiReport,
  saveStudyPlan,
} from '../lib/studyApi';
import {
  DailyTrendPoint,
  ExamGoalConfig,
  ExamSubmissionRecord,
  MasteryDimensionMetric,
  MasteryLabel,
  ProviderChoice,
  RepeatedErrorAlertItem,
  STUDY_UI_LABELS,
  StudyAnalyticsResponse,
  StudyQualityAiReportResponse,
  SubjectConfig,
  SyllabusHeatmapResponse,
} from '../types';
import { StudyStreakHeatmapCard } from './StudyStreakHeatmapCard';
import { SyllabusHeatmapSection } from './SyllabusHeatmapSection';
import { StudyReportsHistoryDrawer } from './StudyReportsHistoryDrawer';

interface StudyAnalyticsTabProps {
  token: string;
  subjects: SubjectConfig[];
  onOpenGoalConfig?: () => void;
  onGoToDashboard?: () => void;
  onGoToReviewQueue?: () => void;
  onGoToWrongBook?: () => void;
  onGoToAdvisor?: () => void;
  onGoToKnowledgeReview?: () => void;
  onGoToKnowledgeDeckLeech?: () => void;
  onPracticeSyllabusModule?: (subject: string, subModule: string) => void;
  onNotify?: (type: 'success' | 'error', message: string) => void;
  onSchemaMissing?: () => void;
  externalGoalVersion?: number;
}

const WINDOW_OPTIONS: Array<{ days: number; label: string }> = [
  { days: 7, label: '近 7 天' },
  { days: 14, label: '近 14 天' },
  { days: 30, label: '近 30 天' },
  { days: 90, label: '近 90 天' },
];

const MASTERY_ORDER: Array<{ key: MasteryLabel; barColor: string }> = [
  { key: 'mastered', barColor: 'bg-emerald-600 dark:bg-emerald-500' },
  { key: 'unstable', barColor: 'bg-amber-500 dark:bg-amber-400' },
  { key: 'fragile_application', barColor: 'bg-orange-500 dark:bg-orange-400' },
  { key: 'not_mastered', barColor: 'bg-rose-600 dark:bg-rose-500' },
  { key: 'insufficient_data', barColor: 'bg-slate-400 dark:bg-slate-600' },
];

function formatHoursMinutes(totalMin: number): string {
  const m = Math.max(0, Math.round(totalMin));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h === 0) return `${rem} 分钟`;
  return rem === 0 ? `${h} 小时` : `${h}h ${rem}m`;
}

// 格式化交卷时间为短日期 MM-DD
function formatSubmissionShortDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso.length >= 10 ? iso.slice(5, 10) : iso;
  }
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

// 计算单次交卷得分率（0~100，保留 1 位小数）
function calcSubmissionScoreRate(sub: ExamSubmissionRecord): number {
  if (sub.max_score > 0) {
    const pct = (sub.total_score / sub.max_score) * 100;
    return Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
  }
  if (typeof sub.accuracy_pct === 'number' && Number.isFinite(sub.accuracy_pct)) {
    return Math.max(0, Math.min(100, Math.round(sub.accuracy_pct * 10) / 10));
  }
  return 0;
}

// 计算单次交卷展示用正确率（0~100，保留 1 位小数）
function calcSubmissionAccuracyPct(sub: ExamSubmissionRecord): number {
  if (typeof sub.accuracy_pct === 'number' && Number.isFinite(sub.accuracy_pct)) {
    return Math.max(0, Math.min(100, Math.round(sub.accuracy_pct * 10) / 10));
  }
  if (sub.total_questions > 0) {
    const pct = (sub.correct_count / sub.total_questions) * 100;
    return Math.max(0, Math.min(100, Math.round(pct * 10) / 10));
  }
  return calcSubmissionScoreRate(sub);
}

// 规范化分数显示，避免浮点尾数
function formatSubmissionScore(val: number): string {
  return String(Math.round(val * 100) / 100);
}

export const StudyAnalyticsTab: React.FC<StudyAnalyticsTabProps> = ({
  token,
  subjects,
  onOpenGoalConfig,
  onGoToDashboard,
  onGoToReviewQueue,
  onGoToWrongBook,
  onGoToAdvisor,
  onGoToKnowledgeReview,
  onGoToKnowledgeDeckLeech,
  onPracticeSyllabusModule,
  onNotify,
  onSchemaMissing,
  externalGoalVersion = 0,
}) => {
  const [days, setDays] = useState<number>(30);
  const [trendSpan, setTrendSpan] = useState<'7d' | '30d'>('7d');
  const [alertFilter, setAlertFilter] = useState<
    'all' | RepeatedErrorAlertItem['alertType']
  >('all');
  const [analytics, setAnalytics] = useState<StudyAnalyticsResponse | null>(null);
  const [goalConfig, setGoalConfig] = useState<ExamGoalConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');

  const [aiReportRes, setAiReportRes] = useState<StudyQualityAiReportResponse | null>(null);
  const [generatingReport, setGeneratingReport] = useState(false);
  const [provider, setProvider] = useState<ProviderChoice>('auto');
  const [adoptingDraft, setAdoptingDraft] = useState(false);
  const [adoptedPlanDate, setAdoptedPlanDate] = useState<string | null>(null);
  const [hoveredDay, setHoveredDay] = useState<DailyTrendPoint | null>(null);

  // 模考交卷成绩单记录与分科曲线筛选状态
  const [submissions, setSubmissions] = useState<ExamSubmissionRecord[]>([]);
  const [submissionsLoading, setSubmissionsLoading] = useState(true);
  const [submissionsError, setSubmissionsError] = useState('');
  const [selectedSubmissionSubject, setSelectedSubmissionSubject] = useState<string>('all');
  const [activeSubmissionId, setActiveSubmissionId] = useState<string | null>(null);

  // GAP-08：考纲模块热力矩阵状态
  const [syllabusHeatmap, setSyllabusHeatmap] = useState<SyllabusHeatmapResponse | null>(null);
  const [syllabusLoading, setSyllabusLoading] = useState(true);
  const [syllabusError, setSyllabusError] = useState('');

  // GAP-10：历史报告抽屉状态
  const [reportsDrawerOpen, setReportsDrawerOpen] = useState(false);
  const [reportsRefreshSeq, setReportsRefreshSeq] = useState(0);

  const checkSchemaError = useCallback(
    (err: unknown): boolean => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Stepwise 2.0') || msg.includes('尚未初始化')) {
        onSchemaMissing?.();
        return true;
      }
      return false;
    },
    [onSchemaMissing]
  );

  const loadData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const [analyticsRes, goalRes] = await Promise.all([
        fetchStudyAnalytics(token, days),
        fetchStudyGoalConfig(token).catch(() => null),
      ]);
      setAnalytics(analyticsRes);
      setGoalConfig(goalRes?.goal || analyticsRes.goalConfig || null);
    } catch (err) {
      if (!checkSchemaError(err)) {
        setErrorMsg(err instanceof Error ? err.message : '加载学习分析失败');
      }
    } finally {
      setLoading(false);
    }
  }, [token, days, checkSchemaError]);

  useEffect(() => {
    void loadData();
  }, [loadData, externalGoalVersion]);

  // 拉取模考交卷成绩单列表（用于分科成绩曲线）
  const loadSubmissions = useCallback(async () => {
    if (!token) return;
    setSubmissionsLoading(true);
    setSubmissionsError('');
    try {
      const res = await fetchExamSubmissions(token, { limit: 50 });
      setSubmissions(Array.isArray(res?.submissions) ? res.submissions : []);
    } catch (err) {
      setSubmissionsError(err instanceof Error ? err.message : '加载模考成绩单失败');
    } finally {
      setSubmissionsLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadSubmissions();
  }, [loadSubmissions]);

  // 拉取 GAP-08 考纲模块热力矩阵
  const loadSyllabusHeatmap = useCallback(async () => {
    if (!token) return;
    setSyllabusLoading(true);
    setSyllabusError('');
    try {
      const res = await fetchSyllabusHeatmap(token);
      setSyllabusHeatmap(res);
    } catch (err) {
      setSyllabusError(err instanceof Error ? err.message : '加载考纲模块热力矩阵失败');
    } finally {
      setSyllabusLoading(false);
    }
  }, [token]);

  useEffect(() => {
    void loadSyllabusHeatmap();
  }, [loadSyllabusHeatmap, externalGoalVersion]);

  const handleGenerateAiReport = async () => {
    setGeneratingReport(true);
    setAdoptedPlanDate(null);
    try {
      const activeSubjectNames = subjects.filter((s) => s.enabled).map((s) => s.name);
      const res = await generateStudyQualityAiReport(token, {
        days,
        provider,
        active_subjects: activeSubjectNames,
      });
      setAiReportRes(res);
      setAnalytics(res.analytics);
      setReportsRefreshSeq((n) => n + 1);
      onNotify?.(
        'success',
        res.sufficient_data
          ? '已基于真实学习记录生成质量分析报告并自动归档'
          : '当前部分记录数据不足，已按实事求是原则返回诊断说明'
      );
    } catch (err) {
      if (!checkSchemaError(err)) {
        onNotify?.('error', err instanceof Error ? err.message : '生成 AI 学习质量报告失败');
      }
    } finally {
      setGeneratingReport(false);
    }
  };

  const handleAdoptDraftPlan = async () => {
    const draft = aiReportRes?.report?.studyPlanner?.unconfirmed_plan_draft;
    if (!draft || draft.tasks.length === 0) return;
    setAdoptingDraft(true);
    try {
      await saveStudyPlan(token, {
        plan_date: draft.plan_date,
        title: draft.title,
        goal_summary: draft.goal_summary,
        target_minutes: draft.target_minutes,
        source: 'ai_confirmed',
        tasks: draft.tasks.map((t, idx) => ({
          subject: t.subject,
          title: t.title,
          task_type: t.task_type,
          planned_minutes: t.planned_minutes,
          priority: t.priority,
          sort_order: idx,
          notes: t.notes,
        })),
      });
      setAdoptedPlanDate(draft.plan_date);
      onNotify?.('success', `已确认采纳并写入 ${draft.plan_date} 学习计划`);
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '采纳计划草稿失败');
    } finally {
      setAdoptingDraft(false);
    }
  };

  const activeTrendSeries = useMemo(() => {
    if (!analytics) return [];
    return trendSpan === '30d' ? analytics.trend30d || [] : analytics.trend7d || [];
  }, [analytics, trendSpan]);

  const maxTrendMinutes = useMemo(() => {
    let maxVal = 30;
    for (const row of activeTrendSeries) {
      if (row.minutes > maxVal) maxVal = row.minutes;
    }
    return maxVal;
  }, [activeTrendSeries]);

  const filteredAlerts = useMemo(() => {
    const all = analytics?.repeatedErrorAlerts || [];
    if (alertFilter === 'all') return all;
    return all.filter((a) => a.alertType === alertFilter);
  }, [analytics, alertFilter]);

  const io = analytics?.inputOutput;
  const dims = analytics?.dimensions;
  const hasAnyData = analytics?.dataSufficiency?.hasAnyData ?? (analytics ? analytics.totalMinutes > 0 || analytics.totalScheduleCount > 0 : false);

  const dimensionList: MasteryDimensionMetric[] = useMemo(() => {
    if (!dims) return [];
    return [dims.understanding, dims.application, dims.stability];
  }, [dims]);

  // 汇总模考成绩曲线的可选科目列表（合并启用的科目配置与历史成绩单中的科目）
  const submissionSubjectOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const s of subjects) {
      if (s.enabled && s.name && !seen.has(s.name)) {
        seen.add(s.name);
        list.push(s.name);
      }
    }
    for (const item of submissions) {
      if (item.subject && !seen.has(item.subject)) {
        seen.add(item.subject);
        list.push(item.subject);
      }
    }
    return list;
  }, [subjects, submissions]);

  // 按科目筛选并计算折线图数据点（时间升序）与最近交卷列表（时间降序）
  const { chartPoints, recentSubmissions } = useMemo(() => {
    const filtered =
      selectedSubmissionSubject === 'all'
        ? submissions
        : submissions.filter((item) => item.subject === selectedSubmissionSubject);

    const asc = [...filtered].sort(
      (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    );
    const desc = [...asc].reverse();

    const svgWidth = 640;
    const svgHeight = 220;
    const padLeft = 44;
    const padRight = 44;
    const padTop = 28;
    const padBottom = 34;
    const plotWidth = svgWidth - padLeft - padRight;
    const plotHeight = svgHeight - padTop - padBottom;

    const points = asc.map((sub, idx) => {
      const rate = calcSubmissionScoreRate(sub);
      const accuracy = calcSubmissionAccuracyPct(sub);
      const x =
        asc.length === 1
          ? padLeft + plotWidth / 2
          : padLeft + (idx / (asc.length - 1)) * plotWidth;
      const y = padTop + ((100 - rate) / 100) * plotHeight;
      return {
        sub,
        x,
        y,
        rate,
        accuracy,
        dateLabel: formatSubmissionShortDate(sub.created_at),
      };
    });

    return {
      chartPoints: points,
      recentSubmissions: desc.slice(0, 8),
    };
  }, [submissions, selectedSubmissionSubject]);

  const latestChartPoint =
    chartPoints.length > 0 ? chartPoints[chartPoints.length - 1] : null;
  const focusedChartPoint =
    chartPoints.find((p) => p.sub.id === activeSubmissionId) || latestChartPoint;

  const srsOverview = analytics?.srsOverview ?? null;

  const formatRetentionPct = (val: number | null): string => {
    if (val === null || !Number.isFinite(val)) return '暂无样本';
    return `${Math.round(val * 1000) / 10}%`;
  };

  const getRetentionBarClass = (val: number | null): string => {
    if (val === null) return 'bg-[var(--border-subtle)]';
    if (val >= 0.8) return 'bg-emerald-600 dark:bg-emerald-500';
    if (val >= 0.6) return 'bg-amber-500 dark:bg-amber-400';
    return 'bg-rose-600 dark:bg-rose-500';
  };

  // 知识点长期记忆（SRS）面板（srsOverview 为 null 时静默隐藏）
  const srsLongTermMemorySection = srsOverview ? (
    <section className="academic-card rounded-2xl p-5 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[var(--accent-text)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              知识点长期记忆（SRS）
            </h3>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            按近 7/30 天翻卡非遗忘占比（记得+模糊 / 总翻卡）统计记忆保持率；成熟卡指间隔 ≥ 21 天的活跃卡片。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {onGoToKnowledgeReview && (
            <button
              type="button"
              onClick={onGoToKnowledgeReview}
              className="min-h-[34px] px-3 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              开始翻卡
            </button>
          )}
          {onGoToKnowledgeDeckLeech && srsOverview.leechCount > 0 && (
            <button
              type="button"
              onClick={onGoToKnowledgeDeckLeech}
              className="min-h-[34px] px-3 py-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Flame className="w-3.5 h-3.5" />
              卡库筛选顽固卡（{srsOverview.leechCount}）
            </button>
          )}
        </div>
      </div>

      {/* 顶部 4 项紧凑 KPI */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="academic-subtle rounded-xl p-3 space-y-0.5">
          <div className="text-[11px] text-[var(--text-muted)]">活跃 / 成熟卡</div>
          <div className="text-base sm:text-lg font-bold text-[var(--text-primary)] tabular-nums">
            {srsOverview.totalActive}{' '}
            <span className="text-xs font-normal text-emerald-700 dark:text-emerald-300">
              / 成熟 {srsOverview.matureCount}
            </span>
          </div>
        </div>
        <div className="academic-subtle rounded-xl p-3 space-y-0.5">
          <div className="text-[11px] text-[var(--text-muted)]">今日到期复习</div>
          <div className="text-base sm:text-lg font-bold text-[var(--text-primary)] tabular-nums">
            {srsOverview.dueToday} 张
          </div>
        </div>
        <div className="academic-subtle rounded-xl p-3 space-y-0.5">
          <div className="text-[11px] text-[var(--text-muted)]">近 7 天翻卡量</div>
          <div className="text-base sm:text-lg font-bold text-[var(--text-primary)] tabular-nums">
            {srsOverview.reviews7d} 次
          </div>
        </div>
        <div className="academic-subtle rounded-xl p-3 space-y-0.5">
          <div className="text-[11px] text-[var(--text-muted)]">顽固卡（Leech）</div>
          <div
            className={`text-base sm:text-lg font-bold tabular-nums ${
              srsOverview.leechCount > 0
                ? 'text-rose-600 dark:text-rose-400'
                : 'text-[var(--text-primary)]'
            }`}
          >
            {srsOverview.leechCount} 张
          </div>
        </div>
      </div>

      {/* 7 天 / 30 天记忆保持率进度条 */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="academic-subtle rounded-xl p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-[var(--text-primary)]">近 7 天记忆保持率</span>
            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
              {formatRetentionPct(srsOverview.retention7d)}
              <span className="ml-1.5 font-normal text-[var(--text-muted)]">
                （{srsOverview.reviews7d} 次）
              </span>
            </span>
          </div>
          <div className="h-2.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${getRetentionBarClass(
                srsOverview.retention7d
              )}`}
              style={{
                width: `${
                  srsOverview.retention7d !== null
                    ? Math.max(3, Math.round(srsOverview.retention7d * 100))
                    : 0
                }%`,
              }}
            />
          </div>
        </div>

        <div className="academic-subtle rounded-xl p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-[var(--text-primary)]">近 30 天记忆保持率</span>
            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
              {formatRetentionPct(srsOverview.retention30d)}
              <span className="ml-1.5 font-normal text-[var(--text-muted)]">
                （{srsOverview.reviews30d} 次）
              </span>
            </span>
          </div>
          <div className="h-2.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-300 ${getRetentionBarClass(
                srsOverview.retention30d
              )}`}
              style={{
                width: `${
                  srsOverview.retention30d !== null
                    ? Math.max(3, Math.round(srsOverview.retention30d * 100))
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      </div>

      {/* 各科成熟卡占比 + 顽固卡 Top 5 */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-1">
        <div className="lg:col-span-6 space-y-2.5">
          <div className="text-xs font-semibold text-[var(--text-primary)]">各科成熟卡占比</div>
          {srsOverview.bySubject.length === 0 ? (
            <div className="py-5 text-center rounded-xl academic-subtle text-xs text-[var(--text-muted)]">
              尚未创建知识点记忆卡，可在「知识点记忆 → 卡库」添加或 AI 提炼。
            </div>
          ) : (
            <div className="space-y-2.5">
              {srsOverview.bySubject.map((item) => (
                <div key={item.subject} className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
                    <span className="font-medium text-[var(--text-primary)]">{item.subject}</span>
                    <span className="text-[var(--text-secondary)]">
                      成熟 <strong className="text-[var(--text-primary)]">{item.mature}</strong> /{' '}
                      {item.active} 张（{item.maturePct}%）
                      {item.due > 0 ? ` · 到期 ${item.due}` : ''}
                      {item.leech > 0 ? ` · 顽固 ${item.leech}` : ''}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                    <div
                      className="h-full rounded-full bg-emerald-600 dark:bg-emerald-500 transition-all"
                      style={{
                        width: `${item.mature > 0 ? Math.max(4, item.maturePct) : 0}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-6 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
              <Flame className="w-3.5 h-3.5 text-rose-600 dark:text-rose-400" />
              顽固卡 Top 5（点击跳卡库处理）
            </span>
            {onGoToKnowledgeDeckLeech && srsOverview.topLeeches.length > 0 && (
              <button
                type="button"
                onClick={onGoToKnowledgeDeckLeech}
                className="text-[11px] text-[var(--accent-text)] hover:underline inline-flex items-center gap-0.5"
              >
                全部顽固卡
                <ArrowRight className="w-3 h-3" />
              </button>
            )}
          </div>

          {srsOverview.topLeeches.length === 0 ? (
            <div className="py-5 text-center rounded-xl academic-subtle text-xs text-[var(--text-muted)]">
              当前暂无顽固卡，继续保持良好记忆曲线！
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] overflow-hidden">
              {srsOverview.topLeeches.map((card) => (
                <button
                  key={card.id}
                  type="button"
                  onClick={() => onGoToKnowledgeDeckLeech?.()}
                  className="w-full px-3 py-2.5 text-left hover:bg-[var(--bg-hover)]/70 transition-colors flex items-start justify-between gap-3"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                      <span className="font-medium text-[var(--text-primary)]">{card.subject}</span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">
                        {card.sub_module}
                        {card.chapter && card.chapter !== '未分章节' ? ` / ${card.chapter}` : ''}
                      </span>
                    </div>
                    <div className="text-xs text-[var(--text-primary)] line-clamp-2 break-words">
                      {card.front || '（无题干预览）'}
                    </div>
                  </div>
                  <div className="shrink-0 text-right space-y-0.5 tabular-nums">
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/10 text-rose-700 dark:text-rose-300 text-[11px] font-semibold">
                      遗忘 {card.lapses} 次
                    </span>
                    <div className="text-[10px] text-[var(--text-muted)]">去卡库 →</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  ) : null;

  // 模考成绩曲线卡片（独立于督学计时数据，避免无计时记录时无法查看成绩单曲线）
  const examScoreCurveSection = (
    <section className="academic-card rounded-2xl p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-[var(--accent-text)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              模考成绩曲线
            </h3>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            按交卷时间追踪各科得分率变化（0% ~ 100%），点击或悬停节点可查看当次明细。
          </p>
        </div>

        {/* 顶部科目筛选 */}
        <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={() => {
              setSelectedSubmissionSubject('all');
              setActiveSubmissionId(null);
            }}
            className={`min-h-[32px] px-2.5 py-1 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
              selectedSubmissionSubject === 'all'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            全部
          </button>
          {submissionSubjectOptions.map((subjectName) => (
            <button
              key={subjectName}
              type="button"
              onClick={() => {
                setSelectedSubmissionSubject(subjectName);
                setActiveSubmissionId(null);
              }}
              className={`min-h-[32px] px-2.5 py-1 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
                selectedSubmissionSubject === subjectName
                  ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {subjectName}
            </button>
          ))}
        </div>
      </div>

      {submissionsError && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 flex items-center justify-between gap-3 text-xs text-rose-600 dark:text-rose-300">
          <span>{submissionsError}</span>
          <button
            type="button"
            onClick={() => void loadSubmissions()}
            className="px-2.5 py-1 rounded-lg border border-rose-500/30 hover:bg-rose-500/10 whitespace-nowrap"
          >
            重试
          </button>
        </div>
      )}

      {submissionsLoading && submissions.length === 0 ? (
        <div className="h-44 rounded-xl bg-[var(--bg-subtle)] animate-pulse" />
      ) : submissions.length === 0 ? (
        <div className="py-8 px-4 text-center rounded-xl academic-subtle">
          <p className="text-xs text-[var(--text-secondary)]">
            还没有交卷成绩单，去批改页交卷归档后这里会出现成绩曲线
          </p>
        </div>
      ) : chartPoints.length === 0 ? (
        <div className="py-8 px-4 text-center rounded-xl academic-subtle">
          <p className="text-xs text-[var(--text-secondary)]">
            当前科目暂无交卷成绩单，可切换「全部」查看或在批改页归档该科成绩单。
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* 当前选中/最新一次交卷摘要栏 */}
          {focusedChartPoint && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-[var(--text-secondary)] tabular-nums">
                共 {chartPoints.length} 次归档成绩单
                {selectedSubmissionSubject !== 'all' ? `（${selectedSubmissionSubject}）` : ''}
              </span>
              <span className="text-[var(--text-primary)] font-medium tabular-nums">
                {focusedChartPoint.sub.id === latestChartPoint?.sub.id ? '最新一次：' : '选中记录：'}
                {focusedChartPoint.dateLabel} · {focusedChartPoint.sub.subject} ·{' '}
                {formatSubmissionScore(focusedChartPoint.sub.total_score)} /{' '}
                {formatSubmissionScore(focusedChartPoint.sub.max_score)} 分（得分率{' '}
                <span className="text-[var(--accent-text)] font-semibold">
                  {focusedChartPoint.rate}%
                </span>
                ）
              </span>
            </div>
          )}

          {/* 纯内联 SVG 得分率折线图 */}
          <div className="rounded-xl academic-subtle p-3 overflow-x-auto">
            <svg
              viewBox="0 0 640 220"
              role="img"
              aria-label="模考得分率折线图"
              className="w-full min-w-[360px] h-auto block select-none"
            >
              {/* Y 轴水平参考线与刻度（0 / 25 / 50 / 75 / 100） */}
              {[0, 25, 50, 75, 100].map((tick) => {
                const y = 28 + ((100 - tick) / 100) * 158;
                return (
                  <g key={tick}>
                    <line
                      x1={44}
                      y1={y}
                      x2={596}
                      y2={y}
                      stroke="var(--border-subtle)"
                      strokeWidth={1}
                      strokeDasharray={tick === 0 ? undefined : '3 4'}
                    />
                    <text
                      x={36}
                      y={y + 4}
                      textAnchor="end"
                      fontSize={10}
                      fill="var(--text-muted)"
                    >
                      {tick}%
                    </text>
                  </g>
                );
              })}

              {/* 折线下方柔和面积填充（多点时绘制） */}
              {chartPoints.length > 1 && (
                <path
                  d={`M ${chartPoints[0].x.toFixed(1)},186 ${chartPoints
                    .map((p) => `L ${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                    .join(' ')} L ${chartPoints[chartPoints.length - 1].x.toFixed(1)},186 Z`}
                  fill="var(--accent)"
                  fillOpacity={0.1}
                />
              )}

              {/* 得分率折线（多点时绘制） */}
              {chartPoints.length > 1 && (
                <polyline
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={chartPoints
                    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
                    .join(' ')}
                />
              )}

              {/* 数据节点与 X 轴日期刻度 */}
              {chartPoints.map((pt, idx) => {
                const isLatest = idx === chartPoints.length - 1;
                const isFocused = focusedChartPoint?.sub.id === pt.sub.id;
                const labelStep =
                  chartPoints.length <= 8 ? 1 : Math.ceil(chartPoints.length / 6);
                const showDateTick =
                  idx === 0 || isLatest || idx % labelStep === 0;
                const latestLabelY = pt.y < 52 ? pt.y + 18 : pt.y - 12;

                return (
                  <g
                    key={pt.sub.id}
                    className="cursor-pointer"
                    onMouseEnter={() => setActiveSubmissionId(pt.sub.id)}
                    onClick={() => setActiveSubmissionId(pt.sub.id)}
                  >
                    <title>
                      {`${pt.dateLabel} · ${pt.sub.subject} · ${formatSubmissionScore(
                        pt.sub.total_score
                      )}/${formatSubmissionScore(pt.sub.max_score)} 分 · 得分率 ${pt.rate}%`}
                    </title>
                    {/* 透明大热区便于点击与悬停 */}
                    <circle cx={pt.x} cy={pt.y} r={12} fill="transparent" />
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isLatest || isFocused ? 5.5 : 4}
                      fill={isLatest || isFocused ? 'var(--accent)' : 'var(--bg-surface)'}
                      stroke={isLatest || isFocused ? 'var(--bg-surface)' : 'var(--accent)'}
                      strokeWidth={2.2}
                    />
                    {/* 标注最新一次分数 */}
                    {isLatest && (
                      <text
                        x={pt.x}
                        y={latestLabelY}
                        textAnchor={
                          chartPoints.length > 1 ? 'end' : 'middle'
                        }
                        dx={chartPoints.length > 1 ? 4 : 0}
                        fontSize={11}
                        fontWeight={700}
                        fill="var(--accent-text)"
                      >
                        {pt.rate}%
                      </text>
                    )}
                    {showDateTick && (
                      <text
                        x={pt.x}
                        y={206}
                        textAnchor="middle"
                        fontSize={10}
                        fill="var(--text-muted)"
                      >
                        {pt.dateLabel}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          </div>

          {/* 最近交卷记录明细列表 */}
          <div className="space-y-1.5">
            <div className="text-xs font-medium text-[var(--text-secondary)]">
              最近交卷记录（共展示 {recentSubmissions.length} 条）
            </div>
            <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
              {recentSubmissions.map((sub) => {
                const accuracy = calcSubmissionAccuracyPct(sub);
                const isSelected = focusedChartPoint?.sub.id === sub.id;
                return (
                  <button
                    key={sub.id}
                    type="button"
                    onClick={() => setActiveSubmissionId(sub.id)}
                    className={`w-full py-2.5 px-2 text-left flex flex-wrap items-center justify-between gap-2 text-xs rounded-lg transition-colors ${
                      isSelected
                        ? 'bg-[var(--accent-soft)]/60'
                        : 'hover:bg-[var(--bg-hover)]/60'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="font-mono tabular-nums text-[var(--text-muted)]">
                        {formatSubmissionShortDate(sub.created_at)}
                      </span>
                      <span aria-hidden="true" className="text-[var(--text-muted)]">
                        ·
                      </span>
                      <span className="font-medium text-[var(--text-primary)] truncate">
                        {sub.subject}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 font-mono tabular-nums shrink-0">
                      <span className="text-[var(--text-primary)] font-semibold">
                        {formatSubmissionScore(sub.total_score)} /{' '}
                        {formatSubmissionScore(sub.max_score)} 分
                      </span>
                      <span aria-hidden="true" className="text-[var(--text-muted)]">
                        ·
                      </span>
                      <span className="text-[var(--accent-text)]">
                        正确率 {accuracy}%
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );

  return (
    <div className="space-y-6">
      {/* Top Control & Breadcrumb Bar */}
      <section className="academic-card rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
            <span>学习中心</span>
            <span aria-hidden="true">/</span>
            <span className="text-[var(--text-primary)] font-medium">学习质量分析</span>
            {goalConfig && (
              <>
                <span aria-hidden="true">·</span>
                <span className="tabular-nums">
                  {goalConfig.exam_year} 考研
                  {goalConfig.target_school ? ` · ${goalConfig.target_school}` : ''}
                  {goalConfig.target_major ? ` (${goalConfig.target_major})` : ''}
                  {goalConfig.target_score ? ` · 目标 ${goalConfig.target_score} 分` : ''}
                  {goalConfig.estimated_retest_line
                    ? ` · 预估线 ${goalConfig.estimated_retest_line} 分`
                    : ''}
                </span>
              </>
            )}
          </div>
          <h2 className="text-base sm:text-lg font-semibold text-[var(--text-primary)] tracking-tight">
            投入产出比、三维掌握度与重复错误预警
          </h2>
          <p className="text-xs text-[var(--text-secondary)]">
            所有数值均由后端确定性统计与延迟复习正确率计算得出；AI 仅负责在真实证据上生成归因与未确认建议。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
            {WINDOW_OPTIONS.map((opt) => (
              <button
                key={opt.days}
                type="button"
                onClick={() => setDays(opt.days)}
                className={`min-h-[34px] px-2.5 py-1 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
                  days === opt.days
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {onOpenGoalConfig && (
            <button
              type="button"
              onClick={onOpenGoalConfig}
              className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Target className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              目标分与差距评估
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              void loadData();
              void loadSubmissions();
              void loadSyllabusHeatmap();
            }}
            disabled={loading || submissionsLoading || syllabusLoading}
            className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading || submissionsLoading || syllabusLoading ? 'animate-spin' : ''}`}
            />
            刷新
          </button>

          <button
            type="button"
            onClick={() => setReportsDrawerOpen(true)}
            className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <History className="w-3.5 h-3.5 text-[var(--accent-text)]" />
            历史报告
          </button>

          <select
            aria-label="选择分析模型"
            value={provider}
            onChange={(e) => setProvider(e.target.value as ProviderChoice)}
            className="academic-input min-h-[38px] rounded-xl px-2.5 text-xs"
          >
            <option value="auto">自动模型</option>
            <option value="gemini">Gemini</option>
            <option value="openai_compatible">兼容模型</option>
          </select>

          <button
            type="button"
            onClick={() => void handleGenerateAiReport()}
            disabled={generatingReport || loading}
            className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-50"
          >
            {generatingReport ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            生成 AI 质量报告
          </button>
        </div>
      </section>

      {errorMsg && (
        <div className="academic-card rounded-2xl p-4 border-rose-500/35 flex items-center justify-between gap-3 text-xs text-rose-600 dark:text-rose-300">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => void loadData()}
            className="px-3 py-1.5 rounded-lg border border-rose-500/30 hover:bg-rose-500/10 whitespace-nowrap"
          >
            重试
          </button>
        </div>
      )}

      {loading && !analytics ? (
        <div className="academic-card rounded-2xl p-8 space-y-4">
          <div className="h-5 w-48 rounded bg-[var(--bg-subtle)] animate-pulse" />
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {[1, 2, 3, 4].map((idx) => (
              <div key={idx} className="h-24 rounded-xl bg-[var(--bg-subtle)] animate-pulse" />
            ))}
          </div>
          <div className="h-44 rounded-xl bg-[var(--bg-subtle)] animate-pulse" />
        </div>
      ) : !analytics || !hasAnyData ? (
        <>
          <section className="academic-card rounded-2xl p-8 sm:p-10 text-center space-y-4">
            <BarChart3 className="w-8 h-8 mx-auto text-[var(--accent-text)]" />
            <div className="space-y-1.5 max-w-lg mx-auto">
              <h3 className="text-base font-semibold text-[var(--text-primary)]">
                当前统计周期内暂无学习行为数据
              </h3>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                为保证诊断客观准确，系统不会在无数据情况下虚构学习时长、趋势或三维掌握度。请先在「督学站」记录或补录专注学习时长、在「今日复习」完成一道题的客观核验，或写下今日闭卷复盘。
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
              {onGoToDashboard && (
                <button
                  type="button"
                  onClick={onGoToDashboard}
                  className="min-h-[40px] px-4 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold whitespace-nowrap"
                >
                  前往督学站计时 / 补录
                </button>
              )}
              {onGoToReviewQueue && (
                <button
                  type="button"
                  onClick={onGoToReviewQueue}
                  className="min-h-[40px] px-4 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] whitespace-nowrap"
                >
                  前往今日复习队列
                </button>
              )}
            </div>
          </section>
          {analytics && (
            <StudyStreakHeatmapCard
              streakDays={analytics.streakDays ?? 0}
              longestStreakDays={analytics.longestStreakDays ?? 0}
              heatmap180d={analytics.heatmap180d || []}
            />
          )}
          <SyllabusHeatmapSection
            heatmap={syllabusHeatmap}
            loading={syllabusLoading}
            error={syllabusError}
            onRefresh={() => void loadSyllabusHeatmap()}
            onPracticeModule={onPracticeSyllabusModule}
          />
          {srsLongTermMemorySection}
          {examScoreCurveSection}
        </>
      ) : (
        <>
          {/* GAP-10: 顶部连续打卡徽章 + 纯 SVG 180 天热力图 */}
          <StudyStreakHeatmapCard
            streakDays={analytics.streakDays ?? 0}
            longestStreakDays={analytics.longestStreakDays ?? 0}
            heatmap180d={analytics.heatmap180d || []}
          />

          {/* 4-Column KPI Strip */}
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="academic-card rounded-2xl p-4 space-y-1.5">
              <div className="text-xs text-[var(--text-muted)]">
                近 {analytics.days} 天有效学习时长
              </div>
              <div className="text-xl font-bold text-[var(--text-primary)] tabular-nums">
                {formatHoursMinutes(analytics.totalMinutes)}
              </div>
              <div className="text-xs text-[var(--text-secondary)] tabular-nums">
                本周 7 天 {formatHoursMinutes(io?.weeklyMinutes7d || 0)}
                {io?.weeklyTargetMinutes
                  ? ` / 目标 ${Math.round(io.weeklyTargetMinutes / 60)}h（${io.weeklyCompletionPct}%）`
                  : ''}
              </div>
            </div>

            <div className="academic-card rounded-2xl p-4 space-y-1.5">
              <div className="text-xs text-[var(--text-muted)]">
                输入 vs 输出比例
              </div>
              <div className="text-xl font-bold text-[var(--text-primary)] tabular-nums">
                {io ? `${io.inputRatioPct}% : ${io.outputRatioPct}%` : '0% : 0%'}
              </div>
              <div className="text-xs text-[var(--text-secondary)] tabular-nums">
                听课阅读 {io?.inputMinutes || 0}m · 做题/复盘/模考 {io?.outputMinutes || 0}m
              </div>
            </div>

            <div className="academic-card rounded-2xl p-4 space-y-1.5">
              <div className="text-xs text-[var(--text-muted)]">
                学习任务完成率
              </div>
              <div className="text-xl font-bold text-[var(--text-primary)] tabular-nums">
                {analytics.taskStats.total > 0
                  ? `${analytics.taskStats.completionRatePct ?? Math.round((analytics.taskStats.completed / analytics.taskStats.total) * 100)}%`
                  : '暂无任务'}
              </div>
              <div className="text-xs text-[var(--text-secondary)] tabular-nums">
                已完成 {analytics.taskStats.completed} / 共 {analytics.taskStats.total} 项计划任务
              </div>
            </div>

            <div className="academic-card rounded-2xl p-4 space-y-1.5">
              <div className="text-xs text-[var(--text-muted)]">
                复习压力与重复错误预警
              </div>
              <div className="text-xl font-bold text-[var(--text-primary)] tabular-nums">
                到期 {analytics.dueTodayCount} 项
              </div>
              <div className="text-xs text-[var(--text-secondary)] tabular-nums">
                逾期 {analytics.overdueCount || 0} 项 · 重复错误预警{' '}
                {(analytics.repeatedErrorAlerts || []).length} 条
              </div>
            </div>
          </section>

          {/* Time Allocation + 7d / 30d Trends + Subject Distribution */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            {/* Left 7 cols: Input/Output bar + 7d/30d Stacked Trend */}
            <div className="lg:col-span-7 academic-card rounded-2xl p-5 flex flex-col justify-between space-y-5">
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                      学习时间结构与趋势（输入 vs 输出）
                    </h3>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                      区分「听课/阅读」与「做题/复盘/模考」，避免低效伪勤奋。
                    </p>
                  </div>

                  <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                    <button
                      type="button"
                      onClick={() => {
                        setTrendSpan('7d');
                        setHoveredDay(null);
                      }}
                      className={`min-h-[32px] px-2.5 py-1 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
                        trendSpan === '7d'
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      近 7 天趋势
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTrendSpan('30d');
                        setHoveredDay(null);
                      }}
                      className={`min-h-[32px] px-2.5 py-1 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
                        trendSpan === '30d'
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      近 30 天趋势
                    </button>
                  </div>
                </div>

                {/* Stacked Input vs Output Breakdown Bar */}
                {io && io.totalMinutes > 0 ? (
                  <div className="space-y-2 pt-1">
                    <div className="h-3 w-full rounded-full overflow-hidden bg-[var(--bg-subtle)] flex">
                      <div
                        className="h-full bg-blue-600 dark:bg-blue-500 transition-all"
                        style={{ width: `${io.inputRatioPct}%` }}
                        title={`听课/阅读（输入）：${io.deepStudyMinutes} 分钟`}
                      />
                      <div
                        className="h-full bg-emerald-600 dark:bg-emerald-500 transition-all"
                        style={{
                          width: `${(io.practiceMinutes / Math.max(1, io.totalMinutes)) * 100}%`,
                        }}
                        title={`做题练习：${io.practiceMinutes} 分钟`}
                      />
                      <div
                        className="h-full bg-amber-500 dark:bg-amber-400 transition-all"
                        style={{
                          width: `${(io.reviewMinutes / Math.max(1, io.totalMinutes)) * 100}%`,
                        }}
                        title={`复盘/回忆：${io.reviewMinutes} 分钟`}
                      />
                      <div
                        className="h-full bg-indigo-600 dark:bg-indigo-400 transition-all"
                        style={{
                          width: `${(io.mockExamMinutes / Math.max(1, io.totalMinutes)) * 100}%`,
                        }}
                        title={`全真模考：${io.mockExamMinutes} 分钟`}
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)] tabular-nums">
                      <span>输入 · 听课/阅读 {io.deepStudyMinutes}m</span>
                      <span aria-hidden="true">·</span>
                      <span>输出 · 做题 {io.practiceMinutes}m</span>
                      <span aria-hidden="true">·</span>
                      <span>复盘 {io.reviewMinutes}m</span>
                      <span aria-hidden="true">·</span>
                      <span>模考 {io.mockExamMinutes}m</span>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[var(--text-muted)] py-2">
                    当前窗口暂无计时会话数据，仅展示任务与错题统计。
                  </p>
                )}
              </div>

              {/* Daily Trend Bar Chart */}
              <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-[var(--text-primary)]">
                    {trendSpan === '7d' ? '近 7 天' : '近 30 天'}每日投入（输入 vs 输出）
                  </span>
                  <span className="text-[var(--text-muted)] tabular-nums">
                    {hoveredDay
                      ? `${hoveredDay.date}：共 ${hoveredDay.minutes}m（输入 ${hoveredDay.inputMinutes}m / 输出 ${hoveredDay.outputMinutes}m · 完成任务 ${hoveredDay.completedTasks} · 复习 ${hoveredDay.reviewAttempts} 次）`
                      : `峰值 ${maxTrendMinutes} 分钟/天（点击或悬停柱条查看明细）`}
                  </span>
                </div>

                <div className="overflow-x-auto pb-1">
                  <div
                    className={`grid items-end h-36 pt-3 ${
                      trendSpan === '7d'
                        ? 'grid-cols-7 gap-1.5'
                        : 'grid-cols-[repeat(30,minmax(0,1fr))] gap-1 min-w-[460px] sm:min-w-0'
                    }`}
                  >
                  {activeTrendSeries.map((day) => {
                    const totalPct = Math.round((day.minutes / maxTrendMinutes) * 100);
                    const inputPct =
                      day.minutes > 0 ? Math.round((day.inputMinutes / day.minutes) * 100) : 0;
                    const outputPct = Math.max(0, 100 - inputPct);
                    const isSelected = hoveredDay?.date === day.date;

                    return (
                      <button
                        key={day.date}
                        type="button"
                        onMouseEnter={() => setHoveredDay(day)}
                        onFocus={() => setHoveredDay(day)}
                        onClick={() => setHoveredDay(day)}
                        aria-label={`${day.date} 学习 ${day.minutes} 分钟`}
                        className="group h-full flex flex-col justify-end items-center gap-1 focus:outline-none"
                      >
                        <div className="w-full flex-1 flex items-end justify-center">
                          <div
                            className={`w-full max-w-[28px] rounded-t-md overflow-hidden flex flex-col justify-end transition-opacity ${
                              day.minutes === 0
                                ? 'bg-[var(--bg-subtle)] h-1'
                                : isSelected
                                ? 'ring-2 ring-[var(--accent)]'
                                : 'opacity-90 group-hover:opacity-100'
                            }`}
                            style={day.minutes > 0 ? { height: `${Math.max(8, totalPct)}%` } : undefined}
                          >
                            {day.minutes > 0 && (
                              <>
                                <div
                                  className="w-full bg-emerald-600 dark:bg-emerald-500"
                                  style={{ height: `${outputPct}%` }}
                                />
                                <div
                                  className="w-full bg-blue-600 dark:bg-blue-500"
                                  style={{ height: `${inputPct}%` }}
                                />
                              </>
                            )}
                          </div>
                        </div>
                        {(trendSpan === '7d' ||
                          day.date.endsWith('01') ||
                          day.date.endsWith('10') ||
                          day.date.endsWith('20') ||
                          day.date === activeTrendSeries[activeTrendSeries.length - 1]?.date) && (
                          <span className="text-[10px] text-[var(--text-muted)] tabular-nums truncate max-w-full">
                            {day.date.slice(5)}
                          </span>
                        )}
                      </button>
                    );
                  })}
                  </div>
                </div>
              </div>
            </div>

            {/* Right 5 cols: Subject Time Distribution Table */}
            <div className="lg:col-span-5 academic-card rounded-2xl p-5 flex flex-col justify-between space-y-4">
              <div className="space-y-1">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  各科时间分布与专注度
                </h3>
                <p className="text-xs text-[var(--text-secondary)]">
                  统计近 {analytics.days} 天各科有效学习投入与输入/输出对比。
                </p>
              </div>

              {(analytics.subjectBreakdown || []).length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--text-muted)]">
                  暂无分科目计时会话记录
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
                        <th className="py-2 text-left font-medium">科目</th>
                        <th className="py-2 text-right font-medium">总时长</th>
                        <th className="py-2 text-right font-medium">输入/输出</th>
                        <th className="py-2 text-right font-medium">占比</th>
                        <th className="py-2 text-right font-medium">专注</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {(analytics.subjectBreakdown || []).map((row) => (
                        <tr key={row.subject} className="hover:bg-[var(--bg-hover)]/50">
                          <td className="py-2.5 pr-2 font-medium text-[var(--text-primary)]">
                            {row.subject}
                          </td>
                          <td className="py-2.5 text-right tabular-nums text-[var(--text-primary)]">
                            {row.minutes}m
                          </td>
                          <td className="py-2.5 text-right tabular-nums text-[var(--text-secondary)]">
                            {row.inputMinutes} / {row.outputMinutes}
                          </td>
                          <td className="py-2.5 text-right tabular-nums text-[var(--text-secondary)]">
                            {row.sharePct}%
                          </td>
                          <td className="py-2.5 text-right tabular-nums text-[var(--text-muted)]">
                            {row.avgFocusScore !== null ? `${row.avgFocusScore}/5` : '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Weekly Goal Progress Footer */}
              {io?.weeklyTargetMinutes && (
                <div className="pt-3 border-t border-[var(--border-subtle)] space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[var(--text-secondary)]">本周周目标进度</span>
                    <span className="font-semibold text-[var(--text-primary)] tabular-nums">
                      {formatHoursMinutes(io.weeklyMinutes7d)} / {Math.round(io.weeklyTargetMinutes / 60)} 小时（
                      {io.weeklyCompletionPct}%）
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--accent)] transition-all"
                      style={{
                        width: `${Math.min(100, Math.max(0, io.weeklyCompletionPct || 0))}%`,
                      }}
                    />
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* GAP-08: 分科考纲模块热力矩阵 */}
          <SyllabusHeatmapSection
            heatmap={syllabusHeatmap}
            loading={syllabusLoading}
            error={syllabusError}
            onRefresh={() => void loadSyllabusHeatmap()}
            onPracticeModule={onPracticeSyllabusModule}
          />

          {/* 知识点长期记忆（SRS）面板 */}
          {srsLongTermMemorySection}

          {/* 模考分科成绩曲线 */}
          {examScoreCurveSection}

          {/* Three-Dimensional Mastery Breakdown */}
          <section className="academic-card rounded-2xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-[var(--border-subtle)]">
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  三维掌握度评估（替代单一分数）
                </h3>
                <p className="text-xs text-[var(--text-secondary)]">
                  每项均附透明计算公式、真实证据来源与缺失样本说明；未达最小观测样本时明确显示「数据不足」。
                </p>
              </div>
              <div className="text-xs text-[var(--text-secondary)] tabular-nums">
                调度总计 {analytics.totalScheduleCount} 项
                {dims?.overallCompositeScore !== null && dims?.overallCompositeScore !== undefined
                  ? ` · 综合参考 ${dims.overallCompositeScore} 分`
                  : ' · 综合参考：数据不足'}
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-subtle)]">
              {dimensionList.map((dim) => (
                <div key={dim.key} className="pt-4 lg:pt-0 lg:px-5 first:pt-0 first:lg:pl-0 last:lg:pr-0 space-y-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="text-sm font-semibold text-[var(--text-primary)]">
                        {dim.label}
                      </div>
                      <div className="text-xs text-[var(--text-muted)] tabular-nums">
                        样本量 {dim.sampleCount} ·{' '}
                        {dim.sufficientData ? '数据充足' : '数据不足（结果仅供参考）'}
                      </div>
                    </div>
                    <div className="text-right">
                      {dim.score !== null ? (
                        <span
                          className={`text-xl font-bold tabular-nums ${
                            dim.sufficientData
                              ? 'text-[var(--text-primary)]'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {dim.score} 分
                        </span>
                      ) : (
                        <span className="text-sm font-semibold text-[var(--text-muted)]">
                          数据不足
                        </span>
                      )}
                    </div>
                  </div>

                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    公式：{dim.formulaDescription}
                  </p>

                  {dim.evidenceSources.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-[var(--text-muted)]">
                        真实证据依据
                      </div>
                      <ul className="space-y-1 text-xs text-[var(--text-primary)]">
                        {dim.evidenceSources.map((ev, idx) => (
                          <li key={idx} className="tabular-nums">
                            · {ev}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {dim.missingDataNotes.length > 0 && (
                    <div className="text-xs text-amber-700 dark:text-amber-300 space-y-0.5">
                      {dim.missingDataNotes.map((note, idx) => (
                        <p key={idx}>缺失提示：{note}</p>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* Review Schedule Mastery Distribution */}
            {analytics.totalScheduleCount > 0 && (
              <div className="pt-4 border-t border-[var(--border-subtle)] space-y-2">
                <div className="text-xs font-medium text-[var(--text-secondary)]">
                  复习调度队列掌握度分布（共 {analytics.totalScheduleCount} 项）
                </div>
                <div className="h-2.5 w-full rounded-full overflow-hidden bg-[var(--bg-subtle)] flex">
                  {MASTERY_ORDER.map(({ key, barColor }) => {
                    const count = analytics.masteryDistribution[key] || 0;
                    const pct = (count / Math.max(1, analytics.totalScheduleCount)) * 100;
                    if (pct <= 0) return null;
                    return (
                      <div
                        key={key}
                        className={`h-full ${barColor}`}
                        style={{ width: `${pct}%` }}
                        title={`${STUDY_UI_LABELS.masteryLabel[key]}：${count} 项`}
                      />
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)] tabular-nums">
                  {MASTERY_ORDER.map(({ key }) => (
                    <span key={key}>
                      {STUDY_UI_LABELS.masteryLabel[key]}：{analytics.masteryDistribution[key] || 0} 项
                    </span>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Repeated Error Alerts */}
          <section className="academic-card rounded-2xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-rose-600 dark:text-rose-400" />
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    重复错误预警清单
                  </h3>
                </div>
                <p className="text-xs text-[var(--text-secondary)]">
                  自动识别同知识点多次出错、同错误原因重复出现、以及订正后短期内再次犯错的高风险项。
                </p>
              </div>

              <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                {(
                  [
                    { id: 'all', label: '全部预警' },
                    { id: 'relapse_after_correction', label: '订正后复发' },
                    { id: 'same_knowledge_point', label: '同知识点重复' },
                    { id: 'same_error_reason', label: '同错因重复' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setAlertFilter(tab.id)}
                    className={`min-h-[32px] px-2.5 py-1 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
                      alertFilter === tab.id
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredAlerts.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--text-secondary)]">
                当前筛选下暂未检测到重复出错或短期复发记录。
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)]">
                {filteredAlerts.map((alert) => (
                  <div
                    key={alert.id}
                    className="py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span
                          className={`font-semibold ${
                            alert.alertType === 'relapse_after_correction'
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {alert.alertLabel}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="text-[var(--text-secondary)]">{alert.subject}</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-[var(--text-muted)] tabular-nums">
                          最近记录 {alert.lastOccurredDate}
                        </span>
                      </div>
                      <div className="text-sm font-medium text-[var(--text-primary)] break-words">
                        {alert.title}
                      </div>
                      <p className="text-xs text-[var(--text-secondary)]">{alert.detail}</p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {onGoToReviewQueue && (
                        <button
                          type="button"
                          onClick={onGoToReviewQueue}
                          className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] whitespace-nowrap"
                        >
                          去今日复习
                        </button>
                      )}
                      {onGoToWrongBook && (
                        <button
                          type="button"
                          onClick={onGoToWrongBook}
                          className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-secondary)] whitespace-nowrap"
                        >
                          查看错题本
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Unified StudyAgent AI Quality Report */}
          <section className="academic-card rounded-2xl p-5 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <BookOpenCheck className="w-4 h-4 text-[var(--accent-text)]" />
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    AI 学习质量综合报告（Study Analyst / Review Scheduler / Study Planner）
                  </h3>
                </div>
                <p className="text-xs text-[var(--text-secondary)]">
                  严格依据上述统计结果生成归因与未确认建议，绝不擅自修改掌握度、复习日期或学习计划。
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setReportsDrawerOpen(true)}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <History className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                  历史报告
                </button>
                <button
                  type="button"
                  onClick={() => void handleGenerateAiReport()}
                  disabled={generatingReport}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-50"
                >
                  {generatingReport ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  {aiReportRes ? '重新生成报告' : '生成 AI 学习质量报告'}
                </button>
              </div>
            </div>

            {!aiReportRes ? (
              <div className="py-6 text-center space-y-2">
                <p className="text-xs text-[var(--text-secondary)]">
                  点击「生成 AI 质量报告」，将由后端先汇总真实统计快照，再输出三角色联合诊断与明日任务建议草稿。
                </p>
              </div>
            ) : (
              <div className="space-y-5 divide-y divide-[var(--border-subtle)]">
                {/* Role 1: Learning Analyst */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
                    <span className="font-semibold text-[var(--text-primary)]">
                      01. Learning Analyst · 学习质量归因
                    </span>
                    <span>
                      状态：{aiReportRes.report.data_status_label} · 来源：{aiReportRes.usedProvider}
                    </span>
                  </div>
                  <p className="text-sm text-[var(--text-primary)] leading-relaxed">
                    {aiReportRes.report.learningAnalyst.summary}
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-[var(--text-secondary)]">
                    <div className="space-y-1">
                      <div className="font-medium text-[var(--text-primary)]">时间与输入输出诊断</div>
                      <p className="leading-relaxed">
                        {aiReportRes.report.learningAnalyst.time_io_diagnosis}
                      </p>
                    </div>
                    <div className="space-y-1">
                      <div className="font-medium text-[var(--text-primary)]">三维掌握度诊断</div>
                      <p className="leading-relaxed">
                        {aiReportRes.report.learningAnalyst.mastery_3d_diagnosis}
                      </p>
                    </div>
                  </div>
                  {aiReportRes.report.learningAnalyst.evidence_citations.length > 0 && (
                    <div className="text-xs text-[var(--text-muted)] space-y-1 pt-1">
                      <div className="font-medium text-[var(--text-secondary)]">引用数据依据</div>
                      <ul className="space-y-0.5 tabular-nums">
                        {aiReportRes.report.learningAnalyst.evidence_citations.map((ev, idx) => (
                          <li key={idx}>· {ev}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                {/* Role 2: Review Scheduler */}
                <div className="pt-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      02. Review Scheduler · 复习优先级协同建议
                    </span>
                    {onGoToAdvisor && (
                      <button
                        type="button"
                        onClick={onGoToAdvisor}
                        className="text-xs text-[var(--accent-text)] hover:underline inline-flex items-center gap-1"
                      >
                        前往查漏补缺微测验
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    {aiReportRes.report.reviewScheduler.schedule_pressure_note}
                  </p>
                  {aiReportRes.report.reviewScheduler.priority_review_items.length > 0 && (
                    <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                      {aiReportRes.report.reviewScheduler.priority_review_items.map((item, idx) => (
                        <div
                          key={`${item.subject}-${item.knowledge_point}-${idx}`}
                          className="py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs"
                        >
                          <div className="space-y-0.5">
                            <div className="font-medium text-[var(--text-primary)]">
                              {item.subject} · {item.knowledge_point}
                            </div>
                            <div className="text-[var(--text-secondary)]">{item.reason}</div>
                          </div>
                          <span className="text-[var(--accent-text)] font-medium whitespace-nowrap">
                            建议模式：{STUDY_UI_LABELS.practiceMode[item.recommended_mode]}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Role 3: Study Planner (Unconfirmed Draft Only) */}
                <div className="pt-5 space-y-3">
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    03. Study Planner · 目标对齐与任务建议草稿
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    {aiReportRes.report.studyPlanner.alignment_with_goal}
                  </p>
                  <div className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span>{aiReportRes.report.studyPlanner.draft_disclaimer}</span>
                  </div>

                  {aiReportRes.report.studyPlanner.unconfirmed_plan_draft && (
                    <div className="academic-subtle rounded-xl p-4 space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-[var(--text-primary)]">
                            {aiReportRes.report.studyPlanner.unconfirmed_plan_draft.title}
                          </div>
                          <div className="text-xs text-[var(--text-secondary)] tabular-nums">
                            计划日期：{aiReportRes.report.studyPlanner.unconfirmed_plan_draft.plan_date} · 目标{' '}
                            {aiReportRes.report.studyPlanner.unconfirmed_plan_draft.target_minutes} 分钟
                          </div>
                        </div>

                        {adoptedPlanDate ===
                        aiReportRes.report.studyPlanner.unconfirmed_plan_draft.plan_date ? (
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 className="w-4 h-4" />
                            已确认写入 {adoptedPlanDate} 计划
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleAdoptDraftPlan()}
                            disabled={adoptingDraft}
                            className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                          >
                            {adoptingDraft ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <CalendarPlus className="w-3.5 h-3.5" />
                            )}
                            确认采纳草稿到学习计划
                          </button>
                        )}
                      </div>

                      <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                        {aiReportRes.report.studyPlanner.unconfirmed_plan_draft.tasks.map((t, idx) => (
                          <div key={idx} className="py-2 flex items-center justify-between gap-3 text-xs">
                            <div className="min-w-0">
                              <span className="font-medium text-[var(--text-primary)]">
                                {t.subject} · {t.title}
                              </span>
                              {t.notes && (
                                <p className="text-[var(--text-muted)] truncate">{t.notes}</p>
                              )}
                            </div>
                            <span className="text-[var(--text-secondary)] tabular-nums whitespace-nowrap">
                              {STUDY_UI_LABELS.taskType[t.task_type]} · {t.planned_minutes}m
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        </>
      )}

      <StudyReportsHistoryDrawer
        open={reportsDrawerOpen}
        token={token}
        refreshSeq={reportsRefreshSeq}
        onClose={() => setReportsDrawerOpen(false)}
        onNotify={onNotify}
      />
    </div>
  );
};
