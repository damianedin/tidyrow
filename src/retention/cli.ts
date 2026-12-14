/**
 * `npm run retention`                 DRY RUN (liczby).
 * `-- --apply`                        wykonanie: kopia bazy, stan przed/po, lista ID. Na produkcji tylko przy apply_enabled=true.
 * `-- --restore <katalog>`            przywraca rekordy z danego przebiegu.
 * `-- --db <nazwa> [--now <data>]`    kopia testowa (inna data tylko poza produkcją).
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { candidateChecks, expiredBackups, protectedCompanies, pruneBackups, redactLocal, type BackupRule } from './local.js';
import { at, literal, OPERATIONS, protect } from './retention.js';
import { unknownSchema, type Schema } from './safety.js';

process.chdir(fileURLToPath(new URL('../../', import.meta.url)));
const arg = (name: string): string | null => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] ?? '' : null; };
const db = arg('db');
if (db !== null && !/^retention_[a-z0-9_]+$/.test(db)) throw new Error('--db: tylko kopie o nazwie retention_*');
const now = arg('now') ? new Date(arg('now')!) : new Date();
if (arg('now') && !db) throw new Error('--now działa tylko na kopii testowej (--db)');

const exec = (command: string, input?: string): Buffer => execFileSync('docker', ['exec', '-i', 'linkaro-mvp-postgres-1', 'sh', '-c', command], { input, maxBuffer: 512 * 1024 * 1024 });
const psql = (sql: string): string => exec(`psql -v ON_ERROR_STOP=1 -q -U "$POSTGRES_USER" -d "${db ?? '$POSTGRES_DB'}" -At`, sql).toString('utf8').trim();
const rows = (table: string, where: string): Array<Record<string, unknown>> => JSON.parse(psql(`SELECT COALESCE(json_agg(to_jsonb(t)), '[]') FROM ${table} t WHERE ${where}`));
const keyOf = (row: Record<string, unknown>) => String(row.id);
const byIds = (ids: string[]) => `t.id::text IN (${ids.map(literal).join(',')})`;

const restore = arg('restore');
const SCHEMA_FILE = 'config/retention-schema.json';
const PAUSE_FILE = 'data/retention-paused';
const linkaroSchema = (): Schema => JSON.parse(psql("SELECT json_object_agg(table_name, cols) FROM (SELECT table_name, json_agg(column_name ORDER BY column_name) AS cols FROM information_schema.columns WHERE table_schema = 'public' GROUP BY table_name) s"));
function c360Schema(sqlite: DatabaseSync): Schema {
  const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>;
  return Object.fromEntries(tables.map(({ name }) => [name, (sqlite.prepare('SELECT name FROM pragma_table_info(?)').all(name) as Array<{ name: string }>).map((c) => c.name).sort()]));
}
const integrity = (path: string): boolean => {
  const check = new DatabaseSync(path, { readOnly: true });
  try { return (check.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check === 'ok'; } finally { check.close(); }
};
/** To, czego zwykła retencja nigdy nie może zmienić: sprzeciwy, klienci, liczba firm i wysyłek. */
const invariants = (): string => psql("SELECT md5(COALESCE((SELECT string_agg(to_jsonb(s)::text, '' ORDER BY to_jsonb(s)::text) FROM contact_suppressions s), '')), md5(COALESCE((SELECT string_agg(to_jsonb(r)::text, '' ORDER BY to_jsonb(r)::text) FROM company_registrations r), '')), (SELECT count(*) FROM companies), (SELECT count(*) FROM outreach_sends)");
// Kopie do cofnięcia zawierają dane osobowe: 30 dni, sprzątane przy każdym uruchomieniu.
if (existsSync('data/retention')) for (const name of readdirSync('data/retention')) if (name !== restore?.split('/').pop() && Date.now() - statSync(`data/retention/${name}`).mtimeMs > 30 * 86_400_000) rmSync(`data/retention/${name}`, { recursive: true });
if (restore) {
  const saved = JSON.parse(readFileSync(`${restore}/before.json`, 'utf8')) as Array<{ name: string; table: string; deleted: boolean; columns: string[]; rows: unknown[] }>;
  const sql = [...saved].reverse().filter((op) => op.rows.length).map((op) => {
    const source = `jsonb_populate_recordset(NULL::${op.table}, ${literal(JSON.stringify(op.rows))}::jsonb)`;
    return op.deleted ? `INSERT INTO ${op.table} SELECT * FROM ${source};`
      : `UPDATE ${op.table} t SET (${op.columns.join(',')}) = (${op.columns.map((c) => `b.${c}`).join(',')}) FROM ${source} b WHERE t.id = b.id;`;
  });
  psql(`BEGIN;\n${sql.join('\n')}\nCOMMIT;`);
  console.log(`przywrócono: ${saved.reduce((n, op) => n + op.rows.length, 0)} rekordów`);
} else {
  const config = JSON.parse(readFileSync('config/retention.json', 'utf8')) as { apply_enabled?: boolean; scheduled_apply?: boolean; backups: BackupRule };
  const enabled = config.apply_enabled === true;
  const scheduled = process.argv.includes('--scheduled');
  // Harmonogram wykonuje cleanup tylko przy obu zgodach; inaczej codziennie sam DRY RUN.
  let apply = process.argv.includes('--apply') || (scheduled && enabled && config.scheduled_apply === true && !existsSync(PAUSE_FILE));
  if (apply && !db && !enabled) throw new Error('Cleanup produkcyjny wyłączony (config/retention.json: apply_enabled=false).');
  const sqlitePath = process.env.TIDYROW_AUDIT_DB || 'data/audit.sqlite';
  const reader = new DatabaseSync(sqlitePath, { readOnly: true });
  const shielded = protectedCompanies(reader, now);
  const current = { linkaro: linkaroSchema(), company360: c360Schema(reader) };
  if (process.argv.includes('--baseline')) writeFileSync(SCHEMA_FILE, JSON.stringify(current, null, 1));
  // Preflight przed czymkolwiek nieodwracalnym. Bez zapisanego przeglądu schematu nic nie rusza.
  const baseline = existsSync(SCHEMA_FILE) ? JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')) as { linkaro: Schema; company360: Schema } : { linkaro: {}, company360: {} };
  const unknown = [...unknownSchema(baseline.linkaro, current.linkaro).map((c) => `linkaro:${c}`), ...unknownSchema(baseline.company360, current.company360).map((c) => `company360:${c}`)];
  const blocked = unknown.length ? `RETENTION SCHEMA REVIEW REQUIRED: ${unknown.slice(0, 10).join(', ')}` : integrity(sqlitePath) ? null : 'PREFLIGHT FAIL: integrity_check';
  if (blocked && apply) {
    if (!scheduled) throw new Error(blocked);
    apply = false;
  }
  reader.close();
  const plan = OPERATIONS.map((item) => protect(item, shielded)).map((op) => {
    const found = rows(op.table, at(op.where, now));
    return { ...op, rows: found, deleted: op.set === null, columns: Object.keys(found[0] ?? {}) };
  });
  const counts = Object.fromEntries(plan.map((op) => [op.name, op.rows.length]));
  let run: string | null = null;
  const keep = invariants();
  const peek = new DatabaseSync(sqlitePath, { readOnly: true });
  const work = plan.some((op) => op.rows.length) || Object.values(redactLocal(peek, now, false)).some(Boolean);
  peek.close();
  if (apply && !db && work) {
    mkdirSync('data/retention', { recursive: true });
    const copy = `data/retention/company360-${Date.now()}.sqlite`;
    const source = new DatabaseSync(sqlitePath);
    source.exec(`PRAGMA busy_timeout = 10000; VACUUM INTO '${copy.replace(/'/g, "''")}'`);
    source.close();
    if (!integrity(copy)) throw new Error('BACKUP FAIL: Company 360');
  }
  if (apply && plan.some((op) => op.rows.length)) {
    run = `data/retention/${new Date().toISOString().replace(/[:.]/g, '-')}${db ? `-${db}` : ''}`;
    mkdirSync(run, { recursive: true });
    writeFileSync(`${run}/db.dump`, exec(`pg_dump -Fc -U "$POSTGRES_USER" -d "${db ?? '$POSTGRES_DB'}"`));
    const listing = exec('pg_restore -l', readFileSync(`${run}/db.dump`) as unknown as string).toString('utf8');
    if (!plan.every((op) => !op.rows.length || listing.includes(`TABLE DATA public ${op.table} `))) throw new Error('BACKUP FAIL: LINKARO');
    writeFileSync(`${run}/ids.json`, JSON.stringify(Object.fromEntries(plan.map((op) => [op.name, op.rows.map(keyOf)]))));
    writeFileSync(`${run}/before.json`, JSON.stringify(plan));
    const statements = plan.filter((op) => op.rows.length).map((op) => `${op.set === null ? `DELETE FROM ${op.table} t` : `UPDATE ${op.table} t SET ${at(op.set, now)}`} WHERE ${byIds(op.rows.map(keyOf))};`);
    psql(`BEGIN;\n${statements.join('\n')}\nCOMMIT;`);
    writeFileSync(`${run}/after.json`, JSON.stringify(plan.map((op) => ({ name: op.name, rows: op.rows.length ? rows(op.table, byIds(op.rows.map(keyOf))) : [] }))));
  }
  // Company 360 i pliki kopii: tylko przy produkcji (kopia testowa LINKARO ich nie dotyczy).
  if (!db) {
    const sqlite = new DatabaseSync(sqlitePath);
    sqlite.exec('PRAGMA busy_timeout = 10000');
    const reduced = plan.find((op) => op.name === 'candidate_reduce')!.rows.map(keyOf);
    const redactable = { ...redactLocal(sqlite, now, false), c360_candidate_checks: candidateChecks(sqlite, reduced, false) };
    if (apply && Object.values(redactable).some(Boolean)) {
      redactLocal(sqlite, now, true);
      candidateChecks(sqlite, reduced, true);
    }
    sqlite.close();
    const old = expiredBackups(config.backups, now);
    if (apply) pruneBackups(old);
    Object.assign(counts, redactable, { backup_files_expired: old.length });
  }
  if (apply && invariants() !== keep) {
    writeFileSync(PAUSE_FILE, `${new Date().toISOString()} zmieniły się dane chronione, przebieg ${run}\n`);
    console.error('RETENTION PAUSED: protected data changed');
    process.exitCode = 1;
  }
  const [suppressed, review] = psql('SELECT (SELECT count(*) FROM contact_suppressions); SELECT count(*) FROM discovery_candidates WHERE status = \'needs_review\'').split('\n').map(Number);
  appendFileSync('data/retention-audit.jsonl', `${JSON.stringify({ at: new Date().toISOString(), db: db ?? 'production', mode: apply ? 'APPLY' : 'DRY_RUN', scheduled, blocked, protected_unchanged: invariants() === keep, now: now.toISOString(), counts, run })}\n`);
  console.log(apply ? `APPLY${run ? ` (cofnięcie: --restore ${run})` : ' – nic do zrobienia'}` : 'DRY RUN – nic nie zmieniono', '\n', counts, { suppression_keep: suppressed, needs_human: review }, blocked ?? '');
}
