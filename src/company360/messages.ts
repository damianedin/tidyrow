import { contactRoute, type Route } from './contact-route.js';
import { AUDIENCE, businessType, firstContact, type BusinessType } from './first-contact.js';
import { createHash } from 'node:crypto';
import { isOwnWebsite } from './own-company.js';
import type { Company360 } from './aggregate.js';
import type { BeforeAfter } from './before-after.js';
import { CLIENT_COMMUNICATION_LOCALE } from '../i18n/locales.js';

/**
 * Company 360 – CLIENT COMMUNICATION. Szkice wiadomości budowane WYŁĄCZNIE z danych Company 360 (bez dopisywania brakujących
 * informacji). Każdy szkic to DRAFT wymagający akceptacji człowieka; moduł nie ma żadnej funkcji wysyłki.
 *  - claim_profile: firma jest w LINKARO → „We found your business… Is this your business?” + CLAIM YOUR BUSINESS PROFILE.
 *  - website_review: tylko gdy istnieje prawdziwy audyt z wynikiem; problemy wyłącznie z findings tego audytu.
 *  - website_build: brak strony / WEBSITE_NOT_FOUND / tylko Facebook – bez słowa o audycie strony (audytu nie było).
 *  - proposal: szkic oferty z BEFORE/EXPECTED (EXPECTED bez prognozowanego wyniku).
 *  - before_after: tylko po prawdziwym re-audycie; liczby z dwóch zmierzonych audytów.
 */

import { clientSafeLines } from './client-safe.js';

import { NEW_SITE_ITEMS } from '../contracts/contract.js';
import { renderTidyrowEmail } from './email-layout.js';
import { PUBLIC_PRICING } from '../pricing/public-policy.js';

export type MessageKind = 'claim_profile' | 'website_review' | 'website_build' | 'audit_report' | 'proposal' | 'before_after';
/** CONTENT_READY = jakość treści potwierdził system (nie jest to zgoda na wysłanie; APPROVED = zgoda człowieka). */
export type MessageStatus = 'DRAFT' | 'READY_FOR_HUMAN_REVIEW' | 'CONTENT_READY' | 'NEEDS_HUMAN_EXCEPTION' | 'DAMIAN_REVIEW_REQUESTED' | 'APPROVED' | 'REJECTED' | 'APPROVAL_STALE';

/** Marka wiadomości. „Claim” to komunikacja LINKARO: jej treść zatwierdza się i wysyła wyłącznie w LINKARO. */
export const brandOf = (kind: MessageKind): 'LINKARO' | 'TIDYROW' => (kind === 'claim_profile' ? 'LINKARO' : 'TIDYROW');

export interface MessageDraft {
  kind: MessageKind;
  title: string;
  reason: string;
  subject: string;
  text: string;
  cta: { label: string; url: string | null } | null;
  data_used: Array<{ field: string; value: string }>;
  status: MessageStatus;
  edited: boolean;
  source_hash: string;
  decided_by: string | null;
  decided_at: string | null;
  /** Szkic nigdy nie jest wysyłany przez system: outreach to osobny, ręczny etap. */
  delivery: 'not_sent';
  /** Tylko krótka wiadomość na Messengera, którą Oskar wysyła sam. Brak = e-mail. */
  channel?: 'facebook_manual';
}

export interface MessageConfig {
  /** Adres strony „Claim your business” w LINKARO; bez niego CTA zostaje oznaczone do uzupełnienia (nie zgadujemy adresu). */
  claimUrl: string | null;
  senderName: string;
}

const NEW_SITE_USE: Record<BusinessType, string> = { care: 'see your treatments', professional: 'check your expertise and services', retail: 'see what you sell', hospitality: 'see your menu or rooms', trade: 'check your services and past work', general: 'check your services' };
const SERVICE_TEXT: Record<string, string> = {
  website_rebuild: 'a rebuild of the website', new_website: 'a new website', speed_optimisation: 'speed optimisation',
  local_seo: 'local SEO', lead_capture: 'better enquiry capture', online_booking: 'online booking', tracking_setup: 'analytics set-up', care_plan: 'an ongoing care plan',
};
const PACKAGE_NAME: Record<string, string> = { website: 'New website', rescue: 'Tidyrow Rescue', rebuild: 'Tidyrow Rebuild', growth: 'Tidyrow Growth', optimise: 'Tidyrow Optimise', protect: 'Tidyrow Protect' };
/** Praktyczny efekt zmian w danym obszarze – sformułowania ostrożne („can help”), bez obietnic wyników. */
const AREA_EFFECT: Record<string, string> = {
  seo: 'help Google understand the site and show it for the right local searches',
  speed: 'make the site work properly and quickly on phones, where most visitors arrive',
  cro: 'make it easier for visitors to call or get in touch',
  leads: 'give visitors a simple way to send an enquiry',
  trust: 'help new visitors feel confident (privacy policy, reviews)',
  tracking: 'show you which pages actually bring enquiries',
  landing: 'give each main service a clear page of its own',
  newsletter: 'bring past visitors back',
};

const listOf = (items: string[]) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const gbp = (value: number | null | undefined) => (typeof value === 'number' ? `£${value.toLocaleString(CLIENT_COMMUNICATION_LOCALE)}` : null);
const host = (url: string | null) => (url ? url.replace(/^https?:\/\//, '').replace(/\/$/, '') : null);
const day = (iso: string) => new Date(iso).toLocaleDateString(CLIENT_COMMUNICATION_LOCALE, { day: 'numeric', month: 'long', year: 'numeric' });
/**
 * Miejscowość do treści wiadomości z surowego pola lokalizacji („Glasgow / Paisley, PA2”, „UK (brenbright.fictional)”, „33 Calder Crescent, EH11 4JH”):
 * pierwszy człon bez notatek w nawiasach; null dla samego kraju, kodu pocztowego lub adresu ulicy – lepiej pominąć niż zgadywać.
 */
export function townOf(location: string | null): string | null {
  if (!location) return null;
  const first = location.replace(/\([^)]*\)/g, '').split(/[/,]/)[0]!.trim().replace(/\s+/g, ' ');
  if (!first || /\d/.test(first) || /^(uk|united kingdom|gb|great britain|england|scotland|wales|northern ireland)$/i.test(first)) return null;
  return first.length <= 40 ? first : null;
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);

/**
 * Cena, która może trafić do klienta. Po kompletnym audycie WYŁĄCZNIE wycena Pricing Engine z tego audytu
 * (nigdy wstępny szacunek sprzed audytu); bez audytu – wycena wstępna Lead Intelligence.
 */
/** Pierwszy kontakt zawsze mówi, jak zrezygnować – także po ręcznej edycji. */
export function ensureOptOut(kind: MessageKind, text: string): string {
  if ((kind !== 'website_review' && kind !== 'website_build') || /not write again/i.test(text)) return text;
  const line = 'If you would rather we did not write again, just reply and tell us.';
  const at = text.lastIndexOf('\n\nKind regards');
  return at < 0 ? `${text.trimEnd()}\n\n${line}` : `${text.slice(0, at)}\n\n${line}${text.slice(at)}`;
}

export function clientPrice(record: Company360): { id: string; name: string; price_from: number | null; final: boolean } | null {
  // Audyt istnieje, ale nie jest kompletny: żadnej rekomendacji pakietu (ani wstępnej ceny sprzed audytu) w tekście dla klienta.
  if (record.post_audit && record.post_audit.state !== 'final' && record.post_audit.state !== 'no_audit') return null;
  if (record.post_audit?.state === 'final') {
    const id = record.pricing?.final ? record.pricing.package : record.post_audit.package;
    const from = record.pricing?.final ? record.pricing.price_from : record.post_audit.price_from;
    return id ? { id, name: PACKAGE_NAME[id] ?? id, price_from: from ?? null, final: true } : null;
  }
  const id = record.lead?.package ?? record.lead_preview?.recommended_package ?? null;
  if (!id) return null;
  return { id, name: PACKAGE_NAME[id] ?? id, price_from: record.lead?.price_from ?? record.lead_preview?.estimated_price_from ?? null, final: false };
}
function packageOf(record: Company360): { name: string; from: string | null } | null {
  const price = clientPrice(record);
  return price ? { name: price.name, from: gbp(price.price_from) } : null;
}
function serviceOf(record: Company360): string | null {
  if (record.post_audit && record.post_audit.state !== 'final' && record.post_audit.state !== 'no_audit') return null;
  // Po kompletnym audycie usługa wynika z audytu (Lead Intelligence po audycie), nie z oceny wstępnej.
  const id = (record.post_audit?.state === 'final' ? record.post_audit.recommended_service : null) ?? record.lead?.recommended_service ?? record.lead_preview?.recommended_service ?? null;
  return id ? SERVICE_TEXT[id] ?? id.replace(/_/g, ' ') : null;
}
/** Skróty, które zostają wielkimi literami, choć mają samogłoskę. */
const KEEP_CAPS = new Set(['UK', 'MOT', 'AIX', 'IT', 'TV', 'EV', 'VIP']);
const SMALL_WORDS = new Set(['AND', 'OF', 'THE', 'FOR', 'IN', 'ON', 'AT']);

/** Nazwa do powitania i tematu: bez „LTD/LIMITED”, a nazwa z rejestru pisana wielkimi literami w normalnej pisowni. Dane firmy bez zmian. */
export function greetingName(name: string): string {
  const bare = name.replace(/[\s,]+(ltd|limited|llp|plc)\.?$/i, '').trim() || name;
  if (bare !== bare.toUpperCase()) return bare;
  return bare.split(/\s+/).map((word, index) => {
    if (KEEP_CAPS.has(word) || !/[AEIOUY]/.test(word)) return word;
    if (index > 0 && SMALL_WORDS.has(word)) return word.toLowerCase();
    return word.toLowerCase().replace(/(^|[-(&/])([a-z])/g, (_, before: string, letter: string) => before + letter.toUpperCase());
  }).join(' ');
}

/** Dla właściciela firmy: dlaczego to ma znaczenie, co można zmienić i po co. Bez obietnic wyników. */
const AREA_STORY: Record<string, { why: string; change: string; benefit: string }> = {
  seo: { why: 'Search engines rely on these details to understand what a page is about, so people looking for your services may find it harder to reach you.', change: 'We would recommend giving each main page a clear heading, title and description, and a readable sitemap.', benefit: 'The aim is to help search engines understand the site and show it to the right local visitors.' },
  speed: { why: 'Many visitors arrive on a phone and may leave if a page is slow or awkward to read.', change: 'We would recommend adjusting the layout for phone screens and reducing what has to load first.', benefit: 'This could make it easier for visitors to stay, read and get in touch.' },
  cro: { why: 'A visitor who cannot quickly see how to contact you may simply move on.', change: 'We would recommend one clear action on each page, such as calling or sending an enquiry.', benefit: 'This may help more visitors take the next step.' },
  landing: { why: 'The first screen decides whether a visitor understands what you do and where.', change: 'We would recommend saying plainly what you offer, where, and how to start.', benefit: 'This may help new visitors decide that they are in the right place.' },
  leads: { why: 'Some people prefer to write rather than call, especially outside opening hours.', change: 'We would recommend a short enquiry form that works well on phones.', benefit: 'This could make it easier for potential customers to reach you at any time.' },
  newsletter: { why: 'Visitors who are not ready yet have no simple way to hear from you again.', change: 'We would suggest an optional sign-up with clear consent.', benefit: 'This may help you stay in touch with people who are interested.' },
  trust: { why: 'New visitors look for signs that a business is genuine and handles their details properly.', change: 'We would recommend a clear privacy notice and visible business details.', benefit: 'The aim is to help people feel comfortable getting in touch.' },
  tracking: { why: 'Without measurement it is hard to know which pages or adverts bring enquiries.', change: 'We would recommend privacy-friendly analytics set up with the right consent.', benefit: 'This would help you decide where your time and money are best spent.' },
};

function signature(config: MessageConfig, brand: 'LINKARO' | 'Tidyrow'): string[] {
  return ['', 'Kind regards,', config.senderName, brand];
}

/** client_communication_locale = en-GB: subject, text i CTA są zawsze po angielsku (trafiają do klienta). `title`/`reason` to opis wewnętrzny dla Oskara (UI po polsku). */
function draft(kind: MessageKind, title: string, reason: string, subject: string, lines: string[], used: Array<[string, string | null | undefined]>, cta: MessageDraft['cta'] = null): MessageDraft {
  const text = lines.join('\n');
  return {
    kind, title, reason, subject, text, cta,
    data_used: used.filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '').map(([field, value]) => ({ field, value })),
    status: 'DRAFT', edited: false, source_hash: hash(`${subject}\n${text}`), decided_by: null, decided_at: null, delivery: 'not_sent',
  };
}

export function buildMessages(record: Company360, ba: BeforeAfter | null, config: MessageConfig, route: Route = contactRoute(record)): MessageDraft[] {
  const out: MessageDraft[] = [];
  // Własna firma: brak komunikacji sprzedażowej do samych siebie.
  if (isOwnWebsite(record.contact.website)) return out;
  const name = record.name.trading ?? record.name.legal;
  const where = townOf(record.contact.location);
  // Tylko powitanie i temat; source_hash liczony z wersji kanonicznej, więc decyzje i szkice nie tracą ważności.
  const friendly = greetingName(name);
  const present = (message: MessageDraft): MessageDraft => ({
    ...message,
    subject: message.subject.split(name).join(friendly),
    // Nazwa z rejestru pisana wielkimi literami wyglądałaby w liście jak krzyk; wizytówka LINKARO pokazuje nazwę rejestrową bez zmian.
    text: message.kind === 'claim_profile' ? message.text.replace(`Hello ${name} team,`, () => `Hello ${friendly} team,`) : message.text.split(name).join(friendly),
  });
  const site = host(record.contact.website);
  const pkg = packageOf(record);
  const service = serviceOf(record);

  const noSite = !record.contact.website && (record.presence === 'FACEBOOK ONLY' || record.flags.includes('WEBSITE_NOT_FOUND') || record.lead?.reasons.some((r) => r === 'NO_WEBSITE' || r === 'WEBSITE_NOT_FOUND'));

  // 1. Claim profile – tylko gdy firma faktycznie jest w LINKARO.
  // Firma bez strony ma jeden pierwszy kontakt: od Tidyrow. Claim to osobny, niezależny cel LINKARO.
  if (record.ids.linkaro_company_ids.length > 0 && !noSite) {
    const listed = [`- Business name: ${record.name.legal}`, ...(record.category ? [`- Category: ${record.category}`] : []), ...(where ? [`- Location: ${where}`] : []), ...(site ? [`- Website: ${site}`] : [])];
    out.push(draft('claim_profile', 'Claim Profile', 'Firma jest w LINKARO; właściciel może sprawdzić i uzupełnić profil (bezpłatnie).',
      `Is this your business, ${name}?`,
      [
        `Hello ${name} team,`,
        '',
        `We found your business while building LINKARO, our UK business directory, and created a basic profile from public information:`,
        '',
        ...listed,
        '',
        'Is this your business? If it is, you can claim the profile free of charge and check the details, correct anything that is out of date, and add your services, website, social media and contact details.',
        '',
        'If you would rather not be listed, just reply and we will take care of it.',
        ...signature(config, 'LINKARO'),
      ],
      [['company name', record.name.legal], ['category', record.category], ['location', where], ['website', site]],
      // Link osobny dla każdej firmy: publiczna strona Claim LINKARO (/claim?c=<id firmy>).
      { label: 'Claim your business profile', url: config.claimUrl ? `${config.claimUrl}?c=${encodeURIComponent(record.ids.linkaro_company_ids[0]!)}` : null }));
  }

  // 2. Pierwszy kontakt (firma ze stroną) – tylko z prawdziwego audytu. Buduje zainteresowanie: bez ceny, pakietu i pełnego raportu.
  const before = ba?.before ?? null;
  if (record.contact.website && before && before.score !== null) {
    // Klientowi tylko potwierdzone findings (pewny dowód); „do sprawdzenia” zostają wewnętrzne.
    const confirmed = before.findings.filter((finding) => finding.confidence === 'confirmed' && finding.severity !== 'low');
    const note = firstContact({ name, site: site!, where, category: record.category, findings: before.findings });
    // Firma ze stroną bez działającego e-maila (brak albo zwrot): krótka wersja na Messengera, wysyłana ręcznie.
    if (route === 'FACEBOOK_MANUAL') {
      out.push({ ...draft('website_review', 'Wiadomość na Facebooka (wysyłasz ręcznie)', `Brak działającego e-maila; firma ma profil na Facebooku. Audyt z ${day(before.date)}.`, `Your website ${site}`,
        [`Hi ${name} team,`, '', `We are Tidyrow, a small UK business that helps local firms with their websites. We looked at ${site} and noticed a few things that may be worth your time.`, '',
          'Would you like us to send you a short review in plain English?', '', 'If you would rather we did not write again, just reply and tell us.', '', 'Kind regards,', 'Oskar, Tidyrow'],
        [['company name', name], ['website', site], ['audit date', day(before.date)], ['facebook', 'page found']]), channel: 'facebook_manual' });
    } else out.push(draft('website_review', 'Pierwszy kontakt', `Zaciekawić, nie sprzedawać. Audyt Tidyrow z ${day(before.date)}.`, note.subject,
      [...note.lines, ...signature(config, 'Tidyrow')],
      [['company name', name], ['website', site], ['location', where], ['category', record.category], ['audit date', day(before.date)], ['findings used', String(note.used.length)]]));

    // 2b. Email z audytem – dopiero, gdy klient o niego poprosi. Każdy problem: co, dlaczego, co poprawić, po co. Nadal bez ceny.
    const full = confirmed.slice(0, 6);
    out.push(draft('audit_report', 'Email z audytem', 'Klient chce zobaczyć audyt. Wyjaśnienie dla właściciela firmy, bez ceny.', `Your website review for ${site}`,
      [
        `Hello ${name} team,`,
        '',
        `Thank you for your interest. Here is what we found when we reviewed ${site} on ${day(before.date)}, explained in plain English.`,
        ...full.flatMap((finding, index) => {
          const story = AREA_STORY[finding.area] ?? AREA_STORY.landing!;
          return ['', `${index + 1}. What we found`, `- ${finding.text}`, `Why it matters: ${story.why}`, `What could be improved: ${story.change}`, `Expected benefit: ${story.benefit}`];
        }),
        ...clientSafeLines({ score: before.score, pagespeed: before.pagespeed, findings: before.findings }),
        '',
        'These are observations from the public pages, not a promise of particular results.',
        '',
        'Would you like us to prepare a no-obligation proposal showing how we would address these issues?',
        '',
        'If you would rather we did not write again, just reply and tell us.',
        ...signature(config, 'Tidyrow'),
      ],
      [['company name', name], ['website', site], ['audit date', day(before.date)], ['findings used', String(full.length)]]));
  }

  // 3. Pierwszy kontakt (brak strony): bez audytu i bez ceny.
  if (noSite && route === 'FACEBOOK_MANUAL') {
    const type = businessType(record.category, name);
    const lines = [
      `Hi ${name} team,`,
      '',
      `We are Tidyrow, a small UK business that helps local firms with their websites. We came across your Facebook page${where ? ` while looking at local businesses in ${where}` : ''}, but could not find a website for ${name}.`,
      '',
      `A website of your own would give ${AUDIENCE[type]} one place to ${NEW_SITE_USE[type]} and get in touch, and your Facebook page could point them to it.`,
      '',
      'Would you like to hear a bit more?',
      '',
      'If you would rather we did not write again, just reply and tell us.',
      '',
      'Kind regards,',
      'Oskar, Tidyrow',
    ];
    out.push({ ...draft('website_build', 'Wiadomość na Facebooka (wysyłasz ręcznie)', 'Brak strony i e-maila; firma ma profil na Facebooku.', `A website for ${name}`, lines,
      [['company name', name], ['category', record.category], ['location', where], ['facebook', 'page found']]), channel: 'facebook_manual' });
  } else if (noSite && route !== 'NONE') {
    const facebook = record.contact.facebook ? 'We came across your Facebook page' : 'We came across your business';
    const lines = [
      `Hello ${name} team,`,
      '',
      'We are Tidyrow, a small UK business that helps local firms with their websites.',
      '',
      `${facebook}${where ? ` while looking at ${record.category ? `${record.category.toLowerCase()} businesses` : 'local businesses'} in ${where}` : ''}, but could not find a website for ${name}.`,
      '',
      `A simple, well-built site gives ${AUDIENCE[businessType(record.category, name)]} who search for you somewhere to ${NEW_SITE_USE[businessType(record.category, name)]}, see where you are and get in touch.`,
      '',
      'Do you already have a website for the business? If not, have you ever considered having one? If you already have one we missed, we would be glad to know.',
      '',
      'If you would rather we did not write again, just reply and tell us.',
      ...signature(config, 'Tidyrow'),
    ];
    out.push(draft('website_build', 'Pierwszy kontakt (brak strony)', 'Nie znaleziono strony tej firmy.', `A website for ${name}`, lines,
      [['company name', name], ['category', record.category], ['location', where], ['facebook', record.contact.facebook ? 'page found' : null]]));
  }

  // 4a. Propozycja nowej strony: bez audytu; cena z Pricing Engine (pokazywana dopiero po prośbie klienta – patrz message-store).
  const price = clientPrice(record);
  if (noSite && price?.price_from != null) {
    out.push(draft('proposal', 'Proposal', 'Propozycja nowej strony po rozmowie z klientem. Przed zatwierdzeniem uzupełnij ustalone potrzeby.', `Proposal: a new website for ${name}`,
      [
        `Hello ${name} team,`,
        '',
        'Thank you for talking with us. Here is what we recommend.',
        '',
        'What we recommend: a new website.',
        'Why: people who search for your business need one clear place to see your services and get in touch.',
        '',
        'Included:',
        ...NEW_SITE_ITEMS.slice(0, 4).map((item) => `- ${item.deliverable}`),
        '',
        'Not included unless agreed in writing: domain and hosting fees, paid advertising and ongoing content writing.',
        'Optional or future: an online booking link.',
        '',
        `Price: from ${gbp(price.price_from)} for up to ${PUBLIC_PRICING.website.pages} pages; each extra language is +${gbp(PUBLIC_PRICING.website.extraLanguage)}. Anything beyond this is quoted to the agreed scope, and you get a fixed quote before we start.`,
        'Payment: 30% deposit on signing and 70% on completion of the agreed scope.',
        `Timetable: typically ${PUBLIC_PRICING.website.delivery}, agreed with you before work starts.`,
        '',
        'Would you like to go ahead?',
        ...signature(config, 'Tidyrow'),
      ],
      [['company name', name], ['package', price.name], ['price from', gbp(price.price_from)]]));
  }

  // 4. Proposal – szkic oferty z audytu (BEFORE + EXPECTED, bez prognozy wyniku).
  if (ba?.proposal) {
    const [subjectLine, ...rest] = ba.proposal.text.split('\n');
    out.push(draft('proposal', 'Proposal', 'Zakres i cena z Pricing Engine Tidyrow; oczekiwane poprawy to tylko szacunki.',
      (subjectLine ?? '').replace(/^Subject:\s*/, ''), rest.filter((line) => !line.startsWith('[DRAFT')).slice(1),
      [['company name', name], ['website', site], ['package', ba.expected?.package], ['price from', gbp(ba.expected?.price_from_gbp ?? null)]]));
  }

  // 5. Before/After – wyłącznie dwa zmierzone audyty.
  if (ba?.comparison && ba.before && ba.after && ba.work) {
    const c = ba.comparison;
    const lines = [
      `Hello ${name} team,`,
      '',
      `We have re-checked ${site} with the same Tidyrow audit we used before the work. Here is what was measured:`,
      '',
      `What we changed: ${ba.work.summary}`,
      ...ba.work.changes.map((change) => `- ${change.element}`),
      '',
      'What improved:',
      `- Score: ${ba.before.score} → ${ba.after.score} (${c.score_delta !== null && c.score_delta >= 0 ? '+' : ''}${c.score_delta ?? '–'} points), grade ${c.grade.before ?? '–'} → ${c.grade.after ?? '–'}`,
      ...(c.pagespeed.comparable ? [`- Mobile PageSpeed: ${c.pagespeed.before} → ${c.pagespeed.after}`] : []),
      ...(c.lcp.before && c.lcp.after ? [`- LCP: ${c.lcp.before} → ${c.lcp.after}`] : []),
      `- Issues fixed: ${c.resolved.length}`,
      ...c.resolved.slice(0, 5).map((finding) => `  · ${finding.text}`),
      // Uczciwe przypisanie: tylko różnice wynikające z zadeklarowanych zmian nazywamy efektem prac.
      ...(c.attribution.declared.length
        ? ['', c.attribution.related_area_deltas.length
          ? `Score changes linked to our changes: ${c.attribution.related_area_deltas.map((area) => `${area.label} ${area.delta > 0 ? '+' : ''}${area.delta}`).join(', ')}.`
          : c.attribution.declared.some((change) => change.facts.some((fact) => fact.observed))
            ? 'Our changes are visible in the audit, but this audit does not score them, so the score change is not attributed to them.'
            : 'This audit could not detect our changes, so no score change is attributed to them.']
        : []),
      ...(c.attribution.unrelated_area_deltas.length
        ? [`Other differences not directly caused by our changes (e.g. normal speed-test variation): ${c.attribution.unrelated_area_deltas.map((area) => `${area.label} ${area.delta > 0 ? '+' : ''}${area.delta}`).join(', ')}.`]
        : []),
      '',
      c.remaining.length ? `What remains (${c.remaining.length}):` : 'Nothing from the original list is still open.',
      ...c.remaining.slice(0, 5).map((finding) => `- ${finding.text}`),
      '',
      `Audit dates: ${day(ba.before.date)} (before) and ${day(ba.after.date)} (after).`,
      ...signature(config, 'Tidyrow'),
    ];
    out.push(draft('before_after', 'Before/After Report', `Prace oznaczone jako wykonane przez ${ba.work.decided_by} (${day(ba.work.completed_at)}); po nich zmierzony ponowny audyt.`, `${site}: measured results after the work`, lines,
      [['company name', name], ['website', site], ['before audit', `#${ba.before.audit_id} · ${ba.before.score}`], ['after audit', `#${ba.after.audit_id} · ${ba.after.score}`]]));
  }
  return out.map(present);
}

const esc = (value: string) => value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));

/** HTML wiadomości z tekstu szkicu (także po edycji): style inline (klienci poczty), jedno CTA, wszystkie wartości escapowane. */
export function renderEmailHtml(message: Pick<MessageDraft, 'subject' | 'text' | 'cta' | 'kind'>): string {
  // Marka Tidyrow ma jeden wspólny układ; poniżej zostaje wyłącznie LINKARO.
  if (message.kind !== 'claim_profile') return renderTidyrowEmail(message);
  const blocks: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) blocks.push(`<ul style="margin:0 0 18px;padding:0 0 0 18px;color:#24384d">${list.map((item) => `<li style="margin:0 0 6px">${esc(item)}</li>`).join('')}</ul>`);
    list = [];
  };
  let para: string[] = [];
  const flushPara = () => {
    if (para.length) blocks.push(`<p style="margin:0 0 16px">${para.map(esc).join('<br>')}</p>`);
    para = [];
  };
  for (const line of message.text.split('\n')) {
    if (/^\s*[-·]\s+/.test(line)) { flushPara(); list.push(line.replace(/^\s*[-·]\s+/, '')); continue; }
    flush();
    if (line.trim()) para.push(line); else flushPara();
  }
  flushPara();
  flush();
  const cta = message.cta
    ? `<p style="margin:26px 0 8px"><a href="${esc(message.cta.url ?? '#')}" style="display:inline-block;background:#0f2a44;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:10px;font-weight:600">${esc(message.cta.label)}</a></p>${message.cta.url ? '' : '<p style="margin:0;color:#a87a00;font-size:12px">[Claim link not configured – set LINKARO_CLAIM_URL before approval]</p>'}`
    : '';
  const brand = 'LINKARO';
  return `<!doctype html><html lang="${CLIENT_COMMUNICATION_LOCALE}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(message.subject)}</title></head>
<body style="margin:0;padding:0;background:#f5f3ee">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f3ee"><tr><td align="center" style="padding:32px 14px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#fffdf9;border:1px solid #e3ded3;border-radius:16px">
<tr><td style="padding:28px 30px 8px;font:700 13px/1 'Segoe UI',Arial,sans-serif;letter-spacing:.08em;text-transform:uppercase;color:#4a5d73">${brand}</td></tr>
<tr><td style="padding:14px 30px 30px;font:15px/1.6 'Segoe UI',Arial,sans-serif;color:#0f2a44">${blocks.join('')}${cta}</td></tr>
</table>
<p style="margin:16px 0 0;font:12px/1.5 'Segoe UI',Arial,sans-serif;color:#6b7a8c">DRAFT – requires human approval – not sent</p>
</td></tr></table></body></html>`;
}
