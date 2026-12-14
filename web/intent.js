// Widok telefonu: tylko Skrzynka intencji. Uprawnienia egzekwuje serwer; ta strona nie pobiera niczego poza intencjami.
const $ = (id) => document.getElementById(id);
const session = { authenticated: false, csrf: null };
const motion = () => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth');
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat()) if (child !== null && child !== undefined && child !== false) node.append(child);
  return node;
}
const kv = (pairs) => el('dl', { class: 'kv' }, pairs.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', {}, v === null || v === '' ? '–' : v)]));
const fmtDay = (iso) => new Date(iso).toLocaleDateString('pl-PL', { day: '2-digit', month: 'short', year: 'numeric' });
const companyLink = (key, name) => el('span', { text: name || '–' });
const guard = (button) => button;
const askName = () => 'Oskar';

async function api(path) {
  const response = await fetch(path, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}
async function adminPost(url, body) {
  const response = await fetch(url, {
    method: 'POST', credentials: 'same-origin', headers: { 'X-CSRF-Token': session.csrf || '', 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body || {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(response.status === 401 ? 'Telefon nie jest sparowany albo parowanie wygasło.' : data?.error?.message || `HTTP ${response.status}`);
  return data;
}
function openIntent(id) { document.getElementById(`intent-${id}`)?.scrollIntoView({ behavior: motion(), block: 'start' }); }

async function loadIntent() {
  const data = await api('/api/intent');
  $('intent-list').replaceChildren(...(data.items.length ? data.items.map(intentCard) : [el('p', { class: 'note', text: 'Brak sygnałów od klientów. Test powiadomień ich nie tworzy.' })]));
  renderUrgentIntent(data.items);
  const wanted = /^#intent=(\d+)$/.exec(location.hash);
  if (wanted) { history.replaceState(null, '', location.pathname); openIntent(wanted[1]); }
}

const run = (work) => async () => { try { $('phone-status').textContent = 'Trwa…'; await work(); } catch (cause) { $('phone-status').textContent = cause instanceof Error ? cause.message : 'Niepowodzenie'; } };
$('push-on').onclick = run(async () => {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('Ta przeglądarka nie obsługuje powiadomień (użyj Chrome).');
  const { publicKey } = await api('/api/push/key');
  if ((await Notification.requestPermission()) !== 'granted') throw new Error('Powiadomienia zablokowane w przeglądarce.');
  await navigator.serviceWorker.register('/sw.js');
  const registration = await navigator.serviceWorker.ready;
  const key = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await adminPost('/api/push/subscribe', subscription.toJSON());
  $('phone-status').textContent = 'Powiadomienia włączone na tym telefonie.';
});
$('push-test').onclick = run(async () => { const data = await adminPost('/api/push/test'); $('phone-status').textContent = `Test wysłany na ${data.sent} urządzenie. Powiadomienie powinno pojawić się na pasku telefonu.`; });

async function start() {
  Object.assign(session, await api('/api/admin/session'));
  if (!session.authenticated) {
    $('phone-state').textContent = 'Telefon nie jest sparowany. Na komputerze: Company 360 → Intencje → „Połącz telefon” i zeskanuj kod.';
    return;
  }
  $('phone-state').textContent = session.scope === 'intent' ? 'Ten telefon: dostęp tylko do intencji. Nic nie publikuje się samo.' : 'Widok intencji.';
  $('push-on').hidden = false; $('push-test').hidden = false;
  if ('serviceWorker' in navigator) navigator.serviceWorker.getRegistration().then((reg) => reg?.update()).catch(() => undefined);
  await loadIntent();
}
const offline = () => { $('phone-state').textContent = 'Brak połączenia z komputerem (wyłączony, uśpiony albo bez Tailscale).'; };
start().catch(offline);
document.addEventListener('visibilitychange', () => { if (!document.hidden && session.authenticated) loadIntent().catch(offline); });
window.addEventListener('hashchange', () => loadIntent().catch(offline));

// Nowe odpowiedzi klientów, które wymagają Oskara: tylko firma i intencja; obsługa na komputerze.
(async () => {
  try {
    const res = await fetch('/api/inbox/alerts', { credentials: 'same-origin' });
    if (!res.ok) return;
    const { items } = await res.json();
    if (!items.length) return;
    const box = document.createElement('section');
    box.className = 'card';
    box.setAttribute('aria-label', 'Nowe odpowiedzi klientów');
    const line = (tag, text) => { const node = document.createElement(tag); node.textContent = text; box.append(node); };
    line('h3', 'Nowa odpowiedź klienta');
    for (const item of items) line('p', `${item.company || 'Nieprzypisana firma'} · ${item.intent}`);
    line('p', 'Otwórz Company 360 na komputerze, żeby odpowiedzieć.');
    (document.querySelector('main') || document.body).prepend(box);
  } catch { /* brak sesji lub sieci: lista pojawi się przy następnym otwarciu */ }
})();

