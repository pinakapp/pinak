// Listenbreite-Regler: Ziehen darf das Element nicht ersetzen, nicht zurückspringen und nicht bei jedem Schritt speichern
import { launch, BASE, api } from './lib.mjs';
const a = await api('alice.json'); const id = (await (await a.get('/api/boards')).json()).find(b => b.name === 'Produkt-Launch Q4').id;
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 1000 } }); const p = await ctx.newPage();
const puts = []; p.on('request', r => { if (/\/prefs$/.test(r.url()) && r.method() === 'PUT') puts.push(r.postData()); });
try {
  await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500); await p.getByRole('button', { name: 'Board verwalten' }).click(); await p.getByRole('tab', { name: 'Darstellung' }).click(); await p.waitForTimeout(600);
  const sl = p.getByRole('slider', { name: 'Listenbreite' }); await sl.evaluate(e => { e.dataset.mark = 'ursprung'; }); await sl.scrollIntoViewIfNeeded(); await p.waitForTimeout(300); // liegt unter den eigenen Farben
  const box = await sl.boundingBox(); const y = box.y + box.height / 2; const frac = v => box.x + 10 + (box.width - 20) * ((v - 220) / 260);
  const vals = []; await p.mouse.move(frac(288), y); await p.mouse.down();
  for (let v = 288; v <= 440; v += 4) { await p.mouse.move(frac(v), y); await p.waitForTimeout(40); vals.push(+(await sl.inputValue())); }
  await p.waitForTimeout(700);          // Pause mitten im Ziehen (früher löste das das Speichern und den Rücksprung aus)
  for (let v = 440; v >= 380; v -= 4) { await p.mouse.move(frac(v), y); await p.waitForTimeout(40); vals.push(+(await sl.inputValue())); }
  await p.mouse.up(); await p.waitForTimeout(900);
  t('derselbe Regler bleibt beim Ziehen im DOM (wird nicht ersetzt)', await sl.evaluate(e => e.dataset.mark === 'ursprung'));
  const hoch = vals.slice(0, 39), runter = vals.slice(39);
  t('Wert steigt gleichmäßig, ohne Rücksprung', hoch.every((v, i) => i === 0 || v >= hoch[i - 1]) && hoch.at(-1) >= 430, hoch.join(','));
  t('Wert sinkt danach gleichmäßig', runter.every((v, i) => i === 0 || v <= runter[i - 1]), runter.join(','));
  t('wenige Speicheranfragen statt einer pro Schritt (≤ 3)', puts.length <= 3 && puts.length >= 1, `${puts.length}: ${puts.join(' ')}`);
  const saved = (await (await a.get(`/api/boards/${id}`)).json()).prefs.listWidth; t('letzter Wert wurde gespeichert', Math.abs(saved - vals.at(-1)) <= 4, `${saved} vs ${vals.at(-1)}`);
  await sl.fill('288'); await p.waitForTimeout(900);
} finally { await b.close(); }
console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
