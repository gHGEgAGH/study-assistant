import { apiFetch } from './api';
import {
  extractDocumentInBrowser,
  splitTextIntoUploadBatches,
} from './docParser';
import { ProviderChoice, StudyMaterial, Subject } from '../types';

export interface IngestMaterialParams {
  file: File;
  token: string;
  subject: Subject;
  bookName: string;
  defaultChapter: string;
  skipOcr?: boolean;
  pageRange?: string;
  providerChoice?: ProviderChoice;
  onProgress?: (message: string) => void;
}

export interface IngestMaterialResult {
  material: StudyMaterial;
  ocrPageCount: number;
  chapterCount: number;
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
  onProgress,
}: IngestMaterialParams): Promise<IngestMaterialResult> {
  if (file.size > 150 * 1024 * 1024) {
    throw new Error('文件超过 150MB 浏览器解析上限，请拆分为单本或分卷后再导入。');
  }

  const derivedName = file.name.replace(/\.[^.]+$/, '').trim() || file.name;
  const cleanBookName = bookName.trim() || derivedName;
  const cleanChapter = defaultChapter.trim() || '全书综合';

  const parsed = await extractDocumentInBrowser(file, {
    token,
    bookName: cleanBookName,
    defaultChapter: cleanChapter,
    skipOcr,
    pageRange,
    providerChoice,
    onProgress,
  });

  if (parsed.chapters.length === 0 || parsed.totalChars < 20) {
    throw new Error('未能从文件中提取到有效文本或公式内容，请检查文件是否为空或加密（如为纯扫描件请勿勾选“跳过图片页识图”）。');
  }

  onProgress?.('正在初始化 Supabase 纯文本教辅目录...');
  let createdMaterialId = '';

  try {
    const { materialId } = await apiFetch<{ materialId: string }>(
      '/api/materials/ingest-init',
      token,
      {
        method: 'POST',
        body: JSON.stringify({
          bookName: cleanBookName,
          filename: file.name,
          subject,
          defaultChapter: cleanChapter,
          fileType: parsed.fileType,
          summary: parsed.summary,
        }),
      }
    );
    if (!materialId) {
      throw new Error('初始化教辅记录失败，请刷新页面后重试。');
    }
    createdMaterialId = materialId;

    // Flatten chapter batches with deterministic 1000-slot chunk_index strides so 4 batches can upload concurrently without index collisions
    const batchTasks: Array<{
      chapter: string;
      textSegment: string;
      startIndex: number;
    }> = [];

    for (const ch of parsed.chapters) {
      const batches = splitTextIntoUploadBatches(ch.text, 500000);
      for (const piece of batches) {
        batchTasks.push({
          chapter: ch.chapter,
          textSegment: piece,
          startIndex: batchTasks.length * 1000,
        });
      }
    }

    const totalBatches = batchTasks.length;
    let cursor = 0;
    let finishedBatches = 0;
    const DB_CONCURRENCY = Math.min(4, totalBatches);

    const uploadWorker = async () => {
      while (true) {
        const idx = cursor;
        cursor += 1;
        if (idx >= totalBatches) break;

        const task = batchTasks[idx];
        await apiFetch<{
          insertedCount: number;
          insertedChars: number;
          nextIndex: number;
        }>('/api/materials/ingest-batch', token, {
          method: 'POST',
          body: JSON.stringify({
            materialId,
            chapter: task.chapter,
            textSegment: task.textSegment,
            startIndex: task.startIndex,
          }),
        });

        finishedBatches += 1;
        onProgress?.(
          `阶段 3/3：正在并发写入大块切片（${finishedBatches} / ${totalBatches} 批 · ${task.chapter}）`
        );
      }
    };

    await Promise.all(Array.from({ length: DB_CONCURRENCY }, () => uploadWorker()));

    onProgress?.('正在完成入库校验并释放本地临时缓存...');
    const finalRes = await apiFetch<{ material: StudyMaterial }>(
      '/api/materials/ingest-finalize',
      token,
      {
        method: 'POST',
        body: JSON.stringify({ materialId }),
      }
    );

    const fallbackMaterial: StudyMaterial = finalRes?.material ?? {
      id: materialId,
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

    return {
      material: fallbackMaterial,
      ocrPageCount: parsed.ocrPageCount,
      chapterCount: parsed.chapters.length,
    };
  } catch (err) {
    if (createdMaterialId) {
      await apiFetch(`/api/materials/${createdMaterialId}`, token, {
        method: 'DELETE',
      }).catch(() => {});
    }
    throw err;
  }
}
