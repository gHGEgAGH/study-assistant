import { GoogleGenAI, ThinkingLevel } from '@google/genai';

export type ProviderChoice = 'auto' | 'gemini' | 'openai_compatible';

function getGeminiClient(): GoogleGenAI {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('未检测到有效的 GEMINI_API_KEY，请在服务端环境变量配置中设置。');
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
  const customAudioModel = (process.env.LLM_AUDIO_MODEL || '').trim();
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
    customAudioModel,
    defaultProvider,
  };
}

function stripThinkingAndBom(raw: string): string {
  return raw
    .replace(/^\uFEFF/, '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<reasoning>[\s\S]*?<\/reasoning>/gi, '')
    .trim();
}

function stripOuterCodeFence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('```')) return trimmed;
  const firstNewline = trimmed.indexOf('\n');
  if (firstNewline === -1) return trimmed;
  let inner = trimmed.slice(firstNewline + 1);
  const lastFence = inner.lastIndexOf('```');
  if (lastFence !== -1 && inner.slice(lastFence + 3).trim() === '') {
    inner = inner.slice(0, lastFence);
  }
  return inner.trim();
}

function isIdentChar(ch: string): boolean {
  return /[a-zA-Z0-9_$]/.test(ch);
}

/**
 * Common LaTeX control words whose single-backslash form inside an LLM-generated JSON string
 * would either fail JSON.parse (e.g. \alpha, \sqrt) or be silently consumed as JSON control
 * escapes (\b, \f, \n, \r, \t — e.g. \beta, \frac, \nabla, \rho, \theta, \times).
 */
const COMMON_LATEX_COMMANDS = new Set<string>([
  // High-priority commands starting with JSON escape letters (b, f, n, r, t)
  'beta',
  'binom',
  'begin',
  'bar',
  'bf',
  'bm',
  'big',
  'bigg',
  'bmod',
  'bot',
  'boxed',
  'boldsymbol',
  'bullet',
  'bigcup',
  'bigcap',
  'backslash',
  'frac',
  'forall',
  'flat',
  'frown',
  'nabla',
  'neq',
  'nu',
  'neg',
  'notin',
  'not',
  'nleq',
  'ngeq',
  'nmid',
  'nparallel',
  'rho',
  'right',
  'rightarrow',
  'rfloor',
  'rceil',
  'rangle',
  'rm',
  'ref',
  'theta',
  'times',
  'tau',
  'tan',
  'tanh',
  'text',
  'textbf',
  'textit',
  'textrm',
  'texttt',
  'tilde',
  'tfrac',
  'triangle',
  'therefore',
  'top',
  'to',
  // Common math / CS LaTeX commands starting with other letters
  'sqrt',
  'left',
  'cdot',
  'cdots',
  'ldots',
  'vdots',
  'ddots',
  'infty',
  'alpha',
  'gamma',
  'delta',
  'epsilon',
  'varepsilon',
  'zeta',
  'eta',
  'iota',
  'kappa',
  'lambda',
  'mu',
  'xi',
  'pi',
  'sigma',
  'upsilon',
  'phi',
  'varphi',
  'chi',
  'psi',
  'omega',
  'Gamma',
  'Delta',
  'Theta',
  'Lambda',
  'Xi',
  'Pi',
  'Sigma',
  'Phi',
  'Psi',
  'Omega',
  'Rightarrow',
  'Leftarrow',
  'Leftrightarrow',
  'leftarrow',
  'leftrightarrow',
  'mapsto',
  'implies',
  'iff',
  'le',
  'leq',
  'ge',
  'geq',
  'approx',
  'equiv',
  'sim',
  'simeq',
  'cong',
  'propto',
  'pm',
  'mp',
  'div',
  'ast',
  'star',
  'circ',
  'oplus',
  'otimes',
  'sum',
  'int',
  'iint',
  'iiint',
  'oint',
  'prod',
  'lim',
  'limsup',
  'liminf',
  'sup',
  'inf',
  'max',
  'min',
  'arg',
  'det',
  'dim',
  'gcd',
  'exp',
  'ln',
  'log',
  'sin',
  'cos',
  'cot',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'sinh',
  'cosh',
  'partial',
  'exists',
  'emptyset',
  'varnothing',
  'in',
  'subset',
  'subseteq',
  'supset',
  'supseteq',
  'cup',
  'cap',
  'setminus',
  'land',
  'lor',
  'lnot',
  'vec',
  'hat',
  'widehat',
  'check',
  'acute',
  'grave',
  'dot',
  'ddot',
  'overline',
  'underline',
  'overbrace',
  'underbrace',
  'overset',
  'underset',
  'mathrm',
  'mathbf',
  'mathit',
  'mathcal',
  'mathbb',
  'mathfrak',
  'mathsf',
  'mathtt',
  'operatorname',
  'dfrac',
  'cfrac',
  'choose',
  'end',
  'quad',
  'qquad',
  'hline',
  'vline',
  'mid',
  'parallel',
  'perp',
  'angle',
  'degree',
  'prime',
  'lfloor',
  'lceil',
  'langle',
  'lvert',
  'rvert',
  'lVert',
  'rVert',
  'Vert',
  'matrix',
  'pmatrix',
  'bmatrix',
  'vmatrix',
  'Vmatrix',
  'cases',
  'aligned',
  'align',
  'array',
]);

/**
 * Detects whether `input[backslashIndex]` starts an unescaped single-backslash LaTeX control word
 * (using TeX control-word tokenization: `\` followed by the maximal ASCII letter sequence `[a-zA-Z]+`).
 *
 * By matching the full letter sequence against `COMMON_LATEX_COMMANDS`, genuine JSON escapes such as
 * `\n中文`, `\nThe`, `\nreturn`, `\tcol`, `\r\n`, `\"`, `\\`, `\/`, `\uXXXX` are preserved intact,
 * while single-backslash LaTeX commands like `\frac{1}{2}`, `\theta `, `\times `, `\beta$`, `\nabla f`
 * are recognized and doubled to `\\frac`, `\\theta`, etc. before `JSON.parse` can corrupt them.
 */
function matchUnescapedLatexCommand(input: string, backslashIndex: number): string | null {
  const len = input.length;
  let j = backslashIndex + 1;
  while (j < len) {
    const code = input.charCodeAt(j);
    const isAsciiLetter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    if (!isAsciiLetter) break;
    j += 1;
  }
  if (j <= backslashIndex + 1) return null;
  const cmd = input.slice(backslashIndex + 1, j);
  return COMMON_LATEX_COMMANDS.has(cmd) ? cmd : null;
}

/**
 * Sanitizes common LLM JSON deviations without altering valid JSON strings:
 * - Strips // and /* *\/ comments outside strings
 * - Converts single-quoted strings outside double-quoted strings to "..."
 * - Quotes unquoted JS object keys ({ title: ... })
 * - Removes trailing commas before } or ]
 * - Escapes raw control characters, single-backslash LaTeX commands (including \frac, \theta, \beta, \nabla, \rho),
 *   and invalid backslash escapes inside strings while preserving valid JSON escapes
 */
function sanitizeJsonCandidate(input: string): string {
  const out: string[] = [];
  const len = input.length;
  let i = 0;

  while (i < len) {
    const ch = input[i];

    // 1. Double-quoted string literal: preserve content while fixing raw control chars & LaTeX/invalid escapes
    if (ch === '"') {
      out.push('"');
      i += 1;
      while (i < len) {
        const c = input[i];
        if (c === '\\') {
          const next = i + 1 < len ? input[i + 1] : '';
          if (next === '\\' || next === '"' || next === '/') {
            out.push('\\', next);
            i += 2;
          } else if (next === 'u') {
            const hex = input.slice(i + 2, i + 6);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              out.push('\\u', hex);
              i += 6;
            } else {
              // e.g. LaTeX \underline or \uparrow -> \\underline
              out.push('\\\\u');
              i += 2;
            }
          } else {
            const latexCmd = matchUnescapedLatexCommand(input, i);
            if (latexCmd) {
              out.push('\\\\', latexCmd);
              i += 1 + latexCmd.length;
            } else if (next && 'bfnrt'.includes(next)) {
              out.push('\\', next);
              i += 2;
            } else if (next) {
              // e.g. LaTeX \alpha, \sum, \left, \{ -> \\alpha, \\sum, ...
              out.push('\\\\', next);
              i += 2;
            } else {
              out.push('\\\\');
              i += 1;
            }
          }
          continue;
        }
        if (c === '"') {
          out.push('"');
          i += 1;
          break;
        }
        if (c === '\n') {
          out.push('\\n');
          i += 1;
          continue;
        }
        if (c === '\r') {
          out.push('\\r');
          i += 1;
          continue;
        }
        if (c === '\t') {
          out.push('\\t');
          i += 1;
          continue;
        }
        if (c.charCodeAt(0) < 0x20) {
          i += 1;
          continue;
        }
        out.push(c);
        i += 1;
      }
      continue;
    }

    // 2. Single-quoted string literal -> convert to double-quoted string
    if (ch === "'") {
      out.push('"');
      i += 1;
      while (i < len) {
        const c = input[i];
        if (c === '\\') {
          const next = i + 1 < len ? input[i + 1] : '';
          if (next === "'") {
            out.push("'");
            i += 2;
          } else if (next === '"') {
            out.push('\\"');
            i += 2;
          } else if (next === '\\' || next === '/') {
            out.push('\\', next);
            i += 2;
          } else if (next === 'u') {
            const hex = input.slice(i + 2, i + 6);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              out.push('\\u', hex);
              i += 6;
            } else {
              out.push('\\\\u');
              i += 2;
            }
          } else {
            const latexCmd = matchUnescapedLatexCommand(input, i);
            if (latexCmd) {
              out.push('\\\\', latexCmd);
              i += 1 + latexCmd.length;
            } else if (next && 'bfnrt'.includes(next)) {
              out.push('\\', next);
              i += 2;
            } else if (next) {
              out.push('\\\\', next);
              i += 2;
            } else {
              out.push('\\\\');
              i += 1;
            }
          }
          continue;
        }
        if (c === "'") {
          out.push('"');
          i += 1;
          break;
        }
        if (c === '"') {
          out.push('\\"');
          i += 1;
          continue;
        }
        if (c === '\n') {
          out.push('\\n');
          i += 1;
          continue;
        }
        if (c === '\r') {
          out.push('\\r');
          i += 1;
          continue;
        }
        if (c === '\t') {
          out.push('\\t');
          i += 1;
          continue;
        }
        if (c.charCodeAt(0) < 0x20) {
          i += 1;
          continue;
        }
        out.push(c);
        i += 1;
      }
      continue;
    }

    // 3. Single-line // comments outside strings
    if (ch === '/' && input[i + 1] === '/') {
      i += 2;
      while (i < len && input[i] !== '\n') i += 1;
      continue;
    }

    // 4. Multi-line /* */ comments outside strings
    if (ch === '/' && input[i + 1] === '*') {
      i += 2;
      while (i < len && !(input[i] === '*' && input[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    // 5. Trailing commas before } or ]
    if (ch === ',') {
      let j = i + 1;
      while (j < len && /\s/.test(input[j])) j += 1;
      if (j < len && (input[j] === '}' || input[j] === ']')) {
        i += 1;
        continue;
      }
      out.push(',');
      i += 1;
      continue;
    }

    // 6. Unquoted object keys after { or , (e.g. { title: "foo" })
    if (isIdentChar(ch) && !/[0-9]/.test(ch)) {
      let prevNonWs = '';
      for (let k = out.length - 1; k >= 0; k--) {
        const s = out[k].trim();
        if (s) {
          prevNonWs = s[s.length - 1];
          break;
        }
      }
      if (prevNonWs === '{' || prevNonWs === ',') {
        let j = i;
        while (j < len && isIdentChar(input[j])) j += 1;
        const word = input.slice(i, j);
        let k = j;
        while (k < len && /\s/.test(input[k])) k += 1;
        if (k < len && input[k] === ':') {
          out.push('"', word, '"');
          i = j;
          continue;
        }
      }
    }

    out.push(ch);
    i += 1;
  }

  return out.join('');
}

function extractBalancedJsonSpans(text: string): string[] {
  const spans: string[] = [];
  const len = text.length;

  for (let start = 0; start < len; start++) {
    const opener = text[start];
    if (opener !== '{' && opener !== '[') continue;

    let depth = 0;
    let inString: '"' | "'" | null = null;
    let escaped = false;
    let end = -1;

    for (let i = start; i < len; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === inString) {
          inString = null;
        }
        continue;
      }

      if (ch === '"' || ch === "'") {
        inString = ch;
        continue;
      }
      if (ch === '{' || ch === '[') {
        depth += 1;
      } else if (ch === '}' || ch === ']') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
        if (depth < 0) break;
      }
    }

    if (end > start) {
      spans.push(text.slice(start, end + 1));
    }
  }

  // Prefer spans that look like structured objects/arrays (longer spans first)
  return spans.sort((a, b) => b.length - a.length);
}

function tryParseJsonCandidate<T>(candidate: string): { ok: true; value: T } | { ok: false } {
  const sanitized = sanitizeJsonCandidate(candidate);
  // Try sanitized first so single-backslash LaTeX escapes starting with b/f/n/r/t
  // (e.g. \frac, \theta, \times, \beta, \nabla) are repaired instead of being silently
  // parsed into control characters by raw JSON.parse.
  const attempts = sanitized !== candidate ? [sanitized, candidate] : [candidate];

  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt) as unknown;
      if (typeof parsed === 'string') {
        const inner = parsed.trim();
        if (inner.startsWith('{') || inner.startsWith('[')) {
          const innerSanitized = sanitizeJsonCandidate(inner);
          const innerAttempts = innerSanitized !== inner ? [innerSanitized, inner] : [inner];
          for (const innerAttempt of innerAttempts) {
            try {
              const innerParsed = JSON.parse(innerAttempt) as unknown;
              if (innerParsed !== null && typeof innerParsed === 'object') {
                return { ok: true, value: innerParsed as T };
              }
            } catch {
              // try next inner attempt
            }
          }
        }
      }
      if (parsed !== null && typeof parsed === 'object') {
        return { ok: true, value: parsed as T };
      }
    } catch {
      // try next attempt
    }
  }
  return { ok: false };
}

export function parseJsonSafely<T>(raw: string): T {
  const base = stripThinkingAndBom(raw);
  if (!base) {
    throw new Error('模型返回内容为空，无法解析 JSON。');
  }

  const directCandidates: string[] = [base];
  const fenceStripped = stripOuterCodeFence(base);
  if (fenceStripped !== base) {
    directCandidates.push(fenceStripped);
  }

  for (const candidate of directCandidates) {
    const parsed = tryParseJsonCandidate<T>(candidate);
    if (parsed.ok) return parsed.value;
  }

  const balancedSpans = extractBalancedJsonSpans(fenceStripped);
  for (const span of balancedSpans) {
    const parsed = tryParseJsonCandidate<T>(span);
    if (parsed.ok) return parsed.value;
  }

  // Final fallback: widest { ... } or [ ... ] slice sanitized
  const firstBrace = fenceStripped.indexOf('{');
  const firstBracket = fenceStripped.indexOf('[');
  let start = -1;
  let end = -1;
  if (firstBrace !== -1 && (firstBracket === -1 || firstBrace < firstBracket)) {
    start = firstBrace;
    end = fenceStripped.lastIndexOf('}');
  } else if (firstBracket !== -1) {
    start = firstBracket;
    end = fenceStripped.lastIndexOf(']');
  }
  if (start !== -1 && end > start) {
    const sliced = fenceStripped.slice(start, end + 1);
    const parsed = tryParseJsonCandidate<T>(sliced);
    if (parsed.ok) return parsed.value;
    // Throw the native JSON.parse error on the sanitized slice for accurate diagnostics
    return JSON.parse(sanitizeJsonCandidate(sliced)) as T;
  }

  return JSON.parse(sanitizeJsonCandidate(fenceStripped)) as T;
}

const DEFAULT_LLM_TIMEOUT_MS = 90_000;

function getLlmTimeoutMs(): number {
  const raw = (process.env.LLM_TIMEOUT_MS || '').trim();
  if (!raw) return DEFAULT_LLM_TIMEOUT_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 1000) return DEFAULT_LLM_TIMEOUT_MS;
  return Math.min(600_000, Math.round(parsed));
}

function isTimeoutError(err: unknown): boolean {
  if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
    return true;
  }
  const msg = getErrorText(err).toLowerCase();
  return msg.includes('timed out') || msg.includes('timeout') || msg.includes('aborted due to timeout');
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
  const timeoutMs = getLlmTimeoutMs();
  const retryDelays = [1000, 2000];
  let useResponseFormat = Boolean(params.jsonMode);

  const sendRequest = async (withResponseFormat: boolean) => {
    const body: Record<string, unknown> = {
      model: params.model,
      messages: [
        { role: 'system', content: params.systemInstruction },
        { role: 'user', content: params.userContent },
      ],
    };
    if (withResponseFormat) {
      body.response_format = { type: 'json_object' };
    }

    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  };

  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    let resp: Response;
    try {
      resp = await sendRequest(useResponseFormat);
    } catch (err) {
      if (attempt < retryDelays.length) {
        console.warn(
          `[OpenAI-Compatible] Request error (attempt ${attempt + 1}/${retryDelays.length + 1}), retrying in ${retryDelays[attempt]}ms:`,
          getErrorText(err).slice(0, 200)
        );
        await sleep(retryDelays[attempt]);
        continue;
      }
      if (isTimeoutError(err)) {
        throw new Error(
          `第三方模型接口请求超时（>${Math.round(timeoutMs / 1000)}s），请稍后重试。`
        );
      }
      throw err instanceof Error ? err : new Error(`第三方模型网络请求失败: ${getErrorText(err)}`);
    }

    if (!resp.ok && useResponseFormat && resp.status === 400) {
      const firstErr = await resp.text().catch(() => '');
      if (firstErr.toLowerCase().includes('response_format')) {
        useResponseFormat = false;
        try {
          resp = await sendRequest(false);
        } catch (err) {
          if (attempt < retryDelays.length) {
            console.warn(
              `[OpenAI-Compatible] Request error after response_format fallback (attempt ${attempt + 1}/${retryDelays.length + 1}), retrying in ${retryDelays[attempt]}ms:`,
              getErrorText(err).slice(0, 200)
            );
            await sleep(retryDelays[attempt]);
            continue;
          }
          if (isTimeoutError(err)) {
            throw new Error(
              `第三方模型接口请求超时（>${Math.round(timeoutMs / 1000)}s），请稍后重试。`
            );
          }
          throw err instanceof Error ? err : new Error(`第三方模型网络请求失败: ${getErrorText(err)}`);
        }
      } else {
        throw new Error(`第三方模型接口调用失败 (${resp.status}): ${firstErr.slice(0, 300)}`);
      }
    }

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      const isRetryableStatus = resp.status === 429 || resp.status >= 500;
      if (isRetryableStatus && attempt < retryDelays.length) {
        console.warn(
          `[OpenAI-Compatible] HTTP ${resp.status} (attempt ${attempt + 1}/${retryDelays.length + 1}), retrying in ${retryDelays[attempt]}ms`
        );
        await sleep(retryDelays[attempt]);
        continue;
      }
      const hint =
        resp.status === 404
          ? '（提示：请检查服务端环境变量配置中的 LLM_BASE_URL 格式是否为 https://api.deepseek.com/v1，以及 LLM_TEXT_MODEL 是否为有效的 deepseek-chat / deepseek-reasoner）'
          : '';
      throw new Error(`第三方模型接口调用失败 (${resp.status})${hint}: ${errText.slice(0, 300)}`);
    }

    let data: {
      choices?: Array<{
        message?: {
          content?: string | Array<{ type?: string; text?: string }>;
        };
      }>;
    };
    try {
      data = (await resp.json()) as {
        choices?: Array<{
          message?: {
            content?: string | Array<{ type?: string; text?: string }>;
          };
        }>;
      };
    } catch (err) {
      if (attempt < retryDelays.length) {
        console.warn(
          `[OpenAI-Compatible] Response read/parse error (attempt ${attempt + 1}/${retryDelays.length + 1}), retrying in ${retryDelays[attempt]}ms:`,
          getErrorText(err).slice(0, 200)
        );
        await sleep(retryDelays[attempt]);
        continue;
      }
      if (isTimeoutError(err)) {
        throw new Error(
          `第三方模型接口响应读取超时（>${Math.round(timeoutMs / 1000)}s），请稍后重试。`
        );
      }
      throw err instanceof Error ? err : new Error(`第三方模型响应解析失败: ${getErrorText(err)}`);
    }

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
      throw new Error('第三方模型未返回有效内容');
    }
    return text;
  }

  throw new Error('第三方模型接口调用失败：已达到最大重试次数');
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
  const timeoutMs = getLlmTimeoutMs();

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
      signal: AbortSignal.timeout(timeoutMs),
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

const DEFAULT_PRIMARY_GEMINI_MODEL = 'gemini-4-hydrogen';
const DEFAULT_FALLBACK_GEMINI_MODELS = ['gemini-3.5-flash-lite'];
const DEFAULT_AUDIO_GEMINI_MODEL = 'gemini-3.5-transcribe';

function getPrimaryGeminiModel(): string {
  return (process.env.GEMINI_PRIMARY_MODEL || '').trim() || DEFAULT_PRIMARY_GEMINI_MODEL;
}

function getFallbackGeminiModels(): string[] {
  const raw = (process.env.GEMINI_FALLBACK_MODELS || '').trim();
  if (!raw) return [...DEFAULT_FALLBACK_GEMINI_MODELS];
  const parsed = raw
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : [...DEFAULT_FALLBACK_GEMINI_MODELS];
}

function getAudioGeminiModel(): string {
  return (process.env.GEMINI_AUDIO_MODEL || '').trim() || DEFAULT_AUDIO_GEMINI_MODEL;
}

function getGeminiModelChain(preferredModels?: string[]): string[] {
  const rawList = preferredModels ?? [getPrimaryGeminiModel(), ...getFallbackGeminiModels()];
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const m of rawList) {
    const trimmed = m.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      unique.push(trimmed);
    }
  }
  return unique.length > 0 ? unique : [DEFAULT_PRIMARY_GEMINI_MODEL, ...DEFAULT_FALLBACK_GEMINI_MODELS];
}

function getVisionGeminiModels(): string[] {
  const visionOverride = (process.env.GEMINI_VISION_MODEL || '').trim();
  if (visionOverride) {
    return getGeminiModelChain([visionOverride, getPrimaryGeminiModel(), ...getFallbackGeminiModels()]);
  }
  return getGeminiModelChain();
}

function getAudioGeminiModels(): string[] {
  return getGeminiModelChain([
    getAudioGeminiModel(),
    getPrimaryGeminiModel(),
    ...getFallbackGeminiModels(),
  ]);
}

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

export function isModelNotFoundError(err: unknown): boolean {
  const msg = getErrorText(err).toLowerCase();
  return (
    /\b404\b/.test(msg) ||
    msg.includes('not_found') ||
    msg.includes('not found') ||
    msg.includes('unsupported model') ||
    msg.includes('model is not supported') ||
    msg.includes('not supported for generatecontent') ||
    msg.includes('does not exist') ||
    msg.includes('no such model') ||
    msg.includes('unknown model') ||
    msg.includes('invalid model') ||
    msg.includes('模型不存在')
  );
}

function isRetryableTransientError(err: unknown): boolean {
  if (isTimeoutError(err)) return true;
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
    msg.includes('econnrefused') ||
    msg.includes('socket hang up') ||
    msg.includes('fetch failed')
  );
}

export function isTransientModelError(err: unknown): boolean {
  return isRetryableTransientError(err) || isModelNotFoundError(err);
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
  models: string[] = getGeminiModelChain()
): Promise<{ result: T; usedModel: string }> {
  const modelChain = getGeminiModelChain(models);
  let lastErr: unknown;
  const retryDelays = [1200, 2800];

  for (let mIdx = 0; mIdx < modelChain.length; mIdx++) {
    const model = modelChain[mIdx];
    const maxAttempts = mIdx === 0 ? 3 : 2;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const result = await runner(model);
        return { result, usedModel: model };
      } catch (err) {
        lastErr = err;
        // Model not found / 404 / unsupported: skip retrying the same invalid model and fall back immediately
        if (isModelNotFoundError(err)) {
          if (mIdx < modelChain.length - 1) {
            console.warn(
              `[Gemini] Model "${model}" unavailable/not found, falling back to "${modelChain[mIdx + 1]}":`,
              getErrorText(err).slice(0, 200)
            );
            break;
          }
          throw formatGeminiError(err);
        }
        if (!isTransientModelError(err)) {
          throw formatGeminiError(err);
        }
        if (attempt < maxAttempts - 1) {
          const jitter = Math.floor(Math.random() * 350);
          await sleep((retryDelays[attempt] || 3000) + jitter);
        } else if (mIdx < modelChain.length - 1) {
          console.warn(
            `[Gemini] Model "${model}" failed after ${maxAttempts} attempts, falling back to "${modelChain[mIdx + 1]}":`,
            getErrorText(err).slice(0, 200)
          );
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
  } catch (firstErr) {
    const repair = await generateText({
      systemInstruction:
        '你是严格的 JSON 修复器。只输出合法的 JSON 对象本身，不要输出任何额外文字、Markdown 代码块（```）或解释。字符串内的换行请使用 \\n，LaTeX 公式反斜杠请使用 \\\\ 转义。',
      prompt: `请将下面内容修复并转换为严格合法的 JSON：\n\n${result.text}`,
      provider: params.provider,
      jsonMode: true,
    });
    try {
      return {
        data: parseJsonSafely<T>(repair.text),
        usedProvider: repair.usedProvider,
      };
    } catch (repairErr) {
      const reason = repairErr instanceof Error ? repairErr.message : String(repairErr);
      console.error('[generateJson] JSON parse failed after repair:', {
        firstError: firstErr instanceof Error ? firstErr.message : String(firstErr),
        repairError: reason,
        rawPreview: result.text.slice(0, 300),
      });
      throw new Error(`AI 返回的试卷数据 JSON 格式异常（${reason}），请重试。`);
    }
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
        if (isRetryableTransientError(err) && attempt < retryDelays.length) {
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
  const primaryGeminiModel = getPrimaryGeminiModel();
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
        ...(params.fastMode && model === primaryGeminiModel
          ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
          : {}),
      },
    });
    const out = (response.text || '').trim();
    if (!out) {
      throw new Error('多模态视觉模型未返回有效识别内容');
    }
    return out;
  }, getVisionGeminiModels());

  return { text, usedProvider: `${usedModel} (Vision)` };
}

export function isUnsupportedVisionError(err: unknown): boolean {
  const msg = getErrorText(err);
  const lower = msg.toLowerCase();
  if (
    lower.includes('image_url') ||
    lower.includes('unknown variant') ||
    lower.includes('deserializ') ||
    lower.includes('multimodal') ||
    lower.includes('does not support image') ||
    lower.includes('does not support vision') ||
    lower.includes('not support vision') ||
    lower.includes('unsupported modality') ||
    lower.includes('expected a string') ||
    /vision.*not supported|not.*multimodal/i.test(msg)
  ) {
    return true;
  }
  if (
    msg.includes('第三方视觉模型接口调用失败 (422)') ||
    msg.includes('第三方视觉模型接口调用失败 (404)')
  ) {
    return true;
  }
  if (
    msg.includes('第三方视觉模型接口调用失败 (400)') &&
    (lower.includes('image') || lower.includes('content') || lower.includes('input'))
  ) {
    return true;
  }
  return false;
}

export async function generateJsonWithVision<T>(params: {
  systemInstruction: string;
  prompt: string;
  images: Array<{ base64Data: string; mimeType: string }>;
  provider?: ProviderChoice;
  fastMode?: boolean;
}): Promise<{ data: T; usedProvider: string }> {
  const result = await generateWithVision({
    systemInstruction: params.systemInstruction,
    prompt: params.prompt,
    images: params.images,
    provider: params.provider,
    jsonMode: true,
    fastMode: params.fastMode,
  });

  try {
    return {
      data: parseJsonSafely<T>(result.text),
      usedProvider: result.usedProvider,
    };
  } catch (firstErr) {
    const repair = await generateText({
      systemInstruction:
        '你是严格的 JSON 修复器。只输出合法的 JSON 对象本身，不要输出任何额外文字、Markdown 代码块（```）或解释。字符串内的换行请使用 \\n，LaTeX 公式反斜杠请使用 \\\\ 转义。',
      prompt: `请将下面内容修复并转换为严格合法的 JSON：\n\n${result.text}`,
      provider: params.provider,
      jsonMode: true,
    });
    try {
      return {
        data: parseJsonSafely<T>(repair.text),
        usedProvider: result.usedProvider,
      };
    } catch (repairErr) {
      const reason = repairErr instanceof Error ? repairErr.message : String(repairErr);
      console.error('[generateJsonWithVision] JSON parse failed after repair:', {
        firstError: firstErr instanceof Error ? firstErr.message : String(firstErr),
        repairError: reason,
        rawPreview: result.text.slice(0, 300),
      });
      throw new Error(`AI 返回的批改结果 JSON 格式异常（${reason}），请重试。`);
    }
  }
}

function resolveOpenAiAudioFormat(mimeType: string): string {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a')) return 'mp4';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('ogg') || lower.includes('opus')) return 'ogg';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('flac')) return 'flac';
  return 'webm';
}

async function callOpenAICompatibleAudio(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  audioModelHint?: string;
  base64Audio: string;
  mimeType: string;
  prompt: string;
}): Promise<{ text: string; usedModel: string }> {
  const cleanBase = params.baseUrl.trim().replace(/\/+$/, '');
  const chatUrl = cleanBase.endsWith('/chat/completions')
    ? cleanBase
    : `${cleanBase}/chat/completions`;
  const rootBase = cleanBase.replace(/\/chat\/completions$/, '');
  const audioFormat = resolveOpenAiAudioFormat(params.mimeType);
  const timeoutMs = getLlmTimeoutMs();

  let chatStatus = 0;
  let chatErrMsg = '';
  let authFailed = false;

  // 1. Try OpenAI-compatible multimodal chat completions (input_audio)
  try {
    const resp = await fetch(chatUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify({
        model: params.model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: params.prompt },
              {
                type: 'input_audio',
                input_audio: {
                  data: params.base64Audio,
                  format: audioFormat,
                },
              },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (resp.ok) {
      const data = (await resp.json()) as {
        choices?: Array<{
          message?: {
            content?: string | Array<{ type?: string; text?: string }>;
          };
        }>;
      };
      const rawContent = data.choices?.[0]?.message?.content;
      const text =
        typeof rawContent === 'string'
          ? rawContent
          : Array.isArray(rawContent)
          ? rawContent.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n')
          : '';
      return { text: text.trim(), usedModel: `${params.model} (Audio)` };
    }

    chatStatus = resp.status;
    if (resp.status === 401 || resp.status === 403) {
      authFailed = true;
    }
    const errText = await resp.text().catch(() => '');
    chatErrMsg = `HTTP ${resp.status}${errText ? `: ${errText.slice(0, 180)}` : ''}`;
  } catch (err) {
    chatErrMsg = err instanceof Error ? err.message : String(err);
  }

  // 2. Try dedicated /audio/transcriptions endpoint only when LLM_AUDIO_MODEL is configured
  //    or when chat endpoint didn't explicitly reject due to auth
  let sttStatus = 0;
  if (!authFailed) {
    const whisperModel = params.audioModelHint || 'whisper-1';
    try {
      const audioBuf = Buffer.from(params.base64Audio, 'base64');
      const ext = audioFormat === 'mp4' ? 'm4a' : audioFormat;
      const form = new FormData();
      form.append(
        'file',
        new Blob([audioBuf], { type: params.mimeType || 'audio/webm' }),
        `recording.${ext}`
      );
      form.append('model', whisperModel);
      form.append('prompt', params.prompt.slice(0, 220));

      const resp = await fetch(`${rootBase}/audio/transcriptions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (resp.ok) {
        const data = (await resp.json()) as { text?: string };
        return {
          text: String(data?.text || '').trim(),
          usedModel: `${whisperModel} (STT)`,
        };
      }
      sttStatus = resp.status;
      const errText = await resp.text().catch(() => '');
      chatErrMsg = `${chatErrMsg ? `${chatErrMsg}；` : ''}/audio/transcriptions (${resp.status})${
        errText ? `: ${errText.slice(0, 150)}` : ''
      }`;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      chatErrMsg = `${chatErrMsg ? `${chatErrMsg}；` : ''}${msg}`;
    }
  }

  const isUnsupportedAudio =
    chatStatus === 422 ||
    chatStatus === 404 ||
    chatStatus === 400 ||
    sttStatus === 422 ||
    sttStatus === 404 ||
    /unsupported|modality|audio|not found|unknown variant|deserializ/i.test(chatErrMsg);

  if (isUnsupportedAudio && !params.audioModelHint) {
    throw new Error(
      `当前文本模型（${params.model}）不支持音频转写（接口返回 ${chatStatus || sttStatus || '422/404'}）。可直接使用手机系统键盘自带的麦克风听写功能，或在服务端独立配置 LLM_AUDIO_MODEL。`
    );
  }

  if (isUnsupportedAudio && params.audioModelHint) {
    throw new Error(
      `当前音频模型（${params.model}）暂不支持该语音格式或请求返回 ${chatStatus || sttStatus || '422/404'}。可直接改用手机系统键盘自带麦克风听写，或检查 LLM_AUDIO_MODEL 配置后重试。`
    );
  }

  throw new Error(
    `当前音频转写接口调用失败（${params.model}：${chatErrMsg || '网络异常'}）。请稍后重试，或直接使用手机系统键盘自带麦克风听写。`
  );
}

export async function transcribeAudio(params: {
  base64Audio: string;
  mimeType: string;
  subjectHint?: string;
  provider?: ProviderChoice;
}): Promise<{ text: string; usedModel: string }> {
  const caps = getLlmCapabilities();
  if (!caps.customReady && !caps.geminiReady) {
    throw new Error(
      '当前文本模型不支持音频转写且未配置独立音频模型（LLM_AUDIO_MODEL）。请直接点击输入框使用系统键盘自带的麦克风听写。'
    );
  }

  let chosen: 'gemini' | 'openai_compatible' = caps.defaultProvider;
  if (params.provider === 'gemini' && caps.geminiReady) chosen = 'gemini';
  if (params.provider === 'openai_compatible' && caps.customReady) chosen = 'openai_compatible';
  if (chosen === 'openai_compatible' && !caps.customReady && caps.geminiReady) chosen = 'gemini';
  if (chosen === 'gemini' && !caps.geminiReady && caps.customReady) chosen = 'openai_compatible';

  const baseMime = (params.mimeType || 'audio/webm').split(';')[0].trim().toLowerCase();
  const normalizedMime = baseMime.startsWith('audio/') ? baseMime : 'audio/webm';
  const subjectText = params.subjectHint ? `当前学科背景为考研【${params.subjectHint}】。` : '';
  const prompt = `${subjectText}请将这段学习语音准确转写为中文/英文混合文本，保留专业术语与数学表达（如微积分、矩阵、Cache、PV操作、英语句子等）。只输出转写后的纯文本内容；如果音频几乎无语音或听不清，请仅返回空字符串，不要编造内容。`;

  if (chosen === 'openai_compatible' && caps.customReady) {
    const baseUrl = (process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1').trim();
    const apiKey = (process.env.LLM_API_KEY || '').trim();
    const targetModel = caps.customAudioModel || caps.customVisionModel || caps.customTextModel;
    try {
      return await callOpenAICompatibleAudio({
        baseUrl,
        apiKey,
        model: targetModel,
        audioModelHint: caps.customAudioModel || undefined,
        base64Audio: params.base64Audio,
        mimeType: normalizedMime,
        prompt,
      });
    } catch (customErr) {
      // Only fall back to Gemini if the caller chose 'auto' AND Gemini is configured;
      // if Gemini also fails, always rethrow the clear customErr (never ask for GEMINI_API_KEY).
      if (caps.geminiReady && params.provider !== 'openai_compatible') {
        try {
          const ai = getGeminiClient();
          const { result: text, usedModel } = await runGeminiWithRetry(
            async (model) => {
              const response = await ai.models.generateContent({
                model,
                contents: {
                  parts: [
                    {
                      inlineData: {
                        mimeType: normalizedMime,
                        data: params.base64Audio,
                      },
                    },
                    { text: prompt },
                  ],
                },
              });
              return (response.text || '').trim();
            },
            getAudioGeminiModels()
          );
          return { text, usedModel };
        } catch {
          throw customErr instanceof Error ? customErr : new Error(getErrorText(customErr));
        }
      }
      throw customErr instanceof Error ? customErr : new Error(getErrorText(customErr));
    }
  }

  const ai = getGeminiClient();
  const { result: text, usedModel } = await runGeminiWithRetry(
    async (model) => {
      const response = await ai.models.generateContent({
        model,
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: normalizedMime,
                data: params.base64Audio,
              },
            },
            { text: prompt },
          ],
        },
      });
      return (response.text || '').trim();
    },
    getAudioGeminiModels()
  );

  return { text, usedModel };
}

export const transcribeAudioWithGemini = transcribeAudio;

