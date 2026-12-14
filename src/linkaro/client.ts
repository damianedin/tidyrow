import { z } from 'zod';
import { sicSection } from './sic.js';
import type { FirmRecord } from '../db/repo.js';

/**
 * Klient tylko do odczytu dla panelu LINKARO MVP (GET /api/companies, logowanie Basic).
 * To zwykły klient HTTP, który celowo NIE przechodzi przez url-guard: localhost jest tam zablokowany z założenia,
 * a adres LINKARO pochodzi z konfiguracji, nie z danych firm.
 * Schemat zod zawiera wyłącznie pola potrzebne do audytu. Pozostałe (e-mail, wysyłki, skrzynka) są odrzucane
 * już przy parsowaniu, więc nigdy nie trafiają do bazy TidyRow.
 */

const sicCodes = z
  .union([z.array(z.union([z.string(), z.number()])), z.null()])
  .optional()
  .transform((value) => (value ?? []).map((code) => String(code)));

const companyItem = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  website: z.string().nullable().optional(),
  website_status: z.string().nullable().optional(),
  city: z.string().nullable().optional(),
  postcode: z.string().nullable().optional(),
  source_code: z.string().min(1),
  sic_codes: sicCodes,
});

const companiesPage = z.object({
  items: z.array(z.unknown()),
  total: z.number().int().nonnegative(),
});

export interface LinkaroClientConfig {
  baseUrl: string;
  user: string;
  password: string;
  fetchImpl?: typeof fetch;
}

export interface CompaniesPage {
  firms: FirmRecord[];
  /** Liczba rekordów na stronie (przed filtrem statusu strony www). */
  seen: number;
  total: number;
  /** Rekordy, których nie dało się sparsować (pomijane, ale liczone). */
  rejected: number;
}

const PAGE_SIZE = 100;

export class LinkaroClient {
  private readonly fetchImpl: typeof fetch;
  private readonly authHeader: string;

  constructor(private readonly config: LinkaroClientConfig) {
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.authHeader = `Basic ${Buffer.from(`${config.user}:${config.password}`).toString('base64')}`;
  }

  /** Jedna strona listy firm ze stroną www; filtr confirmed/probable wykonujemy po naszej stronie. */
  async fetchPage(offset: number): Promise<CompaniesPage> {
    const url = new URL('/api/companies', this.config.baseUrl);
    url.searchParams.set('contact', 'has_website');
    url.searchParams.set('source', 'real');
    url.searchParams.set('limit', String(PAGE_SIZE));
    url.searchParams.set('offset', String(offset));

    const response = await this.fetchImpl(url, {
      headers: { Authorization: this.authHeader, Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 401) throw new Error('LINKARO rejected the credentials (HTTP 401)');
    if (!response.ok) throw new Error(`LINKARO answered HTTP ${response.status}`);

    const page = companiesPage.parse(await response.json());
    const firms: FirmRecord[] = [];
    let rejected = 0;
    for (const raw of page.items) {
      const parsed = companyItem.safeParse(raw);
      if (!parsed.success) {
        rejected += 1;
        continue;
      }
      const item = parsed.data;
      const status = item.website_status;
      const website = item.website?.trim() ?? '';
      if ((status !== 'confirmed' && status !== 'probable') || website === '') continue;
      firms.push({
        firm_id: item.id,
        company_name: item.name,
        website,
        website_status: status,
        city: item.city?.trim() || null,
        postcode: item.postcode?.trim() || null,
        sic_codes: item.sic_codes,
        sector: sicSection(item.sic_codes),
        source_code: item.source_code,
      });
    }
    return { firms, seen: page.items.length, total: page.total, rejected };
  }

  /** Wszystkie strony po kolei. Przerywa dopiero, gdy offset przekroczy `total`, więc działa dla 10 000+ firm. */
  async *fetchAll(): AsyncGenerator<CompaniesPage> {
    let offset = 0;
    for (;;) {
      const page = await this.fetchPage(offset);
      yield page;
      offset += PAGE_SIZE;
      if (page.seen === 0 || offset >= page.total) return;
    }
  }
}
