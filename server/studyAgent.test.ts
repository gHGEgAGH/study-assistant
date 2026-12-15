import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeDeterministicStudyAnalytics,
  computeGoalGapSubjectSnapshot,
  sanitizeExamGoalConfig,
} from './studyAgent.ts';
import type { SchedulerAttemptInput } from './reviewScheduler.ts';

function makeAttempt(overrides: Partial<SchedulerAttemptInput> & { schedule_id?: string | null }): SchedulerAttemptInput & { schedule_id?: string | null } {
  const studyDate = overrides.study_date || '2026-12-10';
  return {
    id: overrides.id || 'att-1',
    schedule_id: overrides.schedule_id ?? 'sched-1',
    attempt_kind: overrides.attempt_kind || 'attempt',
    correction_of_attempt_id: overrides.correction_of_attempt_id ?? null,
    practice_mode: overrides.practice_mode || 'original',
    outcome: overrides.outcome || 'completed',
    rating: overrides.rating || 'good',
    is_correct: overrides.is_correct === undefined ? true : overrides.is_correct,
    objective_verified: overrides.objective_verified ?? true,
    objective_score: overrides.objective_score === undefined ? 9 : overrides.objective_score,
    objective_max_score: overrides.objective_max_score === undefined ? 10 : overrides.objective_max_score,
    study_date: studyDate,
    answered_at: overrides.answered_at || `${studyDate}T10:00:00+08:00`,
    created_at: overrides.created_at || `${studyDate}T10:00:00+08:00`,
  };
}

test('空数据场景：明确标记数据不足，绝不虚构掌握度与输入输出比例', () => {
  const analytics = computeDeterministicStudyAnalytics({
    today: '2026-12-14',
    days: 14,
    sessions: [],
    schedules: [],
    attempts: [],
    tasks: [],
    dailyReviews: [],
    wrongQuestions: [],
    weakPoints: [],
    goalConfig: sanitizeExamGoalConfig({ exam_year: 2027, weekly_target_minutes: 1800 }),
  });

  assert.equal(analytics.dataSufficiency.hasAnyData, false);
  assert.equal(analytics.totalMinutes, 0);
  assert.equal(analytics.inputOutput.inputRatioPct, 0);
  assert.equal(analytics.inputOutput.outputRatioPct, 0);
  assert.equal(analytics.trend7d.length, 7);
  assert.equal(analytics.trend30d.length, 30);
  assert.equal(analytics.dimensions.understanding.score, null);
  assert.equal(analytics.dimensions.understanding.sufficientData, false);
  assert.equal(analytics.dimensions.application.score, null);
  assert.equal(analytics.dimensions.application.sufficientData, false);
  assert.equal(analytics.dimensions.stability.score, null);
  assert.equal(analytics.dimensions.stability.sufficientData, false);
  assert.equal(analytics.dimensions.overallCompositeScore, null);
  assert.equal(analytics.repeatedErrorAlerts.length, 0);
});

test('时间与输入输出分析：准确统计听课阅读(输入) vs 做题复盘模考(输出)、各科占比与 7/30 天趋势', () => {
  const analytics = computeDeterministicStudyAnalytics({
    today: '2026-12-14',
    days: 30,
    sessions: [
      { study_date: '2026-12-14', subject: '数学一', activity_type: 'deep_study', accumulated_seconds: 3600, focus_score: 4 },
      { study_date: '2026-12-14', subject: '数学一', activity_type: 'practice', accumulated_seconds: 5400, focus_score: 5 },
      { study_date: '2026-12-13', subject: '408', activity_type: 'review', accumulated_seconds: 1800, focus_score: 4 },
      { study_date: '2026-12-12', subject: '英语一', activity_type: 'mock_exam', accumulated_seconds: 3600, focus_score: 5 },
      // 15 days ago (included in 30d, excluded from 7d)
      { study_date: '2026-11-28', subject: '数学一', activity_type: 'deep_study', accumulated_seconds: 3600 },
    ],
    schedules: [],
    attempts: [],
    tasks: [
      { subject: '数学一', status: 'completed', planned_minutes: 60, completed_minutes: 60, created_at: '2026-12-14T08:00:00Z', plan_date: '2026-12-14' },
      { subject: '408', status: 'pending', planned_minutes: 45, completed_minutes: 0, created_at: '2026-12-14T08:00:00Z', plan_date: '2026-12-14' },
    ],
    dailyReviews: [],
    wrongQuestions: [],
    weakPoints: [],
    goalConfig: sanitizeExamGoalConfig({ weekly_target_minutes: 480 }),
  });

  // 60+90+30+60+60 = 300 min total; input = 120 (40%), output = 180 (60%)
  assert.equal(analytics.totalMinutes, 300);
  assert.equal(analytics.inputOutput.inputMinutes, 120);
  assert.equal(analytics.inputOutput.outputMinutes, 180);
  assert.equal(analytics.inputOutput.inputRatioPct, 40);
  assert.equal(analytics.inputOutput.outputRatioPct, 60);
  // 7d minutes = 60+90+30+60 = 240 min -> 50% of 480 weekly target
  assert.equal(analytics.inputOutput.weeklyMinutes7d, 240);
  assert.equal(analytics.inputOutput.weeklyCompletionPct, 50);
  assert.equal(analytics.subjectBreakdown[0].subject, '数学一');
  assert.equal(analytics.subjectBreakdown[0].minutes, 210);
  assert.equal(analytics.taskStats.total, 2);
  assert.equal(analytics.taskStats.completed, 1);
  assert.equal(analytics.taskStats.completionRatePct, 50);
});

test('三维掌握度计算：纯主观自评严格封顶 70；间隔 >=1 天延迟复习与变式客观验分达标才充分', () => {
  // Case A: 只有纯主观自评（未客观验分）
  const subjOnly = computeDeterministicStudyAnalytics({
    today: '2026-12-14',
    days: 14,
    sessions: [],
    schedules: [
      {
        id: 'sched-1',
        subject: '数学一',
        knowledge_point: '泰勒公式',
        source_title: '泰勒公式',
        source_type: 'wrong_question',
        status: 'active',
        due_date: '2026-12-14',
        step_index: 0,
        repeat_error_count: 0,
        understanding_score: 70,
        application_score: 70,
        stability_score: 70,
        overall_mastery: 70,
        mastery_label: 'insufficient_data',
        schedule_epoch_at: '2026-12-10T00:00:00+08:00',
        created_at: '2026-12-10T00:00:00+08:00',
      },
    ],
    attempts: [
      makeAttempt({
        id: 'a1',
        schedule_id: 'sched-1',
        practice_mode: 'original',
        objective_verified: false,
        objective_score: null,
        objective_max_score: null,
        rating: 'good',
        is_correct: true,
        study_date: '2026-12-11',
      }),
      makeAttempt({
        id: 'a2',
        schedule_id: 'sched-1',
        practice_mode: 'recall',
        objective_verified: false,
        objective_score: null,
        objective_max_score: null,
        rating: 'easy',
        is_correct: true,
        study_date: '2026-12-13',
      }),
    ],
    tasks: [],
    dailyReviews: [],
    wrongQuestions: [],
    weakPoints: [],
  });

  assert.ok((subjOnly.dimensions.application.score ?? 0) <= 70);
  assert.equal(subjOnly.dimensions.application.sufficientData, false);
  assert.ok((subjOnly.dimensions.stability.score ?? 0) <= 70);
  assert.equal(subjOnly.dimensions.stability.sufficientData, false);

  // Case B: 完整客观验分 + 变式迁移 + >=1 天延迟复习 + 闭卷复盘
  const verified = computeDeterministicStudyAnalytics({
    today: '2026-12-14',
    days: 14,
    sessions: [],
    schedules: [
      {
        id: 'sched-1',
        subject: '数学一',
        knowledge_point: '中值定理',
        source_title: '中值定理',
        source_type: 'wrong_question',
        status: 'active',
        due_date: '2026-12-14',
        step_index: 2,
        repeat_error_count: 0,
        understanding_score: 90,
        application_score: 90,
        stability_score: 90,
        overall_mastery: 90,
        mastery_label: 'mastered',
        schedule_epoch_at: '2026-12-09T00:00:00+08:00',
        created_at: '2026-12-09T00:00:00+08:00',
      },
    ],
    attempts: [
      makeAttempt({
        id: 'a1',
        schedule_id: 'sched-1',
        practice_mode: 'original',
        objective_verified: true,
        objective_score: 9,
        objective_max_score: 10,
        study_date: '2026-12-10',
      }),
      makeAttempt({
        id: 'a1b',
        schedule_id: 'sched-1',
        practice_mode: 'recall',
        objective_verified: true,
        objective_score: 9,
        objective_max_score: 10,
        study_date: '2026-12-11',
      }),
      makeAttempt({
        id: 'a2',
        schedule_id: 'sched-1',
        practice_mode: 'variant',
        objective_verified: true,
        objective_score: 9,
        objective_max_score: 10,
        study_date: '2026-12-13',
      }),
    ],
    tasks: [],
    dailyReviews: [
      {
        review_date: '2026-12-11',
        summary_text: '闭卷梳理中值定理适用前提与构造辅助函数规律。',
        ai_draft_json: { confirmed_mastered_points: [{ subject: '数学一', knowledge_point: '中值定理' }] },
      },
      {
        review_date: '2026-12-13',
        summary_text: '独立默写罗尔、拉格朗日、柯西中值定理条件与辅助函数构造技巧。',
        ai_draft_json: { confirmed_mastered_points: [{ subject: '数学一', knowledge_point: '中值定理' }] },
      },
    ],
    wrongQuestions: [
      {
        id: 'wq-1',
        subject: '数学一',
        error_reason: '辅助函数构造思路遗漏边界',
        thought_process: '未检验端点的连续性',
        mastery_status: '已掌握',
        created_at: '2026-12-09T10:00:00Z',
        knowledge_point: '中值定理',
      },
    ],
    weakPoints: [],
    repracticeExamsCount: 1,
  });

  assert.equal(verified.dimensions.understanding.sufficientData, true);
  assert.equal(verified.dimensions.application.sufficientData, true);
  assert.equal(verified.dimensions.stability.sufficientData, true);
  assert.equal(verified.dimensions.overallSufficientData, true);
  assert.ok((verified.dimensions.stability.score ?? 0) === 100);
  assert.ok((verified.dimensions.overallCompositeScore ?? 0) >= 85);
});

test('重复错误预警：准确捕获同知识点多次出错、同错误原因重复、订正后短期复发三类风险', () => {
  const analytics = computeDeterministicStudyAnalytics({
    today: '2026-12-14',
    days: 30,
    sessions: [],
    schedules: [
      {
        id: 'sched-relapse',
        subject: '408',
        knowledge_point: '页面置换算法 LRU',
        source_title: 'LRU缺页次数计算',
        source_type: 'wrong_question',
        status: 'active',
        due_date: '2026-12-14',
        step_index: 0,
        repeat_error_count: 1,
        understanding_score: 50,
        application_score: 50,
        stability_score: 40,
        overall_mastery: 47,
        mastery_label: 'not_mastered',
        schedule_epoch_at: '2026-12-08T00:00:00+08:00',
        created_at: '2026-12-08T00:00:00+08:00',
      },
    ],
    attempts: [
      makeAttempt({
        id: 'r1',
        schedule_id: 'sched-relapse',
        practice_mode: 'original',
        rating: 'good',
        is_correct: true,
        objective_verified: true,
        objective_score: 9,
        objective_max_score: 10,
        study_date: '2026-12-10',
      }),
      makeAttempt({
        id: 'r2',
        schedule_id: 'sched-relapse',
        practice_mode: 'variant',
        rating: 'again',
        is_correct: false,
        objective_verified: true,
        objective_score: 3,
        objective_max_score: 10,
        study_date: '2026-12-13',
      }),
    ],
    tasks: [],
    dailyReviews: [],
    wrongQuestions: [
      {
        id: 'w1',
        subject: '数学一',
        error_reason: '符号正负号抄错',
        mastery_status: '已重练',
        created_at: '2026-12-05T10:00:00Z',
        knowledge_point: '定积分换元',
      },
      {
        id: 'w2',
        subject: '数学一',
        error_reason: '符号正负号抄错',
        mastery_status: '待巩固',
        created_at: '2026-12-12T10:00:00Z',
        knowledge_point: '定积分换元',
      },
    ],
    weakPoints: [],
  });

  const types = new Set(analytics.repeatedErrorAlerts.map((a) => a.alertType));
  assert.ok(types.has('same_knowledge_point'));
  assert.ok(types.has('same_error_reason'));
  assert.ok(types.has('relapse_after_correction'));
});

test('考研目标配置校验：安全限制年份、目标总分、复试线、单科目标分与周/日时长边界', () => {
  const cleaned = sanitizeExamGoalConfig({
    exam_year: 2027,
    target_school: '  清华大学（个人备忘） ',
    target_major: ' 计算机科学与技术 ',
    target_score: 392,
    estimated_retest_line: 365,
    subject_target_scores: {
      数学一: 132,
      英语一: 78,
      无效超大科: 999,
    },
    weekly_target_minutes: 99999,
    daily_target_minutes: 5,
    subject_notes: '数一 + 英一 + 408 + 政治',
  });
  assert.equal(cleaned.exam_year, 2027);
  assert.equal(cleaned.target_school, '清华大学（个人备忘）');
  assert.equal(cleaned.target_score, 392);
  assert.equal(cleaned.estimated_retest_line, 365);
  assert.equal(cleaned.subject_target_scores['数学一'], 132);
  assert.equal(cleaned.subject_target_scores['英语一'], 78);
  assert.equal(cleaned.subject_target_scores['无效超大科'], undefined);
  assert.equal(cleaned.weekly_target_minutes, 1800);
  assert.equal(cleaned.daily_target_minutes, 240);

  const outOfRange = sanitizeExamGoalConfig({
    target_score: 650,
    estimated_retest_line: -10,
  });
  assert.equal(outOfRange.target_score, null);
  assert.equal(outOfRange.estimated_retest_line, null);
});

test('目标差距评估底座：准确汇总各科真实得分率、错题掌握率与缺少样本状态', () => {
  const goal = sanitizeExamGoalConfig({
    target_score: 380,
    estimated_retest_line: 350,
    subject_target_scores: { 数学一: 130, 英语一: 80, 考研政治: 75 },
  });
  const rows = computeGoalGapSubjectSnapshot({
    goal,
    activeSubjects: ['数学一', '英语一', '考研政治'],
    subjectMinutes: [
      { subject: '数学一', minutes: 420 },
      { subject: '英语一', minutes: 180 },
    ],
    wrongQuestions: [
      { subject: '数学一', score: 8, max_score: 10, mastery_status: '已掌握' },
      { subject: '数学一', score: 6, max_score: 10, mastery_status: '待巩固' },
    ],
    attempts: [
      { subject: '数学一', outcome: 'completed', objective_verified: true, objective_score: 10, objective_max_score: 10 },
    ],
    essayGradings: [
      { english_variant: '英语一', score: 16, max_score: 20 },
    ],
  });

  const mathRow = rows.find((r) => r.subject === '数学一');
  const engRow = rows.find((r) => r.subject === '英语一');
  const polRow = rows.find((r) => r.subject === '考研政治');
  assert.ok(mathRow && engRow && polRow);
  assert.equal(mathRow.target_score, 130);
  assert.equal(mathRow.study_minutes_30d, 420);
  assert.equal(mathRow.objective_accuracy_pct, 80); // (0.8 + 0.6 + 1.0)/3 = 80%
  assert.equal(mathRow.wrong_mastered_pct, 50);
  assert.equal(engRow.essay_avg_pct, 80);
  assert.equal(polRow.sample_count, 0);
  assert.equal(polRow.objective_accuracy_pct, null);
});
