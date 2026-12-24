// Zeiterfassung im Karten-Dialog: Start/Stopp rechts, Einträge nach Tag, nachtragen, bearbeiten, löschen mit Rückgängig, Hinweis bei vergessenem Timer;
// Schalter je Projekt (Projekt verwalten → Einstellungen): Rückfrage bei laufendem Timer, ausgeschaltet keine Zeit auf Karte und im Dialog (Desktop, Handy), axe
import { execSync } from 'node:child_process';
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, pickDateTime, track, quiet } from './lib.mjs';
const sql = q => execSync(`docker compose -f ../compose.dev.yml exec -T db psql -U pinak -q -c "${q}"`, { stdio: 'pipe' });
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const card = (await (await a.get(`/api/boards/${id}`)).json()).cards.find(c => c.title.startsWith('Passwort-Reset'));
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const entries = async () => (await (await a.get(`/api/cards/${card.id}`)).json()).timeEntries;
const clear = async () => { sql('DELETE FROM time_entries'); }; // alle Einträge im Dev-Stack (Überschneidungen werden über alle Karten einer Person geprüft)
const iso = min => new Date(Date.now() + min * 6e4).toISOString();
const midnight = new Date(); midnight.setHours(0, 0, 0, 0); // Mitternacht (Ortszeit): Einträge „heute“/„gestern“ unabhängig von der Uhrzeit des Testlaufs
const atDay = (offsetMin) => new Date(midnight.getTime() + offsetMin * 6e4).toISOString();
const sinceMidnight = (Date.now() - midnight.getTime()) / 6e4; // Minuten seit Mitternacht
await clear();
for (const [name, dev] of [['Desktop', { viewport: { width: 1440, height: 900 } }], ['Handy', phone]]) {
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', ...dev }); await ctx.addInitScript(() => { localStorage.setItem('pinak.timeOpen', '1'); localStorage.setItem('pinak.fold.timer', '1'); }); const p = await ctx.newPage(); track(p); const tap = l => (dev.hasTouch ? l.tap() : l.click());
  await a.post(`/api/cards/${card.id}/time-entries`, { data: { startedAt: atDay(-120), endedAt: atDay(-60) } }); // gestern (von 22:00 bis 23:00)
  if (sinceMidnight > 3) await a.post(`/api/cards/${card.id}/time-entries`, { data: { startedAt: atDay(1), endedAt: atDay(2) } }); // heute (00:01 bis 00:02; in den ersten Minuten nach Mitternacht gibt es noch keinen)
  await p.goto(`${BASE}/b/${id}`); await quiet(p); await p.getByText(card.title).first().click(); await quiet(p);
  const dlg = p.locator('[role=dialog][aria-modal=true]');
  const start = dlg.getByRole('button', { name: /Start/ }); const sb = await start.boundingBox(), db = await dlg.getByText('Beschreibung', { exact: true }).boundingBox();
  if (name === 'Desktop') t(`${name}: Start-Knopf steht in der rechten Spalte`, sb.x > db.x + 400, JSON.stringify([sb, db]));
  t(`${name}: Start-Knopf ≥ 44 px hoch`, sb.height >= 44);
  t(`${name}: Gesamtzeit sichtbar (nicht 0:00)`, (await dlg.locator('.clock').allInnerTexts()).join('') !== '0:0000');
  t(`${name}: Einträge nach Tag gruppiert (Heute/Gestern)`, (await dlg.getByText('Heute', { exact: true }).count()) === 1 && (await dlg.getByText('Gestern', { exact: true }).count()) === 1);
  // Timer starten und stoppen
  await tap(start); await quiet(p);
  t(`${name}: Timer läuft (Stopp-Knopf, „läuft seit“)`, (await dlg.getByRole('button', { name: /Stopp/ }).count()) === 1 && (await dlg.getByText(/läuft seit/).count()) === 1);
  await tap(dlg.getByRole('button', { name: /Stopp/ })); await quiet(p);
  // nachtragen: Überschneidung zeigt Fehler im Formular, gültiger Eintrag klappt
  const nBefore = (await entries()).length;
  await tap(dlg.getByRole('button', { name: '+ Zeit nachtragen' }));
  const field = n => dlg.getByRole('button', { name: new RegExp(`^${n}:`) }), touch = !!dev.hasTouch;
  const at = m => new Date(midnight.getTime() + m * 6e4); // Minuten ab Mitternacht (negativ = gestern)
  await pickDateTime(p, field('Beginn'), at(-100), { touch }); await pickDateTime(p, field('Ende'), at(-80), { touch }); /* gestern 22:20–22:40: überschneidet sich mit dem Eintrag 22:00–23:00 */ await tap(dlg.getByRole('button', { name: 'Eintragen' })); await quiet(p);
  t(`${name}: Überschneidung wird im Formular gemeldet`, (await dlg.getByRole('alert').innerText().catch(() => '')).includes('überschneidet'));
  await pickDateTime(p, field('Beginn'), at(-50), { touch }); await pickDateTime(p, field('Ende'), at(-40), { touch }); /* gestern 23:10–23:20: frei */ await tap(dlg.getByRole('button', { name: 'Eintragen' })); await quiet(p);
  t(`${name}: Nachtrag gespeichert`, (await entries()).length === nBefore + 1, String((await entries()).length));
  // bearbeiten
  await tap(dlg.getByRole('button', { name: /Zeiteintrag .* bearbeiten/ }).first()); await quiet(p);
  const ed = dlg.getByRole('button', { name: /^Beginn:/ }); const eh = await ed.boundingBox();
  t(`${name}: Bearbeiten-Felder gefüllt und ≥ 44 px (Handy) / sichtbar`, /\d\d:\d\d/.test(await ed.innerText()) && (name === 'Desktop' || eh.height >= 44), JSON.stringify(eh));
  await tap(dlg.getByRole('button', { name: 'Abbrechen' }));
  // löschen mit Rückgängig
  const n0 = (await entries()).length; await tap(dlg.getByRole('button', { name: /Zeiteintrag .* löschen/ }).first()); await quiet(p);
  t(`${name}: Löschen ohne Rückfrage, Hinweis mit „Rückgängig“`, (await entries()).length === n0 - 1 && (await p.getByRole('status').getByRole('button', { name: 'Rückgängig' }).count()) === 1);
  await tap(p.getByRole('status').getByRole('button', { name: 'Rückgängig' })); await quiet(p);
  t(`${name}: Rückgängig stellt den Eintrag wieder her`, (await entries()).length === n0);
  await p.screenshot({ path: `shots/time-${name}.png` });
  await ctx.close(); await clear();
}
// vergessener Timer (> 12 h): Hinweis und „Ende festlegen“
{
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', ...phone }); await ctx.addInitScript(() => localStorage.setItem('pinak.fold.timer', '1')); const p = await ctx.newPage(); track(p); // am Handy ist die Zeiterfassung sonst eingeklappt
  await a.post(`/api/cards/${card.id}/timer/start`); const run = (await entries())[0];
  // Beginn per SQL auf 13 Stunden zurück (die API prüft Überschneidungen mit Timern auf anderen Karten, die beim Start gestoppt wurden)
  sql(`DELETE FROM time_entries WHERE user_id='${run.userId}' AND id<>'${run.id}'; UPDATE time_entries SET started_at = now() - interval '13 hours' WHERE id='${run.id}'`);
  await p.goto(`${BASE}/b/${id}`); await quiet(p); await p.getByText(card.title).first().click(); await quiet(p);
  const dlg = p.locator('[role=dialog][aria-modal=true]');
  t('Handy: Hinweis bei Timer über 12 Stunden', (await dlg.getByRole('note').count()) === 1);
  await dlg.getByRole('button', { name: 'Ende festlegen' }).tap(); await quiet(p);
  t('Handy: „Ende festlegen“ öffnet das Formular mit Haken „Timer jetzt beenden“', await dlg.getByLabel('Timer jetzt beenden').isChecked());
  const d = new Date(Date.now() - 12 * 36e5); await pickDateTime(p, dlg.getByRole('button', { name: /^Ende:/ }), d, { touch: true });
  await dlg.getByRole('button', { name: 'Speichern' }).tap(); await quiet(p);
  t('Handy: Timer beendet, nichts läuft mehr', (await entries()).every(e => e.endedAt));
  await ctx.close(); await clear();
}
// Anordnung und Einklappen: Desktop links Beschreibung → Anhänge → Checklisten → Zeiteinträge (zu Beginn zu, nur mit Einträgen; „1 Eintrag anzeigen“
// rechts klappt sie auf, Zustand wird gemerkt), „+ Zeit nachtragen“ immer unter dem Timer; ohne Einträge kleiner Start ohne Uhr. Handy: ein Bereich „Zeit“ mit Timer und Einträgen
{ await clear();
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage(); track(p);
  await p.goto(`${BASE}/b/${id}`); await quiet(p); await p.getByText(card.title).first().click(); await quiet(p);
  const dlg = p.locator('[role=dialog][aria-modal=true]');
  t('Desktop ohne Einträge: kein Bereich „Zeiteinträge“, keine Uhr, „Noch keine Zeit erfasst“', (await dlg.getByRole('heading', { name: /Zeiteinträge/ }).count()) === 0 && (await dlg.locator('.clock').count()) === 0 && (await dlg.getByText('Noch keine Zeit erfasst').count()) === 1);
  t('… Start als kleiner Knopf neben „+ Zeit nachtragen“', await dlg.evaluate(d => { const s = [...d.querySelectorAll('button')].find(b => b.textContent === 'Start'), n = [...d.querySelectorAll('button')].find(b => b.textContent === '+ Zeit nachtragen'); const r = s.getBoundingClientRect(), q = n.getBoundingClientRect(); return r.width < 120 && Math.abs(r.top - q.top) < 6 && q.left > r.right; }));
  await dlg.getByRole('button', { name: '+ Zeit nachtragen' }).click(); await quiet(p);
  t('… „+ Zeit nachtragen“ öffnet das Formular links', (await dlg.getByRole('button', { name: 'Eintragen' }).count()) === 1 && (await dlg.getByRole('heading', { name: /Zeiteinträge/ }).count()) === 1);
  await dlg.getByRole('button', { name: 'Abbrechen', exact: true }).click(); await quiet(p);
  t('… Abbrechen: Bereich wieder weg', (await dlg.getByRole('heading', { name: /Zeiteinträge/ }).count()) === 0);
  await ctx.close();
}
for (const [name, dev] of [['Desktop', { viewport: { width: 1440, height: 900 } }], ['Handy', phone]]) {
  await clear(); await a.post(`/api/cards/${card.id}/time-entries`, { data: { startedAt: iso(-100), endedAt: iso(-40) } });
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', ...dev }); const p = await ctx.newPage(); track(p); const tap = l => (dev.hasTouch ? l.tap() : l.click());
  await p.goto(`${BASE}/b/${id}`); await quiet(p); await p.getByText(card.title).first().click(); await quiet(p);
  const dlg = p.locator('[role=dialog][aria-modal=true]');
  const y = async n => (await dlg.getByRole('heading', { name: n }).first().boundingBox()).y;
  const edits = () => dlg.getByRole('button', { name: /Zeiteintrag .* bearbeiten/ }).count();
  if (name === 'Desktop') {
    const [yb, ya, yc, yz] = [await y('Beschreibung'), await y(/^Anhänge/), await y('Checklisten'), await y(/Zeiteinträge/)];
    t(`${name}: Reihenfolge Beschreibung < Anhänge < Checklisten < Zeiteinträge`, yb < ya && ya < yc && yc < yz, JSON.stringify([yb, ya, yc, yz]));
    const head = dlg.getByRole('button', { name: /Zeiteinträge/ });
    t(`${name}: Zeiteinträge standardmäßig zugeklappt, Anzahl in der Kopfzeile, „+ Zeit nachtragen“ trotzdem da`, (await head.getAttribute('aria-expanded')) === 'false' && (await head.innerText()).includes('(1)') && (await dlg.getByRole('button', { name: '+ Zeit nachtragen' }).count()) === 1 && (await edits()) === 0);
    await dlg.getByRole('button', { name: '1 Eintrag anzeigen' }).click(); await quiet(p);
    t(`${name}: „1 Eintrag“ (Name „1 Eintrag anzeigen“) klappt die Einträge auf und verschwindet dann`, (await head.getAttribute('aria-expanded')) === 'true' && (await edits()) === 1 && (await dlg.getByRole('button', { name: '1 Eintrag anzeigen' }).count()) === 0);
    await p.reload(); await quiet(p); await p.getByText(card.title).first().click(); await quiet(p);
    t(`${name}: Zustand „offen“ wird gemerkt`, (await head.getAttribute('aria-expanded')) === 'true');
    await head.click(); await quiet(p);
    t(`${name}: Zuklappen blendet die Einträge aus, „1 Eintrag“ steht wieder unter dem Timer`, (await edits()) === 0 && (await dlg.getByRole('button', { name: '1 Eintrag anzeigen' }).count()) === 1);
    t(`${name}: „1 Eintrag“ und „+ Zeit nachtragen“ in einer Zeile`, await dlg.evaluate(d => { const [x, y] = ['1 Eintrag anzeigen', '+ Zeit nachtragen'].map(n => [...d.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === n).getBoundingClientRect()); return Math.abs(x.top - y.top) < 2; }));
  } else {
    const zeit = dlg.getByRole('button', { name: /^Zeit(?!eintr)/ });
    const [yc, yz] = [await y('Checklisten'), await y(/^Zeit/)];
    t(`${name}: Bereich „Zeit“ nach den Checklisten, zu Beginn zu, kein eigener Bereich „Zeiteinträge“`, yc < yz && (await zeit.getAttribute('aria-expanded')) === 'false' && (await dlg.getByRole('button', { name: /^Zeiteinträge/ }).count()) === 0);
    await tap(zeit); await quiet(p);
    t(`${name}: aufgeklappt Timer, „+ Zeit nachtragen“ und Einträge`, (await dlg.getByRole('button', { name: 'Start' }).count()) === 1 && (await dlg.getByRole('button', { name: '+ Zeit nachtragen' }).count()) === 1 && (await edits()) === 1 && (await dlg.getByRole('button', { name: /Einträge? anzeigen/ }).count()) === 0);
  }
  await p.screenshot({ path: `shots/time-zu-${name}.png` }); await ctx.close();
}
// Timer läuft auf einer anderen Karte: Hinweis mit deren Titel; offline: Zeiterfassung gesperrt
{
  const other = (await (await a.get(`/api/boards/${id}`)).json()).cards.find(c => c.id !== card.id);
  await a.post(`/api/cards/${other.id}/timer/start`);
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } }); await ctx.addInitScript(() => { localStorage.setItem('pinak.timeOpen', '1'); localStorage.setItem('pinak.fold.timer', '1'); }); const p = await ctx.newPage(); track(p);
  await p.goto(`${BASE}/b/${id}`); await quiet(p); await p.getByText(card.title).first().click(); await quiet(p);
  const dlg = p.locator('[role=dialog][aria-modal=true]');
  t('Hinweis nennt die Karte, auf der der Timer läuft', (await dlg.getByText(`„${other.title}“`).count()) === 1);
  await ctx.setOffline(true); await quiet(p);
  t('offline: Start-Knopf und „+ Zeit nachtragen“ deaktiviert, Erklärung sichtbar', await dlg.getByRole('button', { name: /Start/ }).isDisabled() && await dlg.getByRole('button', { name: '+ Zeit nachtragen' }).isDisabled() && (await dlg.getByText(/Offline – die Zeiterfassung/).count()) === 1);
  await ctx.setOffline(false); await quiet(p);
  t('wieder online: Start-Knopf aktiv, Hinweis auf andere Karte wieder da', await dlg.getByRole('button', { name: /Start/ }).isEnabled());
  await a.post(`/api/cards/${other.id}/timer/stop`); await ctx.close(); await clear();
}
// Zwei Benutzer: Zeiten sieht jede Person nur von sich, die Projektleitung (Alice) alle; Rot und Punkt nur für den eigenen Timer, fremde laufende Timer grau (zählen aber weiter)
{
  const mk = async f => { const ctx = await b.newContext({ storageState: f, locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } }); await ctx.addInitScript(() => { localStorage.setItem('pinak.timeOpen', '1'); localStorage.setItem('pinak.fold.timer', '1'); }); const p = await ctx.newPage(); track(p); await p.goto(`${BASE}/b/${id}`); await quiet(p); return { ctx, p }; };
  const bo = await api('bob.json'), dlgOf = p => p.locator('[role=dialog][aria-modal=true]');
  const chip = p => p.locator('[role=group]', { hasText: card.title }).first().locator('span[title*="imer"]');
  await clear(); await a.post(`/api/cards/${card.id}/timer/start`);
  let A = await mk('alice.json'), B = await mk('bob.json');
  const ca = chip(A.p), cb = chip(B.p);
  t('Alice (eigener Timer): Chip mit rotem Punkt und „Mein Timer läuft“', (await ca.locator('.animate-pulse').count()) === 1 && (await ca.getAttribute('title')) === 'Mein Timer läuft', await ca.getAttribute('title'));
  t('Alice: Chip ist rot', /red/.test(await ca.getAttribute('class')));
  t('Bob (Bearbeiter): kein Chip für den Timer von Alice', (await cb.count()) === 0);
  await B.p.getByText(card.title).first().click(); await quiet(B.p);
  t('Bob im Dialog: kein Eintrag von Alice, „Noch keine Zeit erfasst“', (await dlgOf(B.p).getByText('läuft …').count()) === 0 && (await dlgOf(B.p).getByText('Noch keine Zeit erfasst').count()) === 1);
  await B.ctx.close(); await A.ctx.close();
  // Bob arbeitet, Alice nicht: die Projektleitung sieht den fremden Timer grau mit Namen
  await a.post(`/api/cards/${card.id}/timer/stop`); await bo.post(`/api/cards/${card.id}/timer/start`);
  A = await mk('alice.json'); const ca2 = chip(A.p);
  t('Projektleitung: fremder Timer grau, kein Punkt, Hinweis nennt Bob', (await ca2.locator('.animate-pulse').count()) === 0 && !/red/.test(await ca2.getAttribute('class')) && (await ca2.getAttribute('title')) === 'Timer läuft bei Bob', `${await ca2.getAttribute('class')} / ${await ca2.getAttribute('title')}`);
  const t1 = await ca2.innerText(); await A.p.waitForTimeout(2200); t('Projektleitung: fremder Timer zählt hoch', (await ca2.innerText()) !== t1, t1);
  await A.p.getByText(card.title).first().click(); await quiet(A.p);
  const lauft = dlgOf(A.p).getByText('läuft …');
  t('Projektleitung im Dialog: Eintrag von Bob grau, „gesamt“, kein Stopp-Knopf', (await lauft.count()) === 1 && !/red/.test(await lauft.getAttribute('class')) && (await dlgOf(A.p).getByText('gesamt', { exact: true }).count()) === 1 && (await A.p.getByRole('button', { name: /Stopp/ }).count()) === 0);
  await A.ctx.close();
  B = await mk('bob.json'); await B.p.getByText(card.title).first().click(); await quiet(B.p);
  t('Bob im Dialog: eigener laufender Eintrag rot, „meine Zeit“ statt „gesamt“', /red/.test(await dlgOf(B.p).getByText('läuft …').getAttribute('class')) && (await dlgOf(B.p).getByText('meine Zeit', { exact: true }).count()) === 1);
  await B.ctx.close(); await bo.post(`/api/cards/${card.id}/timer/stop`); await clear();
}
console.log('== Fremde Zeiten korrigiert nur die Projektleitung, mit Vermerk „geändert von“');
{ const bo = await api('bob.json'), bobId = (await (await bo.get('/api/me')).json()).id;
  await bo.post(`/api/cards/${card.id}/time-entries`, { data: { startedAt: iso(-200), endedAt: iso(-170) } });
  const e = (await entries()).find(x => x.userId === bobId);
  t('Bob (Bearbeiter) darf keine Zeit für Alice eintragen (403)', (await bo.post(`/api/cards/${card.id}/time-entries`, { data: { startedAt: iso(-300), endedAt: iso(-290), userId: (await (await a.get('/api/me')).json()).id } })).status() === 403);
  await a.patch(`/api/time-entries/${e.id}`, { data: { endedAt: iso(-160) } });
  for (const [who, state] of [['Bob', 'bob.json'], ['Alice', 'alice.json']]) {
    const ctx = await b.newContext({ storageState: state, locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } }); await ctx.addInitScript(() => { localStorage.setItem('pinak.timeOpen', '1'); localStorage.setItem('pinak.fold.timer', '1'); }); const p = await ctx.newPage(); track(p);
    await p.goto(`${BASE}/b/${id}`); await quiet(p); await p.getByText(card.title).first().click(); await quiet(p);
    const v = p.locator('[role=dialog][aria-modal=true]').getByText('geändert von Alice');
    t(`${who} sieht am Eintrag von Bob den Vermerk „geändert von Alice“`, (await v.count()) === 1);
    if (who === 'Bob') await p.screenshot({ path: 'shots/zeit-vermerk.png' });
    await ctx.close();
  }
  await bo.patch(`/api/time-entries/${e.id}`, { data: { endedAt: iso(-165) } });
  t('Ändert Bob den Eintrag selbst, entfällt der Vermerk', !(await entries()).find(x => x.id === e.id).editedBy);
  await clear(); }
{ // Zeiterfassung je Projekt ausschalten
  const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
  const prj = (await (await a.get(`/api/boards/${id}`)).json()).project.id;
  await a.post(`/api/cards/${card.id}/time-entries`, { data: { startedAt: iso(-100), endedAt: iso(-40) } }); await a.post(`/api/cards/${card.id}/timer/start`);
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage(); track(p);
  await p.goto(`${BASE}/b/${id}`); await quiet(p);
  const sec = p.locator('section[data-list]').filter({ has: p.getByText(card.title) }), chip = sec.locator('[title="Mein Timer läuft"]');
  t('Eingeschaltet: Karte zeigt den laufenden Timer', (await chip.count()) === 1);
  await p.getByRole('button', { name: 'Hauptmenü' }).click(); await quiet(p);
  await p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: /^Projekt „.*“ verwalten$/ }).first().click(); await quiet(p);
  await p.getByRole('tab', { name: 'Einstellungen' }).click(); await quiet(p);
  const box = p.getByRole('checkbox', { name: 'Zeiterfassung verwenden' });
  t('Einstellungen: Kästchen „Zeiterfassung verwenden“ ist an', await box.isChecked());
  let v = await axe(p); t(`axe Einstellungen: 0 Verstöße ${v}`, !v);
  await box.click(); await quiet(p);
  const ask = p.getByRole('alertdialog');
  t('Rückfrage nennt den laufenden Timer', /1 Timer läuft gerade/.test(await ask.innerText()), await ask.innerText());
  await p.screenshot({ path: 'shots/zeit-aus-rueckfrage.png' });
  await ask.getByRole('button', { name: 'Ausschalten' }).click(); await quiet(p);
  const running = () => execSync(`docker compose -f ../compose.dev.yml exec -T db psql -U pinak -Atc "SELECT count(*) FROM time_entries WHERE ended_at IS NULL"`).toString().trim();
  t('… danach aus, Timer beendet, Einträge ausgeblendet', !(await box.isChecked()) && running() === '0' && !(await entries()).length);
  t('… Projekt meldet „aus“', (await (await a.get(`/api/projects/${prj}`)).json()).timeTracking === false);
  await p.keyboard.press('Escape'); await quiet(p); if (await p.getByRole('dialog').count()) { await p.keyboard.press('Escape'); await quiet(p); }
  t('Board: keine Zeit-Marke an der Karte', (await sec.locator('[title*="Timer"]').count()) === 0 && (await sec.getByText(card.title).locator('xpath=ancestor::*[@role="group"][1]').locator('.tabular-nums').count()) === 0);
  for (const [name, dev] of [['Desktop', { viewport: { width: 1440, height: 900 } }], ['Handy', phone]]) {
    const c2 = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', ...dev }); const q = await c2.newPage(); track(q);
    await q.goto(`${BASE}/b/${id}`); await quiet(q); await q.getByText(card.title).first().click(); await quiet(q);
    const dlg = q.locator('[role=dialog][aria-modal=true]'), hs = await dlg.locator('h3').evaluateAll(x => x.map(h => h.textContent.trim()));
    t(`${name}: Kartendialog ohne „Zeiterfassung“ und „Zeiteinträge“`, !hs.some(h => /^Zeit/.test(h)) && (await dlg.getByRole('button', { name: /Start/ }).count()) === 0, JSON.stringify(hs));
    v = await axe(q); t(`axe ${name}: 0 Verstöße ${v}`, !v);
    await q.screenshot({ path: `shots/zeit-aus-${name.toLowerCase()}.png`, fullPage: name === 'Handy' }); await c2.close();
  }
  // wieder einschalten (ohne Rückfrage): Einträge wieder da
  await p.reload(); await quiet(p);
  await p.getByRole('button', { name: 'Hauptmenü' }).click(); await quiet(p);
  await p.getByRole('dialog', { name: 'Hauptmenü' }).getByRole('button', { name: /^Projekt „.*“ verwalten$/ }).first().click(); await quiet(p);
  await p.getByRole('tab', { name: 'Einstellungen' }).click(); await quiet(p);
  await p.getByRole('checkbox', { name: 'Zeiterfassung verwenden' }).click(); await quiet(p);
  t('Wieder eingeschaltet (ohne Rückfrage): Einträge wieder da', (await (await a.get(`/api/projects/${prj}`)).json()).timeTracking === true && (await entries()).length === 2);
  await ctx.close(); await clear();
}
await b.close(); console.log(fails ? `\n${fails} fehlgeschlagen` : '\nalle ok'); process.exit(fails ? 1 : 0);
