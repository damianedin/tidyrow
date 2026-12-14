/**
 * CLIENT_SAFE_EXPLANATION – warstwa jakości komunikacji dla klienta (en-GB).
 * Wykrywa pary faktów z audytu, które obok siebie wyglądają na sprzeczne, i dodaje krótkie wyjaśnienie.
 *  - nie zmienia danych ani wyników, nie ukrywa problemów (findings zostają bez zmian),
 *  - nie składa obietnic ani gwarancji,
 *  - deterministyczna (reguły, bez AI); tekst wyłącznie po angielsku.
 */

export interface ClientSafeInput {
  score: number | null;
  pagespeed: number | null;
  findings: Array<{ area: string; severity: string; text: string }>;
}

export interface ClientSafeExplanation {
  /** Identyfikator reguły (do testów i do wewnętrznego podglądu). */
  rule: 'fast_but_no_viewport' | 'fast_but_low_overall' | 'fast_but_slow_server';
  text: string;
}

const has = (input: ClientSafeInput, pattern: RegExp) => input.findings.some((finding) => pattern.test(finding.text));

export function clientSafeExplanations(input: ClientSafeInput): ClientSafeExplanation[] {
  const out: ClientSafeExplanation[] = [];
  const fast = input.pagespeed !== null && input.pagespeed >= 90;
  if (fast && has(input, /^No viewport tag/)) {
    out.push({ rule: 'fast_but_no_viewport', text: 'The PageSpeed score measures how quickly the page loads on a phone. It does not check whether the layout adapts to a phone screen. Your page loads quickly, but without a viewport tag phones are likely to show it as a scaled-down desktop page.' });
  }
  if (fast && has(input, /^Slow server response/)) {
    out.push({ rule: 'fast_but_slow_server', text: 'PageSpeed and server response time are measured separately: the page renders quickly once it arrives, but the server took a while to start sending it in our check.' });
  }
  if (fast && input.score !== null && input.score < 55) {
    out.push({ rule: 'fast_but_low_overall', text: `Speed is a strength of the site. The overall score of ${input.score}/100 is lower because it also covers search visibility, enquiries, trust and tracking, which are listed above.` });
  }
  return out;
}

/** Linie do wstawienia w tekst dla klienta (pusta tablica, gdy nic nie wymaga wyjaśnienia). */
export function clientSafeLines(input: ClientSafeInput): string[] {
  const notes = clientSafeExplanations(input);
  return notes.length ? ['', 'A note on these results:', ...notes.map((note) => `- ${note.text}`)] : [];
}
