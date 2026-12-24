// Messung in Chromium und Firefox: Kartendialog öffnen, Reiter wechseln (Kartendialog, „Board verwalten“), je 10 Durchgänge, Median.
// Gemessen im Browser vom Klick per JS bis zwei Frames nach dem Ergebnis. Nicht in run-all; Aufruf im Playwright-Container (Dev-Stack frisch geseedet):
//   docker run --rm --network host -v "$PWD":/w -w /w mcr.microsoft.com/playwright:v1.65.2-noble node ff-perf.mjs [bg [solid]] [noblur] ['--css=…']
// bg = Board „Produkt-Launch Q4“ bekommt ein buntes Hintergrundbild und Glas-Listen (ändert Daten; solid = deckende Listen),
// noblur = jedes backdrop-filter aus, --css = eigene Regel zum Vergleich. Headless ohne Grafikkarte: nur Verhältnisse vergleichen, Werte schwanken.
// Anlass: Unschärfe hinter Dialogen über Bild und Glas machte Firefox langsam (Reiterwechsel 150–270 ms statt ca. 30 ms).
import { chromium, firefox, request } from 'playwright';
const BASE = 'http://localhost:3000', noblur = process.argv.includes('noblur'), only = process.argv.find(x => x.startsWith('--css='))?.slice(6);
const a = await request.newContext({ baseURL: BASE, storageState: 'alice.json' });
const bid = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
// fn im Browser: findet Element per Funktion, klickt, wartet bis cond() wahr, dann zwei Frames
const run = (p, find, cond) => p.evaluate(async ([f, c]) => {
  const F = new Function('return ' + f)(), C = new Function('return ' + c)();
  const el = F(); if (!el) return -1; const t0 = performance.now(); el.click();
  while (!C()) await new Promise(r => setTimeout(r, 0));
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return Math.round(performance.now() - t0);
}, [find.toString(), cond.toString()]);
if (process.argv.includes('bg')) { // Foto-ähnliches Hintergrundbild + Glas fürs Board
  const b = await chromium.launch(), p = await b.newPage();
  const jpg = Buffer.from((await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 2560; c.height = 1440; const g = c.getContext('2d');
    for (let i = 0; i < 400; i++) { g.fillStyle = `hsl(${Math.random() * 360} 70% ${30 + Math.random() * 40}%)`; g.beginPath(); g.arc(Math.random() * 2560, Math.random() * 1440, 20 + Math.random() * 200, 0, 7); g.fill(); }
    return c.toDataURL('image/jpeg', .85); })).split(',')[1], 'base64'); await b.close();
  const h = { 'x-requested-with': 'pinak' };
  const r = await a.post(`/api/boards/${bid}/background?for=board`, { headers: h, multipart: { file: { name: 'bg.jpg', mimeType: 'image/jpeg', buffer: jpg } } }); console.log('Bild', r.status());
  console.log('Glas', (await a.patch(`/api/boards/${bid}`, { headers: h, data: { listStyle: process.argv.includes('solid') ? 'solid' : 'glass' } })).status());
}
const dlg = () => document.querySelector('[role=dialog][aria-modal]');
for (const [n, eng] of [['Chromium', chromium], ['Firefox', firefox]]) {
  const b = await eng.launch(), ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' }), p = await ctx.newPage();
  const css = noblur ? '*{backdrop-filter:none!important}' : only ?? '';
  if (css) await p.addInitScript(c => addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = c; document.head.append(s); }), css);
  await p.goto(`${BASE}/b/${bid}`); await p.waitForSelector('[role=group]'); await p.waitForTimeout(1500);
  const r = {}; const add = (k, v) => (r[k] ??= []).push(v);
  for (let i = 0; i < 10; i++) {
    await p.evaluate(i => window.__i = i, i);
    add('Karte öffnen', await run(p, () => document.querySelectorAll('section[data-list] [role=group]')[window.__i % 4], () => document.querySelector('[role=dialog][aria-modal] [role=tab]')));
    await p.waitForTimeout(400);
    add('Reiter Verlauf', await run(p, () => [...document.querySelectorAll('[role=tab]')].find(e => e.textContent.startsWith('Verlauf')), () => [...document.querySelectorAll('[role=tab]')].find(e => e.textContent.startsWith('Verlauf'))?.getAttribute('aria-selected') === 'true'));
    await p.waitForTimeout(300);
    add('Reiter Kommentare', await run(p, () => [...document.querySelectorAll('[role=tab]')].find(e => e.textContent.startsWith('Kommentare')), () => [...document.querySelectorAll('[role=tab]')].find(e => e.textContent.startsWith('Kommentare'))?.getAttribute('aria-selected') === 'true'));
    await p.keyboard.press('Escape'); await p.waitForSelector('[role=dialog][aria-modal]', { state: 'detached' }); await p.waitForTimeout(300);
    add('Verwalten öffnen', await run(p, () => document.querySelector('button[aria-label="Board verwalten"]'), () => document.querySelector('[role=dialog][aria-modal] [role=tab]')));
    await p.waitForTimeout(300);
    for (const tb of ['Darstellung', 'Labels', 'Papierkorb', 'Board']) { await p.evaluate(t => window.__t = t, tb);
      add('Reiter ' + tb, await run(p, () => [...document.querySelectorAll('[role=tab]')].find(e => e.textContent.trim() === window.__t), () => [...document.querySelectorAll('[role=tab]')].find(e => e.textContent.trim() === window.__t)?.getAttribute('aria-selected') === 'true')); await p.waitForTimeout(300); }
    await p.keyboard.press('Escape'); await p.waitForSelector('[role=dialog][aria-modal]', { state: 'detached' }); await p.waitForTimeout(300);
  }
  console.log(n, css ? `(CSS: ${css})` : '');
  for (const [k, v] of Object.entries(r)) { const s = v.slice(1).sort((x, y) => x - y); console.log('  ', k.padEnd(20), 'Median', String(s[Math.floor(s.length / 2)]).padStart(5), 'ms   alle', v.join(' ')); }
  await b.close();
}
