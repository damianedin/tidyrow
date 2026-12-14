# LINKARO Growth Engine v2 — plan architektury (bez wdrożenia)

Stan: 2026-12-09, po zamknięciu pilota G. **Dokument jest planem. Nie zmieniono kodu, bazy ani n8n.**
Cel: przejście od ręcznych pilotów (5–10 firm) do systemu, który regularnie i bezpiecznie pozyskuje setki, a później tysiące wartościowych firm i przekazuje je do Tidyrow Audit.

---

## 1. Obecna architektura (stan faktyczny z kodu i bazy)

```
Companies House API (advanced-search, SIC + location)          n8n (OFF: runner, codzienne CH)
        │  sources.ts, RequestLimiter (CH 600 / 5 min)
        ▼
discovery_jobs ──► discovery_candidates (pending)               region_filter po stronie LINKARO
        │  candidate-runner.ts (n8n „Wzbogacanie”, :18/:48, batch 1, max 3 próby)
        ▼
findSite(): 1) Brave (zapytanie z nazwą, miastem, outward, numerem) → ranking domen
            2) OSM Nominatim (1 zapytanie/s, pełna zgodność nazwy + lokalizacji)
            3) zgadywanie domen z nazwy (.co.uk/.com/.uk)
        │  confirmSite(): confirmed = nazwa + numer CH w oknie 160 znaków
        │                 probable  = nazwa + kod pocztowy
        ▼
decidePromotion(): confirmed + e-mail z tej samej domeny + MX ≠ missing → promote
        │  inaczej: no_site / unconfirmed_site / no_email → email-fallback (Brave) → email_review (needs_review)
        ▼
companies (+ company_websites, company_emails, duplicate_candidates)
        │  dedup przy promocji: numer CH (upper), e-mail, domena, nazwa + outward (advisory lock)
        ▼
Tidyrow Audit: sync GET /api/companies (ręcznie) + local_verified (ręcznie) → audit_queue → signals → PageSpeed
```

Dane na dziś: `companies` 175 (manual 86, legacy 73, companies_house 16); kandydaci 432 (`no_site` 383, `unconfirmed_site` 27, `promoted` 16, `no_email` 6, `pending` 4 stare, `needs_review` 1).
Wyniki pilotów: dentyści ~10% stron (LINKARO), księgowi 0% (ręcznie 20%), **architekci 40% (ręcznie 60%), 1 auto-promocja**.

Istniejące elementy, na których można budować: `company_registrations` + `registration-sync.ts` (rejestracje z linkaro.co.uk dopasowywane po SHA-256 e-maila/domeny), `duplicate_candidates` + `dedupe.ts`, `email_review`, `industries` / `industry_sic_codes`, `company_websites.evidence`, twarde limity Brave (402/429 = stop), watchdog n8n.

## 2. Największe ograniczenia

| # | Ograniczenie | Skutek | Dowód |
|---|---|---|---|
| L1 | **Budżet Brave: 900 zapytań/mies.**, ~2 zapytania na kandydata (strona + e-mail fallback), Brave pytany **przed** darmowymi źródłami | sufit ~450 kandydatów/mies. → przy 40% stron i ~20% promocji ≈ 90 firm/mies. | `brave-search.ts:16`, `runner.ts:118–130` |
| L2 | Numer CH wymagany dosłownie (`sc900012`) | „Registered in Scotland No 900012” = brak potwierdzenia | treycor (pilot G) |
| L3 | Strona musi zawierać pełną znormalizowaną nazwę spółki; brak skrótów, nazw handlowych, poprzednich nazw | `valmir.fictional`, `cormir.fictional` (nazwa z „& Co”) pominięte | piloty F i G |
| L4 | Brak dowodów z dyrektorów CH, telefonu, adresu pełnego | silne dowody ignorowane (dyrektorzy na stronie zespołu) | QRAS, cormir |
| L5 | **Znaleziony URL kandydata nie jest zapisywany** (`discovery_candidates` nie ma kolumn strony/dowodów) | 27 `unconfirmed_site` nie da się przejrzeć ani ponownie ocenić bez nowych zapytań | schemat tabeli |
| L6 | Brak filtra jakości przed wzbogacaniem (uśpione spółki, adresy biur rejestracyjnych, kontraktorzy) | budżet Brave zużywany na firmy bez szans | pilot F: 4/5 bez działalności |
| L7 | `target_count` = rozmiar strony, jedna kolejka, brak planowania segmentów i budżetów; `auto` z domyślnymi 4 SIC / 20 kończył się HTTP 500 | brak bezpiecznej skali | handoff, piloty E–G |
| L8 | OSM przez Nominatim per vornvex (1/s, polityka użycia zakazuje masowego użycia) | nie skaluje się do tysięcy | `osm-source.ts` |
| L9 | Brak klasyfikacji obecności (WWW/Facebook) i brak źródła Facebook | brak segmentu „FACEBOOK ONLY” dla Tidyrow | — |
| L10 | Brak jednego rejestru tożsamości (numer CH / domena / firm_id); Tidyrow łączy tylko po firm_id | ryzyko duplikatów LINKARO ↔ Tidyrow (local_verified z id kandydata) | taltal, cormir |
| L11 | Przekazanie do Tidyrow i audyt ręczne | brak przepływu ciągłego | — |
| L12 | Brak cennika i ofert z wyników audytu | audyt nie zamienia się w sprzedaż | — |

## 3. Architektura docelowa

```
                 ┌──────────────── ŹRÓDŁA (adaptery, każdy z budżetem i wyłącznikiem) ───────────────┐
                 │ Companies House API │ OSM extract (Geofabrik/Overpass, lokalny indeks) │ Rejestracje   │
                 │ (SIC+location+profil│ POI z website/phone/craft/office                  │ i Claim       │
                 │ +officers)          │                                                   │ (linkaro.co.uk)│
                 └──────────┬──────────┴───────────────┬───────────────────────────────────┴──────┬───────┘
                            ▼                          ▼                                          ▼
                    [1] SEGMENT PLANNER  ─ wybór SIC × obszar wg wydajności, dzienne budżety, kill-switch
                            ▼
                    [2] PRE-FILTER (bez Brave): status active, nie dormant, wiek, nie adres biura
                        rejestracyjnego, deduplikacja po identity_keys → odrzuceni z powodem
                            ▼
                    [3] SITE RESOLVER (kolejność od najtańszego):
                        a) URL znany (OSM, rejestracja, claim)  b) zgadywanie domen + akronimy/nazwy handlowe
                        c) Brave (tylko gdy a–b bez wyniku; 1 zapytanie)   d) Facebook Graph API (opcjonalnie, gdy dostęp)
                            ▼
                    [4] EVIDENCE SCORER: punkty za numer CH (warianty), nazwę/akronim/nazwę handlową,
                        dyrektorów CH, adres/kod, telefon, e-mail w domenie → confirmed / probable / none
                        (wszystkie dowody zapisywane: candidate_site_findings)
                            ▼
                    [5] PRESENCE CLASSIFIER: WEBSITE+FACEBOOK | WEBSITE ONLY | FACEBOOK ONLY | NONE
                            ▼
                    [6] IDENTITY & DEDUP: company_identity_keys (ch_number_norm, domain, facebook_page_id,
                        linkaro_company_id, tidyrow_firm_id, candidate_id) — jeden klucz = jedna vornvex
                            ▼
              ┌─────────────┴───────────────┬────────────────────────────┐
              ▼                             ▼                            ▼
       companies (promote)          review queue (probable,        lead „FACEBOOK ONLY”
       + e-mail w domenie           konflikty) – panel             (Tidyrow: nowa strona WWW)
              ▼                             ▼                            ▼
       [7] HANDOVER do Tidyrow: zweryfikowane (confirmed / HIGH) z kluczami tożsamości, limit dzienny
              ▼
       Tidyrow Audit (signals → PageSpeed) → [8] PRICING ENGINE: problemy → pakiet → zakres → cena → Before/After
```

### 3.1 Dopasowanie numeru CH (pkt 1)
- Normalizacja: `ch_number_norm` = prefiks (SC/NI/OC/SO/NC/R/…) + 6 cyfr lub 8 cyfr (Anglia i Walia, z wiodącymi zerami).
- Warianty szukane na stronie: `SC900012`, `SC 900012`, `900012` **tylko** w kontekście rejestrowym („registered in Scotland”, „company no/number/reg”, „registration number”) w oknie ±80 znaków; dla Anglii również `1234567` ↔ `01234567`.
- Bezpieczeństwo: sam numer bez kontekstu nie wystarcza; wariant bez prefiksu daje „confirmed” tylko razem z nazwą (lub akronimem) w oknie i zgodnością jurysdykcji („Scotland” ↔ prefiks SC). Testy na przypadkach: treycor (+), losowe 6-cyfrowe liczby (telefony, kwoty) (−).

### 3.2 Nazwy handlowe i domeny skrótowe (pkt 2)
- Generator wariantów nazwy: bez formy prawnej, bez słów generycznych (architects, studios, services, consulting), akronim inicjałów („mirmir Architects Studios” → QRAS, GRA), nazwisko założyciela + „& Co”, poprzednie nazwy z CH (`previous_company_names`).
- Domeny-kandydaci z wariantów (w tym `.co`, `.scot`, `.studio` z listy dopuszczonej), sprawdzane DNS-em przed pobraniem strony (tanio, bez Brave).
- Dowód akronimu musi być wzmocniony: na stronie pełna nazwa spółki (np. w polityce prywatności), adres siedziby lub dyrektorzy CH. Sam akronim nigdy nie potwierdza.

### 3.3 Evidence scorer (pkt 1–2, L4)
| Dowód | Punkty (propozycja) |
|---|---|
| numer CH (dowolny bezpieczny wariant) w pobliżu nazwy/akronimu | 60 |
| pełna nazwa spółki na dowolnej podstronie (np. polityka prywatności) | 25 |
| ≥ 1 aktywny dyrektor CH z imieniem i nazwiskiem | 20 (≥ 2: 30) |
| kod pocztowy siedziby lub adres handlowy | 15 |
| e-mail w domenie strony | 10 |
| nazwa/akronim w domenie | 5 |
`confirmed` ≥ 70 i zawsze z co najmniej jednym dowodem „twardym” (numer albo dyrektor + adres); `probable` 35–69 → kolejka przeglądu. Progi kalibrowane na zbiorze z pilotów E–G (znane wyniki ręczne).

### 3.4 Companies House + location (pkt 3)
- Zostaje głównym źródłem; dochodzi **profil spółki** (typ ostatnich rozliczeń: dormant, data założenia) i **lista dyrektorów** (bezpłatne, w limicie 600 / 5 min) — dla pre-filtra i dowodów.
- `location` jako parametr CH + `region_filter`; planowanie po kodach pocztowych (outward) zamiast samego miasta, bo CH zwracał 50% rekordów spoza Szkocji.
- Lista adresów biur rejestracyjnych (np. 5 South Charlotte Street EH2 4AN) budowana automatycznie: adres z > N aktywnymi spółkami = adres usługowy → obniżenie priorytetu.

### 3.5 Brave (pkt 4)
- Ostatnia deska po źródłach darmowych; 1 zapytanie na kandydata (fallback e-mail tylko dla `probable` z wysokim wynikiem).
- Budżet dzienny = miesięczny / 30, rezerwacja przed zapytaniem, licznik trwały w bazie (dziś w pamięci procesu).
- Skala: przy obecnym kredycie ~900/mies. → ~700–900 kandydatów/mies. po zmianie kolejności. Wyższy plan Brave to **decyzja właściciela** (koszt).

### 3.6 OSM (pkt 5)
- Zamiast Nominatim per vornvex: okresowy import ekstraktu (Geofabrik Scotland → lokalny indeks POI z `website`, `contact:website`, `phone`, `craft`, `office`, `shop`), aktualizacja raz w tygodniu.
- Dwa zastosowania: (a) URL dla kandydatów CH (dopasowanie nazwa/wariant + kod pocztowy), (b) **nowe źródło firm** (np. `office=architect`), także jednoosobowe działalności spoza CH.
- Licencja ODbL: zachowanie atrybucji, dane jako wskazówka, potwierdzenie i tak na stronie.

### 3.7 Facebook (pkt 6) — tylko oficjalne API, bez scrapingu
- Adapter Meta Graph API (Pages): odczyt publicznych pól strony (name, link, website, phone, location) **wyłącznie** gdy aplikacja Meta ma przyznany dostęp (np. funkcja Page Public Metadata Access, App Review i weryfikacja firmy).
- **Bramka wykonalności przed budową**: sprawdzenie w oficjalnej dokumentacji Meta, czy wyszukiwanie stron po nazwie/lokalizacji jest dostępne dla tego zastosowania. Jeśli nie — Facebook wchodzi wyłącznie przez Claim/rejestrację (vornvex sama podaje link do swojej strony, weryfikacja przez API z tokenem strony za jej zgodą).
- Zero scrapingu, zero automatycznych wiadomości przez Messenger.

### 3.8 Klasyfikacja obecności (pkt 7)
`presence_class` na firmie/kandydacie: `WEBSITE_FACEBOOK`, `WEBSITE_ONLY`, `FACEBOOK_ONLY`, `NONE`, plus `presence_checked_at` i źródła. Klasyfikacja tylko na podstawie potwierdzonych dowodów (strona `confirmed` / strona FB zweryfikowana przez API lub claim).

### 3.9 Claim your business i samodzielna rejestracja (pkt 8)
- Strona firmy w katalogu linkaro.co.uk z przyciskiem „To moja vornvex”.
- Weryfikacja: link jednorazowy na e-mail w domenie firmy (najsilniejsza), alternatywnie kod wysłany na adres siedziby z CH lub ręczny przegląd. Bez weryfikacji brak edycji.
- vornvex uzupełnia: WWW, Facebook, telefon, zgodę na kontakt/audyt. Zgłoszenie trafia do LINKARO jako źródło `claim` z najwyższym zaufaniem po weryfikacji; istniejący `registration-sync` (skróty SHA-256) zostaje jako mechanizm dopasowania.
- Bezpieczeństwo: CSRF, limit prób, tokeny jednorazowe z wygasaniem, log w `activity_log`, brak ujawniania danych osobowych.

### 3.10 FACEBOOK ONLY → lead Tidyrow (pkt 9)
- Firmy `FACEBOOK_ONLY` z aktywną działalnością (CH active, nie dormant) = lead „nowa strona WWW”.
- Przekazywane do Tidyrow jako osobny typ (bez audytu strony; zamiast tego karta obecności: FB, branża, lokalizacja, konkurencja ze stronami w okolicy).
- Kontakt tylko kanałami zgodnymi z UK GDPR/PECR (e-mail firmowy z opt-out, z adnotacją źródła); auto_send pozostaje osobną decyzją.

### 3.11 Deduplikacja (pkt 10)
- Tabela `company_identity_keys(key_type, key_value, company_id, candidate_id, tidyrow_firm_id, source, created_at)` z unikalnością `(key_type, key_value)`; typy: `ch_number_norm`, `domain`, `facebook_page_id`, `linkaro_company_id`, `tidyrow_firm_id`.
- Każde nowe źródło najpierw szuka klucza; trafienie = scalenie dowodów, nie nowy rekord.
- Domena jako klucz tylko poza hostingami współdzielonymi i franczyzami (lista wyjątków), jak dziś.
- Tidyrow: synchronizacja dopasowuje także po `ch_number_norm` i domenie (dziś tylko firm_id) — rozwiązuje przypadki taltal / cormir (`local_verified` z id kandydata → późniejsza promocja). Zmiana w Tidyrow wymaga odmrożenia MVP (decyzja właściciela).

### 3.12 Bezpieczne skalowanie (pkt 11)
- Segment planner: kolejka segmentów (SIC × outward), ranking po wydajności (strony %, promocje %) z pilotów i bieżących wyników; zaczyna od 71111, potem segmenty o podobnym profilu.
- Twarde limity: kandydaci/dzień, Brave/dzień, CH/5 min, promocje/dzień, handover/dzień; każdy z wyłącznikiem w `app_settings`.
- Stany i bezpieczniki: max jeden aktywny job na segment, zatrzymanie przy 402/429/5xx, alarm, gdy % stron w segmencie < progu (segment wstrzymany automatycznie).
- Obserwowalność: dzienny raport (już istnieje workflow 8:00) rozszerzony o lejek: pobrane → po pre-filtrze → strona → potwierdzona → e-mail → promocja → Tidyrow.
- `auto_send` pozostaje oddzielony od pozyskiwania (pozyskanie nie wysyła nic).

### 3.13 Przekazanie do Tidyrow (pkt 12)
- Endpoint/eksport „verified feed”: tylko `confirmed` (lub claim zweryfikowany) z kluczami tożsamości, klasą obecności i dowodami.
- Tidyrow: zaplanowany sync z limitem dziennym i automatyczne `run` tylko dla nowych firm z feedu (dziś wszystko ręcznie).
- `local_verified` zostaje dla wyjątków; skrypt `detect-linkaro-promotion.ps1` staje się częścią synchronizacji.

### 3.14 Tidyrow Pricing Engine (pkt 13)
```
audyt (8 wymiarów + PageSpeed + fakty) → katalog problemów (reguły: np. LCP > 2,5 s, brak analityki,
landing < 300 słów, brak tel. klikalnego) → waga biznesowa → pakiet:
  • Quick Fix (wydajność + tracking)      • Growth (landing, CRO, leady, newsletter)
  • Rebuild (nowa strona)                 • New Website (FACEBOOK ONLY)
→ zakres (lista zadań z czasem) → cena (stawka × czas, progi pakietów, rabaty) →
raport Before/After: wynik obecny vs prognoza po wdrożeniu (symulacja ocen po naprawie problemów),
po realizacji – ponowny audyt i faktyczne „After”.
```
Wymaga: tabela reguł problem → zadanie → czas, cennik (decyzja właściciela), generator raportu (HTML/PDF), wersjonowanie scoringu (już jest `scoring_version`).

## 4. Kolejność wdrożenia

| Etap | Zakres | Ryzyko | Efekt |
|---|---|---|---|
| **0. Fundament danych** | `candidate_site_findings` (URL, dowody, wynik), trwały licznik Brave, `ch_number_norm`, `presence_class` (puste), metryki lejka | niskie (migracje addytywne) | zero utraty dowodów; mierzalność |
| **1. Jakość dopasowania** | warianty numeru CH, evidence scorer z dyrektorami CH, akronimy i nazwy handlowe, pełna nazwa na podstronach | niskie–średnie (testy na pilotach E–G jako zbiór złoty) | +strony bez nowych źródeł |
| **2. Ponowna ocena zaległości** | jednorazowy przebieg po 27 `unconfirmed_site` + `needs_review` + wybranych `no_site` (z limitem Brave) | niskie | szybki przyrost firm z już opłaconej puli |
| **3. Pre-filtr i kolejność źródeł** | profil CH (dormant), adresy biur rejestracyjnych, kolejność: znany URL → zgadywanie → OSM → Brave; 1 zapytanie Brave | niskie | ~2× więcej kandydatów z tego samego budżetu |
| **4. Segment planner i bezpieczniki** | kolejka segmentów, limity dzienne, auto-wstrzymanie słabych segmentów, raport lejka | średnie | regularność, skala setek/mies. |
| **5. OSM bulk** | import ekstraktu, indeks lokalny, OSM jako źródło URL i nowych firm | średnie | darmowe URL-e, firmy spoza CH |
| **6. Tożsamość i handover** | `company_identity_keys`, verified feed, sync Tidyrow po CH/domenie (odmrożenie MVP) | średnie | brak duplikatów, przepływ ciągły |
| **7. Claim / rejestracja** | strona firmy, weryfikacja domeną, dane od firm (WWW, FB) | średnie–wysokie (publiczne, bezpieczeństwo) | najlepsza jakość danych, FB legalnie |
| **8. Facebook Graph API** | po pozytywnej bramce wykonalności Meta | wysokie (dostęp, polityki) | segment FACEBOOK ONLY |
| **9. Pricing Engine** | reguły, pakiety, cennik, Before/After | niskie technicznie, decyzje biznesowe | monetyzacja audytów |
| **10. Skala tysięcy** | wyższy plan Brave lub większy udział OSM/claim, równoległość z limitami | zależne od budżetu | tysiące firm |

## 5. Największy wzrost przy najmniejszym ryzyku

1. **Warianty numeru CH + evidence scorer z dyrektorami CH + nazwy handlowe/akronimy (etapy 0–1).** Czysta logika i testy, bez nowych zewnętrznych usług. Na pilotach: treycor, QRAS i cormir zostałyby potwierdzone → pilot G: 3/5 zamiast 1/5.
2. **Zmiana kolejności źródeł + pre-filtr (etap 3).** Ten sam budżet Brave obsłuży ~2× więcej kandydatów, a uśpione spółki i biura rejestracyjne nie zużyją zapytań (pilot F: 4/5 takich firm).
3. **Ponowna ocena zaległości (etap 2).** 27 `unconfirmed_site` + przegląd w kolejce — przyrost bez nowego discovery.
4. **Segment planner zaczynający od architektów (71111) i branż o podobnym profilu (etap 4).** Wybór segmentów o wysokiej wydajności zamiast losowych SIC.

Odkładamy na później (wyższe ryzyko lub zależność od decyzji zewnętrznych): Facebook Graph API (dostęp Meta), Claim (publiczny formularz), skala tysięcy (budżet Brave).

## 6. Decyzje właściciela potrzebne przed wdrożeniem
- akceptacja kolejności etapów i progów scorera;
- budżet Brave (obecnie ~900 zapytań/mies.);
- odmrożenie Tidyrow MVP dla synchronizacji po CH/domenie (etap 6);
- czy i kiedy składać wniosek o dostęp do Meta Graph API;
- cennik i pakiety Pricing Engine.

## Status wdrożenia (10.12.2026, po pracy nocnej)

| Etap planu | Stan |
|---|---|
| Dowody stron (018), licznik Brave (019), rejestr tożsamości (020) | migracje gotowe, przetestowane na kopii i świeżej bazie, **wstrzymane** |
| Scorer punktowy v2, numer CH, warianty nazwy, filtr wstępny, resolver źródeł | kod + testy w `api/src/growth/`; nie podpięty do automatycznej promocji |
| Ponowna ocena kandydatów | CLI dry-run (offline / `--fetch` bez Brave) |
| Facebook, Claim, Pricing | tylko specyfikacje w `docs/` |

Szczegóły, wyniki i decyzje: `OVERNIGHT-GROWTH-V2-REPORT.md`.