import { GoogleGenAI } from '@google/genai';

export type ProviderChoice = 'auto' | 'gemini' | 'openai_compatible';

function getGeminiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('未检测到有效的 GEMINI_API_KEY，请在 Settings -> Secrets 中配置。');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function getLlmCapabilities() {
  const geminiReady = Boolean(
    process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY !== 'MY_GEMINI_API_KEY'
  );
  const customApiKey = (process.env.LLM_API_KEY || '').trim();
  const customBaseUrl = (process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1').trim();
  const customTextModel = (process.env.LLM_TEXT_MODEL || 'deepseek-chat').trim();
  const customReady = Boolean(customApiKey && customBaseUrl && customTextModel);

  const defaultProvider: 'gemini' | 'openai_compatible' =
    process.env.LLM_PROVIDER === 'openai_compatible' ||
    (process.env.LLM_PROVIDER !== 'gemini' && customReady)
      ? 'openai_compatible'
      : 'gemini';

  return {
    geminiReady,
    customReady,
    customTextModel,
    defaultProvider,
  };
}

export function parseJsonSafely<T>(raw: string): T {
  let cleaned = raw.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }
  const firstBrace = cleaned.indexOf('{');
  const firstBracket = cleaned.indexOf('[');
  let start = -1;
  let end = -1;
  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
    start = firstBrace;
    end = cleaned.lastIndexOf('}');
  } else if (firstBracket !== -1) {
    start = firstBracket;
    end = cleaned.lastIndexOf(']');
  }
  if (start !== -1 && end > start) {
    cleaned = cleaned.slice(start, end + 1);
  }
  return JSON.parse(cleaned) as T;
}

async function callOpenAICompatible(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemInstruction: string;
  userContent: string;
  jsonMode?: boolean;
}): Promise<string> {
  const cleanBase = params.baseUrl.trim().replace(/\/+$/, '');
  const url = cleanBase.endsWith('/chat/completions')
    ? cleanBase
    : `${cleanBase}/chat/completions`;
  const body: Record<string, unknown> = {
    model: params.model,
    messages: [
      { role: 'system', content: params.systemInstruction },
      { role: 'user', content: params.userContent },
    ],
  };
  if (params.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${params.apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    const hint =
      resp.status === 404
        ? '（提示：请检查 Secrets 中的 LLM_BASE_URL 格式是否为 https://api.deepseek.com/v1，以及 LLM_TEXT_MODEL 是否为有效的 deepseek-chat / deepseek-reasoner）'
        : '';
    throw new Error(`第三方模型接口调用失败 (${resp.status})${hint}: ${errText.slice(0, 300)}`);
  }

  const data = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content;
  if (!text) {
    throw new Error('第三方模型未返回有效内容');
  }
  return text;
}

export async function generateText(params: {
  systemInstruction: string;
  prompt: string;
  provider?: ProviderChoice;
  jsonMode?: boolean;
}): Promise<{ text: string; usedProvider: string }> {
  const caps = getLlmCapabilities();
  let chosen: 'gemini' | 'openai_compatible' = caps.defaultProvider;
  if (params.provider === 'gemini') chosen = 'gemini';
  if (params.provider === 'openai_compatible') chosen = 'openai_compatible';

  if (chosen === 'openai_compatible' && caps.customReady) {
    const baseUrl = (process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1').trim();
    const apiKey = (process.env.LLM_API_KEY || '').trim();
    const model = (process.env.LLM_TEXT_MODEL || 'deepseek-chat').trim();
    const text = await callOpenAICompatible({
      baseUrl,
      apiKey,
      model,
      systemInstruction: params.systemInstruction,
      userContent: params.prompt,
      jsonMode: params.jsonMode,
    });
    return { text, usedProvider: model };
  }

  const ai = getGeminiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: params.prompt,
    config: {
      systemInstruction: params.systemInstruction,
      ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
    },
  });
  const text = (response.text || '').trim();
  if (!text) {
    throw new Error('Gemini 模型未返回有效文本');
  }
  return { text, usedProvider: 'gemini-4-hydrogen' };
}

export async function generateJson<T>(params: {
  systemInstruction: string;
  prompt: string;
  provider?: ProviderChoice;
}): Promise<{ data: T; usedProvider: string }> {
  const result = await generateText({
    ...params,
    jsonMode: true,
  });
  try {
    return {
      data: parseJsonSafely<T>(result.text),
      usedProvider: result.usedProvider,
    };
  } catch {
    const repair = await generateText({
      systemInstruction: '你是严格的 JSON 修复器。只输出合法的 JSON 对象本身，不要输出任何额外文字或解释。',
      prompt: `请将下面内容修复并转换为严格合法的 JSON：\n\n${result.text}`,
      provider: params.provider,
      jsonMode: true,
    });
    return {
      data: parseJsonSafely<T>(repair.text),
      usedProvider: repair.usedProvider,
    };
  }
}

export async function generateWithVision(params: {
  systemInstruction: string;
  prompt: string;
  base64Data: string;
  mimeType: string;
  jsonMode?: boolean;
}): Promise<{ text: string; usedProvider: string }> {
  const ai = getGeminiClient();
  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: params.mimeType,
            data: params.base64Data,
          },
        },
        { text: params.prompt },
      ],
    },
    config: {
      systemInstruction: params.systemInstruction,
      ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
    },
  });
  const text = (response.text || '').trim();
  if (!text) {
    throw new Error('多模态视觉模型未返回有效识别内容');
  }
  return { text, usedProvider: 'gemini-4-hydrogen (Vision)' };
}
