# Growth v2: źródła danych i ocena leadów

Zasada: Growth Engine ma znajdować potencjalnych klientów LINKARO i Tidyrow, a nie po prostu firmy. vornvex jest wartościowa wtedy, gdy ma problem, który rozwiązuje usługa LINKARO/Tidyrow: brak strony, strona słaba albo wolna, brak SEO, brak sposobu na zbieranie zapytań lub brak rezerwacji online.

Przepływ:

1. Źródła zwracają rekordy (`SourceRecord`).
2. Rekordy z różnych źródeł są łączone w jedną firmę (`MergedBusiness`).
3. Każda vornvex dostaje klasę obecności w sieci.
4. Ocena leada (Lead Intelligence).
5. Kolejka do przeglądu.
6. Akceptacja człowieka.
7. Dopiero potem kontakt.

Kod jest w `C:/example/linkaro-source\api\src\growth\`:
- `sources/types.ts`
- `sources/registry.ts`
- `sources/adapters.ts`
- `sources/merge.ts`
- `website-signals.ts`
- `lead-intelligence.ts`

Testy działają na fixtures, w pliku `sources/sources.test.ts`.

## 1. Wspólny format rekordu (`SourceRecord`)

Pola:
- `source`
- `external_id`
- `legal_name`
- `trading_name`
- `address`
- `postcode`
- `city`
- `phone`
- `email`
- `website`
- `facebook`
- `instagram`
- `source_url`
- `evidence[]`
- `confidence` (0–1)
- `checked_at`
- `cost_units`

Funkcja `sourceRecord()` normalizuje dane:
- puste wartości zamienia na `null`;
- kod pocztowy zapisuje wielkimi literami, a e-mail małymi;
- ogranicza `confidence` do przedziału 0–1.

## 2. Rejestr źródeł (`SourceRegistry`) i jego twarde zasady

- **Tylko źródła oficjalne.** Adapter z `official=false` jest odrzucany przy rejestracji. W kodzie nie ma żadnego nieoficjalnego scrapingu.
- **Źródło płatne** (`costPerCall > 0`) wymaga:
  - `allowPaid=true`;
  - budżetu `maxCostUnits` (domyślnie 0, czyli tylko źródła darmowe).
  - Wywołanie płatne liczy się do budżetu także wtedy, gdy zakończy się błędem.
- **Źródło `blocked` lub `disabled`** nie wykonuje żadnego żądania, a powód trafia do raportu.
- **Błąd jednego źródła** nie przerywa pozostałych. Każda próba jest zapisywana: źródło, wynik, koszt i czas.

## 3. Źródła

| # | Źródło | Adapter | Koszt | Stan |
|---|---|---|---|---|
| 1 | Companies House | `CompaniesHouseSource` (wyszukiwanie, profil, wyszukiwanie zaawansowane po lokalizacji i SIC) | 0 | Gotowy. Działa tylko na żądanie; codzienne CH w n8n pozostaje wyłączone. |
| 2 | OpenStreetMap / Overpass | `OverpassSource` (zapytanie z escapowaniem nazwy, limit 50) | 0 | Gotowy. |
| 3 | Brave | `BraveSource` (opakowuje istniejącego klienta Brave z limitem i licznikiem) | 1 za zapytanie | Gotowy. Wymaga `allowPaid` i budżetu. |
| 4 | Meta Graph API / Facebook Pages | `MetaSource` na `MetaPagesAdapter` (konfiguracja `metaOptionsFromEnv`, token tylko z pliku) | 0 | **BLOCKED** do App Review i tokenu. |
| 5 | Google Places API (New) | `GooglePlacesSource` (Text Search, klucz i FieldMask tylko w nagłówkach, `regionCode=GB`) | 1 za zapytanie | **NEEDS DAMIAN:** decyzja o kosztach i klucz. Do tego czasu `blocked`. |
| 6 | Dane LINKARO | `LinkaroSource` / `mapLinkaroCompany` | 0 | Gotowy. |
| 7 | Samorejestracja | `fromSelfRegistration` | 0 | Mapper gotowy; brak formularza. E-mail niepotwierdzony daje `confidence` 0,3. |
| 8 | Claim your business | `fromClaim` | 0 | Gotowy. Zasila rejestr dopiero po zatwierdzeniu claimu przez człowieka (`approved`). |

## 4. Łączenie rekordów w jedną firmę (`mergeSourceRecords`)

- **Klucze łączące:**
  - numer CH (znormalizowany);
  - domena strony WWW (bez domen współdzielonych: facebook, wix, business.site, yell, linktr.ee itd.);
  - strona Facebook;
  - wspólny `company_id` LINKARO.
- **Telefon i nazwa nie łączą samodzielnie.**
- **Połączenie, które zjednoczyłoby dwa różne numery CH, nie jest wykonywane.** Konflikt (`different_ch_numbers`) trafia do przeglądu człowieka. Uzupełnia to `identity-store` (zapis w bazie, `pg_advisory_xact_lock`, propozycje `key_conflict` i `domain_only`).
- **Wybór wartości pola:** najpierw wyższe `confidence`, potem priorytet źródła: claim > CH > LINKARO > Google Places > Meta > OSM > samorejestracja > Brave. Nazwa prawna pochodzi z Companies House.

## 5. Klasyfikacja obecności w sieci

| Klasa | Etykieta | Warunek |
|---|---|---|
| `website_facebook` | WEBSITE + FACEBOOK | Strona potwierdzona i jest Facebook. |
| `website_only` | WEBSITE ONLY | Strona potwierdzona, Facebooka brak albo nie sprawdzono. |
| `facebook_only` | FACEBOOK ONLY | Brak strony i jest Facebook. **Najlepszy lead na nową stronę.** |
| `none` | NO WEBSITE / NO FACEBOOK | Brak obu, a Facebook był sprawdzony (Meta, Places albo claim). |
| `null` | – | Za mało danych, np. strona tylko z wyszukiwarki. System nie zgaduje. |

Strona liczy się jako potwierdzona tylko z rekordu o `confidence ≥ 0,7`. Sam wynik Brave (0,3) to za mało.

## 6. Ocena leada (Lead Intelligence)

**Sygnały strony** (`detectWebsiteSignals`) są liczone z już pobranego HTML strony głównej, bez dodatkowych żądań:
- HTTPS, czas odpowiedzi, viewport mobilny;
- analityka (GA4, GTM, Meta Pixel, Plausible, Matomo, Clarity, Hotjar);
- title, meta description i H1;
- formularz, WhatsApp lub czat;
- narzędzia rezerwacji (Fresha, Booksy, Calendly, Setmore, Treatwell, OpenTable, ResDiary…);
- strona w budowie lub prawie pusta;
- stary rok w stopce.

**Powody (`lead_reasons`) i zasady:**

| Powód | Kiedy | Waga do score | Ubytek jakości | Zakres prac (£) | Usługa |
|---|---|---|---|---|---|
| NO_WEBSITE | klasa `none` lub strona nieosiągalna | 60 | 100 | 1495 | new_website |
| FACEBOOK_ONLY | klasa `facebook_only` | 70 | 100 | 1495 | new_website |
| WEAK_WEBSITE | strona w budowie, stara albo bez HTTPS | 35 | 45 | 300 | website_rebuild |
| MOBILE_PROBLEM | brak viewport | 20 | 20 | 300 | website_rebuild |
| SLOW_WEBSITE | odpowiedź > 3000 ms | 15 | 15 | 350 | speed_optimisation |
| POOR_SEO | brak title, description lub H1, albo title > 70 znaków | 15 | 15 | 300 | local_seo |
| NO_LEAD_CAPTURE | brak formularza, WhatsApp i czatu | 15 | 10 | 150 | lead_capture |
| NO_BOOKING | branża rezerwacyjna (SIC 9602, 8690, 5610…) bez narzędzia rezerwacji | 10 | 5 | 250 | online_booking |
| NO_ANALYTICS | brak analityki | 10 | 5 | 100 | tracking_setup |

**Wynik oceny:**
- `tidyrow_lead_score`: suma wag, maksymalnie 100. vornvex nieaktywna w CH dostaje 0.
- `qualified`: score ≥ 40.
- `recommended_service`: usługa powodu o największej wadze. Gdy powodów brak: `care_plan`.
- `recommended_package`: droższy z dwóch pakietów:
  - pakiet z pasma jakości strony (100 minus ubytki), według pakietów Tidyrow: 0–39 Rescue £1,495, 40–54 Rebuild £995, 55–69 Growth £795, 70–84 Optimise £495, 85–100 Protect £249;
  - najmniejszy pakiet pokrywający zakres prac.

  **Cena nigdy nie wynika z samych punktów.**
- `estimated_price_from`: większa z dwóch wartości: cena pakietu albo zakres prac zaokrąglony w górę do £5.
- `human_approval_required: true` zawsze.
- `basis`: `presence_only` (bez danych o stronie) albo `homepage_signals`.

Ostateczną wycenę daje Pricing Engine Tidyrow po pełnym audycie. Ten moduł służy tylko do kwalifikacji i ustalania priorytetów.

## 7. Czego moduł NIE robi

- Nie wysyła outreach, e-maili ani wiadomości.
- Nie publikuje.
- Nie uruchamia płatnych API bez `allowPaid` i budżetu.
- Nie scrapuje Facebooka ani Google.
- Nie zapisuje do bazy produkcyjnej: framework nie ma tras HTTP ani zadań. Podłączenie do kolejki przeglądu to kolejny krok i wymaga zgody.

## 8. Do zrobienia (TODO) i blokady

- **Meta:** App Review oraz token w pliku sekretu. **BLOCKED.**
- **Google Places:** decyzja o kosztach i klucz. **NEEDS DAMIAN.**
- **Zapis wyników** (`MergedBusiness` i ocena leada) do tabel przeglądu: wymaga migracji (HELD), dry-runu i zgody.
- **Formularz samorejestracji i publiczny formularz Claim:** po decyzji o wysyłce kodów (mailing BLOCKED).

## 9. Meta / Facebook – READY FOR CREDENTIALS (dokładne TODO dla Oskara)

Kod gotowy: `MetaPagesAdapter` (Pages Search, dopasowanie nazwa + kod/miasto, dokładnie 1 trafienie), `MetaSource`, `metaOptionsFromEnv`. Bez tokenu adapter jest `blocked` i nie wykonuje żadnych żądań. Brak scrapingu.
1. Utworzyć aplikację w Meta for Developers (typ Business), zweryfikować firmę (Business Verification).
2. Złożyć App Review o funkcję **Page Public Metadata Access** (opis użycia: wyszukanie publicznych stron firm z UK, odczyt nazwy, linku, strony WWW i lokalizacji; bez wiadomości i publikowania).
3. Po akceptacji wygenerować token aplikacji / systemowy, zapisać w pliku sekretu (np. `D:/example-secrets\meta_access_token`), zamontować jako secret Dockera.
4. W `api: environment:` ustawić: `META_DISCOVERY_ENABLED: "true"`, `META_ACCESS_TOKEN_FILE: /run/secrets/meta_access_token`, `META_MAX_REQUESTS: "50"`.
5. Test na kopii (E2E) przed produkcją. Do tego czasu: **BLOCKED**.

## 10. Google Places – konfiguracja kosztów (NEEDS DAMIAN)

`GooglePlacesSource` + `googlePlacesConfigFromEnv`: `GOOGLE_PLACES_ENABLED`, klucz tylko z pliku `GOOGLE_PLACES_API_KEY_FILE`, budżet `GOOGLE_PLACES_MAX_REQUESTS` (domyślnie 0, maks. 200 na przebieg). Text Search z FieldMask obejmującym `websiteUri` i telefon kosztuje wg cennika Google (SKU zależny od pól) – decyzja o budżecie miesięcznym i kluczu należy do właściciela. Bez zgody: adapter `blocked`, zero zapytań.
