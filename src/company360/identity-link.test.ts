import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { applyScore, saveAudit, upsertFirm } from '../db/repo.js';
import { extractSignals } from '../audit/signals.js';
import { buildCompany360, stableFirmId, type LinkaroSource } from './aggregate.js';
import { linkPromotedCompanies } from './identity-link.js';

const NOW = '2026-12-10T12:00:00.000Z';
const COMPANY = '00000000-0000-4000-8000-000000000777';
const FIRM = stableFirmId('ch:SC900048');
const firm = (id: string, website: string) => ({ firm_id: id, company_name: 'SALON LTD', website, website_status: 'confirmed', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'companies_house' }) as never;
const source = (domain: string): LinkaroSource => ({
  mode: 'full',
  companies: [{ id: COMPANY, name: 'SALON LTD', company_number: 'SC900048', website: `https://${domain}/`, website_status: 'confirmed', source_code: 'manual' }],
  candidates: [],
  leads: [{ id: '7', identity_key: 'ch:SC900048', ch_number: 'SC900048', company_id: COMPANY, display_name: 'SALON LTD', website: 'https://sparros.fictional/', approval_status: 'approved', tidyrow_lead_score: 80, lead_reasons: ['WEAK_WEBSITE'], recommended_service: 'website_rebuild', recommended_package: 'rescue', estimated_price_from: 1495 }],
});

function withAudit() {
  const db = openDatabase(':memory:');
  upsertFirm(db, firm(FIRM, 'https://sparros.fictional/'), NOW);
  const facts = extractSignals({ finalUrl: 'https://sparros.fictional/', redirects: 0, serverTimeS: 0.4, html: '<html><title>A</title></html>', sitemapStatus: 404, sitemapBody: '', robotsTxt: false });
  applyScore(db, saveAudit(db, { firmId: FIRM, companyName: 'SALON LTD', website: 'https://sparros.fictional/', auditDateIso: NOW, status: 'ok', facts, signalsVersion: 1, httpStatus: 200, durationMs: 1, error: null }));
  return db;
}
const firms = (db: ReturnType<typeof openDatabase>) => (db.prepare('SELECT count(*) AS n FROM firms').get() as { n: number }).n;

test('after a domain change the company still resolves to the same Tidyrow firm and its audits', () => {
  const db = withAudit();
  assert.deepEqual(linkPromotedCompanies(db, source('sparros.fictional'), { apply: true, nowIso: NOW }).linked, [{ company_id: COMPANY, firm_id: FIRM }]);
  assert.deepEqual(linkPromotedCompanies(db, source('sparros.fictional'), { apply: true, nowIso: NOW }), { linked: [], refused: [] }, 'idempotent');

  upsertFirm(db, firm(COMPANY, 'https://treyros.fictional/'), NOW); // synchronizacja LINKARO po zmianie domeny
  assert.equal(firms(db), 1, 'no second firm');
  const records = buildCompany360(source('treyros.fictional'), db).records;
  assert.equal(records.length, 1);
  assert.deepEqual(records[0]!.ids.tidyrow_firm_ids, [FIRM]);
  assert.ok(records[0]!.audit, 'historic audit still attached');
  assert.equal((db.prepare('SELECT count(*) AS n FROM audits WHERE firm_id = ?').get(FIRM) as { n: number }).n, 1);
  db.close();
});

test('without the mapping the same domain change creates a second firm (the risk being closed)', () => {
  const db = withAudit();
  upsertFirm(db, firm(COMPANY, 'https://treyros.fictional/'), NOW);
  assert.equal(firms(db), 2);
  db.close();
});

test('different CH number or an already separate firm is left for a human', () => {
  const db = withAudit();
  const wrong = source('sparros.fictional');
  (wrong.companies[0] as { company_number: string }).company_number = 'SC900040';
  assert.equal(linkPromotedCompanies(db, wrong, { apply: true, nowIso: NOW }).refused.length, 1);
  upsertFirm(db, firm(COMPANY, 'https://vornval.fictional/'), NOW);
  const report = linkPromotedCompanies(db, source('sparros.fictional'), { apply: true, nowIso: NOW });
  assert.deepEqual([report.linked.length, report.refused.length], [0, 1]);
  db.close();
});
