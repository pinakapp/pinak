// Push-Mitteilungen: reine Logik ohne Datenbank, Test `node dev/push-test.mjs`.
// Grundsatz: niemand wird überhäuft, lieber eine Mitteilung zu wenig als eine zu viel; alles steht ohnehin in Pinak.

// Push-Dienste, an die Pinak sendet (Schutz vor SSRF: die Adresse kommt vom Browser). Weitere über PUSH_HOSTS; „*.“ = alle Unteradressen.
export const PUSH_HOSTS_DEFAULT = ['fcm.googleapis.com', '*.push.apple.com', 'updates.push.services.mozilla.com', '*.notify.windows.com'];
export const hostOk = (endpoint: string, hosts: string[]) => {
  let u: URL; try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const h = u.host.toLowerCase(); // mit Port, wenn nicht 443: ein fremder Port passt nur, wenn er so in PUSH_HOSTS steht
  return hosts.some(p => p.startsWith('*.') ? h.endsWith(p.slice(1)) && h.length > p.length - 1 : h === p);
};

// Gerät aus dem User-Agent (nur für die Liste der Geräte; die Oberfläche setzt die Namen ein)
export type Device = { browser: string; os: string };
export const deviceOf = (ua = ''): Device => ({
  os: /iPhone|iPad|iPod/.test(ua) ? 'ios' : /Android/.test(ua) ? 'android' : /Windows/.test(ua) ? 'windows' : /CrOS/.test(ua) ? 'chromeos' : /Mac OS X|Macintosh/.test(ua) ? 'macos' : /Linux/.test(ua) ? 'linux' : 'other',
  browser: /Edg(?:e|A|iOS)?\//.test(ua) ? 'edge' : /SamsungBrowser/.test(ua) ? 'samsung' : /Firefox\/|FxiOS/.test(ua) ? 'firefox' : /OPR\//.test(ua) ? 'opera' : /Chrome\/|CriOS|Chromium/.test(ua) ? 'chrome' : /Safari\//.test(ua) ? 'safari' : 'other',
});

// Ruhezeit je Person: abends/nachts von `from` bis `to` (Minuten nach Mitternacht, über Mitternacht möglich) und/oder das ganze Wochenende (Sa/So) in der Zeitzone der Person
export type Quiet = { night: boolean; from: number; to: number; weekend: boolean };
export const QUIET_DEFAULT: Quiet = { night: true, from: 20 * 60, to: 7 * 60, weekend: true };
export const inQuiet = (at: Date, tz: string, q: Quiet) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map(x => [x.type, x.value]));
  if (q.weekend && (p.weekday === 'Sat' || p.weekday === 'Sun')) return true;
  if (!q.night || q.from === q.to) return false;
  const m = Number(p.hour) * 60 + Number(p.minute);
  return q.from < q.to ? m >= q.from && m < q.to : m >= q.from || m < q.to;
};

// Entscheidung je Person, ob und was jetzt gesendet wird. Kandidaten = ungelesene, noch nicht entschiedene Meldungen der Anlässe mit Push (älteste zuerst).
//   loudOpen: zu derselben Karte kam schon eine Mitteilung mit Ton, deren Meldung noch ungelesen ist (dann nur still ersetzen)
// Zustand je Person: gesendete heute, Tagesgrenze erreicht, letzte Mitteilung mit Ton, letzter Durchbruch einer Erwähnung.
export type Cand = { id: string; kind: string; at: number; loudOpen: boolean };
export type PushState = { sent: number; capped: boolean; loudAt: number | null; brokeAt: number | null };
export type Plan = { why: 'none' | 'quiet' | 'present' | 'capped' | 'cap' | 'break' | 'wait' | 'held' | 'send'; mark: string[]; send?: { ids: string[]; what: 'one' | 'summary' | 'cap'; loud: boolean }; state: PushState };
export function plan(c: Cand[], s: PushState, o: { now: number; gapMs: number; max: number; quiet: boolean; present: boolean }): Plan {
  if (!c.length) return { why: 'none', mark: [], state: s };
  const all = c.map(x => x.id);
  // Ruhezeit oder Pinak gerade sichtbar offen: nichts senden und nichts nachholen (die Meldung steht in Pinak)
  if (o.quiet) return { why: 'quiet', mark: all, state: s };
  if (o.present) return { why: 'present', mark: all, state: s };
  // Tagesgrenze: einmal still „weitere in Pinak“, danach bis morgen nichts
  if (s.sent >= o.max) return s.capped ? { why: 'capped', mark: all, state: s } : { why: 'cap', mark: all, send: { ids: all, what: 'cap', loud: false }, state: { ...s, capped: true } };
  // Zeitfenster nach einer Mitteilung mit Ton: sammeln; eine Erwähnung darf es einmal durchbrechen
  if (s.loudAt !== null && o.now - s.loudAt < o.gapMs) {
    const m = c.find(x => x.kind === 'mention' && !x.loudOpen);
    if (m && (s.brokeAt === null || s.brokeAt < s.loudAt)) return { why: 'break', mark: [m.id], send: { ids: [m.id], what: 'one', loud: true }, state: { ...s, sent: s.sent + 1, brokeAt: o.now } };
    return { why: 'wait', mark: [], state: s };
  }
  // nach dem Fenster: Gesammeltes still als eine Mitteilung; sonst mit Ton, außer zu derselben Karte ist noch eine ungelesen
  const held = s.loudAt !== null && c.some(x => x.at < s.loudAt! + o.gapMs), loud = !held && c.some(x => !x.loudOpen);
  return { why: held ? 'held' : 'send', mark: all, send: { ids: all, what: c.length === 1 ? 'one' : 'summary', loud }, state: { ...s, sent: s.sent + 1, loudAt: loud ? o.now : s.loudAt } };
}
