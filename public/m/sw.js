// Keeps the app shell and the last-seen data on the phone, so it opens without the network.
const SHELL = 'fabos-shell-3', DATA = 'fabos-data-3';
const FILES = ['/m/', '/m/app.js', '/m/pocket.css', '/m/pocket.webmanifest', '/shared/base.css', '/shared/lib.js', '/shared/ui.js', '/shared/forms.js', '/shared/program.js', '/shared/ask.js', '/shared/voice.js', '/shared/scan.js', '/shared/gate.js', '/shared/icons.js', '/shared/icon.svg', '/shared/icon-192.png',
  '/shared/vendor/preact.js', '/shared/vendor/hooks.js', '/shared/vendor/htm.js', '/shared/vendor/jsqr.js', '/shared/fonts/fraunces.woff2', '/shared/fonts/jakarta.woff2', '/shared/fonts/jakarta-ext.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => ![SHELL, DATA].includes(k)).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('message', e => { if (e.data === 'forget') e.waitUntil(caches.delete(DATA)); });
const timeout = (p, ms) => new Promise((ok, no) => { const t = setTimeout(() => no(new Error('slow')), ms); p.then(r => { clearTimeout(t); ok(r); }, no); });
const marked = async r => { const h = new Headers(r.headers); h.set('x-fabos-cached', '1'); return new Response(await r.blob(), { status: r.status, headers: h }); };
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || /^\/api\/(export|backup|pulse|search|activity|enter)/.test(u.pathname)) return;
  const api = u.pathname.startsWith('/api/'), store = api ? DATA : SHELL;
  e.respondWith((async () => {
    const c = await caches.open(store);
    try {
      const r = await timeout(fetch(e.request), api ? 7000 : 4000);
      if (r.ok && !(api && /\/api\/file\//.test(u.pathname))) await c.put(e.request, r.clone());
      return r;
    } catch (err) {
      const hit = await c.match(e.request, { ignoreSearch: !api && e.request.mode === 'navigate' }) || (e.request.mode === 'navigate' && await c.match('/m/'));
      if (hit) return api ? marked(hit) : hit;
      throw err;
    }
  })());
});
