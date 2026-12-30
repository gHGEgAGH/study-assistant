import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractExpectedObjectiveAnswer,
  gradeObjectiveDeterministically,
  mergeAndAlignSheetPages,
  normalizeObjectiveAnswer,
  normalizeQuestionNumber,
  type ExamQuestionOutline,
  type SheetPageParseResult,
} from './sheetGraderAgent.ts';

const SAMPLE_QUESTIONS: ExamQuestionOutline[] = [
  {
    id: 'q-1',
    q_num: 1,
    q_type: '选择题',
    score_points: 5,
    knowledge_point: '极限计算',
    options_json: ['A. 0', 'B. 1', 'C. 2', 'D. e'],
    answer: 'B',
    analysis: '等价无穷小替换可得结果为 1。',
  },
  {
    id: 'q-2',
    q_num: 2,
    q_type: '选择题',
    score_points: 5,
    knowledge_point: '矩阵秩',
    options_json: ['A. r(A)=1', 'B. r(A)=2', 'C. r(A)=3', 'D. 无法确定'],
    answer: '答案：C',
    analysis: '初等行变换后有 3 个非零行。',
  },
  {
    id: 'q-3',
    q_num: 3,
    q_type: '选择题',
    score_points: 5,
    knowledge_point: 'Cache 映射',
    options_json: ['A. 直接映射', 'B. 全相联', 'C. 组相联', 'D. 随机映射'],
    answer: 'A、C',
    analysis: '支持多选场景顺序无关比对。',
  },
  {
    id: 'q-4',
    q_num: 4,
    q_type: '解答题',
    score_points: 12,
    knowledge_point: '中值定理证明',
    options_json: null,
    answer: '构造辅助函数 F(x)...',
    analysis: '罗尔定理 + 拉格朗日中值定理。',
  },
  {
    id: 'q-5',
    q_num: 5,
    q_type: '解答题',
    score_points: 12,
    knowledge_point: 'PV 同步互斥',
    options_json: null,
    answer: 'semaphore mutex = 1;',
    analysis: '注意先申请资源信号量再申请互斥锁。',
  },
];

test('normalizeQuestionNumber parses varied paper numbering labels and rejects invalid numbers', () => {
  const valid = new Set([1, 2, 3, 4, 5, 15]);
  assert.equal(normalizeQuestionNumber(15, valid), 15);
  assert.equal(normalizeQuestionNumber('15.', valid), 15);
  assert.equal(normalizeQuestionNumber('第 4 题', valid), 4);
  assert.equal(normalizeQuestionNumber('T3', valid), 3);
  assert.equal(normalizeQuestionNumber('续15', valid), 15);
  assert.equal(normalizeQuestionNumber('99.', valid), null);
  assert.equal(normalizeQuestionNumber('(7)', valid), null);
});

test('normalizeObjectiveAnswer extracts canonical single/multi-choice letters and true/false', () => {
  assert.equal(normalizeObjectiveAnswer('B'), 'B');
  assert.equal(normalizeObjectiveAnswer('选 c'), 'C');
  assert.equal(normalizeObjectiveAnswer('答案：D.'), 'D');
  assert.equal(normalizeObjectiveAnswer('C, A、D'), 'ACD');
  assert.equal(normalizeObjectiveAnswer('正确'), 'T');
  assert.equal(normalizeObjectiveAnswer('×'), 'F');
  assert.equal(normalizeObjectiveAnswer('这道题我觉得应该用罗尔中值定理构造辅助函数证明'), '');
});

test('gradeObjectiveDeterministically scores right/wrong at zero LLM cost with analysis feedback', () => {
  const passSingle = gradeObjectiveDeterministically({
    question: SAMPLE_QUESTIONS[0],
    studentAnswer: '选 B',
  });
  assert.equal(passSingle.canGradeDeterministically, true);
  assert.equal(passSingle.isFullScore, true);
  assert.equal(passSingle.score, 5);
  assert.equal(passSingle.normalizedStudent, 'B');

  const passMulti = gradeObjectiveDeterministically({
    question: SAMPLE_QUESTIONS[2],
    studentAnswer: 'C、A',
  });
  assert.equal(passMulti.isFullScore, true);
  assert.equal(passMulti.score, 5);

  const failSingle = gradeObjectiveDeterministically({
    question: SAMPLE_QUESTIONS[1],
    studentAnswer: 'A',
  });
  assert.equal(failSingle.isFullScore, false);
  assert.equal(failSingle.score, 0);
  assert.equal(failSingle.errorReason, '客观题选错');
  assert.ok(failSingle.stepFeedback.includes('标准答案为「C」'));
  assert.ok(failSingle.stepFeedback.includes('初等行变换'));

  // Option body text fallback when reference answer omits letter
  assert.equal(
    extractExpectedObjectiveAnswer({
      answer: '全相联',
      options_json: ['A. 直接映射', 'B. 全相联', 'C. 组相联', 'D. 随机映射'],
    }),
    'B'
  );
});

test('mergeAndAlignSheetPages handles cross-page continuation, low confidence, duplicates, missing, unmatched, and failed pages', () => {
  const pages: SheetPageParseResult[] = [
    {
      pageIndex: 0,
      ok: true,
      pageQuality: 'good',
      pageWarning: '',
      items: [
        {
          raw_label: '1.',
          matched_q_num: 1,
          answer_kind: 'objective',
          recognized_answer: 'B',
          confidence: 0.96,
          has_strikethrough: false,
          region_hint: 'top',
        },
        {
          raw_label: '2.',
          matched_q_num: 2,
          answer_kind: 'objective',
          recognized_answer: 'C',
          confidence: 0.62,
          has_strikethrough: true,
          region_hint: 'top',
          uncertain_note: '疑似涂改过一次',
        },
        {
          raw_label: '4.',
          matched_q_num: 4,
          answer_kind: 'subjective',
          recognized_answer: '令 $F(x)=e^x f(x)$，由题设 $F(0)=F(1)$。',
          confidence: 0.9,
          has_strikethrough: false,
          region_hint: 'bottom',
        },
      ],
    },
    {
      pageIndex: 1,
      ok: true,
      pageQuality: 'good',
      pageWarning: '',
      items: [
        {
          raw_label: '续4',
          matched_q_num: 4,
          continues_previous: true,
          answer_kind: 'subjective',
          recognized_answer: '故由罗尔定理存在 $\\xi \\in (0,1)$ 使 $F\'(\\xi)=0$。',
          confidence: 0.88,
          has_strikethrough: false,
          region_hint: 'top',
        },
        {
          raw_label: '1.',
          matched_q_num: 1,
          answer_kind: 'objective',
          recognized_answer: 'D',
          confidence: 0.85,
          has_strikethrough: false,
          region_hint: 'middle',
        },
        {
          raw_label: '18.',
          matched_q_num: 18,
          answer_kind: 'subjective',
          recognized_answer: '多写了不存在的题号内容',
          confidence: 0.9,
          has_strikethrough: false,
          region_hint: 'bottom',
        },
      ],
    },
    {
      pageIndex: 2,
      ok: false,
      pageQuality: 'blurry',
      pageWarning: '',
      items: [],
      error: '该页请求超时',
    },
  ];

  const merged = mergeAndAlignSheetPages({ pages, questions: SAMPLE_QUESTIONS });

  // Q1: duplicate conflict detected with alternative preserved
  const q1 = merged.alignedItems.find((i) => i.qNum === 1)!;
  assert.equal(q1.alignmentStatus, 'duplicate');
  assert.equal(q1.recognizedAnswer, 'B');
  assert.equal(q1.alternatives.length, 1);
  assert.equal(q1.alternatives[0].recognizedAnswer, 'D');

  // Q2: low confidence + strikethrough flagged for human review
  const q2 = merged.alignedItems.find((i) => i.qNum === 2)!;
  assert.equal(q2.alignmentStatus, 'low_confidence');
  assert.equal(q2.hasStrikethrough, true);

  // Q3 & Q5: missing (unselected by default)
  const q3 = merged.alignedItems.find((i) => i.qNum === 3)!;
  const q5 = merged.alignedItems.find((i) => i.qNum === 5)!;
  assert.equal(q3.alignmentStatus, 'missing');
  assert.equal(q3.selected, false);
  assert.equal(q5.alignmentStatus, 'missing');

  // Q4: cross-page subjective continuation merged cleanly across P1 + P2
  const q4 = merged.alignedItems.find((i) => i.qNum === 4)!;
  assert.equal(q4.alignmentStatus, 'ok');
  assert.deepEqual(q4.pageIndices, [0, 1]);
  assert.ok(q4.recognizedAnswer.includes('F(x)=e^x f(x)'));
  assert.ok(q4.recognizedAnswer.includes('罗尔定理'));

  // Unmatched Q18 preserved in unmatchedItems for manual reassignment
  assert.equal(merged.unmatchedItems.length, 1);
  assert.equal(merged.unmatchedItems[0].rawLabel, '18.');

  // Failed page isolated & counted cleanly
  assert.equal(merged.summary.failedPageCount, 1);
  assert.equal(merged.summary.alignedCount, 3);
  assert.equal(merged.summary.missingCount, 2);
});
