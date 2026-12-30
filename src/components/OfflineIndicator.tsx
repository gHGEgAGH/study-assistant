import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, CloudUpload, WifiOff } from 'lucide-react';
import { submitSrsReviewsBatch } from '../lib/srsApi';
import {
  getPendingOfflineReviewCount,
  SRS_OFFLINE_EVENT,
  syncPendingOfflineReviews,
} from '../lib/srsOfflineStore';

export interface OfflineIndicatorProps {
  userId?: string;
  token?: string;
  onSynced?: (syncedCount: number) => void;
}

export const OfflineIndicator: React.FC<OfflineIndicatorProps> = ({
  userId,
  token,
  onSynced,
}) => {
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncNotice, setSyncNotice] = useState('');
  const syncLockRef = useRef(false);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshPending = useCallback(async () => {
    if (!userId) {
      setPendingCount(0);
      return;
    }
    const count = await getPendingOfflineReviewCount(userId);
    setPendingCount(count);
  }, [userId]);

  const triggerSync = useCallback(async () => {
    if (!userId || !token || syncLockRef.current) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;

    const currentPending = await getPendingOfflineReviewCount(userId);
    setPendingCount(currentPending);
    if (currentPending === 0) return;

    syncLockRef.current = true;
    setSyncing(true);
    try {
      const res = await syncPendingOfflineReviews(userId, (items) =>
        submitSrsReviewsBatch(token, items)
      );
      setPendingCount(res.remaining);
      if (res.synced > 0) {
        setSyncNotice(`已自动补传 ${res.synced} 条离线翻卡记录`);
        onSynced?.(res.synced);
        if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = setTimeout(() => setSyncNotice(''), 4500);
      }
    } finally {
      setSyncing(false);
      syncLockRef.current = false;
    }
  }, [userId, token, onSynced]);

  useEffect(() => {
    void refreshPending();
    if (isOnline && userId && token) {
      void triggerSync();
    }
  }, [isOnline, userId, token, refreshPending, triggerSync]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      void triggerSync();
    };
    const handleOffline = () => {
      setIsOnline(false);
      void refreshPending();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && navigator.onLine) {
        void triggerSync();
      }
    };
    const handleStoreChange = () => {
      void refreshPending();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener(SRS_OFFLINE_EVENT, handleStoreChange);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener(SRS_OFFLINE_EVENT, handleStoreChange);
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    };
  }, [refreshPending, triggerSync]);

  if (!isOnline) {
    return (
      <div className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-4 left-4 z-50 no-print flex items-center gap-2 rounded-xl bg-amber-600 px-3.5 py-2 text-xs font-medium text-white shadow-lg">
        <WifiOff className="w-3.5 h-3.5 shrink-0" />
        <span>
          离线模式 · 可继续翻卡（待同步 {pendingCount} 条）
        </span>
      </div>
    );
  }

  if (syncing) {
    return (
      <div className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-4 left-4 z-50 no-print flex items-center gap-2 rounded-xl bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-lg">
        <CloudUpload className="w-3.5 h-3.5 shrink-0 animate-pulse" />
        <span>正在同步 {pendingCount} 条离线翻卡记录...</span>
      </div>
    );
  }

  if (syncNotice) {
    return (
      <div className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-4 left-4 z-50 no-print flex items-center gap-2 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-medium text-white shadow-lg">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>{syncNotice}</span>
      </div>
    );
  }

  if (pendingCount > 0) {
    return (
      <button
        type="button"
        onClick={() => void triggerSync()}
        className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-4 left-4 z-50 no-print flex items-center gap-2 rounded-xl bg-amber-600 hover:bg-amber-700 px-3.5 py-2 text-xs font-medium text-white shadow-lg transition-colors"
      >
        <CloudUpload className="w-3.5 h-3.5 shrink-0" />
        <span>有 {pendingCount} 条离线翻卡待同步 · 点击立即补传</span>
      </button>
    );
  }

  return null;
};
