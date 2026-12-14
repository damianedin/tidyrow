/**
 * Jedna reguła kanału pierwszego kontaktu: e-mail (może wyjść automatycznie) albo Facebook (Oskar wysyła ręcznie).
 * Nigdy oba naraz. Facebook wraca jako zapas dopiero, gdy poczta na ten adres odbiła się.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Company360 } from './aggregate.js';
import { historyKeys } from './record-history.js';

export type Route = 'EMAIL' | 'FACEBOOK_MANUAL' | 'OTHER' | 'NONE';

export function isFacebookUrl(value: string): boolean {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`);
    return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && /(^|\.)(facebook\.com|fb\.com|m\.me)$/i.test(url.hostname) && url.pathname.length > 1;
  } catch {
    return false;
  }
}

export function contactRoute(record: Company360, bounced = false): Route {
  const { email, facebook, instagram, phone, contact_form } = record.contact;
  if (email && !bounced) return 'EMAIL';
  // Tylko prawdziwy adres Facebooka z danych firmy; podpowiedzi i ręczne wpisy bez dowodu się nie liczą.
  const status = record.contact_readiness?.channels.find((item) => item.type === 'facebook')?.status;
  if (facebook && isFacebookUrl(facebook) && (!status || status === 'VERIFIED' || status === 'PROBABLE')) return 'FACEBOOK_MANUAL';
  return phone || instagram || contact_form ? 'OTHER' : 'NONE';
}

export function emailBounced(db: DatabaseSync, record: Company360): boolean {
  const email = record.contact.email?.toLowerCase();
  if (!email) return false;
  // Tylko zwrot przypisany do tej firmy: cudza treść wymieniająca adres nie może wyłączyć kanału e-mail.
  return Boolean(db.prepare("SELECT 1 FROM inbound_messages WHERE classification = 'BOUNCE' AND instr(lower(body_text), ?) > 0 AND company_key IN (SELECT value FROM json_each(?)) LIMIT 1")
    .get(email, JSON.stringify(historyKeys(record.key, record.ids))));
}

export function facebookSentAt(db: DatabaseSync, record: Company360): string | null {
  const row = db.prepare("SELECT sent_at FROM manual_sends WHERE channel = 'facebook_manual' AND company_key IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT 1")
    .get(JSON.stringify(historyKeys(record.key, record.ids))) as { sent_at: string } | undefined;
  return row?.sent_at ?? null;
}
