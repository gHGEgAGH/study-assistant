import type { Express, RequestHandler, Response } from 'express';
import { getAdminSupabase, requireAuth, AuthenticatedRequest } from './supabase.ts';
import { normalizeSubjectName } from '../src/lib/subjects.ts';
import {
  generateJson,
  generateJsonWithVision,
  getLlmCapabilities,
  ProviderChoice,
} from './llm.ts';
import {
  recomputeScheduleState,
  toChinaMidnightIso8601,
  type SchedulerAttemptInput,
} from './reviewScheduler.ts';
import {
  buildUserDeterministicAnalytics,
  buildUserSyllabusHeatmap,
  evaluateExamGoalGap,
  generateStudyQualityAiReport,
  loadUserExamGoalConfig,
  safePersistStudyReport,
  saveUserExamGoalConfig,
} from './studyAgent.ts';
import {
  buildGoalGapReportRecord,
  buildQualityWeeklyReportRecord,
  normalizeStudyReportRow,
} from './batch5Helpers.ts';
import {
  aggregateSrsToday,
  buildDailyReviewSrsPromptSection,
  computeSrsTaskMinutes,
  countSrsCardsDueOnDate,
  type SrsOverviewCardRowInput,
  type SrsTodayReviewRowInput,
} from '../src/lib/srsPhase3.ts';
import type { SrsDailySummary } from '../src/types.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const ALLOWED_VERIFY_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);
const MAX_VERIFY_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB

interface VerifyAnswerLlmOutput {
  objective_score?: number;
  is_correct?: boolean;
  feedback?: string;
}

/**
 * 校验并标准化客观核验上传的手写作答图片（兼容纯 base64 与 Data URL）。
 */
function parseVerifyImagePayload(
  rawBase64: unknown,
  rawMimeType: unknown
):
  | { ok: true; image: { base64Data: string; mimeType: string } | null }
  | { ok: false; status: number; error: string } {
  if (rawBase64 === undefined || rawBase64 === null || rawBase64 === '') {
    return { ok: true, image: null };
  }
  if (typeof rawBase64 !== 'string') {
    return { ok: false, status: 400, error: '手写作答图片格式无效。' };
  }

  let trimmed = rawBase64.trim();
  if (!trimmed) {
    return { ok: true, image: null };
  }

  let dataUrlMime = '';
  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(/^data:([^;,]+);base64,([\s\S]*)$/i);
    if (!match) {
      return {
        ok: false,
        status: 400,
        error: '作答图片 Data URL 格式无效，仅支持 base64 编码图片。',
      };
    }
    dataUrlMime = match[1].trim().toLowerCase();
    trimmed = match[2].trim();
  }

  const paramMime =
    typeof rawMimeType === 'string'
      ? rawMimeType.split(';')[0].trim().toLowerCase()
      : '';
  const resolvedMime = dataUrlMime || paramMime || 'image/jpeg';

  if (!ALLOWED_VERIFY_IMAGE_MIMES.has(resolvedMime)) {
    return {
      ok: false,
      status: 400,
      error: `不支持的作答图片格式（${resolvedMime}），仅允许 png / jpeg / webp / gif。`,
    };
  }

  const cleanBase64 = trimmed.replace(/\s+/g, '');
  if (!cleanBase64) {
    return { ok: false, status: 400, error: '作答图片内容为空。' };
  }
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleanBase64) || cleanBase64.length % 4 === 1) {
    return { ok: false, status: 400, error: '作答图片 base64 编码格式无效。' };
  }

  let padding = 0;
  if (cleanBase64.endsWith('==')) padding = 2;
  else if (cleanBase64.endsWith('=')) padding = 1;
  const decodedBytes = Math.max(0, Math.floor((cleanBase64.length * 3) / 4) - padding);
  if (decodedBytes > MAX_VERIFY_IMAGE_BYTES) {
    return {
      ok: false,
      status: 413,
      error: '作答图片体积超过上限（最大 10MB），请压缩或裁切后再提交。',
    };
  }

  return {
    ok: true,
    image: {
      base64Data: cleanBase64,
      mimeType: resolvedMime === 'image/jpg' ? 'image/jpeg' : resolvedMime,
    },
  };
}

/**
 * 复用客观核验评分结果规整与区间钳制逻辑（文本核验与拍照手写核验共用）。
 */
function normalizeVerifyAnswerResult(
  data: VerifyAnswerLlmOutput | undefined,
  maxScore: number,
  usedProvider: string
) {
  const rawScore = Number(data?.objective_score);
  const clampedScore = Number.isFinite(rawScore)
    ? Math.round(Math.max(0, Math.min(maxScore, rawScore)) * 10) / 10
    : data?.is_correct
    ? maxScore
    : 0;
  const isCorrect =
    typeof data?.is_correct === 'boolean'
      ? data.is_correct && clampedScore / maxScore >= 0.6
      : clampedScore / maxScore >= 0.8;

  return {
    objective_score: clampedScore,
    objective_max_score: maxScore,
    is_correct: isCorrect,
    feedback:
      String(data?.feedback || '').trim() ||
      (isCorrect ? '客观作答核验通过。' : '核心步骤或结论存在偏差，建议重新巩固。'),
    usedProvider,
  };
}

const STUDY_TABLES = [
  'study_plans',
  'review_schedule',
  'study_tasks',
  'study_sessions',
  'daily_reviews',
  'review_attempts',
] as const;

function getChinaTodayDate(): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date());
}

function isValidDateStr(val: unknown): val is string {
  if (typeof val !== 'string' || !DATE_REGEX.test(val.trim())) return false;
  const d = new Date(`${val.trim()}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === val.trim();
}

function getChinaDayUtcRange(dateStr: string): { startIso: string; endIso: string } {
  const start = new Date(`${dateStr}T00:00:00+08:00`);
  const end = new Date(`${dateStr}T23:59:59.999+08:00`);
  return {
    startIso: start.toISOString(),
    endIso: end.toISOString(),
  };
}

function addDaysToDateStr(dateStr: string, offsetDays: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

function isMissingStudyTableError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  if (err.code === '42P01' || err.code === 'PGRST205' || err.code === 'PGRST202') return true;
  const lower = (err.message || '').toLowerCase();
  return (
    STUDY_TABLES.some((t) => lower.includes(t)) &&
    (lower.includes('does not exist') || lower.includes('could not find'))
  );
}

function handleStudyError(res: Response, err: unknown, fallbackMsg: string): void {
  const pgErr = err as { code?: string; message?: string } | null;
  const code = pgErr?.code || '';
  const msg = pgErr?.message || (err instanceof Error ? err.message : fallbackMsg);

  if (isMissingStudyTableError(pgErr)) {
    res.status(503).json({
      error:
        '学习中心数据表（Stepwise 2.0）尚未初始化，请到 Supabase SQL Editor 执行最新版 supabase_schema.sql 增量部分。',
      studyCenterReady: false,
    });
    return;
  }
  if (code === 'P0002') {
    res.status(404).json({ error: msg || '未找到对应记录或无权操作。' });
    return;
  }
  if (code === '23505' || code === 'P0001') {
    res.status(409).json({ error: msg || '操作存在状态或唯一性冲突。' });
    return;
  }
  if (code === '22023' || code === '23514' || code === '23503' || code === '42501') {
    res.status(400).json({ error: msg || '请求参数或状态校验未通过。' });
    return;
  }
  res.status(500).json({ error: msg || fallbackMsg });
}

export async function probeStudyCenterTables(): Promise<{
  ready: boolean;
  missingTables: string[];
}> {
  try {
    const admin = getAdminSupabase();
    const checks = await Promise.all(
      STUDY_TABLES.map(async (tableName) => {
        const { error } = await admin.from(tableName).select('id').limit(1);
        return { tableName, ok: !error };
      })
    );
    const missingTables = checks.filter((c) => !c.ok).map((c) => c.tableName);
    return {
      ready: missingTables.length === 0,
      missingTables,
    };
  } catch {
    return {
      ready: false,
      missingTables: [...STUDY_TABLES],
    };
  }
}

/**
 * 安全触发幂等入队（失败或 2.0 表未就绪时绝不阻塞批改/查漏补缺等 1.0 主流程）
 */
export async function safeEnqueueReviewSchedule(params: {
  userId: string;
  sourceType: 'wrong_question' | 'weak_point';
  sourceId?: string | null;
  dueDate?: string;
}): Promise<void> {
  if (!params.userId || !params.sourceId || !UUID_REGEX.test(params.sourceId)) return;
  try {
    const admin = getAdminSupabase();
    const dueDate =
      params.dueDate && isValidDateStr(params.dueDate) ? params.dueDate : getChinaTodayDate();
    const { error } = await admin.rpc('stepwise_v2_enqueue_review_schedule', {
      p_user_id: params.userId,
      p_source_type: params.sourceType,
      p_source_id: params.sourceId,
      p_due_date: dueDate,
    });
    if (error) {
      const msg = (error.message || '').toLowerCase();
      if (
        !msg.includes('stepwise_v2_enqueue_review_schedule') &&
        !msg.includes('review_schedule')
      ) {
        console.warn('[safeEnqueueReviewSchedule] non-blocking warning:', error.message);
      }
    }
  } catch (err) {
    console.warn(
      '[safeEnqueueReviewSchedule] ignored error:',
      err instanceof Error ? err.message : String(err)
    );
  }
}

const REVIEW_SCHEDULE_SELECT =
  '*, wrong_questions(id, subject, unit_tag, error_reason, mastery_status, questions!wrong_questions_question_id_fkey(id, q_type, stem, options_json, answer, analysis, knowledge_point, score_points)), weak_points(id, subject, sub_module, knowledge_point, hit_count, mastery_score, ai_summary)';

/**
 * 确定性重算一条复习调度记录并持久化到 review_schedule 表（供复习提交与串讲验收共用）
 */
export async function recomputeAndPersistSchedule(
  admin: ReturnType<typeof getAdminSupabase>,
  userId: string,
  scheduleId: string
): Promise<Record<string, unknown> | null> {
  const [{ data: schedRow, error: sErr }, { data: attemptRows, error: aErr }] =
    await Promise.all([
      admin
        .from('review_schedule')
        .select('*')
        .eq('id', scheduleId)
        .eq('user_id', userId)
        .maybeSingle(),
      admin
        .from('review_attempts')
        .select('*')
        .eq('user_id', userId)
        .eq('schedule_id', scheduleId)
        .order('answered_at', { ascending: true })
        .order('created_at', { ascending: true }),
    ]);

  if (sErr) throw sErr;
  if (aErr) throw aErr;
  if (!schedRow) return null;

  const computed = recomputeScheduleState(
    {
      status: schedRow.status,
      schedule_epoch_at: schedRow.schedule_epoch_at,
    },
    (attemptRows || []) as SchedulerAttemptInput[],
    new Date()
  );

  const { data: updated, error: upErr } = await admin
    .from('review_schedule')
    .update({
      step_index: computed.step_index,
      interval_days: computed.interval_days,
      due_date: computed.due_date,
      consecutive_correct: computed.consecutive_correct,
      repeat_error_count: computed.repeat_error_count,
      last_reviewed_at: computed.last_reviewed_at,
      status: computed.status,
      understanding_score: computed.understanding_score,
      application_score: computed.application_score,
      stability_score: computed.stability_score,
      overall_mastery: computed.overall_mastery,
      mastery_label: computed.mastery_label,
    })
    .eq('id', scheduleId)
    .eq('user_id', userId)
    .select(REVIEW_SCHEDULE_SELECT)
    .single();

  if (upErr) throw upErr;
  return {
    ...updated,
    next_review_at_iso: computed.next_review_at_iso,
  };
}

/**
 * 复习调度结业（status = 'completed'）时，反向将关联错题本记录置为「已掌握」（失败仅警告不抛错）
 */
export async function syncCompletedScheduleToWrongQuestion(
  admin: ReturnType<typeof getAdminSupabase>,
  userId: string,
  schedule: Record<string, unknown> | null | undefined,
  logPrefix = '[study/review-schedule]'
): Promise<boolean> {
  if (!schedule || schedule.status !== 'completed') return false;
  const wrongQuestionId =
    typeof schedule.wrong_question_id === 'string' ? schedule.wrong_question_id.trim() : '';
  if (!wrongQuestionId || !UUID_REGEX.test(wrongQuestionId)) return false;

  try {
    const { error } = await admin
      .from('wrong_questions')
      .update({ mastery_status: '已掌握' })
      .eq('id', wrongQuestionId)
      .eq('user_id', userId)
      .neq('mastery_status', '已掌握');
    if (error) {
      console.warn(`${logPrefix} 结业同步错题掌握状态失败:`, error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn(
      `${logPrefix} 结业同步错题掌握状态异常:`,
      err instanceof Error ? err.message : String(err)
    );
    return false;
  }
}

export function registerStudyRoutes(
  app: Express,
  options?: { heavyAiRateLimiter?: RequestHandler }
): void {
  const aiRateLimiter: RequestHandler =
    options?.heavyAiRateLimiter || ((_req, _res, next) => next());
  // ---------------------------------------------------------------------------
  // Study Center Schema Readiness Probe (Non-blocking for Stepwise 1.0)
  // ---------------------------------------------------------------------------
  app.get('/api/study/status', requireAuth, async (_req: AuthenticatedRequest, res) => {
    try {
      const status = await probeStudyCenterTables();
      res.json(status);
    } catch (err) {
      handleStudyError(res, err, '检查学习中心数据表状态失败');
    }
  });

  // ---------------------------------------------------------------------------
  // Study Plans & Tasks
  // ---------------------------------------------------------------------------
  app.get('/api/study/plans', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : '';
      const fromParam = typeof req.query.from === 'string' ? req.query.from.trim() : '';
      const toParam = typeof req.query.to === 'string' ? req.query.to.trim() : '';

      let query = admin
        .from('study_plans')
        .select('*')
        .eq('user_id', userId)
        .order('plan_date', { ascending: false });

      if (dateParam) {
        if (!isValidDateStr(dateParam)) {
          res.status(400).json({ error: '无效的日期格式，应为 YYYY-MM-DD。' });
          return;
        }
        query = query.eq('plan_date', dateParam);
      } else {
        if (fromParam && isValidDateStr(fromParam)) {
          query = query.gte('plan_date', fromParam);
        }
        if (toParam && isValidDateStr(toParam)) {
          query = query.lte('plan_date', toParam);
        }
        query = query.limit(31);
      }

      const { data: plans, error: planErr } = await query;
      if (planErr) throw planErr;

      const planIds = (plans || []).map((p) => p.id);
      let tasks: Array<Record<string, unknown>> = [];
      if (planIds.length > 0) {
        const { data: taskRows, error: taskErr } = await admin
          .from('study_tasks')
          .select('*')
          .eq('user_id', userId)
          .in('plan_id', planIds)
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true });
        if (taskErr) throw taskErr;
        tasks = taskRows || [];
      }

      const tasksByPlan = new Map<string, Array<Record<string, unknown>>>();
      for (const t of tasks) {
        const pid = String(t.plan_id);
        if (!tasksByPlan.has(pid)) tasksByPlan.set(pid, []);
        tasksByPlan.get(pid)!.push(t);
      }

      const enriched = (plans || []).map((p) => ({
        ...p,
        tasks: tasksByPlan.get(String(p.id)) || [],
      }));

      res.json({ plans: enriched });
    } catch (err) {
      handleStudyError(res, err, '读取学习计划失败');
    }
  });

  app.post('/api/study/plans', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const {
        plan_date,
        title,
        goal_summary,
        target_minutes,
        source,
        tasks,
      } = (req.body || {}) as {
        plan_date?: string;
        title?: string;
        goal_summary?: string;
        target_minutes?: number;
        source?: string;
        tasks?: Array<{
          subject?: string;
          title?: string;
          task_type?: string;
          planned_minutes?: number;
          priority?: number;
          sort_order?: number;
          review_schedule_id?: string | null;
          notes?: string;
        }>;
      };

      const targetDate = plan_date?.trim() || getChinaTodayDate();
      if (!isValidDateStr(targetDate)) {
        res.status(400).json({ error: '无效的计划日期（需 YYYY-MM-DD）。' });
        return;
      }

      const cleanTargetMin = Math.min(960, Math.max(15, Math.round(Number(target_minutes) || 240)));
      const cleanSource = source === 'ai_confirmed' ? 'ai_confirmed' : 'manual';
      const cleanTitle = String(title || `${targetDate} 学习计划`).trim().slice(0, 120);
      const cleanGoal = String(goal_summary || '').trim().slice(0, 1000);

      const admin = getAdminSupabase();
      const { data: plan, error: planErr } = await admin
        .from('study_plans')
        .upsert(
          {
            user_id: userId,
            plan_date: targetDate,
            title: cleanTitle,
            goal_summary: cleanGoal,
            target_minutes: cleanTargetMin,
            source: cleanSource,
            status: 'active',
          },
          { onConflict: 'user_id,plan_date' }
        )
        .select('*')
        .single();

      if (planErr || !plan) throw planErr || new Error('保存学习计划失败');

      let insertedTasks: Array<Record<string, unknown>> = [];
      if (Array.isArray(tasks) && tasks.length > 0) {
        const scheduleIds = Array.from(
          new Set(
            tasks
              .map((t) => (typeof t.review_schedule_id === 'string' ? t.review_schedule_id.trim() : ''))
              .filter((id) => UUID_REGEX.test(id))
          )
        ).sort();

        if (scheduleIds.length > 0) {
          const { data: ownedScheds, error: schedErr } = await admin
            .from('review_schedule')
            .select('id')
            .eq('user_id', userId)
            .in('id', scheduleIds);
          if (schedErr) throw schedErr;
          if ((ownedScheds || []).length !== scheduleIds.length) {
            res.status(400).json({ error: '包含不存在或无权关联的复习调度项。' });
            return;
          }
        }

        const taskRows = tasks
          .map((t, idx) => {
            const subj = normalizeSubjectName(t.subject) || '综合备考';
            const tTitle = String(t.title || '').trim().slice(0, 200);
            if (!tTitle) return null;
            const validType =
              t.task_type === 'review' ||
              t.task_type === 'practice' ||
              t.task_type === 'mock_exam' ||
              t.task_type === 'summary'
                ? t.task_type
                : 'study';
            const schedId =
              typeof t.review_schedule_id === 'string' && UUID_REGEX.test(t.review_schedule_id.trim())
                ? t.review_schedule_id.trim()
                : null;
            return {
              user_id: userId,
              plan_id: plan.id,
              review_schedule_id: schedId,
              subject: subj,
              title: tTitle,
              task_type: validType,
              planned_minutes: Math.min(600, Math.max(5, Math.round(Number(t.planned_minutes) || 45))),
              priority: Math.min(5, Math.max(1, Math.round(Number(t.priority) || 2))),
              sort_order: Number.isFinite(Number(t.sort_order)) ? Number(t.sort_order) : idx,
              notes: String(t.notes || '').trim().slice(0, 1000),
            };
          })
          .filter((x): x is NonNullable<typeof x> => Boolean(x));

        if (taskRows.length > 0) {
          const { data: createdTasks, error: tErr } = await admin
            .from('study_tasks')
            .insert(taskRows)
            .select('*');
          if (tErr) throw tErr;
          insertedTasks = createdTasks || [];
        }
      }

      const { data: allTasks } = await admin
        .from('study_tasks')
        .select('*')
        .eq('user_id', userId)
        .eq('plan_id', plan.id)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true });

      res.json({
        plan: {
          ...plan,
          tasks: allTasks || insertedTasks,
        },
      });
    } catch (err) {
      handleStudyError(res, err, '创建或更新学习计划失败');
    }
  });

  app.patch('/api/study/plans/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的计划 ID。' });
        return;
      }

      const { title, goal_summary, target_minutes, status } = (req.body || {}) as {
        title?: string;
        goal_summary?: string;
        target_minutes?: number;
        status?: string;
      };

      const updates: Record<string, unknown> = {};
      if (title !== undefined) updates.title = String(title).trim().slice(0, 120);
      if (goal_summary !== undefined) updates.goal_summary = String(goal_summary).trim().slice(0, 1000);
      if (target_minutes !== undefined) {
        updates.target_minutes = Math.min(960, Math.max(15, Math.round(Number(target_minutes) || 240)));
      }
      if (status !== undefined) {
        if (status !== 'active' && status !== 'completed' && status !== 'archived') {
          res.status(400).json({ error: '无效的计划状态。' });
          return;
        }
        updates.status = status;
      }

      if (Object.keys(updates).length === 0) {
        res.status(400).json({ error: '请提供要更新的字段。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: plan, error } = await admin
        .from('study_plans')
        .update(updates)
        .eq('id', id)
        .eq('user_id', req.authUser!.id)
        .select('*')
        .maybeSingle();

      if (error) throw error;
      if (!plan) {
        res.status(404).json({ error: '未找到学习计划或无权修改。' });
        return;
      }
      res.json({ plan });
    } catch (err) {
      handleStudyError(res, err, '更新学习计划失败');
    }
  });

  app.delete('/api/study/plans/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的计划 ID。' });
        return;
      }
      const admin = getAdminSupabase();
      const { data: deleted, error } = await admin
        .from('study_plans')
        .delete()
        .eq('id', id)
        .eq('user_id', req.authUser!.id)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!deleted) {
        res.status(404).json({ error: '未找到学习计划或无权删除。' });
        return;
      }
      res.json({ ok: true, id: deleted.id });
    } catch (err) {
      handleStudyError(res, err, '删除学习计划失败');
    }
  });

  app.post('/api/study/plans/:planId/tasks', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const planId = String(req.params.planId || '').trim();
      if (!UUID_REGEX.test(planId)) {
        res.status(400).json({ error: '无效的计划 ID。' });
        return;
      }

      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const { data: plan, error: pErr } = await admin
        .from('study_plans')
        .select('id')
        .eq('id', planId)
        .eq('user_id', userId)
        .maybeSingle();
      if (pErr) throw pErr;
      if (!plan) {
        res.status(404).json({ error: '未找到学习计划。' });
        return;
      }

      const {
        subject,
        title,
        task_type,
        planned_minutes,
        priority,
        sort_order,
        review_schedule_id,
        notes,
      } = (req.body || {}) as {
        subject?: string;
        title?: string;
        task_type?: string;
        planned_minutes?: number;
        priority?: number;
        sort_order?: number;
        review_schedule_id?: string | null;
        notes?: string;
      };

      const cleanTitle = String(title || '').trim().slice(0, 200);
      if (!cleanTitle) {
        res.status(400).json({ error: '任务标题不能为空。' });
        return;
      }

      const cleanSubj = normalizeSubjectName(subject) || '综合备考';
      const validType =
        task_type === 'review' ||
        task_type === 'practice' ||
        task_type === 'mock_exam' ||
        task_type === 'summary'
          ? task_type
          : 'study';

      let cleanSchedId: string | null = null;
      if (typeof review_schedule_id === 'string' && review_schedule_id.trim()) {
        const sid = review_schedule_id.trim();
        if (!UUID_REGEX.test(sid)) {
          res.status(400).json({ error: '无效的复习调度 ID。' });
          return;
        }
        const { data: sched } = await admin
          .from('review_schedule')
          .select('id')
          .eq('id', sid)
          .eq('user_id', userId)
          .maybeSingle();
        if (!sched) {
          res.status(404).json({ error: '关联的复习调度记录不存在或无权访问。' });
          return;
        }
        cleanSchedId = sid;
      }

      const { data: task, error: tErr } = await admin
        .from('study_tasks')
        .insert({
          user_id: userId,
          plan_id: planId,
          review_schedule_id: cleanSchedId,
          subject: cleanSubj,
          title: cleanTitle,
          task_type: validType,
          planned_minutes: Math.min(600, Math.max(5, Math.round(Number(planned_minutes) || 45))),
          priority: Math.min(5, Math.max(1, Math.round(Number(priority) || 2))),
          sort_order: Number.isFinite(Number(sort_order)) ? Number(sort_order) : 0,
          notes: String(notes || '').trim().slice(0, 1000),
        })
        .select('*')
        .single();

      if (tErr) throw tErr;
      res.status(201).json({ task });
    } catch (err) {
      handleStudyError(res, err, '创建学习任务失败');
    }
  });

  app.patch('/api/study/tasks/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的任务 ID。' });
        return;
      }

      const {
        plan_id,
        subject,
        title,
        task_type,
        planned_minutes,
        completed_minutes,
        priority,
        sort_order,
        status,
        notes,
      } = (req.body || {}) as Record<string, unknown>;

      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const updates: Record<string, unknown> = {};
      if (plan_id !== undefined) {
        const cleanPlanId = typeof plan_id === 'string' ? plan_id.trim() : '';
        if (!UUID_REGEX.test(cleanPlanId)) {
          res.status(400).json({ error: '无效的目标计划 ID。' });
          return;
        }
        // 校验目标学习计划存在且属于当前用户
        const { data: targetPlan, error: planErr } = await admin
          .from('study_plans')
          .select('id')
          .eq('id', cleanPlanId)
          .eq('user_id', userId)
          .maybeSingle();
        if (planErr) throw planErr;
        if (!targetPlan) {
          res.status(404).json({ error: '目标学习计划不存在或无权关联。' });
          return;
        }
        updates.plan_id = cleanPlanId;
      }
      if (subject !== undefined) {
        const cleanSubj = normalizeSubjectName(subject);
        if (!cleanSubj) {
          res.status(400).json({ error: '科目名称不能为空。' });
          return;
        }
        updates.subject = cleanSubj;
      }
      if (title !== undefined) {
        const cleanTitle = String(title).trim().slice(0, 200);
        if (!cleanTitle) {
          res.status(400).json({ error: '任务标题不能为空。' });
          return;
        }
        updates.title = cleanTitle;
      }
      if (task_type !== undefined) {
        if (
          task_type !== 'study' &&
          task_type !== 'review' &&
          task_type !== 'practice' &&
          task_type !== 'mock_exam' &&
          task_type !== 'summary'
        ) {
          res.status(400).json({ error: '无效的任务类型。' });
          return;
        }
        updates.task_type = task_type;
      }
      if (planned_minutes !== undefined) {
        updates.planned_minutes = Math.min(600, Math.max(5, Math.round(Number(planned_minutes) || 45)));
      }
      if (completed_minutes !== undefined) {
        updates.completed_minutes = Math.max(0, Math.round(Number(completed_minutes) || 0));
      }
      if (priority !== undefined) {
        updates.priority = Math.min(5, Math.max(1, Math.round(Number(priority) || 2)));
      }
      if (sort_order !== undefined && Number.isFinite(Number(sort_order))) {
        updates.sort_order = Math.round(Number(sort_order));
      }
      if (status !== undefined) {
        if (
          status !== 'pending' &&
          status !== 'in_progress' &&
          status !== 'completed' &&
          status !== 'skipped'
        ) {
          res.status(400).json({ error: '无效的任务状态。' });
          return;
        }
        updates.status = status;
        updates.completed_at = status === 'completed' ? new Date().toISOString() : null;
      }
      if (notes !== undefined) {
        updates.notes = String(notes).trim().slice(0, 1000);
      }

      if (Object.keys(updates).length === 0) {
        res.status(400).json({ error: '请提供要更新的任务字段。' });
        return;
      }

      const { data: task, error } = await admin
        .from('study_tasks')
        .update(updates)
        .eq('id', id)
        .eq('user_id', userId)
        .select('*')
        .maybeSingle();

      if (error) throw error;
      if (!task) {
        res.status(404).json({ error: '未找到学习任务或无权修改。' });
        return;
      }
      res.json({ task });
    } catch (err) {
      handleStudyError(res, err, '更新学习任务失败');
    }
  });

  app.delete('/api/study/tasks/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的任务 ID。' });
        return;
      }
      const admin = getAdminSupabase();
      const { data: deleted, error } = await admin
        .from('study_tasks')
        .delete()
        .eq('id', id)
        .eq('user_id', req.authUser!.id)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!deleted) {
        res.status(404).json({ error: '未找到学习任务或无权删除。' });
        return;
      }
      res.json({ ok: true, id: deleted.id });
    } catch (err) {
      handleStudyError(res, err, '删除学习任务失败');
    }
  });

  // ---------------------------------------------------------------------------
  // Focus Study Sessions (Enforces Single Active Session Per User)
  // ---------------------------------------------------------------------------
  app.get('/api/study/sessions/active', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const { data: session, error } = await admin
        .from('study_sessions')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .in('status', ['running', 'paused'])
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      res.json({ session: session || null });
    } catch (err) {
      handleStudyError(res, err, '读取当前计时会话失败');
    }
  });

  app.get('/api/study/sessions', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : '';
      const limitRaw = Number(req.query.limit) || 50;
      let query = admin
        .from('study_sessions')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .order('started_at', { ascending: false })
        .limit(Math.min(200, Math.max(1, limitRaw)));

      if (dateParam) {
        if (!isValidDateStr(dateParam)) {
          res.status(400).json({ error: '无效的日期格式，应为 YYYY-MM-DD。' });
          return;
        }
        query = query.eq('study_date', dateParam);
      }

      const { data: sessions, error } = await query;
      if (error) throw error;
      res.json({ sessions: sessions || [] });
    } catch (err) {
      handleStudyError(res, err, '读取学习计时记录失败');
    }
  });

  app.post('/api/study/sessions/start', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const { task_id, subject, activity_type, title, study_date } = (req.body || {}) as {
        task_id?: string | null;
        subject?: string;
        activity_type?: string;
        title?: string;
        study_date?: string;
      };

      const cleanTaskId =
        typeof task_id === 'string' && task_id.trim() ? task_id.trim() : null;
      if (cleanTaskId && !UUID_REGEX.test(cleanTaskId)) {
        res.status(400).json({ error: '无效的任务 ID。' });
        return;
      }

      const cleanSubject = normalizeSubjectName(subject) || '';
      if (!cleanTaskId && !cleanSubject) {
        res.status(400).json({ error: '请指定学习科目或关联学习任务。' });
        return;
      }

      const cleanActivity =
        activity_type === 'review' || activity_type === 'practice' || activity_type === 'mock_exam'
          ? activity_type
          : 'deep_study';
      const cleanDate = study_date && isValidDateStr(study_date) ? study_date : getChinaTodayDate();

      const admin = getAdminSupabase();
      const { data, error } = await admin.rpc('stepwise_v2_start_study_session', {
        p_user_id: userId,
        p_task_id: cleanTaskId,
        p_subject: cleanSubject,
        p_activity_type: cleanActivity,
        p_title: String(title || '').trim().slice(0, 200),
        p_study_date: cleanDate,
      });

      if (error) {
        if (error.code === '23505') {
          const { data: activeSession } = await admin
            .from('study_sessions')
            .select('*')
            .eq('user_id', userId)
            .in('status', ['running', 'paused'])
            .maybeSingle();
          res.status(409).json({
            error: '当前已有正在运行或暂停中的专注计时会话，请先完成或结束当前会话。',
            activeSession: activeSession || null,
          });
          return;
        }
        throw error;
      }

      res.status(201).json({ session: data });
    } catch (err) {
      handleStudyError(res, err, '开启专注计时会话失败');
    }
  });

  app.post('/api/study/sessions/:id/transition', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的会话 ID。' });
        return;
      }

      const { action, focus_score, note } = (req.body || {}) as {
        action?: string;
        focus_score?: number | null;
        note?: string | null;
      };

      if (
        action !== 'pause' &&
        action !== 'resume' &&
        action !== 'complete' &&
        action !== 'abort'
      ) {
        res.status(400).json({ error: '无效的会话流转动作（仅支持 pause/resume/complete/abort）。' });
        return;
      }

      let cleanFocus: number | null = null;
      if (focus_score !== undefined && focus_score !== null) {
        const parsed = Math.round(Number(focus_score));
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5) {
          res.status(400).json({ error: '专注度评分须为 1 至 5 的整数。' });
          return;
        }
        cleanFocus = parsed;
      }

      const admin = getAdminSupabase();
      const { data, error } = await admin.rpc('stepwise_v2_transition_study_session', {
        p_user_id: req.authUser!.id,
        p_session_id: id,
        p_action: action,
        p_focus_score: cleanFocus,
        p_note: note !== undefined && note !== null ? String(note).trim().slice(0, 1000) : null,
      });

      if (error) throw error;
      res.json({ session: data });
    } catch (err) {
      handleStudyError(res, err, '更新学习计时会话失败');
    }
  });

  app.post('/api/study/sessions/manual', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const {
        task_id,
        subject,
        activity_type,
        title,
        study_date,
        input_mode,
        duration_minutes,
        start_time,
        end_time,
        focus_score,
        note,
      } = (req.body || {}) as {
        task_id?: string | null;
        subject?: string;
        activity_type?: string;
        title?: string;
        study_date?: string;
        input_mode?: 'duration' | 'range';
        duration_minutes?: number;
        start_time?: string;
        end_time?: string;
        focus_score?: number | null;
        note?: string | null;
      };

      const todayChina = getChinaTodayDate();
      const cleanDate = study_date && String(study_date).trim() ? String(study_date).trim() : todayChina;
      if (!isValidDateStr(cleanDate)) {
        res.status(400).json({ error: '无效的补录日期格式（需 YYYY-MM-DD）。' });
        return;
      }
      if (cleanDate > todayChina) {
        res.status(400).json({ error: '补录日期不能晚于今天。' });
        return;
      }
      const earliestAllowed = addDaysToDateStr(todayChina, -180);
      if (cleanDate < earliestAllowed) {
        res.status(400).json({ error: '仅支持补录最近 180 天内的学习记录。' });
        return;
      }

      let cleanTaskId: string | null = null;
      if (typeof task_id === 'string' && task_id.trim()) {
        const tid = task_id.trim();
        if (!UUID_REGEX.test(tid)) {
          res.status(400).json({ error: '无效的任务 ID。' });
          return;
        }
        cleanTaskId = tid;
      }

      const admin = getAdminSupabase();
      let linkedTask: {
        id: string;
        subject: string;
        title: string;
        status: string;
        completed_minutes: number;
      } | null = null;
      if (cleanTaskId) {
        const { data: tRow, error: tErr } = await admin
          .from('study_tasks')
          .select('id, subject, title, status, completed_minutes')
          .eq('id', cleanTaskId)
          .eq('user_id', userId)
          .maybeSingle();
        if (tErr) throw tErr;
        if (!tRow) {
          res.status(404).json({ error: '关联的今日学习任务不存在或无权访问。' });
          return;
        }
        linkedTask = tRow;
      }

      const cleanSubject =
        normalizeSubjectName(subject) || linkedTask?.subject || '';
      if (!cleanSubject || cleanSubject.length > 60) {
        res.status(400).json({ error: '请选择有效的学习科目（1~60 字）。' });
        return;
      }

      const cleanActivity =
        activity_type === 'review' || activity_type === 'practice' || activity_type === 'mock_exam'
          ? activity_type
          : 'deep_study';
      const cleanTitle = (String(title || '').trim() || linkedTask?.title || '').slice(0, 200);

      let startedAt: Date;
      let endedAt: Date;
      let cleanDurationMin: number;

      if (input_mode === 'range' || (start_time && end_time)) {
        const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
        const sStr = String(start_time || '').trim();
        const eStr = String(end_time || '').trim();
        if (!timeRegex.test(sStr) || !timeRegex.test(eStr)) {
          res.status(400).json({ error: '起止时间格式须为 HH:MM（例如 19:30）。' });
          return;
        }
        startedAt = new Date(`${cleanDate}T${sStr}:00+08:00`);
        endedAt = new Date(`${cleanDate}T${eStr}:00+08:00`);
        if (Number.isNaN(startedAt.getTime()) || Number.isNaN(endedAt.getTime())) {
          res.status(400).json({ error: '起止时间解析失败，请检查输入。' });
          return;
        }
        if (endedAt.getTime() <= startedAt.getTime()) {
          res.status(400).json({ error: '结束时间必须晚于开始时间。' });
          return;
        }
        if (cleanDate === todayChina && endedAt.getTime() > Date.now() + 5 * 60_000) {
          res.status(400).json({ error: '今天的补录结束时间不能晚于当前时间。' });
          return;
        }
        cleanDurationMin = Math.round((endedAt.getTime() - startedAt.getTime()) / 60_000);
      } else {
        cleanDurationMin = Math.round(Number(duration_minutes));
        if (!Number.isFinite(cleanDurationMin) || cleanDurationMin < 1 || cleanDurationMin > 720) {
          res.status(400).json({ error: '单次手动补录时长须在 1 分钟至 720 分钟（12 小时）之间。' });
          return;
        }
        endedAt =
          cleanDate === todayChina
            ? new Date()
            : new Date(`${cleanDate}T22:00:00+08:00`);
        startedAt = new Date(endedAt.getTime() - cleanDurationMin * 60_000);
      }

      if (cleanDurationMin < 1 || cleanDurationMin > 720) {
        res.status(400).json({ error: '单次手动补录时长须在 1 至 720 分钟之间。' });
        return;
      }

      let cleanFocus: number | null = null;
      if (focus_score !== undefined && focus_score !== null) {
        const parsed = Math.round(Number(focus_score));
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 5) {
          res.status(400).json({ error: '专注度评分须为 1 至 5 的整数。' });
          return;
        }
        cleanFocus = parsed;
      }

      const rawNote = note !== undefined && note !== null ? String(note).trim().slice(0, 950) : '';
      const markedNote = rawNote
        ? rawNote.startsWith('[手动补录]')
          ? rawNote
          : `[手动补录] ${rawNote}`
        : '[手动补录]';
      const accumSeconds = cleanDurationMin * 60;

      // 防重复提交保护：检查近 45 秒内是否刚录入完全相同的手动补录记录
      const recentCutoff = new Date(Date.now() - 45_000).toISOString();
      const { data: dupRow } = await admin
        .from('study_sessions')
        .select('*')
        .eq('user_id', userId)
        .eq('study_date', cleanDate)
        .eq('subject', cleanSubject)
        .eq('activity_type', cleanActivity)
        .eq('accumulated_seconds', accumSeconds)
        .eq('status', 'completed')
        .gte('created_at', recentCutoff)
        .like('note', '[手动补录]%')
        .limit(1)
        .maybeSingle();

      if (dupRow && String(dupRow.title || '') === cleanTitle) {
        res.status(200).json({ session: dupRow, duplicatePrevented: true });
        return;
      }

      const { data: inserted, error: insErr } = await admin
        .from('study_sessions')
        .insert({
          user_id: userId,
          task_id: cleanTaskId,
          subject: cleanSubject,
          activity_type: cleanActivity,
          title: cleanTitle,
          study_date: cleanDate,
          status: 'completed',
          started_at: startedAt.toISOString(),
          segment_started_at: null,
          ended_at: endedAt.toISOString(),
          accumulated_seconds: accumSeconds,
          focus_score: cleanFocus,
          note: markedNote,
        })
        .select('*')
        .single();

      if (insErr) throw insErr;

      if (linkedTask) {
        await admin
          .from('study_tasks')
          .update({
            completed_minutes: (Number(linkedTask.completed_minutes) || 0) + cleanDurationMin,
            ...(linkedTask.status === 'pending' ? { status: 'in_progress' } : {}),
          })
          .eq('id', linkedTask.id)
          .eq('user_id', userId);
      }

      res.status(201).json({ session: inserted, duplicatePrevented: false });
    } catch (err) {
      handleStudyError(res, err, '手动补录学习时长失败');
    }
  });

  app.delete('/api/study/sessions/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的会话 ID。' });
        return;
      }
      const admin = getAdminSupabase();
      const { data: deleted, error } = await admin
        .from('study_sessions')
        .delete()
        .eq('id', id)
        .eq('user_id', req.authUser!.id)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!deleted) {
        res.status(404).json({ error: '未找到学习会话或无权删除。' });
        return;
      }
      res.json({ ok: true, id: deleted.id });
    } catch (err) {
      handleStudyError(res, err, '删除学习会话失败');
    }
  });

  // ---------------------------------------------------------------------------
  // Daily Reviews & Daily Context Aggregation + AI Analysis
  // ---------------------------------------------------------------------------
  async function safeLoadDailySrsContext(
    admin: ReturnType<typeof getAdminSupabase>,
    userId: string,
    targetDate: string,
    tomorrowDate: string
  ): Promise<{ srsToday: SrsDailySummary | null; dueTomorrowCount: number }> {
    try {
      const [reviewsRes, cardsRes] = await Promise.all([
        admin
          .from('knowledge_card_reviews')
          .select('card_id, rating, subject, duration_ms, study_date, reviewed_at')
          .eq('user_id', userId)
          .eq('study_date', targetDate)
          .limit(1000),
        admin
          .from('knowledge_cards')
          .select('id, card_status, srs_state, is_leech, due_date')
          .eq('user_id', userId)
          .neq('card_status', 'archived')
          .limit(2000),
      ]);

      if (reviewsRes.error || cardsRes.error) {
        return { srsToday: null, dueTomorrowCount: 0 };
      }

      const cards = (cardsRes.data || []) as SrsOverviewCardRowInput[];
      const leechIds = new Set<string>(
        cards.filter((c) => Boolean(c.is_leech)).map((c) => String(c.id))
      );
      const srsToday = aggregateSrsToday(
        (reviewsRes.data || []) as SrsTodayReviewRowInput[],
        leechIds
      );
      const dueTomorrowCount = countSrsCardsDueOnDate(cards, tomorrowDate);
      return { srsToday, dueTomorrowCount };
    } catch {
      return { srsToday: null, dueTomorrowCount: 0 };
    }
  }

  async function loadDailyReviewContext(
    admin: ReturnType<typeof getAdminSupabase>,
    userId: string,
    targetDate: string
  ) {
    const { startIso, endIso } = getChinaDayUtcRange(targetDate);
    const tomorrowDate = addDaysToDateStr(targetDate, 1);

    const [
      reviewRes,
      sessRes,
      planRes,
      wrongTodayRes,
      weakTodayRes,
      repeatedWeakRes,
      allWrongRes,
      attemptsTodayRes,
      dueSchedCountRes,
      srsDailyCtx,
    ] = await Promise.all([
      admin
        .from('daily_reviews')
        .select('*')
        .eq('user_id', userId)
        .eq('review_date', targetDate)
        .maybeSingle(),
      admin
        .from('study_sessions')
        .select('*')
        .eq('user_id', userId)
        .eq('study_date', targetDate)
        .order('started_at', { ascending: true }),
      admin
        .from('study_plans')
        .select('*')
        .eq('user_id', userId)
        .eq('plan_date', targetDate)
        .maybeSingle(),
      admin
        .from('wrong_questions')
        .select(
          'id, subject, unit_tag, score, max_score, error_reason, mastery_status, created_at, questions!wrong_questions_question_id_fkey(id, stem, q_type, knowledge_point)'
        )
        .eq('user_id', userId)
        .gte('created_at', startIso)
        .lte('created_at', endIso)
        .order('created_at', { ascending: false })
        .limit(50),
      admin
        .from('weak_points')
        .select('*')
        .eq('user_id', userId)
        .or(
          `and(created_at.gte.${startIso},created_at.lte.${endIso}),and(last_reviewed_at.gte.${startIso},last_reviewed_at.lte.${endIso})`
        )
        .order('hit_count', { ascending: false })
        .limit(30),
      admin
        .from('weak_points')
        .select('id, subject, sub_module, knowledge_point, hit_count, mastery_score, last_reviewed_at')
        .eq('user_id', userId)
        .gte('hit_count', 2)
        .order('hit_count', { ascending: false })
        .order('mastery_score', { ascending: true })
        .limit(12),
      admin
        .from('wrong_questions')
        .select('id, subject, error_reason, mastery_status, created_at, questions!wrong_questions_question_id_fkey(knowledge_point)')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(200),
      admin
        .from('review_attempts')
        .select(
          'id, schedule_id, subject, knowledge_point, attempt_kind, practice_mode, outcome, rating, is_correct, objective_verified, objective_score, objective_max_score, duration_seconds, study_date, answered_at'
        )
        .eq('user_id', userId)
        .eq('study_date', targetDate)
        .order('answered_at', { ascending: false })
        .limit(100),
      admin
        .from('review_schedule')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId)
        .eq('status', 'active')
        .lte('due_date', targetDate),
      safeLoadDailySrsContext(admin, userId, targetDate, tomorrowDate),
    ]);

    if (reviewRes.error) throw reviewRes.error;
    if (sessRes.error) throw sessRes.error;
    if (planRes.error) throw planRes.error;

    const sessions = sessRes.data || [];
    const activitySeconds = {
      deep_study: 0,
      practice: 0,
      review: 0,
      mock_exam: 0,
    };
    let totalSeconds = 0;
    for (const s of sessions) {
      const sec = Math.max(0, Number(s.accumulated_seconds) || 0);
      totalSeconds += sec;
      const act = String(s.activity_type || 'deep_study');
      if (act === 'practice' || act === 'review' || act === 'mock_exam' || act === 'deep_study') {
        activitySeconds[act] += sec;
      } else {
        activitySeconds.deep_study += sec;
      }
    }

    let tasks: Array<Record<string, unknown>> = [];
    if (planRes.data?.id) {
      const { data: taskRows, error: taskErr } = await admin
        .from('study_tasks')
        .select('*')
        .eq('user_id', userId)
        .eq('plan_id', planRes.data.id)
        .order('sort_order', { ascending: true })
        .order('created_at', { ascending: true });
      if (taskErr) throw taskErr;
      tasks = taskRows || [];
    }

    const completedTasks = tasks.filter((t) => t.status === 'completed').length;
    const attemptsToday = attemptsTodayRes.data || [];
    const reviewedItems = attemptsToday.filter(
      (a) => a.attempt_kind === 'attempt' && a.outcome === 'completed'
    ).length;

    const wrongQuestionsToday = wrongTodayRes.data || [];
    const weakPointsToday = weakTodayRes.data || [];
    const repeatedWeakPoints = repeatedWeakRes.data || [];

    // Aggregate repeated wrong knowledge points across wrong_questions history
    const kpMap = new Map<
      string,
      {
        subject: string;
        knowledge_point: string;
        total_count: number;
        pending_count: number;
        error_reasons: string[];
      }
    >();
    for (const row of allWrongRes.data || []) {
      const qObj = Array.isArray(row.questions) ? row.questions[0] : row.questions;
      const kp = String((qObj as { knowledge_point?: string } | null)?.knowledge_point || '').trim();
      if (!kp) continue;
      const subj = String(row.subject || '综合备考').trim();
      const mapKey = `${subj}::${kp}`;
      const existing = kpMap.get(mapKey) || {
        subject: subj,
        knowledge_point: kp,
        total_count: 0,
        pending_count: 0,
        error_reasons: [],
      };
      existing.total_count += 1;
      if (row.mastery_status !== '已掌握') {
        existing.pending_count += 1;
      }
      const errReason = String(row.error_reason || '').trim();
      if (errReason && !existing.error_reasons.includes(errReason)) {
        existing.error_reasons.push(errReason);
      }
      kpMap.set(mapKey, existing);
    }

    const repeatedWrongKnowledgePoints = Array.from(kpMap.values())
      .filter((item) => item.total_count >= 2)
      .sort((a, b) => b.total_count - a.total_count || b.pending_count - a.pending_count)
      .slice(0, 12);

    return {
      review: reviewRes.data || null,
      liveStats: {
        review_date: targetDate,
        study_minutes: Math.round(totalSeconds / 60),
        completed_tasks: completedTasks,
        reviewed_items: reviewedItems,
      },
      srs_today: srsDailyCtx.srsToday,
      dayContext: {
        review_date: targetDate,
        total_seconds: totalSeconds,
        activity_seconds: activitySeconds,
        sessions,
        plan: planRes.data || null,
        tasks,
        wrong_questions_today: wrongQuestionsToday,
        weak_points_today: weakPointsToday,
        repeated_weak_points: repeatedWeakPoints,
        repeated_wrong_knowledge_points: repeatedWrongKnowledgePoints,
        attempts_today: attemptsToday,
        due_schedules_count: dueSchedCountRes.count || 0,
        srs_today: srsDailyCtx.srsToday,
        srs_due_tomorrow_count: srsDailyCtx.dueTomorrowCount,
      },
    };
  }

  app.get('/api/study/daily-reviews', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : '';

      if (dateParam) {
        if (!isValidDateStr(dateParam)) {
          res.status(400).json({ error: '无效的日期格式，应为 YYYY-MM-DD。' });
          return;
        }
        const ctx = await loadDailyReviewContext(admin, userId, dateParam);
        res.json(ctx);
        return;
      }

      const { data: reviews, error } = await admin
        .from('daily_reviews')
        .select('*')
        .eq('user_id', userId)
        .order('review_date', { ascending: false })
        .limit(30);
      if (error) throw error;
      res.json({ reviews: reviews || [] });
    } catch (err) {
      handleStudyError(res, err, '读取每日复盘失败');
    }
  });

  async function handleDailyReviewAiAnalyze(
    req: AuthenticatedRequest,
    res: Response,
    targetDate: string
  ) {
    try {
      if (!isValidDateStr(targetDate)) {
        res.status(400).json({ error: '无效的复盘日期（需 YYYY-MM-DD）。' });
        return;
      }

      const userId = req.authUser!.id;
      const {
        recall_text,
        blockers_text,
        tomorrow_focus,
        confirmed_mastered_points,
        provider,
      } = (req.body || {}) as {
        recall_text?: string;
        blockers_text?: string;
        tomorrow_focus?: string;
        confirmed_mastered_points?: Array<{
          subject?: string;
          knowledge_point?: string;
        }>;
        provider?: ProviderChoice;
      };

      const admin = getAdminSupabase();
      const ctx = await loadDailyReviewContext(admin, userId, targetDate);
      const dc = ctx.dayContext;
      const srsToday = ctx.srs_today;
      const srsDueTomorrowCount = dc.srs_due_tomorrow_count || 0;

      const cleanRecall = String(recall_text ?? ctx.review?.summary_text ?? '')
        .trim()
        .slice(0, 4000);
      const cleanBlockers = String(blockers_text ?? ctx.review?.blockers_text ?? '')
        .trim()
        .slice(0, 2000);
      const cleanTomorrowFocus = String(tomorrow_focus ?? ctx.review?.tomorrow_focus ?? '')
        .trim()
        .slice(0, 1000);

      const confirmedPoints = Array.isArray(confirmed_mastered_points)
        ? confirmed_mastered_points
            .map((p) => ({
              subject: normalizeSubjectName(p?.subject) || '综合备考',
              knowledge_point: String(p?.knowledge_point || '').trim().slice(0, 160),
            }))
            .filter((p) => p.knowledge_point.length > 0)
        : [];

      const hasUserRecallOrBlockers = cleanRecall.length >= 8 || cleanBlockers.length >= 8;
      const hasSrsReviewsToday = Boolean(srsToday && srsToday.reviewedCount > 0);
      const hasAnyStudyRecords =
        dc.total_seconds > 0 ||
        dc.tasks.length > 0 ||
        dc.wrong_questions_today.length > 0 ||
        dc.weak_points_today.length > 0 ||
        dc.attempts_today.length > 0 ||
        hasSrsReviewsToday ||
        hasUserRecallOrBlockers;

      if (!hasAnyStudyRecords) {
        res.json({
          sufficient_data: false,
          usedProvider: 'rule_guard',
          srs_today: srsToday,
          analysis: {
            sufficient_data: false,
            data_status_label: '数据不足',
            overall_diagnosis:
              '数据不足：该日期暂无任何有效学习计时、当日任务、错题/薄弱点新增、独立复习验收、知识点翻卡或闭卷回忆内容，系统不会编造复盘结论。请先完成一次学习计时、知识点翻卡或填写闭卷回忆内容后再试。',
            lecture_vs_practice_status: 'insufficient_data',
            lecture_vs_practice_warning:
              '数据不足：暂无当日学习时长分布记录，无法评估听课/阅读与做题练习比例。',
            untested_points: [],
            repeated_error_alerts: [],
            tomorrow_plan_draft: null,
          },
        });
        return;
      }

      const caps = getLlmCapabilities();
      if (!caps.geminiReady && !caps.customReady) {
        res.status(503).json({
          error: '尚未配置大模型 API Key（Gemini 或兼容模型），无法生成 AI 复盘诊断。',
        });
        return;
      }

      const deepStudyMin = Math.round(dc.activity_seconds.deep_study / 60);
      const practiceMin = Math.round(dc.activity_seconds.practice / 60);
      const reviewMin = Math.round(dc.activity_seconds.review / 60);
      const mockExamMin = Math.round(dc.activity_seconds.mock_exam / 60);
      const totalMin = Math.round(dc.total_seconds / 60);
      const activeOutputMin = practiceMin + mockExamMin;

      const completedAttemptPointSet = new Set<string>();
      for (const a of dc.attempts_today) {
        if (a.attempt_kind === 'attempt' && a.outcome === 'completed') {
          const kp = String(a.knowledge_point || '').trim();
          if (kp) completedAttemptPointSet.add(kp);
        }
      }
      const confirmedPointSet = new Set<string>(
        confirmedPoints.map((p) => p.knowledge_point)
      );

      const candidatePointsToday: Array<{
        subject: string;
        knowledge_point: string;
        source: string;
      }> = [];
      const seenCandidate = new Set<string>();
      const pushCandidate = (subject: unknown, kp: unknown, source: string) => {
        const cleanKp = String(kp || '').trim();
        if (!cleanKp) return;
        const cleanSubj = normalizeSubjectName(String(subject || '')) || '综合备考';
        const key = `${cleanSubj}::${cleanKp}`;
        if (seenCandidate.has(key)) return;
        seenCandidate.add(key);
        candidatePointsToday.push({ subject: cleanSubj, knowledge_point: cleanKp, source });
      };

      for (const wq of dc.wrong_questions_today) {
        const qObj = Array.isArray(wq.questions) ? wq.questions[0] : wq.questions;
        pushCandidate(
          wq.subject,
          (qObj as { knowledge_point?: string } | null)?.knowledge_point,
          '当日新增错题'
        );
      }
      for (const wp of dc.weak_points_today) {
        pushCandidate(wp.subject, wp.knowledge_point, '当日薄弱点');
      }
      for (const t of dc.tasks) {
        pushCandidate(t.subject, t.title, '当日学习任务');
      }

      const untestedCandidates = candidatePointsToday.filter(
        (item) =>
          !completedAttemptPointSet.has(item.knowledge_point) &&
          !confirmedPointSet.has(item.knowledge_point)
      );

      const tomorrowDate = addDaysToDateStr(targetDate, 1);
      const srsTomorrowRecommendedMin =
        srsDueTomorrowCount > 0 ? computeSrsTaskMinutes(srsDueTomorrowCount) : 0;
      const factSummary = {
        review_date: targetDate,
        tomorrow_date: tomorrowDate,
        duration_minutes: {
          total: totalMin,
          deep_study_lecture_reading: deepStudyMin,
          practice: practiceMin,
          review: reviewMin,
          mock_exam: mockExamMin,
        },
        srs_today: srsToday,
        srs_tomorrow_due_cards: srsDueTomorrowCount,
        srs_tomorrow_recommended_minutes: srsTomorrowRecommendedMin,
        tasks: dc.tasks.map((t) => ({
          subject: t.subject,
          title: t.title,
          task_type: t.task_type,
          status: t.status,
          planned_minutes: t.planned_minutes,
          completed_minutes: t.completed_minutes,
        })),
        wrong_questions_today: dc.wrong_questions_today.map((w) => {
          const qObj = Array.isArray(w.questions) ? w.questions[0] : w.questions;
          return {
            subject: w.subject,
            knowledge_point:
              (qObj as { knowledge_point?: string } | null)?.knowledge_point || '未标注知识点',
            error_reason: w.error_reason,
            score: w.score,
            max_score: w.max_score,
          };
        }),
        weak_points_today: dc.weak_points_today.map((wp) => ({
          subject: wp.subject,
          knowledge_point: wp.knowledge_point,
          hit_count: wp.hit_count,
          mastery_score: wp.mastery_score,
        })),
        repeated_weak_points: dc.repeated_weak_points.map((wp) => ({
          subject: wp.subject,
          knowledge_point: wp.knowledge_point,
          hit_count: wp.hit_count,
          mastery_score: wp.mastery_score,
        })),
        repeated_wrong_knowledge_points: dc.repeated_wrong_knowledge_points,
        review_attempts_today: dc.attempts_today.map((a) => ({
          subject: a.subject,
          knowledge_point: a.knowledge_point,
          practice_mode: a.practice_mode,
          outcome: a.outcome,
          rating: a.rating,
          is_correct: a.is_correct,
          objective_verified: a.objective_verified,
        })),
        untested_point_candidates: untestedCandidates,
        user_confirmed_mastered_points: confirmedPoints,
        due_review_schedules_count: dc.due_schedules_count,
        user_closed_book_recall: cleanRecall || '（未填写）',
        user_unresolved_or_repeated_blockers: cleanBlockers || '（未填写）',
        user_tomorrow_focus_note: cleanTomorrowFocus || '（未填写）',
      };

      const srsPromptSection = buildDailyReviewSrsPromptSection(
        srsToday,
        srsDueTomorrowCount
      );

      const systemInstruction = `你是考研学习教练与复盘诊断助手。请严格基于用户当日真实学习数据生成结构化 JSON 复盘诊断与明日行动计划草稿。

严格准则（必须遵守）：
1. 严禁编造任何未出现在输入数据中的时长、分数、错题、知识点或任务名称；若某项数据为空或仅填写了闭卷回忆，必须在诊断中如实写明缺失项或"数据不足"，不可凭空补充细节。
2. 严禁将听课或阅读时长等同于"已掌握知识点"。只有用户主动确认（user_confirmed_mastered_points）或独立做对验收题才算验证通过；但「知识点 SRS 翻卡主动回忆」（srs_today）属于主动提取输出型学习，应纳入输出型学习评价（同时关注遗忘次数与顽固卡命中）。
3. 必须重点核查四件事：
   (a) 听课/阅读时长（deep_study_lecture_reading）是否显著高于做题/模考练习时长（practice + mock_exam）与翻卡主动回忆（srs_today）；
   (b) 当日涉及的知识点中，是否有未经过独立做题/复习验收的知识点（参考 untested_point_candidates 与 review_attempts_today）；
   (c) 是否存在同类错题、薄弱点重复出错或顽固记忆卡命中（参考 repeated_weak_points、repeated_wrong_knowledge_points 与 srs_today.leechHitCount）；
   (d) 给出明日（${tomorrowDate}）按优先级排序的可执行任务草稿（3~5 项具体任务，task_type 只能为 study、review、practice、mock_exam、summary 之一）；若明日存在到期 SRS 记忆卡（srs_tomorrow_due_cards > 0），需结合到期卡量安排合理的知识点翻卡复习时间块（task_type="review"）。
4. 只返回合法 JSON 对象，字段结构必须严格符合：
{
  "overall_diagnosis": "2~4句客观诊断",
  "lecture_vs_practice_status": "balanced | lecture_heavy | practice_heavy | insufficient_data",
  "lecture_vs_practice_warning": "针对听课阅读与做题/翻卡输出比例的明确提示",
  "untested_points": [
    { "subject": "科目", "knowledge_point": "知识点", "reason": "未检测原因" }
  ],
  "repeated_error_alerts": [
    { "subject": "科目", "knowledge_point": "知识点", "repeat_count": 2, "suggestion": "针对性建议" }
  ],
  "tomorrow_plan_draft": {
    "title": "明日计划标题",
    "goal_summary": "明日核心目标",
    "target_minutes": 240,
    "tasks": [
      {
        "subject": "科目",
        "title": "任务标题（优先级高者放前面）",
        "task_type": "review | practice | study | summary | mock_exam",
        "planned_minutes": 45,
        "priority": 1,
        "notes": "具体行动要求"
      }
    ]
  }
}`;

      const prompt = `以下是 ${targetDate} 的真实学习聚合数据（JSON）：
${JSON.stringify(factSummary, null, 2)}

服务端客观比对提示：
- 总计时 ${totalMin} 分钟，其中听课/阅读 ${deepStudyMin} 分钟，做题/模考 ${activeOutputMin} 分钟，复盘回忆 ${reviewMin} 分钟。
${srsPromptSection}
- 若存在重复错题或未检验知识点，请在对应字段与明日草稿优先级中优先安排复习与做题检验。
请生成严格符合要求的 JSON 复盘分析与明日计划草稿。`;

      const llmRes = await generateJson<{
        overall_diagnosis?: string;
        lecture_vs_practice_status?: string;
        lecture_vs_practice_warning?: string;
        untested_points?: Array<{
          subject?: string;
          knowledge_point?: string;
          reason?: string;
        }>;
        repeated_error_alerts?: Array<{
          subject?: string;
          knowledge_point?: string;
          repeat_count?: number;
          suggestion?: string;
        }>;
        tomorrow_plan_draft?: {
          title?: string;
          goal_summary?: string;
          target_minutes?: number;
          tasks?: Array<{
            subject?: string;
            title?: string;
            task_type?: string;
            planned_minutes?: number;
            priority?: number;
            notes?: string;
          }>;
        } | null;
      }>({
        systemInstruction,
        prompt,
        provider: provider || 'auto',
      });

      const raw = llmRes.data || {};
      const validRatioStatus =
        raw.lecture_vs_practice_status === 'balanced' ||
        raw.lecture_vs_practice_status === 'lecture_heavy' ||
        raw.lecture_vs_practice_status === 'practice_heavy' ||
        raw.lecture_vs_practice_status === 'insufficient_data'
          ? raw.lecture_vs_practice_status
          : totalMin === 0 && !hasSrsReviewsToday
          ? 'insufficient_data'
          : deepStudyMin >= 30 && deepStudyMin > activeOutputMin * 1.8
          ? 'lecture_heavy'
          : 'balanced';

      const normalizedUntested = Array.isArray(raw.untested_points)
        ? raw.untested_points
            .map((u) => ({
              subject: normalizeSubjectName(u?.subject) || '综合备考',
              knowledge_point: String(u?.knowledge_point || '').trim().slice(0, 160),
              reason: String(u?.reason || '当日尚无独立做题或复述验收记录').trim().slice(0, 240),
            }))
            .filter((u) => u.knowledge_point.length > 0)
            .slice(0, 10)
        : [];

      const normalizedRepeated = Array.isArray(raw.repeated_error_alerts)
        ? raw.repeated_error_alerts
            .map((r) => ({
              subject: normalizeSubjectName(r?.subject) || '综合备考',
              knowledge_point: String(r?.knowledge_point || '').trim().slice(0, 160),
              repeat_count: Math.max(2, Math.round(Number(r?.repeat_count) || 2)),
              suggestion: String(r?.suggestion || '').trim().slice(0, 300),
            }))
            .filter((r) => r.knowledge_point.length > 0)
            .slice(0, 10)
        : [];

      const rawDraft = raw.tomorrow_plan_draft;
      const normalizedTasks = Array.isArray(rawDraft?.tasks)
        ? rawDraft.tasks
            .map((t, idx) => {
              const tTitle = String(t?.title || '').trim().slice(0, 200);
              if (!tTitle) return null;
              const validType =
                t?.task_type === 'review' ||
                t?.task_type === 'practice' ||
                t?.task_type === 'mock_exam' ||
                t?.task_type === 'summary'
                  ? t.task_type
                  : 'study';
              return {
                subject: normalizeSubjectName(t?.subject) || '综合备考',
                title: tTitle,
                task_type: validType,
                planned_minutes: Math.min(
                  360,
                  Math.max(10, Math.round(Number(t?.planned_minutes) || 45))
                ),
                priority: Math.min(5, Math.max(1, Math.round(Number(t?.priority) || idx + 1))),
                notes: String(t?.notes || '').trim().slice(0, 400),
              };
            })
            .filter((x): x is NonNullable<typeof x> => Boolean(x))
            .slice(0, 8)
        : [];

      const totalDraftMin = normalizedTasks.reduce((s, t) => s + t.planned_minutes, 0);
      const normalizedDraft =
        normalizedTasks.length > 0
          ? {
              plan_date: tomorrowDate,
              title: String(rawDraft?.title || `${tomorrowDate} 复盘改进计划`)
                .trim()
                .slice(0, 120),
              goal_summary: String(
                rawDraft?.goal_summary || cleanTomorrowFocus || '优先解决重复错题与未检验知识点'
              )
                .trim()
                .slice(0, 500),
              target_minutes: Math.min(
                960,
                Math.max(30, Math.round(Number(rawDraft?.target_minutes) || totalDraftMin || 240))
              ),
              tasks: normalizedTasks,
            }
          : null;

      res.json({
        sufficient_data: true,
        usedProvider: llmRes.usedProvider,
        srs_today: srsToday,
        analysis: {
          sufficient_data: true,
          data_status_label: '已基于当日真实记录分析',
          overall_diagnosis:
            String(raw.overall_diagnosis || '').trim() ||
            '已完成当日学习记录分析，请结合下方建议调整明日重点。',
          lecture_vs_practice_status: validRatioStatus,
          lecture_vs_practice_warning:
            String(raw.lecture_vs_practice_warning || '').trim() ||
            (totalMin === 0 && !hasSrsReviewsToday
              ? '今日暂无学习计时数据，无法比较听课与做题占比。'
              : `今日听课/阅读 ${deepStudyMin} 分钟，做题/模考 ${activeOutputMin} 分钟${
                  hasSrsReviewsToday ? `，SRS 翻卡主动回忆 ${srsToday!.reviewedCount} 次` : ''
                }。`),
          untested_points: normalizedUntested,
          repeated_error_alerts: normalizedRepeated,
          tomorrow_plan_draft: normalizedDraft,
        },
      });
    } catch (err) {
      handleStudyError(res, err, '生成 AI 每日复盘分析失败');
    }
  }

  app.post(
    '/api/study/daily-reviews/:date/ai-analyze',
    requireAuth,
    aiRateLimiter,
    async (req: AuthenticatedRequest, res) => {
      const targetDate = String(req.params.date || '').trim();
      await handleDailyReviewAiAnalyze(req, res, targetDate);
    }
  );

  app.post(
    '/api/study/daily-reviews/ai-draft',
    requireAuth,
    aiRateLimiter,
    async (req: AuthenticatedRequest, res) => {
      const bodyDate =
        typeof (req.body as { date?: unknown } | undefined)?.date === 'string'
          ? String((req.body as { date: string }).date).trim()
          : typeof (req.body as { review_date?: unknown } | undefined)?.review_date === 'string'
          ? String((req.body as { review_date: string }).review_date).trim()
          : '';
      const queryDate = typeof req.query.date === 'string' ? req.query.date.trim() : '';
      const targetDate = bodyDate || queryDate || getChinaTodayDate();
      await handleDailyReviewAiAnalyze(req, res, targetDate);
    }
  );

  app.put('/api/study/daily-reviews/:date', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const targetDate = String(req.params.date || '').trim();
      if (!isValidDateStr(targetDate)) {
        res.status(400).json({ error: '无效的复盘日期（需 YYYY-MM-DD）。' });
        return;
      }

      const userId = req.authUser!.id;
      const {
        mood_score,
        efficiency_score,
        summary_text,
        blockers_text,
        tomorrow_focus,
        ai_draft_json,
        source,
      } = (req.body || {}) as Record<string, unknown>;

      const parseScore = (val: unknown): number | null => {
        if (val === undefined || val === null || val === '') return null;
        const n = Math.round(Number(val));
        if (!Number.isInteger(n) || n < 1 || n > 5) return NaN;
        return n;
      };

      const cleanMood = parseScore(mood_score);
      const cleanEfficiency = parseScore(efficiency_score);
      if (Number.isNaN(cleanMood) || Number.isNaN(cleanEfficiency)) {
        res.status(400).json({ error: '状态与效率评分须为 1 至 5 的整数。' });
        return;
      }

      const admin = getAdminSupabase();
      const [sessRes, planRes, attemptRes] = await Promise.all([
        admin
          .from('study_sessions')
          .select('accumulated_seconds')
          .eq('user_id', userId)
          .eq('study_date', targetDate),
        admin
          .from('study_plans')
          .select('id')
          .eq('user_id', userId)
          .eq('plan_date', targetDate)
          .maybeSingle(),
        admin
          .from('review_attempts')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', userId)
          .eq('study_date', targetDate)
          .eq('attempt_kind', 'attempt')
          .eq('outcome', 'completed'),
      ]);

      const studyMinutes = Math.round(
        (sessRes.data || []).reduce((sum, s) => sum + (Number(s.accumulated_seconds) || 0), 0) / 60
      );

      let completedTasks = 0;
      if (planRes.data?.id) {
        const { count } = await admin
          .from('study_tasks')
          .select('id', { count: 'exact', head: true })
          .eq('user_id', userId)
          .eq('plan_id', planRes.data.id)
          .eq('status', 'completed');
        completedTasks = count || 0;
      }

      const { data: review, error } = await admin
        .from('daily_reviews')
        .upsert(
          {
            user_id: userId,
            review_date: targetDate,
            study_minutes: studyMinutes,
            completed_tasks: completedTasks,
            reviewed_items: attemptRes.count || 0,
            mood_score: cleanMood,
            efficiency_score: cleanEfficiency,
            summary_text: String(summary_text || '').trim().slice(0, 4000),
            blockers_text: String(blockers_text || '').trim().slice(0, 2000),
            tomorrow_focus: String(tomorrow_focus || '').trim().slice(0, 2000),
            ai_draft_json:
              ai_draft_json && typeof ai_draft_json === 'object' && !Array.isArray(ai_draft_json)
                ? ai_draft_json
                : {},
            source: source === 'ai_confirmed' ? 'ai_confirmed' : 'manual',
          },
          { onConflict: 'user_id,review_date' }
        )
        .select('*')
        .single();

      if (error) throw error;
      res.json({ review });
    } catch (err) {
      handleStudyError(res, err, '保存每日复盘失败');
    }
  });

  // ---------------------------------------------------------------------------
  // Review Schedule & Immutable Attempts (with Deterministic Scheduler)
  // ---------------------------------------------------------------------------
  app.get('/api/study/review-schedule', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
      const subject = normalizeSubjectName(req.query.subject);
      const dueBefore = typeof req.query.dueBefore === 'string' ? req.query.dueBefore.trim() : '';
      const today = getChinaTodayDate();

      let query = admin
        .from('review_schedule')
        .select(REVIEW_SCHEDULE_SELECT)
        .eq('user_id', userId)
        .order('due_date', { ascending: true })
        .order('overall_mastery', { ascending: true });

      if (status) {
        query = query.eq('status', status);
      }
      if (subject) {
        query = query.eq('subject', subject);
      }
      if (dueBefore) {
        if (!isValidDateStr(dueBefore)) {
          res.status(400).json({ error: '无效的截止日期格式，应为 YYYY-MM-DD。' });
          return;
        }
        query = query.lte('due_date', dueBefore);
      }

      const [schedRes, todayAttemptsRes, pendingTasksRes] = await Promise.all([
        query.limit(200),
        admin
          .from('review_attempts')
          .select('id, schedule_id, outcome, is_correct, objective_verified, attempt_kind')
          .eq('user_id', userId)
          .eq('study_date', today)
          .eq('attempt_kind', 'attempt'),
        admin
          .from('study_tasks')
          .select('id, plan_id, subject, title, task_type, planned_minutes, status, priority, study_plans!inner(id, plan_date, title)')
          .eq('user_id', userId)
          .in('status', ['pending', 'in_progress'])
          .limit(80),
      ]);

      if (schedRes.error) throw schedRes.error;

      const schedules = (schedRes.data || []).map((item) => ({
        ...item,
        next_review_at_iso: item.due_date ? toChinaMidnightIso8601(String(item.due_date)) : undefined,
      }));

      const overdueTasks = (pendingTasksRes.data || [])
        .map((t) => {
          const planRaw = Array.isArray(t.study_plans) ? t.study_plans[0] : t.study_plans;
          const planDate = String((planRaw as { plan_date?: string } | null)?.plan_date || '');
          const planTitle = String((planRaw as { title?: string } | null)?.title || '');
          return {
            id: t.id,
            plan_id: t.plan_id,
            subject: t.subject,
            title: t.title,
            task_type: t.task_type,
            planned_minutes: t.planned_minutes,
            status: t.status,
            priority: t.priority,
            plan_date: planDate,
            plan_title: planTitle,
          };
        })
        .filter((t) => t.plan_date && t.plan_date < today)
        .sort((a, b) => a.plan_date.localeCompare(b.plan_date));

      const todayAttempts = todayAttemptsRes.data || [];
      const completedTodayCount = todayAttempts.filter((a) => a.outcome === 'completed').length;
      const objectivePassTodayCount = todayAttempts.filter(
        (a) => a.outcome === 'completed' && a.objective_verified && a.is_correct === true
      ).length;

      res.json({
        schedules,
        overdueTasks,
        todaySummary: {
          today,
          completed_today_count: completedTodayCount,
          objective_pass_today_count: objectivePassTodayCount,
        },
      });
    } catch (err) {
      handleStudyError(res, err, '读取复习调度队列失败');
    }
  });

  app.post(
    '/api/study/review-schedule/sync-pending',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const userId = req.authUser!.id;
        const admin = getAdminSupabase();
        const today = getChinaTodayDate();

        const [wqRes, wpRes, existingRes] = await Promise.all([
          admin
            .from('wrong_questions')
            .select('id, mastery_status')
            .eq('user_id', userId)
            .neq('mastery_status', '已掌握')
            .order('created_at', { ascending: false })
            .limit(40),
          admin
            .from('weak_points')
            .select('id, mastery_score')
            .eq('user_id', userId)
            .lt('mastery_score', 85)
            .order('hit_count', { ascending: false })
            .limit(40),
          admin
            .from('review_schedule')
            .select('wrong_question_id, weak_point_id, status')
            .eq('user_id', userId)
            .in('status', ['active', 'paused']),
        ]);

        if (wqRes.error) throw wqRes.error;
        if (wpRes.error) throw wpRes.error;
        if (existingRes.error) throw existingRes.error;

        const existingWq = new Set(
          (existingRes.data || [])
            .map((r) => r.wrong_question_id)
            .filter((id): id is string => Boolean(id))
        );
        const existingWp = new Set(
          (existingRes.data || [])
            .map((r) => r.weak_point_id)
            .filter((id): id is string => Boolean(id))
        );

        let syncedCount = 0;
        let skippedCount = 0;

        for (const wq of wqRes.data || []) {
          if (existingWq.has(wq.id)) {
            skippedCount += 1;
            continue;
          }
          const { data } = await admin.rpc('stepwise_v2_enqueue_review_schedule', {
            p_user_id: userId,
            p_source_type: 'wrong_question',
            p_source_id: wq.id,
            p_due_date: today,
          });
          if (data?.already_exists) skippedCount += 1;
          else syncedCount += 1;
        }

        for (const wp of wpRes.data || []) {
          if (existingWp.has(wp.id)) {
            skippedCount += 1;
            continue;
          }
          const { data } = await admin.rpc('stepwise_v2_enqueue_review_schedule', {
            p_user_id: userId,
            p_source_type: 'weak_point',
            p_source_id: wp.id,
            p_due_date: today,
          });
          if (data?.already_exists) skippedCount += 1;
          else syncedCount += 1;
        }

        res.json({ syncedCount, skippedCount });
      } catch (err) {
        handleStudyError(res, err, '同步待巩固错题与薄弱点失败');
      }
    }
  );

  app.post('/api/study/review-schedule/enqueue', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { source_type, source_id, due_date } = (req.body || {}) as {
        source_type?: string;
        source_id?: string;
        due_date?: string;
      };

      if (source_type !== 'wrong_question' && source_type !== 'weak_point') {
        res.status(400).json({ error: 'source_type 须为 wrong_question 或 weak_point。' });
        return;
      }
      const cleanSourceId = String(source_id || '').trim();
      if (!UUID_REGEX.test(cleanSourceId)) {
        res.status(400).json({ error: '无效的来源记录 ID。' });
        return;
      }
      const cleanDue = due_date && isValidDateStr(due_date) ? due_date : getChinaTodayDate();

      const admin = getAdminSupabase();
      const { data, error } = await admin.rpc('stepwise_v2_enqueue_review_schedule', {
        p_user_id: req.authUser!.id,
        p_source_type: source_type,
        p_source_id: cleanSourceId,
        p_due_date: cleanDue,
      });

      if (error) throw error;
      res.status(data?.already_exists ? 200 : 201).json(data);
    } catch (err) {
      handleStudyError(res, err, '加入复习调度队列失败');
    }
  });

  app.post(
    '/api/study/review-schedule/:id/verify-answer',
    requireAuth,
    aiRateLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const id = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(id)) {
          res.status(400).json({ error: '无效的复习调度 ID。' });
          return;
        }

        const { answer_text, provider, imageBase64, mimeType } = (req.body || {}) as {
          answer_text?: string;
          provider?: ProviderChoice;
          imageBase64?: string;
          mimeType?: string;
        };
        const cleanAnswerText = String(answer_text || '').trim();

        const imageCheck = parseVerifyImagePayload(imageBase64, mimeType);
        if (!imageCheck.ok) {
          res.status(imageCheck.status).json({ error: imageCheck.error });
          return;
        }
        const uploadedImage = imageCheck.image;

        // 有附图时允许 answer_text 为空；无图时仍要求输入作答文本
        if (!uploadedImage && !cleanAnswerText) {
          res.status(400).json({ error: '请先输入你的客观作答或复述内容，或上传手写作答照片再核验。' });
          return;
        }

        const admin = getAdminSupabase();
        const { data: sched, error: sErr } = await admin
          .from('review_schedule')
          .select(REVIEW_SCHEDULE_SELECT)
          .eq('id', id)
          .eq('user_id', req.authUser!.id)
          .maybeSingle();

        if (sErr) throw sErr;
        if (!sched) {
          res.status(404).json({ error: '未找到复习调度项或无权核验。' });
          return;
        }

        const wqRaw = Array.isArray(sched.wrong_questions)
          ? sched.wrong_questions[0]
          : sched.wrong_questions;
        const qRaw = wqRaw
          ? Array.isArray(wqRaw.questions)
            ? wqRaw.questions[0]
            : wqRaw.questions
          : null;
        const wpRaw = Array.isArray(sched.weak_points)
          ? sched.weak_points[0]
          : sched.weak_points;

        const maxScore = Math.max(1, Math.min(100, Number(qRaw?.score_points) || 10));
        const stdAnswer = String(qRaw?.answer || '').trim();

        // 确定性单选题快速核验：仅在无附图且作答为单字母选项时触发
        if (
          !uploadedImage &&
          qRaw &&
          Array.isArray(qRaw.options_json) &&
          qRaw.options_json.length > 0 &&
          /^[A-Da-d]$/.test(stdAnswer) &&
          /^[A-Da-d]$/.test(cleanAnswerText)
        ) {
          const isMatch = stdAnswer.toUpperCase() === cleanAnswerText.toUpperCase();
          res.json({
            objective_score: isMatch ? maxScore : 0,
            objective_max_score: maxScore,
            is_correct: isMatch,
            feedback: isMatch
              ? `客观核验通过：所选选项 ${cleanAnswerText.toUpperCase()} 与标准答案一致。`
              : `客观核验未通过：你选择了 ${cleanAnswerText.toUpperCase()}，标准答案为 ${stdAnswer.toUpperCase()}。`,
            usedProvider: 'deterministic_mcq',
          });
          return;
        }

        const caps = getLlmCapabilities();
        if (!caps.geminiReady && !caps.customReady) {
          res.status(503).json({
            error: '当前未配置大模型 API Key，请展开标准答案自行核对并填写客观得分。',
          });
          return;
        }

        const systemInstruction = `你是考研【${sched.subject}】客观题与考点复核阅卷老师。
请对照原题干/标准答案/考点摘要，对学生的作答内容进行严格客观评分（满分 ${maxScore} 分）。
评分标准：
- 结论完全正确且关键步骤/核心条件完整：${maxScore * 0.85} ~ ${maxScore} 分（is_correct = true）；
- 核心方向对但遗漏关键边界、条件或中间计算出错：${Math.round(maxScore * 0.6)} ~ ${Math.round(maxScore * 0.75)} 分（is_correct = false）；
- 核心概念错误、答非所问或关键推导错误：0 ~ ${Math.round(maxScore * 0.5)} 分（is_correct = false）。
只返回合法 JSON：
{
  "objective_score": 数字,
  "is_correct": true 或 false,
  "feedback": "1~3句具体核验依据"
}`;

        // 根据是否附带手写作答照片构造学生作答部分，保留原有题目/薄弱点上下文模板
        const studentAnswerSection = uploadedImage
          ? cleanAnswerText
            ? `学生作答见附图（手写过程），请仔细识别图片中的手写内容并对照标准答案严格评分。\n【学生文字补充】\n${cleanAnswerText}`
            : '学生作答见附图（手写过程），请仔细识别图片中的手写内容并对照标准答案严格评分。'
          : cleanAnswerText;

        const prompt = qRaw
          ? `【科目与考点】${sched.subject} · ${qRaw.knowledge_point || sched.knowledge_point}
【题干】${qRaw.stem}
【标准答案】${stdAnswer || '（暂无标准答案）'}
【参考解析】${qRaw.analysis || '（暂无解析）'}
【学生作答】
${studentAnswerSection}`
          : `【科目与薄弱知识点】${sched.subject} · ${wpRaw?.knowledge_point || sched.knowledge_point}
【历史避坑要点】${wpRaw?.ai_summary || sched.source_title}
【学生闭卷作答/复述】
${studentAnswerSection}`;

        const llmRes = uploadedImage
          ? await generateJsonWithVision<VerifyAnswerLlmOutput>({
              systemInstruction,
              prompt,
              images: [uploadedImage],
              provider: provider || 'auto',
            })
          : await generateJson<VerifyAnswerLlmOutput>({
              systemInstruction,
              prompt,
              provider: provider || 'auto',
            });

        res.json(normalizeVerifyAnswerResult(llmRes.data, maxScore, llmRes.usedProvider));
      } catch (err) {
        handleStudyError(res, err, '客观核验作答失败');
      }
    }
  );

  app.patch('/api/study/review-schedule/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的复习调度 ID。' });
        return;
      }

      const { status, archived_reason, due_date } = (req.body || {}) as {
        status?: string;
        archived_reason?: string;
        due_date?: string;
      };

      const updates: Record<string, unknown> = {};
      if (status !== undefined) {
        if (status !== 'active' && status !== 'paused' && status !== 'archived') {
          res.status(400).json({ error: '仅允许调整状态为 active、paused 或 archived。' });
          return;
        }
        updates.status = status;
      }
      if (archived_reason !== undefined) {
        updates.archived_reason = String(archived_reason).trim().slice(0, 120);
      }
      if (due_date !== undefined) {
        if (!isValidDateStr(due_date)) {
          res.status(400).json({ error: '无效的到期日期格式，应为 YYYY-MM-DD。' });
          return;
        }
        updates.due_date = due_date;
      }

      if (Object.keys(updates).length === 0) {
        res.status(400).json({ error: '请提供要更新的字段。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: schedule, error } = await admin
        .from('review_schedule')
        .update(updates)
        .eq('id', id)
        .eq('user_id', req.authUser!.id)
        .select(REVIEW_SCHEDULE_SELECT)
        .maybeSingle();

      if (error) throw error;
      if (!schedule) {
        res.status(404).json({ error: '未找到复习调度项或无权修改。' });
        return;
      }
      res.json({
        schedule: {
          ...schedule,
          next_review_at_iso: schedule.due_date
            ? toChinaMidnightIso8601(String(schedule.due_date))
            : undefined,
        },
      });
    } catch (err) {
      handleStudyError(res, err, '更新复习调度状态失败');
    }
  });

  app.delete('/api/study/review-schedule/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的复习调度 ID。' });
        return;
      }
      const admin = getAdminSupabase();
      const { data: deleted, error } = await admin
        .from('review_schedule')
        .delete()
        .eq('id', id)
        .eq('user_id', req.authUser!.id)
        .select('id')
        .maybeSingle();
      if (error) throw error;
      if (!deleted) {
        res.status(404).json({ error: '未找到复习调度项或无权删除。' });
        return;
      }
      res.json({ ok: true, id: deleted.id });
    } catch (err) {
      handleStudyError(res, err, '删除复习调度项失败');
    }
  });

  app.get('/api/study/review-attempts', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const scheduleId = typeof req.query.scheduleId === 'string' ? req.query.scheduleId.trim() : '';
      const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));

      let query = admin
        .from('review_attempts')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .order('answered_at', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(limit);

      if (scheduleId) {
        if (!UUID_REGEX.test(scheduleId)) {
          res.status(400).json({ error: '无效的 scheduleId。' });
          return;
        }
        query = query.eq('schedule_id', scheduleId);
      }

      const { data: attempts, error } = await query;
      if (error) throw error;
      res.json({ attempts: attempts || [] });
    } catch (err) {
      handleStudyError(res, err, '读取复习作答记录失败');
    }
  });

  app.post('/api/study/review-attempts', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const {
        schedule_id,
        session_id,
        practice_mode,
        outcome,
        rating,
        is_correct,
        objective_verified,
        objective_score,
        objective_max_score,
        duration_seconds,
        client_attempt_id,
        note,
        study_date,
      } = (req.body || {}) as Record<string, unknown>;

      const cleanSchedId = String(schedule_id || '').trim();
      if (!UUID_REGEX.test(cleanSchedId)) {
        res.status(400).json({ error: '无效的 schedule_id。' });
        return;
      }

      const cleanSessionId =
        typeof session_id === 'string' && session_id.trim() ? session_id.trim() : null;
      if (cleanSessionId && !UUID_REGEX.test(cleanSessionId)) {
        res.status(400).json({ error: '无效的 session_id。' });
        return;
      }

      const cleanMode =
        practice_mode === 'variant' || practice_mode === 'recall' ? practice_mode : 'original';
      const cleanOutcome = outcome === 'skipped' ? 'skipped' : 'completed';
      const cleanRating =
        cleanOutcome === 'skipped'
          ? 'skipped'
          : rating === 'again' || rating === 'hard' || rating === 'easy'
          ? rating
          : 'good';

      const cleanDate =
        typeof study_date === 'string' && isValidDateStr(study_date)
          ? study_date
          : getChinaTodayDate();

      const admin = getAdminSupabase();
      const { data, error } = await admin.rpc('stepwise_v2_submit_review_attempt', {
        p_user_id: req.authUser!.id,
        p_schedule_id: cleanSchedId,
        p_session_id: cleanSessionId,
        p_practice_mode: cleanMode,
        p_outcome: cleanOutcome,
        p_rating: cleanRating,
        p_is_correct:
          cleanOutcome === 'skipped'
            ? null
            : typeof is_correct === 'boolean'
            ? is_correct
            : cleanRating === 'good' || cleanRating === 'easy',
        p_objective_verified: Boolean(objective_verified),
        p_objective_score:
          objective_verified && objective_score !== undefined && objective_score !== null
            ? Number(objective_score)
            : null,
        p_objective_max_score:
          objective_verified && objective_max_score !== undefined && objective_max_score !== null
            ? Number(objective_max_score)
            : null,
        p_duration_seconds: Math.max(0, Math.round(Number(duration_seconds) || 0)),
        p_client_attempt_id: String(client_attempt_id || '').trim().slice(0, 128),
        p_note: String(note || '').trim().slice(0, 1000),
        p_study_date: cleanDate,
      });

      if (error) throw error;

      const isIdempotent = Boolean(data?.idempotent);
      let nextSchedule: Record<string, unknown> | null =
        (data?.schedule as Record<string, unknown> | null) || null;
      if (!isIdempotent) {
        const deterministicSchedule = await recomputeAndPersistSchedule(
          admin,
          req.authUser!.id,
          cleanSchedId
        );
        if (deterministicSchedule) {
          nextSchedule = deterministicSchedule;
        }
      } else if (nextSchedule?.due_date) {
        nextSchedule = {
          ...nextSchedule,
          next_review_at_iso: toChinaMidnightIso8601(String(nextSchedule.due_date)),
        };
      }

      // 复习调度达到结业（completed）时，反向同步关联错题本状态为「已掌握」
      const syncedWrong = await syncCompletedScheduleToWrongQuestion(
        admin,
        req.authUser!.id,
        nextSchedule,
        '[study/review-attempts]'
      );
      if (
        syncedWrong &&
        nextSchedule &&
        nextSchedule.wrong_questions &&
        typeof nextSchedule.wrong_questions === 'object' &&
        !Array.isArray(nextSchedule.wrong_questions)
      ) {
        nextSchedule = {
          ...nextSchedule,
          wrong_questions: {
            ...(nextSchedule.wrong_questions as Record<string, unknown>),
            mastery_status: '已掌握',
          },
        };
      }

      res.status(isIdempotent ? 200 : 201).json({
        attempt: data?.attempt,
        schedule: nextSchedule,
        idempotent: isIdempotent,
      });
    } catch (err) {
      handleStudyError(res, err, '提交复习作答记录失败');
    }
  });

  app.post('/api/study/review-attempts/:id/correction', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const targetId = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(targetId)) {
        res.status(400).json({ error: '无效的作答记录 ID。' });
        return;
      }

      const {
        outcome,
        rating,
        is_correct,
        objective_verified,
        objective_score,
        objective_max_score,
        client_attempt_id,
        note,
      } = (req.body || {}) as Record<string, unknown>;

      const cleanOutcome = outcome === 'skipped' ? 'skipped' : 'completed';
      const cleanRating =
        cleanOutcome === 'skipped'
          ? 'skipped'
          : rating === 'again' || rating === 'hard' || rating === 'easy'
          ? rating
          : 'good';

      const admin = getAdminSupabase();
      const { data, error } = await admin.rpc('stepwise_v2_submit_attempt_correction', {
        p_user_id: req.authUser!.id,
        p_target_attempt_id: targetId,
        p_outcome: cleanOutcome,
        p_rating: cleanRating,
        p_is_correct:
          cleanOutcome === 'skipped'
            ? null
            : typeof is_correct === 'boolean'
            ? is_correct
            : cleanRating === 'good' || cleanRating === 'easy',
        p_objective_verified: Boolean(objective_verified),
        p_objective_score:
          objective_verified && objective_score !== undefined && objective_score !== null
            ? Number(objective_score)
            : null,
        p_objective_max_score:
          objective_verified && objective_max_score !== undefined && objective_max_score !== null
            ? Number(objective_max_score)
            : null,
        p_client_attempt_id: String(client_attempt_id || '').trim().slice(0, 128),
        p_note: String(note || '').trim().slice(0, 1000),
      });

      if (error) throw error;

      const isIdempotent = Boolean(data?.idempotent);
      let nextSchedule: Record<string, unknown> | null =
        (data?.schedule as Record<string, unknown> | null) || null;
      const schedId = data?.attempt?.schedule_id || nextSchedule?.id;
      if (!isIdempotent && typeof schedId === 'string' && UUID_REGEX.test(schedId)) {
        const deterministicSchedule = await recomputeAndPersistSchedule(
          admin,
          req.authUser!.id,
          schedId
        );
        if (deterministicSchedule) {
          nextSchedule = deterministicSchedule;
        }
      } else if (nextSchedule?.due_date) {
        nextSchedule = {
          ...nextSchedule,
          next_review_at_iso: toChinaMidnightIso8601(String(nextSchedule.due_date)),
        };
      }

      // 纠错重算后若调度变为结业（completed），同步反向更新错题状态
      const syncedWrong = await syncCompletedScheduleToWrongQuestion(
        admin,
        req.authUser!.id,
        nextSchedule,
        '[study/review-attempts/correction]'
      );
      if (
        syncedWrong &&
        nextSchedule &&
        nextSchedule.wrong_questions &&
        typeof nextSchedule.wrong_questions === 'object' &&
        !Array.isArray(nextSchedule.wrong_questions)
      ) {
        nextSchedule = {
          ...nextSchedule,
          wrong_questions: {
            ...(nextSchedule.wrong_questions as Record<string, unknown>),
            mastery_status: '已掌握',
          },
        };
      }

      res.status(isIdempotent ? 200 : 201).json({
        attempt: data?.attempt,
        schedule: nextSchedule,
        idempotent: isIdempotent,
      });
    } catch (err) {
      handleStudyError(res, err, '提交作答纠错记录失败');
    }
  });

  // ---------------------------------------------------------------------------
  // Exam Goal Configuration (Stored in user_metadata, strictly user_id scoped)
  // ---------------------------------------------------------------------------
  app.get('/api/study/goal-config', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const goal = await loadUserExamGoalConfig(req.authUser!.id);
      res.json({ goal });
    } catch (err) {
      handleStudyError(res, err, '读取考研目标配置失败');
    }
  });

  app.put('/api/study/goal-config', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const goal = await saveUserExamGoalConfig(
        req.authUser!.id,
        (req.body || {}) as Record<string, unknown>
      );
      res.json({ goal });
    } catch (err) {
      handleStudyError(res, err, '保存考研目标配置失败');
    }
  });

  app.post('/api/study/goal-gap-eval', requireAuth, aiRateLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const { use_web, provider, active_subjects } = (req.body || {}) as {
        use_web?: boolean;
        provider?: ProviderChoice;
        active_subjects?: string[];
      };
      const cleanSubjects = Array.isArray(active_subjects)
        ? active_subjects.map((s) => normalizeSubjectName(s)).filter(Boolean).slice(0, 12)
        : [];
      const result = await evaluateExamGoalGap({
        userId: req.authUser!.id,
        useWeb: Boolean(use_web),
        provider: provider || 'auto',
        activeSubjects: cleanSubjects,
      });
      const savedReportId = await safePersistStudyReport(
        req.authUser!.id,
        buildGoalGapReportRecord({
          today: getChinaTodayDate(),
          usedProvider: result.usedProvider,
          sufficientData: result.sufficient_data,
          webSearchUsed: result.webSearchUsed,
          goal: result.goal,
          report: result.report,
        })
      );
      res.json({ ...result, savedReportId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成目标差距评估失败';
      if (msg.includes('API Key')) {
        res.status(503).json({ error: msg });
        return;
      }
      handleStudyError(res, err, '生成目标差距评估失败');
    }
  });

  // ---------------------------------------------------------------------------
  // Study Analytics Overview, Syllabus Heatmap, Reports Archive & AI Report
  // ---------------------------------------------------------------------------
  app.get('/api/study/analytics', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const days = Math.min(90, Math.max(7, Math.round(Number(req.query.days) || 14)));
      const analytics = await buildUserDeterministicAnalytics({
        userId: req.authUser!.id,
        days,
      });
      res.json(analytics);
    } catch (err) {
      handleStudyError(res, err, '统计学习分析数据失败');
    }
  });

  // GAP-08：分科考纲模块热力矩阵（零新表聚合）
  app.get('/api/study/syllabus-heatmap', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const heatmap = await buildUserSyllabusHeatmap(req.authUser!.id);
      res.json(heatmap);
    } catch (err) {
      handleStudyError(res, err, '生成考纲模块热力矩阵失败');
    }
  });

  // GAP-10：读取持久化历史报告（缺表时优雅降级返回空列表）
  app.get('/api/study/reports', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const typeParam = typeof req.query.type === 'string' ? req.query.type.trim() : '';
      if (typeParam && typeParam !== 'quality_weekly' && typeParam !== 'goal_gap') {
        res.status(400).json({ error: '无效的报告类型（仅支持 quality_weekly 或 goal_gap）。' });
        return;
      }
      const limit = Math.min(50, Math.max(1, Math.round(Number(req.query.limit) || 20)));
      const admin = getAdminSupabase();
      let query = admin
        .from('study_reports')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .order('created_at', { ascending: false })
        .limit(limit);
      if (typeParam) {
        query = query.eq('report_type', typeParam);
      }

      const { data, error } = await query;
      if (error) {
        const code = (error as { code?: string }).code || '';
        const msg = (error.message || '').toLowerCase();
        if (
          code === '42P01' ||
          code === 'PGRST205' ||
          (msg.includes('study_reports') &&
            (msg.includes('does not exist') || msg.includes('could not find')))
        ) {
          res.json({ reports: [], tableMissing: true });
          return;
        }
        throw error;
      }

      const reports = (data || [])
        .map((row) => normalizeStudyReportRow(row))
        .filter((x): x is NonNullable<typeof x> => Boolean(x));

      res.json({ reports });
    } catch (err) {
      handleStudyError(res, err, '读取历史学习报告失败');
    }
  });

  // GAP-10：删除单条持久化历史报告
  app.delete('/api/study/reports/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的报告 ID。' });
        return;
      }
      const admin = getAdminSupabase();
      const { data: deleted, error } = await admin
        .from('study_reports')
        .delete()
        .eq('id', id)
        .eq('user_id', req.authUser!.id)
        .select('id')
        .maybeSingle();

      if (error) {
        const code = (error as { code?: string }).code || '';
        const msg = (error.message || '').toLowerCase();
        if (
          code === '42P01' ||
          code === 'PGRST205' ||
          (msg.includes('study_reports') &&
            (msg.includes('does not exist') || msg.includes('could not find')))
        ) {
          res.status(404).json({ error: '报告归档表尚未初始化。' });
          return;
        }
        throw error;
      }
      if (!deleted) {
        res.status(404).json({ error: '未找到历史报告或无权删除。' });
        return;
      }
      res.json({ ok: true, id: deleted.id });
    } catch (err) {
      handleStudyError(res, err, '删除历史学习报告失败');
    }
  });

  app.post('/api/study/analytics/ai-report', requireAuth, aiRateLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const { days, provider, active_subjects } = (req.body || {}) as {
        days?: number;
        provider?: ProviderChoice;
        active_subjects?: string[];
      };
      const cleanDays = Math.min(90, Math.max(7, Math.round(Number(days) || 30)));
      const cleanSubjects = Array.isArray(active_subjects)
        ? active_subjects.map((s) => normalizeSubjectName(s)).filter(Boolean).slice(0, 12)
        : [];
      const result = await generateStudyQualityAiReport({
        userId: req.authUser!.id,
        days: cleanDays,
        provider: provider || 'auto',
        activeSubjects: cleanSubjects,
      });
      const savedReportId = await safePersistStudyReport(
        req.authUser!.id,
        buildQualityWeeklyReportRecord({
          today: result.analytics.today,
          sinceDate: result.analytics.sinceDate,
          days: result.analytics.days,
          usedProvider: result.usedProvider,
          sufficientData: result.sufficient_data,
          totalMinutes: result.analytics.totalMinutes,
          inputRatioPct: result.analytics.inputOutput.inputRatioPct,
          outputRatioPct: result.analytics.inputOutput.outputRatioPct,
          streakDays: result.analytics.streakDays,
          dueTodayCount: result.analytics.dueTodayCount,
          repeatedErrorCount: result.analytics.repeatedErrorAlerts.length,
          overallCompositeScore: result.analytics.dimensions.overallCompositeScore,
          report: result.report,
        })
      );
      res.json({ ...result, savedReportId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成 AI 学习质量报告失败';
      if (msg.includes('API Key')) {
        res.status(503).json({ error: msg });
        return;
      }
      handleStudyError(res, err, '生成 AI 学习质量报告失败');
    }
  });
}
