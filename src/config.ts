import { z } from 'zod';

/**
 * Konfiguracja z zmiennych środowiskowych (plik .env ładuje `node --env-file`). Sekrety nigdy nie są logowane
 * ani zapisywane w bazie; `describeConfig` zwraca opis bez haseł.
 */
const schema = z.object({
  LINKARO_API_URL: z.string().url().default('http://127.0.0.1:8787'),
  // Wymagane tylko przez polecenie `sync` (patrz requireLinkaroCredentials); `run` i `status` ich nie potrzebują.
  LINKARO_API_USER: z.string().default(''),
  LINKARO_API_PASSWORD: z.string().default(''),
  TIDYROW_AUDIT_DB: z.string().min(1).default('./data/audit.sqlite'),
  AUDIT_MIN_INTERVAL_MS: z.coerce.number().int().min(500).max(60_000).default(2000),
  PAGESPEED_API_KEY: z.string().optional(),
  AUDIT_PORT: z.coerce.number().int().min(1024).max(65535).default(8788),
  // Token Bearer dla endpointów zmieniających stan (n8n). Co najmniej 24 znaki; bez niego POST /api/* jest wyłączony.
  AUDIT_API_TOKEN: z.string().min(24, 'AUDIT_API_TOKEN must be at least 24 characters').optional().or(z.literal('').transform(() => undefined)),
  AUDIT_REAUDIT_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  /** Automat po HUMAN_APPROVAL (minuty; 0 = wyłączony). Tylko w `serve`; nigdy nie kontaktuje firm. */
  GROWTH_HANDOFF_INTERVAL_MIN: z.coerce.number().int().min(0).max(1440).default(0),
  GROWTH_REVIEW_FILE: z.string().min(1).default('./data/growth-review.json'),
  // Dziennik przebiegów handoff (JSONL, tylko dopisywanie): ślad każdego przebiegu, także przy interwale.
  GROWTH_HANDOFF_LOG: z.string().min(1).default('./data/growth-handoff-log.jsonl'),
  // Podgląd ocen Lead Intelligence z audytów (plik z LINKARO audit-leads-import-cli --out); tylko odczyt.
  GROWTH_AUDIT_LEADS_FILE: z.string().min(1).default('./data/audit-lead-assessments.json'),
  // Client Communication: publiczny adres strony Claim LINKARO bez parametrów, np. https://<host>/claim (link firmy = ?c=<id>). Pusty = szkic Claim zostaje DRAFT.
  LINKARO_CLAIM_URL: z.union([z.literal(''), z.string().url().regex(/^https:\/\/[^?#]+\/claim$/)]).default(''),
  // Telefon i alerty: domyślnie puste = wyłączone.
  C360_PUBLIC_ORIGIN: z.union([z.literal(''), z.string().url().startsWith('https://')]).default(''),
  INTENT_ALERT_SMTP_HOST: z.string().default(''),
  INTENT_ALERT_SMTP_PORT: z.coerce.number().int().positive().default(465),
  INTENT_ALERT_SMTP_USER: z.string().default(''),
  INTENT_ALERT_SMTP_PASSWORD_FILE: z.string().default(''),
  INTENT_ALERT_FROM: z.string().default(''),
  INTENT_ALERT_TO: z.string().default(''),
  MESSAGE_SENDER_NAME: z.string().trim().min(2).max(60).default('Oskar'),
});

export type AppConfig = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new Error(`Invalid configuration: ${problems}`);
  }
  const url = new URL(parsed.data.LINKARO_API_URL);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('LINKARO_API_URL must point to localhost: the panel is not meant to be reached over the network');
  }
  return parsed.data;
}

/** Sprawdza dane logowania do LINKARO; wywoływane tylko przed synchronizacją. */
export function requireLinkaroCredentials(config: AppConfig): void {
  if (config.LINKARO_API_USER === '' || config.LINKARO_API_PASSWORD === '') {
    throw new Error('LINKARO_API_USER and LINKARO_API_PASSWORD must be set in .env before `sync`');
  }
}

export function describeConfig(config: AppConfig): Record<string, string | number | boolean> {
  return {
    linkaro: config.LINKARO_API_URL,
    linkaro_user_set: config.LINKARO_API_USER !== '',
    linkaro_password_set: config.LINKARO_API_PASSWORD !== '',
    database: config.TIDYROW_AUDIT_DB,
    min_interval_ms: config.AUDIT_MIN_INTERVAL_MS,
    pagespeed_key_set: Boolean(config.PAGESPEED_API_KEY),
    api_token_set: Boolean(config.AUDIT_API_TOKEN),
    growth_handoff_interval_min: config.GROWTH_HANDOFF_INTERVAL_MIN,
    port: config.AUDIT_PORT,
  };
}
