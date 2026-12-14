/**
 * Cykl życia rozmowy e-mail: pierwszy kontakt → (odpowiedź zawsze anuluje) → jeden follow-up po 7 pełnych dniach → zamknięcie.
 * Moduł jest czysty (bez bazy i bez zegara): stan wylicza się z faktów i z podanego `now`. Nic nie wysyła.
 *
 * Kolejność sprawdzeń jest polityką: najpierw zatrzymanie (opt-out, zwrot, zamknięcie), potem odpowiedź, potem limit jednego follow-up.
 */
import { classify, type Classification } from './inbox.js';

export const FOLLOW_UP_DAYS = 7;
const DAY_MS = 86_400_000;

/** Intencje z Client Inbox. GENERAL_INTEREST i MEETING_REQUEST to dawne nazwy tych samych sygnałów (dane w bazie zostają czytelne). */
export type LifecycleIntent = 'INTERESTED' | 'AUDIT_INTERESTED' | 'WEBSITE_INTERESTED' | 'PROPOSAL_INTERESTED' | 'PRICE_QUESTION' | 'QUESTION' | 'CALL_REQUEST'
  | 'HAS_WEBSITE_ALREADY' | 'NOT_INTERESTED' | 'DO_NOT_CONTACT' | 'OUT_OF_OFFICE' | 'BOUNCE' | 'WRONG_RECIPIENT' | 'UNCERTAIN';

export function intentOf(classification: Classification): LifecycleIntent | null {
  switch (classification) {
    case 'UNRELATED': return null;
    case 'GENERAL_INTEREST': return 'INTERESTED';
    case 'MEETING_REQUEST': return 'CALL_REQUEST';
    default: return classification as LifecycleIntent;
  }
}

/** Intencje, po których NIE ma żadnej kolejnej wiadomości (także follow-upu). */
export const CLOSING_INTENTS: ReadonlySet<LifecycleIntent> = new Set(['DO_NOT_CONTACT', 'NOT_INTERESTED', 'HAS_WEBSITE_ALREADY', 'WRONG_RECIPIENT', 'BOUNCE']);

/** Ta sama reguła co w Client Inbox: odpowiedź poza biurem nie jest odpowiedzią klienta. */
export const isRealReply = (intent: LifecycleIntent): boolean => intent !== 'OUT_OF_OFFICE';

export interface ReplyFact { intent: LifecycleIntent; at: string; return_date: string | null }

export interface FollowUpFacts {
  /** Pierwsza wysłana wiadomość (ISO). Bez niej nie ma czego kontynuować. */
  first_sent_at: string | null;
  /** Wszystkie wiadomości klienta po pierwszej wysyłce, już zmapowane na intencje. */
  replies: ReplyFact[];
  /** Powód zatrzymania spoza wiadomości (suppression, „nie kontaktuj”, zwrot adresu, sprawa zamknięta). null = nic nie blokuje. */
  stop: string | null;
  /** Bramki kanału e-mail (adres potwierdzony, typ odbiorcy, brak zwrotu). false = nie wysyłamy. */
  gates_pass: boolean;
  /** Już była druga wiadomość (audyt, propozycja, ręczny kontakt) – nie kontaktujemy ponownie. */
  recontacted: boolean;
  /** Follow-up już wysłany (ISO). Drugiego follow-upu nie ma. */
  follow_up_sent_at: string | null;
}

export type FollowUpState = 'NONE' | 'SCHEDULED' | 'FOLLOW_UP_READY_FOR_QUEUE' | 'CANCELLED_BY_REPLY' | 'FOLLOW_UP_SENT' | 'NO_RESPONSE_CLOSED' | 'STOPPED';

export interface FollowUpDecision {
  state: FollowUpState; due_at: string | null; reason: string;
  /** Klient odpowiedział niejasno (UNCERTAIN): generyczny follow-up anulowany, a rozmowa czeka na decyzję człowieka. Nic nie wysyłamy automatycznie. */
  needs_damian: boolean;
}
type FollowUpCore = Omit<FollowUpDecision, 'needs_damian'>;

const addDays = (iso: string, days: number): number => Date.parse(iso) + days * DAY_MS;

/**
 * Stan follow-upu. „7 pełnych dni” = co najmniej 7 × 24 h od pierwszej wysyłki (6 dni 23 h 59 min to jeszcze za wcześnie).
 * OOO przesuwa termin na dzień powrotu, ale nigdy nie jest odpowiedzią i nie tworzy szkicu odpowiedzi.
 */
export function followUpState(facts: FollowUpFacts, now: Date): FollowUpDecision {
  const decision = followUpCore(facts, now);
  return { ...decision, needs_damian: decision.state === 'CANCELLED_BY_REPLY' && facts.replies.some((reply) => reply.intent === 'UNCERTAIN') };
}

function followUpCore(facts: FollowUpFacts, now: Date): FollowUpCore {
  if (!facts.first_sent_at) return { state: 'NONE', due_at: null, reason: 'Pierwsza wiadomość jeszcze nie wyszła.' };
  const sentAt = facts.first_sent_at;

  if (facts.stop) return { state: 'STOPPED', due_at: null, reason: facts.stop };
  if (facts.replies.some((reply) => CLOSING_INTENTS.has(reply.intent))) {
    const closing = facts.replies.find((reply) => CLOSING_INTENTS.has(reply.intent))!;
    return { state: 'STOPPED', due_at: null, reason: `Zamknięte po odpowiedzi klienta: ${closing.intent}.` };
  }

  const answered = facts.replies.filter((reply) => isRealReply(reply.intent) && Date.parse(reply.at) >= Date.parse(sentAt));
  if (answered.length) return { state: 'CANCELLED_BY_REPLY', due_at: null, reason: facts.follow_up_sent_at ? 'Klient odpowiedział po follow-upie: sekwencja zakończona.' : 'Klient odpowiedział: follow-up anulowany.' };

  if (facts.recontacted) return { state: 'STOPPED', due_at: null, reason: 'Firma była już kontaktowana ponownie: bez follow-upu.' };

  if (facts.follow_up_sent_at) {
    const closeAt = addDays(facts.follow_up_sent_at, FOLLOW_UP_DAYS);
    return now.getTime() >= closeAt
      ? { state: 'NO_RESPONSE_CLOSED', due_at: null, reason: 'Brak odpowiedzi po pierwszej wiadomości i follow-upie: sekwencja zamknięta.' }
      : { state: 'FOLLOW_UP_SENT', due_at: new Date(closeAt).toISOString(), reason: 'Follow-up wysłany; czekamy 7 dni na odpowiedź.' };
  }

  // Poza biurem: termin nie może być wcześniejszy niż powrót klienta.
  const ooo = facts.replies.filter((reply) => reply.intent === 'OUT_OF_OFFICE');
  const returnAt = ooo.map((reply) => (reply.return_date ? Date.parse(reply.return_date) : NaN)).filter((value) => Number.isFinite(value)).sort((a, b) => b - a)[0];
  const dueAt = Math.max(addDays(sentAt, FOLLOW_UP_DAYS), returnAt ?? 0);
  if (now.getTime() < dueAt) return { state: 'SCHEDULED', due_at: new Date(dueAt).toISOString(), reason: ooo.length ? 'Klient poza biurem: follow-up po powrocie.' : 'Follow-up po 7 pełnych dniach bez odpowiedzi.' };
  if (!facts.gates_pass) return { state: 'STOPPED', due_at: null, reason: 'Bramki kanału e-mail nie przechodzą: follow-up nie zostanie przygotowany.' };
  return { state: 'FOLLOW_UP_READY_FOR_QUEUE', due_at: new Date(dueAt).toISOString(), reason: 'Brak odpowiedzi po 7 pełnych dniach: przygotowano jeden follow-up.' };
}

/** Krótki follow-up: bez ceny, bez słowa „proposal”, bez twierdzeń o stronie. Pytanie: czy ma stronę i czy rozważała ją. */
export function followUpDraft(name: string, senderName = 'Oskar'): { subject: string; text: string } {
  return {
    subject: `Following up: a website for ${name}`,
    text: [
      `Hello ${name} team,`,
      '',
      'I wanted to follow up on my earlier email, in case it got lost.',
      '',
      'Do you already have a website for the business? If not, have you ever considered having one?',
      '',
      'If you would rather we did not write again, just reply and tell us.',
      '',
      'Kind regards,',
      senderName,
      'Tidyrow',
    ].join('\n'),
  };
}

/** Intencja na podstawie tej samej logiki co Client Inbox (pojedyncza wiadomość, bez kontekstu wysyłki). */
export function intentOfText(subject: string, text: string): LifecycleIntent | null {
  return intentOf(classify({ message_id: 'probe', from: 'probe@example.invalid', subject, text, received_at: new Date(0).toISOString(), brand: 'TIDYROW' }, null).classification);
}

/** Okazja bez strony z adresem e-mail: EMAIL PRIMARY. Facebook (gdy nie ma e-maila) zostaje jak dotąd w facebook-opportunity. */
export type OpportunityChannel = 'EMAIL_PRIMARY' | 'NOT_EMAIL';
export function opportunityChannel(facts: { has_website: boolean; email_route: 'EMAIL' | 'FACEBOOK_MANUAL' | 'OTHER' | 'NONE' }): OpportunityChannel {
  return !facts.has_website && facts.email_route === 'EMAIL' ? 'EMAIL_PRIMARY' : 'NOT_EMAIL';
}
