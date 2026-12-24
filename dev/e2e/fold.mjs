// Kartendialog am Handy (unter 1024 px): eigene Reihenfolge (auch im DOM, also für Tastatur und Screenreader), „Erledigt“ neben der Fälligkeit,
// einklappbare Bereiche (Checklisten, Labels, Mitglieder, Zeit = Timer + Einträge) mit Zusammenfassung, Zustand je Bereich gemerkt; Desktop rechts in derselben Reihenfolge (Fälligkeit … Zeiterfassung), Liste unter dem Titel;
// Fälligkeit entfernen per × im Feld (Desktop und Handy) und mit „Entfernen“ in der Auswahl; axe
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, projectOf } from './lib.mjs';
const a = await api('alice.json'), j = r => r.json();
const bid = (await (await a.post('/api/boards', { data: { name: 'Klapp-Test', projectId: await projectOf(a) } })).json()).id;
const lid = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].id;
const card = await (await a.post(`/api/lists/${lid}/cards`, { data: { title: 'Volle Karte' } })).json();
await a.post(`/api/lists/${lid}/cards`, { data: { title: 'Leere Karte' } });
const lab = await (await a.post(`/api/boards/${bid}/labels`, { data: { name: 'Dringend', color: '#f97316' } })).json();
await a.put(`/api/cards/${card.id}/labels/${lab.id}`);
const me = await a.get('/api/me').then(j); await a.put(`/api/cards/${card.id}/members/${me.id}`);
await a.post(`/api/cards/${card.id}/checklists`, { data: { title: 'Aufgaben' } });
const k = (await a.get(`/api/cards/${card.id}`).then(j)).checklists[0];
for (const t of ['Eins', 'Zwei', 'Drei']) await a.post(`/api/checklists/${k.id}/items`, { data: { text: t } });
await a.patch(`/api/items/${(await a.get(`/api/cards/${card.id}`).then(j)).checklists[0].items[0].id}`, { data: { done: true } });
const end = Date.now() - (30 + Math.floor(Math.random() * 300)) * 864e5 - Math.floor(Math.random() * 20) * 3600e3, // weit zurück, damit es sich mit keinem anderen Eintrag überschneidet
  te = await a.post(`/api/cards/${card.id}/time-entries`, { data: { startedAt: new Date(end - 5400e3).toISOString(), endedAt: new Date(end).toISOString() } }); if (!te.ok()) throw new Error('Zeiteintrag: ' + te.status() + ' ' + await te.text());

const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const heads = d => d.locator('h3').evaluateAll(hs => hs.map(h => h.textContent.trim()));
const visualOrder = d => d.locator('h3').evaluateAll(hs => hs.map(h => [h.getBoundingClientRect().top + scrollY, h.textContent.trim()]).sort((x, y) => x[0] - y[0]).map(x => x[1]));
const ORDER = ['Beschreibung', 'Fälligkeit', 'Anhänge', 'Checklisten', 'Labels', 'Mitglieder', 'Zeit']; // „Wiederholen“ nur bei Karten mit Regel; Zeit (Timer + Einträge) und Liste unter dem Titel; Kommentare im Abschnitt mit Reitern danach
// Abschnitt „Kommentare | Verlauf“ nach dem letzten Bereich und vor „Karte löschen“
const talkLast = d => d.evaluate(x => { const s = x.querySelector('section[aria-label="Kommentare und Verlauf"]'), hs = [...x.querySelectorAll('h3')], del = [...x.querySelectorAll('button')].find(b => b.textContent === 'Karte löschen'); return !!s && !!(hs.at(-1).compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING) && !!(s.compareDocumentPosition(del) & Node.DOCUMENT_POSITION_FOLLOWING); });
const open = async (p, title) => { await p.getByText(title, { exact: true }).first().click(); await p.waitForTimeout(700); return p.getByRole('dialog'); };
const close = async p => { await p.keyboard.press('Escape'); await p.waitForTimeout(400); };

const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
{
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', ...phone }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  let d = await open(p, 'Volle Karte');
  const h = await heads(d);
  t('Handy: Reihenfolge der Bereiche im DOM', ORDER.every((n, i) => h[i]?.startsWith(n)) && h.length === ORDER.length, JSON.stringify(h));
  t('… sichtbar in derselben Reihenfolge', JSON.stringify(await visualOrder(d)) === JSON.stringify(h));
  t('… danach Kommentare | Verlauf, dann „Karte löschen“', await talkLast(d));
  t('… „Karte löschen“ ganz unten, Liste unter dem Titel vor der Beschreibung', await d.evaluate(x => { const del = [...x.querySelectorAll('button')].find(b => b.textContent === 'Karte löschen'), sel = x.querySelector('select'), hs = [...x.querySelectorAll('h3')]; return !!(hs.at(-1).compareDocumentPosition(del) & Node.DOCUMENT_POSITION_FOLLOWING) && !!(sel.compareDocumentPosition(hs[0]) & Node.DOCUMENT_POSITION_FOLLOWING) && sel.closest('label').textContent.startsWith('in Liste'); }));
  t('„Erledigt“ steht neben der Fälligkeit', await d.evaluate(x => { const hd = [...x.querySelectorAll('h3')].find(h => h.textContent === 'Fälligkeit'); return hd.nextElementSibling.querySelector('input[type=checkbox]')?.parentElement.textContent.startsWith('Erledigt'); }));
  const fold = n => d.getByRole('button', { name: new RegExp(`^${n}(?!eintr)`) });
  for (const n of ['Checklisten', 'Labels', 'Mitglieder', 'Zeit']) t(`${n}: eingeklappt`, (await fold(n).getAttribute('aria-expanded')) === 'false');
  t('Zusammenfassung Checklisten „1/3“', (await fold('Checklisten').innerText()).includes('1/3'));
  t('Zusammenfassung Labels zeigt „Dringend“', (await fold('Labels').innerText()).includes('Dringend'));
  t('Zusammenfassung Mitglieder nennt die Person (Screenreader)', (await fold('Mitglieder').textContent()).includes(me.name));
  t('Zusammenfassung Zeit „1 Std 30 Min“', (await fold('Zeit').innerText()).includes('1 Std 30 Min'), await fold('Zeit').innerText());
  t('Knöpfe mindestens 44 px hoch', (await fold('Labels').boundingBox()).height >= 44);
  t('Inhalte zugeklappt nicht im DOM', (await d.getByRole('button', { name: 'Dringend', exact: true }).count()) === 0 && (await d.getByRole('button', { name: 'Start' }).count()) === 0);
  await p.screenshot({ path: 'shots/fold-zu.png' });
  let v = await axe(p); t(`axe zugeklappt: 0 Verstöße ${v}`, !v);
  await fold('Labels').click(); await fold('Zeit').click(); await p.waitForTimeout(300);
  t('Labels aufgeklappt: Auswahl sichtbar, keine Zusammenfassung', (await d.getByRole('button', { name: 'Dringend', exact: true }).count()) === 1 && (await fold('Labels').getAttribute('aria-expanded')) === 'true' && (await fold('Labels').textContent()).trim() === 'Labels');
  t('Zeit aufgeklappt: Start und die Einträge darunter, ohne eigenen Klappknopf', (await d.getByRole('button', { name: 'Start' }).count()) === 1 && (await d.getByRole('button', { name: /^Zeiteintrag .* bearbeiten$/ }).count()) > 0 && (await d.getByRole('button', { name: /^Zeiteinträge/ }).count()) === 0);
  await p.screenshot({ path: 'shots/fold-auf.png', fullPage: true });
  v = await axe(p); t(`axe aufgeklappt: 0 Verstöße ${v}`, !v);
  await close(p);
  d = await open(p, 'Leere Karte');
  t('Andere Karte: Zustand je Bereich gemerkt', (await fold('Labels').getAttribute('aria-expanded')) === 'true' && (await fold('Zeit').getAttribute('aria-expanded')) === 'true' && (await fold('Checklisten').getAttribute('aria-expanded')) === 'false');
  t('Leere Zusammenfassungen „keine“/„niemand“', (await fold('Checklisten').innerText()).includes('keine') && (await fold('Mitglieder').innerText()).includes('niemand'));
  await d.getByRole('button', { name: 'Start' }).click(); await p.waitForTimeout(800); await fold('Zeit').click(); await p.waitForTimeout(200);
  t('Laufender eigener Timer: Hinweis in der Zusammenfassung', (await fold('Zeit').textContent()).includes('mein Timer läuft'));
  await fold('Zeit').click(); await d.getByRole('button', { name: 'Stopp' }).click(); await p.waitForTimeout(600);
  await close(p);
  await p.reload(); await p.waitForTimeout(1500); d = await open(p, 'Volle Karte');
  t('Nach Neuladen weiter gemerkt', (await fold('Labels').getAttribute('aria-expanded')) === 'true');
  await fold('Labels').click(); await close(p);
  // × im Feld der Fälligkeit (eigenes Feld auf Touch): nur mit Datum, 44 px, entfernt die Fälligkeit
  await a.patch(`/api/cards/${card.id}`, { data: { due: new Date(Date.now() + 864e5).toISOString() } });
  await p.reload(); await p.waitForTimeout(1500); d = await open(p, 'Volle Karte');
  const x = d.getByRole('button', { name: 'Fälligkeit entfernen' }), xb = await x.boundingBox();
  t('Handy: × im Feld der Fälligkeit, mindestens 44 px', xb && xb.height >= 44 && xb.width >= 44, JSON.stringify(xb));
  t('… kein Knopf „Entfernen“ mehr', (await d.getByRole('button', { name: 'Entfernen', exact: true }).count()) === 0);
  await x.tap(); await p.waitForTimeout(800);
  t('… Antippen entfernt die Fälligkeit, × verschwindet', (await a.get(`/api/cards/${card.id}`).then(j)).card.due === null && (await x.count()) === 0);
  await close(p);
  await ctx.close();
}
{ // Desktop: zwei Spalten, rechts in der Reihenfolge des Handys, nichts einklappbar außer den Zeiteinträgen (nur mit Einträgen)
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${bid}`); await p.waitForTimeout(1500);
  const d = await open(p, 'Volle Karte');
  const h = await heads(d);
  t('Desktop: rechte Spalte zuerst im DOM, Reihenfolge wie am Handy', JSON.stringify(h.map(x => x.replace(/\s*\(.*$/, ''))) === JSON.stringify(['Fälligkeit', 'Labels', 'Mitglieder', 'Zeiterfassung', 'Beschreibung', 'Anhänge', 'Checklisten', 'Zeiteinträge']), JSON.stringify(h));
  t('… Kommentare | Verlauf unter beiden Spalten', await talkLast(d));
  t('… Labels, Mitglieder, Checklisten, Zeiterfassung offen und ohne Klappknopf', (await d.getByRole('button', { name: 'Dringend', exact: true }).count()) === 1 && (await d.getByRole('button', { name: 'Start' }).count()) === 1 && (await d.locator('h3 button').count()) === 1);
  t('… „Erledigt“ unter der Fälligkeit', await d.evaluate(x => !![...x.querySelectorAll('h3')].find(h => h.textContent === 'Fälligkeit').parentElement.querySelector('input[type=checkbox]')?.parentElement.textContent.startsWith('Erledigt')));
  const [l, r] = await Promise.all([d.getByText('Beschreibung', { exact: true }).boundingBox(), d.getByText('Labels', { exact: true }).boundingBox()]);
  t('… zwei Spalten (Beschreibung links, Labels rechts)', l.x < r.x);
  await p.screenshot({ path: 'shots/fold-desktop.png' });
  const v = await axe(p); t(`axe Desktop: 0 Verstöße ${v}`, !v);
  await close(p);
  // Fälligkeit: × im Feld (Fokus bleibt im Feld) und Leeren des Felds (wie „Leeren“ im Kalender)
  const due = () => a.get(`/api/cards/${card.id}`).then(j).then(r => r.card.due), setDue = () => a.patch(`/api/cards/${card.id}`, { data: { due: new Date(Date.now() + 864e5).toISOString() } });
  await setDue(); await p.reload(); await p.waitForTimeout(1500); let e = await open(p, 'Volle Karte');
  const x = e.getByRole('button', { name: 'Fälligkeit entfernen' });
  t('Desktop: × im Feld der Fälligkeit, kein Knopf „Entfernen“', (await x.count()) === 1 && (await e.getByRole('button', { name: 'Entfernen', exact: true }).count()) === 0);
  t('… × liegt im Rahmen des Felds', await e.evaluate(dd => { const i = dd.querySelector('[aria-haspopup=dialog]').getBoundingClientRect(), b = dd.querySelector('[aria-label="Fälligkeit entfernen"]').getBoundingClientRect(); return b.left >= i.left && b.right <= i.right + 1 && b.top >= i.top - 1 && b.bottom <= i.bottom + 1; }));
  await x.click(); await p.waitForTimeout(800);
  t('… Klick entfernt die Fälligkeit, Fokus im Feld', (await due()) === null && (await x.count()) === 0 && await e.evaluate(() => /^Fälligkeit:/.test(document.activeElement?.getAttribute('aria-label') ?? '')));
  await close(p); await setDue(); await p.reload(); await p.waitForTimeout(1500); e = await open(p, 'Volle Karte');
  await e.getByRole('button', { name: /^Fälligkeit:/ }).click(); await p.getByRole('dialog', { name: 'Fälligkeit' }).getByRole('button', { name: 'Entfernen', exact: true }).click(); await p.waitForTimeout(800);
  t('… „Entfernen“ in der Auswahl entfernt die Fälligkeit', (await due()) === null);
  await ctx.close();
}
await a.delete(`/api/boards/${bid}`);
await b.close();
console.log(fails ? `${fails} Fehler` : 'alles ok'); process.exit(fails ? 1 : 0);
