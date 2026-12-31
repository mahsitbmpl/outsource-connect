/* Console service worker (v6.2): the app files are kept on this computer and served from there at once (no download each
 * time). A new version is fetched in the background when this file changes; the page then offers a Reload.
 * config.js is always fetched fresh (it holds the server address). API calls are never touched. */
const VERSION = 'osc-console-6.4.0';
const SHELL = [
  './', 'index.html', 'config.js', 'css/app.css', 'js/osc-core.js', 'js/api.js', 'js/ui.js', 'js/state.js', 'js/app.js',
  'js/staff.js', 'js/companies.js', 'js/admin.js', 'js/kiosk-admin.js', 'js/duties.js', 'js/dashboard.js', 'js/exceptions.js', 'js/rules.js', 'js/rule-cases.js', 'js/billing.js', 'js/month.js', 'js/golive.js', 'js/xlsx.js', 'js/pdf.js', 'js/pack.js', 'vendor/read-excel-file-5.8.6.min.js', 'img/logo.png', 'img/mark.png',
  'img/icon-192.png', 'fonts/inter-latin-400-normal.woff2', 'fonts/inter-latin-500-normal.woff2', 'fonts/inter-latin-600-normal.woff2',
  'fonts/inter-latin-700-normal.woff2', 'fonts/inter-latin-ext-400-normal.woff2', 'fonts/inter-latin-ext-600-normal.woff2', 'fonts/inter-latin-ext-700-normal.woff2'
];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
function fromNetwork(req) {
  return fetch(req).then((res) => { if (res && res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); } return res; });
}
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // API calls go straight to the network
  if (/\/config\.js$/.test(url.pathname)) { // always fresh; the kept copy only when offline
    e.respondWith(fromNetwork(e.request).catch(() => caches.match(e.request)));
    return;
  }
  const page = e.request.mode === 'navigate';
  e.respondWith(caches.open(VERSION).then((c) => c.match(page ? 'index.html' : e.request, { ignoreSearch: page })).then((hit) =>
    hit || fromNetwork(e.request).catch(() => caches.match('index.html'))));
});
