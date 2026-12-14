import type { DatabaseSync } from 'node:sqlite';
import { SCORING_VERSION } from '../audit/scoring.js';
import { SIGNALS_VERSION } from '../audit/signals.js';

/**
 * Bazowy audyt POMIARU projektu (BEFORE). Źródłem prawdy jest SOW v1 (Scope Baseline): jego audyt, jeśli zrobiono go
 * obecną metodą. Jeśli metoda audytu zmieniła się od podpisania zakresu (np. v2 → v3), BEFORE musi być nowym, kompletnym
 * audytem obecną metodą wykonanym PRZED rozpoczęciem prac. Bez tego porównanie przed/po byłoby porównaniem dwóch metod.
 */
export interface MeasurementBaseline {
  sow_audit_id: number;
  audit_id: number | null;
  same_method_as_sow: boolean;
  reason: string | null;
}

export const contractKey = (firmId: string): string => `firm:${firmId}`;

export function measurementBaseline(db: DatabaseSync, firmId: string): MeasurementBaseline | null {
  const row = db.prepare("SELECT sow, created_at FROM sow_versions WHERE firm_id = ? AND version = 1").get(firmId) as { sow: string; created_at: string } | undefined;
  if (!row) return null;
  const method = (JSON.parse(row.sow) as { method: { audit_id: number; audit_date: string; scoring_version: number | null; signals_version: number | null } | null }).method;
  // Nowa strona: audyt bazowy nie istnieje i nie jest wymagany.
  if (!method) return null;
  if (method.scoring_version === SCORING_VERSION && method.signals_version === SIGNALS_VERSION) {
    return { sow_audit_id: method.audit_id, audit_id: method.audit_id, same_method_as_sow: true, reason: null };
  }
  const started = db.prepare("SELECT created_at FROM contract_events WHERE company_key = ? AND kind = 'work_started' ORDER BY id LIMIT 1").get(contractKey(firmId)) as { created_at: string } | undefined;
  const candidate = db.prepare(
    `SELECT a.audit_id FROM audits a
      WHERE a.firm_id = ? AND a.audit_status = 'ok' AND a.audit_score IS NOT NULL AND a.scoring_version = ? AND a.signals_version = ?
        AND a.audit_date > ? AND a.audit_date < ?
        AND NOT EXISTS (SELECT 1 FROM audit_queue q WHERE q.firm_id = a.firm_id AND q.audit_id = a.audit_id AND q.state IN ('queued', 'leased'))
      ORDER BY a.audit_date DESC, a.audit_id DESC LIMIT 1`,
  ).get(firmId, SCORING_VERSION, SIGNALS_VERSION, method.audit_date, started?.created_at ?? '9999') as { audit_id: number } | undefined;
  return {
    sow_audit_id: method.audit_id,
    audit_id: candidate?.audit_id ?? null,
    same_method_as_sow: false,
    reason: candidate ? null : `Zakres oparto na audycie #${method.audit_id} starszą metodą (v${method.scoring_version ?? '?'}); przed pracami potrzebny kompletny audyt bazowy obecną metodą (v${SCORING_VERSION})`,
  };
}
