const CACHE_NAME = 'goodsir-tracker-v6';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css?v=6',
  './js/config.js?v=6',
  './js/app.js?v=6',
  './assets/goodsir-portrait.jpg',
  './assets/goodsir-desk.jpg',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .catch(() => {})
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never cache API calls or Google Apps Script endpoints
  if (url.pathname.startsWith('/api/') || url.hostname.includes('script.google.com')) {
    return;
  }

  // Network-first strategy so GitHub Pages updates appear immediately when online
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && url.origin === self.location.origin) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
