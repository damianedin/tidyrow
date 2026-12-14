# Growth v2 – rejestr tożsamości i przekazanie do Tidyrow (PROJEKT + dry-run)

Stan: 10.12.2026. Migracja 020 przetestowana tylko na kopii (`mala_test_growth`). Na produkcji nic nie zostało zmienione ani scalone.

## Problem

Tidyrow synchronizuje firmy z LINKARO **tylko po `firm_id`**. Firmy dodane ręcznie (local_verified) mają jako `firm_id`:
- **54 firmy:** `companies.id` (np. Holyrood `70321a49…`, Gretna `b5e3bc4d…`) – synchronizacja z LINKARO trafia w ten sam `firm_id` → przejęcie bez duplikatu;
- **16 firm:** `discovery_candidates.id` (np. taltal `a275f82c…`, cormir `83a1a125…`) – gdy taki kandydat zostanie kiedyś wypromowany, powstanie nowe `companies.id`, a Tidyrow utworzy **drugą firmę** z drugim audytem.

Wynik dry-runu (`identity-dryrun-cli`, odczyt kopii LINKARO + Tidyrow readOnly): 596 tożsamości, 0 tożsamości z dwiema firmami w `companies`, 0 propozycji scalenia, 0 obecnych ryzyk duplikatu, **16 firm Tidyrow kluczowanych candidate_id** (lista w raporcie nocnym).

## Model (migracja 020)

- `company_identities` – jedna vornvex w świecie rzeczywistym (`primary_company_id` gdy istnieje rekord w `companies`).
- `company_identity_keys (key_type, key_value)` UNIQUE – klucze: `ch_number` (kanoniczny, np. SC900012), `domain`, `url`, `linkaro_company_id`, `discovery_candidate_id`, `tidyrow_firm_id`, `facebook_page_id`.
- `identity_merge_proposals` – propozycje scalenia do decyzji człowieka (`pending/approved/rejected`).

## Reguły łączenia (`growth/identity.ts`)

| Klucz | Łączy automatycznie? |
|---|---|
| numer CH (po normalizacji) | tak |
| kandydat → `promoted_company_id` | tak |
| `firm_id` Tidyrow równy `companies.id` / `candidate.id` | tak |
| sama domena | **nie** – tylko propozycja; domeny skrzynek (gmail, outlook…) i domeny > 3 tożsamości ignorowane |
| nazwa | nigdy |

Dwie firmy w `companies` w jednej tożsamości = propozycja `multiple_companies`, **nigdy automatyczne scalenie**.

## Przejęcie local_verified przez LINKARO (bez duplikatu)

1. Promocja kandydata (istniejąca ścieżka `promoteCandidate`) zapisuje `promoted_company_id`.
2. Rejestr widzi: `tidyrow_firm_id = candidate_id` → ta sama tożsamość → `companies.id`.
3. Tidyrow (przyszła zmiana, nie MVP): przy synchronizacji, zanim utworzy nową firmę, pyta rejestr (`GET /api/identity/resolve?firm_id=…` – endpoint do zbudowania) i zamiast nowego wiersza **dopisuje alias** `linkaro_company_id` do istniejącej firmy; audyty zostają pod starym `firm_id`.
4. Alternatywa bez zmian w Tidyrow: przy promocji kandydata, który ma `tidyrow_firm_id`, LINKARO odmawia automatycznej promocji i kieruje go do przeglądu (człowiek decyduje o przeniesieniu).

Rekomendacja: wariant 4 jako bezpiecznik od razu po włączeniu Growth v2, wariant 3 po rozmrożeniu Tidyrow.

## Tidyrow – minimalny mechanizm (bez zmian MVP)

- `scripts/identity-lookup.mjs` – **tylko odczyt**: znajduje firmę po `firm_id`, numerze CH (z `local_evidence`) lub domenie i podaje liczbę audytów. Bez zmian w `src/`, `dist/`, metodzie audytu i 70 istniejących audytach.

## Czego nie zrobiono (wymaga zgody)

- Zastosowanie 020 na produkcji i wypełnienie rejestru.
- Jakiekolwiek scalenie lub zmiana `firm_id`.
- Endpoint `identity/resolve` i zmiana synchronizacji Tidyrow.
