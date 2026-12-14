import { createHash } from 'node:crypto';
import { AREA_LABELS, type Area } from '../audit/scoring.js';
import { CLIENT_COMMUNICATION_LOCALE, introducesPolish, NOT_ENGLISH_MESSAGE } from '../i18n/locales.js';
import { CONTRACT_TEMPLATE, LEGAL_DRAFT_MARK, templateByHash, templateName } from './template.js';

/**
 * Contract Engine. Umowa = szablon prawny Tidyrow (plik 01, prawo Szkocji, wymaga przeglądu prawnego) + Schedule 1 (SOW).
 * SOW powstaje WYŁĄCZNIE z zakresu zaakceptowanego przez klienta i jest zamrażany jako wersja (Scope Baseline = v1).
 * Późniejsze zmiany: Change Request → wpływ na cenę/czas → decyzja człowieka (z potwierdzeniem klienta) → Change Order = nowa wersja.
 * System niczego nie wysyła ani nie podpisuje. Cała treść dla klienta: en-GB.
 */

export const CONTRACT_STATES = [
  'CLIENT_INTERESTED',
  'AGREED_SCOPE',
  'CONTRACT_DRAFT',
  'HUMAN_LEGAL_REVIEW',
  'CONTRACT_APPROVED_FOR_CLIENT',
  'CLIENT_ACCEPTED',
] as const;
export type ContractState = (typeof CONTRACT_STATES)[number] | 'CONTRACT_REJECTED';

/** Dozwolone przejścia. CONTRACT_DRAFT → HUMAN_LEGAL_REVIEW jest automatyczne (szkic zawsze idzie do przeglądu); reszta wymaga człowieka. */
const TRANSITIONS: Readonly<Record<ContractState, readonly ContractState[]>> = {
  CLIENT_INTERESTED: ['AGREED_SCOPE'],
  AGREED_SCOPE: ['CONTRACT_DRAFT'],
  CONTRACT_DRAFT: ['HUMAN_LEGAL_REVIEW'],
  HUMAN_LEGAL_REVIEW: ['CONTRACT_APPROVED_FOR_CLIENT', 'CONTRACT_REJECTED', 'CONTRACT_DRAFT'],
  CONTRACT_APPROVED_FOR_CLIENT: ['CLIENT_ACCEPTED', 'CONTRACT_REJECTED', 'CONTRACT_DRAFT'],
  CLIENT_ACCEPTED: [],
  CONTRACT_REJECTED: [],
};

export class ContractError extends Error {
  constructor(readonly code: 'BAD_TRANSITION' | 'NOT_READY' | 'NOT_ENGLISH' | 'HUMAN_REQUIRED' | 'VALIDATION', message: string) { super(message); }
}

export function transition(from: ContractState, to: ContractState, by: string | null): ContractState {
  if (!TRANSITIONS[from].includes(to)) throw new ContractError('BAD_TRANSITION', `Niedozwolone przejście ${from} → ${to}`);
  if (to !== 'HUMAN_LEGAL_REVIEW' && !by?.trim()) throw new ContractError('HUMAN_REQUIRED', `Przejście do ${to} wymaga decyzji człowieka`);
  return to;
}

export interface ScopeItem {
  /** Obszar audytu albo identyfikator pozycji dodanej Change Orderem. */
  id: string;
  area: Area | 'custom';
  label: string;
  deliverable: string;
  /** Kryterium sprawdzane tą samą metodą audytu (podstawa Improvement Commitment). */
  criteria: string;
  /** Ocena obszaru w audycie bazowym (0–10, zapisana w audycie), null dla pozycji custom. */
  baseline_score: number | null;
  price_gbp: number | null;
}

/** Zamrożony Statement of Work (Schedule 1). Po zapisie nie zmienia się nigdy; zmiana = nowa wersja. */
export interface StatementOfWork {
  /** Nowa strona: nie było wcześniejszej, więc nie ma audytu bazowego. Brak pola = poprawa istniejącej strony. */
  kind?: 'new_website';
  version: number;
  origin: 'baseline' | 'change_order';
  change_id: number | null;
  template: { id: string; hash: string; version: string };
  locale: typeof CLIENT_COMMUNICATION_LOCALE;
  client: { name: string; ch_number: string | null; website: string | null; location: string | null };
  package: { id: string; name: string } | null;
  included: ScopeItem[];
  not_included: string[];
  optional: Array<{ label: string; price_gbp: number | null }>;
  future_recommendations: string[];
  price_gbp: number;
  payment: { terms: string };
  timeline: { weeks: number };
  agreed: { by: string; at: string; client_confirmation: string };
  /** Metoda i wynik audytu bazowego: re-audyt musi użyć tej samej metody (inaczej BEFORE/AFTER jest zablokowane). */
  method: { audit_id: number; audit_date: string; score: number; grade: string | null; scoring_version: number | null; signals_version: number | null } | null;
  proposal_ref: string;
  notes: string | null;
}

export interface AgreedScopeInput {
  new_website?: boolean;
  company: StatementOfWork['client'];
  accepted_proposal: { status: string; decided_by: string | null; source_hash: string } | null;
  audit: { audit_id: number; status: string; score: number | null; grade: string | null; date: string; scores: Partial<Record<Area, number>>; scoring_version: number | null; signals_version: number | null } | null;
  package: { id: string; name: string; price_from_gbp: number } | null;
  /** Pozycje prac z audytu (Pricing Engine, tylko potwierdzone ustalenia). Same z siebie NIE są częścią umowy. */
  audit_work_items: Array<{ area: Area; label: string; cost_gbp: number }>;
  /** Decyzja: co klient zaakceptował (podzbiór pozycji audytu), co opcjonalne, cena, płatność, harmonogram. */
  agreement: {
    areas: string[];
    optional_areas?: string[];
    price_gbp: number;
    payment_terms: string;
    weeks: number;
    by: string;
    at: string;
    /** Jak klient potwierdził zakres (np. „email 12 Dec 2026”). Bez tego nie ma „zaakceptowanego” zakresu. */
    client_confirmation: string;
    notes?: string;
  };
}

/** Zakres nowej strony (bez audytu): klient wybiera pozycje, cena dotyczy całości. */
export const NEW_SITE_ITEMS = [
  { id: 'pages', label: 'Website pages', deliverable: 'A new website with a home page, services and contact pages.', criteria: 'The agreed pages are live and readable on phones and desktop.' },
  { id: 'enquiry', label: 'Contact details and enquiry form', deliverable: 'Contact details and an enquiry form that works on phones.', criteria: 'A test enquiry arrives at the agreed address.' },
  { id: 'local', label: 'Local search basics', deliverable: 'Page titles, descriptions, a sitemap and location details.', criteria: 'Each page has a title and description and the sitemap is available.' },
  { id: 'privacy', label: 'Privacy notice and measurement basics', deliverable: 'A privacy notice page and, with consent, visitor measurement.', criteria: 'The notice is published and measurement starts only after consent.' },
  { id: 'booking', label: 'Online booking link', deliverable: 'A link or button to the booking service chosen by the Client.', criteria: 'The link opens the chosen booking service.' },
] as const;

const english = (texts: Array<string | undefined>, company: string) => {
  if (texts.some((text) => text && introducesPolish(text, company))) throw new ContractError('NOT_ENGLISH', NOT_ENGLISH_MESSAGE);
};

export const sowHash = (sow: StatementOfWork): string => createHash('sha256').update(JSON.stringify(sow)).digest('hex').slice(0, 16);

/** Scope Baseline (SOW v1). Rzuca, jeśli zakres zawiera cokolwiek, czego klient nie zaakceptował albo czego nie ma w audycie/propozycji. */
export function buildScopeBaseline(input: AgreedScopeInput): StatementOfWork {
  const a = input.agreement;
  if (!input.accepted_proposal || input.accepted_proposal.status !== 'APPROVED' || !input.accepted_proposal.decided_by) throw new ContractError('NOT_READY', 'Zakres wymaga propozycji zatwierdzonej przez człowieka');
  if (!input.new_website && (!input.audit || input.audit.status !== 'ok' || input.audit.score === null)) throw new ContractError('NOT_READY', 'Zakres wymaga kompletnego, rzeczywistego audytu');
  if (!a.by.trim()) throw new ContractError('HUMAN_REQUIRED', 'Zakres zapisuje człowiek (by)');
  if (a.client_confirmation.trim().length < 3) throw new ContractError('VALIDATION', 'Podaj, jak klient potwierdził zakres (np. email z datą)');
  const offered = new Map<string, { area: Area | 'custom'; label: string; cost_gbp: number }>(input.new_website
    ? NEW_SITE_ITEMS.map((item) => [item.id, { area: 'custom', label: item.label, cost_gbp: 0 }])
    : input.audit_work_items.map((item) => [item.area as string, item]));
  const included = [...new Set(a.areas)];
  const optional = [...new Set(a.optional_areas ?? [])].filter((area) => !included.includes(area));
  if (!included.length) throw new ContractError('VALIDATION', 'Pusty zaakceptowany zakres prac');
  const outside = [...included, ...optional].filter((area) => !offered.has(area));
  if (outside.length) throw new ContractError('NOT_READY', `Pozycje spoza audytu/propozycji: ${outside.join(', ')} – najpierw nowa wycena`);
  if (!Number.isFinite(a.price_gbp) || a.price_gbp <= 0) throw new ContractError('VALIDATION', 'Cena musi być dodatnia');
  if (input.package && a.price_gbp < input.package.price_from_gbp) throw new ContractError('NOT_READY', `Cena £${a.price_gbp} poniżej ceny pakietu (£${input.package.price_from_gbp})`);
  if (!Number.isInteger(a.weeks) || a.weeks < 1 || a.weeks > 52) throw new ContractError('VALIDATION', 'Harmonogram: liczba tygodni 1–52');
  if (a.payment_terms.trim().length < 10) throw new ContractError('VALIDATION', 'Opisz strukturę płatności (en-GB)');
  english([a.payment_terms, a.notes, a.client_confirmation], input.company.name);
  const audit = input.audit;
  const item = (area: string): ScopeItem => {
    const source = offered.get(area)!;
    if (source.area === 'custom' || !audit) {
      const fresh = NEW_SITE_ITEMS.find((entry) => entry.id === area)!;
      return { id: area, area: 'custom', label: fresh.label, deliverable: fresh.deliverable, criteria: fresh.criteria, baseline_score: null, price_gbp: null };
    }
    return {
      id: area, area: source.area, label: AREA_LABELS[source.area] ?? source.label,
      deliverable: CONTRACT_TEMPLATE.area_deliverables[source.area], criteria: CONTRACT_TEMPLATE.area_criteria[source.area],
      baseline_score: audit.scores[source.area] ?? null, price_gbp: source.cost_gbp,
    };
  };
  const selected = new Set([...included, ...optional]);
  return {
    ...(input.new_website ? { kind: 'new_website' as const } : {}),
    version: 1,
    origin: 'baseline',
    change_id: null,
    template: { id: CONTRACT_TEMPLATE.id, hash: CONTRACT_TEMPLATE.hash, version: CONTRACT_TEMPLATE.version },
    locale: CLIENT_COMMUNICATION_LOCALE,
    client: input.company,
    package: input.package ? { id: input.package.id, name: input.package.name } : null,
    included: included.map(item),
    not_included: [...CONTRACT_TEMPLATE.sow_standard_exclusions],
    optional: optional.map((area) => ({ label: item(area).label, price_gbp: item(area).price_gbp })),
    future_recommendations: input.new_website ? [] : input.audit_work_items.filter((entry) => !selected.has(entry.area)).map((entry) => AREA_LABELS[entry.area] ?? entry.label),
    price_gbp: a.price_gbp,
    payment: { terms: a.payment_terms.trim() },
    timeline: { weeks: a.weeks },
    agreed: { by: a.by.trim(), at: a.at, client_confirmation: a.client_confirmation.trim() },
    method: input.new_website || !audit ? null : {
      audit_id: audit.audit_id, audit_date: audit.date, score: audit.score!, grade: audit.grade,
      scoring_version: audit.scoring_version, signals_version: audit.signals_version,
    },
    proposal_ref: input.accepted_proposal.source_hash,
    notes: a.notes?.trim() || null,
  };
}

export interface ChangeRequest {
  summary: string;
  add_items: Array<{ label: string; deliverable: string; criteria?: string; price_gbp?: number }>;
  remove_items: string[];
  price_delta_gbp: number;
  weeks_delta: number;
}

/** Wpływ zmiany na cenę i czas (pokazywany przed decyzją człowieka). */
export function changeImpact(sow: StatementOfWork, change: ChangeRequest): { price_before: number; price_after: number; weeks_before: number; weeks_after: number; removed: string[]; added: string[] } {
  return {
    price_before: sow.price_gbp, price_after: sow.price_gbp + change.price_delta_gbp,
    weeks_before: sow.timeline.weeks, weeks_after: sow.timeline.weeks + change.weeks_delta,
    removed: sow.included.filter((entry) => change.remove_items.includes(entry.id)).map((entry) => entry.label),
    added: change.add_items.map((entry) => entry.label),
  };
}

export function validateChangeRequest(sow: StatementOfWork, change: ChangeRequest): void {
  english([change.summary, ...change.add_items.flatMap((entry) => [entry.label, entry.deliverable, entry.criteria])], sow.client.name);
  const unknown = change.remove_items.filter((id) => !sow.included.some((entry) => entry.id === id));
  if (unknown.length) throw new ContractError('VALIDATION', `Pozycje do usunięcia nie są w SOW: ${unknown.join(', ')}`);
  if (!change.add_items.length && !change.remove_items.length && !change.price_delta_gbp && !change.weeks_delta) throw new ContractError('VALIDATION', 'Pusta zmiana');
  const impact = changeImpact(sow, change);
  if (impact.price_after <= 0) throw new ContractError('VALIDATION', 'Cena po zmianie musi być dodatnia');
  if (impact.weeks_after < 1 || impact.weeks_after > 52) throw new ContractError('VALIDATION', 'Harmonogram po zmianie: 1–52 tygodni');
  if (sow.included.length - change.remove_items.length + change.add_items.length < 1) throw new ContractError('VALIDATION', 'Zakres po zmianie nie może być pusty');
}

/** Change Order: NOWA wersja SOW z zatwierdzonej zmiany. Poprzednia wersja pozostaje nienaruszona. */
export function applyChangeOrder(sow: StatementOfWork, change: ChangeRequest, changeId: number, approval: { by: string; at: string; client_confirmation: string }): StatementOfWork {
  validateChangeRequest(sow, change);
  if (!approval.by.trim()) throw new ContractError('HUMAN_REQUIRED', 'Change Order wymaga decyzji człowieka');
  if (approval.client_confirmation.trim().length < 3) throw new ContractError('VALIDATION', 'Change Order wiąże dopiero po potwierdzeniu przez klienta na piśmie: podaj potwierdzenie');
  english([approval.client_confirmation], sow.client.name);
  const added: ScopeItem[] = change.add_items.map((entry, index) => ({
    id: `co${changeId}-${index + 1}`, area: 'custom', label: entry.label.trim(), deliverable: entry.deliverable.trim(),
    criteria: entry.criteria?.trim() || 'Confirmed in writing by the Client on delivery.', baseline_score: null, price_gbp: entry.price_gbp ?? null,
  }));
  return {
    ...sow,
    version: sow.version + 1,
    origin: 'change_order',
    change_id: changeId,
    included: [...sow.included.filter((entry) => !change.remove_items.includes(entry.id)), ...added],
    price_gbp: sow.price_gbp + change.price_delta_gbp,
    timeline: { weeks: sow.timeline.weeks + change.weeks_delta },
    agreed: { by: approval.by.trim(), at: approval.at, client_confirmation: approval.client_confirmation.trim() },
  };
}

const money = (value: number) => `£${value.toLocaleString('en-GB')}`;
const day = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/** Powody, dla których umowa przestaje być standardowa (§5): wybiera je człowiek albo wykrywa je treść pozycji. */
export const NON_STANDARD_REASONS = {
  terms_changed: 'zmienione warunki bazowe',
  liability: 'niestandardowa odpowiedzialność',
  legal_clauses: 'klient chce zmian klauzul prawnych',
  ip: 'niestandardowe prawa autorskie / IP',
  warranty: 'specjalne gwarancje',
  deviation: 'odstępstwo od wzoru',
  large_project: 'duży projekt indywidualny',
} as const;
export type NonStandardReason = keyof typeof NON_STANDARD_REASONS;
export type ReviewNeed = 'NONE' | 'RECOMMENDED' | 'REQUIRED';

const LEGAL_WORDS: ReadonlyArray<[RegExp, NonStandardReason]> = [
  [/\bliabilit|\bindemn/i, 'liability'],
  [/\bwarrant|\bguarant/i, 'warranty'],
  [/intellectual property|\bownership\b|\bcopyright\b|\bexclusiv/i, 'ip'],
  [/\brefund|\bpenalt|\bterminat|\bclause\b|terms and conditions/i, 'legal_clauses'],
];

/** Wolny tekst, który trafia do umowy: płatność, uwagi i pozycje z Change Orderów. */
export function detectNonStandard(sow: StatementOfWork): NonStandardReason[] {
  const text = [sow.payment.terms, sow.notes ?? '', ...sow.included.filter((item) => item.area === 'custom').flatMap((item) => [item.label, item.deliverable, item.criteria])].join('\n');
  return LEGAL_WORDS.filter(([pattern]) => pattern.test(text)).map(([, reason]) => reason);
}

export const reviewNeed = (reasons: readonly NonStandardReason[]): ReviewNeed =>
  !reasons.length ? 'NONE' : reasons.every((reason) => reason === 'large_project') ? 'RECOMMENDED' : 'REQUIRED';

/** Niewypełnione pola w tekście umowy blokują zatwierdzenie dla klienta. */
export const openPlaceholders = (text: string): string[] => text.match(/\[(TO BE [^\]]*|e\.g\.[^\]]*|[^\]]*describe[^\]]*)\]/g) ?? [];

export interface RenderOptions {
  /** Wzór tej wersji ma przegląd prawny i zgodę Oskara. */
  active: boolean;
  /** Improvement Commitment tylko, gdy jego treść jest zatwierdzona. */
  commitment: boolean;
  /** Dane strony Tidyrow (te same dla każdej umowy); bez nich pole zostaje puste i umowa nie przejdzie do klienta. */
  party?: string | null;
}

/** Tekst umowy (en-GB): wzór zapisany w SOW + Schedule 1 z zamrożonego SOW + Schedule 2. Nigdy nie jest wysyłany przez system. */
export function renderContract(sow: StatementOfWork, options: RenderOptions = { active: false, commitment: false }): string {
  const t = templateByHash(sow.template.hash);
  if (!t) throw new ContractError('NOT_READY', `Brak pliku wzoru #${sow.template.hash}, na którym powstała umowa`);
  const parties = t.parties_placeholder.map((line) => (options.party && line.startsWith('Tidyrow Systems') ? `Tidyrow Systems ("Tidyrow"): ${options.party}.` : line));
  const mark = options.active ? `${templateName(t)} – approved standard template` : `${LEGAL_DRAFT_MARK} – template ${templateName(t)} #${t.hash}`;
  return [
    `[${mark} – Schedule 1 version ${sow.version} – NOT SENT, NOT SIGNED]`,
    '',
    t.title.toUpperCase(),
    '',
    ...parties.map((line) => line.replace('{client}', `${sow.client.name}${sow.client.ch_number ? ` (Companies House ${sow.client.ch_number})` : ''}${sow.client.location ? `, ${sow.client.location}` : ''}.`)),
    '',
    t.recital,
    '',
    ...t.general_terms,
    '',
    `SCHEDULE 1: SERVICES, DELIVERABLES AND FEES (version ${sow.version}${sow.origin === 'change_order' ? `, Change Order ${sow.change_id}` : ', scope baseline'})`,
    '',
    `Client: ${sow.client.name}${sow.client.ch_number ? ` (Companies House ${sow.client.ch_number})` : ''}`,
    ...(sow.client.website ? [`Website: ${sow.client.website}`] : []),
    ...(sow.package ? [`Package: ${sow.package.name}`] : []),
    sow.method
      ? `Starting point: Tidyrow website check of ${day(sow.method.audit_date)}, score ${sow.method.score}/100${sow.method.grade ? ` (${sow.method.grade})` : ''}.`
      : 'Starting point: there is no existing website. A first Tidyrow website check is made after delivery.',
    '',
    'INCLUDED IN SCOPE',
    ...sow.included.map((entry) => `- ${entry.label}${entry.baseline_score !== null ? ` (currently ${entry.baseline_score}/10)` : ''}: ${entry.deliverable} Agreed criteria: ${entry.criteria}`),
    '',
    'NOT INCLUDED',
    ...sow.not_included.map((line) => `- ${line}`),
    ...(sow.optional.length ? ['', 'OPTIONAL (only if agreed separately in writing)', ...sow.optional.map((entry) => `- ${entry.label}${entry.price_gbp !== null ? `: from ${money(entry.price_gbp)}` : ''}`)] : []),
    ...(sow.future_recommendations.length ? ['', 'FUTURE RECOMMENDATIONS (not part of this agreement)', ...sow.future_recommendations.map((label) => `- ${label}`)] : []),
    '',
    `Fee (fixed price): ${money(sow.price_gbp)}. ${t.schedule1_fixed.vat}`,
    `Payment schedule: ${sow.payment.terms}`,
    `Estimated timetable: about ${sow.timeline.weeks} week(s) from receiving the deposit, website access and all Client Materials.`,
    `Revision rounds included: ${t.schedule1_fixed.revision_rounds}`,
    `Hourly rate for out-of-scope work: ${t.schedule1_fixed.hourly_rate}`,
    `Domain and hosting: ${t.schedule1_fixed.domain_hosting}`,
    `Support after go-live: ${t.schedule1_fixed.support_after_go_live}`,
    ...(sow.notes ? [`Notes: ${sow.notes}`] : []),
    ...(options.commitment ? ['', 'IMPROVEMENT COMMITMENT', ...t.improvement_commitment.map((line, index) => `${index + 1}. ${line}`)] : []),
    '',
    'Additional terms for website projects',
    ...t.schedule1_additional_terms,
    '',
    ...t.schedule2,
  ].join('\n');
}
