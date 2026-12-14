# Growth v2 – „Claim your business” (PROJEKT, bez publicznego formularza)

Stan: 10.12.2026. Nic nie zostało opublikowane ani wdrożone.

## Cel

vornvex sama potwierdza swoją tożsamość i dane (strona WWW, Facebook, e-mail, telefon). To najmocniejszy dowód tożsamości i jednocześnie zgoda na kontakt – zastępuje zgadywanie tam, gdzie scorer kończy na PROBABLE (np. cormir, QRAS).

## Przepływ

1. **Wejście:** link z audytu Tidyrow („To Twoja vornvex? Potwierdź dane”) albo wyszukiwarka po numerze CH / nazwie na stronie Tidyrow.
2. **Identyfikacja:** wybór rekordu po numerze CH (rejestr tożsamości, `company_identity_keys`). Bez numeru – tylko nazwa + kod pocztowy, wynik „do weryfikacji”.
3. **Weryfikacja kontroli nad firmą** (jedna z):
   - kod wysłany na e-mail **w domenie potwierdzonej strony** (np. `@treycor.fictional`),
   - plik/meta-tag na stronie WWW (jak weryfikacja domeny),
   - (później) logowanie przez Facebook Login z uprawnieniem do zarządzanej Page – tylko oficjalny Facebook Login.
   Darmowa skrzynka (gmail/outlook) **nie** potwierdza kontroli; trafia do przeglądu człowieka.
4. **Dane od firmy:** adres strony, Page FB, e-mail kontaktowy, telefon, zgoda marketingowa (osobny checkbox, nie zaznaczony domyślnie).
5. **Zapis:** `candidate_site_findings (source = manual, level = confirmed)` po weryfikacji; klucze w `company_identity_keys (source = 'claim')`. Rekord w `companies` tylko przez istniejącą ścieżkę promocji (z deduplikacją po numerze CH).
6. **Tidyrow:** zgłoszenie przypina audyt do `companies.id` (patrz GROWTH-V2-IDENTITY-AND-TIDYROW.md), nigdy nie tworzy drugiej firmy.

## Bezpieczeństwo

- Formularz za CSRF tokenem, rate limit per IP i per numer CH, CAPTCHA zgodna z RODO (np. Turnstile) – decyzja właściciela.
- Kody jednorazowe 6 cyfr, ważne 15 min, max 5 prób; skrót kodu w bazie, nie kod.
- Brak ujawniania, czy dany e-mail/vornvex istnieje w bazie (jednolite komunikaty).
- Dane osobowe: minimalny zakres, polityka prywatności, okres retencji – decyzja właściciela/prawnika.

## Model danych (przyszła migracja, nie teraz)

`business_claims (id, identity_id, ch_number, method, contact_email_hash, status pending|verified|rejected|expired, consent_marketing bool, created_at, verified_at)` + powiązanie z `company_identity_keys`.

## Decyzje właściciela

1. Gdzie formularz (tidyrow.co.uk vs linkaro) i w jakim języku/brandingu.
2. Czy zgoda marketingowa ma być zbierana w tym samym kroku.
3. Treść polityki prywatności i okres przechowywania.
