import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Clock3,
  Eye,
  Flame,
  HelpCircle,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Tag,
  WifiOff,
} from 'lucide-react';
import type {
  KnowledgeCard,
  KnowledgeCardType,
  SrsQueueCounts,
  SrsRating,
  SubjectConfig,
} from '../types';
import {
  fetchSrsQueue,
  isSrsSchemaMissingError,
  submitSrsReview,
  submitSrsReviewsBatch,
  type SrsQueueMixMode,
} from '../lib/srsApi';
import { logManualStudySession } from '../lib/studyApi';
import { computeSrsSessionLogMinutes, pickDominantSrsSubject } from '../lib/srsPhase3';
import {
  cacheSrsQueueSnapshot,
  getPendingOfflineReviewCount,
  loadOfflineSrsQueue,
  recordOfflineSrsReview,
  SRS_OFFLINE_EVENT,
  syncPendingOfflineReviews,
} from '../lib/srsOfflineStore';
import { formatIntervalLabel, previewAllRatings } from '../lib/srsScheduler';
import { getSubjectColorStyle } from '../lib/subjects';
import { MathText } from './MathText';

export interface KnowledgeReviewSessionProps {
  token: string;
  userId?: string;
  subjects: SubjectConfig[];
  srsReady: boolean;
  onNotify?: (type: 'success' | 'error', message: string) => void;
  onSchemaMissing?: () => void;
  onGoDeck?: () => void;
  onRecheckSrsReady?: () => Promise<void>;
}

const CARD_TYPE_LABELS: Record<KnowledgeCardType, string> = {
  qa: '问答',
  cloze: '填空',
  contrast: '对比',
  formula: '公式',
};

const MIX_MODE_OPTIONS: Array<{ value: SrsQueueMixMode; label: string }> = [
  { value: 'mix', label: '智能混合' },
  { value: 'due', label: '仅待复习' },
  { value: 'new', label: '仅新卡' },
];

function makeClientReviewId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `srs_${crypto.randomUUID()}`;
  }
  return `srs_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function formatDurationMs(totalMs: number): string {
  const sec = Math.max(0, Math.round(totalMs / 1000));
  if (sec < 60) return `${sec} 秒`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  return remSec > 0 ? `${min} 分 ${remSec} 秒` : `${min} 分钟`;
}

export const KnowledgeReviewSession: React.FC<KnowledgeReviewSessionProps> = ({
  token,
  userId,
  subjects,
  srsReady,
  onNotify,
  onSchemaMissing,
  onGoDeck,
  onRecheckSrsReady,
}) => {
  const enabledSubjectNames = useMemo(() => {
    const active = subjects.filter((s) => s.enabled);
    return (active.length > 0 ? active : subjects).map((s) => s.name);
  }, [subjects]);

  const subjectFilters = useMemo(
    () => ['全部', ...Array.from(new Set(enabledSubjectNames))],
    [enabledSubjectNames]
  );

  const [subjectFilter, setSubjectFilter] = useState<string>('全部');
  const [mixMode, setMixMode] = useState<SrsQueueMixMode>('mix');
  const [extraNew, setExtraNew] = useState<number>(0);

  const [loading, setLoading] = useState<boolean>(true);
  const [recheckingSchema, setRecheckingSchema] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string>('');
  const [queueCards, setQueueCards] = useState<KnowledgeCard[]>([]);
  const [counts, setCounts] = useState<SrsQueueCounts | null>(null);
  const [hasMoreNew, setHasMoreNew] = useState<boolean>(false);
  const [hasMoreReview, setHasMoreReview] = useState<boolean>(false);
  const [offlineMode, setOfflineMode] = useState<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [pendingOfflineCount, setPendingOfflineCount] = useState<number>(0);

  // 当前单张翻卡状态
  const [showAnswer, setShowAnswer] = useState<boolean>(false);
  const [showHint, setShowHint] = useState<boolean>(false);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string>('');
  const [lastFailedRating, setLastFailedRating] = useState<SrsRating | null>(null);
  const [previewTimestamp, setPreviewTimestamp] = useState<number>(() => Date.now());

  // 本轮练习统计
  const [sessionReviewed, setSessionReviewed] = useState<number>(0);
  const [sessionDurationMs, setSessionDurationMs] = useState<number>(0);
  const [sessionRatings, setSessionRatings] = useState<Record<SrsRating, number>>({
    again: 0,
    hard: 0,
    good: 0,
  });
  const [sessionSubjectCounts, setSessionSubjectCounts] = useState<Record<string, number>>({});
  const [loggingDuration, setLoggingDuration] = useState<boolean>(false);
  const [sessionDurationLogged, setSessionDurationLogged] = useState<boolean>(false);
  const [loggedMinutesSnapshot, setLoggedMinutesSnapshot] = useState<number>(0);
  const [pendingLeavePrompt, setPendingLeavePrompt] = useState<boolean>(false);

  // 单张卡片展示时间与幂等提交 ID（失败重试复用同一 clientReviewId）
  const cardShownAtRef = useRef<number>(Date.now());
  const pendingReviewIdRef = useRef<string>('');
  const logDurationLockRef = useRef<boolean>(false);

  const currentCard: KnowledgeCard | null = queueCards[0] ?? null;

  const loadQueue = useCallback(
    async (opts?: { resetSession?: boolean; extraNewOverride?: number }) => {
      const isOnlineNow = typeof navigator === 'undefined' ? true : navigator.onLine;
      const canUseOfflineCache = Boolean(userId);

      const loadFromOfflineCache = async () => {
        if (!userId) return false;
        const cached = await loadOfflineSrsQueue(userId, {
          subject: subjectFilter === '全部' ? undefined : subjectFilter,
          mixMode,
        });
        const pending = await getPendingOfflineReviewCount(userId);
        setPendingOfflineCount(pending);
        setOfflineMode(true);
        setQueueCards(cached.cards);
        setCounts(cached.counts);
        setHasMoreNew(false);
        setHasMoreReview(false);
        setShowAnswer(false);
        setShowHint(false);
        pendingReviewIdRef.current = '';
        cardShownAtRef.current = Date.now();
        setPreviewTimestamp(Date.now());
        if (opts?.resetSession) {
          setSessionReviewed(0);
          setSessionDurationMs(0);
          setSessionRatings({ again: 0, hard: 0, good: 0 });
          setSessionSubjectCounts({});
          setSessionDurationLogged(false);
          setLoggedMinutesSnapshot(0);
          setPendingLeavePrompt(false);
          logDurationLockRef.current = false;
        }
        return true;
      };

      if (!isOnlineNow || !token) {
        setLoading(true);
        setLoadError('');
        setSubmitError('');
        setLastFailedRating(null);
        try {
          if (canUseOfflineCache) {
            await loadFromOfflineCache();
          } else {
            setLoadError('当前处于离线状态且无本地缓存队列，请联网后重试。');
          }
        } finally {
          setLoading(false);
        }
        return;
      }

      if (!srsReady) {
        setLoading(false);
        return;
      }

      setLoading(true);
      setLoadError('');
      setSubmitError('');
      setLastFailedRating(null);
      try {
        // 若存在离线未补传记录，先幂等批量补传再拉取服务端最新队列
        if (userId) {
          const pendingBefore = await getPendingOfflineReviewCount(userId);
          if (pendingBefore > 0) {
            const syncRes = await syncPendingOfflineReviews(userId, (items) =>
              submitSrsReviewsBatch(token, items)
            );
            setPendingOfflineCount(syncRes.remaining);
          }
        }

        const res = await fetchSrsQueue(token, {
          subject: subjectFilter === '全部' ? undefined : subjectFilter,
          mixMode,
          extraNew: opts?.extraNewOverride ?? extraNew,
        });
        setOfflineMode(false);
        setQueueCards(res.cards || []);
        setCounts(res.counts);
        setHasMoreNew(Boolean(res.has_more_new));
        setHasMoreReview(Boolean(res.has_more_review));
        setShowAnswer(false);
        setShowHint(false);
        pendingReviewIdRef.current = '';
        cardShownAtRef.current = Date.now();
        setPreviewTimestamp(Date.now());
        if (opts?.resetSession) {
          setSessionReviewed(0);
          setSessionDurationMs(0);
          setSessionRatings({ again: 0, hard: 0, good: 0 });
          setSessionSubjectCounts({});
          setSessionDurationLogged(false);
          setLoggedMinutesSnapshot(0);
          setPendingLeavePrompt(false);
          logDurationLockRef.current = false;
        }
        if (userId) {
          void cacheSrsQueueSnapshot(userId, res.cards || [], res.counts);
          void getPendingOfflineReviewCount(userId).then(setPendingOfflineCount);
        }
      } catch (err) {
        if (isSrsSchemaMissingError(err)) {
          onSchemaMissing?.();
          return;
        }
        // 弱网/断网降级到本地缓存队列
        if (canUseOfflineCache && (typeof navigator !== 'undefined' && !navigator.onLine)) {
          await loadFromOfflineCache();
          return;
        }
        const msg = err instanceof Error ? err.message : '加载今日翻卡队列失败';
        setLoadError(msg);
      } finally {
        setLoading(false);
      }
    },
    [token, userId, srsReady, subjectFilter, mixMode, extraNew, onSchemaMissing]
  );

  useEffect(() => {
    void loadQueue({ resetSession: true });
  }, [loadQueue]);

  // 监听联网恢复与离线队列变更事件
  useEffect(() => {
    const onOfflineChange = () => {
      if (userId) void getPendingOfflineReviewCount(userId).then(setPendingOfflineCount);
    };
    const onOnline = () => {
      setOfflineMode(false);
      if (token && srsReady) {
        void loadQueue({ resetSession: false });
      }
    };
    const onOffline = () => {
      setOfflineMode(true);
    };
    window.addEventListener(SRS_OFFLINE_EVENT, onOfflineChange);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener(SRS_OFFLINE_EVENT, onOfflineChange);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [userId, token, srsReady, loadQueue]);

  // 切换到下一张卡片时重置展示计时、提示与幂等键
  useEffect(() => {
    if (!currentCard) return;
    cardShownAtRef.current = Date.now();
    pendingReviewIdRef.current = '';
    setPreviewTimestamp(Date.now());
  }, [currentCard?.id]);

  // 实时计算三档评分的下次复习间隔预览（前后端共用调度算法）
  const ratingPreviews = useMemo(() => {
    if (!currentCard) return null;
    const now = new Date(previewTimestamp);
    const previews = previewAllRatings(currentCard, now);
    return {
      again: formatIntervalLabel(previews.again.next, now),
      hard: formatIntervalLabel(previews.hard.next, now),
      good: formatIntervalLabel(previews.good.next, now),
    };
  }, [currentCard, previewTimestamp]);

  const handleRevealAnswer = useCallback(() => {
    setShowAnswer(true);
    setPreviewTimestamp(Date.now());
  }, []);

  const handleRate = useCallback(
    async (rating: SrsRating) => {
      if (!currentCard || submitting) return;
      setSubmitting(true);
      setSubmitError('');

      const durationMs = Math.min(600_000, Math.max(0, Date.now() - cardShownAtRef.current));
      if (!pendingReviewIdRef.current) {
        pendingReviewIdRef.current = makeClientReviewId();
      }
      const clientReviewId = pendingReviewIdRef.current;

      const isOfflineNow =
        offlineMode || !token || (typeof navigator !== 'undefined' && !navigator.onLine);

      const advanceLocalQueueUi = (
        prevState: KnowledgeCard['srs_state'],
        cardSubject: string
      ) => {
        setSessionReviewed((n) => n + 1);
        setSessionDurationMs((ms) => ms + durationMs);
        setSessionRatings((prev) => ({ ...prev, [rating]: prev[rating] + 1 }));
        if (cardSubject) {
          setSessionSubjectCounts((prev) => ({
            ...prev,
            [cardSubject]: (prev[cardSubject] || 0) + 1,
          }));
        }
        setQueueCards((prev) => prev.slice(1));
        setCounts((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            reviewed_today: prev.reviewed_today + 1,
            new_introduced_today:
              prevState === 'new' ? prev.new_introduced_today + 1 : prev.new_introduced_today,
            due_new: prevState === 'new' ? Math.max(0, prev.due_new - 1) : prev.due_new,
            due_learning:
              prevState === 'learning' || prevState === 'relearning'
                ? Math.max(0, prev.due_learning - 1)
                : prev.due_learning,
            due_review:
              prevState === 'review' ? Math.max(0, prev.due_review - 1) : prev.due_review,
            total_in_queue: Math.max(0, prev.total_in_queue - 1),
          };
        });
        setShowAnswer(false);
        setShowHint(false);
        setLastFailedRating(null);
        pendingReviewIdRef.current = '';
      };

      const recordLocallyOffline = async () => {
        if (!userId) return false;
        await recordOfflineSrsReview(userId, currentCard, {
          rating,
          durationMs,
          clientReviewId,
        });
        const pending = await getPendingOfflineReviewCount(userId);
        setPendingOfflineCount(pending);
        setOfflineMode(true);
        advanceLocalQueueUi(currentCard.srs_state, currentCard.subject);
        return true;
      };

      try {
        if (isOfflineNow && userId) {
          await recordLocallyOffline();
          return;
        }

        const res = await submitSrsReview(token, {
          cardId: currentCard.id,
          rating,
          durationMs,
          clientReviewId,
        });

        if (userId && res?.card) {
          void cacheSrsQueueSnapshot(userId, [res.card]);
        }
        advanceLocalQueueUi(currentCard.srs_state, currentCard.subject);
      } catch (err) {
        if (isSrsSchemaMissingError(err)) {
          onSchemaMissing?.();
          return;
        }
        // 网络中断时自动兜底转入离线本地暂存，避免卡住当前翻卡流
        const isNetworkErr =
          (typeof navigator !== 'undefined' && !navigator.onLine) ||
          (err instanceof Error && /failed to fetch|network|load failed/i.test(err.message));
        if (isNetworkErr && userId) {
          await recordLocallyOffline();
          onNotify?.('success', '当前网络断开，评分已暂存本地，联网后将自动补传');
          return;
        }
        const msg = err instanceof Error ? err.message : '提交评分失败，请重试';
        setSubmitError(msg);
        setLastFailedRating(rating);
        onNotify?.('error', msg);
      } finally {
        setSubmitting(false);
      }
    },
    [currentCard, submitting, offlineMode, token, userId, onNotify, onSchemaMissing]
  );

  // 键盘快捷键：空格显示答案，1/2/3 对应 忘了/模糊/记得
  useEffect(() => {
    if (!srsReady || loading || !currentCard) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'Space' && !showAnswer && !submitting) {
        e.preventDefault();
        handleRevealAnswer();
        return;
      }

      if (showAnswer && !submitting) {
        if (e.key === '1') {
          e.preventDefault();
          void handleRate('again');
        } else if (e.key === '2') {
          e.preventDefault();
          void handleRate('hard');
        } else if (e.key === '3') {
          e.preventDefault();
          void handleRate('good');
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [srsReady, loading, currentCard, showAnswer, submitting, handleRevealAnswer, handleRate]);

  const handleRecheck = async () => {
    setRecheckingSchema(true);
    try {
      if (onRecheckSrsReady) {
        await onRecheckSrsReady();
      } else {
        const res = await fetch('/api/public-config?fresh=1', {
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (res.ok) {
          const data = (await res.json()) as { srsReady?: boolean };
          if (data.srsReady) {
            onNotify?.('success', 'SRS 数据表已就绪，请刷新页面进入复习。');
          } else {
            onNotify?.('error', 'SRS 数据表仍未检测到，请确认已在 Supabase 执行迁移脚本。');
          }
        }
      }
    } catch (err) {
      onNotify?.('error', err instanceof Error ? err.message : '重新检测 SRS 状态失败');
    } finally {
      setRecheckingSchema(false);
    }
  };

  const handleLoadExtraNew = () => {
    const nextExtra = Math.min(50, extraNew + 10);
    setExtraNew(nextExtra);
    void loadQueue({ resetSession: false, extraNewOverride: nextExtra });
  };

  const dominantSubject = useMemo(
    () =>
      pickDominantSrsSubject(
        sessionSubjectCounts,
        subjectFilter !== '全部' ? subjectFilter : enabledSubjectNames[0] || '综合备考'
      ),
    [sessionSubjectCounts, subjectFilter, enabledSubjectNames]
  );

  const sessionLogMinutes = useMemo(
    () => computeSrsSessionLogMinutes(sessionDurationMs),
    [sessionDurationMs]
  );

  const canLogDurationMidSession =
    Boolean(currentCard) &&
    sessionReviewed > 0 &&
    sessionDurationMs >= 60_000 &&
    !sessionDurationLogged;

  const handleLogSessionDuration = useCallback(async (): Promise<boolean> => {
    if (
      logDurationLockRef.current ||
      sessionDurationLogged ||
      loggingDuration ||
      sessionReviewed <= 0
    ) {
      return false;
    }
    if (offlineMode || !token) {
      onNotify?.('error', '当前处于离线状态，暂不支持写入学习时长，请联网后重试。');
      return false;
    }

    logDurationLockRef.current = true;
    setLoggingDuration(true);
    try {
      const minutes = computeSrsSessionLogMinutes(sessionDurationMs);
      const res = await logManualStudySession(token, {
        subject: dominantSubject,
        activity_type: 'review',
        title: '知识点 SRS 翻卡复习',
        duration_minutes: minutes,
        note: `本轮翻卡 ${sessionReviewed} 张（记得 ${sessionRatings.good} / 模糊 ${sessionRatings.hard} / 忘了 ${sessionRatings.again}）`,
      });
      setSessionDurationLogged(true);
      setLoggedMinutesSnapshot(minutes);
      setPendingLeavePrompt(false);
      onNotify?.(
        'success',
        res.duplicatePrevented
          ? `已避免重复提交，保留最近一条 ${minutes} 分钟翻卡复习记录。`
          : `已将本轮 ${minutes} 分钟（${dominantSubject}）计入今日复盘学习时长！`
      );
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '计入今日学习时长失败，请重试';
      onNotify?.('error', msg);
      return false;
    } finally {
      logDurationLockRef.current = false;
      setLoggingDuration(false);
    }
  }, [
    sessionDurationLogged,
    loggingDuration,
    sessionReviewed,
    offlineMode,
    token,
    sessionDurationMs,
    dominantSubject,
    sessionRatings,
    onNotify,
  ]);

  const handleRequestGoDeck = () => {
    if (!onGoDeck) return;
    if (
      sessionReviewed > 0 &&
      sessionDurationMs >= 60_000 &&
      !sessionDurationLogged &&
      !offlineMode &&
      Boolean(token)
    ) {
      setPendingLeavePrompt(true);
      return;
    }
    onGoDeck();
  };

  // SRS 数据表未初始化提示卡（离线模式下使用本地缓存直接放行）
  if (!srsReady && !offlineMode) {
    return (
      <section className="academic-card rounded-2xl p-6 space-y-4 max-w-2xl mx-auto">
        <div className="flex items-start gap-3">
          <AlertCircle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1.5">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              SRS 数据表未就绪
            </h2>
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              知识点间隔重复记忆卡依赖独立表结构，请前往 Supabase Dashboard → SQL Editor 执行迁移脚本{' '}
              <code className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] font-mono text-[11px]">
                20261225_srs_phase1.sql
              </code>{' '}
              后，点击下方按钮重新检测。
            </p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={recheckingSchema}
            onClick={() => void handleRecheck()}
            className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors"
          >
            {recheckingSchema ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <RefreshCw className="w-3.5 h-3.5" />
            )}
            重新检测
          </button>
        </div>
      </section>
    );
  }

  const remainingCount = queueCards.length;
  const totalRoundCount = sessionReviewed + remainingCount;
  const progressPct =
    totalRoundCount > 0 ? Math.min(100, Math.round((sessionReviewed / totalRoundCount) * 100)) : 0;

  return (
    <div className="space-y-5">
      {offlineMode && (
        <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
          <span className="inline-flex items-center gap-2 font-medium">
            <WifiOff className="w-4 h-4 shrink-0" />
            离线翻卡模式：当前使用本地缓存队列与共享 SM-2 算法推进，联网后将自动幂等补传（待同步 {pendingOfflineCount} 条）
          </span>
        </div>
      )}
      {/* 顶部筛选栏 + 今日进度统计 */}
      <section className="academic-card rounded-2xl p-4 sm:px-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* 科目筛选 */}
          <div className="flex items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-x-auto max-w-full">
            {subjectFilters.map((subj) => (
              <button
                key={subj}
                type="button"
                onClick={() => {
                  setSubjectFilter(subj);
                  setExtraNew(0);
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all whitespace-nowrap ${
                  subjectFilter === subj
                    ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {subj}
              </button>
            ))}
          </div>

          {/* 队列模式 + 刷新 */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 p-1 bg-[var(--bg-subtle)] border border-[var(--border-subtle)] rounded-xl">
              {MIX_MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setMixMode(opt.value)}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-lg transition-all whitespace-nowrap ${
                    mixMode === opt.value
                      ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs font-semibold'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={loading}
              onClick={() => void loadQueue({ resetSession: false })}
              title="刷新今日复习队列"
              className="min-h-[34px] px-2.5 py-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">刷新</span>
            </button>
          </div>
        </div>

        {/* 今日队列计数与剩余进度条 */}
        <div className="pt-2.5 border-t border-[var(--border-subtle)] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-medium tabular-nums">
                待复习 <strong>{counts?.due_review ?? 0}</strong>
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-300 font-medium tabular-nums">
                学习中 <strong>{counts?.due_learning ?? 0}</strong>
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium tabular-nums">
                新卡 <strong>{counts?.due_new ?? 0}</strong>
              </span>
              <span className="text-[var(--text-muted)] tabular-nums">
                今日已复习 <strong className="text-[var(--text-primary)]">{counts?.reviewed_today ?? 0}</strong> 次
              </span>
            </div>

            <div className="text-xs font-medium text-[var(--text-secondary)] tabular-nums">
              今天还剩 <strong className="text-[var(--text-primary)] font-mono">{remainingCount}</strong> 张
            </div>
          </div>

          <div className="h-1.5 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
            <div
              className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
              style={{ width: `${totalRoundCount > 0 ? Math.max(sessionReviewed > 0 ? 4 : 0, progressPct) : 0}%` }}
            />
          </div>
        </div>
      </section>

      {/* 离开前 / 累计 ≥ 60 秒学习时长一键计入提示条（不逐卡写入 study_sessions） */}
      {(canLogDurationMidSession || pendingLeavePrompt) && (
        <section className="academic-card rounded-2xl px-4 py-3 border-[var(--accent)]/35 bg-[var(--accent-soft)]/30 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 text-xs">
          <div className="flex items-center gap-2 min-w-0 text-[var(--text-primary)]">
            <Clock3 className="w-4 h-4 text-[var(--accent-text)] shrink-0" />
            <span>
              {pendingLeavePrompt
                ? `本轮已累计翻卡 ${sessionLogMinutes} 分钟（${sessionReviewed} 张 · 主导科目 ${dominantSubject}），离开前是否计入今日复盘学习时长？`
                : `本轮已累计翻卡 ${sessionLogMinutes} 分钟（${sessionReviewed} 张 · ${dominantSubject}），结束或离开时可一键计入今日复盘学习时长。`}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={loggingDuration || sessionDurationLogged || offlineMode}
              onClick={async () => {
                const ok = await handleLogSessionDuration();
                if (ok && pendingLeavePrompt && onGoDeck) {
                  onGoDeck();
                }
              }}
              className="min-h-[34px] px-3 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
            >
              {loggingDuration ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Clock3 className="w-3.5 h-3.5" />
              )}
              {pendingLeavePrompt
                ? `计入 ${sessionLogMinutes} 分钟并离开`
                : `将本轮 ${sessionLogMinutes} 分钟计入今日复盘学习时长`}
            </button>
            {pendingLeavePrompt && onGoDeck && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setPendingLeavePrompt(false);
                    onGoDeck();
                  }}
                  className="min-h-[34px] px-2.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] whitespace-nowrap"
                >
                  直接离开
                </button>
                <button
                  type="button"
                  onClick={() => setPendingLeavePrompt(false)}
                  className="min-h-[34px] px-2 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)] whitespace-nowrap"
                >
                  取消
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {/* 主体：加载态 / 错误态 / 完成态 / 空态 / 翻卡态 */}
      {loading ? (
        <section className="academic-card rounded-2xl p-12 flex flex-col items-center justify-center gap-3 text-xs text-[var(--text-muted)]">
          <Loader2 className="w-6 h-6 animate-spin text-[var(--accent)]" />
          <span>正在加载今日知识点翻卡队列...</span>
        </section>
      ) : loadError ? (
        <section className="academic-card rounded-2xl p-8 text-center space-y-4 max-w-xl mx-auto">
          <div className="w-11 h-11 rounded-2xl bg-red-500/10 text-red-600 dark:text-red-400 mx-auto flex items-center justify-center">
            <AlertCircle className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">队列加载失败</h3>
            <p className="text-xs text-red-600 dark:text-red-400">{loadError}</p>
          </div>
          <button
            type="button"
            onClick={() => void loadQueue({ resetSession: false })}
            className="min-h-[38px] px-4 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            重新加载
          </button>
        </section>
      ) : !currentCard && sessionReviewed > 0 ? (
        /* 一轮完成总结页 */
        <section className="academic-card rounded-2xl p-8 sm:p-10 text-center space-y-6 max-w-2xl mx-auto">
          <div className="w-14 h-14 rounded-2xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 mx-auto flex items-center justify-center">
            <CheckCircle2 className="w-7 h-7" />
          </div>
          <div className="space-y-1.5">
            <h3 className="text-lg font-semibold text-[var(--text-primary)]">
              本轮知识点记忆已完成！
            </h3>
            <p className="text-xs text-[var(--text-secondary)]">
              坚持每日间隔复习，长期记忆留存率将显著提升。
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-left">
            <div className="p-3.5 rounded-xl academic-subtle space-y-1">
              <div className="text-[11px] text-[var(--text-muted)]">本轮已复习</div>
              <div className="text-lg font-bold font-mono tabular-nums text-[var(--text-primary)]">
                {sessionReviewed} <span className="text-xs font-normal text-[var(--text-muted)]">张</span>
              </div>
            </div>
            <div className="p-3.5 rounded-xl academic-subtle space-y-1">
              <div className="text-[11px] text-[var(--text-muted)]">今日累计</div>
              <div className="text-lg font-bold font-mono tabular-nums text-[var(--text-primary)]">
                {counts?.reviewed_today ?? sessionReviewed}{' '}
                <span className="text-xs font-normal text-[var(--text-muted)]">次</span>
              </div>
            </div>
            <div className="p-3.5 rounded-xl academic-subtle space-y-1">
              <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-1">
                <Clock3 className="w-3 h-3" />
                本轮用时
              </div>
              <div className="text-base font-bold font-mono tabular-nums text-[var(--text-primary)]">
                {formatDurationMs(sessionDurationMs)}
              </div>
            </div>
            <div className="p-3.5 rounded-xl academic-subtle space-y-1">
              <div className="text-[11px] text-[var(--text-muted)]">本轮三档分布</div>
              <div className="text-xs font-mono tabular-nums flex items-center gap-2 pt-0.5">
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
                  记 {sessionRatings.good}
                </span>
                <span className="text-amber-600 dark:text-amber-400 font-semibold">
                  糊 {sessionRatings.hard}
                </span>
                <span className="text-rose-600 dark:text-rose-400 font-semibold">
                  忘 {sessionRatings.again}
                </span>
              </div>
            </div>
          </div>

          {/* 一键将本轮翻卡时长计入今日复盘学习时长（整轮一次性补录，防重复提交） */}
          <div className="p-4 rounded-xl academic-subtle border border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-left">
            <div className="space-y-0.5 min-w-0">
              <div className="text-xs font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                <Clock3 className="w-3.5 h-3.5 text-[var(--accent-text)] shrink-0" />
                同步本轮翻卡至今日复盘学习时长
              </div>
              <p className="text-[11px] text-[var(--text-secondary)] tabular-nums">
                主导科目：{dominantSubject} · 类型：复盘/回忆 · 折算 {sessionLogMinutes} 分钟
                {offlineMode ? '（离线模式暂不可补录）' : ''}
              </p>
            </div>
            {sessionDurationLogged ? (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 text-xs font-semibold whitespace-nowrap shrink-0">
                <CheckCircle2 className="w-3.5 h-3.5" />
                已计入今日时长（{loggedMinutesSnapshot || sessionLogMinutes} 分钟）
              </span>
            ) : (
              <button
                type="button"
                disabled={loggingDuration || offlineMode || !token}
                onClick={() => void handleLogSessionDuration()}
                className="min-h-[38px] px-4 py-1.5 rounded-xl border border-[var(--accent)]/45 bg-[var(--accent-soft)] hover:bg-[var(--accent)] hover:text-white text-[var(--accent-text)] text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors disabled:opacity-50 shrink-0"
              >
                {loggingDuration ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Clock3 className="w-3.5 h-3.5" />
                )}
                将本轮 {sessionLogMinutes} 分钟计入今日复盘学习时长
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => void loadQueue({ resetSession: true })}
              className="min-h-[40px] px-4 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors shadow-xs"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              再来一轮
            </button>
            {hasMoreNew && (
              <button
                type="button"
                onClick={handleLoadExtraNew}
                className="min-h-[40px] px-4 py-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent-text)] hover:bg-[var(--accent)] hover:text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                加学 10 张新卡
              </button>
            )}
            {onGoDeck && (
              <button
                type="button"
                onClick={handleRequestGoDeck}
                className="min-h-[40px] px-4 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors"
              >
                <Layers className="w-3.5 h-3.5" />
                去卡库
              </button>
            )}
          </div>
        </section>
      ) : !currentCard ? (
        /* 空队列状态 */
        <section className="academic-card rounded-2xl p-10 sm:p-14 text-center space-y-5 max-w-2xl mx-auto">
          <div className="w-12 h-12 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] mx-auto flex items-center justify-center">
            <Sparkles className="w-6 h-6" />
          </div>
          <div className="space-y-2 max-w-md mx-auto">
            <h3 className="text-base font-semibold text-[var(--text-primary)]">
              今日暂无待翻卡片
            </h3>
            <p className="text-xs text-[var(--text-secondary)] leading-[1.75]">
              今天没有到期的卡片，可以点「去卡库」加卡或调高每日新卡上限。
              {hasMoreReview ? '（当前已达到今日复习上限，可在卡库设置中调高限额。）' : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            {onGoDeck && (
              <button
                type="button"
                onClick={onGoDeck}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors shadow-xs"
              >
                <Layers className="w-3.5 h-3.5" />
                去卡库
              </button>
            )}
            {hasMoreNew && (
              <button
                type="button"
                onClick={handleLoadExtraNew}
                className="min-h-[40px] px-4 py-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent-text)] hover:bg-[var(--accent)] hover:text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                加学 10 张新卡
              </button>
            )}
            <button
              type="button"
              onClick={() => void loadQueue({ resetSession: false })}
              className="min-h-[40px] px-4 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] inline-flex items-center gap-1.5 transition-colors"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              刷新队列
            </button>
          </div>
        </section>
      ) : (
        /* 核心翻卡界面 */
        <section className="academic-card rounded-2xl p-5 sm:p-8 space-y-6 max-w-3xl mx-auto">
          {/* 卡片元信息徽标行 */}
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[var(--border-subtle)]">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`text-[11px] font-medium px-2 py-0.5 rounded-md border ${
                  getSubjectColorStyle(currentCard.subject, subjects).badge
                }`}
              >
                {currentCard.subject}
              </span>
              <span className="text-[var(--text-secondary)] font-medium inline-flex items-center gap-1">
                <BookOpen className="w-3 h-3 text-[var(--text-muted)]" />
                {currentCard.sub_module}
                {currentCard.chapter && currentCard.chapter !== '未分章节'
                  ? ` · ${currentCard.chapter}`
                  : ''}
              </span>
              <span className="px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--text-secondary)] text-[11px]">
                {CARD_TYPE_LABELS[currentCard.card_type] || '问答'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {currentCard.srs_state === 'new' && (
                <span className="px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[var(--accent-text)] font-semibold">
                  新卡
                </span>
              )}
              {(currentCard.srs_state === 'learning' ||
                currentCard.srs_state === 'relearning') && (
                <span className="px-2 py-0.5 rounded-md bg-amber-500/12 text-amber-700 dark:text-amber-300 font-semibold">
                  {currentCard.srs_state === 'relearning' ? '重学中' : '学习中'}
                </span>
              )}
              {currentCard.is_leech && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/25 font-semibold">
                  <Flame className="w-3 h-3" />
                  顽固卡
                </span>
              )}
              {typeof currentCard.estimated_retention === 'number' &&
                currentCard.estimated_retention > 0 && (
                  <span className="px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--text-muted)] font-mono tabular-nums">
                    记忆保持率 ~{Math.round(currentCard.estimated_retention * 100)}%
                  </span>
                )}
            </div>
          </div>

          {/* 卡片正面（题干） */}
          <div className="min-h-[140px] flex flex-col justify-center space-y-4">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              知识点回忆
            </div>
            <MathText
              content={currentCard.front}
              className="text-[15px] sm:text-base font-medium text-[var(--text-primary)]"
            />

            {/* 可选提示区 */}
            {currentCard.hint && !showAnswer && (
              <div className="pt-1">
                {showHint ? (
                  <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-800 dark:text-amber-200 space-y-1">
                    <div className="font-semibold flex items-center gap-1">
                      <HelpCircle className="w-3.5 h-3.5" />
                      记忆提示
                    </div>
                    <MathText content={currentCard.hint} className="text-xs" />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowHint(true)}
                    className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-text)] hover:underline"
                  >
                    <HelpCircle className="w-3.5 h-3.5" />
                    查看提示
                  </button>
                )}
              </div>
            )}

            {/* 标签列表 */}
            {currentCard.tags.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                <Tag className="w-3 h-3 text-[var(--text-muted)]" />
                {currentCard.tags.map((tag) => (
                  <span
                    key={tag}
                    className="px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* 答案区域与底部交互 */}
          {!showAnswer ? (
            <div className="pt-4 border-t border-[var(--border-subtle)] flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={handleRevealAnswer}
                className="w-full sm:w-auto sm:min-w-[240px] min-h-[46px] px-6 py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors shadow-xs"
              >
                <Eye className="w-4 h-4" />
                显示答案（空格）
              </button>
              <span className="text-[11px] text-[var(--text-muted)]">
                先在脑中主动回想关键定义、推导条件或易错点，再翻面核对
              </span>
            </div>
          ) : (
            <div className="space-y-5 pt-4 border-t border-[var(--border-subtle)]">
              <div className="p-4 sm:p-5 rounded-xl academic-subtle space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--accent-text)]">
                    参考答案与核心要点
                  </span>
                  {currentCard.reps > 0 && (
                    <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">
                      已复习 {currentCard.reps} 次 · 遗忘 {currentCard.lapses} 次
                    </span>
                  )}
                </div>
                <MathText
                  content={currentCard.back}
                  className="text-sm sm:text-[15px] text-[var(--text-primary)]"
                />
                {currentCard.hint && (
                  <div className="pt-2 border-t border-[var(--border-subtle)] text-xs text-[var(--text-secondary)]">
                    <span className="font-semibold text-[var(--text-muted)] mr-1.5">提示：</span>
                    {currentCard.hint}
                  </div>
                )}
              </div>

              {submitError && (
                <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-red-600 dark:text-red-400 flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    {submitError}
                  </span>
                  {lastFailedRating && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void handleRate(lastFailedRating)}
                      className="px-3 py-1 rounded-lg bg-[var(--bg-surface)] border border-red-500/35 font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    >
                      重试提交
                    </button>
                  )}
                </div>
              )}

              {/* 三档评分按钮：忘了 / 模糊 / 记得 */}
              <div className="space-y-2">
                <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleRate('again')}
                    className="min-h-[60px] px-3 py-2.5 rounded-xl border border-rose-500/35 bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 flex flex-col items-center justify-center gap-0.5 transition-colors disabled:opacity-50"
                  >
                    <span className="text-sm font-semibold inline-flex items-center gap-1.5">
                      忘了
                      <kbd className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-rose-500/15 text-[10px] font-mono">
                        1
                      </kbd>
                    </span>
                    <span className="text-[11px] opacity-85 font-mono tabular-nums">
                      {ratingPreviews?.again || '10分钟后'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleRate('hard')}
                    className="min-h-[60px] px-3 py-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-800 dark:text-amber-300 flex flex-col items-center justify-center gap-0.5 transition-colors disabled:opacity-50"
                  >
                    <span className="text-sm font-semibold inline-flex items-center gap-1.5">
                      模糊
                      <kbd className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-amber-500/15 text-[10px] font-mono">
                        2
                      </kbd>
                    </span>
                    <span className="text-[11px] opacity-85 font-mono tabular-nums">
                      {ratingPreviews?.hard || '12小时后'}
                    </span>
                  </button>

                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleRate('good')}
                    className="min-h-[60px] px-3 py-2.5 rounded-xl border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 flex flex-col items-center justify-center gap-0.5 transition-colors disabled:opacity-50"
                  >
                    <span className="text-sm font-semibold inline-flex items-center gap-1.5">
                      记得
                      <kbd className="hidden sm:inline-block px-1.5 py-0.5 rounded bg-emerald-500/15 text-[10px] font-mono">
                        3
                      </kbd>
                    </span>
                    <span className="text-[11px] opacity-85 font-mono tabular-nums">
                      {ratingPreviews?.good || '1天后'}
                    </span>
                  </button>
                </div>

                <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] px-0.5">
                  <span>键盘快捷：1 忘了 / 2 模糊 / 3 记得</span>
                  {submitting && (
                    <span className="inline-flex items-center gap-1 text-[var(--accent-text)]">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      正在保存复习记录...
                    </span>
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
};
