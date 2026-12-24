// Parallele Bearbeitung derselben Karte durch zwei Benutzer (Alice, Bob): Live-Anzeige, automatisches Zusammenführen nach Absätzen, Dialog bei Konflikt (Beschreibung und Titel), Löschen, Warteschlange offline
import { launch, BASE, api, track, quiet, until } from './lib.mjs';
const a = await api('alice.json'), bo = await api('bob.json');
const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const list = (await (await a.get(`/api/boards/${id}`)).json()).lists[0].id;
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const DESC = '<p>P1 alpha</p><p>S1 mitte</p><p>P2 beta</p><p>S2 mitte</p><p>P3 gamma</p>';
const made = []; const mk = async (title, desc = DESC) => { const c = await (await a.post(`/api/lists/${list}/cards`, { data: { title } })).json(); if (desc) await a.patch(`/api/cards/${c.id}`, { data: { description: desc } }); made.push(c.id); return c.id; };
const card = async cid => (await (await a.get(`/api/cards/${cid}`)).json()).card;
const text = h => h.replace(/<\/p>/g, '|').replace(/<[^>]+>/g, '').trim();
const open = async (f, title) => { const ctx = await b.newContext({ storageState: f, locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage(); track(p); await p.goto(`${BASE}/b/${id}`); await quiet(p); await p.getByText(title).first().click(); const ed = p.locator('[role=dialog] .rte'); await ed.waitFor(); await quiet(p); return { ctx, p, ed }; };
const desc = async cid => text((await card(cid)).description), has = (cid, ...w) => until(async () => { const d = await desc(cid); return w.every(x => d.includes(x)); }); // Stand auf dem Server (der Editor speichert 1 s nach dem letzten Tastendruck)
const typeIn = async (u, n, s) => { await u.ed.locator('p').nth(n).click(); await u.p.keyboard.press('End'); await u.p.keyboard.type(s); };
const noLive = u => u.ctx.route(/\/api\/cards\/[0-9a-f-]{36}$/, r => (r.request().method() === 'GET' ? r.abort() : r.continue())); // Bob bekommt die Änderung (noch) nicht mit
const live = u => u.ctx.unroute(/\/api\/cards\/[0-9a-f-]{36}$/);
const choose = async (u, label) => { const dlg = u.p.getByRole('alertdialog'); await dlg.waitFor({ timeout: 8000 }); const txt = await dlg.innerText(); await dlg.getByRole('button', { name: label }).click(); await quiet(u.p, { idle: 400 }); return txt; }; // nach der Wahl sendet die Oberfläche sofort erneut

console.log('== 1. Live: fremde Änderung erscheint im offenen Editor');
{ const c = await mk('PAR live'); const A = await open('alice.json', 'PAR live'), B = await open('bob.json', 'PAR live');
  await typeIn(A, 0, ' ALICE'); await until(async () => (await B.ed.innerText()).includes('P1 alpha ALICE'));
  t('Bob sieht Alices Ergänzung ohne Neuladen', (await B.ed.innerText()).includes('P1 alpha ALICE'), (await B.ed.innerText()).slice(0, 60));
  await typeIn(B, 4, ' BOB'); await has(c, 'P1 alpha ALICE', 'P3 gamma BOB');
  t('Bobs Ergänzung kommt dazu, Alices bleibt erhalten (kein Verlust)', text((await card(c)).description).includes('P1 alpha ALICE') && text((await card(c)).description).includes('P3 gamma BOB'), text((await card(c)).description));
  await until(async () => (await A.ed.innerText()).includes('P3 gamma BOB')); t('Alice sieht Bobs Ergänzung live', (await A.ed.innerText()).includes('P3 gamma BOB'));
  await A.ctx.close(); await B.ctx.close(); }

console.log('== 2. Verschiedene Absätze gleichzeitig: automatisch zusammengeführt');
{ const c = await mk('PAR auto'); const A = await open('alice.json', 'PAR auto'), B = await open('bob.json', 'PAR auto'); await noLive(B);
  await typeIn(A, 0, ' ALICE'); await has(c, 'P1 alpha ALICE');
  await typeIn(B, 4, ' BOB'); await has(c, 'P1 alpha ALICE', 'P3 gamma BOB'); await until(async () => (await B.ed.innerText()).includes('ALICE') && (await B.p.getByRole('status').allInnerTexts()).join().includes('automatisch zusammengeführt'));
  const d = text((await card(c)).description);
  t('Server enthält beide Änderungen', d.includes('P1 alpha ALICE') && d.includes('P3 gamma BOB'), d);
  t('kein Dialog, Hinweis auf automatisches Zusammenführen', (await B.p.getByRole('alertdialog').count()) === 0 && (await B.p.getByRole('status').allInnerTexts()).join().includes('automatisch zusammengeführt'));
  t('Bobs Editor zeigt das Ergebnis (inkl. Alices Text)', (await B.ed.innerText()).includes('ALICE') && (await B.ed.innerText()).includes('BOB'));
  await live(B); await A.ctx.close(); await B.ctx.close(); }

console.log('== 3. Derselbe Absatz: Dialog, „Beide untereinander“');
{ const c = await mk('PAR beide'); const A = await open('alice.json', 'PAR beide'), B = await open('bob.json', 'PAR beide'); await noLive(B);
  await typeIn(A, 2, ' ALICE'); await has(c, 'P2 beta ALICE'); await typeIn(B, 2, ' BOB'); const dlgText = await choose(B, /Beide Fassungen/);
  t('Dialog beschreibt den Konflikt auf Deutsch', dlgText.includes('Beschreibung gleichzeitig geändert') && dlgText.includes('dieselbe Stelle'), dlgText.slice(0, 120));
  const d = text((await card(c)).description); t('„Beide“: beide Fassungen stehen untereinander, andere Absätze unverändert', d === 'P1 alpha|S1 mitte|P2 beta ALICE|P2 beta BOB|S2 mitte|P3 gamma|', d);
  await live(B); await A.ctx.close(); await B.ctx.close(); }
console.log('== 4. Derselbe Absatz: „Meine Fassung“ und „Die andere übernehmen“');
for (const [label, want] of [[/Meine Fassung(en)? behalten/, 'P1 alpha|S1 mitte|P2 beta BOB|S2 mitte|P3 gamma|'], [/Die anderen? Fassung(en)? übernehmen/, 'P1 alpha|S1 mitte|P2 beta ALICE|S2 mitte|P3 gamma|']]) {
  const c = await mk('PAR wahl'); const A = await open('alice.json', 'PAR wahl'), B = await open('bob.json', 'PAR wahl'); await noLive(B);
  await typeIn(A, 2, ' ALICE'); await has(c, 'P2 beta ALICE'); await typeIn(B, 2, ' BOB'); await choose(B, label);
  t(`${label}: Ergebnis ${want}`, text((await card(c)).description) === want, text((await card(c)).description)); await live(B); await A.ctx.close(); await B.ctx.close(); await a.delete(`/api/cards/${c}`); }
console.log('== 5. Konflikt an einer Stelle, andere Änderungen bleiben auch bei „Meine Fassung“');
{ const c = await mk('PAR misch'); const A = await open('alice.json', 'PAR misch'), B = await open('bob.json', 'PAR misch'); await noLive(B);
  await typeIn(A, 2, ' ALICE'); await typeIn(A, 4, ' ALICE-ENDE'); await has(c, 'P2 beta ALICE', 'ALICE-ENDE'); await typeIn(B, 2, ' BOB'); await choose(B, /Meine Fassung(en)? behalten/);
  t('Alices Änderung an einer anderen Stelle bleibt erhalten', text((await card(c)).description) === 'P1 alpha|S1 mitte|P2 beta BOB|S2 mitte|P3 gamma ALICE-ENDE|', text((await card(c)).description)); await live(B); await A.ctx.close(); await B.ctx.close(); }

console.log('== 6. Titel: Eingabe wird nicht überschrieben, Konflikt-Dialog');
for (const [label, want] of [['Meinen Titel verwenden', 'Bobs Titel'], ['Den aktuellen Titel behalten', 'Alices Titel']]) {
  const c = await mk('PAR titel', ''); const B = await open('bob.json', 'PAR titel'); const dlg = B.p.locator('[role=dialog][aria-modal=true]');
  await dlg.getByText('PAR titel').first().click(); const inp = dlg.locator('input').first(); await inp.fill('Bobs Titel');
  const got = B.p.waitForResponse(r => r.url().includes(c) && r.request().method() === 'GET', { timeout: 8000 }).catch(() => {}); await a.patch(`/api/cards/${c}`, { data: { title: 'Alices Titel' } }); await got; await quiet(B.p); // die Änderung ist per Echtzeit bei Bob angekommen
  t('Bobs Eingabe bleibt stehen, obwohl der Titel inzwischen geändert wurde', (await inp.inputValue()) === 'Bobs Titel');
  await inp.press('Enter'); const txt = await choose(B, label);
  t(`Titel-Dialog zeigt beide Titel (${label})`, txt.includes('Bobs Titel') && txt.includes('Alices Titel'));
  t(`Ergebnis: ${want}`, (await card(c)).title === want, (await card(c)).title); await B.ctx.close(); await a.delete(`/api/cards/${c}`); }
{ const c = await mk('PAR titel2', ''); const B = await open('bob.json', 'PAR titel2'); const dlg = B.p.locator('[role=dialog][aria-modal=true]');
  await dlg.getByText('PAR titel2').first().click(); await dlg.locator('input').first().fill('Nur Bob'); await dlg.locator('input').first().press('Enter'); await until(async () => (await card(c)).title === 'Nur Bob'); await quiet(B.p);
  t('ohne Konflikt: Titel einfach gespeichert, kein Dialog', (await card(c)).title === 'Nur Bob' && (await B.p.getByRole('alertdialog').count()) === 0); await B.ctx.close(); }

console.log('== 7. Karte wird gelöscht, während jemand tippt');
{ const c = await mk('PAR weg'); const B = await open('bob.json', 'PAR weg'); await typeIn(B, 0, ' ungespeichert'); await a.delete(`/api/cards/${c}`); await until(async () => (await B.p.locator('[role=dialog][aria-modal=true]').count()) === 0 && (await B.p.getByRole('status').allInnerTexts()).join(' ').includes('Nicht mehr vorhanden'));
  const msgs = (await B.p.getByRole('status').allInnerTexts()).join(' / ');
  t('Dialog schließt, deutsche Meldung statt „Not Found“', (await B.p.locator('[role=dialog][aria-modal=true]').count()) === 0 && /nicht mehr vorhanden/i.test(msgs) && !msgs.includes('Not Found'), msgs); await B.ctx.close(); }

console.log('== 8. Offline geschrieben, inzwischen hat jemand anderes geändert');
{ const c = await mk('PAR offline'); const B = await open('bob.json', 'PAR offline'); await B.ctx.setOffline(true); await B.p.waitForTimeout(500);
  await typeIn(B, 4, ' BOB-OFFLINE'); await B.p.locator('[role=dialog] h3').first().click(); await B.p.waitForTimeout(1500);
  await a.patch(`/api/cards/${c}`, { data: { description: DESC.replace('P1 alpha', 'P1 alpha ALICE-ONLINE') } });
  await B.ctx.setOffline(false); await has(c, 'ALICE-ONLINE', 'BOB-OFFLINE');
  const d = text((await card(c)).description); t('nach dem Wiederverbinden sind beide Änderungen da (automatisch zusammengeführt)', d.includes('ALICE-ONLINE') && d.includes('BOB-OFFLINE'), d); await B.ctx.close(); }

for (const c of made) await a.delete(`/api/cards/${c}`).catch(() => {});
await b.close(); console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
