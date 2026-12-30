import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildVariantClientAttemptId,
  classifyVariantGradingOutcome,
  isMissingSourceWrongColumnError,
  isVariantOrReviewExamMode,
  resolveQuestionSourceWrongId,
  resolveVariantPracticeMode,
} from './variantWriteback.ts';

const WQ_1 = '11111111-1111-4111-8111-111111111111';
const WQ_2 = '22222222-2222-4222-8222-222222222222';
const WQ_3 = '33333333-3333-4333-8333-333333333333';

test('classifyVariantGradingOutcome aligns strictly with 80% / 60% reviewScheduler thresholds', () => {
  assert.deepEqual(classifyVariantGradingOutcome(10, 10), {
    ratio: 1,
    rating: 'good',
    isCorrect: true,
  });
  assert.deepEqual(classifyVariantGradingOutcome(8, 10), {
    ratio: 0.8,
    rating: 'good',
    isCorrect: true,
  });
  assert.deepEqual(classifyVariantGradingOutcome(7.9, 10), {
    ratio: 0.79,
    rating: 'hard',
    isCorrect: true,
  });
  assert.deepEqual(classifyVariantGradingOutcome(6, 10), {
    ratio: 0.6,
    rating: 'hard',
    isCorrect: true,
  });
  assert.deepEqual(classifyVariantGradingOutcome(5.9, 10), {
    ratio: 0.59,
    rating: 'again',
    isCorrect: false,
  });
  assert.deepEqual(classifyVariantGradingOutcome(0, 10), {
    ratio: 0,
    rating: 'again',
    isCorrect: false,
  });
  // Clamps score above maxScore and handles invalid maxScore safely
  assert.equal(classifyVariantGradingOutcome(15, 10).rating, 'good');
  assert.equal(classifyVariantGradingOutcome(8, 0).rating, 'good');
});

test('resolveQuestionSourceWrongId binds by 1-based index, single source, or unique knowledge point', () => {
  // 1. Valid 1-based index
  assert.equal(
    resolveQuestionSourceWrongId({
      sourceWrongQuestionIds: [WQ_1, WQ_2, WQ_3],
      sourceWrongIndex: 2,
      knowledgePoint: '任意考点',
    }),
    WQ_2
  );

  // 2. Single source wrong question binds unambiguously without index
  assert.equal(
    resolveQuestionSourceWrongId({
      sourceWrongQuestionIds: [WQ_1],
      sourceWrongIndex: null,
      knowledgePoint: '泰勒展开',
    }),
    WQ_1
  );

  // 3. Multi-source without index matches exact unique knowledgePoint
  assert.equal(
    resolveQuestionSourceWrongId({
      sourceWrongQuestionIds: [WQ_1, WQ_2],
      sourceWrongIndex: 99,
      knowledgePoint: '特征值与特征向量',
      sourceWrongMeta: [
        { id: WQ_1, knowledgePoint: '中值定理' },
        { id: WQ_2, knowledgePoint: '特征值与特征向量' },
      ],
    }),
    WQ_2
  );

  // 4. Multi-source fuzzy match when unique
  assert.equal(
    resolveQuestionSourceWrongId({
      sourceWrongQuestionIds: [WQ_1, WQ_2],
      knowledgePoint: 'PV操作同步互斥',
      sourceWrongMeta: [
        { id: WQ_1, knowledgePoint: 'Cache组相联映射' },
        { id: WQ_2, knowledgePoint: 'PV操作' },
      ],
    }),
    WQ_2
  );

  // 5. Ambiguous multi-source returns null to prevent misattribution
  assert.equal(
    resolveQuestionSourceWrongId({
      sourceWrongQuestionIds: [WQ_1, WQ_2],
      knowledgePoint: '极限计算',
      sourceWrongMeta: [
        { id: WQ_1, knowledgePoint: '极限计算' },
        { id: WQ_2, knowledgePoint: '极限计算' },
      ],
    }),
    null
  );
});

test('isMissingSourceWrongColumnError detects unmigrated columns accurately', () => {
  assert.equal(
    isMissingSourceWrongColumnError({
      code: '42703',
      message: 'column questions.source_wrong_question_id does not exist',
    }),
    true
  );
  assert.equal(
    isMissingSourceWrongColumnError({
      code: 'PGRST204',
      message: "Could not find the 'source_wrong_question_ids' column of 'exams' in the schema cache",
    }),
    true
  );
  assert.equal(
    isMissingSourceWrongColumnError({
      code: '42703',
      message: 'column questions.other_col does not exist',
    }),
    false
  );
  assert.equal(isMissingSourceWrongColumnError(new Error('network timeout')), false);
});

test('isVariantOrReviewExamMode and resolveVariantPracticeMode distinguish modes properly', () => {
  assert.equal(isVariantOrReviewExamMode('错题重练', null, null), true);
  assert.equal(isVariantOrReviewExamMode('单元测验', WQ_1, null), true);
  assert.equal(isVariantOrReviewExamMode('单元测验', null, null), false);
  assert.equal(isVariantOrReviewExamMode('错题回顾', null, [WQ_1]), true);
  assert.equal(isVariantOrReviewExamMode('错题回顾', null, []), false);

  assert.equal(resolveVariantPracticeMode('错题重练', '变式卷'), 'variant');
  assert.equal(
    resolveVariantPracticeMode('错题回顾', '【错题回顾 · 原题重做】数学一 历史错题专项卷'),
    'original'
  );
  assert.equal(
    resolveVariantPracticeMode('错题回顾', '数学一 · 中值定理 错题回顾'),
    'variant'
  );
});

test('buildVariantClientAttemptId is idempotent within 1-minute bucket and distinct across score/time', () => {
  const t1 = 1_767_000_010_000; // same minute bucket
  const t2 = 1_767_000_045_000; // same minute bucket
  const t3 = 1_767_000_070_000; // next minute bucket

  assert.equal(
    buildVariantClientAttemptId(WQ_1, 8.5, 10, t1),
    buildVariantClientAttemptId(WQ_1, 8.5, 10, t2)
  );
  assert.notEqual(
    buildVariantClientAttemptId(WQ_1, 8.5, 10, t1),
    buildVariantClientAttemptId(WQ_1, 8.5, 10, t3)
  );
  assert.notEqual(
    buildVariantClientAttemptId(WQ_1, 8.5, 10, t1),
    buildVariantClientAttemptId(WQ_1, 6.0, 10, t1)
  );
});
