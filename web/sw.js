// Powiadomienia Company 360. Bez buforowania i bez danych: tylko numer sygnału i potrzeba.
// Nowa wersja działa od razu (bez czekania na zamknięcie kart).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('push', (event) => {
  const data = event.data ? event.data.json() : {};
  event.waitUntil(self.registration.showNotification(data.id ? 'HIGH INTENT LEAD' : data.title || 'Company 360 — test powiadomień', {
    body: data.id ? `Need: ${data.need || 'Nowy sygnał'}${data.source ? ` · Source: ${data.source}` : ''} · OTWÓRZ` : data.need || 'Nowy sygnał', tag: data.id ? `intent-${data.id}` : 'c360-test', renotify: true, data: { id: data.id || null },
  }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const id = event.notification.data && event.notification.data.id;
  event.waitUntil(self.clients.openWindow(id ? `/intent#intent=${Number(id)}` : '/intent'));
});
