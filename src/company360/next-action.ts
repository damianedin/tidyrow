import type { ContractProgress } from '../contracts/contract-store.js';
import type { ContactClearance, OpportunityState } from './facebook-opportunity.js';
import { classifyTask, type TaskBucket } from './task-semantics.js';

/**
 * NASTĘPNA AKCJA: warstwa prowadząca nad istniejącym pipeline. Wyliczana WYŁĄCZNIE z faktów (lead, audyt, kolejka,
 * propozycja, umowa, onboarding, projekt, prace, re-audyt). Nic nie zapisuje i nie ma własnych stanów: przycisk tylko
 * otwiera właściwą sekcję profilu, a każdy zapis nadal wymaga kliknięcia istniejącego przycisku z potwierdzeniem.
 */

export type NextPriority = 'CRITICAL' | 'ACTION_REQUIRED' | 'WAITING' | 'COMPLETE';
export type NextGroup = 'PILNE' | 'DECYZJE' | 'DO_PRZYGOTOWANIA' | 'OCZEKIWANIE' | 'NIE_KONTAKTOWAC' | 'ZABLOKOWANE';
export type NextSection = 'decision' | 'identity' | 'contact' | 'audit' | 'before_after' | 'communication' | 'contract' | 'automation';
export type NextActor = 'ty' | 'automat' | 'klient' | 'prawnik' | 'brak';

export interface NextAction {
  code: string;
  stage: string;
  action: string;
  why: string;
  effect: string;
  priority: NextPriority;
  /** EMAIL PRIMARY: okazja bez strony z e-mailem. Ustawia agregat (jedna decyzja dla UI i wysyłki). */
  channel?: 'EMAIL_PRIMARY' | 'NOT_EMAIL';
  group: NextGroup | null;
  /** Czy to prawdziwe zadanie Oskara (TASK) czy stan monitorowany / zablokowany / wycofany (patrz task-semantics.ts). */
  task: TaskBucket;
  actor: NextActor;
  /** Główny przycisk: wyłącznie nawigacja do sekcji (bez zapisu). null = brak działania po Twojej stronie. */
  button: { label: string; section: NextSection } | null;
  blocked: string | null;
  /** Czy czynność w sekcji wymaga sesji administratora (zapis). */
  requires_admin: boolean;
  at: string | null;
}

export interface NextActionInput {
  now: string;
  conflicts: string[];
  /** Lead niezatwierdzony, ale wszystkie kontrole dowodów przechodzą: automat prowadzi go sam (bramką jest wiadomość). */
  auto_eligible?: boolean;
  /** Firma bez strony i e-maila znana z Facebooka (bez leada): okazja i stan wiadomości. Nic nie wysyła. */
  fb_opportunity?: { state: OpportunityState; reason: string; clearance: ContactClearance; clearance_reason: string | null; message_ready: boolean; sent_at: string | null } | null;
  /** Decyzja człowieka o kontakcie: nie kontaktuj albo odłóż. */
  hold?: 'DO_NOT_CONTACT' | 'DEFERRED' | null;
  own_company: boolean;
  lead: { status: string; score: number | null; decided_at: string | null; assessed_at: string | null } | null;
  website: boolean;
  /** Lead bez strony (ścieżka „nowa strona”). */
  build_track: boolean;
  in_tidyrow: boolean;
  audit: { status: string; score: number | null; grade: string | null; date: string } | null;
  queue: { state: string; stage: string; attempts: number; last_error: string | null } | null;
  post_audit: string | null;
  offer_ready: boolean;
  package: string | null;
  price_from: number | null;
  /** Szkic propozycji (proposal / website_build) – status z message_drafts; brak wiersza = gotowy do przeglądu. */
  proposal_status: string | null;
  /** Wynik Communication Review szkicu oferty (liczony z tekstu, który trafiłby do klienta); null = nie liczono. */
  proposal_review?: 'PASS' | 'NEEDS_REVISION' | null;
  /** Co człowiek wysłał i o co klient poprosił. */
  funnel?: { first_sent: string | null; audit_requested: string | null; audit_sent: string | null; proposal_requested: string | null } | null;
  /** Status pierwszej wiadomości i emaila z audytem (proposal_status dotyczy propozycji). */
  first_status?: string | null;
  /** Okno przeglądu pierwszej wiadomości: MESSAGE_READY tylko przy READY_FOR_QUEUE, tak jak w kolejce wysyłki. */
  first_window?: string | null;
  audit_status?: string | null;
  report_status: string | null;
  /** Ścieżka „Facebook ręcznie” (bez e-maila albo po zwrocie poczty); null = e-mail. */
  facebook?: { sent_at: string | null; consent_blocked?: boolean } | null;
  work: { completed_at: string; last_scored: string | null } | null;
  own_comparison: { before: number | null; before_grade: string | null; after: number | null; after_grade: string | null; blocked: string | null } | null;
  contract: ContractProgress | null;
  /** Strona WWW podana ręcznie w Company 360: ręczny adres ≠ zweryfikowany (osobny krok człowieka). */
  manual_website?: 'MANUAL_UNVERIFIED' | 'VERIFIED_MANUAL' | null;
  /** Opis konfliktu dowodów strony (tylko prawdziwy konflikt, nie zwykła niepewność). */
  website_conflict?: string | null;
  /** Zapisany adres WWW jest błędny: najpierw poprawka człowieka (bez zgadywania). */
  website_invalid?: boolean;
  manual_website_at?: string | null;
  /** Contact Readiness (wyliczone z danych): bez potwierdzonego kanału nie ma READY FOR CONTACT. null = nie liczono. */
  /** email_verified: dowód VERIFIED dla dokładnie tego adresu, na który idzie wiadomość. send_block: polityka wysyłki nie przepuszcza (odbiorca, wcześniejszy kontakt). */
  contact?: { readiness: 'CONTACT_READY' | 'CONTACT_PARTIAL' | 'CONTACT_NEEDS_VERIFICATION' | 'CONTACT_NOT_FOUND'; reason: string; identity_blocked?: string | null; manual_pending?: boolean; checking?: boolean;
    email_verified?: boolean; send_block?: { result: string; reason: string } | null } | null;
}

/** Ile czasu po zatwierdzeniu uznajemy przekazanie za „utknięte” (automat działa co 15 min). */
const HANDOFF_STUCK_MS = 60 * 60 * 1000;
const AUDIT_PROBLEM = new Set(['unreachable', 'blocked_robots', 'unsafe', 'error']);
const AUDIT_STATUS_PL: Record<string, string> = { ok: 'kompletny', partial: 'częściowy (bez PageSpeed)', blocked_robots: 'zablokowany przez robots.txt', unsafe: 'adres zablokowany', unreachable: 'strona niedostępna', error: 'błąd' };
const NO_SEND = 'Nic nie zostanie wysłane (outreach STOP, auto_send=false).';
const money = (value: number | null) => (value === null ? '' : `£${value.toLocaleString('en-GB')}`);
const score = (value: number | null, grade: string | null) => (value === null ? '–' : `${value}/100${grade ? ` (${grade})` : ''}`);

type Draft = Omit<NextAction, 'requires_admin' | 'at' | 'blocked' | 'group' | 'effect' | 'task'> & Partial<Pick<NextAction, 'requires_admin' | 'at' | 'blocked' | 'group' | 'effect' | 'task'>>;

function make(draft: Draft): NextAction {
  const provisional = draft.group !== undefined ? draft.group
    : draft.priority === 'CRITICAL' ? 'PILNE' : draft.priority === 'WAITING' ? 'OCZEKIWANIE' : draft.priority === 'ACTION_REQUIRED' ? 'DECYZJE' : null;
  const base = { effect: '', blocked: null, requires_admin: false, at: null, ...draft, group: provisional };
  // Klasyfikacja bez faktów o firmie; agregat powtarza ją z LINKARO hold i historią kontaktu.
  const { task, group } = classifyTask(base, { suppressed: false, contacted_before: false });
  return { ...base, task, group };
}

const waitAutomat = (code: string, stage: string, action: string, why: string, at: string | null): NextAction =>
  make({ code, stage, action, why, effect: 'Brak działania po Twojej stronie. Automat sprawdzi tę firmę w następnym cyklu.', priority: 'WAITING', actor: 'automat', button: null, at });

/** Etapy umowy → onboardingu → projektu (gdy firma ma już zapis umowy). */
function contractAction(c: ContractProgress): NextAction {
  const at = c.last_at;
  const open = (label: string) => ({ label, section: 'contract' as const });
  if (c.pending_changes) {
    return make({ code: 'CHANGE_DECISION', stage: 'Zmiana zakresu', action: 'ZDECYDUJ O ZMIANIE ZAKRESU', why: `${c.pending_changes} wniosek o zmianę czeka na decyzję (wpływ na cenę i czas jest wyliczony).`,
      effect: 'Zatwierdzenie (z potwierdzeniem klienta na piśmie) tworzy nową wersję SOW; poprzednia zostaje bez zmian.', priority: 'ACTION_REQUIRED', actor: 'ty', button: open('OTWÓRZ ZMIANĘ ZAKRESU'), requires_admin: true, at });
  }
  switch (c.state) {
    case 'CONTRACT_REJECTED':
      return make({ code: 'CONTRACT_REJECTED', stage: 'Umowa odrzucona', action: 'BRAK WYMAGANEJ AKCJI', why: 'Umowa została odrzucona. Historia pozostaje zapisana.', priority: 'COMPLETE', actor: 'brak', button: open('OTWÓRZ UMOWĘ'), at });
    case 'CLIENT_INTERESTED':
      return make({ code: 'AGREE_SCOPE', stage: 'Klient zainteresowany', action: 'UZGODNIJ ZAKRES PRAC', why: 'Brak zakresu zaakceptowanego przez klienta. Umowa może zawierać tylko to, co klient zaakceptował.',
        effect: 'Zapis zamrozi zakres jako Scope Baseline (SOW v1). Nic nie zostanie wysłane.', priority: 'ACTION_REQUIRED', actor: 'ty', button: open('UZGODNIJ ZAKRES'), requires_admin: true, at });
    case 'AGREED_SCOPE':
      return make({ code: 'PREPARE_DRAFT', stage: 'Zakres uzgodniony', action: 'PRZYGOTUJ SZKIC UMOWY I SOW', why: `Zakres zamrożony (SOW v${c.sow_version}); brak szkicu umowy.`,
        effect: 'Powstanie szkic umowy (EN) do przeglądu. Nic nie zostanie wysłane ani podpisane.', priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: open('PRZYGOTUJ SZKIC'), requires_admin: true, at });
    case 'CONTRACT_DRAFT':
    case 'HUMAN_LEGAL_REVIEW':
      if (c.draft_matches_latest === false) {
        return make({ code: 'REDRAFT', stage: 'Szkic umowy nieaktualny', action: 'PRZYGOTUJ SZKIC PONOWNIE', why: 'SOW albo szablon zmieniły się od szkicu.', priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: open('PRZYGOTUJ SZKIC'), requires_admin: true, at });
      }
      if (c.individual_review_missing) {
        return make({ code: 'INDIVIDUAL_REVIEW', stage: 'Umowa niestandardowa', priority: 'ACTION_REQUIRED', actor: 'ty', action: 'LEGAL REVIEW TEJ UMOWY',
          why: 'Umowa odbiega od standardu, więc wymaga osobnej opinii solicitora.', effect: 'Po zapisaniu opinii wróci do Twojego przeglądu. Nic nie jest wysyłane automatycznie.',
          button: open('OTWÓRZ UMOWĘ'), blocked: 'NON_STANDARD: brak opinii dla tej umowy', requires_admin: true, at });
      }
      if (!c.template_active) {
        return make({ code: 'TEMPLATE_REVIEW', stage: 'Umowa przygotowana', priority: 'WAITING', actor: 'prawnik', action: 'CZEKA NA ZATWIERDZENIE WZORU',
          why: 'Bazowy wzór oczekuje na jednorazowy przegląd prawny. Poszczególne umowy standardowe nie idą do solicitora.',
          effect: 'Po zatwierdzeniu wzoru ta umowa trafi do Twojego przeglądu.', button: open('OTWÓRZ UMOWĘ'), blocked: 'Wzór umowy: DRAFT', at });
      }
      return make({ code: 'REVIEW_DRAFT', stage: 'UMOWA GOTOWA DO TWOJEGO PRZEGLĄDU', action: 'PRZEJRZYJ UMOWĘ', why: 'Sprawdź klienta, zakres, cenę, rezultaty i termin.',
        effect: 'Zatwierdzenie oznacza, że umowa może trafić do klienta. Wysyłasz ją sam.', priority: 'ACTION_REQUIRED', actor: 'ty', button: open('PRZEJRZYJ UMOWĘ'), requires_admin: true, at });
    case 'CONTRACT_APPROVED_FOR_CLIENT':
      return make({ code: 'WAIT_CLIENT_ACCEPT', stage: 'Umowa u klienta', action: 'CZEKAJ NA AKCEPTACJĘ UMOWY', why: 'Umowa zatwierdzona dla klienta; czekamy na jego akceptację lub podpis.',
        effect: 'Gdy klient zaakceptuje: zapisz to w sekcji Umowa (z potwierdzeniem).', priority: 'WAITING', actor: 'klient', button: open('OTWÓRZ UMOWĘ'), at });
    default:
      break;
  }
  if (c.state !== 'CLIENT_ACCEPTED') return make({ code: 'CONTRACT', stage: 'Umowa', action: 'OTWÓRZ UMOWĘ', why: 'Stan umowy wymaga sprawdzenia.', priority: 'ACTION_REQUIRED', actor: 'ty', button: open('OTWÓRZ UMOWĘ'), at });

  // CLIENT_ACCEPTED → onboarding → projekt
  if (!c.work_started_at) {
    if (c.onboarding === 'DEPOSIT_DUE') {
      return make({ code: 'WAIT_DEPOSIT', stage: 'DEPOSIT_DUE · umowa zaakceptowana', action: 'CZEKAJ NA DEPOZYT', why: 'Wystaw fakturę na zaliczkę 30% (system jej nie wysyła). Bez zaliczki prace nie startują.',
        effect: 'Gdy pieniądze wpłyną: zapisz zaliczkę w sekcji Umowa.', priority: 'WAITING', actor: 'klient', button: open('ZAPISZ ZALICZKĘ'), requires_admin: true, at });
    }
    const accessItems = ['website', 'hosting', 'repository', 'dns', 'analytics'] as const;
    if (c.onboarding === 'ACCESS_REQUIRED') {
      const any = accessItems.some((item) => c.access[item]);
      const waitingOnly = accessItems.every((item) => ['granted', 'confirmed', 'not_required', 'requested'].includes(c.access[item] ?? ''));
      if (!any) {
        return make({ code: 'REQUEST_ACCESS', stage: 'Umowa zaakceptowana', action: 'POPROŚ O DOSTĘP DO STRONY', why: 'Brak ustaleń dostępu. Szkic prośby (EN) jest gotowy w sekcji Umowa: osobne konto, nigdy główne hasło.',
          effect: 'Szkic nie zostanie wysłany automatycznie. Po wysłaniu go ręcznie oznacz pozycje jako „requested”.', priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: open('OTWÓRZ DOSTĘP'), requires_admin: true, at });
      }
      if (waitingOnly) {
        return make({ code: 'WAIT_ACCESS', stage: 'Dostęp', action: 'CZEKAJ NA DOSTĘP OD KLIENTA', why: 'Prośba o dostęp wysłana; brak jeszcze części dostępów.', effect: 'Gdy klient przyzna dostęp: oznacz pozycję jako „granted”.',
          priority: 'WAITING', actor: 'klient', button: open('OTWÓRZ DOSTĘP'), blocked: 'Brak client access', at });
      }
      return make({ code: 'COMPLETE_ACCESS', stage: 'Dostęp częściowy', action: 'UZUPEŁNIJ BRAKUJĄCY DOSTĘP', why: c.onboarding_missing.filter((label) => label.startsWith('Dostęp')).join('; '),
        priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: open('OTWÓRZ DOSTĘP'), requires_admin: true, blocked: 'Brak client access', at });
    }
    if (c.onboarding === 'ACCESS_READY') {
      return make({ code: 'CONFIRM_BACKUP', stage: 'Dostęp gotowy', action: 'POTWIERDŹ BACKUP / PUNKT POWROTU', why: 'Przed jakąkolwiek zmianą musi istnieć punkt powrotu strony.',
        priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: open('OTWÓRZ BACKUP'), requires_admin: true, blocked: 'Brak backupu', at });
    }
    if (c.onboarding === 'BACKUP_READY') {
      if (c.method_reason) {
        return make({ code: 'BASELINE_AUDIT', stage: 'Backup gotowy', action: 'URUCHOM AUDYT BAZOWY', why: c.method_reason,
          effect: 'Audyt obecną metodą stanie się BEFORE dla raportu poprawy. Historia audytów zostaje bez zmian.', priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ AUDYT', section: 'audit' }, requires_admin: true, at });
      }
      return make({ code: 'CONFIRM_SCOPE', stage: 'Backup gotowy', action: 'POTWIERDŹ ZAKRES PRZED STARTEM', why: `Potwierdź, że prace obejmują dokładnie SOW v${c.sow_version}.`,
        priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: open('OTWÓRZ ZAKRES'), requires_admin: true, at });
    }
    if (c.onboarding === 'PROJECT_READY') {
      return make({ code: 'START_WORK', stage: 'Projekt gotowy', action: 'ROZPOCZNIJ PRACE', why: 'Dostęp, backup, zakres i audyt bazowy są potwierdzone.',
        effect: 'Zapis startu prac. Od tej chwili można zgłosić prace wykonane.', priority: 'ACTION_REQUIRED', actor: 'ty', button: open('ROZPOCZNIJ PRACE'), requires_admin: true, at });
    }
  }
  switch (c.project) {
    case 'WORK_IN_PROGRESS':
      return make({ code: 'WORK', stage: 'Prace w toku', action: 'KONTYNUUJ ZAAKCEPTOWANY ZAKRES', why: `Zakres: SOW v${c.sow_version}. Po zakończeniu oznacz prace jako wykonane (z listą zmian).`,
        effect: 'Oznaczenie prac umożliwi re-audyt tą samą metodą.', priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OZNACZ PRACE JAKO WYKONANE', section: 'before_after' }, requires_admin: true, at });
    case 'WORK_COMPLETED':
      if (c.new_website) {
        return make({ code: 'POST_BUILD_AUDIT', stage: 'NEW WEBSITE DELIVERED', action: 'ZAPISZ ADRES STRONY I URUCHOM AUDYT PO BUDOWIE', why: 'Nowa strona oddana. Nie ma audytu „przed”, więc wykonujemy pierwszy audyt po budowie.',
          priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ AUDYT', section: 'audit' }, requires_admin: true, at });
      }
      return make({ code: 'RUN_REAUDIT', stage: 'Prace wykonane', action: 'URUCHOM RE-AUDYT', why: 'Prace zgłoszone; brak audytu po pracach.', effect: 'Re-audyt tą samą metodą; wynik trafi do Before/After. Nic nie zostanie wysłane.',
        priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ AUDYT', section: 'audit' }, requires_admin: true, at });
    case 'RE_AUDIT':
      if (c.reaudit_pending) return waitAutomat('WAIT_REAUDIT', 'Re-audyt', 'CZEKAJ NA RE-AUDYT', 'Re-audyt jest w kolejce lub w toku.', at);
      return make({ code: 'REAUDIT_PROBLEM', stage: 'Re-audyt', action: 'SPRAWDŹ PROBLEM RE-AUDYTU', why: c.after_blocked ?? 'Re-audyt nie daje porównania.', priority: 'CRITICAL', actor: 'ty', button: { label: 'OTWÓRZ BEFORE/AFTER', section: 'before_after' }, at });
    case 'BEFORE_AFTER':
      return make({ code: 'REVIEW_REPORT', stage: 'Before/After gotowe', action: 'PRZEJRZYJ RAPORT POPRAWY',
        why: c.comparison ? `Re-audyt ukończony; wynik ${score(c.comparison.before, c.comparison.before_grade)} → ${score(c.comparison.after, c.comparison.after_grade)}.` : 'Re-audyt ukończony.',
        effect: `Zatwierdzenie raportu dotyczy tylko treści. ${NO_SEND}`, priority: 'ACTION_REQUIRED', actor: 'ty', button: { label: 'OTWÓRZ BEFORE/AFTER', section: 'before_after' }, requires_admin: true, at });
    case 'CLIENT_IMPROVEMENT_REPORT_READY':
      if (!c.final_paid_at) {
        return make({ code: 'FINAL_PAYMENT', stage: 'FINAL_PAYMENT_DUE', action: 'CZEKAJ NA PŁATNOŚĆ KOŃCOWĄ', why: c.new_website ? 'Audyt po budowie gotowy. Do zapłaty pozostałe 70%.' : 'Raport przed/po zatwierdzony. Do zapłaty pozostałe 70%.',
          effect: 'Gdy pieniądze wpłyną: zapisz płatność końcową. Przekazanie zgodnie z umową.', priority: 'WAITING', actor: 'klient', button: open('ZAPISZ PŁATNOŚĆ'), requires_admin: true, at });
      }
      return make({ code: 'DONE', stage: 'PROJECT_CLOSED', action: 'BRAK WYMAGANEJ AKCJI', why: 'Raport poprawy zatwierdzony. Przekazanie klientowi to Twoja ręczna decyzja.', priority: 'COMPLETE', actor: 'brak', button: { label: 'OTWÓRZ BEFORE/AFTER', section: 'before_after' }, at });
    default:
      return make({ code: 'CONTRACT', stage: 'Projekt', action: 'OTWÓRZ UMOWĘ I PROJEKT', why: c.onboarding_missing.join('; ') || 'Sprawdź stan projektu.', priority: 'ACTION_REQUIRED', actor: 'ty', button: open('OTWÓRZ UMOWĘ'), at });
  }
}

export function nextAction(input: NextActionInput): NextAction {
  const auditAt = input.audit?.date ?? null;
  // 1. Konflikt tożsamości blokuje wszystko inne.
  if (input.conflicts.length) {
    return make({ code: 'IDENTITY', stage: 'Tożsamość niepewna', action: 'SPRAWDŹ TOŻSAMOŚĆ', why: input.conflicts.join(' · '),
      effect: 'Rozstrzygnięcie konfliktu to zmiana danych w LINKARO (ręcznie). Do tego czasu kolejne kroki są wstrzymane.', priority: 'CRITICAL', actor: 'ty', button: { label: 'OTWÓRZ TOŻSAMOŚĆ', section: 'identity' }, blocked: 'Identity conflict', at: input.lead?.assessed_at ?? auditAt });
  }
  if (input.contract) return contractAction(input.contract);

  // Własna firma (Tidyrow): bez leada i oferty; tylko eksperyment przed/po.
  if (input.own_company || (!input.lead && input.work)) {
    if (input.work) {
      const reaudited = Boolean(input.work.last_scored && input.work.last_scored > input.work.completed_at);
      if (!reaudited) {
        if (input.queue && ['queued', 'leased'].includes(input.queue.state)) return waitAutomat('WAIT_REAUDIT', 'Re-audyt', 'CZEKAJ NA RE-AUDYT', 'Re-audyt jest w kolejce lub w toku.', input.work.completed_at);
        return make({ code: 'RUN_REAUDIT', stage: 'Prace wykonane', action: 'URUCHOM RE-AUDYT', why: 'Prace zgłoszone; brak audytu po pracach.', effect: 'Re-audyt tą samą metodą; wynik trafi do Before/After.',
          priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ AUDYT', section: 'audit' }, requires_admin: true, at: input.work.completed_at });
      }
      const cmp = input.own_comparison;
      if (cmp?.blocked) return make({ code: 'REAUDIT_PROBLEM', stage: 'Re-audyt', action: 'SPRAWDŹ PROBLEM RE-AUDYTU', why: cmp.blocked, priority: 'CRITICAL', actor: 'ty', button: { label: 'OTWÓRZ BEFORE/AFTER', section: 'before_after' }, at: input.work.last_scored });
      if (input.report_status === 'APPROVED') return make({ code: 'DONE', stage: 'Raport poprawy zatwierdzony', action: 'BRAK WYMAGANEJ AKCJI', why: 'Before/After przejrzane i zatwierdzone.', priority: 'COMPLETE', actor: 'brak', button: { label: 'OTWÓRZ BEFORE/AFTER', section: 'before_after' }, at: input.work.last_scored });
      return make({ code: 'REVIEW_REPORT', stage: 'Before/After gotowe', action: 'PRZEJRZYJ RAPORT BEFORE/AFTER',
        why: `Re-audyt został ukończony; wynik ${cmp ? `${score(cmp.before, cmp.before_grade)} → ${score(cmp.after, cmp.after_grade)}` : 'dostępny'}.`,
        effect: `Przeglądasz porównanie tą samą metodą. ${NO_SEND}`, priority: 'ACTION_REQUIRED', actor: 'ty', button: { label: 'OTWÓRZ BEFORE/AFTER', section: 'before_after' }, requires_admin: true, at: input.work.last_scored });
    }
    return make({ code: 'OWN_COMPANY', stage: 'Własna firma', action: 'BRAK WYMAGANEJ AKCJI', why: 'Tidyrow Systems: audyt bez oceny sprzedażowej.', priority: 'COMPLETE', actor: 'brak', button: null, at: auditAt });
  }

  if (input.hold === 'DO_NOT_CONTACT') return make({ code: 'DO_NOT_CONTACT', stage: 'Nie kontaktować', action: 'BRAK WYMAGANEJ AKCJI', why: 'Zdecydowałeś, żeby nie kontaktować tej firmy.', priority: 'COMPLETE', actor: 'brak', button: null });
  if (input.hold === 'DEFERRED') return make({ code: 'DEFERRED', stage: 'Odłożone', action: 'BRAK WYMAGANEJ AKCJI', why: 'Odłożone przez Ciebie; wróci do przeglądu po 7 dniach.', priority: 'WAITING', actor: 'brak', button: null });
  // Analiza nie wymaga zgody: przy wystarczających dowodach lead idzie dalej jak zatwierdzony.
  const lead = input.lead && input.lead.status === 'pending' && input.auto_eligible ? { ...input.lead, status: 'approved' } : input.lead;
  // 2. Wyjątek: lead ze słabymi dowodami.
  if (input.website_invalid && lead?.status !== 'rejected') {
    return make({ code: 'FIX_WEBSITE', stage: 'Błędny adres WWW (INVALID URL)', action: 'POPRAW ADRES WWW',
      why: 'Zapisany adres strony nie jest poprawnym adresem. System go nie zgaduje i nie poprawia sam.',
      effect: `Po zapisie nowy adres wymaga weryfikacji (osobny krok). ${NO_SEND}`,
      priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ DANE FIRMY', section: 'identity' }, requires_admin: true });
  }
  // Prawdziwy konflikt dowodów strony (np. numer spółki z własnej strony należy do innej firmy): decyzja człowieka.
  // Normalna weryfikacja (VERIFIED / PROBABLE / sprawdzanie) nigdy tu nie trafia do „Moje zadania”.
  if (input.website_conflict && lead?.status !== 'rejected') {
    return make({ code: 'WEBSITE_VERIFICATION_EXCEPTION', stage: 'Strona WWW: sprzeczne dowody', action: 'ROZSTRZYGNIJ KONFLIKT STRONY',
      why: `System nie może sam rozstrzygnąć: ${input.website_conflict}.`,
      effect: `Do czasu decyzji nic nie jest wysyłane. ${NO_SEND}`,
      priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ DANE FIRMY', section: 'identity' }, requires_admin: true, at: input.manual_website_at ?? null });
  }
  // Firma bez strony i e-maila, znana z Facebooka: to okazja, nie OUT_OF_PIPELINE. Compliance decyduje o gotowości do kontaktu.
  const fb = input.fb_opportunity;
  if (fb && !lead && fb.state === 'NEEDS_OSKAR') {
    return make({ code: 'NEEDS_OSKAR', stage: 'Profil Facebook · decyzja potrzebna', action: 'ROZSTRZYGNIJ TOŻSAMOŚĆ', why: fb.reason,
      effect: NO_SEND, priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ DANE FIRMY', section: 'identity' }, requires_admin: true, at: null });
  }
  if (fb && !lead && fb.state === 'NEEDS_IDENTITY_EVIDENCE') {
    return make({ code: 'NEEDS_IDENTITY_EVIDENCE', stage: 'NEW WEBSITE OPPORTUNITY · brak dowodu tożsamości', action: 'ZWERYFIKUJ PROFIL FACEBOOK', why: fb.reason,
      effect: `Wiadomość może być przygotowana, ale nie jest gotowa do kontaktu, dopóki tożsamość nie jest udokumentowana. ${NO_SEND}`, priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ DANE FIRMY', section: 'identity' }, requires_admin: true, at: null });
  }
  if (fb && !lead && fb.state === 'NEW_WEBSITE_OPPORTUNITY') {
    if (fb.sent_at) return make({ code: 'WAIT_FACEBOOK_RESPONSE', stage: 'NEW WEBSITE OPPORTUNITY · wysłane ręcznie', action: 'MANUAL RESPONSE CHECK — SPRAWDŹ MESSENGER', why: 'Wysłane ręcznie na Facebooku. System nie widzi odpowiedzi.',
      effect: 'Gdy klient odpowie, zapisz to w karcie firmy.', priority: 'WAITING', group: 'OCZEKIWANIE', actor: 'klient', button: { label: 'OTWÓRZ KOMUNIKACJĘ', section: 'communication' }, at: fb.sent_at });
    if (fb.clearance === 'CLEARED' && fb.message_ready) return make({ code: 'FACEBOOK_READY', stage: 'NEW WEBSITE OPPORTUNITY · FACEBOOK MESSAGE READY', action: 'WYŚLIJ RĘCZNIE NA FACEBOOKU',
      why: 'Wiadomość przygotowana i sprawdzona. System niczego nie wysyła przez Facebooka.', effect: 'Skopiuj, wyślij w Messengerze i oznacz jako wysłane.', priority: 'ACTION_REQUIRED', actor: 'ty', button: { label: 'OTWÓRZ WIADOMOŚĆ', section: 'communication' }, requires_admin: true, at: null });
    const stage = fb.clearance === 'CLEARED' ? 'NEW WEBSITE OPPORTUNITY · WIADOMOŚĆ NIEGOTOWA' : 'NEW WEBSITE OPPORTUNITY · WIADOMOŚĆ PRZYGOTOWANA · NIEGOTOWA DO KONTAKTU';
    return make({ code: 'NEW_WEBSITE_OPPORTUNITY', stage, action: 'PODGLĄD — KONTAKT NIEGOTOWY', why: fb.clearance_reason ?? 'Wiadomość nie przeszła kontroli (Communication Review).',
      effect: NO_SEND, priority: 'WAITING', group: 'OCZEKIWANIE', actor: 'brak', button: { label: 'OTWÓRZ KOMUNIKACJĘ', section: 'communication' }, at: null });
  }
  // Nowa strona bez żadnej drogi kontaktu to nie jest aktywna szansa sprzedaży: nie zadajemy pracy.
  if (lead && lead.status !== 'rejected' && input.build_track && !input.website && input.contact?.readiness === 'CONTACT_NOT_FOUND') {
    return make({ code: 'NO_ACTIONABLE_CONTACT', stage: 'Nieaktywna · brak kontaktu', action: 'BRAK WYMAGANEJ AKCJI', why: 'Brak strony, e-maila, Facebooka, telefonu i formularza.', effect: `Gdy pojawi się kontakt, firma wróci do procesu. ${NO_SEND}`, priority: 'COMPLETE', actor: 'brak', button: { label: 'OTWÓRZ DANE KONTAKTOWE', section: 'contact' }, requires_admin: true, at: lead.assessed_at });
  }
  // Firma w procesie bez żadnego kanału kontaktu: najpierw dane kontaktowe (firma zostaje w Company 360, nic nie jest odrzucane).
  if (lead && lead.status !== 'rejected' && input.contact?.readiness === 'CONTACT_NOT_FOUND') {
    return make({ code: 'FIND_CONTACT', stage: 'Brak kanału kontaktu', action: 'ZNAJDŹ DANE KONTAKTOWE',
      why: 'Brak potwierdzonego kanału kontaktu: nie mamy e-maila, telefonu, Facebooka ani formularza tej firmy.',
      effect: input.contact.identity_blocked
        ? `Najpierw tożsamość: ${input.contact.identity_blocked} Company 360 nie tworzy drugiej kopii danych kontaktowych. ${NO_SEND}`
        : `Dopisz znaleziony e-mail, telefon, stronę lub Facebook (Dane firmy → Edytuj dane): zapis trafia do LINKARO. Contact Readiness i następna akcja przeliczą się same. ${NO_SEND}`,
      priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ DANE KONTAKTOWE', section: 'contact' },
      blocked: input.contact.identity_blocked ? 'NEEDS IDENTITY REVIEW: brak rekordu firmy w LINKARO' : 'READY FOR CONTACT: brak kanału kontaktu', requires_admin: true, at: lead.assessed_at });
  }
  // Kontakt wpisany ręcznie, ale bez źródła/dowodu: do potwierdzenia (zanim stanie się kanałem kontaktu).
  if (lead && lead.status !== 'rejected' && input.contact?.readiness === 'CONTACT_NEEDS_VERIFICATION' && input.contact.manual_pending) {
    return make({ code: 'CONFIRM_CONTACT', stage: 'Kontakt do potwierdzenia', action: 'POTWIERDŹ DANE KONTAKTOWE',
      why: 'Wpisany kontakt nie ma jeszcze źródła ani dowodu, więc nie liczy się jako potwierdzony kanał.',
      effect: `Przy kontakcie kliknij „Potwierdź źródło” (np. official Facebook page, Google Business listing). Jeden potwierdzony kanał, także sam telefon, wystarczy. ${NO_SEND}`,
      priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ DANE KONTAKTOWE', section: 'contact' },
      blocked: 'READY FOR CONTACT: kontakt niepotwierdzony', requires_admin: true, at: lead.assessed_at });
  }
  if (lead?.status === 'pending') {
    return make({ code: 'REVIEW_LEAD', stage: 'NEEDS HUMAN · słabe dowody', action: 'PRZEJRZYJ WYJĄTEK',
      why: `Lead score ${lead.score ?? '–'}${input.audit ? `, audyt ${score(input.audit.score, input.audit.grade)}` : ''}${input.build_track ? ', brak strony WWW' : ''}; oczekuje na Twoją decyzję.`,
      effect: input.build_track ? `Po zatwierdzeniu powstanie szkic propozycji nowej strony do przeglądu. ${NO_SEND}`
        : 'Po zatwierdzeniu leada automat w ciągu maksymalnie około 15 minut przekaże firmę do Tidyrow. Nie zostanie wysłana żadna wiadomość.',
      priority: 'ACTION_REQUIRED', actor: 'ty', button: { label: 'OTWÓRZ DECYZJĘ', section: 'decision' }, requires_admin: true, at: lead.assessed_at });
  }
  if (lead?.status === 'rejected') return make({ code: 'REJECTED', stage: 'Lead odrzucony', action: 'BRAK WYMAGANEJ AKCJI', why: 'Lead odrzucony. Decyzje są ostateczne.', priority: 'COMPLETE', actor: 'brak', button: null, at: lead.decided_at });
  if (lead?.status !== 'approved') {
    // Bez oceny leada firma jest poza procesem sprzedaży: nic do zrobienia (bez zalewania kolejki).
    // Firma spoza procesu bez kontaktu: karta mówi, co zrobić, ale nie trafia do kolejki zadań.
    if (input.contact?.readiness === 'CONTACT_NOT_FOUND') {
      return make({ code: 'OUT_OF_PIPELINE', stage: 'Poza procesem · brak kontaktu', action: 'ZNAJDŹ DANE KONTAKTOWE', why: 'Nie mamy e-maila, telefonu, Facebooka ani formularza tej firmy.', effect: `Gdy znajdziesz dane, dopisz je (Dane firmy → Edytuj dane). Wystarczy jeden potwierdzony kanał, np. sam telefon. ${NO_SEND}`, priority: 'COMPLETE', actor: 'brak', button: { label: 'OTWÓRZ DANE KONTAKTOWE', section: 'contact' }, requires_admin: true, at: auditAt });
    }
    return make({ code: 'OUT_OF_PIPELINE', stage: 'Poza procesem', action: 'BRAK WYMAGANEJ AKCJI', why: 'Brak oceny leada (Lead Intelligence). Oferta wymaga leada zatwierdzonego przez człowieka.', priority: 'COMPLETE', actor: 'brak', button: null, at: auditAt });
  }

  // Lead zatwierdzony. Wartość najpierw: pierwszy kontakt → audyt na prośbę → propozycja z ceną na prośbę.
  const funnel = input.funnel ?? { first_sent: null, audit_requested: null, audit_sent: null, proposal_requested: null };
  const stageStatus = funnel.proposal_requested ? input.proposal_status : funnel.audit_requested && !funnel.audit_sent ? input.audit_status ?? null : !funnel.first_sent ? input.first_status ?? null : null;
  const fixProposal = () => make({ code: 'FIX_PROPOSAL', stage: 'Wiadomość wymaga poprawek (Communication Review)', action: 'POPRAW WIADOMOŚĆ',
    why: 'Edytowany tekst ma błąd (fakty, cena, język lub ton).', effect: `Popraw tekst; system nie zmienia Twoich edycji. ${NO_SEND}`,
    priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ KOMUNIKACJĘ', section: 'communication' }, requires_admin: true, at: lead.decided_at });
  // Bez potwierdzonego kanału kontaktu nic nie idzie dalej.
  // Gdy system dopiero sprawdza kontakt, to nie jest zadanie dla Oskara.
  const contactBlock = (stage: string) => input.contact?.checking ? make({ code: 'CONTACT_CHECKING', stage: `${stage} — sprawdzanie kontaktu`, action: 'BRAK WYMAGANEJ AKCJI', why: input.contact.reason,
    effect: `System sam sprawdzi dane i przeliczy następny krok. ${NO_SEND}`, priority: 'WAITING', group: 'OCZEKIWANIE', actor: 'automat', button: null, at: lead.decided_at }) : make({ code: 'CONTACT_MISSING', stage: `${stage} — brak potwierdzonego kontaktu`,
    action: input.contact?.readiness === 'CONTACT_NEEDS_VERIFICATION' || input.contact?.email_verified === false ? 'ZWERYFIKUJ DANE KONTAKTOWE' : 'ZNAJDŹ DANE KONTAKTOWE', why: input.contact!.reason,
    effect: `Bez potwierdzonego kanału kontaktu wiadomość nie przejdzie dalej. ${NO_SEND}`,
    priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ DANE KONTAKTOWE', section: 'contact' },
    blocked: 'READY FOR CONTACT: brak potwierdzonego kanału kontaktu', requires_admin: true, at: lead.decided_at });
  // Profil na Facebooku Oskar sam otwiera przed wysłaniem, więc wystarcza kontakt prawdopodobny.
  // Wiadomość idzie e-mailem: gotowość innego kanału (np. telefonu) nie wystarcza, gdy adres e-mail nie ma dowodu.
  const contactMissing = !input.facebook && Boolean(input.contact && (input.contact.readiness !== 'CONTACT_READY' || input.contact.email_verified === false));
  const talk = { label: 'OTWÓRZ KOMUNIKACJĘ', section: 'communication' as const };
  /** Polityka nie przepuszcza wysyłki: nie ma stanu „gotowa”. Odbiorca do przeglądu to zadanie człowieka, reszta to stan bez akcji. */
  const sendBlocked = (stage: string, block: { result: string; reason: string }) => block.result === 'UNRESOLVED_RECIPIENT'
    // Nierozstrzygnięty odbiorca: stan wstrzymany (blokada, nie zadanie). Wraca do kolejki dopiero po nowym, potwierdzonym ustaleniu typu.
    ? make({ code: 'UNRESOLVED_RECIPIENT', stage: `${stage} · NIEROZSTRZYGNIĘTE / WSTRZYMANE`, action: 'KONTAKT AUTOMATYCZNY WSTRZYMANY', why: block.reason, effect: NO_SEND,
      priority: 'WAITING', actor: 'automat', blocked: 'Nierozstrzygnięty odbiorca', button: talk, at: lead.decided_at })
    : block.result === 'COMPLIANCE_REVIEW_REQUIRED'
    ? make({ code: 'COMPLIANCE_REVIEW', stage: `${stage} · odbiorca do przeglądu`, action: 'SPRAWDŹ ODBIORCĘ', why: block.reason, effect: NO_SEND,
      priority: 'ACTION_REQUIRED', actor: 'ty', button: talk, requires_admin: true, at: lead.decided_at })
    : make({ code: 'SEND_BLOCKED', stage: `${stage} · wysyłka zablokowana`, action: 'BRAK WYMAGANEJ AKCJI', why: block.reason, effect: NO_SEND,
      priority: 'COMPLETE', actor: 'brak', button: talk, at: lead.decided_at });
  /** Jeden krok sprzedaży dla obu ścieżek (ze stroną i bez). */
  const salesStep = (): NextAction => {
    const waitClient = (code: string, stage: string, action: string, why: string, at: string | null) =>
      make({ code, stage, action, why, effect: 'Gdy klient odpowie, zapisz to jednym kliknięciem w karcie firmy.', priority: 'WAITING', group: 'OCZEKIWANIE', actor: 'klient', button: talk, at });
    const approvedNotSent = (what: string) => contactMissing ? contactBlock(`${what} zatwierdzona`) : input.contact?.send_block ? sendBlocked(`${what} zatwierdzona`, input.contact.send_block) : make({ code: 'PREPARE_CONTACT', stage: `${what}: treść gotowa, niewysłana`, action: 'WIADOMOŚĆ GOTOWA — CZEKA NA WYSŁANIE',
      why: 'Treść zaakceptowana. Niewysłana. To nie jest zgoda na wysłanie.', effect: 'Wyjdzie dopiero, gdy pozwolą wszystkie warunki w Control Center.',
      priority: 'WAITING', group: 'OCZEKIWANIE', actor: 'brak', button: talk, at: lead.decided_at });
    const reviewWindowWait = (stage: string) => waitAutomat('REVIEW_WINDOW', `${stage} · okno przeglądu`, 'SYSTEM CZEKA NA KONIEC OKNA PRZEGLĄDU', 'Wiadomość jest gotowa; wejdzie do kolejki po oknie przeglądu, jeśli nic się nie zmieni.', lead.decided_at);
    const ready = (stage: string) => contactMissing ? contactBlock(stage) : input.contact?.send_block ? sendBlocked(stage, input.contact.send_block) : input.first_window !== 'READY_FOR_QUEUE' ? reviewWindowWait(stage) : make({ code: 'MESSAGE_READY', stage: `${stage} · CONTENT_READY`, action: 'WIADOMOŚĆ GOTOWA — CZEKA NA WYSŁANIE',
      why: 'Treść sprawdził system (Communication Review: PASS). Nie została wysłana.', effect: 'Wyjdzie dopiero, gdy pozwolą wszystkie warunki w Control Center.',
      priority: 'WAITING', group: 'OCZEKIWANIE', actor: 'brak', button: { label: 'OTWÓRZ WIADOMOŚĆ', section: 'communication' }, at: auditAt ?? lead.decided_at });
    const review = (stage: string, action: string, why: string) => {
      if (stageStatus === 'REJECTED') return make({ code: 'PROPOSAL_REJECTED', stage: 'Wiadomość odrzucona', action: 'BRAK WYMAGANEJ AKCJI', why: 'Odrzuciłeś tę wiadomość.', priority: 'COMPLETE', actor: 'brak', button: talk, at: lead.decided_at });
      if (stageStatus === 'OSKAR_REVIEW_REQUESTED') return make({ code: 'REVIEW_MESSAGE', stage: 'WSTRZYMANA · poprosiłeś o weryfikację', action: 'ZWERYFIKUJ WIADOMOŚĆ', why: 'Nie przejdzie dalej, dopóki jej nie zwolnisz.', effect: NO_SEND, priority: 'ACTION_REQUIRED', actor: 'ty', button: { label: 'OTWÓRZ WIADOMOŚĆ', section: 'communication' }, requires_admin: true, at: auditAt ?? lead.decided_at });
      if (stageStatus === 'NEEDS_HUMAN_EXCEPTION' && !contactMissing) return make({ code: 'REVIEW_MESSAGE', stage: 'WYJĄTEK · system nie jest pewny wiadomości', action: 'SYSTEM NIE JEST PEWNY WIADOMOŚCI — ZAJRZYJ', why: 'System nie może sam puścić jej dalej. Powód i możliwe kroki są przy wiadomości.', effect: NO_SEND, priority: 'ACTION_REQUIRED', actor: 'ty', button: { label: 'OTWÓRZ WIADOMOŚĆ', section: 'communication' }, requires_admin: true, at: auditAt ?? lead.decided_at });
      if (input.proposal_review === 'NEEDS_REVISION') return fixProposal();
      if (contactMissing) return contactBlock(stage);
      return make({ code: 'REVIEW_MESSAGE', stage, action, why, effect: decisionEffect, priority: 'ACTION_REQUIRED', actor: 'ty', button: { label: 'PRZEJRZYJ WIADOMOŚĆ', section: 'communication' }, requires_admin: true, at: auditAt ?? lead.decided_at });
    };
    if (input.facebook && !funnel.proposal_requested && !funnel.audit_requested) {
      if (input.facebook.sent_at) return waitClient('WAIT_FACEBOOK_RESPONSE', 'WAITING_FOR_RESPONSE', 'MANUAL RESPONSE CHECK — SPRAWDŹ MESSENGER', 'Wysłane ręcznie na Facebooku. System nie widzi odpowiedzi.', input.facebook.sent_at);
      if (input.facebook.consent_blocked) {
        return make({ code: 'FACEBOOK_CONSENT_REQUIRED', stage: 'Tylko Facebook · bez zgody nie piszemy', action: 'BRAK WYMAGANEJ AKCJI', why: 'PECR: wiadomość na Facebooku to marketing elektroniczny. Bez zgody tylko do spółki potwierdzonej w rejestrze.', effect: `Gdy pojawi się potwierdzenie spółki albo e-mail, firma wróci do procesu. ${NO_SEND}`, priority: 'COMPLETE', actor: 'brak', button: talk, at: auditAt ?? lead.decided_at });
      }
      if (funnel.first_sent || stageStatus === 'CONTENT_READY') {
        return make({ code: 'FACEBOOK_READY', stage: funnel.first_sent ? 'E-mail wrócił · FACEBOOK MESSAGE READY' : 'FACEBOOK MESSAGE READY', action: 'WYŚLIJ RĘCZNIE NA FACEBOOKU',
          why: 'Wiadomość przygotowana i sprawdzona. System niczego nie wysyła przez Facebooka.', effect: 'Skopiuj, wyślij w Messengerze i oznacz jako wysłane.',
          priority: 'ACTION_REQUIRED', actor: 'ty', button: { label: 'OTWÓRZ WIADOMOŚĆ', section: 'communication' }, requires_admin: true, at: auditAt ?? lead.decided_at });
      }
    }
    if (funnel.proposal_requested) {
      return stageStatus === 'APPROVED' ? approvedNotSent('Propozycja')
        // Propozycja z zakresem i ceną: człowiek ma podgląd biznesowy przed wysłaniem.
        : review('PROPOSAL_READY · klient poprosił o propozycję', 'PRZEJRZYJ PROPOSAL', `Teraz klient zobaczy zakres i cenę${input.price_from ? ` (od ${money(input.price_from)})` : ''}.`);
    }
    if (funnel.audit_sent) return waitClient('WAIT_PROPOSAL_INTEREST', 'WAITING_FOR_PROPOSAL_INTEREST', 'CZEKAJ NA DECYZJĘ O PROPOSAL', 'Audyt wysłany. Cena dopiero, gdy klient poprosi o propozycję.', funnel.audit_sent);
    if (funnel.audit_requested) {
      return stageStatus === 'APPROVED' ? approvedNotSent('Wiadomość z audytem')
        : stageStatus === 'CONTENT_READY' ? ready('AUDIT_REQUESTED · email z audytem')
        : review('AUDIT_REQUESTED · klient chce audyt', 'KLIENT CHCE AUDYT — PRZEJRZYJ EMAIL Z AUDYTEM', 'Wyjaśnienie problemów i korzyści, bez ceny.');
    }
    if (funnel.first_sent) return waitClient('WAIT_AUDIT_INTEREST', 'WAITING_FOR_AUDIT_INTEREST', input.website ? 'CZEKAJ NA ODPOWIEDŹ W SPRAWIE AUDYTU' : 'CZEKAJ NA ODPOWIEDŹ', 'Pierwsza wiadomość wysłana.', funnel.first_sent);
    return stageStatus === 'APPROVED' ? approvedNotSent('Pierwsza wiadomość')
      : stageStatus === 'CONTENT_READY' ? ready('FIRST_CONTACT_READY')
      : stageStatus === 'OSKAR_REVIEW_REQUESTED' || stageStatus === 'NEEDS_HUMAN_EXCEPTION' ? review('FIRST_CONTACT', 'PRZEJRZYJ WIADOMOŚĆ', 'Wiadomość wymaga Ciebie.')
      // Nie prosimy o przejrzenie wiadomości, której jeszcze nie ma.
      : input.first_status === null ? waitAutomat('PREPARING_MESSAGE', 'Pierwsza wiadomość w przygotowaniu', 'SYSTEM PRZYGOTOWUJE WIADOMOŚĆ', 'Brakuje jeszcze danych do wiadomości (np. audytu strony).', lead.decided_at)
      : review('FIRST_CONTACT_READY', 'PRZEJRZYJ PIERWSZY EMAIL', input.website ? `Audyt ${score(input.audit?.score ?? null, input.audit?.grade ?? null)} gotowy. Pierwszy email bez ceny.` : 'Firma nie ma strony. Pierwszy email bez ceny.');
  };
  const decisionEffect = `Jedna decyzja: czy ta wiadomość ma trafić do tej firmy. Fakty, język i brak ceny sprawdził Communication Review. ${NO_SEND}`;
  // Lead „bez strony”, a Oskar znalazł i zweryfikował stronę: oferta nowej strony nie pasuje; strona wymaga audytu.
  if (input.build_track && input.manual_website === 'VERIFIED_MANUAL' && !input.audit) {
    return make({ code: 'WEBSITE_FOUND_MANUAL', stage: 'Strona znaleziona i zweryfikowana', action: 'PRZEKAŻ STRONĘ DO AUDYTU',
      why: 'Lead był oceniony jako „bez strony”, ale strona została znaleziona i zweryfikowana ręcznie. Oferta nowej strony nie pasuje.',
      effect: `Audyt strony da właściwą ofertę. ${NO_SEND}`, priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ DANE FIRMY', section: 'identity' },
      blocked: 'Ręczne dane są dziś tylko w Company 360: audyt wymaga dodania strony w LINKARO (osobny krok).', requires_admin: true, at: input.manual_website_at ?? null });
  }
  // 5. Brak strony.
  if (input.build_track) {
    return salesStep();
  } else {
    // 3. Czeka na przekazanie do Tidyrow.
    if (!input.in_tidyrow) {
      const stuck = lead.decided_at ? Date.parse(input.now) - Date.parse(lead.decided_at) > HANDOFF_STUCK_MS : false;
      if (stuck) {
        return make({ code: 'HANDOFF_STUCK', stage: 'Przekazanie opóźnione', action: 'URUCHOM PRZEKAZANIE TERAZ', why: 'Lead zatwierdzony ponad godzinę temu, a firma nadal nie jest w Tidyrow (automat działa co 15 minut).',
          effect: 'Przekazanie doda firmę do kolejki audytów. Nic nie zostanie wysłane.', priority: 'CRITICAL', actor: 'ty', button: { label: 'OTWÓRZ AUTOMAT', section: 'automation' }, requires_admin: true, at: lead.decided_at });
      }
      return waitAutomat('WAIT_HANDOFF', 'Zatwierdzony, czeka na przekazanie', 'CZEKAJ NA PRZEKAZANIE', 'Lead zatwierdzony. Automat przekaże firmę do Tidyrow (co 15 minut).', lead.decided_at);
    }
    const queued = input.queue && ['queued', 'leased'].includes(input.queue.state);
    // 7. Nieudany audyt.
    if (input.queue?.state === 'failed') {
      return make({ code: 'AUDIT_FAILED', stage: 'Audyt nieudany', action: 'SPRAWDŹ PROBLEM AUDYTU', why: `Audyt nieudany po ${input.queue.attempts} próbach${input.queue.last_error ? `: ${input.queue.last_error.slice(0, 120)}` : ''}.`,
        effect: 'Po wyjaśnieniu przyczyny możesz uruchomić audyt ponownie. Historia zostaje zachowana.', priority: 'CRITICAL', actor: 'ty', button: { label: 'OTWÓRZ AUDYT', section: 'audit' }, at: auditAt });
    }
    // 6. Audyt w toku.
    if (queued && (!input.audit || input.post_audit !== 'final')) {
      return waitAutomat('WAIT_AUDIT', 'Audyt w toku', 'CZEKAJ NA ZAKOŃCZENIE AUDYTU', input.queue!.stage === 'pagespeed' ? 'Czeka etap PageSpeed; wynik nie jest jeszcze ostateczny.' : 'Audyt jest w kolejce lub w toku.', auditAt);
    }
    // 4. Brak audytu.
    if (!input.audit) {
      return make({ code: 'RUN_AUDIT', stage: 'W Tidyrow, bez audytu', action: 'URUCHOM AUDYT', why: 'Firma jest w Tidyrow, ale nie ma audytu ani zadania w kolejce.',
        effect: 'Audyt trafi do kolejki (ok. minuty). Nic nie zostanie wysłane.', priority: 'ACTION_REQUIRED', group: 'DO_PRZYGOTOWANIA', actor: 'ty', button: { label: 'OTWÓRZ AUDYT', section: 'audit' }, requires_admin: true, at: lead.decided_at });
    }
    if (AUDIT_PROBLEM.has(input.audit.status) || input.post_audit === 'audit_incomplete') {
      return make({ code: 'AUDIT_PROBLEM', stage: 'Audyt niekompletny', action: 'SPRAWDŹ PROBLEM AUDYTU', why: `Audyt ${AUDIT_STATUS_PL[input.audit.status] ?? input.audit.status}: propozycja wymaga kompletnego audytu.`,
        effect: 'Po wyjaśnieniu przyczyny możesz uruchomić audyt ponownie. Historia zostaje zachowana.', priority: 'CRITICAL', actor: 'ty', button: { label: 'OTWÓRZ AUDYT', section: 'audit' }, blocked: input.audit.status === 'partial' ? 'Audyt częściowy' : null, at: auditAt });
    }
    // 8. Audyt jest, propozycja jeszcze nie.
    if (!input.offer_ready) return waitAutomat('WAIT_PRICING', 'Audyt zakończony', 'CZEKAJ NA AUTOMAT', 'Wycena i szkic propozycji powstaną automatycznie po kompletnym audycie.', auditAt);
    // 9. Sprzedaż.
    return salesStep();
  }
}
