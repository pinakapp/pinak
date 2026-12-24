import { mkdirSync } from 'node:fs';
mkdirSync('shots', { recursive: true });
import { chromium, request } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
// axe misst Farben so, wie sie gerade sind. Läuft noch ein Übergang (z. B. Hover-Farbe nach einem Klick), misst es eine Mischfarbe und meldet falschen
// Kontrast; auf schnellen Rechnern (GitHub Actions) trifft es genau diesen Moment. Deshalb vor jeder Prüfung endliche Animationen/Übergänge abwarten (max. 2 s).
const analyze = AxeBuilder.prototype.analyze;
AxeBuilder.prototype.analyze = async function (...args) {
  await this.page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().endTime !== Infinity).map(a => a.finished.catch(() => {}))),
    new Promise(r => setTimeout(r, 2000)),
  ])).catch(() => {});
  return analyze.apply(this, args);
};
export const BASE = 'http://localhost:3000';
// sparsam konfiguriert: der Entwicklungsrechner hat wenig Arbeitsspeicher
// de: native Datumsfelder auf Deutsch (headless Chromium nimmt das Format unter Linux aus LANG/LC_ALL, nicht aus dem locale des Kontexts)
const launchRaw = ({ de = false } = {}) => chromium.launch({ args: ['--host-resolver-rules=MAP oidc 127.0.0.1', '--disable-gpu', '--disable-dev-shm-usage', '--disable-extensions', '--mute-audio', '--renderer-process-limit=2', '--js-flags=--max-old-space-size=192', ...(de ? ['--lang=de-AT'] : [])], ...(de ? { env: { ...process.env, LANG: 'de_AT.UTF-8', LANGUAGE: 'de_AT', LC_ALL: 'de_AT.UTF-8' } } : {}) });
// Oberfläche in den Tests immer auf Deutsch (es gibt auch Englisch): ohne eigenes locale bekommt jeder Kontext de-AT, sonst nähme Pinak die Sprache von Playwright (en-US)
export const launch = async (o) => { const b = await launchRaw(o), raw = b.newContext.bind(b); b.newContext = (opts = {}) => raw({ locale: 'de-AT', ...opts }); b.newPage = async (opts = {}) => (await b.newContext(opts)).newPage(); return b; };
export async function login(browser, user, opts = {}, groups = ['pinak-projektleiter'], extra = {}) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, ...opts });
  const page = await ctx.newPage();
  await page.goto(BASE);
  await page.getByText(/mit sso anmelden/i).click();
  await page.waitForSelector('input[name=username]', { timeout: 20000 });
  await page.fill('input[name=username]', user);
  const claims = page.locator('textarea[name=claims]');
  if (await claims.count()) await claims.fill(JSON.stringify({ email: `${user}@test.local`, name: user[0].toUpperCase() + user.slice(1), groups, ...extra }));
  await page.click('input[type=submit], button[type=submit]');
  await page.waitForURL(u => u.origin === BASE, { timeout: 20000 });
  await page.waitForLoadState('networkidle');
  return { ctx, page };
}
// Warten, bis die Seite ruhig ist, statt fester Wartezeiten: seit `idle` ms keine offene Anfrage (die Echtzeit-Verbindung /events zählt nicht), danach zwei Frames (React hat gezeichnet).
// idle 250 ms deckt Verzögerungen der Oberfläche ab (Personensuche 150 ms). Seiten möglichst vor dem ersten goto mit track() anmelden, sonst zählen erst Anfragen ab dem ersten quiet().
const pending = new WeakMap();
export const track = p => { if (pending.has(p)) return; const s = { open: new Set(), at: Date.now() }; pending.set(p, s);
  p.on('request', r => { if (r.resourceType() !== 'eventsource' && !r.url().includes('/events')) { s.open.add(r); s.at = Date.now(); } });
  const done = r => { if (s.open.delete(r)) s.at = Date.now(); }; p.on('requestfinished', done); p.on('requestfailed', done);
  p.on('framenavigated', f => { if (f === p.mainFrame()) for (const r of s.open) if (!r.isNavigationRequest()) s.open.delete(r); }); }; // beim Seitenwechsel abgebrochene Anfragen melden kein Ende: vergessen, sonst hinge jedes weitere quiet bis max
export const quiet = async (p, { idle = 250, max = 10000 } = {}) => { track(p); const s = pending.get(p), t0 = Date.now();
  while (Date.now() - t0 < max && (s.open.size || Date.now() - Math.max(s.at, t0) < idle)) await p.waitForTimeout(25); // Ruhe ab dem Aufruf zählen (sonst käme eine verzögerte Anfrage nach dem Klick zu spät)
  if (Date.now() - t0 >= max) console.error(`quiet: nach ${max} ms noch offen: ${[...s.open].map(r => r.method() + ' ' + r.url()).join(', ') || '(nichts, aber ständig neue Anfragen)'}`); // bremst still, deshalb sichtbar machen
  await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))).catch(() => {}); };
// Warten auf einen erwarteten Zustand (z. B. Text beim anderen Browser, Stand auf dem Server): fragt alle 100 ms, höchstens max ms; danach false, die Prüfung meldet den Fehler
export const until = async (fn, max = 8000) => { const t0 = Date.now(); for (;;) { try { if (await fn()) return true; } catch {} if (Date.now() - t0 > max) return false; await new Promise(r => setTimeout(r, 100)); } };
// Nach dem Schließen einer Ebene (Dialog, Menü, Filter …) nimmt layers.ts deren Verlaufseintrag verzögert per history.go(-1) weg (Zurück-Taste):
// vor goto/reload darauf warten, sonst bricht die Navigation ab (ERR_ABORTED) oder landet zurück auf der alten Seite
export const layerGone = p => until(async () => !(await p.evaluate(() => history.state?.layer)));
export const api = (state) => request.newContext({ baseURL: BASE, storageState: state, extraHTTPHeaders: { 'x-requested-with': 'pinak' } });

// Projekt, in dem die angemeldete Person Boards anlegen darf (Boards gehören zu einem Projekt)
export const projectOf = async (a) => (await (await a.get('/api/projects')).json()).find(p => p.canCreateBoards).id;

// Eigene Datums- und Zeitauswahl (DateTimeField): öffnen, zum Monat blättern, Tag wählen, Uhrzeit eintippen, übernehmen.
// when = Date (Ortszeit des Browsers, hier dieselbe wie im Test); trigger = Knopf des Felds (Name „Fälligkeit: …“, „Beginn: …“)
export async function pickDateTime(page, trigger, when, { touch = false } = {}) {
  const act = l => (touch ? l.tap() : l.click()), pad = n => String(n).padStart(2, '0');
  const label = (await trigger.getAttribute('aria-label')).split(':')[0];
  await act(trigger);
  const dlg = page.getByRole('dialog', { name: label, exact: true });
  const key = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`;
  for (let i = 0; i < 36; i++) { // die mittlere Zelle (15) liegt immer im angezeigten Monat
    const shown = (await dlg.locator('[data-day]').nth(15).getAttribute('data-day')).slice(0, 7);
    if (shown === key.slice(0, 7)) break;
    await act(dlg.getByRole('button', { name: shown < key.slice(0, 7) ? 'Nächster Monat' : 'Voriger Monat' }));
  }
  await act(dlg.locator(`[data-day="${key}"]`));
  await dlg.getByLabel('Andere Uhrzeit').fill(`${pad(when.getHours())}${pad(when.getMinutes())}`);
  await act(dlg.getByRole('button', { name: 'Übernehmen' }));
  await dlg.waitFor({ state: 'detached' });
}
