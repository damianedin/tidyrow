import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { buildCompany360, type LinkaroSource } from './aggregate.js';
import { applyMessageAction, messagesFor } from './message-store.js';

const NOW = '2026-12-10T12:00:00.000Z';
const LATER = '2026-12-11T12:00:00.000Z';
const COMPANY = '00000000-0000-4000-8000-000000000101';
const CONFIG = { claimUrl: null, senderName: 'Oskar' };
const lead = { id: '6', identity_key: 'ch:SC900051', display_name: 'MIRDUN LTD', ch_number: 'SC900051', website: null, tidyrow_lead_score: 60, lead_reasons: ['WEBSITE_NOT_FOUND'], recommended_service: 'new_website', recommended_package: 'starter', estimated_price_from: 495, approval_status: 'approved' };
const before: LinkaroSource = { mode: 'full', companies: [], candidates: [], leads: [lead] };
const after: LinkaroSource = {
  mode: 'full',
  companies: [{ id: COMPANY, name: 'MIRDUN LTD', company_number: 'SC900051', website: null, email: null, source_code: 'manual' }],
  candidates: [],
  leads: [{ ...lead, company_id: COMPANY }],
};

/** Ręcznie wpisany telefon z dowodem, zapisany jeszcze pod kluczem leada. */
function addPhone(db: ReturnType<typeof openDatabase>): void {
  const insert = db.prepare("INSERT INTO company_edits (record_key, anchors, field, old_value, new_value, note, source, edited_by, edited_at) VALUES ('lead:6', '[\"lead:6\"]', ?, NULL, '0131 000 0000', 'test: wizytówka', 'manual', 'Oskar', ?)");
  insert.run('phone', NOW);
  insert.run('phone_verified', NOW);
}

test('promotion keeps the rejected proposal: next action, decision and no overwrite', () => {
  const db = openDatabase(':memory:');
  addPhone(db);
  const first = buildCompany360(before, db).records[0]!;
  assert.equal(first.key, 'lead:6');
  applyMessageAction(db, messagesFor(db, first, null, CONFIG), 'website_build', { action: 'reject', decided_by: 'Oskar' }, NOW);
  assert.equal(buildCompany360(before, db).records[0]!.next_action.code, 'PROPOSAL_REJECTED');

  const promoted = buildCompany360(after, db);
  assert.equal(promoted.records.length, 1);
  const record = promoted.records[0]!;
  assert.equal(record.key, `company:${COMPANY}`);
  assert.equal(record.next_action.code, 'PROPOSAL_REJECTED');
  assert.equal(record.contact_readiness?.readiness, 'CONTACT_READY', 'manual verified phone survives promotion');
  const view = messagesFor(db, record, null, CONFIG);
  const build = view.messages.find((item) => item.kind === 'website_build')!;
  assert.deepEqual([build.status, build.decided_by, build.decided_at], ['REJECTED', 'Oskar', NOW]);
  assert.throws(() => applyMessageAction(db, view, 'website_build', { action: 'approve', decided_by: 'Oskar' }, LATER), /never overwritten/);
  assert.equal((db.prepare('SELECT count(*) AS n FROM message_drafts').get() as { n: number }).n, 1, 'history is read, not rewritten');
  db.close();
});

test('a decision made under an earlier key wins over a newer undecided draft under the current key', () => {
  const db = openDatabase(':memory:');
  addPhone(db);
  const insert = db.prepare('INSERT INTO message_drafts (company_key, kind, status, edited, source_hash, decided_by, decided_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?, ?)');
  insert.run('lead:6', 'website_build', 'REJECTED', 'h', 'Oskar', NOW, NOW);
  insert.run(`company:${COMPANY}`, 'website_build', 'READY_FOR_HUMAN_REVIEW', 'h', null, null, LATER);
  const record = buildCompany360(after, db).records[0]!;
  assert.equal(record.next_action.code, 'PROPOSAL_REJECTED');
  assert.equal(messagesFor(db, record, null, CONFIG).messages.find((item) => item.kind === 'website_build')!.status, 'REJECTED');
  db.close();
});

test('lead -> company keeps approved state, preferred contact, manual edit history and interest events', () => {
  const db = openDatabase(':memory:');
  addPhone(db);
  const contentHash = messagesFor(db, buildCompany360(before, db).records[0]!, null, CONFIG).messages.find((item) => item.kind === 'website_build')!.source_hash;
  db.prepare("INSERT INTO message_drafts (company_key, kind, status, edited, source_hash, decided_by, decided_at, updated_at) VALUES ('lead:6', 'website_build', 'APPROVED', 0, ?, 'Oskar', ?, ?)").run(contentHash, NOW, NOW);
  db.prepare("INSERT INTO intent_signals (source, text, observed_at, intent_score, intent_level, reasons, company_key, suggested_response, status, created_by, created_at, scorer_version) VALUES ('manual', 'we need a website', ?, 90, 'HIGH', '[]', 'lead:6', '', 'NEW', 'Oskar', ?, 1)").run(NOW, NOW);
  const snapshot = (source: LinkaroSource) => {
    const record = buildCompany360(source, db).records[0]!;
    const view = messagesFor(db, record, null, CONFIG);
    const build = view.messages.find((item) => item.kind === 'website_build')!;
    return {
      next: record.next_action.code,
      readiness: record.contact_readiness?.readiness,
      preferred: record.contact_readiness?.preferred?.method,
      history: record.manual?.history.map((entry) => [entry.field, entry.new_value, entry.by, entry.at]),
      decision: [build.status, build.decided_by, build.decided_at],
      approach: build.approach,
    };
  };
  const earlier = snapshot(before);
  assert.deepEqual([earlier.readiness, earlier.preferred, earlier.decision[0]], ['CONTACT_READY', 'PHONE', 'APPROVED']);
  assert.ok(earlier.history && earlier.history.length === 2);
  assert.deepEqual(snapshot(after), earlier);
  db.close();
});

test('a manual edit copied to LINKARO by promotion appears once in history; a later change is kept', () => {
  const db = openDatabase(':memory:');
  addPhone(db);
  const edit = (value: string, at: string) => ({ company_id: COMPANY, field: 'phone', kind: 'edit', old_value: null, new_value: value, evidence: 'test: wizytówka', changed_by: 'Oskar', changed_at: at });
  const promoted = (...edits: unknown[]) => buildCompany360({ ...after, companies: [{ ...(after.companies[0] as object), phone: (edits.at(-1) as { new_value: string }).new_value }], manual_edits: edits } as LinkaroSource, db).records[0]!;
  const copied = promoted(edit('0131 000 0000', NOW));
  assert.equal(copied.manual!.history.length, 2);
  assert.ok(copied.manual!.fields.phone!.verified);
  const changed = promoted(edit('0131 000 0000', NOW), edit('0131 999 9999', LATER));
  assert.deepEqual([changed.manual!.fields.phone!.value, changed.manual!.history.length], ['0131 999 9999', 4]);
  db.close();
});

test('linking a LINKARO company keeps the original discovery date and a known website status', async () => {
  const { upsertFirm } = await import('../db/repo.js');
  const { stableFirmId } = await import('./aggregate.js');
  const db = openDatabase(':memory:');
  upsertFirm(db, { firm_id: stableFirmId('ch:SC900051'), company_name: 'MIRDUN LTD', website: 'https://mirdun.fictional/', website_status: 'probable', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'companies_house' } as never, NOW);
  const site = { ...lead, website: 'https://mirdun.fictional/', assessed_at: NOW };
  const found = (source: LinkaroSource) => {
    const record = buildCompany360(source, db).records[0]!;
    return { at: record.timeline.find((entry) => entry.stage === 'DISCOVERED')!.at, status: record.contact.website_status };
  };
  const earlier = found({ ...before, leads: [site] });
  assert.deepEqual(earlier, { at: NOW, status: 'probable' });
  assert.deepEqual(found({ ...after, leads: [{ ...site, company_id: COMPANY }], companies: [{ ...(after.companies[0] as object), website: 'https://mirdun.fictional/', website_status: 'unknown', created_at: LATER }] }), earlier);
  db.close();
});

test('promotion of a lead without a website keeps WEBSITE_NOT_FOUND', () => {
  const db = openDatabase(':memory:');
  const lead6 = { ...lead };
  const status = (source: LinkaroSource) => buildCompany360(source, db).records[0]!.contact.website_status;
  assert.equal(status({ ...before, leads: [lead6] }), 'WEBSITE_NOT_FOUND');
  assert.equal(status({ ...after, companies: [{ ...(after.companies[0] as object), website: null, website_status: 'unknown' }], leads: [{ ...lead6, company_id: COMPANY }] }), 'WEBSITE_NOT_FOUND');
  db.close();
});
