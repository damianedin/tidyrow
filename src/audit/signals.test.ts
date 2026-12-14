import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collapseAsciiWhitespace, decodeEntities, phpWordCount, stripTags } from './html-text.js';
import { extractSignals, type SignalInput } from './signals.js';
import { normalizeWebsiteUrl } from './collect.js';

const page = `<!doctype html><html><head><title>Acme &amp; Sons – Plumbers</title>
<meta name="description" content="Local plumbers in Leeds">
<meta name="viewport" content="width=device-width"><link rel="canonical" href="https://mirbren.fictional/">
<meta property="og:title" content="Acme"><script type="application/ld+json">{}</script>
<script>var secret = "ignore me <b>";</script></head>
<body><h1>Acme  Plumbers</h1><h2>One</h2><h2>Two</h2>
<img src="a.jpg" alt="van"><img src="b.jpg"><img src="c.jpg" alt="">
<a href="/about">About</a><a href="https://mirbren.fictional/contact?x=1">Contact</a><a href="mailto:user87@mirbren.fictional">Mail</a>
<a href="https://valros.fictional/x">Other</a><a href="tel:0113">Call</a>
<form action="/send"></form><p>From £120 per visit. Read our reviews. Privacy policy. Cookie notice.</p>
<a href="https://facebook.com/acme">f</a><script src="https://www.googletagmanager.com/gtag/js"></script>
<img src="/wp-content/uploads/x.png" alt="x"></body></html>`;

const input = (overrides: Partial<SignalInput> = {}): SignalInput => ({
  finalUrl: 'https://mirbren.fictional/',
  redirects: 1,
  serverTimeS: 0.42,
  html: page,
  sitemapStatus: 200,
  sitemapBody: '<urlset><loc>a</loc><LOC>b</LOC></urlset>',
  robotsTxt: true,
  ...overrides,
});

test('extractSignals reads the facts audyt.php reads', () => {
  const s = extractSignals(input());
  assert.equal(s.title, 'Acme & Sons – Plumbers');
  assert.equal(s.meta_description, 'Local plumbers in Leeds');
  assert.deepEqual(s.h1, ['Acme  Plumbers']);
  assert.equal(s.h2_count, 2);
  assert.equal(s.https, true);
  assert.equal(s.viewport, true);
  assert.equal(s.canonical, true);
  assert.equal(s.open_graph, true);
  assert.equal(s.structured_data, true);
  assert.equal(s.images, 4);
  assert.equal(s.images_without_alt, 2);
  assert.equal(s.internal_links, 2);
  assert.equal(s.sitemap_xml_urls, 2);
  assert.equal(s.robots_txt, true);
  assert.equal(s.phone_link, true);
  assert.equal(s.email_link, true);
  assert.equal(s.form, true);
  assert.equal(s.prices_shown, true);
  assert.equal(s.reviews, true);
  assert.equal(s.privacy_link, true);
  assert.equal(s.cookie_notice, true);
  assert.equal(s.google_analytics, true);
  assert.equal(s.meta_pixel, false);
  assert.deepEqual(s.social, ['facebook']);
  assert.equal(s.platform, 'WordPress');
});

test('script and style content is excluded from the visible word count', () => {
  const withScript = extractSignals(input({ html: '<body><p>one two</p><script>corros beta mirros delta</script></body>' }));
  assert.equal(withScript.words_on_home, 2);
});

test('the same input always gives the same facts (pure function)', () => {
  assert.deepEqual(extractSignals(input()), extractSignals(input()));
});

test('a missing sitemap or robots.txt is reported as absent', () => {
  const s = extractSignals(input({ sitemapStatus: 404, sitemapBody: '<loc>x</loc>', robotsTxt: false }));
  assert.equal(s.sitemap_xml_urls, 0);
  assert.equal(s.robots_txt, false);
});

test('decodeEntities follows HTML 4.01: named, numeric, and leaves &apos; alone', () => {
  assert.equal(decodeEntities('A &amp; B &pound;5 &#8211; &#x2014; &eacute;'), 'A & B £5 – — é');
  assert.equal(decodeEntities('it&apos;s &unknownthing; &#0;'), 'it&apos;s &unknownthing; &#0;');
});

test('stripTags removes tags and comments and keeps a bare "<" before a space', () => {
  assert.equal(stripTags('a<b class="x>y">c</b><!-- note -->d'), 'acd');
  assert.equal(stripTags('1 < 2 and 3 > 2'), '1 < 2 and 3 > 2');
});

test('phpWordCount counts ASCII letter runs like str_word_count in the C locale', () => {
  assert.equal(phpWordCount('Hello world'), 2);
  assert.equal(phpWordCount("don't stop-me 123"), 2);
  // "é" is not an ASCII letter, so it ends the word: "caf", "au", "lait".
  assert.equal(phpWordCount('café au lait'), 3);
});

test('collapseAsciiWhitespace leaves non-breaking spaces alone, like PCRE without /u', () => {
  assert.equal(collapseAsciiWhitespace('a \n\t b  c'), 'a b  c');
});

test('internal addresses are reported as unsafe, garbage as error, and the network is never touched', async () => {
  const { collectSignals } = await import('./collect.js');
  const neverCalled = { fetchRaw: async () => { throw new Error('network must not be used'); } };
  for (const address of ['http://localhost:8787', 'http://10.0.0.5', 'https://169.254.169.254/latest', 'http://postgres:5432']) {
    const result = await collectSignals(neverCalled as never, address);
    assert.equal(result.status, 'unsafe', address);
  }
  assert.equal((await collectSignals(neverCalled as never, 'not a url')).status, 'error');
});

test('normalizeWebsiteUrl mirrors auditNormUrl', () => {
  assert.equal(normalizeWebsiteUrl(' mirbren.fictional '), 'https://mirbren.fictional');
  assert.equal(normalizeWebsiteUrl('http://mirbren.fictional/x'), 'http://mirbren.fictional/x');
  assert.equal(normalizeWebsiteUrl(''), '');
  assert.equal(normalizeWebsiteUrl('localhost'), '');
  assert.equal(normalizeWebsiteUrl('not a url'), '');
});

// --- Audit Engine v3: regresje dla fałszywych alarmów z audytu tidyrow.co.uk (#72) ---
const ownSite = `<html><head><title>Tidyrow</title>
<script>posthog.init('phc_x',{api_host:'https://eu.i.posthog.com',persistence:'memory'});</script></head>
<body><h1 class="hero-title" data-pl="Potrzebujesz <span>bazy</span>?">Need a website &amp; database?</h1><p>Sites can be moved from WordPress, Wix, Squarespace and other platforms.</p>
<a href="custom-databases/">Databases</a><a href="business-automation/">Automation</a><a href="websites/">Websites</a>
<a href="contact/">Contact</a><a href="contact/booking/">Book a call</a><a href="privacy/">Privacy</a><a href="demos/atelier/index.html">Demo</a></body></html>`;
const ownInput = (extraPages: SignalInput['extraPages'] = []): SignalInput => ({ finalUrl: 'https://www.tidyrow.co.uk/', redirects: 1, serverTimeS: 0.1, html: ownSite, sitemapStatus: 404, sitemapBody: '', robotsTxt: true, extraPages });

test('v3: platform name in page text is not platform evidence (UNKNOWN without technical signals)', () => {
  const signals = extractSignals(ownInput());
  assert.equal(signals.platform, 'unknown');
  assert.deepEqual(signals.h1, ['Need a website & database?'], 'H1 text is not cut inside a quoted attribute');
  assert.equal(extractSignals(input()).platform, 'WordPress', 'real asset path /wp-content/ is evidence');
});

test('v3: contact form on /contact/ counts as lead capture; existing service pages are detected', async () => {
  const { selectExtraPages } = await import('./collect.js');
  const { findingsFor } = await import('./findings.js');
  const picked = selectExtraPages(new URL('https://www.tidyrow.co.uk/'), ownSite).map((p) => `${p.kind}:${new URL(p.url).pathname}`);
  assert.deepEqual(picked, ['contact:/contact/', 'booking:/contact/booking/', 'service:/custom-databases/', 'service:/business-automation/', 'privacy:/privacy/']);
  const signals = extractSignals(ownInput([{ url: 'https://www.tidyrow.co.uk/contact/', kind: 'contact', html: '<form action="/send"><input name="email"></form>' }]));
  assert.equal(signals.form, true);
  assert.equal(signals.form_source, 'https://www.tidyrow.co.uk/contact/');
  assert.deepEqual(signals.service_pages, ['/custom-databases', '/business-automation', '/websites']);
  const texts = findingsFor({ ...signals, pagespeed_mobile: null }).map((f) => f.text);
  assert.ok(!texts.some((t) => /capture an enquiry|service pages/.test(t)));
});

test('v3: cookieless analytics does not produce a cookie problem', async () => {
  const { findingsFor } = await import('./findings.js');
  const signals = extractSignals(ownInput());
  assert.equal(signals.analytics_cookies, 'no');
  assert.ok(!findingsFor({ ...signals, pagespeed_mobile: null }).some((f) => /cookie/i.test(f.text)));
  // Ta sama analityka z domyślnym zapisem (cookies): brak informacji o cookies jest tylko „do sprawdzenia”, nie wnioskiem prawnym.
  const withCookies = extractSignals({ ...ownInput(), html: ownSite.replace(",persistence:'memory'", '') });
  const cookie = findingsFor({ ...withCookies, pagespeed_mobile: null }).find((f) => /cookie/i.test(f.text));
  assert.equal(cookie?.confidence, 'review');
});
