// Kalenderansicht je Board: Umschalter Board | Kalender (nur auf dem Gerät), Monat mit Ziehen (Fälligkeit setzen/verschieben, Uhrzeit bleibt, Rückgängig),
// Agenda, Filter, Karte öffnen, Handy (Agenda, Knopf 44 px), Dunkel, Barrierefreiheit
import { launch, BASE, api } from './lib.mjs';
import { AxeBuilder } from '@axe-core/playwright';
const a = await api('alice.json');
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const axe = async (p, n) => { const r = await new AxeBuilder({ page: p }).analyze(); t(`${n}: Barrierefreiheit 0 Verstöße`, r.violations.length === 0, r.violations.map(v => v.id + '×' + v.nodes.length).join(', ')); };
const board = (await (await a.get('/api/boards')).json()).find(x => x.name === 'Produkt-Launch Q4');
const detail = await (await a.get(`/api/boards/${board.id}`)).json(), list = detail.lists[0];
const now = new Date(), y = now.getFullYear(), m = now.getMonth(), early = now.getDate() <= 15;
const dA = early ? 20 : 5, dB = early ? 23 : 8; // Zieltage im laufenden Monat, nicht heute
const due0 = new Date(y, m, dA, 14, 30).toISOString();
const mk = async (title, due) => { const c = await (await a.post(`/api/lists/${list.id}/cards`, { data: { title } })).json(); if (due) await a.patch(`/api/cards/${c.id}`, { data: { due } }); return c.id; };
const card = async id => (await (await a.get(`/api/cards/${id}`)).json()).card;
const C1 = await mk('Kal-Test mit Datum', due0), C2 = await mk('Kal-Test ohne Datum');
const open = async (dev = {}) => { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 }, ...dev }); const p = await ctx.newPage(); await p.goto(`${BASE}/b/${board.id}`); await p.waitForTimeout(1800); return { ctx, p }; };
const drag = async (p, from, to) => { const f = await from.boundingBox(), g = await to.boundingBox(); await p.mouse.move(f.x + 20, f.y + f.height / 2); await p.mouse.down(); await p.mouse.move(f.x + 40, f.y + 20, { steps: 4 }); await p.mouse.move(g.x + g.width / 2, g.y + g.height / 2, { steps: 12 }); await p.mouse.up(); await p.waitForTimeout(900); };
const dayCell = (p, d) => p.getByRole('group', { name: new RegExp(`^\\w+, ${d}\\. ${new Date(y, m, d).toLocaleDateString('de-AT', { month: 'long' })}`) });
try {
  console.log('== Desktop: Umschalten');
  let { ctx, p } = await open();
  const bBtn = p.getByRole('button', { name: 'Board', exact: true }), kBtn = p.getByRole('button', { name: 'Kalender', exact: true });
  t('Umschalter Board | Kalender, Board gewählt', await bBtn.getAttribute('aria-pressed') === 'true' && await kBtn.getAttribute('aria-pressed') === 'false');
  await kBtn.click(); await p.waitForTimeout(700);
  const cal = p.getByRole('region', { name: 'Kalender' });
  t('Kalender erscheint, Listen nicht mehr', await cal.count() === 1 && await p.locator('section[data-list]').count() === 0 && await kBtn.getAttribute('aria-pressed') === 'true');
  t('Monat mit Titel des laufenden Monats', await cal.getByRole('heading', { name: new Date(y, m, 1).toLocaleDateString('de-AT', { month: 'long', year: 'numeric' }) }).count() === 1);
  t('heute ist markiert (aria-current)', await p.locator('[aria-current="date"]').count() === 1 && /heute/.test(await p.locator('[aria-current="date"]').getAttribute('aria-label')));
  const dated = detail.cards.filter(c => c.due && new Date(c.due).getMonth() === m && new Date(c.due).getFullYear() === y).length + 1;
  // nur Tage des laufenden Monats (das Raster zeigt auch Tage der Nachbarmonate; der Seed setzt Fälligkeiten relativ zu heute, gegen Monatsende auch in den nächsten Monat)
  const mon = `[data-day^="${y}-${String(m + 1).padStart(2, '0')}-"]`;
  const inGrid = async () => (await cal.locator(`${mon} button:not([data-more])`).count()) + (await cal.locator(`${mon} [data-more]`).evaluateAll(bs => bs.reduce((n, b) => n + parseInt(b.textContent.replace(/\D+/, '')), 0)));
  t('alle Karten mit Fälligkeit im Monat stehen im Raster (sichtbar oder „+ n weitere“)', await inGrid() === dated, `${await inGrid()} statt ${dated}`);
  t('Karte ohne Fälligkeit steht rechts', await p.getByRole('complementary', { name: /Ohne Fälligkeit/ }).getByRole('button', { name: /^Kal-Test ohne Datum/ }).count() === 1);
  await axe(p, 'Monat');
  await p.screenshot({ path: 'shots/calview-monat.png' });
  await p.reload(); await p.waitForTimeout(1800);
  t('Kalender bleibt nach dem Neuladen (nur dieses Gerät)', await p.getByRole('region', { name: 'Kalender' }).count() === 1);

  console.log('== Ziehen');
  await drag(p, p.getByRole('button', { name: /^Kal-Test ohne Datum/ }), dayCell(p, dB));
  let c2 = await card(C2);
  t('Karte ohne Fälligkeit auf einen Tag ziehen: fällig an diesem Tag um 12:00', c2.due && new Date(c2.due).getDate() === dB && new Date(c2.due).getHours() === 12, c2.due);
  t('… Meldung mit „Rückgängig“', await p.getByRole('button', { name: 'Rückgängig' }).count() >= 1);
  await p.getByRole('button', { name: 'Rückgängig' }).last().click(); await p.waitForTimeout(900);
  c2 = await card(C2); t('„Rückgängig“ entfernt die Fälligkeit wieder', c2.due === null, c2.due);
  await drag(p, dayCell(p, dA).getByRole('button', { name: /^Kal-Test mit Datum/ }), dayCell(p, dB));
  const c1 = await card(C1);
  t('Karte auf einen anderen Tag ziehen: Uhrzeit bleibt (14:30)', new Date(c1.due).getDate() === dB && new Date(c1.due).getHours() === 14 && new Date(c1.due).getMinutes() === 30, c1.due);
  t('… erscheint dort', await dayCell(p, dB).getByRole('button', { name: /^Kal-Test mit Datum\s*,\s*14:30/ }).count() === 1);

  console.log('== Monat wechseln, Karte öffnen, Filter');
  await p.getByRole('button', { name: 'Nächster Monat' }).click(); await p.waitForTimeout(300);
  t('Nächster Monat', await p.getByRole('heading', { name: new Date(y, m + 1, 1).toLocaleDateString('de-AT', { month: 'long', year: 'numeric' }) }).count() === 1);
  await p.getByRole('button', { name: 'Heute' }).click(); await p.waitForTimeout(300);
  await dayCell(p, dB).getByRole('button', { name: /^Kal-Test mit Datum/ }).click(); await p.waitForTimeout(900);
  t('Klick öffnet die Karte', /Kal-Test mit Datum/.test(await p.getByRole('dialog').first().innerText()));
  await p.keyboard.press('Escape'); await p.waitForTimeout(500);
  await p.keyboard.press('/'); await p.waitForTimeout(400); await p.keyboard.type('Kal-Test'); await p.waitForTimeout(500); await p.keyboard.press('Escape'); await p.waitForTimeout(400);
  t('Filter gilt auch im Kalender', await p.getByRole('region', { name: 'Kalender' }).locator('[data-day] button').count() === 1);
  await p.keyboard.press('/'); await p.waitForTimeout(300); await p.keyboard.press('Control+a'); await p.keyboard.press('Backspace'); await p.waitForTimeout(400); await p.keyboard.press('Escape'); await p.waitForTimeout(300);

  console.log('== Agenda');
  await p.getByRole('button', { name: 'Agenda' }).click(); await p.waitForTimeout(500);
  t('Agenda: Tag mit der Karte als Überschrift, Karte darunter', await p.getByRole('heading', { name: new RegExp(`${dB}\\. ${new Date(y, m, dB).toLocaleDateString('de-AT', { month: 'long' })}`) }).count() >= 1 || !early);
  t('… „Ohne Fälligkeit“ eingeklappt', await p.getByRole('button', { name: /^Ohne Fälligkeit \(\d+\)$/ }).getAttribute('aria-expanded') === 'false');
  await axe(p, 'Agenda');
  await p.getByRole('button', { name: 'Board', exact: true }).click(); await p.waitForTimeout(800);
  t('zurück zum Board: Listen wieder da', await p.locator('section[data-list]').count() > 0 && await p.getByRole('region', { name: 'Kalender' }).count() === 0);
  await ctx.close();

  console.log('== Dunkel');
  ({ ctx, p } = await open({ colorScheme: 'dark' }));
  await p.getByRole('button', { name: 'Kalender', exact: true }).click(); await p.waitForTimeout(700);
  await axe(p, 'Monat dunkel');
  await ctx.close();

  console.log('== Erledigt, Nachbarmonat');
  const C3 = await mk('Kal-Test erledigt', new Date(y, m, dA, 9).toISOString()); await a.patch(`/api/cards/${C3}`, { data: { dueDone: true } });
  try {
    ({ ctx, p } = await open());
    await p.getByRole('button', { name: 'Kalender', exact: true }).click(); await p.waitForTimeout(700);
    const done = dayCell(p, dA).getByRole('button', { name: /^Kal-Test erledigt/ });
    t('erledigt: nicht durchgestrichen, mit Häkchen, grau statt grün', await done.evaluate(b => !b.innerHTML.includes('line-through') && !!b.querySelector('svg') && !/green/.test(b.className) && /zinc-600/.test(b.className)));
    const outBg = await p.locator('[data-day]').first().evaluate(e => getComputedStyle(e).backgroundColor);
    t('Nachbarmonat ohne Fläche (Monatstage weiß)', /rgba\(0, 0, 0, 0\)|transparent/.test(outBg) || (new Date(y, m, 1).getDay() === 1), outBg);
    const weOk = await p.locator('[data-day]').evaluateAll(cs => { const bg = e => getComputedStyle(e).backgroundColor; const inM = cs.filter(c => !/ring-inset/.test(c.className) && c.getAttribute('aria-current') !== 'date');
      const we = inM.filter(c => [0, 6].includes(new Date(c.dataset.day + 'T12:00').getDay())), wk = inM.filter(c => ![0, 6].includes(new Date(c.dataset.day + 'T12:00').getDay()));
      return we.length > 0 && we.every(c => bg(c) === bg(we[0])) && wk.every(c => bg(c) !== bg(we[0])); });
    t('Wochenende (Sa/So) im Monat mit eigener Fläche, Wochentage nicht', weOk);
    await axe(p, 'Monat mit erledigtem Termin');
    await ctx.close();
  } finally { await a.delete(`/api/cards/${C3}`); }

  console.log('== Viele Karten an einem Tag, schmale Fenster');
  // Tag ohne andere Karten (die Beispieldaten liegen relativ zu heute und können auf jeden festen Tag fallen), nicht heute und nicht die Zieltage oben
  const busy = new Set((await (await a.get(`/api/boards/${board.id}`)).json()).cards.filter(c => c.due).map(c => { const d = new Date(c.due); return d.getFullYear() === y && d.getMonth() === m ? d.getDate() : 0; }));
  const dM = (early ? [26, 25, 27, 24, 28] : [12, 11, 13, 10, 14]).find(d => !busy.has(d) && d !== now.getDate() && d !== dA && d !== dB), many = [];
  for (let i = 0; i < 8; i++) many.push(await mk(`Kal-Viele ${i + 1}`, new Date(y, m, dM, 8 + i).toISOString()));
  try {
    ({ ctx, p } = await open());
    await p.getByRole('button', { name: 'Kalender', exact: true }).click(); await p.waitForTimeout(700);
    const cell = dayCell(p, dM), moreBtn = cell.locator('[data-more]');
    const seen = await cell.getByRole('button', { name: /^Kal-Viele/ }).count(), n = parseInt((await moreBtn.innerText()).replace(/\D+/, ''));
    t('Zelle zeigt einen Teil und „+ n weitere“, zusammen alle 8', seen >= 1 && seen < 8 && seen + n === 8, `${seen} + ${n}`);
    t('… nichts läuft unsichtbar aus der Zelle', await cell.evaluate(c => [...c.querySelectorAll('button')].every(b => b.getBoundingClientRect().bottom <= c.getBoundingClientRect().bottom + 1)));
    t('… Name nennt den Tag', /weitere Karten am \w+, \d+\./.test(await moreBtn.innerText().then(() => moreBtn.evaluate(b => b.textContent))));
    await moreBtn.click(); await p.waitForTimeout(300);
    const dlgMore = p.getByRole('dialog', { name: /^Alle Karten am / });
    t('„+ n weitere“ öffnet alle Karten des Tages, Fokus darin', await dlgMore.getByRole('button', { name: /^Kal-Viele/ }).count() === 8 && await moreBtn.getAttribute('aria-expanded') === 'true' && await dlgMore.evaluate(d => d.contains(document.activeElement)));
    await axe(p, '+ n weitere offen');
    await p.screenshot({ path: 'shots/calview-weitere.png' });
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    t('Esc schließt, Fokus zurück auf „+ n weitere“', await dlgMore.count() === 0 && await moreBtn.evaluate(b => b === document.activeElement));
    await moreBtn.click(); await p.waitForTimeout(300);
    await drag(p, dlgMore.getByRole('button', { name: /^Kal-Viele 8/ }), dayCell(p, dA));
    t('aus „+ n weitere“ auf einen anderen Tag ziehen: Tag geändert, Uhrzeit bleibt', await card(many[7]).then(c => new Date(c.due).getDate() === dA && new Date(c.due).getHours() === 15));
    await p.getByRole('button', { name: 'Rückgängig' }).last().click(); await p.waitForTimeout(600);
    await ctx.close();

    ({ ctx, p } = await open({ viewport: { width: 1024, height: 768 } }));
    await p.getByRole('button', { name: 'Kalender', exact: true }).click(); await p.waitForTimeout(700);
    const sideBtn = p.getByRole('button', { name: /^Ohne Fälligkeit \d+$/ });
    t('1024 px: „Ohne Fälligkeit“ als Knopf statt Spalte', await sideBtn.count() === 1 && await p.getByRole('complementary', { name: /Ohne Fälligkeit/ }).count() === 0);
    await sideBtn.click(); await p.waitForTimeout(300);
    const side = p.getByRole('complementary', { name: /Ohne Fälligkeit/ });
    t('… öffnet das Panel (aria-expanded), Karte ohne Datum darin', await sideBtn.getAttribute('aria-expanded') === 'true' && await side.getByRole('button', { name: /^Kal-Test ohne Datum/ }).count() === 1);
    await axe(p, '1024 Panel offen');
    await p.keyboard.press('Escape'); await p.waitForTimeout(300);
    t('… Esc schließt, Fokus zurück auf den Knopf', await side.count() === 0 && await sideBtn.evaluate(b => b === document.activeElement));
    await sideBtn.click(); await p.waitForTimeout(300);
    await drag(p, side.getByRole('button', { name: /^Kal-Test ohne Datum/ }), dayCell(p, dB));
    t('… aus dem Panel auf einen Tag ziehen setzt die Fälligkeit, Panel zu', await card(C2).then(c => c.due && new Date(c.due).getDate() === dB) && await side.count() === 0);
    await a.patch(`/api/cards/${C2}`, { data: { due: null } });
    await ctx.close();

    ({ ctx, p } = await open({ viewport: { width: 800, height: 900 } }));
    await p.getByRole('button', { name: 'Kalender', exact: true }).click(); await p.waitForTimeout(700);
    t('800 px: Agenda ohne Umschalter Monat/Agenda', await p.getByRole('heading', { name: 'Fällige Karten' }).count() === 1 && await p.getByRole('button', { name: 'Monat' }).count() === 0);
    const tm = await p.getByRole('button', { name: /^Kal-Viele 1/ }).innerText();
    // ab dem 16. liegt der Tag (dM, 10.–14.) schon zurück: dann steht die Karte unter „überfällig“ mit Datum, sonst unter ihrer Tagesüberschrift nur mit Uhrzeit
    if (early) t('… unter der Tagesüberschrift nur die Uhrzeit', /08:00/.test(tm) && !/\d+\. \w+\.,/.test(tm), tm);
    else t('… überfällig: mit Datum und Uhrzeit', new RegExp(`${dM}\\. \\w+\\., 08:00`).test(tm), tm);
    await ctx.close();
  } finally { for (const id of many) await a.delete(`/api/cards/${id}`); }

  console.log('== Handy (Touch)');
  ({ ctx, p } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }));
  const mb = p.getByRole('button', { name: 'Kalender', exact: true });
  t('Kalender-Knopf ≥ 44 px in der Titelzeile', (await mb.boundingBox()).height >= 44 && await mb.getAttribute('aria-pressed') === 'false');
  await mb.tap(); await p.waitForTimeout(800);
  t('Handy zeigt die Agenda, ohne Monat und ohne Listen-Reiter', await p.getByRole('heading', { name: 'Fällige Karten' }).count() === 1 && await p.getByRole('button', { name: 'Monat' }).count() === 0 && await p.locator('section[data-list]').count() === 0);
  t('ohne horizontales Überlaufen', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  t('Einträge ≥ 44 px', (await p.getByRole('button', { name: /Kal-Test mit Datum/ }).boundingBox()).height >= 44);
  await axe(p, 'Handy');
  await p.screenshot({ path: 'shots/calview-handy.png' });
  await mb.tap(); await p.waitForTimeout(600);
  t('zurück zum Board', await p.locator('section[data-list]').count() > 0);
  await ctx.close();
} finally {
  for (const id of [C1, C2]) await a.delete(`/api/cards/${id}`);
  await b.close();
}
console.log(fails ? `\n${fails} FEHLER` : '\nalles ok'); process.exit(fails ? 1 : 0);
