import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import express from 'express';
import {
  getAdminSupabase,
  getSupabaseConfig,
  requireAuth,
  AuthenticatedRequest,
} from './server/supabase.ts';
import {
  getLlmCapabilities,
  generateJson,
  generateText,
  generateWithVision,
  parseJsonSafely,
  transcribeAudio,
  ProviderChoice,
} from './server/llm.ts';
import { ocrPdfPageImage, ocrPdfPageBatch, chunkDocument } from './server/rag.ts';
import { generateExamWorkflow } from './server/examAgent.ts';
import { gradeAnswerWorkflow, upsertWeakPoint } from './server/gradingAgent.ts';
import {
  analyzeExternalProblemWorkflow,
  generateTargetedReviewWorkflow,
} from './server/advisorAgent.ts';
import {
  EssayType,
  gradeEnglishEssayWorkflow,
  ocrEssayImageWorkflow,
} from './server/essayAgent.ts';
import {
  DEFAULT_PRESET_ID,
  getDefaultSubjectConfigs,
  normalizeSubjectName,
  sanitizeSubjectConfigs,
} from './src/lib/subjects.ts';
import type { SubjectConfig } from './src/types.ts';
import {
  probeStudyCenterTables,
  recomputeAndPersistSchedule,
  registerStudyRoutes,
  safeEnqueueReviewSchedule,
  syncCompletedScheduleToWrongQuestion,
} from './server/studyRoutes.ts';
import { registerSrsRoutes } from './server/srsRoutes.ts';
import { registerSheetGraderRoutes } from './server/sheetGraderRoutes.ts';
import { registerProfileRoutes } from './server/profileRoutes.ts';
import { registerSearchRoutes } from './server/searchRoutes.ts';
import {
  removePracticeLogById,
  validateAndAppendPracticeLog,
} from './server/batch5Helpers.ts';
import { getChinaTodayDate } from './server/reviewScheduler.ts';

function resolveServerPort(): number {
  for (let i = 0; i < process.argv.length; i++) {
    const arg = process.argv[i];
    if (arg === '--port' && process.argv[i + 1]) {
      const parsed = Number(process.argv[i + 1]);
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.slice('--port='.length));
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) return parsed;
    }
  }
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  const defaultAppPort = Number(process.env.DEFAULT_APP_PORT) || 3000;
  if (Number.isInteger(envPort) && envPort > 0 && envPort < 65536) {
    if (nginxPort && envPort === nginxPort) {
      return defaultAppPort;
    }
    return envPort;
  }
  return defaultAppPort;
}

const PORT = resolveServerPort();
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_ICON_FILES = new Set(['180.png', '192.png', '512.png', 'maskable-512.png']);

const JOB_TTL_MS = 60 * 60 * 1000; // 1 小时
const JOB_PRUNE_INTERVAL_MS = 10 * 60 * 1000; // 每 10 分钟定时清理

const ALLOWED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);
const ALLOWED_PWA_ICON_MIMES = new Set(['image/png']);
const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/mpeg',
  'audio/mp3',
  'audio/ogg',
  'audio/wav',
  'audio/x-wav',
  'audio/flac',
]);

const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_PWA_ICON_BYTES = 2 * 1024 * 1024; // 2 MB / 图标
const MAX_ESSAY_PROMPT_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB
const MAX_AUDIO_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_OCR_BATCH_PAGES = 6;
const MAX_OCR_BATCH_TOTAL_BYTES = 20 * 1024 * 1024; // 20 MB
const MAX_TEXT_SEGMENT_CHARS = 2_000_000; // 200 万字符（前端单批 80 万字符）
const MAX_ANSWER_TEXT_CHARS = 50_000;
const MAX_PROBLEM_TEXT_CHARS = 50_000;
const MAX_THOUGHT_PROCESS_CHARS = 20_000;
const MAX_WRONG_FIELD_CHARS = 30_000;
const MAX_ESSAY_PROMPT_TITLE_CHARS = 5_000;
const MAX_PAST_EXAM_CONTENT_CHARS = 500_000;
const MAX_PAST_EXAM_BULK_TOTAL_CHARS = 6_000_000;
const POSTGREST_PAGE_SIZE = 1000;
const MAX_MATERIAL_CHUNK_PAGES = 100; // 单本教材分页保护上限：10 万切片
const CHUNK_DELETE_BATCH_SIZE = 100;

async function summarizeMaterialChunks(
  admin: ReturnType<typeof getAdminSupabase>,
  materialId: string,
  userId: string
): Promise<{ chunkCount: number; charCount: number }> {
  let chunkCount = 0;
  let charCount = 0;

  for (let page = 0; page < MAX_MATERIAL_CHUNK_PAGES; page += 1) {
    const from = page * POSTGREST_PAGE_SIZE;
    const to = from + POSTGREST_PAGE_SIZE - 1;
    const { data, error } = await admin
      .from('material_chunks')
      .select('id, content')
      .eq('material_id', materialId)
      .eq('user_id', userId)
      .order('id', { ascending: true })
      .range(from, to);

    if (error) throw new Error(error.message);
    const rows = data || [];
    chunkCount += rows.length;
    for (const row of rows) {
      charCount += (row.content || '').length;
    }
    if (rows.length < POSTGREST_PAGE_SIZE) {
      break;
    }
  }

  return { chunkCount, charCount };
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function parsePositiveIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  const n = Number((raw || '').trim());
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(max, Math.round(n));
}

function isRateLimitDisabled(): boolean {
  const disabled = (process.env.RATE_LIMIT_DISABLED || '').trim().toLowerCase();
  if (disabled === '1' || disabled === 'true' || disabled === 'yes') return true;
  const enabled = (process.env.RATE_LIMIT_ENABLED || '').trim().toLowerCase();
  if (enabled === '0' || enabled === 'false' || enabled === 'no') return true;
  return false;
}

function getClientIp(req: express.Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded[0]) {
    return forwarded[0].split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function createSlidingWindowRateLimiter(options: {
  windowMs: number;
  maxRequests: number;
}): { middleware: express.RequestHandler; prune: () => void } {
  const hitsByKey = new Map<string, number[]>();

  const prune = () => {
    const cutoff = Date.now() - options.windowMs;
    for (const [key, timestamps] of hitsByKey.entries()) {
      const kept = timestamps.filter((ts) => ts > cutoff);
      if (kept.length === 0) {
        hitsByKey.delete(key);
      } else if (kept.length !== timestamps.length) {
        hitsByKey.set(key, kept);
      }
    }
  };

  const middleware: express.RequestHandler = (req, res, next) => {
    if (isRateLimitDisabled()) {
      next();
      return;
    }

    const authReq = req as AuthenticatedRequest;
    const key = authReq.authUser?.id
      ? `user:${authReq.authUser.id}`
      : `ip:${getClientIp(req)}`;
    const now = Date.now();
    const cutoff = now - options.windowMs;

    if (hitsByKey.size > 5000) {
      prune();
    }

    const existing = hitsByKey.get(key) || [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= options.maxRequests) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((active[0] + options.windowMs - now) / 1000)
      );
      hitsByKey.set(key, active);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `请求过于频繁，请 ${retryAfterSec} 秒后再试（当前限流：每 ${Math.round(
          options.windowMs / 1000
        )} 秒最多 ${options.maxRequests} 次）。`,
        retryAfterSec,
      });
      return;
    }

    active.push(now);
    hitsByKey.set(key, active);
    next();
  };

  return { middleware, prune };
}

function estimateBase64DecodedBytes(b64: string): number {
  const len = b64.length;
  if (len === 0) return 0;
  let padding = 0;
  if (b64.endsWith('==')) padding = 2;
  else if (b64.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((len * 3) / 4) - padding);
}

function validateImagePayload(options: {
  rawBase64: unknown;
  mimeType?: unknown;
  maxBytes?: number;
  allowedMimes?: Set<string>;
  defaultMimeIfRaw?: string;
  fieldLabel?: string;
}):
  | { ok: true; base64: string; mimeType: string; bytes: number }
  | { ok: false; status: number; error: string } {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
  const allowedMimes = options.allowedMimes ?? ALLOWED_IMAGE_MIMES;
  const label = options.fieldLabel || '图片';

  if (typeof options.rawBase64 !== 'string' || !options.rawBase64.trim()) {
    return { ok: false, status: 400, error: `缺少有效的${label}数据。` };
  }

  let trimmed = options.rawBase64.trim();
  let dataUrlMime = '';

  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(/^data:([^;,]+);base64,([\s\S]*)$/i);
    if (!match) {
      return {
        ok: false,
        status: 400,
        error: `${label} Data URL 格式无效，仅支持 base64 编码图片。`,
      };
    }
    dataUrlMime = match[1].trim().toLowerCase();
    trimmed = match[2].trim();
  }

  const rawParamMime =
    typeof options.mimeType === 'string'
      ? options.mimeType.split(';')[0].trim().toLowerCase()
      : '';
  const allowedDesc = Array.from(allowedMimes)
    .filter((m) => m !== 'image/jpg')
    .join(' / ');

  if (dataUrlMime && !allowedMimes.has(dataUrlMime)) {
    return {
      ok: false,
      status: 400,
      error: `不支持的${label}格式（${dataUrlMime}），仅允许 ${allowedDesc}。`,
    };
  }
  if (rawParamMime && !allowedMimes.has(rawParamMime)) {
    return {
      ok: false,
      status: 400,
      error: `不支持的${label} MIME 类型（${rawParamMime}），仅允许 ${allowedDesc}。`,
    };
  }

  const resolvedMime = dataUrlMime || rawParamMime || options.defaultMimeIfRaw || '';
  if (!resolvedMime || !allowedMimes.has(resolvedMime)) {
    return {
      ok: false,
      status: 400,
      error: `缺少或不支持的${label}格式，仅允许 ${allowedDesc}。`,
    };
  }

  const cleanBase64 = trimmed.replace(/\s+/g, '');
  if (!cleanBase64) {
    return { ok: false, status: 400, error: `${label}内容为空。` };
  }

  const decodedBytes = estimateBase64DecodedBytes(cleanBase64);
  if (decodedBytes > maxBytes) {
    const maxMb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
    return {
      ok: false,
      status: 413,
      error: `${label}体积超过上限（最大 ${maxMb}MB），请压缩或裁切后再提交。`,
    };
  }

  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleanBase64) || cleanBase64.length % 4 === 1) {
    return { ok: false, status: 400, error: `${label} base64 编码格式无效。` };
  }

  const normalizedMime = resolvedMime === 'image/jpg' ? 'image/jpeg' : resolvedMime;
  return { ok: true, base64: cleanBase64, mimeType: normalizedMime, bytes: decodedBytes };
}

function validateAudioPayload(options: {
  rawBase64: unknown;
  mimeType?: unknown;
  maxBytes?: number;
}):
  | { ok: true; base64: string; mimeType: string; bytes: number }
  | { ok: false; status: number; error: string } {
  const maxBytes = options.maxBytes ?? MAX_AUDIO_BYTES;
  if (typeof options.rawBase64 !== 'string' || !options.rawBase64.trim()) {
    return { ok: false, status: 400, error: '缺少有效音频数据。' };
  }

  let trimmed = options.rawBase64.trim();
  let dataUrlMime = '';
  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(/^data:([^;]+)(?:;[^,]*)?;base64,([\s\S]*)$/i);
    if (!match) {
      return { ok: false, status: 400, error: '音频 Data URL 格式无效。' };
    }
    dataUrlMime = match[1].trim().toLowerCase();
    trimmed = match[2].trim();
  }

  const rawParamMime =
    typeof options.mimeType === 'string'
      ? options.mimeType.split(';')[0].trim().toLowerCase()
      : '';
  const resolvedMime = dataUrlMime || rawParamMime || 'audio/webm';

  if (!ALLOWED_AUDIO_MIMES.has(resolvedMime)) {
    return {
      ok: false,
      status: 400,
      error: `不支持的音频格式（${resolvedMime}），仅支持 webm / mp4 / m4a / mp3 / ogg / wav / flac。`,
    };
  }

  const cleanBase64 = trimmed.replace(/\s+/g, '');
  if (!cleanBase64) {
    return { ok: false, status: 400, error: '缺少有效音频数据。' };
  }

  const decodedBytes = estimateBase64DecodedBytes(cleanBase64);
  if (decodedBytes > maxBytes) {
    const maxMb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
    return {
      ok: false,
      status: 413,
      error: `单次语音片段超过上限（最大 ${maxMb}MB），请分段控制在 90 秒以内后重试。`,
    };
  }

  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleanBase64) || cleanBase64.length % 4 === 1) {
    return { ok: false, status: 400, error: '音频 base64 编码格式无效。' };
  }

  return { ok: true, base64: cleanBase64, mimeType: resolvedMime, bytes: decodedBytes };
}

async function getOptionalAuthUser(req: express.Request): Promise<{ id: string } | null> {
  const sb = getSupabaseConfig();
  if (!sb.configured) return null;
  const authHeader = req.headers.authorization || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) return null;
  try {
    const admin = getAdminSupabase();
    const { data, error } = await admin.auth.getUser(match[1].trim());
    if (error || !data?.user) return null;
    return { id: data.user.id };
  } catch {
    return null;
  }
}

function sanitizeProvider(val: unknown): ProviderChoice {
  if (val === 'gemini' || val === 'openai_compatible') return val;
  return 'auto';
}

function parseSubjectParam(raw: unknown): string {
  return normalizeSubjectName(raw);
}

function wrapSubjectSchemaError(errMsg: string): string {
  const lower = (errMsg || '').toLowerCase();
  if (
    lower.includes('subject') &&
    (lower.includes('check constraint') || lower.includes('23514'))
  ) {
    return '数据库当前仍保留旧版三科目（数一/英一/408）约束限制。请前往「系统设置」复制并到 Supabase SQL Editor 执行最新版 supabase_schema.sql 迁移脚本，即可支持数二、英二、机械原理及任意自定义专业课。';
  }
  return errMsg;
}

function isMissingTableErr(
  err: { code?: string; message?: string } | null | undefined,
  tableName: string
): boolean {
  if (!err) return false;
  if (err.code === '42P01' || err.code === 'PGRST205') return true;
  const lower = (err.message || '').toLowerCase();
  return (
    lower.includes(tableName.toLowerCase()) &&
    (lower.includes('does not exist') || lower.includes('could not find'))
  );
}

async function loadUserSubjectProfile(userId: string): Promise<{
  presetId: string;
  subjects: SubjectConfig[];
  tableMissing: boolean;
  hasCustomProfile: boolean;
}> {
  try {
    const admin = getAdminSupabase();
    const { data, error } = await admin
      .from('user_subject_profiles')
      .select('preset_id, subjects_json')
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      if (isMissingTableErr(error, 'user_subject_profiles')) {
        return {
          presetId: DEFAULT_PRESET_ID,
          subjects: getDefaultSubjectConfigs(),
          tableMissing: true,
          hasCustomProfile: false,
        };
      }
      throw new Error(error.message);
    }

    if (!data) {
      return {
        presetId: DEFAULT_PRESET_ID,
        subjects: getDefaultSubjectConfigs(),
        tableMissing: false,
        hasCustomProfile: false,
      };
    }

    return {
      presetId: String(data.preset_id || DEFAULT_PRESET_ID),
      subjects: sanitizeSubjectConfigs(data.subjects_json),
      tableMissing: false,
      hasCustomProfile: true,
    };
  } catch {
    return {
      presetId: DEFAULT_PRESET_ID,
      subjects: getDefaultSubjectConfigs(),
      tableMissing: false,
      hasCustomProfile: false,
    };
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '50mb' }));

  const rateLimitWindowMs = parsePositiveIntEnv(
    process.env.RATE_LIMIT_WINDOW_MS,
    60_000,
    1_000,
    3_600_000
  );
  const heavyAiLimiter = createSlidingWindowRateLimiter({
    windowMs: rateLimitWindowMs,
    maxRequests: parsePositiveIntEnv(process.env.RATE_LIMIT_MAX_REQUESTS, 30, 1, 1000),
  });
  const ocrLimiter = createSlidingWindowRateLimiter({
    windowMs: rateLimitWindowMs,
    maxRequests: parsePositiveIntEnv(process.env.RATE_LIMIT_OCR_MAX_REQUESTS, 60, 1, 1000),
  });

  // Serve local pdf.js CMaps & standard fonts so PDF parsing never stalls on external CDNs
  app.use(
    '/pdfjs-cmaps',
    express.static(path.resolve(process.cwd(), 'node_modules/pdfjs-dist/cmaps'), {
      maxAge: '7d',
    })
  );
  app.use(
    '/pdfjs-fonts',
    express.static(path.resolve(process.cwd(), 'node_modules/pdfjs-dist/standard_fonts'), {
      maxAge: '7d',
    })
  );

  // ---------------------------------------------------------------------------
  // Public Config, Schema & Health Endpoints (Zero secrets exposed)
  // ---------------------------------------------------------------------------
  app.get('/healthz', (_req, res) => {
    // 供 Capacitor 本地等待页跨域探测服务是否已唤醒（无敏感信息）
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ ok: true, uptimeSec: Math.round(process.uptime()) });
  });

  type SchemaProbeFlags = {
    schemaReady: boolean;
    materialColsReady: boolean;
    gradingDraftsReady: boolean;
    essayGradingsReady: boolean;
    targetedReviewsReady: boolean;
    pastExamsReady: boolean;
    subjectProfilesReady: boolean;
    studyCenterReady: boolean;
    srsReady: boolean;
  };
  let cachedSchemaProbe: { flags: SchemaProbeFlags; expiresAt: number } | null = null;

  async function isCoreSchemaReady(): Promise<boolean> {
    const sb = getSupabaseConfig();
    if (!sb.configured) return false;
    if (cachedSchemaProbe && cachedSchemaProbe.expiresAt > Date.now()) {
      return cachedSchemaProbe.flags.schemaReady;
    }
    try {
      const admin = getAdminSupabase();
      const { error } = await admin.from('exams').select('id').limit(1);
      return !error;
    } catch {
      return false;
    }
  }

  app.get('/api/public-config', async (req, res) => {
    const sb = getSupabaseConfig();
    const llm = getLlmCapabilities();
    const forceFresh = req.query.fresh === '1';
    const authUser = await getOptionalAuthUser(req);

    let flags: SchemaProbeFlags = {
      schemaReady: false,
      materialColsReady: false,
      gradingDraftsReady: false,
      essayGradingsReady: false,
      targetedReviewsReady: false,
      pastExamsReady: false,
      subjectProfilesReady: false,
      studyCenterReady: false,
      srsReady: false,
    };
    let rawSchemaCheckError = '';

    if (sb.configured) {
      const now = Date.now();
      if (!forceFresh && cachedSchemaProbe && cachedSchemaProbe.expiresAt > now) {
        flags = cachedSchemaProbe.flags;
      } else {
        try {
          const admin = getAdminSupabase();
          const { error } = await admin.from('exams').select('id').limit(1);
          if (!error) {
            flags.schemaReady = true;
            const [
              matCheck,
              chunkCheck,
              draftCheck,
              essayCheck,
              reviewCheck,
              pastCheck,
              subjCheck,
              studyStatus,
              srsCheck,
            ] = await Promise.all([
              admin.from('materials').select('id, book_name, char_count').limit(1),
              admin.from('material_chunks').select('id, chapter').limit(1),
              admin.from('grading_drafts').select('id').limit(1),
              admin.from('essay_gradings').select('id').limit(1),
              admin.from('targeted_reviews').select('id').limit(1),
              admin.from('past_exam_papers').select('id').limit(1),
              admin.from('user_subject_profiles').select('user_id').limit(1),
              probeStudyCenterTables(),
              admin.from('knowledge_cards').select('id').limit(1),
            ]);
            flags.materialColsReady = !matCheck.error && !chunkCheck.error;
            flags.gradingDraftsReady = !draftCheck.error;
            flags.essayGradingsReady = !essayCheck.error;
            flags.targetedReviewsReady = !reviewCheck.error;
            flags.pastExamsReady = !pastCheck.error;
            flags.subjectProfilesReady = !subjCheck.error;
            flags.studyCenterReady = studyStatus.ready;
            flags.srsReady = !srsCheck.error;

            const allReady = Object.values(flags).every(Boolean);
            if (allReady) {
              cachedSchemaProbe = {
                flags,
                expiresAt: now + 120_000,
              };
            } else {
              cachedSchemaProbe = null;
            }
          } else {
            cachedSchemaProbe = null;
            rawSchemaCheckError = error.message;
          }
        } catch (err) {
          cachedSchemaProbe = null;
          flags.srsReady = false;
          rawSchemaCheckError = err instanceof Error ? err.message : '数据库连接检查失败';
        }
      }
    }

    if (rawSchemaCheckError) {
      console.warn('[public-config] schema check failed:', rawSchemaCheckError);
    }

    // 未登录时脱敏数据库检查错误与真实后端模型名称，仅保留前端运行所需的就绪状态与通用标签
    const schemaCheckError = rawSchemaCheckError
      ? authUser
        ? '数据库表结构或连接检查未通过，请确认已完成 Supabase 建表迁移。'
        : '数据库尚未初始化或连接检查未通过，请检查服务端环境变量并在 SQL Editor 执行建表脚本。'
      : '';

    const publicLlm = authUser
      ? {
          geminiReady: llm.geminiReady,
          customReady: llm.customReady,
          customTextModel: llm.customTextModel,
          customVisionModel: llm.customVisionModel,
          defaultProvider: llm.defaultProvider,
        }
      : {
          geminiReady: llm.geminiReady,
          customReady: llm.customReady,
          customTextModel: llm.customReady ? '第三方兼容模型' : '',
          customVisionModel: llm.customReady ? '第三方视觉模型' : '',
          defaultProvider: llm.defaultProvider,
        };

    res.json({
      supabaseConfigured: sb.configured,
      supabaseClientConfigured: sb.clientConfigured,
      supabaseUrl: sb.url,
      supabaseAnonKey: sb.anonKey,
      ...flags,
      flexibleSubjectsReady: flags.subjectProfilesReady,
      schemaCheckError,
      llm: publicLlm,
    });
  });

  app.get('/api/schema-sql', async (req, res) => {
    try {
      // 数据库就绪后要求登录鉴权，避免生产环境匿名暴露完整数据库表结构；
      // 首次初始化（schemaReady === false 或未配置 Supabase）时放行供 AuthGate 引导建表。
      const ready = await isCoreSchemaReady();
      if (ready) {
        const authUser = await getOptionalAuthUser(req);
        if (!authUser) {
          res.status(401).json({
            error: '数据库已完成初始化，请先登录账号后再读取建表 SQL 脚本。',
          });
          return;
        }
      }
      const schemaPath = path.resolve(process.cwd(), 'supabase_schema.sql');
      const sql = fs.readFileSync(schemaPath, 'utf-8');
      res.type('text/plain').send(sql);
    } catch {
      res.status(404).send('-- supabase_schema.sql not found');
    }
  });

  // ---------------------------------------------------------------------------
  // User Subject & Major Profile Configuration (Strict user_id Isolation)
  // ---------------------------------------------------------------------------
  app.get('/api/subjects', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const profile = await loadUserSubjectProfile(req.authUser!.id);
      res.json(profile);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取科目配置失败' });
    }
  });

  app.put('/api/subjects', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { presetId, subjects } = req.body as {
        presetId?: string;
        subjects?: unknown;
      };
      const cleanSubjects = sanitizeSubjectConfigs(subjects);
      const cleanPresetId = String(presetId || 'custom').trim().slice(0, 60) || 'custom';
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();

      const { error } = await admin.from('user_subject_profiles').upsert(
        {
          user_id: userId,
          preset_id: cleanPresetId,
          subjects_json: cleanSubjects,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id' }
      );

      if (error) {
        if (isMissingTableErr(error, 'user_subject_profiles')) {
          res.json({
            ok: true,
            presetId: cleanPresetId,
            subjects: cleanSubjects,
            tableMissing: true,
          });
          return;
        }
        throw new Error(error.message);
      }

      res.json({
        ok: true,
        presetId: cleanPresetId,
        subjects: cleanSubjects,
        tableMissing: false,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '保存科目配置失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Tab 1: Materials (RAG Ingestion) & Exam Generation
  // ---------------------------------------------------------------------------
  app.get('/api/materials', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const subject = parseSubjectParam(req.query.subject);
      let query = admin
        .from('materials')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .order('created_at', { ascending: false });

      if (subject) {
        query = query.eq('subject', subject);
      }

      const { data, error } = await query;
      if (error) throw new Error(error.message);
      res.json({ materials: data || [] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取教辅列表失败' });
    }
  });

  // Per-page scanned/formula PDF OCR via configured Vision model (original PDF never stored)
  app.post(
    '/api/materials/ocr-page',
    requireAuth,
    ocrLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const { imageBase64, mimeType, bookName, pageNum, providerChoice } = req.body as {
          imageBase64?: string;
          mimeType?: string;
          bookName?: string;
          pageNum?: number;
          providerChoice?: unknown;
        };

        const validated = validateImagePayload({
          rawBase64: imageBase64,
          mimeType,
          maxBytes: MAX_IMAGE_BYTES,
          fieldLabel: '页面图像',
        });
        if (!validated.ok) {
          res.status(validated.status).json({ error: validated.error });
          return;
        }

        const markdown = await ocrPdfPageImage({
          base64Image: validated.base64,
          mimeType: validated.mimeType,
          bookName: String(bookName || '考研教辅').slice(0, 80),
          pageNum: Math.max(1, Number(pageNum) || 1),
          provider: sanitizeProvider(providerChoice),
        });

        res.json({ markdown });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '页面识图提取失败';
        const status = msg.includes('503') ? 503 : msg.includes('429') ? 429 : 500;
        res.status(status).json({ error: msg });
      }
    }
  );

  // Multi-page batch OCR endpoint (cuts HTTP round-trips and Vision API calls in half)
  app.post(
    '/api/materials/ocr-batch',
    requireAuth,
    ocrLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const { pages, bookName, providerChoice } = req.body as {
          pages?: Array<{ pageNum?: number; imageBase64?: string; mimeType?: string }>;
          bookName?: string;
          providerChoice?: unknown;
        };

        if (!Array.isArray(pages) || pages.length === 0) {
          res.status(400).json({ error: '缺少批量页面图像数据。' });
          return;
        }
        if (pages.length > MAX_OCR_BATCH_PAGES) {
          res.status(400).json({
            error: `单次批量识图最多支持 ${MAX_OCR_BATCH_PAGES} 页，请分批提交。`,
          });
          return;
        }

        const validPages: Array<{ pageNum: number; base64Image: string; mimeType: string }> = [];
        let totalBytes = 0;

        for (let idx = 0; idx < Math.min(3, pages.length); idx++) {
          const p = pages[idx];
          if (!p) continue;
          const validated = validateImagePayload({
            rawBase64: p.imageBase64,
            mimeType: p.mimeType,
            maxBytes: MAX_IMAGE_BYTES,
            fieldLabel: `第 ${Math.max(1, Number(p.pageNum) || idx + 1)} 页图像`,
          });
          if (!validated.ok) {
            res.status(validated.status).json({ error: validated.error });
            return;
          }
          totalBytes += validated.bytes;
          if (totalBytes > MAX_OCR_BATCH_TOTAL_BYTES) {
            res.status(413).json({
              error: `批量识图总图片体积超过上限（最大 ${Math.round(
                MAX_OCR_BATCH_TOTAL_BYTES / (1024 * 1024)
              )}MB），请减少单次页数或降低分辨率。`,
            });
            return;
          }
          validPages.push({
            pageNum: Math.max(1, Number(p.pageNum) || idx + 1),
            base64Image: validated.base64,
            mimeType: validated.mimeType,
          });
        }

        if (validPages.length === 0) {
          res.status(400).json({ error: '未检测到有效的页面图像。' });
          return;
        }

        const results = await ocrPdfPageBatch({
          pages: validPages,
          bookName: String(bookName || '考研教辅').slice(0, 80),
          provider: sanitizeProvider(providerChoice),
        });

        res.json({ results });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '批量识图提取失败';
        const status = msg.includes('503') ? 503 : msg.includes('429') ? 429 : 500;
        res.status(status).json({ error: msg });
      }
    }
  );

  // Client-extracted Markdown/text ingestion (1200-1500 char blocks, zero binary stored)
  app.post('/api/materials/ingest-init', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { bookName, filename, subject, defaultChapter, fileType, summary } = req.body as {
        bookName?: string;
        filename?: string;
        subject?: string;
        defaultChapter?: string;
        fileType?: string;
        summary?: string;
      };

      const subj = parseSubjectParam(subject);
      if (!subj) {
        res.status(400).json({ error: '请先选择或填写有效科目名称。' });
        return;
      }
      const cleanBookName = String(bookName || filename || '')
        .replace(/\u0000/g, '')
        .trim();
      if (!cleanBookName) {
        res.status(400).json({ error: '请填写书名或文件名。' });
        return;
      }
      const cleanFilename = String(filename || cleanBookName).replace(/\u0000/g, '').trim();
      const cleanChapter =
        String(defaultChapter || '全书综合').replace(/\u0000/g, '').trim() || '全书综合';

      const admin = getAdminSupabase();
      const { data: materialRow, error: matErr } = await admin
        .from('materials')
        .insert({
          user_id: req.authUser!.id,
          filename: cleanFilename,
          book_name: cleanBookName,
          subject: subj,
          unit_tag: cleanChapter,
          file_type: String(fileType || 'pdf-text').slice(0, 24),
          chunk_count: 0,
          char_count: 0,
          summary: String(summary || '')
            .replace(/\s+/g, ' ')
            .replace(/\u0000/g, '')
            .slice(0, 180),
        })
        .select()
        .single();

      if (matErr || !materialRow) {
        throw new Error(wrapSubjectSchemaError(matErr?.message || '初始化教辅记录失败'));
      }

      res.json({ materialId: materialRow.id });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '初始化入库失败' });
    }
  });

  app.post('/api/materials/ingest-batch', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { materialId, chapter, textSegment, startIndex } = req.body as {
        materialId?: string;
        chapter?: string;
        textSegment?: string;
        startIndex?: number;
      };

      if (!materialId || typeof textSegment !== 'string') {
        res.status(400).json({ error: '缺少批次参数。' });
        return;
      }
      const cleanMaterialId = String(materialId).trim();
      if (!UUID_REGEX.test(cleanMaterialId)) {
        res.status(400).json({ error: '无效的教辅 ID。' });
        return;
      }
      if (textSegment.length > MAX_TEXT_SEGMENT_CHARS) {
        res.status(413).json({
          error: `单次文本切片超过长度上限（最大 ${MAX_TEXT_SEGMENT_CHARS.toLocaleString()} 字符），请拆分后分批上传。`,
        });
        return;
      }

      const admin = getAdminSupabase();
      const { data: materialRow, error: findErr } = await admin
        .from('materials')
        .select('*')
        .eq('id', cleanMaterialId)
        .eq('user_id', req.authUser!.id)
        .single();

      if (findErr || !materialRow) {
        res.status(404).json({ error: '未找到对应的教辅记录或无权操作。' });
        return;
      }

      const cleanChapter =
        String(chapter || materialRow.unit_tag || '未分章节')
          .replace(/\u0000/g, '')
          .trim() || '未分章节';

      const chunks = chunkDocument(textSegment, 1400, 120);
      if (chunks.length === 0) {
        res.json({ insertedCount: 0, insertedChars: 0, nextIndex: Number(startIndex) || 0 });
        return;
      }

      const baseIdx = Math.max(0, Number(startIndex) || 0);
      const batchChars = chunks.reduce((sum, c) => sum + c.content.length, 0);

      const chunkRecords = chunks.map((c) => ({
        user_id: req.authUser!.id,
        material_id: materialRow.id,
        subject: materialRow.subject,
        unit_tag: cleanChapter,
        chapter: cleanChapter,
        filename: materialRow.book_name || materialRow.filename,
        chunk_index: baseIdx + c.index,
        content: c.content,
        keywords: c.keywords,
      }));

      const insertPromises = [];
      for (let i = 0; i < chunkRecords.length; i += 250) {
        const batch = chunkRecords.slice(i, i + 250);
        insertPromises.push(
          admin.from('material_chunks').insert(batch).then(({ error: chunkErr }) => {
            if (chunkErr) {
              throw new Error(`切片入库失败：${chunkErr.message}`);
            }
          })
        );
      }
      await Promise.all(insertPromises);

      res.json({
        insertedCount: chunks.length,
        insertedChars: batchChars,
        nextIndex: baseIdx + chunks.length,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '批次切片写入失败' });
    }
  });

  app.post('/api/materials/ingest-finalize', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { materialId } = req.body as { materialId?: string };
      const cleanMaterialId = String(materialId || '').trim();
      if (!cleanMaterialId || !UUID_REGEX.test(cleanMaterialId)) {
        res.status(400).json({ error: '无效或缺少 materialId。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: materialRow, error } = await admin
        .from('materials')
        .select('*')
        .eq('id', cleanMaterialId)
        .eq('user_id', req.authUser!.id)
        .single();

      if (error || !materialRow) {
        res.status(404).json({ error: '未找到教辅记录。' });
        return;
      }

      // Authoritative count recalculation via PostgREST .range() pagination so >1000 chunks never truncate
      const { chunkCount: finalChunkCount, charCount: finalCharCount } =
        await summarizeMaterialChunks(admin, materialRow.id, req.authUser!.id);

      if (finalChunkCount <= 0) {
        await admin.from('materials').delete().eq('id', materialRow.id);
        res.status(400).json({ error: '未能从文件中提取到有效切片内容。' });
        return;
      }

      const { data: updatedMaterial, error: updErr } = await admin
        .from('materials')
        .update({ chunk_count: finalChunkCount, char_count: finalCharCount })
        .eq('id', materialRow.id)
        .eq('user_id', req.authUser!.id)
        .select()
        .single();

      if (updErr || !updatedMaterial) {
        throw new Error(updErr?.message || '更新教辅统计信息失败');
      }

      res.json({ material: updatedMaterial });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '完成入库失败' });
    }
  });

  app.get('/api/materials/:id/chapters', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const materialId = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(materialId)) {
        res.status(400).json({ error: '无效的教辅文档 ID。' });
        return;
      }
      const admin = getAdminSupabase();
      const { data: materialRow, error: matErr } = await admin
        .from('materials')
        .select('*')
        .eq('id', materialId)
        .eq('user_id', req.authUser!.id)
        .single();

      if (matErr || !materialRow) {
        res.status(404).json({ error: '未找到教辅文档。' });
        return;
      }

      const chapterMap = new Map<
        string,
        {
          chapter: string;
          chunkCount: number;
          charCount: number;
          chunks: Array<{ id: string; chunk_index: number; content: string }>;
        }
      >();

      for (let page = 0; page < MAX_MATERIAL_CHUNK_PAGES; page += 1) {
        const from = page * POSTGREST_PAGE_SIZE;
        const to = from + POSTGREST_PAGE_SIZE - 1;
        const { data: chunkRows, error: chunkErr } = await admin
          .from('material_chunks')
          .select('id, chapter, unit_tag, chunk_index, content')
          .eq('material_id', materialRow.id)
          .eq('user_id', req.authUser!.id)
          .order('chunk_index', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to);

        if (chunkErr) throw new Error(chunkErr.message);

        const rows = chunkRows || [];
        for (const row of rows) {
          const ch = (row.chapter || row.unit_tag || '未分章节').trim() || '未分章节';
          if (!chapterMap.has(ch)) {
            chapterMap.set(ch, {
              chapter: ch,
              chunkCount: 0,
              charCount: 0,
              chunks: [],
            });
          }
          const entry = chapterMap.get(ch)!;
          entry.chunkCount += 1;
          entry.charCount += (row.content || '').length;
          entry.chunks.push({
            id: row.id,
            chunk_index: row.chunk_index,
            content: row.content,
          });
        }

        if (rows.length < POSTGREST_PAGE_SIZE) {
          break;
        }
      }

      res.json({
        material: materialRow,
        chapters: Array.from(chapterMap.values()),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取章节列表失败' });
    }
  });

  app.delete('/api/materials/:id/chapters', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const materialId = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(materialId)) {
        res.status(400).json({ error: '无效的教辅文档 ID。' });
        return;
      }
      const { chapters } = req.body as { chapters?: string[] };
      if (!Array.isArray(chapters) || chapters.length === 0) {
        res.status(400).json({ error: '请先选择要删除的章节。' });
        return;
      }
      const normalizedChapters = Array.from(
        new Set(chapters.map((c) => String(c ?? '').trim()).filter(Boolean))
      );
      if (normalizedChapters.length === 0) {
        res.status(400).json({ error: '请先选择要删除的章节。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: materialRow, error: matErr } = await admin
        .from('materials')
        .select('*')
        .eq('id', materialId)
        .eq('user_id', req.authUser!.id)
        .single();

      if (matErr || !materialRow) {
        res.status(404).json({ error: '未找到教辅文档。' });
        return;
      }

      // 分页扫描切片并按与读取一致的语义（chapter || unit_tag || '未分章节'）匹配待删 ID，兼容旧数据仅填 unit_tag 的情况
      const targetChapterSet = new Set(normalizedChapters);
      const idsToDelete: string[] = [];

      for (let page = 0; page < MAX_MATERIAL_CHUNK_PAGES; page += 1) {
        const from = page * POSTGREST_PAGE_SIZE;
        const to = from + POSTGREST_PAGE_SIZE - 1;
        const { data: scanRows, error: scanErr } = await admin
          .from('material_chunks')
          .select('id, chapter, unit_tag')
          .eq('material_id', materialRow.id)
          .eq('user_id', req.authUser!.id)
          .order('id', { ascending: true })
          .range(from, to);

        if (scanErr) throw new Error(scanErr.message);

        const rows = scanRows || [];
        for (const row of rows) {
          const rawChapter = String(row.chapter || '').trim();
          const rawUnitTag = String(row.unit_tag || '').trim();
          const effectiveChapter = rawChapter || rawUnitTag || '未分章节';
          if (
            targetChapterSet.has(effectiveChapter) ||
            (rawChapter !== '' && targetChapterSet.has(rawChapter)) ||
            ((!rawChapter || rawChapter === '未分章节') &&
              rawUnitTag !== '' &&
              targetChapterSet.has(rawUnitTag))
          ) {
            idsToDelete.push(String(row.id));
          }
        }

        if (rows.length < POSTGREST_PAGE_SIZE) {
          break;
        }
      }

      for (let i = 0; i < idsToDelete.length; i += CHUNK_DELETE_BATCH_SIZE) {
        const idBatch = idsToDelete.slice(i, i + CHUNK_DELETE_BATCH_SIZE);
        const { error: delErr } = await admin
          .from('material_chunks')
          .delete()
          .eq('material_id', materialRow.id)
          .eq('user_id', req.authUser!.id)
          .in('id', idBatch);

        if (delErr) throw new Error(delErr.message);
      }

      // Recalculate remaining chunk_count and char_count via paginated scan
      const { chunkCount: newChunkCount, charCount: newCharCount } =
        await summarizeMaterialChunks(admin, materialRow.id, req.authUser!.id);

      if (newChunkCount === 0) {
        await admin
          .from('materials')
          .delete()
          .eq('id', materialRow.id)
          .eq('user_id', req.authUser!.id);
        res.json({ deletedBook: true, chunkCount: 0, charCount: 0 });
        return;
      }

      await admin
        .from('materials')
        .update({ chunk_count: newChunkCount, char_count: newCharCount })
        .eq('id', materialRow.id)
        .eq('user_id', req.authUser!.id);

      res.json({
        deletedBook: false,
        chunkCount: newChunkCount,
        charCount: newCharCount,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除指定章节失败' });
    }
  });

  app.delete('/api/materials/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const materialId = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(materialId)) {
        res.status(400).json({ error: '无效的教辅文档 ID。' });
        return;
      }
      const admin = getAdminSupabase();
      const { error } = await admin
        .from('materials')
        .delete()
        .eq('id', materialId)
        .eq('user_id', req.authUser!.id);

      if (error) throw new Error(error.message);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除教辅失败' });
    }
  });

  app.get('/api/exams', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const { data: exams, error } = await admin
        .from('exams')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .neq('units', '手动录入')
        .order('created_at', { ascending: false });

      if (error) throw new Error(error.message);
      res.json({ exams: exams || [] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取试卷列表失败' });
    }
  });

  app.get('/api/exams/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const examId = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(examId)) {
        res.status(400).json({ error: '无效的试卷 ID。' });
        return;
      }
      const admin = getAdminSupabase();
      const { data: exam, error: examErr } = await admin
        .from('exams')
        .select('*')
        .eq('id', examId)
        .eq('user_id', req.authUser!.id)
        .single();

      if (examErr || !exam) {
        res.status(404).json({ error: '未找到该试卷。' });
        return;
      }

      const { data: questions, error: qErr } = await admin
        .from('questions')
        .select('*')
        .eq('exam_id', exam.id)
        .eq('user_id', req.authUser!.id)
        .order('q_num', { ascending: true });

      if (qErr) throw new Error(qErr.message);
      res.json({ exam, questions: questions || [] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取试卷详情失败' });
    }
  });

  app.patch('/api/exams/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const examId = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(examId)) {
        res.status(400).json({ error: '无效的试卷 ID。' });
        return;
      }

      const rawTitle = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
      if (!rawTitle) {
        res.status(400).json({ error: '试卷大标题不能为空。' });
        return;
      }
      if (rawTitle.length > 160) {
        res.status(400).json({ error: '试卷大标题请控制在 160 字以内。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: exam, error } = await admin
        .from('exams')
        .update({ title: rawTitle })
        .eq('id', examId)
        .eq('user_id', req.authUser!.id)
        .select('*')
        .single();

      if (error || !exam) {
        res.status(404).json({ error: error?.message || '未找到该试卷或无权修改。' });
        return;
      }

      res.json({ exam });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '更新试卷标题失败' });
    }
  });

  app.post('/api/exams/bulk-delete', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const rawIds = Array.isArray(req.body?.examIds) ? req.body.examIds : [];
      const validIds = Array.from(
        new Set(
          rawIds
            .map((v: unknown) => String(v || '').trim())
            .filter((v: string) => UUID_REGEX.test(v))
        )
      ) as string[];

      if (validIds.length === 0) {
        res.status(400).json({ error: '请选择至少一份有效试卷进行删除。' });
        return;
      }
      if (validIds.length > 50) {
        res.status(400).json({ error: '单次最多支持批量删除 50 份试卷。' });
        return;
      }

      const admin = getAdminSupabase();
      const userId = req.authUser!.id;

      // Cascade clean grading drafts (ignore if grading_drafts table isn't migrated yet)
      const { error: draftErr } = await admin
        .from('grading_drafts')
        .delete()
        .in('exam_id', validIds)
        .eq('user_id', userId);
      if (draftErr && !draftErr.message.includes('grading_drafts')) {
        throw new Error(draftErr.message);
      }

      // Explicitly clean linked questions (which cascades to wrong_questions)
      const { error: qErr } = await admin
        .from('questions')
        .delete()
        .in('exam_id', validIds)
        .eq('user_id', userId);
      if (qErr) throw new Error(qErr.message);

      const { data: deletedRows, error: examErr } = await admin
        .from('exams')
        .delete()
        .in('id', validIds)
        .eq('user_id', userId)
        .select('id');

      if (examErr) throw new Error(examErr.message);
      const deletedIds = (deletedRows || []).map((row) => String(row.id));
      res.json({ ok: true, deletedIds, deletedCount: deletedIds.length });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '批量删除试卷失败' });
    }
  });

  app.delete('/api/exams/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const examId = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(examId)) {
        res.status(400).json({ error: '无效的试卷 ID。' });
        return;
      }
      const admin = getAdminSupabase();
      const { error } = await admin
        .from('exams')
        .delete()
        .eq('id', examId)
        .eq('user_id', req.authUser!.id);

      if (error) throw new Error(error.message);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除试卷失败' });
    }
  });

  interface ExamGenJobState {
    id: string;
    userId: string;
    status: 'running' | 'done' | 'error' | 'cancelled';
    stageIndex: number;
    stageLabel: string;
    pct: number;
    result?: Awaited<ReturnType<typeof generateExamWorkflow>>;
    errorMessage?: string;
    abortController?: AbortController;
    createdAt: number;
    updatedAt: number;
  }

  const examGenJobStore = new Map<string, ExamGenJobState>();

  function pruneOldExamJobs() {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, job] of examGenJobStore.entries()) {
      if (job.updatedAt < cutoff) {
        if (job.status === 'running') {
          job.abortController?.abort();
        }
        job.abortController = undefined;
        examGenJobStore.delete(id);
      }
    }
  }

  async function buildExamWorkflowInput(userId: string, body: Record<string, unknown>) {
    const {
      subject,
      subjectConfig,
      units,
      materialIds,
      durationMin,
      difficulty,
      questionCount,
      allocationMode,
      questionCounts,
      useWeb,
      mode,
      reviewStrategy,
      wrongQuestionIds,
      usePastExams,
      pastExamYears,
      providerChoice,
    } = body;

    const subj = parseSubjectParam(subject);
    if (!subj) {
      throw new Error('请选择有效科目。');
    }

    const validMode: '单元测验' | '错题回顾' | '错题重练' | '全书考核' | '查漏验收' =
      mode === '错题回顾' ||
      mode === '错题重练' ||
      mode === '全书考核' ||
      mode === '查漏验收'
        ? mode
        : '单元测验';

    const cleanUnits =
      String(units || '').trim().slice(0, 500) ||
      (validMode === '错题回顾'
        ? '历史错题回顾'
        : validMode === '全书考核'
        ? '全书考核（真题对标）'
        : '全书（已入库全部内容）');

    const parsedCounts =
      questionCounts && typeof questionCounts === 'object' && !Array.isArray(questionCounts)
        ? (questionCounts as Record<string, number>)
        : undefined;

    const cleanPastYears = Array.isArray(pastExamYears)
      ? pastExamYears
          .map((y) => Math.round(Number(y)))
          .filter((y) => Number.isFinite(y) && y >= 1995 && y <= 2035)
          .slice(0, 10)
      : undefined;

    let cleanMaterialIds: string[] | undefined;
    if (Array.isArray(materialIds) && materialIds.length > 0) {
      const normalized = materialIds.map((v) => String(v || '').trim());
      if (normalized.some((id) => !UUID_REGEX.test(id))) {
        throw new Error('包含无效的教辅 ID。');
      }
      cleanMaterialIds = normalized;
    }

    let cleanWrongQuestionIds: string[] | undefined;
    if (Array.isArray(wrongQuestionIds) && wrongQuestionIds.length > 0) {
      const normalized = wrongQuestionIds.map((v) => String(v || '').trim());
      if (normalized.some((id) => !UUID_REGEX.test(id))) {
        throw new Error('包含无效的错题 ID。');
      }
      cleanWrongQuestionIds = normalized;
    }

    const profile = await loadUserSubjectProfile(userId);
    const mergedConfigs = [...profile.subjects];
    if (subjectConfig && typeof subjectConfig === 'object') {
      const sanitizedOne = sanitizeSubjectConfigs([subjectConfig])[0];
      if (sanitizedOne) {
        const idx = mergedConfigs.findIndex((s) => s.name === sanitizedOne.name);
        if (idx >= 0) mergedConfigs[idx] = sanitizedOne;
        else mergedConfigs.push(sanitizedOne);
      }
    }

    return {
      userId,
      subject: subj,
      subjectConfigs: mergedConfigs,
      units: cleanUnits,
      materialIds: cleanMaterialIds,
      durationMin: Math.max(15, Math.min(240, Number(durationMin) || 90)),
      difficulty: (difficulty === '基础' || difficulty === '真题' ? difficulty : '强化') as
        | '基础'
        | '强化'
        | '真题',
      questionCount: questionCount ? Number(questionCount) : undefined,
      allocationMode: (allocationMode === 'custom' ? 'custom' : 'auto') as 'auto' | 'custom',
      questionCounts: parsedCounts,
      useWeb: Boolean(useWeb),
      mode: validMode,
      reviewStrategy: (reviewStrategy === 'variant' ? 'variant' : 'original') as
        | 'original'
        | 'variant',
      wrongQuestionIds: cleanWrongQuestionIds,
      usePastExams: Boolean(usePastExams),
      pastExamYears: cleanPastYears && cleanPastYears.length > 0 ? cleanPastYears : undefined,
      providerChoice: sanitizeProvider(providerChoice),
    };
  }

  app.post(
    '/api/exams/generate',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const workflowInput = await buildExamWorkflowInput(
          req.authUser!.id,
          (req.body || {}) as Record<string, unknown>
        );
        const result = await generateExamWorkflow(workflowInput);
        res.json(result);
      } catch (err) {
        const msg = wrapSubjectSchemaError(err instanceof Error ? err.message : '智能出卷失败');
        const status =
          msg.includes('请选择有效科目') || msg.includes('包含无效的') ? 400 : 500;
        res.status(status).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/exams/generate-async',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        pruneOldExamJobs();
        const workflowInput = await buildExamWorkflowInput(
          req.authUser!.id,
          (req.body || {}) as Record<string, unknown>
        );

        const jobId = crypto.randomUUID();
        const now = Date.now();
        const abortController = new AbortController();
        const job: ExamGenJobState = {
          id: jobId,
          userId: req.authUser!.id,
          status: 'running',
          stageIndex: 0,
          stageLabel: '检索本地教辅与考纲资料...',
          pct: 12,
          abortController,
          createdAt: now,
          updatedAt: now,
        };
        examGenJobStore.set(jobId, job);

        setImmediate(async () => {
          try {
            const result = await generateExamWorkflow({
              ...workflowInput,
              signal: abortController.signal,
              onProgress: (info) => {
                if (job.status === 'cancelled' || abortController.signal.aborted) return;
                job.stageIndex = info.stageIndex;
                job.stageLabel = info.stageLabel;
                job.pct = info.pct;
                job.updatedAt = Date.now();
              },
            });
            if (job.status === 'cancelled' || abortController.signal.aborted) {
              job.status = 'cancelled';
              job.stageLabel = '已取消试卷生成';
              job.updatedAt = Date.now();
              return;
            }
            job.status = 'done';
            job.stageIndex = 3;
            job.stageLabel = '试卷生成完成';
            job.pct = 100;
            job.result = result;
            job.updatedAt = Date.now();
          } catch (err) {
            if (
              job.status === 'cancelled' ||
              abortController.signal.aborted ||
              isAbortError(err)
            ) {
              job.status = 'cancelled';
              job.stageLabel = '已取消试卷生成';
              job.updatedAt = Date.now();
              return;
            }
            job.status = 'error';
            job.errorMessage = wrapSubjectSchemaError(
              err instanceof Error ? err.message : '智能出卷失败'
            );
            job.updatedAt = Date.now();
          } finally {
            job.abortController = undefined;
          }
        });

        res.status(202).json({
          jobId: job.id,
          status: job.status,
          stageIndex: job.stageIndex,
          stageLabel: job.stageLabel,
          pct: job.pct,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '启动出卷任务失败';
        const status =
          msg.includes('请选择有效科目') || msg.includes('包含无效的') ? 400 : 500;
        res.status(status).json({ error: msg });
      }
    }
  );

  app.get('/api/exams/jobs/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    pruneOldExamJobs();
    const jobId = String(req.params.id || '').trim();
    if (!UUID_REGEX.test(jobId)) {
      res.status(400).json({ error: '无效的出卷任务 ID。' });
      return;
    }

    const job = examGenJobStore.get(jobId);
    if (!job || job.userId !== req.authUser!.id) {
      res.status(404).json({
        error: '服务端刚才发生重启或任务已过期，出卷任务已中断，请点击重试。',
        restarted: true,
      });
      return;
    }

    if (job.status === 'done' && job.result) {
      res.json({
        jobId: job.id,
        status: job.status,
        stageIndex: job.stageIndex,
        stageLabel: job.stageLabel,
        pct: job.pct,
        result: job.result,
      });
      return;
    }

    if (job.status === 'error') {
      res.json({
        jobId: job.id,
        status: job.status,
        stageIndex: job.stageIndex,
        stageLabel: job.stageLabel,
        pct: job.pct,
        errorMessage: job.errorMessage || '智能出卷失败',
      });
      return;
    }

    if (job.status === 'cancelled') {
      res.json({
        jobId: job.id,
        status: job.status,
        stageIndex: job.stageIndex,
        stageLabel: job.stageLabel || '已取消试卷生成',
        pct: job.pct,
      });
      return;
    }

    res.json({
      jobId: job.id,
      status: job.status,
      stageIndex: job.stageIndex,
      stageLabel: job.stageLabel,
      pct: job.pct,
    });
  });

  const handleCancelExamGenJob = (req: AuthenticatedRequest, res: express.Response) => {
    pruneOldExamJobs();
    const jobId = String(req.params.id || '').trim();
    if (!UUID_REGEX.test(jobId)) {
      res.status(400).json({ error: '无效的出卷任务 ID。' });
      return;
    }

    const job = examGenJobStore.get(jobId);
    if (!job || job.userId !== req.authUser!.id) {
      res.status(404).json({ error: '未找到该出卷任务或任务已过期。' });
      return;
    }

    if (job.status === 'running') {
      job.status = 'cancelled';
      job.stageLabel = '已取消试卷生成';
      job.updatedAt = Date.now();
      job.abortController?.abort();
      job.abortController = undefined;
    }

    res.json({
      ok: true,
      jobId: job.id,
      status: job.status,
      stageLabel: job.stageLabel,
    });
  };

  app.delete('/api/exams/generate-jobs/:id', requireAuth, handleCancelExamGenJob);
  app.delete('/api/exams/jobs/:id', requireAuth, handleCancelExamGenJob);

  // ---------------------------------------------------------------------------
  // Tab 2: Answer Grading (Text Steps or Optional Handwritten Photo)
  // ---------------------------------------------------------------------------
  app.post(
    '/api/grade',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const { questionId, answerText, imageBase64, mimeType, providerChoice } = req.body as {
          questionId?: string;
          answerText?: string;
          imageBase64?: string;
          mimeType?: string;
          providerChoice?: unknown;
        };

        const cleanQuestionId = String(questionId || '').trim();
        if (!cleanQuestionId) {
          res.status(400).json({ error: '请选择要批改的题目。' });
          return;
        }
        if (!UUID_REGEX.test(cleanQuestionId)) {
          res.status(400).json({ error: '无效的题目 ID。' });
          return;
        }

        const cleanAnswerText = typeof answerText === 'string' ? answerText.trim() : '';
        if (cleanAnswerText.length > MAX_ANSWER_TEXT_CHARS) {
          res.status(413).json({
            error: `作答文本过长（上限 ${MAX_ANSWER_TEXT_CHARS.toLocaleString()} 字符），请精简后重试。`,
          });
          return;
        }

        let validatedImg: { base64: string; mimeType: string } | undefined;
        if (imageBase64) {
          const check = validateImagePayload({
            rawBase64: imageBase64,
            mimeType,
            maxBytes: MAX_IMAGE_BYTES,
            fieldLabel: '答题照片',
          });
          if (!check.ok) {
            res.status(check.status).json({ error: check.error });
            return;
          }
          validatedImg = { base64: check.base64, mimeType: check.mimeType };
        }

        if (!cleanAnswerText && !validatedImg) {
          res.status(400).json({ error: '请输入你的作答内容，或上传手写答题照片。' });
          return;
        }

        const profile = await loadUserSubjectProfile(req.authUser!.id);
        const result = await gradeAnswerWorkflow({
          userId: req.authUser!.id,
          questionId: cleanQuestionId,
          subjectConfigs: profile.subjects,
          answerText: cleanAnswerText || undefined,
          imageBase64: validatedImg?.base64,
          mimeType: validatedImg?.mimeType,
          providerChoice: sanitizeProvider(providerChoice),
        });

        res.json(result);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : '作答批改失败' });
      }
    }
  );

  // Persistent Grading Drafts (gracefully falls back to client sessionStorage if table not migrated yet)
  app.get('/api/grading-drafts', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const examId = typeof req.query.examId === 'string' ? req.query.examId.trim() : '';
      if (!examId) {
        res.status(400).json({ error: '缺少 examId 参数。' });
        return;
      }
      if (!UUID_REGEX.test(examId)) {
        res.status(400).json({ error: '无效的试卷 ID。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data, error } = await admin
        .from('grading_drafts')
        .select('draft_json, updated_at')
        .eq('user_id', req.authUser!.id)
        .eq('exam_id', examId)
        .maybeSingle();

      if (error) {
        if (error.code === '42P01' || error.code === 'PGRST205' || error.message.includes('grading_drafts')) {
          res.json({ draft: null, tableMissing: true });
          return;
        }
        throw new Error(error.message);
      }

      res.json({ draft: data?.draft_json || null, updatedAt: data?.updated_at || null });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取批改草稿失败' });
    }
  });

  app.put('/api/grading-drafts', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { examId, draft } = req.body as { examId?: string; draft?: unknown };
      const cleanExamId = String(examId || '').trim();
      if (!cleanExamId || !draft || typeof draft !== 'object') {
        res.status(400).json({ error: '缺少草稿参数。' });
        return;
      }
      if (!UUID_REGEX.test(cleanExamId)) {
        res.status(400).json({ error: '无效的试卷 ID。' });
        return;
      }

      const admin = getAdminSupabase();
      const { error } = await admin.from('grading_drafts').upsert(
        {
          user_id: req.authUser!.id,
          exam_id: cleanExamId,
          draft_json: draft,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'user_id,exam_id' }
      );

      if (error) {
        if (error.code === '42P01' || error.code === 'PGRST205' || error.message.includes('grading_drafts')) {
          res.json({ ok: true, tableMissing: true });
          return;
        }
        throw new Error(error.message);
      }

      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '保存批改草稿失败' });
    }
  });

  // Exam Submissions (Scorecards for all graded exams, including full-score questions)
  app.post('/api/exam-submissions', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const {
        examId,
        subject,
        source,
        totalQuestions,
        correctCount,
        totalScore,
        maxScore,
        accuracyPct,
        durationSeconds,
        perQuestion,
      } = (req.body || {}) as {
        examId?: unknown;
        subject?: unknown;
        source?: unknown;
        totalQuestions?: unknown;
        correctCount?: unknown;
        totalScore?: unknown;
        maxScore?: unknown;
        accuracyPct?: unknown;
        durationSeconds?: unknown;
        perQuestion?: unknown;
      };

      const subj = parseSubjectParam(subject);
      if (!subj) {
        res.status(400).json({ error: '请选择有效科目。' });
        return;
      }

      let cleanExamId: string | null = null;
      if (examId !== undefined && examId !== null && examId !== '') {
        const trimmedExamId = String(examId).trim();
        if (!UUID_REGEX.test(trimmedExamId)) {
          res.status(400).json({ error: '无效的试卷 ID。' });
          return;
        }
        cleanExamId = trimmedExamId;
      }

      const parseNumericField = (
        raw: unknown,
        label: string,
        min: number,
        max: number,
        options?: { integer?: boolean; roundDecimals?: number }
      ): { ok: true; value: number } | { ok: false; error: string } => {
        if (raw === undefined || raw === null || raw === '') {
          return { ok: false, error: `缺少有效的${label}。` };
        }
        const num = Number(raw);
        if (!Number.isFinite(num) || num < min || num > max) {
          return { ok: false, error: `${label}必须为 ${min} 至 ${max} 之间的有效数字。` };
        }
        if (options?.integer) {
          return { ok: true, value: Math.round(num) };
        }
        if (options?.roundDecimals !== undefined) {
          const factor = 10 ** options.roundDecimals;
          return { ok: true, value: Math.round(num * factor) / factor };
        }
        return { ok: true, value: num };
      };

      const totalQuestionsCheck = parseNumericField(totalQuestions, '总题数', 0, 1000, {
        integer: true,
      });
      if (!totalQuestionsCheck.ok) {
        res.status(400).json({ error: totalQuestionsCheck.error });
        return;
      }

      const correctCountCheck = parseNumericField(correctCount, '答对题数', 0, 1000, {
        integer: true,
      });
      if (!correctCountCheck.ok) {
        res.status(400).json({ error: correctCountCheck.error });
        return;
      }

      const totalScoreCheck = parseNumericField(totalScore, '实际得分', 0, 10000, {
        roundDecimals: 2,
      });
      if (!totalScoreCheck.ok) {
        res.status(400).json({ error: totalScoreCheck.error });
        return;
      }

      const maxScoreCheck = parseNumericField(maxScore, '试卷满分', 0, 10000, {
        roundDecimals: 2,
      });
      if (!maxScoreCheck.ok) {
        res.status(400).json({ error: maxScoreCheck.error });
        return;
      }

      let cleanAccuracyPct: number | null = null;
      if (accuracyPct !== undefined && accuracyPct !== null && accuracyPct !== '') {
        const accCheck = parseNumericField(accuracyPct, '正确率', 0, 100, {
          roundDecimals: 2,
        });
        if (!accCheck.ok) {
          res.status(400).json({ error: accCheck.error });
          return;
        }
        cleanAccuracyPct = accCheck.value;
      } else if (accuracyPct === undefined || accuracyPct === '') {
        if (totalQuestionsCheck.value > 0) {
          cleanAccuracyPct = Math.min(
            100,
            Math.max(
              0,
              Math.round((correctCountCheck.value / totalQuestionsCheck.value) * 10000) / 100
            )
          );
        } else if (maxScoreCheck.value > 0) {
          cleanAccuracyPct = Math.min(
            100,
            Math.max(0, Math.round((totalScoreCheck.value / maxScoreCheck.value) * 10000) / 100)
          );
        }
      }

      let cleanDurationSeconds = 0;
      if (durationSeconds !== undefined && durationSeconds !== null && durationSeconds !== '') {
        const durCheck = parseNumericField(durationSeconds, '作答时长', 0, 86400, {
          integer: true,
        });
        if (!durCheck.ok) {
          res.status(400).json({ error: durCheck.error });
          return;
        }
        cleanDurationSeconds = durCheck.value;
      }

      const cleanPerQuestion = Array.isArray(perQuestion) ? perQuestion.slice(0, 500) : [];
      const validSource: 'vision_grader' | 'exam_generator' | 'sheet_grader' | 'manual' =
        source === 'vision_grader' ||
        source === 'exam_generator' ||
        source === 'sheet_grader' ||
        source === 'manual'
          ? source
          : 'manual';

      const admin = getAdminSupabase();
      if (cleanExamId) {
        const { data: examRow, error: examCheckErr } = await admin
          .from('exams')
          .select('id')
          .eq('id', cleanExamId)
          .eq('user_id', req.authUser!.id)
          .maybeSingle();

        if (examCheckErr) throw new Error(examCheckErr.message);
        if (!examRow) {
          res.status(404).json({ error: '未找到对应的试卷或无权关联。' });
          return;
        }
      }

      const insertPayload = {
        user_id: req.authUser!.id,
        exam_id: cleanExamId,
        subject: subj,
        source: validSource,
        total_questions: totalQuestionsCheck.value,
        correct_count: correctCountCheck.value,
        total_score: totalScoreCheck.value,
        max_score: maxScoreCheck.value,
        accuracy_pct: cleanAccuracyPct,
        duration_seconds: cleanDurationSeconds,
        per_question_json: cleanPerQuestion,
      };

      let { data: submission, error } = await admin
        .from('exam_submissions')
        .insert(insertPayload)
        .select('*')
        .single();

      if (
        error &&
        validSource === 'sheet_grader' &&
        (error.code === '23514' || /source/i.test(error.message))
      ) {
        const retry = await admin
          .from('exam_submissions')
          .insert({ ...insertPayload, source: 'vision_grader' })
          .select('*')
          .single();
        submission = retry.data;
        error = retry.error;
      }

      if (error) {
        if (isMissingTableErr(error, 'exam_submissions')) {
          res.status(503).json({
            error:
              '数据库尚未创建「exam_submissions」表，请先在 Supabase SQL Editor 执行最新迁移脚本。',
          });
          return;
        }
        throw new Error(error.message);
      }

      res.json({ submission });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '保存交卷成绩单失败' });
    }
  });

  app.get('/api/exam-submissions', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const subject = parseSubjectParam(req.query.subject);
      const rawLimit = req.query.limit;
      const parsedLimit =
        typeof rawLimit === 'string' && rawLimit.trim() !== '' ? Number(rawLimit) : NaN;
      const limit = Number.isFinite(parsedLimit)
        ? Math.max(1, Math.min(200, Math.round(parsedLimit)))
        : 50;

      let query = admin
        .from('exam_submissions')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .order('created_at', { ascending: false })
        .limit(limit);

      if (subject) {
        query = query.eq('subject', subject);
      }

      const { data, error } = await query;
      if (error) {
        if (isMissingTableErr(error, 'exam_submissions')) {
          res.json({ submissions: [], tableMissing: true });
          return;
        }
        throw new Error(error.message);
      }

      res.json({ submissions: data || [] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取交卷成绩单失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Tab 3: Wrong Questions Notebook & Variant Re-Practice Exam
  // ---------------------------------------------------------------------------
  app.get('/api/wrong-questions', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const subject = parseSubjectParam(req.query.subject);
      const status = typeof req.query.status === 'string' ? req.query.status : '';

      let query = admin
        .from('wrong_questions')
        .select('*, questions(id, exam_id, q_num, q_type, knowledge_point, difficulty, stem, options_json, answer, analysis)')
        .eq('user_id', req.authUser!.id)
        .order('created_at', { ascending: false });

      if (subject) {
        query = query.eq('subject', subject);
      }
      if (status === '待巩固' || status === '已重练' || status === '已掌握') {
        query = query.eq('mastery_status', status);
      }

      const { data, error } = await query;
      if (error) throw new Error(error.message);

      // Generate short-lived signed URLs for handwritten answer images
      const enriched = await Promise.all(
        (data || []).map(async (item) => {
          let signedImageUrl = '';
          if (item.user_image_path) {
            const { data: signed } = await admin.storage
              .from('kaoyan-uploads')
              .createSignedUrl(item.user_image_path, 3600);
            signedImageUrl = signed?.signedUrl || '';
          }
          return {
            ...item,
            signed_image_url: signedImageUrl,
          };
        })
      );

      res.json({ wrongQuestions: enriched });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取错题本失败' });
    }
  });

  app.patch('/api/wrong-questions/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const wrongId = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(wrongId)) {
        res.status(400).json({ error: '无效的错题记录 ID。' });
        return;
      }

      const { mastery_status, error_reason } = req.body as {
        mastery_status?: string;
        error_reason?: string;
      };

      const updates: Record<string, string> = {};
      if (mastery_status !== undefined) {
        if (
          mastery_status !== '待巩固' &&
          mastery_status !== '已重练' &&
          mastery_status !== '已掌握'
        ) {
          res.status(400).json({ error: '无效的掌握状态。' });
          return;
        }
        updates.mastery_status = mastery_status;
      }

      if (error_reason !== undefined) {
        const cleanReason = String(error_reason).trim().slice(0, 60);
        if (!cleanReason) {
          res.status(400).json({ error: '错误分类标签不能为空。' });
          return;
        }
        updates.error_reason = cleanReason;
      }

      if (Object.keys(updates).length === 0) {
        res.status(400).json({ error: '请提供要更新的状态或错因分类。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data, error } = await admin
        .from('wrong_questions')
        .update(updates)
        .eq('id', wrongId)
        .eq('user_id', req.authUser!.id)
        .select('*, questions(id, exam_id, q_num, q_type, knowledge_point, difficulty, stem, options_json, answer, analysis)')
        .single();

      if (error) throw new Error(error.message);
      res.json({ wrongQuestion: data });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '更新错题信息失败' });
    }
  });

  app.delete('/api/wrong-questions/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的错题记录 ID。' });
        return;
      }

      const userId = req.authUser!.id;
      const admin = getAdminSupabase();

      const { data: target, error: findErr } = await admin
        .from('wrong_questions')
        .select('id, question_id, user_image_path')
        .eq('id', id)
        .eq('user_id', userId)
        .maybeSingle();

      if (findErr) throw new Error(findErr.message);
      if (!target) {
        res.status(404).json({ error: '未找到该错题记录或已被删除。' });
        return;
      }

      const { error: delErr } = await admin
        .from('wrong_questions')
        .delete()
        .eq('id', id)
        .eq('user_id', userId);

      if (delErr) throw new Error(delErr.message);

      if (target.user_image_path) {
        await admin.storage.from('kaoyan-uploads').remove([target.user_image_path]).catch(() => {});
      }

      // Clean up orphaned question row if it came from a manual-wrong container exam
      if (target.question_id) {
        const { data: qRow } = await admin
          .from('questions')
          .select('id, exam_id, exams(units)')
          .eq('id', target.question_id)
          .eq('user_id', userId)
          .maybeSingle();
        const examUnits = (qRow?.exams as { units?: string } | null)?.units;
        if (qRow && examUnits === '手动录入') {
          try {
            await admin
              .from('questions')
              .delete()
              .eq('id', qRow.id)
              .eq('user_id', userId);
          } catch {
            // Non-blocking orphan cleanup
          }
        }
      }

      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除错题失败' });
    }
  });

  // Helper: Diagnose student's thought process & auto-classify error category
  async function diagnoseWrongThought(params: {
    subject: string;
    stem: string;
    answer: string;
    analysis: string;
    knowledgePoint: string;
    thoughtProcess: string;
    providerChoice?: ProviderChoice;
  }) {
    const systemInstruction = `你是考研【${params.subject}】思维诊断与错因归类专家。
请阅读原题干、参考答案解析（如有）与学生填写的「解题思路与错误过程」，完成两件事：
1. 针对学生卡壳或误判的那一步，给出清晰、精准、可落地的纠正反馈（数学/工科公式用 LaTeX $...$ 或 $$...$$，代码用代码块）。
2. 自动提炼最准确的错因主分类（必须从以下标签中选一个最匹配的：概念混淆 | 计算失误 | 边界遗漏 | 审题偏差 | 步骤缺失 | 方法低效 | 知识盲区）并写一句避坑提示。
必须严格返回合法 JSON：
{
  "errorCategory": "概念混淆",
  "feedback": "分点阐述错在哪里、正确切入思路及防错验证点",
  "pitfallNote": "一句话精炼避坑笔记",
  "refinedKnowledgePoint": "核心考点名称（若原考点明确则保持一致）"
}`;

    const prompt = `【科目】：${params.subject}
【原考点】：${params.knowledgePoint || '综合考点'}
【题干】：
${params.stem}
${params.answer && params.answer !== '纸质作答 / 待核对参考答案' ? `\n【参考答案】：${params.answer}` : ''}
${params.analysis ? `\n【已知解析】：${params.analysis}` : ''}

【学生填写的解题思路与错误过程】：
${params.thoughtProcess}

请严格按 JSON 输出诊断反馈与错因分类：`;

    const res = await generateJson<{
      errorCategory?: string;
      feedback?: string;
      pitfallNote?: string;
      refinedKnowledgePoint?: string;
    }>({
      systemInstruction,
      prompt,
      provider: params.providerChoice,
    });

    return {
      errorCategory: String(res.data?.errorCategory || '概念混淆').trim().slice(0, 30),
      feedback: String(res.data?.feedback || '').trim(),
      pitfallNote: String(res.data?.pitfallNote || '').trim(),
      refinedKnowledgePoint: String(res.data?.refinedKnowledgePoint || params.knowledgePoint || '综合考点')
        .trim()
        .slice(0, 80),
      usedProvider: res.usedProvider,
    };
  }

  // Submit or update student's thought process on a wrong question for AI diagnosis & auto-tagging
  app.post(
    '/api/wrong-questions/:id/diagnose',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const wrongId = String(req.params.id || '').trim();
        if (!UUID_REGEX.test(wrongId)) {
          res.status(400).json({ error: '无效的错题记录 ID。' });
          return;
        }

        const { thoughtProcess, providerChoice } = req.body as {
          thoughtProcess?: string;
          providerChoice?: unknown;
        };

        const cleanThought = String(thoughtProcess || '').trim();
        if (!cleanThought) {
          res.status(400).json({ error: '请先输入你的解题思路或卡壳出错过程。' });
          return;
        }
        if (cleanThought.length > MAX_THOUGHT_PROCESS_CHARS) {
          res.status(413).json({
            error: `解题思路文本过长（上限 ${MAX_THOUGHT_PROCESS_CHARS.toLocaleString()} 字符），请精简后重试。`,
          });
          return;
        }

        const admin = getAdminSupabase();
        const { data: row, error: findErr } = await admin
          .from('wrong_questions')
          .select('*, questions!wrong_questions_question_id_fkey(id, q_type, knowledge_point, stem, answer, analysis)')
          .eq('id', wrongId)
          .eq('user_id', req.authUser!.id)
          .single();

      if (findErr || !row) {
        res.status(404).json({ error: '未找到该错题记录或无权操作。' });
        return;
      }

      const q = (row.questions || {}) as {
        knowledge_point?: string;
        stem?: string;
        answer?: string;
        analysis?: string;
      };

      const diagnosis = await diagnoseWrongThought({
        subject: String(row.subject || '数学一'),
        stem: q.stem || row.unit_tag || '错题记录',
        answer: q.answer || '',
        analysis: q.analysis || '',
        knowledgePoint: q.knowledge_point || row.unit_tag || '',
        thoughtProcess: cleanThought,
        providerChoice: sanitizeProvider(providerChoice),
      });

      const mergedFeedback = [
        `【我的解题思路与错误过程】\n${cleanThought}`,
        `【AI 思路诊断与纠偏（${diagnosis.usedProvider} · 分类：${diagnosis.errorCategory}）】\n${diagnosis.feedback}`,
      ].join('\n\n');

      // Try saving optional thought_process column; gracefully omit if production DB hasn't migrated column yet
      let updatedRow: Record<string, unknown> | null = null;
      const firstAttempt = await admin
        .from('wrong_questions')
        .update({
          error_reason: diagnosis.errorCategory,
          ai_feedback: mergedFeedback,
          thought_process: cleanThought,
        })
        .eq('id', row.id)
        .eq('user_id', req.authUser!.id)
        .select('*, questions(id, exam_id, q_num, q_type, knowledge_point, difficulty, stem, options_json, answer, analysis)')
        .single();

      if (firstAttempt.error && firstAttempt.error.message.includes('thought_process')) {
        const fallbackAttempt = await admin
          .from('wrong_questions')
          .update({
            error_reason: diagnosis.errorCategory,
            ai_feedback: mergedFeedback,
          })
          .eq('id', row.id)
          .eq('user_id', req.authUser!.id)
          .select('*, questions(id, exam_id, q_num, q_type, knowledge_point, difficulty, stem, options_json, answer, analysis)')
          .single();
        if (fallbackAttempt.error) throw new Error(fallbackAttempt.error.message);
        updatedRow = fallbackAttempt.data;
      } else if (firstAttempt.error) {
        throw new Error(firstAttempt.error.message);
      } else {
        updatedRow = firstAttempt.data;
      }

      await upsertWeakPoint({
        userId: req.authUser!.id,
        subject: String(row.subject || '数学一'),
        subModule: row.unit_tag || '错题思路复盘',
        knowledgePoint: diagnosis.refinedKnowledgePoint,
        pitfallNote: `[${diagnosis.errorCategory}] ${diagnosis.pitfallNote || cleanThought.slice(0, 80)}`,
        deltaMastery: -5,
      });

      res.json({
        wrongQuestion: updatedRow,
        diagnosis,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'AI 思路诊断失败' });
    }
  });

  // Shared executor for both synchronous repractice & background async repractice jobs
  async function executeRepracticeWorkflow(params: {
    userId: string;
    wrongQuestionIds: string[];
    providerChoice: ProviderChoice;
    signal?: AbortSignal;
  }) {
    if (params.signal?.aborted) {
      const err = new Error('任务已取消');
      err.name = 'AbortError';
      throw err;
    }

    const admin = getAdminSupabase();
    const { data: rows, error } = await admin
      .from('wrong_questions')
      .select('*, questions!wrong_questions_question_id_fkey(knowledge_point, stem, q_type)')
      .eq('user_id', params.userId)
      .in('id', params.wrongQuestionIds);

    if (error || !rows || rows.length === 0) {
      throw new Error('未找到选中的错题记录。');
    }

    const targetSubject = String(rows[0].subject || '数学一');
    const profile = await loadUserSubjectProfile(params.userId);
    const points = Array.from(
      new Set(
        rows.map(
          (r) =>
            (r.questions as { knowledge_point?: string } | null)?.knowledge_point ||
            r.unit_tag ||
            '高频错题'
        )
      )
    ).join('、');

    const extraGuidance = rows
      .map(
        (r, i) =>
          `错题 ${i + 1}（考点：${
            (r.questions as { knowledge_point?: string } | null)?.knowledge_point || ''
          }，错因：${r.error_reason}）：\n原题：${(
            (r.questions as { stem?: string } | null)?.stem || ''
          ).slice(0, 260)}`
      )
      .join('\n\n');

    const orderedSourceIds = rows.map((r) => String(r.id));
    const sourceWrongMeta = rows.map((r) => ({
      id: String(r.id),
      knowledgePoint:
        (r.questions as { knowledge_point?: string } | null)?.knowledge_point ||
        r.unit_tag ||
        '',
    }));

    const generated = await generateExamWorkflow({
      userId: params.userId,
      subject: targetSubject,
      subjectConfigs: profile.subjects,
      units: points,
      durationMin: Math.max(30, rows.length * 15),
      difficulty: '强化',
      questionCount: Math.min(10, Math.max(3, rows.length * 2)),
      useWeb: true,
      mode: '错题重练',
      wrongQuestionIds: orderedSourceIds,
      sourceWrongMeta,
      providerChoice: params.providerChoice,
      signal: params.signal,
      extraGuidance: `请针对以下学生历史错题与易错根因，设计“同源考点变式题”，改变题设条件或设问角度以检验是否真正掌握：\n${extraGuidance}`,
    });

    if (params.signal?.aborted) {
      const err = new Error('任务已取消');
      err.name = 'AbortError';
      throw err;
    }

    await admin
      .from('wrong_questions')
      .update({ mastery_status: '已重练' })
      .eq('user_id', params.userId)
      .in('id', params.wrongQuestionIds);

    return generated;
  }

  // In-memory store synced with optional Supabase background_jobs table so tab switches & refreshes survive
  interface ServerJobState {
    id: string;
    userId: string;
    job_type: 'repractice';
    status: 'running' | 'done' | 'error' | 'cancelled';
    title: string;
    wrongQuestionIds: string[];
    examId?: string;
    examTitle?: string;
    questionCount?: number;
    errorMessage?: string;
    abortController?: AbortController;
    updatedAtMs: number;
    created_at: string;
    updated_at: string;
  }

  const jobStore = new Map<string, ServerJobState>();

  function pruneOldRepracticeJobs() {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, job] of jobStore.entries()) {
      if (job.updatedAtMs < cutoff) {
        if (job.status === 'running') {
          job.abortController?.abort();
        }
        job.abortController = undefined;
        jobStore.delete(id);
      }
    }
  }

  function serializeRepracticeJob(job: ServerJobState) {
    const { userId: _uid, abortController: _ac, updatedAtMs: _ts, ...rest } = job;
    return rest;
  }

  async function persistJobRecord(job: ServerJobState) {
    try {
      const admin = getAdminSupabase();
      const dbStatus = job.status === 'cancelled' ? 'error' : job.status;
      await admin.from('background_jobs').upsert({
        id: job.id,
        user_id: job.userId,
        job_type: job.job_type,
        status: dbStatus,
        title: job.title,
        payload_json: { wrongQuestionIds: job.wrongQuestionIds },
        result_json: job.examId
          ? {
              examId: job.examId,
              examTitle: job.examTitle,
              questionCount: job.questionCount,
            }
          : {},
        error_message:
          job.errorMessage || (job.status === 'cancelled' ? '已取消后台变式任务' : ''),
        created_at: job.created_at,
        updated_at: job.updated_at,
      });
    } catch {
      // Gracefully fall back to in-memory store if background_jobs SQL has not been applied yet
    }
  }

  app.post(
    '/api/jobs/repractice',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        pruneOldRepracticeJobs();
        const { wrongQuestionIds, providerChoice } = req.body as {
          wrongQuestionIds?: string[];
          providerChoice?: unknown;
        };
        if (!Array.isArray(wrongQuestionIds) || wrongQuestionIds.length === 0) {
          res.status(400).json({ error: '请先勾选至少一道错题。' });
          return;
        }

        const cleanIds = wrongQuestionIds.map((id) => String(id || '').trim());
        if (cleanIds.some((id) => !UUID_REGEX.test(id))) {
          res.status(400).json({ error: '包含无效的错题记录 ID。' });
          return;
        }

        const nowMs = Date.now();
        const now = new Date(nowMs).toISOString();
        const abortController = new AbortController();
        const job: ServerJobState = {
          id: crypto.randomUUID(),
          userId: req.authUser!.id,
          job_type: 'repractice',
          status: 'running',
          title: `同源变式重练卷（${cleanIds.length} 道错题）`,
          wrongQuestionIds: cleanIds,
          abortController,
          updatedAtMs: nowMs,
          created_at: now,
          updated_at: now,
        };
        jobStore.set(job.id, job);
        await persistJobRecord(job);

        const chosenProvider = sanitizeProvider(providerChoice);
        setImmediate(async () => {
          try {
            const generated = await executeRepracticeWorkflow({
              userId: job.userId,
              wrongQuestionIds: job.wrongQuestionIds,
              providerChoice: chosenProvider,
              signal: abortController.signal,
            });
            if (job.status === 'cancelled' || abortController.signal.aborted) {
              job.status = 'cancelled';
              job.errorMessage = '已取消后台变式任务';
              job.updatedAtMs = Date.now();
              job.updated_at = new Date(job.updatedAtMs).toISOString();
              await persistJobRecord(job);
              return;
            }
            job.status = 'done';
            job.examId = generated.exam.id;
            job.examTitle = generated.exam.title;
            job.questionCount = generated.questions.length;
            job.updatedAtMs = Date.now();
            job.updated_at = new Date(job.updatedAtMs).toISOString();
            await persistJobRecord(job);
          } catch (err) {
            if (
              job.status === 'cancelled' ||
              abortController.signal.aborted ||
              isAbortError(err)
            ) {
              job.status = 'cancelled';
              job.errorMessage = '已取消后台变式任务';
              job.updatedAtMs = Date.now();
              job.updated_at = new Date(job.updatedAtMs).toISOString();
              await persistJobRecord(job);
              return;
            }
            job.status = 'error';
            job.errorMessage = err instanceof Error ? err.message : '生成变式重练卷失败';
            job.updatedAtMs = Date.now();
            job.updated_at = new Date(job.updatedAtMs).toISOString();
            await persistJobRecord(job);
          } finally {
            job.abortController = undefined;
          }
        });

        res.status(202).json({
          job: serializeRepracticeJob(job),
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : '启动后台变式任务失败' });
      }
    }
  );

  app.get('/api/jobs', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      pruneOldRepracticeJobs();
      const userId = req.authUser!.id;
      const merged = new Map<string, ServerJobState>();

      for (const j of jobStore.values()) {
        if (j.userId === userId) merged.set(j.id, j);
      }

      try {
        const admin = getAdminSupabase();
        const { data, error } = await admin
          .from('background_jobs')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .limit(10);
        if (!error && Array.isArray(data)) {
          for (const row of data) {
            if (!merged.has(row.id)) {
              const payload = (row.payload_json || {}) as { wrongQuestionIds?: string[] };
              const result = (row.result_json || {}) as {
                examId?: string;
                examTitle?: string;
                questionCount?: number;
              };
              merged.set(row.id, {
                id: row.id,
                userId,
                job_type: 'repractice',
                status: row.status,
                title: row.title,
                wrongQuestionIds: payload.wrongQuestionIds || [],
                examId: result.examId,
                examTitle: result.examTitle,
                questionCount: result.questionCount,
                errorMessage: row.error_message || undefined,
                updatedAtMs: Date.parse(row.updated_at || '') || Date.now(),
                created_at: row.created_at,
                updated_at: row.updated_at,
              });
            }
          }
        }
      } catch {
        // Ignore if background_jobs table doesn't exist yet
      }

      const jobs = Array.from(merged.values())
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
        .slice(0, 10)
        .map(serializeRepracticeJob);

      res.json({ jobs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '查询后台任务失败' });
    }
  });

  app.get('/api/jobs/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      pruneOldRepracticeJobs();
      const jobId = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(jobId)) {
        res.status(400).json({ error: '无效的后台任务 ID。' });
        return;
      }

      const userId = req.authUser!.id;
      const mem = jobStore.get(jobId);
      if (mem && mem.userId === userId) {
        res.json({ job: serializeRepracticeJob(mem) });
        return;
      }

      const admin = getAdminSupabase();
      const { data: row, error } = await admin
        .from('background_jobs')
        .select('*')
        .eq('id', jobId)
        .eq('user_id', userId)
        .maybeSingle();

      if (error || !row) {
        res.status(404).json({ error: '未找到该后台任务。' });
        return;
      }

      const payload = (row.payload_json || {}) as { wrongQuestionIds?: string[] };
      const result = (row.result_json || {}) as {
        examId?: string;
        examTitle?: string;
        questionCount?: number;
      };
      res.json({
        job: {
          id: row.id,
          job_type: 'repractice',
          status: row.status,
          title: row.title,
          wrongQuestionIds: payload.wrongQuestionIds || [],
          examId: result.examId,
          examTitle: result.examTitle,
          questionCount: result.questionCount,
          errorMessage: row.error_message || undefined,
          created_at: row.created_at,
          updated_at: row.updated_at,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '获取任务详情失败' });
    }
  });

  app.delete('/api/jobs/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      pruneOldRepracticeJobs();
      const jobId = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(jobId)) {
        res.status(400).json({ error: '无效的后台任务 ID。' });
        return;
      }

      const job = jobStore.get(jobId);
      if (!job || job.userId !== req.authUser!.id) {
        res.status(404).json({ error: '未找到该后台任务或任务已过期。' });
        return;
      }

      if (job.status === 'running') {
        job.status = 'cancelled';
        job.errorMessage = '已取消后台变式任务';
        job.updatedAtMs = Date.now();
        job.updated_at = new Date(job.updatedAtMs).toISOString();
        job.abortController?.abort();
        job.abortController = undefined;
        await persistJobRecord(job);
      }

      res.json({ ok: true, job: serializeRepracticeJob(job) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '取消后台任务失败' });
    }
  });

  app.post(
    '/api/wrong-questions/repractice',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const { wrongQuestionIds, providerChoice } = req.body as {
          wrongQuestionIds?: string[];
          providerChoice?: unknown;
        };
        if (!Array.isArray(wrongQuestionIds) || wrongQuestionIds.length === 0) {
          res.status(400).json({ error: '请先勾选至少一道错题。' });
          return;
        }
        const cleanIds = wrongQuestionIds.map((id) => String(id || '').trim());
        if (cleanIds.some((id) => !UUID_REGEX.test(id))) {
          res.status(400).json({ error: '包含无效的错题记录 ID。' });
          return;
        }

        const generated = await executeRepracticeWorkflow({
          userId: req.authUser!.id,
          wrongQuestionIds: cleanIds,
          providerChoice: sanitizeProvider(providerChoice),
        });

        res.json(generated);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : '生成变式重练卷失败' });
      }
    }
  );

  // Extract structured wrong-question fields from a photo screenshot
  app.post(
    '/api/wrong-questions/extract-image',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const { subject, imageBase64, mimeType, providerChoice } = req.body as {
          subject?: string;
          imageBase64?: string;
          mimeType?: string;
          providerChoice?: unknown;
        };

        const subj = parseSubjectParam(subject) || '数学一';
        const validatedImg = validateImagePayload({
          rawBase64: imageBase64,
          mimeType,
          maxBytes: MAX_IMAGE_BYTES,
          fieldLabel: '题目图片',
        });
        if (!validatedImg.ok) {
          res.status(validatedImg.status).json({ error: validatedImg.error });
          return;
        }

        const visionRes = await generateWithVision({
          systemInstruction: `你是考研【${subj}】错题录入整理助手。请精准识别图片中的题目与已知解答/笔记，整理为规范文本（数学/工科公式使用 LaTeX $...$ / $$...$$，代码使用代码块）。
必须严格返回合法 JSON：
{
  "stem": "完整清晰的题干文本（含选项，如有）",
  "knowledgePoint": "核心考点名称（简明精准，15字以内）",
  "answer": "参考答案（若图片中未包含可留空或简写）",
  "analysis": "解题思路或已知解析（若图片中未包含可留空）"
}`,
          prompt: `请识别这张考研【${subj}】错题图片，提取题干、核心考点及答案解析（如有）：`,
          base64Data: validatedImg.base64,
          mimeType: validatedImg.mimeType,
          provider: sanitizeProvider(providerChoice),
          jsonMode: true,
        });

        const parsed = parseJsonSafely<{
          stem?: string;
          knowledgePoint?: string;
          answer?: string;
          analysis?: string;
        }>(visionRes.text);

        res.json({
          stem: parsed.stem || '',
          knowledgePoint: parsed.knowledgePoint || '',
          answer: parsed.answer || '',
          analysis: parsed.analysis || '',
          usedProvider: visionRes.usedProvider,
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : '拍照识图提取错题失败' });
      }
    }
  );

  // Manual Wrong Question Entry (zero-answer entry supported; optional thoughtProcess triggers AI diagnosis & auto-tagging)
  app.post(
    '/api/wrong-questions/manual',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const {
          subject,
          unitTag,
          knowledgePoint,
          qType,
          stem,
          answer,
          analysis,
          errorReason,
          thoughtProcess,
          providerChoice,
          imageBase64,
          mimeType,
        } = req.body as {
          subject?: string;
          unitTag?: string;
          knowledgePoint?: string;
          qType?: string;
          stem?: string;
          answer?: string;
          analysis?: string;
          errorReason?: string;
          thoughtProcess?: string;
          providerChoice?: unknown;
          imageBase64?: string;
          mimeType?: string;
        };

        const subj = parseSubjectParam(subject);
        if (!subj) {
          res.status(400).json({ error: '请选择或填写有效科目。' });
          return;
        }

        const cleanStem = String(stem || '').trim();
        if (!cleanStem) {
          res.status(400).json({ error: '请填写或提取错题题干内容。' });
          return;
        }
        if (cleanStem.length > MAX_WRONG_FIELD_CHARS) {
          res.status(413).json({
            error: `错题题干过长（上限 ${MAX_WRONG_FIELD_CHARS.toLocaleString()} 字符），请精简后重试。`,
          });
          return;
        }
        if (typeof answer === 'string' && answer.length > MAX_WRONG_FIELD_CHARS) {
          res.status(413).json({
            error: `参考答案过长（上限 ${MAX_WRONG_FIELD_CHARS.toLocaleString()} 字符）。`,
          });
          return;
        }
        if (typeof analysis === 'string' && analysis.length > MAX_WRONG_FIELD_CHARS) {
          res.status(413).json({
            error: `解析内容过长（上限 ${MAX_WRONG_FIELD_CHARS.toLocaleString()} 字符）。`,
          });
          return;
        }
        const rawThought = String(thoughtProcess || '').trim();
        if (rawThought.length > MAX_THOUGHT_PROCESS_CHARS) {
          res.status(413).json({
            error: `解题思路过长（上限 ${MAX_THOUGHT_PROCESS_CHARS.toLocaleString()} 字符）。`,
          });
          return;
        }

        let validatedManualImg: { base64: string; mimeType: string } | undefined;
        if (imageBase64) {
          const check = validateImagePayload({
            rawBase64: imageBase64,
            mimeType,
            maxBytes: MAX_IMAGE_BYTES,
            fieldLabel: '错题附图',
          });
          if (!check.ok) {
            res.status(check.status).json({ error: check.error });
            return;
          }
          validatedManualImg = { base64: check.base64, mimeType: check.mimeType };
        }

        let cleanKnowledge = String(knowledgePoint || unitTag || '手动录入考点').trim().slice(0, 80);
        const cleanUnit = String(unitTag || cleanKnowledge || '手动录入').trim().slice(0, 80);
        const cleanAnswer = String(answer || '').trim() || '纸质作答 / 待核对参考答案';
        const cleanAnalysis =
          String(analysis || '').trim() || '手动录入错题，建议补充解题思路调用 AI 诊断或直接生成同源变式重练。';
        let cleanReason = String(errorReason || '重点复盘').trim().slice(0, 60);
        const cleanThought = rawThought;
        const cleanQType = String(qType || '综合题').trim().slice(0, 24);

      let aiFeedbackBlock = `【手动录入错题】\n考点：${cleanKnowledge}\n错因归类：${cleanReason}`;
      let diagnosisPitfall = `手动录入错题（${cleanReason}）：${cleanStem.slice(0, 90)}`;

      if (cleanThought) {
        try {
          const diag = await diagnoseWrongThought({
            subject: subj,
            stem: cleanStem,
            answer: cleanAnswer,
            analysis: cleanAnalysis,
            knowledgePoint: cleanKnowledge,
            thoughtProcess: cleanThought,
            providerChoice: sanitizeProvider(providerChoice),
          });
          if (!errorReason || errorReason === '重点复盘' || errorReason === '手动录入重点复盘') {
            cleanReason = diag.errorCategory || cleanReason;
          }
          if (!knowledgePoint && diag.refinedKnowledgePoint) {
            cleanKnowledge = diag.refinedKnowledgePoint;
          }
          aiFeedbackBlock = [
            `【我的解题思路与错误过程】\n${cleanThought}`,
            `【AI 思路诊断与纠偏（${diag.usedProvider} · 分类：${cleanReason}）】\n${diag.feedback}`,
          ].join('\n\n');
          diagnosisPitfall = `[${cleanReason}] ${diag.pitfallNote || cleanThought.slice(0, 80)}`;
        } catch {
          aiFeedbackBlock = `【我的解题思路与错误过程】\n${cleanThought}\n\n【说明】错题已归档，可随时在错题卡片中点击「AI 诊断与归类」补充分析。`;
        }
      }

      const admin = getAdminSupabase();

      // Deduplicate identical manual wrong stems within the same subject to save DB rows/storage
      const normStem = cleanStem.replace(/\s+/g, '').toLowerCase();
      const { data: existingWrongs } = await admin
        .from('wrong_questions')
        .select('id, error_reason, mastery_status, ai_feedback, questions!wrong_questions_question_id_fkey(id, stem)')
        .eq('user_id', req.authUser!.id)
        .eq('subject', subj)
        .order('created_at', { ascending: false })
        .limit(80);

      const matchedDup = (existingWrongs || []).find((w) => {
        const st = String((w.questions as { stem?: string } | null)?.stem || '')
          .replace(/\s+/g, '')
          .toLowerCase();
        return Boolean(st) && st === normStem;
      });

      if (matchedDup) {
        const { data: updatedDup, error: dupErr } = await admin
          .from('wrong_questions')
          .update({
            mastery_status: '待巩固',
            error_reason: cleanReason,
            ai_feedback: cleanThought ? aiFeedbackBlock : matchedDup.ai_feedback,
            ...(cleanThought ? { thought_process: cleanThought } : {}),
          })
          .eq('id', matchedDup.id)
          .eq('user_id', req.authUser!.id)
          .select('*, questions(id, exam_id, q_num, q_type, knowledge_point, difficulty, stem, options_json, answer, analysis)')
          .single();

        if (!dupErr && updatedDup) {
          await safeEnqueueReviewSchedule({
            userId: req.authUser!.id,
            sourceType: 'wrong_question',
            sourceId: updatedDup.id,
          });
          await upsertWeakPoint({
            userId: req.authUser!.id,
            subject: subj,
            subModule: cleanUnit,
            knowledgePoint: cleanKnowledge,
            pitfallNote: diagnosisPitfall,
            deltaMastery: -5,
          });
          res.json({
            wrongQuestion: updatedDup,
            question: updatedDup.questions,
            deduplicated: true,
          });
          return;
        }
      }

      // Lazily find or create a container exam for manual wrong-book entries (no SQL schema migration required)
      const containerTitle = `手动录入错题集（${subj}）`;
      let { data: containerExam } = await admin
        .from('exams')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .eq('subject', subj)
        .eq('units', '手动录入')
        .maybeSingle();

      if (!containerExam) {
        const { data: createdExam, error: examErr } = await admin
          .from('exams')
          .insert({
            user_id: req.authUser!.id,
            title: containerTitle,
            subject: subj,
            units: '手动录入',
            mode: '错题回顾',
            difficulty: '强化',
            duration_min: 60,
            knowledge_checklist: [],
            web_sources: [],
          })
          .select()
          .single();

        if (examErr || !createdExam) {
          throw new Error(wrapSubjectSchemaError(examErr?.message || '初始化手动错题容器失败'));
        }
        containerExam = createdExam;
      }

      const { data: lastQ } = await admin
        .from('questions')
        .select('q_num')
        .eq('exam_id', containerExam.id)
        .order('q_num', { ascending: false })
        .limit(1)
        .maybeSingle();

      const nextQNum = (lastQ?.q_num || 0) + 1;

      const { data: insertedQuestion, error: qErr } = await admin
        .from('questions')
        .insert({
          user_id: req.authUser!.id,
          exam_id: containerExam.id,
          q_num: nextQNum,
          q_type: cleanQType,
          knowledge_point: cleanKnowledge,
          difficulty: '强化',
          score_points: 10,
          stem: cleanStem,
          options_json: null,
          answer: cleanAnswer,
          analysis: cleanAnalysis,
        })
        .select()
        .single();

      if (qErr || !insertedQuestion) {
        throw new Error(qErr?.message || '保存错题题干失败');
      }

      let storedImagePath = '';
      if (validatedManualImg) {
        const ext = validatedManualImg.mimeType.includes('png')
          ? 'png'
          : validatedManualImg.mimeType.includes('webp')
          ? 'webp'
          : 'jpg';
        const filePath = `${req.authUser!.id}/manual-wrong/${Date.now()}_${insertedQuestion.id}.${ext}`;
        const { error: upErr } = await admin.storage
          .from('kaoyan-uploads')
          .upload(filePath, Buffer.from(validatedManualImg.base64, 'base64'), {
            contentType: validatedManualImg.mimeType,
            upsert: false,
          });
        if (!upErr) storedImagePath = filePath;
      }

      const baseInsertPayload = {
        user_id: req.authUser!.id,
        question_id: insertedQuestion.id,
        subject: subj,
        unit_tag: cleanUnit,
        user_image_path: storedImagePath,
        score: 0,
        max_score: 10,
        ai_feedback: aiFeedbackBlock,
        error_reason: cleanReason,
        mastery_status: '待巩固' as const,
      };

      let wrongRow = null;
      const firstInsert = await admin
        .from('wrong_questions')
        .insert({ ...baseInsertPayload, thought_process: cleanThought })
        .select()
        .single();

      if (firstInsert.error && firstInsert.error.message.includes('thought_process')) {
        const retryInsert = await admin
          .from('wrong_questions')
          .insert(baseInsertPayload)
          .select()
          .single();
        if (retryInsert.error || !retryInsert.data) {
          throw new Error(retryInsert.error?.message || '写入错题本失败');
        }
        wrongRow = retryInsert.data;
      } else if (firstInsert.error || !firstInsert.data) {
        throw new Error(firstInsert.error?.message || '写入错题本失败');
      } else {
        wrongRow = firstInsert.data;
      }

      if (wrongRow?.id) {
        await safeEnqueueReviewSchedule({
          userId: req.authUser!.id,
          sourceType: 'wrong_question',
          sourceId: wrongRow.id,
        });
      }

      await upsertWeakPoint({
        userId: req.authUser!.id,
        subject: subj,
        subModule: cleanUnit,
        knowledgePoint: cleanKnowledge,
        pitfallNote: diagnosisPitfall,
        deltaMastery: -8,
      });

      res.json({ wrongQuestion: wrongRow, question: insertedQuestion });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '手动录入错题失败' });
    }
  });

  // Bulk Mark Questions from Generated Exam Paper / Grader into Wrong Book (zero-answer required)
  app.post('/api/wrong-questions/bulk-from-exam', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { examId, questionIds, errorReason } = req.body as {
        examId?: string;
        questionIds?: string[];
        errorReason?: string;
      };

      const cleanExamId = String(examId || '').trim();
      if (!cleanExamId || !Array.isArray(questionIds) || questionIds.length === 0) {
        res.status(400).json({ error: '请先勾选至少一道试卷题目。' });
        return;
      }
      if (!UUID_REGEX.test(cleanExamId)) {
        res.status(400).json({ error: '无效的试卷 ID。' });
        return;
      }
      const cleanQuestionIds = questionIds.map((qid) => String(qid || '').trim());
      if (cleanQuestionIds.some((qid) => !UUID_REGEX.test(qid))) {
        res.status(400).json({ error: '包含无效的题目 ID。' });
        return;
      }

      const admin = getAdminSupabase();
      const { data: exam, error: examErr } = await admin
        .from('exams')
        .select('*')
        .eq('id', cleanExamId)
        .eq('user_id', req.authUser!.id)
        .single();

      if (examErr || !exam) {
        res.status(404).json({ error: '未找到对应试卷或无权操作。' });
        return;
      }

      const { data: questions, error: qErr } = await admin
        .from('questions')
        .select('*')
        .eq('exam_id', exam.id)
        .eq('user_id', req.authUser!.id)
        .in('id', cleanQuestionIds);

      if (qErr || !questions || questions.length === 0) {
        res.status(404).json({ error: '未找到选中的题目。' });
        return;
      }

      const { data: existingRows } = await admin
        .from('wrong_questions')
        .select('question_id')
        .eq('user_id', req.authUser!.id)
        .in('question_id', cleanQuestionIds);

      const existingSet = new Set((existingRows || []).map((r) => r.question_id));
      const toInsert = questions.filter((q) => !existingSet.has(q.id));
      const cleanReason = String(errorReason || '纸质作答直接标错').trim().slice(0, 60);

      if (toInsert.length > 0) {
        const rows = toInsert.map((q) => ({
          user_id: req.authUser!.id,
          question_id: q.id,
          subject: exam.subject,
          unit_tag: q.knowledge_point || exam.units || '阶段测验',
          user_image_path: '',
          score: 0,
          max_score: Number(q.score_points) || 10,
          ai_feedback: `【已从试卷《${exam.title}》第 ${q.q_num} 题一键加入（免填答案）】\n考查重点：${q.knowledge_point || exam.units}\n可在错题本卡片中补充你的「解题思路与错误过程」获取 AI 诊断与自动归类。`,
          error_reason: cleanReason,
          mastery_status: '待巩固',
        }));

        const { data: insertedRows, error: insErr } = await admin
          .from('wrong_questions')
          .insert(rows)
          .select('id');
        if (insErr) {
          throw new Error(`批量写入错题本失败：${insErr.message}`);
        }

        for (const inserted of insertedRows || []) {
          await safeEnqueueReviewSchedule({
            userId: req.authUser!.id,
            sourceType: 'wrong_question',
            sourceId: inserted.id,
          });
        }

        for (const q of toInsert) {
          await upsertWeakPoint({
            userId: req.authUser!.id,
            subject: exam.subject,
            subModule: exam.units || '阶段测验',
            knowledgePoint: q.knowledge_point || '核心考点',
            pitfallNote: `从试卷《${exam.title}》第 ${q.q_num} 题直接标错待巩固（${cleanReason}）`,
            deltaMastery: -8,
          });
        }
      }

      res.json({
        addedCount: toInsert.length,
        skippedCount: questions.length - toInsert.length,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '批量标记错题失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Custom PWA App Icon Storage & Dynamic Web App Manifest (for PWABuilder / iOS)
  // ---------------------------------------------------------------------------
  app.get('/api/pwa/icon', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const { data: files } = await admin.storage
        .from('kaoyan-uploads')
        .list(`${userId}/pwa-icons`, { limit: 10 });

      const hasCustomIcon = Array.isArray(files) && files.some((f) => f.name === '192.png');
      const version =
        files?.find((f) => f.name === '192.png')?.updated_at ||
        files?.find((f) => f.name === '192.png')?.created_at ||
        Date.now().toString();
      const vParam = encodeURIComponent(version);

      res.json({
        hasCustomIcon,
        manifestUrl: hasCustomIcon
          ? `/api/pwa/manifest/${userId}.webmanifest?v=${vParam}`
          : '/manifest.webmanifest',
        icons: {
          icon180: hasCustomIcon
            ? `/api/pwa/icon-asset/${userId}/180.png?v=${vParam}`
            : '/apple-touch-icon.png',
          icon192: hasCustomIcon
            ? `/api/pwa/icon-asset/${userId}/192.png?v=${vParam}`
            : '/pwa-192x192.png',
          icon512: hasCustomIcon
            ? `/api/pwa/icon-asset/${userId}/512.png?v=${vParam}`
            : '/pwa-512x512.png',
          maskable512: hasCustomIcon
            ? `/api/pwa/icon-asset/${userId}/maskable-512.png?v=${vParam}`
            : '/pwa-maskable-512x512.png',
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取自定义图标失败' });
    }
  });

  app.post('/api/pwa/icon', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { icon180Base64, icon192Base64, icon512Base64, maskable512Base64 } = req.body as {
        icon180Base64?: string;
        icon192Base64?: string;
        icon512Base64?: string;
        maskable512Base64?: string;
      };

      if (!icon180Base64 || !icon192Base64 || !icon512Base64 || !maskable512Base64) {
        res.status(400).json({ error: '缺少完整尺寸的 PNG 图标数据。' });
        return;
      }

      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const entries: Array<[string, string]> = [
        ['180.png', icon180Base64],
        ['192.png', icon192Base64],
        ['512.png', icon512Base64],
        ['maskable-512.png', maskable512Base64],
      ];

      const validatedEntries: Array<[string, string]> = [];
      for (const [filename, rawB64] of entries) {
        const check = validateImagePayload({
          rawBase64: rawB64,
          maxBytes: MAX_PWA_ICON_BYTES,
          allowedMimes: ALLOWED_PWA_ICON_MIMES,
          defaultMimeIfRaw: 'image/png',
          fieldLabel: `应用图标(${filename})`,
        });
        if (!check.ok) {
          res.status(check.status).json({ error: check.error });
          return;
        }
        validatedEntries.push([filename, check.base64]);
      }

      await Promise.all(
        validatedEntries.map(async ([filename, clean]) => {
          const { error } = await admin.storage
            .from('kaoyan-uploads')
            .upload(`${userId}/pwa-icons/${filename}`, Buffer.from(clean, 'base64'), {
              contentType: 'image/png',
              upsert: true,
            });
          if (error) {
            throw new Error(`上传图标 ${filename} 失败：${error.message}`);
          }
        })
      );

      const vParam = Date.now().toString();
      res.json({
        hasCustomIcon: true,
        manifestUrl: `/api/pwa/manifest/${userId}.webmanifest?v=${vParam}`,
        icons: {
          icon180: `/api/pwa/icon-asset/${userId}/180.png?v=${vParam}`,
          icon192: `/api/pwa/icon-asset/${userId}/192.png?v=${vParam}`,
          icon512: `/api/pwa/icon-asset/${userId}/512.png?v=${vParam}`,
          maskable512: `/api/pwa/icon-asset/${userId}/maskable-512.png?v=${vParam}`,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '保存自定义应用图标失败' });
    }
  });

  app.delete('/api/pwa/icon', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const paths = Array.from(VALID_ICON_FILES).map((name) => `${userId}/pwa-icons/${name}`);
      await admin.storage.from('kaoyan-uploads').remove(paths);
      res.json({
        hasCustomIcon: false,
        manifestUrl: '/manifest.webmanifest',
        icons: {
          icon180: '/apple-touch-icon.png',
          icon192: '/pwa-192x192.png',
          icon512: '/pwa-512x512.png',
          maskable512: '/pwa-maskable-512x512.png',
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '恢复默认图标失败' });
    }
  });

  app.get('/api/pwa/icon-asset/:userId/:filename', async (req, res) => {
    try {
      const { userId, filename } = req.params;
      if (!UUID_REGEX.test(userId) || !VALID_ICON_FILES.has(filename)) {
        res.status(404).end();
        return;
      }
      const admin = getAdminSupabase();
      const { data, error } = await admin.storage
        .from('kaoyan-uploads')
        .download(`${userId}/pwa-icons/${filename}`);

      if (error || !data) {
        const fallbackMap: Record<string, string> = {
          '180.png': 'apple-touch-icon.png',
          '192.png': 'pwa-192x192.png',
          '512.png': 'pwa-512x512.png',
          'maskable-512.png': 'pwa-maskable-512x512.png',
        };
        res.redirect(302, `/${fallbackMap[filename]}`);
        return;
      }

      const buf = Buffer.from(await data.arrayBuffer());
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      res.send(buf);
    } catch {
      res.status(404).end();
    }
  });

  app.get('/api/pwa/manifest/:manifestFile', async (req, res) => {
    try {
      const raw = req.params.manifestFile || '';
      const userId = raw.replace(/\.webmanifest$/i, '');
      const v = typeof req.query.v === 'string' ? `?v=${encodeURIComponent(req.query.v)}` : '';
      let hasCustom = false;

      if (UUID_REGEX.test(userId)) {
        const admin = getAdminSupabase();
        const { data: files } = await admin.storage
          .from('kaoyan-uploads')
          .list(`${userId}/pwa-icons`, { limit: 10 });
        hasCustom = Array.isArray(files) && files.some((f) => f.name === '192.png');
      }

      const icons = hasCustom
        ? [
            {
              src: `/api/pwa/icon-asset/${userId}/192.png${v}`,
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: `/api/pwa/icon-asset/${userId}/512.png${v}`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: `/api/pwa/icon-asset/${userId}/maskable-512.png${v}`,
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ]
        : [
            { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ];

      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache');
      res.json({
        id: '/',
        name: 'Stepwise',
        short_name: 'Stepwise',
        description:
          '多专业考研智能阶段出卷、批量批改、错题归档与查漏补缺备考系统。',
        theme_color: '#4F46E5',
        background_color: '#FAF9F6',
        display: 'standalone',
        display_override: ['standalone', 'minimal-ui'],
        orientation: 'any',
        start_url: '/',
        scope: '/',
        icons,
      });
    } catch {
      res.status(500).json({ error: '生成 Manifest 失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Tab 4: External Problem Dissection & Weak Points Memory Dashboard
  // ---------------------------------------------------------------------------
  app.get('/api/weak-points', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const subject = parseSubjectParam(req.query.subject);
      let query = admin
        .from('weak_points')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .order('mastery_score', { ascending: true })
        .order('hit_count', { ascending: false });

      if (subject) {
        query = query.eq('subject', subject);
      }

      const { data, error } = await query;
      if (error) throw new Error(error.message);
      res.json({ weakPoints: data || [] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取薄弱点画像失败' });
    }
  });

  app.post(
    '/api/advisor/analyze-problem',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      const abortController = new AbortController();
      const handleClose = () => {
        if (!res.writableEnded) {
          abortController.abort();
        }
      };
      res.on('close', handleClose);

      try {
        const { subject, problemText, imageBase64, mimeType, usePastExams, providerChoice } =
          req.body as {
            subject?: string;
            problemText?: string;
            imageBase64?: string;
            mimeType?: string;
            usePastExams?: boolean;
            providerChoice?: unknown;
          };

        const subj = parseSubjectParam(subject);
        if (!subj) {
          res.status(400).json({ error: '请选择有效科目。' });
          return;
        }

        const cleanProblemText = typeof problemText === 'string' ? problemText.trim() : '';
        if (cleanProblemText.length > MAX_PROBLEM_TEXT_CHARS) {
          res.status(413).json({
            error: `难题描述文本过长（上限 ${MAX_PROBLEM_TEXT_CHARS.toLocaleString()} 字符），请精简后重试。`,
          });
          return;
        }

        let validatedImg: { base64: string; mimeType: string } | undefined;
        if (imageBase64) {
          const check = validateImagePayload({
            rawBase64: imageBase64,
            mimeType,
            maxBytes: MAX_IMAGE_BYTES,
            fieldLabel: '习题截图',
          });
          if (!check.ok) {
            res.status(check.status).json({ error: check.error });
            return;
          }
          validatedImg = { base64: check.base64, mimeType: check.mimeType };
        }

        const profile = await loadUserSubjectProfile(req.authUser!.id);
        const result = await analyzeExternalProblemWorkflow({
          userId: req.authUser!.id,
          subject: subj,
          subjectConfigs: profile.subjects,
          problemText: cleanProblemText || undefined,
          imageBase64: validatedImg?.base64,
          mimeType: validatedImg?.mimeType,
          usePastExams: Boolean(usePastExams),
          providerChoice: sanitizeProvider(providerChoice),
          signal: abortController.signal,
        });

        if (!res.writableEnded) {
          res.json(result);
        }
      } catch (err) {
        if (isAbortError(err) || abortController.signal.aborted) {
          if (!res.writableEnded) {
            res.status(499).json({ error: '难题剖析请求已取消。' });
          }
          return;
        }
        res.status(500).json({
          error: wrapSubjectSchemaError(err instanceof Error ? err.message : '难题联合剖析失败'),
        });
      } finally {
        res.off('close', handleClose);
      }
    }
  );

  app.post(
    '/api/audio/transcribe',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const { audioBase64, mimeType, subjectHint, providerChoice } = req.body as {
          audioBase64?: string;
          mimeType?: string;
          subjectHint?: string;
          providerChoice?: unknown;
        };

        const validatedAudio = validateAudioPayload({
          rawBase64: audioBase64,
          mimeType,
          maxBytes: MAX_AUDIO_BYTES,
        });
        if (!validatedAudio.ok) {
          res.status(validatedAudio.status).json({ error: validatedAudio.error });
          return;
        }

        const cleanSubjectHint = parseSubjectParam(subjectHint);
        const result = await transcribeAudio({
          base64Audio: validatedAudio.base64,
          mimeType: validatedAudio.mimeType,
          subjectHint: cleanSubjectHint || undefined,
          provider: sanitizeProvider(providerChoice),
        });

        res.json(result);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '语音转写失败';
        const isUnsupported =
          msg.includes('不支持音频转写') ||
          msg.includes('暂不支持该语音格式') ||
          msg.includes('未配置独立音频模型');
        const status = isUnsupported ? 422 : 500;
        res.status(status).json({
          error: msg,
          errorCode: isUnsupported ? 'AUDIO_UNSUPPORTED_TEXT_MODEL' : 'AUDIO_TRANSCRIBE_ERROR',
        });
      }
    }
  );

  interface TargetedReviewJobState {
    id: string;
    userId: string;
    status: 'running' | 'done' | 'error' | 'cancelled';
    stepIndex: number;
    stageLabel: string;
    pct: number;
    result?: Awaited<ReturnType<typeof generateTargetedReviewWorkflow>>;
    errorMessage?: string;
    abortController?: AbortController;
    createdAt: number;
    updatedAt: number;
  }

  const reviewJobStore = new Map<string, TargetedReviewJobState>();

  function pruneOldReviewJobs() {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, job] of reviewJobStore.entries()) {
      if (job.updatedAt < cutoff) {
        if (job.status === 'running') {
          job.abortController?.abort();
        }
        job.abortController = undefined;
        reviewJobStore.delete(id);
      }
    }
  }

  app.post(
    '/api/advisor/targeted-review-async',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        pruneOldReviewJobs();
        const { subject, weakPointIds, providerChoice } = req.body as {
          subject?: string;
          weakPointIds?: string[];
          providerChoice?: unknown;
        };

        const subj = parseSubjectParam(subject);
        if (!subj) {
          res.status(400).json({ error: '请选择有效科目。' });
          return;
        }
        if (!Array.isArray(weakPointIds) || weakPointIds.length === 0) {
          res.status(400).json({ error: '请先勾选至少一个薄弱知识点。' });
          return;
        }
        const cleanWeakIds = weakPointIds.map((id) => String(id || '').trim());
        if (cleanWeakIds.some((id) => !UUID_REGEX.test(id))) {
          res.status(400).json({ error: '包含无效的薄弱知识点 ID。' });
          return;
        }

        const profile = await loadUserSubjectProfile(req.authUser!.id);
        const jobId = crypto.randomUUID();
        const now = Date.now();
        const abortController = new AbortController();
        const job: TargetedReviewJobState = {
          id: jobId,
          userId: req.authUser!.id,
          status: 'running',
          stepIndex: 0,
          stageLabel: '读取薄弱知识点与历史避坑笔记...',
          pct: 12,
          abortController,
          createdAt: now,
          updatedAt: now,
        };
        reviewJobStore.set(jobId, job);

        const cleanProvider = sanitizeProvider(providerChoice);

        setImmediate(async () => {
          try {
            const result = await generateTargetedReviewWorkflow({
              userId: req.authUser!.id,
              subject: subj,
              subjectConfigs: profile.subjects,
              weakPointIds: cleanWeakIds,
              providerChoice: cleanProvider,
              signal: abortController.signal,
              onProgress: (info) => {
                if (job.status === 'cancelled' || abortController.signal.aborted) return;
                job.stepIndex = info.stepIndex;
                job.stageLabel = info.stageLabel;
                job.pct = info.pct;
                job.updatedAt = Date.now();
              },
            });
            if (job.status === 'cancelled' || abortController.signal.aborted) {
              job.status = 'cancelled';
              job.stageLabel = '已取消串讲生成';
              job.updatedAt = Date.now();
              return;
            }
            job.status = 'done';
            job.stepIndex = 3;
            job.stageLabel = '串讲与微测验生成完成';
            job.pct = 100;
            job.result = result;
            job.updatedAt = Date.now();
          } catch (err) {
            if (
              job.status === 'cancelled' ||
              abortController.signal.aborted ||
              isAbortError(err)
            ) {
              job.status = 'cancelled';
              job.stageLabel = '已取消串讲生成';
              job.updatedAt = Date.now();
              return;
            }
            job.status = 'error';
            job.errorMessage = err instanceof Error ? err.message : '生成串讲与微测验失败';
            job.updatedAt = Date.now();
          } finally {
            job.abortController = undefined;
          }
        });

        res.status(202).json({
          jobId: job.id,
          status: job.status,
          stepIndex: job.stepIndex,
          stageLabel: job.stageLabel,
          pct: job.pct,
        });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : '启动串讲生成任务失败' });
      }
    }
  );

  app.get('/api/advisor/review-jobs/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    pruneOldReviewJobs();
    const jobId = String(req.params.id || '').trim();
    if (!UUID_REGEX.test(jobId)) {
      res.status(400).json({ error: '无效的串讲任务 ID。' });
      return;
    }

    const job = reviewJobStore.get(jobId);
    if (!job || job.userId !== req.authUser!.id) {
      res.status(404).json({
        error: '服务端刚才发生重启或任务已过期，串讲生成已中断，请点击重试。',
        restarted: true,
      });
      return;
    }

    if (job.status === 'done' && job.result) {
      res.json({
        jobId: job.id,
        status: job.status,
        stepIndex: job.stepIndex,
        stageLabel: job.stageLabel,
        pct: job.pct,
        result: job.result,
      });
      return;
    }

    if (job.status === 'error') {
      res.json({
        jobId: job.id,
        status: job.status,
        stepIndex: job.stepIndex,
        stageLabel: job.stageLabel,
        pct: job.pct,
        errorMessage: job.errorMessage || '生成串讲与微测验失败',
      });
      return;
    }

    if (job.status === 'cancelled') {
      res.json({
        jobId: job.id,
        status: job.status,
        stepIndex: job.stepIndex,
        stageLabel: job.stageLabel || '已取消串讲生成',
        pct: job.pct,
      });
      return;
    }

    res.json({
      jobId: job.id,
      status: job.status,
      stepIndex: job.stepIndex,
      stageLabel: job.stageLabel,
      pct: job.pct,
    });
  });

  app.delete('/api/advisor/review-jobs/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    pruneOldReviewJobs();
    const jobId = String(req.params.id || '').trim();
    if (!UUID_REGEX.test(jobId)) {
      res.status(400).json({ error: '无效的串讲任务 ID。' });
      return;
    }

    const job = reviewJobStore.get(jobId);
    if (!job || job.userId !== req.authUser!.id) {
      res.status(404).json({ error: '未找到该串讲任务或任务已过期。' });
      return;
    }

    if (job.status === 'running') {
      job.status = 'cancelled';
      job.stageLabel = '已取消串讲生成';
      job.updatedAt = Date.now();
      job.abortController?.abort();
      job.abortController = undefined;
    }

    res.json({
      ok: true,
      jobId: job.id,
      status: job.status,
      stageLabel: job.stageLabel,
    });
  });

  app.post(
    '/api/advisor/targeted-review',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const { subject, weakPointIds, providerChoice } = req.body as {
          subject?: string;
          weakPointIds?: string[];
          providerChoice?: unknown;
        };

        const subj = parseSubjectParam(subject);
        if (!subj) {
          res.status(400).json({ error: '请选择有效科目。' });
          return;
        }
        if (!Array.isArray(weakPointIds) || weakPointIds.length === 0) {
          res.status(400).json({ error: '请先勾选至少一个薄弱知识点。' });
          return;
        }
        const cleanWeakIds = weakPointIds.map((id) => String(id || '').trim());
        if (cleanWeakIds.some((id) => !UUID_REGEX.test(id))) {
          res.status(400).json({ error: '包含无效的薄弱知识点 ID。' });
          return;
        }

        const profile = await loadUserSubjectProfile(req.authUser!.id);
        const result = await generateTargetedReviewWorkflow({
          userId: req.authUser!.id,
          subject: subj,
          subjectConfigs: profile.subjects,
          weakPointIds: cleanWeakIds,
          providerChoice: sanitizeProvider(providerChoice),
        });

        res.json(result);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : '生成串讲与微测验失败' });
      }
    }
  );

  // Strict Mastery Gate: only boosts mastery via verified targeted_reviews archive
  app.post('/api/weak-points/pass-verification', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { reviewId } = req.body as { reviewId?: string };
      if (!reviewId || !UUID_REGEX.test(reviewId)) {
        res.status(400).json({
          error: '请通过「独立串讲与验收归档区」完成验收微测验判分后，再解锁薄弱点掌握度上调。',
        });
        return;
      }
      const admin = getAdminSupabase();
      const { data: reviewRow } = await admin
        .from('targeted_reviews')
        .select('id, status')
        .eq('id', reviewId)
        .eq('user_id', req.authUser!.id)
        .maybeSingle();

      if (!reviewRow || reviewRow.status !== 'passed') {
        res.status(403).json({
          error: '当前串讲记录尚未通过验收测验（需提交且正确率 ≥ 60%），暂不允许上调掌握度。',
        });
        return;
      }
      res.json({ ok: true, alreadyVerified: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '校验验收状态失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Dedicated Targeted Review & Verification Archive (with Mastery Gate)
  // ---------------------------------------------------------------------------
  app.get('/api/targeted-reviews', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const subject = parseSubjectParam(req.query.subject);
      let query = admin
        .from('targeted_reviews')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .order('created_at', { ascending: false });

      if (subject) {
        query = query.eq('subject', subject);
      }

      const { data, error } = await query;
      if (error) {
        if (isMissingTableErr(error, 'targeted_reviews')) {
          res.json({ reviews: [], tableMissing: true });
          return;
        }
        throw new Error(error.message);
      }

      res.json({ reviews: data || [] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取串讲与验收归档失败' });
    }
  });

  app.delete('/api/targeted-reviews/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的归档记录 ID。' });
        return;
      }
      const admin = getAdminSupabase();
      const { error } = await admin
        .from('targeted_reviews')
        .delete()
        .eq('id', id)
        .eq('user_id', req.authUser!.id);

      if (error) throw new Error(error.message);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除串讲记录失败' });
    }
  });

  app.post('/api/targeted-reviews/:id/verify', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的串讲归档 ID。' });
        return;
      }

      const { selectedAnswers, selfCheckCompleted } = req.body as {
        selectedAnswers?: Record<string, number | string>;
        selfCheckCompleted?: boolean;
      };

      const admin = getAdminSupabase();
      const userId = req.authUser!.id;
      const { data: archive, error: findErr } = await admin
        .from('targeted_reviews')
        .select('*')
        .eq('id', id)
        .eq('user_id', userId)
        .single();

      if (findErr || !archive) {
        res.status(404).json({ error: '未找到该串讲验收记录或无权访问。' });
        return;
      }

      const quizList = Array.isArray(archive.verification_quiz_json)
        ? (archive.verification_quiz_json as Array<{
            q_num: number;
            knowledge_point?: string;
            options?: string[] | null;
            answer?: string;
          }>)
        : [];

      const answersMap: Record<string, number | string> =
        selectedAnswers && typeof selectedAnswers === 'object' && !Array.isArray(selectedAnswers)
          ? selectedAnswers
          : {};

      const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
      const objectiveQuestions = quizList.filter(
        (q) => Array.isArray(q.options) && q.options.length > 0
      );

      for (const q of objectiveQuestions) {
        const rawSel = answersMap[String(q.q_num)];
        const selIdx = typeof rawSel === 'number' ? rawSel : Number(rawSel);
        if (!Number.isInteger(selIdx) || selIdx < 0 || selIdx >= (q.options?.length || 0)) {
          res.status(400).json({
            error: `请先完成第 ${q.q_num} 题的选择作答，全部客观验收题作答后才可提交判分。`,
          });
          return;
        }
      }

      if (objectiveQuestions.length === 0 && !selfCheckCompleted) {
        res.status(400).json({
          error: '请先核对并勾选“已完成全部主观题自测演练”后再提交验收。',
        });
        return;
      }

      const questionEvaluations = quizList.map((q) => {
        const isObjective = Array.isArray(q.options) && q.options.length > 0;
        const expectedRaw = String(q.answer || '').trim();
        if (!isObjective) {
          return {
            q_num: q.q_num,
            isObjective: false,
            expectedAnswer: expectedRaw,
            userSelected: selfCheckCompleted ? '已自测核对' : '',
            correct: Boolean(selfCheckCompleted),
          };
        }

        const rawSel = answersMap[String(q.q_num)];
        const selIdx = typeof rawSel === 'number' ? rawSel : Number(rawSel);
        const selLetter = LETTERS[selIdx] || '';
        const selOptionText = (q.options?.[selIdx] || '').trim();

        const ansLetterMatch = expectedRaw.match(/^([A-F])\b/i) || expectedRaw.match(/\b([A-F])\b/i);
        const expectedLetter = ansLetterMatch ? ansLetterMatch[1].toUpperCase() : '';

        const isCorrect = expectedLetter
          ? selLetter === expectedLetter
          : selOptionText.toLowerCase().includes(expectedRaw.toLowerCase()) ||
            expectedRaw.toLowerCase().includes(selOptionText.toLowerCase());

        return {
          q_num: q.q_num,
          isObjective: true,
          expectedAnswer: expectedLetter || expectedRaw,
          userSelected: selLetter,
          correct: isCorrect,
        };
      });

      const correctCount = questionEvaluations.filter((e) => e.isObjective && e.correct).length;
      const totalObjective = objectiveQuestions.length;
      const passScore =
        totalObjective > 0 ? Math.round((correctCount / totalObjective) * 100) : 100;
      const passed = totalObjective > 0 ? passScore >= 60 : Boolean(selfCheckCompleted);

      if (!passed) {
        const { data: updatedPending } = await admin
          .from('targeted_reviews')
          .update({
            quiz_answers_json: answersMap,
            pass_score: passScore,
          })
          .eq('id', archive.id)
          .eq('user_id', userId)
          .select()
          .single();

        res.json({
          passed: false,
          passScore,
          correctCount,
          totalObjective,
          questionEvaluations,
          archiveRecord: updatedPending || {
            ...archive,
            quiz_answers_json: answersMap,
            pass_score: passScore,
          },
          updatedWeakPointsCount: 0,
          updatedWrongCount: 0,
          syncedReviewAttempts: 0,
          message: `本次验收正确率 ${passScore}%（${correctCount}/${totalObjective}），未达到 60% 过关门槛，关联薄弱点与错题掌握度暂不上调。请复习串讲笔记后重新提交验收！`,
        });
        return;
      }

      const wasAlreadyPassed = archive.status === 'passed';
      const nowIso = new Date().toISOString();
      const { data: updatedPassed, error: updErr } = await admin
        .from('targeted_reviews')
        .update({
          status: 'passed',
          quiz_answers_json: answersMap,
          pass_score: passScore,
          verified_at: archive.verified_at || nowIso,
        })
        .eq('id', archive.id)
        .eq('user_id', userId)
        .select()
        .single();

      if (updErr || !updatedPassed) {
        throw new Error(updErr?.message || '更新验收通过状态失败');
      }

      let updatedWeakPointsCount = 0;
      let updatedWrongCount = 0;
      let syncedReviewAttempts = 0;

      // Only increment mastery once when transitioning pending -> passed
      if (!wasAlreadyPassed) {
        const weakIds = Array.isArray(archive.weak_point_ids)
          ? (archive.weak_point_ids as string[])
          : [];

        const kpSet = new Set<string>();
        const highMasteryKpSet = new Set<string>();

        if (weakIds.length > 0) {
          const { data: wpRows } = await admin
            .from('weak_points')
            .select('*')
            .eq('user_id', userId)
            .in('id', weakIds);

          for (const wp of wpRows || []) {
            const nextScore = Math.min(100, (Number(wp.mastery_score) || 30) + 25);
            const { data: updWp } = await admin
              .from('weak_points')
              .update({
                mastery_score: nextScore,
                last_reviewed_at: nowIso,
              })
              .eq('id', wp.id)
              .eq('user_id', userId)
              .select('id')
              .single();
            if (updWp) updatedWeakPointsCount += 1;
            if (wp.knowledge_point) {
              kpSet.add(String(wp.knowledge_point).trim().toLowerCase());
              if (nextScore >= 80) {
                highMasteryKpSet.add(String(wp.knowledge_point).trim().toLowerCase());
              }
            }
          }
        }

        // Also advance matching wrong_questions mastery_status when weak-point verification passes
        if (kpSet.size > 0) {
          const { data: wrongRows } = await admin
            .from('wrong_questions')
            .select('id, unit_tag, mastery_status, questions!wrong_questions_question_id_fkey(knowledge_point)')
            .eq('user_id', userId)
            .eq('subject', archive.subject);

          for (const w of wrongRows || []) {
            if (w.mastery_status === '已掌握') continue;
            const qKp = String(
              (w.questions as { knowledge_point?: string } | null)?.knowledge_point || ''
            )
              .trim()
              .toLowerCase();
            const unitKp = String(w.unit_tag || '').trim().toLowerCase();
            const matchedKp = Array.from(kpSet).find(
              (kp) =>
                kp &&
                ((qKp && (qKp.includes(kp) || kp.includes(qKp))) ||
                  (unitKp && (unitKp.includes(kp) || kp.includes(unitKp))))
            );
            if (!matchedKp) continue;

            const nextMasteryStatus =
              w.mastery_status === '已重练' && highMasteryKpSet.has(matchedKp)
                ? '已掌握'
                : w.mastery_status === '待巩固'
                ? '已重练'
                : null;

            if (nextMasteryStatus) {
              const { error: wUpdErr } = await admin
                .from('wrong_questions')
                .update({ mastery_status: nextMasteryStatus })
                .eq('id', w.id)
                .eq('user_id', userId);
              if (!wUpdErr) updatedWrongCount += 1;
            }
          }
        }

        // 串讲验收通过后回写关联薄弱点的活跃复习调度（失败不影响验收接口正常返回）
        const validWeakIds = weakIds
          .map((wid) => String(wid || '').trim())
          .filter((wid) => UUID_REGEX.test(wid));
        if (validWeakIds.length > 0) {
          try {
            const { data: matchedSchedules, error: schedQueryErr } = await admin
              .from('review_schedule')
              .select('id, weak_point_id, wrong_question_id, status')
              .eq('user_id', userId)
              .in('weak_point_id', validWeakIds)
              .in('status', ['active', 'paused']);

            if (schedQueryErr) {
              console.warn(
                '[targeted-reviews/verify] 查询关联复习调度失败（已忽略）:',
                schedQueryErr.message
              );
            } else if (Array.isArray(matchedSchedules) && matchedSchedules.length > 0) {
              const todayDate = getChinaTodayDate();
              const clampedPassScore = Math.min(100, Math.max(0, Math.round(passScore)));

              for (const sched of matchedSchedules) {
                try {
                  const clientAttemptId = `targeted_review_${archive.id}_${sched.id}`.slice(0, 128);
                  // 表约束 chk_review_attempts_objective_integrity 要求 objective_verified=true 时须传合法得分与满分
                  const { data: attemptData, error: attemptErr } = await admin.rpc(
                    'stepwise_v2_submit_review_attempt',
                    {
                      p_user_id: userId,
                      p_schedule_id: sched.id,
                      p_session_id: null,
                      p_practice_mode: 'variant',
                      p_outcome: 'completed',
                      p_rating: 'good',
                      p_is_correct: true,
                      p_objective_verified: true,
                      p_objective_score: clampedPassScore,
                      p_objective_max_score: 100,
                      p_duration_seconds: 0,
                      p_client_attempt_id: clientAttemptId,
                      p_note: '查漏补缺串讲验收通过自动回写',
                      p_study_date: todayDate,
                    }
                  );

                  if (attemptErr) {
                    console.warn(
                      `[targeted-reviews/verify] 回写复习作答失败 (schedule=${sched.id}):`,
                      attemptErr.message
                    );
                    continue;
                  }

                  syncedReviewAttempts += 1;

                  // 使用确定性调度器重算并落库（SQL 侧 stepwise_v2_recompute_schedule_state 已禁止直接 RPC 调用，由 submit RPC 内部与 TS 调度器共同保持一致）
                  let updatedSched: Record<string, unknown> | null =
                    (attemptData?.schedule as Record<string, unknown> | null) || null;
                  if (!attemptData?.idempotent) {
                    try {
                      const recomputed = await recomputeAndPersistSchedule(
                        admin,
                        userId,
                        sched.id
                      );
                      if (recomputed) {
                        updatedSched = recomputed;
                      }
                    } catch (recomputeErr) {
                      console.warn(
                        `[targeted-reviews/verify] 重算复习调度状态失败 (schedule=${sched.id}):`,
                        recomputeErr instanceof Error ? recomputeErr.message : String(recomputeErr)
                      );
                    }
                  }

                  // 若调度因此结业（completed）且关联了错题，反向更新错题本掌握状态为「已掌握」
                  await syncCompletedScheduleToWrongQuestion(
                    admin,
                    userId,
                    updatedSched,
                    '[targeted-reviews/verify]'
                  );
                } catch (singleSchedErr) {
                  console.warn(
                    `[targeted-reviews/verify] 单条复习调度回写异常 (schedule=${sched.id}):`,
                    singleSchedErr instanceof Error
                      ? singleSchedErr.message
                      : String(singleSchedErr)
                  );
                }
              }
            }
          } catch (syncErr) {
            console.warn(
              '[targeted-reviews/verify] 回写复习调度异常（已忽略）:',
              syncErr instanceof Error ? syncErr.message : String(syncErr)
            );
          }
        }
      }

      res.json({
        passed: true,
        alreadyPassed: wasAlreadyPassed,
        passScore,
        correctCount,
        totalObjective,
        questionEvaluations,
        archiveRecord: updatedPassed,
        updatedWeakPointsCount,
        updatedWrongCount,
        syncedReviewAttempts,
        message: wasAlreadyPassed
          ? `该专题此前已验收通过（本次核对正确率 ${passScore}%），掌握度不重复累加。`
          : `验收通过（正确率 ${passScore}%）！已解锁并上调 ${updatedWeakPointsCount} 个薄弱点掌握度（+25 分）${
              updatedWrongCount > 0 ? `，同步推进 ${updatedWrongCount} 道关联错题状态` : ''
            }。`,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '提交验收判分失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // English-1 Essay Grader (Small Application Letter + Large Picture/Chart Essay)
  // ---------------------------------------------------------------------------
  app.get('/api/essays', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const { data, error } = await admin
        .from('essay_gradings')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .order('created_at', { ascending: false })
        .limit(50);

      if (error) {
        if (isMissingTableErr(error, 'essay_gradings')) {
          res.json({ essays: [], tableMissing: true });
          return;
        }
        throw new Error(error.message);
      }

      res.json({ essays: data || [] });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取作文批改历史失败' });
    }
  });

  app.post(
    '/api/essays/ocr-image',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const { imageBase64, mimeType, essayType, englishVariant, providerChoice } = req.body as {
          imageBase64?: string;
          mimeType?: string;
          essayType?: string;
          englishVariant?: string;
          providerChoice?: unknown;
        };

        const validatedImg = validateImagePayload({
          rawBase64: imageBase64,
          mimeType,
          maxBytes: MAX_IMAGE_BYTES,
          fieldLabel: '作文照片',
        });
        if (!validatedImg.ok) {
          res.status(validatedImg.status).json({ error: validatedImg.error });
          return;
        }

        const normalizedType: EssayType = essayType === 'small' ? 'small' : 'large';
        const normalizedVariant = englishVariant === '英语二' ? '英语二' : '英语一';
        const result = await ocrEssayImageWorkflow({
          base64Data: validatedImg.base64,
          mimeType: validatedImg.mimeType,
          essayType: normalizedType,
          englishVariant: normalizedVariant,
          providerChoice: sanitizeProvider(providerChoice),
        });

        res.json(result);
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : '手写作文识图失败' });
      }
    }
  );

  app.post(
    '/api/essays/grade',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const {
          essayType,
          englishVariant,
          promptTitle,
          promptImageBase64,
          promptImageMimeType,
          essayText,
          providerChoice,
        } = req.body as {
          essayType?: string;
          englishVariant?: string;
          promptTitle?: string;
          promptImageBase64?: string;
          promptImageMimeType?: string;
          essayText?: string;
          providerChoice?: unknown;
        };

        if (essayType !== 'small' && essayType !== 'large') {
          res.status(400).json({ error: '请选择有效的作文类型：小作文（small）或大作文（large）。' });
          return;
        }

        const cleanText = String(essayText || '').trim();
        if (cleanText.length < 15) {
          res.status(400).json({ error: '作文正文过短，请输入至少 15 个字符。' });
          return;
        }
        if (cleanText.length > 20000) {
          res.status(413).json({ error: '单篇作文请控制在 20000 字符以内。' });
          return;
        }
        if (typeof promptTitle === 'string' && promptTitle.length > MAX_ESSAY_PROMPT_TITLE_CHARS) {
          res.status(413).json({
            error: `题目要求说明过长（上限 ${MAX_ESSAY_PROMPT_TITLE_CHARS.toLocaleString()} 字符）。`,
          });
          return;
        }

        let validatedPromptImg: { base64: string; mimeType: string } | undefined;
        if (typeof promptImageBase64 === 'string' && promptImageBase64.trim()) {
          const check = validateImagePayload({
            rawBase64: promptImageBase64,
            mimeType: promptImageMimeType,
            maxBytes: MAX_ESSAY_PROMPT_IMAGE_BYTES,
            defaultMimeIfRaw: 'image/jpeg',
            fieldLabel: '作文题图',
          });
          if (!check.ok) {
            res.status(check.status).json({ error: check.error });
            return;
          }
          validatedPromptImg = { base64: check.base64, mimeType: check.mimeType };
        }

        const normalizedVariant = englishVariant === '英语二' ? '英语二' : '英语一';
        const result = await gradeEnglishEssayWorkflow({
          userId: req.authUser!.id,
          essayType,
          englishVariant: normalizedVariant,
          promptTitle: typeof promptTitle === 'string' ? promptTitle : '',
          promptImageBase64: validatedPromptImg?.base64,
          promptImageMimeType: validatedPromptImg?.mimeType,
          essayText: cleanText,
          providerChoice: sanitizeProvider(providerChoice),
        });

        res.json({
          essay: result.essay,
          visionUsed: result.visionUsed,
          visionDegraded: result.visionDegraded,
          visionNotice: result.visionNotice,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '考研英语作文批改失败';
        const status = msg.includes('essay_gradings') ? 503 : 500;
        res.status(status).json({ error: msg });
      }
    }
  );

  app.delete('/api/essays/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的作文批改记录 ID。' });
        return;
      }
      const admin = getAdminSupabase();
      const { error } = await admin
        .from('essay_gradings')
        .delete()
        .eq('id', id)
        .eq('user_id', req.authUser!.id);

      if (error) throw new Error(error.message);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除作文批改记录失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Independent 20-Year Real Exam Bank (Multi-Subject Extensible)
  // ---------------------------------------------------------------------------
  app.get('/api/past-exams', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const admin = getAdminSupabase();
      const subject = parseSubjectParam(req.query.subject);
      const yearRaw = typeof req.query.year === 'string' ? Number(req.query.year) : NaN;
      const q = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';

      let query = admin
        .from('past_exam_papers')
        .select('*')
        .eq('user_id', req.authUser!.id)
        .order('exam_year', { ascending: false })
        .order('created_at', { ascending: false });

      if (subject) {
        query = query.eq('subject', subject);
      }
      if (Number.isInteger(yearRaw) && yearRaw >= 1995 && yearRaw <= 2035) {
        query = query.eq('exam_year', yearRaw);
      }

      const { data, error } = await query;
      if (error) {
        if (isMissingTableErr(error, 'past_exam_papers')) {
          res.json({ papers: [], tableMissing: true });
          return;
        }
        throw new Error(error.message);
      }

      const papers = (data || []).filter((item) => {
        if (!q) return true;
        const hay = `${item.exam_year} ${item.title} ${item.paper_content} ${item.answer_content} ${(
          item.tags || []
        ).join(' ')}`.toLowerCase();
        return hay.includes(q);
      });

      res.json({ papers });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取历年真题库失败' });
    }
  });

  app.post(
    '/api/past-exams/ocr-image',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const { subject, imageBase64, mimeType, targetPart, providerChoice } = req.body as {
          subject?: string;
          imageBase64?: string;
          mimeType?: string;
          targetPart?: string;
          providerChoice?: unknown;
        };

        const subj = parseSubjectParam(subject) || '数学一';
        const validatedImg = validateImagePayload({
          rawBase64: imageBase64,
          mimeType,
          maxBytes: MAX_IMAGE_BYTES,
          fieldLabel: '真题照片',
        });
        if (!validatedImg.ok) {
          res.status(validatedImg.status).json({ error: validatedImg.error });
          return;
        }

        const partLabel = targetPart === 'answer' ? '参考答案与解析' : '真题试卷正文';
        const visionRes = await generateWithVision({
          systemInstruction: `你是考研【${subj}】历年真题数字化转录助手。请精准还原图片中的${partLabel}，数学/工科公式严格使用 LaTeX（$...$ / $$...$$），代码使用 Markdown 代码块，保留题号与选项结构。只输出整理后的文本，不要多余寒暄。`,
          prompt: `请精准提取这张考研【${subj}】历年真题图片中的${partLabel}：`,
          base64Data: validatedImg.base64,
          mimeType: validatedImg.mimeType,
          provider: sanitizeProvider(providerChoice),
        });

        res.json({ text: visionRes.text.trim(), usedProvider: visionRes.usedProvider });
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : '真题图片识别失败' });
      }
    }
  );

  app.post('/api/past-exams', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { subject, examYear, title, paperContent, answerContent, tags, sourceType } =
        req.body as {
          subject?: string;
          examYear?: number;
          title?: string;
          paperContent?: string;
          answerContent?: string;
          tags?: string[] | string;
          sourceType?: string;
        };

      const subj = parseSubjectParam(subject);
      if (!subj) {
        res.status(400).json({ error: '请选择有效科目。' });
        return;
      }

      const yearNum = Math.round(Number(examYear));
      if (!Number.isFinite(yearNum) || yearNum < 1995 || yearNum > 2035) {
        res.status(400).json({ error: '真题年份须在 1995 至 2035 之间。' });
        return;
      }

      const cleanTitle =
        String(title || '').trim().slice(0, 160) || `${yearNum}年考研${subj}真题`;
      const cleanPaper = String(paperContent || '').replace(/\u0000/g, '').trim();
      const cleanAnswer = String(answerContent || '').replace(/\u0000/g, '').trim();

      if (cleanPaper.length < 15) {
        res.status(400).json({ error: '请输入或导入有效的真题卷正文内容（至少 15 个字符）。' });
        return;
      }
      if (
        cleanPaper.length > MAX_PAST_EXAM_CONTENT_CHARS ||
        cleanAnswer.length > MAX_PAST_EXAM_CONTENT_CHARS
      ) {
        res.status(413).json({
          error: `单套真题原卷或解析文本超过上限（最大 ${MAX_PAST_EXAM_CONTENT_CHARS.toLocaleString()} 字符），请精简或拆分后再保存。`,
        });
        return;
      }

      const cleanTags = Array.isArray(tags)
        ? tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 12)
        : typeof tags === 'string'
        ? tags
            .split(/[,，、;\s]+/)
            .map((t) => t.trim())
            .filter(Boolean)
            .slice(0, 12)
        : [];

      const validSourceType =
        sourceType === 'file' || sourceType === 'ocr' ? sourceType : 'manual';

      const admin = getAdminSupabase();
      const { data: paper, error } = await admin
        .from('past_exam_papers')
        .insert({
          user_id: req.authUser!.id,
          subject: subj,
          exam_year: yearNum,
          title: cleanTitle,
          source_type: validSourceType,
          paper_content: cleanPaper,
          answer_content: cleanAnswer,
          tags: cleanTags,
          char_count: cleanPaper.length + cleanAnswer.length,
        })
        .select()
        .single();

      if (error) {
        if (isMissingTableErr(error, 'past_exam_papers')) {
          res.status(503).json({
            error:
              '数据库尚未创建「past_exam_papers」表，请先到 Supabase SQL Editor 执行最新的 supabase_schema.sql 后再录入历年真题。',
          });
          return;
        }
        throw new Error(wrapSubjectSchemaError(error.message));
      }

      res.json({ paper });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '录入历年真题失败' });
    }
  });

  app.post('/api/past-exams/bulk', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { subject, items, conflictStrategy } = req.body as {
        subject?: string;
        conflictStrategy?: string;
        items?: Array<{
          examYear?: number;
          title?: string;
          paperContent?: string;
          answerContent?: string;
          tags?: string[] | string;
          sourceType?: string;
        }>;
      };

      const subj = parseSubjectParam(subject);
      if (!subj) {
        res.status(400).json({ error: '请选择有效科目。' });
        return;
      }

      if (!Array.isArray(items) || items.length === 0) {
        res.status(400).json({ error: '请至少勾选 1 个年份的真题记录后再导入。' });
        return;
      }
      if (items.length > 50) {
        res.status(400).json({ error: '单次批量导入最多支持 50 个年份，请分批提交。' });
        return;
      }

      let totalBulkChars = 0;
      for (const rawItem of items) {
        const pLen = typeof rawItem?.paperContent === 'string' ? rawItem.paperContent.length : 0;
        const aLen = typeof rawItem?.answerContent === 'string' ? rawItem.answerContent.length : 0;
        if (pLen > MAX_PAST_EXAM_CONTENT_CHARS || aLen > MAX_PAST_EXAM_CONTENT_CHARS) {
          res.status(413).json({
            error: `单年份真题原卷或解析文本超过上限（最大 ${MAX_PAST_EXAM_CONTENT_CHARS.toLocaleString()} 字符），请拆分后导入。`,
          });
          return;
        }
        totalBulkChars += pLen + aLen;
      }
      if (totalBulkChars > MAX_PAST_EXAM_BULK_TOTAL_CHARS) {
        res.status(413).json({
          error: `单次批量导入总文本超过上限（最大 ${MAX_PAST_EXAM_BULK_TOTAL_CHARS.toLocaleString()} 字符），请减少单批年份数量。`,
        });
        return;
      }

      const strategy =
        conflictStrategy === 'overwrite' || conflictStrategy === 'insert'
          ? conflictStrategy
          : 'skip';

      const userId = req.authUser!.id;
      const admin = getAdminSupabase();

      const { data: existingRows, error: fetchErr } = await admin
        .from('past_exam_papers')
        .select('id, exam_year, title, paper_content, answer_content, tags')
        .eq('user_id', userId)
        .eq('subject', subj);

      if (fetchErr) {
        if (isMissingTableErr(fetchErr, 'past_exam_papers')) {
          res.status(503).json({
            error:
              '数据库尚未创建「past_exam_papers」表，请先在 Supabase SQL Editor 执行建表 SQL 后再批量导入。',
          });
          return;
        }
        throw new Error(fetchErr.message);
      }

      const existingByYear = new Map<
        number,
        {
          id: string;
          exam_year: number;
          title: string;
          paper_content: string;
          answer_content: string;
          tags: string[];
        }
      >();
      for (const row of existingRows || []) {
        if (!existingByYear.has(row.exam_year)) {
          existingByYear.set(row.exam_year, row);
        }
      }

      const inserted: unknown[] = [];
      const updated: unknown[] = [];
      const skippedYears: number[] = [];
      const errors: Array<{ examYear: number; message: string }> = [];

      for (const rawItem of items) {
        const yearNum = Math.round(Number(rawItem?.examYear));
        if (!Number.isFinite(yearNum) || yearNum < 1995 || yearNum > 2035) {
          errors.push({ examYear: Number(rawItem?.examYear) || 0, message: '年份须在 1995-2035 之间' });
          continue;
        }

        const cleanPaper = String(rawItem?.paperContent || '').replace(/\u0000/g, '').trim();
        const cleanAnswer = String(rawItem?.answerContent || '').replace(/\u0000/g, '').trim();
        const cleanTitle =
          String(rawItem?.title || '').trim().slice(0, 160) || `${yearNum}年考研${subj}真题`;

        const cleanTags = Array.isArray(rawItem?.tags)
          ? rawItem.tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 12)
          : typeof rawItem?.tags === 'string'
          ? rawItem.tags
              .split(/[,，、;\s]+/)
              .map((t) => t.trim())
              .filter(Boolean)
              .slice(0, 12)
          : [];

        const validSourceType =
          rawItem?.sourceType === 'manual' || rawItem?.sourceType === 'ocr' ? rawItem.sourceType : 'file';

        const existing = existingByYear.get(yearNum);
        if (existing) {
          if (strategy === 'skip') {
            skippedYears.push(yearNum);
            continue;
          }

          if (strategy === 'overwrite') {
            const nextPaper = cleanPaper.length >= 15 ? cleanPaper : existing.paper_content;
            const nextAnswer = cleanAnswer || existing.answer_content || '';
            const nextTags =
              cleanTags.length > 0 ? cleanTags : Array.isArray(existing.tags) ? existing.tags : [];
            const nextTitle = cleanTitle || existing.title;

            if (nextPaper.length < 15) {
              errors.push({ examYear: yearNum, message: '真题原卷正文过短，无法覆盖保存' });
              continue;
            }

            const { data: updatedRow, error: updErr } = await admin
              .from('past_exam_papers')
              .update({
                title: nextTitle,
                paper_content: nextPaper,
                answer_content: nextAnswer,
                tags: nextTags,
                source_type: validSourceType,
                char_count: nextPaper.length + nextAnswer.length,
              })
              .eq('id', existing.id)
              .eq('user_id', userId)
              .select()
              .single();

            if (updErr) {
              errors.push({ examYear: yearNum, message: updErr.message });
              continue;
            }
            updated.push(updatedRow);
            continue;
          }
        }

        if (cleanPaper.length < 15) {
          errors.push({
            examYear: yearNum,
            message: existing
              ? '缺少原卷正文，无法新建记录'
              : '该年份未匹配到足够长度的真题原卷正文（如仅含解析请先导入原卷并选择“覆盖合并”）',
          });
          continue;
        }

        const { data: insertedRow, error: insErr } = await admin
          .from('past_exam_papers')
          .insert({
            user_id: userId,
            subject: subj,
            exam_year: yearNum,
            title: cleanTitle,
            source_type: validSourceType,
            paper_content: cleanPaper,
            answer_content: cleanAnswer,
            tags: cleanTags,
            char_count: cleanPaper.length + cleanAnswer.length,
          })
          .select()
          .single();

        if (insErr) {
          errors.push({ examYear: yearNum, message: insErr.message });
          continue;
        }
        inserted.push(insertedRow);
        if (insertedRow && !existingByYear.has(yearNum)) {
          existingByYear.set(yearNum, insertedRow);
        }
      }

      res.json({
        insertedCount: inserted.length,
        updatedCount: updated.length,
        skippedYears,
        errors,
        papers: [...inserted, ...updated],
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '批量导入历年真题失败' });
    }
  });

  app.delete('/api/past-exams/:id', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的真题记录 ID。' });
        return;
      }
      const admin = getAdminSupabase();
      const { error } = await admin
        .from('past_exam_papers')
        .delete()
        .eq('id', id)
        .eq('user_id', req.authUser!.id);

      if (error) throw new Error(error.message);
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除历年真题失败' });
    }
  });

  // GAP-06：追加历年真题刷题打卡记录（一刷/二刷/三刷）并可选同步写入成绩单
  app.post('/api/past-exams/:id/practice-logs', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      if (!UUID_REGEX.test(id)) {
        res.status(400).json({ error: '无效的真题记录 ID。' });
        return;
      }
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const { data: paper, error: fetchErr } = await admin
        .from('past_exam_papers')
        .select('*')
        .eq('id', id)
        .eq('user_id', userId)
        .maybeSingle();

      if (fetchErr) throw new Error(fetchErr.message);
      if (!paper) {
        res.status(404).json({ error: '未找到对应的历年真题记录或无权操作。' });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const result = validateAndAppendPracticeLog(
        (paper as { practice_logs_json?: unknown }).practice_logs_json,
        body,
        getChinaTodayDate()
      );
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }

      const { data: updatedPaper, error: updErr } = await admin
        .from('past_exam_papers')
        .update({ practice_logs_json: result.nextLogs })
        .eq('id', id)
        .eq('user_id', userId)
        .select('*')
        .single();

      if (updErr) {
        const lower = (updErr.message || '').toLowerCase();
        if (lower.includes('practice_logs_json') || (updErr as { code?: string }).code === '42703') {
          res.status(503).json({
            error:
              '数据库尚未执行 Batch 5 增量迁移（past_exam_papers.practice_logs_json 列缺失），请先在 Supabase SQL Editor 执行 20261230_batch5_past_exam_logs_and_reports.sql。',
          });
          return;
        }
        throw new Error(updErr.message);
      }

      // 可选同步写入 exam_submissions 成绩单（失败不阻断打卡主流程）
      let submissionSynced = false;
      let submissionId: string | null = null;
      if (body.syncToSubmission) {
        try {
          const roundLabel =
            result.entry.round === 1 ? '一刷' : result.entry.round === 2 ? '二刷' : '三刷';
          const accuracyPct =
            result.entry.max_score > 0
              ? Math.round((result.entry.score / result.entry.max_score) * 10000) / 100
              : 0;
          const passed = accuracyPct >= 60;
          const { data: subRow, error: subErr } = await admin
            .from('exam_submissions')
            .insert({
              user_id: userId,
              exam_id: null,
              subject: paper.subject,
              source: 'manual',
              total_questions: 1,
              correct_count: passed ? 1 : 0,
              total_score: result.entry.score,
              max_score: result.entry.max_score,
              accuracy_pct: accuracyPct,
              duration_seconds: Math.max(0, result.entry.duration_minutes * 60),
              per_question_json: [
                {
                  index: 1,
                  score: result.entry.score,
                  maxScore: result.entry.max_score,
                  isCorrect: passed,
                  knowledgePoint: `${paper.exam_year}年${paper.subject}真题 · ${roundLabel}`,
                },
              ],
            })
            .select('id')
            .single();
          if (!subErr && subRow?.id) {
            submissionSynced = true;
            submissionId = String(subRow.id);
          }
        } catch (syncErr) {
          console.warn(
            '[past-exams/practice-logs] optional exam_submissions sync skipped:',
            syncErr instanceof Error ? syncErr.message : String(syncErr)
          );
        }
      }

      res.status(201).json({
        paper: updatedPaper,
        log: result.entry,
        practiceLogs: result.nextLogs,
        submissionSynced,
        submissionId,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '保存真题刷题记录失败' });
    }
  });

  // GAP-06：删除历年真题单条刷题打卡记录
  app.delete('/api/past-exams/:id/practice-logs/:logId', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const id = String(req.params.id || '').trim();
      const logId = String(req.params.logId || '').trim();
      if (!UUID_REGEX.test(id) || !logId) {
        res.status(400).json({ error: '无效的真题 ID 或打卡记录 ID。' });
        return;
      }
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();
      const { data: paper, error: fetchErr } = await admin
        .from('past_exam_papers')
        .select('*')
        .eq('id', id)
        .eq('user_id', userId)
        .maybeSingle();

      if (fetchErr) throw new Error(fetchErr.message);
      if (!paper) {
        res.status(404).json({ error: '未找到对应的历年真题记录或无权操作。' });
        return;
      }

      const { found, nextLogs } = removePracticeLogById(
        (paper as { practice_logs_json?: unknown }).practice_logs_json,
        logId
      );
      if (!found) {
        res.status(404).json({ error: '未找到指定的打卡记录。' });
        return;
      }

      const { data: updatedPaper, error: updErr } = await admin
        .from('past_exam_papers')
        .update({ practice_logs_json: nextLogs })
        .eq('id', id)
        .eq('user_id', userId)
        .select('*')
        .single();

      if (updErr) {
        const lower = (updErr.message || '').toLowerCase();
        if (lower.includes('practice_logs_json') || (updErr as { code?: string }).code === '42703') {
          res.status(503).json({
            error:
              '数据库尚未执行 Batch 5 增量迁移（past_exam_papers.practice_logs_json 列缺失），请先在 Supabase SQL Editor 执行 20261230_batch5_past_exam_logs_and_reports.sql。',
          });
          return;
        }
        throw new Error(updErr.message);
      }

      res.json({ ok: true, paper: updatedPaper, practiceLogs: nextLogs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '删除真题打卡记录失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // Supabase 500MB Free-Tier Storage Audit & Safe Cleanup
  // ---------------------------------------------------------------------------
  app.get('/api/storage/stats', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();

      const [
        materialsRes,
        chunksRes,
        examsRes,
        questionsRes,
        wrongsRes,
        weakRes,
        jobsRes,
        draftsRes,
        essaysRes,
        reviewsRes,
        pastRes,
      ] = await Promise.all([
        admin.from('materials').select('id, char_count', { count: 'exact' }).eq('user_id', userId),
        admin.from('material_chunks').select('id', { count: 'exact', head: true }).eq('user_id', userId),
        admin.from('exams').select('id', { count: 'exact', head: true }).eq('user_id', userId),
        admin.from('questions').select('id', { count: 'exact', head: true }).eq('user_id', userId),
        admin.from('wrong_questions').select('id, mastery_status').eq('user_id', userId),
        admin.from('weak_points').select('id', { count: 'exact', head: true }).eq('user_id', userId),
        admin.from('background_jobs').select('id, status').eq('user_id', userId),
        admin.from('grading_drafts').select('id', { count: 'exact', head: true }).eq('user_id', userId),
        admin.from('essay_gradings').select('id', { count: 'exact', head: true }).eq('user_id', userId),
        admin.from('targeted_reviews').select('id', { count: 'exact', head: true }).eq('user_id', userId),
        admin.from('past_exam_papers').select('id, char_count').eq('user_id', userId),
      ]);

      const materialChars = (materialsRes.data || []).reduce(
        (sum, r) => sum + (Number(r.char_count) || 0),
        0
      );
      const pastExamChars = (pastRes.data || []).reduce(
        (sum, r) => sum + (Number(r.char_count) || 0),
        0
      );

      const materialCount = materialsRes.count ?? (materialsRes.data?.length || 0);
      const chunkCount = chunksRes.count ?? 0;
      const examCount = examsRes.count ?? 0;
      const questionCount = questionsRes.count ?? 0;
      const wrongList = wrongsRes.data || [];
      const masteredWrongCount = wrongList.filter((w) => w.mastery_status === '已掌握').length;
      const weakCount = weakRes.count ?? 0;
      const jobList = jobsRes.data || [];
      const finishedJobCount = jobList.filter((j) => j.status !== 'running').length;
      const draftCount = draftsRes.count ?? 0;
      const essayCount = essaysRes.error ? 0 : essaysRes.count ?? 0;
      const reviewCount = reviewsRes.error ? 0 : reviewsRes.count ?? 0;
      const pastCount = pastRes.error ? 0 : pastRes.data?.length || 0;

      // Conservative UTF-8 + PostgreSQL row/index overhead estimate (bytes)
      const estMaterialBytes = materialChars * 2.2 + chunkCount * 420 + materialCount * 512;
      const estPastBytes = pastExamChars * 2.2 + pastCount * 768;
      const estExamBytes = examCount * 1536 + questionCount * 1800;
      const estWrongBytes = wrongList.length * 1600 + weakCount * 640;
      const estArchiveBytes = essayCount * 5500 + reviewCount * 6500;
      const estTempBytes = jobList.length * 2400 + draftCount * 4096;

      const totalEstimatedBytes = Math.round(
        estMaterialBytes + estPastBytes + estExamBytes + estWrongBytes + estArchiveBytes + estTempBytes
      );

      res.json({
        freeQuotaMb: 500,
        estimatedUsedMb: Number((totalEstimatedBytes / (1024 * 1024)).toFixed(2)),
        usagePercent: Math.min(
          100,
          Number(((totalEstimatedBytes / (500 * 1024 * 1024)) * 100).toFixed(2))
        ),
        breakdown: [
          {
            key: 'materials',
            label: '教辅资料与知识切片',
            count: chunkCount,
            subLabel: `${materialCount} 本 / ${chunkCount} 条切片`,
            estimatedKb: Math.round(estMaterialBytes / 1024),
          },
          {
            key: 'past_exams',
            label: '近二十年历年真题库',
            count: pastCount,
            subLabel: `${pastCount} 套真题`,
            estimatedKb: Math.round(estPastBytes / 1024),
          },
          {
            key: 'exams',
            label: '模拟试卷与试题明细',
            count: examCount,
            subLabel: `${examCount} 套试卷 / ${questionCount} 题`,
            estimatedKb: Math.round(estExamBytes / 1024),
          },
          {
            key: 'wrongs',
            label: '错题本与薄弱点记忆',
            count: wrongList.length,
            subLabel: `${wrongList.length} 题（其中已掌握 ${masteredWrongCount} 题）`,
            estimatedKb: Math.round(estWrongBytes / 1024),
          },
          {
            key: 'archives',
            label: '作文批改与串讲归档',
            count: essayCount + reviewCount,
            subLabel: `${essayCount} 篇作文 / ${reviewCount} 条串讲`,
            estimatedKb: Math.round(estArchiveBytes / 1024),
          },
          {
            key: 'temp',
            label: '后台任务记录与暂存草稿',
            count: finishedJobCount + draftCount,
            subLabel: `${finishedJobCount} 条历史任务 / ${draftCount} 份草稿`,
            estimatedKb: Math.round(estTempBytes / 1024),
          },
        ],
        cleanable: {
          finishedJobCount,
          draftCount,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '统计数据库空间失败' });
    }
  });

  app.post('/api/storage/cleanup', requireAuth, async (req: AuthenticatedRequest, res) => {
    try {
      const { scope } = req.body as { scope?: string };
      const userId = req.authUser!.id;
      const admin = getAdminSupabase();

      if (scope === 'jobs_and_drafts') {
        const { data: deletedJobs } = await admin
          .from('background_jobs')
          .delete()
          .eq('user_id', userId)
          .neq('status', 'running')
          .select('id');

        const { data: deletedDrafts } = await admin
          .from('grading_drafts')
          .delete()
          .eq('user_id', userId)
          .select('id');

        res.json({
          ok: true,
          removedCount: (deletedJobs?.length || 0) + (deletedDrafts?.length || 0),
          message: `已清理 ${deletedJobs?.length || 0} 条历史异步任务记录与 ${deletedDrafts?.length || 0} 份作答草稿。`,
        });
        return;
      }

      res.status(400).json({ error: '无效的清理范围参数（仅支持清理临时任务与草稿）。' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '执行数据库瘦身失败' });
    }
  });

  // ---------------------------------------------------------------------------
  // 随题多轮追问助教接口（GAP-04：支持试卷题目/错题/复习调度/作文/难题剖析上下文）
  // ---------------------------------------------------------------------------
  type TutorContextType = 'question' | 'wrong' | 'review' | 'essay' | 'advisor';

  function isTutorContextType(val: unknown): val is TutorContextType {
    return (
      val === 'question' ||
      val === 'wrong' ||
      val === 'review' ||
      val === 'essay' ||
      val === 'advisor'
    );
  }

  function unwrapJoinedRow<T>(val: T | T[] | null | undefined): T | null {
    if (!val) return null;
    return Array.isArray(val) ? (val[0] ?? null) : val;
  }

  function formatTutorOptions(optionsJson: unknown): string {
    if (!Array.isArray(optionsJson) || optionsJson.length === 0) return '';
    return optionsJson
      .map((opt) => String(opt ?? '').trim())
      .filter(Boolean)
      .join('\n');
  }

  function formatTutorEssayContext(eRow: Record<string, unknown>): string {
    const variant = String(eRow.english_variant || '英语一').trim();
    const typeLabel = eRow.essay_type === 'small' ? '小作文（应用文）' : '大作文';
    const parts: string[] = [
      `【场景】考研${variant}${typeLabel}批改追问`,
      `【得分与档位】${eRow.score ?? 0} / ${eRow.max_score ?? 20} 分${
        eRow.tier_label ? `（${String(eRow.tier_label)}）` : ''
      }`,
    ];

    const promptTitle = String(eRow.prompt_title || '').trim();
    if (promptTitle) parts.push(`【题目要求】\n${promptTitle}`);

    const essayText = String(eRow.essay_text || '').trim();
    if (essayText) parts.push(`【学生作文原文】\n${essayText}`);

    const overallFeedback = String(eRow.overall_feedback || '').trim();
    if (overallFeedback) parts.push(`【阅卷总评】\n${overallFeedback}`);

    if (Array.isArray(eRow.sentence_deductions_json) && eRow.sentence_deductions_json.length > 0) {
      const lines = eRow.sentence_deductions_json
        .slice(0, 12)
        .map((item, idx) => {
          const d = (item || {}) as Record<string, unknown>;
          const sent = String(d.sentence || '').trim();
          const issue = String(d.issue_type || '').trim();
          const ded = String(d.deduction || '').trim();
          const corr = String(d.correction || '').trim();
          const exp = String(d.explanation || '').trim();
          return `${idx + 1}. 原句：${sent}${issue ? ` | 问题：${issue}` : ''}${
            ded ? `（${ded}）` : ''
          }${corr ? `\n   修改：${corr}` : ''}${exp ? `\n   说明：${exp}` : ''}`;
        })
        .filter(Boolean);
      if (lines.length > 0) {
        parts.push(`【逐句扣分点】\n${lines.join('\n')}`);
      }
    }

    if (Array.isArray(eRow.grammar_fixes_json) && eRow.grammar_fixes_json.length > 0) {
      const lines = eRow.grammar_fixes_json
        .slice(0, 12)
        .map((item, idx) => {
          const g = (item || {}) as Record<string, unknown>;
          const orig = String(g.original || '').trim();
          const corr = String(g.corrected || '').trim();
          const cat = String(g.category || '').trim();
          const note = String(g.note || '').trim();
          return `${idx + 1}. ${orig} -> ${corr}${cat ? `（${cat}）` : ''}${note ? `：${note}` : ''}`;
        })
        .filter(Boolean);
      if (lines.length > 0) {
        parts.push(`【语法与词汇纠错】\n${lines.join('\n')}`);
      }
    }

    if (Array.isArray(eRow.cliche_warnings_json) && eRow.cliche_warnings_json.length > 0) {
      const lines = eRow.cliche_warnings_json
        .slice(0, 8)
        .map((item, idx) => {
          const c = (item || {}) as Record<string, unknown>;
          const phrase = String(c.phrase || '').trim();
          const reason = String(c.reason || '').trim();
          const upgrade = String(c.upgrade_suggestion || '').trim();
          return `${idx + 1}. 套话「${phrase}」：${reason}${upgrade ? `；建议替换：${upgrade}` : ''}`;
        })
        .filter(Boolean);
      if (lines.length > 0) {
        parts.push(`【模板套话警示】\n${lines.join('\n')}`);
      }
    }

    const polishedRewrite = String(eRow.polished_rewrite || '').trim();
    if (polishedRewrite) parts.push(`【升格参考范文】\n${polishedRewrite}`);

    return parts.join('\n\n');
  }

  app.post(
    '/api/tutor/ask',
    requireAuth,
    heavyAiLimiter.middleware,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = (req.body || {}) as {
          contextType?: unknown;
          contextId?: unknown;
          contextText?: unknown;
          messages?: unknown;
          providerChoice?: unknown;
          provider?: unknown;
        };

        if (!isTutorContextType(body.contextType)) {
          res.status(400).json({
            error: '无效的 contextType，须为 question、wrong、review、essay 或 advisor 之一。',
          });
          return;
        }
        const contextType = body.contextType;

        // 校验可选的 contextId（若给出则必须通过 UUID 格式校验）
        let cleanContextId = '';
        if (body.contextId !== undefined && body.contextId !== null && body.contextId !== '') {
          if (typeof body.contextId !== 'string' || !UUID_REGEX.test(body.contextId.trim())) {
            res.status(400).json({ error: '无效的 contextId（须为合法 UUID）。' });
            return;
          }
          cleanContextId = body.contextId.trim();
        }

        // 校验并规整多轮对话消息：仅保留最近 10 条非空消息，每条 ≤ 4000 字符
        if (!Array.isArray(body.messages)) {
          res.status(400).json({ error: '缺少有效的对话消息列表（messages）。' });
          return;
        }

        const normalizedMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
        for (const item of body.messages) {
          if (!item || typeof item !== 'object') continue;
          const rawRole = (item as { role?: unknown }).role;
          const rawContent = (item as { content?: unknown }).content;
          if (rawRole !== 'user' && rawRole !== 'assistant') continue;
          if (typeof rawContent !== 'string') continue;
          const trimmed = rawContent.trim().slice(0, 4000);
          if (!trimmed) continue;
          normalizedMessages.push({ role: rawRole, content: trimmed });
        }

        const recentMessages = normalizedMessages.slice(-10);
        if (recentMessages.length === 0) {
          res.status(400).json({ error: '追问消息内容不能为空，请输入你的问题后再发送。' });
          return;
        }

        const cleanContextText =
          typeof body.contextText === 'string' ? body.contextText.trim().slice(0, 4000) : '';

        const userId = req.authUser!.id;
        const admin = getAdminSupabase();
        let dbContextBlock = '';

        // 按 contextType 与 contextId 查库加载上下文，并严格校验 user_id 归属
        if (contextType !== 'advisor' && cleanContextId) {
          if (contextType === 'question') {
            const { data: qRow, error: qErr } = await admin
              .from('questions')
              .select(
                'id, q_num, q_type, knowledge_point, difficulty, score_points, stem, options_json, answer, analysis, exams(title, subject, units)'
              )
              .eq('id', cleanContextId)
              .eq('user_id', userId)
              .maybeSingle();

            if (qErr) throw new Error(qErr.message);
            if (!qRow) {
              res.status(404).json({ error: '未找到对应题目记录或无权访问。' });
              return;
            }

            const examObj = unwrapJoinedRow(
              qRow.exams as
                | { title?: string; subject?: string; units?: string }
                | Array<{ title?: string; subject?: string; units?: string }>
                | null
            );
            const optionsText = formatTutorOptions(qRow.options_json);
            const parts: string[] = [
              `【科目与试卷】${examObj?.subject || '考研综合'}${
                examObj?.title ? ` · 《${examObj.title}》` : ''
              }${qRow.q_num ? ` 第 ${qRow.q_num} 题` : ''}`,
              `【题型与考点】${qRow.q_type || '综合题'} | 考点：${
                qRow.knowledge_point || examObj?.units || '未标注'
              }${qRow.difficulty ? ` | 难度：${qRow.difficulty}` : ''}`,
              `【题干】\n${String(qRow.stem || '').trim()}`,
            ];
            if (optionsText) parts.push(`【选项】\n${optionsText}`);
            if (qRow.answer) parts.push(`【标准答案】\n${String(qRow.answer).trim()}`);
            if (qRow.analysis) parts.push(`【参考解析】\n${String(qRow.analysis).trim()}`);
            dbContextBlock = parts.join('\n\n');
          } else if (contextType === 'wrong') {
            const { data: wRow, error: wErr } = await admin
              .from('wrong_questions')
              .select(
                '*, questions(id, q_num, q_type, knowledge_point, difficulty, score_points, stem, options_json, answer, analysis)'
              )
              .eq('id', cleanContextId)
              .eq('user_id', userId)
              .maybeSingle();

            if (wErr) throw new Error(wErr.message);
            if (!wRow) {
              res.status(404).json({ error: '未找到对应错题记录或无权访问。' });
              return;
            }

            const wRecord = wRow as Record<string, unknown>;
            const qObj = unwrapJoinedRow(
              wRow.questions as
                | {
                    q_type?: string;
                    knowledge_point?: string;
                    stem?: string;
                    options_json?: unknown;
                    answer?: string;
                    analysis?: string;
                  }
                | Array<{
                    q_type?: string;
                    knowledge_point?: string;
                    stem?: string;
                    options_json?: unknown;
                    answer?: string;
                    analysis?: string;
                  }>
                | null
            );
            const optionsText = formatTutorOptions(qObj?.options_json);
            const parts: string[] = [
              `【科目与错题归类】${String(wRecord.subject || '考研综合')} | 考点：${
                qObj?.knowledge_point || String(wRecord.unit_tag || '未标注')
              }${qObj?.q_type ? ` | 题型：${qObj.q_type}` : ''}`,
              `【错因与得分】错因：${String(wRecord.error_reason || '未标注')} | 得分：${
                wRecord.score ?? 0
              }/${wRecord.max_score ?? 10} | 掌握状态：${String(wRecord.mastery_status || '待巩固')}`,
            ];
            if (qObj?.stem) parts.push(`【原题干】\n${String(qObj.stem).trim()}`);
            if (optionsText) parts.push(`【选项】\n${optionsText}`);
            if (qObj?.answer) parts.push(`【标准答案】\n${String(qObj.answer).trim()}`);
            if (qObj?.analysis) parts.push(`【参考解析】\n${String(qObj.analysis).trim()}`);
            const thoughtProcess = String(wRecord.thought_process || '').trim();
            if (thoughtProcess) parts.push(`【学生错解与解题思路】\n${thoughtProcess}`);
            const aiFeedback = String(wRecord.ai_feedback || '').trim();
            if (aiFeedback) parts.push(`【历史批改与诊断笔记】\n${aiFeedback}`);
            const notes = String(wRecord.notes || '').trim();
            if (notes) parts.push(`【补充笔记】\n${notes}`);
            dbContextBlock = parts.join('\n\n');
          } else if (contextType === 'review') {
            const { data: rRow, error: rErr } = await admin
              .from('review_schedule')
              .select(
                '*, wrong_questions(*, questions!wrong_questions_question_id_fkey(id, q_type, stem, options_json, answer, analysis, knowledge_point, score_points)), weak_points(id, subject, sub_module, knowledge_point, hit_count, mastery_score, ai_summary)'
              )
              .eq('id', cleanContextId)
              .eq('user_id', userId)
              .maybeSingle();

            if (rErr) {
              if (isMissingTableErr(rErr, 'review_schedule')) {
                res.status(503).json({
                  error: '学习中心复习调度表尚未初始化，暂无法加载该复习上下文。',
                });
                return;
              }
              throw new Error(rErr.message);
            }
            if (!rRow) {
              res.status(404).json({ error: '未找到对应复习调度记录或无权访问。' });
              return;
            }

            const wqObj = unwrapJoinedRow(
              rRow.wrong_questions as Record<string, unknown> | Array<Record<string, unknown>> | null
            );
            const qObj = wqObj
              ? unwrapJoinedRow(
                  wqObj.questions as
                    | {
                        q_type?: string;
                        stem?: string;
                        options_json?: unknown;
                        answer?: string;
                        analysis?: string;
                        knowledge_point?: string;
                      }
                    | Array<{
                        q_type?: string;
                        stem?: string;
                        options_json?: unknown;
                        answer?: string;
                        analysis?: string;
                        knowledge_point?: string;
                      }>
                    | null
                )
              : null;
            const wpObj = unwrapJoinedRow(
              rRow.weak_points as
                | {
                    sub_module?: string;
                    knowledge_point?: string;
                    hit_count?: number;
                    mastery_score?: number;
                    ai_summary?: string;
                  }
                | Array<{
                    sub_module?: string;
                    knowledge_point?: string;
                    hit_count?: number;
                    mastery_score?: number;
                    ai_summary?: string;
                  }>
                | null
            );

            const parts: string[] = [
              `【复习条目】${String(rRow.subject || '考研综合')} · ${String(
                rRow.knowledge_point || wpObj?.knowledge_point || qObj?.knowledge_point || '核心考点'
              )}`,
            ];
            if (rRow.source_title) {
              parts.push(`【复习标题】${String(rRow.source_title).trim()}`);
            }
            if (qObj?.stem) {
              parts.push(`【关联错题题干】\n${String(qObj.stem).trim()}`);
              const optionsText = formatTutorOptions(qObj.options_json);
              if (optionsText) parts.push(`【选项】\n${optionsText}`);
              if (qObj.answer) parts.push(`【标准答案】\n${String(qObj.answer).trim()}`);
              if (qObj.analysis) parts.push(`【参考解析】\n${String(qObj.analysis).trim()}`);
            }
            if (wqObj) {
              const errReason = String(wqObj.error_reason || '').trim();
              if (errReason) parts.push(`【历史错因】${errReason}`);
              const thoughtProcess = String(wqObj.thought_process || '').trim();
              if (thoughtProcess) parts.push(`【学生历史错解/思路】\n${thoughtProcess}`);
              const aiFeedback = String(wqObj.ai_feedback || '').trim();
              if (aiFeedback) parts.push(`【历史批改与笔记】\n${aiFeedback}`);
            }
            if (wpObj) {
              parts.push(
                `【薄弱点画像】模块：${wpObj.sub_module || '核心模块'} | 命中次数：${
                  wpObj.hit_count ?? 1
                } | 当前掌握度：${wpObj.mastery_score ?? 0}%`
              );
              if (wpObj.ai_summary) {
                parts.push(`【薄弱点避坑总结】\n${String(wpObj.ai_summary).trim()}`);
              }
            }
            dbContextBlock = parts.join('\n\n');
          } else if (contextType === 'essay') {
            const { data: eRow, error: eErr } = await admin
              .from('essay_gradings')
              .select('*')
              .eq('id', cleanContextId)
              .eq('user_id', userId)
              .maybeSingle();

            if (eErr) {
              if (isMissingTableErr(eErr, 'essay_gradings')) {
                res.status(503).json({
                  error: '作文批改表尚未初始化，暂无法加载该作文上下文。',
                });
                return;
              }
              throw new Error(eErr.message);
            }
            if (!eRow) {
              res.status(404).json({ error: '未找到对应作文批改记录或无权访问。' });
              return;
            }

            dbContextBlock = formatTutorEssayContext(eRow as Record<string, unknown>);
          }
        }

        const caps = getLlmCapabilities();
        if (!caps.geminiReady && !caps.customReady) {
          res.status(503).json({
            error: '尚未配置大模型 API Key（Gemini 或兼容模型），暂无法使用 AI 助教追问。',
          });
          return;
        }

        const systemParts: string[] = [
          `你是一位专业、严谨且耐心的考研学科助教（Stepwise AI 助教），负责围绕学生当前的题目、错题、复习考点或作文批改结果进行多轮随题答疑。

【回答原则】
1. 全程使用中文作答（涉及英文作文原句、代码或专业术语时可保留英文并附中文解释）。
2. 严格紧扣下方提供的题目、标准答案、解析、历史错解/笔记与补充上下文来回答，绝不编造题目中没有给出的条件、数值、选项或结论；如果上下文缺失关键信息，请明确说明并提示学生补充。
3. 涉及数学、概率统计、算法复杂度或工科专业课公式时，务必使用标准 LaTeX 语法（行内公式用 $...$，独立公式用 $$...$$）。
4. 回答要像真人考研助教一样直击痛点：先正面回应学生的追问，再分步骤拆解思路或给出易错点提醒，避免空泛套话。`,
        ];

        if (dbContextBlock) {
          systemParts.push(`【当前关联学习上下文】\n${dbContextBlock}`);
        }
        if (cleanContextText) {
          systemParts.push(`【额外补充上下文】\n${cleanContextText}`);
        }

        const conversationText = recentMessages
          .map((m) => `${m.role === 'user' ? '学生' : '助教'}：${m.content}`)
          .join('\n\n');

        const prompt = `以下是与学生的多轮追问对话记录（请针对最后一条学生提问给出清晰、紧扣上下文的解答，直接输出回复正文，不要加“助教：”前缀）：

${conversationText}`;

        const llmRes = await generateText({
          systemInstruction: systemParts.join('\n\n'),
          prompt,
          provider: sanitizeProvider(body.providerChoice ?? body.provider),
        });

        res.json({
          reply: llmRes.text.trim(),
          usedProvider: llmRes.usedProvider,
        });
      } catch (err) {
        const rawMsg = err instanceof Error ? err.message.trim() : '';
        const errMsg = rawMsg
          ? /[\u4e00-\u9fa5]/.test(rawMsg)
            ? rawMsg
            : `AI 助教追问失败：${rawMsg}`
          : 'AI 助教追问失败，请稍后重试。';
        res.status(500).json({ error: errMsg });
      }
    }
  );

  // Periodic TTL cleanup for all in-memory async job maps & sliding-window rate limiters
  const memoryPruneTimer: unknown = setInterval(() => {
    pruneOldExamJobs();
    pruneOldRepracticeJobs();
    pruneOldReviewJobs();
    heavyAiLimiter.prune();
    ocrLimiter.prune();
  }, JOB_PRUNE_INTERVAL_MS);
  if (
    typeof memoryPruneTimer === 'object' &&
    memoryPruneTimer !== null &&
    'unref' in memoryPruneTimer &&
    typeof (memoryPruneTimer as { unref?: unknown }).unref === 'function'
  ) {
    (memoryPruneTimer as { unref: () => void }).unref();
  }

  // Register Stepwise 2.0 Study Center Routes
  registerStudyRoutes(app, { heavyAiRateLimiter: heavyAiLimiter.middleware });
  // Register Stepwise SRS Phase 1 Knowledge Card Routes
  registerSrsRoutes(app, { heavyAiRateLimiter: heavyAiLimiter.middleware });
  registerSheetGraderRoutes(app, {
    heavyAiRateLimiter: heavyAiLimiter.middleware,
    loadUserSubjectProfile,
  });
  registerProfileRoutes(app, {
    validateImagePayload,
  });
  registerSearchRoutes(app);

  // JSON error handler for Express payload errors
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      const errObj = err as {
        status?: number;
        statusCode?: number;
        type?: string;
        message?: string;
      } | null;
      if (
        errObj?.type === 'entity.too.large' ||
        errObj?.status === 413 ||
        errObj?.statusCode === 413
      ) {
        res.status(413).json({
          error: '请求体体积超过服务端上限，请压缩图片或拆分内容后再提交。',
        });
        return;
      }
      const message = err instanceof Error ? err.message : '服务器处理请求时发生异常';
      res.status(500).json({ error: message });
    }
  );

  const httpServer = http.createServer(app);
  // Prevent Node's default 5s keepAliveTimeout from racing with Render/Cloudflare 60s+ proxy timeouts
  httpServer.keepAliveTimeout = 65000;
  httpServer.headersTimeout = 66000;
  httpServer.requestTimeout = 300000;

  // ---------------------------------------------------------------------------
  // Vite Middleware (Dev) or Static Assets (Prod)
  // ---------------------------------------------------------------------------
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
        hmr: disableHmr ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    const assetsPath = path.join(distPath, 'assets');

    // Hashed JS/CSS/font/worker chunks in /assets are immutable for 1 year
    if (fs.existsSync(assetsPath)) {
      app.use(
        '/assets',
        express.static(assetsPath, {
          maxAge: '365d',
          immutable: true,
        })
      );
    }

    // Root static files: prevent stale caching of entry HTML, Service Worker & manifest
    app.use(
      express.static(distPath, {
        maxAge: '1h',
        setHeaders: (res, filePath) => {
          const base = path.basename(filePath);
          if (
            base === 'index.html' ||
            base === 'sw.js' ||
            base === 'manifest.webmanifest' ||
            base.startsWith('workbox-')
          ) {
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          }
        },
      })
    );

    app.get('/api/*', (_req, res) => {
      res.status(404).json({ error: 'API endpoint not found' });
    });

    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.on('error', (err) => {
    console.error('HTTP server error:', err);
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Kaoyan Exam Studio running on http://0.0.0.0:${PORT}`);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection in server:', reason);
});

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
