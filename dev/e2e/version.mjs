// Versionsanzeige: Board-Menü (Fußzeile), nicht auf der Anmeldeseite; Abgleich mit der Server-Version
import { readFileSync } from 'node:fs';
import { request } from 'playwright';
import { launch, BASE, api } from './lib.mjs';
const VER = JSON.parse(readFileSync('../../package.json', 'utf8')).version;
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
t(`GET /api/version liefert ${VER} (package.json)`, (await (await a.get('/api/version')).json()).version === VER);
const anon = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { 'x-requested-with': 'pinak' } }); t('/api/version ohne Anmeldung: 401', (await anon.get('/api/version')).status() === 401);
{ const ctx = await b.newContext({ locale: 'de-AT' }); const p = await ctx.newPage(); await p.goto(BASE); await p.waitForTimeout(800); t(`Anmeldeseite zeigt keine Version`, (await p.getByText(VER).count()) === 0 && (await p.getByRole('heading', { name: 'Pinak' }).count()) === 1); await ctx.close(); }
for (const [name, dev] of [['Desktop', { viewport: { width: 1440, height: 900 } }], ['Handy', phone]]) {
  const open = async p => { await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500); await p.getByRole('button', { name: 'Hauptmenü' }).click(); await p.waitForTimeout(600); };
  { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', ...dev }); const p = await ctx.newPage(); await open(p);
    const dlg = p.getByRole('dialog', { name: 'Hauptmenü' }); t(`${name}: Menü zeigt „Pinak ${VER}“ unter „Abmelden“`, (await dlg.getByText(`Pinak ${VER}`, { exact: true }).count()) === 1 && (await dlg.getByText(`Pinak ${VER}`, { exact: true }).boundingBox()).y > (await dlg.getByRole('button', { name: 'Abmelden' }).boundingBox()).y);
    t(`${name}: gleiche Version: keine Warnung`, (await dlg.getByRole('status').count()) === 0 && (await dlg.getByRole('button', { name: 'Neu laden' }).count()) === 0);
    const v = dlg.getByText(`Pinak ${VER}`, { exact: true });
    const st = await v.evaluate(e => { const c = getComputedStyle(e), cx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
      const eff = (...ls) => { cx.clearRect(0, 0, 1, 1); for (const x of ls) { cx.fillStyle = x; cx.fillRect(0, 0, 1, 1); } const [r, g, b] = cx.getImageData(0, 0, 1, 1).data; return [r, g, b]; };
      const lum = ([r, g, b]) => { const f = u => { u /= 255; return u <= 0.03928 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
      const bg = eff('#ffffff', getComputedStyle(e.closest('[role=dialog]')).backgroundColor), fg = eff(`rgb(${bg})`, c.color), l1 = lum(fg), l2 = lum(bg);
      return { align: c.textAlign, ratio: (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05) }; });
    const vb = await v.boundingBox(), db = await dlg.boundingBox(); const mid = (vb.x + vb.width / 2) - (db.x + db.width / 2);
    t(`${name}: Versionszeile ist zentriert (Abweichung von der Mitte ${mid.toFixed(1)} px)`, st.align === 'center' && Math.abs(mid) < 3);
    t(`${name}: Versionszeile unscheinbar, aber lesbar (Kontrast ${st.ratio.toFixed(2)}:1, mindestens 4,5:1)`, st.ratio >= 4.5);
    if (name === 'Desktop') await p.screenshot({ path: 'shots/version-menu.png' }); await ctx.close(); }
  { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', ...dev }); await ctx.route('**/api/version', r => r.fulfill({ json: { version: '9.9.9' } })); const p = await ctx.newPage(); await open(p);
    const dlg = p.getByRole('dialog', { name: 'Hauptmenü' }); t(`${name}: abweichende Server-Version wird gemeldet mit „Neu laden“`, (await dlg.getByRole('status').innerText()).includes(`Oberfläche ${VER} · Server 9.9.9`) && (await dlg.getByRole('button', { name: 'Neu laden' }).count()) === 1, await dlg.getByRole('status').innerText().catch(() => '–'));
    if (name === 'Desktop') await p.screenshot({ path: 'shots/version-menu-abweichung.png' }); await ctx.close(); }
  { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', ...dev }); await ctx.route('**/api/version', r => r.abort()); const p = await ctx.newPage(); await open(p);
    const dlg = p.getByRole('dialog', { name: 'Hauptmenü' }); t(`${name}: Server nicht erreichbar: nur die Version der Oberfläche, keine Warnung`, (await dlg.getByText(`Pinak ${VER}`, { exact: true }).count()) === 1 && (await dlg.getByRole('status').count()) === 0); await ctx.close(); }
}
await anon.dispose(); await b.close(); console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
