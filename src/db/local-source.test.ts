import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.js';
import { saveAudit, upsertFirm, applyScore } from './repo.js';
import { importLocalFirms, removeLocalFirms } from './local-source.js';
import { LinkaroClient } from '../linkaro/client.js';
import { syncFromLinkaro } from '../linkaro/sync.js';
import { extractSignals } from '../audit/signals.js';
import { listFirms, summary } from '../server/queries.js';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const local = (n: number, extra: Record<string, unknown> = {}) => ({
  firm_id: ID(n), company_name: `Local ${n}`, website: `https://local${n}.fictional/`, city: 'Leeds', postcode: null,
  level: 'HIGH', evidence: ['full name in page title'], verified_at: '2026-12-09', origin_source: 'manual', ...extra,
});
const file = (...firms: unknown[]) => ({ version: 1, firms });
const NOW = '2026-12-09T10:00:00.000Z';

function fakeLinkaro(items: unknown[]) {
  const impl = (async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const offset = Number(url.searchParams.get('offset') ?? 0);
    const limit = Number(url.searchParams.get('limit') ?? 50);
    return new Response(JSON.stringify({ items: items.slice(offset, offset + limit), total: items.length }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return new LinkaroClient({ baseUrl: 'http://127.0.0.1:8787', user: 'u', password: 'p', fetchImpl: impl });
}
const company = (n: number, extra: Record<string, unknown> = {}) => ({
  id: ID(n), name: `Firm ${n} Ltd`, email: `x${n}@firm${n}.co.uk`, website: `https://firm${n}.co.uk`, website_status: 'confirmed', city: 'York', postcode: 'YO1 1AA',
  source_code: 'companies_house', sic_codes: ['43220'], ...extra,
});
const count = (db: ReturnType<typeof openDatabase>, sql: string): number => (db.prepare(sql).get() as { n: number }).n;

test('dry-run writes nothing; apply stores local_verified firms as probable and queues them; second run is idempotent', () => {
  const db = openDatabase(':memory:');
  const dry = importLocalFirms(db, file(local(1), local(2)), { apply: false, nowIso: NOW });
  assert.equal(dry.added.length, 2);
  assert.equal(count(db, 'SELECT count(*) AS n FROM firms'), 0);
  assert.equal(count(db, 'SELECT count(*) AS n FROM audit_queue'), 0);

  const applied = importLocalFirms(db, file(local(1), local(2)), { apply: true, nowIso: NOW });
  assert.equal(applied.added.length, 2);
  const row = db.prepare('SELECT origin, website_status, source_code, local_verified_at, local_evidence FROM firms WHERE firm_id = ?').get(ID(1)) as Record<string, string>;
  assert.equal(row.origin, 'local_verified');
  assert.equal(row.website_status, 'probable', 'never claims a LINKARO status');
  assert.equal(row.source_code, 'manual');
  assert.equal(JSON.parse(row.local_evidence as string).level, 'HIGH');
  assert.equal(count(db, 'SELECT count(*) AS n FROM audit_queue'), 2);

  const again = importLocalFirms(db, file(local(1), local(2)), { apply: true, nowIso: NOW });
  assert.equal(again.added.length, 0);
  assert.equal(again.unchanged, 2);
  assert.equal(count(db, 'SELECT count(*) AS n FROM firms'), 2);
});

test('import rejects invalid files and skips LINKARO firms, duplicate domains and duplicates in the file', () => {
  const db = openDatabase(':memory:');
  upsertFirm(db, { firm_id: ID(9), company_name: 'Real', website: 'https://valdun.fictional', website_status: 'confirmed', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'companies_house' }, NOW);
  assert.throws(() => importLocalFirms(db, { version: 2, firms: [] }, { apply: false, nowIso: NOW }));
  assert.throws(() => importLocalFirms(db, file(local(1, { website: 'javascript:alert(1)' })), { apply: false, nowIso: NOW }));
  assert.throws(() => importLocalFirms(db, file(local(1, { level: 'LOW' })), { apply: false, nowIso: NOW }));
  const report = importLocalFirms(db, file(
    local(9),
    local(2, { website: 'https://www.valdun.fictional/' }),
    local(3), local(3),
    local(4, { website: 'https://www.local3.fictional/' }),
  ), { apply: true, nowIso: NOW });
  const reasons = Object.fromEntries(report.skipped.map((s) => [s.firm_id, s.reason]));
  assert.equal(reasons[ID(9)], 'already_linkaro');
  assert.equal(reasons[ID(2)], 'duplicate_domain');
  assert.equal(report.skipped.filter((s) => s.reason === 'duplicate_in_file').length, 2);
  assert.equal(report.added.length, 1);
  assert.equal(count(db, `SELECT count(*) AS n FROM firms WHERE origin = 'local_verified'`), 1);
});

test('sync never marks local firms as missing, but still marks missing LINKARO firms', async () => {
  const db = openDatabase(':memory:');
  importLocalFirms(db, file(local(50)), { apply: true, nowIso: NOW });
  const at = (iso: string) => ({ now: () => new Date(iso) });
  await syncFromLinkaro(db, fakeLinkaro([company(1), company(2)]), at('2026-12-09T10:05:00.000Z'));
  const first = await syncFromLinkaro(db, fakeLinkaro([company(1)]), at('2026-12-09T11:00:00.000Z'));
  assert.equal(first.missing, 1, 'Firm 2 disappeared from LINKARO');
  assert.equal((db.prepare('SELECT source_missing FROM firms WHERE firm_id = ?').get(ID(2)) as { source_missing: number }).source_missing, 1);
  assert.equal((db.prepare('SELECT source_missing FROM firms WHERE firm_id = ?').get(ID(50)) as { source_missing: number }).source_missing, 0);
  const none = await syncFromLinkaro(db, fakeLinkaro([]), at('2026-12-09T12:00:00.000Z'));
  assert.equal((db.prepare('SELECT source_missing FROM firms WHERE firm_id = ?').get(ID(50)) as { source_missing: number }).source_missing, 0, 'even an empty LINKARO answer does not hide local firms');
  assert.equal(none.promoted, 0);
});

test('when LINKARO starts providing a local firm it is taken over and the audit history stays', async () => {
  const db = openDatabase(':memory:');
  importLocalFirms(db, file(local(7)), { apply: true, nowIso: NOW });
  const facts = extractSignals({ finalUrl: 'https://mirdun.fictional/', redirects: 0, serverTimeS: 0.4, html: '<html><title>Local 7</title></html>', sitemapStatus: 404, sitemapBody: '', robotsTxt: false });
  const auditId = saveAudit(db, { firmId: ID(7), companyName: 'Local 7', website: 'https://mirdun.fictional/', auditDateIso: NOW, status: 'partial', facts, signalsVersion: 1, httpStatus: 200, durationMs: 5, error: null });
  applyScore(db, auditId);
  const summaryRun = await syncFromLinkaro(db, fakeLinkaro([company(7, { website: 'https://mirdun.fictional/', website_status: 'confirmed' })]));
  assert.equal(summaryRun.promoted, 1);
  const row = db.prepare('SELECT origin, website_status, local_verified_at FROM firms WHERE firm_id = ?').get(ID(7)) as Record<string, string>;
  assert.equal(row.origin, 'linkaro');
  assert.equal(row.website_status, 'confirmed');
  assert.ok(row.local_verified_at, 'provenance of the earlier local verification is kept');
  assert.equal(count(db, 'SELECT count(*) AS n FROM audits WHERE firm_id = \'' + ID(7) + '\''), 1);
  assert.equal(removeLocalFirms(db, { all: true }, { apply: true, purge: true }).matched.length, 0, 'a taken-over firm is no longer local, so remove cannot touch it');
});

test('local-remove: dry-run changes nothing, default hides (reversible), purge deletes only local firms and their audits', () => {
  const db = openDatabase(':memory:');
  upsertFirm(db, { firm_id: ID(1), company_name: 'Real', website: 'https://valdun.fictional', website_status: 'confirmed', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'companies_house' }, NOW);
  importLocalFirms(db, file(local(2), local(3)), { apply: true, nowIso: NOW });
  const facts = extractSignals({ finalUrl: 'https://taldun.fictional/', redirects: 0, serverTimeS: 0.4, html: '<html></html>', sitemapStatus: 404, sitemapBody: '', robotsTxt: false });
  applyScore(db, saveAudit(db, { firmId: ID(2), companyName: 'Local 2', website: 'https://taldun.fictional/', auditDateIso: NOW, status: 'partial', facts, signalsVersion: 1, httpStatus: 200, durationMs: 1, error: null }));

  const dry = removeLocalFirms(db, { all: true }, { apply: false, purge: false });
  assert.equal(dry.matched.length, 2);
  assert.equal(count(db, 'SELECT count(*) AS n FROM firms WHERE source_missing = 1'), 0);

  removeLocalFirms(db, { all: true }, { apply: true, purge: false });
  assert.equal(count(db, `SELECT count(*) AS n FROM firms WHERE origin = 'local_verified' AND source_missing = 1`), 2);
  assert.equal(count(db, 'SELECT count(*) AS n FROM audits'), 1, 'audits are kept when only hiding');
  assert.equal(listFirms(db, { sort: 'name', limit: 50, offset: 0 }).total, 1, 'hidden firms leave the dashboard');

  const restored = importLocalFirms(db, file(local(2), local(3)), { apply: true, nowIso: NOW });
  assert.equal(restored.restored, 2);
  assert.equal(listFirms(db, { sort: 'name', limit: 50, offset: 0 }).total, 3);

  const purged = removeLocalFirms(db, { firmId: ID(2) }, { apply: true, purge: true });
  assert.equal(purged.audits_deleted, 1);
  assert.equal(count(db, `SELECT count(*) AS n FROM firms WHERE firm_id = '${ID(2)}'`), 0);
  assert.equal(count(db, `SELECT count(*) AS n FROM firms WHERE firm_id = '${ID(1)}'`), 1, 'LINKARO firms are never touched');
});

test('list filter and summary expose the source', () => {
  const db = openDatabase(':memory:');
  upsertFirm(db, { firm_id: ID(1), company_name: 'Real', website: 'https://valdun.fictional', website_status: 'confirmed', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'companies_house' }, NOW);
  importLocalFirms(db, file(local(2), local(3)), { apply: true, nowIso: NOW });
  const base = { sort: 'name' as const, limit: 50, offset: 0 };
  assert.equal(listFirms(db, { ...base, source: 'local_verified' }).total, 2);
  assert.equal(listFirms(db, { ...base, source: 'linkaro' }).total, 1);
  const items = listFirms(db, base).items as Array<{ source: string }>;
  assert.deepEqual(items.map((i) => i.source).sort(), ['linkaro', 'local_verified', 'local_verified']);
  assert.deepEqual(JSON.parse(JSON.stringify((summary(db) as { firms_by_source: unknown }).firms_by_source)), [{ source: 'linkaro', n: 1 }, { source: 'local_verified', n: 2 }]);
});
