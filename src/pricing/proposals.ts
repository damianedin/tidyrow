import type { DatabaseSync } from 'node:sqlite';
import type { Area, AuditFacts } from '../audit/scoring.js';
import { findingsFor } from '../audit/findings.js';
import { priceAudit, type PackageId, type PricingInput, type PricingResult } from './engine.js';

/**
 * Propozycje wyceny dla najnowszych audytów – TYLKO ODCZYT (nic nie zapisuje, nic nie wysyła).
 * Każda pozycja wymaga akceptacji człowieka przed jakimkolwiek kontaktem.
 */

export interface ProposalRow {
  firm_id: string;
  company_name: string;
  website: string;
  audit_date: string;
  result: PricingResult;
}

export interface ProposalSummary {
  total: number;
  byPackage: Record<PackageId | 'needs_human', number>;
  escalatedByScope: number;
  rows: ProposalRow[];
}

const STATUSES = new Set(['ok', 'partial', 'blocked_robots', 'unsafe', 'unreachable', 'error']);

export function priceLatestAudits(db: DatabaseSync): ProposalSummary {
  const rows = db.prepare(
    `SELECT f.firm_id, f.company_name, f.website, l.audit_date, l.audit_status, a.audit_score, a.scores, a.scoring_version, a.facts
       FROM audit_latest l JOIN firms f ON f.firm_id = l.firm_id JOIN audits a ON a.audit_id = l.audit_id
      WHERE f.source_missing = 0 ORDER BY f.company_name`,
  ).all() as Array<{ firm_id: string; company_name: string; website: string; audit_date: string; audit_status: string; audit_score: number | null; scores: string | null; scoring_version: number | null; facts: string | null }>;

  const summary: ProposalSummary = {
    total: 0,
    byPackage: { rescue: 0, rebuild: 0, growth: 0, optimise: 0, protect: 0, website: 0, needs_human: 0 },
    escalatedByScope: 0,
    rows: [],
  };
  for (const row of rows) {
    let scores: Partial<Record<Area, number>> | null = null;
    try {
      scores = row.scores ? (JSON.parse(row.scores) as Partial<Record<Area, number>>) : null;
    } catch {
      scores = null;
    }
    const status = (STATUSES.has(row.audit_status) ? row.audit_status : 'error') as PricingInput['auditStatus'];
    // Audyty v3+: zakres prac tylko z obszarów, w których problem jest potwierdzony dowodem (findings „confirmed”).
    let confirmedAreas: Set<Area> | null = null;
    if ((row.scoring_version ?? 0) >= 3 && row.facts) {
      try { confirmedAreas = new Set(findingsFor(JSON.parse(row.facts) as AuditFacts).filter((finding) => finding.confidence === 'confirmed').map((finding) => finding.area)); } catch { confirmedAreas = null; }
    }
    const result = priceAudit({ auditStatus: status, score: row.audit_score, scores, confirmedAreas });
    summary.total += 1;
    if (result.status === 'proposal') {
      summary.byPackage[result.package.id] += 1;
      if (result.escalatedBy === 'scope') summary.escalatedByScope += 1;
    } else summary.byPackage.needs_human += 1;
    summary.rows.push({ firm_id: row.firm_id, company_name: row.company_name, website: row.website, audit_date: row.audit_date, result });
  }
  return summary;
}
