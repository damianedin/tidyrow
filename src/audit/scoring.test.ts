import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AREAS, AREA_WEIGHTS, GRADE_BANDS, SCORING_VERSION, gradeFor, measuredPageSpeed, scoreFacts, ttfbSeconds, type AuditFacts } from './scoring.js';
import { findingsFor } from './findings.js';
import { extractSignals } from './signals.js';
import { openDatabase } from '../db/db.js';
import { applyScore, rescoreAll, saveAudit, upsertFirm } from '../db/repo.js';

const mk = () => extractSignals({ finalUrl: 'http://rosbren.fictional/', redirects: 0, serverTimeS: 0.3, html: '<html><title>T</title></html>', sitemapStatus: 404, sitemapBody: '', robotsTxt: false }) as AuditFacts;
const emptyPage = '<html><body>hi</body></html>';
const base = { finalUrl: 'http://rosbren.fictional/', redirects: 0, serverTimeS: 3, html: emptyPage, sitemapStatus: 404, sitemapBody: '', robotsTxt: false };
const richPage = `<html><head><title>T</title><meta name="description" content="d"><meta name="viewport" content="x">
<script type="application/ld+json">{}</script><script src="gtag(x) fbq(1) posthog"></script></head><body><h1>One</h1>
<form></form><a href="tel:1">c</a>£5 reviews privacy cookie newsletter booking whatsapp</body></html>`;

test('weights add up to 100 and every area has one', () => {
  assert.equal(AREAS.reduce((sum, area) => sum + AREA_WEIGHTS[area], 0), 100);
});

test('grade bands cover 0-100 without gaps, A is the best', () => {
  assert.equal(gradeFor(100), 'A');
  assert.equal(gradeFor(85), 'A');
  assert.equal(gradeFor(84), 'B');
  assert.equal(gradeFor(70), 'B');
  assert.equal(gradeFor(55), 'C');
  assert.equal(gradeFor(40), 'D');
  assert.equal(gradeFor(25), 'E');
  assert.equal(gradeFor(24), 'F');
  assert.equal(gradeFor(0), 'F');
  for (let s = 0; s <= 100; s += 1) assert.ok(GRADE_BANDS.some(([, min]) => s >= min));
});

test('scoring is deterministic: the same facts always give the same result', () => {
  const facts = extractSignals({ ...base, html: richPage }) as AuditFacts;
  const first = scoreFacts(facts);
  for (let i = 0; i < 5; i += 1) assert.deepEqual(scoreFacts(JSON.parse(JSON.stringify(facts))), first);
  assert.equal(first.scoringVersion, SCORING_VERSION);
});

test('a bare page scores low, a rich page with a fast PageSpeed scores high, and the order is monotonic', () => {
  const bare = scoreFacts(extractSignals(base) as AuditFacts);
  const rich = scoreFacts({ ...(extractSignals({ ...base, finalUrl: 'https://rosbren.fictional/', html: richPage, sitemapStatus: 200, sitemapBody: '<loc>a</loc>'.repeat(12), robotsTxt: true }) as AuditFacts), pagespeed_mobile: { score: 95, lcp: '', speed_index: '', cls: '', tbt: '' } });
  assert.ok(bare.score < rich.score, `${bare.score} < ${rich.score}`);
  assert.ok(['E', 'F', 'D'].includes(bare.grade), bare.grade);
  assert.ok(['A', 'B'].includes(rich.grade), `${rich.grade} ${rich.score}`);
  assert.equal(bare.comparable, false);
  assert.equal(rich.comparable, true);
});

test('PageSpeed changes only the speed area', () => {
  const facts = extractSignals({ ...base, html: richPage }) as AuditFacts;
  const without = scoreFacts(facts);
  const withPsi = scoreFacts({ ...facts, pagespeed_mobile: { score: 80, lcp: '', speed_index: '', cls: '', tbt: '' } });
  for (const area of AREAS) if (area !== 'speed') assert.equal(withPsi.scores[area], without.scores[area], area);
  assert.equal(withPsi.scores.speed, 8);
});

test('scores are stored with the audit; audits without facts get no score; rescore is idempotent', () => {
  const db = openDatabase(':memory:');
  const now = '2026-12-09T08:00:00.000Z';
  upsertFirm(db, { firm_id: 'a', company_name: 'A', website: 'https://sparval.fictional', website_status: 'confirmed', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'manual' }, now);
  const facts = extractSignals({ ...base, html: richPage });
  const okId = saveAudit(db, { firmId: 'a', companyName: 'A', website: 'https://sparval.fictional', auditDateIso: now, status: 'partial', facts, signalsVersion: 1, httpStatus: 200, durationMs: 1, error: null });
  const failedId = saveAudit(db, { firmId: 'a', companyName: 'A', website: 'https://sparval.fictional', auditDateIso: '2026-12-10T08:00:00.000Z', status: 'unreachable', facts: null, signalsVersion: null, httpStatus: null, durationMs: 1, error: 'x' });
  assert.ok(applyScore(db, okId));
  assert.equal(applyScore(db, failedId), null);

  const row = db.prepare('SELECT audit_score, audit_grade, scoring_version, scores FROM audits WHERE audit_id = ?').get(okId) as { audit_score: number; audit_grade: string; scoring_version: number; scores: string };
  assert.ok(row.audit_score >= 0 && row.audit_score <= 100);
  assert.match(row.audit_grade, /^[A-F]$/);
  assert.equal(row.scoring_version, SCORING_VERSION);
  assert.deepEqual(Object.keys(JSON.parse(row.scores)).sort(), [...AREAS].sort());

  const latest = db.prepare('SELECT audit_id, audit_score FROM audit_latest WHERE firm_id = ?').get('a') as { audit_id: number; audit_score: number | null };
  assert.equal(latest.audit_id, failedId);
  assert.equal(latest.audit_score, null, 'latest audit failed, so latest shows no score; the older scored audit stays in history');

  assert.equal(rescoreAll(db), 1);
  assert.equal(rescoreAll(db, { onlyOutdated: true }), 0);
});

test('PageSpeed without a score is "not measured", never 0 (also for legacy 0 without LCP/TBT)', () => {
  const noScore = { ...mk(), pagespeed_mobile: { score: 0, lcp: '', speed_index: '4.2 s', cls: '0', tbt: '' } } as AuditFacts;
  delete (noScore as { server_time_basis?: string }).server_time_basis; // legacy audit: timing unknown
  assert.equal(measuredPageSpeed(noScore), null);
  const result = scoreFacts(noScore);
  assert.equal(result.comparable, false);
  assert.equal(result.scores.speed, 4, 'unknown TTFB and no PageSpeed gives the neutral-low estimate, not 0');
  const real0 = { ...mk(), pagespeed_mobile: { score: 0, lcp: '30 s', speed_index: '', cls: '0', tbt: '9 s' } } as AuditFacts;
  assert.equal(measuredPageSpeed(real0), 0, 'a real 0 has an LCP and stays 0');
});

test('server_time_s is used only when it is a real TTFB; legacy values are ignored', () => {
  const legacy = { ...mk(), server_time_s: 2.2 } as AuditFacts;
  delete (legacy as { server_time_basis?: string }).server_time_basis;
  assert.equal(ttfbSeconds(legacy), null);
  assert.equal(scoreFacts(legacy).scores.speed, 4);
  assert.ok(!findingsFor(legacy).some((f) => /server response/.test(f.text)), 'no slow-server finding from legacy timing');
  const fast = { ...mk(), server_time_s: 0.3, server_time_basis: 'ttfb' } as AuditFacts;
  assert.equal(scoreFacts(fast).scores.speed, 6);
  const slow = { ...mk(), server_time_s: 2.4, server_time_basis: 'ttfb' } as AuditFacts;
  assert.ok(findingsFor(slow).some((f) => /first byte/.test(f.text)));
});
