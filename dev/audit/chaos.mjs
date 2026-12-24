// Dauerlast (c gleichzeitige GET /api/boards) über sec Sekunden; zählt Codes je Sekunde
import { sid } from './lib.mjs';
const [c, sec, label] = [Number(process.argv[2]), Number(process.argv[3]), process.argv[4] ?? ''];
const S = sid('alice'), end = Date.now() + sec * 1000, buckets = new Map(); let k = 0;
const one = async () => { const t = Math.floor((Date.now() - (end - sec * 1000)) / 1000); let code;
  try { const r = await fetch('http://127.0.0.1:3000/api/boards', { headers: { cookie: 'pinak_sid=' + S, 'x-forwarded-for': `10.22.${(k >> 8) & 255}.${k++ & 255}` }, signal: AbortSignal.timeout(20000) }); code = r.status; await r.arrayBuffer(); } catch (e) { code = e.name === 'TimeoutError' ? 'timeout' : 'conn'; }
  const b = buckets.get(t) ?? {}; b[code] = (b[code] ?? 0) + 1; buckets.set(t, b); };
await Promise.all(Array.from({ length: c }, async () => { while (Date.now() < end) { await one(); if (buckets.get(Math.floor((Date.now() - (end - sec * 1000)) / 1000))?.conn) await new Promise(r => setTimeout(r, 100)); } }));
const tot = {}; for (const b of buckets.values()) for (const [k2, v] of Object.entries(b)) tot[k2] = (tot[k2] ?? 0) + v;
console.log(label, 'gesamt', JSON.stringify(tot));
console.log([...buckets].sort((a, b) => a[0] - b[0]).map(([t, b]) => `${t}s:${Object.entries(b).map(([k2, v]) => `${k2}×${v}`).join(',')}`).join('  '));
