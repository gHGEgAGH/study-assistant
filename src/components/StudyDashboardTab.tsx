import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  CalendarClock,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Flame,
  Layers,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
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
  fetchStudyGoalConfig,
  fetchStudyPlans,
  fetchStudySessions,
  logManualStudySession,
  saveStudyPlan,
  updateStudyPlan,
  updateStudyTask,
} from '../lib/studyApi';
import { fetchSrsQueue, fetchSrsStats } from '../lib/srsApi';
import { computeSrsTaskMinutes, formatSrsDailyTaskTitle } from '../lib/srsPhase3';
import {
  computeElapsedSeconds,
  useNowMs,
  useStudySession,
} from '../hooks/useStudySession';
import { ExamCountdown } from './ExamCountdown';
import { PomodoroTimer } from './PomodoroTimer';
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
  weeklyTargetMinutes?: number;
  onOpenTodayReviewPlaceholder?: () => void;
  onOpenKnowledgeReview?: () => void;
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

/** 基于 YYYY-MM-DD 字符串偏移指定天数 */
function addDaysToDateStr(dateStr: string, offsetDays: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

/** 钳制每日默认学习目标时长（15~960 分钟），异常时回退 240 */
function resolveDefaultTargetMinutes(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 240;
  return Math.min(960, Math.max(15, Math.round(n)));
}

interface OverdueTaskEntry {
  task: StudyTaskRecord;
  planDate: string;
  planTitle: string;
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
  weeklyTargetMinutes,
  onOpenTodayReviewPlaceholder,
  onOpenKnowledgeReview,
  onNotify,
  onSchemaMissing,
}) => {
  const todayDate = useMemo(() => getChinaTodayDate(), []);
  const yesterdayDate = useMemo(() => addDaysToDateStr(todayDate, -1), [todayDate]);
  const tomorrowDate = useMemo(() => addDaysToDateStr(todayDate, 1), [todayDate]);
  const overdueFromDate = useMemo(() => addDaysToDateStr(todayDate, -30), [todayDate]);

  // 当前选中的日程日期（默认今天，支持昨天 / 今天 / 明天切换）
  const [selectedDate, setSelectedDate] = useState<string>(todayDate);
  const isTodaySelected = selectedDate === todayDate;
  const selectedDateLabel =
    selectedDate === todayDate
      ? '今日'
      : selectedDate === yesterdayDate
      ? '昨日'
      : selectedDate === tomorrowDate
      ? '明日'
      : selectedDate;

  const subjectChoices = useMemo(() => {
    const enabled = subjects.filter((s) => s.enabled).map((s) => s.name);
    const base = enabled.length > 0 ? enabled : subjects.map((s) => s.name);
    const unique = Array.from(new Set(base.filter(Boolean)));
    if (!unique.includes('综合备考')) unique.push('综合备考');
    return unique;
  }, [subjects]);

  // 督学站核心数据状态
  const [loadingData, setLoadingData] = useState(true);
  const [dataError, setDataError] = useState('');
  const [selectedPlan, setSelectedPlan] = useState<StudyPlanRecord | null>(null);
  const [selectedSessions, setSelectedSessions] = useState<StudySessionRecord[]>([]);
  const [dueSchedules, setDueSchedules] = useState<ReviewScheduleRecord[]>([]);
  const [analytics, setAnalytics] = useState<StudyAnalyticsResponse | null>(null);
  const [defaultTargetMinutes, setDefaultTargetMinutes] = useState<number>(240);
  const [loadedWeeklyTargetMinutes, setLoadedWeeklyTargetMinutes] = useState<number | undefined>(
    weeklyTargetMinutes
  );
  const [overdueTasks, setOverdueTasks] = useState<OverdueTaskEntry[]>([]);
  const [overdueExpanded, setOverdueExpanded] = useState<boolean>(true);
  const [overdueBusyIds, setOverdueBusyIds] = useState<Record<string, boolean>>({});
  const [srsSummary, setSrsSummary] = useState<{
    dueCount: number;
    newCount: number;
    reviewedToday: number;
    leechCount: number;
    totalInQueue: number;
  } | null>(null);
  const [addingSrsTask, setAddingSrsTask] = useState(false);
  const [srsTaskAddedToday, setSrsTaskAddedToday] = useState(false);
  const srsTaskLockRef = useRef(false);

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
  const [confirmDeleteTaskId, setConfirmDeleteTaskId] = useState<string | null>(null);
  const [sessionDeleteBusyId, setSessionDeleteBusyId] = useState<string | null>(null);
  const [confirmDeleteSessionId, setConfirmDeleteSessionId] = useState<string | null>(null);
  const [showAllSelectedSessions, setShowAllSelectedSessions] = useState(false);

  const planSubmitLockRef = useRef(false);
  const taskSubmitLockRef = useRef(false);
  const manualSubmitLockRef = useRef(false);
  const loadSeqRef = useRef(0);
  const defaultTargetMinutesRef = useRef(240);
  const lastTransitionSeqRef = useRef(studySession.lastTransitionSeq);

  useEffect(() => {
    if (!subjectChoices.includes(timerSubject)) {
      setTimerSubject(subjectChoices[0] || '综合备考');
    }
    if (!subjectChoices.includes(newTaskSubject)) {
      setNewTaskSubject(subjectChoices[0] || '综合备考');
    }
  }, [subjectChoices, timerSubject, newTaskSubject]);

  const handleSelectDate = (nextDate: string) => {
    if (nextDate === selectedDate) return;
    setSelectedDate(nextDate);
    setEditingPlan(false);
    setConfirmDeleteTaskId(null);
    setConfirmDeleteSessionId(null);
    setShowAllSelectedSessions(false);
    setTimerTaskId('');
  };

  const loadDashboardData = useCallback(async () => {
    if (!token) return;
    const reqSeq = ++loadSeqRef.current;
    setLoadingData(true);
    setDataError('');
    try {
      const [plansRes, sessionsRes, schedRes, analyticsRes, goalRes, overduePlansRes, srsQueueRes, srsStatsRes] =
        await Promise.all([
          fetchStudyPlans(token, { date: selectedDate }),
          fetchStudySessions(token, { date: selectedDate, limit: 100 }),
          fetchReviewSchedules(token, { status: 'active', dueBefore: todayDate }),
          fetchStudyAnalytics(token, 7),
          fetchStudyGoalConfig(token).catch(() => null),
          isTodaySelected
            ? fetchStudyPlans(token, { from: overdueFromDate, to: yesterdayDate }).catch(() => ({
                plans: [] as StudyPlanRecord[],
              }))
            : Promise.resolve({ plans: [] as StudyPlanRecord[] }),
          fetchSrsQueue(token).catch(() => null),
          fetchSrsStats(token).catch(() => null),
        ]);

      // 防止快速切换日期时旧请求回写覆盖新日期状态
      if (reqSeq !== loadSeqRef.current) return;

      const resolvedTargetMin = goalRes?.goal
        ? resolveDefaultTargetMinutes(goalRes.goal.daily_target_minutes)
        : defaultTargetMinutesRef.current;
      defaultTargetMinutesRef.current = resolvedTargetMin;
      setDefaultTargetMinutes(resolvedTargetMin);
      if (
        typeof goalRes?.goal?.weekly_target_minutes === 'number' &&
        goalRes.goal.weekly_target_minutes > 0
      ) {
        setLoadedWeeklyTargetMinutes(goalRes.goal.weekly_target_minutes);
      }

      const plan = plansRes.plans?.[0] || null;
      setSelectedPlan(plan);
      if (plan) {
        setPlanTitleInput(plan.title || `${selectedDate} 学习计划`);
        setPlanGoalInput(plan.goal_summary || '');
        setPlanTargetMinutesInput(String(plan.target_minutes || resolvedTargetMin));
      } else {
        setPlanTitleInput(`${selectedDate} 学习计划`);
        setPlanGoalInput('');
        setPlanTargetMinutesInput(String(resolvedTargetMin));
      }
      setSelectedSessions(sessionsRes.sessions || []);
      setDueSchedules(schedRes.schedules || []);
      setAnalytics(analyticsRes);

      if (srsQueueRes || srsStatsRes) {
        const dueCount = srsQueueRes
          ? (srsQueueRes.counts.due_learning || 0) + (srsQueueRes.counts.due_review || 0)
          : srsStatsRes?.dueToday ?? 0;
        const newCount = srsQueueRes?.counts.due_new ?? 0;
        const reviewedToday = srsQueueRes?.counts.reviewed_today ?? 0;
        const leechCount = srsStatsRes?.leechCards ?? 0;
        const totalInQueue = srsQueueRes?.counts.total_in_queue ?? dueCount + newCount;
        setSrsSummary({
          dueCount,
          newCount,
          reviewedToday,
          leechCount,
          totalInQueue,
        });
      } else {
        setSrsSummary(null);
      }

      if (isTodaySelected && plan?.tasks) {
        setSrsTaskAddedToday(
          plan.tasks.some(
            (t) =>
              t.task_type === 'review' &&
              typeof t.title === 'string' &&
              t.title.startsWith('知识点翻卡复习')
          )
        );
      }

      // 仅在「今天」视图汇总往日未完成（pending / in_progress）的逾期任务
      if (isTodaySelected) {
        const collected: OverdueTaskEntry[] = [];
        for (const pastPlan of overduePlansRes.plans || []) {
          if (!pastPlan.plan_date || pastPlan.plan_date >= todayDate) continue;
          for (const t of pastPlan.tasks || []) {
            if (t.status === 'pending' || t.status === 'in_progress') {
              collected.push({
                task: t,
                planDate: pastPlan.plan_date,
                planTitle: pastPlan.title || `${pastPlan.plan_date} 学习计划`,
              });
            }
          }
        }
        collected.sort((a, b) => {
          const dateCmp = a.planDate.localeCompare(b.planDate);
          if (dateCmp !== 0) return dateCmp;
          return (a.task.sort_order ?? 0) - (b.task.sort_order ?? 0);
        });
        setOverdueTasks(collected);
      } else {
        setOverdueTasks([]);
      }
    } catch (err) {
      if (reqSeq !== loadSeqRef.current) return;
      const msg = err instanceof Error ? err.message : '加载督学站数据失败';
      if (msg.includes('尚未初始化')) {
        onSchemaMissing?.();
      }
      setDataError(msg);
    } finally {
      if (reqSeq === loadSeqRef.current) {
        setLoadingData(false);
      }
    }
  }, [
    token,
    selectedDate,
    todayDate,
    yesterdayDate,
    overdueFromDate,
    isTodaySelected,
    onSchemaMissing,
  ]);

  useEffect(() => {
    void loadDashboardData();
  }, [loadDashboardData]);

  // 仅当活跃计时器发生状态切换时刷新数据，避免切换日期触发重复请求
  useEffect(() => {
    if (
      studySession.lastTransitionSeq > 0 &&
      studySession.lastTransitionSeq !== lastTransitionSeqRef.current
    ) {
      lastTransitionSeqRef.current = studySession.lastTransitionSeq;
      void loadDashboardData();
    }
  }, [studySession.lastTransitionSeq, loadDashboardData]);

  const tasks = useMemo(() => selectedPlan?.tasks || [], [selectedPlan]);

  const liveNowMs = useNowMs(isTodaySelected && studySession.session?.status === 'running');
  const liveElapsedSeconds = computeElapsedSeconds(studySession.session, liveNowMs);

  // 选中日期的学习类型时长统计：仅选中「今天」时才叠加当前进行中计时器的实时秒数
  const selectedBreakdown = useMemo(() => {
    const byType: Record<StudySessionActivityType, number> = {
      deep_study: 0,
      practice: 0,
      review: 0,
      mock_exam: 0,
    };

    const active = isTodaySelected ? studySession.session : null;
    let seenActive = false;

    for (const s of selectedSessions) {
      const isCurrentActive = Boolean(active && s.id === active.id);
      const sec = isCurrentActive
        ? liveElapsedSeconds
        : Math.max(0, Number(s.accumulated_seconds) || 0);
      if (isCurrentActive) seenActive = true;
      if (s.activity_type in byType) {
        byType[s.activity_type] += sec;
      }
    }

    if (active && !seenActive && active.study_date === selectedDate) {
      if (active.activity_type in byType) {
        byType[active.activity_type] += liveElapsedSeconds;
      }
    }

    const totalSeconds = Object.values(byType).reduce((sum, val) => sum + val, 0);
    return { byType, totalSeconds };
  }, [selectedSessions, studySession.session, liveElapsedSeconds, isTodaySelected, selectedDate]);

  // 近 7 天趋势：仅在「今天」视图下合并实时计时增量，避免切换昨天/明天污染今日柱状图
  const sevenDaySeries = useMemo(() => {
    const dates = buildPast7Dates(todayDate);
    const serverMap = new Map<string, number>();
    for (const item of analytics?.dailyMinutes || []) {
      serverMap.set(item.date, Number(item.minutes) || 0);
    }
    const liveTodayMin = isTodaySelected ? Math.round(selectedBreakdown.totalSeconds / 60) : 0;

    return dates.map((d) => {
      const baseMin = serverMap.get(d) || 0;
      const minutes = d === todayDate ? Math.max(baseMin, liveTodayMin) : baseMin;
      return {
        date: d,
        shortLabel: d === todayDate ? '今天' : formatShortDate(d),
        minutes,
      };
    });
  }, [analytics, todayDate, isTodaySelected, selectedBreakdown.totalSeconds]);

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
    if (!isTodaySelected) {
      onNotify?.('error', '仅今天可发起专注计时，请先切换至「今天」。');
      return;
    }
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
      const targetMin = Math.min(
        960,
        Math.max(15, Math.round(Number(planTargetMinutesInput) || defaultTargetMinutes))
      );
      if (selectedPlan) {
        const res = await updateStudyPlan(token, selectedPlan.id, {
          title: planTitleInput.trim() || `${selectedDate} 学习计划`,
          goal_summary: planGoalInput.trim(),
          target_minutes: targetMin,
        });
        setSelectedPlan((prev) => (prev ? { ...res.plan, tasks: prev.tasks } : res.plan));
        onNotify?.('success', `${selectedDateLabel}计划已更新。`);
      } else {
        const res = await saveStudyPlan(token, {
          plan_date: selectedDate,
          title: planTitleInput.trim() || `${selectedDate} 学习计划`,
          goal_summary: planGoalInput.trim(),
          target_minutes: targetMin,
          source: 'manual',
        });
        setSelectedPlan(res.plan);
        onNotify?.('success', `已创建${selectedDateLabel}学习计划。`);
      }
      setEditingPlan(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : `保存${selectedDateLabel}学习计划失败`;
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
      if (selectedPlan) {
        const res = await createStudyTask(token, selectedPlan.id, {
          subject: newTaskSubject,
          title: cleanTitle,
          task_type: newTaskType,
          planned_minutes: plannedMin,
          sort_order: tasks.length,
        });
        setSelectedPlan((prev) =>
          prev ? { ...prev, tasks: [...(prev.tasks || []), res.task] } : prev
        );
      } else {
        const res = await saveStudyPlan(token, {
          plan_date: selectedDate,
          title: `${selectedDate} 学习计划`,
          target_minutes: defaultTargetMinutes,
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
        setSelectedPlan(res.plan);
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
      setSelectedPlan((prev) =>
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
      setSelectedPlan((prev) =>
        prev
          ? {
              ...prev,
              tasks: (prev.tasks || []).filter((t) => t.id !== task.id),
            }
          : prev
      );
      if (timerTaskId === task.id) setTimerTaskId('');
      setConfirmDeleteTaskId((prev) => (prev === task.id ? null : prev));
      onNotify?.('success', `已删除任务「${task.title}」。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '删除任务失败';
      onNotify?.('error', msg);
    } finally {
      setTaskBusyIds((prev) => ({ ...prev, [task.id]: false }));
    }
  };

  /** 将往日逾期任务顺延至今日计划（若无今日计划则先自动创建） */
  const handleCarryOverOverdueTask = async (entry: OverdueTaskEntry) => {
    const taskId = entry.task.id;
    if (overdueBusyIds[taskId]) return;
    setOverdueBusyIds((prev) => ({ ...prev, [taskId]: true }));
    try {
      let todayPlanId =
        selectedPlan && selectedPlan.plan_date === todayDate ? selectedPlan.id : '';
      if (!todayPlanId) {
        const created = await saveStudyPlan(token, {
          plan_date: todayDate,
          title: `${todayDate} 学习计划`,
          target_minutes: defaultTargetMinutesRef.current,
          source: 'manual',
        });
        todayPlanId = created.plan.id;
        setSelectedPlan(created.plan);
      }
      await updateStudyTask(token, taskId, { plan_id: todayPlanId });
      onNotify?.('success', `已将「${entry.task.title}」顺延到今天。`);
      await loadDashboardData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '顺延逾期任务失败';
      onNotify?.('error', msg);
    } finally {
      setOverdueBusyIds((prev) => ({ ...prev, [taskId]: false }));
    }
  };

  /** 直接将往日逾期任务标为完成或放弃 */
  const handleResolveOverdueTask = async (
    entry: OverdueTaskEntry,
    nextStatus: 'completed' | 'skipped'
  ) => {
    const taskId = entry.task.id;
    if (overdueBusyIds[taskId]) return;
    setOverdueBusyIds((prev) => ({ ...prev, [taskId]: true }));
    try {
      await updateStudyTask(token, taskId, { status: nextStatus });
      onNotify?.(
        'success',
        nextStatus === 'completed'
          ? `已将逾期任务「${entry.task.title}」标为完成。`
          : `已放弃逾期任务「${entry.task.title}」。`
      );
      await loadDashboardData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : '处理逾期任务失败';
      onNotify?.('error', msg);
    } finally {
      setOverdueBusyIds((prev) => ({ ...prev, [taskId]: false }));
    }
  };

  const handleAddSrsTaskToTodayPlan = async () => {
    if (!srsSummary || srsTaskLockRef.current || addingSrsTask) return;
    const cardCount = Math.max(
      1,
      srsSummary.totalInQueue > 0
        ? srsSummary.totalInQueue
        : srsSummary.dueCount + srsSummary.newCount
    );
    const title = formatSrsDailyTaskTitle(cardCount);
    const plannedMinutes = computeSrsTaskMinutes(cardCount);

    srsTaskLockRef.current = true;
    setAddingSrsTask(true);
    try {
      let todayPlan: StudyPlanRecord | null =
        isTodaySelected && selectedPlan && selectedPlan.plan_date === todayDate
          ? selectedPlan
          : null;

      if (!todayPlan) {
        const todayPlansRes = await fetchStudyPlans(token, { date: todayDate });
        todayPlan = todayPlansRes.plans?.[0] || null;
      }

      const existingSrsTask = todayPlan?.tasks?.find(
        (t) =>
          t.task_type === 'review' &&
          typeof t.title === 'string' &&
          t.title.startsWith('知识点翻卡复习')
      );
      if (existingSrsTask) {
        setSrsTaskAddedToday(true);
        onNotify?.('success', `今日计划中已存在任务「${existingSrsTask.title}」，无需重复添加。`);
        return;
      }

      if (todayPlan) {
        const res = await createStudyTask(token, todayPlan.id, {
          subject: '综合备考',
          title,
          task_type: 'review',
          planned_minutes: plannedMinutes,
          sort_order: (todayPlan.tasks || []).length,
          notes: `待复习 ${srsSummary.dueCount} 张 / 新卡 ${srsSummary.newCount} 张 / 顽固卡 ${srsSummary.leechCount} 张`,
        });
        if (isTodaySelected) {
          setSelectedPlan((prev) =>
            prev ? { ...prev, tasks: [...(prev.tasks || []), res.task] } : prev
          );
        }
      } else {
        const res = await saveStudyPlan(token, {
          plan_date: todayDate,
          title: `${todayDate} 学习计划`,
          target_minutes: defaultTargetMinutesRef.current,
          source: 'manual',
          tasks: [
            {
              subject: '综合备考',
              title,
              task_type: 'review',
              planned_minutes: plannedMinutes,
              sort_order: 0,
              notes: `待复习 ${srsSummary.dueCount} 张 / 新卡 ${srsSummary.newCount} 张 / 顽固卡 ${srsSummary.leechCount} 张`,
            },
          ],
        });
        if (isTodaySelected) {
          setSelectedPlan(res.plan);
        }
      }

      setSrsTaskAddedToday(true);
      onNotify?.('success', `已加入今日任务：「${title}」（预计 ${plannedMinutes} 分钟）`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '加入今日任务失败';
      onNotify?.('error', msg);
    } finally {
      srsTaskLockRef.current = false;
      setAddingSrsTask(false);
    }
  };

  const handleDeleteSessionRecord = async (sess: StudySessionRecord) => {
    if (sessionDeleteBusyId) return;
    setSessionDeleteBusyId(sess.id);
    try {
      await deleteStudySession(token, sess.id);
      setSelectedSessions((prev) => prev.filter((item) => item.id !== sess.id));
      setConfirmDeleteSessionId((prev) => (prev === sess.id ? null : prev));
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
  const finishedSelectedSessions = useMemo(
    () => selectedSessions.filter((s) => s.status === 'completed' || s.status === 'aborted'),
    [selectedSessions]
  );

  return (
    <div className="space-y-5">
      {/* Top 4-KPI Summary Strip (Real DB stats only, tabular numerals) */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4" aria-label="学习概览">
        <div className="academic-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <span>{selectedDateLabel}有效学习</span>
            <Clock className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] tabular-nums">
            {formatMinutesHuman(Math.round(selectedBreakdown.totalSeconds / 60))}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {selectedSessions.length > 0
              ? `${selectedDateLabel}共 ${selectedSessions.length} 段专注记录`
              : `尚未记录${selectedDateLabel}计时`}
          </div>
        </div>

        <div className="academic-card rounded-2xl p-4 space-y-1">
          <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <span>{selectedDateLabel}任务完成</span>
            <Target className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
          </div>
          <div className="text-xl sm:text-2xl font-bold text-[var(--text-primary)] tabular-nums">
            {completedTaskCount} / {tasks.length}
          </div>
          <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
            {selectedPlan
              ? `计划目标 ${formatMinutesHuman(selectedPlan.target_minutes)}`
              : `尚未制定${selectedDateLabel}学习计划`}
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

      {/* Compact Today SRS Flashcard Status Strip (Silently omitted when SRS tables unavailable) */}
      {srsSummary && (
        <section
          aria-label="今日知识点翻卡状态"
          className="academic-card rounded-2xl px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
        >
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs min-w-0">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)] whitespace-nowrap">
              <Layers className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
              今日知识点翻卡
            </span>
            <div className="flex flex-wrap items-center gap-2 tabular-nums">
              <span className="px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-medium">
                待复习 <strong>{srsSummary.dueCount}</strong>
              </span>
              <span className="px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium">
                新卡 <strong>{srsSummary.newCount}</strong>
              </span>
              <span className="px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--text-secondary)] font-medium">
                今日已翻 <strong className="text-[var(--text-primary)]">{srsSummary.reviewedToday}</strong>
              </span>
              <span
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-medium ${
                  srsSummary.leechCount > 0
                    ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                }`}
              >
                <Flame className="w-3 h-3" />
                顽固卡 <strong>{srsSummary.leechCount}</strong>
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={
                addingSrsTask ||
                srsTaskAddedToday ||
                srsSummary.dueCount + srsSummary.newCount === 0
              }
              onClick={() => void handleAddSrsTaskToTodayPlan()}
              title={
                srsSummary.dueCount + srsSummary.newCount === 0
                  ? '今日暂无待翻卡片'
                  : `向今日学习计划插入「${formatSrsDailyTaskTitle(
                      srsSummary.totalInQueue || srsSummary.dueCount + srsSummary.newCount
                    )}」（约 ${computeSrsTaskMinutes(
                      srsSummary.totalInQueue || srsSummary.dueCount + srsSummary.newCount
                    )} 分钟）`
              }
              className="min-h-[34px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-50"
            >
              {addingSrsTask ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : srsTaskAddedToday ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
              ) : (
                <Plus className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              )}
              {srsTaskAddedToday ? '已加入今日任务' : '一键加入今日任务'}
            </button>

            {onOpenKnowledgeReview && (
              <button
                type="button"
                onClick={onOpenKnowledgeReview}
                className="min-h-[34px] px-3.5 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5" />
                开始翻卡
              </button>
            )}
          </div>
        </section>
      )}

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
            <ExamCountdown
              weeklyTargetMinutes={weeklyTargetMinutes ?? loadedWeeklyTargetMinutes}
            />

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

            {!isTodaySelected ? (
              <div className="academic-subtle rounded-xl p-4 space-y-2.5 text-center">
                <Clock className="w-5 h-5 mx-auto text-[var(--text-muted)]" />
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  仅今天可计时与补录
                </div>
                <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                  当前正在查看{selectedDateLabel}（{selectedDate}）的学习日程与记录。
                  {activeSession
                    ? `今日计时（${activeSession.subject}）仍在后台进行中，切回今天即可继续操作。`
                    : '如需开始番茄钟、专注计时或补录时长，请先切回今天。'}
                </p>
                <button
                  type="button"
                  onClick={() => handleSelectDate(todayDate)}
                  className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  切回今天（{todayDate}）
                </button>
              </div>
            ) : timerPanelMode === 'manual' ? (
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
            ) : (
              <PomodoroTimer
                studySession={studySession}
                subjectChoices={subjectChoices}
                activityOptions={ACTIVITY_OPTIONS}
                tasks={tasks}
                todayDate={todayDate}
                timerSubject={timerSubject}
                timerActivityType={timerActivityType}
                timerTaskId={timerTaskId}
                timerTitle={timerTitle}
                onChangeSubject={setTimerSubject}
                onChangeActivityType={setTimerActivityType}
                onSelectTask={handleSelectTimerTask}
                onChangeTitle={setTimerTitle}
                onStartTimer={handleStartTimer}
                getActivityLabel={getActivityLabel}
              />
            )}
          </section>

          {/* 选中日期的学习类型占比 */}
          <section className="academic-card rounded-2xl p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                {selectedDateLabel}学习类型占比
              </h2>
              <span className="text-xs text-[var(--text-muted)] tabular-nums">
                {formatMinutesHuman(Math.round(selectedBreakdown.totalSeconds / 60))}
              </span>
            </div>

            {selectedBreakdown.totalSeconds === 0 ? (
              <div className="py-5 text-center space-y-1.5">
                <Layers className="w-5 h-5 mx-auto text-[var(--text-muted)]" />
                <p className="text-xs text-[var(--text-muted)]">
                  {selectedDateLabel}尚无已计时的学习记录，开始一次计时后将自动统计听课/阅读、做题、复盘与模考占比。
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="h-2.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden flex">
                  {ACTIVITY_OPTIONS.map((opt) => {
                    const sec = selectedBreakdown.byType[opt.value] || 0;
                    if (sec <= 0) return null;
                    const pct = (sec / selectedBreakdown.totalSeconds) * 100;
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
                    const sec = selectedBreakdown.byType[opt.value] || 0;
                    const mins = Math.round(sec / 60);
                    const pct =
                      selectedBreakdown.totalSeconds > 0
                        ? Math.round((sec / selectedBreakdown.totalSeconds) * 100)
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
          {/* 往日逾期任务区（仅在今天视图且存在往日未完成任务时显示） */}
          {isTodaySelected && overdueTasks.length > 0 && (
            <section className="academic-card rounded-2xl p-4 sm:p-5 border-amber-300/80 dark:border-amber-700/60 space-y-3">
              <button
                type="button"
                onClick={() => setOverdueExpanded((prev) => !prev)}
                className="w-full flex items-center justify-between gap-3 text-left"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <CalendarClock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[var(--text-primary)]">
                      往日逾期未完成任务（{overdueTasks.length} 项）
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      可将往日遗留任务顺延到今天继续执行，或直接标记完成 / 放弃
                    </p>
                  </div>
                </div>
                <span className="p-1 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0">
                  {overdueExpanded ? (
                    <ChevronUp className="w-4 h-4" />
                  ) : (
                    <ChevronDown className="w-4 h-4" />
                  )}
                </span>
              </button>

              {overdueExpanded && (
                <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                  {overdueTasks.map((entry) => {
                    const busy = Boolean(overdueBusyIds[entry.task.id]);
                    return (
                      <div
                        key={entry.task.id}
                        className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="text-xs sm:text-sm font-medium text-[var(--text-primary)] break-words">
                            {entry.task.title}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] flex flex-wrap items-center gap-x-2 gap-y-0.5 tabular-nums">
                            <span className="text-amber-700 dark:text-amber-300 font-medium">
                              原日期 {entry.planDate}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{entry.task.subject}</span>
                            <span aria-hidden="true">·</span>
                            <span>{STUDY_UI_LABELS.taskStatus[entry.task.status]}</span>
                            <span aria-hidden="true">·</span>
                            <span>预计 {entry.task.planned_minutes} 分钟</span>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleCarryOverOverdueTask(entry)}
                            className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--accent)]/50 bg-[var(--accent-soft)] hover:bg-[var(--accent)] hover:text-white text-[11px] font-semibold text-[var(--accent-text)] inline-flex items-center gap-1 transition-colors disabled:opacity-50 whitespace-nowrap"
                          >
                            {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                            顺延到今天
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveOverdueTask(entry, 'completed')}
                            className="min-h-[32px] px-2.5 py-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-600 hover:text-white text-[11px] font-medium text-emerald-700 dark:text-emerald-300 transition-colors disabled:opacity-50 whitespace-nowrap"
                          >
                            完成
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleResolveOverdueTask(entry, 'skipped')}
                            className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors disabled:opacity-50 whitespace-nowrap"
                          >
                            放弃
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* 选中日期的学习计划与任务清单 */}
          <section className="academic-card rounded-2xl p-5 space-y-4">
            {/* 昨天 / 今天 / 明天 日期切换条 */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border-subtle)]">
              <div
                className="inline-flex items-center p-0.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]"
                role="tablist"
                aria-label="学习日程日期切换"
              >
                {[
                  { key: yesterdayDate, label: '昨天' },
                  { key: todayDate, label: '今天' },
                  { key: tomorrowDate, label: '明天' },
                ].map((opt) => {
                  const active = selectedDate === opt.key;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => handleSelectDate(opt.key)}
                      className={`min-h-[32px] px-3 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors ${
                        active
                          ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                          : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)] tabular-nums">
                <CalendarDays className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                <span>{selectedDate}</span>
                {!isTodaySelected && (
                  <span className="px-1.5 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[11px] text-[var(--text-secondary)]">
                    {selectedDate < todayDate ? '昨日日程' : '明日规划'}
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-0.5 min-w-0">
                <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                  <span className="tabular-nums">{selectedDate}</span>
                  {selectedPlan && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        目标 {formatMinutesHuman(selectedPlan.target_minutes)}
                      </span>
                    </>
                  )}
                </div>
                <h2 className="text-base font-semibold text-[var(--text-primary)] truncate">
                  {selectedPlan ? selectedPlan.title : `${selectedDateLabel}学习计划与任务清单`}
                </h2>
                {selectedPlan?.goal_summary && (
                  <p className="text-xs text-[var(--text-secondary)]">{selectedPlan.goal_summary}</p>
                )}
              </div>

              <button
                type="button"
                onClick={() => setEditingPlan((prev) => !prev)}
                className="min-h-[36px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] transition-colors whitespace-nowrap shrink-0"
              >
                {editingPlan
                  ? '收起计划设置'
                  : selectedPlan
                  ? `编辑${selectedDateLabel}目标`
                  : `设置${selectedDateLabel}计划`}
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
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    {selectedDateLabel}核心目标（可选）
                  </span>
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
                    {selectedPlan ? '保存计划修改' : `创建${selectedDateLabel}计划`}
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
                <span>正在加载{selectedDateLabel}任务清单...</span>
              </div>
            ) : tasks.length === 0 ? (
              <div className="py-7 text-center border-t border-[var(--border-subtle)] space-y-2">
                <BookOpen className="w-5 h-5 mx-auto text-[var(--text-muted)]" />
                <div className="text-xs font-medium text-[var(--text-secondary)]">
                  {selectedPlan
                    ? `${selectedDateLabel}计划还没有拆分子任务`
                    : `${selectedDateLabel}还没有创建学习计划与任务`}
                </div>
                <p className="text-[11px] text-[var(--text-muted)] max-w-md mx-auto">
                  直接在上方输入任务并点击「添加」，系统会自动为你创建{selectedDateLabel}学习计划并记录每项任务的预计与实际专注时长。
                </p>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">
                {tasks.map((task) => {
                  const busy = Boolean(taskBusyIds[task.id]);
                  const isDone = task.status === 'completed';
                  const isRunningThisTask = isTodaySelected && activeSession?.task_id === task.id;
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
                            disabled={
                              !isTodaySelected ||
                              Boolean(activeSession) ||
                              Boolean(studySession.actionBusy)
                            }
                            onClick={() => void handleStartTaskTimer(task)}
                            title={
                              !isTodaySelected
                                ? '仅今天可计时'
                                : activeSession
                                ? '请先结束当前进行中的计时'
                                : '围绕该任务开始专注计时'
                            }
                            className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--accent-text)] inline-flex items-center gap-1 disabled:opacity-45 whitespace-nowrap"
                          >
                            <Play className="w-3 h-3" />
                            计时
                          </button>
                        )}

                        {confirmDeleteTaskId === task.id ? (
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDeleteTask(task)}
                              className="min-h-[32px] px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                            >
                              {busy && <Loader2 className="w-3 h-3 animate-spin" />}
                              确认删除
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setConfirmDeleteTaskId(null)}
                              className="min-h-[32px] px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmDeleteTaskId(task.id)}
                            aria-label={`删除任务 ${task.title}`}
                            className="min-h-[32px] min-w-[32px] p-1.5 rounded-lg text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-45"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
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

            {/* 选中日期的已完成 / 补录 / 中止学习时段列表 */}
            {finishedSelectedSessions.length > 0 && (
              <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2">
                <div className="text-xs font-medium text-[var(--text-secondary)]">
                  {selectedDateLabel}已记录学习时段（{finishedSelectedSessions.length} 条）
                </div>
                <div className="divide-y divide-[var(--border-subtle)]">
                  {(showAllSelectedSessions
                    ? finishedSelectedSessions
                    : finishedSelectedSessions.slice(0, 6)
                  ).map((sess) => {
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

                        {confirmDeleteSessionId === sess.id ? (
                          <div className="inline-flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={sessionDeleteBusyId === sess.id}
                              onClick={() => void handleDeleteSessionRecord(sess)}
                              className="min-h-[30px] px-2 py-1 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                            >
                              {sessionDeleteBusyId === sess.id && (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              )}
                              确认删除
                            </button>
                            <button
                              type="button"
                              disabled={sessionDeleteBusyId === sess.id}
                              onClick={() => setConfirmDeleteSessionId(null)}
                              className="min-h-[30px] px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={sessionDeleteBusyId === sess.id}
                            onClick={() => setConfirmDeleteSessionId(sess.id)}
                            aria-label="删除该计时记录"
                            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-red-600 dark:hover:text-red-400 hover:bg-[var(--bg-hover)] shrink-0 disabled:opacity-45"
                          >
                            {sessionDeleteBusyId === sess.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Trash2 className="w-3.5 h-3.5" />
                            )}
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
                {finishedSelectedSessions.length > 6 && (
                  <button
                    type="button"
                    onClick={() => setShowAllSelectedSessions((v) => !v)}
                    className="w-full min-h-[36px] py-1.5 px-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--accent-text)] transition-colors"
                  >
                    {showAllSelectedSessions
                      ? '收起部分记录'
                      : `展开全部（共 ${finishedSelectedSessions.length} 条）`}
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
};
