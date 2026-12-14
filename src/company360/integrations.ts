/**
 * CENTRUM INTEGRACJI: jedno miejsce prawdy o każdym źródle (Discovery i intencje). Stan opisuje rzeczywistość, nie życzenie:
 * ACTIVE tylko wtedy, gdy funkcja naprawdę działa. Czerwony = wyłącznie błąd systemu; brak konfiguracji to nie błąd.
 * Sekrety: sprawdzamy tylko, czy plik istnieje i nie jest pusty. Wartość trafia wyłącznie do nagłówka testu połączenia.
 */
import { readFileSync, statSync } from 'node:fs';

export type IntegrationState = 'ACTIVE' | 'NOT_CONNECTED' | 'NEEDS_LOGIN' | 'NEEDS_PERMISSIONS' | 'NEEDS_APP_REVIEW' | 'NEEDS_PAID' | 'MANUAL' | 'ERROR';
export type Tone = 'green' | 'yellow' | 'grey' | 'red';

export const STATE_LABEL: Record<IntegrationState, string> = {
  ACTIVE: 'AKTYWNE', NOT_CONNECTED: 'NIEPOŁĄCZONE', NEEDS_LOGIN: 'WYMAGA TWOJEGO LOGOWANIA', NEEDS_PERMISSIONS: 'WYMAGA UPRAWNIEŃ PLATFORMY',
  NEEDS_APP_REVIEW: 'WYMAGA APP REVIEW', NEEDS_PAID: 'WYMAGA PŁATNEGO PLANU', MANUAL: 'RĘCZNIE — BRAK OFICJALNEJ AUTOMATYZACJI', ERROR: 'BŁĄD',
};
const TONE: Record<IntegrationState, Tone> = {
  ACTIVE: 'green', NOT_CONNECTED: 'yellow', NEEDS_LOGIN: 'yellow', NEEDS_PERMISSIONS: 'yellow', NEEDS_APP_REVIEW: 'yellow', NEEDS_PAID: 'yellow', MANUAL: 'grey', ERROR: 'red',
};

export interface Integration {
  id: string;
  label: string;
  group: 'discovery' | 'intent' | 'linkaro_feature';
  state: IntegrationState;
  state_label: string;
  tone: Tone;
  what: string;
  why: string;
  /** Dokładnie jeden następny krok; null = nic nie trzeba robić. */
  next_step: string | null;
  link: { label: string; url: string } | null;
  testable: boolean;
}

export const META_TOKEN_FILE = 'D:/example-secrets/tidyrow_meta_access_token';
export const metaTokenFile = (env: NodeJS.ProcessEnv = process.env): string => env.META_ACCESS_TOKEN_FILE?.trim() || META_TOKEN_FILE;
export function hasSecret(path: string): boolean {
  try { return statSync(path).size > 0; } catch { return false; }
}

export interface ConnectionTest { ok: boolean; detail: string; checked_at: string }

/** Tylko odczyt tożsamości tokenu; niczego nie publikuje. Treść odpowiedzi platformy nie trafia do logów. */
export async function testMeta(path = metaTokenFile(), fetcher: typeof fetch = fetch, now = new Date()): Promise<ConnectionTest> {
  const checked_at = now.toISOString();
  if (!hasSecret(path)) return { ok: false, detail: 'Token Meta nie jest jeszcze zapisany.', checked_at };
  try {
    const response = await fetcher('https://graph.facebook.com/me?fields=id', { headers: { Authorization: `Bearer ${readFileSync(path, 'utf8').trim()}` }, signal: AbortSignal.timeout(15_000) });
    return { ok: response.ok, detail: response.ok ? 'Meta przyjęła token (test tylko do odczytu).' : `Meta odrzuciła token (HTTP ${response.status}).`, checked_at };
  } catch {
    return { ok: false, detail: 'Nie udało się połączyć z Meta.', checked_at };
  }
}

export interface IntegrationInput {
  /** Stany ze źródeł LINKARO (id + state). Brak = LINKARO nie odpowiada. */
  sources: ReadonlyArray<{ id: string; state: string }>;
  metaToken: boolean;
  metaTest: ConnectionTest | null;
}

export function integrations(input: IntegrationInput): Integration[] {
  const reported = new Map(input.sources.map((source) => [source.id, source.state]));
  const make = (id: string, label: string, group: Integration['group'], state: IntegrationState, what: string, why: string, next_step: string | null = null, link: Integration['link'] = null, testable = false): Integration =>
    ({ id, label, group, state, state_label: STATE_LABEL[state], tone: TONE[state], what, why, next_step, link, testable });
  const core = (id: string, label: string, what: string): Integration => {
    const state = reported.get(id);
    return state === 'ACTIVE' ? make(id, label, 'discovery', 'ACTIVE', what, 'Skonfigurowane i używane.')
      : state === undefined ? make(id, label, 'discovery', 'ERROR', what, 'LINKARO nie zgłosiło stanu tego źródła (brak połączenia albo błąd).', 'Sprawdź, czy LINKARO działa na tym komputerze.')
        : make(id, label, 'discovery', 'NOT_CONNECTED', what, 'Źródło jest wyłączone w konfiguracji LINKARO.');
  };
  /** Funkcje Meta na WŁASNEJ stronie/koncie: logowanie → token → test. ACTIVE dopiero, gdy powstanie też odczyt. */
  const ownMeta = (id: string, label: string, group: Integration['group'], what: string, needs: string): Integration => {
    const link = { label: 'POŁĄCZ META', url: 'https://developers.facebook.com/apps/' };
    if (!input.metaToken) return make(id, label, group, 'NEEDS_LOGIN', what, needs, 'Zaloguj się do Meta for Developers, utwórz lub wybierz aplikację Tidyrow i wygeneruj token dla własnej strony; zapisz go skrótem ops\\connect-meta.ps1.', link);
    if (input.metaTest && !input.metaTest.ok) return make(id, label, group, 'ERROR', what, input.metaTest.detail, 'Wygeneruj nowy token i zapisz go ponownie.', link, true);
    return make(id, label, group, 'NOT_CONNECTED', what, input.metaTest ? `${input.metaTest.detail} Sam odczyt danych z tego źródła nie jest jeszcze zbudowany.` : 'Token zapisany; połączenie nie było jeszcze testowane.', input.metaTest ? null : 'Kliknij TESTUJ POŁĄCZENIE.', link, true);
  };
  const claim = reported.get('claim');

  return [
    core('companies_house', 'Companies House', 'Rejestr firm: lista kandydatów i numery firm.'),
    core('linkaro', 'LINKARO', 'Własna baza firm i profile.'),
    core('brave', 'Brave', 'Wyszukiwanie stron firm (w ramach miesięcznego limitu).'),
    make('google_places', 'Google Places', 'discovery', 'NEEDS_PAID', 'Telefony, strony i obecność firm z Map Google.',
      'Wymaga konta rozliczeniowego Google Maps Platform (płatne) i klucza.', 'Zdecyduj, czy włączamy płatne rozliczenie Google Maps Platform.', { label: 'CENNIK GOOGLE', url: 'https://mapsplatform.google.com/pricing/' }),
    make('facebook_pages', 'Facebook Pages (cudze firmy)', 'discovery', 'NEEDS_APP_REVIEW', 'Wyszukiwanie publicznych stron innych firm.',
      'Meta wymaga App Review (Page Public Content Access) i weryfikacji firmy. Weryfikacji nie da się zrobić bez danych prawnych Tidyrow.',
      'Uzupełnij dane prawne Tidyrow (nazwa i adres) — bez nich Meta nie zweryfikuje firmy.', { label: 'WYMAGANIA META', url: 'https://developers.facebook.com/docs/features-reference/page-public-content-access' }),
    ownMeta('instagram_business', 'Instagram Business', 'discovery', 'Publiczne dane profilu firmowego po znanej nazwie użytkownika (uzupełnianie, nie wyszukiwanie).',
      'Potrzebne własne konto Instagram Professional połączone ze stroną na Facebooku i Twoja zgoda.'),
    make('manual', 'Ręczne (wklejone posty)', 'intent', 'ACTIVE', 'Wklejasz znaleziony post; system ocenia intencję i przygotowuje odpowiedź.', 'Działa lokalnie.'),
    make('facebook_group', 'Grupy na Facebooku', 'intent', 'MANUAL', 'Posty z prośbą o stronę lub pomoc w grupach.',
      'Meta wycofała Groups API (2024); nie ma oficjalnego dostępu do cudzych grup. Scrapingu nie używamy. Ścieżka: wklej post → sugerowana odpowiedź → alert na telefon → otwórz post → skopiuj odpowiedź.'),
    ownMeta('facebook_page', 'Własna strona Facebook (komentarze)', 'intent', 'Komentarze i wiadomości pod własną stroną.', 'Potrzebne Twoje logowanie i zgoda dla własnej strony.'),
    make('reddit', 'Reddit', 'intent', 'NEEDS_PERMISSIONS', 'Publiczne posty z prośbą o stronę lub SEO.',
      'Od listopada 2025 Reddit zatwierdza dostęp ręcznie; użycie komercyjne wymaga pisemnej zgody i umowy.', 'Złóż wniosek o dostęp do Reddit Data API (opisz użycie komercyjne Tidyrow).',
      { label: 'WNIOSEK REDDIT', url: 'https://support.reddithelp.com/hc/en-us/articles/42728983564564' }),
    make('nextdoor', 'Nextdoor', 'intent', 'NEEDS_PERMISSIONS', 'Lokalne posty sąsiadów.',
      'Search API jest tylko dla partnerów (wniosek i warunki handlowe); dostępność dla Wielkiej Brytanii nie jest potwierdzona.', 'Złóż wniosek partnerski i zapytaj o dostęp w UK.',
      { label: 'WNIOSEK NEXTDOOR', url: 'https://developer.nextdoor.com/' }),
    make('x', 'X', 'intent', 'NEEDS_PAID', 'Publiczne wpisy z prośbą o pomoc.', 'X API jest płatne (przedpłacone kredyty za każde zapytanie). Niczego nie kupujemy bez Ciebie.',
      'Zdecyduj, czy chcesz płacić za X API.', { label: 'CENNIK X', url: 'https://docs.x.com/x-api/getting-started/pricing' }),
    make('claim', 'Claim your business', 'linkaro_feature', claim === 'ACTIVE' ? 'ACTIVE' : 'NOT_CONNECTED', 'Właściciel przejmuje profil firmy w LINKARO.',
      claim === 'ACTIVE' ? 'Skonfigurowane.' : 'Brak publicznego adresu LINKARO (strona nie jest jeszcze na hostingu).', claim === 'ACTIVE' ? null : 'Zdecyduj o publicznym hostingu LINKARO.'),
  ];
}
