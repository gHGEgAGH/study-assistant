import type * as PdfjsLib from 'pdfjs-dist';
import { apiFetch } from './api';
import { ProviderChoice } from '../types';

type PdfjsModule = typeof PdfjsLib;

let pdfjsPromise: Promise<PdfjsModule> | null = null;

async function loadPdfjs(): Promise<PdfjsModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]).then(([lib, workerMod]) => {
      lib.GlobalWorkerOptions.workerSrc = workerMod.default;
      return lib;
    });
  }
  return pdfjsPromise;
}

export interface ParsedChapterSegment {
  chapter: string;
  text: string;
}

export interface ClientParseResult {
  chapters: ParsedChapterSegment[];
  fileType: string;
  pageCount?: number;
  ocrPageCount: number;
  totalChars: number;
  summary: string;
}

export interface BrowserParseOptions {
  token: string;
  bookName: string;
  defaultChapter: string;
  skipOcr?: boolean;
  pageRange?: string;
  providerChoice?: ProviderChoice;
  onProgress?: (message: string) => void;
}

function cleanTextStr(input: string): string {
  return input.replace(/\u0000/g, '').trim();
}

async function readTextFileSafely(
  file: File,
  onProgress?: (message: string) => void
): Promise<string> {
  if (file.size <= 16 * 1024 * 1024 || typeof file.stream !== 'function') {
    return cleanTextStr(await file.text());
  }

  const reader = file.stream().getReader();
  const decoder = new TextDecoder('utf-8');
  const pieces: string[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      loaded += value.byteLength;
      pieces.push(decoder.decode(value, { stream: true }));
      const pct = Math.min(99, Math.round((loaded / Math.max(1, file.size)) * 100));
      onProgress?.(`正在流式读取超大文本（${pct}%）...`);
    }
  }
  const tail = decoder.decode();
  if (tail) pieces.push(tail);
  return cleanTextStr(pieces.join(''));
}

function createFileSliceRangeTransport(
  pdfjsLib: PdfjsModule,
  file: File,
  initialData: Uint8Array
) {
  class FileSliceRangeTransport extends pdfjsLib.PDFDataRangeTransport {
    private file: File;
    private aborted = false;

    constructor(targetFile: File, headData: Uint8Array) {
      super(targetFile.size, headData, false, targetFile.name);
      this.file = targetFile;
    }

    override requestDataRange(begin: number, end: number): void {
      if (this.aborted) return;
      const safeBegin = Math.max(0, begin);
      const safeEnd = Math.min(this.file.size, end);
      this.file
        .slice(safeBegin, safeEnd)
        .arrayBuffer()
        .then((buf) => {
          if (!this.aborted) {
            this.onDataRange(safeBegin, new Uint8Array(buf));
          }
        })
        .catch(() => {
          if (!this.aborted) {
            this.onDataRange(safeBegin, null);
          }
        });
    }

    override abort(): void {
      this.aborted = true;
      super.abort();
    }
  }

  return new FileSliceRangeTransport(file, initialData);
}

export function parsePageRange(rangeInput: string | undefined, totalPages: number): number[] {
  const clean = (rangeInput || '').trim();
  if (!clean) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }

  const normalized = clean
    .replace(/[，、；;]/g, ',')
    .replace(/[－—–~～至到]/g, '-')
    .replace(/\s+/g, '');

  const pages = new Set<number>();
  const parts = normalized.split(',').filter(Boolean);

  for (const part of parts) {
    if (part.includes('-')) {
      const [rawStart, rawEnd] = part.split('-');
      const start = Math.max(1, parseInt(rawStart || '1', 10));
      const end = Math.min(totalPages, parseInt(rawEnd || String(totalPages), 10));
      if (!Number.isNaN(start) && !Number.isNaN(end) && start <= end) {
        for (let p = start; p <= end; p++) {
          pages.add(p);
        }
      }
    } else {
      const p = parseInt(part, 10);
      if (!Number.isNaN(p) && p >= 1 && p <= totalPages) {
        pages.add(p);
      }
    }
  }

  const sorted = Array.from(pages).sort((a, b) => a - b);
  if (sorted.length === 0) {
    throw new Error(
      `页码范围“${clean}”无效（当前 PDF 共 ${totalPages} 页），示例：1-80 或 12-45, 80-120`
    );
  }
  return sorted;
}

function detectInlineChapterHeading(text: string): string | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 8);

  for (const line of lines) {
    const mdMatch = line.match(/^#{1,3}\s+(.{2,48})$/);
    if (mdMatch) {
      return mdMatch[1].replace(/\s+/g, ' ').trim();
    }
    const cnMatch = line.match(
      /^(第[一二三四五六七八九十百零\d]{1,4}[章讲单元篇](?:\s*[:：.\-—]?\s*[^\n]{0,36})?)$/
    );
    if (cnMatch && cnMatch[1].length <= 48) {
      return cnMatch[1].replace(/\s+/g, ' ').trim();
    }
    const enMatch = line.match(/^((?:Chapter|Unit)\s+\d+(?:\s*[:.\-—]?\s*[^\n]{0,36})?)$/i);
    if (enMatch && enMatch[1].length <= 48) {
      return enMatch[1].replace(/\s+/g, ' ').trim();
    }
  }
  return null;
}

function splitPlainTextByChapters(rawText: string, defaultChapter: string): ParsedChapterSegment[] {
  const lines = rawText.split(/\r?\n/);
  const map = new Map<string, string[]>();
  let current = defaultChapter || '全书综合';

  const appendLine = (ch: string, line: string) => {
    if (!map.has(ch)) map.set(ch, []);
    map.get(ch)!.push(line);
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed) {
      const detected = detectInlineChapterHeading(trimmed);
      if (detected) {
        current = detected;
      }
    }
    appendLine(current, line);
  }

  const segments: ParsedChapterSegment[] = [];
  for (const [chapter, chapterLines] of map.entries()) {
    const text = cleanTextStr(chapterLines.join('\n'));
    if (text.length >= 10) {
      segments.push({ chapter, text });
    }
  }
  return segments;
}

async function extractOutlineChapterMap(
  doc: PdfjsLib.PDFDocumentProxy
): Promise<Map<number, string>> {
  const pageChapterMap = new Map<number, string>();
  try {
    const outline = await doc.getOutline();
    if (!Array.isArray(outline) || outline.length === 0) {
      return pageChapterMap;
    }

    type OutlineItem = (typeof outline)[number];
    const queue: Array<{ item: OutlineItem; depth: number }> = outline.map((item) => ({
      item,
      depth: 0,
    }));

    let inspected = 0;
    while (queue.length > 0 && inspected < 180) {
      const { item, depth } = queue.shift()!;
      inspected += 1;
      const title = cleanTextStr(item.title || '').replace(/\s+/g, ' ').slice(0, 60);

      if (title && item.dest) {
        try {
          const destArray =
            typeof item.dest === 'string'
              ? await doc.getDestination(item.dest)
              : item.dest;
          if (Array.isArray(destArray) && destArray[0]) {
            const pageIndex = await doc.getPageIndex(destArray[0] as Parameters<typeof doc.getPageIndex>[0]);
            const pageNum = pageIndex + 1;
            if (!pageChapterMap.has(pageNum)) {
              pageChapterMap.set(pageNum, title);
            }
          }
        } catch {
          // Ignore malformed PDF bookmark entries
        }
      }

      if (depth < 1 && Array.isArray(item.items) && item.items.length > 0) {
        for (const child of item.items) {
          queue.push({ item: child, depth: depth + 1 });
        }
      }
    }
  } catch {
    // Ignore outline failures
  }
  return pageChapterMap;
}

function hasCanvasInk(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): boolean {
  try {
    const imgData = ctx.getImageData(0, 0, width, height).data;
    const step = 32; // Sample every 8th pixel (8 * 4 channels) for instant check
    let darkPixels = 0;
    let totalSampled = 0;
    for (let i = 0; i < imgData.length; i += step) {
      totalSampled += 1;
      if (imgData[i] < 238 || imgData[i + 1] < 238 || imgData[i + 2] < 238) {
        darkPixels += 1;
        if (darkPixels / Math.max(1, totalSampled) > 0.004 && darkPixels > 12) {
          return true;
        }
      }
    }
    return darkPixels > 12 && darkPixels / Math.max(1, totalSampled) > 0.0025;
  } catch {
    return true;
  }
}

async function renderPdfPageAsJpegDataUrl(
  page: PdfjsLib.PDFPageProxy
): Promise<string | null> {
  const baseViewport = page.getViewport({ scale: 1 });
  const targetWidth = 860;
  const scale = Math.min(1.5, Math.max(0.95, targetWidth / Math.max(1, baseViewport.width)));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('浏览器 Canvas 上下文不可用，无法渲染扫描页图像。');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  try {
    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    }).promise;

    if (!hasCanvasInk(ctx, canvas.width, canvas.height)) {
      return null;
    }

    return canvas.toDataURL('image/jpeg', 0.66);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function extractDocumentInBrowser(
  file: File,
  options: BrowserParseOptions
): Promise<ClientParseResult> {
  const lower = file.name.toLowerCase();
  const fallbackChapter = options.defaultChapter.trim() || '全书综合';

  if (lower.endsWith('.txt') || lower.endsWith('.md') || file.type.startsWith('text/')) {
    options.onProgress?.('正在本地读取文本并按章节整理...');
    const raw = await readTextFileSafely(file, options.onProgress);
    const chapters = splitPlainTextByChapters(raw, fallbackChapter);
    const totalChars = chapters.reduce((sum, c) => sum + c.text.length, 0);
    return {
      chapters,
      fileType: lower.endsWith('.md') ? 'markdown' : 'text',
      ocrPageCount: 0,
      totalChars,
      summary: (chapters[0]?.text || raw).slice(0, 180),
    };
  }

  if (
    lower.endsWith('.docx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    options.onProgress?.('正在按需加载 Word 解析器并识别章节...');
    const [arrayBuffer, mammothMod] = await Promise.all([
      file.arrayBuffer(),
      import('mammoth'),
    ]);
    const mammoth = mammothMod.default || mammothMod;
    const res = await mammoth.extractRawText({ arrayBuffer });
    const raw = cleanTextStr(res.value || '');
    const chapters = splitPlainTextByChapters(raw, fallbackChapter);
    const totalChars = chapters.reduce((sum, c) => sum + c.text.length, 0);
    return {
      chapters,
      fileType: 'docx',
      ocrPageCount: 0,
      totalChars,
      summary: (chapters[0]?.text || raw).slice(0, 180),
    };
  }

  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
    const useStreamingRange = file.size > 48 * 1024 * 1024;
    options.onProgress?.(
      useStreamingRange
        ? `正在按需加载 PDF 引擎并流式读取大体积文件（${(file.size / (1024 * 1024)).toFixed(1)}MB）...`
        : '正在按需加载本地 PDF 引擎（使用本地字库 · 原文件不上传云端）...'
    );
    const pdfjsLib = await loadPdfjs();

    let loadingTask: PdfjsLib.PDFDocumentLoadingTask;
    if (useStreamingRange) {
      const headLen = Math.min(file.size, 131072);
      const headBuf = await file.slice(0, headLen).arrayBuffer();
      const transport = createFileSliceRangeTransport(pdfjsLib, file, new Uint8Array(headBuf));
      loadingTask = pdfjsLib.getDocument({
        length: file.size,
        range: transport,
        rangeChunkSize: 524288,
        disableAutoFetch: true,
        disableStream: true,
        cMapUrl: '/pdfjs-cmaps/',
        cMapPacked: true,
        standardFontDataUrl: '/pdfjs-fonts/',
        verbosity: 0,
      });
    } else {
      const arrayBuffer = await file.arrayBuffer();
      loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(arrayBuffer),
        cMapUrl: '/pdfjs-cmaps/',
        cMapPacked: true,
        standardFontDataUrl: '/pdfjs-fonts/',
        verbosity: 0,
      });
    }

    const doc = await loadingTask.promise;
    const totalPages = doc.numPages;
    const targetPages = parsePageRange(options.pageRange, totalPages);
    const targetPageSet = new Set(targetPages);
    const outlineChapterMap = await extractOutlineChapterMap(doc);

    const chapterTexts = new Map<string, string[]>();
    const pageTexts = new Array<string>(totalPages).fill('');
    const nonSpaceLens = new Array<number>(totalPages).fill(0);
    let ocrPageCount = 0;
    let ocrFailedPages = 0;

    const sleepMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    const requestBatchOcrWithRetry = async (
      batchPages: Array<{ pageNum: number; imageBase64: string; mimeType: string }>
    ): Promise<Record<number, string>> => {
      const delays = [1200, 2800];
      let lastErr: unknown;
      for (let attempt = 0; attempt <= delays.length; attempt++) {
        try {
          const ocrRes = await apiFetch<{ results: Record<string, string> }>(
            '/api/materials/ocr-batch',
            options.token,
            {
              method: 'POST',
              body: JSON.stringify({
                pages: batchPages,
                bookName: options.bookName,
                providerChoice: options.providerChoice || 'auto',
              }),
            }
          );
          const mapped: Record<number, string> = {};
          for (const [k, v] of Object.entries(ocrRes.results || {})) {
            const num = Number(k);
            if (num && typeof v === 'string') {
              mapped[num] = cleanTextStr(v);
            }
          }
          return mapped;
        } catch (err) {
          lastErr = err;
          const msg = err instanceof Error ? err.message : String(err);
          const isTransient =
            msg.includes('503') ||
            msg.includes('429') ||
            msg.includes('高峰') ||
            msg.includes('限流') ||
            msg.includes('UNAVAILABLE') ||
            msg.includes('网络');
          if (!isTransient || attempt === delays.length) {
            throw err;
          }
          await sleepMs(delays[attempt]);
        }
      }
      throw lastErr;
    };

    try {
      // Phase 1: Parallel native text extraction (batches of 30 pages)
      const TEXT_BATCH_SIZE = 30;
      let extractedTargetCount = 0;
      let digitalPageCount = 0;
      let sumTargetChars = 0;

      for (let i = 0; i < targetPages.length; i += TEXT_BATCH_SIZE) {
        const batchNums = targetPages.slice(i, i + TEXT_BATCH_SIZE);
        extractedTargetCount = Math.min(targetPages.length, i + TEXT_BATCH_SIZE);
        options.onProgress?.(
          `阶段 1/3：极速提取 PDF 原生文本（${extractedTargetCount} / ${targetPages.length} 页）...`
        );

        await Promise.all(
          batchNums.map(async (pageNum) => {
            const page = await doc.getPage(pageNum);
            try {
              const content = await page.getTextContent();
              let line = '';
              for (const item of content.items) {
                if ('str' in item) {
                  line += item.str;
                  line += 'hasEOL' in item && item.hasEOL ? '\n' : ' ';
                }
              }
              const extracted = cleanTextStr(line);
              const nonSpaceLen = extracted.replace(/\s+/g, '').length;
              pageTexts[pageNum - 1] = extracted;
              nonSpaceLens[pageNum - 1] = nonSpaceLen;
              sumTargetChars += nonSpaceLen;
              if (nonSpaceLen >= 40) {
                digitalPageCount += 1;
              }
            } finally {
              page.cleanup();
            }
          })
        );
      }

      // Smart hybrid scan detection:
      // For predominantly digital PDFs, skip short cover/section-title pages (< 14 chars is threshold)
      // instead of needlessly sending them to multimodal Vision OCR.
      const isMostlyDigital =
        targetPages.length >= 6 &&
        digitalPageCount / targetPages.length >= 0.6 &&
        sumTargetChars / targetPages.length >= 160;
      const ocrThreshold = isMostlyDigital ? 14 : 35;

      const ocrQueue: number[] = [];
      if (!options.skipOcr) {
        for (const pageNum of targetPages) {
          if (nonSpaceLens[pageNum - 1] < ocrThreshold) {
            ocrQueue.push(pageNum);
          }
        }
      }

      // Phase 2: 2-pages-per-request x 5 concurrent workers (up to 10 scanned pages in flight)
      if (!options.skipOcr && ocrQueue.length > 0) {
        ocrQueue.sort((a, b) => a - b);
        const totalOcr = ocrQueue.length;
        const pagePairs: number[][] = [];
        for (let i = 0; i < totalOcr; i += 2) {
          pagePairs.push(ocrQueue.slice(i, i + 2));
        }

        let pairCursor = 0;
        let doneCount = 0;
        const CONCURRENCY = Math.min(5, pagePairs.length);

        const worker = async () => {
          while (true) {
            const idx = pairCursor;
            pairCursor += 1;
            if (idx >= pagePairs.length) break;

            const pair = pagePairs[idx];
            const renderedPages: Array<{
              pageNum: number;
              imageBase64: string;
              mimeType: string;
            }> = [];

            for (const pageNum of pair) {
              const page = await doc.getPage(pageNum);
              try {
                const jpegDataUrl = await renderPdfPageAsJpegDataUrl(page);
                if (jpegDataUrl) {
                  renderedPages.push({
                    pageNum,
                    imageBase64: jpegDataUrl,
                    mimeType: 'image/jpeg',
                  });
                }
              } finally {
                page.cleanup();
              }
            }

            if (renderedPages.length > 0) {
              try {
                const resultsMap = await requestBatchOcrWithRetry(renderedPages);
                for (const item of renderedPages) {
                  ocrPageCount += 1;
                  const ocrClean = resultsMap[item.pageNum];
                  if (ocrClean && ocrClean !== '[空白页]') {
                    pageTexts[item.pageNum - 1] = ocrClean;
                  }
                }
              } catch (ocrErr) {
                ocrFailedPages += renderedPages.length;
                if (
                  !pageTexts[pair[0] - 1] &&
                  (targetPages.length <= 4 || (ocrFailedPages >= 4 && ocrPageCount === 0))
                ) {
                  throw ocrErr;
                }
              }
            }

            doneCount += pair.length;
            options.onProgress?.(
              `阶段 2/3：正在双页并发识图（5 路双页并发 · ${Math.min(doneCount, totalOcr)} / ${totalOcr} 页）...`
            );
          }
        };

        await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
      }
    } finally {
      await doc.destroy().catch(() => {});
    }

    // Phase 3: Group extracted pages into chapters cleanly in order
    let currentChapter = fallbackChapter;
    const pushChapterText = (chapter: string, pageText: string) => {
      if (!chapterTexts.has(chapter)) chapterTexts.set(chapter, []);
      chapterTexts.get(chapter)!.push(pageText);
    };

    for (let i = 1; i <= totalPages; i++) {
      if (outlineChapterMap.has(i)) {
        currentChapter = outlineChapterMap.get(i)!;
      }
      if (!targetPageSet.has(i)) continue;

      const finalPageText = pageTexts[i - 1];
      if (finalPageText) {
        if (!outlineChapterMap.has(i)) {
          const heading = detectInlineChapterHeading(finalPageText);
          if (heading) {
            currentChapter = heading;
          }
        }
        pushChapterText(currentChapter, finalPageText);
      }
    }

    const chapters: ParsedChapterSegment[] = [];
    for (const [chapter, pages] of chapterTexts.entries()) {
      const joined = cleanTextStr(pages.join('\n\n'));
      if (joined.length >= 10) {
        chapters.push({ chapter, text: joined });
      }
    }

    const totalChars = chapters.reduce((sum, c) => sum + c.text.length, 0);
    return {
      chapters,
      fileType: ocrPageCount > 0 ? 'pdf-ocr-md' : 'pdf-text',
      pageCount: targetPages.length,
      ocrPageCount,
      totalChars,
      summary: (chapters[0]?.text || '').slice(0, 180),
    };
  }

  throw new Error(`暂不支持的文件格式：${file.name}（请上传 PDF、Word .docx 或 TXT/MD 文档）`);
}

export function splitTextIntoUploadBatches(text: string, maxBatchChars = 300000): string[] {
  const batches: string[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    let end = Math.min(text.length, cursor + maxBatchChars);
    if (end < text.length) {
      const lastBreak = text.lastIndexOf('\n\n', end);
      if (lastBreak > cursor + maxBatchChars * 0.5) {
        end = lastBreak + 2;
      }
    }
    const piece = text.slice(cursor, end).trim();
    if (piece) batches.push(piece);
    cursor = end;
  }
  return batches;
}
