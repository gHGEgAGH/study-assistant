import React, { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Eye, EyeOff, Settings2, X } from 'lucide-react';
import {
  DEFAULT_EXAM_COUNTDOWN_CONFIG,
  DEFAULT_EXAM_DATE,
  EXAM_COUNTDOWN_CHANGE_EVENT,
  getExamYearFromDate,
  isValidExamDateString,
  loadExamCountdownConfig,
  saveExamCountdownConfig,
  type ExamCountdownConfig,
} from '../lib/examCountdown';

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

export const ExamCountdown: React.FC = () => {
  const [config, setConfig] = useState<ExamCountdownConfig>(() => loadExamCountdownConfig());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draftDate, setDraftDate] = useState<string>(config.targetDate);
  const [todayDate, setTodayDate] = useState<string>(() => getChinaTodayDate());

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
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center justify-center shrink-0">
            <CalendarDays className="w-3.5 h-3.5 text-[var(--accent-text)]" />
          </div>
          <div className="min-w-0">
            <div className="text-xs sm:text-sm font-semibold text-[var(--text-primary)] leading-snug">
              {daysRemaining > 0 ? (
                <>
                  距 {examYearLabel} 考研初试还有{' '}
                  <span className="font-mono tabular-nums text-base sm:text-lg font-bold text-[var(--accent-text)]">
                    {daysRemaining}
                  </span>{' '}
                  天
                </>
              ) : daysRemaining === 0 ? (
                <span className="text-[var(--accent-text)] font-bold">
                  {examYearLabel} 考研初试就是今天，祝你旗开得胜！
                </span>
              ) : (
                <>
                  {examYearLabel} 考研初试已过去{' '}
                  <span className="font-mono tabular-nums font-bold text-[var(--text-secondary)]">
                    {Math.abs(daysRemaining)}
                  </span>{' '}
                  天
                </>
              )}
            </div>
            <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
              目标日期：{config.targetDate}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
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
          className="pt-2 border-t border-[var(--border-subtle)]/80 flex flex-wrap items-end justify-between gap-2"
        >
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
        </form>
      )}
    </div>
  );
};
