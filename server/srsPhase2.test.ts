import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSrsContentHash,
  groupChunksIntoBatches,
  normalizeExtractedDraftCards,
  selectChunksWithinBudget,
  type MaterialChunkForExtract,
} from './srsExtractAgent.ts';
import {
  convertLatexToAnkiMathJax,
  formatSrsCardsAsAnkiTsv,
  formatSrsCardsAsCsv,
  formatSrsCardsAsJson,
  parseSrsJsonImportText,
} from '../src/lib/srsExport.ts';
import {
  applyOfflineReviewToCard,
  buildOfflineQueueFromCachedCards,
  chunkPendingReviews,
  mergeServerSyncResultsIntoCache,
} from '../src/lib/srsOfflineStore.ts';
import type { KnowledgeCard } from '../src/types.ts';

function makeCard(overrides: Partial<KnowledgeCard> = {}): KnowledgeCard {
  return {
    id: overrides.id || 'card-1',
    user_id: 'user-1',
    subject: '408',
    sub_module: '操作系统',
    chapter: '进程与线程',
    card_type: 'contrast',
    front: '进程与线程的核心区别是什么？',
    back: '进程是资源分配基本单位，线程是调度基本单位。',
    hint: '从资源与调度两个角度记忆',
    tags: ['高频', 'OS'],
    content_hash: 'hash-1',
    source_type: 'manual',
    source_material_id: null,
    source_chunk_id: null,
    source_wrong_question_id: null,
    source_weak_point_id: null,
    source_excerpt: '',
    card_status: 'active',
    srs_state: 'review',
    learning_step: 0,
    ease_factor: 2.5,
    interval_days: 7,
    reps: 3,
    lapses: 0,
    is_leech: false,
    due_date: '2026-12-30',
    due_at: '2026-12-30T00:00:00.000Z',
    last_reviewed_at: '2026-12-23T00:00:00.000Z',
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-23T00:00:00.000Z',
    ...overrides,
  };
}

// =============================================================================
// 2A：AI 教辅提炼预算截断、分批与去重清洗
// =============================================================================

test('selectChunksWithinBudget enforces both maxChunks (25) and maxChars (35000) hard caps', () => {
  const manyChunks: MaterialChunkForExtract[] = Array.from({ length: 40 }, (_, i) => ({
    id: `c-${i}`,
    chapter: '第1章',
    chunk_index: i,
    content: 'A'.repeat(2000),
  }));

  // 35,000 / 2,000 = 17 chunks max under char budget
  const byChars = selectChunksWithinBudget(manyChunks, 25, 35_000);
  assert.equal(byChars.selected.length, 17);
  assert.equal(byChars.totalChars, 34_000);
  assert.equal(byChars.truncatedCount, 23);

  // Small chunks hit 25 chunk cap first
  const smallChunks: MaterialChunkForExtract[] = Array.from({ length: 30 }, (_, i) => ({
    id: `s-${i}`,
    chapter: '第1章',
    chunk_index: i,
    content: 'B'.repeat(500),
  }));
  const byCount = selectChunksWithinBudget(smallChunks, 25, 35_000);
  assert.equal(byCount.selected.length, 25);
  assert.equal(byCount.truncatedCount, 5);

  // Batching divides cleanly into groups of 4
  const batches = groupChunksIntoBatches(byCount.selected, 4);
  assert.equal(batches.length, 7);
  assert.equal(batches[0].length, 4);
  assert.equal(batches[6].length, 1);
});

test('normalizeExtractedDraftCards deduplicates against existing & intra-batch hashes and enforces draft status', () => {
  const existingHash = computeSrsContentHash('408', '操作系统', '死锁的四个必要条件？');
  const existingHashes = new Set<string>([existingHash]);

  const res = normalizeExtractedDraftCards({
    rawItems: [
      // Duplicate of existing DB card (different whitespace/case)
      { card_type: 'qa', front: '  死锁的四个必要条件？ ', back: '互斥、占有且等待、不可剥夺、循环等待' },
      // Valid formula card
      { card_type: '公式', front: '有效访问时间 EAT（快表命中率 $\\alpha$）', back: '$EAT = \\alpha(t+m) + (1-\\alpha)(t+2m)$', tags: ['存储', '高频'] },
      // Intra-batch duplicate of the valid formula card
      { card_type: 'formula', front: '有效访问时间 EAT（快表命中率 $\\alpha$）', back: '重复内容' },
      // Invalid short card
      { card_type: 'qa', front: 'ab', back: 'x' },
      // Valid cloze card
      { card_type: 'cloze', front: '银行家算法用于死锁【____】', back: '避免（Avoidance）' },
    ],
    userId: 'user-1',
    subject: '408',
    subModule: '操作系统',
    defaultChapter: '第2章 进程管理',
    materialId: 'mat-1',
    chunkId: 'chunk-1',
    fallbackExcerpt: '原文摘录片段',
    existingHashes,
    maxRemaining: 10,
  });

  assert.equal(res.accepted.length, 2);
  assert.equal(res.skippedDuplicates, 2);
  assert.equal(res.skippedInvalid, 1);
  assert.equal(res.accepted[0].card_status, 'draft');
  assert.equal(res.accepted[0].source_type, 'material_ai');
  assert.equal(res.accepted[0].card_type, 'formula');
  assert.equal(res.accepted[0].source_material_id, 'mat-1');
  assert.equal(res.accepted[1].card_type, 'cloze');
});

// =============================================================================
// 2B：导入导出格式（JSON / CSV / Anki MathJax / JSON 解析冲突预览）
// =============================================================================

test('convertLatexToAnkiMathJax converts inline & display math while preserving escaped dollar signs', () => {
  const input = '价格 \\$100，行内公式 $\\alpha + \\beta = 1$ 与块级公式 $$\\int_0^1 x^2 dx = \\frac{1}{3}$$';
  const out = convertLatexToAnkiMathJax(input);
  assert.ok(out.includes('\\$100'));
  assert.ok(out.includes('\\(\\alpha + \\beta = 1\\)'));
  assert.ok(out.includes('\\[\\int_0^1 x^2 dx = \\frac{1}{3}\\]'));
});

test('export formats (JSON, CSV with UTF-8 BOM, Anki TSV) and JSON round-trip import with progress work cleanly', () => {
  const cards = [
    makeCard({
      id: 'c1',
      front: '泰勒展开 $\\sin x$',
      back: '$x - \\frac{x^3}{6} + o(x^3)$\n注意余项阶数',
      interval_days: 21,
      ease_factor: 2.65,
      reps: 5,
    }),
    makeCard({
      id: 'c2',
      subject: '数学一',
      sub_module: '线性代数',
      front: '实对称矩阵,不同特征值对应的特征向量关系？',
      back: '必正交',
      tags: ['线代', '高频'],
    }),
  ];

  // 1. JSON round-trip + progress preservation + intra-file dedup
  const jsonText = formatSrsCardsAsJson(cards);
  const parsed = parseSrsJsonImportText(jsonText, { subject: '408' });
  assert.equal(parsed.cards.length, 2);
  assert.equal(parsed.hasProgressFields, true);
  assert.equal(parsed.cards[0].interval_days, 21);
  assert.equal(parsed.cards[0].ease_factor, 2.65);

  // 2. CSV includes UTF-8 BOM and properly escapes commas/newlines
  const csv = formatSrsCardsAsCsv(cards);
  assert.ok(csv.startsWith('\uFEFFsubject,sub_module,chapter,'));
  assert.ok(csv.includes('"实对称矩阵,不同特征值对应的特征向量关系？"'));

  // 3. Anki TSV outputs 3 tab columns with MathJax conversion & <br> newlines
  const anki = formatSrsCardsAsAnkiTsv(cards, { convertLatex: true });
  const lines = anki.split('\n');
  assert.equal(lines[0], '#separator:tab');
  assert.equal(lines[2], '#tags column:3');
  const firstRowCols = lines[3].split('\t');
  assert.equal(firstRowCols.length, 3);
  assert.ok(firstRowCols[0].includes('\\(\\sin x\\)'));
  assert.ok(firstRowCols[1].includes('<br>'));
});

// =============================================================================
// 2C：离线翻卡评分推进、离线队列构建、50 条分批与服务端覆盖合并
// =============================================================================

test('offline review progression, queue building, 50-item batching, and server truth merge align with SM-2 scheduler', () => {
  const now = new Date('2026-12-30T04:00:00.000Z'); // 2026-12-30 12:00 CST

  const overdueCard = makeCard({
    id: 'c-overdue',
    srs_state: 'review',
    interval_days: 7,
    due_date: '2026-12-28',
    due_at: '2026-12-28T00:00:00.000Z',
  });
  const newCard = makeCard({
    id: 'c-new',
    srs_state: 'new',
    interval_days: 0,
    reps: 0,
    due_date: '2026-12-30',
    due_at: '2026-12-30T00:00:00.000Z',
  });
  const futureCard = makeCard({
    id: 'c-future',
    srs_state: 'review',
    interval_days: 14,
    due_date: '2027-01-10',
    due_at: '2027-01-10T00:00:00.000Z',
  });

  const built = buildOfflineQueueFromCachedCards([overdueCard, newCard, futureCard], {
    now,
    mixMode: 'mix',
  });
  assert.equal(built.cards.length, 2);
  assert.equal(built.counts.due_review, 1);
  assert.equal(built.counts.overdue_review, 1);
  assert.equal(built.counts.total_overdue, 1);
  assert.equal(built.counts.due_new, 1);

  // Offline rating advances card using shared scheduleCard()
  const ratedGood = applyOfflineReviewToCard(newCard, 'good', now);
  assert.equal(ratedGood.srs_state, 'review');
  assert.equal(ratedGood.interval_days, 1);
  assert.equal(ratedGood.reps, 1);
  assert.equal(ratedGood.due_date, '2026-12-31');

  // Batch chunking enforces <= 50 items per sync call
  const dummyItems = Array.from({ length: 125 }, (_, i) => i);
  const chunks = chunkPendingReviews(dummyItems, 50);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, 50);
  assert.equal(chunks[1].length, 50);
  assert.equal(chunks[2].length, 25);

  // Server sync overwrites local cache with server authoritative card row
  const serverAuthoritative = makeCard({ id: 'c-new', interval_days: 3, reps: 2, ease_factor: 2.6 });
  const merged = mergeServerSyncResultsIntoCache([overdueCard, ratedGood], [serverAuthoritative]);
  const updated = merged.find((c) => c.id === 'c-new')!;
  assert.equal(updated.interval_days, 3);
  assert.equal(updated.ease_factor, 2.6);
});
