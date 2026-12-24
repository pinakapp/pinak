// Hintergrundbilder: Projektleitung lädt ein Bild für alle hoch, Bearbeiter eines nur für sich; der Browser verkleinert auf höchstens 2560 px (WebP);
// Bild als wählbares Feld, „Bild entfernen“, Board zeigt es abgedunkelt, Kopfzeile bleibt lesbar; axe
import { launch, BASE, api, projectOf } from './lib.mjs';
import { AxeBuilder } from '@axe-core/playwright';
const a = await api('alice.json'), bo = await api('bob.json');
const j = async r => { if (!r.ok()) throw new Error(`${r.url()} ${r.status()}`); return r.status() === 204 ? null : r.json(); };
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const bid = (await a.post('/api/boards', { data: { name: 'Bild-Test', projectId: await projectOf(a) } }).then(j)).id;
const bobId = (await bo.get('/api/me').then(j)).id;
const get = async (who = a) => who.get(`/api/boards/${bid}`).then(j);
const bgOf = p => p.locator('[data-board-scroll], section[data-list]').first().evaluate(e => { let x = e; while (x && !getComputedStyle(x).backgroundImage.includes('url(')) x = x.parentElement; return x ? getComputedStyle(x).backgroundImage : ''; });
try {
  await a.post(`/api/boards/${bid}/members`, { data: { userId: bobId, role: 'editor' } }).then(j);
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1280, height: 1000 } }), p = await ctx.newPage();
  // Testbild im Browser malen: 3200 × 1800 PNG (größer als 2560 px)
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1200);
  const png = Buffer.from((await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 3200; c.height = 1800; const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 3200, 1800);
    gr.addColorStop(0, '#f8e7b0'); gr.addColorStop(1, '#5aa0d8'); g.fillStyle = gr; g.fillRect(0, 0, 3200, 1800); return c.toDataURL('image/png'); })).split(',')[1], 'base64');

  console.log('== Projektleitung: Bild für alle');
  await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Darstellung' }).click();
  const row = p.getByRole('radiogroup', { name: 'Hintergrund', exact: true });
  t('Feld „Eigenes Bild hochladen“ am Ende der Zeile', await row.getByRole('button', { name: 'Eigenes Bild hochladen' }).count() === 1);
  await row.locator('input[type=file]').setInputFiles({ name: 'urlaub.png', mimeType: 'image/png', buffer: png }); await p.waitForTimeout(2500);
  const d1 = await get();
  t('hochgeladen und gleich gewählt', d1.board.bg === 'image' && !!d1.board.bgImage, JSON.stringify(d1.board));
  const info = await p.evaluate(async u => { const r = await fetch(u), bm = await createImageBitmap(await r.blob()); return [r.headers.get('content-type'), bm.width, bm.height]; }, `/api/backgrounds/${d1.board.bgImage}`);
  t('im Browser auf 2560 px verkleinert, als WebP gespeichert', info[0] === 'image/webp' && info[1] === 2560 && info[2] === 1440, String(info));
  t('Feld „Eigenes Bild“ gewählt, Überschrift nennt es', await row.getByRole('radio', { name: 'Eigenes Bild' }).getAttribute('aria-checked') === 'true' && await p.getByRole('heading', { name: /Eigenes Bild · Vorgabe für alle/ }).count() === 1);
  t('„Bild entfernen“ erscheint', await p.getByRole('button', { name: 'Bild entfernen' }).count() === 1);
  const v = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  t('Dialog: axe 0 Verstöße', v.violations.length === 0, v.violations.map(x => `${x.id}×${x.nodes.length}`).join(', '));
  await p.screenshot({ path: 'shots/bild-dialog.png' });
  await row.getByRole('radio', { name: 'Nebel' }).click(); await p.waitForTimeout(800);
  t('andere Farbe wählen behält das Bild als Feld', (await get()).board.bg === 'nebel' && await row.getByRole('radio', { name: 'Eigenes Bild' }).count() === 1);
  await row.getByRole('radio', { name: 'Eigenes Bild' }).click(); await p.waitForTimeout(800);
  t('… und das Bild lässt sich wieder wählen', (await get()).board.bg === 'image');
  await p.keyboard.press('Escape'); await p.waitForTimeout(500);
  t('Board zeigt das Bild (abgedunkelt)', /linear-gradient.*url\(.*\/api\/backgrounds\//.test(await bgOf(p)), await bgOf(p));
  t('Boardname weiß auf dem Bild', await p.locator('header h1, header [data-board-name]').first().evaluate(e => getComputedStyle(e).color).catch(() => '') === 'rgb(255, 255, 255)' || await p.locator('header').first().evaluate(e => getComputedStyle(e).color) === 'rgb(255, 255, 255)');
  await p.screenshot({ path: 'shots/bild-board.png' });
  await ctx.close();

  console.log('== Bearbeiter: eigenes Bild nur für sich');
  const c2 = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 1280, height: 1000 } }), q = await c2.newPage();
  await q.goto(`${BASE}/b/${bid}`); await q.waitForTimeout(1200);
  t('Bob sieht das Bild des Boards', (await bgOf(q)).includes(d1.board.bgImage));
  await q.getByRole('button', { name: 'Ansicht anpassen' }).click(); await q.waitForTimeout(500);
  const mine = q.getByRole('radiogroup', { name: 'Mein Hintergrund' });
  t('Vorgabe-Feld zeigt das Bild des Boards', (await mine.getByRole('radio', { name: /^Vorgabe/ }).evaluate(e => getComputedStyle(e).backgroundImage)).includes(d1.board.bgImage));
  await mine.locator('input[type=file]').setInputFiles({ name: 'meins.png', mimeType: 'image/png', buffer: png }); await q.waitForTimeout(2500);
  const db = await get(bo);
  t('eigenes Bild gespeichert und gewählt', db.prefs.bg === 'image' && !!db.prefs.bgImage && db.prefs.bgImage !== d1.board.bgImage);
  await q.keyboard.press('Escape'); await q.waitForTimeout(500);
  t('Bob sieht sein eigenes Bild', (await bgOf(q)).includes(db.prefs.bgImage));
  t('Alice sieht weiter das Bild des Boards, nicht Bobs', (await get()).prefs.bgImage === null && (await a.get(`/api/backgrounds/${db.prefs.bgImage}`)).status() === 404);
  await q.getByRole('button', { name: 'Ansicht anpassen' }).click(); await q.waitForTimeout(500);
  await q.getByRole('button', { name: 'Bild entfernen' }).click(); await q.waitForTimeout(1000);
  const db2 = await get(bo);
  t('„Bild entfernen“: zurück auf Vorgabe', db2.prefs.bg === null && db2.prefs.bgImage === null && await mine.getByRole('radio', { name: /^Vorgabe/ }).getAttribute('aria-checked') === 'true');
  await c2.close();

  console.log('== Falsche Datei');
  const c3 = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1280, height: 1000 } }), r = await c3.newPage();
  await r.goto(`${BASE}/b/${bid}`); await r.waitForTimeout(1200);
  await r.getByRole('button', { name: 'Board verwalten' }).click(); await r.getByRole('tab', { name: 'Darstellung' }).click();
  await r.getByRole('radiogroup', { name: 'Hintergrund', exact: true }).locator('input[type=file]').setInputFiles({ name: 'notiz.txt', mimeType: 'text/plain', buffer: Buffer.from('hallo') }); await r.waitForTimeout(800);
  t('Textdatei: Hinweis, nichts geändert', await r.getByText('Bitte ein Bild als JPG, PNG oder WebP wählen').count() === 1 && (await get()).board.bgImage === d1.board.bgImage);
  await c3.close();
} finally {
  await a.delete(`/api/boards/${bid}`);
  await b.close();
}
console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalles ok'); process.exit(fails ? 1 : 0);
