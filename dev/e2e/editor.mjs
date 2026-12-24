// Editor der Beschreibung: Werkzeugleiste (Rückgängig/Wiederholen, Codeblock, Trennlinie, Ein-/Ausrücken, Strg+K), Tastenkürzel in den Hinweisen, Leiste bleibt beim Scrollen oben, Touch-Ziele am Handy
import { launch, BASE, api } from './lib.mjs';
const a = await api('alice.json'); const board = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4'); const id = board.id;
const lists = (await (await a.get(`/api/boards/${id}`)).json()).lists;
const c = await (await a.post(`/api/lists/${lists[0].id}/cards`, { data: { title: 'Editor-Test' } })).json();
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const desc = async () => { const j = await (await a.get(`/api/cards/${c.id}`)).json(); return (j.card ?? j).description ?? ""; };
const run = async (name, vp) => {
  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: vp, hasTouch: vp.width < 640 }); const p = await ctx.newPage();
  await p.goto(`${BASE}/b/${id}?karte=${c.id}`); await p.waitForSelector('.rte'); await p.waitForTimeout(800);
  const tb = p.getByRole('toolbar', { name: 'Formatierung', exact: true }), btn = n => tb.getByRole('button', { name: n, exact: true }), ed = p.locator('.rte');
  await ed.click();
  t(`${name}: Rückgängig/Wiederholen anfangs gesperrt`, await btn('Rückgängig').isDisabled() && await btn('Wiederholen').isDisabled());
  await p.keyboard.type('Eins'); await p.waitForTimeout(100);
  t(`${name}: Rückgängig nach Eingabe aktiv`, await btn('Rückgängig').isEnabled());
  await btn('Rückgängig').click(); await p.waitForTimeout(100);
  t(`${name}: Rückgängig nimmt Eingabe zurück, Wiederholen wird aktiv`, (await ed.innerText()).trim() === '' && await btn('Wiederholen').isEnabled());
  await btn('Wiederholen').click(); t(`${name}: Wiederholen stellt wieder her`, (await ed.innerText()).includes('Eins'));
  t(`${name}: Hinweis nennt Tastenkürzel`, /Fett \((Strg|⌘) \+ B\)/.test(await btn('Fett').getAttribute('title')));
  t(`${name}: Ein-/Ausrücken nur in Listen`, (await btn('Einrücken').count()) === 0);
  await btn('Aufzählung').click(); await p.keyboard.press('Enter'); await p.keyboard.type('Zwei');
  t(`${name}: in Liste erscheinen Ein-/Ausrücken`, await btn('Einrücken').isVisible() && await btn('Ausrücken').isVisible());
  await btn('Einrücken').click(); t(`${name}: Einrücken erzeugt verschachtelte Liste`, (await ed.locator('ul ul').count()) === 1);
  await btn('Ausrücken').click(); t(`${name}: Ausrücken hebt sie auf`, (await ed.locator('ul ul').count()) === 0);
  await p.keyboard.press('Enter'); await p.keyboard.press('Enter'); await p.keyboard.type('Code');
  await btn('Codeblock').click(); t(`${name}: Codeblock`, (await ed.locator('pre').count()) === 1 && await btn('Codeblock').getAttribute('aria-pressed') === 'true');
  await btn('Trennlinie').click(); t(`${name}: Trennlinie`, (await ed.locator('hr').count()) === 1);
  // Knöpfe Überschrift 1 bis 3, gespeichert als h3 bis h5 (vorher hießen die Knöpfe 3 bis 5)
  t(`${name}: Überschriften-Knöpfe 1 bis 3`, (await btn('Überschrift 4').count()) === 0 && (await Promise.all([1, 2, 3].map(n => btn(`Überschrift ${n}`).count()))).every(n => n === 1));
  await p.keyboard.press('Enter'); for (const n of [1, 2, 3]) { await btn(`Überschrift ${n}`).click(); await p.keyboard.type('Titel' + n); t(`${name}: Überschrift ${n} = h${n + 2}`, (await ed.locator('h' + (n + 2)).count()) === 1 && await btn(`Überschrift ${n}`).getAttribute('aria-pressed') === 'true'); await p.keyboard.press('Enter'); await btn(`Überschrift ${n}`).click(); }
  await p.keyboard.type('Ende'); await p.keyboard.press('Control+k'); await p.waitForTimeout(300);
  t(`${name}: Strg+K öffnet den Link-Dialog`, (await p.getByText('Link-Adresse').count()) === 1);
  await p.keyboard.press('Escape'); await p.waitForTimeout(200);
  if (vp.width >= 640) { const h = await btn('Fett').boundingBox(); t(`${name}: Knopfgröße Desktop kompakt`, h.height < 44); }
  else { const h = await btn('Fett').boundingBox(); t(`${name}: Touch-Ziel mindestens 44 px`, h.width >= 44 && h.height >= 44, JSON.stringify(h)); }
  // lange Beschreibung: Leiste bleibt sichtbar
  await ed.click(); await p.keyboard.press('Control+End'); await tb.locator('[aria-label="Überschrift 3"][aria-pressed=true]').waitFor(); /* Editor hat den Cursor übernommen (letzte Zeile ist Überschrift 3 = h5) */ for (let i = 0; i < 40; i++) { await p.keyboard.press('Enter'); await p.keyboard.type('Zeile ' + i); }
  await p.waitForTimeout(300);
  const sc = await p.evaluate(() => { const e = document.querySelector('.rte'); let n = e.parentElement; while (n && !(n.scrollHeight > n.clientHeight + 5 && /auto|scroll/.test(getComputedStyle(n).overflowY))) n = n.parentElement; if (n) n.scrollTop += e.getBoundingClientRect().bottom - n.getBoundingClientRect().bottom + 8; return !!n; }); // bis zum Ende der Beschreibung (darunter folgen weitere Bereiche, die Kommentare)
  await p.waitForTimeout(300);
  const top = await tb.boundingBox(); t(`${name}: Leiste bleibt beim Scrollen sichtbar`, sc && top && top.y >= 0 && top.y < 300, JSON.stringify(top));
  await p.waitForTimeout(1500); await ed.evaluate(e => e.blur()); await p.waitForTimeout(1200);
  const d = await desc(); t(`${name}: Beschreibung gespeichert (Liste, Codeblock, Linie)`, /<ul>/.test(d) && /<pre>/.test(d) && /<hr/.test(d) && /<h3>Titel1/.test(d) && /<h4>Titel2/.test(d) && /<h5>Titel3/.test(d), d.slice(0, 400));
  await a.patch(`/api/cards/${c.id}`, { data: { description: '' } });
  await ctx.close();
};
await run('Desktop', { width: 1440, height: 900 });
await run('Handy', { width: 390, height: 780 });
await b.close(); await a.delete(`/api/cards/${c.id}`);
console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
