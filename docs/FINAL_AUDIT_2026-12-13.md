# Audyt 13.12.2026 (zastępuje uzupełnienia z 12.12)

AUTO-SEND = OFF, OUTREACH = STOP, 0 wysłanych wiadomości, 0 zapisów akceptacji polityki. Rollback: `ROLLBACK_CHECKPOINT.md`.

| Obszar | Status | Stan |
|---|---|---|
| Rollback checkpoint | FIXED | tag `checkpoint-20261213` w obu repo, bundle na C:, świeże kopie baz |
| Skrzynka hello@ | DONE | SMTP i IMAP działają, odbiór co 5 min |
| Client Inbox | DONE | klasy, dedupe, wątek także po naszych automatycznych wiadomościach, zwrot przypisany tylko do firmy, do której pisaliśmy; prawdziwej odpowiedzi jeszcze nie było |
| Lejek e-maili | FIXED | audyt, propozycja i proste odpowiedzi mają ścieżkę wysyłki (testy; nic nie wyszło naprawdę) |
| Okno 24 h | FIXED | także email z audytem; odpowiedzi po 24 h, „ZAŁATWIONE” je zatrzymuje |
| Widok i podpis e-maila | DONE | edytor dopiero po „Edytuj”; pod stopką linia o prywatności |
| Bramka Discovery | PARTIAL | kandydaci i nowe leady bez kontaktu nie wchodzą na listę; wzbogacanie z innych źródeł robi LINKARO tylko dla kolejki, masowego Brave nie uruchamiałem |
| DRY RUN bazy | DONE | 650: KEEP 223, NEEDS REVIEW 17, SAFE 410 (405 już ukrytych, 5 widocznych); `DRY_RUN_CLEANUP_2026-12-13.csv` |
| Odrzuć / Nie kontaktuj / Usuń | FIXED | znaczniki, nic nie jest kasowane; usunięcie wymaga przepisania nazwy i braku historii |
| Bez strony | DONE | bez „Rescue” |
| Facebook | DONE | ręcznie; bez zgody tylko do spółki potwierdzonej w rejestrze (PECR) |
| E-mail → Facebook | FIXED | działa też dla firm ze stroną |
| Social automation opportunity | FIXED | notka w karcie firmy z profilem; aktywności profilu nie mierzymy |
| Cennik | NEEDS DAMIAN | publiczne ceny zgodne; pakiety Protect–Rescue (£249–£1,495) nie są w cenniku i wymagają decyzji |
| Cena w lejku | DONE | bez ceny do prośby o propozycję |
| Klasyfikacja odbiorców | PARTIAL | 51 CORPORATE, 171 UNKNOWN (mają e-mail); UNKNOWN blokuje tylko siebie |
| Bramki globalne / per vornvex | DONE | globalne: polityka, privacy notice, przełączniki, skrzynka, godziny |
| Outreach Policy | NEEDS DAMIAN | czeka na Twoją akceptację; zewnętrzny przegląd opcjonalny |
| Gotowość auto-send | DONE | nowa blokada: privacy notice nieopublikowana |
| Control Center | PARTIAL | układ z 12.12; dziś nie sprawdzony na żywo (sesja administratora wygasła) |
| Publikacje social | NEEDS DAMIAN | LINKARO opublikował 13.12 o 08:00; TidyRow FB (10:00) działał do 12.12, dzisiejszy przebieg nie sprawdzony; Social-kolejka-1800 nie publikuje (tokeny wygasły 5.12) |
| Umowa 30/70 | NEEDS DAMIAN | działa; wzór czeka na przegląd prawny |
| Backup | DONE | kopie zdrowe; przełączenia D: → C: nie robiłem |

Kompletność: 17 z 23 obszarów zamknięte i sprawdzone (74%). PARTIAL i NEEDS DAMIAN nie liczą się jako zrobione.

## Naprawione poza listą

- Pobieranie obcych stron łączy się tylko ze sprawdzonym adresem (DNS rebinding); zablokowane dodatkowe zakresy IPv6.
- Adres Facebooka musi być prawdziwym hostem Facebooka.

## Czeka na Oskara

1. Akceptacja polityki: Control Center → Kontakt z klientami → Otwórz Outreach Policy.
2. Zgoda na dodanie sekcji z `TIDYROW_PRIVACY_NOTICE_v1.md` na tidyrow.co.uk/privacy/. Bez niej pierwszy kontakt nie wyjdzie.
3. Czy pakiety Protect–Rescue (£249–£1,495) nadal są usługami?
4. Czy zdjąć z listy 5 pustych leadów (m.in. LLRH LTD)?
5. Sprawdzić opłatę ICO (data protection fee).
6. Przegląd prawny wzoru umowy.
7. Odnowić tokeny dla Social-kolejka-1800.
8. Przed publikacją privacy notice potwierdzić zawarte w niej fakty (m.in. że pocztę czytasz w Gmailu).

## Poprawki po recenzji (13.12)

- Ostrzeżenie przy propozycji trafiło wcześniej do przycisków leada i psuło „Zatwierdź”; przeniesione na karty propozycji, przycisk leada sprawdzony.
- Akceptacja obejmuje teraz politykę razem z LIA (wspólny skrót).
- Sprawdzenie privacy notice blokuje także wiadomości następcze.

## Zauważone, nie ruszane

`LINKARO 6 - raport tygodniowy` w n8n-linkaro zakończył się błędem 7.12.
