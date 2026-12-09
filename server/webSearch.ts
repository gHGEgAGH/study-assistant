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

  try {
    const ai = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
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
  } catch {
    return { provider: 'none', summary: '', sources: [] };
  }
}
