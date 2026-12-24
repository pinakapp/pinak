// Test von server/push.ts (Bremsen und Ruhezeit der Push-Mitteilungen): Aufruf `node dev/push-test.mjs` im Projektordner (bündelt das Modul per esbuild in /tmp)
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
const out = '/tmp/push-test.mjs';
await build({ entryPoints: ['server/push.ts'], bundle: true, platform: 'node', format: 'esm', outfile: out, logLevel: 'silent' });
const { plan, inQuiet, hostOk, deviceOf, QUIET_DEFAULT, PUSH_HOSTS_DEFAULT } = await import(pathToFileURL(out).href);
let fail = 0; const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) console.log('  ok  ', n); else { fail++; console.log('  FAIL', n, '\n     war      ', JSON.stringify(a), '\n     erwartet ', JSON.stringify(b)); } };

// Ruhezeit (Europe/Vienna; 2026-11-10 ist ein Dienstag, 2026-11-14 ein Samstag, 2026-11-16 ein Montag)
const vie = iso => inQuiet(new Date(iso), 'Europe/Vienna', QUIET_DEFAULT);
eq('Dienstag 12:00 frei', vie('2026-11-10T11:00:00Z'), false);
eq('Dienstag 19:59 frei', vie('2026-11-10T18:59:00Z'), false);
eq('Dienstag 20:00 Ruhe', vie('2026-11-10T19:00:00Z'), true);
eq('Mittwoch 6:59 Ruhe', vie('2026-11-11T05:59:00Z'), true);
eq('Mittwoch 7:00 frei', vie('2026-11-11T06:00:00Z'), false);
eq('Samstag 12:00 Ruhe (Wochenende)', vie('2026-11-14T11:00:00Z'), true);
eq('Montag 7:00 frei', vie('2026-11-16T06:00:00Z'), false);
eq('Samstag ohne Wochenende frei', inQuiet(new Date('2026-11-14T11:00:00Z'), 'Europe/Vienna', { ...QUIET_DEFAULT, weekend: false }), false);
eq('ganz aus: Dienstag 23:00 frei', inQuiet(new Date('2026-11-10T22:00:00Z'), 'Europe/Vienna', { night: false, from: 1200, to: 420, weekend: false }), false);
eq('Fenster am Tag 9:00–17:00', inQuiet(new Date('2026-11-10T09:00:00Z'), 'Europe/Vienna', { night: true, from: 540, to: 1020, weekend: false }), true);
eq('gleiche Zeiten = keine Ruhezeit', inQuiet(new Date('2026-11-10T22:00:00Z'), 'Europe/Vienna', { night: true, from: 600, to: 600, weekend: false }), false);
eq('Zeitzone der Person (New York 15:00 frei)', inQuiet(new Date('2026-11-10T20:00:00Z'), 'America/New_York', QUIET_DEFAULT), false);

// erlaubte Push-Dienste
const H = [...PUSH_HOSTS_DEFAULT, 'pushmock:8443'];
eq('Google', hostOk('https://fcm.googleapis.com/fcm/send/abc', H), true);
eq('Apple (Unteradresse)', hostOk('https://web.push.apple.com/QW1', H), true);
eq('Mozilla', hostOk('https://updates.push.services.mozilla.com/wpush/v2/x', H), true);
eq('Microsoft', hostOk('https://wns2-par02p.notify.windows.com/w/?token=x', H), true);
eq('http abgelehnt', hostOk('http://fcm.googleapis.com/x', H), false);
eq('fremder Host abgelehnt', hostOk('https://evil.example/x', H), false);
eq('Host als Endung ohne Punkt abgelehnt', hostOk('https://evilpush.apple.com/x', H), false);
eq('Wildcard nicht für die Domain selbst', hostOk('https://push.apple.com/x', H), false);
eq('fremder Port abgelehnt', hostOk('https://fcm.googleapis.com:8443/x', H), false);
eq('Port nur ausdrücklich', hostOk('https://pushmock:8443/x', H), true);
eq('Zugangsdaten in der Adresse abgelehnt', hostOk('https://a:b@fcm.googleapis.com/x', H), false);
eq('interne Adresse abgelehnt', hostOk('https://127.0.0.1/x', H), false);
eq('Unsinn abgelehnt', hostOk('kein url', H), false);

// Gerät
eq('Chrome auf Android', deviceOf('Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'), { os: 'android', browser: 'chrome' });
eq('Safari auf iOS', deviceOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'), { os: 'ios', browser: 'safari' });
eq('Firefox auf Windows', deviceOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'), { os: 'windows', browser: 'firefox' });
eq('Edge auf Windows', deviceOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Edg/131.0'), { os: 'windows', browser: 'edge' });
eq('Samsung Internet', deviceOf('Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0 Mobile Safari/537.36'), { os: 'android', browser: 'samsung' });
eq('ohne User-Agent', deviceOf(undefined), { os: 'other', browser: 'other' });

// Bremsen
const M = 60_000, T0 = Date.parse('2026-11-10T10:00:00Z');
const s0 = { sent: 0, capped: false, loudAt: null, brokeAt: null };
const o = (x = {}) => ({ now: T0, gapMs: 10 * M, max: 10, quiet: false, present: false, ...x });
const c = (id, kind = 'member', at = T0, loudOpen = false) => ({ id, kind, at, loudOpen });
eq('nichts zu tun', plan([], s0, o()).why, 'none');
let p = plan([c('1')], s0, o());
eq('erste Meldung: mit Ton', [p.why, p.send, p.state.loudAt, p.state.sent], ['send', { ids: ['1'], what: 'one', loud: true }, T0, 1]);
eq('Ruhezeit: still verwerfen, nichts senden', (p = plan([c('1')], s0, o({ quiet: true })), [p.why, p.mark, p.send ?? null]), ['quiet', ['1'], null]);
eq('Pinak offen: verwerfen', (p = plan([c('1')], s0, o({ present: true })), [p.why, p.mark, p.send ?? null]), ['present', ['1'], null]);
const after = { sent: 1, capped: false, loudAt: T0, brokeAt: null };
eq('im Zeitfenster: warten', (p = plan([c('2', 'member', T0 + M)], after, o({ now: T0 + 2 * M })), [p.why, p.mark, p.send ?? null]), ['wait', [], null]);
p = plan([c('2', 'member', T0 + M), c('3', 'mention', T0 + 2 * M)], after, o({ now: T0 + 2 * M }));
eq('Erwähnung durchbricht das Fenster einmal', [p.why, p.mark, p.send, p.state.brokeAt, p.state.loudAt], ['break', ['3'], { ids: ['3'], what: 'one', loud: true }, T0 + 2 * M, T0]);
eq('zweite Erwähnung im selben Fenster wartet', plan([c('4', 'mention', T0 + 3 * M)], p.state, o({ now: T0 + 3 * M })).why, 'wait');
p = plan([c('2', 'member', T0 + M), c('4', 'mention', T0 + 3 * M)], { ...after, brokeAt: T0 + 2 * M }, o({ now: T0 + 10 * M }));
eq('nach dem Fenster: Gesammeltes still als eine Mitteilung', [p.why, p.send, p.state.loudAt], ['held', { ids: ['2', '4'], what: 'summary', loud: false }, T0]);
p = plan([c('2', 'member', T0 + M)], after, o({ now: T0 + 11 * M }));
eq('eine gesammelte: still, mit Inhalt', [p.why, p.send], ['held', { ids: ['2'], what: 'one', loud: false }]);
p = plan([c('5', 'member', T0 + 12 * M)], after, o({ now: T0 + 12 * M }));
eq('nach dem Fenster neu: wieder mit Ton', [p.why, p.send.loud, p.state.loudAt], ['send', true, T0 + 12 * M]);
p = plan([c('6', 'mention', T0 + 30 * M, true)], after, o({ now: T0 + 30 * M }));
eq('zu derselben Karte noch ungelesen: still ersetzen', [p.send.loud, p.state.loudAt], [false, T0]);
eq('Erwähnung mit offener Mitteilung durchbricht nicht', plan([c('7', 'mention', T0 + M, true)], after, o({ now: T0 + M })).why, 'wait');
p = plan([c('8'), c('9', 'mention')], s0, o());
eq('zwei neue gleichzeitig: eine Zusammenfassung mit Ton', p.send, { ids: ['8', '9'], what: 'summary', loud: true });
p = plan([c('1')], { ...s0, sent: 10 }, o());
eq('Tagesgrenze: einmal still „weitere in Pinak“', [p.why, p.send, p.state.capped], ['cap', { ids: ['1'], what: 'cap', loud: false }, true]);
eq('danach nichts mehr', (p = plan([c('2')], { ...s0, sent: 10, capped: true }, o()), [p.why, p.mark, p.send ?? null]), ['capped', ['2'], null]);
eq('Zeitfenster aus (0 Minuten)', plan([c('2', 'member', T0 + M)], after, o({ now: T0 + M, gapMs: 0 })).send.loud, true);
eq('Ruhezeit geht vor der Tagesgrenze', plan([c('1')], { ...s0, sent: 10 }, o({ quiet: true })).why, 'quiet');

console.log(fail ? `\n${fail} Fehler` : '\nAlles bestanden.');
process.exit(fail ? 1 : 0);
