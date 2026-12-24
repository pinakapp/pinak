// Hinzufügen-Feld (AddItem; Karten als Entwurfskarte DraftCard; leere Liste ohne gestricheltes Feld, nur der normale Knopf): Enter mit Titel legt an und lässt das Feld offen (Fokus bleibt), Enter im leeren Feld (auch nur Leerzeichen)
// schließt wie Esc und gibt den Fokus an „+ Karte hinzufügen“ zurück; beim „+“ im Listenkopf an das „+“; Klick daneben schließt ohne Fokus zu stehlen; Checklisten-Eintrag im Kartendialog.
// Nach dem Anlegen einer Karte until statt quiet: die Oberfläche liest die Antwort von POST …/cards nicht aus, Playwright meldet sie deshalb nie als fertig
import { launch, BASE, api, projectOf, quiet, track, until } from './lib.mjs';
const a = await api('alice.json'); const j = async r => { if (!r.ok()) throw new Error(`${r.url()} ${r.status()}`); return r.status() === 204 ? null : r.json(); };
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const bid = (await a.post('/api/boards', { data: { name: 'Hinzufügen-Test', projectId: await projectOf(a) } }).then(j)).id;
const cards = async () => (await a.get(`/api/boards/${bid}`).then(j)).cards.map(c => c.title);
const frames = p => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); // nach dem ersten Anlegen hängt quiet (siehe oben), für Fokus und Öffnen/Schließen genügen zwei Frames
const focused = p => p.evaluate(() => { const e = document.activeElement; return e ? (e.getAttribute('aria-label') || e.textContent || e.tagName).trim() : ''; });
try {
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' }), p = await ctx.newPage(); track(p);
  await p.goto(`${BASE}/b/${bid}`); await quiet(p);
  const list = p.locator('section[data-list]').first(), add = list.getByRole('button', { name: 'Karte hinzufügen', exact: true }), field = list.getByRole('textbox', { name: 'Titel der Karte' });
  console.log('== Leere Liste');
  t('leere Liste: nur der normale Knopf „Karte hinzufügen“, kein gestricheltes Feld', await add.count() === 1 && await list.getByText('Noch keine Karten').count() === 0 && await list.locator('.border-dashed').count() === 0);
  console.log('== Unten in der Liste');
  await add.click();
  t('Entwurfskarte statt Formular: Hinweis Enter/Esc, kein blauer Knopf', await list.getByText('Enter fügt hinzu · Esc schließt').count() === 1 && await list.locator('.bg-brand-600').count() === 0);
  await field.fill('Zeile eins\nZeile zwei'); t('eingefügte Zeilen werden ein Titel', await field.inputValue() === 'Zeile eins Zeile zwei', await field.inputValue()); await field.fill(''); await field.fill('Eins'); await field.press('Enter'); await until(async () => (await cards()).includes('Eins'));
  await field.fill('Zwei'); await field.press('Enter'); await until(async () => (await cards()).includes('Zwei'));
  t('Enter mit Titel legt an, Feld bleibt offen mit Fokus', JSON.stringify((await cards()).sort()) === '["Eins","Zwei"]' && await field.evaluate(e => e === document.activeElement), JSON.stringify(await cards()));
  await field.press('Enter'); await frames(p);
  t('Enter im leeren Feld schließt', await field.count() === 0 && await add.count() === 1);
  t('… Fokus wieder auf „Karte hinzufügen“', await focused(p) === 'Karte hinzufügen', await focused(p));
  t('… keine leere Karte angelegt', (await cards()).length === 2);
  await p.keyboard.press('Enter'); await frames(p);
  t('Enter auf dem Knopf öffnet wieder', await field.count() === 1);
  await field.fill('   '); await field.press('Enter'); await frames(p);
  t('nur Leerzeichen gilt als leer: schließt', await field.count() === 0 && (await cards()).length === 2);
  await add.click(); await field.press('Escape'); await frames(p);
  t('Esc schließt, Fokus zurück', await field.count() === 0 && await focused(p) === 'Karte hinzufügen');
  await add.click(); await p.locator('header h1').click(); await frames(p);
  t('Klick daneben schließt, ohne den Fokus zurückzuholen', await field.count() === 0 && await focused(p) !== 'Karte hinzufügen');
  console.log('== „+“ im Listenkopf');
  const plus = list.getByRole('button', { name: /^Karte oben in/ });
  await plus.click(); await field.fill('Oben'); await field.press('Enter'); await until(async () => (await cards()).includes('Oben'));
  t('„+“: Enter legt oben an, Feld bleibt offen', (await cards()).includes('Oben') && await field.count() === 1);
  await field.press('Enter'); await frames(p);
  t('„+“: Enter im leeren Feld schließt, Fokus auf dem „+“', await field.count() === 0 && /^Karte oben in/.test(await focused(p)), await focused(p));
  console.log('== In eine leere Liste ziehen');
  const empty2 = p.locator('section[data-list]').nth(1), gap = async () => empty2.evaluate(s => s.querySelector('[data-cards]').getBoundingClientRect().height);
  t('leere Liste ohne Lücke über dem Knopf (nur der Innenabstand, den negative Ränder ausgleichen; mit Ablagefläche 40 px)', await gap() <= 12, String(await gap()));
  { const c = await list.getByRole('group').filter({ hasText: 'Eins' }).boundingBox(), h = await empty2.boundingBox();
    const x0 = c.x + c.width / 2, y0 = c.y + c.height / 2, x1 = h.x + h.width / 2, y1 = h.y + 40;
    await p.mouse.move(x0, y0); await p.mouse.down(); for (let i = 1; i <= 16; i++) { await p.mouse.move(x0 + (x1 - x0) * i / 16, y0 + (y1 - y0) * i / 16); await p.waitForTimeout(20); }
    await p.waitForTimeout(200); await p.mouse.up(); }
  const lid2 = await empty2.getAttribute('data-list');
  await until(async () => (await a.get(`/api/boards/${bid}`).then(j)).cards.some(c => c.title === 'Eins' && c.listId === lid2)).catch(() => {});
  t('Karte lässt sich in die leere Liste ziehen', (await a.get(`/api/boards/${bid}`).then(j)).cards.some(c => c.title === 'Eins' && c.listId === lid2));
  console.log('== Checkliste im Kartendialog');
  await list.getByRole('group').first().click(); await p.getByRole('dialog').getByRole('button', { name: 'Neue Checkliste' }).waitFor();
  const dlg = p.getByRole('dialog');
  await dlg.getByRole('button', { name: 'Neue Checkliste' }).click(); const ct = dlg.getByRole('textbox', { name: 'Titel der Checkliste' });
  await ct.fill('Schritte'); await ct.press('Enter'); await frames(p);
  await ct.press('Enter'); await frames(p);
  t('Checkliste: Enter im leeren Feld schließt, Dialog bleibt offen', await ct.count() === 0 && await dlg.count() === 1 && await focused(p) === 'Neue Checkliste', await focused(p));
  await ctx.close();
  console.log('== Handy');
  const mc = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' }), m = await mc.newPage(); track(m);
  await m.goto(`${BASE}/b/${bid}`); await quiet(m);
  const ml = m.locator('section[data-list]').first(); await ml.getByRole('button', { name: 'Karte hinzufügen', exact: true }).tap(); await frames(m);
  const mAdd = ml.getByRole('button', { name: 'Hinzufügen', exact: true }), mCancel = ml.getByRole('button', { name: 'Abbrechen', exact: true });
  t('Handy: „Abbrechen“ und „Hinzufügen“ mit ≥ 44 px, kein Tastenhinweis', (await mAdd.boundingBox()).height >= 44 && (await mCancel.boundingBox()).height >= 44 && await ml.getByText('Enter fügt hinzu · Esc schließt').count() === 0);
  await ml.getByRole('textbox', { name: 'Titel der Karte' }).fill('Vom Handy'); await mAdd.tap(); await until(async () => (await cards()).includes('Vom Handy'));
  t('Handy: „Hinzufügen“ legt an', (await cards()).includes('Vom Handy'));
  await mCancel.tap(); await frames(m);
  t('Handy: „Abbrechen“ schließt', await ml.getByRole('textbox', { name: 'Titel der Karte' }).count() === 0);
  await mc.close();
} finally { await a.delete(`/api/boards/${bid}`); await b.close(); }
console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalles ok'); process.exit(fails ? 1 : 0);
