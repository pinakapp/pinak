// Verlauf je Karte: Abschnitt am Ende der Karte mit Reitern „Kommentare | Verlauf“ (Start immer Kommentare, Pfeiltasten), Einträge für Änderungen
// anderer Personen und über einen API-Schlüssel, Zusammenfassung aufklappen, Betrachter liest, live im zweiten Browser, offline Hinweis, Desktop/Handy, axe hell/dunkel
import { AxeBuilder } from '@axe-core/playwright';
import { request } from 'playwright';
import { launch, BASE, api, projectOf, quiet, track, until } from './lib.mjs';
const a = await api('alice.json'), bo = await api('bob.json'), j = r => r.json();
const bob = await bo.get('/api/me').then(j);
const pid = await projectOf(a);
const bid = (await a.post('/api/boards', { data: { name: 'Verlauf-Test', projectId: pid } }).then(j)).id;
await a.post(`/api/boards/${bid}/members`, { data: { userId: bob.id, role: 'editor' } });
const [todo, doing] = (await a.get(`/api/boards/${bid}`).then(j)).lists.map(l => l.id);
const lab = await a.post(`/api/boards/${bid}/labels`, { data: { name: 'Design', color: '#a855f7' } }).then(j);
const cid = (await a.post(`/api/lists/${todo}/cards`, { data: { title: 'Prospekt' } }).then(j)).id;
// Bob ändert mehreres kurz hintereinander (wird zusammengefasst), dann verschiebt er (eigener Eintrag)
await bo.patch(`/api/cards/${cid}`, { data: { title: 'Prospekt drucken' } });
await bo.patch(`/api/cards/${cid}`, { data: { description: '<p>Auflage 500</p>' } });
await bo.put(`/api/cards/${cid}/labels/${lab.id}`);
// Schlüssel der Projektleitung setzt die Fälligkeit
const key = (await a.post('/api/keys', { data: { name: 'Assistent', projectId: pid, days: 1 } }).then(j)).key;
const ka = await request.newContext({ baseURL: BASE, extraHTTPHeaders: { authorization: `Bearer ${key}` } });
const kr = await ka.patch(`/api/cards/${cid}`, { data: { due: '2026-12-01T11:00:00Z' } });
// Checkliste mit einem Punkt (Regressionstest: Abhaken nach geöffnetem Verlauf)
await a.post(`/api/cards/${cid}/checklists`, { data: { title: 'Aufgaben' } });
const kid = (await a.get(`/api/cards/${cid}`).then(j)).checklists[0].id;
await a.post(`/api/checklists/${kid}/items`, { data: { text: 'Druckerei anrufen' } });
const itemDone = async () => (await a.get(`/api/cards/${cid}`).then(j)).checklists[0].items[0].done;
const hist = async () => (await a.get(`/api/cards/${cid}/history`).then(j)).events;

const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length} ${v.nodes.map(n => n.html.slice(0, 120)).join(' | ')}`).join(', ');
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
t('Schlüssel durfte ändern (Voraussetzung)', kr.status() === 204, kr.status());
t('Server: Einträge in der richtigen Art', (await hist()).map(e => e.kind).sort().join() === 'checklist,created,desc,due,label,title', (await hist()).map(e => e.kind).join());
const page = async (state, opts = {}) => { const ctx = await b.newContext({ storageState: state, locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1280, height: 1100 }, ...opts }); const p = await ctx.newPage(); track(p); await p.goto(`${BASE}/b/${bid}`); await quiet(p); return { ctx, p }; };
const open = async (p, title) => { await p.getByText(title, { exact: true }).first().click(); await quiet(p); return p.getByRole('dialog', { name: title }); };

{ // Projektleitung am Desktop, Bob im zweiten Browser
  const { ctx, p } = await page('alice.json');
  const dlg = await open(p, 'Prospekt drucken');
  const tabs = dlg.getByRole('tablist', { name: 'Kommentare und Verlauf' });
  const tc = tabs.getByRole('tab', { name: /^Kommentare/ }), th = tabs.getByRole('tab', { name: 'Verlauf' });
  t('Reiter Kommentare | Verlauf, Kommentare gewählt', (await tc.getAttribute('aria-selected')) === 'true' && (await th.getAttribute('aria-selected')) === 'false' && (await dlg.getByRole('textbox', { name: 'Kommentar schreiben' }).count()) === 1);
  t('Abschnitt nach den Spalten, vor „Karte löschen“, über die ganze Breite', await dlg.evaluate(d => {
    const s = d.querySelector('section[aria-label="Kommentare und Verlauf"]'), grid = d.querySelector('[class*="grid-cols-[minmax"]'), del = [...d.querySelectorAll('button')].find(x => x.textContent === 'Karte löschen');
    return !!s && !!grid && !!(grid.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING) && !!(s.compareDocumentPosition(del) & Node.DOCUMENT_POSITION_FOLLOWING) && s.getBoundingClientRect().width >= grid.getBoundingClientRect().width - 2;
  }));
  await tc.focus(); await p.keyboard.press('ArrowRight'); await quiet(p);
  t('Pfeil rechts wählt „Verlauf“ und fokussiert ihn', (await th.getAttribute('aria-selected')) === 'true' && await th.evaluate(e => e === document.activeElement));
  const panel = dlg.getByRole('tabpanel');
  await until(async () => (await panel.locator('ol > li').count()) >= 3);
  const txt = await panel.innerText();
  t('Verlauf: kein Kommentarfeld, Einträge nach Tag', (await panel.getByRole('textbox').count()) === 0 && (await panel.getByRole('heading', { name: 'Heute', level: 4 }).count()) === 1, txt);
  t('… Fälligkeit über den Schlüssel „Assistent“', /Alice hat die Fälligkeit gesetzt: .*1\. Dez/.test(txt) && txt.includes('über den API-Schlüssel „Assistent“'), txt);
  t('… Bobs drei Änderungen als eine Zeile', /Bob hat 3 Änderungen gemacht/.test(txt), txt);
  const grp = panel.getByRole('button', { name: /Bob hat 3 Änderungen gemacht/ });
  t('… zugeklappt', (await grp.getAttribute('aria-expanded')) === 'false' && !txt.includes('Beschreibung geändert'));
  await grp.click(); await quiet(p);
  const t2 = await panel.innerText();
  t('… aufgeklappt: Titel alt → neu, Beschreibung ohne Inhalt, Label', /Titel:\s*vorher\s*Prospekt\s*→\s*jetzt\s*„Prospekt drucken“/.test(t2) && t2.includes('Beschreibung geändert') && !t2.includes('Auflage 500') && /Label\s*Design\s*hinzugefügt/.test(t2), t2);
  t('… angelegt in „Zu erledigen“', t2.includes('Alice hat die Karte in „Zu erledigen“ angelegt'), t2);
  t('… Hinweis zur Aufbewahrung', t2.includes('Der Verlauf reicht 180 Tage zurück.'));
  let v = await axe(p); t(`axe Verlauf hell: 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/verlauf-desktop.png' });

  // live: Bob verschiebt die Karte
  await bo.patch(`/api/cards/${cid}`, { data: { listId: doing, pos: 1 } });
  // Abhaken eines Punkts, nachdem der Verlauf geladen war, brach mit „r.checklists is undefined“ ab (der Verlauf liegt unter ['card', id, 'history'])
  const errs = []; p.on('pageerror', e => errs.push(e.message));
  const box = dlg.getByRole('checkbox', { name: 'Druckerei anrufen' });
  await box.click(); await quiet(p); await box.click(); await quiet(p);
  const msgs = (await p.getByRole('status').allInnerTexts()).join(' ');
  t('Punkt abhaken und wieder abwählen nach geöffnetem Verlauf: keine Fehlermeldung', !/undefined|TypeError|can't access/i.test(msgs) && !errs.length && (await itemDone()) === false && !(await box.isChecked()), msgs + errs.join());
  t('… der Verlauf bleibt lesbar', (await panel.locator('ol > li').count()) >= 3);
  t('zweite Person verschiebt: Eintrag erscheint live', await until(async () => (await panel.innerText()).includes('Bob hat die Karte von „Zu erledigen“ nach „In Arbeit“ verschoben')), await panel.innerText());
  await ctx.close();

  // nächste Karte: wieder mit Kommentaren
  const c2 = (await a.post(`/api/lists/${todo}/cards`, { data: { title: 'Zweite' } }).then(j)).id;
  const { ctx: c3, p: p3 } = await page('alice.json');
  const d2 = await open(p3, 'Zweite');
  t('neue Karte startet wieder mit Kommentaren', (await d2.getByRole('tab', { name: /^Kommentare/ }).getAttribute('aria-selected')) === 'true');
  await d2.getByRole('tab', { name: 'Verlauf' }).click(); await quiet(p3);
  t('… Verlauf einer neuen Karte: nur „angelegt“', (await d2.getByRole('tabpanel').locator('ol > li').count()) === 1, await d2.getByRole('tabpanel').innerText());
  // offline: schon geladener Verlauf bleibt, Hinweis
  await c3.setOffline(true); await p3.evaluate(() => dispatchEvent(new Event('offline'))); await p3.waitForTimeout(300);
  t('offline: Stand vom letzten Laden mit Hinweis', (await d2.getByText('Offline: Stand vom letzten Laden.').count()) === 1);
  await c3.close();
  await a.delete(`/api/cards/${c2}`);
}

{ // Betrachter, dunkel
  await a.patch(`/api/boards/${bid}/members/${bob.id}`, { data: { role: 'viewer' } });
  const { ctx, p } = await page('bob.json', { colorScheme: 'dark' });
  const dlg = await open(p, 'Prospekt drucken');
  await dlg.getByRole('tab', { name: 'Verlauf' }).click(); await quiet(p);
  t('Betrachter liest den Verlauf', (await dlg.getByRole('tabpanel').locator('ol > li').count()) >= 3);
  const v = await axe(p); t(`axe Verlauf dunkel: 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/verlauf-dunkel.png' });
  await ctx.close();
  await a.patch(`/api/boards/${bid}/members/${bob.id}`, { data: { role: 'editor' } });
}

{ // Handy
  const { ctx, p } = await page('alice.json', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const dlg = await open(p, 'Prospekt drucken');
  const th = dlg.getByRole('tab', { name: 'Verlauf' }), tc = dlg.getByRole('tab', { name: /^Kommentare/ });
  const [bh, bc] = [await th.boundingBox(), await tc.boundingBox()];
  t('Handy: Reiter je halbe Breite, mindestens 44 px', bh.height >= 44 && Math.abs(bh.width - bc.width) < 2 && bh.width > 150, JSON.stringify([bh, bc]));
  t('… kein einklappbarer Bereich „Kommentare“ mehr', (await dlg.getByRole('button', { name: /^Kommentare/ }).count()) === 0);
  await th.click(); await quiet(p); await th.scrollIntoViewIfNeeded();
  const g = dlg.getByRole('button', { name: /Bob hat 3 Änderungen gemacht/ }), gb = await g.boundingBox();
  t('… Zusammenfassung als Knopf mit 44 px', gb.height >= 44, JSON.stringify(gb));
  const v = await axe(p); t(`axe Handy: 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/verlauf-handy.png' });
  await ctx.close();
}

for (const k of (await a.get('/api/keys').then(j)).keys) if (k.name === 'Assistent' && k.status === 'active') await a.delete(`/api/keys/${k.id}`);
await a.delete(`/api/boards/${bid}`);
await b.close();
console.log(fails ? `\n${fails} FEHLER` : '\nalles ok');
process.exit(fails ? 1 : 0);
