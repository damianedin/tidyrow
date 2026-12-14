import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLcpSeconds, suggestReview } from './review.js';

const psi = (score: number, lcp: string) => ({ score, lcp, speed_index: '', cls: '0', tbt: '0 ms' });

test('LCP text is parsed to seconds', () => {
  assert.equal(parseLcpSeconds('41.6 s'), 41.6);
  assert.equal(parseLcpSeconds('1,8 s'), 1.8);
  assert.equal(parseLcpSeconds('850 ms'), 0.85);
  assert.equal(parseLcpSeconds(''), null);
  assert.equal(parseLcpSeconds(undefined), null);
});

test('healthy measurements raise no suggestion', () => {
  assert.deepEqual(suggestReview(psi(98, '1.7 s')), { suggested: false, reasons: [] });
  assert.equal(suggestReview(psi(55, '6.0 s')).suggested, false, 'a poor but consistent site is not an anomaly');
  assert.equal(suggestReview(null).suggested, false);
});

test('LCP above 20 s and a score/LCP mismatch are suggested', () => {
  const extreme = suggestReview(psi(74, '41.6 s'));
  assert.equal(extreme.suggested, true);
  assert.equal(extreme.reasons.length, 2);
  const mismatch = suggestReview(psi(74, '13.1 s'));
  assert.equal(mismatch.suggested, true);
  assert.match(mismatch.reasons[0] as string, /does not match LCP/);
  assert.equal(suggestReview(psi(30, '25 s')).reasons.length, 1, 'extreme LCP with a low score is only the extreme rule');
});

test('large change against the previous measurement is suggested', () => {
  assert.equal(suggestReview(psi(90, '1.5 s'), psi(60, '1.6 s')).suggested, true);
  assert.equal(suggestReview(psi(70, '12 s'), psi(66, '11 s')).reasons.some((r) => /varies/.test(r)), false);
  const lcpJump = suggestReview(psi(60, '3 s'), psi(62, '9 s'));
  assert.ok(lcpJump.reasons.some((r) => /varies a lot/.test(r)));
});
