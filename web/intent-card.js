// Karta sygnału intencji: wspólna dla Company 360 (komputer) i widoku telefonu (/intent).
const INTENT_PILL = { HIGH: 'ok', MEDIUM: 'wait', LOW: '' };
const SOURCE_PL = { facebook_page: ['Własna strona na Facebooku', 'Możliwe dopiero po sprawdzeniu uprawnień.'], other: ['Inne', 'Tylko ręcznie.'], manual: ['Ręcznie', 'Wklej znaleziony post; ocena lokalna.'], facebook_group: ['Grupy na Facebooku', 'Bez scrapingu; API Meta wymaga kluczy i App Review.'], instagram: ['Instagram', 'API Meta wymaga kluczy i App Review.'],
  reddit: ['Reddit', 'Oficjalne API wymaga klucza aplikacji; niepodłączone.'], nextdoor: ['Nextdoor', 'Brak publicznego API do postów.'], x: ['X', 'Płatne API; wymaga zgody na koszt.'] };
const SOURCE_STATUS_PL = { 'READY FOR CREDENTIALS': 'wymaga kluczy', READY: 'gotowe', BLOCKED: 'zablokowane', NEEDS_CREDENTIALS: 'wymaga kluczy', MANUAL: 'ręcznie' };
const APPROVAL_PL = { REQUIRED: 'czeka na Twoją decyzję', APPROVED: 'zatwierdzona', APPROVAL_STALE: 'APPROVAL_STALE – treść zmieniona', REJECTED: 'odrzucona', DEFERRED: 'odłożona' };
const RESPONSE_PL = { MANUAL_ACTION_REQUIRED: 'MANUAL_ACTION_REQUIRED – opublikuj sam', MANUAL_CHECK_REQUIRED: 'MANUAL_CHECK_REQUIRED – sprawdź ręcznie', WAITING_FOR_RESPONSE: 'WAITING_FOR_RESPONSE', RESPONSE_RECEIVED: 'RESPONSE_RECEIVED' };
const ageOf = (iso) => { const hours = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 3_600_000)); return hours < 1 ? 'mniej niż godzina' : hours < 48 ? `${hours} godz.` : `${Math.floor(hours / 24)} dni`; };
const recommended = (s) => (s.posted ? (s.response_status === 'RESPONSE_RECEIVED' ? 'Prowadź rozmowę' : 'Sprawdź, czy ktoś odpisał')
  : s.approval === 'APPROVED' ? 'Skopiuj odpowiedź i opublikuj ją sam' : 'Przeczytaj i zdecyduj');
async function copyText(text, box, status) {
  try { await navigator.clipboard.writeText(text); status.textContent = 'Skopiowano.'; }
  catch { box.focus(); box.select(); status.textContent = 'Zaznaczyłem tekst: skopiuj go ręcznie.'; }
}
function intentCard(s) {
  const status = el('span', { class: 'action-status', role: 'status' });
  const rejected = s.approval === 'REJECTED' || s.status === 'DISMISSED';
  const reply = el('textarea', { class: 'mail-body', rows: '5', maxlength: '600', 'aria-label': 'Sugerowana odpowiedź (EN)', readonly: rejected || s.posted ? true : undefined });
  reply.value = s.suggested_response || '';
  const buttons = [];
  const act = (label, action, cls = 'ghost') => {
    const button = guard(el('button', { type: 'button', class: cls, text: label, onclick: async () => {
      buttons.forEach((b) => { b.disabled = true; });
      status.textContent = 'Trwa…';
      try {
        const name = askName(label, `sygnał #${s.id}`);
        const extra = action === 'edit' ? { response: reply.value } : action === 'approve'
          ? (reply.value.trim() !== (s.suggested_response || '') ? { response: reply.value } : { content_hash: s.content_hash }) : {};
        await adminPost(`/api/intent/${s.id}/decision`, { action, decided_by: name, ...extra });
        await loadIntent();
      } catch (cause) { status.textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; buttons.forEach((b) => { b.disabled = false; }); }
    } }));
    buttons.push(button);
    return button;
  };
  const approved = s.approval === 'APPROVED';
  const facebook = s.source.startsWith('facebook');
  // FACEBOOK: tryb ręczny. „Wysłane” = Oskar sam wkleił dokładnie tę treść; aplikacja niczego nie wysyła.
  const manualTools = [];
  if (facebook && !rejected && !s.posted && s.suggested_response && !s.capacity_hold) {
    const decide = (name, body) => adminPost(`/api/intent/${s.id}/decision`, { ...body, decided_by: name });
    const markSent = guard(el('button', { type: 'button', class: 'ghost approve', text: 'OZNACZ JAKO WYSŁANE', onclick: async () => {
      buttons.forEach((b) => { b.disabled = true; });
      status.textContent = 'Trwa…';
      try {
        const name = askName('OZNACZ JAKO WYSŁANE', `sygnał #${s.id}`);
        const changed = reply.value.trim() !== s.suggested_response;
        if (changed) await decide(name, { action: 'edit', response: reply.value });
        if (changed || !approved) await decide(name, { action: 'approve' });
        await decide(name, { action: 'posted_manually' });
        await loadIntent();
      } catch (cause) { status.textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; buttons.forEach((b) => { b.disabled = false; }); }
    } }));
    buttons.push(markSent);
    manualTools.push(
      el('button', { type: 'button', class: 'ghost', text: 'PODGLĄD ODPOWIEDZI', onclick: () => { reply.scrollIntoView({ behavior: motion(), block: 'center' }); reply.focus(); } }),
      el('button', { type: 'button', class: 'ghost', text: 'KOPIUJ', onclick: () => copyText(reply.value, reply, status) }),
      ...(s.url ? [el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', class: 'intent-link', text: 'OTWÓRZ POST' })] : []),
      markSent);
  }
  const actions = rejected ? [] : s.posted ? (s.response_status === 'RESPONSE_RECEIVED' ? [] : [act('ODPOWIEDŹ OTRZYMANA', 'response_received')]) : [
    facebook ? null : approved ? el('button', { type: 'button', class: 'primary small', text: 'KOPIUJ ODPOWIEDŹ', onclick: () => copyText(s.suggested_response, reply, status) }) : (s.suggested_response || s.intent_level !== 'LOW' ? act('ZATWIERDŹ', 'approve', 'ghost approve') : null),
    s.suggested_response || s.intent_level !== 'LOW' ? act('EDYTUJ – ZAPISZ', 'edit') : null,
    approved ? (facebook ? null : act('OPUBLIKOWANE RĘCZNIE', 'posted_manually')) : act('ODRZUĆ', 'reject'),
    approved ? null : act('ODŁÓŻ', 'defer'),
  ].filter(Boolean);
  const contact = s.company ? [s.company.email, s.company.phone, s.company.website].filter(Boolean).join(' · ') : '';
  return el('article', { class: 'mail intent-card', id: `intent-${s.id}` },
    el('header', { class: 'mail-head' },
      el('div', {}, el('strong', { text: s.intent_level === 'HIGH' ? 'HIGH INTENT LEAD' : s.intent_label }), el('div', { class: 'sub', text: `wykryto ${fmtDay(s.created_at)} · ${ageOf(s.created_at)} temu` })),
      el('span', { class: `pill ${INTENT_PILL[s.intent_level] || ''}`, text: rejected ? 'Odrzucony' : s.posted ? 'Opublikowane ręcznie' : APPROVAL_PL[s.approval] })),
    kv([
      ['Źródło', SOURCE_PL[s.source]?.[0] || s.source],
      ['Potrzeba', s.need || 'do ustalenia'],
      ['Uzasadnienie', (s.reasons || []).join(' · ')],
      ['Obszar', s.area],
      ['Możliwa firma (z posta)', [s.business_name, s.author_public, s.business_url].filter(Boolean).join(' · ')],
      ['Pewność', `${s.intent_label} · ${s.intent_score}/100`],
      ['Firma', s.company ? companyLink(s.company_key, s.company.name) : 'niezidentyfikowana'],
      ['Kontakt', contact || 'brak'],
      ['Marka / typ', 'TIDYROW · INTENT RESPONSE'],
      ['Communication Review', s.review ? el('span', { class: `pill ${s.review.verdict === 'PASS' ? 'ok' : 'partial'}`, text: s.review.verdict === 'PASS' ? 'PASS' : 'NEEDS REVISION' }) : 'brak treści'],
      ['Tryb', s.action_mode === 'MANUAL' ? 'MANUAL (ręczna publikacja)' : s.action_mode],
      ['Twoja decyzja', APPROVAL_PL[s.approval]],
      ['Status odpowiedzi', s.response_status ? RESPONSE_PL[s.response_status] : 'nieopublikowana'],
      ['Zalecane', rejected ? 'Nic' : recommended(s)],
    ]),
    s.active_conversation ? el('p', { class: 'sub', text: 'Uwaga: z tą firmą jest już inny aktywny sygnał.' }) : null,
    s.capacity_hold ? el('p', { class: 'note', text: 'WSTRZYMANE: Tidyrow nie przyjmuje teraz nowych projektów. Nie zaczynaj działań.' }) : null,
    el('blockquote', { class: 'intent-quote', text: s.text }),
    s.source_url ? el('a', { href: s.source_url, target: '_blank', rel: 'noopener noreferrer', class: 'intent-link', text: 'ŹRÓDŁO (grupa / strona)' }) : null,
    manualTools.length ? null : s.url ? el('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer', class: 'intent-link', text: 'OTWÓRZ POST' }) : el('p', { class: 'muted', text: 'Brak adresu posta.' }),
    s.suggested_response || s.intent_level !== 'LOW' ? reply : el('p', { class: 'muted', text: 'To nie jest lead: brak sugerowanej odpowiedzi.' }),
    s.review && (s.review.problems.length || s.review.warnings.length) ? el('p', { class: 'sub', text: [...s.review.problems, ...s.review.warnings].join(' · ') }) : null,
    el('div', { class: 'decision intent-actions' }, ...manualTools, ...actions, status));
}
/* Pilne: otwarte sygnały HIGH (bez sztucznych terminów – tylko wiek i zalecany krok). */
function renderUrgentIntent(items) {
  const open = items.filter((s) => s.intent_level === 'HIGH' && s.approval !== 'REJECTED' && s.status !== 'DISMISSED' && !s.posted);
  $('urgent-intent').replaceChildren(...(open.length ? [el('h3', { class: 'nextq-title', text: `PILNE · HIGH INTENT (${open.length})` }),
    ...open.map((s) => el('button', { type: 'button', class: 'urgent-row', onclick: () => openIntent(s.id) },
      el('b', { text: `HIGH INTENT · Need: ${s.need || 'nowa potrzeba'} · Source: ${s.source.startsWith('facebook') ? 'Facebook' : s.source} · OTWÓRZ` }), el('span', { class: 'sub', text: `${SOURCE_PL[s.source]?.[0] || s.source} · ${fmtDay(s.created_at)} · ${ageOf(s.created_at)} temu · ${recommended(s)}` })))] : []));
}
