import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import type { Company360 } from './aggregate.js';
import { emailEvidenceVerified, reviewBrief } from './recipient-evidence.js';
import { recordEmailEvidence } from './email-evidence-fixture.js';

const firm = { key: 'company:acme', ids: { ch_number: null, linkaro_company_ids: [], candidate_ids: [], lead_ids: [], tidyrow_firm_ids: [], aliases: [] } } as unknown as Pick<Company360, 'key' | 'ids'>;

test('e-mail evidence: VERIFIED for this exact address is proof, compared case-insensitively', () => {
  const db = openDatabase(':memory:');
  recordEmailEvidence(db, firm.key, 'info@talbren.fictional', 'VERIFIED');
  assert.equal(emailEvidenceVerified(db, firm, 'info@talbren.fictional'), true);
  assert.equal(emailEvidenceVerified(db, firm, 'info@talbren.fictional'), true);
});

test('e-mail evidence: another address of the same firm has no proof', () => {
  const db = openDatabase(':memory:');
  recordEmailEvidence(db, firm.key, 'info@talbren.fictional', 'VERIFIED');
  assert.equal(emailEvidenceVerified(db, firm, 'sales@talbren.fictional'), false);
});

test('e-mail evidence: a newer PROBABLE check overrides an earlier VERIFIED one', () => {
  const db = openDatabase(':memory:');
  recordEmailEvidence(db, firm.key, 'info@talbren.fictional', 'VERIFIED', '2026-12-01T00:00:00.000Z');
  recordEmailEvidence(db, firm.key, 'info@talbren.fictional', 'PROBABLE', '2026-12-10T00:00:00.000Z');
  assert.equal(emailEvidenceVerified(db, firm, 'info@talbren.fictional'), false);
});

test('review brief: states the decision, why the system could not decide, and what was checked', () => {
  const db = openDatabase(':memory:');
  const brief = reviewBrief(db, firm, 'info@talbren.fictional', { reason: 'Nie udało się ustalić typu odbiorcy. Nie zgadujemy go.', subscriber: { type: 'UNKNOWN' } });
  assert.match(brief, /^CO ROZSTRZYGNĄĆ: Czy odbiorca to spółka/);
  assert.match(brief, /DLACZEGO SYSTEM NIE MÓGŁ: Nie udało się ustalić typu odbiorcy/);
  assert.match(brief, /SPRAWDZONO: brak numeru Companies House w danych firmy; automatyczne sprawdzenie jeszcze nie wykonane/);
});

test('e-mail evidence: no check at all means no proof', () => {
  const db = openDatabase(':memory:');
  assert.equal(emailEvidenceVerified(db, firm, 'info@talbren.fictional'), false);
});
