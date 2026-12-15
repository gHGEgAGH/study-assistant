import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDaysIsoDate,
  getChinaTodayDate,
  recomputeScheduleState,
  resolveEffectiveAttempts,
  toChinaIsoDate,
  type SchedulerAttemptInput,
} from './reviewScheduler.ts';

function makeAttempt(
  overrides: Partial<SchedulerAttemptInput> & { id: string; study_date: string }
): SchedulerAttemptInput {
  return {
    attempt_kind: 'attempt',
    correction_of_attempt_id: null,
    practice_mode: 'original',
    outcome: 'completed',
    rating: 'good',
    is_correct: true,
    objective_verified: true,
    objective_score: 10,
    objective_max_score: 10,
    answered_at: `${overrides.study_date}T10:00:00.000+08:00`,
    created_at: `${overrides.study_date}T10:00:00.000+08:00`,
    ...overrides,
  };
}

test('1 -> 3 -> 7 -> 14 -> 30 天递增调度：连续独立且客观答对', () => {
  const seed = {
    status: 'active' as const,
    schedule_epoch_at: '2026-12-01T09:00:00.000+08:00',
  };

  // 第 1 次独立客观答对（当天订正）：间隔 1 天
  const a1 = makeAttempt({ id: 'a1', study_date: '2026-12-01' });
  const s1 = recomputeScheduleState(seed, [a1], new Date('2026-12-01T12:00:00+08:00'));
  assert.equal(s1.step_index, 0);
  assert.equal(s1.interval_days, 1);
  assert.equal(s1.due_date, '2026-12-02');
  assert.equal(s1.consecutive_correct, 1);
  assert.notEqual(s1.mastery_label, 'mastered');
  assert.equal(s1.status, 'active');

  // 第 2 次：间隔 3 天
  const a2 = makeAttempt({ id: 'a2', study_date: '2026-12-02' });
  const s2 = recomputeScheduleState(seed, [a1, a2], new Date('2026-12-02T12:00:00+08:00'));
  assert.equal(s2.step_index, 1);
  assert.equal(s2.interval_days, 3);
  assert.equal(s2.due_date, '2026-12-05');
  assert.equal(s2.consecutive_correct, 2);

  // 第 3 次：间隔 7 天
  const a3 = makeAttempt({ id: 'a3', study_date: '2026-12-05' });
  const s3 = recomputeScheduleState(seed, [a1, a2, a3], new Date('2026-12-05T12:00:00+08:00'));
  assert.equal(s3.step_index, 2);
  assert.equal(s3.interval_days, 7);
  assert.equal(s3.due_date, '2026-12-12');
  assert.equal(s3.consecutive_correct, 3);

  // 第 4 次：间隔 14 天
  const a4 = makeAttempt({ id: 'a4', study_date: '2026-12-12' });
  const s4 = recomputeScheduleState(
    seed,
    [a1, a2, a3, a4],
    new Date('2026-12-12T12:00:00+08:00')
  );
  assert.equal(s4.step_index, 3);
  assert.equal(s4.interval_days, 14);
  assert.equal(s4.due_date, '2026-12-26');
  assert.equal(s4.consecutive_correct, 4);

  // 第 5 次：间隔 30 天，跨多天且全部客观答对后可达成 mastered / completed
  const a5 = makeAttempt({ id: 'a5', study_date: '2026-12-26' });
  const s5 = recomputeScheduleState(
    seed,
    [a1, a2, a3, a4, a5],
    new Date('2026-12-26T12:00:00+08:00')
  );
  assert.equal(s5.step_index, 4);
  assert.equal(s5.interval_days, 30);
  assert.equal(s5.due_date, '2027-01-25');
  assert.equal(s5.consecutive_correct, 5);
  assert.equal(s5.mastery_label, 'mastered');
  assert.equal(s5.status, 'completed');
});

test('有提示才能完成（hard）或客观临界分数：停留在当前或小幅回退，绝不延长间隔', () => {
  const seed = {
    status: 'active' as const,
    schedule_epoch_at: '2026-12-01T09:00:00.000+08:00',
  };
  const a1 = makeAttempt({ id: 'a1', study_date: '2026-12-01' });
  const a2 = makeAttempt({ id: 'a2', study_date: '2026-12-02' });
  const a3 = makeAttempt({ id: 'a3', study_date: '2026-12-05' }); // 此时已到 step 2（7 天）

  // 有提示才能完成：从 step 2 (7天) 回退到 step 1 (3天)
  const assisted = makeAttempt({
    id: 'a4',
    study_date: '2026-12-12',
    rating: 'hard',
    objective_score: 9,
    objective_max_score: 10,
  });
  const afterHard = recomputeScheduleState(
    seed,
    [a1, a2, a3, assisted],
    new Date('2026-12-12T12:00:00+08:00')
  );
  assert.equal(afterHard.step_index, 1);
  assert.equal(afterHard.interval_days, 3);
  assert.equal(afterHard.due_date, '2026-12-15');
  assert.equal(afterHard.consecutive_correct, 0);
  assert.notEqual(afterHard.status, 'completed');

  // 起始 step 0 时有提示完成：停留在 1 天，不会变成 3 天
  const hardAtStart = recomputeScheduleState(
    seed,
    [makeAttempt({ id: 'h0', study_date: '2026-12-01', rating: 'hard' })],
    new Date('2026-12-01T12:00:00+08:00')
  );
  assert.equal(hardAtStart.step_index, 0);
  assert.equal(hardAtStart.interval_days, 1);
  assert.equal(hardAtStart.due_date, '2026-12-02');
});

test('仍然不会（again）或客观答错（<60%）：重置间隔为 1 天并累计重复错误计数', () => {
  const seed = {
    status: 'active' as const,
    schedule_epoch_at: '2026-12-01T09:00:00.000+08:00',
  };
  const a1 = makeAttempt({ id: 'a1', study_date: '2026-12-01' });
  const a2 = makeAttempt({ id: 'a2', study_date: '2026-12-02' });
  const a3 = makeAttempt({ id: 'a3', study_date: '2026-12-05' });

  // 主观选 good 但客观得分 4/10 (<60%)，必须强制判错并重置回 1 天
  const objFail = makeAttempt({
    id: 'a4',
    study_date: '2026-12-12',
    rating: 'good',
    is_correct: false,
    objective_verified: true,
    objective_score: 4,
    objective_max_score: 10,
  });
  const stateAfterFail = recomputeScheduleState(
    seed,
    [a1, a2, a3, objFail],
    new Date('2026-12-12T12:00:00+08:00')
  );
  assert.equal(stateAfterFail.step_index, 0);
  assert.equal(stateAfterFail.interval_days, 1);
  assert.equal(stateAfterFail.due_date, '2026-12-13');
  assert.equal(stateAfterFail.consecutive_correct, 0);
  assert.equal(stateAfterFail.repeat_error_count, 1);

  // 再次自评 again，累计 repeat_error_count = 2
  const subjFail = makeAttempt({
    id: 'a5',
    study_date: '2026-12-13',
    rating: 'again',
    is_correct: false,
    objective_verified: false,
    objective_score: null,
    objective_max_score: null,
  });
  const stateAfterSecondFail = recomputeScheduleState(
    seed,
    [a1, a2, a3, objFail, subjFail],
    new Date('2026-12-13T12:00:00+08:00')
  );
  assert.equal(stateAfterSecondFail.repeat_error_count, 2);
  assert.equal(stateAfterSecondFail.interval_days, 1);
  assert.equal(stateAfterSecondFail.due_date, '2026-12-14');
});

test('严禁仅凭一次答对或纯主观自评直接判为完全掌握', () => {
  const seed = {
    status: 'active' as const,
    schedule_epoch_at: '2026-12-01T09:00:00.000+08:00',
  };

  // 情况 1：仅 1 次满分客观答对 + rating='easy'
  const singlePass = recomputeScheduleState(
    seed,
    [makeAttempt({ id: 'single', study_date: '2026-12-01', rating: 'easy' })],
    new Date('2026-12-01T12:00:00+08:00')
  );
  assert.notEqual(singlePass.mastery_label, 'mastered');
  assert.notEqual(singlePass.status, 'completed');
  assert.equal(singlePass.interval_days, 1);

  // 情况 2：连续 5 次纯主观自评（未做客观校验），严禁推进到 30 天或判 mastered
  const subjectiveSeries = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05'].map(
    (d, i) =>
      makeAttempt({
        id: `sub-${i}`,
        study_date: d,
        rating: 'easy',
        is_correct: true,
        objective_verified: false,
        objective_score: null,
        objective_max_score: null,
      })
  );
  const subjState = recomputeScheduleState(
    seed,
    subjectiveSeries,
    new Date('2026-12-05T12:00:00+08:00')
  );
  assert.notEqual(subjState.mastery_label, 'mastered');
  assert.notEqual(subjState.status, 'completed');
  assert.equal(subjState.interval_days, 1);
});

test('防重复提交与纠错归并（correction 覆盖原记录但沿用原 study_date）', () => {
  const orig = makeAttempt({
    id: 'orig-1',
    study_date: '2026-12-10',
    rating: 'again',
    is_correct: false,
    objective_verified: true,
    objective_score: 0,
    objective_max_score: 10,
    answered_at: '2026-12-10T20:00:00.000+08:00',
    created_at: '2026-12-10T20:00:00.000+08:00',
  });
  // 误操作后在 12-11 发起纠错
  const corr = makeAttempt({
    id: 'corr-1',
    attempt_kind: 'correction',
    correction_of_attempt_id: 'orig-1',
    study_date: '2026-12-11',
    rating: 'good',
    is_correct: true,
    objective_verified: true,
    objective_score: 10,
    objective_max_score: 10,
    answered_at: '2026-12-11T09:00:00.000+08:00',
    created_at: '2026-12-11T09:00:00.000+08:00',
  });

  const resolved = resolveEffectiveAttempts([orig, corr]);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0].attempt.id, 'corr-1');
  assert.equal(resolved[0].effStudyDate, '2026-12-10'); // 沿用原始 study_date

  const state = recomputeScheduleState(
    { status: 'active', schedule_epoch_at: '2026-12-10T10:00:00.000+08:00' },
    [orig, corr],
    new Date('2026-12-11T10:00:00+08:00')
  );
  assert.equal(state.repeat_error_count, 0);
  assert.equal(state.due_date, '2026-12-11'); // 12-10 + 1 天
});

test('Asia/Shanghai 时区边界与 ISO 8601 跨月跨年日期计算', () => {
  // UTC 2026-12-14 15:59:59 -> 北京时间 2026-12-14 23:59:59
  assert.equal(getChinaTodayDate(new Date('2026-12-14T15:59:59.999Z')), '2026-12-14');
  // UTC 2026-12-14 16:00:00 -> 北京时间 2026-12-15 00:00:00
  assert.equal(getChinaTodayDate(new Date('2026-12-14T16:00:00.000Z')), '2026-12-15');
  assert.equal(toChinaIsoDate('2026-12-31T16:30:00.000Z'), '2027-01-01');

  // 跨年与闰年 2 月边界
  assert.equal(addDaysIsoDate('2026-12-31', 1), '2027-01-01');
  assert.equal(addDaysIsoDate('2028-02-28', 1), '2028-02-29'); // 2028 闰年
  assert.equal(addDaysIsoDate('2026-02-28', 1), '2026-03-01'); // 2026 平年

  // 跨 UTC 零点的 schedule_epoch_at 必须按北京时间当天判定初始日期
  const state = recomputeScheduleState(
    { status: 'active', schedule_epoch_at: '2026-12-14T16:15:00.000Z' }, // 北京时间 12-15 00:15
    [],
    new Date('2026-12-14T16:20:00.000Z')
  );
  assert.equal(state.due_date, '2026-12-15');
  assert.equal(state.next_review_at_iso, '2026-12-15T00:00:00.000+08:00');
});
