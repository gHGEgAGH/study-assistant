import { createHash, randomUUID } from 'node:crypto';
import type { Express, RequestHandler, Response } from 'express';
import { getAdminSupabase, requireAuth, type AuthenticatedRequest } from './supabase.ts';
import type { ProviderChoice } from './llm.ts';
import {
  extractCardsFromMaterialWorkflow,
  MAX_EXTRACT_CHAPTERS,
  MAX_TARGET_CARDS,
  MIN_TARGET_CARDS,
} from './srsExtractAgent.ts';
import {
  scheduleCard,
  ymdCst,
  addDaysCst,
  estimateCardRetention,
  SRS_DEFAULT_EASE,
  SRS_LEECH_THRESHOLD,
} from '../src/lib/srsScheduler.ts';
import type {
  KnowledgeCard,
  KnowledgeCardSourceType,
  KnowledgeCardStatus,
  KnowledgeCardType,
  SrsChapterTreeNode,
  SrsPrefs,
  SrsQueueCounts,
  SrsQueueResponse,
  SrsRating,
  SrsState,
} from '../src/types.ts';

// =============================================================================
// 常量与输入校验白名单
// =============================================================================

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const VALID_RATINGS: ReadonlySet<string> = new Set<SrsRating>(['again', 'hard', 'good']);
const VALID_CARD_TYPES: ReadonlySet<string> = new Set<KnowledgeCardType>([
  'qa',
  'cloze',
  'contrast',
  'formula',
]);
const VALID_MANUAL_SOURCE_TYPES: ReadonlySet<string> = new Set<KnowledgeCardSourceType>([
  'manual',
  'import',
]);
const VALID_CARD_STATUSES: ReadonlySet<string> = new Set<KnowledgeCardStatus>([
  'draft',
  'active',
  'suspended',
  'archived',
]);
const VALID_PATCH_STATUSES: ReadonlySet<string> = new Set<KnowledgeCardStatus>([
  'active',
  'suspended',
  'archived',
]);
const VALID_QUEUE_MIX_MODES: ReadonlySet<string> = new Set(['due', 'new', 'mix']);
const VALID_PREFS_MIX_MODES: ReadonlySet<string> = new Set(['interleaved', 'sequential']);

const MAX_SUBJECT_LEN = 60;
const MAX_SUB_MODULE_LEN = 80;
const MAX_CHAPTER_LEN = 120;
const MAX_FRONT_LEN = 1000;
const MAX_BACK_LEN = 4000;
const MAX_HINT_LEN = 1000;
const MAX_EXCERPT_LEN = 2000;
const MAX_TAG_LEN = 40;
const MAX_TAGS_COUNT = 20;
const MAX_CLIENT_REVIEW_ID_LEN = 128;
const MAX_DURATION_MS = 600_000;
const MAX_EXTRA_NEW = 50;
const MAX_REVIEW_BATCH_SIZE = 50;
const MAX_CARD_BATCH_SIZE = 200;
const MAX_PAGE_SIZE = 100;
const DEFAULT_PAGE_SIZE = 20;
const MAX_SEARCH_Q_LEN = 100;
const POSTGREST_PAGE_SIZE = 1000;
const MAX_FETCH_PAGES = 10; // 单用户分页聚合上限：10,000 行

const DEFAULT_SRS_PREFS: SrsPrefs = {
  daily_new_limit: 20,
  daily_review_limit: 200,
  leech_threshold: SRS_LEECH_THRESHOLD,
  mix_mode: 'interleaved',
};

const SRS_DB_IDENTIFIERS = [
  'knowledge_cards',
  'knowledge_card_reviews',
  'srs_submit_review',
] as const;

// =============================================================================
// 内部行结构与返回类型定义（严格 TS，不使用 any）
// =============================================================================

export interface RegisterSrsRoutesDeps {
  /** 可选日志器，默认使用 console */
  logger?: Pick<Console, 'warn' | 'error'>;
  /** 可选重型 AI 限流中间件（用于教辅提炼知识点卡） */
  heavyAiRateLimiter?: RequestHandler;
}

interface PgErrorLike {
  code?: string;
  message?: string;
  details?: string;
}

interface RawKnowledgeCardRow {
  id: string;
  user_id: string;
  subject: string;
  sub_module: string;
  chapter: string;
  card_type: string;
  front: string;
  back: string;
  hint: string | null;
  tags: string[] | null;
  content_hash: string | null;
  source_type: string;
  source_material_id: string | null;
  source_chunk_id: string | null;
  source_wrong_question_id: string | null;
  source_weak_point_id: string | null;
  source_excerpt: string | null;
  card_status: string;
  srs_state: string;
  learning_step: number | string;
  ease_factor: number | string;
  interval_days: number | string;
  reps: number | string;
  lapses: number | string;
  is_leech: boolean;
  due_date: string;
  due_at: string;
  last_reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

interface TreeProjectionRow {
  subject: string;
  sub_module: string;
  chapter: string;
  card_status: string;
  srs_state: string;
  is_leech: boolean;
  interval_days: number | string;
  due_date: string;
  due_at: string;
}

interface ReviewTodayRow {
  card_id: string;
  prev_state: string;
}

interface ReviewStatsRow {
  rating: string;
  study_date: string;
  subject: string;
}

interface JoinedQuestionRow {
  id?: string;
  q_type?: string | null;
  knowledge_point?: string | null;
  stem?: string | null;
  answer?: string | null;
  analysis?: string | null;
}

interface RawWrongQuestionRow {
  id: string;
  subject: string;
  unit_tag: string | null;
  error_reason: string | null;
  ai_feedback: string | null;
  thought_process: string | null;
  questions: JoinedQuestionRow | JoinedQuestionRow[] | null;
}

interface RawWeakPointRow {
  id: string;
  subject: string;
  sub_module: string | null;
  knowledge_point: string;
  hit_count: number | null;
  ai_summary: string | null;
  mastery_score: number | null;
}

interface ValidatedCardInsertInput {
  subject: string;
  sub_module: string;
  chapter: string;
  card_type: KnowledgeCardType;
  front: string;
  back: string;
  hint: string;
  tags: string[];
  content_hash: string;
  source_type: KnowledgeCardSourceType;
  source_excerpt: string;
  card_status: KnowledgeCardStatus;
}

interface ValidatedReviewInput {
  cardId: string;
  rating: SrsRating;
  durationMs: number;
  clientReviewId: string;
  reviewedAt: Date;
}

interface SrsBatchReviewItemResult {
  index: number;
  card_id: string;
  client_review_id: string;
  ok: boolean;
  card?: KnowledgeCard;
  idempotent?: boolean;
  error?: string;
}

interface SrsSubjectStatsItem {
  subject: string;
  total: number;
  active: number;
  due: number;
  new_count: number;
  mature: number;
  leech: number;
}

// =============================================================================
// 通用辅助函数
// =============================================================================

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getQueryString(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim();
  if (Array.isArray(raw) && typeof raw[0] === 'string') return raw[0].trim();
  return '';
}

function stripControlChars(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

/** 规范化正面文本并计算内容去重哈希：sha256(subject + '|' + sub_module + '|' + norm(front)) */
function normalizeFrontForHash(front: string): string {
  return front.trim().replace(/\s+/g, ' ').toLowerCase();
}

function computeContentHash(subject: string, subModule: string, front: string): string {
  const payload = `${subject}|${subModule}|${normalizeFrontForHash(front)}`;
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function truncateText(text: string, maxLen: number): string {
  const cleaned = stripControlChars(text).trim();
  if (cleaned.length <= maxLen) return cleaned;
  if (maxLen <= 1) return cleaned.slice(0, maxLen);
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

function unwrapJoinedRow<T>(val: T | T[] | null | undefined): T | null {
  if (!val) return null;
  if (Array.isArray(val)) return val[0] ?? null;
  return val;
}

function toSafeNumber(value: number | string | null | undefined, fallback: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function normalizeCardRow(row: RawKnowledgeCardRow, now?: Date): KnowledgeCard {
  const cardType: KnowledgeCardType = VALID_CARD_TYPES.has(row.card_type)
    ? (row.card_type as KnowledgeCardType)
    : 'qa';
  const sourceType: KnowledgeCardSourceType =
    row.source_type === 'material_ai' ||
    row.source_type === 'wrong_question' ||
    row.source_type === 'weak_point' ||
    row.source_type === 'import'
      ? row.source_type
      : 'manual';
  const cardStatus: KnowledgeCardStatus = VALID_CARD_STATUSES.has(row.card_status)
    ? (row.card_status as KnowledgeCardStatus)
    : 'active';
  const srsState: SrsState =
    row.srs_state === 'learning' ||
    row.srs_state === 'review' ||
    row.srs_state === 'relearning'
      ? row.srs_state
      : 'new';

  const card: KnowledgeCard = {
    id: String(row.id),
    user_id: String(row.user_id),
    subject: String(row.subject),
    sub_module: String(row.sub_module || '全书综合'),
    chapter: String(row.chapter || '未分章节'),
    card_type: cardType,
    front: String(row.front),
    back: String(row.back),
    hint: String(row.hint ?? ''),
    tags: Array.isArray(row.tags) ? row.tags.map((t) => String(t)) : [],
    content_hash: String(row.content_hash ?? ''),
    source_type: sourceType,
    source_material_id: row.source_material_id ?? null,
    source_chunk_id: row.source_chunk_id ?? null,
    source_wrong_question_id: row.source_wrong_question_id ?? null,
    source_weak_point_id: row.source_weak_point_id ?? null,
    source_excerpt: String(row.source_excerpt ?? ''),
    card_status: cardStatus,
    srs_state: srsState,
    learning_step: Math.max(0, Math.trunc(toSafeNumber(row.learning_step, 0))),
    ease_factor: toSafeNumber(row.ease_factor, SRS_DEFAULT_EASE),
    interval_days: Math.max(0, Math.round(toSafeNumber(row.interval_days, 0))),
    reps: Math.max(0, Math.trunc(toSafeNumber(row.reps, 0))),
    lapses: Math.max(0, Math.trunc(toSafeNumber(row.lapses, 0))),
    is_leech: Boolean(row.is_leech),
    due_date: String(row.due_date).slice(0, 10),
    due_at: String(row.due_at),
    last_reviewed_at: row.last_reviewed_at ?? null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };

  if (now) {
    card.estimated_retention = estimateCardRetention(card, now);
  }
  return card;
}

/**
 * 判断一张 active 状态的非新卡在当前时刻是否到期：
 * - learning / relearning（短步长回流卡，如 +10 分钟 / +12 小时）：严格按 due_at <= now 判定，
 *   避免刚点「忘了/模糊」推迟到几小时后的卡因同属今日 due_date 而立刻弹回队首；
 * - review（按天复习卡）：due_date <= 今天(UTC+8) 或 due_at <= now 即视为今日到期。
 */
function isNonNewCardDueNow(
  card: Pick<KnowledgeCard, 'card_status' | 'srs_state' | 'due_date' | 'due_at'>,
  todayCst: string,
  nowMs: number
): boolean {
  if (card.card_status !== 'active') return false;
  if (card.srs_state === 'new') return false;
  const dueAtMs = Date.parse(card.due_at);
  if (card.srs_state === 'learning' || card.srs_state === 'relearning') {
    return Number.isFinite(dueAtMs) ? dueAtMs <= nowMs : card.due_date <= todayCst;
  }
  return card.due_date <= todayCst || (Number.isFinite(dueAtMs) && dueAtMs <= nowMs);
}

function compareDueAtAsc(
  a: Pick<KnowledgeCard, 'due_at' | 'created_at'>,
  b: Pick<KnowledgeCard, 'due_at' | 'created_at'>
): number {
  const ta = Date.parse(a.due_at);
  const tb = Date.parse(b.due_at);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return ta - tb;
  }
  return a.created_at.localeCompare(b.created_at);
}

/** 将复习卡与新卡按比例穿插混合，避免新卡全部堆积在队列末尾 */
function interleaveCards(reviewCards: KnowledgeCard[], newCards: KnowledgeCard[]): KnowledgeCard[] {
  if (reviewCards.length === 0) return [...newCards];
  if (newCards.length === 0) return [...reviewCards];

  const result: KnowledgeCard[] = [];
  const stride = Math.max(1, Math.floor(reviewCards.length / newCards.length));
  let rIdx = 0;
  let nIdx = 0;

  while (rIdx < reviewCards.length || nIdx < newCards.length) {
    for (let k = 0; k < stride && rIdx < reviewCards.length; k += 1) {
      result.push(reviewCards[rIdx]);
      rIdx += 1;
    }
    if (nIdx < newCards.length) {
      result.push(newCards[nIdx]);
      nIdx += 1;
    }
  }
  return result;
}

/** 分页拉取单用户行集合，突破 PostgREST 默认 1000 行截断限制 */
async function fetchPaginatedRows<T>(
  fetchPage: (from: number, to: number) => Promise<{ data: T[] | null; error: PgErrorLike | null }>,
  options?: { pageSize?: number; maxPages?: number }
): Promise<T[]> {
  const pageSize = options?.pageSize ?? POSTGREST_PAGE_SIZE;
  const maxPages = options?.maxPages ?? MAX_FETCH_PAGES;
  const rows: T[] = [];

  for (let page = 0; page < maxPages; page += 1) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await fetchPage(from, to);
    if (error) throw error;
    const batch = data ?? [];
    rows.push(...batch);
    if (batch.length < pageSize) {
      break;
    }
  }
  return rows;
}

/** 按 subject -> sub_module -> chapter 聚合章节树统计节点 */
function aggregateChapterTree(
  rows: TreeProjectionRow[],
  todayCst: string,
  nowMs: number
): SrsChapterTreeNode[] {
  const map = new Map<string, SrsChapterTreeNode>();

  for (const row of rows) {
    const subject = String(row.subject || '综合备考');
    const subModule = String(row.sub_module || '全书综合');
    const chapter = String(row.chapter || '未分章节');
    const key = `${subject}\u0000${subModule}\u0000${chapter}`;

    let node = map.get(key);
    if (!node) {
      node = {
        subject,
        sub_module: subModule,
        chapter,
        total: 0,
        due: 0,
        new_count: 0,
        leech_count: 0,
        mature_count: 0,
      };
      map.set(key, node);
    }

    node.total += 1;
    const srsState: SrsState =
      row.srs_state === 'learning' ||
      row.srs_state === 'review' ||
      row.srs_state === 'relearning'
        ? row.srs_state
        : 'new';
    const cardStatus: KnowledgeCardStatus = VALID_CARD_STATUSES.has(row.card_status)
      ? (row.card_status as KnowledgeCardStatus)
      : 'active';

    if (srsState === 'new') {
      node.new_count += 1;
    } else if (
      isNonNewCardDueNow(
        {
          card_status: cardStatus,
          srs_state: srsState,
          due_date: String(row.due_date).slice(0, 10),
          due_at: String(row.due_at),
        },
        todayCst,
        nowMs
      )
    ) {
      node.due += 1;
    }

    if (row.is_leech) {
      node.leech_count += 1;
    }
    if (cardStatus === 'active' && toSafeNumber(row.interval_days, 0) >= 21) {
      node.mature_count += 1;
    }
  }

  return Array.from(map.values()).sort(
    (a, b) =>
      a.subject.localeCompare(b.subject, 'zh-CN') ||
      a.sub_module.localeCompare(b.sub_module, 'zh-CN') ||
      a.chapter.localeCompare(b.chapter, 'zh-CN')
  );
}

// =============================================================================
// 统一 SQL / 运行时错误转译（禁止向前端暴露内部 SQL / 表结构细节）
// =============================================================================

function extractPgError(err: unknown): PgErrorLike | null {
  if (!isRecord(err)) return null;
  const code = typeof err.code === 'string' ? err.code : undefined;
  const message = typeof err.message === 'string' ? err.message : undefined;
  const details = typeof err.details === 'string' ? err.details : undefined;
  if (!code && !message && !details) return null;
  return { code, message, details };
}

function isMissingSrsSchemaError(err: PgErrorLike | null): boolean {
  if (!err) return false;
  if (err.code === '42P01' || err.code === 'PGRST205' || err.code === 'PGRST202') {
    return true;
  }
  const lower = (err.message ?? '').toLowerCase();
  return (
    SRS_DB_IDENTIFIERS.some((id) => lower.includes(id)) &&
    (lower.includes('does not exist') || lower.includes('could not find'))
  );
}

function mapSrsErrorToClient(
  err: unknown,
  fallbackMsg: string
): { status: number; error: string; srsReady?: boolean } {
  const pgErr = extractPgError(err);
  const code = pgErr?.code ?? '';

  if (isMissingSrsSchemaError(pgErr)) {
    return {
      status: 503,
      error:
        '知识点记忆卡（SRS）数据表或函数尚未初始化，请前往 Supabase SQL Editor 执行最新 SRS 迁移脚本。',
      srsReady: false,
    };
  }
  if (code === 'P0002') {
    return { status: 404, error: '未找到对应的记忆卡记录或无权访问。' };
  }
  if (code === '42501') {
    return { status: 403, error: '无权操作该记忆卡记录。' };
  }
  if (code === '23505') {
    return { status: 409, error: '存在重复记忆卡或重复的复习幂等键，请刷新后重试。' };
  }
  if (code === 'P0001') {
    return { status: 409, error: '当前记忆卡状态不允许执行该操作（例如已归档卡不可提交复习）。' };
  }
  if (code === '22023' || code === '22P02' || code === '23514' || code === '23503') {
    return { status: 400, error: '提交的参数格式或取值范围不合法，请检查后重试。' };
  }
  return { status: 500, error: fallbackMsg };
}

function handleSrsError(
  res: Response,
  err: unknown,
  fallbackMsg: string,
  logger: Pick<Console, 'warn' | 'error'>
): void {
  logger.warn(`[srsRoutes] ${fallbackMsg}:`, err);
  const mapped = mapSrsErrorToClient(err, fallbackMsg);
  if (mapped.srsReady === false) {
    res.status(mapped.status).json({ error: mapped.error, srsReady: false });
    return;
  }
  res.status(mapped.status).json({ error: mapped.error });
}

// =============================================================================
// 用户 SRS 偏好配置（零建表：存于 user_metadata.knowledge_srs_prefs）
// =============================================================================

function sanitizeSrsPrefs(raw: unknown): SrsPrefs {
  if (!isRecord(raw)) {
    return { ...DEFAULT_SRS_PREFS };
  }

  const rawNew = Number(raw.daily_new_limit ?? raw.dailyNewLimit);
  const daily_new_limit =
    Number.isFinite(rawNew) && rawNew >= 0 && rawNew <= 200
      ? Math.round(rawNew)
      : DEFAULT_SRS_PREFS.daily_new_limit;

  const rawReview = Number(raw.daily_review_limit ?? raw.dailyReviewLimit);
  const daily_review_limit =
    Number.isFinite(rawReview) && rawReview >= 1 && rawReview <= 1000
      ? Math.round(rawReview)
      : DEFAULT_SRS_PREFS.daily_review_limit;

  const rawLeech = Number(raw.leech_threshold ?? raw.leechThreshold);
  const leech_threshold =
    Number.isFinite(rawLeech) && rawLeech >= 2 && rawLeech <= 20
      ? Math.round(rawLeech)
      : DEFAULT_SRS_PREFS.leech_threshold;

  const rawMix = raw.mix_mode ?? raw.mixMode;
  const mix_mode: 'interleaved' | 'sequential' =
    rawMix === 'sequential' ? 'sequential' : 'interleaved';

  return {
    daily_new_limit,
    daily_review_limit,
    leech_threshold,
    mix_mode,
  };
}

async function loadUserSrsPrefs(userId: string): Promise<SrsPrefs> {
  const admin = getAdminSupabase();
  const { data, error } = await admin.auth.admin.getUserById(userId);
  if (error || !data?.user) {
    return { ...DEFAULT_SRS_PREFS };
  }
  const meta: Record<string, unknown> = isRecord(data.user.user_metadata)
    ? data.user.user_metadata
    : {};
  return sanitizeSrsPrefs(meta.knowledge_srs_prefs);
}

async function saveUserSrsPrefs(
  userId: string,
  patch: Partial<SrsPrefs>
): Promise<SrsPrefs> {
  const admin = getAdminSupabase();
  const { data: userRes, error: fetchErr } = await admin.auth.admin.getUserById(userId);
  if (fetchErr || !userRes?.user) {
    throw new Error('读取用户信息失败');
  }

  const existingMeta: Record<string, unknown> = isRecord(userRes.user.user_metadata)
    ? userRes.user.user_metadata
    : {};
  const existingPrefs = sanitizeSrsPrefs(existingMeta.knowledge_srs_prefs);
  const merged = sanitizeSrsPrefs({
    ...existingPrefs,
    ...patch,
  });

  const { error: updateErr } = await admin.auth.admin.updateUserById(userId, {
    user_metadata: {
      ...existingMeta,
      knowledge_srs_prefs: merged,
    },
  });
  if (updateErr) {
    throw updateErr;
  }
  return merged;
}

// =============================================================================
// 请求体严格校验器
// =============================================================================

function validateTagsInput(
  rawTags: unknown
): { ok: true; tags: string[] } | { ok: false; error: string } {
  if (rawTags === undefined || rawTags === null) {
    return { ok: true, tags: [] };
  }
  if (!Array.isArray(rawTags)) {
    return { ok: false, error: 'tags 须为字符串数组。' };
  }
  if (rawTags.length > MAX_TAGS_COUNT) {
    return { ok: false, error: `标签数量不能超过 ${MAX_TAGS_COUNT} 个。` };
  }
  const deduped: string[] = [];
  const seen = new Set<string>();
  for (const item of rawTags) {
    if (typeof item !== 'string') {
      return { ok: false, error: 'tags 中的每一项须为字符串。' };
    }
    const cleaned = stripControlChars(item).trim();
    if (!cleaned) continue;
    if (cleaned.length > MAX_TAG_LEN) {
      return { ok: false, error: `单个标签长度不能超过 ${MAX_TAG_LEN} 字。` };
    }
    if (!seen.has(cleaned)) {
      seen.add(cleaned);
      deduped.push(cleaned);
    }
  }
  return { ok: true, tags: deduped };
}

function validateCardCreatePayload(
  raw: unknown,
  defaultSourceType: 'manual' | 'import'
): { ok: true; value: ValidatedCardInsertInput } | { ok: false; error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: '卡片数据须为 JSON 对象。' };
  }

  if (typeof raw.subject !== 'string') {
    return { ok: false, error: 'subject 为必填项且须为字符串。' };
  }
  const subject = stripControlChars(raw.subject).trim();
  if (subject.length < 1 || subject.length > MAX_SUBJECT_LEN) {
    return { ok: false, error: `subject 长度须在 1~${MAX_SUBJECT_LEN} 字符之间。` };
  }

  let subModule = '全书综合';
  if (raw.sub_module !== undefined && raw.sub_module !== null) {
    if (typeof raw.sub_module !== 'string') {
      return { ok: false, error: 'sub_module 须为字符串。' };
    }
    const cleaned = stripControlChars(raw.sub_module).trim();
    if (cleaned.length > MAX_SUB_MODULE_LEN) {
      return { ok: false, error: `sub_module 长度不能超过 ${MAX_SUB_MODULE_LEN} 字符。` };
    }
    if (cleaned.length > 0) subModule = cleaned;
  }

  let chapter = '未分章节';
  if (raw.chapter !== undefined && raw.chapter !== null) {
    if (typeof raw.chapter !== 'string') {
      return { ok: false, error: 'chapter 须为字符串。' };
    }
    const cleaned = stripControlChars(raw.chapter).trim();
    if (cleaned.length > MAX_CHAPTER_LEN) {
      return { ok: false, error: `chapter 长度不能超过 ${MAX_CHAPTER_LEN} 字符。` };
    }
    if (cleaned.length > 0) chapter = cleaned;
  }

  if (typeof raw.front !== 'string') {
    return { ok: false, error: 'front（正面题干）为必填项且须为字符串。' };
  }
  const front = stripControlChars(raw.front).trim();
  if (front.length < 1 || front.length > MAX_FRONT_LEN) {
    return { ok: false, error: `front 长度须在 1~${MAX_FRONT_LEN} 字符之间。` };
  }

  if (typeof raw.back !== 'string') {
    return { ok: false, error: 'back（背面答案）为必填项且须为字符串。' };
  }
  const back = stripControlChars(raw.back).trim();
  if (back.length < 1 || back.length > MAX_BACK_LEN) {
    return { ok: false, error: `back 长度须在 1~${MAX_BACK_LEN} 字符之间。` };
  }

  let hint = '';
  if (raw.hint !== undefined && raw.hint !== null) {
    if (typeof raw.hint !== 'string') {
      return { ok: false, error: 'hint 须为字符串。' };
    }
    hint = stripControlChars(raw.hint).trim();
    if (hint.length > MAX_HINT_LEN) {
      return { ok: false, error: `hint 长度不能超过 ${MAX_HINT_LEN} 字符。` };
    }
  }

  const tagsRes = validateTagsInput(raw.tags);
  if (!tagsRes.ok) return tagsRes;

  const rawCardType = raw.card_type ?? 'qa';
  if (typeof rawCardType !== 'string' || !VALID_CARD_TYPES.has(rawCardType)) {
    return { ok: false, error: 'card_type 须为 qa / cloze / contrast / formula 之一。' };
  }
  const cardType = rawCardType as KnowledgeCardType;

  const rawSourceType = raw.source_type ?? defaultSourceType;
  if (typeof rawSourceType !== 'string' || !VALID_MANUAL_SOURCE_TYPES.has(rawSourceType)) {
    return { ok: false, error: 'source_type 仅允许 manual 或 import。' };
  }
  const sourceType = rawSourceType as KnowledgeCardSourceType;

  let sourceExcerpt = '';
  if (raw.source_excerpt !== undefined && raw.source_excerpt !== null) {
    if (typeof raw.source_excerpt !== 'string') {
      return { ok: false, error: 'source_excerpt 须为字符串。' };
    }
    sourceExcerpt = stripControlChars(raw.source_excerpt).trim();
    if (sourceExcerpt.length > MAX_EXCERPT_LEN) {
      return { ok: false, error: `source_excerpt 长度不能超过 ${MAX_EXCERPT_LEN} 字符。` };
    }
  }

  const rawStatus = raw.card_status ?? 'active';
  if (rawStatus !== 'active' && rawStatus !== 'draft') {
    return { ok: false, error: '新建记忆卡的 card_status 仅允许 active 或 draft。' };
  }

  return {
    ok: true,
    value: {
      subject,
      sub_module: subModule,
      chapter,
      card_type: cardType,
      front,
      back,
      hint,
      tags: tagsRes.tags,
      content_hash: computeContentHash(subject, subModule, front),
      source_type: sourceType,
      source_excerpt: sourceExcerpt,
      card_status: rawStatus,
    },
  };
}

function validateReviewItem(
  raw: unknown,
  serverNow: Date
): { ok: true; value: ValidatedReviewInput } | { ok: false; error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: '复习提交项须为 JSON 对象。' };
  }

  const rawCardId = raw.card_id ?? raw.cardId;
  if (typeof rawCardId !== 'string' || !UUID_REGEX.test(rawCardId.trim())) {
    return { ok: false, error: '无效的 card_id（须为合法 UUID）。' };
  }
  const cardId = rawCardId.trim();

  const rawRating = raw.rating;
  if (typeof rawRating !== 'string' || !VALID_RATINGS.has(rawRating)) {
    return { ok: false, error: 'rating 须为 again / hard / good 之一。' };
  }
  const rating = rawRating as SrsRating;

  let durationMs = 0;
  const rawDuration = raw.duration_ms ?? raw.durationMs;
  if (rawDuration !== undefined && rawDuration !== null && rawDuration !== '') {
    const parsed = Number(rawDuration);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_DURATION_MS) {
      return { ok: false, error: `duration_ms 须为 0~${MAX_DURATION_MS} 之间的数字。` };
    }
    durationMs = Math.round(parsed);
  }

  let clientReviewId = '';
  const rawCid = raw.client_review_id ?? raw.clientReviewId;
  if (rawCid !== undefined && rawCid !== null) {
    if (typeof rawCid !== 'string') {
      return { ok: false, error: 'client_review_id 须为字符串。' };
    }
    clientReviewId = stripControlChars(rawCid).trim();
    if (clientReviewId.length > MAX_CLIENT_REVIEW_ID_LEN) {
      return {
        ok: false,
        error: `client_review_id 长度不能超过 ${MAX_CLIENT_REVIEW_ID_LEN} 字符。`,
      };
    }
  }

  let reviewedAt = serverNow;
  const rawReviewedAt = raw.reviewed_at ?? raw.reviewedAt;
  if (rawReviewedAt !== undefined && rawReviewedAt !== null && rawReviewedAt !== '') {
    if (typeof rawReviewedAt !== 'string') {
      return { ok: false, error: 'reviewed_at 须为合法的 ISO 时间字符串。' };
    }
    const parsedDate = new Date(rawReviewedAt.trim());
    if (Number.isNaN(parsedDate.getTime())) {
      return { ok: false, error: 'reviewed_at 时间格式无效。' };
    }
    // 防止客户端系统时钟严重超前导致未来时间戳污染调度（允许最多 5 分钟时钟偏差）
    if (parsedDate.getTime() > serverNow.getTime() + 5 * 60 * 1000) {
      reviewedAt = serverNow;
    } else {
      reviewedAt = parsedDate;
    }
  }

  return {
    ok: true,
    value: {
      cardId,
      rating,
      durationMs,
      clientReviewId,
      reviewedAt,
    },
  };
}

/** 分块查询当前用户已存在（未归档）的 content_hash 集合 */
async function fetchExistingActiveHashes(
  admin: ReturnType<typeof getAdminSupabase>,
  userId: string,
  hashes: string[]
): Promise<Map<string, KnowledgeCard>> {
  const foundMap = new Map<string, KnowledgeCard>();
  if (hashes.length === 0) return foundMap;

  const uniqueHashes = Array.from(new Set(hashes));
  const chunkSize = 100;
  for (let i = 0; i < uniqueHashes.length; i += chunkSize) {
    const slice = uniqueHashes.slice(i, i + chunkSize);
    const { data, error } = await admin
      .from('knowledge_cards')
      .select('*')
      .eq('user_id', userId)
      .neq('card_status', 'archived')
      .in('content_hash', slice);
    if (error) throw error;
    for (const raw of (data ?? []) as RawKnowledgeCardRow[]) {
      const card = normalizeCardRow(raw);
      if (card.content_hash) {
        foundMap.set(card.content_hash, card);
      }
    }
  }
  return foundMap;
}

/** 单条复习提交核心执行逻辑（供单条端点与批量端点共用） */
async function executeSingleReviewSubmission(params: {
  admin: ReturnType<typeof getAdminSupabase>;
  userId: string;
  input: ValidatedReviewInput;
  leechThreshold: number;
}): Promise<
  | { ok: true; card: KnowledgeCard; idempotent: boolean }
  | { ok: false; status: number; error: string; srsReady?: boolean }
> {
  const { admin, userId, input, leechThreshold } = params;

  // 1. 优先按 client_review_id 查重，满足 PWA 离线补传严格幂等
  if (input.clientReviewId) {
    const { data: existingReview, error: revErr } = await admin
      .from('knowledge_card_reviews')
      .select('card_id')
      .eq('user_id', userId)
      .eq('client_review_id', input.clientReviewId)
      .maybeSingle();

    if (revErr) {
      return { ok: false, ...mapSrsErrorToClient(revErr, '校验复习幂等记录失败。') };
    }
    if (existingReview) {
      const existingCardId = String((existingReview as { card_id: string }).card_id);
      if (existingCardId !== input.cardId) {
        return {
          ok: false,
          status: 409,
          error: '该 client_review_id 已关联其他记忆卡，请勿复用幂等键。',
        };
      }
      const { data: currentCardRow, error: cardFetchErr } = await admin
        .from('knowledge_cards')
        .select('*')
        .eq('id', input.cardId)
        .eq('user_id', userId)
        .maybeSingle();
      if (cardFetchErr) {
        return { ok: false, ...mapSrsErrorToClient(cardFetchErr, '读取记忆卡状态失败。') };
      }
      if (!currentCardRow) {
        return { ok: false, status: 404, error: '未找到对应的记忆卡记录或无权访问。' };
      }
      return {
        ok: true,
        card: normalizeCardRow(currentCardRow as RawKnowledgeCardRow, new Date()),
        idempotent: true,
      };
    }
  }

  // 2. 读取卡片并校验归属权与状态
  const { data: cardRow, error: fetchErr } = await admin
    .from('knowledge_cards')
    .select('*')
    .eq('id', input.cardId)
    .eq('user_id', userId)
    .maybeSingle();

  if (fetchErr) {
    return { ok: false, ...mapSrsErrorToClient(fetchErr, '读取待复习记忆卡失败。') };
  }
  if (!cardRow) {
    return { ok: false, status: 404, error: '未找到对应的记忆卡记录或无权访问。' };
  }

  const card = normalizeCardRow(cardRow as RawKnowledgeCardRow);
  if (card.card_status === 'archived') {
    return { ok: false, status: 409, error: '已归档的记忆卡不能提交复习，请先恢复为启用状态。' };
  }

  // 3. 调用前后端共享纯函数 scheduleCard 计算下一调度状态
  const scheduled = scheduleCard(card, input.rating, input.reviewedAt, {
    leechThreshold,
  });

  // 4. 调用数据库原子 RPC 落库（service_role 下显式传 p_user_id 做归属校验）
  const { data: rpcData, error: rpcError } = await admin.rpc('srs_submit_review', {
    p_card_id: card.id,
    p_rating: input.rating,
    p_next_state: scheduled.next.srs_state,
    p_next_learning_step: scheduled.next.learning_step,
    p_next_ease: scheduled.next.ease_factor,
    p_next_interval_days: scheduled.next.interval_days,
    p_next_reps: scheduled.next.reps,
    p_next_lapses: scheduled.next.lapses,
    p_is_leech: scheduled.next.is_leech,
    p_next_due_date: scheduled.next.due_date,
    p_next_due_at: scheduled.next.due_at,
    p_elapsed_days: scheduled.review.elapsed_days,
    p_duration_ms: input.durationMs,
    p_study_date: scheduled.review.study_date,
    p_client_review_id: input.clientReviewId,
    p_reviewed_at: scheduled.review.reviewed_at,
    p_user_id: userId,
  });

  if (rpcError) {
    return { ok: false, ...mapSrsErrorToClient(rpcError, '提交复习记录失败，请稍后重试。') };
  }

  // 兼容 RPC 返回单行对象（RETURNS public.knowledge_cards）或数组（SETOF）两种形状
  const rawReturned: unknown = Array.isArray(rpcData) ? rpcData[0] : rpcData;
  if (!isRecord(rawReturned) || typeof rawReturned.id !== 'string') {
    return { ok: false, status: 500, error: '复习记录已提交，但读取更新后的卡片状态失败。' };
  }

  const updatedCard = normalizeCardRow(
    rawReturned as unknown as RawKnowledgeCardRow,
    new Date()
  );
  // 若并发命中 RPC 内幂等去重，返回的 last_reviewed_at 与本次预期不一致则标记 idempotent
  const wasConcurrentIdempotent =
    Boolean(input.clientReviewId) &&
    updatedCard.last_reviewed_at !== scheduled.review.reviewed_at &&
    updatedCard.due_at === card.due_at;

  return {
    ok: true,
    card: updatedCard,
    idempotent: wasConcurrentIdempotent,
  };
}

// =============================================================================
// 路由注册入口：registerSrsRoutes(app, deps)
// =============================================================================

export function registerSrsRoutes(app: Express, deps?: RegisterSrsRoutesDeps): void {
  const logger: Pick<Console, 'warn' | 'error'> = deps?.logger ?? console;

  // ---------------------------------------------------------------------------
  // 1. GET /api/srs/queue — 获取今日复习队列与队列统计
  // ---------------------------------------------------------------------------
  app.get('/api/srs/queue', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const subject = getQueryString(req.query.subject);
      const subModule = getQueryString(req.query.sub_module);
      const chapter = getQueryString(req.query.chapter);
      const mixModeRaw = getQueryString(req.query.mixMode ?? req.query.mix_mode) || 'mix';
      const extraNewRaw = getQueryString(req.query.extraNew ?? req.query.extra_new);

      if (subject.length > MAX_SUBJECT_LEN) {
        res.status(400).json({ error: `subject 长度不能超过 ${MAX_SUBJECT_LEN} 字符。` });
        return;
      }
      if (subModule.length > MAX_SUB_MODULE_LEN) {
        res.status(400).json({ error: `sub_module 长度不能超过 ${MAX_SUB_MODULE_LEN} 字符。` });
        return;
      }
      if (chapter.length > MAX_CHAPTER_LEN) {
        res.status(400).json({ error: `chapter 长度不能超过 ${MAX_CHAPTER_LEN} 字符。` });
        return;
      }
      if (!VALID_QUEUE_MIX_MODES.has(mixModeRaw)) {
        res.status(400).json({ error: 'mixMode 须为 due / new / mix 之一。' });
        return;
      }
      const mixMode = mixModeRaw as 'due' | 'new' | 'mix';

      let extraNew = 0;
      if (extraNewRaw !== '') {
        const parsed = Number(extraNewRaw);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_EXTRA_NEW) {
          res.status(400).json({ error: `extraNew 须为 0~${MAX_EXTRA_NEW} 之间的整数。` });
          return;
        }
        extraNew = parsed;
      }

      const now = new Date();
      const nowMs = now.getTime();
      const todayCst = ymdCst(now);
      const admin = getAdminSupabase();

      // 并行加载：用户偏好、今日复习日志（按 UTC+8 study_date 统计）、候选 active 卡片
      const [prefs, todayReviews, activeCardRows] = await Promise.all([
        loadUserSrsPrefs(userId),
        fetchPaginatedRows<ReviewTodayRow>(async (from, to) => {
          const result = await admin
            .from('knowledge_card_reviews')
            .select('card_id, prev_state')
            .eq('user_id', userId)
            .eq('study_date', todayCst)
            .order('reviewed_at', { ascending: true })
            .range(from, to);
          return {
            data: result.data as ReviewTodayRow[] | null,
            error: extractPgError(result.error),
          };
        }),
        fetchPaginatedRows<RawKnowledgeCardRow>(async (from, to) => {
          let query = admin
            .from('knowledge_cards')
            .select('*')
            .eq('user_id', userId)
            .eq('card_status', 'active');

          if (subject) query = query.eq('subject', subject);
          if (subModule) query = query.eq('sub_module', subModule);
          if (chapter) query = query.eq('chapter', chapter);

          const result = await query
            .order('due_at', { ascending: true })
            .order('created_at', { ascending: true })
            .range(from, to);
          return {
            data: result.data as RawKnowledgeCardRow[] | null,
            error: extractPgError(result.error),
          };
        }),
      ]);

      // 口径说明（均按账号全局的 UTC+8 今日 study_date 统计，避免切科目筛选绕过每日限额）：
      // - reviewed_today：今日总复习提交次数（含 learning/relearning 回流复习）；
      // - new_introduced_today：今日由 new 状态首次进入学习的去重卡片数（按 prev_state='new' 的 card_id 去重）；
      // - reviewReviewedToday：今日从 review 状态完成复习的次数，用于扣减 prefs.daily_review_limit。
      const reviewedToday = todayReviews.length;
      const introducedNewCardIds = new Set<string>();
      let reviewReviewedToday = 0;
      for (const rev of todayReviews) {
        if (rev.prev_state === 'new') {
          introducedNewCardIds.add(String(rev.card_id));
        } else if (rev.prev_state === 'review') {
          reviewReviewedToday += 1;
        }
      }
      const newIntroducedToday = introducedNewCardIds.size;

      const dueLearning: KnowledgeCard[] = [];
      const overdueReview: KnowledgeCard[] = [];
      const todayReview: KnowledgeCard[] = [];
      const allNew: KnowledgeCard[] = [];

      for (const raw of activeCardRows) {
        const card = normalizeCardRow(raw, now);
        if (card.srs_state === 'new') {
          allNew.push(card);
        } else if (card.srs_state === 'learning' || card.srs_state === 'relearning') {
          if (isNonNewCardDueNow(card, todayCst, nowMs)) {
            dueLearning.push(card);
          }
        } else if (card.srs_state === 'review') {
          if (isNonNewCardDueNow(card, todayCst, nowMs)) {
            if (card.due_date < todayCst) {
              overdueReview.push(card);
            } else {
              todayReview.push(card);
            }
          }
        }
      }

      dueLearning.sort(compareDueAtAsc);
      overdueReview.sort(compareDueAtAsc);
      todayReview.sort(compareDueAtAsc);
      allNew.sort(compareDueAtAsc);

      const allDueReview = [...overdueReview, ...todayReview];
      const remainingReviewQuota = Math.max(0, prefs.daily_review_limit - reviewReviewedToday);
      const selectedReview = allDueReview.slice(0, remainingReviewQuota);
      const hasMoreReview = allDueReview.length > selectedReview.length;

      const remainingNewQuota = Math.max(0, prefs.daily_new_limit - newIntroducedToday) + extraNew;
      const selectedNew = allNew.slice(0, remainingNewQuota);
      const hasMoreNew = allNew.length > selectedNew.length;

      let queueCards: KnowledgeCard[];
      if (mixMode === 'due') {
        queueCards = [...dueLearning, ...selectedReview];
      } else if (mixMode === 'new') {
        queueCards = [...selectedNew];
      } else if (prefs.mix_mode === 'sequential') {
        queueCards = [...dueLearning, ...selectedReview, ...selectedNew];
      } else {
        queueCards = [...dueLearning, ...interleaveCards(selectedReview, selectedNew)];
      }

      const overdueLearningCount = dueLearning.filter((c) => c.due_date < todayCst).length;

      // counts 口径：due_review 包含今日全部到期复习卡（含逾期），overdue_review 为其中逾期部分；
      // total_overdue 包含逾期复习卡与跨日未完成的学习/重学卡；due_new 为今日配额内可学新卡数。
      const counts: SrsQueueCounts = {
        due_learning: dueLearning.length,
        overdue_review: overdueReview.length,
        due_review: allDueReview.length,
        due_new: selectedNew.length,
        reviewed_today: reviewedToday,
        new_introduced_today: newIntroducedToday,
        total_in_queue: queueCards.length,
        total_overdue: overdueReview.length + overdueLearningCount,
      };

      const responseBody: SrsQueueResponse = {
        today: todayCst,
        cards: queueCards,
        counts,
        prefs,
        has_more_review: hasMoreReview,
        has_more_new: hasMoreNew,
      };

      res.json(responseBody);
    } catch (err) {
      handleSrsError(res, err, '获取今日记忆卡复习队列失败。', logger);
    }
  });

  // ---------------------------------------------------------------------------
  // 2. POST /api/srs/reviews — 单条或批量提交翻卡复习结果（支持幂等去重）
  // ---------------------------------------------------------------------------
  app.post('/api/srs/reviews', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const body = isRecord(req.body) ? req.body : {};
      const admin = getAdminSupabase();
      const serverNow = new Date();
      const prefs = await loadUserSrsPrefs(userId);

      // 批量模式：{ items: [...] }（最多 50 条，逐条顺序执行，单条失败不影响整批）
      if ('items' in body) {
        if (!Array.isArray(body.items)) {
          res.status(400).json({ error: 'items 须为数组。' });
          return;
        }
        if (body.items.length === 0 || body.items.length > MAX_REVIEW_BATCH_SIZE) {
          res
            .status(400)
            .json({ error: `批量提交复习记录条数须在 1~${MAX_REVIEW_BATCH_SIZE} 条之间。` });
          return;
        }

        const results: SrsBatchReviewItemResult[] = [];
        let succeeded = 0;
        let failed = 0;

        for (let idx = 0; idx < body.items.length; idx += 1) {
          const rawItem = body.items[idx];
          const rawCardId =
            isRecord(rawItem) && typeof (rawItem.card_id ?? rawItem.cardId) === 'string'
              ? String(rawItem.card_id ?? rawItem.cardId).trim()
              : '';
          const rawCid =
            isRecord(rawItem) &&
            typeof (rawItem.client_review_id ?? rawItem.clientReviewId) === 'string'
              ? String(rawItem.client_review_id ?? rawItem.clientReviewId).trim()
              : '';

          const validated = validateReviewItem(rawItem, serverNow);
          if (!validated.ok) {
            failed += 1;
            results.push({
              index: idx,
              card_id: rawCardId,
              client_review_id: rawCid,
              ok: false,
              error: validated.error,
            });
            continue;
          }

          try {
            const outcome = await executeSingleReviewSubmission({
              admin,
              userId,
              input: validated.value,
              leechThreshold: prefs.leech_threshold,
            });
            if (outcome.ok) {
              succeeded += 1;
              results.push({
                index: idx,
                card_id: validated.value.cardId,
                client_review_id: validated.value.clientReviewId,
                ok: true,
                card: outcome.card,
                idempotent: outcome.idempotent,
              });
            } else {
              failed += 1;
              results.push({
                index: idx,
                card_id: validated.value.cardId,
                client_review_id: validated.value.clientReviewId,
                ok: false,
                error: outcome.error,
              });
            }
          } catch (itemErr) {
            logger.warn(`[srsRoutes] 批量复习第 ${idx} 条异常:`, itemErr);
            const mapped = mapSrsErrorToClient(itemErr, '提交该条复习记录失败。');
            failed += 1;
            results.push({
              index: idx,
              card_id: validated.value.cardId,
              client_review_id: validated.value.clientReviewId,
              ok: false,
              error: mapped.error,
            });
          }
        }

        res.json({ results, succeeded, failed });
        return;
      }

      // 单条模式
      const validated = validateReviewItem(body, serverNow);
      if (!validated.ok) {
        res.status(400).json({ error: validated.error });
        return;
      }

      const outcome = await executeSingleReviewSubmission({
        admin,
        userId,
        input: validated.value,
        leechThreshold: prefs.leech_threshold,
      });

      if (!outcome.ok) {
        if (outcome.srsReady === false) {
          res.status(outcome.status).json({ error: outcome.error, srsReady: false });
          return;
        }
        res.status(outcome.status).json({ error: outcome.error });
        return;
      }

      res.json({
        card: outcome.card,
        idempotent: outcome.idempotent,
      });
    } catch (err) {
      handleSrsError(res, err, '提交记忆卡复习记录失败。', logger);
    }
  });

  // ---------------------------------------------------------------------------
  // 3. GET /api/srs/cards — 卡库分页检索 + 章节树聚合计数
  // ---------------------------------------------------------------------------
  app.get('/api/srs/cards', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const subject = getQueryString(req.query.subject);
      const subModule = getQueryString(req.query.sub_module);
      const chapter = getQueryString(req.query.chapter);
      const statusRaw = getQueryString(req.query.status);
      const isLeechRaw = getQueryString(req.query.isLeech ?? req.query.is_leech).toLowerCase();
      const q = getQueryString(req.query.q);
      const pageRaw = getQueryString(req.query.page);
      const pageSizeRaw = getQueryString(req.query.pageSize ?? req.query.page_size);

      if (subject.length > MAX_SUBJECT_LEN) {
        res.status(400).json({ error: `subject 长度不能超过 ${MAX_SUBJECT_LEN} 字符。` });
        return;
      }
      if (subModule.length > MAX_SUB_MODULE_LEN) {
        res.status(400).json({ error: `sub_module 长度不能超过 ${MAX_SUB_MODULE_LEN} 字符。` });
        return;
      }
      if (chapter.length > MAX_CHAPTER_LEN) {
        res.status(400).json({ error: `chapter 长度不能超过 ${MAX_CHAPTER_LEN} 字符。` });
        return;
      }
      if (statusRaw && statusRaw !== 'all' && !VALID_CARD_STATUSES.has(statusRaw)) {
        res.status(400).json({
          error: 'status 须为 active / draft / suspended / archived / all 之一。',
        });
        return;
      }
      if (q.length > MAX_SEARCH_Q_LEN) {
        res.status(400).json({ error: `检索关键词长度不能超过 ${MAX_SEARCH_Q_LEN} 字符。` });
        return;
      }

      let isLeechFilter: boolean | null = null;
      if (isLeechRaw !== '') {
        if (isLeechRaw === 'true' || isLeechRaw === '1') {
          isLeechFilter = true;
        } else if (isLeechRaw === 'false' || isLeechRaw === '0') {
          isLeechFilter = false;
        } else {
          res.status(400).json({ error: 'isLeech 须为 true / false。' });
          return;
        }
      }

      let page = 1;
      if (pageRaw !== '') {
        const parsed = Number(pageRaw);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10_000) {
          res.status(400).json({ error: 'page 须为正整数。' });
          return;
        }
        page = parsed;
      }

      let pageSize = DEFAULT_PAGE_SIZE;
      if (pageSizeRaw !== '') {
        const parsed = Number(pageSizeRaw);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_PAGE_SIZE) {
          res.status(400).json({ error: `pageSize 须为 1~${MAX_PAGE_SIZE} 之间的整数。` });
          return;
        }
        pageSize = parsed;
      }

      const now = new Date();
      const nowMs = now.getTime();
      const todayCst = ymdCst(now);
      const admin = getAdminSupabase();

      // 章节树始终反映当前用户在所选状态视图（默认除 archived）下的全量结构统计
      const treeRowsPromise = fetchPaginatedRows<TreeProjectionRow>(async (from, to) => {
        let query = admin
          .from('knowledge_cards')
          .select(
            'subject, sub_module, chapter, card_status, srs_state, is_leech, interval_days, due_date, due_at'
          )
          .eq('user_id', userId);

        if (statusRaw === 'archived') {
          query = query.eq('card_status', 'archived');
        } else if (statusRaw && statusRaw !== 'all') {
          query = query.eq('card_status', statusRaw);
        } else if (statusRaw !== 'all') {
          query = query.neq('card_status', 'archived');
        }

        const result = await query.order('id', { ascending: true }).range(from, to);
        return {
          data: result.data as TreeProjectionRow[] | null,
          error: extractPgError(result.error),
        };
      });

      const fromIdx = (page - 1) * pageSize;
      const toIdx = fromIdx + pageSize - 1;

      // 当提供关键词 q 时，因 tags 为 TEXT[] 数组且需防 PostgREST .or() 特殊字符语法注入，
      // 在已按索引条件筛选的结果集上执行大小写不敏感匹配（front / back / tags）再分页
      if (q) {
        const qLower = q.toLowerCase();
        const [treeRows, matchedPool] = await Promise.all([
          treeRowsPromise,
          fetchPaginatedRows<RawKnowledgeCardRow>(async (from, to) => {
            let query = admin
              .from('knowledge_cards')
              .select('*')
              .eq('user_id', userId);

            if (subject) query = query.eq('subject', subject);
            if (subModule) query = query.eq('sub_module', subModule);
            if (chapter) query = query.eq('chapter', chapter);
            if (statusRaw && statusRaw !== 'all') {
              query = query.eq('card_status', statusRaw);
            } else if (!statusRaw) {
              query = query.neq('card_status', 'archived');
            }
            if (isLeechFilter !== null) {
              query = query.eq('is_leech', isLeechFilter);
            }

            const result = await query
              .order('updated_at', { ascending: false })
              .order('created_at', { ascending: false })
              .range(from, to);
            return {
              data: result.data as RawKnowledgeCardRow[] | null,
              error: extractPgError(result.error),
            };
          }),
        ]);

        const filtered = matchedPool.filter((row) => {
          if (String(row.front ?? '').toLowerCase().includes(qLower)) return true;
          if (String(row.back ?? '').toLowerCase().includes(qLower)) return true;
          if (Array.isArray(row.tags)) {
            return row.tags.some((t) => String(t).toLowerCase().includes(qLower));
          }
          return false;
        });

        const pagedCards = filtered
          .slice(fromIdx, fromIdx + pageSize)
          .map((row) => normalizeCardRow(row, now));
        const tree = aggregateChapterTree(treeRows, todayCst, nowMs);

        res.json({
          cards: pagedCards,
          total: filtered.length,
          page,
          pageSize,
          tree,
        });
        return;
      }

      // 无关键词 q：直接走数据库分页 + count=exact
      let listQuery = admin
        .from('knowledge_cards')
        .select('*', { count: 'exact' })
        .eq('user_id', userId);

      if (subject) listQuery = listQuery.eq('subject', subject);
      if (subModule) listQuery = listQuery.eq('sub_module', subModule);
      if (chapter) listQuery = listQuery.eq('chapter', chapter);
      if (statusRaw && statusRaw !== 'all') {
        listQuery = listQuery.eq('card_status', statusRaw);
      } else if (!statusRaw) {
        listQuery = listQuery.neq('card_status', 'archived');
      }
      if (isLeechFilter !== null) {
        listQuery = listQuery.eq('is_leech', isLeechFilter);
      }

      const [treeRows, listRes] = await Promise.all([
        treeRowsPromise,
        listQuery
          .order('updated_at', { ascending: false })
          .order('created_at', { ascending: false })
          .range(fromIdx, toIdx),
      ]);

      if (listRes.error) throw listRes.error;

      const cards = ((listRes.data ?? []) as RawKnowledgeCardRow[]).map((row) =>
        normalizeCardRow(row, now)
      );
      const tree = aggregateChapterTree(treeRows, todayCst, nowMs);

      res.json({
        cards,
        total: listRes.count ?? cards.length,
        page,
        pageSize,
        tree,
      });
    } catch (err) {
      handleSrsError(res, err, '检索知识点记忆卡列表失败。', logger);
    }
  });

  // ---------------------------------------------------------------------------
  // 4A. POST /api/srs/cards — 手动新建单张记忆卡（按 content_hash 去重）
  // ---------------------------------------------------------------------------
  app.post('/api/srs/cards', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const validated = validateCardCreatePayload(req.body, 'manual');
      if (!validated.ok) {
        res.status(400).json({ error: validated.error });
        return;
      }

      const item = validated.value;
      const admin = getAdminSupabase();
      const existingMap = await fetchExistingActiveHashes(admin, userId, [item.content_hash]);
      const existingCard = existingMap.get(item.content_hash);

      if (existingCard) {
        res.status(200).json({
          created: 0,
          skipped: 1,
          card: existingCard,
          cards: [existingCard],
        });
        return;
      }

      const now = new Date();
      const todayCst = ymdCst(now);
      const nowIso = now.toISOString();

      const { data: inserted, error: insertErr } = await admin
        .from('knowledge_cards')
        .insert({
          user_id: userId,
          subject: item.subject,
          sub_module: item.sub_module,
          chapter: item.chapter,
          card_type: item.card_type,
          front: item.front,
          back: item.back,
          hint: item.hint,
          tags: item.tags,
          content_hash: item.content_hash,
          source_type: item.source_type,
          source_excerpt: item.source_excerpt,
          card_status: item.card_status,
          srs_state: 'new',
          learning_step: 0,
          ease_factor: SRS_DEFAULT_EASE,
          interval_days: 0,
          reps: 0,
          lapses: 0,
          is_leech: false,
          due_date: todayCst,
          due_at: nowIso,
        })
        .select('*')
        .single();

      if (insertErr) {
        // 并发写入同 hash 兜底返回已有卡片，保持幂等
        if (insertErr.code === '23505') {
          const retryMap = await fetchExistingActiveHashes(admin, userId, [item.content_hash]);
          const raced = retryMap.get(item.content_hash);
          if (raced) {
            res.status(200).json({
              created: 0,
              skipped: 1,
              card: raced,
              cards: [raced],
            });
            return;
          }
        }
        throw insertErr;
      }

      const createdCard = normalizeCardRow(inserted as RawKnowledgeCardRow, now);
      res.status(201).json({
        created: 1,
        skipped: 0,
        card: createdCard,
        cards: [createdCard],
      });
    } catch (err) {
      handleSrsError(res, err, '创建知识点记忆卡失败。', logger);
    }
  });

  // ---------------------------------------------------------------------------
  // 4B. POST /api/srs/cards/batch — 批量导入记忆卡（最多 200 条，自动去重）
  // ---------------------------------------------------------------------------
  app.post('/api/srs/cards/batch', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const body = isRecord(req.body) ? req.body : {};
      if (!Array.isArray(body.cards)) {
        res.status(400).json({ error: '请求体须包含 cards 数组。' });
        return;
      }
      if (body.cards.length === 0 || body.cards.length > MAX_CARD_BATCH_SIZE) {
        res.status(400).json({ error: `单次批量导入条数须在 1~${MAX_CARD_BATCH_SIZE} 条之间。` });
        return;
      }

      const validatedItems: ValidatedCardInsertInput[] = [];
      for (let idx = 0; idx < body.cards.length; idx += 1) {
        const check = validateCardCreatePayload(body.cards[idx], 'import');
        if (!check.ok) {
          res.status(400).json({ error: `第 ${idx + 1} 张卡片校验失败：${check.error}` });
          return;
        }
        validatedItems.push(check.value);
      }

      // 批内先按 content_hash 去重
      const uniqueInBatch: ValidatedCardInsertInput[] = [];
      const seenInBatch = new Set<string>();
      let skipped = 0;

      for (const item of validatedItems) {
        if (seenInBatch.has(item.content_hash)) {
          skipped += 1;
          continue;
        }
        seenInBatch.add(item.content_hash);
        uniqueInBatch.push(item);
      }

      const admin = getAdminSupabase();
      const existingMap = await fetchExistingActiveHashes(
        admin,
        userId,
        uniqueInBatch.map((c) => c.content_hash)
      );

      const toInsertItems: ValidatedCardInsertInput[] = [];
      for (const item of uniqueInBatch) {
        if (existingMap.has(item.content_hash)) {
          skipped += 1;
        } else {
          toInsertItems.push(item);
        }
      }

      if (toInsertItems.length === 0) {
        res.status(200).json({
          created: 0,
          skipped,
          cards: [],
        });
        return;
      }

      const now = new Date();
      const todayCst = ymdCst(now);
      const nowIso = now.toISOString();

      const insertRows = toInsertItems.map((item) => ({
        user_id: userId,
        subject: item.subject,
        sub_module: item.sub_module,
        chapter: item.chapter,
        card_type: item.card_type,
        front: item.front,
        back: item.back,
        hint: item.hint,
        tags: item.tags,
        content_hash: item.content_hash,
        source_type: item.source_type,
        source_excerpt: item.source_excerpt,
        card_status: item.card_status,
        srs_state: 'new' as const,
        learning_step: 0,
        ease_factor: SRS_DEFAULT_EASE,
        interval_days: 0,
        reps: 0,
        lapses: 0,
        is_leech: false,
        due_date: todayCst,
        due_at: nowIso,
      }));

      const { data: insertedRows, error: insertErr } = await admin
        .from('knowledge_cards')
        .insert(insertRows)
        .select('*');

      if (insertErr) {
        // 若高并发下触发唯一约束冲突，降级逐条插入跳过冲突项，保证不丢失非重复卡
        if (insertErr.code === '23505') {
          const createdCards: KnowledgeCard[] = [];
          for (const row of insertRows) {
            const { data: oneData, error: oneErr } = await admin
              .from('knowledge_cards')
              .insert(row)
              .select('*')
              .single();
            if (oneErr) {
              if (oneErr.code === '23505') {
                skipped += 1;
                continue;
              }
              throw oneErr;
            }
            createdCards.push(normalizeCardRow(oneData as RawKnowledgeCardRow, now));
          }
          res.status(createdCards.length > 0 ? 201 : 200).json({
            created: createdCards.length,
            skipped,
            cards: createdCards,
          });
          return;
        }
        throw insertErr;
      }

      const createdCards = ((insertedRows ?? []) as RawKnowledgeCardRow[]).map((row) =>
        normalizeCardRow(row, now)
      );
      res.status(201).json({
        created: createdCards.length,
        skipped,
        cards: createdCards,
      });
    } catch (err) {
      handleSrsError(res, err, '批量导入知识点记忆卡失败。', logger);
    }
  });

  // ---------------------------------------------------------------------------
  // 5A. POST /api/srs/cards/from-wrong — 从错题模板生成记忆卡（同来源去重）
  // ---------------------------------------------------------------------------
  app.post('/api/srs/cards/from-wrong', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const body = isRecord(req.body) ? req.body : {};
      const rawId = body.id ?? body.wrong_question_id ?? body.wrongQuestionId;
      if (typeof rawId !== 'string' || !UUID_REGEX.test(rawId.trim())) {
        res.status(400).json({ error: '无效的错题 id（须为合法 UUID）。' });
        return;
      }
      const wrongId = rawId.trim();
      const admin = getAdminSupabase();

      // 1. 同一错题已有未归档记忆卡时直接返回，不重复建卡
      const { data: existingCardRow, error: existErr } = await admin
        .from('knowledge_cards')
        .select('*')
        .eq('user_id', userId)
        .eq('source_wrong_question_id', wrongId)
        .neq('card_status', 'archived')
        .maybeSingle();

      if (existErr) throw existErr;
      if (existingCardRow) {
        res.status(200).json({
          card: normalizeCardRow(existingCardRow as RawKnowledgeCardRow, new Date()),
          existed: true,
          created: false,
        });
        return;
      }

      // 2. 查错题及其关联题目（严格按 user_id 隔离）
      const { data: wqData, error: wqErr } = await admin
        .from('wrong_questions')
        .select(
          'id, subject, unit_tag, error_reason, ai_feedback, thought_process, questions!wrong_questions_question_id_fkey(id, q_type, knowledge_point, stem, answer, analysis)'
        )
        .eq('id', wrongId)
        .eq('user_id', userId)
        .maybeSingle();

      if (wqErr) throw wqErr;
      if (!wqData) {
        res.status(404).json({ error: '未找到对应的错题记录或无权访问。' });
        return;
      }

      const wq = wqData as unknown as RawWrongQuestionRow;
      const qObj = unwrapJoinedRow(wq.questions);

      const subject = truncateText(wq.subject || '综合备考', MAX_SUBJECT_LEN) || '综合备考';
      const subModule = '全书综合';
      const chapter =
        truncateText(wq.unit_tag || qObj?.knowledge_point || '未分章节', MAX_CHAPTER_LEN) ||
        '未分章节';

      const stemText = stripControlChars(qObj?.stem ?? '').trim();
      const stemSummary = truncateText(
        stemText || qObj?.knowledge_point || wq.unit_tag || '该错题',
        860
      );
      const front = truncateText(`${stemSummary}\n\n请说明本题的核心考点与解法。`, MAX_FRONT_LEN);

      const backSections: string[] = [];
      const answerText = stripControlChars(qObj?.answer ?? '').trim();
      const analysisText = stripControlChars(qObj?.analysis ?? '').trim();
      const errorReason = stripControlChars(wq.error_reason ?? '').trim();
      const aiFeedback = stripControlChars(wq.ai_feedback ?? '').trim();

      if (answerText) {
        backSections.push(`【参考答案】\n${truncateText(answerText, 1200)}`);
      }
      if (analysisText) {
        backSections.push(`【解析摘要】\n${truncateText(analysisText, 1800)}`);
      }
      if (errorReason) {
        backSections.push(`【错因提醒】${truncateText(errorReason, 300)}`);
      }
      if (aiFeedback) {
        backSections.push(`【诊断要点】\n${truncateText(aiFeedback, 600)}`);
      }

      const back =
        truncateText(backSections.join('\n\n'), MAX_BACK_LEN) ||
        '请结合原错题与解析重新梳理解题步骤与易错点。';

      const kpText = stripControlChars(qObj?.knowledge_point ?? '').trim();
      const hint = kpText ? truncateText(`考点提示：${kpText}`, MAX_HINT_LEN) : '';
      const tags: string[] = [];
      for (const candidate of [kpText, errorReason, '错题转化']) {
        const cleanTag = truncateText(candidate, MAX_TAG_LEN);
        if (cleanTag && !tags.includes(cleanTag)) {
          tags.push(cleanTag);
        }
      }

      const contentHash = computeContentHash(subject, subModule, front);
      const hashMap = await fetchExistingActiveHashes(admin, userId, [contentHash]);
      const existingByHash = hashMap.get(contentHash);
      if (existingByHash) {
        res.status(200).json({
          card: existingByHash,
          existed: true,
          created: false,
        });
        return;
      }

      const now = new Date();
      const todayCst = ymdCst(now);
      const nowIso = now.toISOString();

      const { data: inserted, error: insertErr } = await admin
        .from('knowledge_cards')
        .insert({
          user_id: userId,
          subject,
          sub_module: subModule,
          chapter,
          card_type: 'qa',
          front,
          back,
          hint,
          tags,
          content_hash: contentHash,
          source_type: 'wrong_question',
          source_wrong_question_id: wrongId,
          source_excerpt: truncateText(stemText || kpText, 1000),
          card_status: 'active',
          srs_state: 'new',
          learning_step: 0,
          ease_factor: SRS_DEFAULT_EASE,
          interval_days: 0,
          reps: 0,
          lapses: 0,
          is_leech: false,
          due_date: todayCst,
          due_at: nowIso,
        })
        .select('*')
        .single();

      if (insertErr) {
        if (insertErr.code === '23505') {
          const { data: raced } = await admin
            .from('knowledge_cards')
            .select('*')
            .eq('user_id', userId)
            .eq('source_wrong_question_id', wrongId)
            .neq('card_status', 'archived')
            .maybeSingle();
          if (raced) {
            res.status(200).json({
              card: normalizeCardRow(raced as RawKnowledgeCardRow, now),
              existed: true,
              created: false,
            });
            return;
          }
        }
        throw insertErr;
      }

      res.status(201).json({
        card: normalizeCardRow(inserted as RawKnowledgeCardRow, now),
        existed: false,
        created: true,
      });
    } catch (err) {
      handleSrsError(res, err, '从错题生成记忆卡失败。', logger);
    }
  });

  // ---------------------------------------------------------------------------
  // 5B. POST /api/srs/cards/from-weak-point — 从薄弱点模板生成记忆卡（同来源去重）
  // ---------------------------------------------------------------------------
  app.post(
    '/api/srs/cards/from-weak-point',
    requireAuth,
    async (req: AuthenticatedRequest, res) => {
      try {
        const userId = req.authUser?.id;
        if (!userId) {
          res.status(401).json({ error: '请先登录账号后再执行此操作。' });
          return;
        }

        const body = isRecord(req.body) ? req.body : {};
        const rawId = body.id ?? body.weak_point_id ?? body.weakPointId;
        if (typeof rawId !== 'string' || !UUID_REGEX.test(rawId.trim())) {
          res.status(400).json({ error: '无效的薄弱点 id（须为合法 UUID）。' });
          return;
        }
        const weakPointId = rawId.trim();
        const admin = getAdminSupabase();

        // 1. 同一薄弱点已有未归档记忆卡时直接返回，不重复建卡
        const { data: existingCardRow, error: existErr } = await admin
          .from('knowledge_cards')
          .select('*')
          .eq('user_id', userId)
          .eq('source_weak_point_id', weakPointId)
          .neq('card_status', 'archived')
          .maybeSingle();

        if (existErr) throw existErr;
        if (existingCardRow) {
          res.status(200).json({
            card: normalizeCardRow(existingCardRow as RawKnowledgeCardRow, new Date()),
            existed: true,
            created: false,
          });
          return;
        }

        // 2. 查薄弱点记录（严格按 user_id 隔离）
        const { data: wpData, error: wpErr } = await admin
          .from('weak_points')
          .select('id, subject, sub_module, knowledge_point, hit_count, ai_summary, mastery_score')
          .eq('id', weakPointId)
          .eq('user_id', userId)
          .maybeSingle();

        if (wpErr) throw wpErr;
        if (!wpData) {
          res.status(404).json({ error: '未找到对应的薄弱点记录或无权访问。' });
          return;
        }

        const wp = wpData as unknown as RawWeakPointRow;
        const subject = truncateText(wp.subject || '综合备考', MAX_SUBJECT_LEN) || '综合备考';
        const subModule =
          truncateText(wp.sub_module || '全书综合', MAX_SUB_MODULE_LEN) || '全书综合';
        const chapter =
          truncateText(wp.sub_module || '未分章节', MAX_CHAPTER_LEN) || '未分章节';
        const kp = truncateText(wp.knowledge_point || '核心薄弱知识点', 800) || '核心薄弱知识点';

        const front = truncateText(
          `请阐述【${kp}】的核心定义、解题要点与常见易错坑。`,
          MAX_FRONT_LEN
        );
        const aiSummary = stripControlChars(wp.ai_summary ?? '').trim();
        const back =
          truncateText(aiSummary, MAX_BACK_LEN) ||
          truncateText(
            `【薄弱考点】${kp}\n【所属模块】${subModule}\n【当前掌握度】${
              wp.mastery_score ?? 0
            }%（命中 ${wp.hit_count ?? 1} 次），建议补充整理该考点的关键结论与避坑步骤。`,
            MAX_BACK_LEN
          );

        const hint = truncateText(`所属模块：${subModule}`, MAX_HINT_LEN);
        const tags: string[] = [];
        for (const candidate of [subModule, '薄弱点']) {
          const cleanTag = truncateText(candidate, MAX_TAG_LEN);
          if (cleanTag && !tags.includes(cleanTag)) {
            tags.push(cleanTag);
          }
        }

        const contentHash = computeContentHash(subject, subModule, front);
        const hashMap = await fetchExistingActiveHashes(admin, userId, [contentHash]);
        const existingByHash = hashMap.get(contentHash);
        if (existingByHash) {
          res.status(200).json({
            card: existingByHash,
            existed: true,
            created: false,
          });
          return;
        }

        const now = new Date();
        const todayCst = ymdCst(now);
        const nowIso = now.toISOString();

        const { data: inserted, error: insertErr } = await admin
          .from('knowledge_cards')
          .insert({
            user_id: userId,
            subject,
            sub_module: subModule,
            chapter,
            card_type: 'qa',
            front,
            back,
            hint,
            tags,
            content_hash: contentHash,
            source_type: 'weak_point',
            source_weak_point_id: weakPointId,
            source_excerpt: truncateText(aiSummary || kp, 1000),
            card_status: 'active',
            srs_state: 'new',
            learning_step: 0,
            ease_factor: SRS_DEFAULT_EASE,
            interval_days: 0,
            reps: 0,
            lapses: 0,
            is_leech: false,
            due_date: todayCst,
            due_at: nowIso,
          })
          .select('*')
          .single();

        if (insertErr) {
          if (insertErr.code === '23505') {
            const { data: raced } = await admin
              .from('knowledge_cards')
              .select('*')
              .eq('user_id', userId)
              .eq('source_weak_point_id', weakPointId)
              .neq('card_status', 'archived')
              .maybeSingle();
            if (raced) {
              res.status(200).json({
                card: normalizeCardRow(raced as RawKnowledgeCardRow, now),
                existed: true,
                created: false,
              });
              return;
            }
          }
          throw insertErr;
        }

        res.status(201).json({
          card: normalizeCardRow(inserted as RawKnowledgeCardRow, now),
          existed: false,
          created: true,
        });
      } catch (err) {
        handleSrsError(res, err, '从薄弱点生成记忆卡失败。', logger);
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 6. PATCH /api/srs/cards/:id — 编辑卡片内容、状态或重置学习进度
  // ---------------------------------------------------------------------------
  app.patch('/api/srs/cards/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的记忆卡 id（须为合法 UUID）。' });
        return;
      }

      const body = isRecord(req.body) ? req.body : {};
      if ('user_id' in body || 'userId' in body) {
        res.status(400).json({ error: '不允许修改记忆卡的归属用户。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: existingRow, error: fetchErr } = await admin
        .from('knowledge_cards')
        .select('*')
        .eq('id', id)
        .eq('user_id', userId)
        .maybeSingle();

      if (fetchErr) throw fetchErr;
      if (!existingRow) {
        res.status(404).json({ error: '未找到对应的记忆卡记录或无权操作。' });
        return;
      }

      const existing = normalizeCardRow(existingRow as RawKnowledgeCardRow);

      // 不允许修改科目（避免跨科重算哈希与章节树错位）
      if ('subject' in body && body.subject !== undefined) {
        if (
          typeof body.subject !== 'string' ||
          stripControlChars(body.subject).trim() !== existing.subject
        ) {
          res.status(400).json({ error: '暂不支持修改记忆卡所属科目。' });
          return;
        }
      }

      const updates: Record<string, unknown> = {};
      let nextFront = existing.front;
      let nextSubModule = existing.sub_module;
      let hashNeedsRecompute = false;

      if ('front' in body && body.front !== undefined) {
        if (typeof body.front !== 'string') {
          res.status(400).json({ error: 'front 须为字符串。' });
          return;
        }
        const cleaned = stripControlChars(body.front).trim();
        if (cleaned.length < 1 || cleaned.length > MAX_FRONT_LEN) {
          res.status(400).json({ error: `front 长度须在 1~${MAX_FRONT_LEN} 字符之间。` });
          return;
        }
        updates.front = cleaned;
        nextFront = cleaned;
        hashNeedsRecompute = true;
      }

      if ('back' in body && body.back !== undefined) {
        if (typeof body.back !== 'string') {
          res.status(400).json({ error: 'back 须为字符串。' });
          return;
        }
        const cleaned = stripControlChars(body.back).trim();
        if (cleaned.length < 1 || cleaned.length > MAX_BACK_LEN) {
          res.status(400).json({ error: `back 长度须在 1~${MAX_BACK_LEN} 字符之间。` });
          return;
        }
        updates.back = cleaned;
      }

      if ('hint' in body && body.hint !== undefined) {
        if (typeof body.hint !== 'string') {
          res.status(400).json({ error: 'hint 须为字符串。' });
          return;
        }
        const cleaned = stripControlChars(body.hint).trim();
        if (cleaned.length > MAX_HINT_LEN) {
          res.status(400).json({ error: `hint 长度不能超过 ${MAX_HINT_LEN} 字符。` });
          return;
        }
        updates.hint = cleaned;
      }

      if ('tags' in body && body.tags !== undefined) {
        const tagsRes = validateTagsInput(body.tags);
        if (!tagsRes.ok) {
          res.status(400).json({ error: tagsRes.error });
          return;
        }
        updates.tags = tagsRes.tags;
      }

      if ('chapter' in body && body.chapter !== undefined) {
        if (typeof body.chapter !== 'string') {
          res.status(400).json({ error: 'chapter 须为字符串。' });
          return;
        }
        const cleaned = stripControlChars(body.chapter).trim();
        if (cleaned.length > MAX_CHAPTER_LEN) {
          res.status(400).json({ error: `chapter 长度不能超过 ${MAX_CHAPTER_LEN} 字符。` });
          return;
        }
        updates.chapter = cleaned || '未分章节';
      }

      if ('sub_module' in body && body.sub_module !== undefined) {
        if (typeof body.sub_module !== 'string') {
          res.status(400).json({ error: 'sub_module 须为字符串。' });
          return;
        }
        const cleaned = stripControlChars(body.sub_module).trim();
        if (cleaned.length > MAX_SUB_MODULE_LEN) {
          res.status(400).json({ error: `sub_module 长度不能超过 ${MAX_SUB_MODULE_LEN} 字符。` });
          return;
        }
        const resolved = cleaned || '全书综合';
        updates.sub_module = resolved;
        nextSubModule = resolved;
        hashNeedsRecompute = true;
      }

      if ('card_type' in body && body.card_type !== undefined) {
        if (typeof body.card_type !== 'string' || !VALID_CARD_TYPES.has(body.card_type)) {
          res.status(400).json({ error: 'card_type 须为 qa / cloze / contrast / formula 之一。' });
          return;
        }
        updates.card_type = body.card_type;
      }

      if ('card_status' in body && body.card_status !== undefined) {
        if (typeof body.card_status !== 'string' || !VALID_PATCH_STATUSES.has(body.card_status)) {
          res.status(400).json({ error: 'card_status 须为 active / suspended / archived 之一。' });
          return;
        }
        updates.card_status = body.card_status;
      }

      const rawReset = body.resetProgress ?? body.reset_progress;
      if (rawReset !== undefined) {
        if (typeof rawReset !== 'boolean') {
          res.status(400).json({ error: 'resetProgress 须为布尔值。' });
          return;
        }
        if (rawReset) {
          const now = new Date();
          updates.srs_state = 'new';
          updates.learning_step = 0;
          updates.ease_factor = SRS_DEFAULT_EASE;
          updates.interval_days = 0;
          updates.reps = 0;
          updates.lapses = 0;
          updates.is_leech = false;
          updates.due_date = ymdCst(now);
          updates.due_at = now.toISOString();
          updates.last_reviewed_at = null;
        }
      }

      if (hashNeedsRecompute) {
        updates.content_hash = computeContentHash(existing.subject, nextSubModule, nextFront);
      }

      if (Object.keys(updates).length === 0) {
        res.status(400).json({ error: '请至少提供一个合法的可更新字段。' });
        return;
      }

      const { data: updatedRow, error: updateErr } = await admin
        .from('knowledge_cards')
        .update(updates)
        .eq('id', id)
        .eq('user_id', userId)
        .select('*')
        .single();

      if (updateErr) throw updateErr;

      res.json({
        card: normalizeCardRow(updatedRow as RawKnowledgeCardRow, new Date()),
      });
    } catch (err) {
      handleSrsError(res, err, '更新知识点记忆卡失败。', logger);
    }
  });

  // ---------------------------------------------------------------------------
  // 7. DELETE /api/srs/cards/:id — 删除本人记忆卡（数据库外键级联删除复习日志）
  // ---------------------------------------------------------------------------
  app.delete('/api/srs/cards/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的记忆卡 id（须为合法 UUID）。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: deleted, error } = await admin
        .from('knowledge_cards')
        .delete()
        .eq('id', id)
        .eq('user_id', userId)
        .select('id')
        .maybeSingle();

      if (error) throw error;
      if (!deleted) {
        res.status(404).json({ error: '未找到对应的记忆卡记录或无权删除。' });
        return;
      }

      res.json({ ok: true, id: String((deleted as { id: string }).id) });
    } catch (err) {
      handleSrsError(res, err, '删除知识点记忆卡失败。', logger);
    }
  });

  // ---------------------------------------------------------------------------
  // 8. GET /api/srs/stats — 统计总览、7/30 天记忆保持率、分科与分章节统计
  // ---------------------------------------------------------------------------
  app.get('/api/srs/stats', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const subject = getQueryString(req.query.subject);
      if (subject.length > MAX_SUBJECT_LEN) {
        res.status(400).json({ error: `subject 长度不能超过 ${MAX_SUBJECT_LEN} 字符。` });
        return;
      }

      const now = new Date();
      const nowMs = now.getTime();
      const todayCst = ymdCst(now);
      const since7d = addDaysCst(todayCst, -6);
      const since30d = addDaysCst(todayCst, -29);
      const admin = getAdminSupabase();

      const [cardRows, reviewRows30d] = await Promise.all([
        // 统计未归档记忆卡集合，避免已归档废卡干扰总量与分科统计
        fetchPaginatedRows<TreeProjectionRow>(async (from, to) => {
          let query = admin
            .from('knowledge_cards')
            .select(
              'subject, sub_module, chapter, card_status, srs_state, is_leech, interval_days, due_date, due_at'
            )
            .eq('user_id', userId)
            .neq('card_status', 'archived');

          if (subject) query = query.eq('subject', subject);

          const result = await query.order('id', { ascending: true }).range(from, to);
          return {
            data: result.data as TreeProjectionRow[] | null,
            error: extractPgError(result.error),
          };
        }),
        fetchPaginatedRows<ReviewStatsRow>(async (from, to) => {
          let query = admin
            .from('knowledge_card_reviews')
            .select('rating, study_date, subject')
            .eq('user_id', userId)
            .gte('study_date', since30d);

          if (subject) query = query.eq('subject', subject);

          const result = await query
            .order('study_date', { ascending: false })
            .order('id', { ascending: true })
            .range(from, to);
          return {
            data: result.data as ReviewStatsRow[] | null,
            error: extractPgError(result.error),
          };
        }),
      ]);

      let totalCards = 0;
      let activeCards = 0;
      let matureCards = 0;
      let leechCards = 0;
      let dueToday = 0;

      const subjectMap = new Map<string, SrsSubjectStatsItem>();

      for (const row of cardRows) {
        totalCards += 1;
        const cardStatus: KnowledgeCardStatus = VALID_CARD_STATUSES.has(row.card_status)
          ? (row.card_status as KnowledgeCardStatus)
          : 'active';
        const srsState: SrsState =
          row.srs_state === 'learning' ||
          row.srs_state === 'review' ||
          row.srs_state === 'relearning'
            ? row.srs_state
            : 'new';
        const intervalDays = Math.max(0, Math.round(toSafeNumber(row.interval_days, 0)));
        const isActive = cardStatus === 'active';
        const isMature = isActive && intervalDays >= 21;
        const isLeech = Boolean(row.is_leech);
        const isDue = isNonNewCardDueNow(
          {
            card_status: cardStatus,
            srs_state: srsState,
            due_date: String(row.due_date).slice(0, 10),
            due_at: String(row.due_at),
          },
          todayCst,
          nowMs
        );

        if (isActive) activeCards += 1;
        if (isMature) matureCards += 1;
        if (isLeech) leechCards += 1;
        if (isDue) dueToday += 1;

        const subjKey = String(row.subject || '综合备考');
        let subjAgg = subjectMap.get(subjKey);
        if (!subjAgg) {
          subjAgg = {
            subject: subjKey,
            total: 0,
            active: 0,
            due: 0,
            new_count: 0,
            mature: 0,
            leech: 0,
          };
          subjectMap.set(subjKey, subjAgg);
        }
        subjAgg.total += 1;
        if (isActive) subjAgg.active += 1;
        if (isDue) subjAgg.due += 1;
        if (srsState === 'new') subjAgg.new_count += 1;
        if (isMature) subjAgg.mature += 1;
        if (isLeech) subjAgg.leech += 1;
      }

      // 7/30 天记忆保持率统计口径：
      // 按 UTC+8 study_date 落入最近 7 天（含今天）/ 最近 30 天（含今天）的 knowledge_card_reviews 记录，
      // 以 rating !== 'again'（即 hard 或 good）占比粗算记忆保持率，保留 4 位小数；无样本时返回 null。
      let reviews7d = 0;
      let pass7d = 0;
      let reviews30d = 0;
      let pass30d = 0;

      for (const rev of reviewRows30d) {
        const d = String(rev.study_date).slice(0, 10);
        const passed = rev.rating !== 'again';
        if (d >= since30d) {
          reviews30d += 1;
          if (passed) pass30d += 1;
        }
        if (d >= since7d) {
          reviews7d += 1;
          if (passed) pass7d += 1;
        }
      }

      const retention7d =
        reviews7d > 0 ? Math.round((pass7d / reviews7d) * 10000) / 10000 : null;
      const retention30d =
        reviews30d > 0 ? Math.round((pass30d / reviews30d) * 10000) / 10000 : null;

      const bySubject = Array.from(subjectMap.values()).sort(
        (a, b) => b.total - a.total || a.subject.localeCompare(b.subject, 'zh-CN')
      );
      const byChapter = aggregateChapterTree(cardRows, todayCst, nowMs);

      res.json({
        totalCards,
        activeCards,
        matureCards,
        leechCards,
        dueToday,
        retention7d,
        retention30d,
        reviews7d,
        reviews30d,
        bySubject,
        byChapter,
      });
    } catch (err) {
      handleSrsError(res, err, '获取知识点记忆卡统计数据失败。', logger);
    }
  });

  // ---------------------------------------------------------------------------
  // 9A. GET /api/srs/prefs — 读取用户 SRS 每日限额与偏好
  // ---------------------------------------------------------------------------
  app.get('/api/srs/prefs', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const prefs = await loadUserSrsPrefs(userId);
      res.json({ prefs });
    } catch (err) {
      handleSrsError(res, err, '读取记忆卡学习偏好失败。', logger);
    }
  });

  // ---------------------------------------------------------------------------
  // 9B. PUT /api/srs/prefs — 更新用户 SRS 每日限额与偏好（严格范围校验）
  // ---------------------------------------------------------------------------
  app.put('/api/srs/prefs', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const body = isRecord(req.body) ? req.body : {};
      const patch: Partial<SrsPrefs> = {};

      const rawDailyNew = body.daily_new_limit ?? body.dailyNewLimit;
      if (rawDailyNew !== undefined) {
        const parsed = Number(rawDailyNew);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 200) {
          res.status(400).json({ error: 'daily_new_limit 须为 0~200 之间的整数。' });
          return;
        }
        patch.daily_new_limit = parsed;
      }

      const rawDailyReview = body.daily_review_limit ?? body.dailyReviewLimit;
      if (rawDailyReview !== undefined) {
        const parsed = Number(rawDailyReview);
        if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000) {
          res.status(400).json({ error: 'daily_review_limit 须为 1~1000 之间的整数。' });
          return;
        }
        patch.daily_review_limit = parsed;
      }

      const rawLeechThreshold = body.leech_threshold ?? body.leechThreshold;
      if (rawLeechThreshold !== undefined) {
        const parsed = Number(rawLeechThreshold);
        if (!Number.isInteger(parsed) || parsed < 2 || parsed > 20) {
          res.status(400).json({ error: 'leech_threshold 须为 2~20 之间的整数。' });
          return;
        }
        patch.leech_threshold = parsed;
      }

      const rawMixMode = body.mix_mode ?? body.mixMode;
      if (rawMixMode !== undefined) {
        if (typeof rawMixMode !== 'string' || !VALID_PREFS_MIX_MODES.has(rawMixMode)) {
          res.status(400).json({ error: 'mix_mode 须为 interleaved 或 sequential。' });
          return;
        }
        patch.mix_mode = rawMixMode as 'interleaved' | 'sequential';
      }

      if (Object.keys(patch).length === 0) {
        res.status(400).json({ error: '请至少提供一个需要更新的偏好设置项。' });
        return;
      }

      const prefs = await saveUserSrsPrefs(userId, patch);
      res.json({ prefs });
    } catch (err) {
      handleSrsError(res, err, '保存记忆卡学习偏好失败。', logger);
    }
  });

  // ===========================================================================
  // Phase 2A：AI 从教辅章节异步提炼知识点草稿卡 + 批量审阅发布/丢弃
  // ===========================================================================

  const aiLimiter: RequestHandler =
    deps?.heavyAiRateLimiter || ((_req, _res, next) => next());

  interface SrsExtractJobState {
    id: string;
    userId: string;
    materialId: string;
    chapters: string[];
    status: 'running' | 'done' | 'error';
    processedChunks: number;
    totalChunks: number;
    truncatedChunks: number;
    draftCount: number;
    skippedCount: number;
    draftCardIds: string[];
    materialTitle: string;
    subject: string;
    subModule: string;
    stageLabel: string;
    usedProvider: string;
    error: string;
    createdAt: string;
    updatedAtMs: number;
  }

  const extractJobs = new Map<string, SrsExtractJobState>();
  const EXTRACT_JOB_TTL_MS = 60 * 60 * 1000;

  const pruneExtractJobs = () => {
    const cutoff = Date.now() - EXTRACT_JOB_TTL_MS;
    for (const [id, job] of extractJobs.entries()) {
      if (job.updatedAtMs < cutoff) {
        extractJobs.delete(id);
      }
    }
  };

  // 10. POST /api/srs/extract-from-material — 异步从教辅章节提炼草稿记忆卡
  app.post(
    '/api/srs/extract-from-material',
    requireAuth,
    aiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        pruneExtractJobs();
        const userId = req.authUser?.id;
        if (!userId) {
          res.status(401).json({ error: '请先登录账号后再执行此操作。' });
          return;
        }

        const body = isRecord(req.body) ? req.body : {};
        const materialId = typeof body.materialId === 'string' ? body.materialId.trim() : '';
        if (!UUID_REGEX.test(materialId)) {
          res.status(400).json({ error: '请选择有效的教辅文档（materialId）。' });
          return;
        }

        const rawChapters = Array.isArray(body.chapters) ? body.chapters : [];
        const chapters = Array.from(
          new Set(
            rawChapters
              .filter((c): c is string => typeof c === 'string')
              .map((c) => stripControlChars(c).trim())
              .filter(Boolean)
          )
        );
        if (chapters.length === 0 || chapters.length > MAX_EXTRACT_CHAPTERS) {
          res.status(400).json({
            error: `单次请选择 1~${MAX_EXTRACT_CHAPTERS} 个章节进行知识点提炼。`,
          });
          return;
        }

        const subModule =
          typeof body.subModule === 'string'
            ? stripControlChars(body.subModule).trim().slice(0, MAX_SUB_MODULE_LEN)
            : undefined;
        const rawTarget = Number(body.targetCards ?? body.maxCards);
        const targetCards = Number.isFinite(rawTarget)
          ? Math.max(MIN_TARGET_CARDS, Math.min(MAX_TARGET_CARDS, Math.round(rawTarget)))
          : 16;

        const rawCardTypes = Array.isArray(body.cardTypes) ? body.cardTypes : [];
        const cardTypes = rawCardTypes.filter(
          (t): t is KnowledgeCardType => typeof t === 'string' && VALID_CARD_TYPES.has(t)
        );

        const providerChoice: ProviderChoice =
          body.providerChoice === 'gemini' || body.providerChoice === 'openai_compatible'
            ? body.providerChoice
            : 'auto';

        const admin = getAdminSupabase();
        const { data: matRow, error: matErr } = await admin
          .from('materials')
          .select('id, filename, book_name, subject, unit_tag')
          .eq('id', materialId)
          .eq('user_id', userId)
          .maybeSingle();

        if (matErr || !matRow) {
          res.status(404).json({ error: '未找到对应的教辅文档或无权访问。' });
          return;
        }

        const materialTitle = String(matRow.book_name || matRow.filename || '教辅资料');
        const jobId = randomUUID();
        const nowIso = new Date().toISOString();

        const job: SrsExtractJobState = {
          id: jobId,
          userId,
          materialId,
          chapters,
          status: 'running',
          processedChunks: 0,
          totalChunks: 0,
          truncatedChunks: 0,
          draftCount: 0,
          skippedCount: 0,
          draftCardIds: [],
          materialTitle,
          subject: String(matRow.subject || '综合备考'),
          subModule: subModule || String(matRow.unit_tag || '全书综合'),
          stageLabel: `正在读取《${materialTitle}》所选章节切片...`,
          usedProvider: '',
          error: '',
          createdAt: nowIso,
          updatedAtMs: Date.now(),
        };
        extractJobs.set(jobId, job);

        // 同步持久化到 background_jobs（job_type='srs_extract'），表未就绪时静默跳过
        void (async () => {
          try {
            await admin.from('background_jobs').insert({
              id: jobId,
              user_id: userId,
              job_type: 'srs_extract',
              status: 'running',
              title: `提炼知识点卡：${materialTitle}（${chapters.join('、')}）`.slice(0, 180),
              payload_json: {
                materialId,
                chapters,
                subModule: job.subModule,
                targetCards,
              },
              result_json: {},
            });
          } catch {
            // Non-fatal
          }
        })();

        void (async () => {
          try {
            const result = await extractCardsFromMaterialWorkflow({
              userId,
              materialId,
              chapters,
              subModule,
              targetCards,
              cardTypes: cardTypes.length > 0 ? cardTypes : undefined,
              providerChoice,
              onProgress: (info) => {
                job.processedChunks = info.processedChunks;
                job.totalChunks = info.totalChunks;
                job.draftCount = info.draftCount;
                job.stageLabel = info.stageLabel;
                job.updatedAtMs = Date.now();
              },
            });

            job.status = 'done';
            job.processedChunks = result.processedChunks;
            job.totalChunks = result.totalChunks;
            job.truncatedChunks = result.truncatedChunks;
            job.draftCount = result.draftCount;
            job.skippedCount = result.skippedCount;
            job.draftCardIds = result.draftCardIds;
            job.usedProvider = result.usedProvider;
            job.stageLabel = `提炼完成：生成 ${result.draftCount} 张草稿卡（跳过重复 ${result.skippedCount} 张）`;
            job.updatedAtMs = Date.now();

            try {
              await admin
                .from('background_jobs')
                .update({
                  status: 'done',
                  result_json: {
                    materialTitle: result.materialTitle,
                    subject: result.subject,
                    subModule: result.subModule,
                    draftCardIds: result.draftCardIds,
                    draftCount: result.draftCount,
                    skippedCount: result.skippedCount,
                    processedChunks: result.processedChunks,
                    totalChunks: result.totalChunks,
                    truncatedChunks: result.truncatedChunks,
                    usedProvider: result.usedProvider,
                  },
                  updated_at: new Date().toISOString(),
                })
                .eq('id', jobId)
                .eq('user_id', userId);
            } catch {
              // Non-fatal
            }
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : 'AI 提炼知识点卡失败';
            job.status = 'error';
            job.error = errMsg;
            job.stageLabel = '提炼中断';
            job.updatedAtMs = Date.now();

            try {
              await admin
                .from('background_jobs')
                .update({
                  status: 'error',
                  error_message: errMsg.slice(0, 500),
                  updated_at: new Date().toISOString(),
                })
                .eq('id', jobId)
                .eq('user_id', userId);
            } catch {
              // Non-fatal
            }
          }
        })();

        res.status(202).json({
          jobId,
          job: {
            id: job.id,
            status: job.status,
            materialId: job.materialId,
            materialTitle: job.materialTitle,
            subject: job.subject,
            subModule: job.subModule,
            chapters: job.chapters,
            processedChunks: job.processedChunks,
            totalChunks: job.totalChunks,
            truncatedChunks: job.truncatedChunks,
            draftCount: job.draftCount,
            skippedCount: job.skippedCount,
            stageLabel: job.stageLabel,
            usedProvider: job.usedProvider,
            error: job.error,
          },
        });
      } catch (err) {
        handleSrsError(res, err, '发起教辅知识点提炼任务失败。', logger);
      }
    }
  );

  // 11. GET /api/srs/extract-jobs/:id — 轮询提炼任务进度与草稿卡片列表
  app.get('/api/srs/extract-jobs/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      pruneExtractJobs();
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const jobId = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(jobId)) {
        res.status(400).json({ error: '无效的任务 ID。' });
        return;
      }

      const admin = getAdminSupabase();
      const mem = extractJobs.get(jobId);

      if (mem) {
        if (mem.userId !== userId) {
          res.status(404).json({ error: '未找到对应的提炼任务。' });
          return;
        }
        let draftCards: KnowledgeCard[] = [];
        if (mem.status === 'done' && mem.draftCardIds.length > 0) {
          const { data: rows } = await admin
            .from('knowledge_cards')
            .select('*')
            .eq('user_id', userId)
            .in('id', mem.draftCardIds)
            .eq('card_status', 'draft')
            .order('created_at', { ascending: true });
          draftCards = ((rows || []) as RawKnowledgeCardRow[]).map((r) => normalizeCardRow(r));
        }
        res.json({
          job: {
            id: mem.id,
            status: mem.status,
            materialId: mem.materialId,
            materialTitle: mem.materialTitle,
            subject: mem.subject,
            subModule: mem.subModule,
            chapters: mem.chapters,
            processedChunks: mem.processedChunks,
            totalChunks: mem.totalChunks,
            truncatedChunks: mem.truncatedChunks,
            draftCount: mem.draftCount,
            skippedCount: mem.skippedCount,
            stageLabel: mem.stageLabel,
            usedProvider: mem.usedProvider,
            error: mem.error,
            draftCards,
          },
        });
        return;
      }

      // Fallback: 刷新/重启后从 background_jobs 恢复
      const { data: bgRow, error: bgErr } = await admin
        .from('background_jobs')
        .select('*')
        .eq('id', jobId)
        .eq('user_id', userId)
        .eq('job_type', 'srs_extract')
        .maybeSingle();

      if (bgErr || !bgRow) {
        res.status(404).json({ error: '未找到对应的提炼任务或任务已过期。' });
        return;
      }

      const payload = isRecord(bgRow.payload_json) ? bgRow.payload_json : {};
      const result = isRecord(bgRow.result_json) ? bgRow.result_json : {};
      const draftIds = Array.isArray(result.draftCardIds)
        ? result.draftCardIds.filter(
            (x: unknown): x is string => typeof x === 'string' && UUID_REGEX.test(x)
          )
        : [];
      let draftCards: KnowledgeCard[] = [];
      if (bgRow.status === 'done' && draftIds.length > 0) {
        const { data: rows } = await admin
          .from('knowledge_cards')
          .select('*')
          .eq('user_id', userId)
          .in('id', draftIds)
          .eq('card_status', 'draft')
          .order('created_at', { ascending: true });
        draftCards = ((rows || []) as RawKnowledgeCardRow[]).map((r) => normalizeCardRow(r));
      }

      res.json({
        job: {
          id: String(bgRow.id),
          status: String(bgRow.status),
          materialId: String(payload.materialId || ''),
          materialTitle: String(result.materialTitle || bgRow.title || ''),
          subject: String(result.subject || ''),
          subModule: String(result.subModule || payload.subModule || ''),
          chapters: Array.isArray(payload.chapters) ? payload.chapters : [],
          processedChunks: Number(result.processedChunks) || 0,
          totalChunks: Number(result.totalChunks) || 0,
          truncatedChunks: Number(result.truncatedChunks) || 0,
          draftCount: Number(result.draftCount) || draftCards.length,
          skippedCount: Number(result.skippedCount) || 0,
          stageLabel:
            bgRow.status === 'done'
              ? `提炼完成：生成 ${Number(result.draftCount) || draftCards.length} 张草稿卡`
              : bgRow.status === 'error'
              ? '提炼中断'
              : '后台提炼中...',
          usedProvider: String(result.usedProvider || ''),
          error: String(bgRow.error_message || ''),
          draftCards,
        },
      });
    } catch (err) {
      handleSrsError(res, err, '查询教辅提炼任务进度失败。', logger);
    }
  });

  // 12. POST /api/srs/cards/batch-publish — 草稿卡批量发布（激活）或丢弃（删除），支持附带微调编辑
  app.post('/api/srs/cards/batch-publish', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const body = isRecord(req.body) ? req.body : {};
      const action = body.action === 'delete' ? 'delete' : body.action === 'activate' ? 'activate' : '';
      if (!action) {
        res.status(400).json({ error: 'action 须为 activate 或 delete。' });
        return;
      }

      const rawIds = Array.isArray(body.cardIds) ? body.cardIds : [];
      const cardIds = Array.from(
        new Set(
          rawIds
            .filter((x): x is string => typeof x === 'string')
            .map((x) => x.trim())
            .filter((x) => UUID_REGEX.test(x))
        )
      );
      if (cardIds.length === 0 || cardIds.length > MAX_CARD_BATCH_SIZE) {
        res.status(400).json({
          error: `cardIds 须包含 1~${MAX_CARD_BATCH_SIZE} 个有效卡片 UUID。`,
        });
        return;
      }

      const admin = getAdminSupabase();

      if (action === 'delete') {
        const { data: deleted, error: delErr } = await admin
          .from('knowledge_cards')
          .delete()
          .eq('user_id', userId)
          .in('id', cardIds)
          .eq('card_status', 'draft')
          .select('id');
        if (delErr) throw delErr;
        res.json({
          ok: true,
          action,
          affected: (deleted || []).length,
          skipped: cardIds.length - (deleted || []).length,
          cards: [],
        });
        return;
      }

      // action === 'activate': 先应用可选的逐卡微调编辑，再置为 active
      const editMap = new Map<string, Record<string, unknown>>();
      if (Array.isArray(body.edits)) {
        for (const item of body.edits) {
          if (isRecord(item) && typeof item.id === 'string' && UUID_REGEX.test(item.id.trim())) {
            editMap.set(item.id.trim(), item);
          }
        }
      }

      const { data: existingRows, error: fetchErr } = await admin
        .from('knowledge_cards')
        .select('*')
        .eq('user_id', userId)
        .in('id', cardIds)
        .eq('card_status', 'draft');
      if (fetchErr) throw fetchErr;

      const activatedCards: KnowledgeCard[] = [];
      let skipped = 0;

      for (const rawRow of (existingRows || []) as RawKnowledgeCardRow[]) {
        const edit = editMap.get(rawRow.id);
        const nextFront =
          edit && typeof edit.front === 'string' && edit.front.trim()
            ? stripControlChars(edit.front).trim().slice(0, MAX_FRONT_LEN)
            : rawRow.front;
        const nextBack =
          edit && typeof edit.back === 'string' && edit.back.trim()
            ? stripControlChars(edit.back).trim().slice(0, MAX_BACK_LEN)
            : rawRow.back;
        const nextHint =
          edit && typeof edit.hint === 'string'
            ? stripControlChars(edit.hint).trim().slice(0, MAX_HINT_LEN)
            : String(rawRow.hint ?? '');
        const nextChapter =
          edit && typeof edit.chapter === 'string' && edit.chapter.trim()
            ? stripControlChars(edit.chapter).trim().slice(0, MAX_CHAPTER_LEN)
            : rawRow.chapter;
        const nextSubModule =
          edit && typeof edit.sub_module === 'string' && edit.sub_module.trim()
            ? stripControlChars(edit.sub_module).trim().slice(0, MAX_SUB_MODULE_LEN)
            : rawRow.sub_module;
        const nextCardType =
          edit && typeof edit.card_type === 'string' && VALID_CARD_TYPES.has(edit.card_type)
            ? edit.card_type
            : rawRow.card_type;
        let nextTags = Array.isArray(rawRow.tags) ? rawRow.tags : [];
        if (edit && edit.tags !== undefined) {
          const tagsCheck = validateTagsInput(edit.tags);
          if (tagsCheck.ok) nextTags = tagsCheck.tags;
        }

        const nextHash = computeContentHash(rawRow.subject, nextSubModule, nextFront);
        const { data: updated, error: upErr } = await admin
          .from('knowledge_cards')
          .update({
            front: nextFront,
            back: nextBack,
            hint: nextHint,
            chapter: nextChapter,
            sub_module: nextSubModule,
            card_type: nextCardType,
            tags: nextTags,
            content_hash: nextHash,
            card_status: 'active',
          })
          .eq('id', rawRow.id)
          .eq('user_id', userId)
          .select('*')
          .single();

        if (upErr) {
          if (upErr.code === '23505') {
            skipped += 1;
            continue;
          }
          throw upErr;
        }
        if (updated) {
          activatedCards.push(normalizeCardRow(updated as RawKnowledgeCardRow));
        }
      }

      res.json({
        ok: true,
        action,
        affected: activatedCards.length,
        skipped,
        cards: activatedCards,
      });
    } catch (err) {
      handleSrsError(res, err, '批量发布/丢弃草稿记忆卡失败。', logger);
    }
  });

  // ===========================================================================
  // Phase 2B：全量导出 + JSON 进度导入
  // ===========================================================================

  // 13. GET /api/srs/cards/export — 分页全量导出（上限 10,000 张）
  app.get('/api/srs/cards/export', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const subject = getQueryString(req.query.subject);
      const subModule = getQueryString(req.query.sub_module);
      const chapter = getQueryString(req.query.chapter);
      const includeArchivedRaw = getQueryString(req.query.includeArchived).toLowerCase();
      const includeArchived = includeArchivedRaw === '1' || includeArchivedRaw === 'true';

      const admin = getAdminSupabase();
      const rows = await fetchPaginatedRows<RawKnowledgeCardRow>(async (from, to) => {
        let q = admin
          .from('knowledge_cards')
          .select('*')
          .eq('user_id', userId)
          .neq('card_status', 'draft')
          .order('subject', { ascending: true })
          .order('sub_module', { ascending: true })
          .order('chapter', { ascending: true })
          .order('created_at', { ascending: true })
          .range(from, to);

        if (subject) q = q.eq('subject', subject);
        if (subModule) q = q.eq('sub_module', subModule);
        if (chapter) q = q.eq('chapter', chapter);
        if (!includeArchived) q = q.neq('card_status', 'archived');

        const { data, error } = await q;
        return { data: (data as RawKnowledgeCardRow[] | null) ?? null, error };
      });

      const cards = rows.map((r) => normalizeCardRow(r));
      res.json({
        version: 'stepwise-srs-v1',
        exportedAt: new Date().toISOString(),
        total: cards.length,
        cards,
      });
    } catch (err) {
      handleSrsError(res, err, '导出记忆卡失败。', logger);
    }
  });

  // 14. POST /api/srs/cards/import-json — JSON 备份导入（可选保留 SRS 进度并严格校验数值范围）
  app.post('/api/srs/cards/import-json', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser?.id;
      if (!userId) {
        res.status(401).json({ error: '请先登录账号后再执行此操作。' });
        return;
      }

      const body = isRecord(req.body) ? req.body : {};
      const rawCards = Array.isArray(body.cards) ? body.cards : null;
      if (!rawCards || rawCards.length === 0 || rawCards.length > MAX_CARD_BATCH_SIZE) {
        res.status(400).json({
          error: `单次 JSON 导入须包含 1~${MAX_CARD_BATCH_SIZE} 张卡片（超量请分片提交）。`,
        });
        return;
      }

      const preserveProgress = Boolean(body.preserveProgress);
      const validSrsStates = new Set<SrsState>(['new', 'learning', 'review', 'relearning']);
      const validImportStatuses = new Set<KnowledgeCardStatus>(['active', 'suspended', 'archived']);
      const ymdRegex = /^\d{4}-\d{2}-\d{2}$/;

      const toInsert: Array<Record<string, unknown>> = [];
      const seenHashes = new Set<string>();
      const errors: Array<{ index: number; error: string }> = [];
      let skipped = 0;

      for (let i = 0; i < rawCards.length; i += 1) {
        const raw = rawCards[i];
        const baseCheck = validateCardCreatePayload(raw, 'import');
        if (!baseCheck.ok) {
          errors.push({ index: i, error: baseCheck.error });
          continue;
        }
        const v = baseCheck.value;
        if (seenHashes.has(v.content_hash)) {
          skipped += 1;
          continue;
        }
        seenHashes.add(v.content_hash);

        const row: Record<string, unknown> = {
          user_id: userId,
          subject: v.subject,
          sub_module: v.sub_module,
          chapter: v.chapter,
          card_type: v.card_type,
          front: v.front,
          back: v.back,
          hint: v.hint,
          tags: v.tags,
          content_hash: v.content_hash,
          source_type: 'import',
          source_excerpt: v.source_excerpt,
          card_status: 'active',
        };

        if (preserveProgress && isRecord(raw)) {
          if (typeof raw.card_status === 'string' && validImportStatuses.has(raw.card_status as KnowledgeCardStatus)) {
            row.card_status = raw.card_status;
          }
          if (typeof raw.srs_state === 'string' && validSrsStates.has(raw.srs_state as SrsState)) {
            row.srs_state = raw.srs_state;
          }
          const stepNum = Number(raw.learning_step);
          if (Number.isInteger(stepNum) && stepNum >= 0 && stepNum <= 20) {
            row.learning_step = stepNum;
          }
          const easeNum = Number(raw.ease_factor);
          if (Number.isFinite(easeNum) && easeNum >= 1.3 && easeNum <= 3.0) {
            row.ease_factor = Math.round(easeNum * 100) / 100;
          }
          const intervalNum = Number(raw.interval_days);
          if (Number.isInteger(intervalNum) && intervalNum >= 0 && intervalNum <= 365) {
            row.interval_days = intervalNum;
          }
          const repsNum = Number(raw.reps);
          if (Number.isInteger(repsNum) && repsNum >= 0 && repsNum <= 100_000) {
            row.reps = repsNum;
          }
          const lapsesNum = Number(raw.lapses);
          if (Number.isInteger(lapsesNum) && lapsesNum >= 0 && lapsesNum <= 100_000) {
            row.lapses = lapsesNum;
          }
          if (typeof raw.is_leech === 'boolean') {
            row.is_leech = raw.is_leech;
          }
          if (typeof raw.due_date === 'string' && ymdRegex.test(raw.due_date.slice(0, 10))) {
            row.due_date = raw.due_date.slice(0, 10);
          }
          if (typeof raw.due_at === 'string' && !Number.isNaN(Date.parse(raw.due_at))) {
            row.due_at = new Date(raw.due_at).toISOString();
          }
          if (typeof raw.last_reviewed_at === 'string' && !Number.isNaN(Date.parse(raw.last_reviewed_at))) {
            row.last_reviewed_at = new Date(raw.last_reviewed_at).toISOString();
          }
        }

        toInsert.push(row);
      }

      const admin = getAdminSupabase();
      const createdCards: KnowledgeCard[] = [];

      if (toInsert.length > 0) {
        const hashes = toInsert.map((r) => String(r.content_hash));
        const { data: existingRows, error: exErr } = await admin
          .from('knowledge_cards')
          .select('content_hash')
          .eq('user_id', userId)
          .neq('card_status', 'archived')
          .in('content_hash', hashes);
        if (exErr) throw exErr;

        const existingSet = new Set((existingRows || []).map((r) => String(r.content_hash)));
        const freshRows = toInsert.filter((r) => {
          if (existingSet.has(String(r.content_hash))) {
            skipped += 1;
            return false;
          }
          return true;
        });

        if (freshRows.length > 0) {
          const { data: inserted, error: insErr } = await admin
            .from('knowledge_cards')
            .insert(freshRows)
            .select('*');
          if (!insErr && Array.isArray(inserted)) {
            createdCards.push(
              ...(inserted as RawKnowledgeCardRow[]).map((r) => normalizeCardRow(r))
            );
          } else {
            for (const row of freshRows) {
              const { data: single, error: sErr } = await admin
                .from('knowledge_cards')
                .insert(row)
                .select('*')
                .maybeSingle();
              if (!sErr && single) {
                createdCards.push(normalizeCardRow(single as RawKnowledgeCardRow));
              } else if (sErr?.code === '23505') {
                skipped += 1;
              }
            }
          }
        }
      }

      res.json({
        created: createdCards.length,
        skipped,
        errors,
        cards: createdCards,
      });
    } catch (err) {
      handleSrsError(res, err, 'JSON 批量导入记忆卡失败。', logger);
    }
  });
}
