import type { DatabaseSync } from 'node:sqlite';
import type { AuditFacts } from '../audit/scoring.js';
import type { OfferDraft } from '../pricing/offers.js';
import { assessLead, type LeadReason } from '../lead-intelligence/assess.js';
import { signalsFromAudit } from './audit-leads.js';

/**
 * Lead Intelligence PO AUDYCIE: jedna funkcja dla handoff (pakiet przeglądu) i Company 360 (widok), żeby oba miejsca
 * pokazywały to samo. Ocena wstępna z LINKARO (przed audytem) zostaje bez zmian jako historia – tu jej nie nadpisujemy.
 *
 *  - ocena leada i powody: te same reguły co LINKARO (kopia 1:1 `assessLead`), ale z faktów prawdziwego audytu,
 *  - pakiet, „cena od”, zakres: wyłącznie Pricing Engine z tego samego audytu (cena z reguł leada jest pomijana),
 *  - wynik końcowy tylko dla audytu kompletnego (`ok`, żaden etap tego audytu nie czeka w kolejce);
 *    audyt częściowy/nieudany NIE daje rekomendacji końcowej.
 * Tylko odczyt: nie zmienia audytów ani bazy, nikogo nie kontaktuje.
 */

export interface PreAuditAssessment {
  score: number;
  reasons: string[];
  package: string;
  price_from: number;
  recommended_service?: string;
  basis?: string | null;
}

export type PostAuditState = 'final' | 'audit_in_progress' | 'audit_incomplete' | 'audit_failed' | 'no_audit';

export interface PostAuditIntelligence {
  state: PostAuditState;
  /** Powód braku rekomendacji końcowej (po polsku, panel wewnętrzny). */
  note: string | null;
  audit: { audit_id: number; status: string; score: number | null; grade: string | null; date: string } | null;
  /** Ocena po audycie (null, gdy audyt niekompletny). */
  score: number | null;
  reasons: LeadReason[];
  recommended_service: string | null;
  package: string | null;
  price_from: number | null;
  scope_gbp: number | null;
  /** Skąd pochodzi rekomendowana cena widoczna w Company 360 i w propozycji. */
  price_source: { kind: 'pricing_engine'; audit_id: number; label: string } | { kind: 'lead_intelligence_pre_audit'; label: string } | { kind: 'none'; label: string };
  pre_audit: PreAuditAssessment | null;
  /** Co zmienił audyt względem oceny przed audytem (do wyjaśnienia rozjazdu). */
  changes: string[];
}

interface LatestRow { audit_id: number; audit_status: string; audit_score: number | null; audit_grade: string | null; audit_date: string; facts: string | null }

function latestAuditRow(db: DatabaseSync, firmId: string): LatestRow | null {
  return (db.prepare(
    `SELECT l.audit_id, l.audit_status, a.audit_score, a.audit_grade, l.audit_date, a.facts
       FROM audit_latest l JOIN audits a ON a.audit_id = l.audit_id WHERE l.firm_id = ?`,
  ).get(firmId) as LatestRow | undefined) ?? null;
}

function stagePending(db: DatabaseSync, firmId: string, auditId: number): boolean {
  return Boolean(db.prepare(`SELECT 1 FROM audit_queue WHERE firm_id = ? AND audit_id = ? AND state IN ('queued', 'leased')`).get(firmId, auditId));
}

const FAILED = new Set(['unreachable', 'blocked_robots', 'unsafe', 'error']);
const preLabel = (pre: PreAuditAssessment | null) => pre ? `Lead Intelligence przed audytem (wstępna): ${pre.package} od £${pre.price_from}` : 'brak wyceny';

export function postAuditIntelligence(
  db: DatabaseSync,
  firmId: string | null,
  input: { preAudit: PreAuditAssessment | null; offer: OfferDraft | null | undefined; hasFacebook?: boolean },
): PostAuditIntelligence {
  const pre = input.preAudit;
  const empty = (state: PostAuditState, note: string | null, audit: PostAuditIntelligence['audit'] = null): PostAuditIntelligence => ({
    state, note, audit, score: null, reasons: [], recommended_service: null, package: null, price_from: null, scope_gbp: null,
    price_source: pre ? { kind: 'lead_intelligence_pre_audit', label: preLabel(pre) } : { kind: 'none', label: 'brak wyceny' },
    pre_audit: pre, changes: [],
  });
  const row = firmId ? latestAuditRow(db, firmId) : null;
  if (!firmId || !row) return empty('no_audit', null);
  const audit = { audit_id: row.audit_id, status: row.audit_status, score: row.audit_score, grade: row.audit_grade, date: row.audit_date };
  if (stagePending(db, firmId, row.audit_id)) return empty('audit_in_progress', `Audyt #${row.audit_id} w toku (etap PageSpeed): wynik i cena nie są ostateczne.`, audit);
  if (FAILED.has(row.audit_status)) return empty('audit_failed', `Audyt #${row.audit_id} nieudany (${row.audit_status}): brak rekomendacji – wymaga decyzji człowieka.`, audit);
  if (row.audit_status !== 'ok') return empty('audit_incomplete', `Audyt #${row.audit_id} niekompletny (${row.audit_status}): brak rekomendacji końcowej – ponów audyt albo wyceń ręcznie.`, audit);
  const offer = input.offer;
  if (!offer || offer.price_from_gbp === null || !offer.package) {
    return empty('audit_incomplete', `Audyt #${row.audit_id} bez wyceny Pricing Engine${offer?.needs_human_pricing ? ` (${offer.needs_human_pricing})` : ''}: wymaga ręcznej wyceny.`, audit);
  }
  let facts: AuditFacts | null = null;
  try { facts = row.facts ? (JSON.parse(row.facts) as AuditFacts) : null; } catch { facts = null; }
  if (!facts) return empty('audit_incomplete', `Audyt #${row.audit_id} bez zapisanych faktów: brak rekomendacji końcowej.`, audit);

  // Kody SIC firmy (reguła NO_BOOKING dla branż z rezerwacjami); bez nich reguły rezerwacji nie da się ocenić.
  let sicCodes: string[] = [];
  try { sicCodes = JSON.parse((db.prepare('SELECT sic_codes FROM firms WHERE firm_id = ?').get(firmId) as { sic_codes: string } | undefined)?.sic_codes ?? '[]') as string[]; } catch { sicCodes = []; }
  const assessed = assessLead({ presence: input.hasFacebook ? 'website_facebook' : 'website_only', website: signalsFromAudit(facts, { status: row.audit_status, score: row.audit_score }), sicCodes, active: true });
  const changes: string[] = [];
  if (pre) {
    if (pre.score !== assessed.tidyrow_lead_score) changes.push(`ocena leada ${pre.score} → ${assessed.tidyrow_lead_score}`);
    const added = assessed.lead_reasons.filter((reason) => !pre.reasons.includes(reason));
    // NO_BOOKING bez kodów SIC nie jest oceniany po audycie – nie twierdzimy, że audyt go „nie potwierdził”.
    const removed = pre.reasons.filter((reason) => !(assessed.lead_reasons as string[]).includes(reason) && !(reason === 'NO_BOOKING' && !sicCodes.length));
    if (pre.reasons.includes('NO_BOOKING') && !sicCodes.length) changes.push('NO_BOOKING nieoceniony po audycie (brak kodów SIC w Tidyrow)');
    if (added.length) changes.push(`audyt potwierdził nowe problemy: ${added.join(', ')}`);
    if (removed.length) changes.push(`audyt nie potwierdził: ${removed.join(', ')}`);
    if (pre.package !== offer.package.id || pre.price_from !== offer.price_from_gbp) changes.push(`pakiet ${pre.package} od £${pre.price_from} → ${offer.package.id} od £${offer.price_from_gbp} (Pricing Engine, audyt #${row.audit_id})`);
  }
  return {
    state: 'final', note: null, audit,
    score: assessed.tidyrow_lead_score,
    reasons: assessed.lead_reasons,
    recommended_service: assessed.recommended_service,
    package: offer.package.id,
    price_from: offer.price_from_gbp,
    scope_gbp: offer.scope_gbp,
    price_source: { kind: 'pricing_engine', audit_id: row.audit_id, label: `Pricing Engine, audyt #${row.audit_id} (${row.audit_score ?? '–'}/100)` },
    pre_audit: pre,
    changes,
  };
}
