/**
 * CONTACT READINESS – czy i jak możemy skontaktować się z firmą. Wyliczane z istniejących danych (LINKARO, audyt Tidyrow,
 * ręczne dane Oskara); bez nowego statusu pipeline, bez zapisu, bez enrichmentu i bez płatnych API.
 * Zasady:
 *  - CONTACT_READY wymaga co najmniej jednego POTWIERDZONEGO bezpośredniego kanału (e-mail, telefon, Facebook/Instagram);
 *  - dane wywnioskowane (np. info@domena) mają status SUGGESTED i nigdy nie liczą się jako kontakt – system ich nie generuje;
 *  - ręcznie wpisana wartość bez dowodu = MANUAL_UNVERIFIED; z opisem dowodu (skąd ją wzięto) = VERIFIED (źródło manual);
 *  - formularz kontaktowy na oficjalnej stronie to tylko potencjalny kanał (CONTACT_PARTIAL); system nigdy go nie wysyła.
 */

export type ChannelType = 'email' | 'phone' | 'website' | 'contact_form' | 'facebook' | 'instagram' | 'address';
export type ChannelStatus = 'VERIFIED' | 'INVALID' | 'PROBABLE' | 'UNVERIFIED' | 'MANUAL_UNVERIFIED' | 'SUGGESTED' | 'AVAILABLE' | 'NOT_FOUND' | 'NOT_CHECKED';
export type Readiness = 'CONTACT_READY' | 'CONTACT_PARTIAL' | 'CONTACT_NEEDS_VERIFICATION' | 'CONTACT_NOT_FOUND';

export interface ContactChannel {
  type: ChannelType;
  value: string | null;
  status: ChannelStatus;
  source: string | null;
  checked_at: string | null;
  manual: boolean;
  evidence: string | null;
  /** Stan automatycznej weryfikacji niepotwierdzonej wartości: PENDING = system jeszcze sprawdza. */
  check?: 'PENDING' | 'RETRY' | 'PROBABLE' | 'UNCONFIRMED' | 'AMBIGUOUS' | null;
  check_reason?: string | null;
}

export interface ContactValue { value: string | null; source: 'linkaro' | 'lead' | 'manual' | 'suggested' | 'audit' | 'tidyrow'; verified?: boolean; status_hint?: string | null; at?: string | null; evidence?: string | null; level?: string | null; auto?: { status: 'VERIFIED' | 'UNCONFIRMED' | 'PROBABLE' | 'AMBIGUOUS' | 'INVALID' | 'RETRY'; reason: string; source_url: string | null; checked_at?: string } | null }

export interface ContactInput {
  email: ContactValue | null;
  phone: ContactValue | null;
  facebook: ContactValue | null;
  instagram: ContactValue | null;
  website: ContactValue & { level?: string | null } | null;
  /** Audyt Tidyrow oficjalnej strony: czy znaleziono formularz (null = strona nieaudytowana). */
  audit_form: { found: boolean; page: string | null; at: string } | null;
  /** Adres formularza kontaktowego podany ręcznie (z dowodem = potwierdzony kanał). */
  contact_form?: ContactValue | null;
  address: string | null;
  /** Preferowany kanał wybrany ręcznie przez Oskara (null = wyliczany). */
  preferred?: string | null;
}

export type PreferredContact = 'EMAIL' | 'PHONE' | 'CONTACT_FORM' | 'FACEBOOK' | 'OTHER' | 'NONE';

export interface ContactReadiness {
  readiness: Readiness;
  label: string;
  reason: string;
  channels: ContactChannel[];
  /** Kanały, które pozwalają na kontakt (potwierdzone bezpośrednie). Pusta lista = brak READY FOR CONTACT. */
  usable: ChannelType[];
  /** Preferowany kanał: ręczny wybór (gdy kanał istnieje) albo prosta kolejność e-mail → telefon → formularz → Facebook → inne. */
  preferred: { method: PreferredContact; manual: boolean; note: string | null };
  /** Realny wyjątek dla człowieka (konflikt dowodów) oraz sprawdzanie w toku. */
  needs_human?: boolean;
  checking?: boolean;
}

const METHOD_OF: Partial<Record<ChannelType, PreferredContact>> = { email: 'EMAIL', phone: 'PHONE', contact_form: 'CONTACT_FORM', facebook: 'FACEBOOK', instagram: 'OTHER' };
function preferredOf(channels: ContactChannel[], usable: ChannelType[], manual: string | null | undefined): ContactReadiness['preferred'] {
  const order: ChannelType[] = ['email', 'phone', 'contact_form', 'facebook', 'instagram'];
  const confirmed = order.filter((t) => usable.includes(t));
  const available = channels.filter((c) => c.status === 'AVAILABLE').map((c) => c.type);
  const candidates = confirmed.length ? confirmed : available;
  if (manual && manual !== 'NONE') {
    const type = (Object.entries(METHOD_OF).find(([, m]) => m === manual)?.[0]) as ChannelType | undefined;
    const exists = manual === 'OTHER' ? candidates.includes('instagram') : type ? candidates.includes(type) : false;
    if (exists) return { method: manual as PreferredContact, manual: true, note: 'wybrany ręcznie' };
    const auto = candidates[0] ? METHOD_OF[candidates[0]]! : 'NONE';
    return { method: auto, manual: false, note: `ręczny wybór ${manual} pominięty: brak potwierdzonego kanału tego typu` };
  }
  return { method: candidates[0] ? METHOD_OF[candidates[0]]! : 'NONE', manual: false, note: null };
}

const SOURCE_PL: Record<ContactValue['source'], string> = {
  linkaro: 'LINKARO', lead: 'Lead Growth (LINKARO)', manual: 'ręcznie (Oskar)', suggested: 'hipoteza systemu', audit: 'audyt Tidyrow (oficjalna strona)', tidyrow: 'Tidyrow',
};
export const READINESS_PL: Record<Readiness, string> = {
  CONTACT_READY: 'Kontakt potwierdzony', CONTACT_PARTIAL: 'Kontakt częściowy', CONTACT_NEEDS_VERIFICATION: 'Kontakt do weryfikacji', CONTACT_NOT_FOUND: 'Brak kanału kontaktu',
};

function statusOf(type: ChannelType, input: ContactValue | null): ChannelStatus {
  if (!input || !input.value) return 'NOT_FOUND';
  if (input.source === 'suggested') return 'SUGGESTED';
  if (input.auto?.status === 'INVALID') return 'INVALID';
  if (input.auto?.status === 'VERIFIED') return 'VERIFIED';
  if (input.source === 'manual') return input.verified ? 'VERIFIED' : 'MANUAL_UNVERIFIED';
  // Nowsze lokalne sprawdzenie dla konkretnego adresu wygrywa z importem LINKARO: „verified” bez dowodu dla tego adresu nie potwierdza e-maila.
  if (type === 'email' && input.source === 'linkaro' && input.auto) return input.auto.status === 'PROBABLE' ? 'PROBABLE' : 'UNVERIFIED';
  if (type === 'email' && input.source === 'linkaro') return input.status_hint === 'verified' ? 'VERIFIED' : 'UNVERIFIED';
  if (type === 'website') return input.level === 'confirmed' || input.verified ? 'VERIFIED' : input.level === 'probable' ? 'PROBABLE' : 'UNVERIFIED';
  // Telefon / Facebook z LINKARO nie mają osobnej weryfikacji: prawdopodobne, nie potwierdzone.
  return 'PROBABLE';
}

const channel = (type: ChannelType, input: ContactValue | null): ContactChannel => {
  const status = statusOf(type, input);
  const auto = input?.value ? input.auto ?? null : null;
  const open = Boolean(input?.value) && !['VERIFIED', 'INVALID', 'SUGGESTED'].includes(status);
  return {
    type, value: input?.value ?? null, status, source: input?.value ? SOURCE_PL[input.source] : null,
    checked_at: input?.value ? auto?.checked_at ?? input.at ?? null : null, manual: input?.source === 'manual',
    evidence: auto?.status === 'VERIFIED' ? `${auto.reason}${auto.source_url ? ` (${auto.source_url})` : ''}`
      // Jedna prawda o kanale: potwierdzenie LINKARO jest źródłem statusu; lokalne sprawdzenie strony to tylko uwaga (brak adresu na stronie ≠ dowód jego braku).
      : status === 'VERIFIED' && input?.source === 'linkaro' && auto ? `Potwierdzone w LINKARO. Lokalne sprawdzenie strony: ${auto.reason}.`
      : input?.evidence ?? null,
    check: !open || type === 'contact_form' ? null : !auto ? 'PENDING' : auto.status === 'VERIFIED' || auto.status === 'INVALID' ? null : auto.status,
    check_reason: open ? auto?.reason ?? null : null,
  };
};

export function contactReadiness(input: ContactInput): ContactReadiness {
  const website = channel('website', input.website);
  const officialSite = website.status === 'VERIFIED' || website.status === 'PROBABLE';
  const form: ContactChannel = input.contact_form?.value ? channel('contact_form', input.contact_form) : !input.audit_form || !officialSite
    ? { type: 'contact_form', value: null, status: 'NOT_CHECKED', source: null, checked_at: null, manual: false, evidence: null }
    : input.audit_form.found
      ? { type: 'contact_form', value: input.audit_form.page, status: 'AVAILABLE', source: SOURCE_PL.audit, checked_at: input.audit_form.at, manual: false, evidence: 'formularz <form> na oficjalnej stronie' }
      : { type: 'contact_form', value: null, status: 'NOT_FOUND', source: SOURCE_PL.audit, checked_at: input.audit_form.at, manual: false, evidence: null };
  const channels: ContactChannel[] = [
    channel('email', input.email), channel('phone', input.phone), website, form,
    channel('facebook', input.facebook), channel('instagram', input.instagram),
    { type: 'address', value: input.address, status: input.address ? 'UNVERIFIED' : 'NOT_FOUND', source: input.address ? 'dane firmy' : null, checked_at: null, manual: false, evidence: null },
  ];
  // Jeden potwierdzony realny kanał wystarcza (np. sam telefon). Formularz liczy się, gdy podany ręcznie z dowodem.
  const direct = channels.filter((c) => ['email', 'phone', 'facebook', 'instagram', 'contact_form'].includes(c.type));
  const usable = direct.filter((c) => c.status === 'VERIFIED').map((c) => c.type);
  const preferred = preferredOf(channels, usable, input.preferred);
  if (usable.length) {
    return { readiness: 'CONTACT_READY', label: READINESS_PL.CONTACT_READY, reason: `Potwierdzony kanał: ${usable.join(', ')}. Preferowany: ${preferred.method}.`, channels, usable, preferred };
  }
  const pending = direct.filter((c) => ['PROBABLE', 'UNVERIFIED', 'MANUAL_UNVERIFIED'].includes(c.status));
  if (pending.length) {
    const checking = pending.every((c) => c.check === 'PENDING' || c.check === 'RETRY');
    // Człowiek tylko przy konflikcie albo gdy sam coś wpisał, a system po sprawdzeniu nie potrafi tego potwierdzić.
    const human = pending.filter((c) => c.check === 'AMBIGUOUS' || (c.manual && (c.check === 'PROBABLE' || c.check === 'UNCONFIRMED')));
    const names = pending.map((c) => c.type).join(', ');
    const reason = checking ? `SPRAWDZANIE: system sam weryfikuje kontakt (${names}).`
      : human.length ? `WYMAGA SPRAWDZENIA: ${human.map((c) => `${c.type}: ${c.check_reason}`).join('; ')}.`
        : `Niepotwierdzone (${names}): ${pending.map((c) => c.check_reason).filter(Boolean).join('; ') || 'brak publicznego potwierdzenia'}.`;
    return { readiness: 'CONTACT_NEEDS_VERIFICATION', label: READINESS_PL.CONTACT_NEEDS_VERIFICATION, reason, channels, usable, preferred, checking, needs_human: human.length > 0 };
  }
  if (form.status === 'AVAILABLE' || officialSite) {
    return { readiness: 'CONTACT_PARTIAL', label: READINESS_PL.CONTACT_PARTIAL, reason: form.status === 'AVAILABLE' ? 'Tylko formularz kontaktowy na oficjalnej stronie (CONTACT FORM AVAILABLE); brak e-maila i telefonu.' : 'Znamy stronę firmy, ale nie mamy e-maila, telefonu ani formularza.', channels, usable, preferred };
  }
  return { readiness: 'CONTACT_NOT_FOUND', label: READINESS_PL.CONTACT_NOT_FOUND, reason: 'Nie mamy jeszcze potwierdzonego kanału kontaktu z firmą.', channels, usable, preferred };
}
