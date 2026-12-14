import type { Company360 } from './aggregate.js';
import type { MessagesView } from './message-store.js';
import { brandOf, type MessageKind } from './messages.js';

/**
 * Dwie półki. TASK: Oskar naprawdę musi coś zrobić. READY: treść sprawdził system, nic nie trzeba robić (informacja).
 * Zadaniem są: wyjątek, „Do weryfikacji”, propozycja z ceną (decyzja biznesowa), ręczna wysyłka na Facebooku i nieudany review.
 */
// Widoczne są tylko wiadomości dozwolone na danym etapie, więc kolejność wybiera właściwą.
const ORDER: readonly MessageKind[] = ['proposal', 'audit_report', 'website_build', 'website_review'];

const TYPE: Partial<Record<MessageKind, string>> = { website_review: 'First Contact', website_build: 'First Contact', audit_report: 'Email z audytem', proposal: 'Propozycja' };

export function messageQueue(records: Company360[], view: (record: Company360) => MessagesView) {
  return records.filter((record) => record.next_action.code === 'REVIEW_MESSAGE' || record.next_action.code === 'MESSAGE_READY' || record.next_action.code === 'FACEBOOK_READY' || record.next_action.code === 'PREPARE_CONTACT').flatMap((record) => {
    const messages = view(record);
    const message = ORDER.map((kind) => messages.messages.find((item) => item.kind === kind)).find(Boolean);
    if (!message || message.status === 'REJECTED' || message.window?.state === 'BLOCKED') return [];
    const passed = message.review.verdict === 'READY_FOR_DAMIAN_REVIEW';
    // Twarda blokada firmy (np. typ odbiorcy, wcześniejszy kontakt): pokazujemy powód, nie zadanie i nie „zwolnij”.
    const blocked = message.window?.state === 'SKIPPED';
    const ready = !blocked && message.channel !== 'facebook_manual'
      && (message.status === 'APPROVED' || (message.status === 'CONTENT_READY' && message.kind !== 'proposal' && passed && message.window?.state !== 'NEEDS_DAMIAN'));
    const task = message.status === 'DAMIAN_REVIEW_REQUESTED' ? 'Wiadomość do weryfikacji (poprosiłeś o to)'
      : message.status === 'NEEDS_HUMAN_EXCEPTION' ? message.note ?? 'System nie jest pewny tej wiadomości'
        : !passed ? 'Communication Review: FAIL'
          : message.channel === 'facebook_manual' ? 'Wyślij ręcznie na Facebooku'
            : message.kind === 'proposal' ? 'Akceptacja zakresu i ceny' : 'Sprawdź wiadomość';
    return [{
      key: record.key,
      company: record.name.trading || record.name.legal,
      lane: ready || blocked ? 'READY' as const : 'TASK' as const,
      kind: message.kind,
      type: TYPE[message.kind] ?? message.kind,
      brand: brandOf(message.kind),
      channel: message.channel === 'facebook_manual' ? 'Facebook (ręcznie)' : 'Email',
      subject: message.subject,
      task: ready || blocked ? null : task,
      review: passed && message.status !== 'NEEDS_HUMAN_EXCEPTION' ? 'PASS' as const : 'FAIL' as const,
      window: message.window ? { state: message.window.state, deadline: message.window.deadline } : null,
      skipped: blocked ? message.window?.reason ?? 'Zablokowane przez bramkę zgodności.' : null,
    }];
  });
}
