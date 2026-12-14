import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

// Klasyfikator żyje w web/company360.js (skrypt przeglądarki). Wczytujemy tylko jego blok, bez DOM.
const source = readFileSync(join(process.cwd(), 'web', 'company360.js'), 'utf8');
const begin = source.indexOf('/* BLOCKED-CATEGORY:BEGIN');
const end = source.indexOf('/* BLOCKED-CATEGORY:END */');
assert.ok(begin >= 0 && end > begin, 'blok BLOCKED-CATEGORY musi istnieć w web/company360.js');
const sandbox: { blockedInfo?: (reason: string) => { kind: string; tag: string; who: string | null } } = {};
vm.runInNewContext(`${source.slice(begin, end)}\nthis.blockedInfo = blockedInfo;`, sandbox, { filename: 'company360.js' });
const info = sandbox.blockedInfo!;

test('brak typu odbiorcy: OCZEKUJE NA DANE, bez zadania dla Oskara', () => {
  const r = info('Pomijana przy wysyłce. Nie udało się ustalić typu odbiorcy. Nie zgadujemy go.');
  assert.equal(r.kind, 'WAIT_DATA');
  assert.equal(r.tag, 'OCZEKUJE NA DANE');
});

test('nieodczytana historia LINKARO: OCZEKUJE NA DANE, nie KONTAKT', () => {
  const r = info('Nie udało się odczytać historii wysyłek z LINKARO.');
  assert.equal(r.kind, 'WAIT_DATA');
});

test('wcześniejszy kontakt LINKARO: KONTAKT JUŻ WYKONANY z nazwą źródła', () => {
  const r = info('Pomijana przy wysyłce. LINKARO już wysłało tej firmie wiadomość (2026-12-09).');
  assert.equal(r.kind, 'PRIOR_CONTACT');
  assert.equal(r.tag, 'KONTAKT JUŻ WYKONANY');
  assert.equal(r.who, 'LINKARO');
});

test('wcześniejszy kontakt Tidyrow: KONTAKT JUŻ WYKONANY', () => {
  const r = info('Pomijana przy wysyłce. Tidyrow już napisało do tej firmy.');
  assert.equal(r.kind, 'PRIOR_CONTACT');
  assert.equal(r.who, 'Tidyrow');
});

test('darmowa skrzynka i inne trwałe przyczyny: HARD BLOCK', () => {
  assert.equal(info('Pomijana przy wysyłce. Skrzynka u darmowego dostawcy może być prywatna.').kind, 'HARD_BLOCK');
  assert.equal(info('Pomijana przy wysyłce. Jest rozmowa lub zwrot od tej firmy.').kind, 'HARD_BLOCK');
  assert.equal(info('Pomijana przy wysyłce. vornvex oznaczona: nie kontaktować.').kind, 'HARD_BLOCK');
});

test('nieznany powód nigdy nie staje się zadaniem dla Oskara', () => {
  const r = info('Coś zupełnie nowego.');
  assert.equal(r.kind, 'HARD_BLOCK');
  assert.equal(info('').kind, 'HARD_BLOCK');
});

test('etykiety ECO GLEAM i Albyn (realne powody z API) są kategorii KONTAKT JUŻ WYKONANY', () => {
  assert.equal(info('Pomijana przy wysyłce. LINKARO już wysłało tej firmie wiadomość (2026-12-08).').tag, 'KONTAKT JUŻ WYKONANY');
  assert.equal(info('Pomijana przy wysyłce. LINKARO już wysłało tej firmie wiadomość (2026-12-09).').tag, 'KONTAKT JUŻ WYKONANY');
});
