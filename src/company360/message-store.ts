import { plainFinding } from './first-contact.js';
import { pricingConflict } from '../pricing/public-policy.js';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Company360 } from './aggregate.js';
import type { BeforeAfter } from './before-after.js';
import { buildMessages, ensureOptOut, greetingName, clientPrice, type MessageConfig, type MessageDraft, type MessageKind, brandOf } from './messages.js';
import { introducesPolish, NOT_ENGLISH_MESSAGE } from '../i18n/locales.js';
import { decideContent, recommendedApproach, type CommunicationReview, type ReviewFacts } from './communication-review.js';
import { clientSafeExplanations } from './client-safe.js';
import { currentDrafts, historyKeys } from './record-history.js';
import { introductoryModel, type IntroductoryModel } from '../pricing/introductory.js';
import { funnelFacts } from './funnel.js';
import { reviewWindow, type ReviewWindow } from './review-window.js';
import { contactRoute, emailBounced } from './contact-route.js';
import { classifySubscriber } from '../compliance/outreach-policy.js';

/**
 * Stan szkiców (decyzja człowieka, edycja) w tabeli `message_drafts`. Brak jakiejkolwiek wysyłki:
 * APPROVED znaczy „treść zaakceptowana”, a outreach pozostaje osobnym, ręcznym etapem.
 * Zasady: decyzji (APPROVED/REJECTED) nie nadpisujemy; szkic bez wymaganych danych (np. link Claim) zostaje DRAFT i nie da się go zatwierdzić.
 */

interface Row { company_key: string; updated_at: string; kind: MessageKind; status: MessageDraft['status']; subject: string | null; body_text: string | null; cta_url: string | null; edited: number; source_hash: string; decided_by: string | null; decided_at: string | null }

type ReviewedMessage = MessageDraft & { consent_blocked?: boolean; note: string | null; review: CommunicationReview; review_passes: 1 | 2; approach: ReturnType<typeof recommendedApproach>; window?: ReviewWindow | null };

/**
 * Etap oferty (szkic propozycji): SZKIC → COMMUNICATION REVIEW → GOTOWE DO DECYZJI → OFERTA ZATWIERDZONA → GOTOWE DO KONTAKTU → CONTACT APPROVAL.
 * Zatwierdzenie oferty dotyczy treści i ceny; kontakt to osobna decyzja (CONTACT APPROVAL), dziś zablokowana (outreach = STOP).
 */
export type OfferStage = 'NEEDS_REVISION' | 'CONTACT_MISSING' | 'READY_FOR_DECISION' | 'OFFER_APPROVED' | 'OFFER_APPROVED_NO_CONTACT' | 'OFFER_REJECTED';
export interface OfferStatus {
  stage: OfferStage; label: string; next: string;
  /** Rozdzielone kroki gotowości (nie jedno „oferta gotowa”). */
  steps: { draft: true; review_passed: boolean; contact_ready: boolean; ready_for_damian: boolean; approved: boolean; ready_for_contact: false };
  contact_approval: 'BLOCKED_OUTREACH_STOP' | 'BLOCKED_NO_CONTACT';
}

export interface MessagesView {
  company_key: string; outreach: 'not_started'; auto_send: false; messages: ReviewedMessage[];
  /** Odbiorca, którego dotyczy zgoda (potwierdzony e-mail). */
  recipient: string | null;
  offer: OfferStatus | null;
  pricing: IntroductoryModel | null;
}

/** Fakty do Communication Review z tych samych danych, z których powstał szkic (audyt, Pricing Engine, Lead Intelligence). */
export function reviewFacts(record: Company360, ba: BeforeAfter | null, kind: MessageKind): ReviewFacts {
  const snapshots = [ba?.before, ba?.after].filter((item): item is NonNullable<typeof item> => Boolean(item));
  const confirmed = new Set(snapshots.flatMap((snap) => snap.findings.filter((f) => f.confidence === 'confirmed').map((f) => f.text)));
  const unconfirmed = [...new Set(snapshots.flatMap((snap) => snap.findings.filter((f) => f.confidence !== 'confirmed').map((f) => f.text)))].filter((text) => !confirmed.has(text));
  const explanations = snapshots.flatMap((snap) => clientSafeExplanations({ score: snap.score, pagespeed: snap.pagespeed, findings: snap.findings }).map((note) => note.text));
  const price = clientPrice(record);
  const host = record.contact.website ? record.contact.website.replace(/^https?:\/\//, '').replace(/\/$/, '') : null;
  return {
    kind,
    company_names: [record.name.trading, record.name.legal].filter((name): name is string => Boolean(name)).flatMap((name) => [name, greetingName(name)]),
    website_host: host,
    audit: ba?.before ? { score: ba.before.score, pagespeed: ba.before.pagespeed } : null,
    // Prostsze brzmienie tego samego ustalenia (pierwszy kontakt) ma to samo pokrycie w audycie.
    confirmed_findings: [...new Set([...confirmed, ...[...confirmed].map(plainFinding)])],
    unconfirmed_findings: unconfirmed,
    explanation_lines: explanations,
    price: price ? { package_name: price.name, price_from: price.price_from, final: price.final } : null,
    pre_audit_price: record.lead?.price_from ?? record.lead_preview?.estimated_price_from ?? null,
  };
}

// Etap oferty istnieje dopiero przy propozycji; pierwszy kontakt nie jest ofertą.
const OFFER_KINDS: MessageKind[] = ['proposal'];
export function offerStatus(messages: ReviewedMessage[], contactReady: boolean): OfferStatus | null {
  const offer = OFFER_KINDS.map((kind) => messages.find((m) => m.kind === kind)).find(Boolean);
  if (!offer) return null;
  const reviewPassed = offer.review.verdict === 'READY_FOR_DAMIAN_REVIEW';
  const approved = offer.status === 'APPROVED';
  // READY FOR CONTACT nigdy nie jest ustawiane przez system: wymaga potwierdzonego kanału i osobnej zgody (dziś outreach STOP).
  const steps = { draft: true as const, review_passed: reviewPassed, contact_ready: contactReady, ready_for_damian: reviewPassed && contactReady, approved, ready_for_contact: false as const };
  const contact_approval = contactReady ? 'BLOCKED_OUTREACH_STOP' as const : 'BLOCKED_NO_CONTACT' as const;
  const base = { steps, contact_approval };
  if (approved && !contactReady) return { ...base, stage: 'OFFER_APPROVED_NO_CONTACT', label: 'Oferta zatwierdzona · brak potwierdzonego kanału kontaktu', next: 'READY FOR CONTACT zablokowane: uzupełnij lub potwierdź dane kontaktowe.' };
  if (approved) return { ...base, stage: 'OFFER_APPROVED', label: 'Oferta zatwierdzona', next: 'Gotowe do kontaktu – kontakt wymaga osobnej decyzji (CONTACT APPROVAL); dziś zablokowane: outreach = STOP.' };
  if (offer.status === 'REJECTED') return { ...base, stage: 'OFFER_REJECTED', label: 'Oferta odrzucona', next: 'Brak dalszych kroków.' };
  if (!reviewPassed) return { ...base, stage: 'NEEDS_REVISION', label: 'Szkic oferty gotowy · Communication Review: wymaga poprawek', next: 'Zastosuj poprawioną wersję (system przygotował ją z aktualnych danych), potem decyzja.' };
  if (!contactReady) return { ...base, stage: 'CONTACT_MISSING', label: 'DRAFT READY — CONTACT DETAILS MISSING', next: 'Szkic i Communication Review gotowe, ale brak potwierdzonego kanału kontaktu. Uzupełnij lub potwierdź dane kontaktowe.' };
  return { ...base, stage: 'READY_FOR_DECISION', label: 'Propozycja gotowa · Communication Review: PASS · kontakt potwierdzony', next: 'Przejrzyj zakres i cenę, zanim trafią do klienta. Treść sprawdził system.' };
}

const blocking = (message: MessageDraft): string | null => (message.cta && !message.cta.url ? 'NEEDS CONFIGURATION: link Claim nie jest skonfigurowany (LINKARO_CLAIM_URL)' : null);

export function messagesFor(db: DatabaseSync, record: Company360, ba: BeforeAfter | null, config: MessageConfig, now = new Date()): MessagesView {
  const keys = JSON.stringify(historyKeys(record.key, record.ids));
  const rows = currentDrafts(db.prepare('SELECT company_key, kind, status, subject, body_text, cta_url, edited, source_hash, decided_by, decided_at, updated_at FROM message_drafts WHERE company_key IN (SELECT value FROM json_each(?))').all(keys) as unknown as Row[]);
  const highIntent = Boolean(db.prepare("SELECT 1 FROM intent_signals WHERE company_key IN (SELECT value FROM json_each(?)) AND intent_level = 'HIGH' LIMIT 1").get(keys));
  // Email z audytem istnieje dopiero po prośbie klienta, propozycja z ceną dopiero po prośbie o propozycję.
  const funnel = funnelFacts(db, record.key, record.ids);
  const generatedAll = buildMessages(record, ba, config, contactRoute(record, emailBounced(db, record))).filter((item) => (item.kind !== 'audit_report' || Boolean(funnel.audit_requested)) && (item.kind !== 'proposal' || Boolean(funnel.proposal_requested)));
  const stateful = generatedAll.map((generated) => {
    const block = blocking(generated);
    const base = { ...generated, status: block ? 'DRAFT' as const : 'READY_FOR_HUMAN_REVIEW' as const, note: block };
    const row = rows.get(generated.kind);
    if (!row) return base;
    // Decyzja jest ostateczna: zwracamy dokładnie zatwierdzoną/odrzuconą treść, nawet jeśli dane firmy się zmieniły.
    // Zgoda dotyczy konkretnej treści: gdy generator daje już inną, potrzebna jest nowa decyzja (stara zostaje w historii).
    const agreedFor = row.status === 'APPROVED' ? (db.prepare('SELECT recipient FROM message_approvals WHERE company_key IN (SELECT value FROM json_each(?)) AND kind = ? ORDER BY id DESC LIMIT 1').get(keys, generated.kind) as { recipient: string | null } | undefined)?.recipient ?? null : null;
    // Pierwszy kontakt i audyt nie wymagają zgody na treść: gdy dawna zgoda przestała pasować, system ocenia aktualny tekst od nowa.
    if (row.status === 'APPROVED' && !row.edited && generated.kind !== 'proposal' && brandOf(generated.kind) === 'TIDYROW'
      && (row.source_hash !== generated.source_hash || (agreedFor && agreedFor !== record.contact.email))) return base;
    if (row.status === 'APPROVED' && agreedFor && agreedFor !== record.contact.email) {
      return { ...base, status: 'APPROVAL_STALE' as const, note: `APPROVAL_STALE: zmienił się odbiorca od zgody (${row.decided_by ?? '–'}). Przejrzyj i zatwierdź ponownie.` };
    }
    if (row.status === 'APPROVED' && row.source_hash !== generated.source_hash) {
      return { ...base, status: 'APPROVAL_STALE' as const, note: block ?? `APPROVAL_STALE: treść zmieniła się po zgodzie (${row.decided_by ?? '–'}). Przejrzyj i zatwierdź nową wersję.` };
    }
    if (row.status === 'APPROVED' || row.status === 'REJECTED') {
      return {
        ...base, subject: row.subject ?? base.subject, text: row.body_text ?? base.text, edited: Boolean(row.edited),
        cta: base.cta ? { ...base.cta, url: row.cta_url } : null, source_hash: row.source_hash,
        status: row.status, decided_by: row.decided_by, decided_at: row.decided_at,
        note: null,
      };
    }
    if (row.edited) return { ...base, subject: row.subject ?? base.subject, text: row.body_text ?? base.text, edited: true, status: block ? 'DRAFT' as const : row.status, decided_by: row.decided_by, decided_at: row.decided_at, note: block };
    if (row.source_hash === generated.source_hash) return { ...base, status: row.status, decided_by: row.decided_by, decided_at: row.decided_at };
    return { ...base, note: `Wygenerowano ponownie: dane firmy zmieniły się od poprzedniej wersji (${row.status})${row.decided_by ? `, ${row.decided_by}` : ''}. Przejrzyj ponownie.` };
  });
  // Communication Review tekstu, który faktycznie trafiłby do klienta (także edytowanego). Nie zmienia statusu i niczego nie zapisuje.
  const messages: ReviewedMessage[] = stateful.map((message, index) => {
    const facts = reviewFacts(record, ba, message.kind);
    let current: typeof message & { consent_blocked?: boolean } = message;
    const decided = message.status === 'APPROVED' || message.status === 'REJECTED';
    // Tekstu po edycji nie zastępujemy szkicem systemu: poprawiane są tylko konkretne błędy w tym, co napisał Oskar.
    const result = decideContent(message.subject, decided ? message.text : ensureOptOut(message.kind, message.text), facts, message.edited ? undefined : generatedAll[index], !decided);
    const review = result.review;
    if (!decided) current = { ...message, subject: result.subject, text: result.text };
    // Jakość treści zatwierdza system (także po edycji Oskara); to nie jest zgoda na wysłanie.
    // Człowiek dostaje sprawę tylko jako wyjątek: dwa nieudane przeglądy, niepewna tożsamość firmy albo cena spoza cennika.
    if (current.status === 'READY_FOR_HUMAN_REVIEW' && brandOf(current.kind) === 'TIDYROW') {
      const conflict = current.kind === 'proposal' ? pricingConflict(clientPrice(record)?.id, clientPrice(record)?.price_from ?? null) : null;
      const failed = result.passed ? null : review.checks.find((item) => item.status !== 'PASS');
      const identity = record.flags?.includes('CONFLICT') || record.data_target?.mode === 'NEEDS_IDENTITY_REVIEW';
      const problem = conflict ?? (failed ? `${failed.label}: ${failed.detail}` : identity ? 'Niepewna tożsamość firmy (sprzeczne dane).' : null);
      // Kanał, którym da się przekazać tekst. Sam telefon nie wystarcza.
      const { email, facebook, instagram, contact_form } = record.contact;
      current = problem ? { ...current, status: 'NEEDS_HUMAN_EXCEPTION', note: `System nie jest pewny tej wiadomości. ${problem}` }
        : email || facebook || instagram || contact_form ? { ...current, status: 'CONTENT_READY', note: current.edited && result.passes === 2 && !decided ? 'System poprawił Twoją treść. Sprawdź podgląd.' : current.note }
          : { ...current, status: 'DRAFT', note: 'Brak kanału na wiadomość pisemną: treść przeszła kontrolę i czeka na potwierdzony kontakt.' };
    }
    // PECR: wiadomość prywatna w social media to „electronic mail”; bez zgody tylko do spółki.
    if (!decided && current.channel === 'facebook_manual' && classifySubscriber(db, record).type !== 'CORPORATE') current = { ...current, status: 'DRAFT', consent_blocked: true, note: FACEBOOK_BLOCKED };
    // Pierwszy kontakt przed wysłaniem: opcjonalne 24 h Oskara i końcowe sprawdzenie. Nic nie wysyła.
    const first = !funnel.first_sent && (current.kind === 'website_review' || current.kind === 'website_build');
    const audit = current.kind === 'audit_report' && !funnel.audit_sent;
    const window = !decided && current.channel !== 'facebook_manual' && (first || audit) ? reviewWindow(db, record, current, now) : null;
    if (window?.state === 'DAMIAN_REVIEW_REQUESTED') current = { ...current, status: 'DAMIAN_REVIEW_REQUESTED' };
    else if (window?.state === 'NEEDS_DAMIAN') current = { ...current, status: 'NEEDS_HUMAN_EXCEPTION', note: window.reason };
    return { ...current, review, review_passes: result.passes, approach: recommendedApproach(message.kind, highIntent), window };
  });
  const price = clientPrice(record);
  const scope = ba?.expected?.work_items.reduce((total, item) => total + item.cost_gbp, 0) ?? null;
  return {
    company_key: record.key, outreach: 'not_started', auto_send: false, messages, recipient: record.contact.email,
    offer: offerStatus(messages, record.contact_readiness ? record.contact_readiness.readiness === 'CONTACT_READY' : false),
    pricing: price?.price_from != null ? introductoryModel({ package_name: price.name, standard_price: price.price_from, final: price.final, scope_cost: price.final ? scope : null }) : null,
  };
}

export const FACEBOOK_BLOCKED = 'Nie udało się jeszcze potwierdzić typu odbiorcy / podstawy kontaktu. PECR: bez zgody nie piszemy do sole tradera ani do firmy o nieznanym typie, także na Facebooku.';
export type MessageAction = { action: 'edit'; subject: string; text: string } | { action: 'approve' | 'reject'; decided_by: string };

export class MessageActionError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'ALREADY_DECIDED' | 'NOT_READY' | 'NOT_ENGLISH' | 'NEEDS_REVISION' | 'LINKARO_CONTENT', message: string) { super(message); }
}

/** Edycja albo decyzja człowieka. Zwraca zaktualizowany szkic. Nic nie wysyła. */
export function applyMessageAction(db: DatabaseSync, view: MessagesView, kind: MessageKind, input: MessageAction, nowIso: string): MessagesView['messages'][number] {
  const message = view.messages.find((item) => item.kind === kind);
  if (!message) throw new MessageActionError('NOT_FOUND', 'This message type is not available for this company');
  if (message.status === 'APPROVED' || message.status === 'REJECTED') throw new MessageActionError('ALREADY_DECIDED', `Already ${message.status}: decisions are never overwritten`);
  if (input.action === 'approve' && brandOf(kind) === 'LINKARO') throw new MessageActionError('LINKARO_CONTENT', 'To treść LINKARO: review i zgoda odbywają się w LINKARO, nie w Tidyrow');
  const upsert = db.prepare(`INSERT INTO message_drafts (company_key, kind, status, subject, body_text, cta_url, edited, source_hash, decided_by, decided_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (company_key, kind) DO UPDATE SET status = excluded.status, subject = excluded.subject, body_text = excluded.body_text, cta_url = excluded.cta_url, edited = excluded.edited,
      source_hash = excluded.source_hash, decided_by = excluded.decided_by, decided_at = excluded.decided_at, updated_at = excluded.updated_at`);
  if (input.action === 'edit') {
    // client_communication_locale = en-GB: edycja nie może wprowadzić polskiego tekstu do wiadomości dla klienta.
    if (introducesPolish(`${input.subject}\n${input.text}`, message.subject, message.text)) throw new MessageActionError('NOT_ENGLISH', NOT_ENGLISH_MESSAGE);
    upsert.run(view.company_key, kind, 'READY_FOR_HUMAN_REVIEW', input.subject, input.text, null, 1, message.source_hash, null, null, nowIso);
    return { ...message, subject: input.subject, text: input.text, edited: true, status: 'READY_FOR_HUMAN_REVIEW' };
  }
  if (input.action === 'approve' && message.note && blocking(message)) throw new MessageActionError('NOT_READY', message.note);
  // Communication Review (liczone na serwerze, nie z UI): tekst z błędami nie może zostać zatwierdzony. Review sam niczego nie zatwierdza.
  if (input.action === 'approve' && message.review.verdict === 'NEEDS_REVISION') {
    const first = message.review.checks.find((item) => item.status === 'FAIL');
    throw new MessageActionError('NEEDS_REVISION', `Communication Review: wymaga poprawek (${first?.label}: ${first?.detail}). Zastosuj poprawioną wersję albo popraw tekst.`);
  }
  const status = input.action === 'approve' ? 'APPROVED' as const : 'REJECTED' as const;
  upsert.run(view.company_key, kind, status, message.subject, message.text, message.cta?.url ?? null, message.edited ? 1 : 0, message.source_hash, input.decided_by, nowIso, nowIso);
  if (message.channel === 'facebook_manual') {
    // „Wysłane” na Facebooku to oświadczenie Oskara, nie potwierdzenie dostarczenia.
    if (status === 'APPROVED') db.prepare("INSERT INTO manual_sends (company_key, channel, message_hash, body_text, sent_by, sent_at) VALUES (?, 'facebook_manual', ?, ?, ?, ?)")
      .run(view.company_key, createHash('sha256').update(message.text).digest('hex'), message.text, input.decided_by, nowIso);
    return { ...message, status, decided_by: input.decided_by, decided_at: nowIso };
  }
  db.prepare(`INSERT INTO message_approvals (company_key, kind, brand, channel, decision, content_hash, subject, body_text, decided_by, decided_at, recipient)
    VALUES (?, ?, ?, 'EMAIL', ?, ?, ?, ?, ?, ?, ?)`)
    .run(view.company_key, kind, brandOf(kind), status, createHash('sha256').update(`${message.subject}\n${message.text}`).digest('hex'), message.subject, message.text, input.decided_by, nowIso, view.recipient);
  return { ...message, status, decided_by: input.decided_by, decided_at: nowIso };
}
