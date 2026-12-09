import { PDFParse } from 'pdf-parse';
import mammoth from 'mammoth';
import { generateWithVision } from './llm.ts';

export interface ParsedDocument {
  text: string;
  fileType: string;
  usedVisionOcr: boolean;
}

export async function parseUploadedDocument(
  buffer: Buffer,
  filename: string,
  mimetype: string
): Promise<ParsedDocument> {
  const lower = filename.toLowerCase();

  if (lower.endsWith('.txt') || lower.endsWith('.md') || mimetype.startsWith('text/')) {
    return {
      text: buffer.toString('utf-8').trim(),
      fileType: lower.endsWith('.md') ? 'markdown' : 'text',
      usedVisionOcr: false,
    };
  }

  if (
    lower.endsWith('.docx') ||
    mimetype === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const result = await mammoth.extractRawText({ buffer });
    return {
      text: (result.value || '').trim(),
      fileType: 'docx',
      usedVisionOcr: false,
    };
  }

  if (lower.endsWith('.pdf') || mimetype === 'application/pdf') {
    let extractedText = '';
    let numPages = 1;
    const parser = new PDFParse({ data: buffer });
    try {
      const parsed = await parser.getText();
      extractedText = (parsed.text || '').trim();
      numPages = parsed.total || 1;
    } catch {
      extractedText = '';
    } finally {
      await parser.destroy().catch(() => {});
    }

    // Strip null bytes which PostgreSQL text columns reject
    extractedText = extractedText.replace(/\u0000/g, '');

    // If text layer is sparse (likely scanned PDF), allow vision OCR only for <= 3MB files
    const charsPerPage = extractedText.length / Math.max(1, numPages);
    if (extractedText.length < 100 || charsPerPage < 40) {
      if (buffer.length <= 3 * 1024 * 1024) {
        try {
          const ocr = await generateWithVision({
            systemInstruction:
              '你是专业的考研教辅扫描件文字与公式提取助手。请准确转录文档中的文字、数学公式（使用标准 LaTeX $...$ 和 $$...$$ 表示）以及代码/算法步骤，保持原有章节逻辑，不要凭空编造。',
            prompt: `请完整提取这份考研教辅 PDF（${filename}）中的知识点、定义、例题与公式内容：`,
            base64Data: buffer.toString('base64'),
            mimeType: 'application/pdf',
          });
          return {
            text: ocr.text.replace(/\u0000/g, ''),
            fileType: 'pdf_scanned',
            usedVisionOcr: true,
          };
        } catch {
          if (extractedText.length >= 40) {
            return {
              text: extractedText,
              fileType: 'pdf',
              usedVisionOcr: false,
            };
          }
          throw new Error(
            '该 PDF 为纯扫描图片版且当前识图失败，请改用带可复制文字层的 PDF、Word(.docx) 或 TXT/MD 文件。'
          );
        }
      }
      if (extractedText.length < 40) {
        throw new Error(
          '检测到该 PDF 为纯扫描图片版（无文字层），请按单章拆分至 3MB 以内，或使用带文字层的 PDF / Word(.docx) / TXT 文件上传。'
        );
      }
    }

    return {
      text: extractedText,
      fileType: 'pdf',
      usedVisionOcr: false,
    };
  }

  if (
    mimetype.startsWith('image/') ||
    /\.(png|jpe?g|webp)$/i.test(lower)
  ) {
    const safeMime = mimetype.startsWith('image/') ? mimetype : 'image/jpeg';
    const ocr = await generateWithVision({
      systemInstruction:
        '你是专业的考研笔记与讲义识图助手。请提取图片中的所有文字、数学公式（用 LaTeX $...$ 表示）以及数据结构/计算机组成原理图表说明。',
      prompt: `请完整识别并整理这张考研笔记/讲义图片（${filename}）中的核心内容：`,
      base64Data: buffer.toString('base64'),
      mimeType: safeMime,
    });
    return {
      text: ocr.text.replace(/\u0000/g, ''),
      fileType: 'image',
      usedVisionOcr: true,
    };
  }

  throw new Error(`暂不支持的文件格式：${filename}（支持 PDF、Word .docx、TXT/MD 及 PNG/JPG 图片）`);
}

function extractKeywords(text: string): string[] {
  const tokens = new Set<string>();
  // Extract English/code words & Chinese 2-4 char chunks
  const englishMatches = text.match(/[A-Za-z][A-Za-z0-9_+-]{1,24}/g) || [];
  for (const w of englishMatches) {
    tokens.add(w.toLowerCase());
  }
  const cjkMatches = text.match(/[\u4e00-\u9fa5]{2,8}/g) || [];
  for (const phrase of cjkMatches) {
    tokens.add(phrase);
    if (phrase.length > 3) {
      for (let i = 0; i <= phrase.length - 2; i++) {
        tokens.add(phrase.slice(i, i + 2));
      }
    }
  }
  return Array.from(tokens).slice(0, 80);
}

export function chunkDocument(
  rawText: string,
  maxChars = 750,
  overlap = 120
): Array<{ index: number; content: string; keywords: string[] }> {
  const normalized = rawText
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!normalized) return [];

  const paragraphs = normalized.split(/\n{2,}/);
  const chunks: Array<{ index: number; content: string; keywords: string[] }> = [];
  let buffer = '';

  const pushChunk = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    chunks.push({
      index: chunks.length,
      content: clean,
      keywords: extractKeywords(clean),
    });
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

export interface ChunkRow {
  id: string;
  filename: string;
  unit_tag: string;
  content: string;
  keywords: string[] | null;
}

export function rankRelevantChunks(
  chunks: ChunkRow[],
  query: string,
  preferredUnits: string[] = [],
  topK = 8
): ChunkRow[] {
  if (chunks.length === 0) return [];
  const queryKeywords = extractKeywords(query);
  const unitSet = new Set(preferredUnits.map((u) => u.trim().toLowerCase()).filter(Boolean));

  const scored = chunks.map((chunk) => {
    let score = 0;
    const lowerContent = chunk.content.toLowerCase();
    const lowerUnit = (chunk.unit_tag || '').toLowerCase();

    if (unitSet.size > 0) {
      for (const u of unitSet) {
        if (lowerUnit.includes(u) || lowerContent.includes(u)) {
          score += 6;
        }
      }
    }

    const chunkKwSet = new Set((chunk.keywords || []).map((k) => k.toLowerCase()));
    for (const qk of queryKeywords) {
      if (chunkKwSet.has(qk)) {
        score += 3;
      } else if (lowerContent.includes(qk)) {
        score += 1.5;
      }
    }

    return { chunk, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK).map((item) => item.chunk);
}
