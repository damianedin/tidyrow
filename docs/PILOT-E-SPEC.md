# Pilot kroku E: specyfikacja (NIE URUCHOMIONY)

Status: specyfikacja do zatwierdzenia. Nic z tego dokumentu nie zostało wykonane.
Data: 2026-12-09. Zakres: LINKARO Growth, krok E. Silnik Tidyrow Audit, dashboard, n8n, mailing, oferty i CRM: bez zmian.

## 1. Parametry pilota

| Parametr | Wartość |
|---|---|
| Źródło | Companies House (`source = companies_house`) |
| Branża | **SIC 86230** (praktyki stomatologiczne), tylko ten kod |
| Region | `region_filter = "Scotland"` (dopasowanie tekstowe po stronie LINKARO) |
| Cel (`target_count`) | **10** kandydatów |
| Zleceń | 1 |
| Dostawca wyszukiwania | **Brave** (ma pierwszeństwo w kodzie, gdy istnieje klucz; Tavily jest wyłączony) |
| Audyt nowych firm | dopiero po osobnej zgodzie, po imporcie `local_verified` lub promocji w LINKARO |

## 2. Uzasadnienie wyboru branży (86230)

Kryteria zlecone: prawdopodobieństwo własnej strony, jakość dopasowania strony do firmy, małe ryzyko limitu Companies House.

- **Ryzyko limitu CH (twarde dane):** pula UK to 28 542 aktywnych firm (najmniejsza spośród mocnych kandydatów; księgowi 69201 to 85 827, elektrycy 115 899). Wcześniejsze zlecenia dla Szkocji pobierały 38–127 rekordów na 10 kandydatów (SIC 43220: 38, 43210: 54, 81210: 119, 81300: 127). Dla 86230 oczekuję ok. 40–200 rekordów, czyli 1–2 stron po 100, a limit wynosi 10 000. Błąd HTTP 500 pojawił się dopiero przy 10 000 pobranych rekordów w zleceniu na 4 SIC naraz.
- **Szansa na własną stronę (hipoteza, brak własnej próby dla 86230):** praktyka stomatologiczna jest firmą przyjmującą pacjentów, więc strona jest prawdopodobna; nazwy praktyk są zwykle opisowe, co sprzyja zgadywaniu domen i dopasowaniu. Dla porównania zmierzone sprzątanie (81210): 298 kandydatów, 12% ze znalezioną stroną, 2,3% audytowalnych.
- **Jakość dopasowania (ryzyka):** część spółek to jednoosobowe spółki dentystów (`Dr X Ltd`) bez strony i grupy kapitałowe sieci; reguła `confirmed` w LINKARO wymaga nazwy i numeru spółki w odległości do 160 znaków, więc strona praktyki bez numeru spółki w stopce trafi do `unconfirmed_site` (decyzja ręczna, jak w krokach C i D).
- **Dlaczego nie inna branża:** o kolejności zdecydowały dane o puli i ryzyku CH, a nie dane o skuteczności, bo takich danych dla żadnej branży poza sprzątaniem nie ma. Pilot ma tę lukę wypełnić.

Plan awaryjny: jeśli 86230 da poniżej 10% kandydatów ze znalezioną stroną, kolejny pilot (osobna zgoda) to księgowi 69201.

## 3. Założenia o oczekiwanym wyniku

| Miara | Oczekiwanie | Uwaga |
|---|---|---|
| Pobrane rekordy z CH | 40–200 | do 2 stron po 100 |
| Kandydaci utworzeni | 10 | cel zlecenia |
| Ze znalezioną stroną | 2–4 | hipoteza 20–40% |
| Audytowalne (HIGH/MEDIUM po ręcznej weryfikacji) | 1–3 | hipoteza 10–30% |

10 kandydatów nie wystarcza do oszacowania skuteczności (np. 2 z 10 oznacza przedział ufności 95% ok. 3–56%). Pilot sprawdza **mechanikę i ryzyka**, a skuteczność dopiero pierwsza partia (150).

## 4. Zasady bezpieczeństwa

1. Żadnych zmian w kodzie LINKARO ani w Tidyrow Audit. Zlecenie tworzone istniejącym endpointem `POST /api/discovery/jobs` (rola admin), uruchamiane przez `POST /api/discovery/run` i `POST /api/enrichment/run` (token ingest), ręcznie, nie przez n8n.
2. n8n: bez uruchamiania workflowów. Plik `discovery-daily-job.json` ma `active: false`; dla `discovery-companies.json` i `enrichment-contacts.json` flaga nie jest zapisana w pliku, a stan w bazie n8n nie był sprawdzany (do sprawdzenia przed startem, tylko odczyt).
3. Wysyłka: `auto_send` w `app_settings` ma wartość `enabled: false`. Przed i po pilocie sprawdzić, że nadal `false`. Pilot nie dotyka mailingu; awansowane firmy z e-mailem są jedynie rekordami w bazie.
4. Brave: licznik miesięczny jest w pamięci procesu API (limit 900 zapytań, reset po restarcie API); limit wydatków 0 USD ustawia się w panelu Brave i nie da się go stąd zweryfikować, więc właściciel potwierdza go przed startem. Zużycie w pilocie szacuję na ≤ 30 zapytań (zmierzyć i zapisać); przerwanie przy przekroczeniu 60.
5. Osierocone kandydaty: pobieranie do wzbogacania dotyczy tylko zleceń w stanie `queued`/`running`. Cztery obecne `pending` należą do zlecenia `failed` i pilot ich nie ruszy; po pilocie ich liczba ma wciąż wynosić 4.
6. Nic nie usuwam i nie zmieniam statusów ręcznie.

## 5. Kroki (po zatwierdzeniu)

0. **Stan wyjściowy (odczyt):** liczby w `discovery_jobs`, `discovery_candidates` (wg statusów), `companies`; `auto_send`; 4 kandydatów `pending`; stan workflowów w n8n; kopia `audit.sqlite` nie jest potrzebna (pilot nie zmienia Tidyrow Audit).
1. Potwierdzenie przez właściciela: limit wydatków Brave = 0 USD ponad kredyt.
2. Utworzenie 1 zlecenia (SIC 86230, region Scotland, cel 10).
3. `discovery/run` w wywołaniach po `max_pages = 2` (po każdym sprawdzam stan zlecenia).
4. `enrichment/run` (`batch_size` małe), aż `pending = 0` dla tego zlecenia.
5. Powtórzenie `discovery/run`, aż zlecenie ma status `completed` (to ono zamyka kandydatów).
6. Raport (patrz niżej). Ręczna weryfikacja znalezionych stron i pakiet importu jak w krokach C i D: osobna zgoda na każdy import i każdy audyt.

## 6. Kryteria sukcesu (mechanika)

- Zlecenie kończy się `completed`, `pending = 0` dla jego kandydatów, 4 starych `pending` bez zmian.
- Pobrane rekordy z CH ≤ 500; brak HTTP 429/500; brak statusu `failed`.
- `auto_send` nadal `false`; nie zmieniły się dotychczasowe firmy (liczba i wartości ich pól) ani żaden audyt w Tidyrow Audit.
- Zużycie Brave ≤ 60 zapytań.

## 7. Kryteria decyzji po pilocie

| Wynik | Decyzja |
|---|---|
| ≥ 2 audytowalne firmy z 10 i mechanika OK | iść do partii 1 w tej branży |
| 1 audytowalna | iść do partii 1, ale dodać drugą branżę (księgowi 69201) |
| 0 audytowalnych, ale strony znalezione (problem z potwierdzeniem) | przeanalizować powód odrzuceń przed partią 1 |
| 0 stron znalezionych | zmiana branży (księgowi 69201), bez partii 1 w 86230 |
| Jakikolwiek warunek mechaniki niespełniony | stop, raport, brak dalszych przebiegów |

## 8. Warunki przerwania

- HTTP 429 lub 500 z Companies House: stop bez ponawiania.
- Zlecenie przekracza 500 pobranych rekordów bez osiągnięcia 10 kandydatów: stop (filtr regionu zbyt rzadki).
- Brave zatrzymany (402/429) lub zużycie > 60 zapytań: stop.
- Cokolwiek nieoczekiwanego w `app_settings`, w firmach lub kolejce wysyłki: stop.

## 9. Wycofanie

Zlecenie można anulować (`cancelled_by_owner`, jak wcześniej). Kandydaci `no_site` są nieszkodliwi; ewentualne awansowane firmy przy `auto_send = false` także. Usuwanie czegokolwiek tylko na wyraźną zgodę.

## 10. Raport po pilocie

Liczba pobranych rekordów, liczba kandydatów wg statusów, zużycie Brave, liczba firm ze stroną (z oceną każdej: APPROVE/REVIEW/REJECT), potwierdzenia z pkt 6, rekomendacja zgodna z pkt 7.
