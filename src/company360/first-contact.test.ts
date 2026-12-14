import { test } from 'node:test';
import assert from 'node:assert/strict';
import { businessType, firstContact, pickFindings, plainFinding } from './first-contact.js';
import { reviewCommunication } from './communication-review.js';

const finding = (area: string, text: string, severity = 'high') => ({ area, text, severity, confidence: 'confirmed' }) as never;
const FINDINGS = [finding('speed', 'The page does not adapt to phone screens.'), finding('seo', 'No meta description.', 'medium'), finding('tracking', 'No analytics detected.', 'medium')];
const input = { name: 'Acme', site: 'mirbren.fictional', where: 'Leeds', category: null, findings: FINDINGS };

test('business type comes from the category, then the name; unknown stays general', () => {
  assert.equal(businessType(null, 'DLM Hypnotherapy'), 'care');
  assert.equal(businessType('Consulting', 'North Ltd'), 'professional');
  assert.equal(businessType(null, 'Barton Roofing'), 'trade');
  assert.equal(businessType(null, 'Acme Ltd'), 'general');
});

test('findings: one per area, owner-facing areas first, a single big issue is enough, never padded', () => {
  assert.deepEqual(pickFindings(FINDINGS).map((f) => f.area), ['speed', 'seo']);
  assert.deepEqual(pickFindings([FINDINGS[0]!, finding('trust', 'No privacy notice.', 'medium')]).map((f) => f.area), ['speed']);
  assert.deepEqual(pickFindings([FINDINGS[2]!]).map((f) => f.area), ['tracking']);
});

test('messages differ by context, carry no price and pass review as a personal note', () => {
  const variants = [
    firstContact({ ...input, name: 'Glow Beauty' }),
    firstContact({ ...input, name: 'North Consulting' }),
    firstContact({ ...input, name: 'Barton Roofing', findings: [FINDINGS[0]!] }),
  ];
  assert.equal(new Set(variants.map((v) => v.lines[4])).size, 3);
  for (const v of variants) {
    const name = v.lines[0]!.slice(6, -6);
    const text = [...v.lines, '', 'Kind regards,', 'Oskar', 'Tidyrow'].join('\n');
    const review = reviewCommunication(v.subject, text, {
      kind: 'website_review', company_names: [name], website_host: 'mirbren.fictional', audit: { score: 45, pagespeed: null },
      confirmed_findings: FINDINGS.map((f) => plainFinding((f as { text: string }).text)), unconfirmed_findings: [], explanation_lines: [], price: null, pre_audit_price: null,
    });
    assert.equal(review.verdict, 'READY_FOR_DAMIAN_REVIEW', JSON.stringify(review.checks.filter((c) => c.status !== 'PASS')));
    assert.equal(review.cold_mail_risk, 'LOW');
    assert.equal(review.checks.find((c) => c.id === 'email_style')!.detail, 'PERSONAL_PROFESSIONAL');
    assert.doesNotMatch(text, /£|price|quote/i);
  }
});
