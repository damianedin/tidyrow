import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PACKAGES, packageForScore, priceAudit } from './engine.js';

const all = (value: number) => ({ seo: value / 10, speed: value / 10, cro: value / 10, landing: value / 10, leads: value / 10, newsletter: value / 10, trust: value / 10, tracking: value / 10 });

test('score bands map to the five packages at their boundaries', () => {
  const cases: Array<[number, string]> = [[0, 'rescue'], [39, 'rescue'], [40, 'rebuild'], [54, 'rebuild'], [55, 'growth'], [69, 'growth'], [70, 'optimise'], [84, 'optimise'], [85, 'protect'], [100, 'protect']];
  for (const [score, id] of cases) assert.equal(packageForScore(score).id, id, `score ${score}`);
  assert.deepEqual(PACKAGES.map((p) => p.priceFromGbp), [249, 495, 795, 995, 1495]);
});

test('a healthy site gets Protect at the package price with no work items', () => {
  const result = priceAudit({ auditStatus: 'ok', score: 90, scores: all(90) });
  assert.equal(result.status, 'proposal');
  if (result.status !== 'proposal') return;
  assert.equal(result.package.id, 'protect');
  assert.equal(result.priceFromGbp, 249);
  assert.equal(result.workItems.length, 0);
  assert.equal(result.requiresHumanApproval, true);
});

test('price is not points-only: a good score with critical problems is escalated by scope', () => {
  // Wynik 72 (Optimise), ale SEO i szybkość krytyczne → zakres 650 > 495.
  const result = priceAudit({ auditStatus: 'ok', score: 72, scores: { ...all(90), seo: 2, speed: 3 } });
  assert.equal(result.status, 'proposal');
  if (result.status !== 'proposal') return;
  assert.equal(result.scorePackage, 'optimise');
  assert.equal(result.package.id, 'growth');
  assert.equal(result.escalatedBy, 'scope');
  assert.equal(result.priceFromGbp, 795);
  assert.deepEqual(result.workItems.map((w) => w.area), ['seo', 'speed']);
  assert.ok(result.afterEstimate! > result.before!);
});

test('no website or unreachable site is a new website from the public price list; blocked or unsafe audits go to a human', () => {
  const none = priceAudit({ auditStatus: 'no_website', score: null, scores: null });
  assert.deepEqual(none.status === 'proposal' && [none.package.id, none.priceFromGbp], ['website', 550]);
  assert.equal(priceAudit({ auditStatus: 'blocked_robots', score: null, scores: null }).status, 'needs_human');
  assert.equal(priceAudit({ auditStatus: 'unsafe', score: 50, scores: all(50) }).status, 'needs_human');
});

test('after-estimate never exceeds 95 and never drops below the current score', () => {
  const result = priceAudit({ auditStatus: 'ok', score: 10, scores: all(10) });
  assert.equal(result.status, 'proposal');
  if (result.status !== 'proposal') return;
  assert.ok(result.afterEstimate! <= 95 && result.afterEstimate! >= 10);
  assert.equal(result.package.id, 'rescue');
  assert.ok(result.priceFromGbp >= 1495);
});
