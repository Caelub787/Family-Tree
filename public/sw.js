// The service worker. It's what lets the site install as an app, and it keeps
// a copy of the site's own files so the app still opens without internet.
//
// Family data (/api) and uploaded papers and photos (/files) are never kept by
// it: those always come fresh from the server, so a shared phone or computer
// doesn't hold on to anyone's private things.
const CACHE = 'family-archive-v1';
const SHELL = ['/', '/css/styles.css', '/js/app.js', '/img/icon.svg', '/img/icon-192.png', '/manifest.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Always ask the server first so updates show up right away. Only when that
// fails (no internet) use the saved copy.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/files/')) return;
  event.respondWith(fetch(req).then((res) => {
    if (res.ok && res.type === 'basic') {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
    }
    return res;
  }).catch(async () => {
    const saved = await caches.match(req, { ignoreSearch: req.mode === 'navigate' });
    if (saved) return saved;
    if (req.mode === 'navigate') return (await caches.match('/')) || Response.error();
    return Response.error();
  }));
});
