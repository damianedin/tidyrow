import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBrokenWebsite, normaliseField } from './company-edits.js';

test('błędny adres jest wykrywany, a nowy poprawny można zapisać', () => {
  assert.equal(isBrokenWebsite('http://www.https//www.kelcor.fictional/'), true);
  for (const ok of ['https://www.kelcor.fictional/', 'talbren.fictional', 'https://sparval.fictional/x?u=https://dunros.fictional', null]) assert.equal(isBrokenWebsite(ok), false, String(ok));
  assert.throws(() => normaliseField('website', 'www.https//www.talbren.fictional'));
  assert.equal(normaliseField('website', 'https://www.talbren.fictional/'), 'https://www.talbren.fictional');
});
