import { PILOT_NORMAL } from '../company360/pilot.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import type { Company360 } from '../company360/aggregate.js';
import type { ControlState } from '../company360/control.js';
import { dispatchFirstContact, dispatchFollowUp, type Mailer } from '../company360/dispatch.js';
import { recordEmailEvidence } from '../company360/email-evidence-fixture.js';
import type { MessagesView } from '../company360/message-store.js';
import { parseMail, pollMailbox, setMailState } from '../inbox/mailbox.js';
import { classify, ingestInbound, type InboundInput } from '../company360/inbox.js';
import { classifySubscriber, currentPolicy, documentHash, policyDocument, recordApproval, recordOwnerAcceptance, withdrawApproval } from './outreach-policy.js';
import { checkPrivacyNotice, privacyPublished } from './privacy-notice.js';
import { classifyPending, registrationNumbers, resolveNumber, RULES_MARKER, type Registry } from './subscriber-resolver.js';
import type { PageFetcher } from '../net/fetcher.js';

const record = (name: string, website: string | null): Company360 => ({
  key: `lead:${name}`, name: { legal: name, trading: null }, ids: { ch_number: null, linkaro_company_ids: [], candidate_ids: [], lead_ids: [name], tidyrow_firm_ids: [], aliases: [] },
  flags: [], conflicts: [], removed: false, data_target: null, manual: null, discovery: { sources: ['brave'] }, next_action: { code: 'MESSAGE_READY' },
  contact: { email: 'info@talbren.fictional', website, facebook: null, instagram: null, contact_form: null },
}) as unknown as Company360;
const page = (html: string) => ({ fetchHtml: async (url: URL) => ({ ok: true as const, url, html }) });
const registry: Registry = async (path) => path === '/company/SC900001' ? { company_name: 'MIRBREN LTD', company_status: 'active' }
  : path === '/company/07654321' ? { company_name: 'WEB DESIGNERS LTD', company_status: 'active' } : { items: [] };

test('recipient type: proven by the number on its own website, otherwise stays unknown', async () => {
  assert.deepEqual(registrationNumbers('VAT registration number 123456789. Company number: SC900001'), ['SC900001']);
  const db = openDatabase(':memory:');
  const proven = record('mirbren', 'https://talbren.fictional');
  const other = record('Bobs Butchers', 'https://taldun.fictional');
  await classifyPending(db, [proven], page('<p>Registered in Scotland, company no SC900001</p>'), registry, 10);
  await classifyPending(db, [other], page('<p>Site by Web Designers, company number 07654321</p>'), registry, 10);
  assert.equal(classifySubscriber(db, proven).type, 'CORPORATE');
  assert.equal(classifySubscriber(db, other).type, 'UNKNOWN');
});

const eml = (body: string) => Buffer.from(`Message-ID: <user103@talbren.fictional>\r\nIn-Reply-To: <out1@tidyrow.co.uk>\r\nFrom: =?utf-8?q?Jo_Smith?= <info@talbren.fictional>\r\nSubject: Re: your website\r\nDate: Mon, 2 Mar 2026 10:00:00 +0000\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${body}\r\n`);

test('mailbox: replies are parsed once, the cursor moves, and an opt-out is recognised', async () => {
  const parsed = parseMail(eml('Please do not write to us agai=\r\nn.'));
  assert.deepEqual([parsed.from, parsed.from_name, parsed.in_reply_to, parsed.text], ['info@talbren.fictional', 'Jo Smith', '<out1@tidyrow.co.uk>', 'Please do not write to us again.']);
  assert.equal(classify(parsed, null).classification, 'DO_NOT_CONTACT');
  const db = openDatabase(':memory:');
  const seen: InboundInput[] = [];
  const mailbox = { fetchSince: async (last: number) => ({ validity: '1', mails: last < 7 ? [{ uid: 7, raw: eml('Yes please') }] : [] }) };
  await pollMailbox(db, mailbox, (input) => { seen.push(input); });
  await pollMailbox(db, mailbox, (input) => { seen.push(input); });
  assert.equal(seen.length, 1);
});

test('mailbox: mail delivered before the start point is passed over, never imported', async () => {
  const db = openDatabase(':memory:');
  const seen: InboundInput[] = [];
  const start = new Date('2026-12-12T23:05:00Z');
  const mails = [{ uid: 1, raw: eml('old'), received: new Date('2026-12-12T09:00:00Z') }, { uid: 2, raw: eml('new'), received: new Date('2026-12-12T23:10:00Z') }];
  const asked: number[] = [];
  const mailbox = { fetchSince: async (last: number) => { asked.push(last); return { validity: '1', mails: mails.filter((mail) => mail.uid > last) }; } };
  await pollMailbox(db, mailbox, (input) => { seen.push(input); }, start);
  await pollMailbox(db, mailbox, (input) => { seen.push(input); }, start);
  assert.deepEqual([seen.map((input) => input.text), asked], [['new'], [0, 2]]);
});

test('every gate blocks sending; with all open one message goes once', async () => {
  const db = openDatabase(':memory:');
  const sent: string[] = [];
  const mailer: Mailer = { verify: async () => {}, send: async (mail) => { sent.push(mail.to); return { messageId: '<x@tidyrow>' }; } };
  const company = record('mirbren', 'https://talbren.fictional');
  company.ids.ch_number = 'SC900001';
  recordEmailEvidence(db, company.key, 'info@talbren.fictional');
  const view = () => ({ messages: [{ kind: 'website_review', subject: 'Hello', text: 'Hello team,\n\nText.\n\nKind regards,\nOskar', window: { state: 'READY_FOR_QUEUE' } }] }) as unknown as MessagesView;
  const open = { outreach: true, auto_send: true, business_hours: { open: true, next: null } } as unknown as ControlState;
  assert.equal((await dispatchFirstContact({ pilot: PILOT_NORMAL, db, records: [], view: (() => ({ messages: [] })) as never, state: null, mailer })).sent, null);
  const policy = recordApproval(db, { reviewer: 'A Reviewer', role: 'solicitor', reviewed_at: '2026-01-02', reference: 'REF-1', includes_linkaro: false, document_hash: documentHash(policyDocument()) }, 'Oskar');
  const run = (state: ControlState | null, extra: object = {}) => dispatchFirstContact({ pilot: PILOT_NORMAL, db, records: [company], view, state, mailer, ...extra });
  for (const state of [null, { ...open, outreach: false }, { ...open, auto_send: false }, { ...open, business_hours: { open: false, next: null } }]) assert.equal((await run(state)).sent, null);
  assert.equal((await run(open, { policy: { ...policy, status: 'READY_FOR_REVIEW' } })).sent, null);
  assert.equal((await run(open, { mailer: null })).sent, null);
  assert.equal(sent.length, 0);
  assert.equal((await run(open)).sent, null, 'privacy notice not published yet');
  setMailState(db, 'privacy_ok', new Date().toISOString());
  assert.equal((await run(open)).sent, company.key);
  assert.equal((await run(open)).sent, null);
  assert.equal(sent.length, 1);
});

test('recipient type: the site itself names the registered company behind its trading name', async () => {
  const db = openDatabase(':memory:');
  const sabs = record('SABs', 'https://mirros.fictional');
  const registryPortall: Registry = async (path) => path === '/company/06791378' ? { company_name: 'PORTALL TRAVEL LIMITED', company_status: 'active' } : { items: [] };
  const html = '<p>SABS Travel Technologies is a trading name of Portall Travel Limited. VAT No. 970 1027 48 | Company Reg No. 6791378</p>';
  await classifyPending(db, [sabs], page(html), registryPortall, 10);
  assert.equal(classifySubscriber(db, sabs).type, 'CORPORATE');
});

test('a negative from an older rule version is checked again; one from the current rules is not repeated', async () => {
  const db = openDatabase(':memory:');
  const stale = record('mirbren', 'https://talbren.fictional');
  const current = record('Bobs Butchers', 'https://taldun.fictional');
  db.prepare('INSERT INTO subscriber_lookups (company_key, outcome, checked_at) VALUES (?, ?, ?)').run(stale.key, 'UNKNOWN_V2', new Date().toISOString());
  db.prepare('INSERT INTO subscriber_lookups (company_key, outcome, checked_at) VALUES (?, ?, ?)').run(current.key, RULES_MARKER, new Date().toISOString());
  const result = await classifyPending(db, [stale, current], page('<p>company no SC900001</p>'), registry, 10);
  assert.deepEqual([result.checked, classifySubscriber(db, stale).type, classifySubscriber(db, current).type], [1, 'CORPORATE', 'UNKNOWN']);
});

test('eligibility is per company: an unknown recipient is skipped and never holds back an eligible one', async () => {
  const db = openDatabase(':memory:');
  const sent: string[] = [];
  const mailer: Mailer = { verify: async () => {}, send: async (mail) => { sent.push(mail.to); return { messageId: '<y@tidyrow>' }; } };
  const unknown = record('vexdun', 'https://vexdun.fictional');
  const company = record('mirbren', 'https://talbren.fictional');
  company.ids.ch_number = 'SC900001';
  recordEmailEvidence(db, company.key, 'info@talbren.fictional');
  setMailState(db, 'privacy_ok', new Date().toISOString());
  const view = () => ({ messages: [{ kind: 'website_review', subject: 'Hello', text: 'Hello team,\n\nText.\n\nKind regards,\nOskar', window: { state: 'READY_FOR_QUEUE' } }] }) as unknown as MessagesView;
  const open = { outreach: true, auto_send: true, business_hours: { open: true, next: null } } as unknown as ControlState;
  recordApproval(db, { reviewer: 'A Reviewer', role: 'solicitor', reviewed_at: '2026-01-02', reference: 'REF-1', includes_linkaro: false, document_hash: documentHash(policyDocument()) }, 'Oskar');
  assert.equal((await dispatchFirstContact({ pilot: PILOT_NORMAL, db, records: [unknown, company], view, state: open, mailer })).sent, company.key);
  assert.deepEqual(sent, [company.contact.email]);
});

test('a firm with the same name at the same postcode is classified; a different postcode is not', async () => {
  const registry = async () => ({ items: [{ title: 'MIRBREN LTD', company_number: 'SC900001', company_status: 'active', address: { postal_code: 'EH1 1AA' } }] });
  const fetcher = {} as PageFetcher;
  assert.equal((await resolveNumber('mirbren', null, fetcher, registry, 'eh11aa'))?.number, 'SC900001');
  assert.equal(await resolveNumber('mirbren', null, fetcher, registry, 'EH2 2BB'), null);
  assert.equal(await resolveNumber('mirbren', null, fetcher, registry, null), null);
});

test('owner acceptance: needs every confirmation, is tied to the text, withdraw cancels it, external review sits on top', () => {
  const db = openDatabase(':memory:');
  const text = policyDocument();
  const input = { name: 'Oskar Test', document_hash: documentHash(text), includes_linkaro: false, read: true, not_legal_review: true, responsibility: true };
  assert.throws(() => recordOwnerAcceptance(db, { ...input, responsibility: false }, 'Oskar'));
  assert.throws(() => recordOwnerAcceptance(db, { ...input, document_hash: 'x' }, 'Oskar'));
  assert.equal(currentPolicy(db).status, 'READY_FOR_REVIEW');
  assert.equal(recordOwnerAcceptance(db, input, 'Oskar').status, 'OWNER_ACCEPTED');
  assert.equal(currentPolicy(db, text + ' changed').status, 'READY_FOR_REVIEW');
  assert.equal(recordApproval(db, { reviewer: 'A Reviewer', role: 'solicitor', reviewed_at: '2026-01-02', reference: 'REF-1', includes_linkaro: false, document_hash: documentHash(text) }, 'Oskar').status, 'APPROVED');
  assert.equal(currentPolicy(db).owner?.reviewer, 'Oskar Test');
  withdrawApproval(db, 'Oskar');
  assert.equal(currentPolicy(db).status, 'SUPERSEDED');
});

test('privacy check: published only with the marker, failures count towards the hourly limit', async () => {
  const db = openDatabase(':memory:');
  let calls = 0;
  const failing = (async () => { calls += 1; throw new Error('down'); }) as unknown as typeof fetch;
  await checkPrivacyNotice(db, failing);
  await checkPrivacyNotice(db, failing);
  assert.deepEqual([calls, privacyPublished(db)], [1, false]);
  const later = new Date(Date.now() + 2 * 3_600_000);
  await checkPrivacyNotice(db, (async () => new Response('<h2>Businesses I contact first</h2>')) as unknown as typeof fetch, later);
  assert.equal(privacyPublished(db, later), true);
});

test('follow-ups: the requested audit and a simple reply go once, on the thread; holds and gates stop them', async () => {
  const db = openDatabase(':memory:');
  const sent: Array<{ to: string; inReplyTo?: string }> = [];
  const mailer: Mailer = { verify: async () => {}, send: async (mail) => { sent.push({ to: mail.to, inReplyTo: mail.inReplyTo }); return { messageId: `<m${sent.length}@tidyrow>` }; } };
  const company = record('mirbren', 'https://talbren.fictional');
  recordEmailEvidence(db, company.key, 'info@talbren.fictional');
  const open = { outreach: true, auto_send: true, business_hours: { open: true, next: null } } as unknown as ControlState;
  setMailState(db, 'privacy_ok', new Date().toISOString());
  recordApproval(db, { reviewer: 'A Reviewer', role: 'solicitor', reviewed_at: '2026-01-02', reference: 'REF-1', includes_linkaro: false, document_hash: documentHash(policyDocument()) }, 'Oskar');
  db.prepare("INSERT INTO funnel_events (company_key, event, decided_by, created_at) VALUES (?, 'FIRST_CONTACT_SENT', 'system', '2026-01-02'), (?, 'AUDIT_REQUESTED', 'system:inbox', '2026-01-03')").run(company.key, company.key);
  const audit = { kind: 'audit_report', subject: 'Your website review', text: 'Hello team,\n\nText.\n\nKind regards,\nOskar', status: 'CONTENT_READY', window: { state: 'OPTIONAL_OSKAR_REVIEW' } };
  const view = () => ({ messages: [audit] }) as unknown as MessagesView;
  const run = (state: ControlState = open) => dispatchFollowUp({ pilot: PILOT_NORMAL, db, records: [company], view, state, mailer });
  assert.equal((await run()).sent, null, 'inside the 24 h window');
  audit.window.state = 'READY_FOR_QUEUE';
  assert.equal((await run({ ...open, outreach: false })).sent, null);
  assert.equal((await run()).sent, company.key);
  assert.equal((await run()).sent, null);
  assert.equal(sent.length, 1);
  const reply = ingestInbound(db, [company], { message_id: '<user104@talbren.fictional>', in_reply_to: '<m1@tidyrow>', from: 'info@talbren.fictional', subject: 'Re: review', text: 'How much would it cost?', received_at: '2026-01-04T10:00:00.000Z', brand: 'TIDYROW' }, new Date('2026-01-04T10:01:00Z'));
  assert.deepEqual([reply.company_key, reply.classification], [company.key, 'PRICE_QUESTION']);
  // Odpowiedź klienta nie jest wysyłana automatycznie, nawet po 24 h i przy otwartych przełącznikach.
  assert.equal((await run()).sent, null, 'a ready client reply waits for a person to send it');
  assert.equal(sent.length, 1);
  const bounce = ingestInbound(db, [company], { message_id: '<b1@ionos>', from: 'mailer@bounces.test', subject: 'Undelivered mail', text: 'Could not deliver to info@talbren.fictional', received_at: '2026-01-05T10:00:00.000Z', brand: 'TIDYROW' }, new Date('2026-01-05T10:01:00Z'));
  assert.deepEqual([bounce.company_key, bounce.classification], [company.key, 'BOUNCE']);
});
