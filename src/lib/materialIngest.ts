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

// In-memory parsed cache keyed by file fingerprint so retries never re-run Vision OCR or waste tokens
const parsedDocumentCache = new Map<string, ClientParseResult>();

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
  let parsed = parsedDocumentCache.get(cacheKey);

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
      parsedDocumentCache.set(cacheKey, parsed);
    }
  }

  if (parsed.chapters.length === 0 || parsed.totalChars < 20) {
    throw new Error(
      '未能从文件中提取到有效文本或公式内容，请检查文件是否为空或加密（如为纯扫描件请勿勾选“跳过图片页识图”）。'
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

  // Flatten chapter batches with deterministic 1000-slot chunk_index strides so up to 6 batches upload concurrently without index collisions
  const batchTasks: Array<{
    batchIdx: number;
    chapter: string;
    textSegment: string;
    startIndex: number;
  }> = [];

  for (const ch of parsed.chapters) {
    const batches = splitTextIntoUploadBatches(ch.text, 800000);
    for (const piece of batches) {
      const batchIdx = batchTasks.length;
      batchTasks.push({
        batchIdx,
        chapter: ch.chapter,
        textSegment: piece,
        startIndex: batchIdx * 1000,
      });
    }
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
