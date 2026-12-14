# LINKARO Growth Engine v2 – pipeline P1–P9 (stan 2026-12-10)

Wszystko poniżej to **kod i model danych**. Na produkcji nic nie zostało włączone: `GROWTH_V2_ENABLED` jest nieustawiona (false),
obraz API produkcji to nadal `7455ba1325fa`, discovery, auto_send i mailing są wyłączone, nikt nie został skontaktowany.

## Przepływ docelowy (P8)

```
DISCOVER → IDENTIFY → VERIFY → DEDUPLICATE → CLASSIFY_PRESENCE → LINKARO → TIDYROW_AUDIT → SCORE
        → RECOMMEND_SERVICE → PRICE → HUMAN_APPROVAL (obowiązkowe) → OUTREACH (później)
```

`api/src/growth/pipeline.ts`: przejścia tylko o jeden etap, `ON_HOLD`/`REJECTED` z powodem, wejście do `OUTREACH`
wymaga zapisanej decyzji człowieka (`approvedBy`, `approvedAt`); aktorzy systemowi (`system`, `n8n`, `cron`, `worker`, `auto`, `bot`)
są odrzucani. `OUTREACH` znaczy tylko „dopuszczone do kontaktu”; wysyłka nadal zależy od auto_send i osobnych zabezpieczeń.

## Moduły

| Priorytet | Plik (LINKARO `api/src/growth/`, chyba że podano inaczej) | Co robi | Stan |
|---|---|---|---|
| P1 | `evidence-scorer.ts`, `prefilter.ts`, `site-resolver.ts`, `findings-store.ts`, `search-usage-ledger.ts` | dowody stron (v2.3), filtr wstępny, resolver źródeł, trwały licznik Brave | testy + dry-run na kopii |
| P1 | `identity.ts`, `identity-store.ts`, `identity-sources.ts`, `identity-sync-cli.ts`, `identity-dryrun-cli.ts` | rejestr tożsamości: zapis idempotentny, blokada doradcza, dopasowanie tylko po kluczach twardych, domena tylko gdy jednoznaczna, konflikt → propozycja (nigdy scalenie), `findIdentities` do deduplikacji | testy integracyjne na `mala_test_growth`; CLI zapisu odmawia baz innych niż `mala_test*` (także w dry-run) |
| P2 | `reevaluate.ts`, `recovery.ts`, `reevaluate-cli.ts --recovery plik.csv` | istniejący kandydaci → dowody → ponowna ocena → lista do odzyskania z akcją i priorytetem | dry-run na kopii; bez Brave; statusy kandydatów nie są zmieniane |
| P3 | `tidyrow-handoff.ts`, `tidyrow-handoff-cli.ts` | plan LINKARO → Tidyrow: `in_tidyrow` / `sync_will_add` / `alias_needed` / `duplicate_domain` / `not_eligible` | tylko odczyt; nie synchronizuje, nie kolejkuje audytów |
| P4 | `site-resolver.ts` (`attempts`), `findings-store.ts` (`cost_units`, `checked_at`) | każda próba źródła: źródło, czas, liczba adresów, ocenione domeny, koszt, najlepszy wynik, błąd | testy |
| P5 | `meta-adapter.ts`, `presence.ts` | oficjalne Graph API (Pages search), dopasowanie nazwa + miejsce, klasy obecności | **bez wywołań**; TODO credentials i App Review |
| P6 | `claims.ts`, `db/migrations/021_business_claims.sql` | Claim your business: stany, kody (SHA-256, 30 min, 5 prób), weryfikacja domeną / dyrektorem CH / dokumentem, walidacja zmian właściciela | migracja **wstrzymana** (HELD); brak formularza i wysyłki |
| P7 | Tidyrow `src/pricing/engine.ts` | AUDIT → problemy → zakres prac → pakiet → cena od → Before/After | testy; scoring Tidyrow bez zmian |
| P8 | `pipeline.ts` | maszyna stanów z obowiązkowym HUMAN APPROVAL | testy |
| P9 | `growth-metrics.ts` | metryki panelu (READ ONLY): firmy, źródła, WEBSITE/obecność, poziomy dowodów, Brave z księgi, tożsamości, błędy | kod; bez UI |

## Wspólny pipeline źródeł (P4)

Kolejność w `resolveSite`: `known` → `osm` → `domain_guess` (tylko z rekordem DNS) → `brave` (płatne, tylko gdy filtr wstępny
pozwala i nie ma już PROBABLE) → `future_meta` (adapter Meta; domyślnie brak). Pierwszy CONFIRMED kończy przebieg.
Każde źródło zapisuje próbę w `ResolverResult.attempts`; finding zapisuje URL, źródło, poziom, punkty, dowody, `cost_units`
i `checked_at`. **Koszt Brave w panelu liczony jest z księgi `search_usage`**, nie z sumy findingów (jedno zapytanie = wiele adresów).

## Klasy obecności (P5)

| Strona WWW | Facebook | Klasa | Znaczenie |
|---|---|---|---|
| CONFIRMED | dopasowany | `website_facebook` | WEBSITE + FACEBOOK |
| CONFIRMED | brak / niesprawdzone | `website_only` | WEBSITE ONLY |
| brak / REJECT | dopasowany | `facebook_only` | FACEBOOK ONLY → lead Tidyrow (wykonanie strony), kontakt po akceptacji człowieka |
| brak / REJECT | nie znaleziono | `none` | NO WEBSITE / NO FACEBOOK |
| PROBABLE / REVIEW | – | `null` | nie zgadujemy – najpierw decyzja człowieka |

Dopasowanie strony Facebook wymaga nazwy **i** zgodnego kodu pocztowego lub miasta; dwie pasujące strony = brak dopasowania.

**TODO (właściciel):** aplikacja Meta, App Review dla „Page Public Metadata Access”, token w sekrecie (nigdy w repozytorium),
decyzja o `META_DISCOVERY_ENABLED`. Zakazane: scraping facebook.com, konto prywatne, wiadomości, publikowanie.

## Claim your business (P6)

`submitted → verification_pending → verified → approved` (tylko człowiek) oraz `rejected | expired | withdrawn`.
Jedno aktywne zgłoszenie na firmę (indeks częściowy). Zmiany właściciela (`website`, `email`, `phone`, `description`,
`facebook_url`, `opening_hours`) trafiają do `business_claim_updates` i są stosowane po zatwierdzeniu.
**TODO:** zgoda na zastosowanie migracji 021, wysyłka kodów e-mail, endpointy z limitem prób i CSRF, formularz publiczny.

## Pricing Engine (P7)

| Wynik | Pakiet | Cena od |
|---|---|---|
| 0–39 | Rescue | £1,495 |
| 40–54 | Rebuild | £995 |
| 55–69 | Growth | £795 |
| 70–84 | Optimise | £495 |
| 85–100 | Protect | £249 |

Zakres prac: obszary audytu z wynikiem < 40 (krytyczne, pełny koszt) i 40–69 (do poprawy, połowa kosztu).
Pakiet = większy z (pakiet z przedziału wyniku, najmniejszy pakiet pokrywający zakres prac). Cena = max(cena pakietu, zakres
zaokrąglony w górę do £5). Brak strony / strona niedostępna → Rescue; `blocked_robots`, `unsafe`, `error` → decyzja człowieka.
Before/After: szacunek (cel obszaru 75–80, wagi audytu, maks. 95). Każdy wynik ma `requiresHumanApproval: true`; nic nie jest wysyłane.
**Do decyzji biznesowej:** stawki obszarów (`AREA_WORK_GBP`).

## Uruchamianie (wyłącznie kopia testowa albo odczyt)

```
GROWTH_DATABASE_URL=…/mala_test_growth node dist-test/growth/reevaluate-cli.js --fetch --recovery recovery.csv
GROWTH_DATABASE_URL=…/mala_test_growth TIDYROW_SQLITE=…/audit.sqlite node dist-test/growth/identity-sync-cli.js        # dry-run (rollback)
GROWTH_DATABASE_URL=…  TIDYROW_SQLITE=…/audit.sqlite node dist-test/growth/tidyrow-handoff-cli.js                       # READ ONLY
```

## Bezpieczny build

`ops/safe-build.ps1 -Tag linkaro-mvp-api:<tag>` – odmawia `:latest`, sprawdza wolną pamięć VM, limituje pamięć i CPU buildu,
monitoruje `/health` co 5 s i przerywa build po 2 złych odczytach. `.dockerignore` wyklucza node_modules, dist, kopie, dokumentację.
Smoke produkcji (tylko odczyt): `ops/growth-v2-smoke.ps1 -ExpectedImageId 7455ba1325fa [-LogsSince <ISO>]`.

## Aktualizacja 10.12 (READY)

Endpointy API za flagą (`api/src/growth/routes.ts`), zapis Claim (`claims-store.ts`), aliasy i wycena w Tidyrow (`alias`, `price`), preflight i E2E (`ops/growth-v2-preflight.ps1`, `ops/growth-v2-e2e.ps1`). Kolejność aktywacji: `docs/GROWTH-V2-ACTIVATION-RUNBOOK.md`.
