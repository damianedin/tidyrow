/**
 * Pierwszy kontakt: treść zatwierdza system, a Oskar ma OPCJONALNE 24 h na weryfikację. Brak reakcji nie wysyła wiadomości:
 * po 24 h następuje ponowne sprawdzenie świeżych danych i dopiero stan READY_FOR_QUEUE. Kolejka i wysyłka mają własne bramki.
 * Stan wynika z dopisywanych zdarzeń; „ponowny review” to przegląd świeżo wygenerowanej treści (najwyżej jedna auto-poprawka).
 */
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Company360 } from './aggregate.js';
import { currentHold } from './holds.js';
import { emailBounced } from './contact-route.js';
import { funnelFacts } from './funnel.js';
import { historyKeys } from './record-history.js';
import { channelOf, currentPolicy, eligibility, isSuppressed } from '../compliance/outreach-policy.js';

export const REVIEW_WINDOW_MS = 24 * 3_600_000;
export type WindowState = 'OPTIONAL_DAMIAN_REVIEW' | 'DAMIAN_REVIEW_REQUESTED' | 'READY_FOR_QUEUE' | 'NEEDS_DAMIAN' | 'BLOCKED' | 'SKIPPED';
export interface ReviewWindow { state: WindowState; deadline: string | null; reason: string | null; can_release: boolean }

type EventName = 'SYSTEM_APPROVED' | 'REVIEW_REQUESTED' | 'RELEASED' | 'FINAL_APPROVED' | 'NEEDS_DAMIAN';
interface Event { event: EventName; content_hash: string; contact_hash: string; code: string; detail: string; created_at: string }
export interface Candidate { kind: string; subject: string; text: string; status: string; note: string | null }

const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const hashes = (record: Company360, message: Candidate) => ({ content: sha(`${message.subject}\n${message.text}`), contact: sha(channelOf(record)?.value.toLowerCase() ?? '') });

function events(db: DatabaseSync, record: Company360, kind: string): Event[] {
  return db.prepare('SELECT event, content_hash, contact_hash, code, detail, created_at FROM first_contact_events WHERE kind = ? AND company_key IN (SELECT value FROM json_each(?)) ORDER BY id')
    .all(kind, JSON.stringify(historyKeys(record.key, record.ids))) as unknown as Event[];
}

function add(db: DatabaseSync, record: Company360, message: Candidate, event: EventName, actor: string, now: Date, code = '', detail = ''): void {
  const hash = hashes(record, message);
  db.prepare('INSERT INTO first_contact_events (company_key, kind, event, content_hash, contact_hash, code, detail, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(record.key, message.kind, event, hash.content, hash.contact, code, detail, actor, now.toISOString());
}

/** Historia po stronie Tidyrow, liczona dla firmy (wszystkie jej klucze), nie dla adresu. */
function tidyrowHistory(db: DatabaseSync, record: Company360): string | null {
  const keys = JSON.stringify(historyKeys(record.key, record.ids));
  const any = (sql: string) => Boolean(db.prepare(sql).get(keys));
  if (funnelFacts(db, record.key, record.ids).first_sent || any("SELECT 1 FROM first_contact_sends WHERE status <> 'FAILED' AND company_key IN (SELECT value FROM json_each(?)) LIMIT 1")) return 'Tidyrow już napisało do tej firmy.';
  if (any('SELECT 1 FROM inbound_messages WHERE company_key IN (SELECT value FROM json_each(?)) LIMIT 1')) return 'Jest rozmowa lub zwrot od tej firmy.';
  return emailBounced(db, record) ? 'Wiadomość na ten adres wróciła.' : null;
}

/** Stan okna dla wiadomości, która właśnie przeszła (albo nie) przegląd. null = okno jej nie dotyczy. */
export function reviewWindow(db: DatabaseSync, record: Company360, message: Candidate, now = new Date()): ReviewWindow | null {
  const state = (value: WindowState, reason: string | null = null, deadline: string | null = null, canRelease = false): ReviewWindow => ({ state: value, reason, deadline, can_release: canRelease });
  if (isSuppressed(db, record, now)) return state('BLOCKED', 'Firma oznaczona: nie kontaktować.');
  if (currentHold(db, record.key, record.ids, now) === 'DEFERRED') return state('BLOCKED', 'Firma odłożona.');
  // Prawdziwy wyjątek (przegląd po auto-poprawce, tożsamość, cena): bez okna i bez automatycznego zwolnienia.
  if (message.status === 'NEEDS_HUMAN_EXCEPTION') return state('NEEDS_DAMIAN', message.note);
  if (message.status !== 'CONTENT_READY') return null;
  if (record.contact_readiness && record.contact_readiness.readiness !== 'CONTACT_READY') return null;

  // Twarde bramki zgodności są sprawdzane pierwsze. Wiadomość przez nie zablokowana nie ma okna weryfikacji,
  // więc nie da się jej wstrzymać ani zwolnić: wraca do „Pomijane” niezależnie od historii przeglądu.
  // Typ odbiorcy lub brak kanału to cecha firmy, nie zadanie dla Oskara: taką firmę system po prostu pomija.
  // Email z audytem klient sam zamówił: reguły marketingu do pierwszego kontaktu go nie dotyczą (sprzeciw sprawdzony wyżej).
  const check = message.kind === 'audit_report' ? null : eligibility(db, record, currentPolicy(db), now);
  const history360 = message.kind === 'audit_report' ? null : tidyrowHistory(db, record);
  const blockedBy = history360 ?? (check && ['ALREADY_CONTACTED', 'NO_SEND', 'COMPLIANCE_REVIEW_REQUIRED', 'NO_CHANNEL'].includes(check.result) ? check.reason : null);
  if (blockedBy) return state('SKIPPED', `Pomijana przy wysyłce. ${blockedBy}`);

  const history = events(db, record, message.kind);
  const last = history.at(-1);
  if (last?.event === 'REVIEW_REQUESTED') return state('DAMIAN_REVIEW_REQUESTED', 'Wstrzymana na Twoją prośbę.', null, true);
  const hash = hashes(record, message);
  if (last && last.contact_hash !== hash.contact) {
    const reason = 'Zmienił się kontakt firmy od czasu sprawdzenia wiadomości.';
    add(db, record, message, 'NEEDS_DAMIAN', 'system', now, 'contact', reason);
    return state('NEEDS_DAMIAN', reason, null, true);
  }
  const deadlineOf = (from: string) => new Date(Date.parse(from) + REVIEW_WINDOW_MS).toISOString();
  if (!last || last.content_hash !== hash.content) {
    add(db, record, message, 'SYSTEM_APPROVED', 'system', now);
    return state('OPTIONAL_DAMIAN_REVIEW', null, deadlineOf(now.toISOString()));
  }
  if (last.event === 'SYSTEM_APPROVED' && now.getTime() < Date.parse(deadlineOf(last.created_at))) return state('OPTIONAL_DAMIAN_REVIEW', null, deadlineOf(last.created_at));
  // Zmiana kontaktu czeka na Oskara; wątpliwość zgodności rozstrzygamy od nowa (np. po potwierdzeniu typu odbiorcy).
  if (last.event === 'NEEDS_DAMIAN' && last.code !== 'compliance') return state('NEEDS_DAMIAN', last.detail, null, true);

  // Końcowe sprawdzenie na świeżych danych (także przy każdym późniejszym odczycie: kolejka nie ufa starej zgodzie).
  const since = [...history].reverse().find((item) => item.event === 'SYSTEM_APPROVED')?.created_at ?? last.created_at;
  const replied = db.prepare('SELECT 1 FROM inbound_messages WHERE company_key IN (SELECT value FROM json_each(?)) AND received_at >= ? LIMIT 1').get(JSON.stringify(historyKeys(record.key, record.ids)), since);
  const problem = replied ? { code: 'conversation', reason: 'Firma napisała od czasu sprawdzenia: najpierw przeczytaj rozmowę.' } : null;
  if (problem) {
    if (last.event !== 'NEEDS_DAMIAN' || last.detail !== problem.reason) add(db, record, message, 'NEEDS_DAMIAN', 'system', now, problem.code, problem.reason);
    return state('NEEDS_DAMIAN', problem.reason, null, true);
  }
  if (last.event !== 'FINAL_APPROVED') add(db, record, message, 'FINAL_APPROVED', 'system', now);
  return state('READY_FOR_QUEUE');
}

export class ReviewWindowError extends Error {}

/** Decyzja Oskara: wstrzymanie albo zwolnienie. Zwolnienie nie omija końcowego sprawdzenia i niczego nie wysyła. */
export function damianReview(db: DatabaseSync, record: Company360, message: Candidate & { window?: ReviewWindow | null }, action: 'request_review' | 'release', by: string, now = new Date()): void {
  const window = message.window;
  if (!window || window.state === 'BLOCKED' || window.state === 'SKIPPED') throw new ReviewWindowError('Tej wiadomości nie dotyczy okno weryfikacji');
  if (action === 'request_review') { add(db, record, message, 'REVIEW_REQUESTED', by, now); return; }
  if (!window.can_release) throw new ReviewWindowError('Tej wiadomości nie można teraz zwolnić');
  add(db, record, message, 'RELEASED', by, now);
}
