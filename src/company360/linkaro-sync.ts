import type { Company360 } from './aggregate.js';
import { LINKARO_ROW_ID, type EditableField, type EditRow } from './company-edits.js';

/**
 * Company 360 → LINKARO: ręczne poprawki danych firmy zapisują się w LINKARO (źródło prawdy), nie w drugiej kopii.
 * Zapis tylko dla rekordu z dokładnie jednym, jednoznacznym company_id LINKARO i bez konfliktu tożsamości;
 * w przeciwnym razie NEEDS IDENTITY REVIEW (bez dopasowań po nazwie).
 */

export const TO_LINKARO: Record<EditableField, string> = {
  legal_name: 'name', ch_number: 'company_number', country: 'country_code', contact_form: 'contact_form_url', preferred_contact: 'preferred_contact',
  trading_name: 'trading_name', website: 'website', email: 'email', phone: 'phone', facebook: 'facebook_url',
  instagram: 'instagram_url', address: 'address_line', town: 'city', postcode: 'postcode',
};
const FROM_LINKARO = Object.fromEntries(Object.entries(TO_LINKARO).map(([ours, theirs]) => [theirs, ours])) as Record<string, EditableField>;
const SELF_VERIFYING = new Set<EditableField>(['email', 'phone', 'facebook', 'instagram', 'contact_form']);

export type LinkaroTarget = { ok: true; company_id: string } | { ok: false; local: boolean; reason: string };

/**
 * Cel zapisu: jedna firma LINKARO → LINKARO; brak rekordu LINKARO (sam lead/kandydat) → zapis w Company 360 do późniejszej
 * synchronizacji (local); kilka firm LINKARO albo konflikt tożsamości → blokada NEEDS IDENTITY REVIEW.
 */
export function linkaroTarget(record: Pick<Company360, 'ids' | 'conflicts'>): LinkaroTarget {
  const ids = record.ids.linkaro_company_ids;
  if (ids.length === 0 && !record.conflicts.length) return { ok: false, local: true, reason: 'Brak rekordu firmy w LINKARO (tylko lead/kandydat): dane zapisują się w Company 360 z historią i czekają na synchronizację po powiązaniu z LINKARO.' };
  if (ids.length === 0) return { ok: false, local: false, reason: `NEEDS IDENTITY REVIEW: konflikt tożsamości (${record.conflicts[0]}).` };
  if (ids.length > 1) return { ok: false, local: false, reason: `NEEDS IDENTITY REVIEW: rekord łączy ${ids.length} firmy LINKARO – nie wiadomo, którą poprawić.` };
  if (record.conflicts.length) return { ok: false, local: false, reason: `NEEDS IDENTITY REVIEW: konflikt tożsamości (${record.conflicts[0]}).` };
  return { ok: true, company_id: ids[0]! };
}

/** Treść żądania LINKARO manual-edit: nazwy pól LINKARO + wartości widziane na karcie (ochrona przed nadpisaniem cudzej zmiany). */
export function linkaroEditPayload(current: Partial<Record<EditableField, string | null>>, changes: Partial<Record<EditableField, string | null>>, by: string, evidence: string | null): { changed_by: string; changes: Record<string, string | null>; expected: Record<string, string | null>; evidence: string | null } {
  const mapped: Record<string, string | null> = {};
  const expected: Record<string, string | null> = {};
  for (const [field, value] of Object.entries(changes) as Array<[EditableField, string | null | undefined]>) {
    if (value === undefined || !(field in TO_LINKARO)) continue;
    mapped[TO_LINKARO[field]] = value;
    expected[TO_LINKARO[field]] = current[field] ?? null;
  }
  return { changed_by: by, changes: mapped, expected, evidence };
}

interface LinkaroManualRow { company_id: string; field: string; kind: 'edit' | 'verify'; old_value: string | null; new_value: string | null; evidence: string | null; changed_by: string; changed_at: string }

/**
 * Dziennik ręcznych poprawek z LINKARO w kształcie wierszy Company 360 (te same reguły nakładki i weryfikacji).
 * Edycja kontaktu z dowodem = weryfikacja tej wartości; strona WWW wymaga osobnego wpisu 'verify'.
 */
export function linkaroEditRows(rows: unknown[] | undefined, current: Map<string, Record<string, unknown>> = new Map()): EditRow[] {
  const out: EditRow[] = [];
  let id = LINKARO_ROW_ID;
  // LINKARO jest źródłem prawdy: ostatnia ręczna poprawka pola liczy się tylko, gdy LINKARO nadal ma tę wartość.
  // Jeśli wartość zmieniono później inną drogą, poprawka jest nieaktualna (historia zostaje w LINKARO).
  const latest = new Map<string, LinkaroManualRow>();
  for (const raw of rows ?? []) { const row = raw as LinkaroManualRow; if (row.kind === 'edit') latest.set(`${row.company_id}|${row.field}`, row); }
  const superseded = new Set([...latest].filter(([, row]) => {
    const company = current.get(row.company_id);
    if (!company) return false;
    const value = company[row.field];
    return (value === undefined || value === null ? null : String(value)) !== row.new_value;
  }).map(([key]) => key));
  for (const raw of rows ?? []) {
    const row = raw as LinkaroManualRow;
    const field = FROM_LINKARO[row.field];
    if (!field || superseded.has(`${row.company_id}|${row.field}`)) continue;
    const anchor = `company:${row.company_id}`;
    const at = typeof row.changed_at === 'string' ? row.changed_at : new Date(row.changed_at as unknown as Date).toISOString();
    const base = { record_key: anchor, anchors: [anchor], edited_by: row.changed_by, edited_at: at };
    if (row.kind === 'edit') {
      out.push({ ...base, id: id++, field, old_value: row.old_value, new_value: row.new_value, note: row.evidence });
      if (row.evidence && row.new_value && SELF_VERIFYING.has(field)) out.push({ ...base, id: id++, field: `${field}_verified` as EditRow['field'], old_value: null, new_value: row.new_value, note: row.evidence });
    } else if (row.new_value && row.evidence) {
      out.push({ ...base, id: id++, field: `${field}_verified` as EditRow['field'], old_value: null, new_value: row.new_value, note: row.evidence });
    }
  }
  return out;
}

export function mergeEditIndex(index: Map<string, EditRow[]>, rows: EditRow[]): Map<string, EditRow[]> {
  for (const row of rows) for (const anchor of row.anchors) index.set(anchor, [...(index.get(anchor) ?? []), row]);
  return index;
}

/** Klient zapisu LINKARO (Basic auth po stronie serwera Tidyrow; dane logowania nigdy nie trafiają do przeglądarki). */
export function linkaroCompanyWriter(config: { baseUrl: string; user: string; password: string }, fetchImpl: typeof fetch = fetch) {
  const auth = `Basic ${Buffer.from(`${config.user}:${config.password}`).toString('base64')}`;
  return async (companyId: string, action: 'manual-edit' | 'manual-verify', body: unknown): Promise<{ status: number; body: { error?: { code?: string; message?: string } } & Record<string, unknown> }> => {
    const response = await fetchImpl(new URL(`/api/companies/${encodeURIComponent(companyId)}/${action}`, config.baseUrl), {
      method: 'POST',
      headers: { authorization: auth, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    return { status: response.status, body: ((await response.json().catch(() => ({}))) ?? {}) as never };
  };
}
export type LinkaroCompanyWriter = ReturnType<typeof linkaroCompanyWriter>;

/**
 * Konflikty enrichmentu z LINKARO (company_contact_history, action = 'conflict') nowsze niż ręczna poprawka:
 * automat znalazł inną wartość i jej NIE zapisał. Pokazujemy MANUAL VALUE / AUTOMATIC VALUE / REVIEW REQUIRED.
 */
export function automaticConflicts(rows: unknown[] | undefined, companyId: string, manual: Partial<Record<EditableField, { value: string | null; at: string }>>): Partial<Record<EditableField, string>> {
  const out: Partial<Record<EditableField, string>> = {};
  for (const raw of rows ?? []) {
    const row = raw as { company_id: string; field: string; new_value: string | null; retrieved_at: string };
    const field = FROM_LINKARO[row.field];
    const entry = field ? manual[field] : undefined;
    if (row.company_id !== companyId || !field || !entry || !row.new_value || row.new_value === entry.value) continue;
    if (new Date(row.retrieved_at).getTime() >= new Date(entry.at).getTime()) out[field] = row.new_value;
  }
  return out;
}
