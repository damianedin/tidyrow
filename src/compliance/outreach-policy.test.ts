import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { recordHold } from '../company360/holds.js';
import type { Company360 } from '../company360/aggregate.js';
import { classifySubscriber, provenanceOf, currentPolicy, documentHash, eligibility, policyDocument, PolicyError, recordApproval, recordCompliance, recordSubscriber, typeFromNumber, withdrawApproval } from './outreach-policy.js';

const record = (ch: string | null, email: string | null): Company360 => ({
  key: 'lead:1', ids: { ch_number: ch, linkaro_company_ids: [], candidate_ids: [], lead_ids: ['1'], tidyrow_firm_ids: [], aliases: [] },
  flags: [], data_target: null, manual: null, discovery: { sources: ['brave'], evidence: [], confidence: null, last_checked: null },
  contact: { email, facebook: null, instagram: null, contact_form: null, website: 'https://talbren.fictional' },
}) as unknown as Company360;
const input = () => ({ reviewer: 'A Reviewer', role: 'solicitor', reviewed_at: '2026-01-02', reference: 'REF-1', includes_linkaro: false, document_hash: documentHash(policyDocument()) });

test('the policy ships ready for review and only a complete external review can approve it', () => {
  const db = openDatabase(':memory:');
  assert.equal(currentPolicy(db).status, 'READY_FOR_REVIEW');
  for (const bad of [{ reviewer: '' }, { role: '' }, { reference: '' }, { reviewed_at: '2999-01-01' }, { document_hash: 'x' }]) {
    assert.throws(() => recordApproval(db, { ...input(), ...bad }, 'Oskar'), PolicyError);
  }
  assert.equal(recordApproval(db, input(), 'Oskar').status, 'APPROVED');
  assert.equal(currentPolicy(db, `${policyDocument()}\nchanged`).status, 'READY_FOR_REVIEW', 'a changed document needs a new review');
  assert.equal(withdrawApproval(db, 'Oskar').status, 'SUPERSEDED');
});

test('subscriber type is never guessed', () => {
  assert.equal(typeFromNumber('SC900052'), 'CORPORATE');
  assert.equal(typeFromNumber('OC900001'), 'CORPORATE');
  assert.equal(typeFromNumber('LP900013'), 'INDIVIDUAL_OR_OTHER');
  assert.equal(typeFromNumber('ZZ012345'), 'UNKNOWN');
  const db = openDatabase(':memory:');
  assert.equal(classifySubscriber(db, record(null, 'info@talbren.fictional')).type, 'UNKNOWN');
  recordSubscriber(db, 'lead:1', 'INDIVIDUAL_OR_OTHER', 'owner said sole trader', 'Oskar');
  assert.equal(classifySubscriber(db, record(null, null)).type, 'INDIVIDUAL_OR_OTHER');
});

test('eligibility: suppression first, sole traders no send, nothing without an approved policy', () => {
  const db = openDatabase(':memory:');
  assert.equal(eligibility(db, record('12345678', 'info@talbren.fictional'), currentPolicy(db)).result, 'POLICY_NOT_APPROVED');
  const approved = recordApproval(db, input(), 'Oskar');
  assert.equal(eligibility(db, record('12345678', 'info@talbren.fictional'), approved).result, 'ELIGIBLE_UNDER_POLICY');
  assert.equal(eligibility(db, record('12345678', 'user100@gmail.com'), approved).result, 'COMPLIANCE_REVIEW_REQUIRED');
  assert.equal(eligibility(db, record(null, 'info@talbren.fictional'), approved).result, 'COMPLIANCE_REVIEW_REQUIRED');
  assert.equal(eligibility(db, record('LP900013', 'info@talbren.fictional'), approved).result, 'NO_SEND');
  recordHold(db, 'lead:1', 'DO_NOT_CONTACT', 'Oskar', new Date());
  const blocked = eligibility(db, record('12345678', 'info@talbren.fictional'), approved);
  assert.equal(blocked.result, 'SUPPRESSED');
  recordCompliance(db, 'lead:1', blocked, new Date());
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM outreach_compliance_log').get()), /info@acme/);
});

test('provenance: a record with no discovery data is classified without throwing', () => {
  const record = { contact: { email: 'info@acme.example', website: null }, manual: null, discovery: null } as unknown as Parameters<typeof provenanceOf>[0];
  assert.equal(provenanceOf(record, 'email'), 'other');
  const sourced = { ...record, discovery: { sources: ['companies_house'] } } as unknown as Parameters<typeof provenanceOf>[0];
  assert.equal(provenanceOf(sourced, 'email'), 'companies_house');
});

test('private mailbox: allowed only when the company itself publishes that exact address on its verified website', () => {
  const db = openDatabase(':memory:');
  const approved = recordApproval(db, input(), 'Oskar');
  const gmail = 'user101.user101@gmail.com';
  const site = (status: string, sourceType: string | null = 'OFFICIAL_WEBSITE') => db.prepare("INSERT OR REPLACE INTO contact_verifications (company_key, field, value, status, source_type, source_url, reason, checked_at) VALUES ('lead:1', 'website', 'https://talbren.fictional', ?, ?, 'https://talbren.fictional/', 'fixture', '2026-12-01')").run(status, sourceType);
  const mail = (status: string) => db.prepare("INSERT OR REPLACE INTO contact_verifications (company_key, field, value, status, source_type, source_url, reason, checked_at) VALUES ('lead:1', 'email', ?, ?, 'OFFICIAL_WEBSITE', 'https://talbren.fictional/', 'fixture', '2026-12-01')").run(gmail, status);
  recordSubscriber(db, 'lead:1', 'CORPORATE', 'numer 12345678 w rejestrze', 'Oskar');
  const check = () => eligibility(db, record('12345678', gmail), approved).result;

  assert.equal(check(), 'COMPLIANCE_REVIEW_REQUIRED', 'no evidence at all');
  mail('VERIFIED'); site('VERIFIED');
  assert.equal(check(), 'ELIGIBLE_UNDER_POLICY', 'exact address published on the verified company site');
  mail('PROBABLE');
  assert.equal(check(), 'COMPLIANCE_REVIEW_REQUIRED', 'address only probable');
  mail('VERIFIED'); site('VERIFIED', 'MANUALLY_SUPPLIED_WITH_PROVENANCE');
  assert.equal(check(), 'COMPLIANCE_REVIEW_REQUIRED', 'website not confirmed by its own source');
  site('VERIFIED');
  db.prepare("UPDATE contact_verifications SET value = 'user102.user102@gmail.com' WHERE company_key = 'lead:1' AND field = 'email'").run();
  assert.equal(check(), 'COMPLIANCE_REVIEW_REQUIRED', 'verified address differs from the one being used');
});

test('manual individual decision (sole trader) blocks normal corporate outreach even when a company number exists', () => {
  const db = openDatabase(':memory:');
  const approved = recordApproval(db, input(), 'Oskar');
  recordSubscriber(db, 'lead:1', 'INDIVIDUAL_OR_OTHER', 'Potwierdził właściciel: jednoosobowa działalność', 'Oskar');
  assert.equal(eligibility(db, record('12345678', 'info@talbren.fictional'), approved).result, 'NO_SEND');
});
