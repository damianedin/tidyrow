import { execFile } from 'node:child_process';
import { smtpAlertTransport } from './company360/intent-alert.js';
import { webPush } from './company360/push.js';
import { linkaroOutreach } from './company360/outreach.js';
import { linkaroControl, mayAutomate } from './company360/control.js';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeConfig, loadConfig, requireLinkaroCredentials } from './config.js';
import { openDatabase } from './db/db.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { importLocalFirms, removeLocalFirms } from './db/local-source.js';
import { buildOfferDrafts, OFFER_STATUS } from './pricing/offers.js';
import { linkaroExportFetcher, runGrowthHandoff } from './growth/handoff.js';
import { buildCompany360, linkaroCompany360Fetcher, linkaroLeadDecision, type AuditLeadPreview } from './company360/aggregate.js';
import { dailyBackup } from './db/daily-backup.js';
import { linkPromotedCompanies } from './company360/identity-link.js';
import { auditLeadProposals } from './company360/audit-leads.js';
import { linkaroCompanyWriter } from './company360/linkaro-sync.js';
import { addFirmAlias, refreshAllReviewSuggestions, rescoreAll, setReview } from './db/repo.js';
import { priceLatestAudits } from './pricing/proposals.js';
import { LinkaroClient } from './linkaro/client.js';
import { syncFromLinkaro } from './linkaro/sync.js';
import { runBatch } from './audit/runner.js';
import { PoliteFetcher } from './net/fetcher.js';
import { fetchPageSpeedMobile } from './audit/pagespeed.js';
import { BatchManager } from './server/jobs.js';
import { createAppServer, listen } from './server/http.js';
import { appendHandoffLog, handoffLogEntry, type HandoffLogEntry } from './growth/handoff-log.js';

/**
 * Polecenia:
 *   sync                           pobierz firmy z LINKARO (tylko odczyt) i uzupełnij kolejkę audytów
 *   run [limit] [--no-pagespeed]   wykonaj partię audytów z kolejki (domyślnie 25)
 *   rescore [--all]                przelicz punktację z zapisanych faktów (bez sieci); domyślnie tylko przestarzałe reguły
 *   serve                          uruchom dashboard i API dla n8n na 127.0.0.1
 *   status                         pokaż liczby: firmy, kolejka, audyty
 */
async function main(): Promise<void> {
  const [command = 'status', ...args] = process.argv.slice(2);
  const config = loadConfig();
  const db = openDatabase(config.TIDYROW_AUDIT_DB);
  const hasLinkaro = config.LINKARO_API_USER !== '' && config.LINKARO_API_PASSWORD !== '';
  const linkaro = (): LinkaroClient => new LinkaroClient({ baseUrl: config.LINKARO_API_URL, user: config.LINKARO_API_USER, password: config.LINKARO_API_PASSWORD });
  const pageSpeed = (url: string) => fetchPageSpeedMobile(url, { apiKey: config.PAGESPEED_API_KEY || undefined });
  const growthFetcher = new PoliteFetcher({ minIntervalMs: config.AUDIT_MIN_INTERVAL_MS });
  /** Utrwala powiązanie wypromowanych firm przed synchronizacją i handoffem. Błąd nie zatrzymuje automatu. */
  const linkIdentities = async (): Promise<void> => {
    try {
      const source = await linkaroCompany360Fetcher({ baseUrl: config.LINKARO_API_URL, user: config.LINKARO_API_USER, password: config.LINKARO_API_PASSWORD })();
      const report = linkPromotedCompanies(db, source, { apply: true, nowIso: new Date().toISOString() });
      if (report.linked.length || report.refused.length) console.log(JSON.stringify({ identityLink: report }));
    } catch (error) {
      console.error(JSON.stringify({ identityLinkError: error instanceof Error ? error.message : String(error) }));
    }
  };
  /** Automat po HUMAN_APPROVAL; przy zapisie odkłada pakiet przeglądu do GROWTH_REVIEW_FILE. Zero kontaktu z firmami. */
  const growthHandoff = async (apply: boolean, auditLimit: number, fetchExport?: () => Promise<unknown>, trigger: HandoffLogEntry['trigger'] = 'cli') => {
    let report: Awaited<ReturnType<typeof runGrowthHandoff>>;
    // Tylko przy zapisie z prawdziwego LINKARO (nie z pliku eksportu).
    if (apply && !fetchExport) await linkIdentities();
    try {
      report = await runGrowthHandoff(db, {
      fetchExport: fetchExport ?? linkaroExportFetcher({ baseUrl: config.LINKARO_API_URL, user: config.LINKARO_API_USER, password: config.LINKARO_API_PASSWORD }),
      runAudits: (limit) => runBatch(db, growthFetcher, { limit, runPageSpeed: Boolean(config.PAGESPEED_API_KEY), pageSpeed }),
    }, { apply, auditLimit });
    } catch (error) {
      if (apply) appendHandoffLog(config.GROWTH_HANDOFF_LOG, { at: new Date().toISOString(), trigger, ok: false, error: error instanceof Error ? error.message : String(error), outreach: 'not_started' });
      throw error;
    }
    if (apply) {
      writeFileSync(config.GROWTH_REVIEW_FILE, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      appendHandoffLog(config.GROWTH_HANDOFF_LOG, handoffLogEntry(report, trigger));
    }
    return report;
  };

  // Jednorazowe logowanie do panelu Company 360: kod (5 min, jednorazowy) z działającego serwera. Token API zostaje w tym procesie.
  if (command === 'admin-link') {
    if (!config.AUDIT_API_TOKEN) throw new Error('Admin actions are not configured (no API token in .env)');
    const response = await fetch(`http://127.0.0.1:${config.AUDIT_PORT}/api/admin/login-code`, { method: 'POST', headers: { Authorization: `Bearer ${config.AUDIT_API_TOKEN}`, Accept: 'application/json' } });
    if (!response.ok) throw new Error(`Server refused the login code (HTTP ${response.status}); is the Tidyrow server running?`);
    const { code, expires_at: expiresAt } = (await response.json()) as { code: string; expires_at: string };
    // Kod w części # adresu: przeglądarka nie wysyła jej do serwera; strona logowania od razu czyści pasek adresu.
    const link = `http://127.0.0.1:${config.AUDIT_PORT}/admin/login#${code}`;
    if (args.includes('--print')) {
      console.log(`${link}\n(one-time, valid until ${expiresAt})`);
    } else {
      if (process.platform !== 'win32') { console.log(`${link}\n(one-time, valid until ${expiresAt})`); return; }
      const { spawn } = await import('node:child_process');
      // Otwarcie domyślnej przeglądarki bez wypisywania kodu na ekran/do logów.
      spawn('rundll32', ['url.dll,FileProtocolHandler', link], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      console.log(`Company 360 login opened in your browser (one-time link, valid until ${expiresAt}).`);
    }
    return;
  }

  if (command === 'sync') {
    requireLinkaroCredentials(config);
    console.log(JSON.stringify({ command, config: describeConfig(config), result: await linkIdentities().then(() => syncFromLinkaro(db, linkaro(), { reauditAfterDays: config.AUDIT_REAUDIT_DAYS })) }, null, 2));
    return;
  }

  if (command === 'run') {
    const limit = Number.parseInt(args.find((arg) => /^\d+$/.test(arg)) ?? '25', 10);
    const fetcher = new PoliteFetcher({ minIntervalMs: config.AUDIT_MIN_INTERVAL_MS });
    const summary = await runBatch(db, fetcher, { limit, runPageSpeed: !args.includes('--no-pagespeed'), pageSpeed });
    console.log(JSON.stringify({ command, summary }, null, 2));
    return;
  }

  if (command === 'review') {
    // review set <firm_id> <reason...> | review clear <firm_id> | review suggest (przelicz sugestie z zapisanych pomiarów)
    const [action, firmId, ...reason] = args;
    if (action === 'suggest') {
      console.log(JSON.stringify({ command, action, ...refreshAllReviewSuggestions(db) }, null, 2));
      return;
    }
    const text = reason.join(' ').trim();
    if ((action !== 'set' && action !== 'clear') || !firmId || (action === 'set' && !text)) throw new Error('usage: review set <firm_id> <reason> | review clear <firm_id>');
    const found = setReview(db, firmId, action === 'set', text || null);
    if (!found) throw new Error(`unknown firm_id: ${firmId}`);
    console.log(JSON.stringify({ command, action, firmId, reason: action === 'set' ? text : null }, null, 2));
    return;
  }
  if (command === 'local-import') {
    // local-import <plik.json> [--apply]   (bez --apply tylko próba: nic nie jest zapisywane; LINKARO nie jest używane)
    const file = args.find((a) => !a.startsWith('--'));
    if (!file) throw new Error('usage: local-import <file.json> [--apply]');
    const report = importLocalFirms(db, JSON.parse(readFileSync(file, 'utf8')), { apply: args.includes('--apply'), nowIso: new Date().toISOString() });
    console.log(JSON.stringify({ command, mode: report.apply ? 'APPLIED' : 'DRY-RUN (nothing written)', ...report, added_count: report.added.length, skipped_count: report.skipped.length }, null, 2));
    return;
  }
  if (command === 'local-remove') {
    // local-remove <firm_id>|--all [--purge] [--apply]   (domyślnie próba; bez --purge tylko ukrywa)
    const firmId = args.find((a) => !a.startsWith('--'));
    if (!firmId && !args.includes('--all')) throw new Error('usage: local-remove <firm_id>|--all [--purge] [--apply]');
    const report = removeLocalFirms(db, firmId ? { firmId } : { all: true }, { apply: args.includes('--apply'), purge: args.includes('--purge') });
    console.log(JSON.stringify({ command, mode: report.apply ? 'APPLIED' : 'DRY-RUN (nothing changed)', ...report }, null, 2));
    return;
  }
  if (command === 'alias') {
    // alias <alias_firm_id> <firm_id> [--apply] [--by <kto>]   (domyślnie próba; nic nie scala i nie usuwa)
    const [aliasId, firmId] = args.filter((a) => !a.startsWith('--') && a !== args[args.indexOf('--by') + 1]);
    if (!aliasId || !firmId) throw new Error('usage: alias <alias_firm_id> <firm_id> [--apply] [--by <who>]');
    const by = args.includes('--by') ? args[args.indexOf('--by') + 1] ?? 'owner' : 'owner';
    const report = addFirmAlias(db, aliasId, firmId, { apply: args.includes('--apply'), createdBy: by, nowIso: new Date().toISOString() });
    console.log(JSON.stringify({ command, mode: report.apply ? 'APPLIED' : 'DRY-RUN (nothing written)', ...report }, null, 2));
    return;
  }
  if (command === 'price') {
    // price [--json]   propozycje wyceny dla najnowszych audytów (tylko odczyt; nic nie wysyła)
    const { rows, ...totals } = priceLatestAudits(db);
    console.log(JSON.stringify({ command, ...totals, requiresHumanApproval: true, ...(args.includes('--json') ? { rows } : {}) }, null, 2));
    return;
  }
  if (command === 'offers') {
    // offers [--source growth_v2] [--origin local_verified] [--firm <id>]... [--out plik.json]   szkice ofert do akceptacji człowieka (tylko odczyt; nic nie wysyła)
    const valueOf = (flag: string) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
    const firmIds = args.flatMap((arg, index) => (arg === '--firm' && args[index + 1] ? [args[index + 1]!] : []));
    const drafts = buildOfferDrafts(db, { origin: valueOf('--origin'), source: valueOf('--source'), firmIds: firmIds.length ? firmIds : undefined });
    const out = valueOf('--out');
    if (out) writeFileSync(out, `${JSON.stringify({ version: 1, generated_at: new Date().toISOString(), drafts }, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({ command, drafts: drafts.length, file: out ?? null, status: OFFER_STATUS, outreach: 'not_started', items: drafts }, null, 2));
    return;
  }
  if (command === 'audit-leads') {
    // audit-leads [--out plik.json]   sygnały ze zrobionych audytów dla firm bez oceny leada → import w LINKARO (audit-leads-import-cli).
    // Tylko odczyt (Tidyrow i LINKARO); zapisuje wyłącznie plik.
    requireLinkaroCredentials(config);
    const source = await linkaroCompany360Fetcher({ baseUrl: config.LINKARO_API_URL, user: config.LINKARO_API_USER, password: config.LINKARO_API_PASSWORD })();
    const { proposals, skipped } = auditLeadProposals(buildCompany360(source, db), db);
    const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : undefined;
    const file = { version: 1, kind: 'tidyrow_audit_lead_signals', generated_at: new Date().toISOString(), proposals };
    if (out) writeFileSync(out, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({ command, mode: 'READ ONLY', proposals: proposals.length, skipped: skipped.length, file: out ?? null, skippedItems: skipped }, null, 2));
    return;
  }
  if (command === 'growth-handoff') {
    // growth-handoff [--apply] [--limit n] [--from-file eksport.json]   zaakceptowane leady → import → audyt → wycena → szkic oferty
    // → READY_FOR_HUMAN_REVIEW (bez kontaktu). --from-file: eksport zapisany wcześniej (test na kopii bazy, bez LINKARO).
    const fromFile = args.includes('--from-file') ? args[args.indexOf('--from-file') + 1] : undefined;
    if (!fromFile) requireLinkaroCredentials(config);
    const apply = args.includes('--apply');
    const limit = Number.parseInt(args[args.indexOf('--limit') + 1] ?? '', 10);
    const report = await growthHandoff(apply, Number.isInteger(limit) ? limit : 10, fromFile ? async () => JSON.parse(readFileSync(fromFile, 'utf8')) as unknown : undefined);
    console.log(JSON.stringify({ command, mode: apply ? 'APPLIED' : 'DRY-RUN (nothing written)', ...report }, null, 2));
    return;
  }
  if (command === 'rescore') {
    console.log(JSON.stringify({ command, rescored: rescoreAll(db, { onlyOutdated: !args.includes('--all') }) }, null, 2));
    return;
  }

  if (command === 'serve') {
    // Jeden fetcher na cały proces: limity tempa na domenę obowiązują między kolejnymi partiami.
    const fetcher = new PoliteFetcher({ minIntervalMs: config.AUDIT_MIN_INTERVAL_MS });
    const batches = new BatchManager((limit, concurrency) => runBatch(db, fetcher, { limit, concurrency, pageSpeed }));
    // Automat po HUMAN_APPROVAL (domyślnie wyłączony): jeden przebieg naraz; błąd nie zatrzymuje serwera.
    let handoffRunning = false;
    // Stan automatu do Company 360: kiedy następny przebieg i czy trwa (praktyczna obserwowalność, bez monitoringu).
    const automationState: { running: boolean; started_at: string | null; next_at: string | null } = { running: false, started_at: null, next_at: null };
    const handoffTick = async (trigger: HandoffLogEntry['trigger'] = 'manual'): Promise<unknown> => {
      if (handoffRunning) return { skipped: 'already_running' };
      handoffRunning = true;
      automationState.running = true;
      automationState.started_at = new Date().toISOString();
      try {
        const report = await growthHandoff(true, 10, undefined, trigger);
        console.log(JSON.stringify({ growthHandoff: { at: report.generated_at, imported: report.imported, counts: report.counts, outreach: report.outreach } }));
        return report;
      } finally {
        handoffRunning = false;
        automationState.running = false;
      }
    };
    const control = hasLinkaro ? linkaroControl({ baseUrl: config.LINKARO_API_URL, user: config.LINKARO_API_USER, password: config.LINKARO_API_PASSWORD }) : null;
    const server = createAppServer({
      control,
      db,
      batches,
      sync: hasLinkaro ? async () => { await linkIdentities(); return syncFromLinkaro(db, linkaro(), { reauditAfterDays: config.AUDIT_REAUDIT_DAYS }); } : null,
      apiToken: config.AUDIT_API_TOKEN ?? null,
      growthHandoff: hasLinkaro ? () => handoffTick('manual') : null,
      reviewFile: config.GROWTH_REVIEW_FILE,
      handoffLog: config.GROWTH_HANDOFF_LOG,
      automation: { intervalMin: config.GROWTH_HANDOFF_INTERVAL_MIN, state: automationState },
      company360: hasLinkaro ? async () => {
        const source = await linkaroCompany360Fetcher({ baseUrl: config.LINKARO_API_URL, user: config.LINKARO_API_USER, password: config.LINKARO_API_PASSWORD })();
        let reviews: never[] = [];
        try { reviews = (JSON.parse(readFileSync(config.GROWTH_REVIEW_FILE, 'utf8')) as { reviews?: never[] }).reviews ?? []; } catch { reviews = []; }
        let auditLeads: AuditLeadPreview[] = [];
        try { auditLeads = (JSON.parse(readFileSync(config.GROWTH_AUDIT_LEADS_FILE, 'utf8')) as { items?: AuditLeadPreview[] }).items ?? []; } catch { auditLeads = []; }
        return buildCompany360(source, db, { reviews, auditLeads, messageConfig: { claimUrl: config.LINKARO_CLAIM_URL || null, senderName: config.MESSAGE_SENDER_NAME } });
      } : null,
      messageConfig: { claimUrl: config.LINKARO_CLAIM_URL || null, senderName: config.MESSAGE_SENDER_NAME },
      publicOrigin: config.C360_PUBLIC_ORIGIN || null,
      // Temat VAPID bez danych osobowych: adres panelu (bez niego push jest wyłączony).
      push: config.C360_PUBLIC_ORIGIN ? webPush(db, join(dirname(config.TIDYROW_AUDIT_DB), 'vapid.json'), config.C360_PUBLIC_ORIGIN) : null,
      alertTransport: smtpAlertTransport(config.INTENT_ALERT_SMTP_HOST ? { host: config.INTENT_ALERT_SMTP_HOST, port: config.INTENT_ALERT_SMTP_PORT, user: config.INTENT_ALERT_SMTP_USER, passwordFile: config.INTENT_ALERT_SMTP_PASSWORD_FILE, from: config.INTENT_ALERT_FROM, to: config.INTENT_ALERT_TO } : null),
      outreach: hasLinkaro ? linkaroOutreach({ baseUrl: config.LINKARO_API_URL, user: config.LINKARO_API_USER, password: config.LINKARO_API_PASSWORD }) : null,
      companyWriter: hasLinkaro ? linkaroCompanyWriter({ baseUrl: config.LINKARO_API_URL, user: config.LINKARO_API_USER, password: config.LINKARO_API_PASSWORD }) : null,
      leadDecision: hasLinkaro ? linkaroLeadDecision({ baseUrl: config.LINKARO_API_URL, user: config.LINKARO_API_USER, password: config.LINKARO_API_PASSWORD }) : null,
      webDir: fileURLToPath(new URL('../web/', import.meta.url)),
      port: config.AUDIT_PORT,
    });
    await listen(server, config.AUDIT_PORT);
    // Dzienna kopia bazy (start serwera + co 6 h; jedna na dobę, bez usuwania). Błąd nie zatrzymuje serwera.
    const backupTick = (): void => {
      try {
        const result = dailyBackup(db, join(dirname(resolve(config.TIDYROW_AUDIT_DB)), 'daily-backups'), new Date().toISOString());
        if (result.created) console.log(JSON.stringify({ backup: result.file }));
      } catch (error) {
        console.error(JSON.stringify({ backupError: error instanceof Error ? error.message : String(error) }));
      }
    };
    backupTick();
    setInterval(backupTick, 6 * 3_600_000).unref();
    if (hasLinkaro && config.GROWTH_HANDOFF_INTERVAL_MIN > 0) {
      const every = config.GROWTH_HANDOFF_INTERVAL_MIN * 60_000;
      automationState.next_at = new Date(Date.now() + every).toISOString();
      setInterval(() => { automationState.next_at = new Date(Date.now() + every).toISOString(); mayAutomate(control!).then((on) => (on ? handoffTick('interval') : null)).catch((error: unknown) => console.error(JSON.stringify({ growthHandoffError: error instanceof Error ? error.message : String(error) }))); }, config.GROWTH_HANDOFF_INTERVAL_MIN * 60_000).unref();
    }
    // Retencja raz na dobę: bez zgód w config/retention.json to tylko DRY RUN zapisany w dzienniku.
    const retentionTick = (): void => { execFile(process.execPath, [fileURLToPath(new URL('./retention/cli.js', import.meta.url)), '--scheduled'], { cwd: fileURLToPath(new URL('../', import.meta.url)) }, (error) => { if (error) writeFileSync(fileURLToPath(new URL('../data/retention-paused', import.meta.url)), `${new Date().toISOString()} przebieg zakończył się błędem\n`); if (error) console.error(JSON.stringify({ retentionError: error.message.slice(0, 200) })); }); };
    setTimeout(retentionTick, 120_000).unref();
    setInterval(retentionTick, 24 * 3_600_000).unref();
    // Okno 24 h ma ruszać i kończyć się także wtedy, gdy nikt nie otwiera panelu: odczyt listy przelicza stany. Nic nie wysyła.
    if (hasLinkaro && config.AUDIT_API_TOKEN) {
      const tick = () => void fetch(`http://127.0.0.1:${config.AUDIT_PORT}/api/automation-tick`, { method: 'POST', headers: { Authorization: `Bearer ${config.AUDIT_API_TOKEN}` } })
        .then((response) => response.json()).then((result) => console.log(JSON.stringify({ automationTick: result }))).catch(() => undefined);
      setTimeout(tick, 60_000).unref();
      setInterval(tick, 5 * 60_000).unref();
    }
    console.log(JSON.stringify({ listening: `http://127.0.0.1:${config.AUDIT_PORT}/`, config: describeConfig(config) }));
    const stop = (): void => {
      server.close(() => db.close());
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    return;
  }

  if (command === 'status') {
    const count = (sql: string): number => Number((db.prepare(sql).get() as { n: number }).n);
    console.log(
      JSON.stringify(
        {
          firms: count('SELECT count(*) AS n FROM firms'),
          firms_source_missing: count('SELECT count(*) AS n FROM firms WHERE source_missing = 1'),
          queue_ready: count(`SELECT count(*) AS n FROM audit_queue WHERE state = 'queued'`),
          queue_failed: count(`SELECT count(*) AS n FROM audit_queue WHERE state = 'failed'`),
          audits: count('SELECT count(*) AS n FROM audits'),
          latest_by_status: db.prepare('SELECT audit_status, count(*) AS n FROM audit_latest GROUP BY audit_status').all(),
        },
        null,
        2,
      ),
    );
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
