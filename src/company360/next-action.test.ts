import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextAction, type NextActionInput } from './next-action.js';

const base: NextActionInput = {
  now: '2026-12-11T12:00:00.000Z', conflicts: [], own_company: false,
  lead: { status: 'approved', score: 95, decided_at: '2026-12-11T11:55:00.000Z', assessed_at: '2026-12-10T10:00:00.000Z' },
  website: true, build_track: false, in_tidyrow: true,
  audit: { status: 'ok', score: 41, grade: 'D', date: '2026-12-11T11:58:00.000Z' }, queue: null, post_audit: 'final',
  offer_ready: true, package: 'rebuild', price_from: 995, proposal_status: null, report_status: null, work: null, own_comparison: null, contract: null,
};
const freeze = <T>(value: T): T => { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
const next = (patch: Partial<NextActionInput>) => nextAction(freeze({ ...structuredClone(base), ...patch }));

test('MESSAGE_READY needs the e-mail itself verified: a verified phone alone does not make the e-mail ready', () => {
  const sendReady = { readiness: 'CONTACT_READY' as const, reason: 'ok', email_verified: true, send_block: null };
  assert.equal(next({ first_status: 'CONTENT_READY', first_window: 'READY_FOR_QUEUE', contact: sendReady }).code, 'MESSAGE_READY', 'control: verified e-mail is ready');
  assert.equal(next({ first_status: 'CONTENT_READY', first_window: 'READY_FOR_QUEUE', contact: { ...sendReady, email_verified: false } }).code, 'CONTACT_MISSING', 'e-mail only probable');
});

test('MESSAGE_READY means the message is in the send queue: inside the review window it is a system wait, not a task', () => {
  const sendReady = { readiness: 'CONTACT_READY' as const, reason: 'ok', email_verified: true, send_block: null };
  const waiting = next({ first_status: 'CONTENT_READY', first_window: 'OPTIONAL_OSKAR_REVIEW', contact: sendReady });
  assert.equal(waiting.code, 'REVIEW_WINDOW');
  assert.equal(waiting.actor, 'automat');
  assert.notEqual(waiting.code, 'MESSAGE_READY');
});

test('a policy block (previous contact, unclear recipient) is never MESSAGE_READY and never a task for a legitimate contact', () => {
  const sendReady = { readiness: 'CONTACT_READY' as const, reason: 'ok', email_verified: true };
  const prior = next({ first_status: 'CONTENT_READY', contact: { ...sendReady, send_block: { result: 'ALREADY_CONTACTED', reason: 'LINKARO już wysłało' } } });
  assert.equal(prior.code, 'SEND_BLOCKED');
  assert.notEqual(prior.task, 'TASK');
  const review = next({ first_status: 'CONTENT_READY', contact: { ...sendReady, send_block: { result: 'COMPLIANCE_REVIEW_REQUIRED', reason: 'typ odbiorcy nieustalony' } } });
  assert.equal(review.code, 'COMPLIANCE_REVIEW');
});

test('next action: one recommendation from existing facts; human decisions vs waiting; navigation only, nothing sent', () => {
  const lead = next({ lead: { ...base.lead!, status: 'pending' }, in_tidyrow: false, audit: null, post_audit: null, offer_ready: false });
  assert.deepEqual([lead.code, lead.priority, lead.group, lead.button?.section, lead.requires_admin], ['REVIEW_LEAD', 'ACTION_REQUIRED', 'DECYZJE', 'decision', true]);
  assert.match(lead.effect, /Nie zostanie wysłana żadna wiadomość/);

  const handoff = next({ in_tidyrow: false, audit: null, post_audit: null, offer_ready: false });
  assert.deepEqual([handoff.priority, handoff.actor, handoff.button], ['WAITING', 'automat', null], 'automat step: no button pushing manual action');
  assert.equal(next({ in_tidyrow: false, audit: null, offer_ready: false, lead: { ...base.lead!, decided_at: '2026-12-11T09:00:00.000Z' } }).code, 'HANDOFF_STUCK');

  assert.equal(next({ audit: null, post_audit: null, offer_ready: false, queue: { state: 'leased', stage: 'signals', attempts: 0, last_error: null } }).priority, 'WAITING');
  assert.equal(next({ queue: { state: 'failed', stage: 'signals', attempts: 3, last_error: 'timeout' } }).priority, 'CRITICAL');
  assert.equal(next({ audit: { ...base.audit!, status: 'partial' }, post_audit: 'audit_incomplete', offer_ready: false }).code, 'AUDIT_PROBLEM');
  assert.equal(next({ conflicts: ['różne numery Companies House'] }).button?.section, 'identity');

  const proposal = next({});
  assert.deepEqual([proposal.code, proposal.priority, proposal.button?.section], ['REVIEW_MESSAGE', 'ACTION_REQUIRED', 'communication']);
  assert.match(proposal.effect, /Nic nie zostanie wysłane/);
  const approved = next({ first_status: 'APPROVED' });
  assert.equal(approved.code, 'PREPARE_CONTACT', 'approved proposal is never sent automatically');
  assert.match(approved.why, /Niewysłana/);
  assert.equal(approved.blocked, null, "świadomie zatrzymany kontakt nie jest blokadą firmy");

  const legal = next({ contract: { state: 'HUMAN_LEGAL_REVIEW', state_at: null, legal_reviewed: false, draft_matches_latest: true, sow_version: 1, pending_changes: 0, onboarding: null, onboarding_missing: [],
    access: {}, method_reason: null, project: null, work_started_at: null, after_blocked: null, reaudit_pending: false, comparison: null, last_at: null } });
  assert.deepEqual([legal.code, legal.priority, legal.actor], ['TEMPLATE_REVIEW', 'WAITING', 'prawnik']);
  assert.ok(legal.blocked);

  const own = next({ own_company: true, lead: null, work: { completed_at: '2026-12-11T10:00:00Z', last_scored: '2026-12-11T11:00:00Z' }, own_comparison: { before: 73, before_grade: 'B', after: 73, after_grade: 'B', blocked: null } });
  assert.deepEqual([own.code, own.button?.section], ['REVIEW_REPORT', 'before_after']);
  assert.match(own.why, /73\/100 \(B\) → 73\/100 \(B\)/);
  assert.equal(next({ lead: null }).priority, 'COMPLETE', 'outside the sales pipeline: not in my queue');
});

test('błędny adres: najpierw poprawka; ręczna strona bez konfliktu nie tworzy zadania, konflikt tak', () => {
  assert.equal(nextAction({ ...base, website_invalid: true }).code, 'FIX_WEBSITE');
  assert.notEqual(nextAction({ ...base, website_invalid: false, manual_website: 'MANUAL_UNVERIFIED' }).code, 'WEBSITE_VERIFICATION_EXCEPTION');
  assert.equal(nextAction({ ...base, website_invalid: false, website_conflict: 'numer należy do innej spółki' }).code, 'WEBSITE_VERIFICATION_EXCEPTION');
});

test('jedna bramka: A–C dochodzą same do wiadomości, D wyjątek, E brak kontaktu, odmowa i odłożenie', () => {
  const ready = { readiness: 'CONTACT_READY' as const, reason: '' };
  const pending = { ...base.lead!, status: 'pending' };
  const code = (patch: Partial<NextActionInput>) => next(patch).code;
  assert.equal(code({ lead: pending, auto_eligible: true, contact: ready }), 'REVIEW_MESSAGE', 'A: bez zatwierdzania leada');
  assert.equal(code({ lead: pending, auto_eligible: true, contact: ready, website: false, build_track: true, audit: null }), 'REVIEW_MESSAGE', 'B: brak strony');
  assert.equal(code({ contact: ready }), 'REVIEW_MESSAGE', 'C: po audycie');
  assert.equal(code({ lead: pending, auto_eligible: true, contact: ready, in_tidyrow: false, audit: null, offer_ready: false }), 'WAIT_HANDOFF', 'automat, nie człowiek');
  assert.equal(code({ lead: pending, contact: ready }), 'REVIEW_LEAD', 'słabe dowody = wyjątek');
  assert.equal(code({ lead: pending, auto_eligible: true, conflicts: ['dwie firmy, jedna domena'] }), 'IDENTITY', 'D');
  assert.equal(code({ lead: pending, contact: { readiness: 'CONTACT_NOT_FOUND', reason: 'brak' } }), 'FIND_CONTACT', 'E');
  assert.equal(code({ contact: ready, hold: 'DO_NOT_CONTACT' }), 'DO_NOT_CONTACT');
  assert.equal(code({ contact: ready, hold: 'DEFERRED' }), 'DEFERRED');
});

test('unresolved recipient type: NO SEND, a system hold (not a Oskar task), never MESSAGE_READY or READY_FOR_QUEUE', () => {
  const sendReady = { readiness: 'CONTACT_READY' as const, reason: 'ok', email_verified: true, send_block: { result: 'UNRESOLVED_RECIPIENT', reason: 'Nie udało się wiarygodnie ustalić typu odbiorcy. Kontakt automatyczny jest wstrzymany.' } };
  const held = next({ first_status: 'CONTENT_READY', first_window: 'READY_FOR_QUEUE', contact: sendReady });
  assert.equal(held.code, 'UNRESOLVED_RECIPIENT');
  assert.equal(held.actor, 'automat');
  assert.equal(held.task, 'BLOCKED');
  assert.match(held.why, /Kontakt automatyczny jest wstrzymany/);
});
