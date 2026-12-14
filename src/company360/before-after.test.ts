import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../db/db.js';
import { saveAudit, upsertFirm, applyScore } from '../db/repo.js';
import { extractSignals } from '../audit/signals.js';
import { beforeAfter, EXPECTED_NOTICE } from './before-after.js';

const weak = '<html><head><title>T</title></head><body>hello</body></html>';
const better = `<html><head><title>Tidy</title><meta name="description" content="d"><meta name="viewport" content="width=device-width"></head><body><h1>Hi</h1>${'word '.repeat(300)}<form></form><a href="tel:1">c</a> privacy cookie reviews</body></html>`;

function audit(db: ReturnType<typeof openDatabase>, html: string, date: string): number {
  const facts = extractSignals({ finalUrl: 'https://sparros.fictional/', redirects: 0, serverTimeS: 0.4, html, sitemapStatus: 404, sitemapBody: '', robotsTxt: false });
  const id = saveAudit(db, { firmId: 'f1', companyName: 'Firm 1', website: 'https://sparros.fictional', auditDateIso: date, status: 'ok', facts, signalsVersion: 1, httpStatus: 200, durationMs: 5, error: null });
  applyScore(db, id);
  return id;
}

test('before/after: baseline kept, AFTER only from a real re-audit, estimate never presented as a result, draft not sent', () => {
  const db = openDatabase(':memory:');
  upsertFirm(db, { firm_id: 'f1', company_name: 'Firm 1', website: 'https://sparros.fictional', website_status: 'confirmed', city: 'Leeds', postcode: null, sic_codes: [], sector: null, source_code: 'manual' }, '2026-12-01T00:00:00.000Z');
  const first = audit(db, weak, '2026-12-01T10:00:00.000Z');

  const only = beforeAfter(db, 'f1');
  assert.equal(only.before?.audit_id, first);
  assert.equal(only.after, null, 'no re-audit → no AFTER');
  assert.equal(only.comparison, null);
  assert.equal(only.report.status, 'AWAITING_RE_AUDIT');
  if (only.expected) {
    assert.equal(only.expected.guaranteed, false);
    assert.equal(only.expected.notice, EXPECTED_NOTICE);
    assert.ok(!('estimated_score_after' in only.expected), 'no predicted score in the estimate');
  }
  assert.ok(only.proposal?.text.includes('NOT SENT'));
  assert.equal(only.proposal?.outreach, 'not_started');
  assert.doesNotMatch(only.proposal?.text ?? '', /will (score|reach|be) \d+/i, 'no promised score');

  const beforeRow = db.prepare('SELECT audit_score, facts FROM audits WHERE audit_id = ?').get(first);
  // Kolejny audyt BEZ zgłoszonych prac (np. automatyczny re-audyt) to nie jest AFTER.
  audit(db, better, '2026-12-10T10:00:00.000Z');
  const noWork = beforeAfter(db, 'f1');
  assert.equal(noWork.after, null, 'no work recorded → no AFTER');
  assert.equal(noWork.history[1]!.label, 'RE-AUDIT (no work recorded)');
  db.prepare("INSERT INTO work_completions (firm_id, completed_at, summary, decided_by, created_at) VALUES ('f1', '2026-12-15T00:00:00.000Z', 'Rebuilt home page', 'Oskar', '2026-12-15T00:00:00.000Z')").run();
  const second = audit(db, better, '2026-12-20T10:00:00.000Z');
  const result = beforeAfter(db, 'f1');
  assert.deepEqual(db.prepare('SELECT audit_score, facts FROM audits WHERE audit_id = ?').get(first), beforeRow, 'baseline audit unchanged');
  assert.equal(result.before?.audit_id, first);
  assert.equal(result.after?.audit_id, second);
  assert.equal(result.comparison?.score_delta, (result.after!.score ?? 0) - (result.before!.score ?? 0));
  assert.ok((result.comparison?.resolved.length ?? 0) > 0, 'fixed findings are listed as resolved');
  assert.deepEqual(result.history.map((h) => h.label), ['BEFORE (baseline)', 'RE-AUDIT (no work recorded)', 'AFTER IMPLEMENTATION']);
  assert.equal(result.report.status, 'READY_FOR_HUMAN_REVIEW');
  assert.equal(result.proposal, null, 'after recorded work the newest audit is AFTER: no new proposal is drafted');
});

test('before/after experiment: AFTER only from a complete same-method re-audit; our changes kept apart from unrelated differences', () => {
  const db = openDatabase(':memory:');
  upsertFirm(db, { firm_id: 'f1', company_name: 'Firm 1', website: 'https://sparros.fictional', website_status: 'confirmed', city: 'Leeds', postcode: null, sic_codes: [], sector: null, source_code: 'manual' }, '2026-12-01T00:00:00.000Z');
  const page = (h1: string) => `<html><head><title>T</title></head><body>${h1}<p>text</p></body></html>`;
  const first = audit(db, page('<h1>Small badge</h1>'), '2026-12-01T10:00:00.000Z');
  db.prepare("INSERT INTO work_completions (firm_id, completed_at, summary, decided_by, created_at, changes) VALUES ('f1', '2026-12-15T00:00:00.000Z', 'Main headline is now the H1', 'Oskar', '2026-12-15T00:00:00.000Z', ?)")
    .run(JSON.stringify([{ element: 'Main headline is now the H1', facts: ['h1'] }]));

  // Etap 1 skończony, PageSpeed jeszcze nie: to nie jest AFTER (inaczej raport pokazałby fałszywą zmianę).
  const partial = audit(db, page('<h1>Need a website?</h1>'), '2026-12-20T10:00:00.000Z');
  db.prepare("UPDATE audits SET audit_status = 'partial' WHERE audit_id = ?").run(partial);
  let ba = beforeAfter(db, 'f1');
  assert.equal(ba.after, null);
  assert.equal(ba.after_blocked?.audit_id, partial);

  // Inna wersja punktacji: nieporównywalne, mimo kompletnego audytu.
  db.prepare("UPDATE audits SET audit_status = 'ok', scoring_version = 99 WHERE audit_id = ?").run(partial);
  ba = beforeAfter(db, 'f1');
  assert.equal(ba.after, null);
  assert.match(ba.after_blocked?.reason ?? '', /scoring method/);

  // Kompletny re-audyt tą samą metodą: zmiana H1 widoczna w faktach, ale bez wpływu na wynik (obecna reguła liczy tylko liczbę H1).
  const after = audit(db, page('<h1>Need a website?</h1>'), '2026-12-21T10:00:00.000Z');
  ba = beforeAfter(db, 'f1');
  assert.equal(ba.before?.audit_id, first);
  assert.equal(ba.after?.audit_id, after);
  const declared = ba.comparison!.attribution.declared[0]!;
  assert.equal(declared.facts[0]!.key, 'h1');
  assert.equal(declared.facts[0]!.observed, true, 'the audit sees the changed H1 text');
  assert.deepEqual(declared.score_effect_areas, [], 'no score effect is claimed for a change the method does not score');
  assert.equal(ba.comparison!.score_delta, 0);
  assert.deepEqual(ba.comparison!.attribution.related_area_deltas, []);
});
