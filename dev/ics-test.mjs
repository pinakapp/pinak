// Test von server/ics.ts (Kalender-Datei des Kalender-Abos): Aufruf `node dev/ics-test.mjs` im Projektordner (bündelt das Modul per esbuild in /tmp)
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
const out = '/tmp/ics-test.mjs';
await build({ entryPoints: ['server/ics.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent' });
const { calendar, fold, text, stamp, agentName } = await import(pathToFileURL(out).href);
let fail = 0; const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) console.log('  ok  ', n); else { fail++; console.log('  FAIL', n, '\n     war      ', JSON.stringify(a), '\n     erwartet ', JSON.stringify(b)); } };

eq('Maskierung , ; \\ und Zeilenumbruch', text('a,b;c\\d\r\ne\nf'), 'a\\,b\\;c\\\\d\\ne\\nf');
eq('Steuerzeichen werden zu Leerzeichen', text('a\u0000b\u0007c\td'), 'a b c d');
eq('Zeitstempel in UTC', stamp(new Date('2026-11-02T02:10:00Z')), '20261102T021000Z');
const long = 'SUMMARY:' + 'ä'.repeat(60) + '😀'.repeat(10);
const f = fold(long), parts = f.split('\r\n');
eq('Faltung: keine Zeile über 75 Bytes', parts.every(p => Buffer.byteLength(p) <= 75), true);
eq('Faltung: Folgezeilen beginnen mit Leerzeichen', parts.slice(1).every(p => p.startsWith(' ')), true);
eq('Faltung: entfaltet wieder gleich (kein Zeichen zerteilt)', parts.map((p, i) => i ? p.slice(1) : p).join(''), long);
eq('kurze Zeile bleibt', fold('UID:x'), 'UID:x');

const now = new Date('2026-11-06T09:42:00Z');
const ics = calendar('Pinak – iPhone', [{ uid: 'c1@host', start: new Date('2026-11-02T02:10:00Z'), minutes: 15, summary: 'Login-Fehler, dringend; „neu“', location: 'Board · Liste', description: 'Projekt: P\n\nKarte öffnen: https://x/b/1?karte=2', url: 'https://x/b/1?karte=2' }], null, now);
const lines = ics.split('\r\n');
eq('CRLF am Ende', ics.endsWith('END:VCALENDAR\r\n'), true);
eq('nur CRLF als Zeilenende', /[^\r]\n/.test(ics), false);
eq('Kopf', lines.slice(0, 3), ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Pinak//Kalender-Abo//DE']);
eq('Kalendername', lines.includes('X-WR-CALNAME:Pinak – iPhone'), true);
eq('Beginn', lines.includes('DTSTART:20261102T021000Z'), true);
eq('Ende = Beginn + 15 Minuten', lines.includes('DTEND:20261102T022500Z'), true);
eq('Titel maskiert', lines.includes('SUMMARY:Login-Fehler\\, dringend\\; „neu“'), true);
eq('URL unmaskiert', lines.includes('URL:https://x/b/1?karte=2'), true);
eq('Notiz mit \\n', lines.some(l => l.startsWith('DESCRIPTION:Projekt: P\\n\\nKarte öffnen:')), true);
eq('blockiert keine Zeit', lines.includes('TRANSP:TRANSPARENT'), true);
eq('keine Erinnerung', ics.includes('VALARM'), false);
eq('gleiches BEGIN/END', ics.match(/^BEGIN:/gm).length, ics.match(/^END:/gm).length);

const empty = calendar('Pinak – Alt', [], { uid: 'abo-1@host', day: now, summary: 'Pinak-Abo widerrufen', description: 'Lege ein neues an.' }, now);
eq('Hinweis ganztägig', [empty.includes('DTSTART;VALUE=DATE:20261106'), empty.includes('DTEND;VALUE=DATE:20261107')], [true, true]);
eq('Hinweis ist der einzige Termin', empty.match(/BEGIN:VEVENT/g).length, 1);
eq('ohne Termine und Hinweis: gültiger leerer Kalender', calendar('X', [], null, now).includes('BEGIN:VEVENT'), false);

eq('App: iOS', agentName('iOS/18.1 (22B83) dataaccessd/1.0'), 'iOS-Kalender');
eq('App: Mac', agentName('macOS/15.1 (24B83) CalendarAgent/1000'), 'Mac-Kalender');
eq('App: Google', agentName('Google-Calendar-Importer'), 'Google Kalender');
eq('App: Outlook', agentName('Microsoft Office/16.0 (Windows NT 10.0; Microsoft Outlook 16.0.17928; Pro)'), 'Microsoft Outlook');
// ganztägig: DTSTART/DTEND als Datum, Ende am Folgetag (auch über Monats- und Jahresende)
const day = (d) => calendar('x', [{ uid: 'd@h', start: new Date('2026-12-31T23:30:00Z'), minutes: 15, day: d, summary: '00:30 Frist' }], null, now).split('\r\n');
eq('ganztägig: Beginn als Datum', day('2027-01-01').includes('DTSTART;VALUE=DATE:20270101'), true);
eq('ganztägig: Ende am Folgetag', day('2027-01-01').includes('DTEND;VALUE=DATE:20270102'), true);
eq('ganztägig: über das Jahresende', day('2026-12-31').includes('DTEND;VALUE=DATE:20270101'), true);
eq('ganztägig: über Monatsende (Februar)', day('2028-02-28').includes('DTEND;VALUE=DATE:20280229'), true);
eq('ganztägig: keine Uhrzeit-Zeilen', day('2027-01-01').some(l => /^DT(START|END):/.test(l)), false);
eq('zur Uhrzeit: ohne day wie bisher', calendar('x', [{ uid: 'e@h', start: new Date('2026-11-02T02:10:00Z'), minutes: 15, summary: 's' }], null, now).includes('DTSTART:20261102T021000Z'), true);
eq('App: Thunderbird', agentName('Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Thunderbird/128.4.0'), 'Thunderbird');
eq('App: ICSx5', agentName('ICSx5/2.2.3-gplay (ical4j/3.2.19; okhttp/4.12.0) Android/14'), 'Android (ICSx⁵)');
eq('App: Browser', agentName('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36'), 'Browser');
eq('App: unbekannt, ohne Sonderzeichen', agentName('curl/8.5.0'), 'curl');
eq('App: leer', agentName(''), null);

console.log(fail ? `${fail} Fehler` : 'alle ICS-Tests bestanden');
process.exit(fail ? 1 : 0);
