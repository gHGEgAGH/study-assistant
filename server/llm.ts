import { GoogleGenAI, ThinkingLevel } from '@google/genai';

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
  const customVisionModel = (
    process.env.LLM_VISION_MODEL ||
    process.env.LLM_TEXT_MODEL ||
    'deepseek-chat'
  ).trim();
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
    customVisionModel,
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

async function callOpenAICompatibleVision(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemInstruction: string;
  prompt: string;
  images: Array<{ base64Data: string; mimeType: string }>;
  jsonMode?: boolean;
}): Promise<string> {
  const cleanBase = params.baseUrl.trim().replace(/\/+$/, '');
  const url = cleanBase.endsWith('/chat/completions')
    ? cleanBase
    : `${cleanBase}/chat/completions`;

  const userParts: Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } }
  > = [{ type: 'text', text: params.prompt }];

  for (const img of params.images) {
    userParts.push({
      type: 'image_url',
      image_url: {
        url: `data:${img.mimeType};base64,${img.base64Data}`,
      },
    });
  }

  const sendRequest = async (useResponseFormat: boolean) => {
    const body: Record<string, unknown> = {
      model: params.model,
      messages: [
        { role: 'system', content: params.systemInstruction },
        { role: 'user', content: userParts },
      ],
    };
    if (useResponseFormat) {
      body.response_format = { type: 'json_object' };
    }

    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(body),
    });
  };

  let resp = await sendRequest(Boolean(params.jsonMode));
  if (!resp.ok && params.jsonMode && resp.status === 400) {
    const firstErr = await resp.text().catch(() => '');
    if (firstErr.toLowerCase().includes('response_format')) {
      resp = await sendRequest(false);
    } else {
      throw new Error(`第三方视觉模型接口调用失败 (${resp.status}): ${firstErr.slice(0, 300)}`);
    }
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`第三方视觉模型接口调用失败 (${resp.status}): ${errText.slice(0, 300)}`);
  }

  const data = (await resp.json()) as {
    choices?: Array<{
      message?: {
        content?: string | Array<{ type?: string; text?: string }>;
      };
    }>;
  };
  const rawContent = data.choices?.[0]?.message?.content;
  let text = '';
  if (typeof rawContent === 'string') {
    text = rawContent;
  } else if (Array.isArray(rawContent)) {
    text = rawContent
      .map((part) => (typeof part?.text === 'string' ? part.text : ''))
      .join('\n');
  }
  if (!text.trim()) {
    throw new Error('第三方视觉模型未返回有效内容');
  }
  return text.trim();
}

const PRIMARY_GEMINI_MODEL = 'gemini-4-hydrogen';
const FALLBACK_GEMINI_MODELS = ['gemini-3.5-flash-lite'];

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function isTransientModelError(err: unknown): boolean {
  const msg = getErrorText(err).toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('unavailable') ||
    msg.includes('high demand') ||
    msg.includes('overloaded') ||
    msg.includes('429') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit') ||
    msg.includes('502') ||
    msg.includes('504') ||
    msg.includes('500') ||
    msg.includes('etimedout') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed')
  );
}

function formatGeminiError(err: unknown): Error {
  const raw = getErrorText(err);
  const lower = raw.toLowerCase();
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return new Error(
      '模型服务当前请求高峰排队（503 暂时不可用），系统已自动重试并尝试切换备用模型仍繁忙，请稍等几秒后重试。'
    );
  }
  if (lower.includes('429') || lower.includes('resource_exhausted')) {
    return new Error('模型调用频次触发限流（429），请稍候片刻后再试或检查 API Key 配额。');
  }
  return err instanceof Error ? err : new Error(raw);
}

async function runGeminiWithRetry<T>(
  runner: (model: string) => Promise<T>,
  models: string[] = [PRIMARY_GEMINI_MODEL, ...FALLBACK_GEMINI_MODELS]
): Promise<{ result: T; usedModel: string }> {
  let lastErr: unknown;
  const retryDelays = [1200, 2800];

  for (let mIdx = 0; mIdx < models.length; mIdx++) {
    const model = models[mIdx];
    const maxAttempts = mIdx === 0 ? 3 : 2;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const result = await runner(model);
        return { result, usedModel: model };
      } catch (err) {
        lastErr = err;
        if (!isTransientModelError(err)) {
          throw formatGeminiError(err);
        }
        if (attempt < maxAttempts - 1) {
          const jitter = Math.floor(Math.random() * 350);
          await sleep((retryDelays[attempt] || 3000) + jitter);
        }
      }
    }
  }

  throw formatGeminiError(lastErr);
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
    const model = caps.customTextModel;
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
  const { result: text, usedModel } = await runGeminiWithRetry(async (model) => {
    const response = await ai.models.generateContent({
      model,
      contents: params.prompt,
      config: {
        systemInstruction: params.systemInstruction,
        ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
      },
    });
    const out = (response.text || '').trim();
    if (!out) {
      throw new Error('Gemini 模型未返回有效文本');
    }
    return out;
  });

  return { text, usedProvider: usedModel };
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
  base64Data?: string;
  mimeType?: string;
  images?: Array<{ base64Data: string; mimeType: string }>;
  provider?: ProviderChoice;
  jsonMode?: boolean;
  fastMode?: boolean;
}): Promise<{ text: string; usedProvider: string }> {
  const imageList =
    params.images && params.images.length > 0
      ? params.images
      : params.base64Data && params.mimeType
      ? [{ base64Data: params.base64Data, mimeType: params.mimeType }]
      : [];

  if (imageList.length === 0) {
    throw new Error('缺少图像数据，无法执行视觉识别。');
  }

  const caps = getLlmCapabilities();
  let chosen: 'gemini' | 'openai_compatible' = caps.defaultProvider;
  if (params.provider === 'gemini') chosen = 'gemini';
  if (params.provider === 'openai_compatible') chosen = 'openai_compatible';

  if (chosen === 'openai_compatible' && caps.customReady) {
    const baseUrl = (process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1').trim();
    const apiKey = (process.env.LLM_API_KEY || '').trim();
    const model = caps.customVisionModel;
    const retryDelays = [1000, 2200];
    let lastErr: unknown;

    for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
      try {
        const text = await callOpenAICompatibleVision({
          baseUrl,
          apiKey,
          model,
          systemInstruction: params.systemInstruction,
          prompt: params.prompt,
          images: imageList,
          jsonMode: params.jsonMode,
        });
        return { text, usedProvider: `${model} (Vision)` };
      } catch (err) {
        lastErr = err;
        if (isTransientModelError(err) && attempt < retryDelays.length) {
          await sleep(retryDelays[attempt]);
          continue;
        }
        break;
      }
    }

    // If custom endpoint doesn't support multimodal image_url or hit transient failure,
    // gracefully fall back to Gemini Vision when GEMINI_API_KEY is available.
    if (caps.geminiReady) {
      console.warn(
        `[Vision] Custom provider "${model}" failed, falling back to Gemini Vision:`,
        getErrorText(lastErr)
      );
    } else {
      throw lastErr instanceof Error ? lastErr : new Error(getErrorText(lastErr));
    }
  }

  const ai = getGeminiClient();
  const { result: text, usedModel } = await runGeminiWithRetry(async (model) => {
    const response = await ai.models.generateContent({
      model,
      contents: {
        parts: [
          ...imageList.map((img) => ({
            inlineData: {
              mimeType: img.mimeType,
              data: img.base64Data,
            },
          })),
          { text: params.prompt },
        ],
      },
      config: {
        systemInstruction: params.systemInstruction,
        ...(params.jsonMode ? { responseMimeType: 'application/json' } : {}),
        ...(params.fastMode && model === PRIMARY_GEMINI_MODEL
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
      },
    });
    const out = (response.text || '').trim();
    if (!out) {
      throw new Error('多模态视觉模型未返回有效识别内容');
    }
    return out;
  });

  return { text, usedProvider: `${usedModel} (Vision)` };
}
