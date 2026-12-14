import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { classify, conversation, ingestInbound, listInbound, resolveInbound, type InboundInput } from './inbox.js';
import { funnelFacts, recordFunnel } from './funnel.js';
import { currentHold } from './holds.js';
import type { Company360 } from './aggregate.js';

const NOW = new Date('2026-12-10T10:00:00Z');
const record = (n: number, email: string): Company360 => ({
  key: `lead:${n}`, name: { legal: `Firm ${n} Ltd`, trading: null }, ids: { linkaro_company_ids: [], candidate_ids: [], lead_ids: [String(n)], tidyrow_firm_ids: [], ch_number: null, aliases: [] },
  contact: { email, website: 'https://firm.example' },
}) as unknown as Company360;
const mail = (id: string, from: string, text: string, extra: Partial<InboundInput> = {}): InboundInput =>
  ({ message_id: `<${id}@x>`, from, subject: 'Re: A few things we noticed', text, received_at: NOW.toISOString(), brand: 'TIDYROW', ...extra });

test('classification uses context and prefers UNCERTAIN over guessing', () => {
  const of = (text: string, awaiting: 'AUDIT' | 'PROPOSAL' | null = 'AUDIT', extra: Partial<InboundInput> = {}) => classify(mail('c', 'user20@treybren.fictional', text, extra), awaiting).classification;
  assert.equal(of('Yes, please send the audit.'), 'AUDIT_INTERESTED');
  assert.equal(of('Yes please', 'PROPOSAL'), 'PROPOSAL_INTERESTED');
  assert.equal(of('Yes please', null), 'INTERESTED');
  assert.equal(of('Yes, but how much is it?'), 'PRICE_QUESTION');
  assert.equal(of("Please don't send the audit."), 'UNCERTAIN');
  assert.equal(of('No thanks, we are not interested.'), 'NOT_INTERESTED');
  assert.equal(of('Please remove us from your list.'), 'DO_NOT_CONTACT');
  assert.equal(of('I am out of the office, back on Monday 14 December.', 'AUDIT', { auto_submitted: true }), 'OUT_OF_OFFICE');
  assert.equal(of('x', 'AUDIT', { from: 'MAILER-DAEMON@mail.example', subject: 'Undelivered Mail Returned to Sender' }), 'BOUNCE');
  // Cytat naszej wiadomości nie jest odpowiedzią klienta.
  assert.equal(of('Thanks.\n\nOn Mon, 8 Dec 2026 Tidyrow wrote:\n> Would you like us to send you the audit?'), 'UNCERTAIN');
});

test('inbox: matching without name guessing, funnel transitions, suppression, no duplicate processing', () => {
  const db = openDatabase(':memory:');
  const records = [record(1, 'one@firm.example'), record(2, 'two@firm.example')];
  recordFunnel(db, 'lead:1', records[0]!.ids, 'FIRST_CONTACT_SENT', 'Oskar', NOW, { first: true, audit: false, website: true });

  const unknown = ingestInbound(db, records, mail('u', 'stranger@else.example', 'Yes, please send the audit. Firm 1 Ltd'), NOW);
  assert.deepEqual([unknown.company_key, unknown.action, unknown.needs_damian], [null, 'NEEDS HUMAN MATCHING', true]);

  const yes = ingestInbound(db, records, mail('a', 'One <one@firm.example>', 'Yes, please send the audit.'), NOW);
  assert.deepEqual([yes.company_key, yes.classification, yes.needs_damian], ['lead:1', 'AUDIT_INTERESTED', false]);
  assert.ok(funnelFacts(db, 'lead:1', records[0]!.ids).audit_requested);
  assert.equal(ingestInbound(db, records, mail('a', 'one@firm.example', 'Please remove us.'), NOW).duplicate, true);
  assert.equal(currentHold(db, 'lead:1', records[0]!.ids, NOW), null, 'a repeated message id changes nothing');

  // Wątek: odpowiedź z innego adresu trafia do tej samej firmy po In-Reply-To.
  const thread = ingestInbound(db, records, mail('b', 'colleague@else.example', 'How much would it cost?', { in_reply_to: '<a@x>' }), NOW);
  assert.deepEqual([thread.company_key, thread.classification, thread.needs_damian], ['lead:1', 'PRICE_QUESTION', false]);
  const price = listInbound(db).find((item) => item.id === thread.id)!;
  assert.equal(price.reply?.status, 'CONTENT_READY');
  assert.doesNotMatch(price.reply!.text, /£/);
  assert.equal(funnelFacts(db, 'lead:1', records[0]!.ids).proposal_requested, null, 'a price question is not a proposal request');

  ingestInbound(db, records, mail('c', 'two@firm.example', 'Please do not contact us again.'), NOW);
  assert.equal(currentHold(db, 'lead:2', records[1]!.ids, NOW), 'DO_NOT_CONTACT');

  const manual = resolveInbound(db, records, unknown.id, { action: 'match', company_key: 'lead:1', by: 'Oskar' }, NOW);
  assert.deepEqual([manual.company_key, manual.match_method, manual.needs_damian], ['lead:1', 'MANUAL', false]);
  assert.ok(conversation(db, records[0]!).some((entry) => entry.who === 'CLIENT'));
});
