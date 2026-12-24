// Test von web/src/recur.ts (Termine wiederkehrender Karten): Aufruf `node dev/recur-test.mjs` im Projektordner (bündelt das Modul per esbuild in /tmp).
// Läuft absichtlich mit TZ=UTC: gerechnet wird in der Zeitzone des Servers (TIMEZONE), nie in der des Rechners.
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
process.env.TZ = 'UTC';
const out = '/tmp/recur-test.mjs';
await build({ entryPoints: ['web/src/recur.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent' });
const R = await import(pathToFileURL(out).href + '?' + Date.now());
let fail = 0; const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) console.log('  ok  ', n); else { fail++; console.log('  FAIL', n, '\n     war      ', JSON.stringify(a), '\n     erwartet ', JSON.stringify(b)); } };
const TZ = 'Europe/Vienna';
const at = (s) => R.zoned(R.dayOf(...s.slice(0, 3)), s[3] ?? 8, s[4] ?? 0, TZ); // Ortszeit Wien
const wien = d => d && new Intl.DateTimeFormat('de-AT', { timeZone: TZ, weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);
const list = (rule, start, n = 5, from = start, until) => R.upcoming(rule, at(start), TZ, at(from), n, until && at(until)).map(wien);

// Ortszeit und Sommerzeit
eq('8:00 Wien im Winter = 7:00 UTC', at([2026, 1, 12]).toISOString(), '2026-01-12T07:00:00.000Z');
eq('8:00 Wien im Sommer = 6:00 UTC', at([2026, 7, 13]).toISOString(), '2026-07-13T06:00:00.000Z');
eq('fehlende Stunde (29. März 2026, 2:30) -> 3:30 Sommerzeit', wien(at([2026, 3, 29, 2, 30])), 'So., 29.03.2026, 03:30');
eq('doppelte Stunde (25. Okt. 2026, 2:30) -> die erste (Sommerzeit, 0:30 UTC)', at([2026, 10, 25, 2, 30]).toISOString(), '2026-10-25T00:30:00.000Z');
eq('wöchentlich über die Umstellung: bleibt 8:00 Ortszeit', list({ freq: 'week', every: 1, days: [1] }, [2026, 3, 23], 2), ['Mo., 23.03.2026, 08:00', 'Mo., 30.03.2026, 08:00']);
eq('… und im Herbst', list({ freq: 'week', every: 1, days: [1] }, [2026, 10, 19], 2), ['Mo., 19.10.2026, 08:00', 'Mo., 26.10.2026, 08:00']);

// Täglich, werktags
eq('täglich', list({ freq: 'day', every: 1 }, [2026, 11, 14], 3), ['Sa., 14.11.2026, 08:00', 'So., 15.11.2026, 08:00', 'Mo., 16.11.2026, 08:00']);
eq('alle 3 Tage', list({ freq: 'day', every: 3 }, [2026, 11, 14], 3), ['Sa., 14.11.2026, 08:00', 'Di., 17.11.2026, 08:00', 'Fr., 20.11.2026, 08:00']);
eq('werktags: Wochenende fällt aus', list({ freq: 'workday' }, [2026, 11, 13], 3), ['Fr., 13.11.2026, 08:00', 'Mo., 16.11.2026, 08:00', 'Di., 17.11.2026, 08:00']);

// Wöchentlich
eq('Mo und Do', list({ freq: 'week', every: 1, days: [1, 4] }, [2026, 11, 16], 4), ['Mo., 16.11.2026, 08:00', 'Do., 19.11.2026, 08:00', 'Mo., 23.11.2026, 08:00', 'Do., 26.11.2026, 08:00']);
eq('alle 2 Wochen am Dienstag (Beginn Mittwoch: ab der Woche des Beginns)', list({ freq: 'week', every: 2, days: [2] }, [2026, 11, 11], 3), ['Di., 24.11.2026, 08:00', 'Di., 08.12.2026, 08:00', 'Di., 22.12.2026, 08:00']);
eq('alle 2 Wochen am Dienstag (Beginn Dienstag)', list({ freq: 'week', every: 2, days: [2] }, [2026, 11, 10], 3), ['Di., 10.11.2026, 08:00', 'Di., 24.11.2026, 08:00', 'Di., 08.12.2026, 08:00']);
eq('über den Jahreswechsel (Woche 53 2026)', list({ freq: 'week', every: 2, days: [5] }, [2026, 12, 25], 3), ['Fr., 25.12.2026, 08:00', 'Fr., 08.01.2027, 08:00', 'Fr., 22.01.2027, 08:00']);

// Monatlich
eq('am 15.', list({ freq: 'month', every: 1, day: 15 }, [2026, 11, 20], 3), ['Di., 15.12.2026, 08:00', 'Fr., 15.01.2027, 08:00', 'Mo., 15.02.2027, 08:00']);
eq('am 31. = letzter Tag in kürzeren Monaten', list({ freq: 'month', every: 1, day: 31 }, [2027, 1, 1], 4), ['So., 31.01.2027, 08:00', 'So., 28.02.2027, 08:00', 'Mi., 31.03.2027, 08:00', 'Fr., 30.04.2027, 08:00']);
eq('letzter Tag, Schaltjahr 2028', list({ freq: 'month', every: 1, day: -1 }, [2028, 1, 1], 2), ['Mo., 31.01.2028, 08:00', 'Di., 29.02.2028, 08:00']);
eq('alle 3 Monate am 1. (Quartal, ab dem Monat des Beginns)', list({ freq: 'month', every: 3, day: 1 }, [2026, 11, 14], 3), ['Mo., 01.02.2027, 08:00', 'Sa., 01.05.2027, 08:00', 'So., 01.08.2027, 08:00']);
eq('am 2. Dienstag im Monat', list({ freq: 'month', every: 1, nth: 2, weekday: 2 }, [2026, 11, 1], 3), ['Di., 10.11.2026, 08:00', 'Di., 08.12.2026, 08:00', 'Di., 12.01.2027, 08:00']);
eq('am letzten Freitag', list({ freq: 'month', every: 1, nth: -1, weekday: 5 }, [2026, 11, 1], 3), ['Fr., 27.11.2026, 08:00', 'Fr., 25.12.2026, 08:00', 'Fr., 29.01.2027, 08:00']);
eq('am 4. Donnerstag (gibt es immer)', list({ freq: 'month', every: 1, nth: 4, weekday: 4 }, [2026, 11, 1], 2), ['Do., 26.11.2026, 08:00', 'Do., 24.12.2026, 08:00']);

// Jährlich
eq('jährlich am 1. März', list({ freq: 'year', month: 3, day: 1 }, [2026, 11, 14], 2), ['Mo., 01.03.2027, 08:00', 'Mi., 01.03.2028, 08:00']);
eq('jährlich am 29. Februar = 28. in anderen Jahren', list({ freq: 'year', month: 2, day: 29 }, [2027, 1, 1], 2), ['So., 28.02.2027, 08:00', 'Di., 29.02.2028, 08:00']);

// Uhrzeit, Ende, nach einem Zeitpunkt
eq('Uhrzeit aus dem Beginn (17:45)', list({ freq: 'day', every: 1 }, [2026, 11, 14, 17, 45], 1), ['Sa., 14.11.2026, 17:45']);
eq('Beginn in der Vergangenheit: erst ab „from“', list({ freq: 'day', every: 1 }, [2026, 1, 1], 2, [2026, 11, 14, 9, 0]), ['So., 15.11.2026, 08:00', 'Mo., 16.11.2026, 08:00']);
eq('Ende: danach nichts mehr', list({ freq: 'day', every: 1 }, [2026, 11, 14], 5, [2026, 11, 14], [2026, 11, 16, 8, 0]), ['Sa., 14.11.2026, 08:00', 'So., 15.11.2026, 08:00', 'Mo., 16.11.2026, 08:00']);
eq('nextAfter: genau zum Termin -> der nächste', wien(R.nextAfter({ freq: 'day', every: 1 }, at([2026, 11, 14]), TZ, at([2026, 11, 14]))), 'So., 15.11.2026, 08:00');
eq('nach einem Ausfall: nur der nächste künftige Termin', wien(R.nextAfter({ freq: 'day', every: 1 }, at([2026, 11, 1]), TZ, at([2026, 11, 14, 12, 0]))), 'So., 15.11.2026, 08:00');
eq('kein Termin mehr -> null', R.nextAfter({ freq: 'day', every: 1 }, at([2026, 11, 14]), TZ, at([2026, 11, 20]), at([2026, 11, 18])), null);

// Fälligkeit einer Runde
eq('Fälligkeit am selben Tag 17:00', wien(R.dueOf(at([2026, 11, 16]), 0, '17:00', TZ)), 'Mo., 16.11.2026, 17:00');
eq('… 3 Tage später über die Umstellung', wien(R.dueOf(at([2026, 3, 27]), 3, '09:30', TZ)), 'Mo., 30.03.2026, 09:30');

// andere Zeitzone (Server außerhalb Europas)
eq('America/New_York: 8:00 Ortszeit', R.upcoming({ freq: 'day', every: 1 }, R.zoned(R.dayOf(2026, 11, 14), 8, 0, 'America/New_York'), 'America/New_York', new Date('2026-11-14T00:00:00Z'), 1)[0].toISOString(), '2026-11-14T13:00:00.000Z');

console.log(fail ? `\n${fail} fehlgeschlagen` : '\nalle ok'); process.exit(fail ? 1 : 0);
