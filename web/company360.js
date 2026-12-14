'use strict';
/* Company 360 – widok tylko do odczytu w języku wizualnym Audit Desk. Dane z API wstawiane wyłącznie przez textContent (CSP: skrypt z tego samego origin).
   Brak jakichkolwiek akcji kontaktu: outreach pozostaje zatrzymany. */

const PAGE = 25;
const $ = (id) => document.getElementById(id);
const state = { all: [], totals: {}, offset: 0, kpi: '', filters: { q: '', status: '', website: '', facebook: '', audit: '', lead: '', package: '', source: '' } };

/* ---------- Zakładki i zapamiętany widok (tylko sessionStorage przeglądarki; nic nie trafia do bazy) ---------- */
const VIEW_KEY = 'c360-view';
const TABS = ['firmy', 'zadania', 'gotowe', 'intencje', 'zrodla'];
const view = (() => { try { return JSON.parse(sessionStorage.getItem(VIEW_KEY) || '{}'); } catch { return {}; } })();
if (!TABS.includes(view.tab)) view.tab = 'firmy';
view.scroll = view.scroll || {};
view.open = view.open || {};
Object.assign(state.filters, view.filters || {});
state.kpi = view.kpi || '';
state.offset = Number(view.offset) || 0;
function saveView() {
  view.filters = { ...state.filters }; view.kpi = state.kpi; view.offset = state.offset;
  try { sessionStorage.setItem(VIEW_KEY, JSON.stringify(view)); } catch { /* pamięć sesji niedostępna: widok po prostu nie jest zapamiętany */ }
}
const motion = () => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
function showTab(name, { restore = true, initial = false } = {}) {
  if (!TABS.includes(name)) name = 'firmy';
  if (!initial) view.scroll[view.tab] = window.scrollY;
  view.tab = name;
  for (const tab of document.querySelectorAll('.c360-tab')) { const on = tab.dataset.tab === name; tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1; }
  for (const panel of document.querySelectorAll('.c360-panel')) panel.hidden = panel.dataset.panel !== name;
  if (restore) window.scrollTo({ top: view.scroll[name] || 0, behavior: 'auto' });
  updateToTop();
  saveView();
}
function persistDetails(node, key, fallback) {
  node.open = key in view.open ? view.open[key] : fallback;
  node.addEventListener('toggle', () => { view.open[key] = node.open; saveView(); });
}
/** Przewija do początku sekcji zakładki, tuż pod sticky paskiem zakładek. Panel jest już odsłonięty, więc jego pozycja jest znana od razu (bez timeoutu). */
function scrollToSection(name) {
  const top = $(`panel-${name}`).getBoundingClientRect().top + window.scrollY - $('c360-tabs').offsetHeight - 8;
  window.scrollTo({ top: Math.max(0, top), behavior: motion() });
}
/** Przejście z KPI/kafelka do listy firm: zakładka FIRMY, początek wyników na ekranie, fokus na wyniku (bez ręcznego przewijania). */
function goToResults() {
  showTab('firmy', { restore: false });
  render();
  requestAnimationFrame(() => {
    // Wąski ekran: filtry są wysokie, więc zaczynamy od nagłówka wyników (aktywne filtry widać w znacznikach nad nim).
    (innerWidth < 720 ? $('result-line') : $('results')).scrollIntoView({ behavior: motion(), block: 'start' });
    $('result-line').focus({ preventScroll: true });
  });
}
function updateToTop() { $('to-top').hidden = window.scrollY < 700; }
let scrollTick = false;
window.addEventListener('scroll', () => {
  if (scrollTick) return;
  scrollTick = true;
  requestAnimationFrame(() => { scrollTick = false; view.scroll[view.tab] = window.scrollY; updateToTop(); });
}, { passive: true });
window.addEventListener('pagehide', saveView);
const PACKAGES = { website: 'New website opportunity', rescue: 'Tidyrow Rescue', rebuild: 'Tidyrow Rebuild', growth: 'Tidyrow Growth', optimise: 'Tidyrow Optimise', protect: 'Tidyrow Protect' };
const STATUS_LABEL = { ok: 'Kompletny', partial: 'Bez PageSpeed', blocked_robots: 'Zablokowany przez robots.txt', unsafe: 'Adres zablokowany', unreachable: 'Strona niedostępna', error: 'Błąd' };
const SERVICE_LABEL = { website_rebuild: 'Przebudowa strony', new_website: 'Nowa strona', website_optimisation: 'Optymalizacja strony', seo: 'SEO', local_seo: 'Lokalne SEO', speed_optimisation: 'Szybkość', online_booking: 'Rezerwacje online', tracking_setup: 'Analityka', care_plan: 'Opieka nad stroną', lead_capture: 'Pozyskiwanie zapytań' };
const FACT_CHIPS = [['https', 'HTTPS'], ['viewport', 'Widok mobilny'], ['form', 'Formularz'], ['phone_link', 'Link telefonu'], ['booking', 'Rezerwacje'], ['reviews', 'Opinie'],
  ['privacy_link', 'Polityka prywatności'], ['google_analytics', 'Google Analytics'], ['meta_pixel', 'Meta Pixel'], ['structured_data', 'Dane strukturalne']];
/* internal_ui_locale = pl: etykiety dla Oskara. Identyfikatory (statusy, flagi, kody powodów) pozostają bez zmian w API i bazie.
   Treści dla klientów (e-maile, propozycje, odpowiedzi social) są generowane po angielsku (client_communication_locale = en-GB) i nie są tłumaczone. */
const REASON_PL = { WEAK_WEBSITE: 'Słaba strona', MOBILE_PROBLEM: 'Problem z wersją mobilną', NO_ANALYTICS: 'Brak analityki', POOR_SEO: 'Słabe SEO', NO_LEAD_CAPTURE: 'Brak formularza zapytań',
  WEBSITE_NOT_FOUND: 'Brak strony WWW', NO_WEBSITE: 'Brak strony', FACEBOOK_ONLY: 'Tylko Facebook', NO_HTTPS: 'Brak HTTPS', SLOW_WEBSITE: 'Wolna strona', NO_BOOKING: 'Brak rezerwacji online',
  CH_NUMBER: 'Numer CH', NAME_MATCH: 'Zgodna nazwa', POSTCODE: 'Kod pocztowy', PHONE: 'Telefon' };
const reasonLabel = (code) => REASON_PL[String(code).toUpperCase()] || humanize(String(code).toLowerCase());
const PIPELINE_PL = [[/^done \((\w+)\)/, (m, st) => `zakończony (${STATUS_LABEL[st] || st})`], [/ · re-audit queued/, ' · ponowny audyt w kolejce'], [/^in progress: PageSpeed stage pending \(score not final\)$/, 'w toku: czeka etap PageSpeed (wynik nieostateczny)'],
  [/^failed after (\d+) attempt\(s\)/, 'nieudany po $1 próbach'], [/^running$/, 'w toku'], [/^queued$/, 'w kolejce'], [/^not queued \(run audit\)$/, 'poza kolejką (uruchom audyt)'], [/^awaiting handoff$/, 'czeka na przekazanie'],
  [/^not in Tidyrow$/, 'poza Tidyrow'], [/^not needed \(no website\)$/, 'niepotrzebny (brak strony)'], [/^n\/a$/, '–'], [/^lead intelligence \(wstępna\)$/, 'Lead Intelligence (wstępna)'], [/^proposal$/, 'propozycja'], [/^needs human$/, 'wymaga Ciebie (audyt niekompletny)'],
  [/^READY_FOR_HUMAN_REVIEW$/, 'Gotowe do przeglądu'], [/^AWAITING_AUDIT$/, 'Czeka na audyt'], [/^NEEDS_HUMAN$/, 'Wymaga Ciebie'], [/^AWAITING_LINKARO_SYNC$/, 'Czeka na synchronizację LINKARO'], [/^PENDING$/, 'Czeka na decyzję'], [/^APPROVED$/, 'Zatwierdzony'], [/^REJECTED$/, 'Odrzucony'], [/^none$/, 'brak'],
  [/^in LINKARO \((.+)\)$/, 'w LINKARO ($1)'], [/^Tidyrow only$/, 'tylko Tidyrow'], [/^awaiting lead import$/, 'czeka na import leada'], [/^not qualified$/, 'niezakwalifikowany'], [/^price draft/, 'szkic wyceny'], [/^not_started$/, 'nierozpoczęty']];
const pipelineLabel = (value) => { let out = String(value ?? '–'); for (const [re, to] of PIPELINE_PL) out = out.replace(re, to); return out; };

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'style') {
      // CSSOM zamiast atrybutu style: CSP (style-src 'self') blokuje style inline.
      for (const part of String(value).split(';')) {
        const at = part.indexOf(':');
        if (at > 0) node.style.setProperty(part.slice(0, at).trim(), part.slice(at + 1).trim());
      }
    }
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
  return node;
}
// Kiedy ostatnio ktoś pracował w tej karcie: odpytywanie w tle nie może podtrzymywać sesji pozostawionej bez opieki.
let lastInput = Date.now();
for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'scroll']) window.addEventListener(type, () => { lastInput = Date.now(); }, { capture: true, passive: true });
const idleHeaders = () => (Date.now() - lastInput > 60_000 ? { 'X-C360-Idle': '1' } : {});
async function api(path) {
  const response = await fetch(path, { headers: { Accept: 'application/json', ...idleHeaders() } });
  // Serwer odrzucił sesję, a panel myśli, że jest aktywna (np. po restarcie): popraw znaczek i przyciski od razu.
  if (response.status === 401 && path !== '/api/admin/session' && admin.authenticated) refreshAdmin();
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  return response.json();
}
const money = (value) => (value === null || value === undefined ? '–' : `£${Number(value).toLocaleString('en-GB')}`);
const bare = (url) => (url ? url.replace(/^https?:\/\//, '').replace(/\/$/, '') : '');
const fmtDay = (iso) => (iso ? new Date(iso).toLocaleDateString('pl-PL', { day: '2-digit', month: 'short', year: 'numeric' }) : '–');
const safeHref = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null);
const humanize = (value) => (value ? String(value).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '–');

function gradeBadge(grade) { return el('span', { class: `grade g-${grade || 'none'}`, 'aria-label': grade ? `Ocena ${grade}` : 'Brak oceny', text: grade || '–' }); }
function scoreCell(score, grade) { return el('span', { class: 'score' }, el('span', { class: 'score-num', text: score === null || score === undefined ? '–' : String(score) }), gradeBadge(grade)); }

/** Status przeglądu człowieka: PENDING REVIEW / APPROVED / REJECTED / READY FOR HUMAN REVIEW. */
function approvalOf(item) {
  if (item.pipeline?.offer === 'READY_FOR_HUMAN_REVIEW') return { key: 'ready', text: 'Gotowe do przeglądu' };
  if (item.approval === 'PENDING' || item.pipeline?.human_approval === 'PENDING') return { key: 'pending', text: 'Czeka na decyzję' };
  if (item.approval === 'APPROVED' || item.pipeline?.human_approval === 'APPROVED') return { key: 'approved', text: 'Zatwierdzony' };
  if (item.approval === 'REJECTED' || item.pipeline?.human_approval === 'REJECTED') return { key: 'rejected', text: 'Odrzucony' };
  return null;
}
function pipelinePill(item) {
  const approval = approvalOf(item);
  if (item.flags.includes('CONFLICT')) return el('span', { class: 'pill bad', text: 'Konflikt' });
  if (item.flags.includes('MESSAGE_READY')) return el('span', { class: 'pill ok', text: String(item.next?.stage || '').startsWith('AUDIT') ? 'Email z audytem gotowy' : 'Pierwsza wiadomość gotowa' });
  if (approval) return el('span', { class: `pill ${approval.key === 'pending' ? 'warn' : approval.key === 'approved' ? 'ok' : approval.key === 'rejected' ? 'bad' : 'info'}`, text: approval.text });
  if (item.flags.includes('PRICE_DRAFT_NO_APPROVAL')) return el('span', { class: 'pill', text: 'Szkic wyceny' });
  return el('span', { class: 'pill', text: item.pipeline?.discovery?.startsWith('in LINKARO') ? 'W LINKARO' : humanize(pipelineLabel(item.pipeline?.discovery ?? 'n/a')) });
}
const PRESENCE_PL = { 'WEBSITE + FACEBOOK': 'Strona + Facebook', 'WEBSITE ONLY': 'Tylko strona', 'FACEBOOK ONLY': 'Tylko Facebook', UNKNOWN: 'Nieznana', 'NO WEBSITE': 'Brak strony', 'NO SITE': 'Brak strony' };
function presencePill(presence) {
  const cls = presence === 'WEBSITE + FACEBOOK' ? 'ok' : presence === 'WEBSITE ONLY' ? 'info' : presence === 'FACEBOOK ONLY' ? 'lilac' : '';
  return el('span', { class: `pill ${cls}`, text: PRESENCE_PL[presence] || humanize(presence.toLowerCase()) });
}
function auditPill(item) {
  if (item.audit_status) return el('span', { class: `pill ${item.audit_status === 'ok' ? 'ok' : item.audit_status === 'partial' ? 'partial' : 'bad'}`, text: STATUS_LABEL[item.audit_status] || item.audit_status });
  return el('span', { class: 'pill', text: item.flags.includes('WEBSITE_NOT_FOUND') ? 'Niepotrzebny' : 'Bez audytu' });
}
function sourceBadges(sources) {
  const kinds = new Set(sources.map((s) => (s.startsWith('linkaro:') ? 'linkaro' : s.startsWith('discovery:') ? 'discovery' : s.startsWith('tidyrow:') ? 'tidyrow' : 'growth')));
  const label = { linkaro: 'LINKARO', discovery: 'Discovery', growth: 'Growth v2', tidyrow: 'Tidyrow' };
  return [...kinds].map((kind) => el('span', { class: `source-pill ${kind === 'tidyrow' ? 'local' : kind}`, text: label[kind] }));
}

/* ---------- Filtry (po stronie przeglądarki: cała lista ładowana raz) ---------- */
function matches(item) {
  const f = state.filters;
  if (state.kpi && !item.flags.includes(state.kpi)) return false;
  if (f.q) {
    const needle = f.q.toLowerCase();
    if (![item.name, item.website, item.ch_number, item.city].some((v) => v && String(v).toLowerCase().includes(needle))) return false;
  }
  const approval = approvalOf(item)?.key;
  if (f.status === 'PENDING' && approval !== 'pending') return false;
  if (f.status === 'APPROVED' && approval !== 'approved') return false;
  if (f.status === 'REJECTED' && approval !== 'rejected') return false;
  if (f.status === 'READY' && approval !== 'ready') return false;
  if (f.status === 'OFFER' && !item.flags.includes('MESSAGE_READY')) return false;
  if (f.status === 'CONFLICT' && !item.flags.includes('CONFLICT')) return false;
  if (f.website === 'yes' && !item.website) return false;
  if (f.website === 'notfound' && !item.flags.includes('WEBSITE_NOT_FOUND')) return false;
  if (f.website === 'unknown' && (item.website || item.flags.includes('WEBSITE_NOT_FOUND'))) return false;
  if (f.website === 'weak' && !item.flags.includes('WEAK_WEBSITE')) return false;
  if (f.website === 'confirmed' && item.verification !== 'confirmed') return false;
  if (f.website === 'review' && !['review', 'probable'].includes(item.verification)) return false;
  if (f.website === 'unverified' && (!item.website || item.verification)) return false;
  if (f.facebook === 'yes' && !item.facebook) return false;
  if (f.facebook === 'only' && item.presence !== 'FACEBOOK ONLY') return false;
  if (f.facebook === 'no' && item.facebook) return false;
  if (f.audit === 'done' && item.audit_score === null && !item.audit_status) return false;
  if (f.audit === 'none' && item.audit_status) return false;
  if (/^[A-F]$/.test(f.audit) && item.grade !== f.audit) return false;
  if (f.lead === 'audit' && !(item.has_lead && item.website)) return false;
  if (f.lead === 'build' && !(item.has_lead && !item.website)) return false;
  if (f.lead === 'high' && !item.flags.includes('HIGH_LEAD_SCORE')) return false;
  if (f.lead === 'none' && item.has_lead) return false;
  if (f.package === 'none' && item.package) return false;
  if (f.package && f.package !== 'none' && item.package !== f.package) return false;
  if (f.source) {
    const kinds = item.sources.map((s) => (s.startsWith('linkaro:') ? 'linkaro' : s.startsWith('discovery:') ? 'discovery' : s.startsWith('tidyrow:') ? 'tidyrow' : 'growth'));
    if (!kinds.includes(f.source)) return false;
  }
  return true;
}

function row(item, index) {
  const pkg = item.package ? el('span', { class: 'pkg' }, PACKAGES[item.package] || humanize(item.package), el('small', { text: 'wycena wewnętrzna w karcie' })) : el('span', { class: 'sub', text: '–' });
  return el('button', { type: 'button', class: 'row c360', style: `--i:${Math.min(index, 20)}`, onclick: () => openDrawer(item.key) },
    item.audit_score !== null && item.audit_score !== undefined ? scoreCell(item.audit_score, item.grade)
      : el('span', { class: 'score', title: item.lead_score !== null ? 'Wynik leada (jeszcze bez audytu)' : 'Brak wyniku' }, el('span', { class: 'score-num muted', text: item.lead_score ?? '–' }), gradeBadge(null)),
    el('span', { class: 'c-name' },
      el('div', { class: 'name', text: item.name }),
      el('div', { class: 'sub', text: `${bare(item.website) || 'Brak strony w danych'}${item.verification ? ` · ${LEVEL_LABEL[item.verification] || item.verification}` : ''}` }),
      el('div', { class: 'badges' }, ...sourceBadges(item.sources))),
    el('span', { class: 'ellip c-city' }, el('div', { class: 'ellip', text: item.city || '–' }), el('div', { class: 'sub c-ch', text: item.ch_number ? `CH ${item.ch_number}` : 'Brak numeru CH' })),
    el('span', { class: 'c-presence' }, presencePill(item.presence), tierPill(item.opportunity)),
    el('span', { class: 'c-status' }, auditPill(item)),
    el('span', { class: 'c-package' }, pkg),
    el('span', {}, pipelinePill(item)));
}

const TIER_PL = { HIGH_PRIORITY: ['ok', 'High priority'], GOOD_OPPORTUNITY: ['info', 'Good opportunity'], KEEP_FOR_LATER: ['', 'Keep for later'], NOT_ACTIONABLE: ['', 'Not actionable'] };
const TIER_RANK = { HIGH_PRIORITY: 0, GOOD_OPPORTUNITY: 1, KEEP_FOR_LATER: 2, NOT_ACTIONABLE: 3 };
function tierPill(o) {
  if (!o || o.engaged) return null;
  const [cls, label] = o.waiting ? ['', 'Keep for later'] : TIER_PL[o.tier] || ['', o.tier];
  return el('span', { class: `pill ${cls}`, title: o.reason, text: label });
}
function render() {
  // Najpierw jakość: priorytet, w jego ramach dotychczasowa kolejność.
  const rank = (item) => (item.opportunity?.engaged ? -1 : item.opportunity?.waiting ? 2 : TIER_RANK[item.opportunity?.tier] ?? 3);
  const filtered = state.all.filter(matches).sort((a, b) => rank(a) - rank(b));
  const page = filtered.slice(state.offset, state.offset + PAGE);
  const list = $('list');
  if (!page.length) {
    list.replaceChildren();
    $('empty').replaceChildren(el('h2', { text: 'Brak wyników dla tych filtrów' }), el('p', { text: 'Spróbuj usunąć któryś filtr.' }));
    $('empty').hidden = false;
  } else {
    $('empty').hidden = true;
    list.replaceChildren(
      el('div', { class: 'row head c360', 'aria-hidden': 'true' }, ...['Wynik', 'Firma', 'Miasto · CH', 'Obecność', 'Audyt', 'Pakiet', 'Etap'].map((c) => el('span', { text: c }))),
      ...page.map(row));
  }
  $('result-line').textContent = `${filtered.length} wyników${page.length ? ` · pokazano ${state.offset + 1}–${state.offset + page.length}` : ''} · szary wynik = wynik leada, gdy nie ma jeszcze audytu`;
  renderActiveFilters();
  saveView();
  $('prev').disabled = state.offset === 0;
  $('next').disabled = state.offset + PAGE >= filtered.length;
  $('page-info').textContent = filtered.length ? `Strona ${Math.floor(state.offset / PAGE) + 1} z ${Math.ceil(filtered.length / PAGE)}` : '';
  for (const button of document.querySelectorAll('.kpi-btn')) button.setAttribute('aria-pressed', String(button.dataset.kpi === state.kpi && state.kpi !== ''));
}

const kpiLabel = (flag) => { const b = document.querySelector(`.kpi-btn[data-kpi="${flag}"]`); return (b?.querySelector('.kpi-label') || b?.querySelector('span'))?.textContent || flag; };
function renderActiveFilters() {
  const chips = [];
  if (state.kpi) chips.push([`Wskaźnik: ${kpiLabel(state.kpi)}`, () => { state.kpi = ''; }]);
  for (const [key, value] of Object.entries(state.filters)) {
    if (!value) continue;
    const input = $(`f-${key}`);
    const label = key === 'q' ? 'Szukaj' : input?.closest('label')?.querySelector('span')?.textContent || key;
    const text = key === 'q' ? `“${value}”` : input?.selectedOptions?.[0]?.textContent || value;
    chips.push([`${label}: ${text}`, () => { state.filters[key] = ''; if (input) input.value = ''; }]);
  }
  $('active-filters').replaceChildren(...chips.map(([text, clear]) => el('button', { type: 'button', class: 'fchip', title: 'Usuń ten filtr', 'aria-label': `Usuń filtr ${text}`, onclick: () => { clear(); state.offset = 0; render(); } }, text, el('span', { 'aria-hidden': 'true', text: ' ×' }))));
  $('f-reset').disabled = chips.length === 0;
}

function byView(items) {
  const view = $('f-view').value;
  return items.filter((item) => (view ? item.qualification === view : (item.qualification || 'COMPANY') === 'COMPANY'));
}
$('f-view').addEventListener('change', () => { state.all = byView(state.everything || []); state.offset = 0; render(); });
async function load() {
  try {
    const first = await api('/api/company360?limit=1000&offset=0');
    let items = first.items;
    for (let offset = 1000; offset < first.total; offset += 1000) items = items.concat((await api(`/api/company360?limit=1000&offset=${offset}`)).items);
    // Główna lista = firmy zakwalifikowane; kandydaci bez kontaktu są osobnym widokiem diagnostycznym.
    state.everything = items;
    for (const item of items) if (item.next?.code === 'MESSAGE_READY' && !item.flags.includes('MESSAGE_READY')) item.flags.push('MESSAGE_READY');
    state.all = byView(items);
    state.totals = first.totals;
    const t = first.totals;
    $('kpi-total').textContent = String(items.filter((item) => item.qualification === 'COMPANY').length);
    const count = (flag) => String(state.all.filter((item) => item.flags.includes(flag)).length);
    for (const [id, flag] of [['kpi-audited', 'AUDIT_COMPLETED'], ['kpi-approval', 'HUMAN_APPROVAL_PENDING'], ['kpi-nowebsite', 'WEBSITE_NOT_FOUND'], ['kpi-fbonly', 'FACEBOOK_ONLY'], ['kpi-offer', 'MESSAGE_READY']]) $(id).textContent = count(flag);
    for (const [id, flag] of [['wq-approval', 'HUMAN_APPROVAL_PENDING'], ['wq-handoff', 'AWAITING_HANDOFF'], ['wq-progress', 'AUDIT_IN_PROGRESS'], ['wq-attention', 'AUDIT_NEEDS_ATTENTION'], ['wq-reaudit', 'REAUDIT_DUE']]) {
      $(id).textContent = String(t[flag] ?? 0);
      $(id).parentElement.classList.toggle('zero', !t[flag]);
    }
    const budget = first.search_budget ? ` · Brave ${first.search_budget.brave_units}/900 w tym miesiącu` : '';
    const autoSend = first.auto_send && typeof first.auto_send === 'object' ? ` · auto-send ${first.auto_send.enabled ? 'WŁĄCZONY' : 'wyłączony'}` : '';
    $('sync-line').textContent = `LINKARO + Tidyrow Audit · ${first.source_mode === 'full' ? 'pełny widok' : 'widok częściowy (bez kandydatów discovery)'}${budget}${autoSend} · outreach zatrzymany`;
    loadIntegrations();
    renderNextQueue();
    render();
    if (!view.restored) { view.restored = true; requestAnimationFrame(() => window.scrollTo({ top: view.scroll[view.tab] || 0, behavior: 'auto' })); }
  } catch (cause) {
    $('list').replaceChildren();
    $('empty').replaceChildren(el('h2', { text: 'Nie udało się wczytać danych' }), el('p', { text: cause instanceof Error ? cause.message : 'Nieznany błąd' }));
    $('empty').hidden = false;
  }
}

/* ---------- Profil (szuflada jak w Audit Desk) ---------- */
let lastFocus = null;
async function openDrawer(key, focusSection) {
  openKey = key;
  lastFocus = document.activeElement;
  $('scrim').hidden = false;
  $('drawer').hidden = false;
  $('drawer-body').replaceChildren(el('p', { class: 'muted', text: 'Wczytywanie…' }));
  $('drawer-close').focus();
  try {
    const record = await api(`/api/company360/${encodeURIComponent(key)}`);
    let audit = null;
    if (record.audit) {
      const firm = await api(`/api/firms/${encodeURIComponent(record.audit.firm_id)}`).catch(() => null);
      if (firm?.latest_audit_id) audit = await api(`/api/audits/${firm.latest_audit_id}`).catch(() => null);
    }
    const ba = record.audit ? await api(`/api/company360/${encodeURIComponent(record.key)}/before-after`).catch(() => null) : null;
    const msgs = await api(`/api/company360/${encodeURIComponent(record.key)}/messages`).catch(() => null);
    const contract = await api(`/api/company360/${encodeURIComponent(record.key)}/contract`).catch(() => null);
    renderDrawer(record, audit, ba, msgs, contract);
    if (focusSection) requestAnimationFrame(() => goToSection(focusSection));
  } catch (cause) {
    $('drawer-body').replaceChildren(el('p', { class: 'note bad', text: `Nie udało się wczytać profilu (${cause instanceof Error ? cause.message : 'błąd'}).` }));
  }
}
function closeDrawer() {
  openKey = null;
  $('drawer').hidden = true;
  $('scrim').hidden = true;
  if (lastFocus && document.contains(lastFocus) && typeof lastFocus.focus === 'function') lastFocus.focus({ preventScroll: true });
}

/* ---------- Działania ręczne (token Bearer z sesji przeglądarki; brak jakiegokolwiek kontaktu z firmą) ---------- */
// Autoryzacja działań: sesja administratora po stronie serwera (cookie HttpOnly, niewidoczne dla JS) + nagłówek CSRF.
// Żaden sekret API nie trafia do przeglądarki; nic nie jest zapisywane w localStorage/sessionStorage poza imieniem decydującego.
const AUTH_NEEDED = 'Ta czynność wymaga autoryzacji administratora.';
const admin = { authenticated: false, csrf: null, expires_at: null };
sessionStorage.removeItem('tidyrow-token'); // pozostałość rozwiązania przejściowego
async function loadAdmin() {
  let info = null;
  try { info = await api('/api/admin/session'); } catch (cause) {
    // Restart albo chwilowa awaria to NIE wygaśnięcie sesji: zachowujemy stan i sprawdzamy ponownie.
    $('admin-on').hidden = true;
    $('admin-off').hidden = false;
    $('admin-off').textContent = cause.status ? 'SERWER CHWILOWO NIEDOSTĘPNY — ponawiam, sesja zostaje' : 'BRAK POŁĄCZENIA Z SERWEREM — ponawiam, sesja zostaje';
    clearTimeout(adminExpiry);
    adminExpiry = setTimeout(refreshAdmin, 5_000);
    return;
  }
  if (!info.authenticated) {
    $('admin-off').textContent = `${admin.authenticated || sessionStorage.getItem('c360-was') ? 'SESJA WYGASŁA' : 'WYMAGANE LOGOWANIE'} — zaloguj ponownie skrótem „Company 360 – logowanie” na pulpicie`;
  } else sessionStorage.setItem('c360-was', '1');
  Object.assign(admin, info && info.authenticated ? info : { authenticated: false, csrf: null, expires_at: null });
  const on = admin.authenticated;
  $('admin-on').hidden = !on;
  $('admin-off').hidden = on;
  if (on) $('admin-expires').textContent = new Date(admin.expires_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  document.body.classList.toggle('admin-active', on);
  clearTimeout(adminExpiry);
  if (on) adminExpiry = setTimeout(refreshAdmin, Math.max(1_000, new Date(admin.expires_at).getTime() - Date.now() + 1_000));
}
let adminExpiry = 0;
let openKey = null;
/**
 * Stan sesji może się zmienić poza tą kartą (logowanie skrótem otwiera nową kartę, restart serwera kończy sesję).
 * Po zalogowaniu strona odświeża się (ta sama karta firmy); po wygaśnięciu przyciski zapisu są wyłączane.
 */
async function refreshAdmin() {
  const was = admin.authenticated;
  await loadAdmin();
  if (!was && admin.authenticated) {
    if (openKey) history.replaceState(null, '', `#firma=${encodeURIComponent(openKey)}`);
    location.reload();
  } else if (was && !admin.authenticated) {
    document.querySelectorAll('[data-admin]').forEach((button) => { button.disabled = true; button.title = AUTH_NEEDED; });
  }
  loadControl();
}
// Sesja może wygasnąć po stronie serwera, gdy karta stoi otwarta: sprawdzamy ją co pół minuty.
setInterval(() => { if (!document.hidden) refreshAdmin(); }, 30_000);
window.addEventListener('focus', refreshAdmin);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAdmin(); });
window.addEventListener('pageshow', (event) => { if (event.persisted) refreshAdmin(); });
if ('BroadcastChannel' in window) new BroadcastChannel('c360-admin').onmessage = () => refreshAdmin();
/** Zapis przez sesję panelu: CSRF + Origin (przeglądarka dodaje Origin sama); 401 = sesja wygasła. */
async function adminPost(url, body) {
  if (!admin.authenticated) throw new Error(AUTH_NEEDED);
  const response = await fetch(url, {
    method: 'POST', credentials: 'same-origin', headers: { 'X-CSRF-Token': admin.csrf, 'Content-Type': 'application/json', Accept: 'application/json', ...idleHeaders() }, body: JSON.stringify(body || {}),
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) { await loadAdmin(); throw new Error(admin.authenticated ? 'Nie zapisano. Odśwież stronę i spróbuj ponownie.' : 'Sesja administratora wygasła. Zaloguj się ponownie.'); }
  if (!response.ok) throw new Error(data?.error?.message || `HTTP ${response.status}`);
  return data;
}
async function postAction(key, action, body) { return adminPost(`/api/company360/${encodeURIComponent(key)}/${action}`, body); }
/** Zgoda na propozycję z ceną dopuszcza też jej wysłanie, więc zawsze pytamy wprost. */
const PROPOSAL_WARNING = 'Zaakceptować zakres i cenę? Gdy kontakt i auto-wysyłka są włączone, system wyśle tę propozycję w godzinach kontaktu.';
/** Przyciski zapisujące bez sesji są wyłączone (z wyjaśnieniem). */
function guard(button) {
  button.dataset.admin = '1';
  if (!admin.authenticated) { button.disabled = true; button.title = AUTH_NEEDED; }
  return button;
}
$('admin-logout').addEventListener('click', async () => {
  sessionStorage.removeItem('c360-was');
  try { await adminPost('/api/admin/logout'); } catch { /* sesja mogła już wygasnąć */ }
  location.reload();
});
function actionButton(label, run) {
  const status = el('span', { class: 'action-status', role: 'status' });
  const button = el('button', { type: 'button', class: 'ghost', text: label, onclick: async () => {
    button.disabled = true;
    status.textContent = 'Trwa…';
    try { status.textContent = await run(); } catch (cause) { status.textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; button.disabled = false; }
  } });
  guard(button);
  return [button, status];
}
function decisionButtons(r) {
  const decide = (approve) => async () => {
    const name = (window.prompt(`${approve ? 'ZATWIERDŹ' : 'ODRZUĆ'} ${r.name.legal}. Twoje imię (zapisane jako osoba decydująca):`, localStorage.getItem('c360-decider') || '') || '').trim();
    if (!name) throw new Error('Anulowano');
    localStorage.setItem('c360-decider', name);
    // Odrzucenie wymaga powodu (ślad w historii). Rekord firmy, tożsamość i historia zostają – nic nie jest kasowane.
    const reason = approve ? undefined : (window.prompt(`Dlaczego odrzucasz ${r.name.legal}? (krótko, zapisane w historii)`) || '').trim();
    if (!approve && !reason) throw new Error('Anulowano – odrzucenie wymaga powodu');
    await postAction(r.key, 'decision', { approve, decided_by: name, reason });
    load();
    return approve ? 'Zatwierdzono. Automat przejmie leada; nikt nie jest kontaktowany.' : 'Odrzucono.';
  };
  // Jeden wspólny status; po udanej decyzji oba przyciski są blokowane (anulowanie niczego nie blokuje).
  const status = el('span', { class: 'action-status', role: 'status' });
  const make = (label, approve) => el('button', { type: 'button', class: `ghost${approve ? ' approve' : ''}`, text: label, onclick: async () => {
    buttons.forEach((b) => { b.disabled = true; });
    status.textContent = 'Trwa…';
    try { status.textContent = await decide(approve)(); } catch (cause) { status.textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; buttons.forEach((b) => { b.disabled = false; }); }
  } });
  const buttons = [make('Zatwierdź', true), make('Odrzuć', false)].map(guard);
  return el('div', { class: 'decision' }, ...buttons, status);
}

const LEVEL_PILL = { confirmed: 'ok', probable: 'info', review: 'partial', reject: 'bad' };
const LEVEL_LABEL = { confirmed: 'Potwierdzona', probable: 'Prawdopodobna', review: 'Do sprawdzenia', reject: 'Odrzucona' };
const SOURCE_LABEL = { known: 'strona z danych (bez Brave)', osm: 'OpenStreetMap', brave: 'Brave', domain_guess: 'odgadnięta domena', manual: 'ręcznie', future_meta: 'Meta' };
/** Trwały dowód strony: poziom, punkty, źródło, adres końcowy, data i dowody (bez treści stron). */
function verificationView(v) {
  if (!v) return 'Jeszcze niezweryfikowana';
  return el('div', {},
    el('div', { class: 'badges' }, el('span', { class: `pill ${LEVEL_PILL[v.level] || ''}`, text: LEVEL_LABEL[v.level] || humanize(v.level) }),
      el('span', { class: 'sub', text: `wynik ${v.score} · ${SOURCE_LABEL[v.source] || v.source} · sprawdzono ${fmtDay(v.checked_at)}` })),
    v.url ? el('div', { class: 'sub', text: `Adres końcowy: ${bare(v.url)}` }) : null,
    v.hard && v.hard.length ? el('div', { class: 'chips', style: 'margin-top:6px' }, v.hard.map((h) => el('span', { class: 'chip yes', text: reasonLabel(h) }))) : null,
    v.blockers && v.blockers.length ? el('div', { class: 'chips', style: 'margin-top:6px' }, v.blockers.map((b) => el('span', { class: 'chip no', text: reasonLabel(b) }))) : null);
}

/* ---------- CLIENT COMMUNICATION: szkice do akceptacji człowieka; brak wysyłki ---------- */
const MSG_STATUS = { APPROVAL_STALE: ['partial', 'APPROVAL_STALE'], DRAFT: ['partial', 'Szkic'], READY_FOR_HUMAN_REVIEW: ['wait', 'Do Twojego przeglądu'], CONTENT_READY: ['ok', 'GOTOWA WIADOMOŚĆ · NIEWYSŁANA'], NEEDS_HUMAN_EXCEPTION: ['bad', 'WYMAGA CIEBIE'], OSKAR_REVIEW_REQUESTED: ['wait', 'WSTRZYMANA DO WERYFIKACJI'], APPROVED: ['ok', 'Treść zaakceptowana · niewysłana'], REJECTED: ['bad', 'Odrzucone'] };
const FIELD_PL = { 'company name': 'nazwa firmy', category: 'kategoria', location: 'lokalizacja', website: 'strona', 'audit date': 'data audytu', 'audit score': 'wynik audytu', 'findings used': 'użyte ustalenia', 'recommended service': 'zalecana usługa', package: 'pakiet', 'price from': 'cena od', facebook: 'facebook', 'before audit': 'audyt przed', 'after audit': 'audyt po' };
// Źródła intencji to nie Discovery: żadne nie jest dziś odpytywane automatycznie.
/** Jeden stan źródła wszędzie (rejestr na serwerze). Kliknięcie: co robi, dlaczego taki stan, jeden następny krok. */
function sourceCard(item, reload) {
  const status = el('span', { class: 'muted', role: 'status' });
  return el('details', { class: `integration tone-${item.tone}` },
    el('summary', {}, el('b', { text: item.label }), el('span', { class: 'integration-state', text: item.state_label })),
    el('p', {}, el('b', { text: 'Co robi: ' }), item.what),
    el('p', {}, el('b', { text: 'Dlaczego: ' }), item.why),
    item.next_step ? el('p', {}, el('b', { text: 'Następny krok: ' }), item.next_step) : null,
    el('div', { class: 'msg-actions' },
      item.link && item.state !== 'ACTIVE' ? el('a', { class: 'ghost small', href: item.link.url, target: '_blank', rel: 'noopener noreferrer', text: item.link.label }) : null,
      item.testable ? guard(el('button', { type: 'button', class: 'ghost small', text: 'TESTUJ POŁĄCZENIE', onclick: async () => {
        status.textContent = 'Sprawdzam…';
        try { await adminPost('/api/integrations/meta/test', {}); await reload(); } catch (cause) { status.textContent = cause instanceof Error ? cause.message : 'Test się nie udał'; }
      } })) : null, status));
}
async function loadIntegrations() {
  const data = await api('/api/integrations').catch(() => null);
  if (!data) return;
  const group = (name) => data.items.filter((item) => item.group === name).map((item) => sourceCard(item, loadIntegrations));
  $('sources').replaceChildren(el('span', { class: 'label', text: 'Źródła Discovery' }), ...group('discovery'),
    el('span', { class: 'label src-group', text: 'Źródła intencji (High-Intent)' }), ...group('intent'),
    el('span', { class: 'label src-group', text: 'LINKARO · funkcje profilu' }), ...group('linkaro_feature'));
  $('sources-box').hidden = false;
  $('intent-sources').replaceChildren(...group('intent'));
}
const STATE_PL = { ACTIVE: 'aktywne', 'NEEDS META CONFIG': 'czeka na konfigurację Meta', 'NEEDS PERMISSIONS': 'czeka na uprawnienia', 'NEEDS CONFIGURATION': 'czeka na konfigurację', 'READY FOR CREDENTIALS': 'czeka na klucze API', 'READY FOR CONFIGURATION': 'czeka na konfigurację', 'READY (decision)': 'czeka na decyzję', DISABLED: 'wyłączone', READY: 'gotowe', BLOCKED: 'zablokowane' };
const MSG_TITLE = { claim_profile: 'Claim profilu (EN)', website_review: 'Pierwszy kontakt (EN)', website_build: 'Pierwszy kontakt – brak strony (EN)', proposal: 'Propozycja (EN)', before_after: 'Raport przed/po (EN)', audit_report: 'Email z audytem' };
function askName(verb, what) {
  const name = (window.prompt(`${verb} „${what}”. Twoje imię (zapisane jako osoba decydująca):`, localStorage.getItem('c360-decider') || '') || '').trim();
  if (!name) throw new Error('Anulowano');
  localStorage.setItem('c360-decider', name);
  return name;
}
/**
 * EMAIL PREVIEW: dokładnie ten HTML, który dostanie nadawca (jeden renderer na serwerze), w ramce bez skryptów.
 * Ramka rozwija się na całą wiadomość; przełącznik pokazuje szerokość komputera i telefonu.
 */
function mailFrame(url, title) {
  const frame = el('iframe', { class: 'mail-iframe', sandbox: 'allow-same-origin', title, scrolling: 'no' });
  const fit = () => {
    const doc = frame.contentDocument;
    if (!doc?.body || !frame.clientWidth) return;
    frame.style.height = '0px';
    frame.style.height = `${doc.documentElement.scrollHeight + 2}px`;
  };
  frame.addEventListener('load', fit);
  if ('ResizeObserver' in window) {
    let width = 0;
    new ResizeObserver(([entry]) => { if (Math.abs(entry.contentRect.width - width) > 1) { width = entry.contentRect.width; fit(); } }).observe(frame);
  }
  frame.src = url;
  const stage = el('div', { class: 'mail-stage' }, frame);
  const views = [['DESKTOP', false], ['MOBILE', true]].map(([label, mobile]) => el('button', { type: 'button', class: 'ghost small', text: label, 'aria-pressed': String(!mobile), onclick: (event) => {
    stage.classList.toggle('is-mobile', mobile);
    views.forEach((button) => button.setAttribute('aria-pressed', String(button === event.currentTarget)));
  } }));
  return el('div', { class: 'mail-frame' },
    el('div', { class: 'mail-views' }, ...views, el('a', { class: 'mail-open', href: url, target: '_blank', rel: 'noopener', text: 'Pełny podgląd' })),
    stage);
}
/* ---------- Lejek: co klient zrobił (zapisuje człowiek; system niczego nie wysyła) ---------- */
const FUNNEL_STEPS = [
  ['first_sent', 'FIRST_CONTACT_SENT', 'Wysłałem pierwszą wiadomość', 'Pierwsza wiadomość wysłana'],
  ['audit_requested', 'AUDIT_REQUESTED', 'Klient chce audyt', 'Klient poprosił o audyt'],
  ['audit_sent', 'AUDIT_SENT', 'Wysłałem audyt', 'Audyt wysłany'],
  ['proposal_requested', 'PROPOSAL_REQUESTED', 'Klient poprosił o propozycję', 'Klient poprosił o propozycję'],
];
function funnelBar(r) {
  if (!r.lead) return null;
  const f = r.funnel || {};
  const steps = r.contact.website ? FUNNEL_STEPS : FUNNEL_STEPS.filter(([field]) => field === 'first_sent' || field === 'proposal_requested');
  const next = steps.find(([field]) => !f[field]);
  const done = steps.filter(([field]) => f[field]).map(([field, , , label]) => el('li', { text: `${label} · ${fmtDay(f[field])}` }));
  const manual = Boolean(next && next[0].endsWith('_sent'));
  const label2 = manual ? 'Oznacz jako wysłane ręcznie' : next?.[2];
  // Pierwszy e-mail wysyła system (po spełnieniu bramek): nie ma dla niego ręcznego „wysłałem”.
  const parts = next && !(next[0] === 'first_sent' && r.contact.email) ? actionButton(label2, async () => {
    await postAction(r.key, 'funnel', { event: next[1], by: askName(label2.toUpperCase(), r.name.legal || r.name.trading || r.key) });
    load();
    openDrawer(r.key, 'communication');
    return 'Zapisano';
  }) : [];
  return el('div', { class: 'card funnel' },
    el('p', {}, el('b', { text: 'Teraz: ' }), r.next_action.action),
    done.length ? el('ul', {}, done) : el('p', { class: 'muted', text: 'Nic jeszcze nie wysłano.' }),
    el('p', { class: 'sub', text: funnelNext(f) }),
    el('p', { class: 'sub', text: f.proposal_requested ? 'Klient poprosił o propozycję: cena może być mu pokazana.' : 'Cena jest wewnętrzna: klient zobaczy ją dopiero, gdy poprosi o propozycję.' }),
    // Fakt wysyłki to nie decyzja: ręczne oznaczenie tylko jako akcja dodatkowa.
    !next || !parts.length ? null : manual ? el('details', { class: 'more-actions' }, el('summary', { text: 'Więcej / akcje ręczne' }),
      el('p', { class: 'muted', text: 'Tylko jeśli wysłałeś tę wiadomość poza systemem.' }), el('div', { class: 'msg-actions' }, ...parts))
      : el('div', { class: 'msg-actions' }, ...parts),
    holdButtons(r));
}
const funnelNext = (f) => (f.proposal_requested ? 'Dalej: po akceptacji klienta powstaje umowa (sekcja „Umowa”).'
  : f.audit_sent ? 'Dalej: czekamy na odpowiedź klienta. Jeśli poprosi o propozycję, system ją przygotuje.'
    : f.audit_requested ? 'Dalej: email z audytem jest przygotowany i czeka na wysłanie.'
      : f.first_sent ? 'Dalej: czekamy na odpowiedź klienta. Jeśli chce audyt, system przygotuje email z audytem.'
        : 'Dalej: po wysłaniu system czeka na odpowiedź klienta.');
/** „Odrzuć” i „Usuń rekord”: działają także przy wyłączonym kontakcie. Nic nie jest kasowane z bazy. */
function removalBox(r) {
  const name = r.name.trading || r.name.legal || r.key;
  const act = (label, action, confirmText) => actionButton(label, async () => {
    const payload = { action };
    if (action === 'DELETED') {
      const typed = window.prompt(`Usuwasz rekord „${name}” z Company 360. Aby potwierdzić, przepisz nazwę:`);
      if (typed === null) return 'Anulowano';
      payload.confirm_name = typed;
    } else if (confirmText && !window.confirm(confirmText)) return 'Anulowano';
    await postAction(r.key, 'removal', { ...payload, by: askName(label, name) });
    load();
    await openDrawer(r.key);
    return 'Zapisane';
  });
  return el('section', { class: 'removal' }, el('h3', { text: 'Zarządzanie rekordem' }),
    el('p', { class: 'muted', text: r.removed ? `${r.removed === 'REJECTED' ? 'Odrzucona' : 'Usunięta'}. Historia i tożsamość zostają.`
      : '„Odrzuć firmę” zdejmuje ją z aktywnej sprzedaży (to nie to samo co odrzucenie leada). „Usuń rekord” służy tylko do błędnych, testowych i bezwartościowych wpisów. Jedno i drugie można cofnąć.' }),
    el('div', { class: 'msg-actions' }, ...(r.removed ? act('Przywróć', 'RESTORED') : [...act('Odrzuć firmę', 'REJECTED', `Odrzucić „${name}”? Zniknie z aktywnych.`), ...act('Usuń rekord', 'DELETED')])));
}
function holdButtons(r) {
  const hold = (label, value, prompt) => actionButton(label, async () => {
    await postAction(r.key, 'hold', { hold: value, by: askName(prompt, r.name.legal || r.name.trading || r.key) });
    load();
    return 'Zapisane';
  });
  return el('div', { class: 'msg-actions' }, ...hold('Nie kontaktuj', 'DO_NOT_CONTACT', 'NIE KONTAKTUJ'), ...hold('Odłóż', 'DEFERRED', 'ODŁÓŻ NA 7 DNI'));
}
/** Skąd dane z Facebooka. Ręczne potwierdzenie źródła to nie weryfikacja Meta i nie jest zgodą odbiorcy. */
function provenanceLine(r) {
  if (r.facebook_provenance !== 'MANUAL_SOURCE_CONFIRMED') return null;
  return el('p', { class: 'muted', text: 'Źródło: dane przepisane z tego profilu (MANUAL SOURCE CONFIRMED). To nie jest weryfikacja Meta ani zgoda odbiorcy.' });
}
/** Messenger: system przygotowuje tekst, Oskar wysyła go sam. Nic tu nie wysyła. */
function facebookCard(r, m) {
  // Bez zgody nie ma czego kopiować ani otwierać: pokazujemy tylko powód.
  // Zgodność nie dopuszcza kontaktu: pokazujemy przygotowaną treść do podglądu, bez kopiowania i otwierania Facebooka.
  if (m.consent_blocked) {
    const preview = el('textarea', { class: 'mail-body', rows: '10', readonly: true, 'aria-label': 'Podgląd wiadomości na Messengera (niegotowa do kontaktu)' });
    preview.value = m.text;
    return el('article', { class: 'mail' },
      el('header', { class: 'mail-head' }, el('div', {}, el('strong', { text: 'FACEBOOK · WIADOMOŚĆ PRZYGOTOWANA' }), el('div', { class: 'sub brand-line', text: 'MARKA: TIDYROW · NIEGOTOWA DO KONTAKTU' })), el('span', { class: 'pill', text: 'NIEGOTOWA DO KONTAKTU' })),
      el('p', { class: 'mail-note', text: m.note }),
      provenanceLine(r),
      preview,
      el('p', { class: 'muted', text: 'Kopiowanie i otwarcie Facebooka odblokuje dopuszczenie zgodności. Nie obchodzimy tej blokady.' }));
  }
  const sent = m.status === 'APPROVED';
  const status = el('span', { class: 'action-status', role: 'status' });
  const body = el('textarea', { class: 'mail-body', rows: '10', maxlength: '8000', readonly: true, 'aria-label': 'Wiadomość na Messengera (EN)' });
  body.value = m.text;
  const run = (fn) => async () => { status.textContent = 'Trwa…'; try { status.textContent = await fn(); } catch (cause) { status.textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; } };
  const button = (text, onclick) => el('button', { type: 'button', class: 'ghost', text, onclick });
  const reload = async () => { load(); await openDrawer(r.key, 'communication'); };
  const link = /^https?:\/\//i.test(r.contact.facebook || '') ? r.contact.facebook : `https://${r.contact.facebook}`;
  const edit = button('Edytuj', () => { body.readOnly = false; body.focus(); edit.hidden = true; save.hidden = false; });
  const save = guard(el('button', { type: 'button', class: 'ghost', text: 'Zapisz', hidden: true, onclick: run(async () => {
    await postAction(r.key, `messages/${m.kind}`, { action: 'edit', subject: m.subject, text: body.value });
    await reload();
    return 'Zapisano.';
  }) }));
  const reply = el('textarea', { class: 'mail-body', rows: '4', maxlength: '8000', placeholder: 'Wklej albo streść odpowiedź klienta', 'aria-label': 'Odpowiedź z Messengera' });
  return el('article', { class: 'mail' },
    el('header', { class: 'mail-head' }, el('div', {}, el('strong', { text: sent ? 'FACEBOOK · WYSŁANE RĘCZNIE' : 'FACEBOOK MESSAGE READY' }), el('div', { class: 'sub brand-line', text: 'MARKA: TIDYROW · wysyłasz sam w Messengerze' })),
      el('span', { class: `pill ${sent ? 'ok' : ''}`, text: sent ? 'CZEKA NA ODPOWIEDŹ' : 'DO WYSŁANIA RĘCZNIE' })),
    m.note ? el('p', { class: 'mail-note', text: m.note }) : null,
    provenanceLine(r),
    sent ? null : stoppedNote(),
    body,
    sent ? el('p', { class: 'muted', text: `Oznaczył(a): ${m.decided_by || '–'}${m.decided_at ? ` · ${fmtDay(m.decided_at)}` : ''}. MANUAL RESPONSE CHECK: system nie widzi Messengera.` })
      : el('p', { class: 'muted', text: 'Przepisy o marketingu dotyczą też wiadomości na Facebooku: do osoby lub sole tradera bez zgody nie wolno. Sprawdź „Kwalifikacja do kontaktu”.' }),
    el('div', { class: 'msg-actions' },
      sent ? null : button('Podgląd', () => { body.scrollIntoView({ block: 'center' }); body.select(); }),
      button('Kopiuj wiadomość', run(async () => { await navigator.clipboard.writeText(body.value); return 'Skopiowano.'; })),
      el('a', { class: 'ghost', href: link, target: '_blank', rel: 'noopener noreferrer', text: 'Otwórz Facebook' }),
      sent || m.status !== 'CONTENT_READY' ? null : guard(el('button', { type: 'button', class: 'ghost approve', text: 'Oznacz jako wysłane', onclick: run(async () => {
        if (!window.confirm('Czy ta wiadomość została już wysłana w Messengerze?')) return '';
        await postAction(r.key, 'funnel', { event: 'FIRST_CONTACT_SENT', by: 'Oskar' });
        await reload();
        return 'Zapisano: wysłane ręcznie.';
      }) })),
      sent ? null : edit, sent ? null : save),
    sent ? el('div', {}, reply, el('div', { class: 'msg-actions' }, guard(button('Zapisz odpowiedź (RESPONSE RECEIVED)', run(async () => {
      await postAction(r.key, 'facebook-reply', { text: reply.value });
      await reload();
      return 'Zapisano odpowiedź.';
    }))))) : holdButtons(r),
    status);
}
/** Firma bez strony: pięć faktów i jeden kanał, bez pakietów i cen. */
function noSiteSummary(r, msgs) {
  const first = msgs.messages.find((m) => m.kind === 'website_build');
  const rows = [['STRONA WWW', 'Nie znaleziono'], ['EMAIL', r.contact.email ? 'Dostępny' : 'Brak'], ['FACEBOOK', r.contact.facebook ? 'Dostępny' : 'Brak'], ['OPPORTUNITY', 'Nowa strona WWW'],
    ['KANAŁ KONTAKTU', first?.channel === 'facebook_manual' ? 'Facebook ręcznie' : r.contact.email ? 'Email' : 'brak kanału pisemnego'],
    ['WIADOMOŚĆ', !first ? 'brak' : first.status === 'NEEDS_HUMAN_EXCEPTION' ? 'wyjątek' : first.status === 'APPROVED' ? 'wysłana / zaakceptowana' : first.status === 'CONTENT_READY' ? 'gotowa' : 'przygotowywana']];
  return el('dl', { class: 'no-site' }, ...rows.flatMap(([name, value]) => [el('dt', { text: name }), el('dd', { text: value })]));
}
function messageCard(r, m, recipient, current, preview = false) {
  if (m.channel === 'facebook_manual') return facebookCard(r, m);
  const [pillClass, pillText] = MSG_STATUS[m.status] || ['', m.status];
  const decided = m.status === 'APPROVED' || m.status === 'REJECTED';
  const linkaro = m.kind === 'claim_profile';
  const status = el('span', { class: 'action-status', role: 'status' });
  const htmlUrl = `/api/company360/${encodeURIComponent(r.key)}/messages/${m.kind}/html`;
  const frame = mailFrame(htmlUrl, `Email preview: ${m.subject}`);
  const subject = el('input', { class: 'mail-subject', type: 'text', value: m.subject, maxlength: '200', 'aria-label': 'Temat (EN)' });
  const body = el('textarea', { class: 'mail-body', rows: '14', maxlength: '8000', 'aria-label': 'Treść wiadomości (EN)' });
  body.value = m.text;
  const editor = el('div', { class: 'mail-editor', hidden: true }, subject, body);
  const run = (fn) => async () => {
    buttons.forEach((b) => { b.disabled = true; });
    status.textContent = 'Trwa…';
    try { status.textContent = await fn(); } catch (cause) { status.textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; buttons.forEach((b) => { b.disabled = false; }); }
  };
  const reopen = () => (preview ? openPreview(r.key, m.kind) : openDrawer(r.key, 'communication'));
  const save = async () => {
    await postAction(r.key, `messages/${m.kind}`, { action: 'edit', subject: subject.value, text: body.value });
    load();
    loadMessageQueue();
    await reopen();
    return 'Zapisano. System sprawdził treść.';
  };
  const decide = (approve) => async () => {
    if (approve && m.kind === 'proposal' && !window.confirm(PROPOSAL_WARNING)) return 'Anulowano';
    const name = askName(approve ? 'ZATWIERDŹ' : 'ODRZUĆ', MSG_TITLE[m.kind] || m.title);
    await postAction(r.key, `messages/${m.kind}`, { action: approve ? 'approve' : 'reject', decided_by: name });
    load();
    return approve ? (m.kind === 'proposal' ? 'Zatwierdzono. Wyjdzie, gdy pozwoli Control Center.' : 'Zatwierdzono. Nic nie wysłano: outreach to osobny krok.') : 'Odrzucono.';
  };
  const editBtn = el('button', { type: 'button', class: 'ghost', text: 'Edytuj', onclick: () => {
    editor.hidden = !editor.hidden;
    frame.hidden = !editor.hidden;
    saveBtn.hidden = editor.hidden;
    editBtn.textContent = editor.hidden ? 'Edytuj' : 'Anuluj edycję';
  } });
  const saveBtn = el('button', { type: 'button', class: 'ghost', text: 'Zapisz', hidden: true, onclick: run(save) });
  const needsRevision = m.review && m.review.verdict === 'NEEDS_REVISION';
  const approveBtn = el('button', { type: 'button', class: 'ghost approve', text: m.kind === 'proposal' ? 'Akceptuję zakres i cenę' : 'Zatwierdź', disabled: Boolean((m.note && m.status === 'DRAFT') || needsRevision), title: needsRevision ? 'Communication Review: wymaga poprawek' : '', onclick: run(decide(true)) });
  const applyRevised = async () => {
    await postAction(r.key, `messages/${m.kind}`, { action: 'edit', subject: m.review.revised.subject, text: m.review.revised.text });
    load();
    return 'Zastosowano poprawioną wersję. Gotowe do Twojej decyzji.';
  };
  const reviseBtn = needsRevision && m.review.revised ? el('button', { type: 'button', class: 'ghost approve', text: 'Zastosuj poprawioną wersję', onclick: run(applyRevised) }) : null;
  if (reviseBtn) guard(reviseBtn);
  const rejectBtn = el('button', { type: 'button', class: 'ghost', text: 'Odrzuć wiadomość', onclick: run(decide(false)) });
  [saveBtn, approveBtn, rejectBtn].forEach(guard);
  if (linkaro) { approveBtn.disabled = true; approveBtn.title = 'Treść LINKARO: review i zgoda odbywają się w LINKARO'; }
  const contentReady = m.status === 'CONTENT_READY' && m.kind !== 'proposal';
  const exception = m.status === 'NEEDS_HUMAN_EXCEPTION';
  // Gotowa albo wyjątkowa wiadomość: tylko Edytuj / Nie kontaktuj / Odłóż. Zgoda na zakres i cenę propozycji to osobna decyzja handlowa.
  const noApprove = contentReady || linkaro || (exception && m.kind !== 'proposal');
  const buttons = decided ? [] : [reviseBtn, editBtn, saveBtn, noApprove ? null : approveBtn, linkaro || contentReady || exception ? null : rejectBtn].filter(Boolean);
  // Pierwszy kontakt z oknem 24 h: bez „Zatwierdź”; akcje zależą od stanu okna.
  const win = m.window;
  const quiet = win && ['OPTIONAL_OSKAR_REVIEW', 'READY_FOR_QUEUE', 'SKIPPED'].includes(win.state);
  // Zwolnienie: po przeliczeniu bramek na serwerze panel zamyka się sam; przy blokerze zostaje otwarty z powodem.
  const reviewAction = (action, label) => guard(el('button', { type: 'button', class: 'ghost approve', text: label, onclick: run(async () => {
    const result = await postAction(r.key, `messages/${m.kind}`, { action, decided_by: 'Oskar' });
    load();
    await loadMessageQueue();
    if (action === 'release') {
      const after = result.message?.window;
      if (after?.state !== 'READY_FOR_QUEUE') throw new Error(`NIE MOŻNA JESZCZE ZWOLNIĆ. Powód: ${after?.reason ?? 'system nie potwierdził wiadomości'}`);
      closeDrawer();
      return '';
    }
    await reopen();
    return 'Wstrzymana do Twojej weryfikacji.';
  }) }));
  const windowButtons = !win ? null : quiet
    ? [preview ? null : el('button', { type: 'button', class: 'ghost', text: 'Podgląd', onclick: (event) => { const box = event.target.closest('article').querySelector('.mail-preview'); box.open = true; box.scrollIntoView({ block: 'start' }); } }), editBtn, saveBtn, win.state === 'SKIPPED' ? null : reviewAction('request_review', 'Do weryfikacji')].filter(Boolean)
    : win.state === 'BLOCKED' ? [] : [editBtn, saveBtn, win.can_release ? reviewAction('release', 'Zwolnij do wysyłki') : null].filter(Boolean);
  const windowText = !win ? null : win.state === 'SKIPPED' ? `NIE MOŻNA JESZCZE ZWOLNIĆ. Powód: ${win.reason}` : win.reason && quiet ? win.reason
    : win.state === 'OPTIONAL_OSKAR_REVIEW' ? `SYSTEM SPRAWDZIŁ ✓ · Opcjonalna weryfikacja: ${timeLeft(win.deadline)}. Nie musisz nic klikać.`
    : win.state === 'READY_FOR_QUEUE' ? 'SYSTEM SPRAWDZIŁ ✓ · W kolejce, niewysłana. Wyjdzie dopiero, gdy pozwolą wszystkie warunki (kontakt, auto-send, zgodność, nadawca, godziny, dostępność).'
      : win.state === 'OSKAR_REVIEW_REQUESTED' ? 'Wstrzymana na Twoją prośbę. Nie przejdzie dalej, dopóki jej nie zwolnisz.' : win.reason;
  const holds = decided || linkaro ? null : quiet || preview ? el('details', { class: 'more' }, el('summary', { text: 'Więcej' }), holdButtons(r)) : holdButtons(r);
  // Kolejność na karcie: dlaczego → wiadomość taka, jaką zobaczy klient → kontrola → status → następny krok.
  const ready = m.status === 'CONTENT_READY' || m.status === 'APPROVED';
  const why = preview ? [] : [el('h4', { text: 'Dlaczego kontaktujemy' }), el('p', { class: 'mail-why', text: m.reason }),
    el('div', { class: 'chips' }, m.data_used.map((d) => el('span', { class: 'chip', title: d.field, text: `${FIELD_PL[d.field] || d.field}: ${d.value}` })))];
  return el('article', { class: 'mail' },
    el('header', { class: 'mail-head' }, el('div', {}, el('strong', { text: MSG_TITLE[m.kind] || m.title }),
      el('div', { class: 'sub brand-line', text: linkaro ? 'MARKA: LINKARO · tylko podgląd, niewysyłalne' : 'MARKA: TIDYROW · nadawca hello@tidyrow.co.uk' })), el('span', { class: `pill ${pillClass}`, text: pillText })),
    ...why,
    m.note ? el('p', { class: exception ? 'mail-note mail-exception' : 'mail-note', text: m.note }) : null,
    ready && !linkaro ? stoppedNote() : null,
    windowText ? el('p', { class: 'mail-state window-state' }, el('b', { text: windowText })) : null,
    el('details', { class: 'mail-preview', open: preview || (current && !quiet) || exception ? '' : null }, el('summary', { text: 'Email preview (wersja dla klienta, EN)' }),
      el('p', { class: 'mail-to' }, el('b', { text: 'Od: ' }), linkaro ? 'LINKARO' : 'Oskar · Tidyrow <hello@tidyrow.co.uk>', el('br'), el('b', { text: 'Do: ' }), linkaro ? '–' : recipient || 'brak potwierdzonego e-maila', el('br'), el('b', { text: 'Temat: ' }), m.subject),
      frame, editor),
    reviewBlock(m),
    el('p', { class: 'mail-state' }, el('b', { text: 'Status: ' }), ready ? 'GOTOWA WIADOMOŚĆ · NIEWYSŁANA' : exception ? 'SYSTEM NIE JEST PEWNY · NIEWYSŁANA' : m.status === 'REJECTED' ? 'ODRZUCONA' : 'SZKIC · NIEWYSŁANA'),
    current && !preview ? el('p', { class: 'mail-state' }, el('b', { text: 'Następny krok: ' }), r.next_action.action) : null,
    decided
      ? el('p', { class: 'muted mail-decided', text: `${m.status === 'APPROVED' ? 'Treść zaakceptował(a)' : 'Odrzucił(a)'}: ${m.decided_by || '–'}${m.decided_at ? ` · ${fmtDay(m.decided_at)}` : ''}. Niewysłane.` })
      : el('div', { class: 'decision' }, ...(windowButtons || buttons), holds, status));
}
/* ---------- Communication Review (liczony na serwerze; nic nie zatwierdza i nic nie wysyła) ---------- */
const CHECK_CLASS = { PASS: 'ok', WARN: 'warn', FAIL: 'bad' };
/** Ile zostało z opcjonalnych 24 h. */
const timeLeft = (deadline) => { const minutes = Math.max(0, Math.round((Date.parse(deadline) - Date.now()) / 60_000)); return `${Math.floor(minutes / 60)} h ${minutes % 60} min`; };
function reviewBlock(m) {
  const rv = m.review;
  if (!rv) return null;
  const ok = rv.verdict === 'READY_FOR_OSKAR_REVIEW' && rv.cold_mail_risk === 'LOW';
  const problems = rv.checks.filter((c) => c.status !== 'PASS').flatMap((c) => c.problems).slice(0, 6);
  return el('section', { class: `review ${ok ? 'review-ok' : 'review-bad'}` },
    el('div', { class: 'review-head' }, el('strong', { text: 'Communication Review' }), el('span', { class: `pill ${ok ? 'ok' : 'bad'}`, text: ok ? '✓ PASS' : 'NIE PRZESZŁA' })),
    ok ? null : el('div', { class: 'review-why' }, el('ul', {}, problems.map((p) => el('li', { text: p })))));
}
function offerPanel(msgs) {
  const o = msgs.offer;
  const p = msgs.pricing;
  if (!o) return null;
  return el('section', { class: 'offer-panel' },
    o ? el('div', { class: 'offer-stage' },
      el('span', { class: 'muted', text: 'Etap oferty' }), el('strong', { text: o.label }), el('p', { class: 'sub', text: o.next }),
      el('ol', { class: 'offer-steps' }, [
        ['Szkic oferty gotowy', o.steps.draft], ['Communication Review passed', o.steps.review_passed], ['Contact details ready', o.steps.contact_ready],
        ['Ready for Oskar review', o.steps.ready_for_damian], ['Oferta zatwierdzona', o.steps.approved], ['Ready for contact (zablokowane)', o.steps.ready_for_contact],
      ].map(([step, ok]) => el('li', { class: ok ? 'done' : 'todo', text: `${ok ? '✓' : '·'} ${step}` })))) : null,
    p ? el('div', { class: 'price-model' },
      el('div', {}, el('span', { class: 'muted', text: 'Cena standardowa' }), el('strong', { text: `Tidyrow ${p.package_name.replace(/^Tidyrow\s+/, '')} od ${money(p.standard_price)}` }), el('div', { class: 'sub', text: p.price_basis })),
      el('div', {}, el('span', { class: 'muted', text: p.label }), el('strong', { text: 'nie wybrano' }), el('div', { class: 'sub', text: 'Polityka cenowa nie ustalona: stawka wprowadzająca zablokowana (manual override wymagany).' })),
      el('div', {}, el('span', { class: 'muted', text: 'Wycena zakresu (Pricing Engine)' }), el('strong', { text: p.estimated_scope_cost ? money(p.estimated_scope_cost) : '–' }),
        el('div', { class: 'sub', text: p.headroom ? `Różnica do ceny standardowej: ${money(p.headroom.gbp)} (${p.headroom.percent}%). To wartość prac w cenniku, nie Twój koszt – marża nieznana.` : 'Brak wyceny zakresu (bez kompletnego audytu).' })),
      el('details', { class: 'founding' }, el('summary', { text: `${p.programme.label} – model (nieaktywny)` }),
        el('ol', {}, p.programme.flow.map((s) => el('li', { text: s }))),
        el('p', { class: 'sub', text: 'Zgoda na case study: nigdy domniemana – osobna, pisemna zgoda klienta. Warunki: wzór 07 Founding Client Addendum (po przeglądzie prawnym). W komunikacji tylko „Introductory Project Rate” / „Founding Client Programme”, nigdy „sale”, „discount”, „% off”.' }))) : null);
}
function communicationView(r, msgs) {
  if (!msgs) return el('p', { class: 'note', text: 'Szkice wiadomości są teraz niedostępne.' });
  if (!msgs.messages.length) return el('p', { class: 'note', text: 'Z obecnych danych nie da się jeszcze przygotować wiadomości (brak profilu LINKARO, audytu lub potwierdzonego braku strony).' });
  // Najpierw wiadomość bieżącego etapu, w całości; reszta zwinięta. LINKARO to osobna ścieżka.
  const held = r.opportunity?.waiting ? el('p', { class: 'note warn', text: `Keep for later: ${r.next_action.why} Wiadomość jest przygotowana, ale nie rozpoczynamy teraz nowej rozmowy.` }) : null;
  const f = r.funnel || {};
  const kinds = f.proposal_requested ? ['proposal'] : f.audit_requested ? ['audit_report'] : ['website_review', 'website_build'];
  const current = msgs.messages.find((m) => kinds.includes(m.kind));
  const claim = msgs.messages.find((m) => m.kind === 'claim_profile');
  const others = msgs.messages.filter((m) => m !== current && m !== claim);
  const stageName = { website_review: 'Pierwszy kontakt', website_build: 'Pierwszy kontakt', audit_report: 'Email z audytem', proposal: 'Propozycja' };
  const sentAt = current && { website_review: f.first_sent, website_build: f.first_sent, audit_report: f.audit_sent }[current.kind];
  const state = !current ? 'brak wiadomości' : sentAt ? `SENT (oznaczone ręcznie) · ${fmtDay(sentAt)}`
    : current.status === 'CONTENT_READY' || current.status === 'APPROVED' ? 'GOTOWA · NIEWYSŁANA' : 'WYMAGA CIEBIE · NIEWYSŁANA';
  return [
    held,
    !r.contact.website && r.lead ? noSiteSummary(r, msgs) : null,
    el('div', { class: 'card brand-status' },
      el('p', {}, el('b', { text: 'TIDYROW ' }), r.contact.website ? `· Audit: ${r.audit && r.audit.score != null ? 'COMPLETE' : 'PENDING'} ` : '· Nowa strona (audyt niepotrzebny) ',
        current ? `· ${stageName[current.kind]}: ${state}` : '')),
    current ? messageCard(r, current, msgs.recipient, true) : null,
    funnelBar(r),
    conversationView(r),
    eligibilityBox(r),
    f.proposal_requested ? offerPanel(msgs) : null,
    others.length ? el('details', { class: 'other-msgs' }, el('summary', { text: `Pozostałe wiadomości (${others.length})` }),
      ...others.map((m) => messageCard(r, m, msgs.recipient, false))) : null,
    el('p', { class: 'muted comm-lead', text: 'Wiadomości do klienta są po angielsku. Jakość treści sprawdza system; nic nie jest wysyłane (outreach STOP, auto_send wyłączony).' }),
  ];
}

/* ---------- Umowa → dostęp → projekt: każde działanie to ręczny zapis (nic nie jest wysyłane ani podpisywane przez system) ---------- */
const CONTRACT_PL = { CLIENT_INTERESTED: 'Klient zainteresowany', AGREED_SCOPE: 'Zakres uzgodniony (SOW zamrożony)', CONTRACT_DRAFT: 'Szkic umowy', HUMAN_LEGAL_REVIEW: 'Umowa do Twojego przeglądu',
  CONTRACT_APPROVED_FOR_CLIENT: 'Zatwierdzona dla klienta', CLIENT_ACCEPTED: 'Zaakceptowana przez klienta', CONTRACT_REJECTED: 'Odrzucona' };
const ONBOARDING_PL = { DEPOSIT_DUE: 'czekamy na zaliczkę 30%', ACCESS_REQUIRED: 'wymagany dostęp', ACCESS_READY: 'dostęp gotowy, brak backupu', BACKUP_READY: 'backup gotowy', PROJECT_READY: 'projekt gotowy do startu' };
const PROJECT_PL = { PROJECT_READY: 'gotowy do startu', WORK_IN_PROGRESS: 'prace w toku', WORK_COMPLETED: 'prace wykonane – czas na re-audyt', RE_AUDIT: 're-audyt',
  BEFORE_AFTER: 'przed/po gotowe', CLIENT_IMPROVEMENT_REPORT_READY: 'raport poprawy zatwierdzony' };
const ACCESS_PL = { website: 'Dostęp do strony', hosting: 'Hosting', repository: 'Repozytorium', dns: 'DNS', analytics: 'Analytics', backup: 'Backup / punkt powrotu', scope: 'Zakres potwierdzony przed startem' };
const ACCESS_STATUS_PL = { required: 'wymagany', not_required: 'niepotrzebny', requested: 'poproszono', granted: 'przyznany', confirmed: 'potwierdzony', revoked: 'odebrany' };
const MEASURE_PL = { improved: 'poprawa', unchanged: 'bez zmian', worse: 'pogorszenie', not_measured: 'niezmierzone', not_measurable: 'poza audytem (potwierdź ręcznie)' };

function contractStep(r, label, action, ask, hint) {
  const [button, status] = actionButton(label, async () => {
    const extra = ask ? ask() : {};
    const by = askName(`${label.toUpperCase()} dla`, r.name.legal || r.name.trading || r.key);
    const out = await postAction(r.key, `contract/${action}`, { by, ...extra });
    load();
    openDrawer(r.key, 'contract');
    return `Zapisano${out.state ? `: ${CONTRACT_PL[out.state] || out.state}` : ''}`;
  });
  return el('div', { class: 'decision' }, button, status, hint ? el('span', { class: 'muted hint', text: hint }) : null);
}
const askText = (question, value = '') => {
  const out = window.prompt(question, value);
  if (out === null) throw new Error('Anulowano');
  return out.trim();
};
const askInt = (question, value) => {
  const n = Number(askText(question, value === undefined ? '' : String(value)));
  if (!Number.isInteger(n)) throw new Error('Podaj liczbę całkowitą');
  return n;
};
function accessRow(r, item) {
  const select = el('select', { 'aria-label': `Status: ${ACCESS_PL[item.item]}` },
    el('option', { value: '', text: item.status ? `— ${ACCESS_STATUS_PL[item.status]} —` : '— wybierz —' }),
    ...(item.item === 'backup' || item.item === 'scope' ? ['required', 'confirmed'] : Object.keys(ACCESS_STATUS_PL)).map((value) => el('option', { value, text: ACCESS_STATUS_PL[value] })));
  const [button, status] = actionButton('Zapisz', async () => {
    if (!select.value) throw new Error('Wybierz status');
    const note = askText('Notatka (opcjonalnie). NIE wpisuj haseł, loginów ani tokenów – system je odrzuci.');
    const by = askName(`${ACCESS_PL[item.item].toUpperCase()}: ${ACCESS_STATUS_PL[select.value]} dla`, r.name.legal || r.key);
    await postAction(r.key, 'contract/access', { by, item: item.item, status: select.value, ...(note ? { note } : {}) });
    load();
    openDrawer(r.key, 'contract');
    return 'Zapisano';
  });
  const ok = ['granted', 'confirmed', 'not_required'].includes(item.status);
  return el('li', { class: `access-row ${ok ? 'ok' : 'wait'}` },
    el('span', { class: 'access-name', text: `${ok ? '✓' : '○'} ${ACCESS_PL[item.item]}` }),
    el('span', { class: 'pill', text: item.status ? ACCESS_STATUS_PL[item.status] : 'nieustalony' }),
    item.suggested && !item.status ? el('span', { class: 'muted hint', text: `sugestia: ${ACCESS_STATUS_PL[item.suggested]}` }) : null,
    select, button, status);
}
const LEGAL_PL = {
  DRAFT: 'Szkic po uwagach solicitora', READY_FOR_LEGAL_REVIEW: 'Oczekuje na przegląd prawny', LEGAL_REVIEW_IN_PROGRESS: 'U solicitora',
  LEGAL_CHANGES_REQUIRED: 'Solicitor wymaga poprawek', READY_FOR_OSKAR_APPROVAL: 'Sprawdzone – czeka na Twoją zgodę',
  LEGAL_TEMPLATE_APPROVED: 'Zatwierdzony', SUPERSEDED: 'Zastąpiony',
};
/* ---------- Standardowy wzór: jeden przegląd prawny dla wzoru, nie dla każdej umowy ---------- */
function templateStep(label, action, fields) {
  return actionButton(label, async () => {
    const by = askName(label.toUpperCase(), 'standardowy wzór');
    await adminPost(`/api/contracts/template/${action}`, { by, ...(typeof fields === 'function' ? fields() : fields) });
    loadLibrary();
    return 'Zapisano';
  });
}
function templateRow(title, doc) {
  const base = { document: doc.document, version: doc.hash };
  const actions = [];
  if (doc.status === 'DRAFT') actions.push(...templateStep('Nowa wersja gotowa do przeglądu', 'ready', base));
  if (doc.status === 'READY_FOR_LEGAL_REVIEW') actions.push(...templateStep('Zapisz: przekazane solicitorowi', 'sent', base));
  if (doc.status === 'READY_FOR_LEGAL_REVIEW' || doc.status === 'LEGAL_REVIEW_IN_PROGRESS') {
    actions.push(...templateStep('Zapisz opinię solicitora', 'result', () => ({ ...base,
      solicitor: askText('Solicitor / kancelaria:'), review_date: askText('Data przeglądu (RRRR-MM-DD):'),
      result: window.confirm('Czy solicitor ZAAKCEPTOWAŁ ten wzór? OK = tak, Anuluj = wymaga poprawek') ? 'APPROVED' : 'CHANGES_REQUIRED', notes: window.prompt('Uwagi (opcjonalnie):') || undefined })));
  }
  if (doc.status === 'READY_FOR_OSKAR_APPROVAL') actions.push(...templateStep('Zatwierdzam ten wzór', 'approve', base));
  return el('li', { class: doc.status === 'LEGAL_TEMPLATE_APPROVED' ? 'ok' : 'wait' }, el('b', { text: title }), el('div', { class: 'sub', text: `${LEGAL_PL[doc.status]} · #${doc.hash}` }), ...actions);
}
async function templateCard() {
  const t = await api('/api/contracts/template');
  const docs = t.documents;
  const text = el('pre', { class: 'contract-text' });
  return el('div', { class: 'card legal' },
    el('div', { class: 'rec', text: 'STANDARDOWY WZÓR TIDYROW' }),
    el('p', {}, el('b', { text: 'Status: ' }), el('span', { class: `pill ${t.active ? 'ok' : 'warn'}`, text: t.active ? 'ACTIVE' : 'DRAFT' }), ` · ${t.name}`),
    el('p', { class: 'sub', text: t.active ? 'Standardowy wzór zatwierdzony do generowania umów.' : 'Bazowy wzór oczekuje na jednorazowy przegląd prawny.' }),
    t.legal_entity.status === 'NEEDS_OSKAR' ? el('p', { class: 'note', text: `TIDYROW LEGAL ENTITY DETAILS = NEEDS OSKAR: ${t.legal_entity.needed.join(', ')}. Finalna umowa jest zablokowana; audyty, leady i wiadomości działają.` }) : null,
    el('ul', { class: 'report' }, templateRow('Simple Service Agreement', docs.contract), templateRow('Improvement Commitment (opcjonalny)', docs.commitment)),
    el('details', { ontoggle: async (event) => { if (event.target.open && !text.textContent) text.textContent = (await api('/api/contracts/template/text')).text; } },
      el('summary', { text: 'Treść wzoru (EN)' }), text),
    el('details', {}, el('summary', { text: 'Historia' }),
      [docs.contract, docs.commitment].flatMap((d) => d.history).map((h) => el('p', { class: 'sub', text: `${fmtDay(h.created_at)} · ${h.document} #${h.version_hash} · ${h.action}${h.result ? ` ${h.result}` : ''} · ${h.decided_by}` }))));
}
const OUTREACH_PL = {
  DRAFT: 'Szkic – brak potwierdzonego kontaktu', CONTACT_READY: 'Czeka na Twoją decyzję', COMPLIANCE_REVIEW_REQUIRED: 'Czeka na akceptację polityki lub przegląd',
  APPROVED_FOR_CONTACT: 'Zatwierdzone – niewysłane', APPROVAL_STALE: 'APPROVAL_STALE – treść lub dane się zmieniły', READY_FOR_QUEUE: 'Gotowe do kolejki', SCHEDULED: 'Zaplanowane', SENDING: 'Wysyłanie',
  SENT: 'Wysłane – czeka na odpowiedź', DELIVERY_UNCERTAIN: 'Dostarczenie niepewne – sprawdź ręcznie', FAILED: 'Nieudane', REPLIED: 'Odpowiedź – Twój ruch', SUPPRESSED: 'Nie kontaktować',
};
async function outreachDecide(card, action, done) {
  if (action === 'do_not_contact' && !window.confirm(`Trwale zablokować kontakt z firmą ${card.company}? Tej blokady nie można cofnąć w Company 360.`)) return;
  try { await postAction(card.key, 'outreach', { action, confirm: true, ...(action === 'approve' ? { content_hash: card.content_hash } : {}) }); await done(); } catch (err) { window.alert(err.message); }
}
const CONFIG_PL = { compliance: 'Compliance', unsubscribe: 'Wypis', claim_link: 'Link Claim', tidyrow_sender: 'Nadawca Tidyrow' };
const TYPE_PL = { invitation: 'Invitation (zaproszenie)', followup: 'Follow-up (przypomnienie)' };
const REVIEW_PL = { PASS: 'PASS', NEEDS_REVISION: 'NEEDS REVISION', REVIEW_REQUIRED: 'wymagany' };
function outreachCard(card, done) {
  const yes = (ok, good, bad) => el('span', { class: `pill ${ok ? 'ok' : 'partial'}`, text: ok ? good : bad });
  const approve = guard(el('button', { type: 'button', class: 'primary small', text: 'ZATWIERDŹ KONTAKT', onclick: () => outreachDecide(card, 'approve', done) }));
  if (card.approve_blocker) { approve.disabled = true; approve.title = card.approve_blocker; }
  const open = card.message_type === 'followup' || card.status === 'CONTACT_READY' || card.status === 'APPROVAL_STALE';
  const final = card.status === 'SUPPRESSED';
  return el('div', { class: 'card outreach' },
    kv([
      ['Firma', companyLink(card.key, card.company)],
      ['Marka', el('b', { text: card.brand })],
      ['Typ wiadomości', TYPE_PL[card.message_type]],
      ['Kanał', card.channel === 'EMAIL' ? 'Email' : 'brak'],
      ['Nadawca', 'info@linkaro.co.uk'],
      ['Treść / wersja', card.message_ref ? `${card.message_ref} · #${card.content_hash.slice(0, 8)}` : 'brak'],
      ['Communication Review', yes(card.communication_review === 'PASS', 'PASS', REVIEW_PL[card.communication_review])],
      ['Oskar Approval', yes(card.damian_approval === 'YES', 'YES', card.damian_approval)],
      ['Contact Readiness', yes(card.contact_readiness === 'CONTACT_READY', 'PASS', humanize(card.contact_readiness))],
      ['Dozwolony kanał', yes(card.channel_eligible, 'wstępnie tak', 'wymaga przeglądu')],
      ['Polityka', yes(card.compliance_reviewed, 'obejmuje LINKARO', 'nie obejmuje LINKARO')],
      ['Wypis (unsubscribe)', yes(card.unsubscribe_configured, 'skonfigurowany', 'NEEDS CONFIGURATION')],
      ['Planowany termin', card.planned_at ? new Date(card.planned_at).toLocaleString('pl-PL', { timeZone: 'Europe/London' }) : `nie zaplanowano${card.outreach_enabled ? '' : ' (outreach STOP)'}`],
      ['Status', `${OUTREACH_PL[card.status] || card.status}${card.approval === 'deferred' ? ' · odłożone' : ''}`],
    ]),
    card.text ? el('details', { class: 'msg-content' }, el('summary', { text: `Treść do zatwierdzenia (${card.message_ref}): ${card.subject}` }), el('pre', { text: card.text })) : null,
    final ? null : el('div', { class: 'outreach-actions' },
      open ? approve : null,
      guard(el('button', { type: 'button', class: 'ghost small', text: 'NIE KONTAKTUJ', onclick: () => outreachDecide(card, 'do_not_contact', done) })),
      card.message_ref && open && card.approval !== 'deferred' ? guard(el('button', { type: 'button', class: 'ghost small', text: 'ODŁÓŻ', onclick: () => outreachDecide(card, 'defer', done) })) : null,
      card.message_ref && card.approval ? guard(el('button', { type: 'button', class: 'ghost small', text: 'COFNIJ DECYZJĘ', onclick: () => outreachDecide(card, 'revoke', done) })) : null),
    open && card.approve_blocker ? el('p', { class: 'sub', text: card.approve_blocker }) : null,
    el('p', { class: 'sub', text: `Zgoda dotyczy dokładnie tej treści i jest Twoją decyzją biznesową. Niczego nie wysyła. ${contactWindowText()}` }));
}
/** Communication Review treści LINKARO: raz na wersję, przed zgodami dla firm. */
function linkaroContent(message, done) {
  const review = async (result) => {
    try {
      await adminPost('/api/company360/outreach/review', { message_type: message.message_type, result, content_hash: message.content_hash, confirm: true });
      await done();
    } catch (err) { window.alert(err.message); }
  };
  return el('div', { class: 'card outreach' },
    kv([['Marka', el('b', { text: 'LINKARO' })], ['Typ wiadomości', TYPE_PL[message.message_type]], ['Kanał', 'Email'],
      ['Communication Review', el('span', { class: `pill ${message.review === 'PASS' ? 'ok' : 'partial'}`, text: REVIEW_PL[message.review] })]]),
    el('details', { class: 'msg-content' }, el('summary', { text: `Treść (${message.message_ref}): ${message.subject}` }), el('pre', { text: message.text })),
    el('div', { class: 'outreach-actions' },
      guard(el('button', { type: 'button', class: 'primary small', text: 'TREŚĆ OK (PASS)', onclick: () => review('PASS') })),
      guard(el('button', { type: 'button', class: 'ghost small', text: 'DO POPRAWY', onclick: () => review('NEEDS_REVISION') }))));
}
function contactGate(r) {
  const box = el('div', {}, el('p', { class: 'muted', text: 'Wczytywanie stanu kontaktu…' }));
  const load = async () => {
    const data = await api(`/api/company360/${encodeURIComponent(r.key)}/outreach`).catch(() => null);
    box.replaceChildren(!data ? el('p', { class: 'note', text: 'Stan kontaktu z LINKARO jest teraz niedostępny.' })
      : data.card ? outreachCard(data.card, async () => { await load(); await loadReady(); })
        : el('p', { class: 'note', text: 'Brak jednoznacznego rekordu kontaktu w LINKARO (brak e-maila albo tożsamość do sprawdzenia).' }));
  };
  load();
  return box;
}
async function loadReady() {
  const data = await api('/api/company360/outreach').catch(() => null);
  $('ready-sum').textContent = !data ? '· niedostępne'
    : `· ${data.items.length - data.attention} firm · ${data.attention ? `${data.attention} czeka na Twój ruch · ` : ''} outreach ${data.gates.outreachEnabled ? 'włączony' : 'STOP'} · ${data.counts.COMPLIANCE_REVIEW_REQUIRED || 0} poza polityką`;
  const reload = () => loadReady();
  $('content-list').replaceChildren(...(data && !data.messages.length
    ? [el('p', { class: 'note', text: 'Review treści LINKARO będzie dostępne po aktualizacji API LINKARO (b41).' })]
    : (data?.messages || []).map((message) => linkaroContent(message, reload))));
  $('config-list').replaceChildren(...(data ? Object.entries(data.config).map(([name, value]) =>
    el('span', { class: `pill ${value === 'READY' ? 'ok' : 'partial'}`, text: `${CONFIG_PL[name]}: ${value.replaceAll('_', ' ')}` })) : []));
  $('ready-list').replaceChildren(...(!data ? [el('p', { class: 'note', text: 'Lista niedostępna.' })]
    : data.items.length ? data.items.slice(0, 25).map((card) => outreachCard(card, reload)) : [el('p', { class: 'note', text: 'Brak firm czekających na decyzję o kontakcie.' })]));
}
function contactWindowText(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short', hour: '2-digit', hourCycle: 'h23' });
  const map = Object.fromEntries(fmt.formatToParts(now).map((p) => [p.type, p.value]));
  const close = { Mon: 17, Tue: 17, Wed: 17, Thu: 17, Fri: 15 }[map.weekday];
  const hour = Number(map.hour);
  if (close && hour >= 9 && hour < close) return 'Teraz trwają godziny kontaktu (Londyn).';
  return `Poza godzinami kontaktu: czeka do następnego okna roboczego (pon.–czw. 09–17, pt. 09–15, Londyn).`;
}
function contractSection(r, c) {
  if (!c) return el('p', { class: 'note', text: r.ids.tidyrow_firm_ids.length ? 'Stan umowy jest teraz niedostępny.' : 'Umowa dostępna po przekazaniu firmy do Tidyrow (audyt).' });
  const s = c.state;
  const nodes = [
    el('p', { class: 'sub', text: `Wzór: ${c.contract.template_name} · ${c.contract.active ? 'ACTIVE' : 'DRAFT'}` }),
    el('ul', { class: 'gates' }, c.gates.map((g) => el('li', { class: g.ok ? 'ok' : 'wait', text: `${g.ok ? '✓' : '○'} ${g.label}` }))),
    el('p', {}, el('b', { text: 'Stan umowy: ' }), s ? CONTRACT_PL[s] || s : 'brak – czeka na zainteresowanie klienta',
      c.onboarding.state ? ` · onboarding: ${ONBOARDING_PL[c.onboarding.state]}` : '', c.project.state ? ` · projekt: ${PROJECT_PL[c.project.state]}` : ''),
  ];
  const proposalOk = c.gates.find((g) => g.id === 'proposal')?.ok;
  if (!s) nodes.push(proposalOk ? contractStep(r, 'Klient zainteresowany', 'client_interested', null, 'Zapisz dopiero, gdy klient sam odpowiedział z zainteresowaniem.')
    : el('p', { class: 'muted unavailable', text: 'Klient zainteresowany: dostępne po zatwierdzeniu propozycji i odpowiedzi klienta.' }));
  if (s === 'CLIENT_INTERESTED') {
    nodes.push(c.offered_scope.length ? contractStep(r, 'Zapisz zakres zaakceptowany przez klienta', 'accept_scope', () => {
      const list = c.offered_scope.map((o) => `${o.area} = ${o.label} ${o.cost_gbp ? ` (${money(o.cost_gbp)})` : ''}`).join('; ');
      const areas = askText(`Pozycje, które klient ZAAKCEPTOWAŁ (kody po przecinku):\n${list}`).split(',').map((v) => v.trim()).filter(Boolean);
      if (!areas.length) throw new Error('Anulowano');
      const optional = askText('Pozycje OPCJONALNE (kody po przecinku, puste = brak):').split(',').map((v) => v.trim()).filter(Boolean);
      const price = askInt('Uzgodniona cena stała w GBP:', r.pricing?.price_from ?? '');
      const payment = askText('Struktura płatności (PO ANGIELSKU). Podpowiedź z szablonu – zmień, jeśli uzgodniono inaczej (DRAFT, wymaga przeglądu prawnego):', c.legal.payment_hint);
      const weeks = askInt('Harmonogram: liczba tygodni', 2);
      const confirmation = askText('Jak klient potwierdził zakres? (PO ANGIELSKU, np. "Email from client, 12 Dec 2026")');
      return { areas, optional_areas: optional, price_gbp: price, payment_terms: payment, weeks, client_confirmation: confirmation };
    }, 'Zakres zostanie zamrożony jako SOW v1. Później zmiany tylko przez Change Request.') : el('p', { class: 'note bad', text: 'Brak pozycji z kompletnego audytu i Pricing Engine – zakresu nie da się uzgodnić.' }));
  }
  if (s === 'AGREED_SCOPE' || (s === 'HUMAN_LEGAL_REVIEW' && c.draft_matches_latest === false) || (s === 'CONTRACT_APPROVED_FOR_CLIENT' && c.draft_matches_latest === false)) {
    nodes.push(contractStep(r, s === 'AGREED_SCOPE' ? 'Przygotuj szkic umowy i SOW' : 'Przygotuj szkic ponownie', 'draft', null, 'Powstanie szkic (EN) do przeglądu. Nic nie zostanie wysłane.'));
  }
  if (s === 'HUMAN_LEGAL_REVIEW' && c.draft_matches_latest !== false) {
    const k = c.contract;
    if (k.non_standard.length) {
      nodes.push(el('p', { class: k.review === 'REQUIRED' && !k.review_done ? 'note bad' : 'note', text: `NON-STANDARD: ${k.non_standard.map((n) => n.label).join(', ')} · LEGAL REVIEW ${k.review}${k.review_done ? ' · opinia zapisana' : ''}` }));
    }
    if (k.review === 'REQUIRED' && !k.review_done) {
      nodes.push(contractStep(r, 'Zapisz opinię solicitora dla tej umowy', 'individual_review', () => ({ solicitor: askText('Solicitor / kancelaria:'), review_date: askText('Data przeglądu (RRRR-MM-DD):'),
        result: window.confirm('Czy solicitor ZAAKCEPTOWAŁ tę umowę?') ? 'APPROVED' : 'CHANGES_REQUIRED' })));
    } else if (!k.active) {
      nodes.push(el('p', { class: 'note', text: 'Bazowy wzór oczekuje na jednorazowy przegląd prawny. Zatwierdzanie umów odblokuje się po zatwierdzeniu wzoru (Kolejka pracy → Umowy).' }));
    } else if (k.placeholders.length) {
      nodes.push(el('p', { class: 'note bad', text: `Niewypełnione pola w umowie: ${k.placeholders.join(', ')}` }));
    } else if (c.sow) {
      nodes.push(el('div', { class: 'card' }, el('div', { class: 'rec', text: 'UMOWA GOTOWA DO TWOJEGO PRZEGLĄDU' }),
        el('ul', {}, [`Klient: ${c.sow.client.name}`, `Zakres: ${c.sow.included.map((item) => item.label).join(', ')}`, `Cena: ${money(c.sow.price_gbp)}`,
          `Rezultaty: ${c.sow.included.map((item) => item.deliverable).join(' ')}`, `Termin: ok. ${c.sow.timeline.weeks} tyg.`].map((line) => el('li', { text: line }))),
        el('button', { type: 'button', class: 'btn', text: 'PRZEJRZYJ UMOWĘ', onclick: (event) => { const d = event.target.closest('.d-section, section, div.drawer-body, body').querySelector('details.contract-full'); if (d) { d.open = true; d.scrollIntoView({ behavior: 'smooth' }); } } }),
        contractStep(r, 'Zatwierdź dla klienta', 'approve_for_client', null, 'Zatwierdzenie nie wysyła umowy – wysyłasz ją ręcznie.')));
    }
  }
  if (s === 'HUMAN_LEGAL_REVIEW' || s === 'CONTRACT_APPROVED_FOR_CLIENT') nodes.push(contractStep(r, 'Odrzuć umowę', 'reject'));
  if (s === 'CONTRACT_APPROVED_FOR_CLIENT' && c.draft_matches_latest !== false) {
    nodes.push(contractStep(r, 'Klient zaakceptował / podpisał', 'client_accepted', () => ({ client_confirmation: askText('Jak klient zaakceptował umowę? (PO ANGIELSKU, np. "Signed PDF received 15 Dec 2026")') })));
  }
  if (c.sow) {
    const sow = c.sow;
    nodes.push(el('div', { class: 'card sow' },
      el('div', { class: 'rec', text: `SOW v${sow.version} (${sow.origin === 'baseline' ? 'Scope Baseline' : `Change Order ${sow.change_id}`}) · ${money(sow.price_gbp)} · ${sow.timeline.weeks} tyg. · ${sow.status}` }),
      el('p', { class: 'sub', text: `Płatność: ${sow.payment.terms} · zaakceptowane: ${sow.agreed.client_confirmation} (${sow.agreed.by})` }),
      el('b', { text: 'INCLUDED IN SCOPE' }), el('ul', {}, sow.included.map((i) => el('li', { text: `${i.label}${i.baseline_score !== null ? ` (teraz ${i.baseline_score}/10)` : ''} – ${i.deliverable}` }))),
      sow.optional.length ? [el('b', { text: 'OPTIONAL' }), el('ul', {}, sow.optional.map((i) => el('li', { text: `${i.label} ${i.price_gbp !== null ? money(i.price_gbp) : ''}` })))] : null,
      sow.future_recommendations.length ? el('p', { class: 'sub', text: `FUTURE RECOMMENDATIONS (poza umową): ${sow.future_recommendations.join(', ')}` }) : null,
      el('p', { class: 'sub', text: `NOT INCLUDED: ${sow.not_included.length} standardowych wyłączeń z szablonu · metoda bazowa: audyt #${sow.method.audit_id} (scoring v${sow.method.scoring_version ?? '?'})` }),
      c.sow_versions.length > 1 ? el('p', { class: 'sub', text: `Wersje: ${c.sow_versions.map((v) => `v${v.version} ${fmtDay(v.created_at)} (${v.approved_by})`).join(' · ')}` }) : null));
    if (s !== 'CONTRACT_REJECTED') {
      nodes.push(contractStep(r, 'Nowy wniosek o zmianę zakresu', 'change_request', () => {
        const summary = askText('Opis zmiany (PO ANGIELSKU):');
        const add = askText('Nowe pozycje (PO ANGIELSKU) „nazwa: co dostarczamy”, rozdzielone „;” (puste = brak):');
        const add_items = add ? add.split(';').map((p) => p.trim()).filter(Boolean).map((p) => { const [label, ...rest] = p.split(':'); return { label: label.trim(), deliverable: rest.join(':').trim() || label.trim() }; }) : [];
        const remove = askText(`Pozycje do usunięcia (kody: ${sow.included.map((i) => i.id).join(', ')}; puste = brak):`);
        return { summary, add_items, remove_items: remove ? remove.split(',').map((v) => v.trim()).filter(Boolean) : [], price_delta_gbp: askInt('Zmiana ceny w GBP (np. 150 albo -100):', 0), weeks_delta: askInt('Zmiana harmonogramu w tygodniach:', 0) };
      }, 'Wniosek nie zmienia SOW. Zmiana wchodzi dopiero po Twojej decyzji i pisemnym potwierdzeniu klienta.'));
    }
  }
  for (const ch of c.changes) {
    const head = `Zmiana #${ch.id}: ${ch.request.summary} · ${ch.status === 'PENDING_HUMAN_DECISION' ? 'czeka na Twoją decyzję' : ch.status === 'APPROVED' ? `zatwierdzona → SOW v${ch.sow_version}` : 'odrzucona'}`;
    const impact = ch.impact ? `Cena ${money(ch.impact.price_before)} → ${money(ch.impact.price_after)} · czas ${ch.impact.weeks_before} → ${ch.impact.weeks_after} tyg.${ch.impact.added.length ? ` · dodaje: ${ch.impact.added.join(', ')}` : ''}${ch.impact.removed.length ? ` · usuwa: ${ch.impact.removed.join(', ')}` : ''}` : '';
    nodes.push(el('div', { class: 'card change' }, el('div', { class: 'rec', text: head }), impact ? el('p', { class: 'sub', text: impact }) : null,
      ch.status === 'PENDING_HUMAN_DECISION' ? [
        contractStep(r, `Zatwierdź Change Order #${ch.id}`, 'change_decision', () => ({ request_id: ch.id, approve: true, client_confirmation: askText('Pisemne potwierdzenie klienta (PO ANGIELSKU, np. "Email 14 Dec 2026"):') })),
        contractStep(r, `Odrzuć zmianę #${ch.id}`, 'change_decision', () => ({ request_id: ch.id, approve: false })),
      ] : null));
  }
  if (c.contract_text) nodes.push(el('details', { class: 'contract-full' }, el('summary', { text: `Tekst umowy (EN, ${c.contract.active ? 'standardowy wzór' : 'DRAFT'} – nie wysłano)` }), el('pre', { class: 'contract-text', text: c.contract_text })));
  if (s === 'CLIENT_ACCEPTED') {
    const o = c.onboarding;
    nodes.push(el('h4', { text: 'Dostęp i backup (statusy – bez haseł)' }),
      el('p', { class: 'sub', text: `Platforma: ${o.platform.trusted ? `${o.platform.name} (${o.platform.evidence})` : 'niepotwierdzona – ustal z klientem, jak zbudowana jest strona'}. Zasada: osobne konto lub zaproszenie, nigdy główne hasło klienta.` }),
      el('ul', { class: 'access' }, o.checklist.map((item) => accessRow(r, item))),
      el('ul', { class: 'gates' }, o.gates.map((g) => el('li', { class: g.ok ? 'ok' : 'wait', text: `${g.ok ? '✓' : '○'} ${g.label}` }))));
    if (o.access_request) nodes.push(el('details', {}, el('summary', { text: `Szkic prośby o dostęp (EN) · ${o.access_request.status} · nie wysłano` }), el('pre', { class: 'contract-text', text: `${o.access_request.subject}\n\n${o.access_request.text}` })));
    if (c.facts.state === 'CLIENT_ACCEPTED' && !c.facts.deposit_paid_at) nodes.push(contractStep(r, 'Zapisz zaliczkę 30%', 'deposit_paid', null, 'Tylko gdy pieniądze faktycznie wpłynęły.'));
    if (c.project.state === 'CLIENT_IMPROVEMENT_REPORT_READY' && !c.facts.final_paid_at) nodes.push(contractStep(r, 'Zapisz płatność końcową 70%', 'final_paid', null, 'Zamyka projekt.'));
    if (o.state === 'PROJECT_READY' && !c.facts.work_started_at) nodes.push(contractStep(r, 'Rozpocznij prace', 'work_started', null, 'Dostęp, backup, zakres i audyt bazowy są potwierdzone.'));
    if (o.state !== 'PROJECT_READY' && !c.facts.work_started_at) nodes.push(el('p', { class: 'note', text: `Start prac zablokowany: ${o.gates.filter((g) => !g.ok).map((g) => g.label).join('; ')}` }));
  }
  if (c.project.report) {
    const rep = c.project.report;
    nodes.push(el('h4', { text: `Raport poprawy (SOW v${rep.sow_version}) · AGREED / COMPLETED / MEASURED / REMAINING` }),
      rep.baseline_matches ? null : el('p', { class: 'note bad', text: `BEFORE w porównaniu nie jest audytem bazowym projektu (#${rep.baseline_audit_id ?? '–'}).` }),
      el('ul', { class: 'report' }, rep.lines.map((l) => el('li', { class: l.remaining ? 'wait' : 'ok' },
        el('b', { text: l.label }),
        el('div', { class: 'sub', text: `Uzgodnione: ${l.agreed.deliverable}` }),
        el('div', { class: 'sub', text: `Wykonane: ${l.completed.declared ? l.completed.changes.join('; ') : 'brak zgłoszonej zmiany dla tej pozycji'}` }),
        el('div', { class: 'sub', text: `Zmierzone: ${l.measured.before ?? '–'} → ${l.measured.after ?? '–'} (${MEASURE_PL[l.measured.status]})` }),
        l.remaining ? el('div', { class: 'sub', text: 'Pozostaje: do przeglądu wg Improvement Commitment' }) : null))));
  }
  if (c.facts.events.length) nodes.push(el('details', {}, el('summary', { text: `Historia umowy (${c.facts.events.length})` }),
    el('ul', {}, c.facts.events.map((e) => el('li', { text: `${fmtDay(e.at)} · ${e.to_state ? CONTRACT_PL[e.to_state] || e.to_state : e.kind} · ${e.by}${e.detail ? ` · ${e.detail}` : ''}` })))));
  if (c.onboarding.history.length) nodes.push(el('details', {}, el('summary', { text: `Historia dostępu (${c.onboarding.history.length})` }),
    el('ul', {}, c.onboarding.history.map((h) => el('li', { text: `${fmtDay(h.at)} · ${ACCESS_PL[h.item] || h.item}: ${ACCESS_STATUS_PL[h.status] || h.status} · ${h.by}${h.note ? ` · ${h.note}` : ''}` })))));
  return el('div', { class: 'card' }, ...nodes);
}

/* ---------- NASTĘPNA AKCJA: tylko nawigacja do właściwej sekcji; każdy zapis nadal wymaga istniejącego przycisku i potwierdzenia ---------- */
const PRIORITY_PL = { CRITICAL: 'Pilne', ACTION_REQUIRED: 'Wymaga Twojej decyzji', WAITING: 'Oczekiwanie', COMPLETE: 'Zakończone' };
const ACTOR_PL = { ty: 'Wymaga Twojej decyzji', automat: 'Automat zrobi to sam', klient: 'Czeka na klienta', prawnik: 'Czeka na przegląd prawny', brak: 'Nic do zrobienia' };
// Moje zadania = wyłącznie prawdziwe działania Oskara (server: next.task === 'TASK'). Reszta ma własne sekcje.
const TASK_GROUPS = [['PILNE', 'Pilne'], ['DECYZJE', 'Decyzje'], ['DO_PRZYGOTOWANIA', 'Do przygotowania']];
const MONITOR_GROUPS = [
  ['OCZEKIWANIE', 'Oczekiwanie', 'monitorowane automatycznie, nie wymaga Twojego działania'],
  ['NIE_KONTAKTOWAC', 'Nie kontaktować', 'wycofane: suppression albo decyzja „nie kontaktuj”'],
  ['ZABLOKOWANE', 'Zablokowane', 'twarda blokada, nie jest zadaniem'],
];
function goToSection(section) {
  if (section === 'automation') {
    closeDrawer();
    showTab('zrodla', { restore: false });
    const box = $('automation');
    box.scrollIntoView({ behavior: motion(), block: 'center' });
    box.classList.add('focus-hl');
    setTimeout(() => box.classList.remove('focus-hl'), 2600);
    return;
  }
  const target = document.querySelector(`#drawer-body [data-sec="${section}"]`);
  if (!target) return;
  target.querySelectorAll('details').forEach((d) => { d.open = true; });
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  target.classList.add('focus-hl');
  setTimeout(() => target.classList.remove('focus-hl'), 2600);
}
// Stan kontaktu z Control Center (null = jeszcze nieznany). Zatrzymanie to ustawienie, nie błąd.
let outreachOn = null;
const stoppedNote = () => (outreachOn === false ? el('p', { class: 'muted calm-stop', text: 'Kontakt z klientami jest obecnie zatrzymany w Control Center.' }) : null);
function nextCard(r) {
  const n = r.next_action;
  if (!n) return null;
  const adminNote = n.requires_admin && !admin.authenticated ? el('p', { class: 'next-block', text: 'Zapis w tej sekcji wymaga sesji administratora: zaloguj się skrótem „Company 360 – logowanie”.' }) : null;
  return el('div', { class: `next-card p-${n.priority.toLowerCase()}`, role: 'region', 'aria-label': 'Następna akcja' },
    el('div', { class: 'next-top' }, el('span', { class: 'next-label', text: 'Następna akcja' }), el('span', { class: `next-pill p-${n.priority.toLowerCase()}`, text: PRIORITY_PL[n.priority] }), n.actor !== 'ty' ? el('span', { class: 'next-actor', text: ACTOR_PL[n.actor] }) : null),
    el('div', { class: 'next-stage', text: `Etap: ${n.stage}` }),
    n.channel === 'EMAIL_PRIMARY' ? el('span', { class: 'next-channel', text: 'EMAIL PRIMARY' }) : null,
    el('div', { class: 'next-action', text: n.action }),
    el('p', { class: 'next-why', text: n.why }),
    ['MESSAGE_READY', 'PREPARE_CONTACT'].includes(n.code) ? stoppedNote() : null,
    n.effect ? el('p', { class: 'next-effect', text: n.effect }) : null,
    n.blocked ? el('p', { class: 'next-block', text: `Blokada: ${n.blocked}` }) : null,
    adminNote,
    n.button ? el('button', { type: 'button', class: 'next-go', text: `${n.button.label} →`, onclick: () => goToSection(n.button.section) }) : null);
}
function nextQueueItem(item) {
  const n = item.next;
  const isTask = n.task === 'TASK';
  const main = isTask
    ? [
      el('div', { class: 'nq-name' }, el('b', {}, companyLink(item.key, item.name)), el('span', { class: `next-pill p-${n.priority.toLowerCase()}`, text: PRIORITY_PL[n.priority] })),
      el('div', { class: 'nq-do' }, el('span', { class: 'nq-k', text: 'CO MUSZĘ ZROBIĆ' }), el('span', { text: n.action })),
      el('div', { class: 'nq-why' }, el('span', { class: 'nq-k', text: 'DLACZEGO' }), el('span', { text: n.why })),
      el('div', { class: 'sub', text: `Etap: ${n.stage}` }),
    ]
    : [
      el('div', { class: 'nq-name' }, el('b', {}, companyLink(item.key, item.name))),
      el('div', { class: 'nq-action', text: `${n.action.charAt(0)}${n.action.slice(1).toLowerCase()}` }),
      el('div', { class: 'sub', text: `${n.stage} · ${n.why}` }),
    ];
  return el('li', { class: `nq-item p-${n.priority.toLowerCase()}${isTask ? ' nq-task' : ''}` },
    el('div', { class: 'nq-main' },
      ...main,
      n.blocked ? el('div', { class: 'sub nq-block', text: `Blokada: ${n.blocked}` }) : null,
      el('div', { class: 'sub', text: `Ostatnia zmiana: ${fmtDay(n.at)} · ${ACTOR_PL[n.actor]}` })),
    el('button', { type: 'button', class: 'next-go small', text: n.button ? n.button.label : 'OTWÓRZ PROFIL', onclick: () => (n.button?.section === 'automation' ? goToSection('automation') : openDrawer(item.key, n.button?.section)) }));
}
function renderNextQueue() {
  // Gotowe wiadomości mają własną zakładkę: to nie są Twoje zadania.
  const items = state.all.filter((item) => item.next && item.next.group && !['MESSAGE_READY', 'PREPARE_CONTACT'].includes(item.next.code));
  const by = (group) => items.filter((item) => item.next.group === group).sort((a, b) => String(b.next.at || '').localeCompare(String(a.next.at || '')));
  const t = state.totals;
  const tasks = TASK_GROUPS.reduce((sum, [group]) => sum + by(group).length, 0);
  $('nextq-sum').textContent = `MOJE ZADANIA: ${tasks}`;
  const taskBlocks = TASK_GROUPS.map(([group, label]) => {
    const list = by(group);
    if (!list.length) return null;
    const box = el('details', { class: 'nq-group' }, el('summary', { text: `${label} (${list.length})` }), el('ul', { class: 'nq-list' }, list.map(nextQueueItem)));
    persistDetails(box, `nq-${group}`, true);
    return box;
  });
  const monitorBlocks = MONITOR_GROUPS.map(([group, label, note]) => {
    const list = by(group);
    if (!list.length) return null;
    const box = el('details', { class: `nq-group${group === 'OCZEKIWANIE' ? ' waiting' : ' muted-group'}` }, el('summary', { text: `${label} (${list.length}) · ${note}` }), el('ul', { class: 'nq-list' }, list.map(nextQueueItem)));
    persistDetails(box, `nq-${group}`, false);
    return box;
  });
  const emptyTasks = el('p', { class: 'nq-empty', text: 'Brak zadań wymagających Twojej decyzji.' });
  $('nextq-list').replaceChildren(...(taskBlocks.some(Boolean) ? taskBlocks.filter(Boolean) : [emptyTasks]), ...monitorBlocks.filter(Boolean));
  const attention = (t.NEXT_CRITICAL ?? 0) + (t.NEXT_ACTION_REQUIRED ?? 0);
  $('attn-bar').hidden = attention === 0;
  $('attn-text').textContent = `${attention} ${attention === 1 ? 'sprawa wymaga' : 'spraw wymaga'} Twojej uwagi`;
  $('tab-badge').hidden = attention === 0;
  $('tab-badge').textContent = String(attention);
}

/* ---------- BEFORE → EXPECTED → AFTER (AFTER tylko z prawdziwego re-audytu) ---------- */
const delta = (value) => (value > 0 ? `+${value}` : String(value));
let currentRecordKey = null;
function workButton(ba) {
  const [button, status] = actionButton('Oznacz prace jako wykonane', async () => {
    const summary = (window.prompt('Co zmieniono na stronie? (krótko, PO ANGIELSKU – trafi do raportu przed/po dla klienta)') || '').trim();
    if (summary.length < 5) throw new Error('Anulowano');
    // Lista zmian: elementy rozdzielone „;”, klucze faktów audytu w nawiasach, np. „Main headline is now the H1 [h1]; Cache-busting version on style.css”.
    const raw = (window.prompt('Lista zmian (PO ANGIELSKU), rozdzielona „;”. Fakty audytu w nawiasach, np. [h1]. Puste = bez listy.') || '').trim();
    const changes = raw ? raw.split(';').map((part) => part.trim()).filter((part) => part.length >= 3).map((part) => {
      const keys = [...part.matchAll(/\[([a-z_]+)\]/g)].map((m) => m[1]);
      return { element: part.replace(/\s*\[[a-z_]+\]/g, '').trim(), facts: keys };
    }) : [];
    const name = askName('OZNACZ PRACE JAKO WYKONANE dla', ba.firm_id);
    await postAction(currentRecordKey, 'work-completed', { summary, decided_by: name, changes });
    load();
    return 'Zapisano. Teraz uruchom ponowny audyt.';
  });
  return el('div', { class: 'decision' }, button, status);
}
function beforeAfterView(ba) {
  const b = ba.before;
  const out = [];
  if (b) {
    out.push(el('div', { class: 'ba-grid' },
      el('div', { class: 'ba-col' }, el('div', { class: 'rec', text: 'Przed · punkt wyjścia' }), scoreCell(b.score, b.grade), el('div', { class: 'sub', text: `${fmtDay(b.date)} · PageSpeed ${b.pagespeed ?? '–'} · LCP ${b.lcp || '–'}` })),
      ba.after
        ? el('div', { class: 'ba-col' }, el('div', { class: 'rec', text: 'Po · zmierzony ponowny audyt' }), scoreCell(ba.after.score, ba.after.grade), el('div', { class: 'sub', text: `${fmtDay(ba.after.date)} · PageSpeed ${ba.after.pagespeed ?? '–'} · LCP ${ba.after.lcp || '–'}` }))
        : el('div', { class: 'ba-col muted-col' }, el('div', { class: 'rec', text: 'Po' }), el('div', { class: 'sub', text: ba.after_blocked ? `Re-audyt #${ba.after_blocked.audit_id} nie jest AFTER: ${ba.after_blocked.reason}` : ba.work ? `Prace oznaczone jako wykonane ${fmtDay(ba.work.completed_at)}. Uruchom ponowny audyt, aby je zmierzyć.` : 'Jeszcze niezmierzone: oznacz prace jako wykonane, potem uruchom ponowny audyt.' }))));
    if (ba.work) {
      out.push(el('div', { class: 'card ba-work' }, el('div', { class: 'rec', text: 'What we changed · co zmieniliśmy' }),
        el('p', { class: 'muted', text: `${ba.work.summary} · ${ba.work.decided_by}, ${fmtDay(ba.work.completed_at)}` }),
        ba.work.changes.length ? el('ul', {}, ba.work.changes.map((ch) => el('li', { text: `${ch.element}${ch.facts.length ? ` [${ch.facts.join(', ')}]` : ''}` }))) : null));
    } else out.push(workButton(ba));
  }
  const c = ba.comparison;
  if (c) {
    out.push(el('p', { class: 'ba-delta' }, el('b', { text: `${delta(c.score_delta)} pkt` }), ` · ocena ${c.grade.before || '–'} → ${c.grade.after || '–'}`, c.pagespeed.comparable ? ` · PageSpeed ${c.pagespeed.before} → ${c.pagespeed.after}` : ' · PageSpeed nieporównywalny'));
    out.push(el('div', { class: 'bars' }, c.areas.map((a) => el('div', { class: 'bar-row' }, el('span', { text: a.label }), el('em', { class: a.delta > 0 ? 'up' : a.delta < 0 ? 'down' : '', text: `${a.before} → ${a.after} (${delta(a.delta)})` })))));
    const list = (title, items, cls) => (items.length ? [el('h3', { style: 'margin-top:14px', text: `${title} (${items.length})` }), el('ul', { class: 'findings' }, items.map((f) => el('li', {}, el('span', { class: `sev ${cls || f.severity}`, text: cls ? title.split(' ')[0].toLowerCase() : SEVERITY_PL[f.severity] || f.severity }), el('span', { text: f.text }))))] : []);
    out.push(...list('Rozwiązane', c.resolved, 'low'), ...list('Pozostałe', c.remaining), ...list('Nowe', c.new));
    const at = c.attribution;
    const val = (v) => (v === null || v === undefined ? '–' : typeof v === 'string' ? v : JSON.stringify(v));
    const areaLine = (a) => el('li', { text: `${a.label}: ${delta(a.delta)}${a.via.length ? ` (przez: ${a.via.join(', ')})` : ' (bez zmienionego faktu)'}` });
    out.push(el('div', { class: 'card' },
      el('div', { class: 'rec', text: '1 · Rzeczywiście zmienione elementy (czy audyt je widzi)' }),
      at.declared.length ? el('ul', {}, at.declared.map((d) => el('li', {}, el('b', { text: d.element }),
        ...d.facts.map((f) => el('div', { class: 'sub', text: `${f.key}: ${val(f.before)} → ${val(f.after)} · ${f.observed ? 'audyt widzi zmianę' : 'audyt NIE widzi zmiany'}` })),
        el('div', { class: 'sub', text: d.score_effect_areas.length ? `Wpływ na wynik: ${d.score_effect_areas.join(', ')}` : 'Wpływ na wynik: brak (obecna metodologia tego nie punktuje)' }))))
        : el('p', { class: 'muted', text: 'Brak listy zmian w zgłoszeniu prac.' }),
      el('div', { class: 'rec', style: 'margin-top:10px', text: '2 · Zmierzona różnica wynikająca z naszych zmian' }),
      at.related_area_deltas.length ? el('ul', {}, at.related_area_deltas.map(areaLine)) : el('p', { class: 'muted', text: 'Brak: żaden obszar nie zmienił się wyłącznie przez zadeklarowane zmiany.' }),
      el('div', { class: 'rec', style: 'margin-top:10px', text: '3 · Różnice niepowiązane bezpośrednio z pracami' }),
      at.unrelated_area_deltas.length ? el('ul', {}, at.unrelated_area_deltas.map(areaLine)) : null,
      at.unrelated_fact_changes.length ? el('ul', {}, at.unrelated_fact_changes.map((f) => el('li', { text: `${f.key}: ${val(f.before)} → ${val(f.after)}` }))) : null,
      el('p', { class: 'sub', text: `Wydajność: PageSpeed ${at.performance.pagespeed} · LCP ${at.performance.lcp} · CLS ${at.performance.cls} · TBT ${at.performance.tbt}. ${at.performance.note}` })));
  }
  if (ba.expected) {
    out.push(el('div', { class: 'card expected' },
      el('div', { class: 'estimate-flag', text: 'Oczekiwana poprawa (szacunek) · to nie jest gwarantowany wynik' }),
      el('ul', { class: 'scope' }, ba.expected.work_items.map((w) => el('li', {}, el('span', { text: `${w.label} (teraz ${w.current}/100)` }), el('em', { text: money(w.cost_gbp) })))),
      el('p', { class: 'muted', style: 'font-size:12.5px;margin:8px 0 0', text: ba.expected.notice })));
  }
  out.push(el('div', { class: 'history', style: 'margin-top:12px' }, ba.history.map((h) => el('div', { class: 'hist' }, el('span', { text: `Audyt #${h.audit_id} · ${BA_LABEL_PL[h.label] || h.label}` }), el('span', { class: 'sub', text: fmtDay(h.date) }), scoreCell(h.score, h.grade)))));
  out.push(el('p', { class: 'muted', style: 'font-size:12.5px', text: ba.report.status === 'AWAITING_RE_AUDIT' ? 'Raport poprawy: czeka na prawdziwy ponowny audyt. Szacunki nigdy nie są dowodem.' : 'Dane raportu poprawy gotowe (tylko zmierzone audyty) – do przeglądu, niewysłane.' }));
  return out;
}

const SEVERITY_PL = { high: 'wysoka', medium: 'średnia', low: 'niska' };
const BA_LABEL_PL = { 'BEFORE (baseline)': 'PRZED (punkt odniesienia)', 'RE-AUDIT (after work)': 'PONOWNY AUDYT (po pracach)', BEFORE: 'PRZED', 'AFTER IMPLEMENTATION': 'PO WDROŻENIU', 'RE-AUDIT (no work recorded)': 'PONOWNY AUDYT (bez zapisanych prac)', LATEST: 'NAJNOWSZY' };
const SECTION_OF = [['1 ·', 'identity'], ['1a ·', 'contact'], ['5 ·', 'audit'], ['Przed /', 'before_after'], ['8 ·', 'communication'], ['8b', 'contract']];
// Techniczne sekcje są zwinięte domyślnie: nagłówek zostaje widoczny, szczegóły po kliknięciu.
const FOLDED = ['1 ·', '1a ·', '2 ·', '2a ·', '3 ·', '4 ·', '4a ·', '4b ·', '5 ·', '6 ·', '7 ·', '8a ·', '8b ·', '9 ·', '9b ·', '10 ·', 'Przed /'];
const section = (title, ...content) => {
  const attrs = { class: 'd-section', 'data-sec': (SECTION_OF.find(([prefix]) => title.startsWith(prefix)) || [])[1] };
  if (!FOLDED.some((prefix) => title.startsWith(prefix))) return el('section', attrs, el('h3', { text: title }), ...content);
  return el('section', { ...attrs, class: 'd-section d-fold' }, el('details', {}, el('summary', { class: 'd-fold-title', text: title }), ...content));
};
// Pasek na górze karty: co to za okazja, jak kontaktujemy, czy wiadomość gotowa i czy coś blokuje.
function summaryStrip(r, msgs) {
  const fbMessage = msgs?.messages?.find((m) => m.channel === 'facebook_manual') ?? null;
  const code = r.next_action?.code ?? '';
  const cell = (label, value, tone = 'neutral') => el('div', { class: `c360-cell tone-${tone}` }, el('small', { text: label }), el('strong', { text: value }));
  const opportunity = r.fb_opportunity ? cell('OPPORTUNITY', 'New Website', 'neutral') : cell('OPPORTUNITY', r.next_action?.stage ?? '–');
  const channel = r.contact.email ? 'E-mail' : r.contact.facebook ? 'Facebook' : r.contact.phone ? 'Telefon' : '–';
  const message = !fbMessage ? cell('MESSAGE', '–') : fbMessage.consent_blocked ? cell('MESSAGE', 'Prepared', 'wait') : cell('MESSAGE', fbMessage.status === 'CONTENT_READY' ? 'Prepared' : 'Draft', 'neutral');
  const status = code === 'NEEDS_OSKAR' ? cell('CONTACT STATUS', 'Needs Oskar', 'bad')
    : code === 'NEEDS_IDENTITY_EVIDENCE' ? cell('CONTACT STATUS', 'Waiting for evidence', 'wait')
    : fbMessage?.consent_blocked ? cell('CONTACT STATUS', 'Blocked (compliance)', 'wait')
    : code === 'FACEBOOK_READY' ? cell('CONTACT STATUS', 'Ready · send manually', 'ok')
    : cell('CONTACT STATUS', r.next_action?.action ?? '–', 'neutral');
  return el('div', { class: 'c360-summary', role: 'list', 'aria-label': 'Podsumowanie firmy' }, opportunity, cell('CONTACT', channel), message, status);
}
const kv = (pairs) => el('dl', { class: 'kv' }, pairs.filter(([, v]) => v !== undefined).flatMap(([k, v]) => [el('dt', { text: k }), el('dd', {}, v === null || v === '' ? '–' : v)]));
const link = (url) => (safeHref(url) ? el('a', { class: 'd-link', href: safeHref(url), target: '_blank', rel: 'noopener noreferrer', text: bare(url) }) : url || '–');

function renderDrawer(r, audit, ba, msgs, contract) {
  currentRecordKey = r.key;
  const score = r.audit?.score ?? null;
  const grade = r.audit?.grade ?? null;
  const dial = el('div', { class: 'dial', role: 'img', 'aria-label': score !== null ? `Wynik ${score} na 100` : 'Brak wyniku audytu' },
    el('div', {}, el('b', { text: score !== null ? String(score) : '–' }), el('small', { text: score !== null ? 'na 100' : 'bez audytu' })));
  dial.style.setProperty('--pct', String(score ?? 0));
  dial.style.setProperty('--dial', { A: 'var(--g-a)', B: 'var(--g-b)', C: 'var(--g-c)', D: 'var(--g-d)', E: 'var(--g-e)', F: 'var(--g-f)' }[grade] || 'var(--none)');
  const websiteStatus = r.contact.website && r.contact.website_status === 'unknown' ? 'niezweryfikowana w LINKARO' : r.contact.website_status;
  const verification = r.contact.verification ? `${LEVEL_LABEL[r.contact.verification.level] || humanize(r.contact.verification.level)} (wynik ${r.contact.verification.score})` : LEVEL_LABEL[websiteStatus] || humanize(websiteStatus);
  const approval = approvalOf({ approval: r.pipeline.human_approval, pipeline: r.pipeline, flags: r.flags });

  // Szczegóły z cenami są wewnętrzne: rozwinięte dopiero, gdy klient poprosił o propozycję.
  const internal = (title, ...content) => (r.funnel?.proposal_requested ? section(title, ...content)
    : section(title, el('details', {}, el('summary', { text: 'Szczegóły wewnętrzne (klient ich nie widzi)' }), ...content)));
  const parts = [
    el('div', { class: 'd-head' }, dial, el('div', {},
      el('h2', { class: 'd-title', id: 'drawer-title', text: r.name.legal }),
      r.contact.website ? link(r.contact.website) : el('div', { class: 'sub', text: 'Brak strony w danych' }),
      el('div', { class: 'd-meta' }, el('span', { text: r.contact.location || 'Lokalizacja nieznana' }), el('span', { text: r.ids.ch_number ? `Companies House ${r.ids.ch_number}` : 'Brak numeru CH' }), el('span', { text: `Strona: ${verification}` })),
      el('div', { class: 'badges', style: 'margin-top:6px' }, gradeBadge(grade), ' ', r.audit ? el('span', { class: `pill ${r.audit.status === 'ok' ? 'ok' : r.audit.status === 'partial' ? 'partial' : 'bad'}`, text: STATUS_LABEL[r.audit.status] || r.audit.status }) : el('span', { class: 'pill', text: 'Bez audytu' }), ...sourceBadges(r.discovery.sources)))),
    el('div', { class: `approval ${approval ? approval.key : ''}` },
      el('div', {}, el('div', { class: 'label', text: 'Decyzja człowieka' }), el('strong', { text: approval ? approval.text.toUpperCase() : 'NIEWYMAGANA' })),
      el('span', { class: 'stop', text: 'OUTREACH · STOP' })),
    r.lead && r.lead.human_approval === 'pending' ? decisionButtons(r)
      : r.lead ? el('p', { class: 'muted unavailable', text: `Zdecydowano${r.lead.decided_by ? ` (${r.lead.decided_by})` : ''}${r.lead.decided_at ? ` · ${fmtDay(r.lead.decided_at)}` : ''}${r.lead.decision_reason ? ` · powód: ${r.lead.decision_reason}` : ''}. Decyzje są ostateczne.` })
      : el('p', { class: 'muted unavailable', text: r.lead_preview ? 'Zatwierdź / Odrzuć niedostępne: ten lead to tylko podgląd, jeszcze niezapisany w LINKARO.' : 'Zatwierdź / Odrzuć niedostępne: brak oceny leada dla tej firmy.' }),
  ];
  parts[1].setAttribute('data-sec', 'decision');
  const card = nextCard(r);
  if (card) parts.splice(1, 0, card);
  const commSection = section('8 · Komunikacja z klientem (EN)', communicationView(r, msgs));
  parts.splice(1, 0, summaryStrip(r, msgs));
  // Facebook-only: wiadomość wysoko, zaraz pod okazją, bez przewijania całej karty.
  if (r.fb_opportunity) parts.splice(card ? 3 : 2, 0, commSection);
  if (r.conflicts.length) parts.push(el('p', { class: 'note bad' }, el('strong', { text: 'Konflikt: ' }), r.conflicts.join(' · ')));

  // 1. Dane firmy (+ edycja administratora; ręczne > automatyczne)
  parts.push(section('1 · Dane firmy', companyDataView(r)));
  parts.push(section('1a · Dane kontaktowe', contactView(r)));
  // 2. Online presence
  parts.push(section('2 · Obecność online', el('div', { class: 'card' }, kv([
    ['Obecność', presencePill(r.presence)], ['Strona', link(r.contact.website)], ['Status strony', LEVEL_LABEL[websiteStatus] || humanize(websiteStatus)],
    ['Weryfikacja', verificationView(r.contact.verification)],
    ['Facebook', socialValue(r, 'facebook')], ['Instagram', socialValue(r, 'instagram')],
    ...(r.contact.website ? [] : [['Szansa', 'NOWA STRONA (WEBSITE OPPORTUNITY)']]), ['E-mail', r.contact.email], ['Telefon', r.contact.phone], ['Lokalizacja', r.contact.location],
  ]))));
  const claimDraft = msgs?.messages.find((m) => m.kind === 'claim_profile');
  if (claimDraft) {
    parts.push(section('2a · LINKARO · Profil i Claim', el('div', { class: 'card' },
      el('p', { text: claimDraft.cta && !claimDraft.cta.url ? 'Claim: wymaga konfiguracji – publiczny link Claim nie jest jeszcze skonfigurowany.' : 'Claim: szkic zaproszenia przygotowany.' }),
      el('details', {}, el('summary', { text: 'Podgląd zaproszenia LINKARO' }), messageCard(r, claimDraft, msgs.recipient, false)))));
  }
  // 3. Discovery & sources
  parts.push(section('3 · Discovery i źródła', el('div', { class: 'card' },
    kv([['Źródła', el('span', { class: 'badges' }, ...sourceBadges(r.discovery.sources), el('span', { class: 'sub', text: r.discovery.sources.join(', ') }))], ['Pewność', humanize(r.discovery.confidence)], ['Ostatnio sprawdzono', fmtDay(r.discovery.last_checked)]]),
    r.discovery.evidence.length ? el('ul', { class: 'findings', style: 'margin-top:10px' }, r.discovery.evidence.map((e) => el('li', {}, el('span', { class: 'sev low', text: 'dowód' }), el('span', { text: e })))) : null)));
  // 4. Lead intelligence
  parts.push(section(r.post_audit && r.post_audit.state !== 'no_audit' ? '4 · Lead Intelligence przed audytem (historia)' : '4 · Lead Intelligence', r.lead ? el('div', { class: 'card' },
    el('div', { class: 'lead-score' }, el('b', { text: String(r.lead.score) }), el('span', { class: 'muted', text: 'Wynik leada Tidyrow (ocena LINKARO sprzed audytu)' })),
    el('div', { class: 'reasons' }, r.lead.reasons.map((reason) => el('span', { class: 'reason', title: reason, text: reasonLabel(reason) }))),
    el('div', { style: 'margin-top:12px' }, kv([
      ['Zalecana usługa', SERVICE_LABEL[r.lead.recommended_service] || humanize(r.lead.recommended_service)], ['Potencjalny lead strony', r.lead.potential_website_lead ? 'Tak' : 'Nie'],
      ['Decyzja', r.lead.decided_by ? `${r.lead.decided_by} · ${fmtDay(r.lead.decided_at)}` : 'Czeka na decyzję człowieka'],
    ]))) : r.lead_preview ? el('div', { class: 'card' },
    el('div', { class: 'lead-score' }, el('b', { text: String(r.lead_preview.tidyrow_lead_score) }), el('span', { class: 'muted', text: 'Wynik leada Tidyrow · wyliczony przez LINKARO z tego audytu' })),
    el('div', { class: 'reasons' }, r.lead_preview.lead_reasons.length ? r.lead_preview.lead_reasons.map((reason) => el('span', { class: 'reason', title: reason, text: reasonLabel(reason) })) : el('span', { class: 'reason calm', text: 'Brak problemów, które czynią z niej leada' })),
    el('div', { style: 'margin-top:12px' }, kv([
      ['Zalecana usługa', SERVICE_LABEL[r.lead_preview.recommended_service] || humanize(r.lead_preview.recommended_service)],
      ['Lead zakwalifikowany', r.lead_preview.qualified ? 'Tak (wynik 40+)' : 'Nie'],
      ['Zapisany w LINKARO', r.lead_preview.qualified ? 'Jeszcze nie: trafi do decyzji po zatwierdzeniu importu' : 'Niepotrzebne (niezakwalifikowany)'],
    ]))) : el('p', { class: 'muted', text: 'Brak jeszcze oceny Lead Intelligence dla tej firmy.' })));
  // 4a. Zapisana historia oceny (LINKARO, tylko dopisywanie): dwa osobne etapy, nic nie jest nadpisywane.
  if (Array.isArray(r.lead_history) && r.lead_history.length) {
    parts.push(internal('4a · Historia oceny (zapisana w LINKARO)', el('div', { class: 'card' }, el('ol', { class: 'timeline' }, r.lead_history.map((h, i) =>
      el('li', { class: h.phase === 'post_audit' ? 'tl-done' : 'tl-pending', style: `--i:${i}` }, el('span', { class: 'tl-dot' }),
        el('b', { text: h.phase === 'post_audit' ? `Po audycie · ${h.score}` : `Przed audytem · ${h.score}` }),
        el('em', { text: [`${PACKAGES[h.package] || h.package} od ${money(h.price_from)}`, h.price_source === 'pricing_engine' ? `Pricing Engine, audyt #${h.audit_id} (${h.audit_score}/100)` : 'Lead Intelligence (szacunek przed audytem)',
          h.reasons.map(reasonLabel).join(', '), h.recorded_at ? fmtDay(h.recorded_at) : null, h.recorded_by].filter(Boolean).join(' · ') })))))));
  } else if (r.lead && r.lead_history === null) {
    parts.push(section('4a · Historia oceny', el('p', { class: 'muted', text: 'Historia jest zapisana w LINKARO (migracja 024); widok pojawi się po wdrożeniu obrazu API, który ją udostępnia. Poniżej: ocena przed i po audycie.' })));
  }
  // 4b. Lead Intelligence po audycie (ta sama funkcja co handoff); ocena powyżej zostaje jako historia.
  const pa = r.post_audit;
  if (pa && pa.state !== 'no_audit') {
    parts.push(internal('4b · Lead Intelligence po audycie', pa.state === 'final' ? el('div', { class: 'card post-audit' },
      el('div', { class: 'lead-score' }, el('b', { text: String(pa.score) }), el('span', { class: 'muted', text: `Aktualna ocena leada · z audytu #${pa.audit.audit_id} (${pa.audit.score}/100${pa.audit.grade ? `, ${pa.audit.grade}` : ''})` })),
      el('div', { class: 'reasons' }, pa.reasons.length ? pa.reasons.map((reason) => el('span', { class: 'reason', title: reason, text: reasonLabel(reason) })) : el('span', { class: 'reason calm', text: 'Audyt nie potwierdził problemów leada' })),
      el('div', { style: 'margin-top:12px' }, kv([
        ['Zalecana usługa', SERVICE_LABEL[pa.recommended_service] || humanize(pa.recommended_service)],
        ['Pakiet i cena', `${PACKAGES[pa.package] || humanize(pa.package)} od ${money(pa.price_from)}`],
        ['Źródło ceny', pa.price_source.label],
        ['Ocena przed audytem', pa.pre_audit ? `${pa.pre_audit.score} · ${PACKAGES[pa.pre_audit.package] || pa.pre_audit.package} od ${money(pa.pre_audit.price_from)} (historia, bez zmian)` : '–'],
      ])),
      pa.changes.length ? el('ul', { class: 'changes' }, pa.changes.map((change) => el('li', { text: change.replace(/\b[A-Z][A-Z_]{3,}\b/g, (code) => reasonLabel(code)) }))) : null)
      : el('div', { class: 'card post-audit pending' }, el('p', { text: pa.note || 'Audyt niekompletny.' }), el('p', { class: 'muted', text: `Źródło ceny: ${pa.price_source.label}. Rekomendacja końcowa dopiero po kompletnym audycie.` }))));
  }
  // 5. Tidyrow audit
  const auditParts = [];
  if (!r.audit) auditParts.push(el('p', { class: 'note', text: r.pipeline.audit === 'not needed (no website)' ? 'Audyt niepotrzebny: nie znaleziono strony. Propozycja to nowa strona.' : `Jeszcze bez audytu (${pipelineLabel(r.pipeline.audit)}).` }));
  else {
    if (audit?.comparable === false) auditParts.push(el('p', { class: 'note', text: 'PageSpeed nie został zmierzony, więc obszar szybkości jest szacowany, a wynik nieporównywalny z pełnymi audytami.' }));
    if (audit?.areas) {
      auditParts.push(el('h3', { text: 'Wynik według obszarów' }), el('div', { class: 'bars' }, audit.areas.map((a) => {
        const fill = el('span', { class: `fill${a.score <= 3 ? ' low' : a.score <= 6 ? ' mid' : ''}` });
        requestAnimationFrame(() => { fill.style.width = `${a.score * 10}%`; });
        return el('div', { class: 'bar-row' }, el('span', { text: a.label }), el('em', { text: `${a.score}/10 · ${a.points} z ${a.weight} pkt` }), el('span', { class: 'track' }, fill));
      })));
    }
    const findings = audit?.findings ?? r.audit.findings;
    // Pewność: „potwierdzone” mogą trafić do klienta i wyceny; „do sprawdzenia” są tylko wewnętrzne (starsze audyty: bez oznaczenia).
    if (findings.length) auditParts.push(el('h3', { style: 'margin-top:18px', text: `Słabe punkty (${findings.length}) · treść EN · do klienta tylko potwierdzone` }), el('ul', { class: 'findings' }, findings.map((f) => el('li', {},
      el('span', { class: `sev ${f.severity}`, text: SEVERITY_PL[f.severity] || f.severity }),
      f.confidence ? el('span', { class: `pill ${f.confidence === 'confirmed' ? 'ok' : 'partial'}`, text: f.confidence === 'confirmed' ? 'potwierdzone' : 'do sprawdzenia' }) : null,
      el('span', { text: f.text }),
      f.evidence ? el('div', { class: 'sub', text: `Dowód: ${f.evidence} · źródło: ${f.source}` }) : null))));
    const facts = audit?.facts;
    auditParts.push(el('dl', { class: 'facts-grid', style: 'margin-top:14px' }, [
      ['PageSpeed mobilny', r.audit.pagespeed !== null ? `${r.audit.pagespeed}/100` : 'niezmierzony'], ['LCP', r.audit.lcp || '–'],
      ['Data audytu', fmtDay(r.audit.date)], ['Status', STATUS_LABEL[r.audit.status] || r.audit.status],
    ].map(([k, v]) => el('div', {}, el('dt', { text: k }), el('dd', { text: v })))));
    if (facts) auditParts.push(el('div', { class: 'chips', style: 'margin-top:12px' }, FACT_CHIPS.map(([key, label]) => el('span', { class: `chip ${facts[key] ? 'yes' : 'no'}`, text: label }))));
  }
  if (r.audit || r.ids.tidyrow_firm_ids.length) {
    const [runBtn, runStatus] = actionButton(r.audit ? 'Uruchom ponowny audyt (ręcznie)' : 'Uruchom audyt (ręcznie)', async () => {
      const result = await postAction(r.key, 'run-audit');
      return `${result.note ? 'Audyt w kolejce' : 'Gotowe'}. Nowy wynik pojawi się tu po ok. minucie; historia zostaje zachowana.`;
    });
    auditParts.push(el('div', { class: 'decision', style: 'margin-top:14px' }, runBtn, runStatus));
  } else {
    auditParts.push(el('p', { class: 'muted unavailable', text: r.contact.website
      ? 'Uruchom audyt niedostępne: firma trafi do Tidyrow po zatwierdzeniu (przekazanie), a potem zostanie zaudytowana automatycznie.'
      : 'Uruchom audyt niedostępne: brak strony w danych.' }));
  }
  parts.push(section('5 · Audyt Tidyrow', ...auditParts));
  // 6. Pricing
  if (ba) parts.push(internal('Przed / oczekiwane / po', beforeAfterView(ba)));
  const priceAsked = Boolean(r.funnel?.proposal_requested);
  const internal6 = r.pricing ? el('div', { class: 'card' },
    el('p', { class: `price-source ${r.pricing.final ? 'final' : 'prelim'}`, text: `${r.pricing.final ? 'Cena końcowa' : 'Cena wstępna'} · źródło: ${r.pricing.source || '–'}` }),
    el('div', { class: 'price-card' },
      el('div', {}, el('div', { class: 'rec', text: r.pricing.package === 'website' ? 'Pricing reference (wewnętrzna)' : 'Rekomendowany' }), el('div', { class: 'pkg-name', text: r.pricing.package === 'website' ? 'NEW WEBSITE OPPORTUNITY · Website from £550' : PACKAGES[r.pricing.package] || humanize(r.pricing.package) })),
      el('div', { class: 'from' }, el('span', { text: 'Od' }), el('b', { text: money(r.pricing.price_from) }))),
    r.pricing.package === 'website' ? el('p', { class: 'note', text: 'Cena startowa z tidyrow.co.uk; finalna wycena wg zakresu. Klient zobaczy cenę dopiero po prośbie o propozycję.' }) : null,
    r.pricing.policy_conflict ? el('p', { class: 'note warn', text: r.pricing.policy_conflict }) : null,
    r.pricing.work_items.length
      ? el('ul', { class: 'scope' }, r.pricing.work_items.map((w) => el('li', {}, el('span', { text: `${w.label} (${w.current}/100)` }), el('em', { text: money(w.cost_gbp) }))))
      : null,
    el('p', { class: 'muted', style: 'font-size:13px;margin:10px 0 0', text: [r.pricing.scope_gbp !== null ? `Zakres prac ok. ${money(r.pricing.scope_gbp)}.` : null, ...r.pricing.explanation.slice(0, 2)].filter(Boolean).join(' · ') }),
  ) : el('p', { class: 'muted', text: 'Brak jeszcze wyceny.' });
  parts.push(section('6 · Wycena', priceAsked ? internal6 : el('details', {}, el('summary', { text: 'Wycena wewnętrzna (klient jej nie widzi)' }), internal6)));
  // 7. Draft offer
  const internal7 = el('div', {}, r.offer
    ? el('div', { class: 'card' }, kv([['Status', el('span', { class: 'pill ok', text: 'Ocena wewnętrzna · nic nie wysłano' })], ['Rodzaj', r.offer.kind === 'website_build' ? 'Nowa strona (bez audytu)' : 'Poprawki strony z audytu'], ['Od', money(r.offer.price_from)]]))
    : el('p', { class: 'note', text: r.flags.includes('PRICE_DRAFT_NO_APPROVAL') ? 'Tylko szkic wyceny: firma nie przeszła decyzji człowieka, więc oferta nie jest przygotowana.' : 'Brak szkicu oferty: oferta powstaje dopiero po decyzji człowieka.' }),
    ba && ba.proposal ? el('details', { class: 'proposal' },
      el('summary', {}, 'Treść propozycji dla klienta (EN) ', el('span', { class: 'pill partial', text: 'SZKIC · wymaga akceptacji · niewysłany' })),
      el('pre', { class: 'proposal-text', text: ba.proposal.text })) : null);
  parts.push(section(priceAsked ? '7 · Szkic oferty' : '7 · Wewnętrzny zakres prac', priceAsked ? internal7 : el('details', {}, el('summary', { text: 'Wycena wewnętrzna (klient jej nie widzi)' }), internal7)));
  if (!r.fb_opportunity) parts.push(commSection);
  parts.push(section('8a · Decyzja o kontakcie', contactGate(r)));
  parts.push(section('8b · Umowa, dostęp i projekt (EN, szkic)', contractSection(r, contract)));
  // 9. Pipeline
  const steps = [['Discovery', r.pipeline.discovery], ['Decyzja człowieka', r.pipeline.human_approval], ['Audyt', r.pipeline.audit], ['Wycena', r.pipeline.pricing], ['Oferta', r.funnel?.proposal_requested ? r.pipeline.offer : 'dopiero po prośbie klienta'], ['Outreach', 'STOP · nierozpoczęty']];
  const stateOf = (label, value) => (label === 'Outreach' ? 'stop' : /done|proposal|APPROVED|promoted|READY|DRAFT|in LINKARO|lead intelligence/i.test(value) ? 'done' : /PENDING|queued|awaiting|price draft/i.test(value) ? 'wait' : '');
  parts.push(section('9 · Etapy', el('div', { class: 'card' }, el('ol', { class: 'pipeline' }, steps.map(([label, value]) => el('li', { class: stateOf(label, String(value)) }, el('span', { text: label }), el('b', { text: humanize(pipelineLabel(value)) })))))));
  // 9b. Sygnały intencji powiązane z firmą (HUMAN APPROVAL; nic nie jest publikowane).
  const linked = (state.intentItems || []).filter((item) => item.company_key === r.key);
  parts.push(section('9b · Sygnały intencji', el('div', { class: 'card' },
    linked.length ? el('ul', { class: 'auto-runs' }, linked.map((item) => el('li', {}, el('b', { text: `${INTENT_LEVEL_PL[item.intent_level] || item.intent_level} · ${item.intent_score}` }), ` · ${SOURCE_PL[item.source]?.[0] || item.source} · ${fmtDay(item.created_at)} · ${item.status === 'NEW' ? 'czeka na decyzję' : item.status === 'RESPONSE_APPROVED' ? 'odpowiedź zatwierdzona (nieopublikowana)' : 'odrzucony'}`)))
      : el('p', { class: 'muted', text: 'Brak sygnałów powiązanych z tą firmą.' }),
    el('button', { type: 'button', class: 'ghost', text: 'Dodaj sygnał dla tej firmy', onclick: () => {
      state.intentCompany = { key: r.key, name: r.name.trading || r.name.legal };
      $('intent-for').textContent = `Powiązanie: ${state.intentCompany.name}`; $('intent-for').hidden = false;
      showTab('intencje', { restore: false }); $('intent').open = true; closeDrawer(); $('intent-text').focus();
    } }))));
  // 10. Oś firmy: od Discovery do raportu poprawy (stan z faktów).
  const TL_PL = { DISCOVERED: 'Odkryta', LEAD: 'Lead', APPROVED: 'Zatwierdzona', AUDITED: 'Audyt', PROPOSAL: 'Propozycja', CLIENT_INTERESTED: 'Klient zainteresowany',
    CONTRACT: 'Umowa', PROJECT: 'Projekt', WORK_COMPLETED: 'Prace wykonane', RE_AUDIT: 'Re-audyt', IMPROVEMENT_REPORT: 'Raport poprawy' };
  const TL_STATE = { done: 'zrobione', current: 'teraz', pending: 'czeka', attention: 'wymaga uwagi', not_applicable: 'nie dotyczy' };
  if (Array.isArray(r.timeline)) parts.push(section('10 · Oś firmy', el('div', { class: 'card' }, el('ol', { class: 'timeline' }, r.timeline.map((t, i) =>
    el('li', { class: `tl-${t.state}`, style: `--i:${i}`, title: TL_STATE[t.state] || t.state },
      el('span', { class: 'tl-dot' }), el('b', { text: TL_PL[t.stage] || t.stage }),
      el('em', { text: [TL_STATE[t.state] || t.state, t.at ? fmtDay(t.at) : null, t.note].filter(Boolean).join(' · ') })))))));
  parts.push(el('p', { class: 'muted', style: 'font-size:12px;margin-top:22px', text: 'Widok tylko do odczytu. Kontakt z firmą to osobna, ręczna decyzja poza tym systemem.' }));
  // Druga kolejność: najpierw strona. Nie trafia do pierwszej wiadomości.
  const social = [r.contact.facebook && 'Facebook', r.contact.instagram && 'Instagram'].filter(Boolean);
  if (social.length && !r.removed) parts.push(el('p', { class: 'muted', text: `SOCIAL AUTOMATION OPPORTUNITY (druga kolejność): profil ${social.join(' i ')}. Temat na później, dopiero gdy rozmowa o stronie ma sens.` }));
  $('drawer-body').replaceChildren(...parts, removalBox(r));
}

/* ---------- Zdarzenia ---------- */
function setFilter(patch) { Object.assign(state.filters, patch); state.offset = 0; render(); }
$('f-q').value = state.filters.q;
for (const key of ['status', 'website', 'facebook', 'audit', 'lead', 'package', 'source']) $(`f-${key}`).value = state.filters[key];
for (const tab of document.querySelectorAll('.c360-tab')) {
  tab.addEventListener('click', () => {
    showTab(tab.dataset.tab, { restore: false });
    scrollToSection(tab.dataset.tab);
  });
  tab.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    const next = TABS[(TABS.indexOf(tab.dataset.tab) + (event.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
    showTab(next, { restore: false }); scrollToSection(next); $(`tab-${next}`).focus({ preventScroll: true });
  });
}
$('attn-open').addEventListener('click', () => { showTab('zadania', { restore: false }); window.scrollTo({ top: 0, behavior: 'auto' }); });
$('to-top').addEventListener('click', () => document.querySelector('.c360-panel:not([hidden])').scrollIntoView({ behavior: motion(), block: 'start' }));
showTab(view.tab, { restore: false, initial: true });
persistDetails($('decide'), 'decide', true);
persistDetails($('intent'), 'intent', true);
let debounce;
$('f-q').addEventListener('input', (event) => { clearTimeout(debounce); debounce = setTimeout(() => setFilter({ q: event.target.value.trim() }), 200); });
for (const key of ['status', 'website', 'facebook', 'audit', 'lead', 'package', 'source']) $(`f-${key}`).addEventListener('change', (event) => setFilter({ [key]: event.target.value }));
function resetFilters() {
  for (const key of Object.keys(state.filters)) { state.filters[key] = ''; const input = $(`f-${key}`); if (input) input.value = ''; }
  state.kpi = '';
  state.offset = 0;
}
$('f-reset').addEventListener('click', () => { resetFilters(); $('f-view').value = ''; state.all = byView(state.everything || []); render(); });
// KPI i kafelki: jedno przewidywalne zachowanie – zakładka FIRMY, filtr, początek wyników na ekranie. „Wszystkie firmy” czyści filtry.
for (const button of document.querySelectorAll('.kpi-btn')) button.addEventListener('click', () => {
  if (button.dataset.kpi === '') resetFilters(); else { state.kpi = button.dataset.kpi; state.offset = 0; }
  goToResults();
});
$('prev').addEventListener('click', () => { state.offset = Math.max(0, state.offset - PAGE); render(); $('results').scrollIntoView({ behavior: motion(), block: 'start' }); });
$('next').addEventListener('click', () => { state.offset += PAGE; render(); $('results').scrollIntoView({ behavior: motion(), block: 'start' }); });
$('scrim').addEventListener('click', closeDrawer);
$('drawer-close').addEventListener('click', closeDrawer);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !$('drawer').hidden) closeDrawer(); });


/* ---------- SOCIAL INTENT: sygnał → HIGH INTENT → sugerowana odpowiedź → HUMAN APPROVAL (bez publikowania) ---------- */
const INTENT_LEVEL_PL = { HIGH: 'wysoka', MEDIUM: 'średnia', LOW: 'niska' };
function openIntent(id) {
  showTab('intencje', { restore: false }); $('intent').open = true;
  document.getElementById(`intent-${id}`)?.scrollIntoView({ behavior: motion(), block: 'start' });
}
async function loadIntent() {
  const data = await api('/api/intent').catch(() => null);
  if (!data) { $('intent-count').textContent = '–'; return; }
  $('intent-count').textContent = `${data.totals.HIGH} wysokich · ${data.totals.NEW} nowych`;
  const highNew = data.items.filter((item) => item.intent_level === 'HIGH' && item.status === 'NEW').length;
  $('wq-intent').textContent = String(highNew);
  $('wq-intent-btn').classList.toggle('zero', !highNew);
  $('intent-count').className = `pill ${data.totals.HIGH ? 'ok' : ''}`;
  state.intentItems = data.items;
  $('intent-list').replaceChildren(...(data.items.length ? data.items.map(intentCard) : [el('p', { class: 'note', text: 'Brak sygnałów. Wklej post, w którym ktoś szuka strony, SEO lub pomocy z rezerwacjami.' })]));
  renderUrgentIntent(data.items);
  const wanted = /^#intent=(\d+)$/.exec(location.hash);
  if (wanted) { history.replaceState(null, '', location.pathname); openIntent(wanted[1]); }
}
const WATCH_STATUS_PL = { MANUAL_WATCH: 'MANUAL WATCH', OFFICIAL_API_AVAILABLE: 'OFFICIAL API AVAILABLE', UNAVAILABLE: 'UNAVAILABLE', NEEDS_REVIEW: 'NEEDS REVIEW' };
async function loadWatch() {
  const data = await api('/api/intent-watch').catch(() => null);
  if (!data) { $('watch-count').textContent = '–'; return; }
  $('watch-count').textContent = String(data.items.length);
  $('intent-watch-urls').replaceChildren(...data.items.filter((w) => w.enabled).map((w) => el('option', { value: w.source_url })));
  const change = async (id, body) => {
    try { await adminPost(`/api/intent-watch/${id}`, body); await loadWatch(); }
    catch (cause) { $('watch-status').textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; }
  };
  $('watch-list').replaceChildren(...data.items.map((w) => {
    const note = el('input', { type: 'text', maxlength: '500', placeholder: 'Notatka', 'aria-label': 'Notatka' });
    note.value = w.manual_note || '';
    return el('li', { class: w.enabled ? '' : 'off' },
      el('a', { href: w.source_url, target: '_blank', rel: 'noopener noreferrer', text: w.label || w.source_url }),
      el('span', { class: 'sub', text: `${w.source_type} · ${WATCH_STATUS_PL[w.status]}${w.enabled ? '' : ' · wyłączone'} · dodał: ${w.added_by}${w.last_checked ? ` · sprawdzone ${fmtDay(w.last_checked)}` : ''}` }),
      note,
      el('div', { class: 'intent-row' },
        el('button', { type: 'button', class: 'ghost', text: 'Zapisz notatkę', onclick: () => change(w.id, { manual_note: note.value }) }),
        el('button', { type: 'button', class: 'ghost', text: 'Sprawdzone', onclick: () => change(w.id, { checked: true }) }),
        el('button', { type: 'button', class: 'ghost', text: w.enabled ? 'Wyłącz' : 'Włącz', onclick: () => change(w.id, { enabled: !w.enabled }) }),
        el('button', { type: 'button', class: 'ghost', text: 'Usuń', onclick: () => { if (window.confirm('Usunąć to źródło z listy?')) change(w.id, { remove: true }); } })));
  }));
}
$('watch-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const urls = $('watch-urls').value.split(/\s+/).filter(Boolean);
    const data = await adminPost('/api/intent-watch', { urls, label: $('watch-label').value.trim() || null, added_by: askName('Dodaj źródła', 'Watchlista') });
    $('watch-form').reset();
    $('watch-status').textContent = `Dodano ${data.added}, duplikaty ${data.duplicates}, odrzucone ${data.invalid.length}.`;
    loadWatch();
  } catch (cause) { $('watch-status').textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; }
});
$('intent-for').addEventListener('click', () => { state.intentCompany = null; $('intent-for').hidden = true; });
$('intent-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const status = $('intent-status');
  status.textContent = 'Trwa…';
  try {
    const name = askName('DODAJ sygnał', 'Skrzynka intencji');
    const body = { source: $('intent-source').value, text: $('intent-text').value, url: $('intent-url').value.trim() || null, location: $('intent-location').value.trim() || null, company_key: state.intentCompany?.key || null, created_by: name,
      source_url: $('intent-source-url').value.trim() || null, business_name: $('intent-business').value.trim() || null,
      business_url: $('intent-business-url').value.trim() || null, author_public: $('intent-author').value.trim() || null };
    const data = await adminPost('/api/intent', body);
    $('intent-form').reset();
    state.intentCompany = null; $('intent-for').hidden = true;
    status.textContent = data.signal.duplicate ? `Ten post już jest (sygnał #${data.signal.id}).` : `Dodano: ${data.signal.intent_label}.`;
    loadIntent();
  } catch (cause) { status.textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; }
});
// Karty rysujemy dopiero po sprawdzeniu sesji (inaczej przyciski zostają wyłączone): patrz loadAdmin() niżej.

/* ---------- AUTOMATION: stan automatu po HUMAN_APPROVAL + ręczny przebieg (nikogo nie kontaktuje) ---------- */
async function loadAutomation() {
  const a = await api('/api/automation').catch(() => null);
  if (!a) { $('auto-text').textContent = 'Stan automatu niedostępny'; return; }
  const on = a.handoff_interval_min > 0;
  $('auto-dot').className = `auto-dot ${on ? 'on' : 'off'}`;
  const last = a.last_handoff?.generated_at ? `ostatni przebieg ${fmtDay(a.last_handoff.generated_at)} ${new Date(a.last_handoff.generated_at).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}` : 'jeszcze nie uruchomiono';
  const q = a.audit_queue;
  const hm = (iso) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  const outcome = (run) => !run.ok ? 'BŁĄD' : (run.audits?.failed || run.counts?.NEEDS_HUMAN || run.counts?.AWAITING_AUDIT) ? 'CZĘŚCIOWO' : 'OK';
  const lastRun = (a.recent_runs || [])[0];
  const live = a.handoff_running ? `TRWA (od ${hm(a.handoff_started_at)})` : on && a.next_handoff_at ? `następny ${hm(a.next_handoff_at)}` : null;
  const retries = Array.isArray(a.retries) ? a.retries : [];
  $('auto-text').textContent = `Przekazanie po zatwierdzeniu: ${on ? `AKTYWNE co ${a.handoff_interval_min} min` : 'interwał wyłączony (ręcznie)'}${live ? ` · ${live}` : ''}${lastRun ? ` · ostatni wynik: ${outcome(lastRun)}` : ''}${retries.length ? ` · ponowienia: ${retries.map((r) => `${r.company} (${r.stage}, próba ${r.attempts}${r.state === 'failed' ? ', nieudany' : `, ${hm(r.next_at)}`})`).join('; ')}` : ''} · ${last} · kolejka audytów: ${q.queued} w kolejce, ${q.running} w toku, ${q.failed} nieudanych${a.batch_running ? ' · trwa partia audytów' : ''} · outreach zatrzymany`;
  const runs = Array.isArray(a.recent_runs) ? a.recent_runs : [];
  const TRIGGER_PL = { manual: 'ręcznie', interval: 'interwał', cli: 'CLI' };
  $('auto-runs').replaceChildren(...(runs.length ? runs.map((run) => el('li', { class: run.ok ? '' : 'bad' },
    el('b', { text: `${fmtDay(run.at)} ${hm(run.at)}` }),
    ` · ${TRIGGER_PL[run.trigger] || run.trigger} · ${outcome(run)} · `,
    run.ok ? `import ${run.imported ?? 0} · audyty ${run.audits ? `${run.audits.signalsDone}+${run.audits.pageSpeedDone} etapów${run.audits.failed ? `, ${run.audits.failed} błędów` : ''}` : '0'} · gotowe ${run.counts?.READY_FOR_HUMAN_REVIEW ?? 0}, czeka ${run.counts?.AWAITING_AUDIT ?? 0}, wymaga Ciebie ${run.counts?.NEEDS_HUMAN ?? 0}`
      : `BŁĄD: ${run.error || 'nieznany'}`,
    ...(run.reviews || []).map((rv) => el('div', { class: 'sub' }, rv.company ? companyLink(`lead:${rv.lead_id}`, rv.company) : null, ` ${rv.company ? '· ' : ''}lead #${rv.lead_id} · ${pipelineLabel(rv.status)} · ${{ imported: 'nowy import', existing_firm: 'istniejąca firma', alias: 'alias', domain_match: 'ta sama domena', linkaro_sync: 'synchronizacja LINKARO', ambiguous: 'niejednoznaczne', not_applicable: 'bez strony' }[rv.dedup] || rv.dedup} · audyt ${rv.audit_score ?? '–'} · ${rv.package} od ${money(rv.price_from)}`))))
    : [el('li', { class: 'muted', text: 'Brak zapisanych przebiegów.' })]));
  $('auto-run').disabled = !a.handoff_available || !admin.authenticated;
  $('auto-auth-note').hidden = admin.authenticated;
  $('auto-run').title = a.handoff_available ? 'Jeden przebieg: zatwierdzone leady → import → audyt → wycena → gotowe do przeglądu. Nic nie jest wysyłane.' : 'Niedostępne: brak skonfigurowanych danych dostępu do LINKARO';
}
$('auto-run').addEventListener('click', async () => {
  const button = $('auto-run');
  const status = $('auto-status');
  button.disabled = true;
  status.textContent = 'Trwa przekazanie…';
  try {
    const data = await adminPost('/api/growth-handoff');
    const c = data.counts || {};
    status.textContent = data.skipped ? 'Już trwa.' : `Gotowe: ${data.imported ?? 0} zaimportowanych · ${c.READY_FOR_HUMAN_REVIEW ?? 0} do przeglądu · ${c.AWAITING_AUDIT ?? 0} czeka na audyt · ${c.NEEDS_HUMAN ?? 0} wymaga Ciebie. Nic nie wysłano.`;
    load();
  } catch (cause) { status.textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; }
  button.disabled = false;
  loadAutomation();
});
/* ---------- DECIDE LEADS: zestawienie do decyzji HUMAN_APPROVAL (bez rekomendacji systemu) ---------- */
function decideCard(d) {
  const rec = { key: d.key, name: { legal: d.name } };
  return el('article', { class: 'decide-card' },
    el('header', { class: 'mail-head' },
      el('div', {}, el('strong', {}, companyLink(d.key, d.name)), el('div', { class: 'sub', text: [d.ch_number ? `CH ${d.ch_number}` : null, d.location].filter(Boolean).join(' · ') || '–' })),
      el('span', { class: `score-badge ${d.lead.score >= 70 ? 'hi' : d.lead.score >= 50 ? 'mid' : ''}`, text: String(d.lead.score) })),
    el('div', { class: 'decide-facts' },
      el('span', {}, el('em', { text: 'Strona ' }), d.website.url ? el('a', { href: d.website.url, target: '_blank', rel: 'noopener noreferrer', text: d.website.url.replace(/^https?:\/\//, '').replace(/\/$/, '') }) : 'nie znaleziono',
        d.website.verification ? el('span', { class: `pill ${d.website.verification.level === 'confirmed' ? 'ok' : d.website.verification.level === 'reject' ? 'bad' : 'partial'}`, text: LEVEL_LABEL[d.website.verification.level] || d.website.verification.level }) : null),
      el('span', {}, el('em', { text: 'Audyt ' }), d.audit ? `${d.audit.score}/100 · ${d.audit.grade || '–'} · ${fmtDay(d.audit.date)}` : d.track === 'website_build' ? 'niepotrzebny' : 'po zatwierdzeniu'),
      el('span', {}, el('em', { text: 'Obszar ' }), `${SERVICE_LABEL[d.lead.service] || d.lead.service}`)),
    el('div', { class: 'chips' }, d.lead.reasons.map((r) => el('span', { class: 'chip', text: reasonLabel(r) }))),
    d.warnings.length ? el('ul', { class: 'decide-warn' }, d.warnings.map((w) => el('li', { class: w.level, text: w.text }))) : null,
    el('p', { class: 'decide-after', text: `Po zatwierdzeniu: ${d.after_approval}` }),
    decisionButtons(rec));
}
/* BLOCKED-CATEGORY:BEGIN — tylko prezentacja: nazywa powód z odpowiedzi serwera. Nie zmienia żadnej blokady ani kolejki. */
const BLOCKED_KIND = {
  WAIT_DATA: { tag: 'OCZEKUJE NA DANE', tone: 'warn', lead: 'System czeka na dane. Nic nie trzeba robić.' },
  PRIOR_CONTACT: { tag: 'KONTAKT JUŻ WYKONANY', tone: 'bad', lead: null },
  HARD_BLOCK: { tag: 'HARD BLOCK', tone: 'bad', lead: 'Trwała blokada: wiadomość nie wyjdzie.' },
  NEEDS_OSKAR: { tag: 'NEEDS OSKAR', tone: 'warn', lead: 'Potrzebna Twoja decyzja.' },
};
const BLOCKED_RULES = [
  { pattern: /nie udało się ustalić typu odbiorcy/i, kind: 'WAIT_DATA' },
  { pattern: /nie udało się odczytać historii/i, kind: 'WAIT_DATA' },
  { pattern: /LINKARO już wysłało/i, kind: 'PRIOR_CONTACT', who: 'LINKARO' },
  { pattern: /Tidyrow już napisało/i, kind: 'PRIOR_CONTACT', who: 'Tidyrow' },
];
/** Kategoria zablokowanej wiadomości na podstawie tekstu powodu. Nieznany powód = trwała blokada, nigdy zadanie dla Oskara. */
function blockedInfo(reason) {
  const text = String(reason || '').replace(/^Pomijana przy wysyłce\.\s*/, '').trim();
  const rule = BLOCKED_RULES.find((item) => item.pattern.test(text));
  const kind = rule ? rule.kind : 'HARD_BLOCK';
  return { kind, ...BLOCKED_KIND[kind], text: text || 'Powód nieokreślony.', who: rule?.who ?? null };
}
function blockedStatusNodes(info) {
  const nodes = [el('b', { class: `ready-tag ${info.tone}`, text: info.tag })];
  if (info.kind === 'PRIOR_CONTACT') nodes.push(el('span', { text: `${info.who} skontaktowało się wcześniej. Nie wysyłamy drugiej wiadomości First Contact.` }));
  else if (info.lead) nodes.push(el('span', { text: info.lead }));
  nodes.push(el('span', { class: 'muted', text: info.text }));
  return nodes;
}
/* BLOCKED-CATEGORY:END */

/* ---------- Wiadomości: zadania osobno, gotowe osobno. Pełna treść dopiero w podglądzie. ---------- */
function queueRow(item) {
  const ready = item.lane === 'READY';
  const win = item.window;
  const optional = win && win.state === 'OPTIONAL_OSKAR_REVIEW' ? `Opcjonalna weryfikacja: ${timeLeft(win.deadline)}` : null;
  const status = item.skipped ? blockedStatusNodes(blockedInfo(item.skipped))
    : !ready ? (win?.state === 'NEEDS_OSKAR'
      ? [el('b', { class: `ready-tag ${BLOCKED_KIND.NEEDS_OSKAR.tone}`, text: BLOCKED_KIND.NEEDS_OSKAR.tag }), el('span', { text: item.task })]
      : [el('b', { class: 'ready-tag warn', text: 'Do weryfikacji' }), el('span', { text: item.task })])
      : optional ? [el('b', { class: 'ready-tag warn', text: 'Opcjonalna weryfikacja' }), el('span', { text: timeLeft(win.deadline) })]
        : [el('b', { class: 'ready-tag', text: 'Gotowe do kolejki' }), el('span', { text: 'Wszystkie bramki PASS · nic nie wyszło' })];
  const actions = [el('button', { type: 'button', class: 'ghost approve', text: 'Podgląd', onclick: () => openPreview(item.key, item.kind) })];
  if (ready && win && !item.skipped) actions.push(...actionButton('Do weryfikacji', async () => {
    await postAction(item.key, `messages/${item.kind}`, { action: 'request_review', decided_by: 'Oskar' });
    await loadMessageQueue();
    load();
    return 'Wstrzymana. Jest w „Moich zadaniach”.';
  }));
  return el('article', { class: 'ready-row' },
    el('h4', {}, companyLink(item.key, item.company)),
    el('p', { class: 'ready-type', text: `${item.type} · ${item.channel}` }),
    el('p', { class: item.review === 'PASS' ? 'ready-ok' : 'ready-bad', text: item.review === 'PASS' ? '✓ Sprawdzona przez system' : 'Communication Review: FAIL' }),
    el('p', { class: 'ready-state' }, ...status),
    el('div', { class: 'msg-actions ready-foot' }, ...actions));
}
let messageItems = null;
let readyFilter = 'all';
// Każdy filtr ma jedną definicję: WSZYSTKIE = cały zbiór; GOTOWE = wszystkie bramki PASS; ZABLOKOWANE = twarda blokada z powodem; DO WERYFIKACJI = tylko to, co Oskar oznaczył.
const READY_FILTERS = [
  ['all', 'Wszystkie', () => true],
  ['queue', 'Gotowe do kolejki', (item) => item.window?.state === 'READY_FOR_QUEUE'],
  ['blocked', 'Zablokowane', (item) => Boolean(item.skipped)],
  ['review', 'Do weryfikacji', (item) => item.window?.state === 'OSKAR_REVIEW_REQUESTED'],
];
function renderReady() {
  if (!messageItems) {
    $('ready-msg-sum').replaceChildren(el('span', { text: 'Lista niedostępna.' }));
    $('ready-filters').replaceChildren();
    $('ready-msg-list').replaceChildren();
    return;
  }
  const queued = messageItems.filter(READY_FILTERS[1][2]).length;
  const blocked = messageItems.filter(READY_FILTERS[2][2]).length;
  $('ready-msg-sum').replaceChildren(el('b', { text: `${queued} gotowych do kolejki` }), ...(blocked ? [el('span', { text: `${blocked} zablokowanych (z powodem)` })] : []));
  $('ready-filters').replaceChildren(...READY_FILTERS.map(([id, label, match]) => el('button', { type: 'button', class: 'ready-chip', 'aria-pressed': String(readyFilter === id), text: `${label} · ${messageItems.filter(match).length}`, onclick: () => { readyFilter = id; renderReady(); } })));
  const list = messageItems.filter(READY_FILTERS.find(([id]) => id === readyFilter)[2]);
  $('ready-msg-list').replaceChildren(...(list.length ? list.map(queueRow) : [el('p', { class: 'muted', text: 'Brak wiadomości w tym widoku.' })]));
}
async function loadMessageQueue() {
  const data = await api('/api/company360/message-queue').catch(() => null);
  messageItems = data ? data.items : null;
  const tasks = (messageItems ?? []).filter((item) => item.lane === 'TASK');
  $('msgq-sum').textContent = data ? `· ${tasks.length}` : '· niedostępne';
  $('msgq-list').replaceChildren(...(!data ? [el('p', { class: 'note', text: 'Lista niedostępna.' })] : tasks.length ? tasks.map(queueRow) : [el('p', { class: 'muted', text: 'Żadna wiadomość nie wymaga Twojego działania.' })]));
  renderReady();
  if (data?.mailbox_review?.due) $('msgq-list').prepend(mailboxCard(data.mailbox_review));
}
/** Zadanie ręczne: system przypomina, poczty nie usuwa. */
function mailboxCard(review) {
  return el('article', { class: 'ready-row' },
    el('h4', { text: 'Przegląd skrzynek IONOS i Gmail' }),
    el('p', { class: 'sub', text: `Ręcznie, co 6 miesięcy. Termin: ${review.next_due}. Usuń pocztę, której okres przechowywania minął (zostaw sprzeciwy i dokumenty klientów).` }),
    el('div', { class: 'msg-actions ready-foot' }, ...actionButton('Przegląd zrobiony', async () => {
      await adminPost('/api/company360/mailbox-review', {});
      await loadMessageQueue();
      return 'Zapisane.';
    })));
}
/** Podgląd w bocznym panelu: tylko ta wiadomość, dokładnie ten HTML, który dostanie nadawca. */
async function openPreview(key, kind) {
  openKey = key;
  lastFocus = document.activeElement;
  $('scrim').hidden = false;
  $('drawer').hidden = false;
  $('drawer-body').replaceChildren(el('p', { class: 'muted', text: 'Wczytywanie…' }));
  $('drawer-close').focus();
  try {
    const base = `/api/company360/${encodeURIComponent(key)}`;
    const [record, msgs] = await Promise.all([api(base), api(`${base}/messages`)]);
    const message = msgs.messages.find((m) => m.kind === kind);
    if (!message) throw new Error('tej wiadomości już nie ma');
    $('drawer-body').replaceChildren(el('h3', { text: record.name.trading || record.name.legal }), messageCard(record, message, msgs.recipient, false, true));
  } catch (cause) {
    $('drawer-body').replaceChildren(el('p', { class: 'note bad', text: `Nie udało się wczytać podglądu (${cause instanceof Error ? cause.message : 'błąd'}).` }));
  }
}

/* ---------- Client Inbox: rozmowy wg firm; nic nie jest wysyłane ---------- */
const CLASSES = ['AUDIT_INTERESTED', 'PROPOSAL_INTERESTED', 'GENERAL_INTEREST', 'NOT_INTERESTED', 'QUESTION', 'PRICE_QUESTION', 'CALL_REQUEST', 'MEETING_REQUEST', 'DO_NOT_CONTACT', 'OUT_OF_OFFICE', 'BOUNCE', 'UNRELATED', 'UNCERTAIN'];
function inboxCard(items) {
  const last = items[0];
  const act = (label, run) => actionButton(label, async () => { await run(); await loadInbox(); load(); return 'Zapisane'; });
  const post = (what, body) => adminPost(`/api/inbox/${last.id}/${what}`, body);
  const who = last.company || 'Nieprzypisana wiadomość (NEEDS HUMAN MATCHING)';
  const pick = el('select', { 'aria-label': 'Popraw klasyfikację' }, el('option', { value: '', text: 'Popraw analizę…' }), CLASSES.map((c) => el('option', { value: c, text: c.replaceAll('_', ' ') })));
  pick.addEventListener('change', async () => {
    if (!pick.value) return;
    try { await post('classify', { classification: pick.value, by: askName('POPRAW ANALIZĘ', who) }); await loadInbox(); load(); } catch (cause) { alert(cause instanceof Error ? cause.message : 'Niepowodzenie'); }
  });
  return el('article', { class: 'card msg-card' },
    el('div', { class: 'rec', text: last.needs_damian ? 'WYMAGA CIEBIE' : last.handled ? 'ZAŁATWIONE' : 'OBSŁUŻONE PRZEZ SYSTEM' }),
    el('h4', {}, last.company_key ? companyLink(last.company_key, who) : who),
    el('p', { class: 'sub', text: `${last.brand} · od: ${last.from_address} · ${fmtDay(last.received_at)} · wcześniej: ${last.previous || 'brak wysłanej wiadomości'} · wiadomości: ${items.length}` }),
    el('p', {}, el('b', { text: last.subject })),
    el('pre', { class: 'contract-text', text: last.text }),
    el('p', {}, el('b', { text: 'Analiza: ' }), `${last.summary} (${Math.round(last.confidence * 100)}%) · ${last.action}${last.return_date ? ` · powrót: ${last.return_date}` : ''}`),
    last.attachments.length ? el('p', { class: 'sub', text: `Załączniki (tylko opis, nieotwierane): ${last.attachments.map((a) => a.name).join(', ')}` }) : null,
    last.reply ? replyPreview(last) : null,
    last.next_action ? el('p', {}, el('b', { text: 'Następna akcja: ' }), last.next_action) : null,
    el('div', { class: 'msg-actions' },
      ...(last.company_key ? actionButton('OTWÓRZ', async () => { openDrawer(last.company_key, 'communication'); return ''; }) : act('PRZYPISZ DO FIRMY', async () => {
        const q = askText('Fragment nazwy firmy:');
        const found = (await api(`/api/company360?limit=5&q=${encodeURIComponent(q)}`)).items;
        if (found.length !== 1) throw new Error(found.length ? `Pasuje kilka firm: ${found.map((f) => f.name).join(', ')}. Podaj dokładniej.` : 'Brak takiej firmy');
        await post('match', { company_key: found[0].key, by: askName('PRZYPISZ', found[0].name) });
      })),
      ...(last.handled ? [] : act('ZAŁATWIONE', () => post('handled', { by: askName('ZAŁATWIONE', who) }))),
      pick));
}
function mailboxText(box) {
  if (!box || !box.configured) return 'Skrzynka pocztowa Tidyrow nie jest podłączona.';
  if (!box.inbox_ok) return `Skrzynka podłączona, ale od dłuższego czasu nie udało się jej odczytać${box.last_ok ? ` (ostatnio ${fmtDay(box.last_ok)})` : ''}.`;
  return `Skrzynka działa · sprawdzona ${new Date(box.last_ok).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })} · brak nowych wiadomości.`;
}
async function loadInbox() {
  const data = await api('/api/inbox').catch(() => null);
  const groups = new Map();
  for (const item of data ? data.items : []) { const key = item.company_key || `?${item.from_address}`; groups.set(key, [...(groups.get(key) || []), item]); }
  $('inbox-sum').textContent = data ? `· ${groups.size} rozmów · ${data.items.filter((i) => i.needs_damian).length} wymaga Ciebie` : '· niedostępne';
  $('inbox-list').replaceChildren(...(!data ? [el('p', { class: 'note', text: 'Skrzynka niedostępna.' })]
    : groups.size ? [...groups.values()].map(inboxCard) : [el('p', { class: 'note', text: mailboxText(data.mailbox) })]));
}
function conversationView(r) {
  const box = el('div', { class: 'conversation' });
  api(`/api/company360/${encodeURIComponent(r.key)}/conversation`).then((data) => {
    box.replaceChildren(el('h4', { text: 'Rozmowa z klientem' }), ...(data.entries.length ? data.entries.map((e) => el('div', { class: `turn turn-${e.who === 'CLIENT' ? 'client' : 'us'}` },
      el('p', { class: 'sub', text: `${e.who === 'CLIENT' ? 'KLIENT' : e.who} → ${e.label} · ${fmtDay(e.at)} · ${e.state}` }),
      el('p', {}, el('b', { text: e.subject })), el('pre', { class: 'contract-text', text: e.text }))) : [el('p', { class: 'muted', text: 'Jeszcze nic nie wyszło i nic nie przyszło.' })]));
    // Sugerowana odpowiedź na ostatnią wiadomość klienta: dokładnie tak, jak wyjdzie w tym wątku.
    api('/api/inbox').then(({ items }) => {
      const last = items.find((item) => item.company_key === r.key && item.reply);
      if (last) box.append(replyPreview(last));
    }).catch(() => undefined);
  }).catch(() => box.replaceChildren(el('p', { class: 'note', text: 'Rozmowa niedostępna.' })));
  return box;
}
function replyPreview(item) {
  return el('details', { class: 'mail-preview' }, el('summary', { text: `Sugerowana odpowiedź · ${item.reply.status === 'CONTENT_READY' ? 'GOTOWA · NIEWYSŁANA' : 'do Twojego przeglądu · NIEWYSŁANA'}` }),
    mailFrame(`/api/inbox/${item.id}/reply.html`, `Email preview: ${item.reply.subject}`));
}
async function loadDecisions() {
  const data = await api('/api/company360/decisions').catch(() => null);
  $('decide-list').replaceChildren(...(!data ? [el('p', { class: 'note', text: 'Lista decyzji niedostępna.' })]
    : data.items.length ? data.items.map(decideCard) : [el('p', { class: 'note', text: 'Brak wyjątków.' })]));
}
$('wq-decide-btn').addEventListener('click', () => { showTab('zadania', { restore: false }); $('decide').open = true; $('decide').scrollIntoView({ behavior: motion(), block: 'start' }); });
$('decide').addEventListener('toggle', () => { if ($('decide').open) loadDecisions(); });
$('ready').addEventListener('toggle', () => { if ($('ready').open) loadReady(); });
$('wq-intent-btn').addEventListener('click', () => { showTab('intencje', { restore: false }); $('intent').open = true; $('intent').scrollIntoView({ behavior: motion(), block: 'start' }); });
/* ---------- Control Center: trzy przełączniki i czerwony hamulec ---------- */
const CTL = [
  ['automation', 'Automatyka', 'Włączona', 'Wstrzymana', 'WŁĄCZ', 'WSTRZYMAJ', 'Wznowić automatyczne wyszukiwanie, audyty i przygotowanie wiadomości?'],
  ['auto_send', 'Automatyczna wysyłka', 'Włączona', 'Wyłączona', 'WŁĄCZ', 'WYŁĄCZ', 'Chcesz umożliwić automatyczne wysyłanie wiadomości, które przejdą wszystkie wymagane bramki?'],
  ['outreach', 'Kontakt z klientami', 'Aktywny', 'Zatrzymany', 'WŁĄCZ', 'ZATRZYMAJ', 'Chcesz uruchomić kontakt z klientami? Wyjdą tylko wiadomości, które przejdą wszystkie wymagane bramki.'],
  ['social_posting', 'Publikacje social media', 'Włączone', 'Wyłączone', 'WŁĄCZ', 'WYŁĄCZ', 'Włączyć automatyczne publikowanie postów z harmonogramu?'],
];
/** Blokady pokazujemy dopiero po próbie włączenia, pod tym przełącznikiem, którego dotyczą (maks. 3). */
let ctlBlocked = null;
async function setSwitch(name, enabled, question) {
  const info = $('ctl-info');
  try {
    // Włączenie wysyłki wymaga świadomego potwierdzenia; wyłączenie działa od razu.
    if (enabled && !window.confirm(question)) return;
    if (!admin.authenticated) throw new Error(AUTH_NEEDED);
    ctlBlocked = null;
    const response = await fetch('/api/control', { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRF-Token': admin.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ name, enabled, by: 'Oskar' }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok && data.blockers) ctlBlocked = { name, reasons: data.blockers.map((b) => b.label) };
    else if (!response.ok) throw new Error(data.error?.message || 'Zmiana się nie udała');
    await loadControl();
    info.textContent = ctlBlocked ? '' : 'Zapisano.';
  } catch (cause) {
    info.textContent = cause instanceof Error ? cause.message : 'Zmiana się nie udała';
  }
}
const CAPACITY = { OPEN: ['🟢 PRZYJMUJEMY NOWE PROJEKTY', 'PRZYJMUJEMY'], LIMITED: ['🟡 OGRANICZONA DOSTĘPNOŚĆ', 'OGRANICZONA'], CLOSED: ['🔴 NIE PRZYJMUJEMY NOWYCH PROJEKTÓW', 'WSTRZYMANA'] };
async function setCapacityMode(mode) {
  const info = $('ctl-info');
  try {
    if (!admin.authenticated) throw new Error(AUTH_NEEDED);
    if (!window.confirm(`Ustawić dostępność: ${CAPACITY[mode][0]}?`)) return loadControl();
    const response = await fetch('/api/capacity', { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRF-Token': admin.csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ mode, by: 'Oskar' }) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error?.message || 'Zmiana się nie udała');
    await loadControl();
    load();
    info.textContent = 'Zapisano.';
  } catch (cause) {
    info.textContent = cause instanceof Error ? cause.message : 'Zmiana się nie udała';
  }
}
const GLOBAL_GATES = [['mailbox', 'Skrzynka'], ['smtp', 'SMTP'], ['imap', 'IMAP · Client Inbox'], ['suppression', 'Suppression'], ['business_hours', 'Business hours'], ['capacity', 'Capacity'], ['policy', 'Outreach Policy'], ['privacy', 'Privacy notice']];
/** Małe okno osobno dla kontaktu i dla auto-wysyłki. Polityka i formularz przeglądu otwierają się dopiero na żądanie. */
async function showReadiness(name) {
  try {
    const data = await api('/api/compliance');
    const contact = name === 'outreach';
    const blocked = data.items.some((item) => item.blocking && !item.ok);
    const line = (ok, mark, title, detail) => el('li', { class: ok ? 'is-ok' : 'is-open' }, el('span', { 'aria-hidden': 'true', text: mark }),
      el('span', {}, el('b', { text: title }), detail ? el('span', { class: 'muted', text: ` — ${detail}` }) : null));
    const rows = (items, mark) => el('ul', { class: 'ready-list' }, items.map((item) => line(item.ok, mark, item.label, item.detail)));
    const body = [];
    if (contact) {
      const missing = data.items.filter((item) => item.blocking && !item.ok);
      const who = data.recipients;
      body.push(el('h4', { text: 'Pozostało' }), missing.length ? rows(missing, '⚠') : el('p', { class: 'muted', text: 'Nic. Możesz włączyć kontakt.' }),
        el('h4', { text: 'Odbiorcy' }), el('ul', { class: 'ready-list' },
          line(true, '✓', `${who.qualifying} kwalifikujących się`),
          line(false, '⚠', `${who.unknown} nierozstrzygniętych`, 'zostaną pominięci'),
          line(false, '■', `${who.blocked} zablokowanych`, 'sprzeciw lub brak zgody')));
    } else {
      // Tylko bramki globalne, po jednej linii; firmy liczymy osobno, a dokumenty są pod przyciskiem.
      const who = data.recipients;
      body.push(el('ul', { class: 'ready-list' }, GLOBAL_GATES.map(([key, title]) => {
        const item = data.items.find((entry) => entry.key === key);
        return item ? line(item.ok, item.ok ? '✓' : '⚠', title, item.ok ? '' : item.detail) : null;
      })), el('h4', { text: 'Odbiorcy' }), el('ul', { class: 'ready-list' },
        line(true, '✓', `${who.qualifying} kwalifikujących się`),
        line(false, '⚠', `${who.unknown} nierozstrzygniętych`, 'pomijani'),
        line(false, '■', `${who.blocked} zablokowanych`)));
    }
    const details = el('div', { class: 'ready-details', hidden: true });
    const openButton = el('button', { type: 'button', class: 'ghost', text: 'Otwórz Outreach Policy', 'aria-expanded': 'false', onclick: () => {
      details.hidden = !details.hidden;
      openButton.setAttribute('aria-expanded', String(!details.hidden));
      if (!details.childElementCount) details.append(...policyDetails(data));
    } });
    const on = contact && data.items.find((item) => item.key === 'outreach')?.ok;
    $('ctl-readiness').replaceChildren(el('div', { class: 'ctl-card ready-card' },
      el('b', { class: 'ctl-title', text: contact ? 'Kontakt z klientami' : 'Automatyczna wysyłka' }),
      contact ? ctlStatus(on ? 'green' : 'red', on ? 'AKTYWNY' : 'ZATRZYMANY') : ctlStatus(blocked ? 'yellow' : 'green', blocked ? 'NIEGOTOWA' : 'GOTOWA'),
      ...body.filter(Boolean),
      el('div', { class: 'ready-actions' }, openButton, el('button', { type: 'button', class: 'ctl-more', text: 'Zamknij', onclick: () => $('ctl-readiness').replaceChildren() })),
      details));
    $('ctl-readiness').scrollIntoView({ behavior: motion(), block: 'nearest' });
  } catch (cause) {
    $('ctl-info').textContent = cause instanceof Error ? cause.message : 'Nie udało się pobrać listy';
  }
}
/** Treść polityki, akceptacja właściciela i opcjonalny zapis zewnętrznego przeglądu (tylko administrator). */
function policyDetails(data) {
  const field = (label, attrs = {}) => { const input = el('input', { type: 'text', maxlength: '200', ...attrs }); return [el('label', {}, label, input), input]; };
  const check = (text) => { const input = el('input', { type: 'checkbox' }); return [el('label', { class: 'ctl-check' }, input, el('span', { text })), input]; };
  const status = el('p', { class: 'muted', role: 'status' });
  const post = async (question, payload) => {
    if (!window.confirm(question)) return;
    try {
      await adminPost('/api/compliance', { ...payload, by: 'Oskar', confirm: true });
      $('ctl-readiness').replaceChildren();
      await loadControl();
    } catch (cause) { status.textContent = cause instanceof Error ? cause.message : 'Nie zapisano'; }
  };
  const { policy } = data;
  const out = [el('pre', { class: 'ctl-doc', text: data.document })];
  if (policy.approval) out.push(el('p', {}, el('b', { text: policy.status === 'APPROVED' ? 'Zewnętrzny przegląd: ' : 'Zaakceptowana przez właściciela: ' }),
    `${policy.approval.reviewer}, ${policy.approval.reviewed_at}${policy.approval.includes_linkaro ? ' · obejmuje LINKARO' : ' · tylko Tidyrow'}`),
    guard(el('button', { type: 'button', class: 'ghost', text: 'Wycofaj', onclick: () => post('Wycofać akceptację? Kontakt i auto-wysyłka zostaną zablokowane.', { action: 'withdraw' }) })));
  if (!policy.owner && policy.status !== 'APPROVED') {
    const [nameRow, name] = field('Twoje imię i nazwisko', { autocomplete: 'name' });
    const [readRow, read] = check('Przeczytałem politykę i ocenę uzasadnionego interesu (docs/TIDYROW_LIA_v1.md).');
    const [legalRow, legal] = check('Wiem, że to moja decyzja wewnętrzna, a nie opinia prawna.');
    const [respRow, resp] = check('Jako nadawca odpowiadam za stosowanie tych zasad.');
    const [linkaroRow, linkaro] = check('Obejmij także zaproszenia LINKARO (domyślnie nie).');
    const save = guard(el('button', { type: 'button', class: 'ghost approve', text: 'Akceptuję jako właściciel', disabled: true, onclick: () => post('Zaakceptować tę wersję polityki? Niczego to nie wysyła i nie włącza.',
      { action: 'owner_accept', name: name.value, document_hash: policy.document_hash, includes_linkaro: linkaro.checked, read: read.checked, not_legal_review: legal.checked, responsibility: resp.checked }) }));
    const form = el('div', { class: 'ctl-form' }, nameRow, readRow, legalRow, respRow, linkaroRow, save);
    form.addEventListener('input', () => { save.disabled = !(name.value.trim().includes(' ') && read.checked && legal.checked && resp.checked); });
    out.push(el('h4', { text: 'Akceptacja właściciela' }), form);
  }
  if (policy.status !== 'APPROVED') {
    const [reviewerRow, reviewer] = field('Kto przeglądał');
    const [roleRow, role] = field('Rola (np. solicitor)');
    const [dateRow, date] = field('Data przeglądu', { type: 'date' });
    const [refRow, reference] = field('Dokument / numer sprawy');
    const [linkaroRow, linkaro] = check('Przegląd obejmuje także zaproszenia LINKARO');
    const save = guard(el('button', { type: 'button', class: 'ghost', text: 'Zapisz wynik przeglądu', onclick: () => post('Potwierdzasz, że wskazana osoba faktycznie przejrzała i zaakceptowała tę wersję polityki?',
      { action: 'approve', reviewer: reviewer.value, role: role.value, reviewed_at: date.value, reference: reference.value, document_hash: policy.document_hash, includes_linkaro: linkaro.checked }) }));
    out.push(el('details', {}, el('summary', { text: 'Opcjonalnie: zewnętrzny przegląd' }), el('div', { class: 'ctl-form' }, reviewerRow, roleRow, dateRow, refRow, linkaroRow, save)));
  }
  return [...out, status];
}
/** Typ odbiorcy i kwalifikacja do kontaktu w karcie firmy. */
function eligibilityBox(r) {
  const box = el('div', { class: 'eligibility' });
  const url = `/api/company360/${encodeURIComponent(r.key)}/eligibility`;
  const TYPE = { CORPORATE: 'spółka (corporate)', INDIVIDUAL_OR_OTHER: 'sole trader / osoba / spółka osobowa', UNKNOWN: 'nieznany' };
  const RESULT = { SUPPRESSED: 'NIE KONTAKTOWAĆ', NO_CHANNEL: 'brak kanału', COMPLIANCE_REVIEW_REQUIRED: 'typ nierozstrzygnięty: pomijana', NO_SEND: 'NIE WYSYŁAĆ', POLICY_NOT_APPROVED: 'polityka niezaakceptowana', ELIGIBLE_UNDER_POLICY: 'kwalifikuje się' };
  const paint = (data) => {
    const evidence = el('input', { type: 'text', maxlength: '300', placeholder: 'Na jakiej podstawie?', 'aria-label': 'Podstawa potwierdzenia typu odbiorcy' });
    const type = el('select', { 'aria-label': 'Typ odbiorcy' }, el('option', { value: 'CORPORATE', text: TYPE.CORPORATE }), el('option', { value: 'INDIVIDUAL_OR_OTHER', text: TYPE.INDIVIDUAL_OR_OTHER }));
    const status = el('span', { class: 'muted', role: 'status' });
    box.replaceChildren(el('p', {}, el('b', { text: 'Kwalifikacja do kontaktu: ' }), `${RESULT[data.result] || data.result}. ${data.reason}`),
      el('p', { class: 'muted', text: `Typ odbiorcy: ${TYPE[data.subscriber.type]} (${data.subscriber.basis})` }),
      el('details', {}, el('summary', { text: 'Potwierdź typ odbiorcy' }), el('div', { class: 'ctl-form' }, type, evidence,
        guard(el('button', { type: 'button', class: 'ghost', text: 'Zapisz', onclick: async () => {
          try { paint(await adminPost(url, { type: type.value, evidence: evidence.value, by: 'Oskar' })); } catch (cause) { status.textContent = cause instanceof Error ? cause.message : 'Nie zapisano'; }
        } })), status)));
  };
  api(url).then(paint, () => box.replaceChildren());
  return box;
}
/** Kolor zawsze idzie w parze z tekstem: green = działa, red = wyłączone, yellow = ograniczone/uwaga, grey = niedostępne. */
const ctlStatus = (tone, text) => el('span', { class: `ctl-state tone-${tone}` }, el('i', { class: 'ctl-dot', 'aria-hidden': 'true' }), text);
function ctlCard(title, status, ...rest) {
  return el('div', { class: 'ctl-card' }, el('b', { class: 'ctl-title', text: title }), status, ...rest.filter(Boolean));
}
function switchCard(state, [name, title, on, off, turnOn, turnOff, question]) {
  const enabled = state[name];
  const label = enabled ? turnOff : turnOn;
  // Gdy coś blokuje włączenie, przycisk jest niedostępny, a lista braków jest jedno kliknięcie dalej.
  const reasons = !enabled ? (state.blockers?.[name] || []).map((blocker) => blocker.label) : [];
  const blocked = reasons.length ? reasons : ctlBlocked?.name === name && !enabled ? ctlBlocked.reasons : null;
  return ctlCard(title, ctlStatus(enabled ? 'green' : 'red', enabled ? on : off),
    // Ten przełącznik nie zatrzymuje osobnych publikatorów: mówimy to wprost, żeby „Wyłączone” nie wprowadzało w błąd.
    name === 'social_posting' ? el('span', { class: 'muted ctl-sub', text: 'Dotyczy publikatora LINKARO. Posty TidyRow i zadanie 18:00 działają niezależnie. Outreach i auto-wysyłka nie wpływają na publikacje.' }) : null,
    blocked ? el('div', { class: 'ctl-blocked' }, el('b', { text: `Wymaga działania (${blocked.length})` }),
      el('button', { type: 'button', class: 'ctl-more', text: 'Sprawdź, co brakuje', onclick: () => showReadiness(name) })) : null,
    el('button', { type: 'button', class: `ctl-btn ${enabled ? 'ctl-off' : 'ctl-on'}`, text: label, disabled: Boolean(blocked), 'aria-label': `${label}: ${title}${blocked ? ' (niedostępne)' : ''}`, onclick: () => setSwitch(name, !enabled, question) }));
}
function capacityCard(capacity) {
  if (!capacity) return ctlCard('Dostępność Tidyrow', ctlStatus('grey', 'Stan nieznany'));
  const s = capacity.summary;
  const last = capacity.history[0];
  return el('div', { class: 'ctl-card ctl-wide' }, el('b', { class: 'ctl-title', text: 'Dostępność Tidyrow' }),
    ctlStatus({ OPEN: 'green', LIMITED: 'yellow', CLOSED: 'red' }[capacity.mode] || 'grey', CAPACITY[capacity.mode][0].replace(/^\S+\s/, '')),
    el('select', { 'aria-label': 'Zmień dostępność Tidyrow', title: last ? `Ostatnia zmiana: ${last.changed_by}, ${fmtDay(last.changed_at)}` : '', onchange: (event) => setCapacityMode(event.target.value) },
      ...Object.entries(CAPACITY).map(([value, [label]]) => el('option', { value, text: label, ...(value === capacity.mode ? { selected: true } : {}) }))),
    s ? el('span', { class: 'muted ctl-sub', text: `Aktywne projekty: ${s.active_projects} · Zainteresowani klienci: ${s.interested_clients} · Quality opportunities: ${s.quality_opportunities}` }) : null);
}
const ctlGroup = (title, layout, cards) => el('section', { class: 'ctl-group' }, el('h3', { text: title }), el('div', { class: layout }, ...cards));
async function loadControl() {
  let failed = null;
  const [data, capacity] = await Promise.all([api('/api/control').catch((cause) => { failed = cause; return null; }), api('/api/capacity').catch(() => null)]);
  const s = data?.state;
  if (s) outreachOn = s.outreach;
  const stop = $('ctl-stop');
  const stopped = $('ctl-stopped');
  // Przycisk awaryjny ma sens tylko, gdy outreach działa. Przy nieznanym stanie zostaje dostępny.
  stop.hidden = Boolean(s && !s.outreach);
  stopped.hidden = !stop.hidden;
  if (!s) {
    $('ctl-rows').replaceChildren(ctlCard('Stan systemu', ctlStatus('grey', 'Stan nieznany'), el('span', { class: 'muted', text: data ? 'LINKARO nie odpowiada. Automat traktuje to jak STOP.'
      : failed?.status === 401 ? (admin.authenticated ? 'To urządzenie ma dostęp tylko do Intencji. Sterowanie działa z komputera.' : 'Sesja administratora wygasła. Zaloguj się skrótem „Company 360 – logowanie”.')
        : `Nie udało się pobrać stanu (${failed?.status ? `HTTP ${failed.status}` : 'serwer nie odpowiada'}). Spróbuję ponownie.` })));
    return;
  }
  $('ctl-rows').replaceChildren(
    ctlGroup('Sterowanie', 'ctl-grid', CTL.map((row) => switchCard(s, row))),
    ctlGroup('Operacje', 'ctl-grid', [capacityCard(capacity),
      ctlCard('Kolejka', el('span', { class: 'ctl-queue' }, el('b', { text: String(s.queue.ready) }), ' gotowych', el('br'), el('b', { text: String(s.queue.waiting) }), ' oczekuje'),
        s.queue.ready > 0 && !s.business_hours.open ? el('span', { class: 'muted ctl-sub', text: s.business_hours.next ? `Czeka na okno kontaktu: ${s.business_hours.next}` : 'Czeka na najbliższe okno kontaktu' }) : null)]),
    ctlGroup('System', 'ctl-grid', [ctlCard('Stan systemu', data.health === 'OK' ? ctlStatus('green', 'OK') : ctlStatus('yellow', 'Wymaga uwagi'))]),
  );
}
$('ctl-stop').addEventListener('click', () => setSwitch('outreach', false));
loadAdmin().finally(() => { loadControl(); loadInbox(); loadWatch(); loadIntent(); loadMessageQueue(); loadDecisions(); loadReady(); loadAutomation(); guard($('intent-form').querySelector('button[type=submit]')); setupPhone(); load(); loadLibrary(); });
// Odświeżanie stanu automatu co minutę (interwał działa w tle; widoczny następny przebieg i wynik)
setInterval(() => { if (!document.hidden) loadAutomation(); }, 60_000);

/* ---------- Biblioteka wzorów umów (tylko pobieranie; żaden wzór nie jest zatwierdzony prawnie) ---------- */
async function loadLibrary() {
  try {
    const lib = await api('/api/contracts/library');
    $('lib-status').textContent = `· ${lib.items.length} dokumentów · WZORY – WYMAGAJĄ PRZEGLĄDU PRAWNEGO (prawo Szkocji, tylko klienci biznesowi)`;
    $('lib-list').replaceChildren(...lib.items.map((item) => el('li', { class: 'lib-item' },
      el('div', {}, el('b', { text: `${item.id === 'review' ? '' : `${item.id} · `}${item.title}` }), item.in_engine ? el('span', { class: 'pill ok', text: 'używana w sekcji Umowa' }) : null,
        el('div', { class: 'sub', text: item.use })),
      el('div', { class: 'lib-files' }, item.formats.map((f) => el('a', { class: 'lib-dl', href: f.url, text: `${f.ext.toUpperCase()} · ${Math.round(f.size / 1024)} KB` }))))));
    $('lib-template').replaceChildren(await templateCard());
  } catch {
    $('lib-status').textContent = '· niedostępne';
  }
}

/* ---------- Nazwa firmy = zawsze karta firmy (jedno zachowanie we wszystkich listach) ---------- */
function companyLink(key, name) {
  if (!key) return el('span', { text: name || '–' });
  return el('a', { class: 'co-link', href: `#firma=${encodeURIComponent(key)}`, title: 'Otwórz kartę firmy', text: name || 'Firma',
    onclick: (event) => { event.preventDefault(); event.stopPropagation(); openDrawer(key); } });
}
/* Telefon: parowanie przez QR i unieważnianie (tylko z sesji na komputerze). */
function setupPhone() {
  const status = $('phone-status');
  const run = (work) => async () => { try { status.textContent = 'Trwa…'; await work(); } catch (cause) { status.textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; } };
  const list = async () => {
    if (!admin.authenticated) return;
    const data = await api('/api/devices').catch(() => null);
    $('phone-devices').replaceChildren(...(data?.items || []).filter((d) => d.active).map((d) => el('li', {},
      el('span', { text: `${d.label} · sparowany ${fmtDay(d.created_at)} · ostatnio ${new Date(d.last_seen_at).toLocaleString('pl-PL')} ` }),
      el('button', { type: 'button', class: 'ghost small', text: 'Unieważnij', onclick: run(async () => { await adminPost(`/api/devices/${d.id}/revoke`); status.textContent = 'Telefon odłączony.'; await list(); }) }))));
  };
  guard($('phone-link')).onclick = run(async () => {
    const data = await adminPost('/api/phone-link');
    $('phone-qr').src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.qr)}`; $('phone-qr').hidden = false;
    status.textContent = `Zeskanuj aparatem telefonu (włączony Tailscale). Kod jednorazowy, ważny 5 minut; zastępuje poprzednie parowanie. ${data.address}`;
    setTimeout(() => { $('phone-qr').hidden = true; status.textContent = ''; list(); }, 5 * 60_000);
  });
  window.addEventListener('focus', list);
  $('tab-intencje').addEventListener('click', list);
  list();
}
function openFromHash() {
  const signal = /^#intent=(\d+)$/.exec(location.hash);
  if (signal && document.getElementById(`intent-${signal[1]}`)) { history.replaceState(null, '', location.pathname); openIntent(signal[1]); }
  const match = /^#firma=(.+)$/.exec(location.hash);
  if (match) openDrawer(decodeURIComponent(match[1]));
}
window.addEventListener('hashchange', openFromHash);
openFromHash();

/* ---------- DANE FIRMY: widok, edycja (admin), weryfikacja strony, historia zmian ---------- */
// Pełna karta firmy w grupach. LinkedIn / X: model danych ich nie obsługuje – świadomie pominięte.
const DATA_GROUPS = [
  ['Identity', [['legal_name', 'Nazwa prawna', 'text'], ['trading_name', 'Nazwa handlowa', 'text'], ['ch_number', 'Numer Companies House', 'text']]],
  ['Address', [['address', 'Adres (ulica i numer)', 'text'], ['town', 'Miasto', 'text'], ['postcode', 'Kod pocztowy', 'text'], ['country', 'Kraj (np. GB)', 'text']]],
  ['Contact', [['email', 'E-mail', 'email'], ['phone', 'Telefon', 'tel']]],
  ['Online presence', [['website', 'Strona WWW', 'text'], ['facebook', 'Facebook (adres strony)', 'text'], ['instagram', 'Instagram (@nazwa lub adres)', 'text'], ['contact_form', 'Formularz kontaktowy (adres)', 'text']]],
];
const DATA_FIELDS = [...DATA_GROUPS.flatMap(([, fields]) => fields), ['preferred_contact', 'Preferowany kanał', 'select']];
const PREFERRED_OPTIONS = [['', 'Automatycznie (wyliczany)'], ['EMAIL', 'E-mail'], ['PHONE', 'Telefon'], ['CONTACT_FORM', 'Formularz kontaktowy'], ['FACEBOOK', 'Facebook'], ['OTHER', 'Inny (Instagram)']];
const EVIDENCE_PRESETS = ['Official website', 'Official Facebook page', 'Companies House', 'Google Business listing', 'Telephone directory', 'Verified manually by phone'];
const DATA_TARGET_PL = { LINKARO: ['ok', 'Zapis do LINKARO'], LOCAL_PENDING_SYNC: ['warn', 'WAITING FOR IDENTITY / LINKARO SYNC'], NEEDS_IDENTITY_REVIEW: ['bad', 'NEEDS IDENTITY REVIEW'] };
const WEBSITE_STATE_PL = { manual_unverified: 'Podana ręcznie · sprawdzanie', verified_manual: 'Zweryfikowana ręcznie', verified_auto: '✓ Zweryfikowana przez system', broken: 'Nie działa' };
const CHECK_PL = { PENDING: ['info', 'Sprawdzanie…'], RETRY: ['info', 'Sprawdzanie…'], UNCONFIRMED: ['warn', '⚠ Nie udało się potwierdzić'], AMBIGUOUS: ['warn', '⚠ Wymaga sprawdzenia'], PROBABLE: ['info', 'Prawdopodobny'] };
const channelState = (c) => (c.status === 'VERIFIED' ? ['ok', '✓ Zweryfikowany'] : c.check ? CHECK_PL[c.check] : CH_STATUS_PL[c.status] || ['', c.status]);
function valueOf(r, field) {
  return field === 'legal_name' ? r.name.legal : field === 'trading_name' ? r.name.trading : field === 'ch_number' ? r.ids.ch_number : r.contact[field];
}
function fieldView(r, field) {
  const value = valueOf(r, field);
  const m = r.manual?.fields?.[field];
  const shown = value ? (['website', 'facebook', 'instagram'].includes(field) ? link(value) : field === 'email' ? el('a', { href: `mailto:${value}`, text: value }) : value) : el('span', { class: 'muted', text: 'brak' });
  return el('span', { class: 'fv' }, shown,
    field === 'website' && r.website_invalid ? el('span', { class: 'pill warn', text: 'INVALID URL – popraw adres' }) : null,
    m ? el('span', { class: 'pill info', title: `Ręcznie: ${m.by} · ${fmtDay(m.at)}`, text: `ręcznie · ${m.by}` }) : value ? el('span', { class: 'src', text: 'automat' }) : null,
    m && m.auto_value ? el('span', { class: 'fv-conflict' }, el('span', { class: 'pill warn', text: 'REVIEW REQUIRED' }),
      el('span', { class: 'sub', text: ` MANUAL VALUE: ${m.value || '(puste)'} · AUTOMATIC VALUE: ${m.auto_value} – automat nie nadpisał ręcznej wartości.` })) : null);
}
function companyDataView(r) {
  const status = r.contact.website_status;
  const websiteState = WEBSITE_STATE_PL[status] || (r.contact.verification ? `${LEVEL_LABEL[r.contact.verification.level] || r.contact.verification.level} (LINKARO, wynik ${r.contact.verification.score})` : r.contact.website ? 'Niezweryfikowana' : 'Brak strony');
  const view = el('div', { class: 'card' }, kv([
    ['Nazwa prawna', fieldView(r, 'legal_name')], ['Nazwa handlowa', fieldView(r, 'trading_name')], ['Companies House', fieldView(r, 'ch_number')],
    ['Adres', fieldView(r, 'address')], ['Miasto', fieldView(r, 'town')], ['Kod pocztowy', fieldView(r, 'postcode')], ['Kraj', fieldView(r, 'country')],
    ['Strona WWW', fieldView(r, 'website')], ['Status strony', el('span', { class: `pill ${status === 'manual_unverified' ? 'warn' : status === 'verified_manual' || r.contact.verification?.level === 'confirmed' ? 'ok' : ''}`, text: websiteState })],
    ['E-mail', fieldView(r, 'email')], ['Telefon', fieldView(r, 'phone')], ['Facebook', fieldView(r, 'facebook')], ['Instagram', fieldView(r, 'instagram')],
    ['Formularz kontaktowy', fieldView(r, 'contact_form')],
    ['Preferowany kanał', r.contact_readiness ? `${r.contact_readiness.preferred.method}${r.contact_readiness.preferred.manual ? ' (wybrany ręcznie)' : ' (wyliczony)'}${r.contact_readiness.preferred.note && !r.contact_readiness.preferred.manual ? ` – ${r.contact_readiness.preferred.note}` : ''}` : '–'],
    ['Źródło danych', el('span', { class: 'badges' }, ...sourceBadges(r.discovery.sources), r.manual ? el('span', { class: 'pill info', text: 'zmiany ręczne' }) : null)],
    ['Identyfikatory', [r.ids.linkaro_company_ids.length ? `LINKARO ${r.ids.linkaro_company_ids.join(', ')}` : null, r.ids.lead_ids.length ? `lead ${r.ids.lead_ids.join(', ')}` : null, r.ids.tidyrow_firm_ids.length ? `Tidyrow ${r.ids.tidyrow_firm_ids.join(', ')}` : null, r.ids.aliases.length ? `aliasy ${r.ids.aliases.join(', ')}` : null].filter(Boolean).join(' · ') || '–'],
  ]));
  const status2 = el('span', { class: 'action-status', role: 'status' });
  const evidenceInput = el('input', { type: 'text', maxlength: '300', placeholder: 'np. Official Facebook page', 'aria-label': 'Źródło / dowód', list: 'evidence-presets' });
  const evidenceList = el('datalist', { id: 'evidence-presets' }, EVIDENCE_PRESETS.map((text) => el('option', { value: text })));
  const inputs = Object.fromEntries(DATA_FIELDS.map(([field, label, type]) => [field, type === 'select'
    ? el('select', { 'aria-label': label }, PREFERRED_OPTIONS.map(([v, t]) => el('option', { value: v, text: t, selected: (valueOf(r, field) || '') === v ? true : undefined })))
    : el('input', { type, value: valueOf(r, field) || '', maxlength: '300', 'aria-label': label, placeholder: label })]));
  const form = el('form', { class: 'data-form', hidden: true },
    ...DATA_GROUPS.map(([group, fields]) => el('fieldset', { class: 'data-group' }, el('legend', { text: group }),
      el('div', { class: 'data-grid' }, fields.map(([field, label]) => el('label', {}, el('span', { text: label }), inputs[field]))))),
    el('fieldset', { class: 'data-group' }, el('legend', { text: 'Preferred contact method' }), el('label', {}, el('span', { text: 'Preferowany kanał (opcjonalnie)' }), inputs.preferred_contact)),
    evidenceList,
    el('label', { class: 'data-evidence' }, el('span', { text: 'Źródło / dowód (opcjonalnie) – skąd te dane, np. „strona Contact na oficjalnej stronie”. Z dowodem e-mail, telefon, Facebook, Instagram i formularz liczą się jako zweryfikowane (jeden potwierdzony kanał wystarcza, np. sam telefon); strona WWW wymaga osobnej weryfikacji.' }), evidenceInput),
    el('p', { class: 'muted', text: 'Ręczne dane mają pierwszeństwo przed automatem i nie są przez niego nadpisywane. Każda zmiana zapisuje poprzednią wartość, kto i kiedy. Ręcznie podana strona nie jest automatycznie „zweryfikowana”. Pusty wpis usuwa wartość.' }));
  const save = el('button', { type: 'submit', class: 'ghost approve', text: 'Zapisz' });
  form.append(el('div', { class: 'decision' }, save, status2));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const changes = {};
    for (const [field] of DATA_FIELDS) { const next = inputs[field].value.trim(); if (next !== (valueOf(r, field) || '')) changes[field] = next || null; }
    if (!Object.keys(changes).length) { status2.textContent = 'Brak zmian.'; return; }
    save.disabled = true; status2.textContent = 'Zapisywanie…';
    try {
      const by = askName('ZAPISZ DANE FIRMY', r.name.legal);
      await postAction(r.key, 'company-data', { by, changes, evidence: evidenceInput.value.trim() || null });
      status2.textContent = 'Zapisano.';
      load();
      openDrawer(r.key, 'identity');
    } catch (cause) { status2.textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; save.disabled = false; }
  });
  const editBtn = el('button', { type: 'button', class: 'ghost', text: 'Edytuj dane firmy', onclick: () => { form.hidden = !form.hidden; editBtn.textContent = form.hidden ? 'Edytuj dane firmy' : 'Anuluj edycję'; if (!form.hidden) inputs.email.focus(); } });
  guard(editBtn); guard(save);
  // LINKARO = źródło prawdy: edycja tylko dla rekordu z jednym, jednoznacznym company_id LINKARO.
  const linkaroIds = r.ids.linkaro_company_ids;
  void linkaroIds;
  const target = r.data_target || { mode: 'NEEDS_IDENTITY_REVIEW', reason: 'Brak informacji o tożsamości.' };
  if (target.mode === 'NEEDS_IDENTITY_REVIEW') { editBtn.disabled = true; editBtn.title = 'NEEDS IDENTITY REVIEW'; }
  const [targetCls, targetLabel] = DATA_TARGET_PL[target.mode];
  const identityNote = el('div', { class: 'verify-box' }, el('span', { class: `pill ${targetCls}`, text: targetLabel }),
    el('p', { class: 'sub', text: `${target.reason} Każda zmiana zapisuje poprzednią i nową wartość, kto i kiedy, źródło = ręcznie.` }));
  let verify = null;
  if (status === 'manual_unverified') {
    verify = el('div', { class: 'verify-box' }, el('strong', { text: 'Strona sprawdzana automatycznie' }),
      el('p', { class: 'sub', text: 'System sam sprawdza stronę po zapisie: nazwę, numer CH, adres i kontakt. Nic nie musisz potwierdzać. Pojawi się w Moich zadaniach tylko wtedy, gdy dowody się sprzeczają.' }));
  }
  const history = r.manual?.history?.length ? el('details', { class: 'data-history' }, el('summary', { text: `Historia zmian ręcznych (${r.manual.history.length})` }),
    el('ul', {}, r.manual.history.map((h) => el('li', {}, el('b', { text: h.label }), ` ${h.field.endsWith('_verified') ? `zweryfikowano ${h.new_value}${h.note ? ` – dowód: ${h.note}` : ''}` : `${h.old_value || '(puste)'} → ${h.new_value || '(usunięto)'}`}`, el('span', { class: 'sub', text: ` · ${h.by} · ${fmtDay(h.at)} · źródło: ręcznie` }))))) : null;
  return [view, verify, el('div', { class: 'decision data-actions' }, editBtn), identityNote, form, history];
}

/* ---------- DANE KONTAKTOWE: Contact Readiness (wyliczone; brak danych = „Nie znaleziono”) ---------- */
const CHANNEL_PL = { email: 'E-mail', phone: 'Telefon', website: 'Strona WWW', contact_form: 'Formularz kontaktowy', facebook: 'Facebook', instagram: 'Instagram', address: 'Adres' };
const CH_STATUS_PL = { VERIFIED: ['ok', 'Zweryfikowany'], INVALID: ['bad', 'Nieprawidłowy'], PROBABLE: ['info', 'Prawdopodobny'], UNVERIFIED: ['warn', 'Niezweryfikowany'], MANUAL_UNVERIFIED: ['warn', 'Ręcznie · bez dowodu'],
  SUGGESTED: ['warn', 'Hipoteza – nie do kontaktu'], AVAILABLE: ['ok', 'CONTACT FORM AVAILABLE'], NOT_FOUND: ['', 'Nie znaleziono'], NOT_CHECKED: ['', 'Nie sprawdzono'] };
const READY_CLASS = { CONTACT_READY: 'ok', CONTACT_PARTIAL: 'warn', CONTACT_NEEDS_VERIFICATION: 'warn', CONTACT_NOT_FOUND: 'bad' };
/** Profil społecznościowy z jego statusem i źródłem (provenance), nie sam link. */
function socialValue(r, type) {
  const channel = r.contact_readiness?.channels.find((c) => c.type === type);
  if (!channel?.value) return link(r.contact[type]);
  return el('span', {}, link(channel.value), el('span', { class: 'sub', text: ` ${channelState(channel)[1]}${channel.source ? ` · źródło: ${channel.source}` : ''}` }));
}
/** Gdy system sprawdza dane, karta sama się odświeża (kilka prób), o ile nadal jest otwarta. */
const followed = new Map();
function followVerification(key) {
  const tries = followed.get(key) ?? 0;
  if (tries >= 6) return;
  followed.set(key, tries + 1);
  setTimeout(() => { if (openKey === key && !$('drawer').hidden) openDrawer(key, 'contact'); }, 8000);
}
function contactView(r) {
  const cr = r.contact_readiness;
  if (!cr) return el('p', { class: 'muted', text: 'Contact Readiness niedostępne.' });
  if (cr.channels.some((c) => c.value && c.check === 'PENDING')) followVerification(r.key);
  const origin = r.origin ? el('p', { class: 'sub', text: `Pochodzenie rekordu: ${r.origin}` }) : null;
  const rows = cr.channels.map((c) => {
    const [cls, label] = channelState(c);
    const value = c.value ? (['website', 'facebook', 'instagram', 'contact_form'].includes(c.type) ? link(c.value) : c.type === 'email' ? el('a', { href: `mailto:${c.value}`, text: c.value }) : c.value) : el('span', { class: 'muted', text: 'Nie znaleziono' });
    let verify = null;
    return el('li', { class: `cr-row cr-${cls || 'none'}` },
      el('span', { class: 'cr-type', text: CHANNEL_PL[c.type] || c.type }),
      el('span', { class: 'cr-value' }, value),
      el('span', { class: `pill ${cls}`, text: label }),
      el('span', { class: 'sub cr-src', text: c.source ? `${c.source}${c.checked_at ? ` · ${fmtDay(c.checked_at)}` : ''}${c.evidence ? ` · dowód: ${c.evidence}` : ''}${c.check_reason ? ` · ${c.check_reason}` : ''}` : '–' }),
      verify);
  });
  return el('div', { class: 'card' }, origin,
    el('div', { class: 'cr-head' }, el('span', { class: `pill ${READY_CLASS[cr.readiness]}`, text: cr.readiness }), el('strong', { text: cr.label }), el('span', { class: 'sub', text: cr.reason })),
    el('ul', { class: 'cr-list' }, rows),
    el('p', { class: 'muted', text: 'CONTACT_READY wymaga potwierdzonego e-maila, telefonu lub Facebooka. System nie zgaduje adresów (np. info@domena) i niczego nie wysyła – formularz kontaktowy to tylko potencjalny kanał do Twojej decyzji. Dane uzupełnisz w „1 · Dane firmy → Edytuj dane firmy”.' }));
}
