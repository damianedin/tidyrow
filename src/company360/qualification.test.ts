import { openDatabase } from '../db/db.js';
import { currentRemoval, recordRemoval } from './holds.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qualification } from './qualification.js';

const record = (contact: object = {}, extra: object = {}) => ({
  ids: { linkaro_company_ids: [], lead_ids: [], tidyrow_firm_ids: [] }, contact, lead: null, manual: null, flags: [], ...extra,
}) as unknown as Parameters<typeof qualification>[0];

test('a bare candidate is not a company until a contact channel appears; history and conflicts stay visible', () => {
  assert.equal(qualification(record()), 'NO_CONTACT_CANDIDATE');
  assert.equal(qualification(record({ website: 'https://a.example' })), 'NEEDS_ENRICHMENT');
  assert.equal(qualification(record({ email: 'a@a.example' })), 'COMPANY');
  assert.equal(qualification(record({}, { flags: ['CONFLICT'] })), 'COMPANY');
  assert.equal(qualification(record({}, { ids: { linkaro_company_ids: [], lead_ids: ['2'], tidyrow_firm_ids: [] } })), 'COMPANY');
});

test('a new lead with no contact stays out of the active list; older ones and removals are left to Oskar', () => {
  const base = { ids: { linkaro_company_ids: [], lead_ids: ['1'], tidyrow_firm_ids: [] }, contact: {}, manual: null, audit: null, flags: [] };
  const lead = (assessed_at: string) => ({ ...base, lead: { human_approval: 'pending', assessed_at } }) as never;
  assert.equal(qualification(lead('2026-12-14T00:00:00Z')), 'NO_CONTACT_CANDIDATE');
  assert.equal(qualification(lead('2026-12-01T00:00:00Z')), 'COMPANY');
  assert.equal(qualification({ ...base, lead: null, removed: 'REJECTED' } as never), 'REJECTED');
  const db = openDatabase(':memory:');
  const ids = { lead_ids: ['1'], linkaro_company_ids: [], candidate_ids: [], tidyrow_firm_ids: [], ch_number: null, aliases: [] } as never;
  recordRemoval(db, 'lead:1', 'DELETED', 'Oskar', 'test', new Date());
  assert.equal(currentRemoval(db, 'lead:1', ids), 'DELETED');
  recordRemoval(db, 'lead:1', 'RESTORED', 'Oskar', null, new Date());
  assert.equal(currentRemoval(db, 'lead:1', ids), null);
});
