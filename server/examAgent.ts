import { getAdminSupabase } from './supabase.ts';
import { generateJson, ProviderChoice } from './llm.ts';
import { rankRelevantChunks, ChunkRow } from './rag.ts';
import { searchKaoyanRefs, WebReferenceItem } from './webSearch.ts';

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
}

export interface GeneratedExamPayload {
  title: string;
  knowledge_checklist: Array<{
    topic: string;
    requirement: string;
  }>;
  questions: GeneratedQuestionItem[];
}

export async function generateExamWorkflow(params: {
  userId: string;
  subject: '数学一' | '英语一' | '408';
  units: string;
  materialIds?: string[];
  durationMin: number;
  difficulty: '基础' | '强化' | '真题';
  questionCount: number;
  useWeb: boolean;
  mode: '单元测验' | '错题重练' | '查漏验收';
  providerChoice?: ProviderChoice;
  extraGuidance?: string;
}) {
  const admin = getAdminSupabase();

  // 1. Fetch user's material chunks scoped to user_id and subject
  let chunkQuery = admin
    .from('material_chunks')
    .select('id, filename, unit_tag, content, keywords')
    .eq('user_id', params.userId)
    .eq('subject', params.subject)
    .limit(400);

  if (params.materialIds && params.materialIds.length > 0) {
    chunkQuery = chunkQuery.in('material_id', params.materialIds);
  }

  const { data: chunkRows } = await chunkQuery;
  const unitTags = params.units
    .split(/[,，、;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const relevantChunks = rankRelevantChunks(
    (chunkRows || []) as ChunkRow[],
    `${params.subject} ${params.units} ${params.extraGuidance || ''}`,
    unitTags,
    10
  );

  const ragContext =
    relevantChunks.length > 0
      ? relevantChunks
          .map(
            (c, i) =>
              `[讲义片段 ${i + 1} | 来源: ${c.filename} | 单元: ${c.unit_tag}]\n${c.content}`
          )
          .join('\n\n')
      : '（用户暂未上传该单元本地教辅，请严格依据最新考研大纲命题。）';

  // 2. Optional web calibration
  let webSummary = '';
  let webSources: WebReferenceItem[] = [];
  if (params.useWeb) {
    const webRes = await searchKaoyanRefs(params.subject, params.units, 'exam_style');
    webSummary = webRes.summary;
    webSources = webRes.sources;
  }

  // 3. Generate structured exam JSON
  const subjectRules =
    params.subject === '数学一'
      ? '数学一涵盖高等数学、线性代数、概率论与数理统计。所有数学符号、上下标、积分、极限、矩阵请严格使用 LaTeX（行内 $...$，独立公式 $$...$$）。务必确保题设严谨、极限存在条件成立、计算结果精确无误。'
      : params.subject === '408'
      ? '408涵盖数据结构、计算机组成原理、操作系统、计算机网络。涉及算法设计或代码跟踪时，使用标准 C/C++ 代码块（```cpp ... ```），并给出时间复杂度与空间复杂度分析；涉及二进制/地址转换/PV操作/TCP状态时请确保数值精确。'
      : '英语一涵盖完形填空、阅读理解、新题型、翻译与大小作文。阅读与新题型需给出贴合考研英语一风格的学术短文与长难句剖析，解析中需逐项分析干扰项设置逻辑。';

  const systemInstruction = `你是中国研究生招生考试（考研）资深命题专家，擅长【${params.subject}】命题与阶段测评设计。
要求：
1. 严格遵循考研大纲，绝不超纲；题型贴合真实考研风格（如单选、填空、解答/综合应用/阅读等），鼓励“同源考点原创变式”，不要直接照搬讲义原题。
2. ${subjectRules}
3. 每道题必须给出明确考点标签（knowledge_point）、分值（score_points）、详细采分步骤（analysis）与易错点提示。
4. 必须严格输出合法 JSON，格式如下：
{
  "title": "试卷标题",
  "knowledge_checklist": [
    { "topic": "核心知识点名称", "requirement": "考查要求（理解/掌握/综合运用）" }
  ],
  "questions": [
    {
      "q_num": 1,
      "q_type": "单选题",
      "knowledge_point": "考点标签",
      "difficulty": "强化",
      "score_points": 5,
      "stem": "题干正文（支持 LaTeX 与 Markdown 代码块）",
      "options": ["A. ...", "B. ...", "C. ...", "D. ..."],
      "answer": "参考答案",
      "analysis": "【采分步骤】...\n【易错点提示】..."
    }
  ]
}
非选择题的 options 设为 null。`;

  const prompt = `请命制一份考研【${params.subject}】阶段模拟试卷：
- 出卷模式：${params.mode}
- 考查单元/范围：${params.units}
- 建议时长：${params.durationMin} 分钟
- 难度梯度：${params.difficulty}
- 题目数量：共 ${params.questionCount} 题（合理分配客观题与主观综合题）
${params.extraGuidance ? `- 专项重点要求：\n${params.extraGuidance}\n` : ''}
【本地教辅检索片段】：
${ragContext}

${webSummary ? `【联网考纲与真题风向参考】：\n${webSummary}` : ''}`;

  const generated = await generateJson<GeneratedExamPayload>({
    systemInstruction,
    prompt,
    provider: params.providerChoice,
  });

  let finalExam = generated.data;

  // 4. Self-verification pass for Math 1 & 408 to avoid arithmetic/code/option mismatches
  if (
    (params.subject === '数学一' || params.subject === '408') &&
    Array.isArray(finalExam.questions) &&
    finalExam.questions.length > 0
  ) {
    try {
      const verified = await generateJson<GeneratedExamPayload>({
        systemInstruction:
          '你是严谨的考研试卷审题与验算专家。请逐题验算数学推导、边界条件、C/C++代码指针逻辑与选择题选项唯一性。若发现某题计算错误、多解或选项与答案不一致，请直接修正该题并保持 JSON 结构完全不变；若无误则原样返回 JSON。',
        prompt: `请审题并验算以下试卷 JSON（科目：${params.subject}）：\n${JSON.stringify(finalExam)}`,
        provider: params.providerChoice,
      });
      if (verified.data && Array.isArray(verified.data.questions) && verified.data.questions.length > 0) {
        finalExam = verified.data;
      }
    } catch {
      // Keep original generated exam if verification pass fails
    }
  }

  // 5. Persist exam & questions in Supabase
  const { data: examRow, error: examError } = await admin
    .from('exams')
    .insert({
      user_id: params.userId,
      title: finalExam.title || `${params.subject} · ${params.units} ${params.mode}`,
      subject: params.subject,
      units: params.units,
      mode: params.mode,
      difficulty: params.difficulty,
      duration_min: params.durationMin,
      knowledge_checklist: finalExam.knowledge_checklist || [],
      web_sources: webSources,
    })
    .select()
    .single();

  if (examError || !examRow) {
    throw new Error(`保存试卷失败：${examError?.message || '未知数据库错误'}`);
  }

  const questionInserts = (finalExam.questions || []).map((q, idx) => ({
    user_id: params.userId,
    exam_id: examRow.id,
    q_num: q.q_num || idx + 1,
    q_type: q.q_type || '综合题',
    knowledge_point: q.knowledge_point || params.units,
    difficulty: q.difficulty || params.difficulty,
    score_points: Number(q.score_points) || 10,
    stem: q.stem || '',
    options_json: Array.isArray(q.options) ? q.options : null,
    answer: q.answer || '',
    analysis: q.analysis || '',
  }));

  const { data: questionRows, error: qError } = await admin
    .from('questions')
    .insert(questionInserts)
    .select()
    .order('q_num', { ascending: true });

  if (qError) {
    throw new Error(`保存题目失败：${qError.message}`);
  }

  return {
    exam: examRow,
    questions: questionRows || [],
    usedProvider: generated.usedProvider,
    ragChunkCount: relevantChunks.length,
  };
}
