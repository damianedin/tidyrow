import { PILOT_NORMAL } from './pilot.js';
import { recordEmailEvidence } from './email-evidence-fixture.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { classify, ingestInbound, listInbound, replyText, type InboundInput } from './inbox.js';
import { recordFunnel } from './funnel.js';
import { currentHold } from './holds.js';
import { currentPolicy, documentHash, eligibility, isSuppressed, policyDocument, recordApproval, recordSubscriber } from '../compliance/outreach-policy.js';
import { setMailState } from '../inbox/mailbox.js';
import { dispatchFirstContact, dispatchFollowUp, type Mailer, type OutboundMail } from './dispatch.js';
import type { ControlState } from './control.js';
import { channelOf, followUpFor, followUpAction, lifecycleConversation } from './lifecycle-store.js';
import { followUpState, intentOf, opportunityChannel, FOLLOW_UP_DAYS, type FollowUpFacts } from './lifecycle.js';
import { messagesFor } from './message-store.js';
import { reviewCommunication, type ReviewFacts } from './communication-review.js';
import type { Company360 } from './aggregate.js';
import type { NextAction } from './next-action.js';
import type { DatabaseSync } from 'node:sqlite';

const DAY = 86_400_000;
const SENT = new Date('2026-12-01T10:00:00.000Z');
const at = (ms: number) => new Date(SENT.getTime() + ms);
const iso = (ms: number) => at(ms).toISOString();

/** Firma bez strony z adresem e-mail, pierwszy kontakt wysłany w SENT (fixture). */
const firm = (email = 'one@firm.example'): Company360 => ({
  key: 'lead:1', name: { legal: 'Firm 1 Ltd', trading: null }, category: 'Plumbing', presence: 'EMAIL ONLY', flags: ['WEBSITE_NOT_FOUND'],
  ids: { linkaro_company_ids: [], candidate_ids: [], lead_ids: ['1'], tidyrow_firm_ids: [], ch_number: null, aliases: [] },
  contact: { email, website: null, facebook: null, instagram: null, contact_form: null, phone: null, location: 'Leeds', verification: null },
  lead: { reasons: ['NO_WEBSITE'], package: 'rebuild', price_from: 995, recommended_service: 'new_website' },
  conflicts: [], linkaro_hold: false, manual: null, discovery: { sources: ['companies_house'] },
} as unknown as Company360);

function setup(email?: string) {
  const db = openDatabase(':memory:');
  const record = firm(email);
  recordSubscriber(db, record.key, 'CORPORATE', 'Companies House entry', 'Oskar', SENT);
  recordEmailEvidence(db, record.key, record.contact.email!);
  recordFunnel(db, record.key, record.ids, 'FIRST_CONTACT_SENT', 'Oskar', SENT, { first: true, audit: false, website: false });
  return { db, record, records: [record] };
}

const mail = (id: string, text: string, extra: Partial<InboundInput> = {}): InboundInput =>
  ({ message_id: `<${id}@x>`, from: 'One <one@firm.example>', subject: 'Re: A website for Firm 1 Ltd', text, received_at: iso(3 * DAY), brand: 'TIDYROW', ...extra });

const stateAt = (db: DatabaseSync, record: Company360, ms: number) => followUpFor(db, record, at(ms)).decision;

test('intent mapping: every required intent is reachable and UNCERTAIN is the only human exception', () => {
  const of = (text: string, extra: Partial<InboundInput> = {}) => classify(mail('c', text, extra), null).classification;
  assert.equal(of('We already have a website, thanks.'), 'HAS_WEBSITE_ALREADY');
  assert.equal(of("We're happy with our website, thank you."), 'HAS_WEBSITE_ALREADY', 'not confused with NOT_INTERESTED');
  assert.equal(of('Wrong person, please contact Jane in marketing.'), 'WRONG_RECIPIENT');
  assert.equal(of('We need a new website, can you help?'), 'WEBSITE_INTERESTED');
  assert.equal(of('Yes, we would be interested.'), 'INTERESTED');
  assert.equal(of('Could you call me on Tuesday?'), 'CALL_REQUEST');
  assert.equal(intentOf('GENERAL_INTEREST'), 'INTERESTED');
  assert.equal(intentOf('UNRELATED'), null);
  const { db, record, records } = setup();
  const price = ingestInbound(db, records, mail('q', 'What would this cost?'), at(3 * DAY));
  const row = listInbound(db).find((item) => item.id === price.id)!;
  assert.equal(row.classification, 'PRICE_QUESTION');
  assert.equal(row.needs_damian, false, 'a price question is an action item, not the Oskar exception');
  const unclear = ingestInbound(db, records, mail('u', 'Hmm, not sure what you mean by this?', {}), at(3 * DAY + 1000));
  const unsure = listInbound(db).find((item) => item.id === unclear.id)!;
  assert.equal(unsure.classification, 'QUESTION');
  assert.equal(unsure.needs_damian, false, 'a question is an action item, not the Oskar exception');
  void record;
});

test('no reply for 7 full days: exactly one follow-up is prepared (boundary at 7 × 24 h)', () => {
  const { db, record } = setup();
  assert.equal(stateAt(db, record, 6 * DAY + 23 * 3_600_000 + 59 * 60_000).state, 'SCHEDULED', '6 days 23 h 59 min is not yet due');
  const view = followUpFor(db, record, at(FOLLOW_UP_DAYS * DAY));
  assert.equal(view.decision.state, 'FOLLOW_UP_READY_FOR_QUEUE');
  assert.equal(view.decision.due_at, iso(FOLLOW_UP_DAYS * DAY));
  assert.ok(view.draft, 'one draft is prepared');
  assert.equal(view.draft!.status, 'CONTENT_READY');
  assert.doesNotMatch(view.draft!.text, /£|proposal|price|quote/i);
  assert.match(view.draft!.text, /Do you already have a website/);
  assert.equal(followUpState({ first_sent_at: null, replies: [], stop: null, gates_pass: true, recontacted: false, follow_up_sent_at: null }, at(30 * DAY)).state, 'NONE');
});

test('a reply before day 7 cancels the follow-up, and nothing is prepared afterwards', () => {
  const { db, record, records } = setup();
  ingestInbound(db, records, mail('r1', 'Thanks for getting in touch. Could you tell us more about this?'), at(2 * DAY));
  const view = followUpFor(db, record, at(8 * DAY));
  assert.equal(view.decision.state, 'CANCELLED_BY_REPLY');
  assert.equal(view.draft, null);
});

test('INTERESTED gets no generic follow-up (it is cancelled by the reply, not sent later)', () => {
  const { db, record, records } = setup();
  ingestInbound(db, records, mail('i1', 'Yes, we are interested. Please send the details.'), at(1 * DAY));
  const view = followUpFor(db, record, at(10 * DAY));
  assert.equal(view.decision.state, 'CANCELLED_BY_REPLY');
  assert.equal(view.draft, null);
});

test('DO_NOT_CONTACT suppresses the address and cancels any follow-up', () => {
  const { db, record, records } = setup();
  ingestInbound(db, records, mail('dnc', 'Please remove us from your list.'), at(1 * DAY));
  assert.equal(currentHold(db, record.key, record.ids, at(10 * DAY)), 'DO_NOT_CONTACT');
  const view = followUpFor(db, record, at(10 * DAY));
  assert.equal(view.decision.state, 'STOPPED');
  assert.equal(view.draft, null);
});

test('NOT_INTERESTED closes the opportunity without suppressing the address', () => {
  const { db, record, records } = setup();
  ingestInbound(db, records, mail('no', 'No thanks, we are not interested.'), at(1 * DAY));
  assert.equal(currentHold(db, record.key, record.ids, at(10 * DAY)), null, 'no contact block for a plain “not interested”');
  const view = followUpFor(db, record, at(10 * DAY));
  assert.equal(view.decision.state, 'STOPPED');
  assert.match(view.decision.reason, /NOT_INTERESTED/);
  assert.equal(view.draft, null);
  const closed = db.prepare("SELECT count(*) AS n FROM lifecycle_events WHERE event = 'CLOSED_NOT_INTERESTED'").get() as { n: number };
  assert.equal(closed.n, 1);
});

test('HAS_WEBSITE_ALREADY leaves the new-website sequence', () => {
  const { db, record, records } = setup();
  const result = ingestInbound(db, records, mail('hw', 'We already have a website, thanks.'), at(1 * DAY));
  assert.equal(result.classification, 'HAS_WEBSITE_ALREADY');
  assert.equal(result.needs_damian, false);
  assert.equal(followUpFor(db, record, at(10 * DAY)).decision.state, 'STOPPED');
  assert.equal(listInbound(db).find((item) => item.id === result.id)!.reply, null, 'no reply is drafted');
});

test('BOUNCE marks the address dead: no follow-up and no reply to it', () => {
  const { db, record, records } = setup();
  const sentRow = { ref: 'first:lead:1', company_key: 'lead:1', kind: 'website_build', recipient: 'one@firm.example', subject: 'A website', body_text: 'Hello', status: 'SENT', message_id: 'first@x', created_at: iso(0) };
  db.prepare('INSERT INTO outbound_messages (ref, company_key, kind, recipient, subject, body_text, status, message_id, created_at) VALUES (@ref, @company_key, @kind, @recipient, @subject, @body_text, @status, @message_id, @created_at)').run(sentRow);
  const bounce = ingestInbound(db, records, { message_id: '<bounce1@x>', in_reply_to: '<first@x>', from: 'MAILER-DAEMON@mail.example', subject: 'Undeliverable: A website', text: 'Could not deliver to one@firm.example', received_at: iso(2 * DAY), brand: 'TIDYROW' }, at(2 * DAY));
  assert.equal(bounce.classification, 'BOUNCE');
  assert.equal(bounce.needs_damian, false, 'a bounce is not a Oskar decision');
  const view = followUpFor(db, record, at(10 * DAY));
  assert.equal(view.decision.state, 'STOPPED');
  assert.equal(view.draft, null);
});

test('out of office: no loop, no reply draft, not counted as a reply', () => {
  const { db, record, records } = setup();
  const outboundBefore = (db.prepare('SELECT count(*) AS n FROM outbound_messages').get() as { n: number }).n;
  const ooo = ingestInbound(db, records, mail('ooo', 'I am out of the office until Monday 14 December. I will reply when I am back.', { auto_submitted: true, subject: 'Out of office: A website for Firm 1 Ltd' }), at(1 * DAY));
  assert.equal(ooo.classification, 'OUT_OF_OFFICE');
  assert.equal(listInbound(db).find((item) => item.id === ooo.id)!.reply, null, 'no auto reply draft');
  assert.equal((db.prepare('SELECT count(*) AS n FROM outbound_messages').get() as { n: number }).n, outboundBefore, 'nothing is sent or queued');
  const view = followUpFor(db, record, at(FOLLOW_UP_DAYS * DAY));
  assert.notEqual(view.decision.state, 'CANCELLED_BY_REPLY', 'OOO is not an answer');
  assert.equal(view.decision.state, 'FOLLOW_UP_READY_FOR_QUEUE', 'the single follow-up still comes after 7 days');
});

test('second no-response stops: after the one follow-up and 7 more days the sequence closes', () => {
  const { db, record } = setup();
  db.prepare("INSERT INTO lifecycle_events (company_key, event, source, decided_by, created_at) VALUES ('lead:1', 'FOLLOW_UP_SENT', 'test', 'Oskar', ?)").run(iso(FOLLOW_UP_DAYS * DAY));
  assert.equal(followUpFor(db, record, at(FOLLOW_UP_DAYS * DAY + DAY)).decision.state, 'FOLLOW_UP_SENT');
  const closed = followUpFor(db, record, at(FOLLOW_UP_DAYS * DAY + FOLLOW_UP_DAYS * DAY));
  assert.equal(closed.decision.state, 'NO_RESPONSE_CLOSED');
  assert.equal(closed.draft, null, 'never a second follow-up');
  const action = followUpAction({} as NextAction, closed);
  assert.equal(action?.code, 'NO_RESPONSE_CLOSED');
});

test('recontacted firm and failed gates never get a follow-up', () => {
  const base: FollowUpFacts = { first_sent_at: iso(0), replies: [], stop: null, gates_pass: true, recontacted: false, follow_up_sent_at: null };
  assert.equal(followUpState({ ...base, recontacted: true }, at(10 * DAY)).state, 'STOPPED');
  assert.equal(followUpState({ ...base, gates_pass: false }, at(10 * DAY)).state, 'STOPPED');
  assert.equal(followUpState(base, at(10 * DAY)).state, 'FOLLOW_UP_READY_FOR_QUEUE');
});

test('the timeline shows the follow-up chronologically, with prepared text and the send block', () => {
  const { db, record, records } = setup();
  ingestInbound(db, records, mail('tl', 'Thanks. Could you send more details?'), at(1 * DAY));
  const timeline = lifecycleConversation(db, record, at(FOLLOW_UP_DAYS * DAY));
  const labels = timeline.map((entry) => entry.label);
  assert.ok(labels.includes('Follow-up (przygotowany)') === false, 'a reply cancels the follow-up');
  assert.ok(timeline.some((entry) => entry.who === 'CLIENT'));
  const quiet = setup();
  const prepared = lifecycleConversation(quiet.db, quiet.record, at(FOLLOW_UP_DAYS * DAY)).find((entry) => entry.label === 'Follow-up (przygotowany)');
  assert.ok(prepared);
  assert.match(prepared!.state, /PRZYGOTOWANE · NIEWYSŁANE/);
  assert.match(prepared!.text, /Do you already have a website/);
  const sorted = lifecycleConversation(quiet.db, quiet.record, at(FOLLOW_UP_DAYS * DAY));
  assert.deepEqual(sorted.map((entry) => entry.at), [...sorted.map((entry) => entry.at)].sort());
});

test('first contact for a firm with no website and an email: passes review, offers the 24 h window, makes no absolute claim', () => {
  const db = openDatabase(':memory:');
  const record = { ...firm(), key: 'lead:9', ids: { ...firm().ids, lead_ids: ['9'] } } as Company360;
  recordSubscriber(db, record.key, 'CORPORATE', 'Companies House entry', 'Oskar', SENT);
  const view = messagesFor(db, record, null, { claimUrl: null, senderName: 'Oskar' }, SENT);
  const first = view.messages.find((item) => item.kind === 'website_build');
  assert.ok(first, 'a first-contact draft exists for a firm with an email and no website');
  assert.notEqual(first!.channel, 'facebook_manual', 'the email route, not Messenger');
  assert.equal(first!.status, 'CONTENT_READY');
  assert.ok(first!.window, 'the optional 24 h review window is offered');
  assert.doesNotMatch(first!.text, /£|audit|score/i);
  assert.match(first!.text, /Do you already have a website/);
  assert.equal(first!.review.verdict, 'READY_FOR_OSKAR_REVIEW');
  assert.equal(opportunityChannel({ has_website: false, email_route: 'EMAIL' }), 'EMAIL_PRIMARY');
  assert.equal(opportunityChannel({ has_website: false, email_route: 'FACEBOOK_MANUAL' }), 'NOT_EMAIL');
  assert.equal(opportunityChannel({ has_website: true, email_route: 'EMAIL' }), 'NOT_EMAIL');
});

test('communication review fails the absolute “you have no website” claim and accepts the question form', () => {
  const facts: ReviewFacts = { kind: 'website_build', company_names: ['Firm 1'], website_host: null, audit: null, confirmed_findings: [], unconfirmed_findings: [], explanation_lines: [], price: null, pre_audit_price: null };
  const bad = reviewCommunication('A website for Firm 1', 'Hello Firm 1 team,\n\nYou do not have a website, so customers cannot find you.\n\nKind regards,\nOskar\nTidyrow', facts);
  assert.equal(bad.verdict, 'NEEDS_REVISION');
  assert.ok(bad.checks.some((check) => check.status === 'FAIL' && /absolutne/.test(check.detail)));
  const good = reviewCommunication('A website for Firm 1', 'Hello Firm 1 team,\n\nDo you already have a website for the business? If not, have you ever considered one?\n\nKind regards,\nOskar\nTidyrow', facts);
  assert.equal(good.verdict, 'READY_FOR_OSKAR_REVIEW');
  assert.equal(replyText('Thanks\n> quoted line'), 'Thanks');
});

/** Wysyłka follow-upu: wszystkie bramki otwarte, a mailer liczy każdą próbę. */
function sendSetup(email?: string) {
  const fixture = setup(email);
  setMailState(fixture.db, 'privacy_ok', iso(0));
  recordApproval(fixture.db, { reviewer: 'A Reviewer', role: 'solicitor', reviewed_at: '2026-01-02', reference: 'REF-1', includes_linkaro: false, document_hash: documentHash(policyDocument()) }, 'Oskar');
  const sent: OutboundMail[] = [];
  const mailer: Mailer = { verify: async () => {}, send: async (mail) => { sent.push(mail); return { messageId: `<f${sent.length}@tidyrow>` }; } };
  return { ...fixture, sent, mailer };
}
const OPEN = { outreach: true, auto_send: true, business_hours: { open: true, next: null } } as unknown as ControlState;
/** Odbicie poczty przypisane do pierwszej wiadomości firmy (jak w teście BOUNCE). */
const bounceTo = (f: { db: DatabaseSync; records: Company360[] }, ms: number) => {
  f.db.prepare("INSERT INTO outbound_messages (ref, company_key, kind, recipient, subject, body_text, status, message_id, created_at) VALUES ('first:lead:1', 'lead:1', 'website_build', 'one@firm.example', 'A website', 'Hello', 'SENT', 'first@x', ?)").run(iso(0));
  return ingestInbound(f.db, f.records, { message_id: `<bounce-${ms}@x>`, in_reply_to: '<first@x>', from: 'MAILER-DAEMON@mail.example', subject: 'Undeliverable: A website', text: 'Could not deliver to one@firm.example', received_at: iso(ms), brand: 'TIDYROW' }, at(ms));
};

const sendAt = (f: ReturnType<typeof sendSetup>, ms: number, state: ControlState = OPEN) => {
  // Potwierdzenie treści strony jest świeże w chwili przebiegu (jak w cyklu), inaczej bramka prywatności blokuje.
  setMailState(f.db, 'privacy_ok', at(ms).toISOString());
  return dispatchFollowUp({ pilot: PILOT_NORMAL, db: f.db, records: f.records, view: (() => ({ messages: [] })) as never, state, mailer: f.mailer, now: at(ms) });
};

test('no reply for 7 full days: the one follow-up goes through the gates and is recorded as sent', async () => {
  const f = sendSetup();
  assert.equal((await sendAt(f, 7 * DAY - 1)).sent, null, 'one millisecond before 7 full days: not yet');
  assert.equal((await sendAt(f, 7 * DAY)).sent, f.record.key);
  assert.deepEqual(f.sent.map((mail) => mail.to), ['one@firm.example']);
  assert.equal(followUpFor(f.db, f.record, at(7 * DAY)).decision.state, 'FOLLOW_UP_SENT');
});

test('a reply exactly before dispatch cancels the follow-up: the generic message never goes out', async () => {
  const f = sendSetup();
  ingestInbound(f.db, f.records, mail('late', 'Yes, please tell us more about the options.', { received_at: iso(7 * DAY - 1000) }), at(7 * DAY - 1000));
  assert.equal((await sendAt(f, 7 * DAY)).sent, null);
  assert.equal(followUpFor(f.db, f.record, at(7 * DAY)).decision.state, 'CANCELLED_BY_REPLY');
  assert.equal(f.sent.length, 0);
});

test('one follow-up maximum: after it goes, silence closes the sequence and no third email is possible', async () => {
  const f = sendSetup();
  assert.equal((await sendAt(f, 7 * DAY)).sent, f.record.key);
  assert.equal((await sendAt(f, 7 * DAY + 1)).sent, null);
  assert.equal((await sendAt(f, 14 * DAY)).sent, null);
  assert.equal((await sendAt(f, 30 * DAY)).sent, null);
  assert.equal(followUpFor(f.db, f.record, at(14 * DAY)).decision.state, 'NO_RESPONSE_CLOSED');
  assert.equal(f.sent.length, 1);
});

test('bounce cancels the follow-up, marks the address dead and never tries it again', async () => {
  const f = sendSetup();
  assert.equal(bounceTo(f, 2 * DAY).classification, 'BOUNCE');
  assert.equal((await sendAt(f, 7 * DAY)).sent, null);
  assert.equal(f.sent.length, 0);
  assert.equal(followUpFor(f.db, f.record, at(7 * DAY)).decision.state, 'STOPPED');
});

test('do not contact: suppression cancels the follow-up and nothing is sent', async () => {
  const f = sendSetup();
  ingestInbound(f.db, f.records, mail('dnc-f', 'Please remove us from your list.'), at(1 * DAY));
  assert.equal((await sendAt(f, 7 * DAY)).sent, null);
  assert.equal(f.sent.length, 0);
});

test('OUTREACH STOP: prepare and review still work, but zero messages are sent', async () => {
  const f = sendSetup();
  assert.equal((await sendAt(f, 7 * DAY, { ...OPEN, outreach: false })).sent, null);
  assert.equal(f.sent.length, 0);
  const view = followUpFor(f.db, f.record, at(7 * DAY));
  assert.equal(view.decision.state, 'FOLLOW_UP_READY_FOR_QUEUE');
  assert.equal(view.draft?.status, 'CONTENT_READY');
  assert.match(view.send_blocked_by ?? '', /STOP/);
});

test('AUTO-SEND OFF: zero messages are sent even when everything else is ready', async () => {
  const f = sendSetup();
  assert.equal((await sendAt(f, 7 * DAY, { ...OPEN, auto_send: false })).sent, null);
  assert.equal(f.sent.length, 0);
});

test('an unknown reply goes to Oskar and cancels the generic follow-up', async () => {
  const f = sendSetup();
  const unknown = ingestInbound(f.db, f.records, mail('unk', "Please don't send the audit."), at(2 * DAY));
  assert.equal(unknown.classification, 'UNCERTAIN');
  assert.equal(unknown.needs_damian, true);
  assert.equal((await sendAt(f, 7 * DAY)).sent, null);
  const decision = followUpFor(f.db, f.record, at(7 * DAY)).decision;
  assert.equal(decision.state, 'CANCELLED_BY_REPLY');
  assert.equal(decision.needs_damian, true, 'UNCERTAIN keeps the conversation open for Oskar, it is not closed silently');
  assert.match(lifecycleConversation(f.db, f.record, at(7 * DAY)).map((entry) => entry.state).join('\n'), /NEEDS OSKAR/);
});

test('UNCERTAIN reply: follow-up cancelled and NEEDS_OSKAR is true, nothing is sent automatically', async () => {
  const f = sendSetup();
  ingestInbound(f.db, f.records, mail('unc', "Please don't send the audit.", { received_at: iso(2 * DAY) }), at(2 * DAY));
  const view = followUpFor(f.db, f.record, at(7 * DAY));
  assert.equal(view.decision.state, 'CANCELLED_BY_REPLY');
  assert.equal(view.decision.needs_damian, true);
  assert.equal(view.draft, null, 'no generic follow-up draft after a reply');
  assert.match(view.uncertain?.text ?? '', /don't send the audit/, 'the client message is kept for Oskar to read');
  const action = followUpAction({} as NextAction, view);
  assert.equal(action?.code, 'NEEDS_OSKAR');
  assert.match(action?.why ?? '', /Wiadomość klienta: „Please don't send the audit\.”/, 'the reason and the client message are shown next to the action');
  assert.equal((await sendAt(f, 7 * DAY)).sent, null);
  assert.equal(f.sent.length, 0);
});

test('reply chain: company match → intent → lifecycle cancel → reply draft reviewed → after day 7 still nothing new is sent', async () => {
  const f = sendSetup();
  const ingested = ingestInbound(f.db, f.records, mail('chain', 'How much would it cost for this?', { received_at: iso(2 * DAY) }), at(2 * DAY));
  const row = listInbound(f.db, 10).find((item) => item.id === ingested.id)!;
  assert.equal(row.company_key, f.record.key, 'the reply is matched to the same company');
  assert.equal(row.classification, 'PRICE_QUESTION', 'intent is classified from the clean customer text');
  assert.ok(row.reply, 'a reply draft exists');
  assert.notEqual(row.reply.review, '', 'the draft went through Communication Review');
  assert.equal(followUpFor(f.db, f.record, at(7 * DAY)).decision.state, 'CANCELLED_BY_REPLY', 'the generic follow-up is cancelled by the reply');
  assert.ok(lifecycleConversation(f.db, f.record, at(7 * DAY)).some((entry) => /price|cost/i.test(entry.text)), 'the timeline keeps the client message');
  assert.equal((await sendAt(f, 7 * DAY)).sent, null, 'nothing is sent automatically at the follow-up moment');
  assert.equal(f.sent.length, 0);
});

test('INTERNAL TEST: a LINKARO hold makes the firm ineligible, so no automatic send can target it', () => {
  const f = sendSetup();
  const held = { ...f.record, linkaro_hold: true } as Company360;
  assert.equal(isSuppressed(f.db, held, at(0)), true);
  assert.equal(eligibility(f.db, held, currentPolicy(f.db), at(0)).result, 'SUPPRESSED');
});

test('a clear reply (not UNCERTAIN) cancels the follow-up without NEEDS_OSKAR', () => {
  const f = sendSetup();
  ingestInbound(f.db, f.records, mail('clear', 'Yes, we would be interested.', { received_at: iso(2 * DAY) }), at(2 * DAY));
  const decision = followUpFor(f.db, f.record, at(7 * DAY)).decision;
  assert.equal(decision.state, 'CANCELLED_BY_REPLY');
  assert.equal(decision.needs_damian, false);
});

test('EMAIL PRIMARY: one decision for a firm with an email and no website; a bounced address is not EMAIL PRIMARY', () => {
  const f = setup();
  assert.equal(channelOf(f.db, f.record), 'EMAIL_PRIMARY');
  bounceTo(f, 2 * DAY);
  assert.equal(channelOf(f.db, f.record), 'NOT_EMAIL');
});

test('a ready client reply is never sent automatically: 24 h, automation, AUTO-SEND and OUTREACH all open still give zero sends', async () => {
  const f = sendSetup();
  ingestInbound(f.db, f.records, mail('price', 'How much would it cost for this?', { received_at: iso(2 * DAY) }), at(2 * DAY));
  assert.equal(listInbound(f.db, 10).at(0)?.reply?.status, 'CONTENT_READY');
  assert.equal((await sendAt(f, 3 * DAY)).sent, null, 'more than 24 h after the reply');
  assert.equal((await sendAt(f, 7 * DAY)).sent, null, 'and at the follow-up moment');
  assert.equal(f.sent.length, 0);
});

test('a closed opportunity gets no automatic message of any kind, including first contact', async () => {
  const run = async (closeFirst: boolean) => {
    const db = openDatabase(':memory:');
    const record = firm();
    recordSubscriber(db, record.key, 'CORPORATE', 'Companies House entry', 'Oskar', SENT);
    recordEmailEvidence(db, record.key, record.contact.email!);
    setMailState(db, 'privacy_ok', iso(0));
    recordApproval(db, { reviewer: 'A Reviewer', role: 'solicitor', reviewed_at: '2026-01-02', reference: 'REF-1', includes_linkaro: false, document_hash: documentHash(policyDocument()) }, 'Oskar');
    if (closeFirst) db.prepare("INSERT INTO lifecycle_events (company_key, event, source, decided_by, created_at) VALUES ('lead:1', 'CLOSED_NOT_INTERESTED', 'inbox', 'system', ?)").run(iso(0));
    const sent: OutboundMail[] = [];
    const mailer: Mailer = { verify: async () => {}, send: async (mail) => { sent.push(mail); return { messageId: '<c@tidyrow>' }; } };
    const view = (() => ({ messages: [{ kind: 'website_build', subject: 'A website', text: 'Hello team,\n\nText.\n\nKind regards,\nOskar', window: { state: 'READY_FOR_QUEUE' } }] })) as never;
    const open = { outreach: true, auto_send: true, business_hours: { open: true, next: null } } as unknown as ControlState;
    const first = await dispatchFirstContact({ pilot: PILOT_NORMAL, db, records: [{ ...record, next_action: { code: 'MESSAGE_READY' } } as Company360], view, state: open, mailer, now: at(0) });
    const follow = await dispatchFollowUp({ pilot: PILOT_NORMAL, db, records: [record], view, state: open, mailer, now: at(7 * DAY) });
    return { first: first.sent, follow: follow.sent, sent: sent.length };
  };
  assert.deepEqual(await run(false), { first: 'lead:1', follow: null, sent: 1 }, 'control: without the closure the first contact goes');
  assert.deepEqual(await run(true), { first: null, follow: null, sent: 0 }, 'with the closure nothing is sent');
});
