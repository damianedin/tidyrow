/**
 * Fixture testowy: zapisuje dowód adresu e-mail firmy tak, jak robi to weryfikacja strony (jeden wiersz na firmę i pole).
 * Nie jest używany przez kod produkcyjny; istnieje, żeby testy wysyłki nie kopiowały SQL.
 */
import type { DatabaseSync } from 'node:sqlite';

export function recordEmailEvidence(db: DatabaseSync, companyKey: string, email: string, status: 'VERIFIED' | 'PROBABLE' = 'VERIFIED', checkedAt = '2026-12-01T00:00:00.000Z'): void {
  db.prepare(`INSERT INTO contact_verifications (company_key, field, value, status, source_type, source_url, reason, checked_at)
    VALUES (?, 'email', ?, ?, 'OFFICIAL_WEBSITE', 'https://example.test/', 'fixture', ?)
    ON CONFLICT(company_key, field) DO UPDATE SET value = excluded.value, status = excluded.status, checked_at = excluded.checked_at`)
    .run(companyKey, email, status, checkedAt);
}
