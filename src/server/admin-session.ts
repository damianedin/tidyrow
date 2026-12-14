import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { DEVICE_COOKIE, DEVICE_MAX_MS, type PairedDevices } from './devices.js';

/**
 * Sesja administratora lokalnego Company 360 (bez AUDIT_API_TOKEN w przeglądarce).
 * 1. `node dist/cli.js admin-link` (proces lokalny z dostępem do .env) prosi serwer tokenem Bearer o jednorazowy kod (5 min).
 * 2. Kod trafia do przeglądarki w części `#` adresu (nie jest wysyłany do serwera w URL ani zapisywany w logach); strona wymienia go
 *    POST-em na sesję: cookie HttpOnly + SameSite=Strict, maks. 12 h i 30 min bezczynności. W bazie leży tylko skrót identyfikatora, więc restart serwera nie wylogowuje.
 *    SameSite=Strict: panel nigdy nie jest otwierany z linków obcych stron, więc Lax nie jest potrzebny. Secure: włączane przy HTTPS (`secureCookie`).
 * 3. Każda operacja zapisująca z cookie wymaga nagłówka X-CSRF-Token (osobna wartość na sesję) i nagłówka Origin tego samego serwera.
 * 4. Żądania spoza tego komputera nie używają sesji administratora: tylko sparowany telefon (devices.ts), wyłącznie moduł Intencji.
 * Token API dla skryptów działa jak wcześniej (Bearer). Trzymamy tylko skróty SHA-256 kodów i identyfikatorów sesji; wartość CSRF wynika z cookie.
 */

export const SESSION_COOKIE = 'c360_session';
export const LOGIN_CODE_TTL_MS = 5 * 60_000;
export const SESSION_TTL_MS = 12 * 60 * 60_000;
/** Bezczynność: sesja wygasa po 30 min bez pracy w panelu. Odpytywanie w tle (nagłówek x-c360-idle) jej NIE podtrzymuje. */
export const SESSION_IDLE_MS = 30 * 60_000;
const MAX_PENDING_CODES = 5;
const MAX_SESSIONS = 20;

const digest = (value: string): string => createHash('sha256').update(value).digest('hex');
const equal = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

export interface AdminSessionInfo { authenticated: boolean; csrf: string | null; expires_at: string | null; scope?: 'full' | 'intent' }
export type CodePurpose = 'admin' | 'pair';
/** Skąd przyszło żądanie: ten komputer albo adres w prywatnej sieci (null = nieznany adres, brak dostępu). */
export type RequestOrigin = (req: IncomingMessage) => { remote: boolean; peer: string | null };

interface Current { key: string; csrf: string; expires: number; device: number | null }

export class AdminSessions {
  private readonly codes = new Map<string, { expires: number; purpose: CodePurpose }>();
  private readonly sessions = new Map<string, { expires: number; seen: number; saved: number }>();

  constructor(private readonly origins: ReadonlySet<string>, private readonly devices: PairedDevices, private readonly from: RequestOrigin,
    private readonly now: () => number = Date.now, private readonly secureCookie = false, private readonly db?: DatabaseSync) {
    for (const row of (db?.prepare('SELECT digest, expires, seen FROM admin_sessions').all() ?? []) as Array<{ digest: string; expires: number; seen: number }>) {
      this.sessions.set(row.digest, { expires: row.expires, seen: row.seen, saved: row.seen });
    }
  }

  private forget(key: string): void {
    this.sessions.delete(key);
    this.db?.prepare('DELETE FROM admin_sessions WHERE digest = ?').run(key);
  }

  private cookie(name: string, value: string, maxAge: number, secure = false): string {
    return `${name}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${this.secureCookie || secure ? '; Secure' : ''}`;
  }

  private readCookie(req: IncomingMessage, name: string): string | null {
    const raw = String(req.headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
    return raw ? raw.slice(name.length + 1) : null;
  }

  private sweep(): void {
    const now = this.now();
    for (const [key, code] of this.codes) if (code.expires <= now) this.codes.delete(key);
    for (const [key, session] of this.sessions) if (session.expires <= now || session.seen + SESSION_IDLE_MS <= now) this.forget(key);
  }

  /** Jednorazowy kod: `admin` działa tylko na tym komputerze, `pair` tylko z telefonu. */
  issueLoginCode(purpose: CodePurpose = 'admin'): { code: string; expires_at: string } {
    this.sweep();
    while (this.codes.size >= MAX_PENDING_CODES) this.codes.delete(this.codes.keys().next().value as string);
    const code = randomBytes(24).toString('base64url');
    const expires = this.now() + LOGIN_CODE_TTL_MS;
    this.codes.set(digest(code), { expires, purpose });
    return { code, expires_at: new Date(expires).toISOString() };
  }

  /** Wymiana kodu na sesję komputera albo parowanie telefonu. Kod działa raz; zwraca Set-Cookie albo null. */
  redeem(req: IncomingMessage, code: string): { cookie: string; scope: 'full' | 'intent' } | null {
    this.sweep();
    const key = digest(code);
    const { remote, peer } = this.from(req);
    const issued = this.codes.get(key);
    if (!issued || issued.purpose !== (remote ? 'pair' : 'admin') || (remote && !peer)) return null;
    this.codes.delete(key);
    if (remote) return { cookie: this.cookie(DEVICE_COOKIE, this.devices.pair(peer as string), Math.floor(DEVICE_MAX_MS / 1000), true), scope: 'intent' };
    while (this.sessions.size >= MAX_SESSIONS) this.forget(this.sessions.keys().next().value as string);
    const id = randomBytes(32).toString('base64url');
    const now = this.now();
    this.sessions.set(digest(id), { expires: now + SESSION_TTL_MS, seen: now, saved: now });
    this.db?.prepare('INSERT INTO admin_sessions (digest, expires, seen) VALUES (?, ?, ?)').run(digest(id), now + SESSION_TTL_MS, now);
    return { cookie: this.cookie(SESSION_COOKIE, id, Math.floor(SESSION_TTL_MS / 1000)), scope: 'full' };
  }

  /** Spoza komputera liczy się wyłącznie ciasteczko sparowanego telefonu; na komputerze wyłącznie sesja. */
  private current(req: IncomingMessage): Current | null {
    this.sweep();
    const { remote, peer } = this.from(req);
    const raw = this.readCookie(req, remote ? DEVICE_COOKIE : SESSION_COOKIE);
    if (!raw) return null;
    if (remote) {
      const device = peer ? this.devices.resolve(raw, peer) : null;
      return device ? { key: '', csrf: device.csrf, expires: device.expires, device: device.id } : null;
    }
    const key = digest(raw);
    const session = this.sessions.get(key);
    if (!session) return null;
    if (req.headers['x-c360-idle'] !== '1') {
      session.seen = this.now();
      // Zapis najwyżej co pół minuty: tyle wystarczy, by restart nie skrócił limitu bezczynności.
      if (session.seen - session.saved >= 30_000) { this.db?.prepare('UPDATE admin_sessions SET seen = ? WHERE digest = ?').run(session.seen, key); session.saved = session.seen; }
    }
    return { key, csrf: digest(`csrf:${raw}`), expires: Math.min(session.expires, session.seen + SESSION_IDLE_MS), device: null };
  }

  /** Ważna sesja (bez wymagań zapisu) – tylko dla odczytów, które wcześniej wymagały tokenu (np. stan partii audytu). */
  authenticated(req: IncomingMessage): boolean { return this.current(req) !== null; }

  deviceId(req: IncomingMessage): number | null { return this.current(req)?.device ?? null; }

  /** Stan dla panelu (GET, ta sama domena). Wartość CSRF nie jest sekretem API – działa tylko z cookie tej sesji. */
  info(req: IncomingMessage): AdminSessionInfo {
    const current = this.current(req);
    return current ? { authenticated: true, scope: current.device === null ? 'full' : 'intent', csrf: current.csrf, expires_at: new Date(current.expires).toISOString() }
      : { authenticated: false, csrf: null, expires_at: null };
  }

  /** Czy żądanie zapisujące pochodzi z zalogowanego panelu: ważne cookie + zgodny CSRF + Origin tego serwera. */
  authorizesWrite(req: IncomingMessage): boolean {
    const current = this.current(req);
    if (!current) return false;
    if (!this.origins.has(String(req.headers.origin ?? ''))) return false;
    const csrf = String(req.headers['x-csrf-token'] ?? '');
    return csrf.length > 0 && equal(csrf, current.csrf);
  }

  /** Wymiana kodu wymaga Origin tego serwera (strona Company 360), żeby obca strona nie mogła zalogować przeglądarki. */
  sameOrigin(req: IncomingMessage): boolean { return this.origins.has(String(req.headers.origin ?? '')); }

  /** Wylogowanie z telefonu unieważnia jego parowanie. */
  logout(req: IncomingMessage): string {
    const current = this.current(req);
    if (current && current.device !== null) this.devices.revoke(current.device);
    else if (current) this.forget(current.key);
    return this.cookie(current && current.device !== null ? DEVICE_COOKIE : SESSION_COOKIE, '', 0);
  }
}
