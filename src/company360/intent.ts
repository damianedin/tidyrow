import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { currentCapacity } from './capacity.js';
import { reviewIntentReply } from './communication-review.js';

/**
 * Social Intent: post/pytanie, w którym ktoś SZUKA usługi (strona, SEO, rezerwacje…) → HIGH INTENT LEAD → sugerowana odpowiedź → HUMAN APPROVAL.
 * Źródło sygnałów: WYŁĄCZNIE ręczne dodanie przez człowieka (wklejony tekst, opcjonalny URL posta, etykieta źródła, miejscowość).
 * Brak scrapingu i wywołań API sieci społecznościowych; brak publikowania. RESPONSE_APPROVED = treść zaakceptowana, nie opublikowana.
 * Minimalizacja danych: poza tekstem i adresem tylko to, co człowiek sam wpisze jako publiczne (firma, strona, autor) – pola opcjonalne.
 */

export const INTENT_SCORER_VERSION = 3;
export const INTENT_SOURCES = ['manual', 'facebook_group', 'reddit', 'nextdoor', 'x', 'instagram', 'other'] as const;
export type IntentSource = (typeof INTENT_SOURCES)[number];
export type IntentLevel = 'HIGH' | 'MEDIUM' | 'LOW';

export const INTENT_AREAS = ['NEW_WEBSITE', 'WEBSITE_REDESIGN', 'WEBSITE_FIX', 'WEB_DEVELOPMENT', 'ECOMMERCE', 'BOOKING_SYSTEM', 'DATABASE', 'CRM',
  'BUSINESS_SYSTEM', 'AUTOMATION', 'INTEGRATION', 'SEO_VISIBILITY', 'OTHER_RELEVANT_DIGITAL_PROJECT'] as const;
export type IntentArea = (typeof INTENT_AREAS)[number];

interface Service { id: IntentArea; label: string; re: RegExp; need: RegExp; opener: string; question: string }

/** Obszar, którego dotyczy wpis (pierwszy pasujący = najbardziej szczegółowy). `opener` i `question` budują odpowiedź. */
const SERVICES: readonly Service[] = [
  { id: 'BOOKING_SYSTEM', label: 'booking system', re: /\b(booking (system|page|software|site)|online bookings?|(take|manage) (bookings|appointments)|appointment system)\b|rezerwacj/i, need: /book|appointment/i,
    opener: 'we can look at online booking with you', question: 'What do your customers need to book, and how do they do it now?' },
  { id: 'ECOMMERCE', label: 'online shop', re: /\b(e-?commerce|online (shop|store)|sell(ing)? (things |products |our \w+ )?online|shopify|woocommerce)\b|sklep\p{L}* (internetow|online)/iu, need: /shop|sell/i,
    opener: 'we can help you work out the best way to sell online', question: 'What would you like to sell, and roughly how many products?' },
  { id: 'INTEGRATION', label: 'system integration', re: /\b(integrat(e|es|ing|ion)|sync(ing|hronise)?|connect (our|my|two) \w+)\b|integracj/i, need: /connect|system/i,
    opener: 'we can look at getting your systems connected', question: 'Which systems need to share information?' },
  { id: 'CRM', label: 'CRM', re: /\bcrm\b|\bkeep(ing)? track of (my |our )?(customers|clients|leads)\b|(obsług|śledzen)\p{L}* klient/iu, need: /crm|customer/i,
    opener: 'we can help you keep track of your customers in one place', question: 'How are you managing them at the moment?' },
  { id: 'DATABASE', label: 'database', re: /\b(database|data base|spreadsheets? (mess|chaos|system)|organise (my|our) (data|records))\b|\bbaz(a|ę|y) (danych|klient)/i, need: /database|records|data/i,
    opener: 'we can help you set up a database that suits how you work', question: 'What information do you need to store, and where is it kept today?' },
  { id: 'AUTOMATION', label: 'automation', re: /\b(automat(e|es|ion|ing)|workflow)\b|automatyz|zautomatyz/i, need: /automat|admin|task/i,
    opener: 'we can look at taking some of that repetitive admin off your plate', question: 'Which task takes up the most time?' },
  { id: 'BUSINESS_SYSTEM', label: 'business system', re: /\b(business|internal|management|stock|job[- ]tracking|ordering|quoting|invoicing) (system|software|app|tool)\b|system\p{L}* (dla firmy|magazynow|zarządzania)/iu, need: /system/i,
    opener: 'we build small business systems and can talk yours through', question: 'What should the system handle first?' },
  { id: 'SEO_VISIBILITY', label: 'SEO / website visibility', re: /\b(seo|google (ranking|search|listing|business profile)|(show(ing)? up|found|appear) (on|in) google|website visibility)\b|pozycjonowan/i, need: /google|search|seo/i,
    opener: 'we can help people find you on Google', question: 'Which searches would you like to appear for?' },
  { id: 'WEBSITE_REDESIGN', label: 'website redesign', re: /\b(re-?design|revamp|rebuild|refresh|update)\w*\b[^.?!]{0,30}\b(web ?site|site)\b|\b(web ?site|site)\b[^.?!]{0,40}\b(re-?design|revamp|outdated|dated|old[- ]fashioned)\b|(odświeżyć|przebudowa|przebudować) stron/i, need: /site/i,
    opener: 'we can help give your website a fresh start', question: 'What would you most like to change about the current one?' },
  { id: 'WEBSITE_FIX', label: 'website fix', re: /\b(fix|repair|sort out)\w*\b[^.?!]{0,30}\b(web ?site|site)\b|\b(web ?site|site)\b[^.?!]{0,40}\b(broken|slow|down|not working|stopped working|hacked|error)\b|(naprawić|naprawa) stron|stron\p{L}* (nie działa|się zepsuła)/iu, need: /site/i,
    opener: 'we can take a look at what is going wrong with your website', question: 'What happens when it goes wrong, and when did it start?' },
  { id: 'NEW_WEBSITE', label: 'new website', re: /\b(new|a|simple|first) (\w+ )?(web ?site|landing page)\b|\b(web ?site|landing page) (for|built|made|design)\b|\bweb ?design(er)?\b|\b(squarespace|wix)\b|stron(a|ę|y) (internetow|www)|nowej? stron/i, need: /web|site/i,
    opener: 'we can help you put together a website', question: 'What would you like the site to do for you first?' },
  { id: 'WEB_DEVELOPMENT', label: 'web development', re: /\bweb ?(developer|development|dev)\b|\bwordpress\b|\bweb ?site\b|web ?developer|programist\p{L}* (stron|web)|(^|[^\p{L}])stron(a|ę|y|ie)(?!\p{L})/iu, need: /web|site/i,
    opener: 'we can help with the web development side', question: 'What do you need built or changed?' },
  { id: 'OTHER_RELEVANT_DIGITAL_PROJECT', label: 'digital project', re: /\b(app developer|mobile app|software developer|bespoke software|custom software|online portal)\b|aplikacj\p{L}* (mobiln|webow)/iu, need: /software|app|project/i,
    opener: 'we can talk your project through', question: 'What should it do for you?' },
];

/** Autor sam szuka wykonawcy albo prosi o polecenie (nie wystarczy, że temat pada w tekście). */
const REQUEST: readonly RegExp[] = [
  /\b(can|could) (any(one|body)|someone|you) (recommend|suggest|help|build|make|fix)\b/i,
  /\b(any|some) recommendations?\b|\brecommend(ations)? (for|please)\b|\bplease recommend\b|\brecommendations\?/i,
  /\b(looking for|in need of|searching for|after|need(s|ing)?) (to (hire|find) )?(a|an|some(one|body)|help|recommendations)\b|\b(want(s|ing)?|would like|looking) to (hire|find|automate|integrate|build|redesign)\b/i,
  /\b(i|we) (need|want|require)s?\b|\b(i|we)('d| would) like\b|^\s*(need|looking for|wanted)\b|\b(my|our) [\w ]{0,20}needs\b/i,
  /\bdoes any(one|body) (know|build|make|fix|do)\b|\bany(one|body) (recommend|know|suggest|use|able|who (can|does))\b/i,
  /\bwho (do you|would you|can) (use|recommend|help|build|fix)\b|\bneed help\b|\bhelp me (with|build|fix)\b/i,
  /\b(how much|quote for|price for)\b.*\?/i,
  /\b(can|could) (i|we) (get|have) (a|an|some) (quote|recommendation|help)\b/i,
  /(^|[^\p{L}])(potrzebuj[eę]|potrzebujemy|szukam|szukamy|poszukuj[eę]|polecicie|kto (może|zrobi|pomoże|naprawi)|czy (ktoś|ktos) (może|zrobi|zna|poleci)|chc(ę|emy) (zamówić|zlecić))/iu,
];

/** Zaprzeczenie, skarga albo ironia w tym samym zdaniu kasują „prośbę”. */
const VETO: readonly RegExp[] = [
  /\b(don't|dont|do not|doesn't|does not|didn't|did not|won't|will not|no longer|never)\s+(really\s+|actually\s+)?(need|want|looking|hiring)\w*/i,
  /\b(not|no) (looking|need|in need)\b|\bwould(n't| not) recommend\b|\blike (i need )?a hole in the head\b|\bthe last thing (i|we) need\b/i,
  /(^|[^\p{L}])(nie (potrzebuj\p{L}*|szukam\p{L}*|polecam)|odradzam|nigdy więcej)/iu,
];

/** Skarga kasuje sygnał tylko wtedy, gdy w tym samym zdaniu nie ma prośby („poprzedni był fatalny, kogo polecacie?”). */
const COMPLAINT = /\b(ripped (me|us) off|terrible experience|awful experience|waste of money|nightmare|never again)\b/i;
/** Słabe sygnały reklamy: proszący też piszą „DM me” i „send your portfolio”; liczą się tylko bez prośby. */
const WEAK_PROMO = /\b(dm|message|pm|inbox) (me|us)\b|\bportfolio\b|\bdiscount\b/i;

const PROMO: ReadonlyArray<[RegExp, string]> = [
  [/\b(i am|i'm|we are|we're) an? (web ?designer|web ?developer|freelancer|agency|seo (expert|specialist))\b/i, 'self-promotion (provider advertising)'],
  [/\bwe (offer|build|design) (\w+ )?(web ?sites?|web (design|development)|seo|apps?|software|online shops?)\b|\bspecial offer\b|\b\d+% off\b|\bcheck out (my|our)\b|(^|[^\p{L}])(oferuj[eę]|oferujemy|tworzymy strony)/iu, 'advertising / offer'],
  [/\b(hiring|vacancy|job (opening|advert)|we are recruiting|apply now|salary|per hour|looking for (a )?(job|work|role|position|clients))\b|szukam (pracy|zleceń)|zatrudni/i, 'job advert / job seeker'],
];
/** Problem bez prośby o pomoc: warto zerknąć, ale to nie HIGH. */
const PROBLEM = /\b(broken|slow|down|not working|outdated|struggling|mess|chaos|hacked|crashing)\b|\b(thinking (about|of)|considering)\b|\b(which|what) (crm|system|software|website builder|platform)\b|nie działa/i;

export interface IntentClassification { score: number; level: IntentLevel; reasons: string[]; service: { id: IntentArea; label: string } | null; scorer_version: number }

const sentences = (text: string): string[] => text.replace(/[’]/g, "'").split(/(?<=[.!?\n])\s+/).filter((part) => part.trim());

/** HIGH = autor w którymś zdaniu prosi o wykonawcę/pomoc (bez zaprzeczenia i skargi) ORAZ wpis dotyczy naszego obszaru. */
export function classifyIntent(text: string): IntentClassification {
  const parts = sentences(text);
  const whole = parts.join(' ');
  const service = SERVICES.find((item) => item.re.test(whole)) ?? null;
  const vetoed = parts.some((part) => VETO.some((re) => re.test(part)));
  const request = parts.some((part) => !VETO.some((re) => re.test(part)) && REQUEST.some((re) => re.test(part)));
  const promo = PROMO.filter(([re]) => re.test(whole)).map(([, reason]) => reason);
  if (!request && WEAK_PROMO.test(whole)) promo.push('advertising / offer');
  const problem = PROBLEM.test(whole);
  const reasons: string[] = [];
  if (request) reasons.push('the author is asking for help or a provider');
  if (service) reasons.push(`about ${service.label}`);
  if (problem) reasons.push('describes a problem or is weighing options');
  if (vetoed) reasons.push('negated request or complaint');
  reasons.push(...promo);
  const level: IntentLevel = promo.length ? 'LOW' : request && service ? 'HIGH' : service && problem && !vetoed ? 'MEDIUM' : 'LOW';
  const score = level === 'HIGH' ? (/\b(asap|urgent(ly)?|this week|as soon as possible)\b|pilnie/i.test(whole) ? 90 : 80) : level === 'MEDIUM' ? 45 : 0;
  return { score, level, reasons, service: service ? { id: service.id, label: service.label } : null, scorer_version: INTENT_SCORER_VERSION };
}

const BUSINESS = /\b(salon|barbershop|restaurant|caf[eé]|takeaway|garage|clinic|studio|gym|bakery|charity|nursery|hotel|cleaning (business|company)|building (business|company)|small business)(?![\p{L}])/iu;
const PLATFORM = /\b(wix|wordpress|squarespace|shopify|woocommerce|excel)\b/i;
const PLATFORM_NAME: Record<string, string> = { wix: 'Wix', wordpress: 'WordPress', squarespace: 'Squarespace', shopify: 'Shopify', woocommerce: 'WooCommerce', excel: 'Excel' };

/** Krótka odpowiedź en-GB złożona z tego, co autor sam napisał (branża, platforma, objaw, pilność). Bez ceny i obietnic; do akceptacji człowieka. */
export function suggestResponse(classification: IntentClassification, senderName: string, text = ''): string | null {
  if (classification.level === 'LOW') return null;
  const service = SERVICES.find((item) => item.id === classification.service?.id);
  if (!service) return null;
  const hello = !senderName.trim() || /tidyrow/i.test(senderName) ? 'Hi' : `Hi, ${senderName.trim()} here`;
  const business = BUSINESS.exec(text)?.[1]?.toLowerCase();
  const platform = PLATFORM.exec(text)?.[1]?.toLowerCase();
  const symptom = service.id === 'WEBSITE_FIX' ? /\b(slow|broken|down|hacked)\b/i.exec(text)?.[1]?.toLowerCase() : undefined;
  const context = [
    business ? `for your ${business}` : '',
    platform ? (platform === 'excel' ? '(including moving on from Excel)' : `(we can talk through ${PLATFORM_NAME[platform]} too)`) : '',
  ].filter(Boolean).join(' ');
  const sorry = symptom ? `sorry to hear the site is ${symptom}. ` : '';
  const urgent = /\b(asap|urgent(ly)?|this week|as soon as possible)\b|pilnie/i.test(text) ? ' I can see it is time-sensitive.' : '';
  return `${hello} – ${sorry}Tidyrow here: ${service.opener}${context ? ` ${context}` : ''}. ${service.question}${urgent} Happy to take a look, with no obligation.`;
}

export const LEVEL_LABEL: Record<IntentLevel, string> = { HIGH: 'HIGH_INTENT', MEDIUM: 'POSSIBLE_INTENT', LOW: 'NOT_RELEVANT' };

export type ActionMode = 'MANUAL' | 'ONE_TAP_API' | 'AUTO_API';
export interface SourceCapability {
  id: string; label: string; status: string; note: string;
  read_available: boolean; write_available: boolean; official_api: string; permissions: string; app_review_required: string; action_mode: ActionMode;
}
const manual = (id: string, label: string, status: string, note: string, official_api: string, permissions = 'brak', app_review_required = 'nie dotyczy'): SourceCapability =>
  ({ id, label, status, note, read_available: false, write_available: false, official_api, permissions, app_review_required, action_mode: 'MANUAL' });

/** Co wolno dla każdego źródła. Żadne nie jest dziś odpytywane ani obsługiwane przez API zapisu: wszystkie MANUAL. */
export const SOCIAL_SOURCES: readonly SourceCapability[] = [
  manual('manual', 'Manual entry', 'READY', 'Paste a post you found; classified locally.', 'nie dotyczy'),
  manual('facebook_group', 'Facebook groups', 'BLOCKED', 'Meta removed the Groups API (2024). No scraping.', 'brak (Groups API wycofane)'),
  manual('facebook_page', 'Own Facebook Page comments', 'BLOCKED', 'Possible only with verified Page permissions.', 'Graph API (Page)', 'niezweryfikowane: pages_read_user_content, pages_manage_engagement', 'do sprawdzenia'),
  manual('instagram', 'Instagram', 'BLOCKED', 'Meta API needs permissions and App Review; own account only.', 'Graph API (own account)', 'brak', 'tak'),
  manual('reddit', 'Reddit', 'READY FOR CREDENTIALS', 'Official API needs an app key; not connected.', 'Reddit Data API'),
  manual('nextdoor', 'Nextdoor', 'BLOCKED', 'No public API for posts.', 'brak'),
  manual('x', 'X', 'READY FOR CREDENTIALS', 'Paid API; needs cost approval.', 'X API (płatne)'),
  manual('other', 'Other', 'READY', 'Manual only.', 'brak'),
];
export const capabilityFor = (source: string): SourceCapability => SOCIAL_SOURCES.find((item) => item.id === source) ?? SOCIAL_SOURCES[0]!;

export const responseHash = (text: string): string => createHash('sha256').update(text).digest('hex');

/** Stabilne ID posta z Facebooka (bez pobierania czegokolwiek). Linki /share/ są nieprzezroczyste: zostają adresem. */
export function stableFacebookId(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (!/(^|\.)facebook\.com$/i.test(parsed.hostname)) return null;
    return /\/(?:posts|permalink)\/(?:[^/]*\/)?(pfbid\w+|\d{5,})/.exec(parsed.pathname)?.[1]
      ?? parsed.searchParams.get('story_fbid') ?? parsed.searchParams.get('multi_permalinks') ?? null;
  } catch { return null; }
}

/** Ten sam post = ten sam klucz: adres bez śmieci śledzących, a bez adresu odcisk treści. */
export function dedupeKey(url: string | null | undefined, text: string): string {
  if (url) {
    const post = stableFacebookId(url);
    if (post) return `fbpost:${post}`;
    try {
      const parsed = new URL(url);
      for (const name of [...parsed.searchParams.keys()]) if (/^(utm_.*|fbclid|mibextid|rdid|share_url|ref|__cft__.*|__tn__)$/i.test(name)) parsed.searchParams.delete(name);
      parsed.searchParams.sort();
      return `url:${parsed.hostname.replace(/^(www|m)\./, '').toLowerCase()}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`;
    } catch { /* niepoprawny adres: porównujemy treść */ }
  }
  return `text:${responseHash(text.toLowerCase().replace(/\s+/g, ' ').trim())}`;
}

export type Approval = 'REQUIRED' | 'APPROVED' | 'APPROVAL_STALE' | 'REJECTED' | 'DEFERRED';
export type ResponseStatus = 'MANUAL_ACTION_REQUIRED' | 'MANUAL_CHECK_REQUIRED' | 'WAITING_FOR_RESPONSE' | 'RESPONSE_RECEIVED';

export interface IntentSignal {
  id: number; source: IntentSource; url: string | null; text: string; location: string | null; observed_at: string;
  intent_score: number; intent_level: IntentLevel; reasons: string[]; service_needed: string | null; company_key: string | null;
  suggested_response: string | null; status: 'NEW' | 'RESPONSE_APPROVED' | 'DISMISSED'; decided_by: string | null; decided_at: string | null;
  created_by: string; created_at: string; scorer_version: number; notify_status: string | null;
  intent_label: string; need: string | null; source_url: string | null; area: IntentArea | null; business_name: string | null; business_url: string | null; author_public: string | null; capacity_hold: boolean; content_hash: string | null; approval: Approval;
  review: { verdict: 'PASS' | 'NEEDS_REVISION'; problems: string[]; warnings: string[] } | null;
  action_mode: ActionMode; response_status: ResponseStatus | null; posted: boolean; active_conversation: boolean;
  posting: 'not_posted' | 'posted_manually' | 'posted_api';
}

interface Row { id: number; reasons: string; [key: string]: unknown }

function toSignal(db: DatabaseSync, raw: Row): IntentSignal {
  const row = raw as unknown as IntentSignal & { reasons: string };
  const log = db.prepare('SELECT action, content_hash FROM intent_decisions WHERE signal_id = ? ORDER BY id').all(row.id) as unknown as Array<{ action: string; content_hash: string | null }>;
  const text = row.suggested_response;
  const hash = text ? responseHash(text) : null;
  const last = [...log].reverse().find((item) => ['APPROVED', 'REJECTED', 'DEFERRED'].includes(item.action));
  const approval: Approval = last?.action === 'REJECTED' ? 'REJECTED' : last?.action === 'DEFERRED' ? 'DEFERRED'
    : last?.action === 'APPROVED' ? (last.content_hash === hash ? 'APPROVED' : 'APPROVAL_STALE') : 'REQUIRED';
  const has = (action: string) => log.some((item) => item.action === action);
  const posted = has('POSTED_MANUALLY') || has('SENT_API');
  const service = SERVICES.find((item) => item.id === row.service_needed) ?? null;
  const capacity = currentCapacity(db);
  const mode = capabilityFor(row.source).action_mode;
  const talking = row.company_key
    ? Boolean(db.prepare(`SELECT 1 FROM intent_signals WHERE company_key = ? AND id <> ? AND status <> 'DISMISSED' LIMIT 1`).get(row.company_key, row.id)) : false;
  return {
    ...row, reasons: JSON.parse(raw.reasons) as string[], intent_label: LEVEL_LABEL[row.intent_level], need: service?.label ?? null,
    content_hash: hash, approval, review: text ? reviewIntentReply(text, service?.need ?? null) : null, action_mode: mode,
    response_status: has('RESPONSE_RECEIVED') ? 'RESPONSE_RECEIVED' : has('SENT_API') ? 'WAITING_FOR_RESPONSE' : posted ? 'MANUAL_CHECK_REQUIRED'
      : approval === 'APPROVED' && mode === 'MANUAL' ? 'MANUAL_ACTION_REQUIRED' : null,
    posted, active_conversation: talking, capacity_hold: !posted && (capacity === 'CLOSED' || (capacity === 'LIMITED' && row.intent_level !== 'HIGH')), posting: has('SENT_API') ? 'posted_api' : posted ? 'posted_manually' : 'not_posted',
  };
}

export function getIntentSignal(db: DatabaseSync, id: number): IntentSignal | null {
  const row = db.prepare('SELECT * FROM intent_signals WHERE id = ?').get(id) as unknown as Row | undefined;
  return row ? toSignal(db, row) : null;
}

export interface NewIntentSignal { source: IntentSource; url?: string | null; text: string; location?: string | null; observed_at?: string | null; company_key?: string | null; created_by: string; source_url?: string | null; business_name?: string | null; business_url?: string | null; author_public?: string | null }

/** Ten sam post (adres albo identyczna treść) nie tworzy drugiego leada. */
export function addIntentSignal(db: DatabaseSync, input: NewIntentSignal, senderName: string, nowIso: string): IntentSignal & { duplicate: boolean } {
  const key = dedupeKey(input.url, input.text);
  const existing = db.prepare('SELECT * FROM intent_signals WHERE dedupe_key = ? OR (text = ? AND (url IS NULL OR ? IS NULL)) LIMIT 1').get(key, input.text, input.url ?? null) as unknown as Row | undefined;
  if (existing) return { ...toSignal(db, existing), duplicate: true };
  const c = classifyIntent(input.text);
  const row = db.prepare(`INSERT INTO intent_signals (source, url, text, location, observed_at, intent_score, intent_level, reasons, service_needed, company_key, suggested_response, created_by, created_at, scorer_version, dedupe_key, source_url, area, business_name, business_url, author_public)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`).get(
    input.source, input.url ?? null, input.text, input.location ?? null, input.observed_at ?? nowIso, c.score, c.level, JSON.stringify(c.reasons),
    c.service?.id ?? null, input.company_key ?? null, suggestResponse(c, senderName, input.text), input.created_by, nowIso, c.scorer_version, key,
    input.source_url ?? null, c.service?.id ?? null, input.business_name ?? null, input.business_url ?? null, input.author_public ?? null,
  ) as unknown as Row;
  return { ...toSignal(db, row), duplicate: false };
}

export function listIntentSignals(db: DatabaseSync): { items: IntentSignal[]; totals: Record<IntentLevel | 'NEW', number>; posting: 'not_posted' } {
  const items = (db.prepare(`SELECT * FROM intent_signals ORDER BY CASE intent_level WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END, created_at DESC LIMIT 500`).all() as unknown as Row[]).map((row) => toSignal(db, row));
  const totals = { HIGH: 0, MEDIUM: 0, LOW: 0, NEW: 0 };
  for (const item of items) { totals[item.intent_level] += 1; if (item.status === 'NEW') totals.NEW += 1; }
  return { items, totals, posting: 'not_posted' };
}

export class IntentDecisionError extends Error {
  constructor(readonly code: 'NOT_FOUND' | 'ALREADY_DECIDED' | 'NO_RESPONSE' | 'REVIEW' | 'STALE' | 'NOT_APPROVED' | 'NO_API_WRITE' | 'CAPACITY', message: string) { super(message); }
}

export type IntentAction = 'approve' | 'reject' | 'defer' | 'edit' | 'posted_manually' | 'response_received';

const record = (db: DatabaseSync, id: number, action: string, hash: string | null, response: string | null, by: string, at: string, externalId: string | null = null) =>
  db.prepare('INSERT INTO intent_decisions (signal_id, action, content_hash, response, external_id, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, action, hash, response, externalId, by, at);

function setText(db: DatabaseSync, signal: IntentSignal, text: string, by: string, at: string): void {
  if (text === signal.suggested_response) return;
  db.prepare(`UPDATE intent_signals SET suggested_response = ?, status = 'NEW', decided_by = NULL, decided_at = NULL WHERE id = ?`).run(text, signal.id);
  record(db, signal.id, 'EDITED', responseHash(text), text, by, at);
}

/**
 * Decyzja człowieka. Zgoda dotyczy odcisku konkretnej treści (edycja = APPROVAL_STALE) i niczego nie publikuje;
 * „opublikowane” ustawia wyłącznie jawne kliknięcie POSTED MANUALLY.
 */
export function decideIntent(db: DatabaseSync, id: number, input: { action?: IntentAction; approve?: boolean; decided_by: string; response?: string | null; content_hash?: string | null }, nowIso: string): IntentSignal {
  const action: IntentAction = input.action ?? (input.approve ? 'approve' : 'reject');
  const signal = getIntentSignal(db, id);
  if (!signal) throw new IntentDecisionError('NOT_FOUND', 'No such signal');
  const by = input.decided_by;
  const done = (message: string): never => { throw new IntentDecisionError('ALREADY_DECIDED', message); };
  if (signal.approval === 'REJECTED' || signal.status === 'DISMISSED') done('Already rejected: decisions are never overwritten');

  if (action === 'response_received') {
    if (!signal.posted) done('Nie oznaczono jeszcze publikacji');
    record(db, id, 'RESPONSE_RECEIVED', null, null, by, nowIso);
    return getIntentSignal(db, id)!;
  }
  if (signal.posted) done('Already posted: nothing left to decide');
  if (signal.capacity_hold && (action === 'approve' || action === 'posted_manually')) {
    throw new IntentDecisionError('CAPACITY', 'Tidyrow nie przyjmuje teraz nowych projektów: nie zaczynaj działań (sygnał zostaje w bazie)');
  }
  if (action === 'posted_manually') {
    if (signal.approval !== 'APPROVED') throw new IntentDecisionError('NOT_APPROVED', 'Najpierw zatwierdź dokładnie tę treść');
    record(db, id, 'POSTED_MANUALLY', signal.content_hash, signal.suggested_response, by, nowIso);
    return getIntentSignal(db, id)!;
  }

  const text = input.response?.trim() || null;
  if (action === 'edit') {
    if (!text) throw new IntentDecisionError('NO_RESPONSE', 'Write a response first');
    setText(db, signal, text, by, nowIso);
    return getIntentSignal(db, id)!;
  }
  if (signal.approval === 'APPROVED') done('Already RESPONSE_APPROVED: edit the text to change it');
  if (action === 'approve') {
    // Odcisk z ekranu musi pasować: nikt nie zatwierdza treści, której nie widział.
    if (input.content_hash && input.content_hash !== signal.content_hash) throw new IntentDecisionError('STALE', 'Treść zmieniła się od czasu otwarcia karty');
    if (text) setText(db, signal, text, by, nowIso);
    const current = getIntentSignal(db, id)!;
    if (!current.suggested_response) throw new IntentDecisionError('NO_RESPONSE', 'Write a response before approving');
    if (current.review?.verdict !== 'PASS') throw new IntentDecisionError('REVIEW', `Communication Review: ${current.review?.problems.join('; ')}`);
    record(db, id, 'APPROVED', current.content_hash, current.suggested_response, by, nowIso);
    db.prepare(`UPDATE intent_signals SET status = 'RESPONSE_APPROVED', decided_by = ?, decided_at = ? WHERE id = ?`).run(by, nowIso, id);
    return getIntentSignal(db, id)!;
  }
  record(db, id, action === 'defer' ? 'DEFERRED' : 'REJECTED', signal.content_hash, null, by, nowIso);
  if (action === 'reject') db.prepare(`UPDATE intent_signals SET status = 'DISMISSED', decided_by = ?, decided_at = ? WHERE id = ?`).run(by, nowIso, id);
  return getIntentSignal(db, id)!;
}

/**
 * Jedyna droga do akcji przez API: źródło musi mieć potwierdzony zapis, a treść aktualną zgodę człowieka.
 * Dziś żadne źródło nie ma zapisu i żaden wykonawca nie istnieje (używają tego tylko testy).
 */
export async function runApprovedAction(db: DatabaseSync, id: number, capability: SourceCapability, execute: (text: string, url: string | null) => Promise<string>, by: string, nowIso: string): Promise<IntentSignal> {
  const signal = getIntentSignal(db, id);
  if (!signal) throw new IntentDecisionError('NOT_FOUND', 'No such signal');
  if (!capability.write_available || capability.action_mode === 'MANUAL') throw new IntentDecisionError('NO_API_WRITE', 'Źródło nie ma oficjalnego API zapisu: tylko ręcznie');
  if (signal.approval !== 'APPROVED' || !signal.suggested_response) throw new IntentDecisionError('NOT_APPROVED', 'Brak aktualnej zgody na tę treść');
  if (signal.posted) throw new IntentDecisionError('ALREADY_DECIDED', 'Already posted');
  const externalId = await execute(signal.suggested_response, signal.url);
  record(db, id, 'SENT_API', signal.content_hash, signal.suggested_response, by, nowIso, externalId);
  return getIntentSignal(db, id)!;
}
