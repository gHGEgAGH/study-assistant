import { getAdminSupabase } from './supabase.ts';
import {
  generateJson,
  generateWithVision,
  parseJsonSafely,
  ProviderChoice,
} from './llm.ts';
import { resolveSubjectConfig } from '../src/lib/subjects.ts';
import type { SubjectConfig } from '../src/types.ts';
import { safeEnqueueReviewSchedule } from './studyRoutes.ts';
import {
  isMissingSourceWrongColumnError,
  syncVariantGradingToReviewSchedule,
} from './variantWriteback.ts';

interface GradingPayload {
  score: number;
  is_full_score: boolean;
  recognized_work: string;
  step_feedback: string;
  error_reason: string;
  sub_module: string;
  knowledge_point: string;
  pitfall_note: string;
}

export async function upsertWeakPoint(params: {
  userId: string;
  subject: string;
  subModule: string;
  knowledgePoint: string;
  pitfallNote: string;
  deltaMastery: number;
}) {
  const admin = getAdminSupabase();
  const cleanPoint = params.knowledgePoint.trim().slice(0, 80) || '综合考点';

  const { data: existing } = await admin
    .from('weak_points')
    .select('*')
    .eq('user_id', params.userId)
    .eq('subject', params.subject)
    .eq('knowledge_point', cleanPoint)
    .maybeSingle();

  if (existing) {
    const nextMastery = Math.max(
      10,
      Math.min(100, (existing.mastery_score ?? 35) + params.deltaMastery)
    );
    const mergedSummary = existing.ai_summary
      ? `${existing.ai_summary}\n• ${params.pitfallNote}`.slice(-1800)
      : params.pitfallNote;

    const { data: updated } = await admin
      .from('weak_points')
      .update({
        sub_module: params.subModule || existing.sub_module,
        hit_count: (existing.hit_count || 0) + 1,
        ai_summary: mergedSummary,
        mastery_score: nextMastery,
        last_reviewed_at: new Date().toISOString(),
      })
      .eq('id', existing.id)
      .select()
      .single();

    if (updated?.id) {
      await safeEnqueueReviewSchedule({
        userId: params.userId,
        sourceType: 'weak_point',
        sourceId: updated.id,
      });
    }
    return updated;
  }

  const initialMastery = Math.max(15, Math.min(80, 40 + params.deltaMastery));
  const { data: inserted } = await admin
    .from('weak_points')
    .insert({
      user_id: params.userId,
      subject: params.subject,
      sub_module: params.subModule || '核心模块',
      knowledge_point: cleanPoint,
      hit_count: 1,
      ai_summary: params.pitfallNote,
      mastery_score: initialMastery,
      last_reviewed_at: new Date().toISOString(),
    })
    .select()
    .single();

  if (inserted?.id) {
    await safeEnqueueReviewSchedule({
      userId: params.userId,
      sourceType: 'weak_point',
      sourceId: inserted.id,
    });
  }

  return inserted;
}

export async function gradeAnswerWorkflow(params: {
  userId: string;
  questionId: string;
  subjectConfigs?: SubjectConfig[];
  answerText?: string;
  recognizedTextHint?: string;
  imageBase64?: string;
  mimeType?: string;
  pageImagePathResolver?: () => Promise<string>;
  providerChoice?: ProviderChoice;
}) {
  const admin = getAdminSupabase();

  let { data: question, error: qErr } = await admin
    .from('questions')
    .select('*, exams!inner(id, title, subject, units, mode, source_wrong_question_ids)')
    .eq('id', params.questionId)
    .eq('user_id', params.userId)
    .single();

  if (qErr && isMissingSourceWrongColumnError(qErr)) {
    const fallbackRes = await admin
      .from('questions')
      .select('*, exams!inner(id, title, subject, units, mode)')
      .eq('id', params.questionId)
      .eq('user_id', params.userId)
      .single();
    question = fallbackRes.data;
    qErr = fallbackRes.error;
  }

  if (qErr || !question) {
    throw new Error('未找到对应的试卷题目或无权访问。');
  }

  const examInfo = (
    question as unknown as {
      exams: {
        id: string;
        title?: string;
        subject: string;
        units: string;
        mode?: string;
        source_wrong_question_ids?: string[] | null;
      };
    }
  ).exams;
  const maxScore = Number(question.score_points) || 10;
  const subjectCfg = resolveSubjectConfig(examInfo.subject, params.subjectConfigs);
  const subModuleExamples =
    subjectCfg.subModules.filter((m) => m !== '全书综合').join(' / ') || '核心章节';

  const systemInstruction = `你是考研【${examInfo.subject}】阅卷组资深批改老师。
请对照原题干、标准答案与采分点，对学生的作答过程进行逐步骤客观判分与精准纠错。
数学/工科公式请用 LaTeX $...$ 包裹，代码请使用 Markdown 代码块。
必须严格返回合法 JSON：
{
  "score": 6.5,
  "is_full_score": false,
  "recognized_work": "学生关键作答内容摘要",
  "step_feedback": "逐步骤批改详情（指出哪一步正确、哪一步开始出错及扣分依据）",
  "error_reason": "概念混淆 | 计算失误 | 审题偏差 | 边界遗漏 | 步骤缺失 | 答题完整",
  "sub_module": "所属子模块（优先从：${subModuleExamples} 中选最匹配项）",
  "knowledge_point": "核心考点名称",
  "pitfall_note": "一句话精炼避坑笔记（给未来复习看）"
}`;

  const studentAnswerSection =
    params.recognizedTextHint && params.imageBase64
      ? `【学生作答核对文本（已由学生确认，请以此为主并结合所附答题纸原图定位第 ${question.q_num} 题，核查公式、图示、矩阵与推导步骤；若原图包含有效补充步骤请一并采分）】：\n${params.recognizedTextHint}`
      : params.answerText
      ? params.answerText
      : '（详见上传的手写答题照片）';

  const prompt = `【原题信息】
- 科目：${examInfo.subject}
- 题号：第 ${question.q_num} 题
- 题型：${question.q_type}（满分 ${maxScore} 分）
- 考点：${question.knowledge_point}
- 题干：${question.stem}
${question.options_json ? `- 选项：${JSON.stringify(question.options_json)}` : ''}
- 参考答案：${question.answer}
- 解析与采分点：${question.analysis}

【学生作答内容】：
${studentAnswerSection}

请按 JSON 格式给出逐步骤批改结果：`;

  let graded: GradingPayload;
  let usedProvider = '';

  if (params.imageBase64 && params.mimeType) {
    const visionRes = await generateWithVision({
      systemInstruction,
      prompt,
      base64Data: params.imageBase64,
      mimeType: params.mimeType,
      provider: params.providerChoice,
      jsonMode: true,
    });
    graded = parseJsonSafely<GradingPayload>(visionRes.text);
    usedProvider = visionRes.usedProvider;
  } else {
    const effectiveText = (params.answerText || params.recognizedTextHint || '').trim();
    if (!effectiveText) {
      throw new Error('请输入你的解题答案或上传手写答卷照片。');
    }
    const textRes = await generateJson<GradingPayload>({
      systemInstruction,
      prompt,
      provider: params.providerChoice,
    });
    graded = textRes.data;
    usedProvider = textRes.usedProvider;
  }

  const clampedScore = Math.max(0, Math.min(maxScore, Number(graded.score) || 0));
  const isFullScore = Boolean(graded.is_full_score) || clampedScore >= maxScore;

  let storedImagePath = '';
  let wrongQuestionRow = null;
  let updatedWeakPoint = null;

  if (!isFullScore) {
    if (params.pageImagePathResolver) {
      try {
        storedImagePath = await params.pageImagePathResolver();
      } catch {
        storedImagePath = '';
      }
    } else if (params.imageBase64 && params.mimeType) {
      const ext = params.mimeType.includes('png')
        ? 'png'
        : params.mimeType.includes('webp')
        ? 'webp'
        : 'jpg';
      const filePath = `${params.userId}/answers/${Date.now()}_${params.questionId}.${ext}`;
      const fileBuffer = Buffer.from(params.imageBase64, 'base64');

      const { error: uploadErr } = await admin.storage
        .from('kaoyan-uploads')
        .upload(filePath, fileBuffer, {
          contentType: params.mimeType,
          upsert: false,
        });

      if (!uploadErr) {
        storedImagePath = filePath;
      }
    }

    const { data: wrongData, error: wrongErr } = await admin
      .from('wrong_questions')
      .insert({
        user_id: params.userId,
        question_id: params.questionId,
        subject: examInfo.subject,
        unit_tag: examInfo.units,
        user_image_path: storedImagePath,
        score: clampedScore,
        max_score: maxScore,
        ai_feedback: `${
          graded.recognized_work ? `【学生作答】\n${graded.recognized_work}\n\n` : ''
        }【逐步骤批改】\n${graded.step_feedback}`,
        error_reason: graded.error_reason || '步骤偏差',
        mastery_status: '待巩固',
      })
      .select()
      .single();

    if (wrongErr) {
      throw new Error(`写入错题本失败：${wrongErr.message}`);
    }
    wrongQuestionRow = wrongData;

    if (wrongData?.id) {
      await safeEnqueueReviewSchedule({
        userId: params.userId,
        sourceType: 'wrong_question',
        sourceId: wrongData.id,
      });
    }

    updatedWeakPoint = await upsertWeakPoint({
      userId: params.userId,
      subject: examInfo.subject,
      subModule: graded.sub_module || examInfo.units,
      knowledgePoint: graded.knowledge_point || question.knowledge_point,
      pitfallNote:
        graded.pitfall_note || graded.error_reason || '作答失分，需重点复盘采分步骤',
      deltaMastery: -10,
    });
  }

  const variantScheduleSync = await syncVariantGradingToReviewSchedule({
    userId: params.userId,
    questionId: params.questionId,
    examMode: examInfo.mode,
    examTitle: examInfo.title,
    subject: examInfo.subject,
    knowledgePoint: graded.knowledge_point || question.knowledge_point,
    score: clampedScore,
    maxScore,
    questionSourceWrongId:
      typeof (question as { source_wrong_question_id?: unknown }).source_wrong_question_id ===
      'string'
        ? (question as { source_wrong_question_id: string }).source_wrong_question_id
        : null,
    examSourceWrongIds: Array.isArray(examInfo.source_wrong_question_ids)
      ? examInfo.source_wrong_question_ids
      : null,
    errorReason: graded.error_reason || '',
  });

  return {
    score: clampedScore,
    maxScore,
    isFullScore,
    recognizedWork: graded.recognized_work || '',
    stepFeedback: graded.step_feedback || '',
    errorReason: graded.error_reason || '',
    knowledgePoint: graded.knowledge_point || question.knowledge_point,
    pitfallNote: graded.pitfall_note || '',
    usedProvider,
    archivedWrongQuestion: wrongQuestionRow,
    updatedWeakPoint,
    variantScheduleSync,
  };
}
