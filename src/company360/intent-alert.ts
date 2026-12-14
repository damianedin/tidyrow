import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import nodemailer from 'nodemailer';
import type { IntentSignal } from './intent.js';

/**
 * Alert o HIGH INTENT do Oskara (tylko do właściciela, adres z konfiguracji – nigdy do autora posta).
 * Bez sekretów i tokenów; link prowadzi do decyzji w Company 360, która i tak wymaga zalogowania.
 * Jeden alert na sygnał; brak konfiguracji = 'CHANNEL_NOT_CONFIGURED' (bez wysyłania zaległości po włączeniu).
 */
export interface Alert { subject: string; text: string }
export type AlertTransport = (alert: Alert) => Promise<void>;

export function composeIntentAlert(signal: IntentSignal, origin: string, company: string | null = null): Alert {
  const excerpt = signal.text.replace(/\s+/g, ' ').trim();
  return {
    subject: `HIGH INTENT LEAD: ${signal.need ?? 'new request'}`,
    text: [
      'HIGH INTENT LEAD',
      `Źródło: ${signal.source.startsWith('facebook') ? 'Facebook' : signal.source.replace('_', ' ')}`,
      ...(company ? [`Firma: ${company}`] : []),
      `Potrzeba: ${signal.need ?? 'do ustalenia'}`,
      `Post: ${excerpt.length > 240 ? `${excerpt.slice(0, 240)}…` : excerpt}`,
      '',
      'Suggested response:',
      signal.suggested_response ?? '(brak)',
      '',
      `Decyzja (Zatwierdź / Edytuj / Odrzuć / Odłóż): ${origin}/company360#intent=${signal.id}`,
      ...(signal.url ? [`Oryginalny post: ${signal.url}`] : []),
      '',
      'Nic nie zostało opublikowane.',
    ].join('\n'),
  };
}

export async function alertHighIntent(db: DatabaseSync, signal: IntentSignal, transport: AlertTransport | null, origin: string, company: string | null = null): Promise<string | null> {
  if (signal.intent_level !== 'HIGH' || signal.notify_status) return signal.notify_status;
  const claim = db.prepare(`UPDATE intent_signals SET notify_status = ? WHERE id = ? AND notify_status IS NULL`).run(transport ? 'SENDING' : 'CHANNEL_NOT_CONFIGURED', signal.id);
  if (!claim.changes || !transport) return 'CHANNEL_NOT_CONFIGURED';
  let status = 'SENT';
  try { await transport(composeIntentAlert(signal, origin, company)); } catch { status = 'FAILED'; }
  db.prepare('UPDATE intent_signals SET notify_status = ? WHERE id = ?').run(status, signal.id);
  return status;
}

export interface AlertSmtpConfig { host: string; port: number; user: string; passwordFile: string; from: string; to: string }

/** Kanał e-mail (domyślnie wyłączony). Hasło czytane z pliku przy wysyłce; nie trafia do logów ani bazy. */
export function smtpAlertTransport(config: AlertSmtpConfig | null): AlertTransport | null {
  if (!config || Object.values(config).some((value) => !value)) return null;
  return async (alert) => {
    const transport = nodemailer.createTransport({ host: config.host, port: config.port, secure: config.port === 465, requireTLS: config.port !== 465,
      auth: { user: config.user, pass: readFileSync(config.passwordFile, 'utf8').trim() }, connectionTimeout: 15_000, socketTimeout: 20_000 });
    await transport.sendMail({ from: config.from, to: config.to, subject: alert.subject, text: alert.text });
  };
}
