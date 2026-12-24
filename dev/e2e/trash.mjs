// Papierkorb: Karte löschen ohne Rückfrage mit „Rückgängig“, Reiter „Papierkorb“ (Bearbeiter: in „Ansicht anpassen“, nur wiederherstellen;
// Projektleitung: in „Board verwalten“, auch endgültig löschen und leeren), Wiederherstellen mit „Karte öffnen“, Liste löschen nennt den Papierkorb,
// Betrachter ohne Reiter; Desktop und Handy; axe
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, projectOf } from './lib.mjs';
const a = await api('alice.json'), bo = await api('bob.json'), j = r => r.json();
const bob = await bo.get('/api/me').then(j);
const bid = (await a.post('/api/boards', { data: { name: 'Papierkorb-Test', projectId: await projectOf(a) } }).then(j)).id;
await a.post(`/api/boards/${bid}/members`, { data: { userId: bob.id, role: 'editor' } });
const [todo, doing] = (await a.get(`/api/boards/${bid}`).then(j)).lists.map(l => l.id);
const add = async (l, t) => (await a.post(`/api/lists/${l}/cards`, { data: { title: t } }).then(j)).id;
const wegId = await add(todo, 'Wegwerfen'); await add(todo, 'Bleibt da');
const titles = async () => (await a.get(`/api/boards/${bid}`).then(j)).cards.map(c => c.title).sort().join(',');
const trash = async () => (await a.get(`/api/boards/${bid}/trash`).then(j)).cards.map(c => c.title).sort().join(',');
const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };

{ // Bearbeiter am Desktop
  const ctx = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  await p.getByText('Wegwerfen', { exact: true }).click(); await p.waitForTimeout(600);
  await p.getByRole('dialog').getByRole('button', { name: 'Karte löschen' }).click(); await p.waitForTimeout(800);
  t('Karte löschen: keine Rückfrage, Dialog zu', (await p.getByRole('alertdialog').count()) === 0 && (await p.getByRole('dialog').count()) === 0);
  const st = p.getByRole('status').filter({ hasText: 'Karte „Wegwerfen“ gelöscht' });
  t('… Hinweis mit „Rückgängig“', (await st.count()) === 1 && (await st.getByRole('button', { name: 'Rückgängig' }).count()) === 1);
  t('… Karte weg (Board und Server), im Papierkorb', (await p.getByText('Wegwerfen', { exact: true }).count()) === 0 && (await titles()) === 'Bleibt da' && (await trash()) === 'Wegwerfen');
  await p.screenshot({ path: 'shots/papierkorb-toast.png' });
  await st.getByRole('button', { name: 'Rückgängig' }).click(); await p.waitForTimeout(1000);
  t('Rückgängig: Karte wieder da (Board und Server)', (await p.getByText('Wegwerfen', { exact: true }).count()) === 1 && (await titles()) === 'Bleibt da,Wegwerfen' && (await trash()) === '');

  await bo.delete(`/api/cards/${wegId}`, { headers: { 'x-requested-with': 'pinak' } }); await p.waitForTimeout(1200);
  await p.getByRole('button', { name: 'Ansicht anpassen' }).click(); await p.waitForTimeout(500);
  const dlg = p.getByRole('dialog', { name: 'Ansicht anpassen' });
  t('Bearbeiter: Reiter Ansicht und Papierkorb', JSON.stringify(await dlg.getByRole('tab').allInnerTexts()) === JSON.stringify(['Ansicht', 'Papierkorb']));
  await dlg.getByRole('tab', { name: 'Papierkorb' }).click(); await p.waitForTimeout(800);
  const row = dlg.getByRole('listitem').filter({ hasText: 'Wegwerfen' });
  t('… Karte mit Herkunft, Person und Frist', /aus „Zu erledigen“ · gelöscht von mir, gerade eben/.test(await row.innerText()) && /wird am \d\d\.\d\d\.\d{4} endgültig gelöscht/.test(await row.innerText()), await row.innerText());
  t('… „Wiederherstellen“, aber kein „Endgültig löschen“ und kein „Leeren“', (await row.getByRole('button', { name: 'Wiederherstellen: Wegwerfen' }).count()) === 1 && (await dlg.getByRole('button', { name: /Endgültig löschen|Papierkorb leeren/ }).count()) === 0);
  const v = await axe(p); t(`axe Papierkorb (Bearbeiter): 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/papierkorb-bearbeiter.png' });
  await row.getByRole('button', { name: 'Wiederherstellen: Wegwerfen' }).click(); await p.waitForTimeout(1000);
  const ok = p.getByRole('status').filter({ hasText: '„Wegwerfen“ in „Zu erledigen“ wiederhergestellt' });
  t('Wiederherstellen: Hinweis, Papierkorb leer', (await ok.count()) === 1 && (await dlg.getByText('Der Papierkorb ist leer.').count()) === 1 && (await titles()) === 'Bleibt da,Wegwerfen');
  await ok.getByRole('button', { name: 'Karte öffnen' }).click(); await p.waitForTimeout(800);
  t('… „Karte öffnen“ öffnet die Karte', (await p.getByRole('dialog', { name: 'Wegwerfen' }).count()) === 1);
  await ctx.close();
}

{ // Projektleitung am Desktop: endgültig löschen, leeren, Liste löschen
  for (const n of ['Eins', 'Zwei']) await add(doing, n);
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  await p.locator('section[data-list]', { has: p.locator('h2', { hasText: 'In Arbeit' }) }).getByRole('button', { name: 'Aktionen für Liste „In Arbeit“' }).click();
  await p.getByRole('menuitem', { name: /Liste löschen/ }).click(); await p.waitForTimeout(300);
  const ask = p.getByRole('alertdialog');
  t('Liste löschen: Rückfrage nennt den Papierkorb', (await ask.innerText()).includes('Die 2 Karten kommen in den Papierkorb'), await ask.innerText());
  await ask.getByRole('button', { name: 'Löschen' }).click(); await p.waitForTimeout(1000);
  t('… Liste weg, Karten im Papierkorb', (await p.locator('section[data-list]', { has: p.locator('h2', { hasText: 'In Arbeit' }) }).count()) === 0 && (await trash()) === 'Eins,Zwei');
  await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.waitForTimeout(500);
  const dlg = p.getByRole('dialog', { name: 'Board verwalten' });
  t('Projektleitung: vier Reiter, Papierkorb zuletzt', JSON.stringify(await dlg.getByRole('tab').allInnerTexts()) === JSON.stringify(['Board', 'Darstellung', 'Labels', 'Papierkorb']));
  await dlg.getByRole('tab', { name: 'Papierkorb' }).click(); await p.waitForTimeout(800);
  const row = dlg.getByRole('listitem').filter({ hasText: 'Eins' });
  t('… gelöschte Liste: „kommt nach ‚Zu erledigen‘“', /aus „In Arbeit“ \(Liste gelöscht\)/.test(await row.innerText()) && /kommt nach „Zu erledigen“/.test(await row.innerText()), await row.innerText());
  const v = await axe(p); t(`axe Papierkorb (Projektleitung): 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/papierkorb-leitung.png' });
  await row.getByRole('button', { name: 'Endgültig löschen: Eins' }).click(); await p.waitForTimeout(300);
  t('Endgültig löschen fragt nach', (await p.getByRole('alertdialog').innerText()).includes('„Eins“ endgültig löschen?'));
  await p.getByRole('alertdialog').getByRole('button', { name: 'Endgültig löschen' }).click(); await p.waitForTimeout(1000);
  t('… weg', (await trash()) === 'Zwei' && (await dlg.getByRole('listitem').count()) === 1);
  await dlg.getByRole('button', { name: 'Papierkorb leeren …' }).click(); await p.waitForTimeout(300);
  t('Leeren fragt mit der Zahl', (await p.getByRole('alertdialog').innerText()).includes('Die Karte im Papierkorb endgültig löschen?'), await p.getByRole('alertdialog').innerText());
  await p.getByRole('alertdialog').getByRole('button', { name: 'Papierkorb leeren' }).click(); await p.waitForTimeout(1000);
  t('… leer', (await trash()) === '' && (await dlg.getByText('Der Papierkorb ist leer.').count()) === 1);
  await ctx.close();
}

{ // Handy (Bearbeiter), dann Betrachter
  await bo.delete(`/api/cards/${wegId}`, { headers: { 'x-requested-with': 'pinak' } });
  const ctx = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  await p.getByRole('button', { name: 'Ansicht anpassen' }).click(); await p.waitForTimeout(500);
  const dlg = p.getByRole('dialog', { name: 'Ansicht anpassen' });
  await dlg.getByRole('tab', { name: 'Papierkorb' }).click(); await p.waitForTimeout(800);
  const btn = dlg.getByRole('button', { name: 'Wiederherstellen: Wegwerfen' });
  t('Handy: Knopf mindestens 44 px hoch', (await btn.boundingBox()).height >= 44);
  t('… nichts ragt seitlich heraus', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const v = await axe(p); t(`axe Papierkorb Handy: 0 Verstöße ${v}`, !v);
  await p.screenshot({ path: 'shots/papierkorb-handy.png' });
  await ctx.close();
  await a.patch(`/api/boards/${bid}/members/${bob.id}`, { data: { role: 'viewer' } });
  const c2 = await b.newContext({ storageState: 'bob.json', locale: 'de-AT', viewport: { width: 1440, height: 900 } }); const q = await c2.newPage();
  await q.goto(`${BASE}/b/${bid}`); await q.waitForTimeout(1500);
  await q.getByRole('button', { name: 'Ansicht anpassen' }).click(); await q.waitForTimeout(500);
  const vd = q.getByRole('dialog', { name: 'Ansicht anpassen' });
  t('Betrachter: ohne Reiter, kein Papierkorb', (await vd.count()) === 1 && (await vd.getByRole('tab').count()) === 0 && (await vd.getByText(/Papierkorb/).count()) === 0);
  await c2.close();
}

await a.delete(`/api/boards/${bid}`, { headers: { 'x-requested-with': 'pinak' } });
await b.close();
console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
