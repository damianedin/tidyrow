import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { stableFirmId } from './aggregate.js';
import { editsFor, loadCompanyEdits, manualOverlay } from './company-edits.js';
import { TO_LINKARO } from './linkaro-sync.js';

/**
 * Ręczne dane leada dla kontrolowanej promocji w LINKARO (TYLKO ODCZYT). Wartość, dowód, stan weryfikacji, kto i kiedy.
 *   node dist/company360/promotion-bundle.js <leadId> <numer CH> [--db=./data/audit.sqlite] > bundle.json
 */
export interface PromotionField { field: string; value: string | null; verified: boolean; evidence: string | null; entered_by: string; entered_at: string }
export interface PromotionBundle { version: 1; lead_id: number; ch_number: string; fields: PromotionField[] }

export function promotionBundle(db: DatabaseSync, leadId: number, chNumber: string): PromotionBundle {
  const anchors = [`lead:${leadId}`, `ch:${chNumber}`, `firm:${stableFirmId(`ch:${chNumber}`)}`];
  const edits = editsFor(loadCompanyEdits(db), anchors);
  const manual = manualOverlay(edits, {});
  const fields: PromotionField[] = [];
  for (const [field, entry] of Object.entries(manual?.fields ?? {})) {
    const target = TO_LINKARO[field as keyof typeof TO_LINKARO];
    if (!target || !entry) continue;
    const verified = field === 'website' ? manual!.website_state === 'VERIFIED_MANUAL' : Boolean(entry.verified);
    const proof = field === 'website' ? manual!.website_verification?.evidence : entry.verified?.evidence;
    const note = [...edits].reverse().find((row) => row.field === field)?.note ?? null;
    fields.push({ field: target, value: entry.value, verified, evidence: (verified ? proof : note) ?? null, entered_by: entry.by, entered_at: entry.at });
  }
  return { version: 1, lead_id: leadId, ch_number: chNumber, fields };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [leadId, chNumber] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!leadId || !/^\d+$/.test(leadId) || !chNumber) throw new Error('Użycie: promotion-bundle <leadId> <numer CH> [--db=ścieżka]');
  const path = process.argv.find((a) => a.startsWith('--db='))?.slice(5) ?? './data/audit.sqlite';
  const db = new DatabaseSync(path, { readOnly: true });
  process.stdout.write(`${JSON.stringify(promotionBundle(db, Number(leadId), chNumber.toUpperCase()), null, 2)}\n`);
  db.close();
}
