const CACHE_NAME = 'goodsir-tracker-v8';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/style.css?v=8',
  './js/config.js?v=8',
  './js/app.js?v=8',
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

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  if (event.data && event.data.type === 'CLEAR_ALL_CACHES') {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
    );
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Never intercept API calls or Google Apps Script endpoints
  if (url.pathname.startsWith('/api/') || url.hostname.includes('script.google.com')) {
    return;
  }

  // Only handle same-origin static assets
  if (url.origin !== self.location.origin) {
    return;
  }

  const isHtmlOrCode =
    req.mode === 'navigate' ||
    url.pathname.endsWith('/') ||
    url.pathname.endsWith('.html') ||
    url.pathname.endsWith('.js') ||
    url.pathname.endsWith('.css');

  // Always bypass HTTP cache for HTML/JS/CSS when online so updates appear immediately
  event.respondWith(
    fetch(req, { cache: isHtmlOrCode ? 'no-store' : 'default' })
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
