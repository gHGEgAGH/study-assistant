import { GoogleGenAI } from '@google/genai';

export interface WebReferenceItem {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResult {
  provider: 'gemini_search' | 'none';
  summary: string;
  sources: WebReferenceItem[];
  error?: string;
}

const DEFAULT_GEMINI_WEBSEARCH_MODEL = 'gemini-4-hydrogen';

function getWebSearchGeminiModel(): string {
  return (process.env.GEMINI_WEBSEARCH_MODEL || '').trim() || DEFAULT_GEMINI_WEBSEARCH_MODEL;
}

function sanitizeErrorReason(err: unknown, apiKey?: string): string {
  let raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err);
  if (apiKey) {
    raw = raw.split(apiKey).join('[REDACTED]');
  }
  raw = raw
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, '[REDACTED]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]');
  return raw.slice(0, 300) || 'unknown error';
}

export async function searchKaoyanRefs(
  subject: string,
  topic: string,
  intent: 'exam_style' | 'problem_analysis' | 'weak_point_review' = 'exam_style'
): Promise<WebSearchResult> {
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!geminiKey || geminiKey === 'MY_GEMINI_API_KEY') {
    return { provider: 'none', summary: '', sources: [] };
  }

  const intentFocus =
    intent === 'exam_style'
      ? '最新考纲要求、近年真题命题风向与常见题型'
      : intent === 'problem_analysis'
      ? '典型例题思路、易错点与规范解法'
      : '高频考点陷阱与冲刺避坑总结';

  const model = getWebSearchGeminiModel();
  try {
    const ai = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const response = await ai.models.generateContent({
      model,
      contents: `请结合最新考研【${subject}】考试大纲与近年真题规律，检索并总结“${topic}”的${intentFocus}（200字以内，条理清晰）：`,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });
    const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const sources: WebReferenceItem[] = [];
    for (const ch of chunks) {
      if (ch.web?.uri) {
        sources.push({
          title: ch.web.title || '参考网页',
          url: ch.web.uri,
          snippet: '',
        });
      }
    }
    return {
      provider: 'gemini_search',
      summary: (response.text || '').trim(),
      sources: sources.slice(0, 5),
    };
  } catch (err) {
    const reason = sanitizeErrorReason(err, geminiKey);
    console.warn(
      `[webSearch] searchKaoyanRefs failed (model=${model}, subject=${subject}, intent=${intent}): ${reason}`
    );
    return { provider: 'none', summary: '', sources: [], error: reason };
  }
}

export async function searchAdmissionReference(params: {
  school: string;
  major: string;
  examYear?: number;
}): Promise<WebSearchResult> {
  const school = params.school.trim();
  const major = params.major.trim();
  if (!school && !major) {
    return { provider: 'none', summary: '', sources: [] };
  }
  const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!geminiKey || geminiKey === 'MY_GEMINI_API_KEY') {
    return { provider: 'none', summary: '', sources: [] };
  }

  const model = getWebSearchGeminiModel();
  try {
    const ai = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const yearHint = params.examYear ? `${params.examYear}考研（参考近年公开复试线）` : '近年考研公开复试线';
    const response = await ai.models.generateContent({
      model,
      contents: `请检索公开信息：院校“${school || '未指定院校'}”专业“${major || '未指定专业'}”在${yearHint}的历年复试分数线、国家线或公开参考信息。
要求：
1. 仅总结能明确查到的公开年份与数字，必须标明来源年份与口径（如一志愿复试线/院线/国家线），未查到明确数字时如实写“暂未检索到明确公开历年分数线”；
2. 禁止编造分数线、报录比或招生简章细节；
3. 控制在 220 字以内。`,
      config: {
        tools: [{ googleSearch: {} }],
      },
    });
    const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const sources: WebReferenceItem[] = [];
    for (const ch of chunks) {
      if (ch.web?.uri) {
        sources.push({
          title: ch.web.title || '参考网页',
          url: ch.web.uri,
          snippet: '',
        });
      }
    }
    return {
      provider: 'gemini_search',
      summary: (response.text || '').trim(),
      sources: sources.slice(0, 5),
    };
  } catch (err) {
    const reason = sanitizeErrorReason(err, geminiKey);
    console.warn(
      `[webSearch] searchAdmissionReference failed (model=${model}, school=${school || '-'}, major=${major || '-'}): ${reason}`
    );
    return { provider: 'none', summary: '', sources: [], error: reason };
  }
}
