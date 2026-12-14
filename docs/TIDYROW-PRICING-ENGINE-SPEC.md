# Tidyrow Pricing Engine – SPECYFIKACJA (bez uruchamiania na klientach)

Stan: 10.12.2026. Brak kodu i brak ofert. Silnik nie był uruchamiany na żadnej firmie.

## Przepływ

**AUDIT → problemy → realny zakres → pakiet → cena „od” → oferta → Before/After**

Cena **nie** wynika z samego wyniku punktowego. Wynik wybiera pakiet startowy; zakres prac (problemy z audytu) może pakiet podnieść lub obniżyć.

## 1. Pakiety startowe (wg wyniku audytu Tidyrow)

| Wynik | Pakiet | Cena od |
|---|---|---|
| 0–39 | Rescue | £1,495 |
| 40–54 | Rebuild | £995 |
| 55–69 | Growth | £795 |
| 70–84 | Optimise | £495 |
| 85–100 | Protect | £249 |

Granice są włącznie (39 → Rescue, 40 → Rebuild). Wynik spoza zakresu albo brak audytu = brak wyceny.

## 2. Problemy → zakres

Zakres liczony z listy problemów audytu (findings), nie z punktów. Każdy problem ma kategorię i rodzaj pracy:

| Kategoria | Przykłady problemów | Rodzaj pracy |
|---|---|---|
| Wydajność | LCP > 4 s, CLS, ciężkie obrazy | optymalizacja / przebudowa szablonu |
| Dostępność techniczna | brak HTTPS, błędy 4xx/5xx, brak mobile | naprawa / przebudowa |
| SEO techniczne | brak title/meta, brak schema, brak sitemap | konfiguracja |
| Treść i konwersja | brak CTA, brak danych kontaktowych, brak NAP | treść / UX |
| Zaufanie | brak polityki prywatności, stary copyright, brak numeru CH | uzupełnienie |

Reguły korekty pakietu (propozycja do zatwierdzenia):
- **w górę o jeden poziom**, gdy jest ≥ 1 problem „blokujący” (brak HTTPS, strona nie działa na mobile, krytyczne błędy serwera) albo platforma wymaga migracji (np. przestarzały CMS bez aktualizacji);
- **w dół o jeden poziom**, gdy wszystkie problemy są konfiguracyjne (meta, schema, polityki) i nie ma problemów wydajności;
- nigdy więcej niż jeden poziom różnicy względem pakietu z wyniku – większa rozbieżność = przegląd człowieka.

## 3. Cena „od” i oferta

- Oferta zawsze podaje cenę **„od”** wybranego pakietu i listę konkretnych problemów z audytu, które obejmuje.
- Ostateczna cena wymaga rozmowy/przeglądu zakresu; silnik nie wystawia wiążącej ceny.
- Waluta GBP; czy ceny zawierają VAT – **decyzja właściciela**.

## 4. Before/After

- „Before” = zamrożony audyt (identyfikator audytu, data, wynik, PageSpeed, LCP), niezmieniany po ofercie.
- „After” = nowy audyt po wdrożeniu, tą samą metodą (MVP Tidyrow jest zamrożone – metoda musi być ta sama, inaczej porównanie jest nieważne).
- Raport pokazuje zmianę wyniku i rozwiązane problemy; bez obietnic wyników sprzedażowych.

## 5. Interfejs (projekt)

```
priceAudit(audit: { score: number; findings: Finding[]; auditId: string }) →
  { basePackage, adjustedPackage, priceFrom, adjustments: [{ rule, direction, reason }], requiresHumanReview: boolean }
```

Funkcja czysta, bez dostępu do sieci i bez zapisu. Wymagane testy przed użyciem: granice 39/40, 54/55, 69/70, 84/85; korekta w górę/w dół; limit jednego poziomu; brak audytu.

## 6. Czego NIE robimy

- Brak mailingu i ofert, brak uruchomienia na istniejących 70 audytach.
- Wyniki istniejących audytów Tidyrow nie są zmieniane.

## Decyzje właściciela

1. Ceny netto czy brutto (VAT).
2. Lista problemów „blokujących”.
3. Czy pakiet Protect (abonament?) ma cenę jednorazową czy miesięczną.
