import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchPageSpeedMobile } from './pagespeed.js';

const respond = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
const audits = { 'first-contentful-paint': { displayValue: '4.2 s' }, 'speed-index': { displayValue: '4.2 s' } };

test('a null performance score is "no_score", not a measurement of 0', async () => {
  const out = await fetchPageSpeedMobile('https://vexbren.fictional/', { fetchImpl: respond({ lighthouseResult: { categories: { performance: { score: null } }, audits } }) });
  assert.deepEqual(out, { ok: false, reason: 'no_score' });
  const missing = await fetchPageSpeedMobile('https://vexbren.fictional/', { fetchImpl: respond({ lighthouseResult: { categories: {}, audits } }) });
  assert.deepEqual(missing, { ok: false, reason: 'no_score' });
});

test('a real score, including a real 0, is kept', async () => {
  const zero = await fetchPageSpeedMobile('https://vexbren.fictional/', { fetchImpl: respond({ lighthouseResult: { categories: { performance: { score: 0 } }, audits: { ...audits, 'largest-contentful-paint': { displayValue: '40 s' } } } }) });
  assert.ok(zero.ok && zero.value.score === 0 && zero.value.lcp === '40 s');
  const good = await fetchPageSpeedMobile('https://vexbren.fictional/', { fetchImpl: respond({ lighthouseResult: { categories: { performance: { score: 0.87 } }, audits } }) });
  assert.ok(good.ok && good.value.score === 87);
});
