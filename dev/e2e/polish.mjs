import { launch, BASE, api } from './lib.mjs';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const common = { storageState: 'alice.json', locale: 'de-AT', timezoneId: 'Europe/Vienna' };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
let ctx = await b.newContext({ ...common, viewport: { width: 1440, height: 900 } }); let p = await ctx.newPage();
await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1800); await p.mouse.move(800, 760);
// Hinzufügen-Knopf
const addBtn = p.getByRole('button', { name: 'Karte hinzufügen' }).first(); t('„Karte hinzufügen“ ist ein Knopf', await addBtn.count() === 1);
await addBtn.click(); const inp = p.getByPlaceholder('Titel der Karte'); t('Klick öffnet ein Eingabefeld mit Fokus', await inp.evaluate(e => e === document.activeElement));
await inp.fill('Test-Karte A'); await p.keyboard.press('Enter'); await p.waitForTimeout(700);
t('Enter legt die Karte an und das Feld bleibt offen', (await p.getByText('Test-Karte A').count()) >= 1 && await inp.count() === 1 && (await inp.inputValue()) === '');
await inp.fill('Test-Karte B'); await p.getByRole('button', { name: 'Hinzufügen', exact: true }).click(); await p.waitForTimeout(700);
t('Knopf „Hinzufügen“ legt eine zweite an', await p.getByText('Test-Karte B').count() >= 1);
await p.screenshot({ path: 'shots/s4-desktop-add.png' });
await p.keyboard.press('Escape'); await p.waitForTimeout(200); t('Esc schließt das Feld wieder zum Knopf', await p.getByPlaceholder('Titel der Karte').count() === 0);
for (const n of ['Test-Karte A', 'Test-Karte B']) { const cs = (await (await a.get(`/api/boards/${id}`)).json()).cards.filter(c => c.title === n); for (const c of cs) await a.delete(`/api/cards/${c.id}`); }
// Karten-Dialog zwei Spalten
await p.reload(); await p.waitForTimeout(1500); await p.mouse.move(800, 760);
await p.getByText('Login-Fehler bei abgelaufener Sitzung').first().click(); await p.waitForTimeout(900);
const geo = await p.evaluate(() => { const d = document.querySelector('[role=dialog][aria-modal=true]'); const r = e => e?.getBoundingClientRect(); const desc = [...d.querySelectorAll('h3')].find(h => h.textContent === 'Beschreibung'), lab = [...d.querySelectorAll('h3')].find(h => h.textContent === 'Labels'); return { desc: r(desc), lab: r(lab), dlg: r(d), rtop: r(lab.parentElement.parentElement.firstElementChild).y }; });
t('Zwei Spalten: Beschreibung links, Labels rechts', geo.lab.x > geo.desc.x + 300, JSON.stringify({ d: geo.desc.x, l: geo.lab.x }));
t('Beide Spalten beginnen auf gleicher Höhe', Math.abs(geo.rtop - geo.desc.y) < 20, JSON.stringify({ links: geo.desc.y, rechts: geo.rtop }));
await p.screenshot({ path: 'shots/s4-desktop-card.png' });
// Tastatur
await p.keyboard.press('Escape'); await p.waitForTimeout(400);
await p.locator('section[data-list] [role=group]').first().focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(800);
t('Enter auf fokussierter Karte öffnet sie', await p.locator('[role=dialog][aria-modal=true]').count() === 1);
await p.keyboard.press('Escape'); await p.waitForTimeout(300);
await p.keyboard.press('Tab'); await p.waitForTimeout(100);
const ring = await p.evaluate(() => { const e = document.activeElement; const s = getComputedStyle(e); return { w: s.outlineWidth, st: s.outlineStyle }; });
t('Fokus-Ring sichtbar (2 px)', ring.w === '2px' && ring.st === 'solid', JSON.stringify(ring));
await p.screenshot({ path: 'shots/s4-desktop-focus.png' });
await ctx.close();
// reduzierte Bewegung
ctx = await b.newContext({ ...common, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }); p = await ctx.newPage();
await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500);
await p.getByText('Login-Fehler bei abgelaufener Sitzung').first().click();
const anim = await p.evaluate(() => getComputedStyle(document.querySelector('[role=dialog][aria-modal=true]')).animationName);
t('„Bewegung reduzieren“ schaltet die Dialog-Animation ab', anim === 'none', anim);
await ctx.close();
// Handy
ctx = await b.newContext({ ...common, ...phone }); p = await ctx.newPage();
await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1800);
const mb = await p.getByRole('button', { name: 'Karte hinzufügen' }).first().boundingBox(); t('Handy: Hinzufügen-Knopf ≥ 44 px hoch und fast volle Breite', mb && mb.height >= 44 && mb.width > 300, JSON.stringify(mb));
await p.getByRole('button', { name: 'Karte hinzufügen' }).first().click(); await p.waitForTimeout(400); await p.screenshot({ path: 'shots/s4-mobile-add.png' });
await ctx.close(); await b.close();
console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
