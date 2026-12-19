// The service worker. It's what lets the site install as an app, and it keeps
// a copy of the app's own files on the phone or computer, so the app opens
// right away (and even without internet).
//
// The server fills in BUILD and ASSETS (see server/shell.js). Each new version
// of the site has a new BUILD, so the phone notices, saves the new files in
// the background, and the page switches over.
//
// Family data (/api) and uploaded papers and photos (/files) are never kept by
// it: those always come fresh from the server, so a shared phone or computer
// doesn't hold on to anyone's private things.
const BUILD = '__BUILD__';
const ASSETS = [/* __ASSETS__ */];
const PREFIX = 'family-archive-';
const CACHE = PREFIX + BUILD;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((c) => c.addAll(ASSETS.map((url) => new Request(url, { cache: 'no-cache' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

const skip = (url) => url.pathname.startsWith('/api/') || url.pathname.startsWith('/files/')
  || url.pathname === '/sw.js' || url.pathname === '/healthz';

async function fromNetwork(req, key) {
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') {
    const copy = res.clone();
    caches.open(CACHE).then((c) => c.put(key || req, copy)).catch(() => {});
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || skip(url)) return;

  // Opening the app: the saved page, right away. Invite links (/join/...) get
  // the same page; the app reads the code from the address.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const saved = await caches.match('/', { cacheName: CACHE });
      if (saved) return saved;
      try {
        return await fromNetwork(req, url.pathname === '/' ? '/' : undefined);
      } catch {
        return (await caches.match('/')) || Response.error();
      }
    })());
    return;
  }

  // The app's own files: the saved copy if there is one, otherwise the server.
  event.respondWith((async () => {
    const saved = await caches.match(req, { cacheName: CACHE });
    if (saved) return saved;
    try {
      return await fromNetwork(req);
    } catch {
      return (await caches.match(req, { ignoreSearch: true })) || Response.error();
    }
  })());
});
