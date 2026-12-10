export async function apiFetch<T>(
  path: string,
  token: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let res: Response;
  try {
    res = await fetch(path, {
      ...options,
      headers,
    });
  } catch {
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
