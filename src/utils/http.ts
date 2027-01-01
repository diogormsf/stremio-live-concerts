import { USER_AGENT } from '../config.js';

export interface FetchOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  method?: 'GET' | 'POST';
  body?: string;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export async function fetchWithRetry(url: string, options: FetchOptions = {}): Promise<Response> {
  const { headers = {}, timeoutMs = 30_000, retries = 3, method = 'GET', body } = options;
  const reqHeaders: Record<string, string> = {
    'User-Agent': USER_AGENT,
    ...headers,
  };

  let lastError: unknown;
  for (let attempt = 0; attempt < retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, {
        method,
        headers: reqHeaders,
        body,
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (resp.ok) {
        return resp;
      }

      const retryable = resp.status === 429 || (resp.status >= 500 && resp.status <= 504);
      if (retryable && attempt < retries - 1) {
        const retryAfter = resp.headers.get('retry-after');
        const waitMs =
          retryAfter && /^\d+$/.test(retryAfter)
            ? Math.min(Number(retryAfter) * 1000, 20_000)
            : Math.min(2000 * 2 ** attempt, 20_000);
        await sleep(waitMs);
        continue;
      }

      throw new Error(`HTTP ${resp.status} for ${url}`);
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (attempt < retries - 1) {
        await sleep(Math.min(2000 * 2 ** attempt, 20_000));
        continue;
      }
      throw err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function fetchJson<T>(url: string, options: FetchOptions = {}): Promise<T> {
  const resp = await fetchWithRetry(url, options);
  return (await resp.json()) as T;
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current]!, current);
    }
  }

  const count = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: count }, () => runWorker()));
  return results;
}
