import { getAdminSupabase } from './supabase.ts';
import { generateJson, ProviderChoice } from './llm.ts';
import { rankRelevantChunks, ChunkRow } from './rag.ts';
import { searchKaoyanRefs, WebReferenceItem } from './webSearch.ts';
import {
  QuestionTypeSpec,
  clampQuestionCounts,
  computeSmartQuestionCounts,
  getFullBookScopeDesc,
  getQuestionSpecsForSubject,
  resolveExamDurationMin,
  sumQuestionCounts,
} from '../src/lib/examBlueprint.ts';
import { isChunkOutOfSyllabus, resolveSubjectConfig } from '../src/lib/subjects.ts';
import type { SubjectCategory, SubjectConfig } from '../src/types.ts';
import {
  KnowledgeChecklistItem,
  auditExamQuestions,
  buildBatchSlotPlan,
  buildCompactCoveredSummary,
  classify408Submodule,
  classifyMath1Submodule,
  ensureFillBlankPlaceholder,
  formatBatchSlotPlanPrompt,
  isChoiceQuestionType,
  isFillQuestionType,
  mergeKnowledgeChecklists,
  reorderExamQuestions,
  stripBatchMetaFromTitle,
  validateQuestionQuality,
} from './examPostProcess.ts';

import {
  isMissingSourceWrongColumnError,
  resolveQuestionSourceWrongId,
  type SourceWrongMeta,
} from './variantWriteback.ts';

export interface GeneratedQuestionItem {
  q_num: number;
  q_type: string;
  knowledge_point: string;
  difficulty: string;
  score_points: number;
  stem: string;
  options: string[] | null;
  answer: string;
  analysis: string;
  source_wrong_index?: number | null;
}

export interface GeneratedExamPayload {
  title: string;
  knowledge_checklist: Array<{
    topic: string;
    requirement: string;
  }>;
  questions: GeneratedQuestionItem[];
}

function createAbortError(message = '出卷任务已被取消。'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createAbortError();
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => {});
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          reject(createAbortError());
        } else {
          resolve(value);
        }
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

interface TypeAllocationTask {
  spec: QuestionTypeSpec;
  count: number;
}

function buildGenerationBatches(
  category: SubjectCategory,
  tasks: TypeAllocationTask[]
): TypeAllocationTask[][] {
  const batches: TypeAllocationTask[][] = [];
  const maxBatchItems = category === 'english1' || category === 'english2' ? 2 : 10;

  let currentBatch: TypeAllocationTask[] = [];
  let currentCount = 0;

  for (const task of tasks) {
    let remaining = task.count;
    while (remaining > 0) {
      const space = maxBatchItems - currentCount;
      if (space <= 0) {
        batches.push(currentBatch);
        currentBatch = [];
        currentCount = 0;
        continue;
      }
      const take = Math.min(remaining, space);
      currentBatch.push({ spec: task.spec, count: take });
      currentCount += take;
      remaining -= take;
      if (currentCount >= maxBatchItems) {
        batches.push(currentBatch);
        currentBatch = [];
        currentCount = 0;
      }
    }
  }

  if (currentBatch.length > 0) {
    batches.push(currentBatch);
  }
  return batches;
}

function mapQuestionTypeKey(category: SubjectCategory, qTypeRaw: string): string {
  const t = (qTypeRaw || '').toLowerCase();
  if (category === 'math1' || category === 'math2' || category === 'math3') {
    if (t.includes('选择')) return 'choice';
    if (t.includes('填空')) return 'fill';
    return 'essay';
  }
  if (category === 'cs408') {
    if (t.includes('选择') || t.includes('单选')) return 'choice';
    return 'essay';
  }
  if (category === 'english1' || category === 'english2') {
    if (t.includes('完形') || t.includes('完型')) return 'cloze';
    if (t.includes('阅读')) return 'reading';
    if (t.includes('新题型')) return 'new_type';
    if (t.includes('翻译') || t.includes('英译汉')) return 'translation';
    if (t.includes('小作文') || t.includes('应用文')) return 'small_writing';
    if (t.includes('大作文') || t.includes('图画') || t.includes('图表')) return 'large_writing';
    return 'reading';
  }
  if (t.includes('选择') || t.includes('判断') || t.includes('单选')) return 'choice';
  if (t.includes('填空') || t.includes('简答') || t.includes('名词解释')) return 'fill';
  return 'essay';
}

const RAG_PAGE_SIZE = 1000;
const RAG_MAX_FILTERED_PAGES = 2; // SQL 侧过滤最多分页取 2000 条候选
const RAG_MAX_FULL_SCAN_ROWS = 3000; // 常规书库全量分页扫描阈值
const RAG_FALLBACK_WINDOWS = 4; // 超大书库按全库均匀分窗覆盖前中后章节
const RAG_SQL_STOP_WORDS = new Set([
  '全书',
  '综合',
  '章节',
  '单元',
  '测验',
  '考核',
  '真题',
  '模拟',
  '试卷',
  '回顾',
  '重练',
  '错题',
  '考点',
  '题目',
  '解答',
  '分析',
  '计算',
  '证明',
  '下列',
  '以下',
  '关于',
  '已知',
  '求解',
  '选择题',
  '填空题',
  '解答题',
  '综合题',
]);

function sanitizePostgrestLikeTerm(raw: string): string {
  return raw
    .replace(/[,()*%"'\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

function extractSqlFilterKeywords(text: string, maxTokens = 24): string[] {
  const tokens = new Set<string>();
  const englishMatches = text.match(/[A-Za-z][A-Za-z0-9_+-]{1,24}/g) || [];
  for (const w of englishMatches) {
    const lower = w.toLowerCase();
    if (!RAG_SQL_STOP_WORDS.has(lower)) {
      tokens.add(lower);
    }
  }
  const cjkMatches = text.match(/[\u4e00-\u9fa5]{2,8}/g) || [];
  for (const phrase of cjkMatches) {
    if (!RAG_SQL_STOP_WORDS.has(phrase)) {
      tokens.add(phrase);
    }
    if (phrase.length > 3) {
      for (let i = 0; i <= phrase.length - 2; i += 1) {
        const bigram = phrase.slice(i, i + 2);
        if (!RAG_SQL_STOP_WORDS.has(bigram)) {
          tokens.add(bigram);
        }
      }
    }
  }
  return Array.from(tokens).slice(0, maxTokens);
}

async function fetchExamCandidateChunks(params: {
  admin: ReturnType<typeof getAdminSupabase>;
  userId: string;
  subject: string;
  materialIds?: string[];
  isFullLibraryScope: boolean;
  unitTags: string[];
  queryText: string;
  signal?: AbortSignal;
}): Promise<ChunkRow[]> {
  const { admin, userId, subject, materialIds, isFullLibraryScope, unitTags, queryText, signal } =
    params;
  const candidateMap = new Map<string, ChunkRow>();

  const appendRows = (rows: ChunkRow[] | null | undefined) => {
    for (const row of rows || []) {
      if (row?.id && !candidateMap.has(row.id)) {
        candidateMap.set(row.id, row);
      }
    }
  };

  const buildScopedSelect = () => {
    let query = admin
      .from('material_chunks')
      .select('id, filename, unit_tag, chapter, content, keywords')
      .eq('user_id', userId)
      .eq('subject', subject);
    if (materialIds && materialIds.length > 0) {
      query = query.in('material_id', materialIds);
    }
    return query;
  };

  // 1. 非全书范围：先在 SQL 侧按章节/unit_tag 与 keywords[] 过滤，并按 material_id + chunk_index 确定性排序分页
  if (!isFullLibraryScope) {
    const chapterTerms = Array.from(
      new Set(unitTags.map(sanitizePostgrestLikeTerm).filter((t) => t.length >= 2))
    ).slice(0, 8);

    if (chapterTerms.length > 0) {
      const orExpr = chapterTerms
        .flatMap((term) => [`chapter.ilike.*${term}*`, `unit_tag.ilike.*${term}*`])
        .join(',');

      for (let page = 0; page < RAG_MAX_FILTERED_PAGES; page += 1) {
        throwIfAborted(signal);
        const from = page * RAG_PAGE_SIZE;
        const to = from + RAG_PAGE_SIZE - 1;
        const { data, error } = await buildScopedSelect()
          .or(orExpr)
          .order('material_id', { ascending: true })
          .order('chunk_index', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to);

        if (error) {
          console.warn('[examAgent] chapter SQL filter fallback:', error.message);
          break;
        }
        const rows = (data || []) as ChunkRow[];
        appendRows(rows);
        if (rows.length < RAG_PAGE_SIZE) {
          break;
        }
      }
    }

    const sqlKeywords = extractSqlFilterKeywords(queryText, 24);
    if (sqlKeywords.length > 0 && candidateMap.size < 200) {
      for (let page = 0; page < RAG_MAX_FILTERED_PAGES; page += 1) {
        throwIfAborted(signal);
        const from = page * RAG_PAGE_SIZE;
        const to = from + RAG_PAGE_SIZE - 1;
        const { data, error } = await buildScopedSelect()
          .overlaps('keywords', sqlKeywords)
          .order('material_id', { ascending: true })
          .order('chunk_index', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to);

        if (error) {
          console.warn('[examAgent] keywords SQL filter fallback:', error.message);
          break;
        }
        const rows = (data || []) as ChunkRow[];
        appendRows(rows);
        if (rows.length < RAG_PAGE_SIZE) {
          break;
        }
      }
    }
  }

  // 2. 全书考核或 SQL 过滤候选不足时：按确定性顺序分页扫描；超大书库按全库均匀分窗确保靠后章节可被检索
  if (isFullLibraryScope || candidateMap.size < 40) {
    throwIfAborted(signal);
    let countQuery = admin
      .from('material_chunks')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('subject', subject);
    if (materialIds && materialIds.length > 0) {
      countQuery = countQuery.in('material_id', materialIds);
    }
    const { count: totalCountRaw, error: countErr } = await countQuery;
    if (!countErr && totalCountRaw === 0) {
      return Array.from(candidateMap.values());
    }
    const totalCount = !countErr && typeof totalCountRaw === 'number' ? totalCountRaw : 0;

    if (totalCount > RAG_MAX_FULL_SCAN_ROWS) {
      const maxStart = Math.max(0, totalCount - RAG_PAGE_SIZE);
      const offsets = Array.from(
        new Set(
          Array.from({ length: RAG_FALLBACK_WINDOWS }, (_, idx) =>
            Math.round((idx * maxStart) / Math.max(1, RAG_FALLBACK_WINDOWS - 1))
          )
        )
      );
      for (const from of offsets) {
        throwIfAborted(signal);
        const to = from + RAG_PAGE_SIZE - 1;
        const { data, error } = await buildScopedSelect()
          .order('material_id', { ascending: true })
          .order('chunk_index', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to);

        if (error) {
          console.warn('[examAgent] windowed chunk scan error:', error.message);
          break;
        }
        appendRows(data as ChunkRow[] | null);
      }
    } else {
      const maxPages = Math.max(1, Math.ceil(RAG_MAX_FULL_SCAN_ROWS / RAG_PAGE_SIZE));
      for (let page = 0; page < maxPages; page += 1) {
        throwIfAborted(signal);
        const from = page * RAG_PAGE_SIZE;
        const to = from + RAG_PAGE_SIZE - 1;
        const { data, error } = await buildScopedSelect()
          .order('material_id', { ascending: true })
          .order('chunk_index', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to);

        if (error) {
          console.warn('[examAgent] paginated chunk scan error:', error.message);
          break;
        }
        const rows = (data || []) as ChunkRow[];
        appendRows(rows);
        if (rows.length < RAG_PAGE_SIZE) {
          break;
        }
      }
    }
  }

  return Array.from(candidateMap.values());
}

function sampleDiverseBookChunks(rows: ChunkRow[], maxChunks = 16): ChunkRow[] {
  if (rows.length <= maxChunks) return rows;
  const byChapter = new Map<string, ChunkRow[]>();
  for (const row of rows) {
    const key = `${row.filename || ''}::${row.chapter || row.unit_tag || '默认'}`;
    if (!byChapter.has(key)) byChapter.set(key, []);
    byChapter.get(key)!.push(row);
  }
  const buckets = Array.from(byChapter.values());
  if (buckets.length > maxChunks) {
    const picked: ChunkRow[] = [];
    for (let i = 0; i < maxChunks; i += 1) {
      const bucketIdx = Math.min(
        buckets.length - 1,
        Math.round((i * (buckets.length - 1)) / Math.max(1, maxChunks - 1))
      );
      const bucket = buckets[bucketIdx];
      if (bucket && bucket.length > 0) {
        picked.push(bucket[0]);
      }
    }
    return picked;
  }

  const picked: ChunkRow[] = [];
  let round = 0;
  while (picked.length < maxChunks) {
    let addedInRound = false;
    for (const bucket of buckets) {
      if (round < bucket.length) {
        picked.push(bucket[round]);
        addedInRound = true;
        if (picked.length >= maxChunks) break;
      }
    }
    if (!addedInRound) break;
    round += 1;
  }
  return picked;
}

async function insertExamRowWithFallback(
  admin: ReturnType<typeof getAdminSupabase>,
  payload: {
    user_id: string;
    title: string;
    subject: string;
    units: string;
    mode: '单元测验' | '错题回顾' | '错题重练' | '全书考核' | '查漏验收';
    difficulty: string;
    duration_min: number;
    knowledge_checklist: Array<{ topic: string; requirement: string }>;
    web_sources: WebReferenceItem[];
    source_wrong_question_ids?: string[];
  }
) {
  let workingPayload: Record<string, unknown> = { ...payload };
  if (!payload.source_wrong_question_ids || payload.source_wrong_question_ids.length === 0) {
    delete workingPayload.source_wrong_question_ids;
  }

  let res = await admin.from('exams').insert(workingPayload).select().single();
  if (res.error && isMissingSourceWrongColumnError(res.error)) {
    const { source_wrong_question_ids: _ignored, ...withoutSourceIds } = workingPayload;
    workingPayload = withoutSourceIds;
    res = await admin.from('exams').insert(workingPayload).select().single();
  }
  if (res.error && /check|mode/i.test(res.error.message) && !/subject/i.test(res.error.message)) {
    const fallbackMode =
      payload.mode === '错题回顾'
        ? '错题重练'
        : payload.mode === '全书考核'
        ? '查漏验收'
        : payload.mode;
    if (fallbackMode !== payload.mode) {
      res = await admin
        .from('exams')
        .insert({ ...workingPayload, mode: fallbackMode })
        .select()
        .single();
    }
  }
  if (res.error || !res.data) {
    throw new Error(`保存试卷失败：${res.error?.message || '未知数据库错误'}`);
  }
  return res.data;
}

async function insertQuestionsWithFallback(
  admin: ReturnType<typeof getAdminSupabase>,
  rows: Array<Record<string, unknown>>
) {
  let res = await admin
    .from('questions')
    .insert(rows)
    .select()
    .order('q_num', { ascending: true });

  if (res.error && isMissingSourceWrongColumnError(res.error)) {
    const stripped = rows.map(({ source_wrong_question_id: _ignored, ...rest }) => rest);
    res = await admin
      .from('questions')
      .insert(stripped)
      .select()
      .order('q_num', { ascending: true });
  }
  return res;
}

function buildFullBookSpec(cfg: SubjectConfig): string {
  const mods = cfg.subModules.filter((m) => m !== '全书综合');
  switch (cfg.category) {
    case 'math1':
      return '【全书考核 · 真题对标要求】请覆盖高等数学（约60%）、线性代数（约20%）、概率论与数理统计（约20%）全书重点章节，严格对标历年考研数学一真题的命题深度、计算量与压轴综合度，注重复合函数、积分/微分方程、中值定理、曲线曲面积分、矩阵特征值/二次型与数理统计综合应用。';
    case 'math2':
      return '【全书考核 · 数学二考纲铁律】请覆盖高等数学（约78%）与线性代数（约22%）核心章节，严格对标历年考研数学二真题难度与物理/几何应用深度。⚠️严禁出现概率论与数理统计、三重积分、曲线曲面积分、无穷级数、空间解析几何与向量代数等数一专属超纲考点！';
    case 'math3':
      return '【全书考核 · 数学三真题对标要求】请覆盖微积分（约60%，含经济应用如边际、弹性与利润最值）、线性代数（约20%）、概率论与数理统计（约20%），严禁出现曲面积分、傅里叶级数与空间向量代数等超纲内容。';
    case 'cs408':
      return '【全书考核 · 真题对标要求】请均匀覆盖数据结构（约30%）、计算机组成原理（约30%）、操作系统（约23%）、计算机网络（约17%）整本教材核心章节，严格对标 408 统考真题难度，重点考查算法最优复杂度设计、指令流水线/Cache映射/虚存转换、PV同步与页面置换、TCP拥塞控制与路由协议等硬核真题风格考点。';
    case 'english1':
      return '【全书考核 · 英语一真题对标要求】严格对标近年考研英语一真题学术阅读难度、长难句密度、干扰项逻辑（Part A/B）、5句划线英译汉（10分）与图画大作文（20分）命题立意，全面检验词汇语法、篇章逻辑与写作输出能力。';
    case 'english2':
      return '【全书考核 · 英语二真题对标要求】严格对标近年考研英语二真题风格：Part A 阅读偏向经济、职场、社会生活与科普应用；Part B 为多项对应或小标题匹配；Part C 为约 150 词整段英译汉（15 分）；大作文为柱状图/饼图/折线图/表格图表作文（15 分）。';
    default:
      return `【全书考核 · ${cfg.name}真题对标要求】请均匀覆盖 ${
        mods.length > 0 ? mods.join('、') : '全部核心章节'
      }，严格对标专业课考研真题深度，兼顾概念辨析、原理简答与核心计算/综合分析大题。${
        cfg.syllabusNotes ? `\n考纲重点与范围提示：${cfg.syllabusNotes}` : ''
      }`;
  }
}

const ALLOWED_MERMAID_HEADER_RE =
  /^(?:flowchart(?:\s+(?:TD|TB|LR|RL|BT|td|tb|lr|rl|bt))?|graph\s+(?:TD|TB|LR|RL|BT|td|tb|lr|rl|bt)|sequenceDiagram|stateDiagram-v2|stateDiagram)(?:\s|$)/;
const FORBIDDEN_MERMAID_DIRECTIVE_RE = /<script\b|javascript:|on\w+\s*=|^\s*click\s+/im;

function hasUnbalancedDoubleQuotes(line: string): boolean {
  let count = 0;
  for (let i = 0; i < line.length; i += 1) {
    if (line[i] === '\\') {
      i += 1;
      continue;
    }
    if (line[i] === '"') {
      count += 1;
    }
  }
  return count % 2 !== 0;
}

export function validateMermaidSource(rawSource: string): {
  valid: boolean;
  cleaned: string;
  reason?: string;
} {
  const cleaned = rawSource
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*%%\{[\s\S]*?\}%%\s*$/gm, '')
    .trim();

  if (!cleaned) {
    return { valid: false, cleaned: '', reason: 'empty' };
  }
  if (cleaned.length > 8000) {
    return { valid: false, cleaned, reason: 'too_long' };
  }
  if (FORBIDDEN_MERMAID_DIRECTIVE_RE.test(cleaned)) {
    return { valid: false, cleaned, reason: 'forbidden_directive' };
  }

  const meaningfulLines = cleaned
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('%%'));

  if (meaningfulLines.length < 2 || meaningfulLines.length > 120) {
    return { valid: false, cleaned, reason: 'line_count_out_of_range' };
  }
  if (!ALLOWED_MERMAID_HEADER_RE.test(meaningfulLines[0])) {
    return { valid: false, cleaned, reason: 'disallowed_diagram_type' };
  }

  for (const line of meaningfulLines) {
    if (hasUnbalancedDoubleQuotes(line)) {
      return { valid: false, cleaned, reason: 'unbalanced_quotes' };
    }
  }

  return { valid: true, cleaned };
}

export function sanitizeMermaidBlocksInMarkdown(text: string): string {
  if (!text || !text.includes('```')) return text;
  return text.replace(/```[ \t]*mermaid[ \t]*\r?\n([\s\S]*?)```/gi, (_match, rawBody: string) => {
    const check = validateMermaidSource(rawBody);
    if (check.valid) {
      return `\`\`\`mermaid\n${check.cleaned}\n\`\`\``;
    }
    const fallbackBody = check.cleaned || rawBody.replace(/\r\n?/g, '\n').trim();
    return `\`\`\`text\n${fallbackBody}\n\`\`\``;
  });
}

function buildSubjectRules(cfg: SubjectConfig): string {
  switch (cfg.category) {
    case 'math1':
      return '数学一涵盖高等数学、线性代数、概率论与数理统计。所有数学符号、上下标、积分、极限、矩阵请严格使用 LaTeX（行内 $...$，独立公式 $$...$$）。务必确保题设严谨、极限存在条件成立、计算结果精确无误。';
    case 'math2':
      return '【考研数学二考纲严格约束】仅考查高等数学（一元/多元微积分、二重积分、常微分方程）与线性代数（约占22%）。绝对禁止出现任何超纲考点：严禁概率论与数理统计、随机变量/分布/期望方差、三重积分、第一/二类曲线曲面积分、格林/高斯/斯托克斯公式、无穷级数/幂级数/傅里叶级数、空间解析几何与向量代数。所有公式使用 LaTeX（$...$ / $$...$$），计算精准无误。';
    case 'math3':
      return '【考研数学三考纲严格约束】涵盖微积分（可结合边际分析/弹性等经济应用）、线性代数、概率论与数理统计；严禁出现曲线曲面积分、傅里叶级数、空间向量代数与欧拉方程。所有公式使用 LaTeX（$...$ / $$...$$）。';
    case 'cs408':
      return [
        '408涵盖数据结构、计算机组成原理、操作系统、计算机网络。涉及算法设计或代码跟踪时，使用标准 C/C++ 代码块（```cpp ... ```），并给出时间复杂度与空间复杂度分析；涉及二进制/地址转换/PV操作/TCP状态时请确保数值精确。',
        '【408 题图与表格规范】',
        '1. 适用配图场景：考查树（二叉树/BST/AVL/哈夫曼树/B树）、图（有向/无向/带权/DAG/AOE网）、网络拓扑、协议交互时序（TCP 握手挥手/滑动窗口/ARP等）或进程/TCP 状态转换，且图示能显著提升题意清晰度时，使用 ```mermaid 代码块出图；纯概念或纯数值题不要强行画图。',
        '2. Mermaid 语法约束：仅允许使用 flowchart TD / flowchart LR、sequenceDiagram、stateDiagram-v2 三种图类型；节点 ID 必须为纯英文/数字/下划线（禁止用中文或 end/subgraph 等保留字作 ID）；节点文本含中文、括号、冒号、运算符等特殊字符时必须用英文双引号包裹（如 N1["根结点(10)"]）；不要使用 HTML 标签或复杂样式指令。',
        '3. 二叉树防歧义铁律：绘制二叉树时，若某结点只有单孩子（仅左孩子或仅右孩子），连线必须显式标注 -->|左| 或 -->|右|（如 A -->|左| B），严禁省略方向标签造成左右子树歧义；双孩子也建议按左先右后标注 -->|左|、-->|右|。',
        '4. 图文严格一致：图中所有结点值、边权、方向、状态名、IP/端口/序号必须与题干文字、选项、参考答案及解析推导 100% 一致。',
        '5. 表格优先场景：页表/快表（TLB）、Cache 地址位域与映射、路由表/转发表、进程调度/银行家算法状态表、邻接矩阵与指令格式位域一律使用标准 Markdown 管道表格（| 列1 | 列2 | 与 |---|---|，单元格公式用 $...$），不要硬画成流程图。',
        '6. 硬件电路禁区：CPU 数据通路、微程序控制器、ALU 门电路、总线时序波形等硬件电路图严禁用 Mermaid 硬画，改用「分步数据流路径 + 寄存器/控制信号 Markdown 表格」结构化表述。',
      ].join('\n');
    case 'english1':
      return '英语一涵盖完形填空、阅读理解、新题型、5句划线翻译（10分）与小作文/图画大作文（20分）。阅读与新题型需给出贴合考研英语一风格的学术短文与长难句剖析，解析中需逐项分析干扰项设置逻辑。';
    case 'english2':
      return '英语二涵盖完形填空、阅读理解、新题型（多项对应/小标题）、150词整段英译汉（15分）、小作文与图表大作文（15分，stem 需提供清晰的文字版统计图表数据）。解析中需突出英语二的段落结构、句意衔接与得分要点。';
    default:
      return `【${cfg.name}专业课命题规范】请依据已入库教辅资料、真题风格与大纲要点出题（覆盖子模块：${
        cfg.subModules.filter((m) => m !== '全书综合').join('、') || '核心原理与综合应用'
      }）。涉及计算推导、物理量单位或力学/电路/工程公式时使用规范 LaTeX（$...$ / $$...$$），涉及程序代码时使用标准 Markdown 代码块，并给出清晰分步采分点。${
        cfg.syllabusNotes ? `\n考纲与重点约束：${cfg.syllabusNotes}` : ''
      }`;
  }
}

export async function generateExamWorkflow(params: {
  userId: string;
  subject: string;
  subjectConfigs?: SubjectConfig[];
  units: string;
  materialIds?: string[];
  durationMin: number;
  difficulty: '基础' | '强化' | '真题';
  questionCount?: number;
  allocationMode?: 'auto' | 'custom';
  questionCounts?: Record<string, number>;
  useWeb: boolean;
  mode: '单元测验' | '错题回顾' | '错题重练' | '全书考核' | '查漏验收';
  reviewStrategy?: 'original' | 'variant';
  wrongQuestionIds?: string[];
  sourceWrongMeta?: SourceWrongMeta[];
  usePastExams?: boolean;
  pastExamYears?: number[];
  providerChoice?: ProviderChoice;
  extraGuidance?: string;
  signal?: AbortSignal;
  onProgress?: (info: { stageIndex: number; stageLabel: string; pct: number }) => void;
}) {
  const admin = getAdminSupabase();
  const reportProgress = (info: { stageIndex: number; stageLabel: string; pct: number }) => {
    if (params.signal?.aborted) return;
    params.onProgress?.(info);
  };
  throwIfAborted(params.signal);
  reportProgress({ stageIndex: 0, stageLabel: '检索本地教辅与考纲资料...', pct: 15 });
  const subjectCfg = resolveSubjectConfig(params.subject, params.subjectConfigs);
  const effectiveDifficulty: '基础' | '强化' | '真题' =
    params.mode === '全书考核' ? '真题' : params.difficulty;

  // ---------------------------------------------------------------------------
  // Resolve per-type counts (auto smart allocation vs custom per-type counts)
  // ---------------------------------------------------------------------------
  let effectiveCounts: Record<string, number>;
  if (params.allocationMode === 'custom' && params.questionCounts) {
    effectiveCounts = clampQuestionCounts(
      params.subject,
      params.questionCounts,
      params.subjectConfigs
    );
    if (sumQuestionCounts(effectiveCounts) <= 0) {
      throw new Error('自定义题型时请至少保留 1 道题（或切换为智能生成题量）。');
    }
  } else if (params.questionCounts && sumQuestionCounts(params.questionCounts) > 0) {
    effectiveCounts = clampQuestionCounts(
      params.subject,
      params.questionCounts,
      params.subjectConfigs
    );
  } else {
    effectiveCounts = computeSmartQuestionCounts({
      subject: params.subject,
      durationMin: params.durationMin,
      mode: params.mode,
      units: params.units,
      subjectConfigs: params.subjectConfigs,
    });
  }

  const effectiveDurationMin = resolveExamDurationMin({
    subject: params.subject,
    mode: params.mode,
    counts: effectiveCounts,
    requestedDurationMin: params.durationMin,
    subjectConfigs: params.subjectConfigs,
  });

  // ---------------------------------------------------------------------------
  // Special path: 错题回顾 (Review & Re-do Historical Wrong Questions)
  // ---------------------------------------------------------------------------
  let reviewGuidance = params.extraGuidance || '';
  let effectiveSourceWrongIds: string[] = Array.isArray(params.wrongQuestionIds)
    ? params.wrongQuestionIds.filter(Boolean)
    : [];
  let effectiveSourceWrongMeta: SourceWrongMeta[] = Array.isArray(params.sourceWrongMeta)
    ? [...params.sourceWrongMeta]
    : [];
  const trimmedUnits = String(params.units || '').trim();
  const isFullLibraryScope =
    params.mode === '全书考核' ||
    !trimmedUnits ||
    trimmedUnits === '全书（已入库全部内容）' ||
    trimmedUnits === '全书范围（默认全书）';
  let resolvedUnits =
    params.mode === '全书考核'
      ? getFullBookScopeDesc(params.subject, params.subjectConfigs)
      : isFullLibraryScope
      ? '全书（已入库全部内容）'
      : trimmedUnits;

  if (params.mode === '全书考核') {
    const fullBookSpec = buildFullBookSpec(subjectCfg);
    reviewGuidance = `${reviewGuidance ? `${reviewGuidance}\n\n` : ''}${fullBookSpec}`;
  }

  if (params.mode === '错题回顾') {
    let wqQuery = admin
      .from('wrong_questions')
      .select('*, questions(id, q_num, q_type, knowledge_point, difficulty, score_points, stem, options_json, answer, analysis)')
      .eq('user_id', params.userId)
      .eq('subject', params.subject)
      .order('created_at', { ascending: false });

    if (params.wrongQuestionIds && params.wrongQuestionIds.length > 0) {
      wqQuery = wqQuery.in('id', params.wrongQuestionIds);
    }

    const { data: wrongRows, error: wqErr } = await wqQuery;
    if (wqErr) {
      throw new Error(`读取历史错题失败：${wqErr.message}`);
    }

    const validRows = (wrongRows || []).filter((r) => Boolean(r.questions));
    if (validRows.length === 0) {
      throw new Error(`当前科目「${params.subject}」暂无历史错题记录，请先完成批改归档错题后再使用错题回顾模式。`);
    }

    // Prioritize 待巩固 > 已重练 > 已掌握
    const statusOrder: Record<string, number> = { 待巩固: 0, 已重练: 1, 已掌握: 2 };
    validRows.sort(
      (a, b) => (statusOrder[a.mastery_status] ?? 9) - (statusOrder[b.mastery_status] ?? 9)
    );

    // Deduplicate by original question_id while preserving order
    const seenQIds = new Set<string>();
    const uniqueRows = validRows.filter((row) => {
      const q = row.questions as { id?: string } | null;
      const qid = q?.id || row.question_id;
      if (seenQIds.has(qid)) return false;
      seenQIds.add(qid);
      return true;
    });

    const strategy = params.reviewStrategy || 'original';

    if (strategy === 'original') {
      throwIfAborted(params.signal);
      reportProgress({ stageIndex: 1, stageLabel: '正在从错题库调取原题组卷...', pct: 70 });
      let pickedRows = uniqueRows;

      // If user did NOT manually select specific wrong-question checkboxes, apply per-type or smart caps
      if (!params.wrongQuestionIds || params.wrongQuestionIds.length === 0) {
        if (params.allocationMode === 'custom') {
          const remainingByKey = { ...effectiveCounts };
          const typeMatched: typeof uniqueRows = [];
          for (const row of uniqueRows) {
            const q = row.questions as { q_type?: string };
            const key = mapQuestionTypeKey(subjectCfg.category, q?.q_type || '');
            if ((remainingByKey[key] || 0) > 0) {
              typeMatched.push(row);
              remainingByKey[key] -= 1;
            }
          }
          // If type filters left 0 matches (e.g. user only had解答题 in history), keep total cap fallback
          const totalCap = Math.max(1, sumQuestionCounts(effectiveCounts));
          pickedRows = typeMatched.length > 0 ? typeMatched : uniqueRows.slice(0, totalCap);
        } else {
          const autoCap = Math.min(uniqueRows.length, Math.max(3, sumQuestionCounts(effectiveCounts)));
          pickedRows = uniqueRows.slice(0, autoCap);
        }
      }

      const checklistMap = new Map<string, string>();
      const clonedQuestions = pickedRows.map((row, idx) => {
        const q = row.questions as {
          q_type: string;
          knowledge_point: string;
          difficulty: string;
          score_points: number;
          stem: string;
          options_json: string[] | null;
          answer: string;
          analysis: string;
        };
        const kp = q.knowledge_point || row.unit_tag || '历史错题';
        if (!checklistMap.has(kp)) {
          checklistMap.set(kp, `错题回顾 · 原错因：${row.error_reason || '重点巩固'}`);
        }
        return {
          user_id: params.userId,
          q_num: idx + 1,
          q_type: q.q_type || '综合题',
          knowledge_point: kp,
          difficulty: q.difficulty || params.difficulty,
          score_points: Number(q.score_points) || 10,
          stem: q.stem || '',
          options_json: Array.isArray(q.options_json) ? q.options_json : null,
          answer: q.answer || '',
          analysis: `${q.analysis || ''}\n\n【历史错因提醒】${row.error_reason || '注意审题与规范步骤'}（上次得分 ${row.score}/${row.max_score}）`,
          source_wrong_question_id: String(row.id),
        };
      });

      if (clonedQuestions.length === 0) {
        throw new Error('未能筛选出可重做的历史错题，已取消生成空试卷。');
      }

      const unitSummary = Array.from(checklistMap.keys()).slice(0, 4).join('、') || resolvedUnits;
      throwIfAborted(params.signal);
      const examRow = await insertExamRowWithFallback(admin, {
        user_id: params.userId,
        title: `【错题回顾 · 原题重做】${params.subject} 历史错题专项卷（共 ${clonedQuestions.length} 题）`,
        subject: params.subject,
        units: unitSummary,
        mode: '错题回顾',
        difficulty: params.difficulty,
        duration_min: params.durationMin,
        knowledge_checklist: Array.from(checklistMap.entries()).map(([topic, requirement]) => ({
          topic,
          requirement,
        })),
        web_sources: [],
        source_wrong_question_ids: pickedRows.map((row) => String(row.id)),
      });

      let questionsSaved = false;
      try {
        const { data: questionRows, error: qError } = await insertQuestionsWithFallback(
          admin,
          clonedQuestions.map((q) => ({ ...q, exam_id: examRow.id }))
        );

        if (qError) {
          throw new Error(`保存错题回顾题目失败：${qError.message}`);
        }
        if (!questionRows || questionRows.length === 0) {
          throw new Error('保存错题回顾题目失败：未写入任何题目记录，已回滚空试卷。');
        }
        questionsSaved = true;

        return {
          exam: examRow,
          questions: questionRows,
          usedProvider: '历史错题库原题直调',
          ragChunkCount: 0,
          effectiveCounts,
        };
      } finally {
        if (!questionsSaved) {
          try {
            await admin
              .from('exams')
              .delete()
              .eq('id', examRow.id)
              .eq('user_id', params.userId);
          } catch (rollbackErr) {
            console.error('[examAgent] failed to rollback review exam row:', rollbackErr);
          }
        }
      }
    }

    // Variant strategy inside 错题回顾: synthesize targeted extraGuidance from wrong questions
    const selectedForVariant =
      params.wrongQuestionIds && params.wrongQuestionIds.length > 0
        ? uniqueRows
        : uniqueRows.slice(0, Math.min(8, uniqueRows.length));

    effectiveSourceWrongIds = selectedForVariant.map((r) => String(r.id));
    effectiveSourceWrongMeta = selectedForVariant.map((r) => ({
      id: String(r.id),
      knowledgePoint:
        (r.questions as { knowledge_point?: string } | null)?.knowledge_point ||
        r.unit_tag ||
        '',
    }));

    const points = Array.from(
      new Set(
        selectedForVariant.map(
          (r) =>
            (r.questions as { knowledge_point?: string } | null)?.knowledge_point ||
            r.unit_tag ||
            '高频错题'
        )
      )
    );
    if (!resolvedUnits || resolvedUnits === '历史错题回顾') {
      resolvedUnits = points.slice(0, 5).join('、') || '历史错题变式回顾';
    }

    const snippetText = selectedForVariant
      .map((r, i) => {
        const q = r.questions as { knowledge_point?: string; q_type?: string; stem?: string } | null;
        return `错题 ${i + 1} [${q?.q_type || '题型'} · 考点：${q?.knowledge_point || r.unit_tag} · 错因：${r.error_reason}]：\n原题摘要：${(q?.stem || '').slice(0, 240)}`;
      })
      .join('\n\n');

    reviewGuidance = `${reviewGuidance ? `${reviewGuidance}\n\n` : ''}请围绕以下学生历史错题与暴露错因，命制“错题回顾同源变式题”，重点改变条件、设问或陷阱角度以检验是否真正攻克：\n${snippetText}`;
  }

  // ---------------------------------------------------------------------------
  // Standard / Variant / Targeted Exam Generation (with Per-Type Allocation)
  // ---------------------------------------------------------------------------
  const unitTags = resolvedUnits
    .split(/[,，、;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunkRows = await raceWithAbort(
    fetchExamCandidateChunks({
      admin,
      userId: params.userId,
      subject: params.subject,
      materialIds: params.materialIds,
      isFullLibraryScope,
      unitTags,
      queryText: `${resolvedUnits} ${reviewGuidance}`,
      signal: params.signal,
    }),
    params.signal
  );

  const rawChunks = chunkRows.filter(
    (c) => !isChunkOutOfSyllabus(c, subjectCfg.category, resolvedUnits)
  );
  const relevantChunks = isFullLibraryScope
    ? sampleDiverseBookChunks(rawChunks, 16)
    : rankRelevantChunks(
        rawChunks,
        `${params.subject} ${resolvedUnits} ${reviewGuidance}`,
        unitTags,
        10
      );

  const ragContext =
    relevantChunks.length > 0
      ? relevantChunks
          .map(
            (c, i) =>
              `[讲义片段 ${i + 1} | 书名: ${c.filename} | 章节: ${c.chapter || c.unit_tag}]\n${c.content}`
          )
          .join('\n\n')
      : '（用户暂未上传该单元本地教辅，请严格依据最新考研大纲命题。）';

  let webSummary = '';
  let webSources: WebReferenceItem[] = [];
  if (params.useWeb) {
    throwIfAborted(params.signal);
    reportProgress({ stageIndex: 0, stageLabel: '正在联网检索最新考研大纲与真题规律...', pct: 25 });
    const webQueryTopic = isFullLibraryScope
      ? `${params.subject} 考研真题 命题规律 考点分值分布`
      : resolvedUnits;
    const webRes = await raceWithAbort(
      searchKaoyanRefs(params.subject, webQueryTopic, 'exam_style'),
      params.signal
    );
    throwIfAborted(params.signal);
    webSummary = webRes.summary;
    webSources = webRes.sources;
  }

  // Optional Real Past Exam Style Reference (strictly isolated in past_exam_papers table)
  let pastExamStyleContext = '';
  if (params.usePastExams) {
    throwIfAborted(params.signal);
    let pastQuery = admin
      .from('past_exam_papers')
      .select('exam_year, title, paper_content, tags')
      .eq('user_id', params.userId)
      .eq('subject', params.subject)
      .order('exam_year', { ascending: false })
      .limit(3);

    if (Array.isArray(params.pastExamYears) && params.pastExamYears.length > 0) {
      pastQuery = pastQuery.in('exam_year', params.pastExamYears.slice(0, 10));
    }

    const { data: pastRows, error: pastErr } = await pastQuery;
    if (!pastErr && Array.isArray(pastRows) && pastRows.length > 0) {
      pastExamStyleContext = pastRows
        .map(
          (p) =>
            `[${p.exam_year}年真题 · ${p.title}${
              Array.isArray(p.tags) && p.tags.length > 0 ? ` · 标签: ${p.tags.join('、')}` : ''
            }]\n${String(p.paper_content || '').slice(0, 1400)}`
        )
        .join('\n\n');
    }
  }

  const subjectRules = buildSubjectRules(subjectCfg);

  const specs = getQuestionSpecsForSubject(params.subject, params.subjectConfigs);
  const tasks: TypeAllocationTask[] = specs
    .map((spec) => ({ spec, count: effectiveCounts[spec.key] || 0 }))
    .filter((t) => t.count > 0);

  const batches = buildGenerationBatches(subjectCfg.category, tasks);
  let allQuestions: GeneratedQuestionItem[] = [];
  let examTitle = '';
  const batchChecklists: Array<KnowledgeChecklistItem[] | undefined> = [];
  let usedProviderName = '';

  const systemInstruction = `你是中国研究生招生考试（考研）资深命题专家，擅长【${params.subject}】命题与阶段测评设计。
要求：
1. 严格遵循考研大纲，绝不超纲；严格按照用户指定的【各题型数量与分值】出题，一题不增、一题不减。
2. ${subjectRules}
3. 每道题必须给出明确考点标签（knowledge_point）、分值（score_points）、详细采分步骤（analysis）与易错点提示；试卷标题 title 中不要包含“(第1/5批)”等批次字样。
4. 必须严格输出合法 JSON，格式如下：
{
  "title": "试卷标题",
  "knowledge_checklist": [
    { "topic": "核心知识点名称", "requirement": "考查要求（理解/掌握/综合运用）" }
  ],
  "questions": [
    {
      "q_num": 1,
      "q_type": "选择题",
      "knowledge_point": "考点标签",
      "difficulty": "强化",
      "score_points": 5,
      "stem": "题干正文（支持 LaTeX、Markdown 表格与代码块）",
      "options": ["A. ...", "B. ...", "C. ...", "D. ..."],
      "answer": "参考答案",
      "analysis": "【采分步骤】...\n【易错点提示】..."${
        effectiveSourceWrongIds.length > 0
          ? ',\n      "source_wrong_index": 1'
          : ''
      }
    }
  ]
}
非选择题（如填空题、解答题、综合应用题、英语各大题型）的 options 必须设为 null。${
    effectiveSourceWrongIds.length > 0
      ? `\n5. 【来源错题绑定】本卷针对「错题 1 ~ 错题 ${effectiveSourceWrongIds.length}」命制同源变式题，请为每道题填写整数字段 source_wrong_index（范围 1~${effectiveSourceWrongIds.length}），标明该题对应的源错题序号。`
      : ''
  }`;

  for (let bIdx = 0; bIdx < batches.length; bIdx++) {
    throwIfAborted(params.signal);
    const batch = batches[bIdx];
    const batchTotal = batch.reduce((s, item) => s + item.count, 0);
    const startNum = allQuestions.length + 1;
    const batchBasePct = Math.round(30 + (bIdx / Math.max(1, batches.length)) * 50);
    reportProgress({
      stageIndex: 1,
      stageLabel:
        batches.length > 1
          ? `正在按题型配比生成第 ${bIdx + 1}/${batches.length} 批题目...`
          : '正在按题型配比生成题目...',
      pct: batchBasePct,
    });
    const typeBreakdownDesc = batch
      .map(
        (item) =>
          `- ${item.spec.label}：严格出 ${item.count} ${item.spec.unit}（参考分值每${item.spec.unit} ${item.spec.defaultPoints} 分；格式要求：${item.spec.promptHint}）`
      )
      .join('\n');

    // Front-load exact submodule quota & per-question target points for full 408 / Math 1 papers
    const batchSlots = buildBatchSlotPlan({
      category: subjectCfg.category,
      totalCounts: effectiveCounts,
      batchStartQNum: startNum,
      batchTasks: batch.map((b) => ({
        key: b.spec.key,
        label: b.spec.label,
        count: b.count,
        defaultPoints: b.spec.defaultPoints,
      })),
    });
    const slotPlanPrompt = formatBatchSlotPlanPrompt(subjectCfg.category, batchSlots);

    // Compact 1-line-per-question anti-duplication summary (low token footprint for DeepSeek)
    const coveredHint =
      allQuestions.length > 0
        ? `\n${buildCompactCoveredSummary(allQuestions, subjectCfg.category)}`
        : '';

    const prompt = `请命制考研【${params.subject}】阶段模拟试卷${
      batches.length > 1 ? `（第 ${bIdx + 1}/${batches.length} 批，本批题号从第 ${startNum} 题开始；注意 JSON 的 title 字段不要写批次编号）` : ''
    }：
- 出卷模式：${params.mode}
- 考查单元/范围：${resolvedUnits}
- 建议时长：${effectiveDurationMin} 分钟
- 难度梯度：${effectiveDifficulty}
- 本批题型与数量（共 ${batchTotal} 项，严格按数量输出 questions 数组）：
${typeBreakdownDesc}${slotPlanPrompt ? `\n${slotPlanPrompt}` : ''}${coveredHint}
${reviewGuidance ? `\n- 专项重点要求：\n${reviewGuidance}\n` : ''}
【本地教辅检索片段】：
${ragContext}
${
  pastExamStyleContext
    ? `\n【历年真题库风格与设问参考（请模仿其严谨度与切入视角，不要原题照搬）】：\n${pastExamStyleContext}\n`
    : ''
}
${webSummary ? `【联网考纲与真题风向参考】：\n${webSummary}` : ''}`;

    throwIfAborted(params.signal);
    const generated = await raceWithAbort(
      generateJson<GeneratedExamPayload>({
        systemInstruction,
        prompt,
        provider: params.providerChoice,
      }),
      params.signal
    );
    throwIfAborted(params.signal);

    if (!usedProviderName) usedProviderName = generated.usedProvider;
    let batchPayload = generated.data;

    const shouldVerifyStem =
      subjectCfg.category === 'math1' ||
      subjectCfg.category === 'math2' ||
      subjectCfg.category === 'math3' ||
      subjectCfg.category === 'cs408' ||
      subjectCfg.category === 'custom_major';

    if (
      shouldVerifyStem &&
      Array.isArray(batchPayload.questions) &&
      batchPayload.questions.length > 0
    ) {
      throwIfAborted(params.signal);
      const verifyPct = Math.min(84, batchBasePct + Math.round(24 / Math.max(1, batches.length)));
      reportProgress({
        stageIndex: 2,
        stageLabel:
          batches.length > 1
            ? `正在审题并验算第 ${bIdx + 1}/${batches.length} 批公式、考纲与解答...`
            : '正在逐题审题并验算公式、考纲与解答...',
        pct: verifyPct,
      });
      try {
        const extraVerifyRule =
          subjectCfg.category === 'math1'
            ? '特别核查（数学一）：① 所有 LaTeX 公式须保证 $、$$、\\left/\\right、\\begin{...}/\\end{...} 严格成对闭合；② 填空题必须含下划线占位且 options 为 null，答案给出明确最终表达式；③ 解答题各小问标注分值之和必须严格等于该题 score_points；④ 未附有效题图时严禁出现「如图所示」「见下图」「图略」。'
            : subjectCfg.category === 'math2'
            ? '特别核查：本题不得涉及概率论/数理统计、三重积分、曲线曲面积分、无穷级数或空间向量代数；若误出超纲题，必须立刻替换为合法数二考点同题型题目！'
            : subjectCfg.category === 'math3'
            ? '特别核查：本题不得涉及曲面积分、傅里叶级数或空间向量代数。'
            : subjectCfg.category === 'cs408'
            ? '特别核查（408 图文、代码与分值一致性）：① 围栏代码块（```cpp 等）内严禁出现 $...$ LaTeX 定界符；② 选择题恰有 4 个互异且逻辑自洽的选项；③ 综合题各小问标注分值之和严格等于该题 score_points；④ 若题干或解析包含 ```mermaid 代码块，请核验仅使用 flowchart TD/LR、sequenceDiagram、stateDiagram-v2 且语法合法（节点 ID 纯英文、特殊字符用双引号、二叉树单孩子标 -->|左| / -->|右|），图文数值 100% 一致，硬件电路改用 Markdown 表格。'
            : '';
        const verified = await raceWithAbort(
          generateJson<GeneratedExamPayload>({
            systemInstruction: `你是严谨的考研试卷审题与验算专家。请逐题验算数学/专业课推导、边界条件、公式单位、代码逻辑与选择题选项唯一性。${extraVerifyRule}若发现某题计算错误、超纲、多解或选项与答案不一致，请直接修正该题并保持 JSON 结构与题目数量完全不变；若无误则原样返回 JSON。`,
            prompt: `请审题并验算以下试卷批次 JSON（科目：${params.subject}）：\n${JSON.stringify(batchPayload)}`,
            provider: params.providerChoice,
          }),
          params.signal
        );
        throwIfAborted(params.signal);
        if (
          verified.data &&
          Array.isArray(verified.data.questions) &&
          verified.data.questions.length > 0
        ) {
          batchPayload = verified.data;
        }
      } catch (verifyErr) {
        if (
          params.signal?.aborted ||
          (verifyErr instanceof Error && verifyErr.name === 'AbortError')
        ) {
          throw verifyErr;
        }
        // Keep original generated batch if verification pass fails
      }
    }

    if (bIdx === 0 && batchPayload.title) {
      examTitle = batchPayload.title;
    }
    if (Array.isArray(batchPayload.knowledge_checklist)) {
      batchChecklists.push(batchPayload.knowledge_checklist);
    }

    if (Array.isArray(batchPayload.questions)) {
      for (const q of batchPayload.questions) {
        if (!q || typeof q !== 'object' || !String(q.stem || '').trim()) {
          continue;
        }
        allQuestions.push({
          ...q,
          q_num: allQuestions.length + 1,
        });
      }
    }
  }

  if (allQuestions.length === 0) {
    throw new Error('AI 未能生成有效试题（返回 0 道题），已取消写入空试卷，请重试或切换模型。');
  }

  // Deterministic normalization before audit (fill-blank placeholder, null options on non-choice)
  allQuestions = allQuestions.map((q) => {
    const isChoice = isChoiceQuestionType(q);
    const isFill = isFillQuestionType(q);
    return {
      ...q,
      stem:
        subjectCfg.category === 'math1' && isFill
          ? ensureFillBlankPlaceholder(q.stem || '')
          : q.stem || '',
      options: isChoice && Array.isArray(q.options) ? q.options : null,
    };
  });

  // Initial subject-order sort & target score assignment (408 & Math 1; English 1 untouched)
  allQuestions = reorderExamQuestions(allQuestions, subjectCfg.category);

  // Controlled single-round local replacement for duplicate / quality-failing items (408 & Math 1)
  const MAX_LOCAL_REPLACE_ITEMS = 6;
  if (subjectCfg.category === 'cs408' || subjectCfg.category === 'math1') {
    const audit = auditExamQuestions(allQuestions, subjectCfg.category);
    if (audit.problematicIndices.length > 0) {
      throwIfAborted(params.signal);
      const targetIndices = audit.problematicIndices.slice(0, MAX_LOCAL_REPLACE_ITEMS);
      reportProgress({
        stageIndex: 2,
        stageLabel: `检测到 ${targetIndices.length} 道重题或格式异常，正在局部替换校验...`,
        pct: 88,
      });

      const reasonByIndex = new Map<number, string[]>();
      for (const dup of audit.duplicates) {
        const list = reasonByIndex.get(dup.duplicateIndex) || [];
        list.push(dup.reason);
        reasonByIndex.set(dup.duplicateIndex, list);
      }
      for (const qr of audit.qualityReports) {
        const list = reasonByIndex.get(qr.index) || [];
        list.push(...qr.issues.map((i) => i.message));
        reasonByIndex.set(qr.index, list);
      }

      const targetIndexSet = new Set(targetIndices);
      const keptQuestions = allQuestions.filter((_q, idx) => !targetIndexSet.has(idx));
      const keptSummary = buildCompactCoveredSummary(keptQuestions, subjectCfg.category, 45);

      const replaceSpecText = targetIndices
        .map((idx) => {
          const orig = allQuestions[idx];
          const sub =
            subjectCfg.category === 'cs408'
              ? classify408Submodule(orig)
              : classifyMath1Submodule(orig);
          const reasons = (reasonByIndex.get(idx) || ['需重新命制以避免重复或修复格式']).join('；');
          return `- replace_index=${idx} | 原题号=${orig.q_num} | 题型=${orig.q_type} | 必须所属子科目=${sub} | 严格目标分值=${orig.score_points}分 | 替换原因：${reasons}`;
        })
        .join('\n');

      try {
        const replaceRes = await raceWithAbort(
          generateJson<{
            replacements: Array<GeneratedQuestionItem & { replace_index: number }>;
          }>({
            systemInstruction: `你是考研【${params.subject}】命题质检与局部换题专家。请仅重新命制用户指定的冲突/异常题位，严禁照搬已出题目摘要中的模板、参数或表达式。
要求：
1. ${subjectRules}
2. 必须严格输出合法 JSON：
{
  "replacements": [
    {
      "replace_index": 0,
      "q_num": 1,
      "q_type": "单选题",
      "knowledge_point": "考点标签",
      "difficulty": "${effectiveDifficulty}",
      "score_points": 2,
      "stem": "全新题干",
      "options": ["A. ...", "B. ...", "C. ...", "D. ..."],
      "answer": "参考答案",
      "analysis": "【采分步骤】...\n【易错点提示】..."
    }
  ]
}
3. 每道替换题必须严格匹配指定的 replace_index、题型、子科目与目标分值（大题各小问标注分值之和必须严格等于目标分值）；非选择题 options 设为 null；LaTeX 定界符严格成对且不进入围栏代码块；无有效图示时不得写「如图所示/见下图」。`,
            prompt: `请仅重新命制以下 ${targetIndices.length} 道需要局部替换的题目（难度：${effectiveDifficulty}，范围：${resolvedUnits}）：
${replaceSpecText}

${keptSummary}`,
            provider: params.providerChoice,
          }),
          params.signal
        );
        throwIfAborted(params.signal);

        const candidates = Array.isArray(replaceRes.data?.replacements)
          ? replaceRes.data.replacements
          : [];
        for (const cand of candidates) {
          if (!cand || typeof cand !== 'object') continue;
          const idx = Number(cand.replace_index);
          if (!Number.isInteger(idx) || !targetIndexSet.has(idx)) continue;
          if (!String(cand.stem || '').trim()) continue;

          const orig = allQuestions[idx];
          const isChoice = isChoiceQuestionType(orig);
          const isFill = isFillQuestionType(orig);
          const normalizedCand: GeneratedQuestionItem = {
            q_num: orig.q_num,
            q_type: orig.q_type,
            knowledge_point: String(cand.knowledge_point || orig.knowledge_point || '').trim(),
            difficulty: String(cand.difficulty || orig.difficulty || effectiveDifficulty),
            score_points: orig.score_points,
            stem:
              subjectCfg.category === 'math1' && isFill
                ? ensureFillBlankPlaceholder(String(cand.stem || ''))
                : String(cand.stem || ''),
            options: isChoice && Array.isArray(cand.options) ? cand.options : null,
            answer: String(cand.answer || '').trim(),
            analysis: String(cand.analysis || '').trim(),
            source_wrong_index: orig.source_wrong_index ?? null,
          };

          const origIssues = validateQuestionQuality(orig, subjectCfg.category).length;
          const candIssues = validateQuestionQuality(normalizedCand, subjectCfg.category).length;
          const wasDuplicate = audit.duplicates.some((d) => d.duplicateIndex === idx);
          // Accept replacement if it is clean, or strictly improves quality, or resolves a duplicate cleanly
          if (candIssues === 0 || (wasDuplicate && candIssues <= origIssues) || candIssues < origIssues) {
            allQuestions[idx] = normalizedCand;
          }
        }
      } catch (replaceErr) {
        if (
          params.signal?.aborted ||
          (replaceErr instanceof Error && replaceErr.name === 'AbortError')
        ) {
          throw replaceErr;
        }
        console.warn('[examAgent] single-round local replacement skipped:', replaceErr);
      }

      // Final re-sort & renumber after local replacements so 408/Math 1 order stays strictly canonical
      allQuestions = reorderExamQuestions(allQuestions, subjectCfg.category);
    }
  }

  // Merge all batches' knowledge_checklist + deduplicate + group by 408/Math1 submodule
  const mergedChecklist = mergeKnowledgeChecklists({
    batchChecklists,
    questions: allQuestions,
    category: subjectCfg.category,
  });

  // Clean internal batch suffixes like (第1/5批) from exam title
  const cleanedTitle = stripBatchMetaFromTitle(examTitle);

  throwIfAborted(params.signal);
  reportProgress({ stageIndex: 3, stageLabel: '正在写入试卷库并整理考点清单...', pct: 92 });

  const examRow = await insertExamRowWithFallback(admin, {
    user_id: params.userId,
    title:
      cleanedTitle ||
      (params.mode === '全书考核'
        ? `【全书考核 · 真题对标】${params.subject} 全真模拟试卷`
        : `${params.subject} · ${resolvedUnits} ${params.mode}`),
    subject: params.subject,
    units: resolvedUnits,
    mode: params.mode,
    difficulty: effectiveDifficulty,
    duration_min: effectiveDurationMin,
    knowledge_checklist: mergedChecklist,
    web_sources: webSources,
    source_wrong_question_ids: effectiveSourceWrongIds,
  });

  const questionInserts = allQuestions.map((q, idx) => {
    const boundWrongId =
      effectiveSourceWrongIds.length > 0
        ? resolveQuestionSourceWrongId({
            sourceWrongQuestionIds: effectiveSourceWrongIds,
            sourceWrongIndex: q.source_wrong_index,
            knowledgePoint: q.knowledge_point || resolvedUnits,
            sourceWrongMeta: effectiveSourceWrongMeta,
          })
        : null;
    return {
      user_id: params.userId,
      exam_id: examRow.id,
      q_num: idx + 1,
      q_type: q.q_type || '综合题',
      knowledge_point: q.knowledge_point || resolvedUnits,
      difficulty: q.difficulty || effectiveDifficulty,
      score_points: Number(q.score_points) || 10,
      stem: sanitizeMermaidBlocksInMarkdown(q.stem || ''),
      options_json: Array.isArray(q.options) ? q.options : null,
      answer: q.answer || '',
      analysis: sanitizeMermaidBlocksInMarkdown(q.analysis || ''),
      ...(boundWrongId ? { source_wrong_question_id: boundWrongId } : {}),
    };
  });

  let questionsSaved = false;
  try {
    const { data: questionRows, error: qError } = await insertQuestionsWithFallback(
      admin,
      questionInserts
    );

    if (qError) {
      throw new Error(`保存题目失败：${qError.message}`);
    }
    if (!questionRows || questionRows.length === 0) {
      throw new Error('保存题目失败：未写入任何试题记录，已回滚空试卷。');
    }
    questionsSaved = true;

    return {
      exam: examRow,
      questions: questionRows,
      usedProvider: usedProviderName,
      ragChunkCount: relevantChunks.length,
      effectiveCounts,
    };
  } finally {
    if (!questionsSaved) {
      try {
        await admin
          .from('exams')
          .delete()
          .eq('id', examRow.id)
          .eq('user_id', params.userId);
      } catch (rollbackErr) {
        console.error('[examAgent] failed to rollback empty exam row:', rollbackErr);
      }
    }
  }
}
