/* Cadence service worker — Web Push thật (VAPID): hiển thị thông báo khi tab/webapp đóng. */
/* global self, clients */
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {
    payload = { title: 'Cadence', body: event.data ? event.data.text() : '' };
  }
  const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
  const url = (typeof payload.url === 'string' && payload.url) || (typeof data.url === 'string' && data.url) || '/notes';
  const title = payload.title || 'Cadence';
  const options = {
    body: payload.body || '',
    icon: '/icon.svg',
    badge: '/icon.svg',
    data: { ...data, url },
    tag: data.type ? String(data.type) : undefined,
    renotify: false,
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const url = data.url || '/notes';
  event.waitUntil(
    (async () => {
      const target = new URL(url, self.location.origin).href;
      const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const client of list) {
        if ('focus' in client) {
          try {
            await client.focus();
          } catch (e) {
            /* ignore */
          }
        }
        if ('navigate' in client) {
          try {
            await client.navigate(target);
            return;
          } catch (e) {
            /* ignore */
          }
        }
        if (client.url === target) return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});
