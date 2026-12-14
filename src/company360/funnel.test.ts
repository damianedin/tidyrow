import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { applyScore, saveAudit, upsertFirm } from '../db/repo.js';
import { extractSignals } from '../audit/signals.js';
import { beforeAfter } from './before-after.js';
import { buildMessages } from './messages.js';
import { messagesFor } from './message-store.js';
import { reviewCommunication, type ReviewFacts } from './communication-review.js';
import { recordFunnel, FunnelError } from './funnel.js';
import type { Company360 } from './aggregate.js';

const PRICE = /£|\b(Rescue|Rebuild|Growth|Optimise|Protect)\b|\bprice\b|\bfrom \d/i;
const config = { claimUrl: null, senderName: 'Oskar' };
const record = (website: string | null): Company360 => ({
  key: website ? 'A' : 'B', name: { legal: 'Acme Ltd', trading: null }, category: null, presence: website ? 'WEBSITE' : 'FACEBOOK ONLY',
  ids: { linkaro_company_ids: [], candidate_ids: [], lead_ids: [], tidyrow_firm_ids: [], ch_number: null, aliases: [] },
  contact: { website, location: 'Leeds', facebook: null, verification: null }, flags: website ? [] : ['WEBSITE_NOT_FOUND'],
  lead: { reasons: website ? [] : ['NO_WEBSITE'], recommended_service: 'website_rebuild' }, post_audit: null, pricing: null,
}) as unknown as Company360;

test('value first, price later: no price before the client asks for a proposal', () => {
  const db = openDatabase(':memory:');
  upsertFirm(db, { firm_id: 'f1', company_name: 'Acme Ltd', website: 'https://sparros.fictional', website_status: 'confirmed', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'manual' }, '2026-12-01T10:00:00.000Z');
  applyScore(db, saveAudit(db, { firmId: 'f1', companyName: 'Acme Ltd', website: 'https://sparros.fictional', auditDateIso: '2026-12-01T10:00:00.000Z', status: 'ok', signalsVersion: 1, httpStatus: 200, durationMs: 5, error: null,
    facts: extractSignals({ finalUrl: 'https://sparros.fictional/', redirects: 0, serverTimeS: 0.4, html: '<html><head><title>T</title></head><body>hi</body></html>', sitemapStatus: 404, sitemapBody: '', robotsTxt: false }) }));
  const ba = beforeAfter(db, 'f1');
  const site = record('https://sparros.fictional');
  // A i B: pierwszy kontakt bez ceny.
  for (const [company, data] of [[site, ba], [record(null), null]] as const) {
    for (const message of buildMessages(company, data, config).filter((m) => m.kind !== 'proposal')) assert.doesNotMatch(`${message.subject}\n${message.text}`, PRICE, `${message.kind} has no price`);
  }
  // Przed prośbą klienta nie ma ani emaila z audytem, ani propozycji.
  const kinds = () => messagesFor(db, site, ba, config).messages.map((m) => m.kind);
  assert.deepEqual(kinds(), ['website_review']);
  assert.match(messagesFor(db, site, ba, config).messages[0]!.text, /Would you like us to send you the full website review\?/);
  const approved = { first: true, audit: true, website: true };
  const at = new Date('2026-12-02T10:00:00Z');
  assert.throws(() => recordFunnel(db, 'A', site.ids, 'AUDIT_REQUESTED', 'Oskar', at, approved), FunnelError, 'nothing sent yet');
  recordFunnel(db, 'A', site.ids, 'FIRST_CONTACT_SENT', 'Oskar', at, approved);
  // C: klient chce audyt.
  recordFunnel(db, 'A', site.ids, 'AUDIT_REQUESTED', 'Oskar', at, approved);
  assert.deepEqual(kinds(), ['website_review', 'audit_report']);
  const audit = messagesFor(db, site, ba, config).messages[1]!;
  for (const part of ['What we found', 'Why it matters:', 'What could be improved:', 'Expected benefit:', 'no-obligation proposal']) assert.ok(audit.text.includes(part), part);
  assert.notEqual(audit.review.verdict, 'NEEDS_REVISION', JSON.stringify(audit.review.checks.filter((c) => c.status === 'FAIL')));
  // D: dopiero prośba o propozycję odsłania wiadomość z ceną.
  assert.throws(() => recordFunnel(db, 'A', site.ids, 'PROPOSAL_REQUESTED', 'Oskar', at, approved), FunnelError, 'audit not sent yet');
  recordFunnel(db, 'A', site.ids, 'AUDIT_SENT', 'Oskar', at, approved);
  recordFunnel(db, 'A', site.ids, 'PROPOSAL_REQUESTED', 'Oskar', at, approved);
  assert.throws(() => db.prepare('DELETE FROM funnel_events').run(), /append-only/);
});

test('a price typed into a first contact is flagged and removed, never "corrected" into a quote', () => {
  const facts = { kind: 'website_review', company_names: ['Acme Ltd'], website_host: 'sparros.fictional', audit: null, confirmed_findings: [], unconfirmed_findings: [], explanation_lines: [],
    price: { price_from: 1495, package_name: 'Tidyrow Rebuild', final: true }, pre_audit_price: null } as unknown as ReviewFacts;
  const review = reviewCommunication('A note for Acme Ltd', 'Hello Acme Ltd team,\n\nWe looked at sparros.fictional. This costs £900.\n\nWould you like the audit?', facts);
  assert.equal(review.verdict, 'NEEDS_REVISION');
  assert.ok(!review.revised || !review.revised.text.includes('£'));
});
