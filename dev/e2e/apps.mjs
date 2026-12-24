// Verbundene Apps: Zustimmung für das Wiki im Browser (ohne Sitzung über die Anmeldung, Erlauben, Ablehnen, Rücksprung), Reiter „Verbundene Apps“ in Mein Konto
// (Liste, zuletzt genutzt, Trennen mit Rückfrage), Handy, Barrierefreiheit. Das Wiki spielt ein kleiner Server auf localhost:3100 nach (ctx.route sieht das Ziel einer Weiterleitung nicht).
import { createServer } from 'node:http';
import { launch, BASE, api, until } from './lib.mjs';
import { request } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const axe = async (p, n) => { const r = await new AxeBuilder({ page: p }).analyze(); t(`${n}: Barrierefreiheit 0 Verstöße`, r.violations.length === 0, r.violations.map(v => v.id + '×' + v.nodes.length).join(', ')); };
const CB = 'http://localhost:3100/api/integrations/oauth/pinak/callback', SEC = 'dev-only-wiki-secret-0123456789abcdef';
const AUTH = `${BASE}/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: 'wiki', redirect_uri: CB, state: 'e2e-1', scope: 'cards:read' })}`;
// nachgespieltes Wiki (nur Loopback, IPv4 und IPv6): merkt sich die Rücksprung-Adressen; seen wird je Kontext geleert
let seen = [];
const fake = ['127.0.0.1', '::1'].map(host => createServer((q, r) => { seen.push(`http://localhost:3100${q.url}`); r.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html lang="de"><title>Wiki</title><main><h1>Wiki</h1></main></html>'); }).listen(3100, host));
const wiki = async (opts = {}) => { const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, ...opts }); seen = []; return { ctx, p: await ctx.newPage(), seen: { get length() { return seen.length; }, get 0() { return seen[0]; } } }; };
const a = await api('alice.json');
for (const g of (await (await a.get('/api/apps')).json()).apps) await a.delete(`/api/apps/${g.id}`);
const board = (await (await a.get('/api/boards')).json())[0], card = (await (await a.get(`/api/boards/${board.id}`)).json()).cards[0];
const openApps = async (dev = {}) => { const ctx = await b.newContext({ storageState: 'alice.json', viewport: { width: 1440, height: 900 }, ...dev }), p = await ctx.newPage();
  await p.goto(BASE); await p.getByRole('button', { name: 'Hauptmenü' }).click(); await p.getByRole('button', { name: /^Mein Konto:/ }).click();
  const d = p.getByRole('dialog', { name: 'Mein Konto' }); await d.getByRole('tab', { name: 'Verbundene Apps' }).click(); await until(async () => !/Lädt/.test(await d.innerText()));
  return { ctx, p, d }; };
try {
  console.log('== Zustimmung ohne Sitzung: erst anmelden, dann zustimmen');
  { const { ctx, p, seen } = await wiki({ ignoreHTTPSErrors: true });
    await p.goto(AUTH); await p.waitForSelector('input[name=username]', { timeout: 20000 });
    t('ohne Sitzung geht es zur Anmeldung', new URL(p.url()).host === 'oidc:8080');
    await p.fill('input[name=username]', 'alice'); const cl = p.locator('textarea[name=claims]');
    if (await cl.count()) await cl.fill(JSON.stringify({ email: 'alice@test.local', name: 'Alice', groups: ['pinak-projektleiter'] }));
    await p.click('input[type=submit], button[type=submit]'); await p.waitForURL(u => u.origin === BASE, { timeout: 20000 });
    t('… danach steht die Zustimmung da', await p.getByRole('heading', { name: 'Wiki verbinden' }).count() === 1 && new URL(p.url()).pathname === '/oauth/authorize');
    t('… mit Namen und Umfang (nur lesen, Trennen in Mein Konto)', /im Namen von Alice/.test(await p.innerText('body')) && /Ändern oder löschen kann das Wiki nichts/.test(await p.innerText('body')) && /Mein Konto → Verbundene Apps/.test(await p.innerText('body')));
    await axe(p, 'Zustimmung'); await p.screenshot({ path: 'shots/apps-consent.png' });
    await p.getByRole('button', { name: 'Ablehnen' }).click(); await until(() => seen.length);
    const u = new URL(seen[0]);
    t('Ablehnen springt zum Wiki mit access_denied und state', u.origin + u.pathname === CB && u.searchParams.get('error') === 'access_denied' && u.searchParams.get('state') === 'e2e-1' && !u.searchParams.has('code'));
    await ctx.close(); }

  console.log('== Erlauben');
  const { ctx, p, seen } = await wiki({ storageState: 'alice.json' });
  await p.goto(AUTH); await p.getByRole('button', { name: 'Verbindung erlauben' }).click(); await until(() => seen.length);
  const u = new URL(seen[0]), code = u.searchParams.get('code');
  t('Erlauben springt zum Wiki mit Code und state', u.origin + u.pathname === CB && /^[\w-]{43}$/.test(code ?? '') && u.searchParams.get('state') === 'e2e-1');
  const r = await request.newContext(), tok = await r.post(`${BASE}/oauth/token`, { form: { grant_type: 'authorization_code', code, redirect_uri: CB, client_id: 'wiki', client_secret: SEC } });
  const at = (await tok.json()).access_token;
  t('Das Wiki tauscht den Code gegen einen Zugangsschlüssel', tok.status() === 200 && /^pa_/.test(at ?? ''));
  await ctx.close();

  console.log('== Mein Konto → Verbundene Apps');
  let { ctx: c2, p: p2, d } = await openApps();
  t('Reiter „Verbundene Apps“ zeigt das Wiki mit Adresse, Datum und „noch nicht genutzt“', /Wiki[\s\S]*localhost:3100[\s\S]*Verbunden am [\d.]+ · noch nicht genutzt/.test(await d.innerText()));
  t('Hinweis, wo sich eine App verbinden lässt', /nur aus der App selbst/.test(await d.innerText()));
  await axe(p2, 'Verbundene Apps'); await p2.screenshot({ path: 'shots/apps-account.png' });
  await c2.close();
  const pr = await r.get(`${BASE}/api/cards/${card.id}/preview`, { headers: { authorization: `Bearer ${at}` } });
  t('Vorschau mit dem Zugangsschlüssel', pr.status() === 200 && (await pr.json()).title === card.title);
  ({ ctx: c2, p: p2, d } = await openApps());
  t('… danach „zuletzt genutzt am …“', /zuletzt genutzt am [\d.]+/.test(await d.innerText()));
  await d.getByRole('button', { name: 'Verbindung mit „Wiki“ trennen' }).click();
  const ad = p2.getByRole('alertdialog'); t('Trennen fragt nach (mit Folge)', /Verbindung mit „Wiki“ trennen\?[\s\S]*keine Vorschau von Pinak-Karten mehr/.test(await ad.innerText()));
  await ad.getByRole('button', { name: 'Trennen' }).click();
  t('… Meldung zur Trennung', await until(async () => await p2.getByText('Verbindung mit „Wiki“ getrennt').count() >= 1));
  t('… Liste leer mit Hinweis', await until(async () => /Keine App verbunden\./.test(await d.innerText())));
  t('… der Zugangsschlüssel gilt nicht mehr', (await r.get(`${BASE}/api/cards/${card.id}/preview`, { headers: { authorization: `Bearer ${at}` } })).status() === 401);
  await axe(p2, 'leer'); await c2.close(); await r.dispose();

  console.log('== Handy (Touch)');
  { const { ctx, p: pm, seen: sm } = await wiki({ storageState: 'alice.json', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await pm.goto(AUTH);
    t('Zustimmung ohne waagrechtes Überlaufen', await pm.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const h = (await pm.getByRole('button', { name: 'Verbindung erlauben' }).boundingBox()).height; t('Knöpfe mindestens 44 px hoch', h >= 44, String(h));
    await pm.screenshot({ path: 'shots/apps-consent-mobile.png' });
    await pm.getByRole('button', { name: 'Verbindung erlauben' }).tap(); await until(() => sm.length); t('Erlauben per Touch', new URL(sm[0]).searchParams.has('code'));
    const rm = await request.newContext(); await rm.post(`${BASE}/oauth/token`, { form: { grant_type: 'authorization_code', code: new URL(sm[0]).searchParams.get('code'), redirect_uri: CB, client_id: 'wiki', client_secret: SEC } }); await rm.dispose(); // erst der Tausch legt die Verbindung an
    await ctx.close(); }
  { const { ctx: cm, p: pm, d: dm } = await openApps({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const bh = (await dm.getByRole('button', { name: 'Verbindung mit „Wiki“ trennen' }).boundingBox()).height;
    t('Mein Konto am Handy: Trennen-Knopf mindestens 44 px hoch', bh >= 44, String(bh));
    await axe(pm, 'Handy'); await cm.close(); }
  for (const g of (await (await a.get('/api/apps')).json()).apps) await a.delete(`/api/apps/${g.id}`);
} catch (e) { console.error(e); fails++; }
await b.close(); await a.dispose(); for (const f of fake) f.close();
console.log(fails ? `${fails} Fehler` : 'alles ok'); process.exit(fails ? 1 : 0);
