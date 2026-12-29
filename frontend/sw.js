const SHELL_CACHE = 'prehled-hn-shell-v10';
const DATA_CACHE = 'prehled-hn-data-v10';

const FALLBACK_SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './js/app.js',
  './js/player.js',
  './js/settings.js',
  './js/data.js',
  './assets/icon-192.png',
  './assets/icon-512.png',
  './assets/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  // Okamžitá aktivace nového Service Workeru bez čekání na ruční restart
  self.skipWaiting();
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) =>
      Promise.allSettled(FALLBACK_SHELL_ASSETS.map((url) => cache.add(url)))
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE && k !== DATA_CACHE)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function networkFirst(request, cacheName) {
  try {
    const fresh = await fetch(request, { cache: 'no-store' });
    if (fresh && fresh.ok) {
      const copy = fresh.clone();
      caches.open(cacheName).then((cache) => cache.put(request, copy)).catch(() => {});
    }
    return fresh;
  } catch {
    const cached = await caches.match(request, { ignoreSearch: true });
    if (cached) return cached;
    if (request.mode === 'navigate') {
      const indexFallback = await caches.match('./index.html');
      if (indexFallback) return indexFallback;
    }
    throw new Error('Offline a soubor není v cache.');
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // MP3 soubory a Range požadavky propouštíme přímo – nutné pro přetáčení a pozadí na Androidu
  if (request.headers.has('range') || url.pathname.endsWith('.mp3')) {
    return;
  }

  // JSON data: striktně Network-First (cache jen v offline režimu)
  if (url.pathname.includes('/data/') && url.pathname.endsWith('.json')) {
    event.respondWith(networkFirst(request, DATA_CACHE));
    return;
  }

  // HTML, JS, CSS a ostatní soubory aplikace: striktně Network-First (eliminuje „zamrzání“ ze staré cache)
  event.respondWith(networkFirst(request, SHELL_CACHE));
});

/* ==================== NATIVNÍ WEB PUSH NOTIFIKACE ==================== */

self.addEventListener('push', (event) => {
  let payload = {
    title: 'Ranní Přehled HN',
    body: 'Dnešní ekonomický a realitní briefing je připraven k poslechu.',
    url: './',
    tag: 'prehled-hn-daily',
  };

  if (event.data) {
    try {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    } catch {
      const text = event.data.text();
      if (text) payload.body = text;
    }
  }

  event.waitUntil(
    self.registration.showNotification(payload.title || 'Ranní Přehled HN', {
      body: payload.body,
      icon: './assets/icon-192.png',
      badge: './assets/icon-192.png',
      tag: payload.tag || 'prehled-hn-daily',
      renotify: true,
      vibrate: [120, 60, 120],
      data: { url: payload.url || './' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = new URL(event.notification.data?.url || './', self.registration.scope).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.startsWith(self.registration.scope) && 'focus' in client) {
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
