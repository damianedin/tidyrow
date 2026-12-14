/** Sekcje brytyjskiej klasyfikacji SIC 2007. LINKARO zwraca tylko kody SIC; do filtra „branża” potrzebna jest sekcja. */
export const SIC_SECTIONS: Readonly<Record<string, string>> = {
  A: 'Agriculture, forestry & fishing',
  B: 'Mining & quarrying',
  C: 'Manufacturing',
  D: 'Energy supply',
  E: 'Water & waste',
  F: 'Construction',
  G: 'Wholesale & retail trade',
  H: 'Transport & storage',
  I: 'Accommodation & food',
  J: 'Information & communication',
  K: 'Finance & insurance',
  L: 'Real estate',
  M: 'Professional, scientific & technical',
  N: 'Administrative & support services',
  O: 'Public administration',
  P: 'Education',
  Q: 'Health & social work',
  R: 'Arts, entertainment & recreation',
  S: 'Other service activities',
  T: 'Households as employers',
  U: 'Extraterritorial organisations',
};

/** Górne granice działów (dwie pierwsze cyfry kodu) dla kolejnych sekcji. */
const DIVISION_UPPER: ReadonlyArray<readonly [number, string]> = [
  [3, 'A'], [9, 'B'], [33, 'C'], [35, 'D'], [39, 'E'], [43, 'F'], [47, 'G'], [53, 'H'], [56, 'I'], [63, 'J'], [66, 'K'],
  [68, 'L'], [75, 'M'], [82, 'N'], [84, 'O'], [85, 'P'], [88, 'Q'], [93, 'R'], [96, 'S'], [98, 'T'], [99, 'U'],
];

/** Sekcja SIC (litera) dla pierwszego rozpoznanego kodu; null, gdy brak poprawnego kodu. */
export function sicSection(codes: readonly string[]): string | null {
  for (const code of codes) {
    const division = Number.parseInt(code.trim().slice(0, 2), 10);
    if (!Number.isInteger(division) || division < 1) continue;
    const match = DIVISION_UPPER.find(([upper]) => division <= upper);
    if (match) return match[1];
  }
  return null;
}
