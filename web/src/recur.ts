// Termine wiederkehrender Karten: reine Logik ohne DOM, auch vom Server gebündelt (server/repeat.ts),
// damit Vorschau im Dialog und Lauf auf dem Server dieselben Termine rechnen. Gerechnet wird in der Zeitzone des Servers (TIMEZONE), nicht der des Browsers.
// Ein Tag ist eine Ganzzahl (Tage seit 1970-01-01 als Kalendertag ohne Zeitzone), Wochentage nach ISO: 1 = Montag … 7 = Sonntag.
export type Rule =
  | { freq: 'day'; every: number }
  | { freq: 'workday' }
  | { freq: 'week'; every: number; days: number[] }
  | { freq: 'month'; every: number; day: number } // day -1 = letzter Tag; 31 im kürzeren Monat = letzter Tag
  | { freq: 'month'; every: number; nth: number; weekday: number } // nth 1–4 oder -1 = letzter
  | { freq: 'year'; month: number; day: number };

const DAY = 864e5;
export const dayOf = (y: number, m: number, d: number) => Math.round(Date.UTC(y, m - 1, d) / DAY);
export const ymd = (day: number) => { const x = new Date(day * DAY); return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate(), wd: ((x.getUTCDay() + 6) % 7) + 1 }; };
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

export function matches(r: Rule, start: number, day: number): boolean {
  if (day < start) return false;
  const { y, m, d, wd } = ymd(day);
  switch (r.freq) {
    case 'day': return (day - start) % r.every === 0;
    case 'workday': return wd <= 5;
    case 'week': { const mon = day - (wd - 1), smon = start - (ymd(start).wd - 1); return ((mon - smon) / 7) % r.every === 0 && r.days.includes(wd); }
    case 'month': {
      const s = ymd(start); if (((y * 12 + m) - (s.y * 12 + s.m)) % r.every) return false;
      if ('day' in r) { const n = daysIn(y, m); return d === (r.day === -1 ? n : Math.min(r.day, n)); }
      return wd === r.weekday && (r.nth === -1 ? d + 7 > daysIn(y, m) : Math.ceil(d / 7) === r.nth);
    }
    case 'year': return m === r.month && d === Math.min(r.day, daysIn(y, m));
  }
}

// Ortszeit einer Zeitzone: Kalendertag, Stunde, Minute
const fmts = new Map<string, Intl.DateTimeFormat>();
const fmt = (tz: string) => { let f = fmts.get(tz); if (!f) fmts.set(tz, f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })); return f; };
export function local(t: Date | number, tz: string) {
  const p = Object.fromEntries(fmt(tz).formatToParts(t).map(x => [x.type, Number(x.value)]));
  return { day: dayOf(p.year, p.month, p.day), hh: p.hour % 24, mm: p.minute };
}
const offset = (t: number, tz: string) => { const l = local(t, tz), { y, m, d } = ymd(l.day); return Date.UTC(y, m - 1, d, l.hh, l.mm) - Math.floor(t / 60000) * 60000; };
// Ortszeit → Zeitpunkt. Doppelte Stunde (Umstellung im Herbst): die erste. Fehlende Stunde (Frühjahr): eine Stunde später (2:30 → 3:30).
export function zoned(day: number, hh: number, mm: number, tz: string): Date {
  const { y, m, d } = ymd(day), wall = Date.UTC(y, m - 1, d, hh, mm);
  const offs = [...new Set([offset(wall - 12 * 3600e3, tz), offset(wall + 12 * 3600e3, tz)])];
  const ok = offs.map(o => wall - o).filter(t => offset(t, tz) === wall - t).sort((a, b) => a - b);
  return new Date(ok[0] ?? wall - offs[0]);
}

// Nächster Termin nach `after` (nicht gleich), ab dem Tag und zur Uhrzeit von `start` (Ortszeit); null = keiner mehr (nach `until` oder nicht in ~10 Jahren)
export function nextAfter(r: Rule, start: Date, tz: string, after: Date, until?: Date | null): Date | null {
  const s = local(start, tz); let day = Math.max(s.day, local(after, tz).day - 1);
  for (let i = 0; i < 3700; i++, day++) {
    if (!matches(r, s.day, day)) continue;
    const t = zoned(day, s.hh, s.mm, tz);
    if (t.getTime() <= after.getTime()) continue;
    return until && t.getTime() > until.getTime() ? null : t;
  }
  return null;
}
// die nächsten n Termine ab `from` (einschließlich), für die Vorschau
export function upcoming(r: Rule, start: Date, tz: string, from: Date, n: number, until?: Date | null): Date[] {
  const out: Date[] = []; let t: Date | null = new Date(from.getTime() - 1);
  while (out.length < n && (t = nextAfter(r, start, tz, t, until))) out.push(t);
  return out;
}
// Fälligkeit einer Runde: n Tage nach dem Termin zur Uhrzeit hh:mm (Ortszeit)
export function dueOf(at: Date, days: number, time: string, tz: string): Date {
  const [hh, mm] = time.split(':').map(Number);
  return zoned(local(at, tz).day + days, hh, mm, tz);
}
