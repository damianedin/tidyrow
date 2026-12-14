import { get as httpGet } from 'node:http';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as probe, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openDatabase } from '../db/db.js';
import { saveAudit, upsertFirm, applyScore, enqueueFirm } from '../db/repo.js';
import { extractSignals } from '../audit/signals.js';
import { createAppServer, listen } from './http.js';
import { buildCompany360 } from '../company360/aggregate.js';
import { mayAutomate } from '../company360/control.js';
import { BatchManager } from './jobs.js';

const TOKEN = 'test-token-0123456789-abcdefghij';
const servers: Server[] = [];
after(() => { for (const s of servers) s.close(); });

async function freePort(): Promise<number> {
  const s = probe();
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}

const page = (n: number) => `<html><head><title>T${n}</title>${n > 1 ? '<meta name="description" content="d"><meta name="viewport" content="x">' : ''}</head><body>${'word '.repeat(n * 60)}${n > 2 ? '<form></form><a href="tel:1">c</a> privacy cookie reviews' : ''}</body></html>`;

async function boot(options: { token?: string | null; sync?: boolean; extra?: Partial<Parameters<typeof createAppServer>[0]> } = {}) {
  const db = openDatabase(':memory:');
  const now = '2026-12-09T08:00:00.000Z';
  const cities = ['Leeds', 'York', 'Leeds', 'Hull'];
  for (let n = 1; n <= 4; n += 1) {
    upsertFirm(db, { firm_id: `f${n}`, company_name: `Firm ${n}`, website: `https://f${n}.co.uk`, website_status: 'confirmed', city: cities[n - 1] as string, postcode: null, sic_codes: ['43220'], sector: 'F', source_code: 'manual' }, now);
    const facts = extractSignals({ finalUrl: `https://f${n}.co.uk/`, redirects: 0, serverTimeS: 0.5, html: page(n), sitemapStatus: 404, sitemapBody: '', robotsTxt: false });
    const id = saveAudit(db, { firmId: `f${n}`, companyName: `Firm ${n}`, website: `https://f${n}.co.uk`, auditDateIso: now, status: 'partial', facts, signalsVersion: 1, httpStatus: 200, durationMs: 5, error: null });
    applyScore(db, id);
  }
  upsertFirm(db, { firm_id: 'f5', company_name: 'Firm 5', website: 'https://spardun.fictional', website_status: 'probable', city: 'Leeds', postcode: null, sic_codes: [], sector: null, source_code: 'manual' }, now);
  enqueueFirm(db, 'f5', now);

  let started = 0;
  const batches = new BatchManager(async (limit) => { started += 1; await new Promise((r) => setTimeout(r, 30)); return { claimed: limit, signalsDone: 1, pageSpeedDone: 0, failed: 0 }; });
  const port = await freePort();
  const server = createAppServer({
    db, batches, port, webDir: new URL('../../web/', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    apiToken: options.token === undefined ? TOKEN : options.token,
    sync: options.sync === false ? null : async () => ({ pages: 1, seen: 5, eligible: 5, added: 0, changed: 0, promoted: 0, held: 0, missing: 0, queued: 0, rejected: 0 }),
    ...options.extra,
  });
  await listen(server, port);
  servers.push(server);
  return { base: `http://127.0.0.1:${port}`, server, db, port, startedCount: () => started };
}

const get = (base: string, path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });
const post = (base: string, path: string, body: unknown, token: string | null = TOKEN) =>
  fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });

test('the Company 360 card shows the EMAIL PRIMARY label from next_action.channel', async () => {
  const { base } = await boot();
  const script = await (await get(base, '/company360.js')).text();
  assert.match(script, /n\.channel === 'EMAIL_PRIMARY'[\s\S]*EMAIL PRIMARY/);
});

test('the server listens on loopback only', async () => {
  const { server } = await boot();
  assert.equal((server.address() as AddressInfo).address, '127.0.0.1');
});

test('firms are listed weakest first, unscored last, and filters work', async () => {
  const { base } = await boot();
  const all = (await (await get(base, '/api/firms')).json()) as { items: Array<{ firm_id: string; audit_score: number | null }>; total: number };
  assert.equal(all.total, 5);
  const scores = all.items.filter((i) => i.audit_score !== null).map((i) => i.audit_score as number);
  assert.deepEqual(scores, [...scores].sort((a, b) => a - b), 'ascending by score');
  assert.equal(all.items.at(-1)?.audit_score, null, 'the unaudited firm is last');

  const leeds = (await (await get(base, '/api/firms?city=leeds')).json()) as { total: number };
  assert.equal(leeds.total, 3);
  const q = (await (await get(base, '/api/firms?q=Firm%203')).json()) as { items: Array<{ firm_id: string }> };
  assert.deepEqual(q.items.map((i) => i.firm_id), ['f3']);
  const none = (await (await get(base, '/api/firms?grade=none')).json()) as { total: number };
  assert.equal(none.total, 1);
  const sector = (await (await get(base, '/api/firms?sector=F')).json()) as { items: Array<{ sector_label: string }> };
  assert.equal(sector.items[0]?.sector_label, 'Construction');
});

test('firm detail, audit detail with areas and findings, and the audit list', async () => {
  const { base } = await boot();
  const firm = (await (await get(base, '/api/firms/f1')).json()) as { latest_audit_id: number; audits: unknown[] };
  assert.equal(firm.audits.length, 1);
  const audit = (await (await get(base, `/api/audits/${firm.latest_audit_id}`)).json()) as { areas: Array<{ weight: number }>; findings: unknown[]; audit_grade: string; comparable: boolean };
  assert.equal(audit.areas.reduce((s, a) => s + a.weight, 0), 100);
  assert.ok(audit.findings.length > 0);
  assert.match(audit.audit_grade, /^[A-F]$/);
  assert.equal(audit.comparable, false);
  const list = (await (await get(base, '/api/audits?limit=2')).json()) as { items: unknown[]; total: number };
  assert.equal(list.total, 4);
  assert.equal(list.items.length, 2);
  assert.equal((await get(base, '/api/firms/nope')).status, 404);
  assert.equal((await get(base, '/api/audits/99999')).status, 404);
});

test('summary and queue endpoints expose the numbers n8n and the dashboard need', async () => {
  const { base } = await boot();
  const s = (await (await get(base, '/api/summary')).json()) as { firms: number; audited: number; queue: { ready: number }; weakest: unknown[]; grades: unknown[] };
  assert.equal(s.firms, 5);
  assert.equal(s.audited, 4);
  assert.equal(s.queue.ready, 1);
  assert.ok(s.weakest.length > 0);
  const q = (await (await get(base, '/api/queue')).json()) as { ready: number };
  assert.equal(q.ready, 1);
});

test('invalid query parameters are rejected with 422, not passed to SQL', async () => {
  const { base } = await boot();
  assert.equal((await get(base, '/api/firms?limit=9999')).status, 422);
  assert.equal((await get(base, '/api/firms?sort=name;DROP')).status, 422);
  assert.equal((await get(base, "/api/firms?q=' OR 1=1 --")).status, 200, 'text search is parameterised');
  assert.equal((await get(base, '/api/firms/..%2F..%2Fetc')).status, 404);
});

test('state-changing endpoints need the bearer token', async () => {
  const { base, startedCount } = await boot();
  assert.equal((await post(base, '/api/run', { limit: 5 }, null)).status, 401);
  assert.equal((await post(base, '/api/run', { limit: 5 }, 'wrong-token-wrong-token-wrong')).status, 401);
  assert.equal((await post(base, '/api/sync', {}, null)).status, 401);
  assert.equal(startedCount(), 0);
  const ok = await post(base, '/api/run', { limit: 5, concurrency: 2 });
  assert.equal(ok.status, 202);
  assert.equal(startedCount(), 1);
});

test('without a configured token the state-changing endpoints are disabled', async () => {
  const { base } = await boot({ token: null });
  assert.equal((await post(base, '/api/run', { limit: 5 }, TOKEN)).status, 503);
  assert.equal((await post(base, '/api/sync', {}, TOKEN)).status, 503);
  assert.equal((await get(base, '/api/summary')).status, 200, 'read-only dashboard data still works');
});

test('a batch can be started once at a time and polled until it is done', async () => {
  const { base } = await boot();
  const first = (await (await post(base, '/api/run', { limit: 7 })).json()) as { batchId: string; started: boolean };
  assert.equal(first.started, true);
  const second = (await (await post(base, '/api/run', { limit: 7 })).json()) as { batchId: string; started: boolean };
  assert.equal(second.started, false);
  assert.equal(second.batchId, first.batchId);

  assert.equal((await get(base, `/api/run/${first.batchId}`)).status, 401, 'polling needs the token as well');
  let state = '';
  for (let i = 0; i < 40 && state !== 'done'; i += 1) {
    await new Promise((r) => setTimeout(r, 20));
    state = ((await (await get(base, `/api/run/${first.batchId}`, { authorization: `Bearer ${TOKEN}` })).json()) as { state: string }).state;
  }
  assert.equal(state, 'done');
  assert.equal((await post(base, '/api/run', { limit: 0 })).status, 422);
  assert.equal((await post(base, '/api/run', { limit: 5, concurrency: 99 })).status, 422);
});

test('sync is exposed to n8n and reports when LINKARO is not configured', async () => {
  const configured = await boot();
  const res = await post(configured.base, '/api/sync', {});
  assert.equal(res.status, 200);
  assert.equal(((await res.json()) as { eligible: number }).eligible, 5);
  const missing = await boot({ sync: false });
  assert.equal((await post(missing.base, '/api/sync', {})).status, 503);
});

test('requests with a foreign Host header are refused (DNS rebinding guard); docker host name is allowed', async () => {
  const { base, port } = await boot();
  const url = new URL(base);
  const raw = (host: string) => new Promise<number>((resolve, reject) => {
    import('node:http').then(({ request }) => {
      const req = request({ host: url.hostname, port, path: '/health', headers: { Host: host } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
      req.on('error', reject);
      req.end();
    }, reject);
  });
  assert.equal(await raw('evil.example.com'), 421);
  assert.equal(await raw(`host.docker.internal:${port}`), 200);
  assert.equal(await raw(`localhost:${port}`), 200);
});

test('the dashboard is served with a strict content security policy and no inline scripts', async () => {
  const { base } = await boot();
  const res = await get(base, '/');
  assert.equal(res.status, 200);
  const csp = res.headers.get('content-security-policy') ?? '';
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline/);
  assert.match(csp, /frame-ancestors 'none'/);
  const html = await res.text();
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, 'no inline script tags');
  assert.equal((await get(base, '/app.js')).status, 200);
  assert.equal((await get(base, '/app.css')).status, 200);
  assert.equal((await get(base, '/etc/passwd')).status, 404);
  assert.equal((await get(base, '/..%2Fpackage.json')).status, 404);
});

test('review flag: set via repo, filterable, shown in list and summary, score and status untouched', async () => {
  const { setReview } = await import('../db/repo.js');
  const { base, db } = await boot();
  const before = (await (await get(base, '/api/firms/f2')).json()) as { latest_audit_id: number };
  const scoreBefore = (db.prepare('SELECT audit_score, audit_grade, audit_status FROM audit_latest WHERE firm_id = ?').get('f2') as Record<string, unknown>);
  assert.equal(setReview(db, 'f2', true, 'LCP anomaly'), true);
  assert.equal(setReview(db, 'nope', true, 'x'), false);
  const flagged = (await (await get(base, '/api/firms?review=1')).json()) as { total: number; items: Array<{ firm_id: string; review_reason: string }> };
  assert.equal(flagged.total, 1);
  assert.equal(flagged.items[0]?.review_reason, 'LCP anomaly');
  assert.deepEqual(db.prepare('SELECT audit_score, audit_grade, audit_status FROM audit_latest WHERE firm_id = ?').get('f2'), scoreBefore);
  assert.equal(((await (await get(base, '/api/summary')).json()) as { needs_review: number }).needs_review, 1);
  assert.equal(((await (await get(base, '/api/firms/f2')).json()) as { needs_review: number }).needs_review, 1);
  assert.ok(before.latest_audit_id);
  setReview(db, 'f2', false, null);
  assert.equal(((await (await get(base, '/api/firms?review=1')).json()) as { total: number }).total, 0);
  assert.equal((await get(base, '/api/firms?review=2')).status, 422);
});

test('review suggestion is separate from the manual flag and never changes score or needs_review', async () => {
  const { refreshReviewSuggestion } = await import('../db/repo.js');
  const { base, db } = await boot();
  const facts = JSON.parse((db.prepare('SELECT facts FROM audits WHERE firm_id = ?').get('f3') as { facts: string }).facts);
  facts.pagespeed_mobile = { score: 74, lcp: '41.6 s', speed_index: '', cls: '0', tbt: '0 ms' };
  db.prepare('UPDATE audits SET facts = ? WHERE firm_id = ?').run(JSON.stringify(facts), 'f3');
  const audit = db.prepare('SELECT audit_id FROM audits WHERE firm_id = ?').get('f3') as { audit_id: number };
  const scoreBefore = db.prepare('SELECT audit_score, audit_grade FROM audit_latest WHERE firm_id = ?').get('f3');
  assert.equal(refreshReviewSuggestion(db, 'f3', audit.audit_id).suggested, true);
  const sug = (await (await get(base, '/api/firms?review=suggested')).json()) as { total: number; items: Array<{ review_suggested: number; needs_review: number; review_suggestion_reason: string }> };
  assert.equal(sug.total, 1);
  assert.equal(sug.items[0]?.review_suggested, 1);
  assert.equal(sug.items[0]?.needs_review, 0, 'a suggestion never sets the manual flag');
  assert.match(sug.items[0]?.review_suggestion_reason ?? '', /LCP 41\.6 s/);
  assert.equal(((await (await get(base, '/api/firms?review=1')).json()) as { total: number }).total, 0);
  assert.deepEqual(db.prepare('SELECT audit_score, audit_grade FROM audit_latest WHERE firm_id = ?').get('f3'), scoreBefore);
  assert.equal(((await (await get(base, '/api/summary')).json()) as { review_suggested: number }).review_suggested, 1);
});

test('company 360 decisions: token required, only pending leads, human name only, never overwrites a decision', async () => {
  const calls: Array<[number, boolean, string]> = [];
  const record = (key: string, status: string) => ({ key, name: { legal: key }, ids: { tidyrow_firm_ids: ['f1'] }, audit: { firm_id: 'f1' }, lead: { id: key === 'pending' ? '7' : '8', human_approval: status } });
  const report = { records: [record('pending', 'pending'), record('decided', 'approved')] };
  const { base, db } = await boot({ extra: {
    company360: async () => report as never,
    leadDecision: async (id, approve, by) => { calls.push([id, approve, by]); return { id }; },
  } });
  assert.equal((await post(base, '/api/company360/pending/decision', { approve: true, decided_by: 'Oskar' }, null)).status, 401);
  assert.equal((await post(base, '/api/company360/decided/decision', { approve: false, decided_by: 'Oskar' })).status, 409, 'decided lead is never overwritten');
  assert.equal((await post(base, '/api/company360/pending/decision', { approve: true, decided_by: 'n8n' })).status, 422, 'system actor refused');
  assert.equal((await post(base, '/api/company360/pending/decision', { approve: false, decided_by: 'Oskar' })).status, 422, 'rejecting needs a reason');
  assert.equal((await post(base, '/api/company360/pending/decision', { approve: true, decided_by: 'Oskar' })).status, 200);
  assert.deepEqual(calls, [[7, true, 'Oskar']]);
  // Ręczny audyt: wpis w kolejce z priorytetem przed automatem, historia audytów zostaje.
  const audits = (db.prepare('SELECT count(*) AS n FROM audits').get() as { n: number }).n;
  assert.equal((await post(base, '/api/company360/pending/run-audit', {})).status, 202);
  assert.equal((db.prepare("SELECT priority FROM audit_queue WHERE firm_id = 'f1'").get() as { priority: number }).priority, 1000);
  assert.equal((db.prepare('SELECT count(*) AS n FROM audits').get() as { n: number }).n, audits);
});

test('social intent: adding and deciding need the token; nothing is posted; decisions are final', async () => {
  const { base } = await boot();
  const signal = { source: 'facebook_group', text: 'Can anyone recommend a web designer in Leeds? Need a website for my bakery asap', location: 'Leeds', created_by: 'Oskar' };
  assert.equal((await post(base, '/api/intent', signal, null)).status, 401);
  const created = await post(base, '/api/intent', signal);
  assert.equal(created.status, 201);
  const { signal: stored, posting } = await created.json() as { signal: { id: number; intent_level: string; suggested_response: string }; posting: string };
  assert.equal(stored.intent_level, 'HIGH');
  assert.equal(posting, 'not_posted');
  assert.equal((await post(base, `/api/intent/${stored.id}/decision`, { approve: true, decided_by: 'Oskar' }, null)).status, 401);
  assert.equal((await post(base, `/api/intent/${stored.id}/decision`, { approve: true, decided_by: 'n8n' })).status, 422);
  assert.equal((await post(base, `/api/intent/${stored.id}/decision`, { approve: true, decided_by: 'Oskar' })).status, 200);
  const watchBody = { urls: ['https://www.facebook.com/groups/abc'], added_by: 'Oskar' };
  assert.equal((await post(base, '/api/intent-watch', watchBody, null)).status, 401);
  assert.equal((await post(base, '/api/intent-watch', watchBody)).status, 200);
  assert.equal((await fetch(`${base}/api/intent-watch`, { headers: { 'x-forwarded-for': '100.64.0.9', authorization: `Bearer ${TOKEN}` } })).status, 403, 'watchlista nie jest dostępna z telefonu');
  assert.equal((await post(base, `/api/intent/${stored.id}/decision`, { approve: false, decided_by: 'Oskar' })).status, 409, 'never overwritten');
});

test('admin session: one-time code, HttpOnly cookie, CSRF + Origin on writes, logout; API token never sent to the browser', async () => {
  const { base, port } = await boot();
  const origin = `http://127.0.0.1:${port}`;
  // Kod wydaje tylko posiadacz tokenu API (CLI); bez tokenu 401.
  assert.equal((await post(base, '/api/admin/login-code', {}, null)).status, 401);
  const issued = (await (await post(base, '/api/admin/login-code', {})).json()) as { code: string; expires_at: string };
  assert.ok(issued.code.length >= 24 && !issued.code.includes(TOKEN));
  const redeem = (code: string, from = origin) => fetch(`${base}/api/admin/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin: from }, body: JSON.stringify({ code }) });
  assert.equal((await redeem(issued.code, 'https://evil.example')).status, 403, 'login only from the panel origin');
  assert.equal((await redeem('x'.repeat(32))).status, 401, 'wrong code rejected');
  const ok = await redeem(issued.code);
  assert.equal(ok.status, 201);
  const setCookie = ok.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /^c360_session=[A-Za-z0-9_-]{40,};/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  assert.doesNotMatch(setCookie, /Secure/, 'local http panel keeps working (Secure only with HTTPS)');
  assert.equal((await redeem(issued.code)).status, 401, 'code works only once');
  const cookie = setCookie.split(';')[0]!;
  const info = (await (await get(base, '/api/admin/session', { cookie })).json()) as { authenticated: boolean; csrf: string };
  assert.equal(info.authenticated, true);
  assert.ok(!JSON.stringify(info).includes(TOKEN));
  const write = (headers: Record<string, string>) => fetch(`${base}/api/sync`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' });
  assert.equal((await write({})).status, 401, 'no session blocks writes');
  assert.equal((await write({ cookie, origin })).status, 401, 'cookie alone is not enough (CSRF)');
  assert.equal((await write({ cookie, origin, 'x-csrf-token': 'forged' })).status, 401, 'wrong CSRF rejected');
  assert.equal((await write({ cookie, origin: 'https://evil.example', 'x-csrf-token': info.csrf })).status, 401, 'foreign Origin rejected');
  assert.equal((await write({ cookie, origin, 'x-csrf-token': info.csrf })).status, 200, 'session + CSRF + Origin allows the write');
  assert.equal((await post(base, '/api/sync', {})).status, 200, 'Bearer token for scripts still works');
  assert.equal((await get(base, '/api/firms')).status, 200, 'reads need no session');
  const logout = await fetch(`${base}/api/admin/logout`, { method: 'POST', headers: { cookie, origin, 'x-csrf-token': info.csrf } });
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie') ?? '', /Max-Age=0/);
  assert.equal((await write({ cookie, origin, 'x-csrf-token': info.csrf })).status, 401, 'logout invalidates the session on the server');
  assert.equal(((await (await get(base, '/api/admin/session', { cookie })).json()) as { authenticated: boolean }).authenticated, false);
});

test('rejecting a company from the panel: needs a live admin session (not outreach); record stays, reason is kept; localhost moves to 127.0.0.1', async () => {
  const calls: boolean[] = [];
  const record = { key: 'pending', name: { legal: 'ZZ Fixture Ltd' }, ids: { tidyrow_firm_ids: [] }, audit: null, lead: { id: '7', human_approval: 'pending' } };
  const { base, port, db } = await boot({ extra: { company360: async () => ({ records: [record] }) as never, leadDecision: async (_id, approve) => { calls.push(approve); return {}; } } });
  const origin = `http://127.0.0.1:${port}`;
  const { code } = (await (await post(base, '/api/admin/login-code', {})).json()) as { code: string };
  const login = await fetch(`${base}/api/admin/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ code }) });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
  const { csrf } = (await (await get(base, '/api/admin/session', { cookie })).json()) as { csrf: string };
  const reject = (headers: Record<string, string>) => fetch(`${base}/api/company360/pending/decision`, { method: 'POST', headers: { 'content-type': 'application/json', origin, ...headers }, body: JSON.stringify({ approve: false, decided_by: 'Oskar', reason: 'Not a fit' }) });
  assert.equal((await reject({})).status, 401, 'no session');
  assert.equal((await reject({ cookie, 'x-csrf-token': csrf })).status, 200);
  assert.deepEqual(calls, [false], 'only the decision goes to LINKARO – nothing is deleted or sent');
  assert.equal((db.prepare('SELECT reason FROM decision_notes').get() as { reason: string }).reason, 'Not a fit');
  const status = await new Promise<{ code: number; location: string }>((resolve, reject_) => {
    httpGet({ host: '127.0.0.1', port, path: '/company360', headers: { host: `localhost:${port}` } }, (res) => { res.resume(); resolve({ code: res.statusCode!, location: String(res.headers.location) }); }).on('error', reject_);
  });
  assert.deepEqual(status, { code: 302, location: `${origin}/company360` });
});

test('admin session: expired code and idle/absolute session timeouts are enforced', async () => {
  const { AdminSessions, LOGIN_CODE_TTL_MS, SESSION_IDLE_MS, SESSION_TTL_MS } = await import('./admin-session.js');
  let now = 1_000_000;
  const origin = 'http://127.0.0.1:8788';
  const { PairedDevices } = await import('./devices.js');
  const { openDatabase } = await import('../db/db.js');
  const sessions = new AdminSessions(new Set([origin]), new PairedDevices(openDatabase(':memory:'), () => now), () => ({ remote: false, peer: null }), () => now);
  const local = { headers: {} } as never;
  const csrfOf = (cookie: string) => sessions.info({ headers: { cookie } } as never).csrf!;
  const late = sessions.issueLoginCode();
  now += LOGIN_CODE_TTL_MS + 1;
  assert.equal(sessions.redeem(local, late.code), null, 'expired code rejected');
  assert.equal(sessions.redeem(local, sessions.issueLoginCode('pair').code), null, 'kod parowania nie loguje na komputerze');
  const req = (cookie: string, csrf = '') => ({ headers: { cookie, origin, 'x-csrf-token': csrf } }) as never;
  const s = sessions.redeem(local, sessions.issueLoginCode().code)!;
  const cookie = s.cookie.split(';')[0]!;
  const sCsrf = csrfOf(cookie);
  now += SESSION_IDLE_MS - 1000;
  assert.equal(sessions.authorizesWrite(req(cookie, sCsrf)), true, 'activity within the idle window keeps the session');
  now += SESSION_IDLE_MS + 1;
  assert.equal(sessions.authorizesWrite(req(cookie, sCsrf)), false, 'idle timeout');
  const t = sessions.redeem(local, sessions.issueLoginCode().code)!;
  const tCookie = t.cookie.split(';')[0]!;
  const tCsrf = csrfOf(tCookie);
  for (let spent = 0; spent <= SESSION_TTL_MS; spent += SESSION_IDLE_MS / 2) { now += SESSION_IDLE_MS / 2; sessions.authenticated(req(tCookie)); }
  assert.equal(sessions.authorizesWrite(req(tCookie, tCsrf)), false, 'absolute 12 h limit even when active');
});

test('control center: only an admin session can flip switches; the API token cannot; unknown state blocks automation', async () => {
  const calls: unknown[] = [];
  const control = { state: async () => { throw new Error('down'); }, set: async (...args: unknown[]) => { calls.push(args); return { status: 200, body: {} }; } };
  const { base } = await boot({ extra: { control: control as never } });
  assert.equal((await post(base, '/api/control', { name: 'outreach', enabled: true, by: 'Oskar' })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal(await mayAutomate(control), false);
  assert.deepEqual(await (await get(base, '/api/control', { authorization: `Bearer ${TOKEN}` })).json(), { health: 'ATTENTION', state: null, legal_entity: { status: 'NEEDS_DAMIAN', needed: ['pełna prawna nazwa podmiotu', 'adres umowny / fakturowy', 'pozostałe wymagane dane strony'] } });
});

test('control center: outreach and auto-send cannot be switched on without an approved outreach policy; switching off always works', async () => {
  const calls: unknown[][] = [];
  const state = { blockers: { outreach: [], auto_send: [] } };
  const control = { state: async () => state, set: async (...args: unknown[]) => { calls.push(args); return { status: 200, body: {} }; }, compliance: async () => ({ status: 200 }) };
  const { base, port } = await boot({ extra: { control: control as never } });
  const origin = `http://127.0.0.1:${port}`;
  const { code } = (await (await post(base, '/api/admin/login-code', {})).json()) as { code: string };
  const login = await fetch(`${base}/api/admin/session`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ code }) });
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
  const { csrf } = (await (await get(base, '/api/admin/session', { cookie })).json()) as { csrf: string };
  const flip = (name: string, enabled: boolean) => fetch(`${base}/api/control`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, origin, 'x-csrf-token': csrf }, body: JSON.stringify({ name, enabled, by: 'Oskar' }) });
  assert.equal((await flip('outreach', true)).status, 409);
  assert.equal((await flip('auto_send', true)).status, 409);
  assert.equal(calls.length, 0);
  assert.equal((await flip('outreach', false)).status, 200);
  assert.equal(calls.length, 1);
});


test('saving contact data starts verification by itself; nothing else is asked and nothing is sent', async () => {
  const company: Record<string, unknown> = { id: '00000000-0000-4000-8000-000000000009', name: 'Abel Mot', email: null, website: 'https://abelmot.fictional/', website_status: 'unknown', verification_status: 'needs_review', city: 'Broxburn' };
  let report: () => unknown = () => ({ records: [] });
  const { base, db } = await boot({ extra: {
    company360: async () => report() as never,
    companyWriter: (async () => { company.email = 'enquiry@abelmot.fictional'; return { status: 200, body: {} }; }) as never,
    siteFetcher: { fetchRaw: async (url: URL) => ({ ok: true, status: 200, url, redirects: 0, elapsedMs: 1, ttfbMs: 1, contentType: 'text/html', body: '<title>Abel Mot, Broxburn</title><a href="mailto:enquiry@abelmot.fictional">email</a>' }) } as never,
    dns: { host: async () => true, mx: async () => true },
  } });
  report = () => buildCompany360({ mode: 'full', companies: [company], candidates: [], leads: [] }, db);
  const key = buildCompany360({ mode: 'full', companies: [company], candidates: [], leads: [] }, db).records[0]!.key;
  const saved = await post(base, `/api/company360/${encodeURIComponent(key)}/company-data`, { by: 'Oskar', changes: { email: 'enquiry@abelmot.fictional' } });
  assert.ok(saved.status < 300, `saved: ${saved.status}`);
  let rows: Array<Record<string, unknown>> = [];
  for (let n = 0; n < 50 && !rows.length; n += 1) { await new Promise((r) => setTimeout(r, 20)); rows = db.prepare("SELECT status FROM contact_verifications WHERE field = 'email'").all() as never; }
  assert.equal(rows[0]?.status, 'VERIFIED');
  assert.equal(buildCompany360({ mode: 'full', companies: [company], candidates: [], leads: [] }, db).records[0]!.contact_readiness?.readiness, 'CONTACT_READY');
});
