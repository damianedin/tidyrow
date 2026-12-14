// Finalny preflight przed włączeniem GROWTH_HANDOFF_INTERVAL_MIN (tylko odczyt: nic nie zapisuje, nie uruchamia handoff).
// Użycie: node --env-file=.env scripts/interval-preflight.mjs [--expect-interval 15]
// Dane logowania LINKARO są czytane ze zmiennych środowiska i nigdy nie są wypisywane.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readdirSync, readFileSync } from 'node:fs';

const base = 'http://127.0.0.1:8788';
const expectArg = process.argv.indexOf('--expect-interval');
const expectInterval = expectArg > 0 ? Number(process.argv[expectArg + 1]) : null;
const results = [];
const check = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail });

const automation = await (await fetch(`${base}/api/automation`)).json();
const report = await (await fetch(`${base}/api/company360?limit=1`)).json();
const auth = `Basic ${Buffer.from(`${process.env.LINKARO_API_USER}:${process.env.LINKARO_API_PASSWORD}`).toString('base64')}`;
const exportRes = await fetch(new URL('/api/growth/leads/export', process.env.LINKARO_API_URL), { headers: { authorization: auth, accept: 'application/json' } });
const exp = exportRes.ok ? await exportRes.json() : null;
const leads = exp ? [...exp.audit, ...exp.websiteBuild, ...exp.skipped].map((item) => item.lead) : [];

check('Tidyrow server up, handoff available', automation.handoff_available, `handoff_available=${automation.handoff_available}`);
check('auto_send = false (LINKARO)', report.auto_send === false || report.auto_send?.enabled === false, JSON.stringify(report.auto_send));
check('outreach = STOP', automation.outreach === 'not_started' && exp?.outreach === 'not_started', `${automation.outreach} / ${exp?.outreach}`);
check('HUMAN APPROVAL: export contains only human-approved leads', exp && leads.every((lead) => lead.approved_by && lead.approved_at), `${leads.length} approved lead(s) in export`);
check('no handoff or batch running', !automation.batch_running, `batch_running=${automation.batch_running}`);
check('audit queue empty (nothing would be re-audited)', automation.audit_queue.queued === 0 && automation.audit_queue.running === 0 && automation.audit_queue.failed === 0, JSON.stringify(automation.audit_queue));
check('last handoff runs succeeded', (automation.recent_runs ?? []).length > 0 && automation.recent_runs.every((run) => run.ok), `${(automation.recent_runs ?? []).length} logged run(s)`);
check('handoff log present (recovery trail)', existsSync(process.env.GROWTH_HANDOFF_LOG ?? './data/growth-handoff-log.jsonl'), process.env.GROWTH_HANDOFF_LOG ?? './data/growth-handoff-log.jsonl');
check('PageSpeed key present (both audit stages)', Boolean(process.env.PAGESPEED_API_KEY), process.env.PAGESPEED_API_KEY ? 'set' : 'missing → audits complete without PageSpeed');
// Realny skan zbudowanego kodu handoff: żadnych wywołań wyszukiwarek / Discovery.
const growthDir = './dist/growth';
const searchHits = readdirSync(growthDir).filter((file) => file.endsWith('.js'))
  .filter((file) => /brave|api\.search\.brave|discovery\/runs|places\.googleapis/i.test(readFileSync(`${growthDir}/${file}`, 'utf8')));
check('no Discovery / Brave calls in built handoff code', searchHits.length === 0, searchHits.length ? searchHits.join(', ') : `${readdirSync(growthDir).filter((f) => f.endsWith('.js')).length} file(s) scanned`);
// Brak automatycznego zatwierdzania: kod handoff nie woła decyzji LINKARO (decyzja tylko z panelu, przez człowieka).
const approveHits = readdirSync(growthDir).filter((file) => file.endsWith('.js')).filter((file) => /\/decision|leadDecision/.test(readFileSync(`${growthDir}/${file}`, 'utf8')));
check('no automatic lead approval in handoff code', approveHits.length === 0, approveHits.join(', ') || 'no decision calls');
// Idempotencja i bramka „audyt ukończony przed READY”: pokryte testami regresyjnymi handoff (npm test).
check('handoff idempotent + audit complete before READY (regression tests present)', existsSync('./dist-test/growth/handoff.test.js') && /idempotent/.test(readFileSync('./dist-test/growth/handoff.test.js', 'utf8')) && /complete audit/.test(readFileSync('./dist-test/growth/handoff.test.js', 'utf8')), 'dist-test/growth/handoff.test.js');
const db = new DatabaseSync('./data/audit.sqlite', { readOnly: true });
check('SQLite integrity', db.prepare('PRAGMA integrity_check').get().integrity_check === 'ok', 'integrity_check');
const incomplete = db.prepare(`SELECT COUNT(*) AS n FROM audit_latest WHERE audit_status <> 'ok'`).get().n;
check('no incomplete latest audits', incomplete === 0, `${incomplete} not ok`);
const review = existsSync('./data/growth-review.json') ? JSON.parse(readFileSync('./data/growth-review.json', 'utf8')) : null;
check('every approved lead already has a review package', review && leads.every((lead) => review.reviews.some((item) => String(item.lead_id) === String(lead.lead_id))), `${review?.reviews?.length ?? 0} package(s)`);
const current = automation.handoff_interval_min;
check(expectInterval === null ? 'interval currently OFF (0)' : `interval = ${expectInterval}`, expectInterval === null ? current === 0 : current === expectInterval, `GROWTH_HANDOFF_INTERVAL_MIN=${current}`);

for (const result of results) console.log(`${result.ok ? 'PASS' : 'FAIL'}  ${result.name}  (${result.detail})`);
const failed = results.filter((result) => !result.ok);
console.log(failed.length ? `PREFLIGHT: FAIL (${failed.length})` : 'PREFLIGHT: READY');
process.exit(failed.length ? 1 : 0);
