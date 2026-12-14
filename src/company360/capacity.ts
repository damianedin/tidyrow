/**
 * QUALITY OVER VOLUME + DOSTĘPNOŚĆ TIDYROW. Priorytet z istniejących faktów (bez nowego „AI score”) i hamulec na NOWE
 * rozmowy sprzedażowe. Tryb zmienia wyłącznie administrator; Discovery, audyty i obsługa klientów działają zawsze.
 * „Keep for later” jest wyliczane, nie zapisywane – po zwiększeniu dostępności firma wraca bez duplikatów.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Company360 } from './aggregate.js';
import type { NextAction } from './next-action.js';

export const CAPACITY_MODES = ['OPEN', 'LIMITED', 'CLOSED'] as const;
export type CapacityMode = (typeof CAPACITY_MODES)[number];
export const CAPACITY_LABEL: Record<CapacityMode, string> = { OPEN: 'PRZYJMUJEMY NOWE PROJEKTY', LIMITED: 'OGRANICZONA DOSTĘPNOŚĆ', CLOSED: 'NIE PRZYJMUJEMY NOWYCH PROJEKTÓW' };

export type Tier = 'HIGH_PRIORITY' | 'GOOD_OPPORTUNITY' | 'KEEP_FOR_LATER' | 'NOT_ACTIONABLE';
export interface Opportunity { tier: Tier; reason: string; waiting: boolean; engaged: boolean }

/** W trybie ograniczonym nowe rozmowy tylko dla tych poziomów. Limit liczbowy: brak, dopóki Oskar go nie ustali. */
export const LIMITED_POLICY: { tiers: readonly Tier[]; maxNewConversations: number | null } = { tiers: ['HIGH_PRIORITY'], maxNewConversations: null };

export interface CapacityChange { previous: CapacityMode; new: CapacityMode; changed_by: string; changed_at: string }

export function capacityHistory(db: DatabaseSync, limit = 10): CapacityChange[] {
  return db.prepare('SELECT previous, new_mode AS new, changed_by, changed_at FROM capacity_events ORDER BY id DESC LIMIT ?').all(limit) as unknown as CapacityChange[];
}
export const currentCapacity = (db: DatabaseSync): CapacityMode => capacityHistory(db, 1)[0]?.new ?? 'OPEN';

export function setCapacity(db: DatabaseSync, mode: CapacityMode, by: string, now = new Date()): CapacityChange {
  const change = { previous: currentCapacity(db), new: mode, changed_by: by, changed_at: now.toISOString() };
  db.prepare('INSERT INTO capacity_events (previous, new_mode, changed_by, changed_at) VALUES (?, ?, ?, ?)').run(change.previous, change.new, by, change.changed_at);
  return change;
}

/** Kroki, które ROZPOCZYNAJĄ nową rozmowę sprzedażową. Analiza, kontakt do weryfikacji i obsługa klienta nie są tu ujęte. */
const NEW_SALES_STEPS = new Set(['REVIEW_MESSAGE', 'FIX_PROPOSAL', 'PREPARE_CONTACT', 'MESSAGE_READY', 'FACEBOOK_READY']);

export function isEngaged(record: Company360, replied: boolean): boolean {
  const f = record.funnel;
  return replied || Boolean(f?.first_sent || f?.audit_requested || f?.proposal_requested) || record.timeline.some((t) => ['CONTRACT', 'PROJECT'].includes(t.stage) && (t.state === 'done' || t.state === 'current'));
}

export function opportunityTier(record: Company360): { tier: Tier; reason: string } {
  const code = record.next_action.code;
  if (['OWN_COMPANY', 'DO_NOT_CONTACT', 'REJECTED', 'OUT_OF_PIPELINE'].includes(code) || !record.lead) return { tier: 'NOT_ACTIONABLE', reason: 'Poza procesem sprzedaży (brak leada, decyzja „nie kontaktuj” lub własna firma).' };
  if (record.conflicts.length) return { tier: 'KEEP_FOR_LATER', reason: 'Tożsamość wymaga sprawdzenia.' };
  const contact = record.contact_readiness?.readiness;
  if (contact === 'CONTACT_NOT_FOUND') return { tier: 'NOT_ACTIONABLE', reason: 'Brak kanału kontaktu.' };
  const noSite = !record.contact.website && record.lead.reasons.some((r) => r === 'NO_WEBSITE' || r === 'FACEBOOK_ONLY');
  const audit = record.post_audit?.state === 'final' ? record.post_audit : null;
  const provenNeed = noSite || Boolean(audit && audit.reasons.length && (audit.score ?? 100) < 70);
  const need = provenNeed || record.lead.reasons.length > 0;
  if (!need) return { tier: 'KEEP_FOR_LATER', reason: 'Brak wyraźnej potrzeby w dowodach.' };
  if (provenNeed && contact === 'CONTACT_READY') return { tier: 'HIGH_PRIORITY', reason: noSite ? 'Potwierdzony brak strony i gotowy kontakt.' : 'Potwierdzone problemy w audycie i gotowy kontakt.' };
  return { tier: 'GOOD_OPPORTUNITY', reason: provenNeed ? 'Potrzeba potwierdzona; kontakt do potwierdzenia.' : 'Potrzeba wstępna (przed audytem).' };
}

export const allowsNewConversation = (mode: CapacityMode, tier: Tier): boolean =>
  mode === 'OPEN' || (mode === 'LIMITED' && LIMITED_POLICY.tiers.includes(tier));

/** Ustawia priorytet każdej firmy i wstrzymuje tylko NOWE rozmowy, gdy dostępność na nie nie pozwala. */
export function applyCapacity(records: Company360[], mode: CapacityMode, replied: (record: Company360) => boolean): void {
  for (const record of records) {
    const engaged = isEngaged(record, replied(record));
    const { tier, reason } = opportunityTier(record);
    const waiting = !engaged && NEW_SALES_STEPS.has(record.next_action.code) && !allowsNewConversation(mode, tier);
    record.opportunity = { tier, reason, waiting, engaged };
    if (waiting) {
      record.next_action = {
        ...record.next_action, code: 'KEEP_FOR_LATER', stage: 'Keep for later', action: 'BRAK WYMAGANEJ AKCJI', priority: 'WAITING', group: 'OCZEKIWANIE', actor: 'brak',
        why: `Dostępność Tidyrow: ${CAPACITY_LABEL[mode]}. Firma czeka w bazie; nic nie jest odrzucone.`, effect: 'Po zmianie dostępności wróci do kolejki.', blocked: null, requires_admin: false,
      } satisfies NextAction;
    }
  }
}

/** Liczby dla nagłówka: tylko realne stany z rekordów, bez szacowania godzin. */
export function capacitySummary(records: Company360[]) {
  const code = (...codes: string[]) => records.filter((r) => codes.includes(r.next_action.code) && r.next_action.code !== 'OWN_COMPANY').length;
  const project = (r: Company360) => r.timeline.some((t) => t.stage === 'PROJECT' && t.state === 'current');
  const WAITING_FOR_DEPOSIT = code('WAIT_DEPOSIT');
  const PROJECT_READY = code('START_WORK');
  const WORK_IN_PROGRESS = code('WORK');
  return {
    active_projects: records.filter((r) => project(r) || ['WAIT_DEPOSIT', 'START_WORK', 'WORK'].includes(r.next_action.code)).length,
    proposals_accepted: code('AGREE_SCOPE', 'PREPARE_DRAFT', 'REVIEW_DRAFT', 'WAIT_CLIENT_ACCEPT', 'TEMPLATE_REVIEW', 'INDIVIDUAL_REVIEW'),
    waiting_for_deposit: WAITING_FOR_DEPOSIT, project_ready: PROJECT_READY, work_in_progress: WORK_IN_PROGRESS,
    interested_clients: records.filter((r) => r.funnel?.audit_requested || r.funnel?.proposal_requested).length,
    quality_opportunities: records.filter((r) => r.opportunity && !r.opportunity.engaged && !r.opportunity.waiting && (r.opportunity.tier === 'HIGH_PRIORITY' || r.opportunity.tier === 'GOOD_OPPORTUNITY')).length,
    keep_for_later: records.filter((r) => r.opportunity && !r.opportunity.engaged && (r.opportunity.waiting || r.opportunity.tier === 'KEEP_FOR_LATER')).length,
  };
}
