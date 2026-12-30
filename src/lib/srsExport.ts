/**
 * Stepwise SRS Phase 2B — 卡片导入/导出纯函数模块
 * 支持：
 * 1. Stepwise JSON 完整备份（含 SRS 进度字段）
 * 2. 标准 CSV（带 UTF-8 BOM，Excel 友好）
 * 3. Anki 制表符 .txt（Front\tBack\tTags，可选 $...$/$$...$$ → \(...\)/\[...\] 转换）
 * 4. JSON 备份导入解析与冲突/异常行预览
 */

import type { KnowledgeCard, KnowledgeCardStatus, KnowledgeCardType, SrsState } from '../types';
import {
  parseTagsString,
  type BatchImportDefaults,
  type CreateSrsCardPayload,
} from './srsApi';

export interface SrsJsonImportCardPayload extends Omit<CreateSrsCardPayload, 'card_status'> {
  card_status?: KnowledgeCardStatus;
  srs_state?: SrsState;
  learning_step?: number;
  ease_factor?: number;
  interval_days?: number;
  reps?: number;
  lapses?: number;
  is_leech?: boolean;
  due_date?: string;
  due_at?: string;
  last_reviewed_at?: string | null;
}

export interface JsonImportParseResult {
  cards: SrsJsonImportCardPayload[];
  skippedRows: number;
  duplicateRows: number;
  hasProgressFields: boolean;
  warnings: string[];
}

const VALID_CARD_TYPES = new Set<KnowledgeCardType>(['qa', 'cloze', 'contrast', 'formula']);
const VALID_SRS_STATES = new Set<SrsState>(['new', 'learning', 'review', 'relearning']);
const VALID_CARD_STATUSES = new Set<KnowledgeCardStatus>(['active', 'suspended', 'archived']);

function escapeCsvCell(value: string): string {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/**
 * 将 Markdown LaTeX 定界符（$$...$$ 与 $...$）安全转换为 Anki MathJax 语法（\[...\] 与 \(...\)），
 * 保留转义的 \$（如 \$100）。
 */
export function convertLatexToAnkiMathJax(text: string): string {
  if (!text || !text.includes('$')) return text;

  const placeholder = '\u0000ESC_DOLLAR\u0000';
  let work = text.replace(/\\\$/g, placeholder);

  // 先处理块级公式 $$...$$
  work = work.replace(/\$\$([\s\S]+?)\$\$/g, (_m, inner: string) => `\\[${inner}\\]`);

  // 再处理行内公式 $...$（排除跨空行与首尾空格误匹配）
  work = work.replace(
    /(?<!\$)\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\$)/g,
    (_m, inner: string) => `\\(${inner}\\)`
  );

  return work.replaceAll(placeholder, '\\$');
}

/** 1. 导出 Stepwise JSON 完整备份（含全部 SRS 调度进度） */
export function formatSrsCardsAsJson(cards: KnowledgeCard[]): string {
  return JSON.stringify(
    {
      version: 'stepwise-srs-v1',
      exportedAt: new Date().toISOString(),
      total: cards.length,
      cards: cards.map((c) => ({
        subject: c.subject,
        sub_module: c.sub_module,
        chapter: c.chapter,
        card_type: c.card_type,
        front: c.front,
        back: c.back,
        hint: c.hint,
        tags: c.tags,
        source_excerpt: c.source_excerpt,
        card_status: c.card_status,
        srs_state: c.srs_state,
        learning_step: c.learning_step,
        ease_factor: c.ease_factor,
        interval_days: c.interval_days,
        reps: c.reps,
        lapses: c.lapses,
        is_leech: c.is_leech,
        due_date: c.due_date,
        due_at: c.due_at,
        last_reviewed_at: c.last_reviewed_at,
      })),
    },
    null,
    2
  );
}

/** 2. 导出标准 CSV（UTF-8 BOM，Excel 双击打开不乱码） */
export function formatSrsCardsAsCsv(cards: KnowledgeCard[]): string {
  const header = [
    'subject',
    'sub_module',
    'chapter',
    'card_type',
    'front',
    'back',
    'hint',
    'tags',
    'srs_state',
    'interval_days',
    'ease_factor',
    'due_date',
  ];

  const lines = [header.join(',')];
  for (const c of cards) {
    lines.push(
      [
        escapeCsvCell(c.subject),
        escapeCsvCell(c.sub_module),
        escapeCsvCell(c.chapter),
        escapeCsvCell(c.card_type),
        escapeCsvCell(c.front),
        escapeCsvCell(c.back),
        escapeCsvCell(c.hint || ''),
        escapeCsvCell((c.tags || []).join('|')),
        escapeCsvCell(c.srs_state),
        String(c.interval_days),
        String(c.ease_factor),
        escapeCsvCell(c.due_date),
      ].join(',')
    );
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

function sanitizeAnkiField(text: string, convertLatex: boolean): string {
  const base = convertLatex ? convertLatexToAnkiMathJax(text) : text;
  return base
    .replace(/\t/g, '  ')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n/g, '<br>');
}

/** 3. 导出 Anki 制表符 .txt（Front\tBack\tTags） */
export function formatSrsCardsAsAnkiTsv(
  cards: KnowledgeCard[],
  options?: { convertLatex?: boolean }
): string {
  const convertLatex = options?.convertLatex ?? true;
  const headerLines = [
    '#separator:tab',
    '#html:true',
    '#tags column:3',
  ];

  const rows = cards.map((c) => {
    const front = sanitizeAnkiField(
      c.hint ? `${c.front}\n[提示: ${c.hint}]` : c.front,
      convertLatex
    );
    const back = sanitizeAnkiField(c.back, convertLatex);
    const rawTags = [
      c.subject,
      c.sub_module !== '全书综合' ? c.sub_module : '',
      ...(c.tags || []),
    ]
      .map((t) => String(t || '').trim().replace(/\s+/g, '_'))
      .filter(Boolean);
    const uniqueTags = Array.from(new Set(rawTags)).join(' ');
    return `${front}\t${back}\t${uniqueTags}`;
  });

  return [...headerLines, ...rows].join('\n');
}

/** 解析 Stepwise JSON 备份文本并检测文件内重复与异常行 */
export function parseSrsJsonImportText(
  rawText: string,
  defaults: BatchImportDefaults
): JsonImportParseResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { cards: [], skippedRows: 0, duplicateRows: 0, hasProgressFields: false, warnings: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    return {
      cards: [],
      skippedRows: 0,
      duplicateRows: 0,
      hasProgressFields: false,
      warnings: [`JSON 格式解析失败：${err instanceof Error ? err.message : '无效 JSON'}`],
    };
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { cards?: unknown }).cards)
    ? ((parsed as { cards: unknown[] }).cards)
    : null;

  if (!rawList) {
    return {
      cards: [],
      skippedRows: 0,
      duplicateRows: 0,
      hasProgressFields: false,
      warnings: ['JSON 根节点须为卡片数组，或包含 cards 数组的对象（Stepwise 备份格式）。'],
    };
  }

  const cards: SrsJsonImportCardPayload[] = [];
  const warnings: string[] = [];
  const seenKeys = new Set<string>();
  let skippedRows = 0;
  let duplicateRows = 0;
  let hasProgressFields = false;

  rawList.forEach((item, idx) => {
    const rowNo = idx + 1;
    if (!item || typeof item !== 'object') {
      skippedRows += 1;
      warnings.push(`第 ${rowNo} 项不是有效的 JSON 对象，已跳过。`);
      return;
    }
    const obj = item as Record<string, unknown>;
    const front = String(obj.front ?? '').trim();
    const back = String(obj.back ?? '').trim();
    if (!front || !back) {
      skippedRows += 1;
      warnings.push(`第 ${rowNo} 项缺少 front 或 back，已跳过。`);
      return;
    }

    const subject = String(obj.subject ?? '').trim() || defaults.subject;
    const subModule = String(obj.sub_module ?? '').trim() || defaults.sub_module || '全书综合';
    const chapter = String(obj.chapter ?? '').trim() || defaults.chapter || '未分章节';
    const rawType = String(obj.card_type ?? '').trim().toLowerCase();
    const cardType: KnowledgeCardType = VALID_CARD_TYPES.has(rawType as KnowledgeCardType)
      ? (rawType as KnowledgeCardType)
      : defaults.card_type ?? 'qa';

    const dedupKey = `${subject}|${subModule}|${front.replace(/\s+/g, ' ').toLowerCase()}`;
    if (seenKeys.has(dedupKey)) {
      duplicateRows += 1;
      return;
    }
    seenKeys.add(dedupKey);

    const tags = Array.isArray(obj.tags)
      ? obj.tags.map((t) => String(t ?? '').trim()).filter(Boolean).slice(0, 20)
      : typeof obj.tags === 'string'
      ? parseTagsString(obj.tags)
      : [];

    const card: SrsJsonImportCardPayload = {
      subject: subject.slice(0, 60),
      sub_module: subModule.slice(0, 80),
      chapter: chapter.slice(0, 120),
      card_type: cardType,
      front: front.slice(0, 1000),
      back: back.slice(0, 4000),
      hint: String(obj.hint ?? '').trim().slice(0, 1000),
      tags,
      source_type: 'import',
      source_excerpt: String(obj.source_excerpt ?? '').trim().slice(0, 2000),
    };

    if (
      typeof obj.srs_state === 'string' &&
      VALID_SRS_STATES.has(obj.srs_state as SrsState)
    ) {
      card.srs_state = obj.srs_state as SrsState;
      hasProgressFields = true;
    }
    if (
      typeof obj.card_status === 'string' &&
      VALID_CARD_STATUSES.has(obj.card_status as KnowledgeCardStatus)
    ) {
      card.card_status = obj.card_status as KnowledgeCardStatus;
    }
    if (typeof obj.learning_step === 'number' && Number.isInteger(obj.learning_step)) {
      card.learning_step = Math.max(0, Math.min(20, obj.learning_step));
    }
    if (typeof obj.ease_factor === 'number' && Number.isFinite(obj.ease_factor)) {
      card.ease_factor = Math.max(1.3, Math.min(3.0, Math.round(obj.ease_factor * 100) / 100));
      hasProgressFields = true;
    }
    if (typeof obj.interval_days === 'number' && Number.isInteger(obj.interval_days)) {
      card.interval_days = Math.max(0, Math.min(365, obj.interval_days));
      hasProgressFields = true;
    }
    if (typeof obj.reps === 'number' && Number.isInteger(obj.reps)) {
      card.reps = Math.max(0, obj.reps);
      hasProgressFields = true;
    }
    if (typeof obj.lapses === 'number' && Number.isInteger(obj.lapses)) {
      card.lapses = Math.max(0, obj.lapses);
    }
    if (typeof obj.is_leech === 'boolean') {
      card.is_leech = obj.is_leech;
    }
    if (typeof obj.due_date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(obj.due_date)) {
      card.due_date = obj.due_date.slice(0, 10);
      hasProgressFields = true;
    }
    if (typeof obj.due_at === 'string' && !Number.isNaN(Date.parse(obj.due_at))) {
      card.due_at = obj.due_at;
    }
    if (typeof obj.last_reviewed_at === 'string' && !Number.isNaN(Date.parse(obj.last_reviewed_at))) {
      card.last_reviewed_at = obj.last_reviewed_at;
    }

    cards.push(card);
  });

  return { cards, skippedRows, duplicateRows, hasProgressFields, warnings };
}

export function triggerTextFileDownload(
  content: string,
  filename: string,
  mimeType: string
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
