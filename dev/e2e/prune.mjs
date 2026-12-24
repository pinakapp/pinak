// Kein Zugriff mehr auf ein Board (aus dem Board genommen): Board und Karten verschwinden vom Gerät (IndexedDB), sobald die Boardliste frisch vom Server kommt.
// Andere Boards bleiben gespeichert; ohne Verbindung (keine frische Boardliste) bleibt alles.
import { launch, BASE, api, projectOf, until } from './lib.mjs';
let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const a = await api('alice.json'), pid = await projectOf(a);
const X = await (await a.post('/api/boards', { data: { name: 'Weg-Test', projectId: pid } })).json();
const lists = (await (await a.get(`/api/boards/${X.id}`)).json()).lists;
const card = await (await a.post(`/api/lists/${lists[0].id}/cards`, { data: { title: 'Geheime Karte' } })).json();
await a.patch(`/api/cards/${card.id}`, { data: { description: '<p>GEHEIM-INHALT</p>' } });
const arch = await (await a.post(`/api/lists/${lists[0].id}/cards`, { data: { title: 'Archivierte Karte' } })).json(); // steht nicht in der Board-Antwort
await a.post(`/api/cards/${arch.id}/archive`);
t('bob wird ins Board aufgenommen', (await a.post(`/api/boards/${X.id}/members`, { data: { email: 'bob@test.local', role: 'editor' } })).status() === 204);
const bobId = (await (await a.get(`/api/boards/${X.id}`)).json()).members.find(m => m.email === 'bob@test.local').userId;

const keys = p => p.evaluate(() => new Promise((res, rej) => { const r = indexedDB.open('pinak', 1); r.onsuccess = () => { const q = r.result.transaction('cache').objectStore('cache').getAllKeys(); q.onsuccess = () => res(q.result.map(String)); q.onerror = () => rej(q.error); }; r.onerror = () => rej(r.error); }));
const has = (ks, k) => ks.includes(JSON.stringify(k));
const b = await launch(); const ctx = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 1280, height: 800 } }); const p = await ctx.newPage();
await p.goto(`${BASE}/b/${X.id}`); await p.getByText('Geheime Karte').first().waitFor(); await p.waitForTimeout(2500); // Vorladen der Karten-Details (warm.ts)
await p.goto(`${BASE}/b/${X.id}?karte=${arch.id}`); await p.getByRole('dialog').first().waitFor(); // im Kartendialog geöffnet: Details und Verlauf im Gerätespeicher
await until(async () => has(await keys(p), ['card', arch.id]));
await p.keyboard.press('Escape');
let ks = await keys(p);
t('vorher: Board und Karte liegen auf dem Gerät', has(ks, ['board', X.id]) && has(ks, ['card', card.id]), ks.join(' '));
t('… auch die geöffnete archivierte Karte', has(ks, ['card', arch.id]), ks.join(' '));
const others = ks.filter(k => k.startsWith('["board",') && k !== JSON.stringify(['board', X.id]));

await a.delete(`/api/boards/${X.id}/members/${bobId}`);
await p.goto(`${BASE}/`); await p.waitForTimeout(2500); // Startseite: Boardliste kommt frisch vom Server
ks = await keys(p);
t('nach dem Entfernen und frischer Boardliste: Board nicht mehr auf dem Gerät', !has(ks, ['board', X.id]), ks.join(' '));
t('… und die Karte samt Beschreibung auch nicht', !has(ks, ['card', card.id]));
t('… auch die archivierte Karte samt Verlauf nicht', !has(ks, ['card', arch.id]) && !has(ks, ['card', arch.id, 'history']), ks.join(' '));
t('… andere Boards bleiben gespeichert', others.every(k => ks.includes(k)), `vorher ${others.join(' ')}, nachher ${ks.join(' ')}`);
await p.reload(); await p.waitForTimeout(1500);
t('nach dem Neuladen nicht wieder da', !has(await keys(p), ['board', X.id]));

// ohne Verbindung bleibt alles, wie es ist (die Boardliste kommt dann nicht vom Server)
await a.post(`/api/boards/${X.id}/members`, { data: { email: 'bob@test.local', role: 'editor' } });
await p.goto(`${BASE}/b/${X.id}`); await p.getByText('Geheime Karte').first().waitFor(); await p.waitForTimeout(2500);
await p.goto(`${BASE}/`); await p.waitForTimeout(1500);
await ctx.setOffline(true); await p.reload().catch(() => {}); await p.waitForTimeout(1500);
t('offline: gespeichertes Board bleibt (keine frische Boardliste)', has(await keys(p), ['board', X.id]));
await ctx.setOffline(false);

await b.close(); await a.delete(`/api/boards/${X.id}`);
console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
