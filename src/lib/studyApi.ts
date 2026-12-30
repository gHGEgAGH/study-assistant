import { apiFetch } from './api';
import type {
  DailyReviewAiAnalyzeResponse,
  DailyReviewDayContext,
  DailyReviewLiveStats,
  DailyReviewRecord,
  ExamGoalConfig,
  ExamSubmissionPerQuestionItem,
  ExamSubmissionRecord,
  GoalGapEvaluationResponse,
  OverdueStudyTaskItem,
  PastExamPaperRecord,
  PastExamPracticeLog,
  ProviderChoice,
  ReviewAttemptOutcome,
  ReviewAttemptRecord,
  ReviewPracticeMode,
  ReviewQueueTodaySummary,
  ReviewRating,
  ReviewScheduleRecord,
  ReviewScheduleStatus,
  ReviewSourceType,
  SrsDailySummary,
  StudyAnalyticsResponse,
  StudyPlanRecord,
  StudyPlanSource,
  StudyPlanStatus,
  StudyQualityAiReportResponse,
  StudyReportRecord,
  StudyReportType,
  StudySessionActivityType,
  StudySessionRecord,
  StudySessionTransitionAction,
  StudyTaskRecord,
  StudyTaskStatus,
  StudyTaskType,
  SyllabusHeatmapResponse,
  VerifyReviewAnswerResponse,
} from '../types';

export interface StudyStatusResponse {
  ready: boolean;
  missingTables: string[];
}

export async function fetchStudyStatus(token: string): Promise<StudyStatusResponse> {
  return apiFetch<StudyStatusResponse>('/api/study/status', token);
}

export async function fetchStudyPlans(
  token: string,
  params?: {
    date?: string;
    from?: string;
    to?: string;
  }
): Promise<{ plans: StudyPlanRecord[] }> {
  const qs = new URLSearchParams();
  if (params?.date) qs.set('date', params.date);
  if (params?.from) qs.set('from', params.from);
  if (params?.to) qs.set('to', params.to);
  const query = qs.toString();
  return apiFetch<{ plans: StudyPlanRecord[] }>(
    `/api/study/plans${query ? `?${query}` : ''}`,
    token
  );
}

export async function saveStudyPlan(
  token: string,
  payload: {
    plan_date?: string;
    title?: string;
    goal_summary?: string;
    target_minutes?: number;
    source?: StudyPlanSource;
    tasks?: Array<{
      subject?: string;
      title: string;
      task_type?: StudyTaskType;
      planned_minutes?: number;
      priority?: number;
      sort_order?: number;
      review_schedule_id?: string | null;
      notes?: string;
    }>;
  }
): Promise<{ plan: StudyPlanRecord }> {
  return apiFetch<{ plan: StudyPlanRecord }>('/api/study/plans', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function updateStudyPlan(
  token: string,
  id: string,
  payload: {
    title?: string;
    goal_summary?: string;
    target_minutes?: number;
    status?: StudyPlanStatus;
  }
): Promise<{ plan: StudyPlanRecord }> {
  return apiFetch<{ plan: StudyPlanRecord }>(`/api/study/plans/${encodeURIComponent(id)}`, token, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function deleteStudyPlan(
  token: string,
  id: string
): Promise<{ ok: boolean; id: string }> {
  return apiFetch<{ ok: boolean; id: string }>(
    `/api/study/plans/${encodeURIComponent(id)}`,
    token,
    {
      method: 'DELETE',
    }
  );
}

export async function createStudyTask(
  token: string,
  planId: string,
  payload: {
    subject?: string;
    title: string;
    task_type?: StudyTaskType;
    planned_minutes?: number;
    priority?: number;
    sort_order?: number;
    review_schedule_id?: string | null;
    notes?: string;
  }
): Promise<{ task: StudyTaskRecord }> {
  return apiFetch<{ task: StudyTaskRecord }>(
    `/api/study/plans/${encodeURIComponent(planId)}/tasks`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function updateStudyTask(
  token: string,
  id: string,
  payload: {
    plan_id?: string;
    subject?: string;
    title?: string;
    task_type?: StudyTaskType;
    planned_minutes?: number;
    completed_minutes?: number;
    priority?: number;
    sort_order?: number;
    status?: StudyTaskStatus;
    notes?: string;
  }
): Promise<{ task: StudyTaskRecord }> {
  return apiFetch<{ task: StudyTaskRecord }>(`/api/study/tasks/${encodeURIComponent(id)}`, token, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
}

export async function deleteStudyTask(
  token: string,
  id: string
): Promise<{ ok: boolean; id: string }> {
  return apiFetch<{ ok: boolean; id: string }>(
    `/api/study/tasks/${encodeURIComponent(id)}`,
    token,
    {
      method: 'DELETE',
    }
  );
}

export async function fetchActiveStudySession(
  token: string
): Promise<{ session: StudySessionRecord | null }> {
  return apiFetch<{ session: StudySessionRecord | null }>('/api/study/sessions/active', token);
}

export async function fetchStudySessions(
  token: string,
  params?: {
    date?: string;
    limit?: number;
  }
): Promise<{ sessions: StudySessionRecord[] }> {
  const qs = new URLSearchParams();
  if (params?.date) qs.set('date', params.date);
  if (params?.limit) qs.set('limit', String(params.limit));
  const query = qs.toString();
  return apiFetch<{ sessions: StudySessionRecord[] }>(
    `/api/study/sessions${query ? `?${query}` : ''}`,
    token
  );
}

export async function startStudySession(
  token: string,
  payload: {
    task_id?: string | null;
    subject?: string;
    activity_type?: StudySessionActivityType;
    title?: string;
    study_date?: string;
  }
): Promise<{ session: StudySessionRecord }> {
  return apiFetch<{ session: StudySessionRecord }>('/api/study/sessions/start', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function transitionStudySession(
  token: string,
  id: string,
  payload: {
    action: StudySessionTransitionAction;
    focus_score?: number | null;
    note?: string | null;
  }
): Promise<{ session: StudySessionRecord }> {
  return apiFetch<{ session: StudySessionRecord }>(
    `/api/study/sessions/${encodeURIComponent(id)}/transition`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function logManualStudySession(
  token: string,
  payload: {
    task_id?: string | null;
    subject: string;
    activity_type: StudySessionActivityType;
    title?: string;
    study_date?: string;
    input_mode?: 'duration' | 'range';
    duration_minutes?: number;
    start_time?: string;
    end_time?: string;
    focus_score?: number | null;
    note?: string | null;
  }
): Promise<{ session: StudySessionRecord; duplicatePrevented?: boolean }> {
  return apiFetch<{ session: StudySessionRecord; duplicatePrevented?: boolean }>(
    '/api/study/sessions/manual',
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}
export async function deleteStudySession(
  token: string,
  id: string
): Promise<{ ok: boolean; id: string }> {
  return apiFetch<{ ok: boolean; id: string }>(
    `/api/study/sessions/${encodeURIComponent(id)}`,
    token,
    {
      method: 'DELETE',
    }
  );
}

export async function fetchDailyReview(
  token: string,
  date: string
): Promise<{
  review: DailyReviewRecord | null;
  liveStats: DailyReviewLiveStats;
  dayContext: DailyReviewDayContext;
  srs_today?: SrsDailySummary | null;
}> {
  return apiFetch<{
    review: DailyReviewRecord | null;
    liveStats: DailyReviewLiveStats;
    dayContext: DailyReviewDayContext;
    srs_today?: SrsDailySummary | null;
  }>(`/api/study/daily-reviews?date=${encodeURIComponent(date)}`, token);
}

export async function fetchRecentDailyReviews(
  token: string
): Promise<{ reviews: DailyReviewRecord[] }> {
  return apiFetch<{ reviews: DailyReviewRecord[] }>('/api/study/daily-reviews', token);
}

export async function upsertDailyReview(
  token: string,
  date: string,
  payload: {
    mood_score?: number | null;
    efficiency_score?: number | null;
    summary_text?: string;
    blockers_text?: string;
    tomorrow_focus?: string;
    ai_draft_json?: Record<string, unknown>;
    source?: StudyPlanSource;
  }
): Promise<{ review: DailyReviewRecord }> {
  return apiFetch<{ review: DailyReviewRecord }>(
    `/api/study/daily-reviews/${encodeURIComponent(date)}`,
    token,
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    }
  );
}

export async function analyzeDailyReview(
  token: string,
  date: string,
  payload: {
    recall_text?: string;
    blockers_text?: string;
    tomorrow_focus?: string;
    confirmed_mastered_points?: Array<{ subject: string; knowledge_point: string }>;
    provider?: ProviderChoice;
  }
): Promise<DailyReviewAiAnalyzeResponse> {
  return apiFetch<DailyReviewAiAnalyzeResponse>(
    `/api/study/daily-reviews/${encodeURIComponent(date)}/ai-analyze`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function fetchReviewSchedules(
  token: string,
  params?: {
    status?: ReviewScheduleStatus;
    subject?: string;
    dueBefore?: string;
  }
): Promise<{
  schedules: ReviewScheduleRecord[];
  overdueTasks?: OverdueStudyTaskItem[];
  todaySummary?: ReviewQueueTodaySummary;
}> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set('status', params.status);
  if (params?.subject) qs.set('subject', params.subject);
  if (params?.dueBefore) qs.set('dueBefore', params.dueBefore);
  const query = qs.toString();
  return apiFetch<{
    schedules: ReviewScheduleRecord[];
    overdueTasks?: OverdueStudyTaskItem[];
    todaySummary?: ReviewQueueTodaySummary;
  }>(`/api/study/review-schedule${query ? `?${query}` : ''}`, token);
}

export async function syncPendingReviewSchedules(
  token: string
): Promise<{ syncedCount: number; skippedCount: number }> {
  return apiFetch<{ syncedCount: number; skippedCount: number }>(
    '/api/study/review-schedule/sync-pending',
    token,
    {
      method: 'POST',
    }
  );
}

// 客观核验复习作答（支持纯文字、纯手写图片或图文结合）
export async function verifyReviewAnswer(
  token: string,
  scheduleId: string,
  payload: {
    answer_text?: string;
    imageBase64?: string;
    mimeType?: string;
    provider?: ProviderChoice;
  }
): Promise<VerifyReviewAnswerResponse> {
  return apiFetch<VerifyReviewAnswerResponse>(
    `/api/study/review-schedule/${encodeURIComponent(scheduleId)}/verify-answer`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function enqueueReviewSchedule(
  token: string,
  payload: {
    source_type: ReviewSourceType;
    source_id: string;
    due_date?: string;
  }
): Promise<{ schedule: ReviewScheduleRecord; already_exists: boolean }> {
  return apiFetch<{ schedule: ReviewScheduleRecord; already_exists: boolean }>(
    '/api/study/review-schedule/enqueue',
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

export async function updateReviewSchedule(
  token: string,
  id: string,
  payload: {
    status?: Extract<ReviewScheduleStatus, 'active' | 'paused' | 'archived'>;
    archived_reason?: string;
    due_date?: string;
  }
): Promise<{ schedule: ReviewScheduleRecord }> {
  return apiFetch<{ schedule: ReviewScheduleRecord }>(
    `/api/study/review-schedule/${encodeURIComponent(id)}`,
    token,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }
  );
}

export async function deleteReviewSchedule(
  token: string,
  id: string
): Promise<{ ok: boolean; id: string }> {
  return apiFetch<{ ok: boolean; id: string }>(
    `/api/study/review-schedule/${encodeURIComponent(id)}`,
    token,
    {
      method: 'DELETE',
    }
  );
}

export async function fetchReviewAttempts(
  token: string,
  params?: {
    scheduleId?: string;
    limit?: number;
  }
): Promise<{ attempts: ReviewAttemptRecord[] }> {
  const qs = new URLSearchParams();
  if (params?.scheduleId) qs.set('scheduleId', params.scheduleId);
  if (params?.limit) qs.set('limit', String(params.limit));
  const query = qs.toString();
  return apiFetch<{ attempts: ReviewAttemptRecord[] }>(
    `/api/study/review-attempts${query ? `?${query}` : ''}`,
    token
  );
}

export async function submitReviewAttempt(
  token: string,
  payload: {
    schedule_id: string;
    session_id?: string | null;
    practice_mode?: ReviewPracticeMode;
    outcome?: ReviewAttemptOutcome;
    rating?: ReviewRating;
    is_correct?: boolean | null;
    objective_verified?: boolean;
    objective_score?: number | null;
    objective_max_score?: number | null;
    duration_seconds?: number;
    client_attempt_id?: string;
    note?: string;
    study_date?: string;
  }
): Promise<{
  attempt: ReviewAttemptRecord;
  schedule: ReviewScheduleRecord;
  idempotent: boolean;
}> {
  return apiFetch<{
    attempt: ReviewAttemptRecord;
    schedule: ReviewScheduleRecord;
    idempotent: boolean;
  }>('/api/study/review-attempts', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function submitAttemptCorrection(
  token: string,
  attemptId: string,
  payload: {
    outcome?: ReviewAttemptOutcome;
    rating?: ReviewRating;
    is_correct?: boolean | null;
    objective_verified?: boolean;
    objective_score?: number | null;
    objective_max_score?: number | null;
    client_attempt_id?: string;
    note?: string;
  }
): Promise<{
  attempt: ReviewAttemptRecord;
  schedule: ReviewScheduleRecord | null;
  idempotent: boolean;
}> {
  return apiFetch<{
    attempt: ReviewAttemptRecord;
    schedule: ReviewScheduleRecord | null;
    idempotent: boolean;
  }>(`/api/study/review-attempts/${encodeURIComponent(attemptId)}/correction`, token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchStudyAnalytics(
  token: string,
  days = 14
): Promise<StudyAnalyticsResponse> {
  return apiFetch<StudyAnalyticsResponse>(
    `/api/study/analytics?days=${encodeURIComponent(String(days))}`,
    token
  );
}

export async function generateStudyQualityAiReport(
  token: string,
  payload: {
    days?: number;
    provider?: ProviderChoice;
    active_subjects?: string[];
  }
): Promise<StudyQualityAiReportResponse> {
  return apiFetch<StudyQualityAiReportResponse>('/api/study/analytics/ai-report', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchStudyGoalConfig(
  token: string
): Promise<{ goal: ExamGoalConfig }> {
  return apiFetch<{ goal: ExamGoalConfig }>('/api/study/goal-config', token);
}

export async function saveStudyGoalConfig(
  token: string,
  payload: Partial<ExamGoalConfig>
): Promise<{ goal: ExamGoalConfig }> {
  return apiFetch<{ goal: ExamGoalConfig }>('/api/study/goal-config', token, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
}

export async function evaluateStudyGoalGap(
  token: string,
  payload: {
    use_web?: boolean;
    provider?: ProviderChoice;
    active_subjects?: string[];
  }
): Promise<GoalGapEvaluationResponse> {
  return apiFetch<GoalGapEvaluationResponse>('/api/study/goal-gap-eval', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// 查询模考交卷成绩单记录
export async function fetchExamSubmissions(
  token: string,
  params?: {
    subject?: string;
    limit?: number;
  }
): Promise<{ submissions: ExamSubmissionRecord[] }> {
  const qs = new URLSearchParams();
  if (params?.subject) qs.set('subject', params.subject);
  if (params?.limit) qs.set('limit', String(params.limit));
  const query = qs.toString();
  return apiFetch<{ submissions: ExamSubmissionRecord[] }>(
    `/api/exam-submissions${query ? `?${query}` : ''}`,
    token
  );
}

// 保存并归档模考交卷成绩单
export async function saveExamSubmission(
  token: string,
  payload: {
    examId?: string;
    subject: string;
    source?: string;
    totalQuestions: number;
    correctCount: number;
    totalScore: number;
    maxScore: number;
    accuracyPct?: number;
    durationSeconds?: number;
    perQuestion?: ExamSubmissionPerQuestionItem[];
  }
): Promise<{ submission: ExamSubmissionRecord }> {
  return apiFetch<{ submission: ExamSubmissionRecord }>('/api/exam-submissions', token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// GAP-08：拉取分科考纲模块热力矩阵
export async function fetchSyllabusHeatmap(
  token: string
): Promise<SyllabusHeatmapResponse> {
  return apiFetch<SyllabusHeatmapResponse>('/api/study/syllabus-heatmap', token);
}

// GAP-10：读取历史持久化学习报告（学习质量周报 / 目标差距评估）
export async function fetchStudyReports(
  token: string,
  params?: {
    type?: StudyReportType;
    limit?: number;
  }
): Promise<{ reports: StudyReportRecord[]; tableMissing?: boolean }> {
  const qs = new URLSearchParams();
  if (params?.type) qs.set('type', params.type);
  if (params?.limit) qs.set('limit', String(params.limit));
  const query = qs.toString();
  return apiFetch<{ reports: StudyReportRecord[]; tableMissing?: boolean }>(
    `/api/study/reports${query ? `?${query}` : ''}`,
    token
  );
}

// GAP-10：删除单条持久化学习报告
export async function deleteStudyReport(
  token: string,
  id: string
): Promise<{ ok: boolean; id: string }> {
  return apiFetch<{ ok: boolean; id: string }>(
    `/api/study/reports/${encodeURIComponent(id)}`,
    token,
    {
      method: 'DELETE',
    }
  );
}

// GAP-06：为历年真题追加一刷/二刷/三刷打卡日志
export async function addPastExamPracticeLog(
  token: string,
  paperId: string,
  payload: {
    round: 1 | 2 | 3;
    date?: string;
    score: number;
    max_score: number;
    duration_minutes: number;
    note?: string;
    syncToSubmission?: boolean;
  }
): Promise<{
  paper: PastExamPaperRecord;
  log: PastExamPracticeLog;
  practiceLogs: PastExamPracticeLog[];
  submissionSynced?: boolean;
  submissionId?: string | null;
}> {
  return apiFetch(
    `/api/past-exams/${encodeURIComponent(paperId)}/practice-logs`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}

// GAP-06：删除历年真题单条打卡日志
export async function deletePastExamPracticeLog(
  token: string,
  paperId: string,
  logId: string
): Promise<{
  ok: boolean;
  paper: PastExamPaperRecord;
  practiceLogs: PastExamPracticeLog[];
}> {
  return apiFetch(
    `/api/past-exams/${encodeURIComponent(paperId)}/practice-logs/${encodeURIComponent(logId)}`,
    token,
    {
      method: 'DELETE',
    }
  );
}
