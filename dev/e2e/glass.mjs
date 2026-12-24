// Listen als Glas (stärker: hell 50 %, dunkel 30 %, Fläche hinter „Karte hinzufügen“, nur beim Darüberfahren): Wahl „Deckend | Glas“ nur mit Hintergrundbild, Vorgabe der Projektleitung, eigene Wahl („Vorgabe“) für alle anderen,
// Listen durchscheinend mit Unschärfe, Karten deckend; Kontrast der Schrift auf der Liste über einem unruhigen Bild (schlechtestes Pixel, hell und dunkel);
// „Transparenz reduzieren“ = deckend; ohne Bild kein Glas; axe
import { launch, BASE, api, projectOf, quiet, track } from './lib.mjs';
import { AxeBuilder } from '@axe-core/playwright';
const a = await api('alice.json'), bo = await api('bob.json');
const j = async r => { if (!r.ok()) throw new Error(`${r.url()} ${r.status()}`); return r.status() === 204 ? null : r.json(); };
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const bid = (await a.post('/api/boards', { data: { name: 'Glas-Test', projectId: await projectOf(a) } }).then(j)).id;
const bobId = (await bo.get('/api/me').then(j)).id;
const get = async (who = a) => who.get(`/api/boards/${bid}`).then(j);
const opts = { locale: 'de-AT', viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' };
const isGlass = p => p.locator('section[data-list]').first().evaluate(e => !!e.closest('.glass') && getComputedStyle(e).backdropFilter.includes('blur'));
const lum = ([r, g, b]) => { const f = c => (c /= 255) <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; return .2126 * f(r) + .7152 * f(g) + .0722 * f(b); };
const ratio = (x, y) => { const [m, n] = [lum(x), lum(y)].sort((u, v) => v - u); return (m + .05) / (n + .05); };
// Schrift ausblenden und die Fläche dahinter abfotografieren: schlechtestes Pixel gegen die Schriftfarbe (Listenname, Kartenzahl, „Karte hinzufügen“)
async function worst(p) {
  const tg = await p.evaluate(() => [...document.querySelectorAll('section[data-list]')].flatMap(sec => [['Name', sec.querySelector('h2')], ['Zahl', sec.querySelector('span[title]')], ['Karte hinzufügen', [...sec.querySelectorAll('button')].find(x => /Karte hinzuf/.test(x.textContent))]]
    .filter(([, e]) => e).map(([k, e]) => { const r = e.getBoundingClientRect(), g = document.createElement('canvas').getContext('2d', { willReadFrequently: true }); g.fillStyle = getComputedStyle(e).color; g.fillRect(0, 0, 1, 1); const ix = k === 'Karte hinzufügen' ? 8 : k === 'Zahl' ? 4 : 0, iy = k === 'Name' ? 0 : 3; // nur die Innenfläche: in den runden Ecken steht keine Schrift
      return { k, c: [...g.getImageData(0, 0, 1, 1).data].slice(0, 3), x: r.x + ix, y: r.y + iy, w: r.width - 2 * ix, h: r.height - 2 * iy }; })));
  const st = await p.addStyleTag({ content: 'section[data-list] :is(h2, button, span[title]):not(#_), section[data-list] :is(h2, button, span[title]) *:not(#_) { color: transparent !important }' });
  await p.waitForTimeout(100); const res = {};
  for (const q of tg) {
    const png = await p.screenshot({ clip: { x: q.x, y: q.y, width: q.w, height: q.h } });
    const px = await p.evaluate(async s => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; const g = c.getContext('2d'); g.drawImage(i, 0, 0); return [...g.getImageData(0, 0, c.width, c.height).data]; }, png.toString('base64'));
    for (let i = 0; i < px.length; i += 4) res[q.k] = Math.min(res[q.k] ?? 99, ratio(q.c, [px[i], px[i + 1], px[i + 2]]));
  }
  await st.evaluate(e => e.remove()); return res;
}
try {
  await a.post(`/api/boards/${bid}/members`, { data: { userId: bobId, role: 'editor' } }).then(j);
  const lid = (await get()).lists[0].id; for (const x of ['Eins', 'Zwei']) await a.post(`/api/lists/${lid}/cards`, { data: { title: x } }).then(j);
  const ctx = await b.newContext({ ...opts, storageState: 'alice.json' }), p = await ctx.newPage(); track(p);
  await p.goto(`${BASE}/b/${bid}`); await quiet(p);
  console.log('== Ohne Bild');
  await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Darstellung' }).click(); await quiet(p);
  t('kein Abschnitt „Listen“ ohne Bild', await p.getByRole('radiogroup', { name: 'Listen' }).count() === 0);
  await a.patch(`/api/boards/${bid}`, { data: { listStyle: 'glass' } }).then(j);
  // unruhiges Testbild: harte schwarze, weiße und farbige Streifen (schlechtester Fall für Schrift auf Glas)
  const jpg = Buffer.from((await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 1600; c.height = 900; const g = c.getContext('2d'), cols = ['#000', '#fff', '#e11d48', '#facc15', '#16a34a', '#1e3a8a'];
    for (let x = 0; x < 1600; x += 40) for (let y = 0; y < 900; y += 30) { g.fillStyle = cols[(x / 40 * 7 + y / 30 * 3) % cols.length]; g.fillRect(x, y, 40, 30); } return c.toDataURL('image/jpeg', .9); })).split(',')[1], 'base64');
  { const u = await ctx.newPage(); await u.goto(`${BASE}/b/${bid}`); await u.getByRole('button', { name: 'Board verwalten' }).click(); await u.getByRole('tab', { name: 'Darstellung' }).click();
    await u.getByRole('radiogroup', { name: 'Hintergrund', exact: true }).locator('input[type=file]').setInputFiles({ name: 'streifen.jpg', mimeType: 'image/jpeg', buffer: jpg });
    await u.waitForFunction(() => document.querySelectorAll('[role=radiogroup][aria-label="Listen"]').length === 1, null, { timeout: 15000 }).catch(() => {}); await u.close(); }
  await p.goto(`${BASE}/b/${bid}`); await quiet(p);
  await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Darstellung' }).click(); await quiet(p);

  console.log('== Projektleitung: Vorgabe für alle');
  const row = p.getByRole('radiogroup', { name: 'Listen' });
  t('mit Bild: Abschnitt „Listen“ mit Deckend | Glas', await row.getByRole('radio').count() === 2, String(await row.getByRole('radio').count()));
  t('Glas gewählt (vorher per Schnittstelle gesetzt), Überschrift nennt es', await row.getByRole('radio', { name: 'Glas' }).getAttribute('aria-checked') === 'true' && await p.getByRole('heading', { name: /Glas · Vorgabe für alle/ }).count() === 1);
  const v = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  t('Dialog: axe 0 Verstöße', v.violations.length === 0, v.violations.map(x => `${x.id}×${x.nodes.length}`).join(', '));
  await row.getByRole('radio', { name: 'Deckend' }).click(); await quiet(p);
  t('Deckend gespeichert', (await get()).board.listStyle === 'solid');
  await row.getByRole('radio', { name: 'Glas' }).click(); await quiet(p);
  t('Glas gespeichert', (await get()).board.listStyle === 'glass');
  await p.keyboard.press('Escape'); await quiet(p);
  t('Board: Listen als Glas (Unschärfe)', await isGlass(p));
  // Regression: die Glas-Regel darf nicht in einer Medienabfrage stehen (Safari/Firefox kennen prefers-reduced-transparency nicht; „not (…)“ war dort falsch, also nie Glas)
  t('Glas-Regel gilt ohne Medienabfrage (auch in Safari und Firefox)', await p.evaluate(() => [...document.styleSheets].flatMap(sh => { const out = []; const walk = (rs, media) => { for (const r of rs) { if (r.cssRules && !r.selectorText) walk(r.cssRules, media || r instanceof CSSMediaRule); else if (r.selectorText === '.glass .surface-list') out.push(media); } }; try { walk(sh.cssRules, false); } catch {} return out; }).includes(false)));
  t('Karten bleiben deckend', await p.locator('section[data-list] .surface-card').first().evaluate(e => { const c = getComputedStyle(e).backgroundColor; return !c.startsWith('rgba') || c.endsWith(', 1)'); }), await p.locator('section[data-list] .surface-card').first().evaluate(e => getComputedStyle(e).backgroundColor));
  // Firefox langsam: keine Unschärfe hinter Dialogen (Firefox rechnete sie über Bild und Glas bei jeder Änderung im Dialog neu); die Listen bleiben Glas
  await p.locator('section[data-list] [role=group]').first().click({ position: { x: 10, y: 10 } }); await quiet(p);
  t('Kartendialog offen: Hintergrund des Dialogs ohne Unschärfe, Listen bleiben Glas', await isGlass(p) && await p.locator('.fixed.inset-0.z-50').evaluate(e => getComputedStyle(e).backdropFilter === 'none'));
  await p.keyboard.press('Escape'); await quiet(p);
  let w = await worst(p);
  t('helles Schema: Schrift auf der Liste ≥ 4,5:1 über dem Streifenbild', Object.values(w).every(x => x >= 4.5), JSON.stringify(w)); console.log('       ', JSON.stringify(w));
  await p.screenshot({ path: 'shots/glas-board.png' });
  await p.emulateMedia({ colorScheme: 'dark' }); await quiet(p);
  w = await worst(p);
  t('dunkles Schema: ≥ 4,5:1', Object.values(w).every(x => x >= 4.5), JSON.stringify(w)); console.log('       ', JSON.stringify(w));
  await p.emulateMedia({ colorScheme: 'light' });
  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] }); await quiet(p);
  t('„Transparenz reduzieren“: Listen deckend', !(await isGlass(p)) && await p.locator('section[data-list]').first().evaluate(e => getComputedStyle(e).backgroundColor === 'rgb(241, 242, 244)'));
  await cdp.send('Emulation.setEmulatedMedia', { features: [] });
  await ctx.close();

  console.log('== Bearbeiter: eigene Wahl');
  const c2 = await b.newContext({ ...opts, storageState: 'bob.json' }), q = await c2.newPage(); track(q);
  await q.goto(`${BASE}/b/${bid}`); await quiet(q);
  t('Bob sieht die Vorgabe Glas', await isGlass(q));
  await q.getByRole('button', { name: 'Ansicht anpassen' }).click(); await quiet(q);
  const mine = q.getByRole('radiogroup', { name: 'Listen' });
  t('Vorgabe | Deckend | Glas, Vorgabe gewählt', await mine.getByRole('radio').count() === 3 && await mine.getByRole('radio', { name: 'Vorgabe' }).getAttribute('aria-checked') === 'true');
  await mine.getByRole('radio', { name: 'Deckend' }).click(); await quiet(q);
  t('eigene Wahl gespeichert', (await get(bo)).prefs.listStyle === 'solid');
  await q.keyboard.press('Escape'); await quiet(q);
  t('Bob sieht deckende Listen', !(await isGlass(q)));
  t('Alice bleibt bei der Vorgabe', (await get()).prefs.listStyle === null && (await get()).board.listStyle === 'glass');
  await q.getByRole('button', { name: 'Ansicht anpassen' }).click(); await quiet(q);
  await mine.getByRole('radio', { name: 'Vorgabe' }).click(); await quiet(q); await q.keyboard.press('Escape'); await quiet(q);
  t('zurück zur Vorgabe: Glas', (await get(bo)).prefs.listStyle === null && await isGlass(q));
  console.log('== Handy');
  await c2.close();
  const c3 = await b.newContext({ ...opts, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, storageState: 'bob.json' }), m = await c3.newPage(); track(m);
  await m.goto(`${BASE}/b/${bid}`); await quiet(m);
  t('Handy: Glas', await isGlass(m));
  const v2 = await new AxeBuilder({ page: m }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  t('Handy: axe 0 Verstöße', v2.violations.length === 0, v2.violations.map(x => `${x.id}×${x.nodes.length}`).join(', '));
  await m.screenshot({ path: 'shots/glas-handy.png' });
  await c3.close();

  console.log('== Bild entfernt');
  await a.patch(`/api/boards/${bid}`, { data: { bg: 'minze' } }).then(j);
  const c4 = await b.newContext({ ...opts, storageState: 'alice.json' }), r = await c4.newPage(); track(r);
  await r.goto(`${BASE}/b/${bid}`); await quiet(r);
  t('andere Hintergrundfarbe: kein Glas, obwohl Glas gewählt ist', !(await isGlass(r)) && (await get()).board.listStyle === 'glass');
  await c4.close();
} finally {
  await a.delete(`/api/boards/${bid}`);
  await b.close();
}
console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalles ok'); process.exit(fails ? 1 : 0);
