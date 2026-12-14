import { collapseAsciiWhitespace, decodeEntities, phpWordCount, stripTags } from './html-text.js';

/** Wersja zestawu sygnałów. Zmieniaj przy każdej zmianie znaczenia pól, żeby stare fakty dało się przeliczyć. */
export const SIGNALS_VERSION = 3;

/** Rodzaje podstron sprawdzanych w kontrolowanym audycie wielostronicowym (v3). */
export type PageKind = 'contact' | 'booking' | 'quote' | 'service' | 'privacy';
/** Podstrona pobrana przez collect.ts (ta sama witryna, limit stron). */
export interface ExtraPage { url: string; kind: PageKind; html: string }

const UTILITY_PATH = /(^|\/)(about|team|blog|news|terms|legal|login|log-in|signin|account|cart|basket|checkout|careers|jobs|faq|sitemap|search|tag|category|author|feed|wp-[a-z]+|portfolio|gallery|demos?|case-stud[a-z]*|testimonials|reviews|index\.(html?|php))(\/|$|\.)/;

/** Rodzaj podstrony z samej ścieżki adresu. null = nie sprawdzamy (strona główna, pliki, strony pomocnicze). */
export function pageKindFor(pathname: string): PageKind | null {
  const path = pathname.toLowerCase().replace(/\/+$/, '');
  if (path === '' || path === '/') return null;
  if (/\.(?!html?$|php$)[a-z0-9]{2,5}$/.test(path)) return null;
  if (/(^|[\/-])(book|booking|bookings|appointments?|reserve|reservations?|schedule)([\/-]|$|\.)/.test(path)) return 'booking';
  if (/(^|[\/-])(quote|quotes|enquiry|enquiries|enquire|inquiry|estimate|get-a-quote)([\/-]|$|\.)/.test(path)) return 'quote';
  if (/(^|\/)(contact|contact-us|get-in-touch|kontakt)([\/-]|$|\.)/.test(path)) return 'contact';
  if (/(^|\/)(privacy|privacy-policy|cookies?|cookie-policy)([\/-]|$|\.)/.test(path)) return 'privacy';
  if (UTILITY_PATH.test(path)) return null;
  return path.split('/').filter(Boolean).length <= 2 ? 'service' : null;
}

/** Platforma wyłącznie z sygnałów technicznych (generator, adresy zasobów). Nazwa w treści strony to NIE dowód. */
function detectPlatform(html: string): { platform: string; evidence: string } {
  const generator = /<meta[^>]+name=["']generator["'][^>]*content=["']([^"']+)/i.exec(html)?.[1] ?? /<meta[^>]+content=["']([^"']+)["'][^>]*name=["']generator["']/i.exec(html)?.[1] ?? '';
  const byGenerator: Array<[RegExp, string]> = [[/wordpress/i, 'WordPress'], [/wix/i, 'Wix'], [/squarespace/i, 'Squarespace'], [/shopify/i, 'Shopify'], [/webflow/i, 'Webflow']];
  for (const [re, name] of byGenerator) if (re.test(generator)) return { platform: name, evidence: `meta generator: ${generator.slice(0, 80)}` };
  const attrs = [...html.matchAll(/\b(?:src|href)=["']([^"']+)["']/gi)].map((m) => m[1] ?? '').join(' ').toLowerCase();
  const byAsset: Array<[RegExp, string]> = [
    [/\/wp-content\/|\/wp-includes\//, 'WordPress'],
    [/static\.wixstatic\.com|static\.parastorage\.com/, 'Wix'],
    [/static1\.squarespace\.com|assets\.squarespace\.com|squarespace-cdn\.com/, 'Squarespace'],
    [/cdn\.shopify\.com/, 'Shopify'],
    [/website-files\.com|webflow\.(?:js|css)/, 'Webflow'],
  ];
  for (const [re, name] of byAsset) {
    const hit = re.exec(attrs);
    if (hit) return { platform: name, evidence: `asset URL contains ${hit[0]}` };
  }
  return { platform: 'unknown', evidence: 'no technical platform signal (generator tag or platform asset host)' };
}

/** Dane z sieci potrzebne czystej funkcji. Nic tu nie zależy od zegara ani od połączenia. */
export interface SignalInput {
  /** Adres końcowy strony głównej po przekierowaniach. */
  finalUrl: string;
  redirects: number;
  /** Czas odpowiedzi strony głównej w sekundach (zaokrąglony do 2 miejsc, jak w audyt.php). */
  serverTimeS: number;
  html: string;
  /** Kod odpowiedzi /sitemap.xml (0 = brak odpowiedzi). */
  sitemapStatus: number;
  sitemapBody: string;
  /** Czy /robots.txt odpowiada kodem 200. */
  robotsTxt: boolean;
  /** Podstrony sprawdzone w audycie wielostronicowym (v3). */
  extraPages?: ExtraPage[];
}

export interface Signals {
  final_url: string;
  https: boolean;
  redirects: number;
  /** Czas do pierwszego bajtu (TTFB) w sekundach. Ma znaczenie tylko, gdy server_time_basis = 'ttfb'. */
  server_time_s: number;
  /** Starsze audyty mierzyły czas całego pobrania (z DNS, robots.txt, limiterem i treścią): ich server_time_s nie jest TTFB i jest pomijany. */
  server_time_basis?: 'ttfb';
  title: string;
  meta_description: string;
  h1: string[];
  h2_count: number;
  viewport: boolean;
  structured_data: boolean;
  open_graph: boolean;
  canonical: boolean;
  images: number;
  images_without_alt: number;
  words_on_home: number;
  internal_links: number;
  sitemap_xml_urls: number;
  robots_txt: boolean;
  phone_link: boolean;
  email_link: boolean;
  form: boolean;
  whatsapp: boolean;
  booking: boolean;
  chat_widget: boolean;
  prices_shown: boolean;
  reviews: boolean;
  newsletter: boolean;
  privacy_link: boolean;
  cookie_notice: boolean;
  google_analytics: boolean;
  meta_pixel: boolean;
  social: string[];
  platform: string;
  other_analytics: string[];
  // --- v3 (audyty starsze nie mają tych pól) ---
  platform_evidence?: string;
  /** Czy wykryta analityka zapisuje cookies/stałe dane w przeglądarce: tylko wtedy brak informacji o cookies jest problemem. */
  analytics_cookies?: 'yes' | 'no' | 'unknown';
  analytics_evidence?: string;
  /** Strony usług linkowane ze strony głównej (ścieżki). */
  service_pages?: string[];
  pages_checked?: Array<{ url: string; kind: PageKind; form: boolean; booking: boolean }>;
  /** Strona, na której znaleziono formularz / rezerwację (null = nie znaleziono na żadnej sprawdzonej). */
  form_source?: string | null;
  booking_source?: string | null;
}

/** audyt.php: mb_substr($body, 0, 1500000) liczy znaki, nie bajty. */
const MAX_HTML_CHARS = 1_500_000;

function countMatches(html: string, re: RegExp): number {
  return [...html.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`))].length;
}

function firstGroup(html: string, re: RegExp): string {
  const match = re.exec(html);
  return match?.[1] === undefined ? '' : decodeEntities(stripTags(match[1]).trim());
}

/** Zwraca origin w sposób zgodny z preg_replace('~^(https?://[^/]+).*$~i', '$1', $url). */
function baseOf(url: string): string {
  const match = /^(https?:\/\/[^/]+)/i.exec(url);
  return match?.[1] ?? url;
}

function hostOf(base: string): string {
  return base.replace(/^https?:\/\//i, '').replace(/:\d+$/, '').split('@').pop() ?? '';
}

/** Fakty, które da się sprawdzić bez oceny. Port auditSignals() z audyt.php bez części sieciowej i PageSpeed. */
export function extractSignals(input: SignalInput): Signals {
  const html = [...input.html].length > MAX_HTML_CHARS ? [...input.html].slice(0, MAX_HTML_CHARS).join('') : input.html;
  const base = baseOf(input.finalUrl);
  const low = html.toLowerCase();
  const has = (re: RegExp): boolean => re.test(low);

  const images = countMatches(html, /<img\b/i);
  const imagesWithoutAlt = countMatches(html, /<img\b(?![^>]*\balt=["'][^"']+)[^>]*>/i);

  const withoutBlocks = html.replace(/<(script|style|noscript|svg)\b.*?<\/\1>/gis, ' ');
  const text = collapseAsciiWhitespace(decodeEntities(stripTags(withoutBlocks)));

  const baseHost = hostOf(base).toLowerCase();
  const internal = new Set<string>();
  for (const link of html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)) {
    const href = link[1] ?? '';
    if (/^(mailto|tel|javascript|whatsapp):/i.test(href)) continue;
    const abs = href.startsWith('http') ? href : `${base}/${href.replace(/^\/+/, '')}`;
    if (baseHost !== '' && abs.toLowerCase().includes(baseHost)) internal.add(abs.split('?')[0] as string);
  }
  const servicePages = new Set<string>();
  for (const abs of internal) {
    try {
      const url = new URL(abs);
      if (url.hostname.toLowerCase().replace(/^www\./, '') !== baseHost.replace(/^www\./, '')) continue;
      if (pageKindFor(url.pathname) === 'service') servicePages.add(url.pathname.replace(/\/+$/, '') || '/');
    } catch { /* adres nieparsowalny: pomijamy */ }
  }

  const sitemapUrls = input.sitemapStatus === 200 ? input.sitemapBody.toLowerCase().split('<loc>').length - 1 : 0;

  // v3: atrybuty w cudzysłowach mogą zawierać „>” (np. data-pl z <span>): bez tego tekst H1 łapał fragment atrybutu.
  const h1 = [...html.matchAll(/<h1\b(?:[^>"']|"[^"]*"|'[^']*')*>(.*?)<\/h1>/gis)].map((m) => decodeEntities(stripTags(m[1] ?? '')).trim()).slice(0, 3);

  const { platform, evidence: platformEvidence } = detectPlatform(html);
  const extra = input.extraPages ?? [];
  const pageForm = (page: string) => /<form\b/i.test(page);
  const pageBooking = (page: string) => /calendly|booking|book now|book online|book a|reservation|fresha|setmore|simplybook/i.test(page);
  const homeUrl = input.finalUrl;
  const formSource = /<form\b/.test(low) ? homeUrl : extra.find((page) => pageForm(page.html))?.url ?? null;
  const homeBooking = /calendly|booking|book now|book online|book a|reservation|fresha|setmore|simplybook/.test(low);
  const bookingSource = homeBooking ? homeUrl : extra.find((page) => page.kind === 'booking' || pageBooking(page.html))?.url ?? null;

  const social: Record<string, boolean> = {
    facebook: has(/facebook\.com\//),
    instagram: has(/instagram\.com\//),
    linkedin: has(/linkedin\.com\//),
    tiktok: has(/tiktok\.com\//),
    youtube: has(/youtube\.com\//),
  };
  // Analityka a cookies: rozstrzygamy z konfiguracji, nie z samej obecności skryptu.
  const ga = has(/gtag\(|googletagmanager|google-analytics/);
  const gtmOnly = has(/googletagmanager\.com\/gtm\.js/) && !has(/gtag\(|google-analytics/);
  const pixel = has(/fbq\(|connect\.facebook\.net/);
  const posthogCookieless = has(/persistence\s*:\s*['"]memory['"]|cookieless_mode|disable_persistence\s*:\s*true/);
  const cookieTools = [
    ...(ga && !gtmOnly ? ['Google Analytics'] : []), ...(pixel ? ['Meta Pixel'] : []),
    ...(has(/hotjar/) ? ['Hotjar'] : []), ...(has(/clarity\.ms/) ? ['Microsoft Clarity'] : []),
    ...(has(/posthog/) && !posthogCookieless ? ['PostHog (default persistence)'] : []),
  ];
  const cookielessTools = [...(has(/posthog/) && posthogCookieless ? ['PostHog (memory persistence)'] : []), ...(has(/plausible/) ? ['Plausible'] : [])];
  const analyticsCookies: 'yes' | 'no' | 'unknown' = cookieTools.length ? 'yes' : gtmOnly ? 'unknown' : 'no';
  const analyticsEvidence = cookieTools.length ? `cookie-setting tools: ${cookieTools.join(', ')}`
    : gtmOnly ? 'Google Tag Manager container: loaded tags not visible in HTML'
      : cookielessTools.length ? `cookieless analytics only: ${cookielessTools.join(', ')}` : 'no analytics scripts in the HTML';
  const otherAnalytics: Record<string, boolean> = {
    posthog: has(/posthog/),
    hotjar: has(/hotjar/),
    clarity: has(/clarity\.ms/),
    plausible: has(/plausible/),
  };

  return {
    final_url: input.finalUrl,
    https: input.finalUrl.startsWith('https://'),
    redirects: input.redirects,
    server_time_s: input.serverTimeS,
    server_time_basis: 'ttfb',
    title: firstGroup(html, /<title[^>]*>(.*?)<\/title>/is),
    meta_description: firstGroup(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)/i),
    h1,
    h2_count: countMatches(html, /<h2\b/i),
    viewport: has(/name=["']viewport/),
    structured_data: has(/application\/ld\+json/),
    open_graph: has(/property=["']og:/),
    canonical: has(/rel=["']canonical/),
    images,
    images_without_alt: imagesWithoutAlt,
    words_on_home: phpWordCount(text),
    internal_links: internal.size,
    sitemap_xml_urls: sitemapUrls,
    robots_txt: input.robotsTxt,
    phone_link: has(/href=["']tel:/),
    email_link: has(/href=["']mailto:/),
    form: formSource !== null,
    whatsapp: has(/wa\.me|whatsapp/),
    booking: bookingSource !== null,
    chat_widget: has(/tawk\.to|intercom|crisp\.chat|livechat|drift\.com|tidio|zendesk/),
    prices_shown: /[£€$]\s?\p{Nd}/u.test(text),
    reviews: has(/testimonial|review|trustpilot|google rating|★|stars/),
    newsletter: has(/newsletter|subscribe|mailchimp|klaviyo|sign up for|join our mailing/),
    privacy_link: has(/privacy/),
    cookie_notice: has(/cookie/),
    google_analytics: ga,
    meta_pixel: pixel,
    social: Object.entries(social).filter(([, on]) => on).map(([name]) => name),
    platform,
    other_analytics: Object.entries(otherAnalytics).filter(([, on]) => on).map(([name]) => name),
    platform_evidence: platformEvidence,
    analytics_cookies: analyticsCookies,
    analytics_evidence: analyticsEvidence,
    service_pages: [...servicePages].slice(0, 20),
    pages_checked: extra.map((page) => ({ url: page.url, kind: page.kind, form: pageForm(page.html), booking: page.kind === 'booking' || pageBooking(page.html) })),
    form_source: formSource,
    booking_source: bookingSource,
  };
}
