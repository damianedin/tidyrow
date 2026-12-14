import type { DatabaseSync } from 'node:sqlite';
import { historyKeys } from './record-history.js';

/** „Nie kontaktuj” / „Odłóż” – decyzje człowieka o firmie. Tylko dopisywane; obowiązuje ostatnia. */
export type Hold = 'DO_NOT_CONTACT' | 'DEFERRED';
export const DEFER_DAYS = 7;

export function currentHold(db: DatabaseSync, key: string, ids: Parameters<typeof historyKeys>[1], now: Date): Hold | null {
  const row = db.prepare('SELECT hold, until FROM contact_holds WHERE company_key IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT 1')
    .get(JSON.stringify(historyKeys(key, ids))) as { hold: Hold | 'RELEASED'; until: string | null } | undefined;
  if (!row || row.hold === 'RELEASED') return null;
  return row.hold === 'DEFERRED' && row.until && row.until <= now.toISOString() ? null : row.hold;
}

export function recordHold(db: DatabaseSync, key: string, hold: Hold | 'RELEASED', by: string, now: Date): void {
  const until = hold === 'DEFERRED' ? new Date(now.getTime() + DEFER_DAYS * 86_400_000).toISOString() : null;
  db.prepare('INSERT INTO contact_holds (company_key, hold, until, decided_by, created_at) VALUES (?, ?, ?, ?, ?)').run(key, hold, until, by, now.toISOString());
}

/** „Odrzuć” (poza sprzedażą) i „Usuń rekord” (błędny, testowy, bezwartościowy). Oba odwracalne, obowiązuje ostatni wpis. */
export type Removal = 'REJECTED' | 'DELETED';

export function currentRemoval(db: DatabaseSync, key: string, ids: Parameters<typeof historyKeys>[1]): Removal | null {
  const row = db.prepare('SELECT action FROM record_removals WHERE company_key IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT 1')
    .get(JSON.stringify(historyKeys(key, ids))) as { action: Removal | 'RESTORED' } | undefined;
  return !row || row.action === 'RESTORED' ? null : row.action;
}

export function recordRemoval(db: DatabaseSync, key: string, action: Removal | 'RESTORED', by: string, reason: string | null, now: Date): void {
  db.prepare('INSERT INTO record_removals (company_key, action, reason, decided_by, created_at) VALUES (?, ?, ?, ?, ?)').run(key, action, reason, by, now.toISOString());
}

/** Firmy, z którą już rozmawialiśmy, nie usuwa się: od tego jest „Nie kontaktuj”. */
export function hasConversation(db: DatabaseSync, key: string, ids: Parameters<typeof historyKeys>[1]): boolean {
  const keys = JSON.stringify(historyKeys(key, ids));
  return ['funnel_events', 'manual_sends', 'first_contact_sends', 'outbound_messages', 'inbound_messages']
    .some((table) => db.prepare(`SELECT 1 FROM ${table} WHERE company_key IN (SELECT value FROM json_each(?)) LIMIT 1`).get(keys) !== undefined);
}
