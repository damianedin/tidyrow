import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase } from '../db/db.js';
import { mailboxReview, markMailboxReviewed } from './mailbox.js';

test('the manual mailbox review comes due every six months', () => {
  const db = openDatabase(':memory:');
  assert.equal(mailboxReview(db, new Date('2027-06-12')).due, false);
  assert.equal(mailboxReview(db, new Date('2027-06-13')).due, true);
  markMailboxReviewed(db, new Date('2027-06-20'));
  assert.deepEqual(mailboxReview(db, new Date('2027-06-21')), { last: '2027-06-20', next_due: '2027-12-20', due: false });
});
