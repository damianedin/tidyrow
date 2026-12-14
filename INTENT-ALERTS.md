# Intent Alerts (12.12.2026)

Rozszerzenie Skrzynki intencji w Company 360. **AUTO SOCIAL POSTING = OFF** (brak kodu publikującego).

## Działa
- Wklejenie posta (komputer lub telefon po włączeniu dostępu) → `HIGH_INTENT` / `POSSIBLE_INTENT` / `NOT_RELEVANT` → odpowiedź en-GB zależna od potrzeby → Communication Review → Twoja decyzja.
- Zgoda na odcisk treści; edycja = `APPROVAL_STALE`; dziennik `intent_decisions` tylko dopisywany (baza v17).
- Po zgodzie: KOPIUJ ODPOWIEDŹ, OTWÓRZ POST, `MANUAL_ACTION_REQUIRED`; „opublikowane” tylko po Twoim kliknięciu, potem `MANUAL_CHECK_REQUIRED` / `RESPONSE_RECEIVED`.
- Dedupe po adresie posta albo treści; vornvex tylko przez jawne powiązanie z karty.
- „PILNE · HIGH INTENT” w Moich zadaniach.

## Źródła
Żadne nie jest odpytywane: **system sam nie wykrywa postów**. Wszystkie w trybie MANUAL. Grupy FB: brak API. Własna strona FB: uprawnienia niezweryfikowane. Reddit: klucz aplikacji. X: płatne API.

## Telefon – parowanie tylko do Intencji (12.12.2026, prywatny Tailscale, bez Funnel)
Adres: `https://intent-host.example:8443/intent`.

1. Telefon: aplikacja Tailscale włączona.
2. Komputer: Company 360 → Intencje → **Połącz telefon** → zeskanuj QR aparatem.
3. Telefon: **Włącz powiadomienia** → **Testowy alert**.

- Telefon widzi wyłącznie stronę Intencji: podgląd sygnału i odpowiedzi, Zatwierdź / Edytuj / Odrzuć / Odłóż, Kopiuj, Otwórz post, oznaczenie publikacji i odpowiedzi. Dodawanie sygnałów tylko na komputerze. Wszystko inne: 403.
- Parowanie: jeden telefon, przypięte do jego adresów Tailscale, ważne 90 dni (30 dni bez użycia wygasza), przetrwa restart serwera. Nowe parowanie zastępuje stare. Ponowna instalacja Tailscale = nowe parowanie.
- Unieważnienie: Company 360 → Intencje → **Unieważnij** (usuwa też powiadomienia telefonu).
- Powiadomienia: Web Push, tylko numer sygnału i potrzeba. Klucz `data\\vapid.json`.
- **PC wyłączony, uśpiony albo usługa stoi = brak dostępu** (to nie jest 24/7).
- Wyłączenie całości: `tailscale serve --https=8443 off`, usunąć `C360_PUBLIC_ORIGIN` z `.env`, restart zadania „Tidyrow - serwer”.

## Cofnięcie wdrożenia
`C:/example/tidyrow-source\backups\predeploy-intent-20261212` (src, web, dist, package.json, audit.sqlite v16).


Przed parowaniem (baza v18): `backups\\predeploy-pairing-20261212`. Przed dostępem z telefonu (v17): `backups\\predeploy-phone-20261212`.
