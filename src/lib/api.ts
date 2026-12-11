export interface ApiFetchOptions extends RequestInit {
  compressBody?: boolean;
}

async function maybeCompressJsonBody(
  body: BodyInit | null | undefined,
  shouldCompress: boolean | undefined
): Promise<{ body: BodyInit | undefined; compressed: boolean }> {
  if (
    !shouldCompress ||
    typeof body !== 'string' ||
    body.length <= 16384 ||
    typeof CompressionStream === 'undefined'
  ) {
    return { body: body ?? undefined, compressed: false };
  }

  try {
    const stream = new Blob([body]).stream().pipeThrough(new CompressionStream('gzip'));
    const buffer = await new Response(stream).arrayBuffer();
    if (buffer.byteLength > 0 && buffer.byteLength < body.length) {
      return { body: new Uint8Array(buffer), compressed: true };
    }
  } catch {
    // Transparently fall back to plain JSON string
  }
  return { body, compressed: false };
}

export async function apiFetch<T>(
  path: string,
  token: string,
  options: ApiFetchOptions = {}
): Promise<T> {
  const { compressBody, ...fetchOptions } = options;
  const headers = new Headers(fetchOptions.headers || {});
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!(fetchOptions.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const { body: preparedBody, compressed } = await maybeCompressJsonBody(
    fetchOptions.body,
    compressBody
  );
  if (compressed) {
    headers.set('Content-Encoding', 'gzip');
  }

  let res: Response;
  try {
    res = await fetch(path, {
      ...fetchOptions,
      body: preparedBody,
      headers,
    });
  } catch (err) {
    if (
      fetchOptions.signal?.aborted ||
      (err instanceof Error && err.name === 'AbortError')
    ) {
      const abortErr = new Error('已取消当前请求。');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    throw new Error('网络连接中断或服务器正在重启，请稍后重试。');
  }

  const rawText = await res.text();
  let payload: ({ error?: string } & T) | null = null;
  try {
    payload = JSON.parse(rawText) as { error?: string } & T;
  } catch {
    payload = null;
  }

  if (!res.ok) {
    if (payload?.error) {
      throw new Error(payload.error);
    }
    if (res.status === 413) {
      throw new Error('文件体积过大（超过服务端单次请求上限），请按章节拆分后再上传。');
    }
    if (res.status === 504 || res.status === 502) {
      throw new Error('服务端解析超时，请尝试上传单章或体积更小的文件。');
    }
    throw new Error(`请求失败 (${res.status})`);
  }

  if (payload === null && rawText.trim().length > 0) {
    throw new Error('服务器返回了非 JSON 响应（可能正在重启或登录态已过期），请刷新页面后重试。');
  }

  return (payload || {}) as T;
}
