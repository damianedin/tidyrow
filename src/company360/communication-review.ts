import { emailStyle, renderTidyrowEmail } from './email-layout.js';
/**
 * COMMUNICATION QUALITY REVIEW – automatyczna kontrola tekstu, który mógłby trafić do klienta (en-GB), zanim Oskar go zobaczy.
 * Czysta funkcja: deterministyczne reguły, bez AI, bez zapisu, bez wysyłki. Wynik NIGDY nie zatwierdza wiadomości:
 * READY_FOR_DAMIAN_REVIEW oznacza tylko „można pokazać do decyzji”, a NEEDS_REVISION blokuje zatwierdzenie po stronie serwera.
 */

export type CheckId = 'facts' | 'pricing' | 'consistency' | 'language' | 'claims' | 'personalisation' | 'cold_mail' | 'email_style' | 'email_render';
export type CheckStatus = 'PASS' | 'WARN' | 'FAIL';
export type Verdict = 'READY_FOR_DAMIAN_REVIEW' | 'NEEDS_REVISION';
export type Approach = 'CONSULTATIVE' | 'DIRECT_BUSINESS' | 'AUDIT_LED';

export interface ReviewFacts {
  kind: 'claim_profile' | 'website_review' | 'website_build' | 'audit_report' | 'proposal' | 'before_after' | 'reply' | 'project';
  company_names: string[];
  website_host: string | null;
  audit: { score: number | null; pagespeed: number | null } | null;
  /** Teksty findings z pewnym dowodem (mogą trafić do klienta jako fakt). */
  confirmed_findings: string[];
  /** Teksty findings „do sprawdzenia” / nieznane – nigdy jako fakt dla klienta. */
  unconfirmed_findings: string[];
  /** Linie, które generator może dodać jako wyjaśnienie (CLIENT_SAFE_EXPLANATION). */
  explanation_lines: string[];
  /** Aktualna cena: z Pricing Engine po kompletnym audycie (final) albo wstępna (bez audytu). */
  price: { package_name: string | null; price_from: number | null; final: boolean } | null;
  /** Cena wstępna sprzed audytu (Lead Intelligence) – po kompletnym audycie nie może trafić do klienta. */
  pre_audit_price: number | null;
}

export interface ReviewCheck { id: CheckId; label: string; status: CheckStatus; detail: string; problems: string[] }
export interface CommunicationReview {
  verdict: Verdict;
  checks: ReviewCheck[];
  cold_mail_risk: 'LOW' | 'MEDIUM' | 'HIGH';
  /** Poprawiona wersja (tylko gdy oryginał wymaga poprawek i poprawka przechodzi review). Nigdy nie jest zapisywana automatycznie. */
  revised: { subject: string; text: string; changes: string[] } | null;
  /** Review nie zatwierdza i nie wysyła: decyzja zawsze należy do człowieka. */
  approves: false;
}

const LABELS: Record<CheckId, string> = {
  facts: 'Fakty', pricing: 'Cena', consistency: 'Spójność', language: 'British English', claims: 'Unsupported claims', personalisation: 'Personalizacja', cold_mail: 'Cold-mail risk', email_style: 'Email appearance', email_render: 'Email renderer',
};
/** Błędy, które klient zobaczyłby w gotowym mailu: puste wartości, niewypełnione pola, podwójny podpis. */
function renderProblems(subject: string, text: string, kind: ReviewFacts['kind']): string[] {
  const problems: string[] = [];
  if (kind !== 'claim_profile') {
    const html = renderTidyrowEmail({ kind, subject, text }, 'cid');
    if ((html.match(/Kind regards/g) ?? []).length !== 1 || !html.includes('mailto:hello@tidyrow.co.uk') || !html.includes('https://www.tidyrow.co.uk/')) problems.push('Niekompletna stopka Tidyrow');
  }
  if (/\b(null|undefined|NaN)\b|\{\{|\[object /.test(text)) problems.push('W treści jest pusta lub niewypełniona wartość');
  if ((text.match(/Kind regards/g) ?? []).length > 1) problems.push('Podwójna sygnatura');
  return problems;
}

const PACKAGE_NAMES = ['Rescue', 'Rebuild', 'Growth', 'Optimise', 'Protect'];
/** Cena pojawia się dopiero w propozycji, o którą klient poprosił. */
export const NO_PRICE_KINDS: ReadonlySet<string> = new Set(['website_review', 'website_build', 'audit_report', 'reply']);
const FAKE_SITE_CLAIM = /\b(audit(ed)?|PageSpeed|\d{1,3}\/100|(reviewed|checked|analysed|looked at) (your|the) (current |existing )?(web)?site|(issues?|problems?) (on|with|in) your (web)?site|your (current |existing )?website (has|is|does|loads))\b/i;
/** Stwierdzenie „nie masz strony” jako fakt. Pytamy, nie orzekamy: system nie wie, czy firma nie ma strony. */
const ABSOLUTE_NO_SITE = /\b(you (do not|don't|doesn't|have no|haven't got|lack) (have )?(a |any )?(website|web ?site|online presence)|without (a|any) (website|web ?site)|you've got no (website|web ?site)|your business has no (website|web ?site))\b/i;
const PRICE_TALK = /£|\bGBP\b|\bquote\b|\bprice[ds]?\b|\bfrom \d/i;
const POLISH_LETTERS = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;
const POLISH_WORDS = /\b(dzie[nń] dobry|pozdrawiam|pozdrowienia|witam|dzi[eę]kuj[eę]|szanowni|prosz[eę]|oferta|strona internetowa|firma|z powa[zż]aniem)\b/i;
const US_SPELLINGS: Array<[RegExp, string]> = [
  [/\boptimiz(e|es|ed|ing|ation)\b/gi, 'optimis$1'], [/\banalyz(e|es|ed|ing)\b/gi, 'analys$1'], [/\borganiz(e|es|ed|ing|ation)\b/gi, 'organis$1'],
  [/\bcustomiz(e|es|ed|ing|ation)\b/gi, 'customis$1'], [/\bprioritiz(e|es|ed|ing)\b/gi, 'prioritis$1'], [/\bcolor(s|ed|ful)?\b/gi, 'colour$1'],
  [/\bbehavior(s)?\b/gi, 'behaviour$1'], [/\bfavorite(s)?\b/gi, 'favourite$1'], [/\bcenter(s|ed)?\b/gi, 'centre$1'], [/\benrollment\b/gi, 'enrolment'],
];
/** Twierdzenia, których nie możemy zagwarantować (tylko formy twierdzące; „no guarantee” jest dozwolone). */
const CLAIMS: RegExp[] = [
  /\bwe (can )?guarantee\b/i, /\bguaranteed (results?|rankings?|leads|sales|traffic|increase|growth|customers)\b/i, /\b(100%|fully) guaranteed\b/i,
  /\b(first|top) (page|spot|position|result)s? (of|on|in) google\b/i, /\b(number one|#1|no\. ?1) (on|in) google\b/i, /\brank(ed)? (first|#1|number one)\b/i,
  /\bwill (rank|appear first|get you more|increase your|double|triple|boost your|bring you more)\b/i,
  /\b(more|double|triple|boost|increase(d)?) (your )?(sales|leads|revenue|customers|bookings|profits?)\b/i,
  /\bwill (reach|score|achieve|get) (a )?(score of )?\d{2,3}(\/100)?\b/i, /\bmoney[- ]back\b/i,
];
const SPAM: RegExp[] = [
  /\bact now\b/i, /\blimited[- ]time\b/i, /\burgent(ly)?\b/i, /\bhurry\b/i, /\bdon'?t miss\b/i, /\blast chance\b/i, /\b(exclusive|special) offer\b/i,
  /\bsale\b/i, /\bdiscount(s|ed)?\b/i, /\d+\s?% off\b/i, /\bclick here\b/i, /\bbuy now\b/i, /\bonly \d+ (spots|places) left\b/i, /\bexpires? (today|soon)\b/i, /!!/,
];
const ACRONYMS = new Set(['LCP', 'SEO', 'CTA', 'GBP', 'UK', 'LINKARO', 'HTML', 'URL', 'CLS', 'TBT', 'GDPR', 'VAT', 'SSL', 'HTTPS', 'FAQ', 'PDF']);
const PLACEHOLDER = /\[[^\]]*\]|\{[^}]*\}|\bundefined\b|\bNaN\b|\bnull\b|\bTODO\b|\bTBD\b|TO BE (AGREED|COMPLETED)/;

const amounts = (text: string) => [...text.matchAll(/£\s?(\d{1,3}(?:,\d{3})+|\d+)/g)].map((match) => Number(match[1]!.replace(/,/g, '')));
const bullets = (text: string) => text.split('\n').map((line) => line.trim()).filter((line) => /^[-·]\s+/.test(line)).map((line) => line.replace(/^[-·]\s+/, ''));
const gbp = (value: number) => `£${value.toLocaleString('en-GB')}`;
const check = (id: CheckId, problems: string[], okDetail: string, status?: CheckStatus): ReviewCheck =>
  ({ id, label: LABELS[id], status: status ?? (problems.length ? 'FAIL' : 'PASS'), detail: problems.length ? problems[0]! : okDetail, problems });

function evaluate(subject: string, text: string, facts: ReviewFacts): { checks: ReviewCheck[]; risk: CommunicationReview['cold_mail_risk'] } {
  const all = `${subject}\n${text}`;
  // Nazwa firmy (np. „Caravans For Sale”, „REVIVE BEAUTY”) nie jest sygnałem presji ani krzyku: usuwamy ją przed kontrolą tonu i twierdzeń.
  const scrubbed = facts.company_names.reduce((acc, name) => (name ? acc.split(name).join(' ') : acc), all);
  const auditKind = (facts.kind === 'website_review' || facts.kind === 'audit_report' || facts.kind === 'proposal') && facts.website_host !== null;

  // FAKTY: żadnego findingu „do sprawdzenia” jako faktu; w szkicach z audytu każda pozycja listy ma pokrycie w audycie.
  const factProblems: string[] = [];
  for (const finding of facts.unconfirmed_findings) if (finding && all.includes(finding)) factProblems.push(`Finding „do sprawdzenia” podany jako fakt: „${finding.slice(0, 80)}”`);
  if (auditKind) {
    const known = new Set([...facts.confirmed_findings, ...facts.explanation_lines]);
    for (const line of bullets(text)) {
      if (known.has(line) || /\(currently \d+\/100\)$/.test(line)) continue;
      if (!facts.unconfirmed_findings.includes(line)) factProblems.push(`Twierdzenie bez pokrycia w aktualnym audycie: „${line.slice(0, 80)}”`);
    }
    const scored = /scored (\d{1,3})\/100/.exec(text);
    if (scored && facts.audit?.score != null && Number(scored[1]) !== Math.round(facts.audit.score)) factProblems.push(`Wynik w tekście (${scored[1]}/100) różni się od aktualnego audytu (${Math.round(facts.audit.score)}/100)`);
    const speed = /PageSpeed of (\d{1,3})\/100/.exec(text);
    if (speed && facts.audit?.pagespeed != null && Number(speed[1]) !== Math.round(facts.audit.pagespeed)) factProblems.push(`PageSpeed w tekście (${speed[1]}) różni się od audytu (${Math.round(facts.audit.pagespeed)})`);
  }

  // Firma bez strony: nie wolno twierdzić, że audytowaliśmy stronę, której nie ma.
  if (!facts.website_host && (facts.kind === 'website_build' || facts.kind === 'proposal')) {
    const invented = FAKE_SITE_CLAIM.exec(scrubbed);
    if (invented) factProblems.push(`Firma nie ma strony, a tekst mówi o jej audycie lub problemach („${invented[0]}”)`);
    const absolute = ABSOLUTE_NO_SITE.exec(scrubbed);
    if (absolute) factProblems.push(`Twierdzenie absolutne o braku strony („${absolute[0]}”): zapytaj zamiast stwierdzać`);
  }

  // CENA: tylko aktualna cena z Pricing Engine; po kompletnym audycie nigdy wstępna cena sprzed audytu.
  const priceProblems: string[] = [];
  const quoted = amounts(all);
  const current = facts.price?.price_from ?? null;
  for (const value of quoted) {
    if (facts.price?.final && facts.pre_audit_price !== null && value === facts.pre_audit_price && value !== current) priceProblems.push(`Stara cena sprzed audytu ${gbp(value)} – aktualna cena z Pricing Engine to ${current !== null ? gbp(current) : 'brak'}`);
    else if (current === null) priceProblems.push(`Cena ${gbp(value)} bez aktualnej wyceny Pricing Engine`);
    else if (value !== current) priceProblems.push(`Cena ${gbp(value)} różni się od aktualnej wyceny (${gbp(current)})`);
  }
  const named = PACKAGE_NAMES.filter((name) => new RegExp(`\\b${name}\\b`).test(all));
  const expectedName = facts.price?.package_name?.replace(/^Tidyrow\s+/i, '') ?? null;
  for (const name of named) if (expectedName && name.toLowerCase() !== expectedName.toLowerCase()) priceProblems.push(`Pakiet ${name} różni się od rekomendacji (${expectedName})`);
  if (named.length && !expectedName) priceProblems.push('Pakiet w tekście bez aktualnej rekomendacji Pricing Engine');
  if (NO_PRICE_KINDS.has(facts.kind)) {
    priceProblems.length = 0;
    const found = PRICE_TALK.exec(scrubbed)?.[0] ?? named[0];
    if (found) priceProblems.push(`Cena lub pakiet w wiadomości przed prośbą o propozycję („${found}”)`);
  }

  // SPÓJNOŚĆ: szybki PageSpeed obok problemu z telefonem musi być wyjaśniony, a nie podany jako sprzeczne fakty.
  const consistencyProblems: string[] = [];
  const fast = facts.audit?.pagespeed != null && facts.audit.pagespeed >= 90 && /PageSpeed/i.test(text);
  if (fast && /viewport|on a phone|mobile[- ]friendly|mobile layout|phone screen/i.test(bullets(text).join('\n')) && !/does not check whether the layout adapts|PageSpeed score measures/i.test(text)) {
    consistencyProblems.push('Dobry PageSpeed i problem z wyświetlaniem na telefonie bez wyjaśnienia (wyglądają na sprzeczne)');
  }

  // JĘZYK: wyłącznie naturalny British English.
  const languageProblems: string[] = [];
  const allowedLetters = facts.company_names.join(' ');
  const polish = [...all].filter((ch) => POLISH_LETTERS.test(ch) && !allowedLetters.includes(ch));
  if (polish.length) languageProblems.push(`Polskie znaki w tekście dla klienta (${[...new Set(polish)].join(' ')})`);
  const word = POLISH_WORDS.exec(all);
  if (word) languageProblems.push(`Polskie słowo w tekście dla klienta: „${word[0]}”`);
  for (const [pattern] of US_SPELLINGS) { const match = all.match(pattern); if (match) languageProblems.push(`Pisownia amerykańska: „${match[0]}” (en-GB)`); }

  // TWIERDZENIA: bez gwarancji wyniku, rankingów, sprzedaży, leadów ani wyniku audytu.
  const claimProblems = CLAIMS.flatMap((pattern) => { const match = pattern.exec(scrubbed); return match ? [`Niepoparte twierdzenie: „${match[0]}”`] : []; });

  // PERSONALIZACJA: prawdziwa firma i strona, bez placeholderów.
  const personalProblems: string[] = [];
  if (!facts.company_names.some((name) => name && all.toLowerCase().includes(name.toLowerCase()))) personalProblems.push('Brak nazwy firmy w wiadomości');
  if ((auditKind || facts.kind === 'before_after') && facts.website_host && !all.includes(facts.website_host)) personalProblems.push(`Brak adresu strony (${facts.website_host})`);
  const placeholder = PLACEHOLDER.exec(all);
  if (placeholder) personalProblems.push(`Niewypełnione pole lub znacznik wewnętrzny: „${placeholder[0].slice(0, 40)}”`);

  // COLD MAIL: presja, sztuczna pilność, przesada w linkach/CTA i wykrzyknikach.
  const spam = SPAM.flatMap((pattern) => { const match = pattern.exec(scrubbed); return match ? [`Język kampanii/presji: „${match[0]}”`] : []; });
  const style = emailStyle(scrubbed, facts.company_names.reduce((acc, name) => (name ? acc.split(name).join('Company') : acc), text));
  const signals: string[] = [];
  const exclamations = (scrubbed.match(/!/g) ?? []).length;
  if (exclamations > 1) signals.push(`${exclamations} wykrzykniki`);
  const links = (all.match(/https?:\/\//g) ?? []).length;
  if (links > 1) signals.push(`${links} linki w treści (maks. 1)`);
  const shouting = (scrubbed.match(/\b[A-Z]{4,}\b/g) ?? []).filter((token) => !ACRONYMS.has(token));
  if (shouting.length) signals.push(`WIELKIE LITERY: ${[...new Set(shouting)].slice(0, 3).join(', ')}`);
  const words = text.split(/\s+/).filter(Boolean).length;
  // Email z audytem jest z założenia dłuższy (klient o niego poprosił).
  if (words > (facts.kind === 'audit_report' || facts.kind === 'project' ? 750 : 260)) signals.push(`długa wiadomość (${words} słów)`);
  const risk = spam.length || signals.length >= 2 ? 'HIGH' : signals.length ? 'MEDIUM' : 'LOW';
  const coldProblems = [...spam, ...signals.map((signal) => `Sygnał masowego maila: ${signal}`)];

  return {
    risk,
    checks: [
      check('facts', factProblems, auditKind ? 'Każde twierdzenie ma pokrycie w aktualnym audycie' : 'Bez twierdzeń z audytu'),
      check('pricing', priceProblems, current !== null && quoted.length ? `${gbp(current)} z ${facts.price?.final ? 'Pricing Engine (kompletny audyt)' : 'wyceny wstępnej'}` : 'Brak ceny w tekście'),
      check('consistency', consistencyProblems, 'Brak sprzeczności'),
      check('language', languageProblems, 'en-GB'),
      check('claims', claimProblems, 'Bez gwarancji wyniku'),
      check('personalisation', personalProblems, 'Prawdziwa firma i strona'),
      check('cold_mail', coldProblems, 'LOW', risk === 'HIGH' ? 'FAIL' : risk === 'MEDIUM' ? 'WARN' : 'PASS'),
      // Wiadomość Tidyrow ma brzmieć jak list, nie jak reklama: MARKETING-LIKE blokuje CONTENT_READY.
      check('email_render', renderProblems(subject, text, facts.kind), 'PASS'),
      check('email_style', facts.kind !== 'claim_profile' && style === 'MARKETING-LIKE' ? ['MARKETING_LIKE: usuń hasła promocyjne, wykrzykniki i nadmiar linków'] : [], style === 'MARKETING-LIKE' ? 'MARKETING_LIKE' : 'PERSONAL_PROFESSIONAL'),
    ],
  };
}

/** Deterministyczne poprawki tego, co system umie poprawić sam (cena, pisownia, presja, twierdzenia, findings bez dowodu). */
function revise(subject: string, text: string, facts: ReviewFacts): { subject: string; text: string; changes: string[] } {
  const changes: string[] = [];
  const fix = (value: string) => {
    let out = value;
    const current = NO_PRICE_KINDS.has(facts.kind) ? null : facts.price?.price_from ?? null;
    if (current !== null) {
      out = out.replace(/£\s?(\d{1,3}(?:,\d{3})+|\d+)/g, (match, digits: string) => {
        const amount = Number(digits.replace(/,/g, ''));
        if (amount === current) return match;
        changes.push(`cena ${gbp(amount)} → ${gbp(current)} (Pricing Engine)`);
        return gbp(current);
      });
    }
    for (const [pattern, replacement] of US_SPELLINGS) out = out.replace(pattern, (match, ...groups) => { const next = match.replace(pattern, replacement); changes.push(`pisownia „${match}” → „${next}”`); void groups; return next; });
    out = out.replace(/!+/g, () => { changes.push('wykrzyknik → kropka'); return '.'; });
    out = out.replace(/\b[A-Z]{4,}\b/g, (word) => {
      if (ACRONYMS.has(word) || facts.company_names.some((name) => name.includes(word))) return word;
      changes.push(`wielkie litery „${word}”`);
      return word.charAt(0) + word.slice(1).toLowerCase();
    });
    let links = 0;
    out = out.replace(/https?:\/\/\S+/g, (link) => { if (++links === 1) return link; changes.push('usunięto dodatkowy link'); return ''; });
    return out;
  };
  const lines = fix(text).split('\n').filter((line) => {
    const plain = line.trim().replace(/^[-·]\s+/, '');
    if (facts.unconfirmed_findings.includes(plain)) { changes.push(`usunięto finding „do sprawdzenia”: „${plain.slice(0, 60)}”`); return false; }
    return true;
  }).map((line) => {
    // Zdania z presją lub niepopartym twierdzeniem usuwamy w całości (nie przeredagowujemy ich treści).
    const sentences = line.split(/(?<=[.?])\s+/);
    const kept = sentences.filter((sentence) => {
      const bad = [...CLAIMS, ...SPAM, ...(NO_PRICE_KINDS.has(facts.kind) ? [PRICE_TALK] : [])].some((pattern) => pattern.test(sentence));
      if (bad) changes.push(`usunięto zdanie: „${sentence.trim().slice(0, 60)}”`);
      return !bad;
    });
    return kept.join(' ');
  });
  return { subject: fix(subject), text: lines.join('\n').replace(/\n{3,}/g, '\n\n'), changes: [...new Set(changes)] };
}

/**
 * Review tekstu, który faktycznie trafiłby do klienta (także po edycji). `regenerated` = świeży szkic z aktualnych danych –
 * gdy poprawka edytowanej wersji nie wystarcza, proponujemy wersję wygenerowaną ponownie (jeśli przechodzi review).
 */
export function reviewCommunication(subject: string, text: string, facts: ReviewFacts, regenerated?: { subject: string; text: string }): CommunicationReview {
  const { checks, risk } = evaluate(subject, text, facts);
  const failing = checks.some((item) => item.status === 'FAIL');
  let revised: CommunicationReview['revised'] = null;
  // Ostrzeżenie o ryzyku cold mail też uruchamia poprawkę: gotowa treść musi mieć ryzyko LOW.
  if (failing || risk !== 'LOW') {
    const candidates = [revise(subject, text, facts)];
    if (regenerated && (regenerated.subject !== subject || regenerated.text !== text)) {
      candidates.push({ ...regenerated, changes: ['wygenerowano ponownie z aktualnych danych (audyt i Pricing Engine)'] }, { ...revise(regenerated.subject, regenerated.text, facts), changes: ['wygenerowano ponownie z aktualnych danych', ...revise(regenerated.subject, regenerated.text, facts).changes] });
    }
    revised = candidates.find((candidate) => evaluate(candidate.subject, candidate.text, facts).checks.every((item) => item.status === 'PASS')) ?? null;
  }
  return { verdict: failing ? 'NEEDS_REVISION' : 'READY_FOR_DAMIAN_REVIEW', checks, cold_mail_risk: risk, revised, approves: false };
}

export interface ContentDecision { subject: string; text: string; review: CommunicationReview; passed: boolean; passes: 1 | 2 }
const clean = (review: CommunicationReview) => review.verdict === 'READY_FOR_DAMIAN_REVIEW' && review.cold_mail_risk === 'LOW';

/**
 * Najwyżej DWA przeglądy: pierwszy, a gdy nie przechodzi – automatyczna poprawka i drugi. Potem wyjątek dla człowieka.
 * `rewrite: false` (decyzja już zapisana): tekstu nie ruszamy, poprawka jest tylko propozycją w `review.revised`.
 */
export function decideContent(subject: string, text: string, facts: ReviewFacts, regenerated: { subject: string; text: string } | undefined, rewrite: boolean): ContentDecision {
  const first = reviewCommunication(subject, text, facts, regenerated);
  if (clean(first) || !rewrite) return { subject, text, review: first, passed: clean(first), passes: 1 };
  const attempt = first.revised ?? regenerated ?? { subject, text };
  const second = reviewCommunication(attempt.subject, attempt.text, facts, regenerated);
  return { subject: attempt.subject, text: attempt.text, review: second, passed: clean(second), passes: 2 };
}

/**
 * Rekomendowane podejście (A/B/C) – tylko klasyfikacja, bez generowania trzech wariantów.
 * Claim i firma bez strony → CONSULTATIVE; sygnał wysokiej intencji (np. post „szukam strony”) → DIRECT_BUSINESS; firma znaleziona przez audyt → AUDIT_LED (spokojnie).
 */
export function recommendedApproach(kind: ReviewFacts['kind'], highIntent: boolean): { approach: Approach; label: string; why: string } {
  if (kind === 'claim_profile') return { approach: 'CONSULTATIVE', label: 'A · Consultative / soft', why: 'Profil Claim: zaproszenie do sprawdzenia danych, bez sprzedaży.' };
  if (highIntent) return { approach: 'DIRECT_BUSINESS', label: 'B · Direct / business', why: 'Firma sama zgłosiła potrzebę (sygnał wysokiej intencji): konkretnie i rzeczowo.' };
  if (kind === 'website_build') return { approach: 'CONSULTATIVE', label: 'A · Consultative / soft', why: 'Brak strony i brak audytu: doradczo, bez wytykania problemów.' };
  return { approach: 'AUDIT_LED', label: 'C · Audit-led (spokojnie)', why: 'Firma znaleziona przez audyt: fakty z audytu, spokojny ton, bez presji.' };
}

/**
 * Review publicznej odpowiedzi na post (marka TIDYROW, typ INTENT RESPONSE): te same reguły języka, twierdzeń i presji.
 * Zamiast nazwy firmy (autora nie zapisujemy) sprawdzamy, czy odpowiedź dotyczy wykrytej potrzeby (ostrzeżenie).
 */
export function reviewIntentReply(text: string, need: RegExp | null): { verdict: 'PASS' | 'NEEDS_REVISION'; problems: string[]; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];
  if ([...text].some((ch) => POLISH_LETTERS.test(ch)) || POLISH_WORDS.test(text)) problems.push('Polski tekst w odpowiedzi (ma być en-GB)');
  for (const [pattern] of US_SPELLINGS) { const match = text.match(pattern); if (match) problems.push(`Pisownia amerykańska: „${match[0]}”`); }
  for (const pattern of CLAIMS) { const match = pattern.exec(text); if (match) problems.push(`Niepoparte twierdzenie: „${match[0]}”`); }
  for (const pattern of SPAM) { const match = pattern.exec(text); if (match) problems.push(`Język kampanii/presji: „${match[0]}”`); }
  const placeholder = PLACEHOLDER.exec(text);
  if (placeholder) problems.push(`Niewypełnione pole: „${placeholder[0].slice(0, 40)}”`);
  if (/£\s?\d/.test(text)) problems.push('Cena bez wyceny');
  if ((text.match(/https?:\/\//g) ?? []).length > 1) problems.push('Więcej niż jeden link');
  if ((text.match(/!/g) ?? []).length > 1) problems.push('Wykrzykniki');
  if (text.split(/\s+/).filter(Boolean).length > 80) problems.push('Za długa odpowiedź (maks. 80 słów)');
  if (!/tidyrow/i.test(text)) warnings.push('Odpowiedź nie mówi, że to Tidyrow');
  if (need && !need.test(text)) warnings.push('Odpowiedź nie nawiązuje wprost do potrzeby z posta');
  return { verdict: problems.length ? 'NEEDS_REVISION' : 'PASS', problems, warnings };
}
