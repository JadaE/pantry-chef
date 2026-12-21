import assert from 'node:assert/strict';
import { fetchJSON, mapWithConcurrency, createConcurrencyQueue, type CacheBackend } from '../src/net';
import { lookupBarcode, lookupBarcodes, OFF_CACHE_TTL_MS } from '../src/off';

function memCache(): CacheBackend & { store: Map<string, { t: number; v: unknown }> } {
  const store = new Map<string, { t: number; v: unknown }>();
  return {
    store,
    async get<T>(key: string, maxAgeMs: number): Promise<T | undefined> {
      const hit = store.get(key);
      if (!hit) return undefined;
      if (Date.now() - hit.t > maxAgeMs) return undefined;
      return hit.v as T;
    },
    async set(key: string, value: unknown) {
      store.set(key, { t: Date.now(), v: value });
    },
  };
}

function jsonResp(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

let passed = 0;
const run = async (name: string, fn: () => Promise<void>) => {
  await fn();
  passed++;
};

(async () => {
  await run('fetchJSON basic + transform + cache hit', async () => {
    const cache = memCache();
    let calls = 0;
    const fetchImpl: typeof fetch = async () => { calls++; return jsonResp({ n: 21 }); };
    const a = await fetchJSON<number>('https://example.test/a', {
      cache, cacheKey: 'k1', ttlMs: 60000, fetchImpl, transform: r => r.n * 2,
    });
    const b = await fetchJSON<number>('https://example.test/a', {
      cache, cacheKey: 'k1', ttlMs: 60000, fetchImpl, transform: r => r.n * 2,
    });
    assert.equal(a, 42);
    assert.equal(b, 42);
    assert.equal(calls, 1);
  });

  await run('fetchJSON timeout aborts slow request', async () => {
    const fetchImpl: typeof fetch = (_url, init) =>
      new Promise((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new Error('Aborted')));
      });
    await assert.rejects(
      () => fetchJSON('https://example.test/slow', { timeoutMs: 25, fetchImpl, cache: null }),
      /timed out after 25ms/,
    );
  });

  await run('fetchJSON external AbortSignal aborts', async () => {
    const ctl = new AbortController();
    const fetchImpl: typeof fetch = (_url, init) =>
      new Promise((_res, rej) => {
        init?.signal?.addEventListener('abort', () => rej(new Error('ExternalAbort')));
      });
    setTimeout(() => ctl.abort(), 15);
    await assert.rejects(
      () => fetchJSON('https://example.test/ext', { timeoutMs: 5000, signal: ctl.signal, fetchImpl, cache: null }),
      /ExternalAbort/,
    );
  });

  await run('fetchJSON allow404 caches null', async () => {
    const cache = memCache();
    let calls = 0;
    const fetchImpl: typeof fetch = async () => { calls++; return new Response('', { status: 404 }); };
    const r1 = await fetchJSON<string | null>('https://example.test/404', { allow404: true, cache, cacheKey: 'miss', ttlMs: 60000, fetchImpl });
    const r2 = await fetchJSON<string | null>('https://example.test/404', { allow404: true, cache, cacheKey: 'miss', ttlMs: 60000, fetchImpl });
    assert.equal(r1, null);
    assert.equal(r2, null);
    assert.equal(calls, 1);
  });

  await run('fetchJSON staleOnError falls back to expired cache', async () => {
    const cache = memCache();
    cache.store.set('staleKey', { t: Date.now() - 100000, v: { ok: 'stale' } });
    const fetchImpl: typeof fetch = async () => { throw new Error('offline'); };
    const r = await fetchJSON<{ ok: string }>('https://example.test/fail', {
      cache, cacheKey: 'staleKey', ttlMs: 1000, staleOnError: true, fetchImpl,
    });
    assert.deepEqual(r, { ok: 'stale' });
  });

  await run('fetchJSON non-OK HTTP throws', async () => {
    const fetchImpl: typeof fetch = async () => new Response('err', { status: 503 });
    await assert.rejects(() => fetchJSON('https://example.test/503', { fetchImpl, cache: null }), /HTTP 503/);
  });

  await run('mapWithConcurrency caps in-flight work and preserves order', async () => {
    let active = 0;
    let peak = 0;
    const res = await mapWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async x => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, 10));
      active--;
      return x * 10;
    });
    assert.deepEqual(res, [10, 20, 30, 40, 50, 60, 70]);
    assert.ok(peak <= 3 && peak >= 2, 'peak concurrency was ' + peak);
  });

  await run('createConcurrencyQueue caps in-flight work', async () => {
    const q = createConcurrencyQueue(2);
    let active = 0;
    let peak = 0;
    const vals = await Promise.all([1, 2, 3, 4, 5].map(n => q.run(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, 10));
      active--;
      return n + 1;
    })));
    assert.deepEqual(vals, [2, 3, 4, 5, 6]);
    assert.equal(peak, 2);
  });

  await run('lookupBarcode uses 30-day cache and lookupBarcodes caps concurrency', async () => {
    assert.equal(OFF_CACHE_TTL_MS, 30 * 86400000);
    const cache = memCache();
    let active = 0;
    let peak = 0;
    let calls = 0;
    const fetchImpl: typeof fetch = async (url) => {
      calls++;
      active++;
      peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, 10));
      active--;
      const code = String(url).match(/product\/(\d+)\.json/)?.[1] || '0';
      return jsonResp({ status: 1, product: { product_name: 'Item ' + code, brands: 'Brand' } });
    };
    const codes = ['00000001', '00000002', '00000003', '00000004', '00000005'];
    const first = await lookupBarcodes(codes, 3, { cache, fetchImpl });
    assert.equal(first.length, 5);
    assert.equal(first[0]?.name, 'Item 00000001');
    assert.ok(peak <= 3, 'peak was ' + peak);
    assert.equal(calls, 5);
    // Second lookup hits cache with zero extra network calls
    const cached = await lookupBarcode('00000003', { cache, fetchImpl });
    assert.equal(cached?.name, 'Item 00000003');
    assert.equal(calls, 5);
  });

  console.log(`net tests: ${passed} passed`);
})();
