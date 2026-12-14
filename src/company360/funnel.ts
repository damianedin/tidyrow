import type { DatabaseSync } from 'node:sqlite';
import { historyKeys } from './record-history.js';

/**
 * Fakty, które zna tylko człowiek (co wysłał i co klient odpowiedział). Tylko dopisywane; etapy sprzedaży są z nich WYLICZANE.
 * Zasada: wartość najpierw, cena dopiero, gdy klient sam poprosi o propozycję. System niczego nie wysyła.
 */
export const FUNNEL_EVENTS = ['FIRST_CONTACT_SENT', 'AUDIT_REQUESTED', 'AUDIT_SENT', 'PROPOSAL_REQUESTED'] as const;
export type FunnelEvent = (typeof FUNNEL_EVENTS)[number];

export interface FunnelFacts { first_sent: string | null; audit_requested: string | null; audit_sent: string | null; proposal_requested: string | null }
export const NO_FUNNEL: FunnelFacts = { first_sent: null, audit_requested: null, audit_sent: null, proposal_requested: null };

export function funnelFacts(db: DatabaseSync, key: string, ids: Parameters<typeof historyKeys>[1]): FunnelFacts {
  const rows = db.prepare('SELECT event, created_at FROM funnel_events WHERE company_key IN (SELECT value FROM json_each(?)) ORDER BY id')
    .all(JSON.stringify(historyKeys(key, ids))) as Array<{ event: FunnelEvent; created_at: string }>;
  const facts: FunnelFacts = { ...NO_FUNNEL };
  for (const row of rows) facts[FIELD[row.event]] ??= row.created_at;
  return facts;
}

const FIELD: Record<FunnelEvent, keyof FunnelFacts> = { FIRST_CONTACT_SENT: 'first_sent', AUDIT_REQUESTED: 'audit_requested', AUDIT_SENT: 'audit_sent', PROPOSAL_REQUESTED: 'proposal_requested' };

export class FunnelError extends Error {}

/** Kolejność jest wymuszona: nie można zapisać odpowiedzi na coś, co nie zostało wysłane. */
export function recordFunnel(db: DatabaseSync, key: string, ids: Parameters<typeof historyKeys>[1], event: FunnelEvent, by: string, now: Date,
  approved: { first: boolean; audit: boolean; website: boolean }): FunnelFacts {
  const f = funnelFacts(db, key, ids);
  if (f[FIELD[event]]) throw new FunnelError('To zdarzenie jest już zapisane');
  const need = (ok: boolean, message: string) => { if (!ok) throw new FunnelError(message); };
  if (event === 'FIRST_CONTACT_SENT') need(approved.first, 'Najpierw zatwierdź pierwszą wiadomość');
  if (event === 'AUDIT_REQUESTED') need(approved.website && Boolean(f.first_sent), 'Najpierw zapisz wysłanie pierwszej wiadomości (audyt dotyczy firm ze stroną)');
  if (event === 'AUDIT_SENT') need(Boolean(f.audit_requested) && approved.audit, 'Najpierw prośba klienta o audyt i Twoja zgoda na email z audytem');
  if (event === 'PROPOSAL_REQUESTED') need(Boolean(approved.website ? f.audit_sent : f.first_sent), approved.website ? 'Propozycję klient może zamówić po otrzymaniu audytu' : 'Najpierw zapisz wysłanie pierwszej wiadomości');
  db.prepare('INSERT INTO funnel_events (company_key, event, decided_by, created_at) VALUES (?, ?, ?, ?)').run(key, event, by, now.toISOString());
  return funnelFacts(db, key, ids);
}
