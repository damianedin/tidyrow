import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { reviewCommunication, type ReviewFacts } from './communication-review.js';
import { applyMessageAction, MessageActionError, type MessagesView } from './message-store.js';
import { introductoryModel, selectIntroductoryRate, IntroductoryRateError } from '../pricing/introductory.js';

const facts: ReviewFacts = {
  kind: 'proposal',
  company_names: ['kelros Ltd'],
  website_host: 'kelros.fictional',
  audit: { score: 40, pagespeed: 62 },
  confirmed_findings: ['No privacy policy link found.'],
  unconfirmed_findings: ['Possible broken booking form (needs checking).'],
  explanation_lines: [],
  price: { package_name: 'Tidyrow Rescue', price_from: 1495, final: true },
  pre_audit_price: 995,
};
const text = (lines: string[]) => ['Hello kelros Ltd team,', '', 'We reviewed kelros.fictional. It scored 40/100.', '', ...lines, '', 'Kind regards,', 'Tidyrow'].join('\n');
const failing = (review: ReturnType<typeof reviewCommunication>) => review.checks.filter((c) => c.status === 'FAIL').map((c) => c.id);

test('Communication Review: stale pre-audit price, unsupported finding and Polish text never reach the client', () => {
  const clean = reviewCommunication('A quick review of kelros.fictional', text(['- No privacy policy link found.', '', 'Recommended package: Tidyrow Rescue, from £1,495.']), facts);
  assert.equal(clean.verdict, 'READY_FOR_DAMIAN_REVIEW');

  // 1. Po kompletnym audycie stara cena sprzed audytu nie może trafić do klienta; poprawka używa ceny z Pricing Engine.
  const stale = reviewCommunication('A quick review of kelros.fictional', text(['- No privacy policy link found.', '', 'Recommended package: Tidyrow Rescue, from £995.']), facts);
  assert.deepEqual(failing(stale), ['pricing']);
  assert.equal(stale.verdict, 'NEEDS_REVISION');
  assert.match(stale.revised!.text, /from £1,495\./);
  assert.doesNotMatch(stale.revised!.text, /£995/);

  // 2. Finding „do sprawdzenia” nie może być podany jako fakt; poprawka go usuwa.
  const unsupported = reviewCommunication('A quick review of kelros.fictional', text(['- No privacy policy link found.', '- Possible broken booking form (needs checking).']), facts);
  assert.ok(failing(unsupported).includes('facts'));
  assert.ok(unsupported.revised && !unsupported.revised.text.includes('booking form'));

  // 3. Polski tekst nie może trafić do klienta (ani polskie znaki, ani polskie słowa bez znaków).
  assert.ok(failing(reviewCommunication('Oferta', text(['- No privacy policy link found.', 'Dzień dobry, pozdrawiam']), facts)).includes('language'));
  assert.ok(failing(reviewCommunication('A quick review', text(['- No privacy policy link found.', 'Pozdrawiam']), facts)).includes('language'));

  // Presja i gwarancje są wykrywane; nazwa firmy (np. „For Sale”) nie jest presją.
  assert.ok(failing(reviewCommunication('Act now', text(['- No privacy policy link found.', 'We guarantee first page of Google. Limited time!!']), facts)).includes('claims'));
  assert.equal(reviewCommunication('Hello', 'Hello Caravans For Sale team, is this your business?', { ...facts, kind: 'claim_profile', company_names: ['Caravans For Sale'], price: null }).verdict, 'READY_FOR_DAMIAN_REVIEW');
});

test('Introductory rate is never applied automatically and Communication Review never approves', () => {
  // 4. Stawka wprowadzająca: domyślnie nie wybrana; bez polityki cenowej i decyzji człowieka – odmowa.
  const model = introductoryModel({ package_name: 'Tidyrow Rescue', standard_price: 1495, final: true, scope_cost: 1275 });
  assert.equal(model.status, 'NOT_SELECTED');
  assert.equal(model.introductory_rate, null);
  assert.equal(model.selected, false);
  assert.deepEqual(model.headroom, { gbp: 220, percent: 15 });
  assert.throws(() => selectIntroductoryRate(model, { rate: 1295, by: 'Oskar', minimum_allowed_rate: null }), (e: unknown) => e instanceof IntroductoryRateError && e.code === 'POLICY_NOT_SET');
  assert.throws(() => selectIntroductoryRate(model, { rate: 1295, by: '', minimum_allowed_rate: 1200 }), (e: unknown) => e instanceof IntroductoryRateError && e.code === 'HUMAN_REQUIRED');
  assert.throws(() => selectIntroductoryRate(model, { rate: 1100, by: 'Oskar', minimum_allowed_rate: 1200 }), (e: unknown) => e instanceof IntroductoryRateError && e.code === 'BELOW_MINIMUM');

  // 5. Review sam nic nie zatwierdza; NEEDS_REVISION blokuje zatwierdzenie po stronie serwera.
  const db = openDatabase(':memory:');
  const pass = reviewCommunication('A quick review of kelros.fictional', text(['- No privacy policy link found.']), facts);
  const bad = reviewCommunication('A quick review of kelros.fictional', text(['- No privacy policy link found.', 'Recommended package: Tidyrow Rescue, from £995.']), facts);
  assert.equal(pass.approves, false);
  const message = (review: typeof pass) => ({
    kind: 'proposal' as const, title: 'Proposal', reason: '', subject: 'A quick review', text: 'x', cta: null, data_used: [], status: 'READY_FOR_HUMAN_REVIEW' as const,
    edited: false, source_hash: 'h', decided_by: null, decided_at: null, delivery: 'not_sent' as const, note: null, review,
    review_passes: 1 as const, approach: { approach: 'AUDIT_LED' as const, label: 'C', why: '' },
  });
  const view = (review: typeof pass): MessagesView => ({ company_key: 'firm:test', outreach: 'not_started', auto_send: false, recipient: null, messages: [message(review)], offer: null, pricing: null });
  assert.equal(view(pass).messages[0]!.status, 'READY_FOR_HUMAN_REVIEW', 'the review function itself changes no status');
  assert.equal((db.prepare('SELECT count(*) AS n FROM message_drafts').get() as { n: number }).n, 0, 'review writes nothing');
  assert.throws(() => applyMessageAction(db, view(bad), 'proposal', { action: 'approve', decided_by: 'Oskar' }, '2026-12-11T21:00:00Z'), (e: unknown) => e instanceof MessageActionError && e.code === 'NEEDS_REVISION');
  assert.equal((db.prepare('SELECT count(*) AS n FROM message_drafts').get() as { n: number }).n, 0);
  assert.equal(applyMessageAction(db, view(pass), 'proposal', { action: 'approve', decided_by: 'Oskar' }, '2026-12-11T21:00:00Z').status, 'APPROVED', 'only an explicit human decision approves');
});
