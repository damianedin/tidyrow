/**
 * Informacja o prywatności musi dotrzeć najpóźniej z pierwszą wiadomością (ICO). Sprawdzamy żywą stronę: bez sekcji
 * o kontakcie z firmami nie wysyłamy. System niczego na stronie nie zmienia.
 */
import type { DatabaseSync } from 'node:sqlite';
import { mailState, setMailState } from '../inbox/mailbox.js';
import { USER_AGENT } from '../net/fetcher.js';

export const PRIVACY_URL = 'https://www.tidyrow.co.uk/privacy/';
export const PRIVACY_MARKER = 'Businesses I contact first';
const HOUR = 3_600_000;

/** Najwyżej raz na godzinę; błąd pobrania nie kasuje wcześniejszego potwierdzenia (wygasa po 24 h). */
export async function checkPrivacyNotice(db: DatabaseSync, fetchImpl: typeof fetch = fetch, now = new Date()): Promise<void> {
  if (now.getTime() - Date.parse(mailState(db, 'privacy_checked') || '1970-01-01') < HOUR) return;
  // Czas zapisujemy przed próbą: nieudana też liczy się do limitu jednej na godzinę.
  setMailState(db, 'privacy_checked', now.toISOString());
  try {
    const response = await fetchImpl(PRIVACY_URL, { headers: { 'User-Agent': USER_AGENT }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return;
    setMailState(db, 'privacy_ok', (await response.text()).includes(PRIVACY_MARKER) ? now.toISOString() : '');
  } catch { /* następny przebieg spróbuje ponownie */ }
}

export const privacyPublished = (db: DatabaseSync, now = new Date()): boolean =>
  now.getTime() - Date.parse(mailState(db, 'privacy_ok') || '1970-01-01') < 24 * HOUR;
