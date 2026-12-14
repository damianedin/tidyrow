import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import type { Company360 } from './aggregate.js';
import { contactRoute, emailBounced } from './contact-route.js';
import { buildMessages } from './messages.js';
import { messagesFor } from './message-store.js';
import { recordSubscriber } from '../compliance/outreach-policy.js';

const record = (email: string | null, facebook: string | null): Company360 => ({
  key: 'lead:1', name: { legal: 'Acme Massage', trading: null }, ids: { ch_number: null, linkaro_company_ids: [], candidate_ids: [], lead_ids: ['1'], tidyrow_firm_ids: [], aliases: [] },
  flags: ['WEBSITE_NOT_FOUND'], conflicts: [], presence: 'UNKNOWN', category: 'massage', location: 'Leeds', lead: { reasons: ['NO_WEBSITE'] },
  contact: { email, facebook, instagram: null, phone: null, contact_form: null, website: null },
}) as unknown as Company360;
const first = (item: Company360, bounced = false) => buildMessages(item, null, { claimUrl: null, senderName: 'Tidyrow' }, contactRoute(item, bounced)).find((m) => m.kind === 'website_build');
const FB = 'https://www.facebook.com/acme';

test('channel: e-mail first, Facebook by hand only without it or after a bounce, nothing without a contact', () => {
  assert.equal(contactRoute(record('user9@talbren.fictional', null)), 'EMAIL');
  assert.equal(contactRoute(record('user9@talbren.fictional', FB)), 'EMAIL');
  assert.equal(contactRoute(record(null, FB)), 'FACEBOOK_MANUAL');
  assert.equal(contactRoute(record(null, null)), 'NONE');
  assert.equal(first(record('user9@talbren.fictional', FB))!.channel, undefined);
  assert.equal(first(record(null, null)), undefined);
  const blockedDb = openDatabase(':memory:');
  const unknown = messagesFor(blockedDb, record(null, FB), null, { claimUrl: null, senderName: 'Tidyrow' }).messages.find((m) => m.kind === 'website_build')!;
  assert.deepEqual([unknown.status, unknown.consent_blocked], ['DRAFT', true], 'no Facebook message to a recipient of unknown type');
  const company = openDatabase(':memory:');
  recordSubscriber(company, 'lead:1', 'CORPORATE', 'Companies House entry', 'Oskar');
  const reviewed = messagesFor(company, record(null, FB), null, { claimUrl: null, senderName: 'Tidyrow' }).messages.find((m) => m.kind === 'website_build')!;
  assert.deepEqual([reviewed.status, reviewed.channel], ['CONTENT_READY', 'facebook_manual'], reviewed.note ?? '');
  const messenger = first(record(null, FB))!;
  assert.equal(messenger.channel, 'facebook_manual');
  assert.ok(messenger.text.split(/\s+/).length < 110 && !messenger.text.includes('£'), 'short and without a price');
  const db = openDatabase(':memory:');
  db.prepare("INSERT INTO inbound_messages (message_id, brand, from_address, subject, body_text, received_at, company_key, classification, confidence, action, needs_damian, created_at) VALUES ('b1', 'TIDYROW', 'mailer-daemon@ionos', 'Undelivered', 'Could not deliver to user9@talbren.fictional', '2026-01-01', 'lead:1', 'BOUNCE', 0.9, 'x', 1, '2026-01-01')").run();
  const item = record('user9@talbren.fictional', FB);
  assert.equal(emailBounced(db, item), true);
  assert.equal(contactRoute(item, true), 'FACEBOOK_MANUAL');
  for (const fake of ['https://evil.example/facebook.com/acme', 'https://facebook.com.evil.example/acme', 'javascript:facebook.com/x', 'https://vornros.fictional/acme'])
    assert.equal(contactRoute(record(null, fake)), 'NONE', fake);
  assert.equal(contactRoute(record(null, 'www.facebook.com/acme')), 'FACEBOOK_MANUAL');
});

test('a firm with a website and no working e-mail gets a short Messenger text, without a price', () => {
  const item = { ...record(null, FB), contact: { ...record(null, FB).contact, website: 'https://talbren.fictional' }, flags: [], lead: { reasons: [] } } as unknown as Company360;
  const before = { score: 50, grade: 'D', date: '2026-12-01', findings: [], pagespeed: null };
  const message = buildMessages(item, { before } as never, { claimUrl: null, senderName: 'Tidyrow' }, contactRoute(item)).find((m) => m.kind === 'website_review')!;
  assert.equal(message.channel, 'facebook_manual');
  assert.ok(message.text.split(/\s+/).length < 80 && !message.text.includes('£'));
});
