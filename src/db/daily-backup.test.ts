import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from './db.js';
import { upsertFirm } from './repo.js';
import { dailyBackup } from './daily-backup.js';

test('daily backup restores the data and runs once a day', () => {
  const dir = mkdtempSync(join(tmpdir(), "tidyrow-bk-'"));
  const db = openDatabase(join(dir, 'live.sqlite'));
  upsertFirm(db, { firm_id: 'f1', company_name: 'A', website: 'https://sparval.fictional', website_status: 'confirmed', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'x' } as never, '2026-12-12T10:00:00.000Z');
  const first = dailyBackup(db, join(dir, 'daily'), '2026-12-12T10:00:00.000Z');
  assert.equal(first.created, true);
  assert.equal(dailyBackup(db, join(dir, 'daily'), '2026-12-12T23:00:00.000Z').created, false);
  const copy = new DatabaseSync(first.file, { readOnly: true });
  assert.equal((copy.prepare('SELECT company_name FROM firms').get() as { company_name: string }).company_name, 'A');
  copy.close();
  db.close();
});
