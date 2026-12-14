import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { addIntentSignal, capabilityFor, decideIntent, IntentDecisionError, runApprovedAction, type SourceCapability } from './intent.js';
import { alertHighIntent } from './intent-alert.js';
import { reviewIntentReply } from './communication-review.js';

const NOW = '2026-12-12T18:00:00.000Z';
const POST = 'Can anyone recommend a web designer? We need a new website for our salon.';
const add = (db: ReturnType<typeof openDatabase>, extra: object = {}) =>
  addIntentSignal(db, { source: 'facebook_group', url: 'https://www.facebook.com/groups/x/posts/1/?fbclid=abc', text: POST, created_by: 'Oskar', ...extra }, 'Tidyrow', NOW);
const code = (value: string) => (error: unknown) => error instanceof IntentDecisionError && error.code === value;

test('ten sam post (inny śledzący adres albo sama treść) nie tworzy duplikatu; alert tylko raz', async () => {
  const db = openDatabase(':memory:');
  const sent: string[] = [];
  const transport = async (alert: { text: string }) => { sent.push(alert.text); };
  const first = add(db);
  await alertHighIntent(db, first, transport, 'https://c360.test');
  const again = add(db, { url: 'https://m.facebook.com/groups/x/posts/1', text: `${POST} ` });
  const pasted = add(db, { url: null });
  assert.deepEqual([again.duplicate, pasted.duplicate, again.id, pasted.id], [true, true, first.id, first.id]);
  await alertHighIntent(db, again, transport, 'https://c360.test');
  assert.equal(add(db, { url: 'https://www.facebook.com/groups/y/posts/2' }).duplicate, false, 'ta sama treść pod innym adresem to inny post');
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /#intent=1/);
});

test('brak oficjalnego API zapisu: nigdy nie ma automatycznej publikacji; zgoda jest wymagana przed akcją API', async () => {
  const db = openDatabase(':memory:');
  const signal = add(db);
  let calls = 0;
  const execute = async () => { calls += 1; return 'reply-1'; };
  assert.equal(signal.action_mode, 'MANUAL');
  decideIntent(db, signal.id, { action: 'approve', decided_by: 'Oskar', content_hash: signal.content_hash }, NOW);
  await assert.rejects(runApprovedAction(db, signal.id, capabilityFor('facebook_group'), execute, 'Oskar', NOW), code('NO_API_WRITE'));
  const writable: SourceCapability = { ...capabilityFor('facebook_page'), write_available: true, action_mode: 'ONE_TAP_API' };
  decideIntent(db, signal.id, { action: 'edit', decided_by: 'Oskar', response: 'Hi – Tidyrow here, happy to help with your website.' }, NOW);
  await assert.rejects(runApprovedAction(db, signal.id, writable, execute, 'Oskar', NOW), code('NOT_APPROVED'));
  assert.equal(calls, 0);
  decideIntent(db, signal.id, { action: 'approve', decided_by: 'Oskar' }, NOW);
  assert.equal((await runApprovedAction(db, signal.id, writable, execute, 'Oskar', NOW)).response_status, 'WAITING_FOR_RESPONSE');
  assert.equal(calls, 1);
});

test('zmiana odpowiedzi unieważnia zgodę; w trybie ręcznym zatwierdzenie nie oznacza POSTED', () => {
  const db = openDatabase(':memory:');
  const signal = add(db);
  assert.equal(signal.review?.verdict, 'PASS');
  const approved = decideIntent(db, signal.id, { action: 'approve', decided_by: 'Oskar', content_hash: signal.content_hash }, NOW);
  assert.deepEqual([approved.approval, approved.response_status, approved.posted, approved.posting], ['APPROVED', 'MANUAL_ACTION_REQUIRED', false, 'not_posted']);
  const edited = decideIntent(db, signal.id, { action: 'edit', decided_by: 'Oskar', response: 'Hi – Tidyrow here, we can look at your website.' }, NOW);
  assert.equal(edited.approval, 'APPROVAL_STALE');
  assert.throws(() => decideIntent(db, signal.id, { action: 'posted_manually', decided_by: 'Oskar' }, NOW), code('NOT_APPROVED'));
  assert.throws(() => decideIntent(db, signal.id, { action: 'approve', decided_by: 'Oskar', content_hash: signal.content_hash }, NOW), code('STALE'));
  assert.throws(() => decideIntent(db, signal.id, { action: 'approve', decided_by: 'Oskar', response: 'We guarantee you the top ranking on Google!' }, NOW), code('REVIEW'));
  decideIntent(db, signal.id, { action: 'edit', decided_by: 'Oskar', response: 'Hi – Tidyrow here, we can look at your website.' }, NOW);
  decideIntent(db, signal.id, { action: 'approve', decided_by: 'Oskar' }, NOW);
  const posted = decideIntent(db, signal.id, { action: 'posted_manually', decided_by: 'Oskar' }, NOW);
  assert.deepEqual([posted.posted, posted.response_status], [true, 'MANUAL_CHECK_REQUIRED']);
});

test('każda gotowa odpowiedź przechodzi review; zwykły post firmowy nie jest leadem', () => {
  const db = openDatabase(':memory:');
  for (const need of ['a new website', 'a CRM', 'a database', 'an online booking system', 'some automation', 'an e-commerce shop', 'SEO help']) {
    const signal = addIntentSignal(db, { source: 'manual', text: `We are looking for ${need}. Can anyone recommend someone?`, created_by: 'Oskar' }, 'Tidyrow', NOW);
    assert.equal(signal.intent_label, 'HIGH_INTENT', need);
    assert.equal(reviewIntentReply(signal.suggested_response!, null).verdict, 'PASS', need);
  }
  for (const text of ['Our booking system is now live, book today.', 'We updated our customer database this week.', 'Proud of our new website, have a look.'])
    assert.equal(addIntentSignal(db, { source: 'manual', text, created_by: 'Oskar' }, 'Tidyrow', NOW).intent_label, 'NOT_RELEVANT', text);
  assert.equal(addIntentSignal(db, { source: 'manual', text: 'Great week at the salon, thank you all!', created_by: 'Oskar' }, 'Tidyrow', NOW).intent_label, 'NOT_RELEVANT');
});
