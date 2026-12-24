// Kartenfarben (Voreinstellungen mit Hell/Dunkel-Paaren) und Board-Hintergründe: Auswahl, Variante je Theme, Lesbarkeit
import { launch, BASE, api } from './lib.mjs';
import { AxeBuilder } from '@axe-core/playwright';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const orig = (await (await a.get(`/api/boards/${id}`)).json()).board; const set = d => a.patch(`/api/boards/${id}`, { data: d });
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const TINTS = ['blau', 'tuerkis', 'gruen', 'limette', 'gelb', 'orange', 'rot', 'rosa', 'violett', 'sand', 'grau'], BGS = ['nebel', 'himmel', 'minze', 'lavendel', 'rosa', 'pfirsich', 'sand', 'nacht', 'tiefsee', 'pflaume', 'graphit'];
const mk = async scheme => { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', colorScheme: scheme, viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage(); await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500); await p.mouse.move(700, 800); return { ctx, p }; };
// ein Kontext je Farbschema für die Schleifen: Farbe über die API setzen, die Seite übernimmt sie per Echtzeit; warten, bis sich der gemessene Wert ändert (statt je Farbe neuer Kontext + feste Wartezeit)
const live = async scheme => { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', colorScheme: scheme, reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage(); await p.goto(`${BASE}/b/${id}`); await p.locator('section[data-list] .surface-card').first().waitFor(); await p.mouse.move(700, 800); return { ctx, p }; };
const change = async (p, read, d) => { const before = await read(p); await set(d); for (let i = 0; i < 80; i++) { await p.waitForTimeout(100); const v = await read(p); if (v !== before) return v; } return before; }; // nach 8 s ohne Änderung: alter Wert (der Test meldet dann den Fehler)
const bgImg = p => p.evaluate(() => getComputedStyle(document.querySelector('header').closest('div.h-full')).backgroundImage);
const cardBg = p => p.evaluate(() => getComputedStyle(document.querySelector('section[data-list] .surface-card')).backgroundColor);
const contrast = async p => (await new AxeBuilder({ page: p }).withRules(['color-contrast']).analyze()).violations.reduce((n, v) => n + v.nodes.length, 0);
try {
  console.log('== Auswahl im Dialog');
  await set({ cardBg: null, cardFg: null });
  let { ctx, p } = await mk('light');
  await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Darstellung' }).click(); await p.waitForTimeout(500);
  t('12 Optionen (Standard + 11 Farben)', await p.getByRole('radiogroup', { name: 'Kartenfarbe', exact: true }).getByRole('radio').count() === 12);
  t('genauso viele Felder wie beim Hintergrund (12)', await p.getByRole('radiogroup', { name: 'Hintergrund', exact: true }).getByRole('radio').count() === 12);
  t('Reihenfolge der Kartenfarben', JSON.stringify(await p.getByRole('radiogroup', { name: 'Kartenfarbe', exact: true }).getByRole('radio').evaluateAll(l => l.map(e => e.getAttribute('aria-label')))) === JSON.stringify(['Standard', 'Blau', 'Türkis', 'Grün', 'Limette', 'Gelb', 'Orange', 'Rot', 'Rosa', 'Violett', 'Sand', 'Grau']));
  await p.screenshot({ path: 'shots/kartenfarben-Desktop.png' });
  t('„Standard“ ist gewählt', await p.getByRole('radiogroup', { name: 'Kartenfarbe', exact: true }).getByRole('radio', { name: 'Standard' }).getAttribute('aria-checked') === 'true');
  await p.getByRole('radiogroup', { name: 'Kartenfarbe', exact: true }).getByRole('radio', { name: 'Gelb' }).click(); await p.waitForTimeout(700);
  let bd = (await (await a.get(`/api/boards/${id}`)).json()).board; t('Gelb gespeichert als Voreinstellung', bd.cardBg === 'gelb' && bd.cardFg === null, JSON.stringify([bd.cardBg, bd.cardFg]));
  t('Gelb ist markiert', await p.getByRole('radiogroup', { name: 'Kartenfarbe', exact: true }).getByRole('radio', { name: 'Gelb' }).getAttribute('aria-checked') === 'true');
  await p.getByRole('radiogroup', { name: 'Kartenfarbe', exact: true }).getByRole('radio', { name: 'Standard' }).click(); await p.waitForTimeout(700);
  bd = (await (await a.get(`/api/boards/${id}`)).json()).board; t('Standard setzt zurück', bd.cardBg === null);
  await ctx.close();

  console.log('== Hell/Dunkel-Variante');
  await set({ cardBg: 'blau', cardFg: null });
  ({ ctx, p } = await mk('light')); t('Blau hell = #dbeafe', await cardBg(p) === 'rgb(219, 234, 254)', await cardBg(p)); await ctx.close();
  ({ ctx, p } = await mk('dark')); t('Blau dunkel = #1e3a5f', await cardBg(p) === 'rgb(30, 58, 95)', await cardBg(p)); await ctx.close();

  console.log('== Neue Farben: hell und dunkel wie festgelegt, alle 11 untereinander verschieden');
  const NEWC = { limette: ['rgb(225, 245, 202)', 'rgb(48, 66, 16)'], rot: ['rgb(250, 217, 210)', 'rgb(87, 21, 21)'], sand: ['rgb(228, 223, 193)', 'rgb(56, 47, 34)'] };
  const seen = { light: new Set(), dark: new Set() }, axeN = { light: {}, dark: {} };
  for (const scheme of ['light', 'dark']) { await set({ cardBg: null, cardFg: null }); ({ ctx, p } = await live(scheme));
    for (const k of TINTS) { const c = await change(p, cardBg, { cardBg: k, cardFg: null }); seen[scheme].add(c); if (NEWC[k]) t(`${k} ${scheme === 'light' ? 'hell' : 'dunkel'} = ${NEWC[k][scheme === 'light' ? 0 : 1]}`, c === NEWC[k][scheme === 'light' ? 0 : 1], c); axeN[scheme][k] = await contrast(p); }
    await ctx.close(); }
  t('hell: 11 verschiedene Farben', seen.light.size === 11, String(seen.light.size)); t('dunkel: 11 verschiedene Farben', seen.dark.size === 11, String(seen.dark.size));
  await set({ cardBg: 'rot', cardFg: null }); ({ ctx, p } = await mk('light')); await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Darstellung' }).click(); await p.waitForTimeout(500); t('Rot ist im Dialog als gewählt markiert', await p.getByRole('radiogroup', { name: 'Kartenfarbe', exact: true }).getByRole('radio', { name: 'Rot' }).getAttribute('aria-checked') === 'true'); await ctx.close();

  console.log('== Lesbarkeit aller Voreinstellungen (axe)');
  for (const k of TINTS) for (const scheme of ['light', 'dark']) { const n = axeN[scheme][k]; t(`${k} ${scheme === 'light' ? 'hell' : 'dunkel'}: keine Kontrastverstöße`, n === 0, String(n)); } // gemessen in der Schleife oben

  console.log('== Labels auf farbigen Karten: feiner Rand in Label-Farbe, auf Standard-Karten nicht');
  const edged = p => p.evaluate(() => [...document.querySelectorAll('section[data-list] .surface-card span.rounded-md')].filter(e => getComputedStyle(e).boxShadow.includes('inset')).length);
  for (const scheme of ['light', 'dark']) { const n = scheme === 'light' ? 'hell' : 'dunkel';
    await set({ cardBg: 'blau', cardFg: null }); ({ ctx, p } = await mk(scheme)); const on = await edged(p); t(`Blau ${n}: Labels mit Rand`, on > 0, String(on)); await ctx.close();
    await set({ cardBg: null, cardFg: null }); ({ ctx, p } = await mk(scheme)); const off = await edged(p); t(`Standard ${n}: Labels ohne Rand`, off === 0, String(off)); await ctx.close(); }

  console.log('== Älterer freier Farbwert');
  await set({ cardBg: '#aabbcc', cardFg: '#000000' });
  ({ ctx, p } = await mk('light')); t('alter Hex-Wert wird weiter angezeigt', await cardBg(p) === 'rgb(170, 187, 204)', await cardBg(p));
  await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Darstellung' }).click(); await p.waitForTimeout(500);
  t('„Eigene Farbe (bisher)“ ist gewählt', await p.getByRole('radio', { name: /Eigene Farbe/ }).getAttribute('aria-checked') === 'true');
  await p.getByRole('radiogroup', { name: 'Kartenfarbe', exact: true }).getByRole('radio', { name: 'Violett' }).click(); await p.waitForTimeout(700);
  bd = (await (await a.get(`/api/boards/${id}`)).json()).board; t('Voreinstellung ersetzt den alten Wert samt Textfarbe', bd.cardBg === 'violett' && bd.cardFg === null, JSON.stringify([bd.cardBg, bd.cardFg]));
  await ctx.close();

  console.log('== Board-Hintergründe');
  await set({ cardBg: null, cardFg: null });
  for (const scheme of ['light', 'dark']) { await set({ bg: null }); ({ ctx, p } = await live(scheme));
    for (const k of BGS) { const bgc = await change(p, bgImg, { bg: k }); const n = await contrast(p);
      t(`${k} ${scheme === 'light' ? 'hell' : 'dunkel'}: Verlauf gesetzt, Kontrast ok`, bgc.includes('linear-gradient') && n === 0, `${bgc.slice(0, 60)} / ${n}`); }
    if (scheme === 'light') { const x = await change(p, bgImg, { bg: 'nebel' }); t('Nebel hell = ruhiger Verlauf', x.includes('rgb(101, 130, 159)') && x.includes('rgb(95, 114, 146)'), x.slice(0, 90)); }
    await ctx.close(); }
} finally { await set({ bg: orig.bg, cardBg: orig.cardBg, cardFg: orig.cardFg }); await b.close(); }
console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
