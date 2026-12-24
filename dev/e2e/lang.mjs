// Sprache: Auswahl in Mein Konto (Automatisch/Deutsch/English), Speichern beim Server und im Gerätespeicher, Neuladen in der neuen Sprache,
// englischer Browser ohne Wahl, Wahl auf einem anderen Gerät, lang am Dokument, fremde Browsersprache fällt auf die Standardsprache, axe auf Englisch, Taste K mit griechischer Belegung, griechische Schrift (Inter), axe
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, until } from './lib.mjs';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
await a.put('/api/me/lang', { data: { lang: null } });
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const meLang = async () => (await (await a.get('/api/me')).json()).lang;
const mk = async (locale, init) => {
  const ctx = await b.newContext({ storageState: 'alice.json', locale, reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  if (init) await ctx.addInitScript(init);
  const p = await ctx.newPage(); await p.goto(`${BASE}/b/${id}`); await p.waitForSelector('[role=group]'); return { ctx, p };
};
const openAccount = async p => { await p.getByRole('button', { name: 'Hauptmenü' }).click(); await p.getByRole('button', { name: /^Mein Konto:/ }).click(); return p.getByRole('combobox', { name: 'Sprache' }); };
const stored = p => p.evaluate(() => localStorage.getItem('pinak.lang'));

{ // Deutsch im Browser: Auswahl, Speichern, Zurücksetzen
  const { ctx, p } = await mk('de-AT');
  t('Dokument lang="de"', (await p.evaluate(() => document.documentElement.lang)) === 'de');
  const sel = await openAccount(p);
  t('Auswahl „Sprache“ steht auf Automatisch (Deutsch)', (await sel.inputValue()) === '' && (await sel.locator('option:checked').textContent()) === 'Automatisch (Deutsch)');
  t('Sprachen mit Namen in der Sprache selbst und lang', (await sel.locator('option[value="de"][lang="de"]').textContent()) === 'Deutsch');
  const r = await new AxeBuilder({ page: p }).include('[role=dialog]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  t('Mein Konto mit Sprache: axe 0 Verstöße', r.violations.length === 0, r.violations.map(v => v.id).join(', '));
  await p.evaluate(() => { window.__noReload = 1; });
  await sel.selectOption('de');
  await until(async () => (await meLang()) === 'de');
  t('Deutsch gewählt: Server und Gerätespeicher', (await meLang()) === 'de' && (await stored(p)) === 'de');
  t('… Meldung „Sprache gespeichert“', await p.getByText('Sprache gespeichert', { exact: true }).isVisible());
  t('… gleiche Sprache: kein Neuladen', (await p.evaluate(() => window.__noReload)) === 1);
  await sel.selectOption('');
  await until(async () => (await meLang()) === null);
  t('Automatisch: Wahl beim Server und im Gerätespeicher entfernt', (await meLang()) === null && (await stored(p)) === null);
  await ctx.close();
}
{ // Englisch wählen: Neuladen auf Englisch, Auswahl bleibt, zurück auf Automatisch (Deutsch). Nach einem Sprachwechsel kann die App noch einmal neu laden
  // (adoptLang nach dem Abgleich mit dem Server): Prüfungen danach immer über until, das diese Navigation übersteht, nie mit einem einzelnen evaluate
  const { ctx, p } = await mk('de-AT');
  let sel = await openAccount(p);
  await Promise.all([p.waitForEvent('load'), sel.selectOption('en')]);
  await p.waitForSelector('[role=group]');
  t('English gewählt: Seite lädt neu, lang="en", Hauptmenü auf Englisch', await until(async () => (await p.evaluate(() => document.documentElement.lang)) === 'en' && await p.getByRole('button', { name: 'Main menu' }).isVisible() && (await meLang()) === 'en'));
  const axeBoard = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  t('Board auf Englisch: axe 0 Verstöße', axeBoard.violations.length === 0, axeBoard.violations.map(v => v.id).join(', '));
  await p.getByRole('button', { name: 'Main menu' }).click(); await p.getByRole('button', { name: /^My account:/ }).click();
  sel = p.getByRole('combobox', { name: 'Language' });
  t('… Mein Konto: „Language“ steht auf English, Automatisch heißt „Automatic (German)“ (deutscher Browser)', (await sel.inputValue()) === 'en' && (await sel.locator('option[value=""]').textContent()) === 'Automatic (German)');
  const axeAcc = await new AxeBuilder({ page: p }).include('[role=dialog]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  t('… Mein Konto auf Englisch: axe 0 Verstöße', axeAcc.violations.length === 0, axeAcc.violations.map(v => v.id).join(', '));
  await Promise.all([p.waitForEvent('load'), sel.selectOption('')]);
  await p.waitForSelector('[role=group]');
  t('Automatisch mit deutschem Browser: zurück auf Deutsch', await until(async () => (await p.evaluate(() => document.documentElement.lang)) === 'de' && await p.getByRole('button', { name: 'Hauptmenü' }).isVisible() && (await meLang()) === null));
  await ctx.close();
}
{ // englischer Browser ohne Wahl: Englisch; Wahl Deutsch auf einem anderen Gerät setzt sich beim nächsten Start durch
  const { ctx, p } = await mk('en-US');
  t('Englischer Browser ohne Wahl: Oberfläche auf Englisch', (await p.evaluate(() => document.documentElement.lang)) === 'en' && await p.getByRole('button', { name: 'Main menu' }).isVisible());
  await a.put('/api/me/lang', { data: { lang: 'de' } });
  await p.reload(); await until(async () => (await p.evaluate(() => document.documentElement.lang)) === 'de' && await p.getByRole('button', { name: 'Hauptmenü' }).isVisible().catch(() => false));
  // adoptLang lädt nach dem Abgleich mit dem Server noch einmal neu; until übersteht diese Navigation (ein einzelnes evaluate nicht)
  t('… Deutsch auf einem anderen Gerät gewählt: nach dem nächsten Start Deutsch', await until(async () => (await p.evaluate(() => document.documentElement.lang)) === 'de' && (await stored(p)) === 'de'));
  await a.put('/api/me/lang', { data: { lang: null } });
  await ctx.close();
}
{ // veraltete Wahl im Gerätespeicher (auf einem anderen Gerät zurückgesetzt): der Stand des Servers gilt
  const { ctx, p } = await mk('de-AT', () => { if (!sessionStorage.getItem('x')) { sessionStorage.setItem('x', '1'); localStorage.setItem('pinak.lang', 'de'); } });
  t('Gerätespeicher folgt /api/me (Wahl entfernt)', await until(async () => (await stored(p)) === null));
  await ctx.close();
}
{ // Browser in einer Sprache, die es in Pinak (noch) nicht gibt: Standardsprache
  const { ctx, p } = await mk('el-GR');
  t('Griechischer Browser: Oberfläche in der Standardsprache (lang="de")', (await p.evaluate(() => document.documentElement.lang)) === 'de' && await p.getByRole('button', { name: 'Hauptmenü' }).isVisible());
  const sel = await openAccount(p);
  t('… „Automatisch“ nennt die Standardsprache', (await sel.locator('option:checked').textContent()) === 'Automatisch (Deutsch)');
  await p.goto(`${BASE}/b/${id}`); await p.waitForSelector('[role=group]'); // ohne offenen Dialog (darüber sind Kürzel gesperrt)
  // Taste K mit griechischer Belegung liefert key „κ“, code „KeyK“
  const KEY = `pinak:density:${id}`, before = await p.evaluate(k => localStorage.getItem(k), KEY);
  await p.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'κ', code: 'KeyK', bubbles: true })));
  const after = await p.evaluate(k => localStorage.getItem(k), KEY);
  t('Taste K mit griechischer Tastatur schaltet die Kompaktansicht', after !== before, `${before} -> ${after}`);
  await p.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'κ', code: 'KeyK', bubbles: true })));
  t('… und wieder zurück', (await p.evaluate(k => localStorage.getItem(k), KEY)) === before);
  await p.evaluate(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'λ', code: 'KeyL', bubbles: true })));
  t('… andere griechische Taste schaltet nicht', (await p.evaluate(k => localStorage.getItem(k), KEY)) === before);
  const greek = await p.evaluate(async () => {
    const el = Object.assign(document.createElement('p'), { textContent: 'Ελληνικά: Προσθήκη κάρτας' }); document.body.append(el);
    const faces = await document.fonts.load('16px "Inter Variable"', 'Ελληνικά'); el.remove();
    return faces.some(f => f.unicodeRange.includes('U+370'));
  });
  t('Griechische Zeichen in Inter (eigene Schriftdatei)', greek);
  await ctx.close();
}
await a.put('/api/me/lang', { data: { lang: null } });
await b.close(); console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
