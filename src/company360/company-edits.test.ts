import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { anchorsOf, editsFor, loadCompanyEdits, saveCompanyEdits, CompanyEditError } from './company-edits.js';
import { applyManualData, type Company360 } from './aggregate.js';
import { nextAction, type NextActionInput } from './next-action.js';

const ids = { ch_number: 'SC900001', linkaro_company_ids: [], candidate_ids: [], lead_ids: ['77'], tidyrow_firm_ids: [] };
const record = (contact: Partial<Company360['contact']>): Company360 => ({
  key: 'lead:77', ids: { ...ids, aliases: [] }, name: { legal: 'TALVEX LTD', trading: null },
  contact: { website: null, website_status: 'WEBSITE_NOT_FOUND', verification: null, facebook: null, instagram: null, email: null, phone: null, location: null, address: null, town: 'Glasgow', postcode: null, ...contact },
  manual: null, presence: 'UNKNOWN',
} as unknown as Company360);
const input: NextActionInput = {
  now: '2026-12-11T12:00:00.000Z', conflicts: [], own_company: false, lead: { status: 'pending', score: 60, decided_at: null, assessed_at: '2026-12-10T10:00:00.000Z' },
  website: false, build_track: true, in_tidyrow: false, audit: null, queue: null, post_audit: null, offer_ready: false, package: 'rescue', price_from: 1495,
  proposal_status: null, report_status: null, work: null, own_comparison: null, contract: null,
};

test('company data: manual edit is saved with history, wins over automation, and Next Action follows it', () => {
  const db = openDatabase(':memory:');
  const anchors = anchorsOf('lead:77', ids);
  // Ręczna zmiana zapisuje się: pole, poprzednia i nowa wartość, kto, kiedy, źródło manual (tylko zmienione pola).
  const saved = saveCompanyEdits(db, { key: 'lead:77', anchors, by: 'Oskar', now: '2026-12-11T12:00:00Z', current: { email: null, website: null, town: 'Glasgow' },
    changes: { email: 'info@talvex.fictional', website: 'talvex.fictional', town: 'Glasgow' } });
  assert.deepEqual(saved.map((change) => [change.field, change.old_value, change.new_value]), [['email', null, 'info@talvex.fictional'], ['website', null, 'https://talvex.fictional']]);
  assert.throws(() => saveCompanyEdits(db, { key: 'lead:77', anchors, by: 'Oskar', now: 'x', current: {}, changes: { email: 'not-an-email' } }), (e: unknown) => e instanceof CompanyEditError && e.code === 'VALIDATION');
  assert.throws(() => db.exec("UPDATE company_edits SET new_value = 'x'"), /append-only/);

  // Klucz rekordu może się zmienić (lead → company): zmiany znajdujemy po dowolnym identyfikatorze.
  const index = loadCompanyEdits(db);
  const later = { ...ids, linkaro_company_ids: ['501'] };
  assert.equal(editsFor(index, anchorsOf('company:501', later)).length, 2);

  // Automat nie nadpisuje: inna wartość z LINKARO zostaje tylko informacją.
  const r = record({ email: 'old@aros.example' });
  const manual = applyManualData(r, editsFor(index, anchorsOf('company:501', later)))!;
  assert.equal(r.contact.email, 'info@talvex.fictional');
  assert.equal(manual.fields.email?.auto_value, 'old@aros.example');
  // Ręcznie podana strona nie jest zweryfikowana.
  assert.equal(r.contact.website_status, 'manual_unverified');
  // Ręcznie wpisana strona nie tworzy zadania: sprawdza ją automat (zadanie tylko przy konflikcie).
  assert.notEqual(nextAction({ ...input, website: true, manual_website: manual.website_state }).code, 'WEBSITE_VERIFICATION_EXCEPTION');

  // Strona sprawdzona przez automat (VERIFIED_MANUAL przychodzi z wyniku systemu) → Next Action przechodzi dalej.
  assert.equal(nextAction({ ...input, website: true, manual_website: 'VERIFIED_MANUAL' }).code, 'REVIEW_LEAD');
});
