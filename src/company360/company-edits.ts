import type { DatabaseSync } from 'node:sqlite';

/**
 * Ręczne dane firmy (Company 360). Każda zmiana to osobny wiersz `company_edits` (pole, poprzednia i nowa wartość, kto, kiedy, źródło manual).
 * Zasady:
 *  - ręczna wartość ma pierwszeństwo przed danymi automatycznymi (LINKARO, enrichment, discovery); automat tu nie pisze,
 *    więc nie może jej nadpisać – inną wartość automatu pokazujemy tylko informacyjnie;
 *  - ręcznie podany adres WWW NIE jest potwierdzony: weryfikacja to osobny krok człowieka z opisem dowodu (`website_verified`);
 *  - zmiany wiążemy z firmą przez wszystkie identyfikatory (CH, LINKARO, kandydat, lead, Tidyrow), bo klucz rekordu może się zmienić.
 */

export const EDITABLE_FIELDS = ['legal_name', 'trading_name', 'ch_number', 'address', 'town', 'postcode', 'country', 'email', 'phone', 'website', 'facebook', 'instagram', 'contact_form', 'preferred_contact'] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];
export const VERIFIABLE_FIELDS = ['website', 'email', 'phone', 'facebook', 'instagram', 'contact_form'] as const;
export const PREFERRED_CONTACT = ['EMAIL', 'PHONE', 'CONTACT_FORM', 'FACEBOOK', 'OTHER'] as const;
export type VerifiableField = (typeof VERIFIABLE_FIELDS)[number];
type StoredField = EditableField | `${VerifiableField}_verified`;

export const FIELD_LABEL_PL: Record<StoredField, string> = {
  legal_name: 'Nazwa prawna', ch_number: 'Numer Companies House', country: 'Kraj', contact_form: 'Formularz kontaktowy', preferred_contact: 'Preferowany kanał',
  contact_form_verified: 'Weryfikacja formularza',
  trading_name: 'Nazwa handlowa', website: 'Strona WWW', email: 'E-mail', phone: 'Telefon', facebook: 'Facebook', instagram: 'Instagram',
  address: 'Adres', town: 'Miasto', postcode: 'Kod pocztowy', website_verified: 'Weryfikacja strony', email_verified: 'Weryfikacja e-maila',
  phone_verified: 'Weryfikacja telefonu', facebook_verified: 'Weryfikacja Facebooka', instagram_verified: 'Weryfikacja Instagrama',
};

export class CompanyEditError extends Error {
  constructor(readonly code: 'VALIDATION' | 'NO_CHANGES' | 'NO_WEBSITE', message: string) { super(message); }
}

const URL_RE = /^https?:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/[^\s]*)?$/i;
const RULES: Record<EditableField, { max: number; test?: RegExp; hint: string; normalise?: (value: string) => string }> = {
  legal_name: { max: 200, hint: 'nazwa prawna (do 200 znaków)' },
  trading_name: { max: 160, hint: 'nazwa handlowa (do 160 znaków)' },
  ch_number: { max: 8, test: /^[A-Z0-9]{6,8}$/, hint: 'numer Companies House (6–8 znaków, np. SC900038)', normalise: (v) => v.toUpperCase().replace(/\s+/g, '') },
  country: { max: 2, test: /^[A-Z]{2}$/, hint: 'kod kraju ISO, np. GB', normalise: (v) => (/^(uk|united kingdom|great britain)$/i.test(v) ? 'GB' : v.toUpperCase()) },
  contact_form: { max: 300, test: URL_RE, hint: 'adres strony z formularzem kontaktowym (https://…)', normalise: (v) => (/^https?:\/\//i.test(v) ? v : `https://${v}`) },
  preferred_contact: { max: 12, test: /^(EMAIL|PHONE|CONTACT_FORM|FACEBOOK|OTHER)$/, hint: 'EMAIL, PHONE, CONTACT_FORM, FACEBOOK albo OTHER', normalise: (v) => v.toUpperCase() },
  website: { max: 300, test: URL_RE, hint: 'adres zaczynający się od https:// lub http://', normalise: (v) => (/^https?:\/\//i.test(v) ? v : `https://${v}`).replace(/\/+$/, '') },
  email: { max: 200, test: /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i, hint: 'poprawny adres e-mail', normalise: (v) => v.toLowerCase() },
  phone: { max: 30, test: /^\+?[0-9 ()-]{7,20}$/, hint: 'numer telefonu (cyfry, spacje, +, nawiasy)' },
  facebook: { max: 300, test: /^https?:\/\/(www\.|m\.)?(facebook|fb)\.com\/[^\s]+$/i, hint: 'link do strony na facebook.com', normalise: (v) => (/^https?:\/\//i.test(v) ? v : `https://${v}`) },
  instagram: { max: 300, test: /^https?:\/\/(www\.)?instagram\.com\/[^\s]+$/i, hint: 'link do profilu na instagram.com', normalise: (v) => (/^@/.test(v) ? `https://www.instagram.com/${v.slice(1)}` : /^https?:\/\//i.test(v) ? v : `https://${v}`) },
  address: { max: 200, hint: 'adres (ulica i numer, do 200 znaków)' },
  town: { max: 80, test: /^[\p{L} .'-]{2,80}$/u, hint: 'nazwa miejscowości' },
  postcode: { max: 10, test: /^[A-Z]{1,2}[0-9][A-Z0-9]? ?[0-9][A-Z]{2}$/, hint: 'brytyjski kod pocztowy, np. EH11 4JH', normalise: (v) => v.toUpperCase().replace(/\s+/g, ' ') },
};

/** Zapisany adres na pewno błędny (sklejony schemat, brak domeny). Tylko wykrywa; niczego nie poprawia. */
export function isBrokenWebsite(url: string | null | undefined): boolean {
  if (!url?.trim()) return false;
  const rest = url.trim().replace(/^https?:\/\//i, '').split(/[?#]/)[0]!;
  const host = rest.split('/')[0]!;
  return /\s/.test(host) || /https?:?\/\//i.test(rest) || !host.includes('.') || /\.https?$/i.test(host);
}

/** Walidacja jednej wartości. Pusty tekst = usunięcie wartości (null). */
export function normaliseField(field: EditableField, raw: string | null): string | null {
  const value = (raw ?? '').trim().replace(/\s+/g, ' ');
  if (!value) return null;
  const rule = RULES[field];
  const next = rule.normalise ? rule.normalise(value) : value;
  if (next.length > rule.max || (rule.test && !rule.test.test(next)) || /[<>]/.test(next)) throw new CompanyEditError('VALIDATION', `${FIELD_LABEL_PL[field]}: wpisz ${rule.hint}.`);
  if (field === 'website' && isBrokenWebsite(next)) throw new CompanyEditError('VALIDATION', `${FIELD_LABEL_PL[field]}: wpisz ${rule.hint}.`);
  return next;
}

export interface CompanyIds { ch_number: string | null; linkaro_company_ids: string[]; candidate_ids: string[]; lead_ids: string[]; tidyrow_firm_ids: string[] }
export function anchorsOf(key: string, ids: CompanyIds): string[] {
  return [...new Set([key, ...(ids.ch_number ? [`ch:${ids.ch_number}`] : []), ...ids.linkaro_company_ids.map((id) => `company:${id}`), ...ids.candidate_ids.map((id) => `candidate:${id}`),
    ...ids.lead_ids.map((id) => `lead:${id}`), ...ids.tidyrow_firm_ids.map((id) => `firm:${id}`)])];
}

export interface EditRow { id: number; record_key: string; anchors: string[]; field: StoredField; old_value: string | null; new_value: string | null; note: string | null; edited_by: string; edited_at: string }

/** Wszystkie zmiany ręczne (jedno zapytanie) z indeksem po identyfikatorach. */
export function loadCompanyEdits(db: DatabaseSync): Map<string, EditRow[]> {
  const rows = (db.prepare('SELECT id, record_key, anchors, field, old_value, new_value, note, edited_by, edited_at FROM company_edits ORDER BY id').all() as unknown as Array<Omit<EditRow, 'anchors'> & { anchors: string }>)
    .map((row) => ({ ...row, anchors: JSON.parse(row.anchors) as string[] }));
  const index = new Map<string, EditRow[]>();
  for (const row of rows) for (const anchor of row.anchors) index.set(anchor, [...(index.get(anchor) ?? []), row]);
  return index;
}

export function editsFor(index: Map<string, EditRow[]>, anchors: string[]): EditRow[] {
  const seen = new Map<number, EditRow>();
  for (const anchor of anchors) for (const row of index.get(anchor) ?? []) seen.set(row.id, row);
  const rows = [...seen.values()].sort((a, b) => a.id - b.id);
  // Po promocji ta sama ręczna poprawka jest i tu, i w LINKARO: kopii z LINKARO nie dublujemy w historii.
  const local = new Set(rows.filter((row) => row.id < LINKARO_ROW_ID).map(sameEdit));
  return rows.filter((row) => row.id < LINKARO_ROW_ID || !local.has(sameEdit(row)));
}

/** Od tego id zaczynają się wiersze odtworzone z dziennika LINKARO (linkaroEditRows). */
export const LINKARO_ROW_ID = 1_000_000_000;
const sameEdit = (row: EditRow): string =>
  [row.field, (row.new_value ?? '').replace(/\s/g, ''), row.edited_by, row.field.endsWith('_verified') ? '' : Date.parse(row.edited_at)].join('|');

export type WebsiteState = 'MANUAL_UNVERIFIED' | 'VERIFIED_MANUAL' | null;
export interface ManualData {
  /** Aktualna ręczna wartość pola (ostatnia zmiana) i wartość automatu, gdy się różni (tylko informacyjnie). */
  fields: Partial<Record<EditableField, { value: string | null; auto_value: string | null; by: string; at: string; verified: { by: string; at: string; evidence: string | null } | null }>>;
  website_state: WebsiteState;
  website_verification: { url: string; by: string; at: string; evidence: string | null } | null;
  history: Array<{ field: StoredField; label: string; old_value: string | null; new_value: string | null; by: string; at: string; note: string | null; source: 'manual' }>;
}

/** Nakłada ręczne wartości na dane automatyczne. `auto` = wartości z LINKARO/Tidyrow przed zmianami ręcznymi. */
export function manualOverlay(edits: EditRow[], auto: Partial<Record<EditableField, string | null>>): ManualData | null {
  if (!edits.length) return null;
  const fields: ManualData['fields'] = {};
  const checks = new Map<string, { value: string; by: string; at: string; evidence: string | null }>();
  for (const row of edits) {
    if (row.field.endsWith('_verified')) { if (row.new_value) checks.set(row.field.replace(/_verified$/, ''), { value: row.new_value, by: row.edited_by, at: row.edited_at, evidence: row.note }); continue; }
    const field = row.field as EditableField;
    const autoValue = auto[field] ?? null;
    fields[field] = { value: row.new_value, auto_value: autoValue !== row.new_value ? autoValue : null, by: row.edited_by, at: row.edited_at, verified: null };
  }
  // Weryfikacja dotyczy konkretnej wartości: zmiana wartości po weryfikacji wymaga weryfikacji od nowa.
  for (const [field, check] of checks) {
    const entry = fields[field as EditableField];
    if (entry && entry.value === check.value) entry.verified = { by: check.by, at: check.at, evidence: check.evidence };
  }
  const site = checks.get('website');
  const verification: ManualData['website_verification'] = site ? { url: site.value, by: site.by, at: site.at, evidence: site.evidence } : null;
  const website = fields.website ? fields.website.value : null;
  // Weryfikacja dotyczy konkretnego adresu: zmiana adresu po weryfikacji wymaga weryfikacji od nowa.
  const verified = verification && website && verification.url === website ? verification : null;
  return {
    fields,
    website_state: website ? (verified ? 'VERIFIED_MANUAL' : 'MANUAL_UNVERIFIED') : null,
    website_verification: verified,
    history: edits.map((row) => ({ field: row.field, label: FIELD_LABEL_PL[row.field] ?? row.field, old_value: row.old_value, new_value: row.new_value, by: row.edited_by, at: row.edited_at, note: row.note, source: 'manual' as const })).reverse(),
  };
}

const insertSql = 'INSERT INTO company_edits (record_key, anchors, field, old_value, new_value, note, source, edited_by, edited_at) VALUES (?, ?, ?, ?, ?, ?, \'manual\', ?, ?)';

/**
 * Zapis ręcznych zmian (decyzja administratora). Zapisywane są tylko pola, których wartość faktycznie się zmienia;
 * `current` = wartości, które widzi teraz Company 360 (po zmianach ręcznych) – stają się „poprzednią wartością”.
 */
export function saveCompanyEdits(db: DatabaseSync, input: { key: string; anchors: string[]; current: Partial<Record<EditableField, string | null>>; changes: Partial<Record<EditableField, string | null>>; by: string; now: string; evidence?: string | null }): Array<{ field: EditableField; old_value: string | null; new_value: string | null }> {
  const by = input.by.trim();
  if (by.length < 2) throw new CompanyEditError('VALIDATION', 'Podaj, kto wprowadza zmianę.');
  const evidence = input.evidence?.trim() || null;
  if (evidence && (evidence.length < 10 || evidence.length > 300)) throw new CompanyEditError('VALIDATION', 'Źródło / dowód: 10–300 znaków (np. „strona Contact na oficjalnej stronie firmy”).');
  const changed: Array<{ field: EditableField; old_value: string | null; new_value: string | null }> = [];
  for (const field of EDITABLE_FIELDS) {
    if (!(field in input.changes)) continue;
    const next = normaliseField(field, input.changes[field] ?? null);
    const previous = input.current[field] ?? null;
    if (next !== previous) changed.push({ field, old_value: previous, new_value: next });
  }
  if (!changed.length) throw new CompanyEditError('NO_CHANGES', 'Brak zmian do zapisania.');
  const insert = db.prepare(insertSql);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const change of changed) {
      insert.run(input.key, JSON.stringify(input.anchors), change.field, change.old_value, change.new_value, evidence, by, input.now);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return changed;
}

