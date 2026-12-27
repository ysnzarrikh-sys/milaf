/* مِلَف — service worker: التطبيق كيبقى شاد فالتيليفون و كيخدم بلا انترنت. */
const VERSION = 'milaf-v3';
const SHELL = [
  './',
  './index.html',
  './css/app.css',
  './js/app.js',
  './js/ops.js',
  './js/pdfdoc.js',
  './js/canvastext.js',
  './js/zip.js',
  './vendor/pdf-lib.esm.min.js',
  './vendor/pdf.min.js',
  './vendor/pdf.worker.min.js',
  './fonts/noto-naskh-arabic-400.woff2',
  './fonts/noto-naskh-arabic-600.woff2',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
];

self.addEventListener('install', e => {
  e.waitUntil(
    caches.open(VERSION)
      .then(c => c.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('milaf-') && k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url;
  try { url = new URL(req.url); } catch (_) { return; }
  if (url.origin !== location.origin) return;
  e.respondWith(
    caches.open(VERSION).then(cache => cache.match(req, { ignoreSearch: true }).then(hit => {
      if (hit) return hit;
      return fetch(req).then(res => {
        if (res && res.ok && res.type === 'basic') {
          const copy = res.clone();
          cache.put(req, copy).catch(() => {});
        }
        return res;
      }).catch(() => req.mode === 'navigate' ? cache.match('./index.html') : Response.error());
    }))
  );
});

