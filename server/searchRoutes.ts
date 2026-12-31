import type { Express } from 'express';
import { getAdminSupabase, requireAuth, type AuthenticatedRequest } from './supabase.ts';
import { normalizeSubjectName } from '../src/lib/subjects.ts';

export type GlobalSearchCategory =
  | 'material_chunk'
  | 'past_exam'
  | 'wrong_question'
  | 'weak_point'
  | 'targeted_review'
  | 'knowledge_card';

export interface GlobalSearchItem {
  id: string;
  type: GlobalSearchCategory;
  title: string;
  snippet: string;
  subject: string;
  createdAt?: string;
  meta?: Record<string, string | number | boolean | null | undefined>;
}

export interface GlobalSearchGroups {
  material_chunk: GlobalSearchItem[];
  past_exam: GlobalSearchItem[];
  wrong_question: GlobalSearchItem[];
  weak_point: GlobalSearchItem[];
  targeted_review: GlobalSearchItem[];
  knowledge_card: GlobalSearchItem[];
}

export interface GlobalSearchResponse {
  query: string;
  subject: string;
  total: number;
  groups: GlobalSearchGroups;
  items: GlobalSearchItem[];
}

export const GLOBAL_SEARCH_CATEGORY_ORDER: GlobalSearchCategory[] = [
  'wrong_question',
  'weak_point',
  'knowledge_card',
  'past_exam',
  'targeted_review',
  'material_chunk',
];

export const SEARCH_QUERY_MAX_LEN = 60;
export const SEARCH_PER_TABLE_LIMIT = 5;
export const SEARCH_DEFAULT_SNIPPET_LEN = 120;

/**
 * 校验并标准化全局搜索关键词（限长 1~60 字；空白返回错误）。
 */
export function normalizeSearchQuery(
  raw: unknown
): { ok: true; query: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: '请输入 1~60 个字符的搜索关键词。' };
  }
  const collapsed = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!collapsed) {
    return { ok: false, error: '请输入 1~60 个字符的搜索关键词。' };
  }
  if (collapsed.length > SEARCH_QUERY_MAX_LEN) {
    return {
      ok: true,
      query: collapsed.slice(0, SEARCH_QUERY_MAX_LEN).trim(),
    };
  }
  return { ok: true, query: collapsed };
}

/**
 * 转义 PostgreSQL ILIKE 通配符（\、%、_），防止通配符注入导致全表误命中。
 */
export function escapeIlikePattern(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/**
 * 生成供 PostgREST `.or(...)` 使用的安全 ilike 匹配值。
 * 若包含 PostgREST 逻辑分隔符（, ( ) . " *），用双引号包裹并转义。
 */
export function formatPostgrestIlikeValue(raw: string): string {
  const escaped = escapeIlikePattern(raw);
  if (/[,()".*]/.test(escaped)) {
    const quoted = escaped.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return `"%${quoted}%"`;
  }
  return `%${escaped}%`;
}

/**
 * 拼接多列 `.or(...)` ilike 过滤表达式。
 */
export function buildPostgrestOrIlike(columns: string[], query: string): string {
  const value = formatPostgrestIlikeValue(query);
  return columns.map((col) => `${col}.ilike.${value}`).join(',');
}

/**
 * 压缩空白字符并截断标题。
 */
export function truncateSearchTitle(raw: unknown, maxLen = 68): string {
  const text = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '未命名记录';
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * 提取围绕命中关键词的摘要片段，自动折叠多余换行并按最大长度截断。
 */
export function extractSearchSnippet(
  raw: unknown,
  query: string,
  maxLen = SEARCH_DEFAULT_SNIPPET_LEN
): string {
  const text = String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  if (text.length <= maxLen) return text;

  const cleanQ = query.trim().toLowerCase();
  const hitIdx = cleanQ ? text.toLowerCase().indexOf(cleanQ) : -1;

  if (hitIdx < 0) {
    return `${text.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
  }

  const lead = Math.max(16, Math.floor((maxLen - cleanQ.length) * 0.35));
  let start = Math.max(0, hitIdx - lead);
  let end = Math.min(text.length, start + maxLen);
  if (end === text.length) {
    start = Math.max(0, text.length - maxLen);
  }

  let slice = text.slice(start, end).trim();
  if (start > 0) slice = `…${slice}`;
  if (end < text.length) slice = `${slice}…`;
  return slice;
}

/**
 * 将 6 张表的命中结果整理为统一结构，并按分类上限截断、去重与汇总。
 */
export function buildGlobalSearchResponse(params: {
  query: string;
  subject: string;
  groups: Partial<GlobalSearchGroups>;
  perCategoryLimit?: number;
}): GlobalSearchResponse {
  const limit = Math.max(1, params.perCategoryLimit ?? SEARCH_PER_TABLE_LIMIT);
  const cleanGroup = (list: GlobalSearchItem[] | undefined): GlobalSearchItem[] => {
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    const out: GlobalSearchItem[] = [];
    for (const item of list) {
      if (!item || !item.id || seen.has(item.id)) continue;
      seen.add(item.id);
      out.push({
        ...item,
        title: truncateSearchTitle(item.title, 72),
        snippet: extractSearchSnippet(item.snippet, params.query, SEARCH_DEFAULT_SNIPPET_LEN),
        subject: String(item.subject || '').trim(),
      });
      if (out.length >= limit) break;
    }
    return out;
  };

  const groups: GlobalSearchGroups = {
    material_chunk: cleanGroup(params.groups.material_chunk),
    past_exam: cleanGroup(params.groups.past_exam),
    wrong_question: cleanGroup(params.groups.wrong_question),
    weak_point: cleanGroup(params.groups.weak_point),
    targeted_review: cleanGroup(params.groups.targeted_review),
    knowledge_card: cleanGroup(params.groups.knowledge_card),
  };

  const items: GlobalSearchItem[] = [];
  for (const cat of GLOBAL_SEARCH_CATEGORY_ORDER) {
    items.push(...groups[cat]);
  }

  return {
    query: params.query,
    subject: params.subject,
    total: items.length,
    groups,
    items,
  };
}

interface WrongQuestionJoinedRow {
  id: string;
  question_id: string;
  subject: string;
  unit_tag?: string | null;
  ai_feedback?: string | null;
  error_reason?: string | null;
  thought_process?: string | null;
  mastery_status?: string | null;
  score?: number | null;
  max_score?: number | null;
  created_at?: string | null;
  questions?:
    | {
        id?: string;
        stem?: string;
        knowledge_point?: string;
        q_type?: string;
      }
    | Array<{
        id?: string;
        stem?: string;
        knowledge_point?: string;
        q_type?: string;
      }>
    | null;
}

function unwrapJoinedQuestion(
  raw: WrongQuestionJoinedRow['questions']
): { id?: string; stem?: string; knowledge_point?: string; q_type?: string } | null {
  if (!raw) return null;
  if (Array.isArray(raw)) return raw[0] ?? null;
  return raw;
}

export function registerSearchRoutes(app: Express): void {
  app.get('/api/search', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const parsed = normalizeSearchQuery(req.query.q);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }

      const q = parsed.query;
      const subject = normalizeSubjectName(req.query.subject);
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();

      const safeQuery = async <T>(fn: () => Promise<T[]>): Promise<T[]> => {
        try {
          return await fn();
        } catch {
          // 缺表或单表报错静默跳过该类，不影响其余模块检索
          return [];
        }
      };

      const [
        materialChunks,
        pastExams,
        wrongQuestions,
        weakPoints,
        targetedReviews,
        knowledgeCards,
      ] = await Promise.all([
        // 1. 教辅知识切片 (material_chunks)
        safeQuery<GlobalSearchItem>(async () => {
          let query = admin
            .from('material_chunks')
            .select('id, material_id, subject, unit_tag, chapter, filename, chunk_index, content, created_at')
            .eq('user_id', userId)
            .or(buildPostgrestOrIlike(['content', 'chapter', 'filename', 'unit_tag'], q))
            .order('created_at', { ascending: false })
            .limit(SEARCH_PER_TABLE_LIMIT);
          if (subject) query = query.eq('subject', subject);
          const { data, error } = await query;
          if (error || !Array.isArray(data)) return [];
          return data.map((row) => ({
            id: String(row.id),
            type: 'material_chunk' as const,
            title: `${row.filename || '教辅资料'}${row.chapter ? ` · ${row.chapter}` : ''}`,
            snippet: extractSearchSnippet(row.content || row.chapter || row.unit_tag || '', q),
            subject: String(row.subject || ''),
            createdAt: row.created_at ? String(row.created_at) : undefined,
            meta: {
              materialId: String(row.material_id || ''),
              chapter: String(row.chapter || row.unit_tag || ''),
              filename: String(row.filename || ''),
              chunkIndex: Number(row.chunk_index ?? 0),
            },
          }));
        }),

        // 2. 历年真题库 (past_exam_papers)
        safeQuery<GlobalSearchItem>(async () => {
          let query = admin
            .from('past_exam_papers')
            .select('id, subject, exam_year, title, paper_content, answer_content, created_at')
            .eq('user_id', userId)
            .or(buildPostgrestOrIlike(['title', 'paper_content', 'answer_content'], q))
            .order('exam_year', { ascending: false })
            .limit(SEARCH_PER_TABLE_LIMIT);
          if (subject) query = query.eq('subject', subject);
          const { data, error } = await query;
          if (error || !Array.isArray(data)) return [];
          return data.map((row) => {
            const combined = [row.paper_content, row.answer_content].filter(Boolean).join(' ');
            const snippetSource =
              combined.toLowerCase().includes(q.toLowerCase()) ? combined : row.paper_content || row.answer_content || row.title;
            return {
              id: String(row.id),
              type: 'past_exam' as const,
              title: `${row.exam_year ? `${row.exam_year}年 ` : ''}${row.title || '历年真题'}`,
              snippet: extractSearchSnippet(snippetSource, q),
              subject: String(row.subject || ''),
              createdAt: row.created_at ? String(row.created_at) : undefined,
              meta: {
                paperId: String(row.id),
                examYear: Number(row.exam_year ?? 0),
              },
            };
          });
        }),

        // 3. 错题本 (wrong_questions + 关联题干/知识点匹配)
        safeQuery<GlobalSearchItem>(async () => {
          // 同时匹配错题自身字段与 questions 表题干/知识点，合并去重后取前 5 条
          let directQuery = admin
            .from('wrong_questions')
            .select(
              'id, question_id, subject, unit_tag, ai_feedback, error_reason, thought_process, mastery_status, score, max_score, created_at, questions!wrong_questions_question_id_fkey(id, stem, knowledge_point, q_type)'
            )
            .eq('user_id', userId)
            .or(buildPostgrestOrIlike(['ai_feedback', 'error_reason', 'unit_tag', 'thought_process'], q))
            .order('created_at', { ascending: false })
            .limit(SEARCH_PER_TABLE_LIMIT);
          if (subject) directQuery = directQuery.eq('subject', subject);

          const questionMatchQuery = admin
            .from('questions')
            .select('id')
            .eq('user_id', userId)
            .or(buildPostgrestOrIlike(['stem', 'knowledge_point', 'analysis'], q))
            .limit(25);

          const [directRes, qMatchRes] = await Promise.all([directQuery, questionMatchQuery]);
          const rows: WrongQuestionJoinedRow[] = [];
          if (!directRes.error && Array.isArray(directRes.data)) {
            rows.push(...(directRes.data as unknown as WrongQuestionJoinedRow[]));
          }

          const matchedQIds =
            !qMatchRes.error && Array.isArray(qMatchRes.data)
              ? qMatchRes.data.map((r) => String(r.id)).filter(Boolean)
              : [];

          if (matchedQIds.length > 0 && rows.length < SEARCH_PER_TABLE_LIMIT) {
            let byQQuery = admin
              .from('wrong_questions')
              .select(
                'id, question_id, subject, unit_tag, ai_feedback, error_reason, thought_process, mastery_status, score, max_score, created_at, questions!wrong_questions_question_id_fkey(id, stem, knowledge_point, q_type)'
              )
              .eq('user_id', userId)
              .in('question_id', matchedQIds)
              .order('created_at', { ascending: false })
              .limit(SEARCH_PER_TABLE_LIMIT);
            if (subject) byQQuery = byQQuery.eq('subject', subject);
            const byQRes = await byQQuery;
            if (!byQRes.error && Array.isArray(byQRes.data)) {
              rows.push(...(byQRes.data as unknown as WrongQuestionJoinedRow[]));
            }
          }

          const seen = new Set<string>();
          const items: GlobalSearchItem[] = [];
          for (const row of rows) {
            if (!row.id || seen.has(row.id)) continue;
            seen.add(row.id);
            const joined = unwrapJoinedQuestion(row.questions);
            const kp = joined?.knowledge_point || row.unit_tag || '';
            const title = kp
              ? `${kp}${row.error_reason ? ` · ${row.error_reason}` : ''}`
              : joined?.stem || row.error_reason || '错题记录';
            const snippetSource = [joined?.stem, row.ai_feedback, row.thought_process]
              .filter(Boolean)
              .join(' ');
            items.push({
              id: String(row.id),
              type: 'wrong_question',
              title: truncateSearchTitle(title),
              snippet: extractSearchSnippet(snippetSource, q),
              subject: String(row.subject || ''),
              createdAt: row.created_at ? String(row.created_at) : undefined,
              meta: {
                wrongQuestionId: String(row.id),
                knowledgePoint: kp,
                masteryStatus: String(row.mastery_status || ''),
                errorReason: String(row.error_reason || ''),
              },
            });
            if (items.length >= SEARCH_PER_TABLE_LIMIT) break;
          }
          return items;
        }),

        // 4. 薄弱知识点 (weak_points)
        safeQuery<GlobalSearchItem>(async () => {
          let query = admin
            .from('weak_points')
            .select('id, subject, sub_module, knowledge_point, ai_summary, mastery_score, hit_count, last_reviewed_at')
            .eq('user_id', userId)
            .or(buildPostgrestOrIlike(['knowledge_point', 'sub_module', 'ai_summary'], q))
            .order('mastery_score', { ascending: true })
            .limit(SEARCH_PER_TABLE_LIMIT);
          if (subject) query = query.eq('subject', subject);
          const { data, error } = await query;
          if (error || !Array.isArray(data)) return [];
          return data.map((row) => ({
            id: String(row.id),
            type: 'weak_point' as const,
            title: String(row.knowledge_point || '薄弱知识点'),
            snippet: extractSearchSnippet(
              row.ai_summary || `${row.sub_module || ''} · 掌握度 ${row.mastery_score ?? 0}%`,
              q
            ),
            subject: String(row.subject || ''),
            createdAt: row.last_reviewed_at ? String(row.last_reviewed_at) : undefined,
            meta: {
              weakPointId: String(row.id),
              subModule: String(row.sub_module || ''),
              knowledgePoint: String(row.knowledge_point || ''),
              masteryScore: Number(row.mastery_score ?? 0),
              hitCount: Number(row.hit_count ?? 1),
            },
          }));
        }),

        // 5. 专题串讲与验收归档 (targeted_reviews)
        safeQuery<GlobalSearchItem>(async () => {
          let query = admin
            .from('targeted_reviews')
            .select('id, subject, review_title, lecture_markdown, status, created_at')
            .eq('user_id', userId)
            .or(buildPostgrestOrIlike(['review_title', 'lecture_markdown'], q))
            .order('created_at', { ascending: false })
            .limit(SEARCH_PER_TABLE_LIMIT);
          if (subject) query = query.eq('subject', subject);
          const { data, error } = await query;
          if (error || !Array.isArray(data)) return [];
          return data.map((row) => ({
            id: String(row.id),
            type: 'targeted_review' as const,
            title: String(row.review_title || '专题串讲'),
            snippet: extractSearchSnippet(row.lecture_markdown || row.review_title || '', q),
            subject: String(row.subject || ''),
            createdAt: row.created_at ? String(row.created_at) : undefined,
            meta: {
              archiveId: String(row.id),
              status: String(row.status || 'pending'),
            },
          }));
        }),

        // 6. SRS 知识点记忆卡 (knowledge_cards)
        safeQuery<GlobalSearchItem>(async () => {
          let query = admin
            .from('knowledge_cards')
            .select('id, subject, sub_module, chapter, card_type, front, back, hint, card_status, created_at')
            .eq('user_id', userId)
            .neq('card_status', 'archived')
            .or(buildPostgrestOrIlike(['front', 'back', 'hint', 'chapter', 'sub_module'], q))
            .order('created_at', { ascending: false })
            .limit(SEARCH_PER_TABLE_LIMIT);
          if (subject) query = query.eq('subject', subject);
          const { data, error } = await query;
          if (error || !Array.isArray(data)) return [];
          return data.map((row) => ({
            id: String(row.id),
            type: 'knowledge_card' as const,
            title: truncateSearchTitle(row.front || '记忆卡'),
            snippet: extractSearchSnippet(row.back || row.hint || row.chapter || '', q),
            subject: String(row.subject || ''),
            createdAt: row.created_at ? String(row.created_at) : undefined,
            meta: {
              cardId: String(row.id),
              subModule: String(row.sub_module || ''),
              chapter: String(row.chapter || ''),
              cardType: String(row.card_type || 'qa'),
              cardStatus: String(row.card_status || 'active'),
            },
          }));
        }),
      ]);

      const payload = buildGlobalSearchResponse({
        query: q,
        subject,
        groups: {
          material_chunk: materialChunks,
          past_exam: pastExams,
          wrong_question: wrongQuestions,
          weak_point: weakPoints,
          targeted_review: targetedReviews,
          knowledge_card: knowledgeCards,
        },
      });

      res.json(payload);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '全局检索失败，请稍后重试。',
      });
    }
  });
}
