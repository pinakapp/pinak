// Test von web/src/dateTime.ts (eigene Datums- und Zeitauswahl): Aufruf `node dev/datetime-test.mjs` im Projektordner (bündelt das Modul per esbuild in /tmp)
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
process.env.TZ = 'Europe/Vienna';
const out = '/tmp/datetime-test.mjs';
await build({ entryPoints: ['web/src/dateTime.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent' });
const T = await import(pathToFileURL(out).href + '?' + Date.now());
let fail = 0; const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) console.log('  ok  ', n); else { fail++; console.log('  FAIL', n, '\n     war      ', JSON.stringify(a), '\n     erwartet ', JSON.stringify(b)); } };
const k = d => T.dayKey(d);

// Eintippen: Doppelpunkt kommt von selbst, nur Ziffern zählen
for (const [i, o] of [['', ''], ['9', '9'], ['14', '14'], ['930', '9:30'], ['143', '1:43'], ['1430', '14:30'], ['14:30', '14:30'], ['9:30', '9:30'], ['14305', '14:30'], ['ab12', '12'], ['1:430', '14:30']]) eq(`typeTime(${JSON.stringify(i)})`, T.typeTime(i), o);
// Auslesen
for (const [i, o] of [['', null], ['9', '09:00'], ['09', '09:00'], ['0', '00:00'], ['14', '14:00'], ['930', '09:30'], ['9:30', '09:30'], ['1430', '14:30'], ['14:30', '14:30'], ['2359', '23:59'], ['0000', '00:00'],
  ['24', null], ['2400', null], ['960', null], ['1460', null], ['99', null], ['12345', null]]) eq(`parseTime(${JSON.stringify(i)})`, T.parseTime(i), o);
// Pfeiltasten: nächste Viertelstunde
for (const [i, d, o] of [['17:00', 1, '17:15'], ['17:00', -1, '16:45'], ['17:07', 1, '17:15'], ['17:07', -1, '17:00'], ['23:50', 1, '00:00'], ['00:00', -1, '23:45'], ['00:10', -1, '00:00']]) eq(`stepTime(${i}, ${d})`, T.stepTime(i, d), o);
eq('stepTime ohne Wert nimmt jetzt', T.stepTime(null, 1, new Date(2026, 10, 7, 14, 32)), '14:45');
// Monatsraster: immer 42 Tage ab Montag
const g = T.monthGrid(2026, 10);
eq('November 2026: 42 Tage', g.length, 42);
eq('… beginnt am Montag, 26. Oktober', k(g[0]), '2026-10-26');
eq('… endet am Sonntag, 6. Dezember', k(g[41]), '2026-12-06');
eq('… erster Tag ist ein Montag', g[0].getDay(), 1);
eq('Februar 2027 (beginnt Montag): erster Tag = 1. Februar', k(T.monthGrid(2027, 1)[0]), '2027-02-01');
eq('März 2026 über die Sommerzeit: alle Tage um 00:00, keiner doppelt', new Set(T.monthGrid(2026, 2).map(k)).size === 42 && T.monthGrid(2026, 2).every(d => d.getHours() === 0), true);
// Schnellwahl
const q = d => T.quickDays(d).map(x => `${x.label} ${k(x.day)}`);
eq('Samstag 7.11.', q(new Date(2026, 10, 7, 15)), ['Heute 2026-11-07', 'Morgen 2026-11-08', 'Übermorgen 2026-11-09', 'In 1 Woche 2026-11-14']);
eq('Sonntag: Übermorgen = Dienstag, nichts doppelt', q(new Date(2026, 10, 8)), ['Heute 2026-11-08', 'Morgen 2026-11-09', 'Übermorgen 2026-11-10', 'In 1 Woche 2026-11-15']);
eq('Monatsende: Übermorgen im nächsten Monat', q(new Date(2026, 10, 30))[2], 'Übermorgen 2026-12-02');
eq('Monatswechsel', q(new Date(2026, 10, 30))[1], 'Morgen 2026-12-01');
eq('Zeiteinträge: Heute und Gestern', T.quickDays(new Date(2026, 10, 1), true).map(x => `${x.label} ${k(x.day)}`), ['Heute 2026-11-01', 'Gestern 2026-10-31']);
// Monat blättern: 31. → letzter Tag
eq('addMonths 31.1. + 1 = 28.2.', k(T.addMonths(new Date(2027, 0, 31), 1)), '2027-02-28');
eq('addMonths 15.12. + 1 = 15.1.', k(T.addMonths(new Date(2026, 11, 15), 1)), '2027-01-15');
eq('addMonths 31.3. − 1 = 28.2.', k(T.addMonths(new Date(2027, 2, 31), -1)), '2027-02-28');
// Zeitpunkt
eq('at(12.11., 17:00) in Ortszeit', T.at(new Date(2026, 10, 12), '17:00').toISOString(), '2026-11-12T16:00:00.000Z');
eq('at am Tag der Zeitumstellung (29.3.2026, 03:30 Sommerzeit)', T.at(new Date(2026, 2, 29), '03:30').toISOString(), '2026-03-29T01:30:00.000Z');
eq('hhmmOf', T.hhmmOf(new Date(2026, 10, 12, 9, 5)), '09:05');
eq('longDate', T.longDate(new Date(2026, 10, 12)), 'Donnerstag, 12. November 2026');
eq('shortDay', T.shortDay(new Date(2026, 10, 7)), 'Sa., 7.');
eq('monthName', T.monthName(2026, 10), 'November 2026');
console.log(fail ? `${fail} FEHLER` : 'alles ok'); process.exit(fail ? 1 : 0);
