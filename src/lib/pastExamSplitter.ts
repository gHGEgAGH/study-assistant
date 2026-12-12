import { Subject } from '../types';

export type CompendiumImportMode = 'auto' | 'papers_only' | 'answers_only';

export interface SplitPastExamDraft {
  id: string;
  examYear: number;
  title: string;
  paperContent: string;
  answerContent: string;
  tags: string[];
  selected: boolean;
  sourceFiles: string[];
}

interface RawYearSegment {
  year: number;
  role: 'paper' | 'answer' | 'auto';
  headerLine: string;
  body: string;
  fileName: string;
}

const TOC_DOT_LINE_REGEX = /(\.{3,}|·{3,}|…{2,}|_{4,})\s*\d*\s*$/;
const YEAR_RANGE_MIN = 1995;
const YEAR_RANGE_MAX = 2035;

const STRONG_HEADER_KEYWORDS =
  /(真题|试题|试卷|全国硕士|硕士研究生|研究生招生|研究生入学|数学[（(]?[一二三123][）)]?|英语[（(]?[一二12][）)]?|408|计算机学科专业基础|机械原理|理论力学|材料力学|自动控制|电路|信号与系统|自命题|专业课|参考答案|答案与解析|答案及解析|详细解析|逐题解析|标准答案|试题解析)/;

const ANSWER_HEADER_KEYWORDS =
  /(参考答案与解析|参考答案及解析|参考答案|答案与解析|答案及解析|答案解析|详细解析|逐题解析|参考解析|标准答案|试题解析|参考解答|解析部分)/;

const PAPER_HEADER_KEYWORDS = /(真题|试题|试卷|原题)/;

function isInlineAnswerHeading(line: string): boolean {
  const clean = line
    .trim()
    .replace(/^#{1,6}\s*/, '')
    .replace(/^\*\*|\*\*$/g, '')
    .trim();
  if (!clean || clean.length > 48) return false;
  if (/[。，；;]$/.test(clean)) return false;
  // Ignore numbered sub-questions like "1. 请给出参考答案"
  if (/^\d+[.、)）]/.test(clean)) return false;
  if (!ANSWER_HEADER_KEYWORDS.test(clean)) return false;
  // Allow "2025年参考答案与解析" / "参考答案与解析" / "【参考答案】", ignore "2025年真题及答案解析" (which starts the whole year block)
  const withoutAllowed = clean.replace(/试题解析/g, '');
  if (PAPER_HEADER_KEYWORDS.test(withoutAllowed)) return false;
  return true;
}

function isValidExamYear(y: number): boolean {
  return Number.isInteger(y) && y >= YEAR_RANGE_MIN && y <= YEAR_RANGE_MAX;
}

function cleanBlockText(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/^--- 第 \d+ 页 ---\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function detectYearHeader(rawLine: string): { year: number; headerText: string } | null {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.length > 85) return null;
  if (TOC_DOT_LINE_REGEX.test(trimmed)) return null;
  // Exclude normal prose sentences ending with full-stop/comma/semicolon
  if (/[。，；;]$/.test(trimmed)) return null;

  // Strip common markdown/bracket prefixes for analysis
  const normalized = trimmed
    .replace(/^#{1,6}\s*/, '')
    .replace(/^\*\*|\*\*$/g, '')
    .replace(/^[-*•]+\s*/, '')
    .trim();

  if (!normalized || normalized.length > 80) return null;

  // Pattern 1: Starts directly with or bracketed by a 4-digit year
  // e.g. "2024年全国硕士研究生...", "【2023年真题】", "2022 数学一", "2021年"
  const startMatch = normalized.match(
    /^(?:【|\[|（|\()?(199\d|20[0-3]\d)\s*(年)?(?:\s*[—–\-·:：]\s*|\s+|】|\]|）|\)|$)(.*)$/
  );
  if (startMatch) {
    const year = Number(startMatch[1]);
    const hasNian = Boolean(startMatch[2]);
    const rest = (startMatch[3] || '').trim();
    if (!isValidExamYear(year)) return null;

    // Bare year line like "2024" or "2024年" or "[2024]" -> accept
    if (rest.length === 0) {
      return { year, headerText: normalized };
    }
    // Line with "年" + short title or strong exam keyword
    if (hasNian && (STRONG_HEADER_KEYWORDS.test(normalized) || rest.length <= 28)) {
      // Avoid false hits like "2020年1月1日" or "2020年以来"
      if (/^(以来|以后|之前|起|底|初|左右|第[一二三四]季度|\d+月)/.test(rest)) {
        return null;
      }
      return { year, headerText: normalized };
    }
    // Without "年", require exam keyword so numbered equations/years don't false-trigger
    if (!hasNian && STRONG_HEADER_KEYWORDS.test(rest)) {
      return { year, headerText: normalized };
    }
  }

  // Pattern 2: Prefix before year, e.g. "一、2024年考研数学一真题", "第1套 2023年真题"
  const embeddedMatch = normalized.match(
    /^(?:第?[一二三四五六七八九十\d]+[套部分章节、.\s]*)?(?:【|\[)?(199\d|20[0-3]\d)\s*年.*$/
  );
  if (embeddedMatch && STRONG_HEADER_KEYWORDS.test(normalized)) {
    const year = Number(embeddedMatch[1]);
    if (isValidExamYear(year)) {
      return { year, headerText: normalized };
    }
  }

  return null;
}

function classifyHeaderRole(
  headerText: string,
  importMode: CompendiumImportMode
): 'paper' | 'answer' | 'auto' {
  if (importMode === 'papers_only') return 'paper';
  if (importMode === 'answers_only') return 'answer';

  const hasAnswer = ANSWER_HEADER_KEYWORDS.test(headerText);
  const hasPaper = PAPER_HEADER_KEYWORDS.test(headerText.replace(/试题解析/g, ''));

  if (hasAnswer && !hasPaper) return 'answer';
  if (hasPaper && !hasAnswer) return 'paper';
  return 'auto';
}

function splitInlinePaperAndAnswer(text: string): { paper: string; answer: string } {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.length > 52) continue;
    if (isInlineAnswerHeading(line)) {
      const before = cleanBlockText(lines.slice(0, i).join('\n'));
      const after = cleanBlockText(lines.slice(i).join('\n'));
      if (before.length >= 60 && after.length >= 30) {
        return { paper: before, answer: after };
      }
    }
  }
  return { paper: cleanBlockText(text), answer: '' };
}

function extractYearFromFileName(fileName: string): number | null {
  const match = fileName.match(/(199[5-9]|20[0-3]\d)/);
  if (!match) return null;
  const y = Number(match[1]);
  return isValidExamYear(y) ? y : null;
}

export function splitCompendiumTextsByYear(params: {
  documents: Array<{ fileName: string; text: string }>;
  subject: Subject;
  importMode: CompendiumImportMode;
}): SplitPastExamDraft[] {
  const { documents, subject, importMode } = params;
  const segments: RawYearSegment[] = [];

  for (const doc of documents) {
    const normalizedText = doc.text.replace(/\r\n/g, '\n');
    const lines = normalizedText.split('\n');

    let currentYear: number | null = null;
    let currentHeader = '';
    let buffer: string[] = [];

    const flushSegment = () => {
      if (currentYear === null) {
        buffer = [];
        return;
      }
      const body = cleanBlockText(buffer.join('\n'));
      buffer = [];
      // Filter out short TOC-like noise lines (< 60 chars)
      if (body.length < 60) return;

      segments.push({
        year: currentYear,
        role: classifyHeaderRole(currentHeader, importMode),
        headerLine: currentHeader,
        body,
        fileName: doc.fileName,
      });
    };

    for (const line of lines) {
      const hit = detectYearHeader(line);
      if (hit) {
        // Avoid resetting if exact same year header appears twice within 4 lines (e.g. page header repeat)
        if (currentYear === hit.year && buffer.join('\n').trim().length < 40) {
          currentHeader = `${currentHeader} ${hit.headerText}`.trim();
          continue;
        }
        flushSegment();
        currentYear = hit.year;
        currentHeader = hit.headerText;
        buffer.push(line);
      } else if (currentYear !== null) {
        buffer.push(line);
      }
    }
    flushSegment();

    // Fallback: if no internal year headers were found, try extracting year from filename
    const docHadSegments = segments.some((s) => s.fileName === doc.fileName);
    if (!docHadSegments) {
      const fileYear = extractYearFromFileName(doc.fileName);
      const cleaned = cleanBlockText(normalizedText);
      if (fileYear && cleaned.length >= 60) {
        const inferredRole: 'paper' | 'answer' | 'auto' =
          importMode === 'papers_only'
            ? 'paper'
            : importMode === 'answers_only'
            ? 'answer'
            : ANSWER_HEADER_KEYWORDS.test(doc.fileName)
            ? 'answer'
            : 'auto';
        segments.push({
          year: fileYear,
          role: inferredRole,
          headerLine: doc.fileName.replace(/\.[^/.]+$/, ''),
          body: cleaned,
          fileName: doc.fileName,
        });
      }
    }
  }

  // Merge segments by year (handling both interleaved paper+answer and two-half paper+answer compendiums)
  const grouped = new Map<
    number,
    {
      paperParts: string[];
      answerParts: string[];
      titles: string[];
      files: Set<string>;
    }
  >();

  for (const seg of segments) {
    let bucket = grouped.get(seg.year);
    if (!bucket) {
      bucket = {
        paperParts: [],
        answerParts: [],
        titles: [],
        files: new Set<string>(),
      };
      grouped.set(seg.year, bucket);
    }

    bucket.files.add(seg.fileName);
    if (seg.headerLine) bucket.titles.push(seg.headerLine);

    if (seg.role === 'answer') {
      bucket.answerParts.push(seg.body);
    } else if (seg.role === 'paper') {
      const split = splitInlinePaperAndAnswer(seg.body);
      bucket.paperParts.push(split.paper);
      if (split.answer) bucket.answerParts.push(split.answer);
    } else {
      // Auto role: check if we already have a paper block for this year (Layout B: papers first, answers second)
      const split = splitInlinePaperAndAnswer(seg.body);
      if (split.answer) {
        bucket.paperParts.push(split.paper);
        bucket.answerParts.push(split.answer);
      } else if (bucket.paperParts.length > 0) {
        // Subsequent block for the same year without explicit "真题" header is almost certainly its answer/analysis
        bucket.answerParts.push(seg.body);
      } else {
        bucket.paperParts.push(seg.body);
      }
    }
  }

  const drafts: SplitPastExamDraft[] = [];
  const sortedYears = Array.from(grouped.keys()).sort((a, b) => b - a);

  for (const year of sortedYears) {
    const bucket = grouped.get(year)!;
    const paperContent = cleanBlockText(bucket.paperParts.join('\n\n'));
    const answerContent = cleanBlockText(bucket.answerParts.join('\n\n'));

    const candidateTitle =
      bucket.titles.find((t) => !ANSWER_HEADER_KEYWORDS.test(t) || PAPER_HEADER_KEYWORDS.test(t)) ||
      `${year}年考研${subject}真题`;

    drafts.push({
      id: `${year}-${Math.random().toString(36).slice(2, 8)}`,
      examYear: year,
      title: candidateTitle.slice(0, 140),
      paperContent,
      answerContent,
      tags: [`${year}真题`, subject],
      selected: paperContent.length >= 15 || (importMode === 'answers_only' && answerContent.length >= 15),
      sourceFiles: Array.from(bucket.files),
    });
  }

  return drafts;
}
