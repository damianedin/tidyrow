'use strict';
/* Audit Desk: lista firm posortowana od najsłabszych, przegląd wszystkich audytów i szczegóły audytu.
   Dane z API są wstawiane wyłącznie przez textContent (bez innerHTML), a skrypt ładuje się z tego samego origin (CSP). */

const PAGE = 25;
const $ = (id) => document.getElementById(id);
const state = { view: 'firms', offset: 0, total: 0, filters: { q: '', grade: '', status: '', city: '', sector: '', review: '', source: '', sort: 'score_asc' }, request: 0 };
/* internal_ui_locale = pl (interfejs dla Oskara). Treści audytu dla klienta (findings) pozostają po angielsku. */
const STATUS_LABEL = { ok: 'Kompletny', partial: 'Bez PageSpeed', blocked_robots: 'Zablokowany przez robots.txt', unsafe: 'Adres zablokowany', unreachable: 'Strona niedostępna', error: 'Błąd' };
const SEVERITY_PL = { high: 'wysoka', medium: 'średnia', low: 'niska' };
const GRADE_NAME = ['A', 'B', 'C', 'D', 'E', 'F'];
const FACT_CHIPS = [['https', 'HTTPS'], ['viewport', 'Widok mobilny'], ['canonical', 'Canonical'], ['open_graph', 'Open Graph'], ['structured_data', 'Dane strukturalne'], ['robots_txt', 'robots.txt'],
  ['form', 'Formularz'], ['phone_link', 'Link telefonu'], ['email_link', 'Link e-mail'], ['whatsapp', 'WhatsApp'], ['booking', 'Rezerwacje'], ['chat_widget', 'Czat na żywo'], ['prices_shown', 'Ceny na stronie'],
  ['reviews', 'Opinie'], ['newsletter', 'Newsletter'], ['privacy_link', 'Polityka prywatności'], ['cookie_notice', 'Informacja o cookies'], ['google_analytics', 'Google Analytics'], ['meta_pixel', 'Meta Pixel']];

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'style') {
      // CSP (style-src 'self') blokuje atrybut style ustawiany tekstem; przez CSSOM (setProperty) jest dozwolone.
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

async function api(path, params = {}) {
  const url = new URL(path, location.origin);
  for (const [key, value] of Object.entries(params)) if (value !== '' && value !== undefined && value !== null) url.searchParams.set(key, String(value));
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('pl-PL', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–');
const fmtDay = (iso) => (iso ? new Date(iso).toLocaleDateString('pl-PL', { day: '2-digit', month: 'short', year: 'numeric' }) : '–');

function gradeBadge(grade) { return el('span', { class: `grade g-${grade || 'none'}`, 'aria-label': grade ? `Ocena ${grade}` : 'Brak oceny', text: grade || '–' }); }
function scoreCell(score, grade) {
  return el('span', { class: 'score' }, el('span', { class: 'score-num', text: score === null || score === undefined ? '–' : String(score) }), gradeBadge(grade));
}
function sourceBadge(source) {
  const local = source === 'local_verified';
  return el('span', { class: `source-pill ${local ? 'local' : 'linkaro'}`, title: local ? 'Dodane lokalnie po ręcznej weryfikacji; jeszcze nie z LINKARO' : 'Z LINKARO', text: local ? 'Lokalnie zweryfikowane' : 'LINKARO' });
}
function reviewBadge(item) {
  if (!item.needs_review && item.review_suggested) {
    return el('span', { class: 'review-flag suggested', title: `Sugerowany przegląd: ${item.review_suggestion_reason || ''}`, 'aria-label': `Sugerowany przegląd: ${item.review_suggestion_reason || ''}` }, '⚠', el('span', { class: 'review-text', text: `Sugerowany przegląd · ${item.review_suggestion_reason || ''}` }));
  }
  if (!item.needs_review) return null;
  return el('span', { class: 'review-flag', title: `Wymaga przeglądu: ${item.review_reason || 'bez podanego powodu'}`, 'aria-label': `Wymaga przeglądu: ${item.review_reason || ''}` }, '⚠', el('span', { class: 'review-text', text: item.review_reason || 'Wymaga przeglądu' }));
}
function statusPill(status) {
  if (!status) return el('span', { class: 'pill', text: 'Bez audytu' });
  const cls = status === 'ok' ? 'ok' : status === 'partial' ? 'partial' : 'bad';
  return el('span', { class: `pill ${cls}`, text: STATUS_LABEL[status] || status });
}

/* ---------- Stan w adresie (#grade=F&city=Leeds), żeby widok dało się zapisać i udostępnić ---------- */
function readHash() {
  const params = new URLSearchParams(location.hash.slice(1));
  state.view = params.get('view') === 'audits' ? 'audits' : 'firms';
  for (const key of Object.keys(state.filters)) state.filters[key] = params.get(key) || (key === 'sort' ? 'score_asc' : '');
  state.offset = Math.max(0, Number.parseInt(params.get('offset') || '0', 10) || 0);
}
function writeHash() {
  const params = new URLSearchParams();
  if (state.view === 'audits') params.set('view', 'audits');
  for (const [key, value] of Object.entries(state.filters)) if (value && !(key === 'sort' && value === 'score_asc')) params.set(key, value);
  if (state.offset) params.set('offset', String(state.offset));
  history.replaceState(null, '', params.toString() ? `#${params}` : location.pathname);
}
function syncControls() {
  $('f-q').value = state.filters.q;
  for (const key of ['grade', 'status', 'city', 'sector', 'review', 'source', 'sort']) $(`f-${key}`).value = state.filters[key];
  for (const tab of document.querySelectorAll('.tab')) tab.setAttribute('aria-current', tab.dataset.view === state.view ? 'page' : 'false');
  $('sort-field').hidden = state.view === 'audits';
  $('f-city').closest('.field').hidden = state.view === 'audits';
  $('f-sector').closest('.field').hidden = state.view === 'audits';
  $('f-review').closest('.field').hidden = state.view === 'audits';
  $('f-source').closest('.field').hidden = state.view === 'audits';
}

/* ---------- Podsumowanie i filtry ---------- */
async function loadSummary() {
  const s = await api('/api/summary');
  $('kpi-firms').textContent = String(s.firms);
  $('kpi-audited').textContent = String(s.audited);
  $('kpi-average').textContent = s.average_score === null ? '–' : String(s.average_score);
  $('kpi-queue').textContent = String(s.queue.ready + s.queue.waiting + s.queue.leased);
  const sync = s.last_sync;
  $('sync-line').textContent = sync ? `Ostatnia synchronizacja ${fmtDate(sync.finished_at || sync.started_at)} · ${sync.eligible} firm ze stroną${sync.status === 'failed' ? ' · NIEUDANA' : ''}` : 'Jeszcze bez synchronizacji';

  const counts = Object.fromEntries(s.grades.map((g) => [g.grade, g.n]));
  const total = Math.max(1, Object.values(counts).reduce((a, b) => a + b, 0));
  const bar = $('grade-bar');
  bar.replaceChildren(...GRADE_NAME.map((grade) => {
    const n = counts[grade] || 0;
    const button = el('button', { type: 'button', class: `grade-seg g-${grade}`, 'aria-pressed': String(state.filters.grade === grade), title: `${n} with grade ${grade}`, onclick: () => setFilter({ grade: state.filters.grade === grade ? '' : grade, status: '' }) }, grade, el('small', { text: String(n) }));
    button.style.flexGrow = String(Math.max(0.35, (n / total) * 6));
    return button;
  }));
}

async function loadFilters() {
  const f = await api('/api/filters');
  const fill = (id, items, label) => {
    const select = $(id);
    const keep = select.value;
    select.replaceChildren(el('option', { value: '', text: 'Wszystkie' }), ...items.map((item) => el('option', { value: item.value, text: label(item) })));
    select.value = keep;
  };
  fill('f-status', f.statuses.map((value) => ({ value })), (i) => STATUS_LABEL[i.value] || i.value);
  fill('f-city', f.cities, (i) => `${i.value} (${i.n})`);
  fill('f-sector', f.sectors, (i) => `${i.label} (${i.n})`);
  syncControls();
}

/* ---------- Lista ---------- */
function firmRow(item, index) {
  const row = el('button', { type: 'button', class: 'row', style: `--i:${Math.min(index, 20)}`, onclick: () => openDrawer(item.firm_id, item.audit_id) },
    scoreCell(item.audit_score, item.audit_grade),
    el('span', { class: 'c-name' }, el('div', { class: 'name', text: item.company_name }), el('div', { class: 'sub', text: item.website.replace(/^https?:\/\//, '') }), el('div', { class: 'badges' }, sourceBadge(item.source), reviewBadge(item))),
    el('span', { class: 'ellip c-city', text: item.city || '–' }),
    el('span', { class: 'ellip c-sector', text: item.sector_label || '–' }),
    el('span', { class: 'c-status' }, statusPill(item.audit_status)),
    el('span', { class: 'sub c-date', text: fmtDay(item.audit_date) }));
  return row;
}
function auditRow(item, index) {
  return el('button', { type: 'button', class: 'row audits', style: `--i:${Math.min(index, 20)}`, onclick: () => openDrawer(item.firm_id, item.audit_id) },
    scoreCell(item.audit_score, item.audit_grade),
    el('span', { class: 'c-name' }, el('div', { class: 'name', text: item.company_name }), el('div', { class: 'sub', text: item.website.replace(/^https?:\/\//, '') })),
    el('span', { class: 'sub c-date', text: fmtDate(item.audit_date) }),
    el('span', { class: 'c-status' }, statusPill(item.audit_status)),
    el('span', { class: 'sub', text: item.is_latest ? 'Latest' : 'Earlier' }));
}
function headRow(cols, audits) {
  return el('div', { class: `row head${audits ? ' audits' : ''}`, 'aria-hidden': 'true' }, ...cols.map((c) => el('span', { text: c })));
}

async function loadList() {
  const ticket = ++state.request;
  const f = state.filters;
  let data;
  try {
    data = state.view === 'firms'
      ? await api('/api/firms', { q: f.q, grade: f.grade, status: f.status, city: f.city, sector: f.sector, review: f.review, source: f.source, sort: f.sort, limit: PAGE, offset: state.offset })
      : await api('/api/audits', { q: f.q, grade: f.grade === 'none' ? '' : f.grade, status: f.status, limit: PAGE, offset: state.offset });
  } catch (cause) {
    $('list').replaceChildren();
    showEmpty('Nie udało się wczytać danych', cause instanceof Error ? cause.message : 'Nieznany błąd');
    return;
  }
  if (ticket !== state.request) return; // starsza odpowiedź nie nadpisuje nowszej
  state.total = data.total;
  const list = $('list');
  if (data.items.length === 0) {
    list.replaceChildren();
    const nothingYet = state.total === 0 && !Object.values({ ...f, sort: '' }).some(Boolean);
    showEmpty(nothingYet ? 'Brak audytów' : 'Brak wyników dla tych filtrów', nothingYet ? 'Uruchom synchronizację z LINKARO, potem partię audytów (n8n lub `node dist/cli.js run`).' : 'Spróbuj usunąć któryś filtr.');
  } else {
    $('empty').hidden = true;
    list.replaceChildren(
      state.view === 'firms' ? headRow(['Wynik', 'Firma', 'Miasto', 'Branża', 'Status', 'Audyt'], false) : headRow(['Wynik', 'Firma', 'Data audytu', 'Status', ''], true),
      ...data.items.map((item, index) => (state.view === 'firms' ? firmRow(item, index) : auditRow(item, index))));
  }
  const from = data.items.length ? state.offset + 1 : 0;
  $('result-line').textContent = `${state.total} ${state.view === 'firms' ? 'companies' : 'audits'}${data.items.length ? ` · showing ${from}–${state.offset + data.items.length}` : ''}${state.view === 'firms' && f.sort === 'score_asc' ? ' · weakest first' : ''}`;
  $('prev').disabled = state.offset === 0;
  $('next').disabled = state.offset + PAGE >= state.total;
  $('page-info').textContent = state.total ? `Page ${Math.floor(state.offset / PAGE) + 1} of ${Math.ceil(state.total / PAGE)}` : '';
}
function showEmpty(title, text) {
  const box = $('empty');
  box.replaceChildren(el('h2', { text: title }), el('p', { text }));
  box.hidden = false;
}

function setFilter(patch) {
  Object.assign(state.filters, patch);
  state.offset = 0;
  refresh();
}
async function refresh() {
  syncControls();
  writeHash();
  await Promise.all([loadList(), loadSummary().catch(() => undefined)]);
}

/* ---------- Szczegóły ---------- */
let lastFocus = null;
async function openDrawer(firmId, auditId) {
  lastFocus = document.activeElement;
  $('scrim').hidden = false;
  const drawer = $('drawer');
  drawer.hidden = false;
  $('drawer-body').replaceChildren(el('p', { class: 'muted', text: 'Wczytywanie…' }));
  $('drawer-close').focus();
  try {
    const firm = await api(`/api/firms/${encodeURIComponent(firmId)}`);
    const id = auditId || firm.latest_audit_id;
    const audit = id ? await api(`/api/audits/${id}`) : null;
    renderDrawer(firm, audit);
  } catch (cause) {
    $('drawer-body').replaceChildren(el('p', { class: 'note bad', text: `Nie udało się wczytać szczegółów (${cause instanceof Error ? cause.message : 'błąd'}).` }));
  }
}
function closeDrawer() {
  $('drawer').hidden = true;
  $('scrim').hidden = true;
  if (lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
}

function renderDrawer(firm, audit) {
  const body = $('drawer-body');
  const grade = audit && audit.audit_grade;
  const dial = el('div', { class: 'dial', role: 'img', 'aria-label': audit && audit.audit_score !== null ? `Wynik ${audit.audit_score} na 100` : 'Brak wyniku' },
    el('div', {}, el('b', { text: audit && audit.audit_score !== null ? String(audit.audit_score) : '–' }), el('small', { text: 'na 100' })));
  const colour = { A: 'var(--g-a)', B: 'var(--g-b)', C: 'var(--g-c)', D: 'var(--g-d)', E: 'var(--g-e)', F: 'var(--g-f)' }[grade] || 'var(--none)';
  dial.style.setProperty('--pct', String(audit && audit.audit_score !== null ? audit.audit_score : 0));
  dial.style.setProperty('--dial', colour);

  const link = el('a', { class: 'd-link', href: /^https?:\/\//i.test(firm.website) ? firm.website : '#', target: '_blank', rel: 'noopener noreferrer', text: firm.website });
  const parts = [
    el('div', { class: 'd-head' }, dial, el('div', {},
      el('h2', { class: 'd-title', id: 'drawer-title', text: firm.company_name }), link,
      el('div', { class: 'sub', text: [firm.city, firm.sector_label].filter(Boolean).join(' · ') }),
      el('div', { class: 'badges' }, sourceBadge(firm.source)),
      el('div', {}, gradeBadge(grade), ' ', statusPill(audit && audit.audit_status)))),
  ];

  if (firm.needs_review) parts.splice(1, 0, el('p', { class: 'note review', role: 'status' }, el('strong', { text: '⚠ Wymaga przeglądu: ' }), firm.review_reason || 'bez podanego powodu', el('span', { class: 'muted', text: ' Wynik pozostaje bez zmian.' })));
  if (!firm.needs_review && firm.review_suggested) parts.splice(1, 0, el('p', { class: 'note review suggested', role: 'status' }, el('strong', { text: '⚠ Sugerowany przegląd: ' }), firm.review_suggestion_reason || '', el('span', { class: 'muted', text: ' To tylko automatyczna sugestia; wynik bez zmian, nic nie jest oznaczane bez Twojej decyzji.' })));
  if (firm.source === 'local_verified') {
    const ev = firm.local_evidence || {};
    parts.splice(1, 0, el('p', { class: 'note local' }, el('strong', { text: 'Źródło lokalnie zweryfikowane. ' }), `Dodane poza LINKARO po ręcznym sprawdzeniu (poziom dopasowania ${ev.level || 'n/d'}${ev.evidence && ev.evidence.length ? ': ' + ev.evidence.join(', ') : ''}; zweryfikowano ${fmtDay(firm.local_verified_at)}). Zostanie automatycznie zastąpione, gdy LINKARO zacznie dostarczać tę firmę.`));
  }
  if (!audit) parts.push(el('p', { class: 'note', text: 'Ta firma nie ma jeszcze audytu. Czeka w kolejce.' }));
  else {
    if (audit.error) parts.push(el('p', { class: 'note bad', text: `Ten audyt nie dał wyniku: ${audit.error}.` }));
    if (audit.comparable === false) parts.push(el('p', { class: 'note', text: 'PageSpeed nie został zmierzony, więc szybkość oszacowano z czasu odpowiedzi serwera, a wynik jest nieporównywalny z pełnymi audytami.' }));
    if (audit.areas) {
      parts.push(el('section', { class: 'd-section' }, el('h3', { text: 'Wynik według obszarów' }), el('div', { class: 'bars' }, audit.areas.map((a) => {
        const fill = el('span', { class: `fill${a.score <= 3 ? ' low' : a.score <= 6 ? ' mid' : ''}` });
        requestAnimationFrame(() => { fill.style.width = `${a.score * 10}%`; });
        return el('div', { class: 'bar-row' }, el('span', { text: a.label }), el('em', { text: `${a.score}/10 · ${a.points} of ${a.weight} pts` }), el('span', { class: 'track' }, fill));
      }))));
    }
    if (audit.findings.length) {
      parts.push(el('section', { class: 'd-section' }, el('h3', { text: `Słabe punkty (${audit.findings.length}) · treść jak w raporcie dla klienta (EN)` }), el('ul', { class: 'findings' }, audit.findings.map((f) => el('li', {}, el('span', { class: `sev ${f.severity}`, text: SEVERITY_PL[f.severity] || f.severity }), el('span', { text: f.text }))))));
    }
    if (audit.facts) {
      const facts = audit.facts;
      const comparable = audit.comparable !== false && facts.pagespeed_mobile;
      const rows = [['Tytuł strony głównej', facts.title || '–'], ['Meta description', facts.meta_description ? 'jest' : 'brak'], ['Nagłówki H1', String(facts.h1.length)], ['Słowa na stronie głównej', String(facts.words_on_home)],
        ['Linki wewnętrzne', String(facts.internal_links)], ['Adresy w sitemap', String(facts.sitemap_xml_urls)], ['Obrazy bez alt', `${facts.images_without_alt} z ${facts.images}`], ['Odpowiedź serwera', `${facts.server_time_s} s`],
        ['Przekierowania', String(facts.redirects)], ['Platforma', facts.platform], ['PageSpeed mobilny', comparable ? `${facts.pagespeed_mobile.score}/100` : 'niezmierzony'], ['LCP', comparable ? facts.pagespeed_mobile.lcp || '–' : '–']];
      parts.push(el('section', { class: 'd-section' }, el('h3', { text: 'Co znaleziono' }), el('div', { class: 'chips' }, FACT_CHIPS.map(([key, label]) => el('span', { class: `chip ${facts[key] ? 'yes' : 'no'}`, text: label }))),
        el('dl', { class: 'facts-grid', style: 'margin-top:14px' }, rows.map(([k, v]) => el('div', {}, el('dt', { text: k }), el('dd', { text: v }))))));
    }
  }

  if (firm.audits.length) {
    parts.push(el('section', { class: 'd-section' }, el('h3', { text: `Historia audytów (${firm.audits.length})` }), el('div', { class: 'history' }, firm.audits.map((h) =>
      el('button', { type: 'button', class: 'hist', 'aria-current': String(audit && h.audit_id === audit.audit_id), onclick: () => openDrawer(firm.firm_id, h.audit_id) },
        el('span', { text: fmtDate(h.audit_date) }), statusPill(h.audit_status), scoreCell(h.audit_score, h.audit_grade))))));
  }
  if (audit) parts.push(el('p', { class: 'muted', style: 'font-size:12px;margin-top:22px', text: `Audyt #${audit.audit_id} · punktacja v${audit.scoring_version ?? '–'} · sygnały v${audit.signals_version ?? '–'} · ${audit.duration_ms ?? 0} ms` }));
  body.replaceChildren(...parts);
}

/* ---------- Zdarzenia ---------- */
let debounce;
$('f-q').addEventListener('input', (event) => { clearTimeout(debounce); debounce = setTimeout(() => setFilter({ q: event.target.value.trim() }), 250); });
for (const key of ['grade', 'status', 'city', 'sector', 'review', 'source', 'sort']) $(`f-${key}`).addEventListener('change', (event) => setFilter({ [key]: event.target.value }));
$('f-reset').addEventListener('click', () => setFilter({ q: '', grade: '', status: '', city: '', sector: '', review: '', source: '', sort: 'score_asc' }));
$('prev').addEventListener('click', () => { state.offset = Math.max(0, state.offset - PAGE); refresh(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
$('next').addEventListener('click', () => { state.offset += PAGE; refresh(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
for (const tab of document.querySelectorAll('.tab')) tab.addEventListener('click', () => { state.view = tab.dataset.view; state.offset = 0; refresh(); });
$('scrim').addEventListener('click', closeDrawer);
$('drawer-close').addEventListener('click', closeDrawer);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && !$('drawer').hidden) closeDrawer(); });
window.addEventListener('hashchange', () => { readHash(); syncControls(); loadList(); loadSummary().catch(() => undefined); });

readHash();
loadFilters().then(refresh).catch(() => refresh());
