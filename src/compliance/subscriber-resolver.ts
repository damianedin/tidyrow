/**
 * Automatyczne ustalenie typu odbiorcy. Tylko twardy dowód z rejestru Companies House:
 *  1) numer spółki opublikowany na JEJ stronie, potwierdzony w rejestrze i pasujący nazwą do firmy,
 *  2) albo pełna nazwa z „Ltd/LLP/PLC” identyczna z aktywną spółką w rejestrze (nazwy w rejestrze są unikalne).
 *  3) albo nazwa identyczna (bez „Ltd”) z dokładnie jedną aktywną spółką, zarejestrowaną pod tym samym kodem pocztowym co firma.
 * Bez dowodu firma zostaje UNKNOWN. Nie zgadujemy.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { Company360 } from '../company360/aggregate.js';
import type { PageFetcher } from '../net/fetcher.js';
import { channelOf, classifySubscriber, recordSubscriber, typeFromNumber } from './outreach-policy.js';

/** Odpowiedź publicznego API rejestru (ścieżka → JSON) albo null, gdy nie ma wpisu. Błąd sieci rzuca wyjątek. */
export type Registry = (path: string) => Promise<Record<string, unknown> | null>;

export const companiesHouse = (apiKey: string, fetchImpl: typeof fetch = fetch): Registry => async (path) => {
  const response = await fetchImpl(`https://api.company-information.service.gov.uk${path}`, { headers: { authorization: `Basic ${Buffer.from(`${apiKey}:`).toString('base64')}` }, signal: AbortSignal.timeout(10_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Companies House HTTP ${response.status}`);
  return (await response.json()) as Record<string, unknown>;
};

const SUFFIX = /\b(LTD|LIMITED|LLP|PLC|CIC)\b/;
const normal = (name: string) => name.toUpperCase().replace(/&/g, ' AND ').replace(/[^A-Z0-9 ]+/g, ' ').replace(/\bLIMITED\b/g, 'LTD').replace(/\s+/g, ' ').trim();
const GENERIC = new Set(['THE', 'AND', 'LTD', 'LLP', 'PLC', 'CIC', 'SERVICES', 'GROUP', 'COMPANY', 'SCOTLAND', 'EDINBURGH', 'GLASGOW', 'SOLUTIONS', 'UK']);
const tokens = (name: string) => normal(name).split(' ').filter((word) => word.length > 2 && !GENERIC.has(word));
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Strona wprost podaje, że pełna nazwa z rejestru prowadzi markę. Cała nazwa z granicą słowa: „GROUP” nie pasuje do „LTD”. */
const disclosesTradingName = (text: string, registered: string): boolean => {
  const name = normal(registered);
  return name.length > 0 && new RegExp(`TRADING NAME OF ${escapeRegExp(name)}(?![A-Z0-9])`).test(normal(text));
};

/** Numery spółek wypisane na stronie obok słów „company/registration number” (nie numery VAT). */
export function registrationNumbers(text: string): string[] {
  const found = new Set<string>();
  const pattern = /(?:company|registration|registered)[^0-9]{0,40}?\b((?:SC|NI|OC|SO|NC|SL)\s?\d{6}|\d{7,8})\b/gi;
  for (const match of text.matchAll(pattern)) {
    if (/\bVAT\b/i.test(text.slice(Math.max(0, match.index - 20), match.index + match[0].length))) continue;
    const value = match[1]!.toUpperCase().replace(/\s/g, '');
    found.add(/^\d+$/.test(value) ? value.padStart(8, '0') : value);
  }
  return [...found].slice(0, 3);
}

const plain = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ');

async function numbersOnSite(website: string, fetcher: PageFetcher): Promise<Array<{ number: string; page: string; text: string }>> {
  const home = await fetcher.fetchHtml(new URL(website));
  if (!home.ok) return [];
  const pages = [home];
  const links = [...home.html.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)].map((match) => match[1]!)
    .filter((href) => /privacy|terms|legal|contact|about/i.test(href));
  for (const href of [...new Set(links)].slice(0, 4)) {
    let url: URL;
    try { url = new URL(href, home.url); } catch { continue; }
    if (url.hostname !== home.url.hostname) continue;
    const page = await fetcher.fetchHtml(url);
    if (page.ok) pages.push(page);
  }
  return numbersOnPages(pages.map((page) => ({ url: page.url.href, html: page.html })));
}

/** Numery spółek z już pobranych stron (bez ponownego pobierania). */
function numbersOnPages(pages: Array<{ url: string; html: string }>): Array<{ number: string; page: string; text: string }> {
  return pages.flatMap((page) => {
    const text = plain(page.html);
    return registrationNumbers(text).map((number) => ({ number, page: page.url, text }));
  });
}

export type OnSiteVerdict =
  | { verdict: 'MATCH'; number: string; evidence: string }
  | { verdict: 'OTHER_COMPANY'; number: string; registered: string }
  | { verdict: 'NONE' };

/**
 * Wzbogacenie strony (cross-source): numer spółki opublikowany na stronie firmy, potwierdzony w Companies House.
 * MATCH = nazwa z rejestru zgodna z firmą albo strona wprost podaje tę spółkę jako prowadzącą markę.
 * OTHER_COMPANY = numer na stronie należy do innej aktywnej spółki: to konflikt, nie dowód.
 */
export async function matchOnPages(name: string, website: string, pages: Array<{ url: string; html: string }>, registry: Registry): Promise<OnSiteVerdict> {
  const identity = `${normal(name)} ${website.toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
  const bare = (value: string) => normal(value).replace(SUFFIX, '').trim();
  let other: OnSiteVerdict | null = null;
  for (const { number, page, text } of numbersOnPages(pages)) {
    const company = await registry(`/company/${encodeURIComponent(number)}`);
    if (company?.company_status !== 'active') continue;
    const registered = String(company.company_name ?? '');
    const words = tokens(registered);
    const matches = bare(registered) === bare(name) || (words.length > 0 && words.every((word) => identity.includes(word)));
    const disclosed = disclosesTradingName(text, registered);
    if (matches || disclosed) return { verdict: 'MATCH', number, evidence: `numer ${number} (${registered}) na ${page}; aktywna w Companies House${matches ? '' : ', strona podaje tę spółkę jako prowadzącą markę'}` };
    other ??= { verdict: 'OTHER_COMPANY', number, registered };
  }
  return other ?? { verdict: 'NONE' };
}

export async function resolveNumber(name: string, website: string | null, fetcher: PageFetcher, registry: Registry, postcode: string | null = null): Promise<{ number: string; evidence: string } | null> {
  if (website) {
    const identity = `${normal(name)} ${website.toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
    for (const { number, page, text } of await numbersOnSite(website, fetcher)) {
      const company = await registry(`/company/${encodeURIComponent(number)}`);
      const registered = String(company?.company_name ?? '');
      // Stopka może podawać numer wykonawcy strony: nazwa z rejestru musi pasować do firmy albo jej domeny,
      // albo sama strona musi wprost podać, że ta spółka prowadzi markę („X is a trading name of Y”).
      const bare = (value: string) => normal(value).replace(SUFFIX, '').trim();
      const words = tokens(registered);
      const matches = bare(registered) === bare(name) || (words.length > 0 && words.every((word) => identity.includes(word)));
      const disclosed = disclosesTradingName(text, registered);
      if (company?.company_status === 'active' && (matches || disclosed)) {
        const basis = matches ? '' : ', strona podaje tę spółkę jako prowadzącą markę';
        return { number, evidence: `numer ${number} (${registered}) opublikowany na ${page}; aktywna w Companies House${basis}` };
      }
    }
  }
  if (SUFFIX.test(normal(name))) {
    const result = await registry(`/search/companies?q=${encodeURIComponent(name)}&items_per_page=10`);
    const hits = ((result?.items ?? []) as Array<Record<string, unknown>>).filter((item) => normal(String(item.title ?? '')) === normal(name) && item.company_status === 'active');
    if (hits.length === 1) return { number: String(hits[0]!.company_number), evidence: `pełna nazwa identyczna z aktywną spółką ${String(hits[0]!.company_number)} w Companies House` };
  }
  const code = (value: unknown) => String(value ?? '').toUpperCase().replace(/\s/g, '');
  if (!SUFFIX.test(normal(name)) && tokens(name).length > 0 && code(postcode).length >= 5) {
    const result = await registry(`/search/companies?q=${encodeURIComponent(name)}&items_per_page=10`);
    const hits = ((result?.items ?? []) as Array<Record<string, unknown>>).filter((item) => item.company_status === 'active'
      && normal(String(item.title ?? '')).replace(SUFFIX, '').trim() === normal(name)
      && code((item.address as Record<string, unknown> | undefined)?.postal_code) === code(postcode));
    if (hits.length === 1) return { number: String(hits[0]!.company_number), evidence: `ta sama nazwa i kod pocztowy co aktywna spółka ${String(hits[0]!.company_number)} w Companies House` };
  }
  return null;
}

const RECHECK_MS = 30 * 86_400_000;
/** Znacznik negatywnego wyniku według obecnych reguł. Zmiana reguł = nowy znacznik, więc stare negatywy są sprawdzane ponownie. */
export const RULES_MARKER = 'UNKNOWN_V3';

/** Partia nierozstrzygniętych firm z kanałem kontaktu. Negatyw sprzed zmiany reguł albo starszy niż 30 dni wraca do sprawdzenia. */
export async function classifyPending(db: DatabaseSync, records: Company360[], fetcher: PageFetcher, registry: Registry, limit: number, now = new Date()) {
  const seen = db.prepare('SELECT 1 FROM subscriber_lookups WHERE company_key = ? AND checked_at > ? AND (outcome NOT LIKE \'UNKNOWN%\' OR outcome = ?) LIMIT 1');
  const note = db.prepare('INSERT INTO subscriber_lookups (company_key, outcome, checked_at) VALUES (?, ?, ?)');
  const pending = records.filter((record) => channelOf(record) && classifySubscriber(db, record).type === 'UNKNOWN'
    && !record.flags.includes('CONFLICT') && record.data_target?.mode !== 'NEEDS_IDENTITY_REVIEW'
    && !seen.get(record.key, new Date(now.getTime() - RECHECK_MS).toISOString(), RULES_MARKER));
  let classified = 0, errors = 0;
  for (const record of pending.slice(0, limit)) {
    try {
      const hit = await resolveNumber(record.name.legal || record.name.trading || '', record.contact.website, fetcher, registry, record.contact.postcode);
      const type = hit ? typeFromNumber(hit.number) : 'UNKNOWN';
      if (hit && type !== 'UNKNOWN') { recordSubscriber(db, record.key, type, hit.evidence, 'system', now); classified += 1; }
      // „UNKNOWN_V2”: sprawdzone już obecnymi regułami (starsze negatywy sprawdzamy raz jeszcze).
      note.run(record.key, type === 'UNKNOWN' ? RULES_MARKER : type, now.toISOString());
    } catch { errors += 1; }
  }
  return { classified, checked: Math.min(limit, pending.length), remaining: Math.max(0, pending.length - limit), errors };
}
