import type { DatabaseSync } from 'node:sqlite';
import type { Company360 } from './aggregate.js';

/**
 * Ręczna watchlista źródeł (grupy, strony, profile). To tylko zakładki dla człowieka: nic ich nie otwiera ani nie czyta.
 * Przyszłe OFFICIAL_API to osobny adapter, który woła addIntentSignal – silnik intencji się nie zmienia.
 */
export const WATCH_TYPES = ['GROUP', 'PAGE', 'PROFILE', 'UNKNOWN'] as const;
export const WATCH_STATUSES = ['MANUAL_WATCH', 'OFFICIAL_API_AVAILABLE', 'UNAVAILABLE', 'NEEDS_REVIEW'] as const;
export type WatchType = (typeof WATCH_TYPES)[number];
export type WatchStatus = (typeof WATCH_STATUSES)[number];
export interface WatchSource {
  id: number; source_url: string; source_type: WatchType; label: string | null; added_by: string; added_at: string;
  status: WatchStatus; enabled: boolean; manual_note: string | null; last_checked: string | null;
}

/** Adres Facebooka → postać kanoniczna i typ rozpoznany wyłącznie z kształtu adresu. Inne adresy: null. */
export function normaliseSource(raw: string): { url: string; key: string; type: WatchType } | null {
  let parsed: URL;
  try { parsed = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`); } catch { return null; }
  if (!/^((www|m|web)\.)?(facebook|fb)\.com$/i.test(parsed.hostname)) return null;
  const path = parsed.pathname.replace(/\/+$/, '');
  const id = path === '/profile.php' ? parsed.searchParams.get('id') : null;
  if (!path || (path === '/profile.php' && !id)) return null;
  const group = /^\/groups\/([^/]+)/.exec(path)?.[1];
  const clean = group ? `/groups/${group}` : id ? `/profile.php?id=${id}` : path;
  const type: WatchType = group ? 'GROUP' : id || path.startsWith('/people/') ? 'PROFILE' : 'UNKNOWN';
  return { url: `https://www.facebook.com${clean}`, key: clean.toLowerCase(), type };
}

export function listWatchSources(db: DatabaseSync): WatchSource[] {
  const rows = db.prepare(`SELECT id, source_url, source_type, label, added_by, added_at, status, enabled, manual_note, last_checked
    FROM intent_watch_sources WHERE removed_at IS NULL ORDER BY enabled DESC, added_at, id`).all() as unknown as Array<Omit<WatchSource, 'enabled'> & { enabled: number }>;
  return rows.map((row) => ({ ...row, enabled: row.enabled === 1 }));
}

/** Wklejona lista: poprawne adresy dodaje raz; powtórki liczy; usunięte wcześniej przywraca. */
export function addWatchSources(db: DatabaseSync, urls: readonly string[], by: string, nowIso: string, label: string | null = null): { added: number; duplicates: number; invalid: string[] } {
  const result = { added: 0, duplicates: 0, invalid: [] as string[] };
  for (const raw of urls) {
    const source = normaliseSource(raw);
    if (!source) { result.invalid.push(raw.slice(0, 200)); continue; }
    const existing = db.prepare('SELECT id, removed_at FROM intent_watch_sources WHERE url_key = ?').get(source.key) as { id: number; removed_at: string | null } | undefined;
    if (existing && !existing.removed_at) { result.duplicates += 1; continue; }
    if (existing) db.prepare('UPDATE intent_watch_sources SET removed_at = NULL, enabled = 1, added_by = ?, added_at = ? WHERE id = ?').run(by, nowIso, existing.id);
    else {
      db.prepare('INSERT INTO intent_watch_sources (source_url, url_key, source_type, label, added_by, added_at, status) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(source.url, source.key, source.type, urls.length === 1 ? label : null, by, nowIso, source.type === 'UNKNOWN' ? 'NEEDS_REVIEW' : 'MANUAL_WATCH');
    }
    result.added += 1;
  }
  return result;
}

export interface WatchChange { enabled?: boolean | undefined; manual_note?: string | null | undefined; label?: string | null | undefined; status?: WatchStatus | undefined; source_type?: WatchType | undefined; checked?: boolean | undefined; remove?: boolean | undefined }

export function updateWatchSource(db: DatabaseSync, id: number, change: WatchChange, nowIso: string): boolean {
  const row = db.prepare('SELECT source_type FROM intent_watch_sources WHERE id = ? AND removed_at IS NULL').get(id) as { source_type: WatchType } | undefined;
  if (!row) return false;
  // Oficjalny odczyt może dotyczyć wyłącznie Page; Meta wycofała Groups API.
  if (change.status === 'OFFICIAL_API_AVAILABLE' && (change.source_type ?? row.source_type) !== 'PAGE') return false;
  const set: Array<[string, string | number | null]> = [];
  if (change.enabled !== undefined) set.push(['enabled', change.enabled ? 1 : 0]);
  if (change.manual_note !== undefined) set.push(['manual_note', change.manual_note || null]);
  if (change.label !== undefined) set.push(['label', change.label || null]);
  if (change.status) set.push(['status', change.status]);
  if (change.source_type) set.push(['source_type', change.source_type]);
  if (change.checked) set.push(['last_checked', nowIso]);
  if (change.remove) set.push(['removed_at', nowIso]);
  if (set.length) db.prepare(`UPDATE intent_watch_sources SET ${set.map(([column]) => `${column} = ?`).join(', ')} WHERE id = ?`).run(...set.map(([, value]) => value), id);
  return true;
}

/** Platformy, których domena nie identyfikuje firmy. */
const SHARED_HOST = /(^|\.)(facebook\.com|fb\.com|instagram\.com|linktr\.ee|google\.[a-z.]+|business\.site|wix\.com|wixsite\.com|squarespace\.com|godaddysites\.com|wordpress\.com|yell\.com|booksy\.com|fresha\.com|treatwell\.co\.uk|checkatrade\.com)$/;
const identity = (value: string | null | undefined): string | null => {
  if (!value) return null;
  const facebook = normaliseSource(value);
  if (facebook) return facebook.type === 'GROUP' ? null : `fb:${facebook.key}`;
  try {
    const host = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).hostname.toLowerCase().replace(/^www\./, '');
    return SHARED_HOST.test(host) ? null : `web:${host}`;
  } catch { return null; }
};

/** Klucz firmy tylko przy pewnym identyfikatorze i dokładnie jednym trafieniu. Nazwa nigdy nie łączy; niczego nie tworzymy. */
export function matchCompanyByUrl(records: ReadonlyArray<Pick<Company360, 'key' | 'contact'>>, url: string): string | null {
  const wanted = identity(url);
  if (!wanted) return null;
  const hits = records.filter((record) => identity(record.contact.website) === wanted || identity(record.contact.facebook) === wanted);
  return hits.length === 1 ? hits[0]!.key : null;
}
