import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PACKAGES } from '../pricing/engine.js';
import { TIDYROW_PACKAGES } from './assess.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const LINKARO_SOURCE = process.env.LINKARO_LEAD_INTELLIGENCE_SRC ?? fileURLToPath(new URL('../../test-fixtures/reference/linkaro-lead-intelligence.ts', import.meta.url));
const strip = (text: string) => text.replace(/\r\n/g, '\n').split('\n').filter((line) => !line.startsWith('import ') && !line.startsWith('// ')).join('\n').trim();

test('lead intelligence: vendored rules are identical to LINKARO (single source of rules)', { skip: !existsSync(LINKARO_SOURCE) && 'LINKARO source not available' }, () => {
  // Kopia leży w src/, testy działają z dist/: porównujemy plik źródłowy kopii.
  const vendored = readFileSync(`${here}/../../src/lead-intelligence/assess.ts`, 'utf8');
  assert.equal(strip(vendored), strip(readFileSync(LINKARO_SOURCE, 'utf8')), 'reguły rozjechały się z LINKARO: skopiuj ponownie lead-intelligence.ts');
});

test('lead intelligence: packages mirror the Tidyrow Pricing Engine', () => {
  assert.deepEqual(TIDYROW_PACKAGES.map((pkg) => [pkg.id, pkg.minScore, pkg.priceFromGbp]), PACKAGES.map((pkg) => [pkg.id, pkg.minScore, pkg.priceFromGbp]));
});
