import { getAdminSupabase } from './supabase.ts';
import {
  generateJson,
  generateJsonWithVision,
  generateWithVision,
  getLlmCapabilities,
  isUnsupportedVisionError,
  ProviderChoice,
} from './llm.ts';

export type EssayType = 'small' | 'large';
export type EnglishVariant = '英语一' | '英语二';

export interface EssayGradingJsonResult {
  score: number;
  tier_label: string;
  sub_scores: {
    content: { score: number; max: number; comment: string };
    language: { score: number; max: number; comment: string };
    coherence: { score: number; max: number; comment: string };
    format_and_prompt: { score: number; max: number; comment: string };
  };
  cliche_warnings: Array<{
    phrase: string;
    risk_level: 'high' | 'medium';
    reason: string;
    upgrade_suggestion: string;
  }>;
  sentence_deductions: Array<{
    sentence: string;
    issue_type: string;
    deduction: string;
    correction: string;
    explanation: string;
  }>;
  grammar_fixes: Array<{
    original: string;
    corrected: string;
    category: string;
    note: string;
  }>;
  polished_rewrite: string;
  overall_feedback: string;
}

export async function ocrEssayImageWorkflow(params: {
  base64Data: string;
  mimeType: string;
  essayType: EssayType;
  englishVariant?: EnglishVariant;
  providerChoice?: ProviderChoice;
}) {
  const variant: EnglishVariant = params.englishVariant === '英语二' ? '英语二' : '英语一';
  const typeLabel =
    params.essayType === 'small'
      ? '小作文（应用文）'
      : variant === '英语二'
      ? '大作文（图表作文）'
      : '大作文（图画/图表作文）';
  const res = await generateWithVision({
    systemInstruction: `你是考研${variant}【${typeLabel}】手写/印刷稿精准 OCR 转录助手。
请逐词、逐句忠实转录图片中的英文作文正文（包括称呼、正文分段与落款）。
【关键要求】
1. 千万不要私自替学生改正拼写错误、语法错误或标点错误！必须原汁原味保留原本的拼写与语病，以便后续阅卷引擎精准扣分与纠错。
2. 保留原有的换行分段结构；若有明显涂改，按最终保留内容转录。
3. 只输出转录后的纯英文作文文本，不要输出多余寒暄或解释。`,
    prompt: `请忠实转录这张考研${variant}【${typeLabel}】图片中的英文全文（保留原始拼写与语病以便批改）：`,
    base64Data: params.base64Data,
    mimeType: params.mimeType,
    provider: params.providerChoice,
  });

  return {
    text: res.text.trim(),
    usedProvider: res.usedProvider,
  };
}

function clampHalfStep(val: unknown, max: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  const clamped = Math.max(0, Math.min(max, n));
  return Math.round(clamped * 2) / 2;
}

export interface GradeEssayResult {
  essay: Record<string, unknown>;
  visionUsed: boolean;
  visionDegraded: boolean;
  visionNotice: string;
}

export async function gradeEnglishEssayWorkflow(params: {
  userId: string;
  essayType: EssayType;
  englishVariant?: EnglishVariant;
  promptTitle?: string;
  promptImageBase64?: string;
  promptImageMimeType?: string;
  essayText: string;
  providerChoice?: ProviderChoice;
}): Promise<GradeEssayResult> {
  const cleanEssay = params.essayText.trim();
  if (cleanEssay.length < 15) {
    throw new Error('作文正文过短，请输入或识别至少 15 个字符的英文作文。');
  }

  const variant: EnglishVariant = params.englishVariant === '英语二' ? '英语二' : '英语一';
  const isEng2 = variant === '英语二';
  const isSmall = params.essayType === 'small';
  const maxScore = isSmall ? 10 : isEng2 ? 15 : 20;
  const subMax = isSmall
    ? { content: 3, language: 3.5, coherence: 2, format_and_prompt: 1.5 }
    : isEng2
    ? { content: 4.5, language: 5, coherence: 3, format_and_prompt: 2.5 }
    : { content: 6, language: 7, coherence: 4, format_and_prompt: 3 };

  const rubricDesc = isSmall
    ? `考研${variant} Part A 小作文（应用文，满分 10 分，建议 100 词左右）评分档位：
- 第五档（9–10分）：很好地完成了试题规定的任务，包含所有内容要点，使用丰富的语法结构和词汇，语言自然流畅，格式与语域（正式/半正式）完全恰当，基本无错误。
- 第四档（7–8分）：较好完成任务，覆盖主要内容要点，语法和词汇较丰富，允许有个别小错但不影响理解。
- 第三档（5–6分）：基本完成任务，内容要点有遗漏或语域不当，句式较单一或存在若干语言错误。
- 第二档（3–4分）：未恰当完成任务，内容遗漏较多，模板痕迹明显或语言错误较多影响理解。
- 第一档（1–2分）：未能完成任务，拼凑模板或大面积语法错误。`
    : isEng2
    ? `考研英语二 Part B 大作文（图表作文：柱状图/折线图/饼图/表格，满分 15 分，建议 150 词左右）评分档位：
- 第五档（13–15分）：很好地完成了试题规定任务，精准概括图表整体趋势与关键数据对比（极值/增幅/占比），原因分析深刻且贴合商业社会实际；语法结构和词汇丰富准确，衔接自然，模板套话痕迹极低。
- 第四档（10–12分）：较好完成任务，三段式结构完整，数据描述基本准确，语法词汇较多样，偶有小瑕疵或轻度套话。
- 第三档（7–9分）：基本完成任务，仅笼统罗列数字或趋势、分析原因空泛，常见图表万能模板句堆砌明显，存在一定中式英语或主谓一致/时态错误。
- 第二档（4–6分）：未恰当完成任务，漏掉核心数据趋势、严重套用流行模板空洞凑字数或存在多处核心语法错误。
- 第一档（1–3分）：严重偏题、数据理解完全错误、字数严重不足或几乎无法成句。`
    : `考研英语一 Part B 大作文（图画/图表作文，满分 20 分，建议 160–200 词）评分档位：
- 第五档（17–20分）：很好地完成了试题规定任务，图画描述生动准确、寓意揭示深刻、论证充分；语法结构和词汇丰富高级，衔接自然，模板套话痕迹极低，基本无语言错误。
- 第四档（13–16分）：较好完成任务，三段式结构完整，语法词汇准确多样，偶有小瑕疵或轻度套话。
- 第三档（9–12分）：基本完成任务，立意尚可但论证偏泛，常见“万能模板句”堆砌明显，存在一定中式英语或语法错误。
- 第二档（5–8分）：未恰当完成任务，严重套用流行模板空洞凑字数、偏题或存在多处核心语法错误。
- 第一档（1–4分）：严重偏题、字数严重不足或几乎无法成句。`;

  const clicheFocus = isEng2
    ? `重点排查考研英语二高频滥用套话与低分风险模板（如 "The chart/table above clearly reveals/illustrates that...", "As is shown in the bar chart...", "With the rapid development of...", "There are several reasons accounting for this phenomenon", "Last but not least", "In a word", "As far as I am concerned", "From what has been discussed above" 以及脱离具体图表数据的空洞因果套话）`
    : `重点排查考研英语一高频滥用套话与低分风险模板（如 "With the rapid development of...", "As is vividly depicted in the picture...", "Every coin has two sides", "It is universally acknowledged that...", "Last but not least", "In a word", "As far as I am concerned", "play an important role in...", "draw our attention" 等空洞万金油表达）`;

  const systemInstruction = `你是考研${variant}资深阅卷组专家，擅长严格按教育部考研${variant}评分细则进行“逐句精批、套话反模板检测与高分升格改写”。
${rubricDesc}

【特别诊断要求】
1. **热门模板/套话检测与风险提示（cliche_warnings）**：${clicheFocus}，逐条指出风险等级（high/medium）、阅卷降档原因及自然地道的替代方案。
2. **逐句扣分标注（sentence_deductions）**：逐一挑出存在扣分风险的句子（语法错误、中式表达、${isEng2 ? '图表数据误读/时态混乱/' : ''}单复数/时态/主谓一致、词不达意、逻辑跳跃或空洞套话），说明扣分点、精确扣分预估（如 "-1.0分" / "-0.5分"）、修改后句子与原因解释。
3. **语法与词汇纠错（grammar_fixes）**：梳理具体拼写、搭配、介词、冠词、从句引导词问题并给出高频亮点替换词。
4. **高分替换与优化改写（polished_rewrite）**：保留学生核心立意，输出一篇真正符合考研${variant}第一档（最高档）标准的升格范文（分自然段输出）。

必须严格输出合法 JSON（不要输出 Markdown 代码块外多余文字）：
{
  "score": ${isSmall ? '8.5' : isEng2 ? '12.5' : '16.5'},
  "tier_label": "${isSmall ? '第四档 · 7-8分（良好）' : isEng2 ? '第四档 · 10-12分（良好）' : '第四档 · 13-16分（良好）'}",
  "sub_scores": {
    "content": { "score": 3.5, "max": ${subMax.content}, "comment": "内容要点与立意/数据涵盖评价" },
    "language": { "score": 4.0, "max": ${subMax.language}, "comment": "词汇句式与准确率评价" },
    "coherence": { "score": 2.5, "max": ${subMax.coherence}, "comment": "段落结构与衔接连贯性评价" },
    "format_and_prompt": { "score": 2.0, "max": ${subMax.format_and_prompt}, "comment": "审题契合度与文体/格式规范评价" }
  },
  "cliche_warnings": [
    {
      "phrase": "命中作文中的具体套话原句或短语",
      "risk_level": "high",
      "reason": "为何会被阅卷老师判定为模板凑字数/降档风险",
      "upgrade_suggestion": "针对本题语境的自然地道替代表达"
    }
  ],
  "sentence_deductions": [
    {
      "sentence": "原文存在问题的完整句子",
      "issue_type": "语法错误 | 中式表达 | 搭配不当 | 套话空洞 | 逻辑衔接",
      "deduction": "-1.0分",
      "correction": "地道修正后的句子",
      "explanation": "具体扣分点与修改讲解"
    }
  ],
  "grammar_fixes": [
    {
      "original": "错误片段或平庸词汇",
      "corrected": "精准纠错或高分替换表达",
      "category": "语法纠错 | 词汇升格 | 固定搭配",
      "note": "简明用法说明"
    }
  ],
  "polished_rewrite": "升格改写后的高分范文全文（自然分段）",
  "overall_feedback": "3-5句总评与下次写作最优先改进建议"
}`;

  const cleanPromptTitle = String(params.promptTitle || '').trim();
  const cleanImageBase64 = String(params.promptImageBase64 || '')
    .replace(/^data:image\/[\w+.-]+;base64,/, '')
    .trim();
  const cleanImageMime = String(params.promptImageMimeType || 'image/jpeg').trim() || 'image/jpeg';
  const hasPromptImage = cleanImageBase64.length > 0;

  const taskDesc = isSmall
    ? `考研${variant} 小作文（应用文 · 满分10分）`
    : isEng2
    ? '考研英语二 大作文（图表作文 · 满分15分）'
    : '考研英语一 大作文（图画/图表作文 · 满分20分）';

  const textPrompt = `作文类型：${taskDesc}
${cleanPromptTitle ? `题目要求 / ${isEng2 ? '图表数据' : '图画提示'}文字说明：\n${cleanPromptTitle}\n` : '题目要求文字说明：（未单独填写文字题干，请根据作文内容推断审题立意与文体规范）\n'}
学生作文全文：
${cleanEssay}`;

  const visionPrompt = `作文类型：${taskDesc}
${cleanPromptTitle ? `题目要求 / ${isEng2 ? '图表数据' : '图画提示'}文字说明：\n${cleanPromptTitle}\n` : '题目要求文字说明：（学生未填写额外文字，请直接观察所附题目原图）\n'}
【题图审题任务】学生附带了题目原图（${isEng2 ? '统计图表/表格或题干截图' : '图画/图表或题干要求截图'}）。请先准确辨识图中的${isEng2 ? '图表维度、年份/项目、具体数值与变化趋势对比' : '画面元素、人物关系、对话/图注文字或图表数据变化趋势'}，再对照学生作文核查：第一段描述是否准确、中心寓意/原因分析是否切题、有无漏掉关键数据或出现事实偏差，并在 content 与 format_and_prompt 分项及逐句扣分中明确体现。
学生作文全文：
${cleanEssay}`;

  let graded: { data: EssayGradingJsonResult; usedProvider: string };
  let visionUsed = false;
  let visionDegraded = false;
  let visionNotice = '';

  if (hasPromptImage) {
    try {
      graded = await generateJsonWithVision<EssayGradingJsonResult>({
        systemInstruction,
        prompt: visionPrompt,
        images: [{ base64Data: cleanImageBase64, mimeType: cleanImageMime }],
        provider: params.providerChoice,
      });
      visionUsed = true;
    } catch (visionErr) {
      if (!isUnsupportedVisionError(visionErr)) {
        throw visionErr;
      }
      const caps = getLlmCapabilities();
      const attemptedModel =
        params.providerChoice === 'gemini'
          ? 'Gemini'
          : caps.customVisionModel || caps.customTextModel || '当前文本模型';
      visionDegraded = true;
      visionNotice = `当前模型（${attemptedModel}）暂不支持直接读取题图，本次已自动降级为「纯文本批改模式」（得分、套话检测、逐句扣分与升格范文均已完成）。如需 AI 对照图画/图表审题，请在「题目要求」栏用文字简述图画或图表信息，或在后端配置支持多模态的 LLM_VISION_MODEL。`;
      graded = await generateJson<EssayGradingJsonResult>({
        systemInstruction,
        prompt: textPrompt,
        provider: params.providerChoice,
      });
    }
  } else {
    graded = await generateJson<EssayGradingJsonResult>({
      systemInstruction,
      prompt: textPrompt,
      provider: params.providerChoice,
    });
  }

  const d = graded.data;
  const sub = d.sub_scores || ({} as EssayGradingJsonResult['sub_scores']);
  const normalizedSub = {
    content: {
      score: clampHalfStep(sub.content?.score, subMax.content),
      max: subMax.content,
      comment: String(sub.content?.comment || '').trim(),
    },
    language: {
      score: clampHalfStep(sub.language?.score, subMax.language),
      max: subMax.language,
      comment: String(sub.language?.comment || '').trim(),
    },
    coherence: {
      score: clampHalfStep(sub.coherence?.score, subMax.coherence),
      max: subMax.coherence,
      comment: String(sub.coherence?.comment || '').trim(),
    },
    format_and_prompt: {
      score: clampHalfStep(sub.format_and_prompt?.score, subMax.format_and_prompt),
      max: subMax.format_and_prompt,
      comment: String(sub.format_and_prompt?.comment || '').trim(),
    },
  };

  const finalScore = clampHalfStep(d.score, maxScore);
  const cliches = Array.isArray(d.cliche_warnings)
    ? d.cliche_warnings.map((c) => ({
        phrase: String(c?.phrase || '').trim(),
        risk_level: (c?.risk_level === 'high' ? 'high' : 'medium') as 'high' | 'medium',
        reason: String(c?.reason || '').trim(),
        upgrade_suggestion: String(c?.upgrade_suggestion || '').trim(),
      }))
    : [];

  const deductions = Array.isArray(d.sentence_deductions)
    ? d.sentence_deductions.map((s) => ({
        sentence: String(s?.sentence || '').trim(),
        issue_type: String(s?.issue_type || '语言问题').trim(),
        deduction: String(s?.deduction || '-0.5分').trim(),
        correction: String(s?.correction || '').trim(),
        explanation: String(s?.explanation || '').trim(),
      }))
    : [];

  const fixes = Array.isArray(d.grammar_fixes)
    ? d.grammar_fixes.map((g) => ({
        original: String(g?.original || '').trim(),
        corrected: String(g?.corrected || '').trim(),
        category: String(g?.category || '语法纠错').trim(),
        note: String(g?.note || '').trim(),
      }))
    : [];

  const storedPromptTitle = (() => {
    if (!hasPromptImage) return cleanPromptTitle.slice(0, 300);
    if (visionUsed) {
      return (
        cleanPromptTitle
          ? `[已附题图审题] ${cleanPromptTitle}`
          : '大作文图画/图表题（已附题图识图审题）'
      ).slice(0, 300);
    }
    return (
      cleanPromptTitle
        ? `[题图降级文本批改] ${cleanPromptTitle}`
        : '大作文图画/图表题（当前模型不支持读图，已降级批改）'
    ).slice(0, 300);
  })();

  const rawFeedback = String(d.overall_feedback || '').trim();
  const storedOverallFeedback = visionDegraded
    ? `${rawFeedback}${rawFeedback ? '\n\n' : ''}[审题降级提示] 本次提交附带了题图，但当前模型不支持直接读图，已自动按纯文本模式完成批改。`
    : rawFeedback;

  const admin = getAdminSupabase();
  const insertPayload = {
    user_id: params.userId,
    essay_type: params.essayType,
    english_variant: variant,
    prompt_title: storedPromptTitle,
    essay_text: cleanEssay,
    score: finalScore,
    max_score: maxScore,
    tier_label: String(d.tier_label || '').trim(),
    sub_scores_json: normalizedSub,
    cliche_warnings_json: cliches,
    sentence_deductions_json: deductions,
    grammar_fixes_json: fixes,
    polished_rewrite: String(d.polished_rewrite || '').trim(),
    overall_feedback: storedOverallFeedback,
    used_provider: graded.usedProvider,
  };

  let savedRow: Record<string, unknown> | null = null;
  const firstInsert = await admin
    .from('essay_gradings')
    .insert(insertPayload)
    .select()
    .single();

  if (firstInsert.error && firstInsert.error.message.includes('english_variant')) {
    const { english_variant: _omit, ...fallbackPayload } = insertPayload;
    const retryInsert = await admin
      .from('essay_gradings')
      .insert(fallbackPayload)
      .select()
      .single();
    if (retryInsert.error) {
      throw new Error(`保存作文批改记录失败：${retryInsert.error.message}`);
    }
    savedRow = { ...(retryInsert.data as Record<string, unknown>), english_variant: variant };
  } else if (firstInsert.error) {
    if (
      firstInsert.error.code === '42P01' ||
      firstInsert.error.code === 'PGRST205' ||
      firstInsert.error.message.includes('essay_gradings')
    ) {
      throw new Error(
        '数据库尚未创建「essay_gradings」表，请先到 Supabase SQL Editor 执行最新的 supabase_schema.sql 后即可保存并批改作文。'
      );
    }
    throw new Error(`保存作文批改记录失败：${firstInsert.error.message}`);
  } else {
    savedRow = firstInsert.data as Record<string, unknown>;
  }

  return {
    essay: savedRow,
    visionUsed,
    visionDegraded,
    visionNotice,
  };
}
