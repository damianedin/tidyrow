import type { DatabaseSync } from 'node:sqlite';
import { isOwnWebsite } from './own-company.js';
import type { AuditFacts } from '../audit/scoring.js';
import type { Company360, Company360Report } from './aggregate.js';

/**
 * Lead Intelligence dla firm JUŻ audytowanych w Tidyrow: zamiana faktów audytu na sygnały strony (format LINKARO
 * `WebsiteSignals`). Ocenę leada liczy LINKARO własnym `assessLead` przy imporcie (jedno miejsce reguł, bez kopii).
 * Tylko odczyt: nic nie zapisuje w bazie Tidyrow, nie zmienia audytów, nikogo nie kontaktuje.
 */

export interface WebsiteSignals {
  reachable: boolean;
  https: boolean;
  responseMs: number | null;
  htmlBytes: number;
  mobileViewport: boolean;
  analytics: string[];
  seo: { title: boolean; metaDescription: boolean; h1: boolean; titleLength: number };
  leadCapture: boolean;
  booking: string[];
  thin: boolean;
  staleYear: number | null;
}

export interface AuditLeadProposal {
  identity_key: string;
  company_id: string | null;
  candidate_id: string | null;
  display_name: string;
  ch_number: string | null;
  website: string;
  facebook: string | null;
  presence_class: 'website_facebook' | 'website_only';
  signals: WebsiteSignals;
  audit: { firm_id: string; audit_id: number; score: number | null; grade: string | null; date: string; status: string };
  sources: string[];
}

/** Słaba strona wg audytu: poniżej tego wyniku traktowana jak „thin” (WEAK_WEBSITE w LINKARO). */
export const WEAK_AUDIT_SCORE = 50;
const THIN_WORDS = 150;

export function signalsFromAudit(facts: AuditFacts, audit: { status: string; score: number | null }): WebsiteSignals {
  const analytics = [
    ...(facts.google_analytics ? ['google_analytics'] : []),
    ...(facts.meta_pixel ? ['meta_pixel'] : []),
    ...facts.other_analytics,
  ];
  const ttfb = facts.server_time_basis === 'ttfb' ? facts.server_time_s : null;
  return {
    reachable: audit.status === 'ok' || audit.status === 'partial',
    https: facts.https,
    responseMs: ttfb === null ? null : Math.round(ttfb * 1000),
    htmlBytes: 0,
    mobileViewport: facts.viewport,
    analytics,
    seo: { title: facts.title !== '', metaDescription: facts.meta_description !== '', h1: facts.h1.length > 0, titleLength: facts.title.length },
    // v3: NO_LEAD_CAPTURE tylko z potwierdzonego braku (sprawdzona strona kontaktu); bez niej brak nie jest powodem sprzedażowym.
    leadCapture: facts.form || facts.booking || facts.chat_widget || facts.whatsapp
      || (facts.pages_checked !== undefined && !facts.pages_checked.some((page) => page.kind === 'contact' || page.kind === 'quote' || page.kind === 'booking')),
    booking: facts.booking ? ['detected'] : [],
    thin: facts.words_on_home < THIN_WORDS || (audit.score !== null && audit.score < WEAK_AUDIT_SCORE),
    staleYear: null,
  };
}

export function identityKeyFor(record: Pick<Company360, 'ids'>): string {
  const { ch_number, linkaro_company_ids, candidate_ids, tidyrow_firm_ids } = record.ids;
  if (ch_number) return `ch:${ch_number}`;
  if (linkaro_company_ids[0]) return `src:linkaro:${linkaro_company_ids[0]}`;
  if (candidate_ids[0]) return `src:discovery:${candidate_ids[0]}`;
  return `src:tidyrow:${tidyrow_firm_ids[0]}`;
}

/**
 * Propozycje: rekordy z audytem, bez oceny leada i bez konfliktu tożsamości (konflikty rozstrzyga człowiek).
 * Audyty bez wyniku (unreachable, blocked, error) są pomijane: brak sygnałów to nie dowód słabej strony.
 */
export function auditLeadProposals(report: Company360Report, db: DatabaseSync): { proposals: AuditLeadProposal[]; skipped: Array<{ key: string; name: string; reason: string }> } {
  const factsStmt = db.prepare(`SELECT a.audit_id, a.facts FROM audit_latest l JOIN audits a ON a.audit_id = l.audit_id WHERE l.firm_id = ?`);
  const proposals: AuditLeadProposal[] = [];
  const skipped: Array<{ key: string; name: string; reason: string }> = [];
  for (const record of report.records) {
    if (!record.audit) continue;
    const skip = (reason: string) => skipped.push({ key: record.key, name: record.name.legal, reason });
    if (record.lead) { skip('lead assessment already exists'); continue; }
    if (record.flags.includes('CONFLICT')) { skip(`identity conflict: ${record.conflicts.join('; ')}`); continue; }
    if (!record.contact.website) { skip('no website on record'); continue; }
    if (isOwnWebsite(record.contact.website)) { skip('own company (Tidyrow): never a sales lead'); continue; }
    if (record.audit.status !== 'ok' && record.audit.status !== 'partial') { skip(`audit has no score (${record.audit.status})`); continue; }
    const row = factsStmt.get(record.audit.firm_id) as { audit_id: number; facts: string | null } | undefined;
    let facts: AuditFacts | null = null;
    try { facts = row?.facts ? (JSON.parse(row.facts) as AuditFacts) : null; } catch { facts = null; }
    if (!row || !facts) { skip('audit facts unavailable'); continue; }
    proposals.push({
      identity_key: identityKeyFor(record),
      company_id: record.ids.linkaro_company_ids[0] ?? null,
      candidate_id: record.ids.candidate_ids[0] ?? null,
      display_name: record.name.legal,
      ch_number: record.ids.ch_number,
      website: record.contact.website,
      facebook: record.contact.facebook,
      presence_class: record.contact.facebook ? 'website_facebook' : 'website_only',
      signals: signalsFromAudit(facts, { status: record.audit.status, score: record.audit.score }),
      audit: { firm_id: record.audit.firm_id, audit_id: row.audit_id, score: record.audit.score, grade: record.audit.grade, date: record.audit.date, status: record.audit.status },
      sources: [...new Set([...record.discovery.sources, 'tidyrow:audit'])],
    });
  }
  return { proposals, skipped };
}
