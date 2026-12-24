// Mehrfachauswahl: Strg/⌘ + Klick, Umschalt + Klick und Taste X wählen aus/ab, Esc hebt auf, Knopf „Karten auswählen“
// (Auswahlmodus, Klick wählt statt zu öffnen), Leiste mit Verschieben, Zuordnen (gebündelte Benachrichtigung), Fälligkeit, Archivieren und Löschen mit „Rückgängig“,
// Filter hebt die Auswahl auf, Betrachter ohne Auswahl, Handy (Tippen, „Fertig“, Zurück-Taste), Verschieben offline über die Warteschlange; axe mit offener Leiste
import { AxeBuilder } from '@axe-core/playwright';
import { launch, login, BASE, api, projectOf, quiet, track, until } from './lib.mjs';
const b = await launch({ de: true });
{ const x = await login(b, 'dora', {}, []); await x.ctx.storageState({ path: 'dora.json' }); await x.ctx.close(); } // Betrachterin (ohne Gruppe)
const a = await api('alice.json'), bo = await api('bob.json'), j = r => r.json();
const [alice, bob, dora] = [await a.get('/api/me').then(j), await bo.get('/api/me').then(j), await (await api('dora.json')).get('/api/me').then(j)];
const bid = (await a.post('/api/boards', { data: { name: 'Auswahl-Test', projectId: await projectOf(a) } }).then(j)).id;
await a.post(`/api/boards/${bid}/members`, { data: { userId: bob.id, role: 'editor' } });
await a.post(`/api/boards/${bid}/members`, { data: { userId: dora.id, role: 'viewer' } });
const [todo, doing, done] = (await a.get(`/api/boards/${bid}`).then(j)).lists.map(l => l.id);
const add = async (l, t) => (await a.post(`/api/lists/${l}/cards`, { data: { title: t } }).then(j)).id;
const ids = {}; for (const n of ['Amsel', 'Buchfink', 'Dohle']) ids[n] = await add(todo, n); ids.Elster = await add(doing, 'Elster');
const board = () => a.get(`/api/boards/${bid}`).then(j);
const where = async n => (await board()).cards.find(c => c.id === ids[n]) ?? null;
const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const page = async (who, opts = {}) => { const ctx = await b.newContext({ storageState: who, locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 }, ...opts }); const p = await ctx.newPage(); track(p); await p.goto(`${BASE}/b/${bid}`); await quiet(p); return { ctx, p }; };
const card = (p, n) => p.locator('[role=group][aria-roledescription]', { hasText: n }).first();
const bar = p => p.getByRole('toolbar', { name: 'Aktionen für die ausgewählten Karten' });
const status = (p, text) => p.getByRole('status').filter({ hasText: text });
// nach einer Sammelaktion meldet Playwright die Anfrage aus der Warteschlange nie als fertig (wie POST …/cards): dort auf das Erwartete warten statt quiet
const shows = (l, n = 1) => until(async () => (await l.count()) === n);

{ // Bearbeiter am Desktop
  const { ctx, p } = await page('bob.json');
  await card(p, 'Amsel').click({ modifiers: ['Control'] }); await card(p, 'Buchfink').click({ modifiers: ['Meta'] }); await quiet(p);
  t('Strg/⌘ + Klick: zwei ausgewählt, Leiste mit Zahl, kein Kartendialog', (await bar(p).innerText()).startsWith('2 Karten ausgewählt') && (await p.getByRole('dialog').count()) === 0, await bar(p).innerText().catch(() => '-'));
  t('… Karten heißen „…, ausgewählt“', (await p.getByRole('group', { name: 'Amsel, ausgewählt' }).count()) === 1);
  await card(p, 'Dohle').click({ modifiers: ['Shift'] }); await quiet(p);
  t('Umschalt + Klick wählt einzeln dazu (kein Bereich)', (await bar(p).innerText()).startsWith('3 Karten'));
  await card(p, 'Dohle').click({ modifiers: ['Control'] }); await quiet(p);
  t('… erneut: abgewählt', (await bar(p).innerText()).startsWith('2 Karten'));
  await card(p, 'Elster').focus(); await p.keyboard.press('x'); await quiet(p);
  t('Taste X auf der fokussierten Karte wählt aus', (await bar(p).innerText()).startsWith('3 Karten'));
  let v = await axe(p); t(`axe mit offener Leiste: 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/auswahl-desktop.png' });
  await p.keyboard.press('Escape'); await quiet(p);
  t('Esc hebt die Auswahl auf', (await bar(p).count()) === 0);
  await card(p, 'Amsel').click(); await quiet(p);
  t('ohne Auswahl öffnet ein Klick weiter die Karte', (await p.getByRole('dialog', { name: 'Amsel' }).count()) === 1);
  await p.keyboard.press('Escape'); await quiet(p);

  // Verschieben: ans Ende der Zielliste, Toast
  await card(p, 'Amsel').click({ modifiers: ['Control'] }); await card(p, 'Elster').click({ modifiers: ['Control'] });
  await bar(p).getByRole('button', { name: 'Verschieben …' }).click(); await quiet(p);
  const ask = p.getByRole('alertdialog');
  t('Verschieben fragt nach der Liste', (await ask.getByText('2 Karten verschieben').count()) === 1 && (await ask.getByRole('button', { name: 'Erledigt' }).count()) === 1);
  await ask.getByRole('button', { name: 'Erledigt' }).click();
  t('… beide auf dem Server in „Erledigt“', await until(async () => (await where('Amsel'))?.listId === done && (await where('Elster'))?.listId === done));
  t('… Hinweis „2 Karten nach „Erledigt“ verschoben“, Auswahl bleibt', (await status(p, '2 Karten nach „Erledigt“ verschoben').count()) === 1 && (await bar(p).innerText()).startsWith('2 Karten'));

  // Zuordnen: Zustand je Person, ein Klick ordnet allen zu, eine gebündelte Meldung bei alice
  await bar(p).getByRole('button', { name: 'Zuordnen …' }).click();
  const dlg = p.getByRole('dialog', { name: '2 Karten zuordnen' }); await shows(dlg);
  t('Zuordnen: Dialog mit allen Personen außer Dienstkonten, alice „bei keiner“', (await dlg.getByRole('button', { name: /Alice/ }).getAttribute('aria-pressed')) === 'false' && (await dlg.getByText('bei keiner').count()) >= 1);
  await dlg.getByRole('button', { name: /Alice/ }).click();
  t('… ein Klick: alice bei allen (Server)', await until(async () => (await where('Amsel'))?.memberIds.includes(alice.id) && (await where('Elster'))?.memberIds.includes(alice.id)));
  t('… Knopf zeigt „bei allen“', await until(async () => (await dlg.getByRole('button', { name: /Alice/ }).getAttribute('aria-pressed')) === 'true'));
  const notes = (await a.get('/api/notifications').then(j)).items.filter(n => n.kind === 'member' && [ids.Amsel, ids.Elster].includes(n.cardId) && !n.read);
  t('… alice bekommt eine Meldung für beide Karten (count 2)', notes.length === 1 && notes[0].count === 2, JSON.stringify(notes.map(n => n.count)));
  v = await axe(p); t(`axe Dialog „Zuordnen“: 0 Verstöße ${v}`, !v);
  await p.keyboard.press('Escape'); await shows(dlg, 0);
  t('Esc schließt erst den Dialog, die Auswahl bleibt', (await dlg.count()) === 0 && (await bar(p).count()) === 1);

  // Fälligkeit über die Datumsauswahl
  await bar(p).getByRole('button', { name: 'Fälligkeit …' }).click();
  const pick = p.getByRole('dialog', { name: 'Fälligkeit der ausgewählten Karten' }); await shows(pick);
  await pick.getByRole('button', { name: /^Morgen/ }).click(); await pick.getByRole('button', { name: 'Übernehmen' }).click();
  t('Fälligkeit: beide Karten auf dem Server', await until(async () => !!(await where('Amsel'))?.due && (await where('Amsel'))?.due === (await where('Elster'))?.due));
  await bar(p).getByRole('button', { name: 'Fälligkeit …' }).click(); await shows(pick);
  await pick.getByRole('button', { name: 'Entfernen' }).click();
  t('… „Entfernen“ nimmt sie bei allen weg', await until(async () => !(await where('Amsel'))?.due && !(await where('Elster'))?.due));

  // Archivieren und Löschen mit „Rückgängig“
  await bar(p).getByRole('button', { name: 'Archivieren' }).click();
  t('Archivieren: ohne Rückfrage, Auswahl aufgehoben, Karten weg', (await p.getByRole('alertdialog').count()) === 0 && (await bar(p).count()) === 0 && await until(async () => !(await where('Amsel')) && !(await where('Elster'))));
  await status(p, '2 Karten archiviert').getByRole('button', { name: 'Rückgängig' }).click();
  t('… Rückgängig: beide wieder im Board, in „Erledigt“', await until(async () => (await where('Amsel'))?.listId === done && (await where('Elster'))?.listId === done));
  await until(async () => (await card(p, 'Amsel').count()) === 1);
  await card(p, 'Amsel').click({ modifiers: ['Control'] }); await bar(p).getByRole('button', { name: 'Löschen' }).click();
  t('Löschen: Karte im Papierkorb', await until(async () => !(await where('Amsel'))) && (await status(p, '1 Karte in den Papierkorb gelegt').count()) === 1);
  await status(p, '1 Karte in den Papierkorb gelegt').getByRole('button', { name: 'Rückgängig' }).click();
  t('… Rückgängig: wieder da', await until(async () => !!(await where('Amsel'))));

  // Filter hebt die Auswahl auf
  await until(async () => (await card(p, 'Buchfink').count()) === 1);
  await card(p, 'Buchfink').click({ modifiers: ['Control'] }); await shows(bar(p));
  await p.getByRole('button', { name: /^Filter/ }).click();
  const fq = p.getByRole('dialog', { name: 'Filter' }).getByRole('textbox', { name: 'Karten durchsuchen' }); await shows(fq);
  await fq.fill('Dohle');
  t('Filter geändert: Auswahl aufgehoben', await shows(bar(p), 0));
  await fq.fill(''); await p.keyboard.press('Escape'); await shows(fq, 0);

  // Auswahlmodus über den Knopf: Kästchen, ein Klick wählt statt zu öffnen
  const btn = p.getByRole('button', { name: 'Karten auswählen' });
  await btn.click(); await shows(bar(p));
  t('Knopf „Karten auswählen“: gedrückt, Leiste „Karten zum Auswählen antippen“', (await btn.getAttribute('aria-pressed')) === 'true' && (await bar(p).innerText()).startsWith('Karten zum Auswählen antippen'));
  await card(p, 'Dohle').click(); await until(async () => (await bar(p).innerText()).startsWith('1 Karte'));
  t('… Klick wählt aus, öffnet nicht', (await p.getByRole('dialog').count()) === 0 && (await bar(p).innerText()).startsWith('1 Karte ausgewählt'));
  t('… Karte bleibt bedienbar (nicht aria-disabled)', (await card(p, 'Dohle').getAttribute('aria-disabled')) === null);
  await bar(p).getByRole('button', { name: 'Auswahl aufheben' }).click(); await shows(bar(p), 0);
  t('„Auswahl aufheben“ beendet auch den Modus', (await bar(p).count()) === 0 && (await btn.getAttribute('aria-pressed')) === 'false');

  // Verschieben offline: sofort im Board, nach der Verbindung auf dem Server
  await ctx.setOffline(true);
  await card(p, 'Dohle').click({ modifiers: ['Control'] }); await bar(p).getByRole('button', { name: 'Verschieben …' }).click(); await shows(p.getByRole('alertdialog'));
  await p.getByRole('alertdialog').getByRole('button', { name: 'In Arbeit' }).click();
  t('offline: Karte sofort in „In Arbeit“, Server noch nicht', await until(async () => (await p.locator('section[data-list]', { has: p.locator('h2', { hasText: 'In Arbeit' }) }).getByText('Dohle', { exact: true }).count()) === 1) && (await where('Dohle'))?.listId === todo);
  await ctx.setOffline(false);
  t('… nach der Verbindung über die Warteschlange auf dem Server', await until(async () => (await where('Dohle'))?.listId === doing, 30000));
  await ctx.close();
}

{ // Betrachterin: kein Knopf, Strg + Klick öffnet die Karte
  const { ctx, p } = await page('dora.json');
  t('Betrachterin: kein Knopf „Karten auswählen“', (await p.getByRole('button', { name: 'Karten auswählen' }).count()) === 0);
  await card(p, 'Buchfink').click({ modifiers: ['Control'] }); await quiet(p);
  t('… Strg + Klick öffnet die Karte statt auszuwählen', (await bar(p).count()) === 0 && (await p.getByRole('dialog', { name: 'Buchfink' }).count()) === 1);
  await ctx.close();
}

{ // Handy: Auswahlmodus, Tippen, Leiste unten, „Fertig“, Zurück-Taste
  const { ctx, p } = await page('bob.json', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await p.getByRole('button', { name: 'Karten auswählen' }).tap(); await quiet(p);
  await card(p, 'Buchfink').tap(); await quiet(p);
  t('Handy: Tippen wählt aus, Leiste mit „Fertig“', (await bar(p).innerText()).startsWith('1 Karte ausgewählt') && (await bar(p).getByRole('button', { name: 'Fertig' }).count()) === 1 && (await p.getByRole('dialog').count()) === 0);
  const box = await bar(p).getByRole('button', { name: 'Archivieren' }).boundingBox();
  t('… Knöpfe mindestens 44 px hoch', !!box && box.height >= 44, JSON.stringify(box));
  await p.screenshot({ path: 'shots/auswahl-handy.png' });
  await p.goBack(); await quiet(p);
  t('… Zurück-Taste beendet die Auswahl, Board bleibt offen', (await bar(p).count()) === 0 && p.url().includes(`/b/${bid}`));
  await p.getByRole('button', { name: 'Karten auswählen' }).tap(); await card(p, 'Buchfink').tap();
  await bar(p).getByRole('button', { name: 'Fertig' }).tap(); await quiet(p);
  t('… „Fertig“ beendet den Modus', (await bar(p).count()) === 0 && (await p.getByRole('button', { name: 'Karten auswählen' }).getAttribute('aria-pressed')) === 'false');
  await ctx.close();
}

await a.delete(`/api/boards/${bid}`);
await b.close();
console.log(fails ? `${fails} FEHLER` : 'alle ok'); process.exit(fails ? 1 : 0);
