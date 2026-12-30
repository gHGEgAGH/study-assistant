import crypto from 'node:crypto';
import type { Express, RequestHandler } from 'express';
import { requireAuth, type AuthenticatedRequest } from './supabase.ts';
import type { ProviderChoice } from './llm.ts';
import type { SubjectConfig } from '../src/types.ts';
import {
  gradeSheetBatchWorkflow,
  parseSheetPagesWorkflow,
  reparseSingleItemWorkflow,
  type SheetGradeBatchSummary,
  type SheetGradeItemInput,
  type SheetPageImageInput,
  type SheetParseMergedResult,
} from './sheetGraderAgent.ts';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_SHEET_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);
const MAX_SHEET_PAGES = 6;
const MAX_SINGLE_PAGE_BYTES = 6 * 1024 * 1024; // 6 MB
const MAX_TOTAL_PAGES_BYTES = 20 * 1024 * 1024; // 20 MB
const MAX_BATCH_ITEMS = 120;
const MAX_ANSWER_CHARS = 30_000;
const JOB_TTL_MS = 60 * 60 * 1000; // 1 hour

interface SheetParseJobState {
  id: string;
  userId: string;
  examId: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  totalPages: number;
  completedPages: number;
  pageStatuses: Record<number, 'pending' | 'running' | 'done' | 'error'>;
  stageLabel: string;
  exam?: { id: string; title: string; subject: string; mode: string };
  merged?: SheetParseMergedResult;
  usedProviders?: string[];
  error?: string;
  abortController?: AbortController;
  createdAt: string;
  updatedAtMs: number;
}

interface SheetGradeJobState {
  id: string;
  userId: string;
  examId: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  totalCount: number;
  gradedCount: number;
  stageLabel: string;
  summary?: SheetGradeBatchSummary;
  error?: string;
  abortController?: AbortController;
  createdAt: string;
  updatedAtMs: number;
}

function sanitizeProvider(raw: unknown): ProviderChoice {
  if (raw === 'gemini' || raw === 'openai_compatible') return raw;
  return 'auto';
}

function normalizeBase64Image(
  rawBase64: unknown,
  rawMime: unknown,
  maxBytes: number,
  label: string
): { ok: true; base64: string; mimeType: string; bytes: number } | { ok: false; status: number; error: string } {
  if (typeof rawBase64 !== 'string' || !rawBase64.trim()) {
    return { ok: false, status: 400, error: `缺少有效的${label}图片数据。` };
  }

  let data = rawBase64.trim();
  let mime = typeof rawMime === 'string' ? rawMime.trim().toLowerCase() : '';

  const dataUrlMatch = data.match(/^data:([^;]+);base64,(.+)$/i);
  if (dataUrlMatch) {
    if (!mime) mime = dataUrlMatch[1].trim().toLowerCase();
    data = dataUrlMatch[2].trim();
  }
  if (!mime) mime = 'image/jpeg';
  if (mime === 'image/jpg') mime = 'image/jpeg';

  if (!ALLOWED_SHEET_MIMES.has(mime)) {
    return { ok: false, status: 400, error: `${label}仅支持 JPG、PNG 或 WebP 格式图片。` };
  }

  const cleanB64 = data.replace(/\s+/g, '');
  const approxBytes = Math.floor((cleanB64.length * 3) / 4);
  if (approxBytes <= 0) {
    return { ok: false, status: 400, error: `${label}图片内容为空。` };
  }
  if (approxBytes > maxBytes) {
    return {
      ok: false,
      status: 413,
      error: `${label}单张图片过大（上限 ${Math.round(maxBytes / 1024 / 1024)} MB），请压缩后重试。`,
    };
  }

  return { ok: true, base64: cleanB64, mimeType: mime, bytes: approxBytes };
}

function validatePagesArray(
  rawPages: unknown,
  options?: { allowEmpty?: boolean }
): { ok: true; pages: SheetPageImageInput[] } | { ok: false; status: number; error: string } {
  if (!Array.isArray(rawPages)) {
    if (options?.allowEmpty) return { ok: true, pages: [] };
    return { ok: false, status: 400, error: '请至少上传 1 张答题纸照片。' };
  }
  if (rawPages.length === 0) {
    if (options?.allowEmpty) return { ok: true, pages: [] };
    return { ok: false, status: 400, error: '请至少上传 1 张答题纸照片。' };
  }
  if (rawPages.length > MAX_SHEET_PAGES) {
    return {
      ok: false,
      status: 400,
      error: `单次最多上传 ${MAX_SHEET_PAGES} 张答题纸照片，请精简或分批提交。`,
    };
  }

  const pages: SheetPageImageInput[] = [];
  let totalBytes = 0;

  for (let i = 0; i < rawPages.length; i += 1) {
    const item = rawPages[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') {
      return { ok: false, status: 400, error: `第 ${i + 1} 张图片参数无效。` };
    }
    const rawIdx = Number(item.pageIndex);
    const pageIndex = Number.isInteger(rawIdx) && rawIdx >= 0 && rawIdx < MAX_SHEET_PAGES ? rawIdx : i;
    const checked = normalizeBase64Image(
      item.base64 ?? item.imageBase64,
      item.mimeType,
      MAX_SINGLE_PAGE_BYTES,
      `第 ${pageIndex + 1} 页`
    );
    if (!checked.ok) return checked;
    totalBytes += checked.bytes;
    if (totalBytes > MAX_TOTAL_PAGES_BYTES) {
      return {
        ok: false,
        status: 413,
        error: `上传的答题纸图片总大小超过 ${Math.round(MAX_TOTAL_PAGES_BYTES / 1024 / 1024)} MB 上限，请减少页数或重新压缩。`,
      };
    }
    pages.push({
      pageIndex,
      base64: checked.base64,
      mimeType: checked.mimeType,
    });
  }

  return { ok: true, pages };
}

function serializeParseJob(job: SheetParseJobState) {
  return {
    id: job.id,
    examId: job.examId,
    status: job.status,
    totalPages: job.totalPages,
    completedPages: job.completedPages,
    pageStatuses: job.pageStatuses,
    stageLabel: job.stageLabel,
    exam: job.exam,
    merged: job.merged,
    usedProviders: job.usedProviders,
    error: job.error,
    createdAt: job.createdAt,
  };
}

function serializeGradeJob(job: SheetGradeJobState) {
  return {
    id: job.id,
    examId: job.examId,
    status: job.status,
    totalCount: job.totalCount,
    gradedCount: job.gradedCount,
    stageLabel: job.stageLabel,
    summary: job.summary,
    error: job.error,
    createdAt: job.createdAt,
  };
}

export function registerSheetGraderRoutes(
  app: Express,
  options: {
    heavyAiRateLimiter?: RequestHandler;
    loadUserSubjectProfile: (userId: string) => Promise<{ subjects: SubjectConfig[] }>;
  }
): void {
  const aiLimiter: RequestHandler =
    options.heavyAiRateLimiter || ((_req, _res, next) => next());

  const parseJobs = new Map<string, SheetParseJobState>();
  const gradeJobs = new Map<string, SheetGradeJobState>();

  const pruneExpiredJobs = () => {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [id, job] of parseJobs.entries()) {
      if (job.updatedAtMs < cutoff) {
        if (job.status === 'running') job.abortController?.abort();
        parseJobs.delete(id);
      }
    }
    for (const [id, job] of gradeJobs.entries()) {
      if (job.updatedAtMs < cutoff) {
        if (job.status === 'running') job.abortController?.abort();
        gradeJobs.delete(id);
      }
    }
  };

  // ---------------------------------------------------------------------------
  // 1. POST /api/sheet-grader/parse-jobs — 异步按页识别并对齐整张答题卡
  // ---------------------------------------------------------------------------
  app.post(
    '/api/sheet-grader/parse-jobs',
    requireAuth,
    aiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        pruneExpiredJobs();
        const userId = req.authUser!.id;
        const body = (req.body || {}) as Record<string, unknown>;
        const examId = String(body.examId || '').trim();
        if (!UUID_REGEX.test(examId)) {
          res.status(400).json({ error: '请选择有效的关联试卷。' });
          return;
        }

        const pagesCheck = validatePagesArray(body.pages);
        if (!pagesCheck.ok) {
          res.status(pagesCheck.status).json({ error: pagesCheck.error });
          return;
        }

        const providerChoice = sanitizeProvider(body.providerChoice);
        const jobId = crypto.randomUUID();
        const abortController = new AbortController();
        const pageStatuses: Record<number, 'pending' | 'running' | 'done' | 'error'> = {};
        for (const p of pagesCheck.pages) {
          pageStatuses[p.pageIndex] = 'pending';
        }

        const job: SheetParseJobState = {
          id: jobId,
          userId,
          examId,
          status: 'running',
          totalPages: pagesCheck.pages.length,
          completedPages: 0,
          pageStatuses,
          stageLabel: `正在启动整张答题卡识别（共 ${pagesCheck.pages.length} 页）...`,
          abortController,
          createdAt: new Date().toISOString(),
          updatedAtMs: Date.now(),
        };
        parseJobs.set(jobId, job);

        void (async () => {
          try {
            const result = await parseSheetPagesWorkflow({
              userId,
              examId,
              pages: pagesCheck.pages,
              providerChoice,
              signal: abortController.signal,
              onPageProgress: (info) => {
                job.pageStatuses[info.pageIndex] = info.status;
                job.completedPages = info.completedPages;
                job.stageLabel =
                  info.status === 'running'
                    ? `正在识别第 ${info.pageIndex + 1} 页（已完成 ${info.completedPages}/${info.totalPages} 页）...`
                    : `已完成 ${info.completedPages}/${info.totalPages} 页识别...`;
                job.updatedAtMs = Date.now();
              },
            });

            if (job.status === 'cancelled' || abortController.signal.aborted) {
              return;
            }
            job.status = 'done';
            job.exam = result.exam;
            job.merged = result.merged;
            job.usedProviders = result.usedProviders;
            job.completedPages = job.totalPages;
            job.stageLabel = `识别完成：已对齐 ${result.merged.summary.alignedCount}/${result.merged.summary.totalQuestions} 题`;
            job.abortController = undefined;
            job.updatedAtMs = Date.now();
          } catch (err) {
            if (job.status === 'cancelled' || abortController.signal.aborted) {
              return;
            }
            job.status = 'error';
            job.error = err instanceof Error ? err.message : '整张答题卡识别失败，请稍后重试。';
            job.stageLabel = '识别中断';
            job.abortController = undefined;
            job.updatedAtMs = Date.now();
          }
        })();

        res.status(202).json({ job: serializeParseJob(job) });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : '创建整张答题卡识别任务失败',
        });
      }
    }
  );

  app.get('/api/sheet-grader/parse-jobs/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    pruneExpiredJobs();
    const jobId = String(req.params.id || '').trim();
    const job = parseJobs.get(jobId);
    if (!job || job.userId !== req.authUser!.id) {
      res.status(404).json({ error: '未找到对应的识别任务或任务已过期。' });
      return;
    }
    res.json({ job: serializeParseJob(job) });
  });

  app.delete(
    '/api/sheet-grader/parse-jobs/:id',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const jobId = String(req.params.id || '').trim();
      const job = parseJobs.get(jobId);
      if (!job || job.userId !== req.authUser!.id) {
        res.status(404).json({ error: '未找到对应的识别任务。' });
        return;
      }
      if (job.status === 'running') {
        job.status = 'cancelled';
        job.stageLabel = '已取消识别';
        job.abortController?.abort();
        job.abortController = undefined;
        job.updatedAtMs = Date.now();
      }
      res.json({ ok: true, job: serializeParseJob(job) });
    }
  );

  // ---------------------------------------------------------------------------
  // 2. POST /api/sheet-grader/reparse-item — 单题框选高清重识
  // ---------------------------------------------------------------------------
  app.post(
    '/api/sheet-grader/reparse-item',
    requireAuth,
    aiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        const body = (req.body || {}) as Record<string, unknown>;
        const examId = String(body.examId || '').trim();
        const qNum = Number(body.qNum);
        if (!UUID_REGEX.test(examId)) {
          res.status(400).json({ error: '无效的试卷 ID。' });
          return;
        }
        if (!Number.isInteger(qNum) || qNum < 1 || qNum > 200) {
          res.status(400).json({ error: '无效的题号。' });
          return;
        }

        const imgCheck = normalizeBase64Image(
          body.imageBase64,
          body.mimeType,
          MAX_SINGLE_PAGE_BYTES,
          '单题局部截图'
        );
        if (!imgCheck.ok) {
          res.status(imgCheck.status).json({ error: imgCheck.error });
          return;
        }

        const result = await reparseSingleItemWorkflow({
          userId: req.authUser!.id,
          examId,
          qNum,
          imageBase64: imgCheck.base64,
          mimeType: imgCheck.mimeType,
          providerChoice: sanitizeProvider(body.providerChoice),
        });
        res.json(result);
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : '单题局部重识失败，请稍后重试。',
        });
      }
    }
  );

  // ---------------------------------------------------------------------------
  // 3. POST /api/sheet-grader/grade-jobs — 异步整卷批改（客观秒判 + 主观图文/纯文本精批）
  // ---------------------------------------------------------------------------
  app.post(
    '/api/sheet-grader/grade-jobs',
    requireAuth,
    aiLimiter,
    async (req: AuthenticatedRequest, res) => {
      try {
        pruneExpiredJobs();
        const userId = req.authUser!.id;
        const body = (req.body || {}) as Record<string, unknown>;
        const examId = String(body.examId || '').trim();
        if (!UUID_REGEX.test(examId)) {
          res.status(400).json({ error: '请选择有效的关联试卷。' });
          return;
        }

        if (!Array.isArray(body.items) || body.items.length === 0) {
          res.status(400).json({ error: '请至少勾选 1 道题目进行整卷批改。' });
          return;
        }
        if (body.items.length > MAX_BATCH_ITEMS) {
          res.status(400).json({ error: `单次整卷批改最多支持 ${MAX_BATCH_ITEMS} 题。` });
          return;
        }

        const cleanItems: SheetGradeItemInput[] = [];
        for (const raw of body.items) {
          if (!raw || typeof raw !== 'object') continue;
          const obj = raw as Record<string, unknown>;
          const qId = String(obj.questionId || '').trim();
          if (!UUID_REGEX.test(qId)) continue;
          const text = String(obj.recognizedAnswer || '').trim().slice(0, MAX_ANSWER_CHARS);
          const rawPageIdx = obj.pageIndex;
          const pageIndex =
            typeof rawPageIdx === 'number' &&
            Number.isInteger(rawPageIdx) &&
            rawPageIdx >= 0 &&
            rawPageIdx < MAX_SHEET_PAGES
              ? rawPageIdx
              : null;
          if (!text && pageIndex === null) continue;
          cleanItems.push({
            questionId: qId,
            recognizedAnswer: text,
            pageIndex,
            forceTextOnly: Boolean(obj.forceTextOnly),
          });
        }

        if (cleanItems.length === 0) {
          res.status(400).json({ error: '没有可批改的有效作答条目，请先核对答案。' });
          return;
        }

        const textOnlyMode = Boolean(body.textOnlyMode);
        const pagesCheck = validatePagesArray(body.pages, { allowEmpty: true });
        if (!pagesCheck.ok) {
          res.status(pagesCheck.status).json({ error: pagesCheck.error });
          return;
        }

        const autoArchiveSubmission = body.autoArchiveSubmission !== false;
        const durationSeconds = Math.max(
          0,
          Math.min(86400, Math.round(Number(body.durationSeconds) || 0))
        );
        const providerChoice = sanitizeProvider(body.providerChoice);

        const jobId = crypto.randomUUID();
        const abortController = new AbortController();
        const job: SheetGradeJobState = {
          id: jobId,
          userId,
          examId,
          status: 'running',
          totalCount: cleanItems.length,
          gradedCount: 0,
          stageLabel: `正在启动整卷批改（共 ${cleanItems.length} 题）...`,
          abortController,
          createdAt: new Date().toISOString(),
          updatedAtMs: Date.now(),
        };
        gradeJobs.set(jobId, job);

        void (async () => {
          try {
            const profile = await options.loadUserSubjectProfile(userId);
            const summary = await gradeSheetBatchWorkflow({
              userId,
              examId,
              items: cleanItems,
              pages: textOnlyMode ? [] : pagesCheck.pages,
              textOnlyMode,
              autoArchiveSubmission,
              durationSeconds,
              subjectConfigs: profile.subjects,
              providerChoice,
              signal: abortController.signal,
              onProgress: (info) => {
                job.gradedCount = info.gradedCount;
                job.totalCount = info.totalCount;
                job.stageLabel = info.stageLabel;
                job.updatedAtMs = Date.now();
              },
            });

            if (job.status === 'cancelled' || abortController.signal.aborted) {
              return;
            }
            job.status = 'done';
            job.gradedCount = summary.gradedCount;
            job.summary = summary;
            job.stageLabel = `整卷批改完成：${summary.earnedScore}/${summary.maxScore} 分（错题 ${summary.wrongCount} 道）`;
            job.abortController = undefined;
            job.updatedAtMs = Date.now();
          } catch (err) {
            if (job.status === 'cancelled' || abortController.signal.aborted) {
              return;
            }
            job.status = 'error';
            job.error = err instanceof Error ? err.message : '整卷批改失败，请稍后重试。';
            job.stageLabel = '批改中断';
            job.abortController = undefined;
            job.updatedAtMs = Date.now();
          }
        })();

        res.status(202).json({ job: serializeGradeJob(job) });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : '创建整卷批改任务失败',
        });
      }
    }
  );

  app.get('/api/sheet-grader/grade-jobs/:id', requireAuth, (req: AuthenticatedRequest, res) => {
    pruneExpiredJobs();
    const jobId = String(req.params.id || '').trim();
    const job = gradeJobs.get(jobId);
    if (!job || job.userId !== req.authUser!.id) {
      res.status(404).json({ error: '未找到对应的批改任务或任务已过期。' });
      return;
    }
    res.json({ job: serializeGradeJob(job) });
  });

  app.delete(
    '/api/sheet-grader/grade-jobs/:id',
    requireAuth,
    (req: AuthenticatedRequest, res) => {
      const jobId = String(req.params.id || '').trim();
      const job = gradeJobs.get(jobId);
      if (!job || job.userId !== req.authUser!.id) {
        res.status(404).json({ error: '未找到对应的批改任务。' });
        return;
      }
      if (job.status === 'running') {
        job.status = 'cancelled';
        job.stageLabel = '已取消批改';
        job.abortController?.abort();
        job.abortController = undefined;
        job.updatedAtMs = Date.now();
      }
      res.json({ ok: true, job: serializeGradeJob(job) });
    }
  );
}
