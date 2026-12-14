/**
 * Semantyka zadań: „Moje zadania” = WYŁĄCZNIE działania, które wymagają ręcznej decyzji albo czynności Oskara.
 * Stany, które system może rozwiązać sam, już rozwiązał, monitoruje, czekają na klienta, są twardo zablokowane,
 * wycofane z kontaktu (suppression / DO_NOT_CONTACT) albo po wcześniejszym kontakcie, nie są zadaniami.
 * To tylko klasyfikacja do UI i liczników. Nie zmienia bramek wysyłki ani compliance.
 */
import type { NextActor, NextGroup, NextPriority } from './next-action.js';

export type TaskBucket = 'TASK' | 'WAITING' | 'DO_NOT_CONTACT' | 'BLOCKED' | 'INFO';
export type TaskGroup = 'PILNE' | 'DECYZJE' | 'DO_PRZYGOTOWANIA' | 'OCZEKIWANIE' | 'NIE_KONTAKTOWAC' | 'ZABLOKOWANE';

export interface TaskFacts {
  /** LINKARO hold albo decyzja „nie kontaktować”: suppression, trwały sprzeciw. */
  suppressed: boolean;
  /** Firma była już kontaktowana (LINKARO / Tidyrow): kroki sprzedażowe nie są już zadaniem. */
  contacted_before: boolean;
}

interface Classifiable { code: string; priority: NextPriority; actor: NextActor; blocked: string | null; group: NextGroup | null }

/** Brak danych kontaktowych: system szuka sam (enrichment / weryfikacja), dopóki nie wyczerpie możliwości. */
const DATA_CODES = new Set(['FIND_CONTACT', 'CONTACT_MISSING']);
/** Prawdziwe konflikty, których system nie rozstrzygnie: pozostają zadaniem nawet po wcześniejszym kontakcie. */
const EXCEPTION_CODES = new Set(['IDENTITY', 'NEEDS_OSKAR']);
/** Kroki sprzedażowe: po wcześniejszym kontakcie nie są już zadaniem. */
const OUTREACH_CODES = new Set(['FACEBOOK_READY', 'REVIEW_LEAD', 'CONFIRM_CONTACT']);
const TASK_GROUPS: ReadonlySet<NextGroup> = new Set<NextGroup>(['PILNE', 'DECYZJE', 'DO_PRZYGOTOWANIA']);

export function bucketOf(next: Classifiable, facts: TaskFacts): TaskBucket {
  if (facts.suppressed || next.code === 'DO_NOT_CONTACT') return 'DO_NOT_CONTACT';
  if (DATA_CODES.has(next.code)) return 'WAITING';
  if (next.priority === 'COMPLETE' || next.code === 'DEFERRED') return 'INFO';
  if (next.actor !== 'ty' && next.blocked) return 'BLOCKED';
  if (next.actor === 'klient' || next.actor === 'prawnik' || next.actor === 'automat') return 'WAITING';
  if (next.priority === 'WAITING') return 'WAITING';
  if (next.actor === 'brak') return 'INFO';
  if (facts.contacted_before && OUTREACH_CODES.has(next.code) && !EXCEPTION_CODES.has(next.code)) return 'INFO';
  if (next.actor === 'ty' && (next.priority === 'CRITICAL' || next.priority === 'ACTION_REQUIRED')) return 'TASK';
  return 'INFO';
}

export function groupOf(bucket: TaskBucket, next: Classifiable): TaskGroup | null {
  switch (bucket) {
    case 'TASK': return next.group && TASK_GROUPS.has(next.group) ? (next.group as TaskGroup) : next.priority === 'CRITICAL' ? 'PILNE' : 'DECYZJE';
    case 'WAITING': return 'OCZEKIWANIE';
    case 'DO_NOT_CONTACT': return 'NIE_KONTAKTOWAC';
    case 'BLOCKED': return 'ZABLOKOWANE';
    case 'INFO': return null;
  }
}

export function classifyTask(next: Classifiable, facts: TaskFacts): { task: TaskBucket; group: TaskGroup | null } {
  const task = bucketOf(next, facts);
  return { task, group: groupOf(task, next) };
}
