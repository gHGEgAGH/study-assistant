import React, { useEffect, useMemo, useState } from 'react';
import {
  CalendarDays,
  CalendarPlus,
  Check,
  Clock3,
  Eye,
  EyeOff,
  Settings2,
  X,
} from 'lucide-react';
import {
  computeRemainingEffectiveHours,
  DEFAULT_EXAM_DATE,
  DEFAULT_WEEKLY_TARGET_MINUTES,
  downloadIcsFile,
  EXAM_COUNTDOWN_CHANGE_EVENT,
  generateStudyReminderIcs,
  getExamPrepStage,
  getExamYearFromDate,
  isValidExamDateString,
  loadExamCountdownConfig,
  saveExamCountdownConfig,
  type ExamCountdownConfig,
  type ExamPrepStageKey,
} from '../lib/examCountdown';

interface ExamCountdownProps {
  /** 来自 studyGoalConfig.weekly_target_minutes（分钟/周），默认 1800（30h/周） */
  weeklyTargetMinutes?: number;
}

const STAGE_BADGE_CLASSES: Record<ExamPrepStageKey, string> = {
  foundation:
    'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/25',
  reinforcement:
    'bg-indigo-500/12 text-indigo-700 dark:text-indigo-300 border-indigo-500/25',
  past_exams:
    'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/25',
  sprint:
    'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/25',
  ended:
    'bg-slate-500/12 text-slate-700 dark:text-slate-300 border-slate-500/25',
};

function getChinaTodayDate(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function computeDaysRemaining(targetDate: string, todayDate: string): number {
  const [ty, tm, td] = targetDate.split('-').map(Number);
  const [cy, cm, cd] = todayDate.split('-').map(Number);
  const targetMs = Date.UTC(ty, tm - 1, td);
  const todayMs = Date.UTC(cy, cm - 1, cd);
  return Math.round((targetMs - todayMs) / 86400000);
}

export const ExamCountdown: React.FC<ExamCountdownProps> = ({
  weeklyTargetMinutes,
}) => {
  const [config, setConfig] = useState<ExamCountdownConfig>(() => loadExamCountdownConfig());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draftDate, setDraftDate] = useState<string>(config.targetDate);
  const [todayDate, setTodayDate] = useState<string>(() => getChinaTodayDate());
  const [exportedIcs, setExportedIcs] = useState(false);

  useEffect(() => {
    saveExamCountdownConfig(config);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(EXAM_COUNTDOWN_CHANGE_EVENT, { detail: config }));
    }
  }, [config]);

  // 其他位置（如考研目标配置）修改届别后，倒计时同步更新
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => {
      const next = loadExamCountdownConfig();
      setConfig((prev) =>
        prev.targetDate === next.targetDate && prev.visible === next.visible ? prev : next
      );
    };
    window.addEventListener(EXAM_COUNTDOWN_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(EXAM_COUNTDOWN_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const next = getChinaTodayDate();
      setTodayDate((prev) => (prev === next ? prev : next));
    }, 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  const daysRemaining = useMemo(
    () => computeDaysRemaining(config.targetDate, todayDate),
    [config.targetDate, todayDate]
  );

  const prepStage = useMemo(() => getExamPrepStage(daysRemaining), [daysRemaining]);

  const effectiveWeeklyMinutes =
    typeof weeklyTargetMinutes === 'number' &&
    Number.isFinite(weeklyTargetMinutes) &&
    weeklyTargetMinutes > 0
      ? weeklyTargetMinutes
      : DEFAULT_WEEKLY_TARGET_MINUTES;

  const weeklyHoursDisplay = Math.round((effectiveWeeklyMinutes / 60) * 10) / 10;

  const remainingEffectiveHours = useMemo(
    () => computeRemainingEffectiveHours(daysRemaining, effectiveWeeklyMinutes),
    [daysRemaining, effectiveWeeklyMinutes]
  );

  // 初试在 12 月举行，届别为考试年份的次年（如 2027-12-25 初试 → 2028 考研）
  const examYearLabel = String(getExamYearFromDate(config.targetDate));
  const draftExamYear = getExamYearFromDate(draftDate);
  const examYearOptions = useMemo(() => {
    const years = new Set<number>();
    for (let y = 2026; y <= 2035; y += 1) years.add(y);
    if (Number.isFinite(draftExamYear)) years.add(draftExamYear);
    return [...years].sort((a, b) => a - b);
  }, [draftExamYear]);
  const handleExamYearChange = (year: number) => {
    // 选届别后默认取该届初试首日：次年届别 → 前一年 12 月 25 日
    setDraftDate(`${year - 1}-12-25`);
  };

  const handleToggleVisible = () => {
    setConfig((prev) => ({ ...prev, visible: !prev.visible }));
    setSettingsOpen(false);
  };

  const handleOpenSettings = () => {
    setDraftDate(config.targetDate);
    setSettingsOpen((prev) => !prev);
  };

  const handleSaveDate = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValidExamDateString(draftDate)) return;
    setConfig((prev) => ({ ...prev, targetDate: draftDate }));
    setSettingsOpen(false);
  };

  const handleResetDefault = () => {
    setDraftDate(DEFAULT_EXAM_DATE);
    setConfig((prev) => ({ ...prev, targetDate: DEFAULT_EXAM_DATE }));
    setSettingsOpen(false);
  };

  const handleExportIcs = () => {
    const ics = generateStudyReminderIcs({
      targetDate: config.targetDate,
      startDate: todayDate,
      reminderHour: 21,
      reminderMinute: 0,
      durationMinutes: 30,
      examYear: Number(examYearLabel),
      stageLabel: prepStage.label,
    });
    downloadIcsFile(ics, `stepwise-kaoyan-${examYearLabel}-daily-review.ics`);
    setExportedIcs(true);
    window.setTimeout(() => setExportedIcs(false), 2600);
  };

  if (!config.visible) {
    return (
      <div className="flex items-center justify-end">
        <button
          type="button"
          onClick={handleToggleVisible}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:bg-[var(--bg-subtle)] transition-colors"
        >
          <Eye className="w-3.5 h-3.5" />
          显示考研倒计时
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--accent-soft)]/55 px-3.5 py-2.5 space-y-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center justify-center shrink-0 mt-0.5">
            <CalendarDays className="w-3.5 h-3.5 text-[var(--accent-text)]" />
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5 text-xs sm:text-sm font-semibold text-[var(--text-primary)] leading-snug">
              {daysRemaining > 0 ? (
                <span>
                  距 {examYearLabel} 考研初试还有{' '}
                  <span className="font-mono tabular-nums text-base sm:text-lg font-bold text-[var(--accent-text)]">
                    {daysRemaining}
                  </span>{' '}
                  天
                </span>
              ) : daysRemaining === 0 ? (
                <span className="text-[var(--accent-text)] font-bold">
                  {examYearLabel} 考研初试就是今天，祝你旗开得胜！
                </span>
              ) : (
                <span>
                  {examYearLabel} 考研初试已过去{' '}
                  <span className="font-mono tabular-nums font-bold text-[var(--text-secondary)]">
                    {Math.abs(daysRemaining)}
                  </span>{' '}
                  天
                </span>
              )}
              <span
                title={`${prepStage.thresholdDesc}：${prepStage.hint}`}
                className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[10px] font-semibold shrink-0 ${STAGE_BADGE_CLASSES[prepStage.key]}`}
              >
                {prepStage.label}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-[var(--text-muted)] tabular-nums">
              <span>目标日期：{config.targetDate}</span>
              {daysRemaining > 0 && (
                <span
                  title={`按考研目标每周投入 ${weeklyHoursDisplay} 小时 × 剩余 ${(daysRemaining / 7).toFixed(1)} 周估算`}
                  className="inline-flex items-center gap-1 text-[var(--text-secondary)] font-medium"
                >
                  <Clock3 className="w-3 h-3 text-[var(--accent-text)] shrink-0" />
                  <span>
                    距初试剩余有效投入约{' '}
                    <strong className="font-mono text-[var(--text-primary)]">
                      {remainingEffectiveHours}
                    </strong>{' '}
                    小时（每周 {weeklyHoursDisplay}h）
                  </span>
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleExportIcs}
            title="导出每日 21:00 复盘/复习提醒 .ics 文件至手机或电脑系统日历"
            aria-label="导出每日复盘 .ics 日历提醒"
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
              exportedIcs
                ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]/85 text-[var(--text-secondary)] hover:text-[var(--accent-text)] hover:bg-[var(--bg-surface)]'
            }`}
          >
            {exportedIcs ? (
              <>
                <Check className="w-3 h-3" />
                <span className="hidden sm:inline">已导出</span>
              </>
            ) : (
              <>
                <CalendarPlus className="w-3 h-3 text-[var(--accent-text)]" />
                <span className="hidden sm:inline">.ics 提醒</span>
              </>
            )}
          </button>
          <button
            type="button"
            onClick={handleOpenSettings}
            title="设置考研初试目标日期"
            aria-label="设置考研初试目标日期"
            className={`p-1.5 rounded-lg transition-colors ${
              settingsOpen
                ? 'bg-[var(--bg-surface)] text-[var(--accent-text)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]/70'
            }`}
          >
            <Settings2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={handleToggleVisible}
            title="隐藏考研倒计时"
            aria-label="隐藏考研倒计时"
            className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-surface)]/70 transition-colors"
          >
            <EyeOff className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {settingsOpen && (
        <form
          onSubmit={handleSaveDate}
          className="pt-2 border-t border-[var(--border-subtle)]/80 space-y-2"
        >
          <div className="text-[11px] text-[var(--text-muted)] leading-relaxed">
            阶段参考：&gt;210 天「基础筑基」· 121–210 天「强化刷题」· 46–120 天「真题二刷」· ≤45 天「冲刺模考」。
            当前建议：{prepStage.hint}。
          </div>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <label className="space-y-1 min-w-[120px]">
              <span className="text-[11px] font-medium text-[var(--text-secondary)] block">
                考研年份（届别，可自选）
              </span>
              <select
                value={draftExamYear}
                onChange={(e) => handleExamYearChange(Number(e.target.value))}
                className="academic-input w-full px-2.5 py-1.5 rounded-lg text-xs tabular-nums min-h-[34px]"
              >
                {examYearOptions.map((y) => (
                  <option key={y} value={y}>
                    {y} 考研
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 flex-1 min-w-[160px]">
              <span className="text-[11px] font-medium text-[var(--text-secondary)] block">
                目标日期（初试第一天）
              </span>
              <input
                type="date"
                value={draftDate}
                onChange={(e) => setDraftDate(e.target.value)}
                className="academic-input w-full px-2.5 py-1.5 rounded-lg text-xs tabular-nums min-h-[34px]"
              />
            </label>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleResetDefault}
                className="min-h-[34px] px-2.5 py-1 rounded-lg text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] border border-[var(--border-subtle)] transition-colors"
              >
                恢复默认
              </button>
              <button
                type="submit"
                className="min-h-[34px] px-3 py-1 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-[11px] font-semibold transition-colors"
              >
                保存
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(false)}
                aria-label="关闭设置"
                className="min-h-[34px] p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface)] transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
};
