import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';

/**
 * Trwałe, odwoływalne parowanie jednego telefonu z modułem Intencji.
 * Telefon dostaje losowy sekret w ciasteczku HttpOnly; w bazie jest tylko jego skrót i adres telefonu w prywatnej sieci Tailscale
 * (nagłówek ustawiany przez `tailscale serve`, nie do podrobienia z zewnątrz). Sekret z innego adresu nie działa.
 */
export const DEVICE_COOKIE = 'c360_device';
export const DEVICE_MAX_MS = 90 * 24 * 60 * 60_000;
export const DEVICE_IDLE_MS = 30 * 24 * 60 * 60_000;

/** Jedyne, co wolno żądaniom spoza tego komputera. Wszystko inne (firmy, oferty, umowy, audyty, outreach…) jest zamknięte. */
const REMOTE_GET = new Set(['/health', '/intent', '/intent.js', '/intent-card.js', '/app.css', '/company360.css', '/favicon.svg', '/admin/login', '/admin-login.js', '/sw.js',
  '/api/admin/session', '/api/intent', '/api/push/key', '/api/inbox/alerts']);
const REMOTE_POST: readonly RegExp[] = [/^\/api\/admin\/(session|logout)$/, /^\/api\/intent\/\d{1,9}\/decision$/, /^\/api\/push\/(subscribe|test)$/];
export const remoteAllowed = (method: string, path: string): boolean =>
  (method === 'GET' ? REMOTE_GET.has(path) : method === 'POST' && REMOTE_POST.some((rule) => rule.test(path)));

export interface PairedDevice { id: number; label: string; peer: string; created_at: string; last_seen_at: string; revoked_at: string | null; active: boolean }
interface Row { id: number; csrf: string; label: string; peer: string; created_at: string; last_seen_at: string; revoked_at: string | null }

/** Wszystkie adresy tego samego urządzenia w Tailscale (telefon może łączyć się raz po IPv4, raz po IPv6). */
export function tailscaleAddresses(ip: string): string[] {
  try {
    const out = execFileSync('C:\\Program Files\\Tailscale\\tailscale.exe', ['whois', '--json', ip], { timeout: 5000, windowsHide: true, encoding: 'utf8' });
    const found = ((JSON.parse(out) as { Node?: { Addresses?: string[] } }).Node?.Addresses ?? []).map((a) => a.split('/')[0]!).filter((a) => isIP(a));
    return found.includes(ip) ? found : [ip];
  } catch { return [ip]; }
}

const digest = (value: string): string => createHash('sha256').update(value).digest('hex');

export class PairedDevices {
  constructor(private readonly db: DatabaseSync, private readonly now: () => number = Date.now, private readonly addressesOf: (ip: string) => string[] = tailscaleAddresses) {}

  private stamp(): string { return new Date(this.now()).toISOString(); }
  private expiry(row: Row): number { return Math.min(Date.parse(row.created_at) + DEVICE_MAX_MS, Date.parse(row.last_seen_at) + DEVICE_IDLE_MS); }

  /** Nowe parowanie zastępuje poprzednie (zawsze najwyżej jeden aktywny telefon). */
  pair(peer: string): string {
    for (const device of this.list()) if (device.active) this.revoke(device.id);
    const token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO paired_devices (token_hash, csrf, peer, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(digest(token), randomBytes(24).toString('base64url'), this.addressesOf(peer).join(','), 'Telefon', this.stamp(), this.stamp());
    return token;
  }

  resolve(token: string, peer: string): { id: number; csrf: string; expires: number } | null {
    const row = this.db.prepare('SELECT * FROM paired_devices WHERE token_hash = ? AND revoked_at IS NULL').get(digest(token)) as unknown as Row | undefined;
    if (!row || !row.peer.split(',').includes(peer) || this.expiry(row) <= this.now()) return null;
    this.db.prepare('UPDATE paired_devices SET last_seen_at = ? WHERE id = ?').run(this.stamp(), row.id);
    return { id: row.id, csrf: row.csrf, expires: Math.min(Date.parse(row.created_at) + DEVICE_MAX_MS, this.now() + DEVICE_IDLE_MS) };
  }

  list(): PairedDevice[] {
    const rows = this.db.prepare('SELECT * FROM paired_devices ORDER BY id DESC LIMIT 20').all() as unknown as Row[];
    return rows.map((row) => ({
      id: row.id, label: row.label, peer: row.peer, created_at: row.created_at, last_seen_at: row.last_seen_at, revoked_at: row.revoked_at,
      active: !row.revoked_at && this.expiry(row) > this.now(),
    }));
  }

  /** Unieważnienie działa od następnego żądania i usuwa też powiadomienia tego telefonu. */
  revoke(id: number): boolean {
    const changed = this.db.prepare('UPDATE paired_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(this.stamp(), id).changes;
    this.db.prepare('DELETE FROM push_subscriptions WHERE device_id = ?').run(id);
    return Number(changed) > 0;
  }
}
