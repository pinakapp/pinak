// Test von web/src/timeReport.ts (Zeitauswertung: Zeiträume, Spalten, Pivot, Lücke zum Nachtragen, CSV): Aufruf `node dev/time-report-test.mjs` im Projektordner (bündelt das Modul per esbuild in /tmp)
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
process.env.TZ = 'Europe/Vienna';
const out = '/tmp/time-report-test.mjs';
await build({ entryPoints: ['web/src/timeReport.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent' });
const T = await import(pathToFileURL(out).href + '?' + Date.now());
let fail = 0; const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) console.log('  ok  ', n); else { fail++; console.log('  FAIL', n, '\n     war      ', JSON.stringify(a), '\n     erwartet ', JSON.stringify(b)); } };
const k = d => T.dayKey(d);
const now = new Date(2026, 10, 11, 14, 32); // Mittwoch, 11. Nov. 2026, 14:32 (Wien)

// Zeiträume (Ende ausschließlich, Woche ab Montag)
const w = T.range({ kind: 'week', off: 0 }, now); eq('Diese Woche', [k(w.from), k(w.to), w.bucket], ['2026-11-09', '2026-11-16', 'day']);
const lw = T.range({ kind: 'week', off: -1 }, now); eq('Letzte Woche', [k(lw.from), k(lw.to)], ['2026-11-02', '2026-11-09']);
const m = T.range({ kind: 'month', off: -1 }, now); eq('Letzter Monat', [k(m.from), k(m.to)], ['2026-10-01', '2026-11-01']);
const jan = T.range({ kind: 'month', off: -10 }, now); eq('Monat über den Jahreswechsel zurück', [k(jan.from), k(jan.to)], ['2026-01-01', '2026-02-01']);
const y = T.range({ kind: 'year', off: 0 }, now); eq('Dieses Jahr in Monaten', [k(y.from), k(y.to), y.bucket], ['2026-01-01', '2027-01-01', 'month']);
const a = T.range({ kind: 'all', off: 0 }, now); eq('Seit Beginn: 10 Jahre bis Monatsende', [k(a.from), k(a.to)], ['2016-12-01', '2026-12-01']);
eq('Sonntag gehört zur Woche davor', k(T.monday(new Date(2026, 10, 15))), '2026-11-09');
eq('Montag ist Wochenbeginn', k(T.monday(new Date(2026, 10, 9, 0, 30))), '2026-11-09');

// Vorzeitraum: laufend nur bis zum gleichen Zeitpunkt, abgeschlossen ganz
const p = T.previous({ kind: 'week', off: 0 }, now);
eq('Vorwoche bis zum gleichen Zeitpunkt', [k(p.from), p.to.toISOString(), p.partial], ['2026-11-02', new Date(2026, 10, 4, 14, 32).toISOString(), true]);
const p2 = T.previous({ kind: 'week', off: -1 }, now); eq('Vorwoche einer vergangenen Woche ganz', [k(p2.from), k(p2.to), p2.partial], ['2026-10-26', '2026-11-02', false]);
eq('Seit Beginn ohne Vorzeitraum', T.previous({ kind: 'all', off: 0 }, now), null);
eq('Vorzeitraum ändert sich nicht innerhalb einer Minute', T.previous({ kind: 'week', off: 0 }, new Date(2026, 10, 11, 14, 32, 59)).to.toISOString(), p.to.toISOString());

// Spalten: Woche = Tage, Monat = Kalenderwochen (abgeschnitten), Jahr = Monate
const wc = T.timeCols({ kind: 'week', off: 0 }, [], now);
eq('Woche: 7 Tage, heute Mi, ab Do in der Zukunft', [wc.cols.length, wc.cols.findIndex(c => c.today), wc.cols.map(c => !!c.future)], [7, 2, [false, false, false, true, true, true, true]]);
const mc = T.timeCols({ kind: 'month', off: -1 }, [], now);
eq('Oktober 2026: KW 40–44 mit Tagen', mc.cols.map(c => `${c.label} ${c.sub}`), ['KW 40 1.–4.', 'KW 41 5.–11.', 'KW 42 12.–18.', 'KW 43 19.–25.', 'KW 44 26.–31.']);
eq('Monat: Tag → Kalenderwoche', mc.colOf('2026-10-07'), 'W2026-10-05');
eq('Kalenderwoche 53 (2026 hat 53 Wochen)', T.isoWeek(new Date(2026, 11, 31)), 53);
const yc = T.timeCols({ kind: 'year', off: 0 }, [], now);
eq('Jahr: 12 Monate, ab Dezember in der Zukunft', [yc.cols.length, yc.cols.filter(c => c.future).length, yc.colOf('2026-03-01')], [12, 1, '2026-03']);
const ac = T.timeCols({ kind: 'all', off: 0 }, [{ d: '2026-08-01', c: 'x', u: null, s: 1, m: 0 }], now);
eq('Seit Beginn: ab dem ersten Monat mit Zeit', ac.cols.map(c => c.key), ['2026-08', '2026-09', '2026-10', '2026-11']);
const ac2 = T.timeCols({ kind: 'all', off: 0 }, [{ d: '2023-02-01', c: 'x', u: null, s: 1, m: 0 }], now);
eq('Seit Beginn: über 24 Monate in Jahren', ac2.cols.map(c => c.key), ['2023', '2024', '2025', '2026']);

// Pivot
const rep = { people: true, trashed: 0,
  cards: [{ id: 'c1', title: 'Login', done: true, list: 'Fertig', board: 'b1', labels: ['l1'] }, { id: 'c2', title: 'Logo', done: false, list: 'Offen', board: 'b1', labels: ['l2'] }, { id: 'c3', title: 'Doku', done: false, list: 'Offen', board: 'b2', labels: [] }],
  boards: [{ id: 'b1', name: 'App', iconBg: null, project: 'p', projectName: 'P' }, { id: 'b2', name: 'Web', iconBg: null, project: 'p', projectName: 'P' }],
  groups: [{ group: 'Bereich', id: 'l1', name: 'Entwicklung' }, { group: 'Bereich', id: 'l2', name: 'Design' }],
  users: [{ id: 'u1', name: 'Anna', color: 0, avatar: null }, { id: 'u2', name: 'Ben', color: 1, avatar: null }],
  facts: [
    { d: '2026-11-09', c: 'c1', u: 'u1', s: 3600, m: 0 }, { d: '2026-11-10', c: 'c1', u: 'u2', s: 1800, m: 1800 },
    { d: '2026-11-10', c: 'c2', u: 'u1', s: 5400, m: 0, r: true }, { d: '2026-11-11', c: 'c3', u: 'u2', s: 900, m: 900 } ] };
const x = T.ctxOf(rep, 'Bereich', wc.colOf, wc.cols);
const pa = T.pivot(rep.facts, ['area'], 'time', x);
eq('Nach Bereich: Design, Entwicklung, ohne Bereich zuletzt', pa.rows.map(n => [n.label, n.total]), [['Design', 5400], ['Entwicklung', 5400], ['ohne Bereich', 900]]);
eq('… Summe je Tag', [pa.totals['2026-11-09'], pa.totals['2026-11-10'], pa.totals['2026-11-11'], pa.total], [3600, 7200, 900, 11700]);
eq('… laufender Timer markiert', pa.rows.find(n => n.label === 'Design').run, true);
const pb = T.pivot(rep.facts, ['board', 'card'], 'time', x);
eq('Board ▸ Karte', pb.rows.map(n => [n.label, n.kids.map(c => c.label)]), [['App', ['Login', 'Logo']], ['Web', ['Doku']]]);
eq('… Pfad der Karte (gleiche Summe → nach Name)', pb.rows[0].kids[0].path.map(v => v.key), ['b1', 'c1']);
const pp = T.pivot(rep.facts, ['person'], 'area', x);
eq('Person × Bereich: Spalten nach Summe, ohne Bereich zuletzt', pp.cols.map(c => c.label), ['Design', 'Entwicklung', 'ohne Bereich']);
eq('… Anna', pp.rows.find(n => n.label === 'Anna').vals, { 'Entwicklung': 3600, 'Design': 5400 });
eq('Filter Person', T.pivot(rep.facts, ['card'], 'time', x, { person: 'u2' }).total, 2700);
eq('Filter Board', T.pivot(rep.facts, ['card'], 'time', x, { board: 'b2' }).total, 900);
eq('Filter nur erledigte', T.pivot(rep.facts, ['card'], 'time', x, { done: true }).total, 5400);
eq('Herkunft nachgetragen', T.pivot(rep.facts, ['card'], 'time', x, { origin: 'manual' }).total, 2700);
eq('Herkunft Timer', T.pivot(rep.facts, ['card'], 'time', x, { origin: 'timer' }).total, 9000);
const many = { ...rep, cards: Array.from({ length: 15 }, (_, i) => ({ id: 'k' + i, title: 'K' + i, done: false, list: 'L', board: 'b' + i, labels: [] })), boards: Array.from({ length: 15 }, (_, i) => ({ id: 'b' + i, name: 'B' + i, iconBg: null, project: 'p', projectName: 'P' })),
  facts: Array.from({ length: 15 }, (_, i) => ({ d: '2026-11-10', c: 'k' + i, u: 'u1', s: (i + 1) * 60, m: 0 })) };
const pm = T.pivot(many.facts, ['person'], 'board', T.ctxOf(many, null, wc.colOf, wc.cols));
eq('Höchstens 12 Spalten, Rest „Weitere“', [pm.cols.length, pm.cols.at(-1).label, pm.rows[0].vals['~more']], [13, 'Weitere', (1 + 2 + 3) * 60]);
const st = T.stats(rep.facts, x);
eq('Kennzahlen', [st.total, st.cards, st.people, st.boards, Math.round(st.manualShare * 100), st.running], [11700, 3, 2, 2, 23, true]);
eq('Personen aus: Person ohne Namen', T.valueOf({ d: '2026-11-10', c: 'c1', u: null, s: 1, m: 0 }, 'person', x).key, '~none');

// Anzeige
eq('hm', [T.hm(0), T.hm(29), T.hm(30), T.hm(3600), T.hm(5430), T.hm(36000 * 2.5)], ['–', '–', '0:01', '1:00', '1:31', '25:00']);
eq('Stunden dezimal (exakt auf 3,6 s)', [T.hours(0), T.hours(3600), T.hours(5400), T.hours(1200), T.hours(36000)], ['0', '1', '1,5', '0,333', '10']);

// Lücke zum Nachtragen: ab 08:00, erste passende Lücke, nicht nach jetzt
const day = new Date(2026, 10, 10), hhmm = ms => new Date(ms).toTimeString().slice(0, 5), span = (a1, b1) => ({ start: new Date(2026, 10, 10, ...a1).getTime(), end: new Date(2026, 10, 10, ...b1).getTime() });
const later = new Date(2026, 10, 12).getTime();
eq('Leerer Tag: 08:00', hhmm(T.findGap(day, 30, [], later)), '08:00');
eq('Belegt 08:00–09:40: danach', hhmm(T.findGap(day, 60, [span([8, 0], [9, 40])], later)), '09:40');
eq('Zu kleine Lücke wird übersprungen', hhmm(T.findGap(day, 60, [span([8, 0], [9, 40]), span([10, 0], [12, 0])], later)), '12:00');
eq('Passende Lücke zwischen zwei Einträgen', hhmm(T.findGap(day, 15, [span([8, 0], [9, 40]), span([10, 0], [12, 0])], later)), '09:40');
eq('Einträge vor 08:00 zählen nicht', hhmm(T.findGap(day, 30, [span([6, 0], [7, 0])], later)), '08:00');
eq('Laufender Eintrag über 08:00 hinaus', hhmm(T.findGap(day, 30, [span([7, 30], [8, 20])], later)), '08:20');
eq('Nicht nach jetzt', T.findGap(day, 60, [], new Date(2026, 10, 10, 8, 30).getTime()), null);
eq('Kein Platz bis Mitternacht', T.findGap(day, 60, [span([8, 0], [23, 30])], later), null);
eq('Unsortierte Einträge', hhmm(T.findGap(day, 30, [span([10, 0], [11, 0]), span([8, 0], [9, 0])], later)), '09:00');

// CSV
const c = T.csv([['Karte', 'Std'], ['A;B', '1,5'], ['Zitat "x"', 2]]);
eq('CSV: BOM, Semikolon, Anführung, CRLF', c, '﻿Karte;Std\r\n"A;B";1,5\r\n"Zitat ""x""";2\r\n');

console.log(fail ? `\n${fail} Fehler` : '\nalle ok'); process.exit(fail ? 1 : 0);
