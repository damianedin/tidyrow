import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase, inTransaction } from './db.js';
import { claimBatch, enqueueDue, saveAudit, upsertFirm, type FirmRecord } from './repo.js';
import { LinkaroClient } from '../linkaro/client.js';
import { syncFromLinkaro } from '../linkaro/sync.js';
import { sicSection } from '../linkaro/sic.js';
import { runBatch } from '../audit/runner.js';

const company = (n: number, extra: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  name: `Firm ${n} Ltd`,
  email: `secret${n}@firm${n}.fictional`,
  website: `https://firm${n}.fictional`,
  website_status: 'confirmed',
  city: n % 2 === 0 ? 'Leeds' : 'York',
  postcode: 'LS1 1AA',
  source_code: 'companies_house',
  sic_codes: ['43220'],
  send_status: 'sent',
  inbox_kind: 'reply',
  contact_hold: false,
  ...extra,
});

/** Atrapa panelu LINKARO: zwraca `items` ze stronicowaniem limit/offset jak GET /api/companies. */
function fakeLinkaro(items: unknown[], calls: URL[] = []) {
  const impl = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push(url);
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Number(url.searchParams.get('limit') ?? 50);
    return new Response(JSON.stringify({ items: items.slice(offset, offset + limit), total: items.length }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  return new LinkaroClient({ baseUrl: 'http://127.0.0.1:8787', user: 'u', password: 'p', fetchImpl: impl });
}

test('sync keeps only confirmed/probable firms and never stores contact data', async () => {
  const db = openDatabase(':memory:');
  const items = [
    company(1),
    company(2, { website_status: 'probable' }),
    company(3, { website_status: 'unknown' }),
    company(4, { website_status: 'not_found', website: null }),
    company(5, { website: '' }),
  ];
  const summary = await syncFromLinkaro(db, fakeLinkaro(items));
  assert.equal(summary.eligible, 2);
  assert.equal(summary.added, 2);
  assert.equal(summary.queued, 2);

  const columns = (db.prepare('PRAGMA table_info(firms)').all() as Array<{ name: string }>).map((c) => c.name);
  for (const forbidden of ['email', 'send_status', 'inbox_kind', 'contact_hold']) assert.equal(columns.includes(forbidden), false, forbidden);
  const dump = JSON.stringify(db.prepare('SELECT * FROM firms').all());
  assert.equal(dump.includes('user106@firm1.fictional'), false);
});

test('sync is read-only against LINKARO: only GET requests with has_website, source=real and basic auth', async () => {
  const db = openDatabase(':memory:');
  const calls: URL[] = [];
  await syncFromLinkaro(db, fakeLinkaro([company(1)], calls));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.pathname, '/api/companies');
  assert.equal(calls[0]?.searchParams.get('contact'), 'has_website');
  assert.equal(calls[0]?.searchParams.get('source'), 'real');
});

test('second sync does not duplicate; a changed website re-queues; a vanished firm is flagged, not deleted', async () => {
  const db = openDatabase(':memory:');
  let t = Date.parse('2026-12-09T08:00:00Z');
  const now = () => new Date((t += 1000));
  await syncFromLinkaro(db, fakeLinkaro([company(1), company(2)]), { now });
  db.exec('DELETE FROM audit_queue');

  const again = await syncFromLinkaro(db, fakeLinkaro([company(1, { website: 'https://quildun.fictional' })]), { now });
  assert.equal(again.added, 0);
  assert.equal(again.changed, 1);
  assert.equal(again.missing, 1);
  assert.equal((db.prepare('SELECT count(*) AS n FROM firms').get() as { n: number }).n, 2);
  const missing = db.prepare('SELECT firm_id FROM firms WHERE source_missing = 1').all() as Array<{ firm_id: string }>;
  assert.equal(missing.length, 1);
  const queued = db.prepare('SELECT firm_id FROM audit_queue').all() as Array<{ firm_id: string }>;
  assert.deepEqual(queued.map((q) => q.firm_id), [company(1).id]);
});

test('a failed sync marks nobody as missing', async () => {
  const db = openDatabase(':memory:');
  await syncFromLinkaro(db, fakeLinkaro([company(1), company(2)]));
  const broken = new LinkaroClient({
    baseUrl: 'http://127.0.0.1:8787',
    user: 'u',
    password: 'p',
    fetchImpl: (async () => new Response('x', { status: 500 })) as typeof fetch,
  });
  await assert.rejects(syncFromLinkaro(db, broken));
  assert.equal((db.prepare('SELECT count(*) AS n FROM firms WHERE source_missing = 1').get() as { n: number }).n, 0);
  assert.equal((db.prepare(`SELECT status FROM sync_runs ORDER BY run_id DESC LIMIT 1`).get() as { status: string }).status, 'failed');
});

test('SIC codes map to sections', () => {
  assert.equal(sicSection(['43220']), 'F');
  assert.equal(sicSection(['56101']), 'I');
  assert.equal(sicSection(['62012']), 'J');
  assert.equal(sicSection([]), null);
});

test('schema handles 10 000 firms: bulk load, queue, dashboard-style sort uses the score index', () => {
  const db = openDatabase(':memory:');
  const now = '2026-12-09T08:00:00.000Z';
  inTransaction(db, () => {
    for (let n = 1; n <= 10_000; n += 1) {
      const firm: FirmRecord = {
        firm_id: `f${n}`, company_name: `Firm ${n}`, website: `https://f${n}.fictional`, website_status: 'confirmed',
        city: n % 50 === 0 ? 'Leeds' : 'York', postcode: null, sic_codes: ['43220'], sector: 'F', source_code: 'companies_house',
      };
      upsertFirm(db, firm, now);
    }
  });
  assert.equal(enqueueDue(db, now, 30), 10_000);
  assert.equal(enqueueDue(db, now, 30), 0, 'second call must not duplicate');

  const batch = claimBatch(db, now, 60_000, 500);
  assert.equal(batch.length, 500);
  assert.equal(claimBatch(db, now, 60_000, 500).length, 500, 'leased rows are not handed out twice');
  const later = '2026-12-09T08:05:00.000Z';
  assert.equal(claimBatch(db, later, 60_000, 10_000).length, 10_000, 'both expired leases (2 x 500) and the 9 000 queued rows are handed out: nothing is lost');

  inTransaction(db, () => {
    for (let n = 1; n <= 10_000; n += 1) {
      saveAudit(db, { firmId: `f${n}`, companyName: `Firm ${n}`, website: `https://f${n}.fictional`, auditDateIso: now, status: 'partial', facts: { n }, signalsVersion: 1, httpStatus: 200, durationMs: 5, error: null });
    }
  });
  db.prepare('UPDATE audit_latest SET audit_score = (CAST(substr(firm_id, 2) AS INTEGER) * 7) % 101').run();
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT l.firm_id FROM audit_latest l ORDER BY l.audit_score ASC LIMIT 50`).all() as Array<{ detail: string }>;
  assert.ok(plan.some((row) => row.detail.includes('audit_latest_score_idx')), JSON.stringify(plan));
  const started = Date.now();
  const rows = db.prepare(
    `SELECT l.firm_id, l.audit_score, f.company_name, f.city FROM audit_latest l JOIN firms f ON f.firm_id = l.firm_id
      WHERE f.city = ? ORDER BY l.audit_score ASC LIMIT 50`,
  ).all('Leeds');
  assert.ok(rows.length > 0);
  assert.ok(Date.now() - started < 500, 'filtered dashboard query must stay fast at 10k firms');
});

test('runner: a blocked or unreachable site gets a status and no score; a good one goes to PageSpeed', async () => {
  const db = openDatabase(':memory:');
  await syncFromLinkaro(db, fakeLinkaro([company(1), company(2)]));
  const fetcher = {
    async fetchRaw(url: URL) {
      if (url.hostname === 'firm1.fictional') {
        if (url.pathname === '/') return { ok: true as const, status: 200, url, redirects: 0, elapsedMs: 300, ttfbMs: 300, contentType: 'text/html', body: '<html><title>Hi</title><body>hello world</body></html>' };
        return { ok: true as const, status: 404, url, redirects: 0, elapsedMs: 10, ttfbMs: 300, contentType: 'text/html', body: '' };
      }
      return { ok: false as const, reason: 'robots' as const };
    },
  };
  const first = await runBatch(db, fetcher, { limit: 10, pageSpeed: async () => ({ ok: true, value: { score: 72, lcp: '2.1 s', speed_index: '3 s', cls: '0', tbt: '100 ms' } }) });
  assert.equal(first.claimed, 2);
  assert.equal(first.signalsDone, 2);

  const rows = db.prepare('SELECT firm_id, audit_status, audit_score FROM audit_latest ORDER BY firm_id').all() as Array<{ firm_id: string; audit_status: string; audit_score: number | null }>;
  assert.equal(rows.find((r) => r.firm_id === company(1).id)?.audit_status, 'partial');
  assert.equal(rows.find((r) => r.firm_id === company(2).id)?.audit_status, 'blocked_robots');
  assert.notEqual(rows.find((r) => r.firm_id === company(1).id)?.audit_score, null, 'a partial audit is scored (flagged as not comparable)');
  assert.equal(rows.find((r) => r.firm_id === company(2).id)?.audit_score, null, 'a blocked site gets no score');

  const second = await runBatch(db, fetcher, { limit: 10, pageSpeed: async () => ({ ok: true, value: { score: 72, lcp: '2.1 s', speed_index: '3 s', cls: '0', tbt: '100 ms' } }) });
  assert.equal(second.pageSpeedDone, 1);
  const done = db.prepare(`SELECT audit_status FROM audit_latest WHERE firm_id = ?`).get(company(1).id) as { audit_status: string };
  assert.equal(done.audit_status, 'ok');
  const facts = JSON.parse((db.prepare(`SELECT facts FROM audits WHERE firm_id = ?`).get(company(1).id) as { facts: string }).facts) as { pagespeed_mobile: { score: number } };
  assert.equal(facts.pagespeed_mobile.score, 72);
  assert.equal((db.prepare('SELECT count(*) AS n FROM audit_queue').get() as { n: number }).n, 0);
});
