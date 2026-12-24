// Karte kopieren: „Kopieren …“ im Kartendialog, Dialog mit Titel, Board, Liste, Position und Teilen,
// Hinweis auf entfallende Labels/Personen im anderen Board, Esc führt zurück zur Karte, danach öffnet sich die Kopie (auch im anderen Board),
// Verlauf „als Kopie von …“, offline gesperrt, Betrachter ohne Knopf, archivierte Karte kopierbar, Handy (44 px); axe. Rechte und Inhalt im Detail: smoke.sh.
import { AxeBuilder } from '@axe-core/playwright';
import { launch, login, BASE, api, projectOf, quiet, track, until } from './lib.mjs';
const b = await launch({ de: true });
{ const x = await login(b, 'dora', {}, []); await x.ctx.storageState({ path: 'dora.json' }); await x.ctx.close(); } // Betrachterin (ohne Gruppe)
const a = await api('alice.json'), bo = await api('bob.json'), j = r => r.json();
const [bob, dora] = [await bo.get('/api/me').then(j), await (await api('dora.json')).get('/api/me').then(j)];
const prj = await projectOf(a);
const mk = async name => { const id = (await a.post('/api/boards', { data: { name, projectId: prj } }).then(j)).id; await a.post(`/api/boards/${id}/members`, { data: { userId: bob.id, role: 'editor' } }); return id; };
const src = await mk('Kopier-Quelle'), dst = await mk('Kopier-Ziel');
await a.post(`/api/boards/${src}/members`, { data: { userId: dora.id, role: 'viewer' } });
const [todo] = (await a.get(`/api/boards/${src}`).then(j)).lists.map(l => l.id);
const label = async (bid, name, color) => (await a.post(`/api/boards/${bid}/labels`, { data: { name, color } }).then(j)).id;
const red = await label(src, 'Rot', '#ef4444'), only = await label(src, 'Nur hier', '#3b82f6'); await label(dst, 'Rot', '#ef4444');
const add = async t => (await a.post(`/api/lists/${todo}/cards`, { data: { title: t } }).then(j)).id;
const tpl = await add('Vorlage'); await add('Danach');
await a.patch(`/api/cards/${tpl}`, { data: { description: '<p>Ablauf</p>' } });
for (const l of [red, only]) await a.put(`/api/cards/${tpl}/labels/${l}`);
await a.put(`/api/cards/${tpl}/members/${bob.id}`);
await a.post(`/api/cards/${tpl}/checklists`, { data: { title: 'Schritte' } });
const chk = (await a.get(`/api/cards/${tpl}`).then(j)).checklists[0].id;
await a.post(`/api/checklists/${chk}/items`, { data: { text: 'eins' } });
const item = (await a.get(`/api/cards/${tpl}`).then(j)).checklists[0].items[0].id;
await a.patch(`/api/items/${item}`, { data: { done: true } });
const order = async () => (await a.get(`/api/boards/${src}`).then(j)).cards.filter(c => c.listId === todo).sort((x, y) => x.pos - y.pos).map(c => c.title).join(',');
const axe = async p => (await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const page = async (who, opts = {}) => { const ctx = await b.newContext({ storageState: who, locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 }, ...opts }); const p = await ctx.newPage(); track(p); await p.goto(`${BASE}/b/${src}`); await quiet(p); return { ctx, p }; };
const openCard = async (p, title) => { await p.getByText(title, { exact: true }).first().click(); await quiet(p); return p.getByRole('dialog', { name: title }); };

{ // Bearbeiter am Desktop
  const { ctx, p } = await page('bob.json');
  let card = await openCard(p, 'Vorlage');
  await card.getByRole('button', { name: 'Kopieren …' }).click(); await quiet(p);
  const dlg = p.getByRole('dialog', { name: 'Karte kopieren' });
  t('Dialog „Karte kopieren“ ersetzt den Kartendialog', (await dlg.count()) === 1 && (await card.count()) === 0);
  t('… Titel vorbelegt, dieses Board, dieselbe Liste, „Unter dieser Karte“', (await dlg.getByRole('textbox', { name: 'Titel der neuen Karte' }).inputValue()) === 'Vorlage'
    && (await dlg.getByRole('combobox', { name: 'Board' }).inputValue()) === src && (await dlg.getByRole('combobox', { name: 'Liste' }).inputValue()) === todo
    && (await dlg.getByRole('combobox', { name: 'Position' }).inputValue()) === 'below');
  const box = n => dlg.getByRole('checkbox', { name: n, exact: true });
  t('… Teile mit Zahlen, angehakt; „Alle Punkte wieder offen“ angehakt', await box('Beschreibung').isChecked() && await box('1 Checkliste').isChecked() && await box('2 Labels').isChecked()
    && await box('1 zugeordnete Person').isChecked() && await box('Alle Punkte wieder offen').isChecked());
  t('… Hinweis, was nicht mitkommt', (await dlg.getByText('Kommentare, Verlauf und Zeiten bleiben bei der ursprünglichen Karte.', { exact: false }).count()) === 1);
  let v = await axe(p); t(`axe Dialog: 0 Verstöße ${v}`, !v);
  await p.keyboard.press('Escape'); await quiet(p);
  t('Esc: zurück zur Karte (nicht alles zu)', (await dlg.count()) === 0 && (await p.getByRole('dialog', { name: 'Vorlage' }).count()) === 1);

  // im selben Board unter die Vorlage, öffnet die Kopie
  await p.getByRole('dialog', { name: 'Vorlage' }).getByRole('button', { name: 'Kopieren …' }).click(); await quiet(p);
  await dlg.getByRole('textbox', { name: 'Titel der neuen Karte' }).fill('Vorlage Kopie');
  await dlg.getByRole('button', { name: 'Karte kopieren' }).click();
  card = p.getByRole('dialog', { name: 'Vorlage Kopie' });
  t('Kopieren: Hinweis, Kopie öffnet sich', await until(async () => (await card.count()) === 1) && (await p.getByRole('status').filter({ hasText: 'Karte kopiert' }).count()) > 0);
  t('… direkt unter der Vorlage', await until(async () => (await order()) === 'Vorlage,Vorlage Kopie,Danach'), await order());
  t('… Checklisten-Punkt wieder offen, im Board sichtbar', (await card.getByRole('checkbox', { name: 'eins' }).isChecked()) === false && await until(async () => (await p.locator('section[data-list]').getByText('Vorlage Kopie', { exact: true }).count()) === 1));
  await card.getByRole('tab', { name: 'Verlauf' }).click(); await quiet(p);
  t('… Verlauf: „hat die Karte als Kopie von „Vorlage“ in „Zu erledigen“ angelegt“', (await card.getByText('hat die Karte als Kopie von „Vorlage“ in „Zu erledigen“ angelegt').count()) === 1);
  await card.getByRole('button', { name: 'Schließen' }).first().click(); await quiet(p);

  // ins andere Board: Hinweis auf entfallendes Label, danach öffnet sich das Ziel-Board mit der Kopie
  card = await openCard(p, 'Vorlage');
  await card.getByRole('button', { name: 'Kopieren …' }).click(); await quiet(p);
  await dlg.getByRole('combobox', { name: 'Board' }).selectOption(dst); await quiet(p);
  t('anderes Board: Liste daraus, Position oben, Hinweis „1 Label … entfällt“', await until(async () => (await dlg.getByText('1 Label gibt es im Ziel-Board nicht, es entfällt.').count()) === 1)
    && (await dlg.getByRole('combobox', { name: 'Position' }).inputValue()) === 'top' && (await dlg.getByRole('option', { name: 'Unter dieser Karte' }).count()) === 0);
  await p.screenshot({ path: 'shots/copy-dialog.png' });
  await dlg.getByRole('textbox', { name: 'Titel der neuen Karte' }).fill('Im Ziel');
  await dlg.getByRole('button', { name: 'Karte kopieren' }).click();
  card = p.getByRole('dialog', { name: 'Im Ziel' });
  t('… Ziel-Board geöffnet, Kopie offen', await until(async () => (await card.count()) === 1 && new URL(p.url()).pathname === `/b/${dst}`), p.url());
  const copy = (await a.get(`/api/boards/${dst}`).then(j)).cards.find(c => c.title === 'Im Ziel');
  const d = copy && await a.get(`/api/cards/${copy.id}`).then(j);
  t('… mit dem passenden Label (eins) und der Person', d?.labelIds.length === 1 && d?.memberIds[0] === bob.id, JSON.stringify(d?.labelIds));
  await card.getByRole('button', { name: 'Schließen' }).first().click(); await quiet(p);

  // offline: Knopf gesperrt
  await p.goto(`${BASE}/b/${src}`); await quiet(p);
  card = await openCard(p, 'Vorlage');
  await ctx.setOffline(true);
  t('offline: „Kopieren …“ gesperrt', await until(() => card.getByRole('button', { name: 'Kopieren …' }).isDisabled()));
  await ctx.setOffline(false);
  await ctx.close();
}

{ // archivierte Karte: „Kopieren …“ im Band; Betrachterin ohne Knopf
  const arch = await add('Archivierte Vorlage'); await a.post(`/api/cards/${arch}/archive`);
  const { ctx, p } = await page('bob.json');
  await p.goto(`${BASE}/b/${src}?karte=${arch}`); await quiet(p);
  const card = p.getByRole('dialog', { name: 'Archivierte Vorlage' });
  t('archivierte Karte: „Kopieren …“ im Band', await until(async () => (await card.getByRole('status').getByRole('button', { name: 'Kopieren …' }).count()) === 1));
  await card.getByRole('status').getByRole('button', { name: 'Kopieren …' }).click(); await quiet(p);
  const dlg = p.getByRole('dialog', { name: 'Karte kopieren' });
  t('… Position oben (keine Stelle im Board)', (await dlg.getByRole('combobox', { name: 'Position' }).inputValue()) === 'top');
  await ctx.close();
  const v = await page('dora.json'); const dc = await openCard(v.p, 'Vorlage');
  t('Betrachterin: kein „Kopieren …“', (await dc.getByRole('button', { name: 'Kopieren …' }).count()) === 0);
  await v.ctx.close();
}

{ // Handy
  const { ctx, p } = await page('bob.json', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const card = await openCard(p, 'Vorlage');
  const btn = card.getByRole('button', { name: 'Kopieren …' }); await btn.scrollIntoViewIfNeeded();
  t('Handy: „Kopieren …“ mindestens 44 px hoch', Math.round((await btn.boundingBox()).height) >= 44);
  await btn.click(); await quiet(p);
  const dlg = p.getByRole('dialog', { name: 'Karte kopieren' }), go = dlg.getByRole('button', { name: 'Karte kopieren' }); await go.scrollIntoViewIfNeeded();
  t('… „Karte kopieren“ mindestens 44 px hoch, Kästchen-Zeilen auch', Math.round((await go.boundingBox()).height) >= 44 && Math.round((await dlg.locator('label', { hasText: 'Beschreibung' }).boundingBox()).height) >= 44);
  const v = await axe(p); t(`axe Handy: 0 Verstöße ${v}`, !v);
  await ctx.close();
}

await a.delete(`/api/boards/${src}`); await a.delete(`/api/boards/${dst}`);
await b.close();
console.log(fails ? `${fails} FEHLER` : 'alle ok'); process.exit(fails ? 1 : 0);
