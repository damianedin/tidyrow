import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { CONTRACT_TEMPLATE } from './template.js';

/**
 * Przegląd prawny: osobno dla wzoru umowy i dla Improvement Commitment, zawsze dla KONKRETNEJ wersji (hash treści).
 * Tylko dopisywane zdarzenia człowieka. System niczego sam nie ocenia, nie zatwierdza i nie wysyła.
 * Droga: gotowe → u solicitora → opinia → zgoda Oskara. Nowa treść = nowy hash = przegląd od początku.
 */

export const LEGAL_DOCUMENTS = ['contract', 'commitment'] as const;
export type LegalDocument = (typeof LEGAL_DOCUMENTS)[number];
export type LegalStatus = 'DRAFT' | 'READY_FOR_LEGAL_REVIEW' | 'LEGAL_REVIEW_IN_PROGRESS' | 'LEGAL_CHANGES_REQUIRED'
  | 'READY_FOR_DAMIAN_APPROVAL' | 'LEGAL_TEMPLATE_APPROVED' | 'SUPERSEDED';
export type LegalAction = 'ready' | 'sent' | 'result' | 'approve';

const hashOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

export const currentVersions = (): Record<LegalDocument, string> => ({
  contract: CONTRACT_TEMPLATE.hash,
  commitment: hashOf(JSON.stringify(CONTRACT_TEMPLATE.improvement_commitment)),
});

const contentOf = (document: LegalDocument) => JSON.stringify(document === 'contract' ? CONTRACT_TEMPLATE : CONTRACT_TEMPLATE.improvement_commitment);

export interface LegalEvent {
  document: LegalDocument; version_hash: string; action: LegalAction; solicitor: string | null; review_date: string | null;
  result: 'APPROVED' | 'CHANGES_REQUIRED' | null; notes: string | null; decided_by: string; created_at: string;
}

const events = (db: DatabaseSync, document: LegalDocument) =>
  db.prepare('SELECT document, version_hash, action, solicitor, review_date, result, notes, decided_by, created_at FROM legal_events WHERE document = ? ORDER BY id')
    .all(document) as unknown as LegalEvent[];

function statusFrom(all: LegalEvent[], hash: string): LegalStatus {
  const mine = all.filter((event) => event.version_hash === hash);
  const last = mine.at(-1);
  if (!last) {
    // Po uwagach solicitora nowa treść jest szkicem, dopóki człowiek nie oznaczy jej jako gotowej.
    const previous = all.filter((event) => event.action === 'result').at(-1);
    return previous?.result === 'CHANGES_REQUIRED' ? 'DRAFT' : 'READY_FOR_LEGAL_REVIEW';
  }
  if (last.action === 'ready') return 'READY_FOR_LEGAL_REVIEW';
  if (last.action === 'sent') return 'LEGAL_REVIEW_IN_PROGRESS';
  if (last.action === 'approve') return 'LEGAL_TEMPLATE_APPROVED';
  return last.result === 'APPROVED' ? 'READY_FOR_DAMIAN_APPROVAL' : 'LEGAL_CHANGES_REQUIRED';
}

export interface LegalDocumentView {
  document: LegalDocument; hash: string; status: LegalStatus;
  review: { solicitor: string; review_date: string; result: string; notes: string | null; recorded_by: string } | null;
  history: LegalEvent[];
  superseded: string[];
}

export function legalDocument(db: DatabaseSync, document: LegalDocument): LegalDocumentView {
  const all = events(db, document);
  const hash = currentVersions()[document];
  const result = all.filter((event) => event.version_hash === hash && event.action === 'result').at(-1);
  return {
    document, hash, status: statusFrom(all, hash),
    review: result ? { solicitor: result.solicitor!, review_date: result.review_date!, result: result.result!, notes: result.notes, recorded_by: result.decided_by } : null,
    history: all,
    superseded: [...new Set(all.map((event) => event.version_hash).filter((value) => value !== hash))],
  };
}

export const legalOverview = (db: DatabaseSync) => ({ contract: legalDocument(db, 'contract'), commitment: legalDocument(db, 'commitment') });

/** Czy podana wersja dokumentu ma zapisaną zgodę Oskara (po opinii solicitora). Starsza wersja zostaje zatwierdzona dla swoich umów. */
export const versionApproved = (db: DatabaseSync, document: LegalDocument, hash: string): boolean =>
  events(db, document).some((event) => event.version_hash === hash && event.action === 'approve');

/** ACTIVE TEMPLATE: obecny standardowy wzór umowy. Improvement Commitment ma własną drogę i nie blokuje umów. */
export const legalApproved = (db: DatabaseSync) => legalDocument(db, 'contract').status === 'LEGAL_TEMPLATE_APPROVED';

export class LegalError extends Error {}

const ALLOWED: Record<LegalAction, LegalStatus[]> = {
  ready: ['DRAFT'],
  sent: ['READY_FOR_LEGAL_REVIEW'],
  result: ['READY_FOR_LEGAL_REVIEW', 'LEGAL_REVIEW_IN_PROGRESS'],
  approve: ['READY_FOR_DAMIAN_APPROVAL'],
};

export interface LegalInput {
  document?: string; version?: string; solicitor?: string; review_date?: string; result?: string; notes?: string;
}

export function recordLegal(db: DatabaseSync, action: LegalAction, input: LegalInput, by: string, now: string): void {
  const document = input.document as LegalDocument;
  if (!LEGAL_DOCUMENTS.includes(document)) throw new LegalError('Wskaż dokument: umowa albo Improvement Commitment');
  const { status, hash } = legalDocument(db, document);
  if (input.version !== hash) throw new LegalError(`Przegląd musi dotyczyć obecnej wersji #${hash}`);
  if (!ALLOWED[action].includes(status)) throw new LegalError(`Działanie niedostępne przy statusie ${status}`);
  const isResult = action === 'result';
  const solicitor = input.solicitor?.trim() ?? '';
  const date = input.review_date?.trim() ?? '';
  if (isResult) {
    if (solicitor.length < 3) throw new LegalError('Podaj solicitora / kancelarię');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date > now.slice(0, 10)) throw new LegalError('Data przeglądu: RRRR-MM-DD, nie z przyszłości');
    if (input.result !== 'APPROVED' && input.result !== 'CHANGES_REQUIRED') throw new LegalError('Wynik: APPROVED albo CHANGES_REQUIRED');
  }
  db.prepare('INSERT INTO legal_events (document, version_hash, action, solicitor, review_date, result, notes, content, decided_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(document, hash, action, isResult ? solicitor : null, isResult ? date : null, isResult ? input.result! : null, input.notes?.trim() || null, contentOf(document), by, now);
}
