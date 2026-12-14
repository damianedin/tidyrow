/**
 * INTRODUCTORY / FOUNDING CLIENT RATE – warstwa decyzyjna nad Pricing Engine (silnik i ceny standardowe bez zmian).
 * Nic tu nie obniża ceny automatycznie: stawka wprowadzająca nie jest wybrana, dopóki Oskar nie ustali polityki cenowej
 * (minimum) i świadomie jej nie zastosuje. Komunikacja do klienta: „Introductory Project Rate” / „Founding Client Programme”,
 * nigdy „sale”, „discount”, „% off”, „limited time”.
 */

export const INTRODUCTORY_LABEL = 'Introductory Project Rate';
export const PROGRAMME_LABEL = 'Founding Client Programme';

/** Model programu (tylko opis – żadna kampania nie jest uruchamiana). Zgoda na case study zawsze osobna i nigdy domniemana. */
export const FOUNDING_FLOW = [
  'Pierwszy realny klient (Twoja decyzja)',
  'Introductory Project Rate (świadomie wybrany, nie poniżej minimum)',
  'Uzgodniony zakres (SOW zamrożony)',
  'Prace',
  'Re-audyt tą samą metodą',
  'Before/After + Improvement Commitment (bez gwarancji wyniku)',
  'Opinia klienta',
  'Opcjonalnie: osobna, pisemna zgoda na case study',
] as const;

export interface IntroductoryModel {
  label: typeof INTRODUCTORY_LABEL;
  package_name: string;
  /** Cena standardowa z Pricing Engine (bez zmian). */
  standard_price: number;
  price_basis: 'Pricing Engine (kompletny audyt)' | 'wycena wstępna (bez audytu)';
  /** Wycena zakresu prac przez Pricing Engine (suma pozycji). To wartość prac w cenniku, NIE koszt wewnętrzny Tidyrow – marża nieznana. */
  estimated_scope_cost: number | null;
  /** Różnica standard − wycena zakresu: maksymalne obniżenie, przy którym cena nadal pokrywa wycenę zakresu. */
  headroom: { gbp: number; percent: number } | null;
  introductory_rate: null;
  minimum_allowed_rate: null;
  policy: 'NOT_SET';
  manual_override_required: true;
  selected: false;
  status: 'NOT_SELECTED';
  case_study_consent: 'NOT_ASSUMED';
  programme: { label: typeof PROGRAMME_LABEL; flow: readonly string[]; terms_template: '07-Founding-Client-Addendum' };
  needs_damian: string[];
}

export function introductoryModel(input: { package_name: string; standard_price: number; final: boolean; scope_cost: number | null }): IntroductoryModel {
  const scope = input.scope_cost && input.scope_cost > 0 ? input.scope_cost : null;
  const gap = scope !== null ? Math.max(0, input.standard_price - scope) : null;
  return {
    label: INTRODUCTORY_LABEL,
    package_name: input.package_name,
    standard_price: input.standard_price,
    price_basis: input.final ? 'Pricing Engine (kompletny audyt)' : 'wycena wstępna (bez audytu)',
    estimated_scope_cost: scope,
    headroom: gap !== null ? { gbp: gap, percent: Math.round((gap / input.standard_price) * 100) } : null,
    introductory_rate: null,
    minimum_allowed_rate: null,
    policy: 'NOT_SET',
    manual_override_required: true,
    selected: false,
    status: 'NOT_SELECTED',
    case_study_consent: 'NOT_ASSUMED',
    programme: { label: PROGRAMME_LABEL, flow: FOUNDING_FLOW, terms_template: '07-Founding-Client-Addendum' },
    needs_damian: [
      'Polityka cenowa: minimalna dopuszczalna stawka (minimum_allowed_rate) – np. względem kosztu Twojej pracy, nie tylko wyceny zakresu.',
      'Czy i dla ilu pierwszych klientów stosować Introductory Project Rate.',
      'Warunki Founding Client Addendum (wzór 07) – po przeglądzie prawnym.',
    ],
  };
}

export class IntroductoryRateError extends Error {
  constructor(readonly code: 'POLICY_NOT_SET' | 'HUMAN_REQUIRED' | 'BELOW_MINIMUM' | 'ABOVE_STANDARD', message: string) { super(message); }
}

/**
 * Jedyna droga do stawki wprowadzającej: wymaga ustalonej polityki (minimum), decyzji człowieka i stawki w przedziale [minimum, standard).
 * Bez polityki zawsze odmawia – system nigdy nie stosuje obniżki sam.
 */
export function selectIntroductoryRate(model: IntroductoryModel, input: { rate: number; by: string; minimum_allowed_rate: number | null }): { introductory_rate: number; standard_price: number; selected_by: string; label: typeof INTRODUCTORY_LABEL } {
  if (input.minimum_allowed_rate === null) throw new IntroductoryRateError('POLICY_NOT_SET', 'Najpierw ustal politykę cenową (minimalna stawka). Bez niej stawka wprowadzająca jest zablokowana.');
  if (!input.by || input.by.trim().length < 2) throw new IntroductoryRateError('HUMAN_REQUIRED', 'Stawkę wprowadzającą wybiera człowiek (podaj, kto decyduje).');
  if (input.rate < input.minimum_allowed_rate) throw new IntroductoryRateError('BELOW_MINIMUM', `Stawka poniżej minimum (£${input.minimum_allowed_rate}) wymaga zmiany polityki, nie obejścia.`);
  if (input.rate >= model.standard_price) throw new IntroductoryRateError('ABOVE_STANDARD', 'Stawka wprowadzająca musi być niższa od ceny standardowej.');
  return { introductory_rate: input.rate, standard_price: model.standard_price, selected_by: input.by.trim(), label: INTRODUCTORY_LABEL };
}
