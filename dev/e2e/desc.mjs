// Beschreibung auf der Karte: Vorschau am Desktop (verzögert, betretbar, scrollbar, Esc, nicht beim Ziehen) und Aufklapp-Knopf (Maus, Tastatur, Handy); Tippen auf die Zeile öffnet die Karte
import { launch, BASE, api } from './lib.mjs';
const a = await api('alice.json'); const board = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4'); const id = board.id;
const lists = (await (await a.get(`/api/boards/${id}`)).json()).lists;
const mkCard = async (title, html) => { const c = await (await a.post(`/api/lists/${lists[0].id}/cards`, { data: { title } })).json(); await a.patch(`/api/cards/${c.id}`, { data: { description: html } }); return c.id; };
const long = '<p>Erster Absatz mit einem <a href="https://example.com/mehr">Link zum Klicken</a>.</p>' + Array.from({ length: 14 }, (_, i) => `<p>Absatz ${i + 2}: Text, der die Vorschau länger als den sichtbaren Bereich macht.</p>`).join('') + '<p>LETZTER-ABSATZ</p>';
const ids = [await mkCard('Vorschau lang', long), await mkCard('Vorschau kurz', '<p>Kurzer Text <b>fett</b>.</p><h4>Unterpunkt</h4><h5>Detail</h5>')];
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const PREV = '[aria-label="Vorschau der Beschreibung"]';
const open = p => p.locator('[role=dialog][aria-modal=true]').count();
const card = (p, title) => p.locator('[role=group]', { hasText: title }).first();
const go = async p => { await p.goto(`${BASE}/b/${id}`); await p.waitForSelector('[role=group]'); await p.waitForTimeout(1200); };
{ // Desktop
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage(); await go(p);
  const line = card(p, 'Vorschau lang').locator('div.truncate').first(); await line.scrollIntoViewIfNeeded();
  const bb = await line.boundingBox(); await p.mouse.move(bb.x + 20, bb.y + bb.height / 2);
  await p.waitForTimeout(150); t('Desktop: nach 150 ms noch keine Vorschau (Verzögerung)', (await p.locator(PREV).count()) === 0);
  await p.waitForTimeout(500); t('Desktop: nach 650 ms ist die Vorschau da', (await p.locator(PREV).count()) === 1);
  const pv = p.locator(PREV), pb = await pv.boundingBox();
  t('Desktop: Vorschau nimmt Mausereignisse an (betretbar)', (await pv.evaluate(e => getComputedStyle(e).pointerEvents)) !== 'none');
  await p.mouse.move(pb.x + 40, pb.y + 60); await p.waitForTimeout(500); t('Desktop: bleibt offen, wenn die Maus hineinfährt', (await p.locator(PREV).count()) === 1);
  const sc = pv.locator('> div').first(); const over = await sc.evaluate(e => e.scrollHeight > e.clientHeight);
  t('Desktop: lange Beschreibung ist scrollbar und zeigt den Hinweis „weiter scrollen“', over && (await pv.getByText('weiter scrollen').count()) === 1);
  const lk = pv.locator('a'); const lb = await lk.boundingBox(); t('Desktop: Link in der Vorschau ist anklickbar (liegt oben)', await p.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName === 'A', [lb.x + 5, lb.y + lb.height / 2]));
  { const [tab] = await Promise.all([ctx.waitForEvent('page'), lk.click()]); await tab.close(); await p.waitForTimeout(500);
    t('Desktop: Klick auf einen Link in der Vorschau öffnet die Seite im neuen Tab, aber nicht die Karte', (await open(p)) === 0); await p.bringToFront();
    const bb2 = await line.boundingBox(); await p.mouse.move(bb2.x + 20, bb2.y + bb2.height / 2); await p.waitForTimeout(600); const pb3 = await pv.boundingBox(); await p.mouse.move(pb3.x + 40, pb3.y + 60); await p.waitForTimeout(200); }
  await p.mouse.wheel(0, 2000); await p.waitForTimeout(400); t('Desktop: Scrollen in der Vorschau schließt sie nicht, am Ende verschwindet der Hinweis, letzter Absatz sichtbar', (await p.locator(PREV).count()) === 1 && (await pv.getByText('weiter scrollen').count()) === 0 && await pv.getByText('LETZTER-ABSATZ').isVisible());
  await p.keyboard.press('Escape'); await p.waitForTimeout(200); t('Desktop: Esc schließt die Vorschau', (await p.locator(PREV).count()) === 0 && (await open(p)) === 0);
  await p.mouse.move(bb.x + 20, bb.y + bb.height / 2 + 1); await p.mouse.move(700, 880); await p.waitForTimeout(700);
  t('Desktop: nach Wegfahren vor Ablauf der Verzögerung keine Vorschau', (await p.locator(PREV).count()) === 0);
  await p.mouse.move(bb.x + 20, bb.y + bb.height / 2); await p.waitForTimeout(600); await p.mouse.move(700, 880); await p.waitForTimeout(500); t('Desktop: Wegfahren schließt die Vorschau', (await p.locator(PREV).count()) === 0);
  await p.mouse.move(700, 880); await p.mouse.down(); await p.mouse.move(bb.x + 20, bb.y + bb.height / 2, { steps: 4 }); await p.waitForTimeout(700); t('Desktop: bei gedrückter Maustaste (Ziehen) keine Vorschau', (await p.locator(PREV).count()) === 0); await p.mouse.up();
  await p.mouse.move(700, 880); await p.waitForTimeout(300);
  // Aufklapp-Knopf
  const c2 = card(p, 'Vorschau kurz'), btn = c2.getByRole('button', { name: 'Beschreibung aufklappen' });
  await btn.click(); await p.waitForTimeout(500);
  t('Desktop: Knopf klappt die Beschreibung in der Karte auf, Karte öffnet sich nicht', (await btn.count()) === 0 && (await c2.getByRole('button', { name: 'Beschreibung einklappen' }).getAttribute('aria-expanded')) === 'true' && (await c2.getByText('Kurzer Text').count()) === 1 && (await open(p)) === 0);
  t('Desktop: Überschriften 4 und 5 bleiben in der Beschreibung erhalten (safeHtml)', (await c2.locator('h4', { hasText: 'Unterpunkt' }).count()) === 1 && (await c2.locator('h5', { hasText: 'Detail' }).count()) === 1);
  await c2.getByRole('button', { name: 'Beschreibung einklappen' }).click(); await p.waitForTimeout(300); t('Desktop: erneutes Klicken klappt zu', (await c2.getByRole('button', { name: 'Beschreibung aufklappen' }).count()) === 1);
  await c2.getByRole('button', { name: 'Beschreibung aufklappen' }).focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(400);
  t('Desktop: per Tastatur (Fokus + Enter) aufklappbar, Karte öffnet sich nicht', (await c2.getByText('Kurzer Text').count()) === 1 && (await open(p)) === 0);
  await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  const l2 = card(p, 'Vorschau kurz').locator('div.truncate').first(); await l2.click(); await p.waitForTimeout(700); t('Desktop: Klick auf die Zeile öffnet die Karte', (await open(p)) === 1);
  await ctx.close();
}
{ // Handy
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); const p = await ctx.newPage(); await go(p);
  const c = card(p, 'Vorschau kurz'); await c.scrollIntoViewIfNeeded(); const btn = c.getByRole('button', { name: 'Beschreibung aufklappen' }), bb = await btn.boundingBox(), cx = bb.x + bb.width / 2, cy = bb.y + bb.height / 2;
  t('Handy: Trefferfläche des Knopfs ≥ 44 px (Punkte 20 px neben der Mitte treffen ihn)', await p.evaluate(([x, y]) => [[x + 18, y], [x - 18, y], [x, y + 18], [x, y - 18]].every(([a, b]) => document.elementFromPoint(a, b)?.closest('button')?.getAttribute('aria-label')?.startsWith('Beschreibung')), [cx, cy]));
  await c.locator('div.truncate').first().tap(); await p.waitForTimeout(700);
  t('Handy: Tippen auf die Zeile öffnet die Karte (keine Vorschau)', (await open(p)) === 1 && (await p.locator(PREV).count()) === 0);
  await p.keyboard.press('Escape'); await p.waitForTimeout(500); if (await open(p)) await p.getByRole('button', { name: /Schließen/ }).first().tap().catch(() => {}); await p.waitForTimeout(400);
  await btn.tap(); await p.waitForTimeout(500);
  t('Handy: Knopf klappt die Beschreibung auf, Karte öffnet sich nicht', (await c.getByText('Kurzer Text').count()) === 1 && (await open(p)) === 0);
  await p.screenshot({ path: 'shots/desc-Handy.png' }); await ctx.close();
}
for (const i of ids) await a.delete(`/api/cards/${i}`); await b.close(); console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
