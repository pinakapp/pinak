// Übersicht der Tastenkürzel: Taste ? (nicht in Feldern, nicht über Dialogen), Eintrag im Hauptmenü nur am Desktop, Esc und Zurück schließen,
// Tasten je Gerät (Strg bzw. ⌘ mit Text für Screenreader), Hinweis im Editor aus derselben Quelle, Handy als Vollbild, axe hell und dunkel
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, quiet, track, until, layerGone } from './lib.mjs';
const a = await api('alice.json'), id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const card = (await (await a.get(`/api/boards/${id}`)).json()).cards[0];

const b = await launch({ de: true }); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const axe = async (p, name) => { const r = await new AxeBuilder({ page: p }).include('[role=dialog][aria-label="Tastenkürzel"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(); t(`${name}: axe 0 Verstöße`, r.violations.length === 0, r.violations.map(v => `${v.id}×${v.nodes.length}`).join(', ')); };
const base = { storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce' };
const help = p => p.getByRole('dialog', { name: 'Tastenkürzel' });
const go = async (p, path = `/b/${id}`) => { track(p); await p.goto(BASE + path); await p.waitForSelector(path === '/' ? 'h1' : '[role=group]'); await quiet(p); };
const row = (p, what) => help(p).locator('dl > div').filter({ has: p.locator('dt', { hasText: new RegExp(`^${what}$`) }) }).locator('dd');

{ // Desktop
  const ctx = await b.newContext({ ...base, viewport: { width: 1280, height: 900 } }), p = await ctx.newPage(); await go(p);
  await p.keyboard.press('?');
  t('Taste ? öffnet die Übersicht', await until(() => help(p).isVisible()));
  const groups = await help(p).locator('h3').allTextContents();
  t('Sieben Bereiche in fester Reihenfolge', groups.join('|') === 'Allgemein|Board|Hinzufügen|Kartendialog|Labels sortieren|Beschreibung und Kommentare|Datum und Uhrzeit', groups.join('|'));
  t('Fett: Strg + B (Linux)', (await row(p, 'Fett').innerText()).replace(/\s+/g, ' ').trim() === 'Strg + B', await row(p, 'Fett').innerText());
  t('Karte öffnen: Enter oder Leertaste', /Enter\s*oder\s*Leertaste/.test(await row(p, 'Karte öffnen').innerText()));
  t('Pfeile mit Text für Screenreader', (await row(p, 'Reiter wechseln').locator('.sr-only').allTextContents()).join('|') === 'Pfeil nach links|Pfeil nach rechts');
  t('Link öffnen: Klick ohne Tastenkästchen', (await row(p, 'Link öffnen').locator('kbd').count()) === 1 && /Klick/.test(await row(p, 'Link öffnen').innerText()));
  const box = await help(p).boundingBox();
  t(`Desktop: zwei Spalten, breiter Dialog (${Math.round(box.width)} px)`, box.width > 800 && await help(p).locator('section').evaluateAll(s => new Set(s.map(x => Math.round(x.getBoundingClientRect().left))).size === 2));
  await axe(p, 'Desktop hell');
  await p.keyboard.press('Escape');
  t('Esc schließt', await until(async () => !(await help(p).count())));
  await p.keyboard.press('/'); await p.keyboard.type('?');
  t('? im Suchfeld öffnet nichts und landet im Feld', (await help(p).count()) === 0 && (await p.evaluate(() => document.activeElement?.value)) === '?');
  await p.keyboard.press('Backspace'); await p.keyboard.press('Escape'); await p.evaluate(() => document.activeElement?.blur()); await layerGone(p);
  await p.goto(`${BASE}/b/${id}?karte=${card.id}`); await p.getByRole('dialog', { name: card.title }).waitFor(); await quiet(p);
  await p.keyboard.press('?');
  t('? über dem Kartendialog öffnet nichts', (await help(p).count()) === 0);
  await p.keyboard.press('Escape'); await until(async () => !(await p.getByRole('dialog', { name: card.title }).count()));
  await p.getByRole('button', { name: /Hauptmenü/ }).click();
  const entry = p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: 'Tastenkürzel' });
  t('Hauptmenü: Eintrag „Tastenkürzel“ mit aria-keyshortcuts', (await entry.count()) === 1 && (await entry.getAttribute('aria-keyshortcuts')) === '?');
  await entry.click();
  t('Eintrag öffnet die Übersicht, Menü geschlossen', await until(() => help(p).isVisible()) && (await p.getByRole('dialog', { name: 'Hauptmenü' }).count()) === 0);
  await p.goBack();
  t('Zurück schließt die Übersicht und bleibt im Board', await until(async () => !(await help(p).count())) && new URL(p.url()).pathname === `/b/${id}`);
  await go(p, '/');
  await p.keyboard.press('?');
  t('Startseite: ? öffnet die Übersicht', await until(() => help(p).isVisible()));
  await ctx.close();
}
{ // Mac: ⌘ statt Strg, im Editor-Hinweis ebenso
  const ctx = await b.newContext({ ...base, viewport: { width: 1280, height: 900 }, colorScheme: 'dark' }); await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }));
  const p = await ctx.newPage(); await go(p);
  await p.keyboard.press('?'); await help(p).waitFor();
  t('Mac: Fett = ⌘ + B, vorgelesen als Befehlstaste', (await row(p, 'Fett').locator('[aria-hidden=true]').first().innerText()) === '⌘' && (await row(p, 'Fett').locator('.sr-only').innerText()) === 'Befehlstaste');
  t('Mac: Codeblock mit ⌥', (await row(p, 'Codeblock').innerText()).includes('⌥'));
  await axe(p, 'Desktop dunkel (Mac)');
  await ctx.close();
}
{ // Handy: kein Menüeintrag, ? (externe Tastatur) öffnet ein Vollbild
  const ctx = await b.newContext({ ...base, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), p = await ctx.newPage(); await go(p);
  await p.getByRole('button', { name: /Hauptmenü/ }).click(); await quiet(p);
  t('Handy: kein Eintrag „Tastenkürzel“ im Menü', (await p.getByRole('button', { name: 'Tastenkürzel' }).count()) === 0);
  await p.keyboard.press('Escape'); await quiet(p);
  await p.keyboard.press('?'); await help(p).waitFor();
  const box = await help(p).boundingBox();
  t('Handy: Vollbild mit einer Spalte', box.width === 390 && await help(p).locator('section').evaluateAll(s => new Set(s.map(x => Math.round(x.getBoundingClientRect().left))).size === 1));
  await axe(p, 'Handy');
  await ctx.close();
}
await b.close();
console.log(fails ? `${fails} Fehler` : 'alle ok'); process.exit(fails ? 1 : 0);
