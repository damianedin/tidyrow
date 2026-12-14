import { createHash } from 'node:crypto';
import { isOwnWebsite } from './own-company.js';
import type { DatabaseSync } from 'node:sqlite';
import { findingsFor } from '../audit/findings.js';
import type { AuditFacts } from '../audit/scoring.js';
import { buildOfferDrafts, type OfferDraft } from '../pricing/offers.js';
import { contractProgress, contractSummaries } from '../contracts/contract-store.js';
import { beforeAfter } from './before-after.js';
import { nextAction, type NextAction, type NextActionInput } from './next-action.js';
import { messagesFor } from './message-store.js';
import { currentHold, currentRemoval, type Removal } from './holds.js';
import { classifyTask } from './task-semantics.js';
import { listInbound, replyAction } from './inbox.js';
import { channelOf, followUpAction, followUpFor } from './lifecycle-store.js';
import { facebookSentAt } from './contact-route.js';
import { applyCapacity, currentCapacity, type Opportunity } from './capacity.js';
import { NEW_SITE_PACKAGE, pricingConflict } from '../pricing/public-policy.js';
import { funnelFacts, type FunnelFacts } from './funnel.js';
import { loadVerifications, type Check, CONFLICT_PREFIX } from './contact-verification.js';
import { contactReadiness, type ContactInput, type ContactReadiness, type ContactValue } from './contact-readiness.js';
import { sendEvidenceOf } from './recipient-evidence.js';
import { automaticConflicts, linkaroEditRows, linkaroTarget, mergeEditIndex } from './linkaro-sync.js';
import { anchorsOf, editsFor, loadCompanyEdits, manualOverlay, type EditableField, type EditRow, type ManualData, isBrokenWebsite } from './company-edits.js';
import { currentDrafts, historyKeys, type StoredDraft } from './record-history.js';
import type { MessageConfig } from './messages.js';
import { postAuditIntelligence, type PostAuditIntelligence } from './post-audit.js';
import { contactClearance, facebookOpportunity, facebookProvenance, type FacebookProvenance } from './facebook-opportunity.js';
import { classifySubscriber } from '../compliance/outreach-policy.js';

type FbOpportunityInput = NonNullable<NextActionInput["fb_opportunity"]>;

/**
 * Company 360: jeden logiczny profil firmy nad dwiema fizycznymi bazami.
 *   LINKARO (Postgres, przez API, tylko odczyt): firma, kandydaci discovery, Lead Intelligence, HUMAN_APPROVAL.
 *   Tidyrow (SQLite, lokalnie, tylko odczyt): firmy audytu, aliasy, audyty, Pricing Engine, szkice ofert.
 * Nic nie jest kopiowane między bazami: profil powstaje w pamięci przy każdym odczycie.
 *
 * Łączenie (bez duplikatów): numer Companies House, companies.id, candidate_id, firm_id + aliasy, firm_id leada (stableFirmId),
 * a domena łączy tylko wtedy, gdy nie powstaje konflikt (dwa różne numery CH albo dwie firmy LINKARO) – wtedy oznaczamy konflikt.
 */

type Row = Record<string, unknown>;
const CONTRACT_STATE_PL: Record<string, string> = {
  AGREED_SCOPE: 'zakres uzgodniony (SOW zamrożony)', CONTRACT_DRAFT: 'szkic umowy', HUMAN_LEGAL_REVIEW: 'umowa do przeglądu', CONTRACT_APPROVED_FOR_CLIENT: 'zatwierdzona dla klienta',
  CLIENT_ACCEPTED: 'zaakceptowana przez klienta', CONTRACT_REJECTED: 'odrzucona',
};

/** Historia wysyłek z LINKARO; po udanej wysyłce LINKARO nie próbuje ponownie, więc ostatni status wystarcza. */
function linkaroContacted(rows: Array<Record<string, unknown>>): string | null {
  const hit = rows.find((row) => row.send_status === 'sent' || row.send_status === 'sending' || row.followup_sent_at || ['SENT', 'SENDING', 'DELIVERY_UNCERTAIN', 'REPLIED'].includes(String(row.outreach_status)));
  if (hit) return String(hit.send_sent_at ?? hit.followup_sent_at ?? 'tak');
  return rows.some((row) => row.send_status === 'unknown' || row.outreach_status === 'unknown') ? 'nieustalone' : null;
}

const ORIGIN: Record<string, string> = { legacy_base: 'import wcześniejszej bazy właściciela', manual: 'import CSV lub ręczne dodanie w LINKARO', companies_house: 'Companies House' };
function originOf(row: Record<string, unknown> | undefined): string | null {
  const name = row ? ORIGIN[String(row.source_code)] : undefined;
  if (!row || !name) return null;
  const added = typeof row.created_at === 'string' ? `, ${row.created_at.slice(0, 10)}` : '';
  return `${name}${added}`;
}

export interface LinkaroSource {
  companies: Row[];
  candidates: Row[];
  leads: Row[];
  merge_proposals?: Row[];
  /** Historia Lead Intelligence z LINKARO (migracja 024); brak = starszy obraz API. */
  lead_history?: Row[];
  /** Ręczne poprawki z Company 360 zapisane w LINKARO (migracja 025); brak = starszy obraz lub migracja niezastosowana. */
  manual_edits?: Row[];
  /** Konflikty enrichmentu (company_contact_history, action = 'conflict'): automat nie nadpisał wartości. */
  contact_conflicts?: Row[];
  search_budget?: { month: string; brave_units: number } | null;
  auto_send?: unknown;
  /** Stan źródeł Discovery v2 z LINKARO (/api/growth/discovery/sources) i Claim – tylko do wyświetlenia. */
  sources_status?: SourceStatus[];
  /** full = /api/company360/source; partial = obecne endpointy (bez kandydatów i znalezisk stron). */
  mode: 'full' | 'partial';
}

export interface SourceStatus {
  id: string; label: string; detail: string | null;
  state: 'ACTIVE' | 'READY FOR CREDENTIALS' | 'READY FOR CONFIGURATION' | 'NEEDS META CONFIG' | 'NEEDS PERMISSIONS' | 'NEEDS CONFIGURATION' | 'DISABLED';
  /** `discovery` = znajduje firmy; `linkaro_feature` = funkcja profilu (nie jest źródłem). */
  group: 'discovery' | 'linkaro_feature';
}

/** Etykiety źródeł dla panelu: płatne/niezatwierdzone źródła nigdy nie są pokazywane jako aktywne, jeśli LINKARO ich nie włączył. */
export function describeSources(list: Array<{ id: string; state: string; reason?: string }>, claimsActive: boolean | null): SourceStatus[] {
  const names: Record<string, string> = { companies_house: 'Companies House', linkaro: 'LINKARO', osm: 'OpenStreetMap', brave: 'Brave', google_places: 'Google Places' };
  const out: SourceStatus[] = list.flatMap((item): SourceStatus[] => {
    const active = item.state === 'enabled';
    const detail = active ? null : item.reason ?? null;
    // Jeden adapter Mety w LINKARO obsługuje dziś tylko strony Facebooka; Instagram to osobne źródło z osobnym stanem.
    if (item.id === 'meta') {
      return [
        { id: 'facebook_pages', label: 'Facebook Pages', group: 'discovery', state: active ? 'ACTIVE' : 'NEEDS META CONFIG', detail },
        { id: 'instagram_business', label: 'Instagram Business', group: 'discovery', state: active ? 'NEEDS PERMISSIONS' : 'NEEDS META CONFIG',
          detail: 'Konto Professional, token, uprawnienia i App Review nie są skonfigurowane; wyszukiwanie przez Instagram nie działa.' },
      ];
    }
    const state: SourceStatus['state'] = active ? 'ACTIVE' : item.id === 'google_places' ? 'READY FOR CONFIGURATION' : 'DISABLED';
    return [{ id: item.id, label: names[item.id] ?? item.id, group: 'discovery', state, detail }];
  });
  if (claimsActive !== null) out.push({ id: 'claim', label: 'Claim your business', group: 'linkaro_feature', state: claimsActive ? 'ACTIVE' : 'NEEDS CONFIGURATION', detail: claimsActive ? null : 'Publiczny link Claim nie jest skonfigurowany.' });
  return out;
}

export type Presence = 'WEBSITE + FACEBOOK' | 'WEBSITE ONLY' | 'FACEBOOK ONLY' | 'UNKNOWN';

export interface Company360 {
  key: string;
  name: { legal: string; trading: string | null };
  /** Branża z LINKARO (industry_label), jeśli jest – nigdy zgadywana. */
  category: string | null;
  ids: { ch_number: string | null; linkaro_company_ids: string[]; candidate_ids: string[]; lead_ids: string[]; tidyrow_firm_ids: string[]; aliases: string[] };
  contact: {
    website: string | null;
    website_status: string;
    /** Trwały dowód strony z LINKARO (candidate_site_findings): adres końcowy, poziom, punkty, źródło, dowody twarde i blokady. */
    verification: { url: string | null; level: string; score: number | null; source: string; checked_at: string | null; hard: string[]; blockers: string[] } | null;
    facebook: string | null;
    instagram: string | null;
    email: string | null;
    phone: string | null;
    location: string | null;
    address: string | null;
    town: string | null;
    postcode: string | null;
    country: string | null;
    /** Adres strony z formularzem kontaktowym (ręcznie lub LINKARO); system nigdy go nie wysyła. */
    contact_form: string | null;
    /** Preferowany kanał wybrany ręcznie (null = wyliczany w Contact Readiness). */
    preferred_contact: string | null;
  };
  /** Wartości pól zapisane w LINKARO dla jedynej powiązanej firmy (podstawa `expected` przy zapisie). null = brak jednej firmy LINKARO. */
  linkaro_values: Record<EditableField, string | null> | null;
  /** Pierwsza wiadomość wysłana już z LINKARO (data lub „tak”): drugiej niezamówionej nie wolno wysłać. */
  linkaro_contacted?: string | null;
  /** Sprzeciw lub wstrzymanie zapisane w LINKARO. */
  linkaro_hold?: boolean;
  /** Skąd rekord trafił do LINKARO (import, ręcznie, rejestr) — pochodzenie, nie dowód poprawności. */
  origin?: string | null;
  /** Gdzie trafia ręczna poprawka: LINKARO, lokalnie (do synchronizacji) albo blokada tożsamości. */
  data_target: { mode: 'LINKARO' | 'LOCAL_PENDING_SYNC' | 'NEEDS_IDENTITY_REVIEW'; reason: string } | null;
  /** Ręczne dane Oskara (company_edits): mają pierwszeństwo przed danymi automatycznymi. null = brak zmian ręcznych. */
  manual: ManualData | null;
  /** Skąd dane z Facebooka (tylko firmy z profilem FB). Ręczne potwierdzenie nie jest weryfikacją Meta. */
  facebook_provenance: FacebookProvenance | null;
  /** Okazja Facebook-only (bez leada): stan tożsamości, zgodność i stan wiadomości. Nic nie wysyła. */
  fb_opportunity: FbOpportunityInput | null;
  /** Czy i jak możemy się skontaktować z firmą (wyliczone; bez zapisu). */
  contact_readiness: ContactReadiness | null;
  website_invalid?: boolean;
  presence: Presence;
  discovery: { sources: string[]; evidence: string[]; confidence: string | null; last_checked: string | null };
  lead: {
    id: string;
    score: number;
    reasons: string[];
    potential_website_lead: boolean;
    recommended_service: string;
    package: string;
    price_from: number;
    human_approval: string;
    decided_by: string | null;
    decided_at: string | null;
    assessed_at: string | null;
    /** Powód decyzji zapisany w Company 360 (przy odrzuceniu). */
    decision_reason?: string | null;
  } | null;
  /** Ocena LINKARO policzona z audytu, jeszcze NIE zapisana w lead_assessments (podgląd; zapis wymaga zgody). */
  lead_preview: AuditLeadPreview | null;
  audit: {
    firm_id: string;
    status: string;
    score: number | null;
    grade: string | null;
    date: string;
    pagespeed: number | null;
    lcp: string | null;
    findings: Array<{ area: string; severity: string; text: string }>;
  } | null;
  /** Lead Intelligence PO audycie (wspólna funkcja z handoff). `lead` powyżej to ocena PRZED audytem (historia LINKARO). */
  post_audit: PostAuditIntelligence | null;
  /** Zapisana historia oceny (LINKARO, append-only): etapy przed/po audycie. null = źródło jej nie udostępnia. */
  lead_history: Array<{ phase: 'pre_audit' | 'post_audit'; score: number; reasons: string[]; package: string; price_from: number; price_source: string; audit_id: number | null; audit_score: number | null; recorded_at: string | null; recorded_by: string | null }> | null;
  /** Oś życia firmy od Discovery do raportu poprawy (stan każdego etapu z faktów; etapy umowy/projektu jeszcze bez danych). */
  timeline: Array<{ stage: TimelineStage; state: 'done' | 'current' | 'pending' | 'attention' | 'not_applicable'; at: string | null; note: string | null }>;
  pricing: { package: string | null; scope_gbp: number | null; price_from: number | null; explanation: string[]; work_items: OfferDraft['work_items']; source: string; final: boolean; policy_conflict?: string | null } | null;
  offer: { status: string; kind: 'website_audit' | 'website_build'; price_from: number | null } | null;
  pipeline: { discovery: string; human_approval: string; audit: string; pricing: string; offer: string; outreach: string };
  funnel?: FunnelFacts | null;
  flags: string[];
  conflicts: string[];
  /** Priorytet jakościowy i wstrzymanie przez dostępność (wyliczane, bez zapisu). */
  opportunity?: Opportunity;
  removed?: Removal | null;
  /** NASTĘPNA AKCJA wyliczona z powyższych faktów (bez zapisu). */
  next_action: NextAction;
}

export type TimelineStage = 'DISCOVERED' | 'LEAD' | 'APPROVED' | 'AUDITED' | 'PROPOSAL' | 'CLIENT_INTERESTED' | 'CONTRACT' | 'PROJECT' | 'WORK_COMPLETED' | 'RE_AUDIT' | 'IMPROVEMENT_REPORT';

export interface AuditLeadPreview {
  firm_id: string;
  tidyrow_lead_score: number;
  lead_reasons: string[];
  recommended_service: string;
  recommended_package: string;
  estimated_price_from: number;
  qualified: boolean;
  action: string;
}

export interface Company360Report {
  generated_at: string;
  source_mode: LinkaroSource['mode'];
  totals: Record<string, number>;
  search_budget: LinkaroSource['search_budget'] | null;
  auto_send: unknown;
  sources_status: SourceStatus[];
  records: Company360[];
}

const BLOCKED_HOST = /(^|\.)(hotmail\.[a-z.]+|outlook\.[a-z.]+|live\.[a-z.]+|gmail\.com|googlemail\.com|yahoo\.[a-z.]+|icloud\.com|aol\.[a-z.]+|btinternet\.com|sky\.com|facebook\.com|fb\.com|instagram\.com|linktr\.ee|google\.[a-z.]+|business\.site|yell\.com|treatwell\.co\.uk|booksy\.com|fresha\.com|checkatrade\.com|wix\.com|wixsite\.com|squarespace\.com|godaddysites\.com|companieshouse\.gov\.uk|find-and-update\.company-information\.service\.gov\.uk)$/;

const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);
const iso = (value: unknown): string | null => (value instanceof Date ? value.toISOString() : str(value));

export function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    const host = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, '');
    return host.includes('.') && !BLOCKED_HOST.test(host) ? host : null;
  } catch {
    return null;
  }
}

/** Kanoniczny numer CH: wielkie litery, bez spacji; same cyfry dopełnione zerami do 8. */
export function normalizeCh(raw: unknown): string | null {
  const value = str(raw)?.toUpperCase().replace(/\s+/g, '') ?? null;
  if (!value || !/^[A-Z0-9]{1,8}$/.test(value)) return null;
  return /^\d+$/.test(value) ? value.padStart(8, '0') : value;
}

/** Ten sam identyfikator co w LINKARO (approved-leads-export.stableFirmId) – lead zaimportowany do Tidyrow. */
export function stableFirmId(identityKey: string): string {
  const bytes = createHash('sha1').update(`linkaro-growth-v2:${identityKey}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

class UnionFind {
  private readonly parent = new Map<string, string>();
  find(x: string): string {
    if (!this.parent.has(x)) this.parent.set(x, x);
    const p = this.parent.get(x)!;
    if (p === x) return x;
    const root = this.find(p);
    this.parent.set(x, root);
    return root;
  }
  union(a: string, b: string): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
  nodes(): string[] {
    return [...this.parent.keys()];
  }
}

interface TidyrowFirm { firm_id: string; company_name: string; website: string; website_status: string; origin: string; source_code: string; source_missing: number; city: string | null; postcode: string | null }
interface LatestAudit { firm_id: string; audit_id: number; audit_status: string; audit_score: number | null; audit_grade: string | null; audit_date: string; facts: string | null }
interface ReviewEntry { lead_id: string; status: string; track: 'website_audit' | 'website_build'; firm: { firm_id: string | null }; draft_offer: { status?: string; price_from_gbp?: number | null } | null }

export function buildCompany360(source: LinkaroSource, db: DatabaseSync, options: { reviews?: ReviewEntry[]; auditLeads?: AuditLeadPreview[]; now?: () => Date; messageConfig?: MessageConfig } = {}): Company360Report {
  const nextInputs = new Map<string, { input: NextActionInput; firmId: string | null; contact: ContactAuto }>();
  const verifications = loadVerifications(db);
  const firms = db.prepare('SELECT firm_id, company_name, website, website_status, origin, source_code, source_missing, city, postcode FROM firms').all() as unknown as TidyrowFirm[];
  const aliases = db.prepare('SELECT alias_firm_id, firm_id FROM firm_aliases').all() as Array<{ alias_firm_id: string; firm_id: string }>;
  const latest = new Map((db.prepare(
    `SELECT l.firm_id, l.audit_id, l.audit_status, a.audit_score, a.audit_grade, l.audit_date, a.facts FROM audit_latest l JOIN audits a ON a.audit_id = l.audit_id`,
  ).all() as unknown as LatestAudit[]).map((row) => [row.firm_id, row]));
  const offers = new Map(buildOfferDrafts(db).map((offer) => [offer.firm_id, offer]));
  const contracts = contractSummaries(db);
  // Stan kolejki i zgłoszone prace: pipeline pokazuje faktyczny etap (np. audyt nieudany), a nie domyślne „queued”.
  const queue = new Map((db.prepare('SELECT firm_id, stage, state, attempts, last_error, audit_id FROM audit_queue').all() as Array<{ firm_id: string; stage: string; state: string; attempts: number; last_error: string | null; audit_id: number | null }>).map((row) => [row.firm_id, row]));
  const workDone = new Map((db.prepare(
    `SELECT w.firm_id, MAX(w.completed_at) AS completed_at,
            (SELECT MAX(a.audit_date) FROM audits a WHERE a.firm_id = w.firm_id AND a.audit_score IS NOT NULL) AS last_scored
       FROM work_completions w GROUP BY w.firm_id`,
  ).all() as Array<{ firm_id: string; completed_at: string; last_scored: string | null }>).map((row) => [row.firm_id, row]));
  const reviews = new Map((options.reviews ?? []).map((review) => [review.lead_id, review]));
  const draftRows = new Map<string, StoredDraft[]>();
  for (const row of db.prepare('SELECT company_key, kind, status, updated_at FROM message_drafts').all() as unknown as StoredDraft[]) {
    draftRows.set(row.company_key, [...(draftRows.get(row.company_key) ?? []), row]);
  }
  const nowIso = (options.now?.() ?? new Date()).toISOString();
  const previews = new Map((options.auditLeads ?? []).map((preview) => [preview.firm_id, preview]));

  const uf = new UnionFind();
  const node = (kind: string, id: string) => `${kind}:${id}`;
  const companiesById = new Map(source.companies.map((row) => [String(row.id), row]));
  const candidatesById = new Map(source.candidates.filter((row) => row.name !== '(zredukowano)').map((row) => [String(row.id), row]));
  const firmsById = new Map(firms.map((firm) => [firm.firm_id, firm]));
  const aliasTarget = new Map(aliases.map((alias) => [alias.alias_firm_id, alias.firm_id]));
  const resolveFirm = (id: string) => aliasTarget.get(id) ?? id;

  const linkCh = (n: string, raw: unknown) => { const ch = normalizeCh(raw); if (ch) uf.union(n, node('ch', ch)); };
  for (const [id, company] of companiesById) { const n = node('company', id); uf.find(n); linkCh(n, company.company_number); }
  for (const [id, candidate] of candidatesById) {
    const n = node('candidate', id);
    uf.find(n);
    linkCh(n, candidate.company_number);
    const promoted = str(candidate.promoted_company_id);
    if (promoted && companiesById.has(promoted)) uf.union(n, node('company', promoted));
  }
  for (const firm of firms) {
    if (firm.source_missing) continue;
    const n = node('firm', firm.firm_id);
    uf.find(n);
    if (companiesById.has(firm.firm_id)) uf.union(n, node('company', firm.firm_id));
    if (candidatesById.has(firm.firm_id)) uf.union(n, node('candidate', firm.firm_id));
  }
  for (const alias of aliases) {
    const target = node('firm', alias.firm_id);
    if (companiesById.has(alias.alias_firm_id)) uf.union(target, node('company', alias.alias_firm_id));
    if (candidatesById.has(alias.alias_firm_id)) uf.union(target, node('candidate', alias.alias_firm_id));
  }
  const leadFirm = new Map<string, string>();
  for (const lead of source.leads) {
    const id = String(lead.id);
    const n = node('lead', id);
    uf.find(n);
    linkCh(n, lead.ch_number);
    const company = str(lead.company_id);
    if (company && companiesById.has(company)) uf.union(n, node('company', company));
    const candidate = str(lead.candidate_id);
    if (candidate && candidatesById.has(candidate)) uf.union(n, node('candidate', candidate));
    const firmId = str(lead.tidyrow_firm_id) ?? (str(lead.identity_key) && str(lead.website) ? stableFirmId(String(lead.identity_key)) : null);
    const resolved = firmId ? resolveFirm(firmId) : null;
    if (resolved && firmsById.has(resolved)) {
      uf.union(n, node('firm', resolved));
      leadFirm.set(id, resolved);
    }
  }

  // Domena: łączy tylko bez sprzeczności; inaczej konflikt do decyzji człowieka.
  const domainOwners = new Map<string, Set<string>>();
  const addDomain = (n: string, url: unknown) => {
    const host = hostOf(str(url));
    if (!host) return;
    domainOwners.set(host, (domainOwners.get(host) ?? new Set()).add(n));
  };
  // Tylko strona WWW: companies.domain w LINKARO to domena adresu e-mail (np. hotmail.co.uk), nie tożsamość firmy.
  for (const [id, company] of companiesById) addDomain(node('company', id), company.website);
  for (const [id, candidate] of candidatesById) if (candidate.finding_level === 'confirmed' || candidate.finding_level === 'probable') addDomain(node('candidate', id), candidate.finding_url);
  for (const firm of firms) if (!firm.source_missing) addDomain(node('firm', firm.firm_id), firm.website);
  for (const lead of source.leads) addDomain(node('lead', String(lead.id)), lead.website);

  const membersOf = () => {
    const groups = new Map<string, string[]>();
    for (const n of uf.nodes()) groups.set(uf.find(n), [...(groups.get(uf.find(n)) ?? []), n]);
    return groups;
  };
  const conflicts = new Map<string, string[]>();
  const addConflict = (root: string, text: string) => conflicts.set(root, [...(conflicts.get(root) ?? []), text]);
  for (const [host, owners] of domainOwners) {
    const roots = [...new Set([...owners].map((owner) => uf.find(owner)))];
    if (roots.length < 2) continue;
    if (roots.length > 3) continue; // domena współdzielona przez wiele firm (np. sieć) – nie łączy i nie alarmuje
    const groups = membersOf();
    const chs = new Set(roots.flatMap((root) => (groups.get(root) ?? []).filter((m) => m.startsWith('ch:'))));
    const companies = new Set(roots.flatMap((root) => (groups.get(root) ?? []).filter((m) => m.startsWith('company:'))));
    if (chs.size > 1 || companies.size > 1) {
      for (const root of roots) addConflict(root, `wspólna domena ${host} z inną firmą (różne numery CH lub rekordy LINKARO) – możliwy duplikat`);
    } else {
      for (const root of roots.slice(1)) uf.union(roots[0]!, root);
    }
  }

  const groups = membersOf();
  const records: Company360[] = [];
  for (const [root, members] of groups) {
    const ids = (kind: string) => members.filter((m) => m.startsWith(`${kind}:`)).map((m) => m.slice(kind.length + 1)).sort();
    const companyIds = ids('company');
    const candidateIds = ids('candidate');
    const leadIds = ids('lead');
    const firmIds = ids('firm');
    const chNumbers = ids('ch');
    if (!companyIds.length && !candidateIds.length && !leadIds.length && !firmIds.length) continue;

    const companies = companyIds.map((id) => companiesById.get(id)!);
    const candidates = candidateIds.map((id) => candidatesById.get(id)!);
    const leads = leadIds.map((id) => source.leads.find((lead) => String(lead.id) === id)!).sort((a, b) => Number(b.tidyrow_lead_score ?? 0) - Number(a.tidyrow_lead_score ?? 0));
    const groupFirms = firmIds.map((id) => firmsById.get(id)!);
    const company = companies[0] ?? null;
    const candidate = candidates[0] ?? null;
    const rawLead = leads[0] ?? null;
    const firm = groupFirms.find((item) => latest.has(item.firm_id)) ?? groupFirms[0] ?? null;
    const recordConflicts = [...(conflicts.get(root) ?? [])];
    if (companyIds.length > 1) recordConflicts.push(`${companyIds.length} rekordy LINKARO dla tej samej firmy (duplikat do scalenia)`);
    if (chNumbers.length > 1) recordConflicts.push(`różne numery Companies House: ${chNumbers.join(', ')}`);
    if (groupFirms.filter((item) => latest.has(item.firm_id)).length > 1) recordConflicts.push('kilka audytów Tidyrow dla tej samej firmy');

    const website = str(company?.website) ?? (firm?.website ?? null) ?? str(rawLead?.website) ?? (['confirmed', 'probable'].includes(String(candidate?.finding_level)) ? str(candidate?.finding_url) : null);
    // Firma bez strony: nowe szanse wycenia publiczny cennik; zapisana historia oceny (lead_history) zostaje bez zmian.
    const lead = rawLead && !website ? { ...rawLead, recommended_package: NEW_SITE_PACKAGE.id, estimated_price_from: NEW_SITE_PACKAGE.priceFromGbp } : rawLead;
    const facebook = str(company?.facebook_url) ?? str(lead?.facebook);
    const finding = company?.finding_level ? company : candidate?.finding_level ? candidate : null;
    const presence: Presence = website && facebook ? 'WEBSITE + FACEBOOK' : website ? 'WEBSITE ONLY' : facebook ? 'FACEBOOK ONLY' : 'UNKNOWN';

    const audit = firm ? latest.get(firm.firm_id) ?? null : null;
    const leadPreview = !lead && firm ? previews.get(firm.firm_id) ?? null : null;
    let facts: AuditFacts | null = null;
    try { facts = audit?.facts ? (JSON.parse(audit.facts) as AuditFacts) : null; } catch { facts = null; }
    const offer = firm ? offers.get(firm.firm_id) ?? null : null;
    const review = lead ? reviews.get(String(lead.id)) ?? null : null;

    const approval = lead ? String(lead.approval_status) : company ? 'not_required (LINKARO)' : 'not_assessed';
    // 'unknown' z LINKARO znaczy „nie oceniano” – nie kasuje oceny Tidyrow dla tej samej strony (np. tuż po promocji leada).
    const host = (url: string): string => url.toLowerCase().replace(/^https?:\/\/(www\.)?/, '').split(/[/?#]/)[0]!;
    const companyStatus = str(company?.website_status);
    const keepFirmStatus = lead && companyStatus === 'unknown' && firm?.website_status && website && firm.website && host(firm.website) === host(website);
    // Tak samo „brak strony” potwierdzony na leadzie: dopóki firma nie ma żadnego adresu, 'unknown' go nie zastępuje.
    const keepNoSite = Boolean(lead && !lead.website) && !website && companyStatus === 'unknown';
    const websiteStatus = (keepFirmStatus ? firm.website_status : keepNoSite ? null : companyStatus) ?? (firm ? firm.website_status : null) ?? (lead ? (lead.website ? 'found' : 'WEBSITE_NOT_FOUND') : null) ?? (candidate ? String(candidate.status) : 'unknown');
    const buildTrack = Boolean(lead && !lead.website);
    // Oferta gotowa tylko po HUMAN_APPROVAL (lead zatwierdzony przez człowieka). Wycena historycznych audytów bez akceptacji to tylko szkic.
    const approved = lead?.approval_status === 'approved';
    const preAudit = lead ? { score: Number(lead.tidyrow_lead_score), reasons: (lead.lead_reasons as string[] | undefined) ?? [], package: String(lead.recommended_package), price_from: Number(lead.estimated_price_from), recommended_service: String(lead.recommended_service), basis: str(lead.basis) } : null;
    // Własna firma (Tidyrow): audyt bez oceny sprzedażowej (brak leada, wyceny i oferty).
    const ownCompany = isOwnWebsite(firm?.website ?? website);
    const postAudit = firm && audit && !ownCompany ? postAuditIntelligence(db, firm.firm_id, { preAudit, offer, hasFacebook: Boolean(str(company?.facebook_url) ?? str(lead?.facebook)) }) : null;
    // Cena z audytu liczy się tylko dla audytu kompletnego (ta sama reguła co handoff).
    const pricedAudit = postAudit?.state === 'final';
    const offerReady = approved && (pricedAudit || buildTrack);
    const queued = firm ? queue.get(firm.firm_id) ?? null : null;
    const AUDIT_PROBLEM = new Set(['unreachable', 'blocked_robots', 'unsafe', 'error']);
    function auditStage(): string {
      if (queued?.state === 'failed') return `failed after ${queued.attempts} attempt(s)${queued.last_error ? `: ${queued.last_error.slice(0, 120)}` : ''}`;
      if (queued?.state === 'leased') return 'running';
      // Etap PageSpeed tego samego audytu to nie re-audyt: wynik (i cena) nie są jeszcze ostateczne.
      if (audit && queued?.state === 'queued' && queued.stage === 'pagespeed' && queued.audit_id === audit.audit_id) return 'in progress: PageSpeed stage pending (score not final)';
      if (audit) return `done (${audit.audit_status})${queued?.state === 'queued' ? ' · re-audit queued' : ''}`;
      if (buildTrack) return 'not needed (no website)';
      if (queued?.state === 'queued') return 'queued';
      if (firm) return 'not queued (run audit)';
      if (approved && website) return 'awaiting handoff';
      return website ? 'not in Tidyrow' : 'n/a';
    }
    const work = firm ? workDone.get(firm.firm_id) ?? null : null;
    const recordKey = companyIds[0] ? `company:${companyIds[0]}` : candidateIds[0] ? `candidate:${candidateIds[0]}` : leadIds[0] ? `lead:${leadIds[0]}` : `firm:${firmIds[0]}`;
    const drafts = currentDrafts(historyKeys(recordKey, { ch_number: null, linkaro_company_ids: companyIds, candidate_ids: candidateIds, lead_ids: leadIds, tidyrow_firm_ids: firmIds })
      .flatMap((key) => draftRows.get(key) ?? []));
    const deal = firmIds.map((id) => contracts.get(id)).find(Boolean) ?? null;
    const signed = deal?.state === 'CLIENT_ACCEPTED';
    function timelineFor(): Company360['timeline'] {
      type Step = Company360['timeline'][number];
      const step = (stage: TimelineStage, state: Step['state'], at: string | null = null, note: string | null = null): Step => ({ stage, state, at, note });
      // Pierwsze pojawienie się firmy: najwcześniejsza data, żeby późniejsze powiązanie z LINKARO jej nie nadpisało.
      const found = [
        { at: iso(candidate?.created_at), note: 'kandydat' },
        { at: iso(company?.created_at), note: 'LINKARO' },
        { at: iso(lead?.assessed_at), note: firm ? 'Tidyrow' : null },
      ].filter((entry) => entry.at).sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!))[0];
      const discoveredAt = found?.at ?? null;
      const reaudited = Boolean(work && work.last_scored && work.last_scored > work.completed_at);
      const steps: Step[] = [
        step('DISCOVERED', candidate || company || lead ? 'done' : firm ? 'done' : 'pending', discoveredAt, found ? found.note : company ? 'LINKARO' : candidate ? 'kandydat' : firm ? 'Tidyrow' : null),
        step('LEAD', lead ? 'done' : company ? 'not_applicable' : 'pending', iso(lead?.assessed_at)),
        step('APPROVED', approved ? 'done' : lead?.approval_status === 'rejected' ? 'not_applicable' : lead ? 'current' : company ? 'not_applicable' : 'pending', iso(lead?.decided_at), lead?.decided_by ? String(lead.decided_by) : null),
        step('AUDITED', buildTrack ? 'not_applicable' : postAudit?.state === 'final' || (ownCompany && audit?.audit_status === 'ok') ? 'done' : postAudit && postAudit.state !== 'no_audit' ? 'attention' : approved ? 'current' : 'pending',
          audit?.audit_date ?? null, buildTrack ? 'brak strony: bez audytu' : postAudit?.note ?? (audit ? `${audit.audit_score ?? '–'}/100` : null)),
        step('PROPOSAL', offerReady ? 'current' : 'pending', null, offerReady ? 'szkic do przeglądu (nic nie wysłano)' : null),
        step('CLIENT_INTERESTED', deal?.state ? 'done' : 'pending', deal?.events[0]?.at ?? null, deal?.state ? deal.events[0]!.by : 'outreach zatrzymany'),
        step('CONTRACT', !deal?.state || deal.state === 'CLIENT_INTERESTED' ? 'pending' : deal.state === 'CONTRACT_REJECTED' ? 'attention' : signed ? 'done' : 'current',
          deal?.state && deal.state !== 'CLIENT_INTERESTED' ? deal.state_at : null, deal?.state && deal.state !== 'CLIENT_INTERESTED' ? CONTRACT_STATE_PL[deal.state] ?? deal.state : null),
        step('PROJECT', work ? 'done' : signed ? 'current' : 'pending', deal?.work_started_at ?? null, signed ? (deal!.work_started_at ? 'prace w toku' : 'gotowy do startu') : null),
        step('WORK_COMPLETED', work ? 'done' : 'pending', work?.completed_at ?? null),
        step('RE_AUDIT', reaudited ? 'done' : work ? 'current' : 'pending', reaudited ? work!.last_scored : null),
        step('IMPROVEMENT_REPORT', reaudited ? 'current' : 'pending', null, reaudited ? 'przed/po gotowe do przeglądu' : null),
      ];
      return steps;
    }
    const pipeline = {
      discovery: candidate ? String(candidate.status) : company ? `in LINKARO (${String(company.status ?? 'company')})` : lead ? 'lead' : 'Tidyrow only',
      human_approval: lead ? String(lead.approval_status).toUpperCase() : leadPreview ? (leadPreview.qualified ? 'awaiting lead import' : 'not qualified') : 'n/a',
      audit: auditStage(),
      pricing: pricedAudit ? 'proposal' : postAudit && postAudit.state !== 'no_audit' ? 'needs human' : lead ? 'lead intelligence (wstępna)' : 'n/a',
      offer: review?.status ?? (offerReady ? 'DRAFT_REQUIRES_HUMAN_APPROVAL' : pricedAudit ? 'price draft (no HUMAN_APPROVAL)' : 'none'),
      outreach: 'not_started',
    };

    const reasons = (lead?.lead_reasons as string[] | undefined) ?? [];
    const flags: string[] = [];
    if (lead?.approval_status === 'pending') flags.push('HUMAN_APPROVAL_PENDING');
    if (reasons.includes('WEBSITE_NOT_FOUND') || (lead && !lead.website)) flags.push('WEBSITE_NOT_FOUND');
    if (presence === 'FACEBOOK ONLY' || reasons.includes('FACEBOOK_ONLY')) flags.push('FACEBOOK_ONLY');
    if (reasons.includes('WEAK_WEBSITE') || (audit?.audit_score != null && audit.audit_score < 50)) flags.push('WEAK_WEBSITE');
    if (Number(lead?.tidyrow_lead_score ?? 0) >= 70) flags.push('HIGH_LEAD_SCORE');
    if (audit) flags.push('AUDIT_COMPLETED');
    if (offerReady) flags.push('OFFER_READY');
    else if (pricedAudit) flags.push('PRICE_DRAFT_NO_APPROVAL');
    if (recordConflicts.length) flags.push('CONFLICT');
    // Kolejka pracy (recovery): co utknęło i wymaga działania.
    // Audyt częściowy (np. PageSpeed bez wyniku) też wymaga działania: brak rekomendacji końcowej, dopóki ktoś nie ponowi audytu.
    if (queued?.state === 'failed' || (audit && AUDIT_PROBLEM.has(audit.audit_status)) || postAudit?.state === 'audit_incomplete' || (firm && !audit && !queued && !buildTrack)) flags.push('AUDIT_NEEDS_ATTENTION');
    if (approved && website && !firm) flags.push('AWAITING_HANDOFF');
    if (approved && firm && !audit && queued && queued.state !== 'failed') flags.push('AUDIT_IN_PROGRESS');
    if (work && (!work.last_scored || work.last_scored <= work.completed_at)) flags.push('REAUDIT_DUE');

    const sources = [...new Set([
      ...companies.map((row) => `linkaro:${String(row.source_code)}`),
      ...candidates.map((row) => `discovery:${String(row.source_code)}`),
      ...leads.flatMap((row) => (row.sources as string[] | undefined) ?? []),
      ...groupFirms.map((row) => `tidyrow:${row.origin}`),
    ])];
    const evidence = [
      ...(chNumbers.length ? [`Companies House ${chNumbers.join(', ')}`] : []),
      ...(finding ? [`strona ${String(finding.finding_url)}: ${String(finding.finding_level)} (wynik ${String(finding.finding_score)}, ${String(finding.finding_source)})`] : []),
      ...(company?.website_source_url ? [`strona z: ${String(company.website_source_url)}`] : []),
      ...candidates.map((row) => `kandydat ${String(row.source_code)}: ${String(row.status)}${row.source_url ? ` (${String(row.source_url)})` : ''}`),
      ...(lead?.basis ? [`Lead Intelligence: ${String(lead.basis)}`] : []),
    ];
    const lastChecked = [iso(finding?.finding_checked_at), iso(company?.updated_at), iso(candidate?.updated_at), iso(lead?.assessed_at), audit?.audit_date ?? null]
      .filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;

    const reportStatus = drafts.get('before_after')?.status ?? null;
    // Umowa firmy bez strony jest zapisana pod kluczem rekordu (bez wpisu w Tidyrow).
    const contractFirm = [...firmIds, ...historyKeys(recordKey, { ch_number: null, linkaro_company_ids: companyIds, candidate_ids: candidateIds, lead_ids: leadIds, tidyrow_firm_ids: firmIds })].find((id) => contracts.has(id)) ?? null;
    const ownBa = work && firm && !contractFirm ? beforeAfter(db, firm.firm_id) : null;
    const nextInput: NextActionInput = {
      now: nowIso,
      conflicts: recordConflicts,
      own_company: ownCompany,
      lead: lead ? { status: String(lead.approval_status), score: lead.tidyrow_lead_score == null ? null : Number(lead.tidyrow_lead_score), decided_at: iso(lead.decided_at), assessed_at: iso(lead.assessed_at) } : null,
      website: Boolean(website),
      build_track: buildTrack,
      in_tidyrow: Boolean(firm),
      audit: audit ? { status: audit.audit_status, score: audit.audit_score, grade: audit.audit_grade, date: audit.audit_date } : null,
      queue: queued ? { state: queued.state, stage: queued.stage, attempts: queued.attempts, last_error: queued.last_error } : null,
      post_audit: postAudit?.state ?? null,
      offer_ready: offerReady,
      package: postAudit?.state === 'final' ? postAudit.package ?? null : lead ? String(lead.recommended_package) : null,
      price_from: postAudit?.state === 'final' ? postAudit.price_from ?? null : lead ? Number(lead.estimated_price_from) : null,
      proposal_status: drafts.get(buildTrack ? 'website_build' : 'proposal')?.status ?? null,
      report_status: reportStatus,
      work: work ? { completed_at: work.completed_at, last_scored: work.last_scored } : null,
      own_comparison: ownBa ? { before: ownBa.before?.score ?? null, before_grade: ownBa.before?.grade ?? null, after: ownBa.after?.score ?? null, after_grade: ownBa.after?.grade ?? null, blocked: ownBa.after_blocked?.reason ?? null } : null,
      contract: contractFirm ? contractProgress(db, contractFirm, reportStatus === 'APPROVED', firmIds) : null,
    };
    const next = nextAction(nextInput);
    nextInputs.set(recordKey, {
      input: nextInput, firmId: firm?.firm_id ?? null,
      contact: {
        email_status: str(company?.verification_status), updated_at: iso(company?.updated_at) ?? iso(lead?.assessed_at),
        facebook_source: str(company?.facebook_url) ? 'linkaro' : 'lead', website_source: company?.website ? 'linkaro' : firm ? 'tidyrow' : 'lead',
        website_level: finding ? String(finding.finding_level) : firm ? firm.website_status : null,
        audit_form: facts && audit ? { found: Boolean((facts as { form?: boolean }).form), page: (facts as { form_source?: string | null }).form_source ?? null, at: audit.audit_date } : null,
      },
    });
    records.push({
      key: recordKey,
      next_action: next,
      name: {
        legal: str(company?.name) ?? str(candidate?.name) ?? str(lead?.display_name) ?? firm?.company_name ?? '?',
        trading: str(company?.trading_name) ?? (firm && firm.company_name !== (str(company?.name) ?? str(candidate?.name)) ? firm.company_name : null),
      },
      category: str(company?.industry_label),
      ids: { ch_number: chNumbers[0] ?? null, linkaro_company_ids: companyIds, candidate_ids: candidateIds, lead_ids: leadIds, tidyrow_firm_ids: firmIds, aliases: aliases.filter((alias) => firmIds.includes(alias.firm_id)).map((alias) => alias.alias_firm_id) },
      contact: {
        website,
        website_status: websiteStatus,
        verification: finding ? {
          url: str(finding.finding_url),
          level: String(finding.finding_level),
          score: Number(finding.finding_score),
          source: String(finding.finding_source),
          checked_at: iso(finding.finding_checked_at),
          hard: Array.isArray(finding.finding_hard) ? (finding.finding_hard as unknown[]).map(String) : [],
          blockers: Array.isArray(finding.finding_blockers) ? (finding.finding_blockers as unknown[]).map(String) : [],
        } : null,
        facebook,
        instagram: str(company?.instagram_url),
        email: str(company?.email),
        phone: str(company?.phone),
        location: [str(company?.city) ?? str(candidate?.city) ?? firm?.city ?? null, str(company?.postcode) ?? str(candidate?.postcode) ?? firm?.postcode ?? null].filter(Boolean).join(', ') || null,
        address: str(company?.address_line),
        country: str(company?.country_code),
        contact_form: str(company?.contact_form_url),
        preferred_contact: str(company?.preferred_contact),
        town: str(company?.city) ?? str(candidate?.city) ?? firm?.city ?? null,
        postcode: str(company?.postcode) ?? str(candidate?.postcode) ?? firm?.postcode ?? null,
      },
      manual: null,
      facebook_provenance: null,
      fb_opportunity: null,
      linkaro_values: companyIds.length === 1 && company ? linkaroValuesOf(company) : null,
      data_target: null,
      contact_readiness: null,
      presence,
      discovery: { sources, evidence, confidence: finding ? String(finding.finding_level) : lead ? String(lead.basis ?? '') || null : null, last_checked: lastChecked },
      lead_preview: leadPreview,
      lead: lead ? {
        id: String(lead.id),
        score: Number(lead.tidyrow_lead_score),
        reasons,
        potential_website_lead: Boolean(lead.potential_tidyrow_website_lead),
        recommended_service: String(lead.recommended_service),
        package: String(lead.recommended_package),
        price_from: Number(lead.estimated_price_from),
        human_approval: String(lead.approval_status),
        decided_by: str(lead.decided_by),
        decided_at: iso(lead.decided_at),
        assessed_at: iso(lead.assessed_at),
      } : null,
      audit: audit && firm ? {
        firm_id: firm.firm_id,
        status: audit.audit_status,
        score: audit.audit_score,
        grade: audit.audit_grade,
        date: audit.audit_date,
        pagespeed: typeof facts?.pagespeed_mobile?.score === 'number' ? facts.pagespeed_mobile.score : null,
        lcp: str(facts?.pagespeed_mobile?.lcp),
        findings: facts ? findingsFor(facts).slice(0, 8) : [],
      } : null,
      post_audit: postAudit,
      lead_history: !lead ? [] : source.lead_history === undefined ? null : source.lead_history.filter((row) => String(row.lead_id) === String(lead.id)).map((row) => ({
        phase: row.phase === 'post_audit' ? 'post_audit' as const : 'pre_audit' as const, score: Number(row.score), reasons: (row.reasons as string[] | null) ?? [], package: String(row.package),
        price_from: Number(row.price_from), price_source: String(row.price_source), audit_id: row.audit_id == null ? null : Number(row.audit_id),
        audit_score: row.audit_score == null ? null : Number(row.audit_score), recorded_at: iso(row.recorded_at), recorded_by: str(row.recorded_by),
      })),
      timeline: timelineFor(),
      pricing: pricedAudit && offer ? {
        package: offer.package?.id ?? null,
        scope_gbp: offer.scope_gbp,
        price_from: offer.price_from_gbp,
        explanation: offer.rationale,
        work_items: offer.work_items,
        source: postAudit!.price_source.label,
        final: true,
        policy_conflict: pricingConflict(offer.package?.id, offer.price_from_gbp),
      } : lead ? { package: String(lead.recommended_package), scope_gbp: null, price_from: Number(lead.estimated_price_from), explanation: [postAudit?.note ?? 'wycena wstępna z Lead Intelligence (bez audytu)'], work_items: [], source: 'Lead Intelligence przed audytem (wstępna)', final: false, policy_conflict: pricingConflict(String(lead.recommended_package), Number(lead.estimated_price_from)) } : null,
      offer: offerReady ? { status: 'DRAFT_REQUIRES_HUMAN_APPROVAL', kind: buildTrack ? 'website_build' : 'website_audit', price_from: pricedAudit ? offer?.price_from_gbp ?? null : lead ? Number(lead.estimated_price_from) : null } : null,
      pipeline,
      flags,
      conflicts: recordConflicts,
      funnel: null,
    });
  }

  records.sort((a, b) => (b.lead?.score ?? -1) - (a.lead?.score ?? -1) || a.name.legal.localeCompare(b.name.legal));
  // Ręczne dane firmy (company_edits) mają pierwszeństwo przed automatem; potem Communication Review szkiców ofert czekających na decyzję.
  const messageConfig = options.messageConfig ?? { claimUrl: null, senderName: 'Tidyrow' };
  // Źródło prawdy: dziennik LINKARO (company_manual_edits); lokalne company_edits zostają jako historyczny audit trail.
  const linkaroNow = new Map(source.companies.map((company) => [String(company.id), company]));
  const editIndex = mergeEditIndex(loadCompanyEdits(db), linkaroEditRows(source.manual_edits, linkaroNow));
  // Sprzeciw i historia wysyłek z LINKARO po każdym powiązanym id oraz po obu adresach (z LINKARO i faktycznym).
  const lower = (value: unknown) => (typeof value === 'string' ? value.trim().toLowerCase() : '');
  const markLinkaro = (record: Company360) => {
    const ids = new Set(record.ids.linkaro_company_ids);
    const emails = new Set([lower(record.contact.email), ...source.companies.filter((row) => ids.has(String(row.id))).map((row) => lower(row.email))].filter(Boolean));
    // Historia należy do firmy, nie do adresu: także inny wiersz z tym samym numerem spółki.
    const numbers = new Set(source.companies.filter((row) => ids.has(String(row.id))).map((row) => lower(row.company_number)).concat(lower(record.ids.ch_number)).filter(Boolean));
    const linked = source.companies.filter((row) => ids.has(String(row.id)) || emails.has(lower(row.email)) || numbers.has(lower(row.company_number)));
    record.linkaro_hold = linked.some((row) => row.contact_hold === true || row.outreach_status === 'SUPPRESSED');
    record.linkaro_contacted = linkaroContacted(linked);
    record.origin = originOf(source.companies.find((row) => ids.has(String(row.id))));
  };
  // Ustawione zanim cokolwiek zbuduje wiadomość albo okno przeglądu; po ręcznych poprawkach liczone ponownie.
  records.forEach(markLinkaro);
  for (const record of records) {
    const pending = nextInputs.get(record.key);
    if (!pending) continue;
    let input = pending.input;
    const manual = editIndex.size ? applyManualData(record, editsFor(editIndex, anchorsOf(record.key, record.ids))) : null;
    if (manual) input = { ...input, website: Boolean(record.contact.website), manual_website: manual.website_state, manual_website_at: manual.fields.website?.at ?? null };
    if (manual) markLinkaro(record);
    record.website_invalid = isBrokenWebsite(record.contact.website);
    input = { ...input, website_invalid: record.website_invalid };
    const target = linkaroTarget(record);
    record.data_target = target.ok ? { mode: 'LINKARO', reason: `Zapis do LINKARO (firma ${target.company_id}).` } : { mode: target.local ? 'LOCAL_PENDING_SYNC' : 'NEEDS_IDENTITY_REVIEW', reason: target.reason };
    if (manual && target.ok) {
      // Automat znalazł inną wartość niż ręczna (konflikt w LINKARO): pokazujemy obie, decyzja należy do człowieka.
      for (const [field, value] of Object.entries(automaticConflicts(source.contact_conflicts, target.company_id, manual.fields)) as Array<[EditableField, string]>) {
        const entry = manual.fields[field];
        if (entry) entry.auto_value = value;
      }
    }
    const checks = (verifications.get(record.key) ?? []).filter((check) => record.contact[check.field] === check.value);
    const siteCheck = checks.find((check) => check.field === 'website');
    if (siteCheck?.status === 'VERIFIED' && record.contact.website_status !== 'verified_manual') record.contact.website_status = 'verified_auto';
    if (siteCheck?.status === 'INVALID') record.contact.website_status = 'broken';
    record.contact_readiness = contactReadiness(withChecks(contactInputOf(record, pending.contact), checks));
    // Ręcznie podana strona jest zadaniem dla człowieka dopiero, gdy system ją sprawdził i nie potrafił potwierdzić.
    // Strona WWW sprawdza automat (także ręcznie wpisana). Zadanie dla człowieka tylko przy prawdziwym konflikcie dowodów.
    const websiteConflict = siteCheck?.status === 'AMBIGUOUS' && siteCheck.reason.startsWith(CONFLICT_PREFIX) ? siteCheck.reason.slice(CONFLICT_PREFIX.length) : null;
    input = { ...input, manual_website: input.manual_website === 'VERIFIED_MANUAL' ? input.manual_website : null, website_conflict: websiteConflict };
    // Contact Readiness liczy się dla Następnej akcji tylko w procesie sprzedaży (lead), bez zalewania kolejki pozostałymi firmami.
    if (record.lead) {
      const evidence = sendEvidenceOf(db, record, options.now?.() ?? new Date());
      const emailOpen = record.contact_readiness.readiness === 'CONTACT_READY' && !evidence.email_verified;
      input = { ...input, contact: { readiness: record.contact_readiness.readiness, identity_blocked: !target.ok && !target.local ? target.reason : null,
        reason: emailOpen ? 'Wiadomość idzie na e-mail, a ten adres nie ma potwierdzenia na stronie firmy.' : record.contact_readiness.reason,
        checking: record.contact_readiness.checking ?? false,
        manual_pending: record.contact_readiness.needs_human ?? false,
        email_verified: evidence.email_verified, send_block: evidence.send_block } };
    }
    // Automat prowadzi firmę bez zgody tylko przy komplecie dowodów; to samo kryterium stosuje eksport LINKARO.
    const sure = record.lead?.human_approval === 'pending' && !record.conflicts.length && record.contact_readiness.readiness === 'CONTACT_READY'
      && (record.contact.website ? record.presence.startsWith('WEBSITE') : record.lead.reasons.includes('NO_WEBSITE'));
    input = { ...input, auto_eligible: sure, hold: currentHold(db, record.key, record.ids, options.now?.() ?? new Date()) };
    if (!record.lead) {
      const opportunity = fbOpportunityFor(db, record, input.hold ?? null, messageConfig);
      record.facebook_provenance = opportunity.provenance;
      record.fb_opportunity = opportunity.decision;
      input = { ...input, fb_opportunity: opportunity.decision };
    }
    if (record.lead) {
      const view = messagesFor(db, record, pending.firmId ? beforeAfter(db, pending.firmId) : null, messageConfig);
      const statusOf = (...kinds: string[]) => view.messages.find((item) => kinds.includes(item.kind))?.status ?? null;
      const funnel = funnelFacts(db, record.key, record.ids);
      record.funnel = funnel;
      // Wartość najpierw: dopóki klient nie poprosi o propozycję, to nie jest etap oferty.
      if (!funnel.proposal_requested) record.timeline = record.timeline.map((item) => (item.stage === 'PROPOSAL' ? { ...item, state: 'pending' as const, note: 'dopiero po prośbie klienta' } : item));
      const sentAt = facebookSentAt(db, record);
      const viaFacebook = view.messages.filter((item) => item.channel === 'facebook_manual');
      const facebook = sentAt || viaFacebook.length ? { sent_at: sentAt, consent_blocked: !sentAt && viaFacebook.some((item) => item.consent_blocked) } : null;
      input = { ...input, facebook, funnel, first_status: statusOf('website_review', 'website_build'), first_window: view.messages.find((item) => item.kind === 'website_review' || item.kind === 'website_build')?.window?.state ?? null, audit_status: statusOf('audit_report'), proposal_status: statusOf('proposal') };
      const current = view.messages.find((item) => item.kind === (funnel.proposal_requested ? 'proposal' : funnel.audit_requested ? 'audit_report' : record.contact.website ? 'website_review' : 'website_build'));
      // Brak wiadomości na tym etapie ≠ PASS.
      input = { ...input, proposal_review: current ? (current.review.verdict === 'NEEDS_REVISION' ? 'NEEDS_REVISION' : 'PASS') : null };
    }
    if (input !== pending.input) record.next_action = nextAction(input);
  }
  // Odpowiedź klienta z Client Inbox ma pierwszeństwo przed stanem sprzed odpowiedzi.
  const replies = listInbound(db, 10_000).filter((item) => item.company_key && item.brand === 'TIDYROW' && item.classification !== 'UNRELATED');
  if (replies.length) {
    for (const record of records) {
      const keys = historyKeys(record.key, record.ids);
      const latest = replies.find((item) => keys.includes(item.company_key!));
      const action = latest ? replyAction(record.next_action, latest) : null;
      // Zwrot poczty przy gotowej wiadomości na Facebooka: następny krok to Facebook, nie poprawianie adresu.
      if (action && !(latest!.classification === 'BOUNCE' && record.next_action.code === 'FACEBOOK_READY')) record.next_action = action;
    }
  }
  // Cykl życia: follow-up przygotowany po 7 pełnych dniach bez odpowiedzi albo zamknięcie sekwencji. Nic nie jest wysyłane.
  const now = options.now?.() ?? new Date();
  const contacted = new Set((db.prepare("SELECT DISTINCT company_key AS key FROM outbound_messages WHERE status = 'SENT' AND kind IN ('website_review', 'website_build') UNION SELECT DISTINCT company_key AS key FROM funnel_events WHERE event = 'FIRST_CONTACT_SENT'")
    .all() as { key: string }[]).map((row) => row.key));
  for (const record of records) {
    if (!historyKeys(record.key, record.ids).some((key) => contacted.has(key))) continue;
    const action = followUpAction(record.next_action, followUpFor(db, record, now, replies));
    if (action) record.next_action = action;
  }
  // EMAIL PRIMARY: ta sama decyzja, którą sprawdza wysyłka pierwszego kontaktu (channelOf), widoczna w next-action.
  for (const record of records) record.next_action = { ...record.next_action, channel: channelOf(db, record) };
  const reasons = db.prepare('SELECT reason FROM decision_notes WHERE company_key = ? AND reason IS NOT NULL ORDER BY id DESC LIMIT 1');
  for (const record of records) {
    if (record.lead) record.lead.decision_reason = (reasons.get(record.key) as { reason: string } | undefined)?.reason ?? null;
  }
  // Odrzucona albo usunięta: żadnej pracy, wiadomości ani wysyłki.
  for (const record of records) {
    record.removed = currentRemoval(db, record.key, record.ids);
    if (record.removed) {
      record.next_action = { ...record.next_action, code: 'REMOVED', stage: record.removed === 'REJECTED' ? 'Odrzucona' : 'Rekord usunięty', action: 'BRAK WYMAGANEJ AKCJI',
        why: 'Twoja decyzja. Można ją cofnąć przyciskiem „Przywróć”.', priority: 'COMPLETE', group: null, actor: 'brak', requires_admin: false, blocked: null };
    }
  }
  // Priorytet i dostępność: na końcu, na gotowych faktach. Wstrzymuje tylko NOWE rozmowy sprzedażowe.
  const repliedKeys = new Set(replies.map((item) => item.company_key!));
  applyCapacity(records, currentCapacity(db), (record) => historyKeys(record.key, record.ids).some((key) => repliedKeys.has(key)));
  // Semantyka zadań po wszystkich nadpisaniach akcji: suppression i historia kontaktu decydują, czy to zadanie Oskara.
  for (const record of records) {
    const { task, group } = classifyTask(record.next_action, { suppressed: Boolean(record.linkaro_hold), contacted_before: Boolean(record.linkaro_contacted) });
    record.next_action = { ...record.next_action, task, group };
  }
  const totals: Record<string, number> = { records: records.length };
  for (const flag of ['HUMAN_APPROVAL_PENDING', 'WEBSITE_NOT_FOUND', 'FACEBOOK_ONLY', 'WEAK_WEBSITE', 'HIGH_LEAD_SCORE', 'AUDIT_COMPLETED', 'OFFER_READY', 'PRICE_DRAFT_NO_APPROVAL', 'CONFLICT', 'AUDIT_NEEDS_ATTENTION', 'AWAITING_HANDOFF', 'AUDIT_IN_PROGRESS', 'REAUDIT_DUE']) {
    totals[flag] = records.filter((record) => record.flags.includes(flag)).length;
  }
  // Liczniki „pilne” i „decyzje” liczą tylko prawdziwe zadania Oskara (TASK), nie stany monitorowane.
  for (const priority of ['CRITICAL', 'ACTION_REQUIRED', 'WAITING', 'COMPLETE'] as const) {
    totals[`NEXT_${priority}`] = records.filter((record) => record.next_action.priority === priority && (priority === 'WAITING' || priority === 'COMPLETE' || record.next_action.task === 'TASK')).length;
  }
  return { generated_at: (options.now ?? (() => new Date()))().toISOString(), source_mode: source.mode, totals, search_budget: source.search_budget ?? null, auto_send: source.auto_send ?? null, sources_status: source.sources_status ?? [], records };
}

/** Odczyt LINKARO: pełne źródło (/api/company360/source) albo – na starszym obrazie – obecne endpointy (tryb częściowy). */
/** Decyzja HUMAN_APPROVAL przekazywana do LINKARO (admin). LINKARO sam odrzuca decyzje systemowe i już podjęte. */
export function linkaroLeadDecision(config: { baseUrl: string; user: string; password: string }, fetchImpl: typeof fetch = fetch) {
  const auth = `Basic ${Buffer.from(`${config.user}:${config.password}`).toString('base64')}`;
  return async (leadId: number, approve: boolean, decidedBy: string): Promise<unknown> => {
    const response = await fetchImpl(new URL(`/api/growth/leads/${leadId}/decision`, config.baseUrl), {
      method: 'POST',
      headers: { authorization: auth, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ approve, decided_by: decidedBy }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    if (!response.ok) throw new Error(body?.error?.message ?? `LINKARO answered HTTP ${response.status}`);
    return body;
  };
}

export function linkaroCompany360Fetcher(config: { baseUrl: string; user: string; password: string }, fetchImpl: typeof fetch = fetch): () => Promise<LinkaroSource> {
  const auth = `Basic ${Buffer.from(`${config.user}:${config.password}`).toString('base64')}`;
  const get = async (path: string): Promise<{ status: number; body: unknown }> => {
    const response = await fetchImpl(new URL(path, config.baseUrl), { headers: { authorization: auth, accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (response.status === 401) throw new Error('LINKARO rejected the credentials (HTTP 401)');
    return { status: response.status, body: response.ok ? await response.json() : null };
  };
  return async () => {
    const companyList = async (): Promise<Row[]> => {
      const rows: Row[] = [];
      for (let offset = 0; ; offset += 100) {
        const page = await get(`/api/companies?contact=all&source=real&limit=100&offset=${offset}`);
        if (page.status !== 200) throw new Error(`LINKARO companies answered HTTP ${page.status}`);
        const items = (page.body as { items: Row[]; total: number }).items;
        rows.push(...items);
        if (items.length < 100 || offset > 50_000) return rows;
      }
    };
    // Stan kontaktu z LINKARO (wypisanie, odbicie, blokada, odpowiedź, wysyłka). Nieodczytany = „unknown”, czyli nie wysyłamy.
    const withOutreach = async (rows: Row[]): Promise<Row[]> => {
      const res = await get('/api/outreach/states').catch(() => null);
      const items = res?.status === 200 ? (res.body as { items: Array<{ companyId: string; status: string }> }).items : null;
      const status = new Map((items ?? []).map((item) => [item.companyId, item.status]));
      return rows.map((row) => ({ ...row, outreach_status: items ? status.get(String(row.id)) : 'unknown' }));
    };
    const full = await get('/api/company360/source');
    if (full.status === 200) {
      // Stan źródeł: błąd tych odczytów nie psuje widoku (pokazujemy tylko to, co LINKARO potwierdził).
      const sources = await get('/api/growth/discovery/sources').catch(() => ({ status: 0, body: null }));
      const claims = await get('/api/admin/claims').catch(() => ({ status: 0, body: null }));
      const list = sources.status === 200 ? ((sources.body as { sources?: Array<{ id: string; state: string; reason?: string }> }).sources ?? []) : [];
      const claimsActive = claims.status === 200 ? true : claims.status === 0 ? null : false;
      const body = full.body as Omit<LinkaroSource, 'mode'>;
      // Ten widok nie zawiera historii wysyłek, a bez niej nie wolno wysłać pierwszej wiadomości: dociągamy ją z listy firm.
      const history = await companyList().then((rows) => new Map(rows.map((row) => [String(row.id), row])), () => null);
      const companies = body.companies.map((row) => {
        const sent = history?.get(String(row.id));
        return history ? { ...row, send_status: sent?.send_status, send_sent_at: sent?.send_sent_at, followup_sent_at: sent?.followup_sent_at, contact_hold: sent?.contact_hold === true || row.contact_hold === true } : { ...row, send_status: 'unknown' };
      });
      return { ...body, companies: await withOutreach(companies), sources_status: describeSources(list, claimsActive), mode: 'full' };
    }
    if (full.status !== 404) throw new Error(`LINKARO company360 answered HTTP ${full.status}`);
    const companies = await companyList();
    const leads: Row[] = [];
    for (const status of ['pending', 'approved', 'rejected']) {
      const page = await get(`/api/growth/leads?status=${status}&limit=1000`);
      if (page.status === 200) leads.push(...(page.body as { items: Row[] }).items);
    }
    return { companies: await withOutreach(companies), candidates: [], leads, mode: 'partial' };
  };
}

/** Nakłada ręczne dane na rekord (ręczne > automatyczne). Wartość automatu różna od ręcznej zostaje tylko jako informacja. */
export function applyManualData(record: Company360, edits: EditRow[]): ManualData | null {
  const c = record.contact;
  const manual = manualOverlay(edits, currentValues(record));
  if (!manual) return null;
  const f = manual.fields;
  if (f.legal_name?.value) record.name.legal = f.legal_name.value;
  if (f.ch_number) record.ids.ch_number = f.ch_number.value;
  if (f.country) c.country = f.country.value;
  if (f.contact_form) c.contact_form = f.contact_form.value;
  if (f.preferred_contact) c.preferred_contact = f.preferred_contact.value;
  if (f.trading_name) record.name.trading = f.trading_name.value;
  if (f.website) c.website = f.website.value;
  if (f.email) c.email = f.email.value;
  if (f.phone) c.phone = f.phone.value;
  if (f.facebook) c.facebook = f.facebook.value;
  if (f.instagram) c.instagram = f.instagram.value;
  if (f.address) c.address = f.address.value;
  if (f.town) c.town = f.town.value;
  if (f.postcode) c.postcode = f.postcode.value;
  c.location = [c.town, c.postcode].filter(Boolean).join(', ') || null;
  if (manual.website_state === 'MANUAL_UNVERIFIED') c.website_status = 'manual_unverified';
  if (manual.website_state === 'VERIFIED_MANUAL') c.website_status = 'verified_manual';
  record.presence = c.website && c.facebook ? 'WEBSITE + FACEBOOK' : c.website ? 'WEBSITE ONLY' : c.facebook ? 'FACEBOOK ONLY' : 'UNKNOWN';
  record.manual = manual;
  return manual;
}

interface ContactAuto { email_status: string | null; updated_at: string | null; facebook_source: 'linkaro' | 'lead'; website_source: 'linkaro' | 'tidyrow' | 'lead'; website_level: string | null; audit_form: ContactInput['audit_form'] }

/** Dokłada wyniki automatycznej weryfikacji do wartości, których dotyczą. */
export function withChecks(input: ContactInput, checks: Check[]): ContactInput {
  const next = { ...input };
  for (const check of checks) {
    const value = next[check.field];
    if (value && value.value === check.value) next[check.field] = { ...value, auto: check };
  }
  return next;
}

/** Wejście Contact Readiness: ręczne dane (z dowodem lub bez) mają pierwszeństwo; reszta z LINKARO/Tidyrow z ich statusem. */
export function contactInputOf(record: Company360, auto: ContactAuto): ContactInput {
  const c = record.contact;
  const m = record.manual?.fields ?? {};
  const pick = (field: 'email' | 'phone' | 'facebook' | 'instagram' | 'contact_form', value: string | null, source: ContactValue['source'], extra: Partial<ContactValue> = {}): ContactValue | null => {
    const manual = m[field];
    if (manual) return manual.value ? { value: manual.value, source: 'manual', verified: Boolean(manual.verified), at: manual.verified?.at ?? manual.at, evidence: manual.verified?.evidence ?? null } : null;
    return value ? { value, source, at: auto.updated_at, ...extra } : null;
  };
  const site = m.website;
  return {
    email: pick('email', c.email, 'linkaro', { status_hint: auto.email_status }),
    phone: pick('phone', c.phone, 'linkaro'),
    facebook: pick('facebook', c.facebook, auto.facebook_source),
    instagram: pick('instagram', c.instagram, 'linkaro'),
    website: site
      ? (site.value ? { value: site.value, source: 'manual', verified: record.manual?.website_state === 'VERIFIED_MANUAL', at: site.at, evidence: record.manual?.website_verification?.evidence ?? null } : null)
      : c.website ? { value: c.website, source: auto.website_source, level: auto.website_level, at: c.verification?.checked_at ?? auto.updated_at } : null,
    audit_form: site ? null : auto.audit_form,
    contact_form: pick('contact_form', c.contact_form, 'linkaro'),
    preferred: c.preferred_contact,
    address: [c.address, c.town, c.postcode].filter(Boolean).join(', ') || null,
  };
}

/** Aktualne (wyświetlane) wartości pól edytowalnych rekordu. */
export function currentValues(record: Company360): Record<EditableField, string | null> {
  const c = record.contact;
  return { legal_name: record.name.legal, trading_name: record.name.trading, ch_number: record.ids.ch_number, address: c.address, town: c.town, postcode: c.postcode,
    country: c.country, email: c.email, phone: c.phone, website: c.website, facebook: c.facebook, instagram: c.instagram, contact_form: c.contact_form, preferred_contact: c.preferred_contact };
}

/** Wartości zapisane w LINKARO (companies) – bez uzupełnień z kandydata, leada czy Tidyrow. */
function linkaroValuesOf(company: Row): Record<EditableField, string | null> {
  return { legal_name: str(company.name), trading_name: str(company.trading_name), ch_number: str(company.company_number), address: str(company.address_line),
    town: str(company.city), postcode: str(company.postcode), country: str(company.country_code), email: str(company.email), phone: str(company.phone),
    website: str(company.website), facebook: str(company.facebook_url), instagram: str(company.instagram_url), contact_form: str(company.contact_form_url),
    preferred_contact: str(company.preferred_contact) };
}


/** Okazja Facebook-only bez leada: provenance z ręcznego potwierdzenia źródła i stan wiadomości z compliance. Nic nie wysyła. */
function fbOpportunityFor(db: DatabaseSync, record: Company360, hold: NextActionInput["hold"], config: MessageConfig): { provenance: FacebookProvenance | null; decision: FbOpportunityInput | null } {
  const url = record.contact.facebook;
  if (!url) return { provenance: null, decision: null };
  const manualFb = record.manual?.fields.facebook;
  const provenance = facebookProvenance({ url, system_verified: false, manual_confirmed_url: manualFb?.verified ? manualFb.value : null, identity_conflict: false });
  const decision = facebookOpportunity({ has_website: Boolean(record.contact.website), has_email: Boolean(record.contact.email), provenance, other_conflicts: record.conflicts, held_or_contacted: hold !== null && hold !== undefined });
  if (decision.state === "NOT_APPLICABLE") return { provenance, decision: null };
  if (decision.state === "NEEDS_OSKAR") return { provenance, decision: { state: decision.state, reason: decision.reason, clearance: "NOT_CLEARED", clearance_reason: null, message_ready: false, sent_at: null } };
  const clearance = contactClearance(classifySubscriber(db, record).type);
  const fbMessage = messagesFor(db, record, null, config).messages.find((item) => item.channel === "facebook_manual");
  const messageReady = fbMessage?.status === "CONTENT_READY" && !fbMessage.consent_blocked;
  return { provenance, decision: { state: decision.state, reason: decision.reason, clearance: clearance.clearance, clearance_reason: clearance.reason ?? (messageReady ? null : "Wiadomość nie przeszła kontroli (Communication Review)."), message_ready: messageReady, sent_at: facebookSentAt(db, record) } };
}
