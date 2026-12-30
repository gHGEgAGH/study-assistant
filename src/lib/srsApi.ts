/**
 * Stepwise 知识点间隔重复记忆系统（SRS）前端 API 封装与批量导入解析纯函数
 *
 * 与 server/srsRoutes.ts 端点契约严格对齐，复用 src/lib/api.ts 的 apiFetch 处理鉴权与错误提示。
 */

import { apiFetch } from './api';
import type {
  KnowledgeCard,
  KnowledgeCardStatus,
  KnowledgeCardType,
  SrsChapterTreeNode,
  SrsPrefs,
  SrsQueueResponse,
  SrsRating,
  SrsSubmitReviewPayload,
} from '../types';

export type SrsQueueMixMode = 'due' | 'new' | 'mix';

export interface FetchSrsQueueParams {
  subject?: string;
  sub_module?: string;
  chapter?: string;
  mixMode?: SrsQueueMixMode;
  extraNew?: number;
}

/** 单条复习提交参数（兼容 camelCase 与 SrsSubmitReviewPayload 的 snake_case） */
export interface SubmitSrsReviewInput {
  cardId: string;
  rating: SrsRating;
  durationMs?: number;
  clientReviewId?: string;
  reviewedAt?: string;
}

export type SubmitSrsReviewParam = SrsSubmitReviewPayload | SubmitSrsReviewInput;

export interface SrsReviewSubmitResponse {
  card: KnowledgeCard;
  idempotent: boolean;
}

export interface SrsBatchReviewItemResult {
  index: number;
  card_id: string;
  client_review_id: string;
  ok: boolean;
  card?: KnowledgeCard;
  idempotent?: boolean;
  error?: string;
}

export interface SrsBatchReviewResponse {
  results: SrsBatchReviewItemResult[];
  succeeded: number;
  failed: number;
}

export interface FetchSrsCardsParams {
  subject?: string;
  sub_module?: string;
  chapter?: string;
  status?: KnowledgeCardStatus | 'all';
  isLeech?: boolean;
  q?: string;
  page?: number;
  pageSize?: number;
}

export interface SrsCardsListResponse {
  cards: KnowledgeCard[];
  total: number;
  page: number;
  pageSize: number;
  tree: SrsChapterTreeNode[];
}

export interface CreateSrsCardPayload {
  subject: string;
  sub_module?: string;
  chapter?: string;
  card_type?: KnowledgeCardType;
  front: string;
  back: string;
  hint?: string;
  tags?: string[];
  source_type?: 'manual' | 'import';
  source_excerpt?: string;
  card_status?: 'active' | 'draft';
}

export interface CreateSrsCardResponse {
  created: number;
  skipped: number;
  card: KnowledgeCard;
  cards: KnowledgeCard[];
}

export interface BatchCreateSrsCardsResponse {
  created: number;
  skipped: number;
  cards: KnowledgeCard[];
}

export interface UpdateSrsCardPayload {
  front?: string;
  back?: string;
  hint?: string;
  tags?: string[];
  chapter?: string;
  sub_module?: string;
  card_type?: KnowledgeCardType;
  card_status?: Extract<KnowledgeCardStatus, 'active' | 'suspended' | 'archived'>;
  /** 兼容别名，内部统一映射为服务端字段 card_status */
  cardStatus?: Extract<KnowledgeCardStatus, 'active' | 'suspended' | 'archived'>;
  resetProgress?: boolean;
}

export interface SrsCardFromSourceResponse {
  card: KnowledgeCard;
  existed: boolean;
  created: boolean;
}

export interface SrsSubjectStatsItem {
  subject: string;
  total: number;
  active: number;
  due: number;
  new_count: number;
  mature: number;
  leech: number;
}

export interface SrsStatsResponse {
  totalCards: number;
  activeCards: number;
  matureCards: number;
  leechCards: number;
  dueToday: number;
  retention7d: number | null;
  retention30d: number | null;
  reviews7d: number;
  reviews30d: number;
  bySubject: SrsSubjectStatsItem[];
  byChapter: SrsChapterTreeNode[];
}

function normalizeReviewPayload(input: SubmitSrsReviewParam): SrsSubmitReviewPayload {
  if ('card_id' in input) {
    return {
      card_id: input.card_id,
      rating: input.rating,
      duration_ms: input.duration_ms,
      client_review_id: input.client_review_id,
      reviewed_at: input.reviewed_at,
    };
  }
  return {
    card_id: input.cardId,
    rating: input.rating,
    duration_ms: input.durationMs,
    client_review_id: input.clientReviewId,
    reviewed_at: input.reviewedAt,
  };
}

/** 判断后端返回的错误是否为 SRS 数据表尚未初始化 */
export function isSrsSchemaMissingError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return (
    msg.includes('尚未初始化') &&
    (msg.includes('SRS') || msg.includes('记忆卡') || msg.includes('knowledge_cards'))
  );
}

/** 获取今日翻卡复习队列与统计计数 */
export async function fetchSrsQueue(
  token: string,
  params?: FetchSrsQueueParams
): Promise<SrsQueueResponse> {
  const qs = new URLSearchParams();
  if (params?.subject) qs.set('subject', params.subject);
  if (params?.sub_module) qs.set('sub_module', params.sub_module);
  if (params?.chapter) qs.set('chapter', params.chapter);
  if (params?.mixMode) qs.set('mixMode', params.mixMode);
  if (typeof params?.extraNew === 'number' && params.extraNew > 0) {
    qs.set('extraNew', String(Math.round(params.extraNew)));
  }
  const query = qs.toString();
  return apiFetch<SrsQueueResponse>(`/api/srs/queue${query ? `?${query}` : ''}`, token);
}

/** 单条提交翻卡复习评分（支持 client_review_id 幂等去重） */
export async function submitSrsReview(
  token: string,
  payload: SubmitSrsReviewParam
): Promise<SrsReviewSubmitResponse> {
  return apiFetch<SrsReviewSubmitResponse>('/api/srs/reviews', token, {
    method: 'POST',
    body: JSON.stringify(normalizeReviewPayload(payload)),
  });
}

/** 批量提交翻卡复习评分（最多 50 条） */
export async function submitSrsReviewsBatch(
  token: string,
  items: SubmitSrsReviewParam[]
): Promise<SrsBatchReviewResponse> {
  return apiFetch<SrsBatchReviewResponse>('/api/srs/reviews', token, {
    method: 'POST',
    body: JSON.stringify({
      items: items.map(normalizeReviewPayload),
    }),
  });
}

/** 卡库分页检索 + 章节树聚合计数 */
export async function fetchSrsCards(
  token: string,
  params?: FetchSrsCardsParams
): Promise<SrsCardsListResponse> {
  const qs = new URLSearchParams();
  if (params?.subject) qs.set('subject', params.subject);
  if (params?.sub_module) qs.set('sub_module', params.sub_module);
  if (params?.chapter) qs.set('chapter', params.chapter);
  if (params?.status) qs.set('status', params.status);
  if (typeof params?.isLeech === 'boolean') {
    qs.set('isLeech', params.isLeech ? 'true' : 'false');
  }
  if (params?.q && params.q.trim()) qs.set('q', params.q.trim());
  if (typeof params?.page === 'number' && params.page >= 1) {
    qs.set('page', String(Math.trunc(params.page)));
  }
  if (typeof params?.pageSize === 'number' && params.pageSize >= 1) {
    qs.set('pageSize', String(Math.trunc(params.pageSize)));
  }
  const query = qs.toString();
  return apiFetch<SrsCardsListResponse>(`/api/srs/cards${query ? `?${query}` : ''}`, token);
}

/** 手动新建单张记忆卡 */
export async function createSrsCard(
  token: string,
  payload: CreateSrsCardPayload
): Promise<CreateSrsCardResponse> {
  return apiFetch<CreateSrsCardResponse>('/api/srs/cards', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** 批量导入记忆卡（最多 200 条，服务端按 content_hash 自动去重） */
export async function batchCreateSrsCards(
  token: string,
  cards: CreateSrsCardPayload[]
): Promise<BatchCreateSrsCardsResponse> {
  return apiFetch<BatchCreateSrsCardsResponse>('/api/srs/cards/batch', token, {
    method: 'POST',
    body: JSON.stringify({ cards }),
  });
}

/** 更新记忆卡内容、状态或重置学习进度 */
export async function updateSrsCard(
  token: string,
  id: string,
  payload: UpdateSrsCardPayload
): Promise<{ card: KnowledgeCard }> {
  const { cardStatus, ...rest } = payload;
  const body: Record<string, unknown> = { ...rest };
  if (cardStatus !== undefined && body.card_status === undefined) {
    body.card_status = cardStatus;
  }
  return apiFetch<{ card: KnowledgeCard }>(`/api/srs/cards/${encodeURIComponent(id)}`, token, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
}

/** 删除指定记忆卡 */
export async function deleteSrsCard(
  token: string,
  id: string
): Promise<{ ok: boolean; id: string }> {
  return apiFetch<{ ok: boolean; id: string }>(
    `/api/srs/cards/${encodeURIComponent(id)}`,
    token,
    {
      method: 'DELETE',
    }
  );
}

/** 从错题记录一键转为记忆卡（同来源去重） */
export async function srsCardFromWrong(
  token: string,
  wrongQuestionId: string
): Promise<SrsCardFromSourceResponse> {
  return apiFetch<SrsCardFromSourceResponse>('/api/srs/cards/from-wrong', token, {
    method: 'POST',
    body: JSON.stringify({ id: wrongQuestionId }),
  });
}

/** 从薄弱点记录一键转为记忆卡（同来源去重） */
export async function srsCardFromWeakPoint(
  token: string,
  weakPointId: string
): Promise<SrsCardFromSourceResponse> {
  return apiFetch<SrsCardFromSourceResponse>('/api/srs/cards/from-weak-point', token, {
    method: 'POST',
    body: JSON.stringify({ id: weakPointId }),
  });
}

/** 获取记忆卡统计总览与 7/30 天记忆保持率 */
export async function fetchSrsStats(
  token: string,
  params?: { subject?: string }
): Promise<SrsStatsResponse> {
  const qs = new URLSearchParams();
  if (params?.subject) qs.set('subject', params.subject);
  const query = qs.toString();
  return apiFetch<SrsStatsResponse>(`/api/srs/stats${query ? `?${query}` : ''}`, token);
}

/** 读取用户 SRS 每日限额与复习偏好 */
export async function fetchSrsPrefs(token: string): Promise<{ prefs: SrsPrefs }> {
  return apiFetch<{ prefs: SrsPrefs }>('/api/srs/prefs', token);
}

/** 保存用户 SRS 每日限额与复习偏好 */
export async function saveSrsPrefs(
  token: string,
  payload: Partial<SrsPrefs>
): Promise<{ prefs: SrsPrefs }> {
  return apiFetch<{ prefs: SrsPrefs }>('/api/srs/prefs', token, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

// =============================================================================
// Phase 2A / 2B API 封装：AI 教辅提炼 + 草稿发布 + 全量导出 + JSON 进度导入
// =============================================================================

export interface SrsExtractJob {
  id: string;
  status: 'running' | 'done' | 'error';
  materialId: string;
  materialTitle: string;
  subject: string;
  subModule: string;
  chapters: string[];
  processedChunks: number;
  totalChunks: number;
  truncatedChunks: number;
  draftCount: number;
  skippedCount: number;
  stageLabel: string;
  usedProvider: string;
  error: string;
  draftCards?: KnowledgeCard[];
}

export interface StartMaterialExtractPayload {
  materialId: string;
  chapters: string[];
  subModule?: string;
  targetCards?: number;
  cardTypes?: KnowledgeCardType[];
  providerChoice?: 'auto' | 'gemini' | 'openai_compatible';
}

export interface DraftCardEditItem {
  id: string;
  front?: string;
  back?: string;
  hint?: string;
  chapter?: string;
  sub_module?: string;
  card_type?: KnowledgeCardType;
  tags?: string[];
}

export async function startMaterialCardExtract(
  token: string,
  payload: StartMaterialExtractPayload
): Promise<{ jobId: string; job: SrsExtractJob }> {
  return apiFetch<{ jobId: string; job: SrsExtractJob }>('/api/srs/extract-from-material', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchMaterialExtractJob(
  token: string,
  jobId: string
): Promise<{ job: SrsExtractJob }> {
  return apiFetch<{ job: SrsExtractJob }>(
    `/api/srs/extract-jobs/${encodeURIComponent(jobId)}`,
    token
  );
}

export async function batchPublishSrsDrafts(
  token: string,
  payload: {
    cardIds: string[];
    action: 'activate' | 'delete';
    edits?: DraftCardEditItem[];
  }
): Promise<{ ok: boolean; action: 'activate' | 'delete'; affected: number; skipped: number; cards: KnowledgeCard[] }> {
  return apiFetch('/api/srs/cards/batch-publish', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function exportSrsCards(
  token: string,
  params?: {
    subject?: string;
    sub_module?: string;
    chapter?: string;
    includeArchived?: boolean;
  }
): Promise<{ version: string; exportedAt: string; total: number; cards: KnowledgeCard[] }> {
  const qs = new URLSearchParams();
  if (params?.subject) qs.set('subject', params.subject);
  if (params?.sub_module) qs.set('sub_module', params.sub_module);
  if (params?.chapter) qs.set('chapter', params.chapter);
  if (params?.includeArchived) qs.set('includeArchived', '1');
  const query = qs.toString();
  return apiFetch(`/api/srs/cards/export${query ? `?${query}` : ''}`, token);
}

export async function importSrsCardsJson(
  token: string,
  payload: {
    cards: Array<Record<string, unknown>>;
    preserveProgress: boolean;
  }
): Promise<{
  created: number;
  skipped: number;
  errors: Array<{ index: number; error: string }>;
  cards: KnowledgeCard[];
}> {
  return apiFetch('/api/srs/cards/import-json', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** 超过 200 张时自动按 200 张/片串行提交（CSV/TSV/Anki 内容导入） */
export async function batchCreateSrsCardsChunked(
  token: string,
  cards: CreateSrsCardPayload[],
  onProgress?: (done: number, total: number) => void
): Promise<{ created: number; skipped: number }> {
  const CHUNK_SIZE = 200;
  let created = 0;
  let skipped = 0;
  for (let i = 0; i < cards.length; i += CHUNK_SIZE) {
    const slice = cards.slice(i, i + CHUNK_SIZE);
    const res = await batchCreateSrsCards(token, slice);
    created += res.created;
    skipped += res.skipped;
    onProgress?.(Math.min(cards.length, i + slice.length), cards.length);
  }
  return { created, skipped };
}

/** 超过 200 张时自动按 200 张/片串行提交（JSON 含/不含进度导入） */
export async function importSrsCardsJsonChunked(
  token: string,
  cards: Array<Record<string, unknown>>,
  preserveProgress: boolean,
  onProgress?: (done: number, total: number) => void
): Promise<{ created: number; skipped: number; errorCount: number }> {
  const CHUNK_SIZE = 200;
  let created = 0;
  let skipped = 0;
  let errorCount = 0;
  for (let i = 0; i < cards.length; i += CHUNK_SIZE) {
    const slice = cards.slice(i, i + CHUNK_SIZE);
    const res = await importSrsCardsJson(token, { cards: slice, preserveProgress });
    created += res.created;
    skipped += res.skipped;
    errorCount += res.errors?.length || 0;
    onProgress?.(Math.min(cards.length, i + slice.length), cards.length);
  }
  return { created, skipped, errorCount };
}

// =============================================================================
// 纯函数：CSV / TSV 批量导入解析与标签拆分
// =============================================================================

export interface BatchImportDefaults {
  subject: string;
  sub_module?: string;
  chapter?: string;
  card_type?: KnowledgeCardType;
}

export interface BatchImportParseResult {
  cards: CreateSrsCardPayload[];
  skippedRows: number;
  warnings: string[];
}

const VALID_IMPORT_CARD_TYPES = new Set<KnowledgeCardType>([
  'qa',
  'cloze',
  'contrast',
  'formula',
]);

type ImportColumnKey =
  | 'front'
  | 'back'
  | 'chapter'
  | 'sub_module'
  | 'card_type'
  | 'hint'
  | 'tags';

const HEADER_ALIAS_MAP: Record<string, ImportColumnKey> = {
  front: 'front',
  question: 'front',
  正面: 'front',
  题干: 'front',
  问题: 'front',
  back: 'back',
  answer: 'back',
  背面: 'back',
  答案: 'back',
  解析: 'back',
  chapter: 'chapter',
  章节: 'chapter',
  sub_module: 'sub_module',
  submodule: 'sub_module',
  module: 'sub_module',
  模块: 'sub_module',
  子模块: 'sub_module',
  科目模块: 'sub_module',
  card_type: 'card_type',
  cardtype: 'card_type',
  type: 'card_type',
  题型: 'card_type',
  类型: 'card_type',
  hint: 'hint',
  提示: 'hint',
  tags: 'tags',
  tag: 'tags',
  标签: 'tags',
};

/** 拆分逗号/分号/顿号/竖线分隔的标签字符串并去重 */
export function parseTagsString(raw: string): string[] {
  if (!raw.trim()) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(/[,，;；|、]+/)) {
    const cleaned = part.trim().slice(0, 40);
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
    if (result.length >= 20) break;
  }
  return result;
}

/** 按指定分隔符解析 RFC-4180 风格的多行表格文本（支持引号内包含逗号/制表符/换行） */
function parseDelimitedRows(text: string, delimiter: '\t' | ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (inQuotes) {
      if (ch === '"') {
        if (normalized[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      continue;
    }

    if (ch === delimiter) {
      row.push(field.trim());
      field = '';
      continue;
    }

    if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = '';
      continue;
    }

    field += ch;
  }

  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) {
    rows.push(row);
  }
  return rows;
}

function normalizeCardTypeCell(raw: string, fallback: KnowledgeCardType): KnowledgeCardType {
  const lower = raw.trim().toLowerCase();
  if (!lower) return fallback;
  if (VALID_IMPORT_CARD_TYPES.has(lower as KnowledgeCardType)) {
    return lower as KnowledgeCardType;
  }
  if (lower === '问答' || lower === '简答') return 'qa';
  if (lower === '填空' || lower === '挖空') return 'cloze';
  if (lower === '对比' || lower === '辨析') return 'contrast';
  if (lower === '公式' || lower === '定理') return 'formula';
  return fallback;
}

/**
 * 解析批量导入的 CSV / TSV 文本为待提交卡片数组。
 * 默认列序：front, back, chapter?, sub_module?, card_type?, hint?, tags?
 * 若首行包含可识别表头（中英文均可），将自动按表头列映射并跳过首行。
 */
export function parseBatchCardsText(
  rawText: string,
  defaults: BatchImportDefaults
): BatchImportParseResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { cards: [], skippedRows: 0, warnings: [] };
  }

  const firstNonEmptyLine = trimmed.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  const delimiter: '\t' | ',' = firstNonEmptyLine.includes('\t') ? '\t' : ',';
  const rows = parseDelimitedRows(trimmed, delimiter);
  if (rows.length === 0) {
    return { cards: [], skippedRows: 0, warnings: [] };
  }

  // 检测首行是否为表头
  const firstRow = rows[0];
  const mappedHeader: Array<ImportColumnKey | null> = firstRow.map((cell) => {
    const key = cell.trim().toLowerCase().replace(/\s+/g, '');
    return HEADER_ALIAS_MAP[key] ?? null;
  });
  const hasHeader = mappedHeader.includes('front') && mappedHeader.includes('back');

  const defaultCols: ImportColumnKey[] = [
    'front',
    'back',
    'chapter',
    'sub_module',
    'card_type',
    'hint',
    'tags',
  ];

  const dataRows = hasHeader ? rows.slice(1) : rows;
  const fallbackType: KnowledgeCardType = defaults.card_type ?? 'qa';
  const cards: CreateSrsCardPayload[] = [];
  const warnings: string[] = [];
  let skippedRows = 0;

  dataRows.forEach((cells, idx) => {
    const rowNo = hasHeader ? idx + 2 : idx + 1;
    const record: Partial<Record<ImportColumnKey, string>> = {};

    if (hasHeader) {
      mappedHeader.forEach((colKey, colIdx) => {
        if (colKey && cells[colIdx] !== undefined) {
          record[colKey] = cells[colIdx];
        }
      });
    } else {
      defaultCols.forEach((colKey, colIdx) => {
        if (cells[colIdx] !== undefined) {
          record[colKey] = cells[colIdx];
        }
      });
    }

    const front = (record.front ?? '').trim();
    const back = (record.back ?? '').trim();
    if (!front || !back) {
      skippedRows += 1;
      warnings.push(`第 ${rowNo} 行缺少正面或背面内容，已跳过。`);
      return;
    }

    cards.push({
      subject: defaults.subject,
      sub_module: (record.sub_module ?? '').trim() || defaults.sub_module || '全书综合',
      chapter: (record.chapter ?? '').trim() || defaults.chapter || '未分章节',
      card_type: normalizeCardTypeCell(record.card_type ?? '', fallbackType),
      front: front.slice(0, 1000),
      back: back.slice(0, 4000),
      hint: (record.hint ?? '').trim().slice(0, 1000),
      tags: parseTagsString(record.tags ?? ''),
      source_type: 'import',
    });
  });

  return { cards, skippedRows, warnings };
}
