import type { DatabaseSync } from 'node:sqlite';
import { measurementBaseline } from '../contracts/baseline.js';
import { AREAS, AREA_LABELS, areaScores, measuredPageSpeed, type AuditFacts } from '../audit/scoring.js';
import { findingsFor, type Finding } from '../audit/findings.js';
import { buildOfferDrafts, OFFER_STATUS } from '../pricing/offers.js';
import { CLIENT_COMMUNICATION_LOCALE } from '../i18n/locales.js';
import { clientSafeLines } from './client-safe.js';

/**
 * Company 360: BEFORE → EXPECTED → AFTER.
 *  - BEFORE: pierwszy audyt z wynikiem (punkt odniesienia; nigdy nie nadpisywany – audyty są tylko dopisywane).
 *  - EXPECTED: obszary i zakres prac z wyceny. To SZACUNEK: bez przewidywanego wyniku liczbowego, oznaczony jako niegwarantowany.
 *  - AFTER: wyłącznie najnowszy PRAWDZIWY ponowny audyt (ten sam silnik i metodologia). Bez re-audytu AFTER = null.
 * Moduł tylko czyta bazę Tidyrow. Szkic propozycji wymaga akceptacji człowieka; nic nie jest wysyłane.
 */

interface AuditRow { audit_id: number; audit_date: string; audit_status: string; audit_score: number | null; audit_grade: string | null; facts: string | null; scores: string | null; scoring_version: number | null; signals_version: number | null }

export interface AuditSnapshot {
  audit_id: number;
  label: string;
  date: string;
  status: string;
  score: number | null;
  grade: string | null;
  areas: Array<{ area: string; label: string; score: number }>;
  pagespeed: number | null;
  lcp: string | null;
  cls: string | null;
  tbt: string | null;
  scoring_version: number | null;
  signals_version: number | null;
  findings: Finding[];
  /** Fakty potrzebne do przypisania zmian (tylko odczyt). */
  facts: AuditFacts | null;
}

/** Jeden element „co zmieniliśmy”: opis (EN) i klucze faktów audytu, na które zmiana ma wpływać. */
export interface WorkChange { element: string; facts: string[] }

/**
 * Fakt audytu → obszary punktacji, w których ten fakt jest używany (zgodnie z areaScores w scoring.ts).
 * Służy wyłącznie do rozdzielenia: zmiana zadeklarowana vs zmiana niezwiązana. Nie wpływa na wynik.
 */
export const FACT_AREAS: Readonly<Record<string, readonly string[]>> = {
  title: ['seo'], meta_description: ['seo'], h1: ['seo'], structured_data: ['seo'], robots_txt: ['seo'],
  sitemap_xml_urls: ['seo', 'landing'], internal_links: ['seo', 'landing'],
  pagespeed_mobile: ['speed'], server_time_s: ['speed'],
  phone_link: ['cro'], form: ['cro', 'leads'], prices_shown: ['cro'], reviews: ['cro', 'trust'],
  booking: ['leads'], chat_widget: ['leads'], whatsapp: ['leads'], newsletter: ['newsletter'],
  https: ['trust'], privacy_link: ['trust'], cookie_notice: ['trust'],
  google_analytics: ['tracking'], meta_pixel: ['tracking'], other_analytics: ['tracking'],
};

/** Fakty porównywane między BEFORE i AFTER (wszystko, co wpływa na wynik lub findings). */
const COMPARED_FACTS = Object.keys(FACT_AREAS).filter((key) => key !== 'pagespeed_mobile');

export interface BeforeAfter {
  firm_id: string;
  history: Array<Pick<AuditSnapshot, 'audit_id' | 'label' | 'date' | 'status' | 'score' | 'grade'>>;
  /** Ostatnie „prace wykonane” zgłoszone przez człowieka; bez tego znacznika nie ma AFTER (kolejne audyty to zwykłe re-audyty). */
  work: { completed_at: string; summary: string; decided_by: string; changes: WorkChange[] } | null;
  /** Re-audyt po pracach, którego NIE wolno porównać (niekompletny lub inna metodologia). */
  after_blocked: { audit_id: number; reason: string } | null;
  before: AuditSnapshot | null;
  expected: {
    kind: 'ESTIMATE';
    guaranteed: false;
    notice: string;
    package: string | null;
    price_from_gbp: number | null;
    scope_gbp: number | null;
    work_items: Array<{ area: string; label: string; current: number; cost_gbp: number }>;
    areas_expected_to_improve: string[];
  } | null;
  after: AuditSnapshot | null;
  comparison: {
    score_delta: number | null;
    grade: { before: string | null; after: string | null };
    areas: Array<{ area: string; label: string; before: number; after: number; delta: number }>;
    pagespeed: { before: number | null; after: number | null; comparable: boolean };
    lcp: { before: string | null; after: string | null };
    resolved: Finding[];
    remaining: Finding[];
    new: Finding[];
    /** Rozdzielenie: co zmieniliśmy (i czy audyt to widzi), co zmierzono jako związane, co zmieniło się niezależnie od prac. */
    attribution: {
      declared: Array<{ element: string; facts: Array<{ key: string; before: unknown; after: unknown; observed: boolean }>; score_effect_areas: string[] }>;
      related_area_deltas: Array<{ area: string; label: string; delta: number; via: string[] }>;
      unrelated_area_deltas: Array<{ area: string; label: string; delta: number; via: string[] }>;
      unrelated_fact_changes: Array<{ key: string; before: unknown; after: unknown }>;
      performance: { note: string; pagespeed: string; lcp: string; cls: string; tbt: string };
    };
  } | null;
  proposal: { status: typeof OFFER_STATUS; outreach: 'not_started'; text: string } | null;
  report: { status: 'AWAITING_RE_AUDIT' | 'READY_FOR_HUMAN_REVIEW'; source: 'measured audits only' };
}

export const EXPECTED_NOTICE = 'ESTIMATED / EXPECTED IMPROVEMENT – NOT A GUARANTEED RESULT. Only a real re-audit with the same method measures the result.';

/** Klucz porównania findings: ten sam problem z inną liczbą (np. PageSpeed 41 → 47) to nadal ten sam problem. */
const findingKey = (finding: Finding) => `${finding.area}:${finding.text.replace(/[0-9.,]+/g, '#')}`;

function parse<T>(text: string | null): T | null {
  try { return text ? (JSON.parse(text) as T) : null; } catch { return null; }
}

function snapshot(row: AuditRow, label: string): AuditSnapshot {
  const facts = parse<AuditFacts>(row.facts);
  // Oceny obszarów z ZAPISANEGO wyniku audytu (nie przeliczane bieżącym kodem): zmiana metodologii nie zmienia historii.
  const scores = parse<Record<string, number>>(row.scores) ?? (facts ? areaScores(facts) : null);
  return {
    audit_id: row.audit_id,
    label,
    date: row.audit_date,
    status: row.audit_status,
    score: row.audit_score,
    grade: row.audit_grade,
    areas: scores ? AREAS.map((area) => ({ area, label: AREA_LABELS[area], score: scores[area] ?? 0 })) : [],
    pagespeed: facts ? measuredPageSpeed(facts) : null,
    lcp: facts?.pagespeed_mobile?.lcp || null,
    cls: facts?.pagespeed_mobile?.cls || null,
    tbt: facts?.pagespeed_mobile?.tbt || null,
    scoring_version: row.scoring_version,
    signals_version: row.signals_version,
    findings: facts ? findingsFor(facts) : [],
    facts,
  };
}

const factValue = (facts: AuditFacts | null, key: string): unknown => (facts ? (facts as unknown as Record<string, unknown>)[key] ?? null : null);
const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Dlaczego audyt po pracach nie może być AFTER (null = można porównać). Ta sama metodologia i komplet pomiarów są warunkiem. */
export function afterBlockReason(before: AuditSnapshot, candidate: AuditRow, pending: boolean): string | null {
  if (pending || candidate.audit_status !== 'ok') return 'Re-audit not complete yet (both stages must finish).';
  if (candidate.scoring_version !== before.scoring_version) return `Different scoring method (v${candidate.scoring_version ?? '?'} vs BEFORE v${before.scoring_version ?? '?'}): not comparable.`;
  if (candidate.signals_version !== before.signals_version) return `Different signals method (v${candidate.signals_version ?? '?'} vs BEFORE v${before.signals_version ?? '?'}): not comparable.`;
  const facts = parse<AuditFacts>(candidate.facts);
  // Speed liczony z PageSpeed albo (gdy brak pomiaru) z TTFB: porównanie tylko przy tym samym źródle po obu stronach.
  if (!facts || (before.pagespeed === null) !== (measuredPageSpeed(facts) === null)) return 'PageSpeed measured on only one of the two audits: not comparable.';
  return null;
}

/** Rozdziela różnice na: zadeklarowane zmiany, różnice obszarów wynikające z nich i różnice niezwiązane z pracami. */
export function attribute(before: AuditSnapshot, after: AuditSnapshot, changes: WorkChange[], areaDeltas: Array<{ area: string; label: string; delta: number }>): NonNullable<BeforeAfter['comparison']>['attribution'] {
  const declaredKeys = new Set(changes.flatMap((change) => change.facts));
  const changedFacts = COMPARED_FACTS.filter((key) => !sameValue(factValue(before.facts, key), factValue(after.facts, key)));
  const viaFor = (area: string) => changedFacts.filter((key) => FACT_AREAS[key]?.includes(area));
  const speedVia = (area: string) => (area === 'speed' && before.pagespeed !== after.pagespeed ? ['pagespeed_mobile'] : []);
  const moved = areaDeltas.filter((area) => area.delta !== 0).map((area) => ({ ...area, via: [...viaFor(area.area), ...speedVia(area.area)] }));
  // Obszar jest „związany”, tylko gdy KAŻDY fakt, który go zmienił, był zadeklarowany jako nasza zmiana.
  const related = moved.filter((area) => area.via.length > 0 && area.via.every((key) => declaredKeys.has(key)));
  const show = (before_: string | number | null, after_: string | number | null) => `${before_ ?? '–'} → ${after_ ?? '–'}`;
  return {
    declared: changes.map((change) => ({
      element: change.element,
      facts: change.facts.map((key) => {
        const b = key === 'pagespeed_mobile' ? before.pagespeed : factValue(before.facts, key);
        const a = key === 'pagespeed_mobile' ? after.pagespeed : factValue(after.facts, key);
        return { key, before: b, after: a, observed: !sameValue(b, a) };
      }),
      score_effect_areas: related.filter((area) => area.via.some((key) => change.facts.includes(key))).map((area) => area.label),
    })),
    related_area_deltas: related,
    unrelated_area_deltas: moved.filter((area) => !related.includes(area)),
    unrelated_fact_changes: changedFacts.filter((key) => !declaredKeys.has(key)).map((key) => ({ key, before: factValue(before.facts, key), after: factValue(after.facts, key) })),
    performance: {
      note: declaredKeys.has('pagespeed_mobile') ? 'Performance work was declared.' : 'No performance work was declared: speed differences are measurement variation or unrelated changes, not our work.',
      pagespeed: show(before.pagespeed, after.pagespeed), lcp: show(before.lcp, after.lcp), cls: show(before.cls, after.cls), tbt: show(before.tbt, after.tbt),
    },
  };
}

export function beforeAfter(db: DatabaseSync, firmId: string): BeforeAfter {
  const rows = db.prepare(
    `SELECT audit_id, audit_date, audit_status, audit_score, audit_grade, facts, scores, scoring_version, signals_version FROM audits WHERE firm_id = ? ORDER BY audit_date ASC, audit_id ASC`,
  ).all(firmId) as unknown as AuditRow[];
  const scored = rows.filter((row) => row.audit_score !== null && row.facts);
  // Projekt z umową: BEFORE = audyt bazowy pomiaru z zamrożonego SOW (ta sama metoda). Bez umowy: pierwszy audyt z wynikiem.
  const project = measurementBaseline(db, firmId);
  const baseline = project ? (project.audit_id !== null ? scored.find((row) => row.audit_id === project.audit_id) ?? null : null) : scored[0] ?? null;
  const workRow = db.prepare('SELECT completed_at, summary, decided_by, changes FROM work_completions WHERE firm_id = ? ORDER BY completed_at DESC, id DESC LIMIT 1').get(firmId) as
    | { completed_at: string; summary: string; decided_by: string; changes: string | null } | undefined;
  const work: BeforeAfter['work'] = workRow ? { completed_at: workRow.completed_at, summary: workRow.summary, decided_by: workRow.decided_by, changes: parse<WorkChange[]>(workRow.changes) ?? [] } : null;
  const before = baseline ? snapshot(baseline, 'BEFORE (baseline)') : null;
  const isPending = (row: AuditRow) => Boolean(db.prepare(`SELECT 1 FROM audit_queue WHERE firm_id = ? AND audit_id = ? AND state IN ('queued', 'leased')`).get(firmId, row.audit_id));
  // AFTER = najnowszy audyt PO zgłoszeniu prac, ale tylko kompletny i tą samą metodologią co BEFORE. Inaczej: brak AFTER i powód.
  const afterWork = work && baseline ? scored.filter((row) => row.audit_id !== baseline.audit_id && row.audit_date > work.completed_at && row.audit_date > baseline.audit_date) : [];
  const newestAfterWork = afterWork.length ? afterWork[afterWork.length - 1]! : null;
  const blockReason = newestAfterWork && before ? afterBlockReason(before, newestAfterWork, isPending(newestAfterWork)) : null;
  const latest = newestAfterWork && !blockReason ? newestAfterWork : null;
  const labelFor = (row: AuditRow): string => {
    if (baseline && row.audit_id === baseline.audit_id) return 'BEFORE (baseline)';
    if (!baseline || row.audit_id < baseline.audit_id || row.audit_score === null) return 'No score';
    if (latest && row.audit_id === latest.audit_id) return 'AFTER IMPLEMENTATION';
    return work && row.audit_date > work.completed_at ? 'RE-AUDIT (after work)' : 'RE-AUDIT (no work recorded)';
  };
  const after = latest ? snapshot(latest, 'AFTER IMPLEMENTATION') : null;

  const draft = buildOfferDrafts(db, { firmIds: [firmId] })[0] ?? null;
  // Szacunek celowo BEZ `estimated_score_after`: przewidywany wynik nie jest pomiarem.
  const expected = draft && before ? {
    kind: 'ESTIMATE' as const,
    guaranteed: false as const,
    notice: EXPECTED_NOTICE,
    package: draft.package?.name ?? null,
    price_from_gbp: draft.price_from_gbp,
    scope_gbp: draft.scope_gbp,
    work_items: draft.work_items.map(({ area, label, current, cost_gbp }) => ({ area, label, current, cost_gbp })),
    areas_expected_to_improve: [...new Set(draft.work_items.map((item) => item.label))],
  } : null;

  // Propozycja = AKTUALNY audyt (najnowszy), tylko gdy jest kompletny: status ok i żaden etap tego audytu nie czeka.
  // Audyt częściowy/nieudany nie daje propozycji (rekomendacja byłaby oparta na niekompletnych danych).
  const newest = rows[rows.length - 1] ?? null;
  const newestPending = newest ? Boolean(db.prepare(`SELECT 1 FROM audit_queue WHERE firm_id = ? AND audit_id = ? AND state IN ('queued', 'leased')`).get(firmId, newest.audit_id)) : true;
  // Po zgłoszeniu prac najnowszy audyt to AFTER: nowej propozycji wtedy nie tworzymy (projekt już zrealizowany).
  const current = !work && newest && newest.audit_status === 'ok' && newest.audit_score !== null && newest.facts && !newestPending ? snapshot(newest, 'CURRENT') : null;
  const currentExpected = current && expected ? expected : null;

  let comparison: BeforeAfter['comparison'] = null;
  if (before && after) {
    const afterKeys = new Set(after.findings.map(findingKey));
    const beforeKeys = new Set(before.findings.map(findingKey));
    comparison = {
      score_delta: before.score !== null && after.score !== null ? after.score - before.score : null,
      grade: { before: before.grade, after: after.grade },
      areas: before.areas.map((area) => {
        const later = after.areas.find((item) => item.area === area.area)?.score ?? area.score;
        return { area: area.area, label: area.label, before: area.score, after: later, delta: later - area.score };
      }),
      pagespeed: { before: before.pagespeed, after: after.pagespeed, comparable: before.pagespeed !== null && after.pagespeed !== null },
      lcp: { before: before.lcp, after: after.lcp },
      resolved: before.findings.filter((finding) => !afterKeys.has(findingKey(finding))),
      remaining: after.findings.filter((finding) => beforeKeys.has(findingKey(finding))),
      new: after.findings.filter((finding) => !beforeKeys.has(findingKey(finding))),
      attribution: { declared: [], related_area_deltas: [], unrelated_area_deltas: [], unrelated_fact_changes: [], performance: { note: '', pagespeed: '', lcp: '', cls: '', tbt: '' } },
    };
    comparison.attribution = attribute(before, after, work?.changes ?? [], comparison.areas);
  }

  return {
    firm_id: firmId,
    work,
    after_blocked: newestAfterWork && blockReason ? { audit_id: newestAfterWork.audit_id, reason: blockReason } : null,
    history: rows.map((row) => ({ audit_id: row.audit_id, label: labelFor(row), date: row.audit_date, status: row.audit_status, score: row.audit_score, grade: row.audit_grade })),
    before,
    expected,
    after,
    comparison,
    proposal: draft && current && draft.price_from_gbp !== null ? { status: OFFER_STATUS, outreach: 'not_started', text: proposalText(draft.company_name, draft.website, current, currentExpected) } : null,
    report: { status: comparison ? 'READY_FOR_HUMAN_REVIEW' : 'AWAITING_RE_AUDIT', source: 'measured audits only' },
  };
}

const gbp = (value: number | null) => (value === null ? 'on request' : `£${value.toLocaleString(CLIENT_COMMUNICATION_LOCALE)}`);

/** Szkic propozycji (do edycji i akceptacji przez człowieka). Bez obietnic wyniku: tylko fakty z audytu i zakres prac. */
export function proposalText(company: string, website: string, before: AuditSnapshot, expected: BeforeAfter['expected']): string {
  const top = before.findings.filter((finding) => finding.confidence === 'confirmed' && finding.severity !== 'low').slice(0, 5);
  const lines = [
    `Subject: A quick review of ${website.replace(/^https?:\/\//, '').replace(/\/$/, '')}`,
    '',
    `Hello ${company} team,`,
    '',
    `We reviewed your website with the Tidyrow audit (${new Date(before.date).toLocaleDateString(CLIENT_COMMUNICATION_LOCALE, { day: 'numeric', month: 'long', year: 'numeric' })}). It scored ${before.score ?? '–'}/100 (grade ${before.grade ?? '–'})${before.pagespeed !== null ? `, with a mobile PageSpeed of ${before.pagespeed}/100${before.lcp ? ` and LCP of ${before.lcp}` : ''}` : ''}.`,
    '',
    'What we found that may be holding the site back:',
    ...top.map((finding) => `- ${finding.text}`),
    // CLIENT_SAFE_EXPLANATION: wyjaśnienie pozornie sprzecznych faktów (dane i problemy bez zmian).
    ...clientSafeLines({ score: before.score, pagespeed: before.pagespeed, findings: top }),
  ];
  if (expected) {
    lines.push('', 'What we recommend:', ...expected.work_items.map((item) => `- ${item.label} (currently ${item.current}/100)`));
    lines.push('', `Recommended package: ${expected.package ?? 'to be agreed'}, from ${gbp(expected.price_from_gbp)}.`);
  }
  lines.push(
    '',
    'After the work is done, we check the site again with exactly the same audit, so you can see the measured before-and-after difference rather than a promise.',
    '',
    'Kind regards,',
    'Tidyrow',
    '',
    '[DRAFT – REQUIRES HUMAN APPROVAL – NOT SENT]',
  );
  return lines.join('\n');
}
