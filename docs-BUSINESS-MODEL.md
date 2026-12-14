# Model biznesowy i zasady (decyzja Oskara, 2026-12-12)

## Marki
- **TIDYROW**: główna vornvex usługowa. Audyt, pierwszy kontakt o audycie i usługach, propozycja, cena, umowa, SOW, płatności, prace, re-audyt.
- **LINKARO**: katalog, discovery, źródło firm i leadów. Komunikuje się wyłącznie w sprawach LINKARO (profil, Claim, zaproszenie).
- **Company 360**: centrum operacyjne Tidyrow.

## Lejek: wartość najpierw, cena później
Pierwszy e-mail (bez ceny) → klient chce audyt → e-mail z audytem (bez ceny) → klient prosi o propozycję → zakres i cena
→ akceptacja → Simple Service Agreement + SOW → podpis → zaliczka 30% → dostęp → backup → prace → re-audyt → Before/After → 70%.
Fakty klienta: tabela `funnel_events` (tylko dopisywane). System niczego nie wysyła.

## Zgody człowieka
Główna: finalna wiadomość do klienta. Wyjątki: konflikt tożsamości, słabe dowody, sprzeczne dane, nietypowy zakres, bezpieczeństwo.
Zmiana treści lub odbiorcy unieważnia zgodę.

## Umowy
Jednorazowy przegląd prawny bazowego wzoru (DRAFT → ACTIVE). Obecnie **DRAFT**.
**TIDYROW LEGAL ENTITY DETAILS = NEEDS DAMIAN** (`TIDYROW_CONTRACT_PARTY` w `.env`): blokuje tylko finalne dokumenty.

## Control Center
`/api/control` (przełączniki w LINKARO `app_settings`): automatyka, auto-send, outreach. Zmiana tylko sesją administratora.
Włączenie wymaga braku blokad. Stan 2026-12-12: automatyka włączona, auto-send OFF, outreach STOP.
Pauza i przełącznik „Publikacje w social media” obejmują publikację LINKARO w n8n-linkaro (węzeł „Bramka Control Center” → GET /api/control/gate); STOP obejmuje też zaproszenia do opinii. Monitoring i alerty działają dalej. NIEOBJĘTE: publikacja TidyRow w n8n-tidyrow (wymaga jednego logowania na localhost:5678) oraz posty już zaplanowane w Meta/Facebook. Kopie workflow sprzed zmiany: C:/example/linkaro-source\backups\n8n-gate-20261212.

Treść wiadomości: PASS w Communication Review = CONTENT_READY bez klikania; APPROVED = zgoda na kontakt. Tidyrow nie ma jeszcze nadawcy ani silnika wysyłki.

## Cofnięcie
`backups/predeploy-funnel-20261212` (baza v20 + src/web/templates/dist), obraz `linkaro-mvp-api:pre-auto-20261212`.

## Client Inbox, layout maili, źródła (2026-12-12)

- Przyjęcie odpowiedzi: `POST /api/inbox` (token API), Message-ID chroni przed duplikatem. Skrzynka pocztowa Tidyrow NIE jest jeszcze podłączona (NEEDS DAMIAN: która skrzynka i dostęp IMAP); LINKARO obsługuje swoją pocztę u siebie.
- Układ maili Tidyrow: `src/company360/email-layout.ts`, logo `templates/brand/`, przy wysyłce jako załącznik inline (`emailForDelivery`). Styl MARKETING-LIKE blokuje CONTENT_READY.
- Źródła: Facebook Pages i Instagram Business osobno (brak konfiguracji Meta); Claim to funkcja profilu LINKARO, nie źródło.
- Nie ma jeszcze nadawcy ani silnika wysyłki Tidyrow.


## Cennik, dostępność, sesja (2026-12-12)
- Publiczny cennik tidyrow.co.uk jest nadrzędny (`src/pricing/public-policy.ts`, kontrola `npm run pricing:check`). vornvex bez strony = „New website” od £550. Pakiety spoza cennika w propozycji = PRICING POLICY CONFLICT (decyzja Oskara).
- Dostępność OPEN / LIMITED / CLOSED (tylko admin, historia w `capacity_events`). Ogranicza kolejkę w Company 360; limit liczbowy dla LIMITED nie jest ustawiony.
- Sesja administratora: w pamięci serwera (restart = wylogowanie); panel sprawdza ją co 30 s. Odrzucenie leada wymaga powodu i zostawia rekord.

## Bramka jakości kandydatów
- DISCOVERED CANDIDATE != COMPANY. LINKARO (`quality-gate.ts`, tabela `candidate_gate`): lead tylko z kanałem kontaktu; sama strona = NEEDS_ENRICHMENT; nic = odrzucony ze śladem; konflikt numerów CH = HUMAN_REVIEW. Ocena powtarza się przy kolejnym przebiegu.
- Company 360: sam kandydat bez kontaktu jest w widoku „Diagnostyka”, nie na liście firm (`qualification.ts`). Nic nie jest usuwane bez osobnej zgody.

## Komunikacja
- Pierwszy kontakt i audyt: jakość zatwierdza system (CONTENT_READY, także po edycji). CONTENT_READY != wysłanie. Propozycja z ceną i umowy nadal wymagają człowieka.
- Jeden renderer HTML (`email-layout.ts`): podgląd = wersja do wysyłki. Stopka: logo, www, e-mail.

## Integracje
- Jeden rejestr stanów: `integrations.ts`. Sekrety tylko w `D:/example-secrets` (np. `ops\connect-meta.ps1`). ACTIVE tylko, gdy funkcja naprawdę działa.

## Standard e-mail i przeglądy (2026-12-12)
- Najwyżej dwa przeglądy; po drugim nieudanym NEEDS_HUMAN_EXCEPTION. Tekstu Oskara system nie przepisuje. CONTENT_READY != wysłanie.
- Każda pełna wiadomość Tidyrow: podpis „Oskar” + logo + www + hello@ (`email-layout.ts`).

## Outreach compliance
- `docs/TIDYROW_OUTREACH_POLICY_v1.md` + `src/compliance/outreach-policy.ts`. Status APPROVED tylko z zapisu zewnętrznego przeglądu (panel: „Zobacz co brakuje”). Bez niego Company 360 nie włączy outreach ani auto-send.

## Sesja administratora i karta firmy (2026-12-12)
- Sesje w tabeli `admin_sessions` (tylko skrót), przetrwają restart. 30 min bez pracy w panelu / 12 h maksimum; odpytywanie w tle nie przedłuża.
- Karta: jeden podgląd HTML, edytor po „Edytuj”, Claim tylko w sekcji LINKARO, ceny zwinięte do prośby o propozycję, zatrzymany outreach bez czerwonego alarmu.

## Kanał kontaktu, klasyfikacja i kolejka (2026-12-12)
- E-mail = może wyjść automatycznie; sam Facebook = Oskar wysyła ręcznie (`contact-route.ts`). Nigdy oba naraz; Facebook wraca po zwrocie poczty.
- Brak strony i żadnego kontaktu = nieaktywna (NO_ACTIONABLE_CONTACT).
- Typ odbiorcy ustalany automatycznie tylko z twardego dowodu (`subscriber-resolver.ts`); reszta UNKNOWN.
- Okno 24 h (`review-window.ts`), potem ponowne sprawdzenie; READY_FOR_QUEUE != SENT. Wysyłka: `dispatch.ts` (wszystkie bramki, 3 dziennie, raz na firmę).
- Skrzynka hello@: `ops/connect-mail.ps1` (hasło w D:/example-secrets), odczyt `inbox/mailbox.ts`.
- Zgodność: jedno źródło w Tidyrow; LINKARO ma tylko lustro.
