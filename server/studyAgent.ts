/**
 * Stepwise 2.0 统一学习中心 Agent 工作流（单模型轻量编排 + 确定性指标底座）
 *
 * 三个逻辑角色：
 * 1. Learning Analyst（学习分析）：基于真实数据库记录执行确定性统计（时间分布、输入输出比、7/30天趋势、三维掌握度与重复错误预警），再由模型结合统计证据做归因；
 * 2. Review Scheduler（复习调度协同）：读取确定性间隔调度队列与重复出错/复发风险，给出优先级建议（严禁 AI 修改复习日期）；
 * 3. Study Planner（学习规划建议）：结合用户考研目标与科目配置，生成“未确认草稿建议”（严禁未经用户确认擅自写入 study_plans 或修改掌握度）。
 */

import { getAdminSupabase } from './supabase.ts';
import { generateJson, getLlmCapabilities, ProviderChoice } from './llm.ts';
import { searchAdmissionReference, type WebReferenceItem } from './webSearch.ts';
import {
  getDefaultSubjectConfigs,
  normalizeSubjectName,
  sanitizeSubjectConfigs,
} from '../src/lib/subjects.ts';
import {
  addDaysIsoDate,
  getChinaTodayDate,
  normalizeObjectiveResult,
  resolveEffectiveAttempts,
  toChinaIsoDate,
  type SchedulerAttemptInput,
} from './reviewScheduler.ts';
import {
  buildAnalyticsAiReportSrsSection,
  computeSrsAnalyticsOverview,
  type SrsOverviewCardRowInput,
  type SrsOverviewReviewRowInput,
} from '../src/lib/srsPhase3.ts';
import {
  computeStreakAndHeatmap180d,
  computeSyllabusHeatmap,
  type StudyReportInsertInput,
  type SyllabusCardRowInput,
  type SyllabusQuestionRowInput,
  type SyllabusWeakPointRowInput,
  type SyllabusWrongQuestionRowInput,
} from './batch5Helpers.ts';
import type {
  Heatmap180dCell,
  SrsAnalyticsOverview,
  SyllabusHeatmapResponse,
} from '../src/types.ts';

export interface ExamGoalConfig {
  exam_year: number;
  target_school: string;
  target_major: string;
  target_score: number | null;
  estimated_retest_line: number | null;
  subject_target_scores: Record<string, number>;
  weekly_target_minutes: number;
  daily_target_minutes: number;
  subject_notes: string;
  updated_at: string;
}

export interface AnalyticsSessionInput {
  study_date: string;
  subject: string;
  activity_type?: string | null;
  accumulated_seconds: number;
  status?: string | null;
  focus_score?: number | null;
}

export interface AnalyticsScheduleInput {
  id: string;
  subject: string;
  knowledge_point: string;
  source_title: string;
  source_type: string;
  status: string;
  due_date: string;
  step_index: number;
  repeat_error_count: number;
  understanding_score: number;
  application_score: number;
  stability_score: number;
  overall_mastery: number;
  mastery_label: string;
  schedule_epoch_at: string;
  created_at: string;
}

export interface AnalyticsTaskInput {
  id?: string;
  subject: string;
  status: string;
  planned_minutes: number;
  completed_minutes: number;
  created_at: string;
  plan_date?: string;
}

export interface AnalyticsDailyReviewInput {
  review_date: string;
  summary_text?: string | null;
  blockers_text?: string | null;
  ai_draft_json?: Record<string, unknown> | null;
}

export interface AnalyticsWrongQuestionInput {
  id: string;
  subject: string;
  error_reason?: string | null;
  thought_process?: string | null;
  mastery_status?: string | null;
  created_at: string;
  knowledge_point?: string | null;
}

export interface AnalyticsWeakPointInput {
  id: string;
  subject: string;
  sub_module?: string | null;
  knowledge_point: string;
  hit_count: number;
  mastery_score: number;
  last_reviewed_at?: string | null;
}

export interface MasteryDimensionMetric {
  key: 'understanding' | 'application' | 'stability';
  label: string;
  score: number | null;
  sufficientData: boolean;
  sampleCount: number;
  formulaDescription: string;
  evidenceSources: string[];
  missingDataNotes: string[];
}

export interface RepeatedErrorAlertItem {
  id: string;
  alertType: 'same_knowledge_point' | 'same_error_reason' | 'relapse_after_correction';
  alertLabel: string;
  subject: string;
  title: string;
  count: number;
  detail: string;
  lastOccurredDate: string;
}

export interface DailyTrendPoint {
  date: string;
  minutes: number;
  inputMinutes: number;
  outputMinutes: number;
  deepStudyMinutes: number;
  practiceMinutes: number;
  reviewMinutes: number;
  mockExamMinutes: number;
  completedTasks: number;
  reviewAttempts: number;
}

export interface SubjectTimeDistribution {
  subject: string;
  minutes: number;
  inputMinutes: number;
  outputMinutes: number;
  sharePct: number;
  avgFocusScore: number | null;
}

export interface DeterministicStudyAnalytics {
  days: number;
  sinceDate: string;
  today: string;
  totalMinutes: number;
  dueTodayCount: number;
  overdueCount: number;
  totalScheduleCount: number;
  taskStats: {
    total: number;
    completed: number;
    completionRatePct: number;
  };
  dailyMinutes: Array<{ date: string; minutes: number }>;
  subjectMinutes: Array<{ subject: string; minutes: number }>;
  masteryDistribution: Record<
    'insufficient_data' | 'not_mastered' | 'unstable' | 'fragile_application' | 'mastered',
    number
  >;
  inputOutput: {
    totalMinutes: number;
    inputMinutes: number;
    outputMinutes: number;
    deepStudyMinutes: number;
    practiceMinutes: number;
    reviewMinutes: number;
    mockExamMinutes: number;
    inputRatioPct: number;
    outputRatioPct: number;
    weeklyMinutes7d: number;
    weeklyTargetMinutes: number | null;
    weeklyCompletionPct: number | null;
  };
  trend7d: DailyTrendPoint[];
  trend30d: DailyTrendPoint[];
  subjectBreakdown: SubjectTimeDistribution[];
  dimensions: {
    understanding: MasteryDimensionMetric;
    application: MasteryDimensionMetric;
    stability: MasteryDimensionMetric;
    overallCompositeScore: number | null;
    overallSufficientData: boolean;
  };
  repeatedErrorAlerts: RepeatedErrorAlertItem[];
  dataSufficiency: {
    hasAnyData: boolean;
    hasSessions: boolean;
    hasReviewAttempts: boolean;
    hasDailyReviews: boolean;
    hasWrongOrWeakPoints: boolean;
    summaryNote: string;
  };
  goalConfig: ExamGoalConfig | null;
  srsOverview: SrsAnalyticsOverview | null;
  streakDays: number;
  longestStreakDays: number;
  heatmap180d: Heatmap180dCell[];
}

export interface StudyQualityAiReport {
  sufficient_data: boolean;
  data_status_label: string;
  learningAnalyst: {
    summary: string;
    time_io_diagnosis: string;
    mastery_3d_diagnosis: string;
    evidence_citations: string[];
  };
  reviewScheduler: {
    schedule_pressure_note: string;
    priority_review_items: Array<{
      subject: string;
      knowledge_point: string;
      reason: string;
      recommended_mode: 'original' | 'variant' | 'recall';
    }>;
  };
  studyPlanner: {
    alignment_with_goal: string;
    draft_disclaimer: string;
    unconfirmed_plan_draft: {
      plan_date: string;
      title: string;
      goal_summary: string;
      target_minutes: number;
      tasks: Array<{
        subject: string;
        title: string;
        task_type: 'study' | 'review' | 'practice' | 'mock_exam' | 'summary';
        planned_minutes: number;
        priority: number;
        notes: string;
      }>;
    } | null;
  };
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round2(val: number): number {
  return Math.round(val * 100) / 100;
}

function diffDaysIso(fromDate: string, toDate: string): number {
  const t1 = new Date(`${fromDate.slice(0, 10)}T00:00:00Z`).getTime();
  const t2 = new Date(`${toDate.slice(0, 10)}T00:00:00Z`).getTime();
  if (Number.isNaN(t1) || Number.isNaN(t2)) return 0;
  return Math.round((t2 - t1) / 86_400_000);
}

export function getDefaultExamGoalConfig(): ExamGoalConfig {
  const today = getChinaTodayDate();
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  // 考研初试一般在每年 12 月下旬，若当前为 12 月下旬之后则默认指向下一年考季
  const defaultExamYear = month === 12 && Number(today.slice(8, 10)) >= 25 ? year + 1 : year;
  return {
    exam_year: defaultExamYear,
    target_school: '',
    target_major: '',
    target_score: null,
    estimated_retest_line: null,
    subject_target_scores: {},
    weekly_target_minutes: 1800,
    daily_target_minutes: 240,
    subject_notes: '',
    updated_at: '',
  };
}

function sanitizeOptionalScore(raw: unknown, maxScore: number): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > maxScore) return null;
  return Math.round(n);
}

export function sanitizeExamGoalConfig(raw: unknown): ExamGoalConfig {
  const defaults = getDefaultExamGoalConfig();
  if (!raw || typeof raw !== 'object') return defaults;
  const obj = raw as Record<string, unknown>;
  const rawYear = Math.round(Number(obj.exam_year));
  const exam_year =
    Number.isInteger(rawYear) && rawYear >= 2024 && rawYear <= 2035
      ? rawYear
      : defaults.exam_year;

  const rawWeekly = Math.round(Number(obj.weekly_target_minutes));
  const weekly_target_minutes =
    Number.isFinite(rawWeekly) && rawWeekly >= 60 && rawWeekly <= 6000
      ? rawWeekly
      : defaults.weekly_target_minutes;

  const rawDaily = Math.round(Number(obj.daily_target_minutes));
  const daily_target_minutes =
    Number.isFinite(rawDaily) && rawDaily >= 30 && rawDaily <= 960
      ? rawDaily
      : defaults.daily_target_minutes;

  const target_score = sanitizeOptionalScore(obj.target_score, 500);
  const estimated_retest_line = sanitizeOptionalScore(obj.estimated_retest_line, 500);

  const subject_target_scores: Record<string, number> = {};
  if (obj.subject_target_scores && typeof obj.subject_target_scores === 'object') {
    for (const [k, v] of Object.entries(obj.subject_target_scores as Record<string, unknown>).slice(0, 12)) {
      const cleanKey = normalizeSubjectName(k) || String(k || '').trim().slice(0, 40);
      if (!cleanKey) continue;
      const cleanScore = sanitizeOptionalScore(v, 300);
      if (cleanScore !== null) {
        subject_target_scores[cleanKey] = cleanScore;
      }
    }
  }

  return {
    exam_year,
    target_school: String(obj.target_school || '').trim().slice(0, 80),
    target_major: String(obj.target_major || '').trim().slice(0, 80),
    target_score,
    estimated_retest_line,
    subject_target_scores,
    weekly_target_minutes,
    daily_target_minutes,
    subject_notes: String(obj.subject_notes || '').trim().slice(0, 500),
    updated_at: typeof obj.updated_at === 'string' ? obj.updated_at : new Date().toISOString(),
  };
}

function buildDateWindowSeries(
  endDate: string,
  spanDays: number,
  sessions: AnalyticsSessionInput[],
  tasks: AnalyticsTaskInput[],
  effectiveAttempts: ReturnType<typeof resolveEffectiveAttempts>
): DailyTrendPoint[] {
  const startDate = addDaysIsoDate(endDate, -(spanDays - 1));
  const bucketMap = new Map<string, DailyTrendPoint>();

  for (let i = 0; i < spanDays; i += 1) {
    const d = addDaysIsoDate(startDate, i);
    bucketMap.set(d, {
      date: d,
      minutes: 0,
      inputMinutes: 0,
      outputMinutes: 0,
      deepStudyMinutes: 0,
      practiceMinutes: 0,
      reviewMinutes: 0,
      mockExamMinutes: 0,
      completedTasks: 0,
      reviewAttempts: 0,
    });
  }

  const secAccumulator = new Map<
    string,
    { deep: number; practice: number; review: number; mock: number }
  >();

  for (const s of sessions) {
    const d = String(s.study_date || '').slice(0, 10);
    if (!bucketMap.has(d)) continue;
    const sec = Math.max(0, Number(s.accumulated_seconds) || 0);
    const cur = secAccumulator.get(d) || { deep: 0, practice: 0, review: 0, mock: 0 };
    const act = String(s.activity_type || 'deep_study');
    if (act === 'practice') cur.practice += sec;
    else if (act === 'review') cur.review += sec;
    else if (act === 'mock_exam') cur.mock += sec;
    else cur.deep += sec;
    secAccumulator.set(d, cur);
  }

  for (const [d, cur] of secAccumulator.entries()) {
    const bucket = bucketMap.get(d);
    if (!bucket) continue;
    const deepMin = Math.round(cur.deep / 60);
    const pracMin = Math.round(cur.practice / 60);
    const revMin = Math.round(cur.review / 60);
    const mockMin = Math.round(cur.mock / 60);
    const totalMin = Math.round((cur.deep + cur.practice + cur.review + cur.mock) / 60);
    bucket.deepStudyMinutes = deepMin;
    bucket.practiceMinutes = pracMin;
    bucket.reviewMinutes = revMin;
    bucket.mockExamMinutes = mockMin;
    bucket.inputMinutes = deepMin;
    bucket.outputMinutes = pracMin + revMin + mockMin;
    bucket.minutes = totalMin;
  }

  for (const t of tasks) {
    if (t.status !== 'completed') continue;
    const d = (t.plan_date || t.created_at || '').slice(0, 10);
    const bucket = bucketMap.get(d);
    if (bucket) bucket.completedTasks += 1;
  }

  for (const item of effectiveAttempts) {
    if (item.attempt.outcome !== 'completed') continue;
    const d = item.effStudyDate;
    const bucket = bucketMap.get(d);
    if (bucket) bucket.reviewAttempts += 1;
  }

  return Array.from(bucketMap.values());
}

/**
 * 纯函数确定性指标计算核心：
 * - 时间分布与输入/输出比（听课阅读 vs 做题复盘模考）
 * - 7 天与 30 天日趋势
 * - 理解度 / 应用度 / 稳定度三维掌握度（含透明公式、真实证据与缺失数据提示）
 * - 重复错误预警（同知识点多次出错 / 同错误原因重复出现 / 订正后短期再次犯错）
 */
export function computeDeterministicStudyAnalytics(params: {
  today?: string;
  days?: number;
  sessions: AnalyticsSessionInput[];
  schedules: AnalyticsScheduleInput[];
  attempts: SchedulerAttemptInput[];
  attemptMetaById?: Record<string, { subject: string; knowledge_point: string; schedule_id: string | null }>;
  tasks: AnalyticsTaskInput[];
  dailyReviews: AnalyticsDailyReviewInput[];
  wrongQuestions: AnalyticsWrongQuestionInput[];
  weakPoints: AnalyticsWeakPointInput[];
  repracticeExamsCount?: number;
  goalConfig?: ExamGoalConfig | null;
  srsOverview?: SrsAnalyticsOverview | null;
}): DeterministicStudyAnalytics {
  const today = params.today || getChinaTodayDate();
  const days = Math.min(90, Math.max(7, Math.round(Number(params.days) || 14)));
  const sinceDate = addDaysIsoDate(today, -(days - 1));

  // 1. Sessions within requested window + 7d/30d series
  let deepSec = 0;
  let practiceSec = 0;
  let reviewSec = 0;
  let mockExamSec = 0;
  const byDateSecMap = new Map<string, number>();
  const bySubjectMap = new Map<
    string,
    { inputSec: number; outputSec: number; focusSum: number; focusCount: number }
  >();

  for (const s of params.sessions) {
    const d = String(s.study_date || '').slice(0, 10);
    if (!d || d < sinceDate || d > today) continue;
    const sec = Math.max(0, Number(s.accumulated_seconds) || 0);
    const act = String(s.activity_type || 'deep_study');
    const isOutput = act === 'practice' || act === 'review' || act === 'mock_exam';

    if (act === 'practice') practiceSec += sec;
    else if (act === 'review') reviewSec += sec;
    else if (act === 'mock_exam') mockExamSec += sec;
    else deepSec += sec;

    byDateSecMap.set(d, (byDateSecMap.get(d) || 0) + sec);

    const subj = normalizeSubjectName(s.subject) || '未分类';
    const subEntry = bySubjectMap.get(subj) || {
      inputSec: 0,
      outputSec: 0,
      focusSum: 0,
      focusCount: 0,
    };
    if (isOutput) subEntry.outputSec += sec;
    else subEntry.inputSec += sec;
    if (typeof s.focus_score === 'number' && Number.isFinite(s.focus_score) && s.focus_score >= 1) {
      subEntry.focusSum += s.focus_score;
      subEntry.focusCount += 1;
    }
    bySubjectMap.set(subj, subEntry);
  }

  const totalSec = deepSec + practiceSec + reviewSec + mockExamSec;
  const totalMinutes = Math.round(totalSec / 60);
  const deepStudyMinutes = Math.round(deepSec / 60);
  const practiceMinutes = Math.round(practiceSec / 60);
  const reviewMinutes = Math.round(reviewSec / 60);
  const mockExamMinutes = Math.round(mockExamSec / 60);
  const inputMinutes = deepStudyMinutes;
  const outputMinutes = practiceMinutes + reviewMinutes + mockExamMinutes;
  const inputRatioPct = totalSec > 0 ? round1((deepSec / totalSec) * 100) : 0;
  const outputRatioPct = totalSec > 0 ? round1(100 - inputRatioPct) : 0;

  const effectiveAttempts = resolveEffectiveAttempts(params.attempts);
  const trend7d = buildDateWindowSeries(today, 7, params.sessions, params.tasks, effectiveAttempts);
  const trend30d = buildDateWindowSeries(today, 30, params.sessions, params.tasks, effectiveAttempts);

  const weeklyMinutes7d = trend7d.reduce((acc, row) => acc + row.minutes, 0);
  const weeklyTargetMinutes = params.goalConfig?.weekly_target_minutes ?? null;
  const weeklyCompletionPct =
    weeklyTargetMinutes && weeklyTargetMinutes > 0
      ? round1((weeklyMinutes7d / weeklyTargetMinutes) * 100)
      : null;

  const subjectBreakdown: SubjectTimeDistribution[] = Array.from(bySubjectMap.entries())
    .map(([subject, stat]) => {
      const subTotalSec = stat.inputSec + stat.outputSec;
      return {
        subject,
        minutes: Math.round(subTotalSec / 60),
        inputMinutes: Math.round(stat.inputSec / 60),
        outputMinutes: Math.round(stat.outputSec / 60),
        sharePct: totalSec > 0 ? round1((subTotalSec / totalSec) * 100) : 0,
        avgFocusScore: stat.focusCount > 0 ? round1(stat.focusSum / stat.focusCount) : null,
      };
    })
    .sort((a, b) => b.minutes - a.minutes);

  // 2. Tasks & Schedule Distribution
  const windowTasks = params.tasks.filter((t) => {
    const d = (t.plan_date || t.created_at || '').slice(0, 10);
    return !d || (d >= sinceDate && d <= today);
  });
  const completedTasks = windowTasks.filter((t) => t.status === 'completed').length;
  const taskCompletionRatePct =
    windowTasks.length > 0 ? round1((completedTasks / windowTasks.length) * 100) : 0;

  const masteryDistribution = {
    insufficient_data: 0,
    not_mastered: 0,
    unstable: 0,
    fragile_application: 0,
    mastered: 0,
  };
  let dueTodayCount = 0;
  let overdueCount = 0;

  for (const item of params.schedules) {
    const lbl = item.mastery_label as keyof typeof masteryDistribution;
    if (lbl in masteryDistribution) {
      masteryDistribution[lbl] += 1;
    }
    if (item.status === 'active') {
      if (item.due_date <= today) dueTodayCount += 1;
      if (item.due_date < today) overdueCount += 1;
    }
  }

  // 3. Three-Dimensional Mastery (Transparent Formulas + Evidence + Missing Data)
  const completedEffective = effectiveAttempts.filter((e) => e.attempt.outcome === 'completed');

  // --- 3.1 Understanding (理解度) ---
  const conceptAttempts = completedEffective.filter(
    (e) => e.attempt.practice_mode === 'original' || e.attempt.practice_mode === 'recall'
  );
  const conceptScores = conceptAttempts.map((e) => {
    const norm = normalizeObjectiveResult(e.attempt);
    return e.attempt.objective_verified ? norm.quality * 100 : Math.min(70, norm.quality * 100);
  });
  const conceptAvg =
    conceptScores.length > 0
      ? conceptScores.reduce((a, b) => a + b, 0) / conceptScores.length
      : null;

  const reviewsCount = params.dailyReviews.length;
  const substantiveRecallReviews = params.dailyReviews.filter(
    (r) => String(r.summary_text || '').trim().length >= 15
  ).length;
  let confirmedMasteredPointsCount = 0;
  for (const r of params.dailyReviews) {
    const arr = (r.ai_draft_json as { confirmed_mastered_points?: unknown[] } | null)
      ?.confirmed_mastered_points;
    if (Array.isArray(arr)) confirmedMasteredPointsCount += arr.length;
  }
  const recallSignalScore =
    reviewsCount > 0
      ? Math.min(
          100,
          (substantiveRecallReviews / reviewsCount) * 85 +
            Math.min(15, confirmedMasteredPointsCount * 3)
        )
      : null;

  const totalWrongCount = params.wrongQuestions.length;
  const diagnosedWrongCount = params.wrongQuestions.filter((w) => {
    const er = String(w.error_reason || '').trim();
    const tp = String(w.thought_process || '').trim();
    return Boolean(tp) || (er.length > 0 && er !== '概念理解偏差');
  }).length;
  const diagnosisSignalScore =
    totalWrongCount > 0 ? (diagnosedWrongCount / totalWrongCount) * 100 : null;

  const uSignals: Array<{ weight: number; val: number }> = [];
  if (conceptAvg !== null) uSignals.push({ weight: 0.5, val: conceptAvg });
  if (recallSignalScore !== null) uSignals.push({ weight: 0.3, val: recallSignalScore });
  if (diagnosisSignalScore !== null) uSignals.push({ weight: 0.2, val: diagnosisSignalScore });
  const uWeightSum = uSignals.reduce((s, x) => s + x.weight, 0);
  const understandingScore =
    uWeightSum > 0
      ? round1(uSignals.reduce((s, x) => s + x.val * x.weight, 0) / uWeightSum)
      : null;

  const understandingEvidence: string[] = [];
  const understandingMissing: string[] = [];
  if (conceptAttempts.length > 0) {
    understandingEvidence.push(
      `原题/复述复习 ${conceptAttempts.length} 次（平均分 ${round1(conceptAvg || 0)}，未客观验分上限 70）`
    );
  } else {
    understandingMissing.push('缺少原题重做或闭卷复述的复习作答记录');
  }
  if (reviewsCount > 0) {
    understandingEvidence.push(
      `每日复盘 ${reviewsCount} 天（含闭卷回忆 ${substantiveRecallReviews} 天、手动确认掌握 ${confirmedMasteredPointsCount} 项）`
    );
  } else {
    understandingMissing.push('尚无每日复盘闭卷回忆与知识点确认记录');
  }
  if (totalWrongCount > 0) {
    understandingEvidence.push(
      `错题错因/思路诊断覆盖 ${diagnosedWrongCount}/${totalWrongCount} 题`
    );
  } else {
    understandingMissing.push('尚无错题诊断记录');
  }
  const understandingSufficient =
    conceptAttempts.length >= 2 || (reviewsCount >= 2 && (conceptAttempts.length >= 1 || totalWrongCount >= 2));

  // --- 3.2 Application (应用度) ---
  const independentPassCount = completedEffective.filter((e) => {
    const norm = normalizeObjectiveResult(e.attempt);
    return norm.classification === 'objective_pass' || norm.classification === 'subjective_pass';
  }).length;
  const independentRateScore =
    completedEffective.length > 0
      ? (independentPassCount / completedEffective.length) * 100
      : null;

  const variantOrObjectiveAttempts = completedEffective.filter(
    (e) => e.attempt.practice_mode === 'variant' || e.attempt.objective_verified
  );
  const objectiveVerifiedCount = completedEffective.filter((e) => e.attempt.objective_verified).length;
  const variantCount = completedEffective.filter((e) => e.attempt.practice_mode === 'variant').length;
  const variantObjectiveAvg =
    variantOrObjectiveAttempts.length > 0
      ? variantOrObjectiveAttempts
          .map((e) => {
            const norm = normalizeObjectiveResult(e.attempt);
            return e.attempt.objective_verified
              ? norm.quality * 100
              : Math.min(70, norm.quality * 100);
          })
          .reduce((a, b) => a + b, 0) / variantOrObjectiveAttempts.length
      : null;

  const repracticedWrongCount = params.wrongQuestions.filter(
    (w) => w.mastery_status === '已重练' || w.mastery_status === '已掌握'
  ).length;
  const repracticeSignalScore =
    totalWrongCount > 0 ? (repracticedWrongCount / totalWrongCount) * 100 : null;

  const aSignals: Array<{ weight: number; val: number }> = [];
  if (variantObjectiveAvg !== null) aSignals.push({ weight: 0.5, val: variantObjectiveAvg });
  if (independentRateScore !== null) aSignals.push({ weight: 0.35, val: independentRateScore });
  if (repracticeSignalScore !== null) aSignals.push({ weight: 0.15, val: repracticeSignalScore });
  const aWeightSum = aSignals.reduce((s, x) => s + x.weight, 0);
  let applicationScore =
    aWeightSum > 0
      ? round1(aSignals.reduce((s, x) => s + x.val * x.weight, 0) / aWeightSum)
      : null;
  // 若从未经过客观验分或变式检验，严格封顶 70 分
  if (applicationScore !== null && objectiveVerifiedCount === 0 && variantCount === 0) {
    applicationScore = Math.min(70, applicationScore);
  }

  const applicationEvidence: string[] = [];
  const applicationMissing: string[] = [];
  if (variantOrObjectiveAttempts.length > 0) {
    applicationEvidence.push(
      `变式重练 ${variantCount} 次、客观验分 ${objectiveVerifiedCount} 次（均分 ${round1(variantObjectiveAvg || 0)}）`
    );
  } else {
    applicationMissing.push('缺少变式迁移练习或客观核验打分记录');
  }
  if (completedEffective.length > 0) {
    applicationEvidence.push(
      `独立完成率 ${independentPassCount}/${completedEffective.length}（${round1(independentRateScore || 0)}%）`
    );
  } else {
    applicationMissing.push('尚无独立完成复习作答记录');
  }
  if (totalWrongCount > 0 || (params.repracticeExamsCount || 0) > 0) {
    applicationEvidence.push(
      `错题重练推进 ${repracticedWrongCount}/${totalWrongCount} 题 · 已生成变式重练卷 ${params.repracticeExamsCount || 0} 套`
    );
  }
  const applicationSufficient =
    completedEffective.length >= 2 && (objectiveVerifiedCount >= 1 || variantCount >= 1);

  // --- 3.3 Stability (稳定度：严格基于间隔 >= 1 天后的延迟复习正确率) ---
  const scheduleById = new Map<string, AnalyticsScheduleInput>();
  for (const s of params.schedules) scheduleById.set(s.id, s);

  const attemptsBySchedule = new Map<string, typeof completedEffective>();
  for (const entry of completedEffective) {
    const metaSchedId =
      params.attemptMetaById?.[entry.attempt.id]?.schedule_id ?? null;
    const schedId =
      (entry.attempt as { schedule_id?: string | null }).schedule_id || metaSchedId;
    if (!schedId) continue;
    if (!attemptsBySchedule.has(schedId)) attemptsBySchedule.set(schedId, []);
    attemptsBySchedule.get(schedId)!.push(entry);
  }

  let delayedTotalCount = 0;
  let delayedPassCount = 0;
  let delayedObjectiveCount = 0;
  let delayedThreePlusDaysCount = 0;
  let delayedThreePlusDaysPassCount = 0;

  for (const [schedId, list] of attemptsBySchedule.entries()) {
    const sched = scheduleById.get(schedId);
    let anchorDate = sched ? toChinaIsoDate(sched.schedule_epoch_at) : list[0].effStudyDate;
    for (let i = 0; i < list.length; i += 1) {
      const entry = list[i];
      const gap = diffDaysIso(anchorDate, entry.effStudyDate);
      if (gap >= 1) {
        delayedTotalCount += 1;
        const norm = normalizeObjectiveResult(entry.attempt);
        const passed =
          norm.classification === 'objective_pass' || norm.classification === 'subjective_pass';
        if (entry.attempt.objective_verified) delayedObjectiveCount += 1;
        if (passed) delayedPassCount += 1;
        if (gap >= 3) {
          delayedThreePlusDaysCount += 1;
          if (passed) delayedThreePlusDaysPassCount += 1;
        }
      }
      anchorDate = entry.effStudyDate;
    }
  }

  let stabilityScore =
    delayedTotalCount > 0 ? round1((delayedPassCount / delayedTotalCount) * 100) : null;
  if (stabilityScore !== null && delayedObjectiveCount === 0) {
    // 仅有主观自评、无客观验证的延迟复习封顶 70
    stabilityScore = Math.min(70, stabilityScore);
  }

  const stabilityEvidence: string[] = [];
  const stabilityMissing: string[] = [];
  if (delayedTotalCount > 0) {
    stabilityEvidence.push(
      `间隔 ≥1 天延迟复习共 ${delayedTotalCount} 次，通过 ${delayedPassCount} 次（${round1(
        (delayedPassCount / delayedTotalCount) * 100
      )}%）`
    );
    if (delayedThreePlusDaysCount > 0) {
      stabilityEvidence.push(
        `其中跨度 ≥3 天复习通过 ${delayedThreePlusDaysPassCount}/${delayedThreePlusDaysCount} 次`
      );
    }
    if (delayedObjectiveCount === 0) {
      stabilityMissing.push('延迟复习尚无客观核验打分，稳定度分值封顶 70 分');
    }
  } else {
    stabilityMissing.push('尚无间隔 ≥1 天的延迟复习作答记录，无法评估记忆保持稳定度');
  }
  const stabilitySufficient = delayedTotalCount >= 2 && delayedObjectiveCount >= 1;

  const overallCompositeScore =
    understandingScore !== null && applicationScore !== null && stabilityScore !== null
      ? round1(0.35 * understandingScore + 0.35 * applicationScore + 0.3 * stabilityScore)
      : null;
  const overallSufficientData =
    understandingSufficient && applicationSufficient && stabilitySufficient;

  // 4. Repeated Error Alerts
  const repeatedErrorAlerts: RepeatedErrorAlertItem[] = [];

  // 4.1 同知识点多次出错
  const kpAgg = new Map<
    string,
    { subject: string; kp: string; count: number; lastDate: string; reasons: string[] }
  >();
  for (const w of params.wrongQuestions) {
    const subj = normalizeSubjectName(w.subject) || '综合备考';
    const kp = String(w.knowledge_point || '').trim();
    if (!kp) continue;
    const key = `${subj}::${kp}`;
    const cur = kpAgg.get(key) || {
      subject: subj,
      kp,
      count: 0,
      lastDate: w.created_at.slice(0, 10),
      reasons: [],
    };
    cur.count += 1;
    const d = w.created_at.slice(0, 10);
    if (d > cur.lastDate) cur.lastDate = d;
    const reason = String(w.error_reason || '').trim();
    if (reason && !cur.reasons.includes(reason)) cur.reasons.push(reason);
    kpAgg.set(key, cur);
  }
  for (const wp of params.weakPoints) {
    if (wp.hit_count < 2) continue;
    const subj = normalizeSubjectName(wp.subject) || '综合备考';
    const kp = String(wp.knowledge_point || '').trim();
    if (!kp) continue;
    const key = `${subj}::${kp}`;
    const cur = kpAgg.get(key);
    if (!cur || wp.hit_count > cur.count) {
      kpAgg.set(key, {
        subject: subj,
        kp,
        count: Math.max(cur?.count || 0, wp.hit_count),
        lastDate: (wp.last_reviewed_at || today).slice(0, 10),
        reasons: cur?.reasons || [`薄弱点累计命中 ${wp.hit_count} 次`],
      });
    }
  }
  for (const sched of params.schedules) {
    if (sched.repeat_error_count >= 1 && sched.status !== 'archived') {
      const subj = normalizeSubjectName(sched.subject) || '综合备考';
      const kp = String(sched.knowledge_point || sched.source_title || '').trim();
      if (!kp) continue;
      const key = `${subj}::${kp}`;
      const cur = kpAgg.get(key);
      const totalHits = Math.max(cur?.count || 0, sched.repeat_error_count + 1);
      if (totalHits >= 2) {
        kpAgg.set(key, {
          subject: subj,
          kp,
          count: totalHits,
          lastDate: cur?.lastDate || sched.due_date,
          reasons: cur?.reasons.length ? cur.reasons : [`复习再次答错 ${sched.repeat_error_count} 次`],
        });
      }
    }
  }

  for (const [key, item] of kpAgg.entries()) {
    if (item.count < 2) continue;
    repeatedErrorAlerts.push({
      id: `kp:${key}`,
      alertType: 'same_knowledge_point',
      alertLabel: '同知识点多次出错',
      subject: item.subject,
      title: item.kp,
      count: item.count,
      detail: `累计出错/命中 ${item.count} 次${
        item.reasons.length > 0 ? `（涉及错因：${item.reasons.slice(0, 2).join('、')}）` : ''
      }`,
      lastOccurredDate: item.lastDate,
    });
  }

  // 4.2 同错误原因重复出现
  const reasonAgg = new Map<
    string,
    { subject: string; reason: string; count: number; lastDate: string; kps: string[] }
  >();
  for (const w of params.wrongQuestions) {
    const subj = normalizeSubjectName(w.subject) || '综合备考';
    const reason = String(w.error_reason || '').trim();
    if (!reason) continue;
    const key = `${subj}::${reason}`;
    const cur = reasonAgg.get(key) || {
      subject: subj,
      reason,
      count: 0,
      lastDate: w.created_at.slice(0, 10),
      kps: [],
    };
    cur.count += 1;
    const d = w.created_at.slice(0, 10);
    if (d > cur.lastDate) cur.lastDate = d;
    const kp = String(w.knowledge_point || '').trim();
    if (kp && !cur.kps.includes(kp)) cur.kps.push(kp);
    reasonAgg.set(key, cur);
  }
  for (const [key, item] of reasonAgg.entries()) {
    if (item.count < 2) continue;
    repeatedErrorAlerts.push({
      id: `reason:${key}`,
      alertType: 'same_error_reason',
      alertLabel: '同错误原因重复',
      subject: item.subject,
      title: item.reason,
      count: item.count,
      detail: `同类错误习惯累计 ${item.count} 次${
        item.kps.length > 0 ? `（关联考点：${item.kps.slice(0, 3).join('、')}）` : ''
      }`,
      lastOccurredDate: item.lastDate,
    });
  }

  // 4.3 订正后短期内再次犯错（复习通过后 7 天内再次答错，或已重练/已掌握错题 14 天内同考点再错）
  for (const [schedId, list] of attemptsBySchedule.entries()) {
    const sched = scheduleById.get(schedId);
    let lastPassDate: string | null = null;
    let relapseCount = 0;
    let lastRelapseDate = '';
    for (const entry of list) {
      const norm = normalizeObjectiveResult(entry.attempt);
      if (norm.classification === 'failed') {
        if (lastPassDate && diffDaysIso(lastPassDate, entry.effStudyDate) <= 7) {
          relapseCount += 1;
          lastRelapseDate = entry.effStudyDate;
        }
      } else if (
        norm.classification === 'objective_pass' ||
        norm.classification === 'subjective_pass'
      ) {
        lastPassDate = entry.effStudyDate;
      }
    }
    if (relapseCount > 0) {
      const subj = normalizeSubjectName(sched?.subject || '综合备考') || '综合备考';
      const title = sched?.knowledge_point || sched?.source_title || '已订正知识点';
      repeatedErrorAlerts.push({
        id: `relapse:sched:${schedId}`,
        alertType: 'relapse_after_correction',
        alertLabel: '订正后短期复发',
        subject: subj,
        title,
        count: relapseCount,
        detail: `曾在复习通过后 7 天内再次答错（最近复发于 ${lastRelapseDate}），建议切换变式题重新核验`,
        lastOccurredDate: lastRelapseDate,
      });
    }
  }

  const wrongByKpChrono = new Map<string, AnalyticsWrongQuestionInput[]>();
  for (const w of params.wrongQuestions) {
    const subj = normalizeSubjectName(w.subject) || '综合备考';
    const kp = String(w.knowledge_point || '').trim();
    if (!kp) continue;
    const key = `${subj}::${kp}`;
    if (!wrongByKpChrono.has(key)) wrongByKpChrono.set(key, []);
    wrongByKpChrono.get(key)!.push(w);
  }
  for (const [key, list] of wrongByKpChrono.entries()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.created_at.localeCompare(b.created_at));
    let hadCorrectedEarlier = false;
    let earlierDate = '';
    for (const w of sorted) {
      const d = w.created_at.slice(0, 10);
      if (hadCorrectedEarlier && diffDaysIso(earlierDate, d) <= 14) {
        const [subj, kp] = key.split('::');
        repeatedErrorAlerts.push({
          id: `relapse:wq:${key}:${d}`,
          alertType: 'relapse_after_correction',
          alertLabel: '订正后短期复发',
          subject: subj,
          title: kp,
          count: 2,
          detail: `该考点曾标记「已重练/已掌握」（${earlierDate}），但 14 天内（${d}）再次入错题本`,
          lastOccurredDate: d,
        });
        break;
      }
      if (w.mastery_status === '已重练' || w.mastery_status === '已掌握') {
        hadCorrectedEarlier = true;
        earlierDate = d;
      }
    }
  }

  repeatedErrorAlerts.sort((a, b) => {
    const priority = (t: RepeatedErrorAlertItem['alertType']) =>
      t === 'relapse_after_correction' ? 0 : t === 'same_knowledge_point' ? 1 : 2;
    const pDiff = priority(a.alertType) - priority(b.alertType);
    if (pDiff !== 0) return pDiff;
    return b.count - a.count || b.lastOccurredDate.localeCompare(a.lastOccurredDate);
  });

  const hasSessions = totalMinutes > 0 || params.sessions.length > 0;
  const hasReviewAttempts = completedEffective.length > 0;
  const hasDailyReviews = params.dailyReviews.length > 0;
  const hasWrongOrWeakPoints = params.wrongQuestions.length > 0 || params.weakPoints.length > 0;
  const hasAnyData =
    hasSessions || hasReviewAttempts || hasDailyReviews || hasWrongOrWeakPoints || windowTasks.length > 0;

  const { streakDays, longestStreakDays, heatmap180d } = computeStreakAndHeatmap180d({
    sessions: params.sessions,
    today,
  });

  return {
    days,
    sinceDate,
    today,
    totalMinutes,
    dueTodayCount,
    overdueCount,
    totalScheduleCount: params.schedules.length,
    taskStats: {
      total: windowTasks.length,
      completed: completedTasks,
      completionRatePct: taskCompletionRatePct,
    },
    dailyMinutes: Array.from(byDateSecMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, sec]) => ({ date, minutes: Math.round(sec / 60) })),
    subjectMinutes: subjectBreakdown.map((s) => ({ subject: s.subject, minutes: s.minutes })),
    masteryDistribution,
    inputOutput: {
      totalMinutes,
      inputMinutes,
      outputMinutes,
      deepStudyMinutes,
      practiceMinutes,
      reviewMinutes,
      mockExamMinutes,
      inputRatioPct,
      outputRatioPct,
      weeklyMinutes7d,
      weeklyTargetMinutes,
      weeklyCompletionPct,
    },
    trend7d,
    trend30d,
    subjectBreakdown,
    dimensions: {
      understanding: {
        key: 'understanding',
        label: '理解度',
        score: understandingScore,
        sufficientData: understandingSufficient,
        sampleCount: conceptAttempts.length + reviewsCount + totalWrongCount,
        formulaDescription:
          '原题/复述练习得分(50%，未客观验分封顶70) + 每日复盘闭卷回忆与确认(30%) + 错因诊断完整率(20%)，按实际有效维度归一化',
        evidenceSources: understandingEvidence,
        missingDataNotes: understandingMissing,
      },
      application: {
        key: 'application',
        label: '应用度',
        score: applicationScore,
        sufficientData: applicationSufficient,
        sampleCount: completedEffective.length + totalWrongCount,
        formulaDescription:
          '变式迁移与客观验分均分(50%) + 独立完成率(35%) + 错题重练推进率(15%)；未经过变式或客观验分时严格封顶70',
        evidenceSources: applicationEvidence,
        missingDataNotes: applicationMissing,
      },
      stability: {
        key: 'stability',
        label: '稳定度',
        score: stabilityScore,
        sufficientData: stabilitySufficient,
        sampleCount: delayedTotalCount,
        formulaDescription:
          '仅统计间隔 ≥ 1 天后的延迟复习通过率（要求至少包含 2 次延迟复习且至少 1 次客观验分，纯主观封顶70）',
        evidenceSources: stabilityEvidence,
        missingDataNotes: stabilityMissing,
      },
      overallCompositeScore,
      overallSufficientData,
    },
    repeatedErrorAlerts: repeatedErrorAlerts.slice(0, 20),
    dataSufficiency: {
      hasAnyData,
      hasSessions,
      hasReviewAttempts,
      hasDailyReviews,
      hasWrongOrWeakPoints,
      summaryNote: !hasAnyData
        ? '数据不足：尚无学习计时、每日复盘、复习作答或错题记录。'
        : overallSufficientData
        ? '三维数据均已达最低观测样本门槛，可进行完整质量诊断。'
        : '部分维度观测样本不足（详见各维度缺失数据说明），系统不会对缺失维度虚构掌握度。',
    },
    goalConfig: params.goalConfig || null,
    srsOverview: params.srsOverview ?? null,
    streakDays,
    longestStreakDays,
    heatmap180d,
  };
}

export async function loadUserExamGoalConfig(userId: string): Promise<ExamGoalConfig> {
  const admin = getAdminSupabase();
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error || !data?.user) {
    return getDefaultExamGoalConfig();
  }
  const meta = (data.user.user_metadata || {}) as Record<string, unknown>;
  return sanitizeExamGoalConfig(meta.stepwise_exam_goal);
}

export async function saveUserExamGoalConfig(
  userId: string,
  payload: Partial<ExamGoalConfig>
): Promise<ExamGoalConfig> {
  const admin = getAdminSupabase();
  const { data: userRes, error: fetchErr } = await admin.auth.admin.getUserById(userId);
  if (fetchErr || !userRes?.user) {
    throw new Error(fetchErr?.message || '读取用户信息失败');
  }
  const existingMeta = (userRes.user.user_metadata || {}) as Record<string, unknown>;
  const merged = sanitizeExamGoalConfig({
    ...(typeof existingMeta.stepwise_exam_goal === 'object' && existingMeta.stepwise_exam_goal
      ? existingMeta.stepwise_exam_goal
      : {}),
    ...payload,
    updated_at: new Date().toISOString(),
  });

  const { error: updateErr } = await admin.auth.admin.updateUserById(userId, {
    user_metadata: {
      ...existingMeta,
      stepwise_exam_goal: merged,
    },
  });
  if (updateErr) {
    throw new Error(updateErr.message || '保存考研目标配置失败');
  }
  return merged;
}

const POSTGREST_PAGE_SIZE = 1000;
const STUDY_ANALYTICS_MAX_PAGES = 10; // 每表最多分页拉取 10,000 行

async function fetchPaginatedRows<T>(
  fetchPage: (from: number, to: number) => Promise<{ data: T[] | null; error: unknown }>,
  options?: { pageSize?: number; maxPages?: number }
): Promise<T[]> {
  const pageSize = options?.pageSize ?? POSTGREST_PAGE_SIZE;
  const maxPages = options?.maxPages ?? STUDY_ANALYTICS_MAX_PAGES;
  const results: T[] = [];

  for (let page = 0; page < maxPages; page += 1) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await fetchPage(from, to);
    if (error) throw error;
    const rows = data || [];
    results.push(...rows);
    if (rows.length < pageSize) {
      break;
    }
  }

  return results;
}

async function safeFetchUserSrsOverview(
  admin: ReturnType<typeof getAdminSupabase>,
  userId: string,
  today: string
): Promise<SrsAnalyticsOverview | null> {
  try {
    const since30d = addDaysIsoDate(today, -29);
    const [cardsData, reviews30d] = await Promise.all([
      fetchPaginatedRows<SrsOverviewCardRowInput>(
        async (from, to) => {
          const res = await admin
            .from('knowledge_cards')
            .select(
              'id, subject, sub_module, chapter, front, card_status, srs_state, is_leech, interval_days, reps, lapses, due_date, due_at'
            )
            .eq('user_id', userId)
            .neq('card_status', 'archived')
            .order('id', { ascending: true })
            .range(from, to);
          return { data: res.data as SrsOverviewCardRowInput[] | null, error: res.error };
        },
        { maxPages: 5 }
      ),
      fetchPaginatedRows<SrsOverviewReviewRowInput>(
        async (from, to) => {
          const res = await admin
            .from('knowledge_card_reviews')
            .select('rating, study_date, subject, duration_ms')
            .eq('user_id', userId)
            .gte('study_date', since30d)
            .order('study_date', { ascending: false })
            .order('id', { ascending: true })
            .range(from, to);
          return { data: res.data as SrsOverviewReviewRowInput[] | null, error: res.error };
        },
        { maxPages: 5 }
      ),
    ]);

    return computeSrsAnalyticsOverview({
      cards: cardsData,
      reviews30d,
      todayYmd: today,
      nowMs: Date.now(),
      normalizeSubject: (s) => normalizeSubjectName(s) || s.trim() || '综合备考',
    });
  } catch {
    return null;
  }
}

export async function buildUserDeterministicAnalytics(params: {
  userId: string;
  days?: number;
  goalConfig?: ExamGoalConfig | null;
}): Promise<DeterministicStudyAnalytics> {
  const { userId } = params;
  const days = Math.min(90, Math.max(7, Math.round(Number(params.days) || 14)));
  const today = getChinaTodayDate();
  const lookbackDays = Math.max(days, 30);
  const sinceLookback = addDaysIsoDate(today, -(lookbackDays - 1));
  const sinceSessionsLookback = addDaysIsoDate(today, -364);
  const admin = getAdminSupabase();

  type AnalyticsReviewAttemptRow = SchedulerAttemptInput & {
    schedule_id?: string | null;
    subject: string;
    knowledge_point: string;
  };
  type RawStudyTaskRow = {
    id: string;
    subject: string;
    status: string;
    planned_minutes: number;
    completed_minutes: number;
    created_at: string;
    study_plans?: { plan_date?: string } | Array<{ plan_date?: string }> | null;
  };

  const [
    sessionsData,
    schedulesData,
    attemptsData,
    rawTasksData,
    dailyRevRes,
    wrongRes,
    weakRes,
    repracticeExamsRes,
    goalConfig,
    srsOverview,
  ] = await Promise.all([
    fetchPaginatedRows<AnalyticsSessionInput>(async (from, to) => {
      const res = await admin
        .from('study_sessions')
        .select('study_date, subject, activity_type, accumulated_seconds, status, focus_score')
        .eq('user_id', userId)
        .gte('study_date', sinceSessionsLookback)
        .order('study_date', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to);
      return { data: res.data as AnalyticsSessionInput[] | null, error: res.error };
    }),
    fetchPaginatedRows<AnalyticsScheduleInput>(async (from, to) => {
      const res = await admin
        .from('review_schedule')
        .select(
          'id, subject, knowledge_point, source_title, source_type, status, due_date, step_index, repeat_error_count, understanding_score, application_score, stability_score, overall_mastery, mastery_label, schedule_epoch_at, created_at'
        )
        .eq('user_id', userId)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to);
      return { data: res.data as AnalyticsScheduleInput[] | null, error: res.error };
    }),
    fetchPaginatedRows<AnalyticsReviewAttemptRow>(async (from, to) => {
      const res = await admin
        .from('review_attempts')
        .select(
          'id, schedule_id, subject, knowledge_point, attempt_kind, correction_of_attempt_id, practice_mode, outcome, rating, is_correct, objective_verified, objective_score, objective_max_score, study_date, answered_at, created_at'
        )
        .eq('user_id', userId)
        .order('answered_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to);
      return { data: res.data as AnalyticsReviewAttemptRow[] | null, error: res.error };
    }),
    fetchPaginatedRows<RawStudyTaskRow>(async (from, to) => {
      const res = await admin
        .from('study_tasks')
        .select('id, subject, status, planned_minutes, completed_minutes, created_at, study_plans(plan_date)')
        .eq('user_id', userId)
        .gte('created_at', `${sinceLookback}T00:00:00Z`)
        .order('created_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to);
      return { data: res.data as RawStudyTaskRow[] | null, error: res.error };
    }),
    admin
      .from('daily_reviews')
      .select('review_date, summary_text, blockers_text, ai_draft_json')
      .eq('user_id', userId)
      .order('review_date', { ascending: false })
      .limit(30),
    admin
      .from('wrong_questions')
      .select('id, subject, error_reason, thought_process, mastery_status, created_at, questions!wrong_questions_question_id_fkey(knowledge_point)')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(300),
    admin
      .from('weak_points')
      .select('id, subject, sub_module, knowledge_point, hit_count, mastery_score, last_reviewed_at')
      .eq('user_id', userId)
      .limit(300),
    admin
      .from('exams')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('mode', '错题重练'),
    params.goalConfig !== undefined ? Promise.resolve(params.goalConfig) : loadUserExamGoalConfig(userId),
    safeFetchUserSrsOverview(admin, userId, today),
  ]);

  if (dailyRevRes.error) throw dailyRevRes.error;
  if (wrongRes.error) throw wrongRes.error;
  if (weakRes.error) throw weakRes.error;

  const normalizedTasks: AnalyticsTaskInput[] = rawTasksData.map((t) => {
    const planObj = Array.isArray(t.study_plans) ? t.study_plans[0] : t.study_plans;
    return {
      id: t.id,
      subject: t.subject,
      status: t.status,
      planned_minutes: t.planned_minutes,
      completed_minutes: t.completed_minutes,
      created_at: t.created_at,
      plan_date: (planObj as { plan_date?: string } | null)?.plan_date || t.created_at.slice(0, 10),
    };
  });

  const normalizedWrong: AnalyticsWrongQuestionInput[] = (wrongRes.data || []).map((w) => {
    const qObj = Array.isArray(w.questions) ? w.questions[0] : w.questions;
    return {
      id: w.id,
      subject: w.subject,
      error_reason: w.error_reason,
      thought_process: w.thought_process,
      mastery_status: w.mastery_status,
      created_at: w.created_at,
      knowledge_point: (qObj as { knowledge_point?: string } | null)?.knowledge_point || '',
    };
  });

  const attemptMetaById: Record<
    string,
    { subject: string; knowledge_point: string; schedule_id: string | null }
  > = {};
  for (const a of attemptsData) {
    attemptMetaById[a.id] = {
      subject: a.subject,
      knowledge_point: a.knowledge_point,
      schedule_id: a.schedule_id || null,
    };
  }

  return computeDeterministicStudyAnalytics({
    today,
    days,
    sessions: sessionsData,
    schedules: schedulesData,
    attempts: attemptsData,
    attemptMetaById,
    tasks: normalizedTasks,
    dailyReviews: (dailyRevRes.data || []) as AnalyticsDailyReviewInput[],
    wrongQuestions: normalizedWrong,
    weakPoints: (weakRes.data || []) as AnalyticsWeakPointInput[],
    repracticeExamsCount: repracticeExamsRes.count || 0,
    goalConfig,
    srsOverview,
  });
}

export async function generateStudyQualityAiReport(params: {
  userId: string;
  days?: number;
  provider?: ProviderChoice;
  activeSubjects?: string[];
}): Promise<{
  sufficient_data: boolean;
  usedProvider: string;
  analytics: DeterministicStudyAnalytics;
  report: StudyQualityAiReport;
}> {
  const analytics = await buildUserDeterministicAnalytics({
    userId: params.userId,
    days: params.days,
  });

  const tomorrowDate = addDaysIsoDate(analytics.today, 1);

  const hasSrsData = Boolean(
    analytics.srsOverview &&
      (analytics.srsOverview.totalActive > 0 || analytics.srsOverview.reviews7d > 0)
  );

  if (!analytics.dataSufficiency.hasAnyData && !hasSrsData) {
    return {
      sufficient_data: false,
      usedProvider: 'rule_guard',
      analytics,
      report: {
        sufficient_data: false,
        data_status_label: '数据不足',
        learningAnalyst: {
          summary:
            '数据不足：当前统计周期内暂无有效学习计时、任务记录、复习作答或错题本记录，系统不编造任何学习评价或掌握度数字。',
          time_io_diagnosis: '数据不足：暂无有效学习时长记录，无法计算输入/输出比例。',
          mastery_3d_diagnosis:
            '理解度、应用度、稳定度当前均处于数据不足状态，建议先在「督学站」开始一次计时或补录学习时长，并在「今日复习」完成客观核验。',
          evidence_citations: ['当前统计窗口内学习会话 = 0 分钟、复习作答 = 0 次、错题 = 0 条'],
        },
        reviewScheduler: {
          schedule_pressure_note: '数据不足：暂无到期复习调度记录。',
          priority_review_items: [],
        },
        studyPlanner: {
          alignment_with_goal: analytics.goalConfig
            ? `已记录你的 ${analytics.goalConfig.exam_year} 考研每周目标（${round1(
                analytics.goalConfig.weekly_target_minutes / 60
              )} 小时/周），开始记录真实学习时长后即可评估周目标达成进度。`
            : '尚未记录学习行为数据。',
          draft_disclaimer: '未确认草稿（当前数据不足，未生成计划草稿）。',
          unconfirmed_plan_draft: null,
        },
      },
    };
  }

  const caps = getLlmCapabilities();
  if (!caps.geminiReady && !caps.customReady) {
    throw new Error('尚未配置大模型 API Key（Gemini 或兼容模型），无法生成 AI 学习质量报告。');
  }

  const factPayload = {
    today: analytics.today,
    tomorrow_date: tomorrowDate,
    window_days: analytics.days,
    exam_goal: analytics.goalConfig,
    active_subjects: params.activeSubjects || [],
    time_and_input_output: analytics.inputOutput,
    task_stats: analytics.taskStats,
    subject_breakdown: analytics.subjectBreakdown,
    dimensions_3d: analytics.dimensions,
    mastery_distribution: analytics.masteryDistribution,
    due_today_count: analytics.dueTodayCount,
    overdue_count: analytics.overdueCount,
    repeated_error_alerts: analytics.repeatedErrorAlerts.slice(0, 10),
    trend_7d_summary: analytics.trend7d,
    srs_overview: analytics.srsOverview,
  };

  const srsAiPromptSection = buildAnalyticsAiReportSrsSection(analytics.srsOverview);

  const systemInstruction = `你是 Stepwise 考研学习中心的轻量统一编排助手（涵盖三个逻辑角色：Learning Analyst 学习分析师、Review Scheduler 复习调度顾问、Study Planner 规划助手）。
请严格基于后端确定性计算出的真实统计 JSON 生成结构化学习质量报告。

不可违反的硬性规则：
1. 禁止编造任何未出现在输入 JSON 中的时长、百分比、分数、院校招生分数线/报录比或知识点名称。
2. 任何 sufficientData === false 的三维指标（理解度/应用度/稳定度），必须在结论中明确标出“数据不足”并引用 missingDataNotes，绝不推测或脑补其水平。
3. 严禁修改任何掌握度数字或复习调度日期（due_date）；Review Scheduler 角色只能根据 repeated_error_alerts 与 due_today_count/overdue_count 提出优先复习建议与练习模式建议。
4. Study Planner 角色输出的是“未确认的明日/下一周期任务草稿（unconfirmed_plan_draft）”，必须明确注明需由用户亲自点击确认才会写入学习计划，不得替用户直接生效。
5. 每条主要归因必须附带可核对的数据依据（例如具体分钟数、比例、重复次数、SRS 记忆保持率或顽固卡数）。
6. 若输入包含 srs_overview，Learning Analyst 必须综合评估「做题输出 + 知识点记忆保持率」，指出例如「做题少但记忆保持率高」或「顽固卡堆积 / 到期卡积压」等具体现象。

仅返回合法 JSON，结构如下：
{
  "data_status_label": "数据充足" 或 "部分维度数据不足",
  "learningAnalyst": {
    "summary": "2~4句基于真实数据的整体质量结论",
    "time_io_diagnosis": "听课/阅读(输入) vs 做题/复盘(输出) 比例诊断与周目标对照",
    "mastery_3d_diagnosis": "分别评价理解度、应用度、稳定度，数据不足的维度必须明确写明数据不足",
    "evidence_citations": ["引用具体数据依据1", "引用具体数据依据2"]
  },
  "reviewScheduler": {
    "schedule_pressure_note": "到期/逾期队列与重复错误压力评估（严禁给出违背确定性调度的日期）",
    "priority_review_items": [
      {
        "subject": "科目名",
        "knowledge_point": "知识点名称",
        "reason": "必须基于 repeated_error_alerts 或到期情况说明原因",
        "recommended_mode": "original" | "variant" | "recall"
      }
    ]
  },
  "studyPlanner": {
    "alignment_with_goal": "结合用户考研年份、目标备注与本周实际完成进度的对照（不把未核验的院校招生规则写成确定事实）",
    "draft_disclaimer": "此为未确认建议草稿，需你在界面点击“采纳为计划”后才会写入学习计划。",
    "unconfirmed_plan_draft": {
      "plan_date": "${tomorrowDate}",
      "title": "明日建议计划标题",
      "goal_summary": "1句话明日聚焦目标",
      "target_minutes": 240,
      "tasks": [
        {
          "subject": "科目",
          "title": "具体可执行任务",
          "task_type": "review" | "practice" | "study" | "summary" | "mock_exam",
          "planned_minutes": 45,
          "priority": 1,
          "notes": "基于当前数据分析的理由"
        }
      ]
    }
  }
}`;

  const llmRes = await generateJson<Partial<StudyQualityAiReport>>({
    systemInstruction,
    prompt: `以下是基于真实数据库记录确定性计算得到的学习质量快照（请勿更改其中的任何数字）：\n${JSON.stringify(
      factPayload,
      null,
      2
    )}\n\n${srsAiPromptSection}`,
    provider: params.provider || 'auto',
  });

  const raw = llmRes.data || {};
  const la = (raw.learningAnalyst || {}) as Partial<StudyQualityAiReport['learningAnalyst']>;
  const rs = (raw.reviewScheduler || {}) as Partial<StudyQualityAiReport['reviewScheduler']>;
  const sp = (raw.studyPlanner || {}) as Partial<StudyQualityAiReport['studyPlanner']>;

  const validTaskTypes = new Set(['study', 'review', 'practice', 'mock_exam', 'summary']);
  const validModes = new Set(['original', 'variant', 'recall']);

  const draftRaw = sp.unconfirmed_plan_draft;
  const cleanDraft =
    draftRaw && Array.isArray(draftRaw.tasks) && draftRaw.tasks.length > 0
      ? {
          plan_date: tomorrowDate,
          title: String(draftRaw.title || `${tomorrowDate} AI 建议调整草稿`).slice(0, 120),
          goal_summary: String(draftRaw.goal_summary || '').slice(0, 400),
          target_minutes: Math.min(
            960,
            Math.max(30, Math.round(Number(draftRaw.target_minutes) || analytics.goalConfig?.daily_target_minutes || 240))
          ),
          tasks: draftRaw.tasks.slice(0, 6).map((t) => ({
            subject: normalizeSubjectName(t.subject) || params.activeSubjects?.[0] || '综合备考',
            title: String(t.title || '巩固重点知识').trim().slice(0, 160),
            task_type: (validTaskTypes.has(String(t.task_type))
              ? t.task_type
              : 'review') as 'study' | 'review' | 'practice' | 'mock_exam' | 'summary',
            planned_minutes: Math.min(240, Math.max(15, Math.round(Number(t.planned_minutes) || 45))),
            priority: Math.min(5, Math.max(1, Math.round(Number(t.priority) || 2))),
            notes: String(t.notes || '').trim().slice(0, 300),
          })),
        }
      : null;

  const missingLabels: string[] = [];
  if (!analytics.dimensions.understanding.sufficientData) missingLabels.push('理解度数据不足');
  if (!analytics.dimensions.application.sufficientData) missingLabels.push('应用度数据不足');
  if (!analytics.dimensions.stability.sufficientData) missingLabels.push('稳定度数据不足');

  const safeMasteryDiag =
    String(la.mastery_3d_diagnosis || '').trim() ||
    analytics.dataSufficiency.summaryNote;

  const masteryDiagWithGuard =
    missingLabels.length > 0 && !safeMasteryDiag.includes('数据不足')
      ? `${safeMasteryDiag}（注：当前${missingLabels.join('、')}，系统不对缺失维度做高估判断。）`
      : safeMasteryDiag;

  return {
    sufficient_data: true,
    usedProvider: llmRes.usedProvider,
    analytics,
    report: {
      sufficient_data: true,
      data_status_label:
        String(raw.data_status_label || '').trim() ||
        (analytics.dimensions.overallSufficientData ? '数据充足' : '部分维度数据不足'),
      learningAnalyst: {
        summary: String(la.summary || analytics.dataSufficiency.summaryNote).trim(),
        time_io_diagnosis: String(
          la.time_io_diagnosis ||
            `近 ${analytics.days} 天有效学习 ${analytics.inputOutput.totalMinutes} 分钟，输入占 ${analytics.inputOutput.inputRatioPct}%、输出占 ${analytics.inputOutput.outputRatioPct}%。`
        ).trim(),
        mastery_3d_diagnosis: masteryDiagWithGuard,
        evidence_citations: Array.isArray(la.evidence_citations)
          ? la.evidence_citations.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
          : [],
      },
      reviewScheduler: {
        schedule_pressure_note: String(
          rs.schedule_pressure_note ||
            `当前到期复习 ${analytics.dueTodayCount} 项（其中逾期 ${analytics.overdueCount} 项），重复错误预警 ${analytics.repeatedErrorAlerts.length} 项。`
        ).trim(),
        priority_review_items: Array.isArray(rs.priority_review_items)
          ? rs.priority_review_items
              .slice(0, 6)
              .map((item) => ({
                subject: normalizeSubjectName(item.subject) || '综合备考',
                knowledge_point: String(item.knowledge_point || '').trim().slice(0, 120),
                reason: String(item.reason || '').trim().slice(0, 240),
                recommended_mode: (validModes.has(String(item.recommended_mode))
                  ? item.recommended_mode
                  : 'variant') as 'original' | 'variant' | 'recall',
              }))
              .filter((i) => i.knowledge_point)
          : [],
      },
      studyPlanner: {
        alignment_with_goal: String(
          sp.alignment_with_goal || '已结合你设定的每周学习目标进行进度比对。'
        ).trim(),
        draft_disclaimer: String(
          sp.draft_disclaimer ||
            '以下为未确认的规划建议草稿，需你亲自确认采纳后才会写入学习计划，不会擅自修改现有计划、掌握度或复习日期。'
        ).trim(),
        unconfirmed_plan_draft: cleanDraft,
      },
    },
  };
}

export interface GoalGapSubjectDeterministic {
  subject: string;
  target_score: number | null;
  study_minutes_30d: number;
  objective_accuracy_pct: number | null;
  wrong_mastered_pct: number | null;
  essay_avg_pct: number | null;
  sample_count: number;
}

export interface GoalGapEvaluationReport {
  sufficient_data: boolean;
  data_status_label: string;
  positive_feedback: string;
  score_gap_summary: string;
  school_reference_note: string;
  reference_disclaimer: string;
  subject_gaps: Array<
    GoalGapSubjectDeterministic & {
      gap_status: string;
      feedback: string;
    }
  >;
  next_milestone_actions: string[];
  evidence_citations: string[];
}

export function computeGoalGapSubjectSnapshot(params: {
  goal: ExamGoalConfig;
  activeSubjects?: string[];
  subjectMinutes: Array<{ subject: string; minutes: number }>;
  wrongQuestions: Array<{
    subject: string;
    score?: number | null;
    max_score?: number | null;
    mastery_status?: string | null;
  }>;
  attempts: Array<{
    subject?: string | null;
    outcome?: string | null;
    objective_verified?: boolean | null;
    objective_score?: number | null;
    objective_max_score?: number | null;
    is_correct?: boolean | null;
  }>;
  essayGradings: Array<{
    english_variant?: string | null;
    score?: number | null;
    max_score?: number | null;
  }>;
}): GoalGapSubjectDeterministic[] {
  const subjectNames = Array.from(
    new Set(
      [
        ...(params.activeSubjects || []),
        ...Object.keys(params.goal.subject_target_scores || {}),
        ...params.subjectMinutes.map((s) => s.subject),
        ...params.wrongQuestions.map((w) => w.subject),
      ]
        .map((s) => normalizeSubjectName(s) || String(s || '').trim())
        .filter((s) => s && s !== '综合备考')
    )
  ).slice(0, 8);

  const minutesMap = new Map<string, number>();
  for (const item of params.subjectMinutes) {
    const key = normalizeSubjectName(item.subject) || item.subject;
    minutesMap.set(key, (minutesMap.get(key) || 0) + (Number(item.minutes) || 0));
  }

  return subjectNames.map((subj) => {
    const targetScore = params.goal.subject_target_scores?.[subj] ?? null;
    const studyMin = minutesMap.get(subj) || 0;

    const wqList = params.wrongQuestions.filter(
      (w) => (normalizeSubjectName(w.subject) || w.subject) === subj
    );
    const wqMastered = wqList.filter((w) => w.mastery_status === '已掌握').length;
    const wrongMasteredPct =
      wqList.length > 0 ? round1((wqMastered / wqList.length) * 100) : null;

    const scoreRatios: number[] = [];
    for (const w of wqList) {
      const sc = Number(w.score);
      const mx = Number(w.max_score);
      if (Number.isFinite(sc) && Number.isFinite(mx) && mx > 0) {
        scoreRatios.push(Math.max(0, Math.min(1, sc / mx)));
      }
    }
    for (const a of params.attempts) {
      const aSubj = normalizeSubjectName(a.subject || '') || String(a.subject || '');
      if (aSubj !== subj || a.outcome !== 'completed') continue;
      if (a.objective_verified && Number(a.objective_max_score) > 0) {
        scoreRatios.push(
          Math.max(0, Math.min(1, Number(a.objective_score) / Number(a.objective_max_score)))
        );
      }
    }

    const objectiveAccuracyPct =
      scoreRatios.length > 0
        ? round1((scoreRatios.reduce((s, x) => s + x, 0) / scoreRatios.length) * 100)
        : null;

    let essayAvgPct: number | null = null;
    let essayCount = 0;
    if (subj.includes('英语')) {
      const matchingEssays = params.essayGradings.filter((e) => {
        if (!e.english_variant) return true;
        return subj === e.english_variant || subj === '英语';
      });
      const essayRatios = matchingEssays
        .map((e) => {
          const sc = Number(e.score);
          const mx = Number(e.max_score);
          return Number.isFinite(sc) && Number.isFinite(mx) && mx > 0
            ? Math.max(0, Math.min(1, sc / mx))
            : null;
        })
        .filter((x): x is number => x !== null);
      essayCount = essayRatios.length;
      if (essayRatios.length > 0) {
        essayAvgPct = round1(
          (essayRatios.reduce((s, x) => s + x, 0) / essayRatios.length) * 100
        );
      }
    }

    return {
      subject: subj,
      target_score: targetScore,
      study_minutes_30d: studyMin,
      objective_accuracy_pct: objectiveAccuracyPct,
      wrong_mastered_pct: wrongMasteredPct,
      essay_avg_pct: essayAvgPct,
      sample_count: scoreRatios.length + essayCount + wqList.length,
    };
  });
}

const REFERENCE_DISCLAIMER =
  '仅供参考，以院校最新研招公告为准（未核验的招生目录、报录比与复试线不作为确定事实）。';

export async function evaluateExamGoalGap(params: {
  userId: string;
  useWeb?: boolean;
  provider?: ProviderChoice;
  activeSubjects?: string[];
}): Promise<{
  sufficient_data: boolean;
  usedProvider: string;
  webSearchUsed: boolean;
  webSources: WebReferenceItem[];
  goal: ExamGoalConfig;
  report: GoalGapEvaluationReport;
}> {
  const admin = getAdminSupabase();
  const [goal, analytics, wrongRes, attemptsRes, essayRes] = await Promise.all([
    loadUserExamGoalConfig(params.userId),
    buildUserDeterministicAnalytics({ userId: params.userId, days: 30 }),
    admin
      .from('wrong_questions')
      .select('subject, score, max_score, mastery_status')
      .eq('user_id', params.userId)
      .order('created_at', { ascending: false })
      .limit(200),
    admin
      .from('review_attempts')
      .select('subject, outcome, objective_verified, objective_score, objective_max_score, is_correct')
      .eq('user_id', params.userId)
      .order('answered_at', { ascending: false })
      .limit(300),
    admin
      .from('essay_gradings')
      .select('english_variant, score, max_score')
      .eq('user_id', params.userId)
      .order('created_at', { ascending: false })
      .limit(50),
  ]);

  if (wrongRes.error) throw wrongRes.error;
  if (attemptsRes.error) throw attemptsRes.error;

  const subjectRows = computeGoalGapSubjectSnapshot({
    goal,
    activeSubjects: params.activeSubjects,
    subjectMinutes: analytics.subjectMinutes,
    wrongQuestions: wrongRes.data || [],
    attempts: attemptsRes.data || [],
    essayGradings: essayRes.error ? [] : essayRes.data || [],
  });

  const hasGoalInfo = Boolean(
    goal.target_school ||
      goal.target_major ||
      goal.target_score !== null ||
      goal.estimated_retest_line !== null ||
      Object.keys(goal.subject_target_scores).length > 0
  );
  const hasStudyEvidence =
    analytics.dataSufficiency.hasAnyData ||
    subjectRows.some((r) => r.sample_count > 0 || r.study_minutes_30d > 0);

  let webSummary = '';
  let webSources: WebReferenceItem[] = [];
  let webSearchUsed = false;

  if (params.useWeb && (goal.target_school || goal.target_major)) {
    const webRes = await searchAdmissionReference({
      school: goal.target_school,
      major: goal.target_major,
      examYear: goal.exam_year,
    });
    if (webRes.provider !== 'none' && (webRes.summary || webRes.sources.length > 0)) {
      webSearchUsed = true;
      webSummary = webRes.summary;
      webSources = webRes.sources;
    }
  }

  if (!hasGoalInfo && !hasStudyEvidence) {
    return {
      sufficient_data: false,
      usedProvider: 'rule_guard',
      webSearchUsed,
      webSources,
      goal,
      report: {
        sufficient_data: false,
        data_status_label: '数据不足',
        positive_feedback:
          '已开启考研目标规划。建议先填写你的目标院校、目标总分及各单科目标分，并在「督学站」记录首批专注学习或完成一次批改练习，系统即可结合真实成绩为你做差距拆解与正反馈。',
        score_gap_summary: '数据不足：当前尚未配置目标分数，且系统内暂无真实练习成绩与学习时长记录。',
        school_reference_note: REFERENCE_DISCLAIMER,
        reference_disclaimer: REFERENCE_DISCLAIMER,
        subject_gaps: subjectRows.map((s) => ({
          ...s,
          gap_status: '数据不足',
          feedback: '暂无练习成绩与学习时长样本',
        })),
        next_milestone_actions: [
          '在上方填写目标总分、预估复试线与各单科目标分数',
          '在「督学站」记录或补录今日有效学习时长',
          '完成一次「作答与批量批改」或「今日复习」客观核验积累真实正确率',
        ],
        evidence_citations: ['当前系统内学习时长 = 0 分钟、错题/复习成绩样本 = 0 条'],
      },
    };
  }

  const caps = getLlmCapabilities();
  if (!caps.geminiReady && !caps.customReady) {
    throw new Error('尚未配置大模型 API Key（Gemini 或兼容模型），无法生成目标差距与正反馈评估。');
  }

  const factSnapshot = {
    exam_goal: goal,
    time_stats_30d: {
      total_minutes: analytics.totalMinutes,
      weekly_minutes_7d: analytics.inputOutput.weeklyMinutes7d,
      weekly_target_minutes: analytics.inputOutput.weeklyTargetMinutes,
      weekly_completion_pct: analytics.inputOutput.weeklyCompletionPct,
      input_ratio_pct: analytics.inputOutput.inputRatioPct,
      output_ratio_pct: analytics.inputOutput.outputRatioPct,
    },
    dimensions_3d: analytics.dimensions,
    subject_performance: subjectRows,
    web_admission_reference: webSearchUsed
      ? {
          summary: webSummary,
          sources: webSources,
        }
      : null,
  };

  const systemInstruction = `你是考研学习规划教练，负责基于用户真实学习数据与考研目标配置，生成“距离目标差距与正反馈评估”JSON。

严格边界（必须遵守）：
1. 正反馈必须真诚且有真实数据支撑（如本周已累计学习分钟、主动输出比例、已掌握错题占比、持续复盘习惯），严禁空洞吹捧或编造任何未出现在输入中的学习时长/分数。
2. 对“距离目标差距”的分析必须实事求是：对照用户设置的目标总分、预估复试线及各单科目标分，结合各科真实的客观正确率、错题掌握率、作文均分与 30 天投入时长进行评估；若某科 sample_count === 0 或 objective_accuracy_pct === null，必须写明“暂无真实练习成绩样本”，严禁臆测该科当前能考多少分。
3. 若输入中包含 web_admission_reference（公开检索的往年复试线参考），在 school_reference_note 中总结时必须明确标注“参考年份/来源口径”，并强制附带提示“仅供参考，以院校最新研招公告为准”。若无联网检索结果且用户填了 estimated_retest_line，仅作为“用户自行填写的预估参考线”进行对比，不得冒充官方公布线。
4. subject_gaps 中每个科目的 subject 字段必须与输入的 subject_performance 完全一致，不要新增或删改科目名称。

仅输出合法 JSON：
{
  "data_status_label": "数据充足" 或 "部分科目数据不足",
  "positive_feedback": "2~4句真诚、可核对的正向激励与已取得进展总结",
  "score_gap_summary": "结合目标总分、预估复试线与当前三维掌握度/练习正确率的整体差距判断（缺数据处如实注明）",
  "school_reference_note": "院校专业参考说明（含来源年份说明，若无检索结果则说明基于个人备忘；必须包含仅供参考提示）",
  "subject_gaps": [
    {
      "subject": "科目名（与输入一致）",
      "gap_status": "稳步推进" | "需要提速" | "数据不足" | "输出偏弱",
      "feedback": "1~2句针对该科真实正确率、时长与单科目标分的点评"
    }
  ],
  "next_milestone_actions": ["可执行下一步建议1", "可执行下一步建议2", "可执行下一步建议3"],
  "evidence_citations": ["引用具体数据依据1", "引用具体数据依据2"]
}`;

  const llmRes = await generateJson<{
    data_status_label?: string;
    positive_feedback?: string;
    score_gap_summary?: string;
    school_reference_note?: string;
    subject_gaps?: Array<{
      subject?: string;
      gap_status?: string;
      feedback?: string;
    }>;
    next_milestone_actions?: string[];
    evidence_citations?: string[];
  }>({
    systemInstruction,
    prompt: `以下是用户的真实目标配置、30天学习数据快照与可选公开检索参考：\n${JSON.stringify(
      factSnapshot,
      null,
      2
    )}`,
    provider: params.provider || 'auto',
  });

  const raw = llmRes.data || {};
  const llmSubjectMap = new Map<string, { gap_status?: string; feedback?: string }>();
  if (Array.isArray(raw.subject_gaps)) {
    for (const item of raw.subject_gaps) {
      const k = normalizeSubjectName(item?.subject) || String(item?.subject || '').trim();
      if (k) llmSubjectMap.set(k, item);
    }
  }

  const mergedSubjectGaps = subjectRows.map((row) => {
    const aiRow = llmSubjectMap.get(row.subject);
    const defaultStatus =
      row.sample_count === 0 && row.study_minutes_30d === 0
        ? '数据不足'
        : row.objective_accuracy_pct !== null && row.objective_accuracy_pct >= 75
        ? '稳步推进'
        : '需要提速';
    const defaultFeedback =
      row.sample_count === 0
        ? `近 30 天投入 ${row.study_minutes_30d} 分钟，暂无客观练习成绩样本，建议先完成 1 次测验或复盘核验。`
        : `近 30 天投入 ${row.study_minutes_30d} 分钟，客观练习得分率 ${row.objective_accuracy_pct ?? '-'}%。`;
    return {
      ...row,
      gap_status: String(aiRow?.gap_status || defaultStatus).trim().slice(0, 24),
      feedback: String(aiRow?.feedback || defaultFeedback).trim().slice(0, 280),
    };
  });

  const rawSchoolNote = String(raw.school_reference_note || '').trim();
  const safeSchoolNote = rawSchoolNote
    ? rawSchoolNote.includes('以院校最新研招公告为准')
      ? rawSchoolNote
      : `${rawSchoolNote}（${REFERENCE_DISCLAIMER}）`
    : goal.target_school || goal.target_major
    ? `当前目标备忘：${goal.target_school || '未填院校'} ${goal.target_major || ''}${
        goal.estimated_retest_line ? `，个人预估复试线 ${goal.estimated_retest_line} 分` : ''
      }。${REFERENCE_DISCLAIMER}`
    : REFERENCE_DISCLAIMER;

  return {
    sufficient_data: hasStudyEvidence,
    usedProvider: llmRes.usedProvider,
    webSearchUsed,
    webSources,
    goal,
    report: {
      sufficient_data: hasStudyEvidence,
      data_status_label:
        String(raw.data_status_label || '').trim() ||
        (hasStudyEvidence ? '已结合真实学习数据评估' : '数据不足'),
      positive_feedback: String(
        raw.positive_feedback ||
          `近 30 天已累计有效学习 ${analytics.totalMinutes} 分钟，保持当前复习节奏并在关键薄弱点持续输出练习，正处于稳步积累阶段。`
      ).trim(),
      score_gap_summary: String(
        raw.score_gap_summary ||
          '已对照当前目标总分与各科真实练习情况生成评估；缺乏练习样本的科目暂不做分数推测。'
      ).trim(),
      school_reference_note: safeSchoolNote,
      reference_disclaimer: REFERENCE_DISCLAIMER,
      subject_gaps: mergedSubjectGaps,
      next_milestone_actions: Array.isArray(raw.next_milestone_actions)
        ? raw.next_milestone_actions.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 5)
        : [],
      evidence_citations: Array.isArray(raw.evidence_citations)
        ? raw.evidence_citations.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 8)
        : [],
    },
  };
}

/**
 * GAP-08：聚合当前用户的分科考纲模块热力矩阵（零新表）。
 */
export async function buildUserSyllabusHeatmap(userId: string): Promise<SyllabusHeatmapResponse> {
  const admin = getAdminSupabase();
  const today = getChinaTodayDate();

  const [profileRes, examsRes, wrongRes, weakRes, cardsRes] = await Promise.all([
    admin
      .from('user_subject_profiles')
      .select('subjects_json')
      .eq('user_id', userId)
      .maybeSingle()
      .then(
        (r) => r,
        () => ({ data: null, error: null })
      ),
    admin
      .from('exams')
      .select('id, subject, units, created_at')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(300),
    admin
      .from('wrong_questions')
      .select('id, subject, unit_tag, mastery_status, created_at, questions!wrong_questions_question_id_fkey(knowledge_point)')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(1000),
    admin
      .from('weak_points')
      .select('id, subject, sub_module, knowledge_point, hit_count, mastery_score, last_reviewed_at')
      .eq('user_id', userId)
      .limit(500),
    admin
      .from('knowledge_cards')
      .select('id, subject, sub_module, chapter, card_status, srs_state, interval_days')
      .eq('user_id', userId)
      .neq('card_status', 'archived')
      .limit(2000)
      .then(
        (r) => r,
        () => ({ data: null, error: { code: '42P01' } })
      ),
  ]);

  if (examsRes.error) throw examsRes.error;
  if (wrongRes.error) throw wrongRes.error;
  if (weakRes.error) throw weakRes.error;

  const subjects =
    !profileRes.error && profileRes.data?.subjects_json
      ? sanitizeSubjectConfigs(profileRes.data.subjects_json)
      : getDefaultSubjectConfigs();

  const examsMap = new Map<string, { subject: string; units: string; created_at: string }>();
  const examIds: string[] = [];
  for (const ex of examsRes.data || []) {
    examsMap.set(ex.id, {
      subject: String(ex.subject || ''),
      units: String(ex.units || ''),
      created_at: String(ex.created_at || ''),
    });
    examIds.push(ex.id);
  }

  let questionsRows: SyllabusQuestionRowInput[] = [];
  if (examIds.length > 0) {
    const rawQuestions = await fetchPaginatedRows<{
      id: string;
      exam_id: string;
      knowledge_point?: string | null;
      created_at?: string | null;
    }>(
      async (from, to) => {
        const res = await admin
          .from('questions')
          .select('id, exam_id, knowledge_point, created_at')
          .in('exam_id', examIds)
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .range(from, to);
        return { data: res.data, error: res.error };
      },
      { maxPages: 3 }
    );

    questionsRows = rawQuestions.map((q) => {
      const ex = examsMap.get(q.exam_id);
      return {
        id: q.id,
        subject: ex?.subject || '',
        exam_units: ex?.units || '',
        knowledge_point: q.knowledge_point || '',
        created_at: q.created_at || ex?.created_at || null,
      };
    });
  }

  const wrongRows: SyllabusWrongQuestionRowInput[] = (wrongRes.data || []).map((w) => {
    const qObj = Array.isArray(w.questions) ? w.questions[0] : w.questions;
    return {
      id: w.id,
      subject: String(w.subject || ''),
      unit_tag: w.unit_tag || '',
      knowledge_point: (qObj as { knowledge_point?: string } | null)?.knowledge_point || '',
      mastery_status: w.mastery_status || '',
      created_at: w.created_at || null,
    };
  });

  const weakRows: SyllabusWeakPointRowInput[] = (weakRes.data || []).map((wp) => ({
    id: wp.id,
    subject: String(wp.subject || ''),
    sub_module: wp.sub_module || '',
    knowledge_point: String(wp.knowledge_point || ''),
    hit_count: wp.hit_count ?? 1,
    mastery_score: Number(wp.mastery_score ?? 0),
    last_reviewed_at: wp.last_reviewed_at || null,
  }));

  const cardRows: SyllabusCardRowInput[] =
    !cardsRes.error && Array.isArray(cardsRes.data)
      ? (cardsRes.data as SyllabusCardRowInput[])
      : [];

  return computeSyllabusHeatmap({
    today,
    subjects,
    questions: questionsRows,
    wrongQuestions: wrongRows,
    weakPoints: weakRows,
    knowledgeCards: cardRows,
  });
}

/**
 * GAP-10：安全持久化学习报告到 public.study_reports（写失败或未建表时静默降级，绝不影响主流程）。
 */
export async function safePersistStudyReport(
  userId: string,
  input: StudyReportInsertInput
): Promise<string | null> {
  try {
    const admin = getAdminSupabase();
    const { data, error } = await admin
      .from('study_reports')
      .insert({
        user_id: userId,
        report_type: input.report_type,
        period_start: input.period_start,
        period_end: input.period_end,
        title: input.title,
        snapshot_json: input.snapshot_json,
        report_json: input.report_json,
      })
      .select('id')
      .single();

    if (error) {
      const code = (error as { code?: string }).code || '';
      const msg = (error.message || '').toLowerCase();
      if (
        code !== '42P01' &&
        code !== 'PGRST205' &&
        !msg.includes('study_reports') &&
        !msg.includes('does not exist')
      ) {
        console.warn('[safePersistStudyReport] non-blocking warning:', error.message);
      }
      return null;
    }

    return data?.id ? String(data.id) : null;
  } catch (err) {
    console.warn(
      '[safePersistStudyReport] ignored error:',
      err instanceof Error ? err.message : String(err)
    );
    return null;
  }
}
