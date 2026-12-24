import { apiFetch } from './api';
import {
  ClientParseResult,
  extractDocumentInBrowser,
  splitTextIntoUploadBatches,
} from './docParser';
import { ProviderChoice, StudyMaterial, Subject } from '../types';

export interface UploadPreferences {
  fileConcurrency: 1 | 2 | 3;
  enableCompression: boolean;
}

export interface UploadResumeCheckpoint {
  createdMaterialId?: string;
  uploadedBatchIndices?: number[];
}

const UPLOAD_PREFS_KEY = 'day_in_day_out_upload_prefs_v1';
const MAX_PARSED_CACHE_ENTRIES = 6;
const MAX_PARSED_CACHE_TOTAL_CHARS = 20_000_000;
const PARSED_CACHE_TTL_MS = 30 * 60 * 1000;

interface ParsedCacheEntry {
  value: ClientParseResult;
  cachedAt: number;
}

// In-memory LRU+TTL parsed cache keyed by file fingerprint so retries never re-run Vision OCR or waste tokens
const parsedDocumentCache = new Map<string, ParsedCacheEntry>();

function pruneParsedDocumentCache(now = Date.now()): void {
  for (const [key, entry] of parsedDocumentCache.entries()) {
    if (now - entry.cachedAt > PARSED_CACHE_TTL_MS) {
      parsedDocumentCache.delete(key);
    }
  }

  let totalChars = 0;
  for (const entry of parsedDocumentCache.values()) {
    totalChars += Math.max(0, entry.value.totalChars || 0);
  }

  while (
    parsedDocumentCache.size > MAX_PARSED_CACHE_ENTRIES ||
    (parsedDocumentCache.size > 1 && totalChars > MAX_PARSED_CACHE_TOTAL_CHARS)
  ) {
    const oldestKey = parsedDocumentCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldest = parsedDocumentCache.get(oldestKey);
    if (oldest) {
      totalChars -= Math.max(0, oldest.value.totalChars || 0);
    }
    parsedDocumentCache.delete(oldestKey);
  }
}

function getCachedParsedDocument(cacheKey: string): ClientParseResult | undefined {
  const now = Date.now();
  pruneParsedDocumentCache(now);
  const entry = parsedDocumentCache.get(cacheKey);
  if (!entry) return undefined;
  // Refresh LRU order & timestamp
  parsedDocumentCache.delete(cacheKey);
  parsedDocumentCache.set(cacheKey, { value: entry.value, cachedAt: now });
  return entry.value;
}

function setCachedParsedDocument(cacheKey: string, value: ClientParseResult): void {
  const now = Date.now();
  if (parsedDocumentCache.has(cacheKey)) {
    parsedDocumentCache.delete(cacheKey);
  }
  parsedDocumentCache.set(cacheKey, { value, cachedAt: now });
  pruneParsedDocumentCache(now);
}

/**
 * 与服务端 server/rag.ts `chunkDocument(rawText, 1400, 120)` 保持一致的预切块逻辑，
 * 用于在并发上传前精确确定每批切片数并分配全局连续递增的 chunk_index，避免单段 >1000 块时撞号。
 */
function preChunkDocumentText(rawText: string, maxChars = 1400, overlap = 120): string[] {
  const normalized = rawText
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return [];

  const paragraphs = normalized.split(/\n{2,}/);
  const chunks: string[] = [];
  let buffer = '';

  const pushChunk = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    chunks.push(clean);
  };

  for (const para of paragraphs) {
    if ((buffer + '\n\n' + para).length <= maxChars) {
      buffer = buffer ? `${buffer}\n\n${para}` : para;
    } else {
      if (buffer) {
        pushChunk(buffer);
        const tail = buffer.slice(Math.max(0, buffer.length - overlap));
        buffer = para.length > maxChars ? '' : `${tail}\n\n${para}`;
      }
      if (para.length > maxChars) {
        for (let i = 0; i < para.length; i += maxChars - overlap) {
          pushChunk(para.slice(i, i + maxChars));
        }
        buffer = '';
      }
    }
  }
  if (buffer) {
    pushChunk(buffer);
  }
  return chunks;
}

function getParseCacheKey(file: File, skipOcr?: boolean, pageRange?: string): string {
  return `${file.name}::${file.size}::${file.lastModified}::${skipOcr ? 'noocr' : 'ocr'}::${
    (pageRange || '').trim() || 'all'
  }`;
}

export function getUploadPreferences(): UploadPreferences {
  try {
    const raw = localStorage.getItem(UPLOAD_PREFS_KEY);
    if (!raw) return { fileConcurrency: 2, enableCompression: true };
    const parsed = JSON.parse(raw) as Partial<UploadPreferences>;
    const conc =
      parsed.fileConcurrency === 1 || parsed.fileConcurrency === 3 ? parsed.fileConcurrency : 2;
    return {
      fileConcurrency: conc,
      enableCompression: parsed.enableCompression !== false,
    };
  } catch {
    return { fileConcurrency: 2, enableCompression: true };
  }
}

export function saveUploadPreferences(prefs: UploadPreferences): void {
  try {
    localStorage.setItem(UPLOAD_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export interface IngestMaterialParams {
  file: File;
  token: string;
  subject: Subject;
  bookName: string;
  defaultChapter: string;
  skipOcr?: boolean;
  pageRange?: string;
  providerChoice?: ProviderChoice;
  enableCompression?: boolean;
  checkpoint?: UploadResumeCheckpoint;
  onCheckpoint?: (next: UploadResumeCheckpoint) => void;
  onProgress?: (message: string) => void;
  onStage?: (stage: 'parsing' | 'uploading', progressPct: number) => void;
}

export interface IngestMaterialResult {
  material: StudyMaterial;
  ocrPageCount: number;
  chapterCount: number;
}

function isRetryableNetworkOrServerError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('网络') ||
    msg.includes('中断') ||
    msg.includes('重启') ||
    msg.includes('超时') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504') ||
    msg.includes('429') ||
    msg.includes('限流') ||
    msg.includes('高峰')
  );
}

async function withFiniteRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  const delays = [1000, 2400];
  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isRetryableNetworkOrServerError(err) || attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, delays[attempt] || 2000));
    }
  }
  throw lastErr;
}

function estimateParsingPct(msg: string): number {
  const ratioMatch = msg.match(/(\d+)\s*\/\s*(\d+)/);
  if (ratioMatch) {
    const cur = Number(ratioMatch[1]);
    const total = Math.max(1, Number(ratioMatch[2]));
    if (msg.includes('阶段 1/3')) {
      return Math.min(40, Math.max(5, Math.round((cur / total) * 40)));
    }
    if (msg.includes('阶段 2/3')) {
      return Math.min(64, 40 + Math.round((cur / total) * 24));
    }
  }
  const pctMatch = msg.match(/(\d+)%/);
  if (pctMatch) {
    return Math.min(60, Math.max(5, Math.round(Number(pctMatch[1]) * 0.6)));
  }
  return 18;
}

export async function ingestStudyMaterial({
  file,
  token,
  subject,
  bookName,
  defaultChapter,
  skipOcr,
  pageRange,
  providerChoice,
  enableCompression,
  checkpoint,
  onCheckpoint,
  onProgress,
  onStage,
}: IngestMaterialParams): Promise<IngestMaterialResult> {
  if (file.size > 500 * 1024 * 1024) {
    throw new Error('文件超过 500MB 浏览器解析上限，请拆分为单本或分卷后再导入。');
  }

  const prefs = getUploadPreferences();
  const useCompression = enableCompression ?? prefs.enableCompression;

  const derivedName = file.name.replace(/\.[^.]+$/, '').trim() || file.name;
  const cleanBookName = bookName.trim() || derivedName;
  const cleanChapter = defaultChapter.trim() || '全书综合';

  const cacheKey = getParseCacheKey(file, skipOcr, pageRange);
  let parsed = getCachedParsedDocument(cacheKey);

  if (parsed) {
    onStage?.('parsing', 64);
    onProgress?.('命中本地解析缓存（已跳过重复识图与 Token 消耗），继续分批上传...');
  } else {
    onStage?.('parsing', 5);
    parsed = await extractDocumentInBrowser(file, {
      token,
      bookName: cleanBookName,
      defaultChapter: cleanChapter,
      skipOcr,
      pageRange,
      providerChoice,
      onProgress: (msg) => {
        onProgress?.(msg);
        onStage?.('parsing', estimateParsingPct(msg));
      },
    });
    if (parsed.chapters.length > 0 && parsed.totalChars >= 20) {
      setCachedParsedDocument(cacheKey, parsed);
    }
  }

  if (parsed.chapters.length === 0 || parsed.totalChars < 20) {
    throw new Error(
      '未能从文件中提取到有效文本或公式内容，请检查文件是否为空或加密（如为纯扫描件请勿勾选“跳过图片页识图”）。'
    );
  }

  // 预切块计算每批准确切片数并分配连续递增 chunk_index，支持并发写入且彻底消除 >1000 块撞号
  const batchTasks: Array<{
    batchIdx: number;
    chapter: string;
    textSegment: string;
    startIndex: number;
  }> = [];
  let nextChunkIndex = 0;

  for (const ch of parsed.chapters) {
    const batches = splitTextIntoUploadBatches(ch.text, 800000);
    for (const piece of batches) {
      const preChunks = preChunkDocumentText(piece, 1400, 120);
      if (preChunks.length === 0) continue;
      const batchIdx = batchTasks.length;
      batchTasks.push({
        batchIdx,
        chapter: ch.chapter,
        textSegment: piece,
        startIndex: nextChunkIndex,
      });
      nextChunkIndex += preChunks.length;
    }
  }

  if (batchTasks.length === 0) {
    throw new Error(
      '未能从文件中提取到有效切片内容，请检查文件是否为空或加密（如为纯扫描件请勿勾选“跳过图片页识图”）。'
    );
  }

  onStage?.('uploading', 66);
  let createdMaterialId = checkpoint?.createdMaterialId || '';
  const uploadedSet = new Set<number>(checkpoint?.uploadedBatchIndices || []);

  if (!createdMaterialId) {
    onProgress?.('正在初始化 Supabase 纯文本教辅目录...');
    const initRes = await withFiniteRetry(() =>
      apiFetch<{ materialId: string }>('/api/materials/ingest-init', token, {
        method: 'POST',
        body: JSON.stringify({
          bookName: cleanBookName,
          filename: file.name,
          subject,
          defaultChapter: cleanChapter,
          fileType: parsed!.fileType,
          summary: parsed!.summary,
        }),
      })
    );
    if (!initRes.materialId) {
      throw new Error('初始化教辅记录失败，请刷新页面后重试。');
    }
    createdMaterialId = initRes.materialId;
    onCheckpoint?.({
      createdMaterialId,
      uploadedBatchIndices: Array.from(uploadedSet),
    });
  } else {
    onProgress?.(
      `已恢复断点进度（已完成 ${uploadedSet.size} 批切片），继续上传剩余部分...`
    );
  }

  const totalBatches = batchTasks.length;
  const pendingTasks = batchTasks.filter((t) => !uploadedSet.has(t.batchIdx));
  let cursor = 0;
  let finishedBatches = uploadedSet.size;
  const DB_CONCURRENCY = Math.min(6, Math.max(1, pendingTasks.length));

  const uploadWorker = async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= pendingTasks.length) break;

      const task = pendingTasks[idx];
      await withFiniteRetry(
        () =>
          apiFetch<{
            insertedCount: number;
            insertedChars: number;
            nextIndex: number;
          }>('/api/materials/ingest-batch', token, {
            method: 'POST',
            compressBody: useCompression,
            body: JSON.stringify({
              materialId: createdMaterialId,
              chapter: task.chapter,
              textSegment: task.textSegment,
              startIndex: task.startIndex,
            }),
          }),
        2
      );

      uploadedSet.add(task.batchIdx);
      onCheckpoint?.({
        createdMaterialId,
        uploadedBatchIndices: Array.from(uploadedSet),
      });

      finishedBatches = uploadedSet.size;
      const pct = Math.min(
        97,
        68 + Math.round((finishedBatches / Math.max(1, totalBatches)) * 29)
      );
      onStage?.('uploading', pct);
      onProgress?.(
        `阶段 3/3：${useCompression ? 'Gzip 压缩并发传输' : '并发写入切片'}（${finishedBatches} / ${totalBatches} 批 · ${task.chapter}）`
      );
    }
  };

  if (pendingTasks.length > 0) {
    await Promise.all(Array.from({ length: DB_CONCURRENCY }, () => uploadWorker()));
  }

  onStage?.('uploading', 98);
  onProgress?.('正在完成入库校验并释放本地临时缓存...');
  const finalRes = await withFiniteRetry(() =>
    apiFetch<{ material: StudyMaterial }>('/api/materials/ingest-finalize', token, {
      method: 'POST',
      body: JSON.stringify({ materialId: createdMaterialId }),
    })
  );

  // Release cached chapters once finalized in DB
  parsedDocumentCache.delete(cacheKey);

  const fallbackMaterial: StudyMaterial = finalRes?.material ?? {
    id: createdMaterialId,
    filename: file.name,
    book_name: cleanBookName,
    subject,
    unit_tag: cleanChapter,
    file_type: parsed.fileType,
    chunk_count: Math.max(1, Math.ceil(parsed.totalChars / 1400)),
    char_count: parsed.totalChars,
    summary: parsed.summary,
    created_at: new Date().toISOString(),
  };

  onStage?.('uploading', 100);
  return {
    material: fallbackMaterial,
    ocrPageCount: parsed.ocrPageCount,
    chapterCount: parsed.chapters.length,
  };
}
