import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { addFirmAlias, applyScore, saveAudit, upsertFirm } from '../db/repo.js';
import { extractSignals } from '../audit/signals.js';
import { buildCompany360, stableFirmId, type LinkaroSource } from './aggregate.js';

const NOW = '2026-12-10T12:00:00.000Z';
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const firm = (id: string, website: string) => ({ firm_id: id, company_name: `Firm ${id.slice(-2)}`, website, website_status: 'confirmed', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'companies_house' }) as never;

test('Company 360: one record per business across LINKARO + Tidyrow (CH, ids, alias, lead firm_id, domain); conflicts not merged; no outreach', () => {
  const db = openDatabase(':memory:');
  upsertFirm(db, firm(ID(1), 'https://kelros.fictional/'), NOW);
  upsertFirm(db, firm(ID(9), 'https://kelbren.fictional/'), NOW);
  const leadFirm = stableFirmId('ch:SC900041');
  upsertFirm(db, firm(leadFirm, 'https://zanros.fictional/'), NOW);
  const facts = extractSignals({ finalUrl: 'https://kelros.fictional/', redirects: 0, serverTimeS: 0.4, html: '<html><title>A</title></html>', sitemapStatus: 404, sitemapBody: '', robotsTxt: false });
  applyScore(db, saveAudit(db, { firmId: ID(1), companyName: 'kelros', website: 'https://kelros.fictional/', auditDateIso: NOW, status: 'ok', facts, signalsVersion: 1, httpStatus: 200, durationMs: 1, error: null }));
  addFirmAlias(db, ID(8), ID(9), { apply: true, createdBy: 'test', nowIso: NOW });

  const lead = (id: string, extra: Record<string, unknown>) => ({ id, identity_key: `k${id}`, display_name: `Lead ${id}`, ch_number: null, website: null, tidyrow_lead_score: 45, lead_reasons: ['WEBSITE_NOT_FOUND'], recommended_service: 'new_website', recommended_package: 'rescue', estimated_price_from: 1495, approval_status: 'pending', sources: ['companies_house'], ...extra });
  const source: LinkaroSource = {
    mode: 'full',
    companies: [
      { id: ID(1), name: 'KELROS LTD', company_number: 'SC900039', website: 'https://www.kelros.fictional', website_status: 'confirmed', email: 'user92@kelros.fictional', source_code: 'companies_house' },
      { id: ID(8), name: 'BETA LTD', company_number: '123', website: null, source_code: 'manual' },
      { id: ID(5), name: 'DELTA ONE LTD', company_number: 'SC900042', website: 'https://rostal.fictional/', source_code: 'manual' },
      { id: ID(6), name: 'DELTA TWO LTD', company_number: 'SC900043', website: 'https://rostal.fictional/x', source_code: 'manual' },
      // Regresja: companies.domain to domena e-maila – dwie firmy z adresem hotmail nie są konfliktem ani duplikatem.
      { id: ID(11), name: 'MAIL ONE', company_number: 'SC900044', website: null, domain: 'hotmail.co.uk', source_code: 'manual' },
      { id: ID(12), name: 'MAIL TWO', company_number: 'SC900045', website: null, domain: 'hotmail.co.uk', source_code: 'manual' },
    ],
    candidates: [{ id: ID(21), name: 'KELROS LIMITED', company_number: 'sc900039', status: 'promoted', promoted_company_id: ID(1), source_code: 'companies_house' }],
    leads: [
      lead('1', { ch_number: 'SC900039', website: 'https://kelros.fictional/', lead_reasons: ['WEAK_WEBSITE'], tidyrow_lead_score: 80, approval_status: 'approved' }),
      lead('2', {}),
      lead('3', { identity_key: 'ch:SC900041', ch_number: 'SC900041', website: 'https://zanros.fictional/', approval_status: 'approved', lead_reasons: ['WEAK_WEBSITE'] }),
    ],
  };
  const report = buildCompany360(source, db);
  const byName = (name: string) => report.records.filter((record) => record.name.legal === name);

  const alpha = byName('KELROS LTD');
  assert.equal(alpha.length, 1, 'company + candidate + lead + Tidyrow firm = one profile');
  assert.deepEqual([alpha[0]!.ids.candidate_ids, alpha[0]!.ids.lead_ids, alpha[0]!.ids.tidyrow_firm_ids], [[ID(21)], ['1'], [ID(1)]]);
  assert.ok(alpha[0]!.audit && alpha[0]!.pricing?.price_from && alpha[0]!.flags.includes('AUDIT_COMPLETED'));
  assert.ok(alpha[0]!.flags.includes('OFFER_READY'), 'approved lead + priced audit = offer ready');
  assert.ok(byName('BETA LTD')[0]!.flags.every((flag) => flag !== 'OFFER_READY'), 'no HUMAN_APPROVAL → never OFFER_READY');
  assert.equal(byName('BETA LTD')[0]!.ids.tidyrow_firm_ids[0], ID(9), 'alias links LINKARO company to the Tidyrow firm');
  assert.equal(byName('Lead 3').length, 1);
  assert.deepEqual(byName('Lead 3')[0]!.ids.tidyrow_firm_ids, [leadFirm], 'imported lead joins its Tidyrow firm (stableFirmId)');
  const pending = byName('Lead 2')[0]!;
  assert.ok(pending.flags.includes('HUMAN_APPROVAL_PENDING') && pending.flags.includes('WEBSITE_NOT_FOUND') && !pending.offer, 'pending lead: no offer');
  assert.equal(byName('DELTA ONE LTD').length + byName('DELTA TWO LTD').length, 2, 'shared domain with different CH is not merged');
  assert.ok(byName('DELTA ONE LTD')[0]!.flags.includes('CONFLICT'));
  assert.ok(!byName('MAIL ONE')[0]!.flags.includes('CONFLICT') && !byName('MAIL TWO')[0]!.flags.includes('CONFLICT'));
  assert.equal(report.records.length, 8);
  assert.ok(report.records.every((record) => record.pipeline.outreach === 'not_started'));
  db.close();
});

test('Company 360 recovery: failed audit, awaiting handoff and re-audit due are visible (not shown as "queued")', () => {
  const db = openDatabase(':memory:');
  const failedFirm = stableFirmId('ch:SC900046');
  upsertFirm(db, firm(failedFirm, 'https://oberros.fictional/'), NOW);
  db.prepare(`INSERT INTO audit_queue (firm_id, state, attempts, next_at, last_error, enqueued_at) VALUES (?, 'failed', 3, ?, 'timeout', ?)
              ON CONFLICT (firm_id) DO UPDATE SET state = 'failed', attempts = 3, last_error = 'timeout'`).run(failedFirm, NOW, NOW);
  const lead = (id: string, extra: Record<string, unknown>) => ({ id, identity_key: `k${id}`, display_name: `Lead ${id}`, ch_number: null, website: null, tidyrow_lead_score: 60, lead_reasons: ['WEAK_WEBSITE'], recommended_service: 'website_rebuild', recommended_package: 'rescue', estimated_price_from: 1495, approval_status: 'approved', sources: ['companies_house'], ...extra });
  const source: LinkaroSource = { mode: 'full', companies: [], candidates: [], leads: [
    lead('31', { identity_key: 'ch:SC900046', ch_number: 'SC900046', website: 'https://oberros.fictional/' }),
    lead('32', { identity_key: 'ch:SC900047', ch_number: 'SC900047', website: 'https://quilros.fictional/' }),
  ] };
  const report = buildCompany360(source, db);
  const failed = report.records.find((r) => r.ids.ch_number === 'SC900046')!;
  assert.match(failed.pipeline.audit, /^failed after 3/);
  assert.ok(failed.flags.includes('AUDIT_NEEDS_ATTENTION'));
  const waiting = report.records.find((r) => r.ids.ch_number === 'SC900047')!;
  assert.equal(waiting.pipeline.audit, 'awaiting handoff');
  assert.ok(waiting.flags.includes('AWAITING_HANDOFF'));
  assert.equal(report.totals.AWAITING_HANDOFF, 1);
});
