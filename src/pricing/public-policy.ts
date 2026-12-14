/**
 * PUBLICZNY CENNIK TIDYROW: jedno źródło cen „od” dla nowych szans. Lustro strony tidyrow.co.uk (odczyt, nie zapis).
 * Zgodność ze stroną sprawdza `npm run pricing:check`. Zapisane wcześniej wyceny i propozycje nie są przeliczane.
 */
export const PUBLIC_PRICING = {
  source: 'https://www.tidyrow.co.uk/',
  checked: '2026-12-12',
  website: { from: 550, pages: 5, extraLanguage: 150, delivery: '1 to 2 weeks' },
  database: { from: 1500 },
  automation: { from: 450 },
  careMonthly: { website: 35 },
} as const;

/** Nowa strona dla firmy bez strony: cena startowa; finalna wycena zależy od zakresu. */
export const NEW_SITE_PACKAGE = { id: 'website', name: 'New website', minScore: 0, maxScore: 0, priceFromGbp: PUBLIC_PRICING.website.from } as const;

/**
 * Pakiety dla ISTNIEJĄCYCH stron (Protect…Rescue) nie występują w publicznym cenniku. Ich cen nie zmieniamy bez decyzji
 * Oskara – pokazujemy konflikt polityki cenowej.
 */
export const UNPUBLISHED_PACKAGE_IDS: ReadonlySet<string> = new Set(['protect', 'optimise', 'growth', 'rebuild', 'rescue']);

export const pricingConflict = (packageId: string | null | undefined, priceFrom: number | null): string | null =>
  packageId && UNPUBLISHED_PACKAGE_IDS.has(packageId)
    ? `PRICING POLICY CONFLICT: pakiet ${packageId}${priceFrom === null ? '' : ` od £${priceFrom}`} nie występuje na tidyrow.co.uk (opublikowane: Website od £${PUBLIC_PRICING.website.from}, Database od £1,500, Automation od £${PUBLIC_PRICING.automation.from}). Decyzja Oskara przed wysłaniem propozycji.`
    : null;
