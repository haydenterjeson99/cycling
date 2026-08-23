// Service worker: makes the app installable and lets the shell load instantly,
// and offline. Forecast data, Strava and the calendar are deliberately never
// cached — a stale wind direction is worse than no wind direction, and a stale
// training week is worse than a spinner.
//
// This file is a template: the two placeholders below are filled in at build
// time from the actual bundle (see the serviceWorker plugin in vite.config.js),
// because Vite content-hashes every asset filename and a hand-written list goes
// stale on the first deploy.

const CACHE = '__CACHE__';
const SHELL = __PRECACHE__;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      // One bad URL fails the whole addAll and leaves the app uninstalled, so
      // each is added on its own and a miss is survivable.
      .then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => {}))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never serve weather, Strava, Google or map tiles from cache.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // Navigations: network first, so a deploy is picked up promptly, with the
  // cached shell as the offline fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('/index.html', copy));
          return res;
        })
        .catch(() => caches.match('/index.html')),
    );
    return;
  }

  // Static assets: cache first. Every one of them is content-hashed or
  // versioned, so a hit can never be stale.
  event.respondWith(
    caches.match(request).then((hit) => hit || fetch(request).then((res) => {
      if (res.ok && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(request, copy));
      }
      return res;
    })),
  );
});
