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

export async function analyzeExternalProblemWorkflow(params: {
  userId: string;
  subject: string;
  subjectConfigs?: SubjectConfig[];
  problemText?: string;
  imageBase64?: string;
  mimeType?: string;
  usePastExams?: boolean;
  providerChoice?: ProviderChoice;
}) {
  const admin = getAdminSupabase();
  const subjectCfg = resolveSubjectConfig(params.subject, params.subjectConfigs);
  let combinedProblemText = (params.problemText || '').trim();

  // 1. If image screenshot uploaded, transcribe via Vision first (or analyze directly)
  if (params.imageBase64 && params.mimeType) {
    const ocr = await generateWithVision({
      systemInstruction:
        '你是考研习题截图识别助手。请精确转录图片中的题目文字、数学公式（使用 LaTeX $...$）与代码/图表条件。',
      prompt: `请完整转录这张考研【${params.subject}】习题截图内容：${combinedProblemText ? `\n用户附注：${combinedProblemText}` : ''}`,
      base64Data: params.imageBase64,
      mimeType: params.mimeType,
      provider: params.providerChoice,
    });
    combinedProblemText = combinedProblemText
      ? `${combinedProblemText}\n\n[题目截图识别内容]\n${ocr.text}`
      : ocr.text;
  }

  if (!combinedProblemText) {
    throw new Error('请输入难题文字描述或上传习题截图。');
  }

  // 2. Local RAG retrieval + Web search (+ optional past real exams) in parallel
  const [{ data: chunkRows }, webRes, pastExamRes] = await Promise.all([
    admin
      .from('material_chunks')
      .select('id, filename, unit_tag, chapter, content, keywords')
      .eq('user_id', params.userId)
      .eq('subject', params.subject)
      .limit(300),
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
  ]);

  const filteredChunks = ((chunkRows || []) as ChunkRow[]).filter(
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

  const analyzed = await generateJson<ExternalProblemAnalysis>({
    systemInstruction,
    prompt,
    provider: params.providerChoice,
  });

  // 4. Automatically update long-term weak_points memory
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
  onProgress?: (info: { stepIndex: number; stageLabel: string; pct: number }) => void;
}) {
  const admin = getAdminSupabase();
  const subjectCfg = resolveSubjectConfig(params.subject, params.subjectConfigs);

  params.onProgress?.({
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

  if (error || !weakRows || weakRows.length === 0) {
    throw new Error('请先选择至少一个薄弱知识点。');
  }

  params.onProgress?.({
    stepIndex: 1,
    stageLabel: '联网检索同类真题与考纲考点...',
    pct: 40,
  });

  const topicsQuery = weakRows.map((w) => w.knowledge_point).join(' ');
  const webRes = await searchKaoyanRefs(params.subject, topicsQuery, 'weak_point_review');

  params.onProgress?.({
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

  const generated = await generateJson<TargetedReviewPayload>({
    systemInstruction,
    prompt,
    provider: params.providerChoice,
  });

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

  params.onProgress?.({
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
