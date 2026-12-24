// Kalender-Datei (iCalendar, RFC 5545) für das Kalender-Abo: selbst geschrieben, ohne Bibliothek. Rein (ohne Datenbank), Test: dev/ics-test.mjs
// Zeilen enden mit CRLF und sind höchstens 75 Bytes lang (längere werden umbrochen, Folgezeilen beginnen mit einem Leerzeichen, nie mitten in einem UTF-8-Zeichen).

// day: ganztägiger Termin an diesem Tag (JJJJ-MM-TT, schon in TIMEZONE bestimmt) statt start + minutes
export type IcsEvent = { uid: string; start: Date; minutes: number; day?: string; summary: string; location?: string; description?: string; url?: string };
export type IcsHint = { uid: string; day: Date; summary: string; description: string }; // ganztägiger Hinweis (Abo widerrufen oder abgelaufen)

// Steuerzeichen (außer Zeilenumbruch) haben in Kalendern nichts verloren; Text maskieren nach RFC 5545 3.3.11
const clean = (s: string) => s.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ');
export const text = (s: string) => clean(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
const pad = (n: number) => String(n).padStart(2, '0');
export const stamp = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
const date = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;

export function fold(line: string) {
  const out: string[] = []; let cur = '', bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch);
    if (bytes + b > 75) { out.push(cur); cur = ' '; bytes = 1; }
    cur += ch; bytes += b;
  }
  out.push(cur);
  return out.join('\r\n');
}

export function calendar(name: string, events: IcsEvent[], hint: IcsHint | null, now = new Date()) {
  const l = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Pinak//Kalender-Abo//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `NAME:${text(name)}`, `X-WR-CALNAME:${text(name)}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  const ts = stamp(now);
  for (const e of events) {
    const when = e.day ? (([y, m, d]) => [`DTSTART;VALUE=DATE:${y}${m}${d}`, `DTEND;VALUE=DATE:${date(new Date(Date.UTC(+y, +m - 1, +d + 1)))}`])(e.day.split('-'))
      : [`DTSTART:${stamp(e.start)}`, `DTEND:${stamp(new Date(e.start.getTime() + e.minutes * 60_000))}`];
    l.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${ts}`, ...when, `SUMMARY:${text(e.summary)}`);
    if (e.location) l.push(`LOCATION:${text(e.location)}`);
    if (e.description) l.push(`DESCRIPTION:${text(e.description)}`);
    if (e.url) l.push(`URL:${e.url}`); // Typ URI: nicht maskieren (die Adressen von Pinak enthalten keine Sonderzeichen)
    l.push('TRANSP:TRANSPARENT', 'END:VEVENT'); // Fälligkeiten blockieren keine Zeit („frei“)
  }
  if (hint) {
    const next = new Date(hint.day.getTime() + 86400e3);
    l.push('BEGIN:VEVENT', `UID:${hint.uid}`, `DTSTAMP:${ts}`, `DTSTART;VALUE=DATE:${date(hint.day)}`, `DTEND;VALUE=DATE:${date(next)}`, `SUMMARY:${text(hint.summary)}`, `DESCRIPTION:${text(hint.description)}`, 'TRANSP:TRANSPARENT', 'END:VEVENT');
  }
  l.push('END:VCALENDAR');
  return l.map(fold).join('\r\n') + '\r\n';
}

// Anzeigename der abrufenden App (aus dem User-Agent) für „zuletzt abgerufen von …“; nur ein Hinweis, der Header lässt sich beliebig setzen
export function agentName(ua: string | null | undefined) {
  if (!ua) return null;
  const rules: [RegExp, string][] = [[/ICSx5/i, 'Android (ICSx⁵)'], [/DAVx5|DAVdroid/i, 'Android (DAVx⁵)'], [/Thunderbird/i, 'Thunderbird'], [/Google/i, 'Google Kalender'],
    [/Outlook|Microsoft Office|Exchange/i, 'Microsoft Outlook'], [/dataaccessd|\biOS\//i, 'iOS-Kalender'], [/CalendarAgent|macOS\//i, 'Mac-Kalender'], [/Mozilla|Chrome|Safari/i, 'Browser']];
  for (const [re, n] of rules) if (re.test(ua)) return n;
  return (ua.split(/[\s/]/)[0] || '').replace(/[^\w.-]/g, '').slice(0, 40) || null;
}
