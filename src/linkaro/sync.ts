import type { DatabaseSync } from 'node:sqlite';
import { inTransaction } from '../db/db.js';
import { enqueueDue, markMissingSince, upsertFirm } from '../db/repo.js';
import type { LinkaroClient } from './client.js';

export interface SyncSummary {
  pages: number;
  seen: number;
  eligible: number;
  added: number;
  changed: number;
  /** Firmy lokalne (local_verified), które LINKARO zaczęło dostarczać oficjalnie. */
  promoted: number;
  /** Nowe firmy wstrzymane jako możliwy duplikat wpisu lokalnego (ta sama domena, brak aliasu). */
  held: number;
  missing: number;
  queued: number;
  rejected: number;
}

export interface SyncOptions {
  now?: () => Date;
  /** Po ilu dniach firma wraca do kolejki na ponowny audyt. */
  reauditAfterDays?: number;
}

/**
 * Synchronizacja LINKARO → baza TidyRow: pobiera tylko firmy z website_status confirmed/probable,
 * zapisuje je i dokłada do kolejki audytów te, które nie miały audytu, mają nowy adres albo są po terminie.
 * LINKARO pozostaje źródłem prawdy: niczego tam nie zapisujemy, a firma znikająca ze źródła jest tylko oznaczana.
 * Oznaczanie brakujących wykonujemy wyłącznie po przejściu WSZYSTKICH stron; błąd w połowie nie oznacza nikogo.
 */
export async function syncFromLinkaro(db: DatabaseSync, client: LinkaroClient, options: SyncOptions = {}): Promise<SyncSummary> {
  const now = options.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const run = db.prepare(`INSERT INTO sync_runs (started_at) VALUES (?)`).run(startedAt);
  const runId = Number(run.lastInsertRowid);
  const summary: SyncSummary = { pages: 0, seen: 0, eligible: 0, added: 0, changed: 0, promoted: 0, held: 0, missing: 0, queued: 0, rejected: 0 };

  try {
    for await (const page of client.fetchAll()) {
      summary.pages += 1;
      summary.seen += page.seen;
      summary.rejected += page.rejected;
      inTransaction(db, () => {
        for (const firm of page.firms) {
          summary.eligible += 1;
          const outcome = upsertFirm(db, firm, now().toISOString());
          if (outcome === 'added') summary.added += 1;
          if (outcome === 'changed') summary.changed += 1;
          if (outcome === 'promoted') summary.promoted += 1;
          if (outcome === 'held_duplicate') summary.held += 1;
        }
      });
    }
    summary.missing = markMissingSince(db, startedAt);
    summary.queued = enqueueDue(db, now().toISOString(), options.reauditAfterDays ?? 30);
    db.prepare(
      `UPDATE sync_runs SET finished_at = ?, status = 'ok', pages = ?, seen = ?, eligible = ?, added = ?, changed = ?, missing = ? WHERE run_id = ?`,
    ).run(now().toISOString(), summary.pages, summary.seen, summary.eligible, summary.added, summary.changed, summary.missing, runId);
    return summary;
  } catch (error) {
    db.prepare(`UPDATE sync_runs SET finished_at = ?, status = 'failed', error = ? WHERE run_id = ?`).run(
      now().toISOString(),
      error instanceof Error ? error.message : String(error),
      runId,
    );
    throw error;
  }
}
