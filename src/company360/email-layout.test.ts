import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emailForDelivery, emailStyle, plainText, renderTidyrowEmail } from './email-layout.js';
import { renderEmailHtml } from './messages.js';

const TEXT = 'Hello Acme team,\n\nWe looked at your pages and noticed two things.\n\nWould you like us to send you the full website review?\n\nKind regards,\nOskar\nTidyrow';
const content = { kind: 'website_review', subject: 'A few things we noticed', text: TEXT };

test('one Tidyrow layout: inline logo with fallback, plain text, no local paths; replies stay light; LINKARO separate', () => {
  const mail = emailForDelivery(content);
  assert.match(mail.html, /src="cid:tidyrow-logo"[^>]*|alt="Tidyrow Systems"/);
  assert.doesNotMatch(mail.html, /[A-Z]:\\|file:|£|background-image/);
  assert.match(mail.html, /full website review/);
  assert.equal(mail.attachments.length, 3); // logo + dwie małe ikony stopki
  assert.match(mail.text, /Kind regards,\nOskar\nTidyrow Systems\nwww\.tidyrow\.co\.uk\nhello@tidyrow\.co\.uk\n\nSent by Oskar Kwiatek, Edinburgh\. How I use business contact details: https:\/\/www\.tidyrow\.co\.uk\/privacy\/$/);
  assert.match(mail.html, /href="https:\/\/www\.tidyrow\.co\.uk\/"[^>]*>www\.tidyrow\.co\.uk<\/a>/);
  assert.match(mail.html, /href="mailto:hello@tidyrow\.co\.uk"/);
  assert.doesNotMatch(mail.html.replace(/alt="Tidyrow Systems"/, ''), />Tidyrow Systems/);
  assert.match(renderTidyrowEmail(content), /src="data:image\/png;base64,/);
  // Podgląd = wersja do wysyłki: różni się wyłącznie sposobem osadzenia logo.
  let images = 0;
  const cids = ['tidyrow-logo', 'tidyrow-icon-web', 'tidyrow-icon-mail'];
  assert.equal(renderTidyrowEmail(content).replace(/data:image\/png;base64,[A-Za-z0-9+\/=]+/g, () => `cid:${cids[images++]}`), mail.html);
  assert.equal((mail.html.match(/<img/g) ?? []).length, 3);
  assert.doesNotMatch(mail.html + mail.text, /\b(null|undefined)\b|£/);
  assert.doesNotMatch(renderTidyrowEmail({ ...content, kind: 'reply' }), /<img/);
  assert.doesNotMatch(renderEmailHtml({ kind: 'claim_profile', subject: 's', text: 't', cta: null }), /tidyrow/i);
});

test('email style: a personal note passes, promotion wording is MARKETING-LIKE', () => {
  assert.equal(emailStyle(content.subject, TEXT), 'PERSONAL');
  assert.equal(emailStyle('Limited time offer!', TEXT), 'MARKETING-LIKE');
});

test('podpis z samą marką zamiast imienia nie powtarza „Tidyrow”', () => {
  const text = plainText({ kind: 'proposal', subject: 's', text: 'Hello team,\n\nBody.\n\nKind regards,\nTidyrow' });
  assert.equal(text, 'Hello team,\n\nBody.\n\nKind regards,\nOskar\nTidyrow Systems\nwww.tidyrow.co.uk\nhello@tidyrow.co.uk\n\nSent by Oskar Kwiatek, Edinburgh. How I use business contact details: https://www.tidyrow.co.uk/privacy/');
});
