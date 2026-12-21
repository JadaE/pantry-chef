// Shared network helper: AbortController timeout, optional persistent cache, and bounded concurrency.
// Pure TypeScript (no React Native imports) so it can be unit-tested directly with tsx.

export type CacheBackend = {
  get<T>(key: string, maxAgeMs: number): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
};

let defaultCache: CacheBackend | null = null;

export function configureNetCache(cache: CacheBackend | null) {
  defaultCache = cache;
}

export type FetchJSONOptions<T = any> = {
  timeoutMs?: number;
  ttlMs?: number;
  cacheKey?: string;
  /** If true, return a stale cached entry when the network request fails. */
  staleOnError?: boolean;
  /** If true, treat HTTP 404 as null (and cache null when caching is enabled). */
  allow404?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Optional transform applied to parsed JSON before caching and returning. */
  transform?: (raw: any) => T;
  /** Override the default cache backend (pass null to bypass cache). */
  cache?: CacheBackend | null;
  /** Injectable fetch implementation for unit tests. */
  fetchImpl?: typeof fetch;
};

export async function fetchJSON<T = any>(url: string, opts: FetchJSONOptions<T> = {}): Promise<T> {
  const {
    timeoutMs = 12000,
    ttlMs,
    cacheKey,
    staleOnError = false,
    allow404 = false,
    headers,
    signal,
    transform,
    fetchImpl = fetch,
  } = opts;
  const cache = opts.cache !== undefined ? opts.cache : defaultCache;
  const useCache = !!(cache && cacheKey && ttlMs != null && ttlMs > 0);

  if (useCache) {
    const hit = await cache!.get<T>(cacheKey!, ttlMs!);
    if (hit !== undefined) return hit;
  }

  const ctl = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => ctl.abort();
  if (signal) {
    if (signal.aborted) ctl.abort();
    else signal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; ctl.abort(); }, timeoutMs) : null;

  try {
    const res = await fetchImpl(url, {
      headers: { Accept: 'application/json', ...headers },
      signal: ctl.signal,
    });
    if (res.status === 404 && allow404) {
      const val = null as T;
      if (useCache) await cache!.set(cacheKey!, val);
      return val;
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const raw = await res.json();
    const val: T = transform ? transform(raw) : raw;
    if (useCache) await cache!.set(cacheKey!, val);
    return val;
  } catch (err: any) {
    if (staleOnError && cache && cacheKey) {
      const stale = await cache.get<T>(cacheKey, Infinity);
      if (stale !== undefined) return stale;
    }
    if (timedOut) throw new Error(`Request timed out after ${timeoutMs}ms`);
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}

/** Run async work over `items` with at most `limit` in flight at once, preserving input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!items.length) return [];
  const cap = Math.max(1, Math.floor(limit));
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(cap, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/** Queue that caps concurrent async operations (e.g. rapid barcode scans). */
export function createConcurrencyQueue(limit: number) {
  const cap = Math.max(1, Math.floor(limit));
  let active = 0;
  const waiters: (() => void)[] = [];
  const pump = () => {
    while (active < cap && waiters.length > 0) {
      active++;
      const next = waiters.shift()!;
      next();
    }
  };
  return {
    run<R>(fn: () => Promise<R>): Promise<R> {
      return new Promise<R>((resolve, reject) => {
        waiters.push(() => {
          Promise.resolve()
            .then(fn)
            .then(resolve, reject)
            .finally(() => {
              active--;
              pump();
            });
        });
        pump();
      });
    },
  };
}
