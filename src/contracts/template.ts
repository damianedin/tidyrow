import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Area } from '../audit/scoring.js';

/**
 * Szablon prawny Tidyrow: wiernie przeniesiony z „Umowy klientow/Word/01-Website-Development-Agreement.docx”
 * (prawo Szkocji). Plik JSON jest jedynym źródłem treści prawnej; hash pliku identyfikuje wersję.
 * Przegląd prawny jest zapisywany dla KONKRETNEGO hasha (tabela template_reviews): każda zmiana treści unieważnia przegląd.
 * Nic tutaj nie jest zatwierdzoną poradą prawną.
 */

interface TemplateFile {
  id: string;
  version: string;
  source_file: string;
  source_sha256: string;
  title: string;
  governing_law: string;
  status: string;
  recital: string;
  parties_placeholder: string[];
  general_terms: string[];
  schedule1_fixed: { hourly_rate: string; revision_rounds: string; support_after_go_live: string; domain_hosting: string; payment_hint: string; vat: string };
  schedule1_additional_terms: string[];
  schedule2: string[];
  sow_standard_exclusions: string[];
  area_deliverables: Record<Area, string>;
  area_criteria: Record<Area, string>;
  improvement_commitment: string[];
  improvement_commitment_status: string;
}

export type ContractTemplate = Readonly<TemplateFile> & { hash: string };

function load(file: string, version?: string): ContractTemplate {
  const raw = readFileSync(new URL(`../../templates/contracts/${file}`, import.meta.url), 'utf8');
  const parsed = JSON.parse(raw) as TemplateFile;
  return Object.freeze({ ...parsed, version: parsed.version ?? version!, hash: createHash('sha256').update(raw).digest('hex').slice(0, 16) });
}

/** Wszystkie wersje, do których może odwoływać się zapisana umowa. Wydanej wersji nie wolno zmieniać: nowa treść = nowy plik. */
export const TEMPLATES: readonly ContractTemplate[] = [
  load('02-simple-service-agreement-v1.json'),
  load('01-website-development-agreement.json', '01'),
];

/** Standardowy wzór dla nowych zakresów. */
export const CONTRACT_TEMPLATE: ContractTemplate = TEMPLATES[0]!;
export const templateByHash = (hash: string): ContractTemplate | null => TEMPLATES.find((item) => item.hash === hash) ?? null;
export const templateName = (item: ContractTemplate): string => `${item.id}_${item.version}`;

export const LEGAL_DRAFT_MARK = 'DRAFT — REQUIRES HUMAN AND LEGAL REVIEW';
