// 25 Personen × 20 SSE-Verbindungen auf das Audit-Board; danach Änderungen auslösen und Meldungen zählen, dann alles schließen
import http from 'node:http';
import { sid, req, ST } from './lib.mjs';
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
const ids = JSON.parse(readFileSync(ST + '/ids.json'));
const mem = () => execSync("docker stats --no-stream --format '{{.MemUsage}}' pinak-dev-pinak-1").toString().trim();
const agent = new http.Agent({ keepAlive: false, maxSockets: Infinity });
let got = 0, opened = 0, refused = 0; const conns = [];
console.log('RSS vorher', mem());
const t0 = performance.now();
await Promise.all(Array.from({ length: 25 }, (_, u) => Array.from({ length: 21 }, () => new Promise(res => {
  const r = http.get({ host: '127.0.0.1', port: 3000, path: `/api/boards/${ids.board}/events`, agent, headers: { cookie: 'pinak_sid=' + sid('u' + String(u + 1).padStart(2, '0')), 'x-forwarded-for': `10.11.${u}.1` } }, s => {
    if (s.statusCode !== 200) { refused++; s.resume(); return res(); }
    opened++; conns.push(r); s.on('data', d => { if (String(d).includes('data: 1')) got++; }); res(); });
  r.on('error', () => res());
}))).flat());
console.log(`offen ${opened}, abgewiesen (21. je Person) ${refused}, in ${Math.round(performance.now() - t0)} ms; RSS ${mem()}`);
for (let i = 0; i < 20; i++) { await req('alice', 'PATCH', '/api/cards/' + ids.card, { title: 'SSE ' + i }); await new Promise(r => setTimeout(r, 300)); }
await new Promise(r => setTimeout(r, 1500));
console.log(`Meldungen empfangen: ${got} (≈ ${(got / opened).toFixed(1)} je Verbindung bei 20 Änderungen im Abstand 300 ms); RSS ${mem()}`);
const t1 = performance.now(); const p = await req('alice', 'GET', '/api/boards'); console.log(`GET /api/boards während 500 SSE: ${p.status} ${Math.round(p.ms)} ms`);
conns.forEach(c => c.destroy()); await new Promise(r => setTimeout(r, 3000));
console.log('nach dem Schließen RSS', mem());
