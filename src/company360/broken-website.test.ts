import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isBrokenWebsite, normaliseField } from './company-edits.js';

test('błędny adres jest wykrywany, a nowy poprawny można zapisać', () => {
  assert.equal(isBrokenWebsite('http://www.https//www.kelcor.fictional/'), true);
  for (const ok of ['https://www.kelcor.fictional/', 'vexbren.fictional', 'https://sparval.fictional/x?u=https://treyros.fictional', null]) assert.equal(isBrokenWebsite(ok), false, String(ok));
  assert.throws(() => normaliseField('website', 'www.https//www.vexbren.fictional'));
  assert.equal(normaliseField('website', 'https://www.vexbren.fictional/'), 'https://www.vexbren.fictional');
});
