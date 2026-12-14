// READ-ONLY source probe: for each candidate website, is it alive and does the company name appear on it?
// Reads data/probe-input.json (exported with SELECT only), writes data/probe-results.json. Never writes to LINKARO.
import { readFileSync, writeFileSync } from 'node:fs';
import { PoliteFetcher } from '../dist/net/fetcher.js';

const input = JSON.parse(readFileSync(new URL('../data/probe-input.json', import.meta.url), 'utf8'));
const fetcher = new PoliteFetcher({ minIntervalMs: 2000 });
const STOP = new Set(['ltd', 'limited', 'llp', 'plc', 'uk', 'the', 'and', 'co', 'company', 'group', 'services', 'service', 'solutions', 'scotland', 'edinburgh', 'glasgow', 'of', 'in']);
const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&amp;|&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const tokens = (name) => norm(name).split(' ').filter((t) => t.length > 1);
const distinctive = (name) => tokens(name).filter((t) => !STOP.has(t));
const textOf = (html) => norm(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '));

function judge(row, html, finalUrl) {
  const text = textOf(html);
  const title = norm((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html) || [, ''])[1]);
  const fullName = norm(row.name.replace(/\b(ltd|limited|llp|plc)\b\.?/gi, ''));
  const dist = distinctive(row.name);
  const hit = dist.filter((t) => text.includes(t));
  const ratio = dist.length ? hit.length / dist.length : 0;
  const numberOnPage = row.company_number && text.replace(/ /g, '').includes(String(row.company_number).toLowerCase());
  const postcodeOnPage = row.postcode && text.replace(/ /g, '').includes(norm(row.postcode).replace(/ /g, ''));
  const fullInTitle = fullName && title.includes(fullName);
  const fullInText = fullName && text.includes(fullName);
  let level = 'LOW';
  if (numberOnPage || (fullInText && (fullInTitle || postcodeOnPage))) level = 'HIGH';
  else if (fullInText || fullInTitle || (dist.length > 0 && ratio >= 0.99) || (dist.length > 1 && ratio >= 0.6)) level = 'MEDIUM';
  return { level, ratio: Number(ratio.toFixed(2)), fullInTitle: !!fullInTitle, fullInText: !!fullInText, numberOnPage: !!numberOnPage, postcodeOnPage: !!postcodeOnPage };
}

const results = [];
for (const row of input) {
  const started = Date.now();
  let url;
  try { url = new URL(/^https?:\/\//i.test(row.url) ? row.url : `https://${row.url}`); } catch { results.push({ ...row, alive: false, reason: 'bad_url' }); continue; }
  let r = await fetcher.fetchRaw(url, { wantBody: true, respectRobots: true, maxBytes: 1_500_000 });
  if (!r.ok && (r.reason === 'network' || r.reason === 'status') && !url.hostname.startsWith('www.')) {
    const www = new URL(url); www.hostname = `www.${url.hostname}`;
    const retry = await fetcher.fetchRaw(www, { wantBody: true, respectRobots: true, maxBytes: 1_500_000 });
    if (retry.ok) r = retry;
  }
  if (!r.ok) { results.push({ id: row.id, name: row.name, origin: row.origin, url: row.url, alive: false, reason: r.reason, status: r.status ?? null }); console.log('DEAD ', row.name.slice(0, 34).padEnd(34), r.reason, r.status ?? ''); continue; }
  const finalUrl = String(r.url);
  const j = judge(row, r.body ?? '', finalUrl);
  const sameSite = new URL(finalUrl).hostname.replace(/^www\./, '') === url.hostname.replace(/^www\./, '');
  const out = { id: row.id, name: row.name, origin: row.origin, url: row.url, alive: true, final_url: finalUrl, redirected_offsite: !sameSite, http: r.status, ...j };
  if (!sameSite && out.level === 'HIGH') out.level = 'MEDIUM';
  results.push(out);
  console.log(out.level.padEnd(6), row.name.slice(0, 34).padEnd(34), finalUrl.slice(0, 50), `ratio ${j.ratio}`, sameSite ? '' : 'OFFSITE-REDIRECT');
}
writeFileSync(new URL('../data/probe-results.json', import.meta.url), JSON.stringify({ probed_at: new Date().toISOString(), results }, null, 1));
