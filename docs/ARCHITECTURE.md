# tidyrow-audit: architektura

Cel: silnik audytu stron WWW firm z LINKARO i dashboard. Bez mailingu, CRM, ofert i PDF.

```
LINKARO MVP (Postgres, źródło prawdy, TYLKO ODCZYT)
   GET /api/companies  (Basic auth, localhost)
        │ firmy z website_status = confirmed | probable
        ▼
  sync ──► firms ──► audit_queue ──► runner ──► audits ──► audit_latest ──► dashboard (etap 5)
                        ▲               │
                n8n-tidyrow (harmonogram, start partii, odpytywanie)
```

## Zasady
- LINKARO nigdy nie jest zapisywane ani zmieniane. Do bazy TidyRow trafiają tylko: id, nazwa, www, miasto, kod pocztowy, SIC, źródło. E-maile i dane kontaktowe są odrzucane przy parsowaniu (schemat zod).
- vornvex znikająca ze źródła dostaje `source_missing = 1`; nic nie jest usuwane. Przy nieudanej synchronizacji nikt nie jest oznaczany.
- Wszystko działa lokalnie, na `127.0.0.1`. Nic nie jest wgrywane na IONOS.

## Baza wyników (SQLite, WAL) pod 10 000+ firm
| Tabela | Rola |
|---|---|
| `firms` | firmy z LINKARO (indeksy: miasto, sektor, nazwa) |
| `audits` | pełna historia; jeden wiersz = jeden audyt, nigdy nie nadpisywany |
| `audit_latest` | najnowszy wynik firmy; dashboard sortuje i filtruje tylko po niej (indeks po `audit_score`) |
| `audit_queue` | kolejka z dzierżawą (lease): przerwana praca wraca do kolejki; etapy `signals` → `pagespeed` |
| `sync_runs` | dziennik synchronizacji |

Nazwy pól wyniku (jedyny komplet): `audit_score` (0–100), `audit_grade`, `audit_date`, `audit_status`; do tego `scores`, `facts` (JSON), `company_name`, `website`, `firm_id`.
Odpowiedniki z wcześniejszych ustaleń: `score_total` → `audit_score`, `audited_at` → `audit_date`, `status` → `audit_status`.

`audit_status`: `ok` (komplet faktów z PageSpeed), `partial` (bez PageSpeed, wynik nieporównywalny), `blocked_robots`, `unsafe`, `unreachable`, `error`. Ocenę i klasę dostają tylko `ok` i `partial`.

Skala: 10 000 firm to dla SQLite drobiazg (test w repo: ładowanie, kolejka, zapytanie z filtrem < 500 ms). Realnym limitem jest przepustowość pobierania i limit PageSpeed, dlatego: kolejka z limitem dziennym, odstęp na domenę, PageSpeed jako osobny etap z własnym ponawianiem.

## Zasady pobierania stron (kopia zabezpieczeń z LINKARO MVP)
`url-guard.ts` (SSRF: tylko http/https, porty 80/443, brak adresów prywatnych, DNS sprawdzany przed każdym przekierowaniem), `robots.ts` (RFC 9309, agent `tidyrowaudit`), `rate-limiter.ts` (2 s między żądaniami do tej samej domeny). Limit przekierowań: 6 (jak `CURLOPT_MAXREDIRS` w `audyt.php`). Znane ograniczenie: DNS rebinding między sprawdzeniem a połączeniem.

## Fakty i zgodność z audyt.php
`extractSignals` to czysty port `auditSignals()`: te same dane wejściowe zawsze dają te same fakty. Zgodność z oryginałem sprawdza `tools/php-parity` (uruchamia prawdziwy `audyt.php` w pamięci, z podmienioną warstwą sieciową, na tych samych stronach): `node tools/php-parity/parity.mjs compare`. Stan: 10/10 stron identycznych (5 publicznych + 5 syntetycznych, w tym pełna tablica encji HTML 4.01).

## Czego jeszcze nie ma
- Etap 3: punktacja 0–100 i `audit_grade` (czysta funkcja faktów, wersjonowana `scoring_version`; AI tylko komentarz).
- Etap 5: dashboard oraz API dla n8n (`/api/sync`, `/api/queue`, `/api/run`, `/api/run/:id`, `/api/summary`, token Bearer, `127.0.0.1:8788`).
- Workflow n8n: `n8n/tidyrow-audit-pipeline.json` (projekt; import ręcznie przez interfejs n8n-tidyrow, nie przez CLI).

## Uruchamianie
```
copy .env.example .env     # uzupełnij login i hasło panelu LINKARO (hasła nikomu nie przekazuj)
npm run sync               # pobierz firmy z LINKARO (tylko odczyt)
node dist/cli.js run 25    # wykonaj partię audytów
node dist/cli.js status
```
PageSpeed bez klucza Google zwraca 429 (współdzielony limit dzienny). Do 10 000 firm potrzebny jest darmowy klucz API (`PAGESPEED_API_KEY` w `.env`).

## Etap 3 + 5: scoring, grades, dashboard, n8n API

**Scoring (rule-based, deterministic).** 8 areas scored 0-10 (port of `auditRules` from audyt.php, verified identical on 10 fixtures
incl. PageSpeed 0/73/100): seo 20, speed 20, trust 15, cro 15, leads 10, landing 10, tracking 5, newsletter 5 (= 100).
`score = round(sum(area * weight) / 10)`, integer arithmetic. Grades: A>=85, B>=70, C>=55, D>=40, E>=25, F<25.
`SCORING_VERSION=2` (v2: missing PageSpeed is not scored as 0; `server_time_s` counts only when `server_time_basis` is `ttfb`; see ROADMAP, known limitations); `rescore` recomputes from stored facts without re-fetching. Audits without PageSpeed are `partial`
(scored, but `comparable=false`; speed estimated from server response time). AI never touches the score.

**Dashboard** (`node dist/cli.js serve`, http://127.0.0.1:8788/): KPI strip, clickable grade bar, filters (text, grade, status,
city, industry, sort), worst-first list, "All audits" tab, detail drawer (areas, weak spots, facts, history). Filter state lives in the URL hash.
Strict CSP (no inline script or style), DOM built with textContent only.

**API for n8n** (bind 127.0.0.1; reachable from Docker as `host.docker.internal:8788`, tested from n8n-tidyrow):
| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | /health | - | liveness |
| GET | /api/summary, /api/queue, /api/filters | - | numbers for dashboard / IF nodes |
| GET | /api/firms, /api/firms/:id, /api/audits, /api/audits/:id | - | read results |
| POST | /api/sync | Bearer | pull eligible firms from LINKARO (read-only) |
| POST | /api/run `{limit 1-500, concurrency 1-8}` | Bearer | start batch, 202 `{batchId,state,started}` |
| GET | /api/run/:id | Bearer | batch state: running / done / failed |

Errors: `{error:{code,message}}` with 401, 421 (bad Host), 422 (validation), 409 (busy), 503 (not configured).
Workflow: `n8n/tidyrow-audit-pipeline.json` (not imported, inactive, no mail nodes).

See `docs/ROADMAP.md` for planned work (including the optional 3-measurement mode, not implemented).
