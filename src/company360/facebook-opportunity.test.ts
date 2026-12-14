import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactClearance, facebookOpportunity, facebookProvenance, NOT_CLEARED_REASON, type OpportunityFacts } from './facebook-opportunity.js';

const URL_A = 'https://www.facebook.com/example.business';
const base: Omit<OpportunityFacts, 'provenance'> = { has_website: false, has_email: false, other_conflicts: [], held_or_contacted: false };

test('manual source confirmation is not independent verification', () => {
  const p = facebookProvenance({ url: URL_A, system_verified: false, manual_confirmed_url: URL_A, identity_conflict: false });
  assert.equal(p, 'MANUAL_SOURCE_CONFIRMED');
});

test('confirmation for a different URL does not apply', () => {
  const p = facebookProvenance({ url: URL_A, system_verified: false, manual_confirmed_url: 'https://www.facebook.com/other', identity_conflict: false });
  assert.equal(p, 'UNCONFIRMED');
});

test('identity conflict wins over manual confirmation', () => {
  const p = facebookProvenance({ url: URL_A, system_verified: false, manual_confirmed_url: URL_A, identity_conflict: true });
  assert.equal(p, 'CONFLICT');
});

test('non-Facebook URL is unconfirmed', () => {
  assert.equal(facebookProvenance({ url: 'https://example.com/x', system_verified: false, manual_confirmed_url: null, identity_conflict: false }), 'UNCONFIRMED');
});

test('no website, no email, manually confirmed Facebook → NEW WEBSITE OPPORTUNITY without Companies House', () => {
  const d = facebookOpportunity({ ...base, provenance: 'MANUAL_SOURCE_CONFIRMED' });
  assert.equal(d.state, 'NEW_WEBSITE_OPPORTUNITY');
});

test('unconfirmed Facebook stays unresolved, never an opportunity', () => {
  assert.equal(facebookOpportunity({ ...base, provenance: 'UNCONFIRMED' }).state, 'NEEDS_IDENTITY_EVIDENCE');
});

test('conflict or other conflicts need Oskar', () => {
  assert.equal(facebookOpportunity({ ...base, provenance: 'CONFLICT' }).state, 'NEEDS_DAMIAN');
  assert.equal(facebookOpportunity({ ...base, provenance: 'MANUAL_SOURCE_CONFIRMED', other_conflicts: ['dwa kandydaty'] }).state, 'NEEDS_DAMIAN');
});

test('held or already contacted needs Oskar, not a new opportunity', () => {
  assert.equal(facebookOpportunity({ ...base, provenance: 'MANUAL_SOURCE_CONFIRMED', held_or_contacted: true }).state, 'NEEDS_DAMIAN');
});

test('a company with a website or email is not a Facebook-only opportunity', () => {
  assert.equal(facebookOpportunity({ ...base, has_email: true, provenance: 'MANUAL_SOURCE_CONFIRMED' }).state, 'NOT_APPLICABLE');
  assert.equal(facebookOpportunity({ ...base, has_website: true, provenance: 'MANUAL_SOURCE_CONFIRMED' }).state, 'NOT_APPLICABLE');
});

test('only CORPORATE is cleared for Messenger; unknown recipient is not cleared', () => {
  assert.deepEqual(contactClearance('CORPORATE'), { clearance: 'CLEARED', reason: null });
  assert.deepEqual(contactClearance('UNKNOWN'), { clearance: 'NOT_CLEARED', reason: NOT_CLEARED_REASON });
  assert.equal(contactClearance('INDIVIDUAL_OR_OTHER').clearance, 'NOT_CLEARED');
});
