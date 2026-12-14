/** Retencja po stronie Tidyrow: baza Company 360 (kopie korespondencji) i pliki kopii zapasowych. */
import { existsSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

interface Redaction { name: string; table: string; where: string; set: string | null }
const PROJECT = `SELECT firm_id FROM work_completions UNION SELECT firm_id FROM sow_versions UNION SELECT firm_id FROM change_events UNION SELECT substr(company_key, instr(company_key, ':') + 1) FROM contract_events`;
/** Dowody umowy i projektu trzymamy 5 lat: korespondencja firm z projektem nie jest redagowana. */
const NO_PROJECT = `(company_key IS NULL OR substr(company_key, instr(company_key, ':') + 1) NOT IN (${PROJECT}))`;
const year = (column: string) => `julianday(${column}) < julianday(:now, '-12 months')`;

/** Treść i dane osobowe znikają po 12 miesiącach; wiersz (fakt i data) zostaje. Sprzeciwy zostają nietknięte. */
export const REDACTIONS: Redaction[] = [
  { name: 'c360_inbound_redact', table: 'inbound_messages', where: `body_text <> '' AND classification <> 'DO_NOT_CONTACT' AND ${NO_PROJECT} AND ${year('received_at')}`,
    set: "from_address = '', from_name = NULL, subject = '', body_text = '', attachments = '[]', reply_subject = NULL, reply_text = NULL, reply_review = NULL" },
  { name: 'c360_outbound_redact', table: 'outbound_messages', where: `body_text <> '' AND ${NO_PROJECT} AND ${year('created_at')}`, set: "recipient = '', subject = '', body_text = ''" },
  { name: 'c360_intent_redact', table: 'intent_signals', where: `text <> '' AND ${year('created_at')}`, set: "text = '', url = NULL, location = NULL, suggested_response = NULL, reasons = '[]', dedupe_key = NULL, source_url = NULL, area = NULL, business_name = NULL, business_url = NULL, author_public = NULL" },
  { name: 'c360_approval_redact', table: 'message_approvals', where: `body_text <> '' AND ${NO_PROJECT} AND ${year('decided_at')}`, set: "recipient = '', subject = '', body_text = ''" },
  // Zapisane sprawdzenia kontaktów: 6 miesięcy od ostatniego sprawdzenia, potem wiersz znika.
  { name: 'c360_checks_expired', table: 'contact_verifications', where: `${NO_PROJECT} AND julianday(checked_at) < julianday(:now, '-6 months')`, set: null },
  { name: 'c360_edits_expired', table: 'company_edits', where: `${NO_PROJECT.replaceAll('company_key', 'record_key')} AND julianday(edited_at) < julianday(:now, '-6 months')`, set: null },
];

/** Firmy, których retencja LINKARO nie rusza: sprzeciw i projekt bezterminowo, rozmowa 12 miesięcy, sama wysyłka 6 miesięcy. */
export function protectedCompanies(db: DatabaseSync, now = new Date()): string[] {
  const since = (months: number) => { const date = new Date(now); date.setUTCMonth(date.getUTCMonth() - months); return `julianday(created_at) >= julianday('${date.toISOString()}')`; };
  const keys = ([['contact_holds', '1'], ['inbound_messages', since(12)], ['funnel_events', since(12)], ['outbound_messages', since(6)], ['first_contact_sends', since(6)]] as const)
    .map(([table, recent]) => `SELECT substr(company_key, instr(company_key, ':') + 1) AS id FROM ${table} WHERE company_key IS NOT NULL AND ${recent}`);
  return (db.prepare(`SELECT DISTINCT id FROM (${[...keys, ...PROJECT.split(' UNION ').map((q) => q.replace(/^SELECT (.*?) FROM/, 'SELECT $1 AS id FROM'))].join(' UNION ')})`).all() as Array<{ id: string }>).map((row) => row.id);
}

/** Zapisane wyniki sprawdzeń zredukowanych kandydatów też są częścią profilu. */
export function candidateChecks(db: DatabaseSync, ids: string[], apply: boolean): number {
  const match = "company_key IN (SELECT 'candidate:' || value FROM json_each(?))";
  const list = JSON.stringify(ids);
  const n = (db.prepare(`SELECT count(*) AS n FROM contact_verifications WHERE ${match}`).get(list) as { n: number }).n;
  if (apply && n) db.prepare(`DELETE FROM contact_verifications WHERE ${match}`).run(list);
  return n;
}

/** Liczy (dry run) albo redaguje. Tabele tylko do dopisywania: blokada zdjęta i przywrócona w tej samej transakcji. */
export function redactLocal(db: DatabaseSync, now: Date, apply: boolean): Record<string, number> {
  const counts: Record<string, number> = {};
  const params = { ':now': now.toISOString() };
  for (const item of REDACTIONS) {
    counts[item.name] = (db.prepare(`SELECT count(*) AS n FROM ${item.table} WHERE ${item.where}`).get(params) as { n: number }).n;
    if (!apply || !counts[item.name]) continue;
    const triggers = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ? AND (sql LIKE '%UPDATE%' OR sql LIKE '%DELETE%')").all(item.table) as Array<{ name: string; sql: string }>;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const trigger of triggers) db.exec(`DROP TRIGGER ${trigger.name}`);
      db.prepare(item.set === null ? `DELETE FROM ${item.table} WHERE ${item.where}` : `UPDATE ${item.table} SET ${item.set} WHERE ${item.where}`).run(params);
      for (const trigger of triggers) db.exec(trigger.sql);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return counts;
}

export interface BackupRule { days: number; keep_newest: number; folders: string[] }
const DATABASE_COPY = /\.(dump|sqlite|sql)$/i;

/** Pliki kopii bazy starsze niż limit; w każdym folderze zawsze zostaje kilka najnowszych. */
export function expiredBackups(rule: BackupRule, now: Date): string[] {
  return rule.folders.filter((folder) => existsSync(folder)).flatMap((folder) => readdirSync(folder)
    .filter((name) => DATABASE_COPY.test(name))
    .map((name) => ({ file: join(folder, name), time: statSync(join(folder, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time)
    .slice(rule.keep_newest)
    .filter((item) => now.getTime() - item.time > rule.days * 86_400_000)
    .map((item) => item.file));
}
export const pruneBackups = (files: string[]): void => files.forEach((file) => unlinkSync(file));
