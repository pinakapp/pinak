import { launch, login, api } from './lib.mjs';
const b = await launch();
const A = await login(b, 'alice'); await A.ctx.storageState({ path: 'alice.json' });
const B = await login(b, 'bob');   await B.ctx.storageState({ path: 'bob.json' });
const a = await api('alice.json'); const bobApi = await api('bob.json');
const j = async (r) => { if (!r.ok()) throw new Error(`${r.url()} ${r.status()} ${await r.text()}`); return r.status() === 204 ? null : r.json(); };
const P = (p, d) => a.post('/api' + p, { data: d }).then(j), PA = (p, d) => a.patch('/api' + p, { data: d }).then(j), PU = (p) => a.put('/api' + p).then(j), G = (p) => a.get('/api' + p).then(j);
const me = await G('/me'), bob = await bobApi.get('/api/me').then(j);
const prj = await P('/projects', { name: 'Produkt' }); // alice leitet es und ist damit in allen seinen Boards
await PA('/projects/' + prj.id, { timeTracking: true }); // neue Projekte starten ohne Zeiterfassung; die Beispieldaten und Tests brauchen sie
const board = await P('/boards', { name: 'Produkt-Launch Q4', projectId: prj.id });
let d = await G('/boards/' + board.id);
const [todo, doing, done] = d.lists.map(l => l.id);
await PA('/lists/' + done, { done: true }); // Endliste legt die Projektleitung selbst fest (neue Boards haben keine)
const review = (await P(`/boards/${board.id}/lists`, { name: 'Review' })).id; await PA('/lists/' + review, { pos: 2560 });
await PA('/lists/' + todo, { name: 'Ideen & Backlog' });
await P(`/boards/${board.id}/members`, { email: 'bob@test.local', role: 'editor' });
await PA('/boards/' + board.id, { bg: 'himmel' });
const L = {}; for (const [n, c] of [['Bug', '#ef4444'], ['Feature', '#3b82f6'], ['Design', '#a855f7'], ['Dringend', '#f97316'], ['Doku', '#10b981']]) L[n] = (await P(`/boards/${board.id}/labels`, { name: n, color: c })).id;
const now = Date.now(), H = 36e5, iso = (ms) => new Date(now + ms).toISOString();
const cards = [
  [todo, 'Onboarding-Mail überarbeiten', ['Design'], null, null, 'Text kürzen und das neue Logo einbauen.'],
  [todo, 'Export als CSV', ['Feature'], iso(9 * 24 * H), null, ''],
  [todo, 'Dark-Mode für Mobile prüfen', ['Design', 'Dringend'], iso(2 * H), null, '<p>Kontraste auf dem Handy testen, besonders bei <strong>bunten Hintergründen</strong>.</p>'],
  [todo, 'Passwort-Reset Flow dokumentieren', ['Doku'], null, null, ''],
  [doing, 'Login-Fehler bei abgelaufener Sitzung', ['Bug', 'Dringend'], iso(-30 * H), null, '<p>Nach 7 Tagen landet man auf einer leeren Seite.</p><ul><li>Reproduzieren</li><li>Redirect auf /auth/login</li></ul>', [['Fehler reproduzieren', true], ['Redirect einbauen', true], ['Test schreiben', false], ['Review anfordern', false]], 'alice'],
  [doing, 'Neue Startseite', ['Design', 'Feature'], iso(5 * 24 * H), null, '<p>Hero, Features, Preise.</p>', [['Wireframes', true], ['Texte', true], ['Bilder', false]], 'both'],
  [doing, 'API-Rate-Limit dokumentieren', ['Doku'], iso(3 * 24 * H), null, ''],
  [review, 'Tabellen im Editor', ['Feature'], iso(24 * H), null, '<p>Zeilen und Spalten hinzufügen und löschen.</p>', [['Implementieren', true], ['Testen', true]], 'bob'],
  [review, 'Anhänge mit Vorschau', ['Feature', 'Design'], null, null, '', null, 'alice', true],
  [done, 'Repository aufsetzen', [], iso(-5 * 24 * H), true, ''],
  [done, 'Docker-Image veröffentlichen', ['Doku'], iso(-2 * 24 * H), true, '', [['Image bauen', true], ['Pushen', true], ['Deployen', true]], 'both'],
  [done, 'Health-Check für den Proxy einrichten', [], null, null, '', null, 'bob'],
];
let first = null;
for (const [list, title, labels, due, dueDone, desc, tasks, who, att] of cards) {
  const c = await P(`/lists/${list}/cards`, { title }); first ??= c.id;
  const patch = {}; if (desc) patch.description = desc; if (due) patch.due = due; if (dueDone) patch.dueDone = true;
  if (Object.keys(patch).length) await PA('/cards/' + c.id, patch);
  for (const n of labels) await PU(`/cards/${c.id}/labels/${L[n]}`);
  if (tasks) { await P(`/cards/${c.id}/checklists`, { title: 'Aufgaben' }); const k = (await G('/cards/' + c.id)).checklists[0];
    for (const [t, dn] of tasks) { await P(`/checklists/${k.id}/items`, { text: t }); } const it = (await G('/cards/' + c.id)).checklists[0].items;
    for (let i = 0; i < tasks.length; i++) if (tasks[i][1]) await PA('/items/' + it[i].id, { done: true }); }
  if (who === 'alice' || who === 'both') await PU(`/cards/${c.id}/members/${me.id}`);
  if (who === 'bob' || who === 'both') await PU(`/cards/${c.id}/members/${bob.id}`);
  if (att) { const pg = await b.newPage({ viewport: { width: 640, height: 360 } }); await pg.setContent('<body style="margin:0;background:linear-gradient(135deg,#6366f1,#ec4899);display:grid;place-items:center;height:360px;font:700 48px sans-serif;color:#fff">Mockup</body>'); const png = await pg.screenshot(); await pg.close();
    const img = await a.post(`/api/cards/${c.id}/attachments`, { multipart: { file: { name: 'mockup.png', mimeType: 'image/png', buffer: png } } }).then(j);
    await PA(`/attachments/${img.id}`, { onCard: true }); // nur angehakte Bilder auf der Karte
    await a.post(`/api/cards/${c.id}/attachments`, { multipart: { file: { name: 'konzept.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 test') } } }).then(j); }
}
const some = (await G('/boards/' + board.id)).cards.find(c => c.title.startsWith('Login-Fehler'));
await a.post(`/api/cards/${some.id}/timer/start`).then(j);
console.log('Board', board.id, 'mit', cards.length, 'Karten angelegt');
await b.close();
