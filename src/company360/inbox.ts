/**
 * Client Inbox: odpowiedzi klientów → firma → intencja → przejście w lejku → szkic odpowiedzi.
 * Nic nie wysyła. Zapis jest tylko dopisywany; ten sam Message-ID nie jest przetwarzany drugi raz.
 * Przy wątpliwości: brak dopasowania zamiast zgadywania i UNCERTAIN zamiast przejścia.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Company360 } from './aggregate.js';
import type { NextAction } from './next-action.js';
import { funnelFacts, recordFunnel, FunnelError, type FunnelFacts } from './funnel.js';
import { recordHold } from './holds.js';
import { historyKeys } from './record-history.js';
import { greetingName } from './messages.js';
import { reviewCommunication, type ReviewFacts } from './communication-review.js';

export const CLASSIFICATIONS = ['AUDIT_INTERESTED', 'PROPOSAL_INTERESTED', 'GENERAL_INTEREST', 'NOT_INTERESTED', 'QUESTION', 'PRICE_QUESTION',
  'CALL_REQUEST', 'MEETING_REQUEST', 'DO_NOT_CONTACT', 'OUT_OF_OFFICE', 'BOUNCE', 'UNRELATED', 'UNCERTAIN',
  'INTERESTED', 'WEBSITE_INTERESTED', 'HAS_WEBSITE_ALREADY', 'WRONG_RECIPIENT'] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

export interface InboundInput {
  /** Odpowiedź wpisana ręcznie przy firmie (Messenger); z poczty nigdy nie jest ustawiane. */
  company_key?: string;
  message_id: string; in_reply_to?: string | null; references?: string[]; from: string; from_name?: string | null;
  subject: string; text: string; received_at: string; brand: 'TIDYROW' | 'LINKARO';
  auto_submitted?: boolean; bulk?: boolean; attachments?: { name: string; type: string; size: number }[];
}

export interface Analysis { classification: Classification; confidence: number; summary: string; return_date: string | null }

/** Sama treść odpowiedzi: bez cytowanej korespondencji (inaczej nasze pytanie udawałoby słowa klienta). */
export function replyText(text: string): string {
  const lines: string[] = [];
  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    if (/^\s*On .{4,120} wrote:\s*$/.test(line) || /^-{2,}\s*(Original Message|Forwarded message)/i.test(line) || /^_{6,}/.test(line) || /^From:\s.+@/.test(line) || line.trim() === '--') break;
    if (!line.startsWith('>')) lines.push(line);
  }
  return lines.join('\n').trim();
}

const RE = {
  bounceFrom: /^(mailer-daemon|postmaster)@/i,
  bounceSubject: /\b(undeliver(ed|able)|delivery (status notification|has failed|failure)|failure notice|returned mail|mail delivery (failed|subsystem))\b/i,
  ooo: /\b(out of (the )?office|automatic reply|auto(-| )?reply|on (annual )?leave|i am (currently )?away|limited access to (my )?e?-?mail)\b/i,
  dnc: /\b(unsubscribe|do not (contact|e-?mail|message)|don'?t (contact|e-?mail|message)|stop (e-?mailing|contacting|messaging)|remove (me|us|this (address|e-?mail))|take (me|us) off|(do not|don'?t|please stop) (write|writing)|opt( (me|us))? out|no longer wish to (hear|receive|be contacted))\b/i,
  no: /\b(not interested|no,? thank(s| you)|not for us|no need|we('re| are) (all set|fine|happy with)|already (have|use) (someone|a (developer|company|provider))|not at (this|the) (time|moment))\b/i,
  call: /\b(call (me|us)|give (me|us) a (call|ring)|ring (me|us)|phone (me|us)|can (we|you) (call|speak|talk)|(a|quick) (phone )?call)\b/i,
  meet: /\b(meet(ing)? (up|with|to)|arrange a meeting|book (a )?(meeting|appointment)|come (in|round|over)|drop (in|by))\b/i,
  price: /\b(how much|what (would|does|will) (it|this|that) cost|what('s| is| are) (the|your) (price|cost|fee|rate)s?|price list|pricing|how (much )?do you charge)\b/i,
  proposal: /\b(send( (me|us|over))?( (a|the|your))? (proposal|quote|quotation)|(like|want|happy) (to (see|receive|get) )?(a|the|your) (proposal|quote|quotation))\b/i,
  audit: /\b(send( (me|us|over|it))?( (a|the|your))?( full)?( website)? (audit|review|report)|(like|want|happy) (to (see|receive|get) )?(a|the|your)( full)?( website)? (audit|review|report))\b/i,
  yes: /^\W*(hi\b[^,\n]*,?\s*)?(hello\b[^,\n]*,?\s*)?(yes|yeah|yep|sure|ok(ay)?|please do|go ahead|sounds (good|great)|that would be (great|good|helpful|useful)|(we|i)('d| would) be interested|(we|i)('re| are| am) interested)\b/i,
  negated: /\b(don'?t|do not|no need to|please do not|rather not|not)\b[^.!?\n]{0,30}\b(send|interested|want|need|proposal|quote|audit|review)\b/i,
  interested: /\b(interested|tell (me|us) more|sounds interesting)\b/i,
  // Strona już istnieje: przed „happy with”/„not” z RE.no, inaczej zadowolenie z obecnej strony wyglądałoby jak brak zainteresowania.
  hasWebsite: /\b(we (already )?(have|own|use) (a |an |our )?(website|web ?site)|(our|the) (current |existing )?(website|web ?site) (is|was) (fine|ok(ay)?|up to date|good)|happy with (our|the) (current |existing )?(website|web ?site)|already (have|got) (a |an |our )?(website|web ?site))\b/i,
  wrongRecipient: /\b(wrong (person|recipient|address|email|contact|department)|not (the )?right (person|contact|address)|(i am|i'm|we are|we're) not (the )?(right|correct) (person|contact)|no longer (with|at|works? (here|for))|left the (company|business)|(please )?(contact|email|write to) (someone|somebody|[a-z]+) else)\b/i,
  website: /\b((we )?(need|want|would like|looking for|interested in) (a |an |the |our |new |a new )?(website|web ?site)|(build|make|create|design) (us )?(a |an |our )?(new )?(website|web ?site))\b/i,
};
const SUMMARY: Record<Classification, string> = {
  AUDIT_INTERESTED: 'Klient chce audyt', PROPOSAL_INTERESTED: 'Klient prosi o propozycję', GENERAL_INTEREST: 'Klient wyraża zainteresowanie',
  NOT_INTERESTED: 'Klient nie jest zainteresowany', QUESTION: 'Klient zadał pytanie', PRICE_QUESTION: 'Klient pyta o cenę',
  CALL_REQUEST: 'Klient prosi o telefon', MEETING_REQUEST: 'Klient prosi o spotkanie', DO_NOT_CONTACT: 'Klient prosi o brak kontaktu',
  OUT_OF_OFFICE: 'Automatyczna odpowiedź: poza biurem', BOUNCE: 'Zwrot poczty: adres nie działa', UNRELATED: 'Wiadomość niezwiązana (masowa)', UNCERTAIN: 'Niepewna treść',
  INTERESTED: 'Klient jest zainteresowany', WEBSITE_INTERESTED: 'Klient chce nową stronę', HAS_WEBSITE_ALREADY: 'Firma ma już stronę',
  WRONG_RECIPIENT: 'Zła osoba: to nie ten odbiorca',
};

/** `awaiting` = na co czekamy po ostatniej wysyłce; samo „yes” znaczy coś innego po pierwszym kontakcie i po audycie. */
export function classify(input: InboundInput, awaiting: 'AUDIT' | 'PROPOSAL' | null): Analysis {
  const body = replyText(input.text);
  const all = `${input.subject}\n${body}`;
  const out = (classification: Classification, confidence: number, return_date: string | null = null): Analysis => ({ classification, confidence, summary: SUMMARY[classification], return_date });
  if (RE.bounceFrom.test(input.from) || RE.bounceSubject.test(input.subject)) return out('BOUNCE', 0.95);
  if (RE.ooo.test(all) && (input.auto_submitted || RE.ooo.test(input.subject) || body.length < 600)) {
    return out('OUT_OF_OFFICE', 0.9, /\b(?:back|return(?:ing)?)(?: in the office)? on ((?:\w+day,? )?\d{1,2}(?:st|nd|rd|th)? \w+(?: \d{4})?)/i.exec(body)?.[1] ?? null);
  }
  if (RE.dnc.test(body) || /^\s*unsubscribe\b/i.test(input.subject)) return out('DO_NOT_CONTACT', 0.95);
  if (input.auto_submitted) return out('UNCERTAIN', 0.3);
  if (input.bulk) return out('UNRELATED', 0.7);
  if (!body) return out('UNCERTAIN', 0.1);
  const yes = RE.yes.test(body);
  if (RE.hasWebsite.test(body) && !body.includes('?')) return out('HAS_WEBSITE_ALREADY', 0.85);
  if (RE.wrongRecipient.test(body)) return out('WRONG_RECIPIENT', 0.85);
  if (RE.no.test(body)) return yes || body.includes('?') ? out('UNCERTAIN', 0.3) : out('NOT_INTERESTED', 0.9);
  if (RE.price.test(body)) return out('PRICE_QUESTION', 0.9);
  if (RE.call.test(body)) return out('CALL_REQUEST', 0.85);
  if (RE.meet.test(body)) return out('MEETING_REQUEST', 0.8);
  if (RE.negated.test(body)) return out('UNCERTAIN', 0.3);
  const proposal = RE.proposal.test(body);
  const audit = RE.audit.test(body);
  if (proposal !== audit) return proposal ? out('PROPOSAL_INTERESTED', 0.95) : out('AUDIT_INTERESTED', 0.95);
  if (proposal && audit) return out('UNCERTAIN', 0.4);
  // Krótkie „tak” bez pytań znaczy zgodę na to, o co właśnie zapytaliśmy.
  if (yes && !body.includes('?') && body.length < 240 && awaiting) return out(awaiting === 'AUDIT' ? 'AUDIT_INTERESTED' : 'PROPOSAL_INTERESTED', 0.8);
  if (RE.website.test(body)) return out('WEBSITE_INTERESTED', 0.8);
  if (body.includes('?')) return out('QUESTION', 0.8);
  if (yes || RE.interested.test(body)) return out('INTERESTED', 0.6);
  return out('UNCERTAIN', 0.2);
}

const messageId = (value: string | null | undefined) => (value ?? '').trim().replace(/^<|>$/g, '').toLowerCase();
const address = (value: string) => (/<([^>]+)>/.exec(value)?.[1] ?? value).trim().toLowerCase();

export interface Match { record: Company360; method: 'THREAD' | 'EMAIL' }
/** Wątek (znane Message-ID), potem jednoznaczny adres firmy lub odbiorca zgody. Nigdy po nazwie. */
export function matchCompany(db: DatabaseSync, records: Company360[], input: InboundInput): Match | null {
  const keysOf = (record: Company360) => historyKeys(record.key, record.ids);
  const chosen = input.company_key ? records.find((record) => record.key === input.company_key) : undefined;
  if (chosen) return { record: chosen, method: 'THREAD' };
  const refs = [input.in_reply_to, ...(input.references ?? [])].map(messageId).filter(Boolean);
  if (refs.length) {
    const rows = db.prepare(
      `SELECT DISTINCT coalesce((SELECT e.value FROM inbound_events e WHERE e.inbound_id = m.id AND e.kind = 'MATCH' ORDER BY e.id DESC LIMIT 1), m.company_key) AS key
         FROM inbound_messages m WHERE m.message_id IN (SELECT value FROM json_each(?))`,
    ).all(JSON.stringify(refs)) as { key: string | null }[];
    const found = records.filter((record) => rows.some((row) => row.key && keysOf(record).includes(row.key)));
    if (found.length === 1) return { record: found[0]!, method: 'THREAD' };
  }
  // Odpowiedź na naszą automatyczną wiadomość (wątek) albo zwrot, który wymienia adres, na który naprawdę wysłaliśmy.
  const outbound = db.prepare("SELECT company_key, recipient, lower(trim(message_id, '<>')) AS id FROM outbound_messages WHERE status = 'SENT'").all() as { company_key: string; recipient: string; id: string }[];
  const bounce = RE.bounceFrom.test(input.from) || RE.bounceSubject.test(input.subject);
  const hit = outbound.filter((row) => refs.includes(row.id) || (bounce && input.text.toLowerCase().includes(row.recipient)));
  const threaded = records.filter((record) => hit.some((row) => keysOf(record).includes(row.company_key)));
  if (threaded.length === 1) return { record: threaded[0]!, method: 'THREAD' };
  const from = address(input.from);
  const sentTo = (db.prepare('SELECT DISTINCT company_key FROM message_approvals WHERE lower(recipient) = ?').all(from) as { company_key: string }[]).map((row) => row.company_key);
  const found = records.filter((record) => record.contact.email?.toLowerCase() === from || keysOf(record).some((key) => sentTo.includes(key)));
  return found.length === 1 ? { record: found[0]!, method: 'EMAIL' } : null;
}

const awaitingOf = (f: FunnelFacts, hasWebsite: boolean): 'AUDIT' | 'PROPOSAL' | null =>
  f.proposal_requested ? null : f.audit_sent ? 'PROPOSAL' : f.first_sent && !f.audit_requested ? (hasWebsite ? 'AUDIT' : null) : null;

function suggestion(db: DatabaseSync, record: Company360, input: InboundInput, analysis: Analysis, f: FunnelFacts): { subject: string; text: string; verdict: string; ready: boolean } | null {
  if (input.brand !== 'TIDYROW') return null;
  const name = greetingName(record.name.trading ?? record.name.legal ?? 'there');
  const next = !record.contact.website || f.audit_sent ? 'a short proposal with the scope of work' : 'the full website review first';
  // Tylko odpowiedzi bez faktów, których system nie zna. „ready” = bez udziału człowieka.
  const bodies: Partial<Record<Classification, { line: string; ready: boolean }>> = {
    PRICE_QUESTION: { line: `Thank you for asking. It depends on what actually needs doing, so we would rather not guess. Would you like us to send ${next}?`, ready: !f.proposal_requested },
    INTERESTED: { line: `Thank you for your reply. Would you like us to send ${next}?`, ready: !f.proposal_requested },
    GENERAL_INTEREST: { line: `Thank you for your reply. Would you like us to send ${next}?`, ready: !f.proposal_requested },
    WEBSITE_INTERESTED: { line: 'Thank you. We would be glad to help with a new website. Would you like us to send a short outline of what it could include?', ready: false },
    WRONG_RECIPIENT: { line: 'Thank you for letting us know. Could you point us to the right person for website matters?', ready: false },
    CALL_REQUEST: { line: 'Thank you. We are happy to talk. Which day and time would suit you, and which number should we use?', ready: false },
    MEETING_REQUEST: { line: 'Thank you. We are happy to arrange a time. Which day would suit you?', ready: false },
    QUESTION: { line: 'Thank you for your question. We will check the details and come back to you shortly.', ready: false },
    UNCERTAIN: { line: 'Thank you for your reply. Could you tell us a little more about what you would like us to do?', ready: false },
  };
  const body = bodies[analysis.classification];
  if (!body) return null;
  const subject = /^re:/i.test(input.subject) ? input.subject : `Re: ${input.subject}`;
  const text = [`Hello ${name} team,`, '', body.line, '', 'Kind regards,', 'Oskar', 'Tidyrow'].join('\n');
  const facts: ReviewFacts = { kind: 'reply', company_names: [name], website_host: null, audit: null, confirmed_findings: [], unconfirmed_findings: [], explanation_lines: [], price: null, pre_audit_price: null } as ReviewFacts;
  const verdict = reviewCommunication(subject, text, facts).verdict;
  return { subject, text, verdict, ready: body.ready && verdict === 'READY_FOR_DAMIAN_REVIEW' };
}

/** Skutki intencji: wyłącznie istniejące zapisy (lejek, „nie kontaktuj”). Zwraca opis przejścia albo powód decyzji człowieka. */
function apply(db: DatabaseSync, record: Company360, classification: Classification, by: string, now: Date): { action: string; needs: boolean } {
  const f = funnelFacts(db, record.key, record.ids);
  const website = Boolean(record.contact.website);
  const step = (event: 'AUDIT_REQUESTED' | 'PROPOSAL_REQUESTED', done: string) => {
    try {
      recordFunnel(db, record.key, record.ids, event, by, now, { first: true, audit: true, website });
      return { action: done, needs: false };
    } catch (cause) {
      if (cause instanceof FunnelError) return { action: cause.message, needs: true };
      throw cause;
    }
  };
  switch (classification) {
    case 'AUDIT_INTERESTED': return f.audit_requested ? { action: 'Prośba o audyt już zapisana', needs: false } : step('AUDIT_REQUESTED', 'AUDIT_REQUESTED → system przygotował email z audytem');
    case 'PROPOSAL_INTERESTED': return f.proposal_requested ? { action: 'Prośba o propozycję już zapisana', needs: false } : step('PROPOSAL_REQUESTED', 'PROPOSAL_REQUESTED → system przygotował propozycję');
    // Tylko prośba o brak kontaktu blokuje adres (suppression). „Nie zainteresowany” zamyka sprawę, ale nie blokuje.
    case 'DO_NOT_CONTACT': recordHold(db, record.key, 'DO_NOT_CONTACT', by, now); return { action: 'SUPPRESSED: nie kontaktować', needs: false };
    case 'NOT_INTERESTED': closeLifecycle(db, record.key, 'CLOSED_NOT_INTERESTED', by, now); return { action: 'Zamknięte: nie zainteresowany (bez blokady kontaktu)', needs: false };
    case 'HAS_WEBSITE_ALREADY': closeLifecycle(db, record.key, 'CLOSED_HAS_WEBSITE', by, now); return { action: 'Ma już stronę: wychodzi z sekwencji o nowej stronie', needs: false };
    case 'WRONG_RECIPIENT': closeLifecycle(db, record.key, 'CLOSED_WRONG_RECIPIENT', by, now); return { action: 'Zła osoba: ten adres bez follow-upu, szukamy właściwego kontaktu', needs: false };
    case 'OUT_OF_OFFICE': return { action: 'Poza biurem: czekamy, bez nowych wiadomości', needs: false };
    // Zwrot to dane do poprawienia, nie decyzja człowieka: adres już nigdy nie dostaje wiadomości.
    case 'BOUNCE': return { action: 'Adres nie działa: nie wysyłać ponownie', needs: false };
    case 'UNRELATED': return { action: 'Bez zmian w lejku', needs: false };
    // Jedyny wyjątek dla Oskara to UNCERTAIN; reszta intencji to zwykła odpowiedź do przygotowania.
    case 'UNCERTAIN': return { action: 'Wymaga decyzji', needs: true };
    default: return { action: 'Odpowiedź do przygotowania: obsługa ręczna', needs: false };
  }
}

/** Zamknięcie po intencji klienta: jeden wpis na zdarzenie (append-only). */
function closeLifecycle(db: DatabaseSync, key: string, event: 'CLOSED_NOT_INTERESTED' | 'CLOSED_HAS_WEBSITE' | 'CLOSED_WRONG_RECIPIENT', by: string, now: Date): void {
  if (db.prepare('SELECT 1 FROM lifecycle_events WHERE company_key = ? AND event = ?').get(key, event)) return;
  db.prepare('INSERT INTO lifecycle_events (company_key, event, source, decided_by, created_at) VALUES (?, ?, ?, ?, ?)').run(key, event, 'inbox', by, now.toISOString());
}

export interface IngestResult { duplicate: boolean; id: number; company_key: string | null; classification: Classification; needs_damian: boolean; action: string }

export function ingestInbound(db: DatabaseSync, records: Company360[], input: InboundInput, now: Date): IngestResult {
  const id = messageId(input.message_id);
  const existing = db.prepare('SELECT id, company_key, classification, needs_damian, action FROM inbound_messages WHERE message_id = ?').get(id) as { id: number; company_key: string | null; classification: Classification; needs_damian: number; action: string } | undefined;
  if (existing) return { duplicate: true, id: existing.id, company_key: existing.company_key, classification: existing.classification, needs_damian: Boolean(existing.needs_damian), action: existing.action };
  db.exec('BEGIN IMMEDIATE');
  try {
    const match = matchCompany(db, records, input);
    const record = match?.record ?? null;
    const f = record ? funnelFacts(db, record.key, record.ids) : null;
    const analysis = classify(input, record && f ? awaitingOf(f, Boolean(record.contact.website)) : null);
    // LINKARO prowadzi własny lejek: tu tylko zapis rozmowy, bez wpływu na Tidyrow (poza prośbą o brak kontaktu).
    const effect = !record ? { action: 'NEEDS HUMAN MATCHING', needs: analysis.classification !== 'UNRELATED' }
      : input.brand === 'LINKARO' && analysis.classification !== 'DO_NOT_CONTACT' ? { action: 'Rozmowa LINKARO: obsługa w LINKARO', needs: false }
        : apply(db, record, analysis.classification, 'system:inbox', now);
    const reply = record && f ? suggestion(db, record, input, analysis, f) : null;
    const needs = effect.needs && !(reply?.ready);
    const row = db.prepare(
      `INSERT INTO inbound_messages (message_id, in_reply_to, brand, from_address, from_name, subject, body_text, attachments, received_at, company_key, match_method,
         classification, confidence, return_date, action, needs_damian, reply_subject, reply_text, reply_review, reply_ready, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, messageId(input.in_reply_to) || null, input.brand, address(input.from), input.from_name ?? null, input.subject, input.text.slice(0, 20_000),
      JSON.stringify(input.attachments ?? []), input.received_at, record?.key ?? null, match?.method ?? null, analysis.classification, analysis.confidence, analysis.return_date,
      effect.action, needs ? 1 : 0, reply?.subject ?? null, reply?.text ?? null, reply?.verdict ?? null, reply?.ready ? 1 : 0, now.toISOString());
    db.exec('COMMIT');
    return { duplicate: false, id: Number(row.lastInsertRowid), company_key: record?.key ?? null, classification: analysis.classification, needs_damian: needs, action: effect.action };
  } catch (cause) {
    db.exec('ROLLBACK');
    throw cause;
  }
}

export interface InboundItem {
  id: number; brand: 'TIDYROW' | 'LINKARO'; from_address: string; from_name: string | null; subject: string; text: string; received_at: string;
  company_key: string | null; match_method: string | null; classification: Classification; confidence: number; summary: string; return_date: string | null;
  action: string; needs_damian: boolean; handled: boolean; attachments: { name: string; type: string; size: number }[];
  reply: { subject: string; text: string; review: string; status: 'CONTENT_READY' | 'NEEDS_DAMIAN' } | null;
}

/** Widok = wiersz + ostatnie decyzje człowieka (dopasowanie, klasyfikacja, „załatwione”). */
export function listInbound(db: DatabaseSync, limit = 200): InboundItem[] {
  const rows = db.prepare('SELECT * FROM inbound_messages ORDER BY received_at DESC, id DESC LIMIT ?').all(limit) as unknown as Record<string, never>[];
  const events = db.prepare('SELECT inbound_id, kind, value FROM inbound_events ORDER BY id').all() as { inbound_id: number; kind: string; value: string }[];
  return rows.map((row: any) => {
    const latest = (kind: string) => events.filter((event) => event.inbound_id === row.id && event.kind === kind).at(-1)?.value;
    const classification = (latest('CLASSIFY') ?? row.classification) as Classification;
    const handled = latest('HANDLED') !== undefined;
    return {
      id: row.id, brand: row.brand, from_address: row.from_address, from_name: row.from_name, subject: row.subject, text: row.body_text, received_at: row.received_at,
      company_key: latest('MATCH') ?? row.company_key, match_method: latest('MATCH') ? 'MANUAL' : row.match_method,
      classification, confidence: latest('CLASSIFY') ? 1 : row.confidence, summary: SUMMARY[classification], return_date: row.return_date,
      action: latest('ACTION') ?? row.action, needs_damian: !handled && (latest('NEEDS') ?? String(row.needs_damian)) === '1', handled, attachments: JSON.parse(row.attachments),
      reply: row.reply_text && !latest('CLASSIFY') ? { subject: row.reply_subject, text: row.reply_text, review: row.reply_review, status: row.reply_ready ? 'CONTENT_READY' : 'NEEDS_DAMIAN' } : null,
    };
  });
}

export class InboxError extends Error {}

/** Decyzje człowieka: dopasowanie firmy, poprawna klasyfikacja (ze skutkami) albo „załatwione”. Tylko dopisywane. */
export function resolveInbound(db: DatabaseSync, records: Company360[], id: number,
  input: { action: 'match'; company_key: string; by: string } | { action: 'classify'; classification: Classification; by: string } | { action: 'handled'; by: string }, now: Date): InboundItem {
  const current = listInbound(db, 10_000).find((item) => item.id === id);
  if (!current) throw new InboxError('Nie ma takiej wiadomości');
  const add = (kind: string, value: string) => db.prepare('INSERT INTO inbound_events (inbound_id, kind, value, decided_by, created_at) VALUES (?, ?, ?, ?, ?)').run(id, kind, value, input.by, now.toISOString());
  if (input.action === 'handled') add('HANDLED', '1');
  else {
    const key = input.action === 'match' ? input.company_key : current.company_key;
    const record = records.find((item) => item.key === key);
    if (!record) throw new InboxError('Najpierw przypisz wiadomość do firmy');
    const classification = input.action === 'classify' ? input.classification : current.classification;
    if (input.action === 'match') add('MATCH', record.key);
    else add('CLASSIFY', classification);
    const effect = current.brand === 'LINKARO' && classification !== 'DO_NOT_CONTACT' ? { action: 'Rozmowa LINKARO: obsługa w LINKARO', needs: false }
      : apply(db, record, classification, input.by, now);
    add('ACTION', effect.action);
    add('NEEDS', effect.needs ? '1' : '0');
  }
  return listInbound(db, 10_000).find((item) => item.id === id)!;
}

/** Ostatnia odpowiedź firmy, która zmienia „co teraz”. */
export function latestReply(db: DatabaseSync, keys: readonly string[]): InboundItem | null {
  return listInbound(db, 10_000).find((item) => item.company_key && keys.includes(item.company_key) && item.brand === 'TIDYROW' && item.classification !== 'UNRELATED') ?? null;
}

export interface ConversationEntry { at: string; who: 'TIDYROW' | 'LINKARO' | 'CLIENT'; label: string; subject: string; text: string; state: string }
/** Jedna chronologiczna rozmowa: to, co naprawdę wyszło (oznaczone jako wysłane), i to, co przyszło. */
export function conversation(db: DatabaseSync, record: Company360): ConversationEntry[] {
  const keys = historyKeys(record.key, record.ids);
  const json = JSON.stringify(keys);
  const f = funnelFacts(db, record.key, record.ids);
  const system = (db.prepare("SELECT kind, subject, body_text, created_at FROM outbound_messages WHERE status = 'SENT' AND company_key IN (SELECT value FROM json_each(?))").all(json) as { kind: string; subject: string; body_text: string; created_at: string }[])
    .map((row) => ({ at: row.created_at, who: 'TIDYROW' as const, label: ({ audit_report: 'Audyt', proposal: 'Propozycja', reply: 'Odpowiedź' } as Record<string, string>)[row.kind] ?? 'Pierwszy kontakt', subject: row.subject, text: row.body_text, state: 'SENT (wysłane przez system)', kind: row.kind }));
  const sent = ([[f.first_sent, ['website_review', 'website_build'], 'Pierwszy kontakt'], [f.audit_sent, ['audit_report'], 'Audyt']] as const).flatMap(([at, kinds, label]) => {
    if (!at || system.some((item) => (kinds as readonly string[]).includes(item.kind))) return [];
    const row = db.prepare("SELECT subject, body_text FROM message_approvals WHERE company_key IN (SELECT value FROM json_each(?)) AND kind IN (SELECT value FROM json_each(?)) AND decision = 'APPROVED' ORDER BY id DESC LIMIT 1")
      .get(json, JSON.stringify(kinds)) as { subject: string; body_text: string } | undefined;
    const messenger = kinds[0] === 'website_review' ? db.prepare('SELECT body_text FROM manual_sends WHERE company_key IN (SELECT value FROM json_each(?)) ORDER BY id DESC LIMIT 1').get(json) as { body_text: string } | undefined : undefined;
    return [{ at, who: 'TIDYROW' as const, label: messenger ? 'Pierwszy kontakt (Facebook)' : label, subject: messenger ? '' : row?.subject ?? '', text: messenger?.body_text ?? row?.body_text ?? '', state: 'SENT (oznaczone ręcznie)' }];
  });
  const received = listInbound(db, 10_000).filter((item) => item.company_key && keys.includes(item.company_key))
    .map((item) => ({ at: item.received_at, who: 'CLIENT' as const, label: item.summary, subject: item.subject, text: replyText(item.text) || item.text, state: item.action }));
  return [...sent, ...system.map(({ kind, ...item }) => item), ...received].sort((a, b) => a.at.localeCompare(b.at));
}

/** Co odpowiedź klienta zmienia w „następnej akcji”. null = lejek pokazuje właściwy krok sam. */
export function replyAction(base: NextAction, reply: InboundItem): NextAction | null {
  const make = (code: string, action: string, needs: boolean, why: string): NextAction => ({
    ...base, code, stage: reply.summary, action, why, effect: 'System niczego nie wysyła (outreach STOP).', blocked: null,
    priority: needs ? 'ACTION_REQUIRED' : 'WAITING', group: needs ? null : 'OCZEKIWANIE', actor: needs ? 'ty' : 'brak', requires_admin: needs,
    button: { label: 'OTWÓRZ ROZMOWĘ', section: 'communication' }, at: reply.received_at,
  });
  if (reply.classification === 'DO_NOT_CONTACT') return make('SUPPRESSED', 'SUPPRESSED — NIE KONTAKTOWAĆ', false, 'Klient poprosił o brak kontaktu.');
  if (reply.classification === 'NOT_INTERESTED') return make('NOT_INTERESTED', 'ZAMKNIĘTE — BRAK DALSZEJ AKCJI', false, 'Klient nie jest zainteresowany. Adres nie jest zablokowany.');
  if (reply.classification === 'HAS_WEBSITE_ALREADY') return make('HAS_WEBSITE', 'ZAMKNIĘTE — FIRMA MA STRONĘ', false, 'Firma ma już stronę: wychodzi z sekwencji o nowej stronie.');
  if (reply.classification === 'BOUNCE') return make('EMAIL_BOUNCED', 'ADRES NIE DZIAŁA — NIE WYSYŁAĆ', true, 'Poczta wróciła: ten adres nie dostanie już wiadomości.');
  if (reply.classification === 'WRONG_RECIPIENT' && !reply.handled) return make('WRONG_RECIPIENT', 'ZNAJDŹ WŁAŚCIWY KONTAKT', true, 'Klient wskazuje, że to nie ten odbiorca.');
  if (reply.classification === 'OUT_OF_OFFICE') return make('OUT_OF_OFFICE', 'POZA BIUREM — CZEKAMY NA POWRÓT', false, 'Automatyczna odpowiedź. Nie jest odpowiedzią klienta i nie tworzy szkicu.');
  if (reply.needs_damian) return make('REPLY_NEEDS_DAMIAN', 'PRZEJRZYJ ODPOWIEDŹ', true, reply.action);
  if (!reply.handled && reply.reply?.status === 'CONTENT_READY') return make('REPLY_READY', 'ODPOWIEDŹ GOTOWA — CZEKA NA WYSŁANIE', false, 'Odpowiedź przeszła Communication Review.');
  if (!reply.handled && reply.classification !== 'UNRELATED') return make('REPLY_ACTION', 'ODPOWIEDZ NA WIADOMOŚĆ KLIENTA', true, reply.action);
  return null;
}
