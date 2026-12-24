// Mitglied einladen mit Autovervollständigung: Tastatur, Maus/Touch, Esc, leere Treffer, Barrierefreiheit
import { launch, BASE, api, login } from './lib.mjs';
import { AxeBuilder } from '@axe-core/playwright';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const members = async () => (await (await a.get(`/api/boards/${id}`)).json()).members.map(m => m.name.toLowerCase());
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const { ctx: cc } = await login(b, 'carol'); await cc.close();      // Benutzer carol existiert jetzt
const dave = await login(b, 'dave'); await dave.ctx.close();
const rm = async n => { const m = (await (await a.get(`/api/boards/${id}`)).json()).members.find(x => x.name.toLowerCase() === n); if (m) await a.delete(`/api/boards/${id}/members/${m.userId}`); };
await rm('carol'); await rm('dave');
const open = async dev => { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 }, ...dev }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500); await p.getByRole('button', { name: /^Mitglieder \(/ }).click(); await p.waitForTimeout(600); return { ctx, p }; };
try {
  console.log('== Desktop, Tastatur');
  let { ctx, p } = await open();
  const cb = p.getByRole('combobox', { name: 'Name oder E-Mail suchen' });
  t('Suchfeld ist ganz oben (vor der Mitgliederliste)', (await cb.boundingBox()).y < (await p.getByRole('heading', { name: /\d Mitglied/ }).boundingBox()).y);
  await cb.click(); await p.waitForTimeout(400);
  t('Beim Fokussieren erscheinen schon Vorschläge', await p.getByRole('listbox').getByRole('option').count() >= 2);
  await cb.fill('car'); await p.waitForTimeout(500);
  t('„car“ findet carol (nur eine Option)', await p.getByRole('listbox').getByRole('option').count() === 1 && /carol/i.test(await p.getByRole('listbox').getByRole('option').first().innerText()));
  t('aria-expanded ist true, Option ist aktiv', await cb.getAttribute('aria-expanded') === 'true' && (await cb.getAttribute('aria-activedescendant')) !== null);
  const ax = await new AxeBuilder({ page: p }).analyze(); t('Barrierefreiheit mit offener Liste: 0 Verstöße', ax.violations.length === 0, ax.violations.map(v => v.id + '×' + v.nodes.length).join(', '));
  await p.screenshot({ path: 'shots/members-open.png' });
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  t('Esc schließt nur die Liste, der Dialog bleibt', await p.getByRole('listbox').getByRole('option').count() === 0 && await p.getByRole('dialog', { name: 'Mitglieder' }).count() === 1);
  await p.keyboard.press('ArrowDown'); await p.waitForTimeout(500);
  t('Pfeil runter öffnet die Liste nach Esc wieder', await p.getByRole('listbox').getByRole('option').count() === 1);
  await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  t('Enter wählt den Vorschlag (Name im Feld, E-Mail darunter)', (await cb.inputValue()).toLowerCase() === 'carol' && await p.getByText('carol@test.local').count() >= 1);
  await p.getByRole('combobox', { name: 'Name oder E-Mail suchen' }).press('Enter'); await p.waitForTimeout(900);
  t('zweites Enter lädt carol ein', (await members()).includes('carol'), (await members()).join(','));
  t('Feld ist wieder leer', (await cb.inputValue()) === '');
  await cb.fill('car'); await p.waitForTimeout(500); t('carol ist kein Vorschlag mehr', await p.getByRole('listbox').getByRole('option').count() === 0);
  await cb.fill('zzzz'); await p.waitForTimeout(500); t('keine Treffer: Hinweis statt leerer Liste', await p.getByRole('status').filter({ hasText: 'Keine Treffer' }).count() === 1);
  await ctx.close();

  console.log('== Handy (Touch), Auswahl per Tippen');
  ({ ctx, p } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }));
  const cm = p.getByRole('combobox', { name: 'Name oder E-Mail suchen' }); await cm.fill('dav'); await p.waitForTimeout(500);
  const ob = await p.getByRole('listbox').getByRole('option').first().boundingBox(); t('Option ist ≥ 44 px hoch', ob && ob.height >= 44, JSON.stringify(ob));
  await p.screenshot({ path: 'shots/members-mobile.png' });
  await p.getByRole('listbox').getByRole('option').first().tap(); await p.waitForTimeout(300);
  await p.getByRole('button', { name: 'Hinzufügen', exact: true }).tap(); await p.waitForTimeout(900);
  t('Tippen auf Option und „Hinzufügen“ lädt dave ein', (await members()).includes('dave'), (await members()).join(','));
  await ctx.close();

  console.log('== Alternative: vollständige E-Mail ohne Auswahl');
  await rm('dave'); ({ ctx, p } = await open());
  await p.getByRole('combobox', { name: 'Name oder E-Mail suchen' }).fill('dave@test.local'); await p.keyboard.press('Escape'); await p.getByRole('button', { name: 'Hinzufügen', exact: true }).click(); await p.waitForTimeout(900);
  t('exakte E-Mail funktioniert weiter', (await members()).includes('dave')); await ctx.close();
  ({ ctx, p } = await open()); await p.getByRole('combobox', { name: 'Name oder E-Mail suchen' }).fill('unsinn'); await p.getByRole('button', { name: 'Hinzufügen', exact: true }).click(); await p.waitForTimeout(500);
  t('Eingabe ohne Auswahl und ohne E-Mail wird nicht gesendet (Hinweis)', await p.getByText(/Bitte eine Person/).count() >= 1); await ctx.close();
} finally { await rm('carol'); await rm('dave'); await b.close(); }
console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
