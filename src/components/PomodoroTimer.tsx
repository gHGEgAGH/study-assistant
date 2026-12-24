import React, { useEffect, useState } from 'react';
import {
  Bell,
  BellOff,
  Coffee,
  Hourglass,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Settings2,
  SkipForward,
  Square,
  Timer,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  computeBreakRemainingSeconds,
  computeElapsedSeconds,
  computeRemainingSeconds,
  formatCountdownClock,
  formatDurationClock,
  useNowMs,
  type StudyTimerMode,
  type useStudySession,
} from '../hooks/useStudySession';
import type { StudySessionActivityType, StudyTaskRecord } from '../types';

export interface ActivityOptionItem {
  value: StudySessionActivityType;
  label: string;
  hint: string;
}

interface PomodoroTimerProps {
  studySession: ReturnType<typeof useStudySession>;
  subjectChoices: string[];
  activityOptions: ActivityOptionItem[];
  tasks: StudyTaskRecord[];
  todayDate: string;
  timerSubject: string;
  timerActivityType: StudySessionActivityType;
  timerTaskId: string;
  timerTitle: string;
  onChangeSubject: (subject: string) => void;
  onChangeActivityType: (type: StudySessionActivityType) => void;
  onSelectTask: (taskId: string) => void;
  onChangeTitle: (title: string) => void;
  onStartTimer: (e: React.FormEvent) => void;
  getActivityLabel: (type: StudySessionActivityType) => string;
}

const MODE_OPTIONS: Array<{
  value: StudyTimerMode;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { value: 'stopwatch', label: '正向计时', icon: Timer },
  { value: 'countdown', label: '倒计时', icon: Hourglass },
  { value: 'pomodoro', label: '番茄钟', icon: Coffee },
];

const COUNTDOWN_PRESETS = [15, 25, 45, 60, 90];

export const PomodoroTimer: React.FC<PomodoroTimerProps> = ({
  studySession,
  subjectChoices,
  activityOptions,
  tasks,
  todayDate,
  timerSubject,
  timerActivityType,
  timerTaskId,
  timerTitle,
  onChangeSubject,
  onChangeActivityType,
  onSelectTask,
  onChangeTitle,
  onStartTimer,
  getActivityLabel,
}) => {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sessionNote, setSessionNote] = useState('');
  const [sessionFocusScore, setSessionFocusScore] = useState<number | null>(null);
  const [confirmAbortOpen, setConfirmAbortOpen] = useState(false);

  const activeSession = studySession.session;
  const { timerPrefs, pomodoroState, activeSessionMode } = studySession;
  const isBreakActive = !activeSession && pomodoroState.phase !== 'idle';
  const isClockTicking =
    activeSession?.status === 'running' ||
    (isBreakActive && pomodoroState.breakStatus === 'running');
  const liveNowMs = useNowMs(isClockTicking);
  const liveElapsedSeconds = computeElapsedSeconds(activeSession, liveNowMs);
  const liveRemainingSeconds = computeRemainingSeconds(
    activeSessionMode,
    studySession.targetDurationSeconds,
    liveElapsedSeconds
  );
  const liveBreakRemainingSeconds = computeBreakRemainingSeconds(pomodoroState, liveNowMs);

  // Sync note/focus score cleanly when session changes or refreshes
  useEffect(() => {
    if (activeSession) {
      setSessionNote((prev) => (prev ? prev : activeSession.note || ''));
      setSessionFocusScore((prev) =>
        prev !== null ? prev : activeSession.focus_score ?? null
      );
      setConfirmAbortOpen(false);
    } else {
      setSessionNote('');
      setSessionFocusScore(null);
      setConfirmAbortOpen(false);
    }
  }, [activeSession?.id]);

  // Keep completion draft synced for auto-complete at 00:00
  useEffect(() => {
    if (activeSession) {
      studySession.setCompletionDraft({
        focus_score: sessionFocusScore,
        note: sessionNote,
      });
    }
  }, [activeSession?.id, sessionFocusScore, sessionNote, studySession.setCompletionDraft]);

  const handleToggleSound = () => {
    studySession.updateTimerPrefs({ soundEnabled: !timerPrefs.soundEnabled });
  };

  const handleStartNextPomodoro = async () => {
    const ctx = pomodoroState.lastContext;
    const validTask =
      ctx?.task_id && tasks.some((t) => t.id === ctx.task_id) ? ctx.task_id : null;
    await studySession.startSession({
      task_id: validTask ?? (timerTaskId || null),
      subject: ctx?.subject || timerSubject,
      activity_type: ctx?.activity_type || timerActivityType,
      title: ctx?.title ?? timerTitle.trim(),
      study_date: todayDate,
    });
  };

  const activeProgressPct =
    activeSessionMode !== 'stopwatch' && studySession.targetDurationSeconds > 0
      ? Math.min(
          100,
          Math.max(
            0,
            (liveElapsedSeconds / studySession.targetDurationSeconds) * 100
          )
        )
      : 0;

  const breakProgressPct =
    isBreakActive && pomodoroState.breakDurationSeconds > 0
      ? Math.min(
          100,
          Math.max(
            0,
            ((pomodoroState.breakDurationSeconds - liveBreakRemainingSeconds) /
              pomodoroState.breakDurationSeconds) *
              100
          )
        )
      : 0;

  const currentRoundInCycle =
    (pomodoroState.completedCount % timerPrefs.pomodoroLongBreakInterval) + 1;
  const completedInCurrentCycle =
    pomodoroState.completedCount % timerPrefs.pomodoroLongBreakInterval;

  const countdownDisplaySeconds = Math.max(
    10,
    timerPrefs.countdownMinutes * 60 + timerPrefs.countdownSeconds
  );

  return (
    <div className="space-y-3.5">
      {/* Mode segmented switch + sound & settings buttons */}
      <div className="flex items-center justify-between gap-2">
        <div
          className="inline-flex flex-1 min-w-0 items-center p-0.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]"
          role="tablist"
          aria-label="计时器模式"
        >
          {MODE_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const selected = (activeSession ? activeSessionMode : timerPrefs.mode) === opt.value;
            const disabled = Boolean(activeSession) && !selected;
            return (
              <button
                key={opt.value}
                type="button"
                role="tab"
                aria-selected={selected}
                disabled={disabled}
                title={disabled ? '请先结束或放弃当前计时后再切换模式' : opt.label}
                onClick={() => studySession.setTimerMode(opt.value)}
                className={`flex-1 min-w-0 min-h-[32px] px-2 py-1 rounded-lg text-[11px] sm:text-xs font-medium inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors ${
                  selected
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                } disabled:opacity-45 disabled:cursor-not-allowed`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span>{opt.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={handleToggleSound}
            title={timerPrefs.soundEnabled ? '结束提示音：已开启（点击静音）' : '结束提示音：已静音（点击开启）'}
            aria-label={timerPrefs.soundEnabled ? '关闭提示音' : '开启提示音'}
            className={`min-h-[34px] min-w-[34px] p-1.5 rounded-xl border transition-colors flex items-center justify-center ${
              timerPrefs.soundEnabled
                ? 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--accent-text)] hover:bg-[var(--bg-hover)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            {timerPrefs.soundEnabled ? (
              <Volume2 className="w-3.5 h-3.5" />
            ) : (
              <VolumeX className="w-3.5 h-3.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen((prev) => !prev)}
            title="计时与提醒设置"
            aria-label="计时与提醒设置"
            className={`min-h-[34px] min-w-[34px] p-1.5 rounded-xl border transition-colors flex items-center justify-center ${
              settingsOpen
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <Settings2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Collapsible Timer & Alert Settings Panel */}
      {settingsOpen && (
        <div className="academic-subtle rounded-xl p-3.5 space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[var(--text-primary)]">计时与提醒设置</span>
            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              aria-label="收起设置"
              className="p-1 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-hover)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {timerPrefs.mode === 'countdown' && (
            <div className="space-y-2">
              <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                自定义倒计时时长（默认 25:00）
              </div>
              <div className="flex items-center gap-2">
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="number"
                    min={0}
                    max={360}
                    value={timerPrefs.countdownMinutes}
                    onChange={(e) =>
                      studySession.updateTimerPrefs({
                        countdownMinutes: Number(e.target.value),
                      })
                    }
                    className="academic-input w-20 px-2.5 py-1.5 rounded-lg text-xs font-mono tabular-nums min-h-[34px]"
                  />
                  <span className="text-[var(--text-muted)]">分</span>
                </label>
                <label className="inline-flex items-center gap-1.5">
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={timerPrefs.countdownSeconds}
                    onChange={(e) =>
                      studySession.updateTimerPrefs({
                        countdownSeconds: Number(e.target.value),
                      })
                    }
                    className="academic-input w-20 px-2.5 py-1.5 rounded-lg text-xs font-mono tabular-nums min-h-[34px]"
                  />
                  <span className="text-[var(--text-muted)]">秒</span>
                </label>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {COUNTDOWN_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() =>
                      studySession.updateTimerPrefs({
                        countdownMinutes: preset,
                        countdownSeconds: 0,
                      })
                    }
                    className={`px-2 py-1 rounded-lg text-[11px] font-mono tabular-nums border transition-colors ${
                      timerPrefs.countdownMinutes === preset &&
                      timerPrefs.countdownSeconds === 0
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {preset}m
                  </button>
                ))}
              </div>
            </div>
          )}

          {timerPrefs.mode === 'pomodoro' && (
            <div className="space-y-2.5">
              <div className="text-[11px] font-medium text-[var(--text-secondary)]">
                番茄钟循环参数（自动持久化）
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <label className="space-y-1 block">
                  <span className="text-[11px] text-[var(--text-muted)]">专注时长（分钟）</span>
                  <input
                    type="number"
                    min={1}
                    max={180}
                    value={timerPrefs.pomodoroFocusMinutes}
                    onChange={(e) =>
                      studySession.updateTimerPrefs({
                        pomodoroFocusMinutes: Number(e.target.value),
                      })
                    }
                    className="academic-input w-full px-2.5 py-1.5 rounded-lg text-xs font-mono tabular-nums min-h-[34px]"
                  />
                </label>
                <label className="space-y-1 block">
                  <span className="text-[11px] text-[var(--text-muted)]">短休时长（分钟）</span>
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={timerPrefs.pomodoroShortBreakMinutes}
                    onChange={(e) =>
                      studySession.updateTimerPrefs({
                        pomodoroShortBreakMinutes: Number(e.target.value),
                      })
                    }
                    className="academic-input w-full px-2.5 py-1.5 rounded-lg text-xs font-mono tabular-nums min-h-[34px]"
                  />
                </label>
                <label className="space-y-1 block">
                  <span className="text-[11px] text-[var(--text-muted)]">长休时长（分钟）</span>
                  <input
                    type="number"
                    min={1}
                    max={90}
                    value={timerPrefs.pomodoroLongBreakMinutes}
                    onChange={(e) =>
                      studySession.updateTimerPrefs({
                        pomodoroLongBreakMinutes: Number(e.target.value),
                      })
                    }
                    className="academic-input w-full px-2.5 py-1.5 rounded-lg text-xs font-mono tabular-nums min-h-[34px]"
                  />
                </label>
                <label className="space-y-1 block">
                  <span className="text-[11px] text-[var(--text-muted)]">长休间隔（个番茄）</span>
                  <input
                    type="number"
                    min={2}
                    max={10}
                    value={timerPrefs.pomodoroLongBreakInterval}
                    onChange={(e) =>
                      studySession.updateTimerPrefs({
                        pomodoroLongBreakInterval: Number(e.target.value),
                      })
                    }
                    className="academic-input w-full px-2.5 py-1.5 rounded-lg text-xs font-mono tabular-nums min-h-[34px]"
                  />
                </label>
              </div>
              <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                <span>今日已完成 {pomodoroState.completedCount} 个番茄</span>
                <button
                  type="button"
                  disabled={Boolean(activeSession)}
                  onClick={studySession.resetPomodoroCycle}
                  className="inline-flex items-center gap-1 text-[var(--accent-text)] hover:underline disabled:opacity-45"
                >
                  <RotateCcw className="w-3 h-3" />
                  重置轮次
                </button>
              </div>
            </div>
          )}

          {/* Alert & Notification Preferences */}
          <div className="pt-2.5 border-t border-[var(--border-subtle)] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                {timerPrefs.soundEnabled ? (
                  <Volume2 className="w-3.5 h-3.5 text-[var(--accent-text)]" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                )}
                <span>结束提示音（Web Audio 合成）</span>
              </div>
              <button
                type="button"
                onClick={handleToggleSound}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border transition-colors ${
                  timerPrefs.soundEnabled
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
                }`}
              >
                {timerPrefs.soundEnabled ? '已开启' : '已关闭'}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                {studySession.notificationPermission === 'granted' ? (
                  <Bell className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <BellOff className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                )}
                <span>
                  桌面通知：
                  {studySession.notificationPermission === 'granted'
                    ? '已授权'
                    : studySession.notificationPermission === 'denied'
                    ? '已禁止（静默降级）'
                    : studySession.notificationPermission === 'unsupported'
                    ? '当前浏览器不支持'
                    : '未授权'}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {studySession.notificationPermission === 'default' && (
                  <button
                    type="button"
                    onClick={() => void studySession.requestNotificationPermission()}
                    className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--accent-text)]"
                  >
                    请求授权
                  </button>
                )}
                <button
                  type="button"
                  onClick={studySession.testTimerAlert}
                  className="px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)]"
                >
                  试听提醒
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Body */}
      {studySession.loading && !activeSession ? (
        <div className="py-8 flex items-center justify-center gap-2 text-xs text-[var(--text-muted)]">
          <Loader2 className="w-4 h-4 animate-spin text-[var(--accent)]" />
          <span>正在同步计时状态...</span>
        </div>
      ) : activeSession ? (
        <div className="space-y-4">
          <div className="academic-subtle rounded-2xl p-5 text-center space-y-2.5">
            {activeSessionMode !== 'stopwatch' && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px] font-medium text-[var(--accent-text)]">
                {activeSessionMode === 'pomodoro' ? (
                  <>
                    <Coffee className="w-3 h-3" />
                    <span>
                      番茄钟专注 · 第 {currentRoundInCycle} 轮
                    </span>
                  </>
                ) : (
                  <>
                    <Hourglass className="w-3 h-3" />
                    <span>倒计时专注</span>
                  </>
                )}
              </div>
            )}

            <div className="font-mono tabular-nums text-4xl sm:text-5xl font-bold tracking-tight text-[var(--text-primary)]">
              {activeSessionMode === 'stopwatch'
                ? formatDurationClock(liveElapsedSeconds)
                : formatCountdownClock(liveRemainingSeconds)}
            </div>

            {activeSessionMode !== 'stopwatch' && (
              <div className="space-y-1.5 max-w-[260px] mx-auto">
                <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden border border-[var(--border-subtle)]/60">
                  <div
                    className="h-full bg-[var(--accent)] transition-all duration-500 rounded-full"
                    style={{ width: `${activeProgressPct}%` }}
                  />
                </div>
                <div className="text-[11px] text-[var(--text-muted)] font-mono tabular-nums">
                  已专注 {formatCountdownClock(liveElapsedSeconds)} / 目标{' '}
                  {formatCountdownClock(studySession.targetDurationSeconds)}
                </div>
              </div>
            )}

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

            {activeSessionMode === 'pomodoro' && (
              <div className="flex items-center justify-center gap-1.5 pt-0.5">
                {Array.from({ length: timerPrefs.pomodoroLongBreakInterval }).map((_, idx) => {
                  const done = idx < completedInCurrentCycle;
                  const current = idx === completedInCurrentCycle;
                  return (
                    <span
                      key={idx}
                      className={`h-2 rounded-full transition-all ${
                        done
                          ? 'w-2 bg-emerald-500'
                          : current
                          ? 'w-5 bg-[var(--accent)]'
                          : 'w-2 bg-[var(--border-strong)]'
                      }`}
                    />
                  );
                })}
              </div>
            )}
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
              placeholder={
                activeSessionMode === 'stopwatch'
                  ? '备注本段学习收获或卡点（可选，结束时随记录保存）'
                  : '备注本段收获或卡点（可选，归零自动保存时会一并写入）'
              }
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
              {activeSessionMode === 'stopwatch' ? '结束并保存' : '提前结束并保存'}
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
            <div className="rounded-xl p-2.5 border border-[var(--border-subtle)] bg-[var(--bg-subtle)] space-y-2 text-xs">
              <div className="text-[var(--text-secondary)]">
                {activeSessionMode === 'stopwatch'
                  ? '确认中止并放弃本次计时？已过时长将记为「已中止」。'
                  : '确认放弃本次计时？已过时长将记为「已中止」记录，不计入完成番茄数或任务进度；如需计入请点「提前结束并保存」。'}
              </div>
              <div className="flex items-center justify-end gap-2">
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
      ) : isBreakActive ? (
        <div className="space-y-4">
          <div className="rounded-2xl p-5 border border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/70 dark:bg-emerald-950/25 text-center space-y-2.5">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[var(--bg-surface)] border border-emerald-200 dark:border-emerald-800/60 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
              <Coffee className="w-3 h-3" />
              <span>
                {pomodoroState.phase === 'long_break' ? '长休阶段' : '短休阶段'} · 不计入学习时长
              </span>
            </div>

            <div className="font-mono tabular-nums text-4xl sm:text-5xl font-bold tracking-tight text-emerald-800 dark:text-emerald-200">
              {formatCountdownClock(liveBreakRemainingSeconds)}
            </div>

            <div className="max-w-[240px] mx-auto space-y-1.5">
              <div className="h-1.5 w-full rounded-full bg-[var(--bg-surface)] overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all duration-500 rounded-full"
                  style={{ width: `${breakProgressPct}%` }}
                />
              </div>
              <div className="text-[11px] text-emerald-700/80 dark:text-emerald-300/80 tabular-nums">
                已完成 {pomodoroState.completedCount} 个番茄 · 休息结束将提醒开始第{' '}
                {pomodoroState.completedCount + 1} 轮
              </div>
            </div>

            <div className="text-[11px] text-[var(--text-muted)]">
              站起来活动一下、喝口水、远眺放松眼睛
            </div>
          </div>

          <div className="flex items-center gap-2">
            {pomodoroState.breakStatus === 'running' ? (
              <button
                type="button"
                onClick={studySession.pauseBreak}
                className="flex-1 min-h-[42px] px-4 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-primary)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Pause className="w-3.5 h-3.5" />
                暂停休息
              </button>
            ) : (
              <button
                type="button"
                onClick={studySession.resumeBreak}
                className="flex-1 min-h-[42px] px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                继续休息
              </button>
            )}

            <button
              type="button"
              onClick={studySession.skipBreak}
              className="flex-1 min-h-[42px] px-4 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
            >
              <SkipForward className="w-3.5 h-3.5" />
              跳过休息
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3.5">
          {/* Break finished prompt */}
          {timerPrefs.mode === 'pomodoro' && pomodoroState.breakFinishedNotice && (
            <div className="rounded-xl p-3 border border-emerald-300 dark:border-emerald-800/70 bg-emerald-50/70 dark:bg-emerald-950/30 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-200 font-medium">
                <Coffee className="w-4 h-4 shrink-0" />
                <span>
                  休息结束！准备好开始第 {pomodoroState.completedCount + 1} 个番茄了吗？
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={Boolean(studySession.actionBusy)}
                  onClick={() => void handleStartNextPomodoro()}
                  className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold disabled:opacity-50"
                >
                  立即开始
                </button>
                <button
                  type="button"
                  onClick={studySession.dismissBreakFinishedNotice}
                  aria-label="关闭提示"
                  className="p-1 rounded-lg text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100/60 dark:hover:bg-emerald-900/40"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}

          {/* Mode preview strip for Countdown & Pomodoro */}
          {timerPrefs.mode === 'countdown' && (
            <div className="academic-subtle rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="font-mono tabular-nums text-3xl font-bold tracking-tight text-[var(--text-primary)]">
                  {formatCountdownClock(countdownDisplaySeconds)}
                </div>
                <div className="flex items-center gap-1.5 text-xs">
                  <input
                    type="number"
                    min={0}
                    max={360}
                    aria-label="倒计时分钟"
                    value={timerPrefs.countdownMinutes}
                    onChange={(e) =>
                      studySession.updateTimerPrefs({
                        countdownMinutes: Number(e.target.value),
                      })
                    }
                    className="academic-input w-16 px-2 py-1 rounded-lg text-xs font-mono tabular-nums text-center min-h-[34px]"
                  />
                  <span className="text-[var(--text-muted)]">分</span>
                  <input
                    type="number"
                    min={0}
                    max={59}
                    aria-label="倒计时秒"
                    value={timerPrefs.countdownSeconds}
                    onChange={(e) =>
                      studySession.updateTimerPrefs({
                        countdownSeconds: Number(e.target.value),
                      })
                    }
                    className="academic-input w-16 px-2 py-1 rounded-lg text-xs font-mono tabular-nums text-center min-h-[34px]"
                  />
                  <span className="text-[var(--text-muted)]">秒</span>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {COUNTDOWN_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() =>
                      studySession.updateTimerPrefs({
                        countdownMinutes: preset,
                        countdownSeconds: 0,
                      })
                    }
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-mono tabular-nums border transition-colors ${
                      timerPrefs.countdownMinutes === preset &&
                      timerPrefs.countdownSeconds === 0
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {preset}m
                  </button>
                ))}
              </div>
            </div>
          )}

          {timerPrefs.mode === 'pomodoro' && (
            <div className="academic-subtle rounded-2xl p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="font-mono tabular-nums text-3xl font-bold tracking-tight text-[var(--text-primary)]">
                  {formatCountdownClock(timerPrefs.pomodoroFocusMinutes * 60)}
                </div>
                <div className="text-right space-y-1">
                  <div className="text-[11px] font-medium text-[var(--text-primary)] tabular-nums">
                    今日已完成 {pomodoroState.completedCount} 个番茄
                  </div>
                  <div className="flex items-center justify-end gap-1">
                    {Array.from({ length: timerPrefs.pomodoroLongBreakInterval }).map(
                      (_, idx) => (
                        <span
                          key={idx}
                          className={`w-2 h-2 rounded-full ${
                            idx < completedInCurrentCycle
                              ? 'bg-emerald-500'
                              : 'bg-[var(--border-strong)]'
                          }`}
                        />
                      )
                    )}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] tabular-nums">
                <span>
                  专注 {timerPrefs.pomodoroFocusMinutes}m · 短休{' '}
                  {timerPrefs.pomodoroShortBreakMinutes}m · 每{' '}
                  {timerPrefs.pomodoroLongBreakInterval} 个后长休{' '}
                  {timerPrefs.pomodoroLongBreakMinutes}m
                </span>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="text-[var(--accent-text)] hover:underline shrink-0"
                >
                  调整时长
                </button>
              </div>
            </div>
          )}

          {/* Session Start Form */}
          <form onSubmit={onStartTimer} className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1 block">
                <span className="text-xs font-medium text-[var(--text-secondary)]">科目</span>
                <select
                  value={timerSubject}
                  onChange={(e) => onChangeSubject(e.target.value)}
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
                  onChange={(e) => onSelectTask(e.target.value)}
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
                {activityOptions.map((opt) => {
                  const active = timerActivityType === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => onChangeActivityType(opt.value)}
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
                onChange={(e) => onChangeTitle(e.target.value)}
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
              {timerPrefs.mode === 'countdown'
                ? `开始倒计时（${formatCountdownClock(countdownDisplaySeconds)}）`
                : timerPrefs.mode === 'pomodoro'
                ? `开始第 ${currentRoundInCycle} 个番茄（${timerPrefs.pomodoroFocusMinutes} 分钟）`
                : '开始专注计时'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
};
