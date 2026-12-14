import { currentVersions } from './legal.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { applyScore, saveAudit, upsertFirm } from '../db/repo.js';
import { extractSignals, SIGNALS_VERSION } from '../audit/signals.js';
import { applyContractAction, ContractActionError, contractView, sowVersions } from './contract-store.js';
import { buildScopeBaseline, ContractError, renderContract, reviewNeed, type AgreedScopeInput } from './contract.js';
import { TEMPLATES } from './template.js';
import { assertNoCredentials, OnboardingError } from './onboarding.js';

const html = '<html><head><title>T</title></head><body>hello</body></html>';

function fixture() {
  const db = openDatabase(':memory:');
  upsertFirm(db, { firm_id: 'f1', company_name: 'kelcor Ltd', website: 'https://revive.example', website_status: 'confirmed', city: 'Glasgow', postcode: null, sic_codes: [], sector: null, source_code: 'manual' }, '2026-12-01T00:00:00.000Z');
  const facts = extractSignals({ finalUrl: 'https://revive.example/', redirects: 0, serverTimeS: 0.4, html, sitemapStatus: 404, sitemapBody: '', robotsTxt: false });
  const auditId = saveAudit(db, { firmId: 'f1', companyName: 'kelcor Ltd', website: 'https://revive.example', auditDateIso: '2026-12-02T10:00:00.000Z', status: 'ok', facts, signalsVersion: SIGNALS_VERSION, httpStatus: 200, durationMs: 5, error: null });
  applyScore(db, auditId);
  const record = {
    key: 'lead:7', name: { legal: 'kelcor Ltd', trading: null }, ids: { ch_number: 'SC900053', tidyrow_firm_ids: ['f1'] },
    contact: { website: 'https://revive.example/', location: 'Glasgow' },
    post_audit: { state: 'final', audit: { audit_id: auditId }, package: 'rebuild', price_from: 995 },
    pricing: { final: true, work_items: [{ area: 'speed', label: 'Speed & mobile', current: 20, cost_gbp: 400 }, { area: 'tracking', label: 'Tracking', current: 10, cost_gbp: 150 }, { area: 'seo', label: 'SEO & Google', current: 30, cost_gbp: 300 }] },
  } as never;
  const messages = { messages: [{ kind: 'proposal', status: 'APPROVED', decided_by: 'Oskar', source_hash: 'p1' }] } as never;
  const act = (action: string, body: Record<string, unknown> = {}) => applyContractAction(db, record, 'f1', messages, action as never, { by: 'Oskar', ...body } as never);
  const code = (fn: () => unknown) => { try { fn(); return null; } catch (error) { return error instanceof ContractActionError || error instanceof ContractError || error instanceof OnboardingError ? error.code : String(error); } };
  const scope = { areas: ['speed', 'tracking'], price_gbp: 995, payment_terms: '50% deposit on signing; 50% on completion.', weeks: 2, client_confirmation: 'Email from client, 12 Dec 2026' };
  return { db, record, messages, act, code, scope, auditId };
}

test('1. contract cannot contain scope the client did not accept', () => {
  const input: AgreedScopeInput = {
    company: { name: 'kelcor Ltd', ch_number: null, website: null, location: null },
    accepted_proposal: { status: 'APPROVED', decided_by: 'Oskar', source_hash: 'p1' },
    audit: { audit_id: 1, status: 'ok', score: 41, grade: 'D', date: '2026-12-02T10:00:00Z', scores: { speed: 2, tracking: 1, seo: 3 }, scoring_version: 3, signals_version: 3 },
    package: { id: 'rebuild', name: 'Rebuild', price_from_gbp: 995 },
    audit_work_items: [{ area: 'speed', label: 'Speed', cost_gbp: 400 }, { area: 'tracking', label: 'Tracking', cost_gbp: 150 }, { area: 'seo', label: 'SEO', cost_gbp: 300 }],
    agreement: { areas: ['speed', 'tracking'], price_gbp: 995, payment_terms: '50% deposit on signing; 50% on completion.', weeks: 2, by: 'Oskar', at: '2026-12-12T10:00:00Z', client_confirmation: 'Email 12 Dec' },
  };
  const sow = buildScopeBaseline(input);
  assert.deepEqual(sow.included.map((item) => item.area), ['speed', 'tracking']);
  const text = renderContract(sow);
  const included = text.slice(text.indexOf('INCLUDED IN SCOPE'), text.indexOf('NOT INCLUDED'));
  assert.doesNotMatch(included, /SEO/, 'unaccepted audit item is not in the included scope');
  assert.match(text.slice(text.indexOf('FUTURE RECOMMENDATIONS')), /SEO/, 'it is only a future recommendation');
  assert.match(text, /DRAFT — REQUIRES HUMAN AND LEGAL REVIEW/);
  assert.match(text, /law of Scotland/);
  const code = (fn: () => unknown) => { try { fn(); return null; } catch (error) { return error instanceof ContractError ? error.code : 'OTHER'; } };
  assert.equal(code(() => buildScopeBaseline({ ...input, agreement: { ...input.agreement, areas: ['newsletter'] } })), 'NOT_READY', 'scope outside audit/proposal needs a new quote');
  assert.equal(code(() => buildScopeBaseline({ ...input, agreement: { ...input.agreement, client_confirmation: '' } })), 'VALIDATION', 'no accepted scope without client confirmation');
});

test('2. accepted SOW cannot be silently overwritten; 3. change order requires a human decision', () => {
  const { db, act, code, scope } = fixture();
  act('client_interested');
  act('accept_scope', scope);
  assert.equal(code(() => act('accept_scope', { ...scope, areas: ['seo'] })), 'BAD_STATE', 'baseline cannot be re-accepted');
  assert.throws(() => db.exec("UPDATE sow_versions SET sow = '{}'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM sow_versions'), /append-only/);

  act('change_request', { summary: 'Add a booking page', add_items: [{ label: 'Booking page', deliverable: 'One booking page linked from the menu.' }], price_delta_gbp: 150, weeks_delta: 1 });
  assert.equal(sowVersions(db, 'f1').length, 1, 'a request alone does not change the SOW');
  const id = (db.prepare("SELECT id FROM change_events WHERE kind = 'request'").get() as { id: number }).id;
  assert.equal(code(() => act('change_decision', { request_id: id })), 'HUMAN_REQUIRED', 'no implicit approval');
  assert.equal(code(() => act('change_decision', { request_id: id, approve: true })), 'VALIDATION', 'client written confirmation required');
  act('change_decision', { request_id: id, approve: true, client_confirmation: 'Email 14 Dec 2026' });
  const versions = sowVersions(db, 'f1');
  assert.deepEqual(versions.map((row) => [row.version, row.sow.price_gbp]), [[1, 995], [2, 1145]], 'v1 intact, change order = v2');
  assert.equal(versions[0]!.sow.included.length, 2);
});

const approveTemplate = (act: (action: string, body?: Record<string, unknown>) => unknown, document: 'contract' | 'commitment' = 'contract') => {
  const version = currentVersions()[document];
  act('legal_result', { document, version, solicitor: 'Test Solicitors LLP', review_date: '2026-12-01', result: 'APPROVED' });
  act('legal_approve', { document, version });
};

test('wzór DRAFT blokuje umowę; 5. no WORK start without access/backup/scope gates; 4. no plaintext credentials', () => {
  process.env.TIDYROW_CONTRACT_PARTY = 'Tidyrow Systems, Test Address';
  const { db, record, messages, act, code, scope } = fixture();
  act('client_interested');
  act('accept_scope', scope);
  act('draft');
  assert.equal(code(() => act('approve_for_client')), 'LEGAL_REVIEW_REQUIRED', 'wzór DRAFT');
  assert.match(contractView(db, record, 'f1', messages).contract_text!, /DRAFT — REQUIRES HUMAN AND LEGAL REVIEW/);
  act('legal_result', { document: 'contract', version: currentVersions().contract, solicitor: 'Test Solicitors LLP', review_date: '2026-12-01', result: 'APPROVED' });
  assert.equal(code(() => act('approve_for_client')), 'LEGAL_REVIEW_REQUIRED', 'sama opinia bez zgody Oskara to nie ACTIVE');
  act('legal_approve', { document: 'contract', version: currentVersions().contract });
  act('approve_for_client');
  act('client_accepted', { client_confirmation: 'Signed PDF 15 Dec' });

  assert.equal(code(() => act('work_started')), 'GATES', 'no work before deposit/access/backup');
  assert.equal(contractView(db, record, 'f1', messages).onboarding.state, 'DEPOSIT_DUE');
  assert.equal(code(() => act('final_paid')), 'GATES', 'final payment only after the approved report');
  act('deposit_paid');
  for (const item of ['website', 'hosting', 'repository', 'dns']) act('access', { item, status: item === 'website' ? 'granted' : 'not_required' });
  act('access', { item: 'analytics', status: 'granted' });
  assert.equal(contractView(db, record, 'f1', messages).onboarding.state, 'ACCESS_READY');
  assert.equal(code(() => act('work_started')), 'GATES', 'backup still missing');
  assert.equal(code(() => act('access', { item: 'backup', status: 'not_required' })), 'VALIDATION', 'backup cannot be skipped');
  act('access', { item: 'backup', status: 'confirmed' });
  assert.equal(code(() => act('work_started')), 'GATES', 'scope not confirmed');
  act('access', { item: 'scope', status: 'confirmed' });
  assert.equal(contractView(db, record, 'f1', messages).onboarding.state, 'PROJECT_READY');
  act('work_started');
  assert.equal(contractView(db, record, 'f1', messages).project.state, 'WORK_IN_PROGRESS');

  for (const note of ['password: PLACEHOLDER_PASSWORD', 'hasło do panelu: abc', 'https://admin:placeholder@revive.example/wp-admin', 'token PLACEHOLDER_TOKEN', 'login: admin']) {
    assert.equal(code(() => assertNoCredentials(note)), 'CREDENTIALS_FORBIDDEN', note.slice(0, 12));
  }
  assert.equal(code(() => act('access', { item: 'website', status: 'revoked', note: 'pwd = qwerty123' })), 'CREDENTIALS_FORBIDDEN');
  assert.equal(code(() => assertNoCredentials('Client created a separate admin user for Tidyrow')), null);
});

test('ACTIVE wzór: standardowa umowa bez solicitora, z template_version; commitment tylko zatwierdzony; SOW niezmienny', () => {
  process.env.TIDYROW_CONTRACT_PARTY = 'Tidyrow Systems, Test Address';
  const { db, record, messages, act, scope } = fixture();
  act('legal_result', { document: 'contract', version: currentVersions().contract, solicitor: 'Test Solicitors LLP', review_date: '2026-12-01', result: 'APPROVED' });
  act('legal_approve', { document: 'contract', version: currentVersions().contract });
  act('client_interested');
  act('accept_scope', scope);
  act('draft');
  const view = contractView(db, record, 'f1', messages);
  assert.equal(view.contract.review, 'NONE');
  assert.equal(view.facts.draft!.template_version, 'TIDYROW_SIMPLE_SERVICE_AGREEMENT_v1');
  assert.deepEqual(view.contract.placeholders, []);
  assert.match(view.contract_text!, /approved standard template/);
  assert.doesNotMatch(view.contract_text!, /IMPROVEMENT COMMITMENT|DRAFT —/, 'niezatwierdzony commitment nie trafia do umowy');
  assert.match(view.contract_text!, /NOT INCLUDED/);
  act('approve_for_client');
  assert.equal(contractView(db, record, 'f1', messages).state, 'CONTRACT_APPROVED_FOR_CLIENT');
  assert.throws(() => db.exec("UPDATE sow_versions SET sow = '{}'"), /append-only/);
});

test('NON_STANDARD: blokada do czasu osobnej opinii dla tej umowy; duży projekt to tylko zalecenie', () => {
  process.env.TIDYROW_CONTRACT_PARTY = 'Tidyrow Systems, Test Address';
  const { db, record, messages, act, code, scope } = fixture();
  act('legal_result', { document: 'contract', version: currentVersions().contract, solicitor: 'Test Solicitors LLP', review_date: '2026-12-01', result: 'APPROVED' });
  act('legal_approve', { document: 'contract', version: currentVersions().contract });
  act('client_interested');
  act('accept_scope', { ...scope, notes: 'Tidyrow guarantees first page ranking.' });
  act('draft', { non_standard: ['large_project'] });
  const view = contractView(db, record, 'f1', messages);
  assert.equal(view.contract.review, 'REQUIRED');
  assert.ok(view.contract.non_standard.some((item) => item.id === 'warranty'), 'wykryte z treści');
  assert.equal(code(() => act('approve_for_client')), 'LEGAL_REVIEW_REQUIRED');
  act('individual_review', { solicitor: 'Test Solicitors LLP', review_date: '2026-12-02', result: 'APPROVED' });
  act('approve_for_client');
  assert.equal(reviewNeed(['large_project']), 'RECOMMENDED');
});

test('umowa zostaje przy wersji wzoru, na której powstała', () => {
  const { db, act, scope } = fixture();
  act('client_interested');
  act('accept_scope', scope);
  const sow = sowVersions(db, 'f1')[0]!.sow;
  assert.equal(sow.template.version, 'v1');
  const old = renderContract({ ...sow, template: { id: TEMPLATES[1]!.id, hash: TEMPLATES[1]!.hash, version: TEMPLATES[1]!.version } });
  assert.match(old, /WEBSITE DEVELOPMENT AGREEMENT/);
  assert.match(renderContract(sow), /SIMPLE SERVICE AGREEMENT/);
});
