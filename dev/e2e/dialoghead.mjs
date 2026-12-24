// Dialoge mit Reitern (Board verwalten, Mein Konto, Projekt verwalten): Kopf und Reiter stehen fest, nur der Inhalt darunter scrollt; Reiterwechsel beginnt oben; Linie unter dem Kopf nur beim Scrollen; Desktop und Handy
// Kartendialog: Titelzeile fest, „in Liste …“ nur ab 640 px im Kopf; langer Titel beim Scrollen auf zwei Zeilen gekürzt, oben ganz
import { launch, BASE, api, quiet } from './lib.mjs';
const a = await api('alice.json');
const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const mk = async viewport => { const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', reducedMotion: 'reduce', viewport, ...(viewport.width < 640 ? { isMobile: true, hasTouch: true } : {}) }); const p = await ctx.newPage(); await p.goto(`${BASE}/b/${id}`); await quiet(p); return { ctx, p }; };
// Inhalt (Elternteil des tabpanel) scrollen und prüfen, dass Überschrift und Reiter an derselben Stelle bleiben
// geprüft wird der längste Reiter (hängt vom Seed und von vorigen Tests ab)
const check = async (p, name) => {
  const dlg = p.getByRole('dialog', { name }); let best = null, most = -1;
  for (const n of await dlg.getByRole('tab').allInnerTexts()) { await dlg.getByRole('tab', { name: n }).click(); await quiet(p); const r = await dlg.getByRole('tabpanel').locator('..').evaluate(e => e.scrollHeight - e.clientHeight); if (r > most) { most = r; best = n; } }
  await dlg.getByRole('tab', { name: best }).click(); await quiet(p);
  const body = dlg.getByRole('tabpanel').locator('..');
  const pos = async () => ({ h: Math.round((await dlg.getByRole('heading').first().boundingBox()).y), r: Math.round((await dlg.getByRole('tablist').boundingBox()).y) });
  const before = await pos(), room = await body.evaluate(e => e.scrollHeight - e.clientHeight);
  t(`${name}: Inhalt ist länger als der Platz (Voraussetzung)`, room > 20, String(room));
  t(`${name}: ohne Scrollen keine Linie unter dem Kopf`, await body.evaluate(e => getComputedStyle(e.previousElementSibling).borderBottomColor) === 'rgba(0, 0, 0, 0)');
  await body.evaluate(e => e.scrollTo(0, 10000)); await p.waitForTimeout(100);
  const after = await pos();
  t(`${name}: Überschrift und Reiter bleiben beim Scrollen stehen`, before.h === after.h && before.r === after.r, JSON.stringify({ before, after }));
  t(`${name}: Reiter sichtbar (im Fenster)`, after.r >= 0);
  t(`${name}: Dialog selbst scrollt nicht`, await dlg.evaluate(e => e.scrollTop) === 0);
  t(`${name}: beim Scrollen Linie unter dem Kopf`, await body.evaluate(e => getComputedStyle(e.previousElementSibling).borderBottomColor) !== 'rgba(0, 0, 0, 0)');
  return body;
};
// Karte mit langem Titel (vier Zeilen und mehr) und langer Beschreibung, damit der Inhalt scrollt; wird am Ende gelöscht
const board = await (await a.get(`/api/boards/${id}`)).json(), list = board.lists[0].id;
const long = 'Sehr langer Titel einer Karte, der über mehrere Zeilen geht und beim Scrollen auf zwei Zeilen gekürzt wird, damit unten genug Platz bleibt '.repeat(2).trim();
const card = await (await a.post(`/api/lists/${list}/cards`, { data: { title: long } })).json();
await a.patch(`/api/cards/${card.id}`, { data: { description: '<p>Absatz</p>'.repeat(40) } });
const cardCheck = async (p, dev) => {
  await p.goto(`${BASE}/b/${id}?karte=${card.id}`); await quiet(p);
  const dlg = p.getByRole('dialog', { name: long }), body = dlg.locator('[data-scroll]'), title = dlg.getByText(long, { exact: true });
  const y = async l => Math.round((await l.boundingBox()).y), close = dlg.getByRole('button', { name: 'Schließen' }), sel = dlg.getByLabel('in Liste');
  const lh = await title.evaluate(e => parseFloat(getComputedStyle(e).lineHeight));
  const before = { c: await y(close), l: await y(sel), h: Math.round((await title.boundingBox()).height) };
  t(`Karte (${dev}): Titel oben ganz (mehr als zwei Zeilen)`, before.h > lh * 2.5, JSON.stringify({ ...before, lh }));
  t(`Karte (${dev}): Inhalt ist länger als der Platz (Voraussetzung)`, await body.evaluate(e => e.scrollHeight - e.clientHeight) > 200);
  await body.evaluate(e => e.scrollTo(0, 300)); await p.waitForTimeout(100);
  const after = { c: await y(close), l: await y(sel), h: Math.round((await title.boundingBox()).height) };
  t(`Karte (${dev}): Schließen bleibt beim Scrollen stehen`, before.c === after.c, JSON.stringify({ before, after }));
  t(`Karte (${dev}): Titel beim Scrollen höchstens zwei Zeilen`, after.h <= lh * 2 + 2, JSON.stringify({ after, lh }));
  t(`Karte (${dev}): Dialog selbst scrollt nicht`, await dlg.evaluate(e => e.scrollTop) === 0);
  if (dev === 'Handy') t('Karte (Handy): „in Liste …“ scrollt mit', after.l < before.l - 100, JSON.stringify({ before, after }));
  else t(`Karte (${dev}): „in Liste …“ bleibt im Kopf stehen`, after.l === before.l - (before.h - after.h), JSON.stringify({ before, after }));
  await body.evaluate(e => e.scrollTo(0, 0)); await p.waitForTimeout(100);
  t(`Karte (${dev}): oben wieder der ganze Titel`, Math.round((await title.boundingBox()).height) === before.h);
  await p.keyboard.press('Escape'); await quiet(p);
};
try {
  for (const [dev, vp] of [['Desktop', { width: 1280, height: 480 }], ['Handy', { width: 390, height: 844 }]]) {
    console.log(`== ${dev}`);
    const { ctx, p } = await mk(vp);
    await p.getByRole('button', { name: 'Board verwalten' }).click(); await quiet(p);
    const body = await check(p, 'Board verwalten');
    await p.getByRole('dialog', { name: 'Board verwalten' }).getByRole('tab', { selected: false }).first().click(); await quiet(p);
    t('Board verwalten: Reiterwechsel beginnt oben', await body.evaluate(e => e.scrollTop) === 0);
    await p.keyboard.press('Escape'); await quiet(p);
    await p.getByRole('button', { name: 'Hauptmenü' }).click(); await p.waitForTimeout(400);
    await p.getByRole('button', { name: /^Mein Konto:/ }).click(); await quiet(p);
    await check(p, 'Mein Konto');
    await p.keyboard.press('Escape'); await quiet(p);
    await cardCheck(p, dev);
    await ctx.close();
  }
} finally { await a.delete(`/api/cards/${card.id}`); await b.close(); await a.dispose(); }
console.log(fails ? `${fails} Fehler` : 'alles ok'); process.exit(fails ? 1 : 0);
