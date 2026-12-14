import type { DatabaseSync } from 'node:sqlite';
import { findingsFor } from '../audit/findings.js';
import { AREAS, AREA_LABELS, AREA_WEIGHTS, GRADE_BANDS, measuredPageSpeed, type AuditFacts } from '../audit/scoring.js';
import { SIC_SECTIONS } from '../linkaro/sic.js';

/** Zapytania tylko do odczytu dla dashboardu i API. Dashboard korzysta wyłącznie z `audit_latest`, więc koszt nie rośnie z historią. */

export type FirmSort = 'score_asc' | 'score_desc' | 'name' | 'date_desc';

export interface FirmQuery {
  q?: string;
  grade?: string;
  status?: string;
  city?: string;
  sector?: string;
  review?: 'needs' | 'suggested';
  source?: 'linkaro' | 'local_verified';
  sort: FirmSort;
  limit: number;
  offset: number;
  includeMissing?: boolean;
}

const ORDER: Record<FirmSort, string> = {
  // Najgorsze na górze; firmy bez wyniku (np. strona niedostępna) na końcu, żeby nie zasłaniały listy.
  score_asc: 'l.audit_score IS NULL, l.audit_score ASC, f.company_name COLLATE NOCASE',
  score_desc: 'l.audit_score IS NULL, l.audit_score DESC, f.company_name COLLATE NOCASE',
  name: 'f.company_name COLLATE NOCASE',
  date_desc: 'l.audit_date IS NULL, l.audit_date DESC, f.company_name COLLATE NOCASE',
};

function like(value: string): string {
  return `%${value.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

export function listFirms(db: DatabaseSync, query: FirmQuery): { items: unknown[]; total: number } {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (!query.includeMissing) where.push('f.source_missing = 0');
  if (query.q) {
    where.push(`(f.company_name LIKE ? ESCAPE '\\' OR f.website LIKE ? ESCAPE '\\')`);
    params.push(like(query.q), like(query.q));
  }
  if (query.grade === 'none') where.push('l.audit_grade IS NULL');
  else if (query.grade) {
    where.push('l.audit_grade = ?');
    params.push(query.grade);
  }
  if (query.status) {
    where.push('l.audit_status = ?');
    params.push(query.status);
  }
  if (query.city) {
    where.push('f.city = ? COLLATE NOCASE');
    params.push(query.city);
  }
  if (query.source) {
    where.push('f.origin = ?');
    params.push(query.source);
  }
  if (query.review === 'needs') where.push('f.needs_review = 1');
  else if (query.review === 'suggested') where.push('f.review_suggested = 1');
  if (query.sector) {
    where.push('f.sector = ?');
    params.push(query.sector);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const from = 'FROM firms f LEFT JOIN audit_latest l ON l.firm_id = f.firm_id';
  const total = (db.prepare(`SELECT count(*) AS n ${from} ${clause}`).get(...params) as { n: number }).n;
  const items = db
    .prepare(
      `SELECT f.firm_id, f.company_name, f.website, f.city, f.postcode, f.sector, f.website_status, f.source_missing, f.needs_review, f.review_reason, f.review_suggested, f.review_suggestion_reason, f.origin AS source, f.local_verified_at,
              l.audit_id, l.audit_score, l.audit_grade, l.audit_date, l.audit_status,
              (SELECT count(*) FROM audits a WHERE a.firm_id = f.firm_id) AS audit_count,
              q.stage AS queue_stage, q.state AS queue_state
         ${from} LEFT JOIN audit_queue q ON q.firm_id = f.firm_id
         ${clause} ORDER BY ${ORDER[query.sort]} LIMIT ? OFFSET ?`,
    )
    .all(...params, query.limit, query.offset);
  return { items: items.map((row) => withSectorLabel(row as Record<string, unknown>)), total };
}

function withSectorLabel(row: Record<string, unknown>): Record<string, unknown> {
  const sector = typeof row.sector === 'string' ? row.sector : null;
  return { ...row, sector_label: sector ? (SIC_SECTIONS[sector] ?? sector) : null };
}

/** Firma z pełną historią audytów (bez faktów, te są w szczegółach audytu). */
export function getFirm(db: DatabaseSync, firmId: string): unknown | null {
  const firm = db.prepare('SELECT * FROM firms WHERE firm_id = ?').get(firmId) as Record<string, unknown> | undefined;
  if (!firm) return null;
  const audits = db
    .prepare(
      `SELECT audit_id, audit_date, audit_status, audit_score, audit_grade, http_status, duration_ms, error, scoring_version
         FROM audits WHERE firm_id = ? ORDER BY audit_date DESC, audit_id DESC`,
    )
    .all(firmId);
  const latest = db.prepare('SELECT audit_id FROM audit_latest WHERE firm_id = ?').get(firmId) as { audit_id: number } | undefined;
  const evidence = typeof firm.local_evidence === 'string' ? (JSON.parse(firm.local_evidence) as unknown) : null;
  return { ...withSectorLabel({ ...firm, source: firm.origin, local_evidence: evidence, sic_codes: JSON.parse(String(firm.sic_codes ?? '[]')) }), latest_audit_id: latest?.audit_id ?? null, audits };
}

/** Pełny audyt: oceny obszarów z wagami, fakty i słabe punkty wyliczone regułami. */
export function getAudit(db: DatabaseSync, auditId: number): unknown | null {
  const a = db.prepare('SELECT * FROM audits WHERE audit_id = ?').get(auditId) as Record<string, unknown> | undefined;
  if (!a) return null;
  const facts = typeof a.facts === 'string' ? (JSON.parse(a.facts) as AuditFacts) : null;
  const scores = typeof a.scores === 'string' ? (JSON.parse(a.scores) as Record<string, number>) : null;
  return {
    audit_id: a.audit_id,
    firm_id: a.firm_id,
    company_name: a.company_name,
    website: a.website,
    audit_date: a.audit_date,
    audit_status: a.audit_status,
    audit_score: a.audit_score,
    audit_grade: a.audit_grade,
    scoring_version: a.scoring_version,
    signals_version: a.signals_version,
    http_status: a.http_status,
    duration_ms: a.duration_ms,
    error: a.error,
    comparable: facts ? measuredPageSpeed(facts) !== null : null,
    areas: scores
      ? AREAS.map((area) => ({ area, label: AREA_LABELS[area], weight: AREA_WEIGHTS[area], score: scores[area] ?? 0, points: Math.round(((scores[area] ?? 0) * AREA_WEIGHTS[area]) / 10 * 10) / 10 }))
      : null,
    findings: facts ? findingsFor(facts) : [],
    facts,
  };
}

export interface AuditListQuery {
  q?: string;
  status?: string;
  grade?: string;
  limit: number;
  offset: number;
}

/** Przegląd wszystkich audytów (cała historia, najnowsze najpierw). */
export function listAudits(db: DatabaseSync, query: AuditListQuery): { items: unknown[]; total: number } {
  const where: string[] = [];
  const params: Array<string | number> = [];
  if (query.q) {
    where.push(`(a.company_name LIKE ? ESCAPE '\\' OR a.website LIKE ? ESCAPE '\\')`);
    params.push(like(query.q), like(query.q));
  }
  if (query.status) {
    where.push('a.audit_status = ?');
    params.push(query.status);
  }
  if (query.grade) {
    where.push('a.audit_grade = ?');
    params.push(query.grade);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = (db.prepare(`SELECT count(*) AS n FROM audits a ${clause}`).get(...params) as { n: number }).n;
  const items = db
    .prepare(
      `SELECT a.audit_id, a.firm_id, a.company_name, a.website, a.audit_date, a.audit_status, a.audit_score, a.audit_grade, a.error,
              (a.audit_id = l.audit_id) AS is_latest
         FROM audits a LEFT JOIN audit_latest l ON l.firm_id = a.firm_id ${clause}
        ORDER BY a.audit_date DESC, a.audit_id DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, query.limit, query.offset);
  return { items, total };
}

interface CountRow {
  value: string | null;
  n: number;
}

export function filterOptions(db: DatabaseSync): unknown {
  const cities = db.prepare(`SELECT city AS value, count(*) AS n FROM firms WHERE source_missing = 0 AND city IS NOT NULL AND city <> '' GROUP BY city COLLATE NOCASE ORDER BY n DESC, city LIMIT 500`).all() as unknown as CountRow[];
  const sectors = db.prepare(`SELECT sector AS value, count(*) AS n FROM firms WHERE source_missing = 0 AND sector IS NOT NULL GROUP BY sector ORDER BY n DESC`).all() as unknown as CountRow[];
  return {
    cities,
    sectors: sectors.map((s) => ({ ...s, label: s.value ? (SIC_SECTIONS[s.value] ?? s.value) : '' })),
    grades: GRADE_BANDS.map(([grade, min]) => ({ grade, min })),
    statuses: ['ok', 'partial', 'blocked_robots', 'unsafe', 'unreachable', 'error'],
  };
}

export function queueStatus(db: DatabaseSync): Record<string, number> {
  const count = (sql: string): number => (db.prepare(sql).get() as { n: number }).n;
  return {
    ready: count(`SELECT count(*) AS n FROM audit_queue WHERE (state = 'queued' AND next_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')) OR (state = 'leased' AND leased_until < strftime('%Y-%m-%dT%H:%M:%fZ','now'))`),
    waiting: count(`SELECT count(*) AS n FROM audit_queue WHERE state = 'queued' AND next_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')`),
    leased: count(`SELECT count(*) AS n FROM audit_queue WHERE state = 'leased' AND leased_until >= strftime('%Y-%m-%dT%H:%M:%fZ','now')`),
    failed: count(`SELECT count(*) AS n FROM audit_queue WHERE state = 'failed'`),
    stage_signals: count(`SELECT count(*) AS n FROM audit_queue WHERE stage = 'signals'`),
    stage_pagespeed: count(`SELECT count(*) AS n FROM audit_queue WHERE stage = 'pagespeed'`),
  };
}

export function summary(db: DatabaseSync): unknown {
  const count = (sql: string): number => (db.prepare(sql).get() as { n: number }).n;
  const grades = db.prepare(`SELECT audit_grade AS grade, count(*) AS n FROM audit_latest l JOIN firms f ON f.firm_id = l.firm_id WHERE f.source_missing = 0 AND audit_grade IS NOT NULL GROUP BY audit_grade ORDER BY audit_grade`).all();
  const statuses = db.prepare(`SELECT audit_status AS status, count(*) AS n FROM audit_latest l JOIN firms f ON f.firm_id = l.firm_id WHERE f.source_missing = 0 GROUP BY audit_status ORDER BY n DESC`).all();
  const average = db.prepare(`SELECT round(avg(audit_score), 1) AS v FROM audit_latest l JOIN firms f ON f.firm_id = l.firm_id WHERE f.source_missing = 0 AND audit_score IS NOT NULL`).get() as { v: number | null };
  const weakest = db
    .prepare(
      `SELECT f.firm_id, f.company_name, f.website, f.city, l.audit_score, l.audit_grade
         FROM audit_latest l JOIN firms f ON f.firm_id = l.firm_id
        WHERE f.source_missing = 0 AND l.audit_score IS NOT NULL ORDER BY l.audit_score ASC LIMIT 5`,
    )
    .all();
  const sync = db.prepare(`SELECT started_at, finished_at, status, eligible, added, changed, missing, error FROM sync_runs ORDER BY run_id DESC LIMIT 1`).get() ?? null;
  return {
    firms: count('SELECT count(*) AS n FROM firms WHERE source_missing = 0'),
    firms_source_missing: count('SELECT count(*) AS n FROM firms WHERE source_missing = 1'),
    firms_by_source: db.prepare(`SELECT origin AS source, count(*) AS n FROM firms WHERE source_missing = 0 GROUP BY origin ORDER BY origin`).all(),
    review_suggested: count('SELECT count(*) AS n FROM firms WHERE review_suggested = 1 AND needs_review = 0 AND source_missing = 0'),
    needs_review: count('SELECT count(*) AS n FROM firms WHERE needs_review = 1 AND source_missing = 0'),
    audited: count('SELECT count(*) AS n FROM audit_latest l JOIN firms f ON f.firm_id = l.firm_id WHERE f.source_missing = 0'),
    audits_total: count('SELECT count(*) AS n FROM audits'),
    average_score: average.v,
    grades,
    statuses,
    weakest,
    last_sync: sync,
    queue: queueStatus(db),
  };
}
