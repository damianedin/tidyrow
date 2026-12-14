/**
 * Dowód dla konkretnego adresu odbiorcy. Jedna reguła dla stanu kolejki (agregat) i dla wysyłki (dispatch):
 * najnowszy wpis weryfikacji e-maila o tej wartości, u dowolnego klucza firmy z historii, decyduje.
 * Nowsza, konkretna weryfikacja wygrywa z importem LINKARO; sam status „verified” bez dowodu dla adresu nie wystarcza.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Company360 } from './aggregate.js';
import { historyKeys } from './record-history.js';
import { currentPolicy, eligibility } from '../compliance/outreach-policy.js';

export interface SendBlock { result: string; reason: string }
export interface SendEvidence { email_verified: boolean; send_block: SendBlock | null }

export function emailEvidenceVerified(db: DatabaseSync, record: Pick<Company360, 'key' | 'ids'>, email: string): boolean {
  const row = db.prepare(`SELECT status FROM contact_verifications
    WHERE field = 'email' AND lower(value) = lower(?) AND company_key IN (SELECT value FROM json_each(?))
    ORDER BY checked_at DESC LIMIT 1`).get(email, JSON.stringify(historyKeys(record.key, record.ids))) as { status: string } | undefined;
  return row?.status === 'VERIFIED';
}

/**
 * Opis dla Oskara, gdy odbiorca wymaga decyzji: co rozstrzygnąć, dlaczego system tego nie ustalił i co sprawdził.
 * Dopiero po wyczerpaniu automatycznych źródeł (rejestr, strona firmy), inaczej system sam to zamknie.
 */
export function reviewBrief(db: DatabaseSync, record: Pick<Company360, 'key' | 'ids'>, email: string | null, check: { reason: string; subscriber: { type: string } }): string {
  const lookup = db.prepare('SELECT checked_at FROM subscriber_lookups WHERE company_key IN (SELECT value FROM json_each(?)) ORDER BY checked_at DESC LIMIT 1')
    .get(JSON.stringify(historyKeys(record.key, record.ids))) as { checked_at: string } | undefined;
  const question = check.subscriber.type === 'UNKNOWN'
    ? 'Czy odbiorca to spółka, a nie jednoosobowa działalność?'
    : `Czy skrzynka ${email ?? 'e-mail'} należy do firmy, a nie do osoby prywatnej?`;
  const registry = record.ids.ch_number ? `numer ${record.ids.ch_number}` : 'brak numeru Companies House w danych firmy';
  const automatic = lookup ? `automatyczne sprawdzenie z ${lookup.checked_at.slice(0, 10)} bez dowodu (rejestr i strona firmy)` : 'automatyczne sprawdzenie jeszcze nie wykonane';
  return `CO ROZSTRZYGNĄĆ: ${question} DLACZEGO SYSTEM NIE MÓGŁ: ${check.reason} SPRAWDZONO: ${registry}; ${automatic}.`;
}

/** Typ odbiorcy nieustalony po wyczerpaniu automatycznych źródeł. Nie jest zadaniem dla Oskara; system ponowi ustalenie, gdy pojawi się nowe evidence. */
export const UNRESOLVED_RECIPIENT_REASON = 'Nie udało się wiarygodnie ustalić typu odbiorcy. Kontakt automatyczny jest wstrzymany.';

/** Stan do kolejki: adres potwierdzony dowodem oraz wynik polityki (odbiorca, wcześniejszy kontakt, suppression). */
export function sendEvidenceOf(db: DatabaseSync, record: Company360, now: Date): SendEvidence {
  const email = record.contact.email;
  if (!email) return { email_verified: false, send_block: null };
  const check = eligibility(db, record, currentPolicy(db), now);
  const block = check.result !== 'COMPLIANCE_REVIEW_REQUIRED' ? { result: check.result, reason: check.reason }
    : check.subscriber.type === 'UNKNOWN' ? { result: 'UNRESOLVED_RECIPIENT', reason: UNRESOLVED_RECIPIENT_REASON }
    : { result: check.result, reason: reviewBrief(db, record, email, check) };
  return {
    email_verified: emailEvidenceVerified(db, record, email),
    send_block: check.result === 'ELIGIBLE_UNDER_POLICY' ? null : block,
  };
}
