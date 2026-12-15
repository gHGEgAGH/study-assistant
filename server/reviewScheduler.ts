/**
 * Stepwise 2.0 确定性间隔调度与掌握度计算模块（纯函数，无数据库/AI 副作用）
 *
 * 核心规则：
 * 1. 首次出错当天订正（初始 step_index = 0, interval_days = 1, due_date = 当天）；
 * 2. 后续连续独立且客观答对，按 1 → 3 → 7 → 14 → 30 天递增；
 * 3. 需明显提示才能完成（rating = 'hard' 或客观分数在 60%~79%）时，停留在当前或小幅回退间隔，不盲目延长；
 * 4. 仍不会或客观答错（rating = 'again' / is_correct = false / 客观分数 < 60%）时，重置间隔为 1 天并累计 repeat_error_count；
 * 5. 严禁仅凭一次答对或纯主观自评直接判为完全掌握（mastered / completed）；
 * 6. 所有日期均按 Asia/Shanghai（UTC+8）与 ISO 8601 标准进行确定性计算。
 */

export const REVIEW_INTERVAL_LADDER = [1, 3, 7, 14, 30] as const;

export type SchedulerPracticeMode = 'original' | 'variant' | 'recall';
export type SchedulerAttemptOutcome = 'completed' | 'skipped';
export type SchedulerRating = 'again' | 'hard' | 'good' | 'easy' | 'skipped';
export type SchedulerScheduleStatus = 'active' | 'paused' | 'completed' | 'archived';
export type SchedulerMasteryLabel =
  | 'insufficient_data'
  | 'not_mastered'
  | 'unstable'
  | 'fragile_application'
  | 'mastered';

export interface SchedulerAttemptInput {
  id: string;
  attempt_kind: 'attempt' | 'correction';
  correction_of_attempt_id?: string | null;
  practice_mode: SchedulerPracticeMode;
  outcome: SchedulerAttemptOutcome;
  rating: SchedulerRating;
  is_correct: boolean | null;
  objective_verified: boolean;
  objective_score: number | null;
  objective_max_score: number | null;
  study_date: string;
  answered_at: string;
  created_at: string;
}

export interface ScheduleEpochSeed {
  status: SchedulerScheduleStatus;
  schedule_epoch_at: string;
}

export interface ComputedScheduleState {
  step_index: number;
  interval_days: number;
  due_date: string;
  next_review_at_iso: string;
  consecutive_correct: number;
  repeat_error_count: number;
  last_reviewed_at: string | null;
  status: SchedulerScheduleStatus;
  understanding_score: number;
  application_score: number;
  stability_score: number;
  overall_mastery: number;
  mastery_label: SchedulerMasteryLabel;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function getChinaTodayDate(now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(now);
}

export function toChinaIsoDate(timestampIso: string): string {
  const parsed = new Date(timestampIso);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid ISO timestamp: ${timestampIso}`);
  }
  return getChinaTodayDate(parsed);
}

export function addDaysIsoDate(isoDate: string, days: number): string {
  const match = DATE_RE.exec(isoDate.trim());
  if (!match) {
    throw new Error(`Invalid ISO date (expected YYYY-MM-DD): ${isoDate}`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    throw new Error(`Calendar date overflow: ${isoDate}`);
  }
  utc.setUTCDate(utc.getUTCDate() + Math.trunc(days));
  return utc.toISOString().slice(0, 10);
}

export function toChinaMidnightIso8601(isoDate: string): string {
  // Validate date string
  addDaysIsoDate(isoDate, 0);
  return `${isoDate}T00:00:00.000+08:00`;
}

export function normalizeObjectiveResult(attempt: {
  outcome: SchedulerAttemptOutcome;
  rating: SchedulerRating;
  is_correct: boolean | null;
  objective_verified: boolean;
  objective_score: number | null;
  objective_max_score: number | null;
}): {
  quality: number;
  isObjectivePass: boolean;
  classification: 'skipped' | 'failed' | 'assisted' | 'subjective_pass' | 'objective_pass';
} {
  if (attempt.outcome === 'skipped' || attempt.rating === 'skipped') {
    return { quality: 0, isObjectivePass: false, classification: 'skipped' };
  }

  let quality = attempt.is_correct ? 1 : 0;
  let objRatio: number | null = null;

  if (attempt.objective_verified) {
    const score = Number(attempt.objective_score);
    const maxScore = Number(attempt.objective_max_score);
    if (!Number.isFinite(score) || !Number.isFinite(maxScore) || maxScore <= 0) {
      return { quality: 0, isObjectivePass: false, classification: 'failed' };
    }
    objRatio = Math.min(1, Math.max(0, score / maxScore));
    quality = objRatio;
  }

  // 1. 客观答错（< 60%）或自评仍然不会 / is_correct === false → 判为失败，重置间隔为 1 天
  if (
    attempt.rating === 'again' ||
    attempt.is_correct === false ||
    (objRatio !== null && objRatio < 0.6)
  ) {
    return { quality, isObjectivePass: false, classification: 'failed' };
  }

  // 2. 需明显提示才能完成（hard）或客观得分处于临界区间（60% ~ 79%）→ 停留/小幅回退，不延长间隔
  if (attempt.rating === 'hard' || (objRatio !== null && objRatio < 0.8)) {
    return { quality, isObjectivePass: false, classification: 'assisted' };
  }

  // 3. 独立且客观验证达标（>= 80%）才可推进 1 → 3 → 7 → 14 → 30 间隔阶梯
  if (attempt.objective_verified && objRatio !== null && objRatio >= 0.8) {
    return { quality, isObjectivePass: true, classification: 'objective_pass' };
  }

  // 4. 仅主观自评（未经过客观验收）→ 不得推进 3→7→14→30 长周期，也不得判为已掌握
  return { quality, isObjectivePass: false, classification: 'subjective_pass' };
}

/**
 * 对同一原始作答（及其后续纠错 correction）进行去重归并：
 * 保留时间最晚一条作为有效作答状态，但沿用原作答的 study_date 与 answered_at。
 */
export function resolveEffectiveAttempts(attempts: SchedulerAttemptInput[]) {
  const byId = new Map<string, SchedulerAttemptInput>();
  for (const a of attempts) {
    byId.set(a.id, a);
  }

  const latestByGroup = new Map<
    string,
    {
      attempt: SchedulerAttemptInput;
      effStudyDate: string;
      effAnsweredAt: string;
    }
  >();

  for (const a of attempts) {
    const groupKey = a.correction_of_attempt_id || a.id;
    const parent = a.correction_of_attempt_id ? byId.get(a.correction_of_attempt_id) : undefined;
    const effStudyDate = (parent?.study_date || a.study_date).slice(0, 10);
    const effAnsweredAt = parent?.answered_at || a.answered_at;

    const existing = latestByGroup.get(groupKey);
    if (!existing) {
      latestByGroup.set(groupKey, { attempt: a, effStudyDate, effAnsweredAt });
      continue;
    }

    const prevCreated = new Date(existing.attempt.created_at).getTime();
    const nextCreated = new Date(a.created_at).getTime();
    if (
      nextCreated > prevCreated ||
      (nextCreated === prevCreated && a.id > existing.attempt.id)
    ) {
      latestByGroup.set(groupKey, { attempt: a, effStudyDate, effAnsweredAt });
    }
  }

  return Array.from(latestByGroup.values()).sort((a, b) => {
    const tA = new Date(a.effAnsweredAt).getTime();
    const tB = new Date(b.effAnsweredAt).getTime();
    if (tA !== tB) return tA - tB;
    return a.attempt.id.localeCompare(b.attempt.id);
  });
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * 确定性重算一条复习调度记录的当前状态与下次复习日期。
 */
export function recomputeScheduleState(
  seed: ScheduleEpochSeed,
  attempts: SchedulerAttemptInput[],
  now: Date = new Date()
): ComputedScheduleState {
  const epochMs = new Date(seed.schedule_epoch_at).getTime();
  let dueDate = toChinaIsoDate(seed.schedule_epoch_at);
  let status: SchedulerScheduleStatus =
    seed.status === 'paused' || seed.status === 'archived' ? seed.status : 'active';

  let stepIndex = 0;
  let intervalDays: number = REVIEW_INTERVAL_LADDER[0];
  let consecutiveCorrect = 0;
  let objectivePassCountInEpoch = 0;
  let repeatErrorCount = 0;
  let lastReviewedAt: string | null = null;

  let uNum = 0;
  let uDen = 0;
  let aNum = 0;
  let aDen = 0;
  let sNum = 0;
  let sDen = 0;

  let completedCount = 0;
  let objectiveVerifiedPassCount = 0;
  const distinctCompletedDates = new Set<string>();
  let minCompletedMs: number | null = null;
  let maxCompletedMs: number | null = null;

  const effectiveAttempts = resolveEffectiveAttempts(attempts);

  for (const entry of effectiveAttempts) {
    const rec = entry.attempt;
    const effMs = new Date(entry.effAnsweredAt).getTime();
    const normalized = normalizeObjectiveResult(rec);

    if (rec.outcome === 'completed') {
      completedCount += 1;
      distinctCompletedDates.add(entry.effStudyDate);

      if (!lastReviewedAt || effMs > new Date(lastReviewedAt).getTime()) {
        lastReviewedAt = entry.effAnsweredAt;
      }
      if (minCompletedMs === null || effMs < minCompletedMs) minCompletedMs = effMs;
      if (maxCompletedMs === null || effMs > maxCompletedMs) maxCompletedMs = effMs;

      if (normalized.classification === 'failed') {
        repeatErrorCount += 1;
      }
      if (normalized.isObjectivePass) {
        objectiveVerifiedPassCount += 1;
      }

      const ageDays = Math.max(0, (now.getTime() - effMs) / 86_400_000);
      const wu = Math.exp((-Math.LN2 * ageDays) / 21);
      const wa = Math.exp((-Math.LN2 * ageDays) / 14);
      const ws = Math.exp((-Math.LN2 * ageDays) / 28);

      // 纯主观未验证记录在能力分中封顶 70 分，避免主观自评虚高直接判掌握
      const effectiveScore = rec.objective_verified
        ? normalized.quality * 100
        : Math.min(70, normalized.quality * 100);

      if (rec.practice_mode === 'original' || rec.practice_mode === 'recall') {
        uNum += wu * effectiveScore;
        uDen += wu;
      }
      if (rec.practice_mode === 'variant') {
        aNum += wa * effectiveScore;
        aDen += wa;
      }
      sNum += ws * effectiveScore;
      sDen += ws;
    }

    // 仅当前复习周期（>= schedule_epoch_at）推进间隔与到期日期
    if (effMs >= epochMs) {
      if (normalized.classification === 'skipped') {
        intervalDays = 1;
        dueDate = addDaysIsoDate(entry.effStudyDate, 1);
      } else if (normalized.classification === 'failed') {
        stepIndex = 0;
        intervalDays = REVIEW_INTERVAL_LADDER[0]; // 1 天
        consecutiveCorrect = 0;
        objectivePassCountInEpoch = 0;
        dueDate = addDaysIsoDate(entry.effStudyDate, 1);
      } else if (normalized.classification === 'assisted') {
        // 有提示才能完成：停留在当前或小幅回退一步，严禁延长间隔
        stepIndex = Math.max(0, stepIndex - 1);
        intervalDays = REVIEW_INTERVAL_LADDER[stepIndex];
        consecutiveCorrect = 0;
        objectivePassCountInEpoch = Math.min(objectivePassCountInEpoch, stepIndex);
        dueDate = addDaysIsoDate(entry.effStudyDate, intervalDays);
      } else if (normalized.classification === 'subjective_pass') {
        // 纯主观自评（未做客观校验）：不允许推进 1→3→7→14→30 长周期，保持 1 天复查
        stepIndex = 0;
        intervalDays = REVIEW_INTERVAL_LADDER[0];
        dueDate = addDaysIsoDate(entry.effStudyDate, 1);
      } else {
        // 独立且客观答对：严格按 1 → 3 → 7 → 14 → 30 递增
        consecutiveCorrect += 1;
        objectivePassCountInEpoch += 1;
        stepIndex = Math.min(
          REVIEW_INTERVAL_LADDER.length - 1,
          Math.max(0, objectivePassCountInEpoch - 1)
        );
        intervalDays = REVIEW_INTERVAL_LADDER[stepIndex];
        dueDate = addDaysIsoDate(entry.effStudyDate, intervalDays);
      }
    }
  }

  const uScore = uDen > 0 ? round2(uNum / uDen) : 0;
  const aScore = aDen > 0 ? round2(aNum / aDen) : uScore;
  const sScore = sDen > 0 ? round2(sNum / sDen) : 0;
  const overallMastery = round2(0.35 * uScore + 0.35 * aScore + 0.30 * sScore);

  const spanDays =
    minCompletedMs !== null && maxCompletedMs !== null
      ? (maxCompletedMs - minCompletedMs) / 86_400_000
      : 0;

  // 严禁仅凭一次答对或纯主观自评直接判为完全掌握
  let masteryLabel: SchedulerMasteryLabel = 'insufficient_data';
  if (
    completedCount < 3 ||
    distinctCompletedDates.size < 2 ||
    spanDays < 1 ||
    objectiveVerifiedPassCount < 2
  ) {
    masteryLabel =
      completedCount >= 1 && repeatErrorCount > 0 && objectiveVerifiedPassCount === 0
        ? 'not_mastered'
        : 'insufficient_data';
  } else if (overallMastery >= 80 && sScore >= 70 && aScore >= 70) {
    masteryLabel = 'mastered';
  } else if (uScore >= 70 && aScore < 60) {
    masteryLabel = 'fragile_application';
  } else if (overallMastery >= 55) {
    masteryLabel = 'unstable';
  } else {
    masteryLabel = 'not_mastered';
  }

  // 仅当达到最高阶梯（30 天）且真正达到 mastered 标准时，才将 active 自动结业为 completed
  if (
    status === 'active' &&
    stepIndex >= REVIEW_INTERVAL_LADDER.length - 1 &&
    masteryLabel === 'mastered'
  ) {
    status = 'completed';
  }

  return {
    step_index: stepIndex,
    interval_days: intervalDays,
    due_date: dueDate,
    next_review_at_iso: toChinaMidnightIso8601(dueDate),
    consecutive_correct: consecutiveCorrect,
    repeat_error_count: repeatErrorCount,
    last_reviewed_at: lastReviewedAt,
    status,
    understanding_score: uScore,
    application_score: aScore,
    stability_score: sScore,
    overall_mastery: overallMastery,
    mastery_label: masteryLabel,
  };
}
