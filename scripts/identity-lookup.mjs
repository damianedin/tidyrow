#!/usr/bin/env node
// Growth v2 (Tidyrow, minimalny mechanizm identyfikacji): TYLKO ODCZYT bazy audytów.
// Znajduje firmę po firm_id, numerze Companies House albo domenie – bez zmian w MVP (scoring, audyty, src/dist).
// Użycie: node scripts/identity-lookup.mjs --firm-id <uuid> | --ch SC900012 | --domain example.co.uk [--db data/audit.sqlite]
import { DatabaseSync } from 'node:sqlite';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dbPath = opt('--db') ?? 'data/audit.sqlite';
const firmId = opt('--firm-id');
const ch = opt('--ch');
const domain = opt('--domain');
if (!firmId && !ch && !domain) {
  console.error('Podaj --firm-id, --ch albo --domain');
  process.exit(2);
}

// Numer CH: SC900012 ≡ sc 900012; same cyfry tylko dla Anglii i Walii (dopełnione do 8).
function normalizeCh(raw) {
  const m = /^([A-Z]{1,2})?(\d{1,8})$/.exec(String(raw).toUpperCase().replace(/[^A-Z0-9]/g, ''));
  if (!m) return null;
  const prefix = m[1] ?? '';
  return `${prefix}${m[2].replace(/^0+/, '').padStart(8 - prefix.length, '0')}`;
}
const hostOf = (url) => {
  try {
    return new URL(url.includes('://') ? url : `https://${url}`).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
};

const db = new DatabaseSync(dbPath, { readOnly: true });
try {
  const firms = db.prepare('SELECT firm_id, company_name, website, origin, local_evidence FROM firms').all();
  const wantCh = ch ? normalizeCh(ch) : null;
  const wantDomain = domain ? hostOf(domain) : null;
  const matches = firms.filter((firm) => {
    if (firmId && firm.firm_id === firmId) return true;
    if (wantDomain && firm.website && hostOf(firm.website) === wantDomain) return true;
    if (wantCh && firm.local_evidence) {
      const tokens = String(firm.local_evidence).toUpperCase().match(/\b(?:[A-Z]{2})?\d{6,8}\b/g) ?? [];
      return tokens.some((token) => normalizeCh(token) === wantCh);
    }
    return false;
  });
  for (const firm of matches) {
    const audits = db.prepare('SELECT count(*) AS n FROM audits WHERE firm_id = ?').get(firm.firm_id);
    console.log(JSON.stringify({ firm_id: firm.firm_id, company_name: firm.company_name, website: firm.website, origin: firm.origin, audits: audits.n }));
  }
  if (matches.length === 0) console.log('brak dopasowania');
} finally {
  db.close();
}
