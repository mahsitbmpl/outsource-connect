/* Kiosk service worker: everything (app, fonts, face models) is cached so the tablet works offline. API calls are never cached. */
const VERSION = 'osc-kiosk-3.3.0';
const FILES = [
  'css/kiosk.css',
  'fonts/inter-latin-400-normal.woff2',
  'fonts/inter-latin-600-normal.woff2',
  'fonts/inter-latin-700-normal.woff2',
  'fonts/noto-sans-devanagari-devanagari-400-normal.woff2',
  'fonts/noto-sans-devanagari-devanagari-600-normal.woff2',
  'fonts/noto-sans-devanagari-devanagari-700-normal.woff2',
  'img/icon-192.png',
  'img/icon-512.png',
  'img/logo.png',
  'index.html',
  'js/face.js',
  'js/kiosk.js',
  'js/logic.js',
  'js/net.js',
  'js/osc-core.js',
  'js/rules.js',
  'js/station.js',
  'js/store.js',
  'manifest.webmanifest',
  'models/face_landmark_68_model-weights_manifest.json',
  'models/face_landmark_68_model.bin',
  'models/face_recognition_model-weights_manifest.json',
  'models/face_recognition_model.bin',
  'models/tiny_face_detector_model-weights_manifest.json',
  'models/tiny_face_detector_model.bin',
  'vendor/face-api-1.7.15.js'
];
/* v3.3: the app always starts from the files on the tablet (starts at once, also with slow Wi-Fi, and never mixes two versions).
 * A new version is downloaded completely in the background; the app then restarts itself when nobody is in front.
 * Only config.js (the server address) is asked from the network first, for at most 3 seconds. */
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(['./'].concat(FILES).map((f) => new Request(f, { cache: 'reload' })))
  .then(() => fetch('config.js', { cache: 'reload' }).then((r) => (r.ok ? c.put('config.js', r) : null)).catch(() => {}))).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((k) => Promise.all(k.filter((x) => x !== VERSION).map((x) => caches.delete(x)))).then(() => self.clients.claim())); });
function kept(req) { return caches.open(VERSION).then((c) => c.match(req, { ignoreSearch: true })); }
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (/\/config\.js$/.test(url.pathname)) {
    const net = fetch(e.request).then((res) => { if (res.ok) { const c = res.clone(); caches.open(VERSION).then((x) => x.put(e.request, c)); } return res; });
    net.catch(() => {});
    const wait = new Promise((r) => setTimeout(r, 3000)).then(() => kept(e.request)).then((r) => r || net);
    e.respondWith(Promise.race([net, wait]).catch(() => kept(e.request)).then((r) => r || Response.error()));
    return;
  }
  const want = e.request.mode === 'navigate' ? 'index.html' : e.request;
  e.respondWith(kept(want).then((r) => r || fetch(e.request)));
});
