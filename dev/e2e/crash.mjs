// Fehlergrenze (ErrorBoundary.tsx): kaputte Serverdaten lassen die App nicht weiß werden, sondern zeigen einen Hinweis mit „Neu laden“
// und melden den Fehler an POST /api/client-errors (Protokoll). Ausgelöst über manipulierte Antworten (ctx.route), ohne Testhaken im Code.
import { execSync } from 'node:child_process';
import AxeBuilder from '@axe-core/playwright';
import { launch, BASE, api, quiet, until } from './lib.mjs';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const board = await (await a.get(`/api/boards/${id}`)).json(), card = board.cards[0], cardJson = await (await a.get(`/api/cards/${card.id}`)).json();
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const since = new Date().toISOString(), log = () => execSync(`docker logs --since ${since} pinak-dev-pinak-1 2>&1`, { encoding: 'utf8' });
const reports = p => { const r = []; p.on('request', q => { if (q.url().endsWith('/api/client-errors')) r.push(q.postDataJSON()); }); return r; };
const TITLE = 'Diese Ansicht lässt sich gerade nicht anzeigen';

for (const [name, dev] of [['Desktop', { viewport: { width: 1440, height: 900 } }], ['Handy', phone]]) {
  // Board mit kaputter Antwort (lists ist keine Liste): Hinweis statt weißer Seite, „Zur Startseite“ führt zurück
  { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', ...dev });
    await ctx.route(`**/api/boards/${id}`, r => r.fulfill({ json: { ...board, lists: 5 } })); await ctx.route(`**/api/boards/${id}/details`, r => r.fulfill({ json: [] }));
    const p = await ctx.newPage(); const sent = reports(p); p.on('pageerror', () => {}); await p.goto(`${BASE}/b/${id}`); await quiet(p);
    const alert = p.getByRole('alert'); await until(async () => (await alert.count()) === 1);
    t(`${name}: kaputtes Board zeigt den Hinweis statt einer leeren Seite`, (await alert.getByRole('heading', { name: TITLE }).count()) === 1 && (await p.locator('[data-crash=view]').count()) === 1);
    t(`${name}: „Neu laden“ hat den Fokus`, await alert.getByRole('button', { name: 'Neu laden' }).evaluate(e => e === document.activeElement));
    if (name === 'Handy') { const h = await alert.getByRole('button', { name: 'Neu laden' }).boundingBox(); t(`Handy: Knöpfe mindestens 44 px hoch (${h.height} px)`, h.height >= 44); }
    const ax = await new AxeBuilder({ page: p }).analyze(); t(`${name}: axe ohne Verstöße`, ax.violations.length === 0, ax.violations.map(v => v.id).join(', '));
    await until(() => sent.length > 0); const s = sent[0] ?? {};
    t(`${name}: Fehler gemeldet (Bereich view, Pfad, Version, Stack)`, s.area === 'view' && s.path === `/b/${id}` && /^\d+\.\d+\.\d+$/.test(s.version) && !!s.stack && !!s.component, JSON.stringify(s).slice(0, 200));
    if (name === 'Desktop') await p.screenshot({ path: 'shots/crash-board.png' });
    await ctx.unroute(`**/api/boards/${id}`); await alert.getByRole('button', { name: 'Zur Startseite' }).click(); await quiet(p);
    t(`${name}: „Zur Startseite“ zeigt die Startseite wieder an`, (await p.getByRole('alert').count()) === 0 && (await p.getByText('Produkt-Launch Q4').count()) > 0 && new URL(p.url()).pathname === '/');
    await ctx.close(); }
  // Kartendialog mit kaputter Karte: Hinweis als Ebene, „Karte schließen“ bzw. Esc führen zurück ins Board, das weiter funktioniert
  { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', ...dev });
    await ctx.route(`**/api/boards/${id}/details`, r => r.fulfill({ json: [] })); await ctx.route(`**/api/cards/${card.id}`, r => r.request().method() === 'GET' ? r.fulfill({ json: { ...cardJson, checklists: 5 } }) : r.continue());
    const p = await ctx.newPage(); const sent = reports(p); p.on('pageerror', () => {}); await p.goto(`${BASE}/b/${id}?karte=${card.id}`); await quiet(p);
    const alert = p.getByRole('alert'); await until(async () => (await alert.count()) === 1);
    t(`${name}: kaputte Karte zeigt den Hinweis über dem Board`, (await p.locator('[data-crash=card]').count()) === 1 && (await alert.getByRole('button', { name: 'Karte schließen' }).count()) === 1);
    await until(() => sent.length > 0); t(`${name}: Fehler gemeldet (Bereich card)`, sent[0]?.area === 'card', JSON.stringify(sent[0] ?? {}).slice(0, 120));
    if (name === 'Desktop') await p.screenshot({ path: 'shots/crash-card.png' });
    if (name === 'Desktop') await p.keyboard.press('Escape'); else await alert.getByRole('button', { name: 'Karte schließen' }).click();
    await quiet(p); const other = p.locator(`[role=group][aria-label="${board.cards[1].title}"]`).first();
    t(`${name}: ${name === 'Desktop' ? 'Esc' : '„Karte schließen“'} schließt, das Board bleibt`, (await p.getByRole('alert').count()) === 0 && (await other.count()) === 1);
    await other.scrollIntoViewIfNeeded(); await other.click(); await quiet(p);
    t(`${name}: andere Karte lässt sich danach normal öffnen`, (await p.getByRole('dialog').count()) >= 1 && (await p.getByRole('alert').count()) === 0);
    await ctx.close(); }
}
// Ganze Oberfläche: kaputte Boardliste trifft die App selbst; auch dann ein Hinweis mit „Neu laden“
{ const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce' }); await ctx.route('**/api/boards', r => r.fulfill({ json: { kaputt: true } }));
  const p = await ctx.newPage(); p.on('pageerror', () => {}); await p.goto(BASE); await quiet(p); await until(async () => (await p.getByRole('alert').count()) === 1);
  t('kaputte Boardliste: Hinweis mit „Neu laden“, keine weiße Seite', (await p.getByRole('heading', { name: TITLE }).count()) === 1 && (await p.getByRole('button', { name: 'Neu laden' }).count()) === 1);
  await ctx.close(); }
// Protokoll und Route
await until(() => log().includes('Fehler in der Oberfläche'));
const lines = log().split('\n').filter(l => l.includes('Fehler in der Oberfläche'));
t(`Protokoll enthält die Meldungen (${lines.length})`, lines.length >= 4 && lines.some(l => l.includes('"area":"card"')) && lines.some(l => l.includes('"area":"view"')));
t('Protokoll ohne ?karte= im Pfad', !lines.some(l => /"path":"[^"]*\?/.test(l)));
const anon = await (await import('playwright')).request.newContext({ baseURL: BASE, extraHTTPHeaders: { 'x-requested-with': 'pinak' } });
t('ohne Anmeldung: 401', (await anon.post('/api/client-errors', { data: { area: 'app', message: 'x' } })).status() === 401);
t('ungültiger Bereich: 400', (await a.post('/api/client-errors', { data: { area: 'irgendwas', message: 'x' } })).status() === 400);
{ const r = await a.post('/api/client-errors', { data: { area: 'app', message: 'M'.repeat(5000) + 'ENDE', path: '/b/x?karte=geheim#y' } }); await until(() => log().includes('MMMM'));
  const l = log().split('\n').reverse().find(x => x.includes('MMMM')) ?? ''; t('lange Meldung: 204, gekürzt auf 500 Zeichen, Pfad ohne Query', r.status() === 204 && !l.includes('ENDE') && (l.match(/M+/)?.[0].length === 500) && l.includes('"path":"/b/x"') && !l.includes('geheim')); }
await anon.dispose(); await b.close(); console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
