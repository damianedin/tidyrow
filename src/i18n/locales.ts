/**
 * Dwie oddzielne warstwy językowe – nie mieszać.
 *  - INTERNAL_UI_LOCALE: interfejs wewnętrzny dla Oskara (Company 360, Audit Desk, statusy, komunikaty) – polski.
 *    Etykiety tłumaczy UI (web/*.js); identyfikatory w bazie i API (READY_FOR_HUMAN_REVIEW, WEBSITE_NOT_FOUND…) pozostają bez zmian.
 *  - CLIENT_COMMUNICATION_LOCALE: wszystko, co może trafić do firmy lub klienta (e-maile, Claim, propozycje, raporty przed/po,
 *    odpowiedzi social, przyszły outreach) – wyłącznie angielski (en-GB). Klient nigdy nie dostaje wersji polskiej.
 */
export const INTERNAL_UI_LOCALE = 'pl' as const;
export const CLIENT_COMMUNICATION_LOCALE = 'en-GB' as const;

const POLISH_LETTERS = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/g;

/**
 * Bramka warstwy klienta: tekst wpisany przez człowieka do pola, które trafia do klienta, nie może wprowadzać polskich liter.
 * Litery obecne już w danych źródłowych (np. w nazwie firmy) są dozwolone, więc nazwy własne nie blokują edycji.
 */
export function introducesPolish(text: string, ...allowedSources: Array<string | null | undefined>): boolean {
  const allowed = new Set(allowedSources.join(' ').match(POLISH_LETTERS) ?? []);
  return (text.match(POLISH_LETTERS) ?? []).some((letter) => !allowed.has(letter));
}

export const NOT_ENGLISH_MESSAGE = 'Ten tekst trafia do klienta: komunikacja z klientem jest wyłącznie po angielsku (en-GB). Usuń polskie znaki i napisz po angielsku.';
