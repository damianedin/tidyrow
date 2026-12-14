import type { DatabaseSync } from 'node:sqlite';
import { priceLatestAudits } from './proposals.js';
import { isOwnWebsite } from '../company360/own-company.js';

/**
 * Szkic oferty po audycie i wycenie – ostatni krok przed człowiekiem. TYLKO ODCZYT bazy; nic nie wysyła.
 * Szkic nie zawiera danych kontaktowych i ma zawsze status DRAFT_REQUIRES_HUMAN_APPROVAL: wysłanie oferty
 * (e-mail, wiadomość) to osobna, ręczna decyzja poza tym modułem.
 */

export const OFFER_STATUS = 'DRAFT_REQUIRES_HUMAN_APPROVAL' as const;

export interface OfferDraft {
  firm_id: string;
  company_name: string;
  website: string;
  origin: string;
  audit_date: string;
  audit_score: number | null;
  package: { id: string; name: string } | null;
  price_from_gbp: number | null;
  scope_gbp: number | null;
  estimated_score_after: number | null;
  work_items: Array<{ area: string; label: string; severity: string; current: number; cost_gbp: number }>;
  rationale: string[];
  status: typeof OFFER_STATUS;
  outreach: 'not_started';
  /** Powód braku wyceny automatycznej (np. audyt częściowy) – oferta wymaga ręcznej wyceny. */
  needs_human_pricing: string | null;
}

export interface OfferFilter {
  /** Tylko firmy o danym pochodzeniu (np. local_verified = import z Growth v2). */
  origin?: string;
  /** Tylko firmy o danym source_code (np. growth_v2 = leady zaakceptowane w Growth Engine). */
  source?: string;
  firmIds?: readonly string[];
}

export function buildOfferDrafts(db: DatabaseSync, filter: OfferFilter = {}): OfferDraft[] {
  const firms = db.prepare('SELECT firm_id, origin, source_code FROM firms').all() as Array<{ firm_id: string; origin: string; source_code: string | null }>;
  const origins = new Map(firms.map((row) => [row.firm_id, row.origin]));
  const sources = new Map(firms.map((row) => [row.firm_id, row.source_code]));
  const ids = filter.firmIds ? new Set(filter.firmIds) : null;
  return priceLatestAudits(db).rows
    .filter((row) => (!filter.origin || origins.get(row.firm_id) === filter.origin)
      && (!filter.source || sources.get(row.firm_id) === filter.source)
      && (!ids || ids.has(row.firm_id))
      // Własna strona Tidyrow: audyt tak, oferta sprzedażowa nigdy.
      && !isOwnWebsite(row.website))
    .map((row) => {
      const result = row.result;
      const proposal = result.status === 'proposal' ? result : null;
      return {
        firm_id: row.firm_id,
        company_name: row.company_name,
        website: row.website,
        origin: origins.get(row.firm_id) ?? 'unknown',
        audit_date: row.audit_date,
        audit_score: proposal ? proposal.before : null,
        package: proposal ? { id: proposal.package.id, name: proposal.package.name } : null,
        price_from_gbp: proposal ? proposal.priceFromGbp : null,
        scope_gbp: proposal ? proposal.scopeGbp : null,
        estimated_score_after: proposal ? proposal.afterEstimate : null,
        work_items: proposal ? proposal.workItems.map((item) => ({ area: item.area, label: item.label, severity: item.severity, current: item.current, cost_gbp: item.costGbp })) : [],
        rationale: proposal ? proposal.rationale : [],
        status: OFFER_STATUS,
        outreach: 'not_started' as const,
        needs_human_pricing: proposal ? null : `brak automatycznej wyceny (${result.status})`,
      };
    });
}
