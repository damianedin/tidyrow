/**
 * PIERWSZY KONTAKT: ten sam cel (zaproponować krótki przegląd strony, bez ceny), ale treść wynika z kontekstu firmy:
 * typu działalności i tego, co faktycznie znalazł audyt. Bez losowania synonimów i bez wymyślonych komplementów.
 */
import type { AuditSnapshot } from './before-after.js';

export type BusinessType = 'care' | 'professional' | 'retail' | 'hospitality' | 'trade' | 'general';

// Kategoria z LINKARO ma pierwszeństwo przed nazwą. Brak dopasowania = ogólny wariant (nic nie zgadujemy).
const TYPES: Array<[BusinessType, RegExp]> = [
  ['care', /\b(beauty|salon|hair\w*|nails?|barber\w*|spa|therap\w*|clinic|dental|dentist|physio\w*|massage|wellbeing|health\w*|hypno\w*|chiropr\w*|aesthetics?)\b/i],
  ['professional', /\b(consult\w*|account\w*|solicitors?|legal|architect\w*|survey\w*|advis\w*|agency|marketing|recruit\w*|financial|insurance|software)\b/i],
  ['hospitality', /\b(restaurant|cafe|café|takeaway|hotel|guest ?house|catering|bar|pub|bistro)\b/i],
  ['retail', /\b(shop|store|retail\w*|boutique|florist|bakery|butchers?|jewell\w*|furniture)\b/i],
  ['trade', /\b(plumb\w*|electric\w*|roof\w*|joiner\w*|build\w*|construct\w*|paint\w*|decorat\w*|garden\w*|landscap\w*|clean\w*|removals?|garage|mot|mechanic\w*|heating|locksmith\w*|handyman)\b/i],
];

export function businessType(category: string | null, name: string): BusinessType {
  for (const source of [category ?? '', name]) {
    const hit = TYPES.find(([, pattern]) => pattern.test(source));
    if (hit) return hit[0];
  }
  return 'general';
}

export const AUDIENCE: Record<BusinessType, string> = { care: 'clients', professional: 'prospective clients', retail: 'shoppers', hospitality: 'guests', trade: 'customers', general: 'visitors' };

/** Obszary zrozumiałe dla właściciela, od najbardziej odczuwalnych. */
const OWNER_ORDER = ['speed', 'cro', 'leads', 'seo', 'trust', 'landing', 'tracking', 'newsletter'];
const rank = (area: string) => { const at = OWNER_ORDER.indexOf(area); return at < 0 ? OWNER_ORDER.length : at; };

type Finding = AuditSnapshot['findings'][number];

/**
 * 1–3 ustalenia: najpierw poważne, po jednym na obszar. Analityka i newsletter tylko wtedy, gdy nie ma nic innego.
 * Gdy jest jeden poważny problem, a reszta to drobiazgi spoza tego, co klient odczuwa, wystarcza ten jeden.
 */
export function pickFindings(findings: Finding[]): Finding[] {
  const usable = findings.filter((finding) => finding.confidence === 'confirmed' && finding.severity !== 'low');
  const sorted = [...usable].sort((a, b) => (a.severity === 'high' ? 0 : 1) - (b.severity === 'high' ? 0 : 1) || rank(a.area) - rank(b.area));
  const visible = sorted.filter((finding) => rank(finding.area) <= rank('trust'));
  const pool = visible.length ? visible : sorted;
  const picked = pool.filter((finding, index) => pool.findIndex((other) => other.area === finding.area) === index);
  const top = picked[0];
  if (!top) return [];
  return [top, ...picked.slice(1).filter((finding) => top.severity !== 'high' || finding.severity === 'high' || rank(finding.area) <= rank('seo'))].slice(0, 3);
}

/** Te same ustalenia z audytu (src/audit/findings.ts) słowami właściciela firmy. Nieznany tekst zostaje bez zmian. */
const PLAIN: Array<[RegExp, string]> = [
  [/^No viewport tag/, 'The pages are not set up for phone screens, so they are likely to be awkward to read on a mobile.'],
  [/^No meta description/, 'There is no short page summary for Google to show in search results.'],
  [/^The home page has no title tag/, 'The home page has no title for search results and browser tabs.'],
  [/^The home page has no H1/, 'The home page has no clear main heading.'],
  [/^No readable sitemap/, 'There is no sitemap to help search engines find your pages.'],
  [/^No clickable phone number/, 'Visitors cannot tap a phone number or e-mail address to contact you.'],
  [/^No way to capture an enquiry/, 'There is no simple way to send an enquiry from the site.'],
  [/^No privacy policy link/, 'I could not find a link to a privacy policy.'],
  [/^The site is not served over HTTPS/, 'The site does not use a secure connection, so browsers may warn visitors.'],
  [/^No analytics detected/, 'There is no visitor measurement in place.'],
  [/^Very little text on the home page/, 'The home page says very little about what you offer.'],
  [/^No separate service pages/, 'There are no separate pages for individual services.'],
];
export const plainFinding = (text: string): string => PLAIN.find(([pattern]) => pattern.test(text))?.[1] ?? text;

const MATTERS: Record<string, (aud: string) => string> = {
  speed: (aud) => `Many people look things up on their phone, so this can make the site harder for ${aud} to use.`,
  cro: (aud) => `If getting in touch takes effort, some ${aud} may simply move on.`,
  leads: (aud) => `A simple way to send an enquiry helps ${aud} who would rather write than call.`,
  seo: (aud) => `It can affect how clearly your business comes across when ${aud} search online.`,
  trust: (aud) => `These are details ${aud} often look for before they get in touch.`,
  landing: (aud) => `The first page is where ${aud} decide whether they are in the right place.`,
  tracking: () => 'Without it, it is hard to know what actually brings enquiries.',
  newsletter: () => 'It is an easy way to stay in touch with people who are not ready yet.',
};

const OPENING: Record<BusinessType, (site: string, where: string | null) => string> = {
  care: (site) => `We had a look at ${site}, much as someone thinking of booking with you might.`,
  professional: (site) => `We had a look at ${site} from a prospective client’s point of view.`,
  retail: (site) => `We visited ${site} much as a new customer would.`,
  hospitality: (site) => `We had a look at ${site}, much as someone planning a visit might.`,
  trade: (site, where) => `We had a look at ${site}, much as someone${where ? ` in ${where}` : ''} looking for your services might.`,
  general: (site, where) => `We had a look at the public pages of ${site}${where ? ` while reviewing local businesses in ${where}` : ''}.`,
};

export interface FirstContactInput { name: string; site: string; where: string | null; category: string | null; findings: Finding[] }

export function firstContact(input: FirstContactInput): { subject: string; lines: string[]; used: Finding[] } {
  const type = businessType(input.category, input.name);
  const used = pickFindings(input.findings);
  const single = used.length === 1;
  const matters = used[0] ? MATTERS[used[0].area]?.(AUDIENCE[type]) : undefined;
  return {
    used,
    subject: single ? `A quick note about ${input.site}` : `A few things we noticed on ${input.site}`,
    lines: [
      `Hello ${input.name} team,`,
      '',
      'We’re writing from Tidyrow, a small UK business that helps local firms with their websites.',
      '',
      `${OPENING[type](input.site, input.where)} ${used.length === 0 ? 'There are a few areas that may be worth a closer look.' : single ? 'One thing stood out:' : used.length === 2 ? 'Two things stood out:' : 'A few things stood out:'}`,
      ...(used.length ? ['', ...used.map((finding) => `- ${plainFinding(finding.text)}`)] : []),
      '',
      `${matters ? `${matters} ` : ''}We have put together a short website review that explains ${single ? 'this' : 'these'} in plain English, and what could be improved.`,
      '',
      'Would you like us to send you the full website review?',
      '',
      'If you would rather we did not write again, just reply and tell us.',
    ],
  };
}
