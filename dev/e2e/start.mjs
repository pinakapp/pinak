// Standard-Board („Beim Start“): beim Start gilt der Stand des Servers, nicht der im Gerätespeicher (IndexedDB) – auch wenn es auf einem anderen Gerät geändert wurde; iOS-App startet mit der zuletzt gezeigten Adresse
import { launch, BASE, api, projectOf, track, quiet, until } from './lib.mjs';
const a = await api('alice.json'), A = (await (await a.get('/api/boards')).json())[0].id;
const B = (await (await a.post('/api/boards', { data: { name: 'Start-Test', projectId: await projectOf(a) } })).json()).id, setStart = id => a.put('/api/me/default-board', { data: { boardId: id } });
const before = (await (await a.get('/api/me')).json()).defaultBoard ?? null;
let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const b = await launch();
try {
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } }), p = await ctx.newPage(); track(p);
  const at = () => new URL(p.url()).pathname, start = async () => { await p.goto(BASE + '/'); await quiet(p); };
  await setStart(A); await start();
  t('Start öffnet das Standard-Board', await until(() => at() === `/b/${A}`), at());
  await start(); // Gerätespeicher kennt jetzt A
  await setStart(B); await start(); // auf einem anderen Gerät geändert
  t('… auf einem anderen Gerät geändert: Start öffnet das neue Standard-Board', await until(() => at() === `/b/${B}`), at());
  t('… Kopf zeigt das neue Board', await until(async () => (await p.locator('header h1').innerText()).includes('Start-Test')));
  await setStart(null); await start();
  t('… auf einem anderen Gerät entfernt: Start zeigt die Startseite', await until(() => at() === '/'), at());
  await setStart(A); await start(); await setStart(B);
  // Antwort von /api/me verzögern: wer vorher schon gewechselt hat (hier zur Startseite), wird nicht umgeleitet
  await p.route('**/api/me', async r => { await new Promise(x => setTimeout(x, 1500)); await r.continue().catch(() => {}); });
  await p.goto(BASE + '/'); await until(() => at() === `/b/${A}`);
  await p.evaluate(() => { history.pushState(null, '', '/'); dispatchEvent(new PopStateEvent('popstate')); }); await quiet(p);
  t('… schon gewechselt: kein Sprung, wenn die frische Antwort später kommt', at() === '/', at());
  await p.unroute('**/api/me'); await quiet(p);
  { const c2 = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', offline: false }), q = await c2.newPage(); track(q);
    await q.goto(BASE + '/'); await quiet(q); await c2.setOffline(true); await setStart(A); await q.reload().catch(() => {}); await quiet(q);
    t('Offline: Start öffnet das zuletzt bekannte Standard-Board', await until(() => new URL(q.url()).pathname === `/b/${B}`), new URL(q.url()).pathname); await c2.close(); }
  await ctx.close();
  { // iOS-App vom Home-Bildschirm (navigator.standalone): öffnet die zuletzt gezeigte Adresse statt start_url
    const mk = async (ios) => { const c = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce' }); if (ios) await c.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true }));
      const q = await c.newPage(); track(q); return { c, q, at: () => new URL(q.url()).pathname }; };
    await setStart(A);
    let { c, q, at: qat } = await mk(true); await q.goto(`${BASE}/b/${B}`); await quiet(q);
    t('iOS-App startet mit /b/<anderes Board>: öffnet das Standard-Board', await until(() => qat() === `/b/${A}`), qat());
    await q.evaluate(id => { history.pushState(null, '', `/b/${id}`); dispatchEvent(new PopStateEvent('popstate')); }, B); await quiet(q); await q.reload(); await quiet(q);
    t('… Neu laden bleibt im gezeigten Board', qat() === `/b/${B}`, qat());
    const list = (await (await a.post(`/api/boards/${B}/lists`, { data: { name: 'Liste' } })).json()).id, card = (await (await a.post(`/api/lists/${list}/cards`, { data: { title: 'Karte' } })).json()).id;
    await q.goto(`${BASE}/b/${B}?karte=${card}`); await quiet(q); t('… Link zu einer Karte (Push) bleibt im Board der Karte, Karte offen', qat() === `/b/${B}` && await q.getByRole('dialog').count() === 1, qat());
    await setStart(null); await q.goto(`${BASE}/b/${B}`); await quiet(q);
    t('… ohne Standard-Board: Startseite', await until(() => qat() === '/'), qat()); await c.close();
    await setStart(A); ({ c, q, at: qat } = await mk(false)); await q.goto(`${BASE}/b/${B}`); await quiet(q);
    t('Browser (keine iOS-App): Link zu einem Board bleibt dort', qat() === `/b/${B}`, qat()); await c.close(); }
} finally { await setStart(before); const del = await a.delete(`/api/boards/${B}`); if (!del.ok()) console.error("Board nicht gelöscht", del.status(), await del.text()); await b.close(); }
console.log(fails ? `${fails} Fehler` : 'alles ok'); process.exit(fails ? 1 : 0);
