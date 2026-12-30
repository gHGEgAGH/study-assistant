import { createHash } from 'node:crypto';
import { getAdminSupabase } from './supabase.ts';
import { generateJson, type ProviderChoice } from './llm.ts';
import type { KnowledgeCard, KnowledgeCardType } from '../src/types.ts';

export const MAX_EXTRACT_CHAPTERS = 3;
export const MAX_EXTRACT_CHUNKS = 25;
export const MAX_EXTRACT_CHARS = 35_000;
export const MIN_TARGET_CARDS = 8;
export const MAX_TARGET_CARDS = 25;
export const CHUNKS_PER_EXTRACT_BATCH = 4;

const VALID_CARD_TYPES: ReadonlySet<string> = new Set<KnowledgeCardType>([
  'qa',
  'cloze',
  'contrast',
  'formula',
]);

export interface MaterialChunkForExtract {
  id: string;
  chapter: string;
  unit_tag?: string;
  chunk_index: number;
  content: string;
}

export interface RawExtractedCardItem {
  card_type?: string;
  front?: string;
  back?: string;
  hint?: string;
  tags?: string[] | string;
  chapter?: string;
  source_excerpt?: string;
}

export interface NormalizedDraftCardInsert {
  user_id: string;
  subject: string;
  sub_module: string;
  chapter: string;
  card_type: KnowledgeCardType;
  front: string;
  back: string;
  hint: string;
  tags: string[];
  content_hash: string;
  source_type: 'material_ai';
  source_material_id: string;
  source_chunk_id: string | null;
  source_excerpt: string;
  card_status: 'draft';
}

function stripControlChars(text: string): string {
  return String(text || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

export function computeSrsContentHash(
  subject: string,
  subModule: string,
  front: string
): string {
  const normFront = front.trim().replace(/\s+/g, ' ').toLowerCase();
  const payload = `${subject}|${subModule}|${normFront}`;
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

/**
 * 确定性截断教辅切片到服务端预算硬上限（默认 25 块 / 35,000 字），
 * 防止超大教材一次性送入模型导致费用失控或超时。
 */
export function selectChunksWithinBudget(
  chunks: MaterialChunkForExtract[],
  maxChunks = MAX_EXTRACT_CHUNKS,
  maxChars = MAX_EXTRACT_CHARS
): {
  selected: MaterialChunkForExtract[];
  truncatedCount: number;
  totalChars: number;
} {
  const selected: MaterialChunkForExtract[] = [];
  let totalChars = 0;

  for (const chunk of chunks) {
    if (selected.length >= maxChunks) break;
    const contentLen = String(chunk.content || '').length;
    if (contentLen === 0) continue;
    if (selected.length > 0 && totalChars + contentLen > maxChars) {
      break;
    }
    selected.push(chunk);
    totalChars += contentLen;
  }

  return {
    selected,
    truncatedCount: Math.max(0, chunks.length - selected.length),
    totalChars,
  };
}

export function groupChunksIntoBatches<T>(items: T[], batchSize = CHUNKS_PER_EXTRACT_BATCH): T[][] {
  const safeSize = Math.max(1, Math.trunc(batchSize));
  const batches: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    batches.push(items.slice(i, i + safeSize));
  }
  return batches;
}

function normalizeCardType(raw: unknown, allowedTypes?: KnowledgeCardType[]): KnowledgeCardType {
  const lower = String(raw || '').trim().toLowerCase();
  let resolved: KnowledgeCardType = 'qa';
  if (VALID_CARD_TYPES.has(lower)) {
    resolved = lower as KnowledgeCardType;
  } else if (lower === '填空' || lower === '挖空') {
    resolved = 'cloze';
  } else if (lower === '对比' || lower === '辨析') {
    resolved = 'contrast';
  } else if (lower === '公式' || lower === '定理') {
    resolved = 'formula';
  }
  if (allowedTypes && allowedTypes.length > 0 && !allowedTypes.includes(resolved)) {
    return allowedTypes[0];
  }
  return resolved;
}

function normalizeTags(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw.map((t) => String(t ?? ''))
    : typeof raw === 'string'
    ? raw.split(/[,，;；|、]+/)
    : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const cleaned = stripControlChars(item).trim().slice(0, 40);
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * 清洗、校验并按 content_hash 去重 AI 提炼出的原始知识点草稿卡
 */
export function normalizeExtractedDraftCards(params: {
  rawItems: RawExtractedCardItem[];
  userId: string;
  subject: string;
  subModule: string;
  defaultChapter: string;
  materialId: string;
  chunkId: string | null;
  fallbackExcerpt: string;
  allowedTypes?: KnowledgeCardType[];
  existingHashes: Set<string>;
  maxRemaining: number;
}): {
  accepted: NormalizedDraftCardInsert[];
  skippedDuplicates: number;
  skippedInvalid: number;
} {
  const accepted: NormalizedDraftCardInsert[] = [];
  let skippedDuplicates = 0;
  let skippedInvalid = 0;

  for (const raw of params.rawItems) {
    if (accepted.length >= params.maxRemaining) break;
    if (!raw || typeof raw !== 'object') {
      skippedInvalid += 1;
      continue;
    }

    const front = stripControlChars(String(raw.front || '')).trim().slice(0, 1000);
    const back = stripControlChars(String(raw.back || '')).trim().slice(0, 4000);
    if (front.length < 3 || back.length < 2) {
      skippedInvalid += 1;
      continue;
    }

    const contentHash = computeSrsContentHash(params.subject, params.subModule, front);
    if (params.existingHashes.has(contentHash)) {
      skippedDuplicates += 1;
      continue;
    }
    params.existingHashes.add(contentHash);

    const hint = stripControlChars(String(raw.hint || '')).trim().slice(0, 1000);
    const chapter =
      stripControlChars(String(raw.chapter || '')).trim().slice(0, 120) ||
      params.defaultChapter ||
      '未分章节';
    const excerpt = stripControlChars(String(raw.source_excerpt || params.fallbackExcerpt))
      .trim()
      .slice(0, 500);

    accepted.push({
      user_id: params.userId,
      subject: params.subject.slice(0, 60),
      sub_module: params.subModule.slice(0, 80) || '全书综合',
      chapter,
      card_type: normalizeCardType(raw.card_type, params.allowedTypes),
      front,
      back,
      hint,
      tags: normalizeTags(raw.tags),
      content_hash: contentHash,
      source_type: 'material_ai',
      source_material_id: params.materialId,
      source_chunk_id: params.chunkId,
      source_excerpt: excerpt,
      card_status: 'draft',
    });
  }

  return { accepted, skippedDuplicates, skippedInvalid };
}

export async function extractCardsFromMaterialWorkflow(params: {
  userId: string;
  materialId: string;
  chapters: string[];
  subModule?: string;
  targetCards?: number;
  cardTypes?: KnowledgeCardType[];
  providerChoice?: ProviderChoice;
  signal?: AbortSignal;
  onProgress?: (info: {
    processedChunks: number;
    totalChunks: number;
    draftCount: number;
    stageLabel: string;
  }) => void;
}): Promise<{
  materialTitle: string;
  subject: string;
  subModule: string;
  draftCards: KnowledgeCard[];
  draftCardIds: string[];
  draftCount: number;
  skippedCount: number;
  processedChunks: number;
  totalChunks: number;
  truncatedChunks: number;
  usedProvider: string;
}> {
  const admin = getAdminSupabase();

  const { data: materialRow, error: matErr } = await admin
    .from('materials')
    .select('id, filename, book_name, subject, unit_tag')
    .eq('id', params.materialId)
    .eq('user_id', params.userId)
    .single();

  if (matErr || !materialRow) {
    throw new Error('未找到对应的教辅文档或无权访问。');
  }

  const subject = String(materialRow.subject || '综合备考').trim().slice(0, 60);
  const materialTitle = String(materialRow.book_name || materialRow.filename || '教辅资料').trim();
  const subModule =
    String(params.subModule || materialRow.unit_tag || '全书综合').trim().slice(0, 80) ||
    '全书综合';

  const cleanChapters = Array.from(
    new Set(params.chapters.map((c) => c.trim()).filter(Boolean))
  ).slice(0, MAX_EXTRACT_CHAPTERS);

  if (cleanChapters.length === 0) {
    throw new Error('请至少选择 1 个章节进行知识点提炼。');
  }

  // 拉取选中章节下的全部切片（兼容 chapter 与旧列 unit_tag）
  const { data: rawChunkRows, error: chunkErr } = await admin
    .from('material_chunks')
    .select('id, chapter, unit_tag, chunk_index, content')
    .eq('material_id', params.materialId)
    .eq('user_id', params.userId)
    .order('chunk_index', { ascending: true })
    .order('id', { ascending: true })
    .limit(500);

  if (chunkErr) {
    throw new Error(`读取教辅切片失败：${chunkErr.message}`);
  }

  const chapterSet = new Set(cleanChapters);
  const matchedChunks: MaterialChunkForExtract[] = (rawChunkRows || [])
    .filter((row) => {
      const ch = String(row.chapter || row.unit_tag || '未分章节').trim() || '未分章节';
      return chapterSet.has(ch);
    })
    .map((row) => ({
      id: String(row.id),
      chapter: String(row.chapter || row.unit_tag || '未分章节').trim() || '未分章节',
      unit_tag: String(row.unit_tag || ''),
      chunk_index: Number(row.chunk_index) || 0,
      content: String(row.content || ''),
    }));

  if (matchedChunks.length === 0) {
    throw new Error('所选章节下没有找到可提炼的文本切片。');
  }

  const budgetRes = selectChunksWithinBudget(
    matchedChunks,
    MAX_EXTRACT_CHUNKS,
    MAX_EXTRACT_CHARS
  );
  const selectedChunks = budgetRes.selected;
  const totalChunks = selectedChunks.length;

  // 读取该科目下已有非归档卡片的 hash 与正面摘要（去重 + 防 AI 重复造卡）
  const { data: existingCards } = await admin
    .from('knowledge_cards')
    .select('content_hash, front, chapter')
    .eq('user_id', params.userId)
    .eq('subject', subject)
    .neq('card_status', 'archived')
    .limit(1000);

  const existingHashes = new Set<string>();
  const existingFrontHints: string[] = [];
  for (const row of existingCards || []) {
    if (row.content_hash) existingHashes.add(String(row.content_hash));
    const ch = String(row.chapter || '');
    if (chapterSet.has(ch) && existingFrontHints.length < 30) {
      existingFrontHints.push(String(row.front || '').slice(0, 80));
    }
  }

  const desiredTotal = Math.max(
    MIN_TARGET_CARDS,
    Math.min(MAX_TARGET_CARDS, Math.round(Number(params.targetCards) || 16))
  );
  const allowedTypes: KnowledgeCardType[] =
    Array.isArray(params.cardTypes) && params.cardTypes.length > 0
      ? params.cardTypes.filter((t): t is KnowledgeCardType => VALID_CARD_TYPES.has(t))
      : ['qa', 'contrast', 'formula', 'cloze'];

  const batches = groupChunksIntoBatches(selectedChunks, CHUNKS_PER_EXTRACT_BATCH);
  const allCandidates: NormalizedDraftCardInsert[] = [];
  let skippedCount = 0;
  let processedChunks = 0;
  let usedProvider = '';

  const typeDescMap: Record<KnowledgeCardType, string> = {
    qa: 'qa（核心概念/定理/原理解释问答）',
    contrast: 'contrast（易混概念/算法/条件对比辨析）',
    formula: 'formula（关键公式/复杂度/推导结论与适用条件）',
    cloze: 'cloze（高频结论挖空，正面用【____】标出待回忆要点）',
  };
  const allowedTypeGuide = allowedTypes.map((t) => typeDescMap[t]).join('；');

  for (let bIdx = 0; bIdx < batches.length; bIdx += 1) {
    if (params.signal?.aborted) {
      throw new Error('教辅提炼任务已取消。');
    }
    if (allCandidates.length >= desiredTotal) {
      processedChunks = totalChunks;
      break;
    }

    const batch = batches[bIdx];
    const remainingQuota = desiredTotal - allCandidates.length;
    const remainingBatches = batches.length - bIdx;
    const batchTarget = Math.max(
      2,
      Math.min(remainingQuota, Math.ceil(remainingQuota / remainingBatches))
    );
    const primaryChunk = batch[0];

    params.onProgress?.({
      processedChunks,
      totalChunks,
      draftCount: allCandidates.length,
      stageLabel: `正在提炼第 ${bIdx + 1}/${batches.length} 批切片（已产出 ${allCandidates.length} 张草稿卡）...`,
    });

    const batchText = batch
      .map(
        (c, i) =>
          `[片段 ${i + 1} | 章节: ${c.chapter} | 切片#${c.chunk_index + 1}]\n${c.content.slice(0, 1800)}`
      )
      .join('\n\n');

    const dedupHint =
      existingFrontHints.length > 0 || allCandidates.length > 0
        ? `\n【已有卡片正面摘要（严禁重复出同义卡片）】：\n${[
            ...existingFrontHints,
            ...allCandidates.map((c) => c.front.slice(0, 70)),
          ]
            .slice(-35)
            .map((s) => `- ${s}`)
            .join('\n')}`
        : '';

    const systemInstruction = `你是资深备考教研专家，擅长把教材讲义提炼为高记忆保持率的原子化间隔重复（SRS）记忆卡（科目：【${subject}】）。
要求：
1. 每张卡片只聚焦 1 个高价值原子考点（绝不把整段教材原封不动塞进背面），正面提问精准可主动回想，背面直击核心结论、适用条件与常见坑点。
2. 覆盖指定题型：${allowedTypeGuide}。
3. 所有数学/工科公式严格使用 LaTeX（行内 $...$，独立 $$...$$），代码使用简洁 Markdown 代码块。
4. 必须严格输出合法 JSON 对象：
{
  "cards": [
    {
      "card_type": "qa | contrast | formula | cloze",
      "chapter": "所属章节名",
      "front": "正面问题或挖空题干（简洁明确）",
      "back": "背面精炼答案、适用条件与易错提醒",
      "hint": "一句话记忆提示（可选）",
      "tags": ["标签1", "标签2"],
      "source_excerpt": "对应讲义原文 1~2 句关键摘录"
    }
  ]
}`;

    const prompt = `请从以下《${materialTitle}》教辅讲义片段中提炼约 ${batchTarget} 张高质量原子知识点记忆卡（宁缺毋滥，不要凑数）：
- 科目：${subject}
- 模块：${subModule}
- 章节：${Array.from(new Set(batch.map((b) => b.chapter))).join('、')}${dedupHint}

【讲义原文片段】：
${batchText}

请按严格 JSON 格式输出 cards 数组：`;

    const res = await generateJson<{ cards?: RawExtractedCardItem[] }>({
      systemInstruction,
      prompt,
      provider: params.providerChoice,
    });
    if (!usedProvider) usedProvider = res.usedProvider;

    const rawItems = Array.isArray(res.data?.cards) ? res.data.cards : [];
    const normalized = normalizeExtractedDraftCards({
      rawItems,
      userId: params.userId,
      subject,
      subModule,
      defaultChapter: primaryChunk.chapter,
      materialId: params.materialId,
      chunkId: primaryChunk.id,
      fallbackExcerpt: primaryChunk.content.slice(0, 260),
      allowedTypes,
      existingHashes,
      maxRemaining: remainingQuota,
    });

    allCandidates.push(...normalized.accepted);
    skippedCount += normalized.skippedDuplicates;
    processedChunks += batch.length;

    params.onProgress?.({
      processedChunks,
      totalChunks,
      draftCount: allCandidates.length,
      stageLabel: `已完成 ${processedChunks}/${totalChunks} 个切片分析（已生成 ${allCandidates.length} 张草稿卡）...`,
    });
  }

  // 批量落库为 card_status='draft'（逐条容错唯一冲突，确保并发下也不中断）
  const insertedCards: KnowledgeCard[] = [];
  if (allCandidates.length > 0) {
    const { data: batchInserted, error: bulkErr } = await admin
      .from('knowledge_cards')
      .insert(allCandidates)
      .select('*');

    if (!bulkErr && Array.isArray(batchInserted)) {
      insertedCards.push(...(batchInserted as KnowledgeCard[]));
    } else {
      // Fallback: insert one-by-one so any duplicate content_hash is cleanly skipped
      for (const candidate of allCandidates) {
        const { data: singleRow, error: singleErr } = await admin
          .from('knowledge_cards')
          .insert(candidate)
          .select('*')
          .maybeSingle();
        if (!singleErr && singleRow) {
          insertedCards.push(singleRow as KnowledgeCard);
        } else if (singleErr?.code === '23505') {
          skippedCount += 1;
        }
      }
    }
  }

  return {
    materialTitle,
    subject,
    subModule,
    draftCards: insertedCards,
    draftCardIds: insertedCards.map((c) => c.id),
    draftCount: insertedCards.length,
    skippedCount,
    processedChunks,
    totalChunks,
    truncatedChunks: budgetRes.truncatedCount,
    usedProvider: usedProvider || 'AI',
  };
}
