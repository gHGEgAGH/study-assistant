import crypto from 'node:crypto';
import { normalizeSubjectName } from '../src/lib/subjects.ts';
import { addDaysIsoDate } from './reviewScheduler.ts';
import type {
  Heatmap180dCell,
  PastExamPracticeLog,
  StudyReportRecord,
  StudyReportType,
  SubjectConfig,
  SyllabusHeatmapModuleItem,
  SyllabusHeatmapResponse,
  SyllabusHeatmapStatus,
  SyllabusHeatmapSubjectGroup,
} from '../src/types.ts';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function diffDaysIso(fromDate: string, toDate: string): number {
  const t1 = new Date(`${fromDate.slice(0, 10)}T00:00:00Z`).getTime();
  const t2 = new Date(`${toDate.slice(0, 10)}T00:00:00Z`).getTime();
  if (Number.isNaN(t1) || Number.isNaN(t2)) return 0;
  return Math.round((t2 - t1) / 86_400_000);
}

function isValidIsoDate(val: unknown): val is string {
  if (typeof val !== 'string' || !ISO_DATE_RE.test(val.trim())) return false;
  const s = val.trim();
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

// ============================================================================
// GAP-08: 考纲模块热力矩阵纯函数
// ============================================================================

const MODULE_ALIAS_MAP: Record<string, string[]> = {
  高等数学: ['高数', '微积分', '极限', '导数', '积分', '微分方程', '级数', '中值定理'],
  微积分与经济应用: ['微积分', '高数', '导数', '积分', '弹性', '边际'],
  线性代数: ['线代', '矩阵', '行列式', '向量', '特征值', '二次型', '线性方程组'],
  概率论与数理统计: ['概率论', '概率', '数理统计', '随机变量', '期望', '方差', '假设检验', '分布'],
  数据结构: ['数构', '链表', '二叉树', '图论', '排序', '查找', '堆', '栈', '队列', 'B树', '哈希'],
  计算机组成原理: ['计组', '指令系统', 'CPU', '流水线', 'Cache', '主存', '总线', '浮点数', '中断'],
  操作系统: ['OS', '进程', '线程', '死锁', '调度', '分页', '虚拟内存', '文件系统', 'PV操作', '信号量'],
  计算机网络: ['计网', 'TCP', 'UDP', 'IP', 'HTTP', '路由', '数据链路', '滑动窗口', '子网', 'ARP'],
  考研词汇与长难句: ['词汇', '长难句', '语法', '单词'],
  阅读理解: ['阅读', 'Reading', '细节题', '主旨题', '推理题'],
  完形与新题型: ['完形', '完型', '新题型', '七选五', '排序题'],
  翻译: ['翻译', '英译汉', '句译'],
  英译汉段落翻译: ['翻译', '英译汉', '段落翻译'],
  考研写作: ['写作', '作文', '小作文', '大作文', '图画作文'],
  '考研写作（图表+应用文）': ['写作', '作文', '图表作文', '应用文', '小作文', '大作文'],
};

/**
 * 判断某条题目 / 错题 / 薄弱点 / 记忆卡的文本是否归属指定考纲模块。
 */
export function matchesSyllabusModule(candidateText: string, subModule: string): boolean {
  const mod = subModule.trim();
  const hay = (candidateText || '').trim();
  if (!mod || !hay) return false;
  const hayLower = hay.toLowerCase();
  const modLower = mod.toLowerCase();
  if (hayLower === modLower || hayLower.includes(modLower)) return true;

  // 若模块名较长（如 "凸轮与齿轮机构及啮合"），支持短语核心段匹配
  if (modLower.length >= 4 && modLower.includes(hayLower) && hayLower.length >= 2) {
    return true;
  }

  const aliases = MODULE_ALIAS_MAP[mod];
  if (aliases && aliases.some((kw) => hayLower.includes(kw.toLowerCase()))) {
    return true;
  }
  return false;
}

export interface SyllabusModuleStatusInput {
  questionCount: number;
  wrongCount: number;
  unmasteredWrongCount: number;
  weakPointCount: number;
  avgMastery: number | null;
  daysSinceLastPractice: number | null;
}

/**
 * 确定性状态分类：
 * - blind_spot: 0 题且 0 弱点（且 0 错题）
 * - weak: 掌握度 < 60 或错题率高（未掌握错题/已测题 >= 40%，或无已测题但未掌握错题 >= 2）
 * - stale: > 21 天未练
 * - solid: 掌握度 >= 80（或无弱点记录但已测 >= 3 题且 0 未掌握错题）
 * - normal: 其余推进中/巩固中状态
 */
export function classifySyllabusModuleStatus(
  input: SyllabusModuleStatusInput
): SyllabusHeatmapStatus {
  const {
    questionCount,
    wrongCount,
    unmasteredWrongCount,
    weakPointCount,
    avgMastery,
    daysSinceLastPractice,
  } = input;

  if (questionCount === 0 && weakPointCount === 0 && wrongCount === 0) {
    return 'blind_spot';
  }

  const wrongRate = questionCount > 0 ? unmasteredWrongCount / questionCount : 0;
  if (
    (avgMastery !== null && avgMastery < 60) ||
    (questionCount > 0 && wrongRate >= 0.4) ||
    (questionCount === 0 && unmasteredWrongCount >= 2)
  ) {
    return 'weak';
  }

  if (daysSinceLastPractice !== null && daysSinceLastPractice > 21) {
    return 'stale';
  }

  if (
    (avgMastery !== null && avgMastery >= 80 && wrongRate < 0.25) ||
    (avgMastery === null && questionCount >= 3 && unmasteredWrongCount === 0)
  ) {
    return 'solid';
  }

  return 'normal';
}

export interface SyllabusQuestionRowInput {
  id: string;
  subject: string;
  exam_units?: string | null;
  knowledge_point?: string | null;
  created_at?: string | null;
}

export interface SyllabusWrongQuestionRowInput {
  id: string;
  subject: string;
  unit_tag?: string | null;
  knowledge_point?: string | null;
  mastery_status?: string | null;
  created_at?: string | null;
}

export interface SyllabusWeakPointRowInput {
  id: string;
  subject: string;
  sub_module?: string | null;
  knowledge_point: string;
  hit_count?: number | null;
  mastery_score: number;
  last_reviewed_at?: string | null;
}

export interface SyllabusCardRowInput {
  id: string;
  subject: string;
  sub_module?: string | null;
  chapter?: string | null;
  card_status?: string | null;
  srs_state?: string | null;
  interval_days?: number | null;
}

function extractIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (s.length < 10) return null;
  const ymd = s.slice(0, 10);
  return isValidIsoDate(ymd) ? ymd : null;
}

/**
 * 纯函数聚合考纲模块热力矩阵（按用户启用科目的 subModules，排除「全书综合」）。
 */
export function computeSyllabusHeatmap(params: {
  today: string;
  subjects: SubjectConfig[];
  questions: SyllabusQuestionRowInput[];
  wrongQuestions: SyllabusWrongQuestionRowInput[];
  weakPoints: SyllabusWeakPointRowInput[];
  knowledgeCards?: SyllabusCardRowInput[];
}): SyllabusHeatmapResponse {
  const today = params.today;
  const activeSubjects = params.subjects.filter((s) => s.enabled);
  const targetSubjects = activeSubjects.length > 0 ? activeSubjects : params.subjects;
  const cards = params.knowledgeCards || [];

  const summary = {
    totalModules: 0,
    blindSpotCount: 0,
    weakCount: 0,
    staleCount: 0,
    solidCount: 0,
    normalCount: 0,
  };

  const subjectGroups: SyllabusHeatmapSubjectGroup[] = targetSubjects.map((subjCfg) => {
    const subjName = normalizeSubjectName(subjCfg.name) || subjCfg.name;
    const rawModules = (subjCfg.subModules || [])
      .map((m) => m.trim())
      .filter((m) => m && m !== '全书综合');

    const subjQuestions = params.questions.filter(
      (q) => (normalizeSubjectName(q.subject) || q.subject) === subjName
    );
    const subjWrongs = params.wrongQuestions.filter(
      (w) => (normalizeSubjectName(w.subject) || w.subject) === subjName
    );
    const subjWeaks = params.weakPoints.filter(
      (wp) => (normalizeSubjectName(wp.subject) || wp.subject) === subjName
    );
    const subjCards = cards.filter(
      (c) =>
        (normalizeSubjectName(c.subject) || c.subject) === subjName &&
        c.card_status !== 'archived'
    );

    const modules: SyllabusHeatmapModuleItem[] = rawModules.map((subModule) => {
      const matchedQuestions = subjQuestions.filter((q) => {
        const text = `${q.exam_units || ''} ${q.knowledge_point || ''}`;
        return matchesSyllabusModule(text, subModule);
      });

      const matchedWrongs = subjWrongs.filter((w) => {
        const text = `${w.unit_tag || ''} ${w.knowledge_point || ''}`;
        return matchesSyllabusModule(text, subModule);
      });

      const matchedWeaks = subjWeaks.filter((wp) => {
        const text = `${wp.sub_module || ''} ${wp.knowledge_point || ''}`;
        return matchesSyllabusModule(text, subModule);
      });

      const matchedCards = subjCards.filter((c) => {
        const text = `${c.sub_module || ''} ${c.chapter || ''}`;
        return matchesSyllabusModule(text, subModule);
      });

      const questionCount = matchedQuestions.length;
      const wrongCount = matchedWrongs.length;
      const unmasteredWrongCount = matchedWrongs.filter(
        (w) => w.mastery_status !== '已掌握'
      ).length;
      const weakPointCount = matchedWeaks.length;

      const avgMastery =
        weakPointCount > 0
          ? round1(
              matchedWeaks.reduce(
                (acc, wp) => acc + Math.max(0, Math.min(100, Number(wp.mastery_score) || 0)),
                0
              ) / weakPointCount
            )
          : null;

      // 最近练习/复习日期：汇总 weak_points.last_reviewed_at、wrong_questions.created_at、questions.created_at
      let lastReviewedDate: string | null = null;
      const considerDate = (raw: string | null | undefined) => {
        const d = extractIsoDate(raw);
        if (d && (!lastReviewedDate || d > lastReviewedDate)) {
          lastReviewedDate = d;
        }
      };
      for (const wp of matchedWeaks) considerDate(wp.last_reviewed_at);
      for (const w of matchedWrongs) considerDate(w.created_at);
      for (const q of matchedQuestions) considerDate(q.created_at);

      const daysSinceLastPractice = lastReviewedDate
        ? Math.max(0, diffDaysIso(lastReviewedDate, today))
        : null;

      const cardCount = matchedCards.length;
      const matureCardCount = matchedCards.filter(
        (c) =>
          c.card_status === 'active' &&
          c.srs_state === 'review' &&
          Number(c.interval_days || 0) >= 21
      ).length;

      const wrongRatePct =
        questionCount > 0
          ? round1(Math.min(100, (unmasteredWrongCount / questionCount) * 100))
          : null;

      const status = classifySyllabusModuleStatus({
        questionCount,
        wrongCount,
        unmasteredWrongCount,
        weakPointCount,
        avgMastery,
        daysSinceLastPractice,
      });

      summary.totalModules += 1;
      if (status === 'blind_spot') summary.blindSpotCount += 1;
      else if (status === 'weak') summary.weakCount += 1;
      else if (status === 'stale') summary.staleCount += 1;
      else if (status === 'solid') summary.solidCount += 1;
      else summary.normalCount += 1;

      return {
        subject: subjName,
        subModule,
        status,
        questionCount,
        wrongCount,
        unmasteredWrongCount,
        weakPointCount,
        avgMastery,
        wrongRatePct,
        lastReviewedDate,
        daysSinceLastPractice,
        cardCount,
        matureCardCount,
      };
    });

    return {
      subject: subjName,
      colorTheme: subjCfg.colorTheme || 'indigo',
      modules,
    };
  });

  return {
    today,
    subjects: subjectGroups,
    summary,
  };
}

// ============================================================================
// GAP-06: 历年真题刷题打卡日志（practice_logs_json）校验与增删纯函数
// ============================================================================

export function sanitizePracticeLogs(raw: unknown): PastExamPracticeLog[] {
  if (!Array.isArray(raw)) return [];
  const out: PastExamPracticeLog[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const id = String(obj.id || '').trim();
    const roundNum = Number(obj.round);
    const round: 1 | 2 | 3 = roundNum === 2 ? 2 : roundNum === 3 ? 3 : 1;
    const date = isValidIsoDate(obj.date) ? obj.date.trim() : '';
    const score = Number(obj.score);
    const maxScore = Number(obj.max_score);
    const durationMin = Math.max(0, Math.min(600, Math.round(Number(obj.duration_minutes) || 0)));
    if (!id || !date || !Number.isFinite(score) || !Number.isFinite(maxScore) || maxScore <= 0) {
      continue;
    }
    out.push({
      id: id.slice(0, 80),
      round,
      date,
      score: round1(Math.max(0, Math.min(maxScore, score))),
      max_score: round1(maxScore),
      duration_minutes: durationMin,
      note: String(obj.note || '').trim().slice(0, 300),
    });
  }
  return out;
}

export function validateAndAppendPracticeLog(
  existingRaw: unknown,
  input: Record<string, unknown>,
  today: string,
  idFactory?: () => string
):
  | { ok: true; entry: PastExamPracticeLog; nextLogs: PastExamPracticeLog[] }
  | { ok: false; error: string } {
  const rawRound = Number(input.round);
  if (rawRound !== 1 && rawRound !== 2 && rawRound !== 3) {
    return { ok: false, error: '刷题轮次（round）必须为 1（一刷）、2（二刷）或 3（三刷）。' };
  }

  const maxScore = Number(input.max_score ?? 150);
  if (!Number.isFinite(maxScore) || maxScore <= 0 || maxScore > 500) {
    return { ok: false, error: '满分分值（max_score）须在 1 到 500 之间。' };
  }

  const score = Number(input.score);
  if (!Number.isFinite(score) || score < 0 || score > maxScore) {
    return { ok: false, error: `本轮得分（score）须在 0 到 ${maxScore} 之间。` };
  }

  const durationMinutes = Math.round(Number(input.duration_minutes ?? 180));
  if (!Number.isFinite(durationMinutes) || durationMinutes < 0 || durationMinutes > 600) {
    return { ok: false, error: '用时（duration_minutes）须在 0 到 600 分钟之间。' };
  }

  const dateRaw = typeof input.date === 'string' && input.date.trim() ? input.date.trim() : today;
  if (!isValidIsoDate(dateRaw)) {
    return { ok: false, error: '打卡日期（date）格式无效，应为 YYYY-MM-DD。' };
  }

  const note = String(input.note || '').trim().slice(0, 300);
  const entryId = (idFactory ? idFactory() : crypto.randomUUID()).trim().slice(0, 80);

  const entry: PastExamPracticeLog = {
    id: entryId,
    round: rawRound,
    date: dateRaw,
    score: round1(score),
    max_score: round1(maxScore),
    duration_minutes: durationMinutes,
    note,
  };

  const existing = sanitizePracticeLogs(existingRaw);
  const nextLogs = [...existing, entry];

  return { ok: true, entry, nextLogs };
}

export function removePracticeLogById(
  existingRaw: unknown,
  logId: string
): { found: boolean; nextLogs: PastExamPracticeLog[] } {
  const cleanId = String(logId || '').trim();
  const existing = sanitizePracticeLogs(existingRaw);
  if (!cleanId) return { found: false, nextLogs: existing };
  const nextLogs = existing.filter((item) => item.id !== cleanId);
  return {
    found: nextLogs.length !== existing.length,
    nextLogs,
  };
}

// ============================================================================
// GAP-10: 连续打卡 Streak 与 180 天热力图纯函数
// ============================================================================

export function computeHeatmapLevel(minutes: number): 0 | 1 | 2 | 3 | 4 {
  if (minutes <= 0) return 0;
  if (minutes < 45) return 1;
  if (minutes < 120) return 2;
  if (minutes < 240) return 3;
  return 4;
}

/**
 * 基于 study_sessions 按日聚合 180 天热力图，并计算当前连续打卡天数（streakDays）与历史最长连续天数（longestStreakDays）。
 * 口径：单日累计有效学习分钟数 >= minValidMinutes（默认 15 分钟）计为有效打卡 1 天。
 */
export function computeStreakAndHeatmap180d(params: {
  sessions: Array<{ study_date: string; accumulated_seconds: number }>;
  today: string;
  minValidMinutes?: number;
}): {
  streakDays: number;
  longestStreakDays: number;
  heatmap180d: Heatmap180dCell[];
} {
  const today = params.today;
  const minValidMinutes = params.minValidMinutes ?? 15;

  const secondsByDate = new Map<string, number>();
  for (const s of params.sessions) {
    const d = extractIsoDate(s.study_date);
    if (!d || d > today) continue;
    const sec = Math.max(0, Number(s.accumulated_seconds) || 0);
    if (sec <= 0) continue;
    secondsByDate.set(d, (secondsByDate.get(d) || 0) + sec);
  }

  const minutesByDate = new Map<string, number>();
  for (const [d, sec] of secondsByDate.entries()) {
    minutesByDate.set(d, Math.round(sec / 60));
  }

  // 1. 生成连续 180 天热力图数组（从 today - 179 到 today）
  const startDate180 = addDaysIsoDate(today, -179);
  const heatmap180d: Heatmap180dCell[] = [];
  for (let i = 0; i < 180; i += 1) {
    const d = addDaysIsoDate(startDate180, i);
    const minutes = minutesByDate.get(d) || 0;
    heatmap180d.push({
      date: d,
      minutes,
      level: computeHeatmapLevel(minutes),
    });
  }

  // 2. 收集所有有效打卡日（单日 >= minValidMinutes）
  const validDates = Array.from(minutesByDate.entries())
    .filter(([, mins]) => mins >= minValidMinutes)
    .map(([d]) => d)
    .sort();
  const validDateSet = new Set(validDates);

  // 3. 当前连续打卡：若今天已达标则从今天往前数；若今天尚未达标但昨天达标则从昨天往前数；否则为 0
  let streakDays = 0;
  let cursor: string | null = null;
  if (validDateSet.has(today)) {
    cursor = today;
  } else {
    const yesterday = addDaysIsoDate(today, -1);
    if (validDateSet.has(yesterday)) {
      cursor = yesterday;
    }
  }
  while (cursor && validDateSet.has(cursor)) {
    streakDays += 1;
    cursor = addDaysIsoDate(cursor, -1);
  }

  // 4. 历史最长连续打卡
  let longestStreakDays = 0;
  let currentRun = 0;
  let prevDate: string | null = null;
  for (const d of validDates) {
    if (prevDate && diffDaysIso(prevDate, d) === 1) {
      currentRun += 1;
    } else {
      currentRun = 1;
    }
    if (currentRun > longestStreakDays) {
      longestStreakDays = currentRun;
    }
    prevDate = d;
  }

  return {
    streakDays,
    longestStreakDays,
    heatmap180d,
  };
}

// ============================================================================
// GAP-10: 学习报告归档整理纯函数
// ============================================================================

export interface StudyReportInsertInput {
  report_type: StudyReportType;
  period_start: string | null;
  period_end: string | null;
  title: string;
  snapshot_json: Record<string, unknown>;
  report_json: Record<string, unknown>;
}

export function buildQualityWeeklyReportRecord(params: {
  today: string;
  sinceDate: string;
  days: number;
  usedProvider: string;
  sufficientData: boolean;
  totalMinutes: number;
  inputRatioPct: number;
  outputRatioPct: number;
  streakDays: number;
  dueTodayCount: number;
  repeatedErrorCount: number;
  overallCompositeScore: number | null;
  report: unknown;
}): StudyReportInsertInput {
  const cleanDays = Math.max(1, Math.round(params.days || 14));
  return {
    report_type: 'quality_weekly',
    period_start: isValidIsoDate(params.sinceDate) ? params.sinceDate : null,
    period_end: isValidIsoDate(params.today) ? params.today : null,
    title: `近 ${cleanDays} 天学习质量报告（${params.today}）`.slice(0, 140),
    snapshot_json: {
      days: cleanDays,
      usedProvider: params.usedProvider,
      sufficient_data: params.sufficientData,
      totalMinutes: params.totalMinutes,
      inputRatioPct: params.inputRatioPct,
      outputRatioPct: params.outputRatioPct,
      streakDays: params.streakDays,
      dueTodayCount: params.dueTodayCount,
      repeatedErrorCount: params.repeatedErrorCount,
      overallCompositeScore: params.overallCompositeScore,
    },
    report_json:
      params.report && typeof params.report === 'object'
        ? (params.report as Record<string, unknown>)
        : {},
  };
}

export function buildGoalGapReportRecord(params: {
  today: string;
  usedProvider: string;
  sufficientData: boolean;
  webSearchUsed: boolean;
  goal: {
    exam_year: number;
    target_school: string;
    target_major: string;
    target_score: number | null;
    estimated_retest_line: number | null;
  };
  report: unknown;
}): StudyReportInsertInput {
  const periodStart = addDaysIsoDate(params.today, -29);
  const schoolPart = params.goal.target_school ? ` · ${params.goal.target_school}` : '';
  return {
    report_type: 'goal_gap',
    period_start: isValidIsoDate(periodStart) ? periodStart : null,
    period_end: isValidIsoDate(params.today) ? params.today : null,
    title: `${params.goal.exam_year}考研目标差距评估${schoolPart}（${params.today}）`.slice(0, 140),
    snapshot_json: {
      usedProvider: params.usedProvider,
      sufficient_data: params.sufficientData,
      webSearchUsed: params.webSearchUsed,
      exam_year: params.goal.exam_year,
      target_school: params.goal.target_school,
      target_major: params.goal.target_major,
      target_score: params.goal.target_score,
      estimated_retest_line: params.goal.estimated_retest_line,
    },
    report_json:
      params.report && typeof params.report === 'object'
        ? (params.report as Record<string, unknown>)
        : {},
  };
}

export function normalizeStudyReportRow(raw: unknown): StudyReportRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = String(obj.id || '').trim();
  const reportType = obj.report_type === 'goal_gap' ? 'goal_gap' : obj.report_type === 'quality_weekly' ? 'quality_weekly' : null;
  if (!id || !reportType) return null;
  return {
    id,
    user_id: String(obj.user_id || ''),
    report_type: reportType,
    period_start: typeof obj.period_start === 'string' ? obj.period_start : null,
    period_end: typeof obj.period_end === 'string' ? obj.period_end : null,
    title: String(obj.title || ''),
    snapshot_json:
      obj.snapshot_json && typeof obj.snapshot_json === 'object' && !Array.isArray(obj.snapshot_json)
        ? (obj.snapshot_json as Record<string, unknown>)
        : {},
    report_json:
      obj.report_json && typeof obj.report_json === 'object' && !Array.isArray(obj.report_json)
        ? (obj.report_json as Record<string, unknown>)
        : {},
    created_at: String(obj.created_at || ''),
  };
}
