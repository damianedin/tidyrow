/**
 * Własna firma (Tidyrow): audyt własnej strony jest dozwolony, ale nigdy nie jest szansą sprzedażową.
 * Dla tych domen nie powstają wyceny/oferty, szkice wiadomości do klienta ani propozycje leada z audytu.
 */
export const OWN_DOMAINS: readonly string[] = ['tidyrow.co.uk'];

export function isOwnWebsite(website: string | null | undefined): boolean {
  if (!website) return false;
  try {
    const host = new URL(website).hostname.toLowerCase().replace(/^www\./, '');
    return OWN_DOMAINS.some((domain) => host === domain || host.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}
