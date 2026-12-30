/**
 * Stepwise SRS Phase 2C — PWA 离线翻卡与增量幂等同步底座
 *
 * 架构约定（拍板口径 D5）：
 * 1. 零外部依赖：原生 IndexedDB，建 3 个 ObjectStore（cached_queue / pending_reviews / meta），
 *    所有键均以 userId 为前缀严格多账号隔离；
 * 2. 离线只覆盖「今日翻卡复习 + 离线评分（复用 src/lib/srsScheduler.ts scheduleCard）+ 联网幂等补传」；
 *    建卡 / 编辑 / AI 提炼保持在线操作；
 * 3. 若浏览器禁用 IndexedDB（如隐私模式/老旧 WebView），降级到 localStorage（仅存 pending_reviews，限 100 条）。
 */

import type { KnowledgeCard, PublicConfig, SrsQueueCounts, SrsRating } from '../types';
import { estimateCardRetention, scheduleCard, ymdCst } from './srsScheduler';
import type { SrsBatchReviewResponse, SubmitSrsReviewParam } from './srsApi';

export const SRS_OFFLINE_EVENT = 'stepwise:srs-offline-changed';

const DB_NAME = 'stepwise_srs_offline_v1';
const DB_VERSION = 1;
const STORE_CACHED_QUEUE = 'cached_queue';
const STORE_PENDING_REVIEWS = 'pending_reviews';
const STORE_META = 'meta';

const LS_PENDING_PREFIX = 'stepwise_srs_pending_reviews_v1_';
const LS_AUTH_HINT_KEY = 'stepwise_offline_auth_hint_v1';
const LS_PUBLIC_CONFIG_KEY = 'stepwise_offline_public_config_v1';
const MAX_LS_PENDING_ITEMS = 100;
const SYNC_BATCH_SIZE = 50;

export interface CachedQueueRow {
  key: string; // `${userId}::${card.id}`
  userId: string;
  card: KnowledgeCard;
  cachedAt: string;
}

export interface PendingOfflineReview {
  key: string; // `${userId}::${client_review_id}`
  userId: string;
  card_id: string;
  rating: SrsRating;
  duration_ms: number;
  client_review_id: string;
  reviewed_at: string;
}

export interface OfflineMetaRow {
  userId: string;
  lastSyncedAt: string;
  cachedAt: string;
  counts?: SrsQueueCounts;
}

export interface OfflineAuthHint {
  userId: string;
  email: string;
  savedAt: string;
}

// =============================================================================
// 纯函数：离线评分推进、离线队列筛选、服务端结果合并（可独立单测）
// =============================================================================

export function applyOfflineReviewToCard(
  card: KnowledgeCard,
  rating: SrsRating,
  now: Date = new Date(),
  leechThreshold?: number
): KnowledgeCard {
  const scheduled = scheduleCard(card, rating, now, { leechThreshold });
  const updated: KnowledgeCard = {
    ...card,
    srs_state: scheduled.next.srs_state,
    learning_step: scheduled.next.learning_step,
    ease_factor: scheduled.next.ease_factor,
    interval_days: scheduled.next.interval_days,
    reps: scheduled.next.reps,
    lapses: scheduled.next.lapses,
    is_leech: scheduled.next.is_leech,
    due_date: scheduled.next.due_date,
    due_at: scheduled.next.due_at,
    last_reviewed_at: scheduled.next.last_reviewed_at,
    updated_at: scheduled.next.last_reviewed_at,
  };
  updated.estimated_retention = estimateCardRetention(updated, now);
  return updated;
}

function isCachedCardDueNow(card: KnowledgeCard, todayCst: string, nowMs: number): boolean {
  if (card.card_status !== 'active') return false;
  if (card.srs_state === 'new') return false;
  const dueAtMs = Date.parse(card.due_at);
  if (card.srs_state === 'learning' || card.srs_state === 'relearning') {
    return Number.isFinite(dueAtMs) ? dueAtMs <= nowMs : card.due_date <= todayCst;
  }
  return card.due_date <= todayCst || (Number.isFinite(dueAtMs) && dueAtMs <= nowMs);
}

/**
 * 基于本地缓存卡片构造离线可复习队列（与服务端 srsRoutes.ts 判定口径保持一致）
 */
export function buildOfflineQueueFromCachedCards(
  cachedCards: KnowledgeCard[],
  options?: {
    subject?: string;
    mixMode?: 'due' | 'new' | 'mix';
    now?: Date;
    reviewedTodayBase?: number;
    newIntroducedTodayBase?: number;
  }
): {
  cards: KnowledgeCard[];
  counts: SrsQueueCounts;
} {
  const now = options?.now ?? new Date();
  const nowMs = now.getTime();
  const todayCst = ymdCst(now);
  const subjectFilter = options?.subject && options.subject !== '全部' ? options.subject : '';
  const mixMode = options?.mixMode ?? 'mix';

  const scoped = cachedCards.filter(
    (c) => c.card_status === 'active' && (!subjectFilter || c.subject === subjectFilter)
  );

  const learningDue: KnowledgeCard[] = [];
  const reviewDue: KnowledgeCard[] = [];
  const newCards: KnowledgeCard[] = [];
  let overdueReviewCount = 0;

  for (const card of scoped) {
    if (card.srs_state === 'new') {
      newCards.push(card);
    } else if (isCachedCardDueNow(card, todayCst, nowMs)) {
      if (card.srs_state === 'learning' || card.srs_state === 'relearning') {
        learningDue.push(card);
      } else {
        reviewDue.push(card);
        if (card.due_date < todayCst) {
          overdueReviewCount += 1;
        }
      }
    }
  }

  const cmpDue = (a: KnowledgeCard, b: KnowledgeCard) =>
    Date.parse(a.due_at) - Date.parse(b.due_at) || a.created_at.localeCompare(b.created_at);
  learningDue.sort(cmpDue);
  reviewDue.sort(cmpDue);
  newCards.sort((a, b) => a.created_at.localeCompare(b.created_at));

  let queue: KnowledgeCard[];
  if (mixMode === 'due') {
    queue = [...learningDue, ...reviewDue];
  } else if (mixMode === 'new') {
    queue = [...newCards];
  } else {
    queue = [...learningDue, ...reviewDue, ...newCards];
  }

  const withRetention = queue.map((c) => ({
    ...c,
    estimated_retention: estimateCardRetention(c, now),
  }));

  return {
    cards: withRetention,
    counts: {
      due_learning: learningDue.length,
      overdue_review: overdueReviewCount,
      due_review: reviewDue.length,
      due_new: newCards.length,
      total_in_queue: withRetention.length,
      total_overdue: overdueReviewCount,
      reviewed_today: options?.reviewedTodayBase ?? 0,
      new_introduced_today: options?.newIntroducedTodayBase ?? 0,
    },
  };
}

/**
 * 同步完成后，用服务端返回的最新卡行覆盖本地缓存（服务端为最终真源）
 */
export function mergeServerSyncResultsIntoCache(
  cachedCards: KnowledgeCard[],
  serverUpdatedCards: KnowledgeCard[]
): KnowledgeCard[] {
  if (serverUpdatedCards.length === 0) return cachedCards;
  const map = new Map<string, KnowledgeCard>(cachedCards.map((c) => [c.id, c]));
  for (const updated of serverUpdatedCards) {
    map.set(updated.id, updated);
  }
  return Array.from(map.values());
}

/** 将待补传复习记录按 50 条/批切分（对齐 POST /api/srs/reviews 上限） */
export function chunkPendingReviews<T>(items: T[], batchSize = SYNC_BATCH_SIZE): T[][] {
  const safeSize = Math.max(1, Math.min(SYNC_BATCH_SIZE, Math.trunc(batchSize)));
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    out.push(items.slice(i, i + safeSize));
  }
  return out;
}

// =============================================================================
// 离线启动辅助（不含任何密钥/Token，仅缓存公开配置与用户非敏感 ID/邮箱提示）
// =============================================================================

export function saveOfflineAuthHint(userId: string, email: string): void {
  if (!userId || typeof localStorage === 'undefined') return;
  try {
    const payload: OfflineAuthHint = {
      userId,
      email: email || '',
      savedAt: new Date().toISOString(),
    };
    localStorage.setItem(LS_AUTH_HINT_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota errors
  }
}

export function loadOfflineAuthHint(): OfflineAuthHint | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LS_AUTH_HINT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OfflineAuthHint>;
    if (parsed && typeof parsed.userId === 'string' && parsed.userId.trim()) {
      return {
        userId: parsed.userId.trim(),
        email: typeof parsed.email === 'string' ? parsed.email : '',
        savedAt: typeof parsed.savedAt === 'string' ? parsed.savedAt : '',
      };
    }
  } catch {
    // Ignore
  }
  return null;
}

export function clearOfflineAuthHint(): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(LS_AUTH_HINT_KEY);
  } catch {
    // Ignore
  }
}

export function saveOfflinePublicConfig(cfg: PublicConfig): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(LS_PUBLIC_CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore
  }
}

export function loadOfflinePublicConfig(): PublicConfig | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LS_PUBLIC_CONFIG_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as PublicConfig;
  } catch {
    return null;
  }
}

// =============================================================================
// 原生 IndexedDB 封装 + localStorage 降级实现
// =============================================================================

let cachedDbPromise: Promise<IDBDatabase | null> | null = null;

function dispatchOfflineChanged(userId: string): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(SRS_OFFLINE_EVENT, { detail: { userId } }));
}

function openOfflineDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (cachedDbPromise) return cachedDbPromise;

  cachedDbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_CACHED_QUEUE)) {
          const store = db.createObjectStore(STORE_CACHED_QUEUE, { keyPath: 'key' });
          store.createIndex('by_userId', 'userId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_PENDING_REVIEWS)) {
          const store = db.createObjectStore(STORE_PENDING_REVIEWS, { keyPath: 'key' });
          store.createIndex('by_userId', 'userId', { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: 'userId' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        cachedDbPromise = null;
        resolve(null);
      };
    } catch {
      cachedDbPromise = null;
      resolve(null);
    }
  });
  return cachedDbPromise;
}

function readLsPendingReviews(userId: string): PendingOfflineReview[] {
  if (!userId || typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(`${LS_PENDING_PREFIX}${userId}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as PendingOfflineReview[]) : [];
  } catch {
    return [];
  }
}

function writeLsPendingReviews(userId: string, items: PendingOfflineReview[]): void {
  if (!userId || typeof localStorage === 'undefined') return;
  try {
    const trimmed = items.slice(-MAX_LS_PENDING_ITEMS);
    if (trimmed.length === 0) {
      localStorage.removeItem(`${LS_PENDING_PREFIX}${userId}`);
    } else {
      localStorage.setItem(`${LS_PENDING_PREFIX}${userId}`, JSON.stringify(trimmed));
    }
  } catch {
    // Ignore storage quota issues
  }
}

function idbGetAllByUser<T>(
  db: IDBDatabase,
  storeName: string,
  userId: string
): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const index = store.index('by_userId');
    const req = index.getAll(IDBKeyRange.only(userId));
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

/** 在线拉取队列成功后写入 IndexedDB 缓存（按 userId 隔离） */
export async function cacheSrsQueueSnapshot(
  userId: string,
  cards: KnowledgeCard[],
  counts?: SrsQueueCounts
): Promise<void> {
  if (!userId) return;
  const db = await openOfflineDb();
  if (!db) return;

  const nowIso = new Date().toISOString();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_CACHED_QUEUE, STORE_META], 'readwrite');
    const qStore = tx.objectStore(STORE_CACHED_QUEUE);
    const mStore = tx.objectStore(STORE_META);

    for (const card of cards) {
      const row: CachedQueueRow = {
        key: `${userId}::${card.id}`,
        userId,
        card,
        cachedAt: nowIso,
      };
      qStore.put(row);
    }

    const metaRow: OfflineMetaRow = {
      userId,
      lastSyncedAt: nowIso,
      cachedAt: nowIso,
      counts,
    };
    mStore.put(metaRow);

    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }).catch(() => {});
}

/** 读取本地缓存队列与统计（用于离线启动或断网降级翻卡） */
export async function loadOfflineSrsQueue(
  userId: string,
  options?: { subject?: string; mixMode?: 'due' | 'new' | 'mix' }
): Promise<{
  cards: KnowledgeCard[];
  counts: SrsQueueCounts;
  cachedAt: string | null;
  totalCached: number;
}> {
  const emptyCounts: SrsQueueCounts = {
    due_learning: 0,
    overdue_review: 0,
    due_review: 0,
    due_new: 0,
    total_in_queue: 0,
    total_overdue: 0,
    reviewed_today: 0,
    new_introduced_today: 0,
  };
  if (!userId) {
    return { cards: [], counts: emptyCounts, cachedAt: null, totalCached: 0 };
  }

  const db = await openOfflineDb();
  if (!db) {
    return { cards: [], counts: emptyCounts, cachedAt: null, totalCached: 0 };
  }

  try {
    const [rows, meta] = await Promise.all([
      idbGetAllByUser<CachedQueueRow>(db, STORE_CACHED_QUEUE, userId),
      new Promise<OfflineMetaRow | null>((resolve) => {
        const tx = db.transaction(STORE_META, 'readonly');
        const req = tx.objectStore(STORE_META).get(userId);
        req.onsuccess = () => resolve((req.result as OfflineMetaRow) || null);
        req.onerror = () => resolve(null);
      }),
    ]);

    const cards = rows.map((r) => r.card);
    const built = buildOfflineQueueFromCachedCards(cards, {
      subject: options?.subject,
      mixMode: options?.mixMode,
      reviewedTodayBase: meta?.counts?.reviewed_today ?? 0,
      newIntroducedTodayBase: meta?.counts?.new_introduced_today ?? 0,
    });

    return {
      cards: built.cards,
      counts: built.counts,
      cachedAt: meta?.cachedAt ?? null,
      totalCached: cards.length,
    };
  } catch {
    return { cards: [], counts: emptyCounts, cachedAt: null, totalCached: 0 };
  }
}

/** 离线提交单条翻卡评分：用共享 scheduleCard() 本地推进卡片并入 pending_reviews 队列 */
export async function recordOfflineSrsReview(
  userId: string,
  card: KnowledgeCard,
  input: {
    rating: SrsRating;
    durationMs: number;
    clientReviewId: string;
    reviewedAt?: string;
    leechThreshold?: number;
  }
): Promise<{ updatedCard: KnowledgeCard; storage: 'indexeddb' | 'localstorage' }> {
  const now = input.reviewedAt ? new Date(input.reviewedAt) : new Date();
  const reviewedAtIso = Number.isNaN(now.getTime()) ? new Date().toISOString() : now.toISOString();
  const updatedCard = applyOfflineReviewToCard(
    card,
    input.rating,
    new Date(reviewedAtIso),
    input.leechThreshold
  );

  const pendingItem: PendingOfflineReview = {
    key: `${userId}::${input.clientReviewId}`,
    userId,
    card_id: card.id,
    rating: input.rating,
    duration_ms: Math.min(600_000, Math.max(0, Math.round(input.durationMs))),
    client_review_id: input.clientReviewId,
    reviewed_at: reviewedAtIso,
  };

  const db = await openOfflineDb();
  if (db) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_CACHED_QUEUE, STORE_PENDING_REVIEWS], 'readwrite');
        tx.objectStore(STORE_CACHED_QUEUE).put({
          key: `${userId}::${card.id}`,
          userId,
          card: updatedCard,
          cachedAt: reviewedAtIso,
        } satisfies CachedQueueRow);
        tx.objectStore(STORE_PENDING_REVIEWS).put(pendingItem);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      dispatchOfflineChanged(userId);
      return { updatedCard, storage: 'indexeddb' };
    } catch {
      // Fall through to localStorage fallback
    }
  }

  // Fallback: localStorage (pending_reviews only, max 100 items)
  const existing = readLsPendingReviews(userId).filter(
    (item) => item.client_review_id !== input.clientReviewId
  );
  existing.push(pendingItem);
  writeLsPendingReviews(userId, existing);
  dispatchOfflineChanged(userId);
  return { updatedCard, storage: 'localstorage' };
}

export async function getPendingOfflineReviews(userId: string): Promise<PendingOfflineReview[]> {
  if (!userId) return [];
  const lsItems = readLsPendingReviews(userId);
  const db = await openOfflineDb();
  if (!db) {
    return lsItems.sort((a, b) => a.reviewed_at.localeCompare(b.reviewed_at));
  }
  try {
    const idbItems = await idbGetAllByUser<PendingOfflineReview>(
      db,
      STORE_PENDING_REVIEWS,
      userId
    );
    const map = new Map<string, PendingOfflineReview>();
    for (const item of [...idbItems, ...lsItems]) {
      map.set(item.client_review_id, item);
    }
    return Array.from(map.values()).sort((a, b) => a.reviewed_at.localeCompare(b.reviewed_at));
  } catch {
    return lsItems;
  }
}

export async function getPendingOfflineReviewCount(userId: string): Promise<number> {
  const list = await getPendingOfflineReviews(userId);
  return list.length;
}

async function removePendingReviewsByIds(userId: string, clientReviewIds: string[]): Promise<void> {
  if (!userId || clientReviewIds.length === 0) return;
  const idSet = new Set(clientReviewIds);

  // Clean localStorage fallback if any
  const lsItems = readLsPendingReviews(userId);
  if (lsItems.length > 0) {
    writeLsPendingReviews(
      userId,
      lsItems.filter((item) => !idSet.has(item.client_review_id))
    );
  }

  const db = await openOfflineDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(STORE_PENDING_REVIEWS, 'readwrite');
    const store = tx.objectStore(STORE_PENDING_REVIEWS);
    for (const cid of clientReviewIds) {
      store.delete(`${userId}::${cid}`);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
}

/**
 * 联网后按 50 条/批幂等补传离线翻卡记录，并用服务端最新卡行覆盖本地缓存
 */
export async function syncPendingOfflineReviews(
  userId: string,
  submitBatchFn: (items: SubmitSrsReviewParam[]) => Promise<SrsBatchReviewResponse>
): Promise<{
  synced: number;
  failed: number;
  remaining: number;
  updatedCards: KnowledgeCard[];
}> {
  if (!userId) return { synced: 0, failed: 0, remaining: 0, updatedCards: [] };

  const pending = await getPendingOfflineReviews(userId);
  if (pending.length === 0) {
    return { synced: 0, failed: 0, remaining: 0, updatedCards: [] };
  }

  const batches = chunkPendingReviews(pending, SYNC_BATCH_SIZE);
  const succeededCids: string[] = [];
  const serverUpdatedCards: KnowledgeCard[] = [];
  let failed = 0;

  for (const batch of batches) {
    try {
      const res = await submitBatchFn(
        batch.map((item) => ({
          card_id: item.card_id,
          rating: item.rating,
          duration_ms: item.duration_ms,
          client_review_id: item.client_review_id,
          reviewed_at: item.reviewed_at,
        }))
      );

      for (const itemRes of res.results || []) {
        if (itemRes.ok) {
          if (itemRes.client_review_id) succeededCids.push(itemRes.client_review_id);
          if (itemRes.card) serverUpdatedCards.push(itemRes.card);
        } else {
          // 404/已归档等不可重试错误不应永久阻塞队列，仅网络/服务端异常保留重试
          const errText = itemRes.error || '';
          if (errText.includes('未找到') || errText.includes('已归档')) {
            if (itemRes.client_review_id) succeededCids.push(itemRes.client_review_id);
          } else {
            failed += 1;
          }
        }
      }
    } catch {
      failed += batch.length;
      break;
    }
  }

  if (succeededCids.length > 0) {
    await removePendingReviewsByIds(userId, succeededCids);
  }

  if (serverUpdatedCards.length > 0) {
    const db = await openOfflineDb();
    if (db) {
      const nowIso = new Date().toISOString();
      await new Promise<void>((resolve) => {
        const tx = db.transaction([STORE_CACHED_QUEUE, STORE_META], 'readwrite');
        const qStore = tx.objectStore(STORE_CACHED_QUEUE);
        for (const card of serverUpdatedCards) {
          qStore.put({
            key: `${userId}::${card.id}`,
            userId,
            card,
            cachedAt: nowIso,
          } satisfies CachedQueueRow);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    }
  }

  const remaining = await getPendingOfflineReviewCount(userId);
  dispatchOfflineChanged(userId);

  return {
    synced: succeededCids.length,
    failed,
    remaining,
    updatedCards: serverUpdatedCards,
  };
}
