import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { recordHold } from './holds.js';
import type { Company360 } from './aggregate.js';
import { damianReview, REVIEW_WINDOW_MS, reviewWindow, ReviewWindowError, type Candidate } from './review-window.js';

const company = (email = 'info@mirbren.fictional', ch: string | null = '12345678'): Company360 => ({
  key: 'lead:1', ids: { ch_number: ch, linkaro_company_ids: [], candidate_ids: [], lead_ids: ['1'], tidyrow_firm_ids: [], aliases: [] },
  flags: [], data_target: null, manual: null, discovery: { sources: ['brave'] }, contact_readiness: { readiness: 'CONTACT_READY' },
  contact: { email, facebook: null, instagram: null, contact_form: null },
}) as unknown as Company360;
const message: Candidate = { kind: 'website_review', subject: 'Hello', text: 'A reviewed message', status: 'CONTENT_READY', note: null };
const start = new Date('2026-03-02T10:00:00Z');
const after = new Date(start.getTime() + REVIEW_WINDOW_MS + 1000);
const events = (db: ReturnType<typeof openDatabase>) => (db.prepare('SELECT event FROM first_contact_events ORDER BY id').all() as Array<{ event: string }>).map((row) => row.event);

test('a hard gate wins: a skipped message is never held or released, and no window or event is opened', () => {
  const db = openDatabase(':memory:');
  const unknown = company('info@mirbren.fictional', null);
  const first = reviewWindow(db, unknown, message, start)!;
  assert.deepEqual([first.state, first.can_release], ['SKIPPED', false]);
  assert.throws(() => damianReview(db, unknown, { ...message, window: first }, 'request_review', 'Oskar', start), ReviewWindowError);
  assert.throws(() => damianReview(db, unknown, { ...message, window: first }, 'release', 'Oskar', start), ReviewWindowError);
  assert.equal(reviewWindow(db, unknown, message, after)!.state, 'SKIPPED');
  assert.deepEqual(events(db), []);
});

test('system pass opens a 24 h window; looking changes nothing; no action means a final check and READY_FOR_QUEUE, never a send', () => {
  const db = openDatabase(':memory:');
  const opened = reviewWindow(db, company(), message, start)!;
  assert.deepEqual([opened.state, opened.deadline], ['OPTIONAL_DAMIAN_REVIEW', new Date(start.getTime() + REVIEW_WINDOW_MS).toISOString()]);
  assert.equal(reviewWindow(db, company(), message, new Date(start.getTime() + 3_600_000))!.state, 'OPTIONAL_DAMIAN_REVIEW');
  assert.deepEqual(events(db), ['SYSTEM_APPROVED']);
  assert.equal(reviewWindow(db, company(), message, after)!.state, 'READY_FOR_QUEUE');
  assert.deepEqual(events(db), ['SYSTEM_APPROVED', 'FINAL_APPROVED']);
  for (const table of ['outreach_compliance_log', 'message_approvals']) assert.equal((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n, 0);
});

test('"do weryfikacji" holds the message past 24 h until Oskar releases it', () => {
  const db = openDatabase(':memory:');
  const window = reviewWindow(db, company(), message, start);
  damianReview(db, company(), { ...message, window }, 'request_review', 'Oskar', start);
  const held = reviewWindow(db, company(), message, after)!;
  assert.equal(held.state, 'DAMIAN_REVIEW_REQUESTED');
  damianReview(db, company(), { ...message, window: held }, 'release', 'Oskar', after);
  assert.equal(reviewWindow(db, company(), message, after)!.state, 'READY_FOR_QUEUE');
});

test('a failed final review, changed contact, unknown recipient or suppression stops the release', () => {
  const db = openDatabase(':memory:');
  reviewWindow(db, company(), message, start);
  const failed = reviewWindow(db, company(), { ...message, status: 'NEEDS_HUMAN_EXCEPTION', note: 'claim' }, after)!;
  assert.deepEqual([failed.state, failed.can_release], ['NEEDS_DAMIAN', false]);
  assert.throws(() => damianReview(db, company(), { ...message, window: failed }, 'release', 'Oskar', after), ReviewWindowError);
  assert.equal(reviewWindow(db, company('user95@mirbren.fictional'), message, after)!.state, 'NEEDS_DAMIAN');
  const unknown = openDatabase(':memory:');
  reviewWindow(unknown, company('info@mirbren.fictional', null), message, start);
  assert.equal(reviewWindow(unknown, company('info@mirbren.fictional', null), message, after)!.state, 'SKIPPED', 'an unknown recipient is skipped, never a task');
  const blocked = openDatabase(':memory:');
  reviewWindow(blocked, company(), message, start);
  recordHold(blocked, 'lead:1', 'DO_NOT_CONTACT', 'Oskar', start);
  assert.equal(reviewWindow(blocked, company(), message, after)!.state, 'BLOCKED');
});

test('saving his own correction releases a held message and the new text is system-approved again', () => {
  const db = openDatabase(':memory:');
  const window = reviewWindow(db, company(), message, start);
  damianReview(db, company(), { ...message, window }, 'request_review', 'Oskar', start);
  const held = reviewWindow(db, company(), message, start)!;
  damianReview(db, company(), { ...message, window: held }, 'release', 'Oskar (zapis edycji)', start);
  const edited = reviewWindow(db, company(), { ...message, text: 'A corrected message' }, start)!;
  assert.equal(edited.state, 'OPTIONAL_DAMIAN_REVIEW');
});
