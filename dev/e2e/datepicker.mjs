// Eigene Datums- und Zeitauswahl (DateTimeField): Fälligkeit und Zeiteinträge auf allen Geräten gleich, gespeichert erst mit „Übernehmen“.
// Desktop: Popover am Feld, Fokus auf dem gewählten Tag, Pfeiltasten/Bild/Enter, Esc und Klick daneben verwerfen, Fokus bleibt in der Auswahl;
// Schnellwahl, Uhrzeit-Vorschläge, „Andere“ eintippen (930 → 9:30, ungültig gesperrt, ↑/↓ Viertelstunde), Entfernen; Handy: Sheet, 44 px, Tipp daneben,
// Zurück-Taste schließt nur die Auswahl; Zeiteinträge ohne Tage nach heute; axe hell/dunkel
import { AxeBuilder } from '@axe-core/playwright';
import { launch, BASE, api, projectOf } from './lib.mjs';
const a = await api('alice.json'), j = r => r.json();
const bid = (await (await a.post('/api/boards', { data: { name: 'Datum-Test', projectId: await projectOf(a) } })).json()).id;
const lid = (await a.get(`/api/boards/${bid}`).then(j)).lists[0].id;
const card = await (await a.post(`/api/lists/${lid}/cards`, { data: { title: 'Termin-Karte' } })).json();
const due = () => a.get(`/api/cards/${card.id}`).then(j).then(r => r.card.due);
const setDue = d => a.patch(`/api/cards/${card.id}`, { data: { due: d } });
const pad = n => String(n).padStart(2, '0'), key = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const day = (n, h = 0, m = 0) => { const d = new Date(); d.setDate(d.getDate() + n); d.setHours(h, m, 0, 0); return d; };
const axe = async p => (await new AxeBuilder({ page: p }).analyze()).violations.map(v => `${v.id}×${v.nodes.length}`).join(', ');
const b = await launch({ de: true }); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const openCard = async p => { await p.goto(`${BASE}/b/${bid}?karte=${card.id}`); await p.waitForTimeout(1500); return p.locator('[role=dialog][aria-modal=true]').first(); };
const picker = (p, n = 'Fälligkeit') => p.getByRole('dialog', { name: n, exact: true });
const focusedDay = p => p.evaluate(() => document.activeElement?.getAttribute('data-day'));
try {
  console.log('== Desktop');
  for (const scheme of ['light', 'dark']) {
    const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', colorScheme: scheme, viewport: { width: 1280, height: 860 } }); const p = await ctx.newPage();
    const S = scheme === 'light' ? 'hell' : 'dunkel';
    // Ausgangstag im Monat von heute (sonst fehlt „heute“ in den letzten Tagen eines Monats im angezeigten Raster): 5 Tage vor oder nach heute
    const O = day(5).getMonth() === day(0).getMonth() ? 5 : -5, d0 = day(O, 13, 15); await setDue(d0.toISOString());
    const dlg = await openCard(p), field = dlg.getByRole('button', { name: /^Fälligkeit:/ });
    t(`${S}: Feld zeigt die Fälligkeit, Name enthält den sichtbaren Text`, (await field.getAttribute('aria-label')).includes(await field.innerText()) && (await field.innerText()).includes('13:15'), await field.getAttribute('aria-label'));
    await field.click(); const pk = picker(p);
    t(`${S}: Klick öffnet die Auswahl (aria-expanded)`, (await pk.count()) === 1 && (await field.getAttribute('aria-expanded')) === 'true');
    t(`${S}: Fokus auf dem gewählten Tag`, (await focusedDay(p)) === key(d0), await focusedDay(p));
    t(`${S}: Zusammenfassung mit Wochentag und Uhrzeit`, /^\w+, \d+\. \w+ \d{4} · 13:15$/.test(await pk.locator('p[aria-live]').innerText()), await pk.locator('p[aria-live]').innerText());
    t(`${S}: heute ist markiert (aria-current)`, (await pk.locator('[aria-current=date]').getAttribute('data-day')) === key(day(0)));
    t(`${S}: Wochenende als Band (Sa/So getönt, Wochentage nicht), Kopf fett`, await pk.locator('table').evaluate(t => { const bg = e => getComputedStyle(e).backgroundColor, tr = t.querySelector('tbody tr'), clear = c => /rgba\(0, 0, 0, 0\)|transparent/.test(bg(c)); return !clear(tr.children[5]) && !clear(tr.children[6]) && clear(tr.children[4]) && +getComputedStyle(t.querySelectorAll('thead th')[6]).fontWeight >= 700; }));
    t(`${S}: mit der Maus geöffnet: kein Tastaturhinweis`, await pk.getByText(/^Pfeiltasten wählen den Tag/).count() === 0);
    await p.keyboard.press('ArrowRight'); await p.keyboard.press('ArrowLeft');
    t(`${S}: nach einer Taste erscheint der Tastaturhinweis`, await pk.getByText(/^Pfeiltasten wählen den Tag/).count() === 1);
    t(`${S}: Schnellwahl Heute, Morgen, Übermorgen, In 1 Woche`, JSON.stringify(await pk.getByRole('group', { name: 'Schnellwahl' }).getByRole('button').evaluateAll(bs => bs.map(x => x.firstChild.textContent))) === '["Heute","Morgen","Übermorgen","In 1 Woche"]');
    t(`${S}: heute ohne Ring (Ring/Füllung heißt nur „gewählt“), Zusammenfassung nicht in Blau`, await pk.locator('[aria-current=date]').evaluate(e => getComputedStyle(e).boxShadow === 'none') && await pk.locator('p[aria-live]').evaluate(e => { const [r, g, b] = getComputedStyle(e).color.match(/\d+/g).map(Number); return Math.abs(r - b) < 30; }));
    const [fb, pb] = [await field.boundingBox(), await pk.boundingBox()];
    t(`${S}: Popover im Fenster, nicht über dem Feld`, pb.x >= 0 && pb.x + pb.width <= 1280 && pb.y + pb.height <= 860 && (pb.y >= fb.y + fb.height || pb.y + pb.height <= fb.y), JSON.stringify([fb, pb]));
    await p.screenshot({ path: `shots/datepicker-desktop-${scheme}.png` });
    const v = await axe(p); t(`${S}: axe mit offener Auswahl: 0 Verstöße ${v}`, !v);
    if (scheme === 'dark') { await ctx.close(); continue; }
    // Tastatur
    await p.keyboard.press('ArrowRight'); t('→ einen Tag weiter', (await focusedDay(p)) === key(day(O + 1)));
    await p.keyboard.press('ArrowDown'); t('↓ eine Woche weiter', (await focusedDay(p)) === key(day(O + 8)));
    const cap = await pk.locator('h3').innerText(); await p.keyboard.press('PageDown'); await p.waitForTimeout(100);
    t('Bild ↓ blättert einen Monat weiter (Überschrift ändert sich, Fokus folgt)', (await pk.locator('h3').innerText()) !== cap && (await focusedDay(p)) !== key(day(O + 8)), await pk.locator('h3').innerText());
    await p.keyboard.press('PageUp'); t('Bild ↑ zurück', (await focusedDay(p)) === key(day(O + 8)));
    for (let i = 0; i < 40; i++) await p.keyboard.press('Tab');
    t('Tab bleibt in der Auswahl', await pk.evaluate(e => e.contains(document.activeElement)));
    await pk.locator(`[data-day="${key(day(O + 8))}"]`).focus(); await p.keyboard.press('Enter'); await p.waitForTimeout(800);
    t('Enter auf einem Tag übernimmt (Uhrzeit bleibt), Auswahl zu, Fokus im Feld', (await due()) === day(O + 8, 13, 15).toISOString() && (await pk.count()) === 0 && /^Fälligkeit:/.test(await p.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')), String(await due()));
    // Esc und Klick daneben verwerfen (ein anderer Tag im angezeigten Monat: die Auswahl öffnet beim gewählten Tag, heute + 2 steht dort nicht immer)
    const near = key(day(day(O + 8).getDate() === 1 ? O + 9 : O + 7));
    await field.click(); await pk.locator(`[data-day="${near}"]`).click(); await p.keyboard.press('Escape'); await p.waitForTimeout(500);
    t('Esc schließt nur die Auswahl, nichts gespeichert, Kartendialog bleibt', (await pk.count()) === 0 && (await dlg.count()) === 1 && (await due()) === day(O + 8, 13, 15).toISOString());
    await field.click(); await pk.locator(`[data-day="${near}"]`).click(); await p.mouse.click(300, 400); await p.waitForTimeout(500);
    t('Klick daneben schließt ohne zu speichern', (await pk.count()) === 0 && (await due()) === day(O + 8, 13, 15).toISOString());
    await field.click(); await pk.getByRole('button', { name: 'Abbrechen' }).click(); t('Abbrechen schließt', (await pk.count()) === 0);
    // Schnellwahl und Vorschläge
    await field.click(); await pk.getByRole('group', { name: 'Schnellwahl' }).getByRole('button', { name: /^Morgen/ }).click(); await pk.getByRole('button', { name: '17:00', exact: true }).click();
    t('Schnellwahl „Morgen“ und 17:00 sind gedrückt', (await pk.getByRole('group', { name: 'Schnellwahl' }).getByRole('button', { name: /^Morgen/ }).getAttribute('aria-pressed')) === 'true' && (await pk.getByRole('button', { name: '17:00', exact: true }).getAttribute('aria-pressed')) === 'true');
    await pk.getByRole('button', { name: 'Übernehmen' }).click(); await p.waitForTimeout(800);
    t('… Übernehmen speichert morgen 17:00', (await due()) === day(1, 17).toISOString(), String(await due()));
    await field.click(); const mon = pk.getByRole('group', { name: 'Schnellwahl' }).getByRole('button', { name: /^Übermorgen/ });
    await mon.click(); const mk = await pk.locator('[data-day][aria-pressed=true]').getAttribute('data-day'), md = new Date(mk);
    t('„Übermorgen“ wählt den Tag nach morgen', mk === key(day(2)), mk);
    // Andere Uhrzeit
    const other = pk.getByLabel('Andere Uhrzeit');
    await other.fill('930'); t('„930“ wird zu 9:30, Zusammenfassung 09:30, Vorschläge nicht gedrückt', (await other.inputValue()) === '9:30' && (await pk.locator('p[aria-live]').innerText()).endsWith('09:30') && (await pk.getByRole('button', { name: '17:00', exact: true }).getAttribute('aria-pressed')) === 'false');
    t('… Hinweis zum Eintippen beim Feld (aria-describedby)', (await pk.getByText('Andere Uhrzeit eintippen, zum Beispiel 930 für 09:30').count()) === 1 && (await other.evaluate(e => document.getElementById(e.getAttribute('aria-describedby'))?.textContent)).includes('930'));
    await other.press('ArrowUp'); t('↑ im Feld: nächste Viertelstunde (09:45)', (await other.inputValue()) === '09:45');
    await other.fill('2500'); t('„2500“ ist ungültig: rot, Meldung, Übernehmen gesperrt', (await other.getAttribute('aria-invalid')) === 'true' && (await pk.getByText(/Keine gültige Uhrzeit/).count()) === 1 && await pk.getByRole('button', { name: 'Übernehmen' }).isDisabled());
    await other.fill(''); t('leeres Feld: zurück zum Vorschlag von vorher (17:00)', (await pk.getByRole('button', { name: '17:00', exact: true }).getAttribute('aria-pressed')) === 'true');
    await other.fill('1430'); await other.press('Enter'); await p.waitForTimeout(800);
    t('Enter im Feld übernimmt übermorgen 14:30', (await due()) === new Date(md.getFullYear(), md.getMonth(), md.getDate(), 14, 30).toISOString(), String(await due()));
    await field.click(); t('nicht vorgeschlagene Uhrzeit steht beim Öffnen in „Andere“', (await other.inputValue()) === '14:30');
    // Regression: Eintippen und direkt „Übernehmen“ klicken (der Hinweis darf dabei nicht verschwinden, sonst springt der Knopf weg und der Klick geht verloren)
    const ok0 = await pk.getByRole('button', { name: 'Übernehmen' }).boundingBox(); await other.fill('1545'); await other.focus();
    const ok1 = await pk.getByRole('button', { name: 'Übernehmen' }).boundingBox(); await pk.getByRole('button', { name: 'Übernehmen' }).click(); await p.waitForTimeout(800);
    t('Eintippen, dann „Übernehmen“ klicken: Knopf bleibt stehen (± 4 px, früher sprang er eine Zeile) und speichert 15:45', Math.abs(ok0.y - ok1.y) < 4 && (await pk.count()) === 0 && (await due()) === new Date(md.getFullYear(), md.getMonth(), md.getDate(), 15, 45).toISOString(), `${ok0.y}/${ok1.y} ${await due()}`);
    await field.click();
    // Monat blättern per Knopf
    const c1 = await pk.locator('h3').innerText(); await pk.getByRole('button', { name: 'Nächster Monat' }).click();
    t('„Nächster Monat“ blättert', (await pk.locator('h3').innerText()) !== c1);
    await pk.getByRole('button', { name: 'Entfernen', exact: true }).click(); await p.waitForTimeout(800);
    t('„Entfernen“ entfernt die Fälligkeit', (await due()) === null);
    // ohne Fälligkeit
    await field.click(); await p.waitForTimeout(100);
    t('ohne Fälligkeit: Fokus auf heute, kein Tag gewählt, Übernehmen gesperrt, 12:00 vorgewählt, kein „Entfernen“', (await focusedDay(p)) === key(day(0)) && (await pk.locator('[data-day][aria-pressed=true]').count()) === 0 && await pk.getByRole('button', { name: 'Übernehmen' }).isDisabled() && (await pk.getByRole('button', { name: '12:00', exact: true }).getAttribute('aria-pressed')) === 'true' && (await pk.getByRole('button', { name: 'Entfernen', exact: true }).count()) === 0);
    await pk.locator(`[data-day="${key(day(3))}"]`).click(); await pk.getByRole('button', { name: 'Übernehmen' }).click(); await p.waitForTimeout(800);
    t('… Tag wählen + Übernehmen: 12:00', (await due()) === day(3, 12).toISOString(), String(await due()));
    await ctx.close();
  }

  console.log('== Handy');
  for (const scheme of ['light', 'dark']) {
    const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', colorScheme: scheme, ...phone }); const p = await ctx.newPage();
    const S = scheme === 'light' ? 'hell' : 'dunkel';
    await setDue(day(5, 13, 15).toISOString());
    const dlg = await openCard(p), field = dlg.getByRole('button', { name: /^Fälligkeit:/ });
    await field.tap(); const pk = picker(p); await p.waitForTimeout(400);
    const bb = await pk.boundingBox();
    t(`${S}: Sheet unten über die volle Breite`, bb.x === 0 && Math.round(bb.width) === 390 && Math.abs(bb.y + bb.height - 844) < 2, JSON.stringify(bb));
    const small = await pk.evaluate(e => [...e.querySelectorAll('button, label')].map(x => [x.textContent.trim() || x.getAttribute('aria-label'), x.getBoundingClientRect()]).filter(([, r]) => r.height < 44 || r.width < 44).map(([n, r]) => `${n} ${Math.round(r.width)}×${Math.round(r.height)}`));
    t(`${S}: alle Ziele mindestens 44 px`, !small.length, small.join(', '));
    t(`${S}: kein „Abbrechen“ (× und Tipp daneben)`, (await pk.getByRole('button', { name: 'Abbrechen' }).count()) === 0);
    await p.screenshot({ path: `shots/datepicker-handy-${scheme}.png` });
    const v = await axe(p); t(`${S}: axe mit offenem Sheet: 0 Verstöße ${v}`, !v);
    if (scheme === 'dark') { await ctx.close(); continue; }
    await p.touchscreen.tap(200, 60); await p.waitForTimeout(400);
    t('Tipp daneben schließt nur das Sheet', (await pk.count()) === 0 && (await dlg.count()) === 1);
    await field.tap(); await p.waitForTimeout(300); await p.goBack(); await p.waitForTimeout(500);
    t('Zurück-Taste schließt nur das Sheet, Karte bleibt offen', (await pk.count()) === 0 && (await dlg.count()) === 1);
    await field.tap(); await pk.getByLabel('Andere Uhrzeit').tap();
    t('„Andere“: Ziffernblock (inputmode numeric)', (await pk.getByLabel('Andere Uhrzeit').getAttribute('inputmode')) === 'numeric');
    await pk.getByLabel('Andere Uhrzeit').fill('845'); await pk.getByRole('button', { name: 'Übernehmen' }).tap(); await p.waitForTimeout(800);
    t('Übernehmen speichert 08:45 am gewählten Tag', (await due()) === day(5, 8, 45).toISOString(), String(await due()));
    // Zeiteinträge: keine Tage nach heute, Schnellwahl Heute/Gestern
    await a.post(`/api/cards/${card.id}/time-entries`, { data: { startedAt: day(-40, 10).toISOString(), endedAt: day(-40, 11).toISOString() } }).catch(() => {});
    await ctx.close();
  }

  console.log('== Zeiteinträge');
  { const pr = (await a.get(`/api/boards/${bid}`).then(j)).projectId; await a.patch(`/api/projects/${pr}`, { data: { timeTracking: true } }); }
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1280, height: 860 } }); await ctx.addInitScript(() => localStorage.setItem('pinak.timeOpen', '1')); const p = await ctx.newPage();
  const dlg = await openCard(p);
  await dlg.getByRole('button', { name: '+ Zeit nachtragen' }).click();
  await dlg.getByRole('button', { name: /^Beginn:/ }).click(); const pk = picker(p, 'Beginn');
  t('Beginn: Schnellwahl Heute und Gestern', JSON.stringify(await pk.getByRole('group', { name: 'Schnellwahl' }).getByRole('button').evaluateAll(bs => bs.map(x => x.firstChild.textContent))) === '["Heute","Gestern"]');
  t('… morgen ist gesperrt, heute nicht', await pk.locator(`[data-day="${key(day(1))}"]`).isDisabled() && !(await pk.locator(`[data-day="${key(day(0))}"]`).isDisabled()));
  t('… kein „Entfernen“', (await pk.getByRole('button', { name: 'Entfernen', exact: true }).count()) === 0);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  t('Esc schließt nur die Auswahl, das Formular bleibt', (await pk.count()) === 0 && (await dlg.getByRole('button', { name: 'Eintragen' }).count()) === 1);
  const v = await axe(p); t(`axe Formular: 0 Verstöße ${v}`, !v);
  await ctx.close();
} finally {
  await a.delete(`/api/boards/${bid}`);
  await b.close();
}
console.log(fails ? `${fails} Fehler` : 'alles ok'); process.exit(fails ? 1 : 0);
