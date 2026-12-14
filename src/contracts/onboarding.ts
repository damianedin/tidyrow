import { reviewCommunication } from '../company360/communication-review.js';
import type { StatementOfWork } from './contract.js';

/**
 * Client Onboarding / Access (P4). Company 360 przechowuje WYŁĄCZNIE statusy i krótkie notatki: żadnych haseł, tokenów,
 * kluczy ani danych logowania (walidacja odrzuca tekst, który na nie wygląda). Zasada najmniejszych uprawnień: osobne konto
 * lub zaproszenie współpracownika, nigdy główne hasło klienta.
 * Przepływ: CLIENT_ACCEPTED → ACCESS_REQUIRED → ACCESS_READY → BACKUP_READY → PROJECT_READY.
 */

export const ACCESS_ITEMS = ['website', 'hosting', 'repository', 'dns', 'analytics'] as const;
export const ONBOARDING_ITEMS = [...ACCESS_ITEMS, 'backup', 'scope'] as const;
export type OnboardingItem = (typeof ONBOARDING_ITEMS)[number];
export const ACCESS_STATUSES = ['required', 'not_required', 'requested', 'granted', 'confirmed', 'revoked'] as const;
export type AccessStatus = (typeof ACCESS_STATUSES)[number];
export type OnboardingState = 'DEPOSIT_DUE' | 'ACCESS_REQUIRED' | 'ACCESS_READY' | 'BACKUP_READY' | 'PROJECT_READY';

export class OnboardingError extends Error {
  constructor(readonly code: 'CREDENTIALS_FORBIDDEN' | 'VALIDATION', message: string) { super(message); }
}

/** Wzorce danych logowania: słowa kluczowe, URL z hasłem, klucze prywatne, długie losowe ciągi (tokeny). */
const CREDENTIAL_PATTERNS: RegExp[] = [
  /pass(?:word|wd|code)?\b|\bpwd\b|has(?:ł|l)o|login\s*[:=]|user(?:name)?\s*[:=]/i,
  /token|secret|api[\s_-]?key|bearer|client[\s_-]?secret|private[\s_-]?key|ssh-(?:rsa|ed25519)|-----BEGIN/i,
  /[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i,
  /\b(?=[A-Za-z0-9_\-+/=]*\d)(?=[A-Za-z0-9_\-+/=]*[A-Za-z])[A-Za-z0-9_\-+/=]{24,}\b/,
];

/** Notatka do statusu dostępu: maks. 200 znaków, bez danych logowania. Rzuca CREDENTIALS_FORBIDDEN. */
export function assertNoCredentials(text: string | undefined | null): void {
  if (!text) return;
  if (text.length > 200) throw new OnboardingError('VALIDATION', 'Notatka: maks. 200 znaków');
  if (CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text))) {
    throw new OnboardingError('CREDENTIALS_FORBIDDEN', 'Company 360 nie przechowuje haseł, tokenów ani danych logowania. Zapisz tylko status (np. „konto utworzone przez klienta”).');
  }
}

export function validateStatus(item: OnboardingItem, status: AccessStatus): void {
  if ((item === 'backup' || item === 'scope') && status !== 'required' && status !== 'confirmed') {
    throw new OnboardingError('VALIDATION', `${item}: dozwolone tylko „required” albo „confirmed”`);
  }
}

interface PlatformGuide { label: string; website: string; backup: string; suggested: Partial<Record<OnboardingItem, AccessStatus>> }

/** Sposób dostępu per platforma (en-GB, do szkicu dla klienta). */
const PLATFORM_GUIDES: Readonly<Record<string, PlatformGuide>> = {
  WordPress: {
    label: 'WordPress',
    website: 'Please create a separate WordPress user for Tidyrow with the Administrator role (Users > Add New). You can delete this user when the work is finished.',
    backup: 'Before we change anything, we will make a full backup of the website files and database, or ask your hosting provider to confirm a recent one.',
    suggested: { website: 'required', hosting: 'not_required', repository: 'not_required' },
  },
  Wix: {
    label: 'Wix',
    website: 'Please invite Tidyrow as a collaborator on your Wix site (Settings > Roles & Permissions) with a role that can edit the site. You can remove us when the work is finished.',
    backup: 'Before we change anything, we will save a copy of the site in Wix\'s site history so it can be restored.',
    suggested: { website: 'required', hosting: 'not_required', repository: 'not_required' },
  },
  Squarespace: {
    label: 'Squarespace',
    website: 'Please invite Tidyrow as a contributor to your Squarespace site with Website Editor permission. You can remove us when the work is finished.',
    backup: 'Before we change anything, we will duplicate the pages we work on so the original versions can be restored.',
    suggested: { website: 'required', hosting: 'not_required', repository: 'not_required' },
  },
  Shopify: {
    label: 'Shopify',
    website: 'We will send a collaborator access request from our Shopify Partner account; please approve it in your Shopify admin, limited to the areas we need. You can remove us when the work is finished.',
    backup: 'Before we change the theme, we will duplicate it so the current version can be restored.',
    suggested: { website: 'required', hosting: 'not_required', repository: 'not_required' },
  },
  Webflow: {
    label: 'Webflow',
    website: 'Please invite Tidyrow to your Webflow site as a collaborator with designer access. You can remove us when the work is finished.',
    backup: 'Before we change anything, we will create a site backup in Webflow so it can be restored.',
    suggested: { website: 'required', hosting: 'not_required', repository: 'not_required' },
  },
};

const UNKNOWN_GUIDE: PlatformGuide = {
  label: 'not confirmed',
  website: 'Please tell us how your website is built and hosted. For a custom-built website we usually need a separate account in your hosting control panel (or SFTP) limited to the website files, or access to the code repository if there is one.',
  backup: 'Before we change anything, we will make a full backup of the website files (and database, if there is one), or ask your hosting provider to confirm a recent one.',
  suggested: {},
};

/**
 * Platforma: wiarygodna tylko z audytu v3+ z dowodem technicznym. Audyty v2 i „unknown” → potwierdzić z klientem
 * (nie zgadujemy na podstawie danych, które okazały się zawodne).
 */
export function platformFor(facts: { platform?: string; platform_evidence?: string } | null, signalsVersion: number | null): { name: string; trusted: boolean; evidence: string | null; guide: PlatformGuide } {
  const name = facts?.platform ?? 'unknown';
  const trusted = (signalsVersion ?? 0) >= 3 && name !== 'unknown' && Boolean(PLATFORM_GUIDES[name]);
  return { name: trusted ? name : 'unknown', trusted, evidence: trusted ? facts?.platform_evidence ?? null : null, guide: trusted ? PLATFORM_GUIDES[name]! : UNKNOWN_GUIDE };
}

const ACCESS_OK: readonly AccessStatus[] = ['granted', 'confirmed', 'not_required'];

export interface OnboardingGate { id: string; label: string; ok: boolean }

/** Stan onboardingu wynika z faktów (statusów), nie z ręcznego przełącznika. */
export function onboardingState(input: {
  /** Zaliczka 30% zapisana przez człowieka. */
  deposit?: boolean;
  accepted: boolean;
  statuses: Partial<Record<OnboardingItem, AccessStatus>>;
  sameMethodBaseline: boolean;
}): { state: OnboardingState | null; gates: OnboardingGate[] } {
  const s = input.statuses;
  const access = ACCESS_ITEMS.every((item) => s[item] !== undefined && ACCESS_OK.includes(s[item]!));
  const gates: OnboardingGate[] = [
    { id: 'accepted', label: 'Umowa zaakceptowana przez klienta', ok: input.accepted },
    { id: 'deposit', label: 'Zaliczka 30% zapłacona', ok: input.deposit === true },
    ...ACCESS_ITEMS.map((item) => ({ id: `access_${item}`, label: `Dostęp: ${item} (przyznany albo niepotrzebny)`, ok: s[item] !== undefined && ACCESS_OK.includes(s[item]!) })),
    { id: 'backup', label: 'Backup potwierdzony przed pracami', ok: s.backup === 'confirmed' },
    { id: 'scope', label: 'Zakres (SOW) potwierdzony przed startem', ok: s.scope === 'confirmed' },
    { id: 'method', label: 'Audyt bazowy tą samą metodą co re-audyt', ok: input.sameMethodBaseline },
  ];
  if (!input.accepted) return { state: null, gates };
  if (!input.deposit) return { state: 'DEPOSIT_DUE', gates };
  if (!access) return { state: 'ACCESS_REQUIRED', gates };
  if (s.backup !== 'confirmed') return { state: 'ACCESS_READY', gates };
  if (s.scope !== 'confirmed' || !input.sameMethodBaseline) return { state: 'BACKUP_READY', gates };
  return { state: 'PROJECT_READY', gates };
}

/** Szkic prośby o dostęp (en-GB). Status: DRAFT_REQUIRES_HUMAN_APPROVAL; nigdy nie jest wysyłany przez system. */
export function accessRequestDraft(sow: StatementOfWork, platform: ReturnType<typeof platformFor>, statuses: Partial<Record<OnboardingItem, AccessStatus>>): {
  status: 'CONTENT_READY' | 'NEEDS_HUMAN_EXCEPTION'; sent: false; subject: string; text: string;
} {
  const needed = (item: OnboardingItem) => statuses[item] === 'required' || statuses[item] === 'requested';
  const lines = [
    'Hello,',
    '',
    `Thank you for confirming the work in Schedule 1 (version ${sow.version}). To start, we need access to your website.`,
    '',
    'Please do not send us your own password or any password by email.',
    '',
    `Website (${platform.trusted ? platform.guide.label : 'platform to be confirmed'}): ${platform.guide.website}`,
    ...(needed('hosting') ? ['', 'Hosting: please add a separate user for Tidyrow in your hosting control panel, limited to the website. We do not need access to your billing.'] : []),
    ...(needed('repository') ? ['', 'Code repository: please invite Tidyrow to the repository with write access to this project only.'] : []),
    ...(needed('dns') ? ['', 'Domain (DNS): the agreed work needs a DNS change. We will tell you exactly which record to change, or you can add Tidyrow as a delegate user at your domain provider.'] : []),
    ...(needed('analytics') ? ['', 'Analytics: please add Tidyrow as a user on your analytics account with permission to edit settings, not to manage users.'] : []),
    '',
    `Backup: ${platform.guide.backup}`,
    '',
    'When the work is finished, please remove our access. We will remind you and confirm when we no longer need it.',
    '',
    'Kind regards,',
    'Oskar',
  ];
  const subject = `Website access required – ${sow.client.name}`;
  const text = lines.join('\n');
  // Standardowy e-mail projektowy: jakość potwierdza Communication Review. To nie jest zgoda na wysłanie.
  const review = reviewCommunication(subject, text, { kind: 'project', company_names: [sow.client.name], website_host: null, audit: null, confirmed_findings: [], unconfirmed_findings: [], explanation_lines: [], price: null, pre_audit_price: null });
  return { status: review.verdict === 'READY_FOR_DAMIAN_REVIEW' && review.cold_mail_risk === 'LOW' ? 'CONTENT_READY' : 'NEEDS_HUMAN_EXCEPTION', sent: false, subject, text };
}
