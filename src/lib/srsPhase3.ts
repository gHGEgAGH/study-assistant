/**
 * Stepwise SRS Phase 3 纯函数模块（前后端同构共用，零 IO、可单元测试）
 *
 * 覆盖：
 * 1. srs_today 单日翻卡聚合（含复习次数、三档分布、总耗时分钟、顽固卡命中数）
 * 2. srsOverview 统计与 7/30 天记忆保持率（retention）计算
 *    - 口径：按 Asia/Shanghai（UTC+8）study_date 落入近 7 天 / 近 30 天（均含今天）的
 *      knowledge_card_reviews 记录，以非遗忘占比 `(hard + good) / total`（即 `rating !== 'again'`）
 *      计算保持率，保留 4 位小数（值域 [0, 1]）；无样本时返回 null（与 GET /api/srs/stats 一致）。
 * 3. 督学站一键加入翻卡任务的预计时长 clamp(10, 45, 张数 × 0.8) 与标题格式化
 * 4. 翻卡本轮主导科目判定与补录时长换算
 * 5. 每日复盘 AI 草稿 & 学习分析 AI 报告的 SRS Prompt 注入片段构造
 */

import type {
  KnowledgeCardStatus,
  SrsAnalyticsOverview,
  SrsAnalyticsSubjectItem,
  SrsAnalyticsTopLeechItem,
  SrsDailySummary,
  SrsRating,
  SrsState,
} from '../types';

export const SRS_MATURE_INTERVAL_DAYS = 21;

export interface SrsTodayReviewRowInput {
  card_id?: string | null;
  rating: string;
  duration_ms?: number | null;
  subject?: string | null;
  study_date?: string | null;
  reviewed_at?: string | null;
}

export interface SrsOverviewCardRowInput {
  id: string;
  subject?: string | null;
  sub_module?: string | null;
  chapter?: string | null;
  front?: string | null;
  card_status?: string | null;
  srs_state?: string | null;
  is_leech?: boolean | null;
  interval_days?: number | null;
  reps?: number | null;
  lapses?: number | null;
  due_date?: string | null;
  due_at?: string | null;
}

export interface SrsOverviewReviewRowInput {
  rating: string;
  study_date: string;
  subject?: string | null;
  duration_ms?: number | null;
}

function addDaysYmd(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return ymd;
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function round4(val: number): number {
  return Math.round(val * 10000) / 10000;
}

/**
 * 估算将 SRS 翻卡加入今日学习任务的预计时长（分钟）：
 * clamp(10, 45, round(cardCount * 0.8))
 */
export function computeSrsTaskMinutes(cardCount: number): number {
  const safeCount = Number.isFinite(cardCount) && cardCount > 0 ? cardCount : 0;
  const raw = Math.round(safeCount * 0.8);
  return Math.min(45, Math.max(10, raw));
}

/** 生成督学站「一键加入今日任务」的标准标题 */
export function formatSrsDailyTaskTitle(cardCount: number): string {
  const safeCount = Math.max(0, Math.round(Number.isFinite(cardCount) ? cardCount : 0));
  return `知识点翻卡复习（约 ${safeCount} 张）`;
}

/**
 * 计算单日 knowledge_card_reviews 的 srs_today 聚合统计。
 * - leechHitCount：当日翻卡记录中命中顽固卡（card_id 属于 leechCardIds）的次数。
 * - totalDurationMin：当日翻卡累计耗时（分钟，保留 1 位小数，上限单条 10 分钟防挂机污染）。
 */
export function aggregateSrsToday(
  reviews: SrsTodayReviewRowInput[],
  leechCardIds?: ReadonlySet<string> | string[]
): SrsDailySummary {
  const leechSet =
    leechCardIds instanceof Set
      ? leechCardIds
      : Array.isArray(leechCardIds)
      ? new Set(leechCardIds)
      : new Set<string>();

  let reviewedCount = 0;
  let againCount = 0;
  let hardCount = 0;
  let goodCount = 0;
  let totalDurationMs = 0;
  let leechHitCount = 0;

  for (const row of reviews) {
    if (!row) continue;
    reviewedCount += 1;
    const rating = String(row.rating || '').trim().toLowerCase() as SrsRating;
    if (rating === 'again') againCount += 1;
    else if (rating === 'hard') hardCount += 1;
    else if (rating === 'good') goodCount += 1;

    const rawMs = Number(row.duration_ms);
    if (Number.isFinite(rawMs) && rawMs > 0) {
      totalDurationMs += Math.min(600_000, rawMs);
    }

    const cid = typeof row.card_id === 'string' ? row.card_id.trim() : '';
    if (cid && leechSet.has(cid)) {
      leechHitCount += 1;
    }
  }

  return {
    reviewedCount,
    againCount,
    hardCount,
    goodCount,
    totalDurationMin: round1(totalDurationMs / 60_000),
    leechHitCount,
  };
}

/**
 * 计算近 7 天与近 30 天记忆保持率（纯函数）。
 * 口径：
 * - 按 Asia/Shanghai study_date 过滤：[today - 6d, today] 为近 7 天，[today - 29d, today] 为近 30 天；
 * - 每次翻卡 rating === 'good' 或 'hard'（即 rating !== 'again'）计为回忆成功；
 * - retention = passCount / totalCount，保留 4 位小数（值域 0~1）；样本为 0 时返回 null。
 */
export function computeSrsRetentionWindows(
  reviews: SrsOverviewReviewRowInput[],
  todayYmd: string
): {
  retention7d: number | null;
  retention30d: number | null;
  reviews7d: number;
  reviews30d: number;
} {
  const today = String(todayYmd || '').slice(0, 10);
  const since7d = addDaysYmd(today, -6);
  const since30d = addDaysYmd(today, -29);

  let reviews7d = 0;
  let pass7d = 0;
  let reviews30d = 0;
  let pass30d = 0;

  for (const rev of reviews) {
    if (!rev || !rev.study_date) continue;
    const d = String(rev.study_date).slice(0, 10);
    if (!d || d > today) continue;
    const rating = String(rev.rating || '').trim().toLowerCase();
    if (rating !== 'again' && rating !== 'hard' && rating !== 'good') continue;
    const passed = rating !== 'again';

    if (d >= since30d) {
      reviews30d += 1;
      if (passed) pass30d += 1;
    }
    if (d >= since7d) {
      reviews7d += 1;
      if (passed) pass7d += 1;
    }
  }

  return {
    retention7d: reviews7d > 0 ? round4(pass7d / reviews7d) : null,
    retention30d: reviews30d > 0 ? round4(pass30d / reviews30d) : null,
    reviews7d,
    reviews30d,
  };
}

function isNonNewCardDue(
  card: {
    cardStatus: KnowledgeCardStatus;
    srsState: SrsState;
    dueDate: string;
    dueAt: string;
  },
  todayYmd: string,
  nowMs: number
): boolean {
  if (card.cardStatus !== 'active') return false;
  if (card.srsState === 'new') return false;
  if (card.srsState === 'learning' || card.srsState === 'relearning') {
    const dueAtMs = Date.parse(card.dueAt);
    if (!Number.isNaN(dueAtMs)) {
      return dueAtMs <= nowMs;
    }
    return card.dueDate <= todayYmd;
  }
  return card.dueDate <= todayYmd;
}

/**
 * 统计指定日期（如明日）到期的活跃非新卡数量（用于每日复盘明日计划草稿安排复习时间块）。
 */
export function countSrsCardsDueOnDate(
  cards: Array<Pick<SrsOverviewCardRowInput, 'card_status' | 'srs_state' | 'due_date'>>,
  targetYmd: string
): number {
  const target = String(targetYmd || '').slice(0, 10);
  let count = 0;
  for (const row of cards) {
    if (!row) continue;
    const status = String(row.card_status || 'active');
    const state = String(row.srs_state || 'new');
    const dueDate = String(row.due_date || '').slice(0, 10);
    if (status === 'active' && state !== 'new' && dueDate && dueDate <= target) {
      count += 1;
    }
  }
  return count;
}

/**
 * 构建 GET /api/study/analytics 返回的 srsOverview 确定性统计块。
 */
export function computeSrsAnalyticsOverview(params: {
  cards: SrsOverviewCardRowInput[];
  reviews30d: SrsOverviewReviewRowInput[];
  todayYmd: string;
  nowMs?: number;
  normalizeSubject?: (subject: string) => string;
}): SrsAnalyticsOverview {
  const today = String(params.todayYmd || '').slice(0, 10);
  const nowMs = typeof params.nowMs === 'number' ? params.nowMs : Date.now();
  const normSubj = params.normalizeSubject ?? ((s: string) => s.trim() || '综合备考');

  let totalActive = 0;
  let matureCount = 0;
  let newCount = 0;
  let dueToday = 0;
  let leechCount = 0;

  const subjectMap = new Map<string, SrsAnalyticsSubjectItem>();
  const leechCandidates: SrsAnalyticsTopLeechItem[] = [];

  for (const row of params.cards) {
    if (!row) continue;
    const rawStatus = String(row.card_status || 'active');
    if (rawStatus === 'archived' || rawStatus === 'draft') continue;

    const cardStatus: KnowledgeCardStatus =
      rawStatus === 'suspended' ? 'suspended' : 'active';
    const rawState = String(row.srs_state || 'new');
    const srsState: SrsState =
      rawState === 'learning' || rawState === 'review' || rawState === 'relearning'
        ? rawState
        : 'new';
    const intervalDays = Math.max(0, Math.round(Number(row.interval_days) || 0));
    const reps = Math.max(0, Math.round(Number(row.reps) || 0));
    const lapses = Math.max(0, Math.round(Number(row.lapses) || 0));
    const dueDate = String(row.due_date || today).slice(0, 10);
    const dueAt = String(row.due_at || '');
    const isActive = cardStatus === 'active';
    const isMature = isActive && intervalDays >= SRS_MATURE_INTERVAL_DAYS;
    const isNew = isActive && srsState === 'new';
    const isLeech = Boolean(row.is_leech);
    const isDue = isNonNewCardDue(
      { cardStatus, srsState, dueDate, dueAt },
      today,
      nowMs
    );

    if (isActive) totalActive += 1;
    if (isMature) matureCount += 1;
    if (isNew) newCount += 1;
    if (isDue) dueToday += 1;
    if (isLeech) {
      leechCount += 1;
      leechCandidates.push({
        id: String(row.id || ''),
        subject: normSubj(String(row.subject || '综合备考')),
        sub_module: String(row.sub_module || '全书综合').trim() || '全书综合',
        chapter: String(row.chapter || '未分章节').trim() || '未分章节',
        front: String(row.front || '').trim().slice(0, 160),
        lapses,
        reps,
        due_date: dueDate,
      });
    }

    const subj = normSubj(String(row.subject || '综合备考'));
    let agg = subjectMap.get(subj);
    if (!agg) {
      agg = {
        subject: subj,
        active: 0,
        mature: 0,
        maturePct: 0,
        due: 0,
        leech: 0,
        newCount: 0,
      };
      subjectMap.set(subj, agg);
    }
    if (isActive) agg.active += 1;
    if (isMature) agg.mature += 1;
    if (isDue) agg.due += 1;
    if (isLeech) agg.leech += 1;
    if (isNew) agg.newCount += 1;
  }

  const bySubject: SrsAnalyticsSubjectItem[] = Array.from(subjectMap.values())
    .map((item) => ({
      ...item,
      maturePct: item.active > 0 ? round1((item.mature / item.active) * 100) : 0,
    }))
    .sort((a, b) => b.active - a.active || a.subject.localeCompare(b.subject, 'zh-CN'));

  const topLeeches = leechCandidates
    .sort(
      (a, b) =>
        b.lapses - a.lapses ||
        b.reps - a.reps ||
        a.subject.localeCompare(b.subject, 'zh-CN')
    )
    .slice(0, 5);

  const { retention7d, retention30d, reviews7d, reviews30d } =
    computeSrsRetentionWindows(params.reviews30d, today);

  return {
    totalActive,
    matureCount,
    newCount,
    dueToday,
    leechCount,
    retention7d,
    retention30d,
    reviews7d,
    reviews30d,
    bySubject,
    topLeeches,
  };
}

/**
 * 选出本轮翻卡的主导科目（翻卡张数最多的科目；无记录时回退默认科目）。
 */
export function pickDominantSrsSubject(
  subjectCounts: Record<string, number>,
  fallbackSubject = '综合备考'
): string {
  let bestSubject = '';
  let bestCount = 0;
  for (const [subj, count] of Object.entries(subjectCounts)) {
    const clean = subj.trim();
    if (!clean || !Number.isFinite(count) || count <= 0) continue;
    if (count > bestCount) {
      bestCount = count;
      bestSubject = clean;
    }
  }
  return bestSubject || fallbackSubject.trim() || '综合备考';
}

/**
 * 将本轮翻卡累计毫秒数换算为可写入 study_sessions 的整数分钟数（1~720 分钟）。
 */
export function computeSrsSessionLogMinutes(durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 1;
  return Math.min(720, Math.max(1, Math.round(durationMs / 60_000)));
}

/**
 * 构造每日复盘 AI 草稿 Prompt 中的 SRS 翻卡主动回忆与明日复习时间块提示段落。
 */
export function buildDailyReviewSrsPromptSection(
  srsToday: SrsDailySummary | null | undefined,
  dueTomorrowCount: number
): string {
  const safeDueTomorrow = Math.max(0, Math.round(Number(dueTomorrowCount) || 0));
  const recommendedMin = safeDueTomorrow > 0 ? computeSrsTaskMinutes(safeDueTomorrow) : 0;

  if (!srsToday || (srsToday.reviewedCount === 0 && safeDueTomorrow === 0)) {
    return '【知识点 SRS 翻卡主动回忆】当日暂无翻卡记录，明日暂无到期记忆卡。';
  }

  const lines: string[] = [];
  if (srsToday.reviewedCount > 0) {
    const passCount = srsToday.hardCount + srsToday.goodCount;
    const passPct = round1((passCount / srsToday.reviewedCount) * 100);
    lines.push(
      `【知识点 SRS 翻卡主动回忆】当日翻卡 ${srsToday.reviewedCount} 次（记得 ${srsToday.goodCount} / 模糊 ${srsToday.hardCount} / 忘了 ${srsToday.againCount}，非遗忘率 ${passPct}%），耗时约 ${srsToday.totalDurationMin} 分钟${
        srsToday.leechHitCount > 0 ? `，其中命中顽固卡 ${srsToday.leechHitCount} 次` : ''
      }。请将「翻卡主动回忆」纳入输出型学习评价（不可视作被动听课）。`
    );
  } else {
    lines.push('【知识点 SRS 翻卡主动回忆】当日未进行知识点翻卡复习（0 次）。');
  }

  if (safeDueTomorrow > 0) {
    lines.push(
      `【明日 SRS 到期卡量】明日到期记忆卡约 ${safeDueTomorrow} 张，建议在 tomorrow_plan_draft 中安排一条 task_type="review" 的知识点翻卡复习时间块（建议约 ${recommendedMin} 分钟，标题可参考「${formatSrsDailyTaskTitle(safeDueTomorrow)}」）。`
    );
  }

  return lines.join('\n');
}

/**
 * 构造学习分析 AI 质量报告 Prompt 中的 SRS 长期记忆保持率与综合评估提示段落。
 */
export function buildAnalyticsAiReportSrsSection(
  srsOverview: SrsAnalyticsOverview | null | undefined
): string {
  if (!srsOverview) {
    return '【知识点长期记忆（SRS）】当前未启用或暂无 SRS 数据，请勿编造记忆保持率数字。';
  }

  const r7 =
    srsOverview.retention7d !== null
      ? `${round1(srsOverview.retention7d * 100)}%（近7天 ${srsOverview.reviews7d} 次）`
      : '暂无样本（0次）';
  const r30 =
    srsOverview.retention30d !== null
      ? `${round1(srsOverview.retention30d * 100)}%（近30天 ${srsOverview.reviews30d} 次）`
      : '暂无样本（0次）';

  const subjSummary =
    srsOverview.bySubject.length > 0
      ? srsOverview.bySubject
          .slice(0, 5)
          .map(
            (s) =>
              `${s.subject}(活跃${s.active}/成熟${s.mature}[${s.maturePct}%]/到期${s.due}/顽固${s.leech})`
          )
          .join('；')
      : '暂无分科卡片';

  return [
    `【知识点长期记忆（SRS）快照】活跃卡 ${srsOverview.totalActive} 张（成熟卡 ${srsOverview.matureCount} 张），今日到期 ${srsOverview.dueToday} 张，顽固卡 ${srsOverview.leechCount} 张。`,
    `- 记忆保持率（非遗忘占比）：7天 ${r7}；30天 ${r30}。`,
    `- 各科分布：${subjSummary}。`,
    '- 综合诊断要求：请结合「做题输出 + 知识点记忆保持率」做交叉评估，重点识别「做题少但记忆保持率高（需加做题迁移）」、「保持率偏低/顽固卡堆积（需拆卡重学）」或「到期卡积压」现象，并在学习建议与明日草稿中体现。',
  ].join('\n');
}
