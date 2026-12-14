// Wymiana jednorazowego kodu (część # adresu) na sesję (komputer) albo parowanie telefonu. Kod znika z paska adresu przed
// wysłaniem żądania i nie jest zapisywany w localStorage/sessionStorage.
(async () => {
  const status = document.getElementById('login-status');
  const code = location.hash.slice(1);
  history.replaceState(null, '', '/admin/login');
  const go = (scope, hash = '') => location.replace((scope === 'intent' ? '/intent' : '/company360') + hash);
  try {
    // `intent=5` to link z powiadomienia, nie kod: jeśli to urządzenie ma już dostęp, otwórz właściwy sygnał.
    if (!code || code.startsWith('intent=')) {
      const info = await (await fetch('/api/admin/session', { headers: { Accept: 'application/json' } })).json();
      if (info.authenticated) return go(info.scope, code ? `#${code}` : '');
      status.textContent = 'Brak dostępu. Telefon: na komputerze Company 360 → Intencje → „Połącz telefon” i zeskanuj kod. Komputer: skrót „Company 360 - logowanie”.';
      return;
    }
    const response = await fetch('/api/admin/session', { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ code }) });
    if (!response.ok) { status.textContent = 'Kod jest nieprawidłowy, wygasł albo został już użyty. Wygeneruj nowy.'; return; }
    const { scope } = await response.json();
    // Otwarte wcześniej karty Company 360 od razu widzą nową sesję.
    if ('BroadcastChannel' in window) new BroadcastChannel('c360-admin').postMessage('login');
    go(scope);
  } catch { status.textContent = 'Nie udało się zalogować (serwer niedostępny).'; }
})();
