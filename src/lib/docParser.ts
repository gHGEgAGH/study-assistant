import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import mammoth from 'mammoth';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface ClientParseResult {
  text: string;
  fileType: string;
  pageCount?: number;
  needsServerVisionFallback?: boolean;
}

export async function extractDocumentInBrowser(
  file: File,
  onProgress?: (message: string) => void
): Promise<ClientParseResult> {
  const lower = file.name.toLowerCase();

  if (lower.endsWith('.txt') || lower.endsWith('.md') || file.type.startsWith('text/')) {
    onProgress?.('正在读取文本内容...');
    const raw = await file.text();
    return {
      text: raw.replace(/\u0000/g, '').trim(),
      fileType: lower.endsWith('.md') ? 'markdown' : 'text',
    };
  }

  if (
    lower.endsWith('.docx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    onProgress?.('正在本地解析 Word 文档...');
    const arrayBuffer = await file.arrayBuffer();
    const res = await mammoth.extractRawText({ arrayBuffer });
    return {
      text: (res.value || '').replace(/\u0000/g, '').trim(),
      fileType: 'docx',
    };
  }

  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
    onProgress?.('正在加载 PDF 文档结构...');
    const arrayBuffer = await file.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(arrayBuffer),
      cMapUrl: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.296/cmaps/',
      cMapPacked: true,
      verbosity: 0,
    });

    const doc = await loadingTask.promise;
    const totalPages = doc.numPages;
    const pageTexts: string[] = [];

    try {
      for (let i = 1; i <= totalPages; i++) {
        if (i === 1 || i % 5 === 0 || i === totalPages) {
          onProgress?.(`正在本地提取 PDF 文字：第 ${i} / ${totalPages} 页`);
        }
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        let line = '';
        for (const item of content.items) {
          if ('str' in item) {
            line += item.str;
            if ('hasEOL' in item && item.hasEOL) {
              line += '\n';
            } else {
              line += ' ';
            }
          }
        }
        const cleanPage = line.replace(/\u0000/g, '').trim();
        if (cleanPage) {
          pageTexts.push(cleanPage);
        }
        page.cleanup();
      }
    } finally {
      await doc.destroy().catch(() => {});
    }

    const joined = pageTexts.join('\n\n').trim();
    if (joined.length < 60) {
      if (file.size <= 3 * 1024 * 1024) {
        return {
          text: joined,
          fileType: 'pdf',
          pageCount: totalPages,
          needsServerVisionFallback: true,
        };
      }
      throw new Error(
        `该 PDF（共 ${totalPages} 页）未检测到可复制文字层，属于纯扫描图片版，暂不支持超过 3MB 的纯扫描件；请使用带文字层的 PDF、Word(.docx) 或 TXT/MD 文件。`
      );
    }

    return {
      text: joined,
      fileType: 'pdf',
      pageCount: totalPages,
    };
  }

  if (file.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(lower)) {
    return {
      text: '',
      fileType: 'image',
      needsServerVisionFallback: true,
    };
  }

  throw new Error(`暂不支持的文件格式：${file.name}（支持 PDF、Word .docx、TXT/MD 及图片）`);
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
