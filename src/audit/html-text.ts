/**
 * Odpowiedniki funkcji PHP używanych w auditSignals (audyt.php): strip_tags, html_entity_decode, str_word_count.
 * Cel: te same fakty z tego samego HTML po obu stronach. Różnice względem PHP są opisane przy każdej funkcji,
 * a zgodność sprawdza tools/php-parity.
 */

/** Nazwy encji HTML 4.01 dla U+00A0..U+00FF, w kolejności kodów. */
const LATIN1_NAMES =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'.split(
    ' ',
  );

/** Encje spoza Latin-1 z tablicy HTML 4.01. `&apos;` celowo brak: nie należy do HTML 4.01, więc PHP go nie dekoduje. */
const OTHER_ENTITIES: Record<string, number> = {
  quot: 0x22,
  amp: 0x26,
  lt: 0x3c,
  gt: 0x3e,
  OElig: 0x152,
  oelig: 0x153,
  Scaron: 0x160,
  scaron: 0x161,
  Yuml: 0x178,
  circ: 0x2c6,
  tilde: 0x2dc,
  ensp: 0x2002,
  emsp: 0x2003,
  thinsp: 0x2009,
  zwnj: 0x200c,
  zwj: 0x200d,
  lrm: 0x200e,
  rlm: 0x200f,
  ndash: 0x2013,
  mdash: 0x2014,
  lsquo: 0x2018,
  rsquo: 0x2019,
  sbquo: 0x201a,
  ldquo: 0x201c,
  rdquo: 0x201d,
  bdquo: 0x201e,
  dagger: 0x2020,
  Dagger: 0x2021,
  bull: 0x2022,
  hellip: 0x2026,
  permil: 0x2030,
  prime: 0x2032,
  Prime: 0x2033,
  lsaquo: 0x2039,
  rsaquo: 0x203a,
  euro: 0x20ac,
  trade: 0x2122,
  larr: 0x2190,
  uarr: 0x2191,
  rarr: 0x2192,
  darr: 0x2193,
  harr: 0x2194,
  // Reszta tablicy HTML 4.01 (PHP dekoduje wszystkie 252 nazwy): litery greckie, symbole, strzałki, matematyka.
  fnof: 402, Alpha: 913, Beta: 914, Gamma: 915, Delta: 916, Epsilon: 917, Zeta: 918, Eta: 919, Theta: 920, Iota: 921, Kappa: 922,
  Lambda: 923, Mu: 924, Nu: 925, Xi: 926, Omicron: 927, Pi: 928, Rho: 929, Sigma: 931, Tau: 932, Upsilon: 933, Phi: 934, Chi: 935,
  Psi: 936, Omega: 937, alpha: 945, beta: 946, gamma: 947, delta: 948, epsilon: 949, zeta: 950, eta: 951, theta: 952, iota: 953,
  kappa: 954, lambda: 955, mu: 956, nu: 957, xi: 958, omicron: 959, pi: 960, rho: 961, sigmaf: 962, sigma: 963, tau: 964,
  upsilon: 965, phi: 966, chi: 967, psi: 968, omega: 969, thetasym: 977, upsih: 978, piv: 982,
  oline: 8254, frasl: 8260, weierp: 8472, image: 8465, real: 8476, alefsym: 8501, crarr: 8629, lArr: 8656, uArr: 8657, rArr: 8658,
  dArr: 8659, hArr: 8660, forall: 8704, part: 8706, exist: 8707, empty: 8709, nabla: 8711, isin: 8712, notin: 8713, ni: 8715,
  prod: 8719, sum: 8721, minus: 8722, lowast: 8727, radic: 8730, prop: 8733, infin: 8734, ang: 8736, and: 8743, or: 8744, cap: 8745,
  cup: 8746, int: 8747, there4: 8756, sim: 8764, cong: 8773, asymp: 8776, ne: 8800, equiv: 8801, le: 8804, ge: 8805, sub: 8834,
  sup: 8835, nsub: 8836, sube: 8838, supe: 8839, oplus: 8853, otimes: 8855, perp: 8869, sdot: 8901, lceil: 8968, rceil: 8969,
  lfloor: 8970, rfloor: 8971, lang: 9001, rang: 9002, loz: 9674, spades: 9824, clubs: 9827, hearts: 9829, diams: 9830,
};

const NAMED = new Map<string, number>(Object.entries(OTHER_ENTITIES));
LATIN1_NAMES.forEach((name, index) => NAMED.set(name, 0xa0 + index));

/** Zgodne z `unicode_cp_is_allowed` dla HTML 4.01 w PHP: nie dekodujemy znaków sterujących ani C1. */
function isAllowedCodePoint(cp: number): boolean {
  if (cp === 0x09 || cp === 0x0a || cp === 0x0d) return true;
  if (cp >= 0x20 && cp <= 0x7e) return true;
  if (cp >= 0xa0 && cp <= 0xd7ff) return true;
  if (cp >= 0xe000 && cp <= 0x10ffff) return cp !== 0xfffe && cp !== 0xffff;
  return false;
}

/** html_entity_decode($s, ENT_QUOTES, 'UTF-8') dla HTML 4.01 (pełna tablica nazw). Nieznane encje zostają bez zmian. */
export function decodeEntities(input: string): string {
  return input.replace(/&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|([A-Za-z][A-Za-z0-9]*));/g, (whole, dec?: string, hex?: string, name?: string) => {
    if (name !== undefined) {
      const cp = NAMED.get(name);
      return cp === undefined ? whole : String.fromCodePoint(cp);
    }
    const cp = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex ?? '', 16);
    return Number.isFinite(cp) && isAllowedCodePoint(cp) ? String.fromCodePoint(cp) : whole;
  });
}

function isWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v';
}

/**
 * Uproszczone strip_tags: usuwa komentarze i znaczniki (z cudzysłowami w atrybutach), a „<” przed spacją traktuje jak tekst.
 * Niedomknięty znacznik na końcu odcina resztę tekstu (jak w PHP).
 */
export function stripTags(input: string): string {
  let out = '';
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch !== '<') {
      out += ch;
      i += 1;
      continue;
    }
    const next = input[i + 1];
    if (next === undefined || isWhitespace(next)) {
      out += ch;
      i += 1;
      continue;
    }
    if (input.startsWith('<!--', i)) {
      const end = input.indexOf('-->', i + 4);
      if (end < 0) return out;
      i = end + 3;
      continue;
    }
    let quote: string | null = null;
    let j = i + 1;
    for (; j < input.length; j += 1) {
      const c = input[j];
      if (quote !== null) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === '>') {
        break;
      }
    }
    if (j >= input.length) return out;
    i = j + 1;
  }
  return out;
}

/**
 * str_word_count($s) w lokalizacji „C”: słowem jest ciąg liter ASCII, apostrofów i myślników.
 * Znaki spoza ASCII, cyfry i spacje rozdzielają słowa. Początkowy apostrof/myślnik i końcowy myślnik są pomijane.
 */
export function phpWordCount(input: string): number {
  let start = 0;
  let end = input.length;
  if (end === 0) return 0;
  if (input[start] === "'" || input[start] === '-') start += 1;
  if (end > start && input[end - 1] === '-') end -= 1;
  let count = 0;
  let p = start;
  while (p < end) {
    const s = p;
    while (p < end && /[A-Za-z'-]/.test(input[p] as string)) p += 1;
    if (p > s) count += 1;
    else p += 1;
  }
  return count;
}

/** Zwija białe znaki ASCII (preg_replace('~\s+~', ' ') bez flagi u; nie rusza U+00A0 i innych znaków Unicode). */
export function collapseAsciiWhitespace(input: string): string {
  return input.replace(/[ \t\n\v\f\r]+/g, ' ');
}
