import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { applyContractAction, contractSubject, contractView } from '../contracts/contract-store.js';
import { currentVersions } from '../contracts/legal.js';
import { applyMessageAction, messagesFor } from './message-store.js';
import { recordFunnel } from './funnel.js';
import { reviewCommunication, type ReviewFacts } from './communication-review.js';
import type { Company360 } from './aggregate.js';
import { recordSubscriber } from '../compliance/outreach-policy.js';

test('no website: first contact, proposal, agreement and deposit without any audit', () => {
  process.env.TIDYROW_CONTRACT_PARTY = 'Tidyrow Test Party, Test Address';
  const db = openDatabase(':memory:');
  const record = {
    key: 'lead:7', name: { legal: 'Acme Ltd', trading: null }, category: null, presence: 'FACEBOOK ONLY', flags: ['WEBSITE_NOT_FOUND'], post_audit: null, pricing: null, audit: null,
    ids: { linkaro_company_ids: [], candidate_ids: [], lead_ids: ['7'], tidyrow_firm_ids: [], ch_number: null, aliases: [] },
    contact: { website: null, location: 'Leeds', facebook: 'https://facebook.com/acme', verification: null },
    lead: { reasons: ['NO_WEBSITE'], package: 'rebuild', price_from: 995, recommended_service: 'new_website' },
  } as unknown as Company360;
  recordSubscriber(db, 'lead:7', 'CORPORATE', 'Companies House entry', 'Oskar');
  const view = () => messagesFor(db, record, null, { claimUrl: null, senderName: 'Oskar' });
  const first = view().messages.find((m) => m.kind === 'website_build')!;
  assert.doesNotMatch(first.text, /£|audit|score/i);
  assert.match(first.text, /Would you like to hear a bit more/);
  assert.equal(first.channel, 'facebook_manual');
  assert.equal(first.status, 'CONTENT_READY', 'no manual content approval needed');
  assert.ok(!view().messages.some((m) => m.kind === 'proposal'), 'no price before the client asks');

  const approve = (kind: 'website_build' | 'proposal') => applyMessageAction(db, view(), kind, { action: 'approve', decided_by: 'Oskar' }, '2026-12-01T10:00:00Z');
  approve('website_build');
  const at = new Date('2026-12-02T10:00:00Z');
  const flags = { first: true, audit: false, website: false };
  recordFunnel(db, record.key, record.ids, 'FIRST_CONTACT_SENT', 'Oskar', at, flags);
  recordFunnel(db, record.key, record.ids, 'PROPOSAL_REQUESTED', 'Oskar', at, flags);
  const proposal = view().messages.find((m) => m.kind === 'proposal')!;
  assert.notEqual(proposal.review.verdict, 'NEEDS_REVISION', JSON.stringify(proposal.review.checks.filter((c) => c.status === 'FAIL')));
  approve('proposal');

  const subject = contractSubject(db, record, undefined)!;
  assert.equal(subject, 'lead:7');
  const act = (action: Parameters<typeof applyContractAction>[4], body: Record<string, unknown> = {}) => applyContractAction(db, record, subject, view(), action, { by: 'Oskar', ...body } as never, { now: at });
  act('legal_result', { document: 'contract', version: currentVersions().contract, solicitor: 'Test Solicitors LLP', review_date: '2026-12-01', result: 'APPROVED' });
  act('legal_approve', { document: 'contract', version: currentVersions().contract });
  act('client_interested');
  act('accept_scope', { areas: ['pages', 'enquiry'], price_gbp: 995, weeks: 4, payment_terms: '30% deposit on signing and 70% on completion.', client_confirmation: 'Email 2 Dec 2026' });
  act('draft');
  act('approve_for_client');
  act('client_accepted', { client_confirmation: 'Signed PDF' });
  assert.match(contractView(db, record, subject, view()).contract_text!, /there is no existing website/);
  act('deposit_paid');
  for (const item of ['website', 'hosting', 'repository', 'dns', 'analytics']) act('access', { item, status: 'not_required' });
  act('access', { item: 'backup', status: 'confirmed' });
  act('access', { item: 'scope', status: 'confirmed' });
  act('work_started');
  assert.equal(contractView(db, record, subject, view()).project.state, 'WORK_IN_PROGRESS');
});

test('a message to a firm without a website cannot claim we audited it', () => {
  const facts = { kind: 'website_build', company_names: ['Acme Ltd'], website_host: null, audit: null, confirmed_findings: [], unconfirmed_findings: [], explanation_lines: [], price: null, pre_audit_price: null } as unknown as ReviewFacts;
  const review = reviewCommunication('A website for Acme Ltd', 'Hello Acme Ltd team,\n\nWe reviewed your website and found problems on your site.\n\nShall we talk?', facts);
  assert.equal(review.verdict, 'NEEDS_REVISION');
});
