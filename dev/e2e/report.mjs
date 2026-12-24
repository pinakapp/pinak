// Zeitauswertung (Seite /zeiten): Menüeintrag, Meine Zeiten (Stundenzettel mit Nachtragen, Liste), Projektzeiten (Berichte, Anpassen, Filter),
// Rechte (Bearbeiter ohne Projektzeiten, „Auswertung nach Personen“ aus), CSV, Druckansicht, Handy, axe. Legt eigene Zeiten und eine Label-Gruppe „Bereich“ an.
import { execSync } from 'node:child_process';
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, track, quiet, until } from './lib.mjs';
const sql = q => execSync(`docker compose -f ../compose.dev.yml exec -T db psql -U pinak -q -c "${q}"`, { stdio: 'pipe' });
const a = await api('alice.json'), bo = await api('bob.json');
const board = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4');
const bd = await (await a.get(`/api/boards/${board.id}`)).json(), project = bd.project.id;
const b = await launch({ de: true }); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const desk = { viewport: { width: 1440, height: 900 }, locale: 'de-AT', timezoneId: 'Europe/Vienna', reducedMotion: 'reduce' };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'de-AT', timezoneId: 'Europe/Vienna', reducedMotion: 'reduce' };
const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
const open = async (state, dev = desk, path = '/zeiten', dark = false) => { const ctx = await b.newContext({ ...dev, storageState: state, colorScheme: dark ? 'dark' : 'light', acceptDownloads: true }); if (dark) await ctx.addInitScript(() => localStorage.setItem('pinak:theme', 'dark')); const p = await ctx.newPage(); track(p); await p.goto(BASE + path); await quiet(p); return { ctx, p }; };

// ---------- Testdaten: Bereich-Gruppe, Labels, Zeiten (Zeitzone Wien) ----------
sql('DELETE FROM time_entries');
await a.patch(`/api/projects/${project}`, { data: { timeTracking: true, reportPeople: true } });
let g = (await (await a.get(`/api/boards/${board.id}`)).json()).labelGroups.find(x => x.name === 'Bereich');
if (!g) { await a.post(`/api/boards/${board.id}/label-groups`, { data: { name: 'Bereich' } }); g = (await (await a.get(`/api/boards/${board.id}`)).json()).labelGroups.find(x => x.name === 'Bereich'); }
await a.patch(`/api/label-groups/${g.id}`, { data: { exclusive: true } });
const labels = {};
for (const [name, color] of [['Entwicklung', '#2563eb'], ['Design', '#0d9488']]) {
  let l = (await (await a.get(`/api/boards/${board.id}`)).json()).labels.find(x => x.name === name);
  if (!l) { await a.post(`/api/boards/${board.id}/labels`, { data: { name, color } }); l = (await (await a.get(`/api/boards/${board.id}`)).json()).labels.find(x => x.name === name); }
  await a.patch(`/api/labels/${l.id}`, { data: { groupId: g.id } }); labels[name] = l.id;
}
// drei Karten ohne die Bereich-Labels, nach Titel (die Board-Antwort hat keine feste Reihenfolge; das Seed-Label „Design“ liegt auf mehreren Karten, sonst fehlt „ohne Bereich“)
const cards = bd.cards.filter(c => !c.labelIds.includes(labels.Design) && !c.labelIds.includes(labels.Entwicklung)).sort((x, y) => x.title.localeCompare(y.title)).slice(0, 3);
await a.put(`/api/cards/${cards[0].id}/labels/${labels.Entwicklung}`); await a.put(`/api/cards/${cards[1].id}/labels/${labels.Design}`);
const me = await (await a.get('/api/me')).json(), bob = await (await bo.get('/api/me')).json();
// Zeitpunkte in Wiener Ortszeit; Meine Zeiten werden in der letzten Woche geprüft (ganz vergangen, unabhängig von Wochentag und Uhrzeit des Testlaufs)
const vienna = (y, m, d, h, mi = 0) => { const utc = Date.UTC(y, m, d, h, mi), asV = new Date(new Date(utc).toLocaleString('en-US', { timeZone: 'Europe/Vienna' })), asU = new Date(new Date(utc).toLocaleString('en-US', { timeZone: 'UTC' })); return new Date(utc - (asV - asU)); };
const nowV = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Vienna' }));
const mon = new Date(nowV); mon.setDate(mon.getDate() - ((mon.getDay() + 6) % 7) - 7); // Montag der letzten Woche
const at = (dayOff, h, mi = 0) => vienna(mon.getFullYear(), mon.getMonth(), mon.getDate() + dayOff, h, mi).toISOString();
const add = async (who, card, s, e) => { const r = await who.post(`/api/cards/${card}/time-entries`, { data: { startedAt: s, endedAt: e } }); if (r.status() !== 204) console.log('  Hinweis: Eintrag', r.status(), await r.text()); };
const lastMon = new Date(nowV.getFullYear(), nowV.getMonth() - 1, 10);
const atM = (d, h) => vienna(lastMon.getFullYear(), lastMon.getMonth(), d, h).toISOString();
await add(a, cards[0].id, at(-7, 9), at(-7, 11)); // Vorwoche (Vergleich)
await add(a, cards[0].id, at(-1, 23), at(0, 1)); // über Mitternacht: je 1 Std am Sonntag davor und am Montag
await add(a, cards[1].id, at(0, 9), at(0, 10, 30));
await add(a, cards[2].id, at(1, 8), at(1, 8, 45));
await add(bo, cards[0].id, at(0, 14), at(0, 16));
for (const d of [3, 4, 12, 20]) { await add(a, cards[d % 2].id, atM(d, 9), atM(d, 12)); await add(bo, cards[(d + 1) % 3].id, atM(d, 13), atM(d, 15)); }
const myWeek = (1 + 1.5 + 0.75) * 3600;
const hm = s => `${Math.floor(Math.round(s / 60) / 60)}:${String(Math.round(s / 60) % 60).padStart(2, '0')}`;

console.log('== Server: Rechte und Schnitt über Mitternacht');
{
  const q = (o) => new URLSearchParams({ tz: 'Europe/Vienna', from: at(-1, 0), to: at(1, 0), ...o });
  const r = await (await a.get(`/api/time/report?${q({ scope: 'me' })}`)).json();
  const day = k => r.facts.filter(f => f.d === k).reduce((x, f) => x + f.s, 0);
  const key = off => { const d = new Date(mon); d.setDate(d.getDate() + off); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  t('Eintrag 23:00–01:00 zählt je 1 Std zu Sonntag und Montag', day(key(-1)) === 3600 && day(key(0)) === 3600 + 5400, `${day(key(-1))} / ${day(key(0))}`);
  t('Meine Zeiten enthalten keine fremden Zeiten', r.facts.every(f => f.u === me.id));
  t('Bearbeiter: Projektzeiten 403', (await bo.get(`/api/time/report?${q({ scope: 'project', project })}`)).status() === 403);
  t('Bearbeiter: /api/me ohne Projektzeiten', (await (await bo.get('/api/me')).json()).timeViews.projects.length === 0);
  const pr = await (await a.get(`/api/time/report?${q({ scope: 'project', project })}`)).json();
  t('Projektzeiten der Leitung enthalten Bob', pr.facts.some(f => f.u === bob.id) && pr.groups.some(x => x.group === 'Bereich'));
}

console.log('== Menü und Meine Zeiten (Stundenzettel)');
{
  const { ctx, p } = await open('alice.json', desk, '/');
  await p.getByRole('button', { name: /Pinak Hauptmenü/ }).click();
  await p.getByRole('dialog').getByRole('button', { name: 'Zeiten' }).click(); await quiet(p);
  await p.getByRole('button', { name: 'Voriger Zeitraum' }).click(); await quiet(p);
  t('Menüeintrag „Zeiten“ öffnet /zeiten', new URL(p.url()).pathname === '/zeiten' && await p.getByRole('heading', { name: 'Zeiten', level: 1 }).isVisible());
  t('Umschalter Meine Zeiten / Projektzeiten', await p.getByRole('button', { name: 'Meine Zeiten', pressed: true }).isVisible() && await p.getByRole('button', { name: 'Projektzeiten' }).isVisible());
  const total = await p.locator('p b.text-2xl').innerText();
  t('Summe der Woche stimmt', total === hm(myWeek), `${total} statt ${hm(myWeek)}`);
  const row = p.getByRole('row', { name: new RegExp(cards[1].title.slice(0, 15)) });
  t('Stundenzettel: Zeile der Karte mit 1:30', (await row.innerText()).includes('1:30'), await row.innerText());
  await p.screenshot({ path: 'shots/zeiten-e2e-stundenzettel.png', fullPage: true });
  // Zelle Montag der zweiten Karte: +0:15 trägt in die erste freie Lücke ab 08:00 ein (08:00–08:15)
  const cell = row.getByRole('button', { name: /, Mo/ });
  await cell.click(); const pop = p.getByRole('dialog', { name: new RegExp(cards[1].title.slice(0, 10)) });
  t('Zelle öffnet das Fenster mit dem Eintrag 09:00 – 10:30', await until(async () => await pop.isVisible() && (await pop.innerText()).includes('09:00 – 10:30')));
  await p.screenshot({ path: 'shots/zeiten-e2e-zelle.png' });
  await pop.getByRole('button', { name: '0:15 nachtragen' }).click();
  t('+ 0:15 trägt 08:00–08:15 nach', await until(async () => (await row.innerText()).includes('1:45')), await row.innerText());
  const es = await (await a.get(`/api/cards/${cards[1].id}`)).json();
  t('… Eintrag beginnt um 08:00 (Wien)', es.timeEntries.some(e => new Date(e.startedAt).toLocaleTimeString('de-AT', { timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit' }) === '08:00'));
  // Bearbeiten nur mit Uhrzeit (der Tag steht fest): keine Datumsauswahl, Ende 10:45 → Zeile 0:15 + 1:45 = 2:00
  await pop.getByRole('button', { name: 'Zeiteintrag 09:00 bearbeiten' }).click();
  t('Bearbeiten: Uhrzeitfelder Beginn/Ende, keine Datumsauswahl', await pop.getByLabel('Beginn').inputValue() === '09:00' && await pop.getByLabel('Ende').inputValue() === '10:30' && !(await pop.locator('[aria-haspopup=dialog]').count()));
  await p.screenshot({ path: 'shots/zeiten-e2e-uhrzeit.png' });
  await pop.getByLabel('Ende').fill('1045'); await pop.getByRole('button', { name: 'Speichern' }).click();
  t('… gespeichert: Zeile 2:00', await until(async () => (await row.innerText()).includes('2:00')), await row.innerText());
  // „Andere …“: Ende vor Beginn gilt für den Folgetag (Sonntag 23:30 → Montag 00:15)
  const sun = row.getByRole('button', { name: /, So/ }); await sun.click();
  const pop2 = p.getByRole('dialog', { name: new RegExp(cards[1].title.slice(0, 10)) });
  await pop2.getByRole('button', { name: 'Andere …' }).click();
  await pop2.getByLabel('Beginn').fill('2330'); await pop2.getByLabel(/^Ende/).fill('015');
  t('Ende vor Beginn: „Ende (Folgetag)“', await pop2.getByLabel('Ende (Folgetag)').isVisible());
  await pop2.getByRole('button', { name: 'Eintragen' }).click();
  t('… Eintrag über Mitternacht: 0:30 am Sonntag', await until(async () => (await row.innerText()).includes('0:30')), await row.innerText());
  await p.keyboard.press('Escape');
  t('Esc gibt den Fokus an die Zelle zurück', await until(async () => (await p.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')).includes(', So')));
  await sun.click(); t('Klick auf dieselbe Zelle öffnet …', await until(() => pop2.isVisible())); await sun.click(); t('… und schließt wieder', await until(async () => !(await pop2.isVisible())));
  if (await pop.isVisible()) await p.keyboard.press('Escape');
  t('Esc schließt das Fenster', await until(async () => !(await pop.isVisible())));
  // Liste
  await p.getByRole('button', { name: 'Liste' }).click(); await quiet(p);
  t('Liste zeigt Tage mit Einträgen', await p.getByRole('region', { name: /^Mo/ }).isVisible());
  t('Adresse merkt die Darstellung', p.url().includes('darstellung=liste'));
  t('axe Meine Zeiten (Liste)', !(await axe(p)), await axe(p));
  await p.getByRole('button', { name: 'Stundenzettel' }).click(); await quiet(p);
  t('axe Meine Zeiten (Stundenzettel)', !(await axe(p)), await axe(p));
  // CSV
  await p.getByRole('button', { name: 'Exportieren' }).click();
  const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('menuitem', { name: /CSV: Tabelle/ }).click()]);
  const text = await (await dl.createReadStream()).toArray().then(c => Buffer.concat(c).toString('utf8'));
  t('CSV: BOM, Semikolon, Summe, Dezimalkomma', text.startsWith('﻿') && text.includes(';Summe') && /;2,5\b/.test(text), text.slice(0, 200));
  // Drucken
  await p.emulateMedia({ media: 'print' });
  t('Druckansicht: Kopf sichtbar, Bedienung aus', await p.getByText(/^Erstellt am/).isVisible() && !(await p.getByRole('button', { name: 'Exportieren' }).isVisible()));
  await p.screenshot({ path: 'shots/zeiten-e2e-druck-meine.png', fullPage: true });
  await ctx.close();
}

console.log('== Projektzeiten (Berichte, Anpassen, Filter)');
{
  const { ctx, p } = await open('alice.json', desk, '/zeiten?sicht=projekt&zeitraum=month:-1');
  t('Berichte als Knöpfe', await p.getByRole('group', { name: 'Berichte' }).getByRole('button', { name: /Nach Bereich/ }).isVisible());
  await p.getByRole('button', { name: /Nach Bereich/ }).click(); await quiet(p);
  const table = p.getByRole('region', { name: 'Tabelle' });
  const tt = await table.innerText(); t('Nach Bereich: Zeilen Entwicklung, Design und „ohne Bereich“', ['Entwicklung', 'Design', 'ohne Bereich'].every(w => tt.includes(w)), tt);
  await p.screenshot({ path: 'shots/zeiten-e2e-bereich.png', fullPage: true });
  await p.getByRole('button', { name: /^Personen/ }).click(); await quiet(p);
  t('Personen: Alice und Bob', (await table.innerText()).includes('Alice') && (await table.innerText()).includes('Bob'));
  await p.getByRole('button', { name: /Anpassen/ }).click(); await quiet(p);
  t('Anpassen zeigt Zeilen, Spalten, Werte', await p.getByLabel('Zeilen').isVisible() && await p.getByLabel('Spalten').isVisible() && await p.getByRole('group', { name: 'Werte' }).isVisible());
  await p.getByRole('group', { name: 'Werte' }).getByRole('button', { name: 'Anteil' }).click();
  t('Werte als Anteil %', (await table.innerText()).includes('%'));
  await p.screenshot({ path: 'shots/zeiten-e2e-anpassen.png', fullPage: true });
  await p.getByRole('button', { name: /Nach Board/ }).click(); await quiet(p);
  await p.getByRole('button', { name: /^Filter/ }).click();
  await p.getByRole('dialog', { name: 'Filter' }).getByLabel('Person').selectOption({ label: 'Bob' });
  await p.getByRole('button', { name: 'Fertig' }).click(); await quiet(p);
  t('Filter Person: Knopf zeigt „1 aktiv“', await p.getByRole('button', { name: 'Filter (1 aktiv)' }).isVisible());
  t('Diagramm einklappbar', await p.getByRole('button', { name: /Diagramm/, expanded: true }).isVisible());
  await p.getByRole('button', { name: /Diagramm/ }).click();
  t('… eingeklappt', await p.getByRole('button', { name: /Diagramm/, expanded: false }).isVisible());
  t('axe Projektzeiten', !(await axe(p)), await axe(p));
  await ctx.close();
  // dunkel
  const d = await open('alice.json', desk, '/zeiten?sicht=projekt&zeitraum=month:-1&bericht=area', true);
  t('axe Projektzeiten dunkel', !(await axe(d.p)), await axe(d.p));
  await d.p.screenshot({ path: 'shots/zeiten-e2e-bereich-dunkel.png', fullPage: true });
  await d.ctx.close();
}

console.log('== Auswertung nach Personen aus');
{
  await a.patch(`/api/projects/${project}`, { data: { reportPeople: false } });
  const { ctx, p } = await open('alice.json', desk, '/zeiten?sicht=projekt&zeitraum=month:-1');
  t('Hinweis sichtbar, kein Bericht „Personen“', await p.getByRole('note').filter({ hasText: 'ausgeschaltet' }).isVisible() && !(await p.getByRole('button', { name: /^Personen/ }).count()));
  const q = new URLSearchParams({ scope: 'project', project, tz: 'Europe/Vienna', from: atM(1, 0), to: atM(28, 0) });
  t('Server: Einträge 403, Summen ohne Person', (await a.get(`/api/time/entries?${q}`)).status() === 403 && (await (await a.get(`/api/time/report?${q}`)).json()).facts.every(f => f.u === null));
  await ctx.close();
  await a.patch(`/api/projects/${project}`, { data: { reportPeople: true } });
}

console.log('== Bearbeiter (nur Meine Zeiten) und Handy');
{
  const { ctx, p } = await open('bob.json', desk, '/zeiten?sicht=projekt');
  t('Bob: kein Umschalter, Meine Zeiten', !(await p.getByRole('button', { name: 'Projektzeiten' }).count()) && await p.getByRole('table').isVisible());
  await ctx.close();
  const m = await open('alice.json', phone);
  t('Handy: Liste statt Stundenzettel', !(await m.p.getByRole('table').count()) && await m.p.getByRole('region').first().isVisible());
  t('axe Handy', !(await axe(m.p)), await axe(m.p));
  await m.p.screenshot({ path: 'shots/zeiten-e2e-handy.png', fullPage: true });
  await m.ctx.close();
}

sql('DELETE FROM time_entries');
await b.close();
console.log(fails ? `\n${fails} Fehler` : '\nalle ok'); process.exit(fails ? 1 : 0);
