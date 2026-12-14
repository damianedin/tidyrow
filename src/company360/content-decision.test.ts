import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideContent, type ReviewFacts } from './communication-review.js';
import { renderTidyrowEmail } from './email-layout.js';

const facts: ReviewFacts = { kind: 'website_build', company_names: ['Acme'], website_host: null, audit: null, confirmed_findings: [], unconfirmed_findings: [], explanation_lines: [], price: null, pre_audit_price: null };
const good = 'Hello Acme team,\n\nWe came across your business but could not find a website.\n\nWould you like to talk about it?\n\nKind regards,\nOskar\nTidyrow';
const subject = 'A website for Acme';

test('first review passes: one pass, content untouched', () => {
  const result = decideContent(subject, good, facts, undefined, true);
  assert.deepEqual([result.passed, result.passes, result.text], [true, 1, good]);
});

test('a fixable problem is repaired and passes the second review', () => {
  const result = decideContent(subject, good.replace('about it?', 'about it!! ACT NOW and click here.'), facts, undefined, true);
  assert.equal(result.passes, 2);
  assert.equal(result.passed, true);
  assert.doesNotMatch(result.text, /!!|ACT NOW|click here/i);
});

test('still failing after the second review: exception, no third attempt', () => {
  const result = decideContent('Hello', 'Hello team,\n\nSee {link}.', facts, undefined, true);
  assert.deepEqual([result.passed, result.passes], [false, 2]);
});

test('a decided message is reviewed but never rewritten', () => {
  const edited = good.replace('about it?', 'about it. We guarantee first place on Google.');
  const result = decideContent(subject, edited, facts, undefined, false);
  assert.deepEqual([result.passed, result.passes, result.text], [false, 1, edited]);
  assert.ok(result.review.revised);
});

test('every full Tidyrow email is signed by Oskar, also when the template ends with the brand only', () => {
  const html = renderTidyrowEmail({ kind: 'before_after', subject: 'x', text: 'Hello,\n\nDone.\n\nKind regards,\nTidyrow' });
  assert.match(html, /Kind regards,<br>Oskar/);
  assert.equal(html.match(/Kind regards/g)!.length, 1);
});
