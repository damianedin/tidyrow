import type { PageSpeedMobile } from './pagespeed.js';
import type { Signals } from './signals.js';

/**
 * Punktacja regułowa 0–100. Czysta funkcja zapisanych faktów: te same fakty zawsze dają ten sam wynik.
 * AI nie uczestniczy w punktacji (komentarz AI, jeśli powstanie, jest osobnym polem).
 * Obszary i ich reguły to port auditRules() z audyt.php (każdy obszar 0–10); wagi poniżej zamieniają je na 0–100.
 * Zmiana reguł lub wag = podniesienie SCORING_VERSION; stare audyty można wtedy przeliczyć poleceniem `rescore`.
 */
// v3: strony usług z nawigacji liczą się jak rozbudowana witryna; analityka bez cookies nie wymaga informacji o cookies.
// Fakty starszych audytów nie mają nowych pól, więc dają ten sam wynik co w v2 (historia bez zmian).
export const SCORING_VERSION = 3;

export const AREAS = ['seo', 'speed', 'cro', 'landing', 'leads', 'newsletter', 'trust', 'tracking'] as const;
export type Area = (typeof AREAS)[number];

export const AREA_LABELS: Readonly<Record<Area, string>> = {
  seo: 'SEO & Google',
  speed: 'Speed & mobile',
  cro: 'Conversion (CRO)',
  landing: 'Landing pages',
  leads: 'Lead capture',
  newsletter: 'Newsletter & returning visitors',
  trust: 'Trust & legal',
  tracking: 'Tracking',
};

/** Wagi sumują się do 100: szybkość i SEO decydują o odbiorze strony najmocniej. */
export const AREA_WEIGHTS: Readonly<Record<Area, number>> = {
  seo: 20,
  speed: 20,
  trust: 15,
  cro: 15,
  leads: 10,
  landing: 10,
  tracking: 5,
  newsletter: 5,
};

export type Grade = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

/** Dolne granice klas (włącznie). Poniżej 25 punktów: F. */
export const GRADE_BANDS: ReadonlyArray<readonly [Grade, number]> = [
  ['A', 85],
  ['B', 70],
  ['C', 55],
  ['D', 40],
  ['E', 25],
  ['F', 0],
];

export function gradeFor(score: number): Grade {
  for (const [grade, minimum] of GRADE_BANDS) if (score >= minimum) return grade;
  return 'F';
}

/** Fakty zapisane w audycie: sygnały strony plus (opcjonalnie) pomiar PageSpeed. */
export type AuditFacts = Signals & { pagespeed_mobile?: PageSpeedMobile | null };

export interface ScoreResult {
  scores: Record<Area, number>;
  score: number;
  grade: Grade;
  /** false, gdy brakuje pomiaru PageSpeed: obszar „speed” jest wtedy szacowany z czasu odpowiedzi serwera. */
  comparable: boolean;
  scoringVersion: number;
}

/**
 * Pomiar PageSpeed, któremu można ufać. Wpisy sprzed poprawki zamieniały brak wyniku (null) na 0 bez LCP i TBT;
 * prawdziwy wynik 0 zawsze ma LCP, więc 0 bez LCP i TBT to brak pomiaru.
 */
export function measuredPageSpeed(facts: AuditFacts): number | null {
  const ps = facts.pagespeed_mobile;
  if (!ps || typeof ps.score !== 'number') return null;
  if (ps.score === 0 && ps.lcp === '' && ps.tbt === '') return null;
  return ps.score;
}

/** TTFB w sekundach albo null dla starszych audytów, które mierzyły czas całego pobrania. */
export function ttfbSeconds(facts: AuditFacts): number | null {
  return facts.server_time_basis === 'ttfb' ? facts.server_time_s : null;
}

const pts = (condition: boolean, points: number): number => (condition ? points : 0);

/** Oceny obszarów 0–10, wprost z auditRules() w audyt.php. */
export function areaScores(facts: AuditFacts): Record<Area, number> {
  const psi = measuredPageSpeed(facts);
  const ttfb = ttfbSeconds(facts);
  const services = facts.service_pages?.length ?? 0;
  const manyPages = facts.sitemap_xml_urls >= 10 || facts.internal_links >= 15 || services >= 3;
  return {
    seo: Math.min(
      10,
      pts(facts.title !== '', 2) + pts(facts.meta_description !== '', 2) + pts(facts.h1.length === 1, 1) + pts(facts.structured_data, 1) +
        pts(facts.sitemap_xml_urls > 0, 1) + pts(facts.robots_txt, 1) + pts(manyPages, 2),
    ),
    speed: psi !== null ? Math.round(psi / 10) : ttfb !== null && ttfb < 1.5 ? 6 : 4,
    cro: Math.min(10, 2 + pts(facts.phone_link, 2) + pts(facts.form, 2) + pts(facts.prices_shown, 2) + pts(facts.reviews, 2)),
    landing: Math.min(10, 2 + pts(facts.internal_links >= 10, 3) + pts(facts.sitemap_xml_urls >= 10 || services >= 3, 3) + pts(services >= 1, 2)),
    leads: Math.min(10, 1 + pts(facts.form, 3) + pts(facts.booking, 3) + pts(facts.chat_widget || facts.whatsapp, 3)),
    newsletter: pts(facts.newsletter, 6) + 1,
    trust: Math.min(10, pts(facts.https, 3) + pts(facts.privacy_link, 3) + pts(facts.reviews, 3) + pts(facts.cookie_notice || facts.analytics_cookies === 'no', 1)),
    tracking: Math.min(10, 1 + pts(facts.google_analytics, 4) + pts(facts.meta_pixel, 3) + pts(facts.other_analytics.length > 0, 2)),
  };
}

export function scoreFacts(facts: AuditFacts): ScoreResult {
  const scores = areaScores(facts);
  // Arytmetyka całkowitoliczbowa (ocena × waga), żeby wynik nie zależał od błędów zaokrągleń liczb zmiennoprzecinkowych.
  const weighted = AREAS.reduce((sum, area) => sum + scores[area] * AREA_WEIGHTS[area], 0);
  const score = Math.round(weighted / 10);
  return { scores, score, grade: gradeFor(score), comparable: measuredPageSpeed(facts) !== null, scoringVersion: SCORING_VERSION };
}
