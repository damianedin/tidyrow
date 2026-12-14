import { randomUUID } from 'node:crypto';
import type { RunSummary } from '../audit/runner.js';

export type BatchState = 'running' | 'done' | 'failed';

export interface BatchRecord {
  batchId: string;
  state: BatchState;
  startedAt: string;
  finishedAt: string | null;
  limit: number;
  concurrency: number;
  summary: RunSummary | null;
  error: string | null;
}

/**
 * Pamięć partii audytów uruchamianych przez API. Partia działa w tle, a wywołujący (n8n) tylko ją startuje i odpytuje,
 * dlatego wolne pomiary PageSpeed nie powodują przekroczenia limitu czasu węzła HTTP. W jednej chwili działa jedna partia.
 */
export class BatchManager {
  private readonly batches = new Map<string, BatchRecord>();
  private current: string | null = null;

  constructor(
    private readonly execute: (limit: number, concurrency: number) => Promise<RunSummary>,
    private readonly now: () => Date = () => new Date(),
    private readonly keep = 50,
  ) {}

  /** Zwraca partię w toku (wtedy `started: false`) albo uruchamia nową. */
  start(limit: number, concurrency: number): { batch: BatchRecord; started: boolean } {
    const running = this.current ? this.batches.get(this.current) : undefined;
    if (running && running.state === 'running') return { batch: running, started: false };

    const batch: BatchRecord = {
      batchId: randomUUID(),
      state: 'running',
      startedAt: this.now().toISOString(),
      finishedAt: null,
      limit,
      concurrency,
      summary: null,
      error: null,
    };
    this.batches.set(batch.batchId, batch);
    this.current = batch.batchId;
    this.prune();
    void this.execute(limit, concurrency)
      .then((summary) => {
        batch.state = 'done';
        batch.summary = summary;
      })
      .catch((error: unknown) => {
        batch.state = 'failed';
        batch.error = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        batch.finishedAt = this.now().toISOString();
      });
    return { batch, started: true };
  }

  /** Czy partia audytów właśnie trwa (tylko odczyt, do stanu automatu). */
  isRunning(): boolean {
    return Boolean(this.current && this.batches.get(this.current)?.state === 'running');
  }

  get(batchId: string): BatchRecord | undefined {
    return this.batches.get(batchId);
  }

  private prune(): void {
    while (this.batches.size > this.keep) {
      const oldest = this.batches.keys().next().value;
      if (oldest === undefined || oldest === this.current) break;
      this.batches.delete(oldest);
    }
  }
}
