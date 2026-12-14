/** MAILBOX RETENTION REVIEW = MANUAL / co 6 miesięcy. System tylko przypomina; żadnej poczty nie usuwa. */
import type { DatabaseSync } from 'node:sqlite';
import { mailState, setMailState } from '../inbox/mailbox.js';

export const POLICY_START = '2026-12-13';
const KEY = 'mailbox_review_done';

export function mailboxReview(db: DatabaseSync, now = new Date()): { last: string | null; next_due: string; due: boolean } {
  const last = mailState(db, KEY) ?? null;
  const next = new Date(last ?? POLICY_START);
  next.setUTCMonth(next.getUTCMonth() + 6);
  const nextDue = next.toISOString().slice(0, 10);
  return { last, next_due: nextDue, due: now.toISOString().slice(0, 10) >= nextDue };
}
export const markMailboxReviewed = (db: DatabaseSync, now = new Date()): void => { setMailState(db, KEY, now.toISOString().slice(0, 10)); };
