// Server ausgelastet (503 „busy“): Lesezugriffe wiederholt die Oberfläche selbst nach Retry-After (api.ts), das Board erscheint ohne Fehlermeldung.
// Erst nach dem dritten 503 in Folge gilt es als Fehler. Ausgelöst über manipulierte Antworten (ctx.route), ohne Testhaken im Code.
import { launch, BASE, api, quiet, until } from './lib.mjs';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const BUSY = { status: 503, headers: { 'retry-after': '1' }, json: { code: 'busy', error: 'Pinak ist gerade ausgelastet. In ein paar Sekunden erneut versuchen.' } };

// zweimal ausgelastet, dann frei: das Board lädt beim dritten Versuch
{ const ctx = await b.newContext({ storageState: 'alice.json', reducedMotion: 'reduce' }); let n = 0;
  await ctx.route(`**/api/boards/${id}`, r => (++n <= 2 ? r.fulfill(BUSY) : r.continue()));
  const p = await ctx.newPage(); await p.goto(`${BASE}/b/${id}`);
  await until(async () => (await p.getByText('Onboarding-Mail überarbeiten').count()) > 0, 12000); await quiet(p);
  t(`zweimal 503: Board erscheint (nach ${n} Anfragen)`, n >= 3 && (await p.getByText('Onboarding-Mail überarbeiten').count()) > 0, `Anfragen ${n}`);
  t('… ohne Fehlermeldung', (await p.getByText('ausgelastet').count()) === 0);
  await ctx.close(); }

// dauerhaft ausgelastet: höchstens drei Versuche, dann der Text aus der Oberfläche
{ const ctx = await b.newContext({ storageState: 'alice.json', reducedMotion: 'reduce' }); let n = 0;
  await ctx.route(`**/api/boards/${id}`, r => { n++; return r.fulfill(BUSY); });
  await ctx.route(`**/api/boards/${id}/details`, r => r.fulfill(BUSY));
  const p = await ctx.newPage(); await p.goto(`${BASE}/b/${id}`);
  await until(async () => n >= 3, 12000); await p.waitForTimeout(4000); const n1 = n; await p.waitForTimeout(3000); // keine Endlosschleife: danach nichts mehr; dafür gibt es nichts Beobachtbares
  t(`dauerhaft 503: wenige Versuche, dann Ruhe (${n1} → ${n})`, n1 === n && n <= 6);
  await ctx.close(); }

await b.close(); console.log(fails ? `${fails} fehlgeschlagen` : 'alle ok'); process.exit(fails ? 1 : 0);
