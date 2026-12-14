/**
 * DISCOVERED CANDIDATE != COMPANY. Sam kandydat z rejestru (bez profilu LINKARO, leada, audytu i ręcznych danych) wchodzi na
 * główną listę firm dopiero z kanałem kontaktu. Liczone przy każdym odczycie: nowy kontakt przywraca go sam. Nic nie jest usuwane.
 * Istniejące firmy i leady zostają widoczne – o ich porządkowaniu decyduje Oskar.
 */
import type { Company360 } from './aggregate.js';

export type Qualification = 'COMPANY' | 'NEEDS_ENRICHMENT' | 'NO_CONTACT_CANDIDATE' | 'REJECTED' | 'DELETED';
/** Od tej daty także nowy lead bez żadnej drogi kontaktu nie wchodzi na listę. Starszych nie chowamy bez zgody Oskara. */
const NEW_LEAD_GATE = '2026-12-13';

export function qualification(record: Pick<Company360, 'ids' | 'contact' | 'lead' | 'manual' | 'flags' | 'removed' | 'audit'>): Qualification {
  if (record.removed) return record.removed;
  const { ids, contact } = record;
  const candidateOnly = !record.lead && !record.manual && !ids.linkaro_company_ids.length && !ids.lead_ids.length && !ids.tidyrow_firm_ids.length;
  // Sprzeczna tożsamość zostaje widoczna: to decyzja człowieka.
  if (record.flags.includes('CONFLICT')) return 'COMPANY';
  const channel = contact.email || contact.phone || contact.facebook || contact.instagram || contact.contact_form;
  const lead = record.lead;
  const newEmptyLead = Boolean(lead && lead.human_approval.toLowerCase() === 'pending' && (lead.assessed_at ?? '') >= NEW_LEAD_GATE && !record.manual && !record.audit && !ids.tidyrow_firm_ids.length);
  if (channel || (!candidateOnly && !(newEmptyLead && !contact.website))) return 'COMPANY';
  return contact.website ? 'NEEDS_ENRICHMENT' : 'NO_CONTACT_CANDIDATE';
}
