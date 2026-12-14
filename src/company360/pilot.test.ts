import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../db/db.js';
import { documentHash, policyDocument, recordApproval, recordSubscriber } from '../compliance/outreach-policy.js';
import { setMailState } from '../inbox/mailbox.js';
import { dispatchFirstContact, type Mailer } from './dispatch.js';
import { pilotFromEnv, PILOT_NORMAL, type PilotConfig } from './pilot.js';
import { recordEmailEvidence } from './email-evidence-fixture.js';
import type { ControlState } from './control.js';
import type { Company360 } from './aggregate.js';
import type { MessagesView } from './message-store.js';

const EASY_CLEAN = 'candidate:46ddb01b-6ec9-42be-be11-aff9aac294aa';
const KIND_CARE = 'candidate:7239407c-d9f0-4549-ba0b-11a48d622392';
const THIRD = 'candidate:11111111-2222-3333-4444-555555555555';
const SABS = 'company:a30207a2-e2e0-4797-98cd-121b3fb58e64';

const open = { outreach: true, auto_send: true, business_hours: { open: true, next: null } } as unknown as ControlState;
const pilotOn = (...keys: string[]): PilotConfig => ({ mode: 'PILOT', allowlist: new Set(keys) });

/** Firma gotowa do pierwszego kontaktu (READY_FOR_QUEUE, MESSAGE_READY, adres z dowodem). */
function ready(key: string, email: string): Company360 {
  return {
    key, name: { legal: key, trading: null }, category: 'Cleaning', presence: 'EMAIL ONLY', flags: [],
    ids: { linkaro_company_ids: [], candidate_ids: [key], lead_ids: [], tidyrow_firm_ids: [], ch_number: null, aliases: [] },
    contact: { email, website: null, facebook: null, instagram: null, contact_form: null, phone: null, location: 'Aberdeen', verification: null },
    lead: null, conflicts: [], linkaro_hold: false, manual: null, discovery: { sources: ['companies_house'] },
    next_action: { code: 'MESSAGE_READY' }, flags_list: [],
  } as unknown as Company360;
}

const view = () => ({ messages: [{ kind: 'website_review', subject: 'Hello', text: 'Hello team,\n\nText.\n\nKind regards,\nOskar', window: { state: 'READY_FOR_QUEUE' } }] }) as unknown as MessagesView;

/** Wszystkie globalne bramki otwarte (policy, privacy, CORPORATE), tak jak w produkcji po zatwierdzeniu. */
function gatesOpen(): DatabaseSync {
  const db = openDatabase(':memory:');
  recordApproval(db, { reviewer: 'A Reviewer', role: 'solicitor', reviewed_at: '2026-01-02', reference: 'REF-1', includes_linkaro: false, document_hash: documentHash(policyDocument()) }, 'Oskar');
  setMailState(db, 'privacy_ok', new Date().toISOString());
  return db;
}

function addCompany(db: DatabaseSync, record: Company360) {
  recordSubscriber(db, record.key, 'CORPORATE', 'Companies House entry', 'Oskar', new Date());
  recordEmailEvidence(db, record.key, record.contact.email ?? '');
}

function insertInbound(db: DatabaseSync, companyKey: string | null, classification: string, from = '', body = 'x') {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO inbound_messages (message_id, in_reply_to, brand, from_address, from_name, subject, body_text, attachments, received_at, company_key, match_method,
    classification, confidence, return_date, action, needs_damian, reply_subject, reply_text, reply_review, reply_ready, created_at)
    VALUES (?, NULL, 'TIDYROW', ?, NULL, 'x', ?, '[]', ?, ?, 'EMAIL', ?, 1, NULL, 'TEST', 0, NULL, NULL, NULL, 0, ?)`)
    .run(`<${Math.random()}@test>`, from, body, now, companyKey, classification, now);
}

function recorder() {
  const sent: string[] = [];
  const mailer: Mailer = { verify: async () => {}, send: async (mail) => { sent.push(mail.to); return { messageId: `<${sent.length}@tidyrow>` }; } };
  return { sent, mailer };
}

test('restart without pilot variables is FAIL-CLOSED: zero sends, never the normal queue', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  const unset = pilotFromEnv({});
  assert.equal(unset.mode, 'FAIL_CLOSED');
  assert.deepEqual(await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: unset }), { sent: null, blocked: `PILOT_FAIL_CLOSED: ${unset.mode === 'FAIL_CLOSED' ? unset.reason : ''}` });
  assert.equal(pilotFromEnv({ TIDYROW_PILOT_MODE: '   ' }).mode, 'FAIL_CLOSED');
  assert.equal(sent.length, 0);
});

test('explicit NORMAL mode keeps the normal gated queue: a READY firm is sent', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  assert.deepEqual(pilotFromEnv({ TIDYROW_PILOT_MODE: 'normal' }), PILOT_NORMAL);
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: PILOT_NORMAL })).sent, EASY_CLEAN);
  assert.deepEqual(sent, ['office@valros.fictional']);
});

test('1. Easy Clean with every gate PASS may be dispatched under the pilot', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: pilotOn(EASY_CLEAN, KIND_CARE) })).sent, EASY_CLEAN);
  assert.equal(sent.length, 1);
});

test('2. Kind Care with every gate PASS may be dispatched under the pilot', async () => {
  const db = gatesOpen();
  const kind = ready(KIND_CARE, 'info@corros.fictional');
  addCompany(db, kind);
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [kind], view, state: open, mailer, pilot: pilotOn(EASY_CLEAN, KIND_CARE) })).sent, KIND_CARE);
  assert.deepEqual(sent, ['info@corros.fictional']);
});

test('3. a third READY company is never sent; the allowlisted one still goes and only it', async () => {
  const db = gatesOpen();
  const third = ready(THIRD, 'hello@third.example');
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, third);
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  const only = await dispatchFirstContact({ db, records: [third], view, state: open, mailer, pilot: pilotOn(EASY_CLEAN, KIND_CARE) });
  assert.deepEqual(only, { sent: null, blocked: 'PILOT_NOT_ALLOWLISTED' });
  const both = await dispatchFirstContact({ db, records: [third, easy], view, state: open, mailer, pilot: pilotOn(EASY_CLEAN, KIND_CARE) });
  assert.equal(both.sent, EASY_CLEAN);
  assert.deepEqual(sent, ['office@valros.fictional'], 'the third company never received a message');
});

test('4. SABs cannot enter the allowlist: the configuration fails closed', async () => {
  assert.equal(pilotFromEnv({ TIDYROW_PILOT_MODE: 'pilot', TIDYROW_PILOT_ALLOWLIST: `${EASY_CLEAN},${SABS}` }).mode, 'FAIL_CLOSED');
  const db = gatesOpen();
  const sabs = ready(SABS, 'sales@mirros.fictional');
  addCompany(db, sabs);
  const { sent, mailer } = recorder();
  const result = await dispatchFirstContact({ db, records: [sabs], view, state: open, mailer, pilot: pilotFromEnv({ TIDYROW_PILOT_MODE: 'pilot', TIDYROW_PILOT_ALLOWLIST: `${EASY_CLEAN},${SABS}` }) });
  assert.equal(result.sent, null);
  assert.equal(sent.length, 0);
  const notListed = await dispatchFirstContact({ db, records: [sabs], view, state: open, mailer, pilot: pilotOn(EASY_CLEAN, KIND_CARE) });
  assert.deepEqual(notListed, { sent: null, blocked: 'PILOT_NOT_ALLOWLISTED' });
});

test('5. allowlisted but suppressed (client said do not contact): blocked, zero sends', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  insertInbound(db, EASY_CLEAN, 'DO_NOT_CONTACT', 'office@valros.fictional');
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: pilotOn(EASY_CLEAN, KIND_CARE) })).sent, null);
  assert.equal(sent.length, 0);
});

test('6. allowlisted but previous contact (LINKARO or Tidyrow): blocked, zero sends', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  const linkaro = { ...easy, linkaro_contacted: '2026-12-08' } as Company360;
  assert.deepEqual(await dispatchFirstContact({ db, records: [linkaro], view, state: open, mailer, pilot: pilotOn(EASY_CLEAN, KIND_CARE) }),
    { sent: null, blocked: 'PILOT: wcześniejszy kontakt LINKARO' });
  db.prepare("INSERT INTO outbound_messages (ref, company_key, kind, recipient, subject, body_text, status, message_id, created_at) VALUES ('t', ?, 'website_review', 'x', 's', 'b', 'SENT', '<m>', ?)")
    .run(EASY_CLEAN, new Date().toISOString());
  assert.deepEqual(await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: pilotOn(EASY_CLEAN, KIND_CARE) }),
    { sent: null, blocked: 'PILOT: wcześniejsza wysyłka (ryzyko duplikatu)' });
  assert.equal(sent.length, 0);
});

test('7. allowlisted but a reply arrived before dispatch: blocked, zero sends', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  insertInbound(db, EASY_CLEAN, 'INTERESTED', 'office@valros.fictional');
  const { sent, mailer } = recorder();
  assert.deepEqual(await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: pilotOn(EASY_CLEAN, KIND_CARE) }),
    { sent: null, blocked: 'PILOT: odpowiedź klienta przed wysyłką' });
  assert.equal(sent.length, 0);
});

test('8. allowlisted but the address bounced: blocked, zero sends', async () => {
  const db = gatesOpen();
  const kind = ready(KIND_CARE, 'info@corros.fictional');
  addCompany(db, kind);
  insertInbound(db, KIND_CARE, 'BOUNCE', 'mailer-daemon@example', 'Delivery failed for info@corros.fictional');
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [kind], view, state: open, mailer, pilot: pilotOn(EASY_CLEAN, KIND_CARE) })).sent, null);
  assert.equal(sent.length, 0);
});

test('9. broken or missing pilot configuration fails closed: zero sends', async () => {
  const cases: Record<string, string | undefined>[] = [
    {},
    { TIDYROW_PILOT_ALLOWLIST: EASY_CLEAN },
    { TIDYROW_PILOT_MODE: 'pilot' },
    { TIDYROW_PILOT_MODE: 'pilot', TIDYROW_PILOT_ALLOWLIST: '' },
    { TIDYROW_PILOT_MODE: 'pilot', TIDYROW_PILOT_ALLOWLIST: 'easy-clean' },
    { TIDYROW_PILOT_MODE: 'pilot', TIDYROW_PILOT_ALLOWLIST: `${EASY_CLEAN},${EASY_CLEAN}` },
    { TIDYROW_PILOT_MODE: 'yes', TIDYROW_PILOT_ALLOWLIST: EASY_CLEAN },
  ];
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  for (const env of cases) {
    const config = pilotFromEnv(env);
    assert.equal(config.mode, 'FAIL_CLOSED', JSON.stringify(env));
    assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: config })).sent, null);
  }
  assert.equal(sent.length, 0);
});

// ---- Tryb NORMAL: jawny, nigdy domyślny. Gates bezpieczeństwa działają tak samo jak w pilocie, bez allowlisty.

const withState = (patch: Partial<ControlState>) => ({ ...open, ...patch }) as unknown as ControlState;
const closedHours = withState({ business_hours: { open: false, next: null } } as Partial<ControlState>);

function insertFirstContact(db: DatabaseSync, companyKey: string, at: string) {
  db.prepare("INSERT INTO first_contact_sends (company_key, kind, status, message_id, created_at) VALUES (?, 'website_review', 'SENT', ?, ?)")
    .run(companyKey, `<${Math.random()}@test>`, at);
}

test('NORMAL: restart without a mode is FAIL_CLOSED: zero sends', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  assert.equal(pilotFromEnv({}).mode, 'FAIL_CLOSED');
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: pilotFromEnv({}) })).sent, null);
  assert.equal(sent.length, 0);
});

test('NORMAL: invalid or legacy mode values are FAIL_CLOSED: zero sends', async () => {
  for (const value of ['on', 'off', 'yes', 'auto', 'normal ']) {
    const mode = pilotFromEnv({ TIDYROW_PILOT_MODE: value === 'normal ' ? 'normal' : value });
    if (value === 'normal ') { assert.equal(mode.mode, 'NORMAL'); continue; }
    assert.equal(mode.mode, 'FAIL_CLOSED', value);
  }
});

test('NORMAL + AUTO-SEND OFF: zero sends', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: withState({ auto_send: false }), mailer, pilot: PILOT_NORMAL })).sent, null);
  assert.equal(sent.length, 0);
});

test('NORMAL + OUTREACH STOP: zero sends', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: withState({ outreach: false }), mailer, pilot: PILOT_NORMAL })).sent, null);
  assert.equal(sent.length, 0);
});

test('NORMAL + a gate failing (no policy approval): zero sends', async () => {
  const db = openDatabase(':memory:');
  setMailState(db, 'privacy_ok', new Date().toISOString());
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: PILOT_NORMAL })).sent, null);
  assert.equal(sent.length, 0);
});

test('NORMAL + every gate PASS: a READY firm is eligible', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: PILOT_NORMAL })).sent, EASY_CLEAN);
  assert.equal(sent.length, 1);
});

test('NORMAL: the e-mail has only PROBABLE evidence (a verified phone is not enough) → zero sends', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  recordSubscriber(db, easy.key, 'CORPORATE', 'Companies House entry', 'Oskar', new Date());
  recordEmailEvidence(db, easy.key, 'office@valros.fictional', 'PROBABLE');
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: PILOT_NORMAL })).sent, null);
  assert.equal(sent.length, 0);
});

test('NORMAL: previous contact (LINKARO) → zero sends', async () => {
  const db = gatesOpen();
  const linkaro = { ...ready(EASY_CLEAN, 'office@valros.fictional'), linkaro_contacted: '2026-11-01T10:00:00.000Z' } as Company360;
  addCompany(db, linkaro);
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [linkaro], view, state: open, mailer, pilot: PILOT_NORMAL })).sent, null);
  assert.equal(sent.length, 0);
});

test('NORMAL: a reply before dispatch → zero sends', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  insertInbound(db, EASY_CLEAN, 'INTERESTED', 'office@valros.fictional');
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: PILOT_NORMAL })).sent, null);
  assert.equal(sent.length, 0);
});

test('NORMAL: UNCERTAIN reply → zero automatic messages', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  insertInbound(db, EASY_CLEAN, 'UNCERTAIN', 'office@valros.fictional');
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: PILOT_NORMAL })).sent, null);
  assert.equal(sent.length, 0);
});

test('NORMAL: suppression (do not contact) → zero sends', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  insertInbound(db, EASY_CLEAN, 'DO_NOT_CONTACT', 'office@valros.fictional');
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: PILOT_NORMAL })).sent, null);
  assert.equal(sent.length, 0);
});

test('NORMAL: duplicate (already sent to this firm) → zero sends', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  insertFirstContact(db, EASY_CLEAN, '2026-12-01T10:00:00.000Z');
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: PILOT_NORMAL })).sent, null);
  assert.equal(sent.length, 0);
});

test('NORMAL: daily limit (3 first contacts today) reached → zero sends', async () => {
  const db = gatesOpen();
  const today = new Date().toISOString();
  for (const key of [THIRD, 'candidate:22222222-2222-3333-4444-555555555555', 'candidate:33333333-2222-3333-4444-555555555555']) insertFirstContact(db, key, today);
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: open, mailer, pilot: PILOT_NORMAL })).sent, null);
  assert.equal(sent.length, 0);
});

test('NORMAL: outside contact hours → zero sends', async () => {
  const db = gatesOpen();
  const easy = ready(EASY_CLEAN, 'office@valros.fictional');
  addCompany(db, easy);
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [easy], view, state: closedHours, mailer, pilot: PILOT_NORMAL })).sent, null);
  assert.equal(sent.length, 0);
});

test('NORMAL: SABs stays blocked by the denylist → zero sends', async () => {
  const db = gatesOpen();
  const sabs = ready(SABS, 'info@sabs.example');
  addCompany(db, sabs);
  const { sent, mailer } = recorder();
  assert.equal((await dispatchFirstContact({ db, records: [sabs], view, state: open, mailer, pilot: PILOT_NORMAL })).sent, null);
  assert.equal(sent.length, 0);
});
