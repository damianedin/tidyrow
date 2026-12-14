import { pinnedFetch } from './pinned-fetch.js';
import { RequestLimiter } from './rate-limiter.js';
import { isPathAllowed } from './robots.js';
import { assertPlausiblePublicUrl, assertResolvesToPublic, UnsafeUrlError } from './url-guard.js';

/** Identyfikator klienta bez danych operatora (zgodnie z zasadą: nie ujawniamy e-maila ani nazwy użytkownika). */
export const USER_AGENT = 'TidyrowAudit/1.0 (+https://www.tidyrow.co.uk; website check; respects robots.txt)';

/** Taki sam limit jak CURLOPT_MAXREDIRS w audyt.php, żeby oba audyty widziały tę samą stronę końcową. */
const MAX_REDIRECTS = 6;
const HTML_TYPES = ['text/html', 'application/xhtml+xml'];

/** Zwalnia połączenie, gdy treść odpowiedzi nie jest potrzebna (przekierowanie, błąd, zły typ). */
async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Połączenie mogło być już zamknięte — nic do zrobienia.
  }
}

export type FetchFailure = 'unsafe' | 'robots' | 'status' | 'type' | 'size' | 'timeout' | 'network';

export type FetchResult = { ok: true; url: URL; html: string } | { ok: false; reason: FetchFailure };

export interface PageFetcher {
  fetchHtml(url: URL): Promise<FetchResult>;
}

/** Wynik surowego pobrania (audyt): status, adres końcowy, liczba przekierowań i czas, bez względu na typ treści. */
export type RawFetchResult =
  | {
      ok: true;
      status: number;
      url: URL;
      redirects: number;
      elapsedMs: number;
      /** Czas od wysłania żądania do nagłówków odpowiedzi ostatniego kroku: bez DNS, robots.txt, odstępu limitera i pobierania treści. */
      ttfbMs: number;
      contentType: string;
      /** Treść jako tekst; pusta, gdy `wantBody` było false. */
      body: string;
    }
  | { ok: false; reason: FetchFailure; status?: number };

export interface RawFetchOptions {
  /** Czy pobrać treść (false = tylko status, treść jest odrzucana). */
  wantBody?: boolean;
  /** Czy sprawdzać robots.txt dla ścieżki. Wyłącznie dla samego /robots.txt ma być false. */
  respectRobots?: boolean;
  maxBytes?: number;
}

export interface PoliteFetcherOptions {
  timeoutMs?: number;
  maxBytes?: number;
  minIntervalMs?: number;
  fetchImpl?: typeof fetch;
  resolve?: (hostname: string) => Promise<void>;
}

/**
 * Pobieranie stron HTML z zabezpieczeniami: sprawdzenie robots.txt, ograniczenie tempa per host,
 * limit czasu i rozmiaru, ręczna obsługa przekierowań z ponowną walidacją każdego hopa.
 */
export class PoliteFetcher implements PageFetcher {
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly minIntervalMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly resolve: (hostname: string) => Promise<void>;
  private readonly limiters = new Map<string, RequestLimiter>();
  private readonly robotsCache = new Map<string, Promise<string | null>>();

  constructor(options: PoliteFetcherOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxBytes = options.maxBytes ?? 1_500_000;
    this.minIntervalMs = options.minIntervalMs ?? 2_000;
    this.fetchImpl = options.fetchImpl ?? pinnedFetch;
    this.resolve = options.resolve ?? ((hostname) => assertResolvesToPublic(hostname));
  }

  async fetchHtml(url: URL): Promise<FetchResult> {
    let current = url;
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        assertPlausiblePublicUrl(current);
        await this.resolve(current.hostname);

        const robots = await this.robotsFor(current);
        if (!isPathAllowed(robots, `${current.pathname}${current.search}`)) return { ok: false, reason: 'robots' };

        const response = await this.request(current);
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          await discardBody(response);
          if (!location) return { ok: false, reason: 'status' };
          current = new URL(location, current);
          continue;
        }
        if (response.status !== 200) {
          await discardBody(response);
          return { ok: false, reason: 'status' };
        }

        const type = (response.headers.get('content-type') ?? '').toLowerCase();
        if (!HTML_TYPES.some((t) => type.includes(t))) {
          await discardBody(response);
          return { ok: false, reason: 'type' };
        }
        const body = await this.readLimited(response);
        if (body === null) return { ok: false, reason: 'size' };
        return { ok: true, url: current, html: body };
      }
      return { ok: false, reason: 'status' };
    } catch (error) {
      if (error instanceof UnsafeUrlError) return { ok: false, reason: 'unsafe' };
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        return { ok: false, reason: 'timeout' };
      }
      return { ok: false, reason: 'network' };
    }
  }

  /**
   * Pobranie na potrzeby audytu: tak samo zabezpieczone jak `fetchHtml` (SSRF na każdym hopie, limit tempa na host,
   * robots.txt), ale zwraca też status, liczbę przekierowań i czas, a typ treści nie jest ograniczony.
   * Kod 4xx/5xx jest zwracany jako `ok: true` ze statusem; błąd to tylko brak odpowiedzi lub naruszenie zasad.
   */
  async fetchRaw(url: URL, options: RawFetchOptions = {}): Promise<RawFetchResult> {
    const wantBody = options.wantBody ?? true;
    const respectRobots = options.respectRobots ?? true;
    const maxBytes = options.maxBytes ?? this.maxBytes;
    const startedAt = Date.now();
    let current = url;
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        assertPlausiblePublicUrl(current);
        await this.resolve(current.hostname);

        if (respectRobots) {
          const robots = await this.robotsFor(current);
          if (!isPathAllowed(robots, `${current.pathname}${current.search}`)) return { ok: false, reason: 'robots' };
        }

        const timing: { ttfbMs?: number } = {};
        const response = await this.request(current, timing);
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          await discardBody(response);
          if (!location) return { ok: false, reason: 'status', status: response.status };
          current = new URL(location, current);
          continue;
        }

        const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
        let body = '';
        if (wantBody) {
          const text = await this.readLimited(response, maxBytes);
          if (text === null) return { ok: false, reason: 'size', status: response.status };
          body = text;
        } else {
          await discardBody(response);
        }
        return { ok: true, status: response.status, url: current, redirects: hop, elapsedMs: Date.now() - startedAt, ttfbMs: timing.ttfbMs ?? 0, contentType, body };
      }
      return { ok: false, reason: 'status' };
    } catch (error) {
      // Nieistniejąca domena to strona niedostępna, a nie próba dostępu do zabronionego celu.
      if (error instanceof UnsafeUrlError) return { ok: false, reason: error.reason === 'dns' ? 'network' : 'unsafe' };
      if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
        return { ok: false, reason: 'timeout' };
      }
      return { ok: false, reason: 'network' };
    }
  }

  private limiterFor(host: string): RequestLimiter {
    let limiter = this.limiters.get(host);
    if (!limiter) {
      limiter = new RequestLimiter(this.minIntervalMs);
      this.limiters.set(host, limiter);
    }
    return limiter;
  }

  private async request(url: URL, timing?: { ttfbMs?: number }): Promise<Response> {
    await this.limiterFor(url.hostname).acquire();
    const sentAt = performance.now();
    const response = await this.fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml;q=0.9' },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (timing) timing.ttfbMs = Math.round(performance.now() - sentAt);
    return response;
  }

  /**
   * robots.txt dla originu (cache na czas życia obiektu, czyli jednego przebiegu).
   * 404/410 = brak ograniczeń; inne błędy (także 401/403/5xx/timeout) = zakaz (konserwatywnie).
   */
  private robotsFor(url: URL): Promise<string | null> {
    const origin = url.origin;
    let cached = this.robotsCache.get(origin);
    if (!cached) {
      cached = this.loadRobots(origin);
      this.robotsCache.set(origin, cached);
    }
    return cached;
  }

  private async loadRobots(origin: string): Promise<string | null> {
    const disallowAll = 'User-agent: *\nDisallow: /';
    try {
      let target = new URL('/robots.txt', origin);
      for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
        assertPlausiblePublicUrl(target);
        await this.resolve(target.hostname);
        const response = await this.request(target);
        if (response.status >= 300 && response.status < 400) {
          const location = response.headers.get('location');
          if (!location) return disallowAll;
          target = new URL(location, target);
          continue;
        }
        if (response.status === 404 || response.status === 410) return null;
        if (response.status !== 200) return disallowAll;
        return (await this.readLimited(response)) ?? disallowAll;
      }
      return disallowAll;
    } catch {
      return disallowAll;
    }
  }

  /** Czyta treść do limitu bajtów; null przy przekroczeniu. */
  private async readLimited(response: Response, maxBytes: number = this.maxBytes): Promise<string | null> {
    if (!response.body) return '';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
  }
}
