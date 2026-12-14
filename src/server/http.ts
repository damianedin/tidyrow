import { mayAutomate } from '../company360/control.js';
import { dispatchFirstContact, dispatchFollowUp, smtpMailer } from '../company360/dispatch.js';
import { pilotFromEnv } from '../company360/pilot.js';
import { lifecycleConversation } from '../company360/lifecycle-store.js';
import { companiesHouse, classifyPending, type Registry } from '../compliance/subscriber-resolver.js';
import { mailboxReview, markMailboxReviewed } from '../retention/mailbox.js';
import { saveVerifications, subjectOf, verifyContact, verifyPending, type Dns, type SiteFetcher } from '../company360/contact-verification.js';
import { imapMailbox, mailState, pollMailbox, setMailState } from '../inbox/mailbox.js';
import { PoliteFetcher } from '../net/fetcher.js';
import { mailAccounts, registryKey, type MailAccounts } from '../company360/mail-config.js';
import { damianReview, ReviewWindowError } from '../company360/review-window.js';
import { currentPolicy, eligibility, policyDocument, PolicyError, readiness as complianceReadiness, recordApproval, recordOwnerAcceptance, policyActive, recordCompliance, recordSubscriber, withdrawApproval } from '../compliance/outreach-policy.js';
import { checkPrivacyNotice, privacyPublished } from '../compliance/privacy-notice.js';
import { hasSecret, integrations, metaTokenFile, testMeta, type ConnectionTest } from '../company360/integrations.js';
import { qualification } from '../company360/qualification.js';
import type { Company360Report } from '../company360/aggregate.js';
import { readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { SyncSummary } from '../linkaro/sync.js';
import { BatchManager } from './jobs.js';
import { priceLatestAudits } from '../pricing/proposals.js';
import { enqueueFirm } from '../db/repo.js';
import { decisionCard, stateOf, type LinkaroOutreach } from '../company360/outreach.js';
import { beforeAfter, FACT_AREAS } from '../company360/before-after.js';
import { renderEmailHtml, type MessageConfig, type MessageKind } from '../company360/messages.js';
import { applyMessageAction, messagesFor, MessageActionError } from '../company360/message-store.js';
import { AdminSessions } from './admin-session.js';
import { contractSubject, legalEntity, applyContractAction, CONTRACT_ACTIONS, ContractActionError, contractFacts, contractView, legalReview, sowVersions, type ContractAction } from '../contracts/contract-store.js';
import { ACCESS_STATUSES, ONBOARDING_ITEMS } from '../contracts/onboarding.js';
import { libraryFile, libraryList } from '../contracts/library.js';
import { NON_STANDARD_REASONS, type NonStandardReason } from '../contracts/contract.js';
import { LegalError, legalOverview, recordLegal, type LegalAction } from '../contracts/legal.js';
import { CONTRACT_TEMPLATE, templateName } from '../contracts/template.js';
import { anchorsOf, CompanyEditError, EDITABLE_FIELDS, saveCompanyEdits, VERIFIABLE_FIELDS } from '../company360/company-edits.js';
import { currentValues } from '../company360/aggregate.js';
import { linkaroEditPayload, linkaroTarget, TO_LINKARO, type LinkaroCompanyWriter } from '../company360/linkaro-sync.js';
const companyDataBody = z.object({
  by: z.string().trim().min(2).max(80).optional(),
  changes: z.object(Object.fromEntries(EDITABLE_FIELDS.map((field) => [field, z.string().max(300).nullable().optional()]))).strict().optional(),
  evidence: z.string().max(300).nullable().optional(),
  field: z.enum(VERIFIABLE_FIELDS).optional(),
});
import type { Company360 } from '../company360/aggregate.js';
import { decisionItems } from '../company360/decisions.js';
import { hasConversation, recordHold, recordRemoval } from '../company360/holds.js';
import type { LinkaroControl } from '../company360/control.js';
import { FUNNEL_EVENTS, FunnelError, funnelFacts, recordFunnel } from '../company360/funnel.js';
import { plainText, renderTidyrowEmail } from '../company360/email-layout.js';
import { CAPACITY_MODES, capacityHistory, capacitySummary, currentCapacity, setCapacity } from '../company360/capacity.js';
import { CLASSIFICATIONS, InboxError, ingestInbound, listInbound, resolveInbound } from '../company360/inbox.js';

const inboundSchema = z.object({
  message_id: z.string().trim().min(3).max(400), in_reply_to: z.string().max(400).nullish(), references: z.array(z.string().max(400)).max(50).optional(),
  from: z.string().trim().min(3).max(320), from_name: z.string().max(200).nullish(), subject: z.string().max(500), text: z.string().max(60_000),
  received_at: z.string().datetime(), brand: z.enum(['TIDYROW', 'LINKARO']), auto_submitted: z.boolean().optional(), bulk: z.boolean().optional(),
  attachments: z.array(z.object({ name: z.string().max(300), type: z.string().max(120), size: z.number().int().nonnegative() })).max(30).optional(),
});
import { messageQueue } from '../company360/message-queue.js';
import { addIntentSignal, decideIntent, INTENT_SOURCES, IntentDecisionError, listIntentSignals, SOCIAL_SOURCES, type IntentSignal } from '../company360/intent.js';
import { addWatchSources, listWatchSources, matchCompanyByUrl, updateWatchSource, WATCH_STATUSES, WATCH_TYPES } from '../company360/intent-watch.js';
import { alertHighIntent, type AlertTransport } from '../company360/intent-alert.js';
import { isPushEndpoint, type WebPush } from '../company360/push.js';
import QRCode from 'qrcode';
import { PairedDevices, remoteAllowed } from './devices.js';
import { filterOptions, getAudit, getFirm, listAudits, listFirms, queueStatus, summary } from './queries.js';
import { introducesPolish, NOT_ENGLISH_MESSAGE } from '../i18n/locales.js';
import { recentHandoffs } from '../growth/handoff-log.js';

export interface AppDeps {
  /** Cookie sesji administratora z flagą Secure (obowiązkowe przy publicznym HTTPS). Domyślnie false: panel lokalny na http://127.0.0.1. */
  adminCookieSecure?: boolean;
  /** Dodatkowy adres (https) do dostępu z telefonu; brak = tylko ten komputer. */
  publicOrigin?: string | null;
  /** Kanał alertów HIGH INTENT do właściciela; brak = alerty wyłączone. */
  alertTransport?: AlertTransport | null;
  /** Powiadomienia przeglądarki; brak = wyłączone. */
  push?: WebPush | null;
  /** Skrzynka hello@ i rejestr spółek; domyślnie z plików sekretów (w testach podstawiane). */
  mail?: () => MailAccounts | null;
  registry?: () => Registry | null;
  /** Pobieranie stron i DNS dla weryfikacji kontaktów (w testach podstawiane). */
  siteFetcher?: SiteFetcher;
  dns?: Dns;
  db: DatabaseSync;
  batches: BatchManager;
  /** Synchronizacja z LINKARO; null, gdy dane logowania nie są skonfigurowane. */
  sync: (() => Promise<SyncSummary>) | null;
  /** Token Bearer dla endpointów zmieniających stan (n8n). Brak tokenu = te endpointy są wyłączone (503). */
  apiToken: string | null;
  /** Automat po HUMAN_APPROVAL (Bearer); null = brak danych LINKARO. Nigdy nie kontaktuje firm. */
  growthHandoff?: (() => Promise<unknown>) | null;
  /** Ostatni pakiet przeglądu (READY_FOR_HUMAN_REVIEW) zapisany przez automat. */
  reviewFile?: string;
  /** Dziennik przebiegów handoff (JSONL). */
  handoffLog?: string;
  /** Company 360: profil łączony LINKARO + Tidyrow (tylko odczyt); null = brak danych logowania LINKARO. */
  company360?: (() => Promise<Company360Report>) | null;
  /** Decyzja człowieka o leadzie (LINKARO /api/growth/leads/:id/decision); null = brak danych LINKARO. Nigdy nie kontaktuje firm. */
  leadDecision?: ((leadId: number, approve: boolean, decidedBy: string) => Promise<unknown>) | null;
  /** Statusy i decyzje o pierwszym kontakcie (LINKARO); niczego nie wysyła. */
  outreach?: LinkaroOutreach | null;
  control?: LinkaroControl | null;
  /** Zapis ręcznych poprawek danych firmy do LINKARO (źródło prawdy). */
  companyWriter?: LinkaroCompanyWriter | null;
  /** Stan automatu po HUMAN_APPROVAL (tylko do wyświetlenia): interwał w minutach, 0 = wyłączony. */
  automation?: { intervalMin: number; state?: { running: boolean; started_at: string | null; next_at: string | null } };
  /** Client Communication: konfiguracja szkiców (link Claim, podpis). Szkice nigdy nie są wysyłane. */
  messageConfig?: MessageConfig;
  webDir: string;
  port: number;
}

const HTML_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-src 'self'; frame-ancestors 'none'";

const STATIC: Record<string, { file: string; type: string }> = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'text/javascript; charset=utf-8' },
  '/app.css': { file: 'app.css', type: 'text/css; charset=utf-8' },
  '/favicon.svg': { file: 'favicon.svg', type: 'image/svg+xml' },
  '/company360': { file: 'company360.html', type: 'text/html; charset=utf-8' },
  '/company360.js': { file: 'company360.js', type: 'text/javascript; charset=utf-8' },
  '/company360.css': { file: 'company360.css', type: 'text/css; charset=utf-8' },
  '/admin/login': { file: 'admin-login.html', type: 'text/html; charset=utf-8' },
  '/admin-login.js': { file: 'admin-login.js', type: 'text/javascript; charset=utf-8' },
  '/sw.js': { file: 'sw.js', type: 'text/javascript; charset=utf-8' },
  '/intent': { file: 'intent.html', type: 'text/html; charset=utf-8' },
  '/intent.js': { file: 'intent.js', type: 'text/javascript; charset=utf-8' },
  '/intent-card.js': { file: 'intent-card.js', type: 'text/javascript; charset=utf-8' },
};

const complianceBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), reviewer: z.string().max(120), role: z.string().max(120), reviewed_at: z.string().max(10), reference: z.string().max(200), document_hash: z.string().max(64), includes_linkaro: z.boolean(), by: z.string().trim().min(2).max(80), confirm: z.literal(true) }),
  z.object({ action: z.literal('owner_accept'), name: z.string().max(120), document_hash: z.string().max(64), includes_linkaro: z.boolean(), read: z.literal(true), not_legal_review: z.literal(true), responsibility: z.literal(true), by: z.string().trim().min(2).max(80), confirm: z.literal(true) }),
  z.object({ action: z.literal('withdraw'), by: z.string().trim().min(2).max(80), confirm: z.literal(true) }),
]);
const POLICY_BLOCKER = { code: 'tidyrow_policy', label: 'Outreach Policy v1 czeka na Twoją akceptację' };
const outreachBody = z.object({ action: z.enum(['approve', 'defer', 'revoke', 'do_not_contact']), content_hash: z.string().regex(/^[0-9a-f]{64}$/).optional(), confirm: z.literal(true) });
const reviewBody = z.object({ message_type: z.enum(['invitation', 'followup']), result: z.enum(['PASS', 'NEEDS_REVISION']), content_hash: z.string().regex(/^[0-9a-f]{64}$/), confirm: z.literal(true) });
const company360Query = z.object({
  q: z.string().trim().max(100).optional(),
  flag: z.enum(['HUMAN_APPROVAL_PENDING', 'WEBSITE_NOT_FOUND', 'FACEBOOK_ONLY', 'WEAK_WEBSITE', 'HIGH_LEAD_SCORE', 'AUDIT_COMPLETED', 'OFFER_READY', 'PRICE_DRAFT_NO_APPROVAL', 'CONFLICT', 'AUDIT_NEEDS_ATTENTION', 'AWAITING_HANDOFF', 'AUDIT_IN_PROGRESS', 'REAUDIT_DUE']).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
const grade = z.enum(['A', 'B', 'C', 'D', 'E', 'F', 'none']);
const status = z.enum(['ok', 'partial', 'blocked_robots', 'unsafe', 'unreachable', 'error']);
const firmsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  grade: grade.optional(),
  status: status.optional(),
  city: z.string().trim().max(100).optional(),
  sector: z.string().regex(/^[A-U]$/).optional(),
  review: z.enum(['1', 'suggested']).optional(),
  source: z.enum(['linkaro', 'local_verified']).optional(),
  sort: z.enum(['score_asc', 'score_desc', 'name', 'date_desc']).default('score_asc'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  include_missing: z.enum(['0', '1']).optional(),
});
const auditsQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: status.optional(),
  grade: z.enum(['A', 'B', 'C', 'D', 'E', 'F']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
const decisionBody = z.object({
  approve: z.boolean(),
  reason: z.string().trim().min(3).max(300).optional(),
  // Decyzję podejmuje wyłącznie człowiek: LINKARO odrzuca też nazwy systemowe (system, n8n, cron…).
  decided_by: z.string().trim().min(2).max(60).regex(/^[\p{L}][\p{L} .'-]*$/u),
});
/** Priorytet ręcznego audytu z Company 360: przed automatem (handoff używa 100). */
export const MANUAL_AUDIT_PRIORITY = 1000;

const MESSAGE_KINDS = ['claim_profile', 'website_review', 'website_build', 'audit_report', 'proposal', 'before_after'] as const;
const messageBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('edit'), subject: z.string().trim().min(3).max(200), text: z.string().trim().min(20).max(8000) }),
  z.object({ action: z.enum(['approve', 'reject']), decided_by: decisionBody.shape.decided_by }),
  z.object({ action: z.enum(['request_review', 'release']), decided_by: decisionBody.shape.decided_by }),
]);
/** Podgląd HTML wiadomości: style inline (klient poczty), zero skryptów, osadzanie tylko w Company 360. */
const EMAIL_PREVIEW_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-same-origin";

const intentBody = z.object({
  source: z.enum(INTENT_SOURCES),
  url: z.string().trim().url().regex(/^https:\/\//).max(500).nullish(),
  text: z.string().trim().min(10).max(4000),
  location: z.string().trim().max(80).nullish(),
  observed_at: z.string().datetime().nullish(),
  company_key: z.string().trim().max(300).nullish(),
  created_by: decisionBody.shape.decided_by,
  source_url: z.string().trim().url().regex(/^https:\/\//).max(500).nullish(),
  business_name: z.string().trim().max(120).nullish(),
  business_url: z.string().trim().url().regex(/^https?:\/\//).max(500).nullish(),
  author_public: z.string().trim().max(120).nullish(),
});
const watchAddBody = z.object({ urls: z.array(z.string().trim().min(8).max(500)).min(1).max(100), label: z.string().trim().max(120).nullish(), added_by: decisionBody.shape.decided_by });
const watchUpdateBody = z.object({ enabled: z.boolean().optional(), manual_note: z.string().trim().max(500).nullish(), label: z.string().trim().max(120).nullish(), status: z.enum(WATCH_STATUSES).optional(), source_type: z.enum(WATCH_TYPES).optional(), checked: z.boolean().optional(), remove: z.boolean().optional() });
const contractBody = z.object({
  by: z.string().trim().min(2).max(80), note: z.string().trim().max(200).optional(),
  areas: z.array(z.string().max(20)).max(8).optional(), optional_areas: z.array(z.string().max(20)).max(8).optional(),
  price_gbp: z.number().int().min(1).max(100000).optional(), payment_terms: z.string().trim().max(300).optional(),
  weeks: z.number().int().min(1).max(52).optional(), client_confirmation: z.string().trim().max(200).optional(),
  agreed_at: z.string().datetime().optional(), accepted_at: z.string().datetime().optional(), notes: z.string().trim().max(500).optional(),
  non_standard: z.array(z.enum(Object.keys(NON_STANDARD_REASONS) as [NonStandardReason, ...NonStandardReason[]])).max(7).optional(),
  document: z.enum(['contract', 'commitment']).optional(), version: z.string().max(16).optional(), solicitor: z.string().trim().max(120).optional(),
  review_date: z.string().max(10).optional(), result: z.enum(['APPROVED', 'CHANGES_REQUIRED']).optional(),
  summary: z.string().trim().max(500).optional(),
  add_items: z.array(z.object({ label: z.string().trim().min(3).max(120), deliverable: z.string().trim().min(5).max(400), criteria: z.string().trim().max(300).optional(), price_gbp: z.number().int().min(0).max(100000).optional() })).max(10).optional(),
  remove_items: z.array(z.string().max(40)).max(20).optional(),
  price_delta_gbp: z.number().int().min(-100000).max(100000).optional(), weeks_delta: z.number().int().min(-52).max(52).optional(),
  request_id: z.number().int().positive().optional(), approve: z.boolean().optional(),
  item: z.enum(ONBOARDING_ITEMS).optional(), status: z.enum(ACCESS_STATUSES).optional(),
});
const workChange = z.object({ element: z.string().trim().min(3).max(200), facts: z.array(z.enum(Object.keys(FACT_AREAS) as [string, ...string[]])).max(10).default([]) });
const workBody = z.object({ summary: z.string().trim().min(5).max(500), decided_by: decisionBody.shape.decided_by, completed_at: z.string().datetime().nullish(), changes: z.array(workChange).max(20).default([]) });
const pushBody = z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }) });
const intentDecisionBody = z.object({
  action: z.enum(['approve', 'reject', 'defer', 'edit', 'posted_manually', 'response_received']).optional(), approve: z.boolean().optional(),
  decided_by: decisionBody.shape.decided_by, response: z.string().trim().min(10).max(600).nullish(), content_hash: z.string().regex(/^[0-9a-f]{64}$/).nullish(),
}).refine((body) => body.action !== undefined || body.approve !== undefined);

const runBody = z.object({
  limit: z.number().int().min(1).max(500).default(25),
  concurrency: z.number().int().min(1).max(8).default(4),
});

function send(res: ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = JSON.stringify(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  });
  res.end(text);
}

const error = (res: ServerResponse, code: number, errorCode: string, message: string): void => send(res, code, { error: { code: errorCode, message } });

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readJson(req: IncomingMessage, maxBytes = 10_000): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > maxBytes) throw new Error('body too large');
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text === '' ? {} : JSON.parse(text);
}

/**
 * Serwer HTTP: dashboard (pliki statyczne), API tylko do odczytu dla dashboardu oraz endpointy dla n8n.
 * Nasłuchuje wyłącznie na 127.0.0.1 (patrz `listen`). Nagłówek Host jest sprawdzany (ochrona przed DNS rebinding).
 * Endpointy zmieniające stan (POST) wymagają tokenu Bearer; odczyt dashboardu nie wymaga tokenu, bo działa tylko lokalnie.
 */
export function createAppServer(deps: AppDeps): Server {
  // Dostęp spoza tego komputera (telefon przez prywatną sieć) jest domyślnie wyłączony; włącza go tylko C360_PUBLIC_ORIGIN.
  const publicUrl = deps.publicOrigin ? new URL(deps.publicOrigin) : null;
  const allowedHosts = new Set([`127.0.0.1:${deps.port}`, `localhost:${deps.port}`, `host.docker.internal:${deps.port}`, ...(publicUrl ? [publicUrl.host] : [])]);
  const PROXY_HEADERS = ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'tailscale-user-login'];
  const isRemote = (req: IncomingMessage): boolean => PROXY_HEADERS.some((name) => req.headers[name] !== undefined) || (publicUrl !== null && String(req.headers.host ?? '').toLowerCase() === publicUrl.host);
  let syncing = false;
  // Profil łączony jest liczony na żądanie i trzymany 60 s (bez kopiowania danych między bazami).
  let cached: { at: number; report: Promise<Company360Report> } | null = null;
  const company360Cached = (): Promise<Company360Report> => {
    if (!cached || Date.now() - cached.at > 60_000) {
      const report = deps.company360!();
      cached = { at: Date.now(), report };
      report.catch(() => { cached = null; });
    }
    return cached.report;
  };

  const firmIdFor = (record: Company360): string | undefined => record.audit?.firm_id ?? record.ids.tidyrow_firm_ids.find((id) => deps.db.prepare('SELECT 1 FROM firms WHERE firm_id = ?').get(id));
  const messageConfig: MessageConfig = deps.messageConfig ?? { claimUrl: null, senderName: 'Tidyrow' };
  const messagesView = (record: Company360) => {
    const firmId = firmIdFor(record);
    return messagesFor(deps.db, record, firmId ? beforeAfter(deps.db, firmId) : null, messageConfig);
  };

  const devices = new PairedDevices(deps.db);
  // Adres telefonu dopisuje `tailscale serve` (nadpisuje nagłówek klienta), więc można go wiązać z parowaniem.
  const requestOrigin = (req: IncomingMessage) => {
    const forwarded = req.headers['x-forwarded-for'];
    return { remote: isRemote(req), peer: typeof forwarded === 'string' && /^[0-9a-fA-F.:]{7,45}$/.test(forwarded) ? forwarded : null };
  };
  const admin = new AdminSessions(new Set([`http://127.0.0.1:${deps.port}`, `http://localhost:${deps.port}`, ...(publicUrl ? [publicUrl.origin] : [])]), devices, requestOrigin, Date.now, deps.adminCookieSecure ?? false, deps.db);
  const bearer = (req: IncomingMessage): boolean => {
    if (!deps.apiToken) return false;
    const header = req.headers.authorization ?? '';
    return header.startsWith('Bearer ') && safeEqual(header.slice(7), deps.apiToken);
  };
  // Skrypty/integracje: token Bearer (bez zmian). Panel: sesja administratora – zapis wymaga też CSRF i Origin tego serwera.
  // Bez skonfigurowanego tokenu API działania ręczne pozostają wyłączone (jak wcześniej).
  let metaTest: ConnectionTest | null = null;
  const authorized = (req: IncomingMessage): boolean => {
    if (!deps.apiToken) return false;
    if (bearer(req)) return true;
    return req.method === 'GET' ? admin.authenticated(req) : admin.authorizesWrite(req);
  };

  // Firma i kontakt tylko dla jawnie powiązanych sygnałów (nigdy po nazwie).
  const intentCompanies = async (items: Array<Pick<IntentSignal, 'company_key'>>): Promise<Map<string, { name: string; email: string | null; phone: string | null; website: string | null }>> => {
    const keys = new Set(items.flatMap((item) => (item.company_key ? [item.company_key] : [])));
    if (!keys.size || !deps.company360) return new Map();
    const records = await company360Cached().then((data) => data.records, () => []);
    return new Map(records.filter((record) => keys.has(record.key)).map((record) => [record.key, { name: record.name.trading || record.name.legal || record.key, email: record.contact.email, phone: record.contact.phone, website: record.contact.website }]));
  };

  const mailConfig = deps.mail ?? (() => mailAccounts());
  const registry = deps.registry ?? (() => { const key = registryKey(); return key ? companiesHouse(key) : null; });
  const siteFetcher = (deps.siteFetcher ?? new PoliteFetcher({ minIntervalMs: 1_000 })) as PoliteFetcher;
  let ticking = false;
  const mailReadiness = () => {
    const last = mailState(deps.db, 'last_ok');
    return { configured: Boolean(mailConfig()), sender_ok: Boolean(mailState(deps.db, 'smtp_ok')), inbox_ok: Boolean(last && Date.now() - Date.parse(last) < 30 * 60_000) };
  };
  /** Bramki po stronie Tidyrow; każda znika sama, gdy warunek jest spełniony. */
  const tidyrowBlockers = () => {
    const mail = mailReadiness();
    return [
      ...(policyActive(currentPolicy(deps.db)) ? [] : [POLICY_BLOCKER]),
      ...(privacyPublished(deps.db) ? [] : [{ code: 'tidyrow_privacy', label: 'Privacy notice nie jest opublikowana na tidyrow.co.uk/privacy/' }]),
      ...(mail.configured && mail.sender_ok ? [] : [{ code: 'tidyrow_sender', label: 'Brak działającej skrzynki nadawcy hello@tidyrow.co.uk' }]),
      ...(mail.inbox_ok ? [] : [{ code: 'tidyrow_inbox', label: 'Client Inbox nie czyta jeszcze odpowiedzi (rezygnacji)' }]),
    ];
  };
  // „compliance_review_required” w LINKARO to ta sama sprawa co polityka: pokazujemy ją raz.
  const allBlockers = (linkaro: Array<{ code: string; label: string }>) => {
    const own = tidyrowBlockers();
    return [...own, ...linkaro.filter((blocker) => !(blocker.code === 'compliance_review_required' && own.includes(POLICY_BLOCKER)))];
  };
  const syncCompliance = async (policy: ReturnType<typeof currentPolicy>): Promise<boolean> => {
    if (!deps.control) return false;
    // LINKARO trzyma przełącznik kontaktu, więc dostaje zapis o akceptacji; własne wysyłki LINKARO tylko, gdy wyraźnie objęte.
    const approval = policyActive(policy) ? policy.approval : null;
    const linkaro = Boolean(approval?.includes_linkaro || policy.owner?.includes_linkaro);
    const wanted = approval ? { reviewer: approval.reviewer, reviewed_at: approval.reviewed_at, linkaro,
      policy_ref: `${policy.version} · ${approval.kind === 'OWNER' ? 'OWNER' : 'EXTERNAL'} · ${approval.reference} · ${policy.document_hash.slice(0, 12)}` } : null;
    try {
      const current = await deps.control.complianceRecord() as { policy_ref?: string; linkaro?: unknown } | null;
      if ((current?.policy_ref ?? null) === (wanted?.policy_ref ?? null) && (!wanted || current?.linkaro === wanted.linkaro)) return true;
      if ((await deps.control.compliance(wanted)).status !== 200) return false;
      // Bezpiecznik: gdyby LINKARO nie zapisało ograniczenia, wycofujemy zapis, zamiast otworzyć jego wysyłki.
      if (wanted && !wanted.linkaro && (await deps.control.complianceRecord() as { linkaro?: unknown } | null)?.linkaro !== false) {
        await deps.control.compliance(null);
        return false;
      }
      return true;
    } catch { return false; }
  };
  const automationTick = async () => {
    await checkPrivacyNotice(deps.db);
    const records = deps.company360 ? (await company360Cached()).records : [];
    // Analiza w tle (tożsamość firmy, typ odbiorcy, weryfikacja kontaktu) to odczyt przygotowujący zgodność.
    // Działa też przy AUTO-SEND OFF / OUTREACH STOP; nie wysyła i nie zmienia stanu wysyłki.
    // Wysyłka i inne działania zewnętrzne nadal wymagają mayAutomate (kolejka, dispatch).
    const key = registry();
    const classified = key ? await classifyPending(deps.db, records, siteFetcher, key, 20) : null;
    const verified = await verifyPending(deps.db, records, siteFetcher, 15, key);
    // WSTRZYMAJ (Automatyka) zatrzymuje wysyłkę i kolejkę; skrzynkę czytamy zawsze, bo tam przychodzą rezygnacje.
    const automating = deps.control ? await mayAutomate(deps.control) : false;
    if (verified?.checked) cached = null;
    const accounts = mailConfig();
    let received: number | null = null;
    if (accounts && records.length) {
      received = await pollMailbox(deps.db, imapMailbox(accounts.imap), async (input) => {
        const result = ingestInbound(deps.db, records, input, new Date());
        if (!result.duplicate && result.needs_damian && deps.push) await deps.push.notify({ id: null, title: 'Tidyrow — odpowiedź klienta', need: result.classification.replaceAll('_', ' ') }).catch(() => 0);
      }).catch(() => null);
      if (received) cached = null;
    }
    await syncCompliance(currentPolicy(deps.db));
    const state = deps.control ? await deps.control.state().catch(() => null) : null;
    const send = { db: deps.db, records: records.length ? (await company360Cached()).records : [], view: messagesView, state, mailer: accounts && mailReadiness().inbox_ok ? smtpMailer(accounts.smtp) : null, pilot: pilotFromEnv(process.env) };
    // Najpierw klient, który już czeka; dopiero potem nowy kontakt. Jedna wiadomość na przebieg.
    let dispatch = !automating ? { sent: null, blocked: 'automatyka wstrzymana' } : await dispatchFollowUp(send);
    if (automating && !dispatch.sent) dispatch = await dispatchFirstContact(send);
    if (dispatch.sent) cached = null;
    return { classified, received, dispatch };
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!allowedHosts.has(String(req.headers.host ?? '').toLowerCase())) return error(res, 421, 'BAD_HOST', 'Host not allowed');
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${deps.port}`);
    const path = url.pathname;
    const method = req.method ?? 'GET';

    if (method === 'GET' && path === '/health') return send(res, 200, { status: 'ok' });
    // Spoza tego komputera: zamknięta lista ścieżek (tylko moduł Intencji), dane wyłącznie dla sparowanego telefonu.
    // Cookie sesji jest przypisane do hosta: panel na tym komputerze ma jeden adres (127.0.0.1), ten sam co skrót logowania.
    if (!isRemote(req) && method === 'GET' && ['/', '/company360', '/intent'].includes(path) && String(req.headers.host ?? '').toLowerCase() === `localhost:${deps.port}`) {
      res.writeHead(302, { Location: `http://127.0.0.1:${deps.port}${path}`, 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    if (isRemote(req)) {
      if (method === 'GET' && (path === '/' || path === '/company360')) { res.writeHead(302, { Location: '/intent', 'Cache-Control': 'no-store' }); res.end(); return; }
      if (!remoteAllowed(method, path)) return error(res, 403, 'INTENT_ONLY', 'Spoza komputera dostępny jest tylko moduł Intencji');
      if (path.startsWith('/api/') && path !== '/api/admin/session' && !admin.authenticated(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
    }

    // Sesja administratora Company 360. Kod jednorazowy wydaje tylko proces z tokenem API (CLI `admin-link`); token nie trafia do przeglądarki.
    if (path.startsWith('/api/admin/')) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'Admin actions are not configured');
      if (method === 'POST' && path === '/api/admin/login-code') {
        if (!bearer(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
        // `pair` = kod parowania telefonu (to samo, co koduje QR); ścieżka tylko lokalna i tylko z tokenem API.
        const wanted = await readJson(req, 200).catch(() => null);
        return send(res, 201, admin.issueLoginCode((wanted as { purpose?: unknown } | null)?.purpose === 'pair' ? 'pair' : 'admin'));
      }
      if (method === 'POST' && path === '/api/admin/session') {
        if (!admin.sameOrigin(req)) return error(res, 403, 'BAD_ORIGIN', 'Origin not allowed');
        let body: unknown;
        try { body = await readJson(req, 1_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
        const code = typeof (body as { code?: unknown })?.code === 'string' ? (body as { code: string }).code : '';
        const session = code.length >= 16 && code.length <= 100 ? admin.redeem(req, code) : null;
        if (!session) return error(res, 401, 'INVALID_CODE', 'Login code is invalid, expired or already used');
        return send(res, 201, { authenticated: true, scope: session.scope }, { 'Set-Cookie': session.cookie });
      }
      if (method === 'GET' && path === '/api/admin/session') return send(res, 200, admin.info(req));
      if (method === 'POST' && path === '/api/admin/logout') {
        if (!admin.authorizesWrite(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
        return send(res, 200, { authenticated: false }, { 'Set-Cookie': admin.logout(req) });
      }
      return error(res, 404, 'NOT_FOUND', 'Not found');
    }

    // „Połącz telefon”: kod QR z jednorazowym kodem, tylko z sesji administratora na tym komputerze.
    if (method === 'POST' && path === '/api/phone-link') {
      if (isRemote(req) || !admin.authorizesWrite(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
      if (!publicUrl) return error(res, 409, 'PHONE_ACCESS_OFF', 'Dostęp z telefonu nie jest włączony');
      const issued = admin.issueLoginCode('pair');
      return send(res, 201, { qr: await QRCode.toString(`${publicUrl.origin}/admin/login#${issued.code}`, { type: 'svg', margin: 2 }), address: publicUrl.origin, expires_at: issued.expires_at });
    }
    // Sparowane telefony: podgląd i unieważnienie tylko z sesji administratora na komputerze.
    if (method === 'GET' && path === '/api/devices') {
      if (!admin.authenticated(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
      return send(res, 200, { items: devices.list() });
    }
    const revoke = method === 'POST' ? /^\/api\/devices\/(\d{1,9})\/revoke$/.exec(path) : null;
    if (revoke) {
      if (!admin.authorizesWrite(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
      return devices.revoke(Number(revoke[1])) ? send(res, 200, { revoked: true }) : error(res, 404, 'NOT_FOUND', 'Nie ma takiego aktywnego parowania');
    }
    if (path === '/api/push/key' && method === 'GET') {
      if (!admin.authenticated(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
      return deps.push ? send(res, 200, { publicKey: deps.push.publicKey, subscriptions: deps.push.count() }) : error(res, 503, 'DISABLED', 'Push is not configured');
    }
    if (method === 'POST' && (path === '/api/push/subscribe' || path === '/api/push/test')) {
      if (!admin.authorizesWrite(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
      if (!deps.push) return error(res, 503, 'DISABLED', 'Push is not configured');
      if (path === '/api/push/test') {
        // Test czysto techniczny: nie czyta ani nie tworzy sygnałów, firm, zgód ani wiadomości.
        const sent = await deps.push.notify({ id: null, title: 'Company 360 — test powiadomień', need: 'Powiadomienia mobilne działają.' }).catch(() => 0);
        return sent ? send(res, 200, { sent }) : error(res, 502, 'PUSH_FAILED', 'Żadne urządzenie nie przyjęło powiadomienia');
      }
      let body: unknown;
      try { body = await readJson(req, 4_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
      const parsed = pushBody.safeParse(body);
      if (!parsed.success || !isPushEndpoint(parsed.data.endpoint)) return error(res, 422, 'VALIDATION', 'Nieprawidłowa subskrypcja powiadomień');
      deps.push.subscribe(parsed.data, 'Oskar', new Date().toISOString(), admin.deviceId(req));
      return send(res, 201, { subscriptions: deps.push.count() });
    }

    const asset = method === 'GET' ? STATIC[path] : undefined;
    if (asset) {
      const body = await readFile(join(deps.webDir, asset.file));
      res.writeHead(200, { 'Content-Type': asset.type, 'Cache-Control': 'no-store', 'Content-Security-Policy': HTML_CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
      res.end(body);
      return;
    }

    // --- Odczyt (dashboard) ---
    if (method === 'GET' && path === '/api/summary') return send(res, 200, summary(deps.db));
    if (method === 'GET' && path === '/api/queue') return send(res, 200, queueStatus(deps.db));
    // Biblioteka wzorów umów (tylko odczyt, stała lista plików; wzory nie są zatwierdzone prawnie).
    if (method === 'GET' && path === '/api/contracts/template') {
      const documents = legalOverview(deps.db);
      return send(res, 200, { name: templateName(CONTRACT_TEMPLATE), title: CONTRACT_TEMPLATE.title, active: documents.contract.status === 'LEGAL_TEMPLATE_APPROVED', documents, legal_entity: legalEntity() });
    }
    if (method === 'GET' && path === '/api/contracts/template/text') {
      return send(res, 200, { name: templateName(CONTRACT_TEMPLATE), text: [CONTRACT_TEMPLATE.title.toUpperCase(), '', ...CONTRACT_TEMPLATE.parties_placeholder, '', CONTRACT_TEMPLATE.recital, '', ...CONTRACT_TEMPLATE.general_terms, '', ...CONTRACT_TEMPLATE.schedule1_additional_terms, '', ...CONTRACT_TEMPLATE.schedule2].join('\n') });
    }
    const templateLegal = method === 'POST' ? /^\/api\/contracts\/template\/(ready|sent|result|approve)$/.exec(path) : null;
    if (templateLegal) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      let body: unknown;
      try { body = await readJson(req); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON up to 10 KB'); }
      const parsed = contractBody.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'Invalid input');
      try {
        recordLegal(deps.db, templateLegal[1] as LegalAction, parsed.data, parsed.data.by, new Date().toISOString());
      } catch (cause) {
        if (cause instanceof LegalError) return error(res, 409, 'VALIDATION', cause.message);
        throw cause;
      }
      cached = null;
      return send(res, 201, { ok: true, sent: false });
    }
    if (method === 'GET' && path === '/api/contracts/library') return send(res, 200, { ...libraryList(), legal_reviewed: Boolean(legalReview(deps.db)) });
    const libFile = method === 'GET' ? /^\/api\/contracts\/library\/([0-9a-z]{2,6})\.(docx|pdf)$/.exec(path) : null;
    if (libFile) {
      const file = libraryFile(libFile[1]!, libFile[2]!);
      if (!file) return error(res, 404, 'NOT_FOUND', 'Unknown contract template');
      res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': String(file.bytes.length), 'Content-Disposition': `attachment; filename="${file.name}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
      res.end(file.bytes);
      return;
    }
    // Monitoring Growth v2: wstępne pakiety z ostatnich audytów (tylko odczyt; propozycje wymagają akceptacji człowieka).
    if (method === 'GET' && path === '/api/pricing') {
      const { rows, ...totals } = priceLatestAudits(deps.db);
      return send(res, 200, { ...totals, requiresHumanApproval: true, items: rows.map((row) => ({ firm_id: row.firm_id, company_name: row.company_name, audit_date: row.audit_date, package: row.result.status === 'proposal' ? row.result.package.id : 'needs_human', price_from_gbp: row.result.status === 'proposal' ? row.result.priceFromGbp : null })) });
    }
    if (method === 'GET' && path === '/api/filters') return send(res, 200, filterOptions(deps.db));
    if (method === 'GET' && path === '/api/firms') {
      const parsed = firmsQuery.safeParse(Object.fromEntries(url.searchParams));
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'Invalid query parameters');
      const q = parsed.data;
      return send(res, 200, { ...listFirms(deps.db, { ...q, includeMissing: q.include_missing === '1', review: q.review === '1' ? 'needs' : q.review }), limit: q.limit, offset: q.offset });
    }
    const firmMatch = /^\/api\/firms\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (method === 'GET' && firmMatch) {
      const firm = getFirm(deps.db, firmMatch[1] as string);
      return firm ? send(res, 200, firm) : error(res, 404, 'NOT_FOUND', 'Firm not found');
    }
    if (method === 'GET' && path === '/api/audits') {
      const parsed = auditsQuery.safeParse(Object.fromEntries(url.searchParams));
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'Invalid query parameters');
      return send(res, 200, { ...listAudits(deps.db, parsed.data), limit: parsed.data.limit, offset: parsed.data.offset });
    }
    const auditMatch = /^\/api\/audits\/(\d{1,12})$/.exec(path);
    if (method === 'GET' && auditMatch) {
      const audit = getAudit(deps.db, Number(auditMatch[1]));
      return audit ? send(res, 200, audit) : error(res, 404, 'NOT_FOUND', 'Audit not found');
    }
    const batchMatch = /^\/api\/run\/([0-9a-f-]{36})$/.exec(path);
    if (method === 'GET' && batchMatch) {
      if (!authorized(req)) return error(res, deps.apiToken ? 401 : 503, deps.apiToken ? 'UNAUTHORIZED' : 'DISABLED', deps.apiToken ? 'Invalid token' : 'API token not configured');
      const batch = deps.batches.get(batchMatch[1] as string);
      return batch ? send(res, 200, batch) : error(res, 404, 'NOT_FOUND', 'Batch not found');
    }

    // --- Zmiana stanu (n8n): wymaga tokenu ---
    // Przebieg automatu (co kilka minut, z cli): klasyfikacja odbiorców, odbiór poczty i kolejka. Każdy krok sam pilnuje bramek.
    if (method === 'POST' && path === '/api/automation-tick') {
      if (!bearer(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      if (ticking) return send(res, 200, { busy: true });
      ticking = true;
      try { return send(res, 200, await automationTick()); } finally { ticking = false; }
    }
    if (method === 'POST' && path === '/api/mail/test') {
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Zaloguj się jako administrator');
      const accounts = mailConfig();
      if (!accounts) return error(res, 409, 'NOT_READY', 'Brak zapisanego hasła skrzynki (ops/connect-mail.ps1)');
      // Sam test logowania SMTP i odczytu IMAP; nic nie jest wysyłane.
      const smtp = await smtpMailer(accounts.smtp).verify().then(() => true, () => false);
      const imap = await imapMailbox(accounts.imap).fetchSince(0, new Date(Date.now() + 86_400_000)).then(() => true, () => false);
      setMailState(deps.db, 'smtp_ok', smtp ? new Date().toISOString() : '');
      return send(res, 200, { smtp, imap, sent: false });
    }
    if (path === '/api/compliance') {
      if (method === 'GET') {
        if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
        const policy = currentPolicy(deps.db);
        await syncCompliance(policy);
        const records = deps.company360 ? await company360Cached().then((data) => data.records, () => []) : [];
        const state = deps.control ? await deps.control.state().catch(() => null) : null;
        return send(res, 200, { policy, document: policyDocument(), ...complianceReadiness(deps.db, records, policy, mailReadiness(), {
          business_open: state?.business_hours.open ?? false, business_next: state?.business_hours.next ?? null, capacity: currentCapacity(deps.db), outreach: state?.outreach ?? null, privacy_published: privacyPublished(deps.db) }) });
      }
      if (method !== 'POST') return error(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      // Zapis zewnętrznego przeglądu: tylko sesja administratora (nie token automatu).
      if (!admin.authorizesWrite(req)) return error(res, 401, 'UNAUTHORIZED', 'Zaloguj się jako administrator');
      let body: unknown;
      try { body = await readJson(req, 2_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
      const parsed = complianceBody.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'Uzupełnij wszystkie pola przeglądu');
      try {
        if (parsed.data.action === 'withdraw') {
          const policy = withdrawApproval(deps.db, parsed.data.by);
          return send(res, 200, { policy, linkaro_updated: await syncCompliance(policy) });
        }
        const policy = parsed.data.action === 'owner_accept'
          ? recordOwnerAcceptance(deps.db, parsed.data, parsed.data.by)
          : recordApproval(deps.db, parsed.data, parsed.data.by);
        return send(res, 201, { policy, linkaro_updated: await syncCompliance(policy) });
      } catch (cause) {
        if (cause instanceof PolicyError) return error(res, 422, 'VALIDATION', cause.message);
        throw cause;
      }
    }
    const subscriberPath = /^\/api\/company360\/([^/]{1,300})\/eligibility$/.exec(path);
    if (subscriberPath) {
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
      if (!deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      const record = (await company360Cached()).records.find((item) => item.key === decodeURIComponent(subscriberPath[1]!));
      if (!record) return error(res, 404, 'NOT_FOUND', 'Company not found');
      if (method === 'POST') {
        if (!admin.authorizesWrite(req)) return error(res, 401, 'UNAUTHORIZED', 'Zaloguj się jako administrator');
        let body: unknown;
        try { body = await readJson(req, 1_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
        const parsed = z.object({ type: z.enum(['CORPORATE', 'INDIVIDUAL_OR_OTHER']), evidence: z.string().trim().min(5).max(300), by: z.string().trim().min(2).max(80) }).safeParse(body);
        if (!parsed.success) return error(res, 422, 'VALIDATION', 'Podaj typ i podstawę');
        recordSubscriber(deps.db, record.key, parsed.data.type, parsed.data.evidence, parsed.data.by);
      } else if (method !== 'GET') return error(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      return send(res, 200, eligibility(deps.db, record, currentPolicy(deps.db)));
    }
    const outreachOne = /^\/api\/company360\/([^/]{1,300})\/outreach$/.exec(path);
    if (path === '/api/company360/outreach/review' && method === 'POST') {
      if (!deps.outreach) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
      let body: unknown;
      try { body = await readJson(req, 1_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
      const parsed = reviewBody.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'message_type, result, content_hash and confirm expected');
      const result = await deps.outreach.review(parsed.data.message_type, parsed.data.result, parsed.data.content_hash);
      if (result.status !== 200) return error(res, 409, 'LINKARO_ERROR', result.message ?? `LINKARO HTTP ${result.status}`);
      return send(res, 200, { review: parsed.data.result, sent: false });
    }
    if (path === '/api/company360/outreach' || outreachOne) {
      if (!deps.outreach || !deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      const records = (await company360Cached()).records;
      const states = await deps.outreach.states().catch(() => null);
      const linkaroMessages = await deps.outreach.messages().catch(() => null);
      if (!states || !linkaroMessages) return error(res, 502, 'LINKARO_ERROR', 'LINKARO outreach states unavailable');
      const cardOf = (record: Company360) => {
        const state = stateOf(record, states);
        return state && decisionCard(record, state, states, linkaroMessages);
      };
      if (!outreachOne && method === 'GET') {
        const count: Record<string, number> = {};
        for (const item of states.items) count[item.status] = (count[item.status] ?? 0) + 1;
        const ready = new Set(states.items.filter((item) => item.status === 'CONTACT_READY' && item.approval === null).map((item) => item.companyId));
        // HUMAN_ACTION_REQUIRED: odpowiedź klienta albo niepewne dostarczenie — na początku listy.
        const urgent = new Set(states.items.filter((item) => item.status === 'REPLIED' || item.status === 'DELIVERY_UNCERTAIN').map((item) => item.companyId));
        const cardsFor = (ids: Set<string>) => records.filter((record) => record.ids.linkaro_company_ids.some((id) => ids.has(id))).map(cardOf).filter((card) => card !== null);
        const attention = cardsFor(urgent);
        const staleIds = new Set(states.items.filter((item) => item.status === 'APPROVAL_STALE').map((item) => item.companyId));
        const items = [...attention, ...cardsFor(staleIds), ...cardsFor(ready).filter((card) => card.status === 'CONTACT_READY')];
        return send(res, 200, { gates: states.gates, auto: states.auto, counts: count, attention: attention.length, messages: linkaroMessages, items,
          config: {
            compliance: states.gates.complianceReviewed ? 'READY' : 'COMPLIANCE_REVIEW_REQUIRED',
            unsubscribe: states.unsubscribeConfigured ? 'READY' : 'MISSING_CONFIG',
            claim_link: messageConfig.claimUrl ? 'READY' : 'MISSING_CONFIG',
            tidyrow_sender: 'NEEDS_OSKAR',
          } });
      }
      const record = records.find((item) => item.key === decodeURIComponent(outreachOne?.[1] ?? ''));
      if (!record) return error(res, 404, 'NOT_FOUND', 'Company not found');
      if (method === 'GET') return send(res, 200, { card: cardOf(record) });
      if (method !== 'POST') return error(res, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
      let body: unknown;
      try { body = await readJson(req, 1_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
      const parsed = outreachBody.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'action and confirm expected');
      const card = cardOf(record);
      const state = stateOf(record, states);
      if (!card || !state) return error(res, 409, 'NEEDS_IDENTITY_REVIEW', 'Brak jednoznacznego rekordu kontaktu w LINKARO');
      if (parsed.data.action === 'approve' && card.approve_blocker) return error(res, 409, 'NOT_READY', card.approve_blocker);
      // Zgoda zapisuje dokładnie tę treść, którą człowiek miał na ekranie.
      const seen = parsed.data.content_hash ?? (parsed.data.action === 'approve' ? null : card.content_hash);
      if (parsed.data.action === 'approve' && seen !== card.content_hash) return error(res, 409, 'APPROVAL_STALE', 'Treść zmieniła się; odśwież i przejrzyj ją ponownie');
      const result = await deps.outreach.decide(state.companyId, parsed.data.action, { message_type: card.message_type, content_hash: seen });
      if (result.status !== 200) return error(res, 409, 'LINKARO_ERROR', result.message ?? `LINKARO HTTP ${result.status}`);
      return send(res, 200, { action: parsed.data.action, sent: false });
    }

    if (method === 'GET' && (path === '/api/company360' || path.startsWith('/api/company360/'))) {
      if (!deps.company360) return error(res, 503, 'DISABLED', 'LINKARO credentials not configured');
      const report = await company360Cached();
      const talk = /^\/api\/company360\/([^/]{1,300})\/conversation$/.exec(path);
      if (talk) {
        const record = report.records.find((item) => item.key === decodeURIComponent(talk[1]!));
        return record ? send(res, 200, { entries: lifecycleConversation(deps.db, record, new Date()) }) : error(res, 404, 'NOT_FOUND', 'Company not found');
      }
      if (path === '/api/company360') {
        const parsed = company360Query.safeParse(Object.fromEntries(url.searchParams));
        if (!parsed.success) return error(res, 422, 'VALIDATION', 'Invalid filters');
        const { q, flag, limit, offset } = parsed.data;
        const needle = q?.toLowerCase();
        const items = report.records.filter((record) => (!flag || record.flags.includes(flag))
          && (!needle || [record.name.legal, record.name.trading, record.ids.ch_number, record.contact.website, record.contact.location]
            .some((value) => value?.toLowerCase().includes(needle))));
        return send(res, 200, {
          generated_at: report.generated_at, source_mode: report.source_mode, totals: report.totals, search_budget: report.search_budget, auto_send: report.auto_send, sources_status: report.sources_status,
          total: items.length,
          items: items.slice(offset, offset + limit).map((record) => ({
            key: record.key, name: record.name.legal, ch_number: record.ids.ch_number, website: record.contact.website, presence: record.presence,
            lead_score: record.lead?.score ?? null, approval: record.pipeline.human_approval, audit_score: record.audit?.score ?? null, grade: record.audit?.grade ?? null,
            service: record.lead?.recommended_service ?? null, package: record.pricing?.package ?? null, price_from: record.pricing?.price_from ?? null,
            offer: record.pipeline.offer, flags: record.flags,
            city: record.contact.location, sources: record.discovery.sources, audit_status: record.audit?.status ?? null,
            facebook: Boolean(record.contact.facebook), has_lead: record.lead !== null, pipeline: record.pipeline, verification: record.contact.verification?.level ?? null,
            next: record.next_action, opportunity: record.opportunity ?? null, qualification: qualification(record),
          })),
        });
      }
      // Historia Lead Intelligence: plik dla LINKARO (dry-run / zapis tylko po stronie LINKARO, migracja 024). Tylko odczyt.
      if (path === '/api/company360/post-audit-export') {
        const items = report.records.filter((record) => record.lead && record.post_audit?.state === 'final').map((record) => {
          const post = record.post_audit!;
          return {
            lead_id: record.lead!.id, identity_key: record.ids.ch_number ? `ch:${record.ids.ch_number}` : null, state: 'final' as const,
            score: post.score, reasons: post.reasons, recommended_service: post.recommended_service, package: post.package, price_from: post.price_from,
            audit: { firm_id: record.audit!.firm_id, audit_id: post.audit!.audit_id, score: post.audit!.score, date: post.audit!.date, status: post.audit!.status },
          };
        });
        return send(res, 200, { version: 1, kind: 'tidyrow_post_audit_lead_intelligence', generated_at: new Date().toISOString(), items });
      }
      if (path === '/api/company360/message-queue') return send(res, 200, { items: messageQueue(report.records, messagesView), mailbox_review: mailboxReview(deps.db), auto_send: false, outreach: 'STOP' });
      if (path === '/api/company360/decisions') return send(res, 200, { items: decisionItems(report.records), note: 'Facts only; the decision is yours.' });
      const ba = /^\/api\/company360\/([^/]{1,300})\/before-after$/.exec(path);
      if (ba) {
        const item = report.records.find((entry) => entry.key === decodeURIComponent(ba[1]!));
        if (!item) return error(res, 404, 'NOT_FOUND', 'No such company');
        const firmId = firmIdFor(item);
        return firmId ? send(res, 200, beforeAfter(deps.db, firmId)) : error(res, 404, 'NO_AUDIT', 'No Tidyrow audit for this company yet');
      }
      const contractGet = /^\/api\/company360\/([^/]{1,300})\/contract$/.exec(path);
      if (contractGet) {
        const item = report.records.find((entry) => entry.key === decodeURIComponent(contractGet[1]!));
        if (!item) return error(res, 404, 'NOT_FOUND', 'No such company');
        const firmId = firmIdFor(item);
        const subject = contractSubject(deps.db, item, firmId);
        return subject ? send(res, 200, contractView(deps.db, item, subject, messagesView(item))) : error(res, 404, 'NO_AUDIT', 'No Tidyrow audit for this company yet');
      }
      const msg = /^\/api\/company360\/([^/]{1,300})\/messages(?:\/([a-z_]{3,20})\/html)?$/.exec(path);
      if (msg) {
        const item = report.records.find((entry) => entry.key === decodeURIComponent(msg[1]!));
        if (!item) return error(res, 404, 'NOT_FOUND', 'No such company');
        const view = messagesView(item);
        // Wersja tekstowa z tej samej funkcji, której użyje nadawca.
        if (!msg[2]) return send(res, 200, { ...view, messages: view.messages.map((entry) => ({ ...entry, plain: entry.kind === 'claim_profile' ? entry.text : plainText(entry) })) });
        const message = view.messages.find((entry) => entry.kind === msg[2]);
        if (!message) return error(res, 404, 'NOT_FOUND', 'No such message for this company');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': EMAIL_PREVIEW_CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN' });
        res.end(renderEmailHtml(message));
        return;
      }
      const key = decodeURIComponent(path.slice('/api/company360/'.length));
      const record = report.records.find((item) => item.key === key || [...item.ids.linkaro_company_ids.map((id) => `company:${id}`), ...item.ids.candidate_ids.map((id) => `candidate:${id}`), ...item.ids.lead_ids.map((id) => `lead:${id}`), ...item.ids.tidyrow_firm_ids.map((id) => `firm:${id}`)].includes(key));
      return record ? send(res, 200, record) : error(res, 404, 'NOT_FOUND', 'No such company');
    }
    if (method === 'POST' && path === '/api/growth-handoff') {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      if (!deps.growthHandoff) return error(res, 503, 'DISABLED', 'LINKARO credentials not configured');
      const handoff = await deps.growthHandoff();
      cached = null;
      return send(res, 200, handoff);
    }
    // Stan automatu: interwał, ostatni przebieg handoff, kolejka audytów. Tylko odczyt.
    // Control Center. Zmiana przełącznika: wyłącznie sesja administratora (CSRF) – nie token API i nie telefon sparowany do Intencji.
    // Dostępność Tidyrow. Zmiana: wyłącznie sesja administratora (CSRF) – nie token API i nie telefon.
    if (method === 'GET' && path === '/api/integrations') {
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
      const sources = deps.company360 ? await company360Cached().then((data) => data.sources_status ?? [], () => []) : [];
      return send(res, 200, { items: integrations({ sources, metaToken: hasSecret(metaTokenFile()), metaTest }), auto_posting: 'OFF', outreach: 'STOP' });
    }
    // Test połączenia: tylko odczyt, tylko z sesji administratora; wynik w pamięci serwera.
    if (method === 'POST' && path === '/api/integrations/meta/test') {
      if (!admin.authorizesWrite(req)) return error(res, 401, 'UNAUTHORIZED', 'Zaloguj się jako administrator');
      metaTest = await testMeta();
      return send(res, 200, metaTest);
    }
    if (path === '/api/capacity') {
      if (method === 'GET') {
        if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
        const records = deps.company360 ? await company360Cached().then((data) => data.records, () => null) : null;
        return send(res, 200, { mode: currentCapacity(deps.db), history: capacityHistory(deps.db), summary: records ? capacitySummary(records) : null });
      }
      if (method === 'POST') {
        if (!admin.authorizesWrite(req)) return error(res, 401, 'UNAUTHORIZED', 'Zaloguj się jako administrator');
        let body: unknown;
        try { body = await readJson(req, 1_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
        const parsed = z.object({ mode: z.enum(CAPACITY_MODES), by: z.string().trim().min(2).max(80) }).safeParse(body);
        if (!parsed.success) return error(res, 422, 'VALIDATION', 'mode and by expected');
        const change = setCapacity(deps.db, parsed.data.mode, parsed.data.by);
        cached = null;
        return send(res, 200, change);
      }
    }
    if (path === '/api/control') {
      if (method === 'GET') {
        if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
        const state = deps.control ? await deps.control.state().catch(() => null) : null;
        if (state) {
          await syncCompliance(currentPolicy(deps.db));
          state.blockers = { outreach: allBlockers(state.blockers.outreach), auto_send: allBlockers(state.blockers.auto_send) };
        }
        return send(res, 200, { health: state ? 'OK' : 'ATTENTION', state, legal_entity: legalEntity() });
      }
      if (method === 'POST') {
        if (!admin.authorizesWrite(req)) return error(res, 401, 'UNAUTHORIZED', 'Zaloguj się jako administrator');
        if (!deps.control) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
        let body: unknown;
        try { body = await readJson(req, 1_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
        const parsed = z.object({ name: z.enum(['automation', 'auto_send', 'outreach', 'social_posting']), enabled: z.boolean(), by: z.string().trim().min(2).max(80) }).safeParse(body);
        if (!parsed.success) return error(res, 422, 'VALIDATION', 'name, enabled and by expected');
        // Włączenie kontaktu lub wysyłki wymaga zatwierdzonej polityki outreach; wyłączenie działa zawsze.
        if (parsed.data.enabled && (parsed.data.name === 'outreach' || parsed.data.name === 'auto_send') && tidyrowBlockers().length) {
          const current = await deps.control.state().catch(() => null);
          return send(res, 409, { error: { code: 'BLOCKED', message: 'Nie można włączyć' }, blockers: allBlockers(current?.blockers[parsed.data.name] ?? []) });
        }
        const result = await deps.control.set(parsed.data.name, parsed.data.enabled, parsed.data.by).catch(() => null);
        if (!result) return error(res, 502, 'LINKARO_UNREACHABLE', 'LINKARO nie odpowiada: stan bez zmian');
        return send(res, result.status, result.body);
      }
    }
    if (method === 'GET' && path === '/api/automation') {
      let last: unknown = null;
      try {
        const review = JSON.parse(readFileSync(deps.reviewFile ?? './data/growth-review.json', 'utf8')) as { generated_at?: string; imported?: number; counts?: unknown };
        last = { generated_at: review.generated_at ?? null, imported: review.imported ?? 0, counts: review.counts ?? null };
      } catch { last = null; }
      const queue = Object.fromEntries((deps.db.prepare('SELECT state, COUNT(*) AS n FROM audit_queue GROUP BY state').all() as Array<{ state: string; n: number }>).map((row) => [row.state, row.n]));
      return send(res, 200, {
        handoff_interval_min: deps.automation?.intervalMin ?? 0, handoff_available: Boolean(deps.growthHandoff), last_handoff: last,
        handoff_running: deps.automation?.state?.running ?? false, handoff_started_at: deps.automation?.state?.started_at ?? null, next_handoff_at: deps.automation?.state?.next_at ?? null,
        audit_queue: { queued: queue.queued ?? 0, running: queue.leased ?? 0, failed: queue.failed ?? 0 },
        retries: deps.db.prepare(`SELECT q.firm_id, f.company_name AS company, q.stage, q.state, q.attempts, q.next_at, q.last_error FROM audit_queue q JOIN firms f USING (firm_id) WHERE q.attempts > 0 OR q.state = 'failed' ORDER BY q.next_at LIMIT 10`).all(), batch_running: deps.batches.isRunning(),
        recent_runs: deps.handoffLog ? recentHandoffs(deps.handoffLog, 5) : [],
        outreach: 'not_started',
      });
    }
    // Social Intent: ręcznie dodawane sygnały; nic nie jest pobierane z sieci społecznościowych ani tam publikowane.
    if (method === 'GET' && path === '/api/intent') {
      const list = listIntentSignals(deps.db);
      const companies = await intentCompanies(list.items);
      return send(res, 200, { ...list, items: list.items.map((item) => ({ ...item, company: companies.get(item.company_key ?? '') ?? null })), sources: SOCIAL_SOURCES, auto_posting: 'OFF', alerts: deps.push?.count() ? 'PUSH' : deps.alertTransport ? 'EMAIL' : 'CHANNEL_NOT_CONFIGURED' });
    }
    const intentPost = method === 'POST' ? /^\/api\/intent(?:\/(\d{1,9})\/decision)?$/.exec(path) : null;
    if (intentPost) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      let body: unknown;
      try { body = await readJson(req, 20_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON up to 20 KB'); }
      const now = new Date().toISOString();
      if (!intentPost[1]) {
        const parsed = intentBody.safeParse(body);
        if (!parsed.success) return error(res, 422, 'VALIDATION', 'source, text (10–4000 chars) and created_by (your name) expected; url must be https');
        // Firma: tylko pewny identyfikator (domena lub adres strony FB) i dokładnie jeden rekord; nigdy po nazwie, nic nie tworzymy.
        const matched = !parsed.data.company_key && parsed.data.business_url && deps.company360
          ? matchCompanyByUrl(await company360Cached().then((data) => data.records, () => []), parsed.data.business_url) : null;
        const signal = addIntentSignal(deps.db, { ...parsed.data, company_key: parsed.data.company_key ?? matched }, messageConfig.senderName, now);
        if (!signal.duplicate) {
          const company = (await intentCompanies([signal])).get(signal.company_key ?? '');
          const push = deps.push?.count() ? deps.push : null;
          const transport: AlertTransport | null = push ? async () => { await push.notify({ id: signal.id, need: signal.need ?? 'nowa potrzeba', source: signal.source.startsWith('facebook') ? 'Facebook' : signal.source }); } : deps.alertTransport ?? null;
          signal.notify_status = await alertHighIntent(deps.db, signal, transport, publicUrl?.origin ?? `http://127.0.0.1:${deps.port}`, company?.name ?? null);
        }
        return send(res, signal.duplicate ? 200 : 201, { signal, posting: 'not_posted' });
      }
      const parsed = intentDecisionBody.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'action (or approve) and decided_by (your name) expected; response 10–600 characters');
      // Odpowiedź social trafia do autora posta: tylko angielski.
      if (typeof parsed.data.response === 'string' && introducesPolish(parsed.data.response)) return error(res, 422, 'NOT_ENGLISH', NOT_ENGLISH_MESSAGE);
      try {
        return send(res, 200, { signal: decideIntent(deps.db, Number(intentPost[1]), parsed.data, now), posting: 'not_posted' });
      } catch (cause) {
        if (cause instanceof IntentDecisionError) return error(res, cause.code === 'NOT_FOUND' ? 404 : cause.code === 'REVIEW' ? 422 : 409, cause.code, cause.message);
        throw cause;
      }
    }
    // FACEBOOK GROUP INTENT – ręczna watchlista (osobna od Facebook Business Discovery). Tylko ten komputer (brak na liście zdalnej).
    const watch = /^\/api\/intent-watch(?:\/(\d{1,9}))?$/.exec(path);
    if (watch && method === 'GET' && !watch[1]) {
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
      return send(res, 200, { items: listWatchSources(deps.db), automatic_reading: 'OFF', acquisition: 'MANUAL' });
    }
    if (watch && method === 'POST') {
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'No active admin session');
      let body: unknown;
      try { body = await readJson(req, 60_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
      const now = new Date().toISOString();
      if (!watch[1]) {
        const parsed = watchAddBody.safeParse(body);
        if (!parsed.success) return error(res, 422, 'VALIDATION', 'urls (1–100) and added_by expected');
        return send(res, 200, addWatchSources(deps.db, parsed.data.urls, parsed.data.added_by, now, parsed.data.label ?? null));
      }
      const parsed = watchUpdateBody.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'Unknown watchlist change');
      return updateWatchSource(deps.db, Number(watch[1]), parsed.data, now) ? send(res, 200, { items: listWatchSources(deps.db) }) : error(res, 409, 'NOT_ALLOWED', 'Nie ma takiego źródła albo to źródło nie może mieć statusu OFFICIAL API');
    }
    if (method === 'GET' && path === '/api/growth-review') {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      try {
        return send(res, 200, JSON.parse(readFileSync(deps.reviewFile ?? './data/growth-review.json', 'utf8')));
      } catch {
        return send(res, 200, { reviews: [], outreach: 'not_started' });
      }
    }
    // Company 360: edycja / decyzja o szkicu wiadomości (Bearer). Zatwierdzenie NIE wysyła wiadomości – outreach to osobny etap.
    const msgAction = method === 'POST' ? /^\/api\/company360\/([^/]{1,300})\/messages\/([a-z_]{3,20})$/.exec(path) : null;
    if (msgAction) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      if (!deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      const kind = msgAction[2] as MessageKind;
      if (!(MESSAGE_KINDS as readonly string[]).includes(kind)) return error(res, 404, 'NOT_FOUND', 'Unknown message type');
      const record = (await company360Cached()).records.find((item) => item.key === decodeURIComponent(msgAction[1]!));
      if (!record) return error(res, 404, 'NOT_FOUND', 'Company not found');
      let body: unknown;
      try { body = await readJson(req, 20_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON up to 20 KB'); }
      const parsed = messageBody.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'edit {subject, text} or approve/reject {decided_by: your name} expected');
      if (parsed.data.action === 'request_review' || parsed.data.action === 'release') {
        // Wstrzymanie i zwolnienie to decyzje Oskara: tylko sesja administratora, nie token automatu.
        if (!admin.authorizesWrite(req)) return error(res, 401, 'UNAUTHORIZED', 'Zaloguj się jako administrator');
        const current = messagesView(record).messages.find((item) => item.kind === kind);
        if (!current) return error(res, 404, 'NOT_FOUND', 'This message type is not available for this company');
        try { damianReview(deps.db, record, current, parsed.data.action, parsed.data.decided_by); } catch (cause) {
          if (cause instanceof ReviewWindowError) return error(res, 409, 'NOT_READY', `NIE MOŻNA JESZCZE ZWOLNIĆ. Powód: ${current.window?.reason ?? cause.message}`);
          throw cause;
        }
        cached = null;
        return send(res, 200, { message: messagesView(record).messages.find((item) => item.kind === kind), delivery: 'not_sent', outreach: 'not_started' });
      }
      try {
        if (parsed.data.action === 'approve' && ['DO_NOT_CONTACT', 'DEFERRED'].includes(record.next_action.code)) return error(res, 409, 'NOT_READY', 'Firma oznaczona: nie kontaktować albo odłożona');
        const view = messagesView(record);
        const held = view.messages.find((item) => item.kind === kind);
        const message = applyMessageAction(deps.db, view, kind, parsed.data as Parameters<typeof applyMessageAction>[3], new Date().toISOString());
        if (parsed.data.action === 'edit' && held?.window?.state === 'OSKAR_REVIEW_REQUESTED' && admin.authorizesWrite(req)) damianReview(deps.db, record, held, 'release', 'Oskar (zapis edycji)');
        cached = null;
        return send(res, 200, { message, delivery: 'not_sent', outreach: 'not_started' });
      } catch (cause) {
        if (cause instanceof MessageActionError) return error(res, cause.code === 'NOT_FOUND' ? 404 : cause.code === 'NOT_ENGLISH' || cause.code === 'NEEDS_REVISION' ? 422 : 409, cause.code, cause.message);
        throw cause;
      }
    }
    // Client Inbox. Przyjęcie wiadomości: automat z tokenem API (np. n8n po IMAP) albo administrator. Nic nie jest wysyłane.
    if (method === 'POST' && path === '/api/inbox') {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      if (!deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      let body: unknown;
      try { body = await readJson(req, 100_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
      const parsed = inboundSchema.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'message_id, from, subject, text, received_at and brand expected');
      const records = (await company360Cached()).records;
      const result = ingestInbound(deps.db, records, parsed.data, new Date());
      cached = null;
      if (!result.duplicate && result.needs_damian && deps.push) {
        const record = records.find((item) => item.key === result.company_key);
        const company = record?.name.trading ?? record?.name.legal ?? 'Nieprzypisana firma';
        await deps.push.notify({ id: null, title: 'Tidyrow — odpowiedź klienta', need: `${company} · ${result.classification.replaceAll('_', ' ')}` }).catch(() => 0);
      }
      return send(res, result.duplicate ? 200 : 201, { ...result, sent: false });
    }
    if (method === 'GET' && (path === '/api/inbox' || path === '/api/inbox/alerts')) {
      // Sam odczyt tego, co zapisane (bez LINKARO nie ma nazw firm, ale rozmowy zostają widoczne).
      const records = deps.company360 ? (await company360Cached()).records : [];
      const items = listInbound(deps.db).map((item) => {
        const record = records.find((entry) => entry.key === item.company_key);
        const funnel = record ? funnelFacts(deps.db, record.key, record.ids) : null;
        return { ...item, reply: item.reply && { ...item.reply, plain: plainText({ kind: 'reply', subject: item.reply.subject, text: item.reply.text }) }, company: record?.name.trading ?? record?.name.legal ?? null, next_action: record?.next_action.action ?? (item.needs_damian ? 'PRZYPISZ DO FIRMY' : null),
          previous: funnel?.proposal_requested ? 'Propozycja' : funnel?.audit_sent ? 'Audyt' : funnel?.first_sent ? 'Pierwszy kontakt' : null };
      });
      // Telefon dostaje tylko to, co trzeba wiedzieć: firma i intencja, bez treści i adresów.
      const mail = mailReadiness();
      return send(res, 200, path === '/api/inbox' ? { items, mailbox: { configured: mail.configured, inbox_ok: mail.inbox_ok, last_ok: mailState(deps.db, 'last_ok') ?? null }, auto_send: false, outreach: 'STOP' }
        : { items: items.filter((item) => item.needs_damian).slice(0, 20).map((item) => ({ id: item.id, company: item.company, intent: item.summary, at: item.received_at })) });
    }
    const replyPreview = method === 'GET' ? /^\/api\/inbox\/(\d{1,9})\/reply\.html$/.exec(path) : null;
    if (replyPreview) {
      const item = listInbound(deps.db).find((entry) => entry.id === Number(replyPreview[1]));
      if (!item?.reply) return error(res, 404, 'NOT_FOUND', 'No suggested reply');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': EMAIL_PREVIEW_CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN' });
      res.end(renderTidyrowEmail({ kind: 'reply', subject: item.reply.subject, text: item.reply.text }));
      return;
    }
    const inboxAction = method === 'POST' ? /^\/api\/inbox\/(\d{1,9})\/(match|classify|handled)$/.exec(path) : null;
    if (inboxAction) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      if (!deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      let body: unknown;
      try { body = await readJson(req, 1_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
      const by = z.string().trim().min(2).max(80);
      const parsed = z.discriminatedUnion('action', [
        z.object({ action: z.literal('match'), company_key: z.string().min(1).max(300), by }),
        z.object({ action: z.literal('classify'), classification: z.enum(CLASSIFICATIONS), by }),
        z.object({ action: z.literal('handled'), by }),
      ]).safeParse({ ...(body as object), action: inboxAction[2] });
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'Invalid decision');
      try {
        const item = resolveInbound(deps.db, (await company360Cached()).records, Number(inboxAction[1]), parsed.data, new Date());
        cached = null;
        return send(res, 201, { item, sent: false });
      } catch (cause) {
        if (cause instanceof InboxError) return error(res, 409, 'NOT_READY', cause.message);
        throw cause;
      }
    }
    const funnelAction = method === 'POST' ? /^\/api\/company360\/([^/]{1,300})\/funnel$/.exec(path) : null;
    if (funnelAction) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      if (!deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      const record = (await company360Cached()).records.find((item) => item.key === decodeURIComponent(funnelAction[1]!));
      if (!record) return error(res, 404, 'NOT_FOUND', 'Company not found');
      let body: unknown;
      try { body = await readJson(req, 1_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
      const parsed = z.object({ event: z.enum(FUNNEL_EVENTS), by: z.string().trim().min(2).max(80) }).safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'event and by expected');
      const view = messagesView(record);
      const approved = (kinds: string[]) => view.messages.some((item) => kinds.includes(item.kind) && (item.status === 'APPROVED' || item.status === 'CONTENT_READY'));
      try {
        // Po zwrocie e-maila „pierwszy kontakt” jest już zapisany; wysłanie na Facebooku dopisujemy tylko do historii ręcznej.
        const again = parsed.data.event === 'FIRST_CONTACT_SENT' && Boolean(funnelFacts(deps.db, record.key, record.ids).first_sent)
          && view.messages.some((item) => item.channel === 'facebook_manual' && item.status === 'CONTENT_READY');
        const funnel = again ? funnelFacts(deps.db, record.key, record.ids) : recordFunnel(deps.db, record.key, record.ids, parsed.data.event, parsed.data.by, new Date(),
          { first: approved(['website_review', 'website_build']), audit: approved(['audit_report']), website: Boolean(record.contact.website) });
        // „Wysłane ręcznie” (poza systemem): zapisujemy dokładnie tę wersję treści i odbiorcę.
        const sentKinds = parsed.data.event === 'FIRST_CONTACT_SENT' ? ['website_review', 'website_build'] : parsed.data.event === 'AUDIT_SENT' ? ['audit_report'] : [];
        const sent = view.messages.find((item) => sentKinds.includes(item.kind) && item.status === 'CONTENT_READY');
        if (sent) {
          applyMessageAction(deps.db, view, sent.kind, { action: 'approve', decided_by: `${parsed.data.by} · wysłane ręcznie` }, new Date().toISOString());
          if (sent.channel !== 'facebook_manual') recordCompliance(deps.db, record.key, eligibility(deps.db, record, currentPolicy(deps.db)), new Date());
        }
        cached = null;
        return send(res, 201, { funnel, sent_by_system: false });
      } catch (cause) {
        if (cause instanceof FunnelError) return error(res, 409, 'NOT_READY', cause.message);
        throw cause;
      }
    }
    // Odpowiedź z Messengera: system jej nie widzi, więc Oskar wkleja ją sam; dalej idzie tym samym torem co poczta.
    const facebookReply = method === 'POST' ? /^\/api\/company360\/([^/]{1,300})\/facebook-reply$/.exec(path) : null;
    if (facebookReply) {
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Zaloguj się jako administrator');
      if (!deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      const records = (await company360Cached()).records;
      const record = records.find((item) => item.key === decodeURIComponent(facebookReply[1]!));
      if (!record) return error(res, 404, 'NOT_FOUND', 'Company not found');
      let body: unknown;
      try { body = await readJson(req, 20_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
      const parsed = z.object({ text: z.string().trim().min(2).max(8_000) }).safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'text expected');
      const now = new Date();
      const result = ingestInbound(deps.db, records, { message_id: `<fb-${now.getTime()}@manual>`, company_key: record.key, from: 'facebook', from_name: 'Facebook (wpisane ręcznie)', subject: 'Facebook Messenger', text: parsed.data.text, received_at: now.toISOString(), brand: 'TIDYROW' }, now);
      cached = null;
      return send(res, 201, { ...result, sent: false });
    }
    const removalAction = method === 'POST' ? /^\/api\/company360\/([^/]{1,300})\/removal$/.exec(path) : null;
    if (removalAction) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      if (!deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      const record = (await company360Cached()).records.find((item) => item.key === decodeURIComponent(removalAction[1]!));
      if (!record) return error(res, 404, 'NOT_FOUND', 'Company not found');
      let body: unknown;
      try { body = await readJson(req, 1_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
      const parsed = z.object({ action: z.enum(['REJECTED', 'DELETED', 'RESTORED']), by: z.string().trim().min(2).max(80), reason: z.string().trim().max(300).optional(), confirm_name: z.string().max(200).optional() }).safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'action and by expected');
      const { action, by, reason, confirm_name } = parsed.data;
      if (action === 'DELETED') {
        const name = record.name.trading ?? record.name.legal ?? record.key;
        if (confirm_name?.trim() !== name) return error(res, 409, 'CONFIRM_REQUIRED', `Aby usunąć, przepisz nazwę: ${name}`);
        if (hasConversation(deps.db, record.key, record.ids)) return error(res, 409, 'HAS_HISTORY', 'Z tą firmą jest historia kontaktu: użyj „Odrzuć” albo „Nie kontaktuj”.');
      }
      recordRemoval(deps.db, record.key, action, by, reason ?? null, new Date());
      cached = null;
      return send(res, 201, { removal: action, sent: false });
    }
    const holdAction = method === 'POST' ? /^\/api\/company360\/([^/]{1,300})\/hold$/.exec(path) : null;
    if (holdAction) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      if (!deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      const record = (await company360Cached()).records.find((item) => item.key === decodeURIComponent(holdAction[1]!));
      if (!record) return error(res, 404, 'NOT_FOUND', 'Company not found');
      let body: unknown;
      try { body = await readJson(req, 1_000); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON'); }
      const parsed = z.object({ hold: z.enum(['DO_NOT_CONTACT', 'DEFERRED', 'RELEASED']), by: z.string().trim().min(2).max(80) }).safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'hold and by expected');
      recordHold(deps.db, record.key, parsed.data.hold, parsed.data.by, new Date());
      cached = null;
      return send(res, 201, { hold: parsed.data.hold, sent: false });
    }
    // Company 360: umowa i projekt – każde działanie to ręczna decyzja (token Bearer + `by`); nic nie jest wysyłane ani podpisywane.
    const contractPost = method === 'POST' ? /^\/api\/company360\/([^/]{1,300})\/contract\/([a-z_]{3,30})$/.exec(path) : null;
    if (contractPost) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      if (!deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      const record = (await company360Cached()).records.find((item) => item.key === decodeURIComponent(contractPost[1]!));
      if (!record) return error(res, 404, 'NOT_FOUND', 'Company not found');
      if (!CONTRACT_ACTIONS.includes(contractPost[2] as ContractAction)) return error(res, 404, 'NOT_FOUND', 'Unknown contract action');
      const firmId = contractSubject(deps.db, record, firmIdFor(record));
      if (!firmId) return error(res, 409, 'NOT_IN_TIDYROW', 'No Tidyrow audit for this company');
      let body: unknown;
      try { body = await readJson(req); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON up to 10 KB'); }
      const parsed = contractBody.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ').slice(0, 300));
      try {
        const view = applyContractAction(deps.db, record, firmId, messagesView(record), contractPost[2] as ContractAction, parsed.data);
        cached = null;
        return send(res, 201, { state: view.state, onboarding: view.onboarding.state, project: view.project.state, sow_version: view.sow?.version ?? null, sent: false });
      } catch (cause) {
        if (cause instanceof ContractActionError) return error(res, ['VALIDATION', 'NOT_ENGLISH', 'CREDENTIALS_FORBIDDEN'].includes(cause.code) ? 422 : 409, cause.code, cause.message);
        throw cause;
      }
    }
    // Company 360: człowiek zgłasza „prace wykonane” – dopiero audyt PO tym znaczniku jest AFTER (raport przed/po).
    // Dane firmy (ręcznie, administrator): audit trail w company_edits; ręczne > automatyczne; strona ręczna ≠ zweryfikowana.
    if (method === 'POST' && path === '/api/company360/mailbox-review') {
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      markMailboxReviewed(deps.db);
      return send(res, 201, { mailbox_review: mailboxReview(deps.db), sent: false });
    }
    const companyData = method === 'POST' ? /^\/api\/company360\/([^/]{1,300})\/company-data(\/verify-website|\/verify)?$/.exec(path) : null;
    if (companyData) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      if (!deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      const record = (await company360Cached()).records.find((item) => item.key === decodeURIComponent(companyData[1]!));
      if (!record) return error(res, 404, 'NOT_FOUND', 'Company not found');
      let body: unknown;
      try { body = await readJson(req); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON up to 10 KB'); }
      const parsed = companyDataBody.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'changes (lub by przy zapisie) – nieprawidłowe dane');
      // LINKARO = źródło prawdy dla firmy z jednym company_id. Brak rekordu LINKARO (sam lead) → zapis w Company 360 do synchronizacji.
      // Niejednoznaczna tożsamość → blokada. Nigdy dopasowanie po nazwie.
      const target = linkaroTarget(record);
      if (!target.ok && !target.local) return error(res, 409, 'NEEDS_IDENTITY_REVIEW', target.reason);
      // Po zapisie (lub ręcznym wpisie strony) system sam sprawdza dane w tle. Analiza nie zależy od wysyłki: działa przy AUTO-SEND OFF i OUTREACH STOP.
      const autoVerify = async () => {
        cached = null;
        const fresh = (await company360Cached()).records.find((item) => item.key === record.key);
        if (!fresh) return;
        saveVerifications(deps.db, fresh.key, await verifyContact(subjectOf(fresh), siteFetcher, deps.dns, registry()));
        cached = null;
      };
      const startAutoVerify = () => { void autoVerify().catch((cause) => console.error('contact verification failed:', cause instanceof Error ? cause.message : cause)); };
      // Weryfikacja nie wymaga decyzji człowieka ani opisu dowodu: system zapisuje evidence sam. Nic nie idzie do LINKARO ani do wysyłki.
      if (companyData[2]) {
        startAutoVerify();
        return send(res, 202, { key: record.key, verification: 'AUTOMATIC', sent: false });
      }
      const by = parsed.data.by?.trim() ?? '';
      if (by.length < 2) return error(res, 422, 'VALIDATION', 'Podaj, kto wprowadza zmianę (by).');
      const evidence = parsed.data.evidence?.trim() || null;
      const saveLocal = (sync: 'NO_LINKARO_RECORD' | 'PENDING_LINKARO_DEPLOY') => {
        const anchors = anchorsOf(record.key, record.ids);
        const now = new Date().toISOString();
        const saved = saveCompanyEdits(deps.db, { key: record.key, anchors, by, now, changes: parsed.data.changes ?? {}, evidence, current: currentValues(record) });
        startAutoVerify();
        return send(res, 201, { key: record.key, saved, linkaro: false, sync, sent: false });
      };
      try {
        if (!target.ok) return saveLocal('NO_LINKARO_RECORD');
        if (!deps.companyWriter) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
        // `expected` = wartości zapisane w LINKARO (nie uzupełnienia z kandydata/leada), więc nieaktualna karta daje 409 zamiast nadpisania.
        const result = await deps.companyWriter(target.company_id, 'manual-edit', linkaroEditPayload(record.linkaro_values ?? {}, parsed.data.changes ?? {}, by, evidence));
        // LINKARO bez endpointu / migracji 025 (wdrożenie czeka na zgodę): zapis w Company 360 z flagą synchronizacji, praca nie stoi.
        if ((result.status === 404 && !result.body.error) || result.body.error?.code === 'MIGRATION_NOT_APPLIED') return saveLocal('PENDING_LINKARO_DEPLOY');
        if (result.status >= 400) return error(res, result.status, result.body.error?.code ?? 'LINKARO_ERROR', result.body.error?.message ?? `LINKARO HTTP ${result.status}`);
        startAutoVerify();
        return send(res, 201, { key: record.key, company_id: target.company_id, saved: result.body.saved ?? null, verified: result.body.verified ?? null, linkaro: true, sent: false });
      } catch (cause) {
        if (cause instanceof CompanyEditError) return error(res, cause.code === 'VALIDATION' ? 422 : 409, cause.code, cause.message);
        throw cause;
      }
    }
    const workDone = method === 'POST' ? /^\/api\/company360\/([^/]{1,300})\/work-completed$/.exec(path) : null;
    if (workDone) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      if (!deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      const record = (await company360Cached()).records.find((item) => item.key === decodeURIComponent(workDone[1]!));
      if (!record) return error(res, 404, 'NOT_FOUND', 'Company not found');
      const firmId = contractSubject(deps.db, record, firmIdFor(record));
      if (!firmId) return error(res, 409, 'NOT_IN_TIDYROW', 'No Tidyrow audit for this company');
      let body: unknown;
      try { body = await readJson(req); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON up to 10 KB'); }
      const parsed = workBody.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'summary (what was changed) and decided_by (your name) expected');
      // Opis prac trafia do raportu przed/po dla klienta: tylko angielski.
      if ([parsed.data.summary, ...parsed.data.changes.map((change) => change.element)].some((text) => introducesPolish(text, record.name.legal, record.name.trading))) return error(res, 422, 'NOT_ENGLISH', NOT_ENGLISH_MESSAGE);
      const now = new Date().toISOString();
      const completedAt = parsed.data.completed_at && parsed.data.completed_at <= now ? parsed.data.completed_at : now;
      // Projekt z umową: prace można zgłosić dopiero po starcie projektu (bramki dostępu/backupu) i z datą po starcie.
      if (sowVersions(deps.db, firmId).length) {
        const started = contractFacts(deps.db, firmId).work_started_at;
        if (!started) return error(res, 409, 'PROJECT_NOT_STARTED', 'Najpierw rozpocznij prace w sekcji Umowa (dostęp, backup i zakres potwierdzone)');
        if (completedAt <= started) return error(res, 422, 'VALIDATION', 'completed_at must be after the project start');
      }
      deps.db.prepare('INSERT INTO work_completions (firm_id, completed_at, summary, decided_by, created_at, changes) VALUES (?, ?, ?, ?, ?, ?)').run(firmId, completedAt, parsed.data.summary, parsed.data.decided_by, now, parsed.data.changes.length ? JSON.stringify(parsed.data.changes) : null);
      return send(res, 201, { firm_id: firmId, completed_at: completedAt, next: 'Run a re-audit: only an audit after this point counts as AFTER.' });
    }
    // Company 360: ręczny audyt i decyzja HUMAN_APPROVAL (dodatkowe narzędzia; główną ścieżką jest automat). Wymagają tokenu Bearer.
    const action = method === 'POST' ? /^\/api\/company360\/([^/]{1,300})\/(run-audit|decision)$/.exec(path) : null;
    if (action) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');
      if (!deps.company360) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      const key = decodeURIComponent(action[1]!);
      const record = (await company360Cached()).records.find((item) => item.key === key);
      if (!record) return error(res, 404, 'NOT_FOUND', 'Company not found');
      if (action[2] === 'run-audit') {
        const firmId = firmIdFor(record);
        if (!firmId) return error(res, 409, 'NOT_IN_TIDYROW', 'This company is not in Tidyrow yet: it is imported after HUMAN APPROVAL (automatic handoff).');
        enqueueFirm(deps.db, firmId, new Date().toISOString(), { priority: MANUAL_AUDIT_PRIORITY, force: true });
        const { batch, started } = deps.batches.start(1, 1);
        cached = null;
        return send(res, 202, { firm_id: firmId, queued: true, batchId: batch.batchId, started, note: started ? 'audit started' : 'queued: runs after the current batch' });
      }
      if (!deps.leadDecision) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
      if (!record.lead) return error(res, 409, 'NO_LEAD', 'No stored lead assessment for this company');
      if (record.lead.human_approval !== 'pending') return error(res, 409, 'ALREADY_DECIDED', `Already ${record.lead.human_approval}: decisions are never overwritten`);
      let body: unknown;
      try { body = await readJson(req); } catch { return error(res, 400, 'BAD_BODY', 'Body must be JSON up to 10 KB'); }
      const parsed = decisionBody.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'approve (true/false) and decided_by (your name) expected');
      if (!parsed.data.approve && !parsed.data.reason) return error(res, 422, 'VALIDATION', 'Rejecting a company needs a short reason');
      try {
        const result = await deps.leadDecision(Number(record.lead.id), parsed.data.approve, parsed.data.decided_by);
        deps.db.prepare('INSERT INTO decision_notes (company_key, decision, reason, decided_by, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(record.key, parsed.data.approve ? 'approved' : 'rejected', parsed.data.reason ?? null, parsed.data.decided_by, new Date().toISOString());
        cached = null;
        return send(res, 200, { result, outreach: 'not_started' });
      } catch (cause) {
        return error(res, 502, 'DECISION_FAILED', cause instanceof Error ? cause.message : 'decision failed');
      }
    }

    if (method === 'POST' && (path === '/api/sync' || path === '/api/run')) {
      if (!deps.apiToken) return error(res, 503, 'DISABLED', 'API token not configured: set AUDIT_API_TOKEN');
      if (!authorized(req)) return error(res, 401, 'UNAUTHORIZED', 'Invalid token');

      if (path === '/api/sync') {
        if (!deps.sync) return error(res, 503, 'NO_LINKARO', 'LINKARO credentials are not configured');
        if (syncing) return error(res, 409, 'BUSY', 'A sync is already running');
        syncing = true;
        try {
          return send(res, 200, await deps.sync());
        } catch (cause) {
          return error(res, 502, 'SYNC_FAILED', cause instanceof Error ? cause.message : 'sync failed');
        } finally {
          syncing = false;
        }
      }

      let body: unknown;
      try {
        body = await readJson(req);
      } catch {
        return error(res, 400, 'BAD_BODY', 'Body must be JSON up to 10 KB');
      }
      const parsed = runBody.safeParse(body);
      if (!parsed.success) return error(res, 422, 'VALIDATION', 'limit 1-500 and concurrency 1-8 expected');
      const { batch, started } = deps.batches.start(parsed.data.limit, parsed.data.concurrency);
      return send(res, started ? 202 : 200, { batchId: batch.batchId, state: batch.state, started });
    }

    return error(res, 404, 'NOT_FOUND', 'Not found');
  };

  return createServer((req, res) => {
    handle(req, res).catch((cause: unknown) => {
      console.error('request failed:', cause instanceof Error ? cause.message : cause);
      if (!res.headersSent) error(res, 500, 'INTERNAL', 'Internal error');
      else res.end();
    });
  });
}

/** Zawsze 127.0.0.1: maszyna jest w sieci Tailscale, więc 0.0.0.0 wystawiłoby usługę innym urządzeniom. */
export function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
}
