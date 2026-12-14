# Final audit 2026-12-12: uzupełnienia

## Decyzja architektoniczna: regularne publikacje social są niezależne od Company 360

To nie jest błąd. Outreach STOP, auto-wysyłka OFF i pauza automatyki nie zatrzymują postów na własnych kanałach Tidyrow i LINKARO. Wcześniejsza pozycja HIGH „CONTROL CENTER SOCIAL MASTER SWITCH NOT ENFORCED” jest wycofana.

Przełącznik „Publikacje social media” zostaje: czyta go tylko n8n-linkaro (`GET /api/control/gate`, `publish` = sam ten przełącznik). n8n-tidyrow i zadanie 18:00 go nie czytają.

Publikatory wstrzymane ok. 23:05 i przywrócone tego samego wieczoru w tych samych wersjach; w przerwie nic nie miało terminu.

| Publikator | Stan |
|---|---|
| n8n-linkaro (08:00–20:00; źródło: linkaro.co.uk) | aktywny; publikował 11.12 i 12.12 o 08:00; bramka od 12.12 ok. 21:00 UTC, pierwszy przebieg z nią 13.12 |
| n8n-tidyrow (10:00) | aktywny; token przyjęty; najbliższy zatwierdzony post 13.12 |
| Zadanie Windows `Social-kolejka-1800` | włączone, ale PROBLEM: oba tokeny wygasły 2026-12-05, nic nie publikuje |

## Gotowość kontaktu i auto-wysyłki (naprawione)

Problem: „Kontakt z klientami” i „Automatyczna wysyłka” otwierały to samo duże okno z danymi do umów, polityką i formularzem.

- Osobne małe okna; polityka i formularz dopiero po „Otwórz Outreach Policy”.
- Dane prawne do umów i faktur nie są częścią gotowości kontaktu ani wysyłki (zostają przy umowie).
- Jedyna otwarta globalna blokada: zatwierdzenie Outreach Policy v1.
- Kwalifikacja per vornvex (test): nierozstrzygnięta vornvex nie wstrzymuje pozostałych.
- STOP nie blokuje już ustawienia auto-wysyłki; każda wysyłka i tak wymaga obu przełączników.
- Klasyfikacja: nowa reguła nazwa + kod pocztowy (wpisana do polityki). Stan: 43 kwalifikujące się, 180 pomijanych, 0 zablokowanych.

## Skrzynka hello@

MAILBOX / SMTP / IMAP / CLIENT INBOX: READY. Punkt startu odbioru: 2026-12-12T23:05:02Z; starsza poczta jest mijana po godzinie dostarczenia (`src/inbox/mailbox.ts`).

## Cofnięcie zmian z tego wieczoru

Pliki sprzed zmian: `data/before-autosend-ux/` i `data/mailbox.ts.before-since-fix`.
