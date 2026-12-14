import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decisionCard, stateOf, type OutreachState, type OutreachStates } from './outreach.js';
import type { Company360 } from './aggregate.js';

const state: OutreachState = { companyId: 'c1', name: 'A Ltd', channel: 'EMAIL', status: 'CONTACT_READY', channelEligible: true, approval: null, plannedAt: null, followupDue: false, followupApproval: null };
const states: OutreachStates = { gates: { outreachEnabled: false, complianceReviewed: false }, auto: false, unsubscribeConfigured: false, items: [state] };
const record = (ids: string[], readiness = 'CONTACT_READY') => ({
  key: 'k', name: { trading: 'A', legal: 'A Ltd' }, ids: { linkaro_company_ids: ids }, conflicts: [], offer: null, contact_readiness: { readiness },
}) as unknown as Company360;

test('stan tylko po jednym company_id; dwa identyfikatory to brak dopasowania', () => {
  assert.equal(stateOf(record(['c1']), states), state);
  assert.equal(stateOf(record(['c1', 'c2']), states), null);
});

const message = (review: 'PASS' | 'REVIEW_REQUIRED', type: 'invitation' | 'followup' = 'invitation') =>
  ({ brand: 'LINKARO', channel: 'EMAIL', message_type: type, message_ref: 'template v1', content_hash: 'h', subject: 's', text: 'Hello {{company_name}},', review }) as const;

test('zgoda wymaga Contact Readiness i review TEJ treści LINKARO; szkic Tidyrow nie jest bramką', () => {
  const card = decisionCard(record(['c1']), state, states, [message('PASS')]);
  assert.equal(card.approve_blocker, null);
  assert.equal(card.brand, 'LINKARO');
  assert.equal(card.text, 'Hello A Ltd,');
  assert.match(decisionCard(record(['c1']), state, states, [message('REVIEW_REQUIRED')]).approve_blocker!, /Communication Review/);
  assert.match(decisionCard(record(['c1'], 'CONTACT_NEEDS_VERIFICATION'), state, states, [message('PASS')]).approve_blocker!, /Contact Readiness/);
  assert.ok(decisionCard(record(['c1']), { ...state, status: 'COMPLIANCE_REVIEW_REQUIRED' }, states, [message('PASS')]).approve_blocker);
  assert.equal(decisionCard(record(['c1']), { ...state, status: 'APPROVAL_STALE', approval: 'stale' }, states, [message('PASS')]).damian_approval, 'APPROVAL_STALE');
});

test('po zaproszeniu LINKARO karta dotyczy przypomnienia LINKARO i wymaga osobnego review', () => {
  const sent: OutreachState = { ...state, status: 'SENT', approval: 'approved', followupDue: true, followupApproval: null };
  const card = decisionCard(record(['c1']), sent, states, [message('PASS'), message('REVIEW_REQUIRED', 'followup')]);
  assert.equal(card.message_type, 'followup');
  assert.equal(card.damian_approval, 'REQUIRED');
  assert.ok(card.approve_blocker);
});
