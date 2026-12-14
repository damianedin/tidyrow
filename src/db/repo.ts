import type { DatabaseSync } from 'node:sqlite';
import type { AuditStatus } from '../audit/collect.js';
import { inTransaction } from './db.js';
import type { PageSpeedMobile } from '../audit/pagespeed.js';
import { suggestReview, type ReviewSuggestion } from '../audit/review.js';
import { SCORING_VERSION, measuredPageSpeed, scoreFacts, type AuditFacts, type ScoreResult } from '../audit/scoring.js';

export interface FirmRecord {
  firm_id: string;
  company_name: string;
  website: string;
  website_status: 'confirmed' | 'probable';
  city: string | null;
  postcode: string | null;
  sic_codes: string[];
  sector: string | null;
  source_code: string;
}

/**
 * `promoted`: LINKARO dostarczyło firmę, która była wpisem lokalnym (origin zmienia się na linkaro, historia zostaje).
 * `held_duplicate`: nowa firma z LINKARO ma domenę istniejącego wpisu lokalnego pod innym id i brak aliasu – NIE jest dodawana
 * (byłby drugi wpis i drugi audyt tej samej firmy); decyzję podejmuje człowiek poleceniem `alias`.
 */
export type UpsertOutcome = 'added' | 'changed' | 'unchanged' | 'promoted' | 'held_duplicate';

const hostOf = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
};

/** Docelowy firm_id: alias (jeśli zdefiniowany) albo ten sam identyfikator. */
export function resolveFirmId(db: DatabaseSync, firmId: string): string {
  const row = db.prepare('SELECT firm_id FROM firm_aliases WHERE alias_firm_id = ?').get(firmId) as { firm_id: string } | undefined;
  return row?.firm_id ?? firmId;
}

export interface AliasReport {
  apply: boolean;
  alias_firm_id: string;
  firm_id: string;
  ok: boolean;
  reason?: string;
}

/**
 * Alias: `aliasFirmId` (np. companies.id po promocji) wskazuje istniejący wpis `firmId`. Domyślnie próba.
 * Odmowa, gdy alias jest już osobną firmą (istniejący duplikat wymaga ręcznego scalenia) albo cel nie istnieje.
 */
export function addFirmAlias(db: DatabaseSync, aliasFirmId: string, firmId: string, options: { apply: boolean; createdBy: string; reason?: string; nowIso: string }): AliasReport {
  const base = { apply: options.apply, alias_firm_id: aliasFirmId, firm_id: firmId };
  if (aliasFirmId === firmId) return { ...base, ok: false, reason: 'alias równy celowi' };
  if (!db.prepare('SELECT 1 FROM firms WHERE firm_id = ?').get(firmId)) return { ...base, ok: false, reason: 'cel nie istnieje' };
  if (db.prepare('SELECT 1 FROM firms WHERE firm_id = ?').get(aliasFirmId)) return { ...base, ok: false, reason: 'alias jest już osobną firmą (duplikat – scalenie ręczne)' };
  const existing = db.prepare('SELECT firm_id FROM firm_aliases WHERE alias_firm_id = ?').get(aliasFirmId) as { firm_id: string } | undefined;
  if (existing && existing.firm_id !== firmId) return { ...base, ok: false, reason: `alias wskazuje już ${existing.firm_id}` };
  if (options.apply && !existing) {
    db.prepare('INSERT INTO firm_aliases (alias_firm_id, firm_id, created_at, created_by, reason) VALUES (?, ?, ?, ?, ?)')
      .run(aliasFirmId, firmId, options.nowIso, options.createdBy, options.reason ?? null);
  }
  return { ...base, ok: true };
}

/**
 * Zapisuje firmę z LINKARO. Adres www zmieniony w źródle oznacza nowy audyt (kolejka), dlatego wynik to `changed`.
 * Firma nigdy nie jest usuwana: brak w źródle oznacza tylko `source_missing = 1` (patrz markMissingSince).
 * Identyfikator przechodzi przez aliasy; nowa firma z domeną istniejącego wpisu lokalnego jest wstrzymywana.
 */
export function upsertFirm(db: DatabaseSync, incoming: FirmRecord, nowIso: string): UpsertOutcome {
  const firm = { ...incoming, firm_id: resolveFirmId(db, incoming.firm_id) };
  const existing = db.prepare('SELECT website, origin FROM firms WHERE firm_id = ?').get(firm.firm_id) as { website: string; origin: string } | undefined;
  const sic = JSON.stringify(firm.sic_codes);
  if (!existing) {
    const host = hostOf(firm.website);
    const twin = host
      ? (db.prepare(`SELECT firm_id, website FROM firms WHERE origin = 'local_verified' AND source_missing = 0`).all() as Array<{ firm_id: string; website: string }>)
          .find((row) => hostOf(row.website) === host)
      : undefined;
    if (twin) return 'held_duplicate';
    db.prepare(
      `INSERT INTO firms (firm_id, company_name, website, website_status, city, postcode, sic_codes, sector, source_code, first_seen_at, last_synced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(firm.firm_id, firm.company_name, firm.website, firm.website_status, firm.city, firm.postcode, sic, firm.sector, firm.source_code, nowIso, nowIso);
    return 'added';
  }
  const changed = existing.website !== firm.website;
  db.prepare(
    `UPDATE firms SET company_name = ?, website = ?, website_status = ?, city = ?, postcode = ?, sic_codes = ?, sector = ?, source_code = ?, origin = 'linkaro',
            last_synced_at = ?, source_missing = 0, website_changed_at = CASE WHEN ? THEN ? ELSE website_changed_at END
      WHERE firm_id = ?`,
  ).run(firm.company_name, firm.website, firm.website_status, firm.city, firm.postcode, sic, firm.sector, firm.source_code, nowIso, changed ? 1 : 0, nowIso, firm.firm_id);
  if (existing.origin === 'local_verified') return 'promoted';
  return changed ? 'changed' : 'unchanged';
}

/**
 * Firmy niewidziane w ostatniej pełnej synchronizacji: oznaczane, nie usuwane. Zwraca liczbę oznaczonych.
 * Dotyczy tylko wpisów z LINKARO: lokalne (local_verified) nigdy nie pochodzą z synchronizacji, więc ich brak w niej nic nie znaczy.
 */
export function markMissingSince(db: DatabaseSync, syncStartIso: string): number {
  const result = db.prepare(`UPDATE firms SET source_missing = 1 WHERE last_synced_at < ? AND source_missing = 0 AND origin = 'linkaro'`).run(syncStartIso);
  return Number(result.changes);
}

export interface QueueItem {
  firm_id: string;
  stage: 'signals' | 'pagespeed';
  attempts: number;
  audit_id: number | null;
  company_name: string;
  website: string;
}

/** Dodaje firmę do kolejki, jeśli jej tam nie ma. `force` przestawia istniejący wpis z powrotem na etap sygnałów. */
export function enqueueFirm(db: DatabaseSync, firmId: string, nowIso: string, options: { priority?: number; force?: boolean } = {}): void {
  if (options.force) {
    db.prepare(
      `INSERT INTO audit_queue (firm_id, stage, state, priority, attempts, next_at, enqueued_at) VALUES (?, 'signals', 'queued', ?, 0, ?, ?)
       ON CONFLICT (firm_id) DO UPDATE SET stage = 'signals', state = 'queued', attempts = 0, next_at = excluded.next_at, leased_until = NULL, last_error = NULL`,
    ).run(firmId, options.priority ?? 0, nowIso, nowIso);
    return;
  }
  db.prepare(
    `INSERT OR IGNORE INTO audit_queue (firm_id, stage, state, priority, attempts, next_at, enqueued_at) VALUES (?, 'signals', 'queued', ?, 0, ?, ?)`,
  ).run(firmId, options.priority ?? 0, nowIso, nowIso);
}

/**
 * Wstawia do kolejki firmy bez audytu albo z audytem starszym niż `maxAgeDays` (interwał ponownego audytu),
 * pomijając te, których nie ma już w źródle. Zwraca liczbę dodanych wpisów.
 */
export function enqueueDue(db: DatabaseSync, nowIso: string, maxAgeDays: number): number {
  const cutoff = new Date(Date.parse(nowIso) - maxAgeDays * 86_400_000).toISOString();
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO audit_queue (firm_id, stage, state, priority, attempts, next_at, enqueued_at)
       SELECT f.firm_id, 'signals', 'queued', 0, 0, ?, ?
         FROM firms f LEFT JOIN audit_latest l ON l.firm_id = f.firm_id
        WHERE f.source_missing = 0 AND (l.firm_id IS NULL OR l.audit_date < ? OR f.website_changed_at > l.audit_date)`,
    )
    .run(nowIso, nowIso, cutoff);
  return Number(result.changes);
}

/**
 * Pobiera do `limit` gotowych wpisów i dzierżawi je na `leaseMs`. Wygasła dzierżawa (przerwana praca) oznacza
 * ponowną gotowość wpisu. Dzięki temu awaria w trakcie przebiegu niczego nie gubi i nie blokuje kolejki.
 */
export function claimBatch(db: DatabaseSync, nowIso: string, leaseMs: number, limit: number): QueueItem[] {
  return inTransaction(db, () => {
    const rows = db
      .prepare(
        `SELECT q.firm_id, q.stage, q.attempts, q.audit_id, f.company_name, f.website
           FROM audit_queue q JOIN firms f ON f.firm_id = q.firm_id
          WHERE (q.state = 'queued' AND q.next_at <= ?) OR (q.state = 'leased' AND q.leased_until < ?)
          ORDER BY q.priority DESC, q.next_at ASC LIMIT ?`,
      )
      .all(nowIso, nowIso, limit) as unknown as QueueItem[];
    const until = new Date(Date.parse(nowIso) + leaseMs).toISOString();
    const lease = db.prepare(`UPDATE audit_queue SET state = 'leased', leased_until = ?, attempts = attempts + 1 WHERE firm_id = ?`);
    for (const row of rows) lease.run(until, row.firm_id);
    return rows.map((row) => ({ ...row, attempts: row.attempts + 1 }));
  });
}

export interface StoredAudit {
  firmId: string;
  companyName: string;
  website: string;
  auditDateIso: string;
  status: AuditStatus;
  facts: unknown;
  signalsVersion: number | null;
  httpStatus: number | null;
  durationMs: number;
  error: string | null;
}

/**
 * Zapisuje audyt i odświeża `audit_latest` w jednej transakcji. Wynik punktowy (audit_score, audit_grade) zostaje
 * pusty do czasu etapu punktacji; zapisane fakty wystarczą, by go policzyć bez ponownego pobierania stron.
 */
export function saveAudit(db: DatabaseSync, audit: StoredAudit): number {
  return inTransaction(db, () => {
    const result = db
      .prepare(
        `INSERT INTO audits (firm_id, company_name, website, audit_date, audit_status, facts, signals_version, http_status, duration_ms, error)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(audit.firmId, audit.companyName, audit.website, audit.auditDateIso, audit.status, audit.facts === null ? null : JSON.stringify(audit.facts), audit.signalsVersion, audit.httpStatus, audit.durationMs, audit.error);
    const auditId = Number(result.lastInsertRowid);
    db.prepare(
      `INSERT INTO audit_latest (firm_id, audit_id, audit_score, audit_grade, audit_date, audit_status) VALUES (?, ?, NULL, NULL, ?, ?)
       ON CONFLICT (firm_id) DO UPDATE SET audit_id = excluded.audit_id, audit_score = NULL, audit_grade = NULL,
              audit_date = excluded.audit_date, audit_status = excluded.audit_status`,
    ).run(audit.firmId, auditId, audit.auditDateIso, audit.status);
    return auditId;
  });
}

/** Po etapie sygnałów: wpis przechodzi do PageSpeed (tylko gdy audyt ma fakty) albo opuszcza kolejkę. */
export function finishSignalsStage(db: DatabaseSync, firmId: string, auditId: number, status: AuditStatus, nowIso: string): void {
  if (status === 'partial') {
    db.prepare(`UPDATE audit_queue SET stage = 'pagespeed', state = 'queued', attempts = 0, next_at = ?, leased_until = NULL, last_error = NULL, audit_id = ? WHERE firm_id = ?`).run(nowIso, auditId, firmId);
  } else {
    db.prepare('DELETE FROM audit_queue WHERE firm_id = ?').run(firmId);
  }
}

/** Dopisuje wynik PageSpeed do faktów istniejącego audytu i zamyka wpis w kolejce. */
export function completePageSpeed(db: DatabaseSync, firmId: string, auditId: number, pagespeed: unknown | null): void {
  inTransaction(db, () => {
    const row = db.prepare('SELECT facts FROM audits WHERE audit_id = ?').get(auditId) as { facts: string | null } | undefined;
    if (row?.facts && pagespeed !== null) {
      const facts = JSON.parse(row.facts) as Record<string, unknown>;
      facts.pagespeed_mobile = pagespeed;
      db.prepare(`UPDATE audits SET facts = ?, audit_status = 'ok' WHERE audit_id = ?`).run(JSON.stringify(facts), auditId);
      db.prepare(`UPDATE audit_latest SET audit_status = 'ok' WHERE firm_id = ? AND audit_id = ?`).run(firmId, auditId);
      refreshReviewSuggestion(db, firmId, auditId);
    }
    db.prepare('DELETE FROM audit_queue WHERE firm_id = ?').run(firmId);
  });
}

/** Niepowodzenie etapu: ponowna próba z odstępem albo oznaczenie `failed` po wyczerpaniu prób. */
export function failQueueItem(db: DatabaseSync, firmId: string, error: string, nowIso: string, options: { maxAttempts: number; backoffMs: number }): void {
  const row = db.prepare('SELECT attempts FROM audit_queue WHERE firm_id = ?').get(firmId) as { attempts: number } | undefined;
  if (!row) return;
  if (row.attempts >= options.maxAttempts) {
    db.prepare(`UPDATE audit_queue SET state = 'failed', leased_until = NULL, last_error = ? WHERE firm_id = ?`).run(error, firmId);
    return;
  }
  const next = new Date(Date.parse(nowIso) + options.backoffMs * row.attempts).toISOString();
  db.prepare(`UPDATE audit_queue SET state = 'queued', next_at = ?, leased_until = NULL, last_error = ? WHERE firm_id = ?`).run(next, error, firmId);
}

/**
 * Liczy i zapisuje punktację audytu z jego zapisanych faktów (bez sieci). `audit_latest` jest odświeżane, jeśli to najnowszy audyt firmy.
 * Audyt bez faktów (blocked_robots, unsafe, unreachable, error) nie dostaje ani wyniku, ani klasy.
 */
export function applyScore(db: DatabaseSync, auditId: number): ScoreResult | null {
  const row = db.prepare('SELECT firm_id, facts FROM audits WHERE audit_id = ?').get(auditId) as { firm_id: string; facts: string | null } | undefined;
  if (!row?.facts) return null;
  const result = scoreFacts(JSON.parse(row.facts) as AuditFacts);
  inTransaction(db, () => {
    db.prepare('UPDATE audits SET scores = ?, audit_score = ?, audit_grade = ?, scoring_version = ? WHERE audit_id = ?').run(
      JSON.stringify(result.scores), result.score, result.grade, result.scoringVersion, auditId,
    );
    db.prepare('UPDATE audit_latest SET audit_score = ?, audit_grade = ? WHERE firm_id = ? AND audit_id = ?').run(result.score, result.grade, row.firm_id, auditId);
  });
  return result;
}

/** Przelicza punktację audytów z faktami według bieżących reguł (np. po zmianie wag). Zwraca liczbę przeliczonych audytów. */
export function rescoreAll(db: DatabaseSync, options: { onlyOutdated?: boolean } = {}): number {
  const rows = db
    .prepare(`SELECT audit_id FROM audits WHERE facts IS NOT NULL ${options.onlyOutdated ? 'AND (scoring_version IS NULL OR scoring_version < ?)' : ''}`)
    .all(...(options.onlyOutdated ? [SCORING_VERSION] : [])) as Array<{ audit_id: number }>;
  let count = 0;
  inTransaction(db, () => {
    for (const { audit_id } of rows) {
      if (applyScore(db, audit_id)) count += 1;
    }
  });
  return count;
}

/** Oznacza firmę do ręcznej weryfikacji (albo zdejmuje oznaczenie). Nie dotyka wyniku, klasy ani statusu audytu. */
export function setReview(db: DatabaseSync, firmId: string, needsReview: boolean, reason: string | null): boolean {
  const result = db
    .prepare('UPDATE firms SET needs_review = ?, review_reason = ? WHERE firm_id = ?')
    .run(needsReview ? 1 : 0, needsReview ? reason : null, firmId);
  return Number(result.changes) > 0;
}

/**
 * Przelicza SUGESTIĘ weryfikacji firmy z pomiaru PageSpeed audytu i poprzedniego pomiaru tej firmy.
 * Zapisuje tylko review_suggested / review_suggestion_reason. Nie zmienia needs_review, review_reason, wyniku ani statusu.
 */
export function refreshReviewSuggestion(db: DatabaseSync, firmId: string, auditId: number): ReviewSuggestion {
  const read = (id: number): PageSpeedMobile | null => {
    const row = db.prepare('SELECT facts FROM audits WHERE audit_id = ?').get(id) as { facts: string | null } | undefined;
    if (!row?.facts) return null;
    const facts = JSON.parse(row.facts) as AuditFacts;
    return measuredPageSpeed(facts) === null ? null : (facts.pagespeed_mobile ?? null);
  };
  const prev = db
    .prepare('SELECT audit_id FROM audits WHERE firm_id = ? AND audit_id < ? AND facts IS NOT NULL ORDER BY audit_id DESC LIMIT 5')
    .all(firmId, auditId) as Array<{ audit_id: number }>;
  const previous = prev.map((p) => read(p.audit_id)).find((x) => x !== null) ?? null;
  const suggestion = suggestReview(read(auditId), previous);
  db.prepare('UPDATE firms SET review_suggested = ?, review_suggestion_reason = ? WHERE firm_id = ?').run(
    suggestion.suggested ? 1 : 0, suggestion.suggested ? suggestion.reasons.join('; ') : null, firmId,
  );
  return suggestion;
}

/** Przelicza sugestie dla najnowszych audytów wszystkich firm (bez sieci). Zwraca liczbę firm z sugestią. */
export function refreshAllReviewSuggestions(db: DatabaseSync): { checked: number; suggested: number } {
  const rows = db.prepare('SELECT firm_id, audit_id FROM audit_latest').all() as Array<{ firm_id: string; audit_id: number }>;
  let suggested = 0;
  inTransaction(db, () => {
    for (const r of rows) if (refreshReviewSuggestion(db, r.firm_id, r.audit_id).suggested) suggested += 1;
  });
  return { checked: rows.length, suggested };
}
