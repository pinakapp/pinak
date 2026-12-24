// Endlisten: neues Board ohne Endliste, Kennzeichen (Zielflagge) im Listenkopf und in den Handy-Reitern, Menü „…“ (Tastatur, Ein-/Ausschalten mit Rückfrage, Liste löschen),
// Häkchen „Erledigt“ im Karten-Dialog verschiebt die Karte (oben in „Erledigt“, zurück in die Herkunftsliste), Auswahl „Liste“ setzt das Häkchen; axe
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, projectOf } from './lib.mjs';
const a = await api('alice.json'), j = r => r.json();
const bid = (await (await a.post('/api/boards', { data: { name: 'Erledigt-Test', projectId: await projectOf(a) } })).json()).id;
const fresh = (await a.get(`/api/boards/${bid}`).then(j)).lists, [todo, doing, done] = fresh.map(l => l.id);
const newBoardPlain = fresh.every(l => !l.done); await a.patch(`/api/lists/${done}`, { data: { done: true } });
for (const [l, t] of [[todo, 'Offen 1'], [todo, 'Offen 2'], [doing, 'In Arbeit 1'], [doing, 'In Arbeit 2'], [done, 'Fertig 1']]) await a.post(`/api/lists/${l}/cards`, { data: { title: t } });
const state = async () => { const d = await a.get(`/api/boards/${bid}`).then(j), name = Object.fromEntries(d.lists.map(l => [l.id, l.name])); return Object.fromEntries(d.cards.map(c => [c.title, { list: name[c.listId], done: c.dueDone, top: d.cards.filter(x => x.listId === c.listId).every(x => x.pos >= c.pos) }])); };
const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const HINT = 'Endliste: Karten hier gelten als beendet';
t('Neues Board hat keine Endliste', newBoardPlain);

{ // Desktop: Kennzeichen, Karten-Dialog
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  const sec = n => p.locator('section[data-list]', { has: p.locator('h2', { hasText: n }) });
  t('Kennzeichen (Zielflagge) nur an der Liste „Erledigt“', (await sec('Erledigt').getByRole('img', { name: HINT }).count()) === 1 && (await p.getByRole('img', { name: HINT }).count()) === 1);
  t('… Kennzeichen neutral in der Schriftfarbe des Namens', await sec('Erledigt').evaluate((e, h) => getComputedStyle(e.querySelector(`[aria-label="${h}"]`)).color === getComputedStyle(e.querySelector('h2')).color, HINT));
  t('… erledigte Karte zeigt die grüne Marke', (await sec('Erledigt').getByText('Erledigt', { exact: true }).count()) >= 1);

  await p.getByText('Offen 2', { exact: true }).click(); await p.waitForTimeout(600);
  const dlg = p.getByRole('dialog'), box = dlg.getByRole('checkbox', { name: 'Erledigt' });
  t('Dialog: Kästchen „Erledigt“ unter der Fälligkeit, „in Liste“ davor unter dem Titel', (await box.count()) === 1 && await dlg.evaluate(d => { const s = d.querySelector('select'), c = [...d.querySelectorAll('input[type=checkbox]')].find(x => x.parentElement.textContent.includes('Erledigt')); return !!(s.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING) && [...d.querySelectorAll('h3')].find(h => h.textContent === 'Fälligkeit').parentElement.contains(c); }));
  await box.click(); await p.waitForTimeout(800);
  t('Abhaken: Hinweis „Nach ‚Erledigt‘ verschoben“', (await p.getByRole('status').filter({ hasText: 'Nach „Erledigt“ verschoben' }).count()) === 1);
  let s = await state(); t('… Karte oben in „Erledigt“', s['Offen 2'].list === 'Erledigt' && s['Offen 2'].done && s['Offen 2'].top, JSON.stringify(s['Offen 2']));
  t('… Auswahl „Liste“ zeigt „Erledigt“, Zeitpunkt sichtbar', (await dlg.locator('select').evaluate(e => e.selectedOptions[0].text)) === 'Erledigt' && /^am /.test(await dlg.locator('label', { hasText: 'Erledigt' }).filter({ has: p.locator('input[type=checkbox]') }).locator('span').innerText()));
  await p.screenshot({ path: 'shots/erledigt-dialog.png' });
  await box.click(); await p.waitForTimeout(800);
  s = await state(); t('Häkchen entfernen: oben zurück in „Zu erledigen“', s['Offen 2'].list === 'Zu erledigen' && !s['Offen 2'].done && s['Offen 2'].top, JSON.stringify(s['Offen 2']));
  t('… Hinweis „Nach ‚Zu erledigen‘ verschoben“', (await p.getByRole('status').filter({ hasText: 'Nach „Zu erledigen“ verschoben' }).count()) === 1);
  await dlg.locator('select').selectOption({ label: 'Erledigt' }); await p.waitForTimeout(800);
  t('Auswahl „Liste“ = „Erledigt“ hakt ab', await box.isChecked() && (await state())['Offen 2'].done);
  await dlg.locator('select').selectOption({ label: 'In Arbeit' }); await p.waitForTimeout(800);
  t('… heraus: wieder offen', !(await box.isChecked()) && !(await state())['Offen 2'].done);
  const v = await axe(p); t(`axe Karten-Dialog: 0 Verstöße ${v}`, !v);
  await p.keyboard.press('Escape'); await p.waitForTimeout(400);

  // Menü „…“: Tastatur
  const btn = sec('In Arbeit').getByRole('button', { name: 'Aktionen für Liste „In Arbeit“' });
  await btn.focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  const menu = p.getByRole('menu');
  const focused = () => p.evaluate(() => [document.activeElement.getAttribute('role'), document.activeElement.textContent]);
  t('Menü öffnet per Tastatur, Fokus auf der gewählten Sortierung („Eigene Reihenfolge“)', (await menu.count()) === 1 && JSON.stringify(await focused()) === JSON.stringify(['menuitemradio', 'Eigene Reihenfolge']) && (await btn.getAttribute('aria-expanded')) === 'true');
  for (let i = 0; i < 3; i++) await p.keyboard.press('ArrowDown');
  t('… Pfeil runter (nach den drei Sortierpunkten): „Als Endliste verwenden“', (await focused())[0] === 'menuitemcheckbox');
  await p.keyboard.press('ArrowDown'); t('… Pfeil runter: „Alle Karten archivieren …“ (Projektleitung, Liste mit Karten)', (await focused())[1].includes('Alle Karten archivieren'));
  await p.keyboard.press('ArrowDown'); t('… Pfeil runter: „Liste löschen …“', (await focused())[1].includes('Liste löschen'));
  await p.keyboard.press('ArrowDown'); t('… rundum zurück zum ersten', JSON.stringify(await focused()) === JSON.stringify(['menuitemradio', 'Eigene Reihenfolge']));
  const v2 = await axe(p); t(`axe Menü offen: 0 Verstöße ${v2}`, !v2);
  await p.screenshot({ path: 'shots/erledigt-menue.png' });
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  t('… Esc schließt, Fokus zurück am Knopf', (await menu.count()) === 0 && await btn.evaluate(e => e === document.activeElement));

  // Einschalten mit Rückfrage (Anzahl offener Karten)
  await btn.click(); await menu.getByRole('menuitemcheckbox', { name: /Als Endliste verwenden/ }).click(); await p.waitForTimeout(300);
  const ask = p.getByRole('alertdialog');
  t('Einschalten fragt mit der Zahl offener Karten', (await ask.innerText()).includes('Die 3 offenen Karten in dieser Liste werden als erledigt markiert'), await ask.innerText());
  await ask.getByRole('button', { name: 'Abbrechen' }).click(); await p.waitForTimeout(400);
  t('… Abbrechen ändert nichts', !(await a.get(`/api/boards/${bid}`).then(j)).lists.find(l => l.id === doing).done);
  await btn.click(); await menu.getByRole('menuitemcheckbox').click(); await p.getByRole('alertdialog').getByRole('button', { name: 'Verwenden' }).click(); await p.waitForTimeout(800);
  s = await state(); t('… Verwenden: Kennzeichen und Karten abgehakt', (await sec('In Arbeit').getByRole('img', { name: HINT }).count()) === 1 && s['In Arbeit 1'].done && s['In Arbeit 2'].done && s['Offen 2'].done);
  await btn.click(); t('… Menü zeigt den Zustand (aria-checked)', (await menu.getByRole('menuitemcheckbox').getAttribute('aria-checked')) === 'true');
  await menu.getByRole('menuitemcheckbox').click(); await p.waitForTimeout(800);
  t('Ausschalten ohne Rückfrage, Häkchen bleiben', (await p.getByRole('alertdialog').count()) === 0 && (await sec('In Arbeit').getByRole('img', { name: HINT }).count()) === 0 && (await state())['In Arbeit 1'].done);

  // Liste löschen über das Menü
  const tmp = (await a.post(`/api/boards/${bid}/lists`, { data: { name: 'Wegwerfliste' } }).then(j)).id; await p.waitForTimeout(1200);
  await sec('Wegwerfliste').getByRole('button', { name: /Aktionen für Liste/ }).click(); await menu.getByRole('menuitem', { name: /Liste löschen/ }).click();
  await p.getByRole('alertdialog').getByRole('button', { name: 'Löschen' }).click(); await p.waitForTimeout(800);
  t('Liste löschen über das Menü', !(await a.get(`/api/boards/${bid}`).then(j)).lists.some(l => l.id === tmp));
  await ctx.close();
}
{ // Handy: Reiter mit Kennzeichen, Menüknopf 44 px
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  const tab = p.getByRole('tab', { name: /Endliste/ });
  t('Handy: Reiter „Erledigt“ mit Kennzeichen (kurzer Name)', (await tab.count()) === 1 && (await tab.innerText()).includes('Erledigt'));
  const mb = await p.getByRole('button', { name: /Aktionen für Liste/ }).first().boundingBox();
  t('Handy: Menüknopf mindestens 44 px', mb.width >= 44 && mb.height >= 44, JSON.stringify(mb));
  const v = await axe(p); t(`axe Handy: 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/erledigt-Handy.png' }); await ctx.close();
}
{ // Betrachter sieht das Kennzeichen, aber kein Menü
  const m = await a.get(`/api/boards/${bid}`).then(j);
  const bob = (await (await api('bob.json')).get('/api/me').then(j)).id;
  await a.post(`/api/boards/${bid}/members`, { data: { userId: bob, role: 'viewer' } });
  const ctx = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  t('Betrachter: Kennzeichen sichtbar, Listenmenü nur mit Sortieren (ohne Endliste und Löschen)', (await p.getByRole('img', { name: HINT }).count()) === 1 && await (async () => {
    await p.getByRole('button', { name: /Aktionen für Liste/ }).first().click(); await p.waitForTimeout(300); const mm = p.getByRole('menu');
    const r = (await mm.getByRole('menuitemradio').count()) === 3 && (await mm.getByRole('menuitemcheckbox').count()) === 0 && (await mm.getByRole('menuitem').count()) === 0; await p.keyboard.press('Escape'); return r; })(), String(m.lists.length));
  await ctx.close();
}
await a.delete(`/api/boards/${bid}`); await b.close(); console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
