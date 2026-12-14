import { measuredPageSpeed, ttfbSeconds, type Area, type AuditFacts } from './scoring.js';

/**
 * confirmed: fakt jednoznacznie widoczny w pobranym HTML lub w pomiarze (można go przedstawić klientowi).
 * review: wniosek z braku słowa lub z niepełnych danych (np. elementy ładowane skryptem): do sprawdzenia przez człowieka,
 * nigdy jako fakt dla klienta i nigdy jako podstawa wyceny.
 */
export type FindingConfidence = 'confirmed' | 'review';

export interface Finding {
  area: Area;
  severity: 'high' | 'medium' | 'low';
  text: string;
  /** Co dokładnie zobaczył audyt. */
  evidence: string;
  /** Strona (lub strony), na której opiera się wniosek. */
  source: string;
  confidence: FindingConfidence;
}

export const isConfirmed = (finding: Finding): boolean => finding.confidence === 'confirmed';

/**
 * Słabe punkty strony wyliczane regułami z zapisanych faktów (bez AI, bez sieci). To opis tego, co widać w faktach,
 * a nie ocena: wynik punktowy liczy scoring.ts. Wynik jest deterministyczny i nie jest zapisywany w bazie.
 */
export function findingsFor(facts: AuditFacts): Finding[] {
  const out: Finding[] = [];
  const home = facts.final_url;
  const checked = facts.pages_checked ?? [];
  const allPages = checked.length ? `${home} + ${checked.length} page(s): ${checked.map((page) => page.url).join(', ')}` : home;
  const add = (condition: boolean, area: Area, severity: Finding['severity'], text: string, evidence: string, confidence: FindingConfidence = 'confirmed', source = home): void => {
    if (condition) out.push({ area, severity, text, evidence, source, confidence });
  };

  add(!facts.https, 'trust', 'high', 'The site is not served over HTTPS.', `final URL ${home}`);
  add(facts.title === '', 'seo', 'high', 'The home page has no title tag.', 'no <title> in the home page HTML');
  add(facts.meta_description === '', 'seo', 'medium', 'No meta description: Google will pick its own snippet.', 'no meta name="description" in the home page HTML');
  add(facts.h1.length === 0, 'seo', 'medium', 'The home page has no H1 heading.', 'no <h1> in the home page HTML');
  add(facts.h1.length > 1, 'seo', 'low', `The home page has ${facts.h1.length} H1 headings; one is expected.`, `H1: ${facts.h1.join(' | ')}`);
  add(!facts.viewport, 'speed', 'high', 'No viewport tag: the page is unlikely to work well on a phone.', 'no meta name="viewport"');
  add(facts.sitemap_xml_urls === 0, 'seo', 'medium', 'No readable sitemap.xml.', '/sitemap.xml missing or without <loc> entries');
  add(!facts.robots_txt, 'seo', 'low', 'No robots.txt.', '/robots.txt did not answer 200');
  add(!facts.structured_data, 'seo', 'low', 'No structured data (schema.org) for search results.', 'no application/ld+json block');
  add(facts.images > 0 && facts.images_without_alt > 0, 'seo', 'low', `${facts.images_without_alt} of ${facts.images} images have no alt text.`, `${facts.images_without_alt} <img> without alt`);
  add(facts.words_on_home < 150, 'landing', 'medium', `Very little text on the home page (${facts.words_on_home} words).`, `${facts.words_on_home} words of visible text`);
  // v3: strony usług z nawigacji (starsze audyty nie mają tego faktu: brak wniosku).
  add(facts.service_pages !== undefined && facts.service_pages.length === 0 && facts.internal_links < 10, 'landing', 'medium', 'No separate service pages linked from the home page.',
    `${facts.internal_links} internal links, none to a service page`);
  const psi = measuredPageSpeed(facts);
  const ttfb = ttfbSeconds(facts);
  add(psi !== null && psi < 50, 'speed', 'high', `Slow on mobile (PageSpeed ${psi}/100).`, `PageSpeed mobile ${psi}, LCP ${facts.pagespeed_mobile?.lcp || '–'}`);
  add(psi !== null && psi >= 50 && psi < 90, 'speed', 'low', `Mobile speed can improve (PageSpeed ${psi}/100).`, `PageSpeed mobile ${psi}, LCP ${facts.pagespeed_mobile?.lcp || '–'}`);
  add(ttfb !== null && ttfb >= 1.8, 'speed', 'medium', `Slow server response (${ttfb} s to first byte).`, `TTFB ${ttfb} s`);
  add(!facts.phone_link && !facts.email_link, 'cro', 'medium', 'No clickable phone number or e-mail address.', 'no tel: or mailto: link on the home page');
  // Brak formularza jest pewny tylko, gdy sprawdzono stronę kontaktu (formularze bywają tylko tam).
  const contactChecked = checked.some((page) => page.kind === 'contact' || page.kind === 'quote' || page.kind === 'booking');
  add(!facts.form && !facts.booking && !facts.chat_widget && !facts.whatsapp, 'leads', 'high', 'No way to capture an enquiry: no form, booking, chat or WhatsApp.',
    contactChecked ? 'checked the home page and the contact/booking pages' : 'no contact or booking page found to check; forms may be loaded by a script',
    contactChecked ? 'confirmed' : 'review', allPages);
  add(!facts.reviews, 'trust', 'medium', 'No testimonials or reviews visible.', 'no review/testimonial wording on the home page', 'review');
  add(!facts.privacy_link, 'trust', 'high', 'No privacy policy link found.', 'no link or text containing "privacy" on the home page');
  // Cookies: problem tylko, gdy analityka zapisuje cookies; banery często ładuje skrypt, więc zawsze do sprawdzenia, nie wniosek prawny.
  if (facts.analytics_cookies === undefined) add(!facts.cookie_notice, 'trust', 'low', 'No cookie notice found.', 'no "cookie" wording on the home page', 'review');
  else if (facts.analytics_cookies !== 'no') add(!facts.cookie_notice, 'trust', facts.analytics_cookies === 'yes' ? 'medium' : 'low',
    'Analytics may set cookies, but no cookie notice was found on the home page.', `${facts.analytics_evidence ?? ''}; no "cookie" wording in the home page HTML`, 'review');
  add(!facts.newsletter, 'newsletter', 'low', 'No newsletter sign-up to bring visitors back.', 'no newsletter/subscribe wording on the home page', 'review');
  add(!facts.google_analytics && facts.other_analytics.length === 0, 'tracking', 'medium', 'No analytics detected: visitors are not measured.', 'no analytics script in the home page HTML');

  const rank = { high: 0, medium: 1, low: 2 } as const;
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
