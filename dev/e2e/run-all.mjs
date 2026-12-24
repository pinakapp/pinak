// Alle Browser-Tests nacheinander (npm run all). Läuft bei Fehlern weiter, meldet nur Fehler sofort und am Ende Dauer und Ergebnis je Datei.
// Ausgabe je Datei in shots/logs/<datei>.log. Aufruf: node run-all.mjs [--from datei] [--only a,b] (Namen mit oder ohne .mjs)
// Reihenfolge ist wichtig (Tests bauen auf dem Seed und aufeinander auf): neue Dateien hier eintragen.
import { spawn } from 'node:child_process';
import { mkdirSync, createWriteStream } from 'node:fs';
const ALL = ['layout', 'polish', 'theme', 'lang', 'dnd', 'tint', 'members', 'avatars', 'manage', 'dialoghead', 'start', 'slider', 'forms', 'header', 'projects', 'parallel', 'version', 'desc', 'lists', 'done', 'time', 'fold', 'keys', 'share', 'calendar', 'calview', 'photo', 'labels', 'due', 'attach', 'editor', 'paste', 'sort', 'scroll', 'background', 'glass', 'additem', 'compact', 'prune', 'outbox', 'tunnel', 'trash', 'archive', 'copy', 'repeat', 'back', 'comments', 'attlink', 'history', 'notify', 'push', 'report', 'datepicker', 'crash', 'busy', 'shortcuts', 'search', 'select', 'export', 'restore', 'services', 'apps', 'axe'];
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1]?.replace(/\.mjs$/, '') : undefined; };
const only = arg('--only')?.split(',').map(x => x.replace(/\.mjs$/, '')), from = arg('--from');
let files = only ?? ALL; if (from) { const i = files.indexOf(from); if (i < 0) { console.error(`unbekannt: ${from}`); process.exit(2); } files = files.slice(i); }
const bad = files.filter(f => !ALL.includes(f)); if (bad.length) { console.error(`unbekannt: ${bad.join(', ')}`); process.exit(2); }
mkdirSync('shots/logs', { recursive: true });
const run = f => new Promise(res => { const log = createWriteStream(`shots/logs/${f}.log`), t0 = Date.now(); let buf = '';
  const c = spawn(process.execPath, [`${f}.mjs`], { stdio: ['ignore', 'pipe', 'pipe'] });
  const line = d => { log.write(d); buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (/FAIL/.test(l)) console.log(`${f}: ${l.trim()}`); } };
  c.stdout.on('data', line); c.stderr.on('data', d => log.write(d));
  c.on('close', code => { log.end(); res({ f, code, s: (Date.now() - t0) / 1000 }); }); });
const out = [], T0 = Date.now();
for (const f of files) { const r = await run(f); out.push(r); if (r.code) console.log(`${f}: beendet mit Code ${r.code} (shots/logs/${f}.log)`); }
const failed = out.filter(r => r.code), min = s => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
console.log('\nDauer je Datei (langsamste zuerst):');
for (const r of [...out].sort((a, b) => b.s - a.s)) console.log(`${r.s.toFixed(1).padStart(7)} s  ${r.code ? 'FEHLER' : 'ok    '}  ${r.f}`);
console.log(`\n${out.length} Dateien in ${min((Date.now() - T0) / 1000)} min: ${failed.length ? `${failed.length} mit Fehlern (${failed.map(r => r.f).join(', ')}); weiter ab dem ersten: node run-all.mjs --from ${failed[0].f}` : 'alle ok'}`);
process.exit(failed.length ? 1 : 0);
