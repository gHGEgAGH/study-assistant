import { getAdminSupabase } from './supabase.ts';
import { generateJsonWithVision, ProviderChoice } from './llm.ts';
import { gradeAnswerWorkflow, upsertWeakPoint } from './gradingAgent.ts';
import { safeEnqueueReviewSchedule } from './studyRoutes.ts';
import {
  isMissingSourceWrongColumnError,
  syncVariantGradingToReviewSchedule,
  type VariantScheduleSyncResult,
} from './variantWriteback.ts';
import type { SubjectConfig } from '../src/types.ts';

export type SheetPageQuality = 'good' | 'blurry' | 'skewed' | 'low_light';
export type SheetRegionHint = 'top' | 'middle' | 'bottom' | 'full';
export type SheetAlignmentStatus = 'ok' | 'low_confidence' | 'duplicate' | 'missing';

export interface ExamQuestionOutline {
  id: string;
  q_num: number;
  q_type: string;
  score_points: number;
  knowledge_point: string;
  options_json: string[] | null;
  answer: string;
  analysis: string;
  source_wrong_question_id?: string | null;
}

export interface SheetPageImageInput {
  pageIndex: number;
  base64: string;
  mimeType: string;
}

export interface RawSheetPageItem {
  raw_label?: string;
  matched_q_num?: number | string | null;
  continues_previous?: boolean;
  answer_kind?: 'objective' | 'fill' | 'subjective';
  recognized_answer?: string;
  confidence?: number;
  has_strikethrough?: boolean;
  region_hint?: SheetRegionHint;
  uncertain_note?: string;
}

export interface SheetPageParseOutput {
  page_quality?: SheetPageQuality;
  page_warning?: string;
  items?: RawSheetPageItem[];
}

export interface SheetPageParseResult {
  pageIndex: number;
  ok: boolean;
  pageQuality: SheetPageQuality;
  pageWarning: string;
  items: RawSheetPageItem[];
  error?: string;
  usedProvider?: string;
}

export interface AlignedSheetItem {
  questionId: string;
  qNum: number;
  qType: string;
  scorePoints: number;
  knowledgePoint: string;
  isObjective: boolean;
  options: string[] | null;
  alignmentStatus: SheetAlignmentStatus;
  recognizedAnswer: string;
  normalizedObjective: string;
  confidence: number;
  hasStrikethrough: boolean;
  pageIndices: number[];
  regionHint: SheetRegionHint;
  warnings: string[];
  alternatives: Array<{
    recognizedAnswer: string;
    pageIndex: number;
    confidence: number;
    rawLabel: string;
  }>;
  selected: boolean;
}

export interface UnmatchedSheetItem {
  id: string;
  rawLabel: string;
  recognizedAnswer: string;
  pageIndex: number;
  confidence: number;
  hasStrikethrough: boolean;
  regionHint: SheetRegionHint;
  uncertainNote: string;
}

export interface SheetParseMergedResult {
  alignedItems: AlignedSheetItem[];
  unmatchedItems: UnmatchedSheetItem[];
  pageSummaries: Array<{
    pageIndex: number;
    ok: boolean;
    pageQuality: SheetPageQuality;
    pageWarning: string;
    itemCount: number;
    error?: string;
    usedProvider?: string;
  }>;
  summary: {
    totalQuestions: number;
    alignedCount: number;
    okCount: number;
    needReviewCount: number;
    missingCount: number;
    unmatchedCount: number;
    failedPageCount: number;
  };
}

export interface SheetGradeItemInput {
  questionId: string;
  recognizedAnswer: string;
  pageIndex?: number | null;
  forceTextOnly?: boolean;
}

export interface SheetGradeItemResult {
  questionId: string;
  qNum: number;
  score: number;
  maxScore: number;
  isFullScore: boolean;
  gradingMode: 'objective_rule' | 'subjective_vision' | 'subjective_text';
  recognizedWork: string;
  stepFeedback: string;
  errorReason: string;
  knowledgePoint: string;
  pitfallNote: string;
  usedProvider: string;
  archivedWrongQuestion: unknown;
  variantScheduleSync?: VariantScheduleSyncResult | null;
}

export interface SheetGradeBatchSummary {
  examId: string;
  subject: string;
  totalSubmitted: number;
  gradedCount: number;
  failedCount: number;
  objectiveCount: number;
  subjectiveCount: number;
  earnedScore: number;
  maxScore: number;
  correctCount: number;
  wrongCount: number;
  variantSyncedCount: number;
  results: Record<string, SheetGradeItemResult>;
  errors: Record<string, string>;
  archivedSubmission: {
    id: string;
    totalScore: number;
    maxScore: number;
    source: string;
  } | null;
  archiveError?: string;
}

const LOW_CONFIDENCE_THRESHOLD = 0.78;
const OPTION_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

// =============================================================================
// 纯函数：题型判定、题号规范化、客观题归一化与零成本确定性判卷、多页对齐合并
// =============================================================================

export function isObjectiveQuestion(q: {
  options_json?: string[] | null;
  q_type?: string;
}): boolean {
  return Array.isArray(q.options_json) && q.options_json.length > 0;
}

export function normalizeQuestionNumber(
  raw: number | string | null | undefined,
  validQNums: ReadonlySet<number>
): number | null {
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    return validQNums.has(raw) ? raw : null;
  }
  const text = String(raw || '').trim();
  if (!text) return null;

  // Reject pure sub-question markers like "(1)" or "（2）" when passed alone unless explicit qNum
  if (/^[（(]\s*[1-6]\s*[)）]$/.test(text) && !validQNums.has(Number(text.replace(/\D/g, '')))) {
    return null;
  }

  const patterns = [
    /(?:^|[^\d])(?:第\s*)?(\d{1,3})\s*(?:题|[.．、:：)）])/,
    /(?:^|[^\d])(?:续|T|Q|#)\s*(\d{1,3})(?:\b|$)/i,
    /^\s*(\d{1,3})\s*$/,
  ];

  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && validQNums.has(n)) {
        return n;
      }
    }
  }
  return null;
}

/**
 * 归一化客观题作答文本：
 * - 单选 / 多选：提取 A-F 字母并去重按字母序排列（例如 "选 B" / "B." -> "B"；"A, C、D" -> "ACD"）
 * - 判断题：对/√/T/正确 -> "T"；错/×/F/错误 -> "F"
 */
export function normalizeObjectiveAnswer(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/[\u3000\s]+/g, ' ')
    .trim();
  if (!cleaned) return '';

  // Remove common prefixes like "答案：" / "选择" / "选" / "Answer:"
  const stripped = cleaned
    .replace(/^(?:参考答案|标准答案|答案|选择|选|answer|ans)\s*[:：=]?\s*/i, '')
    .trim();

  // Pure True/False judgement
  if (/^(?:对|正确|√|✓|true|yes)$/i.test(stripped)) return 'T';
  if (/^(?:错|错误|×|✗|false|no)$/i.test(stripped)) return 'F';

  // Leading single or multi-choice letters (e.g. "B", "B.", "(C)", "A、C", "ABD", "选B")
  const directLetters = stripped.match(/^[（(\[]?\s*([A-F](?:[\s,，、;/+]*[A-F])*)\s*[)）\]\.．、:：]?(?:\s|$)/i);
  if (directLetters && directLetters[1]) {
    const letters = Array.from(
      new Set(
        directLetters[1]
          .toUpperCase()
          .replace(/[^A-F]/g, '')
          .split('')
          .filter(Boolean)
      )
    ).sort();
    if (letters.length > 0) return letters.join('');
  }

  // Fallback: isolated single-letter option token in short strings (avoid grabbing words like "CACHE")
  if (stripped.length <= 24) {
    const tokens = stripped.match(/(?:^|[^A-Za-z])([A-F])(?:[^A-Za-z]|$)/gi);
    if (tokens && tokens.length > 0) {
      const letters = Array.from(
        new Set(
          tokens
            .map((t) => t.replace(/[^A-Fa-f]/g, '').toUpperCase())
            .filter(Boolean)
        )
      ).sort();
      if (letters.length > 0) return letters.join('');
    }
  }

  return '';
}

function stripOptionPrefix(opt: string): string {
  return String(opt || '')
    .trim()
    .replace(/^[A-F][\.\s、:：)）]+\s*/i, '')
    .trim();
}

export function extractExpectedObjectiveAnswer(q: {
  answer: string;
  options_json?: string[] | null;
}): string {
  const rawAns = String(q.answer || '').trim();
  if (!rawAns) return '';

  const direct = normalizeObjectiveAnswer(rawAns);
  if (direct) return direct;

  // Fallback: match against option text if reference answer wrote option body instead of letter
  if (Array.isArray(q.options_json) && q.options_json.length > 0) {
    const lowerAns = rawAns.toLowerCase();
    for (let i = 0; i < q.options_json.length; i += 1) {
      const body = stripOptionPrefix(q.options_json[i]).toLowerCase();
      if (body && (body === lowerAns || body.includes(lowerAns) || lowerAns.includes(body))) {
        return OPTION_LETTERS[i] || '';
      }
    }
  }
  return '';
}

export function gradeObjectiveDeterministically(params: {
  question: Pick<
    ExamQuestionOutline,
    'q_num' | 'score_points' | 'knowledge_point' | 'options_json' | 'answer' | 'analysis'
  >;
  studentAnswer: string;
}): {
  canGradeDeterministically: boolean;
  score: number;
  maxScore: number;
  isFullScore: boolean;
  normalizedStudent: string;
  normalizedExpected: string;
  stepFeedback: string;
  errorReason: string;
  pitfallNote: string;
} {
  const maxScore = Number(params.question.score_points) || 2;
  const normalizedExpected = extractExpectedObjectiveAnswer(params.question);
  const normalizedStudent = normalizeObjectiveAnswer(params.studentAnswer);

  if (!normalizedExpected) {
    return {
      canGradeDeterministically: false,
      score: 0,
      maxScore,
      isFullScore: false,
      normalizedStudent,
      normalizedExpected: '',
      stepFeedback: '',
      errorReason: '',
      pitfallNote: '',
    };
  }

  const isCorrect = Boolean(normalizedStudent) && normalizedStudent === normalizedExpected;
  const analysisText = String(params.question.analysis || '').trim();

  if (isCorrect) {
    return {
      canGradeDeterministically: true,
      score: maxScore,
      maxScore,
      isFullScore: true,
      normalizedStudent,
      normalizedExpected,
      stepFeedback: `客观题自动判分：作答「${normalizedStudent}」与标准答案「${normalizedExpected}」完全一致，得满分 ${maxScore} 分。`,
      errorReason: '答题完整',
      pitfallNote: '',
    };
  }

  const studentDisplay = normalizedStudent || params.studentAnswer.trim() || '未作答';
  return {
    canGradeDeterministically: true,
    score: 0,
    maxScore,
    isFullScore: false,
    normalizedStudent,
    normalizedExpected,
    stepFeedback: [
      `客观题自动判分：你的作答为「${studentDisplay}」，标准答案为「${normalizedExpected}」，本题 0/${maxScore} 分。`,
      analysisText ? `【原卷参考解析】\n${analysisText}` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    errorReason: normalizedStudent ? '客观题选错' : '客观题漏答/未识别',
    pitfallNote: `第 ${params.question.q_num} 题（${params.question.knowledge_point || '综合考点'}）错选 ${studentDisplay}，正解 ${normalizedExpected}，需复盘干扰项辨析。`,
  };
}

function clampConfidence(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0.7;
  if (n > 1 && n <= 100) return Math.round((n / 100) * 100) / 100;
  return Math.max(0, Math.min(1, Math.round(n * 100) / 100));
}

function sanitizeRegionHint(raw: unknown): SheetRegionHint {
  if (raw === 'top' || raw === 'middle' || raw === 'bottom' || raw === 'full') return raw;
  return 'middle';
}

function sanitizePageQuality(raw: unknown): SheetPageQuality {
  if (raw === 'good' || raw === 'blurry' || raw === 'skewed' || raw === 'low_light') return raw;
  return 'good';
}

/**
 * 确定性多页合并与题号对齐：
 * - 支持跨页大题自动续写拼接（continues_previous 或同大题号出现在相邻下一页首段）
 * - 自动标出低置信度（<0.78）、涂改、页面模糊、重复冲突与漏答/未匹配题
 */
export function mergeAndAlignSheetPages(params: {
  pages: SheetPageParseResult[];
  questions: ExamQuestionOutline[];
}): SheetParseMergedResult {
  const sortedPages = [...params.pages].sort((a, b) => a.pageIndex - b.pageIndex);
  const sortedQuestions = [...params.questions].sort((a, b) => a.q_num - b.q_num);
  const questionByNum = new Map<number, ExamQuestionOutline>(
    sortedQuestions.map((q) => [q.q_num, q])
  );
  const validQNums = new Set<number>(sortedQuestions.map((q) => q.q_num));

  interface AccEntry {
    recognizedAnswer: string;
    confidence: number;
    hasStrikethrough: boolean;
    pageIndices: number[];
    regionHint: SheetRegionHint;
    warnings: string[];
    alternatives: AlignedSheetItem['alternatives'];
    hasDuplicateConflict: boolean;
    lastPageIndex: number;
  }

  const accByQNum = new Map<number, AccEntry>();
  const unmatchedItems: UnmatchedSheetItem[] = [];
  let lastAlignedQNum: number | null = null;
  let lastAlignedPageIndex = -1;
  let unmatchedSeq = 0;

  for (const page of sortedPages) {
    if (!page.ok) continue;
    const qualityWarn =
      page.pageQuality !== 'good'
        ? `第 ${page.pageIndex + 1} 页图像质量提示：${
            page.pageWarning ||
            (page.pageQuality === 'blurry'
              ? '局部模糊'
              : page.pageQuality === 'skewed'
              ? '角度偏斜'
              : '光线偏暗')
          }`
        : '';

    const pageItems = Array.isArray(page.items) ? page.items : [];
    for (let itemIdx = 0; itemIdx < pageItems.length; itemIdx += 1) {
      const raw = pageItems[itemIdx];
      if (!raw || typeof raw !== 'object') continue;

      const text = String(raw.recognized_answer || '').trim();
      const rawLabel = String(raw.raw_label || '').trim();
      if (!text && !rawLabel) continue;

      const conf = clampConfidence(raw.confidence);
      const hasStrike = Boolean(raw.has_strikethrough);
      const region = sanitizeRegionHint(raw.region_hint);
      const uncertainNote = String(raw.uncertain_note || '').trim();

      let matchedNum =
        normalizeQuestionNumber(raw.matched_q_num, validQNums) ??
        normalizeQuestionNumber(rawLabel, validQNums);

      // Cross-page continuation: explicit flag OR continuation of previous page's trailing subjective question
      const isCrossPageCont =
        Boolean(raw.continues_previous) &&
        lastAlignedQNum !== null &&
        page.pageIndex === lastAlignedPageIndex + 1 &&
        itemIdx === 0;

      if (matchedNum === null && isCrossPageCont) {
        matchedNum = lastAlignedQNum;
      }

      if (matchedNum === null) {
        unmatchedSeq += 1;
        unmatchedItems.push({
          id: `unmatched_${page.pageIndex}_${unmatchedSeq}`,
          rawLabel: rawLabel || `第 ${page.pageIndex + 1} 页未标号内容`,
          recognizedAnswer: text,
          pageIndex: page.pageIndex,
          confidence: conf,
          hasStrikethrough: hasStrike,
          regionHint: region,
          uncertainNote,
        });
        continue;
      }

      const q = questionByNum.get(matchedNum)!;
      const isObj = isObjectiveQuestion(q);
      const itemWarnings: string[] = [];
      if (qualityWarn) itemWarnings.push(qualityWarn);
      if (hasStrike) itemWarnings.push('检测到手写涂改，请核对最终作答');
      if (conf < LOW_CONFIDENCE_THRESHOLD) {
        itemWarnings.push(`置信度偏低（${Math.round(conf * 100)}%）`);
      }
      if (uncertainNote) itemWarnings.push(uncertainNote);

      const existing = accByQNum.get(matchedNum);
      if (!existing) {
        accByQNum.set(matchedNum, {
          recognizedAnswer: text,
          confidence: conf,
          hasStrikethrough: hasStrike,
          pageIndices: [page.pageIndex],
          regionHint: region,
          warnings: itemWarnings,
          alternatives: [],
          hasDuplicateConflict: false,
          lastPageIndex: page.pageIndex,
        });
      } else {
        // Decide between cross-page subjective continuation vs duplicate conflict
        const shouldConcat =
          !isObj &&
          (Boolean(raw.continues_previous) ||
            (page.pageIndex === existing.lastPageIndex + 1 && itemIdx === 0));

        if (shouldConcat) {
          existing.recognizedAnswer = [existing.recognizedAnswer, text]
            .filter(Boolean)
            .join('\n\n');
          existing.confidence = Math.min(existing.confidence, conf);
          existing.hasStrikethrough = existing.hasStrikethrough || hasStrike;
          if (!existing.pageIndices.includes(page.pageIndex)) {
            existing.pageIndices.push(page.pageIndex);
          }
          existing.lastPageIndex = page.pageIndex;
          existing.warnings.push(`已自动拼接跨页续写（第 ${existing.pageIndices.map((p) => p + 1).join('、')} 页）`);
          existing.warnings.push(...itemWarnings);
        } else {
          existing.hasDuplicateConflict = true;
          existing.alternatives.push({
            recognizedAnswer: text,
            pageIndex: page.pageIndex,
            confidence: conf,
            rawLabel: rawLabel || `第 ${matchedNum} 题`,
          });
          if (!existing.pageIndices.includes(page.pageIndex)) {
            existing.pageIndices.push(page.pageIndex);
          }
          existing.warnings.push(`检测到同题号多处作答（第 ${page.pageIndex + 1} 页），请确认保留哪一份`);
          existing.warnings.push(...itemWarnings);
        }
      }

      lastAlignedQNum = matchedNum;
      lastAlignedPageIndex = page.pageIndex;
    }
  }

  let okCount = 0;
  let needReviewCount = 0;
  let missingCount = 0;

  const alignedItems: AlignedSheetItem[] = sortedQuestions.map((q) => {
    const isObj = isObjectiveQuestion(q);
    const acc = accByQNum.get(q.q_num);

    if (!acc) {
      missingCount += 1;
      return {
        questionId: q.id,
        qNum: q.q_num,
        qType: q.q_type,
        scorePoints: Number(q.score_points) || 10,
        knowledgePoint: q.knowledge_point || '',
        isObjective: isObj,
        options: q.options_json,
        alignmentStatus: 'missing',
        recognizedAnswer: '',
        normalizedObjective: '',
        confidence: 0,
        hasStrikethrough: false,
        pageIndices: [],
        regionHint: 'full',
        warnings: ['所有已上传页面均未识别到该题作答'],
        alternatives: [],
        selected: false,
      };
    }

    const normObj = isObj ? normalizeObjectiveAnswer(acc.recognizedAnswer) : '';
    const uniqueWarnings = Array.from(new Set(acc.warnings.filter(Boolean)));
    if (isObj && !normObj) {
      uniqueWarnings.push('未能解析出标准选项字母（A–F），请手动点选确认');
    }

    let status: SheetAlignmentStatus = 'ok';
    if (acc.hasDuplicateConflict) {
      status = 'duplicate';
    } else if (
      acc.confidence < LOW_CONFIDENCE_THRESHOLD ||
      acc.hasStrikethrough ||
      (isObj && !normObj) ||
      uniqueWarnings.some((w) => w.includes('图像质量提示'))
    ) {
      status = 'low_confidence';
    }

    if (status === 'ok') okCount += 1;
    else needReviewCount += 1;

    return {
      questionId: q.id,
      qNum: q.q_num,
      qType: q.q_type,
      scorePoints: Number(q.score_points) || 10,
      knowledgePoint: q.knowledge_point || '',
      isObjective: isObj,
      options: q.options_json,
      alignmentStatus: status,
      recognizedAnswer: isObj && normObj ? normObj : acc.recognizedAnswer,
      normalizedObjective: normObj,
      confidence: acc.confidence,
      hasStrikethrough: acc.hasStrikethrough,
      pageIndices: acc.pageIndices,
      regionHint: acc.regionHint,
      warnings: uniqueWarnings,
      alternatives: acc.alternatives,
      selected: true,
    };
  });

  const pageSummaries = sortedPages.map((p) => ({
    pageIndex: p.pageIndex,
    ok: p.ok,
    pageQuality: p.pageQuality,
    pageWarning: p.pageWarning,
    itemCount: Array.isArray(p.items) ? p.items.length : 0,
    error: p.error,
    usedProvider: p.usedProvider,
  }));

  return {
    alignedItems,
    unmatchedItems,
    pageSummaries,
    summary: {
      totalQuestions: sortedQuestions.length,
      alignedCount: sortedQuestions.length - missingCount,
      okCount,
      needReviewCount,
      missingCount,
      unmatchedCount: unmatchedItems.length,
      failedPageCount: sortedPages.filter((p) => !p.ok).length,
    },
  };
}

// =============================================================================
// 异步并发工具
// =============================================================================

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const limit = Math.max(1, Math.min(concurrency, items.length));

  const runners = Array.from({ length: limit }, async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

// =============================================================================
// 阶段 1：按页 VLM 结构化识别与对齐
// =============================================================================

export async function parseSingleSheetPage(params: {
  pageIndex: number;
  totalPages: number;
  base64: string;
  mimeType: string;
  subject: string;
  examTitle: string;
  outline: Array<{ q_num: number; q_type: string; is_objective: boolean; score_points: number }>;
  providerChoice?: ProviderChoice;
}): Promise<SheetPageParseResult> {
  const systemInstruction = `你是精准的手写答题纸版面解析与转录助手（学科：【${params.subject}】）。
你的唯一任务是：**忠实识别这张答题纸上的每一道题的题号与学生最终手写答案，绝对不要替学生解题、纠错或补全没写的步骤！**

严格规则：
1. 对照下方【试卷题号清单】进行题号对齐，将每道作答映射到正确的 matched_q_num（整数）。
2. 严禁把大题下面的小问编号 (1)(2)(3) 或 ①②③ 误拆成独立的第 1、2、3 题！小问必须完整保留在所属大题的 recognized_answer 中。
3. 遇到涂改/划掉的内容：只转录未划掉的最终答案，并将 has_strikethrough 设为 true。
4. 若本页顶部是上一页某道大题的续写（无新大题号或写了“续第X题”），将 continues_previous 设为 true。
5. 格式要求：
   - 客观题（选择/判断）：recognized_answer 仅输出干净选项字母（如 "B" 或 "AC"）或 "对"/"错"；
   - 填空/主观/推导题：忠实转录全部关键步骤、数学公式统一用标准 LaTeX（行内 $...$，独立公式 $$...$$），代码用 Markdown 代码块，保留学生的原貌（含计算错误，切勿私自改正）。
6. 严格返回合法 JSON 对象：
{
  "page_quality": "good | blurry | skewed | low_light",
  "page_warning": "若清晰则留空字符串，否则简述问题",
  "items": [
    {
      "raw_label": "纸面原始题号文字，如 '1.' 或 '15.'",
      "matched_q_num": 15,
      "continues_previous": false,
      "answer_kind": "objective | fill | subjective",
      "recognized_answer": "学生手写答案内容",
      "confidence": 0.92,
      "has_strikethrough": false,
      "region_hint": "top | middle | bottom | full",
      "uncertain_note": "若某处字迹潦草/模糊难辨请说明，否则留空"
    }
  ]
}`;

  const outlineJson = JSON.stringify(params.outline);
  const prompt = `试卷：《${params.examTitle}》（科目：${params.subject}）
当前正在识别：第 ${params.pageIndex + 1} 页 / 共 ${params.totalPages} 页
【试卷题号清单】：
${outlineJson}

请按页面从上到下、从左到右的阅读顺序提取本页所有手写作答，严格返回 JSON：`;

  try {
    const res = await generateJsonWithVision<SheetPageParseOutput>({
      systemInstruction,
      prompt,
      images: [{ base64Data: params.base64, mimeType: params.mimeType }],
      provider: params.providerChoice,
    });

    const data = res.data || {};
    return {
      pageIndex: params.pageIndex,
      ok: true,
      pageQuality: sanitizePageQuality(data.page_quality),
      pageWarning: String(data.page_warning || '').trim(),
      items: Array.isArray(data.items) ? data.items : [],
      usedProvider: res.usedProvider,
    };
  } catch (err) {
    return {
      pageIndex: params.pageIndex,
      ok: false,
      pageQuality: 'blurry',
      pageWarning: '',
      items: [],
      error: err instanceof Error ? err.message : '该页识别失败',
    };
  }
}

export async function parseSheetPagesWorkflow(params: {
  userId: string;
  examId: string;
  pages: SheetPageImageInput[];
  providerChoice?: ProviderChoice;
  signal?: AbortSignal;
  onPageProgress?: (info: {
    pageIndex: number;
    status: 'running' | 'done' | 'error';
    completedPages: number;
    totalPages: number;
    error?: string;
  }) => void;
}): Promise<{
  exam: { id: string; title: string; subject: string; mode: string };
  merged: SheetParseMergedResult;
  usedProviders: string[];
}> {
  const admin = getAdminSupabase();

  const { data: examRow, error: examErr } = await admin
    .from('exams')
    .select('id, title, subject, mode')
    .eq('id', params.examId)
    .eq('user_id', params.userId)
    .single();

  if (examErr || !examRow) {
    throw new Error('未找到对应的试卷或无权访问。');
  }

  const { data: questionRows, error: qErr } = await admin
    .from('questions')
    .select('id, q_num, q_type, score_points, knowledge_point, options_json, answer, analysis')
    .eq('exam_id', params.examId)
    .eq('user_id', params.userId)
    .order('q_num', { ascending: true });

  if (qErr || !questionRows || questionRows.length === 0) {
    throw new Error('该试卷暂无题目数据，无法执行整张答题卡识别。');
  }

  const questions = questionRows as ExamQuestionOutline[];
  const outline = questions.map((q) => ({
    q_num: q.q_num,
    q_type: q.q_type,
    is_objective: isObjectiveQuestion(q),
    score_points: Number(q.score_points) || 10,
  }));

  let completedPages = 0;
  const totalPages = params.pages.length;

  const pageResults = await runWithConcurrency(params.pages, 2, async (page) => {
    if (params.signal?.aborted) {
      throw new Error('整卷识别任务已取消。');
    }
    params.onPageProgress?.({
      pageIndex: page.pageIndex,
      status: 'running',
      completedPages,
      totalPages,
    });

    const parsed = await parseSingleSheetPage({
      pageIndex: page.pageIndex,
      totalPages,
      base64: page.base64,
      mimeType: page.mimeType,
      subject: String(examRow.subject || '综合'),
      examTitle: String(examRow.title || '模拟试卷'),
      outline,
      providerChoice: params.providerChoice,
    });

    completedPages += 1;
    params.onPageProgress?.({
      pageIndex: page.pageIndex,
      status: parsed.ok ? 'done' : 'error',
      completedPages,
      totalPages,
      error: parsed.error,
    });
    return parsed;
  });

  if (params.signal?.aborted) {
    throw new Error('整卷识别任务已取消。');
  }

  const merged = mergeAndAlignSheetPages({ pages: pageResults, questions });
  const usedProviders = Array.from(
    new Set(pageResults.map((p) => p.usedProvider).filter((v): v is string => Boolean(v)))
  );

  return {
    exam: {
      id: String(examRow.id),
      title: String(examRow.title || ''),
      subject: String(examRow.subject || ''),
      mode: String(examRow.mode || ''),
    },
    merged,
    usedProviders,
  };
}

/**
 * 单题局部裁剪重识：用于用户在核对中转台对某道模糊/漏识大题框选放大重识
 */
export async function reparseSingleItemWorkflow(params: {
  userId: string;
  examId: string;
  qNum: number;
  imageBase64: string;
  mimeType: string;
  providerChoice?: ProviderChoice;
}): Promise<{
  qNum: number;
  recognizedAnswer: string;
  normalizedObjective: string;
  confidence: number;
  hasStrikethrough: boolean;
  uncertainNote: string;
  usedProvider: string;
}> {
  const admin = getAdminSupabase();
  const { data: qRow, error: qErr } = await admin
    .from('questions')
    .select('id, q_num, q_type, options_json, exams!inner(id, subject, title)')
    .eq('exam_id', params.examId)
    .eq('q_num', params.qNum)
    .eq('user_id', params.userId)
    .maybeSingle();

  if (qErr || !qRow) {
    throw new Error(`未找到该试卷的第 ${params.qNum} 题或无权访问。`);
  }

  const examInfo = (qRow as unknown as { exams: { subject: string; title: string } }).exams;
  const isObj = isObjectiveQuestion(qRow as { options_json?: string[] | null });

  const systemInstruction = `你是精准的手写单题识别助手（科目：【${examInfo.subject}】）。
请忠实转录图中第 ${params.qNum} 题（题型：${qRow.q_type}）的学生最终手写作答，不要代为解题或纠正错误。
遇到划掉的内容忽略不录并将 has_strikethrough 设为 true；数学公式用标准 LaTeX（$...$ / $$...$$），代码用 Markdown 代码块。
严格输出 JSON：
{
  "recognized_answer": "转录文本（客观题只填字母如 B 或 AC）",
  "confidence": 0.95,
  "has_strikethrough": false,
  "uncertain_note": ""
}`;

  const res = await generateJsonWithVision<{
    recognized_answer?: string;
    confidence?: number;
    has_strikethrough?: boolean;
    uncertain_note?: string;
  }>({
    systemInstruction,
    prompt: `请精准识别这张局部特写图中第 ${params.qNum} 题的学生作答内容：`,
    images: [{ base64Data: params.imageBase64, mimeType: params.mimeType }],
    provider: params.providerChoice,
  });

  const rawText = String(res.data?.recognized_answer || '').trim();
  const normObj = isObj ? normalizeObjectiveAnswer(rawText) : '';

  return {
    qNum: params.qNum,
    recognizedAnswer: isObj && normObj ? normObj : rawText,
    normalizedObjective: normObj,
    confidence: clampConfidence(res.data?.confidence),
    hasStrikethrough: Boolean(res.data?.has_strikethrough),
    uncertainNote: String(res.data?.uncertain_note || '').trim(),
    usedProvider: res.usedProvider,
  };
}

// =============================================================================
// 阶段 2：客观题确定性秒判 + 主观题图文/纯文本并发精批 + 同页共享 Storage + 成绩单归档
// =============================================================================

export async function gradeSheetBatchWorkflow(params: {
  userId: string;
  examId: string;
  items: SheetGradeItemInput[];
  pages?: SheetPageImageInput[];
  textOnlyMode?: boolean;
  autoArchiveSubmission?: boolean;
  durationSeconds?: number;
  subjectConfigs?: SubjectConfig[];
  providerChoice?: ProviderChoice;
  signal?: AbortSignal;
  onProgress?: (info: {
    gradedCount: number;
    totalCount: number;
    stageLabel: string;
  }) => void;
}): Promise<SheetGradeBatchSummary> {
  const admin = getAdminSupabase();

  let { data: examRow, error: examErr } = await admin
    .from('exams')
    .select('id, title, subject, units, mode, source_wrong_question_ids')
    .eq('id', params.examId)
    .eq('user_id', params.userId)
    .single();

  if (examErr && isMissingSourceWrongColumnError(examErr)) {
    const fallback = await admin
      .from('exams')
      .select('id, title, subject, units, mode')
      .eq('id', params.examId)
      .eq('user_id', params.userId)
      .single();
    examRow = fallback.data as typeof examRow;
    examErr = fallback.error;
  }

  if (examErr || !examRow) {
    throw new Error('未找到对应的试卷或无权访问。');
  }

  let { data: questionRows, error: qErr } = await admin
    .from('questions')
    .select(
      'id, q_num, q_type, score_points, knowledge_point, options_json, answer, analysis, source_wrong_question_id'
    )
    .eq('exam_id', params.examId)
    .eq('user_id', params.userId)
    .order('q_num', { ascending: true });

  if (qErr && isMissingSourceWrongColumnError(qErr)) {
    const fallbackQ = await admin
      .from('questions')
      .select('id, q_num, q_type, score_points, knowledge_point, options_json, answer, analysis')
      .eq('exam_id', params.examId)
      .eq('user_id', params.userId)
      .order('q_num', { ascending: true });
    questionRows = fallbackQ.data as typeof questionRows;
    qErr = fallbackQ.error;
  }

  if (qErr || !questionRows || questionRows.length === 0) {
    throw new Error('未找到试卷题目，无法执行整卷批改。');
  }

  const questionMap = new Map<string, ExamQuestionOutline>(
    (questionRows as ExamQuestionOutline[]).map((q) => [q.id, q])
  );
  const pageByIndex = new Map<number, SheetPageImageInput>(
    (params.pages || []).map((p) => [p.pageIndex, p])
  );

  // 同页错题共享上传 1 份图片，全对页绝不写入 Storage（防 500MB 配额膨胀）
  const sharedUploadPromises = new Map<number, Promise<string>>();
  const batchStamp = Date.now();
  const getSharedPageStoragePath = (pageIndex: number): Promise<string> => {
    const existing = sharedUploadPromises.get(pageIndex);
    if (existing) return existing;

    const page = pageByIndex.get(pageIndex);
    if (!page || !page.base64) {
      return Promise.resolve('');
    }

    const promise = (async () => {
      const ext = page.mimeType.includes('png')
        ? 'png'
        : page.mimeType.includes('webp')
        ? 'webp'
        : 'jpg';
      const filePath = `${params.userId}/sheets/${batchStamp}_${params.examId}_p${pageIndex + 1}.${ext}`;
      const fileBuffer = Buffer.from(page.base64, 'base64');
      const { error: uploadErr } = await admin.storage
        .from('kaoyan-uploads')
        .upload(filePath, fileBuffer, {
          contentType: page.mimeType,
          upsert: false,
        });
      return uploadErr ? '' : filePath;
    })();

    sharedUploadPromises.set(pageIndex, promise);
    return promise;
  };

  const validItems = params.items.filter((item) => questionMap.has(item.questionId));
  const totalCount = validItems.length;
  const results: Record<string, SheetGradeItemResult> = {};
  const errors: Record<string, string> = {};
  let gradedCount = 0;
  let objectiveCount = 0;
  let subjectiveCount = 0;

  const objectiveQueue: SheetGradeItemInput[] = [];
  const subjectiveQueue: SheetGradeItemInput[] = [];

  for (const item of validItems) {
    const q = questionMap.get(item.questionId)!;
    if (isObjectiveQuestion(q) && extractExpectedObjectiveAnswer(q)) {
      objectiveQueue.push(item);
    } else {
      subjectiveQueue.push(item);
    }
  }

  // 1. 客观题确定性秒判（0 次 LLM 调用）
  if (objectiveQueue.length > 0) {
    params.onProgress?.({
      gradedCount,
      totalCount,
      stageLabel: `正在确定性秒判 ${objectiveQueue.length} 道客观题（0 LLM 消耗）...`,
    });

    for (const item of objectiveQueue) {
      if (params.signal?.aborted) break;
      const q = questionMap.get(item.questionId)!;
      try {
        const det = gradeObjectiveDeterministically({
          question: q,
          studentAnswer: item.recognizedAnswer,
        });

        let wrongRow: unknown = null;
        if (!det.isFullScore) {
          let storedPath = '';
          const shouldAttachImg =
            !params.textOnlyMode &&
            !item.forceTextOnly &&
            typeof item.pageIndex === 'number' &&
            pageByIndex.has(item.pageIndex);
          if (shouldAttachImg && typeof item.pageIndex === 'number') {
            storedPath = await getSharedPageStoragePath(item.pageIndex).catch(() => '');
          }

          const { data: insertedWrong, error: wErr } = await admin
            .from('wrong_questions')
            .insert({
              user_id: params.userId,
              question_id: q.id,
              subject: String(examRow.subject || '综合'),
              unit_tag: String(examRow.units || ''),
              user_image_path: storedPath,
              score: det.score,
              max_score: det.maxScore,
              ai_feedback: `【整张答题卡识别作答】\n选择 ${det.normalizedStudent || item.recognizedAnswer || '未作答'}\n\n【自动核对反馈】\n${det.stepFeedback}`,
              error_reason: det.errorReason,
              mastery_status: '待巩固',
            })
            .select()
            .single();

          if (wErr) throw new Error(`写入错题本失败：${wErr.message}`);
          wrongRow = insertedWrong;

          if (insertedWrong?.id) {
            await safeEnqueueReviewSchedule({
              userId: params.userId,
              sourceType: 'wrong_question',
              sourceId: insertedWrong.id,
            });
          }

          await upsertWeakPoint({
            userId: params.userId,
            subject: String(examRow.subject || '综合'),
            subModule: String(examRow.units || '核心模块'),
            knowledgePoint: q.knowledge_point || '综合考点',
            pitfallNote: det.pitfallNote,
            deltaMastery: -10,
          });
        }

        const variantScheduleSync = await syncVariantGradingToReviewSchedule({
          userId: params.userId,
          questionId: q.id,
          examMode: examRow.mode,
          examTitle: examRow.title,
          subject: String(examRow.subject || '综合'),
          knowledgePoint: q.knowledge_point || '综合考点',
          score: det.score,
          maxScore: det.maxScore,
          questionSourceWrongId: q.source_wrong_question_id ?? null,
          examSourceWrongIds: Array.isArray(
            (examRow as { source_wrong_question_ids?: unknown }).source_wrong_question_ids
          )
            ? ((examRow as { source_wrong_question_ids: string[] }).source_wrong_question_ids)
            : null,
          errorReason: det.errorReason,
        });

        results[q.id] = {
          questionId: q.id,
          qNum: q.q_num,
          score: det.score,
          maxScore: det.maxScore,
          isFullScore: det.isFullScore,
          gradingMode: 'objective_rule',
          recognizedWork: det.normalizedStudent
            ? `选择 ${det.normalizedStudent}`
            : item.recognizedAnswer,
          stepFeedback: det.stepFeedback,
          errorReason: det.errorReason,
          knowledgePoint: q.knowledge_point || '综合考点',
          pitfallNote: det.pitfallNote,
          usedProvider: '确定性规则秒判',
          archivedWrongQuestion: wrongRow,
          variantScheduleSync,
        };
        objectiveCount += 1;
        gradedCount += 1;
      } catch (err) {
        errors[q.id] = err instanceof Error ? err.message : '客观题批改落库失败';
      }
    }

    params.onProgress?.({
      gradedCount,
      totalCount,
      stageLabel: `客观题已秒判 ${objectiveCount}/${objectiveQueue.length} 题${
        subjectiveQueue.length > 0 ? `，开始精批 ${subjectiveQueue.length} 道主观题...` : ''
      }`,
    });
  }

  // 2. 主观题并发 2 复用 gradingAgent（D3：默认核对文本 + 对应页原图；开启省流开关则仅传纯文本）
  if (subjectiveQueue.length > 0 && !params.signal?.aborted) {
    await runWithConcurrency(subjectiveQueue, 2, async (item) => {
      if (params.signal?.aborted) return;
      const q = questionMap.get(item.questionId)!;
      const useTextOnly = Boolean(params.textOnlyMode || item.forceTextOnly);
      const pageImg =
        !useTextOnly && typeof item.pageIndex === 'number'
          ? pageByIndex.get(item.pageIndex)
          : undefined;

      params.onProgress?.({
        gradedCount,
        totalCount,
        stageLabel: `正在精批第 ${q.q_num} 题（已完成 ${gradedCount}/${totalCount} 题 · ${
          pageImg ? '图文混合' : '省流纯文本'
        }）...`,
      });

      try {
        const res = await gradeAnswerWorkflow({
          userId: params.userId,
          questionId: q.id,
          subjectConfigs: params.subjectConfigs,
          answerText: pageImg ? undefined : item.recognizedAnswer,
          recognizedTextHint: pageImg ? item.recognizedAnswer : undefined,
          imageBase64: pageImg?.base64,
          mimeType: pageImg?.mimeType,
          pageImagePathResolver:
            pageImg && typeof item.pageIndex === 'number'
              ? () => getSharedPageStoragePath(item.pageIndex as number)
              : undefined,
          providerChoice: params.providerChoice,
        });

        results[q.id] = {
          questionId: q.id,
          qNum: q.q_num,
          score: res.score,
          maxScore: res.maxScore,
          isFullScore: res.isFullScore,
          gradingMode: pageImg ? 'subjective_vision' : 'subjective_text',
          recognizedWork: res.recognizedWork || item.recognizedAnswer,
          stepFeedback: res.stepFeedback,
          errorReason: res.errorReason,
          knowledgePoint: res.knowledgePoint,
          pitfallNote: res.pitfallNote,
          usedProvider: res.usedProvider,
          archivedWrongQuestion: res.archivedWrongQuestion,
          variantScheduleSync: res.variantScheduleSync ?? null,
        };
        subjectiveCount += 1;
        gradedCount += 1;
        params.onProgress?.({
          gradedCount,
          totalCount,
          stageLabel: `已完成 ${gradedCount}/${totalCount} 题批改...`,
        });
      } catch (err) {
        errors[q.id] = err instanceof Error ? err.message : '主观题 AI 批改失败';
      }
    });
  }

  const gradedValues = Object.values(results).sort((a, b) => a.qNum - b.qNum);
  const earnedScore = Math.round(gradedValues.reduce((s, r) => s + r.score, 0) * 100) / 100;
  const maxScore = Math.round(gradedValues.reduce((s, r) => s + r.maxScore, 0) * 100) / 100;
  const correctCount = gradedValues.filter((r) => r.isFullScore).length;
  const wrongCount = gradedValues.length - correctCount;
  const variantSyncedCount = gradedValues.filter((r) => Boolean(r.variantScheduleSync)).length;

  // 3. 可选一步归档 exam_submissions 成绩单（含未迁移 CHECK 约束降级回退 vision_grader）
  let archivedSubmission: SheetGradeBatchSummary['archivedSubmission'] = null;
  let archiveError: string | undefined;

  if (params.autoArchiveSubmission !== false && gradedValues.length > 0) {
    const accuracyPct =
      maxScore > 0 ? Math.round((earnedScore / maxScore) * 10000) / 100 : 0;
    const perQuestionJson = gradedValues.map((r) => ({
      index: r.qNum,
      questionId: r.questionId,
      score: r.score,
      maxScore: r.maxScore,
      isCorrect: r.isFullScore,
      knowledgePoint: r.knowledgePoint,
    }));

    const basePayload = {
      user_id: params.userId,
      exam_id: params.examId,
      subject: String(examRow.subject || '综合'),
      source: 'sheet_grader',
      total_questions: gradedValues.length,
      correct_count: correctCount,
      total_score: earnedScore,
      max_score: maxScore,
      accuracy_pct: accuracyPct,
      duration_seconds: Math.max(0, Math.round(Number(params.durationSeconds) || 0)),
      per_question_json: perQuestionJson,
    };

    try {
      let ins = await admin.from('exam_submissions').insert(basePayload).select('id, total_score, max_score, source').single();
      if (ins.error && (ins.error.code === '23514' || /source/i.test(ins.error.message))) {
        ins = await admin
          .from('exam_submissions')
          .insert({ ...basePayload, source: 'vision_grader' })
          .select('id, total_score, max_score, source')
          .single();
      }
      if (ins.error) {
        archiveError = ins.error.message;
      } else if (ins.data) {
        archivedSubmission = {
          id: String(ins.data.id),
          totalScore: Number(ins.data.total_score) || earnedScore,
          maxScore: Number(ins.data.max_score) || maxScore,
          source: String(ins.data.source || 'sheet_grader'),
        };
      }
    } catch (err) {
      archiveError = err instanceof Error ? err.message : '自动归档成绩单失败';
    }
  }

  return {
    examId: params.examId,
    subject: String(examRow.subject || '综合'),
    totalSubmitted: totalCount,
    gradedCount: gradedValues.length,
    failedCount: Object.keys(errors).length,
    objectiveCount,
    subjectiveCount,
    earnedScore,
    maxScore,
    correctCount,
    wrongCount,
    variantSyncedCount,
    results,
    errors,
    archivedSubmission,
    archiveError,
  };
}
