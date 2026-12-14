import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { remoteAllowed } from '../server/devices.js';
import { applyCapacity, currentCapacity, setCapacity, capacityHistory } from './capacity.js';
import type { Company360 } from './aggregate.js';

const record = (code: string, extra: Partial<Company360> = {}): Company360 => ({
  key: 'company:x', lead: { reasons: ['NO_WEBSITE'] }, contact: { website: null }, contact_readiness: { readiness: 'CONTACT_PARTIAL' },
  conflicts: [], post_audit: null, funnel: null, timeline: [], next_action: { code, priority: 'ACTION_REQUIRED' }, ...extra,
} as unknown as Company360);

test('closed capacity holds only new conversations; existing clients and analysis continue; reopening restores', () => {
  const fresh = record('MESSAGE_READY');
  const client = record('MESSAGE_READY', { funnel: { first_sent: '2026-12-01' } as Company360['funnel'] });
  const analysis = record('WAIT_AUDIT');
  applyCapacity([fresh, client, analysis], 'CLOSED', () => false);
  assert.equal(fresh.next_action.code, 'KEEP_FOR_LATER');
  assert.equal(client.next_action.code, 'MESSAGE_READY');
  assert.equal(analysis.next_action.code, 'WAIT_AUDIT');
  const again = record('MESSAGE_READY');
  applyCapacity([again], 'OPEN', () => false);
  assert.equal(again.next_action.code, 'MESSAGE_READY');

  const good = record('MESSAGE_READY');
  const best = record('MESSAGE_READY', { contact_readiness: { readiness: 'CONTACT_READY' } as Company360['contact_readiness'] });
  applyCapacity([good, best], 'LIMITED', () => false);
  assert.equal(good.next_action.code, 'KEEP_FOR_LATER');
  assert.equal(best.next_action.code, 'MESSAGE_READY');
});

test('capacity persists with an audit trail; the paired phone cannot change it', () => {
  const db = openDatabase(':memory:');
  assert.equal(currentCapacity(db), 'OPEN');
  setCapacity(db, 'CLOSED', 'Oskar');
  assert.equal(currentCapacity(db), 'CLOSED');
  assert.deepEqual([capacityHistory(db)[0]!.previous, capacityHistory(db)[0]!.changed_by], ['OPEN', 'Oskar']);
  assert.equal(remoteAllowed('POST', '/api/capacity'), false);
  assert.equal(remoteAllowed('GET', '/api/capacity'), false);
  db.close();
});
