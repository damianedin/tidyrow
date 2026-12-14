import type { DatabaseSync } from 'node:sqlite';
import { applyScore, claimBatch, completePageSpeed, failQueueItem, finishSignalsStage, saveAudit, type QueueItem } from '../db/repo.js';
import { collectSignals, type AuditFetcher } from './collect.js';
import { fetchPageSpeedMobile, type PageSpeedOutcome } from './pagespeed.js';

export interface RunnerOptions {
  now?: () => Date;
  /** Ile wpisów pobrać z kolejki w jednym przebiegu (dzienny limit ustawia wywołujący). */
  limit: number;
  /** Ile firm audytować równolegle. Tempo względem pojedynczej domeny ogranicza fetcher. */
  concurrency?: number;
  leaseMs?: number;
  maxAttempts?: number;
  backoffMs?: number;
  pageSpeed?: (finalUrl: string) => Promise<PageSpeedOutcome>;
  /** false = pomiń etap PageSpeed (audyty zostają `partial`). */
  runPageSpeed?: boolean;
}

export interface RunSummary {
  claimed: number;
  signalsDone: number;
  pageSpeedDone: number;
  failed: number;
}

/** Przetwarza jeden wpis kolejki. Błąd nieoczekiwany wraca do kolejki z odstępem; błędy stron kończą się statusem audytu. */
async function processItem(db: DatabaseSync, fetcher: AuditFetcher, item: QueueItem, options: RunnerOptions, summary: RunSummary): Promise<void> {
  const now = options.now ?? (() => new Date());
  const retry = { maxAttempts: options.maxAttempts ?? 3, backoffMs: options.backoffMs ?? 15 * 60_000 };
  const startedMs = Date.now();
  try {
    if (item.stage === 'signals') {
      const result = await collectSignals(fetcher, item.website);
      const status = result.status === 'ok' ? 'partial' : result.status;
      const auditId = saveAudit(db, {
        firmId: item.firm_id,
        companyName: item.company_name,
        website: item.website,
        auditDateIso: now().toISOString(),
        status,
        facts: result.status === 'ok' ? result.signals : null,
        signalsVersion: result.status === 'ok' ? result.signalsVersion : null,
        httpStatus: result.status === 'ok' ? result.httpStatus : null,
        durationMs: Date.now() - startedMs,
        error: result.status === 'ok' ? null : result.error,
      });
      applyScore(db, auditId);
      const nextStatus = options.runPageSpeed === false && status === 'partial' ? 'ok' : status;
      if (nextStatus === 'ok') {
        // PageSpeed wyłączony: audyt jest kompletny w zakresie, który wybrano.
        db.prepare(`UPDATE audits SET audit_status = 'ok' WHERE audit_id = ?`).run(auditId);
        db.prepare(`UPDATE audit_latest SET audit_status = 'ok' WHERE firm_id = ? AND audit_id = ?`).run(item.firm_id, auditId);
      }
      finishSignalsStage(db, item.firm_id, auditId, nextStatus === 'ok' ? 'ok' : status, now().toISOString());
      summary.signalsDone += 1;
      return;
    }

    // Etap PageSpeed: adres końcowy bierzemy z zapisanych faktów.
    const row = db.prepare('SELECT facts FROM audits WHERE audit_id = ?').get(item.audit_id) as { facts: string | null } | undefined;
    const finalUrl = row?.facts ? (JSON.parse(row.facts) as { final_url?: string }).final_url : undefined;
    if (!finalUrl || item.audit_id === null) {
      db.prepare('DELETE FROM audit_queue WHERE firm_id = ?').run(item.firm_id);
      return;
    }
    const measure = options.pageSpeed ?? ((url: string) => fetchPageSpeedMobile(url));
    const outcome = await measure(finalUrl);
    if (outcome.ok) {
      completePageSpeed(db, item.firm_id, item.audit_id, outcome.value);
      applyScore(db, item.audit_id);
      summary.pageSpeedDone += 1;
    } else if (outcome.reason === 'no_score' || item.attempts >= retry.maxAttempts) {
      // Po wyczerpaniu prób audyt zostaje `partial`, a wynik jest oznaczony jako nieporównywalny.
      completePageSpeed(db, item.firm_id, item.audit_id, null);
      summary.failed += 1;
    } else {
      const backoff = outcome.reason === 'rate_limited' ? retry.backoffMs * 4 : retry.backoffMs;
      failQueueItem(db, item.firm_id, `pagespeed ${outcome.reason}`, now().toISOString(), { maxAttempts: retry.maxAttempts, backoffMs: backoff });
    }
  } catch (error) {
    summary.failed += 1;
    failQueueItem(db, item.firm_id, error instanceof Error ? error.message : String(error), now().toISOString(), retry);
  }
}

/** Jeden przebieg: pobiera partię z kolejki i audytuje ją z ograniczoną współbieżnością. */
export async function runBatch(db: DatabaseSync, fetcher: AuditFetcher, options: RunnerOptions): Promise<RunSummary> {
  const now = options.now ?? (() => new Date());
  const items = claimBatch(db, now().toISOString(), options.leaseMs ?? 15 * 60_000, options.limit);
  const summary: RunSummary = { claimed: items.length, signalsDone: 0, pageSpeedDone: 0, failed: 0 };
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      const item = items[index];
      if (!item) return;
      await processItem(db, fetcher, item, options, summary);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(options.concurrency ?? 4, items.length || 1)) }, worker));
  return summary;
}
