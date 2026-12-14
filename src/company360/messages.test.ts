import { plainFinding } from './first-contact.js';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { saveAudit, upsertFirm, applyScore } from '../db/repo.js';
import { extractSignals } from '../audit/signals.js';
import { beforeAfter } from './before-after.js';
import * as messagesModule from './messages.js';
import { buildMessages, renderEmailHtml, townOf, greetingName } from './messages.js';
import { applyMessageAction, messagesFor, MessageActionError } from './message-store.js';
import type { Company360 } from './aggregate.js';
import { introducesPolish } from '../i18n/locales.js';
import { clientSafeExplanations } from './client-safe.js';

const config = { claimUrl: null, senderName: 'Oskar' };
function record(over: Record<string, unknown>): Company360 {
  return {
    key: 'k1', name: { legal: 'Acme Ltd', trading: null }, category: null, presence: 'WEBSITE',
    ids: { linkaro_company_ids: [], candidate_ids: [], lead_ids: [], tidyrow_firm_ids: [], ch_number: null },
    contact: { website: null, location: null, facebook: null, verification: null },
    flags: [], lead: null, lead_preview: null, pricing: null, audit: null,
    ...over,
  } as unknown as Company360;
}
const htmlOf = (html: string) => extractSignals({ finalUrl: 'https://sparros.fictional/', redirects: 0, serverTimeS: 0.4, html, sitemapStatus: 404, sitemapBody: '', robotsTxt: false });

test('messages: only real data, no fake audit for a missing website, decisions never send', () => {
  // Claim: brak lokalizacji/kategorii/strony → nie pojawiają się w treści; brak linku Claim → DRAFT, nie da się zatwierdzić.
  const db = openDatabase(':memory:');
  const claimRecord = record({ ids: { linkaro_company_ids: ['7'], candidate_ids: [], lead_ids: [], tidyrow_firm_ids: [], ch_number: null } });
  const claim = buildMessages(claimRecord, null, config);
  assert.deepEqual(claim.map((m) => m.kind), ['claim_profile']);
  assert.doesNotMatch(claim[0]!.text, /undefined|null|Location:|Category:|Website:/);
  assert.match(claim[0]!.text, /We found your business while building LINKARO/);
  const view = messagesFor(db, claimRecord, null, config);
  assert.equal(view.messages[0]!.status, 'DRAFT');
  assert.throws(() => applyMessageAction(db, view, 'claim_profile', { action: 'approve', decided_by: 'Oskar' }, '2026-12-11T09:00:00Z'), MessageActionError);
  const linked = buildMessages(claimRecord, null, { ...config, claimUrl: 'https://linkaro.example/claim' })[0]!;
  assert.equal(linked.cta?.url, 'https://linkaro.example/claim?c=7', 'claim link is specific to the company');
  assert.match(linked.text, /free of charge/);
  // client_communication_locale = en-GB: edycja nie może wprowadzić polskiego tekstu do wiadomości dla klienta; generowane treści są bez polskich liter.
  assert.throws(() => applyMessageAction(db, view, 'claim_profile', { action: 'edit', subject: 'Twój profil', text: 'Dzień dobry, prosimy o kontakt.' }, '2026-12-11T09:00:00Z'),
    (cause: unknown) => cause instanceof MessageActionError && cause.code === 'NOT_ENGLISH');
  assert.equal(introducesPolish('Hello Łódź Deli team', 'Łódź Deli Ltd'), false, 'letters from the company name are allowed');
  // CLIENT_SAFE_EXPLANATION (REVIVE 11.12): „PageSpeed 100/100” obok „No viewport tag” dostaje wyjaśnienie; problem nie znika, brak gwarancji.
  const revive = { score: 41, pagespeed: 100, findings: [{ area: 'speed', severity: 'high', text: 'No viewport tag: the page is unlikely to work well on a phone.' }] };
  assert.deepEqual(clientSafeExplanations(revive).map((note) => note.rule), ['fast_but_no_viewport', 'fast_but_low_overall']);
  assert.ok(clientSafeExplanations(revive).every((note) => !/guarantee|will (rank|score|reach)/i.test(note.text) && !/[ąćęłńóśźż]/i.test(note.text)));
  assert.deepEqual(clientSafeExplanations({ ...revive, pagespeed: 40 }), [], 'no explanation when nothing looks contradictory');
  for (const message of [...claim, linked]) assert.doesNotMatch(`${message.subject}\n${message.text}\n${renderEmailHtml(message)}`, /[ąćęłńóśźż]/i);

  // Brak strony: tylko website_build, bez słowa o audycie i bez website_review.
  const build = buildMessages(record({ presence: 'FACEBOOK ONLY', flags: ['WEBSITE_NOT_FOUND'], contact: { website: null, location: 'Leeds', facebook: 'https://facebook.com/acme', verification: null } }), null, config);
  assert.deepEqual(build.map((m) => m.kind), ['website_build']);
  assert.doesNotMatch(build[0]!.text, /audit|score|PageSpeed/i);

  // Strona z prawdziwym audytem: review z findings audytu; before_after dopiero po re-audycie.
  upsertFirm(db, { firm_id: 'f1', company_name: 'Acme Ltd', website: 'https://sparros.fictional', website_status: 'confirmed', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'manual' }, '2026-12-01T00:00:00.000Z');
  const a1 = saveAudit(db, { firmId: 'f1', companyName: 'Acme Ltd', website: 'https://sparros.fictional', auditDateIso: '2026-12-01T10:00:00.000Z', status: 'partial', facts: htmlOf('<html><head><title>T</title></head><body>hi</body></html>'), signalsVersion: 1, httpStatus: 200, durationMs: 5, error: null });
  applyScore(db, a1);
  const site = record({ contact: { website: 'https://sparros.fictional', location: null, facebook: null, verification: null } });
  const first = buildMessages(site, beforeAfter(db, 'f1'), config);
  assert.ok(first.some((m) => m.kind === 'website_review'));
  assert.ok(!first.some((m) => m.kind === 'before_after' || m.kind === 'website_build'));
  const review = first.find((m) => m.kind === 'website_review')!;
  const all = beforeAfter(db, 'f1').before!.findings;
  const known = new Set(all.filter((f) => f.confidence === 'confirmed' && f.severity !== 'low').map((f) => plainFinding(f.text)));
  const used = review.text.split('\n').filter((line) => line.startsWith('- ')).map((line) => line.slice(2));
  assert.ok(used.length >= 1 && used.length <= 3 && used.every((text) => known.has(text)), 'issues come from the audit');
  for (const finding of all.filter((f) => f.confidence === 'review')) assert.ok(!review.text.includes(finding.text), 'unconfirmed findings never reach the client');
  assert.doesNotMatch(review.text, /guarantee|will (rank|score|reach)/i);

  const a2 = saveAudit(db, { firmId: 'f1', companyName: 'Acme Ltd', website: 'https://sparros.fictional', auditDateIso: '2026-12-20T10:00:00.000Z', status: 'ok', facts: htmlOf(`<html><head><title>Acme</title><meta name="description" content="d"><meta name="viewport" content="width=device-width"></head><body><h1>Hi</h1>${'word '.repeat(300)}<form></form></body></html>`), signalsVersion: 1, httpStatus: 200, durationMs: 5, error: null });
  applyScore(db, a2);
  assert.ok(!buildMessages(site, beforeAfter(db, 'f1'), config).some((m) => m.kind === 'before_after'), 'second audit without recorded work → no before/after message');
  db.prepare("INSERT INTO work_completions (firm_id, completed_at, summary, decided_by, created_at) VALUES ('f1', '2026-12-10T00:00:00.000Z', 'Fixes', 'Oskar', '2026-12-10T00:00:00.000Z')").run();
  const ba = beforeAfter(db, 'f1');
  const report = buildMessages(site, ba, config).find((m) => m.kind === 'before_after')!;
  assert.match(report.text, new RegExp(`Score: ${ba.before!.score} → ${ba.after!.score}`));

  // Zatwierdzenie nie wysyła: brak funkcji wysyłki, delivery 'not_sent', decyzja nie do nadpisania.
  assert.ok(!Object.keys(messagesModule).some((name) => /send|deliver|mail(er)?$/i.test(name)));
  const reviewView = messagesFor(db, site, ba, config);
  const approved = applyMessageAction(db, reviewView, 'website_review', { action: 'approve', decided_by: 'Oskar' }, '2026-12-21T09:00:00Z');
  assert.equal(approved.status, 'APPROVED');
  assert.equal(approved.delivery, 'not_sent');
  const changed = record({ contact: { website: 'https://sparros.fictional', location: 'Leeds', facebook: null, verification: null } });
  const frozen = messagesFor(db, changed, ba, config).messages.find((m) => m.kind === 'website_review')!;
  assert.notEqual(frozen.status, 'APPROVED', 'an approval never covers changed content; first contact is simply reviewed again');
  assert.notEqual(frozen.source_hash, approved.source_hash);
  // stara zgoda zostaje w historii i jest niezmienna
  const log = () => db.prepare("SELECT brand, channel, decision, content_hash FROM message_approvals WHERE kind = 'website_review'").all();
  assert.deepEqual(log().map((row) => ({ ...row })), [{ brand: 'TIDYROW', channel: 'EMAIL', decision: 'APPROVED', content_hash: createHash('sha256').update(`${approved.subject}\n${approved.text}`).digest('hex') }]);
  assert.throws(() => db.prepare("UPDATE message_approvals SET decision = 'REJECTED'").run(), /append-only/);
  assert.throws(() => applyMessageAction(db, messagesFor(db, site, ba, config), 'website_review', { action: 'reject', decided_by: 'Oskar' }, '2026-12-21T10:00:00Z'), /never overwritten/);
  assert.match(renderEmailHtml({ ...review, text: '<script>x</script>' }), /&lt;script&gt;/);
});

test('claim is LINKARO content: Tidyrow can never approve it', () => {
  const db = openDatabase(':memory:');
  const claimRecord = record({ ids: { ch_number: null, linkaro_company_ids: ['c-1'], candidate_ids: [], lead_ids: [], tidyrow_firm_ids: [], aliases: [] } });
  const view = messagesFor(db, claimRecord, null, { ...config, claimUrl: 'https://linkaro.example/claim' });
  assert.throws(
    () => applyMessageAction(db, view, 'claim_profile', { action: 'approve', decided_by: 'Oskar' }, '2026-12-11T09:00:00Z'),
    (cause: unknown) => cause instanceof MessageActionError && cause.code === 'LINKARO_CONTENT',
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM message_approvals').get()!.n, 0);
  db.close();
});

test('townOf: clean town or nothing', () => {
  assert.equal(townOf('UK (brenros.fictional)'), null);
  assert.equal(townOf('33 Calder Crescent, EH11 4JH'), null);
  assert.equal(townOf('EH112HL'), null);
  assert.equal(townOf('Glasgow / Paisley, PA2'), 'Glasgow');
  assert.equal(townOf('Broughty Ferry, Dundee, DD5 1DJ'), 'Broughty Ferry');
});

test('greeting uses a natural name, registry data stays untouched', () => {
  assert.equal(greetingName('KELCOR LTD'), 'Kelcor');
  assert.equal(greetingName('TALVEX LTD'), 'Talvex');
  assert.equal(greetingName('DLM HYPNOTHERAPY LIMITED'), 'DLM Hypnotherapy');
  assert.equal(greetingName('BRENDUN GARAGE'), 'Brendun Garage');
  assert.equal(greetingName('Example Butchers'), 'Example Butchers');
});

test('a firm without a website gets only the Tidyrow first contact; the LINKARO claim stays for firms with a website', () => {
  const base = { ids: { linkaro_company_ids: ['1'] }, name: { legal: 'Acme Massage', trading: null }, category: null, presence: 'FACEBOOK ONLY', flags: [], lead: null, audit: null, pricing: null, funnel: null,
    contact: { website: null, email: 'hello@talbren.fictional', facebook: null, location: null } };
  const kinds = (record: object) => buildMessages(record as never, null, { claimUrl: null, senderName: 'Tidyrow' }, 'EMAIL_PRIMARY' as never).map((m) => m.kind);
  assert.deepEqual(kinds(base), ['website_build']);
  assert.ok(kinds({ ...base, presence: 'WEBSITE', contact: { ...base.contact, website: 'https://talbren.fictional' } }).includes('claim_profile'));
});
