/** Skrzynka hello@ i klucz rejestru spółek. Hasła leżą wyłącznie w plikach sekretów, czytanych w chwili użycia. */
import { readFileSync } from 'node:fs';
import type { MailAccount } from '../inbox/mailbox.js';

export interface MailAccounts { smtp: MailAccount; imap: MailAccount }

const secret = (path: string): string | null => {
  try { return readFileSync(path, 'utf8').trim() || null; } catch { return null; }
};

export function mailAccounts(env: NodeJS.ProcessEnv = process.env): MailAccounts | null {
  const password = secret(env.TIDYROW_MAIL_PASSWORD_FILE?.trim() || 'D:/example-secrets/tidyrow_mail_password');
  if (!password) return null;
  const user = env.TIDYROW_MAIL_USER?.trim() || 'hello@tidyrow.co.uk';
  return { smtp: { user, password, host: env.TIDYROW_SMTP_HOST?.trim() || 'smtp.ionos.co.uk', port: 465 }, imap: { user, password, host: env.TIDYROW_IMAP_HOST?.trim() || 'imap.ionos.co.uk', port: 993 } };
}

export const registryKey = (env: NodeJS.ProcessEnv = process.env): string | null => secret(env.COMPANIES_HOUSE_API_KEY_FILE?.trim() || 'D:/example-secrets/companies_house_api_key');
