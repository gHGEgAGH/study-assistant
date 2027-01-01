import type { Express } from 'express';
import { getAdminSupabase, requireAuth, type AuthenticatedRequest } from './supabase.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AVATAR_BUCKET = 'kaoyan-uploads';
const MAX_AVATAR_BYTES = 512 * 1024; // 512 KB
const MAX_DISPLAY_NAME_CHARS = 32;
const ALLOWED_AVATAR_MIMES = new Set([
  'image/webp',
  'image/jpeg',
  'image/jpg',
  'image/png',
]);

export interface ImagePayloadValidationOptions {
  rawBase64: unknown;
  mimeType?: unknown;
  maxBytes?: number;
  allowedMimes?: Set<string>;
  defaultMimeIfRaw?: string;
  fieldLabel?: string;
}

export type ImagePayloadValidationResult =
  | { ok: true; base64: string; mimeType: string; bytes: number }
  | { ok: false; status: number; error: string };

export interface RegisterProfileRoutesDeps {
  validateImagePayload: (
    options: ImagePayloadValidationOptions
  ) => ImagePayloadValidationResult;
}

interface ProfileRow {
  display_name?: string | null;
  avatar_path?: string | null;
  avatar_version?: number | string | null;
  updated_at?: string | null;
}

function getAvatarObjectPath(userId: string): string {
  return `${userId}/avatar/avatar.webp`;
}

function isMissingProfileTableErr(
  err: { code?: string; message?: string } | null | undefined
): boolean {
  if (!err) return false;
  if (err.code === '42P01' || err.code === 'PGRST205') return true;
  const lower = (err.message || '').toLowerCase();
  return (
    lower.includes('user_profiles') &&
    (lower.includes('does not exist') || lower.includes('could not find'))
  );
}

function normalizeProfileRow(row: ProfileRow) {
  return {
    display_name: typeof row.display_name === 'string' ? row.display_name : '',
    avatar_path: typeof row.avatar_path === 'string' && row.avatar_path ? row.avatar_path : null,
    avatar_version: Number(row.avatar_version) || 0,
    updated_at: row.updated_at || new Date().toISOString(),
  };
}

function detectImageContentType(buf: Buffer, fallbackType?: string): string {
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'image/png';
  }
  const cleanFallback = (fallbackType || '').split(';')[0].trim().toLowerCase();
  if (cleanFallback.startsWith('image/')) {
    return cleanFallback;
  }
  return 'image/webp';
}

export function registerProfileRoutes(
  app: Express,
  deps: RegisterProfileRoutesDeps
): void {
  // 1. 读取当前用户个人资料（表缺失时返回 tableMissing: true，不 500）
  app.get('/api/profile', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const { data, error } = await admin
        .from('user_profiles')
        .select('display_name, avatar_path, avatar_version, updated_at')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) {
        if (isMissingProfileTableErr(error)) {
          res.json({ profile: null, tableMissing: true });
          return;
        }
        throw new Error(error.message);
      }

      if (!data) {
        res.json({ profile: null, tableMissing: false });
        return;
      }

      res.json({
        profile: normalizeProfileRow(data as ProfileRow),
        tableMissing: false,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '读取个人资料失败',
      });
    }
  });

  // 2. 更新昵称（trim 后允许空串回落邮箱前缀，最长 32 字符）
  app.patch('/api/profile', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { display_name } = (req.body || {}) as { display_name?: unknown };
      if (typeof display_name !== 'string') {
        res.status(400).json({ error: '缺少有效的昵称参数。' });
        return;
      }

      const trimmed = display_name.trim();
      if (Array.from(trimmed).length > MAX_DISPLAY_NAME_CHARS) {
        res.status(400).json({
          error: `昵称长度不能超过 ${MAX_DISPLAY_NAME_CHARS} 个字符。`,
        });
        return;
      }

      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const now = new Date().toISOString();

      const { data, error } = await admin
        .from('user_profiles')
        .upsert(
          {
            user_id: userId,
            display_name: trimmed,
            updated_at: now,
          },
          { onConflict: 'user_id' }
        )
        .select('display_name, avatar_path, avatar_version, updated_at')
        .single();

      if (error) {
        if (isMissingProfileTableErr(error)) {
          res.status(503).json({
            error:
              '个人资料数据表尚未初始化，请在 Supabase SQL Editor 执行 20261231_user_profiles.sql 迁移脚本。',
            tableMissing: true,
          });
          return;
        }
        throw new Error(error.message);
      }

      res.json({
        profile: normalizeProfileRow((data || {}) as ProfileRow),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '保存个人资料失败',
      });
    }
  });

  // 3. 上传/更新头像（压缩后载荷 <= 512KB，存 kaoyan-uploads/${userId}/avatar/avatar.webp）
  app.post('/api/profile/avatar', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { imageBase64, mimeType } = (req.body || {}) as {
        imageBase64?: unknown;
        mimeType?: unknown;
      };

      const check = deps.validateImagePayload({
        rawBase64: imageBase64,
        mimeType,
        maxBytes: MAX_AVATAR_BYTES,
        allowedMimes: ALLOWED_AVATAR_MIMES,
        defaultMimeIfRaw: 'image/webp',
        fieldLabel: '头像图片',
      });
      if (!check.ok) {
        res.status(check.status).json({ error: check.error });
        return;
      }

      const userId = req.authUser!.id;
      const admin = getAdminSupabase();

      const { data: existing, error: existingErr } = await admin
        .from('user_profiles')
        .select('avatar_version')
        .eq('user_id', userId)
        .maybeSingle();

      if (existingErr) {
        if (isMissingProfileTableErr(existingErr)) {
          res.status(503).json({
            error:
              '个人资料数据表尚未初始化，请在 Supabase SQL Editor 执行 20261231_user_profiles.sql 迁移脚本。',
            tableMissing: true,
          });
          return;
        }
        throw new Error(existingErr.message);
      }

      const avatarPath = getAvatarObjectPath(userId);
      const { error: uploadErr } = await admin.storage
        .from(AVATAR_BUCKET)
        .upload(avatarPath, Buffer.from(check.base64, 'base64'), {
          contentType: check.mimeType,
          upsert: true,
        });

      if (uploadErr) {
        throw new Error(`上传头像失败：${uploadErr.message}`);
      }

      const nextVersion = (Number((existing as ProfileRow | null)?.avatar_version) || 0) + 1;
      const now = new Date().toISOString();

      const { data: updated, error: updateErr } = await admin
        .from('user_profiles')
        .upsert(
          {
            user_id: userId,
            avatar_path: avatarPath,
            avatar_version: nextVersion,
            updated_at: now,
          },
          { onConflict: 'user_id' }
        )
        .select('display_name, avatar_path, avatar_version, updated_at')
        .single();

      if (updateErr) {
        throw new Error(updateErr.message);
      }

      const profile = normalizeProfileRow((updated || {}) as ProfileRow);
      res.json({
        avatar_version: profile.avatar_version,
        avatar_path: profile.avatar_path,
        profile,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '上传头像失败',
      });
    }
  });

  // 4. 删除自定义头像（恢复默认首字头像）
  app.delete('/api/profile/avatar', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();

      const { data: existing, error: existingErr } = await admin
        .from('user_profiles')
        .select('avatar_path, avatar_version')
        .eq('user_id', userId)
        .maybeSingle();

      if (existingErr) {
        if (isMissingProfileTableErr(existingErr)) {
          res.status(503).json({
            error:
              '个人资料数据表尚未初始化，请在 Supabase SQL Editor 执行 20261231_user_profiles.sql 迁移脚本。',
            tableMissing: true,
          });
          return;
        }
        throw new Error(existingErr.message);
      }

      const pathsToRemove = new Set<string>([getAvatarObjectPath(userId)]);
      const existingPath = (existing as ProfileRow | null)?.avatar_path;
      if (typeof existingPath === 'string' && existingPath.startsWith(`${userId}/`)) {
        pathsToRemove.add(existingPath);
      }
      await admin.storage.from(AVATAR_BUCKET).remove(Array.from(pathsToRemove));

      const nextVersion = (Number((existing as ProfileRow | null)?.avatar_version) || 0) + 1;
      const now = new Date().toISOString();

      const { data: updated, error: updateErr } = await admin
        .from('user_profiles')
        .upsert(
          {
            user_id: userId,
            avatar_path: null,
            avatar_version: nextVersion,
            updated_at: now,
          },
          { onConflict: 'user_id' }
        )
        .select('display_name, avatar_path, avatar_version, updated_at')
        .single();

      if (updateErr) {
        throw new Error(updateErr.message);
      }

      const profile = normalizeProfileRow((updated || {}) as ProfileRow);
      res.json({
        avatar_version: profile.avatar_version,
        avatar_path: null,
        profile,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '恢复默认头像失败',
      });
    }
  });

  // 5. 服务端代理读取头像对象（无需登录，参照 pwa-icons，永久 immutable 缓存）
  app.get('/api/profile/avatar-asset/:userId', async (req, res) => {
    try {
      const { userId } = req.params;
      if (!UUID_REGEX.test(userId)) {
        res.status(404).end();
        return;
      }

      const admin = getAdminSupabase();
      const { data, error } = await admin.storage
        .from(AVATAR_BUCKET)
        .download(getAvatarObjectPath(userId));

      if (error || !data) {
        res.status(404).end();
        return;
      }

      const buf = Buffer.from(await data.arrayBuffer());
      if (buf.length === 0) {
        res.status(404).end();
        return;
      }

      const contentType = detectImageContentType(buf, data.type);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buf);
    } catch {
      res.status(404).end();
    }
  });

  // 6. 壁纸配置云端同步（存 storage，避免换 APK 版本/清缓存丢失本地壁纸）
  const wallpaperConfigPath = (uid: string) => `${uid}/wallpaper/config.json`;
  const wallpaperImagePath = (uid: string) => `${uid}/wallpaper/image.webp`;
  // 双端比例适配：竖版（APP）与横版（PC 网页）各存一份，image.webp 为旧版原图兼容
  const wallpaperPortraitPath = (uid: string) => `${uid}/wallpaper/image-portrait.webp`;
  const wallpaperLandscapePath = (uid: string) => `${uid}/wallpaper/image-landscape.webp`;
  const wallpaperAssetUrl = (uid: string, orientation?: string) =>
    `/api/profile/wallpaper-asset/${uid}?v=${Date.now()}${orientation ? `&o=${orientation}` : ''}`;

  app.get('/api/profile/wallpaper', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const { data, error } = await admin.storage
        .from(AVATAR_BUCKET)
        .download(wallpaperConfigPath(req.authUser!.id));
      const uid = req.authUser!.id;
      // 列出壁纸目录，判断竖/横版对象是否存在（旧壁纸可能只有原图一份）
      const { data: objects } = await admin.storage
        .from(AVATAR_BUCKET)
        .list(`${uid}/wallpaper`);
      const names = new Set((objects || []).map((o) => o.name));
      const hasPortrait = names.has('image-portrait.webp');
      const hasLandscape = names.has('image-landscape.webp');
      if (error || !data) {
        // 兜底：config.json 缺失但壁纸图片已上传（旧版桶 MIME 限制曾拒绝 JSON）时，
        // 合成默认 custom 配置返回，避免 Web 端拉不到已上传的壁纸。
        if (names.has('image.webp') || hasPortrait || hasLandscape) {
          res.json({
            config: {
              mode: 'custom',
              presetId: 'mist-blue',
              customDataUrl: `/api/profile/wallpaper-asset/${uid}?v=1`,
              customPortraitUrl: hasPortrait
                ? `/api/profile/wallpaper-asset/${uid}?v=1&o=portrait`
                : '',
              customLandscapeUrl: hasLandscape
                ? `/api/profile/wallpaper-asset/${uid}?v=1&o=landscape`
                : '',
              wallpaperOpacity: 0.78,
              overlayOpacity: 0.22,
              cardOpacity: 0.78,
              blurPx: 2,
              fitMode: 'cover',
              highContrastCards: true,
            },
          });
          return;
        }
        res.json({ config: null });
        return;
      }
      const config = JSON.parse(await data.text());
      // 配置里缺方向版本但云端已有对应对象时补齐（兼容旧客户端写回的配置）
      if (config && typeof config === 'object') {
        if (!config.customPortraitUrl && hasPortrait) {
          config.customPortraitUrl = `/api/profile/wallpaper-asset/${uid}?v=1&o=portrait`;
        }
        if (!config.customLandscapeUrl && hasLandscape) {
          config.customLandscapeUrl = `/api/profile/wallpaper-asset/${uid}?v=1&o=landscape`;
        }
      }
      res.json({ config });
    } catch { res.json({ config: null }); }
  });

  app.put('/api/profile/wallpaper', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const config = { ...((req.body || {}).config || {}) } as Record<string, unknown>;
      const imageFields: Array<[string, string, string | undefined]> = [
        ['customDataUrl', wallpaperImagePath(userId), undefined],
        ['customPortraitUrl', wallpaperPortraitPath(userId), 'portrait'],
        ['customLandscapeUrl', wallpaperLandscapePath(userId), 'landscape'],
      ];
      for (const [field, objectPath, orientation] of imageFields) {
        const dataUrl = typeof config[field] === 'string' ? (config[field] as string) : '';
        if (!dataUrl.startsWith('data:')) continue;
        const base64 = dataUrl.split(',')[1] || '';
        if (base64.length > 4 * 1024 * 1024) {
          res.status(400).json({ error: '壁纸图片过大。' }); return;
        }
        const { error: upErr } = await admin.storage
          .from(AVATAR_BUCKET)
          .upload(objectPath, Buffer.from(base64, 'base64'), {
            contentType: 'image/webp', upsert: true,
          });
        if (upErr) throw new Error(upErr.message);
        config[field] = wallpaperAssetUrl(userId, orientation);
      }
      const { error } = await admin.storage
        .from(AVATAR_BUCKET)
        .upload(wallpaperConfigPath(userId), Buffer.from(JSON.stringify(config)), {
          contentType: 'application/json', upsert: true,
        });
      if (error) throw new Error(error.message);
      res.json({ config });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '保存壁纸失败' });
    }
  });

  app.get('/api/profile/wallpaper-asset/:userId', async (req, res) => {
    try {
      const { userId } = req.params;
      if (!UUID_REGEX.test(userId)) { res.status(404).end(); return; }
      const admin = getAdminSupabase();
      const orientation = typeof req.query.o === 'string' ? req.query.o : '';
      const objectPath =
        orientation === 'portrait'
          ? wallpaperPortraitPath(userId)
          : orientation === 'landscape'
            ? wallpaperLandscapePath(userId)
            : wallpaperImagePath(userId);
      let { data, error } = await admin.storage
        .from(AVATAR_BUCKET)
        .download(objectPath);
      if ((error || !data) && objectPath !== wallpaperImagePath(userId)) {
        // 方向版本缺失时回退原图，避免旧壁纸在另一端空白
        ({ data, error } = await admin.storage
          .from(AVATAR_BUCKET)
          .download(wallpaperImagePath(userId)));
      }
      if (error || !data) { res.status(404).end(); return; }
      const buf = Buffer.from(await data.arrayBuffer());
      if (!buf.length) { res.status(404).end(); return; }
      res.setHeader('Content-Type', detectImageContentType(buf, data.type));
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(buf);
    } catch { res.status(404).end(); }
  });
}
