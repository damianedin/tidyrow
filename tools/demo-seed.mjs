// Creates a DEMO database for showing the dashboard before real LINKARO data is connected.
//   node tools/demo-seed.mjs [path]      (default: data/demo.sqlite; requires `npm run build`)
// Every company is named "DEMO ..." and uses pages captured for the PHP parity check (tools/php-parity/fixtures).
// PageSpeed values on two demo companies are SIMULATED to show a complete audit; they are not measurements.
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../dist/db/db.js';
import { applyScore, completePageSpeed, saveAudit, upsertFirm, enqueueFirm, finishSignalsStage } from '../dist/db/repo.js';
import { extractSignals } from '../dist/audit/signals.js';

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(process.argv[2] ?? join(here, '..', 'data', 'demo.sqlite'));
for (const suffix of ['', '-wal', '-shm']) rmSync(target + suffix, { force: true });
const db = openDatabase(target);

const fixtures = join(here, 'php-parity', 'fixtures');
const load = (name) => JSON.parse(readFileSync(join(fixtures, `${name}.json`), 'utf8'));
const day = (n) => new Date(Date.UTC(2026, 11, 9, 7, 30) - n * 86_400_000).toISOString();

const demo = [
  { id: 'demo-01', name: 'DEMO · Example Domain Ltd', fx: 'example-com', city: 'Leeds', sector: 'J', sic: ['62012'], age: 0 },
  { id: 'demo-02', name: 'DEMO · Tidyrow (own site)', fx: 'www-tidyrow-co-uk', city: 'York', sector: 'J', sic: ['62020'], age: 0, psi: 91 },
  { id: 'demo-03', name: 'DEMO · Python Software', fx: 'www-python-org', city: 'Leeds', sector: 'J', sic: ['62012'], age: 1, psi: 64 },
  { id: 'demo-04', name: 'DEMO · Public Services Portal', fx: 'www-gov-uk', city: 'Hull', sector: 'O', sic: ['84110'], age: 1 },
  { id: 'demo-05', name: 'DEMO · Health Information Service', fx: 'www-nhs-uk', city: 'Sheffield', sector: 'Q', sic: ['86900'], age: 2 },
  { id: 'demo-06', name: 'DEMO · Café & Bar (synthetic page)', fx: 'synthetic-entities', city: 'York', sector: 'I', sic: ['56101'], age: 2 },
  { id: 'demo-07', name: 'DEMO · Plumbing Links (synthetic page)', fx: 'synthetic-links-media', city: 'Leeds', sector: 'F', sic: ['43220'], age: 3 },
  { id: 'demo-08', name: 'DEMO · Shop & Social (synthetic page)', fx: 'synthetic-platforms', city: 'Hull', sector: 'G', sic: ['47910'], age: 3 },
  { id: 'demo-09', name: 'DEMO · Broken Markup Ltd (synthetic page)', fx: 'synthetic-malformed', city: 'Sheffield', sector: 'F', sic: ['41202'], age: 4 },
];
const failures = [
  { id: 'demo-10', name: 'DEMO · Offline Roofing Ltd', city: 'Leeds', sector: 'F', sic: ['43910'], site: 'https://offline-roofing.example', status: 'unreachable', error: 'home page not fetched (network)' },
  { id: 'demo-11', name: 'DEMO · Closed Door Studio', city: 'York', sector: 'M', sic: ['74100'], site: 'https://closed-door.example', status: 'blocked_robots', error: 'robots.txt disallows the home page' },
];

for (const d of demo) {
  const fx = load(d.fx);
  const site = fx.finalUrl;
  upsertFirm(db, { firm_id: d.id, company_name: d.name, website: site, website_status: 'confirmed', city: d.city, postcode: null, sic_codes: d.sic, sector: d.sector, source_code: 'demo' }, day(d.age + 1));
  const facts = extractSignals(fx);
  const auditId = saveAudit(db, { firmId: d.id, companyName: d.name, website: site, auditDateIso: day(d.age), status: 'partial', facts, signalsVersion: 1, httpStatus: 200, durationMs: 4200, error: null });
  if (d.psi) {
    completePageSpeed(db, d.id, auditId, { score: d.psi, lcp: '(demo)', speed_index: '(demo)', cls: '(demo)', tbt: '(demo)' });
  }
  applyScore(db, auditId);
}
// An older, weaker audit of the same company to show history and change over time.
{
  const fx = load('example-com');
  const weaker = extractSignals({ ...fx, html: fx.html.replace(/<title>.*?<\/title>/is, ''), sitemapStatus: 404, sitemapBody: '' });
  const id = saveAudit(db, { firmId: 'demo-01', companyName: 'DEMO · Example Domain Ltd', website: fx.finalUrl, auditDateIso: day(30), status: 'partial', facts: weaker, signalsVersion: 1, httpStatus: 200, durationMs: 3900, error: null });
  applyScore(db, id);
  // saveAudit makes the newest-written row "latest"; restore the real latest audit for this firm.
  const latest = db.prepare('SELECT audit_id FROM audits WHERE firm_id = ? ORDER BY audit_date DESC LIMIT 1').get('demo-01');
  const row = db.prepare('SELECT audit_score, audit_grade, audit_date, audit_status FROM audits WHERE audit_id = ?').get(latest.audit_id);
  db.prepare('UPDATE audit_latest SET audit_id = ?, audit_score = ?, audit_grade = ?, audit_date = ?, audit_status = ? WHERE firm_id = ?').run(latest.audit_id, row.audit_score, row.audit_grade, row.audit_date, row.audit_status, 'demo-01');
}
for (const f of failures) {
  upsertFirm(db, { firm_id: f.id, company_name: f.name, website: f.site, website_status: 'probable', city: f.city, postcode: null, sic_codes: f.sic, sector: f.sector, source_code: 'demo' }, day(2));
  saveAudit(db, { firmId: f.id, companyName: f.name, website: f.site, auditDateIso: day(1), status: f.status, facts: null, signalsVersion: null, httpStatus: null, durationMs: 800, error: f.error });
}
// Two firms still waiting in the queue.
for (const [id, name, city] of [['demo-12', 'DEMO · Waiting Bakery', 'Hull'], ['demo-13', 'DEMO · Waiting Joinery', 'York']]) {
  upsertFirm(db, { firm_id: id, company_name: name, website: `https://${id}.example`, website_status: 'confirmed', city, postcode: null, sic_codes: ['10710'], sector: 'C', source_code: 'demo' }, day(0));
  enqueueFirm(db, id, day(0));
}
db.prepare(`INSERT INTO sync_runs (started_at, finished_at, status, pages, seen, eligible, added) VALUES (?, ?, 'ok', 1, 13, 13, 13)`).run(day(0), day(0));
console.log(`demo database written to ${target}`);
db.close();
