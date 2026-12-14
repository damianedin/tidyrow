# Tidyrow: retention policy v1

**Status: PROPOSED, not in force.** Periods are the owner's decision. The UK GDPR sets no fixed periods; each must be justified by its purpose.
https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/data-protection-principles/a-guide-to-the-data-protection-principles/storage-limitation/ (checked 13 December 2026)

DRAFT TIDYROW RETENTION POLICY. These are working periods chosen by the owner (13 December 2026), not periods required by the ICO.

| Category | Working period | Counted from | What remains |
|---|---|---|---|
| Rejected or no actionable contact (after full enrichment) | full profile reduced at once; minimal fingerprint 12 months unless a longer need is justified | the decision | identity key, company number, source, decision, date |
| Qualified, never contacted | 6 months | last check | minimal fingerprint |
| Contacted, no response: working and contact data | 6 months | the send | "already contacted" mark |
| Contacted, no response: communication record | 12 months | the send | nothing |
| Audit, proposal or conversation without a project | 12 months | last message | suppression or contacted mark |
| DO_NOT_CONTACT | as long as really needed to honour it | the objection | minimal suppression record |
| Customer and project: accounting and tax records | as tax law requires (at least 5 years after the 31 January deadline) | tax year | nothing |
| Customer and project: contract and project evidence | 5 years (Scottish prescription) | end of project | nothing |
| Customer and project: ordinary CRM communication | 12 months unless it is contract evidence | last message | nothing |
| Backups | **no period declared** | - | the infrastructure cannot enforce one yet |

Sources for E: Prescription and Limitation (Scotland) Act 1973, section 6 and schedule 1, https://www.legislation.gov.uk/ukpga/1973/52/section/6 ; https://www.gov.uk/self-employed-records/how-long-to-keep-your-records (both checked 13 December 2026).

**Minimal record:** identity key, company number if any, outcome, source, date.

## What the system enforces today (13 December 2026)

- LINKARO database: every category above (`src/retention/retention.ts`).
- Company 360 database: stored correspondence and intent posts are emptied after 12 months; the row and date stay; objections are untouched (`src/retention/local.ts`).
- Backups: database copies older than 90 days are removed, the 5 newest per folder always stay (folders in config/retention.json). Source archives, bundles and project backup folders are not covered.
- Schedule: daily with the Company 360 server. It is a DRY RUN until both apply_enabled and scheduled_apply are true. Both are false.
- Rollback: LINKARO dump, ID list and before records (`--restore`), Company 360 copy; kept 30 days.
- **MAILBOX RETENTION REVIEW = MANUAL / EVERY 6 MONTHS** (IONOS and Gmail). The mailboxes are not cleaned automatically. Company 360 shows the owner a task when due (first: 13 June 2027) and records when it was done. No mail is deleted by the system.
- NOT covered: n8n execution history, project archives and bundles.
- Before any production cleanup a database backup is taken by the engine itself; without it nothing runs.
- Never touched: suppression and DO_NOT_CONTACT, customers, firms with Tidyrow history, correspondence of firms with a project.
- Known limit: after reduction, a firm without a company number re-imported as a new row is recognised only by the suppression list.
