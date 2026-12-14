// Kontrola jednego prawdziwego przebiegu E2E po HUMAN_APPROVAL (TYLKO ODCZYT).
// Użycie: node scripts/e2e-check.mjs "<nazwa firmy lub fragment>" [--before before.json]
//   1) przed handoffem:  node scripts/e2e-check.mjs "SABs" > data/e2e-before.json
//   2) Run handoff now (Company 360) – jeden przebieg
//   3) po handoffie:     node scripts/e2e-check.mjs "SABs" --before data/e2e-before.json
// Sprawdza: brak duplikatu (firms/aliasy/rekordy Company 360), właściwy audyt, pakiet i price_from z Pricing Engine,
// szkic propozycji, status READY_FOR_HUMAN_REVIEW, outreach=not_started. Nic nie zapisuje i nic nie wysyła.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const [needle, ...rest] = process.argv.slice(2);
if (!needle) { console.error('Usage: node scripts/e2e-check.mjs "<company>" [--before file]'); process.exit(2); }
const beforeFile = rest.includes('--before') ? rest[rest.indexOf('--before') + 1] : null;
const base = process.env.TIDYROW_URL ?? 'http://127.0.0.1:8788';

const list = await (await fetch(`${base}/api/company360?limit=1000&q=${encodeURIComponent(needle)}`)).json();
const records = list.items;
if (records.length !== 1) { console.error(`Expected exactly one Company 360 record for "${needle}", found ${records.length}: ${records.map((r) => r.name).join(', ')}`); process.exit(1); }
const record = await (await fetch(`${base}/api/company360/${encodeURIComponent(records[0].key)}`)).json();

const db = new DatabaseSync('./data/audit.sqlite', { readOnly: true });
const firmIds = record.ids.tidyrow_firm_ids;
const firms = firmIds.length ? db.prepare(`SELECT firm_id, company_name, website, origin, source_code FROM firms WHERE firm_id IN (${firmIds.map(() => '?').join(',')})`).all(...firmIds) : [];
const sameSite = record.contact.website
  ? db.prepare('SELECT firm_id FROM firms WHERE lower(rtrim(replace(replace(website, \'https://\', \'\'), \'http://\', \'\'), \'/\')) = lower(rtrim(replace(replace(?, \'https://\', \'\'), \'http://\', \'\'), \'/\'))').all(record.contact.website)
  : [];
const audits = firmIds.length ? db.prepare(`SELECT audit_id, audit_date, audit_status, audit_score, audit_grade FROM audits WHERE firm_id IN (${firmIds.map(() => '?').join(',')}) ORDER BY audit_date`).all(...firmIds) : [];
const queue = firmIds.length ? db.prepare(`SELECT firm_id, stage, state, audit_id, attempts FROM audit_queue WHERE firm_id IN (${firmIds.map(() => '?').join(',')})`).all(...firmIds) : [];
let review = null;
try { review = JSON.parse(readFileSync('./data/growth-review.json', 'utf8')).reviews.find((item) => String(item.lead_id) === String(record.lead?.id)) ?? null; } catch { review = null; }

const state = {
  at: new Date().toISOString(),
  company: record.name.legal, key: record.key, lead: record.lead && { id: record.lead.id, approval: record.lead.human_approval, decided_by: record.lead.decided_by, package: record.lead.package, price_from: record.lead.price_from },
  tidyrow_firms: firms, firms_with_same_website: sameSite.map((row) => row.firm_id), audits, queue,
  company360: { audit: record.audit && { score: record.audit.score, grade: record.audit.grade, date: record.audit.date }, pricing: record.pricing && { package: record.pricing.package, price_from: record.pricing.price_from, scope: record.pricing.scope_gbp }, pipeline: record.pipeline, flags: record.flags, conflicts: record.conflicts },
  review: review && { status: review.status, dedup: review.dedup, package: review.package, price_from: review.price_from, draft_offer: Boolean(review.draft_offer), draft_status: review.draft_offer?.status ?? null, outreach: review.outreach },
};

if (!beforeFile) { console.log(JSON.stringify(state, null, 2)); process.exit(0); }

const before = JSON.parse(readFileSync(beforeFile, 'utf8'));
const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
check('lead approved by a human', state.lead?.approval === 'approved' && state.lead.decided_by, `${state.lead?.approval} by ${state.lead?.decided_by}`);
check('no duplicate firm in Tidyrow', state.tidyrow_firms.length <= 1 && state.firms_with_same_website.length <= 1, `firms=${state.tidyrow_firms.length}, same website=${state.firms_with_same_website.length}`);
check('no Company 360 conflict', state.company360.conflicts.length === 0, state.company360.conflicts.join('; ') || 'none');
const newAudits = state.audits.filter((a) => !before.audits.some((b) => b.audit_id === a.audit_id));
const hadAudit = before.audits.some((a) => a.audit_score !== null);
check(hadAudit ? 'existing audit reused (no extra audit)' : 'exactly one new audit', hadAudit ? newAudits.length === 0 : newAudits.length === 1, `new audits: ${newAudits.length}`);
const latest = state.audits.at(-1);
// Reguła 6: wynik ostateczny tylko dla audytu `ok`, gdy żaden etap tego audytu nie czeka w kolejce (partial/failed = niekompletny).
const stagePending = latest && state.queue.some((q) => q.audit_id === latest.audit_id && ['queued', 'leased'].includes(q.state));
check('audit complete (score final)', latest && latest.audit_status === 'ok' && !stagePending,
  `audit ${latest?.audit_id ?? '-'} ${latest?.audit_status ?? '-'}, pending stages: ${state.queue.map((q) => `${q.stage}/${q.state}`).join(', ') || 'none'}`);
check('Company 360 shows the same final audit', latest && state.company360.audit?.score === latest.audit_score, `${state.company360.audit?.score} vs ${latest?.audit_score}`);
check('previous audits unchanged', before.audits.every((b) => state.audits.some((a) => a.audit_id === b.audit_id && a.audit_score === b.audit_score)), `${before.audits.length} kept`);
const track = state.review?.dedup === 'not_applicable' ? 'website_build' : 'website_audit';
if (track === 'website_audit') {
  check('package/price from Pricing Engine', state.review?.package === state.company360.pricing?.package && state.review?.price_from === state.company360.pricing?.price_from,
    `review ${state.review?.package}/${state.review?.price_from} vs pricing ${state.company360.pricing?.package}/${state.company360.pricing?.price_from}`);
}
// Kryterium 6: Lead Intelligence po audycie (ta sama funkcja co handoff); ocena sprzed audytu zachowana jako historia.
const pa = record.post_audit;
check('post-audit Lead Intelligence from the final audit', pa?.state === 'final' && pa.audit?.audit_id === latest?.audit_id && pa.score !== null,
  `${pa?.state} · audit #${pa?.audit?.audit_id} · score ${pa?.score} (${(pa?.reasons ?? []).join(', ')})`);
check('pre-audit assessment kept as history', pa?.pre_audit?.score === record.lead?.score && pa?.pre_audit?.package === record.lead?.package && pa?.pre_audit?.price_from === record.lead?.price_from,
  `before audit: ${pa?.pre_audit?.score} · ${pa?.pre_audit?.package} £${pa?.pre_audit?.price_from}`);
check('price source = Pricing Engine of this audit; Company 360, review and proposal agree', pa?.price_source?.kind === 'pricing_engine' && pa.price_source.audit_id === latest?.audit_id
  && pa.package === state.company360.pricing?.package && pa.price_from === state.company360.pricing?.price_from && record.pricing?.final === true
  && pa.package === state.review?.package && pa.price_from === state.review?.price_from,
  `${pa?.price_source?.label} · ${pa?.package} £${pa?.price_from}`);
check('draft proposal exists', state.review?.draft_offer, state.review?.draft_status ?? 'none');
check('READY_FOR_HUMAN_REVIEW', state.review?.status === 'READY_FOR_HUMAN_REVIEW', state.review?.status ?? 'no review');
check('Company 360 shows the review status', state.company360.pipeline.offer === 'READY_FOR_HUMAN_REVIEW', state.company360.pipeline.offer);
check('outreach not started', state.review?.outreach === 'not_started' && state.company360.pipeline.outreach === 'not_started', `${state.review?.outreach} / ${state.company360.pipeline.outreach}`);
for (const item of checks) console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.name}  (${item.detail})`);
console.log(checks.every((item) => item.ok) ? 'E2E: PASS' : 'E2E: FAIL');
process.exit(checks.every((item) => item.ok) ? 0 : 1);
