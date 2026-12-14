/**
 * Retencja LINKARO (DRAFT TIDYROW RETENTION POLICY). Jedno źródło prawdy: operacje poniżej — DRY RUN je liczy, APPLY wykonuje.
 * Nigdy nie dotykają: listy sprzeciwów, firm wstrzymanych, klientów z kontem (dokumentacja księgowa i projektowa).
 * „Już pisaliśmy” zostaje zawsze: wiersz firmy i wiersz wysyłki nie są usuwane.
 */
export interface Operation { name: string; table: string; where: string; set: string | null }

/** Ile dni dajemy na wzbogacanie, zanim brak kontaktu uznamy za wynik końcowy. */
export const ENRICHMENT_DAYS = 30;

const older = (column: string, period: string) => `${column} < :now::timestamptz - interval '${period}'`;
const WINDOW = older('t.updated_at', `${ENRICHMENT_DAYS} days`);
const SUPPRESSED = (alias: string) => `EXISTS (SELECT 1 FROM contact_suppressions s WHERE s.company_id = ${alias}.id OR s.email_norm = lower(${alias}.email))`;
const CUSTOMER = (id: string) => `EXISTS (SELECT 1 FROM company_registrations r WHERE r.company_id = ${id})`;
const SENT = 'EXISTS (SELECT 1 FROM outreach_sends o WHERE o.company_id = t.id AND o.status <> \'failed\')';
const REPLIED = 'EXISTS (SELECT 1 FROM inbox_messages m WHERE m.company_id = t.id AND m.kind = \'reply\')';
const PROTECTED = `NOT t.contact_hold AND NOT ${SUPPRESSED('t')} AND NOT ${CUSTOMER('t.id')}`;
const HAS_DATA = 'COALESCE(t.email, t.phone, t.facebook_url, t.website, t.address_line, t.notes) IS NOT NULL';
const PROFILE = `email = NULL, email_raw = NULL, phone = NULL, domain = NULL, website = NULL, postcode = NULL, postcode_outward = NULL, city = NULL,
  address_line = NULL, facebook_url = NULL, instagram_url = NULL, contact_form_url = NULL, preferred_contact = NULL, notes = NULL, sic_codes = NULL,
  source_url = NULL, email_source_url = NULL, website_source_url = NULL, website_status = 'unknown', verification_status = NULL, enrichment_status = 'skipped', updated_at = :now::timestamptz`;
/** Profil firmy wolno zredukować: nigdy nie pisaliśmy i minęło 6 mies., albo pisaliśmy > 6 mies. temu bez odpowiedzi, albo nie ma kanału. */
const COMPANY_DUE = `t.source_code <> 'fixture' AND ${PROTECTED} AND NOT ${REPLIED} AND (
  (NOT ${SENT} AND (${older('t.updated_at', '6 months')} OR (COALESCE(t.email, t.phone, t.facebook_url) IS NULL AND t.enrichment_status <> 'pending' AND ${WINDOW})))
  OR (${SENT} AND NOT EXISTS (SELECT 1 FROM outreach_sends o WHERE o.company_id = t.id AND o.status <> 'failed' AND COALESCE(o.sent_at, o.created_at) >= :now::timestamptz - interval '6 months')))`;
const REJECTED = `t.name_norm <> '' AND (t.status IN ('no_site', 'no_email') OR (t.status IN ('pending', 'unconfirmed_site') AND ${WINDOW}))
  AND NOT EXISTS (SELECT 1 FROM companies c WHERE upper(c.company_number) = upper(t.company_number))
  AND NOT EXISTS (SELECT 1 FROM companies_awaiting_contact a WHERE upper(a.company_number) = upper(t.company_number))
  AND NOT EXISTS (SELECT 1 FROM email_review e WHERE e.candidate_id = t.id AND e.status = 'pending')`;

export const OPERATIONS: Operation[] = [
  // Ślad po odrzuconym kandydacie: 12 miesięcy, potem znika.
  { name: 'candidate_fingerprint_expired', table: 'discovery_candidates', set: null, where: `t.name_norm = '' AND ${older('t.updated_at', '12 months')}` },
  // Reszta profilu kandydata w tabelach pobocznych (przed redukcją, bo warunek z niej korzysta).
  { name: 'candidate_findings_delete', table: 'candidate_site_findings', set: null, where: `t.candidate_id IN (SELECT t.id FROM discovery_candidates t WHERE ${REJECTED})` },
  { name: 'candidate_email_review_delete', table: 'email_review', set: null, where: `t.candidate_id IN (SELECT t.id FROM discovery_candidates t WHERE ${REJECTED})` },
  { name: 'candidate_reduce', table: 'discovery_candidates', where: REJECTED,
    set: `name = '(zredukowano)', name_norm = '', postcode = NULL, postcode_outward = NULL, city = NULL, address_line = NULL, sic_codes = NULL, source_url = NULL, last_error = NULL, prefilter_reasons = NULL, updated_at = :now::timestamptz` },
  { name: 'awaiting_reduce', table: 'companies_awaiting_contact', set: `email = NULL, email_raw = NULL, phone = NULL, domain = NULL, website = NULL, postcode = NULL, postcode_outward = NULL, city = NULL, facebook_url = NULL, notes = NULL, sic_codes = NULL, source_url = NULL, updated_at = :now::timestamptz`,
    where: `NOT t.contact_hold AND NOT ${SUPPRESSED('t')} AND COALESCE(t.email, t.phone, t.facebook_url, t.website, t.notes) IS NOT NULL AND (
      (COALESCE(t.email, t.phone, t.facebook_url) IS NULL AND (t.enrichment_status <> 'pending' OR ${WINDOW}) AND ${WINDOW})
      OR ${older('t.updated_at', '6 months')})` },
  // Dodatkowe adresy i strony redukowanych firm (przed redukcją wiersza firmy, bo warunek z niego korzysta).
  { name: 'company_emails_delete', table: 'company_emails', set: null, where: `t.company_id IN (SELECT t.id FROM companies t WHERE ${COMPANY_DUE})` },
  { name: 'company_websites_delete', table: 'company_websites', set: null, where: `t.company_id IN (SELECT t.id FROM companies t WHERE ${COMPANY_DUE})` },
  { name: 'company_reduce', table: 'companies', set: PROFILE, where: `${COMPANY_DUE} AND ${HAS_DATA}` },
  // Zapis komunikacji: 12 miesięcy; zostaje sam fakt i data wysyłki.
  { name: 'send_record_expired', table: 'outreach_sends', set: `recipient_email = '', message_id = NULL, content_hash = NULL, error = NULL`,
    where: `t.recipient_email <> '' AND ${older('COALESCE(t.sent_at, t.created_at)', '12 months')} AND NOT ${CUSTOMER('t.company_id')}` },
  { name: 'conversation_expired', table: 'inbox_messages', set: null,
    where: `t.kind IN ('reply', 'auto_reply') AND ${older('t.received_at', '12 months')} AND (t.company_id IS NULL OR NOT ${CUSTOMER('t.company_id')})` },
];

export const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;
export const at = (sql: string, now: Date): string => sql.replaceAll(':now', literal(now.toISOString()));

/** Firmy z historią po stronie Tidyrow (projekt, rozmowa, wysyłka, sprzeciw): retencja LINKARO ich nie dotyka. */
export function protect(operation: Operation, ids: string[]): Operation {
  const column = operation.table === 'companies' ? 't.id' : ['company_emails', 'company_websites', 'outreach_sends', 'inbox_messages'].includes(operation.table) ? 't.company_id' : null;
  if (!column || !ids.length) return operation;
  return { ...operation, where: `(${operation.where}) AND (${column} IS NULL OR ${column}::text NOT IN (${ids.map(literal).join(',')}))` };
}
