// Projekt exportieren: Abschnitt in „Projekt verwalten“ → Einstellungen, Download als ZIP (Inhalt mit Python zipfile geprüft), Optionen, Fehler aus der Prüfung als Hinweis,
// offline ausgegraut; Desktop und Handy, mit axe. Rechte, Inhalt im Detail und Grenzen prüft smoke.sh („Projekt exportieren“).
import { execFileSync } from 'node:child_process';
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, track, quiet, until } from './lib.mjs';
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, desk = { viewport: { width: 1440, height: 900 } };
const axe = async (p, name) => { const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(); t(`${name}: axe 0 Verstöße`, r.violations.length === 0, r.violations.map(v => `${v.id}×${v.nodes.length}`).join(', ')); };
const zipInfo = path => JSON.parse(execFileSync('python3', ['-I', '-c', `import sys, zipfile, json
z = zipfile.ZipFile(sys.argv[1]); d = json.loads(z.read('projekt.json'))
print(json.dumps({ 'ok': z.testzip() is None, 'files': sum(1 for n in z.namelist() if n.startswith('anhaenge/')), 'project': d['project']['name'], 'options': d['options'],
  'history': any('history' in c for b in d['boards'] for l in b['lists'] for c in l['cards']) }))`, path], { encoding: 'utf8' }));

for (const [name, dev] of [['Desktop', desk], ['Handy', phone]]) {
  console.log(`== ${name}`);
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', acceptDownloads: true, ...dev }), p = await ctx.newPage(); track(p);
  await p.goto(BASE); await quiet(p);
  await p.getByRole('button', { name: 'Hauptmenü' }).click(); await quiet(p);
  await p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: 'Projekt „Produkt“ verwalten' }).click(); await quiet(p);
  const dlg = p.getByRole('dialog', { name: 'Projekt verwalten' }), go = dlg.getByRole('button', { name: 'Exportieren', exact: true });
  const files = dlg.getByRole('checkbox', { name: /^Anhänge und Hintergrundbilder mitnehmen \((unter 1 MB|[\d.,]+ [MG]B)\)$/ }), hist = dlg.getByRole('checkbox', { name: 'Verlauf der Karten mitnehmen' });
  await go.scrollIntoViewIfNeeded();
  t(`${name}: Abschnitt „Projekt exportieren“ mit Hinweis auf persönliche Daten`, (await dlg.getByRole('heading', { name: 'Projekt exportieren' }).count()) === 1 && (await dlg.getByText('Die Datei enthält Namen, E-Mail-Adressen und Zeiten').count()) === 1);
  t(`${name}: Anhänge angehakt, Verlauf nicht (Standard)`, await files.isChecked() && !(await hist.isChecked()));
  if (name === 'Handy') { const h = [await go.boundingBox(), await files.locator('xpath=..').boundingBox(), await hist.locator('xpath=..').boundingBox()].map(x => Math.round(x.height)); t(`Handy: Knopf und Kästchen mindestens 44 px hoch (${h})`, h.every(x => x >= 44)); }
  await axe(p, `${name} Projekt verwalten mit Export`);
  if (name === 'Desktop') await dlg.screenshot({ path: 'shots/export-dialog.png' });

  // Download mit Standard-Optionen
  { const [dl] = await Promise.all([p.waitForEvent('download'), go.click()]); const path = await dl.path(), z = zipInfo(path);
    t(`${name}: Download startet als pinak-Produkt-<Datum>.zip`, /^pinak-Produkt-\d{4}-\d{2}-\d{2}\.zip$/.test(dl.suggestedFilename()), dl.suggestedFilename());
    t(`${name}: ZIP gültig, Projekt „Produkt“, mit Anhängen, ohne Verlauf`, z.ok && z.project === 'Produkt' && z.files > 0 && !z.history, JSON.stringify(z));
    t(`${name}: Hinweis „Export gestartet“`, await until(async () => (await p.getByRole('status').filter({ hasText: 'Export gestartet' }).count()) > 0)); }

  if (name === 'Desktop') {
    // Optionen umgestellt: ohne Anhänge, mit Verlauf
    await files.uncheck(); await hist.check();
    { const [dl] = await Promise.all([p.waitForEvent('download'), go.click()]), z = zipInfo(await dl.path());
      t('Optionen: ohne Anhänge, mit Verlauf', z.ok && z.files === 0 && z.history && !z.options.attachments && z.options.history, JSON.stringify(z)); }
    // Prüfung meldet einen laufenden Export: Hinweis statt Download
    await ctx.route('**/export/check', r => r.fulfill({ status: 409, json: { code: 'export-running', error: 'x' } }));
    let downloads = 0; p.on('download', () => downloads++);
    await go.click();
    t('läuft schon ein Export: Hinweis aus der Oberfläche, kein Download', await until(async () => (await p.getByRole('status').filter({ hasText: 'Es läuft bereits ein Export' }).count()) > 0) && downloads === 0);
    await ctx.unroute('**/export/check');
    // offline: Knopf ausgegraut mit Hinweis
    await ctx.setOffline(true);
    t('offline: „Exportieren“ ausgegraut mit Hinweis', await until(async () => await go.isDisabled() && (await dlg.getByText('Exportieren geht nur mit Verbindung zum Server.').count()) === 1));
    await axe(p, 'offline mit Hinweis');
    await ctx.setOffline(false);
    t('wieder online: Knopf aktiv', await until(() => go.isEnabled()));
  }
  await ctx.close();
}
await b.close(); console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
