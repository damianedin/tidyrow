/**
 * TIDYROW_OUTREACH_POLICY_v1 jako polityka systemu. Dokument (docs/) jest przedmiotem przeglądu; tutaj są jego reguły.
 * System NIGDY sam nie zatwierdza polityki: powstaje tylko z kliknięcia właściciela (OWNER_ACCEPTED) albo z zapisu
 * zewnętrznego przeglądu (APPROVED), zawsze związanego z treścią dokumentu.
 * Nic tu nie wysyła. Kwalifikacja odbiorcy nie jest zgodą na wysłanie.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { Company360 } from '../company360/aggregate.js';
import { currentHold } from '../company360/holds.js';
import { historyKeys } from '../company360/record-history.js';

export const POLICY_VERSION = 'TIDYROW_OUTREACH_POLICY_v1';
export const POLICY_FILE = fileURLToPath(new URL('../../docs/TIDYROW_OUTREACH_POLICY_v1.md', import.meta.url));
export const LIA_FILE = fileURLToPath(new URL('../../docs/TIDYROW_LIA_v1.md', import.meta.url));
/** Akceptacja obejmuje politykę razem z oceną uzasadnionego interesu: zmiana któregokolwiek unieważnia ją. */
export const RETENTION_FILE = fileURLToPath(new URL('../../docs/TIDYROW_RETENTION_POLICY_v1.md', import.meta.url));
export const policyDocument = (path = POLICY_FILE, lia = LIA_FILE, retention = RETENTION_FILE): string => [path, lia, retention].map((file) => readFileSync(file, 'utf8')).join('\n\n---\n\n');
export const documentHash = (text: string): string => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

export class PolicyError extends Error {}

export type PolicyStatus = 'DRAFT' | 'READY_FOR_REVIEW' | 'OWNER_ACCEPTED' | 'APPROVED' | 'SUPERSEDED';
export interface Approval { reviewer: string; role: string; reviewed_at: string; reference: string; includes_linkaro: boolean; recorded_by: string; document_hash: string; kind?: 'OWNER' | 'EXTERNAL' }
/** APPROVED = zewnętrzny przegląd; OWNER_ACCEPTED = decyzja właściciela. `approval` to ta, która obowiązuje (zewnętrzna ma pierwszeństwo). */
export interface Policy { version: string; status: PolicyStatus; document_hash: string; approval: Approval | null; owner: Approval | null }
export const policyActive = (policy: Pick<Policy, 'status'>): boolean => policy.status === 'OWNER_ACCEPTED' || policy.status === 'APPROVED';

/** Zmiana treści dokumentu unieważnia akceptację i przegląd. Wycofanie (SUPERSEDED) kasuje oba; historia zostaje. */
export function currentPolicy(db: DatabaseSync, text = policyDocument()): Policy {
  const hash = documentHash(text);
  const rows = db.prepare('SELECT status, detail, document_hash FROM outreach_policy_events WHERE version = ? ORDER BY id DESC').all(POLICY_VERSION) as
    Array<{ status: string; detail: string; document_hash: string }>;
  const cut = rows.findIndex((row) => row.status === 'SUPERSEDED');
  const live = (cut < 0 ? rows : rows.slice(0, cut)).filter((row) => row.status === 'APPROVED' && row.document_hash === hash).map((row) => JSON.parse(row.detail) as Approval);
  const external = live.find((item) => item.kind !== 'OWNER') ?? null;
  const owner = live.find((item) => item.kind === 'OWNER') ?? null;
  const status: PolicyStatus = external ? 'APPROVED' : owner ? 'OWNER_ACCEPTED' : rows[0]?.status === 'SUPERSEDED' ? 'SUPERSEDED' : 'READY_FOR_REVIEW';
  return { version: POLICY_VERSION, status, document_hash: hash, approval: external ?? owner, owner };
}

const addEvent = (db: DatabaseSync, status: 'APPROVED' | 'SUPERSEDED', hash: string, detail: unknown, by: string, now: Date) =>
  db.prepare('INSERT INTO outreach_policy_events (version, status, document_hash, detail, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(POLICY_VERSION, status, hash, JSON.stringify(detail), by, now.toISOString());

/** Formalna akceptacja właściciela. Data jest z serwera; wszystkie potwierdzenia są wymagane. */
export function recordOwnerAcceptance(db: DatabaseSync, input: { name: string; document_hash: string; includes_linkaro: boolean; read: boolean; not_legal_review: boolean; responsibility: boolean }, by: string, now = new Date(), text = policyDocument()): Policy {
  const name = input.name.trim();
  if (name.length < 5 || !name.includes(' ')) throw new PolicyError('Podaj swoje imię i nazwisko');
  if (!input.read || !input.not_legal_review || !input.responsibility) throw new PolicyError('Zaznacz wszystkie potwierdzenia');
  if (input.document_hash !== documentHash(text)) throw new PolicyError('Dokument się zmienił; otwórz aktualną wersję');
  addEvent(db, 'APPROVED', input.document_hash, {
    kind: 'OWNER', reviewer: name, role: 'właściciel', reviewed_at: now.toISOString().slice(0, 10), reference: 'akceptacja właściciela w Company 360',
    includes_linkaro: input.includes_linkaro, document_hash: input.document_hash, recorded_by: by,
    acknowledged: ['przeczytane: polityka, LIA i okresy przechowywania', 'to nie jest opinia prawna', 'odpowiedzialność jako nadawca'],
  }, by, now);
  return currentPolicy(db, text);
}

export function recordApproval(db: DatabaseSync, input: Omit<Approval, 'recorded_by'>, by: string, now = new Date(), text = policyDocument()): Policy {
  const need = (value: string, label: string) => { if (value.trim().length < 2) throw new PolicyError(`Podaj: ${label}`); return value.trim(); };
  const reviewer = need(input.reviewer, 'imię i nazwisko osoby przeglądającej');
  const role = need(input.role, 'jej rolę (np. solicitor, compliance adviser)');
  const reference = need(input.reference, 'dokument lub numer sprawy z przeglądu');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.reviewed_at) || input.reviewed_at > now.toISOString().slice(0, 10)) throw new PolicyError('Data przeglądu: RRRR-MM-DD, nie z przyszłości');
  if (input.document_hash !== documentHash(text)) throw new PolicyError('Przegląd dotyczy innej wersji dokumentu; pobierz aktualną');
  addEvent(db, 'APPROVED', input.document_hash, { ...input, kind: 'EXTERNAL', reviewer, role, reference, recorded_by: by }, by, now);
  return currentPolicy(db, text);
}

export function withdrawApproval(db: DatabaseSync, by: string, now = new Date(), text = policyDocument()): Policy {
  addEvent(db, 'SUPERSEDED', documentHash(text), {}, by, now);
  return currentPolicy(db, text);
}

// ---------------------------------------------------------------- odbiorca

export type SubscriberType = 'CORPORATE' | 'INDIVIDUAL_OR_OTHER' | 'UNKNOWN';
export interface Subscriber { type: SubscriberType; basis: string }

/** Prefiks numeru Companies House. LP/NL to spółki komandytowe bez osobowości prawnej; nieznany prefiks = nie zgadujemy. */
export function typeFromNumber(number: string): SubscriberType {
  const value = number.trim().toUpperCase();
  if (/^(\d{8}|(SC|NI|OC|SO|NC|SL)\d{6})$/.test(value)) return 'CORPORATE';
  return /^(LP|NL)\d{6}$/.test(value) ? 'INDIVIDUAL_OR_OTHER' : 'UNKNOWN';
}

type Subject = Pick<Company360, 'key' | 'ids' | 'flags' | 'data_target'>;

export function classifySubscriber(db: DatabaseSync, record: Subject): Subscriber {
  const manual = db.prepare('SELECT type, evidence, decided_by FROM subscriber_classifications WHERE company_key IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT 1')
    .get(JSON.stringify(historyKeys(record.key, record.ids))) as { type: SubscriberType; evidence: string; decided_by: string } | undefined;
  if (manual) return { type: manual.type, basis: manual.decided_by === 'system' ? `ustalono automatycznie: ${manual.evidence}` : `potwierdził(a) ${manual.decided_by}: ${manual.evidence}` };
  if (record.flags.includes('CONFLICT') || record.data_target?.mode === 'NEEDS_IDENTITY_REVIEW') return { type: 'UNKNOWN', basis: 'sprzeczne dane o tożsamości firmy' };
  if (!record.ids.ch_number) return { type: 'UNKNOWN', basis: 'brak numeru Companies House' };
  const type = typeFromNumber(record.ids.ch_number);
  return { type, basis: type === 'UNKNOWN' ? 'nieznany rodzaj numeru Companies House' : `numer Companies House ${record.ids.ch_number}` };
}

export function recordSubscriber(db: DatabaseSync, key: string, type: Exclude<SubscriberType, 'UNKNOWN'>, evidence: string, by: string, now = new Date()): void {
  if (evidence.trim().length < 5) throw new PolicyError('Podaj, na jakiej podstawie (np. wpis w Companies House)');
  db.prepare('INSERT INTO subscriber_classifications (company_key, type, evidence, decided_by, created_at) VALUES (?, ?, ?, ?, ?)').run(key, type, evidence.trim(), by, now.toISOString());
}

// ---------------------------------------------------------------- kanał, źródło, sprzeciw, kwalifikacja

export type Channel = 'email' | 'facebook' | 'instagram' | 'contact_form';
export type Provenance = 'company_website' | 'companies_house' | 'facebook' | 'instagram' | 'public_directory' | 'manual' | 'other';

export const PRIVATE_MAILBOX = /@(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|btinternet|btopenworld|sky|talktalk|virginmedia|ntlworld|blueyonder|tiscali|protonmail|proton|gmx|mail)\.(com|net|org|me|co\.uk|uk)$/i;

/**
 * Darmowa skrzynka jest dopuszczalna wyłącznie wtedy, gdy sama firma ją opublikowała na swojej stronie
 * i ta strona jest potwierdzona jako strona tej firmy (OFFICIAL_WEBSITE). Reguła ogólna, bez wyjątków dla konkretnych firm.
 */
export function publishedByOwnSite(db: DatabaseSync, key: string, address: string): boolean {
  const rows = db.prepare("SELECT field, value, status, source_type FROM contact_verifications WHERE company_key = ? AND field IN ('email', 'website')")
    .all(key) as Array<{ field: string; value: string; status: string; source_type: string | null }>;
  const email = rows.find((row) => row.field === 'email');
  const website = rows.find((row) => row.field === 'website');
  return email?.status === 'VERIFIED' && email.source_type === 'OFFICIAL_WEBSITE' && email.value.trim().toLowerCase() === address.trim().toLowerCase()
    && website?.status === 'VERIFIED' && website.source_type === 'OFFICIAL_WEBSITE';
}

export function channelOf(record: Pick<Company360, 'contact'>): { channel: Channel; value: string } | null {
  for (const channel of ['email', 'facebook', 'instagram', 'contact_form'] as const) {
    const value = record.contact[channel];
    if (value) return { channel, value };
  }
  return null;
}

/** Skąd mamy kontakt. Gdy nie da się tego ustalić dla konkretnego pola, mówimy „other”, nie zgadujemy. */
export function provenanceOf(record: Pick<Company360, 'contact' | 'manual' | 'discovery'>, channel: Channel): Provenance {
  const value = record.contact[channel] ?? '';
  if (value && record.manual && JSON.stringify(record.manual).includes(value)) return 'manual';
  if (channel === 'facebook' || channel === 'instagram') return channel;
  const site = record.contact.website?.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '');
  if (site && value.toLowerCase().includes(site.toLowerCase())) return 'company_website';
  // discovery bywa null (firma bez śladu w Discovery): wtedy źródła nie są znane, więc nie zgadujemy.
  const sources = record.discovery?.sources ?? [];
  return sources.length === 1 && sources[0] === 'companies_house' ? 'companies_house' : 'other';
}

/** Sprzeciw jest trwały: odpowiedź klienta „nie kontaktuj” liczy się także po zwolnieniu ręcznej blokady i po zmianie klucza firmy. */
export function isSuppressed(db: DatabaseSync, record: Pick<Company360, 'key' | 'ids' | 'contact' | 'linkaro_hold'>, now = new Date()): boolean {
  if (record.linkaro_hold) return true;
  if (currentHold(db, record.key, record.ids, now) === 'DO_NOT_CONTACT') return true;
  return Boolean(db.prepare("SELECT 1 FROM inbound_messages WHERE classification = 'DO_NOT_CONTACT' AND (company_key IN (SELECT value FROM json_each(?)) OR lower(from_address) = ?) LIMIT 1")
    .get(JSON.stringify(historyKeys(record.key, record.ids)), record.contact.email?.toLowerCase() ?? ''));
}

export type EligibilityResult = 'SUPPRESSED' | 'ALREADY_CONTACTED' | 'NO_CHANNEL' | 'COMPLIANCE_REVIEW_REQUIRED' | 'NO_SEND' | 'POLICY_NOT_APPROVED' | 'ELIGIBLE_UNDER_POLICY';
export interface Eligibility {
  result: EligibilityResult; reason: string; subscriber: Subscriber; channel: Channel | null; provenance: Provenance | null;
  policy_version: string; suppression_checked_at: string;
}

export function eligibility(db: DatabaseSync, record: Company360, policy: Policy, now = new Date()): Eligibility {
  const subscriber = classifySubscriber(db, record);
  const found = channelOf(record);
  const make = (result: EligibilityResult, reason: string): Eligibility => ({
    result, reason, subscriber, channel: found?.channel ?? null, provenance: found ? provenanceOf(record, found.channel) : null,
    policy_version: policy.version, suppression_checked_at: now.toISOString(),
  });
  if (isSuppressed(db, record, now)) return make('SUPPRESSED', record.linkaro_hold ? 'Nie kontaktować: wypisanie, odbicie lub blokada w LINKARO.' : 'Firma sprzeciwiła się kontaktowi (nie kontaktować).');
  if (record.linkaro_contacted) return make('ALREADY_CONTACTED', record.linkaro_contacted === 'nieustalone' ? 'Nie udało się odczytać historii wysyłek z LINKARO.' : `LINKARO już wysłało tej firmie wiadomość${/^\d{4}-/.test(record.linkaro_contacted) ? ` (${record.linkaro_contacted.slice(0, 10)})` : ''}.`);
  if (!found) return make('NO_CHANNEL', 'Brak kanału na wiadomość pisemną.');
  if (subscriber.type === 'INDIVIDUAL_OR_OTHER') return make('NO_SEND', 'Jednoosobowa działalność lub spółka osobowa: potrzebna zgoda, której nie mamy.');
  if (subscriber.type === 'UNKNOWN') return make('COMPLIANCE_REVIEW_REQUIRED', 'Nie udało się ustalić typu odbiorcy. Nie zgadujemy go.');
  if (found.channel === 'email' && PRIVATE_MAILBOX.test(found.value) && !publishedByOwnSite(db, record.key, found.value)) return make('COMPLIANCE_REVIEW_REQUIRED', 'Skrzynka u darmowego dostawcy może być prywatna.');
  if (found.channel === 'contact_form') return make('COMPLIANCE_REVIEW_REQUIRED', 'Formularz kontaktowy wymaga rozstrzygnięcia w przeglądzie.');
  if (!policyActive(policy)) return make('POLICY_NOT_APPROVED', 'Polityka outreach nie jest zaakceptowana.');
  return make('ELIGIBLE_UNDER_POLICY', 'Kwalifikuje się według polityki. To nie jest zgoda na wysłanie.');
}

/** Ślad wysyłki: bez adresu, nazwiska i treści. */
export function recordCompliance(db: DatabaseSync, key: string, check: Eligibility, sentAt: Date): void {
  db.prepare(`INSERT INTO outreach_compliance_log (company_key, subscriber_type, channel, provenance, policy_version, eligibility_result, suppression_checked_at, sent_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(key, check.subscriber.type, check.channel ?? 'none', check.provenance ?? 'other', check.policy_version, check.result, check.suppression_checked_at, sentAt.toISOString());
}

// ---------------------------------------------------------------- czego brakuje

/** Warunek gotowości. `blocking` = globalna bramka (bez niej nie włączy się ani kontakt, ani auto-wysyłka); reszta to stan. */
export interface ReadinessItem { key: string; label: string; ok: boolean; blocking: boolean; detail: string }
/** Kwalifikacja jest osobna dla każdej firmy: nierozstrzygnięte i zablokowane są pomijane, nie blokują pozostałych. */
export interface Recipients { qualifying: number; unknown: number; blocked: number }
/** Stan skrzynki hello@: hasło zapisane, ostatni udany test wysyłki i ostatni udany odbiór. */
export interface MailReadiness { configured: boolean; sender_ok: boolean; inbox_ok: boolean }
export interface SendingState { business_open: boolean; business_next: string | null; capacity: 'OPEN' | 'LIMITED' | 'CLOSED'; outreach: boolean | null; privacy_published: boolean }

export function readiness(db: DatabaseSync, records: Company360[], policy: Policy, mail: MailReadiness, sending: SendingState): { items: ReadinessItem[]; recipients: Recipients } {
  const contactable = records.filter((record) => channelOf(record));
  const counts = new Map<EligibilityResult, number>();
  for (const record of contactable) { const result = eligibility(db, record, policy).result; counts.set(result, (counts.get(result) ?? 0) + 1); }
  const n = (result: EligibilityResult) => counts.get(result) ?? 0;
  const unknown = n('COMPLIANCE_REVIEW_REQUIRED');
  const item = (key: string, label: string, ok: boolean, blocking: boolean, detail: string): ReadinessItem => ({ key, label, ok, blocking, detail });
  const capacity = { OPEN: 'przyjmujemy nowe projekty', LIMITED: 'ograniczona dostępność', CLOSED: 'nie przyjmujemy nowych projektów: nic nie wyjdzie' };
  // Gdy brakuje tylko zatwierdzenia polityki, firma liczy się jako kwalifikująca się (to globalna bramka, nie jej cecha).
  const recipients: Recipients = { qualifying: n('ELIGIBLE_UNDER_POLICY') + n('POLICY_NOT_APPROVED'), unknown, blocked: n('SUPPRESSED') + n('ALREADY_CONTACTED') + n('NO_SEND') };
  const items = [
    item('mailbox', 'Skrzynka Tidyrow', mail.configured, true, mail.configured ? 'hello@tidyrow.co.uk' : 'Uruchom ops\\connect-mail.ps1.'),
    item('smtp', 'SMTP (nadawca)', mail.sender_ok, true, mail.sender_ok ? 'Logowanie sprawdzone.' : 'Serwer poczty nie przyjął hasła. Uruchom ops\\connect-mail.ps1.'),
    item('imap', 'IMAP (Client Inbox)', mail.inbox_ok, true, mail.inbox_ok ? 'Czyta odpowiedzi i rezygnacje.' : 'Brak udanego odczytu w ostatnich 30 minutach.'),
    item('suppression', 'Suppression', true, false, `Sprzeciwy są trwałe (${n('SUPPRESSED')}).`),
    item('business_hours', 'Business hours', true, false, sending.business_open ? 'Okno kontaktu otwarte.' : `Wysyłka tylko w oknie kontaktu${sending.business_next ? `: ${sending.business_next}` : '.'}`),
    item('capacity', 'Capacity', sending.capacity !== 'CLOSED', false, capacity[sending.capacity]),
    item('policy', 'Outreach Policy v1', policyActive(policy), true,
      policy.approval ? `${policy.status === 'APPROVED' ? 'Zewnętrzny przegląd' : 'Zaakceptowana przez właściciela'}: ${policy.approval.reviewer}, ${policy.approval.reviewed_at}` : 'Czeka na Twoją akceptację.'),
    item('privacy', 'Privacy notice na stronie', sending.privacy_published, true,
      sending.privacy_published ? 'Opublikowana.' : 'Sekcja o kontakcie z firmami nie jest jeszcze na tidyrow.co.uk/privacy/.'),
    item('external_review', 'Zewnętrzny przegląd (opcjonalny)', policy.status === 'APPROVED', false, policy.status === 'APPROVED' ? 'Zapisany.' : 'Nie jest wymagany do włączenia.'),
    item('subscribers', 'Typ odbiorcy', unknown === 0, false,
      `${unknown} nierozstrzygniętych z ${contactable.length}: system pomija je sam, nie musisz ich przeglądać. Bez zgody: ${n('NO_SEND')}.`),
    item('outreach', 'Kontakt z klientami', sending.outreach === true, false,
      sending.outreach === null ? 'Stan nieznany (LINKARO nie odpowiada).' : sending.outreach ? 'Aktywny.' : 'Zatrzymany (STOP): nic nie wyjdzie, dopóki go nie włączysz.'),
  ];
  return { items, recipients };
}
