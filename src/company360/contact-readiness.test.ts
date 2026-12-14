import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactReadiness, type ContactInput } from './contact-readiness.js';
import { contactInputOf, type Company360 } from './aggregate.js';
import { nextAction, type NextActionInput } from './next-action.js';
import { offerStatus } from './message-store.js';

const none: ContactInput = { email: null, phone: null, facebook: null, instagram: null, website: null, audit_form: null, address: null };
const status = (input: ContactInput, type: string) => contactReadiness(input).channels.find((c) => c.type === type)!.status;

test('contact readiness: no data, guessed e-mail and manual website are never CONTACT_READY; no channel blocks READY FOR CONTACT', () => {
  // 1. Brak danych (sama nazwa i numer CH) → CONTACT_NOT_FOUND, nie READY.
  assert.equal(contactReadiness(none).readiness, 'CONTACT_NOT_FOUND');

  // 2. Wywnioskowany e-mail (info@domena) nigdy nie jest VERIFIED i nie daje kontaktu.
  const guessed = { ...none, email: { value: 'info@talvex.fictional', source: 'suggested' as const } };
  assert.equal(status(guessed, 'email'), 'SUGGESTED');
  assert.equal(contactReadiness(guessed).readiness, 'CONTACT_NOT_FOUND');
  // Ręczny e-mail bez dowodu: do weryfikacji; z dowodem źródła: zweryfikowany.
  assert.equal(contactReadiness({ ...none, email: { value: 'info@mirvex.fictional', source: 'manual' } }).readiness, 'CONTACT_NEEDS_VERIFICATION');
  assert.equal(contactReadiness({ ...none, email: { value: 'info@mirvex.fictional', source: 'manual', verified: true } }).readiness, 'CONTACT_READY');

  // 4. Ręcznie dodana strona nie staje się CONFIRMED/VERIFIED i sama nie daje kontaktu.
  const site = { ...none, website: { value: 'https://mirvex.fictional', source: 'manual' as const }, audit_form: { found: true, page: 'https://mirvex.fictional/contact', at: '2026-12-11' } };
  assert.equal(status(site, 'website'), 'MANUAL_UNVERIFIED');
  assert.equal(status(site, 'contact_form'), 'NOT_CHECKED', 'form on an unverified site is not a channel');
  assert.notEqual(contactReadiness(site).readiness, 'CONTACT_READY');

  // 3. Automat nie nadpisuje ręcznej poprawki: inny e-mail z LINKARO przegrywa z ręcznym.
  const record = {
    contact: { email: 'info@mirvex.fictional', phone: null, facebook: null, instagram: null, website: null, address: null, town: null, postcode: null, verification: null },
    manual: { fields: { email: { value: 'info@mirvex.fictional', auto_value: 'old@linkaro.example', by: 'Oskar', at: '2026-12-11', verified: { by: 'Oskar', at: '2026-12-11', evidence: 'Contact page on the official website' } } }, website_state: null, website_verification: null, history: [] },
  } as unknown as Company360;
  const input = contactInputOf(record, { email_status: 'verified', updated_at: null, facebook_source: 'linkaro', website_source: 'linkaro', website_level: null, audit_form: null });
  assert.deepEqual([input.email?.value, input.email?.source], ['info@mirvex.fictional', 'manual']);

  // 5. Brak kanału kontaktu blokuje READY FOR CONTACT (Next Action i etap oferty).
  const base: NextActionInput = {
    now: '2026-12-11T12:00:00.000Z', conflicts: [], own_company: false, lead: { status: 'approved', score: 60, decided_at: '2026-12-11T10:00:00.000Z', assessed_at: '2026-12-10T10:00:00.000Z' },
    website: true, build_track: false, in_tidyrow: true, audit: { status: 'ok', score: 40, grade: 'D', date: '2026-12-11' }, queue: null, post_audit: 'final', offer_ready: true,
    package: 'rescue', price_from: 1495, proposal_status: null, first_status: 'APPROVED', report_status: null, work: null, own_comparison: null, contract: null,
  };
  assert.equal(nextAction({ ...base, contact: { readiness: 'CONTACT_READY', reason: '' } }).code, 'PREPARE_CONTACT');
  const blocked = nextAction({ ...base, contact: { readiness: 'CONTACT_PARTIAL', reason: 'Tylko formularz' } });
  assert.equal(blocked.code, 'CONTACT_MISSING');
  assert.match(blocked.blocked ?? '', /READY FOR CONTACT/);
  assert.equal(nextAction({ ...base, proposal_status: null, lead: { ...base.lead!, status: 'pending' }, contact: { readiness: 'CONTACT_NOT_FOUND', reason: '' } }).action, 'ZNAJDŹ DANE KONTAKTOWE');
  const offer = offerStatus([{ kind: 'proposal', status: 'APPROVED', review: { verdict: 'READY_FOR_OSKAR_REVIEW' } } as never], false)!;
  assert.equal(offer.stage, 'OFFER_APPROVED_NO_CONTACT');
  assert.equal(offer.steps.ready_for_contact, false);
  assert.equal(offer.contact_approval, 'BLOCKED_NO_CONTACT');
});

test('legacy LINKARO "verified" does not beat a newer local PROBABLE check for the same address (SABs case)', () => {
  const legacy = { ...none, email: { value: 'sales@mirros.fictional', source: 'linkaro' as const, status_hint: 'verified', auto: { status: 'PROBABLE', reason: 'adres w domenie firmy, ale nie widać go na stronie', source_url: null, checked_at: '2026-12-13T16:45:33.715Z' } } as never };
  assert.equal(status(legacy, 'email'), 'PROBABLE');
  assert.equal(contactReadiness(legacy).readiness, 'CONTACT_NEEDS_VERIFICATION', 'not CONTACT_READY: it cannot reach the queue');
  // Dowód dla adresu (lokalne VERIFIED) nadal potwierdza kontakt.
  const proven = { ...none, email: { value: 'info@mirvex.fictional', source: 'linkaro' as const, status_hint: 'verified', auto: { status: 'VERIFIED', reason: 'na stronie', source_url: 'https://mirvex.fictional/', checked_at: '2026-12-13' } } as never };
  assert.equal(status(proven, 'email'), 'VERIFIED');
});
