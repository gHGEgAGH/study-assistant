import { getAdminSupabase } from './supabase.ts';
import { generateJson, generateWithVision, ProviderChoice } from './llm.ts';
import { rankRelevantChunks, ChunkRow } from './rag.ts';
import { searchKaoyanRefs, WebReferenceItem } from './webSearch.ts';
import { upsertWeakPoint } from './gradingAgent.ts';
import { isChunkOutOfSyllabus, resolveSubjectConfig } from '../src/lib/subjects.ts';
import type { SubjectConfig } from '../src/types.ts';

interface ExternalProblemAnalysis {
  transcribed_problem: string;
  sub_module: string;
  knowledge_point: string;
  difficulty_tag: string;
  solution_steps: string;
  key_takeaways: string;
  pitfall_note: string;
}

function createAbortError(message = '任务已被取消。'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function throwIfAborted(signal?: AbortSignal, message?: string): void {
  if (signal?.aborted) {
    throw createAbortError(message);
  }
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal, message?: string): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(createAbortError(message));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      promise.catch(() => {});
      reject(createAbortError(message));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) {
          reject(createAbortError(message));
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

const ADVISOR_RAG_PAGE_SIZE = 1000;
const ADVISOR_RAG_MAX_FILTERED_PAGES = 2; // SQL 侧过滤最多分页取 2000 条候选
const ADVISOR_RAG_MAX_FULL_SCAN_ROWS = 3000;
const ADVISOR_RAG_FALLBACK_WINDOWS = 4;
const ADVISOR_SQL_STOP_WORDS = new Set([
  '已知',
  '求解',
  '证明',
  '计算',
  '下列',
  '以下',
  '关于',
  '其中',
  '如图',
  '所示',
  '问题',
  '题目',
  '选项',
  '答案',
  '解析',
  '错误',
  '正确',
  '满足',
  '条件',
  '使得',
]);

function sanitizePostgrestLikeTerm(raw: string): string {
  return raw
    .replace(/[,()*%"'\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

function extractAdvisorSqlKeywords(text: string, maxTokens = 24): string[] {
  const tokens = new Set<string>();
  const englishMatches = text.match(/[A-Za-z][A-Za-z0-9_+-]{1,24}/g) || [];
  for (const w of englishMatches) {
    const lower = w.toLowerCase();
    if (!ADVISOR_SQL_STOP_WORDS.has(lower)) {
      tokens.add(lower);
    }
  }
  const cjkMatches = text.match(/[\u4e00-\u9fa5]{2,8}/g) || [];
  for (const phrase of cjkMatches) {
    if (!ADVISOR_SQL_STOP_WORDS.has(phrase)) {
      tokens.add(phrase);
    }
    if (phrase.length > 3) {
      for (let i = 0; i <= phrase.length - 2; i += 1) {
        const bigram = phrase.slice(i, i + 2);
        if (!ADVISOR_SQL_STOP_WORDS.has(bigram)) {
          tokens.add(bigram);
        }
      }
    }
  }
  return Array.from(tokens).slice(0, maxTokens);
}

async function fetchAdvisorCandidateChunks(params: {
  admin: ReturnType<typeof getAdminSupabase>;
  userId: string;
  subject: string;
  problemText: string;
  signal?: AbortSignal;
}): Promise<ChunkRow[]> {
  const { admin, userId, subject, problemText, signal } = params;
  const candidateMap = new Map<string, ChunkRow>();

  const appendRows = (rows: ChunkRow[] | null | undefined) => {
    for (const row of rows || []) {
      if (row?.id && !candidateMap.has(row.id)) {
        candidateMap.set(row.id, row);
      }
    }
  };

  const buildScopedSelect = () =>
    admin
      .from('material_chunks')
      .select('id, filename, unit_tag, chapter, content, keywords')
      .eq('user_id', userId)
      .eq('subject', subject);

  // 1. SQL 侧按 keywords[] 数组重叠过滤，并按 material_id + chunk_index 确定性排序分页
  const sqlKeywords = extractAdvisorSqlKeywords(problemText, 24);
  if (sqlKeywords.length > 0) {
    for (let page = 0; page < ADVISOR_RAG_MAX_FILTERED_PAGES; page += 1) {
      throwIfAborted(signal, '难题剖析任务已被取消。');
      const from = page * ADVISOR_RAG_PAGE_SIZE;
      const to = from + ADVISOR_RAG_PAGE_SIZE - 1;
      const { data, error } = await buildScopedSelect()
        .overlaps('keywords', sqlKeywords)
        .order('material_id', { ascending: true })
        .order('chunk_index', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to);

      if (error) {
        console.warn('[advisorAgent] keywords SQL filter fallback:', error.message);
        break;
      }
      const rows = (data || []) as ChunkRow[];
      appendRows(rows);
      if (rows.length < ADVISOR_RAG_PAGE_SIZE) {
        break;
      }
    }
  }

  // 2. 若关键词命中较少，补充 SQL 侧 chapter / unit_tag 模糊过滤
  if (candidateMap.size < 30 && sqlKeywords.length > 0) {
    const chapterTerms = Array.from(
      new Set(sqlKeywords.map(sanitizePostgrestLikeTerm).filter((t) => t.length >= 2))
    ).slice(0, 6);

    if (chapterTerms.length > 0) {
      throwIfAborted(signal, '难题剖析任务已被取消。');
      const orExpr = chapterTerms
        .flatMap((term) => [`chapter.ilike.*${term}*`, `unit_tag.ilike.*${term}*`])
        .join(',');
      const { data, error } = await buildScopedSelect()
        .or(orExpr)
        .order('material_id', { ascending: true })
        .order('chunk_index', { ascending: true })
        .order('id', { ascending: true })
        .range(0, ADVISOR_RAG_PAGE_SIZE - 1);

      if (!error) {
        appendRows(data as ChunkRow[] | null);
      } else {
        console.warn('[advisorAgent] chapter SQL filter fallback:', error.message);
      }
    }
  }

  // 3. 兜底有序分页扫描（兼容旧数据 keywords 为空或纯公式题干）：超大书库均匀分窗覆盖前中后章节
  if (candidateMap.size < 30) {
    throwIfAborted(signal, '难题剖析任务已被取消。');
    const { count: totalCountRaw, error: countErr } = await admin
      .from('material_chunks')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('subject', subject);

    if (!countErr && totalCountRaw === 0) {
      return Array.from(candidateMap.values());
    }
    const totalCount = !countErr && typeof totalCountRaw === 'number' ? totalCountRaw : 0;

    if (totalCount > ADVISOR_RAG_MAX_FULL_SCAN_ROWS) {
      const maxStart = Math.max(0, totalCount - ADVISOR_RAG_PAGE_SIZE);
      const offsets = Array.from(
        new Set(
          Array.from({ length: ADVISOR_RAG_FALLBACK_WINDOWS }, (_, idx) =>
            Math.round((idx * maxStart) / Math.max(1, ADVISOR_RAG_FALLBACK_WINDOWS - 1))
          )
        )
      );
      for (const from of offsets) {
        throwIfAborted(signal, '难题剖析任务已被取消。');
        const to = from + ADVISOR_RAG_PAGE_SIZE - 1;
        const { data, error } = await buildScopedSelect()
          .order('material_id', { ascending: true })
          .order('chunk_index', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to);

        if (error) {
          console.warn('[advisorAgent] windowed chunk scan error:', error.message);
          break;
        }
        appendRows(data as ChunkRow[] | null);
      }
    } else {
      const maxPages = Math.max(
        1,
        Math.ceil(ADVISOR_RAG_MAX_FULL_SCAN_ROWS / ADVISOR_RAG_PAGE_SIZE)
      );
      for (let page = 0; page < maxPages; page += 1) {
        throwIfAborted(signal, '难题剖析任务已被取消。');
        const from = page * ADVISOR_RAG_PAGE_SIZE;
        const to = from + ADVISOR_RAG_PAGE_SIZE - 1;
        const { data, error } = await buildScopedSelect()
          .order('material_id', { ascending: true })
          .order('chunk_index', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to);

        if (error) {
          console.warn('[advisorAgent] paginated chunk scan error:', error.message);
          break;
        }
        const rows = (data || []) as ChunkRow[];
        appendRows(rows);
        if (rows.length < ADVISOR_RAG_PAGE_SIZE) {
          break;
        }
      }
    }
  }

  return Array.from(candidateMap.values());
}

export async function analyzeExternalProblemWorkflow(params: {
  userId: string;
  subject: string;
  subjectConfigs?: SubjectConfig[];
  problemText?: string;
  imageBase64?: string;
  mimeType?: string;
  usePastExams?: boolean;
  providerChoice?: ProviderChoice;
  signal?: AbortSignal;
}) {
  throwIfAborted(params.signal, '难题剖析任务已被取消。');
  const admin = getAdminSupabase();
  const subjectCfg = resolveSubjectConfig(params.subject, params.subjectConfigs);
  let combinedProblemText = (params.problemText || '').trim();

  // 1. If image screenshot uploaded, transcribe via Vision first (or analyze directly)
  if (params.imageBase64 && params.mimeType) {
    const ocr = await raceWithAbort(
      generateWithVision({
        systemInstruction:
          '你是考研习题截图识别助手。请精确转录图片中的题目文字、数学公式（使用 LaTeX $...$）与代码/图表条件。',
        prompt: `请完整转录这张考研【${params.subject}】习题截图内容：${combinedProblemText ? `\n用户附注：${combinedProblemText}` : ''}`,
        base64Data: params.imageBase64,
        mimeType: params.mimeType,
        provider: params.providerChoice,
      }),
      params.signal,
      '难题剖析任务已被取消。'
    );
    throwIfAborted(params.signal, '难题剖析任务已被取消。');
    combinedProblemText = combinedProblemText
      ? `${combinedProblemText}\n\n[题目截图识别内容]\n${ocr.text}`
      : ocr.text;
  }

  if (!combinedProblemText) {
    throw new Error('请输入难题文字描述或上传习题截图。');
  }

  // 2. Local RAG retrieval + Web search (+ optional past real exams) in parallel
  throwIfAborted(params.signal, '难题剖析任务已被取消。');
  const [chunkRows, webRes, pastExamRes] = await raceWithAbort(
    Promise.all([
      fetchAdvisorCandidateChunks({
        admin,
        userId: params.userId,
        subject: params.subject,
        problemText: combinedProblemText,
        signal: params.signal,
      }),
      searchKaoyanRefs(params.subject, combinedProblemText.slice(0, 90), 'problem_analysis'),
      params.usePastExams
        ? admin
            .from('past_exam_papers')
            .select('exam_year, title, paper_content, answer_content')
            .eq('user_id', params.userId)
            .eq('subject', params.subject)
            .order('exam_year', { ascending: false })
            .limit(3)
        : Promise.resolve({ data: null, error: null }),
    ]),
    params.signal,
    '难题剖析任务已被取消。'
  );
  throwIfAborted(params.signal, '难题剖析任务已被取消。');

  const filteredChunks = chunkRows.filter(
    (c) => !isChunkOutOfSyllabus(c, subjectCfg.category, combinedProblemText)
  );
  const relevantChunks = rankRelevantChunks(
    filteredChunks,
    combinedProblemText,
    [],
    6
  );

  const ragContext =
    relevantChunks.length > 0
      ? relevantChunks
          .map((c, i) => `[本地教辅 ${i + 1} · ${c.filename} (${c.chapter || c.unit_tag})]\n${c.content}`)
          .join('\n\n')
      : '（暂无匹配的本地教辅片段）';

  const pastExamRows =
    !pastExamRes.error && Array.isArray(pastExamRes.data) ? pastExamRes.data : [];
  const pastExamContext =
    pastExamRows.length > 0
      ? pastExamRows
          .map(
            (p) =>
              `[${p.exam_year}年真题 · ${p.title}]\n真题节选：${String(p.paper_content || '').slice(
                0,
                900
              )}${p.answer_content ? `\n参考解析节选：${String(p.answer_content).slice(0, 500)}` : ''}`
          )
          .join('\n\n')
      : '';

  const subModuleExamples =
    subjectCfg.subModules.filter((m) => m !== '全书综合').join(' / ') || '核心模块';

  // 3. Joint deep analysis
  const systemInstruction = `你是考研【${params.subject}】名师顾问。请结合“学生本地教辅片段”与“联网检索资料”，对外部难题进行深度剖析，并提炼结构化弱点记忆。
${subjectCfg.syllabusNotes ? `考纲边界与科目特点：${subjectCfg.syllabusNotes}\n` : ''}数学/工科公式统一使用 LaTeX（$...$ / $$...$$），代码使用 \`\`\`cpp 等 Markdown 代码块。
必须严格输出 JSON：
{
  "transcribed_problem": "整理后的清晰题干",
  "sub_module": "所属子模块（优先从：${subModuleExamples} 中选最匹配项）",
  "knowledge_point": "精炼的核心薄弱知识点名称（用于长期记忆索引）",
  "difficulty_tag": "基础 | 强化 | 难题",
  "solution_steps": "规范分步解答与思路切入点",
  "key_takeaways": "结合教辅与命题规律的解题通法",
  "pitfall_note": "1-2句犀利避坑笔记，直指常见错误根因"
}`;

  const prompt = `请深度剖析以下考研【${params.subject}】难题：
【题目内容】：
${combinedProblemText}

【学生本地教辅参考】：
${ragContext}
${pastExamContext ? `\n【历年真题库考法对照】：\n${pastExamContext}\n` : ''}
【联网检索参考】：
${webRes.summary || '（无额外联网摘要）'}`;

  throwIfAborted(params.signal, '难题剖析任务已被取消。');
  const analyzed = await raceWithAbort(
    generateJson<ExternalProblemAnalysis>({
      systemInstruction,
      prompt,
      provider: params.providerChoice,
    }),
    params.signal,
    '难题剖析任务已被取消。'
  );

  // 4. Automatically update long-term weak_points memory
  throwIfAborted(params.signal, '难题剖析任务已被取消。');
  const savedWeakPoint = await upsertWeakPoint({
    userId: params.userId,
    subject: params.subject,
    subModule: analyzed.data.sub_module || '核心模块',
    knowledgePoint: analyzed.data.knowledge_point || '综合难点',
    pitfallNote: analyzed.data.pitfall_note || analyzed.data.key_takeaways,
    deltaMastery: -5,
  });

  return {
    analysis: analyzed.data,
    usedProvider: analyzed.usedProvider,
    localRefsCount: relevantChunks.length,
    webSources: webRes.sources as WebReferenceItem[],
    weakPoint: savedWeakPoint,
  };
}

export interface TargetedReviewPayload {
  review_title: string;
  lecture_markdown: string;
  verification_quiz: Array<{
    q_num: number;
    knowledge_point: string;
    stem: string;
    options: string[] | null;
    answer: string;
    analysis: string;
  }>;
}

export async function generateTargetedReviewWorkflow(params: {
  userId: string;
  subject: string;
  subjectConfigs?: SubjectConfig[];
  weakPointIds: string[];
  providerChoice?: ProviderChoice;
  signal?: AbortSignal;
  onProgress?: (info: { stepIndex: number; stageLabel: string; pct: number }) => void;
}) {
  const admin = getAdminSupabase();
  const reportProgress = (info: { stepIndex: number; stageLabel: string; pct: number }) => {
    if (params.signal?.aborted) return;
    params.onProgress?.(info);
  };
  throwIfAborted(params.signal, '串讲生成任务已被取消。');
  const subjectCfg = resolveSubjectConfig(params.subject, params.subjectConfigs);

  reportProgress({
    stepIndex: 0,
    stageLabel: '读取薄弱知识点与历史避坑笔记...',
    pct: 15,
  });

  const { data: weakRows, error } = await admin
    .from('weak_points')
    .select('*')
    .eq('user_id', params.userId)
    .eq('subject', params.subject)
    .in('id', params.weakPointIds);

  throwIfAborted(params.signal, '串讲生成任务已被取消。');
  if (error || !weakRows || weakRows.length === 0) {
    throw new Error('请先选择至少一个薄弱知识点。');
  }

  reportProgress({
    stepIndex: 1,
    stageLabel: '联网检索同类真题与考纲考点...',
    pct: 40,
  });

  const topicsQuery = weakRows.map((w) => w.knowledge_point).join(' ');
  const webRes = await raceWithAbort(
    searchKaoyanRefs(params.subject, topicsQuery, 'weak_point_review'),
    params.signal,
    '串讲生成任务已被取消。'
  );
  throwIfAborted(params.signal, '串讲生成任务已被取消。');

  reportProgress({
    stepIndex: 2,
    stageLabel: 'AI 正在编排专属串讲笔记与定点微测验...',
    pct: 70,
  });

  const systemInstruction = `你是考研【${params.subject}】冲刺查漏补缺导师。
${subjectCfg.syllabusNotes ? `考纲边界与科目特点：${subjectCfg.syllabusNotes}\n` : ''}请基于学生长期暴露的薄弱知识点与历史避坑笔记，结合考研最新考法，生成一份“专属串讲笔记 + 3~4 道定点验收微测验”。
为了支持自动判分门禁，每道验收微测验题尽量设置为带 4 个选项（A/B/C/D）的单选题，"answer" 字段填写明确选项字母（如 "A" 或 "B"），并提供详细解析。
数学/工科公式请用 LaTeX $...$ / $$...$$，代码用 \`\`\`cpp 等代码块。
必须严格输出 JSON：
{
  "review_title": "专题查漏补缺串讲标题",
  "lecture_markdown": "结构化的高浓度串讲笔记（含：核心定理/定义对比、高频坑点剖析、考场秒杀口诀与通法）",
  "verification_quiz": [
    {
      "q_num": 1,
      "knowledge_point": "对应薄弱知识点",
      "stem": "验收题干",
      "options": ["A. ...", "B. ...", "C. ...", "D. ..."],
      "answer": "A",
      "analysis": "精炼解析"
    }
  ]
}`;

  const weakContext = weakRows
    .map(
      (w, idx) =>
        `${idx + 1}. [${w.sub_module}] ${w.knowledge_point}（累计暴露 ${w.hit_count} 次，当前掌握度 ${w.mastery_score}/100）\n历史笔记：${w.ai_summary}`
    )
    .join('\n\n');

  const prompt = `科目：${params.subject}
【学生薄弱点画像】：
${weakContext}

【联网同类题源与考纲提示】：
${webRes.summary || '（按最新大纲要求）'}`;

  throwIfAborted(params.signal, '串讲生成任务已被取消。');
  const generated = await raceWithAbort(
    generateJson<TargetedReviewPayload>({
      systemInstruction,
      prompt,
      provider: params.providerChoice,
    }),
    params.signal,
    '串讲生成任务已被取消。'
  );
  throwIfAborted(params.signal, '串讲生成任务已被取消。');

  const normalizedQuiz = Array.isArray(generated.data.verification_quiz)
    ? generated.data.verification_quiz.map((q, idx) => ({
        q_num: Number(q.q_num) || idx + 1,
        knowledge_point: String(q.knowledge_point || weakRows[0]?.knowledge_point || '核心考点'),
        stem: String(q.stem || ''),
        options: Array.isArray(q.options) ? q.options : null,
        answer: String(q.answer || ''),
        analysis: String(q.analysis || ''),
      }))
    : [];

  const cleanReview: TargetedReviewPayload = {
    review_title: String(generated.data.review_title || `${params.subject} · 薄弱点专题串讲`).trim(),
    lecture_markdown: String(generated.data.lecture_markdown || '').trim(),
    verification_quiz: normalizedQuiz,
  };

  // Persist into dedicated targeted_reviews archive table with status = 'pending' (mastery stays gated until verification passes!)
  throwIfAborted(params.signal, '串讲生成任务已被取消。');
  let archiveRecord: Record<string, unknown> | null = null;
  const weakSnapshot = weakRows.map((w) => ({
    id: w.id,
    sub_module: w.sub_module,
    knowledge_point: w.knowledge_point,
    mastery_score: w.mastery_score,
  }));

  const { data: savedArchive, error: archErr } = await admin
    .from('targeted_reviews')
    .insert({
      user_id: params.userId,
      subject: params.subject,
      review_title: cleanReview.review_title,
      lecture_markdown: cleanReview.lecture_markdown,
      verification_quiz_json: cleanReview.verification_quiz,
      weak_point_ids: weakRows.map((w) => w.id),
      weak_points_snapshot_json: weakSnapshot,
      web_sources_json: webRes.sources || [],
      used_provider: generated.usedProvider,
      status: 'pending',
      quiz_answers_json: {},
      pass_score: 0,
    })
    .select()
    .single();

  if (!archErr && savedArchive) {
    archiveRecord = savedArchive;
  } else if (archErr && !archErr.message.includes('targeted_reviews')) {
    console.warn('[targeted_reviews] insert warning:', archErr.message);
  }

  reportProgress({
    stepIndex: 3,
    stageLabel: '串讲与微测验已归档至独立验收区',
    pct: 100,
  });

  return {
    review: cleanReview,
    webSources: webRes.sources,
    usedProvider: generated.usedProvider,
    targetWeakPoints: weakRows,
    archiveRecord,
  };
}
