# Pilot G: architekci (SIC 71111), Edynburg — PLAN (nie uruchomiony)

Stan: plan przygotowany 2026-12-09. Zlecenie **nie istnieje**, discovery **nie było uruchamiane**. Każdy etap wymaga osobnej zgody właściciela.
Metoda taka sama jak w pilocie F (`docs` → `SESSION_HANDOFF.md`, pkt 10 i 12–14), która zadziałała zgodnie z planem.

## 1. Parametry zlecenia

```json
{ "source": "companies_house", "sic_codes": ["71111"], "location": "Edinburgh",
  "region_filter": "Scotland", "target_count": 10 }
```

- `location` trafia do zapytania Companies House (`sources.ts:116`), `region_filter` to dodatkowy filtr po stronie LINKARO.
- `target_count` = 10 ustala rozmiar jedynej strony: `min(100, 10 − przyjęte − oczekujący)`. Nie jest limitem całego zlecenia; limitem jest **jedno** wywołanie.
- Pula: ok. 230 aktywnych spółek z „Edinburgh" w adresie siedziby (publiczna wyszukiwarka CH, 09.12).

## 2. Zabezpieczenia (jak w pilocie F)

| Zabezpieczenie | Jak |
|---|---|
| Discovery runner wyłączony | kontrola `n8n list:workflow --active=true` (id `ugMCz3Ud55Oof5Qy`) w obu skryptach |
| Codzienne zlecenie CH wyłączone | ta sama kontrola (id `tWwAEcCaXKbvDMob`) |
| `auto_send` = false | kontrola `app_settings` w obu skryptach |
| Jedno zlecenie | create-job przerywa przy jakimkolwiek `queued`/`running` lub istniejącym zleceniu z SIC 71111 |
| Blokada drugiego przebiegu | znacznik `data\pilot-g-run.done` zapisywany **przed** wywołaniem + wymóg `fetched_count = 0` i 0 kandydatów + jedynym aktywnym zleceniem musi być pilot G |
| Najwyżej 10 kandydatów | `max_pages` 1 i strona `min(100, 10)`; `stageHits` przerywa po limicie (`store.ts:62`) |
| Kontrole tylko SELECT | moduł wspólny odrzuca każde inne zapytanie |
| Sekrety | hasło z `.env` i token z `D:/example-secrets\ingest_token` tylko w pamięci, nigdy nie wypisywane |
| Skrypty uruchamia właściciel | Claude nie loguje się hasłem do API administratora |

## 3. Skrypty do przygotowania (po zgodzie)

Kopia sprawdzonych skryptów pilota F z innymi stałymi; skrypty pilota F pozostają bez zmian.

- `scripts\pilot-g-common.ps1` — jak `pilot-f-common.ps1`, ale `Sic = '71111'`, pliki `data\pilot-g-job.json`, `data\pilot-g-run.done`, `data\pilot-g-run-result.json`.
- `scripts\pilot-g-create-job.ps1` — jak `pilot-f-create-job.ps1`, dołącza `pilot-g-common.ps1`.
- `scripts\pilot-g-run-once.ps1` — jak `pilot-f-run-once.ps1`, dołącza `pilot-g-common.ps1`.
- Sprawdzenie przed użyciem: parser PowerShell, same znaki ASCII, test kontroli tylko do odczytu, symulacja znacznika (drugi przebieg zablokowany), test run-once bez pliku zlecenia (STOP przed jakimkolwiek wywołaniem).

## 4. Etapy (każdy za osobną zgodą)

1. Przygotowanie i sprawdzenie skryptów pilota G.
2. Kopia LINKARO: `pg_dump -Fc` → `C:/example/linkaro-source\backups\mala_baza_before-pilot-g-<czas>.dump`, `pg_restore --list`; ponowne potwierdzenie warunków startowych.
3. Utworzenie zlecenia (uruchamia właściciel): `pilot-g-create-job.ps1` → status `queued`, nic nie pobrane.
4. Jedno discovery (uruchamia właściciel): `pilot-g-run-once.ps1` → `POST /api/discovery/run` `{"max_pages":1}`; `has_more` ignorowane.
5. Obserwacja Wzbogacania (cykle :18 i :48) monitorem tylko do odczytu: zmiany statusów kandydatów i sygnały STOP, aż `pending` = 0.
6. **Ręczna weryfikacja wszystkich kandydatów** (także `no_site`): wyszukiwanie, Companies House (siedziba, dyrektorzy), domeny; bez obchodzenia CAPTCHA. W pilocie F automat przeoczył 1 prawdziwą stronę.
7. Zamknięcie zlecenia: świeży `pg_dump`, skrypt SQL z kontrolą `job=1, pending=0, candidates=<liczba z przebiegu>`, próba `ROLLBACK`, `COMMIT` tylko przy zgodności, status `cancelled`, wpis `discovery_job_cancelled`, weryfikacja (kandydaci bez zmian, 0 aktywnych zleceń).
8. Ewentualny import do Tidyrow Audit: pakiet `local_verified` (`firm_id` = `companies.id` albo id kandydata z `source_identifier_type`), dry-run, kopia `audit.sqlite`, `--apply`, weryfikacja; audyt osobno.

## 5. Kryteria STOP

- więcej niż 10 kandydatów pilota G;
- `fetched_count` rośnie po jedynym przebiegu albo pojawia się drugie zlecenie;
- wysyłka w `outreach_sends` albo `auto_send` ≠ false;
- Discovery runner lub codzienne zlecenie CH aktywne;
- 402/429/5xx z Brave lub CH, albo dwóch kolejnych kandydatów `failed`;
- większość kandydatów spoza Edynburga;
- kandydaci `pending` dłużej niż 3 h po przebiegu.

## 6. Kryteria sukcesu

| Wynik | Strona znaleziona przez LINKARO | Strona po ręcznej weryfikacji | Firmy przyjęte (auto lub ręcznie) |
|---|---|---|---|
| Sukces | ≥ 40% | ≥ 50% | ≥ 2 |
| Graniczny | 20–40% | 30–50% | 1 |
| Porażka | < 20% | < 30% | 0 |

Porównanie: dentyści (86230, pilot E) ok. 10% / —; księgowi (69201, pilot F) 0% / 20%.

## 7. Oczekiwania i ryzyka

- Pozytywne: w próbce 1. strony CH dominują nazwy handlowe „X Architects Ltd" i znane pracownie z własnymi stronami.
- Ryzyka: numer spółki na stronie rzadziej niż u księgowych → więcej `unconfirmed_site` i ręcznych decyzji; jednoosobowi konsultanci; w pilocie F filtr regionu odrzucił 5 z 10 pobranych rekordów, więc kandydatów może być ok. 5.
- Brave: ok. 2 zapytania na kandydata (≤ 20).

## 8. Raport po pilocie

Tabela kandydatów (nazwa, numer, kod pocztowy, status LINKARO, wynik ręcznej weryfikacji, URL, dowody, pewność), wskaźniki z punktu 6, porównanie z pilotami E i F, liczba wywołań discovery (1), błędy Brave/CH, potwierdzenie bezpieczeństwa (0 wysyłek, `auto_send` false, runner i codzienne zlecenie wyłączone, zlecenie `cancelled`), kandydaci do importu do Tidyrow Audit, wniosek o dalszych partiach.
