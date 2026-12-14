/**
 * AUTOMATYCZNA WERYFIKACJA KONTAKTU. System sam szuka dowodu na publicznej stronie firmy; Oskar dostaje tylko konflikty.
 * Zasady: nic nie zgadujemy (adresów nie tworzymy), sama istniejąca domena nie potwierdza e-maila, facebook.com nie jest
 * pobierany. Wynik dotyczy konkretnej wartości (zmiana wartości = sprawdzenie od nowa). Zweryfikowany ≠ wolno pisać:
 * o wysyłce decydują osobno compliance i suppression.
 */
import { lookup, resolveMx } from 'node:dns/promises';
import type { DatabaseSync } from 'node:sqlite';
import type { PoliteFetcher } from '../net/fetcher.js';
import { PRIVATE_MAILBOX } from '../compliance/outreach-policy.js';
import { matchOnPages, type Registry } from '../compliance/subscriber-resolver.js';
import { isBrokenWebsite } from './company-edits.js';

export type VerifiedField = 'website' | 'email' | 'phone' | 'facebook' | 'instagram';
/** RETRY = chwilowy błąd sieci: system spróbuje ponownie, to nie jest zadanie dla człowieka. */
export type CheckStatus = 'VERIFIED' | 'PROBABLE' | 'UNCONFIRMED' | 'AMBIGUOUS' | 'INVALID' | 'RETRY';
/** Prefiks powodu rozstrzygnięcia wymagającego człowieka: dwa dowody nie dają się pogodzić (jedyny powód zadania dla właściciela). */
export const CONFLICT_PREFIX = 'KONFLIKT: ';
export type SourceType = 'OFFICIAL_WEBSITE' | 'FACEBOOK' | 'MANUALLY_SUPPLIED_WITH_PROVENANCE' | null;

export interface Check { field: VerifiedField; value: string; status: CheckStatus; source_type: SourceType; source_url: string | null; reason: string; checked_at?: string }

export interface Subject {
  name: string;
  ch_number?: string | null;
  postcode?: string | null;
  town?: string | null;
  website?: string | null;
  email?: string | null;
  phone?: string | null;
  facebook?: string | null;
  instagram?: string | null;
  /** Źródło opisane przy ręcznym wpisie (pole → opis dowodu). */
  provenance?: Partial<Record<VerifiedField, string | null>>;
}

export type SiteFetcher = Pick<PoliteFetcher, 'fetchRaw'>;
/** null = DNS chwilowo nie odpowiada (nie wiemy). */
export interface Dns { host(name: string): Promise<boolean | null>; mx(domain: string): Promise<boolean | null> }

const missing = (error: unknown) => ['ENOTFOUND', 'ENODATA'].includes((error as { code?: string }).code ?? '');
export const systemDns: Dns = {
  host: (name) => lookup(name).then(() => true, (error) => (missing(error) ? false : null)),
  mx: (domain) => resolveMx(domain).then(
    (list) => list.some((item) => item.exchange && item.exchange !== '.'),
    // Brak rekordu MX przy istniejącym A/AAAA to nadal poprawny adres pocztowy (implicit MX, RFC 5321).
    (error) => ((error as { code?: string }).code === 'ENODATA' ? lookup(domain).then(() => true, (e) => (missing(e) ? false : null)) : missing(error) ? false : null),
  ),
};

const DIRECTORY_HOSTS = /(^|\.)(facebook|fb|instagram|linkedin|twitter|x|tiktok|yell|yelp|checkatrade|trustpilot|tripadvisor|google|linktr)\.(com|co\.uk|ee)$/i;
/** Goła domena platformy to nie strona konkretnej firmy. */
const PLATFORM_ROOT = /^(www\.)?(wixsite\.com|wix\.com|wordpress\.com|blogspot\.com|godaddysites\.com|business\.site|weebly\.com|sites\.google\.com|squarespace\.com)\/*$/i;
const PARKED = /this domain (?:name )?(?:is|may be) for sale|buy this domain|domain (?:is )?parked|sedoparking|parkingcrew|bodis\.com|hugedomains/i;
const GENERIC = new Set(['ltd', 'limited', 'llp', 'plc', 'the', 'and', 'of', 'co', 'company', 'uk', 'scotland', 'scottish', 'edinburgh', 'glasgow', 'services', 'service', 'group', 'garage', 'shop', 'studio', 'salon', 'centre', 'center', 'solutions']);
const MAX_PAGES = 5;

const words = (value: string) => value.toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
export const domainOf = (host: string): string => {
  const parts = host.toLowerCase().replace(/\.$/, '').split('.');
  return parts.slice(/^(co|org|me|ltd|plc|ac|gov|net)$/.test(parts.at(-2) ?? '') && parts.at(-1) === 'uk' ? -3 : -2).join('.');
};
const digits = (value: string) => value.replace(/\D/g, '').replace(/^0044/, '0').replace(/^440?/, '0');
/** Numer musi stać na stronie jako osobny numer — nie jako fragment sklejonych cyfr. */
export function showsPhone(page: { text: string; html: string }, phone: string): boolean {
  const number = digits(phone);
  if (number.length < 10 || number[0] !== '0') return false;
  const gap = '[\\s().\\-]{0,3}';
  const pattern = new RegExp(`(?<!\\d)(?:(?:\\+|00)?44${gap}(?:0${gap})?|0)${[...number.slice(1)].join(gap)}(?!\\d)`);
  const links = [...page.html.matchAll(/href\s*=\s*["']tel:([^"']+)["']/gi)].map((match) => match[1]!.replace(/%20/g, ' '));
  return [page.text, ...links].some((part) => pattern.test(part));
}
/** Pełne adresy ze strony: dopasowanie tylko całego adresu. */
export function pageEmails(html: string): Set<string> {
  const decoded = html.replace(/&#0*64;|&#x40;|%40/gi, '@').replace(/&#0*46;/g, '.');
  return new Set((decoded.match(/[a-z0-9._%+'-]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,}/gi) ?? []).map((value) => value.toLowerCase()));
}
const plain = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#64;|&commat;/g, '@').replace(/&nbsp;|&#160;/g, ' ').replace(/\s+/g, ' ');

/** Adres ukryty przez Cloudflare (każda przeglądarka go odkodowuje): pierwszy bajt to klucz XOR. */
export function cloudflareEmails(html: string): string[] {
  return [...html.matchAll(/(?:data-cfemail="|email-protection#)([0-9a-f]{6,512})/gi)].map((match) => {
    const bytes = match[1]!.match(/../g)!.map((pair) => parseInt(pair, 16));
    return bytes.slice(1).reduce((out, byte) => out + String.fromCharCode(byte ^ bytes[0]!), '');
  }).filter((value) => /^[^\s@<>]+@[^\s@<>]+$/.test(value));
}

interface Page { url: string; html: string; text: string }
const pageOf = (url: string, html: string): Page => {
  const hidden = cloudflareEmails(html).join(' ');
  return { url, html: hidden ? `${html} ${hidden}` : html, text: `${plain(html)} ${hidden}` };
};
type Crawl = { ok: true; pages: Page[]; finalHost: string } | { ok: false; status: 'INVALID' | 'RETRY' | 'PROBABLE' | 'AMBIGUOUS'; reason: string };

async function crawl(website: string, fetcher: SiteFetcher, dns: Dns): Promise<Crawl> {
  if (isBrokenWebsite(website)) return { ok: false, status: 'INVALID', reason: 'adres strony nie jest poprawnym adresem' };
  let start: URL;
  try { start = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`); } catch { return { ok: false, status: 'INVALID', reason: 'adres strony nie jest poprawnym adresem' }; }
  if (DIRECTORY_HOSTS.test(start.hostname)) return { ok: false, status: 'AMBIGUOUS', reason: 'to profil w serwisie lub katalogu, nie własna strona firmy' };
  const exists = await dns.host(start.hostname);
  if (exists === false) return { ok: false, status: 'INVALID', reason: 'domena strony nie istnieje' };
  if (exists === null) return { ok: false, status: 'RETRY', reason: 'DNS chwilowo nie odpowiada' };
  const home = await fetcher.fetchRaw(start);
  if (!home.ok) return home.reason === 'robots' ? { ok: false, status: 'PROBABLE', reason: 'strona nie zezwala na automatyczne sprawdzanie' } : { ok: false, status: 'RETRY', reason: 'strona chwilowo nie odpowiada' };
  if (home.status === 404 || home.status === 410) return { ok: false, status: 'INVALID', reason: `strona zwraca błąd ${home.status}` };
  if (home.status !== 200) return { ok: false, status: 'RETRY', reason: `strona chwilowo zwraca ${home.status}` };
  if (PARKED.test(home.body)) return { ok: false, status: 'INVALID', reason: 'domena zaparkowana lub na sprzedaż' };
  const pages: Page[] = [pageOf(home.url.href, home.body)];
  const links = [...home.body.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)].map((match) => match[1]!).filter((href) => /contact|about|privacy|terms/i.test(href));
  for (const href of [...new Set(links)]) {
    if (pages.length >= MAX_PAGES) break;
    let url: URL;
    try { url = new URL(href, home.url); } catch { continue; }
    if (url.hostname !== home.url.hostname || !/^https?:$/.test(url.protocol)) continue;
    const page = await fetcher.fetchRaw(url);
    if (page.ok && page.status === 200) pages.push(pageOf(page.url.href, page.body));
  }
  return { ok: true, pages, finalHost: home.url.hostname };
}

function identity(subject: Subject, start: string, site: Extract<Crawl, { ok: true }>): { status: CheckStatus; reason: string } {
  const all = words(subject.name);
  const core = all.filter((word) => !GENERIC.has(word));
  const text = site.pages.map((page) => page.text).join(' ').toLowerCase();
  const onPage = new Set(words(text));
  const label = domainOf(site.finalHost).split('.')[0]!.replace(/-/g, '');
  const nameOnPage = core.length ? core.every((word) => onPage.has(word)) : all.length > 0 && words(text).join(' ').includes(all.join(' '));
  const nameInDomain = core.length > 0 && core.every((word) => label.includes(word));
  const squeezed = text.replace(/\s/g, '');
  const ch = Boolean(subject.ch_number && squeezed.includes(subject.ch_number.toLowerCase()));
  const postcode = Boolean(subject.postcode && squeezed.includes(subject.postcode.toLowerCase().replace(/\s/g, '')));
  const town = Boolean(subject.town && onPage.has(words(subject.town).at(0) ?? ''));
  const phone = Boolean(subject.phone && site.pages.some((page) => showsPhone(page, subject.phone!)));
  const email = Boolean(subject.email && site.pages.some((page) => pageEmails(page.html).has(subject.email!.trim().toLowerCase())));
  const found = [ch && 'numer spółki', nameOnPage && 'nazwa firmy', nameInDomain && 'nazwa w domenie', postcode && 'kod pocztowy', town && 'miejscowość', phone && 'telefon', email && 'e-mail'].filter(Boolean).join(', ');
  const redirected = domainOf(new URL(/^https?:\/\//i.test(start) ? start : `https://${start}`).hostname) !== domainOf(site.finalHost);
  if (ch || (nameOnPage && (postcode || phone || email || (nameInDomain && town))) || (email && nameInDomain)) return { status: 'VERIFIED', reason: `na stronie: ${found}` };
  if (redirected) return { status: 'AMBIGUOUS', reason: `adres przekierowuje na inną domenę (${domainOf(site.finalHost)})` };
  if (nameOnPage || nameInDomain || email) return { status: 'PROBABLE', reason: `zgodne tylko częściowo: ${found}` };
  return { status: 'AMBIGUOUS', reason: 'strona działa, ale nie widać na niej nazwy ani danych tej firmy' };
}

const facebookId = (value: string) => value.toLowerCase().replace(/^https?:\/\/(www\.|m\.)?/, '').replace(/[?#].*$/, '').replace(/\/+$/, '');

/**
 * `registry` włącza wzbogacenie krzyżowe: numer spółki z własnej strony sprawdzany w Companies House. Bez niego strona
 * zostaje na poziomie samej zgodności nazwy/danych (bez dodatkowego dowodu).
 */
export async function verifyContact(subject: Subject, fetcher: SiteFetcher, dns: Dns = systemDns, registry: Registry | null = null): Promise<Check[]> {
  const checks: Check[] = [];
  const add = (field: VerifiedField, value: string, status: CheckStatus, reason: string, source_type: SourceType = null, source_url: string | null = null) => checks.push({ field, value, status, reason, source_type, source_url });
  let site: Extract<Crawl, { ok: true }> | null = null;
  let siteStatus: CheckStatus | null = null;
  if (subject.website && PLATFORM_ROOT.test(subject.website.trim().replace(/^https?:\/\//i, ''))) {
    siteStatus = 'INVALID';
    add('website', subject.website, 'INVALID', 'ogólna domena platformy, nie strona tej firmy');
  } else if (subject.website) {
    const result = await crawl(subject.website, fetcher, dns);
    if (result.ok) {
      site = result;
      let judged = identity(subject, subject.website, result);
      if (judged.status !== 'VERIFIED' && registry) {
        const onSite = await matchOnPages(subject.name, subject.website, result.pages, registry);
        if (onSite.verdict === 'MATCH') judged = { status: 'VERIFIED', reason: onSite.evidence };
        else if (onSite.verdict === 'OTHER_COMPANY') judged = { status: 'AMBIGUOUS', reason: `${CONFLICT_PREFIX}numer ${onSite.number} na stronie należy do innej aktywnej spółki (${onSite.registered})` };
      }
      siteStatus = judged.status;
      add('website', subject.website, judged.status, judged.reason, judged.status === 'VERIFIED' ? 'OFFICIAL_WEBSITE' : null, result.pages[0]!.url);
    } else {
      siteStatus = result.status;
      add('website', subject.website, result.status, result.reason);
    }
  }
  const official = siteStatus === 'VERIFIED' && site ? site : null;
  const siteDomain = site ? domainOf(site.finalHost) : null;
  const pageWith = (test: (page: Page) => boolean) => official?.pages.find(test)?.url ?? null;
  const supplied = (field: VerifiedField): { type: SourceType; url: string | null } | null => {
    const note = subject.provenance?.[field]?.trim();
    return note ? { type: /facebook|\bfb\b/i.test(note) ? 'FACEBOOK' : 'MANUALLY_SUPPLIED_WITH_PROVENANCE', url: /https?:\/\/\S+/.exec(note)?.[0] ?? null } : null;
  };

  if (subject.email) {
    const value = subject.email.trim().toLowerCase();
    const domain = value.split('@')[1] ?? '';
    const mx = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(value) ? await dns.mx(domain) : false;
    const source = pageWith((page) => pageEmails(page.html).has(value));
    const provenance = supplied('email');
    if (mx === false) add('email', subject.email, 'INVALID', 'domena adresu nie przyjmuje poczty');
    else if (mx === null) add('email', subject.email, 'RETRY', 'DNS chwilowo nie odpowiada');
    else if (source) add('email', subject.email, 'VERIFIED', 'adres opublikowany na stronie firmy', 'OFFICIAL_WEBSITE', source);
    else if (official && domainOf(domain) === siteDomain) {
      if (provenance) add('email', subject.email, 'VERIFIED', 'podany ze źródłem, domena zgodna z potwierdzoną stroną', provenance.type, provenance.url);
      else add('email', subject.email, 'PROBABLE', 'adres w domenie firmy, ale nie widać go na stronie');
    } else if (official && !PRIVATE_MAILBOX.test(value)) add('email', subject.email, 'AMBIGUOUS', 'domena adresu nie zgadza się ze stroną firmy');
    else add('email', subject.email, 'UNCONFIRMED', 'nie znaleziono publicznego potwierdzenia adresu');
  }
  // Każda wartość dostaje wynik: brak dowodu to „nie udało się potwierdzić”, nie wieczne „sprawdzanie”.
  if (subject.phone) {
    const has = (page: Page) => showsPhone(page, subject.phone!);
    const source = pageWith(has);
    if (source) add('phone', subject.phone, 'VERIFIED', 'numer opublikowany na stronie firmy', 'OFFICIAL_WEBSITE', source);
    else if (site?.pages.some(has)) add('phone', subject.phone, 'PROBABLE', 'numer jest na stronie, której przynależności nie potwierdzono');
    else if (siteStatus === 'RETRY') add('phone', subject.phone, 'RETRY', 'strona chwilowo nie odpowiada');
    else add('phone', subject.phone, 'UNCONFIRMED', 'nie znaleziono numeru w publicznym źródle firmy');
  }
  const core = words(subject.name).filter((word) => !GENERIC.has(word));
  for (const field of ['facebook', 'instagram'] as const) {
    const value = subject[field];
    if (!value) continue;
    const handle = facebookId(value).split('/').slice(1).join('').replace(/[^a-z0-9]/g, '');
    const label = siteDomain?.split('.')[0]!.replace(/-/g, '') ?? '';
    const alike = handle.length > 3 && (handle === label || (core.length > 0 && core.every((word) => handle.includes(word))));
    // Serwisu nie pobieramy (brak oficjalnej integracji Meta): dowodem może być tylko link ze strony firmy.
    const unproven = () => add(field, value, alike ? 'PROBABLE' : 'UNCONFIRMED', alike ? 'nazwa profilu zgodna z firmą; profilu nie pobieramy (brak integracji Meta)' : 'brak niezależnego dowodu; profilu nie pobieramy (brak integracji Meta)');
    if (!official) { unproven(); continue; }
    const links = official.pages.flatMap((page) => [...page.html.matchAll(new RegExp(`https?://(?:www\\.)?${field}\\.com/[^"'\\s<>]+`, 'gi'))].map((match) => ({ id: facebookId(match[0]), page: page.url })))
      .filter((link) => !/\/(sharer|share|plugins|tr|p|reel|explore)(\.php)?(\/|$)/.test(link.id));
    const same = links.find((link) => link.id === facebookId(value));
    if (same) add(field, value, 'VERIFIED', 'strona firmy linkuje ten profil', 'OFFICIAL_WEBSITE', same.page);
    else if (links.length) add(field, value, 'AMBIGUOUS', `strona firmy linkuje inny profil (${links[0]!.id})`);
    else unproven();
  }
  return checks;
}

// ---------- zapis i automat ----------

export function loadVerifications(db: DatabaseSync): Map<string, Check[]> {
  const rows = db.prepare('SELECT company_key, field, value, status, source_type, source_url, reason, checked_at FROM contact_verifications').all() as unknown as Array<Check & { company_key: string }>;
  const index = new Map<string, Check[]>();
  for (const { company_key, ...check } of rows) index.set(company_key, [...(index.get(company_key) ?? []), check]);
  return index;
}

export function saveVerifications(db: DatabaseSync, key: string, checks: Check[], now = new Date()): void {
  const upsert = db.prepare(`INSERT INTO contact_verifications (company_key, field, value, status, source_type, source_url, reason, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (company_key, field) DO UPDATE SET value = excluded.value, status = excluded.status, source_type = excluded.source_type, source_url = excluded.source_url, reason = excluded.reason, checked_at = excluded.checked_at`);
  for (const check of checks) upsert.run(key, check.field, check.value, check.status, check.source_type, check.source_url, check.reason, now.toISOString());
}

interface RecordLike {
  key: string;
  name: { legal: string; trading: string | null };
  ids: { ch_number: string | null };
  contact: { website: string | null; email: string | null; phone: string | null; facebook: string | null; instagram: string | null; postcode: string | null; town: string | null };
  manual?: { fields: Partial<Record<string, { value: string | null; verified: { evidence: string | null } | null }>> } | null;
}

export function subjectOf(record: RecordLike): Subject {
  const c = record.contact;
  const provenance: Subject['provenance'] = {};
  for (const field of ['website', 'email', 'phone', 'facebook', 'instagram'] as const) {
    const entry = record.manual?.fields[field];
    if (entry?.verified) provenance[field] = entry.verified.evidence;
  }
  return { name: record.name.trading || record.name.legal, ch_number: record.ids.ch_number, postcode: c.postcode, town: c.town, website: c.website, email: c.email, phone: c.phone, facebook: c.facebook, instagram: c.instagram, provenance };
}

const RECHECK_MS = 30 * 86_400_000;
const RETRY_MS = 86_400_000;
const CHECKED: VerifiedField[] = ['website', 'email', 'phone', 'facebook', 'instagram'];

/** Czy którejś wartości rekordu jeszcze nie sprawdzono (albo wynik się przeterminował). */
export function needsCheck(record: RecordLike, checks: Check[], now = new Date()): boolean {
  return CHECKED.some((field) => {
    const value = record.contact[field];
    if (!value) return false;
    const check = checks.find((item) => item.field === field && item.value === value);
    return !check || now.getTime() - Date.parse(check.checked_at ?? '') > (check.status === 'RETRY' ? RETRY_MS : RECHECK_MS);
  });
}

/** Partia rekordów do sprawdzenia (automat). Najpierw firmy w procesie sprzedaży. */
export async function verifyPending(db: DatabaseSync, records: Array<RecordLike & { lead?: unknown }>, fetcher: SiteFetcher, limit: number, registry: Registry | null = null, dns: Dns = systemDns, now = new Date()) {
  const index = loadVerifications(db);
  const pending = records.filter((record) => needsCheck(record, index.get(record.key) ?? [], now)).sort((a, b) => Number(Boolean(b.lead)) - Number(Boolean(a.lead)));
  let checked = 0, errors = 0;
  for (const record of pending.slice(0, limit)) {
    try { saveVerifications(db, record.key, await verifyContact(subjectOf(record), fetcher, dns, registry), now); checked += 1; } catch { errors += 1; }
  }
  return { checked, remaining: Math.max(0, pending.length - limit), errors };
}
