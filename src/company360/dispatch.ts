/**
 * Kolejka pierwszego kontaktu: READY_FOR_QUEUE → SENDING → SENT. Wszystkie bramki są „fail closed”:
 * nieznany stan = nie wysyłamy. Jedna wiadomość na przebieg, limit dzienny, nigdy dwa razy do tej samej firmy.
 * Dalsze kroki lejka (audyt, propozycja, odpowiedź) idą tą samą drogą i przez te same przełączniki.
 */
import type { DatabaseSync } from 'node:sqlite';
import nodemailer from 'nodemailer';
import type { Company360 } from './aggregate.js';
import type { ControlState } from './control.js';
import { funnelFacts, recordFunnel } from './funnel.js';
import { emailBounced } from './contact-route.js';
import { currentHold } from './holds.js';
import { listInbound } from './inbox.js';
import { channelOf, closedOutcome, followUpFor, recordFollowUpSent } from './lifecycle-store.js';
import { historyKeys } from './record-history.js';
import type { MessagesView } from './message-store.js';
import { emailForDelivery } from './email-layout.js';
import { currentPolicy, eligibility, isSuppressed, policyActive, recordCompliance, type Policy } from '../compliance/outreach-policy.js';
import { privacyPublished } from '../compliance/privacy-notice.js';
import type { MailAccount } from '../inbox/mailbox.js';
import { PILOT_FAIL_CLOSED_DEFAULT, pilotBlock, type PilotConfig } from './pilot.js';
import { emailEvidenceVerified } from './recipient-evidence.js';

export const SENDER_NAME = 'Oskar · Tidyrow';
export const DAILY_LIMIT = 3;

export interface OutboundMail { to: string; subject: string; html: string; text: string; attachments: Array<{ filename: string; path: string; cid: string }>; inReplyTo?: string }
export interface Mailer { send(mail: OutboundMail): Promise<{ messageId: string }>; verify(): Promise<void> }

export function smtpMailer(account: MailAccount): Mailer {
  const transport = nodemailer.createTransport({ host: account.host, port: account.port, secure: account.port === 465, requireTLS: account.port !== 465,
    auth: { user: account.user, pass: account.password }, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
  return {
    verify: async () => { await transport.verify(); },
    send: async (mail) => {
      const from = { name: SENDER_NAME, address: account.user };
      const info = await transport.sendMail({ from, replyTo: from, inReplyTo: mail.inReplyTo, references: mail.inReplyTo, to: mail.to, subject: mail.subject, html: mail.html, text: mail.text, attachments: mail.attachments,
        headers: { 'List-Unsubscribe': `<mailto:${account.user}?subject=unsubscribe>` } });
      return { messageId: info.messageId };
    },
  };
}

export interface DispatchDeps {
  db: DatabaseSync; records: Company360[]; view: (record: Company360) => MessagesView;
  state: ControlState | null; mailer: Mailer | null; policy?: Policy; now?: Date;
  /** Pilot allowlist. Brak = OFF (dotychczasowe zachowanie). Allowlista nie omija żadnej bramki. */
  pilot?: PilotConfig;
}
export type DispatchResult = { sent: string } | { sent: null; blocked: string };

/** Globalne bramki wspólne dla każdej automatycznej wiadomości. null = można. */
function closedGate(deps: DispatchDeps, now: Date): string | null {
  const { db, state, mailer } = deps;
  if (!state) return 'stan Control Center nieznany';
  if (!state.outreach) return 'outreach STOP';
  if (!state.auto_send) return 'auto-send OFF';
  if (!state.business_hours.open) return 'poza godzinami kontaktu';
  if (!policyActive(deps.policy ?? currentPolicy(db))) return 'polityka niezaakceptowana';
  if (!privacyPublished(db, now)) return 'privacy notice nieopublikowana';
  return mailer ? null : 'nadawca nieskonfigurowany';
}

interface Outgoing { ref: string; company_key: string; kind: string; to: string; subject: string; text: string; inReplyTo?: string }

/** Rezerwacja przed wysyłką: po awarii zostaje ślad i nie ma automatycznego ponowienia (lepiej nie wysłać niż wysłać dwa razy). */
async function deliver(db: DatabaseSync, mailer: Mailer, mail: Outgoing, now: Date): Promise<string | null> {
  const reserved = db.prepare(`INSERT OR IGNORE INTO outbound_messages (ref, company_key, kind, recipient, subject, body_text, status, message_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'SENDING', NULL, ?)`).run(mail.ref, mail.company_key, mail.kind, mail.to.toLowerCase(), mail.subject, mail.text, now.toISOString());
  if (!reserved.changes) return null;
  try {
    const { messageId } = await mailer.send({ to: mail.to, inReplyTo: mail.inReplyTo, ...emailForDelivery(mail) });
    db.prepare("UPDATE outbound_messages SET status = 'SENT', message_id = ? WHERE ref = ?").run(messageId, mail.ref);
    return messageId;
  } catch {
    db.prepare("UPDATE outbound_messages SET status = 'FAILED' WHERE ref = ?").run(mail.ref);
    return null;
  }
}

export async function dispatchFirstContact(deps: DispatchDeps): Promise<DispatchResult> {
  const { db } = deps;
  const now = deps.now ?? new Date();
  const no = (blocked: string): DispatchResult => ({ sent: null, blocked });
  const gate = closedGate(deps, now);
  if (gate) return no(gate);
  const policy = deps.policy ?? currentPolicy(db);
  const mailer = deps.mailer!;
  const today = (db.prepare('SELECT count(*) AS n FROM first_contact_sends WHERE created_at >= ?').get(now.toISOString().slice(0, 10)) as { n: number }).n;
  if (today >= DAILY_LIMIT) return no('limit dzienny');
  const pilot = deps.pilot ?? PILOT_FAIL_CLOSED_DEFAULT;
  if (pilot.mode === 'FAIL_CLOSED') return no(`PILOT_FAIL_CLOSED: ${pilot.reason}`);
  const taken = db.prepare('SELECT 1 FROM first_contact_sends WHERE company_key = ? LIMIT 1');
  let firstBlocked: string | null = null;

  for (const record of deps.records) {
    if (record.opportunity?.waiting || record.next_action.code !== 'MESSAGE_READY' || taken.get(record.key)) continue;
    const blockedByPilot = pilotBlock(db, record, pilot, 'FIRST_CONTACT');
    if (blockedByPilot) { firstBlocked ??= blockedByPilot; continue; }
    if (funnelFacts(db, record.key, record.ids).first_sent) continue;
    // Zamknięta sprawa (np. „nie zainteresowany”) nie dostaje żadnej nowej wiadomości, także pierwszego kontaktu.
    if (closedOutcome(db, record)) continue;
    // Usunięta firma albo aktywna blokada LINKARO nie dostają pierwszego kontaktu (także gdy stan kolejki jest stary).
    if (record.removed || currentHold(db, record.key, record.ids, now)) continue;
    const view = deps.view(record);
    const message = view.messages.find((item) => (item.kind === 'website_review' || item.kind === 'website_build') && item.window?.state === 'READY_FOR_QUEUE');
    const to = record.contact.email;
    if (!message || !to) continue;
    // Adres, który się zwrócił, nie dostaje kolejnej próby. Wiadomość bez strony idzie tylko przy kanale EMAIL PRIMARY.
    if (emailBounced(db, record)) continue;
    if (message.kind === 'website_build' && channelOf(db, record) !== 'EMAIL_PRIMARY') continue;
    const check = eligibility(db, record, policy, now);
    if (check.result !== 'ELIGIBLE_UNDER_POLICY' || check.channel !== 'email') continue;
    // Świeży odczyt tuż przed wysyłką: adres odbiorcy musi mieć własny dowód VERIFIED, niezależnie od stanu kolejki.
    if (!emailEvidenceVerified(db, record, to)) { firstBlocked ??= 'adres odbiorcy bez potwierdzonego dowodu'; continue; }
    db.prepare("INSERT INTO first_contact_sends (company_key, kind, status, message_id, created_at) VALUES (?, ?, 'SENDING', NULL, ?)").run(record.key, message.kind, now.toISOString());
    const messageId = await deliver(db, mailer, { ref: `first:${record.key}`, company_key: record.key, kind: message.kind, to, subject: message.subject, text: message.text }, now);
    db.prepare('UPDATE first_contact_sends SET status = ?, message_id = ? WHERE company_key = ?').run(messageId ? 'SENT' : 'FAILED', messageId, record.key);
    if (!messageId) return no('błąd wysyłki (bez automatycznego ponowienia)');
    recordFunnel(db, record.key, record.ids, 'FIRST_CONTACT_SENT', 'system', now, { first: true, audit: false, website: Boolean(record.contact.website) });
    recordCompliance(db, record.key, check, now);
    return { sent: record.key };
  }
  return no(firstBlocked ?? 'nic nie czeka w kolejce');
}

/**
 * Automatyczne kroki po pierwszym kontakcie: audyt (po oknie 24 h), propozycja (tylko po kliknięciu Oskara, bo zawiera cenę)
 * i krótki follow-up po 7 dniach (tylko przy FOLLOW_UP_READY_FOR_QUEUE). Odpowiedzi klientów nie wysyłamy automatycznie.
 * Jedna wiadomość na przebieg; wszystkie bramki (automatyka, AUTO-SEND, OUTREACH) działają przed każdą wysyłką.
 */
export async function dispatchFollowUp(deps: DispatchDeps): Promise<DispatchResult> {
  const { db } = deps;
  const now = deps.now ?? new Date();
  const no = (blocked: string): DispatchResult => ({ sent: null, blocked });
  const gate = closedGate(deps, now);
  if (gate) return no(gate);
  const pilot = deps.pilot ?? PILOT_FAIL_CLOSED_DEFAULT;
  if (pilot.mode === 'FAIL_CLOSED') return no(`PILOT_FAIL_CLOSED: ${pilot.reason}`);
  const mailer = deps.mailer!;
  const done = db.prepare('SELECT 1 FROM outbound_messages WHERE ref = ?');
  const usable = (record: Company360) => !record.removed && !isSuppressed(db, record, now) && !currentHold(db, record.key, record.ids, now) && !emailBounced(db, record) && !closedOutcome(db, record);

  for (const record of deps.records) {
    const to = record.contact.email;
    const facts = funnelFacts(db, record.key, record.ids);
    const kind = facts.proposal_requested ? 'proposal' : facts.audit_requested && !facts.audit_sent ? 'audit_report' : null;
    if (!to || !kind || done.get(`${kind}:${record.key}`) || !usable(record) || pilotBlock(db, record, pilot, 'FOLLOW_UP') || !emailEvidenceVerified(db, record, to)) continue;
    const message = deps.view(record).messages.find((item) => item.kind === kind);
    if (!message) continue;
    if (kind === 'audit_report' && message.window?.state !== 'READY_FOR_QUEUE') continue;
    if (kind === 'proposal') {
      // Zgoda musi dotyczyć aktualnego odbiorcy i zostać dana po prośbie klienta.
      const agreed = db.prepare("SELECT recipient FROM message_approvals WHERE company_key IN (SELECT value FROM json_each(?)) AND kind = 'proposal' AND decision = 'APPROVED' AND decided_at >= ? ORDER BY id DESC LIMIT 1")
        .get(JSON.stringify(historyKeys(record.key, record.ids)), facts.proposal_requested) as { recipient: string | null } | undefined;
      if (message.status !== 'APPROVED' || agreed?.recipient !== to) continue;
    }
    if (!(await deliver(db, mailer, { ref: `${kind}:${record.key}`, company_key: record.key, kind, to, subject: message.subject, text: message.text }, now))) return no('błąd wysyłki (bez automatycznego ponowienia)');
    if (kind === 'audit_report') recordFunnel(db, record.key, record.ids, 'AUDIT_SENT', 'system', now, { first: true, audit: true, website: true });
    return { sent: record.key };
  }

  // Follow-up: świeży odczyt skrzynki i stanu tuż przed wysyłką. Sam upływ 7 dni nie wystarcza; odpowiedź zawsze go anuluje.
  const inboxNow = listInbound(db, 10_000);
  for (const record of deps.records) {
    if (!record.contact.email || !usable(record) || done.get(`follow_up:${record.key}`) || pilotBlock(db, record, pilot, 'FOLLOW_UP') || !emailEvidenceVerified(db, record, record.contact.email)) continue;
    const view = followUpFor(db, record, now, inboxNow);
    if (view.decision.state !== 'FOLLOW_UP_READY_FOR_QUEUE' || view.draft?.status !== 'CONTENT_READY') continue;
    if (!(await deliver(db, mailer, { ref: `follow_up:${record.key}`, company_key: record.key, kind: 'follow_up', to: record.contact.email, subject: view.draft.subject, text: view.draft.text }, now))) return no('błąd wysyłki (bez automatycznego ponowienia)');
    recordFollowUpSent(db, record.key, now);
    return { sent: record.key };
  }

  // Odpowiedzi na wiadomości klienta NIE są wysyłane automatycznie: CONTENT_READY zostaje do ręcznego zatwierdzenia i wysyłki przez człowieka.
  return no('nic nie czeka w kolejce');
}
