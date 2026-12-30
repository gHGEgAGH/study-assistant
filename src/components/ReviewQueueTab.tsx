import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CalendarClock,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock3,
  Eye,
  EyeOff,
  History,
  Loader2,
  PauseCircle,
  PlayCircle,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';
import {
  fetchReviewAttempts,
  fetchReviewSchedules,
  submitAttemptCorrection,
  submitReviewAttempt,
  syncPendingReviewSchedules,
  updateReviewSchedule,
  verifyReviewAnswer,
} from '../lib/studyApi';
import { compressImageToBase64 } from '../lib/imageUtils';
import { getSubjectColorStyle } from '../lib/subjects';
import { MathText } from './MathText';
import {
  OverdueStudyTaskItem,
  ProviderChoice,
  ReviewAttemptRecord,
  ReviewPracticeMode,
  ReviewQueueTodaySummary,
  ReviewRating,
  ReviewScheduleRecord,
  STUDY_UI_LABELS,
  SubjectConfig,
} from '../types';

interface ReviewQueueTabProps {
  token: string;
  subjects: SubjectConfig[];
  activeSessionId?: string | null;
  onStartVariantRepractice?: (
    wrongQuestionIds: string[],
    providerChoice: ProviderChoice
  ) => Promise<boolean>;
  onOpenAdvisor?: () => void;
  onBackToDashboard?: () => void;
  onNotify?: (type: 'success' | 'error', message: string) => void;
  onSchemaMissing?: () => void;
}

type QueueFilter =
  | 'due_all'
  | 'overdue'
  | 'due_wrong'
  | 'due_weak'
  | 'repeated'
  | 'all';

type SelfRatingChoice = 'good' | 'hard' | 'again';
type ObjectiveMode = 'pass' | 'partial' | 'fail' | 'unverified';

interface CardDraftState {
  practiceMode: ReviewPracticeMode;
  answerText: string;
  // 拍照核验手写过程图片状态（按卡片隔离）
  verifyImageBase64: string;
  verifyImageMime: string;
  verifyImagePreview: string;
  rating: SelfRatingChoice;
  objectiveMode: ObjectiveMode;
  objectiveScore: number;
  objectiveMaxScore: number;
  verifyFeedback: string;
  note: string;
  clientAttemptId: string;
}

const LADDER_DAYS = [1, 3, 7, 14, 30] as const;

const SELF_RATING_OPTIONS: Array<{
  value: SelfRatingChoice;
  label: string;
  hint: string;
  activeClass: string;
}> = [
  {
    value: 'good',
    label: '独立完成',
    hint: '客观通过则递增间隔 1→3→7→14→30 天',
    activeClass:
      'border-emerald-500/50 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
  },
  {
    value: 'hard',
    label: '有提示才能完成',
    hint: '停留当前或回退一阶，不盲目延长',
    activeClass:
      'border-amber-500/50 bg-amber-500/12 text-amber-700 dark:text-amber-300',
  },
  {
    value: 'again',
    label: '仍然不会',
    hint: '重置间隔为 1 天并累计重复出错',
    activeClass: 'border-rose-500/50 bg-rose-500/12 text-rose-700 dark:text-rose-300',
  },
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

function diffDaysIso(fromDate: string, toDate: string): number {
  const a = new Date(`${fromDate}T00:00:00Z`).getTime();
  const b = new Date(`${toDate}T00:00:00Z`).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

function makeClientAttemptId(prefix = 'rev'): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
}

function createInitialDraft(item: ReviewScheduleRecord): CardDraftState {
  const maxScore = Math.max(
    1,
    Math.round(Number(item.wrong_questions?.questions?.score_points) || 10)
  );
  return {
    practiceMode: item.source_type === 'weak_point' ? 'recall' : 'original',
    answerText: '',
    verifyImageBase64: '',
    verifyImageMime: '',
    verifyImagePreview: '',
    rating: 'good',
    objectiveMode: 'unverified',
    objectiveScore: maxScore,
    objectiveMaxScore: maxScore,
    verifyFeedback: '',
    note: '',
    clientAttemptId: makeClientAttemptId('attempt'),
  };
}

function formatRatingLabel(rating: string): string {
  if (rating === 'good' || rating === 'easy') return '独立完成';
  if (rating === 'hard') return '有提示完成';
  if (rating === 'again') return '仍然不会';
  if (rating === 'skipped') return '已跳过';
  return rating;
}

export const ReviewQueueTab: React.FC<ReviewQueueTabProps> = ({
  token,
  subjects,
  activeSessionId,
  onStartVariantRepractice,
  onOpenAdvisor,
  onBackToDashboard,
  onNotify,
  onSchemaMissing,
}) => {
  const todayDate = useMemo(() => getChinaTodayDate(), []);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [schedules, setSchedules] = useState<ReviewScheduleRecord[]>([]);
  const [overdueTasks, setOverdueTasks] = useState<OverdueStudyTaskItem[]>([]);
  const [todaySummary, setTodaySummary] = useState<ReviewQueueTodaySummary | null>(null);

  const [filter, setFilter] = useState<QueueFilter>('due_all');
  const [subjectFilter, setSubjectFilter] = useState<string>('全部');
  const [syncingPending, setSyncingPending] = useState(false);

  // Per-card UI state
  const [drafts, setDrafts] = useState<Record<string, CardDraftState>>({});
  const [revealedAnswerIds, setRevealedAnswerIds] = useState<Record<string, boolean>>({});
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<string, boolean>>({});
  const [attemptsBySchedule, setAttemptsBySchedule] = useState<
    Record<string, ReviewAttemptRecord[]>
  >({});
  const [loadingHistoryId, setLoadingHistoryId] = useState<string | null>(null);
  const [compressingImageId, setCompressingImageId] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [startingVariantId, setStartingVariantId] = useState<string | null>(null);
  const [correctingAttemptId, setCorrectingAttemptId] = useState<string | null>(null);

  // 记录每张复习卡的开始作答时间戳（毫秒）以及当前聚焦卡片 ID，用于统计单题耗时
  const cardStartTimesRef = useRef<Record<string, number>>({});
  const activeCardIdRef = useRef<string | null>(null);

  const checkSchemaError = useCallback(
    (err: unknown): boolean => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('Stepwise 2.0') || msg.includes('尚未初始化')) {
        onSchemaMissing?.();
        return true;
      }
      return false;
    },
    [onSchemaMissing]
  );

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    try {
      const res = await fetchReviewSchedules(token);
      setSchedules(res.schedules || []);
      setOverdueTasks(res.overdueTasks || []);
      setTodaySummary(res.todaySummary || null);
    } catch (err) {
      if (!checkSchemaError(err)) {
        setErrorMsg(err instanceof Error ? err.message : '读取今日复习队列失败');
      }
    } finally {
      setLoading(false);
    }
  }, [token, checkSchemaError]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  const subjectOptions = useMemo(() => {
    const enabled = subjects.filter((s) => s.enabled).map((s) => s.name);
    const inSched = schedules.map((s) => s.subject).filter(Boolean);
    return ['全部', ...Array.from(new Set([...enabled, ...inSched]))];
  }, [subjects, schedules]);

  const metrics = useMemo(() => {
    const active = schedules.filter((s) => s.status === 'active');
    const overdue = active.filter((s) => s.due_date < todayDate);
    const dueTodayWrong = active.filter(
      (s) => s.due_date <= todayDate && s.source_type === 'wrong_question'
    );
    const dueTodayWeak = active.filter(
      (s) => s.due_date <= todayDate && s.source_type === 'weak_point'
    );
    const repeated = schedules.filter(
      (s) =>
        s.status !== 'archived' &&
        (s.repeat_error_count > 0 || (s.weak_points?.hit_count || 0) >= 2)
    );
    const dueTotal = active.filter((s) => s.due_date <= todayDate).length;

    return {
      overdueCount: overdue.length,
      dueTodayWrongCount: dueTodayWrong.length,
      dueTodayWeakCount: dueTodayWeak.length,
      repeatedCount: repeated.length,
      dueTotal,
    };
  }, [schedules, todayDate]);

  const filteredSchedules = useMemo(() => {
    return schedules.filter((item) => {
      if (subjectFilter !== '全部' && item.subject !== subjectFilter) return false;
      if (filter === 'due_all') {
        return item.status === 'active' && item.due_date <= todayDate;
      }
      if (filter === 'overdue') {
        return item.status === 'active' && item.due_date < todayDate;
      }
      if (filter === 'due_wrong') {
        return (
          item.status === 'active' &&
          item.due_date <= todayDate &&
          item.source_type === 'wrong_question'
        );
      }
      if (filter === 'due_weak') {
        return (
          item.status === 'active' &&
          item.due_date <= todayDate &&
          item.source_type === 'weak_point'
        );
      }
      if (filter === 'repeated') {
        return (
          item.status !== 'archived' &&
          (item.repeat_error_count > 0 || (item.weak_points?.hit_count || 0) >= 2)
        );
      }
      return true;
    });
  }, [schedules, filter, subjectFilter, todayDate]);

  // 切换队列筛选或科目时清空各卡未提交图片并重置单题计时，避免跨视图串卡
  useEffect(() => {
    activeCardIdRef.current = null;
    cardStartTimesRef.current = {};
    setDrafts((prev) => {
      let changed = false;
      const next: Record<string, CardDraftState> = {};
      for (const [id, d] of Object.entries(prev)) {
        if (d.verifyImageBase64 || d.verifyImagePreview || d.verifyImageMime) {
          changed = true;
          next[id] = {
            ...d,
            verifyImageBase64: '',
            verifyImageMime: '',
            verifyImagePreview: '',
          };
        } else {
          next[id] = d;
        }
      }
      return changed ? next : prev;
    });
  }, [filter, subjectFilter]);

  // 为当前展示的复习卡初始化开始作答时间戳，并清理已移出列表的计时缓存
  useEffect(() => {
    const now = Date.now();
    const visibleIds = new Set(filteredSchedules.map((s) => s.id));
    for (const id of Object.keys(cardStartTimesRef.current)) {
      if (!visibleIds.has(id)) {
        delete cardStartTimesRef.current[id];
      }
    }
    for (const item of filteredSchedules) {
      if (!cardStartTimesRef.current[item.id]) {
        cardStartTimesRef.current[item.id] = now;
      }
    }
  }, [filteredSchedules]);

  // 卡片展开、切换或聚焦时重置单题计时（同一张卡片内连续交互不重复清零）
  const markCardActive = useCallback((scheduleId: string) => {
    const now = Date.now();
    if (!cardStartTimesRef.current[scheduleId]) {
      cardStartTimesRef.current[scheduleId] = now;
    } else if (activeCardIdRef.current && activeCardIdRef.current !== scheduleId) {
      cardStartTimesRef.current[scheduleId] = now;
    }
    activeCardIdRef.current = scheduleId;
  }, []);

  const getDraft = (item: ReviewScheduleRecord): CardDraftState => {
    return drafts[item.id] || createInitialDraft(item);
  };

  const patchDraft = (item: ReviewScheduleRecord, patch: Partial<CardDraftState>) => {
    setDrafts((prev) => {
      const base = prev[item.id] || createInitialDraft(item);
      return {
        ...prev,
        [item.id]: {
          ...base,
          ...patch,
          // Rotate clientAttemptId only when user edits review inputs after a prior failed/different input
          clientAttemptId: patch.clientAttemptId || base.clientAttemptId,
        },
      };
    });
  };

  const loadScheduleHistory = useCallback(
    async (scheduleId: string) => {
      setLoadingHistoryId(scheduleId);
      try {
        const res = await fetchReviewAttempts(token, { scheduleId, limit: 30 });
        setAttemptsBySchedule((prev) => ({
          ...prev,
          [scheduleId]: res.attempts || [],
        }));
      } catch (err) {
        if (!checkSchemaError(err)) {
          onNotify?.('error', err instanceof Error ? err.message : '读取作答历史失败');
        }
      } finally {
        setLoadingHistoryId((prev) => (prev === scheduleId ? null : prev));
      }
    },
    [token, checkSchemaError, onNotify]
  );

  const toggleHistoryDrawer = (scheduleId: string) => {
    markCardActive(scheduleId);
    const nextOpen = !expandedHistoryIds[scheduleId];
    setExpandedHistoryIds((prev) => ({ ...prev, [scheduleId]: nextOpen }));
    if (nextOpen && !attemptsBySchedule[scheduleId]) {
      void loadScheduleHistory(scheduleId);
    }
  };

  // 处理手写过程拍照/相册选图并压缩为 base64
  const handleVerifyImagePick = async (
    item: ReviewScheduleRecord,
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    markCardActive(item.id);
    setCompressingImageId(item.id);
    try {
      const compressed = await compressImageToBase64(file);
      patchDraft(item, {
        verifyImageBase64: compressed.base64,
        verifyImageMime: compressed.mimeType,
        verifyImagePreview: compressed.dataUrl,
        clientAttemptId: makeClientAttemptId('attempt'),
      });
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '图片压缩失败，请换一张照片重试');
    } finally {
      setCompressingImageId((prev) => (prev === item.id ? null : prev));
    }
  };

  // 移除当前卡片已选的手写核验图片
  const handleClearVerifyImage = (item: ReviewScheduleRecord) => {
    patchDraft(item, {
      verifyImageBase64: '',
      verifyImageMime: '',
      verifyImagePreview: '',
      clientAttemptId: makeClientAttemptId('attempt'),
    });
  };

  const handleSyncPending = async () => {
    setSyncingPending(true);
    try {
      const res = await syncPendingReviewSchedules(token);
      await loadQueue();
      onNotify?.(
        'success',
        res.syncedCount > 0
          ? `已同步 ${res.syncedCount} 条待巩固错题/薄弱点至今日复习队列`
          : '当前待巩固错题与薄弱点均已在复习队列中'
      );
    } catch (err) {
      if (!checkSchemaError(err)) {
        onNotify?.('error', err instanceof Error ? err.message : '同步待复习项目失败');
      }
    } finally {
      setSyncingPending(false);
    }
  };

  const handleVerifyAnswer = async (item: ReviewScheduleRecord) => {
    markCardActive(item.id);
    const draft = getDraft(item);
    const trimmedAnswer = draft.answerText.trim();
    const hasImage = Boolean(draft.verifyImageBase64);
    if (!trimmedAnswer && !hasImage) {
      onNotify?.('error', '请先输入你的作答或闭卷复述内容，再点击客观核验。');
      return;
    }
    setVerifyingId(item.id);
    try {
      const res = await verifyReviewAnswer(token, item.id, {
        answer_text: trimmedAnswer,
        ...(hasImage
          ? {
              imageBase64: draft.verifyImageBase64,
              mimeType: draft.verifyImageMime || 'image/jpeg',
            }
          : {}),
        provider: 'auto',
      });
      const ratio = res.objective_max_score > 0 ? res.objective_score / res.objective_max_score : 0;
      const nextMode: ObjectiveMode =
        res.is_correct && ratio >= 0.8 ? 'pass' : ratio >= 0.6 ? 'partial' : 'fail';
      const suggestedRating: SelfRatingChoice =
        nextMode === 'pass' ? (draft.rating === 'hard' ? 'hard' : 'good') : nextMode === 'partial' ? 'hard' : 'again';

      patchDraft(item, {
        objectiveMode: nextMode,
        objectiveScore: res.objective_score,
        objectiveMaxScore: res.objective_max_score,
        verifyFeedback: res.feedback,
        rating: suggestedRating,
        clientAttemptId: makeClientAttemptId('attempt'),
      });
      setRevealedAnswerIds((prev) => ({ ...prev, [item.id]: true }));
      onNotify?.(
        res.is_correct ? 'success' : 'error',
        `客观核验完成：${res.objective_score}/${res.objective_max_score} 分`
      );
    } catch (err) {
      if (!checkSchemaError(err)) {
        onNotify?.('error', err instanceof Error ? err.message : '客观核验失败');
      }
    } finally {
      setVerifyingId(null);
    }
  };

  const handleSubmitReview = async (
    item: ReviewScheduleRecord,
    outcome: 'completed' | 'skipped'
  ) => {
    const draft = getDraft(item);
    if (
      outcome === 'completed' &&
      !draft.answerText.trim() &&
      !draft.verifyImageBase64 &&
      draft.objectiveMode === 'unverified'
    ) {
      onNotify?.('error', '请填写客观作答/复述内容或选择客观核对结果后再提交复习记录。');
      return;
    }

    // 计算当前卡片单题耗时（取整秒，至少为 0）
    const startedAt = cardStartTimesRef.current[item.id];
    const durationSeconds = startedAt
      ? Math.max(0, Math.round((Date.now() - startedAt) / 1000))
      : 0;

    setSubmittingId(item.id);
    try {
      const isSkipped = outcome === 'skipped';
      const objectiveVerified = !isSkipped && draft.objectiveMode !== 'unverified';
      const maxScore = Math.max(1, Number(draft.objectiveMaxScore) || 10);
      const score =
        draft.objectiveMode === 'pass'
          ? Math.max(Math.round(maxScore * 0.8 * 10) / 10, Math.min(maxScore, Number(draft.objectiveScore) || maxScore))
          : draft.objectiveMode === 'partial'
          ? Math.min(Math.round(maxScore * 0.79 * 10) / 10, Math.max(Math.round(maxScore * 0.6 * 10) / 10, Number(draft.objectiveScore) || Math.round(maxScore * 0.7)))
          : 0;

      const isCorrect = isSkipped
        ? null
        : objectiveVerified
        ? score / maxScore >= 0.6 && draft.rating !== 'again'
        : draft.rating === 'good';

      const composedNote = [
        draft.answerText.trim()
          ? `【客观作答】${draft.answerText.trim()}`
          : draft.verifyImageBase64
          ? '【客观作答】已上传手写过程照片核验'
          : '',
        draft.verifyFeedback.trim() ? `【核验反馈】${draft.verifyFeedback.trim()}` : '',
        draft.note.trim() ? `【复盘备注】${draft.note.trim()}` : '',
      ]
        .filter(Boolean)
        .join('\n')
        .slice(0, 1000);

      const res = await submitReviewAttempt(token, {
        schedule_id: item.id,
        session_id: activeSessionId || undefined,
        practice_mode: draft.practiceMode,
        outcome,
        rating: isSkipped ? 'skipped' : draft.rating,
        is_correct: isCorrect,
        objective_verified: objectiveVerified,
        objective_score: objectiveVerified ? score : null,
        objective_max_score: objectiveVerified ? maxScore : null,
        duration_seconds: durationSeconds,
        client_attempt_id: draft.clientAttemptId,
        note: composedNote,
        study_date: todayDate,
      });

      const updatedSched = res.schedule;
      setSchedules((prev) =>
        prev.map((row) => (row.id === item.id && updatedSched ? updatedSched : row))
      );

      // Update today's summary counter if not idempotent replay
      if (!res.idempotent && !isSkipped) {
        setTodaySummary((prev) =>
          prev
            ? {
                ...prev,
                completed_today_count: prev.completed_today_count + 1,
                objective_pass_today_count:
                  prev.objective_pass_today_count + (objectiveVerified && isCorrect ? 1 : 0),
              }
            : {
                today: todayDate,
                completed_today_count: 1,
                objective_pass_today_count: objectiveVerified && isCorrect ? 1 : 0,
              }
        );
      }

      // Refresh attempt history if drawer open or already loaded
      if (expandedHistoryIds[item.id] || attemptsBySchedule[item.id]) {
        void loadScheduleHistory(item.id);
      }

      // 提交后重置该卡片草稿（含已选图片）与开始作答时间戳
      cardStartTimesRef.current[item.id] = Date.now();
      setDrafts((prev) => ({
        ...prev,
        [item.id]: createInitialDraft(updatedSched || item),
      }));

      onNotify?.(
        'success',
        isSkipped
          ? `已跳过今日复习，下次将于 ${updatedSched?.due_date || '明日'} 提醒`
          : `复习已记录！下次复习日期：${updatedSched?.due_date || '待定'}（当前间隔 ${updatedSched?.interval_days || 1} 天）`
      );
    } catch (err) {
      if (!checkSchemaError(err)) {
        onNotify?.('error', err instanceof Error ? err.message : '提交复习记录失败');
      }
    } finally {
      setSubmittingId(null);
    }
  };

  const handleCorrectAttempt = async (
    scheduleItem: ReviewScheduleRecord,
    targetAttempt: ReviewAttemptRecord,
    nextRating: ReviewRating
  ) => {
    setCorrectingAttemptId(targetAttempt.id);
    try {
      const isCorrect = nextRating === 'good' || nextRating === 'easy';
      const res = await submitAttemptCorrection(token, targetAttempt.id, {
        outcome: 'completed',
        rating: nextRating,
        is_correct: isCorrect,
        objective_verified: targetAttempt.objective_verified,
        objective_score: targetAttempt.objective_verified ? targetAttempt.objective_score : null,
        objective_max_score: targetAttempt.objective_verified
          ? targetAttempt.objective_max_score
          : null,
        client_attempt_id: makeClientAttemptId('corr'),
        note: `用户纠错：将原自评调整为「${formatRatingLabel(nextRating)}」`,
      });
      if (res.schedule) {
        setSchedules((prev) =>
          prev.map((row) => (row.id === scheduleItem.id ? res.schedule! : row))
        );
      }
      await loadScheduleHistory(scheduleItem.id);
      onNotify?.('success', '已追加纠错记录并重算下次复习时间');
    } catch (err) {
      if (!checkSchemaError(err)) {
        onNotify?.('error', err instanceof Error ? err.message : '提交纠错失败');
      }
    } finally {
      setCorrectingAttemptId(null);
    }
  };

  const handleTogglePause = async (item: ReviewScheduleRecord) => {
    const nextStatus = item.status === 'paused' ? 'active' : 'paused';
    try {
      const res = await updateReviewSchedule(token, item.id, { status: nextStatus });
      setSchedules((prev) => prev.map((r) => (r.id === item.id ? res.schedule : r)));
      onNotify?.(
        'success',
        nextStatus === 'paused' ? '已暂停该项复习调度' : '已恢复该项复习调度'
      );
    } catch (err) {
      if (!checkSchemaError(err)) {
        onNotify?.('error', err instanceof Error ? err.message : '更新调度状态失败');
      }
    }
  };

  const handleLaunchVariant = async (item: ReviewScheduleRecord) => {
    if (!item.wrong_question_id || !onStartVariantRepractice) return;
    setStartingVariantId(item.id);
    try {
      const ok = await onStartVariantRepractice([item.wrong_question_id], 'auto');
      if (ok) {
        patchDraft(item, { practiceMode: 'variant' });
        onNotify?.(
          'success',
          '已启动后台同源变式重练卷生成，生成完成后可在顶部任务提示或「出卷练测」做题并回来登记结果！'
        );
      }
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '发起变式练习失败');
    } finally {
      setStartingVariantId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Top Actions */}
      <section className="academic-card rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)] tracking-tight inline-flex items-center gap-2">
              <RotateCcw className="w-5 h-5 text-[var(--accent-text)]" />
              今日复习与智能间隔调度
            </h2>
            <span className="px-2 py-0.5 rounded-md text-[11px] font-medium academic-subtle text-[var(--text-secondary)] tabular-nums">
              1 → 3 → 7 → 14 → 30 天确定性调度
            </span>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            到期错题与薄弱点集中闭环巩固；需「客观作答结果 + 自评档位」双因子验证，严禁单次答对或纯主观自评直接判掌握。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSyncPending()}
            disabled={syncingPending}
            className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            {syncingPending ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent-text)]" />
            )}
            同步待巩固错题 / 薄弱点
          </button>

          <button
            type="button"
            onClick={() => void loadQueue()}
            disabled={loading}
            className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新队列
          </button>
        </div>
      </section>

      {/* 5-KPI Summary Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="academic-card rounded-2xl p-3.5 space-y-1">
          <div className="text-[11px] text-[var(--text-muted)]">逾期未复习 / 逾期任务</div>
          <div className="text-lg font-bold text-rose-600 dark:text-rose-400 tabular-nums">
            {metrics.overdueCount} 项 / {overdueTasks.length} 任务
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">建议优先清零逾期项</div>
        </div>

        <div className="academic-card rounded-2xl p-3.5 space-y-1">
          <div className="text-[11px] text-[var(--text-muted)]">今日到期错题</div>
          <div className="text-lg font-bold text-[var(--text-primary)] tabular-nums">
            {metrics.dueTodayWrongCount} 题
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">支持原题重做或变式重练</div>
        </div>

        <div className="academic-card rounded-2xl p-3.5 space-y-1">
          <div className="text-[11px] text-[var(--text-muted)]">到期薄弱知识点</div>
          <div className="text-lg font-bold text-[var(--text-primary)] tabular-nums">
            {metrics.dueTodayWeakCount} 项
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">支持闭卷复述与微核验</div>
        </div>

        <div className="academic-card rounded-2xl p-3.5 space-y-1">
          <div className="text-[11px] text-[var(--text-muted)]">重复错误高危提醒</div>
          <div className="text-lg font-bold text-amber-600 dark:text-amber-400 tabular-nums">
            {metrics.repeatedCount} 项
          </div>
          <div className="text-[11px] text-[var(--text-secondary)]">多次出错需缩短间隔重练</div>
        </div>

        <div className="academic-card rounded-2xl p-3.5 space-y-1 col-span-2 sm:col-span-1">
          <div className="text-[11px] text-[var(--text-muted)]">今日复习完成情况</div>
          <div className="text-lg font-bold text-emerald-600 dark:text-emerald-400 tabular-nums">
            已完成 {todaySummary?.completed_today_count || 0} 次
          </div>
          <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">
            客观答对 {todaySummary?.objective_pass_today_count || 0} 次 · 剩余到期 {metrics.dueTotal} 项
          </div>
        </div>
      </section>

      {/* Overdue Plan Tasks Panel (if any) */}
      {overdueTasks.length > 0 && (
        <section className="academic-card rounded-2xl p-4 border-amber-500/30 bg-amber-500/5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-semibold text-amber-700 dark:text-amber-300 inline-flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4" />
              存在 {overdueTasks.length} 项往日逾期未完成计划任务
            </div>
            {onBackToDashboard && (
              <button
                type="button"
                onClick={onBackToDashboard}
                className="text-xs font-medium text-[var(--accent-text)] hover:underline"
              >
                前往督学站处理任务 →
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {overdueTasks.slice(0, 6).map((task) => (
              <div
                key={task.id}
                className="px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center justify-between gap-2 text-xs"
              >
                <span className="truncate text-[var(--text-primary)]">
                  [{task.subject}] {task.title}
                </span>
                <span className="shrink-0 text-[11px] text-rose-600 dark:text-rose-400 tabular-nums">
                  逾期（{task.plan_date}）
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Filter & Subject Bar */}
      <section className="academic-card rounded-2xl p-3.5 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'due_all', label: `今日待复习 (${metrics.dueTotal})` },
              { id: 'overdue', label: `仅看逾期 (${metrics.overdueCount})` },
              { id: 'due_wrong', label: `到期错题 (${metrics.dueTodayWrongCount})` },
              { id: 'due_weak', label: `到期薄弱点 (${metrics.dueTodayWeakCount})` },
              { id: 'repeated', label: `重复错误 (${metrics.repeatedCount})` },
              { id: 'all', label: `全部记录 (${schedules.length})` },
            ] as Array<{ id: QueueFilter; label: string }>
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`min-h-[34px] px-3 py-1 rounded-xl text-xs font-medium transition-colors tabular-nums ${
                filter === tab.id
                  ? 'bg-[var(--accent)] text-white font-semibold'
                  : 'academic-subtle text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <span className="text-xs text-[var(--text-muted)] shrink-0">科目筛选：</span>
          <select
            value={subjectFilter}
            onChange={(e) => setSubjectFilter(e.target.value)}
            className="academic-input min-h-[34px] px-2.5 py-1 rounded-xl text-xs"
            aria-label="按科目筛选复习项"
          >
            {subjectOptions.map((subj) => (
              <option key={subj} value={subj}>
                {subj}
              </option>
            ))}
          </select>
        </div>
      </section>

      {errorMsg && (
        <div className="academic-card rounded-2xl p-4 border-rose-500/30 bg-rose-500/8 text-xs text-rose-600 dark:text-rose-300 flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => void loadQueue()}
            className="px-3 py-1 rounded-lg border border-rose-500/30 font-medium hover:bg-rose-500/10"
          >
            重试
          </button>
        </div>
      )}

      {/* Review Schedule List */}
      {loading ? (
        <div className="academic-card rounded-2xl py-12 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
          <Loader2 className="w-4 h-4 animate-spin" />
          正在加载今日到期复习调度队列...
        </div>
      ) : filteredSchedules.length === 0 ? (
        <div className="academic-card rounded-2xl p-8 text-center space-y-3">
          <CheckCircle2 className="w-8 h-8 mx-auto text-emerald-500" />
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              {filter === 'due_all'
                ? '当前筛选条件下暂无到期复习项'
                : '该筛选条件下暂无匹配复习记录'}
            </h3>
            <p className="text-xs text-[var(--text-secondary)] max-w-lg mx-auto leading-relaxed">
              新批改产生的错题或查漏补缺薄弱点会自动幂等加入本队列；如果错题本中已有历史错题，也可点击上方「同步待巩固错题 / 薄弱点」一键导入。
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {filter !== 'all' && (
              <button
                type="button"
                onClick={() => setFilter('all')}
                className="min-h-[36px] px-3.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)]"
              >
                查看全部调度记录
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleSyncPending()}
              disabled={syncingPending}
              className="min-h-[36px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              {syncingPending && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              同步待巩固错题 / 薄弱点
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredSchedules.map((item) => {
            const draft = getDraft(item);
            const subjStyle = getSubjectColorStyle(item.subject, subjects);
            const q = item.wrong_questions?.questions || null;
            const wq = item.wrong_questions || null;
            const wp = item.weak_points || null;
            const overdueDays =
              item.status === 'active' && item.due_date < todayDate
                ? diffDaysIso(item.due_date, todayDate)
                : 0;
            const isRepeatedError =
              item.repeat_error_count > 0 || (wp?.hit_count || 0) >= 2;
            const isRevealed = Boolean(revealedAnswerIds[item.id]);
            const historyOpen = Boolean(expandedHistoryIds[item.id]);
            const historyList = attemptsBySchedule[item.id] || [];
            const isArchived = item.status === 'archived';

            return (
              <article
                key={item.id}
                onFocusCapture={() => markCardActive(item.id)}
                className={`academic-card rounded-2xl p-4 sm:p-5 space-y-4 ${
                  isRepeatedError && !isArchived ? 'border-rose-500/35' : ''
                }`}
              >
                {/* Item Header */}
                <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-md text-[11px] font-semibold border ${subjStyle.badge}`}
                      >
                        {item.subject}
                      </span>

                      <span className="px-2 py-0.5 rounded-md text-[11px] font-medium academic-subtle text-[var(--text-secondary)]">
                        {item.source_type === 'wrong_question' ? '错题复习' : '薄弱点巩固'}
                      </span>

                      {overdueDays > 0 ? (
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/25 tabular-nums">
                          已逾期 {overdueDays} 天（应于 {item.due_date}）
                        </span>
                      ) : item.status === 'active' && item.due_date === todayDate ? (
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/25">
                          今日到期
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-medium academic-subtle text-[var(--text-muted)] tabular-nums">
                          {STUDY_UI_LABELS.scheduleStatus[item.status]} · 下次 {item.due_date}
                        </span>
                      )}

                      {isRepeatedError && (
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/25 inline-flex items-center gap-1 tabular-nums">
                          <AlertTriangle className="w-3 h-3" />
                          重复出错 {item.repeat_error_count} 次
                          {wp?.hit_count && wp.hit_count >= 2 ? ` · 累计命中 ${wp.hit_count} 次` : ''}
                        </span>
                      )}

                      <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-[var(--accent-soft)] text-[var(--accent-text)]">
                        {STUDY_UI_LABELS.masteryLabel[item.mastery_label]}
                      </span>
                    </div>

                    <h3 className="text-sm sm:text-[15px] font-semibold text-[var(--text-primary)] break-words">
                      {item.knowledge_point || item.source_title}
                    </h3>
                  </div>

                  {/* Deterministic Ladder & Schedule Controls */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <div className="px-2.5 py-1 rounded-xl academic-subtle text-[11px] text-[var(--text-secondary)] tabular-nums inline-flex items-center gap-1.5">
                      <CalendarClock className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                      <span>
                        当前阶梯 {LADDER_DAYS[Math.min(4, Math.max(0, item.step_index))]} 天 · 连续答对{' '}
                        {item.consecutive_correct} 次
                      </span>
                    </div>

                    {!isArchived && (
                      <button
                        type="button"
                        onClick={() => void handleTogglePause(item)}
                        className="min-h-[32px] px-2.5 py-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] inline-flex items-center gap-1"
                      >
                        {item.status === 'paused' ? (
                          <>
                            <PlayCircle className="w-3.5 h-3.5" />
                            恢复
                          </>
                        ) : (
                          <>
                            <PauseCircle className="w-3.5 h-3.5" />
                            暂停
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>

                {/* Source Content Rendering with MathText */}
                {isArchived ? (
                  <div className="academic-subtle rounded-xl p-3.5 text-xs text-[var(--text-secondary)] flex items-center gap-2">
                    <Archive className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
                    <span>
                      关联原记录已在错题本/薄弱点库中移除（原因：{item.archived_reason || 'source_deleted'}），该调度项已自动归档并完整保留历史复习轨迹。
                    </span>
                  </div>
                ) : item.source_type === 'wrong_question' && q ? (
                  <div className="academic-subtle rounded-xl p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[var(--text-secondary)]">
                        {q.q_type || '错题原题'} · 错因：{wq?.error_reason || '重点巩固'}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setRevealedAnswerIds((prev) => ({
                            ...prev,
                            [item.id]: !prev[item.id],
                          }))
                        }
                        className="inline-flex items-center gap-1 text-[var(--accent-text)] font-medium hover:underline"
                      >
                        {isRevealed ? (
                          <>
                            <EyeOff className="w-3.5 h-3.5" />
                            收起参考答案与解析
                          </>
                        ) : (
                          <>
                            <Eye className="w-3.5 h-3.5" />
                            先闭卷作答，再点此核对答案
                          </>
                        )}
                      </button>
                    </div>

                    <MathText content={q.stem} className="text-sm" />

                    {Array.isArray(q.options_json) && q.options_json.length > 0 && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                        {q.options_json.map((opt, idx) => (
                          <div
                            key={idx}
                            className="px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs"
                          >
                            <MathText content={String(opt)} className="text-xs" />
                          </div>
                        ))}
                      </div>
                    )}

                    {isRevealed && (
                      <div className="mt-2 pt-3 border-t border-[var(--border-subtle)] space-y-2">
                        <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
                          参考答案：
                        </div>
                        <MathText content={q.answer} className="text-xs" />
                        {q.analysis && (
                          <>
                            <div className="text-xs font-semibold text-[var(--text-primary)] pt-1">
                              标准解析：
                            </div>
                            <MathText content={q.analysis} className="text-xs" />
                          </>
                        )}
                      </div>
                    )}
                  </div>
                ) : wp ? (
                  <div className="academic-subtle rounded-xl p-4 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[var(--text-secondary)]">
                        子模块：{wp.sub_module} · 长期记忆分：{wp.mastery_score}/100
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setRevealedAnswerIds((prev) => ({
                            ...prev,
                            [item.id]: !prev[item.id],
                          }))
                        }
                        className="inline-flex items-center gap-1 text-[var(--accent-text)] font-medium hover:underline"
                      >
                        {isRevealed ? (
                          <>
                            <EyeOff className="w-3.5 h-3.5" />
                            收起历史避坑笔记
                          </>
                        ) : (
                          <>
                            <Eye className="w-3.5 h-3.5" />
                            查看历史避坑笔记
                          </>
                        )}
                      </button>
                    </div>
                    <p className="text-xs text-[var(--text-secondary)]">
                      请先闭卷写出「{wp.knowledge_point}」的核心定义/定理边界、常见陷阱与典型解题切入点。
                    </p>
                    {isRevealed && wp.ai_summary && (
                      <div className="pt-2 border-t border-[var(--border-subtle)]">
                        <MathText content={wp.ai_summary} className="text-xs" />
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="academic-subtle rounded-xl p-3.5 text-xs text-[var(--text-secondary)]">
                    {item.source_title}
                  </div>
                )}

                {/* Interactive Review Execution Form */}
                {!isArchived && (
                  <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 space-y-3.5">
                    {/* Practice Mode + Variant Launch */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-medium text-[var(--text-secondary)] mr-1">
                          练习形式：
                        </span>
                        {(
                          [
                            { id: 'original', label: '原题重做' },
                            { id: 'variant', label: '变式迁移' },
                            { id: 'recall', label: '闭卷复述' },
                          ] as Array<{ id: ReviewPracticeMode; label: string }>
                        ).map((mode) => (
                          <button
                            key={mode.id}
                            type="button"
                            onClick={() => patchDraft(item, { practiceMode: mode.id })}
                            className={`min-h-[32px] px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                              draft.practiceMode === mode.id
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            {mode.label}
                          </button>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {item.wrong_question_id && onStartVariantRepractice && (
                          <button
                            type="button"
                            onClick={() => void handleLaunchVariant(item)}
                            disabled={startingVariantId === item.id}
                            className="min-h-[32px] px-3 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--accent-text)] inline-flex items-center gap-1.5 disabled:opacity-50"
                          >
                            {startingVariantId === item.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5" />
                            )}
                            发起同源变式重练
                          </button>
                        )}
                        {item.weak_point_id && onOpenAdvisor && (
                          <button
                            type="button"
                            onClick={onOpenAdvisor}
                            className="min-h-[32px] px-3 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--accent-text)]"
                          >
                            前往查漏补缺微测验 →
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Objective Answer Input + Photo Upload + Verification */}
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label
                          htmlFor={`review-answer-${item.id}`}
                          className="text-xs font-semibold text-[var(--text-primary)]"
                        >
                          客观作答 / 闭卷推导内容
                        </label>
                        <div className="flex flex-wrap items-center gap-2">
                          <label
                            className={`min-h-[32px] px-3 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                              compressingImageId === item.id || verifyingId === item.id
                                ? 'opacity-50 pointer-events-none'
                                : ''
                            }`}
                          >
                            {compressingImageId === item.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--accent-text)]" />
                            ) : (
                              <Camera className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                            )}
                            <span>
                              {draft.verifyImagePreview ? '重拍 / 换图' : '拍照上传手写过程'}
                            </span>
                            <input
                              type="file"
                              accept="image/*"
                              capture="environment"
                              disabled={compressingImageId === item.id || verifyingId === item.id}
                              onChange={(e) => void handleVerifyImagePick(item, e)}
                              className="hidden"
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() => void handleVerifyAnswer(item)}
                            disabled={verifyingId === item.id || compressingImageId === item.id}
                            className="min-h-[32px] px-3 py-1 rounded-lg bg-[var(--accent-soft)] hover:opacity-90 text-[var(--accent-text)] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                          >
                            {verifyingId === item.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <ShieldCheck className="w-3.5 h-3.5" />
                            )}
                            客观核验作答
                          </button>
                        </div>
                      </div>

                      <textarea
                        id={`review-answer-${item.id}`}
                        rows={2}
                        value={draft.answerText}
                        onChange={(e) =>
                          patchDraft(item, { answerText: e.target.value })
                        }
                        placeholder={
                          item.source_type === 'wrong_question'
                            ? '写下你的重做选项（如 B）或核心求解步骤与最终结论，也可直接拍照上传手写过程...'
                            : '写下闭卷复述的定理条件、关键结论或典型易错点，也可直接拍照上传手写笔记...'
                        }
                        className="academic-input w-full rounded-xl p-2.5 text-xs leading-relaxed resize-y"
                      />

                      {draft.verifyImagePreview && (
                        <div className="flex flex-wrap items-center gap-3 p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                          <img
                            src={draft.verifyImagePreview}
                            alt="手写过程预览"
                            className="w-20 h-20 object-cover rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] shrink-0"
                          />
                          <div className="flex-1 min-w-0 space-y-1">
                            <div className="text-xs font-medium text-[var(--text-primary)]">
                              已附加手写过程照片
                            </div>
                            <p className="text-[11px] text-[var(--text-muted)]">
                              可直接点击「客观核验作答」识图核验，文字作答区可留空。
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleClearVerifyImage(item)}
                            disabled={verifyingId === item.id}
                            className="min-h-[30px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-rose-600 dark:text-rose-400 inline-flex items-center gap-1 shrink-0 disabled:opacity-50"
                          >
                            <X className="w-3.5 h-3.5" />
                            移除图片
                          </button>
                        </div>
                      )}

                      {draft.verifyFeedback && (
                        <div className="rounded-xl p-2.5 academic-subtle text-xs text-[var(--text-secondary)]">
                          <span className="font-semibold text-[var(--text-primary)]">
                            核验反馈（{draft.objectiveScore}/{draft.objectiveMaxScore} 分）：
                          </span>
                          {draft.verifyFeedback}
                        </div>
                      )}
                    </div>

                    {/* Objective Verification Result Selector */}
                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        客观结果确认（用于确定性调度与防虚高掌握校验）
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        {(
                          [
                            {
                              id: 'pass',
                              label: '客观答对（≥80%）',
                              score: draft.objectiveMaxScore,
                            },
                            {
                              id: 'partial',
                              label: '部分对 / 缺步骤',
                              score: Math.round(draft.objectiveMaxScore * 0.7),
                            },
                            { id: 'fail', label: '客观答错（<60%）', score: 0 },
                            { id: 'unverified', label: '未核对客观答案', score: draft.objectiveScore },
                          ] as Array<{ id: ObjectiveMode; label: string; score: number }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              patchDraft(item, {
                                objectiveMode: opt.id,
                                objectiveScore: opt.score,
                                rating:
                                  opt.id === 'fail'
                                    ? 'again'
                                    : opt.id === 'partial'
                                    ? 'hard'
                                    : draft.rating,
                              })
                            }
                            className={`min-h-[34px] px-2.5 py-1.5 rounded-xl text-[11px] font-medium border text-left transition-colors ${
                              draft.objectiveMode === opt.id
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* 3-tier Self Rating */}
                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-[var(--text-primary)]">
                        自评档位（必填）
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        {SELF_RATING_OPTIONS.map((opt) => {
                          const active = draft.rating === opt.value;
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => patchDraft(item, { rating: opt.value })}
                              className={`p-2.5 rounded-xl border text-left transition-colors ${
                                active
                                  ? opt.activeClass
                                  : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]'
                              }`}
                            >
                              <div className="text-xs font-semibold">{opt.label}</div>
                              <div className="text-[10px] opacity-80 mt-0.5">{opt.hint}</div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {/* Actions Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => void handleSubmitReview(item, 'skipped')}
                        disabled={submittingId === item.id}
                        className="min-h-[36px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-secondary)] disabled:opacity-50"
                      >
                        今日暂跳过（延后 1 天）
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleSubmitReview(item, 'completed')}
                        disabled={submittingId === item.id}
                        className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                      >
                        {submittingId === item.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        )}
                        提交本次复习并计算下次时间
                      </button>
                    </div>
                  </div>
                )}

                {/* Attempt History & Next Review Schedule Footer */}
                <div className="pt-1 border-t border-[var(--border-subtle)] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-3 text-[var(--text-secondary)] tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Clock3 className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                        下次复习日期：
                        <strong className="text-[var(--text-primary)]">{item.due_date}</strong>
                      </span>
                      <span>
                        三维掌握度：{Math.round(item.overall_mastery)} 分（理解{' '}
                        {Math.round(item.understanding_score)} · 迁移{' '}
                        {Math.round(item.application_score)} · 稳定{' '}
                        {Math.round(item.stability_score)}）
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => toggleHistoryDrawer(item.id)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-text)] hover:underline"
                    >
                      <History className="w-3.5 h-3.5" />
                      查看复习历史轨迹（review_attempts）
                      {historyOpen ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>

                  {historyOpen && (
                    <div className="academic-subtle rounded-xl p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                        <span>不可变复习作答与纠错历史（含时间、模式、客观验分与自评）</span>
                        <span>ISO 调度时间：{item.next_review_at_iso || `${item.due_date}T00:00:00.000+08:00`}</span>
                      </div>

                      {loadingHistoryId === item.id ? (
                        <div className="py-4 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          加载复习历史轨迹...
                        </div>
                      ) : historyList.length === 0 ? (
                        <p className="text-xs text-[var(--text-muted)] py-2">
                          暂无历史复习提交记录，完成本次巩固后将自动写入不可变轨迹。
                        </p>
                      ) : (
                        <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                          {historyList.map((att) => (
                            <div
                              key={att.id}
                              className="p-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs space-y-1"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-semibold text-[var(--text-primary)] tabular-nums">
                                    {att.study_date}
                                  </span>
                                  <span className="px-1.5 py-0.5 rounded text-[10px] academic-subtle text-[var(--text-secondary)]">
                                    {STUDY_UI_LABELS.practiceMode[att.practice_mode]}
                                  </span>
                                  {att.attempt_kind === 'correction' && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 font-medium">
                                      纠错记录
                                    </span>
                                  )}
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                      att.rating === 'again'
                                        ? 'bg-rose-500/12 text-rose-600 dark:text-rose-300'
                                        : att.rating === 'hard'
                                        ? 'bg-amber-500/12 text-amber-700 dark:text-amber-300'
                                        : att.outcome === 'skipped'
                                        ? 'bg-slate-500/12 text-[var(--text-muted)]'
                                        : 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                    }`}
                                  >
                                    {formatRatingLabel(att.rating)}
                                  </span>
                                  {att.objective_verified ? (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] bg-[var(--accent-soft)] text-[var(--accent-text)] tabular-nums">
                                      客观得分 {att.objective_score}/{att.objective_max_score}
                                    </span>
                                  ) : (
                                    <span className="text-[10px] text-[var(--text-muted)]">
                                      未客观验分
                                    </span>
                                  )}
                                </div>

                                {att.attempt_kind === 'attempt' && !isArchived && (
                                  <div className="flex items-center gap-1.5">
                                    <Wrench className="w-3 h-3 text-[var(--text-muted)]" />
                                    <button
                                      type="button"
                                      disabled={correctingAttemptId === att.id}
                                      onClick={() =>
                                        void handleCorrectAttempt(
                                          item,
                                          att,
                                          att.rating === 'again' ? 'good' : 'again'
                                        )
                                      }
                                      className="text-[11px] text-[var(--accent-text)] hover:underline disabled:opacity-50"
                                    >
                                      {att.rating === 'again' ? '纠错为独立完成' : '纠错为仍不会'}
                                    </button>
                                  </div>
                                )}
                              </div>

                              {att.note && (
                                <p className="text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap leading-relaxed">
                                  {att.note}
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
