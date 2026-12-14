// Compares the TypeScript signals with the real auditSignals() from audyt.php on the same saved pages.
//   node tools/php-parity/parity.mjs capture <url...>   saves live pages as fixtures (robots.txt respected, 1 request per page set)
//   node tools/php-parity/parity.mjs synthetic          writes tricky hand-made fixtures (no network)
//   node tools/php-parity/parity.mjs compare            runs both implementations on every fixture and prints differences
// Requires `npm run build` first (it imports from dist/).
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractSignals } from '../../dist/audit/signals.js';
import { areaScores } from '../../dist/audit/scoring.js';
import { PoliteFetcher } from '../../dist/net/fetcher.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, 'fixtures');
const AUDYT = process.env.AUDYT_PHP ?? 'C:/example/example-drive/PROJECTS/Tidyrow Systems/_do-wgrania-crm/admin/audyt.php';
const slug = (value) => value.replace(/^https?:\/\//, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase();

async function capture(urls) {
  mkdirSync(fixtures, { recursive: true });
  const fetcher = new PoliteFetcher({ minIntervalMs: 2000 });
  for (const raw of urls) {
    const home = await fetcher.fetchRaw(new URL(raw));
    if (!home.ok || home.status !== 200) { console.log(`skip ${raw}: ${home.ok ? home.status : home.reason}`); continue; }
    const sitemap = await fetcher.fetchRaw(new URL('/sitemap.xml', home.url.origin), { maxBytes: 5_000_000 });
    const robots = await fetcher.fetchRaw(new URL('/robots.txt', home.url.origin), { wantBody: false, respectRobots: false });
    const fixture = {
      finalUrl: home.url.href, redirects: home.redirects, serverTimeS: Math.round(home.elapsedMs / 10) / 100, html: home.body,
      sitemapStatus: sitemap.ok ? sitemap.status : 0, sitemapBody: sitemap.ok ? sitemap.body : '', robotsTxt: robots.ok && robots.status === 200,
    };
    writeFileSync(join(fixtures, `${slug(raw)}.json`), JSON.stringify(fixture));
    console.log(`saved ${raw} (${home.body.length} chars)`);
  }
}

function synthetic() {
  mkdirSync(fixtures, { recursive: true });
  const base = { finalUrl: 'https://acmevex.fictional/', redirects: 1, serverTimeS: 0.4, sitemapStatus: 200, sitemapBody: '<urlset><loc>a</loc><LOC>b</LOC><loc>c</loc></urlset>', robotsTxt: true };
  const pages = {
    'synthetic-entities': '<html><head><title>  Caf&eacute; &amp; Bar &#8211; &apos;Best&apos; &unknown; </title><meta name="description" content="A &pound;5 deal"></head><body><h1>Hello &nbsp;<b>world</b></h1><p>Price: £\u00a05 and €7. caf\u00e9 au lait &mdash; don\'t stop-me. 123 - -- x</p></body></html>',
    'synthetic-links-media': '<body><a href="/a">A</a><a href="/a?x=1">A2</a><a HREF="https://acmevex.fictional/b#top">B</a><a href=\'https://acmevex.fictional/c\'>C</a><a href="https://elsewhere.com/acmevex.fictional">X</a><a href="mailto:user20@treybren.fictional">m</a><IMG SRC=x.png><img src=y.png alt="ok"><img alt=""><svg><text>hidden words here</text></svg><noscript>no script words</noscript><style>.a{color:red}</style><!-- comment words --><p>visible words only</p></body>',
    'synthetic-platforms': '<html><head><script src="https://cdn.shopify.com/x.js"></script></head><body><form></form><a href="https://www.instagram.com/acme/">i</a><a href="https://youtube.com/acme">y</a> Subscribe to our newsletter. Book now. <script>fbq("init")</script> clarity.ms posthog tawk.to Trustpilot ★ cookie privacy</body></html>',
    'synthetic-malformed': '<html><title>No close<body><h1>Open h1<h2>x</h2><p>1 < 2 and 3 > 2 <b attr="a>b">bold</b> tail <unclosed',
  };
  for (const [name, html] of Object.entries(pages)) writeFileSync(join(fixtures, `${name}.json`), JSON.stringify({ ...base, html }));
  console.log(`wrote ${Object.keys(pages).length} synthetic fixtures`);
}

function compare() {
  let failed = 0;
  const files = readdirSync(fixtures).filter((f) => f.endsWith('.json')).sort();
  for (const file of files) {
    const path = join(fixtures, file);
    const fx = JSON.parse(readFileSync(path, 'utf8'));
    const run = (extra) => JSON.parse(execFileSync('php', [join(here, 'harness.php'), path, AUDYT, ...extra], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
    const php = run([]);
    const ts = extractSignals(fx);
    const diffs = [];
    for (const key of new Set([...Object.keys(php.facts), ...Object.keys(ts)])) {
      const a = JSON.stringify(php.facts[key]);
      const b = JSON.stringify(ts[key]);
      if (a !== b) diffs.push(`  ${key}: php=${a} ts=${b}`);
    }
    // Punktacja obszarów: ten sam wynik co auditRules() bez PageSpeed i przy zmierzonym wyniku 73 oraz 0 i 100.
    for (const psi of [null, 73, 0, 100]) {
      const phpScores = psi === null ? php.scores : run([`--psi=${psi}`]).scores;
      const tsScores = areaScores({ ...ts, pagespeed_mobile: psi === null ? null : { score: psi, lcp: '', speed_index: '', cls: '', tbt: '' } });
      for (const area of Object.keys(phpScores)) {
        if (phpScores[area] !== tsScores[area]) diffs.push(`  score[${area}] psi=${psi}: php=${phpScores[area]} ts=${tsScores[area]}`);
      }
    }
    console.log(`${diffs.length === 0 ? 'OK  ' : 'DIFF'} ${file}`);
    if (diffs.length) { failed += 1; console.log(diffs.join('\n')); }
  }
  console.log(`\n${files.length - failed}/${files.length} fixtures identical`);
  process.exitCode = failed === 0 ? 0 : 1;
}

const [command, ...rest] = process.argv.slice(2);
if (command === 'capture') await capture(rest);
else if (command === 'synthetic') synthetic();
else if (command === 'compare') compare();
else console.log('usage: parity.mjs capture <url...> | synthetic | compare');
