// Rechte-Fuzzer: Person (argv[2]) ruft jede Route mit allen fremden Kennungen auf. Meldet 2xx/3xx und Unterschiede zu einer Zufallskennung (Orakel).
import { req, ST } from './lib.mjs';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
const who = process.argv[2], mode = process.argv[3] ?? 'cookie';
const ids = JSON.parse(readFileSync(ST + '/ids.json')), pool = JSON.parse(readFileSync(ST + '/allids.json'));
const routes = readFileSync(ST + '/routes.txt', 'utf8').trim().split('\n').map(l => l.split(' ')).filter(([, p]) => p.startsWith('/api') && p.includes(':'));
const me = ids.users[who] ?? ids.users.mallory;
const body = { name: 'x', title: 'x', text: 'x', body: 'x', done: true, pos: 5, onCard: false, email: `${who}@test.local`, role: 'editor', color: '#00ff00', userId: me, description: '<p>x</p>', exclusive: false,
  due: null, listId: ids.list, boardId: ids.board, projectId: ids.project, cardId: ids.card, lead: true, archived: false, mode: 'move', days: 7, startedAt: new Date(Date.now() - 6e5).toISOString(), endedAt: new Date().toISOString(), watch: true };
const auth = mode === 'key' ? { headers: { authorization: `Bearer ${ids.key.key}`, cookie: '' } } : {};
const hits = [], oracle = []; let n = 0;
const sub = (p, val) => p.replace(/:(\w+)/g, (_, k) => val[k] ?? val._);
for (const [m, p] of routes) {
  const params = [...p.matchAll(/:(\w+)/g)].map(x => x[1]);
  const combos = [];
  if (process.env.SKIPLEAVE && ['/api/boards/:id/members/:uid','/api/projects/:id/people/:uid','/api/projects/:id/leads/:uid'].includes(p)) continue;
  if (p === '/api/boards/:id/events') continue;
  if (p === '/api/uploads/:token' || p.includes(':file')) continue;
  for (const id of pool) { const v = { _: id }; if (params.includes('uid')) v.uid = me; if (params.includes('lid')) v.lid = ids.label; combos.push(v); if (params.length > 1 && params.includes('lid')) combos.push({ _: id, lid: ids.label, uid: ids.users.alice }); }
  const rnd = await req(mode === 'key' ? null : who, m, sub(p, { _: randomUUID(), uid: me, lid: randomUUID() }), ['GET', 'DELETE'].includes(m) ? undefined : body, auth);
  for (const v of combos) {
    const url = sub(p, v); n++;
    const r = await req(mode === 'key' ? null : who, m, url, ['GET', 'DELETE'].includes(m) ? undefined : body, auth);
    if (r.status < 400) hits.push(`${r.status} ${m} ${url} ${r.text.slice(0, 100).replace(/\s+/g, ' ')}`);
    else if (r.status !== rnd.status) oracle.push(`${r.status}≠${rnd.status} ${m} ${p} (${url.match(/[0-9a-f-]{36}/)?.[0]}) ${r.json?.code ?? ''}`);
  }
}
console.log(`${who}/${mode}: ${n} Anfragen, ${hits.length} erfolgreich, ${oracle.length} Unterschiede zur Zufallskennung`);
console.log('--- erfolgreich'); hits.forEach(h => console.log(h));
console.log('--- Unterschiede'); [...new Set(oracle)].forEach(h => console.log(h));
