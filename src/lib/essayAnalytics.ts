import type {
  EssayClicheWarning,
  EssayGradingRecord,
  EssayGrammarFix,
} from '../types';
import type { CreateSrsCardPayload } from './srsApi';

export type EssaySubScoreKey = 'content' | 'language' | 'coherence' | 'format_and_prompt';

export interface EssayTrendPoint {
  id: string;
  dateLabel: string;
  createdAt: string;
  score: number;
  maxScore: number;
  pct: number;
  title: string;
  variant: string;
}

export interface EssayDimensionAverage {
  key: EssaySubScoreKey;
  label: string;
  avgScore: number;
  avgMax: number;
  avgPct: number;
  sampleCount: number;
}

export interface EssayClicheTopItem {
  phrase: string;
  count: number;
  highRiskCount: number;
  latestReason: string;
  latestUpgrade: string;
}

export interface EssayIssueTopItem {
  label: string;
  count: number;
  sampleOriginal: string;
  sampleCorrected: string;
}

export interface EssayTrendStats {
  totalCount: number;
  smallSeries: EssayTrendPoint[];
  largeSeries: EssayTrendPoint[];
  dimensionAverages: EssayDimensionAverage[];
  topCliches: EssayClicheTopItem[];
  topGrammarIssues: EssayIssueTopItem[];
}

export const ESSAY_DIMENSION_META: Array<{ key: EssaySubScoreKey; label: string }> = [
  { key: 'content', label: '内容要点与立意' },
  { key: 'language', label: '语言准确与丰富度' },
  { key: 'coherence', label: '段落结构与衔接' },
  { key: 'format_and_prompt', label: '格式与审题契合度' },
];

function formatMonthDay(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(5, 10) || '--';
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${m}/${day}`;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function normalizePhraseKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[“”"'.,!?;:()（）]+/g, '')
    .replace(/\s+/g, ' ');
}

function normalizeIssueCategory(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[：:。.；;]+$/g, '');
}

/**
 * 纯前端聚合英语作文历史批改记录：
 * - 小作文 / 大作文各自按时间正序的得分序列
 * - 四维评分（内容/语言/结构/格式审题）均分与平均得分率
 * - 高频套话 Top 5 与高频语法/扣分病灶 Top 5
 */
export function computeEssayTrendStats(history: EssayGradingRecord[]): EssayTrendStats {
  const sorted = [...(Array.isArray(history) ? history : [])].sort((a, b) => {
    const ta = new Date(a.created_at).getTime();
    const tb = new Date(b.created_at).getTime();
    return (Number.isFinite(ta) ? ta : 0) - (Number.isFinite(tb) ? tb : 0);
  });

  const smallSeries: EssayTrendPoint[] = [];
  const largeSeries: EssayTrendPoint[] = [];

  const dimSums: Record<
    EssaySubScoreKey,
    { scoreSum: number; maxSum: number; pctSum: number; count: number }
  > = {
    content: { scoreSum: 0, maxSum: 0, pctSum: 0, count: 0 },
    language: { scoreSum: 0, maxSum: 0, pctSum: 0, count: 0 },
    coherence: { scoreSum: 0, maxSum: 0, pctSum: 0, count: 0 },
    format_and_prompt: { scoreSum: 0, maxSum: 0, pctSum: 0, count: 0 },
  };

  const clicheMap = new Map<
    string,
    {
      phrase: string;
      count: number;
      highRiskCount: number;
      latestReason: string;
      latestUpgrade: string;
    }
  >();

  const issueMap = new Map<
    string,
    {
      label: string;
      count: number;
      sampleOriginal: string;
      sampleCorrected: string;
    }
  >();

  for (const rec of sorted) {
    const score = Number(rec.score) || 0;
    const maxScore = Number(rec.max_score) > 0 ? Number(rec.max_score) : rec.essay_type === 'small' ? 10 : 20;
    const pct = Math.min(100, Math.max(0, round1((score / maxScore) * 100)));
    const point: EssayTrendPoint = {
      id: rec.id,
      dateLabel: formatMonthDay(rec.created_at),
      createdAt: rec.created_at,
      score: round1(score),
      maxScore: round1(maxScore),
      pct,
      title: rec.prompt_title || (rec.essay_type === 'small' ? '小作文' : '大作文'),
      variant:
        rec.english_variant ||
        (rec.essay_type === 'large' && maxScore === 15 ? '英语二' : '英语一'),
    };
    if (rec.essay_type === 'small') {
      smallSeries.push(point);
    } else {
      largeSeries.push(point);
    }

    // 四维均分统计
    const subScores = rec.sub_scores_json || {};
    for (const { key } of ESSAY_DIMENSION_META) {
      const item = subScores[key];
      if (!item || typeof item.score !== 'number' || typeof item.max !== 'number' || item.max <= 0) {
        continue;
      }
      dimSums[key].scoreSum += item.score;
      dimSums[key].maxSum += item.max;
      dimSums[key].pctSum += (item.score / item.max) * 100;
      dimSums[key].count += 1;
    }

    // 高频套话聚合
    if (Array.isArray(rec.cliche_warnings_json)) {
      for (const cw of rec.cliche_warnings_json) {
        const phrase = String(cw?.phrase || '').trim();
        if (!phrase) continue;
        const key = normalizePhraseKey(phrase);
        if (!key) continue;
        const existing = clicheMap.get(key);
        if (existing) {
          existing.count += 1;
          if (cw.risk_level === 'high') existing.highRiskCount += 1;
          if (cw.reason) existing.latestReason = cw.reason;
          if (cw.upgrade_suggestion) existing.latestUpgrade = cw.upgrade_suggestion;
        } else {
          clicheMap.set(key, {
            phrase,
            count: 1,
            highRiskCount: cw.risk_level === 'high' ? 1 : 0,
            latestReason: String(cw.reason || ''),
            latestUpgrade: String(cw.upgrade_suggestion || ''),
          });
        }
      }
    }

    // 高频语法病灶与逐句扣分类型聚合
    if (Array.isArray(rec.grammar_fixes_json)) {
      for (const gf of rec.grammar_fixes_json) {
        const label = normalizeIssueCategory(String(gf?.category || ''));
        if (!label) continue;
        const key = label.toLowerCase();
        const existing = issueMap.get(key);
        if (existing) {
          existing.count += 1;
          if (gf.original) existing.sampleOriginal = gf.original;
          if (gf.corrected) existing.sampleCorrected = gf.corrected;
        } else {
          issueMap.set(key, {
            label,
            count: 1,
            sampleOriginal: String(gf.original || ''),
            sampleCorrected: String(gf.corrected || ''),
          });
        }
      }
    }

    if (Array.isArray(rec.sentence_deductions_json)) {
      for (const sd of rec.sentence_deductions_json) {
        const label = normalizeIssueCategory(String(sd?.issue_type || ''));
        if (!label) continue;
        const key = label.toLowerCase();
        const existing = issueMap.get(key);
        if (existing) {
          existing.count += 1;
          if (sd.sentence) existing.sampleOriginal = sd.sentence;
          if (sd.correction) existing.sampleCorrected = sd.correction;
        } else {
          issueMap.set(key, {
            label,
            count: 1,
            sampleOriginal: String(sd.sentence || ''),
            sampleCorrected: String(sd.correction || ''),
          });
        }
      }
    }
  }

  const dimensionAverages: EssayDimensionAverage[] = ESSAY_DIMENSION_META.map(({ key, label }) => {
    const bucket = dimSums[key];
    return {
      key,
      label,
      avgScore: bucket.count > 0 ? round1(bucket.scoreSum / bucket.count) : 0,
      avgMax: bucket.count > 0 ? round1(bucket.maxSum / bucket.count) : 0,
      avgPct: bucket.count > 0 ? Math.round(bucket.pctSum / bucket.count) : 0,
      sampleCount: bucket.count,
    };
  });

  const topCliches = Array.from(clicheMap.values())
    .sort((a, b) => b.count - a.count || b.highRiskCount - a.highRiskCount || a.phrase.localeCompare(b.phrase))
    .slice(0, 5);

  const topGrammarIssues = Array.from(issueMap.values())
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, 'zh-CN'))
    .slice(0, 5);

  return {
    totalCount: sorted.length,
    smallSeries,
    largeSeries,
    dimensionAverages,
    topCliches,
    topGrammarIssues,
  };
}

/**
 * 将作文「套话警告」构造为 SRS 对比型记忆卡载荷（复用 POST /api/srs/cards）。
 */
export function buildClicheCorpusCardPayload(
  cw: EssayClicheWarning,
  subject = '英语一'
): CreateSrsCardPayload {
  const cleanSubject = subject === '英语二' ? '英语二' : '英语一';
  const front = `【作文避坑 · 套话升格】\n原套话：${cw.phrase.trim()}${
    cw.reason ? `\n降档原因：${cw.reason.trim()}` : ''
  }`.slice(0, 1000);
  const back = `【地道高分替换】\n${cw.upgrade_suggestion.trim()}`.slice(0, 4000);
  return {
    subject: cleanSubject,
    sub_module: '考研写作',
    chapter: '套话升格语料',
    card_type: 'contrast',
    front,
    back,
    hint: cw.risk_level === 'high' ? '高套话降档风险 · 避免直接背诵烂大街模板' : '注意用更自然贴题的表达替换',
    tags: ['考研写作', '套话升格'],
    source_type: 'manual',
  };
}

/**
 * 将作文「语法纠偏与高分替换」构造为 SRS 对比型记忆卡载荷。
 */
export function buildGrammarCorpusCardPayload(
  gf: EssayGrammarFix,
  subject = '英语一'
): CreateSrsCardPayload {
  const cleanSubject = subject === '英语二' ? '英语二' : '英语一';
  const category = (gf.category || '语法与表达').trim();
  const front = `【写作病灶纠偏 · ${category}】\n原表达：${gf.original.trim()}`.slice(0, 1000);
  const back = `【升格表达】\n${gf.corrected.trim()}${
    gf.note ? `\n\n要点说明：${gf.note.trim()}` : ''
  }`.slice(0, 4000);
  return {
    subject: cleanSubject,
    sub_module: '考研写作',
    chapter: '写作病灶与词汇升格',
    card_type: 'contrast',
    front,
    back,
    hint: category,
    tags: ['考研写作', category.slice(0, 20)],
    source_type: 'manual',
  };
}

/**
 * 将作文「第一档高分升格改写范文」构造为 SRS 问答型记忆卡载荷。
 */
export function buildRewriteCorpusCardPayload(
  record: Pick<EssayGradingRecord, 'essay_type' | 'english_variant' | 'prompt_title' | 'polished_rewrite' | 'max_score'>,
  subjectOverride?: string
): CreateSrsCardPayload {
  const inferredSubject =
    subjectOverride ||
    record.english_variant ||
    (record.essay_type === 'large' && record.max_score === 15 ? '英语二' : '英语一');
  const cleanSubject = inferredSubject === '英语二' ? '英语二' : '英语一';
  const typeLabel = record.essay_type === 'small' ? '小作文（应用文）' : '大作文';
  const topic = (record.prompt_title || '').trim();
  const front = `【${cleanSubject}${typeLabel} · 高分升格范文】\n${
    topic ? `题目情境：${topic}` : '背诵第一档高分句式结构与衔接表达'
  }`.slice(0, 1000);
  const back = String(record.polished_rewrite || '').trim().slice(0, 4000);
  return {
    subject: cleanSubject,
    sub_module: '考研写作',
    chapter: record.essay_type === 'small' ? '小作文高分范文' : '大作文高分范文',
    card_type: 'qa',
    front,
    back,
    hint: `默写核心论点句、衔接词与升格句型（${typeLabel}）`,
    tags: ['考研写作', '高分范文'],
    source_type: 'manual',
  };
}
