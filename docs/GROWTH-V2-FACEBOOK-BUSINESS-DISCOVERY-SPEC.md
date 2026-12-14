# Growth v2 – Facebook Business Discovery (SPECYFIKACJA, bez wdrożenia)

Stan: 10.12.2026. Dokument projektowy. Nie ma kodu, wywołań API ani zmian w Meta Developer App.

## 0. Twarde zasady

- Wyłącznie oficjalne API Meta (Graph API: Pages / Instagram Graph API). **Bez scrapingu, bez automatyzacji przeglądarki, bez logowania na konto prywatne.**
- Tylko odczyt danych publicznych stron firmowych (Page). Nigdy nie piszemy wiadomości, komentarzy ani postów.
- Wynik z Facebooka to **źródło `future_meta`** w `candidate_site_findings` / `company_identity_keys (facebook_page_id)`. Nie zmienia statusu kandydata bez reguł z punktu 4.

## 1. Kontrola istniejącej konfiguracji (tylko odczyt, 10.12.2026)

- W `C:/example/linkaro-source`, `C:/example/tidyrow-source`, `C:/example/linkaro-old` nie ma plików konfiguracji Meta/Facebook (wyszukiwanie po nazwach: meta, facebook, fb_, graph).
- `C:/example/tidyrow-source\.env` nie zawiera zmiennych `META_*`, `FB_*` ani `FACEBOOK_*`.
- `D:/example-secrets` nie zawiera sekretu Meta (są: admin_password, brave_search_api_key, companies_house_api_key, ingest_token, n8n_encryption_key, postgres_password, smtp_password, tavily_api_key).
- **Wniosek:** brak skonfigurowanej aplikacji Meta po stronie LINKARO. Meta Developer App nie była sprawdzana w panelu Meta (wymaga logowania właściciela) i nie była zmieniana.

## 2. Możliwe ścieżki API (do potwierdzenia w aktualnej dokumentacji Meta przed wdrożeniem)

| Ścieżka | Co daje | Wymagania (do weryfikacji) | Ryzyko |
|---|---|---|---|
| Wyszukiwanie stron (Pages Search) | Lista Page po nazwie/lokalizacji | Funkcja „Page Public Metadata Access” lub „Page Public Content Access”, App Review, Business Verification | Dostęp bywa odrzucany dla zastosowań lead-gen. **Główne ryzyko projektu.** |
| Odczyt znanej Page po ID / nazwie użytkownika | Nazwa, kategoria, adres, telefon, `website`, link | Token aplikacji + wymagane uprawnienie publicznych metadanych | Najmniejsze: tylko gdy już znamy adres strony FB (np. ze strony WWW firmy) |
| Instagram Business Discovery | Publiczne dane konta IG Business innej firmy | Własne konto IG Professional połączone z Page + `instagram_basic` / `instagram_manage_insights` | Wymaga podania nazwy użytkownika IG – to weryfikacja, nie wyszukiwanie |

Rekomendacja: zacząć od ścieżki **„odczyt znanej Page”** – adres facebook.com/… pochodzi z linków na stronie WWW firmy (już pobieranej przez enrichment) albo z formularza Claim. Wyszukiwanie po nazwie dopiero po pozytywnym App Review.

## 3. Dopasowanie Page ↔ vornvex (wspólny scorer v2)

Strona FB jest oceniana tym samym modelem punktowym co strona WWW (`growth/evidence-scorer.ts`), na danych z API zamiast HTML:

- nazwa Page (pełna / wariant / rdzeń; akronim tylko pomocniczo),
- adres i pełny kod pocztowy (pole `location`),
- telefon (z API, nie ze zgadywania),
- pole `website` wskazujące na domenę już przypisaną firmie = sygnał mocny,
- numer CH w opisie „About” (rzadko; te same reguły kontekstu i jurysdykcji).

CONFIRMED dla FB tylko przy: (pełna nazwa + pełny kod pocztowy + zgodny telefon) **albo** (Page wskazuje domenę, która jest CONFIRMED dla firmy). W pozostałych przypadkach najwyżej PROBABLE → przegląd człowieka.

## 4. Klasy obecności (kolumna `presence_class`, migracja 018)

`website_facebook`, `website_only`, `facebook_only`, `none`. Leady **FACEBOOK ONLY** (vornvex bez strony WWW, z potwierdzoną Page) to osobny segment dla Tidyrow (oferta „pierwsza strona WWW”). Kontakt z nimi wymaga osobnej decyzji prawnej i biznesowej; ten dokument go nie przewiduje.

## 5. Limity i koszt

- Graph API nie jest płatne, ale ma limity aplikacji (rate limiting per app/token). Licznik w tabeli `search_usage` zostanie rozszerzony o dostawcę `meta` (zmiana CHECK w nowej migracji, nie teraz).
- Stop przy kodach limitu (np. błędy 4/17/32/613 w Graph API) – identycznie jak 402/429 w Brave: zatrzymanie bez ponawiania.

## 6. Potrzebne od właściciela (decyzje / credentials)

1. Decyzja, czy zakładamy/używamy aplikacji Meta dla LINKARO (konto Business, Business Verification).
2. App Review dla uprawnień publicznych metadanych Page – opis zastosowania musi być zgodny z polityką Meta (weryfikacja istnienia i danych firm na potrzeby audytu stron, bez masowego kontaktu).
3. Token aplikacji jako sekret poza projektem (`D:/example-secrets\meta_app_token`), nigdy w kodzie.
4. Podstawa prawna (UK GDPR / PECR) dla przetwarzania danych z Page w kontekście sprzedaży – do decyzji właściciela.

## 7. Kolejność wdrożenia (po zgodzie)

1. Ekstrakcja linków facebook.com/… z już pobieranych stron WWW (bez API) → klucz `facebook_page_id` w rejestrze tożsamości jako „niezweryfikowany”.
2. Odczyt Page po ID (API) dla tych linków → scorer → `candidate_site_findings (source = future_meta)`.
3. Dopiero potem ewentualne wyszukiwanie Page po nazwie (FACEBOOK ONLY).
