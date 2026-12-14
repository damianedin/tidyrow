import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { integrations, testMeta } from './integrations.js';

const sources = [{ id: 'companies_house', state: 'ACTIVE' }, { id: 'linkaro', state: 'ACTIVE' }, { id: 'brave', state: 'ACTIVE' }];
const by = (list: ReturnType<typeof integrations>) => Object.fromEntries(list.map((item) => [item.id, item]));

test('integration states are honest: red only for a real error, one next step at most', () => {
  const all = integrations({ sources, metaToken: false, metaTest: null });
  const map = by(all);
  assert.equal(map.manual!.state, 'ACTIVE');
  assert.equal(map.facebook_group!.tone, 'grey');
  assert.equal(map.x!.state, 'NEEDS_PAID');
  assert.equal(map.facebook_page!.state, 'NEEDS_LOGIN');
  assert.ok(all.every((item) => item.tone !== 'red'), 'missing configuration is not an error');
  assert.equal(by(integrations({ sources: [], metaToken: false, metaTest: null })).brave!.state, 'ERROR');
});

test('a Meta token alone never makes a source ACTIVE; a rejected token is an error', async () => {
  assert.equal(by(integrations({ sources, metaToken: true, metaTest: { ok: true, detail: 'ok', checked_at: '' } })).facebook_page!.state, 'NOT_CONNECTED');
  assert.equal(by(integrations({ sources, metaToken: true, metaTest: { ok: false, detail: 'no', checked_at: '' } })).facebook_page!.tone, 'red');
  const file = join(mkdtempSync(join(tmpdir(), 'meta-')), 'token');
  writeFileSync(file, 'secret-value\n');
  let sent = '';
  const result = await testMeta(file, (async (url: string, init: RequestInit) => { sent = String((init.headers as Record<string, string>).Authorization); assert.doesNotMatch(url, /secret-value/); return new Response('{}', { status: 401 }); }) as typeof fetch);
  assert.equal(sent, 'Bearer secret-value');
  assert.doesNotMatch(result.detail, /secret-value/);
  assert.equal(result.ok, false);
});
