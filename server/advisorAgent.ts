import { getAdminSupabase } from './supabase.ts';
import { generateJson, generateWithVision, parseJsonSafely, ProviderChoice } from './llm.ts';
import { rankRelevantChunks, ChunkRow } from './rag.ts';
import { searchKaoyanRefs, WebReferenceItem } from './webSearch.ts';
import { upsertWeakPoint } from './gradingAgent.ts';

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
  subject: '数学一' | '英语一' | '408';
  problemText?: string;
  imageBase64?: string;
  mimeType?: string;
  providerChoice?: ProviderChoice;
}) {
  const admin = getAdminSupabase();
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

  // 2. Local RAG retrieval + Web search in parallel
  const [{ data: chunkRows }, webRes] = await Promise.all([
    admin
      .from('material_chunks')
      .select('id, filename, unit_tag, chapter, content, keywords')
      .eq('user_id', params.userId)
      .eq('subject', params.subject)
      .limit(300),
    searchKaoyanRefs(params.subject, combinedProblemText.slice(0, 90), 'problem_analysis'),
  ]);

  const relevantChunks = rankRelevantChunks(
    (chunkRows || []) as ChunkRow[],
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

  // 3. Joint deep analysis
  const systemInstruction = `你是考研【${params.subject}】名师顾问。请结合“学生本地教辅片段”与“联网检索资料”，对外部难题进行深度剖析，并提炼结构化弱点记忆。
数学公式统一使用 LaTeX（$...$ / $$...$$），408 代码使用 \`\`\`cpp 代码块。
必须严格输出 JSON：
{
  "transcribed_problem": "整理后的清晰题干",
  "sub_module": "所属子模块（如：高数-中值定理 / 计组-Cache映射 / 英语-长难句与主旨题）",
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
  subject: '数学一' | '英语一' | '408';
  weakPointIds: string[];
  providerChoice?: ProviderChoice;
  onProgress?: (info: { stepIndex: number; stageLabel: string; pct: number }) => void;
}) {
  const admin = getAdminSupabase();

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
请基于学生长期暴露的薄弱知识点与历史避坑笔记，结合考研最新考法，生成一份“专属串讲笔记 + 3~4 道定点验收微测验”。
数学公式请用 LaTeX $...$ / $$...$$，408 代码用 \`\`\`cpp 代码块。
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
      "answer": "参考答案",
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

  params.onProgress?.({
    stepIndex: 3,
    stageLabel: '串讲与微测验生成完成',
    pct: 100,
  });

  return {
    review: generated.data,
    webSources: webRes.sources,
    usedProvider: generated.usedProvider,
    targetWeakPoints: weakRows,
  };
}
