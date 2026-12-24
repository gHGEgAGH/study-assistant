import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  fetchActiveStudySession,
  startStudySession,
  transitionStudySession,
} from '../lib/studyApi';
import type {
  StudySessionActivityType,
  StudySessionRecord,
} from '../types';

const SUSPEND_GAP_MS = 90 * 1000;
const IDLE_AUTO_PAUSE_MS = 30 * 60 * 1000;

const TIMER_PREFS_STORAGE_KEY = 'study_assistant_timer_prefs_v1';
const POMODORO_STATE_STORAGE_KEY = 'study_assistant_pomodoro_state_v1';
const ACTIVE_TARGET_STORAGE_KEY = 'study_assistant_active_timer_target_v1';

export type StudySessionAction = 'start' | 'pause' | 'resume' | 'complete' | 'abort';
export type StudyTimerMode = 'stopwatch' | 'countdown' | 'pomodoro';
export type PomodoroBreakPhase = 'idle' | 'short_break' | 'long_break';
export type PomodoroBreakStatus = 'idle' | 'running' | 'paused';
export type NotificationPermissionState = NotificationPermission | 'unsupported';

export interface StudyTimerPrefs {
  mode: StudyTimerMode;
  countdownMinutes: number;
  countdownSeconds: number;
  pomodoroFocusMinutes: number;
  pomodoroShortBreakMinutes: number;
  pomodoroLongBreakMinutes: number;
  pomodoroLongBreakInterval: number;
  soundEnabled: boolean;
}

export interface PomodoroSessionContext {
  task_id: string | null;
  subject: string;
  activity_type: StudySessionActivityType;
  title: string;
}

export interface PomodoroRuntimeState {
  date: string;
  completedCount: number;
  phase: PomodoroBreakPhase;
  breakStatus: PomodoroBreakStatus;
  breakDurationSeconds: number;
  breakRemainingSeconds: number;
  breakEndsAtMs: number | null;
  breakFinishedNotice: boolean;
  lastContext: PomodoroSessionContext | null;
}

interface StoredActiveTarget {
  sessionId: string;
  mode: StudyTimerMode;
  targetSeconds: number;
}

interface CompletionDraft {
  focus_score: number | null;
  note: string;
}

export interface StartStudySessionInput {
  task_id?: string | null;
  subject?: string;
  activity_type?: StudySessionActivityType;
  title?: string;
  study_date?: string;
}

export interface StudySessionActionResult {
  ok: boolean;
  session?: StudySessionRecord | null;
  error?: string;
}

export const DEFAULT_TIMER_PREFS: StudyTimerPrefs = {
  mode: 'stopwatch',
  countdownMinutes: 25,
  countdownSeconds: 0,
  pomodoroFocusMinutes: 25,
  pomodoroShortBreakMinutes: 5,
  pomodoroLongBreakMinutes: 15,
  pomodoroLongBreakInterval: 4,
  soundEnabled: true,
};

function getChinaTodayDateString(): string {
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

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function sanitizeTimerMode(value: unknown): StudyTimerMode {
  if (value === 'countdown' || value === 'pomodoro' || value === 'stopwatch') {
    return value;
  }
  return 'stopwatch';
}

function loadTimerPrefs(): StudyTimerPrefs {
  if (typeof window === 'undefined') return DEFAULT_TIMER_PREFS;
  try {
    const raw = window.localStorage.getItem(TIMER_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_TIMER_PREFS;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_TIMER_PREFS;
    const obj = parsed as Record<string, unknown>;
    const countdownMinutes = clampInt(obj.countdownMinutes, 25, 0, 360);
    let countdownSeconds = clampInt(obj.countdownSeconds, 0, 0, 59);
    if (countdownMinutes === 0 && countdownSeconds < 10) {
      countdownSeconds = 10;
    }
    return {
      mode: sanitizeTimerMode(obj.mode),
      countdownMinutes,
      countdownSeconds,
      pomodoroFocusMinutes: clampInt(obj.pomodoroFocusMinutes, 25, 1, 180),
      pomodoroShortBreakMinutes: clampInt(obj.pomodoroShortBreakMinutes, 5, 1, 60),
      pomodoroLongBreakMinutes: clampInt(obj.pomodoroLongBreakMinutes, 15, 1, 90),
      pomodoroLongBreakInterval: clampInt(obj.pomodoroLongBreakInterval, 4, 2, 10),
      soundEnabled: typeof obj.soundEnabled === 'boolean' ? obj.soundEnabled : true,
    };
  } catch {
    return DEFAULT_TIMER_PREFS;
  }
}

function saveTimerPrefs(prefs: StudyTimerPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TIMER_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

function createDefaultPomodoroState(date = getChinaTodayDateString()): PomodoroRuntimeState {
  return {
    date,
    completedCount: 0,
    phase: 'idle',
    breakStatus: 'idle',
    breakDurationSeconds: 0,
    breakRemainingSeconds: 0,
    breakEndsAtMs: null,
    breakFinishedNotice: false,
    lastContext: null,
  };
}

function isValidActivityType(value: unknown): value is StudySessionActivityType {
  return (
    value === 'deep_study' ||
    value === 'review' ||
    value === 'practice' ||
    value === 'mock_exam'
  );
}

function loadPomodoroState(): PomodoroRuntimeState {
  const today = getChinaTodayDateString();
  if (typeof window === 'undefined') return createDefaultPomodoroState(today);
  try {
    const raw = window.localStorage.getItem(POMODORO_STATE_STORAGE_KEY);
    if (!raw) return createDefaultPomodoroState(today);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return createDefaultPomodoroState(today);
    const obj = parsed as Record<string, unknown>;
    if (obj.date !== today) return createDefaultPomodoroState(today);

    const phase: PomodoroBreakPhase =
      obj.phase === 'short_break' || obj.phase === 'long_break' ? obj.phase : 'idle';
    let breakStatus: PomodoroBreakStatus =
      obj.breakStatus === 'running' || obj.breakStatus === 'paused' ? obj.breakStatus : 'idle';
    const breakDurationSeconds = clampInt(obj.breakDurationSeconds, 0, 0, 7200);
    let breakRemainingSeconds = clampInt(obj.breakRemainingSeconds, 0, 0, 7200);
    let breakEndsAtMs: number | null =
      typeof obj.breakEndsAtMs === 'number' && Number.isFinite(obj.breakEndsAtMs)
        ? obj.breakEndsAtMs
        : null;
    let breakFinishedNotice = Boolean(obj.breakFinishedNotice);
    let resolvedPhase: PomodoroBreakPhase = phase;

    if (resolvedPhase !== 'idle' && breakStatus === 'running' && breakEndsAtMs !== null) {
      const rem = Math.max(0, Math.ceil((breakEndsAtMs - Date.now()) / 1000));
      if (rem <= 0) {
        resolvedPhase = 'idle';
        breakStatus = 'idle';
        breakEndsAtMs = null;
        breakRemainingSeconds = 0;
        breakFinishedNotice = true;
      } else {
        breakRemainingSeconds = rem;
      }
    } else if (resolvedPhase === 'idle') {
      breakStatus = 'idle';
      breakEndsAtMs = null;
      breakRemainingSeconds = 0;
    }

    let lastContext: PomodoroSessionContext | null = null;
    if (obj.lastContext && typeof obj.lastContext === 'object') {
      const ctx = obj.lastContext as Record<string, unknown>;
      if (typeof ctx.subject === 'string' && isValidActivityType(ctx.activity_type)) {
        lastContext = {
          task_id: typeof ctx.task_id === 'string' && ctx.task_id ? ctx.task_id : null,
          subject: ctx.subject,
          activity_type: ctx.activity_type,
          title: typeof ctx.title === 'string' ? ctx.title : '',
        };
      }
    }

    return {
      date: today,
      completedCount: clampInt(obj.completedCount, 0, 0, 999),
      phase: resolvedPhase,
      breakStatus,
      breakDurationSeconds,
      breakRemainingSeconds,
      breakEndsAtMs,
      breakFinishedNotice,
      lastContext,
    };
  } catch {
    return createDefaultPomodoroState(today);
  }
}

function savePomodoroState(state: PomodoroRuntimeState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(POMODORO_STATE_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

function loadActiveTarget(): StoredActiveTarget | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ACTIVE_TARGET_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.sessionId !== 'string' || !obj.sessionId) return null;
    const mode = sanitizeTimerMode(obj.mode);
    const targetSeconds = clampInt(obj.targetSeconds, 0, 0, 36000);
    return { sessionId: obj.sessionId, mode, targetSeconds };
  } catch {
    return null;
  }
}

function saveActiveTarget(target: StoredActiveTarget | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!target) {
      window.localStorage.removeItem(ACTIVE_TARGET_STORAGE_KEY);
    } else {
      window.localStorage.setItem(ACTIVE_TARGET_STORAGE_KEY, JSON.stringify(target));
    }
  } catch {
    // ignore storage quota errors
  }
}

function getNotificationPermissionState(): NotificationPermissionState {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  return Notification.permission;
}

function getAudioContextConstructor(): (new () => AudioContext) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    AudioContext?: new () => AudioContext;
    webkitAudioContext?: new () => AudioContext;
  };
  return win.AudioContext || win.webkitAudioContext || null;
}

let sharedAudioCtx: AudioContext | null = null;

function getOrCreateAudioContext(): AudioContext | null {
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;
  try {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new Ctor();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => undefined);
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function playTimerChime(kind: 'focus_done' | 'break_done'): void {
  const ctx = getOrCreateAudioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const notes: Array<{ freq: number; offset: number; duration: number; gain: number }> =
      kind === 'focus_done'
        ? [
            { freq: 523.25, offset: 0, duration: 0.36, gain: 0.14 },
            { freq: 659.25, offset: 0.16, duration: 0.38, gain: 0.14 },
            { freq: 783.99, offset: 0.34, duration: 0.65, gain: 0.16 },
          ]
        : [
            { freq: 440.0, offset: 0, duration: 0.35, gain: 0.13 },
            { freq: 587.33, offset: 0.2, duration: 0.55, gain: 0.15 },
          ];

    for (const note of notes) {
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();
      osc.type = kind === 'focus_done' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(note.freq, now + note.offset);

      gainNode.gain.setValueAtTime(0.0001, now + note.offset);
      gainNode.gain.exponentialRampToValueAtTime(note.gain, now + note.offset + 0.02);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, now + note.offset + note.duration);

      osc.connect(gainNode);
      gainNode.connect(ctx.destination);
      osc.start(now + note.offset);
      osc.stop(now + note.offset + note.duration + 0.05);
    }
  } catch {
    // Silent fallback when audio playback is blocked
  }
}

function sendBrowserNotification(title: string, body: string): void {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
  if (Notification.permission !== 'granted') return;
  try {
    new Notification(title, {
      body,
      tag: 'study-assistant-timer',
    });
  } catch {
    // Silent downgrade on unsupported/restricted environments
  }
}

// Subscribable per-second clock store decoupled from root React state.
// Components displaying live timer/break clocks subscribe via `useNowMs`,
// preventing root `App` from re-rendering every second while a timer is active.
let clockNowMs = Date.now();
const clockListeners = new Set<() => void>();

const noopSubscribe = () => () => {};

function getClockNowMs(): number {
  return clockNowMs;
}

function subscribeClock(listener: () => void): () => void {
  clockListeners.add(listener);
  return () => {
    clockListeners.delete(listener);
  };
}

function emitClockTick(nextNowMs: number = Date.now()): void {
  clockNowMs = nextNowMs;
  clockListeners.forEach((listener) => listener());
}

export function useNowMs(active = true): number {
  return useSyncExternalStore(
    active ? subscribeClock : noopSubscribe,
    getClockNowMs,
    getClockNowMs
  );
}

export function computeElapsedSeconds(session: StudySessionRecord | null, nowMs: number): number {
  if (!session) return 0;
  const base = Math.max(0, Number(session.accumulated_seconds) || 0);
  if (session.status !== 'running' || !session.segment_started_at) {
    return base;
  }
  const segStartMs = Date.parse(session.segment_started_at);
  if (!Number.isFinite(segStartMs)) {
    return base;
  }
  const deltaSec = Math.max(0, Math.floor((nowMs - segStartMs) / 1000));
  return base + deltaSec;
}

export function computeRemainingSeconds(
  mode: StudyTimerMode,
  targetDurationSeconds: number,
  elapsedSeconds: number
): number {
  if (mode === 'stopwatch' || targetDurationSeconds <= 0) return 0;
  return Math.max(0, targetDurationSeconds - elapsedSeconds);
}

export function computeBreakRemainingSeconds(
  pomodoroState: PomodoroRuntimeState,
  nowMs: number
): number {
  if (pomodoroState.phase === 'idle') return 0;
  if (pomodoroState.breakStatus === 'running' && pomodoroState.breakEndsAtMs !== null) {
    return Math.max(0, Math.ceil((pomodoroState.breakEndsAtMs - nowMs) / 1000));
  }
  return Math.max(0, pomodoroState.breakRemainingSeconds);
}

export function formatDurationClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return [
    String(hours).padStart(2, '0'),
    String(minutes).padStart(2, '0'),
    String(seconds).padStart(2, '0'),
  ].join(':');
}

export function formatCountdownClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return [
      String(hours).padStart(2, '0'),
      String(minutes).padStart(2, '0'),
      String(seconds).padStart(2, '0'),
    ].join(':');
  }
  return [String(minutes).padStart(2, '0'), String(seconds).padStart(2, '0')].join(':');
}

export function useStudySession(
  token: string,
  enabled = true,
  onNotify?: (type: 'success' | 'error', message: string) => void
) {
  const [session, setSession] = useState<StudySessionRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState<StudySessionAction | null>(null);
  const [error, setError] = useState('');
  const [pauseNotice, setPauseNotice] = useState('');
  const [lastTransitionSeq, setLastTransitionSeq] = useState(0);

  // Additive timer modes & preferences state
  const [timerPrefs, setTimerPrefs] = useState<StudyTimerPrefs>(() => loadTimerPrefs());
  const [pomodoroState, setPomodoroState] = useState<PomodoroRuntimeState>(() =>
    loadPomodoroState()
  );
  const [activeTarget, setActiveTarget] = useState<StoredActiveTarget | null>(() =>
    loadActiveTarget()
  );
  const [notificationPermission, setNotificationPermission] =
    useState<NotificationPermissionState>(() => getNotificationPermissionState());

  const actionLockRef = useRef(false);
  const sessionRef = useRef<StudySessionRecord | null>(null);
  const timerPrefsRef = useRef<StudyTimerPrefs>(timerPrefs);
  const pomodoroStateRef = useRef<PomodoroRuntimeState>(pomodoroState);
  const activeTargetRef = useRef<StoredActiveTarget | null>(activeTarget);
  const completionDraftRef = useRef<CompletionDraft>({ focus_score: null, note: '' });
  const autoCompletedSessionIdRef = useRef<string | null>(null);
  const breakNotifiedEndsAtRef = useRef<number | null>(null);
  const lastActivityAtRef = useRef<number>(Date.now());
  const lastTickAtRef = useRef<number>(Date.now());
  const autoPausingRef = useRef(false);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    timerPrefsRef.current = timerPrefs;
    saveTimerPrefs(timerPrefs);
  }, [timerPrefs]);

  useEffect(() => {
    pomodoroStateRef.current = pomodoroState;
    savePomodoroState(pomodoroState);
  }, [pomodoroState]);

  useEffect(() => {
    activeTargetRef.current = activeTarget;
    saveActiveTarget(activeTarget);
  }, [activeTarget]);

  const setCompletionDraft = useCallback((draft: CompletionDraft) => {
    completionDraftRef.current = draft;
  }, []);

  const requestNotificationPermission = useCallback(async (): Promise<NotificationPermissionState> => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') {
      setNotificationPermission('unsupported');
      return 'unsupported';
    }
    if (Notification.permission !== 'default') {
      setNotificationPermission(Notification.permission);
      return Notification.permission;
    }
    try {
      const result = await Notification.requestPermission();
      setNotificationPermission(result);
      return result;
    } catch {
      const current = Notification.permission;
      setNotificationPermission(current);
      return current;
    }
  }, []);

  const updateTimerPrefs = useCallback((patch: Partial<StudyTimerPrefs>) => {
    setTimerPrefs((prev) => {
      const nextCountdownMinutes = clampInt(
        patch.countdownMinutes ?? prev.countdownMinutes,
        prev.countdownMinutes,
        0,
        360
      );
      let nextCountdownSeconds = clampInt(
        patch.countdownSeconds ?? prev.countdownSeconds,
        prev.countdownSeconds,
        0,
        59
      );
      if (nextCountdownMinutes === 0 && nextCountdownSeconds < 10) {
        nextCountdownSeconds = 10;
      }
      return {
        mode: patch.mode ? sanitizeTimerMode(patch.mode) : prev.mode,
        countdownMinutes: nextCountdownMinutes,
        countdownSeconds: nextCountdownSeconds,
        pomodoroFocusMinutes: clampInt(
          patch.pomodoroFocusMinutes ?? prev.pomodoroFocusMinutes,
          prev.pomodoroFocusMinutes,
          1,
          180
        ),
        pomodoroShortBreakMinutes: clampInt(
          patch.pomodoroShortBreakMinutes ?? prev.pomodoroShortBreakMinutes,
          prev.pomodoroShortBreakMinutes,
          1,
          60
        ),
        pomodoroLongBreakMinutes: clampInt(
          patch.pomodoroLongBreakMinutes ?? prev.pomodoroLongBreakMinutes,
          prev.pomodoroLongBreakMinutes,
          1,
          90
        ),
        pomodoroLongBreakInterval: clampInt(
          patch.pomodoroLongBreakInterval ?? prev.pomodoroLongBreakInterval,
          prev.pomodoroLongBreakInterval,
          2,
          10
        ),
        soundEnabled:
          typeof patch.soundEnabled === 'boolean' ? patch.soundEnabled : prev.soundEnabled,
      };
    });
  }, []);

  const setTimerMode = useCallback(
    (nextMode: StudyTimerMode) => {
      if (sessionRef.current) {
        onNotify?.('error', '当前有进行中的计时会话，请先结束或放弃后再切换模式。');
        return;
      }
      updateTimerPrefs({ mode: nextMode });
      if (nextMode !== 'pomodoro') {
        setPomodoroState((prev) =>
          prev.phase !== 'idle' || prev.breakFinishedNotice
            ? {
                ...prev,
                phase: 'idle',
                breakStatus: 'idle',
                breakEndsAtMs: null,
                breakRemainingSeconds: 0,
                breakFinishedNotice: false,
              }
            : prev
        );
      }
    },
    [onNotify, updateTimerPrefs]
  );

  const testTimerAlert = useCallback(() => {
    getOrCreateAudioContext();
    if (timerPrefsRef.current.soundEnabled) {
      playTimerChime('focus_done');
    }
    if (getNotificationPermissionState() === 'default') {
      void requestNotificationPermission().then((perm) => {
        if (perm === 'granted') {
          sendBrowserNotification('提醒测试成功', '计时结束时将播放提示音并推送桌面通知。');
        }
      });
    } else if (getNotificationPermissionState() === 'granted') {
      sendBrowserNotification('提醒测试成功', '计时结束时将播放提示音并推送桌面通知。');
    }
    onNotify?.(
      'success',
      timerPrefsRef.current.soundEnabled ? '已播放提示音测试。' : '当前已关闭提示音开关。'
    );
  }, [onNotify, requestNotificationPermission]);

  const refreshActiveSession = useCallback(async () => {
    if (!token || !enabled) {
      setSession(null);
      return null;
    }
    setLoading(true);
    try {
      const res = await fetchActiveStudySession(token);
      const nextSession = res.session || null;
      emitClockTick(Date.now());
      setSession(nextSession);
      if (nextSession) {
        const stored = loadActiveTarget();
        if (stored && stored.sessionId === nextSession.id) {
          setActiveTarget(stored);
        } else {
          setActiveTarget(null);
        }
      } else {
        setActiveTarget(null);
      }
      return nextSession;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '恢复当前学习计时失败';
      setError(msg);
      return null;
    } finally {
      setLoading(false);
    }
  }, [token, enabled]);

  useEffect(() => {
    if (!token || !enabled) {
      setSession(null);
      setError('');
      setPauseNotice('');
      return;
    }
    void refreshActiveSession();
  }, [token, enabled, refreshActiveSession]);

  const pauseSession = useCallback(
    async (autoReason?: string): Promise<StudySessionActionResult> => {
      const current = sessionRef.current;
      if (!token || !current) return { ok: false, error: '当前没有活动中的计时会话。' };
      if (current.status !== 'running') {
        return { ok: false, error: '当前会话并非运行中状态。' };
      }
      if (actionLockRef.current) {
        return { ok: false, error: '正在同步计时状态，请勿重复点击。' };
      }

      actionLockRef.current = true;
      setActionBusy('pause');
      setError('');
      try {
        const res = await transitionStudySession(token, current.id, { action: 'pause' });
        emitClockTick(Date.now());
        setSession(res.session);
        setLastTransitionSeq((n) => n + 1);
        if (autoReason) {
          setPauseNotice(autoReason);
          onNotify?.('success', autoReason);
        } else {
          setPauseNotice('');
          onNotify?.('success', '已暂停计时，暂停期间不计入有效学习时长。');
        }
        return { ok: true, session: res.session };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '暂停计时失败，请检查网络后重试。';
        setError(msg);
        onNotify?.('error', msg);
        return { ok: false, error: msg };
      } finally {
        actionLockRef.current = false;
        setActionBusy(null);
      }
    },
    [token, onNotify]
  );

  // Track user interactions for long-idle auto-pause guard (stopwatch only)
  useEffect(() => {
    if (!enabled || session?.status !== 'running') return;
    lastActivityAtRef.current = Date.now();
    lastTickAtRef.current = Date.now();

    let lastRecorded = 0;
    const bumpActivity = () => {
      const now = Date.now();
      if (now - lastRecorded > 3000) {
        lastRecorded = now;
        lastActivityAtRef.current = now;
      }
    };

    const events: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'touchstart',
      'scroll',
    ];
    for (const evt of events) {
      window.addEventListener(evt, bumpActivity, { passive: true });
    }
    return () => {
      for (const evt of events) {
        window.removeEventListener(evt, bumpActivity);
      }
    };
  }, [enabled, session?.id, session?.status]);

  // Pomodoro break countdown ticker (purely local, never creates study sessions)
  useEffect(() => {
    if (pomodoroState.phase === 'idle' || pomodoroState.breakStatus !== 'running') {
      return;
    }

    const syncBreak = () => {
      const current = pomodoroStateRef.current;
      if (
        current.phase === 'idle' ||
        current.breakStatus !== 'running' ||
        current.breakEndsAtMs === null
      ) {
        return;
      }
      const now = Date.now();
      const rem = Math.max(0, Math.ceil((current.breakEndsAtMs - now) / 1000));
      if (rem <= 0) {
        if (breakNotifiedEndsAtRef.current === current.breakEndsAtMs) return;
        breakNotifiedEndsAtRef.current = current.breakEndsAtMs;

        const prefs = timerPrefsRef.current;
        const breakLabel = current.phase === 'long_break' ? '长休' : '短休';
        const nextRound = current.completedCount + 1;

        emitClockTick(now);
        setPomodoroState((prev) => ({
          ...prev,
          phase: 'idle',
          breakStatus: 'idle',
          breakEndsAtMs: null,
          breakRemainingSeconds: 0,
          breakFinishedNotice: true,
        }));

        if (prefs.soundEnabled) {
          playTimerChime('break_done');
        }
        sendBrowserNotification(
          `${breakLabel}结束，准备开始下一轮`,
          `点击“开始第 ${nextRound} 个番茄”继续专注学习。`
        );
        onNotify?.('success', `${breakLabel}已结束，准备开始第 ${nextRound} 个番茄吧！`);
        return;
      }

      emitClockTick(now);
    };

    syncBreak();
    const interval = window.setInterval(syncBreak, 1000);
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        syncBreak();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [pomodoroState.phase, pomodoroState.breakStatus, onNotify]);

  const startSession = useCallback(
    async (input: StartStudySessionInput): Promise<StudySessionActionResult> => {
      if (!token) return { ok: false, error: '登录态已失效，请重新登录。' };
      if (actionLockRef.current) {
        return { ok: false, error: '正在发起计时，请勿连续点击。' };
      }

      const currentPrefs = timerPrefsRef.current;
      // Warm up audio context & non-blockingly ask notification permission on user gesture
      if (currentPrefs.mode === 'countdown' || currentPrefs.mode === 'pomodoro') {
        getOrCreateAudioContext();
        if (getNotificationPermissionState() === 'default') {
          void requestNotificationPermission();
        }
      }

      actionLockRef.current = true;
      setActionBusy('start');
      setError('');
      setPauseNotice('');
      try {
        const res = await startStudySession(token, input);
        const now = Date.now();
        lastActivityAtRef.current = now;
        lastTickAtRef.current = now;
        autoCompletedSessionIdRef.current = null;
        completionDraftRef.current = { focus_score: null, note: '' };

        let nextTarget: StoredActiveTarget | null = null;
        if (currentPrefs.mode === 'countdown') {
          const totalSec = Math.max(
            10,
            currentPrefs.countdownMinutes * 60 + currentPrefs.countdownSeconds
          );
          nextTarget = {
            sessionId: res.session.id,
            mode: 'countdown',
            targetSeconds: totalSec,
          };
        } else if (currentPrefs.mode === 'pomodoro') {
          const totalSec = Math.max(60, currentPrefs.pomodoroFocusMinutes * 60);
          nextTarget = {
            sessionId: res.session.id,
            mode: 'pomodoro',
            targetSeconds: totalSec,
          };
          const todayStr = getChinaTodayDateString();
          setPomodoroState((prev) => ({
            ...prev,
            date: todayStr,
            completedCount: prev.date === todayStr ? prev.completedCount : 0,
            phase: 'idle',
            breakStatus: 'idle',
            breakEndsAtMs: null,
            breakRemainingSeconds: 0,
            breakFinishedNotice: false,
            lastContext: {
              task_id: input.task_id ?? null,
              subject: res.session.subject,
              activity_type: res.session.activity_type,
              title: res.session.title || input.title || '',
            },
          }));
        }

        emitClockTick(now);
        setActiveTarget(nextTarget);
        setSession(res.session);
        setLastTransitionSeq((n) => n + 1);
        const modeText =
          currentPrefs.mode === 'countdown'
            ? '倒计时'
            : currentPrefs.mode === 'pomodoro'
            ? '番茄钟专注'
            : '专注计时';
        onNotify?.('success', `已开始「${res.session.subject}」${modeText}。`);
        return { ok: true, session: res.session };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '开启学习计时失败，请稍后重试。';
        setError(msg);
        onNotify?.('error', msg);
        if (msg.includes('当前已有正在运行或暂停中的专注计时会话')) {
          await refreshActiveSession();
        }
        return { ok: false, error: msg };
      } finally {
        actionLockRef.current = false;
        setActionBusy(null);
      }
    },
    [token, refreshActiveSession, onNotify, requestNotificationPermission]
  );

  const resumeSession = useCallback(async (): Promise<StudySessionActionResult> => {
    const current = sessionRef.current;
    if (!token || !current) return { ok: false, error: '当前没有可恢复的计时会话。' };
    if (current.status !== 'paused') {
      return { ok: false, error: '仅暂停中的会话可继续计时。' };
    }
    if (actionLockRef.current) {
      return { ok: false, error: '正在同步计时状态，请勿重复点击。' };
    }

    actionLockRef.current = true;
    setActionBusy('resume');
    setError('');
    try {
      const res = await transitionStudySession(token, current.id, { action: 'resume' });
      const now = Date.now();
      lastActivityAtRef.current = now;
      lastTickAtRef.current = now;
      emitClockTick(now);
      setSession(res.session);
      setPauseNotice('');
      setLastTransitionSeq((n) => n + 1);
      onNotify?.('success', '已恢复专注计时。');
      return { ok: true, session: res.session };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '继续计时失败，请检查网络后重试。';
      setError(msg);
      onNotify?.('error', msg);
      return { ok: false, error: msg };
    } finally {
      actionLockRef.current = false;
      setActionBusy(null);
    }
  }, [token, onNotify]);

  const completeSessionInternal = useCallback(
    async (
      opts?: { focus_score?: number | null; note?: string | null },
      suppressSuccessToast = false
    ): Promise<StudySessionActionResult> => {
      const current = sessionRef.current;
      if (!token || !current) return { ok: false, error: '当前没有可结束的计时会话。' };
      if (actionLockRef.current) {
        return { ok: false, error: '正在保存学习记录，请勿重复点击。' };
      }

      actionLockRef.current = true;
      setActionBusy('complete');
      setError('');
      try {
        const res = await transitionStudySession(token, current.id, {
          action: 'complete',
          focus_score: opts?.focus_score ?? null,
          note: opts?.note ?? null,
        });
        const mins = Math.round((Number(res.session?.accumulated_seconds) || 0) / 60);
        setSession(null);
        setActiveTarget(null);
        completionDraftRef.current = { focus_score: null, note: '' };
        setPauseNotice('');
        setLastTransitionSeq((n) => n + 1);
        if (!suppressSuccessToast) {
          onNotify?.('success', `本次学习已结束并保存（有效时长 ${mins} 分钟）。`);
        }
        return { ok: true, session: res.session };
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : '结束并保存计时失败，请重试（当前计时状态已保留）。';
        setError(msg);
        onNotify?.('error', msg);
        return { ok: false, error: msg };
      } finally {
        actionLockRef.current = false;
        setActionBusy(null);
      }
    },
    [token, onNotify]
  );

  const completeSession = useCallback(
    (opts?: { focus_score?: number | null; note?: string | null }) =>
      completeSessionInternal(opts, false),
    [completeSessionInternal]
  );

  const abortSession = useCallback(async (): Promise<StudySessionActionResult> => {
    const current = sessionRef.current;
    if (!token || !current) return { ok: false, error: '当前没有活动中的计时会话。' };
    if (actionLockRef.current) {
      return { ok: false, error: '正在处理计时状态，请勿重复点击。' };
    }

    actionLockRef.current = true;
    setActionBusy('abort');
    setError('');
    try {
      const res = await transitionStudySession(token, current.id, { action: 'abort' });
      setSession(null);
      setActiveTarget(null);
      completionDraftRef.current = { focus_score: null, note: '' };
      setPauseNotice('');
      setLastTransitionSeq((n) => n + 1);
      onNotify?.('success', '已中止当前计时会话（已按实际已过时长记为已中止）。');
      return { ok: true, session: res.session };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '中止计时失败，请检查网络后重试。';
      setError(msg);
      onNotify?.('error', msg);
      return { ok: false, error: msg };
    } finally {
      actionLockRef.current = false;
      setActionBusy(null);
    }
  }, [token, onNotify]);

  const pauseBreak = useCallback(() => {
    const now = Date.now();
    emitClockTick(now);
    setPomodoroState((prev) => {
      if (prev.phase === 'idle' || prev.breakStatus !== 'running' || prev.breakEndsAtMs === null) {
        return prev;
      }
      const rem = Math.max(0, Math.ceil((prev.breakEndsAtMs - now) / 1000));
      return {
        ...prev,
        breakStatus: 'paused',
        breakEndsAtMs: null,
        breakRemainingSeconds: rem,
      };
    });
  }, []);

  const resumeBreak = useCallback(() => {
    const now = Date.now();
    emitClockTick(now);
    setPomodoroState((prev) => {
      if (prev.phase === 'idle' || prev.breakStatus !== 'paused') return prev;
      const rem = Math.max(1, prev.breakRemainingSeconds);
      return {
        ...prev,
        breakStatus: 'running',
        breakEndsAtMs: now + rem * 1000,
      };
    });
  }, []);

  const skipBreak = useCallback(() => {
    setPomodoroState((prev) => ({
      ...prev,
      phase: 'idle',
      breakStatus: 'idle',
      breakEndsAtMs: null,
      breakRemainingSeconds: 0,
      breakFinishedNotice: false,
    }));
    onNotify?.('success', '已跳过休息，随时可开始下一轮番茄专注。');
  }, [onNotify]);

  const resetPomodoroCycle = useCallback(() => {
    setPomodoroState(createDefaultPomodoroState(getChinaTodayDateString()));
    onNotify?.('success', '已重置今日番茄钟轮次。');
  }, [onNotify]);

  const dismissBreakFinishedNotice = useCallback(() => {
    setPomodoroState((prev) =>
      prev.breakFinishedNotice ? { ...prev, breakFinishedNotice: false } : prev
    );
  }, []);

  const elapsedSeconds = computeElapsedSeconds(session, getClockNowMs());

  const activeSessionMode: StudyTimerMode = useMemo(() => {
    if (session && activeTarget && activeTarget.sessionId === session.id) {
      return activeTarget.mode;
    }
    return session ? 'stopwatch' : timerPrefs.mode;
  }, [session, activeTarget, timerPrefs.mode]);

  const targetDurationSeconds = useMemo(() => {
    if (session && activeTarget && activeTarget.sessionId === session.id) {
      return activeTarget.targetSeconds;
    }
    if (timerPrefs.mode === 'countdown') {
      return Math.max(10, timerPrefs.countdownMinutes * 60 + timerPrefs.countdownSeconds);
    }
    if (timerPrefs.mode === 'pomodoro') {
      return Math.max(60, timerPrefs.pomodoroFocusMinutes * 60);
    }
    return 0;
  }, [session, activeTarget, timerPrefs]);

  const remainingSeconds = useMemo(
    () => computeRemainingSeconds(activeSessionMode, targetDurationSeconds, elapsedSeconds),
    [activeSessionMode, targetDurationSeconds, elapsedSeconds]
  );

  // Auto-complete countdown / pomodoro focus session when reaching 00:00
  const checkAutoComplete = useCallback(
    (now: number): boolean => {
      if (!enabled) return false;
      const currentSession = sessionRef.current;
      const currentTarget = activeTargetRef.current;
      if (!currentSession || currentSession.status !== 'running') return false;
      if (!currentTarget || currentTarget.sessionId !== currentSession.id) return false;
      if (currentTarget.mode === 'stopwatch' || currentTarget.targetSeconds <= 0) return false;

      const currentElapsed = computeElapsedSeconds(currentSession, now);
      if (currentElapsed < currentTarget.targetSeconds) return false;
      if (autoCompletedSessionIdRef.current === currentSession.id) return false;
      if (actionLockRef.current) return false;

      autoCompletedSessionIdRef.current = currentSession.id;
      const finishedMode = currentTarget.mode;
      const subjectName = currentSession.subject;
      const draft = completionDraftRef.current;
      const prefs = timerPrefsRef.current;

      if (finishedMode === 'pomodoro') {
        const todayStr = getChinaTodayDateString();
        const baseCompletedCount =
          pomodoroStateRef.current.date === todayStr
            ? pomodoroStateRef.current.completedCount
            : 0;
        const nextCount = baseCompletedCount + 1;
        const isLongBreak = nextCount % prefs.pomodoroLongBreakInterval === 0;
        const nextBreakPhase: PomodoroBreakPhase = isLongBreak ? 'long_break' : 'short_break';
        const nextBreakMinutes = isLongBreak
          ? prefs.pomodoroLongBreakMinutes
          : prefs.pomodoroShortBreakMinutes;
        const nextBreakSec = nextBreakMinutes * 60;
        const breakLabel = isLongBreak ? '长休' : '短休';
        const finalNote = draft.note.trim() || `番茄钟专注完成（第 ${nextCount} 轮）`;

        void completeSessionInternal(
          {
            focus_score: draft.focus_score,
            note: finalNote,
          },
          true
        ).then((res) => {
          if (!res.ok) return;
          const mins = Math.round((Number(res.session?.accumulated_seconds) || 0) / 60);
          if (prefs.soundEnabled) {
            playTimerChime('focus_done');
          }
          sendBrowserNotification(
            `第 ${nextCount} 个番茄专注完成！`,
            `「${subjectName}」已保存 ${mins} 分钟，自动进入${breakLabel} ${nextBreakMinutes} 分钟。`
          );
          const breakStartNow = Date.now();
          const completedDateStr = getChinaTodayDateString();
          emitClockTick(breakStartNow);
          setPomodoroState((prev) => ({
            ...prev,
            date: completedDateStr,
            completedCount: (prev.date === completedDateStr ? prev.completedCount : 0) + 1,
            phase: nextBreakPhase,
            breakStatus: 'running',
            breakDurationSeconds: nextBreakSec,
            breakRemainingSeconds: nextBreakSec,
            breakEndsAtMs: breakStartNow + nextBreakSec * 1000,
            breakFinishedNotice: false,
          }));
          onNotify?.(
            'success',
            `第 ${nextCount} 个番茄完成（已保存 ${mins} 分钟），已自动开始${breakLabel} ${nextBreakMinutes} 分钟。`
          );
        });
      } else {
        const finalNote = draft.note.trim() || '倒计时专注完成';
        void completeSessionInternal(
          {
            focus_score: draft.focus_score,
            note: finalNote,
          },
          true
        ).then((res) => {
          if (!res.ok) return;
          const mins = Math.round((Number(res.session?.accumulated_seconds) || 0) / 60);
          if (prefs.soundEnabled) {
            playTimerChime('focus_done');
          }
          sendBrowserNotification(
            '倒计时专注完成！',
            `「${subjectName}」学习记录已自动保存（有效时长 ${mins} 分钟）。`
          );
          onNotify?.('success', `倒计时结束，已自动保存「${subjectName}」${mins} 分钟专注记录。`);
        });
      }

      return true;
    },
    [enabled, completeSessionInternal, onNotify]
  );

  // 1s clock broadcast + browser sleep / prolonged idle detection + countdown/pomodoro auto-complete
  useEffect(() => {
    if (!enabled || session?.status !== 'running') return;

    const initialNow = Date.now();
    emitClockTick(initialNow);
    if (checkAutoComplete(initialNow)) return;

    const triggerGuardPause = (reason: string) => {
      if (autoPausingRef.current || actionLockRef.current) return;
      autoPausingRef.current = true;
      void pauseSession(reason).finally(() => {
        autoPausingRef.current = false;
      });
    };

    const isStopwatchMode =
      !activeTargetRef.current ||
      activeTargetRef.current.sessionId !== session.id ||
      activeTargetRef.current.mode === 'stopwatch';

    const timer = window.setInterval(() => {
      const now = Date.now();
      const tickGap = now - lastTickAtRef.current;
      lastTickAtRef.current = now;

      if (tickGap > SUSPEND_GAP_MS) {
        triggerGuardPause(
          '检测到设备休眠或浏览器挂起，已自动暂停本次计时（挂起时段不直接计入有效时长）。'
        );
        return;
      }

      if (isStopwatchMode && now - lastActivityAtRef.current > IDLE_AUTO_PAUSE_MS) {
        triggerGuardPause(
          '检测到超过 30 分钟未操作，已自动暂停本次计时，回来后点击“继续计时”即可恢复。'
        );
        return;
      }

      emitClockTick(now);
      checkAutoComplete(now);
    }, 1000);

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      const tickGap = now - lastTickAtRef.current;
      if (tickGap > SUSPEND_GAP_MS) {
        triggerGuardPause(
          '检测到切出或浏览器挂起超过 90 秒，已自动暂停本次计时，请核对后继续。'
        );
      } else if (isStopwatchMode && now - lastActivityAtRef.current > IDLE_AUTO_PAUSE_MS) {
        triggerGuardPause(
          '检测到离开页面超过 30 分钟无操作，已自动暂停本次计时。'
        );
      } else {
        lastTickAtRef.current = now;
        emitClockTick(now);
        checkAutoComplete(now);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [enabled, session?.id, session?.status, activeTarget, pauseSession, checkAutoComplete]);

  return {
    session,
    loading,
    actionBusy,
    error,
    pauseNotice,
    elapsedSeconds,
    lastTransitionSeq,
    startSession,
    pauseSession,
    resumeSession,
    completeSession,
    abortSession,
    refreshActiveSession,
    clearError: () => setError(''),
    clearPauseNotice: () => setPauseNotice(''),
    // Additive timer mode / pomodoro / alert API
    timerPrefs,
    activeSessionMode,
    targetDurationSeconds,
    remainingSeconds,
    pomodoroState,
    notificationPermission,
    setTimerMode,
    updateTimerPrefs,
    setCompletionDraft,
    requestNotificationPermission,
    testTimerAlert,
    pauseBreak,
    resumeBreak,
    skipBreak,
    resetPomodoroCycle,
    dismissBreakFinishedNotice,
  };
}
