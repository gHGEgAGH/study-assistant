import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SRS_DEFAULT_EASE,
  SRS_MAX_EASE,
  SRS_MAX_INTERVAL_DAYS,
  SRS_MIN_EASE,
  addDaysCst,
  cstMidnightIso,
  diffDaysCst,
  estimateCardRetention,
  estimateRetention,
  formatIntervalLabel,
  previewAllRatings,
  scheduleCard,
  ymdCst,
  type SrsCardScheduleInput,
} from '../src/lib/srsScheduler.ts';

function makeNewCard(overrides: Partial<SrsCardScheduleInput> = {}): SrsCardScheduleInput {
  return {
    srs_state: 'new',
    learning_step: 0,
    ease_factor: SRS_DEFAULT_EASE,
    interval_days: 0,
    reps: 0,
    lapses: 0,
    due_at: '2026-12-25T00:00:00.000+08:00',
    last_reviewed_at: null,
    is_leech: false,
    ...overrides,
  };
}

test('新卡三档评分：again(+10min) / hard(+12h) / good(毕业进入review 1天)', () => {
  const now = new Date('2026-12-25T02:00:00.000Z'); // 北京时间 2026-12-25 10:00
  const card = makeNewCard();

  // 1. again -> learning, +10 分钟，不扣 ease、不计 lapses
  const rAgain = scheduleCard(card, 'again', now);
  assert.equal(rAgain.next.srs_state, 'learning');
  assert.equal(rAgain.next.learning_step, 0);
  assert.equal(rAgain.next.interval_days, 0);
  assert.equal(rAgain.next.reps, 0);
  assert.equal(rAgain.next.lapses, 0);
  assert.equal(rAgain.next.ease_factor, 2.5);
  assert.equal(rAgain.next.due_at, '2026-12-25T02:10:00.000Z');
  assert.equal(rAgain.next.due_date, '2026-12-25');
  assert.equal(rAgain.review.prev_state, 'new');
  assert.equal(rAgain.review.next_state, 'learning');
  assert.equal(rAgain.review.study_date, '2026-12-25');

  // 2. hard -> learning, +12 小时，interval_days = 1
  const rHard = scheduleCard(card, 'hard', now);
  assert.equal(rHard.next.srs_state, 'learning');
  assert.equal(rHard.next.learning_step, 0);
  assert.equal(rHard.next.interval_days, 1);
  assert.equal(rHard.next.ease_factor, 2.5);
  assert.equal(rHard.next.due_at, '2026-12-25T14:00:00.000Z'); // 北京时间 22:00
  assert.equal(rHard.next.due_date, '2026-12-25');

  // 3. good -> 直接毕业进入 review，reps = 1，次日巩固 (1 天)
  const rGood = scheduleCard(card, 'good', now);
  assert.equal(rGood.next.srs_state, 'review');
  assert.equal(rGood.next.reps, 1);
  assert.equal(rGood.next.interval_days, 1);
  assert.equal(rGood.next.ease_factor, 2.5);
  assert.equal(rGood.next.due_date, '2026-12-26');
  assert.equal(rGood.next.due_at, cstMidnightIso('2026-12-26'));
  assert.equal(rGood.review.next_interval_days, 1);
});

test('学习期 (learning) 流转与毕业：again 回流 / hard 延迟 / good 毕业进入 review 1天', () => {
  const t0 = new Date('2026-12-25T02:00:00.000Z');
  const learningCard = scheduleCard(makeNewCard(), 'again', t0).next;
  assert.equal(learningCard.srs_state, 'learning');

  const t1 = new Date('2026-12-25T02:15:00.000Z'); // 15 分钟后回流
  // 再次 again：仍在 learning +10min，lapses 仍为 0
  const stillLearning = scheduleCard(learningCard, 'again', t1);
  assert.equal(stillLearning.next.srs_state, 'learning');
  assert.equal(stillLearning.next.lapses, 0);
  assert.equal(stillLearning.next.due_at, '2026-12-25T02:25:00.000Z');

  // 学习期选 hard：+12 小时，若跨越北京时间午夜则 due_date 自动归次日
  const lateEvening = new Date('2026-12-25T12:00:00.000Z'); // 北京时间 20:00
  const learningHard = scheduleCard(learningCard, 'hard', lateEvening);
  assert.equal(learningHard.next.srs_state, 'learning');
  assert.equal(learningHard.next.interval_days, 1);
  assert.equal(learningHard.next.due_at, '2026-12-26T00:00:00.000Z'); // 北京时间次日 08:00
  assert.equal(learningHard.next.due_date, '2026-12-26');

  // 学习期选 good：毕业进入 review，间隔 1 天，reps = 1
  const graduated = scheduleCard(learningCard, 'good', t1);
  assert.equal(graduated.next.srs_state, 'review');
  assert.equal(graduated.next.reps, 1);
  assert.equal(graduated.next.interval_days, 1);
  assert.equal(graduated.next.due_date, '2026-12-26');
});

test('复习期 (review) good 连续推进阶梯：1 -> 3 -> 8 -> 21 -> ... 并封顶 180 天与 ease 上限 2.80', () => {
  // 第 1 次：新卡 good -> interval = 1, reps = 1, ease = 2.50, due = 12-26
  const d0 = new Date('2026-12-25T02:00:00.000Z');
  const s1 = scheduleCard(makeNewCard(), 'good', d0).next;
  assert.equal(s1.srs_state, 'review');
  assert.equal(s1.reps, 1);
  assert.equal(s1.interval_days, 1);
  assert.equal(s1.ease_factor, 2.5);
  assert.equal(s1.due_date, '2026-12-26');

  // 第 2 次（12-26）：review good -> reps = 2, interval = 3, ease = 2.55, due = 12-29
  const d1 = new Date('2026-12-26T02:00:00.000Z');
  const s2 = scheduleCard(s1, 'good', d1).next;
  assert.equal(s2.reps, 2);
  assert.equal(s2.interval_days, 3);
  assert.equal(s2.ease_factor, 2.55);
  assert.equal(s2.due_date, '2026-12-29');

  // 第 3 次（12-29，间隔 3 天）：reps = 3, ease = 2.60, interval = round(3 * 2.60) = 8
  const d2 = new Date('2026-12-29T02:00:00.000Z');
  const s3 = scheduleCard(s2, 'good', d2).next;
  assert.equal(s3.reps, 3);
  assert.equal(s3.ease_factor, 2.6);
  assert.equal(s3.interval_days, 8);
  assert.equal(s3.due_date, '2027-01-06');

  // 第 4 次（2027-01-06，间隔 8 天）：reps = 4, ease = 2.65, interval = round(8 * 2.65) = 21
  const d3 = new Date('2027-01-06T02:00:00.000Z');
  const s4 = scheduleCard(s3, 'good', d3).next;
  assert.equal(s4.reps, 4);
  assert.equal(s4.ease_factor, 2.65);
  assert.equal(s4.interval_days, 21);

  // 继续按期推进直至触发 180 天与 ease 2.80 上限，且满 180 天后再次 good 仍稳守 180 天
  let cur: SrsCardScheduleInput = s4;
  let curDate = new Date('2027-01-06T02:00:00.000Z');
  for (let i = 0; i < 6; i += 1) {
    const nextYmd = addDaysCst(curDate, cur.interval_days);
    curDate = new Date(`${nextYmd}T10:00:00.000+08:00`);
    cur = scheduleCard(cur, 'good', curDate).next;
    assert.ok(cur.interval_days <= SRS_MAX_INTERVAL_DAYS);
    assert.ok(cur.ease_factor <= SRS_MAX_EASE);
  }
  assert.equal(cur.interval_days, SRS_MAX_INTERVAL_DAYS);
  assert.equal(cur.ease_factor, SRS_MAX_EASE);
});

test('复习期 (review) again 降级重学：relearning +10min、lapses+1、interval*0.25、ease 钳制下限 1.50', () => {
  const now = new Date('2026-12-25T04:00:00.000Z'); // 北京时间 12:00
  const reviewCard: SrsCardScheduleInput = {
    srs_state: 'review',
    learning_step: 0,
    ease_factor: 1.6,
    interval_days: 20,
    reps: 5,
    lapses: 2,
    due_at: '2026-12-25T00:00:00.000+08:00',
    last_reviewed_at: '2026-12-05T04:00:00.000Z',
  };

  const res = scheduleCard(reviewCard, 'again', now);
  assert.equal(res.next.srs_state, 'relearning');
  assert.equal(res.next.learning_step, 0);
  assert.equal(res.next.lapses, 3);
  assert.equal(res.next.reps, 0);
  // 1.60 - 0.20 = 1.40 -> 严格钳制在应用层下限 1.50
  assert.equal(res.next.ease_factor, SRS_MIN_EASE);
  // 20 * 0.25 = 5 天作为重学通过后的恢复起点
  assert.equal(res.next.interval_days, 5);
  assert.equal(res.next.due_at, '2026-12-25T04:10:00.000Z');
  assert.equal(res.review.elapsed_days, 20);
  assert.equal(res.review.prev_ease, 1.6);
  assert.equal(res.review.next_ease, 1.5);

  // 短间隔卡（interval=2）点 again，恢复起点最小保底为 1 天
  const shortCard: SrsCardScheduleInput = {
    ...reviewCard,
    interval_days: 2,
    ease_factor: 1.5,
  };
  const resShort = scheduleCard(shortCard, 'again', now);
  assert.equal(resShort.next.interval_days, 1);
  assert.equal(resShort.next.ease_factor, 1.5);
});

test('重学期 (relearning) 三档回归：again(+10min) / hard(次日review) / good(按恢复间隔回归且后续不回缩)', () => {
  const relearningCard: SrsCardScheduleInput = {
    srs_state: 'relearning',
    learning_step: 0,
    ease_factor: 2.1,
    interval_days: 5, // 20 * 0.25 保留的恢复起点
    reps: 0,
    lapses: 1,
    due_at: '2026-12-25T04:10:00.000Z',
    last_reviewed_at: '2026-12-25T04:00:00.000Z',
  };

  const t1 = new Date('2026-12-25T04:15:00.000Z');
  // 1. relearning + again -> 继续 +10min，不重复增加 lapses、不重复扣 ease
  const rAgain = scheduleCard(relearningCard, 'again', t1);
  assert.equal(rAgain.next.srs_state, 'relearning');
  assert.equal(rAgain.next.lapses, 1);
  assert.equal(rAgain.next.ease_factor, 2.1);
  assert.equal(rAgain.next.interval_days, 5);
  assert.equal(rAgain.next.due_at, '2026-12-25T04:25:00.000Z');

  // 2. relearning + hard -> 次日且 state = review, interval = 1
  const rHard = scheduleCard(relearningCard, 'hard', t1);
  assert.equal(rHard.next.srs_state, 'review');
  assert.equal(rHard.next.interval_days, 1);
  assert.equal(rHard.next.due_date, '2026-12-26');

  // 3. relearning + good -> state = review, 间隔取 max(1, 5) = 5 天
  const rGood = scheduleCard(relearningCard, 'good', t1);
  assert.equal(rGood.next.srs_state, 'review');
  assert.equal(rGood.next.interval_days, 5);
  assert.equal(rGood.next.due_date, '2026-12-30');

  // 5 天后再次点 good，应按 5 * 2.15 = 11 天单调增长，绝不会回缩到 3 天
  const t2 = new Date('2026-12-30T04:00:00.000Z');
  const rNext = scheduleCard(rGood.next, 'good', t2);
  assert.equal(rNext.next.srs_state, 'review');
  assert.equal(rNext.next.ease_factor, 2.15);
  assert.equal(rNext.next.interval_days, 11);
});

test('复习期 hard 不触发 Ease Hell：ease 下限锁死 1.50 且间隔按 max(interval+1, round(interval*1.15)) 稳步递增', () => {
  let card: SrsCardScheduleInput = {
    srs_state: 'review',
    learning_step: 0,
    ease_factor: 1.7,
    interval_days: 10,
    reps: 3,
    lapses: 0,
    last_reviewed_at: '2026-12-15T02:00:00.000Z',
  };
  let now = new Date('2026-12-25T02:00:00.000Z');

  // 第 1 次 hard：ease 1.70 -> 1.60，interval max(11, round(11.5)=12) = 12
  const h1 = scheduleCard(card, 'hard', now);
  assert.equal(h1.next.ease_factor, 1.6);
  assert.equal(h1.next.interval_days, 12);

  // 第 2 次 hard：ease 1.60 -> 1.50，interval max(13, round(13.8)=14) = 14
  now = new Date(`${h1.next.due_date}T10:00:00.000+08:00`);
  const h2 = scheduleCard(h1.next, 'hard', now);
  assert.equal(h2.next.ease_factor, 1.5);
  assert.equal(h2.next.interval_days, 14);

  // 第 3~8 次连续 hard：ease 始终稳守 1.50 不继续下滑，且间隔严格递增并最终封顶 180
  let curState = h2.next;
  let prevInterval = curState.interval_days;
  for (let i = 0; i < 6; i += 1) {
    now = new Date(`${curState.due_date}T10:00:00.000+08:00`);
    const nextRes = scheduleCard(curState, 'hard', now);
    assert.equal(nextRes.next.ease_factor, SRS_MIN_EASE);
    assert.ok(nextRes.next.interval_days > prevInterval);
    assert.ok(nextRes.next.interval_days <= SRS_MAX_INTERVAL_DAYS);
    prevInterval = nextRes.next.interval_days;
    curState = nextRes.next;
  }
});

test('严重逾期封顶与提前复习保底：effectiveInterval = min(实际逾期天数, round(interval*1.5))', () => {
  // 场景 A：interval = 10，严重逾期 100 天后点 good
  // effectiveInterval 应封顶为 round(10 * 1.5) = 15，nextEase = 2.55 -> round(15 * 2.55) = 38（而非 100 * 2.55 爆炸至 180）
  const overdueCard: SrsCardScheduleInput = {
    srs_state: 'review',
    learning_step: 0,
    ease_factor: 2.5,
    interval_days: 10,
    reps: 3,
    lapses: 0,
    last_reviewed_at: '2026-09-16T02:00:00.000Z',
  };
  const now = new Date('2026-12-25T02:00:00.000Z'); // 实际相距 100 天
  const resOverdue = scheduleCard(overdueCard, 'good', now);
  assert.equal(resOverdue.review.elapsed_days, 100);
  assert.equal(resOverdue.next.ease_factor, 2.55);
  assert.equal(resOverdue.next.interval_days, 38);

  // 场景 B：interval = 10，仅隔 1 天提前复习点 good
  // effectiveInterval = 1，round(1 * 2.55) = 3，但下限钳制在 interval + 1 = 11 天
  const earlyCard: SrsCardScheduleInput = {
    ...overdueCard,
    last_reviewed_at: '2026-12-24T02:00:00.000Z',
  };
  const resEarly = scheduleCard(earlyCard, 'good', now);
  assert.equal(resEarly.review.elapsed_days, 1);
  assert.equal(resEarly.next.interval_days, 11);
});

test('Leech 顽固卡判定：lapses 达到 6 时 is_leech = true，未达阈值时为 false', () => {
  const now = new Date('2026-12-25T02:00:00.000Z');
  const card4Lapses: SrsCardScheduleInput = {
    srs_state: 'review',
    learning_step: 0,
    ease_factor: 1.8,
    interval_days: 6,
    reps: 2,
    lapses: 4,
    last_reviewed_at: '2026-12-19T02:00:00.000Z',
  };

  // 第 5 次遗忘：lapses = 5 < 6 -> is_leech = false
  const r5 = scheduleCard(card4Lapses, 'again', now);
  assert.equal(r5.next.lapses, 5);
  assert.equal(r5.next.is_leech, false);

  // 恢复后再遗忘一次（第 6 次）：lapses = 6 >= 6 -> is_leech = true
  const card5Lapses: SrsCardScheduleInput = {
    ...card4Lapses,
    lapses: 5,
  };
  const r6 = scheduleCard(card5Lapses, 'again', now);
  assert.equal(r6.next.lapses, 6);
  assert.equal(r6.next.is_leech, true);

  // 支持通过 options 自定义阈值
  const customThresholdRes = scheduleCard(card4Lapses, 'again', now, { leechThreshold: 5 });
  assert.equal(customThresholdRes.next.is_leech, true);
});

test('UTC+8 (Asia/Shanghai) 跨日与闰年边界：2026-12-25T16:30:00Z 应归 2026-12-26', () => {
  // UTC 15:59:59.999 -> 北京时间 23:59:59.999（仍是 12-25）
  assert.equal(ymdCst(new Date('2026-12-25T15:59:59.999Z')), '2026-12-25');
  // UTC 16:00:00.000 -> 北京时间 00:00:00.000（已跨入 12-26）
  assert.equal(ymdCst(new Date('2026-12-25T16:00:00.000Z')), '2026-12-26');
  // 题目指定用例：2026-12-25T16:30:00Z -> 2026-12-26
  const crossMidnightNow = new Date('2026-12-25T16:30:00.000Z');
  assert.equal(ymdCst(crossMidnightNow), '2026-12-26');

  // 新卡在 UTC 16:30 选 good：study_date 为 12-26，due_date 应为 12-27（而非 UTC 的 12-26）
  const res = scheduleCard(makeNewCard(), 'good', crossMidnightNow);
  assert.equal(res.review.study_date, '2026-12-26');
  assert.equal(res.next.due_date, '2026-12-27');
  assert.equal(res.next.due_at, '2026-12-27T00:00:00.000+08:00');

  // 北京时间 23:55 (UTC 15:55) 点 again +10min -> 北京时间次日 00:05，due_date 应为 12-26
  const beforeMidnight = new Date('2026-12-25T15:55:00.000Z');
  const resCross10m = scheduleCard(makeNewCard(), 'again', beforeMidnight);
  assert.equal(resCross10m.review.study_date, '2026-12-25');
  assert.equal(resCross10m.next.due_date, '2026-12-26');

  // 跨年与闰年 2 月边界
  assert.equal(ymdCst(new Date('2026-12-31T16:30:00.000Z')), '2027-01-01');
  assert.equal(addDaysCst('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysCst('2028-02-28', 1), '2028-02-29'); // 2028 闰年
  assert.equal(addDaysCst('2026-02-28', 1), '2026-03-01'); // 2026 平年
  assert.equal(diffDaysCst('2026-12-25T15:50:00.000Z', '2026-12-25T16:10:00.000Z'), 1);
});

test('记忆保持率估算 estimateRetention 与 estimateCardRetention', () => {
  // t = 0 -> R = 1.0
  assert.equal(estimateRetention(0, 10), 1);
  // t = interval -> R = 0.9
  assert.equal(estimateRetention(10, 10), 0.9);
  // t = 2 * interval -> R = 0.81
  assert.equal(estimateRetention(20, 10), 0.81);
  // interval = 0 时按 max(1, interval) = 1 计算
  assert.equal(estimateRetention(1, 0), 0.9);

  // 新卡无记忆轨迹，保持率为 0
  const now = new Date('2026-12-25T02:00:00.000Z');
  assert.equal(estimateCardRetention(makeNewCard(), now), 0);

  // 已复习卡逾期越久保持率越低
  const rDue = estimateCardRetention(
    {
      srs_state: 'review',
      interval_days: 7,
      last_reviewed_at: '2026-12-18T02:00:00.000Z',
    },
    now
  );
  const rOverdue = estimateCardRetention(
    {
      srs_state: 'review',
      interval_days: 7,
      last_reviewed_at: '2026-12-11T02:00:00.000Z',
    },
    now
  );
  assert.equal(rDue, 0.9);
  assert.equal(rOverdue, 0.81);
  assert.ok(rOverdue < rDue);
});

test('previewAllRatings 与 formatIntervalLabel：三档预览与 scheduleCard 严格一致', () => {
  const now = new Date('2026-12-25T02:00:00.000Z');
  const card = makeNewCard();
  const preview = previewAllRatings(card, now);

  assert.deepEqual(preview.again, scheduleCard(card, 'again', now));
  assert.deepEqual(preview.hard, scheduleCard(card, 'hard', now));
  assert.deepEqual(preview.good, scheduleCard(card, 'good', now));

  assert.equal(formatIntervalLabel(preview.again.next, now), '10分钟后');
  assert.equal(formatIntervalLabel(preview.hard.next, now), '12小时后');
  assert.equal(formatIntervalLabel(preview.good.next, now), '1天后');
});
