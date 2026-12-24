// Eingabefelder im Karten-Dialog: Rand/Fläche muss sich vom Dialog-Hintergrund abheben (Handy und Desktop, Hell und Dunkel)
import { launch, BASE, api, pickDateTime } from './lib.mjs';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const measure = p => p.evaluate(() => {
  // tatsächliche Farbe (Tailwind 4 liefert color-mix/oklab): über ein Canvas auf sRGB zusammensetzen
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d', { willReadFrequently: true });
  const eff = (...layers) => { cx.clearRect(0, 0, 1, 1); for (const c of layers) { cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); } const [r, g, b] = cx.getImageData(0, 0, 1, 1).data; return [r, g, b]; };
  const lum = ([r, g, b]) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (x, y) => { const l1 = lum(x), l2 = lum(y); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  const dlg = document.querySelector('[role=dialog][aria-modal=true]'), bg = eff('#808080', getComputedStyle(dlg).backgroundColor);
  const colorRe = /(?:rgba?|color|oklab|oklch|lab|lch|color-mix)\((?:[^()]|\([^()]*\))*\)/g;
  const edge = el => { const s = getComputedStyle(el); const cols = (s.boxShadow.match(colorRe) || []).concat(s.borderTopWidth !== '0px' && s.borderTopStyle !== 'none' ? [s.borderTopColor] : []);
    return { rand: Math.max(1, ...cols.map(c => ratio(eff(bg.length ? `rgb(${bg})` : '#fff', c), bg))), flaeche: ratio(eff(`rgb(${bg})`, s.backgroundColor), bg) }; };
  const pick = { 'Fälligkeit': dlg.querySelector('[aria-haspopup=dialog]'), 'Beschreibung (Editor-Rahmen)': dlg.querySelector('[aria-label=Beschreibung]')?.closest('.rounded-xl') }; // „in Liste …“ unter dem Titel ist kein Feld mehr, sondern Text mit Pfeil (unsichtbares select darüber), Kontrast prüft axe
  return Object.fromEntries(Object.entries(pick).map(([k, e]) => [k, e ? edge(e) : null]));
});
for (const [name, dev] of [['Handy', phone], ['Desktop', { viewport: { width: 1440, height: 900 } }]]) for (const scheme of ['light', 'dark']) {
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', colorScheme: scheme, ...dev }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500); await p.getByText('Login-Fehler bei abgelaufener Sitzung').first().click(); await p.waitForTimeout(900);
  const m = await measure(p); console.log(`-- ${name}, ${scheme === 'light' ? 'hell' : 'dunkel'}:`, JSON.stringify(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, v && `Rand ${v.rand.toFixed(2)} / Fläche ${v.flaeche.toFixed(2)}`]))));
  for (const [k, v] of Object.entries(m)) t(`${name} ${scheme === 'light' ? 'hell' : 'dunkel'}: „${k}“ hebt sich ab (Rand ≥ 2,5:1 oder Fläche ≥ 1,3:1)`, !!v && (v.rand >= 2.5 || v.flaeche >= 1.3), v && `${v.rand.toFixed(2)}/${v.flaeche.toFixed(2)}`);
  await p.screenshot({ path: `shots/forms-${name}-${scheme}.png` }); await ctx.close();
}

console.log('== Fälligkeit auf dem Handy: leeres Feld sichtbar, Antippen öffnet die eigene Auswahl');
const card = (await (await a.get(`/api/boards/${id}`)).json()).cards.find(c => c.title.startsWith('Passwort-Reset'));
await a.patch(`/api/cards/${card.id}`, { data: { due: null } });
for (const scheme of ['light', 'dark']) {
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', colorScheme: scheme, ...phone }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500); await p.getByText('Passwort-Reset Flow dokumentieren').first().click(); await p.waitForTimeout(900);
  const L = scheme === 'light' ? 'hell' : 'dunkel';
  const box = p.locator('[role=dialog][aria-modal=true]').first().getByRole('button', { name: /^Fälligkeit:/ });
  t(`${L}: eigenes Feld mit Hinweistext ist da`, (await box.innerText()).includes('Datum und Uhrzeit wählen'));
  const bb = await box.boundingBox(); t(`${L}: Feld ist ≥ 44 px hoch und breit genug`, bb.height >= 44 && bb.width >= 200, JSON.stringify(bb));
  const m = await measure(p); t(`${L}: sichtbarer Rand ≥ 2,5:1`, m['Fälligkeit'].rand >= 2.5, JSON.stringify(m['Fälligkeit']));
  await p.screenshot({ path: `shots/due-empty-${scheme}.png` });
  const when = new Date(); when.setDate(when.getDate() + 3); when.setHours(10, 30, 0, 0);
  await pickDateTime(p, box, when, { touch: true }); await p.waitForTimeout(800);
  t(`${L}: gewähltes Datum erscheint im Feld`, (await box.innerText()).includes('10:30'), await box.innerText());
  const saved = (await (await a.get(`/api/cards/${card.id}`)).json()).card.due; t(`${L}: Datum wurde gespeichert`, saved === when.toISOString(), String(saved));
  await a.patch(`/api/cards/${card.id}`, { data: { due: null } }); await ctx.close();
}
await b.close(); console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
