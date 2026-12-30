import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildGlobalSearchResponse,
  buildPostgrestOrIlike,
  escapeIlikePattern,
  extractSearchSnippet,
  formatPostgrestIlikeValue,
  normalizeSearchQuery,
  truncateSearchTitle,
} from './searchRoutes.ts';
import {
  buildClicheCorpusCardPayload,
  buildGrammarCorpusCardPayload,
  buildRewriteCorpusCardPayload,
  computeEssayTrendStats,
} from '../src/lib/essayAnalytics.ts';
import {
  computeRemainingEffectiveHours,
  escapeIcsText,
  foldIcsLine,
  generateStudyReminderIcs,
  getExamPrepStage,
} from '../src/lib/examCountdown.ts';
import {
  addPoliticsSubject,
  createPoliticsSubjectConfig,
  getDefaultSubjectConfigs,
  sanitizeSubjectConfigs,
} from '../src/lib/subjects.ts';
import type { EssayGradingRecord } from '../src/types.ts';

// -----------------------------------------------------------------------------
// 1. GAP-12: Global Search Helpers
// -----------------------------------------------------------------------------
test('GAP-12 normalizeSearchQuery & ILIKE escaping handle blanks, length cap, wildcards, and PostgREST delimiters', () => {
  assert.equal(normalizeSearchQuery('').ok, false);
  assert.equal(normalizeSearchQuery('   \n\t ').ok, false);
  assert.equal(normalizeSearchQuery(null).ok, false);

  const okShort = normalizeSearchQuery('  拉格朗日   中值定理  ');
  assert.equal(okShort.ok, true);
  if (okShort.ok) assert.equal(okShort.query, '拉格朗日 中值定理');

  const longInput = 'A'.repeat(90);
  const okLong = normalizeSearchQuery(longInput);
  assert.equal(okLong.ok, true);
  if (okLong.ok) assert.equal(okLong.query.length, 60);

  assert.equal(escapeIlikePattern('100%_a\\b'), '100\\%\\_a\\\\b');
  assert.equal(formatPostgrestIlikeValue('100%_x'), '%100\\%\\_x%');
  assert.equal(formatPostgrestIlikeValue('a,b(1)'), '"%a,b(1)%"');

  const orExpr = buildPostgrestOrIlike(['front', 'back'], '50%_test');
  assert.equal(orExpr, 'front.ilike.%50\\%\\_test%,back.ilike.%50\\%\\_test%');
});

test('GAP-12 extractSearchSnippet, truncateSearchTitle & buildGlobalSearchResponse center matches, dedup, and cap per category', () => {
  const longText = `${'前置无关内容'.repeat(20)}核心考点：贝叶斯公式与条件概率推导${'后续展开说明'.repeat(20)}`;
  const snippet = extractSearchSnippet(longText, '贝叶斯公式', 60);
  assert.ok(snippet.includes('贝叶斯公式'));
  assert.ok(snippet.startsWith('…'));
  assert.ok(snippet.endsWith('…'));

  const shortTitle = truncateSearchTitle('  短标题  ', 20);
  assert.equal(shortTitle, '短标题');
  const cappedTitle = truncateSearchTitle('一二三四五六七八九十', 6);
  assert.equal(cappedTitle.length, 6);
  assert.ok(cappedTitle.endsWith('…'));

  // 7 items with 1 duplicate id -> should dedup & cap to 5
  const rawCards = Array.from({ length: 7 }, (_, i) => ({
    id: i === 1 ? 'card-0' : `card-${i}`,
    type: 'knowledge_card' as const,
    title: `记忆卡 ${i}`,
    snippet: `内容 ${i} 包含特征值分解`,
    subject: '数学一',
  }));

  const resp = buildGlobalSearchResponse({
    query: '特征值',
    subject: '数学一',
    groups: {
      knowledge_card: rawCards,
      weak_point: [
        {
          id: 'wp-1',
          type: 'weak_point',
          title: '特征值与特征向量',
          snippet: '常考对角化条件',
          subject: '数学一',
        },
      ],
    },
  });

  assert.equal(resp.groups.knowledge_card.length, 5);
  assert.equal(resp.groups.weak_point.length, 1);
  assert.equal(resp.groups.material_chunk.length, 0);
  assert.equal(resp.total, 6);
  assert.equal(resp.items[0].id, 'wp-1'); // weak_point ordered ahead of knowledge_card
});

// -----------------------------------------------------------------------------
// 2. GAP-13: Essay Trends, 4-Dimension Averages, Top 5 Issues & SRS Corpus Cards
// -----------------------------------------------------------------------------
test('GAP-13 computeEssayTrendStats splits small/large series, averages 4 dimensions, and ranks Top 5 cliches/issues', () => {
  const makeEssay = (partial: Partial<EssayGradingRecord>): EssayGradingRecord => ({
    id: partial.id || 'e-1',
    essay_type: partial.essay_type || 'large',
    english_variant: partial.english_variant || '英语一',
    prompt_title: partial.prompt_title || 'Test Prompt',
    essay_text: partial.essay_text || 'Sample essay text...',
    score: partial.score ?? 14,
    max_score: partial.max_score ?? 20,
    tier_label: partial.tier_label || '第二档',
    sub_scores_json: partial.sub_scores_json || {
      content: { score: 4, max: 5, comment: '' },
      language: { score: 3, max: 5, comment: '' },
      coherence: { score: 4, max: 5, comment: '' },
      format_and_prompt: { score: 3, max: 5, comment: '' },
    },
    cliche_warnings_json: partial.cliche_warnings_json || [],
    sentence_deductions_json: partial.sentence_deductions_json || [],
    grammar_fixes_json: partial.grammar_fixes_json || [],
    polished_rewrite: partial.polished_rewrite || 'Polished version.',
    overall_feedback: partial.overall_feedback || 'Good effort.',
    used_provider: 'test',
    created_at: partial.created_at || '2026-10-01T10:00:00Z',
  });

  const history: EssayGradingRecord[] = [
    makeEssay({
      id: 'large-2',
      essay_type: 'large',
      score: 16,
      max_score: 20,
      created_at: '2026-10-15T10:00:00Z',
      sub_scores_json: {
        content: { score: 5, max: 5, comment: '' },
        language: { score: 4, max: 5, comment: '' },
        coherence: { score: 4, max: 5, comment: '' },
        format_and_prompt: { score: 3, max: 5, comment: '' },
      },
      cliche_warnings_json: [
        { phrase: 'with the rapid development of', risk_level: 'high', reason: '高频套话', upgrade_suggestion: 'As digital tools evolve' },
        { phrase: 'every coin has two sides', risk_level: 'medium', reason: '陈词滥调', upgrade_suggestion: 'This trend brings dual impacts' },
      ],
      grammar_fixes_json: [
        { original: 'He go', corrected: 'He goes', category: '主谓一致', note: '' },
        { original: 'very big', corrected: 'substantial', category: '词汇单调', note: '' },
      ],
      sentence_deductions_json: [
        { sentence: 'A.', issue_type: '主谓一致', deduction: '-0.5', correction: 'B.', explanation: '' },
      ],
    }),
    makeEssay({
      id: 'large-1',
      essay_type: 'large',
      score: 12,
      max_score: 20,
      created_at: '2026-10-01T10:00:00Z',
      sub_scores_json: {
        content: { score: 3, max: 5, comment: '' },
        language: { score: 3, max: 5, comment: '' },
        coherence: { score: 3, max: 5, comment: '' },
        format_and_prompt: { score: 3, max: 5, comment: '' },
      },
      cliche_warnings_json: [
        { phrase: 'With the rapid development of!', risk_level: 'high', reason: '高频套话', upgrade_suggestion: 'Amid rapid urbanization' },
        { phrase: 'as we all know', risk_level: 'high', reason: '空洞开头', upgrade_suggestion: 'Recent surveys indicate' },
        { phrase: 'last but not least', risk_level: 'medium', reason: '模板连接词', upgrade_suggestion: 'Equally vital is' },
        { phrase: 'in a word', risk_level: 'medium', reason: '生硬收尾', upgrade_suggestion: 'Taken together' },
        { phrase: 'plays an important role', risk_level: 'medium', reason: '泛用表达', upgrade_suggestion: 'serves as a catalyst' },
        { phrase: 'from my perspective', risk_level: 'medium', reason: '套路表达', upgrade_suggestion: 'I contend that' },
      ],
      grammar_fixes_json: [
        { original: 'is depend on', corrected: 'depends on', category: '动词搭配', note: '' },
        { original: 'in nowadays', corrected: 'nowadays', category: '介词冗余', note: '' },
        { original: 'more better', corrected: 'far better', category: '比较级错误', note: '' },
        { original: 'although...but', corrected: 'although...', category: '连词冗余', note: '' },
        { original: 'a advice', corrected: 'a piece of advice', category: '可数名词', note: '' },
      ],
    }),
    makeEssay({
      id: 'small-1',
      essay_type: 'small',
      score: 8,
      max_score: 10,
      created_at: '2026-10-08T10:00:00Z',
      sub_scores_json: {
        content: { score: 2, max: 2.5, comment: '' },
        language: { score: 2, max: 2.5, comment: '' },
        coherence: { score: 2, max: 2.5, comment: '' },
        format_and_prompt: { score: 2, max: 2.5, comment: '' },
      },
    }),
  ];

  const stats = computeEssayTrendStats(history);
  assert.equal(stats.totalCount, 3);
  assert.equal(stats.smallSeries.length, 1);
  assert.equal(stats.largeSeries.length, 2);
  // Chronological order check
  assert.equal(stats.largeSeries[0].id, 'large-1');
  assert.equal(stats.largeSeries[1].id, 'large-2');

  // Four-dimension average percentages:
  // content: (3/5=60% + 2/2.5=80% + 5/5=100%) / 3 = 80%
  const contentDim = stats.dimensionAverages.find((d) => d.key === 'content');
  assert.ok(contentDim);
  assert.equal(contentDim.avgPct, 80);
  assert.equal(contentDim.sampleCount, 3);

  // Top 5 cliches: case/punctuation-insensitive merge for "with the rapid development of" -> count 2
  assert.equal(stats.topCliches.length, 5);
  assert.equal(stats.topCliches[0].count, 2);
  assert.equal(stats.topCliches[0].highRiskCount, 2);

  // Top 5 grammar/deduction issues: "主谓一致" merged across grammar_fixes & sentence_deductions -> count 2
  assert.equal(stats.topGrammarIssues.length, 5);
  assert.equal(stats.topGrammarIssues[0].label, '主谓一致');
  assert.equal(stats.topGrammarIssues[0].count, 2);
});

test('GAP-13 SRS corpus card payload builders produce valid POST /api/srs/cards structures', () => {
  const clicheCard = buildClicheCorpusCardPayload(
    {
      phrase: 'with the rapid development of',
      risk_level: 'high',
      reason: '高频滥用套话',
      upgrade_suggestion: 'Amid the swift evolution of digital platforms',
    },
    '英语一'
  );
  assert.equal(clicheCard.subject, '英语一');
  assert.equal(clicheCard.sub_module, '考研写作');
  assert.equal(clicheCard.card_type, 'contrast');
  assert.ok(clicheCard.front.includes('with the rapid development of'));
  assert.ok(clicheCard.back.includes('Amid the swift evolution'));

  const grammarCard = buildGrammarCorpusCardPayload(
    {
      original: 'is depend on',
      corrected: 'depends on',
      category: '动词搭配',
      note: 'depend 为不及物动词',
    },
    '英语二'
  );
  assert.equal(grammarCard.subject, '英语二');
  assert.equal(grammarCard.sub_module, '考研写作');
  assert.equal(grammarCard.card_type, 'contrast');

  const rewriteCard = buildRewriteCorpusCardPayload({
    essay_type: 'large',
    english_variant: '英语一',
    prompt_title: '青年登山与探索',
    polished_rewrite: 'As vividly depicted in the cartoon...',
    max_score: 20,
  });
  assert.equal(rewriteCard.subject, '英语一');
  assert.equal(rewriteCard.sub_module, '考研写作');
  assert.equal(rewriteCard.card_type, 'qa');
  assert.ok(rewriteCard.front.includes('青年登山与探索'));
  assert.equal(rewriteCard.back, 'As vividly depicted in the cartoon...');
});

// -----------------------------------------------------------------------------
// 3. GAP-14: Countdown Stage, Remaining Hours & RFC 5545 .ics Generation
// -----------------------------------------------------------------------------
test('GAP-14 getExamPrepStage & computeRemainingEffectiveHours enforce exact boundary thresholds', () => {
  assert.equal(getExamPrepStage(211).label, '基础筑基');
  assert.equal(getExamPrepStage(210).label, '强化刷题');
  assert.equal(getExamPrepStage(121).label, '强化刷题');
  assert.equal(getExamPrepStage(120).label, '真题二刷');
  assert.equal(getExamPrepStage(46).label, '真题二刷');
  assert.equal(getExamPrepStage(45).label, '冲刺模考');
  assert.equal(getExamPrepStage(0).label, '冲刺模考');
  assert.equal(getExamPrepStage(-1).label, '初试已过');

  // 70 days = 10 weeks; 1800 min/week = 30 h/week -> 300 hours
  assert.equal(computeRemainingEffectiveHours(70, 1800), 300);
  // 100 days * (2400 / 60 = 40 h/week) / 7 = 571.43 -> 571
  assert.equal(computeRemainingEffectiveHours(100, 2400), 571);
  assert.equal(computeRemainingEffectiveHours(0, 1800), 0);
  assert.equal(computeRemainingEffectiveHours(-5, 1800), 0);
  assert.equal(computeRemainingEffectiveHours(100, 0), 0);
});

test('GAP-14 generateStudyReminderIcs outputs RFC 5545 compliant CRLF .ics with VTIMEZONE, RRULE, and 75-octet folding', () => {
  assert.equal(escapeIcsText('a\\b;c,d\ne'), 'a\\\\b\\;c\\,d\\ne');

  const folded = foldIcsLine(`SUMMARY:${'考研冲刺复盘提醒'.repeat(8)}`, 75);
  const foldedLines = folded.split('\r\n');
  assert.ok(foldedLines.length >= 2);
  for (let i = 0; i < foldedLines.length; i += 1) {
    const byteLen = Buffer.byteLength(foldedLines[i], 'utf8');
    assert.ok(byteLen <= 75, `Line ${i} exceeded 75 octets: ${byteLen}`);
    if (i > 0) {
      assert.ok(foldedLines[i].startsWith(' '), 'Continuation line must start with a single space');
    }
  }

  const ics = generateStudyReminderIcs({
    targetDate: '2027-12-25',
    startDate: '2026-12-31',
    reminderHour: 21,
    reminderMinute: 0,
    durationMinutes: 30,
    stageLabel: '基础筑基',
    now: new Date('2026-12-31T01:00:00Z'),
  });

  // Strict CRLF line endings everywhere (no bare LF)
  assert.ok(ics.endsWith('\r\n'));
  assert.equal(ics.replace(/\r\n/g, '').includes('\n'), false);

  const lines = ics.split('\r\n').slice(0, -1);
  for (const line of lines) {
    assert.ok(
      Buffer.byteLength(line, 'utf8') <= 75,
      `ICS line exceeded 75 octets: ${line}`
    );
  }

  // Unfold per RFC 5545 to assert logical properties
  const unfolded = ics.replace(/\r\n /g, '');
  assert.ok(unfolded.includes('BEGIN:VCALENDAR\r\n'));
  assert.ok(unfolded.includes('VERSION:2.0\r\n'));
  assert.ok(unfolded.includes('BEGIN:VTIMEZONE\r\n'));
  assert.ok(unfolded.includes('TZID:Asia/Shanghai\r\n'));
  assert.ok(unfolded.includes('TZOFFSETTO:+0800\r\n'));
  assert.ok(unfolded.includes('UID:stepwise-daily-review-20271225-2100@stepwise.local\r\n'));
  assert.ok(unfolded.includes('DTSTAMP:20261231T010000Z\r\n'));
  assert.ok(unfolded.includes('DTSTART;TZID=Asia/Shanghai:20261231T210000\r\n'));
  assert.ok(unfolded.includes('DTEND;TZID=Asia/Shanghai:20261231T213000\r\n'));
  assert.ok(unfolded.includes('RRULE:FREQ=DAILY;UNTIL=20271225T155959Z\r\n'));
  assert.ok(unfolded.includes('BEGIN:VALARM\r\n'));
  assert.ok(unfolded.includes('END:VCALENDAR\r\n'));
});

// -----------------------------------------------------------------------------
// 4. GAP-11 (D1): One-Click Politics Subject Config
// -----------------------------------------------------------------------------
test('GAP-11 addPoliticsSubject appends valid Politics SubjectConfig, reactivates when disabled, and is idempotent', () => {
  const base = getDefaultSubjectConfigs();
  const first = addPoliticsSubject(base);
  assert.equal(first.status, 'added');
  assert.equal(first.subjects.length, base.length + 1);

  const politics = first.subjects.find((s) => s.name === '政治');
  assert.ok(politics);
  assert.equal(politics.enabled, true);
  assert.ok(politics.subModules.includes('马原'));
  assert.ok(politics.subModules.includes('史纲'));
  assert.ok(Array.isArray(politics.customQuestionSpecs) && politics.customQuestionSpecs.length >= 2);

  // Sanitization roundtrip preserves all fields
  const sanitized = sanitizeSubjectConfigs(first.subjects);
  const sanitizedPolitics = sanitized.find((s) => s.name === '政治');
  assert.ok(sanitizedPolitics);
  assert.deepEqual(sanitizedPolitics.subModules, createPoliticsSubjectConfig().subModules);

  // Second call when enabled is idempotent
  const second = addPoliticsSubject(first.subjects);
  assert.equal(second.status, 'already_enabled');
  assert.equal(second.subjects.length, first.subjects.length);

  // Disabled politics gets reactivated instead of duplicated
  const disabledList = first.subjects.map((s) =>
    s.name === '政治' ? { ...s, enabled: false } : s
  );
  const third = addPoliticsSubject(disabledList);
  assert.equal(third.status, 'reactivated');
  assert.equal(third.subjects.length, first.subjects.length);
  assert.equal(third.subjects.find((s) => s.name === '政治')?.enabled, true);
});
