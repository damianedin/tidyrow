import { existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Dzienna kopia bazy Tidyrow: spójna (VACUUM INTO, także przy WAL), sprawdzona integrity_check, jedna na dobę.
 * Niczego nie usuwa. Kopia niekompletna zostaje pod nazwą .part i nie udaje dobrej.
 */
export function dailyBackup(db: DatabaseSync, directory: string, nowIso: string): { created: boolean; file: string } {
  const file = join(directory, `audit-${nowIso.slice(0, 10)}.sqlite`);
  if (existsSync(file)) return { created: false, file };
  mkdirSync(directory, { recursive: true });
  const part = `${file}.${nowIso.slice(11, 19).replace(/:/g, '')}.part`;
  db.exec(`VACUUM INTO '${part.replace(/'/g, "''")}'`);
  const copy = new DatabaseSync(part, { readOnly: true });
  const check = (copy.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check;
  copy.close();
  if (check !== 'ok') throw new Error(`kopia uszkodzona: ${check}`);
  renameSync(part, file);
  return { created: true, file };
}
