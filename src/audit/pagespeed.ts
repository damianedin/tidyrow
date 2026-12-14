/** Wynik PageSpeed Insights (mobile) w tym samym kształcie co `pagespeed_mobile` w audyt.php. */
export interface PageSpeedMobile {
  score: number;
  lcp: string;
  speed_index: string;
  cls: string;
  tbt: string;
}

export type PageSpeedOutcome = { ok: true; value: PageSpeedMobile } | { ok: false; reason: 'rate_limited' | 'failed' | 'no_score' };

const ENDPOINT = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';
const TIMEOUT_MS = 75_000;

interface LighthouseAudit {
  displayValue?: string;
}
interface PageSpeedResponse {
  lighthouseResult?: {
    categories?: { performance?: { score?: number | null } };
    audits?: Record<string, LighthouseAudit>;
  };
}

/**
 * Pomiar szybkości mobilnej. Osobny etap audytu: ma własny limit Google i długi czas odpowiedzi.
 * `apiKey` jest opcjonalny; bez niego obowiązuje niższy limit zapytań (HTTP 429 → `rate_limited`).
 * Adres jest wysyłany do Google, więc wolno tu przekazać tylko adres publiczny, który przeszedł kontrolę SSRF.
 */
export async function fetchPageSpeedMobile(
  finalUrl: string,
  options: { apiKey?: string; fetchImpl?: typeof fetch } = {},
): Promise<PageSpeedOutcome> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const params = new URLSearchParams({ category: 'performance', strategy: 'mobile', url: finalUrl });
  if (options.apiKey) params.set('key', options.apiKey);
  try {
    const response = await fetchImpl(`${ENDPOINT}?${params.toString()}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status === 429) return { ok: false, reason: 'rate_limited' };
    if (!response.ok) return { ok: false, reason: 'failed' };
    const json = (await response.json()) as PageSpeedResponse;
    const audits = json.lighthouseResult?.audits;
    if (!audits) return { ok: false, reason: 'failed' };
    const raw = json.lighthouseResult?.categories?.performance?.score;
    // Lighthouse zwraca null, gdy nie umie wyznaczyć wyniku (np. brak LCP). To brak pomiaru, nie wynik 0.
    if (typeof raw !== 'number') return { ok: false, reason: 'no_score' };
    return {
      ok: true,
      value: {
        score: Math.round(raw * 100),
        lcp: audits['largest-contentful-paint']?.displayValue ?? '',
        speed_index: audits['speed-index']?.displayValue ?? '',
        cls: audits['cumulative-layout-shift']?.displayValue ?? '',
        tbt: audits['total-blocking-time']?.displayValue ?? '',
      },
    };
  } catch {
    return { ok: false, reason: 'failed' };
  }
}
