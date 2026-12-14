import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import * as webpush from 'web-push';

/**
 * Powiadomienia przeglądarki z Company 360 (Web Push): bez konta i opłat, treść szyfrowana do urządzenia.
 * W wiadomości tylko numer sygnału i potrzeba – żadnej treści posta. Klucz VAPID zostaje w pliku poza kodem.
 */
export interface PushSubscriptionInput { endpoint: string; keys: { p256dh: string; auth: string } }
export interface PushPayload { id: number | null; need: string; title?: string; source?: string }
export type PushSend = (subscription: PushSubscriptionInput, body: string, options: { vapidDetails: { subject: string; publicKey: string; privateKey: string }; TTL: number; urgency?: 'high' }) => Promise<unknown>;

/** Serwer wysyła tylko do usług push przeglądarek (nigdy pod dowolny adres z żądania). */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)push\.apple\.com$/, /(^|\.)notify\.windows\.com$/];
export function isPushEndpoint(endpoint: string): boolean {
  try { const url = new URL(endpoint); return url.protocol === 'https:' && PUSH_HOSTS.some((host) => host.test(url.hostname)); } catch { return false; }
}

export interface WebPush {
  publicKey: string;
  count(): number;
  subscribe(subscription: PushSubscriptionInput, by: string, nowIso: string, deviceId?: number | null): void;
  notify(payload: PushPayload): Promise<number>;
}

export function webPush(db: DatabaseSync, keysFile: string, subject: string, send: PushSend = webpush.sendNotification): WebPush {
  if (!existsSync(keysFile)) writeFileSync(keysFile, JSON.stringify(webpush.generateVAPIDKeys()), { mode: 0o600 });
  const keys = JSON.parse(readFileSync(keysFile, 'utf8')) as { publicKey: string; privateKey: string };
  return {
    publicKey: keys.publicKey,
    count: () => (db.prepare('SELECT count(*) AS n FROM push_subscriptions').get() as { n: number }).n,
    subscribe(subscription, by, nowIso, deviceId = null) {
      db.prepare(`INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_by, created_at, device_id) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, device_id = excluded.device_id`).run(subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, by, nowIso, deviceId);
    },
    async notify(payload) {
      const rows = db.prepare('SELECT endpoint, p256dh, auth FROM push_subscriptions').all() as unknown as Array<{ endpoint: string; p256dh: string; auth: string }>;
      let sent = 0;
      for (const row of rows) {
        try {
          await send({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, JSON.stringify(payload), { vapidDetails: { subject, ...keys }, TTL: 24 * 60 * 60, urgency: 'high' });
          sent += 1;
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(row.endpoint);
        }
      }
      if (!sent) throw new Error('No push subscription accepted the message');
      return sent;
    },
  };
}
