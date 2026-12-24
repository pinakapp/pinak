// Archiv: Karte archivieren ohne Rückfrage mit „Rückgängig“ (alte Stelle), Eintrag „Archiv (n)“ im Filter,
// Dialog „Archiv“ (Suche, Liste, Karte öffnen und zurück ins Archiv, Zurückholen), archivierte Karte nur lesbar mit Band, Kommentare geschlossen,
// „Alle Karten archivieren …“ nur für die Projektleitung (Rückfrage nennt auch vom Filter ausgeblendete), „Rückgängig“ und „Alle zurückholen …“,
// „Archiv dieser Liste“, Liste löschen nennt das Archiv, Link ?karte= auf eine archivierte Karte, Betrachter ohne Knöpfe, Zurück-Taste, Handy; axe
import { execSync } from 'node:child_process';
import { AxeBuilder } from '@axe-core/playwright';
import { launch, login, BASE, api, projectOf, quiet, track, until } from './lib.mjs';
const b = await launch({ de: true });
{ const x = await login(b, 'dora', {}, []); await x.ctx.storageState({ path: 'dora.json' }); await x.ctx.close(); } // Betrachterin (ohne Gruppe)
const a = await api('alice.json'), bo = await api('bob.json'), j = r => r.json();
const [bob, dora] = [await bo.get('/api/me').then(j), await (await api('dora.json')).get('/api/me').then(j)];
const bid = (await a.post('/api/boards', { data: { name: 'Archiv-Test', projectId: await projectOf(a) } }).then(j)).id;
await a.post(`/api/boards/${bid}/members`, { data: { userId: bob.id, role: 'editor' } });
await a.post(`/api/boards/${bid}/members`, { data: { userId: dora.id, role: 'viewer' } });
const [todo, , done] = (await a.get(`/api/boards/${bid}`).then(j)).lists.map(l => l.id);
const add = async (l, t) => (await a.post(`/api/lists/${l}/cards`, { data: { title: t } }).then(j)).id;
const kranich = await add(todo, 'Kranich'); await add(todo, 'Bleibt da'); await add(todo, 'Auch da');
for (const n of ['Fertig eins', 'Fertig zwei', 'Fertig drei']) await add(done, n);
await a.post(`/api/cards/${kranich}/comments`, { data: { body: 'Kranich ist gelandet' } });
const board = () => a.get(`/api/boards/${bid}`).then(j);
const order = async l => (await board()).cards.filter(c => c.listId === l).sort((x, y) => x.pos - y.pos).map(c => c.title).join(',');
const archivedAt = async id => (await a.get(`/api/cards/${id}`).then(j)).card.archivedAt ?? null;
const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const page = async (who, opts = {}) => { const ctx = await b.newContext({ storageState: who, locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 }, ...opts }); const p = await ctx.newPage(); track(p); await p.goto(`${BASE}/b/${bid}`); await quiet(p); return { ctx, p }; };
const listOf = (p, name) => p.locator('section[data-list]', { has: p.locator('h2', { hasText: name }) });

{ // Bearbeiter am Desktop: archivieren, Rückgängig, Filter, Dialog, Karte nur lesbar, zurück ins Archiv, Zurückholen
  const { ctx, p } = await page('bob.json');
  await p.getByText('Kranich', { exact: true }).click(); await quiet(p);
  const dlg = p.getByRole('dialog', { name: 'Kranich' });
  await dlg.getByRole('button', { name: 'Archivieren' }).click(); await quiet(p);
  t('Archivieren: keine Rückfrage, Dialog zu', (await p.getByRole('alertdialog').count()) === 0 && (await p.getByRole('dialog').count()) === 0);
  const st = p.getByRole('status').filter({ hasText: 'Karte archiviert' });
  t('… Hinweis mit „Rückgängig“, Karte weg (Board und Server)', (await st.getByRole('button', { name: 'Rückgängig' }).count()) === 1 && (await p.getByText('Kranich', { exact: true }).count()) === 0 && !!(await archivedAt(kranich)));
  await st.getByRole('button', { name: 'Rückgängig' }).click(); // Playwright meldet diese Anfrage aus der Warteschlange nie als fertig (wie POST …/cards): until statt quiet, danach neu laden
  t('Rückgängig: wieder an der alten Stelle (oben)', await until(async () => (await order(todo)) === 'Kranich,Bleibt da,Auch da' && !(await archivedAt(kranich))), await order(todo));
  t('… auch im Board sichtbar', await until(async () => (await listOf(p, 'Zu erledigen').getByText('Kranich', { exact: true }).count()) === 1));
  await p.reload(); await quiet(p);
  t('ohne Archiv: kein Eintrag im Filter', await (async () => { await p.getByRole('button', { name: /^Filter/ }).click(); await quiet(p); const n = await p.getByRole('dialog', { name: 'Filter' }).getByRole('button', { name: /^Archiv/ }).count(); await p.keyboard.press('Escape'); return n === 0; })());

  await bo.post(`/api/cards/${kranich}/archive`); await until(async () => (await p.getByText('Kranich', { exact: true }).count()) === 0);
  await p.getByRole('button', { name: /^Filter/ }).click(); await quiet(p);
  const entry = p.getByRole('dialog', { name: 'Filter' }).getByRole('button', { name: 'Archiv (1)' });
  t('Filter: Eintrag „Archiv (1)“', (await entry.count()) === 1);
  await entry.click(); await quiet(p);
  const arch = p.getByRole('dialog', { name: 'Archiv' });
  const row = arch.getByRole('listitem').filter({ hasText: 'Kranich' });
  t('Dialog „Archiv“: Karte mit Herkunft und Person', /aus „Zu erledigen“ · archiviert von mir am \d+\. \w+\.?/.test(await row.innerText()), await row.innerText());
  t('… Zurückholen und Löschen für Bearbeiter, keine letzte Massenaktion', (await row.getByRole('button', { name: 'Zurückholen: Kranich' }).count()) === 1 && (await row.getByRole('button', { name: 'Löschen: Kranich' }).count()) === 1 && (await arch.getByText('Zuletzt archiviert:').count()) === 0);
  await arch.getByRole('searchbox', { name: 'Im Archiv suchen' }).fill('gibtsnicht'); await quiet(p, { idle: 400 });
  t('… Suche ohne Treffer', (await arch.getByText('Keine archivierte Karte passt zur Suche.').count()) === 1);
  await arch.getByRole('searchbox', { name: 'Im Archiv suchen' }).fill('gelandet'); await quiet(p, { idle: 400 });
  t('… Suche findet auch über den Kommentar', (await arch.getByRole('listitem').filter({ hasText: 'Kranich' }).count()) === 1);
  let v = await axe(p); t(`axe Archiv (Bearbeiter): 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/archiv-dialog.png' });

  await row.getByRole('button', { name: 'Kranich', exact: true }).click(); await quiet(p);
  const card = p.getByRole('dialog', { name: 'Kranich' });
  t('Karte aus dem Archiv öffnen: Archiv ausgeblendet, Karte offen', (await card.count()) === 1 && (await arch.count()) === 0);
  const band = card.getByRole('status').filter({ hasText: /Archiviert am \d+\. \w+\.? \d{4} von mir/ });
  t('… Band „Archiviert am … von mir“ mit Zurückholen und Löschen', (await band.count()) === 1 && (await band.getByRole('button', { name: 'Zurückholen' }).count()) === 1 && (await band.getByRole('button', { name: 'Löschen' }).count()) === 1);
  t('… nur lesbar: Erledigt, Fälligkeit gesperrt, kein „Archivieren“/„Karte löschen“ unten', await card.getByRole('checkbox', { name: 'Erledigt' }).isDisabled() && await card.getByRole('button', { name: /^Fälligkeit/ }).isDisabled() && (await card.getByRole('button', { name: 'Archivieren' }).count()) === 0 && (await card.getByRole('button', { name: 'Karte löschen' }).count()) === 0);
  t('… Kommentare geschlossen (Hinweis, kein Eingabefeld), vorhandener lesbar', (await card.getByText('Kommentare sind bei archivierten Karten geschlossen.').count()) === 1 && (await card.getByRole('textbox', { name: 'Kommentar schreiben' }).count()) === 0 && (await card.getByText('Kranich ist gelandet').count()) === 1);
  v = await axe(p); t(`axe archivierte Karte: 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/archiv-karte.png' });
  await p.keyboard.press('Escape'); await quiet(p);
  t('Karte schließen: zurück im Archiv, Fokus auf der Karte', (await arch.count()) === 1 && await until(async () => (await p.evaluate(() => document.activeElement?.textContent)) === 'Kranich'), await p.evaluate(() => document.activeElement?.outerHTML));
  await p.goBack(); await quiet(p);
  t('Zurück-Taste schließt das Archiv', (await arch.count()) === 0);
  await p.getByRole('button', { name: /^Filter/ }).click(); await p.getByRole('dialog', { name: 'Filter' }).getByRole('button', { name: 'Archiv (1)' }).click(); await quiet(p);
  await arch.getByRole('button', { name: 'Zurückholen: Kranich' }).click(); await quiet(p);
  const back = p.getByRole('status').filter({ hasText: '„Kranich“ in „Zu erledigen“ zurückgeholt' });
  t('Zurückholen: Hinweis mit „Karte öffnen“, Archiv leer, oben in der Liste', (await back.getByRole('button', { name: 'Karte öffnen' }).count()) === 1 && (await arch.getByText(/Im Archiv liegen keine Karten/).count()) === 1 && (await order(todo)).startsWith('Kranich'));
  await back.getByRole('button', { name: 'Karte öffnen' }).click(); await quiet(p);
  t('… „Karte öffnen“: Archiv zu, Karte offen und änderbar', (await arch.count()) === 0 && (await card.getByRole('button', { name: 'Archivieren' }).count()) === 1);
  await p.keyboard.press('Escape'); await quiet(p);
  await listOf(p, 'Erledigt').getByRole('button', { name: 'Aktionen für Liste „Erledigt“' }).click(); await quiet(p);
  t('Bearbeiter: kein „Alle Karten archivieren …“', (await p.getByRole('menuitem', { name: 'Alle Karten archivieren …' }).count()) === 0);
  await p.keyboard.press('Escape');
  await ctx.close();
}

{ // Projektleitung: ganze Liste archivieren (Filter blendet eine aus), Rückgängig, „Archiv dieser Liste“, „Alle zurückholen …“, Liste löschen
  const { ctx, p } = await page('alice.json');
  await p.getByRole('button', { name: /^Filter/ }).click(); await p.getByRole('dialog', { name: 'Filter' }).getByRole('textbox', { name: 'Karten durchsuchen' }).fill('eins'); await p.keyboard.press('Escape'); await quiet(p);
  await listOf(p, 'Erledigt').getByRole('button', { name: 'Aktionen für Liste „Erledigt“' }).click(); await quiet(p);
  await p.getByRole('menuitem', { name: 'Alle Karten archivieren …' }).click(); await quiet(p);
  const ask = p.getByRole('alertdialog');
  t('Rückfrage mit Zahl, nennt die vom Filter ausgeblendeten', /3 Karten archivieren\?/.test(await ask.innerText()) && (await ask.innerText()).includes('Darunter sind 2 Karten, die der Filter gerade ausblendet.'), await ask.innerText());
  await p.screenshot({ path: 'shots/archiv-rueckfrage.png' });
  await ask.getByRole('button', { name: 'Archivieren' }).click(); await quiet(p);
  const st = p.getByRole('status').filter({ hasText: '3 Karten archiviert' });
  t('… Hinweis mit „Rückgängig“, Liste leer', (await st.getByRole('button', { name: 'Rückgängig' }).count()) === 1 && (await order(done)) === '');
  await st.getByRole('button', { name: 'Rückgängig' }).click(); await quiet(p);
  t('Rückgängig: alle drei wieder da, in alter Reihenfolge', await until(async () => (await order(done)) === 'Fertig eins,Fertig zwei,Fertig drei'), await order(done));
  await p.getByRole('button', { name: /^Filter/ }).click(); await p.getByRole('dialog', { name: 'Filter' }).getByRole('button', { name: 'Zurücksetzen' }).click(); await p.keyboard.press('Escape'); await quiet(p);
  await a.post(`/api/lists/${done}/archive`); await until(async () => (await listOf(p, 'Erledigt').getByText(/^Fertig/).count()) === 0);
  await listOf(p, 'Erledigt').getByRole('button', { name: 'Aktionen für Liste „Erledigt“' }).click(); await quiet(p);
  await p.getByRole('menuitem', { name: /Archiv dieser Liste/ }).click(); await quiet(p);
  const arch = p.getByRole('dialog', { name: 'Archiv' });
  t('„Archiv dieser Liste“: Liste vorgewählt, drei Karten', (await arch.getByRole('combobox', { name: 'Liste' }).inputValue()) === done && (await arch.getByRole('listitem').count()) === 3);
  const lb = arch.getByText(/Zuletzt archiviert: 3 Karten aus „Erledigt“, von mir am/);
  t('… letzte Massenaktion mit „Alle zurückholen …“', (await lb.count()) === 1 && (await arch.getByRole('button', { name: 'Alle zurückholen …' }).count()) === 1);
  const v = await axe(p); t(`axe Archiv (Projektleitung): 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/archiv-leitung.png' });
  await arch.getByRole('button', { name: 'Alle zurückholen …' }).click(); await quiet(p);
  t('… Rückfrage mit Zahl und Liste', (await p.getByRole('alertdialog').innerText()).includes('3 Karten zurückholen? Sie kommen an ihre alte Stelle in „Erledigt“.'), await p.getByRole('alertdialog').innerText());
  await p.getByRole('alertdialog').getByRole('button', { name: 'Zurückholen' }).click(); await quiet(p);
  t('… alle drei zurück, Hinweis', (await p.getByRole('status').filter({ hasText: '3 Karten zurückgeholt' }).count()) === 1 && (await order(done)) === 'Fertig eins,Fertig zwei,Fertig drei');
  await p.keyboard.press('Escape'); await quiet(p);
  const one = (await board()).cards.find(c => c.title === 'Fertig drei').id;
  await a.post(`/api/cards/${one}/archive`); await quiet(p);
  await listOf(p, 'Erledigt').getByRole('button', { name: 'Aktionen für Liste „Erledigt“' }).click(); await quiet(p);
  await p.getByRole('menuitem', { name: /Liste löschen/ }).click(); await quiet(p);
  t('Liste löschen: Rückfrage nennt das Archiv', (await p.getByRole('alertdialog').innerText()).includes('Die archivierte Karte der Liste bleibt im Archiv.'), await p.getByRole('alertdialog').innerText());
  await p.getByRole('alertdialog').getByRole('button', { name: 'Abbrechen' }).click();
  await ctx.close();
  // Link auf eine archivierte Karte: öffnet sie nur lesend (vorher schloss das Board Karten, die nicht im Board stehen)
  const c2 = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } }); const q = await c2.newPage(); track(q);
  await q.goto(`${BASE}/b/${bid}?karte=${one}`); await quiet(q);
  t('Link ?karte= auf eine archivierte Karte: offen, mit Band', await until(async () => (await q.getByRole('dialog', { name: 'Fertig drei' }).getByRole('status').filter({ hasText: /Archiviert am/ }).count()) === 1));
  await c2.close();
}

{ // Betrachterin: Archiv und Karte ohne Knöpfe
  const { ctx, p } = await page('dora.json');
  await p.getByRole('button', { name: /^Filter/ }).click(); await p.getByRole('dialog', { name: 'Filter' }).getByRole('button', { name: 'Archiv (1)' }).click(); await quiet(p);
  const arch = p.getByRole('dialog', { name: 'Archiv' });
  t('Betrachterin: Archiv ohne Zurückholen/Löschen', (await arch.getByRole('listitem').count()) === 1 && (await arch.getByRole('button', { name: /Zurückholen|Löschen/ }).count()) === 0);
  await arch.getByRole('button', { name: 'Fertig drei', exact: true }).click(); await quiet(p);
  const band = p.getByRole('dialog', { name: 'Fertig drei' }).getByRole('status').filter({ hasText: /Archiviert am .* von Alice/ });
  t('… Band ohne Knöpfe', (await band.count()) === 1 && (await band.getByRole('button').count()) === 0);
  await ctx.close();
}

{ // Handy (Bearbeiter): Eintrag im Filter-Sheet, Archiv als Vollbild
  const { ctx, p } = await page('bob.json', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await p.getByRole('button', { name: /^Filter/ }).click(); await quiet(p);
  const entry = p.getByRole('dialog', { name: 'Filter' }).getByRole('button', { name: 'Archiv (1)' });
  await entry.scrollIntoViewIfNeeded(); t('Handy: Eintrag im Filter, 44 px hoch', (await entry.boundingBox()).height >= 44);
  await entry.click(); await quiet(p);
  const arch = p.getByRole('dialog', { name: 'Archiv' }), box = await arch.boundingBox();
  t('… Archiv als Vollbild', box.width >= 389 && box.height >= 800);
  t('… Knöpfe 44 px', (await arch.getByRole('button', { name: 'Zurückholen: Fertig drei' }).boundingBox()).height >= 44);
  const v = await axe(p); t(`axe Archiv am Handy: 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/archiv-handy.png' });
  await ctx.close();
}

{ // Automatisch archivieren (Projektleitung): Einstellung in „Board verwalten“ → Board, Rückfrage mit Zahl, Karte weg, „automatisch“ im Archiv und im Verlauf
  const sql = q => execSync(`docker compose -f ../compose.dev.yml exec -T db psql -U pinak -q -c "${q}"`, { stdio: 'pipe' });
  const old = await add(todo, 'Lange erledigt');
  sql(`UPDATE cards SET due_done=true, done_at=now()-interval '40 days' WHERE id='${old}'`);
  const { ctx, p } = await page('alice.json');
  await p.getByRole('button', { name: 'Board verwalten' }).click(); await quiet(p);
  const dlg = p.getByRole('dialog', { name: 'Board verwalten' }), sel = dlg.getByRole('combobox', { name: 'Erledigte Karten automatisch archivieren' });
  t('Reiter Board: Auswahl „Nie“', (await sel.inputValue()) === '');
  let v = await axe(p); t(`axe Board verwalten mit Abschnitt Archiv: 0 Verstöße ${v}`, !v);
  await sel.selectOption({ label: 'nach 30 Tagen' }); await quiet(p);
  const ask = p.getByRole('alertdialog');
  t('Einschalten: Rückfrage mit Zahl', /Eine Karte jetzt archivieren\?/.test(await ask.innerText()) && (await ask.innerText()).includes('seit mehr als 30 Tagen erledigt'), await ask.innerText());
  await p.screenshot({ path: 'shots/archiv-automatik-rueckfrage.png' });
  await ask.getByRole('button', { name: 'Archivieren' }).click(); await quiet(p);
  t('… eingeschaltet, Hinweis, Karte im Archiv', (await p.getByRole('status').filter({ hasText: 'Automatisches Archivieren eingeschaltet' }).count()) === 1 && await until(async () => !!(await archivedAt(old))) && (await board()).board.archiveDays === 30);
  await p.screenshot({ path: 'shots/archiv-automatik.png' });
  await p.keyboard.press('Escape'); await quiet(p);
  await p.getByRole('button', { name: /^Filter/ }).click(); await p.getByRole('dialog', { name: 'Filter' }).getByRole('button', { name: /^Archiv \(/ }).click(); await quiet(p);
  const arch = p.getByRole('dialog', { name: 'Archiv' }), row = arch.getByRole('listitem').filter({ hasText: 'Lange erledigt' });
  t('Archiv: „automatisch archiviert am …“', /automatisch archiviert am/.test(await row.innerText()), await row.innerText());
  await row.getByRole('button', { name: 'Erledigt: Lange erledigt', exact: true }).click(); await quiet(p); // erledigte Karte: Name beginnt mit „Erledigt:“ (sr-only)
  const card = p.getByRole('dialog', { name: 'Lange erledigt' });
  t('… Band „Automatisch archiviert am …“', (await card.getByRole('status').filter({ hasText: /^Automatisch archiviert am/ }).count()) === 1);
  await card.getByRole('tab', { name: 'Verlauf' }).click(); await quiet(p);
  t('… Verlauf ohne Person: „Automatisch archiviert, erledigt seit mehr als 30 Tagen“', (await card.getByText('Automatisch archiviert, erledigt seit mehr als 30 Tagen').count()) === 1);
  await ctx.close();
  await a.patch(`/api/boards/${bid}`, { data: { archiveDays: null } });
}

await a.delete(`/api/boards/${bid}`);
await b.close();
console.log(fails ? `${fails} FEHLER` : 'alle ok'); process.exit(fails ? 1 : 0);
