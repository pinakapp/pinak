// Bildschirmfotos für die Produktdokumentation (docs/images). Nicht Teil von `npm run all`.
// Das ⌘-Zeichen im Editor-Hinweis braucht eine Schrift, die es enthält (`fc-list ':charset=2318'`), sonst erscheint ein Kästchen; auf dem Testrechner zum Beispiel FreeSerif in ~/.local/share/fonts.
// Voraussetzung: Dev-Stack läuft, frisch geseedet (`npm run seed`). Aufruf: node docs-screenshots.mjs
// Legt für die Fotos zusätzliche Beispieldaten an (Personen Dora, Erik, Lena, Projekt „Marketing“, Zeiteinträge). Alles im Dev-Stack, nichts davon ist Testdaten für andere Tests.
import { mkdirSync } from 'node:fs';
import { launch, login, BASE, api } from './lib.mjs';
import { request } from 'playwright';
const OUT = '../../docs/images'; mkdirSync(OUT, { recursive: true });
const a = await api('alice.json'), bo = await api('bob.json');
const b = await launch({ de: true });
const desk = { viewport: { width: 1280, height: 800 }, locale: 'de-AT' }, tall = { viewport: { width: 1280, height: 1000 }, locale: 'de-AT' }, taller = { viewport: { width: 1280, height: 1240 }, locale: 'de-AT' }; // taller: Ansicht anpassen samt Scrollen und Listenbreite
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-AT' };
const j = async r => { if (!r.ok()) throw new Error(`${r.url()} ${r.status()} ${await r.text()}`); return r.status() === 204 ? null : r.json(); };
const G = p => a.get('/api' + p).then(j), P = (p, d) => a.post('/api' + p, { data: d }).then(j);

// Beispieldaten
for (const [u, g] of [['dora', []], ['erik', ['pinak-admins']], ['lena', ['pinak-projektleiter']]]) { const x = await login(b, u, {}, g); await x.ctx.storageState({ path: `${u}.json` }); await x.ctx.close(); }
const ids = {}; for (const u of ['alice', 'bob', 'dora', 'erik', 'lena']) ids[u] = (await (await (await api(`${u}.json`)).get('/api/me')).json()).id;
const prod = (await G('/projects')).find(p => p.name === 'Produkt'), board = (await G('/boards')).find(x => x.name === 'Produkt-Launch Q4');
if (!(await G(`/projects/${prod.id}`)).leads.some(l => l.userId === ids.lena)) await P(`/projects/${prod.id}/leads`, { userId: ids.lena }); // zweite Leitung für das Bild „Leitung“
await P(`/boards/${board.id}/members`, { userId: ids.dora, role: 'viewer' });
let mk = (await G('/projects')).find(p => p.name === 'Marketing');
if (!mk) { mk = await P('/projects', { name: 'Marketing' }); const kb = await P('/boards', { name: 'Kampagne Herbst', projectId: mk.id }); await P(`/boards/${kb.id}/members`, { userId: ids.bob, role: 'editor' }); }
const detail = await G(`/boards/${board.id}`); const card = detail.cards.find(c => c.title.startsWith('Login-Fehler')), other = detail.cards.find(c => c.title === 'Neue Startseite');
const mid = new Date(); mid.setHours(0, 0, 0, 0); const at = m => new Date(mid.getTime() + m * 6e4).toISOString();
{ const day = Date.now() - mid.getTime() > 11 * 36e5 ? 0 : -1440; // vor 11 Uhr (z. B. kurz nach Mitternacht) lägen die Einträge in der Zukunft: dann gestern
  for (const [s, e] of [[8 * 60 + 15, 9 * 60 + 40], [10 * 60, 10 * 60 + 45]]) await a.post(`/api/cards/${card.id}/time-entries`, { data: { startedAt: at(day + s), endedAt: at(day + e) } }); }
await a.post(`/api/cards/${other.id}/timer/start`); // laufender Timer: roter Chip auf der Karte
// der Timer aus seed.mjs auf der Login-Karte wurde dadurch beendet: kurze Einträge (unter 1 Minute) entfernen, sie sähen im Bild seltsam aus
for (const e of (await G(`/cards/${card.id}`)).timeEntries) if (e.endedAt && new Date(e.endedAt) - new Date(e.startedAt) < 6e4) await a.delete(`/api/time-entries/${e.id}`);

const shot = async (name, state, dev, fn, timeOpen = '1') => {
  const ctx = await b.newContext({ ...(state ? { storageState: state } : {}), ...dev }); const p = await ctx.newPage();
  await ctx.addInitScript(v => localStorage.setItem('pinak.timeOpen', v), timeOpen); // Zeiteinträge auf- oder zugeklappt
  await p.goto(BASE); await p.waitForTimeout(1500);
  await fn(p, ctx); await p.waitForTimeout(500);
  await p.screenshot({ path: `${OUT}/${name}.png` }); await ctx.close(); console.log('  ', name);
};
const toBoard = async p => { await p.goto(`${BASE}/b/${board.id}`); await p.waitForTimeout(1800); };
const openCard = async (p, t) => { await p.getByText(t).first().click(); await p.waitForTimeout(900); };
const menu = async p => { await p.getByRole('button', { name: 'Hauptmenü' }).click(); await p.waitForTimeout(500); };

await shot('anmeldung', null, { viewport: { width: 900, height: 520 }, locale: 'de-AT' }, async () => {});
await shot('board-desktop', 'alice.json', desk, toBoard);
await shot('board-dunkel', 'alice.json', { ...desk, colorScheme: 'dark' }, toBoard);
await shot('board-handy', 'alice.json', phone, toBoard);
await shot('liste-menue', 'alice.json', desk, async p => { await toBoard(p); await p.getByRole('button', { name: 'Aktionen für Liste „Erledigt“' }).click(); await p.waitForTimeout(400); });
await shot('filter-desktop', 'alice.json', desk, async p => { await toBoard(p); await p.getByRole('button', { name: 'Filter', exact: true }).click(); await p.waitForTimeout(500); });
const pick = async (p, ...ns) => { for (const n of ns) await p.locator('[role=group][aria-roledescription]', { hasText: n }).first().click({ modifiers: ['Control'] }); await p.waitForTimeout(400); await p.mouse.move(0, 0); };
await shot('auswahl-desktop', 'alice.json', desk, async p => { await toBoard(p); await pick(p, 'Export als CSV', 'Dark-Mode für Mobile prüfen', 'Tabellen im Editor'); });
await shot('suche-desktop', 'alice.json', desk, async p => { await toBoard(p); await p.keyboard.press('s'); const d = p.getByRole('dialog', { name: 'Suchen' }); await d.waitFor(); await d.getByRole('combobox', { name: 'Suchbegriff' }).fill('dokumentieren'); await p.waitForTimeout(1200); });
await shot('karte-desktop', 'alice.json', tall, async p => { await toBoard(p); await openCard(p, 'Login-Fehler bei abgelaufener Sitzung'); }, '0');
await shot('karte-zeiteintraege', 'alice.json', tall, async p => { await toBoard(p); await openCard(p, 'Login-Fehler bei abgelaufener Sitzung'); await p.locator('[role=dialog][aria-modal=true] [data-scroll]').evaluate(e => { e.scrollTop = e.scrollHeight; }); });
await shot('tastenkuerzel-desktop', 'alice.json', tall, async p => { await toBoard(p); await p.keyboard.press('?'); await p.getByRole('dialog', { name: 'Tastenkürzel' }).waitFor(); await p.waitForTimeout(400); });
await shot('startseite-projekte', 'alice.json', desk, async p => { await p.evaluate(() => localStorage.clear()); await p.goto(BASE); await p.waitForTimeout(1000); });
const project = async (p, tab) => { await menu(p); await p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: 'Projekt „Produkt“ verwalten' }).click(); await p.waitForTimeout(600); await p.getByRole('tab', { name: tab }).click(); await p.waitForTimeout(400); };
await shot('projekt-einstellungen', 'alice.json', taller, p => project(p, 'Einstellungen'));
await shot('board-verwalten-darstellung', 'alice.json', tall, async p => { await toBoard(p); await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Darstellung' }).click(); await p.waitForTimeout(700); });
await shot('board-verwalten-board', 'alice.json', tall, async p => { await toBoard(p); await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Board' }).click(); await p.getByRole('button', { name: 'Ändern …' }).click(); await p.getByRole('searchbox', { name: 'Icon suchen' }).fill('geld'); await p.waitForTimeout(500); });
await shot('ansicht-anpassen', 'bob.json', taller, async p => { await toBoard(p); await p.getByRole('button', { name: 'Ansicht anpassen' }).click(); await p.waitForTimeout(700); });
// Mein Konto: ein gültiger und ein widerrufener Schlüssel (nur einmal anlegen)
if (!(await G('/keys')).keys.length) { await P('/keys', { name: 'Assistent', projectId: prod.id, days: 90 }); const k = await P('/keys', { name: 'Altes Skript', projectId: prod.id, days: 30 }); await a.delete(`/api/keys/${k.id}`); }
const account = async (p, tab) => { await menu(p); await p.getByRole('button', { name: /^Mein Konto:/ }).click(); await p.waitForTimeout(600); if (tab) { await p.getByRole('dialog', { name: 'Mein Konto' }).getByRole('tab', { name: tab }).click(); await p.waitForTimeout(500); } };
await shot('konto-profil', 'alice.json', desk, async p => { await toBoard(p); await account(p); });
await shot('konto-schluessel', 'alice.json', tall, async p => { await toBoard(p); await account(p, 'API-Schlüssel'); const o = p.getByRole('button', { name: /^Abgelaufen oder widerrufen/ }); await o.click(); await p.mouse.move(0, 0); });
// Kalender-Abo: zwei gültige Abos, eines schon vom iPhone abgerufen (nur einmal anlegen; die Adresse gibt es nur hier)
if (!(await G('/calendar-feeds')).feeds.length) { const f = await P('/calendar-feeds', { name: 'iPhone' }); await P('/calendar-feeds', { name: 'Outlook Büro', projectId: prod.id, onlyMine: false, months: null });
  await (await request.newContext()).get(f.url.replace(/^https?:\/\/[^/]+/, BASE), { headers: { 'user-agent': 'iOS/18.1 (22B83) dataaccessd/1.0' } }); }
await shot('konto-kalender', 'alice.json', tall, async p => { await toBoard(p); await account(p, 'Kalender-Abo'); await p.mouse.move(0, 0); });
await shot('board-kalender', 'alice.json', desk, async p => { await toBoard(p); await p.getByRole('button', { name: 'Kalender', exact: true }).click(); await p.waitForTimeout(700); });
await shot('board-mitglieder', 'alice.json', desk, async p => { await toBoard(p); await p.getByRole('button', { name: /^Mitglieder \(/ }).click(); await p.waitForTimeout(700); });
await shot('verwaltung', 'erik.json', desk, async p => { await menu(p); await p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: 'Projekte' }).click(); await p.waitForTimeout(800); });
// Papierkorb: zwei Karten von Bob gelöscht, danach wiederhergestellt (die übrigen Fotos zeigen das Board vollständig)
const gone = (await G('/boards/' + board.id)).cards.filter(c => ['Export als CSV', 'Passwort-Reset Flow dokumentieren'].includes(c.title)).map(c => c.id);
for (const id of gone) await bo.delete(`/api/cards/${id}`);
await shot('board-verwalten-papierkorb', 'alice.json', desk, async p => { await toBoard(p); await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Papierkorb' }).click(); await p.waitForTimeout(800); });
for (const id of gone) await bo.post(`/api/cards/${id}/restore`);
await shot('konflikt', 'bob.json', desk, async (p, ctx) => {
  const cid = (await P(`/lists/${detail.lists[0].id}/cards`, { title: 'Konflikt-Beispiel' })).id; await a.patch(`/api/cards/${cid}`, { data: { description: '<p>Erster Absatz</p><p>Zweiter Absatz</p><p>Dritter Absatz</p>' } });
  await toBoard(p); await openCard(p, 'Konflikt-Beispiel');
  await ctx.route(/\/api\/cards\/[0-9a-f-]{36}$/, r => (r.request().method() === 'GET' ? r.abort() : r.continue()));
  await a.patch(`/api/cards/${cid}`, { data: { description: '<p>Erster Absatz</p><p>Zweiter Absatz, ergänzt von Alice</p><p>Dritter Absatz</p>' } });
  await p.locator('[role=dialog] .rte p').nth(1).click(); await p.keyboard.press('End'); await p.keyboard.type(', ergänzt von Bob'); await p.getByRole('alertdialog').waitFor({ timeout: 8000 });
  await a.delete(`/api/cards/${cid}`).catch(() => {});
});
await a.post(`/api/cards/${other.id}/timer/stop`); await b.close(); console.log('fertig');
