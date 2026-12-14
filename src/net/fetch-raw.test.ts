import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PoliteFetcher } from './fetcher.js';

type Route = (url: URL) => Response | Promise<Response>;

function fakeFetch(routes: Record<string, Route>) {
  const visited: string[] = [];
  const impl = async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    visited.push(url.href);
    const route = routes[url.href];
    return route ? route(url) : new Response('not found', { status: 404 });
  };
  return { impl: impl as typeof fetch, visited };
}

const fetcherWith = (impl: typeof fetch) => new PoliteFetcher({ fetchImpl: impl, minIntervalMs: 0, resolve: async () => undefined });

test('fetchRaw returns status, final url, redirect count and body for any content type', async () => {
  const { impl } = fakeFetch({
    'https://corbren.fictional/old': () => new Response(null, { status: 301, headers: { location: 'https://corbren.fictional/new' } }),
    'https://corbren.fictional/new': () => new Response('<loc>a</loc><loc>b</loc>', { status: 200, headers: { 'content-type': 'application/xml' } }),
  });
  const result = await fetcherWith(impl).fetchRaw(new URL('https://corbren.fictional/old'));
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.status, 200);
    assert.equal(result.url.href, 'https://corbren.fictional/new');
    assert.equal(result.redirects, 1);
    assert.match(result.body, /<loc>/);
  }
});

test('fetchRaw reports HTTP errors as a status, not as a failure', async () => {
  const { impl } = fakeFetch({ 'https://corbren.fictional/': () => new Response('gone', { status: 500 }) });
  const result = await fetcherWith(impl).fetchRaw(new URL('https://corbren.fictional/'));
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.status, 500);
});

test('fetchRaw honours robots.txt for pages but not for robots.txt itself', async () => {
  const { impl, visited } = fakeFetch({
    'https://corbren.fictional/robots.txt': () => new Response('User-agent: *\nDisallow: /', { status: 200 }),
    'https://corbren.fictional/': () => new Response('<html>x</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  });
  const fetcher = fetcherWith(impl);
  assert.deepEqual(await fetcher.fetchRaw(new URL('https://corbren.fictional/')), { ok: false, reason: 'robots' });
  assert.equal(visited.includes('https://corbren.fictional/'), false);
  const robots = await fetcher.fetchRaw(new URL('https://corbren.fictional/robots.txt'), { wantBody: false, respectRobots: false });
  assert.equal(robots.ok && robots.status, 200);
});

test('fetchRaw refuses private targets and redirects into them', async () => {
  const { impl, visited } = fakeFetch({
    'https://corbren.fictional/': () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } }),
  });
  const fetcher = fetcherWith(impl);
  assert.deepEqual(await fetcher.fetchRaw(new URL('http://localhost/')), { ok: false, reason: 'unsafe' });
  assert.deepEqual(await fetcher.fetchRaw(new URL('http://10.0.0.5/')), { ok: false, reason: 'unsafe' });
  assert.deepEqual(await fetcher.fetchRaw(new URL('https://corbren.fictional/'), { respectRobots: false }), { ok: false, reason: 'unsafe' });
  assert.equal(visited.some((href) => href.includes('169.254')), false);
});

test('fetchRaw spaces out requests to the same host', async () => {
  const stamps: number[] = [];
  const impl = (async () => {
    stamps.push(Date.now());
    return new Response('ok', { status: 200, headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
  const fetcher = new PoliteFetcher({ fetchImpl: impl, minIntervalMs: 120, resolve: async () => undefined });
  await fetcher.fetchRaw(new URL('https://corbren.fictional/a'), { respectRobots: false });
  await fetcher.fetchRaw(new URL('https://corbren.fictional/b'), { respectRobots: false });
  const gap = (stamps[1] as number) - (stamps[0] as number);
  assert.ok(gap >= 100, `expected a gap of at least ~120 ms, got ${gap} ms`);
});

test('a domain that does not resolve is "network" (dead site), while a name resolving to a private address is "unsafe"', async () => {
  const { UnsafeUrlError } = await import('./url-guard.js');
  const { impl } = fakeFetch({});
  const dead = new PoliteFetcher({ fetchImpl: impl, minIntervalMs: 0, resolve: async () => { throw new UnsafeUrlError('no such name', 'dns'); } });
  assert.deepEqual(await dead.fetchRaw(new URL('https://vorndun.fictional/'), { respectRobots: false }), { ok: false, reason: 'network' });
  const hostile = new PoliteFetcher({ fetchImpl: impl, minIntervalMs: 0, resolve: async () => { throw new UnsafeUrlError('private address'); } });
  assert.deepEqual(await hostile.fetchRaw(new URL('https://rebind.vexbren.fictional/'), { respectRobots: false }), { ok: false, reason: 'unsafe' });
});

test('ttfbMs measures only the request, not the limiter wait or body download', async () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const impl = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (url.pathname === '/robots.txt') { await sleep(150); return new Response('', { status: 404 }); }
    await sleep(60);
    return new Response('<html>' + 'x'.repeat(10) + '</html>', { status: 200, headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
  const fetcher = new PoliteFetcher({ fetchImpl: impl, minIntervalMs: 300, resolve: async () => undefined });
  await fetcher.fetchRaw(new URL('https://brenkel.fictional/a'));
  const result = await fetcher.fetchRaw(new URL('https://brenkel.fictional/b'));
  assert.ok(result.ok);
  if (result.ok) {
    assert.ok(result.ttfbMs >= 50 && result.ttfbMs < 200, `ttfb ${result.ttfbMs}`);
    assert.ok(result.elapsedMs >= 250, `elapsed (with limiter wait) ${result.elapsedMs} must exceed ttfb`);
  }
});
