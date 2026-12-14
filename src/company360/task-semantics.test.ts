import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyTask, type TaskFacts } from './task-semantics.js';

const NONE: TaskFacts = { suppressed: false, contacted_before: false };
const SUPPRESSED: TaskFacts = { suppressed: true, contacted_before: true };

// Kształty zgodne z żywym API (/api/company360 → next): kody, priorytety i aktorzy odpowiadają produkcyjnym stanom.
const easyClean = { code: 'WAIT_AUDIT_INTEREST', priority: 'WAITING', actor: 'klient', blocked: null, group: 'OCZEKIWANIE' } as const;
const kindCare = { ...easyClean } as const;
const sabs = { code: 'CONTACT_MISSING', priority: 'ACTION_REQUIRED', actor: 'ty', blocked: 'READY FOR CONTACT: brak potwierdzonego kanału kontaktu', group: 'DO_PRZYGOTOWANIA' } as const;
const aix = { ...sabs } as const;
const uncertain = { code: 'REPLY_NEEDS_OSKAR', priority: 'ACTION_REQUIRED', actor: 'ty', blocked: null, group: 'DECYZJE' } as const;
const identityConflict = { code: 'IDENTITY', priority: 'CRITICAL', actor: 'ty', blocked: null, group: 'PILNE' } as const;
const messageReady = { code: 'MESSAGE_READY', priority: 'WAITING', actor: 'brak', blocked: null, group: 'OCZEKIWANIE' } as const;
const doNotContact = { code: 'DO_NOT_CONTACT', priority: 'COMPLETE', actor: 'brak', blocked: null, group: null } as const;
const alreadyContacted = { code: 'REVIEW_LEAD', priority: 'ACTION_REQUIRED', actor: 'ty', blocked: null, group: 'DECYZJE' } as const;
const hardBlock = { code: 'HARD_BLOCK', priority: 'ACTION_REQUIRED', actor: 'prawnik', blocked: 'Blokada: brak podpisanej umowy', group: 'DECYZJE' } as const;

test('UNCERTAIN / NEEDS_OSKAR is a true human task', () => {
  assert.deepEqual(classifyTask(uncertain, NONE), { task: 'TASK', group: 'DECYZJE' });
});

test('real identity conflict stays a human task (critical)', () => {
  assert.deepEqual(classifyTask(identityConflict, NONE), { task: 'TASK', group: 'PILNE' });
});

test('Easy Clean waits for the customer, is not a task', () => {
  assert.deepEqual(classifyTask(easyClean, NONE), { task: 'WAITING', group: 'OCZEKIWANIE' });
});

test('Kind Care waits for the customer, is not a task', () => {
  assert.deepEqual(classifyTask(kindCare, NONE), { task: 'WAITING', group: 'OCZEKIWANIE' });
});

test('SABs: system still verifies contact data (CONTACT_MISSING), not a task', () => {
  assert.deepEqual(classifyTask(sabs, NONE), { task: 'WAITING', group: 'OCZEKIWANIE' });
});

test('AIX suppressed (DO_NOT_CONTACT / LINKARO hold) goes to NIE KONTAKTOWAĆ, not a task', () => {
  assert.deepEqual(classifyTask(aix, SUPPRESSED), { task: 'DO_NOT_CONTACT', group: 'NIE_KONTAKTOWAC' });
});

test('explicit DO_NOT_CONTACT next action goes to NIE KONTAKTOWAĆ', () => {
  assert.deepEqual(classifyTask(doNotContact, NONE), { task: 'DO_NOT_CONTACT', group: 'NIE_KONTAKTOWAC' });
});

test('suppression overrides any task, even an unresolved human decision', () => {
  assert.deepEqual(classifyTask(uncertain, SUPPRESSED), { task: 'DO_NOT_CONTACT', group: 'NIE_KONTAKTOWAC' });
});

test('hard block (non-owner actor with blocked reason) goes to ZABLOKOWANE', () => {
  assert.deepEqual(classifyTask(hardBlock, NONE), { task: 'BLOCKED', group: 'ZABLOKOWANE' });
});

test('WAITING-priority automatic state is never a task', () => {
  assert.deepEqual(classifyTask(messageReady, NONE), { task: 'WAITING', group: 'OCZEKIWANIE' });
});

test('a sales step after prior LINKARO contact is informational, not a task', () => {
  assert.deepEqual(classifyTask(alreadyContacted, { suppressed: false, contacted_before: true }), { task: 'INFO', group: null });
});

test('an identity conflict stays a task even after prior contact', () => {
  assert.deepEqual(classifyTask(identityConflict, { suppressed: false, contacted_before: true }), { task: 'TASK', group: 'PILNE' });
});

test('completed or deferred items are informational only', () => {
  assert.deepEqual(classifyTask({ code: 'OUT_OF_PIPELINE', priority: 'COMPLETE', actor: 'brak', blocked: null, group: null }, NONE), { task: 'INFO', group: null });
  assert.deepEqual(classifyTask({ code: 'DEFERRED', priority: 'COMPLETE', actor: 'brak', blocked: null, group: null }, NONE), { task: 'INFO', group: null });
});
