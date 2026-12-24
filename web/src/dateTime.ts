import { LOCALE, t } from './texts';
// Logik der eigenen Datums- und Zeitauswahl (DateTimeField.tsx), rein und ohne React: Test `node dev/datetime-test.mjs`.
// Alles in der Ortszeit des Geräts; Tage sind Date-Objekte um 00:00.

export const TIMES = ['09:00', '12:00', '17:00']; // Vorschläge
export const DEFAULT_TIME = '12:00'; // ohne gewählte Uhrzeit, wie beim Ziehen im Kalender

const pad = (n: number) => String(n).padStart(2, '0');
export const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
export const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
// Monat verschieben, Tag bleibt (31. → letzter Tag des Zielmonats)
export const addMonths = (d: Date, n: number) => { const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate(); return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last)); };
export const sameDay = (a: Date | null, b: Date | null) => !!a && !!b && a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
export const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const hhmmOf = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
// Tag + „hh:mm“ → Zeitpunkt (Sekunden 0)
export const at = (day: Date, time: string) => { const [h, m] = time.split(':').map(Number); return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m); };

// Immer 6 Wochen ab dem Montag vor dem Ersten: die Höhe bleibt beim Blättern gleich
export function monthGrid(y: number, m: number): Date[] {
  const first = new Date(y, m, 1), start = addDays(first, -((first.getDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

// Schnellwahl: Fälligkeit nach vorne (immer Heute/Morgen/Übermorgen/In 1 Woche: „Montag“ war sonntags gleich „Morgen“), Zeiteinträge zurück
export function quickDays(today: Date, past = false): { label: string; day: Date }[] {
  const d = startOfDay(today);
  if (past) return [{ label: t('common.today'), day: d }, { label: t('common.yesterday'), day: addDays(d, -1) }];
  return [{ label: t('common.today'), day: d }, { label: t('date.tomorrow'), day: addDays(d, 1) }, { label: t('date.dayAfter'), day: addDays(d, 2) }, { label: t('date.inWeek'), day: addDays(d, 7) }];
}

// Eintippen der Uhrzeit: nur Ziffern zählen (höchstens 4), der Doppelpunkt kommt von selbst: „9“, „14“, „9:30“ (930), „14:30“ (1430)
export function typeTime(raw: string): string {
  const d = raw.replace(/\D/g, '').slice(0, 4);
  return d.length <= 2 ? d : d.length === 3 ? `${d[0]}:${d.slice(1)}` : `${d.slice(0, 2)}:${d.slice(2)}`;
}
// → „hh:mm“ oder null (leer/ungültig); „9“ = 09:00, „930“ = 09:30, „1430“ = 14:30
export function parseTime(s: string): string | null {
  const d = s.replace(/\D/g, '');
  if (!d || d.length > 4) return null;
  const h = +(d.length <= 2 ? d : d.length === 3 ? d[0] : d.slice(0, 2)), m = d.length <= 2 ? 0 : +d.slice(-2);
  return h <= 23 && m <= 59 ? `${pad(h)}:${pad(m)}` : null;
}
// Pfeiltasten im Feld: auf die nächste Viertelstunde in diese Richtung, über Mitternacht herum
export function stepTime(time: string | null, dir: 1 | -1, now = new Date()): string {
  const [h, m] = (time ?? hhmmOf(now)).split(':').map(Number), t = h * 60 + m;
  const n = (((dir > 0 ? Math.floor(t / 15) + 1 : Math.ceil(t / 15) - 1) * 15) % 1440 + 1440) % 1440;
  return `${pad(Math.floor(n / 60))}:${pad(n % 60)}`;
}

export const longDate = (d: Date) => d.toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); // „Donnerstag, 12. November 2026“
export const shortDay = (d: Date) => d.toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric' }); // „Sa., 7.“
export const monthName = (y: number, m: number) => new Date(y, m, 1).toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' }); // „November 2026“
