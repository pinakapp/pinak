// Projekte in der Oberfläche: Menü und Startseite nach Projekt, Projektname in der Kopfzeile, Projekt anlegen und verwalten (Einstellungen, Boards, Leitung, Mitglieder),
// Personen im Board nur durch die Projektleitung, Administration mit Rettung verwaister Projekte, leere Zustände; Desktop und Handy, mit axe
import { AxeBuilder } from '@axe-core/playwright';
import { launch, login, BASE, api, track, quiet } from './lib.mjs';
const a = await api('alice.json'), bo = await api('bob.json');
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, desk = { viewport: { width: 1440, height: 900 } };
const axe = async (p, name) => { const r = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze(); t(`${name}: axe 0 Verstöße`, r.violations.length === 0, r.violations.map(v => `${v.id}×${v.nodes.length}`).join(', ')); };
const prod = (await (await a.get('/api/projects')).json()).find(p => p.name === 'Produkt'); const board = (await (await a.get('/api/boards')).json()).find(x => x.name === 'Produkt-Launch Q4');
// Personen: dora = nur im Board (keine Gruppe), erik = Administrator, lena = Projektleiterin ohne Projekt, fiona = außerhalb jedes Projekts
for (const [u, g] of [['dora', []], ['erik', ['pinak-admins']], ['lena', ['pinak-projektleiter']], ['fiona', []]]) { const x = await login(b, u, {}, g); await x.ctx.storageState({ path: `${u}.json` }); await x.ctx.close(); }
const id = async (c) => (await (await c.get('/api/me')).json()).id;
const doraId = await id(await api('dora.json')), bobId = await id(bo), fionaId = await id(await api('fiona.json'));
const made = { boards: [], projects: [] };
const mkPage = async (state, dev) => { const ctx = await b.newContext({ storageState: state, locale: 'de-AT', reducedMotion: 'reduce', ...dev }); const p = await ctx.newPage(); track(p); await p.goto(BASE); await quiet(p); return { ctx, p }; };
const openMenu = async p => { await p.getByRole('button', { name: 'Hauptmenü' }).click(); await quiet(p); return p.getByRole('dialog', { name: 'Hauptmenü' }); };
const openProject = async (p, name) => { const m = await openMenu(p); await m.getByRole('button', { name: `Projekt „${name}“ verwalten` }).click(); await quiet(p); return p.getByRole('dialog', { name: 'Projekt verwalten' }); };
const detail = async (pid) => (await a.get(`/api/projects/${pid}`)).json();
try {
  // Ausgangslage: alice leitet „Produkt“ und „Marketing“, bob ist in Boards beider Projekte, dora nur im Board „Produkt-Launch Q4“ (Betrachterin)
  const mk = (await (await a.post('/api/projects', { data: { name: 'Marketing' } })).json()); made.projects.push(mk.id);
  const kb = await (await a.post('/api/boards', { data: { name: 'Kampagne', projectId: mk.id } })).json(); made.boards.push(kb.id);
  await a.post(`/api/boards/${kb.id}/members`, { data: { userId: bobId, role: 'editor' } });
  await a.post(`/api/boards/${board.id}/members`, { data: { userId: doraId, role: 'viewer' } });

  for (const [name, dev] of [['Desktop', desk], ['Handy', phone]]) {
    console.log(`== Menü und Startseite (${name})`);
    let { ctx, p } = await mkPage('alice.json', dev); const m = await openMenu(p);
    t(`${name} Leiterin: Menü zeigt Überschriften „Produkt“ und „Marketing“`, (await m.getByRole('heading', { name: 'Produkt', exact: true }).count()) === 1 && (await m.getByRole('heading', { name: 'Marketing', exact: true }).count()) === 1);
    const hp = await m.getByRole('heading', { name: 'Produkt', exact: true }).boundingBox(), hm = await m.getByRole('heading', { name: 'Marketing', exact: true }).boundingBox(), bl = await m.getByRole('button', { name: /Produkt-Launch Q4/ }).boundingBox(), kp = await m.getByRole('button', { name: /Kampagne/ }).boundingBox();
    t(`${name}: Boards stehen unter ihrem Projekt (Projekte alphabetisch: Marketing, Produkt)`, hm.y < kp.y && kp.y < hp.y && hp.y < bl.y);
    const mb = await m.getByRole('button', { name: 'Projekt „Produkt“ verwalten' }).boundingBox(); t(`${name}: „Projekt verwalten“-Knopf ≥ 44 px (Handy) bzw. ≥ 36 px`, name === 'Handy' ? mb.height >= 44 && mb.width >= 44 : mb.height >= 36);
    t(`${name}: Menü ohne Feld „Neues Board“, ohne Projektauswahl und ohne Feld „Neues Projekt“, dafür Knopf „Projekte“`, (await m.getByRole('combobox', { name: 'Projekt für das neue Board' }).count()) === 0 && (await m.getByPlaceholder('+ Neues Board').count()) === 0 && (await m.getByPlaceholder('+ Neues Projekt').count()) === 0 && (await m.getByRole('button', { name: 'Projekte' }).count()) === 1);
    await axe(p, `${name} Menü mit Projekten`);
    if (name === 'Desktop') await p.screenshot({ path: 'shots/projekte-menue-Desktop.png' });
    await p.keyboard.press('Escape'); await quiet(p);
    await ctx.close();

    ({ ctx, p } = await mkPage('alice.json', dev)); await p.goto(`${BASE}/b/${board.id}`); await quiet(p);
    t(`${name}: Kopfzeile zeigt „Produkt“ über dem Boardnamen`, (await p.locator('header span', { hasText: /^Produkt$/ }).count()) === 1);
    t(`${name}: Projektleitung sieht das Schloss`, (await p.getByRole('button', { name: 'Listen sperren' }).count()) === 1);
    await p.screenshot({ path: `shots/projekte-kopf-${name}.png` });
    await ctx.close();

    ({ ctx, p } = await mkPage('dora.json', dev)); const dm = await openMenu(p);
    t(`${name} Person in einem Projekt: Menü ohne Projektüberschriften (wie vorher)`, (await dm.getByRole('heading', { level: 3 }).count()) === 0 && (await dm.getByRole('button', { name: /Produkt-Launch Q4/ }).count()) === 1);
    t(`${name}: … ohne „Neues Board“, „Board hinzufügen“ und „Neues Projekt“`, (await dm.getByPlaceholder('+ Neues Board').count()) === 0 && (await dm.getByRole('button', { name: /Board im Projekt/ }).count()) === 0 && (await dm.getByPlaceholder('+ Neues Projekt').count()) === 0);
    await axe(p, `${name} Menü einer Person ohne Leitung`);
    await dm.getByRole('button', { name: /Produkt-Launch Q4/ }).click(); await quiet(p);
    t(`${name}: ohne Leitung kein Schloss, keine Spalte „Liste hinzufügen“, Boardname nicht änderbar`, (await p.getByRole('button', { name: 'Listen sperren' }).count()) === 0 && (await p.getByRole('button', { name: 'Liste hinzufügen' }).count()) === 0 && (await p.getByRole('button', { name: 'Liste verschieben' }).count()) === 0);
    await ctx.close();

    ({ ctx, p } = await mkPage('lena.json', dev));
    t(`${name} Projektleiterin ohne Projekt: Startseite erklärt es und bietet „Neues Projekt“`, (await p.getByText('Noch kein Projekt. Im ersten Projekt').count()) === 1 && (await p.getByPlaceholder('+ Neues Projekt').count()) === 1);
    await axe(p, `${name} Startseite ohne Projekt (Leitung)`); await ctx.close();
    ({ ctx, p } = await mkPage('fiona.json', dev));
    t(`${name} Person ohne Board: Startseite erklärt, dass die Projektleitung sie aufnehmen muss`, (await p.getByText('Noch in keinem Board.').count()) === 1 && (await p.getByPlaceholder('+ Neues Projekt').count()) === 0);
    await ctx.close();
  }

  console.log('== Startseite mit mehreren Projekten');
  { const { ctx, p } = await mkPage('alice.json', desk); await p.evaluate(() => localStorage.clear());
    const secs = await p.locator('main section').allInnerTexts();
    t('Startseite: ein Abschnitt je Projekt mit Kacheln', (await p.getByRole('heading', { name: 'Marketing', exact: true }).count()) === 1 || secs.length >= 2, secs.length + ' Abschnitte');
    await axe(p, 'Startseite mit Projekten'); await p.screenshot({ path: 'shots/projekte-start-Desktop.png' }); await ctx.close(); }

  console.log('== Board in einem Projekt anlegen (Knopf am Projekt im Menü, Reiter Boards)');
  { const { ctx, p } = await mkPage('alice.json', desk); const dlg = await openProject(p, 'Marketing');
    t('„Projekt verwalten“ öffnet mit dem Reiter „Einstellungen“; Reiter Einstellungen, Boards, Leitung, Mitglieder, Anbindungen (Dev-Stack mit API_V1)', (await dlg.getByRole('tab').allInnerTexts()).join() === 'Einstellungen,Boards,Leitung,Mitglieder,Anbindungen' && await dlg.getByRole('tab', { name: 'Einstellungen' }).getAttribute('aria-selected') === 'true');
    await dlg.getByRole('tab', { name: 'Boards' }).click(); await quiet(p);
    await dlg.getByRole('button', { name: 'Board hinzufügen' }).click(); await dlg.getByPlaceholder('Name des Boards').fill('Social Media'); await p.keyboard.press('Enter'); await quiet(p);
    const nb = (await (await a.get('/api/boards')).json()).find(x => x.name === 'Social Media'); if (nb) made.boards.push(nb.id);
    t('Neues Board liegt im Projekt „Marketing“ und ist geöffnet', nb?.projectId === mk.id && (await p.locator('header h1').innerText()).includes('Social Media'), JSON.stringify(nb));
    t('… mit der Projektleiterin als einziger Person (ohne Eintrag im Board)', JSON.stringify((await (await a.get(`/api/boards/${nb.id}`)).json()).members.map(x => x.role)) === '["lead"]');
    await ctx.close(); }

  console.log('== Projekt anlegen, Leitung ernennen und entziehen, Einstellungen');
  let np;
  { const { ctx, p } = await mkPage('alice.json', desk); const m = await openMenu(p);
    await m.getByRole('button', { name: 'Projekte' }).click(); await quiet(p);
    const pj = p.getByRole('dialog', { name: 'Projekte' }), ptxt = await pj.innerText();
    t('Projektleiterin: Dialog „Projekte“ nennt ihre Projekte, das Feld „Neues Projekt“ und den Einleitungssatz für Leitungen', ptxt.includes('Produkt') && ptxt.includes('Marketing') && ptxt.includes('Die Projekte, die ich leite.') && await pj.getByPlaceholder('+ Neues Projekt').count() === 1, ptxt.slice(0, 200));
    t('Übersicht nennt je Projekt, ob die Zeiterfassung an ist („Produkt“: an)', /Produkt\n[^\n]*· Zeiterfassung an/.test(ptxt), ptxt);
    t('Übersicht nennt je Projekt den Speicher mit Kontingent und Balken', /Produkt\n[^]*?Speicher: \d[\d,]* (MB|GB) von 5 GB belegt · [^\n]*frei/.test(ptxt) && await pj.getByRole('meter', { name: 'Speicher von Produkt' }).count() === 1, ptxt);
    await axe(p, 'Projekte (Leitung)');
    await pj.getByPlaceholder('+ Neues Projekt').fill('Vertrieb'); await p.keyboard.press('Enter'); await quiet(p);
    const dlg = p.getByRole('dialog', { name: 'Projekt verwalten' });
    t('Nach „Neues Projekt“ öffnet sich „Projekt verwalten“ mit dem Namen', await dlg.isVisible() && (await dlg.getByText('Vertrieb', { exact: true }).count()) >= 1);
    np = (await (await a.get('/api/projects')).json()).find(x => x.name === 'Vertrieb'); made.projects.push(np.id);
    t('Die Ersteller-Person leitet das Projekt', np.lead === true && np.memberCount === 1 && np.orphaned === false);
    t('… neues Projekt: Zeiterfassung aus (auch in der Projektliste)', np.timeTracking === false);
    await dlg.getByRole('tab', { name: 'Leitung' }).click(); await quiet(p);
    const box = dlg.getByRole('combobox', { name: 'Name oder E-Mail suchen' }); await box.fill('Bob'); await quiet(p);
    t('Vorschläge für die Leitung zeigen Personen aus der Gruppe', (await dlg.getByRole('option', { name: /Bob/ }).count()) === 1);
    await p.keyboard.press('Enter'); await dlg.getByRole('button', { name: 'Ernennen' }).click(); await quiet(p);
    t('Bob leitet jetzt mit (Liste und Schnittstelle)', (await dlg.getByText('Bob', { exact: true }).count()) === 1 && (await detail(np.id)).leads.some(x => x.userId === bobId && x.active));
    await axe(p, 'Projekt verwalten, Leitung'); await p.screenshot({ path: 'shots/projekte-dialog-Desktop.png' });
    await dlg.getByRole('button', { name: 'Bob die Leitung entziehen' }).click(); await p.getByRole('alertdialog').getByRole('button', { name: 'Entziehen' }).click(); await quiet(p);
    t('Leitung entziehen', !(await detail(np.id)).leads.some(x => x.userId === bobId));
    t('Die letzte Leitung kann sich nicht entfernen (Knopf gesperrt)', await dlg.getByRole('button', { name: 'Leitung abgeben' }).isDisabled());
    await dlg.getByRole('tab', { name: 'Einstellungen' }).click(); await quiet(p);
    t('Einstellungen ohne „Mitglieder dürfen Boards anlegen“', (await dlg.getByRole('switch').count()) === 0);
    await dlg.getByRole('textbox', { name: 'Projektname' }).fill('Vertrieb DACH'); await p.keyboard.press('Enter'); await quiet(p);
    t('Umbenennen wird gespeichert', (await detail(np.id)).name === 'Vertrieb DACH');
    await axe(p, 'Projekt verwalten, Einstellungen');
    await dlg.getByRole('tab', { name: 'Boards' }).click(); await quiet(p);
    await dlg.getByRole('button', { name: 'Board hinzufügen' }).click(); await dlg.getByPlaceholder('Name des Boards').fill('Leads 2026'); await p.keyboard.press('Enter'); await quiet(p);
    const lb = (await (await a.get('/api/boards')).json()).find(x => x.name === 'Leads 2026'); if (lb) made.boards.push(lb.id);
    t('Board über „Projekt verwalten“ im Projekt angelegt (Dialog schließt, Board öffnet)', lb?.projectId === np.id && (await p.getByRole('dialog', { name: 'Projekt verwalten' }).count()) === 0, JSON.stringify(lb));
    await ctx.close(); }
  { const { ctx, p } = await mkPage('alice.json', desk); const dlg = await openProject(p, 'Vertrieb DACH'); await dlg.getByRole('tab', { name: 'Einstellungen' }).click();
    t('Löschen ist gesperrt, solange das Projekt Boards hat', await dlg.getByRole('button', { name: 'Projekt löschen …' }).isDisabled() && (await dlg.getByText(/noch 1 Board/).count()) === 1);
    await ctx.close(); }
  await a.delete(`/api/boards/${made.boards.pop()}`);
  { const { ctx, p } = await mkPage('alice.json', desk); const dlg = await openProject(p, 'Vertrieb DACH'); await dlg.getByRole('tab', { name: 'Einstellungen' }).click();
    await dlg.getByRole('button', { name: 'Projekt löschen …' }).click(); await p.getByRole('alertdialog').getByRole('button', { name: 'Löschen' }).click(); await quiet(p);
    t('Leeres Projekt lässt sich löschen', !(await (await a.get('/api/projects')).json()).some(x => x.id === np.id)); made.projects = made.projects.filter(x => x !== np.id); await ctx.close(); }

  console.log('== Personen im Projekt: wer in welchem Board ist, aus dem Projekt nehmen');
  { const { ctx, p } = await mkPage('alice.json', desk); const dlg = await openProject(p, 'Produkt');
    await dlg.getByRole('tab', { name: 'Mitglieder' }).click(); await quiet(p);
    const txt = await dlg.innerText();
    t('Reiter Mitglieder nennt Dora mit Board und Rolle', /Dora[\s\S]*Produkt-Launch Q4 \(Betrachter\)/.test(txt), txt.slice(0, 300));
    await axe(p, 'Projekt verwalten, Mitglieder');
    await dlg.getByRole('button', { name: 'Dora aus dem Projekt nehmen' }).click(); await quiet(p);
    const ask = await p.getByRole('alertdialog').innerText();
    t('Die Rückfrage nennt das Board, aus dem Dora entfernt wird', ask.includes('Dora') && ask.includes('Produkt-Launch Q4') && ask.includes('Karten und Zeiten bleiben'), ask.slice(0, 200));
    await p.getByRole('alertdialog').getByRole('button', { name: 'Abbrechen' }).click(); await quiet(p);
    t('Abbrechen lässt alles unverändert', (await detail(prod.id)).people.some(x => x.userId === doraId));
    await dlg.getByRole('button', { name: 'Dora aus dem Projekt nehmen' }).click(); await p.getByRole('alertdialog').getByRole('button', { name: 'Aus dem Projekt nehmen' }).click(); await quiet(p);
    t('Bestätigen nimmt Dora aus Projekt und Board', !(await detail(prod.id)).people.some(x => x.userId === doraId) && !(await (await a.get(`/api/boards/${board.id}`)).json()).members.some(x => x.userId === doraId));
    await ctx.close(); }
  await a.post(`/api/boards/${board.id}/members`, { data: { userId: doraId, role: 'viewer' } });

  console.log('== Personen im Board: nur die Projektleitung nimmt auf');
  for (const [name, dev] of [['Desktop', desk], ['Handy', phone]]) {
    const { ctx, p } = await mkPage('bob.json', dev); await p.goto(`${BASE}/b/${board.id}`); await quiet(p);
    await p.getByRole('button', { name: /^Mitglieder \(/ }).click(); await quiet(p);
    const dlg = p.getByRole('dialog', { name: 'Mitglieder' }), txt = await dlg.innerText();
    t(`${name} Bearbeiter: kein Aufnehmen, keine Rollenwahl, Hinweis auf die Projektleitung`, (await dlg.getByRole('combobox').count()) === 0 && txt.includes('Personen aufnehmen und Rollen ändern kann die Projektleitung.'), txt.slice(0, 200));
    t(`${name}: Alice steht als „Projektleitung“ in der Liste, ohne Entfernen-Knopf`, /Alice[\s\S]*Projektleitung/.test(txt) && (await dlg.getByRole('button', { name: 'Entfernen' }).count()) === 0 && (await dlg.getByRole('button', { name: 'Verlassen' }).count()) === 1);
    t(`${name}: keine Sammelaufnahme mehr`, (await dlg.getByRole('button', { name: /Alle Projektmitglieder/ }).count()) === 0);
    await axe(p, `${name} Mitglieder-Dialog (Bearbeiter)`); await ctx.close();
  }
  { const { ctx, p } = await mkPage('alice.json', desk); await p.goto(`${BASE}/b/${board.id}`); await quiet(p);
    await p.getByRole('button', { name: /^Mitglieder \(/ }).click(); await quiet(p);
    const dlg = p.getByRole('dialog', { name: 'Mitglieder' }); await dlg.getByRole('combobox', { name: 'Name oder E-Mail suchen' }).fill('Fiona'); await quiet(p);
    t('Leiterin: Fiona wird vorgeschlagen und als „noch in keinem Board des Projekts“ gekennzeichnet', (await dlg.getByRole('option', { name: /Fiona.*noch in keinem Board des Projekts/ }).count()) === 1);
    await p.keyboard.press('Enter'); await dlg.getByRole('button', { name: 'Hinzufügen', exact: true }).click(); await quiet(p);
    t('Fiona ist im Board und gehört damit zum Projekt', (await (await a.get(`/api/boards/${board.id}`)).json()).members.some(x => x.userId === fionaId) && (await detail(prod.id)).people.some(x => x.userId === fionaId));
    t('Die Rollenwahl bietet nur Bearbeiter und Betrachter', JSON.stringify(await dlg.getByRole('combobox', { name: 'Rolle von Fiona' }).locator('option').allInnerTexts()) === '["Bearbeiter","Betrachter"]');
    await axe(p, 'Mitglieder-Dialog (Projektleitung)'); await ctx.close(); }
  await a.delete(`/api/boards/${board.id}/members/${fionaId}`);

  console.log('== Administration');
  for (const [name, dev] of [['Desktop', desk], ['Handy', phone]]) {
    const { ctx, p } = await mkPage('erik.json', dev); const m = await openMenu(p);
    t(`${name} Administrator: „Projekte“ im Menü, kein „Verwaltung“ mehr`, (await m.getByRole('button', { name: 'Projekte' }).count()) === 1 && (await m.getByRole('button', { name: 'Verwaltung' }).count()) === 0);
    await m.getByRole('button', { name: 'Projekte' }).click(); await quiet(p);
    const dlg = p.getByRole('dialog', { name: 'Projekte' }), txt = await dlg.innerText();
    t(`${name}: Administrator ohne Projektleiter-Gruppe sieht kein Feld „Neues Projekt“`, await dlg.getByPlaceholder('+ Neues Projekt').count() === 0);
    t(`${name}: alle Projekte mit Leitung, Personen und Boards`, txt.includes('Produkt') && txt.includes('Marketing') && /Leitung: .*Alice/.test(txt) && /\d+ Personen? · \d+ Boards?/.test(txt), txt.slice(0, 200));
    t(`${name}: Einleitungssatz nennt die Übersicht und die Rettung verwaister Projekte`, txt.includes('Übersicht aller Projekte mit Leitung, Personen und Boards.') && txt.includes('keine wirksame Leitung'), txt.slice(0, 300));
    await axe(p, `${name} Projekte (Administrator)`);
    if (name === 'Desktop') await p.screenshot({ path: 'shots/projekte-verwaltung-Desktop.png' });
    await dlg.getByRole('button', { name: 'Projekt Produkt ansehen' }).click(); await quiet(p);
    const pd = p.getByRole('dialog', { name: 'Projekt verwalten' });
    t(`${name}: Administrator sieht die Reiter Boards, Leitung, Mitglieder (ohne Einstellungen), Boards gewählt`, (await pd.getByRole('tab').allInnerTexts()).join() === 'Boards,Leitung,Mitglieder' && await pd.getByRole('tab', { name: 'Boards' }).getAttribute('aria-selected') === 'true');
    t(`${name}: … die Boardnamen, kann sie aber nicht öffnen und keine anlegen`, (await pd.getByText('Produkt-Launch Q4').count()) === 1 && (await pd.getByRole('button', { name: /Produkt-Launch Q4/ }).count()) === 0 && (await pd.getByRole('button', { name: 'Board hinzufügen' }).count()) === 0);
    await pd.getByRole('tab', { name: 'Leitung' }).click(); await quiet(p);
    t(`${name}: Projekt mit wirksamer Leitung: Administrator ernennt nicht (kein Feld, kein Entziehen)`, (await pd.getByRole('combobox').count()) === 0 && (await pd.getByRole('button', { name: /Leitung entziehen/ }).count()) === 0);
    await ctx.close();
  }
  console.log('== Verwaistes Projekt retten (keine wirksame Leitung)');
  { const ln = await api('lena.json'); const op = await (await ln.post('/api/projects', { data: { name: 'Verwaist' } })).json(); made.projects.push(op.id);
    const x = await login(b, 'lena', {}, []); await x.ctx.close(); // lena verliert die Gruppe: ihre Leitung ruht, das Projekt ist verwaist
    const { ctx, p } = await mkPage('erik.json', desk); const m = await openMenu(p);
    await m.getByRole('button', { name: 'Projekte' }).click(); await quiet(p);
    const dlg = p.getByRole('dialog', { name: 'Projekte' });
    t('Übersicht kennzeichnet das verwaiste Projekt', /Verwaist[\s\S]*Keine wirksame Leitung/.test(await dlg.innerText()));
    await dlg.getByRole('button', { name: 'Leitung für Projekt Verwaist ernennen' }).click(); await quiet(p);
    const pd = p.getByRole('dialog', { name: 'Projekt verwalten' });
    t('Der Dialog öffnet im Reiter Leitung mit Hinweis und ruhender Leitung', await pd.getByRole('tab', { name: 'Leitung' }).getAttribute('aria-selected') === 'true' && (await pd.getByRole('status').filter({ hasText: 'keine wirksame Leitung' }).count()) === 1 && (await pd.getByText('Leitung ruht').count()) === 1);
    await axe(p, 'Verwaistes Projekt (Administrator)'); await p.screenshot({ path: 'shots/projekte-verwaist-Desktop.png' });
    await pd.getByRole('combobox', { name: 'Name oder E-Mail suchen' }).fill('Alice'); await quiet(p); await p.keyboard.press('Enter');
    await pd.getByRole('button', { name: 'Ernennen' }).click(); await quiet(p);
    const d = await detail(op.id);
    t('Administrator ernennt Alice: Projekt hat wieder eine wirksame Leitung', d.orphaned === false && d.leads.some(l => l.name === 'Alice' && l.active));
    t('… danach kein Ernennen mehr für den Administrator', (await pd.getByRole('combobox').count()) === 0);
    await ctx.close();
    await a.delete(`/api/projects/${op.id}/leads/${await id(ln)}`); }
  { const { ctx, p } = await mkPage('dora.json', desk); t('Eine Person ohne Leitung sieht weder „Projekte“ noch „Verwaltung“', (await (await openMenu(p)).getByRole('button', { name: /^(Projekte|Verwaltung)$/ }).count()) === 0); await ctx.close(); }
} finally {
  for (const x of made.boards) await a.delete(`/api/boards/${x}`).catch(() => {});
  for (const x of made.projects) await a.delete(`/api/projects/${x}`).catch(() => {});
  await b.close();
}
console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalles ok'); process.exit(fails ? 1 : 0);
