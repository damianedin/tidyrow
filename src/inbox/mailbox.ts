/**
 * Czytanie skrzynki hello@ (IMAP przez TLS) do Client Inbox. Tylko odczyt: BODY.PEEK nie oznacza i nie usuwa wiadomości.
 * Nic nie odpowiada automatycznie.
 */
import { connect } from 'node:tls';
import type { DatabaseSync } from 'node:sqlite';
import type { InboundInput } from '../company360/inbox.js';

export interface MailAccount { user: string; password: string; host: string; port: number }
export interface RawMail { uid: number; raw: Buffer; received?: Date }
export interface Mailbox { fetchSince(lastUid: number, since: Date): Promise<{ validity: string; mails: RawMail[] }> }

const MAX_BYTES = 200_000;
const MAX_BATCH = 25;
const quote = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

export function imapMailbox(account: MailAccount): Mailbox {
  return {
    async fetchSince(lastUid, since) {
      const socket = connect({ host: account.host, port: account.port, servername: account.host });
      socket.setTimeout(20_000, () => socket.destroy(new Error('IMAP timeout')));
      let buffer = Buffer.alloc(0);
      let wake: (() => void) | null = null;
      let failure: Error | null = null;
      socket.on('data', (chunk: Buffer) => { buffer = Buffer.concat([buffer, chunk]); wake?.(); });
      socket.on('error', (error) => { failure = error; wake?.(); });
      socket.on('close', () => { failure ??= new Error('IMAP connection closed'); wake?.(); });
      const more = () => new Promise<void>((resolve, reject) => {
        if (failure) return reject(failure);
        wake = () => { wake = null; if (failure) reject(failure); else resolve(); };
      });
      /** Czyta do linii z tagiem; literały {n} (treść wiadomości) zbiera osobno. */
      const read = async (tag: string) => {
        const lines: string[] = [];
        const literals: Buffer[] = [];
        for (;;) {
          const end = buffer.indexOf('\r\n');
          if (end < 0) { await more(); continue; }
          const line = buffer.subarray(0, end).toString('latin1');
          const literal = /\{(\d+)\}$/.exec(line);
          if (literal) {
            const size = Number(literal[1]);
            while (buffer.length < end + 2 + size) await more();
            literals.push(buffer.subarray(end + 2, end + 2 + size));
            buffer = buffer.subarray(end + 2 + size);
            lines.push(line);
            continue;
          }
          buffer = buffer.subarray(end + 2);
          lines.push(line);
          if (tag === '*' && line.startsWith('* ')) return { lines, literals };
          if (line.startsWith(`${tag} `)) {
            // Komunikat błędu serwera może powtórzyć komendę z hasłem, więc go nie przekazujemy.
            if (!line.startsWith(`${tag} OK`)) throw new Error('IMAP command refused');
            return { lines, literals };
          }
        }
      };
      let count = 0;
      const command = async (text: string) => { const tag = `a${++count}`; socket.write(`${tag} ${text}\r\n`); return read(tag); };
      try {
        await read('*');
        await command(`LOGIN ${quote(account.user)} ${quote(account.password)}`);
        const selected = await command('EXAMINE INBOX');
        const validity = /UIDVALIDITY (\d+)/.exec(selected.lines.join('\n'))?.[1] ?? '0';
        const day = `${since.getUTCDate()}-${since.toLocaleString('en-GB', { month: 'short', timeZone: 'UTC' }).slice(0, 3)}-${since.getUTCFullYear()}`;
        const search = await command(lastUid > 0 ? `UID SEARCH UID ${lastUid + 1}:*` : `UID SEARCH SINCE ${day}`);
        const uids = search.lines.filter((line) => line.startsWith('* SEARCH')).flatMap((line) => line.slice(8).trim().split(' ')).map(Number)
          .filter((uid) => uid > lastUid).sort((a, b) => a - b).slice(0, MAX_BATCH);
        const mails: RawMail[] = [];
        for (const uid of uids) {
          const fetched = await command(`UID FETCH ${uid} (INTERNALDATE BODY.PEEK[]<0.${MAX_BYTES}>)`);
          const stamp = /INTERNALDATE "([^"]+)"/.exec(fetched.lines.join(' '))?.[1];
          const received = stamp ? new Date(stamp.trim()) : undefined;
          if (fetched.literals[0]) mails.push({ uid, raw: fetched.literals[0], received });
        }
        socket.write(`a${++count} LOGOUT\r\n`);
        return { validity, mails };
      } finally {
        socket.destroy();
      }
    },
  };
}

// ---------------------------------------------------------------- MIME

const decodeBytes = (bytes: Buffer, charset: string) => {
  try { return new TextDecoder(charset.toLowerCase()).decode(bytes); } catch { return bytes.toString('utf8'); }
};
const quotedPrintable = (text: string) => Buffer.from(text.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16))), 'latin1');
const decodeWords = (value: string) => value.replace(/\?=\s+=\?/g, '?==?').replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (_, charset: string, kind: string, data: string) =>
  decodeBytes(kind.toLowerCase() === 'b' ? Buffer.from(data, 'base64') : quotedPrintable(data.replace(/_/g, ' ')), charset));

function split(source: string): { headers: Map<string, string>; body: string } {
  const at = source.search(/\r?\n\r?\n/);
  const head = (at < 0 ? source : source.slice(0, at)).replace(/\r?\n[ \t]+/g, ' ');
  const headers = new Map<string, string>();
  for (const line of head.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon > 0 && !headers.has(line.slice(0, colon).toLowerCase())) headers.set(line.slice(0, colon).toLowerCase(), line.slice(colon + 1).trim());
  }
  return { headers, body: at < 0 ? '' : source.slice(at).replace(/^\r?\n\r?\n/, '') };
}

/** Pierwsza część tekstowa (text/plain, w ostateczności text/html bez znaczników). */
function textOf(headers: Map<string, string>, body: string, depth = 0): { plain: string | null; html: string | null } {
  const type = headers.get('content-type') ?? 'text/plain';
  const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1];
  if (/^multipart\//i.test(type) && boundary && depth < 4) {
    let plain: string | null = null, html: string | null = null;
    for (const piece of body.split(`--${boundary}`).slice(1)) {
      if (piece.startsWith('--')) break;
      const part = split(piece.replace(/^\r?\n/, ''));
      const found = textOf(part.headers, part.body, depth + 1);
      plain ??= found.plain;
      html ??= found.html;
    }
    return { plain, html };
  }
  if (!/^text\/(plain|html)/i.test(type) || /attachment/i.test(headers.get('content-disposition') ?? '')) return { plain: null, html: null };
  const encoding = (headers.get('content-transfer-encoding') ?? '').toLowerCase();
  const bytes = encoding === 'base64' ? Buffer.from(body, 'base64') : encoding === 'quoted-printable' ? quotedPrintable(body) : Buffer.from(body, 'latin1');
  const text = decodeBytes(bytes, /charset="?([^";]+)"?/i.exec(type)?.[1] ?? 'utf-8');
  return /^text\/html/i.test(type) ? { plain: null, html: text } : { plain: text, html: null };
}

export function parseMail(raw: Buffer, now = new Date()): InboundInput {
  const { headers, body } = split(raw.toString('latin1'));
  // Nagłówki bez kodowania RFC 2047 bywają surowym UTF-8.
  const header = (name: string) => decodeWords(Buffer.from(headers.get(name) ?? '', 'latin1').toString('utf8'));
  const from = header('from');
  const address = (/<([^<>\s]+@[^<>\s]+)>/.exec(from)?.[1] ?? /[^\s<>"]+@[^\s<>"]+/.exec(from)?.[0] ?? 'unknown@invalid').toLowerCase();
  const found = textOf(headers, body);
  const text = found.plain ?? (found.html ?? '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, '').replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ');
  const date = new Date(headers.get('date') ?? '');
  const id = (value: string | undefined) => value?.match(/<[^<>]+>/g) ?? [];
  return {
    message_id: id(headers.get('message-id'))[0] ?? `<no-id-${now.getTime()}-${raw.length}@tidyrow>`,
    in_reply_to: id(headers.get('in-reply-to'))[0] ?? null,
    references: id(headers.get('references')).slice(-10),
    from: address,
    from_name: from.replace(/<.*$/, '').replace(/"/g, '').trim().slice(0, 120) || null,
    subject: header('subject').slice(0, 300) || '(bez tematu)',
    text: text.trim().slice(0, 20_000) || '(pusta wiadomość)',
    received_at: (Number.isNaN(date.getTime()) ? now : date).toISOString(),
    brand: 'TIDYROW',
    auto_submitted: /^auto-/i.test(headers.get('auto-submitted') ?? ''),
    bulk: headers.has('list-unsubscribe') || /bulk|list/i.test(headers.get('precedence') ?? ''),
  };
}

// ---------------------------------------------------------------- stan i odbiór

export const mailState = (db: DatabaseSync, key: string): string | null => (db.prepare('SELECT value FROM mailbox_state WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
export const setMailState = (db: DatabaseSync, key: string, value: string) => db.prepare('INSERT INTO mailbox_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);

/** Nowe wiadomości → `deliver` (Client Inbox). Kursor przesuwamy po każdej, więc błąd nie gubi i nie dubluje. */
export async function pollMailbox(db: DatabaseSync, mailbox: Mailbox, deliver: (input: InboundInput) => Promise<void> | void, now = new Date()): Promise<number> {
  const since = new Date(mailState(db, 'since') ?? now.getTime());
  setMailState(db, 'since', since.toISOString());
  const lastUid = Number(mailState(db, 'last_uid') ?? 0);
  const { validity, mails } = await mailbox.fetchSince(lastUid, since);
  // Serwer przenumerował skrzynkę: zaczynamy od daty; powtórki odrzuca Message-ID.
  if (mailState(db, 'validity') && mailState(db, 'validity') !== validity) { setMailState(db, 'validity', validity); setMailState(db, 'last_uid', '0'); return 0; }
  setMailState(db, 'validity', validity);
  for (const mail of mails) {
    // IMAP SINCE zna tylko dzień, więc godzinę punktu startu pilnujemy sami; starszą pocztę tylko mijamy.
    if (!(mail.received && mail.received < since)) await deliver(parseMail(mail.raw, now));
    setMailState(db, 'last_uid', String(mail.uid));
  }
  setMailState(db, 'last_ok', now.toISOString());
  return mails.length;
}
