/**
 * TRYB WYSYŁKI (jawny). Trzy tryby, bez domyślnego przejścia w otwartą wysyłkę:
 *   PILOT       – wysyłka tylko dla firm z allowlisty (TIDYROW_PILOT_ALLOWLIST).
 *   NORMAL      – zwykła automatyka: bez allowlisty, ale z tymi samymi gates bezpieczeństwa.
 *   FAIL_CLOSED – zero wysyłki. Domyślny stan: brak zmiennej, pusta albo niepoprawna wartość.
 * Konfiguracja (zmienne środowiskowe):
 *   TIDYROW_PILOT_MODE=pilot|normal|fail_closed   (brak / nieznana wartość = FAIL_CLOSED)
 *   TIDYROW_PILOT_ALLOWLIST=klucz1,klucz2          (wymagana tylko dla pilot)
 * Tryb nie omija żadnej bramki: gates globalne (outreach, auto-send, godziny, polityka) sprawdza dispatch.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Company360 } from './aggregate.js';
import { historyKeys } from './record-history.js';

const KEY_FORMAT = /^(candidate|company):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Firmy, których wysyłka nigdy nie jest dozwolona w żadnym trybie. SABs: adres bez wiarygodnego dowodu (CONTACT_NEEDS_VERIFICATION). */
export const PILOT_DENYLIST: ReadonlySet<string> = new Set(['company:a30207a2-e2e0-4797-98cd-121b3fb58e64']);

export type PilotConfig =
  | { mode: 'PILOT'; allowlist: ReadonlySet<string> }
  | { mode: 'NORMAL' }
  | { mode: 'FAIL_CLOSED'; reason: string };

export const PILOT_NORMAL: PilotConfig = { mode: 'NORMAL' };
/** Używane, gdy wywołujący nie podał trybu (np. testy biblioteczne): zero wysyłki, nigdy domyślna automatyka. */
export const PILOT_FAIL_CLOSED_DEFAULT: PilotConfig = { mode: 'FAIL_CLOSED', reason: 'brak jawnego trybu wysyłki' };
export type PilotStage = 'FIRST_CONTACT' | 'FOLLOW_UP';

const failClosed = (reason: string): PilotConfig => ({ mode: 'FAIL_CLOSED', reason });

/** Czyta tryb wysyłki. Wszystko poza jawnym `pilot` / `normal` = FAIL_CLOSED. */
export function pilotFromEnv(env: Record<string, string | undefined>): PilotConfig {
  if (env.TIDYROW_PILOT_MODE === undefined || env.TIDYROW_PILOT_MODE.trim() === '') return failClosed('brak konfiguracji trybu wysyłki (TIDYROW_PILOT_MODE)');
  const mode = env.TIDYROW_PILOT_MODE.trim().toLowerCase();
  if (mode === 'fail_closed') return failClosed('tryb ustawiony jawnie na FAIL_CLOSED');
  if (mode === 'normal') return PILOT_NORMAL;
  if (mode !== 'pilot') return failClosed('TIDYROW_PILOT_MODE musi być pilot, normal albo fail_closed');
  const entries = (env.TIDYROW_PILOT_ALLOWLIST ?? '').split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (!entries.length) return failClosed('pusta allowlista pilota');
  if (entries.some((key) => !KEY_FORMAT.test(key))) return failClosed('niepoprawny klucz firmy na allowliście');
  if (new Set(entries).size !== entries.length) return failClosed('zduplikowany klucz na allowliście');
  if (entries.some((key) => PILOT_DENYLIST.has(key))) return failClosed('firma na denylistcie wysyłki');
  return { mode: 'PILOT', allowlist: new Set(entries) };
}

/**
 * Powód blokady dla jednej firmy albo null (wolno rozważyć dalsze bramki).
 * Wywoływane DODATKOWO do istniejących bramek dispatchu. W trybie NORMAL nadal blokuje:
 * denylistę, sprzeczną tożsamość, odpowiedź klienta, wcześniejszy kontakt i duplikat.
 */
export function pilotBlock(db: DatabaseSync, record: Company360, pilot: PilotConfig, stage: PilotStage): string | null {
  if (pilot.mode === 'FAIL_CLOSED') return `FAIL_CLOSED: ${pilot.reason}`;
  if (pilot.mode === 'PILOT' && !pilot.allowlist.has(record.key)) return 'PILOT_NOT_ALLOWLISTED';
  if (PILOT_DENYLIST.has(record.key)) return 'PILOT: firma na denylistcie wysyłki';
  if (record.removed || record.conflicts.length) return 'PILOT: sprzeczna albo niepewna tożsamość firmy';
  const keys = JSON.stringify(historyKeys(record.key, record.ids));
  const email = record.contact.email?.toLowerCase() ?? '';
  const replied = db.prepare("SELECT 1 FROM inbound_messages WHERE (company_key IN (SELECT value FROM json_each(?)) OR (? <> '' AND lower(from_address) = ?)) LIMIT 1")
    .get(keys, email, email);
  if (replied) return 'PILOT: odpowiedź klienta przed wysyłką';
  if (stage === 'FOLLOW_UP') return null;
  if (record.linkaro_contacted) return 'PILOT: wcześniejszy kontakt LINKARO';
  const sent = db.prepare("SELECT 1 FROM outbound_messages WHERE company_key IN (SELECT value FROM json_each(?)) AND status IN ('SENT', 'SENDING') LIMIT 1").get(keys);
  if (sent) return 'PILOT: wcześniejsza wysyłka (ryzyko duplikatu)';
  return null;
}
