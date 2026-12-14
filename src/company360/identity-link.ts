import type { DatabaseSync } from 'node:sqlite';
import { addFirmAlias, resolveFirmId } from '../db/repo.js';
import { stableFirmId, type LinkaroSource } from './aggregate.js';

/**
 * Po promocji leada utrwala powiązanie LINKARO company_id → istniejąca firma Tidyrow (alias, bez kopiowania danych).
 * Dzięki temu synchronizacja i Company 360 trafiają w tę samą firmę i jej audyty, także po zmianie domeny.
 * Dowód: jawne company_id na leadzie (decyzja człowieka) i zgodny numer Companies House. Domena nie jest kluczem.
 * Istniejący osobny wpis albo alias na inną firmę → nic nie zmieniamy, decyzja człowieka.
 */
export interface IdentityLinkReport {
  linked: Array<{ company_id: string; firm_id: string }>;
  refused: Array<{ company_id: string; reason: string }>;
}

const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : null);
const chNumber = (value: unknown): string | null => text(value)?.toUpperCase().replace(/\s+/g, '') ?? null;

export function linkPromotedCompanies(db: DatabaseSync, source: Pick<LinkaroSource, 'companies' | 'leads'>, options: { apply: boolean; nowIso: string }): IdentityLinkReport {
  const report: IdentityLinkReport = { linked: [], refused: [] };
  const companies = new Map((source.companies as Array<Record<string, unknown>>).map((row) => [String(row.id), row]));
  for (const lead of source.leads as Array<Record<string, unknown>>) {
    const companyId = text(lead.company_id);
    const company = companyId ? companies.get(companyId) : undefined;
    if (!companyId || !company) continue;
    const identity = text(lead.tidyrow_firm_id) ?? (text(lead.identity_key) ? stableFirmId(text(lead.identity_key)!) : null);
    if (!identity) continue;
    const firmId = resolveFirmId(db, identity);
    if (firmId === companyId || resolveFirmId(db, companyId) === firmId) continue;
    if (!db.prepare('SELECT 1 FROM firms WHERE firm_id = ?').get(firmId)) continue;
    const ch = chNumber(lead.ch_number);
    if (!ch || ch !== chNumber(company.company_number)) {
      report.refused.push({ company_id: companyId, reason: 'numer Companies House firmy i leada się różni albo go brak' });
      continue;
    }
    const result = addFirmAlias(db, companyId, firmId, { apply: options.apply, createdBy: 'automat', reason: `promocja leada ${String(lead.id)}, CH ${ch}`, nowIso: options.nowIso });
    if (result.ok) report.linked.push({ company_id: companyId, firm_id: firmId });
    else report.refused.push({ company_id: companyId, reason: result.reason ?? 'odmowa' });
  }
  return report;
}
