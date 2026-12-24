// Wiederkehrende Karten: Knopf „Wiederholen …“ unten, Band unter „in Liste …“, Dialog „Wiederholung einrichten“ (ersetzt den Kartendialog, Esc zurück),
// Rhythmen mit Vorschau (auch „2. Dienstag im Monat“), Pflicht „mindestens ein Tag“, Speichern mit Beschreibung und nächstem Termin, Kennzeichen im Board, Verlauf,
// Runde durch den Lauf (Termin per Datenbank vorgezogen), Ändern (Zählung weiter oder neu, Verlauf mit Teilen), Fortsetzen nach Import (ruhend per Datenbank), Beenden mit Rückfrage, Betrachterin nur lesend, Handy (44 px); axe. Server im Detail: smoke.sh, Termine: dev/recur-test.mjs.
import { execSync } from 'node:child_process';
import { AxeBuilder } from '@axe-core/playwright';
import { launch, login, BASE, api, projectOf, quiet, track, until } from './lib.mjs';
const b = await launch({ de: true });
{ const x = await login(b, 'dora', {}, []); await x.ctx.storageState({ path: 'dora.json' }); await x.ctx.close(); } // Betrachterin (ohne Gruppe)
const a = await api('alice.json'), bo = await api('bob.json'), j = r => r.json();
const [bob, dora] = [await bo.get('/api/me').then(j), await (await api('dora.json')).get('/api/me').then(j)];
const bid = (await a.post('/api/boards', { data: { name: 'Routine-Test', projectId: await projectOf(a) } }).then(j)).id;
await a.post(`/api/boards/${bid}/members`, { data: { userId: bob.id, role: 'editor' } });
await a.post(`/api/boards/${bid}/members`, { data: { userId: dora.id, role: 'viewer' } });
const [todo] = (await a.get(`/api/boards/${bid}`).then(j)).lists.map(l => l.id);
const tpl = (await a.post(`/api/lists/${todo}/cards`, { data: { title: 'Wochenplanung' } }).then(j)).id;
await a.post(`/api/lists/${todo}/cards`, { data: { title: 'Ohne Regel' } });
const sql = q => execSync(`docker exec pinak-dev-db-1 psql -U pinak -Atc "${q}"`).toString().trim();
const count = async () => (await a.get(`/api/boards/${bid}`).then(j)).cards.filter(c => c.title === 'Wochenplanung').length;
const axe = async p => (await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const page = async (who, opts = {}) => { const ctx = await b.newContext({ storageState: who, locale: 'de-AT', timezoneId: 'Europe/Vienna', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 }, ...opts }); const p = await ctx.newPage(); track(p); await p.goto(`${BASE}/b/${bid}`); await quiet(p); return { ctx, p }; };
const band = card => card.getByRole('group', { name: 'Wiederholung', exact: true });
const openCard = async (p, title) => { await p.locator('section[data-list]').getByText(title, { exact: true }).first().click(); await quiet(p); return p.getByRole('dialog', { name: title }); };

{ // Bearbeiter am Desktop
  const { ctx, p } = await page('bob.json');
  let card = await openCard(p, 'Wochenplanung');
  t('ohne Regel: kein Band, Knopf „Wiederholen …“ unten neben „Kopieren …“ und „Archivieren“', await until(async () => (await card.getByRole('button', { name: 'Wiederholen …' }).count()) === 1)
    && (await band(card).count()) === 0
    && await card.getByRole('button', { name: 'Wiederholen …' }).evaluate(e => [...e.parentElement.querySelectorAll('button')].map(x => x.textContent).join('|')) === 'Kopieren …|Wiederholen …|Archivieren|Karte löschen');
  await card.getByRole('button', { name: 'Wiederholen …' }).click(); await quiet(p);
  const dlg = p.getByRole('dialog', { name: 'Wiederholung einrichten' });
  t('Dialog ersetzt den Kartendialog, Vorschlag: wöchentlich, ein Tag gewählt, 5 Termine', (await dlg.count()) === 1 && (await card.count()) === 0
    && (await dlg.getByRole('combobox', { name: 'Rhythmus' }).inputValue()) === 'week' && (await dlg.locator('button[aria-pressed="true"]').count()) === 1
    && await until(async () => (await dlg.getByRole('listitem').count()) === 5));
  let v = await axe(p); t(`axe Dialog: 0 Verstöße ${v}`, !v);
  // 2. Dienstag im Monat
  await dlg.getByRole('combobox', { name: 'Rhythmus' }).selectOption('month');
  await dlg.getByRole('radio', { name: 'Am Wochentag' }).check();
  await dlg.getByRole('combobox', { name: 'Welcher' }).selectOption('2'); await dlg.getByRole('combobox', { name: 'Wochentag' }).selectOption('2');
  const items = await dlg.getByRole('listitem').allInnerTexts();
  t('Monatlich am 2. Dienstag: Vorschau nur Dienstage zwischen dem 8. und 14.', items.length === 5 && items.every(x => /^Di\.,? (\d+)\./.test(x) && +x.match(/(\d+)\./)[1] >= 8 && +x.match(/(\d+)\./)[1] <= 14), items.join(' | '));
  v = await axe(p); t(`axe Monat: 0 Verstöße ${v}`, !v);
  // wöchentlich ohne Tag: Hinweis, Speichern gesperrt
  await dlg.getByRole('combobox', { name: 'Rhythmus' }).selectOption('week');
  for (const d of await dlg.locator('button[aria-pressed="true"]').all()) await d.click();
  t('ohne Tag: Hinweis, „Wiederholung speichern“ gesperrt', (await dlg.getByText('Mindestens einen Tag wählen.').count()) === 1 && await dlg.getByRole('button', { name: 'Wiederholung speichern' }).isDisabled());
  await p.keyboard.press('Escape'); await quiet(p);
  t('Esc: zurück zur Karte', (await dlg.count()) === 0 && (await p.getByRole('dialog', { name: 'Wochenplanung' }).count()) === 1);

  // einrichten: Montag und Donnerstag, Fälligkeit am selben Tag
  card = p.getByRole('dialog', { name: 'Wochenplanung' });
  await card.getByRole('button', { name: 'Wiederholen …' }).click(); await quiet(p);
  for (const d of await dlg.locator('button[aria-pressed="true"]').all()) await d.click();
  await dlg.getByRole('button', { name: 'Montag' }).click(); await dlg.getByRole('button', { name: 'Donnerstag' }).click();
  await dlg.getByRole('combobox', { name: 'Fälligkeit der neuen Karte' }).selectOption('0');
  t('… Fälligkeit gewählt: Uhrzeit erscheint (17:00)', (await dlg.getByRole('combobox', { name: 'Uhrzeit der Fälligkeit' }).inputValue()) === '17:00');
  await dlg.screenshot({ path: 'shots/repeat-dialog.png' });
  await dlg.getByRole('button', { name: 'Wiederholung speichern' }).click(); await quiet(p);
  card = p.getByRole('dialog', { name: 'Wochenplanung' });
  t('Gespeichert: Hinweis, Band mit Regel und nächster Karte', await until(async () => (await band(card).getByText('Wöchentlich am Montag und Donnerstag, 08:00').count()) === 1)
    && (await p.getByRole('status').filter({ hasText: 'Wiederholung gespeichert' }).count()) > 0 && (await band(card).getByText(/^Nächste Karte: /).count()) === 1);
  { const next = (await bo.get(`/api/cards/${tpl}/repeat`).then(j)).repeat.nextAt, y = d => new Date(d).toLocaleString('en', { timeZone: 'Europe/Vienna', year: 'numeric' });
    const txt = await band(card).getByText(/^Nächste Karte: /).innerText();
    t('… Jahr nur, wenn es nicht das laufende ist', /\b20\d\d\b/.test(txt) === (y(next) !== y(new Date())), txt); }
  t('… Band direkt unter „in Liste …“ (vor der Beschreibung), kein Abschnitt „Wiederholen“, Knöpfe „Ändern …“ und „Beenden“', await band(card).evaluate(e => !!(e.compareDocumentPosition([...document.querySelectorAll('[role=dialog] h3')][0]) & Node.DOCUMENT_POSITION_FOLLOWING))
    && (await card.getByRole('heading', { name: 'Wiederholen' }).count()) === 0
    && (await band(card).getByRole('button').allInnerTexts()).join('|') === 'Ändern …|Beenden');
  v = await axe(p); t(`axe Band: 0 Verstöße ${v}`, !v);
  t('… Kennzeichen an der Karte im Board', await until(async () => (await p.locator('section[data-list] [role="group"]', { hasText: 'Wochenplanung' }).locator('[title^="Wiederkehrend"]').count()) === 1));
  await card.getByRole('tab', { name: 'Verlauf' }).click(); await quiet(p);
  t('… Verlauf: „hat eine Wiederholung eingerichtet“', (await card.getByText('hat eine Wiederholung eingerichtet').count()) === 1);
  // Runde durch den Lauf (Termin vorziehen)
  sql(`UPDATE card_repeats SET next_at=now()-interval '1 minute' WHERE card_id='${tpl}'`);
  t('Lauf: neue Karte „Wochenplanung“ im Board (ohne Neuladen)', await until(async () => (await count()) === 2 && (await p.locator('section[data-list]').getByText('Wochenplanung', { exact: true }).count()) === 2, 45000));
  await card.getByRole('button', { name: 'Schließen' }).first().click(); await quiet(p);
  const round = (await a.get(`/api/boards/${bid}`).then(j)).cards.find(c => c.title === 'Wochenplanung' && c.id !== tpl);
  await p.goto(`${BASE}/b/${bid}?karte=${round.id}`); await quiet(p);
  card = p.getByRole('dialog', { name: 'Wochenplanung' });
  await card.getByRole('tab', { name: 'Verlauf' }).click(); await quiet(p);
  t('… Verlauf der Runde: automatisch, ohne Person', (await card.getByText('Automatisch angelegt als wiederkehrende Karte von „Wochenplanung“ in „Zu erledigen“').count()) === 1, await card.innerText());
  t('… die Runde selbst trägt keine Regel (Knopf „Wiederholen …“, kein Band)', (await card.getByRole('button', { name: 'Wiederholen …' }).count()) === 1 && (await band(card).count()) === 0);
  await card.getByRole('button', { name: 'Schließen' }).first().click(); await quiet(p);

  // Ändern: Dialog mit Werten und Zahl der angelegten Karten; Ende nach 1 Karte bei 1 angelegten endet sofort (Hinweis), „Zählung neu beginnen“ hebt das auf;
  // gespeichert mit Donnerstag weg und Ende nach 3 Karten: Zählung läuft weiter, Verlauf nennt Rhythmus und Ende
  await p.goto(`${BASE}/b/${bid}?karte=${tpl}`); await quiet(p);
  card = p.getByRole('dialog', { name: 'Wochenplanung' });
  await until(async () => (await band(card).count()) === 1);
  await band(card).getByRole('button', { name: 'Wiederholung ändern …' }).click(); await quiet(p);
  const chg = p.getByRole('dialog', { name: 'Wiederholung ändern' });
  t('Ändern: Dialog „Wiederholung ändern“ mit der Regel und „Bisher angelegt: eine Karte.“', await until(async () => (await chg.getByText('Bisher angelegt: eine Karte.', { exact: false }).count()) === 1)
    && (await chg.locator('button[aria-pressed="true"]').count()) === 2);
  await chg.getByLabel('Nach einer Anzahl Karten').check(); await chg.getByLabel('Anzahl der Karten').fill('1'); await quiet(p);
  t('… Ende nach 1 Karte: Hinweis „endet beim Speichern“, Speichern möglich', (await chg.getByText('Damit endet die Wiederholung beim Speichern: Es ist schon eine Karte angelegt.').count()) === 1
    && await chg.getByRole('button', { name: 'Wiederholung speichern' }).isEnabled());
  await chg.getByLabel('Zählung neu beginnen').check(); await quiet(p);
  t('… „Zählung neu beginnen“: Hinweis weg, Vorschau mit einem Termin', (await chg.getByText('Damit endet die Wiederholung beim Speichern', { exact: false }).count()) === 0 && (await chg.locator('ul li').count()) === 1);
  await chg.getByLabel('Zählung neu beginnen').uncheck(); await chg.getByLabel('Anzahl der Karten').fill('3');
  await chg.getByRole('button', { name: 'Donnerstag' }).click(); await quiet(p);
  t('… Ende nach 3 Karten (1 angelegt): Vorschau mit 2 Terminen', (await chg.locator('ul li').count()) === 2);
  v = await axe(p); t(`axe Dialog „Wiederholung ändern“: 0 Verstöße ${v}`, !v);
  await chg.getByRole('button', { name: 'Wiederholung speichern' }).click(); await quiet(p);
  card = p.getByRole('dialog', { name: 'Wochenplanung' });
  t('… gespeichert: Band „Wöchentlich am Montag, 08:00“, Zählung läuft weiter', await until(async () => (await band(card).getByText('Wöchentlich am Montag, 08:00').count()) === 1)
    && await bo.get(`/api/cards/${tpl}/repeat`).then(j).then(d => d.repeat.runs === 1 && d.repeat.maxRuns === 3));
  await card.getByRole('tab', { name: 'Verlauf' }).click(); await quiet(p);
  { const grp = card.getByRole('button', { name: /Bob hat \d+ Änderungen gemacht/ }); if (await grp.count()) { await grp.first().click(); await quiet(p); } } // aufeinanderfolgende Einträge sind gebündelt
  t('… Verlauf: „Wiederholung geändert: Rhythmus und Ende“ (Kurzform in der Gruppe)', await until(async () => (await card.getByText(/Wiederholung geändert: Rhythmus und Ende/).count()) === 1), await card.innerText());
  await card.getByRole('button', { name: 'Schließen' }).first().click(); await quiet(p);

  // ruhend wie nach einem Import: „Fortsetzen …“ öffnet den Dialog mit der gespeicherten Regel; dann beenden
  sql(`UPDATE card_repeats SET paused=true, next_at=NULL WHERE card_id='${tpl}'`);
  await p.goto(`${BASE}/b/${bid}?karte=${tpl}`); await quiet(p);
  card = p.getByRole('dialog', { name: 'Wochenplanung' });
  t('Ruhend: Band nennt es, Knöpfe „Fortsetzen …“ und „Beenden“', await until(async () => (await band(card).getByText('Die Wiederholung ruht seit dem Wiederherstellen aus einem Export.').count()) === 1)
    && (await band(card).getByRole('button').allInnerTexts()).join('|') === 'Fortsetzen …|Beenden');
  await band(card).getByRole('button', { name: 'Fortsetzen …' }).click(); await quiet(p);
  const edit = p.getByRole('dialog', { name: 'Wiederholung fortsetzen' });
  t('… Fortsetzen: Dialog mit der gespeicherten Regel (Montag)', await until(async () => (await edit.getByRole('button', { name: 'Montag' }).getAttribute('aria-pressed')) === 'true')
    && (await edit.locator('button[aria-pressed="true"]').count()) === 1);
  await p.keyboard.press('Escape'); await quiet(p);
  await band(card).getByRole('button', { name: 'Wiederholung beenden' }).click(); await quiet(p);
  const ask = p.getByRole('alertdialog');
  t('Beenden: Rückfrage', (await ask.getByText('Wiederholung beenden? Schon angelegte Karten bleiben', { exact: false }).count()) === 1);
  await ask.getByRole('button', { name: 'Wiederholung beenden' }).click(); await quiet(p);
  t('… beendet: Hinweis, Band weg, unten wieder „Wiederholen …“', await until(async () => (await card.getByRole('button', { name: 'Wiederholen …' }).count()) === 1 && (await band(card).count()) === 0)
    && (await p.getByRole('status').filter({ hasText: 'Wiederholung beendet' }).count()) > 0 && sql(`SELECT count(*) FROM card_repeats WHERE card_id='${tpl}'`) === '0');
  await ctx.close();
}

{ // Betrachterin: liest die Regel, keine Knöpfe; ohne Regel kein Band
  await bo.put(`/api/cards/${tpl}/repeat`, { data: { rule: { freq: 'workday' }, startsAt: new Date(Date.now() + 864e5).toISOString(), listId: todo, dueDays: null, dueTime: null, whenOpen: 'skip', endsAt: null, maxRuns: null } });
  const { ctx, p } = await page('dora.json');
  let card = await openCard(p, 'Ohne Regel');
  t('Betrachterin: Karte ohne Regel ohne Band', (await band(card).count()) === 0);
  await card.getByRole('button', { name: 'Schließen' }).first().click(); await quiet(p);
  card = p.getByRole('dialog', { name: 'Wochenplanung' });
  await p.goto(`${BASE}/b/${bid}?karte=${tpl}`); await quiet(p);
  t('… Karte mit Regel: Band ohne Knöpfe', await until(async () => (await band(card).getByText(/^Werktags \(Mo–Fr\), /).count()) === 1)
    && (await band(card).getByRole('button').count()) === 0);
  await ctx.close();
}

{ // Handy
  const { ctx, p } = await page('bob.json', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await p.goto(`${BASE}/b/${bid}?karte=${tpl}`); await quiet(p);
  const card = p.getByRole('dialog', { name: 'Wochenplanung' });
  const end = band(card).getByRole('button', { name: 'Wiederholung beenden' }); await until(() => end.isVisible());
  t('Handy: „Beenden“ im Band mindestens 44 px hoch', Math.round((await end.boundingBox()).height) >= 44);
  let v = await axe(p); t(`axe Handy Band: 0 Verstöße ${v}`, !v);
  await card.getByRole('button', { name: 'Schließen' }).first().click(); await quiet(p);
  const other = await openCard(p, 'Ohne Regel'), btn = other.getByRole('button', { name: 'Wiederholen …' }); await until(() => btn.isVisible()); await btn.scrollIntoViewIfNeeded();
  t('… „Wiederholen …“ mindestens 44 px hoch', Math.round((await btn.boundingBox()).height) >= 44);
  await btn.click(); await quiet(p);
  const dlg = p.getByRole('dialog', { name: 'Wiederholung einrichten' });
  await dlg.getByRole('combobox', { name: 'Rhythmus' }).selectOption('week'); await quiet(p);
  const day = dlg.getByRole('button', { name: 'Montag' }), save = dlg.getByRole('button', { name: 'Wiederholung speichern' }); await save.scrollIntoViewIfNeeded();
  t('… Wochentage und „Wiederholung speichern“ mindestens 44 px hoch', Math.round((await day.boundingBox()).height) >= 44 && Math.round((await save.boundingBox()).height) >= 44);
  v = await axe(p); t(`axe Handy: 0 Verstöße ${v}`, !v);
  await ctx.close();
}

await a.delete(`/api/boards/${bid}`);
await b.close();
console.log(fails ? `${fails} FEHLER` : 'alle ok'); process.exit(fails ? 1 : 0);
