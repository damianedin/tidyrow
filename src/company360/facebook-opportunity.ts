import { isFacebookUrl } from './contact-route.js';

/**
 * Firma bez strony WWW i bez e-maila, znana tylko z profilu na Facebooku.
 * Moduł jest czysty (bez bazy): decyzję podejmują wejścia z agregacji.
 *
 * Provenance mówi, skąd pochodzą dane – NIE kto potwierdził tożsamość w Meta:
 * - VERIFIED: niezależne, systemowe potwierdzenie (dziś Meta nie jest sprawdzana, więc praktycznie nieosiągalne);
 * - MANUAL_SOURCE_CONFIRMED: Oskar potwierdził, że dane przepisał z tego konkretnego profilu (NIE jest to META_VERIFIED, NIE jest CORPORATE, NIE jest zgodą odbiorcy);
 * - UNCONFIRMED: brak dowodu, że profil dotyczy tej firmy;
 * - CONFLICT: dane są sprzeczne i wymagają decyzji człowieka.
 */
export type FacebookProvenance = 'VERIFIED' | 'MANUAL_SOURCE_CONFIRMED' | 'UNCONFIRMED' | 'CONFLICT';

export interface FacebookEvidence {
  url: string | null;
  /** Niezależne potwierdzenie systemowe (nigdy ręczne). */
  system_verified: boolean;
  /** URL, który Oskar ręcznie potwierdził jako źródło danych firmy. */
  manual_confirmed_url: string | null;
  identity_conflict: boolean;
}

export function facebookProvenance(evidence: FacebookEvidence): FacebookProvenance {
  if (!evidence.url || !isFacebookUrl(evidence.url)) return 'UNCONFIRMED';
  if (evidence.identity_conflict) return 'CONFLICT';
  if (evidence.system_verified) return 'VERIFIED';
  if (evidence.manual_confirmed_url && evidence.manual_confirmed_url === evidence.url) return 'MANUAL_SOURCE_CONFIRMED';
  return 'UNCONFIRMED';
}

export type OpportunityState = 'NOT_APPLICABLE' | 'NEEDS_IDENTITY_EVIDENCE' | 'NEEDS_DAMIAN' | 'NEW_WEBSITE_OPPORTUNITY';

export interface OpportunityFacts {
  has_website: boolean;
  has_email: boolean;
  provenance: FacebookProvenance;
  /** Inne twarde konflikty rekordu (poza tożsamością Facebooka). */
  other_conflicts: string[];
  /** Wstrzymanie ręczne albo wcześniejszy kontakt – to decyzja człowieka, nie automatu. */
  held_or_contacted: boolean;
}

export interface OpportunityDecision {
  state: OpportunityState;
  reason: string;
}

/**
 * NO WEBSITE + FACEBOOK + NO EMAIL → NEW WEBSITE OPPORTUNITY, jeżeli tożsamość profilu jest wystarczająco udokumentowana.
 * Companies House nie jest wymagane; jego brak nie usuwa okazji.
 */
export function facebookOpportunity(facts: OpportunityFacts): OpportunityDecision {
  if (facts.has_website || facts.has_email) return { state: 'NOT_APPLICABLE', reason: 'Jest strona lub e-mail – zwykły proces.' };
  if (facts.provenance === 'CONFLICT' || facts.other_conflicts.length) {
    return { state: 'NEEDS_DAMIAN', reason: facts.other_conflicts[0] ?? 'Sprzeczne dane tożsamości firmy (np. kilka kandydatów).' };
  }
  if (facts.held_or_contacted) return { state: 'NEEDS_DAMIAN', reason: 'Firma jest wstrzymana albo już była kontaktowana.' };
  if (facts.provenance === 'UNCONFIRMED') {
    return { state: 'NEEDS_IDENTITY_EVIDENCE', reason: 'Profil na Facebooku nie ma jeszcze wystarczającego dowodu, że należy do tej firmy.' };
  }
  return { state: 'NEW_WEBSITE_OPPORTUNITY', reason: facts.provenance === 'VERIFIED' ? 'Tożsamość potwierdzona niezależnie.' : 'Dane przepisane z tego profilu (potwierdzone ręcznie, nie przez Meta).' };
}

export type ContactClearance = 'CLEARED' | 'NOT_CLEARED';

export const NOT_CLEARED_REASON = 'Nie udało się jeszcze potwierdzić typu odbiorcy / podstawy kontaktu.';

/** Cold Messenger tylko do potwierdzonej spółki (CORPORATE). Brak CH nie oznacza spółki ani jednoosobowej działalności. */
export function contactClearance(subscriberType: 'CORPORATE' | 'INDIVIDUAL_OR_OTHER' | 'UNKNOWN'): { clearance: ContactClearance; reason: string | null } {
  return subscriberType === 'CORPORATE' ? { clearance: 'CLEARED', reason: null } : { clearance: 'NOT_CLEARED', reason: NOT_CLEARED_REASON };
}
