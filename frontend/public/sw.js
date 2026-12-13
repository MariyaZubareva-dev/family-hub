/* Family Hub PWA shell. Never persist private API responses or credentials. */
const CACHE_NAME = 'family-hub-shell-v1';
const OFFLINE_URL = '/offline.html';
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll([OFFLINE_URL, '/icons/icon-192.png'])));
  self.skipWaiting();
});
self.addEventListener('activate', event => {
  event.waitUntil(Promise.all([
    caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('family-hub-shell-') && key !== CACHE_NAME).map(key => caches.delete(key)))),
    self.clients.claim()
  ]));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/qa') || request.headers.has('Authorization')) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL)));
  }
});

self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data?.json() || {}; } catch { /* Show a generic reminder. */ }
  event.waitUntil(self.registration.showNotification(typeof payload.title === 'string' ? payload.title : 'Напоминание', {
    body: typeof payload.body === 'string' ? payload.body : 'Проверьте напоминания в календаре.',
    icon: '/icons/icon-192.png',
    tag: typeof payload.tag === 'string' ? payload.tag : undefined,
    data: { section: payload.section === 'shopping' ? 'shopping' : 'calendar' },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const section = event.notification.data?.section === 'shopping' ? 'shopping' : 'calendar';
  event.waitUntil(self.clients.openWindow(new URL('/?section=' + section, self.location.origin).href));
});
