// Label-Gruppen: im Dialog „Board verwalten“ anlegen, exklusiv schalten (Rückfrage mit Zahl, Bereinigung), kein Feld für den Text von „keins“, Label per Auswahlfeld in eine Gruppe;
// Board ohne Labels: Kartendialog und Filter ohne Bereich „Labels“;
// im Kartendialog alle Labels als Umschaltknöpfe (kein „keins“): exklusive Gruppe mit ○/●, sonst ✓ bei gewählten, nochmal tippen entfernt;
// Filter nach Gruppen gegliedert, innerhalb einer Gruppe „oder“, zwischen Gruppen „und“, „Ohne <Gruppe>“ bei exklusiven, „Ohne Label“ abgesetzt; Desktop und Handy; axe
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, projectOf } from './lib.mjs';
const a = await api('alice.json'), j = r => r.json();
const bid = (await (await a.post('/api/boards', { data: { name: 'Gruppen-Test', projectId: await projectOf(a) } })).json()).id;
const lid = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].id;
const card = await (await a.post(`/api/lists/${lid}/cards`, { data: { title: 'Gruppenkarte' } })).json();
const free = await (await a.post(`/api/boards/${bid}/labels`, { data: { name: 'Frei', color: '#22c55e' } })).json();
const get = () => a.get(`/api/boards/${bid}`).then(j), cardLabels = async () => (await a.get(`/api/cards/${card.id}`).then(j)).labelIds;
const named = async n => (await get()).labels.find(l => l.name === n);

const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
// Esc würde auch den Dialog schließen: das Feld bleibt offen und schließt sich leer beim Verlassen
const add = async (p, btn, ...texts) => { await p.getByRole('button', { name: btn }).click(); for (const x of texts) { await p.keyboard.type(x); await p.keyboard.press('Enter'); await p.waitForTimeout(700); } await p.getByRole('dialog').locator('h2').first().click(); await p.waitForTimeout(200); };
try {
  console.log('== Board ohne Labels: kein Bereich im Kartendialog');
  const bid0 = (await (await a.post('/api/boards', { data: { name: 'Ohne-Labels-Test', projectId: await projectOf(a) } })).json()).id;
  const lid0 = (await a.get(`/api/boards/${bid0}`).then(j)).lists[0].id;
  await a.post(`/api/lists/${lid0}/cards`, { data: { title: 'Karte ohne Labels' } });
  for (const vp of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
    const c0 = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: vp }), p0 = await c0.newPage();
    await p0.goto(`${BASE}/b/${bid0}`); await p0.waitForTimeout(1500);
    await p0.getByText('Karte ohne Labels', { exact: true }).click(); await p0.waitForTimeout(800);
    const dlg = p0.getByRole('dialog');
    t(`${vp.width} px: kein Bereich „Labels“, Mitglieder da`, await dlg.getByText(/^(Labels|Merkmale)$/).count() === 0 && await dlg.getByText(/Keine Labels/).count() === 0 && await dlg.getByText('Mitglieder', { exact: true }).count() === 1);
    await p0.keyboard.press('Escape'); await p0.waitForTimeout(300);
    await p0.getByRole('button', { name: 'Filter', exact: true }).click(); await p0.waitForTimeout(400);
    const sh = p0.getByRole('dialog', { name: 'Filter' });
    t(`${vp.width} px: Filterliste ohne Bereich Labels und ohne „Ohne Label“`, await sh.getByText('Ohne Label', { exact: true }).count() === 0 && await sh.getByRole('heading', { name: /^(Labels|Merkmale)$/ }).count() === 0 && await sh.getByText('Nicht zugeordnet').count() === 1);
    await c0.close();
  }
  // ein gespeichertes „Ohne Label“ (Adresse) wirkt nicht und erscheint nicht als Chip
  const c1 = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 1000 } }), p1 = await c1.newPage();
  await p1.goto(`${BASE}/b/${bid0}?l=none`); await p1.waitForTimeout(1500);
  t('„?l=none“ ohne Labels: wirkt nicht (Symbol ohne aktiven Filter)', await p1.getByRole('button', { name: 'Filter', exact: true }).count() === 1);
  await p1.getByRole('button', { name: 'Filter', exact: true }).click(); await p1.waitForTimeout(300);
  const row1 = p1.getByRole('dialog', { name: 'Filter' });
  t('„?l=none“ ohne Labels: kein Bereich Labels, nichts zurückzusetzen, alle Karten', await row1.getByRole('heading', { name: /^(Labels|Merkmale)$/ }).count() === 0 && await row1.getByRole('button', { name: 'Zurücksetzen' }).isDisabled() && !/ von /.test(await row1.innerText()));
  await c1.close();
  await a.delete(`/api/boards/${bid0}`);

  console.log('== Board verwalten: Gruppen');
  let ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 1000 } }), p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.waitForTimeout(600); await p.getByRole('tab', { name: 'Labels' }).click(); await p.waitForTimeout(300);
  t('ohne Gruppen: kein Abschnitt „Ohne Gruppe“', await p.getByRole('heading', { name: 'Ohne Gruppe' }).count() === 0);
  await add(p, 'Gruppe hinzufügen', 'Priorität');
  const g = (await get()).labelGroups[0]; t('Gruppe angelegt, nicht exklusiv', g?.name === 'Priorität' && !g.exclusive, JSON.stringify(g));
  t('danach Abschnitt „Ohne Gruppe“ mit dem bisherigen Label', await p.getByRole('heading', { name: 'Ohne Gruppe' }).count() === 1);
  await add(p, 'Label zu „Priorität“ hinzufügen', 'Hoch', 'Mittel', 'Niedrig');
  t('drei Labels in der Gruppe', (await get()).labels.filter(l => l.groupId === g.id).map(l => l.name).join() === 'Hoch,Mittel,Niedrig');
  const [hoch, mittel, niedrig] = await Promise.all(['Hoch', 'Mittel', 'Niedrig'].map(named));
  await a.put(`/api/cards/${card.id}/labels/${hoch.id}`); await a.put(`/api/cards/${card.id}/labels/${niedrig.id}`); await p.waitForTimeout(800);
  await p.getByRole('checkbox', { name: 'Nur ein Label je Karte' }).click(); await p.waitForTimeout(300);
  const ask = p.getByRole('alertdialog');
  t('Einschalten fragt mit der Zahl betroffener Karten', (await ask.innerText()).includes('1 Karte hat mehrere Labels aus „Priorität“'), await ask.innerText().catch(() => ''));
  await ask.getByRole('button', { name: 'Bereinigen und einschalten' }).click(); await p.waitForTimeout(900);
  t('exklusiv und bereinigt: das erste nach Reihenfolge bleibt', (await get()).labelGroups[0].exclusive && (await cardLabels()).join() === hoch.id);
  t('Hinweis unter dem Schalter', await p.getByText('Wer ein Label dieser Gruppe wählt, ersetzt das bisherige.').count() === 1);
  t('kein Feld für den Text von „keins“', await p.getByPlaceholder('keins').count() === 0 && await p.getByText(/Auswahl ohne Label|Bezeichnung für kein Label/).count() === 0);
  await a.put(`/api/cards/${card.id}/labels/${free.id}`); await p.waitForTimeout(600);
  t('Farbfleck ist nur für die Farbe', await p.getByRole('button', { name: 'Farbe von „Frei“ ändern' }).count() === 1 && await p.getByRole('combobox').count() === 0);
  const mv = p.getByRole('button', { name: 'Label „Frei“ in andere Gruppe verschieben' }); await mv.focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  const menu = p.getByRole('menu', { name: '„Frei“ verschieben nach' });
  t('Menü nennt nur die anderen Gruppen (ohne „Ohne Gruppe“, da schon ohne)', (await menu.getByRole('menuitem').allInnerTexts()).join() === 'Priorität', (await menu.getByRole('menuitem').allInnerTexts()).join());
  t('erster Eintrag hat den Fokus', await menu.getByRole('menuitem').first().evaluate(e => e === document.activeElement));
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  t('Esc schließt nur das Menü, Fokus zurück am Knopf', await menu.count() === 0 && await p.getByRole('dialog').count() === 1 && await mv.evaluate(e => e === document.activeElement));
  t('axe: Menü offen', (await (async () => { await mv.click(); await p.waitForTimeout(300); return axe(p); })()) === '', await axe(p));
  await menu.getByRole('menuitem', { name: 'Priorität' }).click(); await p.waitForTimeout(300);
  t('Verschieben in die exklusive Gruppe fragt nach', (await ask.innerText()).includes('1 Karte hat schon ein Label aus „Priorität“. Dort wird „Frei“ entfernt.'), await ask.innerText().catch(() => ''));
  await ask.getByRole('button', { name: 'Verschieben' }).click(); await p.waitForTimeout(900);
  t('Label verschoben, Karte behält „Hoch“', (await named('Frei')).groupId === g.id && (await cardLabels()).join() === hoch.id);
  await p.getByRole('button', { name: 'Label „Frei“ in andere Gruppe verschieben' }).click(); await p.waitForTimeout(300);
  t('in einer Gruppe: Menü bietet „Ohne Gruppe“', (await p.getByRole('menu').getByRole('menuitem').allInnerTexts()).join() === 'Ohne Gruppe', (await p.getByRole('menu').getByRole('menuitem').allInnerTexts()).join());
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  t('axe: Verwalten mit Gruppen', (await axe(p)) === '', await axe(p));
  await p.screenshot({ path: 'shots/labels-groups.png' });
  await a.patch(`/api/labels/${free.id}`, { data: { groupId: null } });
  await p.keyboard.press('Escape'); await p.waitForTimeout(600);

  console.log('== Kartendialog: Umschaltknöpfe');
  await p.getByText('Gruppenkarte', { exact: true }).click(); await p.waitForTimeout(800);
  const dlg = p.getByRole('dialog'), rg = dlg.getByRole('group', { name: 'Priorität (nur ein Label)' });
  const pressed = n => rg.getByRole('button', { name: n, exact: true }).getAttribute('aria-pressed');
  t('exklusive Gruppe: Umschaltknöpfe ohne „keins“, Name nennt „nur ein Label“', (await rg.getByRole('button').allInnerTexts()).join() === 'Hoch,Mittel,Niedrig' && await dlg.getByText('keins', { exact: true }).count() === 0 && await dlg.getByRole('radio').count() === 0, (await rg.getByRole('button').allInnerTexts()).join());
  t('„nur ein Label“ ist nicht sichtbar (nur für Screenreader)', await dlg.getByText('(nur ein Label)').first().evaluate(e => e.getBoundingClientRect().width <= 1 && getComputedStyle(e).position === 'absolute'));
  t('„Hoch“ ist gewählt, mit gefülltem Kreis; die anderen mit leerem', await pressed('Hoch') === 'true' && await pressed('Mittel') === 'false'
    && await rg.getByRole('button', { name: 'Hoch' }).locator('svg circle').count() === 2 && await rg.getByRole('button', { name: 'Mittel' }).locator('svg circle').count() === 1);
  await rg.getByRole('button', { name: 'Mittel' }).click(); await p.waitForTimeout(800);
  t('„Mittel“ ersetzt „Hoch“', (await cardLabels()).join() === mittel.id && await pressed('Mittel') === 'true' && await pressed('Hoch') === 'false');
  await rg.getByRole('button', { name: 'Mittel' }).click(); await p.waitForTimeout(800);
  t('erneutes Tippen auf das gewählte entfernt es', (await cardLabels()).length === 0 && await pressed('Mittel') === 'false');
  t('mit Gruppen heißt der Bereich „Merkmale“', await dlg.getByRole('heading', { name: 'Merkmale' }).count() === 1 && await dlg.getByRole('heading', { name: 'Labels', exact: true }).count() === 0);
  const fr = dlg.getByRole('group', { name: 'Weitere Labels' }).getByRole('button', { name: 'Frei' });
  t('Labels ohne Gruppe unter „Weitere Labels“, nicht gewählt ohne Zeichen', await fr.getAttribute('aria-pressed') === 'false' && await fr.locator('svg').count() === 0);
  await fr.click(); await p.waitForTimeout(800);
  t('gewählt mit Häkchen, kein Kreis', await fr.getAttribute('aria-pressed') === 'true' && await fr.locator('svg path').count() === 1 && await fr.locator('svg circle').count() === 0 && (await cardLabels()).join() === free.id);
  t('axe: Kartendialog', (await axe(p)) === '', await axe(p));
  await fr.click(); await p.waitForTimeout(800);
  t('Häkchen-Label nochmal tippen entfernt es', (await cardLabels()).length === 0);
  await p.keyboard.press('Escape'); await p.waitForTimeout(500);

  console.log('== Filter');
  await p.getByRole('button', { name: 'Filter', exact: true }).click(); await p.waitForTimeout(300);
  const fd = p.getByRole('dialog', { name: 'Filter' });
  const order = await fd.getByText(/^(Priorität|Weitere Labels|Ohne Priorität|Hoch|Frei)$/).allInnerTexts();
  t('Filter „Merkmale“ nach Gruppen gegliedert, „Ohne Priorität“ zuerst in der exklusiven Gruppe', order.join() === 'Priorität,Ohne Priorität,Hoch,Weitere Labels,Frei', order.join());
  const noLabel = fd.getByRole('checkbox', { name: 'Ohne Label', exact: true });
  t('„Ohne Label“ mit weißem gestricheltem Symbol', await noLabel.count() === 1 && await noLabel.evaluate(e => { const s = e.querySelector('span.border-dashed'); return !!s && getComputedStyle(s).backgroundColor === 'rgb(255, 255, 255)' && getComputedStyle(s).borderStyle === 'dashed'; }));
  t('„Ohne Label“ abgesetzt (Trennlinie, nicht im Block „Weitere Labels“)', await noLabel.evaluate(e => { const w = e.parentElement; return getComputedStyle(w).borderTopStyle === 'solid' && !w.textContent.includes('Weitere Labels') && w.querySelectorAll('[role=checkbox]').length === 1; }));
  t('axe: Filter', (await axe(p)) === '', await axe(p));
  // Verknüpfung: in der Gruppe „oder“, zwischen Gruppen (und den Labels ohne Gruppe) „und“, „Ohne Label“ mit „oder“
  await a.put(`/api/cards/${card.id}/labels/${hoch.id}`); await a.put(`/api/cards/${card.id}/labels/${free.id}`);
  const mk = async (title, ls) => { const c = await (await a.post(`/api/lists/${lid}/cards`, { data: { title } })).json(); for (const l of ls) await a.put(`/api/cards/${c.id}/labels/${l}`); };
  await mk('Karte Mittel', [mittel.id]); await mk('Karte nackt', []); await mk('Karte nur Frei', [free.id]);
  const T = ['Gruppenkarte', 'Karte Mittel', 'Karte nackt', 'Karte nur Frei'];
  const shown = async q => { await p.goto(`${BASE}/b/${bid}?l=${q}`); await p.waitForTimeout(1200); const r = []; for (const x of T) if (await p.getByText(x, { exact: true }).count()) r.push(x); return r.join(); };
  const ng = `none:${g.id}`;
  for (const [q, want, n] of [
    [hoch.id, 'Gruppenkarte', 'ein Label'],
    [`${hoch.id},${mittel.id}`, 'Gruppenkarte,Karte Mittel', 'zwei aus derselben Gruppe: oder'],
    [`${hoch.id},${free.id}`, 'Gruppenkarte', 'Gruppe und Label ohne Gruppe: und'],
    [ng, 'Karte nackt,Karte nur Frei', '„Ohne Priorität“'],
    [`${ng},${mittel.id}`, 'Karte Mittel,Karte nackt,Karte nur Frei', '„Ohne Priorität“ oder „Mittel“'],
    [`${ng},${free.id}`, 'Karte nur Frei', '„Ohne Priorität“ und „Frei“'],
    ['none', 'Karte nackt', '„Ohne Label“'],
    [`none,${hoch.id},${free.id}`, 'Gruppenkarte,Karte nackt', '„Ohne Label“ oder (Hoch und Frei)'],
  ]) { const got = await shown(q); t(`Filter ${n}`, got === want, got); }
  await a.patch(`/api/label-groups/${g.id}`, { data: { exclusive: false } });
  { const got = await shown(ng); t('Gruppe nicht mehr exklusiv: gespeichertes „Ohne Priorität“ wirkt nicht', got === T.join(), got); }
  await p.getByRole('button', { name: 'Filter', exact: true }).click(); await p.waitForTimeout(300);
  t('… und wird nicht mehr angeboten', await fd.getByText('Ohne Priorität').count() === 0);
  await a.patch(`/api/label-groups/${g.id}`, { data: { exclusive: true } }); await a.delete(`/api/cards/${card.id}/labels/${free.id}`);
  await ctx.close();

  console.log('== Handy');
  ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }); p = await ctx.newPage();
  await p.addInitScript(() => localStorage.setItem('pinak.fold.labels', '1'));
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  await p.getByText('Gruppenkarte', { exact: true }).click(); await p.waitForTimeout(800);
  const rgm = p.getByRole('group', { name: 'Priorität (nur ein Label)' });
  t('Handy: Gruppe sichtbar', await rgm.isVisible());
  await rgm.getByRole('button', { name: 'Niedrig' }).click(); await p.waitForTimeout(800);
  t('Handy: Wahl gespeichert', (await cardLabels()).join() === niedrig.id);
  t('axe: Kartendialog am Handy', (await axe(p)) === '', await axe(p));
  await p.screenshot({ path: 'shots/labels-card-phone.png' });
  await ctx.close();
} catch (e) { console.log('  FAIL Abbruch:', e.message.split('\n')[0]); fails++; } finally {
  await b.close(); await a.delete(`/api/boards/${bid}`);
  console.log(fails ? `\n${fails} Fehler` : '\nalles ok'); process.exit(fails ? 1 : 0);
}
