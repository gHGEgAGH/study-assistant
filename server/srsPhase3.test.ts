import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateSrsToday,
  buildAnalyticsAiReportSrsSection,
  buildDailyReviewSrsPromptSection,
  computeSrsAnalyticsOverview,
  computeSrsRetentionWindows,
  computeSrsSessionLogMinutes,
  computeSrsTaskMinutes,
  countSrsCardsDueOnDate,
  formatSrsDailyTaskTitle,
  pickDominantSrsSubject,
} from '../src/lib/srsPhase3.ts';
import { computeDeterministicStudyAnalytics } from './studyAgent.ts';

test('aggregateSrsToday：准确聚合三档评分、总耗时（单条 10 分钟封顶）与顽固卡命中数', () => {
  const empty = aggregateSrsToday([]);
  assert.deepEqual(empty, {
    reviewedCount: 0,
    againCount: 0,
    hardCount: 0,
    goodCount: 0,
    totalDurationMin: 0,
    leechHitCount: 0,
  });

  const leechIds = new Set(['card-leech-1', 'card-leech-2']);
  const summary = aggregateSrsToday(
    [
      { card_id: 'card-1', rating: 'good', duration_ms: 30_000 },
      { card_id: 'card-leech-1', rating: 'again', duration_ms: 90_000 },
      { card_id: 'card-leech-1', rating: 'hard', duration_ms: 60_000 },
      // 异常超长挂机耗时 9999 秒，应钳制在单条 600_000 ms (10 分钟)
      { card_id: 'card-2', rating: 'good', duration_ms: 9_999_000 },
    ],
    leechIds
  );

  assert.equal(summary.reviewedCount, 4);
  assert.equal(summary.againCount, 1);
  assert.equal(summary.hardCount, 1);
  assert.equal(summary.goodCount, 2);
  // (30 + 90 + 60 + 600) 秒 = 780 秒 = 13 分钟
  assert.equal(summary.totalDurationMin, 13);
  assert.equal(summary.leechHitCount, 2);
});

test('computeSrsRetentionWindows：严格按 UTC+8 study_date 窗口统计 7/30 天记忆保持率，零样本返回 null', () => {
  const empty = computeSrsRetentionWindows([], '2026-12-31');
  assert.deepEqual(empty, {
    retention7d: null,
    retention30d: null,
    reviews7d: 0,
    reviews30d: 0,
  });

  const result = computeSrsRetentionWindows(
    [
      // 近 7 天内（2026-12-25 ~ 2026-12-31）：3 次（good, hard, again -> 2/3 = 0.6667）
      { rating: 'good', study_date: '2026-12-31' },
      { rating: 'hard', study_date: '2026-12-28' },
      { rating: 'again', study_date: '2026-12-25' },
      // 仅在近 30 天内（2026-12-02 ~ 2026-12-24）：2 次全 good -> 30 天共 5 次中 4 次通过 = 0.8
      { rating: 'good', study_date: '2026-12-24' },
      { rating: 'good', study_date: '2026-12-02' },
      // 超过 30 天（2026-12-01）与未来日期（2027-01-01）均排除
      { rating: 'again', study_date: '2026-12-01' },
      { rating: 'again', study_date: '2027-01-01' },
    ],
    '2026-12-31'
  );

  assert.equal(result.reviews7d, 3);
  assert.equal(result.retention7d, 0.6667);
  assert.equal(result.reviews30d, 5);
  assert.equal(result.retention30d, 0.8);
});

test('computeSrsAnalyticsOverview：准确统计活跃/成熟/到期/顽固卡、各科占比与顽固卡 Top 5', () => {
  const nowMs = Date.parse('2026-12-31T10:00:00+08:00');
  const overview = computeSrsAnalyticsOverview({
    todayYmd: '2026-12-31',
    nowMs,
    cards: [
      // 活跃成熟卡且今日到期
      {
        id: 'c1',
        subject: '408',
        sub_module: '操作系统',
        chapter: '进程管理',
        front: '什么是死锁的四个必要条件？',
        card_status: 'active',
        srs_state: 'review',
        is_leech: false,
        interval_days: 30,
        reps: 5,
        lapses: 0,
        due_date: '2026-12-31',
        due_at: '2026-12-31T00:00:00+08:00',
      },
      // 活跃新卡（不计入 dueToday，计入 newCount）
      {
        id: 'c2',
        subject: '408',
        sub_module: '数据结构',
        chapter: '树与二叉树',
        front: '红黑树的 5 条性质',
        card_status: 'active',
        srs_state: 'new',
        is_leech: false,
        interval_days: 0,
        reps: 0,
        lapses: 0,
        due_date: '2026-12-31',
        due_at: '2026-12-31T00:00:00+08:00',
      },
      // 6 张顽固卡（应截断为 Top 5 且按 lapses 降序）
      ...Array.from({ length: 6 }, (_, i) => ({
        id: `leech-${i + 1}`,
        subject: i % 2 === 0 ? '数学一' : '408',
        sub_module: '核心考点',
        chapter: `第 ${i + 1} 章`,
        front: `顽固卡题干 ${i + 1}`,
        card_status: 'active',
        srs_state: 'relearning',
        is_leech: true,
        interval_days: 2,
        reps: 4 + i,
        lapses: 6 + i,
        due_date: '2026-12-31',
        due_at: '2026-12-31T09:00:00+08:00',
      })),
      // 草稿与归档卡应完全忽略
      {
        id: 'draft-1',
        subject: '数学一',
        card_status: 'draft',
        srs_state: 'new',
        is_leech: true,
        interval_days: 30,
        due_date: '2026-12-31',
      },
      {
        id: 'arch-1',
        subject: '数学一',
        card_status: 'archived',
        srs_state: 'review',
        is_leech: true,
        interval_days: 40,
        due_date: '2026-12-30',
      },
    ],
    reviews30d: [
      { rating: 'good', study_date: '2026-12-31' },
      { rating: 'good', study_date: '2026-12-30' },
      { rating: 'hard', study_date: '2026-12-29' },
      { rating: 'again', study_date: '2026-12-28' },
    ],
  });

  assert.equal(overview.totalActive, 8);
  assert.equal(overview.matureCount, 1);
  assert.equal(overview.newCount, 1);
  assert.equal(overview.dueToday, 7); // c1 + 6 relearning due
  assert.equal(overview.leechCount, 6);
  assert.equal(overview.retention7d, 0.75);
  assert.equal(overview.retention30d, 0.75);
  assert.equal(overview.reviews7d, 4);
  assert.equal(overview.topLeeches.length, 5);
  assert.equal(overview.topLeeches[0].id, 'leech-6');
  assert.equal(overview.topLeeches[0].lapses, 11);
  assert.equal(overview.topLeeches[4].id, 'leech-2');

  const cs408 = overview.bySubject.find((s) => s.subject === '408');
  assert.ok(cs408);
  assert.equal(cs408.active, 5);
  assert.equal(cs408.mature, 1);
  assert.equal(cs408.maturePct, 20);
});

test('computeSrsTaskMinutes & formatSrsDailyTaskTitle：严格执行 clamp(10, 45, round(张数 * 0.8))', () => {
  assert.equal(computeSrsTaskMinutes(0), 10);
  assert.equal(computeSrsTaskMinutes(-5), 10);
  assert.equal(computeSrsTaskMinutes(5), 10);
  assert.equal(computeSrsTaskMinutes(12), 10);
  assert.equal(computeSrsTaskMinutes(20), 16);
  assert.equal(computeSrsTaskMinutes(40), 32);
  assert.equal(computeSrsTaskMinutes(56), 45);
  assert.equal(computeSrsTaskMinutes(120), 45);
  assert.equal(computeSrsTaskMinutes(Number.NaN), 10);

  assert.equal(formatSrsDailyTaskTitle(25), '知识点翻卡复习（约 25 张）');
  assert.equal(formatSrsDailyTaskTitle(0), '知识点翻卡复习（约 0 张）');
});

test('countSrsCardsDueOnDate / pickDominantSrsSubject / computeSrsSessionLogMinutes 边界校验', () => {
  const dueTomorrow = countSrsCardsDueOnDate(
    [
      { card_status: 'active', srs_state: 'review', due_date: '2026-12-31' },
      { card_status: 'active', srs_state: 'review', due_date: '2027-01-01' },
      { card_status: 'active', srs_state: 'review', due_date: '2027-01-02' },
      { card_status: 'active', srs_state: 'new', due_date: '2026-12-31' },
      { card_status: 'suspended', srs_state: 'review', due_date: '2026-12-31' },
    ],
    '2027-01-01'
  );
  assert.equal(dueTomorrow, 2);

  assert.equal(
    pickDominantSrsSubject({ 数学一: 3, '408': 7, 英语一: 2 }, '综合备考'),
    '408'
  );
  assert.equal(pickDominantSrsSubject({}, '数学一'), '数学一');

  assert.equal(computeSrsSessionLogMinutes(30_000), 1);
  assert.equal(computeSrsSessionLogMinutes(95_000), 2);
  assert.equal(computeSrsSessionLogMinutes(600_000), 10);
  assert.equal(computeSrsSessionLogMinutes(999 * 60_000), 720);
});

test('Prompt 注入纯函数：每日复盘与学习分析 AI 报告均准确注入 SRS 统计与降级文案', () => {
  const dailyPrompt = buildDailyReviewSrsPromptSection(
    {
      reviewedCount: 20,
      againCount: 3,
      hardCount: 5,
      goodCount: 12,
      totalDurationMin: 14.5,
      leechHitCount: 2,
    },
    30
  );
  assert.match(dailyPrompt, /翻卡 20 次/);
  assert.match(dailyPrompt, /非遗忘率 85%/);
  assert.match(dailyPrompt, /命中顽固卡 2 次/);
  assert.match(dailyPrompt, /明日到期记忆卡约 30 张/);
  assert.match(dailyPrompt, /建议约 24 分钟/);
  assert.match(dailyPrompt, /知识点翻卡复习（约 30 张）/);

  const emptyDailyPrompt = buildDailyReviewSrsPromptSection(null, 0);
  assert.match(emptyDailyPrompt, /暂无翻卡记录/);

  const analyticsPrompt = buildAnalyticsAiReportSrsSection({
    totalActive: 50,
    matureCount: 15,
    newCount: 10,
    dueToday: 12,
    leechCount: 3,
    retention7d: 0.865,
    retention30d: 0.812,
    reviews7d: 45,
    reviews30d: 160,
    bySubject: [
      {
        subject: '408',
        active: 30,
        mature: 10,
        maturePct: 33.3,
        due: 8,
        leech: 2,
        newCount: 5,
      },
    ],
    topLeeches: [],
  });
  assert.match(analyticsPrompt, /活跃卡 50 张/);
  assert.match(analyticsPrompt, /7天 86.5%/);
  assert.match(analyticsPrompt, /30天 81.2%/);
  assert.match(analyticsPrompt, /做题输出 \+ 知识点记忆保持率/);

  const nullAnalyticsPrompt = buildAnalyticsAiReportSrsSection(null);
  assert.match(nullAnalyticsPrompt, /请勿编造记忆保持率数字/);
});

test('computeDeterministicStudyAnalytics：向后兼容并正确透传可选 srsOverview', () => {
  const withoutSrs = computeDeterministicStudyAnalytics({
    today: '2026-12-31',
    days: 14,
    sessions: [],
    schedules: [],
    attempts: [],
    tasks: [],
    dailyReviews: [],
    wrongQuestions: [],
    weakPoints: [],
  });
  assert.equal(withoutSrs.srsOverview, null);

  const mockOverview = computeSrsAnalyticsOverview({
    todayYmd: '2026-12-31',
    cards: [],
    reviews30d: [],
  });
  const withSrs = computeDeterministicStudyAnalytics({
    today: '2026-12-31',
    days: 14,
    sessions: [],
    schedules: [],
    attempts: [],
    tasks: [],
    dailyReviews: [],
    wrongQuestions: [],
    weakPoints: [],
    srsOverview: mockOverview,
  });
  assert.deepEqual(withSrs.srsOverview, mockOverview);
});
