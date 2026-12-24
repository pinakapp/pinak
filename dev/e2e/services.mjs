// Anbindungen (Dienstkonten): Reiter „Anbindungen“ in „Projekt verwalten“ – anlegen mit Board-Zugriff, Schlüssel erzeugen (einmal sichtbar, gilt an /api/v1),
// Personen im Board mit „Anbindung“, Schlüssel widerrufen, entfernen; Desktop und Handy, mit axe. Rechte und Grenzen prüft smoke.sh („Dienstkonten“).
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, track, quiet, until, api } from './lib.mjs';
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, desk = { viewport: { width: 1440, height: 900 } };
const axe = async (p, name) => { const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(); t(`${name}: axe 0 Verstöße`, r.violations.length === 0, r.violations.map(v => `${v.id}×${v.nodes.length} ${v.nodes.map(n => n.target.join(' ') + ' ' + (n.any[0]?.message ?? '')).join(' | ')}`).join(', ')); };
const v1 = async key => (await fetch(`${BASE}/api/v1/me`, { headers: { authorization: `Bearer ${key}` } })).status;
const openProject = async p => {
  await p.goto(BASE); await quiet(p);
  await p.getByRole('button', { name: 'Hauptmenü' }).click(); await quiet(p);
  await p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: 'Projekt „Produkt“ verwalten' }).click(); await quiet(p);
  const dlg = p.getByRole('dialog', { name: 'Projekt verwalten' });
  await dlg.getByRole('tab', { name: 'Anbindungen' }).click(); await quiet(p);
  return dlg;
};
const confirm = async (p, label) => { await p.getByRole('alertdialog').getByRole('button', { name: label, exact: true }).click(); await quiet(p); };

// Reste eines abgebrochenen Laufs entfernen (Namen sind im Projekt eindeutig)
{ const a = await api('alice.json'), prj = (await (await a.get('/api/projects')).json()).find(x => x.name === 'Produkt').id;
  for (const s of (await (await a.get(`/api/projects/${prj}/services`)).json()).items.filter(x => x.name.startsWith('E2E-'))) await a.delete(`/api/services/${s.id}`);
  await a.dispose(); }

for (const [name, dev] of [['Desktop', desk], ['Handy', phone]]) {
  console.log(`== ${name}`);
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', ...dev }), p = await ctx.newPage(); track(p);
  const dlg = await openProject(p), svc = `E2E-${name}`;
  t(`${name}: Reiter „Anbindungen“ mit Erklärung`, (await dlg.getByText('Eine Anbindung ist ein Zugang für ein anderes System').count()) === 1);
  await dlg.getByLabel('Name', { exact: true }).fill(svc);
  await dlg.getByLabel('Produkt-Launch Q4').selectOption('editor');
  await axe(p, `${name} Anbindungen, Formular ausgefüllt`);
  await dlg.getByRole('button', { name: 'Anbindung anlegen' }).click(); await quiet(p);
  const row = dlg.getByRole('listitem').filter({ hasText: svc });
  t(`${name}: angelegt, mit Board und Rolle, noch ohne Schlüssel`, await until(async () => (await row.getByText('Produkt-Launch Q4 (Bearbeiter)').count()) === 1 && (await row.getByText('Ohne Schlüssel').count()) === 1));
  t(`${name}: Formular für den Schlüssel gleich offen`, await until(async () => (await row.getByRole('button', { name: 'Schlüssel erzeugen' }).count()) === 1));
  if (name === 'Handy') { const h = await Promise.all(['Schlüssel erzeugen', `Anbindung ${svc} ändern`, `Anbindung ${svc} entfernen`].map(async n => Math.round((await row.getByRole('button', { name: n }).boundingBox()).height))); t(`Handy: Knöpfe mindestens 44 px hoch (${h})`, h.every(x => x >= 44)); }
  await row.getByRole('button', { name: 'Schlüssel erzeugen' }).click(); await quiet(p);
  const keyBox = row.getByRole('textbox', { name: 'Neuer Schlüssel' });
  t(`${name}: Schlüssel einmal angezeigt`, await until(async () => /^pk_[\w-]{43}$/.test(await keyBox.inputValue())));
  const key = await keyBox.inputValue();
  t(`${name}: Schlüssel gilt an /api/v1`, (await v1(key)) === 200);
  t(`${name}: Zeile nennt Schlüssel und Ablauf`, await until(async () => (await row.getByText(new RegExp(`Schlüssel ${key.slice(0, 7)}…, läuft ab am`)).count()) === 1));
  await axe(p, `${name} Anbindung mit neuem Schlüssel`);
  if (name === 'Desktop') {
    await dlg.screenshot({ path: 'shots/anbindungen.png' });
    // Personen im Board: Anbindung mit Kennzeichen, ohne Rolle zum Ändern
    await p.keyboard.press('Escape'); await quiet(p);
    const a = await api('alice.json'), boards = await (await a.get('/api/boards')).json(), bid = boards.find(x => x.name === 'Produkt-Launch Q4').id;
    const members = (await (await a.get(`/api/boards/${bid}`)).json()).members;
    t('Board-Antwort: Anbindung mit service', members.some(m => m.name === svc && m.service === true));
    await a.dispose();
    await p.goto(`${BASE}/b/${bid}`); await quiet(p);
    await p.getByRole('button', { name: /^Mitglieder \(\d+\)$/ }).first().click(); await quiet(p);
    const md = p.getByRole('dialog', { name: 'Mitglieder' });
    t('Personen im Board: „Anbindung · Bearbeiter“, Hinweis auf den Reiter', await until(async () => (await md.getByText('Anbindung · Bearbeiter').count()) === 1 && (await md.getByText(/Sie verwaltet die Projektleitung unter „Projekt verwalten“/).count()) === 1));
    t('… ohne Rollenauswahl für die Anbindung', (await md.getByRole('combobox', { name: `Rolle von ${svc}` }).count()) === 0);
    await axe(p, 'Personen im Board mit Anbindung');
    await p.keyboard.press('Escape'); await quiet(p);
    // Vorfall über v1: Karte mit „Kennung von außen“ im Kartendialog
    const ev = await (await fetch(`${BASE}/api/v1/boards/${bid}/events`, { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ key: 'e2e-monitor', status: 'open', title: 'E2E-Vorfall' }) })).json();
    t('Vorfall über v1 angelegt', ev.action === 'created');
    await p.goto(`${BASE}/b/${bid}?karte=${ev.card.id}`); await quiet(p);
    const cd = p.getByRole('dialog', { name: 'E2E-Vorfall' });
    t('Kartendialog: „Kennung von außen: e2e-monitor“', await until(async () => (await cd.getByText('Kennung von außen: e2e-monitor', { exact: true }).count()) === 1));
    await axe(p, 'Kartendialog mit Kennung von außen');
    await p.keyboard.press('Escape'); await quiet(p);
    { const a2 = await api('alice.json'); await a2.delete(`/api/cards/${ev.card.id}`); await a2.delete(`/api/trash/${ev.card.id}`); await a2.dispose(); }
    const d2 = await openProject(p), row2 = d2.getByRole('listitem').filter({ hasText: svc });
    await row2.getByRole('button', { name: `Schlüssel von ${svc} widerrufen` }).click(); await confirm(p, 'Schlüssel widerrufen');
    t('widerrufen: Hinweis, Zeile ohne Schlüssel, /api/v1 lehnt ab', await until(async () => (await p.getByRole('status').filter({ hasText: `Schlüssel von „${svc}“ widerrufen` }).count()) > 0 && (await row2.getByText('Ohne Schlüssel').count()) === 1) && (await v1(key)) === 401);
    await row2.getByRole('button', { name: `Anbindung ${svc} ändern` }).click();
    await row2.getByLabel('Name', { exact: true }).fill(`${svc} neu`); await row2.getByRole('button', { name: 'Speichern' }).click(); await quiet(p);
    t('ändern: neuer Name', await until(async () => (await d2.getByRole('listitem').filter({ hasText: `${svc} neu` }).count()) === 1));
    const row3 = d2.getByRole('listitem').filter({ hasText: `${svc} neu` });
    await row3.getByRole('button', { name: `Anbindung ${svc} neu entfernen` }).click(); await confirm(p, 'Entfernen');
    t('entfernen: aus der Liste weg', await until(async () => (await d2.getByRole('listitem').filter({ hasText: svc }).count()) === 0));
  } else {
    await row.getByRole('button', { name: `Anbindung ${svc} entfernen` }).click(); await confirm(p, 'Entfernen');
    t(`${name}: entfernen, Schlüssel gilt nicht mehr`, await until(async () => (await dlg.getByRole('listitem').filter({ hasText: svc }).count()) === 0) && (await v1(key)) === 401);
  }
  await ctx.close();
}
await b.close(); console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
