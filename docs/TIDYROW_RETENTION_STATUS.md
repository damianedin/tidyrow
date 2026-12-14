# Retention: current system state (13 December 2026)

The accepted policy (TIDYROW_RETENTION_POLICY_v1.md) is left unchanged, because the owner's acceptance is tied to its exact text. Its "What the system enforces today" section is out of date on these points:

- Automatic retention is ON (daily, with the Company 360 server). Backup, preflight and schema check must pass; a new table or column stops execution until reviewed.
- Database backups: copies older than 90 days are removed, the 5 newest per folder stay.
- Company 360 also expires approved message texts (12 months), stored contact checks and manual contact edits (6 months).
- A company only written to is protected from the LINKARO rules for 6 months, a conversation for 12; objections and projects longer.
- Mailboxes: MANUAL REVIEW EVERY 6 MONTHS.
