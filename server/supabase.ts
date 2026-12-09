import { createClient, SupabaseClient, User } from '@supabase/supabase-js';
import type { Request, Response, NextFunction } from 'express';

export function getSupabaseConfig() {
  const url = (process.env.SUPABASE_URL || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return {
    url,
    anonKey,
    serviceRoleKey,
    configured: Boolean(url && anonKey && serviceRoleKey),
    clientConfigured: Boolean(url && anonKey),
  };
}

let cachedAdminClient: SupabaseClient | null = null;
let cachedConfigKey = '';

export function getAdminSupabase(): SupabaseClient {
  const { url, serviceRoleKey } = getSupabaseConfig();
  if (!url || !serviceRoleKey) {
    throw new Error('Supabase 服务端尚未配置完成，请在 Secrets 中填入 SUPABASE_URL、SUPABASE_ANON_KEY 与 SUPABASE_SERVICE_ROLE_KEY。');
  }
  const key = `${url}::${serviceRoleKey}`;
  if (!cachedAdminClient || cachedConfigKey !== key) {
    cachedAdminClient = createClient(url, serviceRoleKey, {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    });
    cachedConfigKey = key;
  }
  return cachedAdminClient;
}

export function getUserScopedSupabase(accessToken: string): SupabaseClient {
  const { url, anonKey } = getSupabaseConfig();
  if (!url || !anonKey) {
    throw new Error('Supabase 客户端参数尚未配置。');
  }
  return createClient(url, anonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
  });
}

export interface AuthenticatedRequest extends Request {
  authUser?: User;
  accessToken?: string;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const config = getSupabaseConfig();
    if (!config.configured) {
      res.status(503).json({
        error: 'Supabase 环境变量尚未配置，请先在 Settings -> Secrets 中完成配置。',
      });
      return;
    }

    const authHeader = req.headers.authorization || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match || !match[1]) {
      res.status(401).json({ error: '请先登录账号后再执行此操作。' });
      return;
    }

    const token = match[1].trim();
    const admin = getAdminSupabase();
    const { data, error } = await admin.auth.getUser(token);

    if (error || !data?.user) {
      res.status(401).json({ error: '登录状态已失效，请重新登录。' });
      return;
    }

    req.authUser = data.user;
    req.accessToken = token;
    next();
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : '身份验证失败',
    });
  }
}
