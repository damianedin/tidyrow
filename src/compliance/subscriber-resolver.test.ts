import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchOnPages, registrationNumbers, type Registry } from './subscriber-resolver.js';

/** Publiczny rejestr w pamięci: numer → nazwa i status. */
const register = (companies: Record<string, { company_name: string; company_status: string }>): Registry =>
  async (path) => companies[path.split('/').pop() ?? ''] ?? null;

const FORMAT = register({ '02524914': { company_name: 'TALROS COMPUTER SERVICES LIMITED', company_status: 'active' } });
const footer = (text: string) => [{ url: 'https://vexbren.fictional/', html: `<footer><p>${text}</p></footer>` }];

test('legal notice on the firm site: same registered name and number, shared word with the trade name → MATCH', async () => {
  const verdict = await matchOnPages('talros', 'https://talros.fictional/',
    footer('© Talros Computer Services Ltd. · Registered in England and Wales No. 2524914'), FORMAT);
  assert.equal(verdict.verdict, 'MATCH');
  assert.equal((verdict as { number: string }).number, '02524914');
});

test('web-designer credit: the number belongs to the designer, not to the client → no MATCH', async () => {
  const verdict = await matchOnPages('kelcor', 'https://www.kelcor.fictional/',
    footer('© 2026 kelcor Ltd. Website by Pixel Studio, company number 02524914'),
    register({ '02524914': { company_name: 'PIXEL STUDIO LIMITED', company_status: 'active' } }));
  assert.notEqual(verdict.verdict, 'MATCH');
});

test('legal notice with the exact registered name but no shared word with name or domain → no MATCH', async () => {
  const verdict = await matchOnPages('vexros', 'https://vexros.fictional/',
    footer('© Talros Computer Services Ltd. Registered in England and Wales No. 2524914'), FORMAT);
  assert.notEqual(verdict.verdict, 'MATCH');
});

test('a legal notice naming another entity than the registered one → no MATCH', async () => {
  const verdict = await matchOnPages('talros', 'https://talros.fictional/',
    footer('© Talros Products Ltd. Registered in England and Wales No. 2524914'), FORMAT);
  assert.notEqual(verdict.verdict, 'MATCH');
});

test('a copyright line without any company number is not evidence of the company number', async () => {
  const verdict = await matchOnPages('rosros', 'https://rosros.fictional/',
    footer('© 2026 rosros. All Rights Reserved.'),
    register({ '17597059': { company_name: 'VAREON LTD', company_status: 'active' } }));
  assert.equal(verdict.verdict, 'NONE');
});

test('an ICO data-protection registration is not a Companies House number', () => {
  assert.deepEqual(registrationNumbers('Registered as DLM Hypnotherapy ICO: ZB829017'), []);
});
