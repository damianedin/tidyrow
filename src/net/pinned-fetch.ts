/**
 * fetch dla obcych stron, który łączy się tylko z adresem sprawdzonym w tym samym rozwiązaniu nazwy, którego używa gniazdo.
 * Zamyka lukę DNS rebinding: sprawdzenie przed żądaniem i osobne rozwiązanie przy połączeniu mogły dać różne adresy.
 */
import { lookup } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import { isPrivateAddress, UnsafeUrlError } from './url-guard.js';

export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '', 0);
    if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) return callback(new UnsafeUrlError('Nazwa wskazuje na adres niepubliczny'), '', 0);
    if (options.all) return (callback as unknown as (e: null, a: typeof addresses) => void)(null, addresses);
    return callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

export const pinnedFetch = ((input: URL | string, init: RequestInit = {}) => new Promise<Response>((resolve, reject) => {
  const url = new URL(input);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  const headers = { ...(init.headers as Record<string, string>), 'Accept-Encoding': 'gzip, deflate, br' };
  const req = send(url, { method: init.method ?? 'GET', headers, lookup: guardedLookup, signal: init.signal ?? undefined, agent: false }, (res) => {
    const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase();
    const decoder = encoding === 'gzip' ? createGunzip() : encoding === 'br' ? createBrotliDecompress() : encoding === 'deflate' ? createInflate() : null;
    const body = decoder ? res.pipe(decoder) : res;
    if (decoder) res.on('error', (error) => decoder.destroy(error));
    const status = res.statusCode ?? 0;
    const out = new Headers();
    for (const [name, value] of Object.entries(res.headers)) if (value !== undefined) out.set(name, Array.isArray(value) ? value.join(', ') : value);
    const empty = status === 204 || status === 304;
    if (empty) res.resume();
    try {
      resolve(new Response(empty ? null : (Readable.toWeb(body) as ReadableStream), { status, headers: out }));
    } catch (error) {
      res.destroy();
      reject(error as Error);
    }
  });
  // Błąd z naszego lookup dociera tutaj jako UnsafeUrlError; przerwanie przez limit czasu zachowuje nazwę błędu.
  req.on('error', (error) => reject(init.signal?.aborted ? (init.signal.reason as Error) : error));
  req.end();
})) as typeof fetch;
