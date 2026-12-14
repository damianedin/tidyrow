import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { DEVICE_IDLE_MS, PairedDevices, remoteAllowed } from '../server/devices.js';
import { isPushEndpoint } from './push.js';

test('spoza komputera tylko moduł Intencji', () => {
  for (const path of ['/api/intent', '/intent', '/api/admin/session']) assert.ok(remoteAllowed('GET', path), path);
  for (const path of ['/api/intent/5/decision', '/api/push/subscribe', '/api/push/test']) assert.ok(remoteAllowed('POST', path), path);
  for (const path of ['/api/company360', '/api/firms', '/api/summary', '/api/audits/1', '/api/contracts/library/01.pdf', '/api/devices', '/api/control', '/company360.js', '/app.js'])
    assert.equal(remoteAllowed('GET', path), false, path);
  for (const path of ['/api/intent', '/api/admin/login-code', '/api/phone-link', '/api/devices/1/revoke', '/api/company360/x/decision', '/api/sync', '/api/control'])
    assert.equal(remoteAllowed('POST', path), false, path);
});

test('parowanie: jeden telefon, związany z adresem, odwoływalny, wygasa po bezczynności', () => {
  let now = Date.parse('2026-12-12T12:00:00Z');
  const devices = new PairedDevices(openDatabase(':memory:'), () => now, (ip) => [ip, 'fd7a::1']);
  const first = devices.pair('100.64.0.1');
  assert.ok(devices.resolve(first, '100.64.0.1'));
  assert.equal(devices.resolve(first, '100.64.0.2'), null, 'inny adres');
  assert.ok(devices.resolve(first, 'fd7a::1'), 'drugi adres tego samego urządzenia');
  const second = devices.pair('100.64.0.1');
  assert.equal(devices.resolve(first, '100.64.0.1'), null, 'nowe parowanie zastępuje stare');
  assert.ok(devices.revoke(devices.resolve(second, '100.64.0.1')!.id));
  assert.equal(devices.resolve(second, '100.64.0.1'), null, 'unieważnione');
  const third = devices.pair('100.64.0.1');
  now += DEVICE_IDLE_MS + 1;
  assert.equal(devices.resolve(third, '100.64.0.1'), null, 'bezczynność');
});

test('push wysyłany tylko do usług przeglądarek', () => {
  assert.ok(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
  for (const url of ['http://fcm.googleapis.com/x', 'https://127.0.0.1:8787/api', 'https://fcm.googleapis.com.evil.test/x', 'nonsense']) assert.equal(isPushEndpoint(url), false, url);
});
