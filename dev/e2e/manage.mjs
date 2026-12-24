// Verwaltungs-Dialog: Bereiche, Beim Start im Reiter Board, Farbfelder, Labels (Farbe, Reihenfolge, Nutzung), Name, Icon, Löschen mit Namensbestätigung, Rechte, Handy, Barrierefreiheit
import { launch, BASE, api, login, projectOf, track, quiet, until } from './lib.mjs';
import { AxeBuilder } from '@axe-core/playwright';
const a = await api('alice.json'); const boards = async () => (await (await a.get('/api/boards')).json());
const id = (await boards()).find(b => b.name === 'Produkt-Launch Q4').id; const get = async () => (await (await a.get(`/api/boards/${id}`)).json());
const orig = (await get()).board; const origLabels = (await get()).labels.map(l => l.id);
const set = d => a.patch(`/api/boards/${id}`, { data: d });
let b = await launch(); const fresh = async () => { await b.close(); b = await launch(); }; let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const mk = async (dev = {}, scheme = 'light', state = 'alice.json', url = `${BASE}/b/${id}`) => { const ctx = await b.newContext({ storageState: state, locale: 'de-AT', reducedMotion: 'reduce', colorScheme: scheme, viewport: { width: 1440, height: 1000 }, ...dev }); const p = await ctx.newPage(); track(p); await p.goto(url); await quiet(p); await p.mouse.move(700, 900); return { ctx, p }; };
const openDlg = async p => { await p.getByRole('button', { name: 'Board verwalten' }).click(); await quiet(p); };
const tab = async (p, n) => { await p.getByRole('tab', { name: n }).click(); await quiet(p); };
const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
try {
  console.log('== Bereiche');
  let { ctx, p } = await mk(); await openDlg(p);
  t('Projektleitung sieht vier Bereiche', JSON.stringify(await p.getByRole('tab').allInnerTexts()) === '["Board","Darstellung","Labels","Papierkorb"]');
  t('„Board“ ist zuerst gewählt', await p.getByRole('tab', { name: 'Board' }).getAttribute('aria-selected') === 'true');
  await p.getByRole('tab', { name: 'Board' }).focus(); await p.keyboard.press('ArrowRight'); await p.waitForTimeout(250);
  t('Pfeil rechts wechselt zum nächsten Bereich', await p.getByRole('tab', { name: 'Darstellung' }).getAttribute('aria-selected') === 'true');
  t('Bereich ist als tabpanel benannt', (await p.getByRole('tabpanel').getAttribute('aria-labelledby')) !== null);
  const ty = async () => Math.round((await p.getByRole('tablist').boundingBox()).y); const ys = []; for (const n of ['Darstellung', 'Labels', 'Board', 'Labels']) { await tab(p, n); ys.push(await ty()); }
  t('Die Reiterleiste springt beim Wechsel der Bereiche nicht (Dialog oben ausgerichtet)', new Set(ys).size === 1, ys.join(','));

  console.log('== Darstellung');
  await tab(p, 'Darstellung');
  // ohne Mini-Board als Vorschau, „Beim Start“ steht für die Projektleitung im Reiter Board
  t('Darstellung ohne Vorschau-Grafik und ohne „Beim Start“', await p.locator('[role=tabpanel] [aria-hidden=true].h-36').count() === 0 && await p.getByRole('checkbox', { name: 'Dieses Board beim Start öffnen' }).count() === 0);
  t('Darstellung beginnt mit „Hintergrund“', (await p.getByRole('tabpanel').getByRole('heading').first().textContent()).startsWith('Hintergrund'));
  await p.getByRole('radiogroup', { name: 'Hintergrund', exact: true }).getByRole('radio', { name: 'Minze' }).click(); await quiet(p);
  t('Hintergrund „Minze“ gespeichert', (await get()).board.bg === 'minze');
  { // Farben in einer Zeile ohne sichtbare Namen; Name im Tooltip, der gewählte steht in der Überschrift
    const ys = await p.getByRole('radiogroup', { name: 'Hintergrund', exact: true }).getByRole('radio').evaluateAll(es => es.map(e => Math.round(e.getBoundingClientRect().y)));
    t('Farbfelder in einer Zeile', Math.max(...ys) - Math.min(...ys) <= 2, String(ys));
    t('Name im Tooltip, gewählter in der Überschrift', await p.getByRole('radio', { name: 'Lavendel' }).getAttribute('title') === 'Lavendel' && await p.getByRole('heading', { name: /Hintergrund\s*Minze · Vorgabe für alle/ }).count() === 1);
  }
  await p.getByRole('radiogroup', { name: 'Kartenfarbe', exact: true }).getByRole('radio', { name: 'Rosa' }).click(); await quiet(p);
  t('Kartenfarbe „Rosa“ gespeichert', (await get()).board.cardBg === 'rosa');
  await p.getByRole('slider', { name: 'Listenbreite' }).fill('440');
  t('Listenbreite gespeichert', await until(async () => (await get()).prefs.listWidth === 440));
  await p.getByRole('slider', { name: 'Listenbreite' }).fill('288'); await quiet(p);
  { // Meine Ansicht der Projektleitung: nur Listenbreite, keine eigenen Farben; früher gespeicherte eigene Farben wirken bei ihr nicht
    const head = () => p.locator('header').evaluate(e => e.closest('div.h-full').style.background);
    t('Projektleitung: keine eigenen Farben, Listenbreite bleibt', await p.getByRole('radiogroup', { name: 'Mein Hintergrund' }).count() === 0 && await p.getByRole('radiogroup', { name: 'Meine Kartenfarbe' }).count() === 0 && await p.getByRole('slider', { name: 'Listenbreite' }).count() === 1);
    const before = await head(); await a.put(`/api/boards/${id}/prefs`, { data: { bg: 'graphit' } }); await p.reload(); await quiet(p);
    t('… gespeicherte eigene Farbe wirkt bei der Projektleitung nicht', (await get()).prefs.bg === 'graphit' && await head() === before, `${before} → ${await head()}`);
    await a.put(`/api/boards/${id}/prefs`, { data: { bg: null } }); await p.reload(); await quiet(p); await p.getByRole('button', { name: /Board verwalten/ }).click(); await quiet(p); await tab(p, 'Darstellung'); }

  console.log('== Labels');
  await tab(p, 'Labels');
  const lbl = async () => (await get()).labels;
  // Zeilen über den Griff zählen (Label-Gruppen sind ebenfalls Listeneinträge); ohne Gruppe braucht das Umsortieren unten mindestens zwei Nachbarn
  const nLab = (await lbl()).length; t('alle Labels mit Nutzungszahl', (await p.getByRole('button', { name: /^Label „.*“ verschieben/ }).count()) === nLab && await p.getByText(/\d Karten?$/).count() >= nLab, String(nLab));
  for (let i = (await lbl()).filter(l => !l.groupId).length; i < 2; i++) await a.post(`/api/boards/${id}/labels`, { data: { name: `Hilfe ${i}`, color: '#8b5cf6' } });
  await quiet(p);
  await p.getByRole('button', { name: 'Label hinzufügen' }).click(); await p.getByPlaceholder('Name des Labels').fill('Test-Label'); await p.keyboard.press('Enter'); await quiet(p);
  let ls = await lbl(); const nl = ls.find(l => l.name === 'Test-Label'); t('neues Label angelegt, am Ende, mit einer freien Palettenfarbe', !!nl && ls[ls.length - 1].id === nl.id && ls.filter(l => l.color === nl.color).length === 1, JSON.stringify(nl));
  await p.getByRole('button', { name: /Farbe von „Test-Label“ ändern/ }).click(); await quiet(p);
  const grp = p.getByRole('radiogroup', { name: /Farbe von „Test-Label“/ }); t('Farbauswahl mit 8 großen Feldern', await grp.getByRole('radio').count() === 8 && (await grp.getByRole('radio').first().boundingBox()).height >= 44);
  await grp.getByRole('radio', { name: 'Türkis' }).click(); await quiet(p);
  t('Farbe geändert (Türkis)', (await lbl()).find(l => l.name === 'Test-Label').color === '#06b6d4');
  await p.getByRole('button', { name: /Farbe von „Test-Label“ ändern/ }).click(); await p.waitForTimeout(200);
  const idx = async () => (await lbl()).filter(l => !l.groupId).findIndex(l => l.name === 'Test-Label'); const i0 = await idx();
  await p.getByRole('button', { name: /Label „Test-Label“ verschieben/ }).focus(); await p.keyboard.press('Space'); await p.waitForTimeout(150); await p.keyboard.press('ArrowUp'); await p.waitForTimeout(150); await p.keyboard.press('ArrowUp'); await p.waitForTimeout(150); await p.keyboard.press('Space'); await quiet(p);
  t('Umsortieren per Tastatur (Leertaste, Pfeile) verschiebt das Label nach oben', (await idx()) < i0, `${i0} → ${await idx()}`);
  await p.screenshot({ path: 'shots/manage-labels.png' });
  await p.getByRole('button', { name: /Label „Test-Label“ löschen/ }).click(); await quiet(p); await p.getByRole('alertdialog').getByRole('button', { name: 'Löschen', exact: true }).click(); await quiet(p);
  t('Label löschen mit Bestätigung', !(await lbl()).some(l => l.name === 'Test-Label'));

  console.log('== Board: Name, Beim Start, Icon');
  await tab(p, 'Board');
  { const nb = await p.getByRole('textbox', { name: 'Boardname' }).boundingBox(), bb = await p.getByRole('checkbox', { name: 'Dieses Board beim Start öffnen' }).boundingBox();
    t('Desktop: „Beim Start“ rechts neben dem Namen', bb.x > nb.x + nb.width && Math.abs(bb.y - nb.y) < 30, JSON.stringify([nb, bb])); }
  const nm = p.getByRole('textbox', { name: 'Boardname' }); await nm.fill('Produkt-Launch Q4 (Test)'); await nm.press('Enter'); await quiet(p);
  t('Name wird gespeichert und im Kopf angezeigt', (await get()).board.name === 'Produkt-Launch Q4 (Test)' && (await p.locator('header h1').innerText()).includes('(Test)'));
  await nm.fill('Produkt-Launch Q4'); await nm.press('Enter'); await quiet(p);
  // Auswahl eingeklappt, „Ändern …“ öffnet Farbe, Suche und eine Gruppe als Chips
  { const tg = p.getByRole('button', { name: 'Ändern …' });
    t('Icon-Auswahl ist zugeklappt (kein Raster, Knopf „Ändern …“ mit aria-expanded=false)', (await p.getByRole('radiogroup', { name: 'Icon', exact: true }).count()) === 0 && await tg.getAttribute('aria-expanded') === 'false');
    await tg.click(); await quiet(p);
    const chips = p.getByRole('group', { name: 'Icon-Gruppe' }).getByRole('button');
    t('„Ändern …“ klappt auf: Knopf heißt „Fertig“, 14 Gruppen-Chips, genau einer gedrückt', await p.getByRole('button', { name: 'Fertig' }).getAttribute('aria-expanded') === 'true' && await chips.count() === 14 && await p.getByRole('group', { name: 'Icon-Gruppe' }).locator('[aria-pressed=true]').count() === 1);
    await chips.filter({ hasText: 'Technik' }).click(); await p.waitForTimeout(200);
    const r = p.getByRole('radiogroup', { name: 'Icon', exact: true }).getByRole('radio');
    t('Nur die gewählte Gruppe ist sichtbar, „Anfangsbuchstabe“ ist das erste Feld', (await r.count()) <= 71 && await r.first().getAttribute('aria-label') === 'Anfangsbuchstabe (kein Icon)' && (await p.getByRole('radiogroup', { name: 'Icon', exact: true }).getByRole('radio', { name: 'Rakete' }).count()) === 1); }
  await p.getByRole('radiogroup', { name: 'Icon', exact: true }).getByRole('radio', { name: 'Rakete' }).click(); await quiet(p);
  t('Icon „Rakete“ gespeichert', (await get()).board.icon === 'rocket');
  { const grp = p.getByRole('radiogroup', { name: 'Icon-Farbe' });
    t('Farbe des Icons: 13 Farben ohne „Automatisch“, die gespeicherte ist gewählt', await grp.getByRole('radio').count() === 13 && await grp.getByRole('radio', { name: 'Automatisch' }).count() === 0 && await grp.locator('[aria-checked=true]').count() === 1);
    await grp.getByRole('radio', { name: 'Orange' }).click(); await quiet(p);
    t('Icon-Farbe „Orange“ gespeichert', (await get()).board.iconBg === 'orange' && await grp.getByRole('radio', { name: 'Orange' }).getAttribute('aria-checked') === 'true');
    t('Kachel im Dialogkopf ist orange (#c2410c)', await p.locator('[role=dialog] span.grid.shrink-0.rounded-lg').first().evaluate(e => getComputedStyle(e).backgroundColor) === 'rgb(194, 65, 12)');
    await grp.getByRole('radio', { name: 'Braun' }).click(); await quiet(p);
    t('neue Farbe „Braun“ (#7c4a1e) gespeichert und in der Kachel', (await get()).board.iconBg === 'braun' && await p.locator('[role=dialog] span.grid.shrink-0.rounded-lg').first().evaluate(e => getComputedStyle(e).backgroundColor) === 'rgb(124, 74, 30)'); }
  // Suche: deutsch, ohne Beachtung von Umlauten/Schreibweise, mehrere Wörter, Treffer wählbar, Esc leert
  { const grp = p.getByRole('radiogroup', { name: 'Icon', exact: true }), box = p.getByRole('searchbox', { name: 'Icon suchen' }), n = async () => grp.getByRole('radio').count();
    const all = await n(); let sum = 0; const chips = p.getByRole('group', { name: 'Icon-Gruppe' }).getByRole('button');
    for (let k = 0; k < await chips.count(); k++) { await chips.nth(k).click(); await p.waitForTimeout(80); sum += (await n()) - 1; }
    t(`Alle Gruppen zusammen enthalten ≥ 800 Icons (${sum}), je Gruppe höchstens 70`, sum >= 800 && all <= 71);
    await chips.filter({ hasText: 'Technik' }).click(); await p.waitForTimeout(100); const tech = await n();
    await box.fill('auto'); await p.waitForTimeout(150); t('Suche „auto“ findet „Auto“', (await grp.getByRole('radio', { name: 'Auto', exact: true }).count()) === 1 && (await n()) < 30);
    await box.fill('GELD'); await p.waitForTimeout(150); t('Suche ignoriert Groß-/Kleinschreibung („GELD“ findet Geldbörse)', (await grp.getByRole('radio', { name: 'Geldbörse' }).count()) === 1);
    await box.fill('immobilie'); await p.waitForTimeout(150); t('Icon aus mehreren Gruppen erscheint in der Suche nur einmal („immobilie“ → Haus)', (await grp.getByRole('radio', { name: 'Haus', exact: true }).count()) === 1);
    await box.fill('buro'); await p.waitForTimeout(150); t('Suche ignoriert Umlaute („buro“ findet Gebäude/Büro)', (await n()) >= 3);
    await box.fill('haustier katze'); await p.waitForTimeout(150); t('mehrere Wörter müssen alle passen („haustier katze“ → Katze)', (await grp.getByRole('radio', { name: 'Katze' }).count()) === 1 && (await n()) < 5);
    await box.fill('rocket'); await p.waitForTimeout(150); t('englischer Schlüssel findet auch („rocket“ → Rakete)', (await grp.getByRole('radio', { name: 'Rakete' }).count()) === 1);
    await box.fill('xyzabc'); await p.waitForTimeout(150); t('keine Treffer: Hinweis, keine Gruppen-Chips', (await p.getByText('Kein Icon zu „xyzabc“ gefunden.').count()) === 1 && (await p.getByRole('group', { name: 'Icon-Gruppe' }).count()) === 0);
    await box.press('Escape'); await p.waitForTimeout(150); t('Esc leert die Suche (Dialog bleibt offen)', (await box.inputValue()) === '' && (await n()) === tech && (await p.getByRole('dialog').count()) >= 1);
    await box.fill('kompass'); await p.waitForTimeout(150); await grp.getByRole('radio', { name: 'Kompass' }).click(); await quiet(p);
    t('Treffer der Suche lässt sich wählen („Kompass“ gespeichert)', (await get()).board.icon === 'compass');
    await box.fill(''); await p.getByRole('group', { name: 'Icon-Gruppe' }).getByRole('button', { name: 'Technik' }).click(); await grp.getByRole('radio', { name: 'Rakete' }).click(); await quiet(p); }
  t('Icon erscheint in der Kopfzeile (SVG)', await p.locator('header span[aria-hidden=true] svg').count() >= 1);
  await p.getByRole('radiogroup', { name: 'Icon', exact: true }).getByRole('radio', { name: 'Anfangsbuchstabe (kein Icon)' }).click(); await quiet(p);
  t('Icon entfernen setzt auf null', (await get()).board.icon === null);
  await p.getByRole('radiogroup', { name: 'Icon', exact: true }).getByRole('radio', { name: 'Rakete' }).click(); await quiet(p);
  await ctx.close();
  await fresh(); ({ ctx, p } = await mk()); await p.getByRole('button', { name: 'Hauptmenü' }).click(); await quiet(p);
  t('Icon im Board-Menü', await p.getByRole('dialog', { name: 'Hauptmenü' }).locator('svg').count() >= 1); await p.keyboard.press('Escape'); await ctx.close();
  await fresh(); ({ ctx, p } = await mk({}, 'light', 'alice.json', BASE + '/')); t('Icon auf der Startseite', await p.locator('main button.surface-card svg').count() >= 1); await p.screenshot({ path: 'shots/home-icons.png' }); await ctx.close();

  console.log('== Board löschen mit Namensbestätigung');
  const tmp = await (await a.post('/api/boards', { data: { name: 'Löschtest', projectId: await projectOf(a) } })).json();
  await fresh(); ({ ctx, p } = await mk({}, 'light', 'alice.json', `${BASE}/b/${tmp.id}`)); await openDlg(p); await tab(p, 'Board');
  await p.getByRole('button', { name: 'Board löschen …' }).click(); await quiet(p);
  const del = p.getByRole('button', { name: 'Endgültig löschen' }); t('„Endgültig löschen“ ist zuerst gesperrt', await del.isDisabled());
  await p.getByRole('textbox', { name: /namen zur Bestätigung/i }).fill('falscher Name'); t('falscher Name: weiter gesperrt', await del.isDisabled());
  await p.getByRole('textbox', { name: /namen zur Bestätigung/i }).fill('Löschtest'); t('richtiger Name: freigegeben', await del.isEnabled());
  await del.click(); await quiet(p);
  t('Board gelöscht', !(await boards()).some(x => x.id === tmp.id)); await ctx.close();

  console.log('== Rechte (Bearbeiter)');
  await fresh(); const { ctx: cc } = await login(b, 'carol'); await cc.storageState({ path: 'carol.json' }); await cc.close();
  const ed = await (await a.post('/api/boards', { data: { name: 'Rechtetest', projectId: await projectOf(a) } })).json(); await a.post(`/api/boards/${ed.id}/members`, { data: { email: 'carol@test.local', role: 'editor' } });
  await a.patch(`/api/boards/${ed.id}`, { data: { bg: 'minze', cardBg: 'blau' } });
  { const l0 = (await (await a.get(`/api/boards/${ed.id}`)).json()).lists[0].id; await a.post(`/api/lists/${l0}/cards`, { data: { title: 'Farbprobe' } }); }
  const c = await api('carol.json'), cget = async () => (await (await c.get(`/api/boards/${ed.id}`)).json());
  await c.put('/api/me/default-board', { data: { boardId: null } });
  ({ ctx, p } = await mk({}, 'light', 'carol.json', `${BASE}/b/${ed.id}`));
  t('Knopf heißt „Ansicht anpassen“ (kein „Board verwalten“)', await p.getByRole('button', { name: 'Board verwalten' }).count() === 0 && await p.getByRole('button', { name: 'Ansicht anpassen' }).count() === 1);
  await p.getByRole('button', { name: 'Ansicht anpassen' }).click(); await quiet(p);
  t('Dialog „Ansicht anpassen“ nur mit Ansicht und Papierkorb, ohne Labels', await p.getByRole('dialog', { name: 'Ansicht anpassen' }).count() === 1 && JSON.stringify(await p.getByRole('tab').allInnerTexts()) === '["Ansicht","Papierkorb"]' && await p.getByText('Labels', { exact: true }).count() === 0);
  t('… ohne Vorgabe für alle, mit „Meine Ansicht“', await p.getByRole('radiogroup', { name: 'Hintergrund', exact: true }).count() === 0 && await p.getByRole('radiogroup', { name: 'Mein Hintergrund' }).count() === 1 && await p.getByRole('radiogroup', { name: 'Meine Kartenfarbe' }).count() === 1 && await p.getByRole('slider', { name: 'Listenbreite' }).count() === 1);
  t('… 13 Felder je Farbe (Vorgabe, Standard, 11 Farben)', await p.getByRole('radiogroup', { name: 'Mein Hintergrund' }).getByRole('radio').count() === 13 && await p.getByRole('radiogroup', { name: 'Meine Kartenfarbe' }).getByRole('radio').count() === 13);
  await p.getByRole('radiogroup', { name: 'Mein Hintergrund' }).getByRole('radio', { name: 'Pfirsich' }).click(); await quiet(p);
  await p.getByRole('radiogroup', { name: 'Meine Kartenfarbe' }).getByRole('radio', { name: 'Standard' }).click(); await quiet(p);
  { const g = await cget(); t('eigene Farben gespeichert (Pfirsich, Standard), Board unverändert', g.prefs.bg === 'pfirsich' && g.prefs.cardBg === 'none' && g.board.bg === 'minze' && g.board.cardBg === 'blau', JSON.stringify(g.prefs)); }
  t('Board zeigt Pfirsich', (await p.locator('header').evaluate(e => e.closest('div.h-full').style.background)).includes('179, 114, 89'), await p.locator('header').evaluate(e => e.closest('div.h-full').style.background));
  { const cbg = await p.evaluate(() => getComputedStyle(document.querySelector('section[data-list] .surface-card')).backgroundColor); t('Karten ohne Farbe (Standard statt Blau)', cbg === 'rgb(255, 255, 255)', cbg); }
  { // Standard-Board: hier statt als Stern in der Kopfzeile
    const box = p.getByRole('checkbox', { name: 'Dieses Board beim Start öffnen' }), me = async () => (await (await c.get('/api/me')).json()).defaultBoard;
    t('Standard-Board: kein Stern mehr in der Kopfzeile', await p.locator('header').getByRole('button', { name: 'Standard-Board' }).count() === 0);
    t('Standard-Board: Kästchen „Beim Start“ leer, Hinweis auf die Übersicht', !(await box.isChecked()) && await p.getByText('Ohne Standard-Board zeigt Pinak beim Start die Übersicht aller Boards.').count() === 1);
    await box.check(); await quiet(p);
    t('Standard-Board: Häkchen speichert das Board', await me() === ed.id && await p.getByText(/Dieses Board öffnet sich beim Start von Pinak/).count() === 1);
    await box.uncheck(); await quiet(p);
    t('Standard-Board: Häkchen weg nimmt es zurück', await me() === null && !(await box.isChecked()));
  }
  t('die Projektleitung sieht weiter die Vorgabe', (await (await a.get(`/api/boards/${ed.id}`)).json()).prefs.bg === null);
  await p.screenshot({ path: 'shots/manage-own-view.png' });
  await ctx.close();
  for (const scheme of ['light', 'dark']) { ({ ctx, p } = await mk({}, scheme, 'carol.json', `${BASE}/b/${ed.id}`)); await p.getByRole('button', { name: 'Ansicht anpassen' }).click(); await quiet(p);
    const v = await axe(p); t(`Ansicht anpassen (${scheme === 'light' ? 'hell' : 'dunkel'}): 0 Verstöße`, v === '', v); await ctx.close(); }
  ({ ctx, p } = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, 'light', 'carol.json', `${BASE}/b/${ed.id}`));
  await p.getByRole('button', { name: 'Ansicht anpassen' }).click(); await quiet(p);
  { const sw = await p.getByRole('radiogroup', { name: 'Mein Hintergrund' }).getByRole('radio').first().boundingBox(); t('Handy: Farbfeld ≥ 44 px hoch', sw.height >= 44, JSON.stringify(sw)); }
  await p.screenshot({ path: 'shots/manage-own-view-mobile.png' });
  await ctx.close(); await a.delete(`/api/boards/${ed.id}`);

  console.log('== Handy');
  const myStart = (await (await a.get('/api/me')).json()).defaultBoard, otherB = await (await a.post('/api/boards', { data: { name: 'Starttest', projectId: await projectOf(a) } })).json(); // eigenes Board: nach frischem Seed hat alice nur eins
  await a.put('/api/me/default-board', { data: { boardId: otherB.id } });
  await fresh(); ({ ctx, p } = await mk({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })); await openDlg(p); await tab(p, 'Board');
  { const box = p.getByRole('checkbox', { name: 'Dieses Board beim Start öffnen' });
    const nb = await p.getByRole('textbox', { name: 'Boardname' }).boundingBox(), bb = await box.boundingBox();
    t('Handy: „Beim Start“ unter dem Namen', bb.y > nb.y + nb.height, JSON.stringify([nb, bb]));
    t('Projektleitung: „Beim Start“ im Reiter Board, nennt das derzeitige Standard-Board', !(await box.isChecked()) && await p.getByText(`Derzeit öffnet sich „${otherB.name}“.`, { exact: false }).count() === 1);
    const lb = await box.locator('xpath=..').boundingBox(); t('Handy: Zeile „Beim Start“ ≥ 44 px hoch', lb.height >= 44, JSON.stringify(lb)); }
  await a.put('/api/me/default-board', { data: { boardId: myStart ?? null } }); await a.delete(`/api/boards/${otherB.id}`); await tab(p, 'Darstellung');
  const dlg = await p.locator('[role=dialog][aria-modal=true]').boundingBox(); t('Dialog füllt den Bildschirm', dlg.width >= 389 && dlg.height >= 843, JSON.stringify(dlg));
  const th = await p.locator('[role=dialog][aria-modal=true]').getByRole('tab').evaluateAll(els => els.map(e => e.getBoundingClientRect().height)); t('Reiter ≥ 44 px hoch', th.every(h => h >= 44), th.join());
  const sw = await p.getByRole('radiogroup', { name: 'Hintergrund', exact: true }).getByRole('radio').first().boundingBox(); t('Farbfeld ≥ 44 px hoch', sw.height >= 44, JSON.stringify(sw));
  await p.screenshot({ path: 'shots/manage-mobile-new.png' });
  await ctx.close();

  console.log('== Barrierefreiheit (axe)');
  for (const scheme of ['light', 'dark']) for (const n of ['Darstellung', 'Labels', 'Board']) {
    await fresh(); ({ ctx, p } = await mk({}, scheme)); await openDlg(p); await tab(p, n);
    if (n === 'Labels') { await p.getByRole('button', { name: /Farbe von „Bug“ ändern/ }).click(); await p.waitForTimeout(250); }
    const v = await axe(p); t(`${n} (${scheme === 'light' ? 'hell' : 'dunkel'}): 0 Verstöße`, v === '', v);
    if (n === 'Board') { await p.getByRole('button', { name: 'Ändern …' }).click(); await quiet(p); const w = await axe(p); t(`Board, Icon-Auswahl offen (${scheme === 'light' ? 'hell' : 'dunkel'}): 0 Verstöße`, w === '', w); }
    await ctx.close();
  }
  { // „Bald fällig“ je Board in Stunden (Standard 48): Karte in 30 Stunden ist gelb, mit 24 Stunden grau, mit „nie“ grau; Farbe wechselt ohne Neuladen
    console.log('== Fälligkeit (bald fällig, Stunden)');
    const list = (await get()).lists[0].id, title = 'Bald-Test ' + Date.now(), late = 'Bald-Wecker ' + Date.now();
    const card = await (await a.post(`/api/lists/${list}/cards`, { data: { title } })).json(); await a.patch(`/api/cards/${card.id}`, { data: { due: new Date(Date.now() + 30 * 36e5).toISOString() } });
    const card2 = await (await a.post(`/api/lists/${list}/cards`, { data: { title: late } })).json();
    try {
      await fresh(); ({ ctx, p } = await mk());
      const soon = async n => (await p.getByRole('group', { name: n }).getByText('Bald fällig', { exact: false }).count()) === 1;
      t('Standard 48 Stunden: Fälligkeit in 30 Stunden gelb', await soon(title));
      await openDlg(p); await tab(p, 'Board');
      const sel = p.getByLabel('Karten gelb als „bald fällig“ markieren');
      t('Auswahl steht auf „Standard: ab 48 Stunden vorher“', (await sel.locator('option:checked').innerText()) === 'Standard: ab 48 Stunden vorher');
      await sel.selectOption({ label: 'Eigene Stundenzahl' }); await quiet(p);
      const hrs = p.getByLabel('Stunden vor der Fälligkeit');
      t('„Eigene Stundenzahl“ zeigt das Zahlenfeld mit 48', (await hrs.inputValue()) === '48');
      await hrs.fill('999'); await hrs.press('Enter'); await quiet(p);
      t('999 Stunden: Hinweis, nichts gespeichert', (await p.getByText('Eine ganze Zahl von 1 bis 720 eingeben.').count()) >= 1 && (await get()).board.dueSoonHours === 48);
      await hrs.fill('24'); await hrs.press('Enter'); await quiet(p);
      t('24 Stunden gespeichert, Toast', (await get()).board.dueSoonHours === 24 && (await p.getByText('Markierung „bald fällig“ gespeichert').count()) >= 1);
      const v = await axe(p); t(`Reiter Board mit Fälligkeit: 0 Verstöße ${v}`, !v);
      await p.keyboard.press('Escape'); await quiet(p);
      t('… Karte in 30 Stunden nicht mehr gelb', !(await soon(title)));
      // Wecker: fällig in 24 Stunden und 4 Sekunden, also erst grau und nach etwa 4 Sekunden gelb, ohne Neuladen
      await a.patch(`/api/cards/${card2.id}`, { data: { due: new Date(Date.now() + 24 * 36e5 + 4000).toISOString() } });
      await p.waitForFunction(n => !!document.querySelector(`[role=group][aria-label="${n}"]`), late); const before = await soon(late);
      await p.waitForTimeout(5500);
      t('Farbe wechselt von selbst zum Zeitpunkt (grau → gelb)', !before && await soon(late), `vorher ${before}`);
      await openDlg(p); await tab(p, 'Board'); await sel.selectOption({ label: 'nie' }); await quiet(p); await p.keyboard.press('Escape'); await quiet(p);
      t('„nie“: nicht gelb', (await get()).board.dueSoonHours === 0 && !(await soon(late)));
      await openDlg(p); await tab(p, 'Board'); await sel.selectOption({ label: 'Standard: ab 48 Stunden vorher' }); await quiet(p);
      t('Standard: Wert des Boards wieder leer', (await get()).board.dueSoonHours === null);
      await ctx.close();
    } finally { await set({ dueSoonHours: null }); await a.delete(`/api/cards/${card.id}`); await a.delete(`/api/cards/${card2.id}`); }
  }
} finally {
  await set({ bg: orig.bg, icon: orig.icon, iconBg: orig.iconBg, cardBg: orig.cardBg, cardFg: orig.cardFg, name: orig.name }); await a.put(`/api/boards/${id}/prefs`, { data: { bg: null, cardBg: null } });
  for (const l of (await get()).labels) if (!origLabels.includes(l.id)) await a.delete(`/api/labels/${l.id}`);
  await b.close();
}
console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
