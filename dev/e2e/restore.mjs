// Projekt aus Export wiederherstellen: Projekte → „Projekt aus Export wiederherstellen …“, ZIP hochladen, Vorschau mit Personen, neuer Name, Wiederherstellen → „Projekt verwalten“
// des neuen Projekts; falsche Datei als Hinweis, Hindernisse aus der Vorschau (manipulierte Antwort), offline ausgegraut; Desktop und Handy, mit axe. Rechte und Inhalt im Detail: smoke.sh.
// Räumt das neue Projekt am Ende wieder ab (sonst gäbe es Boards doppelt für die folgenden Tests).
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, track, quiet, until, api } from './lib.mjs';
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, desk = { viewport: { width: 1440, height: 900 } };
const axe = async (p, name) => { const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(); t(`${name}: axe 0 Verstöße`, r.violations.length === 0, r.violations.map(v => `${v.id}×${v.nodes.length}`).join(', ')); };

// Export von „Produkt“ als Grundlage (ohne Anhänge, damit es schnell geht; Anhänge prüft smoke.sh)
const a = await api('alice.json'), dir = mkdtempSync(`${tmpdir()}/pinak-restore-`), zip = `${dir}/produkt.zip`, bad = `${dir}/kein-export.zip`;
const prod = (await (await a.get('/api/projects')).json()).find(p => p.name === 'Produkt');
writeFileSync(zip, await (await a.get(`/api/projects/${prod.id}/export?attachments=0&history=1`)).body());
writeFileSync(bad, 'kein ZIP');
const made = [];

for (const [name, dev] of [['Desktop', desk], ['Handy', phone]]) {
  console.log(`== ${name}`);
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', ...dev }), p = await ctx.newPage(); track(p);
  await p.goto(BASE); await quiet(p);
  await p.getByRole('button', { name: 'Hauptmenü' }).click(); await quiet(p);
  await p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: 'Projekte', exact: true }).click(); await quiet(p);
  await p.getByRole('dialog', { name: 'Projekte' }).getByRole('button', { name: 'Projekt aus Export wiederherstellen …' }).click(); await quiet(p);
  const dlg = p.getByRole('dialog', { name: 'Projekt wiederherstellen' }), choose = dlg.getByRole('button', { name: 'ZIP-Datei wählen …' }), input = dlg.locator('input[type=file]');
  t(`${name}: Dialog mit Erklärung und Grenze`, (await dlg.getByText('Das ursprüngliche Projekt bleibt unberührt').count()) === 1 && (await dlg.getByText(/^Höchstens 2 GB\./).count()) === 1);
  if (name === 'Handy') t('Handy: „ZIP-Datei wählen …“ mindestens 44 px hoch', Math.round((await choose.boundingBox()).height) >= 44);
  await axe(p, `${name} Dialog`);

  if (name === 'Desktop') {
    // keine ZIP-Datei: Hinweis aus der Oberfläche, Dialog bleibt bei der Auswahl
    await input.setInputFiles(bad);
    t('falsche Datei: Hinweis „kein Export aus Pinak“', await until(async () => (await p.getByRole('status').filter({ hasText: 'Die Datei ist kein Export aus Pinak' }).count()) > 0));
    t('… wieder bei „ZIP-Datei wählen …“', await until(() => choose.isVisible()));
    // Hindernis aus der Vorschau (manipulierte Antwort): als Hinweis, Knopf gesperrt
    // (ganze Antwort erfunden: route.fetch verliert den Inhalt eines Uploads)
    const fake = { id: '00000000-0000-4000-8000-000000000000', name: 'Produkt', exportedAt: new Date().toISOString(), app: '1.3.2', version: 1, options: { attachments: true, history: false }, boards: 1, lists: 4, cards: 12, archived: 0,
      comments: 0, attachments: 3, bytes: 7 * 1024 ** 3, times: 0, history: 0, skipped: { files: 0, times: 0, running: 0 }, people: [{ name: 'Alice', email: 'alice@test.local', role: 'lead', boards: 1, me: true }], unknown: [],
      problems: [{ code: 'import-quota', size: '7', quota: '5', error: 'x' }], historyOff: false };
    await ctx.route('**/api/imports', r => r.fulfill({ json: fake }));
    await input.setInputFiles(zip);
    const blocked = dlg.getByRole('alert');
    t('Hindernis: Liste mit Text aus der Oberfläche', await until(async () => (await blocked.getByText('Die Anhänge brauchen 7 GB, ein Projekt darf hier höchstens 5 GB belegen.', { exact: false }).count()) === 1));
    t('… „Projekt wiederherstellen“ gesperrt', await dlg.getByRole('button', { name: 'Projekt wiederherstellen' }).isDisabled());
    await ctx.unroute('**/api/imports');
    // offline: Auswahl gesperrt
    await dlg.getByRole('button', { name: 'Schließen' }).click(); await quiet(p);
    await p.getByRole('dialog', { name: 'Projekte' }).getByRole('button', { name: 'Projekt aus Export wiederherstellen …' }).click(); await quiet(p);
    await ctx.setOffline(true);
    t('offline: „ZIP-Datei wählen …“ gesperrt mit Hinweis', await until(async () => await choose.isDisabled() && (await dlg.getByText('Wiederherstellen geht nur mit Verbindung zum Server.').count()) === 1));
    await ctx.setOffline(false); await until(() => choose.isEnabled());
  }

  // Vorschau
  await input.setInputFiles(zip);
  const summary = dlg.getByText(/^Projekt „Produkt“, exportiert am /);
  t(`${name}: Vorschau mit Projekt und Zahlen`, await until(() => summary.isVisible(), 15000) && (await dlg.getByText(/\d+ Boards? · \d+ Karten?/).count()) === 1);
  t(`${name}: Personen mit Rolle, ich als Projektleitung`, (await dlg.getByText('Alice (ich)').count()) === 1 && (await dlg.getByRole('listitem').filter({ hasText: 'Alice (ich)' }).getByText('Projektleitung').count()) === 1);
  const field = dlg.getByRole('textbox', { name: 'Name des neuen Projekts' });
  t(`${name}: Name vorbelegt`, (await field.inputValue()) === 'Produkt');
  await axe(p, `${name} Vorschau`);
  if (name === 'Desktop') await dlg.screenshot({ path: 'shots/restore-preview.png' });
  if (name === 'Handy') { const go = dlg.getByRole('button', { name: 'Projekt wiederherstellen' }); t('Handy: „Projekt wiederherstellen“ mindestens 44 px hoch', Math.round((await go.boundingBox()).height) >= 44); }

  // Wiederherstellen: danach „Projekt verwalten“ des neuen Projekts
  const title = `Produkt (wiederhergestellt ${name})`;
  await field.fill(title);
  await dlg.getByRole('button', { name: 'Projekt wiederherstellen' }).click();
  const manage = p.getByRole('dialog', { name: 'Projekt verwalten' });
  t(`${name}: fertig, Hinweis und „Projekt verwalten“ des neuen Projekts`, await until(async () => (await manage.count()) === 1 && (await manage.getByRole('textbox', { name: 'Projektname' }).inputValue()) === title, 20000)
    && (await p.getByRole('status').filter({ hasText: 'Projekt wiederhergestellt' }).count()) > 0);
  const np = (await (await a.get('/api/projects')).json()).find(x => x.name === title);
  t(`${name}: neues Projekt mit ebenso vielen Boards wie „Produkt“`, !!np && np.boardCount === prod.boardCount, JSON.stringify(np));
  if (np) made.push(np.id);
  await ctx.close();
}

// aufräumen: Boards und Projekte wieder entfernen
for (const id of made) {
  const d = await (await a.get(`/api/projects/${id}`)).json();
  for (const bd of d.boards) await a.delete(`/api/boards/${bd.id}`);
  t('aufgeräumt', (await a.delete(`/api/projects/${id}`)).status() === 204);
}
await a.dispose(); await b.close(); console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
