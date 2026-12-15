import { useCallback, useEffect, useRef, useState } from 'react';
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

export type StudySessionAction = 'start' | 'pause' | 'resume' | 'complete' | 'abort';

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

function computeElapsedSeconds(session: StudySessionRecord | null, nowMs: number): number {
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
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [lastTransitionSeq, setLastTransitionSeq] = useState(0);

  const actionLockRef = useRef(false);
  const sessionRef = useRef<StudySessionRecord | null>(null);
  const lastActivityAtRef = useRef<number>(Date.now());
  const lastTickAtRef = useRef<number>(Date.now());
  const autoPausingRef = useRef(false);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const refreshActiveSession = useCallback(async () => {
    if (!token || !enabled) {
      setSession(null);
      return null;
    }
    setLoading(true);
    try {
      const res = await fetchActiveStudySession(token);
      setSession(res.session || null);
      setNowMs(Date.now());
      return res.session || null;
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
        setSession(res.session);
        setNowMs(Date.now());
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

  // Track user interactions for long-idle auto-pause guard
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

  // 1s display tick + browser sleep / prolonged idle detection
  useEffect(() => {
    if (!enabled || session?.status !== 'running') return;

    const triggerGuardPause = (reason: string) => {
      if (autoPausingRef.current || actionLockRef.current) return;
      autoPausingRef.current = true;
      void pauseSession(reason).finally(() => {
        autoPausingRef.current = false;
      });
    };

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

      if (now - lastActivityAtRef.current > IDLE_AUTO_PAUSE_MS) {
        triggerGuardPause(
          '检测到超过 30 分钟未操作，已自动暂停本次计时，回来后点击“继续计时”即可恢复。'
        );
        return;
      }

      setNowMs(now);
    }, 1000);

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      const tickGap = now - lastTickAtRef.current;
      if (tickGap > SUSPEND_GAP_MS) {
        triggerGuardPause(
          '检测到切出或浏览器挂起超过 90 秒，已自动暂停本次计时，请核对后继续。'
        );
      } else if (now - lastActivityAtRef.current > IDLE_AUTO_PAUSE_MS) {
        triggerGuardPause(
          '检测到离开页面超过 30 分钟无操作，已自动暂停本次计时。'
        );
      } else {
        lastTickAtRef.current = now;
        setNowMs(now);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [enabled, session?.id, session?.status, pauseSession]);

  const startSession = useCallback(
    async (input: StartStudySessionInput): Promise<StudySessionActionResult> => {
      if (!token) return { ok: false, error: '登录态已失效，请重新登录。' };
      if (actionLockRef.current) {
        return { ok: false, error: '正在发起计时，请勿连续点击。' };
      }

      actionLockRef.current = true;
      setActionBusy('start');
      setError('');
      setPauseNotice('');
      try {
        const res = await startStudySession(token, input);
        lastActivityAtRef.current = Date.now();
        lastTickAtRef.current = Date.now();
        setSession(res.session);
        setNowMs(Date.now());
        setLastTransitionSeq((n) => n + 1);
        onNotify?.('success', `已开始「${res.session.subject}」专注计时。`);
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
    [token, refreshActiveSession, onNotify]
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
      lastActivityAtRef.current = Date.now();
      lastTickAtRef.current = Date.now();
      setSession(res.session);
      setNowMs(Date.now());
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

  const completeSession = useCallback(
    async (opts?: { focus_score?: number | null; note?: string | null }): Promise<StudySessionActionResult> => {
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
        setPauseNotice('');
        setLastTransitionSeq((n) => n + 1);
        onNotify?.('success', `本次学习已结束并保存（有效时长 ${mins} 分钟）。`);
        return { ok: true, session: res.session };
      } catch (err) {
        const msg = err instanceof Error ? err.message : '结束并保存计时失败，请重试（当前计时状态已保留）。';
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
      setPauseNotice('');
      setLastTransitionSeq((n) => n + 1);
      onNotify?.('success', '已中止当前计时会话。');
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

  const elapsedSeconds = computeElapsedSeconds(session, nowMs);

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
  };
}
