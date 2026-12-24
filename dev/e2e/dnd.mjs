// Ziehen von Karten: Touch (Handy) und Maus (Desktop), Liste mit hohen und kleinen Karten.
// Prüft, dass das Ziel der Karte unter dem Finger/Zeiger entspricht, nicht einer kleinen Nachbarkarte.
import { launch, BASE, api, projectOf, track, quiet } from './lib.mjs';
const a = await api('alice.json');
const j = async r => { if (!r.ok()) throw new Error(`${r.url()} ${r.status()}`); return r.status() === 204 ? null : r.json(); };
const b = await launch(); let fails = 0; const t = (n, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : `\n         erwartet ${want.join(' | ')}\n         erhalten ${got.join(' | ')}`); if (!ok) fails++; };
const png = async (txt, h) => { const pg = await b.newPage({ viewport: { width: 640, height: h } }); await pg.setContent(`<body style="margin:0;background:linear-gradient(135deg,#6366f1,#ec4899);display:grid;place-items:center;height:${h}px;font:700 40px sans-serif;color:#fff">${txt}</body>`); const x = await pg.screenshot(); await pg.close(); return x; };
const board = await a.post('/api/boards', { data: { name: 'DnD-Test', projectId: await projectOf(a) } }).then(j); const bid = board.id;
try {
  const L1 = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].id, L2 = (await a.post(`/api/boards/${bid}/lists`, { data: { name: 'Liste 2' } }).then(j)).id;
  const cards = {}; const mk = async (list, title, tall) => { const c = await a.post(`/api/lists/${list}/cards`, { data: { title } }).then(j); if (tall) await a.post(`/api/cards/${c.id}/attachments`, { multipart: { file: { name: 'x.png', mimeType: 'image/png', buffer: await png(title, tall) } } }).then(j); cards[title] = { id: c.id, list }; };
  const layout = [[L1, 'Hoch 1', 360], [L1, 'klein A'], [L1, 'klein B'], [L1, 'Hoch 2', 360], [L1, 'klein C'], [L1, 'klein D'], [L2, 'Ziel hoch 1', 360], [L2, 'Ziel klein 1'], [L2, 'Ziel hoch 2', 360], [L2, 'Ziel klein 2']];
  for (const [l, n, h] of layout) await mk(l, n, h);
  const reset = async () => { const pos = {}; for (const [l, n] of layout) { pos[l] = (pos[l] ?? 0) + 1024; await a.patch(`/api/cards/${cards[n].id}`, { data: { listId: l, pos: pos[l] } }).then(j); } };
  const order = async list => (await a.get(`/api/boards/${bid}`).then(j)).cards.filter(c => c.listId === list).sort((x, y) => x.pos - y.pos).map(c => c.title);
  const open = async (ctx, page) => { await reset(); track(page); await page.goto(`${BASE}/b/${bid}`); await quiet(page); };
  const rect = (page, title) => page.evaluate(n => { const e = [...document.querySelectorAll('section[data-list] [role=group]')].find(x => x.getAttribute('aria-label') === n); const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, title);

  console.log('== Handy (Touch)');
  const ctxT = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 390, height: 1500 }, isMobile: true, hasTouch: true }); const pg = await ctxT.newPage(); const cdp = await ctxT.newCDPSession(pg);
  const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
  const tdrag = async (from, to, frac) => { const f = await rect(pg, from), g = await rect(pg, to); const x = Math.round(f.x + f.w / 2), y0 = Math.round(f.y + f.h / 2), y1 = Math.round(g.y + g.h * frac);
    await touch('touchStart', x, y0); await pg.waitForTimeout(320); for (let i = 1; i <= 14; i++) { await touch('touchMove', x, Math.round(y0 + (y1 - y0) * i / 14)); await pg.waitForTimeout(25); } await pg.waitForTimeout(250); await touch('touchEnd'); await quiet(pg, { idle: 400 }); }; // nach dem Loslassen: bis die Verschiebung gespeichert ist
  for (const f of [0.1, 0.3, 0.5, 0.7, 0.9]) { await open(ctxT, pg); await tdrag('klein D', 'Hoch 2', f); t(`klein D → Hoch 2 bei ${f * 100} % (hochziehen): direkt vor Hoch 2`, await order(L1), ['Hoch 1', 'klein A', 'klein B', 'klein D', 'Hoch 2', 'klein C']); }
  await open(ctxT, pg); await tdrag('klein D', 'klein C', 0.5); t('klein D → klein C: zwischen Hoch 2 und klein C', await order(L1), ['Hoch 1', 'klein A', 'klein B', 'Hoch 2', 'klein D', 'klein C']);
  await open(ctxT, pg); await tdrag('klein A', 'Hoch 2', 0.2); t('klein A → Hoch 2 (runterziehen): hinter Hoch 2', await order(L1), ['Hoch 1', 'klein B', 'Hoch 2', 'klein A', 'klein C', 'klein D']);
  await open(ctxT, pg); await tdrag('klein A', 'klein B', 0.5); t('klein A → klein B: getauscht', await order(L1), ['Hoch 1', 'klein B', 'klein A', 'Hoch 2', 'klein C', 'klein D']);
  await open(ctxT, pg); await tdrag('klein C', 'Hoch 1', 0.15); t('klein C → oberes Ende von Hoch 1: ganz nach oben', await order(L1), ['klein C', 'Hoch 1', 'klein A', 'klein B', 'Hoch 2', 'klein D']);
  await open(ctxT, pg); await tdrag('klein B', 'klein B', 0.5); t('Loslassen auf der eigenen Position ändert nichts', await order(L1), ['Hoch 1', 'klein A', 'klein B', 'Hoch 2', 'klein C', 'klein D']);
  await ctxT.close();

  // Firefox für Android: mit eingeblendeter Adressleiste ist die Seite (body min-height 100vh) etwas höher als sichtbar, ein Skript scrollt sie aber nicht.
  // dnd-kit prüft die Seite vor der Liste und blieb dort hängen: beim Ziehen scrollte die Liste nur nach oben, nie nach unten. Eigenes Board mit langer Liste.
  console.log('== Handy, Seite höher als sichtbar (Firefox Android)');
  const lb = (await a.post('/api/boards', { data: { name: 'DnD-Scroll', projectId: await projectOf(a) } }).then(j)).id;
  try {
    const LL = (await a.get(`/api/boards/${lb}`).then(j)).lists[0].id;
    for (let i = 1; i <= 25; i++) await a.post(`/api/lists/${LL}/cards`, { data: { title: `Lang ${i}` } }).then(j);
    const ctxF = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 390, height: 700 }, isMobile: true, hasTouch: true });
    const pf = await ctxF.newPage(); const cdpF = await ctxF.newCDPSession(pf); track(pf);
    const touchF = (type, x, y) => cdpF.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
    await pf.goto(`${BASE}/b/${lb}`); await quiet(pf);
    await pf.evaluate(() => { document.documentElement.scrollBy = () => {}; document.body.style.minHeight = 'calc(100vh + 56px)'; });
    const listTop = () => pf.evaluate(id => document.querySelector(`section[data-list="${id}"] [data-cards]`).scrollTop, LL);
    const fa = await rect(pf, 'Lang 1'), fx = Math.round(fa.x + fa.w / 2), fy = Math.round(fa.y + fa.h / 2), bottom = 700 - 40;
    await touchF('touchStart', fx, fy); await pf.waitForTimeout(320);
    for (let i = 1; i <= 14; i++) { await touchF('touchMove', fx, Math.round(fy + (bottom - fy) * i / 14)); await pf.waitForTimeout(25); }
    for (let i = 0; i < 20; i++) { await touchF('touchMove', fx, bottom + (i % 2)); await pf.waitForTimeout(50); }
    const down = await listTop();
    for (let i = 1; i <= 8; i++) { await touchF('touchMove', fx, Math.round(bottom - (bottom - fy) * i / 8)); await pf.waitForTimeout(25); }
    for (let i = 0; i < 30; i++) { await touchF('touchMove', fx, fy - (i % 2)); await pf.waitForTimeout(50); }
    const up = await listTop(); await touchF('touchEnd'); await quiet(pf, { idle: 400 });
    t('Ziehen an den unteren Rand: Liste scrollt nach unten', [down > 100 ? 'gescrollt' : `scrollTop ${down}`], ['gescrollt']);
    t('… und am oberen Rand wieder nach oben', [up < down ? 'zurück' : `scrollTop ${up} (vorher ${down})`], ['zurück']);
    await ctxF.close();
  } finally { await a.delete(`/api/boards/${lb}`); }

  console.log('== Desktop (Maus), in andere Liste');
  const ctxM = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 1500 } }); const pm = await ctxM.newPage();
  const mdrag = async (from, to, frac) => { const f = await rect(pm, from), g = await rect(pm, to); const x0 = f.x + f.w / 2, y0 = f.y + f.h / 2, x1 = g.x + g.w / 2, y1 = g.y + g.h * frac;
    await pm.mouse.move(x0, y0); await pm.mouse.down(); for (let i = 1; i <= 16; i++) { await pm.mouse.move(x0 + (x1 - x0) * i / 16, y0 + (y1 - y0) * i / 16); await pm.waitForTimeout(20); } await pm.waitForTimeout(200); await pm.mouse.up(); await quiet(pm, { idle: 400 }); };
  for (const [f, want] of [[0.15, ['Ziel hoch 1', 'Ziel klein 1', 'klein D', 'Ziel hoch 2', 'Ziel klein 2']], [0.4, ['Ziel hoch 1', 'Ziel klein 1', 'klein D', 'Ziel hoch 2', 'Ziel klein 2']], [0.7, ['Ziel hoch 1', 'Ziel klein 1', 'Ziel hoch 2', 'klein D', 'Ziel klein 2']], [0.9, ['Ziel hoch 1', 'Ziel klein 1', 'Ziel hoch 2', 'klein D', 'Ziel klein 2']]]) {
    await open(ctxM, pm); await mdrag('klein D', 'Ziel hoch 2', f); t(`klein D → Ziel hoch 2 bei ${f * 100} %: ${f < 0.5 ? 'davor' : 'dahinter'}`, await order(L2), want); }
  await open(ctxM, pm); await mdrag('Hoch 1', 'Ziel klein 1', 0.8); t('Hoch 1 → hinter Ziel klein 1', await order(L2), ['Ziel hoch 1', 'Ziel klein 1', 'Hoch 1', 'Ziel hoch 2', 'Ziel klein 2']);
  await open(ctxM, pm);
  const grip = n => pm.locator('section[data-list]', { has: pm.getByRole('heading', { name: n }) }).getByRole('button', { name: 'Liste verschieben' });
  const gb = await grip('Liste 2').boundingBox(), hb = await pm.locator('section[data-list]').first().boundingBox();
  await pm.mouse.move(gb.x + gb.width / 2, gb.y + gb.height / 2); await pm.mouse.down();
  for (let i = 1; i <= 16; i++) { await pm.mouse.move(gb.x + (hb.x + 40 - gb.x) * i / 16, gb.y + 4 * i / 16); await pm.waitForTimeout(20); } await pm.waitForTimeout(250); await pm.mouse.up(); await quiet(pm, { idle: 400 });
  t('Liste 2 vor die erste Liste ziehen', (await a.get(`/api/boards/${bid}`).then(j)).lists.sort((x, y) => x.pos - y.pos).map(l => l.name), ['Liste 2', 'Zu erledigen', 'In Arbeit', 'Erledigt']);
  await ctxM.close();
} finally { await a.delete(`/api/boards/${bid}`); await b.close(); }
console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
