import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { openDatabase } from '../db/db.js';
import { AdminSessions, SESSION_COOKIE, SESSION_IDLE_MS } from './admin-session.js';
import { PairedDevices } from './devices.js';

const req = (headers: Record<string, string> = {}) => ({ headers }) as unknown as IncomingMessage;

test('a session survives a restart, background polling does not keep it alive, and no raw id is stored', () => {
  const db = openDatabase(':memory:');
  let now = 1_000_000;
  const make = () => new AdminSessions(new Set(['http://127.0.0.1:1']), new PairedDevices(db), () => ({ remote: false, peer: null }), () => now, false, db);
  const first = make();
  const cookie = first.redeem(req(), first.issueLoginCode().code)!.cookie.split(';')[0]!;
  const id = cookie.slice(SESSION_COOKIE.length + 1);
  const csrf = first.info(req({ cookie })).csrf!;
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM admin_sessions').all()), new RegExp(id));

  const restarted = make();
  assert.equal(restarted.info(req({ cookie })).csrf, csrf);
  assert.equal(restarted.authorizesWrite(req({ cookie, origin: 'http://127.0.0.1:1', 'x-csrf-token': csrf })), true);

  // aktywna praca: długo po pierwotnym limicie nadal zalogowany
  for (let i = 0; i < 6; i++) { now += SESSION_IDLE_MS / 2; assert.equal(restarted.authenticated(req({ cookie })), true); }
  // porzucona karta: samo odpytywanie w tle nie przedłuża
  now += SESSION_IDLE_MS / 2;
  assert.equal(restarted.authenticated(req({ cookie, 'x-c360-idle': '1' })), true);
  now += SESSION_IDLE_MS / 2;
  assert.equal(restarted.authenticated(req({ cookie, 'x-c360-idle': '1' })), false);
  assert.equal(make().authenticated(req({ cookie })), false);
});
