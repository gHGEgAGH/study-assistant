import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGoalGapReportRecord,
  buildQualityWeeklyReportRecord,
  classifySyllabusModuleStatus,
  computeHeatmapLevel,
  computeStreakAndHeatmap180d,
  computeSyllabusHeatmap,
  matchesSyllabusModule,
  normalizeStudyReportRow,
  removePracticeLogById,
  sanitizePracticeLogs,
  validateAndAppendPracticeLog,
} from './batch5Helpers.ts';
import { computeDeterministicStudyAnalytics } from './studyAgent.ts';
import type { SubjectConfig } from '../src/types.ts';

test('GAP-10 computeHeatmapLevel maps study minutes into 0..4 intensity buckets', () => {
  assert.equal(computeHeatmapLevel(0), 0);
  assert.equal(computeHeatmapLevel(14), 1);
  assert.equal(computeHeatmapLevel(44), 1);
  assert.equal(computeHeatmapLevel(45), 2);
  assert.equal(computeHeatmapLevel(119), 2);
  assert.equal(computeHeatmapLevel(120), 3);
  assert.equal(computeHeatmapLevel(239), 3);
  assert.equal(computeHeatmapLevel(240), 4);
});

test('GAP-10 computeStreakAndHeatmap180d enforces 15-min threshold, yesterday grace, and 180-day window', () => {
  const today = '2026-12-30';
  // Historical 5-day streak in Nov: 2026-11-10..14
  // Recent 3-day streak ending yesterday: 2026-12-27..29; today only has 10m (<15m)
  const sessions = [
    { study_date: '2026-11-10', accumulated_seconds: 1200 }, // 20m
    { study_date: '2026-11-11', accumulated_seconds: 3600 }, // 60m
    { study_date: '2026-11-12', accumulated_seconds: 900 },  // 15m (boundary valid)
    { study_date: '2026-11-13', accumulated_seconds: 1800 }, // 30m
    { study_date: '2026-11-14', accumulated_seconds: 9000 }, // 150m
    { study_date: '2026-11-15', accumulated_seconds: 840 },  // 14m (invalid <15m)
    { study_date: '2026-12-27', accumulated_seconds: 900 },  // 15m
    { study_date: '2026-12-28', accumulated_seconds: 3000 }, // 50m
    { study_date: '2026-12-29', accumulated_seconds: 15000 },// 250m
    { study_date: '2026-12-30', accumulated_seconds: 600 },  // 10m (<15m today -> keeps yesterday streak)
  ];

  const res = computeStreakAndHeatmap180d({ sessions, today });
  assert.equal(res.heatmap180d.length, 180);
  assert.equal(res.heatmap180d[0].date, '2026-07-04');
  assert.equal(res.heatmap180d[179].date, '2026-12-30');
  assert.equal(res.streakDays, 3);
  assert.equal(res.longestStreakDays, 5);

  const dec29 = res.heatmap180d.find((c) => c.date === '2026-12-29');
  assert.deepEqual(dec29, { date: '2026-12-29', minutes: 250, level: 4 });

  // When today also reaches >=15m, streakDays increments to 4
  const resTodayValid = computeStreakAndHeatmap180d({
    sessions: [...sessions, { study_date: '2026-12-30', accumulated_seconds: 300 }], // total 15m
    today,
  });
  assert.equal(resTodayValid.streakDays, 4);

  // When neither today nor yesterday meets 15m, streakDays resets to 0
  const resBroken = computeStreakAndHeatmap180d({
    sessions: [{ study_date: '2026-12-27', accumulated_seconds: 3600 }],
    today,
  });
  assert.equal(resBroken.streakDays, 0);
  assert.equal(resBroken.longestStreakDays, 1);
});

test('GAP-10 computeDeterministicStudyAnalytics embeds streakDays, longestStreakDays, and heatmap180d', () => {
  const analytics = computeDeterministicStudyAnalytics({
    today: '2026-12-30',
    days: 14,
    sessions: [
      { study_date: '2026-12-29', subject: '数学一', activity_type: 'practice', accumulated_seconds: 3600 },
      { study_date: '2026-12-30', subject: '408', activity_type: 'deep_study', accumulated_seconds: 1800 },
    ],
    schedules: [],
    attempts: [],
    tasks: [],
    dailyReviews: [],
    wrongQuestions: [],
    weakPoints: [],
  });

  assert.equal(analytics.streakDays, 2);
  assert.equal(analytics.longestStreakDays, 2);
  assert.equal(analytics.heatmap180d.length, 180);
  assert.equal(analytics.heatmap180d[179].minutes, 30);
});

test('GAP-08 classifySyllabusModuleStatus and matchesSyllabusModule classify all 5 states accurately', () => {
  assert.equal(matchesSyllabusModule('高数中值定理证明', '高等数学'), true);
  assert.equal(matchesSyllabusModule('TCP 拥塞控制与滑动窗口', '计算机网络'), true);
  assert.equal(matchesSyllabusModule('完全不相关词', '线性代数'), false);

  assert.equal(
    classifySyllabusModuleStatus({
      questionCount: 0,
      wrongCount: 0,
      unmasteredWrongCount: 0,
      weakPointCount: 0,
      avgMastery: null,
      daysSinceLastPractice: null,
    }),
    'blind_spot'
  );

  assert.equal(
    classifySyllabusModuleStatus({
      questionCount: 5,
      wrongCount: 1,
      unmasteredWrongCount: 1,
      weakPointCount: 1,
      avgMastery: 55,
      daysSinceLastPractice: 2,
    }),
    'weak'
  );

  assert.equal(
    classifySyllabusModuleStatus({
      questionCount: 5,
      wrongCount: 2,
      unmasteredWrongCount: 2, // 40% high wrong rate
      weakPointCount: 1,
      avgMastery: 72,
      daysSinceLastPractice: 3,
    }),
    'weak'
  );

  assert.equal(
    classifySyllabusModuleStatus({
      questionCount: 4,
      wrongCount: 1,
      unmasteredWrongCount: 0,
      weakPointCount: 1,
      avgMastery: 75,
      daysSinceLastPractice: 25, // > 21 days
    }),
    'stale'
  );

  assert.equal(
    classifySyllabusModuleStatus({
      questionCount: 6,
      wrongCount: 1,
      unmasteredWrongCount: 0,
      weakPointCount: 1,
      avgMastery: 86,
      daysSinceLastPractice: 4,
    }),
    'solid'
  );

  assert.equal(
    classifySyllabusModuleStatus({
      questionCount: 4,
      wrongCount: 1,
      unmasteredWrongCount: 1,
      weakPointCount: 1,
      avgMastery: 70,
      daysSinceLastPractice: 5,
    }),
    'normal'
  );
});

test('GAP-08 computeSyllabusHeatmap excludes 全书综合, respects enabled subjects, and aggregates 4 tables', () => {
  const subjects: SubjectConfig[] = [
    {
      id: '数学一',
      name: '数学一',
      category: 'math1',
      enabled: true,
      subModules: ['全书综合', '高等数学', '线性代数', '概率论与数理统计'],
      colorTheme: 'indigo',
    },
    {
      id: '英语一',
      name: '英语一',
      category: 'english1',
      enabled: false, // disabled subject should be excluded
      subModules: ['全书综合', '阅读理解'],
      colorTheme: 'emerald',
    },
  ];

  const result = computeSyllabusHeatmap({
    today: '2026-12-30',
    subjects,
    questions: [
      { id: 'q1', subject: '数学一', exam_units: '高等数学', knowledge_point: '极限计算', created_at: '2026-12-28' },
      { id: 'q2', subject: '数学一', exam_units: '高等数学', knowledge_point: '中值定理', created_at: '2026-12-29' },
      { id: 'q3', subject: '数学一', exam_units: '线性代数', knowledge_point: '矩阵特征值', created_at: '2026-11-20' },
    ],
    wrongQuestions: [
      { id: 'w1', subject: '数学一', unit_tag: '高数', knowledge_point: '中值定理', mastery_status: '待巩固', created_at: '2026-12-29' },
    ],
    weakPoints: [
      { id: 'wp1', subject: '数学一', sub_module: '高等数学', knowledge_point: '中值定理', mastery_score: 48, last_reviewed_at: '2026-12-29' },
      { id: 'wp2', subject: '数学一', sub_module: '线性代数', knowledge_point: '特征值', mastery_score: 85, last_reviewed_at: '2026-11-20' },
    ],
    knowledgeCards: [
      { id: 'c1', subject: '数学一', sub_module: '高等数学', chapter: '极限', card_status: 'active', srs_state: 'review', interval_days: 30 },
      { id: 'c2', subject: '数学一', sub_module: '高等数学', chapter: '导数', card_status: 'active', srs_state: 'learning', interval_days: 1 },
    ],
  });

  assert.equal(result.subjects.length, 1);
  assert.equal(result.subjects[0].subject, '数学一');
  assert.equal(result.subjects[0].modules.length, 3);
  assert.equal(
    result.subjects[0].modules.some((m) => m.subModule === '全书综合'),
    false
  );

  const calc = result.subjects[0].modules.find((m) => m.subModule === '高等数学')!;
  assert.equal(calc.status, 'weak');
  assert.equal(calc.questionCount, 2);
  assert.equal(calc.wrongCount, 1);
  assert.equal(calc.unmasteredWrongCount, 1);
  assert.equal(calc.avgMastery, 48);
  assert.equal(calc.cardCount, 2);
  assert.equal(calc.matureCardCount, 1);

  const la = result.subjects[0].modules.find((m) => m.subModule === '线性代数')!;
  assert.equal(la.status, 'stale');
  assert.equal(la.daysSinceLastPractice, 40);

  const prob = result.subjects[0].modules.find((m) => m.subModule === '概率论与数理统计')!;
  assert.equal(prob.status, 'blind_spot');
  assert.equal(result.summary.blindSpotCount, 1);
  assert.equal(result.summary.weakCount, 1);
  assert.equal(result.summary.staleCount, 1);
});

test('GAP-06 validateAndAppendPracticeLog and removePracticeLogById validate and mutate logs safely', () => {
  const today = '2026-12-30';
  const r1 = validateAndAppendPracticeLog(
    [],
    {
      round: 1,
      score: 98.5,
      max_score: 150,
      duration_minutes: 175,
      note: '线代压轴题卡壳',
    },
    today,
    () => 'log-1'
  );
  assert.equal(r1.ok, true);
  if (!r1.ok) return;
  assert.equal(r1.entry.id, 'log-1');
  assert.equal(r1.entry.date, today);
  assert.equal(r1.nextLogs.length, 1);

  // Invalid round rejected
  const badRound = validateAndAppendPracticeLog(r1.nextLogs, { round: 4, score: 100, max_score: 150 }, today);
  assert.equal(badRound.ok, false);

  // Score > max_score rejected
  const badScore = validateAndAppendPracticeLog(r1.nextLogs, { round: 2, score: 160, max_score: 150 }, today);
  assert.equal(badScore.ok, false);

  // Invalid date rejected
  const badDate = validateAndAppendPracticeLog(
    r1.nextLogs,
    { round: 2, score: 112, max_score: 150, date: '2026-02-30' },
    today
  );
  assert.equal(badDate.ok, false);

  // Valid round 2 append + removal
  const r2 = validateAndAppendPracticeLog(
    r1.nextLogs,
    { round: 2, score: 122, max_score: 150, duration_minutes: 160, date: '2026-12-30' },
    today,
    () => 'log-2'
  );
  assert.equal(r2.ok, true);
  if (!r2.ok) return;
  assert.equal(r2.nextLogs.length, 2);

  const rmHit = removePracticeLogById(r2.nextLogs, 'log-1');
  assert.equal(rmHit.found, true);
  assert.equal(rmHit.nextLogs.length, 1);
  assert.equal(rmHit.nextLogs[0].id, 'log-2');

  const rmMiss = removePracticeLogById(rmHit.nextLogs, 'non-existent');
  assert.equal(rmMiss.found, false);
  assert.equal(rmMiss.nextLogs.length, 1);

  // sanitizePracticeLogs drops malformed entries
  const sanitized = sanitizePracticeLogs([
    { id: 'ok', round: 3, date: '2026-12-01', score: 130, max_score: 150, duration_minutes: 150, note: '' },
    { id: '', round: 1, date: '2026-12-01', score: 90, max_score: 150 },
    'invalid',
  ]);
  assert.equal(sanitized.length, 1);
  assert.equal(sanitized[0].round, 3);
});

test('GAP-10 study report builders and row normalizer produce clean persisted payloads', () => {
  const weekly = buildQualityWeeklyReportRecord({
    today: '2026-12-30',
    sinceDate: '2026-12-01',
    days: 30,
    usedProvider: 'gemini',
    sufficientData: true,
    totalMinutes: 1800,
    inputRatioPct: 40,
    outputRatioPct: 60,
    streakDays: 12,
    dueTodayCount: 5,
    repeatedErrorCount: 2,
    overallCompositeScore: 78.5,
    report: { learningAnalyst: { summary: '稳步提升' } },
  });
  assert.equal(weekly.report_type, 'quality_weekly');
  assert.equal(weekly.period_start, '2026-12-01');
  assert.equal(weekly.period_end, '2026-12-30');
  assert.equal(weekly.snapshot_json.streakDays, 12);

  const gap = buildGoalGapReportRecord({
    today: '2026-12-30',
    usedProvider: 'openai_compatible',
    sufficientData: true,
    webSearchUsed: true,
    goal: {
      exam_year: 2027,
      target_school: '浙江大学',
      target_major: '计算机技术',
      target_score: 390,
      estimated_retest_line: 375,
    },
    report: { score_gap_summary: '距离目标尚差 15 分' },
  });
  assert.equal(gap.report_type, 'goal_gap');
  assert.equal(gap.period_start, '2026-12-01');
  assert.equal(gap.period_end, '2026-12-30');
  assert.match(gap.title, /浙江大学/);

  const normalized = normalizeStudyReportRow({
    id: 'rep-1',
    user_id: 'u-1',
    report_type: 'quality_weekly',
    period_start: '2026-12-01',
    period_end: '2026-12-30',
    title: weekly.title,
    snapshot_json: weekly.snapshot_json,
    report_json: weekly.report_json,
    created_at: '2026-12-30T10:00:00Z',
  });
  assert.ok(normalized);
  assert.equal(normalized?.id, 'rep-1');
  assert.equal(normalizeStudyReportRow({ id: 'bad', report_type: 'unknown' }), null);
});
