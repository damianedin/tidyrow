import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from './db.js';
import { addFirmAlias, upsertFirm } from './repo.js';
import { importLocalFirms } from './local-source.js';
import { priceLatestAudits } from '../pricing/proposals.js';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-10T10:00:00.000Z';
const count = (db: ReturnType<typeof openDatabase>, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
const linkaroFirm = (id: string, website: string) => ({
  firm_id: id, company_name: 'taltal Ltd', website, website_status: 'confirmed' as const, city: null, postcode: null, sic_codes: [], sector: null, source_code: 'companies_house',
});

function withLocal() {
  const db = openDatabase(':memory:');
  importLocalFirms(db, { version: 1, firms: [{ firm_id: ID(1), company_name: 'taltal Ltd', website: 'https://taltal.fictional/', city: null, postcode: null, level: 'HIGH', evidence: [], verified_at: '2026-12-09', origin_source: 'manual' }] }, { apply: true, nowIso: NOW });
  return db;
}

test('a promoted company with the same domain as a local entry is held, not added as a second firm', () => {
  const db = withLocal();
  assert.equal(upsertFirm(db, linkaroFirm(ID(2), 'https://www.taltal.fictional'), NOW), 'held_duplicate');
  assert.equal(count(db, 'SELECT count(*) AS n FROM firms'), 1);
  assert.equal(upsertFirm(db, linkaroFirm(ID(3), 'https://vornval.fictional'), NOW), 'added');
});

test('alias is a dry-run by default; applied alias routes the sync to the existing entry and keeps history', () => {
  const db = withLocal();
  const dry = addFirmAlias(db, ID(2), ID(1), { apply: false, createdBy: 'owner', nowIso: NOW });
  assert.equal(dry.ok, true);
  assert.equal(count(db, 'SELECT count(*) AS n FROM firm_aliases'), 0);
  addFirmAlias(db, ID(2), ID(1), { apply: true, createdBy: 'owner', reason: 'kandydat promowany', nowIso: NOW });
  assert.equal(upsertFirm(db, linkaroFirm(ID(2), 'https://taltal.fictional/'), NOW), 'promoted');
  const row = db.prepare('SELECT firm_id, origin FROM firms').all() as Array<{ firm_id: string; origin: string }>;
  assert.deepEqual(row.map((r) => ({ ...r })), [{ firm_id: ID(1), origin: 'linkaro' }]);
});

test('alias refuses an existing separate firm, an unknown target and a conflicting alias', () => {
  const db = withLocal();
  upsertFirm(db, linkaroFirm(ID(3), 'https://vornval.fictional'), NOW);
  assert.equal(addFirmAlias(db, ID(3), ID(1), { apply: true, createdBy: 'owner', nowIso: NOW }).ok, false);
  assert.equal(addFirmAlias(db, ID(4), ID(9), { apply: true, createdBy: 'owner', nowIso: NOW }).ok, false);
  addFirmAlias(db, ID(4), ID(1), { apply: true, createdBy: 'owner', nowIso: NOW });
  assert.equal(addFirmAlias(db, ID(4), ID(3), { apply: true, createdBy: 'owner', nowIso: NOW }).ok, false);
});

test('pricing proposals read latest audits only and change nothing', () => {
  const db = withLocal();
  const before = count(db, 'SELECT count(*) AS n FROM audits');
  const summary = priceLatestAudits(db);
  assert.equal(summary.total, 0);
  assert.equal(count(db, 'SELECT count(*) AS n FROM audits'), before);
});
