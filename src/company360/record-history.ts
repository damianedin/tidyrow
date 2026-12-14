import { anchorsOf } from './company-edits.js';

/**
 * Historia firmy (szkice i decyzje w `message_drafts`, sygnały intencji) jest zapisana pod kluczem rekordu z chwili zapisu.
 * Klucz zmienia się przy promocji (lead/candidate/firm → company), więc historię czytamy po wszystkich identyfikatorach rekordu.
 * Nic nie przepisujemy: wiersze zostają pod starym kluczem jako ślad audytowy.
 */
export const historyKeys = (key: string, ids: Parameters<typeof anchorsOf>[1]): string[] => anchorsOf(key, ids);

export interface StoredDraft { company_key: string; kind: string; status: string; updated_at: string }

const decided = (draft: StoredDraft): boolean => draft.status === 'APPROVED' || draft.status === 'REJECTED';

/** Jeden obowiązujący wiersz na rodzaj: decyzja człowieka przed szkicem, potem najnowszy zapis. */
export function currentDrafts<T extends StoredDraft>(rows: readonly T[]): Map<T['kind'], T> {
  const current = new Map<T['kind'], T>();
  for (const row of rows) {
    const held = current.get(row.kind);
    if (!held || (decided(row) !== decided(held) ? decided(row) : row.updated_at > held.updated_at)) current.set(row.kind, row);
  }
  return current;
}
