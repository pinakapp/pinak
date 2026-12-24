// Listen als Glas in Firefox und WebKit (Safari): früher fehlte dort das Glas, weil die Regel in „@media not (prefers-reduced-transparency: reduce)“ stand
// und diese Abfrage nur Chromium kennt. Läuft nicht in run-all (braucht Firefox/WebKit), sondern im Playwright-Container gegen den Dev-Stack:
//   cd dev/e2e && docker run --rm --network host -v "$PWD":/w -w /w mcr.microsoft.com/playwright:v1.65.2-noble node glass-browsers.mjs
// (Version des Images = Version von playwright in package.json)
import { chromium, firefox, webkit, request } from 'playwright';
const BASE = 'http://localhost:3000';
const a = await request.newContext({ baseURL: BASE, storageState: 'alice.json', extraHTTPHeaders: { 'x-requested-with': 'pinak' } });
const j = async r => { if (!r.ok()) throw new Error(`${r.url()} ${r.status()}`); return r.status() === 204 ? null : r.json(); };
let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const pid = (await a.get('/api/projects').then(j)).find(p => p.canCreateBoards).id;
const bid = (await a.post('/api/boards', { data: { name: 'Glas-Browser', projectId: pid } }).then(j)).id;
try {
  const lid = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].id; await a.post(`/api/lists/${lid}/cards`, { data: { title: 'Eins' } }).then(j);
  await a.patch(`/api/boards/${bid}`, { data: { listStyle: 'glass' } }).then(j);
  { // Bild über die Oberfläche hochladen (der Browser verkleinert es wie in der App)
    const b = await chromium.launch(), p = await (await b.newContext({ storageState: 'alice.json', locale: 'de-AT' })).newPage(); await p.goto(`${BASE}/b/${bid}`);
    const jpg = Buffer.from((await p.evaluate(() => { const c = document.createElement('canvas'); c.width = 1600; c.height = 900; const g = c.getContext('2d'), gr = g.createLinearGradient(0, 0, 1600, 900);
      gr.addColorStop(0, '#f97316'); gr.addColorStop(.5, '#0ea5e9'); gr.addColorStop(1, '#16a34a'); g.fillStyle = gr; g.fillRect(0, 0, 1600, 900); return c.toDataURL('image/jpeg', .9); })).split(',')[1], 'base64');
    await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Darstellung' }).click();
    await p.getByRole('radiogroup', { name: 'Hintergrund', exact: true }).locator('input[type=file]').setInputFiles({ name: 'v.jpg', mimeType: 'image/jpeg', buffer: jpg });
    await p.waitForFunction(() => document.querySelectorAll('[role=radiogroup][aria-label="Listen"]').length === 1, null, { timeout: 20000 }); await b.close();
  }
  for (const [n, eng] of [['Firefox', firefox], ['WebKit (Safari)', webkit]]) for (const scheme of ['light', 'dark']) {
    const b = await eng.launch(), ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1280, height: 800 }, serviceWorkers: 'block', colorScheme: scheme }), p = await ctx.newPage();
    // nur im HTTP-Dev-Stack: WebKit stuft wegen upgrade-insecure-requests der CSP alle Dateien auf https hoch (in der Produktion mit https ohne Bedeutung)
    if (eng === webkit) await ctx.route('**/*', async r => { const res = await r.fetch(); const h = { ...res.headers() }; delete h['content-security-policy']; await r.fulfill({ response: res, headers: h }); });
    await p.goto(`${BASE}/b/${bid}`); await p.waitForSelector('section[data-list]', { timeout: 20000 }); await p.waitForTimeout(800);
    const s = await p.locator('section[data-list]').first().evaluate(e => { const c = getComputedStyle(e); return { cls: !!e.closest('.glass'), bg: c.backgroundColor, bf: c.backdropFilter || c.webkitBackdropFilter || '' }; });
    const alpha = +(s.bg.match(/\/\s*([\d.]+)\)|rgba\([^)]*,\s*([\d.]+)\)/)?.slice(1).find(Boolean) ?? 1);
    t(`${n}, ${scheme === 'light' ? 'hell' : 'dunkel'}: Liste durchscheinend mit Unschärfe`, s.cls && alpha < .8 && s.bf.includes('blur'), JSON.stringify(s));
    await ctx.unrouteAll({ behavior: 'ignoreErrors' }); await b.close();
  }
} finally { await a.delete(`/api/boards/${bid}`); }
console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalles ok'); process.exit(fails ? 1 : 0);
