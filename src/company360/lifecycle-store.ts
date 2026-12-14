/**
 * Cykl życia rozmowy e-mail z danych w bazie: fakty (wysyłka, odpowiedzi, zamknięcia, bramki) → stan follow-upu → wpisy osi rozmowy.
 * Nic nie wysyła. Follow-up jest tylko PRZYGOTOWANY (szkic + Communication Review); wysyłka zostaje przy outreach STOP.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Company360 } from './aggregate.js';
import type { NextAction } from './next-action.js';
import { conversation, listInbound, type ConversationEntry, type InboundItem } from './inbox.js';
import { funnelFacts } from './funnel.js';
import { currentHold } from './holds.js';
import { historyKeys } from './record-history.js';
import { contactRoute, emailBounced } from './contact-route.js';
import { eligibility, isSuppressed, currentPolicy } from '../compliance/outreach-policy.js';
import { reviewCommunication, type CommunicationReview, type ReviewFacts } from './communication-review.js';
import { greetingName } from './messages.js';
import { FOLLOW_UP_DAYS, followUpDraft, followUpState, intentOf, opportunityChannel, type FollowUpDecision, type FollowUpFacts, type OpportunityChannel, type ReplyFact } from './lifecycle.js';

/** Wiadomości pierwszego kontaktu (e-mail i Facebook) – to od nich liczy się 7 dni. */
const FIRST_CONTACT_KINDS = ['website_review', 'website_build'] as const;
const EMAIL_HARD_BLOCKS: ReadonlySet<string> = new Set(['SUPPRESSED', 'ALREADY_CONTACTED', 'NO_CHANNEL', 'NO_SEND', 'COMPLIANCE_REVIEW_REQUIRED']);
/** Sugerowana akcja dla niejasnej odpowiedzi: człowiek czyta rozmowę i decyduje; system nic nie wysyła. */
const NEEDS_OSKAR_ACTION = 'Sugerowana akcja: przeczytaj wiadomość klienta w osi rozmowy i odpisz ręcznie albo zamknij sprawę, jeśli klient nie chce kontaktu.';

export interface FollowUpView {
  decision: FollowUpDecision;
  first_sent_at: string | null;
  /** Szkic follow-upu (tylko gdy FOLLOW_UP_READY_FOR_QUEUE). Nic nie został wysłany. */
  draft: { subject: string; text: string; review: CommunicationReview; status: 'CONTENT_READY' | 'NEEDS_OSKAR' } | null;
  /** Wysyłka wstrzymana przez politykę outreach (dziś STOP). */
  send_blocked_by: string | null;
  /** Najnowsza niejednoznaczna odpowiedź klienta po pierwszym kontakcie (tylko gdy needs_damian). */
  uncertain: { subject: string; text: string; received_at: string } | null;
}

/** Najnowsza odpowiedź UNCERTAIN tej firmy po pierwszym kontakcie: to ją widzi człowiek w NEEDS OSKAR. */
function uncertainReply(record: Company360, since: string | null, inbound: readonly InboundItem[]): FollowUpView['uncertain'] {
  if (!since) return null;
  const keys = historyKeys(record.key, record.ids);
  const item = inbound
    .filter((row) => row.classification === 'UNCERTAIN' && row.company_key !== null && keys.includes(row.company_key) && row.received_at >= since)
    .sort((a, b) => b.received_at.localeCompare(a.received_at))[0];
  return item ? { subject: item.subject, text: item.text, received_at: item.received_at } : null;
}

/** Krótki cytat do pola „Dlaczego”: pełna treść jest w osi rozmowy. */
const excerpt = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 200);

/** Fakty do cyklu życia. `inbound` to już odczytana skrzynka (jeden odczyt na przebieg, nie na firmę). */
export function followUpFacts(db: DatabaseSync, record: Company360, inbound: readonly InboundItem[], now: Date): FollowUpFacts {
  const keys = historyKeys(record.key, record.ids);
  const json = JSON.stringify(keys);
  const funnel = funnelFacts(db, record.key, record.ids);
  const firstOutbound = db.prepare(`SELECT min(created_at) AS at FROM outbound_messages WHERE status = 'SENT' AND kind IN (${FIRST_CONTACT_KINDS.map(() => '?').join(',')}) AND company_key IN (SELECT value FROM json_each(?))`)
    .get(...FIRST_CONTACT_KINDS, json) as { at: string | null };
  const first = funnel.first_sent ?? firstOutbound.at ?? null;

  const replies: ReplyFact[] = [];
  if (first) {
    for (const item of inbound) {
      if (!item.company_key || !keys.includes(item.company_key) || item.brand !== 'TIDYROW' || item.received_at < first) continue;
      const intent = intentOf(item.classification);
      if (intent) replies.push({ intent, at: item.received_at, return_date: item.return_date });
    }
  }

  const events = db.prepare('SELECT event, created_at FROM lifecycle_events WHERE company_key IN (SELECT value FROM json_each(?)) ORDER BY id').all(json) as { event: string; created_at: string }[];
  const closed = events.find((event) => event.event.startsWith('CLOSED_'));
  const followUp = events.filter((event) => event.event === 'FOLLOW_UP_SENT').at(-1)?.created_at ?? null;

  const bounced = emailBounced(db, record);
  const hold = currentHold(db, record.key, record.ids, now);
  const stop = isSuppressed(db, record, now) ? 'Firma oznaczona: nie kontaktować.'
    : hold === 'DO_NOT_CONTACT' ? 'Prośba o brak kontaktu: follow-up anulowany.'
      : hold === 'DEFERRED' ? 'Firma odłożona przez Ciebie: bez follow-upu.'
        : bounced ? 'Adres e-mail nie działa: nie wysyłać ponownie.'
          : closed ? `Zamknięte po odpowiedzi klienta (${closed.event.replace('CLOSED_', '')}).`
            : null;

  const outreach = db.prepare(`SELECT 1 FROM outbound_messages WHERE status = 'SENT' AND kind NOT IN (${[...FIRST_CONTACT_KINDS, 'follow_up'].map(() => '?').join(',')}) AND company_key IN (SELECT value FROM json_each(?)) LIMIT 1`)
    .get(...FIRST_CONTACT_KINDS, 'follow_up', json);
  const manual = db.prepare('SELECT 1 FROM manual_sends WHERE company_key IN (SELECT value FROM json_each(?)) LIMIT 1').get(json);
  const recontacted = Boolean(funnel.audit_sent || funnel.proposal_requested || outreach || manual);

  const route = contactRoute(record, bounced);
  const gate = route === 'EMAIL' && record.contact.email ? eligibility(db, record, currentPolicy(db), now).result : 'NO_CHANNEL';
  // Polityka outreach (STOP) nie blokuje PRZYGOTOWANIA szkicu; blokuje dopiero wysyłkę (send_blocked_by).
  const gates_pass = !EMAIL_HARD_BLOCKS.has(gate);

  return { first_sent_at: first, replies, stop, gates_pass, recontacted, follow_up_sent_at: followUp };
}

/** Kanał okazji: jedna decyzja dla next-action (UI) i dla wysyłki pierwszego kontaktu. */
export function channelOf(db: DatabaseSync, record: Company360): OpportunityChannel {
  return opportunityChannel({ has_website: Boolean(record.contact.website), email_route: contactRoute(record, emailBounced(db, record)) });
}

/** Fakty do przeglądu krótkiej odpowiedzi/follow-upu (bez audytu i bez cen). */
export function replyReviewFacts(record: Company360): ReviewFacts {
  const name = greetingName(record.name.trading ?? record.name.legal ?? 'there');
  return { kind: 'reply', company_names: [name], website_host: null, audit: null, confirmed_findings: [], unconfirmed_findings: [], explanation_lines: [], price: null, pre_audit_price: null };
}

/** Zamknięcie sprawy (CLOSED_*) z Client Inbox dla tej firmy, cała historia kluczy. Każda automatyczna wysyłka musi je respektować. */
export function closedOutcome(db: DatabaseSync, record: Company360): string | null {
  const row = db.prepare("SELECT event FROM lifecycle_events WHERE event LIKE 'CLOSED_%' AND company_key IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT 1")
    .get(JSON.stringify(historyKeys(record.key, record.ids))) as { event: string } | undefined;
  return row?.event ?? null;
}

/** Jedyny trwały fakt sekwencji po wysyłce follow-upu. Drugiego follow-upu nie ma: stan liczy się z tego wpisu. */
export function recordFollowUpSent(db: DatabaseSync, key: string, now: Date): void {
  db.prepare("INSERT INTO lifecycle_events (company_key, event, source, decided_by, created_at) VALUES (?, 'FOLLOW_UP_SENT', 'automation', 'system', ?)").run(key, now.toISOString());
}

/** Stan follow-upu dla jednej firmy. Odczyt skrzynki można przekazać, żeby nie czytać jej dla każdej firmy osobno. */
export function followUpFor(db: DatabaseSync, record: Company360, now: Date, inbound: readonly InboundItem[] = listInbound(db, 10_000)): FollowUpView {
  const followUpInput = followUpFacts(db, record, inbound, now);
  const decision = followUpState(followUpInput, now);
  const first_sent_at = followUpInput.first_sent_at;
  const uncertain = decision.needs_damian ? uncertainReply(record, first_sent_at, inbound) : null;
  if (decision.state !== 'FOLLOW_UP_READY_FOR_QUEUE') return { decision, first_sent_at, draft: null, send_blocked_by: null, uncertain };
  const name = greetingName(record.name.trading ?? record.name.legal ?? 'there');
  const { subject, text } = followUpDraft(name);
  // Szkic to krótki list bez faktów z audytu: sprawdzamy go tym samym Communication Review co resztę wiadomości.
  const review = reviewCommunication(subject, text, replyReviewFacts(record));
  const ready = review.verdict === 'READY_FOR_OSKAR_REVIEW' && !/£|\bproposal\b/i.test(`${subject}\n${text}`);
  return {
    decision,
    first_sent_at,
    draft: { subject, text, review, status: ready ? 'CONTENT_READY' : 'NEEDS_OSKAR' },
    send_blocked_by: 'Outreach = STOP: szkic jest gotowy, wysyłka zablokowana.',
    uncertain,
  };
}

/** Oś rozmowy: to, co wyszło i przyszło (conversation) oraz zdarzenia follow-upu, posortowane chronologicznie. */
export function lifecycleConversation(db: DatabaseSync, record: Company360, now: Date, inbound: readonly InboundItem[] = listInbound(db, 10_000)): ConversationEntry[] {
  const entries = conversation(db, record);
  const view = followUpFor(db, record, now, inbound);
  const { decision, draft, first_sent_at: first } = view;
  const due = decision.due_at ?? (first ? new Date(Date.parse(first) + FOLLOW_UP_DAYS * 86_400_000).toISOString() : now.toISOString());
  const extra: ConversationEntry[] = [];
  if (decision.state === 'SCHEDULED') extra.push({ at: due, who: 'TIDYROW', label: 'Follow-up (zaplanowany)', subject: '', text: '', state: `ZAPLANOWANE · ${decision.reason}` });
  if (decision.state === 'FOLLOW_UP_READY_FOR_QUEUE' && draft) extra.push({ at: due, who: 'TIDYROW', label: 'Follow-up (przygotowany)', subject: draft.subject, text: draft.text, state: `PRZYGOTOWANE · NIEWYSŁANE · ${view.send_blocked_by ?? ''}` });
  if (decision.state === 'CANCELLED_BY_REPLY') extra.push({ at: due, who: 'TIDYROW', label: 'Follow-up (anulowany)', subject: '', text: '', state: `ANULOWANE · ${decision.reason}` });
  if (decision.needs_damian) extra.push({ at: view.uncertain?.received_at ?? now.toISOString(), who: 'TIDYROW', label: 'Odpowiedź wymaga decyzji (NEEDS OSKAR)', subject: '', text: `Powód: klient odpowiedział niejednoznacznie, więc generyczny follow-up został anulowany. Treść wiadomości klienta jest wyżej w osi rozmowy.`, state: `NEEDS OSKAR · ${NEEDS_OSKAR_ACTION}` });
  if (decision.state === 'FOLLOW_UP_SENT' && decision.due_at) extra.push({ at: decision.due_at, who: 'TIDYROW', label: 'Zamknięcie sekwencji (po follow-upie)', subject: '', text: '', state: 'CZEKAMY 7 DNI NA ODPOWIEDŹ' });
  if (decision.state === 'NO_RESPONSE_CLOSED') extra.push({ at: now.toISOString(), who: 'TIDYROW', label: 'Zamknięte', subject: '', text: '', state: `ZAMKNIĘTE · ${decision.reason}` });
  if (decision.state === 'STOPPED') extra.push({ at: now.toISOString(), who: 'TIDYROW', label: 'Follow-up zatrzymany', subject: '', text: '', state: `ZATRZYMANE · ${decision.reason}` });
  return [...entries, ...extra].sort((a, b) => a.at.localeCompare(b.at));
}

/** Następna akcja z cyklu życia; null = nic nie zmienia się w tym kroku (lejek pokazuje właściwy krok sam). */
export function followUpAction(base: NextAction, view: FollowUpView): NextAction | null {
  const make = (code: string, action: string, why: string, priority: NextAction['priority'], actor: NextAction['actor'], requiresAdmin: boolean): NextAction => ({
    ...base, code, stage: 'Follow-up po 7 dniach bez odpowiedzi', action, why, effect: 'System niczego nie wysyła (outreach STOP, auto_send=false).', blocked: view.send_blocked_by,
    priority, group: priority === 'ACTION_REQUIRED' ? 'DO_PRZYGOTOWANIA' : null, actor, requires_admin: requiresAdmin,
    button: { label: 'OTWÓRZ ROZMOWĘ', section: 'communication' }, at: view.decision.due_at,
  });
  if (view.decision.needs_damian) {
    const quoted = view.uncertain ? ` Wiadomość klienta: „${excerpt(view.uncertain.text)}”.` : '';
    return make('NEEDS_OSKAR', 'PRZECZYTAJ ODPOWIEDŹ — NIEJASNA', `Klient odpowiedział niejednoznacznie.${quoted} ${NEEDS_OSKAR_ACTION}`, 'ACTION_REQUIRED', 'ty', true);
  }
  if (view.decision.state === 'FOLLOW_UP_READY_FOR_QUEUE' && view.draft?.status === 'CONTENT_READY') return make('FOLLOW_UP_PREPARED', 'PRZEJRZYJ FOLLOW-UP (JEDEN, 7 DNI)', view.decision.reason, 'ACTION_REQUIRED', 'ty', true);
  if (view.decision.state === 'FOLLOW_UP_READY_FOR_QUEUE') return make('NEEDS_OSKAR', 'PRZEJRZYJ FOLLOW-UP', 'Szkic follow-upu nie przeszedł Communication Review.', 'ACTION_REQUIRED', 'ty', true);
  if (view.decision.state === 'NO_RESPONSE_CLOSED') return make('NO_RESPONSE_CLOSED', 'ZAMKNIĘTE — BRAK ODPOWIEDZI', view.decision.reason, 'COMPLETE', 'brak', false);
  return null;
}
