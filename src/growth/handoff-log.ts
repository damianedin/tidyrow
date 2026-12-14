import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import type { HandoffReport } from './handoff.js';

/**
 * Dziennik przebiegów handoff (JSONL, tylko dopisywanie). Plik przeglądu jest nadpisywany przy każdym przebiegu,
 * więc przy interwale to jedyny ślad: co zaimportowano, zaudytowano i wyceniono w danym przebiegu (do odtworzenia i recovery).
 */
export interface HandoffLogEntry {
  at: string;
  trigger: 'manual' | 'interval' | 'cli';
  ok: boolean;
  error?: string;
  imported?: number;
  audits?: HandoffReport['audits'];
  counts?: HandoffReport['counts'];
  reviews?: Array<{ lead_id: string; company?: string; status: string; dedup: string; firm_id: string | null; audit_score: number | null; package: string; price_from: number }>;
  outreach: 'not_started';
}

export function handoffLogEntry(report: HandoffReport, trigger: HandoffLogEntry['trigger']): HandoffLogEntry {
  return {
    at: report.generated_at, trigger, ok: true, imported: report.imported, audits: report.audits, counts: report.counts,
    reviews: report.reviews.map((review) => ({
      lead_id: review.lead_id, company: review.firm.name, status: review.status, dedup: review.dedup, firm_id: review.firm.firm_id,
      audit_score: review.audit?.score ?? null, package: review.package, price_from: review.price_from,
    })),
    outreach: 'not_started',
  };
}

export function appendHandoffLog(file: string, entry: HandoffLogEntry): void {
  appendFileSync(file, `${JSON.stringify(entry)}\n`, 'utf8');
}

/** Ostatnie przebiegi (najnowszy pierwszy); uszkodzona linia jest pomijana. */
export function recentHandoffs(file: string, limit = 5): HandoffLogEntry[] {
  if (!existsSync(file)) return [];
  const out: HandoffLogEntry[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-limit).reverse()) {
    try { out.push(JSON.parse(line) as HandoffLogEntry); } catch { /* pomijamy */ }
  }
  return out;
}
