import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Globe,
  Loader2,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Target,
  TrendingUp,
  X,
} from 'lucide-react';
import { evaluateStudyGoalGap, saveStudyGoalConfig } from '../lib/studyApi';
import {
  addPoliticsSubject,
  inferDefaultSubModules,
  inferSubjectCategory,
  normalizeSubjectName,
} from '../lib/subjects';
import type {
  ExamGoalConfig,
  GoalGapEvaluationResponse,
  ProviderChoice,
  SubjectConfig,
} from '../types';

interface StudyGoalConfigPanelProps {
  token: string;
  goalConfig: ExamGoalConfig;
  subjects: SubjectConfig[];
  presetId: string;
  onGoalSaved: (nextGoal: ExamGoalConfig) => void;
  onSaveSubjects: (
    nextPresetId: string,
    nextSubjects: SubjectConfig[]
  ) => Promise<{ tableMissing?: boolean }>;
  onOpenFullSubjectSettings?: () => void;
  onNotify?: (type: 'success' | 'error', message: string) => void;
  onClose?: () => void;
}

const YEAR_CHOICES = [2026, 2027, 2028, 2029];

function getSubjectMaxScoreHint(subjectName: string): number {
  if (/政治|英语/.test(subjectName)) return 100;
  if (/数学|408/.test(subjectName)) return 150;
  return 300;
}

export const StudyGoalConfigPanel: React.FC<StudyGoalConfigPanelProps> = ({
  token,
  goalConfig,
  subjects,
  presetId,
  onGoalSaved,
  onSaveSubjects,
  onOpenFullSubjectSettings,
  onNotify,
  onClose,
}) => {
  const [examYear, setExamYear] = useState<number>(goalConfig.exam_year || 2026);
  const [targetSchool, setTargetSchool] = useState(goalConfig.target_school || '');
  const [targetMajor, setTargetMajor] = useState(goalConfig.target_major || '');
  const [targetScoreInput, setTargetScoreInput] = useState<string>(
    goalConfig.target_score ? String(goalConfig.target_score) : ''
  );
  const [retestLineInput, setRetestLineInput] = useState<string>(
    goalConfig.estimated_retest_line ? String(goalConfig.estimated_retest_line) : ''
  );
  const [subjectScoresInput, setSubjectScoresInput] = useState<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(goalConfig.subject_target_scores || {})) {
      if (v > 0) out[k] = String(v);
    }
    return out;
  });
  const [weeklyHours, setWeeklyHours] = useState<number>(
    Math.max(1, Math.round((goalConfig.weekly_target_minutes || 1800) / 60))
  );
  const [dailyMinutes, setDailyMinutes] = useState<number>(
    goalConfig.daily_target_minutes || 240
  );
  const [subjectNotes, setSubjectNotes] = useState(goalConfig.subject_notes || '');
  const [draftSubjects, setDraftSubjects] = useState<SubjectConfig[]>(subjects);
  const [customSubjectName, setCustomSubjectName] = useState('');
  const [showSubjectsSection, setShowSubjectsSection] = useState(true);
  const [saving, setSaving] = useState(false);

  // Goal gap positive-feedback evaluation state
  const [evalUseWeb, setEvalUseWeb] = useState(true);
  const [evalProvider, setEvalProvider] = useState<ProviderChoice>('auto');
  const [evaluatingGap, setEvaluatingGap] = useState(false);
  const [gapResult, setGapResult] = useState<GoalGapEvaluationResponse | null>(null);

  useEffect(() => {
    setExamYear(goalConfig.exam_year || 2026);
    setTargetSchool(goalConfig.target_school || '');
    setTargetMajor(goalConfig.target_major || '');
    setTargetScoreInput(goalConfig.target_score ? String(goalConfig.target_score) : '');
    setRetestLineInput(
      goalConfig.estimated_retest_line ? String(goalConfig.estimated_retest_line) : ''
    );
    const nextMap: Record<string, string> = {};
    for (const [k, v] of Object.entries(goalConfig.subject_target_scores || {})) {
      if (v > 0) nextMap[k] = String(v);
    }
    setSubjectScoresInput(nextMap);
    setWeeklyHours(Math.max(1, Math.round((goalConfig.weekly_target_minutes || 1800) / 60)));
    setDailyMinutes(goalConfig.daily_target_minutes || 240);
    setSubjectNotes(goalConfig.subject_notes || '');
  }, [goalConfig]);

  useEffect(() => {
    setDraftSubjects(subjects);
  }, [subjects]);

  const enabledSubjects = useMemo(
    () => draftSubjects.filter((s) => s.enabled),
    [draftSubjects]
  );

  const hasPolitics = useMemo(
    () => draftSubjects.some((s) => s.name.includes('政治')),
    [draftSubjects]
  );

  const subjectScoresSum = useMemo(() => {
    let sum = 0;
    let count = 0;
    for (const subj of enabledSubjects) {
      const val = Math.round(Number(subjectScoresInput[subj.name]));
      if (Number.isFinite(val) && val > 0) {
        sum += val;
        count += 1;
      }
    }
    return { sum, count };
  }, [enabledSubjects, subjectScoresInput]);

  const parsedTargetScore = useMemo(() => {
    const n = Math.round(Number(targetScoreInput));
    return Number.isFinite(n) && n > 0 && n <= 500 ? n : null;
  }, [targetScoreInput]);

  const parsedRetestLine = useMemo(() => {
    const n = Math.round(Number(retestLineInput));
    return Number.isFinite(n) && n > 0 && n <= 500 ? n : null;
  }, [retestLineInput]);

  const toggleSubjectEnabled = (subjectId: string) => {
    setDraftSubjects((prev) => {
      const enabledCount = prev.filter((s) => s.enabled).length;
      return prev.map((s) => {
        if (s.id !== subjectId) return s;
        if (s.enabled && enabledCount <= 1) {
          onNotify?.('error', '至少需保留 1 个启用科目。');
          return s;
        }
        return { ...s, enabled: !s.enabled };
      });
    });
  };

  const addQuickSubject = (rawName: string, syllabusNote?: string) => {
    const clean = normalizeSubjectName(rawName);
    if (!clean) return;
    if (draftSubjects.some((s) => s.name === clean)) {
      setDraftSubjects((prev) =>
        prev.map((s) => (s.name === clean ? { ...s, enabled: true } : s))
      );
      setCustomSubjectName('');
      return;
    }
    const category = inferSubjectCategory(clean);
    const nextItem: SubjectConfig = {
      id: clean,
      name: clean,
      category,
      enabled: true,
      subModules: clean.includes('政治')
        ? ['全书综合', '马原', '毛中特与新思想', '史纲', '思修法基', '时政与分析题']
        : inferDefaultSubModules(clean, category),
      colorTheme: clean.includes('政治')
        ? 'rose'
        : category.startsWith('math')
        ? 'indigo'
        : category.startsWith('english')
        ? 'emerald'
        : category === 'cs408'
        ? 'amber'
        : 'sky',
      syllabusNotes: syllabusNote,
    };
    setDraftSubjects((prev) => [...prev, nextItem]);
    setCustomSubjectName('');
  };

  const buildSanitizedPayload = (): Partial<ExamGoalConfig> => {
    const weeklyTargetMinutes = Math.min(
      6000,
      Math.max(60, Math.round((Number(weeklyHours) || 30) * 60))
    );
    const cleanDailyMinutes = Math.min(
      960,
      Math.max(30, Math.round(Number(dailyMinutes) || 240))
    );
    const subjectTargetScores: Record<string, number> = {};
    for (const subj of draftSubjects) {
      const val = Math.round(Number(subjectScoresInput[subj.name]));
      if (Number.isFinite(val) && val > 0 && val <= 300) {
        subjectTargetScores[subj.name] = val;
      }
    }

    return {
      exam_year: examYear,
      target_school: targetSchool.trim(),
      target_major: targetMajor.trim(),
      target_score: parsedTargetScore,
      estimated_retest_line: parsedRetestLine,
      subject_target_scores: subjectTargetScores,
      weekly_target_minutes: weeklyTargetMinutes,
      daily_target_minutes: cleanDailyMinutes,
      subject_notes: subjectNotes.trim(),
    };
  };

  const persistGoalAndSubjects = async (): Promise<ExamGoalConfig> => {
    const payload = buildSanitizedPayload();
    const [goalRes] = await Promise.all([
      saveStudyGoalConfig(token, payload),
      onSaveSubjects(presetId, draftSubjects),
    ]);
    onGoalSaved(goalRes.goal);
    return goalRes.goal;
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await persistGoalAndSubjects();
      onNotify?.('success', '考研目标分数、复试线与科目配置已保存');
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '保存考研目标配置失败');
    } finally {
      setSaving(false);
    }
  };

  const handleEvaluateGoalGap = async () => {
    setEvaluatingGap(true);
    try {
      await persistGoalAndSubjects();
      const activeNames = enabledSubjects.map((s) => s.name);
      const res = await evaluateStudyGoalGap(token, {
        use_web: evalUseWeb && Boolean(targetSchool.trim() || targetMajor.trim()),
        provider: evalProvider,
        active_subjects: activeNames,
      });
      setGapResult(res);
      onNotify?.(
        'success',
        res.sufficient_data
          ? '已生成目标差距与阶段正反馈评估'
          : '当前学习数据较少，已生成引导说明'
      );
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '生成目标差距评估失败');
    } finally {
      setEvaluatingGap(false);
    }
  };

  return (
    <section className="academic-card rounded-2xl p-4 sm:p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Target className="w-4 h-4 text-[var(--accent-text)]" />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              考研目标、目标分数与备考科目配置
            </h3>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">
            填写目标院校、目标总分、预估复试线及各单科目标分，用于结合系统真实成绩评估进度；未核验的公开分数线仅供参考。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onOpenFullSubjectSettings && (
            <button
              type="button"
              onClick={onOpenFullSubjectSettings}
              className="min-h-[36px] px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              考纲与题型详设
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="收起目标配置"
              className="min-h-[36px] min-w-[36px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] inline-flex items-center justify-center"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
        {/* Core Goal Row: Year, School, Major, Target Score, Estimated Retest Line */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <label className="space-y-1 block">
            <span className="text-xs font-medium text-[var(--text-secondary)]">考季年份</span>
            <select
              value={examYear}
              onChange={(e) => setExamYear(Number(e.target.value))}
              className="academic-input w-full min-h-[40px] rounded-xl px-3 text-xs tabular-nums"
            >
              {[...new Set([...YEAR_CHOICES, examYear])]
                .sort((a, b) => a - b)
                .map((y) => (
                <option key={y} value={y}>
                  {y} 考研
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1 block">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              目标院校（选填）
            </span>
            <input
              type="text"
              value={targetSchool}
              onChange={(e) => setTargetSchool(e.target.value)}
              maxLength={80}
              placeholder="如：浙江大学 / 待定"
              className="academic-input w-full min-h-[40px] rounded-xl px-3 text-xs"
            />
          </label>

          <label className="space-y-1 block">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              目标专业 / 方向
            </span>
            <input
              type="text"
              value={targetMajor}
              onChange={(e) => setTargetMajor(e.target.value)}
              maxLength={80}
              placeholder="如：电子信息 085404"
              className="academic-input w-full min-h-[40px] rounded-xl px-3 text-xs"
            />
          </label>

          <label className="space-y-1 block">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              目标总分（满分 500）
            </span>
            <input
              type="number"
              min={1}
              max={500}
              value={targetScoreInput}
              onChange={(e) => setTargetScoreInput(e.target.value)}
              placeholder="如：380"
              className="academic-input w-full min-h-[40px] rounded-xl px-3 text-xs tabular-nums"
            />
          </label>

          <label className="space-y-1 block">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              预估复试线（备忘）
            </span>
            <input
              type="number"
              min={1}
              max={500}
              value={retestLineInput}
              onChange={(e) => setRetestLineInput(e.target.value)}
              placeholder="如：355"
              className="academic-input w-full min-h-[40px] rounded-xl px-3 text-xs tabular-nums"
            />
          </label>
        </div>

        {/* Time Targets + Notes */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
          <label className="space-y-1 block lg:col-span-3">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              每周目标时长（小时）
            </span>
            <input
              type="number"
              min={1}
              max={100}
              value={weeklyHours}
              onChange={(e) =>
                setWeeklyHours(Math.max(1, Math.min(100, Number(e.target.value) || 1)))
              }
              className="academic-input w-full min-h-[40px] rounded-xl px-3 text-xs tabular-nums"
            />
          </label>

          <label className="space-y-1 block lg:col-span-3">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              日计划默认时长（分钟）
            </span>
            <input
              type="number"
              min={30}
              max={960}
              step={15}
              value={dailyMinutes}
              onChange={(e) =>
                setDailyMinutes(Math.max(30, Math.min(960, Number(e.target.value) || 240)))
              }
              className="academic-input w-full min-h-[40px] rounded-xl px-3 text-xs tabular-nums"
            />
          </label>

          <label className="space-y-1 block sm:col-span-2 lg:col-span-6">
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              备考重点与阶段目标备注（选填）
            </span>
            <input
              type="text"
              value={subjectNotes}
              onChange={(e) => setSubjectNotes(e.target.value)}
              maxLength={500}
              placeholder="如：现阶段优先打牢高数与408数据结构基础，目标总分比预估线留出 25 分安全垫"
              className="academic-input w-full min-h-[40px] rounded-xl px-3 text-xs"
            />
          </label>
        </div>

        {(parsedTargetScore !== null || parsedRetestLine !== null || subjectScoresSum.count > 0) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--text-secondary)] tabular-nums">
            {parsedTargetScore !== null && parsedRetestLine !== null && (
              <span>
                目标缓冲空间：
                <strong
                  className={
                    parsedTargetScore >= parsedRetestLine
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-amber-600 dark:text-amber-400'
                  }
                >
                  {parsedTargetScore >= parsedRetestLine
                    ? `高于预估复试线 +${parsedTargetScore - parsedRetestLine} 分`
                    : `低于预估复试线 ${parsedTargetScore - parsedRetestLine} 分`}
                </strong>
              </span>
            )}
            {subjectScoresSum.count > 0 && (
              <>
                {parsedTargetScore !== null && parsedRetestLine !== null && (
                  <span aria-hidden="true">·</span>
                )}
                <span>
                  已设单科目标合计：{subjectScoresSum.sum} 分（{subjectScoresSum.count} 科）
                  {parsedTargetScore !== null && subjectScoresSum.sum !== parsedTargetScore
                    ? ` · 与总分差 ${subjectScoresSum.sum - parsedTargetScore > 0 ? '+' : ''}${
                        subjectScoresSum.sum - parsedTargetScore
                      } 分`
                    : ''}
                </span>
              </>
            )}
          </div>
        )}

        {/* Progressive Disclosure: Per-subject Target Scores & Subject Toggles */}
        <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowSubjectsSection((v) => !v)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-primary)] hover:text-[var(--accent-text)]"
            >
              {showSubjectsSection ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
              <span>各单科目标分数与备考科目开关（{enabledSubjects.length} 科已启用）</span>
            </button>

            {!hasPolitics && (
              <button
                type="button"
                onClick={() => {
                  setDraftSubjects((prev) => addPoliticsSubject(prev).subjects);
                }}
                className="min-h-[32px] px-2.5 py-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--accent-text)] inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                一键添加「政治」
              </button>
            )}
          </div>

          {showSubjectsSection && (
            <div className="space-y-3">
              {/* Subject Toggle Chips */}
              <div className="flex flex-wrap items-center gap-2">
                {draftSubjects.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => toggleSubjectEnabled(s.id)}
                    className={`min-h-[34px] px-3 py-1 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                      s.enabled
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {s.enabled && <Check className="w-3.5 h-3.5" />}
                    <span>{s.name}</span>
                  </button>
                ))}

                <div className="inline-flex items-center gap-1.5">
                  <input
                    type="text"
                    value={customSubjectName}
                    onChange={(e) => setCustomSubjectName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addQuickSubject(customSubjectName);
                      }
                    }}
                    maxLength={32}
                    placeholder="新增自命题/公共课..."
                    className="academic-input min-h-[34px] w-40 rounded-xl px-2.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => addQuickSubject(customSubjectName)}
                    disabled={!customSubjectName.trim()}
                    className="min-h-[34px] px-2.5 py-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-primary)] disabled:opacity-40 whitespace-nowrap"
                  >
                    添加
                  </button>
                </div>
              </div>

              {/* Per-subject Target Scores */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {enabledSubjects.map((s) => {
                  const maxHint = getSubjectMaxScoreHint(s.name);
                  return (
                    <label key={s.id} className="space-y-1 block">
                      <span className="text-[11px] text-[var(--text-secondary)] truncate block">
                        {s.name} 目标分（满分 {maxHint}）
                      </span>
                      <input
                        type="number"
                        min={1}
                        max={300}
                        value={subjectScoresInput[s.name] || ''}
                        onChange={(e) =>
                          setSubjectScoresInput((prev) => ({
                            ...prev,
                            [s.name]: e.target.value,
                          }))
                        }
                        placeholder={`如：${Math.round(maxHint * 0.78)}`}
                        className="academic-input w-full min-h-[36px] rounded-xl px-2.5 text-xs tabular-nums"
                      />
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Actions Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-secondary)]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={evalUseWeb}
                onChange={(e) => setEvalUseWeb(e.target.checked)}
                className="rounded border-[var(--border-strong)] accent-[var(--accent)]"
              />
              <Globe className="w-3.5 h-3.5 text-[var(--accent-text)]" />
              <span>允许联网检索院校公开参考复试线</span>
            </label>

            <select
              aria-label="选择评估模型"
              value={evalProvider}
              onChange={(e) => setEvalProvider(e.target.value as ProviderChoice)}
              className="academic-input min-h-[34px] rounded-xl px-2.5 text-xs"
            >
              <option value="auto">自动模型</option>
              <option value="gemini">Gemini</option>
              <option value="openai_compatible">兼容模型</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => void handleEvaluateGoalGap()}
              disabled={evaluatingGap || saving}
              className="min-h-[40px] px-4 py-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] hover:bg-[var(--accent-soft)]/80 text-[var(--accent-text)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 transition-colors"
            >
              {evaluatingGap ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              生成差距与正反馈评估
            </button>

            <button
              type="submit"
              disabled={saving || evaluatingGap}
              className="min-h-[40px] px-5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap disabled:opacity-50 transition-colors"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              保存目标配置
            </button>
          </div>
        </div>
      </form>

      {/* Goal Gap & Positive Feedback Result */}
      {gapResult && (
        <div className="pt-4 border-t border-[var(--border-subtle)] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
            <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
              <TrendingUp className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              <span>距离目标差距与阶段正反馈评估</span>
            </div>
            <span className="tabular-nums">
              {gapResult.report.data_status_label} · {gapResult.usedProvider}
              {gapResult.webSearchUsed ? ' · 已检索公开参考信息' : ''}
            </span>
          </div>

          <div className="academic-subtle rounded-xl p-3.5 space-y-1.5">
            <div className="text-xs font-semibold text-emerald-700 dark:text-emerald-300">
              正向进展反馈
            </div>
            <p className="text-xs sm:text-sm text-[var(--text-primary)] leading-relaxed">
              {gapResult.report.positive_feedback}
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl border border-[var(--border-subtle)] p-3.5 space-y-1">
              <div className="font-semibold text-[var(--text-primary)]">总分与整体差距对照</div>
              <p className="text-[var(--text-secondary)] leading-relaxed">
                {gapResult.report.score_gap_summary}
              </p>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] p-3.5 space-y-1.5">
              <div className="font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                <span>院校分数线参考与事实边界说明</span>
              </div>
              <p className="text-[var(--text-secondary)] leading-relaxed">
                {gapResult.report.school_reference_note}
              </p>
              {gapResult.webSources.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1">
                  {gapResult.webSources.map((src, idx) => (
                    <a
                      key={idx}
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-[var(--accent-text)] hover:underline"
                    >
                      <span className="truncate max-w-[200px]">{src.title || '参考来源'}</span>
                      <ExternalLink className="w-3 h-3 shrink-0" />
                    </a>
                  ))}
                </div>
              )}
            </div>
          </div>

          {gapResult.report.subject_gaps.length > 0 && (
            <div className="divide-y divide-[var(--border-subtle)] border-t border-b border-[var(--border-subtle)]">
              {gapResult.report.subject_gaps.map((row) => (
                <div
                  key={row.subject}
                  className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[var(--text-primary)]">{row.subject}</span>
                      <span className="text-[var(--text-muted)] tabular-nums">
                        {row.target_score ? `目标 ${row.target_score} 分` : '未设单科目标分'}
                      </span>
                      <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                      <span className="text-[var(--text-secondary)] tabular-nums">
                        30天投入 {row.study_minutes_30d}m
                      </span>
                      {row.objective_accuracy_pct !== null && (
                        <>
                          <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                          <span className="text-[var(--text-secondary)] tabular-nums">
                            客观得分率 {row.objective_accuracy_pct}%
                          </span>
                        </>
                      )}
                      {row.essay_avg_pct !== null && (
                        <>
                          <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                          <span className="text-[var(--text-secondary)] tabular-nums">
                            作文均分 {row.essay_avg_pct}%
                          </span>
                        </>
                      )}
                    </div>
                    <p className="text-[var(--text-secondary)]">{row.feedback}</p>
                  </div>
                  <span
                    className={`text-xs font-medium whitespace-nowrap shrink-0 ${
                      row.gap_status === '稳步推进'
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : row.gap_status === '数据不足'
                        ? 'text-[var(--text-muted)]'
                        : 'text-amber-700 dark:text-amber-300'
                    }`}
                  >
                    {row.gap_status}
                  </span>
                </div>
              ))}
            </div>
          )}

          {gapResult.report.next_milestone_actions.length > 0 && (
            <div className="space-y-1.5 text-xs">
              <div className="font-semibold text-[var(--text-primary)]">阶段突破建议</div>
              <ul className="space-y-1 text-[var(--text-secondary)]">
                {gapResult.report.next_milestone_actions.map((act, i) => (
                  <li key={i}>· {act}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="text-[11px] text-[var(--text-muted)]">
            {gapResult.report.reference_disclaimer}
          </div>
        </div>
      )}
    </section>
  );
};
