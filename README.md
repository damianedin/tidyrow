# TIDYROW audit

Website audit engine and TIDYROW server. Contains the Company 360 module (`src/company360/`) and its web UI (`web/company360.*`), which the server serves.

## Setup
1. `npm ci`
2. Copy `.env.example` to `.env` and fill in values (credentials are not stored in the repo).
3. `npm test` (builds and runs the tests) or `npm run build`.

## Not included in this repository
Production or customer data, database dumps, CSV exports, logs, backups, real site snapshots used as fixtures, n8n workflow exports and operational notes. Test fixtures use placeholder domains (`*.example`, `company-N.example`) and placeholder addresses (`userN@example.com`).
