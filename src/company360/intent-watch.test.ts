import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { setCapacity } from './capacity.js';
import { reviewIntentReply } from './communication-review.js';
import { addIntentSignal, classifyIntent, decideIntent, IntentDecisionError } from './intent.js';
import * as watch from './intent-watch.js';

const NOW = '2026-12-13T18:00:00.000Z';
const add = (db: ReturnType<typeof openDatabase>, text: string, url: string | null = null) =>
  addIntentSignal(db, { source: 'facebook_group', url, text, created_by: 'Oskar' }, 'Tidyrow', NOW);
const level = (text: string) => add(openDatabase(':memory:'), text).intent_label;

test('klasyfikator ocenia sens: prośba tak, wzmianka i zaprzeczenie nie', () => {
  for (const text of ['Potrzebuję web developera', 'I need a web developer', 'Szukamy kogoś, kto zrobi bazę danych', 'Can anyone help? We need a custom database for our clients',
    'Looking for someone to integrate our systems', 'Can anyone fix my website?', 'We want to automate our admin, any recommendations?']) assert.equal(level(text), 'HIGH_INTENT', text);
  for (const text of ["I don't need a web developer, thanks.", 'I need a web developer like I need a hole in the head.', 'Our web developer was a nightmare, never again.',
    'Would not recommend that web developer to anyone.', 'Nie potrzebuję web developera.', 'My cousin is a web developer in Leeds.', 'We are a web developer agency, DM us for a new website.'])
    assert.equal(level(text), 'NOT_RELEVANT', text);
  assert.equal(classifyIntent('Our website is so slow lately').level, 'MEDIUM');
  assert.equal(classifyIntent('We need a new database').service?.id, 'DATABASE');
});

test('HIGH_INTENT dostaje dopasowaną odpowiedź en-GB, MANUAL, nic nie jest opublikowane', () => {
  const db = openDatabase(':memory:');
  const salon = add(db, 'Can anyone recommend someone to build a new website for my salon? I tried Wix.');
  const cafe = add(db, 'We need a new website for our café this week.');
  for (const s of [salon, cafe]) {
    assert.equal(reviewIntentReply(s.suggested_response!, null).verdict, 'PASS', s.suggested_response!);
    assert.deepEqual([s.action_mode, s.posted, s.posting, s.status], ['MANUAL', false, 'not_posted', 'NEW']);
    assert.doesNotMatch(s.suggested_response!, /£/);
  }
  assert.match(salon.suggested_response!, /salon.*Wix/);
  assert.notEqual(salon.suggested_response, cafe.suggested_response);
  assert.ok(!Object.keys(watch).some((name) => /post(?!ing)|publish|send|reply|scrape|fetch/i.test(name)), 'brak funkcji publikujących i pobierających');
});

test('ten sam post pod różnymi adresami to jeden sygnał; inny post o podobnej treści to drugi', () => {
  const db = openDatabase(':memory:');
  const first = add(db, 'I need a web developer', 'https://www.facebook.com/groups/abc/posts/123456789/?mibextid=x');
  assert.equal(add(db, 'I need a web developer please', 'https://m.facebook.com/groups/999/permalink/123456789').id, first.id);
  assert.equal(add(db, 'I need a web developer', 'https://www.facebook.com/groups/abc/posts/987654321').duplicate, false);
});

test('CLOSED: nie zaczynaj działań', () => {
  const db = openDatabase(':memory:');
  setCapacity(db, 'CLOSED', 'Oskar');
  const signal = add(db, 'I need a web developer');
  assert.equal(signal.capacity_hold, true);
  assert.throws(() => decideIntent(db, signal.id, { action: 'approve', decided_by: 'Oskar' }, NOW), (e) => e instanceof IntentDecisionError && e.code === 'CAPACITY');
});

test('watchlista: deduplikacja, typ z adresu, usuwanie i przywracanie, grupa bez API', () => {
  const db = openDatabase(':memory:');
  const result = watch.addWatchSources(db, ['https://www.facebook.com/groups/abc/', 'm.facebook.com/groups/ABC?ref=share', 'https://facebook.com/somefirm', 'https://example.com/x'], 'Oskar', NOW);
  assert.deepEqual([result.added, result.duplicates, result.invalid.length], [2, 1, 1]);
  const [group, unknown] = watch.listWatchSources(db);
  assert.deepEqual([group!.source_type, group!.status, unknown!.source_type, unknown!.status], ['GROUP', 'MANUAL_WATCH', 'UNKNOWN', 'NEEDS_REVIEW']);
  assert.equal(watch.updateWatchSource(db, group!.id, { status: 'OFFICIAL_API_AVAILABLE' }, NOW), false);
  watch.updateWatchSource(db, group!.id, { remove: true }, NOW);
  assert.equal(watch.listWatchSources(db).length, 1);
  assert.equal(watch.addWatchSources(db, [group!.source_url], 'Oskar', NOW).added, 1);
});

test('vornvex łączona tylko po pewnym adresie, nigdy po nazwie ani przy dwóch trafieniach', () => {
  const rec = (key: string, website: string | null, facebook: string | null = null) => ({ key, contact: { website, facebook } as never });
  const records = [rec('a', 'https://www.kelros.fictional'), rec('b', null, 'https://facebook.com/betafirm'), rec('c', 'https://zancor.fictional'), rec('d', 'zancor.fictional')];
  assert.equal(watch.matchCompanyByUrl(records, 'http://kelros.fictional/contact'), 'a');
  assert.equal(watch.matchCompanyByUrl(records, 'https://m.facebook.com/BetaFirm'), 'b');
  assert.equal(watch.matchCompanyByUrl(records, 'https://zancor.fictional'), null);
  assert.equal(watch.matchCompanyByUrl(records, 'https://kelros.wixsite.com'), null);
});

test('typowe wpisy z grup: prośby są leadami, reklama i ogłoszenia nie', () => {
  for (const text of ['Anyone recommend a good web designer?', 'Anyone know a good web developer in Edinburgh?', 'Looking for a web developer, DM me.',
    'Need a new website, please send your portfolio.', 'We build kitchens and need a new website.', "We don't have a website yet and need one for our salon, can anyone help?",
    'Never used a web developer before, can anyone recommend one?', 'Our last web developer was a nightmare, can anyone recommend someone reliable?'])
    assert.equal(classifyIntent(text).level, 'HIGH', text);
  for (const text of ['We build websites, DM us today.', 'See my portfolio, message me for a new website.', 'Web designer here, 20% off a new website this month.',
    'Hiring: web developer needed, apply now.', "We don't need a new website."])
    assert.equal(classifyIntent(text).level, 'LOW', text);
});
