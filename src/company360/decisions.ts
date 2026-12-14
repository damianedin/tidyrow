import type { Company360 } from './aggregate.js';
import { townOf } from './messages.js';

/**
 * Zestawienie do szybkiej decyzji HUMAN_APPROVAL: fakty, ostrzeżenia i co się stanie po zatwierdzeniu.
 * Bez rekomendacji „zatwierdź/odrzuć” – decyzję podejmuje wyłącznie człowiek.
 */

export interface DecisionItem {
  key: string;
  name: string;
  ch_number: string | null;
  location: string | null;
  lead: { id: string; score: number; reasons: string[]; service: string; package: string; price_from: number };
  website: { url: string | null; verification: { level: string; score: number | null } | null };
  audit: { score: number | null; grade: string | null; date: string } | null;
  /** Wycena, której użyje propozycja: z audytu (Pricing Engine), a bez audytu – szacunek Lead Intelligence. */
  proposal_pricing: { source: 'audit' | 'lead_estimate'; package: string; price_from: number | null };
  track: 'website_audit' | 'website_build';
  after_approval: string;
  warnings: Array<{ level: 'high' | 'info'; text: string }>;
}

export function decisionItems(records: Company360[]): DecisionItem[] {
  return records.filter((record) => record.lead?.human_approval === 'pending' && record.next_action?.code === 'REVIEW_LEAD').map((record) => {
    const lead = record.lead!;
    const website = record.contact.website;
    const verification = record.contact.verification ? { level: record.contact.verification.level, score: record.contact.verification.score } : null;
    const build = !website || lead.reasons.includes('WEBSITE_NOT_FOUND');
    const audited = record.audit && record.audit.score !== null ? record.audit : null;
    const auditPricing = audited && record.pricing?.package && record.pricing.scope_gbp !== null ? record.pricing : null;
    const warnings: DecisionItem['warnings'] = [];
    if (verification?.level === 'reject') warnings.push({ level: 'high', text: `Weryfikacja odrzuciła tę stronę (wynik ${verification.score ?? '–'}): może nie należeć do tej firmy.` });
    else if (verification?.level === 'review') warnings.push({ level: 'info', text: `Dopasowanie strony niepewne (do sprawdzenia, wynik ${verification.score ?? '–'}).` });
    else if (website && !verification) warnings.push({ level: 'info', text: 'Strona jeszcze niezweryfikowana względem firmy.' });
    if (website?.startsWith('http://')) warnings.push({ level: 'info', text: 'Strona bez HTTPS.' });
    if (auditPricing && (auditPricing.package !== lead.package || auditPricing.price_from !== lead.price_from)) {
      warnings.push({ level: 'high', text: `Propozycja użyje wyceny z audytu: ${auditPricing.package} od £${auditPricing.price_from} (szacunek leada: ${lead.package} od £${lead.price_from}).` });
    }
    if (!record.ids.ch_number) warnings.push({ level: 'info', text: 'Brak numeru Companies House (tożsamość z nazwy i strony).' });
    if (record.conflicts.length) warnings.push({ level: 'high', text: `Możliwy duplikat: ${record.conflicts.join('; ')}` });
    const after = build
      ? 'Propozycja budowy strony z Lead Intelligence (brak strony, bez audytu) → gotowe do przeglądu.'
      : audited
        ? `Już zaudytowana (${audited.score}/${audited.grade ?? '–'}): wycena z tego audytu, bez nowego audytu → gotowe do przeglądu.`
        : 'Import do Tidyrow, jeden audyt (oba etapy), wycena → gotowe do przeglądu.';
    return {
      key: record.key,
      name: record.name.trading ?? record.name.legal,
      ch_number: record.ids.ch_number,
      location: townOf(record.contact.location),
      lead: { id: lead.id, score: lead.score, reasons: lead.reasons, service: lead.recommended_service, package: lead.package, price_from: lead.price_from },
      website: { url: website, verification },
      audit: audited ? { score: audited.score, grade: audited.grade, date: audited.date } : null,
      proposal_pricing: auditPricing ? { source: 'audit' as const, package: auditPricing.package!, price_from: auditPricing.price_from } : { source: 'lead_estimate' as const, package: lead.package, price_from: lead.price_from },
      track: build ? 'website_build' as const : 'website_audit' as const,
      after_approval: after,
      warnings,
    };
  }).sort((a, b) => b.lead.score - a.lead.score);
}
