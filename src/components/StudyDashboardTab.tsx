import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CalendarDays,
  Check,
  CheckCircle2,
  Clock,
  Layers,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Target,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import {
  createStudyTask,
  deleteStudySession,
  deleteStudyTask,
  fetchReviewSchedules,
  fetchStudyAnalytics,
  fetchStudyPlans,
  fetchStudySessions,
  logManualStudySession,
  saveStudyPlan,
  updateStudyPlan,
  updateStudyTask,
} from '../lib/studyApi';
import { formatDurationClock, useStudySession } from '../hooks/useStudySession';
import {
  ReviewScheduleRecord,
  STUDY_UI_LABELS,
  StudyAnalyticsResponse,
  StudyPlanRecord,
  StudySessionActivityType,
  StudySessionRecord,
  StudyTaskRecord,
  StudyTaskStatus,
  StudyTaskType,
  SubjectConfig,
} from '../types';

interface StudyDashboardTabProps {
  token: string;
  subjects: SubjectConfig[];
  studySession: ReturnType<typeof useStudySession>;
  onOpenTodayReviewPlaceholder?: () => void;
  onNotify?: (type: 'success' | 'error', message: string) => void;
  onSchemaMissing?: () => void;
}

const ACTIVITY_OPTIONS: Array<{
  value: StudySessionActivityType;
  label: string;
  hint: string;
  barClass: string;
  dotClass: string;
}> = [
  {
    value: 'deep_study',
    label: '听课 / 阅读',
    hint: '看网课、精读教材或梳理讲义',
    barClass: 'bg-blue-600 dark:bg-blue-500',
    dotClass: 'bg-blue-600 dark:bg-blue-400',
  },
  {
    value: 'practice',
    label: '做题练习',
    hint: '刷题、套卷练习或专项巩固',
    barClass: 'bg-emerald-600 dark:bg-emerald-500',
    dotClass: 'bg-emerald-600 dark:bg-emerald-400',
  },
  {
    value: 'review',
    label: '复盘 / 回忆',
    hint: '错题整理、回忆复述或每日复盘',
    barClass: 'bg-amber-500 dark:bg-amber-400',
    dotClass: 'bg-amber-500 dark:bg-amber-400',
  },
  {
    value: 'mock_exam',
    label: '全真模考',
    hint: '限时模拟考试与全真检验',
    barClass: 'bg-indigo-600 dark:bg-indigo-400',
    dotClass: 'bg-indigo-600 dark:bg-indigo-400',
  },
];

const TASK_TYPE_OPTIONS: Array<{ value: StudyTaskType; label: string }> = [
  { value: 'study', label: '新学（听课/阅读）' },
  { value: 'practice', label: '做题练习' },
  { value: 'review', label: '复习巩固' },
  { value: 'summary', label: '复盘总结' },
  { value: 'mock_exam', label: '全真模考' },
];

function getChinaTodayDate(): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(new Date());
}

function buildPast7Dates(todayDate: string): string[] {
  const base = new Date(`${todayDate}T12:00:00Z`);
  const list: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(base);
    d.setUTCDate(d.getUTCDate() - i);
    list.push(d.toISOString().slice(0, 10));
  }
  return list;
}

function formatShortDate(dateStr: string): string {
  const [, m, d] = dateStr.split('-');
  return `${Number(m)}/${Number(d)}`;
}

function formatMinutesHuman(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  if (mins < 60) return `${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${h} 小时 ${rem} 分钟` : `${h} 小时`;
}

function getActivityLabel(type: StudySessionActivityType): string {
  return ACTIVITY_OPTIONS.find((item) => item.value === type)?.label || STUDY_UI_LABELS.activityType[type];
}

export const StudyDashboardTab: React.FC<StudyDashboardTabProps> = ({
  token,
  subjects,
  studySession,
  onOpenTodayReviewPlaceholder,
  onNotify,
  onSchemaMissing,
}) => {
  const todayDate = useMemo(() => getChinaTodayDate(), []);

  const subjectChoices = useMemo(() => {
    const enabled = subjects.filter((s) => s.enabled).map((s) => s.name);
    const base = enabled.length > 0 ? enabled : subjects.map((s) => s.name);
    const unique = Array.from(new Set(base.filter(Boolean)));
    if (!unique.includes('综合备考')) unique.push('综合备考');
    return unique;
  }, [subjects]);

  // Dashboard data state
  const [loadingData, setLoadingData] = useState(true);
  const [dataError, setDataError] = useState('');
  const [todayPlan, setTodayPlan] = useState<StudyPlanRecord | null>(null);
  const [todaySessions, setTodaySessions] = useState<StudySessionRecord[]>([]);
  const [dueSchedules, setDueSchedules] = useState<ReviewScheduleRecord[]>([]);
  const [analytics, setAnalytics] = useState<StudyAnalyticsResponse | null>(null);

  // Timer / Manual log mode
  const [timerPanelMode, setTimerPanelMode] = useState<'timer' | 'manual'>('timer');
  const [timerSubject, setTimerSubject] = useState<string>(() => subjectChoices[0] || '综合备考');
  const [timerActivityType, setTimerActivityType] = useState<StudySessionActivityType>('deep_study');
  const [timerTaskId, setTimerTaskId] = useState<string>('');
  const [timerTitle, setTimerTitle] = useState<string>('');

  // Manual backfill form state
  const [manualDate, setManualDate] = useState<string>(todayDate);
  const [manualDurationMode, setManualDurationMode] = useState<'duration' | 'range'>('duration');
  const [manualMinutes, setManualMinutes] = useState<string>('45');
  const [manualStartTime, setManualStartTime] = useState<string>('19:00');
  const [manualEndTime, setManualEndTime] = useState<string>('19:45');
  const [manualFocusScore, setManualFocusScore] = useState<number | null>(null);
  const [manualNote, setManualNote] = useState<string>('');
  const [manualSubmitting, setManualSubmitting] = useState(false);

  // Active session completion inputs
  const [sessionNote, setSessionNote] = useState<string>('');
  const [sessionFocusScore, setSessionFocusScore] = useState<number | null>(null);
  const [confirmAbortOpen, setConfirmAbortOpen] = useState(false);

  // Plan & task forms
  const [editingPlan, setEditingPlan] = useState(false);
  const [planTitleInput, setPlanTitleInput] = useState(`${todayDate} 学习计划`);
  const [planGoalInput, setPlanGoalInput] = useState('');
  const [planTargetMinutesInput, setPlanTargetMinutesInput] = useState('240');
  const [planBusy, setPlanBusy] = useState(false);

  const [newTaskSubject, setNewTaskSubject] = useState<string>(() => subjectChoices[0] || '综合备考');
  const [newTaskTitle, setNewTaskTitle] = useState('');
  const [newTaskType, setNewTaskType] = useState<StudyTaskType>('study');
  const [newTaskMinutes, setNewTaskMinutes] = useState('45');
  const [taskSubmitting, setTaskSubmitting] = useState(false);
  const [taskBusyIds, setTaskBusyIds] = useState<Record<string, boolean>>({});
  const [sessionDeleteBusyId, setSessionDeleteBusyId] = useState<string | null>(null);

  const planSubmitLockRef = useRef(false);
  const taskSubmitLockRef = useRef(false);
  const manualSubmitLockRef = useRef(false);

  useEffect(() => {
    if (!subjectChoices.includes(timerSubject)) {
      setTimerSubject(subjectChoices[0] || '综合备考');
    }
    if (!subjectChoices.includes(newTaskSubject)) {
      setNewTaskSubject(subjectChoices[0] || '综合备考');
    }
  }, [subjectChoices, timerSubject, newTaskSubject]);

  // Sync active session note/focus inputs cleanly if user refreshes while active
  useEffect(() => {
    if (studySession.session) {
      setSessionNote((prev) => (prev ? prev : studySession.session?.note || ''));
      setSessionFocusScore((prev) =>
        prev !== null ? prev : studySession.session?.focus_score ?? null
      );
      setConfirmAbortOpen(false);
    } else {
      setSessionNote('');
      setSessionFocusScore(null);
      setConfirmAbortOpen(false);
    }
  }, [studySession.session?.id]);

  const loadDashboardData = useCallback(async () => {
    if (!token) return;
    setLoadingData(true);
    setDataError('');
    try {
      const [plansRes, sessionsRes, schedRes, analyticsRes] = await Promise.all([
        fetchStudyPlans(token, { date: todayDate }),
        fetchStudySessions(token, { date: todayDate, limit: 100 }),
        fetchReviewSchedules(token, { status: 'active', dueBefore: todayDate }),
        fetchStudyAnalytics(token, 7),
      ]);

      const plan = plansRes.plans?.[0] || null;
      setTodayPlan(plan);
      if (plan) {
        setPlanTitleInput(plan.title || `${todayDate} 学习计划`);
        setPlanGoalInput(plan.goal_summary || '');
        setPlanTargetMinutesInput(String(plan.target_minutes || 240));
      }
      setTodaySessions(sessionsRes.sessions || []);
      setDueSchedules(schedRes.schedules || []);
      setAnalytics(analyticsRes);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '加载督学站数据失败';
      if (msg.includes('尚未初始化')) {
        onSchemaMissing?.();
      }
      setDataError(msg);
    } finally {
      setLoadingData(false);
    }
  }, [token, todayDate, onSchemaMissing]);

  useEffect(() => {
    void loadDashboardData();
  }, [loadDashboardData]);

  // Re-fetch today's sessions/tasks/analytics whenever the active timer transitions
  useEffect(() => {
    if (studySession.lastTransitionSeq > 0) {
      void loadDashboardData();
    }
  }, [studySession.lastTransitionSeq, loadDashboardData]);

  const tasks = useMemo(() => todayPlan?.tasks || [], [todayPlan]);

  // Live-accurate breakdown of today's study seconds across activity types
  const todayBreakdown = useMemo(() => {
    const byType: Record<StudySessionActivityType, number> = {
      deep_study: 0,
      practice: 0,
      review: 0,
      mock_exam: 0,
    };

    const active = studySession.session;
    let seenActive = false;

    for (const s of todaySessions) {
      const isCurrentActive = Boolean(active && s.id === active.id);
      const sec = isCurrentActive
        ? studySession.elapsedSeconds
        : Math.max(0, Number(s.accumulated_seconds) || 0);
      if (isCurrentActive) seenActive = true;
      if (s.activity_type in byType) {
        byType[s.activity_type] += sec;
      }
    }

    if (active && !seenActive && active.study_date === todayDate) {
      if (active.activity_type in byType) {
        byType[active.activity_type] += studySession.elapsedSeconds;
      }
    }

    const totalSeconds = Object.values(byType).reduce((sum, val) => sum + val, 0);
    return { byType, totalSeconds };
  }, [todaySessions, studySession.session, studySession.elapsedSeconds, todayDate]);

  // 7-day trend including live running delta for today
  const sevenDaySeries = useMemo(() => {
    const dates = buildPast7Dates(todayDate);
    const serverMap = new Map<string, number>();
    for (const item of analytics?.dailyMinutes || []) {
      serverMap.set(item.date, Number(item.minutes) || 0);
    }
    const liveTodayMin = Math.round(todayBreakdown.totalSeconds / 60);

    return dates.map((d) => {
      const baseMin = serverMap.get(d) || 0;
      const minutes = d === todayDate ? Math.max(baseMin, liveTodayMin) : baseMin;
      return {
        date: d,
        shortLabel: d === todayDate ? '今天' : formatShortDate(d),
        minutes,
      };
    });
  }, [analytics, todayDate, todayBreakdown.totalSeconds]);

  const sevenDayTotalMinutes = useMemo(
    () => sevenDaySeries.reduce((sum, item) => sum + item.minutes, 0),
    [sevenDaySeries]
  );

  const sevenDayActiveDays = useMemo(
    () => sevenDaySeries.filter((item) => item.minutes > 0).length,
    [sevenDaySeries]
  );

  const maxTrendMinutes = useMemo(
    () => Math.max(30, ...sevenDaySeries.map((d) => d.minutes)),
    [sevenDaySeries]
  );

  const completedTaskCount = useMemo(
    () => tasks.filter((t) => t.status === 'completed').length,
    [tasks]
  );

  const handleSelectTimerTask = (taskId: string) => {
    setTimerTaskId(taskId);
    if (!taskId) return;
    const found = tasks.find((t) => t.id === taskId);
    if (!found) return;
    setTimerSubject(found.subject);
    if (!timerTitle.trim()) {
      setTimerTitle(found.title);
    }
    if (found.task_type === 'practice') setTimerActivityType('practice');
    else if (found.task_type === 'review' || found.task_type === 'summary')
      setTimerActivityType('review');
    else if (found.task_type === 'mock_exam') setTimerActivityType('mock_exam');
    else setTimerActivityType('deep_study');
  };

  const handleStartTimer = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await studySession.startSession({
      task_id: timerTaskId || null,
      subject: timerSubject,
      activity_type: timerActivityType,
      title: timerTitle.trim(),
      study_date: todayDate,
    });
    if (res.ok) {
      setTimerTitle('');
      setTimerTaskId('');
    }
  };

  const manualRangePreviewMinutes = useMemo(() => {
    const startParts = manualStartTime.split(':');
    const endParts = manualEndTime.split(':');
    if (startParts.length !== 2 || endParts.length !== 2) return null;
    const sh = Number(startParts[0]);
    const sm = Number(startParts[1]);
    const eh = Number(endParts[0]);
    const em = Number(endParts[1]);
    if (
      !Number.isFinite(sh) ||
      !Number.isFinite(sm) ||
      !Number.isFinite(eh) ||
      !Number.isFinite(em)
    ) {
      return null;
    }
    const diff = eh * 60 + em - (sh * 60 + sm);
    return diff;
  }, [manualStartTime, manualEndTime]);

  const handleSubmitManualSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (manualSubmitLockRef.current) return;

    if (!manualDate || manualDate > todayDate) {
      onNotify?.('error', '补录日期不能晚于今天。');
      return;
    }

    let resolvedMinutes = 0;
    if (manualDurationMode === 'duration') {
      resolvedMinutes = Math.round(Number(manualMinutes));
      if (!Number.isFinite(resolvedMinutes) || resolvedMinutes < 1 || resolvedMinutes > 720) {
        onNotify?.('error', '手动补录时长需在 1 ~ 720 分钟之间。');
        return;
      }
    } else {
      if (
        manualRangePreviewMinutes === null ||
        manualRangePreviewMinutes < 1 ||
        manualRangePreviewMinutes > 720
      ) {
        onNotify?.('error', '结束时间必须晚于开始时间，且单次补录不超过 12 小时。');
        return;
      }
      resolvedMinutes = manualRangePreviewMinutes;
    }

    manualSubmitLockRef.current = true;
    setManualSubmitting(true);
    try {
      const res = await logManualStudySession(token, {
        task_id: manualDate === todayDate && timerTaskId ? timerTaskId : null,
        subject: timerSubject,
        activity_type: timerActivityType,
        title: timerTitle.trim() || undefined,
        study_date: manualDate,
        input_mode: manualDurationMode,
        duration_minutes: manualDurationMode === 'duration' ? resolvedMinutes : undefined,
        start_time: manualDurationMode === 'range' ? manualStartTime : undefined,
        end_time: manualDurationMode === 'range' ? manualEndTime : undefined,
        focus_score: manualFocusScore,
        note: manualNote.trim() || null,
      });

      if (res.duplicatePrevented) {
        onNotify?.('success', '已自动拦截 45 秒内重复提交，保留最近一条补录记录。');
      } else {
        onNotify?.(
          'success',
          `已补录 ${resolvedMinutes} 分钟（${timerSubject}），已同步至每日复盘与学习分析。`
        );
      }
      setTimerTitle('');
      setTimerTaskId('');
      setManualNote('');
      setManualFocusScore(null);
      await loadDashboardData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '手动补录学习时长失败';
      onNotify?.('error', msg);
    } finally {
      manualSubmitLockRef.current = false;
      setManualSubmitting(false);
    }
  };

  const handleStartTaskTimer = async (task: StudyTaskRecord) => {
    if (studySession.session) {
      onNotify?.('error', '当前已有进行中的专注计时，请先结束或放弃后再开启新任务计时。');
      return;
    }
    const mappedActivity: StudySessionActivityType =
      task.task_type === 'practice'
        ? 'practice'
        : task.task_type === 'review' || task.task_type === 'summary'
        ? 'review'
        : task.task_type === 'mock_exam'
        ? 'mock_exam'
        : 'deep_study';

    await studySession.startSession({
      task_id: task.id,
      subject: task.subject,
      activity_type: mappedActivity,
      title: task.title,
      study_date: todayDate,
    });
  };

  const handleSavePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (planSubmitLockRef.current) return;
    planSubmitLockRef.current = true;
    setPlanBusy(true);
    try {
      const targetMin = Math.min(960, Math.max(15, Math.round(Number(planTargetMinutesInput) || 240)));
      if (todayPlan) {
        const res = await updateStudyPlan(token, todayPlan.id, {
          title: planTitleInput.trim() || `${todayDate} 学习计划`,
          goal_summary: planGoalInput.trim(),
          target_minutes: targetMin,
        });
        setTodayPlan((prev) => (prev ? { ...res.plan, tasks: prev.tasks } : res.plan));
        onNotify?.('success', '今日计划已更新。');
      } else {
        const res = await saveStudyPlan(token, {
          plan_date: todayDate,
          title: planTitleInput.trim() || `${todayDate} 学习计划`,
          goal_summary: planGoalInput.trim(),
          target_minutes: targetMin,
          source: 'manual',
        });
        setTodayPlan(res.plan);
        onNotify?.('success', '已创建今日学习计划。');
      }
      setEditingPlan(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存今日学习计划失败';
      onNotify?.('error', msg);
    } finally {
      planSubmitLockRef.current = false;
      setPlanBusy(false);
    }
  };

  const handleAddTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (taskSubmitLockRef.current) return;
    const cleanTitle = newTaskTitle.trim();
    if (!cleanTitle) {
      onNotify?.('error', '请输入任务名称后再添加。');
      return;
    }

    taskSubmitLockRef.current = true;
    setTaskSubmitting(true);
    const plannedMin = Math.min(600, Math.max(5, Math.round(Number(newTaskMinutes) || 45)));

    try {
      if (todayPlan) {
        const res = await createStudyTask(token, todayPlan.id, {
          subject: newTaskSubject,
          title: cleanTitle,
          task_type: newTaskType,
          planned_minutes: plannedMin,
          sort_order: tasks.length,
        });
        setTodayPlan((prev) =>
          prev ? { ...prev, tasks: [...(prev.tasks || []), res.task] } : prev
        );
      } else {
        const res = await saveStudyPlan(token, {
          plan_date: todayDate,
          title: `${todayDate} 学习计划`,
          target_minutes: 240,
          source: 'manual',
          tasks: [
            {
              subject: newTaskSubject,
              title: cleanTitle,
              task_type: newTaskType,
              planned_minutes: plannedMin,
              sort_order: 0,
            },
          ],
        });
        setTodayPlan(res.plan);
      }

      setNewTaskTitle('');
      onNotify?.('success', `已添加任务「${cleanTitle}」。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '添加任务失败，请重试。';
      onNotify?.('error', msg);
    } finally {
      taskSubmitLockRef.current = false;
      setTaskSubmitting(false);
    }
  };

  const handleUpdateTaskStatus = async (task: StudyTaskRecord, nextStatus: StudyTaskStatus) => {
    if (taskBusyIds[task.id]) return;
    setTaskBusyIds((prev) => ({ ...prev, [task.id]: true }));
    try {
      const res = await updateStudyTask(token, task.id, { status: nextStatus });
      setTodayPlan((prev) =>
        prev
          ? {
              ...prev,
              tasks: (prev.tasks || []).map((t) => (t.id === task.id ? res.task : t)),
            }
          : prev
      );
      onNotify?.('success', `任务状态已更新为「${STUDY_UI_LABELS.taskStatus[nextStatus]}」。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '更新任务状态失败';
      onNotify?.('error', msg);
    } finally {
      setTaskBusyIds((prev) => ({ ...prev, [task.id]: false }));
    }
  };

  const handleDeleteTask = async (task: StudyTaskRecord) => {
    if (taskBusyIds[task.id]) return;
    setTaskBusyIds((prev) => ({ ...prev, [task.id]: true }));
    try {
      await deleteStudyTask(token, task.id);
      setTodayPlan((prev) =>
        prev
          ? {
              ...prev,
              tasks: (prev.tasks || []).filter((t) => t.id !== task.id),
            }
          : prev
      );
      if (timerTaskId === task.id) setTimerTaskId('');
      onNotify?.('success', `已删除任务「${task.title}」。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '删除任务失败';
      onNotify?.('error', msg);
    } finally {
      setTaskBusyIds((prev) => ({ ...prev, [task.id]: false }));
    }
  };

  const handleDeleteSessionRecord = async (sess: StudySessionRecord) => {
    if (sessionDeleteBusyId) return;
    setSessionDeleteBusyId(sess.id);
    try {
      await deleteStudySession(token, sess.id);
      setTodaySessions((prev) => prev.filter((item) => item.id !== sess.id));
      await loadDashboardData();
      onNotify?.('success', '已删除该条计时记录。');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '删除计时记录失败';
      onNotify?.('error', msg);
    } finally {
      setSessionDeleteBusyId(null);
    }
  };

  const activeSession = studySession.session;
  const finishedTodaySessions = useMemo(
    () => todaySessions.filter((s) => s.status === 'completed' || s.status === 'aborted'),
    [todaySessions]
  );

  return (
    <div className="space-y-5">
      {/* Top 4-KPI Summary Strip (Real DB stats only, tabular numerals) */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4" aria-label="今日学习概览">
        <div className="academic-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <span>今日有效学习</span>
            <Clock className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] tabular-nums">
            {formatMinutesHuman(Math.round(todayBreakdown.totalSeconds / 60))}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {todaySessions.length > 0
              ? `今日共 ${todaySessions.length} 段专注记录`
              : '尚未开始今日计时'}
          </div>
        </div>

        <div className="academic-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <span>今日任务完成</span>
            <Target className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] tabular-nums">
            {completedTaskCount} / {tasks.length}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {todayPlan
              ? `计划目标 ${formatMinutesHuman(todayPlan.target_minutes)}`
              : '尚未制定今日学习计划'}
          </div>
        </div>

        <div className="academic-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <span>今日待复习到期</span>
            <RotateCcw className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] tabular-nums">
            {dueSchedules.length} 项
          </div>
          <div className="text-[11px] text-[var(--text-muted)] flex items-center justify-between gap-2">
            <span className="truncate">
              {dueSchedules.length > 0
                ? `优先：${dueSchedules[0].knowledge_point || dueSchedules[0].subject}`
                : '今日无到期复习项'}
            </span>
            {onOpenTodayReviewPlaceholder && (
              <button
                type="button"
                onClick={onOpenTodayReviewPlaceholder}
                className="text-[var(--accent-text)] hover:underline shrink-0"
              >
                查看
              </button>
            )}
          </div>
        </div>

        <div className="academic-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <span>近 7 天累计</span>
            <TrendingUp className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] tabular-nums">
            {formatMinutesHuman(sevenDayTotalMinutes)}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {sevenDayActiveDays > 0 ? `近 7 天活跃 ${sevenDayActiveDays} 天` : '等待首次专注记录'}
          </div>
        </div>
      </section>

      {dataError && (
        <div className="academic-card rounded-2xl p-3.5 border-red-300 dark:border-red-800/70 flex flex-wrap items-center justify-between gap-3 text-xs text-red-700 dark:text-red-300">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{dataError}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadDashboardData()}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-300 dark:border-red-700 hover:bg-red-50 dark:hover:bg-red-950/30 font-medium shrink-0"
          >
            <RefreshCw className="w-3 h-3" />
            重新加载
          </button>
        </div>
      )}

      {/* Main 2-Column Workspace: Left = Focus Timer + Breakdown, Right = Plan/Tasks + 7-Day Trend */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left Column */}
        <div className="lg:col-span-5 space-y-5">
          {/* Focus Study Timer & Manual Duration Log Card */}
          <section className="academic-card rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div>
                <h2 className="text-base font-semibold text-[var(--text-primary)]">
                  {timerPanelMode === 'manual' ? '手动补录学习时长' : '专注学习计时器'}
                </h2>
                <p className="text-xs text-[var(--text-muted)]">
                  {timerPanelMode === 'manual'
                    ? '离线自习或忘开计时时补录，自动计入复盘与分析'
                    : '刷新自动恢复 · 暂停及休眠时段不计入有效时长'}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {activeSession && (
                  <span
                    className={`inline-flex items-center gap-1 text-xs font-semibold whitespace-nowrap ${
                      activeSession.status === 'running'
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : 'text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {activeSession.status === 'running' ? (
                      <Play className="w-3 h-3 fill-current" />
                    ) : (
                      <Pause className="w-3 h-3" />
                    )}
                    {STUDY_UI_LABELS.sessionStatus[activeSession.status]}
                  </span>
                )}

                <div className="inline-flex items-center p-0.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                  <button
                    type="button"
                    onClick={() => setTimerPanelMode('timer')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                      timerPanelMode === 'timer'
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    在线计时
                  </button>
                  <button
                    type="button"
                    onClick={() => setTimerPanelMode('manual')}
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                      timerPanelMode === 'manual'
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    手动补录
                  </button>
                </div>
              </div>
            </div>

            {timerPanelMode === 'timer' && studySession.error && (
              <div className="rounded-xl p-3 border border-red-300 dark:border-red-800/70 bg-red-50/70 dark:bg-red-950/30 text-xs text-red-700 dark:text-red-300 flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{studySession.error}</span>
                </div>
                <button
                  type="button"
                  onClick={studySession.clearError}
                  className="text-[11px] underline shrink-0"
                >
                  知道了
                </button>
              </div>
            )}

            {timerPanelMode === 'timer' && studySession.pauseNotice && (
              <div className="rounded-xl p-3 border border-amber-300 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 text-xs text-amber-800 dark:text-amber-200 flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{studySession.pauseNotice}</span>
                </div>
                <button
                  type="button"
                  onClick={studySession.clearPauseNotice}
                  className="text-[11px] underline shrink-0"
                >
                  关闭
                </button>
              </div>
            )}

            {timerPanelMode === 'manual' ? (
              <form onSubmit={handleSubmitManualSession} className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1 block">
                    <span className="text-xs font-medium text-[var(--text-secondary)]">科目</span>
                    <select
                      value={timerSubject}
                      onChange={(e) => setTimerSubject(e.target.value)}
                      className="academic-input w-full px-3 py-2 rounded-xl text-xs min-h-[40px]"
                    >
                      {subjectChoices.map((subj) => (
                        <option key={subj} value={subj}>
                          {subj}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1 block">
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                      学习日期（支持近 180 天补录）
                    </span>
                    <input
                      type="date"
                      value={manualDate}
                      max={todayDate}
                      onChange={(e) => setManualDate(e.target.value)}
                      className="academic-input w-full px-3 py-2 rounded-xl text-xs min-h-[40px] tabular-nums"
                    />
                  </label>
                </div>

                {manualDate === todayDate && tasks.length > 0 && (
                  <label className="space-y-1 block">
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                      关联今日任务（可选，自动累加已完成时长）
                    </span>
                    <select
                      value={timerTaskId}
                      onChange={(e) => handleSelectTimerTask(e.target.value)}
                      className="academic-input w-full px-3 py-2 rounded-xl text-xs min-h-[40px]"
                    >
                      <option value="">不关联（自由学习）</option>
                      {tasks.map((task) => (
                        <option key={task.id} value={task.id}>
                          [{task.subject}] {task.title}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-[var(--text-secondary)] block">
                    学习类型
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {ACTIVITY_OPTIONS.map((opt) => {
                      const active = timerActivityType === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setTimerActivityType(opt.value)}
                          title={opt.hint}
                          className={`min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-medium border text-left transition-colors whitespace-nowrap ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Duration or Time Range switcher */}
                <div className="academic-subtle rounded-xl p-3 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                      录入方式
                    </span>
                    <div className="inline-flex items-center gap-1 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setManualDurationMode('duration')}
                        className={`px-2 py-1 rounded-lg font-medium transition-colors ${
                          manualDurationMode === 'duration'
                            ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        直接填分钟
                      </button>
                      <button
                        type="button"
                        onClick={() => setManualDurationMode('range')}
                        className={`px-2 py-1 rounded-lg font-medium transition-colors ${
                          manualDurationMode === 'range'
                            ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                        }`}
                      >
                        起止时段
                      </button>
                    </div>
                  </div>

                  {manualDurationMode === 'duration' ? (
                    <div className="space-y-2">
                      <div className="flex items-center gap-2">
                        <input
                          type="number"
                          min={1}
                          max={720}
                          value={manualMinutes}
                          onChange={(e) => setManualMinutes(e.target.value)}
                          className="academic-input w-28 px-3 py-2 rounded-xl text-xs font-mono tabular-nums min-h-[38px]"
                        />
                        <span className="text-xs text-[var(--text-muted)]">分钟（1 ~ 720）</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {[25, 45, 60, 90, 120].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setManualMinutes(String(preset))}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-mono tabular-nums border transition-colors ${
                              Number(manualMinutes) === preset
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            {preset}m
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <div className="grid grid-cols-2 gap-2">
                        <label className="space-y-1 block">
                          <span className="text-[11px] text-[var(--text-muted)]">开始时间</span>
                          <input
                            type="time"
                            value={manualStartTime}
                            onChange={(e) => setManualStartTime(e.target.value)}
                            className="academic-input w-full px-2.5 py-1.5 rounded-xl text-xs tabular-nums min-h-[38px]"
                          />
                        </label>
                        <label className="space-y-1 block">
                          <span className="text-[11px] text-[var(--text-muted)]">结束时间</span>
                          <input
                            type="time"
                            value={manualEndTime}
                            onChange={(e) => setManualEndTime(e.target.value)}
                            className="academic-input w-full px-2.5 py-1.5 rounded-xl text-xs tabular-nums min-h-[38px]"
                          />
                        </label>
                      </div>
                      <div className="text-[11px] tabular-nums">
                        {manualRangePreviewMinutes !== null &&
                        manualRangePreviewMinutes >= 1 &&
                        manualRangePreviewMinutes <= 720 ? (
                          <span className="text-[var(--accent-text)] font-medium">
                            自动计算时长：{formatMinutesHuman(manualRangePreviewMinutes)}
                          </span>
                        ) : (
                          <span className="text-red-600 dark:text-red-400">
                            结束时间需晚于开始时间且不超过 12 小时
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <label className="space-y-1 block">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    学习内容 / 知识点（可选）
                  </span>
                  <input
                    type="text"
                    value={timerTitle}
                    onChange={(e) => setTimerTitle(e.target.value)}
                    placeholder="例如：图书馆自习高数真题 / 线下背诵肖四"
                    maxLength={200}
                    className="academic-input w-full px-3 py-2 rounded-xl text-xs min-h-[38px]"
                  />
                </label>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-[var(--text-secondary)]">专注度自评（可选）</span>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((score) => (
                      <button
                        key={score}
                        type="button"
                        onClick={() =>
                          setManualFocusScore((prev) => (prev === score ? null : score))
                        }
                        className={`min-h-[30px] min-w-[30px] px-2 rounded-lg text-xs font-mono tabular-nums border transition-colors ${
                          manualFocusScore === score
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-white font-semibold'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        {score}
                      </button>
                    ))}
                  </div>
                </div>

                <input
                  type="text"
                  value={manualNote}
                  onChange={(e) => setManualNote(e.target.value)}
                  placeholder="补充备注（可选，保存后自动标记为手动补录）"
                  maxLength={180}
                  className="academic-input w-full px-3 py-2 rounded-xl text-xs min-h-[38px]"
                />

                <button
                  type="submit"
                  disabled={manualSubmitting}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                >
                  {manualSubmitting ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Plus className="w-4 h-4" />
                  )}
                  保存补录学习时长
                </button>
              </form>
            ) : studySession.loading && !activeSession ? (
              <div className="py-8 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                <span>正在同步计时状态...</span>
              </div>
            ) : activeSession ? (
              <div className="space-y-4">
                <div className="academic-subtle rounded-2xl p-5 text-center space-y-2">
                  <div className="font-mono tabular-nums text-4xl sm:text-5xl font-bold tracking-tight text-[var(--text-primary)]">
                    {formatDurationClock(studySession.elapsedSeconds)}
                  </div>
                  <div className="text-xs text-[var(--text-secondary)] flex flex-wrap items-center justify-center gap-1.5">
                    <span className="font-medium text-[var(--text-primary)]">
                      {activeSession.subject}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{getActivityLabel(activeSession.activity_type)}</span>
                    {activeSession.title && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="truncate max-w-[220px]">{activeSession.title}</span>
                      </>
                    )}
                  </div>
                </div>

                {/* Optional note & focus score before saving */}
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-[var(--text-secondary)]">专注度自评（可选）</span>
                    <div className="flex items-center gap-1">
                      {[1, 2, 3, 4, 5].map((score) => (
                        <button
                          key={score}
                          type="button"
                          onClick={() =>
                            setSessionFocusScore((prev) => (prev === score ? null : score))
                          }
                          className={`min-h-[32px] min-w-[32px] px-2 rounded-lg text-xs font-mono tabular-nums border transition-colors ${
                            sessionFocusScore === score
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-white font-semibold'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          {score}
                        </button>
                      ))}
                    </div>
                  </div>

                  <input
                    type="text"
                    value={sessionNote}
                    onChange={(e) => setSessionNote(e.target.value)}
                    placeholder="备注本段学习收获或卡点（可选，结束时随记录保存）"
                    maxLength={200}
                    className="academic-input w-full px-3 py-2 rounded-xl text-xs"
                  />
                </div>

                {/* Timer Controls */}
                <div className="flex flex-wrap items-center gap-2">
                  {activeSession.status === 'running' ? (
                    <button
                      type="button"
                      disabled={Boolean(studySession.actionBusy)}
                      onClick={() => void studySession.pauseSession()}
                      className="flex-1 min-h-[42px] px-4 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 whitespace-nowrap"
                    >
                      {studySession.actionBusy === 'pause' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Pause className="w-3.5 h-3.5" />
                      )}
                      暂停计时
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={Boolean(studySession.actionBusy)}
                      onClick={() => void studySession.resumeSession()}
                      className="flex-1 min-h-[42px] px-4 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 whitespace-nowrap"
                    >
                      {studySession.actionBusy === 'resume' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      继续计时
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={Boolean(studySession.actionBusy)}
                    onClick={() =>
                      void studySession.completeSession({
                        focus_score: sessionFocusScore,
                        note: sessionNote.trim() || null,
                      })
                    }
                    className="flex-1 min-h-[42px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 whitespace-nowrap"
                  >
                    {studySession.actionBusy === 'complete' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Square className="w-3.5 h-3.5 fill-current" />
                    )}
                    结束并保存
                  </button>
                </div>

                {!confirmAbortOpen ? (
                  <div className="flex items-center justify-end">
                    <button
                      type="button"
                      disabled={Boolean(studySession.actionBusy)}
                      onClick={() => setConfirmAbortOpen(true)}
                      className="text-[11px] text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 transition-colors"
                    >
                      放弃本次计时
                    </button>
                  </div>
                ) : (
                  <div className="rounded-xl p-2.5 border border-[var(--border-subtle)] bg-[var(--bg-subtle)] flex items-center justify-between gap-2 text-xs">
                    <span className="text-[var(--text-secondary)]">确认中止并放弃本次计时？</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => setConfirmAbortOpen(false)}
                        className="px-2.5 py-1 rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(studySession.actionBusy)}
                        onClick={() => void studySession.abortSession()}
                        className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white font-medium disabled:opacity-50"
                      >
                        {studySession.actionBusy === 'abort' ? '处理中...' : '确认放弃'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <form onSubmit={handleStartTimer} className="space-y-3.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1 block">
                    <span className="text-xs font-medium text-[var(--text-secondary)]">科目</span>
                    <select
                      value={timerSubject}
                      onChange={(e) => setTimerSubject(e.target.value)}
                      className="academic-input w-full px-3 py-2 rounded-xl text-xs min-h-[40px]"
                    >
                      {subjectChoices.map((subj) => (
                        <option key={subj} value={subj}>
                          {subj}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1 block">
                    <span className="text-xs font-medium text-[var(--text-secondary)]">
                      关联今日任务（可选）
                    </span>
                    <select
                      value={timerTaskId}
                      onChange={(e) => handleSelectTimerTask(e.target.value)}
                      className="academic-input w-full px-3 py-2 rounded-xl text-xs min-h-[40px]"
                    >
                      <option value="">不关联（自由学习）</option>
                      {tasks.map((task) => (
                        <option key={task.id} value={task.id}>
                          [{task.subject}] {task.title}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-[var(--text-secondary)] block">
                    学习类型
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    {ACTIVITY_OPTIONS.map((opt) => {
                      const active = timerActivityType === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setTimerActivityType(opt.value)}
                          title={opt.hint}
                          className={`min-h-[40px] px-3 py-2 rounded-xl text-xs font-medium border text-left transition-colors whitespace-nowrap ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="space-y-1 block">
                  <span className="text-xs font-medium text-[var(--text-secondary)]">
                    学习内容 / 知识点（可选）
                  </span>
                  <input
                    type="text"
                    value={timerTitle}
                    onChange={(e) => setTimerTitle(e.target.value)}
                    placeholder="例如：高数中值定理证明题 / 政治马原第二章"
                    maxLength={200}
                    className="academic-input w-full px-3 py-2 rounded-xl text-xs min-h-[40px]"
                  />
                </label>

                <button
                  type="submit"
                  disabled={Boolean(studySession.actionBusy)}
                  className="w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                >
                  {studySession.actionBusy === 'start' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Play className="w-4 h-4 fill-current" />
                  )}
                  开始专注计时
                </button>
              </form>
            )}
          </section>

          {/* Today's Time Allocation by Activity Type */}
          <section className="academic-card rounded-2xl p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">今日学习类型占比</h2>
              <span className="text-xs text-[var(--text-muted)] tabular-nums">
                {formatMinutesHuman(Math.round(todayBreakdown.totalSeconds / 60))}
              </span>
            </div>

            {todayBreakdown.totalSeconds === 0 ? (
              <div className="py-5 text-center space-y-1.5">
                <Layers className="w-5 h-5 mx-auto text-[var(--text-muted)]" />
                <p className="text-xs text-[var(--text-muted)]">
                  今日尚无已计时的学习记录，开始一次计时后将自动统计听课/阅读、做题、复盘与模考占比。
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="h-2.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden flex">
                  {ACTIVITY_OPTIONS.map((opt) => {
                    const sec = todayBreakdown.byType[opt.value] || 0;
                    if (sec <= 0) return null;
                    const pct = (sec / todayBreakdown.totalSeconds) * 100;
                    return (
                      <div
                        key={opt.value}
                        className={`h-full ${opt.barClass}`}
                        style={{ width: `${pct}%` }}
                        title={`${opt.label}：${Math.round(sec / 60)} 分钟 (${Math.round(pct)}%)`}
                      />
                    );
                  })}
                </div>

                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  {ACTIVITY_OPTIONS.map((opt) => {
                    const sec = todayBreakdown.byType[opt.value] || 0;
                    const mins = Math.round(sec / 60);
                    const pct =
                      todayBreakdown.totalSeconds > 0
                        ? Math.round((sec / todayBreakdown.totalSeconds) * 100)
                        : 0;
                    return (
                      <div
                        key={opt.value}
                        className="flex items-center justify-between gap-2 py-1 border-b border-[var(--border-subtle)]/70 last:border-b-0"
                      >
                        <div className="flex items-center gap-1.5 min-w-0 text-[var(--text-secondary)]">
                          <span className={`w-2 h-2 rounded-xs shrink-0 ${opt.dotClass}`} />
                          <span className="truncate">{opt.label}</span>
                        </div>
                        <span className="font-mono tabular-nums text-[var(--text-primary)] shrink-0">
                          {mins}m · {pct}%
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Right Column */}
        <div className="lg:col-span-7 space-y-5">
          {/* Today's Plan & Sub-tasks */}
          <section className="academic-card rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-0.5 min-w-0">
                <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                  <CalendarDays className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                  <span className="tabular-nums">{todayDate}</span>
                  {todayPlan && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        目标 {formatMinutesHuman(todayPlan.target_minutes)}
                      </span>
                    </>
                  )}
                </div>
                <h2 className="text-base font-semibold text-[var(--text-primary)] truncate">
                  {todayPlan ? todayPlan.title : '今日学习计划与任务清单'}
                </h2>
                {todayPlan?.goal_summary && (
                  <p className="text-xs text-[var(--text-secondary)]">{todayPlan.goal_summary}</p>
                )}
              </div>

              <button
                type="button"
                onClick={() => setEditingPlan((prev) => !prev)}
                className="min-h-[36px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] transition-colors whitespace-nowrap shrink-0"
              >
                {editingPlan ? '收起计划设置' : todayPlan ? '编辑今日目标' : '设置今日计划'}
              </button>
            </div>

            {editingPlan && (
              <form
                onSubmit={handleSavePlan}
                className="academic-subtle rounded-xl p-3.5 space-y-3"
              >
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <label className="sm:col-span-2 space-y-1 block">
                    <span className="text-[11px] text-[var(--text-secondary)]">计划标题</span>
                    <input
                      type="text"
                      value={planTitleInput}
                      onChange={(e) => setPlanTitleInput(e.target.value)}
                      maxLength={120}
                      className="academic-input w-full px-3 py-1.5 rounded-xl text-xs min-h-[38px]"
                    />
                  </label>
                  <label className="space-y-1 block">
                    <span className="text-[11px] text-[var(--text-secondary)]">目标总时长（分钟）</span>
                    <input
                      type="number"
                      min={15}
                      max={960}
                      value={planTargetMinutesInput}
                      onChange={(e) => setPlanTargetMinutesInput(e.target.value)}
                      className="academic-input w-full px-3 py-1.5 rounded-xl text-xs min-h-[38px] tabular-nums"
                    />
                  </label>
                </div>

                <label className="space-y-1 block">
                  <span className="text-[11px] text-[var(--text-secondary)]">今日核心目标（可选）</span>
                  <input
                    type="text"
                    value={planGoalInput}
                    onChange={(e) => setPlanGoalInput(e.target.value)}
                    placeholder="例如：吃透定积分反常积分判别法 + 精读 2 篇阅读真题"
                    maxLength={400}
                    className="academic-input w-full px-3 py-1.5 rounded-xl text-xs min-h-[38px]"
                  />
                </label>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEditingPlan(false)}
                    className="px-3 py-1.5 rounded-lg text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={planBusy}
                    className="min-h-[36px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {planBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {todayPlan ? '保存计划修改' : '创建今日计划'}
                  </button>
                </div>
              </form>
            )}

            {/* Inline Quick Add Task Form */}
            <form onSubmit={handleAddTask} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <select
                value={newTaskSubject}
                onChange={(e) => setNewTaskSubject(e.target.value)}
                aria-label="任务科目"
                className="academic-input sm:col-span-3 px-2.5 py-2 rounded-xl text-xs min-h-[40px]"
              >
                {subjectChoices.map((subj) => (
                  <option key={subj} value={subj}>
                    {subj}
                  </option>
                ))}
              </select>

              <input
                type="text"
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                placeholder="输入待办子任务，例如：完成线代第 3 章 15 道错题重做"
                maxLength={200}
                className="academic-input sm:col-span-4 px-3 py-2 rounded-xl text-xs min-h-[40px]"
              />

              <select
                value={newTaskType}
                onChange={(e) => setNewTaskType(e.target.value as StudyTaskType)}
                aria-label="任务类型"
                className="academic-input sm:col-span-2 px-2 py-2 rounded-xl text-xs min-h-[40px]"
              >
                {TASK_TYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <div className="sm:col-span-3 flex items-center gap-1.5">
                <input
                  type="number"
                  min={5}
                  max={600}
                  step={5}
                  value={newTaskMinutes}
                  onChange={(e) => setNewTaskMinutes(e.target.value)}
                  aria-label="预计分钟"
                  className="academic-input w-20 px-2.5 py-2 rounded-xl text-xs min-h-[40px] tabular-nums"
                />
                <button
                  type="submit"
                  disabled={taskSubmitting}
                  className="flex-1 min-h-[40px] px-3 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1 transition-colors disabled:opacity-50 whitespace-nowrap"
                >
                  {taskSubmitting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Plus className="w-3.5 h-3.5" />
                  )}
                  添加
                </button>
              </div>
            </form>

            {/* Task List / Loading / Empty State */}
            {loadingData ? (
              <div className="py-6 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
                <span>正在加载今日任务清单...</span>
              </div>
            ) : tasks.length === 0 ? (
              <div className="py-7 text-center border-t border-[var(--border-subtle)] space-y-2">
                <BookOpen className="w-5 h-5 mx-auto text-[var(--text-muted)]" />
                <div className="text-xs font-medium text-[var(--text-secondary)]">
                  {todayPlan ? '今日计划还没有拆分子任务' : '今天还没有创建学习计划与任务'}
                </div>
                <p className="text-[11px] text-[var(--text-muted)] max-w-md mx-auto">
                  直接在上方输入任务并点击「添加」，系统会自动为你创建今日学习计划并记录每项任务的预计与实际专注时长。
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                {tasks.map((task) => {
                  const busy = Boolean(taskBusyIds[task.id]);
                  const isDone = task.status === 'completed';
                  const isRunningThisTask = activeSession?.task_id === task.id;
                  return (
                    <div
                      key={task.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void handleUpdateTaskStatus(task, isDone ? 'pending' : 'completed')
                          }
                          aria-label={isDone ? '标为未完成' : '标为已完成'}
                          className={`mt-0.5 w-5 h-5 rounded-md border flex items-center justify-center shrink-0 transition-colors ${
                            isDone
                              ? 'border-emerald-600 bg-emerald-600 text-white'
                              : 'border-[var(--border-strong)] bg-[var(--bg-surface)] hover:border-[var(--accent)]'
                          }`}
                        >
                          {busy ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : isDone ? (
                            <Check className="w-3.5 h-3.5" />
                          ) : null}
                        </button>

                        <div className="min-w-0 space-y-0.5">
                          <div
                            className={`text-sm font-medium break-words ${
                              isDone
                                ? 'line-through text-[var(--text-muted)]'
                                : 'text-[var(--text-primary)]'
                            }`}
                          >
                            {task.title}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                            <span>{task.subject}</span>
                            <span aria-hidden="true">·</span>
                            <span>{STUDY_UI_LABELS.taskType[task.task_type]}</span>
                            <span aria-hidden="true">·</span>
                            <span>预计 {task.planned_minutes} 分钟</span>
                            {task.completed_minutes > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-emerald-700 dark:text-emerald-300">
                                  已投入 {task.completed_minutes} 分钟
                                </span>
                              </>
                            )}
                            {isRunningThisTask && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-[var(--accent-text)] font-medium">
                                  当前计时关联中
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 pl-7 sm:pl-0 shrink-0">
                        <select
                          value={task.status}
                          disabled={busy}
                          onChange={(e) =>
                            void handleUpdateTaskStatus(task, e.target.value as StudyTaskStatus)
                          }
                          aria-label="切换任务状态"
                          className="academic-input px-2 py-1 rounded-lg text-[11px] min-h-[32px]"
                        >
                          <option value="pending">待开始</option>
                          <option value="in_progress">进行中</option>
                          <option value="completed">已完成</option>
                          <option value="skipped">已跳过</option>
                        </select>

                        {!isDone && !isRunningThisTask && (
                          <button
                            type="button"
                            disabled={Boolean(activeSession) || Boolean(studySession.actionBusy)}
                            onClick={() => void handleStartTaskTimer(task)}
                            title={
                              activeSession
                                ? '请先结束当前进行中的计时'
                                : '围绕该任务开始专注计时'
                            }
                            className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--accent-text)] inline-flex items-center gap-1 disabled:opacity-45 whitespace-nowrap"
                          >
                            <Play className="w-3 h-3" />
                            计时
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeleteTask(task)}
                          aria-label={`删除任务 ${task.title}`}
                          className="min-h-[32px] min-w-[32px] p-1.5 rounded-lg text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-45"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 7-Day Study Duration Trend */}
          <section className="academic-card rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">最近 7 天学习趋势</h2>
                <p className="text-xs text-[var(--text-muted)]">
                  按每日有效专注时长汇总（不含暂停与未保存时段）
                </p>
              </div>
              <span className="text-xs font-mono tabular-nums text-[var(--text-secondary)]">
                合计 {sevenDayTotalMinutes} 分钟
              </span>
            </div>

            {sevenDayTotalMinutes === 0 ? (
              <div className="py-6 text-center space-y-1.5 border-t border-[var(--border-subtle)]">
                <TrendingUp className="w-5 h-5 mx-auto text-[var(--text-muted)]" />
                <p className="text-xs text-[var(--text-muted)]">
                  最近 7 天暂无已保存的专注计时，完成第一次学习计时后将在此呈现每日学习曲线。
                </p>
              </div>
            ) : (
              <div className="pt-2">
                <div className="grid grid-cols-7 gap-2 items-end h-36">
                  {sevenDaySeries.map((day) => {
                    const ratio = day.minutes > 0 ? Math.max(0.08, day.minutes / maxTrendMinutes) : 0;
                    const isToday = day.date === todayDate;
                    return (
                      <div key={day.date} className="flex flex-col items-center gap-1.5 h-full justify-end">
                        <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                          {day.minutes > 0 ? `${day.minutes}m` : '0'}
                        </span>
                        <div className="w-full max-w-[34px] flex-1 flex items-end">
                          <div
                            className={`w-full rounded-t-lg transition-all duration-300 ${
                              day.minutes === 0
                                ? 'h-[3px] bg-[var(--border-subtle)]'
                                : isToday
                                ? 'bg-[var(--accent)]'
                                : 'bg-[var(--accent)]/60'
                            }`}
                            style={day.minutes > 0 ? { height: `${Math.round(ratio * 100)}%` } : undefined}
                            title={`${day.date}：${day.minutes} 分钟`}
                          />
                        </div>
                        <span
                          className={`text-[11px] tabular-nums whitespace-nowrap ${
                            isToday
                              ? 'font-semibold text-[var(--accent-text)]'
                              : 'text-[var(--text-muted)]'
                          }`}
                        >
                          {day.shortLabel}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Today's Completed / Manual / Aborted Session History */}
            {finishedTodaySessions.length > 0 && (
              <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2">
                <div className="text-xs font-medium text-[var(--text-secondary)]">
                  今日已记录学习时段（{finishedTodaySessions.length} 条）
                </div>
                <div className="divide-y divide-[var(--border-subtle)]">
                  {finishedTodaySessions.slice(0, 6).map((sess) => {
                    const mins = Math.round((Number(sess.accumulated_seconds) || 0) / 60);
                    const isManual =
                      typeof sess.note === 'string' && sess.note.startsWith('[手动补录]');
                    const cleanNote = isManual
                      ? sess.note!.replace(/^\[手动补录\]\s*/, '')
                      : sess.note;
                    return (
                      <div
                        key={sess.id}
                        className="py-2 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-1.5 text-[var(--text-primary)] font-medium truncate">
                            <CheckCircle2
                              className={`w-3.5 h-3.5 shrink-0 ${
                                sess.status === 'completed'
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-[var(--text-muted)]'
                              }`}
                            />
                            <span className="truncate">
                              {sess.subject} · {getActivityLabel(sess.activity_type)}
                              {sess.title ? ` · ${sess.title}` : ''}
                            </span>
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] pl-5 tabular-nums">
                            {isManual ? '手动补录' : STUDY_UI_LABELS.sessionStatus[sess.status]} ·{' '}
                            {mins} 分钟
                            {sess.focus_score ? ` · 专注度 ${sess.focus_score}/5` : ''}
                            {cleanNote ? ` · ${cleanNote}` : ''}
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={sessionDeleteBusyId === sess.id}
                          onClick={() => void handleDeleteSessionRecord(sess)}
                          aria-label="删除该计时记录"
                          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 hover:bg-[var(--bg-hover)] shrink-0 disabled:opacity-45"
                        >
                          {sessionDeleteBusyId === sess.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
