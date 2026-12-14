import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { openDatabase } from '../db/db.js';
import { expiredBackups, protectedCompanies, redactLocal } from './local.js';
import { protect } from './retention.js';
import { upsertFirm } from '../db/repo.js';

test('old correspondence is emptied, an objection is kept and the append-only guard comes back', () => {
  const db = openDatabase(':memory:');
  const add = db.prepare("INSERT INTO inbound_messages (message_id, brand, from_address, subject, body_text, received_at, classification, confidence, action, needs_damian, created_at) VALUES (?, 'TIDYROW', 'a@b.example', 's', 'body', ?, ?, 1, 'NONE', 0, ?)");
  add.run('old', '2026-01-01T00:00:00Z', 'OTHER', 'x');
  add.run('stop', '2026-01-01T00:00:00Z', 'DO_NOT_CONTACT', 'x');
  add.run('new', '2027-12-01T00:00:00Z', 'OTHER', 'x');
  assert.equal(redactLocal(db, new Date('2028-01-01'), false).c360_inbound_redact, 1);
  redactLocal(db, new Date('2028-01-01'), true);
  assert.deepEqual(db.prepare('SELECT body_text FROM inbound_messages ORDER BY id').all().map((r) => (r as { body_text: string }).body_text), ['', 'body', 'body']);
  assert.throws(() => db.exec("UPDATE inbound_messages SET body_text = 'x'"), 'guard restored');
});

test('backups: only old database copies, newest always stay', () => {
  const folder = mkdtempSync(join(tmpdir(), 'ret-'));
  for (const [name, days] of [['a.dump', 200], ['b.dump', 150], ['c.dump', 1], ['notes.txt', 500]] as const) {
    writeFileSync(join(folder, name), 'x');
    const at = new Date(Date.now() - days * 86_400_000);
    utimesSync(join(folder, name), at, at);
  }
  assert.deepEqual(expiredBackups({ days: 90, keep_newest: 2, folders: [folder] }, new Date()), [join(folder, 'a.dump')]);
  rmSync(folder, { recursive: true });
});

test('every free-text or identifying column of an old intent post is cleared', () => {
  const db = openDatabase(':memory:');
  const personal = ['url', 'location', 'suggested_response', 'dedupe_key', 'source_url', 'area', 'business_name', 'business_url', 'author_public'];
  db.prepare(`INSERT INTO intent_signals (source, text, observed_at, intent_score, intent_level, reasons, created_by, created_at, ${personal.join(',')})
    VALUES ('manual', 'post', 'x', 90, 'HIGH', '["quote"]', 'Oskar', '2026-01-01T00:00:00Z', ${personal.map(() => "'secret'").join(',')})`).run();
  redactLocal(db, new Date('2028-01-01'), true);
  const row = db.prepare('SELECT * FROM intent_signals').get() as Record<string, unknown>;
  assert.deepEqual([row.text, row.reasons, ...personal.map((name) => row[name])], ['', '[]', ...personal.map(() => null)]);
});

test('a firm with Tidyrow history is protected and project correspondence is never emptied', () => {
  const db = openDatabase(':memory:');
  upsertFirm(db, { firm_id: 'p1', company_name: 'P', website: 'https://p.example', website_status: 'confirmed', city: null, postcode: null, sic_codes: [], sector: null, source_code: 'manual' }, 'x');
  db.prepare("INSERT INTO work_completions (firm_id, completed_at, summary, decided_by, created_at) VALUES ('p1', 'x', 's', 'Oskar', 'x')").run();
  db.prepare("INSERT INTO inbound_messages (message_id, brand, from_address, subject, body_text, received_at, company_key, classification, confidence, action, needs_damian, created_at) VALUES ('m', 'TIDYROW', 'a@b.example', 's', 'contract', '2026-01-01T00:00:00Z', 'company:p1', 'OTHER', 1, 'NONE', 0, 'x')").run();
  assert.ok(protectedCompanies(db).includes('p1'));
  assert.equal(redactLocal(db, new Date('2028-01-01'), false).c360_inbound_redact, 0);
  const guarded = protect({ name: 'company_reduce', table: 'companies', where: 'true', set: 'x = 1' }, ['p1']);
  assert.match(guarded.where, /t\.id::text NOT IN \('p1'\)/);
});

test('a mere send protects for six months only and old contact checks expire', () => {
  const db = openDatabase(':memory:');
  db.prepare("INSERT INTO outbound_messages (ref, company_key, kind, recipient, subject, body_text, status, created_at) VALUES ('r', 'company:o1', 'FIRST', 'a@b.example', 's', 'b', 'SENT', '2027-01-01T00:00:00Z')").run();
  assert.ok(protectedCompanies(db, new Date('2027-03-01')).includes('o1'));
  assert.ok(!protectedCompanies(db, new Date('2027-08-01')).includes('o1'));
  db.prepare("INSERT INTO contact_verifications (company_key, field, value, status, source_type, reason, checked_at) VALUES ('company:o1', 'email', 'a@b.example', 'VERIFIED', 'x', 'r', '2027-01-01T00:00:00Z')").run();
  assert.equal(redactLocal(db, new Date('2027-08-01'), true).c360_checks_expired, 1);
});
