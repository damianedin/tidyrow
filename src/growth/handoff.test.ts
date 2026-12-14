import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { addFirmAlias, applyScore, saveAudit, upsertFirm } from '../db/repo.js';
import { extractSignals } from '../audit/signals.js';
import { runGrowthHandoff, type HandoffExport } from './handoff.js';
import { runBatch } from '../audit/runner.js';
import { buildOfferDrafts } from '../pricing/offers.js';
import { beforeAfter } from '../company360/before-after.js';

const ID = (n: number) => `00000000-0000-5000-8000-${String(n).padStart(12, '0')}`;
const NOW = '2026-12-10T12:00:00.000Z';
const lead = (n: number, website: string | null, extra: Record<string, unknown> = {}) => ({
  lead_id: String(n), name: `Lead ${n} Ltd`, ch_number: `SC90000${n}`, website, website_status: website ? 'PROBABLE' : 'NOT_FOUND', presence: website ? 'website_only' : 'UNKNOWN',
  score: website ? 80 : 45, reasons: website ? ['WEAK_WEBSITE'] : ['WEBSITE_NOT_FOUND'], service: website ? 'website_rebuild' : 'new_website', package: 'rescue', price_from: 1495,
  basis: website ? 'homepage_signals' : 'presence_only', sources: ['companies_house', 'brave'], approved_by: 'Oskar', approved_at: NOW, ...extra,
});
const firm = (n: number, website: string) => ({
  firm_id: ID(n), company_name: `Lead ${n} Ltd`, website, city: null, postcode: null, level: 'MEDIUM', evidence: ['Companies House'], verified_at: NOW, origin_source: 'growth_v2',
});

function exportOf(): HandoffExport {
  return {
    version: 1,
    file: { version: 1, firms: [firm(1, 'https://spardun.fictional/'), firm(2, 'https://www.vextal.fictional/contact'), firm(3, 'https://treydun.fictional/')] },
    audit: [
      { lead_id: '1', firm_id: ID(1), website: 'https://spardun.fictional/', lead: lead(1, 'https://spardun.fictional/') as never },
      { lead_id: '2', firm_id: ID(2), website: 'https://www.vextal.fictional/contact', lead: lead(2, 'https://www.vextal.fictional/contact') as never },
      { lead_id: '3', firm_id: ID(3), website: 'https://treydun.fictional/', lead: lead(3, 'https://treydun.fictional/') as never },
    ],
    websiteBuild: [{ lead_id: '4', lead: lead(4, null) as never }],
    skipped: [],
  };
}

/** Audyt zastępczy (bez sieci): słaba strona → wycena z Pricing Engine. */
function fakeAudits(db: ReturnType<typeof openDatabase>) {
  let calls = 0;
  return {
    get calls() { return calls; },
    run: async (limit: number) => {
      calls += 1;
      const items = db.prepare(`SELECT q.firm_id, f.company_name, f.website FROM audit_queue q JOIN firms f USING (firm_id) LIMIT ?`).all(limit) as Array<{ firm_id: string; company_name: string; website: string }>;
      for (const item of items) {
        const facts = extractSignals({ finalUrl: item.website, redirects: 0, serverTimeS: 0.4, html: '<html><title>x</title></html>', sitemapStatus: 404, sitemapBody: '', robotsTxt: false });
        const auditId = saveAudit(db, { firmId: item.firm_id, companyName: item.company_name, website: item.website, auditDateIso: NOW, status: 'ok', facts, signalsVersion: 1, httpStatus: 200, durationMs: 1, error: null });
        applyScore(db, auditId);
        db.prepare('DELETE FROM audit_queue WHERE firm_id = ?').run(item.firm_id);
      }
      return { claimed: items.length, signalsDone: items.length, pageSpeedDone: 0, failed: 0 };
    },
  };
}

const count = (db: ReturnType<typeof openDatabase>, sql: string) => (db.prepare(sql).get() as { n: number }).n;

test('growth handoff: approved leads → dedup → import → audit → pricing → READY_FOR_HUMAN_REVIEW; idempotent; no outreach', async () => {
  const db = openDatabase(':memory:');
  // Istniejąca firma z domeną leada 2 oraz alias leada 3 na firmę 50 (np. po promocji w LINKARO).
  upsertFirm(db, { firm_id: ID(40), company_name: 'Existing', website: 'https://vextal.fictional/', website_status: 'confirmed', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'companies_house' } as never, NOW);
  upsertFirm(db, { firm_id: ID(50), company_name: 'Aliased', website: 'https://ulmdun.fictional/', website_status: 'confirmed', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'companies_house' } as never, NOW);
  db.prepare('DELETE FROM audit_queue').run();
  assert.equal(addFirmAlias(db, ID(3), ID(50), { apply: true, createdBy: 'test', nowIso: NOW }).ok, true);
  const audits = fakeAudits(db);
  const deps = { fetchExport: async () => exportOf(), runAudits: audits.run, nowIso: () => NOW };

  // Próba: nic nie jest zapisywane ani audytowane.
  const dry = await runGrowthHandoff(db, deps, { apply: false });
  assert.equal(count(db, 'SELECT count(*) AS n FROM firms'), 2);
  assert.equal(audits.calls, 0);
  assert.equal(dry.outreach, 'not_started');

  const report = await runGrowthHandoff(db, deps, { apply: true });
  const byLead = new Map(report.reviews.map((review) => [review.lead_id, review]));
  assert.equal(report.imported, 1, 'only the genuinely new firm is imported');
  assert.equal(count(db, 'SELECT count(*) AS n FROM firms'), 3);
  assert.equal(byLead.get('1')!.dedup, 'imported');
  assert.equal(byLead.get('1')!.status, 'READY_FOR_HUMAN_REVIEW');
  assert.ok(byLead.get('1')!.audit && byLead.get('1')!.draft_offer && byLead.get('1')!.price_from > 0);
  assert.deepEqual([byLead.get('2')!.dedup, byLead.get('2')!.firm.firm_id], ['domain_match', ID(40)], 'same domain → existing firm, no duplicate');
  assert.deepEqual([byLead.get('3')!.dedup, byLead.get('3')!.firm.firm_id], ['alias', ID(50)], 'alias → target firm, no duplicate');
  const build = byLead.get('4')!;
  assert.deepEqual([build.track, build.status, build.audit, build.package, build.price_from], ['website_build', 'READY_FOR_HUMAN_REVIEW', null, 'rescue', 1495]);
  assert.equal((build.draft_offer as { kind: string }).kind, 'website_build');

  // STOP przed outreach: brak danych kontaktowych, każdy pakiet czeka na człowieka.
  for (const review of report.reviews) {
    assert.equal(review.outreach, 'not_started');
    assert.doesNotMatch(JSON.stringify(review), /"(email|phone|contact)/i);
  }

  // Idempotencja: drugi przebieg nie importuje, nie audytuje ponownie i daje ten sam wynik.
  const again = await runGrowthHandoff(db, deps, { apply: true });
  assert.equal(again.imported, 0);
  assert.equal(audits.calls, 1);
  assert.equal(count(db, 'SELECT count(*) AS n FROM firms'), 3);
  assert.equal(count(db, 'SELECT count(*) AS n FROM audits'), 1);
  assert.deepEqual(again.counts, report.counts);

  assert.equal(byLead.get('2')!.website.url, 'https://vextal.fictional/', 'review shows the site that was actually audited');
  // Tylko zatwierdzone leady: lead bez osoby zatwierdzającej albo niepoprawny eksport jest odrzucany w całości.
  await assert.rejects(runGrowthHandoff(db, { ...deps, fetchExport: async () => ({ ...exportOf(), websiteBuild: [{ lead_id: '9', lead: lead(9, null, { approved_by: null }) }] }) }, { apply: true }));
  await assert.rejects(runGrowthHandoff(db, { ...deps, fetchExport: async () => ({ ...exportOf(), audit: [{ lead_id: 'x', firm_id: 'nope' }] }) }, { apply: true }));
  db.close();
});

test('growth handoff (regression 11.12 E2E): one run completes both audit stages before READY; a pending PageSpeed stage is not READY', async () => {
  const db = openDatabase(':memory:');
  const page = (url: URL) => url.pathname === '/'
    ? { ok: true as const, status: 200, url, redirects: 0, elapsedMs: 300, ttfbMs: 300, contentType: 'text/html', body: '<html><title>Lead</title><body>hello</body></html>' }
    : { ok: true as const, status: 404, url, redirects: 0, elapsedMs: 10, ttfbMs: 300, contentType: 'text/html', body: '' };
  const fetcher = { async fetchRaw(url: URL) { return page(url); } };
  const only = (): HandoffExport => ({ ...exportOf(), file: { version: 1, firms: [firm(1, 'https://spardun.fictional/')] }, audit: [exportOf().audit[0]!], websiteBuild: [] });
  let pageSpeedUp = false;
  const runAudits = (limit: number) => runBatch(db, fetcher, { limit, pageSpeed: async () => (pageSpeedUp
    ? { ok: true, value: { score: 72, lcp: '2.1 s', speed_index: '3 s', cls: '0', tbt: '100 ms' } }
    : { ok: false, reason: 'failed' }) });
  const deps = { fetchExport: async () => only(), runAudits, nowIso: () => new Date().toISOString() };

  // PageSpeed chwilowo niedostępny: etap odłożony z odstępem → audyt nieostateczny → nie READY.
  const first = await runGrowthHandoff(db, deps, { apply: true });
  assert.equal(first.reviews[0]!.status, 'AWAITING_AUDIT', 'a provisional score is never offered for review');
  assert.equal(count(db, 'SELECT count(*) AS n FROM audits'), 1);

  // Wznowienie po odstępie: ten sam audyt zostaje dokończony (bez nowego audytu) i dopiero wtedy READY.
  db.prepare(`UPDATE audit_queue SET next_at = '2000-01-01T00:00:00.000Z'`).run();
  pageSpeedUp = true;
  const resumed = await runGrowthHandoff(db, deps, { apply: true });
  assert.equal(resumed.reviews[0]!.status, 'READY_FOR_HUMAN_REVIEW');
  assert.equal(count(db, 'SELECT count(*) AS n FROM audits'), 1, 'same audit completed, not a second audit');
  assert.equal(count(db, "SELECT count(*) AS n FROM audits WHERE audit_status = 'ok'"), 1);
  assert.equal(count(db, 'SELECT count(*) AS n FROM audit_queue'), 0);

  // Nowa firma przy działającym PageSpeed: oba etapy w jednym przebiegu.
  const fresh = openDatabase(':memory:');
  const freshDeps = { ...deps, runAudits: (limit: number) => runBatch(fresh, fetcher, { limit, pageSpeed: async () => ({ ok: true, value: { score: 72, lcp: '2.1 s', speed_index: '3 s', cls: '0', tbt: '100 ms' } }) }) };
  const once = await runGrowthHandoff(fresh, freshDeps, { apply: true });
  assert.deepEqual([once.reviews[0]!.status, once.audits?.signalsDone, once.audits?.pageSpeedDone], ['READY_FOR_HUMAN_REVIEW', 1, 1]);
  assert.equal(count(fresh, "SELECT count(*) AS n FROM audits WHERE audit_status = 'ok'"), 1);
});

test('post-audit lead intelligence (11.12): complete audit → Pricing Engine package/price, pre-audit kept; partial audit → no final recommendation; no website → estimate without audit', async () => {
  const page = (url: URL) => url.pathname === '/'
    ? { ok: true as const, status: 200, url, redirects: 0, elapsedMs: 300, ttfbMs: 300, contentType: 'text/html', body: '<html><title>Lead</title><body>hello</body></html>' }
    : { ok: true as const, status: 404, url, redirects: 0, elapsedMs: 10, ttfbMs: 300, contentType: 'text/html', body: '' };
  const fetcher = { async fetchRaw(url: URL) { return page(url); } };
  const payload = (): HandoffExport => ({ ...exportOf(), file: { version: 1, firms: [firm(1, 'https://spardun.fictional/')] }, audit: [exportOf().audit[0]!], websiteBuild: [exportOf().websiteBuild[0]!] });
  const run = async (pageSpeed: Parameters<typeof runBatch>[2]['pageSpeed']) => {
    const db = openDatabase(':memory:');
    const report = await runGrowthHandoff(db, { fetchExport: async () => payload(), runAudits: (limit) => runBatch(db, fetcher, { limit, pageSpeed }), nowIso: () => new Date().toISOString() }, { apply: true });
    return { db, audit: report.reviews.find((review) => review.track === 'website_audit')!, build: report.reviews.find((review) => review.track === 'website_build')! };
  };

  // 1. Audyt kompletny: pakiet i cena wyłącznie z Pricing Engine tego audytu; ocena sprzed audytu zachowana jako historia.
  const ok = await run(async () => ({ ok: true, value: { score: 72, lcp: '2.1 s', speed_index: '3 s', cls: '0', tbt: '100 ms' } }));
  const offer = buildOfferDrafts(ok.db, { firmIds: [ID(1)] })[0]!;
  const post = ok.audit.post_audit!;
  assert.equal(ok.audit.status, 'READY_FOR_HUMAN_REVIEW');
  assert.equal(post.state, 'final');
  assert.deepEqual([ok.audit.package, ok.audit.price_from, post.package, post.price_from], [offer.package!.id, offer.price_from_gbp, offer.package!.id, offer.price_from_gbp]);
  assert.equal(post.price_source.kind, 'pricing_engine');
  assert.match(ok.audit.price_source!, /^Pricing Engine, audyt #\d+/);
  assert.deepEqual(ok.audit.lead_intelligence, { score: 80, reasons: ['WEAK_WEBSITE'], basis: 'homepage_signals', presence: 'website_only' }, 'pre-audit assessment unchanged');
  assert.deepEqual(post.pre_audit && [post.pre_audit.score, post.pre_audit.package, post.pre_audit.price_from], [80, 'rescue', 1495]);
  assert.ok(post.score !== null && post.reasons.length > 0 && post.recommended_service);
  // Company 360 pokazuje to samo (ta sama funkcja), a szkic propozycji pochodzi z aktualnego audytu.
  const auditId = (ok.db.prepare('SELECT audit_id FROM audit_latest WHERE firm_id = ?').get(ID(1)) as { audit_id: number }).audit_id;
  assert.equal(post.audit?.audit_id, auditId);
  assert.ok(beforeAfter(ok.db, ID(1)).proposal, 'proposal drafted from the current complete audit');

  // 2. Audyt częściowy (PageSpeed bez wyniku): brak rekomendacji końcowej, brak READY, brak propozycji.
  const partial = await run(async () => ({ ok: false, reason: 'no_score' }));
  assert.equal(count(partial.db, "SELECT count(*) AS n FROM audits WHERE audit_status = 'partial'"), 1);
  assert.equal(partial.audit.status, 'NEEDS_HUMAN');
  assert.equal(partial.audit.post_audit!.state, 'audit_incomplete');
  assert.deepEqual([partial.audit.post_audit!.package, partial.audit.post_audit!.price_from, partial.audit.draft_offer], [null, null, null]);
  assert.equal(partial.audit.post_audit!.price_source.kind, 'lead_intelligence_pre_audit');
  assert.equal(beforeAfter(partial.db, ID(1)).proposal, null, 'no proposal from an incomplete audit');

  // 3. Brak strony: wycena z Lead Intelligence, bez fikcyjnego audytu.
  assert.deepEqual([ok.build.status, ok.build.audit, ok.build.post_audit, ok.build.price_from], ['READY_FOR_HUMAN_REVIEW', null, undefined, 1495]);
  assert.equal(count(ok.db, 'SELECT count(*) AS n FROM audits'), 1, 'only the website lead was audited');
});
