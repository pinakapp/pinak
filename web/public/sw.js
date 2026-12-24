// Service Worker: nur die App-Hülle wird gecacht. Daten (/api) laufen über IndexedDB in der App.
const CACHE = 'pinak-__BUILD__';
const THUMBS = 'thumbs-v1'; // Miniaturbilder überleben Updates; nur echte Miniaturen (Header x-pinak-thumb) werden gespeichert

async function thumb(r) {
  const c = await caches.open(THUMBS), hit = await c.match(r);
  if (hit) return hit;
  try {
    const res = await fetch(r);
    if (res.ok && res.headers.get('x-pinak-thumb') === '1') await c.put(r, res.clone());
    return res;
  } catch { return Response.error(); }
}

// Teilen aus anderen Apps (share_target im Manifest): Text und Dateien kurz ablegen, dann die Seite /teilen öffnen, die sie liest und wieder löscht.
// Ein neuer geteilter Inhalt ersetzt einen nicht abgelegten älteren.
async function share(r) {
  try {
    const fd = await r.formData();
    await (await caches.open('share-v1')).put('/teilen/inhalt', new Response(fd));
  } catch { /* die Seite meldet dann „nichts zum Teilen“ */ }
  return Response.redirect('/teilen', 303);
}

// Seite öffnen: zuerst das Netz; ohne Antwort nach 3 s (Zug-WLAN im Tunnel: verbunden, aber nichts kommt an) oder bei einem Fehler die App-Hülle aus dem Cache.
// Die App erkennt danach selbst, dass sie offline ist, und zeigt den Stand aus dem Gerätespeicher.
async function page(r) {
  const net = fetch(r); net.catch(() => {}); // Fehler nach dem Cache-Treffer nicht als unbehandelt melden
  const shell = () => caches.match('/');
  const late = new Promise(res => setTimeout(() => shell().then(hit => { if (hit) res(hit); }), 3000)); // ohne Hülle im Cache: weiter auf das Netz warten
  try { return await Promise.race([net, late]); }
  catch { return (await shell()) || Response.error(); }
}

self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(CACHE);
  const html = await (await fetch('/', { cache: 'reload' })).text();
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(m => m[1]);
  await c.addAll(['/', '/theme.js', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon-maskable-512-v3.png', ...assets]);
  await self.skipWaiting();
})()));

self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('pinak-') && k !== CACHE) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method === 'POST' && u.origin === location.origin && u.pathname === '/teilen') { e.respondWith(share(r)); return; }
  if (r.method === 'GET' && u.origin === location.origin && /^\/api\/attachments\/[^/]+\/thumb$/.test(u.pathname)) { e.respondWith(thumb(r)); return; }
  if (r.method !== 'GET' || u.origin !== location.origin || /^\/(api|auth|healthz|mcp|kalender)/.test(u.pathname)) return; // Kalender-Abo: nie im Gerätespeicher (die Adresse ist ein Geheimnis)
  if (r.mode === 'navigate') { e.respondWith(page(r)); return; }
  e.respondWith(caches.match(r).then(hit => hit || fetch(r).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(r, copy)); }
    return res;
  })));
});

// Push-Mitteilungen: Inhalt baut der Server (Kartentitel + Satz, nie Kommentartext). tag = Karte bzw. Art: eine Mitteilung je Karte, Neues ersetzt sie;
// silent = ohne Ton/Vibration (gesammelt, zu derselben Karte noch ungelesen). n = ungelesene für die Zahl am App-Symbol.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { /* leer: trotzdem eine Mitteilung zeigen (iOS verlangt das) */ }
  e.waitUntil((async () => {
    if (typeof d.n === 'number' && navigator.setAppBadge) { try { if (d.n > 0) await navigator.setAppBadge(d.n); else await navigator.clearAppBadge(); } catch { /* nicht unterstützt */ } }
    await self.registration.showNotification(d.t || 'Pinak', {
      body: d.b || '', tag: d.tag || 'pinak', renotify: !d.silent, silent: !!d.silent, icon: '/icon-192.png',
      data: { url: d.url || '/', ids: Array.isArray(d.ids) ? d.ids : [] },
    });
  })());
});
// Tippen: Karte (bzw. Pinak) öffnen; ein offenes Fenster wird wiederverwendet. Gelesen setzt die App beim Öffnen der Karte.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || '/', location.origin);
  if (url.origin !== location.origin) return;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find(c => new URL(c.url).origin === location.origin);
    if (w) { await w.focus(); try { await w.navigate(url.href); } catch { w.postMessage({ type: 'pinak:open', url: url.href }); } return; }
    await self.clients.openWindow(url.href);
  })());
});
