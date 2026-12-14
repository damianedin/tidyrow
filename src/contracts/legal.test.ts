import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { legalApproved, legalDocument, recordLegal, currentVersions, type LegalDocument } from './legal.js';

const NOW = '2026-12-12T12:00:00.000Z';
const opinion = (document: LegalDocument) => ({ document, version: currentVersions()[document], solicitor: 'Test Solicitors LLP', review_date: '2026-12-11', result: 'APPROVED' });
const pick = (document: LegalDocument) => ({ document, version: currentVersions()[document] });

test('wzór odblokowuje dopiero solicitor i Oskar; commitment ma własną drogę; historia jest niezmienna', () => {
  const db = openDatabase(':memory:');
  assert.equal(legalDocument(db, 'contract').status, 'READY_FOR_LEGAL_REVIEW');
  assert.throws(() => recordLegal(db, 'approve', pick('contract'), 'Oskar', NOW), /niedostępne/);
  recordLegal(db, 'result', opinion('contract'), 'Oskar', NOW);
  assert.equal(legalDocument(db, 'contract').status, 'READY_FOR_DAMIAN_APPROVAL');
  assert.equal(legalApproved(db), false);
  recordLegal(db, 'approve', pick('contract'), 'Oskar', NOW);
  assert.equal(legalDocument(db, 'contract').status, 'LEGAL_TEMPLATE_APPROVED');
  assert.equal(legalApproved(db), true, 'Improvement Commitment ma własną drogę i nie blokuje umów');
  recordLegal(db, 'result', opinion('commitment'), 'Oskar', NOW);
  recordLegal(db, 'approve', pick('commitment'), 'Oskar', NOW);
  assert.equal(legalApproved(db), true);
  assert.throws(() => db.exec("UPDATE legal_events SET result = 'APPROVED'"), /append-only/);
  assert.throws(() => db.exec('DELETE FROM legal_events'), /append-only/);
  db.close();
});
