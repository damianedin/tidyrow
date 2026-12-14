import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

/**
 * Biblioteka wzorów umów Tidyrow (kopie z „Tidyrow Systems/Umowy klientow”, prawo Szkocji) do pobrania w Company 360.
 * Tylko odczyt, stała lista plików (brak ścieżek od użytkownika). Żaden wzór nie jest zatwierdzony prawnie.
 */

const DIR = new URL('../../templates/contracts/library/', import.meta.url);

export const LIBRARY = [
  { id: '01', file: '01-Website-Development-Agreement', title: 'Website Development Agreement', use: 'Zlecenie: strona internetowa (od £550). Dłuższy wzór dla większych lub niestandardowych prac.', in_engine: false },
  { id: '02', file: '02-Custom-Database-Development-Agreement', title: 'Custom Database Development Agreement', use: 'Zlecenie: własna baza danych (od £1,500).', in_engine: false },
  { id: '03', file: '03-Automation-Services-Agreement', title: 'Automation Services Agreement', use: 'Zlecenie: automatyzacja (od £450).', in_engine: false },
  { id: '04', file: '04-Website-Care-Plan-Agreement', title: 'Website Care Plan Agreement', use: 'Miesięczna opieka nad stroną (£35 / mies.).', in_engine: false },
  { id: '05', file: '05-Database-Care-Plan-Agreement', title: 'Database Care Plan Agreement', use: 'Miesięczna opieka nad bazą (£60–£90 / mies.).', in_engine: false },
  { id: '06', file: '06-Data-Processing-Agreement-standalone', title: 'Data Processing Agreement (standalone)', use: 'Osobna umowa powierzenia danych (UK GDPR art. 28).', in_engine: false },
  { id: '07', file: '07-Founding-Client-Addendum', title: 'Founding Client Addendum', use: 'Aneks: zniżka dla pierwszych klientów za szczerą opinię.', in_engine: false },
  { id: 'review', file: 'Tidyrow-Legal-Review-Pack', title: 'Legal review pack (for the solicitor)', use: 'Pakiet dla solicitora: pytania, Improvement Commitment, kryteria, przykładowy Schedule 1.', in_engine: false },
] as const;

const TYPES = { docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pdf: 'application/pdf' } as const;

export function libraryList() {
  return {
    status: 'TEMPLATES — NOT YET REVIEWED BY A SOLICITOR (law of Scotland, business clients only)',
    items: LIBRARY.map((entry) => ({
      ...entry,
      formats: (['docx', 'pdf'] as const).filter((ext) => existsSync(new URL(`${entry.file}.${ext}`, DIR))).map((ext) => {
        const bytes = readFileSync(new URL(`${entry.file}.${ext}`, DIR));
        return { ext, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex').slice(0, 16), url: `/api/contracts/library/${entry.id}.${ext}` };
      }),
    })),
  };
}

/** Plik z biblioteki po identyfikatorze z listy; null = brak (nigdy ścieżka od użytkownika). */
export function libraryFile(id: string, ext: string): { name: string; type: string; bytes: Buffer } | null {
  const entry = LIBRARY.find((item) => item.id === id);
  if (!entry || (ext !== 'docx' && ext !== 'pdf')) return null;
  const url = new URL(`${entry.file}.${ext}`, DIR);
  if (!existsSync(url)) return null;
  return { name: `${entry.file}.${ext}`, type: TYPES[ext], bytes: readFileSync(url) };
}
