import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { RunSummary } from '../audit/runner.js';
import { importLocalFirms } from '../db/local-source.js';
import { resolveFirmId } from '../db/repo.js';
import { buildOfferDrafts, type OfferDraft } from '../pricing/offers.js';
import { postAuditIntelligence, type PostAuditIntelligence, type PreAuditAssessment } from '../company360/post-audit.js';

/**
 * Growth v2 – automat po HUMAN_APPROVAL (Tidyrow):
 *
 *   zaakceptowane leady (LINKARO, tylko approved) → tożsamość/deduplikacja (firm_id, alias, domena, istniejąca firma)
 *   → local-import → kolejka → audyt → Pricing Engine → szkic oferty → READY_FOR_HUMAN_REVIEW → STOP
 *
 * Lead bez strony (WEBSITE_NOT_FOUND) nie jest audytowany: dostaje propozycję website_build z Lead Intelligence.
 * Moduł NIE kontaktuje się z firmami: żadnego e-maila, wiadomości ani publikacji. Każdy wynik ma `outreach: not_started`.
 * Idempotentny: ponowny przebieg nie tworzy duplikatów, nie audytuje ponownie i odtwarza ten sam pakiet przeglądu.
 */

const leadSchema = z.object({
  lead_id: z.string(),
  name: z.string(),
  ch_number: z.string().nullable(),
  website: z.string().nullable(),
  website_status: z.enum(['CONFIRMED', 'PROBABLE', 'NOT_FOUND']),
  presence: z.string(),
  score: z.number(),
  reasons: z.array(z.string()),
  service: z.string(),
  package: z.string(),
  price_from: z.number(),
  basis: z.string().nullable(),
  sources: z.array(z.string()),
  // Bramka HUMAN_APPROVAL jest w SQL LINKARO (tylko approved); tu dodatkowo odrzucamy lead bez osoby zatwierdzającej.
  approved_by: z.string().min(1),
  approved_at: z.string(),
});
export const handoffExportSchema = z.object({
  version: z.literal(1),
  file: z.object({ version: z.literal(1), firms: z.array(z.record(z.string(), z.unknown())) }).nullable(),
  audit: z.array(z.object({ lead_id: z.string(), firm_id: z.string().uuid(), website: z.string(), lead: leadSchema })),
  websiteBuild: z.array(z.object({ lead_id: z.string(), lead: leadSchema })),
  skipped: z.array(z.object({ lead_id: z.string(), reason: z.string(), detail: z.string(), firm_id: z.string().optional(), lead: leadSchema })),
});
export type HandoffExport = z.infer<typeof handoffExportSchema>;
type ExportLead = z.infer<typeof leadSchema>;

export type ReviewStatus = 'READY_FOR_HUMAN_REVIEW' | 'AWAITING_AUDIT' | 'AWAITING_LINKARO_SYNC' | 'NEEDS_HUMAN';
export type DedupOutcome = 'imported' | 'existing_firm' | 'alias' | 'domain_match' | 'linkaro_sync' | 'ambiguous' | 'not_applicable';

export interface ReviewPackage {
  lead_id: string;
  status: ReviewStatus;
  track: 'website_audit' | 'website_build';
  firm: { name: string; ch_number: string | null; firm_id: string | null };
  source: { sources: string[]; approved_by: string; approved_at: string };
  dedup: DedupOutcome;
  evidence: string[];
  website: { url: string | null; status: ExportLead['website_status'] };
  audit: { score: number | null; date: string } | null;
  main_problems: string[];
  /** Ocena LINKARO PRZED audytem (historia, bez zmian). */
  lead_intelligence: { score: number; reasons: string[]; basis: string | null; presence: string };
  /** Lead Intelligence PO audycie (te same reguły + Pricing Engine); końcowa tylko dla kompletnego audytu. */
  post_audit?: PostAuditIntelligence;
  /** Źródło ceny w pakiecie: Pricing Engine (audyt) albo wstępna Lead Intelligence. */
  price_source?: string;
  recommended_service: string;
  package: string;
  price_from: number;
  draft_offer: (Omit<OfferDraft, 'origin'> | WebsiteBuildDraft) | null;
  outreach: 'not_started';
  next_step: string;
}

export interface WebsiteBuildDraft {
  kind: 'website_build';
  company_name: string;
  service: string;
  package: string;
  price_from_gbp: number;
  scope: string[];
  rationale: string[];
  status: 'DRAFT_REQUIRES_HUMAN_APPROVAL';
}

export interface HandoffReport {
  apply: boolean;
  generated_at: string;
  imported: number;
  audits: RunSummary | null;
  counts: Record<ReviewStatus, number>;
  reviews: ReviewPackage[];
  outreach: 'not_started';
}

export interface HandoffDeps {
  fetchExport: () => Promise<unknown>;
  /** Audyt kolejki (runBatch z istniejącym fetcherem); w trybie próby nie jest wywoływany. */
  runAudits?: (limit: number) => Promise<RunSummary>;
  nowIso?: () => string;
}

const NEXT_STEP = 'Przegląd człowieka: akceptacja oferty i ręczna decyzja o kontakcie (poza automatem).';
const hostOf = (url: string): string | null => {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; }
};

const REASON_SCOPE: Record<string, string> = {
  WEBSITE_NOT_FOUND: 'Nowa strona WWW (wyszukiwanie nie znalazło strony – potwierdzić z klientem)',
  NO_WEBSITE: 'Nowa strona WWW (brak strony potwierdzony)',
  FACEBOOK_ONLY: 'Nowa strona WWW (obecność tylko na Facebooku)',
};

function websiteBuildDraft(lead: ExportLead): WebsiteBuildDraft {
  return {
    kind: 'website_build',
    company_name: lead.name,
    service: lead.service,
    package: lead.package,
    price_from_gbp: lead.price_from,
    scope: lead.reasons.map((reason) => REASON_SCOPE[reason] ?? reason),
    rationale: [`Lead Intelligence: ${lead.score}/100`, `powody: ${lead.reasons.join(', ')}`, 'bez audytu (brak strony do zbadania)'],
    status: 'DRAFT_REQUIRES_HUMAN_APPROVAL',
  };
}

function firmExists(db: DatabaseSync, firmId: string): boolean {
  return Boolean(db.prepare('SELECT 1 FROM firms WHERE firm_id = ? AND source_missing = 0').get(firmId));
}

/** Tożsamość w Tidyrow: alias → istniejąca firma → właściciel domeny → nowa firma (import). */
function resolveTarget(db: DatabaseSync, firmId: string, website: string): { firmId: string; dedup: DedupOutcome } {
  const aliased = resolveFirmId(db, firmId);
  if (aliased !== firmId && firmExists(db, aliased)) return { firmId: aliased, dedup: 'alias' };
  if (firmExists(db, firmId)) return { firmId, dedup: 'existing_firm' };
  const host = hostOf(website);
  if (host) {
    for (const row of db.prepare('SELECT firm_id, website FROM firms WHERE source_missing = 0').all() as Array<{ firm_id: string; website: string }>) {
      if (hostOf(row.website) === host) return { firmId: row.firm_id, dedup: 'domain_match' };
    }
  }
  return { firmId, dedup: 'imported' };
}

function latestAudit(db: DatabaseSync, firmId: string): { score: number | null; date: string; status: string } | null {
  return (db.prepare(
    `SELECT a.audit_score AS score, l.audit_date AS date, l.audit_status AS status FROM audit_latest l JOIN audits a ON a.audit_id = l.audit_id WHERE l.firm_id = ?`,
  ).get(firmId) as { score: number | null; date: string; status: string } | undefined) ?? null;
}

function firmWebsite(db: DatabaseSync, firmId: string): string | null {
  return (db.prepare('SELECT website FROM firms WHERE firm_id = ?').get(firmId) as { website: string } | undefined)?.website ?? null;
}

const AUDIT_STAGES = 2;

const preAuditOf = (lead: ExportLead): PreAuditAssessment => ({ score: lead.score, reasons: lead.reasons, package: lead.package, price_from: lead.price_from, recommended_service: lead.service, basis: lead.basis });

function queueState(db: DatabaseSync, firmId: string): string | null {
  return (db.prepare('SELECT state FROM audit_queue WHERE firm_id = ?').get(firmId) as { state: string } | undefined)?.state ?? null;
}

export async function runGrowthHandoff(db: DatabaseSync, deps: HandoffDeps, options: { apply: boolean; auditLimit?: number }): Promise<HandoffReport> {
  const nowIso = deps.nowIso ?? (() => new Date().toISOString());
  const payload = handoffExportSchema.parse(await deps.fetchExport());
  const reviews: ReviewPackage[] = [];

  // 1. Tożsamość i deduplikacja przed importem: importujemy tylko firmy bez odpowiednika w Tidyrow.
  const targets = payload.audit.map((item) => ({ item, ...resolveTarget(db, item.firm_id, item.website) }));
  const toImport = targets.filter((target) => target.dedup === 'imported');
  const firms = (payload.file?.firms ?? []).filter((firm) => toImport.some((target) => target.firmId === firm.firm_id));
  let imported = 0;
  const importRejected = new Map<string, string>();
  if (firms.length) {
    const report = importLocalFirms(db, { version: 1, firms }, { apply: options.apply, nowIso: nowIso() });
    imported = report.added.length + report.restored;
    for (const skipped of report.skipped) importRejected.set(skipped.firm_id, `${skipped.reason}${skipped.detail ? `: ${skipped.detail}` : ''}`);
  }

  // 2. Audyt tylko firm z tego przekazania, które czekają w kolejce (nowy import albo niedokończony etap, np. PageSpeed).
  //    Podniesiony priorytet + limit = ich liczba, więc partia nie zabiera innych firm z kolejki. Istniejące audyty są używane.
  let audits: RunSummary | null = null;
  if (options.apply && deps.runAudits) {
    // Audyt ma dwa etapy (sygnały → PageSpeed): jeden przebieg handoff prowadzi firmę przez oba, zamiast zostawiać audyt
    // częściowy do następnego przebiegu. Limit = liczba etapów; etap odłożony z odstępem (błąd przejściowy) nie jest „due”.
    const firmIds = [...new Set(targets.map((target) => target.firmId))];
    for (let pass = 0; pass < AUDIT_STAGES; pass += 1) {
      const now = nowIso();
      const due = firmIds.filter((firmId) => db.prepare(
        `SELECT 1 FROM audit_queue WHERE firm_id = ? AND ((state = 'queued' AND next_at <= ?) OR (state = 'leased' AND leased_until < ?))`,
      ).get(firmId, now, now)).slice(0, options.auditLimit ?? 10);
      if (!due.length) break;
      for (const firmId of due) db.prepare('UPDATE audit_queue SET priority = MAX(priority, 100) WHERE firm_id = ?').run(firmId);
      const summary = await deps.runAudits(due.length);
      audits = audits ? {
        claimed: audits.claimed + summary.claimed, signalsDone: audits.signalsDone + summary.signalsDone,
        pageSpeedDone: audits.pageSpeedDone + summary.pageSpeedDone, failed: audits.failed + summary.failed,
      } : summary;
    }
  }

  // 3. Pakiety przeglądu.
  const offers = new Map(buildOfferDrafts(db, { firmIds: targets.map((target) => target.firmId) }).map((offer) => [offer.firm_id, offer]));
  for (const { item, firmId, dedup } of targets) {
    const audit = latestAudit(db, firmId);
    const offer = offers.get(firmId);
    // Rekomendacja końcowa tylko z kompletnego audytu (ok, żaden etap nie czeka); częściowy/nieudany audyt nie jest READY.
    const post = postAuditIntelligence(db, firmId, { preAudit: preAuditOf(item.lead), offer, hasFacebook: item.lead.presence === 'website_facebook' });
    const ready = post.state === 'final';
    const queued = queueState(db, firmId);
    const rejected = importRejected.get(firmId);
    const { origin: _origin, ...draft } = offer ?? ({} as OfferDraft);
    const common = base(item.lead, 'website_audit', firmId, rejected ? 'ambiguous' : dedup);
    const audited = dedup !== 'imported' ? firmWebsite(db, firmId) : null;
    reviews.push({
      ...common,
      website: audited ? { url: audited, status: common.website.status } : common.website,
      evidence: [
        ...common.evidence,
        ...(rejected ? [`import wstrzymany: ${rejected}`] : []),
        ...(audited && audited !== item.website ? [`deduplikacja (${dedup}): audyt dotyczy ${audited}; strona z leada: ${item.website}`] : []),
        ...(post.note ? [post.note] : []),
      ],
      status: ready ? 'READY_FOR_HUMAN_REVIEW' : rejected || queued === 'failed' || post.state === 'audit_incomplete' || post.state === 'audit_failed' ? 'NEEDS_HUMAN' : 'AWAITING_AUDIT',
      audit: audit ? { score: audit.score, date: audit.date } : null,
      main_problems: ready && offer ? offer.work_items.filter((work) => work.severity === 'critical').map((work) => `${work.label}: ${work.current}/100`) : [],
      recommended_service: post.recommended_service ?? item.lead.service,
      package: post.package ?? item.lead.package,
      price_from: post.price_from ?? item.lead.price_from,
      price_source: post.price_source.label,
      post_audit: post,
      draft_offer: ready && offer ? draft : null,
    });
  }
  for (const { lead } of payload.websiteBuild) {
    reviews.push({ ...base(lead, 'website_build', null, 'not_applicable'), status: 'READY_FOR_HUMAN_REVIEW', main_problems: lead.reasons, draft_offer: websiteBuildDraft(lead) });
  }
  for (const skipped of payload.skipped) {
    const firmId = skipped.firm_id ? resolveFirmId(db, skipped.firm_id) : null;
    const inTidyrow = firmId !== null && firmExists(db, firmId);
    const offer = inTidyrow ? buildOfferDrafts(db, { firmIds: [firmId!] })[0] : undefined;
    const audit = inTidyrow ? latestAudit(db, firmId!) : null;
    const post = postAuditIntelligence(db, inTidyrow ? firmId : null, { preAudit: preAuditOf(skipped.lead), offer, hasFacebook: skipped.lead.presence === 'website_facebook' });
    const status: ReviewStatus = skipped.reason === 'in_linkaro_sync' ? (post.state === 'final' ? 'READY_FOR_HUMAN_REVIEW' : post.state === 'audit_incomplete' || post.state === 'audit_failed' ? 'NEEDS_HUMAN' : 'AWAITING_LINKARO_SYNC') : 'NEEDS_HUMAN';
    const { origin: _origin, ...draft } = offer ?? ({} as OfferDraft);
    const common = base(skipped.lead, 'website_audit', firmId, skipped.reason === 'in_linkaro_sync' ? 'linkaro_sync' : 'ambiguous');
    const audited = inTidyrow ? firmWebsite(db, firmId!) : null;
    reviews.push({
      ...common,
      status,
      website: audited ? { url: audited, status: common.website.status } : common.website,
      evidence: [
        ...common.evidence,
        `deduplikacja: ${skipped.detail}`,
        ...(audited && audited !== skipped.lead.website ? [`audyt dotyczy ${audited}; strona z leada: ${skipped.lead.website ?? '-'}`] : []),
        ...(post.note ? [post.note] : []),
      ],
      audit: audit ? { score: audit.score, date: audit.date } : null,
      main_problems: post.state === 'final' && offer ? offer.work_items.filter((work) => work.severity === 'critical').map((work) => `${work.label}: ${work.current}/100`) : [],
      recommended_service: post.recommended_service ?? skipped.lead.service,
      package: post.package ?? skipped.lead.package,
      price_from: post.price_from ?? skipped.lead.price_from,
      price_source: post.price_source.label,
      post_audit: post,
      draft_offer: post.state === 'final' && offer ? draft : null,
    });
  }

  const counts: Record<ReviewStatus, number> = { READY_FOR_HUMAN_REVIEW: 0, AWAITING_AUDIT: 0, AWAITING_LINKARO_SYNC: 0, NEEDS_HUMAN: 0 };
  for (const review of reviews) counts[review.status] += 1;
  return { apply: options.apply, generated_at: nowIso(), imported, audits, counts, reviews, outreach: 'not_started' };
}

function base(lead: ExportLead, track: ReviewPackage['track'], firmId: string | null, dedup: DedupOutcome): ReviewPackage {
  return {
    lead_id: lead.lead_id,
    status: 'AWAITING_AUDIT',
    track,
    firm: { name: lead.name, ch_number: lead.ch_number, firm_id: firmId },
    source: { sources: lead.sources, approved_by: lead.approved_by, approved_at: lead.approved_at },
    dedup,
    evidence: [
      ...(lead.ch_number ? [`Companies House ${lead.ch_number}`] : []),
      `strona: ${lead.website_status}${lead.website ? ` (${lead.website})` : ''}`,
      `źródła: ${lead.sources.join(', ') || '-'}`,
      `akceptacja człowieka: ${lead.approved_by} ${lead.approved_at}`,
    ],
    website: { url: lead.website, status: lead.website_status },
    audit: null,
    main_problems: [],
    lead_intelligence: { score: lead.score, reasons: lead.reasons, basis: lead.basis, presence: lead.presence },
    recommended_service: lead.service,
    package: lead.package,
    price_from: lead.price_from,
    draft_offer: null,
    outreach: 'not_started',
    next_step: NEXT_STEP,
  };
}

/** Klient eksportu LINKARO (tylko odczyt, Basic jak synchronizacja). */
export function linkaroExportFetcher(config: { baseUrl: string; user: string; password: string }, fetchImpl: typeof fetch = fetch): () => Promise<unknown> {
  return async () => {
    const url = new URL('/api/growth/leads/export', config.baseUrl);
    const response = await fetchImpl(url, {
      headers: { accept: 'application/json', authorization: `Basic ${Buffer.from(`${config.user}:${config.password}`).toString('base64')}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 401) throw new Error('LINKARO rejected the credentials (HTTP 401)');
    if (!response.ok) throw new Error(`LINKARO export answered HTTP ${response.status}`);
    return response.json();
  };
}

