import { getAdminSupabase } from './supabase.ts';
import { getChinaTodayDate } from './reviewScheduler.ts';
import {
  recomputeAndPersistSchedule,
  safeEnqueueReviewSchedule,
  syncCompletedScheduleToWrongQuestion,
} from './studyRoutes.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface SourceWrongMeta {
  id: string;
  knowledgePoint?: string;
}

export interface VariantScheduleSyncResult {
  scheduleId: string;
  sourceType: 'wrong_question' | 'weak_point';
  matchedBy: 'source_wrong_question_id' | 'exam_single_source' | 'knowledge_point';
  practiceMode: 'variant' | 'original';
  rating: 'good' | 'hard' | 'again';
  nextDueDate: string;
  intervalDays: number;
  masteryLabel: string;
  overallMastery: number;
  status: string;
  syncedToMastered: boolean;
  idempotent: boolean;
}

/**
 * 探测 Supabase / PostgREST 错误是否为 GAP-03 增量列尚未迁移导致，便于平滑降级不阻塞主流程
 */
export function isMissingSourceWrongColumnError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const obj = err as { code?: unknown; message?: unknown; details?: unknown };
  const code = typeof obj.code === 'string' ? obj.code : '';
  const msg = `${typeof obj.message === 'string' ? obj.message : ''} ${
    typeof obj.details === 'string' ? obj.details : ''
  }`.toLowerCase();

  const mentionsCol =
    msg.includes('source_wrong_question_id') || msg.includes('source_wrong_question_ids');
  if (!mentionsCol) return false;

  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('does not exist') ||
    msg.includes('could not find') ||
    msg.includes('schema cache')
  );
}

function normalizeKnowledgePoint(raw: string | null | undefined): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * 为变式卷单题解析其对应的源错题 ID：
 * 1. 优先采用 AI 返回的 1-based source_wrong_index；
 * 2. 若本卷仅关联 1 道源错题，直接无歧义绑定；
 * 3. 若多道源错题但未给出合法索引，尝试按考点精确/包含唯一匹配；
 * 4. 无法确定时返回 null（批改阶段再按考点兜底匹配活跃复习调度，避免错误归因）。
 */
export function resolveQuestionSourceWrongId(params: {
  sourceWrongQuestionIds: string[];
  sourceWrongIndex?: unknown;
  knowledgePoint?: string;
  sourceWrongMeta?: SourceWrongMeta[];
}): string | null {
  const validIds = (params.sourceWrongQuestionIds || []).filter((id) =>
    UUID_REGEX.test(String(id || '').trim())
  );
  if (validIds.length === 0) return null;

  const rawIdx = Number(params.sourceWrongIndex);
  if (Number.isInteger(rawIdx) && rawIdx >= 1 && rawIdx <= validIds.length) {
    return validIds[rawIdx - 1];
  }

  if (validIds.length === 1) {
    return validIds[0];
  }

  const targetKp = normalizeKnowledgePoint(params.knowledgePoint);
  if (targetKp && Array.isArray(params.sourceWrongMeta) && params.sourceWrongMeta.length > 0) {
    const validSet = new Set(validIds);
    const exactMatches = params.sourceWrongMeta.filter(
      (m) => validSet.has(m.id) && normalizeKnowledgePoint(m.knowledgePoint) === targetKp
    );
    if (exactMatches.length === 1) {
      return exactMatches[0].id;
    }

    const fuzzyMatches = params.sourceWrongMeta.filter((m) => {
      if (!validSet.has(m.id)) return false;
      const mkp = normalizeKnowledgePoint(m.knowledgePoint);
      return Boolean(mkp && (mkp.includes(targetKp) || targetKp.includes(mkp)));
    });
    if (fuzzyMatches.length === 1) {
      return fuzzyMatches[0].id;
    }
  }

  return null;
}

/**
 * 与 server/reviewScheduler.ts 保持严格一致的客观得分分类：
 * - >= 80%：good（独立客观通过，推进 1→3→7→14→30 阶梯）
 * - 60%~79%：hard（临界/部分掌握，停留或回退一阶）
 * - < 60%：again（失败，重置间隔为 1 天）
 */
export function classifyVariantGradingOutcome(
  score: number,
  maxScore: number
): {
  ratio: number;
  rating: 'good' | 'hard' | 'again';
  isCorrect: boolean;
} {
  const safeMax = Number.isFinite(maxScore) && maxScore > 0 ? maxScore : 10;
  const safeScore = Number.isFinite(score) ? Math.max(0, Math.min(safeMax, score)) : 0;
  const ratio = Math.round((safeScore / safeMax) * 10000) / 10000;

  if (ratio >= 0.8) {
    return { ratio, rating: 'good', isCorrect: true };
  }
  if (ratio >= 0.6) {
    return { ratio, rating: 'hard', isCorrect: true };
  }
  return { ratio, rating: 'again', isCorrect: false };
}

export function resolveVariantPracticeMode(
  examMode?: string | null,
  examTitle?: string | null
): 'variant' | 'original' {
  if (examMode === '错题回顾' && String(examTitle || '').includes('原题重做')) {
    return 'original';
  }
  return 'variant';
}

export function isVariantOrReviewExamMode(
  examMode?: string | null,
  questionSourceWrongId?: string | null,
  examSourceWrongIds?: string[] | null
): boolean {
  if (questionSourceWrongId && UUID_REGEX.test(questionSourceWrongId.trim())) {
    return true;
  }
  if (examMode === '错题重练') {
    return true;
  }
  if (examMode === '错题回顾') {
    return !examSourceWrongIds || examSourceWrongIds.length > 0;
  }
  return false;
}

/**
 * 1 分钟窗口内同题同分的幂等键：防止手抖双击重复记账，同时允许间隔后重做重批再次记录
 */
export function buildVariantClientAttemptId(
  questionId: string,
  score: number,
  maxScore: number,
  nowMs = Date.now()
): string {
  const minuteBucket = Math.floor(nowMs / 60_000);
  const s = Math.round(score * 100);
  const m = Math.round(maxScore * 100);
  return `variant_${questionId}_${s}_${m}_${minuteBucket}`.slice(0, 128);
}

interface TargetScheduleMatch {
  id: string;
  sourceType: 'wrong_question' | 'weak_point';
  matchedBy: 'source_wrong_question_id' | 'exam_single_source' | 'knowledge_point';
}

async function findTargetReviewSchedule(params: {
  admin: ReturnType<typeof getAdminSupabase>;
  userId: string;
  subject: string;
  knowledgePoint: string;
  questionSourceWrongId?: string | null;
  examSourceWrongIds?: string[] | null;
}): Promise<TargetScheduleMatch | null> {
  const { admin, userId, subject, knowledgePoint } = params;

  const tryFindByWrongId = async (
    wrongId: string,
    matchedBy: 'source_wrong_question_id' | 'exam_single_source'
  ): Promise<TargetScheduleMatch | null> => {
    const cleanId = wrongId.trim();
    if (!UUID_REGEX.test(cleanId)) return null;

    const queryExisting = async () => {
      const { data, error } = await admin
        .from('review_schedule')
        .select('id, source_type, status')
        .eq('user_id', userId)
        .eq('wrong_question_id', cleanId)
        .in('status', ['active', 'paused'])
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error || !data?.id) return null;
      return {
        id: String(data.id),
        sourceType: (data.source_type === 'weak_point' ? 'weak_point' : 'wrong_question') as
          | 'wrong_question'
          | 'weak_point',
        matchedBy,
      };
    };

    const existing = await queryExisting();
    if (existing) return existing;

    // 若源错题尚未入队（历史存量错题），自动幂等入队后再查一次
    await safeEnqueueReviewSchedule({
      userId,
      sourceType: 'wrong_question',
      sourceId: cleanId,
    });
    return queryExisting();
  };

  // 1. 最高优先级：题目级精准绑定 source_wrong_question_id
  if (params.questionSourceWrongId) {
    const hit = await tryFindByWrongId(params.questionSourceWrongId, 'source_wrong_question_id');
    if (hit) return hit;
  }

  // 2. 次优先级：整卷仅来自 1 道源错题
  const examSrcIds = Array.isArray(params.examSourceWrongIds)
    ? params.examSourceWrongIds.filter((id) => UUID_REGEX.test(String(id || '').trim()))
    : [];
  if (examSrcIds.length === 1) {
    const hit = await tryFindByWrongId(examSrcIds[0], 'exam_single_source');
    if (hit) return hit;
  }

  // 3. 兜底匹配：按同科目 + 考点匹配活跃复习调度（兼容迁移前历史变式卷与多错题未显式绑定的题）
  const targetKp = normalizeKnowledgePoint(knowledgePoint);
  if (!targetKp) return null;

  const { data: candidates, error: candErr } = await admin
    .from('review_schedule')
    .select('id, source_type, knowledge_point, due_date')
    .eq('user_id', userId)
    .eq('subject', subject)
    .eq('status', 'active')
    .order('due_date', { ascending: true })
    .limit(60);

  if (candErr || !Array.isArray(candidates) || candidates.length === 0) {
    return null;
  }

  const pickBest = (
    rows: Array<{ id: string; source_type: string; knowledge_point: string }>
  ): TargetScheduleMatch | null => {
    if (rows.length === 0) return null;
    const wrongFirst = rows.find((r) => r.source_type === 'wrong_question') || rows[0];
    return {
      id: String(wrongFirst.id),
      sourceType: wrongFirst.source_type === 'weak_point' ? 'weak_point' : 'wrong_question',
      matchedBy: 'knowledge_point',
    };
  };

  const exact = candidates.filter(
    (c) => normalizeKnowledgePoint(c.knowledge_point) === targetKp
  );
  if (exact.length > 0) return pickBest(exact);

  const fuzzy = candidates.filter((c) => {
    const ckp = normalizeKnowledgePoint(c.knowledge_point);
    return Boolean(ckp && (ckp.includes(targetKp) || targetKp.includes(ckp)));
  });
  return pickBest(fuzzy);
}

/**
 * GAP-03 变式卷/错题回顾批改完成后自动回写复习调度（非阻塞，异常仅警告不阻断批改响应）
 */
export async function syncVariantGradingToReviewSchedule(params: {
  userId: string;
  questionId: string;
  examMode?: string | null;
  examTitle?: string | null;
  subject: string;
  knowledgePoint: string;
  score: number;
  maxScore: number;
  questionSourceWrongId?: string | null;
  examSourceWrongIds?: string[] | null;
  errorReason?: string;
}): Promise<VariantScheduleSyncResult | null> {
  if (
    !isVariantOrReviewExamMode(
      params.examMode,
      params.questionSourceWrongId,
      params.examSourceWrongIds
    )
  ) {
    return null;
  }

  try {
    const admin = getAdminSupabase();
    const target = await findTargetReviewSchedule({
      admin,
      userId: params.userId,
      subject: params.subject,
      knowledgePoint: params.knowledgePoint,
      questionSourceWrongId: params.questionSourceWrongId,
      examSourceWrongIds: params.examSourceWrongIds,
    });

    if (!target) return null;

    const outcome = classifyVariantGradingOutcome(params.score, params.maxScore);
    const practiceMode = resolveVariantPracticeMode(params.examMode, params.examTitle);
    const clientAttemptId = buildVariantClientAttemptId(
      params.questionId,
      params.score,
      params.maxScore
    );
    const note = [
      practiceMode === 'original' ? '[错题回顾批改回写]' : '[变式卷批改回写]',
      `得分 ${params.score}/${params.maxScore}`,
      params.errorReason && params.errorReason !== '答题完整'
        ? `归因：${params.errorReason}`
        : '采分达标',
    ]
      .join(' · ')
      .slice(0, 1000);

    const { data, error } = await admin.rpc('stepwise_v2_submit_review_attempt', {
      p_user_id: params.userId,
      p_schedule_id: target.id,
      p_session_id: null,
      p_practice_mode: practiceMode,
      p_outcome: 'completed',
      p_rating: outcome.rating,
      p_is_correct: outcome.isCorrect,
      p_objective_verified: true,
      p_objective_score: params.score,
      p_objective_max_score: params.maxScore,
      p_duration_seconds: 0,
      p_client_attempt_id: clientAttemptId,
      p_note: note,
      p_study_date: getChinaTodayDate(),
    });

    if (error) {
      const msg = (error.message || '').toLowerCase();
      if (
        !msg.includes('stepwise_v2_submit_review_attempt') &&
        !msg.includes('review_schedule') &&
        !msg.includes('review_attempts')
      ) {
        console.warn('[variantWriteback] submit_review_attempt warning:', error.message);
      }
      return null;
    }

    const isIdempotent = Boolean(data?.idempotent);
    let nextSchedule: Record<string, unknown> | null =
      (data?.schedule as Record<string, unknown> | null) || null;

    if (!isIdempotent) {
      const recomputed = await recomputeAndPersistSchedule(admin, params.userId, target.id);
      if (recomputed) {
        nextSchedule = recomputed;
      }
    }

    const syncedToMastered = await syncCompletedScheduleToWrongQuestion(
      admin,
      params.userId,
      nextSchedule,
      '[variantWriteback]'
    );

    return {
      scheduleId: target.id,
      sourceType: target.sourceType,
      matchedBy: target.matchedBy,
      practiceMode,
      rating: outcome.rating,
      nextDueDate: String(nextSchedule?.due_date || ''),
      intervalDays: Number(nextSchedule?.interval_days) || 1,
      masteryLabel: String(nextSchedule?.mastery_label || 'insufficient_data'),
      overallMastery: Number(nextSchedule?.overall_mastery) || 0,
      status: String(nextSchedule?.status || 'active'),
      syncedToMastered,
      idempotent: isIdempotent,
    };
  } catch (err) {
    console.warn(
      '[variantWriteback] non-blocking sync error:',
      err instanceof Error ? err.message : String(err)
    );
    return null;
  }
}
