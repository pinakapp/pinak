// Test der Push-Teile von web/public/sw.js ohne Browser (headless Chromium zeigt keine Mitteilungen): Aufruf `node dev/sw-push-test.mjs` im Projektordner.
// Lädt sw.js in einer nachgebauten Service-Worker-Umgebung und löst push und notificationclick aus.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
let fail = 0; const eq = (n, a, b) => { if (JSON.stringify(a) === JSON.stringify(b)) console.log('  ok  ', n); else { fail++; console.log('  FAIL', n, '\n     war      ', JSON.stringify(a), '\n     erwartet ', JSON.stringify(b)); } };
function env({ wins = [] } = {}) {
  const on = {}, shown = [], opened = [], badge = [];
  const self = {
    addEventListener: (k, f) => { on[k] = f; },
    registration: { showNotification: async (title, o) => { shown.push({ title, ...o }); } },
    clients: { matchAll: async () => wins, openWindow: async u => { opened.push(u); }, claim: async () => {} },
    skipWaiting: async () => {},
  };
  const ctx = { self, location: new URL('https://board.test/sw.js'), URL, caches: {}, fetch: async () => ({}), Response, navigator: { setAppBadge: async n => badge.push(n), clearAppBadge: async () => badge.push(0) }, console };
  vm.runInNewContext(readFileSync('web/public/sw.js', 'utf8').replace('__BUILD__', 'test'), ctx);
  const fire = async (k, e) => { let w; on[k]({ ...e, waitUntil: p => { w = p; } }); await w; };
  return { fire, shown, opened, badge };
}
const data = v => ({ json: () => (typeof v === 'string' ? JSON.parse(v) : v) });
{
  const e = env();
  await e.fire('push', { data: data({ t: 'Druckauftrag', b: 'Alice hat dich erwähnt', url: '/b/1?karte=2', tag: 'card-2', silent: false, n: 3, ids: ['7'] }) });
  eq('Mitteilung mit Titel, Text, tag je Karte, Ton (renotify)', e.shown, [{ title: 'Druckauftrag', body: 'Alice hat dich erwähnt', tag: 'card-2', renotify: true, silent: false, icon: '/icon-192.png', data: { url: '/b/1?karte=2', ids: ['7'] } }]);
  eq('… Zahl am App-Symbol', e.badge, [3]);
  await e.fire('push', { data: data({ t: 'Pinak', b: '2 neue Benachrichtigungen', tag: 'summary', silent: true, n: 0, ids: [] }) });
  eq('still: ohne Ton und ohne erneutes Melden, Zahl 0 = Symbol leeren', [e.shown[1].silent, e.shown[1].renotify, e.badge[1]], [true, false, 0]);
  await e.fire('push', { data: { json: () => { throw new Error('kaputt'); } } });
  eq('unlesbarer Inhalt: trotzdem eine Mitteilung (iOS verlangt das)', [e.shown[2].title, e.shown[2].tag, e.shown[2].data.url], ['Pinak', 'pinak', '/']);
}
{
  const nav = [], focus = [];
  const w = { url: 'https://board.test/b/9', focus: async () => focus.push(1), navigate: async u => nav.push(u) };
  const e = env({ wins: [w] }); let closed = 0;
  await e.fire('notificationclick', { notification: { close: () => closed++, data: { url: '/b/1?karte=2' } } });
  eq('Tippen: Mitteilung zu, offenes Fenster nach vorn und zur Karte', [closed, focus.length, nav], [1, 1, ['https://board.test/b/1?karte=2']]);
}
{
  const e = env(); let closed = 0;
  await e.fire('notificationclick', { notification: { close: () => closed++, data: { url: '/b/1?karte=2' } } });
  eq('… ohne offenes Fenster: neues Fenster mit der Karte', e.opened, ['https://board.test/b/1?karte=2']);
  const e2 = env();
  await e2.fire('notificationclick', { notification: { close: () => {}, data: { url: 'https://evil.example/x' } } });
  eq('… fremde Adresse wird nie geöffnet', e2.opened, []);
}
console.log(fail ? `\n${fail} Fehler` : '\nAlles bestanden.');
process.exit(fail ? 1 : 0);
