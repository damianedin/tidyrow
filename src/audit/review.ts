import type { PageSpeedMobile } from './pagespeed.js';

/**
 * Sugestie ręcznej weryfikacji. Czysta funkcja: nie zmienia punktacji i niczego nie oznacza, tylko wskazuje podejrzane pomiary.
 * Decyzja (`needs_review`) zawsze należy do człowieka.
 */
export const REVIEW_RULES = {
  /** LCP powyżej tej wartości (s) jest anomalią sam w sobie. */
  lcpExtremeS: 20,
  /** Wynik mobile co najmniej taki wysoki przy LCP powyżej `lcpMismatchS` jest sprzeczny (Google ocenia LCP > 4 s jako słabe). */
  mismatchMinScore: 70,
  lcpMismatchS: 10,
  /** Zmienność względem poprzedniego pomiaru tej samej firmy. */
  scoreJump: 15,
  lcpJumpFactor: 2,
  lcpJumpMinDeltaS: 5,
} as const;

export interface ReviewSuggestion {
  suggested: boolean;
  reasons: string[];
}

/** "41.6 s", "1,8 s" lub "850 ms" na sekundy; null, gdy nie da się odczytać. */
export function parseLcpSeconds(text: string | null | undefined): number | null {
  const m = /([\d]+(?:[.,]\d+)?)\s*(ms|s)\b/i.exec(String(text ?? ''));
  if (!m) return null;
  const value = Number.parseFloat((m[1] as string).replace(',', '.'));
  if (!Number.isFinite(value)) return null;
  return (m[2] as string).toLowerCase() === 'ms' ? value / 1000 : value;
}

export function suggestReview(current: PageSpeedMobile | null | undefined, previous: PageSpeedMobile | null | undefined = null): ReviewSuggestion {
  const reasons: string[] = [];
  const lcp = parseLcpSeconds(current?.lcp);
  if (current && lcp !== null) {
    if (lcp > REVIEW_RULES.lcpExtremeS) reasons.push(`LCP ${lcp.toFixed(1)} s is above ${REVIEW_RULES.lcpExtremeS} s`);
    if (current.score >= REVIEW_RULES.mismatchMinScore && lcp > REVIEW_RULES.lcpMismatchS) {
      reasons.push(`Mobile score ${current.score} does not match LCP ${lcp.toFixed(1)} s`);
    }
  }
  if (current && previous) {
    const diff = Math.abs(current.score - previous.score);
    if (diff >= REVIEW_RULES.scoreJump) reasons.push(`Mobile score changed by ${diff} points since the previous measurement (${previous.score} to ${current.score})`);
    const before = parseLcpSeconds(previous.lcp);
    if (lcp !== null && before !== null) {
      const hi = Math.max(lcp, before);
      const lo = Math.min(lcp, before);
      if (hi - lo >= REVIEW_RULES.lcpJumpMinDeltaS && hi >= lo * REVIEW_RULES.lcpJumpFactor) {
        reasons.push(`LCP varies a lot between measurements (${before.toFixed(1)} s and ${lcp.toFixed(1)} s)`);
      }
    }
  }
  return { suggested: reasons.length > 0, reasons };
}
