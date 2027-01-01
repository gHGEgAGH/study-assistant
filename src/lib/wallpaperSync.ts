import {
  normalizeWallpaperConfig,
  type WallpaperConfig,
} from './wallpaper';

/** 壁纸云端同步状态 */
export type WallpaperSyncStatus = 'synced' | 'syncing' | 'local_only' | 'error';

/** 状态对应的中文展示文案 */
export const WALLPAPER_SYNC_STATUS_TEXT: Record<WallpaperSyncStatus, string> = {
  synced: '已同步到云端',
  syncing: '正在同步到云端…',
  local_only: '仅保存在本机（未登录）',
  error: '同步失败，点击重试',
};

/** PUT 失败自动重试间隔（毫秒）：共重试 2 次，依次间隔 2s、5s */
export const WALLPAPER_RETRY_DELAYS_MS = [2000, 5000] as const;

/** 仅调节滑块/开关等非图片参数时的防抖时间（毫秒） */
export const WALLPAPER_SLIDER_DEBOUNCE_MS = 800;

/** 服务端壁纸静态代理 URL 前缀 */
export const WALLPAPER_ASSET_URL_PREFIX = '/api/profile/wallpaper-asset/';

/** 获取壁纸同步状态的中文提示文案 */
export function getWallpaperSyncStatusLabel(status: WallpaperSyncStatus): string {
  return WALLPAPER_SYNC_STATUS_TEXT[status];
}

/** 判断 URL 是否为本地未上传的 data: base64 图片 */
export function isWallpaperDataUrl(url: string | null | undefined): boolean {
  return typeof url === 'string' && url.trim().startsWith('data:');
}

/** 判断 URL 是否为服务端已持久化的壁纸资产地址 */
export function isWallpaperAssetUrl(url: string | null | undefined): boolean {
  return typeof url === 'string' && url.trim().startsWith(WALLPAPER_ASSET_URL_PREFIX);
}

/** 判断当前配置是否仍包含需要上传图片的 data: URL */
export function needsWallpaperImageUpload(
  config:
    | Pick<WallpaperConfig, 'customDataUrl' | 'customPortraitUrl' | 'customLandscapeUrl'>
    | null
    | undefined
): boolean {
  return (
    isWallpaperDataUrl(config?.customDataUrl) ||
    isWallpaperDataUrl(config?.customPortraitUrl) ||
    isWallpaperDataUrl(config?.customLandscapeUrl)
  );
}

/** 判断配置是否启用了预设/自定义壁纸（或持有本地自定义壁纸数据） */
export function hasCustomOrPresetWallpaper(
  config: WallpaperConfig | null | undefined
): boolean {
  if (!config) return false;
  return config.mode !== 'none' || Boolean(config.customDataUrl.trim());
}

/** 比较两份归一化后的壁纸配置是否完全一致 */
export function areWallpaperConfigsEqual(
  a: WallpaperConfig,
  b: WallpaperConfig
): boolean {
  const na = normalizeWallpaperConfig(a);
  const nb = normalizeWallpaperConfig(b);
  return (
    na.mode === nb.mode &&
    na.presetId === nb.presetId &&
    na.customDataUrl === nb.customDataUrl &&
    na.customPortraitUrl === nb.customPortraitUrl &&
    na.customLandscapeUrl === nb.customLandscapeUrl &&
    na.wallpaperOpacity === nb.wallpaperOpacity &&
    na.overlayOpacity === nb.overlayOpacity &&
    na.cardOpacity === nb.cardOpacity &&
    na.blurPx === nb.blurPx &&
    na.fitMode === nb.fitMode &&
    na.highContrastCards === nb.highContrastCards
  );
}

/**
 * 纯函数判断壁纸图片本身是否发生变化：
 * - 当本地 data: URL 在上传成功后被服务端资产 URL 替换时，视为同一张图已同步，返回 false；
 * - 当滑块/透明度/模糊度等非图片参数变化、customDataUrl 不变时，返回 false；
 * - 当更换新图片（新的 data: URL / 新的资产 URL）或清空已有图片时，返回 true。
 */
export function hasWallpaperImageChanged(
  prev: WallpaperConfig | null | undefined,
  next: WallpaperConfig
): boolean {
  const fields = ['customDataUrl', 'customPortraitUrl', 'customLandscapeUrl'] as const;
  for (const field of fields) {
    const prevUrl = (prev?.[field] || '').trim();
    const nextUrl = (next[field] || '').trim();
    if (prevUrl === nextUrl) continue;
    // data: URL 经服务端保存后被替换为资产 URL，属于同一张图完成同步，不算图片变更
    if (isWallpaperDataUrl(prevUrl) && isWallpaperAssetUrl(nextUrl)) continue;
    return true;
  }
  return false;
}

/** 计算配置变更后触发云端 PUT 的防抖时间：图片/模式/预设变化立即上传，滑块微调防抖 800ms */
export function getWallpaperUploadDebounceMs(
  prev: WallpaperConfig | null | undefined,
  next: WallpaperConfig,
  immediate = false
): number {
  if (immediate || !prev) return 0;
  if (
    hasWallpaperImageChanged(prev, next) ||
    prev.mode !== next.mode ||
    prev.presetId !== next.presetId
  ) {
    return 0;
  }
  return WALLPAPER_SLIDER_DEBOUNCE_MS;
}

/** 自动重试决策结果 */
export interface WallpaperRetryDecision {
  shouldRetry: boolean;
  delayMs: number | null;
  nextStatus: WallpaperSyncStatus;
  nextAttempt: number;
}

/**
 * 根据累计失败次数决定是否安排下一次自动重试及状态：
 * - failedAttempts = 1（首次 PUT 失败）：等待 2s 后进行第 1 次重试，保持 syncing
 * - failedAttempts = 2（第 1 次重试失败）：等待 5s 后进行第 2 次重试，保持 syncing
 * - failedAttempts >= 3（2 次重试均失败）：停止自动重试，状态置为 error
 */
export function decideWallpaperRetry(
  failedAttempts: number,
  retryDelaysMs: readonly number[] = WALLPAPER_RETRY_DELAYS_MS
): WallpaperRetryDecision {
  const retryIndex = failedAttempts - 1;
  if (retryIndex >= 0 && retryIndex < retryDelaysMs.length) {
    return {
      shouldRetry: true,
      delayMs: retryDelaysMs[retryIndex],
      nextStatus: 'syncing',
      nextAttempt: failedAttempts + 1,
    };
  }
  return {
    shouldRetry: false,
    delayMs: null,
    nextStatus: 'error',
    nextAttempt: failedAttempts,
  };
}

/** 壁纸同步状态机事件 */
export type WallpaperSyncEvent =
  | { type: 'AUTH_CHANGED'; authenticated: boolean }
  | { type: 'LOCAL_CHANGE'; authenticated: boolean }
  | { type: 'SYNC_START'; authenticated: boolean }
  | { type: 'SYNC_SUCCESS' }
  | { type: 'SYNC_ATTEMPT_FAILED'; authenticated: boolean; failedAttempts: number }
  | { type: 'PULL_FAILED'; authenticated: boolean };

/** 壁纸同步状态机纯函数跃迁 */
export function transitionWallpaperSyncStatus(
  _current: WallpaperSyncStatus,
  event: WallpaperSyncEvent
): WallpaperSyncStatus {
  switch (event.type) {
    case 'AUTH_CHANGED':
      return event.authenticated ? 'syncing' : 'local_only';
    case 'LOCAL_CHANGE':
    case 'SYNC_START':
      return event.authenticated ? 'syncing' : 'local_only';
    case 'SYNC_SUCCESS':
      return 'synced';
    case 'SYNC_ATTEMPT_FAILED':
      if (!event.authenticated) return 'local_only';
      return decideWallpaperRetry(event.failedAttempts).nextStatus;
    case 'PULL_FAILED':
      return event.authenticated ? 'error' : 'local_only';
  }
}

/** 联网恢复或用户手动点击重试时的补传/拉取动作 */
export type WallpaperRecoveryAction = 'none' | 'reconcile' | 'upload';

/**
 * 决定网络恢复（online 事件）或手动重试时应执行的恢复动作：
 * - 未登录：不请求
 * - 本地有待同步变更或未上传的 data: 图片：直接补传本地壁纸
 * - 尚未成功拉取过云端配置（例如启动时断网导致 GET 失败）：重新拉取并与本地对账，避免用空默认覆盖云端
 * - 当前处于失败状态或用户手动重试：补传本地配置
 */
export function decideWallpaperRecoveryAction(params: {
  authenticated: boolean;
  status: WallpaperSyncStatus;
  hasPendingSync: boolean;
  hasLoadedCloud: boolean;
  hasUnsyncedDataUrl: boolean;
  manualTrigger?: boolean;
}): WallpaperRecoveryAction {
  if (!params.authenticated) return 'none';
  if (params.hasPendingSync || params.hasUnsyncedDataUrl) return 'upload';
  if (!params.hasLoadedCloud) return 'reconcile';
  if (params.status === 'error' || params.manualTrigger) return 'upload';
  return 'none';
}

/** 判断服务端返回的壁纸配置是否为有效对象（过滤 null / undefined / 畸形空对象） */
export function isValidCloudWallpaperConfig(
  raw: unknown
): raw is Partial<WallpaperConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const candidate = raw as Record<string, unknown>;
  return (
    candidate.mode === 'none' ||
    candidate.mode === 'preset' ||
    candidate.mode === 'custom'
  );
}

/** PUT 成功后将服务端返回的 config 合并回本地状态的结果 */
export interface MergeSyncedWallpaperResult {
  config: WallpaperConfig;
  configChanged: boolean;
  hasRemainingLocalChanges: boolean;
}

/**
 * 将 PUT 成功返回的云端 config 合并回当前本地配置：
 * - 若上传期间用户未更换图片：把 customDataUrl 更新为服务端资产 URL（避免后续滑块调整重复传 data: 图），
 *   同时保留上传期间用户对透明度/模糊度等滑块的最新调整；
 * - 若上传期间用户已选择另一张新图片：保留本地新图片，不拿旧请求的资产 URL 覆盖，并标记仍需继续同步。
 */
export function mergeSyncedWallpaperConfig(
  currentLocal: WallpaperConfig,
  sentConfig: WallpaperConfig,
  serverConfig: Partial<WallpaperConfig> | null | undefined
): MergeSyncedWallpaperResult {
  const local = normalizeWallpaperConfig(currentLocal);
  const sent = normalizeWallpaperConfig(sentConfig);

  if (!isValidCloudWallpaperConfig(serverConfig)) {
    return {
      config: local,
      configChanged: false,
      hasRemainingLocalChanges: !areWallpaperConfigsEqual(local, sent),
    };
  }

  const server = normalizeWallpaperConfig(serverConfig);

  // 上传途中用户更换了另一张图（或清空了图）：保留用户最新选择，等待下一轮上传
  if (
    local.customDataUrl !== sent.customDataUrl ||
    local.customPortraitUrl !== sent.customPortraitUrl ||
    local.customLandscapeUrl !== sent.customLandscapeUrl
  ) {
    return {
      config: local,
      configChanged: false,
      hasRemainingLocalChanges: true,
    };
  }

  // 图片未再变更：用服务端返回的资产 URL 替换 data: URL，同时保留用户在上传期间可能调整过的滑块参数
  const merged: WallpaperConfig = {
    ...local,
    customDataUrl: server.customDataUrl,
    customPortraitUrl: server.customPortraitUrl,
    customLandscapeUrl: server.customLandscapeUrl,
  };

  const nonImageChangedDuringUpload =
    local.mode !== sent.mode ||
    local.presetId !== sent.presetId ||
    local.wallpaperOpacity !== sent.wallpaperOpacity ||
    local.overlayOpacity !== sent.overlayOpacity ||
    local.cardOpacity !== sent.cardOpacity ||
    local.blurPx !== sent.blurPx ||
    local.fitMode !== sent.fitMode ||
    local.highContrastCards !== sent.highContrastCards;

  return {
    config: merged,
    configChanged: !areWallpaperConfigsEqual(local, merged),
    hasRemainingLocalChanges: nonImageChangedDuringUpload,
  };
}

/** 登录后拉取云端壁纸配置时的对账输入 */
export interface ReconcileCloudWallpaperInput {
  localConfig: WallpaperConfig;
  cloudConfig: Partial<WallpaperConfig> | null | undefined;
  localPendingSync: boolean;
}

/** 登录后拉取云端壁纸配置时的对账决策 */
export type ReconcileCloudWallpaperDecision =
  | {
      action: 'apply_cloud';
      config: WallpaperConfig;
      status: 'synced';
      clearPendingSync: true;
    }
  | {
      action: 'upload_local';
      config: WallpaperConfig;
      status: 'syncing';
      clearPendingSync: false;
    }
  | {
      action: 'keep_local';
      config: WallpaperConfig;
      status: 'synced';
      clearPendingSync: true;
    };

/**
 * 登录后将 GET /api/profile/wallpaper 的返回与本地壁纸进行对账：
 * 1. 云端为空/无效：绝不覆盖本地；若本地有壁纸或待同步标记则自动补传，否则保持本地并视为已同步。
 * 2. 云端有效且与本地一致：以云端为准并清除待同步标记。
 * 3. 云端有效但与本地不一致：
 *    - 若本地存在未同步标记或尚未上传的 data: 图片：保留本地并自动补传；
 *    - 否则（例如新设备/重装/另一台设备更新过壁纸）：用云端配置覆盖本地。
 */
export function reconcileCloudWallpaper(
  input: ReconcileCloudWallpaperInput
): ReconcileCloudWallpaperDecision {
  const local = normalizeWallpaperConfig(input.localConfig);

  if (!isValidCloudWallpaperConfig(input.cloudConfig)) {
    if (hasCustomOrPresetWallpaper(local) || input.localPendingSync) {
      return {
        action: 'upload_local',
        config: local,
        status: 'syncing',
        clearPendingSync: false,
      };
    }
    return {
      action: 'keep_local',
      config: local,
      status: 'synced',
      clearPendingSync: true,
    };
  }

  const cloud = normalizeWallpaperConfig(input.cloudConfig);

  if (areWallpaperConfigsEqual(local, cloud)) {
    return {
      action: 'apply_cloud',
      config: cloud,
      status: 'synced',
      clearPendingSync: true,
    };
  }

  if (input.localPendingSync || needsWallpaperImageUpload(local)) {
    return {
      action: 'upload_local',
      config: local,
      status: 'syncing',
      clearPendingSync: false,
    };
  }

  return {
    action: 'apply_cloud',
    config: cloud,
    status: 'synced',
    clearPendingSync: true,
  };
}
