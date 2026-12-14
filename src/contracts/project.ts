import type { BeforeAfter } from '../company360/before-after.js';
import { FACT_AREAS } from '../company360/before-after.js';
import type { StatementOfWork } from './contract.js';

/**
 * Cykl projektu (P5): PROJECT_READY → WORK_IN_PROGRESS → WORK_COMPLETED → RE_AUDIT → BEFORE_AFTER → CLIENT_IMPROVEMENT_REPORT_READY.
 * Stan wynika z faktów (bramki onboardingu, zdarzenie startu, zgłoszenie prac, audyty), nie z ręcznego przełącznika.
 * Źródłem prawdy dla raportu jest najnowsza wersja SOW (Scope Baseline + zatwierdzone Change Ordery).
 */

export const PROJECT_STATES = ['PROJECT_READY', 'WORK_IN_PROGRESS', 'WORK_COMPLETED', 'RE_AUDIT', 'BEFORE_AFTER', 'CLIENT_IMPROVEMENT_REPORT_READY'] as const;
export type ProjectState = (typeof PROJECT_STATES)[number];

export function projectState(input: {
  ready: boolean;
  work_started_at: string | null;
  ba: Pick<BeforeAfter, 'work' | 'after' | 'after_blocked' | 'comparison'> | null;
  reaudit_pending: boolean;
  report_approved: boolean;
}): ProjectState | null {
  if (!input.work_started_at) return input.ready ? 'PROJECT_READY' : null;
  // Zgłoszenie prac liczy się tylko, jeśli nastąpiło po starcie projektu.
  const work = input.ba?.work && input.ba.work.completed_at > input.work_started_at ? input.ba.work : null;
  if (!work) return 'WORK_IN_PROGRESS';
  if (input.ba?.comparison && input.ba.after) return input.report_approved ? 'CLIENT_IMPROVEMENT_REPORT_READY' : 'BEFORE_AFTER';
  if (input.reaudit_pending || input.ba?.after_blocked) return 'RE_AUDIT';
  return 'WORK_COMPLETED';
}

export interface ReportLine {
  id: string;
  label: string;
  agreed: { deliverable: string; criteria: string };
  completed: { declared: boolean; changes: string[] };
  measured: { before: number | null; after: number | null; delta: number | null; status: 'improved' | 'unchanged' | 'worse' | 'not_measured' | 'not_measurable' };
  remaining: boolean;
}

/**
 * Raport poprawy: AGREED (SOW) / COMPLETED (zgłoszone zmiany) / MEASURED (ta sama metoda) / REMAINING.
 * Obszary spoza SOW nie są przypisywane naszej pracy.
 */
export function improvementReport(sow: StatementOfWork, ba: Pick<BeforeAfter, 'before' | 'after' | 'work' | 'comparison'> | null, baselineAuditId: number | null): {
  sow_version: number; baseline_audit_id: number | null; after_audit_id: number | null; baseline_matches: boolean; lines: ReportLine[]; future_recommendations: string[];
} {
  const measured = new Map((ba?.comparison?.areas ?? []).map((area) => [area.area, area]));
  const changes = ba?.work?.changes ?? [];
  const lines = sow.included.map((item): ReportLine => {
    const related = item.area === 'custom' ? [] : changes.filter((change) => change.facts.some((fact) => FACT_AREAS[fact]?.includes(item.area)));
    const m = item.area === 'custom' ? null : measured.get(item.area);
    const delta = m ? m.after - m.before : null;
    const status: ReportLine['measured']['status'] = item.area === 'custom' ? 'not_measurable' : delta === null ? 'not_measured' : delta > 0 ? 'improved' : delta < 0 ? 'worse' : 'unchanged';
    const declared = related.length > 0;
    return {
      id: item.id, label: item.label,
      agreed: { deliverable: item.deliverable, criteria: item.criteria },
      completed: { declared, changes: related.map((change) => change.element) },
      measured: { before: m?.before ?? null, after: m?.after ?? null, delta, status },
      remaining: !declared || status === 'worse' || status === 'unchanged' || status === 'not_measured',
    };
  });
  return {
    sow_version: sow.version,
    baseline_audit_id: baselineAuditId,
    after_audit_id: ba?.after?.audit_id ?? null,
    baseline_matches: baselineAuditId !== null && ba?.before?.audit_id === baselineAuditId,
    lines,
    future_recommendations: sow.future_recommendations,
  };
}
