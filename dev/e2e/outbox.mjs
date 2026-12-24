// Warteschlange der Offline-Änderungen: bei 429 bleibt eine Änderung liegen und geht später hinaus;
// gehört der Gerätespeicher einer anderen Person, wird nichts mit der neuen Anmeldung gesendet, sondern alles verworfen.
import { launch, BASE, api, projectOf, until } from './lib.mjs';
let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const a = await api('alice.json'), bo = await api('bob.json'), pid = await projectOf(a);
const alice = (await (await a.get('/api/me')).json()).id, bob = (await (await bo.get('/api/me')).json()).id;
const X = await (await a.post('/api/boards', { data: { name: 'Warteschlange', projectId: pid } })).json();
const listId = (await (await a.get(`/api/boards/${X.id}`)).json()).lists[0].id;
const card = await (await a.post(`/api/lists/${listId}/cards`, { data: { title: 'Vorher' } })).json();
await a.post(`/api/boards/${X.id}/members`, { data: { email: 'bob@test.local', role: 'editor' } });
const title = async () => (await (await a.get(`/api/cards/${card.id}`)).json()).card.title;

// Eintrag direkt in die Warteschlange (wie nach einer Änderung ohne Verbindung), optional Eigentümer des Gerätespeichers setzen
const put = (p, op, owner) => p.evaluate(async ([op, owner]) => { const db = await new Promise((res, rej) => { const r = indexedDB.open('pinak', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  await new Promise((res, rej) => { const tx = db.transaction(['outbox', 'cache'], 'readwrite'); tx.objectStore('outbox').add(op); if (owner) tx.objectStore('cache').put(owner, '__owner'); tx.oncomplete = res; tx.onerror = () => rej(tx.error); }); db.close(); }, [op, owner]);
const state = p => p.evaluate(async () => { const db = await new Promise((res, rej) => { const r = indexedDB.open('pinak', 1); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const get = (store, f) => new Promise((res, rej) => { const q = f(db.transaction(store).objectStore(store)); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
  const out = { n: await get('outbox', s => s.count()), owner: (await get('cache', s => s.get('__owner'))) ?? null }; db.close(); return out; }).catch(() => ({ n: -1, owner: null })); // während des Neuladens
// einschleusen, während keine App-Seite läuft (wie eine Warteschlange aus einer früheren Sitzung): /healthz hat dieselbe Herkunft und damit dieselbe IndexedDB
const inject = async (p, op, owner) => { await p.goto(`${BASE}/healthz`); await put(p, op, owner); await p.goto(`${BASE}/`); };
const ready = async p => { await p.waitForFunction(() => document.querySelector('#root')?.children.length); await until(async () => (await state(p)).owner === bob); }; // erst wenn die Seite das Gerät der Person zugeordnet hat

const b = await launch();
// 1) 429: bleibt in der Warteschlange und geht nach Retry-After hinaus
{
  const ctx = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' }); const p = await ctx.newPage();
  await p.goto(`${BASE}/`); await ready(p);
  let limited = 0;
  await ctx.route(`**/api/cards/${card.id}`, r => { if (r.request().method() === 'PATCH' && limited++ === 0) return r.fulfill({ status: 429, headers: { 'retry-after': '1', 'content-type': 'application/json' }, body: '{"code":"rate-limit"}' }); return r.continue(); });
  await inject(p, { method: 'PATCH', path: `/cards/${card.id}`, body: { title: 'Nach 429' }, owner: bob }, bob);
  t('429: Änderung bleibt in der Warteschlange', await until(async () => limited >= 1) && (await state(p)).n === 1);
  t('… und geht danach hinaus', await until(async () => (await title()) === 'Nach 429', 30000), await title());
  t('… Warteschlange danach leer', await until(async () => (await state(p)).n === 0));
  await ctx.close();
}
// 2) Gerätespeicher gehört alice, angemeldet ist bob: nichts senden, alles verwerfen
{
  const ctx = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' }); const p = await ctx.newPage();
  const sent = []; p.on('request', r => { if (r.method() === 'PATCH' && r.url().includes(card.id)) sent.push(r.url()); });
  await p.goto(`${BASE}/`); await ready(p);
  await inject(p, { method: 'PATCH', path: `/cards/${card.id}`, body: { title: 'Von alice offline' } }, alice); await ready(p); // Eintrag ohne owner (alter Stand)
  t('fremder Gerätespeicher: Warteschlange verworfen, Gerät gehört jetzt bob', await until(async () => { const x = await state(p); return x.n === 0 && x.owner === bob; }), JSON.stringify(await state(p)));
  t('… die Änderung von alice ging nie mit bobs Anmeldung hinaus', sent.length === 0 && (await title()) === 'Nach 429', `${sent.length} ${await title()}`);
  // Eintrag einer anderen Person im eigenen Gerätespeicher (owner im Eintrag): wird übersprungen
  await inject(p, { method: 'PATCH', path: `/cards/${card.id}`, body: { title: 'Fremder Eintrag' }, owner: alice }); await ready(p);
  t('Eintrag mit fremdem owner: verworfen, nicht gesendet', await until(async () => (await state(p)).n === 0) && sent.length === 0 && (await title()) === 'Nach 429', `${sent.length} ${await title()}`);
  await ctx.close();
}
await b.close(); await a.delete(`/api/boards/${X.id}`);
console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
