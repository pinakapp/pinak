// Sortierung einer Liste nur für mich: Menü „…“ für alle (Bearbeiter ohne Endliste/Löschen), Reihenfolge nach Fälligkeit auf- und absteigend,
// Karten ohne Fälligkeit am Ende, Kennzeichen im Listenkopf und im Handy-Reiter, bleibt nach dem Neuladen, gilt nur für die Person,
// Ziehen innerhalb einer sortierten Liste ändert nichts (Hinweis), Hineinziehen klappt; Desktop und Handy, axe
import { launch, BASE, api, projectOf, layerGone } from './lib.mjs';
import { AxeBuilder } from '@axe-core/playwright';
const a = await api('alice.json'), bo = await api('bob.json');
const j = async r => { if (!r.ok()) throw new Error(`${r.url()} ${r.status()}`); return r.status() === 204 ? null : r.json(); };
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const axe = async (p, name) => { const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(); t(`${name}: axe 0 Verstöße`, r.violations.length === 0, r.violations.map(v => `${v.id}×${v.nodes.length}`).join(', ')); };
const H = 36e5, iso = h => new Date(Date.now() + h * H).toISOString();
const board = await a.post('/api/boards', { data: { name: 'Sortier-Test', projectId: await projectOf(a) } }).then(j), bid = board.id;
try {
  await a.post(`/api/boards/${bid}/members`, { data: { email: 'bob@test.local', role: 'editor' } }).then(j);
  const L1 = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].id, L2 = (await a.post(`/api/boards/${bid}/lists`, { data: { name: 'Andere Liste' } }).then(j)).id;
  const ids = {};
  // eigene Reihenfolge: Ohne A, In 5 Tagen, Ohne B, Morgen, Gestern
  for (const [l, title, h] of [[L1, 'Ohne A'], [L1, 'In 5 Tagen', 120], [L1, 'Ohne B'], [L1, 'Morgen', 24], [L1, 'Gestern', -24], [L2, 'In 2 Tagen', 48]]) {
    const c = await a.post(`/api/lists/${l}/cards`, { data: { title } }).then(j); ids[title] = c.id;
    if (h) await a.patch(`/api/cards/${c.id}`, { data: { due: iso(h) } }).then(j);
  }
  const L1name = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].name;
  const sec = p => p.locator('section[data-list]').first();
  const shown = p => sec(p).locator('[role=group][aria-label]').evaluateAll(es => es.map(e => e.getAttribute('aria-label')));
  const stored = async () => (await a.get(`/api/boards/${bid}`).then(j)).cards.filter(c => c.listId === L1).sort((x, y) => x.pos - y.pos).map(c => c.title);
  const OWN = ['Ohne A', 'In 5 Tagen', 'Ohne B', 'Morgen', 'Gestern'], ASC = ['Gestern', 'Morgen', 'In 5 Tagen', 'Ohne A', 'Ohne B'], DESC = ['In 5 Tagen', 'Morgen', 'Gestern', 'Ohne A', 'Ohne B'];
  const menu = async p => { await sec(p).getByRole('button', { name: `Aktionen für Liste „${L1name}“` }).click(); await p.waitForTimeout(300); return p.getByRole('menu'); };
  const pick = async (p, name) => { const m = await menu(p); await m.getByRole('menuitemradio', { name }).click(); await p.waitForTimeout(800); };

  console.log('== Desktop, Projektleitung');
  { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1280, height: 900 } }), p = await ctx.newPage();
    await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
    t('Ausgangslage: eigene Reihenfolge', JSON.stringify(await shown(p)) === JSON.stringify(OWN), (await shown(p)).join(' | '));
    const m = await menu(p);
    t('Menü: Gruppe „Sortieren“ mit drei Auswahlpunkten, „Eigene Reihenfolge“ gewählt und fokussiert', await m.getByRole('group', { name: 'Sortieren' }).count() === 1 && await m.getByRole('menuitemradio').count() === 3
      && await m.getByRole('menuitemradio', { name: 'Eigene Reihenfolge' }).getAttribute('aria-checked') === 'true' && await p.evaluate(() => document.activeElement?.textContent) === 'Eigene Reihenfolge');
    t('… für die Projektleitung darunter Endliste und Löschen', await m.getByRole('menuitemcheckbox', { name: /Als Endliste verwenden/ }).count() === 1 && await m.getByRole('menuitem', { name: /Liste löschen/ }).count() === 1);
    await axe(p, 'Listenmenü mit Sortieren (Desktop)');
    await p.keyboard.press('Escape');
    await pick(p, 'Fälligkeit: früheste zuerst');
    t('früheste zuerst: nach Datum, ohne Fälligkeit am Ende (in eigener Reihenfolge)', JSON.stringify(await shown(p)) === JSON.stringify(ASC), (await shown(p)).join(' | '));
    t('… Kennzeichen im Listenkopf', await sec(p).getByRole('img', { name: 'Nach Fälligkeit sortiert (früheste zuerst)' }).count() === 1);
    t('… gespeicherte Reihenfolge unverändert', JSON.stringify(await stored()) === JSON.stringify(OWN));
    t('… Menü öffnet mit der gewählten Sortierung im Fokus', await (async () => { await menu(p); const f = await p.evaluate(() => document.activeElement?.textContent); await p.keyboard.press('Escape'); await layerGone(p); return f === 'Fälligkeit: früheste zuerst'; })());
    await p.reload(); await p.waitForTimeout(1500);
    t('… bleibt nach dem Neuladen', JSON.stringify(await shown(p)) === JSON.stringify(ASC), (await shown(p)).join(' | '));
    await pick(p, 'Fälligkeit: späteste zuerst');
    t('späteste zuerst: ohne Fälligkeit trotzdem am Ende', JSON.stringify(await shown(p)) === JSON.stringify(DESC), (await shown(p)).join(' | '));
    await axe(p, 'Board mit sortierter Liste (Desktop)');
    // Ziehen innerhalb der sortierten Liste: nichts ändert sich, Hinweis
    const rect = n => sec(p).getByRole('group', { name: n }).boundingBox();
    const drag = async (from, to, frac = 0.5) => { const f = await from, g = await to; const x0 = f.x + f.width / 2, y0 = f.y + f.height / 2, x1 = g.x + g.width / 2, y1 = g.y + g.height * frac;
      await p.mouse.move(x0, y0); await p.mouse.down(); for (let i = 1; i <= 16; i++) { await p.mouse.move(x0 + (x1 - x0) * i / 16, y0 + (y1 - y0) * i / 16); await p.waitForTimeout(20); } await p.waitForTimeout(200); await p.mouse.up(); await p.waitForTimeout(900); };
    await drag(rect('Ohne B'), rect('In 5 Tagen'), 0.3);
    t('Ziehen innerhalb der sortierten Liste: Reihenfolge bleibt (Anzeige und gespeichert)', JSON.stringify(await shown(p)) === JSON.stringify(DESC) && JSON.stringify(await stored()) === JSON.stringify(OWN), `${(await shown(p)).join(' | ')} / ${(await stored()).join(' | ')}`);
    t('… mit Hinweis', await p.getByText('Die Liste ist nach Fälligkeit sortiert.', { exact: false }).count() >= 1);
    await p.waitForTimeout(4500);
    const other = p.locator(`section[data-list="${L2}"]`).getByRole('group', { name: 'In 2 Tagen' });
    await drag(other.boundingBox(), rect('Gestern'), 0.5);
    t('Karte aus anderer Liste hineinziehen: erscheint an ihrem Platz nach Fälligkeit', JSON.stringify(await shown(p)) === JSON.stringify(['In 5 Tagen', 'In 2 Tagen', 'Morgen', 'Gestern', 'Ohne A', 'Ohne B']), (await shown(p)).join(' | '));
    t('… gespeichert am Ende der eigenen Reihenfolge', JSON.stringify(await stored()) === JSON.stringify([...OWN, 'In 2 Tagen']), (await stored()).join(' | '));
    await a.patch(`/api/cards/${ids['In 2 Tagen']}`, { data: { listId: L2, pos: 1024 } }).then(j);
    await ctx.close(); }

  console.log('== Andere Person (Bearbeiter), Handy');
  { const ctx = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }), p = await ctx.newPage();
    await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
    t('Sortierung der Projektleitung gilt nicht für Bob', JSON.stringify(await shown(p)) === JSON.stringify(OWN), (await shown(p)).join(' | '));
    const m = await menu(p);
    t('Bearbeiter: Menü nur mit Sortieren (ohne Endliste und Löschen)', await m.getByRole('menuitemradio').count() === 3 && await m.getByRole('menuitemcheckbox').count() === 0 && await m.getByRole('menuitem').count() === 0);
    const hs = await m.getByRole('menuitemradio').evaluateAll(es => es.map(e => e.getBoundingClientRect().height));
    t('… Zeilen mindestens 44 px am Handy', hs.every(h => h >= 44), hs.join(', '));
    await axe(p, 'Listenmenü mit Sortieren (Handy)');
    await m.getByRole('menuitemradio', { name: 'Fälligkeit: früheste zuerst' }).click(); await p.waitForTimeout(800);
    t('Bob sortiert für sich', JSON.stringify(await shown(p)) === JSON.stringify(ASC), (await shown(p)).join(' | '));
    t('… Kennzeichen auch im Handy-Reiter', await p.getByRole('tab', { name: new RegExp(L1name) }).getByRole('img', { name: /Nach Fälligkeit sortiert/ }).count() === 1);
    await axe(p, 'Board mit sortierter Liste (Handy)');
    const mine = (await bo.get(`/api/boards/${bid}`).then(j)).prefs.listSort[L1], hers = (await a.get(`/api/boards/${bid}`).then(j)).prefs.listSort[L1];
    t('je Person gespeichert (Bob früheste, Alice späteste zuerst)', mine === 'due_asc' && hers === 'due_desc', `${mine} / ${hers}`);
    await pick(p, 'Eigene Reihenfolge');
    t('Eigene Reihenfolge: wieder wie gespeichert, ohne Kennzeichen', JSON.stringify(await shown(p)) === JSON.stringify(OWN) && await sec(p).getByRole('img', { name: /Nach Fälligkeit sortiert/ }).count() === 0, (await shown(p)).join(' | '));
    await ctx.close(); }
} finally {
  await a.delete(`/api/boards/${bid}`);
  await b.close();
}
console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalles ok'); process.exit(fails ? 1 : 0);
