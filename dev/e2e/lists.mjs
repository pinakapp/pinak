// Listenkopf: Kartenzahl als Marke neben dem Namen (nie abgeschnitten, Kontrast ≥ 4,5:1, Screenreader-Text, gefiltert „2/5“), auch bei sehr langem Namen; Handy-Reiter
import { launch, BASE, api } from './lib.mjs';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const LONG = 'Sehr lange Listenüberschrift zum Testen der Kürzung 🔎';
const lid = (await (await a.post(`/api/boards/${id}/lists`, { data: { name: LONG } })).json()).id;
for (let i = 0; i < 3; i++) await a.post(`/api/lists/${lid}/cards`, { data: { title: 'Lang ' + i } });
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
// tatsächlicher Kontrast: Text- und Flächenfarbe über ein Canvas auf sRGB zusammensetzen (Tailwind 4 liefert color-mix/oklab)
const contrast = (p, sel) => p.evaluate(sel => {
  const cx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const eff = (...ls) => { cx.clearRect(0, 0, 1, 1); for (const c of ls) { cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); } const [r, g, b] = cx.getImageData(0, 0, 1, 1).data; return [r, g, b]; };
  const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const el = document.querySelector(sel), list = el.closest('section') ?? el.closest('[role=tab]'), lb = eff('#ffffff', getComputedStyle(list).backgroundColor), s = getComputedStyle(el);
  const bg = eff(`rgb(${lb})`, s.backgroundColor), fg = eff(`rgb(${bg})`, s.color); const l1 = lum(fg), l2 = lum(bg); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}, sel);
for (const [name, dev] of [['Desktop', { viewport: { width: 1440, height: 900 } }], ['Handy', phone]]) for (const scheme of ['light', 'dark']) {
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', colorScheme: scheme, ...dev }); const p = await ctx.newPage(); const L = `${name} ${scheme === 'light' ? 'hell' : 'dunkel'}`;
  await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500);
  const sec = p.locator('section[data-list]', { hasText: LONG }).first(); await sec.scrollIntoViewIfNeeded(); await p.waitForTimeout(400);
  const pill = sec.locator('span[title$="Karten"]').first(), h2 = sec.locator('h2').first();
  const pb = await pill.boundingBox(), sb = await sec.boundingBox();
  t(`${L}: Marke bei langem Namen vollständig sichtbar (innerhalb der Liste)`, pb.x >= sb.x && pb.x + pb.width <= sb.x + sb.width + 1, JSON.stringify([pb, sb]));
  t(`${L}: Name wird gekürzt, Überschrift enthält keine Zahl`, (await h2.evaluate(e => e.scrollWidth > e.clientWidth)) && !/\d/.test(await h2.innerText()));
  t(`${L}: Screenreader-Text „3 Karten“`, (await pill.getAttribute('title')) === '3 Karten' && (await pill.locator('.sr-only').innerText()) === '3 Karten');
  const r = await contrast(p, 'section[data-list] span[title$="Karten"]'); t(`${L}: Kontrast der Marke ≥ 4,5:1 (${r.toFixed(2)})`, r >= 4.5);
  if (name === 'Desktop' && scheme === 'light') await p.screenshot({ path: 'shots/listenkopf.png' });
  await ctx.close();
}
{ // gefiltert: „1/3“ mit erklärendem Titel
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500);
  await p.getByRole('button', { name: 'Filter', exact: true }).click(); await p.getByRole('textbox', { name: 'Karten durchsuchen' }).fill('Lang 1'); await p.keyboard.press('Escape'); await p.waitForTimeout(500);
  const sec = p.locator('section[data-list]', { hasText: LONG }).first(), pill = sec.locator('span[title*="gefiltert"]');
  t('gefiltert: Marke zeigt „1/3“ und erklärt im Titel', (await pill.count()) === 1 && (await pill.locator('[aria-hidden]').innerText()) === '1/3' && (await pill.getAttribute('title')) === '1 von 3 Karten (gefiltert)', (await sec.locator('span[title$="Karten"], span[title*="gefiltert"]').first().getAttribute('title')));
  await ctx.close();
}
{ // Handy-Reiter: dieselbe Marke
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', ...phone }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500);
  const tab = p.getByRole('tab').first(); t('Handy-Reiter: Marke mit Kartenzahl, kein „opacity“-Text', (await tab.locator('span[title$="Karte"], span[title$="Karten"]').count()) === 1 && (await tab.locator('.opacity-60').count()) === 0);
  await p.screenshot({ path: 'shots/listenkopf-Handy.png' }); await ctx.close();
}
await a.delete(`/api/lists/${lid}`); await b.close(); console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
