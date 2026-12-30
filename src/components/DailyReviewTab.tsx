import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpenCheck,
  CalendarCheck2,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileWarning,
  Flame,
  History,
  Layers,
  ListChecks,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  analyzeDailyReview,
  fetchDailyReview,
  fetchRecentDailyReviews,
  fetchStudyPlans,
  saveStudyPlan,
  upsertDailyReview,
} from '../lib/studyApi';
import {
  DailyReviewAiAnalysis,
  DailyReviewAiDraftPayload,
  DailyReviewAiTomorrowPlanDraft,
  DailyReviewAiTomorrowTaskDraft,
  DailyReviewDayContext,
  DailyReviewLiveStats,
  DailyReviewMasteredPoint,
  DailyReviewRecord,
  ProviderChoice,
  STUDY_UI_LABELS,
  StudyPlanRecord,
  StudySessionActivityType,
  StudyTaskType,
  SubjectConfig,
} from '../types';

interface DailyReviewTabProps {
  token: string;
  subjects: SubjectConfig[];
  onNotify?: (type: 'success' | 'error', message: string) => void;
  onBackToDashboard?: () => void;
  onSchemaMissing?: () => void;
}

interface CandidateKnowledgePoint {
  key: string;
  subject: string;
  knowledge_point: string;
  source: string;
  isCustom?: boolean;
}

const ACTIVITY_META: Array<{
  key: StudySessionActivityType;
  label: string;
  barClass: string;
  dotClass: string;
}> = [
  {
    key: 'deep_study',
    label: '听课 / 阅读',
    barClass: 'bg-blue-600 dark:bg-blue-500',
    dotClass: 'bg-blue-600 dark:bg-blue-400',
  },
  {
    key: 'practice',
    label: '做题练习',
    barClass: 'bg-emerald-600 dark:bg-emerald-500',
    dotClass: 'bg-emerald-600 dark:bg-emerald-400',
  },
  {
    key: 'review',
    label: '复盘 / 回忆',
    barClass: 'bg-amber-500 dark:bg-amber-400',
    dotClass: 'bg-amber-500 dark:bg-amber-400',
  },
  {
    key: 'mock_exam',
    label: '全真模考',
    barClass: 'bg-indigo-600 dark:bg-indigo-400',
    dotClass: 'bg-indigo-600 dark:bg-indigo-400',
  },
];

const TASK_TYPE_OPTIONS: Array<{ value: StudyTaskType; label: string }> = [
  { value: 'review', label: '复习巩固' },
  { value: 'practice', label: '做题练习' },
  { value: 'study', label: '新学（听课/阅读）' },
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

function addDays(dateStr: string, offset: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

function formatMinutesHuman(totalMinutes: number): string {
  const mins = Math.max(0, Math.round(totalMinutes));
  if (mins < 60) return `${mins} 分钟`;
  const h = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem > 0 ? `${h} 小时 ${rem} 分钟` : `${h} 小时`;
}

function extractQuestionKp(
  questions:
    | {
        knowledge_point?: string;
        stem?: string;
      }
    | Array<{
        knowledge_point?: string;
        stem?: string;
      }>
    | null
    | undefined
): { knowledgePoint: string; stem: string } {
  const q = Array.isArray(questions) ? questions[0] : questions;
  return {
    knowledgePoint: String(q?.knowledge_point || '').trim(),
    stem: String(q?.stem || '').trim(),
  };
}

function makeDraftTaskId(): string {
  return `draft_task_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function parseSavedAiDraft(raw: Record<string, unknown> | undefined | null): DailyReviewAiDraftPayload {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as DailyReviewAiDraftPayload;
}

export const DailyReviewTab: React.FC<DailyReviewTabProps> = ({
  token,
  subjects,
  onNotify,
  onBackToDashboard,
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

  const [selectedDate, setSelectedDate] = useState<string>(todayDate);
  const tomorrowDate = useMemo(() => addDays(selectedDate, 1), [selectedDate]);

  // Loaded data states
  const [loadingDay, setLoadingDay] = useState(true);
  const [dayError, setDayError] = useState('');
  const [savedReview, setSavedReview] = useState<DailyReviewRecord | null>(null);
  const [liveStats, setLiveStats] = useState<DailyReviewLiveStats | null>(null);
  const [dayContext, setDayContext] = useState<DailyReviewDayContext | null>(null);
  const [recentReviews, setRecentReviews] = useState<DailyReviewRecord[]>([]);
  const [loadingRecent, setLoadingRecent] = useState(true);
  const [existingTomorrowPlan, setExistingTomorrowPlan] = useState<StudyPlanRecord | null>(null);

  // Form states (editable)
  const [recallText, setRecallText] = useState('');
  const [blockersText, setBlockersText] = useState('');
  const [tomorrowFocus, setTomorrowFocus] = useState('');
  const [moodScore, setMoodScore] = useState<number | null>(null);
  const [efficiencyScore, setEfficiencyScore] = useState<number | null>(null);

  // Explicit user-confirmed mastered points (NEVER auto-checked from lecture/reading duration)
  const [confirmedMastered, setConfirmedMastered] = useState<
    Record<string, DailyReviewMasteredPoint>
  >({});
  const [customPoints, setCustomPoints] = useState<
    Array<{ key: string; subject: string; knowledge_point: string }>
  >([]);
  const [newPointSubject, setNewPointSubject] = useState<string>(
    () => subjectChoices[0] || '综合备考'
  );
  const [newPointText, setNewPointText] = useState('');

  // AI analysis + editable tomorrow draft
  const [provider, setProvider] = useState<ProviderChoice>('auto');
  const [analyzingAi, setAnalyzingAi] = useState(false);
  const [aiError, setAiError] = useState('');
  const [aiProviderUsed, setAiProviderUsed] = useState('');
  const [aiAnalysis, setAiAnalysis] = useState<DailyReviewAiAnalysis | null>(null);
  const [editableDraftPlan, setEditableDraftPlan] =
    useState<DailyReviewAiTomorrowPlanDraft | null>(null);
  const [confirmedPlanDate, setConfirmedPlanDate] = useState<string | null>(null);

  const [savingReview, setSavingReview] = useState(false);
  const [confirmingTomorrowPlan, setConfirmingTomorrowPlan] = useState(false);
  const [dirty, setDirty] = useState(false);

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

  const loadRecentHistory = useCallback(async () => {
    setLoadingRecent(true);
    try {
      const res = await fetchRecentDailyReviews(token);
      setRecentReviews(res.reviews || []);
    } catch (err) {
      checkSchemaError(err);
    } finally {
      setLoadingRecent(false);
    }
  }, [token, checkSchemaError]);

  const loadDay = useCallback(
    async (dateStr: string) => {
      setLoadingDay(true);
      setDayError('');
      setAiError('');
      try {
        const nextDay = addDays(dateStr, 1);
        const [reviewPayload, tomorrowPlansRes] = await Promise.all([
          fetchDailyReview(token, dateStr),
          fetchStudyPlans(token, { date: nextDay }).catch(() => ({ plans: [] })),
        ]);

        const rev = reviewPayload.review;
        setSavedReview(rev);
        setLiveStats(reviewPayload.liveStats);
        setDayContext(reviewPayload.dayContext);
        setExistingTomorrowPlan(tomorrowPlansRes.plans?.[0] || null);

        if (rev) {
          setRecallText(rev.summary_text || '');
          setBlockersText(rev.blockers_text || '');
          setTomorrowFocus(rev.tomorrow_focus || '');
          setMoodScore(rev.mood_score ?? null);
          setEfficiencyScore(rev.efficiency_score ?? null);

          const draftJson = parseSavedAiDraft(rev.ai_draft_json);
          const restoredConfirmed: Record<string, DailyReviewMasteredPoint> = {};
          if (Array.isArray(draftJson.confirmed_mastered_points)) {
            for (const item of draftJson.confirmed_mastered_points) {
              if (item && item.key && item.knowledge_point) {
                restoredConfirmed[item.key] = item;
              }
            }
          }
          setConfirmedMastered(restoredConfirmed);
          setCustomPoints(
            Array.isArray(draftJson.custom_points) ? draftJson.custom_points : []
          );
          setAiAnalysis(draftJson.ai_analysis || null);
          setEditableDraftPlan(
            draftJson.editable_tomorrow_plan
              ? {
                  ...draftJson.editable_tomorrow_plan,
                  tasks: (draftJson.editable_tomorrow_plan.tasks || []).map((t) => ({
                    ...t,
                    id: t.id || makeDraftTaskId(),
                  })),
                }
              : null
          );
          setConfirmedPlanDate(draftJson.confirmed_tomorrow_plan_date || null);
        } else {
          setRecallText('');
          setBlockersText('');
          setTomorrowFocus('');
          setMoodScore(null);
          setEfficiencyScore(null);
          setConfirmedMastered({});
          setCustomPoints([]);
          setAiAnalysis(null);
          setEditableDraftPlan(null);
          setConfirmedPlanDate(null);
        }

        setAiProviderUsed('');
        setDirty(false);
      } catch (err) {
        if (!checkSchemaError(err)) {
          setDayError(err instanceof Error ? err.message : '读取每日复盘数据失败');
        }
      } finally {
        setLoadingDay(false);
      }
    },
    [token, checkSchemaError]
  );

  useEffect(() => {
    void loadRecentHistory();
  }, [loadRecentHistory]);

  useEffect(() => {
    void loadDay(selectedDate);
  }, [selectedDate, loadDay]);

  useEffect(() => {
    if (subjectChoices.length > 0 && !subjectChoices.includes(newPointSubject)) {
      setNewPointSubject(subjectChoices[0]);
    }
  }, [subjectChoices, newPointSubject]);

  // Build candidate knowledge points for explicit user mastery confirmation
  const candidatePoints = useMemo<CandidateKnowledgePoint[]>(() => {
    const map = new Map<string, CandidateKnowledgePoint>();
    const addCandidate = (
      subject: string,
      kp: string,
      source: string,
      isCustom = false
    ) => {
      const cleanKp = kp.trim();
      if (!cleanKp) return;
      const cleanSubj = subject.trim() || '综合备考';
      const key = `${cleanSubj}::${cleanKp}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          subject: cleanSubj,
          knowledge_point: cleanKp,
          source,
          isCustom,
        });
      }
    };

    for (const item of customPoints) {
      addCandidate(item.subject, item.knowledge_point, '手动补充', true);
    }

    if (dayContext) {
      for (const wp of dayContext.weak_points_today) {
        addCandidate(wp.subject, wp.knowledge_point, '当日薄弱点');
      }
      for (const wq of dayContext.wrong_questions_today) {
        const { knowledgePoint } = extractQuestionKp(wq.questions);
        if (knowledgePoint) {
          addCandidate(wq.subject, knowledgePoint, '当日错题');
        }
      }
      for (const att of dayContext.attempts_today) {
        if (att.knowledge_point) {
          addCandidate(att.subject, att.knowledge_point, '今日复习验收');
        }
      }
      for (const task of dayContext.tasks) {
        addCandidate(task.subject, task.title, '今日计划任务');
      }
    }

    for (const confirmed of Object.values(confirmedMastered)) {
      if (!map.has(confirmed.key)) {
        map.set(confirmed.key, {
          key: confirmed.key,
          subject: confirmed.subject,
          knowledge_point: confirmed.knowledge_point,
          source: confirmed.source || '已确认记录',
        });
      }
    }

    return Array.from(map.values());
  }, [dayContext, customPoints, confirmedMastered]);

  const confirmedList = useMemo(
    () => Object.values(confirmedMastered),
    [confirmedMastered]
  );

  // Duration breakdown metrics
  const totalSeconds = dayContext?.total_seconds || 0;
  const totalMinutes = Math.round(totalSeconds / 60);
  const deepStudySec = dayContext?.activity_seconds.deep_study || 0;
  const practiceSec = dayContext?.activity_seconds.practice || 0;
  const reviewSec = dayContext?.activity_seconds.review || 0;
  const mockExamSec = dayContext?.activity_seconds.mock_exam || 0;
  const activePracticeSec = practiceSec + mockExamSec;
  const lectureHeavyWarning =
    deepStudySec >= 1800 &&
    (activePracticeSec === 0 ? deepStudySec >= 1800 : deepStudySec > activePracticeSec * 2);

  const completedTasksCount = useMemo(
    () => (dayContext?.tasks || []).filter((t) => t.status === 'completed').length,
    [dayContext]
  );

  const handleToggleMastered = (point: CandidateKnowledgePoint) => {
    setConfirmedMastered((prev) => {
      const next = { ...prev };
      if (next[point.key]) {
        delete next[point.key];
      } else {
        next[point.key] = {
          key: point.key,
          subject: point.subject,
          knowledge_point: point.knowledge_point,
          source: point.source,
          confirmed_at: new Date().toISOString(),
        };
      }
      return next;
    });
    setDirty(true);
  };

  const handleAddCustomPoint = () => {
    const cleanKp = newPointText.trim();
    if (!cleanKp) return;
    const subj = newPointSubject.trim() || '综合备考';
    const key = `${subj}::${cleanKp}`;
    setCustomPoints((prev) => {
      if (prev.some((p) => p.key === key)) return prev;
      return [...prev, { key, subject: subj, knowledge_point: cleanKp }];
    });
    setNewPointText('');
    setDirty(true);
  };

  const handleImportTodayMistakesToBlockers = () => {
    if (!dayContext) return;
    const lines: string[] = [];
    for (const wq of dayContext.wrong_questions_today) {
      const { knowledgePoint } = extractQuestionKp(wq.questions);
      lines.push(
        `[当日错题] ${wq.subject}${knowledgePoint ? ` · ${knowledgePoint}` : ''}：${wq.error_reason}`
      );
    }
    for (const wp of dayContext.repeated_weak_points) {
      lines.push(
        `[重复薄弱点 ×${wp.hit_count}] ${wp.subject} · ${wp.knowledge_point}（当前掌握度 ${wp.mastery_score}%）`
      );
    }
    for (const rw of dayContext.repeated_wrong_knowledge_points) {
      lines.push(
        `[同类错题重复 ${rw.total_count} 次] ${rw.subject} · ${rw.knowledge_point}`
      );
    }
    if (lines.length === 0) {
      onNotify?.('error', '当日暂无可带入的错题或重复薄弱点记录。');
      return;
    }
    const existingSet = new Set(
      blockersText
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean)
    );
    const additions = lines.filter((line) => !existingSet.has(line.trim()));
    if (additions.length === 0) {
      onNotify?.('success', '今日错题与重复薄弱点已在问题列表中。');
      return;
    }
    setBlockersText((prev) => {
      const base = prev.trim();
      return base ? `${base}\n${additions.join('\n')}` : additions.join('\n');
    });
    setDirty(true);
    onNotify?.('success', `已带入 ${additions.length} 条错题/薄弱点记录`);
  };

  const buildAiDraftPayload = useCallback(
    (overridePlanDate?: string | null): Record<string, unknown> => {
      const payload: DailyReviewAiDraftPayload = {
        confirmed_mastered_points: confirmedList,
        custom_points: customPoints,
        ai_analysis: aiAnalysis,
        editable_tomorrow_plan: editableDraftPlan,
        confirmed_tomorrow_plan_date:
          overridePlanDate !== undefined ? overridePlanDate : confirmedPlanDate,
      };
      return payload as unknown as Record<string, unknown>;
    },
    [confirmedList, customPoints, aiAnalysis, editableDraftPlan, confirmedPlanDate]
  );

  const handleSaveReview = async () => {
    setSavingReview(true);
    try {
      const { review } = await upsertDailyReview(token, selectedDate, {
        mood_score: moodScore,
        efficiency_score: efficiencyScore,
        summary_text: recallText,
        blockers_text: blockersText,
        tomorrow_focus: tomorrowFocus,
        ai_draft_json: buildAiDraftPayload(),
        source: aiAnalysis?.sufficient_data ? 'ai_confirmed' : 'manual',
      });
      setSavedReview(review);
      setDirty(false);
      await loadRecentHistory();
      onNotify?.(
        'success',
        savedReview ? `已更新 ${selectedDate} 的复盘记录` : `已保存 ${selectedDate} 的复盘记录`
      );
    } catch (err) {
      if (!checkSchemaError(err)) {
        onNotify?.('error', err instanceof Error ? err.message : '保存每日复盘失败');
      }
    } finally {
      setSavingReview(false);
    }
  };

  const handleRunAiAnalysis = async () => {
    setAnalyzingAi(true);
    setAiError('');
    try {
      const res = await analyzeDailyReview(token, selectedDate, {
        recall_text: recallText,
        blockers_text: blockersText,
        tomorrow_focus: tomorrowFocus,
        confirmed_mastered_points: confirmedList.map((p) => ({
          subject: p.subject,
          knowledge_point: p.knowledge_point,
        })),
        provider,
      });

      setAiAnalysis(res.analysis);
      setAiProviderUsed(res.usedProvider);

      if (!res.sufficient_data || !res.analysis.sufficient_data) {
        setEditableDraftPlan(null);
        onNotify?.('error', '当日数据不足，系统未生成虚假复盘诊断。');
      } else if (res.analysis.tomorrow_plan_draft) {
        const draft = res.analysis.tomorrow_plan_draft;
        setEditableDraftPlan({
          ...draft,
          plan_date: tomorrowDate,
          tasks: (draft.tasks || []).map((t) => ({
            ...t,
            id: makeDraftTaskId(),
          })),
        });
        if (!tomorrowFocus.trim() && draft.goal_summary) {
          setTomorrowFocus(draft.goal_summary);
        }
        setDirty(true);
        onNotify?.('success', '已生成 AI 复盘诊断与可编辑明日计划草稿');
      } else {
        setDirty(true);
        onNotify?.('success', '已完成 AI 复盘诊断');
      }
    } catch (err) {
      if (!checkSchemaError(err)) {
        const msg = err instanceof Error ? err.message : 'AI 复盘分析失败';
        setAiError(msg);
        onNotify?.('error', msg);
      }
    } finally {
      setAnalyzingAi(false);
    }
  };

  const handleCreateEmptyTomorrowDraft = () => {
    setEditableDraftPlan({
      plan_date: tomorrowDate,
      title: `${tomorrowDate} 学习计划`,
      goal_summary: tomorrowFocus.trim() || '巩固今日遗留错题与未检验知识点',
      target_minutes: 180,
      tasks: [
        {
          id: makeDraftTaskId(),
          subject: subjectChoices[0] || '综合备考',
          title: '',
          task_type: 'review',
          planned_minutes: 45,
          priority: 1,
          notes: '',
        },
      ],
    });
    setDirty(true);
  };

  const handleUpdateDraftTask = (
    idx: number,
    patch: Partial<DailyReviewAiTomorrowTaskDraft>
  ) => {
    setEditableDraftPlan((prev) => {
      if (!prev) return prev;
      const nextTasks = prev.tasks.map((t, i) => (i === idx ? { ...t, ...patch } : t));
      return { ...prev, tasks: nextTasks };
    });
    setDirty(true);
  };

  const handleAddDraftTask = () => {
    setEditableDraftPlan((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        tasks: [
          ...prev.tasks,
          {
            id: makeDraftTaskId(),
            subject: subjectChoices[0] || '综合备考',
            title: '',
            task_type: 'practice',
            planned_minutes: 45,
            priority: prev.tasks.length + 1,
            notes: '',
          },
        ],
      };
    });
    setDirty(true);
  };

  const handleRemoveDraftTask = (idx: number) => {
    setEditableDraftPlan((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        tasks: prev.tasks.filter((_, i) => i !== idx),
      };
    });
    setDirty(true);
  };

  const handleConfirmWriteTomorrowPlan = async () => {
    if (!editableDraftPlan) return;
    const validTasks = editableDraftPlan.tasks
      .map((t, idx) => ({
        subject: t.subject.trim() || '综合备考',
        title: t.title.trim(),
        task_type: t.task_type,
        planned_minutes: Math.min(360, Math.max(5, Math.round(Number(t.planned_minutes) || 45))),
        priority: Math.min(5, Math.max(1, Math.round(Number(t.priority) || idx + 1))),
        sort_order: idx,
        notes: t.notes.trim(),
      }))
      .filter((t) => t.title.length > 0);

    if (validTasks.length === 0) {
      onNotify?.('error', '请至少保留一项填写了任务名称的明日任务后再写入计划。');
      return;
    }

    setConfirmingTomorrowPlan(true);
    try {
      const targetPlanDate = tomorrowDate;
      const { plan } = await saveStudyPlan(token, {
        plan_date: targetPlanDate,
        title: editableDraftPlan.title.trim() || `${targetPlanDate} 复盘改进计划`,
        goal_summary: editableDraftPlan.goal_summary.trim(),
        target_minutes: Math.min(
          960,
          Math.max(15, Math.round(Number(editableDraftPlan.target_minutes) || 240))
        ),
        source: 'ai_confirmed',
        tasks: validTasks,
      });

      setExistingTomorrowPlan(plan);
      setConfirmedPlanDate(targetPlanDate);

      // Also persist confirmation trace into this day's daily_reviews record if saved or edited
      const { review } = await upsertDailyReview(token, selectedDate, {
        mood_score: moodScore,
        efficiency_score: efficiencyScore,
        summary_text: recallText,
        blockers_text: blockersText,
        tomorrow_focus: tomorrowFocus || editableDraftPlan.goal_summary,
        ai_draft_json: buildAiDraftPayload(targetPlanDate),
        source: 'ai_confirmed',
      });
      setSavedReview(review);
      setDirty(false);
      await loadRecentHistory();

      onNotify?.(
        'success',
        `已将 ${validTasks.length} 项任务确认写入 ${targetPlanDate} 学习计划，并同步保存今日复盘。`
      );
    } catch (err) {
      if (!checkSchemaError(err)) {
        onNotify?.('error', err instanceof Error ? err.message : '写入明日学习计划失败');
      }
    } finally {
      setConfirmingTomorrowPlan(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Bar: Date Selector & Save Status */}
      <section className="academic-card rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-base sm:text-lg font-bold text-[var(--text-primary)] tracking-tight inline-flex items-center gap-2">
              <CalendarCheck2 className="w-5 h-5 text-[var(--accent-text)]" />
              每日复盘工作台
            </h2>
            {savedReview ? (
              <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                已存档 · 重复保存将覆盖更新
              </span>
            ) : (
              <span className="px-2 py-0.5 rounded-md text-[11px] font-medium academic-subtle text-[var(--text-muted)]">
                当日尚未保存复盘
              </span>
            )}
            {dirty && (
              <span className="px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20">
                有未保存修改
              </span>
            )}
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            自动汇总当日学习计时、任务完成、新增错题与薄弱点；结合闭卷回忆与 AI 诊断形成明日可编辑计划草稿。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSelectedDate((prev) => addDays(prev, -1))}
            className="min-h-[38px] px-2.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-secondary)] inline-flex items-center gap-1"
            title="前一天"
          >
            <ChevronLeft className="w-4 h-4" />
            前一天
          </button>

          <input
            type="date"
            value={selectedDate}
            onChange={(e) => {
              if (e.target.value) setSelectedDate(e.target.value);
            }}
            className="academic-input min-h-[38px] px-3 py-1.5 rounded-xl text-xs font-medium tabular-nums"
            aria-label="选择复盘日期"
          />

          <button
            type="button"
            onClick={() => setSelectedDate((prev) => addDays(prev, 1))}
            className="min-h-[38px] px-2.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-secondary)] inline-flex items-center gap-1"
            title="后一天"
          >
            后一天
            <ChevronRight className="w-4 h-4" />
          </button>

          {selectedDate !== todayDate && (
            <button
              type="button"
              onClick={() => setSelectedDate(todayDate)}
              className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--accent-text)]"
            >
              回到今天
            </button>
          )}

          <button
            type="button"
            onClick={() => void loadDay(selectedDate)}
            disabled={loadingDay}
            className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-secondary)] inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingDay ? 'animate-spin' : ''}`} />
            刷新汇总
          </button>

          <button
            type="button"
            onClick={() => void handleSaveReview()}
            disabled={savingReview || loadingDay}
            className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            {savingReview ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Save className="w-3.5 h-3.5" />
            )}
            {savedReview ? '更新复盘记录' : '保存今日复盘'}
          </button>
        </div>
      </section>

      {dayError && (
        <div className="academic-card rounded-2xl p-4 border-rose-500/30 bg-rose-500/5 text-xs text-rose-600 dark:text-rose-300 flex items-center justify-between gap-3">
          <span>{dayError}</span>
          <button
            type="button"
            onClick={() => void loadDay(selectedDate)}
            className="px-3 py-1 rounded-lg border border-rose-500/30 font-medium hover:bg-rose-500/10"
          >
            重试
          </button>
        </div>
      )}

      {/* Main 12-Col Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left 8 Columns: Auto Summary + Recall/Confirmation + AI Analysis & Editable Draft */}
        <div className="lg:col-span-8 space-y-5">
          {/* 1. Daily Auto-Aggregation Summary */}
          <section className="academic-card rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-[var(--accent-text)]" />
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  {selectedDate} 当日学习数据自动汇总
                </h3>
              </div>
              {onBackToDashboard && (
                <button
                  type="button"
                  onClick={onBackToDashboard}
                  className="text-xs text-[var(--accent-text)] hover:underline"
                >
                  前往督学站补记计时 / 任务 →
                </button>
              )}
            </div>

            {loadingDay ? (
              <div className="py-10 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                <Loader2 className="w-4 h-4 animate-spin" />
                正在汇总当日计时、任务与错题薄弱点...
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="academic-subtle rounded-xl p-3 space-y-1">
                    <div className="text-[11px] text-[var(--text-muted)]">有效学习时长</div>
                    <div className="text-base sm:text-lg font-bold text-[var(--text-primary)] tabular-nums">
                      {formatMinutesHuman(totalMinutes)}
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                      共 {dayContext?.sessions.length || 0} 段计时
                    </div>
                  </div>

                  <div className="academic-subtle rounded-xl p-3 space-y-1">
                    <div className="text-[11px] text-[var(--text-muted)]">计划任务完成</div>
                    <div className="text-base sm:text-lg font-bold text-[var(--text-primary)] tabular-nums">
                      {completedTasksCount} / {dayContext?.tasks.length || 0}
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      {dayContext?.plan ? dayContext.plan.title : '当日暂无计划'}
                    </div>
                  </div>

                  <div className="academic-subtle rounded-xl p-3 space-y-1">
                    <div className="text-[11px] text-[var(--text-muted)]">当日新增错题 / 薄弱点</div>
                    <div className="text-base sm:text-lg font-bold text-[var(--text-primary)] tabular-nums">
                      {dayContext?.wrong_questions_today.length || 0} 题 /{' '}
                      {dayContext?.weak_points_today.length || 0} 项
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                      历史高频薄弱点 {dayContext?.repeated_weak_points.length || 0} 项
                    </div>
                  </div>

                  <div className="academic-subtle rounded-xl p-3 space-y-1">
                    <div className="text-[11px] text-[var(--text-muted)]">独立复习验收</div>
                    <div className="text-base sm:text-lg font-bold text-[var(--text-primary)] tabular-nums">
                      {liveStats?.reviewed_items ?? 0} 次
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                      到期队列 {dayContext?.due_schedules_count || 0} 项
                    </div>
                  </div>
                </div>

                {/* Activity Duration Proportion Bar */}
                <div className="academic-subtle rounded-xl p-3.5 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[var(--text-primary)]">
                      当日投入结构占比（听课阅读 vs 做题输出）
                    </span>
                    {lectureHeavyWarning && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/25">
                        <AlertTriangle className="w-3 h-3" />
                        听课/阅读明显多于做题练习，建议增加闭卷输出
                      </span>
                    )}
                  </div>

                  {totalSeconds > 0 ? (
                    <>
                      <div className="h-2.5 w-full rounded-full overflow-hidden bg-[var(--bg-surface)] flex">
                        {ACTIVITY_META.map((item) => {
                          const sec = dayContext?.activity_seconds[item.key] || 0;
                          if (sec <= 0) return null;
                          const pct = (sec / totalSeconds) * 100;
                          return (
                            <div
                              key={item.key}
                              style={{ width: `${Math.max(2, pct)}%` }}
                              className={`${item.barClass} transition-all`}
                              title={`${item.label}: ${Math.round(sec / 60)} 分钟 (${Math.round(pct)}%)`}
                            />
                          );
                        })}
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-[var(--text-secondary)] tabular-nums">
                        {ACTIVITY_META.map((item) => {
                          const sec = dayContext?.activity_seconds[item.key] || 0;
                          const mins = Math.round(sec / 60);
                          const pct = totalSeconds > 0 ? Math.round((sec / totalSeconds) * 100) : 0;
                          return (
                            <span key={item.key} className="inline-flex items-center gap-1.5">
                              <span className={`w-2 h-2 rounded-full ${item.dotClass}`} />
                              {item.label}：{mins} 分钟（{pct}%）
                            </span>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <p className="text-xs text-[var(--text-muted)]">
                      该日期暂无有效学习计时记录（{selectedDate}）。
                    </p>
                  )}
                </div>

                {/* SRS 知识点翻卡主动回忆汇总（表缺失或接口未返回时静默隐藏） */}
                {dayContext?.srs_today && (
                  <div className="academic-subtle rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                        <Layers className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                        知识点 SRS 翻卡主动回忆
                      </span>
                      <span className="text-[var(--text-secondary)] tabular-nums">
                        当日已翻 <strong className="text-[var(--text-primary)]">{dayContext.srs_today.reviewedCount}</strong> 次
                        {dayContext.srs_today.reviewedCount > 0 && (
                          <>
                            （记得 {dayContext.srs_today.goodCount} / 模糊 {dayContext.srs_today.hardCount} / 忘了 {dayContext.srs_today.againCount} · 约 {dayContext.srs_today.totalDurationMin} 分钟）
                          </>
                        )}
                      </span>
                      {dayContext.srs_today.leechHitCount > 0 && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/10 text-rose-700 dark:text-rose-300 font-medium tabular-nums">
                          <Flame className="w-3 h-3" />
                          命中顽固卡 {dayContext.srs_today.leechHitCount} 次
                        </span>
                      )}
                    </div>
                    {typeof dayContext.srs_due_tomorrow_count === 'number' &&
                      dayContext.srs_due_tomorrow_count > 0 && (
                        <span className="text-[11px] text-[var(--text-muted)] tabular-nums whitespace-nowrap">
                          明日到期记忆卡约 {dayContext.srs_due_tomorrow_count} 张
                        </span>
                      )}
                  </div>
                )}

                {/* Snapshot of Tasks + Wrong Questions + Repeated Weak Points */}
                {dayContext &&
                  (dayContext.tasks.length > 0 ||
                    dayContext.wrong_questions_today.length > 0 ||
                    dayContext.weak_points_today.length > 0 ||
                    dayContext.repeated_weak_points.length > 0 ||
                    dayContext.repeated_wrong_knowledge_points.length > 0) && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                      {/* Tasks Snapshot */}
                      <div className="academic-subtle rounded-xl p-3 space-y-2">
                        <div className="font-medium text-[var(--text-primary)] flex items-center justify-between">
                          <span>当日计划任务明细</span>
                          <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            {dayContext.tasks.length} 项
                          </span>
                        </div>
                        {dayContext.tasks.length === 0 ? (
                          <p className="text-[var(--text-muted)]">当日未设置学习计划任务。</p>
                        ) : (
                          <ul className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                            {dayContext.tasks.map((t) => (
                              <li
                                key={t.id}
                                className="flex items-start justify-between gap-2 text-[var(--text-secondary)]"
                              >
                                <span className="truncate">
                                  [{t.subject}] {t.title}
                                </span>
                                <span
                                  className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-medium ${
                                    t.status === 'completed'
                                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                      : 'bg-[var(--bg-surface)] text-[var(--text-muted)]'
                                  }`}
                                >
                                  {STUDY_UI_LABELS.taskStatus[t.status]}
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      {/* Wrong Questions & Repeated Errors Snapshot */}
                      <div className="academic-subtle rounded-xl p-3 space-y-2">
                        <div className="font-medium text-[var(--text-primary)] flex items-center justify-between">
                          <span>当日错题与重复出错追踪</span>
                          <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                            新增 {dayContext.wrong_questions_today.length} 题
                          </span>
                        </div>
                        {dayContext.wrong_questions_today.length === 0 &&
                        dayContext.weak_points_today.length === 0 &&
                        dayContext.repeated_weak_points.length === 0 &&
                        dayContext.repeated_wrong_knowledge_points.length === 0 ? (
                          <p className="text-[var(--text-muted)]">
                            当日无新增错题或高频重复薄弱点记录。
                          </p>
                        ) : (
                          <ul className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                            {dayContext.wrong_questions_today.map((wq) => {
                              const { knowledgePoint } = extractQuestionKp(wq.questions);
                              return (
                                <li
                                  key={wq.id}
                                  className="text-[var(--text-secondary)] flex items-start justify-between gap-2"
                                >
                                  <span className="truncate">
                                    [新增错题] {wq.subject}
                                    {knowledgePoint ? ` · ${knowledgePoint}` : ''}（{wq.error_reason}）
                                  </span>
                                  <span className="shrink-0 text-[10px] text-[var(--text-muted)] tabular-nums">
                                    {wq.score}/{wq.max_score}
                                  </span>
                                </li>
                              );
                            })}
                            {dayContext.repeated_wrong_knowledge_points.slice(0, 4).map((rw) => (
                              <li
                                key={`${rw.subject}::${rw.knowledge_point}`}
                                className="text-amber-700 dark:text-amber-300 flex items-center justify-between gap-2"
                              >
                                <span className="truncate">
                                  [同知识点重复] {rw.subject} · {rw.knowledge_point}
                                </span>
                                <span className="shrink-0 text-[10px] tabular-nums">
                                  累计 {rw.total_count} 次
                                </span>
                              </li>
                            ))}
                            {dayContext.repeated_weak_points.slice(0, 4).map((wp) => (
                              <li
                                key={wp.id}
                                className="text-rose-600 dark:text-rose-300 flex items-center justify-between gap-2"
                              >
                                <span className="truncate">
                                  [高频薄弱点] {wp.subject} · {wp.knowledge_point}
                                </span>
                                <span className="shrink-0 text-[10px] tabular-nums">
                                  命中 {wp.hit_count} 次
                                </span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  )}
              </>
            )}
          </section>

          {/* 2. Closed-Book Recall + Unresolved Blockers + Explicit Mastery Confirmation */}
          <section className="academic-card rounded-2xl p-4 sm:p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <BookOpenCheck className="w-4 h-4 text-[var(--accent-text)]" />
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  闭卷回忆、问题复盘与掌握度人工确认
                </h3>
              </div>
              <span className="text-[11px] text-[var(--text-muted)]">
                同日重复保存自动更新原记录
              </span>
            </div>

            {/* Closed-Book Recall Input */}
            <div className="space-y-1.5">
              <label
                htmlFor="daily-recall-input"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                1. 闭卷回忆录入区（先不看教材/讲义，写出今天真正记住的核心框架与解题方法）
              </label>
              <textarea
                id="daily-recall-input"
                rows={4}
                value={recallText}
                onChange={(e) => {
                  setRecallText(e.target.value);
                  setDirty(true);
                }}
                placeholder="例如：今天能不翻书写出泰勒中值定理带拉格朗日余项的展开条件与常见放缩边界；英语长难句拆解了倒装与虚拟语气结构……"
                className="academic-input w-full rounded-xl p-3 text-xs leading-relaxed resize-y"
              />
            </div>

            {/* Unresolved Problems / Repeated Mistakes Input */}
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="daily-blockers-input"
                  className="block text-xs font-semibold text-[var(--text-primary)]"
                >
                  2. 未解决问题 / 重复错误编辑区
                </label>
                <button
                  type="button"
                  onClick={handleImportTodayMistakesToBlockers}
                  className="text-[11px] font-medium px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--accent-text)]"
                >
                  带入今日错题与高频薄弱点
                </button>
              </div>
              <textarea
                id="daily-blockers-input"
                rows={3}
                value={blockersText}
                onChange={(e) => {
                  setBlockersText(e.target.value);
                  setDirty(true);
                }}
                placeholder="记录仍未想通的推导步骤、反复踩坑的审题误区或待明日优先消灭的问题……"
                className="academic-input w-full rounded-xl p-3 text-xs leading-relaxed resize-y"
              />
            </div>

            {/* Explicit Mastery Confirmation Checklist (Strict No-Auto-Mastery Rule) */}
            <div className="academic-subtle rounded-xl p-4 space-y-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
                    <ListChecks className="w-4 h-4 text-[var(--accent-text)]" />
                    3. 已掌握知识点确认（需手动勾选）
                  </span>
                  <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    已确认 {confirmedList.length} 项
                  </span>
                </div>
                <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                  系统绝不会仅凭听课或阅读时长自动判定“已掌握”。请仅在完成闭卷复述或独立做对验收题后，主动勾选确认。
                </p>
              </div>

              {candidatePoints.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {candidatePoints.map((pt) => {
                    const checked = Boolean(confirmedMastered[pt.key]);
                    return (
                      <label
                        key={pt.key}
                        className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                          checked
                            ? 'border-emerald-500/40 bg-emerald-500/8'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => handleToggleMastered(pt)}
                          className="mt-0.5 h-4 w-4 rounded accent-[var(--accent)]"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-medium text-[var(--text-primary)] break-words">
                            [{pt.subject}] {pt.knowledge_point}
                          </div>
                          <div className="text-[10px] text-[var(--text-muted)]">
                            来源：{pt.source}
                            {checked ? ' · 已人工确认掌握' : ' · 未确认'}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              ) : (
                <p className="text-xs text-[var(--text-muted)]">
                  今日暂未从任务/错题/验收记录中提取到候选知识点，你也可以在下方手动补充后勾选确认。
                </p>
              )}

              {/* Add custom knowledge point */}
              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                <select
                  value={newPointSubject}
                  onChange={(e) => setNewPointSubject(e.target.value)}
                  className="academic-input min-h-[36px] px-2.5 py-1 rounded-xl text-xs sm:w-36"
                  aria-label="自定义知识点科目"
                >
                  {subjectChoices.map((subj) => (
                    <option key={subj} value={subj}>
                      {subj}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={newPointText}
                  onChange={(e) => setNewPointText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddCustomPoint();
                    }
                  }}
                  placeholder="补充今日学习/复习的知识点名称，添加后可手动勾选确认"
                  className="academic-input min-h-[36px] flex-1 px-3 py-1 rounded-xl text-xs"
                />
                <button
                  type="button"
                  onClick={handleAddCustomPoint}
                  className="min-h-[36px] px-3 py-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center justify-center gap-1 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  添加知识点
                </button>
              </div>
            </div>

            {/* Mood, Efficiency & Tomorrow Focus */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  今日学习状态评分（1-5 分）
                </div>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => {
                        setMoodScore((prev) => (prev === n ? null : n));
                        setDirty(true);
                      }}
                      className={`min-h-[36px] flex-1 rounded-xl text-xs font-semibold tabular-nums border transition-colors ${
                        moodScore === n
                          ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                          : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  今日专注与输出效率（1-5 分）
                </div>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => {
                        setEfficiencyScore((prev) => (prev === n ? null : n));
                        setDirty(true);
                      }}
                      className={`min-h-[36px] flex-1 rounded-xl text-xs font-semibold tabular-nums border transition-colors ${
                        efficiencyScore === n
                          ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                          : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="tomorrow-focus-input"
                className="block text-xs font-semibold text-[var(--text-primary)]"
              >
                4. 明日最核心聚焦（一句话备忘）
              </label>
              <input
                id="tomorrow-focus-input"
                type="text"
                value={tomorrowFocus}
                onChange={(e) => {
                  setTomorrowFocus(e.target.value);
                  setDirty(true);
                }}
                placeholder="例如：优先把今天未做题验证的两个定积分高频错题独立重做一遍"
                className="academic-input w-full min-h-[38px] px-3 py-1.5 rounded-xl text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleSaveReview()}
                disabled={savingReview || loadingDay}
                className="min-h-[40px] px-5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                {savingReview ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Save className="w-4 h-4" />
                )}
                {savedReview ? '更新当日复盘记录' : '保存当日复盘记录'}
              </button>
            </div>
          </section>

          {/* 3. AI Daily Review Analysis & Editable Tomorrow Plan Draft */}
          <section className="academic-card rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="space-y-0.5">
                <h3 className="text-sm font-semibold text-[var(--text-primary)] inline-flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[var(--accent-text)]" />
                  AI 复盘诊断与明日计划草稿
                </h3>
                <p className="text-xs text-[var(--text-secondary)]">
                  仅基于真实学习记录诊断（若无记录会明确提示“数据不足”）；明日计划先生成可编辑草稿，你确认后才写入计划表。
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={provider}
                  onChange={(e) => setProvider(e.target.value as ProviderChoice)}
                  className="academic-input min-h-[38px] px-2.5 py-1.5 rounded-xl text-xs"
                  aria-label="选择 AI 模型"
                >
                  <option value="auto">智能默认模型</option>
                  <option value="gemini">Gemini</option>
                  <option value="openai_compatible">兼容大模型</option>
                </select>
                <button
                  type="button"
                  onClick={() => void handleRunAiAnalysis()}
                  disabled={analyzingAi || loadingDay}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                >
                  {analyzingAi ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5" />
                  )}
                  生成 AI 复盘诊断与明日草稿
                </button>
              </div>
            </div>

            {aiError && (
              <div className="rounded-xl p-3 border border-rose-500/30 bg-rose-500/8 text-xs text-rose-600 dark:text-rose-300">
                {aiError}
              </div>
            )}

            {aiAnalysis && !aiAnalysis.sufficient_data && (
              <div className="rounded-xl p-4 border border-amber-500/30 bg-amber-500/8 space-y-1.5">
                <div className="text-xs font-semibold text-amber-700 dark:text-amber-300 inline-flex items-center gap-1.5">
                  <FileWarning className="w-4 h-4" />
                  {aiAnalysis.data_status_label || '数据不足'}
                </div>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  {aiAnalysis.overall_diagnosis}
                </p>
              </div>
            )}

            {aiAnalysis && aiAnalysis.sufficient_data && (
              <div className="space-y-4">
                {/* Overall Diagnosis + Lecture vs Practice Check */}
                <div className="academic-subtle rounded-xl p-4 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      综合诊断结论
                    </span>
                    {aiProviderUsed && (
                      <span className="text-[11px] text-[var(--text-muted)]">
                        分析来源：{aiProviderUsed}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--text-primary)] leading-relaxed">
                    {aiAnalysis.overall_diagnosis}
                  </p>
                  <div
                    className={`rounded-lg p-2.5 text-xs border ${
                      aiAnalysis.lecture_vs_practice_status === 'lecture_heavy'
                        ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                    }`}
                  >
                    <span className="font-semibold">听课/阅读 vs 做题比例核查：</span>
                    {aiAnalysis.lecture_vs_practice_warning}
                  </div>
                </div>

                {/* Untested Points & Repeated Errors Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="academic-subtle rounded-xl p-3.5 space-y-2">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      未经独立做题/验收的知识点
                    </div>
                    {aiAnalysis.untested_points.length === 0 ? (
                      <p className="text-xs text-[var(--text-muted)]">
                        未发现明显遗漏验收的知识点。
                      </p>
                    ) : (
                      <ul className="space-y-2 text-xs">
                        {aiAnalysis.untested_points.map((pt, i) => (
                          <li
                            key={`${pt.subject}-${pt.knowledge_point}-${i}`}
                            className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-0.5"
                          >
                            <div className="font-medium text-[var(--text-primary)]">
                              [{pt.subject}] {pt.knowledge_point}
                            </div>
                            <div className="text-[11px] text-[var(--text-secondary)]">
                              {pt.reason}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="academic-subtle rounded-xl p-3.5 space-y-2">
                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                      重复错题与高频薄弱点预警
                    </div>
                    {aiAnalysis.repeated_error_alerts.length === 0 ? (
                      <p className="text-xs text-[var(--text-muted)]">
                        暂未发现同知识点重复出错预警。
                      </p>
                    ) : (
                      <ul className="space-y-2 text-xs">
                        {aiAnalysis.repeated_error_alerts.map((errItem, i) => (
                          <li
                            key={`${errItem.subject}-${errItem.knowledge_point}-${i}`}
                            className="p-2 rounded-lg bg-[var(--bg-surface)] border border-rose-500/25 space-y-0.5"
                          >
                            <div className="font-medium text-rose-700 dark:text-rose-300 flex items-center justify-between gap-2">
                              <span>
                                [{errItem.subject}] {errItem.knowledge_point}
                              </span>
                              <span className="text-[10px] tabular-nums">
                                重复 {errItem.repeat_count} 次
                              </span>
                            </div>
                            <div className="text-[11px] text-[var(--text-secondary)]">
                              {errItem.suggestion}
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Editable Tomorrow Plan Draft */}
            {editableDraftPlan ? (
              <div className="academic-subtle rounded-2xl p-4 space-y-4 border border-[var(--accent)]/25">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="text-xs font-bold text-[var(--text-primary)]">
                      明日计划可编辑草稿（目标日期：{tomorrowDate}）
                    </div>
                    <div className="text-[11px] text-[var(--text-secondary)]">
                      {existingTomorrowPlan
                        ? `提示：${tomorrowDate} 已有计划《${existingTomorrowPlan.title}》（${existingTomorrowPlan.tasks?.length || 0} 项任务），确认写入将把下方任务追加并更新该日计划目标。`
                        : `尚未写入 ${tomorrowDate} 学习计划，修改满意后点击下方「确认并写入明日计划」。`}
                    </div>
                  </div>
                  {confirmedPlanDate === tomorrowDate && (
                    <span className="px-2.5 py-1 rounded-lg bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold inline-flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      已确认写入 {tomorrowDate} 计划
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">明日计划标题</label>
                    <input
                      type="text"
                      value={editableDraftPlan.title}
                      onChange={(e) => {
                        setEditableDraftPlan((prev) =>
                          prev ? { ...prev, title: e.target.value } : prev
                        );
                        setDirty(true);
                      }}
                      className="academic-input w-full min-h-[36px] px-3 py-1 rounded-xl text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">
                      目标总时长（分钟）
                    </label>
                    <input
                      type="number"
                      min={15}
                      max={960}
                      value={editableDraftPlan.target_minutes}
                      onChange={(e) => {
                        setEditableDraftPlan((prev) =>
                          prev
                            ? {
                                ...prev,
                                target_minutes: Math.max(
                                  15,
                                  Math.round(Number(e.target.value) || 60)
                                ),
                              }
                            : prev
                        );
                        setDirty(true);
                      }}
                      className="academic-input w-full min-h-[36px] px-3 py-1 rounded-xl text-xs tabular-nums"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] text-[var(--text-muted)]">明日核心目标</label>
                  <input
                    type="text"
                    value={editableDraftPlan.goal_summary}
                    onChange={(e) => {
                      setEditableDraftPlan((prev) =>
                        prev ? { ...prev, goal_summary: e.target.value } : prev
                      );
                      setDirty(true);
                    }}
                    className="academic-input w-full min-h-[36px] px-3 py-1 rounded-xl text-xs"
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[var(--text-primary)]">
                      明日任务清单（共 {editableDraftPlan.tasks.length} 项）
                    </span>
                    <button
                      type="button"
                      onClick={handleAddDraftTask}
                      className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--accent-text)] inline-flex items-center gap-1"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      新增任务
                    </button>
                  </div>

                  <div className="space-y-2">
                    {editableDraftPlan.tasks.map((task, idx) => (
                      <div
                        key={task.id || idx}
                        className="p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-2"
                      >
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                          <select
                            value={task.subject}
                            onChange={(e) =>
                              handleUpdateDraftTask(idx, { subject: e.target.value })
                            }
                            className="academic-input sm:col-span-3 min-h-[34px] px-2 py-1 rounded-lg text-xs"
                          >
                            {subjectChoices.map((subj) => (
                              <option key={subj} value={subj}>
                                {subj}
                              </option>
                            ))}
                            {!subjectChoices.includes(task.subject) && (
                              <option value={task.subject}>{task.subject}</option>
                            )}
                          </select>

                          <input
                            type="text"
                            value={task.title}
                            onChange={(e) =>
                              handleUpdateDraftTask(idx, { title: e.target.value })
                            }
                            placeholder="填写明日具体任务..."
                            className="academic-input sm:col-span-5 min-h-[34px] px-2.5 py-1 rounded-lg text-xs"
                          />

                          <select
                            value={task.task_type}
                            onChange={(e) =>
                              handleUpdateDraftTask(idx, {
                                task_type: e.target.value as StudyTaskType,
                              })
                            }
                            className="academic-input sm:col-span-2 min-h-[34px] px-2 py-1 rounded-lg text-xs"
                          >
                            {TASK_TYPE_OPTIONS.map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </select>

                          <div className="sm:col-span-2 flex items-center gap-1.5">
                            <input
                              type="number"
                              min={5}
                              max={360}
                              value={task.planned_minutes}
                              onChange={(e) =>
                                handleUpdateDraftTask(idx, {
                                  planned_minutes: Math.max(
                                    5,
                                    Math.round(Number(e.target.value) || 30)
                                  ),
                                })
                              }
                              className="academic-input w-full min-h-[34px] px-2 py-1 rounded-lg text-xs tabular-nums"
                              title="计划分钟数"
                            />
                            <button
                              type="button"
                              onClick={() => handleRemoveDraftTask(idx)}
                              className="min-h-[34px] px-2 rounded-lg text-[var(--text-muted)] hover:text-rose-500 hover:bg-rose-500/10"
                              title="删除任务"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <input
                          type="text"
                          value={task.notes}
                          onChange={(e) =>
                            handleUpdateDraftTask(idx, { notes: e.target.value })
                          }
                          placeholder="备注执行重点 / 验收标准（可选）"
                          className="academic-input w-full min-h-[32px] px-2.5 py-1 rounded-lg text-[11px] text-[var(--text-secondary)]"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setEditableDraftPlan(null)}
                    className="min-h-[38px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-secondary)]"
                  >
                    暂存草稿不写入
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleConfirmWriteTomorrowPlan()}
                    disabled={confirmingTomorrowPlan}
                    className="min-h-[38px] px-4 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-50"
                  >
                    {confirmingTomorrowPlan ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    确认并写入明日计划（{tomorrowDate}）
                  </button>
                </div>
              </div>
            ) : (
              <div className="academic-subtle rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[var(--text-secondary)]">
                  可点击上方「生成 AI 复盘诊断与明日草稿」，或直接手动新建 {tomorrowDate} 行动草稿。
                </span>
                <button
                  type="button"
                  onClick={handleCreateEmptyTomorrowDraft}
                  className="min-h-[34px] px-3 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  手动新建明日草稿
                </button>
              </div>
            )}
          </section>
        </div>

        {/* Right 4 Columns: Historical Daily Reviews Sidebar */}
        <aside className="lg:col-span-4 space-y-5">
          <section className="academic-card rounded-2xl p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[var(--text-primary)] inline-flex items-center gap-2">
                <History className="w-4 h-4 text-[var(--accent-text)]" />
                历史复盘记录
              </h3>
              <button
                type="button"
                onClick={() => void loadRecentHistory()}
                className="text-[11px] text-[var(--accent-text)] hover:underline"
              >
                刷新
              </button>
            </div>
            <p className="text-[11px] text-[var(--text-muted)]">
              点击任意历史日期可重新打开当时保存的闭卷回忆、问题清单、已确认掌握点与草稿，并支持直接修改重存。
            </p>

            {loadingRecent ? (
              <div className="py-6 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                加载历史复盘...
              </div>
            ) : recentReviews.length === 0 ? (
              <div className="academic-subtle rounded-xl p-4 text-xs text-[var(--text-muted)] text-center">
                暂无已保存的每日复盘记录。完成右侧表单并保存后，将在此按日期沉淀。
              </div>
            ) : (
              <div className="space-y-2 max-h-[540px] overflow-y-auto pr-1">
                {recentReviews.map((item) => {
                  const active = item.review_date === selectedDate;
                  const draftMeta = parseSavedAiDraft(item.ai_draft_json);
                  const masteredCount = Array.isArray(draftMeta.confirmed_mastered_points)
                    ? draftMeta.confirmed_mastered_points.length
                    : 0;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSelectedDate(item.review_date)}
                      className={`w-full text-left p-3 rounded-xl border transition-all space-y-1.5 ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-[var(--text-primary)] tabular-nums">
                          {item.review_date}
                        </span>
                        <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
                          {item.study_minutes} 分钟 · 任务 {item.completed_tasks}
                        </span>
                      </div>

                      {item.summary_text ? (
                        <p className="text-[11px] text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                          {item.summary_text}
                        </p>
                      ) : (
                        <p className="text-[11px] text-[var(--text-muted)] italic">
                          未填写闭卷回忆摘要
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2 text-[10px] text-[var(--text-muted)] tabular-nums">
                        {item.mood_score && <span>状态 {item.mood_score}/5</span>}
                        {item.efficiency_score && <span>效率 {item.efficiency_score}/5</span>}
                        {masteredCount > 0 && <span>已确认掌握 {masteredCount} 项</span>}
                        {item.source === 'ai_confirmed' && (
                          <span className="text-[var(--accent-text)] font-medium">含 AI 诊断</span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
};
