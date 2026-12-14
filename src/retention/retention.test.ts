import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, OPERATIONS } from './retention.js';

test('no operation touches suppression or deletes a company or a send record', () => {
  for (const op of OPERATIONS) {
    assert.notEqual(op.table, 'contact_suppressions');
    if (op.set === null) assert.ok(!['companies', 'outreach_sends'].includes(op.table), op.name);
    assert.doesNotMatch(at(op.where, new Date('2026-12-13')), /:now/, op.name);
  }
  const company = OPERATIONS.find((op) => op.name === 'company_reduce')!;
  for (const guard of ['contact_hold', 'contact_suppressions', 'company_registrations', "m.kind = 'reply'"]) assert.ok(company.where.includes(guard), guard);
});
