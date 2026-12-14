import { NEW_SITE_PACKAGE } from './public-policy.js';
import { AREAS, AREA_LABELS, AREA_WEIGHTS, type Area } from '../audit/scoring.js';

/**
 * Pricing Engine (propozycja dla człowieka – NIE oferta, nic nie jest wysyłane).
 *
 *   AUDIT → problemy → rzeczywisty zakres prac → pakiet → cena „od” → Before/After
 *
 * Cena nie wynika z samych punktów: pakiet z przedziału wyniku jest PODNOSZONY, gdy rzeczywisty zakres prac
 * (problemy w obszarach audytu) go przekracza, a strona niedostępna / brak strony to zawsze Rescue (nowa strona).
 * Moduł tylko czyta wynik audytu; scoring Tidyrow pozostaje bez zmian.
 */

export type PackageId = 'rescue' | 'rebuild' | 'growth' | 'optimise' | 'protect' | 'website';

export interface PricingPackage {
  id: PackageId;
  name: string;
  minScore: number;
  maxScore: number;
  priceFromGbp: number;
}

/** Od najtańszego. Przedziały wyniku audytu (0–100). */
export const PACKAGES: readonly PricingPackage[] = [
  { id: 'protect', name: 'Protect', minScore: 85, maxScore: 100, priceFromGbp: 249 },
  { id: 'optimise', name: 'Optimise', minScore: 70, maxScore: 84, priceFromGbp: 495 },
  { id: 'growth', name: 'Growth', minScore: 55, maxScore: 69, priceFromGbp: 795 },
  { id: 'rebuild', name: 'Rebuild', minScore: 40, maxScore: 54, priceFromGbp: 995 },
  { id: 'rescue', name: 'Rescue', minScore: 0, maxScore: 39, priceFromGbp: 1495 },
];

/** Koszt naprawy obszaru (GBP) przy wyniku krytycznym (<40); przy „do poprawy” (40–69) połowa. */
export const AREA_WORK_GBP: Readonly<Record<Area, number>> = {
  seo: 300,
  speed: 350,
  trust: 150,
  cro: 250,
  leads: 150,
  landing: 300,
  tracking: 100,
  newsletter: 100,
};

/** Oceny obszarów w audycie są w skali 0–10 (areaScores); silnik pracuje na 0–100. */
export const AREA_SCALE = 10;
const CRITICAL_BELOW = 40;
const IMPROVE_BELOW = 70;
/** Konserwatywny wynik obszaru po naprawie (do Before/After). */
const TARGET_AFTER: Readonly<Record<'critical' | 'improve', number>> = { critical: 75, improve: 80 };

export interface PricingInput {
  auditStatus: 'ok' | 'partial' | 'blocked_robots' | 'unsafe' | 'unreachable' | 'error' | 'no_website';
  score: number | null;
  /** Oceny obszarów z audytu (skala 0–10, jak udits.scores). */
  scores: Partial<Record<Area, number>> | null;
  /**
   * Obszary z potwierdzonym problemem (audyty v3+). Gdy podane, pozycja prac powstaje tylko dla tych obszarów:
   * niska ocena oparta na wniosku „do sprawdzenia” nie trafia do oferty. null/brak = zachowanie jak dotąd (starsze audyty).
   */
  confirmedAreas?: ReadonlySet<Area> | null;
}

export interface WorkItem {
  area: Area;
  label: string;
  severity: 'critical' | 'improve';
  current: number;
  costGbp: number;
}

export type PricingResult =
  | { status: 'needs_human'; reason: string }
  | {
      status: 'proposal';
      package: PricingPackage;
      scorePackage: PackageId | null;
      escalatedBy: 'none' | 'scope' | 'no_site';
      priceFromGbp: number;
      workItems: WorkItem[];
      scopeGbp: number;
      before: number | null;
      afterEstimate: number | null;
      rationale: string[];
      /** Zawsze true: każda propozycja wymaga akceptacji człowieka; nic nie jest wysyłane. */
      requiresHumanApproval: true;
    };

const byId = (id: PackageId) => PACKAGES.find((pkg) => pkg.id === id)!;

export function packageForScore(score: number): PricingPackage {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  return PACKAGES.find((pkg) => clamped >= pkg.minScore && clamped <= pkg.maxScore)!;
}

/** Najmniejszy pakiet, którego cena „od” pokrywa zakres prac. */
function packageForScope(scopeGbp: number): PricingPackage {
  return PACKAGES.find((pkg) => pkg.priceFromGbp >= scopeGbp) ?? byId('rescue');
}

const roundUp = (value: number, step = 5) => Math.ceil(value / step) * step;

export function priceAudit(input: PricingInput): PricingResult {
  if (input.auditStatus === 'no_website' || input.auditStatus === 'unreachable') {
    // Nowa strona = publiczna cena startowa z cennika, nie pakiet naprawy istniejącej strony.
    const pkg: PricingPackage = NEW_SITE_PACKAGE;
    return {
      status: 'proposal', package: pkg, scorePackage: null, escalatedBy: 'no_site', priceFromGbp: pkg.priceFromGbp, workItems: [], scopeGbp: pkg.priceFromGbp,
      before: null, afterEstimate: null, rationale: [`brak działającej strony – nowa strona od £${pkg.priceFromGbp} (cennik publiczny); finalna wycena po ustaleniu zakresu`], requiresHumanApproval: true,
    };
  }
  if (input.auditStatus !== 'ok' && input.auditStatus !== 'partial') return { status: 'needs_human', reason: `audit_status=${input.auditStatus}` };
  if (input.score === null || !input.scores) return { status: 'needs_human', reason: 'brak wyniku audytu' };

  const workItems: WorkItem[] = [];
  for (const area of AREAS) {
    const raw = input.scores[area];
    if (raw === undefined) continue;
    if (input.confirmedAreas && !input.confirmedAreas.has(area)) continue;
    const current = Math.round(raw * AREA_SCALE);
    if (current >= IMPROVE_BELOW) continue;
    const severity = current < CRITICAL_BELOW ? 'critical' : 'improve';
    workItems.push({ area, label: AREA_LABELS[area], severity, current, costGbp: severity === 'critical' ? AREA_WORK_GBP[area] : AREA_WORK_GBP[area] / 2 });
  }
  workItems.sort((a, b) => AREA_WEIGHTS[b.area] - AREA_WEIGHTS[a.area] || a.current - b.current);
  const scopeGbp = workItems.reduce((total, item) => total + item.costGbp, 0);

  const fromScore = packageForScore(input.score);
  const fromScope = packageForScope(scopeGbp);
  const pkg = fromScope.priceFromGbp > fromScore.priceFromGbp ? fromScope : fromScore;
  const priceFromGbp = Math.max(pkg.priceFromGbp, roundUp(scopeGbp));

  const gain = workItems.reduce((total, item) => total + Math.max(0, TARGET_AFTER[item.severity] - item.current) * (AREA_WEIGHTS[item.area] / 100), 0);
  const afterEstimate = Math.min(95, Math.round(input.score + gain));

  const rationale = [
    `wynik ${Math.round(input.score)}/100 → przedział ${fromScore.name}`,
    `zakres prac: ${workItems.length} obszar(y), ok. £${scopeGbp}`,
    ...(pkg !== fromScore ? [`zakres przekracza pakiet ${fromScore.name} – podniesiono do ${pkg.name}`] : []),
    ...workItems.map((item) => `${item.label}: ${item.current}/100 (${item.severity === 'critical' ? 'krytyczne' : 'do poprawy'})`),
  ];
  return {
    status: 'proposal', package: pkg, scorePackage: fromScore.id, escalatedBy: pkg === fromScore ? 'none' : 'scope', priceFromGbp, workItems, scopeGbp,
    before: Math.round(input.score), afterEstimate, rationale, requiresHumanApproval: true,
  };
}
