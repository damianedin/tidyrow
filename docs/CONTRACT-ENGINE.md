# Contract Engine – architektura (przygotowanie, 11.12.2026)

Status: **architektura + moduł czysty + testy**. Brak zapisu w bazie, brak endpointu, brak wysyłki, brak podpisu.

## Przepływ
CLIENT_INTERESTED → CONTRACT_DRAFT → CONTRACT_REQUIRES_HUMAN_REVIEW → CONTRACT_APPROVED_FOR_CLIENT → SIGNED_ACCEPTED → PROJECT_READY
(+ CONTRACT_REJECTED; z przeglądu można wrócić do CONTRACT_DRAFT). Każde przejście po szkicu wymaga człowieka (`by`).

## Model: stały szablon prawny + dynamiczny SOW (`src/contracts/contract.ts`)
- `LEGAL_TEMPLATE` – wersjonowany tekst en-GB (`0.1.0-draft`), **`requires_legal_review: true`** – przed użyciem przegląd prawny (prawo Anglii i Walii, UK GDPR).
- `buildStatementOfWork(input)` – deterministycznie z: danych firmy, **zaakceptowanej** propozycji (APPROVED + decided_by),
  **kompletnego** audytu (`ok`, wynik), pakietu i ceny z Pricing Engine (uzgodniona cena ≥ cena pakietu), zakresu (work items) i stałych deliverables per obszar.
  Ten sam input = ten sam `source_hash` (zmiana danych = nowa wersja umowy).
- `renderContract(sow)` – tekst en-GB, nagłówek „DRAFT – requires legal review – NOT SENT”. Uwagi człowieka z polskimi znakami → `NOT_ENGLISH`.
- `scope_baseline` (audit_id, data, wynik, obszary) = punkt BEFORE dla WORK COMPLETED → RE-AUDIT → BEFORE/AFTER.

## Następne etapy (wymagają decyzji)
1. Tabela `contracts` (migracja Tidyrow v9) + historia przejść.
2. Stan CLIENT_INTERESTED ustawiany ręcznie w Company 360 (nie automatycznie).
3. Podgląd umowy w Company 360 (EN) i przegląd prawny szablonu.
4. Podpis/akceptacja: osobna decyzja (narzędzie e-podpisu albo akceptacja e-mail) – poza automatem.
