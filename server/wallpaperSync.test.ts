import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_WALLPAPER_CONFIG,
  getWallpaperPendingSync,
  normalizeWallpaperConfig,
  setWallpaperPendingSync,
  type WallpaperConfig,
} from '../src/lib/wallpaper.ts';
import {
  areWallpaperConfigsEqual,
  decideWallpaperRecoveryAction,
  decideWallpaperRetry,
  getWallpaperSyncStatusLabel,
  getWallpaperUploadDebounceMs,
  hasWallpaperImageChanged,
  isWallpaperAssetUrl,
  isWallpaperDataUrl,
  mergeSyncedWallpaperConfig,
  needsWallpaperImageUpload,
  reconcileCloudWallpaper,
  transitionWallpaperSyncStatus,
  WALLPAPER_RETRY_DELAYS_MS,
  WALLPAPER_SLIDER_DEBOUNCE_MS,
} from '../src/lib/wallpaperSync.ts';

function makeConfig(overrides: Partial<WallpaperConfig> = {}): WallpaperConfig {
  return {
    ...DEFAULT_WALLPAPER_CONFIG,
    ...overrides,
  };
}

test('同步状态文案与约定中文提示完全一致', () => {
  assert.equal(getWallpaperSyncStatusLabel('synced'), '已同步到云端');
  assert.equal(getWallpaperSyncStatusLabel('syncing'), '正在同步到云端…');
  assert.equal(getWallpaperSyncStatusLabel('local_only'), '仅保存在本机（未登录）');
  assert.equal(getWallpaperSyncStatusLabel('error'), '同步失败，点击重试');
});

test('图片变更判定：data URL 替换为服务端资产 URL 视为已同步，滑块调整不触发重传图片', () => {
  const dataUrl = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
  const assetUrlV1 = '/api/profile/wallpaper-asset/11111111-1111-4111-8111-111111111111?v=1001';
  const assetUrlV2 = '/api/profile/wallpaper-asset/11111111-1111-4111-8111-111111111111?v=2002';

  assert.equal(isWallpaperDataUrl(dataUrl), true);
  assert.equal(isWallpaperDataUrl(assetUrlV1), false);
  assert.equal(isWallpaperAssetUrl(assetUrlV1), true);
  assert.equal(isWallpaperAssetUrl(dataUrl), false);

  const localDataCfg = makeConfig({ mode: 'custom', customDataUrl: dataUrl });
  const syncedAssetCfg = makeConfig({ mode: 'custom', customDataUrl: assetUrlV1 });
  const sliderAdjustedCfg = makeConfig({
    mode: 'custom',
    customDataUrl: assetUrlV1,
    wallpaperOpacity: 0.6,
    blurPx: 8,
    highContrastCards: false,
  });

  // 服务端将 data: 替换为资产 URL 后，视为同一张图已完成同步，不算图片变更
  assert.equal(needsWallpaperImageUpload(localDataCfg), true);
  assert.equal(needsWallpaperImageUpload(syncedAssetCfg), false);
  assert.equal(hasWallpaperImageChanged(localDataCfg, syncedAssetCfg), false);

  // 资产 URL 不变、仅滑块/开关调整：图片未变，走 800ms 防抖
  assert.equal(hasWallpaperImageChanged(syncedAssetCfg, sliderAdjustedCfg), false);
  assert.equal(
    getWallpaperUploadDebounceMs(syncedAssetCfg, sliderAdjustedCfg),
    WALLPAPER_SLIDER_DEBOUNCE_MS
  );

  // 更换为新上传的 data: 图片：图片已变，立即上传（0ms）
  const newUploadCfg = makeConfig({
    mode: 'custom',
    customDataUrl: 'data:image/jpeg;base64,NEW_IMAGE_DATA',
  });
  assert.equal(hasWallpaperImageChanged(syncedAssetCfg, newUploadCfg), true);
  assert.equal(hasWallpaperImageChanged(localDataCfg, newUploadCfg), true);
  assert.equal(getWallpaperUploadDebounceMs(syncedAssetCfg, newUploadCfg), 0);

  // 资产 URL 升级到新版本或清空图片：均视为图片变更
  assert.equal(
    hasWallpaperImageChanged(syncedAssetCfg, makeConfig({ mode: 'custom', customDataUrl: assetUrlV2 })),
    true
  );
  assert.equal(
    hasWallpaperImageChanged(syncedAssetCfg, makeConfig({ mode: 'none', customDataUrl: '' })),
    true
  );
});

test('重试决策与状态机：PUT 失败按 2s/5s 重试 2 次，第 3 次失败后转 error，未登录转 local_only', () => {
  assert.deepEqual(WALLPAPER_RETRY_DELAYS_MS, [2000, 5000]);

  // 第 1 次请求失败 -> 2s 后第 1 次自动重试，保持 syncing
  const r1 = decideWallpaperRetry(1);
  assert.deepEqual(r1, {
    shouldRetry: true,
    delayMs: 2000,
    nextStatus: 'syncing',
    nextAttempt: 2,
  });

  // 第 2 次请求（第 1 次重试）失败 -> 5s 后第 2 次自动重试，保持 syncing
  const r2 = decideWallpaperRetry(2);
  assert.deepEqual(r2, {
    shouldRetry: true,
    delayMs: 5000,
    nextStatus: 'syncing',
    nextAttempt: 3,
  });

  // 第 3 次请求（第 2 次重试）失败 -> 终止重试，置为 error
  const r3 = decideWallpaperRetry(3);
  assert.deepEqual(r3, {
    shouldRetry: false,
    delayMs: null,
    nextStatus: 'error',
    nextAttempt: 3,
  });

  // 状态机完整跃迁校验
  assert.equal(
    transitionWallpaperSyncStatus('synced', { type: 'AUTH_CHANGED', authenticated: false }),
    'local_only'
  );
  assert.equal(
    transitionWallpaperSyncStatus('local_only', { type: 'AUTH_CHANGED', authenticated: true }),
    'syncing'
  );
  assert.equal(
    transitionWallpaperSyncStatus('syncing', { type: 'SYNC_SUCCESS' }),
    'synced'
  );
  assert.equal(
    transitionWallpaperSyncStatus('syncing', {
      type: 'SYNC_ATTEMPT_FAILED',
      authenticated: true,
      failedAttempts: 1,
    }),
    'syncing'
  );
  assert.equal(
    transitionWallpaperSyncStatus('syncing', {
      type: 'SYNC_ATTEMPT_FAILED',
      authenticated: true,
      failedAttempts: 3,
    }),
    'error'
  );
  assert.equal(
    transitionWallpaperSyncStatus('syncing', {
      type: 'PULL_FAILED',
      authenticated: true,
    }),
    'error'
  );
  assert.equal(
    transitionWallpaperSyncStatus('error', {
      type: 'LOCAL_CHANGE',
      authenticated: false,
    }),
    'local_only'
  );
});

test('联网恢复与手动重试决策：离线启动未拉取云端时先对账，有本地待传变更时直接补传', () => {
  // 未登录不触发同步
  assert.equal(
    decideWallpaperRecoveryAction({
      authenticated: false,
      status: 'local_only',
      hasPendingSync: true,
      hasLoadedCloud: false,
      hasUnsyncedDataUrl: true,
    }),
    'none'
  );

  // 新设备离线启动 GET 失败后恢复联网：先 reconcile 拉云端，绝不拿本地默认覆盖云端
  assert.equal(
    decideWallpaperRecoveryAction({
      authenticated: true,
      status: 'error',
      hasPendingSync: false,
      hasLoadedCloud: false,
      hasUnsyncedDataUrl: false,
    }),
    'reconcile'
  );

  // 本地存在未同步修改或 data: 图片：恢复联网后直接 upload 补传
  assert.equal(
    decideWallpaperRecoveryAction({
      authenticated: true,
      status: 'error',
      hasPendingSync: true,
      hasLoadedCloud: true,
      hasUnsyncedDataUrl: false,
    }),
    'upload'
  );
  assert.equal(
    decideWallpaperRecoveryAction({
      authenticated: true,
      status: 'synced',
      hasPendingSync: false,
      hasLoadedCloud: true,
      hasUnsyncedDataUrl: true,
    }),
    'upload'
  );

  // 已同步且无待传变更时，online 事件不重复发请求
  assert.equal(
    decideWallpaperRecoveryAction({
      authenticated: true,
      status: 'synced',
      hasPendingSync: false,
      hasLoadedCloud: true,
      hasUnsyncedDataUrl: false,
    }),
    'none'
  );

  // 用户手动点击重试且之前已加载云端：触发 upload
  assert.equal(
    decideWallpaperRecoveryAction({
      authenticated: true,
      status: 'error',
      hasPendingSync: false,
      hasLoadedCloud: true,
      hasUnsyncedDataUrl: false,
      manualTrigger: true,
    }),
    'upload'
  );
});

test('PUT 成功后云端返回合并：替换 data URL 为资产 URL，同时不丢失上传期间的滑块修改或新选图片', () => {
  const dataA = 'data:image/jpeg;base64,AAA';
  const dataB = 'data:image/jpeg;base64,BBB';
  const assetA = '/api/profile/wallpaper-asset/22222222-2222-4222-8222-222222222222?v=12345';

  // 场景 1：常规上传完成，服务端返回资产 URL
  const sent1 = makeConfig({ mode: 'custom', customDataUrl: dataA, blurPx: 4 });
  const server1 = makeConfig({ mode: 'custom', customDataUrl: assetA, blurPx: 4 });
  const merged1 = mergeSyncedWallpaperConfig(sent1, sent1, server1);
  assert.equal(merged1.configChanged, true);
  assert.equal(merged1.hasRemainingLocalChanges, false);
  assert.equal(merged1.config.customDataUrl, assetA);
  assert.equal(merged1.config.blurPx, 4);

  // 场景 2：上传期间用户拖动了模糊度滑块（4 -> 10），合并后应换上资产 URL 并保留 blurPx=10
  const localEdited = makeConfig({ mode: 'custom', customDataUrl: dataA, blurPx: 10 });
  const merged2 = mergeSyncedWallpaperConfig(localEdited, sent1, server1);
  assert.equal(merged2.configChanged, true);
  assert.equal(merged2.hasRemainingLocalChanges, true);
  assert.equal(merged2.config.customDataUrl, assetA);
  assert.equal(merged2.config.blurPx, 10);

  // 场景 3：上传期间用户又换了一张新图片 dataB，绝不能用旧资产 URL 覆盖新图片
  const localNewImg = makeConfig({ mode: 'custom', customDataUrl: dataB, blurPx: 4 });
  const merged3 = mergeSyncedWallpaperConfig(localNewImg, sent1, server1);
  assert.equal(merged3.configChanged, false);
  assert.equal(merged3.hasRemainingLocalChanges, true);
  assert.equal(merged3.config.customDataUrl, dataB);

  // 场景 4：服务端返回空或非法 config 时保持本地不动
  const merged4 = mergeSyncedWallpaperConfig(sent1, sent1, null);
  assert.equal(merged4.configChanged, false);
  assert.equal(areWallpaperConfigsEqual(merged4.config, sent1), true);
});

test('登录后云端拉取对账：云端为空不覆盖本地，不一致且本地待同步时自动补传，新设备用云端覆盖', () => {
  const assetCloud = '/api/profile/wallpaper-asset/33333333-3333-4333-8333-333333333333?v=500';
  const dataLocal = 'data:image/jpeg;base64,LOCAL_PENDING';

  // 1. 云端为空 + 本地有自定义/预设壁纸 -> 不覆盖本地，自动补传
  const localPreset = makeConfig({ mode: 'preset', presetId: 'forest-sage' });
  const d1 = reconcileCloudWallpaper({
    localConfig: localPreset,
    cloudConfig: null,
    localPendingSync: false,
  });
  assert.equal(d1.action, 'upload_local');
  assert.equal(d1.status, 'syncing');
  assert.equal(d1.config.presetId, 'forest-sage');

  // 2. 云端为空 + 本地是默认纯色且无待同步 -> 保持本地，状态已同步
  const d2 = reconcileCloudWallpaper({
    localConfig: DEFAULT_WALLPAPER_CONFIG,
    cloudConfig: null,
    localPendingSync: false,
  });
  assert.equal(d2.action, 'keep_local');
  assert.equal(d2.status, 'synced');

  // 3. 云端有壁纸 + 本地是默认纯色（新设备/重装） -> 用云端配置覆盖本地
  const cloudCustom = makeConfig({ mode: 'custom', customDataUrl: assetCloud, blurPx: 6 });
  const d3 = reconcileCloudWallpaper({
    localConfig: DEFAULT_WALLPAPER_CONFIG,
    cloudConfig: cloudCustom,
    localPendingSync: false,
  });
  assert.equal(d3.action, 'apply_cloud');
  assert.equal(d3.status, 'synced');
  assert.equal(d3.config.customDataUrl, assetCloud);
  assert.equal(d3.config.blurPx, 6);

  // 4. 云端有旧壁纸 + 本地有未上传的 data: 图片 -> 保留本地并自动补传
  const localUnsyncedPhoto = makeConfig({ mode: 'custom', customDataUrl: dataLocal });
  const d4 = reconcileCloudWallpaper({
    localConfig: localUnsyncedPhoto,
    cloudConfig: cloudCustom,
    localPendingSync: false,
  });
  assert.equal(d4.action, 'upload_local');
  assert.equal(d4.status, 'syncing');
  assert.equal(d4.config.customDataUrl, dataLocal);

  // 5. 云端有旧配置 + 本地离线改过预设（localPendingSync=true） -> 保留本地并自动补传
  const d5 = reconcileCloudWallpaper({
    localConfig: localPreset,
    cloudConfig: cloudCustom,
    localPendingSync: true,
  });
  assert.equal(d5.action, 'upload_local');
  assert.equal(d5.status, 'syncing');
  assert.equal(d5.config.presetId, 'forest-sage');

  // 6. 云端与本地均为已同步资产 URL 但云端较新（另一设备更新）且本地无待传 -> 应用云端
  const localOldSynced = makeConfig({
    mode: 'custom',
    customDataUrl: '/api/profile/wallpaper-asset/33333333-3333-4333-8333-333333333333?v=100',
  });
  const d6 = reconcileCloudWallpaper({
    localConfig: localOldSynced,
    cloudConfig: cloudCustom,
    localPendingSync: false,
  });
  assert.equal(d6.action, 'apply_cloud');
  assert.equal(d6.config.customDataUrl, assetCloud);

  // 7. 云端返回畸形对象（缺少合法 mode） -> 视为空，不覆盖本地
  const d7 = reconcileCloudWallpaper({
    localConfig: localPreset,
    cloudConfig: {} as Partial<WallpaperConfig>,
    localPendingSync: false,
  });
  assert.equal(d7.action, 'upload_local');
  assert.equal(d7.config.presetId, 'forest-sage');
});

test('配置归一化与本地待同步标记读写正常', () => {
  const normalized = normalizeWallpaperConfig({
    mode: 'custom',
    wallpaperOpacity: 99,
    overlayOpacity: -5,
    cardOpacity: 0.1,
    blurPx: 100,
    fitMode: 'contain',
    highContrastCards: false,
  });
  assert.equal(normalized.wallpaperOpacity, 1);
  assert.equal(normalized.overlayOpacity, 0);
  assert.equal(normalized.cardOpacity, 0.45);
  assert.equal(normalized.blurPx, 16);
  assert.equal(normalized.fitMode, 'contain');
  assert.equal(normalized.highContrastCards, false);

  const store = new Map<string, string>();
  const mockStorage = {
    get length() {
      return store.size;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
  };

  const original = (globalThis as { localStorage?: unknown }).localStorage;
  (globalThis as { localStorage?: unknown }).localStorage = mockStorage;
  try {
    assert.equal(getWallpaperPendingSync(), false);
    setWallpaperPendingSync(true);
    assert.equal(getWallpaperPendingSync(), true);
    setWallpaperPendingSync(false);
    assert.equal(getWallpaperPendingSync(), false);
  } finally {
    if (original === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      (globalThis as { localStorage?: unknown }).localStorage = original;
    }
  }
});

test('双端比例适配：按视口方向选竖/横版，缺失时回退原图', async () => {
  const { pickWallpaperUrlForOrientation } = await import('../src/lib/wallpaper.ts');
  const cfg = makeConfig({
    mode: 'custom',
    customDataUrl: '/api/profile/wallpaper-asset/u?v=1',
    customPortraitUrl: '/api/profile/wallpaper-asset/u?v=1&o=portrait',
    customLandscapeUrl: '/api/profile/wallpaper-asset/u?v=1&o=landscape',
  });
  assert.equal(pickWallpaperUrlForOrientation(cfg, 'portrait'), cfg.customPortraitUrl);
  assert.equal(pickWallpaperUrlForOrientation(cfg, 'landscape'), cfg.customLandscapeUrl);
  const legacy = makeConfig({ mode: 'custom', customDataUrl: '/api/profile/wallpaper-asset/u?v=1' });
  assert.equal(pickWallpaperUrlForOrientation(legacy, 'landscape'), legacy.customDataUrl);
  assert.equal(pickWallpaperUrlForOrientation(legacy, 'portrait'), legacy.customDataUrl);
});

test('双端比例适配：任一方向 data URL 都需要上传，同步后资产 URL 不算图片变更', () => {
  const cfg = makeConfig({
    mode: 'custom',
    customDataUrl: '/api/profile/wallpaper-asset/u?v=1',
    customLandscapeUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
  });
  assert.equal(needsWallpaperImageUpload(cfg), true);
  const synced = makeConfig({
    ...cfg,
    customLandscapeUrl: '/api/profile/wallpaper-asset/u?v=2&o=landscape',
  });
  assert.equal(hasWallpaperImageChanged(cfg, synced), false);
  assert.equal(areWallpaperConfigsEqual(cfg, synced), false);
});
