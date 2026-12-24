// Verbindung ohne Antwort (Zug-WLAN im Tunnel): das Handy ist verbunden (navigator.onLine bleibt true), aber keine Anfrage bekommt eine Antwort.
// Pinak schaltet nach der Zeitgrenze auf „Offline“, die Änderung steht sofort in der Warteschlange (auch wenn die App geschlossen wird), die App öffnet aus dem Cache,
// der Herzschlag der Echtzeit-Verbindung erkennt die Stille auch ohne eigene Anfrage, und mit Verbindung geht alles hinaus.
// Simuliert über ctx.route ohne Antwort (die Anfrage hängt, bis der Test sie freigibt).
import { launch, BASE, api, projectOf, until } from './lib.mjs';
let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const a = await api('alice.json'), pid = await projectOf(a);
const X = await (await a.post('/api/boards', { data: { name: 'Tunnel', projectId: pid } })).json();
const listId = (await (await a.get(`/api/boards/${X.id}`)).json()).lists[0].id;
await a.post(`/api/lists/${listId}/cards`, { data: { title: 'Vor dem Tunnel' } });
const titles = async () => (await (await a.get(`/api/boards/${X.id}`)).json()).cards.map(c => c.title);
const queued = p => p.evaluate(async () => { const db = await new Promise((res, rej) => { const r = indexedDB.open('pinak', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const n = await new Promise((res, rej) => { const q = db.transaction('outbox').objectStore('outbox').count(); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); db.close(); return n; }).catch(() => -1);
const badge = p => p.getByRole('status').filter({ hasText: 'Offline' });

// Tunnel: alle Anfragen an Pinak hängen (auch die des Service Workers); exit gibt sie frei (hängende brechen ab wie nach dem Tunnel)
const hanging = [];
const enter = ctx => ctx.route(u => u.origin === BASE && !u.pathname.startsWith('/assets/'), r => { hanging.push(r); });
const exit = async ctx => { await ctx.unrouteAll({ behavior: 'ignoreErrors' }); for (const r of hanging.splice(0)) await r.abort().catch(() => {}); };

const b = await launch();
const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' }), p = await ctx.newPage();
try {
  await p.goto(`${BASE}/b/${X.id}`); await p.getByText('Vor dem Tunnel').first().waitFor();
  await until(() => p.evaluate(async () => !!(await navigator.serviceWorker.ready).active && !!navigator.serviceWorker.controller), 15000) || await p.reload(); // App-Hülle im Cache, Seite vom Service Worker gesteuert
  await p.getByText('Vor dem Tunnel').first().waitFor();
  await p.waitForTimeout(1500); // Board und Details im Gerätespeicher (warm.ts, nicht beobachtbar)

  console.log('== Änderung im Tunnel');
  await enter(ctx);
  const list = p.locator('section[data-list]').first();
  await list.getByRole('button', { name: 'Karte hinzufügen', exact: true }).click();
  await list.getByRole('textbox', { name: 'Titel der Karte' }).fill('Im Tunnel'); await list.getByRole('textbox', { name: 'Titel der Karte' }).press('Enter');
  t('Karte sofort sichtbar', await until(async () => (await list.getByText('Im Tunnel').count()) > 0));
  t('… und sofort in der Warteschlange, obwohl die Anfrage noch hängt', await until(async () => (await queued(p)) === 1, 3000) && await p.evaluate(() => navigator.onLine), String(await queued(p)));
  t('nach der Zeitgrenze „Offline“', await until(async () => (await badge(p).count()) > 0, 12000));

  console.log('== App im Tunnel neu öffnen');
  const t0 = Date.now();
  await p.reload({ waitUntil: 'commit', timeout: 15000 }).catch(() => {});
  t('App öffnet aus dem Cache', await until(async () => (await p.getByText('Vor dem Tunnel').count()) > 0, 15000), `${Date.now() - t0} ms`);
  t('… mit der Karte aus dem Tunnel und der Warteschlange', (await p.getByText('Im Tunnel').count()) > 0 && (await queued(p)) === 1, String(await queued(p)));
  t('… und zeigt bald „Offline“', await until(async () => (await badge(p).count()) > 0, 15000));

  console.log('== Nach dem Tunnel');
  await exit(ctx);
  t('wieder online (Test alle 15 s), Karte beim Server', await until(async () => (await titles()).includes('Im Tunnel'), 25000), JSON.stringify(await titles()));
  t('… Warteschlange leer, „Offline“ weg', await until(async () => (await queued(p)) === 0 && (await badge(p).count()) === 0, 10000));
  t('… nur einmal angelegt', (await titles()).filter(x => x === 'Im Tunnel').length === 1);

  console.log('== Herzschlag: Echtzeit-Verbindung verstummt');
  // Echtzeit-Verbindung, die nach dem ersten Ping schweigt (retry lang: der Browser baut sie nicht selbst neu auf); danach hängen alle Anfragen
  await p.reload(); await p.getByText('Im Tunnel').first().waitFor();
  let silent = 0;
  await ctx.route(`**/api/boards/${X.id}/events`, r => { silent++; return r.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream' }, body: 'retry: 600000\nevent: ping\ndata: 1000\n\n' }); });
  await p.reload(); await p.getByText('Im Tunnel').first().waitFor(); await until(async () => silent > 0);
  await ctx.unrouteAll({ behavior: 'ignoreErrors' }); await enter(ctx);
  t('ohne eigene Anfrage nach etwa 12 s „Offline“', await until(async () => (await badge(p).count()) > 0, 20000));
  let sse = 0; p.on('request', r => { if (r.url().endsWith(`/api/boards/${X.id}/events`)) sse++; });
  await exit(ctx);
  t('nach dem Tunnel wieder online', await until(async () => (await badge(p).count()) === 0, 25000));
  t('… Echtzeit-Verbindung neu aufgebaut', await until(async () => sse > 0, 5000), String(sse));
  await a.post(`/api/lists/${listId}/cards`, { data: { title: 'Nach dem Tunnel' } });
  t('… und Änderungen anderer kommen wieder an', await until(async () => (await p.getByText('Nach dem Tunnel').count()) > 0, 8000));
} finally {
  await exit(ctx).catch(() => {}); await b.close(); await a.delete(`/api/boards/${X.id}`);
}
console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
