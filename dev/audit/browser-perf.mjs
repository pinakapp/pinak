// Große Boards im Browser: Laden, Speicher, Scrollen, Karte öffnen, Filtern, Änderung von außen, erneutes Laden.
// Aufruf: node dev/audit/browser-perf.mjs [Größen…]   (Standard 500 2000 5000 20k; vorher dev/perf.sh für „Last 20k“, die Kopien legt das Skript an; Sitzung dev/e2e/alice.json)
// Achtung: 20k braucht im Browser über 1 GB, auf einem Rechner mit 6 GB nur einzeln und nicht am Handy
// Chromium ohne die Speicherbremse der Browser-Tests (lib.mjs setzt 192 MB Heap je Tab, das verfälschte die Messung). Handy = 390 × 844 mit vierfach gedrosselter CPU.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(new URL('../e2e/package.json', import.meta.url));
const { chromium, request } = require('playwright');
const BASE = 'http://localhost:3000', STATE = new URL('../e2e/alice.json', import.meta.url).pathname;
const sizes = process.argv.slice(2).length ? process.argv.slice(2) : ['500', '2000', '5000', '20k'];
// Kopien des 20k-Boards mit 500, 2.000 und 5.000 Karten (samt Labels) anlegen, falls sie fehlen (das 20k-Board legt dev/perf.sh an)
import { execSync } from 'node:child_process';
execSync(`docker exec -i pinak-dev-db-1 psql -U pinak -q`, { input: `DO $$ DECLARE src uuid := (SELECT id FROM boards WHERE name='Last 20k'); b uuid; n int;
BEGIN IF src IS NULL THEN RAISE EXCEPTION 'Board „Last 20k“ fehlt: erst dev/perf.sh'; END IF;
  FOREACH n IN ARRAY ARRAY[500, 2000, 5000] LOOP CONTINUE WHEN EXISTS (SELECT 1 FROM boards WHERE name='Last ' || n);
    INSERT INTO boards(name, project_id, icon_bg) SELECT 'Last ' || n, project_id, 'gruen' FROM boards WHERE id=src RETURNING id INTO b;
    INSERT INTO lists(board_id, name, pos) SELECT b, name, pos FROM lists WHERE board_id=src;
    INSERT INTO cards(list_id, title, description, pos) SELECT (SELECT nl.id FROM lists nl JOIN lists ol ON ol.name=nl.name WHERE nl.board_id=b AND ol.id=c.list_id), c.title, c.description, c.pos
      FROM cards c WHERE c.list_id IN (SELECT id FROM lists WHERE board_id=src) ORDER BY c.pos LIMIT n;
    INSERT INTO labels(board_id, name, color, pos) SELECT b, name, color, pos FROM labels WHERE board_id=src;
    INSERT INTO card_labels SELECT nc.id, nl.id FROM card_labels cl JOIN cards oc ON oc.id=cl.card_id JOIN labels ol ON ol.id=cl.label_id JOIN lists oli ON oli.id=oc.list_id
      JOIN lists nli ON nli.board_id=b AND nli.name=oli.name JOIN cards nc ON nc.list_id=nli.id AND nc.pos=oc.pos JOIN labels nl ON nl.board_id=b AND nl.name=ol.name WHERE oli.board_id=src;
  END LOOP; END $$;` });
const api = await request.newContext({ baseURL: BASE, storageState: STATE, extraHTTPHeaders: { 'x-requested-with': 'pinak' } });
const boards = await (await api.get('/api/boards')).json();
const b = await chromium.launch({ args: ['--disable-gpu', '--disable-dev-shm-usage', '--disable-extensions', '--mute-audio', '--js-flags=--max-old-space-size=4096'] });
const INIT = () => { window.__lt = []; new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lt.push(e.duration); }).observe({ type: 'longtask', buffered: true }); };
const lt = p => p.evaluate(() => { const a = window.__lt.splice(0); return { n: a.length, sum: Math.round(a.reduce((x, y) => x + y, 0)), max: Math.round(Math.max(0, ...a)) }; });
const mb = n => Math.round(n / 1024 ** 2);
const rows = [], extra = [];
for (const size of sizes) {
  const bd = boards.find(x => x.name === 'Last ' + size); if (!bd) { console.log('Board fehlt: Last ' + size); continue; }
  for (const [prof, opts, rate] of [['Desktop', { viewport: { width: 1440, height: 900 } }, 1], ['Handy ×4', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, 4]]) {
    const r = { size, prof }; rows.push(r);
    const ctx = await b.newContext({ storageState: STATE, locale: 'de-AT', reducedMotion: 'reduce', ...opts }); await ctx.addInitScript(INIT);
    // nur dieses Board messen: das Vorladen der übrigen Boards (App.tsx lädt alle für offline) beantwortet hier ein 500, das Vorladen bricht dann still ab
    await ctx.route(u => { const m = /\/api\/boards\/([0-9a-f-]{36})(\/details)?$/.exec(u.pathname); return !!m && m[1] !== bd.id; }, rt => rt.fulfill({ status: 500, body: '{}' }));
    const p = await ctx.newPage(), cdp = await ctx.newCDPSession(p); await cdp.send('Performance.enable'); if (rate > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    const metric = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
    try {
      await p.goto(BASE + '/'); await p.waitForLoadState('networkidle'); await lt(p);
      // 1. Laden (ohne Zwischenspeicher): bis die erste Karte sichtbar ist, dann bis das Vorladen (/details) fertig ist
      const det = p.waitForResponse(res => res.url().includes(`/api/boards/${bd.id}/details`), { timeout: 240000 }).then(res => res.finished()).catch(() => null);
      let t0 = Date.now(); await p.goto(`${BASE}/b/${bd.id}`); await p.locator('[data-cards] [role=group]').first().waitFor({ timeout: 240000 }); r.first = Date.now() - t0;
      r.loadLt = await lt(p); await det; await p.waitForTimeout(1500); r.ready = Date.now() - t0; r.prefetchLt = await lt(p); // nach /details schreibt die Oberfläche in IndexedDB; dafür gibt es kein Ereignis
      const m = await metric(); r.heap = mb(m.JSHeapUsedSize); r.nodes = m.Nodes; r.cards = await p.locator('[data-cards] [role=group]').count();
      r.idb = mb((await p.evaluate(() => navigator.storage.estimate())).usage ?? 0);
      // 2. Scrollen in der ersten Liste: Bildwechsel während 2 s
      await p.waitForTimeout(2000); await lt(p); // Ruhe vor dem Scrollen (IndexedDB schreibt noch); nichts Beobachtbares
      r.scroll = await p.evaluate(() => new Promise(done => {
        const el = [...document.querySelectorAll('[data-cards]')].find(e => e.scrollHeight > e.clientHeight + 50) ?? document.scrollingElement;
        const ts = []; const t0 = performance.now();
        const tick = t => { ts.push(t); el.scrollTop += 80; if (t - t0 < 3000) requestAnimationFrame(tick); else { const d = ts.slice(1).map((x, i) => x - ts[i]).sort((a, b) => a - b);
          done({ fps: Math.round(d.length / ((ts.at(-1) - ts[0]) / 1000)), p95: Math.round(d[Math.floor(d.length * 0.95)] ?? 0), slow: d.filter(x => x > 50).length }); } };
        requestAnimationFrame(tick); }));
      await lt(p);
      // 3. Karte öffnen
      t0 = Date.now(); await p.locator('[data-cards] [role=group]').first().focus(); await p.keyboard.press('Enter'); await p.getByRole('dialog').first().waitFor(); await p.locator('.rte').first().waitFor({ timeout: 30000 }).catch(() => {}); r.open = Date.now() - t0;
      await p.keyboard.press('Escape'); await p.getByRole('dialog').first().waitFor({ state: 'detached', timeout: 10000 }).catch(() => {}); await lt(p);
      // 4. Filtern: „/“ und ein seltenes Wort, bis nur noch wenige Karten zu sehen sind
      const before = await p.locator('[data-cards] [role=group]').count();
      t0 = Date.now(); await p.keyboard.press('/'); await p.keyboard.type('wort123', { delay: 30 });
      await p.waitForFunction(n => document.querySelectorAll('[data-cards] [role=group]').length < Math.min(n, 100), before, { timeout: 60000 }).catch(() => {}); r.filter = Date.now() - t0; r.filterLt = await lt(p);
      await p.keyboard.press('Control+A'); await p.keyboard.press('Backspace'); await p.waitForFunction(n => document.querySelectorAll('[data-cards] [role=group]').length >= Math.min(n, 5), before, { timeout: 120000 }).catch(() => {}); // Filter wieder leeren (er bleibt sonst gespeichert)
      await p.keyboard.press('Escape'); await p.goto(`${BASE}/b/${bd.id}`); await p.locator('[data-cards] [role=group]').first().waitFor({ timeout: 240000 }); await p.waitForTimeout(1000); await lt(p);
      // 5. Änderung von außen (andere Person ändert einen Titel): bis sie sichtbar ist; dabei lädt die Oberfläche das ganze Board neu
      const top = (await p.locator('[data-cards] [role=group]').first().innerText()).split('\n')[0].trim(); // oberste sichtbare Karte (am Handy ist nur die aktuelle Liste im DOM)
      const cid = (await (await api.get(`/api/boards/${bd.id}`)).json()).cards.find(c => c.title === top)?.id, title = 'Geändert ' + Date.now();
      t0 = Date.now(); await api.patch('/api/cards/' + cid, { data: { title } }); await p.waitForFunction(t => document.body.textContent.includes(t), title, { timeout: 60000 }); r.remote = Date.now() - t0; r.remoteLt = await lt(p);
      // 6. Erneut laden (Zwischenspeicher, ETag)
      t0 = Date.now(); await p.reload(); await p.locator('[data-cards] [role=group]').first().waitFor({ timeout: 240000 }); r.reload = Date.now() - t0; r.reloadLt = await lt(p);
      r.heapEnd = mb((await metric()).JSHeapUsedSize);
    } catch (e) { r.error = String(e.message).split('\n')[0].slice(0, 120); }
    console.log(JSON.stringify(r));
    await ctx.close();
  }
}
// ---------- Startseite: Vorladen aller Boards für offline (App.tsx), Desktop ----------
{ const ctx = await b.newContext({ storageState: STATE, locale: 'de-AT', viewport: { width: 1440, height: 900 } }); await ctx.addInitScript(INIT); const p = await ctx.newPage(), cdp = await ctx.newCDPSession(p); await cdp.send('Performance.enable');
  let bytes = 0, n = 0; p.on('response', async res => { if (/\/api\/boards\/[0-9a-f-]{36}(\/details)?$/.test(new URL(res.url()).pathname)) { n++; bytes += Number(res.headers()['content-length'] ?? (await res.body().catch(() => Buffer.alloc(0))).length); } });
  const t0 = Date.now(); await p.goto(BASE + '/'); await p.waitForLoadState('networkidle', { timeout: 300000 }).catch(() => {}); await p.waitForTimeout(3000);
  const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value])), L0 = await lt(p);
  extra.push(`Startseite (${boards.length} Boards, Desktop): Vorladen fertig nach ${((Date.now() - t0) / 1000).toFixed(1)} s, ${n} Abrufe mit ${mb(bytes)} MB, Heap ${mb(m.JSHeapUsedSize)} MB, IndexedDB ${mb((await p.evaluate(() => navigator.storage.estimate())).usage ?? 0)} MB, lange Aufgaben ${L0.n}/${L0.sum} ms/${L0.max} ms`);
  console.log(extra.at(-1)); await ctx.close(); }
// ---------- Änderungen von außen im Takt (alle 2 s, 40 s lang), Board offen, Desktop ----------
for (const size of sizes.filter(x => ['5000', '20k', '2000'].includes(x))) {
  const bd = boards.find(x => x.name === 'Last ' + size); if (!bd) continue;
  const ctx = await b.newContext({ storageState: STATE, locale: 'de-AT', viewport: { width: 1440, height: 900 } }); await ctx.addInitScript(INIT);
  await ctx.route(u => { const m = /\/api\/boards\/([0-9a-f-]{36})(\/details)?$/.exec(u.pathname); return !!m && m[1] !== bd.id; }, rt => rt.fulfill({ status: 500, body: '{}' }));
  const p = await ctx.newPage(); await p.goto(`${BASE}/b/${bd.id}`); await p.locator('[data-cards] [role=group]').first().waitFor({ timeout: 240000 }); await p.waitForLoadState('networkidle', { timeout: 120000 }).catch(() => {}); await p.waitForTimeout(3000); await lt(p);
  const cid = (await (await api.get(`/api/boards/${bd.id}`)).json()).cards[0].id; let board = 0, details = 0, bytes = 0;
  p.on('response', async res => { const u = new URL(res.url()).pathname; if (u === `/api/boards/${bd.id}` && res.status() === 200) { board++; bytes += Number(res.headers()['content-length'] ?? 0) || (await res.body().catch(() => Buffer.alloc(0))).length; } if (u === `/api/boards/${bd.id}/details`) { details++; bytes += (await res.body().catch(() => Buffer.alloc(0))).length; } });
  const t0 = Date.now(); for (let i = 0; i < 20; i++) { await api.patch('/api/cards/' + cid, { data: { title: 'Takt ' + i } }); await new Promise(go => setTimeout(go, 2000)); } await p.waitForTimeout(3000);
  const L1 = await lt(p), secs = (Date.now() - t0) / 1000;
  extra.push(`Board ${size}, 20 Änderungen von außen in ${Math.round(secs)} s (Desktop): ${board} × Board und ${details} × /details neu geladen, ${mb(bytes)} MB, Hauptthread blockiert ${(L1.sum / 1000).toFixed(1)} s (${Math.round(L1.sum / 10 / secs)} %), längste Aufgabe ${L1.max} ms`);
  console.log(extra.at(-1)); await ctx.close();
}
await b.close();
const f = x => x === undefined ? '–' : x >= 1000 ? (x / 1000).toFixed(1) + ' s' : x + ' ms', L = x => x ? `${x.n}/${f(x.sum)}/${f(x.max)}` : '–';
console.log('\n| Board | Gerät | erste Karte | fertig (mit Vorladen) | lange Aufgaben beim Laden (Anzahl/Summe/längste) | Heap | DOM-Knoten | IndexedDB | Scrollen fps (p95, >50 ms) | Karte öffnen | Filtern | Änderung von außen (lange Aufgaben) | neu laden |');
console.log('|---|---|---:|---:|---|---:|---:|---:|---|---:|---:|---|---:|');
for (const r of rows) console.log(`| ${r.size} | ${r.prof} | ${f(r.first)} | ${f(r.ready)} | ${L(r.loadLt)} | ${r.heap ?? '–'} MB | ${r.nodes ?? '–'} | ${r.idb ?? '–'} MB | ${r.scroll ? `${r.scroll.fps} (${r.scroll.p95} ms, ${r.scroll.slow})` : '–'} | ${f(r.open)} | ${f(r.filter)} | ${f(r.remote)} (${L(r.remoteLt)}) | ${f(r.reload)} |${r.error ? ' Fehler: ' + r.error : ''}`);

console.log('\n' + extra.map(x => '- ' + x).join('\n'));
