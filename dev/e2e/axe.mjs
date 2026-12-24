import { launch, BASE, api } from './lib.mjs';
import { AxeBuilder } from '@axe-core/playwright';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const b = await launch(); const out = {};
const common = { storageState: 'alice.json', locale: 'de-AT', timezoneId: 'Europe/Vienna' };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const scenes = [
  ['Desktop hell Board', { viewport: { width: 1440, height: 900 } }, 'light', async p => {}],
  ['Desktop dunkel Board', { viewport: { width: 1440, height: 900 } }, 'dark', async p => {}],
  ['Desktop hell Karte', { viewport: { width: 1440, height: 900 } }, 'light', async p => { await p.getByText('Login-Fehler bei abgelaufener Sitzung').first().click(); await p.waitForTimeout(800); }],
  ['Desktop dunkel Karte', { viewport: { width: 1440, height: 900 } }, 'dark', async p => { await p.getByText('Login-Fehler bei abgelaufener Sitzung').first().click(); await p.waitForTimeout(800); }],
  ['Handy hell Board', phone, 'light', async p => {}],
  ['Handy dunkel Menü', phone, 'dark', async p => { await p.getByRole('button', { name: 'Hauptmenü' }).click(); await p.waitForTimeout(500); }],
];
const tot = {};
for (const [name, dev, scheme, act] of scenes) {
  const ctx = await b.newContext({ ...common, ...dev, colorScheme: scheme }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1800); await p.mouse.move(700, 500); await act(p);
  const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice']).analyze();
  console.log(`\n== ${name}: ${r.violations.length} Regeln verletzt`);
  for (const v of r.violations) { tot[v.id] = (tot[v.id] || 0) + v.nodes.length; console.log(`  [${v.impact}] ${v.id} ×${v.nodes.length}: ${v.help}`); }
  await ctx.close();
}
console.log('\nSumme je Regel:', JSON.stringify(tot));
await b.close();
