import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { inTransaction } from './db.js';
import { enqueueFirm } from './repo.js';

/**
 * Lokalne źródło `local_verified`: firmy ze stronami zatwierdzonymi przez właściciela, których LINKARO jeszcze nie dostarcza.
 * Moduł nie łączy się z LINKARO i niczego tam nie zapisuje. Wpisy mają ten sam firm_id co w LINKARO, więc gdy LINKARO zacznie
 * je dostarczać, synchronizacja przejmuje wpis (origin → linkaro) z zachowaniem historii audytów.
 */

export const localFirmSchema = z.object({
  firm_id: z.string().uuid(),
  company_name: z.string().trim().min(1).max(300),
  website: z.string().url().refine((u) => /^https?:\/\//i.test(u), 'http(s) only'),
  city: z.string().trim().max(120).nullable().default(null),
  postcode: z.string().trim().max(20).nullable().default(null),
  /** Poziom pewności z pomiaru: HIGH albo MEDIUM. */
  level: z.enum(['HIGH', 'MEDIUM']),
  evidence: z.array(z.string().max(200)).max(10).default([]),
  /** Data decyzji właściciela (ISO). */
  verified_at: z.string().datetime({ offset: true }).or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  /** Pochodzenie w LINKARO (manual, legacy_base), informacyjnie. */
  origin_source: z.string().trim().min(1).max(60),
});
export const localFileSchema = z.object({ version: z.literal(1), firms: z.array(localFirmSchema).min(1).max(500) });
export type LocalFirm = z.infer<typeof localFirmSchema>;

export type ImportSkipReason = 'already_linkaro' | 'duplicate_domain' | 'duplicate_in_file';
export interface ImportReport {
  apply: boolean;
  total: number;
  /** Nowe wpisy (przy --apply zapisane). */
  added: Array<{ firm_id: string; company_name: string; website: string; level: string }>;
  /** Wpisy lokalne, które już istnieją i są bez zmian. */
  unchanged: number;
  /** Wpisy lokalne wcześniej ukryte (retire), przywracane. */
  restored: number;
  skipped: Array<{ firm_id: string; company_name: string; reason: ImportSkipReason; detail?: string }>;
}

const hostOf = (url: string): string => new URL(url).hostname.toLowerCase().replace(/^www\./, '');

/** Import z walidacją. Domyślnie próba (apply = false): nic nie jest zapisywane. Zapis w jednej transakcji, idempotentny. */
export function importLocalFirms(db: DatabaseSync, input: unknown, options: { apply: boolean; nowIso: string }): ImportReport {
  const file = localFileSchema.parse(input);
  const report: ImportReport = { apply: options.apply, total: file.firms.length, added: [], unchanged: 0, restored: 0, skipped: [] };

  const existingById = new Map<string, { origin: string; source_missing: number }>();
  const hostOwner = new Map<string, string>();
  for (const row of db.prepare('SELECT firm_id, website, origin, source_missing FROM firms').all() as Array<{ firm_id: string; website: string; origin: string; source_missing: number }>) {
    existingById.set(row.firm_id, row);
    try { hostOwner.set(hostOf(row.website), row.firm_id); } catch { /* wpis z niepoprawnym adresem nie blokuje */ }
  }

  const seenInFile = new Set<string>();
  const toAdd: LocalFirm[] = [];
  const toRestore: string[] = [];
  for (const firm of file.firms) {
    const skip = (reason: ImportSkipReason, detail?: string): void => { report.skipped.push({ firm_id: firm.firm_id, company_name: firm.company_name, reason, detail }); };
    const host = hostOf(firm.website);
    if (seenInFile.has(firm.firm_id) || seenInFile.has(`host:${host}`)) { skip('duplicate_in_file'); continue; }
    seenInFile.add(firm.firm_id);
    seenInFile.add(`host:${host}`);
    const existing = existingById.get(firm.firm_id);
    if (existing?.origin === 'linkaro') { skip('already_linkaro'); continue; }
    if (existing?.origin === 'local_verified') {
      if (existing.source_missing === 1) toRestore.push(firm.firm_id);
      else report.unchanged += 1;
      continue;
    }
    const owner = hostOwner.get(host);
    if (owner && owner !== firm.firm_id) { skip('duplicate_domain', `domain already used by ${owner}`); continue; }
    toAdd.push(firm);
    report.added.push({ firm_id: firm.firm_id, company_name: firm.company_name, website: firm.website, level: firm.level });
  }
  report.restored = toRestore.length;

  if (options.apply) {
    inTransaction(db, () => {
      const insert = db.prepare(
        `INSERT INTO firms (firm_id, company_name, website, website_status, city, postcode, sic_codes, sector, source_code, first_seen_at, last_synced_at,
                            origin, local_verified_at, local_evidence)
         VALUES (?, ?, ?, 'probable', ?, ?, '[]', NULL, ?, ?, ?, 'local_verified', ?, ?)`,
      );
      for (const firm of toAdd) {
        insert.run(firm.firm_id, firm.company_name, firm.website, firm.city, firm.postcode, firm.origin_source, options.nowIso, options.nowIso, firm.verified_at,
          JSON.stringify({ level: firm.level, evidence: firm.evidence, origin_source: firm.origin_source }));
        enqueueFirm(db, firm.firm_id, options.nowIso);
      }
      for (const id of toRestore) {
        db.prepare('UPDATE firms SET source_missing = 0 WHERE firm_id = ? AND origin = ?').run(id, 'local_verified');
        enqueueFirm(db, id, options.nowIso);
      }
    });
  }
  return report;
}

export interface RemoveReport {
  apply: boolean;
  purge: boolean;
  matched: Array<{ firm_id: string; company_name: string }>;
  audits_deleted: number;
}

/**
 * Wycofanie wpisów lokalnych. Domyślnie próba. `purge = false`: ukrycie (source_missing = 1, odwracalne, audyty zostają);
 * `purge = true`: twarde usunięcie wpisu, jego audytów i kolejki. Nigdy nie dotyka firm z origin = linkaro.
 */
export function removeLocalFirms(db: DatabaseSync, target: { firmId: string } | { all: true }, options: { apply: boolean; purge: boolean }): RemoveReport {
  const rows = ('all' in target
    ? db.prepare(`SELECT firm_id, company_name FROM firms WHERE origin = 'local_verified'`).all()
    : db.prepare(`SELECT firm_id, company_name FROM firms WHERE origin = 'local_verified' AND firm_id = ?`).all(target.firmId)) as Array<{ firm_id: string; company_name: string }>;
  const report: RemoveReport = { apply: options.apply, purge: options.purge, matched: rows, audits_deleted: 0 };
  if (!options.apply || rows.length === 0) return report;
  inTransaction(db, () => {
    for (const { firm_id } of rows) {
      db.prepare('DELETE FROM audit_queue WHERE firm_id = ?').run(firm_id);
      if (!options.purge) {
        db.prepare(`UPDATE firms SET source_missing = 1 WHERE firm_id = ? AND origin = 'local_verified'`).run(firm_id);
        continue;
      }
      db.prepare('DELETE FROM audit_latest WHERE firm_id = ?').run(firm_id);
      report.audits_deleted += Number(db.prepare('DELETE FROM audits WHERE firm_id = ?').run(firm_id).changes);
      db.prepare(`DELETE FROM firms WHERE firm_id = ? AND origin = 'local_verified'`).run(firm_id);
    }
  });
  return report;
}
