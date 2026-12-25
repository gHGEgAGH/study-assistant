/**
 * Stepwise 知识点间隔重复记忆系统（SRS）共享调度纯函数模块
 *
 * 设计原则：
 * 1. 前后端完全同构共用（前端 PWA 离线按钮预览 / 后端 Express 落库提交统一走本模块），
 *    确保前端预览的下次间隔与服务端落库结果 100% 一致，无双份算法漂移。
 * 2. 纯函数、零 IO、零外部依赖，所有日期均按 Asia/Shanghai（UTC+8）确定性归日，
 *    绝不直接使用 UTC 的 toISOString().slice(0, 10) 进行跨日判定。
 * 3. 采用改良 SM-2：学习期短步长 + 三档评分（again/hard/good）+ Ease 下限 1.50 防 Ease Hell
 *    + 逾期有效间隔 1.5x 封顶防间隔爆炸 + 最大间隔 180 天 + Leech 顽固卡判定 + 保持率 R(t) 估算。
 */

import type { SrsRating, SrsState } from '../types';

/** 应用层 Ease Factor 下限（抬高至 1.50，根治传统 Anki 1.30 的 Ease Hell） */
export const SRS_MIN_EASE = 1.5;

/** 应用层 Ease Factor 上限 */
export const SRS_MAX_EASE = 2.8;

/** 新卡默认 Ease Factor */
export const SRS_DEFAULT_EASE = 2.5;

/** 复习间隔上限（天） */
export const SRS_MAX_INTERVAL_DAYS = 180;

/** 默认顽固卡（Leech）遗忘次数阈值 */
export const SRS_LEECH_THRESHOLD = 6;

/** 学习期 / 重学期点「忘了」后的短回流延迟（分钟） */
export const SRS_LEARNING_AGAIN_MINUTES = 10;

/** 新卡 / 学习期点「模糊」后的延迟（小时） */
export const SRS_LEARNING_HARD_HOURS = 12;

const CST_OFFSET_MS = 8 * 60 * 60 * 1000;
const MS_PER_MINUTE = 60 * 1000;
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
const MS_PER_DAY = 24 * MS_PER_HOUR;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 调度器输入：卡片当前 SRS 状态子集 */
export interface SrsCardScheduleInput {
  srs_state: SrsState;
  learning_step: number;
  ease_factor: number;
  interval_days: number;
  reps: number;
  lapses: number;
  due_at?: string | null;
  last_reviewed_at?: string | null;
  is_leech?: boolean;
}

/** 可选调度参数覆盖（用于个性化配置或单测） */
export interface SrsScheduleOptions {
  maxIntervalDays?: number;
  leechThreshold?: number;
}

/** 调度器输出：更新回 public.knowledge_cards 的下一状态字段 */
export interface SrsScheduleCardNextState {
  srs_state: SrsState;
  learning_step: number;
  ease_factor: number;
  interval_days: number;
  reps: number;
  lapses: number;
  is_leech: boolean;
  due_date: string;
  due_at: string;
  last_reviewed_at: string;
}

/** 调度器输出：写入 public.knowledge_card_reviews 的日志字段 */
export interface SrsScheduleReviewLogFields {
  rating: SrsRating;
  prev_state: SrsState;
  next_state: SrsState;
  prev_interval_days: number;
  next_interval_days: number;
  elapsed_days: number;
  prev_ease: number;
  next_ease: number;
  study_date: string;
  reviewed_at: string;
}

/** scheduleCard 完整返回结果 */
export interface SrsScheduleResult {
  next: SrsScheduleCardNextState;
  review: SrsScheduleReviewLogFields;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function roundTo2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clampInt(value: number, min: number, max: number): number {
  const safeMin = Math.min(min, max);
  return Math.min(max, Math.max(safeMin, Math.round(value)));
}

function parseYmdStrict(ymd: string): { year: number; month: number; day: number } {
  const match = YMD_RE.exec(ymd.trim());
  if (!match) {
    throw new Error(`Invalid YYYY-MM-DD date: ${ymd}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new Error(`Calendar date overflow: ${ymd}`);
  }
  return { year, month, day };
}

function toValidDate(input: Date | string): Date {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) {
    throw new Error(`Invalid date input: ${String(input)}`);
  }
  return d;
}

/**
 * 将 Date 或 ISO 时间戳按 Asia/Shanghai（UTC+8）归日，返回 YYYY-MM-DD。
 * 例如：2026-12-25T16:30:00Z -> 2026-12-26（北京时间次日 00:30）。
 */
export function ymdCst(input: Date | string = new Date()): string {
  const date = toValidDate(input);
  const shifted = new Date(date.getTime() + CST_OFFSET_MS);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/**
 * 基于 Asia/Shanghai（UTC+8）日历日期增减整天数，返回 YYYY-MM-DD。
 * 支持直接传入 YYYY-MM-DD 字符串或 Date 实例。
 */
export function addDaysCst(ymdOrDate: string | Date, days: number): string {
  const baseYmd = ymdOrDate instanceof Date ? ymdCst(ymdOrDate) : ymdOrDate;
  const { year, month, day } = parseYmdStrict(baseYmd);
  const utc = new Date(Date.UTC(year, month - 1, day + Math.trunc(days)));
  return `${utc.getUTCFullYear()}-${pad2(utc.getUTCMonth() + 1)}-${pad2(utc.getUTCDate())}`;
}

/**
 * 计算两个时间点（或 YYYY-MM-DD）在 Asia/Shanghai（UTC+8）日历下的自然日差值（to - from）。
 */
export function diffDaysCst(from: string | Date, to: string | Date): number {
  const fromYmd = from instanceof Date ? ymdCst(from) : YMD_RE.test(from.trim()) ? from.trim() : ymdCst(from);
  const toYmd = to instanceof Date ? ymdCst(to) : YMD_RE.test(to.trim()) ? to.trim() : ymdCst(to);
  const a = parseYmdStrict(fromYmd);
  const b = parseYmdStrict(toYmd);
  const aUtc = Date.UTC(a.year, a.month - 1, a.day);
  const bUtc = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((bUtc - aUtc) / MS_PER_DAY);
}

/**
 * 返回指定 UTC+8 日期当天零点（00:00:00.000+08:00）的 ISO 8601 字符串。
 */
export function cstMidnightIso(ymd: string): string {
  parseYmdStrict(ymd);
  return `${ymd.trim()}T00:00:00.000+08:00`;
}

/**
 * 将 ease_factor 钳制在应用层安全区间 [1.50, 2.80] 并保留两位小数。
 */
export function clampEase(value: number): number {
  const finite = Number.isFinite(value) ? value : SRS_DEFAULT_EASE;
  return roundTo2(Math.min(SRS_MAX_EASE, Math.max(SRS_MIN_EASE, finite)));
}

/**
 * 改良 SM-2 确定性调度纯函数：
 * 输入卡片当前状态、三档评分（again / hard / good）与当前时间 now，
 * 输出更新后的卡片调度字段 (next) 与本次复习日志字段 (review)。
 */
export function scheduleCard(
  card: SrsCardScheduleInput,
  rating: SrsRating,
  now: Date = new Date(),
  options?: SrsScheduleOptions
): SrsScheduleResult {
  const validNow = toValidDate(now);
  const maxInterval = Math.max(
    1,
    Math.min(365, Math.round(options?.maxIntervalDays ?? SRS_MAX_INTERVAL_DAYS))
  );
  const leechThreshold = Math.max(
    1,
    Math.round(options?.leechThreshold ?? SRS_LEECH_THRESHOLD)
  );

  const todayCst = ymdCst(validNow);
  const nowIso = validNow.toISOString();

  const prevState: SrsState = card.srs_state;
  const prevStep = Math.max(0, Math.trunc(card.learning_step || 0));
  const prevInterval = Math.max(0, Math.round(card.interval_days || 0));
  const prevReps = Math.max(0, Math.trunc(card.reps || 0));
  const prevLapses = Math.max(0, Math.trunc(card.lapses || 0));
  const prevEase = roundTo2(
    Number.isFinite(card.ease_factor) ? card.ease_factor : SRS_DEFAULT_EASE
  );

  // 计算距上次复习在 UTC+8 日历下的自然日差值（未复习过则为 0）
  let elapsedDays = 0;
  if (card.last_reviewed_at) {
    const parsedLast = new Date(card.last_reviewed_at);
    if (!Number.isNaN(parsedLast.getTime())) {
      elapsedDays = Math.max(0, diffDaysCst(parsedLast, validNow));
    }
  }

  let nextState: SrsState = prevState;
  let nextLearningStep = 0;
  let nextEase = clampEase(prevEase);
  let nextInterval = prevInterval;
  let nextReps = prevReps;
  let nextLapses = prevLapses;
  let nextDueDate = todayCst;
  let nextDueAt = nowIso;

  // ---------------------------------------------------------------------------
  // 分支 1：新卡 / 学习期 (new | learning)
  // ---------------------------------------------------------------------------
  if (prevState === 'new' || prevState === 'learning') {
    if (rating === 'again') {
      // 忘了：保持/进入学习期 step 0，10 分钟后当天回流，不扣 ease、不计 lapse
      nextState = 'learning';
      nextLearningStep = 0;
      nextEase = clampEase(prevEase);
      nextInterval = 0;
      nextReps = prevReps;
      nextLapses = prevLapses;
      const dueObj = new Date(validNow.getTime() + SRS_LEARNING_AGAIN_MINUTES * MS_PER_MINUTE);
      nextDueAt = dueObj.toISOString();
      nextDueDate = ymdCst(dueObj);
    } else if (rating === 'hard') {
      // 模糊：留在学习期 step 0，+12 小时（若跨零点则自然归次日），区间记为 1 天
      nextState = 'learning';
      nextLearningStep = 0;
      nextEase = clampEase(prevEase);
      nextInterval = 1;
      nextReps = prevReps;
      nextLapses = prevLapses;
      const dueObj = new Date(validNow.getTime() + SRS_LEARNING_HARD_HOURS * MS_PER_HOUR);
      nextDueAt = dueObj.toISOString();
      nextDueDate = ymdCst(dueObj);
    } else {
      // 记得 (good)：毕业进入 review
      // 首次新卡 (new & step=0) 或学习期毕业 -> 次日巩固 (1 天)；高步长新卡回退为 3 天
      nextState = 'review';
      nextLearningStep = 0;
      nextEase = clampEase(prevEase);
      nextLapses = prevLapses;
      if (prevState === 'new' && prevStep === 0) {
        nextReps = 1;
        nextInterval = 1;
      } else {
        nextReps = Math.max(prevReps + 1, 1);
        nextInterval = prevState === 'learning' ? 1 : 3;
      }
      nextInterval = clampInt(nextInterval, 1, maxInterval);
      nextDueDate = addDaysCst(todayCst, nextInterval);
      nextDueAt = cstMidnightIso(nextDueDate);
    }
  }
  // ---------------------------------------------------------------------------
  // 分支 2：复习期 (review)
  // ---------------------------------------------------------------------------
  else if (prevState === 'review') {
    if (rating === 'again') {
      // 忘了：降级重学 +10 分钟，lapses + 1，reps 归零，ease - 0.20（下限 1.50），
      // 保留 25% 恢复起点间隔（不彻底清零全部历史记忆）
      nextState = 'relearning';
      nextLearningStep = 0;
      nextLapses = prevLapses + 1;
      nextReps = 0;
      nextEase = clampEase(prevEase - 0.2);
      nextInterval = clampInt(Math.max(1, Math.round(prevInterval * 0.25)), 1, maxInterval);
      const dueObj = new Date(validNow.getTime() + SRS_LEARNING_AGAIN_MINUTES * MS_PER_MINUTE);
      nextDueAt = dueObj.toISOString();
      nextDueDate = ymdCst(dueObj);
    } else if (rating === 'hard') {
      // 模糊：温和降 ease (-0.10，钳 1.50 防 Ease Hell)，间隔微增 max(interval+1, round(interval*1.15)) 钳 [1, maxInterval]
      nextState = 'review';
      nextLearningStep = 0;
      nextLapses = prevLapses;
      nextReps = prevReps;
      nextEase = clampEase(prevEase - 0.1);
      const rawHardInterval = Math.max(prevInterval + 1, Math.round(prevInterval * 1.15));
      nextInterval = clampInt(rawHardInterval, 1, maxInterval);
      nextDueDate = addDaysCst(todayCst, nextInterval);
      nextDueAt = cstMidnightIso(nextDueDate);
    } else {
      // 记得 (good)：标准推进，逾期自适应 effectiveInterval = min(actualElapsed, round(interval * 1.5)) 且 >= 1
      nextState = 'review';
      nextLearningStep = 0;
      nextLapses = prevLapses;
      nextReps = prevReps + 1;
      nextEase = clampEase(prevEase + 0.05);

      if (nextReps === 1) {
        nextInterval = 1;
      } else if (nextReps === 2) {
        nextInterval = Math.min(3, maxInterval);
      } else {
        const actualElapsed = card.last_reviewed_at
          ? Math.max(1, elapsedDays)
          : Math.max(1, prevInterval);
        const overdueCap = Math.max(1, Math.round(prevInterval * 1.5));
        const effectiveInterval = Math.max(1, Math.min(actualElapsed, overdueCap));
        const rawGoodInterval = Math.round(effectiveInterval * nextEase);
        const minNextInterval = Math.min(prevInterval + 1, maxInterval);
        nextInterval = clampInt(rawGoodInterval, minNextInterval, maxInterval);
      }
      nextDueDate = addDaysCst(todayCst, nextInterval);
      nextDueAt = cstMidnightIso(nextDueDate);
    }
  }
  // ---------------------------------------------------------------------------
  // 分支 3：重学期 (relearning)
  // ---------------------------------------------------------------------------
  else {
    if (rating === 'again') {
      // 重学中再次忘记：继续 +10 分钟回流（不重复叠加 lapse 或二次扣 ease）
      nextState = 'relearning';
      nextLearningStep = 0;
      nextEase = clampEase(prevEase);
      nextInterval = clampInt(Math.max(1, prevInterval), 1, maxInterval);
      nextReps = 0;
      nextLapses = prevLapses;
      const dueObj = new Date(validNow.getTime() + SRS_LEARNING_AGAIN_MINUTES * MS_PER_MINUTE);
      nextDueAt = dueObj.toISOString();
      nextDueDate = ymdCst(dueObj);
    } else if (rating === 'hard') {
      // 重学模糊：次日进入 review，间隔重置为 1 天
      nextState = 'review';
      nextLearningStep = 0;
      nextEase = clampEase(prevEase);
      nextInterval = 1;
      nextReps = 1;
      nextLapses = prevLapses;
      nextDueDate = addDaysCst(todayCst, 1);
      nextDueAt = cstMidnightIso(nextDueDate);
    } else {
      // 重学记得：回归 review，采用进入重学时保留的恢复起点 max(1, interval_days) 天
      // 若恢复间隔 >= 3 天，将 reps 置为 2，保证下次 review 点 good 时走乘法推进而非回缩为 3 天
      nextState = 'review';
      nextLearningStep = 0;
      nextEase = clampEase(prevEase);
      nextInterval = clampInt(Math.max(1, prevInterval), 1, maxInterval);
      nextReps = nextInterval >= 3 ? 2 : 1;
      nextLapses = prevLapses;
      nextDueDate = addDaysCst(todayCst, nextInterval);
      nextDueAt = cstMidnightIso(nextDueDate);
    }
  }

  const nextIsLeech = nextLapses >= leechThreshold;

  return {
    next: {
      srs_state: nextState,
      learning_step: nextLearningStep,
      ease_factor: nextEase,
      interval_days: nextInterval,
      reps: nextReps,
      lapses: nextLapses,
      is_leech: nextIsLeech,
      due_date: nextDueDate,
      due_at: nextDueAt,
      last_reviewed_at: nowIso,
    },
    review: {
      rating,
      prev_state: prevState,
      next_state: nextState,
      prev_interval_days: prevInterval,
      next_interval_days: nextInterval,
      elapsed_days: elapsedDays,
      prev_ease: prevEase,
      next_ease: nextEase,
      study_date: todayCst,
      reviewed_at: nowIso,
    },
  };
}

/**
 * 一次性预估三档评分（again / hard / good）的调度结果，供翻卡界面底部按钮实时预览。
 */
export function previewAllRatings(
  card: SrsCardScheduleInput,
  now: Date = new Date(),
  options?: SrsScheduleOptions
): Record<SrsRating, SrsScheduleResult> {
  return {
    again: scheduleCard(card, 'again', now, options),
    hard: scheduleCard(card, 'hard', now, options),
    good: scheduleCard(card, 'good', now, options),
  };
}

/**
 * 实时记忆保持率估算公式：R(t) = 0.9^(t / max(1, interval_days))
 * 当 t = interval_days 时 R = 0.90；逾期越久 R 越低。结果保留 4 位小数并钳制在 [0, 1]。
 */
export function estimateRetention(elapsedDays: number, intervalDays: number): number {
  const safeElapsed = Math.max(0, Number.isFinite(elapsedDays) ? elapsedDays : 0);
  const safeInterval = Math.max(1, Number.isFinite(intervalDays) ? intervalDays : 1);
  const raw = Math.pow(0.9, safeElapsed / safeInterval);
  const clamped = Math.min(1, Math.max(0, raw));
  return Math.round(clamped * 10000) / 10000;
}

/**
 * 针对卡片对象直接估算当前时刻的记忆保持率 R(t) ∈ [0, 1]。
 * 未学习过的新卡（srs_state === 'new' 或无 last_reviewed_at）返回 0。
 */
export function estimateCardRetention(
  card: Pick<SrsCardScheduleInput, 'srs_state' | 'interval_days' | 'last_reviewed_at'>,
  now: Date = new Date()
): number {
  if (card.srs_state === 'new' || !card.last_reviewed_at) {
    return 0;
  }
  const validNow = toValidDate(now);
  const last = new Date(card.last_reviewed_at);
  if (Number.isNaN(last.getTime())) {
    return 0;
  }
  const elapsedExactDays = Math.max(0, (validNow.getTime() - last.getTime()) / MS_PER_DAY);
  return estimateRetention(elapsedExactDays, card.interval_days);
}

/**
 * 将调度结果格式化为中文按钮预览标签（如「10分钟后」「12小时后」「1天后」「6天后」）。
 */
export function formatIntervalLabel(
  next: Pick<SrsScheduleCardNextState, 'srs_state' | 'interval_days' | 'due_at'>,
  now: Date = new Date()
): string {
  if (next.srs_state === 'learning' || next.srs_state === 'relearning') {
    const diffMs = Math.max(0, new Date(next.due_at).getTime() - toValidDate(now).getTime());
    const diffMin = Math.round(diffMs / MS_PER_MINUTE);
    if (diffMin < 60) {
      return `${Math.max(1, diffMin)}分钟后`;
    }
    const diffHours = Math.round(diffMs / MS_PER_HOUR);
    if (diffHours < 24) {
      return `${diffHours}小时后`;
    }
  }
  const days = Math.max(1, Math.round(next.interval_days));
  return `${days}天后`;
}
