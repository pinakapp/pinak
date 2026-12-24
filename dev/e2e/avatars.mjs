// Avatar-Farben: pro Person fest und in allen Projekten/Boards gleich, lesbare Initialen, stabil bei Austritt/Einladung
import { launch, BASE, api, login, projectOf } from './lib.mjs';
const a = await api('alice.json');
const j = async r => { if (!r.ok()) throw new Error(`${r.url()} ${r.status()}`); return r.status() === 204 ? null : r.json(); };
const b = await launch(); let fails = 0; const t = (n, ok, x = '') => { console.log(ok ? '  ok  ' : '  FAIL', n, ok ? '' : x); if (!ok) fails++; };
const names = ['bob', 'carol', 'dave', 'erin', 'frank', 'gina', 'hank'];
for (const n of names) { const { ctx } = await login(b, n); await ctx.close(); }
const made = { boards: [], projects: [] };
const add = (id, n, role = 'editor') => a.post(`/api/boards/${id}/members`, { data: { email: `${n}@test.local`, role } }).then(j);
try {
  const b1 = await a.post('/api/boards', { data: { name: 'Farben-Test 1', projectId: await projectOf(a) } }).then(j); made.boards.push(b1.id);
  const p2 = await a.post('/api/projects', { data: { name: 'Farben-Projekt' } }).then(j); made.projects.push(p2.id);
  const b2 = await a.post('/api/boards', { data: { name: 'Farben-Test 2', projectId: p2.id } }).then(j); made.boards.push(b2.id);
  for (const n of names) await add(b1.id, n);
  for (const n of ['hank', 'carol', 'bob', 'erin']) await add(b2.id, n); // andere Reihenfolge, andere Auswahl
  const byName = async id => Object.fromEntries((await a.get(`/api/boards/${id}`).then(j)).members.map(m => [m.name.toLowerCase(), m.color]));
  const c1 = await byName(b1.id), c2 = await byName(b2.id);
  t('alle Mitglieder haben eine Farbposition (0 bis 15)', Object.values(c1).every(v => Number.isInteger(v) && v >= 0 && v < 16), JSON.stringify(c1));
  t('dieselbe Person hat in beiden Projekten dieselbe Position', Object.keys(c2).every(k => c2[k] === c1[k]), JSON.stringify([c1, c2]));
  const me = await a.get('/api/me').then(j); t('/api/me liefert dieselbe Position wie die Mitgliederliste', me.color === c1.alice, `${me.color} ${c1.alice}`);

  const ctx = await b.newContext({ storageState: 'alice.json', locale: 'de-AT', viewport: { width: 1440, height: 900 } }); const p = await ctx.newPage();
  const av = async id => { await p.goto(`${BASE}/b/${id}`); await p.waitForTimeout(1500); await p.getByRole('button', { name: /^Mitglieder \(/ }).click(); await p.waitForTimeout(700);
    return p.evaluate(() => [...document.querySelectorAll('[role=dialog][aria-modal=true] ul > li span[title]')].map(e => { const s = getComputedStyle(e); return { name: e.title.toLowerCase(), bg: s.backgroundColor, fg: s.color }; })); };
  const lumOf = c => { const [r, g, bl] = c.match(/\d+/g).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * bl; };
  const ratio = (x, y) => { const l1 = lumOf(x), l2 = lumOf(y); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  const l1 = await av(b1.id); await p.screenshot({ path: 'shots/avatars.png' });
  const l2 = await av(b2.id);
  const bg1 = Object.fromEntries(l1.map(x => [x.name, x.bg]));
  t('8 Avatare in Board 1, 5 in Board 2', l1.length === 8 && l2.length === 5, `${l1.length}/${l2.length}`);
  t('angezeigte Farbe derselben Person ist in beiden Projekten gleich', l2.length > 0 && l2.every(x => bg1[x.name] === x.bg), JSON.stringify([l1, l2].map(l => l.map(x => [x.name, x.bg]))));
  t('Initialen auf jeder Farbe mit Kontrast ≥ 4,5:1', [...l1, ...l2].every(x => ratio(x.bg, x.fg) >= 4.5), JSON.stringify(l1.map(x => [x.name, ratio(x.bg, x.fg).toFixed(1)])));

  const carol = (await a.get(`/api/boards/${b1.id}`).then(j)).members.find(m => m.name.toLowerCase() === 'carol');
  await a.delete(`/api/boards/${b1.id}/members/${carol.userId}`).then(j);
  const after = await byName(b1.id); t('Austritt von carol ändert die Farben der anderen nicht', Object.keys(after).every(k => after[k] === c1[k]) && !('carol' in after), JSON.stringify(after));
  await add(b1.id, 'carol', 'viewer');
  t('carol hat beim Zurückkommen dieselbe Farbe', (await byName(b1.id)).carol === c1.carol);
  t('carols Farbe im zweiten Projekt blieb unverändert', (await byName(b2.id)).carol === c1.carol);
  const l3 = await av(b1.id); t('Farben nach Neuladen unverändert', l3.every(x => bg1[x.name] === x.bg));
  await ctx.close();
} finally {
  for (const id of made.boards) await a.delete(`/api/boards/${id}`).catch(() => {});
  for (const id of made.projects) await a.delete(`/api/projects/${id}`).catch(() => {});
  await b.close();
}
console.log(fails ? `${fails} FEHLER` : 'alles ok'); process.exit(fails ? 1 : 0);
