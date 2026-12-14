import { test } from 'node:test';
import assert from 'node:assert/strict';
import { messageQueue } from './message-queue.js';
import type { Company360 } from './aggregate.js';
import type { MessagesView } from './message-store.js';

const record = (code: string) => ({ key: 'lead:1', name: { legal: 'Acme', trading: null }, next_action: { code } }) as unknown as Company360;
const view = (patch: object) => () => ({ messages: [{ kind: 'website_review', subject: 's', status: 'CONTENT_READY', review: { verdict: 'READY_FOR_DAMIAN_REVIEW' }, window: { state: 'OPTIONAL_DAMIAN_REVIEW', deadline: '2026-12-14T09:00:00Z' }, ...patch }] }) as unknown as MessagesView;
const lane = (patch: object, code = 'MESSAGE_READY') => messageQueue([record(code)], view(patch))[0]?.lane;

test('a message the system passed is information, not a task', () => {
  assert.equal(lane({}), 'READY');
  assert.equal(lane({ window: { state: 'READY_FOR_QUEUE', deadline: null } }), 'READY');
  assert.equal(lane({ status: 'APPROVED', window: null }, 'PREPARE_CONTACT'), 'READY');
});

test('only real actions become tasks', () => {
  assert.equal(lane({ status: 'DAMIAN_REVIEW_REQUESTED', window: { state: 'DAMIAN_REVIEW_REQUESTED', deadline: null } }, 'REVIEW_MESSAGE'), 'TASK');
  assert.equal(lane({ status: 'NEEDS_HUMAN_EXCEPTION', note: 'x' }, 'REVIEW_MESSAGE'), 'TASK');
  assert.equal(lane({ review: { verdict: 'NEEDS_REVISION' } }, 'REVIEW_MESSAGE'), 'TASK');
  assert.equal(lane({ channel: 'facebook_manual', window: null }, 'FACEBOOK_READY'), 'TASK');
  assert.equal(lane({ kind: 'proposal', window: null }, 'REVIEW_MESSAGE'), 'TASK');
  assert.equal(lane({ window: { state: 'BLOCKED', deadline: null } }), undefined);
  assert.equal(lane({ window: { state: 'SKIPPED', deadline: null, reason: 'Pomijana przy wysyłce.' } }), 'READY');
});
