import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as intent from './intent.js';
import { classifyIntent } from './intent.js';

test('intent: self-promotion and job adverts are never HIGH; a real request with a service is', () => {
  assert.equal(classifyIntent('Can anyone recommend a web designer? Need a website for my salon this week').level, 'HIGH');
  assert.equal(classifyIntent('Can anyone recommend a web designer? Need a new website, want to avoid cowboys').level, 'HIGH');
  assert.equal(classifyIntent("Looking for someone to fix our website, it's really slow. Recommendations?").level, 'HIGH');
  for (const ad of [
    "I'm a web designer in Leeds – DM me for a website, 20% off this month!",
    'We offer SEO and web design, check out our portfolio. Can anyone recommend us?',
    'Hiring: web developer needed, apply now, salary £30k',
  ]) assert.notEqual(classifyIntent(ad).level, 'HIGH', ad);
  assert.equal(classifyIntent('Lovely weather in Leeds today').level, 'LOW');
  assert.ok(!Object.keys(intent).some((name) => /post(?!ing)|publish|send|reply/i.test(name) && name !== 'INTENT_SOURCES'), 'no posting function');
});
