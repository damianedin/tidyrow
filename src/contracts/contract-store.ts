import type { DatabaseSync } from 'node:sqlite';
import { AREAS, type Area } from '../audit/scoring.js';
import type { Company360 } from '../company360/aggregate.js';
import { clientPrice } from '../company360/messages.js';
import { historyKeys } from '../company360/record-history.js';
import { beforeAfter, type BeforeAfter } from '../company360/before-after.js';
import type { MessagesView } from '../company360/message-store.js';
import { contractKey, measurementBaseline, type MeasurementBaseline } from './baseline.js';
import { NEW_SITE_ITEMS,
  applyChangeOrder, buildScopeBaseline, changeImpact, ContractError, detectNonStandard, NON_STANDARD_REASONS, openPlaceholders, renderContract, reviewNeed, sowHash, transition, validateChangeRequest,
  type AgreedScopeInput, type ChangeRequest, type ContractState, type NonStandardReason, type ReviewNeed, type StatementOfWork,
} from './contract.js';
import {
  accessRequestDraft, assertNoCredentials, ONBOARDING_ITEMS, OnboardingError, onboardingState, platformFor, validateStatus,
  type AccessStatus, type OnboardingGate, type OnboardingItem, type OnboardingState,
} from './onboarding.js';
import { improvementReport, projectState, type ProjectState } from './project.js';
import { CONTRACT_TEMPLATE, templateByHash, templateName } from './template.js';
import { currentVersions, LegalError, legalApproved, legalDocument, legalOverview, recordLegal, versionApproved, type LegalAction, type LegalStatus } from './legal.js';

/**
 * Zapis Contract Engine / Onboarding / Projekt. Wszystkie tabele tylko dopisywane (triggery blokują UPDATE/DELETE),
 * klucz = firm_id Tidyrow. Każde zdarzenie ma autora (człowiek). System niczego nie wysyła ani nie podpisuje.
 * Przegląd prawny jest jednorazowy, dla WZORU: umowa standardowa (zatwierdzony wzór + dane + zaakceptowany zakres) nie idzie do solicitora.
 * Umowa niestandardowa wymaga osobnej opinii dla tego konkretnego SOW.
 */

export type ContractAction =
  | 'client_interested' | 'accept_scope' | 'draft' | 'legal_ready' | 'legal_sent' | 'legal_result' | 'legal_approve' | 'individual_review' | 'approve_for_client' | 'reject' | 'client_accepted'
  | 'change_request' | 'change_decision' | 'access' | 'work_started' | 'deposit_paid' | 'final_paid';
export const CONTRACT_ACTIONS: readonly ContractAction[] = ['client_interested', 'accept_scope', 'draft', 'legal_ready', 'legal_sent', 'legal_result', 'legal_approve', 'individual_review', 'approve_for_client', 'reject', 'client_accepted', 'change_request', 'change_decision', 'access', 'work_started', 'deposit_paid', 'final_paid'];

interface EventRow { kind: 'state' | 'scope' | 'timeline' | 'work_started'; to_state: string | null; payload: string | null; decided_by: string; created_at: string }

export interface ContractFacts {
  state: ContractState | null;
  state_at: string | null;
  state_by: string | null;
  interested_at: string | null;
  /** Wersja i hash SOW oraz hash szablonu użyte w ostatnim szkicu umowy. */
  draft: { sow_version: number; sow_hash: string; template_hash: string; template_version: string; commitment: boolean; reasons: NonStandardReason[] } | null;
  /** SOW (hash), dla którego zapisano osobną opinię solicitora (umowa niestandardowa). */
  individually_reviewed: string | null;
  accepted_at: string | null;
  work_started_at: string | null;
  deposit_paid_at: string | null;
  final_paid_at: string | null;
  events: Array<{ kind: string; to_state: string | null; by: string; at: string; detail: string | null }>;
}

const parse = <T = Record<string, unknown>>(text: string | null): T | null => { try { return text ? JSON.parse(text) as T : null; } catch { return null; } };

/** Odtwarza stan z historii zdarzeń. Niepoprawna sekwencja przerywa odtwarzanie na ostatnim poprawnym stanie. */
export function contractFacts(db: DatabaseSync, firmId: string): ContractFacts {
  const rows = db.prepare('SELECT kind, to_state, payload, decided_by, created_at FROM contract_events WHERE company_key = ? ORDER BY id').all(contractKey(firmId)) as unknown as EventRow[];
  const facts: ContractFacts = { state: null, state_at: null, state_by: null, interested_at: null, draft: null, individually_reviewed: null, accepted_at: null, work_started_at: null, deposit_paid_at: null, final_paid_at: null, events: [] };
  for (const row of rows) {
    const payload = parse(row.payload) ?? {};
    if (row.kind === 'state' && row.to_state) {
      const to = row.to_state as ContractState;
      const invalid = facts.state === null ? to !== 'CLIENT_INTERESTED' : (() => { try { transition(facts.state, to, row.decided_by); return false; } catch { return true; } })();
      if (invalid) break;
      facts.state = to; facts.state_at = row.created_at; facts.state_by = row.decided_by;
      if (to === 'CLIENT_INTERESTED') facts.interested_at = row.created_at;
      if (to === 'CONTRACT_DRAFT') {
        facts.draft = {
          sow_version: Number(payload.sow_version), sow_hash: String(payload.sow_hash), template_hash: String(payload.template_hash), template_version: String(payload.template_version ?? ''),
          commitment: payload.commitment === true, reasons: Array.isArray(payload.non_standard) ? payload.non_standard as NonStandardReason[] : [],
        };
      }
      if (to === 'CLIENT_ACCEPTED') facts.accepted_at = typeof payload.accepted_at === 'string' ? payload.accepted_at : row.created_at;
    } else if (row.kind === 'timeline' && typeof payload.individual_review_sow === 'string') {
      facts.individually_reviewed = payload.individual_review_sow;
    } else if (row.kind === 'timeline' && (payload.payment === 'deposit' || payload.payment === 'final')) {
      facts[payload.payment === 'deposit' ? 'deposit_paid_at' : 'final_paid_at'] ??= row.created_at;
    } else if (row.kind === 'work_started' && !facts.work_started_at) {
      facts.work_started_at = row.created_at;
    }
    facts.events.push({ kind: row.kind, to_state: row.to_state, by: row.decided_by, at: row.created_at, detail: typeof payload.note === 'string' ? payload.note : null });
  }
  return facts;
}

export interface SowVersionRow { version: number; origin: string; change_id: number | null; sow: StatementOfWork; sow_hash: string; approved_by: string; created_at: string }

export function sowVersions(db: DatabaseSync, firmId: string): SowVersionRow[] {
  const rows = db.prepare('SELECT version, origin, change_id, sow, sow_hash, approved_by, created_at FROM sow_versions WHERE firm_id = ? ORDER BY version').all(firmId) as unknown as Array<Omit<SowVersionRow, 'sow'> & { sow: string }>;
  return rows.map((row) => ({ ...row, sow: JSON.parse(row.sow) as StatementOfWork }));
}

export interface ChangeView { id: number; request: ChangeRequest; requested_by: string; requested_at: string; impact: ReturnType<typeof changeImpact> | null; status: 'PENDING_HUMAN_DECISION' | 'APPROVED' | 'REJECTED'; decided_by: string | null; decided_at: string | null; sow_version: number | null }

export function changeRequests(db: DatabaseSync, firmId: string, latest: StatementOfWork | null): ChangeView[] {
  const rows = db.prepare('SELECT id, kind, request_id, payload, decided_by, created_at FROM change_events WHERE firm_id = ? ORDER BY id').all(firmId) as Array<{ id: number; kind: string; request_id: number | null; payload: string | null; decided_by: string; created_at: string }>;
  const views = new Map<number, ChangeView>();
  for (const row of rows) {
    if (row.kind === 'request') {
      const request = parse<ChangeRequest>(row.payload)!;
      views.set(row.id, { id: row.id, request, requested_by: row.decided_by, requested_at: row.created_at, impact: null, status: 'PENDING_HUMAN_DECISION', decided_by: null, decided_at: null, sow_version: null });
    } else if (row.request_id !== null && views.get(row.request_id)?.status === 'PENDING_HUMAN_DECISION') {
      const view = views.get(row.request_id)!;
      view.status = row.kind === 'approve' ? 'APPROVED' : 'REJECTED';
      view.decided_by = row.decided_by; view.decided_at = row.created_at;
      view.sow_version = row.kind === 'approve' ? Number(parse<{ sow_version: number }>(row.payload)?.sow_version ?? null) : null;
    }
  }
  return [...views.values()].map((view) => ({ ...view, impact: view.status === 'PENDING_HUMAN_DECISION' && latest ? changeImpact(latest, view.request) : view.impact }));
}

export function accessStatuses(db: DatabaseSync, firmId: string): { statuses: Partial<Record<OnboardingItem, AccessStatus>>; history: Array<{ item: string; status: string; note: string | null; by: string; at: string }> } {
  const rows = db.prepare('SELECT item, status, note, decided_by, created_at FROM access_events WHERE firm_id = ? ORDER BY id').all(firmId) as Array<{ item: OnboardingItem; status: AccessStatus; note: string | null; decided_by: string; created_at: string }>;
  const statuses: Partial<Record<OnboardingItem, AccessStatus>> = {};
  for (const row of rows) statuses[row.item] = row.status;
  return { statuses, history: rows.map((row) => ({ item: row.item, status: row.status, note: row.note, by: row.decided_by, at: row.created_at })) };
}

const PARTY = () => process.env.TIDYROW_CONTRACT_PARTY?.trim() || null;
/** Dane prawne strony umowy (TIDYROW). Bez nich nie powstaje finalny dokument; audyty, leady i komunikacja działają normalnie. */
export const legalEntity = (): { status: 'PROVIDED' | 'NEEDS_DAMIAN'; needed: string[] } => PARTY()
  ? { status: 'PROVIDED', needed: [] }
  : { status: 'NEEDS_DAMIAN', needed: ['pełna prawna nazwa podmiotu', 'adres umowny / fakturowy', 'pozostałe wymagane dane strony'] };
const renderDraft = (db: DatabaseSync, sow: StatementOfWork, commitment: boolean) =>
  renderContract(sow, { active: versionApproved(db, 'contract', sow.template.hash), commitment, party: PARTY() });

/** Czy osobna opinia jest wymagana i jeszcze jej brak. */
const reviewBlocks = (facts: ContractFacts) => Boolean(facts.draft && reviewNeed(facts.draft.reasons) === 'REQUIRED' && facts.individually_reviewed !== facts.draft.sow_hash);

/** Niepuste dopiero, gdy standardowy wzór umowy ma opinię solicitora ORAZ zgodę Oskara. */
export function legalReview(db: DatabaseSync): { reviewer: string; reviewed_at: string; recorded_by: string } | null {
  if (!legalApproved(db)) return null;
  const review = legalDocument(db, 'contract').review!;
  return { reviewer: review.solicitor, reviewed_at: review.review_date, recorded_by: review.recorded_by };
}

/** Krótki stan dla osi firmy w Company 360 (wszystkie firmy naraz). */
export function contractSummaries(db: DatabaseSync): Map<string, ContractFacts> {
  const keys = db.prepare("SELECT DISTINCT company_key FROM contract_events WHERE company_key LIKE 'firm:%'").all() as Array<{ company_key: string }>;
  return new Map(keys.map(({ company_key }) => [company_key.slice(5), contractFacts(db, company_key.slice(5))]));
}

interface AuditRow { audit_id: number; audit_status: string; audit_score: number | null; audit_grade: string | null; audit_date: string; scores: string | null; facts: string | null; scoring_version: number | null; signals_version: number | null }
const auditRow = (db: DatabaseSync, auditId: number) => db.prepare('SELECT audit_id, audit_status, audit_score, audit_grade, audit_date, scores, facts, scoring_version, signals_version FROM audits WHERE audit_id = ?').get(auditId) as unknown as AuditRow | undefined;

/** Fakty do Scope Baseline: zatwierdzona propozycja, kompletny audyt (post-audit final) z zapisanymi ocenami, Pricing Engine. */
function scopeSource(db: DatabaseSync, record: Company360, messages: MessagesView | null): Omit<AgreedScopeInput, 'agreement'> {
  const proposal = messages?.messages.find((message) => message.kind === 'proposal') ?? null;
  const post = record.post_audit?.state === 'final' ? record.post_audit : null;
  const row = post?.audit ? auditRow(db, post.audit.audit_id) : undefined;
  const items = (record.pricing?.final ? record.pricing.work_items : []).filter((item) => (AREAS as readonly string[]).includes(item.area));
  if (!record.contact.website) {
    const price = clientPrice(record);
    return {
      new_website: true,
      company: { name: record.name.legal ?? record.name.trading ?? record.key, ch_number: record.ids.ch_number, website: null, location: record.contact.location },
      accepted_proposal: proposal ? { status: proposal.status, decided_by: proposal.decided_by ?? null, source_hash: proposal.source_hash } : null,
      audit: null,
      package: price?.price_from != null ? { id: price.id, name: price.name.replace(/^Tidyrow /, ''), price_from_gbp: price.price_from } : null,
      audit_work_items: [],
    };
  }
  return {
    company: { name: record.name.legal ?? record.name.trading ?? record.key, ch_number: record.ids.ch_number, website: record.contact.website, location: record.contact.location },
    accepted_proposal: proposal ? { status: proposal.status, decided_by: proposal.decided_by ?? null, source_hash: proposal.source_hash } : null,
    audit: row ? {
      audit_id: row.audit_id, status: row.audit_status, score: row.audit_score, grade: row.audit_grade, date: row.audit_date,
      scores: parse<Partial<Record<Area, number>>>(row.scores) ?? {}, scoring_version: row.scoring_version, signals_version: row.signals_version,
    } : null,
    package: post?.package && post.price_from != null ? { id: post.package, name: post.package[0]!.toUpperCase() + post.package.slice(1), price_from_gbp: post.price_from } : null,
    audit_work_items: items.map((item) => ({ area: item.area as Area, label: item.label, cost_gbp: item.cost_gbp })),
  };
}

export interface ContractView {
  firm_id: string;
  state: ContractState | null;
  facts: ContractFacts;
  contract: { template_name: string; active: boolean; non_standard: Array<{ id: NonStandardReason; label: string }>; review: ReviewNeed; review_done: boolean; placeholders: string[] };
  legal: { documents?: ReturnType<typeof legalOverview>; template: string; hash: string; source_file: string; status: string; governing_law: string; reviewed: ReturnType<typeof legalReview>; improvement_commitment_status: string; payment_hint: string };
  gates: Array<{ id: string; label: string; ok: boolean }>;
  offered_scope: Array<{ area: string; label: string; cost_gbp: number }>;
  sow: StatementOfWork | null;
  sow_versions: Array<{ version: number; origin: string; change_id: number | null; sow_hash: string; approved_by: string; created_at: string }>;
  draft_matches_latest: boolean | null;
  contract_text: string | null;
  changes: ChangeView[];
  onboarding: {
    state: OnboardingState | null;
    gates: OnboardingGate[];
    platform: { name: string; trusted: boolean; evidence: string | null };
    checklist: Array<{ item: OnboardingItem; status: AccessStatus | null; suggested: AccessStatus | null }>;
    history: ReturnType<typeof accessStatuses>['history'];
    access_request: ReturnType<typeof accessRequestDraft> | null;
  };
  project: { state: ProjectState | null; baseline: MeasurementBaseline | null; report: ReturnType<typeof improvementReport> | null };
  sent: false;
  signed_by_system: false;
}

/**
 * Klucz umowy firmy: istniejąca umowa (pod dowolnym identyfikatorem rekordu) wygrywa – po zbudowaniu strony firma dostaje
 * nowe identyfikatory, a umowa zostaje ta sama. Firma bez strony nie potrzebuje wpisu w Tidyrow.
 */
export function contractSubject(db: DatabaseSync, record: Company360, firmId: string | undefined): string | undefined {
  const has = db.prepare('SELECT 1 FROM contract_events WHERE company_key = ? LIMIT 1');
  const existing = [...record.ids.tidyrow_firm_ids, ...historyKeys(record.key, record.ids)].find((id) => has.get(contractKey(id)));
  return existing ?? firmId ?? (record.contact.website ? undefined : record.key);
}

/** Projekt nowej strony: nie ma BEFORE; po zgłoszeniu prac wystarcza audyt wykonany po budowie. */
function newSiteState(db: DatabaseSync, subject: string, firmIds: readonly string[], ready: boolean, startedAt: string | null): ProjectState | null {
  if (!startedAt) return ready ? 'PROJECT_READY' : null;
  const work = db.prepare('SELECT completed_at FROM work_completions WHERE firm_id = ? AND completed_at > ? ORDER BY completed_at DESC LIMIT 1').get(subject, startedAt) as { completed_at: string } | undefined;
  if (!work) return 'WORK_IN_PROGRESS';
  const audited = db.prepare('SELECT 1 FROM audits WHERE firm_id IN (SELECT value FROM json_each(?)) AND audit_date > ? AND audit_score IS NOT NULL LIMIT 1').get(JSON.stringify([...firmIds, subject]), work.completed_at);
  return audited ? 'CLIENT_IMPROVEMENT_REPORT_READY' : 'WORK_COMPLETED';
}

const reportApprovedIn = (messages: MessagesView | null) => messages?.messages.some((message) => message.kind === 'before_after' && message.status === 'APPROVED') ?? false;

function projectFacts(db: DatabaseSync, firmId: string, facts: ContractFacts, latest: StatementOfWork | null, reportApproved: boolean, firmIds: readonly string[] = []) {
  const newSite = latest?.kind === 'new_website';
  const baseline = measurementBaseline(db, firmId);
  const { statuses, history } = accessStatuses(db, firmId);
  const onboarding = onboardingState({ accepted: facts.state === 'CLIENT_ACCEPTED', deposit: Boolean(facts.deposit_paid_at), statuses, sameMethodBaseline: newSite || Boolean(baseline?.audit_id) });
  if (newSite) {
    const method = onboarding.gates.find((gate) => gate.id === 'method');
    if (method) method.label = 'Audyt bazowy niewymagany (nie było strony)';
  }
  const ba: BeforeAfter | null = latest && !newSite ? beforeAfter(db, firmId) : null;
  const pending = Boolean(db.prepare("SELECT 1 FROM audit_queue WHERE firm_id = ? AND state IN ('queued', 'leased')").get(firmId));
  const state = newSite ? newSiteState(db, firmId, firmIds, onboarding.state === 'PROJECT_READY', facts.work_started_at) : latest ? projectState({ ready: onboarding.state === 'PROJECT_READY', work_started_at: facts.work_started_at, ba, reaudit_pending: pending, report_approved: reportApproved }) : null;
  return { baseline, statuses, history, onboarding, ba, state, pending };
}

/** Zwięzły postęp umowy/onboardingu/projektu dla Następnej akcji (tylko odczyt). */
export interface ContractProgress {
  state: ContractState | null;
  state_at: string | null;
  legal_reviewed: boolean;
  legal_status?: LegalStatus;
  /** Wzór, na którym powstał szkic, jest zatwierdzony. */
  template_active?: boolean;
  /** Umowa niestandardowa czeka na osobną opinię solicitora. */
  individual_review_missing?: boolean;
  commitment_status?: LegalStatus;
  draft_matches_latest: boolean | null;
  sow_version: number | null;
  pending_changes: number;
  final_paid_at?: string | null;
  new_website?: boolean;
  onboarding: OnboardingState | null;
  onboarding_missing: string[];
  access: Partial<Record<OnboardingItem, AccessStatus>>;
  method_reason: string | null;
  project: ProjectState | null;
  work_started_at: string | null;
  after_blocked: string | null;
  reaudit_pending: boolean;
  comparison: { before: number | null; before_grade: string | null; after: number | null; after_grade: string | null } | null;
  last_at: string | null;
}

export function contractProgress(db: DatabaseSync, firmId: string, reportApproved: boolean, firmIds: readonly string[] = []): ContractProgress {
  const facts = contractFacts(db, firmId);
  const versions = sowVersions(db, firmId);
  const latest = versions.at(-1) ?? null;
  const p = projectFacts(db, firmId, facts, latest?.sow ?? null, reportApproved, firmIds);
  const changes = changeRequests(db, firmId, latest?.sow ?? null);
  const last = [facts.events.at(-1)?.at, latest?.created_at, p.history.at(-1)?.at, p.ba?.work?.completed_at, p.ba?.after?.date].filter((value): value is string => Boolean(value)).sort().at(-1) ?? null;
  return {
    state: facts.state,
    state_at: facts.state_at,
    legal_reviewed: legalReview(db) !== null,
    legal_status: legalDocument(db, 'contract').status,
    template_active: versionApproved(db, 'contract', facts.draft?.template_hash ?? CONTRACT_TEMPLATE.hash),
    individual_review_missing: reviewBlocks(facts),
    commitment_status: legalDocument(db, 'commitment').status,
    draft_matches_latest: facts.draft ? Boolean(latest && facts.draft.sow_hash === latest.sow_hash && facts.draft.template_hash === latest.sow.template.hash) : null,
    sow_version: latest?.version ?? null,
    pending_changes: changes.filter((change) => change.status === 'PENDING_HUMAN_DECISION').length,
    onboarding: p.onboarding.state,
    onboarding_missing: p.onboarding.gates.filter((gate) => !gate.ok).map((gate) => gate.label),
    access: p.statuses,
    method_reason: p.baseline?.reason ?? null,
    project: p.state,
    work_started_at: facts.work_started_at,
    final_paid_at: facts.final_paid_at,
    new_website: latest?.sow.kind === 'new_website',
    after_blocked: p.ba?.after_blocked?.reason ?? null,
    reaudit_pending: p.pending,
    comparison: p.ba?.comparison ? { before: p.ba.before?.score ?? null, before_grade: p.ba.before?.grade ?? null, after: p.ba.after?.score ?? null, after_grade: p.ba.after?.grade ?? null } : null,
    last_at: last,
  };
}

export function contractView(db: DatabaseSync, record: Company360, firmId: string, messages: MessagesView | null): ContractView {
  const facts = contractFacts(db, firmId);
  const versions = sowVersions(db, firmId);
  const latest = versions.at(-1)?.sow ?? null;
  const source = scopeSource(db, record, messages);
  const review = legalReview(db);
  const p = projectFacts(db, firmId, facts, latest, reportApprovedIn(messages), record.ids.tidyrow_firm_ids);
  const latestAudit = db.prepare('SELECT facts, signals_version FROM audits WHERE firm_id = ? AND facts IS NOT NULL ORDER BY audit_date DESC, audit_id DESC LIMIT 1').get(firmId) as { facts: string; signals_version: number | null } | undefined;
  const platform = platformFor(parse(latestAudit?.facts ?? null), latestAudit?.signals_version ?? null);
  const drafted = facts.draft ? versions.find((row) => row.version === facts.draft!.sow_version)?.sow ?? null : null;
  const inScope = (area: string) => latest?.included.some((item) => item.area === area) ?? false;
  const suggested = (item: OnboardingItem): AccessStatus | null =>
    item === 'analytics' ? (inScope('tracking') ? 'required' : 'not_required') : item === 'backup' || item === 'scope' ? 'required' : platform.guide.suggested[item] ?? null;
  const text = drafted ? renderDraft(db, drafted, facts.draft!.commitment) : null;
  const reasons = facts.draft?.reasons ?? (latest ? detectNonStandard(latest) : []);
  const usedHash = facts.draft?.template_hash ?? latest?.template.hash ?? CONTRACT_TEMPLATE.hash;
  return {
    firm_id: firmId,
    state: facts.state,
    facts,
    contract: {
      template_name: templateName(templateByHash(usedHash) ?? CONTRACT_TEMPLATE), active: versionApproved(db, 'contract', usedHash),
      non_standard: reasons.map((id) => ({ id, label: NON_STANDARD_REASONS[id] })), review: reviewNeed(reasons),
      review_done: Boolean(facts.draft && facts.individually_reviewed === facts.draft.sow_hash), placeholders: text ? openPlaceholders(text) : [],
    },
    legal: {
      template: CONTRACT_TEMPLATE.id, hash: CONTRACT_TEMPLATE.hash, source_file: CONTRACT_TEMPLATE.source_file, status: CONTRACT_TEMPLATE.status,
      governing_law: CONTRACT_TEMPLATE.governing_law, reviewed: review, improvement_commitment_status: CONTRACT_TEMPLATE.improvement_commitment_status,
      documents: legalOverview(db),
      payment_hint: CONTRACT_TEMPLATE.schedule1_fixed.payment_hint,
    },
    gates: [
      source.new_website
        ? { id: 'audit', label: 'Wycena wewnętrzna z Pricing Engine (audyt niewymagany: brak strony)', ok: Boolean(source.package) }
        : { id: 'audit', label: 'Kompletny audyt i cena z Pricing Engine', ok: Boolean(source.audit?.status === 'ok' && source.package) },
      { id: 'proposal', label: 'Propozycja zatwierdzona przez Ciebie', ok: source.accepted_proposal?.status === 'APPROVED' },
      { id: 'interested', label: 'Klient zainteresowany (zapis ręczny)', ok: facts.state !== null },
      { id: 'scope', label: 'Zakres zaakceptowany przez klienta i zamrożony (SOW v1)', ok: versions.length > 0 },
      { id: 'legal', label: 'Standardowy wzór zatwierdzony (jednorazowo)', ok: versionApproved(db, 'contract', usedHash) },
    ],
    offered_scope: source.new_website
      ? NEW_SITE_ITEMS.map((item) => ({ area: item.id, label: item.label, cost_gbp: 0 }))
      : source.audit_work_items.map((item) => ({ area: item.area, label: item.label, cost_gbp: item.cost_gbp })),
    sow: latest,
    sow_versions: versions.map(({ version, origin, change_id, sow_hash, approved_by, created_at }) => ({ version, origin, change_id, sow_hash, approved_by, created_at })),
    draft_matches_latest: facts.draft ? Boolean(latest && facts.draft.sow_hash === sowHash(latest) && facts.draft.template_hash === latest.template.hash) : null,
    contract_text: text,
    changes: changeRequests(db, firmId, latest),
    onboarding: {
      state: p.onboarding.state,
      gates: p.onboarding.gates,
      platform: { name: platform.name, trusted: platform.trusted, evidence: platform.evidence },
      checklist: ONBOARDING_ITEMS.map((item) => ({ item, status: p.statuses[item] ?? null, suggested: suggested(item) })),
      history: p.history,
      access_request: latest && facts.state === 'CLIENT_ACCEPTED' ? accessRequestDraft(latest, platform, p.statuses) : null,
    },
    project: { state: p.state, baseline: p.baseline, report: latest && p.ba ? improvementReport(latest, p.ba, p.baseline?.audit_id ?? null) : null },
    sent: false,
    signed_by_system: false,
  };
}

export class ContractActionError extends Error {
  constructor(readonly code: 'BAD_STATE' | 'NOT_READY' | 'VALIDATION' | 'LEGAL_REVIEW_REQUIRED' | 'SOW_CHANGED' | 'NOT_ENGLISH' | 'HUMAN_REQUIRED' | 'CREDENTIALS_FORBIDDEN' | 'GATES', message: string) { super(message); }
}

export interface ContractActionBody {
  by: string;
  note?: string;
  // accept_scope
  areas?: string[]; optional_areas?: string[]; price_gbp?: number; payment_terms?: string; weeks?: number; client_confirmation?: string; agreed_at?: string; notes?: string;
  // umowa niestandardowa (wybór człowieka)
  non_standard?: NonStandardReason[];
  // przegląd prawny
  document?: string; version?: string; solicitor?: string; review_date?: string; result?: string;
  // client_accepted
  accepted_at?: string;
  // change_request / change_decision
  summary?: string; add_items?: ChangeRequest['add_items']; remove_items?: string[]; price_delta_gbp?: number; weeks_delta?: number; request_id?: number; approve?: boolean;
  // access
  item?: OnboardingItem; status?: AccessStatus;
}

const pastOrNow = (value: string | undefined, now: string) => (value && value <= now ? value : now);

/** Jedno ręczne działanie człowieka = dopisane zdarzenie(a) w jednej transakcji. */
export function applyContractAction(db: DatabaseSync, record: Company360, firmId: string, messages: MessagesView | null, action: ContractAction, body: ContractActionBody, options: { now?: Date } = {}): ContractView {
  const by = body.by?.trim();
  if (!by) throw new ContractActionError('VALIDATION', 'by (Twoje imię) jest wymagane');
  const now = (options.now ?? new Date()).toISOString();
  const facts = contractFacts(db, firmId);
  const versions = sowVersions(db, firmId);
  const latest = versions.at(-1) ?? null;
  const insert = db.prepare('INSERT INTO contract_events (company_key, kind, to_state, payload, decided_by, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const state = (to: ContractState, payload: Record<string, unknown> = {}) => {
    if (facts.state === null && to !== 'CLIENT_INTERESTED') throw new ContractActionError('BAD_STATE', 'Najpierw: klient zainteresowany');
    if (facts.state !== null) {
      try { transition(facts.state, to, by); } catch (error) { throw new ContractActionError('BAD_STATE', error instanceof Error ? error.message : String(error)); }
    }
    insert.run(contractKey(firmId), 'state', to, JSON.stringify({ ...payload, ...(body.note ? { note: body.note } : {}) }), by, now);
    facts.state = to;
  };
  const require = (...allowed: Array<ContractState | null>) => {
    if (!allowed.includes(facts.state)) throw new ContractActionError('BAD_STATE', `Działanie niedostępne w stanie ${facts.state ?? 'brak'}`);
  };
  const legalOk = () => {
    if (!facts.draft || !versionApproved(db, 'contract', facts.draft.template_hash)) throw new ContractActionError('LEGAL_REVIEW_REQUIRED', 'Standardowy wzór jest DRAFT: oczekuje na jednorazowy przegląd prawny i Twoją zgodę');
    if (reviewBlocks(facts)) throw new ContractActionError('LEGAL_REVIEW_REQUIRED', `Umowa niestandardowa (${facts.draft.reasons.map((id) => NON_STANDARD_REASONS[id]).join(', ')}): najpierw opinia solicitora dla tej umowy`);
  };
  const draftIsLatest = () => {
    if (!facts.draft || !latest || facts.draft.sow_hash !== latest.sow_hash || facts.draft.template_hash !== latest.sow.template.hash) {
      throw new ContractActionError('SOW_CHANGED', 'SOW albo szablon zmieniły się od szkicu umowy: przygotuj szkic ponownie');
    }
  };
  const wrap = <T>(fn: () => T): T => {
    try { return fn(); } catch (error) {
      if (error instanceof ContractError) throw new ContractActionError(error.code === 'BAD_TRANSITION' ? 'BAD_STATE' : error.code, error.message);
      if (error instanceof OnboardingError) throw new ContractActionError(error.code, error.message);
      throw error;
    }
  };
  const changeOf = (): ChangeRequest => ({
    summary: (body.summary ?? '').trim(), add_items: body.add_items ?? [], remove_items: body.remove_items ?? [],
    price_delta_gbp: body.price_delta_gbp ?? 0, weeks_delta: body.weeks_delta ?? 0,
  });
  wrap(() => assertNoCredentials(body.note));

  db.exec('BEGIN IMMEDIATE');
  try {
    switch (action) {
      case 'client_interested': {
        require(null);
        if (scopeSource(db, record, messages).accepted_proposal?.status !== 'APPROVED') throw new ContractActionError('NOT_READY', 'Najpierw zatwierdź propozycję (szkic komunikacji); zainteresowanie zapisuje się po odpowiedzi klienta');
        state('CLIENT_INTERESTED');
        break;
      }
      case 'accept_scope': {
        require('CLIENT_INTERESTED');
        if (latest) throw new ContractActionError('BAD_STATE', 'Scope Baseline już zamrożony: zmiany tylko przez Change Request');
        const sow = wrap(() => buildScopeBaseline({
          ...scopeSource(db, record, messages),
          agreement: {
            areas: body.areas ?? [], optional_areas: body.optional_areas ?? [], price_gbp: Number(body.price_gbp), payment_terms: body.payment_terms ?? '',
            weeks: Number(body.weeks), by, at: pastOrNow(body.agreed_at, now), client_confirmation: body.client_confirmation ?? '', notes: body.notes,
          },
        }));
        db.prepare('INSERT INTO sow_versions (firm_id, version, origin, change_id, sow, sow_hash, approved_by, created_at) VALUES (?, 1, ?, NULL, ?, ?, ?, ?)')
          .run(firmId, 'baseline', JSON.stringify(sow), sowHash(sow), by, now);
        state('AGREED_SCOPE', { sow_version: 1 });
        break;
      }
      case 'draft': {
        require('AGREED_SCOPE', 'HUMAN_LEGAL_REVIEW', 'CONTRACT_APPROVED_FOR_CLIENT');
        if (!latest) throw new ContractActionError('NOT_READY', 'Brak zaakceptowanego zakresu (SOW)');
        const used = templateByHash(latest.sow.template.hash);
        if (!used) throw new ContractActionError('NOT_READY', 'Brak pliku wzoru, na którym powstał zakres');
        const chosen = (body.non_standard ?? []).filter((id) => id in NON_STANDARD_REASONS);
        state('CONTRACT_DRAFT', {
          sow_version: latest.version, sow_hash: latest.sow_hash, template_hash: used.hash, template_version: templateName(used),
          // Improvement Commitment porównuje z audytem bazowym, więc nie dotyczy nowej strony.
          commitment: latest.sow.kind !== 'new_website' && versionApproved(db, 'commitment', currentVersions().commitment), non_standard: [...new Set([...chosen, ...detectNonStandard(latest.sow)])],
        });
        state('HUMAN_LEGAL_REVIEW');
        break;
      }
      case 'legal_ready':
      case 'legal_sent':
      case 'legal_result':
      case 'legal_approve': {
        wrap(() => assertNoCredentials(body.notes));
        try {
          recordLegal(db, action.slice('legal_'.length) as LegalAction, body, by, now);
        } catch (error) {
          throw error instanceof LegalError ? new ContractActionError('VALIDATION', error.message) : error;
        }
        break;
      }
      case 'individual_review': {
        require('HUMAN_LEGAL_REVIEW');
        draftIsLatest();
        const solicitor = body.solicitor?.trim() ?? '';
        if (solicitor.length < 3 || !/^\d{4}-\d{2}-\d{2}$/.test(body.review_date ?? '') || body.review_date! > now.slice(0, 10) || body.result !== 'APPROVED') {
          throw new ContractActionError('VALIDATION', 'Podaj solicitora, datę przeglądu (nie z przyszłości) i wynik APPROVED');
        }
        insert.run(contractKey(firmId), 'timeline', null, JSON.stringify({ individual_review_sow: facts.draft!.sow_hash, solicitor, review_date: body.review_date, note: `opinia dla umowy niestandardowej: ${solicitor}` }), by, now);
        break;
      }
      case 'approve_for_client': {
        require('HUMAN_LEGAL_REVIEW');
        draftIsLatest();
        legalOk();
        const missing = openPlaceholders(renderDraft(db, latest!.sow, facts.draft!.commitment));
        if (missing.length) throw new ContractActionError('NOT_READY', `Niewypełnione pola w umowie: ${missing.join(', ')}`);
        state('CONTRACT_APPROVED_FOR_CLIENT');
        break;
      }
      case 'reject': {
        require('HUMAN_LEGAL_REVIEW', 'CONTRACT_APPROVED_FOR_CLIENT');
        state('CONTRACT_REJECTED');
        break;
      }
      case 'client_accepted': {
        require('CONTRACT_APPROVED_FOR_CLIENT');
        legalOk();
        draftIsLatest();
        if ((body.client_confirmation ?? '').trim().length < 3) throw new ContractActionError('VALIDATION', 'Podaj, jak klient zaakceptował / podpisał umowę');
        state('CLIENT_ACCEPTED', { accepted_at: pastOrNow(body.accepted_at, now), client_confirmation: body.client_confirmation!.trim(), sow_version: latest!.version });
        break;
      }
      case 'change_request': {
        if (!latest || facts.state === 'CONTRACT_REJECTED') throw new ContractActionError('BAD_STATE', 'Change Request wymaga zamrożonego SOW');
        const change = changeOf();
        if (change.summary.length < 5) throw new ContractActionError('VALIDATION', 'Opisz zmianę (en-GB)');
        wrap(() => validateChangeRequest(latest.sow, change));
        db.prepare("INSERT INTO change_events (firm_id, kind, request_id, payload, decided_by, created_at) VALUES (?, 'request', NULL, ?, ?, ?)").run(firmId, JSON.stringify(change), by, now);
        break;
      }
      case 'change_decision': {
        if (!latest) throw new ContractActionError('BAD_STATE', 'Brak SOW');
        const pending = changeRequests(db, firmId, latest.sow).find((view) => view.id === body.request_id && view.status === 'PENDING_HUMAN_DECISION');
        if (!pending) throw new ContractActionError('NOT_READY', 'Brak oczekującego Change Request o tym numerze');
        if (typeof body.approve !== 'boolean') throw new ContractActionError('HUMAN_REQUIRED', 'Decyzja (approve: true/false) jest wymagana');
        if (!body.approve) {
          db.prepare("INSERT INTO change_events (firm_id, kind, request_id, payload, decided_by, created_at) VALUES (?, 'reject', ?, NULL, ?, ?)").run(firmId, pending.id, by, now);
          break;
        }
        const next = wrap(() => applyChangeOrder(latest.sow, pending.request, pending.id, { by, at: now, client_confirmation: body.client_confirmation ?? '' }));
        db.prepare('INSERT INTO sow_versions (firm_id, version, origin, change_id, sow, sow_hash, approved_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(firmId, next.version, 'change_order', pending.id, JSON.stringify(next), sowHash(next), by, now);
        db.prepare("INSERT INTO change_events (firm_id, kind, request_id, payload, decided_by, created_at) VALUES (?, 'approve', ?, ?, ?, ?)").run(firmId, pending.id, JSON.stringify({ sow_version: next.version }), by, now);
        break;
      }
      case 'access': {
        require('CLIENT_ACCEPTED');
        if (!body.item || !(ONBOARDING_ITEMS as readonly string[]).includes(body.item) || !body.status) throw new ContractActionError('VALIDATION', 'item i status są wymagane');
        wrap(() => validateStatus(body.item!, body.status!));
        db.prepare('INSERT INTO access_events (firm_id, item, status, note, decided_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(firmId, body.item, body.status, body.note?.trim() || null, by, now);
        break;
      }
      case 'deposit_paid': {
        require('CLIENT_ACCEPTED');
        if (facts.deposit_paid_at) throw new ContractActionError('BAD_STATE', 'Zaliczka już zapisana');
        insert.run(contractKey(firmId), 'timeline', null, JSON.stringify({ payment: 'deposit', ...(body.note ? { note: body.note } : {}) }), by, now);
        break;
      }
      case 'final_paid': {
        require('CLIENT_ACCEPTED');
        if (facts.final_paid_at) throw new ContractActionError('BAD_STATE', 'Płatność końcowa już zapisana');
        if (projectFacts(db, firmId, facts, latest?.sow ?? null, reportApprovedIn(messages), record.ids.tidyrow_firm_ids).state !== 'CLIENT_IMPROVEMENT_REPORT_READY') throw new ContractActionError('GATES', 'Płatność końcowa po zatwierdzonym raporcie przed/po');
        insert.run(contractKey(firmId), 'timeline', null, JSON.stringify({ payment: 'final', ...(body.note ? { note: body.note } : {}) }), by, now);
        break;
      }
      case 'work_started': {
        require('CLIENT_ACCEPTED');
        if (facts.work_started_at) throw new ContractActionError('BAD_STATE', 'Prace już rozpoczęte');
        const p = projectFacts(db, firmId, facts, latest?.sow ?? null, reportApprovedIn(messages), record.ids.tidyrow_firm_ids);
        if (p.onboarding.state !== 'PROJECT_READY') {
          const missing = p.onboarding.gates.filter((gate) => !gate.ok).map((gate) => gate.label);
          throw new ContractActionError('GATES', `Projekt nie jest gotowy: ${missing.join('; ')}`);
        }
        insert.run(contractKey(firmId), 'work_started', null, JSON.stringify({ sow_version: latest!.version, baseline_audit_id: p.baseline?.audit_id ?? null, ...(body.note ? { note: body.note } : {}) }), by, now);
        break;
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return contractView(db, record, firmId, messages);
}
