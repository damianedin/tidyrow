import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDatabase } from '../db/db.js';
import { contactReadiness } from './contact-readiness.js';
import { withChecks } from './aggregate.js';
import { CONFLICT_PREFIX, loadVerifications, needsCheck, saveVerifications, verifyContact, type Dns, type SiteFetcher, type Subject } from './contact-verification.js';
import type { Registry } from '../compliance/subscriber-resolver.js';

const HOME = `<title>MOT in Broxburn | oberros</title><a href="/contact">Contact</a> <p>oberros, Broxburn. Call 01632 960 004</p>
<a href="mailto:enquiry@oberros.fictional">email</a> <a href="https://www.facebook.com/oberros">fb</a>`;
const fetcher = (pages: Record<string, string>, status = 200): SiteFetcher => ({
  fetchRaw: async (url) => (url.href in pages
    ? { ok: true, status, url, redirects: 0, elapsedMs: 1, ttfbMs: 1, contentType: 'text/html', body: pages[url.href]! }
    : { ok: false, reason: 'network' }),
});
const dns: Dns = { host: async (name) => name !== 'gone.example', mx: async (domain) => domain !== 'nomail.example' };
const subject = (extra: Partial<Subject> = {}): Subject => ({ name: 'oberros Garage', website: 'https://oberros.fictional/', email: 'enquiry@oberros.fictional', town: 'Broxburn', ...extra });
const site = fetcher({ 'https://oberros.fictional/': HOME });
const run = async (input: Subject, using = site) => Object.fromEntries((await verifyContact(input, using, dns)).map((check) => [check.field, check]));

test('evidence on the company website verifies website, email, phone and facebook', async () => {
  const result = await run(subject({ phone: '+44 1632 960 004', facebook: 'https://facebook.com/oberros' }));
  assert.deepEqual(['website', 'email', 'phone', 'facebook'].map((field) => result[field]!.status), ['VERIFIED', 'VERIFIED', 'VERIFIED', 'VERIFIED']);
  assert.equal(result.email!.source_type, 'OFFICIAL_WEBSITE');
});

test('an existing domain alone never verifies an address and nothing is guessed', async () => {
  const result = await run(subject({ email: 'office@oberros.fictional', facebook: 'https://facebook.com/someoneelse' }));
  assert.equal(result.email!.status, 'PROBABLE');
  assert.equal(result.facebook!.status, 'AMBIGUOUS', 'the site links a different profile');
});

test('manual entry with a recorded source is verified against a confirmed domain', async () => {
  const result = await run(subject({ email: 'office@oberros.fictional', provenance: { email: 'their Facebook page https://facebook.com/oberros' } }));
  assert.deepEqual([result.email!.status, result.email!.source_type], ['VERIFIED', 'FACEBOOK']);
});

test('broken, foreign and unreachable sites are told apart; every value gets a result', async () => {
  assert.equal((await run(subject({ website: 'https://gone.example/' }))).website!.status, 'INVALID');
  assert.equal((await run(subject({ name: 'Zeta Plumbing', email: null }), fetcher({ 'https://oberros.fictional/': '<title>Something else</title>' }))).website!.status, 'AMBIGUOUS');
  const down = await run(subject({ phone: '07700 900123' }), fetcher({}));
  assert.deepEqual([down.website!.status, down.phone!.status], ['RETRY', 'RETRY']);
  assert.equal((await run(subject({ email: 'a@nomail.example' }))).email!.status, 'INVALID');
  const unproven = await run(subject({ website: null, phone: '07700 900123', facebook: 'https://facebook.com/oberros' }));
  assert.deepEqual([unproven.phone!.status, unproven.facebook!.status], ['UNCONFIRMED', 'PROBABLE']);
});

test('readiness: checking is not a task, a verified email is enough, a changed value is checked again', async () => {
  const base = { phone: null, facebook: null, instagram: null, website: null, audit_form: null, address: null };
  const input = { ...base, email: { value: 'enquiry@oberros.fictional', source: 'manual' as const } };
  const pending = contactReadiness(input);
  assert.deepEqual([pending.readiness, pending.checking, pending.needs_human], ['CONTACT_NEEDS_VERIFICATION', true, false]);
  const checks = await verifyContact(subject(), site, dns);
  assert.equal(contactReadiness(withChecks(input, checks)).readiness, 'CONTACT_READY');
  const db = openDatabase(':memory:');
  saveVerifications(db, 'k', checks);
  const record = { key: 'k', name: { legal: 'oberros Garage', trading: null }, ids: { ch_number: null }, contact: { website: 'https://oberros.fictional/', email: 'enquiry@oberros.fictional', phone: null, facebook: null, instagram: null, postcode: null, town: null } };
  assert.equal(needsCheck(record, loadVerifications(db).get('k')!), false);
  assert.equal(needsCheck({ ...record, contact: { ...record.contact, email: 'user92@oberros.fictional' } }, loadVerifications(db).get('k')!), true);
});

test('an address hidden by Cloudflare email protection is read from the page', async () => {
  const key = 0x42;
  const hidden = [key, ...[...'office@oberros.fictional'].map((char) => char.charCodeAt(0) ^ key)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  const page = `<title>oberros, Broxburn</title><span data-cfemail="${hidden}">[email protected]</span>`;
  assert.equal((await run(subject({ email: 'office@oberros.fictional' }), fetcher({ 'https://oberros.fictional/': page }))).email!.status, 'VERIFIED');
});

test('only a whole address and a whole phone number count as evidence', async () => {
  const page = '<title>oberros, Broxburn</title><p>xenquiry@oberros.fictional.example Ref 1207824 ordered 557179</p>';
  const result = await run(subject({ phone: '07700 900123' }), fetcher({ 'https://oberros.fictional/': page }));
  assert.notEqual(result.email!.status, 'VERIFIED');
  assert.notEqual(result.phone!.status, 'VERIFIED');
  const tel = await run(subject({ phone: '07700 900123' }), fetcher({ 'https://oberros.fictional/': '<title>oberros, Broxburn</title><a href="tel:+44 7700 900123">call</a>' }));
  assert.equal(tel.phone!.status, 'VERIFIED');
});

test('a bare platform domain is never a company website', async () => {
  assert.equal((await run(subject({ website: 'https://wixsite.com/' }))).website!.status, 'INVALID');
});

// Wzbogacenie krzyżowe: numer spółki z własnej strony sprawdzany w Companies House, zanim cokolwiek trafi do człowieka.
const SABS_HOME = '<title>SABS Travel</title><p>SABS Travel Technologies is a trading name of Portall Travel Limited. Company Reg No. 6791378</p>';
const registryOf = (companies: Record<string, string>): Registry => async (path) => {
  const number = decodeURIComponent(path.replace('/company/', ''));
  return companies[number] ? { company_status: 'active', company_name: companies[number] } : null;
};
const sabs: Subject = { name: 'SABS Travel Technologies', website: 'https://quilros.fictional/' };

test('the site names its registered company: the website is verified automatically, without the owner', async () => {
  const using = fetcher({ 'https://quilros.fictional/': SABS_HOME });
  const without = (await verifyContact(sabs, using, dns)).find((check) => check.field === 'website')!;
  assert.notEqual(without.status, 'VERIFIED', 'bez Companies House sama strona nie wystarcza');
  const withRegistry = (await verifyContact(sabs, using, dns, registryOf({ '06791378': 'PORTALL TRAVEL LIMITED' }))).find((check) => check.field === 'website')!;
  assert.equal(withRegistry.status, 'VERIFIED');
  assert.match(withRegistry.reason, /06791378/);
});

test('a trading-name disclosure must name the whole registered company, not a prefix of it', async () => {
  const longer = '<title>SABS Travel</title><p>SABS Travel Technologies is a trading name of Portall Travel Group. Company Reg No. 6791378</p>';
  const using = fetcher({ 'https://quilros.fictional/': longer });
  const check = (await verifyContact(sabs, using, dns, registryOf({ '06791378': 'PORTALL TRAVEL LIMITED' }))).find((item) => item.field === 'website')!;
  assert.notEqual(check.status, 'VERIFIED', '„Portall Travel Group” nie jest „Portall Travel Limited”');
});

test('a number on the site that belongs to another active company is a real conflict, not evidence', async () => {
  const using = fetcher({ 'https://quilros.fictional/': SABS_HOME });
  const check = (await verifyContact(sabs, using, dns, registryOf({ '06791378': 'SOMEONE ELSE PLC' }))).find((item) => item.field === 'website')!;
  assert.equal(check.status, 'AMBIGUOUS');
  assert.ok(check.reason.startsWith(CONFLICT_PREFIX), 'konflikt jest oznaczony osobno (jedyny powód zadania dla właściciela)');
});
