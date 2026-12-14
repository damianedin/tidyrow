/**
 * Karta „Gotowe do Twojej decyzji”. LINKARO jest jedynym źródłem statusów i zgód; Company 360 tylko je pokazuje
 * i przekazuje decyzję człowieka. Nic tutaj nie wysyła wiadomości.
 */
import type { Company360 } from './aggregate.js';
import { linkaroTarget } from './linkaro-sync.js';

export type OutreachAction = 'approve' | 'defer' | 'revoke' | 'do_not_contact';

export interface LinkaroMessage {
  brand: 'LINKARO';
  channel: 'EMAIL';
  message_type: 'invitation' | 'followup';
  message_ref: string;
  content_hash: string;
  subject: string;
  text: string;
  review: 'PASS' | 'NEEDS_REVISION' | 'REVIEW_REQUIRED';
}

export interface OutreachState {
  companyId: string;
  name: string;
  channel: 'EMAIL' | 'NONE';
  status: string;
  channelEligible: boolean;
  approval: 'approved' | 'deferred' | 'stale' | null;
  plannedAt: string | null;
  followupDue: boolean;
  followupApproval: 'approved' | 'deferred' | 'stale' | null;
}

export interface OutreachStates {
  gates: { outreachEnabled: boolean; complianceReviewed: boolean };
  auto: boolean;
  unsubscribeConfigured: boolean;
  items: OutreachState[];
}

export interface DecisionCard {
  key: string;
  company: string;
  status: string;
  channel: string;
  brand: 'LINKARO';
  message_type: 'invitation' | 'followup';
  message_ref: string | null;
  content_hash: string | null;
  subject: string | null;
  text: string | null;
  communication_review: LinkaroMessage['review'];
  damian_approval: 'YES' | 'REQUIRED' | 'APPROVAL_STALE';
  contact_readiness: string;
  channel_eligible: boolean;
  compliance_reviewed: boolean;
  outreach_enabled: boolean;
  unsubscribe_configured: boolean;
  planned_at: string | null;
  approval: 'approved' | 'deferred' | 'stale' | null;
  /** Powód, dla którego zgody nie można teraz zapisać; null = można. */
  approve_blocker: string | null;
}

export function linkaroOutreach(config: { baseUrl: string; user: string; password: string }, fetchImpl: typeof fetch = fetch) {
  const headers = {
    authorization: `Basic ${Buffer.from(`${config.user}:${config.password}`).toString('base64')}`,
    accept: 'application/json',
  };
  return {
    async states(): Promise<OutreachStates> {
      const response = await fetchImpl(new URL('/api/outreach/states', config.baseUrl), { headers, signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`LINKARO outreach states HTTP ${response.status}`);
      return (await response.json()) as OutreachStates;
    },
    async messages(): Promise<LinkaroMessage[]> {
      const response = await fetchImpl(new URL('/api/outreach/messages', config.baseUrl), { headers, signal: AbortSignal.timeout(30_000) });
      // Starsze API nie zna treści: lista jest pusta, więc zgody nie da się zapisać (bezpieczna strona).
      if (response.status === 404) return [];
      if (!response.ok) throw new Error(`LINKARO messages HTTP ${response.status}`);
      return ((await response.json()) as { items: LinkaroMessage[] }).items;
    },
    async review(type: LinkaroMessage['message_type'], result: 'PASS' | 'NEEDS_REVISION', contentHash: string): Promise<{ status: number; message: string | null }> {
      const response = await fetchImpl(new URL(`/api/outreach/messages/${type}/review`, config.baseUrl), {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ result, content_hash: contentHash, confirm: true }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      return { status: response.status, message: body.error?.message ?? null };
    },
    async decide(companyId: string, action: OutreachAction, content?: { message_type: string; content_hash: string | null }): Promise<{ status: number; message: string | null }> {
      const path = action === 'do_not_contact' ? 'do-not-contact' : 'contact-approval';
      const response = await fetchImpl(new URL(`/api/companies/${encodeURIComponent(companyId)}/${path}`, config.baseUrl), {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify(action === 'do_not_contact' ? {} : {
          decision: action,
          ...(content ? { message_type: content.message_type, ...(content.content_hash ? { content_hash: content.content_hash } : {}) } : {}),
          confirm: true,
        }),
        signal: AbortSignal.timeout(30_000),
      });
      const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
      return { status: response.status, message: body.error?.message ?? null };
    },
  };
}
export type LinkaroOutreach = ReturnType<typeof linkaroOutreach>;

/** Stan firmy w LINKARO wyłącznie po jednoznacznym company_id (nigdy po nazwie). */
export function stateOf(record: Pick<Company360, 'ids' | 'conflicts'>, states: OutreachStates): OutreachState | null {
  const target = linkaroTarget(record);
  return target.ok ? (states.items.find((item) => item.companyId === target.company_id) ?? null) : null;
}

/** Karta zawsze dotyczy wiadomości LINKARO; treści Tidyrow nie są tu bramką ani dowodem zgody. */
export function decisionCard(record: Company360, state: OutreachState, states: OutreachStates, messages: LinkaroMessage[]): DecisionCard {
  const readiness = record.contact_readiness?.readiness ?? 'UNKNOWN';
  const type = state.status === 'SENT' && state.followupDue ? 'followup' : 'invitation';
  const message = messages.find((item) => item.message_type === type) ?? null;
  const approval = type === 'followup' ? state.followupApproval : state.approval;
  const review = message?.review ?? 'REVIEW_REQUIRED';
  const open = type === 'followup' || state.status === 'CONTACT_READY' || state.status === 'APPROVAL_STALE';
  const blocker =
    !open ? 'Status firmy nie pozwala teraz na zgodę'
    : !message ? 'Brak aktywnej treści LINKARO'
    : readiness !== 'CONTACT_READY' ? 'Najpierw potwierdź kontakt (Contact Readiness)'
    : review !== 'PASS' ? 'Najpierw Communication Review tej treści LINKARO'
    : approval === 'approved' ? 'Zgoda na tę treść jest już zapisana'
    : null;
  return {
    key: record.key,
    company: record.name.trading || record.name.legal || state.name,
    status: state.status,
    channel: state.channel,
    brand: 'LINKARO',
    message_type: type,
    message_ref: message?.message_ref ?? null,
    content_hash: message?.content_hash ?? null,
    subject: message?.subject ?? null,
    text: message?.text.replaceAll('{{company_name}}', state.name) ?? null,
    communication_review: review,
    damian_approval: approval === 'approved' ? 'YES' : approval === 'stale' ? 'APPROVAL_STALE' : 'REQUIRED',
    contact_readiness: readiness,
    channel_eligible: state.channelEligible,
    compliance_reviewed: states.gates.complianceReviewed,
    outreach_enabled: states.gates.outreachEnabled,
    unsubscribe_configured: states.unsubscribeConfigured,
    planned_at: state.plannedAt,
    approval,
    approve_blocker: blocker,
  };
}
