import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { buildCompany360, type LinkaroSource } from './aggregate.js';
import { currentPolicy, eligibility } from '../compliance/outreach-policy.js';
import { linkaroEditPayload, linkaroTarget } from './linkaro-sync.js';
import { saveCompanyEdits } from './company-edits.js';
import { saveVerifications } from './contact-verification.js';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('LINKARO sync: ambiguous identity blocks the write; a manual edit stored in LINKARO recomputes Contact Readiness and Next Action', () => {
  // Niejednoznaczna tożsamość blokuje zapis (bez dopasowania po nazwie).
  const ids = (linkaro: string[]) => ({ ch_number: 'SC900038', linkaro_company_ids: linkaro, candidate_ids: [], lead_ids: ['6'], tidyrow_firm_ids: [], aliases: [] });
  assert.deepEqual(Object.entries(linkaroTarget({ ids: ids([]), conflicts: [] })).filter(([k]) => k !== 'reason'), [['ok', false], ['local', true]], 'lead without LINKARO company → saved in Company 360, pending sync');
  assert.equal((linkaroTarget({ ids: ids([ID(1), ID(2)]), conflicts: [] }) as { local: boolean }).local, false, 'ambiguous → no write anywhere');
  // `expected` pochodzi z wartości LINKARO, nie z uzupełnień (np. miasto z kandydata).
  assert.deepEqual(linkaroEditPayload({ town: null }, { town: 'Edinburgh', instagram: '@talvex' }, 'Oskar', null).expected, { city: null, instagram_url: null });
  assert.equal(linkaroTarget({ ids: ids([ID(1), ID(2)]), conflicts: [] }).ok, false, 'two LINKARO companies → ambiguous');
  assert.equal(linkaroTarget({ ids: ids([ID(1)]), conflicts: ['domain shared'] }).ok, false, 'identity conflict → blocked');
  assert.deepEqual(linkaroTarget({ ids: ids([ID(1)]), conflicts: [] }), { ok: true, company_id: ID(1) });

  // Po zapisie w LINKARO (nowa wartość w companies + wpis w dzienniku) Company 360 przelicza Contact Readiness i Next Action.
  const db = openDatabase(':memory:');
  const lead = { id: '6', identity_key: 'ch:SC900038', company_id: ID(1), display_name: 'TALVEX LTD', ch_number: 'SC900038', website: null, tidyrow_lead_score: 45,
    lead_reasons: ['WEBSITE_NOT_FOUND'], recommended_service: 'new_website', recommended_package: 'rescue', estimated_price_from: 1495, approval_status: 'pending', sources: ['companies_house'] };
  const company = { id: ID(1), name: 'TALVEX LTD', company_number: 'SC900038', website: null, website_status: 'not_found', email: 'user93@talbren.fictional', verification_status: 'needs_review', source_code: 'companies_house' };
  const before: LinkaroSource = { mode: 'full', companies: [{ ...company, email: null }], candidates: [], leads: [lead] };
  const aros = (source: LinkaroSource) => buildCompany360(source, db).records.find((r) => r.name.legal === 'TALVEX LTD')!;
  assert.equal(aros(before).contact_readiness?.readiness, 'CONTACT_NOT_FOUND');
  assert.equal(aros(before).next_action.code, 'NO_ACTIONABLE_CONTACT');

  const after: LinkaroSource = { ...before, companies: [{ ...company, phone: '01632 960 006' }], manual_edits: [
    { company_id: ID(1), field: 'phone', kind: 'edit', old_value: null, new_value: '01632 960 006', evidence: 'Phone on the Google Business profile of the shop', changed_by: 'Oskar', changed_at: '2026-12-11T22:00:00.000Z' },
    { company_id: ID(1), field: 'website', kind: 'edit', old_value: null, new_value: 'https://talvex.fictional/', evidence: null, changed_by: 'Oskar', changed_at: '2026-12-11T22:00:00.000Z' },
  ] };
  after.companies[0] = { ...after.companies[0], website: 'https://talvex.fictional/', website_status: 'unknown', website_source_url: 'manual:Oskar' };
  const record = aros(after);
  assert.equal(record.contact.phone, '01632 960 006', 'value read from LINKARO');
  assert.equal(record.manual?.fields.phone?.by, 'Oskar', 'provenance: manual, entered_by');
  assert.equal(record.contact_readiness?.readiness, 'CONTACT_READY', 'phone with evidence = verified channel');
  assert.equal(record.contact.website_status, 'manual_unverified', 'manual website is never CONFIRMED');
  assert.notEqual(record.next_action.code, 'WEBSITE_VERIFICATION_EXCEPTION', 'the system checks first; nothing is asked of the owner yet');
  saveVerifications(db, record.key, [{ field: 'website', value: 'https://talvex.fictional/', status: 'AMBIGUOUS', source_type: null, source_url: null, reason: 'KONFLIKT: numer spółki na stronie należy do innej firmy' }]);
  assert.equal(aros(after).next_action.code, 'WEBSITE_VERIFICATION_EXCEPTION', 'only a real conflict of evidence becomes a task');

  // LINKARO wygrywa: wartość zmieniona później inną drogą unieważnia starszą ręczną poprawkę (brak drugiej kopii).
  const changed = aros({ ...after, companies: [{ ...after.companies[0], phone: '0131 000 0000' }] });
  assert.equal(changed.contact.phone, '0131 000 0000');
  assert.equal(changed.manual?.fields.phone, undefined, 'superseded manual phone is not shown as current');

  // Firma bez rekordu LINKARO (AROS dziś): sam telefon z dowodem → CONTACT_READY, preferowany PHONE, następna akcja się zmienia;
  // Facebook i Instagram można dopisać ręcznie (niezweryfikowane bez dowodu).
  const leadOnly: LinkaroSource = { mode: 'full', companies: [], candidates: [], leads: [{ ...lead, company_id: null, id: '7', identity_key: 'ch:SC900049', ch_number: 'SC900049', display_name: 'PHONE ONLY LTD' }] };
  const phoneOnly = () => buildCompany360(leadOnly, db).records.find((r) => r.name.legal === 'PHONE ONLY LTD')!;
  const first = phoneOnly();
  assert.equal(first.data_target?.mode, 'LOCAL_PENDING_SYNC');
  assert.equal(first.next_action.code, 'NO_ACTIONABLE_CONTACT');
  saveCompanyEdits(db, { key: first.key, anchors: [first.key, 'ch:SC900049'], current: {}, by: 'Oskar', now: '2026-12-11T22:10:00.000Z',
    changes: { phone: '01632 960 007' }, evidence: 'Telephone directory listing for the shop' });
  const second = phoneOnly();
  // Ręczny telefon nie jest dowodem sam w sobie: czeka na automatyczne sprawdzenie. Po potwierdzeniu przez system – gotowy, bez e-maila.
  assert.equal(second.contact_readiness?.readiness, 'CONTACT_NEEDS_VERIFICATION', 'manual phone waits for the automatic check');
  saveVerifications(db, second.key, [{ field: 'phone', value: '01632 960 007', status: 'VERIFIED', source_type: 'OFFICIAL_WEBSITE', source_url: 'https://shop.example/', reason: 'numer opublikowany na stronie firmy' }]);
  assert.equal(phoneOnly().contact_readiness?.readiness, 'CONTACT_READY', 'system-verified phone is enough, no e-mail required');
  assert.equal(phoneOnly().contact_readiness?.preferred.method, 'PHONE');
  assert.notEqual(second.next_action.code, 'NO_ACTIONABLE_CONTACT');
  saveCompanyEdits(db, { key: first.key, anchors: [first.key, 'ch:SC900049'], current: { phone: '01632 960 007' }, by: 'Oskar', now: '2026-12-11T22:11:00.000Z',
    changes: { facebook: 'facebook.com/phoneonlyltd', instagram: '@phoneonlyltd' } });
  const third = phoneOnly();
  assert.equal(third.contact.facebook, 'https://facebook.com/phoneonlyltd');
  assert.equal(third.contact.instagram, 'https://www.instagram.com/phoneonlyltd');
  assert.deepEqual(['facebook', 'instagram'].map((t) => third.contact_readiness?.channels.find((c) => c.type === t)?.status), ['MANUAL_UNVERIFIED', 'MANUAL_UNVERIFIED'], 'social without evidence is not confirmed');
});

test('a firm LINKARO has already written to is never queued for a second first message', () => {
  const db = openDatabase(':memory:');
  const company = { id: '00000000-0000-4000-8000-000000000001', name: 'AIX LTD', email: 'a@aix.example', send_status: 'sent', send_sent_at: '2026-12-09T10:00:00Z' };
  const record = buildCompany360({ mode: 'full', companies: [company], candidates: [], leads: [] }, db).records[0]!;
  assert.equal(record.linkaro_contacted, '2026-12-09T10:00:00Z');
  assert.equal(eligibility(db, record, currentPolicy(db)).result, 'ALREADY_CONTACTED');
});

test('an objection recorded in LINKARO suppresses the firm in Company 360, also after a reimport with the same address', () => {
  const db = openDatabase(':memory:');
  const old = { id: '00000000-0000-4000-8000-000000000002', name: 'OLD LTD', email: 'x@held.example', contact_hold: true };
  const again = { id: '00000000-0000-4000-8000-000000000003', name: 'NEW ROW LTD', email: 'X@held.example' };
  const records = buildCompany360({ mode: 'full', companies: [old, again], candidates: [], leads: [] }, db).records;
  for (const record of records) assert.equal(eligibility(db, record, currentPolicy(db)).result, 'SUPPRESSED');
});

test('bounce or unsubscribe state from LINKARO blocks the firm even after the address changed; unread state fails closed', () => {
  const db = openDatabase(':memory:');
  const base = { id: '00000000-0000-4000-8000-000000000004', name: 'MOVED LTD', company_number: 'SC900050', email: 'new@other.example' };
  const of = (row: Record<string, unknown>) => buildCompany360({ mode: 'full', companies: [row], candidates: [], leads: [] }, db).records[0]!;
  assert.equal(eligibility(db, of({ ...base, outreach_status: 'SUPPRESSED' }), currentPolicy(db)).result, 'SUPPRESSED');
  assert.equal(eligibility(db, of({ ...base, outreach_status: 'SENT' }), currentPolicy(db)).result, 'ALREADY_CONTACTED');
  assert.equal(eligibility(db, of({ ...base, outreach_status: 'unknown' }), currentPolicy(db)).result, 'ALREADY_CONTACTED');
});
