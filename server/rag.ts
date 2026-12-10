import { generateWithVision, parseJsonSafely, ProviderChoice } from './llm.ts';

export async function ocrPdfPageImage(params: {
  base64Image: string;
  mimeType: string;
  bookName: string;
  pageNum: number;
  provider?: ProviderChoice;
}): Promise<string> {
  const res = await generateWithVision({
    systemInstruction:
      '你是专业的考研教辅公式与正文转录助手。请将图片中的考研教材/讲义页面精准提取为精简、干净的 Markdown 文本。所有数学公式、上下标、极限、积分、矩阵必须使用标准 LaTeX（行内 $...$，独立公式 $$...$$）；代码题使用 ```cpp 代码块；忽略页眉页脚和水印，只输出提取后的 Markdown 正文。',
    prompt: `请提取《${params.bookName}》第 ${params.pageNum} 页的完整文字、公式与例题内容：`,
    base64Data: params.base64Image,
    mimeType: params.mimeType,
    provider: params.provider,
    fastMode: true,
  });
  return res.text.replace(/\u0000/g, '').trim();
}

export async function ocrPdfPageBatch(params: {
  pages: Array<{ pageNum: number; base64Image: string; mimeType: string }>;
  bookName: string;
  provider?: ProviderChoice;
}): Promise<Record<number, string>> {
  if (params.pages.length === 0) return {};
  if (params.pages.length === 1) {
    const single = params.pages[0];
    const md = await ocrPdfPageImage({
      base64Image: single.base64Image,
      mimeType: single.mimeType,
      bookName: params.bookName,
      pageNum: single.pageNum,
      provider: params.provider,
    });
    return { [single.pageNum]: md };
  }

  const pageNumsList = params.pages.map((p) => p.pageNum).join('、');
  const results: Record<number, string> = {};

  try {
    const res = await generateWithVision({
      systemInstruction:
        '你是专业的考研教辅公式与正文转录助手。你将一次收到多张教材/讲义页面图片（按顺序对应指定页码）。请精准提取每一页的文字、例题与公式为精简 Markdown，数学公式使用 LaTeX（$...$ / $$...$$），代码用 ```cpp。必须严格输出 JSON 对象：{"pages":[{"pageNum":页码整数,"markdown":"该页提取的Markdown文本"}]}',
      prompt: `请按图片顺序依次提取《${params.bookName}》第 ${pageNumsList} 页的内容，返回严格 JSON（pages 数组长度必须与输入页数一致，pageNum 分别为 ${pageNumsList}）：`,
      images: params.pages.map((p) => ({
        base64Data: p.base64Image,
        mimeType: p.mimeType,
      })),
      provider: params.provider,
      jsonMode: true,
      fastMode: true,
    });

    const parsed = parseJsonSafely<{
      pages?: Array<{ pageNum?: number; markdown?: string }>;
    }>(res.text);

    if (Array.isArray(parsed?.pages)) {
      parsed.pages.forEach((item, idx) => {
        const num = Number(item?.pageNum) || params.pages[idx]?.pageNum;
        if (num && typeof item?.markdown === 'string') {
          results[num] = item.markdown.replace(/\u0000/g, '').trim();
        }
      });
    }
  } catch {
    // Fall back gracefully to individual pages below
  }

  // Fallback for any missing page in the batch
  const missing = params.pages.filter((p) => !(p.pageNum in results));
  if (missing.length > 0) {
    await Promise.all(
      missing.map(async (p) => {
        results[p.pageNum] = await ocrPdfPageImage({
          base64Image: p.base64Image,
          mimeType: p.mimeType,
          bookName: params.bookName,
          pageNum: p.pageNum,
          provider: params.provider,
        });
      })
    );
  }

  return results;
}

function extractKeywords(text: string): string[] {
  const tokens = new Set<string>();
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

/**
 * Large-block chunking (1200-1500 chars per chunk) to preserve Supabase 500MB quota
 * and avoid excessive index fragmentation.
 */
export function chunkDocument(
  rawText: string,
  maxChars = 1400,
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
  chapter?: string;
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
    const lowerChapter = (chunk.chapter || chunk.unit_tag || '').toLowerCase();

    if (unitSet.size > 0) {
      for (const u of unitSet) {
        if (lowerChapter.includes(u) || lowerContent.includes(u)) {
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
