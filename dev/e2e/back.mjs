// Zurück-Taste (layers.ts): schließt den Kartendialog statt die Seite/App zu verlassen (Android-PWA hat keinen früheren Eintrag),
// eine Rückfrage über der Karte zuerst, die Bildansicht vor der Karte; Schließen per × oder Esc hinterlässt keinen leeren Verlaufseintrag;
// Karten-Link (?karte=) ebenso; Entwurfskarte „Karte hinzufügen“ und Hinzufügen-Felder (AddItem): Zurück schließt sie, Enter/Esc hinterlassen keinen Eintrag;
// Hauptmenü (auch Boardwechsel daraus ohne leeren Eintrag), Dialoge über Modal (Mein Konto, Projekte, Board verwalten, Karte kopieren), Filter, Listenmenü, Umbenennen, Kalender-Seitenleiste; Desktop und Handy
import { launch, BASE, api, projectOf, until, layerGone } from './lib.mjs';
const a = await api('alice.json'), j = r => r.json();
const bid = (await a.post('/api/boards', { data: { name: 'Zurück-Test', projectId: await projectOf(a) } }).then(j)).id;
const lid = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].id;
const cid = (await a.post(`/api/lists/${lid}/cards`, { data: { title: 'Zurück-Karte' } }).then(j)).id;
const bid2 = (await a.post('/api/boards', { data: { name: 'Zurück-Ziel', projectId: await projectOf(a) } }).then(j)).id;
await a.post(`/api/cards/${cid}/checklists`, { data: { title: 'Prüfliste' } }); const clid = (await a.get(`/api/cards/${cid}`).then(j)).checklists[0].id;
await a.post(`/api/checklists/${clid}/items`, { data: { text: 'Punkt' } });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
if (!(await a.post(`/api/cards/${cid}/attachments`, { multipart: { file: { name: 'Bild.png', mimeType: 'image/png', buffer: png } } })).ok()) throw new Error('Upload');

const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const sizes = { Desktop: { viewport: { width: 1440, height: 900 } }, Handy: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } };
for (const [dev, size] of Object.entries(sizes)) {
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', ...size }); await ctx.addInitScript(() => localStorage.setItem('pinak.fold.checklists', '1')); const p = await ctx.newPage(); // am Handy sonst eingeklappt
  const url = `${BASE}/b/${bid}`, dlg = () => p.getByRole('dialog', { name: 'Zurück-Karte' });
  const openCard = async () => { await p.getByText('Zurück-Karte', { exact: true }).first().click(); await dlg().waitFor(); await p.waitForTimeout(300); };
  const back = async () => { await p.evaluate(() => history.back()); await p.waitForTimeout(500); };
  await p.goto(url); await p.waitForTimeout(1500);
  const base = await p.evaluate(() => history.length);

  await openCard(); await back();
  t(`${dev}: Zurück schließt nur die Karte`, (await dlg().count()) === 0 && p.url() === url && (await p.getByText('Zurück-Karte', { exact: true }).count()) > 0, p.url());

  await openCard(); await dlg().getByRole('button', { name: 'Schließen' }).first().click(); await p.waitForTimeout(500);
  t(`${dev}: × schließt, kein Eintrag bleibt übrig`, (await dlg().count()) === 0 && (await p.evaluate(() => history.state?.layer ?? 0)) === 0 && p.url() === url);
  await openCard(); await p.keyboard.press('Escape'); await p.waitForTimeout(500);
  t(`${dev}: Esc ebenso`, (await dlg().count()) === 0 && (await p.evaluate(() => history.state?.layer ?? 0)) === 0);

  await openCard(); await dlg().getByRole('button', { name: 'Löschen', exact: true }).first().click(); await p.getByRole('alertdialog').waitFor();
  await back();
  t(`${dev}: Zurück bricht die Rückfrage ab, Karte bleibt`, (await p.getByRole('alertdialog').count()) === 0 && (await dlg().count()) === 1);
  t(`${dev}: … Checkliste nicht gelöscht`, (await a.get(`/api/cards/${cid}`).then(j)).checklists.length === 1);
  await dlg().getByRole('button', { name: 'Löschen', exact: true }).first().click(); await p.getByRole('alertdialog').getByRole('button', { name: 'Abbrechen' }).click(); await p.waitForTimeout(500);
  t(`${dev}: Abbrechen per Knopf: Karte bleibt, Tiefe 1`, (await dlg().count()) === 1 && (await p.evaluate(() => history.state?.layer)) === 1);

  if (dev === 'Desktop') {
    await dlg().getByRole('button', { name: 'Bild.png' }).click(); await p.waitForTimeout(400);
    const light = () => p.locator('img[alt="Bild.png"][src*="/preview"]');
    t('Desktop: Bildansicht offen', (await light().count()) === 1);
    await back();
    t('Desktop: Zurück schließt die Bildansicht, Karte bleibt', (await light().count()) === 0 && (await dlg().count()) === 1);
  }
  await back();
  t(`${dev}: dann schließt Zurück die Karte`, (await dlg().count()) === 0 && p.url() === url);
  t(`${dev}: Verlauf höchstens so lang wie die tiefste Verschachtelung (Karte + Rückfrage)`, (await p.evaluate(() => history.length)) <= base + 2, String(await p.evaluate(() => history.length)));

  // Entwurfskarte „Karte hinzufügen“: Zurück schließt nur sie (sonst schloss sich die Android-App), auch mit getipptem Titel
  const list = p.locator('section[data-list]').first(), draft = list.getByRole('textbox', { name: 'Titel der Karte' });
  const openDraft = async () => { await list.getByRole('button', { name: 'Karte hinzufügen', exact: true }).click(); await draft.waitFor(); };
  await openDraft(); await draft.fill('Nicht anlegen'); await back();
  t(`${dev}: Zurück schließt die Entwurfskarte, Board bleibt`, (await draft.count()) === 0 && p.url() === url && (await p.evaluate(() => history.state?.layer ?? 0)) === 0, p.url());
  t(`${dev}: … keine Karte angelegt`, (await p.getByText('Nicht anlegen').count()) === 0);
  await openDraft(); await p.keyboard.press('Escape'); await p.waitForTimeout(500);
  t(`${dev}: Esc schließt sie, kein Eintrag bleibt übrig`, (await draft.count()) === 0 && (await p.evaluate(() => history.state?.layer ?? 0)) === 0);
  await openDraft(); await draft.fill('Per Enter'); await p.keyboard.press('Enter'); await p.keyboard.press('Enter'); await p.waitForTimeout(500);
  t(`${dev}: Enter legt an und schließt, kein Eintrag bleibt übrig`, (await draft.count()) === 0 && (await p.evaluate(() => history.state?.layer ?? 0)) === 0 && (await p.getByText('Per Enter').count()) > 0);
  await list.getByRole('button', { name: /^Karte oben in/ }).click(); await draft.waitFor(); await back();
  t(`${dev}: ebenso die Entwurfskarte oben („+“ im Listenkopf)`, (await draft.count()) === 0 && p.url() === url);
  t(`${dev}: Verlauf wächst durch Entwürfe nicht`, (await p.evaluate(() => history.length)) <= base + 2, String(await p.evaluate(() => history.length)));

  // „Liste hinzufügen“ (AddItem): Zurück schließt nur das Feld
  const listField = p.getByRole('textbox', { name: 'Name der Liste' });
  await p.getByRole('button', { name: 'Liste hinzufügen', exact: true }).click(); await listField.waitFor(); await listField.fill('Nicht anlegen'); await back();
  t(`${dev}: Zurück schließt „Liste hinzufügen“, Board bleibt`, (await listField.count()) === 0 && p.url() === url && (await p.evaluate(() => history.state?.layer ?? 0)) === 0, p.url());
  t(`${dev}: … keine Liste angelegt`, !(await a.get(`/api/boards/${bid}`).then(j)).lists.some(l => l.name === 'Nicht anlegen'));
  // Feld im Kartendialog: Zurück schließt erst das Feld, dann die Karte; Karte samt offenem Feld per × zu: kein Eintrag bleibt übrig
  const clField = () => dlg().getByRole('textbox', { name: 'Titel der Checkliste' });
  await openCard(); await dlg().getByRole('button', { name: 'Neue Checkliste' }).click(); await clField().waitFor(); await back();
  t(`${dev}: Zurück schließt erst das Feld im Kartendialog, Karte bleibt`, (await clField().count()) === 0 && (await dlg().count()) === 1 && (await p.evaluate(() => history.state?.layer)) === 1);
  await dlg().getByRole('button', { name: 'Neue Checkliste' }).click(); await clField().waitFor(); await clField().fill('offen');
  await dlg().getByRole('button', { name: 'Schließen' }).first().click(); await p.waitForTimeout(500);
  t(`${dev}: Karte mit offenem Feld per × zu: kein Eintrag bleibt übrig`, (await dlg().count()) === 0 && (await p.evaluate(() => history.state?.layer ?? 0)) === 0, String(await p.evaluate(() => history.state?.layer)));

  // weitere Ebenen; jeweils: Zurück schließt nur die Ebene, Board und Adresse bleiben, kein Eintrag übrig
  const layer = () => p.evaluate(() => history.state?.layer ?? 0), stay = async () => p.url() === url && (await layer()) === 0;
  const menuBtn = p.getByRole('button', { name: /Hauptmenü/ }), dialogs = p.getByRole('dialog');
  await menuBtn.click(); await p.getByRole('button', { name: /^Mein Konto:/ }).waitFor(); await back();
  t(`${dev}: Zurück schließt das Hauptmenü`, (await p.getByRole('button', { name: /^Mein Konto:/ }).count()) === 0 && await stay(), p.url());
  await menuBtn.click(); await p.getByRole('button', { name: /^Mein Konto:/ }).click(); await p.getByRole('dialog', { name: 'Mein Konto' }).waitFor(); await back();
  t(`${dev}: Zurück schließt Mein Konto`, (await dialogs.count()) === 0 && await stay());
  await menuBtn.click(); await p.getByRole('button', { name: 'Projekte', exact: true }).click(); await p.getByRole('dialog', { name: 'Projekte' }).waitFor(); await back();
  t(`${dev}: Zurück schließt Projekte`, (await dialogs.count()) === 0 && await stay());
  await menuBtn.click(); await p.getByRole('button', { name: /Zurück-Ziel/ }).first().click(); await until(async () => p.url().endsWith(bid2)); await p.waitForTimeout(500);
  t(`${dev}: Boardwechsel aus dem Hauptmenü ersetzt dessen Eintrag`, (await layer()) === 0);
  await back();
  t(`${dev}: … ein Zurück führt zum vorigen Board`, await stay(), p.url());
  await p.getByRole('button', { name: 'Board verwalten' }).first().click(); await p.getByRole('dialog').first().waitFor(); await back();
  t(`${dev}: Zurück schließt Board verwalten`, (await dialogs.count()) === 0 && await stay());
  const filterBtn = p.locator('button[title="Filter und Suche (/)"]');
  await filterBtn.click(); await p.waitForTimeout(300); const fOpen = await filterBtn.getAttribute('aria-expanded'); await back();
  t(`${dev}: Zurück schließt den Filter`, fOpen === 'true' && (await filterBtn.getAttribute('aria-expanded')) === 'false' && await stay());
  await p.getByRole('button', { name: /^Aktionen für Liste/ }).first().click(); await p.getByRole('menu').waitFor(); await back();
  t(`${dev}: Zurück schließt das Listenmenü`, (await p.getByRole('menu').count()) === 0 && await stay());
  const lname = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].name;
  await p.locator('section[data-list] h2').first().getByText(lname, { exact: true }).click(); const ren = p.locator('section[data-list] h2 input').first(); await ren.fill('Nicht umbenennen'); await back();
  t(`${dev}: Zurück bricht das Umbenennen ab`, (await ren.count()) === 0 && await stay() && (await a.get(`/api/boards/${bid}`).then(j)).lists[0].name === lname);
  await openCard(); await dlg().getByRole('button', { name: 'Kopieren …' }).first().click(); await p.getByRole('dialog', { name: 'Karte kopieren' }).waitFor(); await back();
  t(`${dev}: Zurück schließt „Karte kopieren“, Karte bleibt`, (await p.getByRole('dialog', { name: 'Karte kopieren' }).count()) === 0 && (await dlg().count()) === 1);
  await back();
  t(`${dev}: … dann die Karte`, (await dlg().count()) === 0 && await stay());
  if (dev === 'Desktop') { // nächste Ebene öffnet sich, während der Schritt zurück der eben geschlossenen noch unterwegs ist (history.go ist asynchron): layers.ts wartet mit ihrem Eintrag
    const help = p.getByRole('dialog', { name: 'Tastenkürzel' }), find = p.getByRole('dialog', { name: 'Suchen' });
    await p.evaluate(() => document.activeElement?.blur());
    for (let i = 1; i <= 2; i++) {
      await p.keyboard.press('?'); await help.waitFor();
      await p.evaluate(() => { const go = history.go.bind(history); history.go = n => { go(n); history.go = go; dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true })); }; }); // S genau zwischen go(-1) und popstate
      await p.keyboard.press('Escape'); await until(async () => (await find.count()) === 1); await p.waitForTimeout(500);
      const got = [await find.count(), await help.count(), await layer()].join();
      await p.keyboard.press('Escape'); await layerGone(p);
      t(`Desktop: Ebene öffnet sich während des Schritts zurück (${i}.): bleibt offen, genau eine Ebene`, got === '1,0,1' && await stay(), got);
    }
  }
  if (dev === 'Desktop') { // Seitenleiste „Ohne Fälligkeit“ gibt es nur bei mittlerer Breite (am Handy Agenda, breit fest daneben)
    await p.setViewportSize({ width: 1000, height: 800 }); const calBtn = p.getByRole('button', { name: 'Kalender', exact: true }); await calBtn.click(); await p.waitForTimeout(400);
    await p.locator('#cal-side-btn').click(); const side = p.locator('#cal-side'); await side.waitFor(); await back();
    t('Desktop: Zurück schließt die Seitenleiste im Kalender, Kalender bleibt', (await side.count()) === 0 && (await calBtn.getAttribute('aria-pressed')) === 'true' && await stay());
    await p.getByRole('button', { name: 'Board', exact: true }).click(); await p.waitForTimeout(300); await p.setViewportSize({ width: 1440, height: 900 });
  }
  if (dev === 'Handy') { // Vorschau der Checkliste per Tippen (ohne Maus)
    await p.locator('[role=group]').filter({ hasText: 'Zurück-Karte' }).getByRole('button', { name: /Checkliste/ }).first().click();
    const peek = p.getByRole('region', { name: 'Checkliste', exact: true }); await peek.waitFor(); await back();
    t('Handy: Zurück schließt die Vorschau der Checkliste', (await peek.count()) === 0 && (await dlg().count()) === 0 && await stay());
  }
  t(`${dev}: Verlauf wächst durch die Ebenen nicht`, (await p.evaluate(() => history.length)) <= base + 3, String(await p.evaluate(() => history.length)));

  // Karten-Link wie aus der installierten App: kein früherer Eintrag der Seite
  const p2 = await ctx.newPage(); await p2.goto(`${url}?karte=${cid}`); await p2.waitForTimeout(1800);
  const d2 = p2.getByRole('dialog', { name: 'Zurück-Karte' });
  t(`${dev}: Karten-Link öffnet die Karte`, (await d2.count()) === 1);
  await p2.evaluate(() => history.back()); await p2.waitForTimeout(600);
  t(`${dev}: Zurück schließt sie, Board bleibt`, (await d2.count()) === 0 && p2.url() === url, p2.url());
  await ctx.close();
}
await b.close();
await a.delete(`/api/boards/${bid}`); await a.delete(`/api/boards/${bid2}`);
console.log(fails ? `${fails} Fehler` : 'alles ok'); process.exit(fails ? 1 : 0);
