/**
 * TIDYROW EMAIL LAYOUT: jeden układ dla każdej wiadomości marki Tidyrow. Osobisty list biznesowy, nie newsletter.
 * Treść jest dynamiczna (tekst szkicu), układ wspólny. Tylko Tidyrow – LINKARO ma własną markę.
 * Logo: przy wysyłce jako załącznik inline (cid:), w podglądzie jako data: URI. Nigdy ścieżka lokalna ani zasób z sieci.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLIENT_COMMUNICATION_LOCALE } from '../i18n/locales.js';

export const LOGO_CID = 'tidyrow-logo';
export const LOGO_FILE = fileURLToPath(new URL('../../templates/brand/tidyrow-logo-signature.png', import.meta.url));
const SITE = 'www.tidyrow.co.uk';
const CONTACT = 'hello@tidyrow.co.uk';
/** ICO: informacja o prywatności najpóźniej z pierwszą wiadomością. Skromna linia pod stopką, nie w odpowiedziach. */
const PRIVACY = 'https://www.tidyrow.co.uk/privacy/';
const PRIVACY_TEXT = 'Sent by Oskar Kwiatek, Edinburgh. How I use business contact details:';
const FONT = "'Segoe UI',-apple-system,Helvetica,Arial,sans-serif";
const INK = '#14263a';

export type EmailStyle = 'PERSONAL' | 'PROFESSIONAL' | 'MARKETING-LIKE';
/** `reply` = odpowiedź w istniejącym wątku: sam tekst i skromny podpis, bez logo. */
export interface EmailContent { kind: string; subject: string; text: string }

const PROMO = /\b(limited[- ]time|offer ends|act now|don'?t miss|hurry|sale\b|discount|\d+% off|free!|exclusive (offer|deal)|best price|special offer|buy now|sign up now|click here|guaranteed results)/i;
const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

export function emailStyle(subject: string, text: string): EmailStyle {
  const all = `${subject}\n${text}`;
  const exclamations = (all.match(/!/g) ?? []).length;
  const links = (all.match(/https?:\/\//g) ?? []).length;
  const shouting = (all.match(/\b[A-Z]{5,}(\s+[A-Z]{3,})+\b/g) ?? []).length;
  if (PROMO.test(all) || EMOJI.test(all) || exclamations > 1 || links > 2 || shouting > 0) return 'MARKETING-LIKE';
  const words = text.split(/\s+/).filter(Boolean).length;
  return words <= 190 && /^(hello|hi|dear)\b/i.test(text.trim()) ? 'PERSONAL' : 'PROFESSIONAL';
}

const esc = (value: string) => value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));

/** Pełne wiadomości Tidyrow podpisuje zawsze ta sama osoba, także gdy szablon kończy się samą nazwą firmy. */
const DEFAULT_SENDER = 'Oskar';

/** Treść i nazwisko podpisu: ostatnie „Kind regards” jest zastępowane wspólną sygnaturą. */
function split(text: string): { body: string; sender: string } {
  const match = /\n\s*Kind regards,\s*\n([^\n]*)(\n\s*Tidyrow[^\n]*)?\s*$/.exec(text.replace(/\r\n/g, '\n'));
  const signed = match?.[1]!.trim() ?? '';
  return { body: (match ? text.replace(/\r\n/g, '\n').slice(0, match.index) : text).trimEnd(), sender: !signed || /^tidyrow( systems)?$/i.test(signed) ? DEFAULT_SENDER : signed };
}

export function plainText(content: EmailContent): string {
  const { body, sender } = split(content.text);
  // W wersji tekstowej nie ma logo, więc nazwa firmy stoi raz jako zwykła linia.
  const notice = content.kind === 'reply' ? [] : ['', `${PRIVACY_TEXT} ${PRIVACY}`];
  return [body, '', 'Kind regards,', ...(sender ? [sender] : []), 'Tidyrow Systems', SITE, CONTACT, ...notice].join('\n');
}

/** Obrazy stopki: w podglądzie data: URI, przy wysyłce te same pliki jako załączniki inline (cid:). */
const IMAGES = [
  { cid: LOGO_CID, path: LOGO_FILE },
  { cid: 'tidyrow-icon-web', path: fileURLToPath(new URL('../../templates/brand/icon-web.png', import.meta.url)) },
  { cid: 'tidyrow-icon-mail', path: fileURLToPath(new URL('../../templates/brand/icon-mail.png', import.meta.url)) },
] as const;

function source(cid: (typeof IMAGES)[number]['cid'], mode: 'preview' | 'cid'): string {
  if (mode === 'cid') return `cid:${cid}`;
  return `data:image/png;base64,${readFileSync(IMAGES.find((image) => image.cid === cid)!.path).toString('base64')}`;
}

/** Jedna zwarta sygnatura. Odpowiedź w wątku: bez logo i ikon. Na wąskim ekranie e-mail przechodzi pod adres strony. */
function signature(sender: string, reply: boolean, mode: 'preview' | 'cid'): string {
  const icon = (cid: (typeof IMAGES)[number]['cid']) => (reply ? '' : `<img src="${source(cid, mode)}" width="14" height="14" alt="" style="display:inline-block;border:0;width:14px;height:14px;vertical-align:-2px;margin-right:6px">`);
  const link = (cid: (typeof IMAGES)[number]['cid'], href: string, label: string) =>
    `<span style="display:inline-block;white-space:nowrap;margin:0 18px 4px 0">${icon(cid)}<a href="${href}" style="color:#5b6b7d;text-decoration:none">${label}</a></span>`;
  return `<p style="margin:0 0 ${reply ? 0 : 12}px">Kind regards,${sender ? `<br>${esc(sender)}` : ''}</p>`
    + (reply ? '' : `<img src="${source(LOGO_CID, mode)}" width="150" height="45" alt="Tidyrow Systems" style="display:block;border:0;width:150px;height:45px;margin:0 0 8px;font:600 16px ${FONT};color:${INK}">`)
    + `<p style="margin:0;font-size:13px;line-height:1.6;color:#5b6b7d">${reply ? 'Tidyrow Systems<br>' : ''}`
    + `${link('tidyrow-icon-web', `https://${SITE}/`, SITE)} ${link('tidyrow-icon-mail', `mailto:${CONTACT}`, CONTACT)}</p>`
    + (reply ? '' : `<p style="margin:10px 0 0;font-size:11px;line-height:1.5;color:#8a97a6">${PRIVACY_TEXT} <a href="${PRIVACY}" style="color:#8a97a6">tidyrow.co.uk/privacy</a></p>`);
}

const LABEL = /^(Why it matters|What could be improved|Expected benefit|Why|What we recommend|What we changed|Price|Timetable|Audit dates):\s*(.*)$/;
const HEADING = /^((\d+\.\s+)?What we found.*|Included:|What improved:|What remains.*|Still open.*)$/;

function line(value: string): string {
  const label = LABEL.exec(value);
  if (label) return `<strong>${esc(label[1]!)}:</strong> ${esc(label[2]!)}`;
  return HEADING.test(value) ? `<strong>${esc(value)}</strong>` : esc(value);
}

function blocks(body: string): string {
  return body.split(/\n\s*\n/).map((paragraph) => {
    const out: string[] = [];
    let run: string[] = [];
    let list: string[] = [];
    const flushRun = () => { if (run.length) out.push(`<p style="margin:0 0 16px">${run.map(line).join('<br>')}</p>`); run = []; };
    const flushList = () => { if (list.length) out.push(`<ul style="margin:0 0 16px;padding:0 0 0 20px">${list.map((item) => `<li style="margin:0 0 6px">${esc(item)}</li>`).join('')}</ul>`); list = []; };
    for (const raw of paragraph.split('\n')) {
      const item = /^\s*[-·]\s+(.*)$/.exec(raw);
      if (item) { flushRun(); list.push(item[1]!); } else if (raw.trim()) { flushList(); run.push(raw.trim()); }
    }
    flushRun();
    flushList();
    // Punkt audytu (co → dlaczego → co poprawić → po co) jako spokojna sekcja, nie panel techniczny.
    return /^\d+\.\s+What we found/.test(paragraph.trim())
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px"><tr><td style="border-left:3px solid #2ec4b6;padding:2px 0 0 14px">${out.join('')}</td></tr></table>`
      : out.join('');
  }).join('');
}

export function renderTidyrowEmail(content: EmailContent, logo: 'preview' | 'cid' = 'preview'): string {
  const { body, sender } = split(content.text);
  const footer = signature(sender, content.kind === 'reply', logo);
  return `<!doctype html><html lang="${CLIENT_COMMUNICATION_LOCALE}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(content.subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff"><tr><td style="padding:24px 18px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px"><tr><td style="font:15px/1.6 ${FONT};color:${INK};word-break:break-word">${blocks(body)}${footer}</td></tr></table>
</td></tr></table></body></html>`;
}

/** Gotowy zestaw dla przyszłego nadawcy: HTML z logo jako załącznikiem inline i tekstowa kopia. Sam niczego nie wysyła. */
export function emailForDelivery(content: EmailContent) {
  return {
    subject: content.subject, html: renderTidyrowEmail(content, 'cid'), text: plainText(content),
    attachments: content.kind === 'reply' ? [] : IMAGES.map((image) => ({ filename: basename(image.path), path: image.path, cid: image.cid })),
  };
}
