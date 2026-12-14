import type { PageFetcher, PoliteFetcher } from '../net/fetcher.js';
import { assertPlausiblePublicUrl, UnsafeUrlError } from '../net/url-guard.js';
import { extractSignals, pageKindFor, SIGNALS_VERSION, type ExtraPage, type PageKind, type Signals } from './signals.js';

/** Statusy zakończonego audytu (kolumna audit_status). Ocenę i klasę dostają tylko `ok` i `partial`. */
export type AuditStatus = 'ok' | 'partial' | 'blocked_robots' | 'unsafe' | 'unreachable' | 'error';

export type CollectResult =
  | { status: 'ok'; signals: Signals; signalsVersion: number; httpStatus: number }
  | { status: Exclude<AuditStatus, 'ok' | 'partial'>; error: string };

/** Port auditNormUrl() z audyt.php: dodaje https://, odrzuca hosty bez poprawnej domeny. */
export function normalizeWebsiteUrl(raw: string): string {
  let value = raw.trim();
  if (value === '') return '';
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return '';
  }
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(parsed.hostname)) return '';
  return value;
}

/** Fetcher potrzebny do audytu; PoliteFetcher spełnia ten interfejs, a testy podstawiają atrapę. */
export type AuditFetcher = Pick<PoliteFetcher, 'fetchRaw'> & Partial<PageFetcher>;

const SITEMAP_MAX_BYTES = 5_000_000;
const PAGE_MAX_BYTES = 1_500_000;

/** Limit podstron w audycie wielostronicowym: audyt ma być szybki i przewidywalny (bez crawlowania). */
export const MAX_EXTRA_PAGES = 5;
/** Kolejność ważności: gdzie klient zostawia zapytanie, potem usługi, potem prywatność. */
const PAGE_PLAN: PageKind[] = ['contact', 'booking', 'quote', 'service', 'service', 'privacy'];

/** Wybiera podstrony do sprawdzenia: tylko linki ze strony głównej, ta sama witryna, najwyżej MAX_EXTRA_PAGES. */
export function selectExtraPages(home: URL, html: string): Array<{ url: URL; kind: PageKind }> {
  const host = home.hostname.toLowerCase().replace(/^www\./, '');
  const byKind = new Map<PageKind, URL[]>();
  const seen = new Set<string>();
  for (const match of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)) {
    let url: URL;
    try { url = new URL(match[1] ?? '', home); } catch { continue; }
    if (!/^https?:$/.test(url.protocol) || url.hostname.toLowerCase().replace(/^www\./, '') !== host) continue;
    url.hash = ''; url.search = '';
    const key = url.pathname.replace(/\/+$/, '');
    if (seen.has(key) || key === home.pathname.replace(/\/+$/, '')) continue;
    seen.add(key);
    const kind = pageKindFor(url.pathname);
    if (kind) byKind.set(kind, [...(byKind.get(kind) ?? []), url]);
  }
  const used = new Map<PageKind, number>();
  const out: Array<{ url: URL; kind: PageKind }> = [];
  for (const kind of PAGE_PLAN) {
    const index = used.get(kind) ?? 0;
    const url = byKind.get(kind)?.[index];
    if (!url) continue;
    used.set(kind, index + 1);
    out.push({ url, kind });
    if (out.length >= MAX_EXTRA_PAGES) break;
  }
  return out;
}

/**
 * Część sieciowa audytu (strona główna, sitemap.xml, robots.txt) i wyliczenie sygnałów.
 * PageSpeed jest osobnym etapem (pagespeed.ts), bo ma własne limity i czas.
 */
export async function collectSignals(fetcher: AuditFetcher, website: string): Promise<CollectResult> {
  const normalized = normalizeWebsiteUrl(website);
  if (normalized === '') {
    // Adres bez poprawnej domeny: jeśli to adres wewnętrzny (localhost, IP prywatne), zgłaszamy to jako `unsafe`.
    try {
      assertPlausiblePublicUrl(new URL(/^https?:\/\//i.test(website.trim()) ? website.trim() : `https://${website.trim()}`));
    } catch (error) {
      if (error instanceof UnsafeUrlError) return { status: 'unsafe', error: 'address blocked by the safety guard' };
    }
    return { status: 'error', error: 'invalid website address' };
  }

  const home = await fetcher.fetchRaw(new URL(normalized));
  if (!home.ok) {
    if (home.reason === 'robots') return { status: 'blocked_robots', error: 'robots.txt disallows the home page' };
    if (home.reason === 'unsafe') return { status: 'unsafe', error: 'address blocked by the safety guard' };
    return { status: 'unreachable', error: `home page not fetched (${home.reason}${home.status ? ` ${home.status}` : ''})` };
  }
  if (home.status < 200 || home.status >= 400 || home.body === '') {
    return { status: 'unreachable', error: `home page answered ${home.status}` };
  }

  const origin = home.url.origin;
  const sitemap = await fetcher.fetchRaw(new URL('/sitemap.xml', origin), { maxBytes: SITEMAP_MAX_BYTES });
  const robots = await fetcher.fetchRaw(new URL('/robots.txt', origin), { wantBody: false, respectRobots: false });

  // Kontrolowany audyt wielostronicowy: podstrona, której nie da się pobrać, jest pomijana (nie zatrzymuje audytu).
  const extraPages: ExtraPage[] = [];
  for (const { url, kind } of selectExtraPages(home.url, home.body)) {
    const page = await fetcher.fetchRaw(url, { maxBytes: PAGE_MAX_BYTES });
    if (page.ok && page.status >= 200 && page.status < 400 && page.body !== '' && page.url.origin === origin) extraPages.push({ url: page.url.href, kind, html: page.body });
  }

  const signals = extractSignals({
    finalUrl: home.url.href,
    redirects: home.redirects,
    serverTimeS: Math.round(home.ttfbMs / 10) / 100,
    html: home.body,
    sitemapStatus: sitemap.ok ? sitemap.status : 0,
    sitemapBody: sitemap.ok ? sitemap.body : '',
    robotsTxt: robots.ok && robots.status === 200,
    extraPages,
  });
  return { status: 'ok', signals, signalsVersion: SIGNALS_VERSION, httpStatus: home.status };
}
