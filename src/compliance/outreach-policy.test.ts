import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { recordHold } from '../company360/holds.js';
import type { Company360 } from '../company360/aggregate.js';
import { classifySubscriber, provenanceOf, currentPolicy, documentHash, eligibility, policyDocument, PolicyError, recordApproval, recordCompliance, recordSubscriber, typeFromNumber, withdrawApproval } from './outreach-policy.js';

const record = (ch: string | null, email: string | null): Company360 => ({
  key: 'lead:1', ids: { ch_number: ch, linkaro_company_ids: [], candidate_ids: [], lead_ids: ['1'], tidyrow_firm_ids: [], aliases: [] },
  flags: [], data_target: null, manual: null, discovery: { sources: ['brave'], evidence: [], confidence: null, last_checked: null },
  contact: { email, facebook: null, instagram: null, contact_form: null, website: 'https://mirbren.fictional' },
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
  assert.equal(classifySubscriber(db, record(null, 'info@mirbren.fictional')).type, 'UNKNOWN');
  recordSubscriber(db, 'lead:1', 'INDIVIDUAL_OR_OTHER', 'owner said sole trader', 'Oskar');
  assert.equal(classifySubscriber(db, record(null, null)).type, 'INDIVIDUAL_OR_OTHER');
});

test('eligibility: suppression first, sole traders no send, nothing without an approved policy', () => {
  const db = openDatabase(':memory:');
  assert.equal(eligibility(db, record('12345678', 'info@mirbren.fictional'), currentPolicy(db)).result, 'POLICY_NOT_APPROVED');
  const approved = recordApproval(db, input(), 'Oskar');
  assert.equal(eligibility(db, record('12345678', 'info@mirbren.fictional'), approved).result, 'ELIGIBLE_UNDER_POLICY');
  assert.equal(eligibility(db, record('12345678', 'user96@gmail.com'), approved).result, 'COMPLIANCE_REVIEW_REQUIRED');
  assert.equal(eligibility(db, record(null, 'info@mirbren.fictional'), approved).result, 'COMPLIANCE_REVIEW_REQUIRED');
  assert.equal(eligibility(db, record('LP900013', 'info@mirbren.fictional'), approved).result, 'NO_SEND');
  recordHold(db, 'lead:1', 'DO_NOT_CONTACT', 'Oskar', new Date());
  const blocked = eligibility(db, record('12345678', 'info@mirbren.fictional'), approved);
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
