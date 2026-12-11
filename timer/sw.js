/* casa TIMER の画面と部品を端末に控える（通信が無くても開き直せる）。
   自分の画面（html・js・png・json）: まず通信で取りに行き、3 秒で返事が無い／つながらない時は控えを出す（新しい版はつながれば入る）
   Firebase の部品（gstatic の版つきの住所）: 中身が変わらないので控えを先に使う */
const CACHE = 'casa-timer-v3';
const CORE = ['monitor.html', 'admin.html', 'tv.html', 'split.html', 'core.js', 'sync.js', 'sound.js', 'logo-emblem.png', 'logo-casa.png', 'data/structures-ueno.json'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (u.hostname === 'www.gstatic.com' && u.pathname.startsWith('/firebasejs/')) {
    e.respondWith(caches.open(CACHE).then(c => c.match(e.request).then(hit => hit || fetch(e.request).then(r => { c.put(e.request, r.clone()); return r; }))));
    return;
  }
  if (u.origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; });
    const late = new Promise(ok => setTimeout(ok, 3000));
    try {
      const r = await Promise.race([net, late.then(() => null)]);
      if (r) return r;
    } catch (err) { /* つながらない */ }
    const hit = await c.match(e.request, { ignoreSearch: true });
    return hit || net;
  })());
});
