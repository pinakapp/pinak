// Zeitauswertung: reine Logik ohne React, getestet mit `node dev/time-report-test.mjs`.
// Der Server liefert Summen je Tag (bzw. Monat), Karte und Person (`Fact`); hier entstehen Zeiträume, Spalten, Pivot, Lücken zum Nachtragen und CSV.
import { LOCALE, t } from './texts';

export type Fact = { d: string; c: string; u: string | null; s: number; m: number; r?: boolean };
export type RCard = { id: string; title: string; done: boolean; archived?: boolean; list: string; board: string; labels: string[] }; // archived: Karte im Archiv, zählt voll mit
export type RBoard = { id: string; name: string; iconBg: string | null; project: string | null; projectName: string | null };
export type RUser = { id: string; name: string; color: number | null; avatar: string | null };
export type Report = { people: boolean; facts: Fact[]; cards: RCard[]; boards: RBoard[]; groups: { group: string; id: string; name: string }[]; users: RUser[]; trashed: number };
export type TEntry = { id: string; cardId: string; userId: string; name: string; startedAt: string; endedAt: string | null; manual: boolean; editedBy: string | null };

// ---------- Zeiträume ----------
export type PeriodKind = 'week' | 'month' | 'year' | 'all';
export type Period = { kind: PeriodKind; off: number };
const day0 = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const addMonths = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth() + n, 1);
export const monday = (d: Date) => { const x = day0(d); return addDays(x, -((x.getDay() + 6) % 7)); };
export const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const fromKey = (k: string) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d || 1); };
// Zeitraum in Ortszeit des Geräts; Ende ausschließlich. „Seit Beginn“ = höchstens 10 Jahre (Grenze des Servers bei Monaten)
export function range(p: Period, now = new Date()): { from: Date; to: Date; bucket: 'day' | 'month' } {
  if (p.kind === 'week') { const f = addDays(monday(now), 7 * p.off); return { from: f, to: addDays(f, 7), bucket: 'day' }; }
  if (p.kind === 'month') { const f = addMonths(new Date(now.getFullYear(), now.getMonth(), 1), p.off); return { from: f, to: addMonths(f, 1), bucket: 'day' }; }
  if (p.kind === 'year') { const f = new Date(now.getFullYear() + p.off, 0, 1); return { from: f, to: new Date(f.getFullYear() + 1, 0, 1), bucket: 'month' }; }
  const to = addMonths(new Date(now.getFullYear(), now.getMonth(), 1), 1); return { from: new Date(to.getFullYear() - 10, to.getMonth(), 1), to, bucket: 'month' };
}
// Vorzeitraum gleicher Art; läuft der Zeitraum noch, nur bis zum gleichen Zeitpunkt (fairer Vergleich „Vorwoche bis Mittwoch“)
export function previous(p: Period, now = new Date()) {
  if (p.kind === 'all') return null;
  now = new Date(Math.floor(now.getTime() / 60e3) * 60e3); // auf die Minute, sonst entsteht bei jedem Zeichnen eine neue Abfrage
  const cur = range(p, now), prev = range({ ...p, off: p.off - 1 }, now);
  const running = now < cur.to && now > cur.from;
  const to = running ? new Date(Math.min(prev.to.getTime(), prev.from.getTime() + (now.getTime() - cur.from.getTime()))) : prev.to;
  return { from: prev.from, to, bucket: prev.bucket, partial: running };
}
const fmt = (d: Date, o: Intl.DateTimeFormatOptions) => d.toLocaleDateString(LOCALE, o);
// Beschriftung des Zeitraums: „9.–15. Nov. 2026“, „Oktober 2026“, „2026“, „seit Beginn“
export function rangeLabel(p: Period, now = new Date()) {
  const r = range(p, now);
  if (p.kind === 'week') { const e = addDays(r.to, -1), same = r.from.getMonth() === e.getMonth();
    return same ? `${r.from.getDate()}.–${fmt(e, { day: 'numeric', month: 'short', year: 'numeric' })}` : `${fmt(r.from, { day: 'numeric', month: 'short' })} – ${fmt(e, { day: 'numeric', month: 'short', year: 'numeric' })}`; }
  if (p.kind === 'month') return fmt(r.from, { month: 'long', year: 'numeric' });
  if (p.kind === 'year') return String(r.from.getFullYear());
  return t('report.sinceStart');
}
// ISO-Kalenderwoche
export const isoWeek = (d: Date) => { const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); const n = x.getUTCDay() || 7; x.setUTCDate(x.getUTCDate() + 4 - n); const y0 = new Date(Date.UTC(x.getUTCFullYear(), 0, 1)); return Math.ceil(((x.getTime() - y0.getTime()) / 864e5 + 1) / 7); };

// ---------- Spalten nach Zeit ----------
export type Col = { key: string; label: string; sub?: string; future?: boolean; today?: boolean };
export function timeCols(p: Period, facts: Fact[], now = new Date()): { cols: Col[]; colOf: (d: string) => string } {
  const r = range(p, now), today = dayKey(now);
  if (p.kind === 'week') {
    const cols = Array.from({ length: 7 }, (_, i) => { const d = addDays(r.from, i), k = dayKey(d); return { key: k, label: fmt(d, { weekday: 'short', day: 'numeric' }), today: k === today, future: k > today }; });
    return { cols, colOf: d => d };
  }
  if (p.kind === 'month') {
    const cols: Col[] = [];
    for (let d = new Date(r.from); d < r.to; d = addDays(d, 1)) {
      const k = 'W' + dayKey(monday(d)), last = cols[cols.length - 1];
      if (last?.key === k) last.sub = `${last.sub!.split('–')[0]}–${d.getDate()}.`;
      else cols.push({ key: k, label: t('report.week', { n: isoWeek(d) }), sub: `${d.getDate()}.–${d.getDate()}.`, future: dayKey(d) > today, today: false });
    }
    for (const c of cols) c.today = c.key === 'W' + dayKey(monday(now));
    return { cols, colOf: d => 'W' + dayKey(monday(fromKey(d))) };
  }
  // Monate (Jahr) bzw. bei „seit Beginn“ ab dem ersten Monat mit Zeit; mehr als 24 Monate → Jahre
  let from = r.from;
  if (p.kind === 'all') { const first = facts.reduce((a, f) => f.d < a ? f.d : a, dayKey(now)); from = new Date(fromKey(first).getFullYear(), fromKey(first).getMonth(), 1); }
  const months: Col[] = [], curM = dayKey(now).slice(0, 7);
  for (let d = from; d < r.to; d = addMonths(d, 1)) { const k = dayKey(d).slice(0, 7); months.push({ key: k, label: fmt(d, p.kind === 'all' ? { month: 'short', year: '2-digit' } : { month: 'short' }), future: k > curM, today: k === curM }); }
  if (p.kind === 'all' && months.length > 24) {
    const years = [...new Set(months.map(m => m.key.slice(0, 4)))];
    return { cols: years.map(y => ({ key: y, label: y, today: y === curM.slice(0, 4) })), colOf: d => d.slice(0, 4) };
  }
  return { cols: months, colOf: d => d.slice(0, 7) };
}

// ---------- Dimensionen und Pivot ----------
export type Dim = 'person' | 'project' | 'board' | 'list' | 'card' | 'area' | 'time';
export type Ctx = { cards: Map<string, RCard>; boards: Map<string, RBoard>; users: Map<string, RUser>; area: Map<string, string>; areaName: string | null; colOf: (d: string) => string; timeCols: Col[] };
// exklusive Label-Gruppen (Name → Labels); gleiche Namen in mehreren Boards gelten als eine Gruppe
export const areaGroups = (r: Report) => [...new Set(r.groups.map(g => g.group))];
export function ctxOf(r: Report, areaName: string | null, colOf: (d: string) => string, cols: Col[]): Ctx {
  return { cards: new Map(r.cards.map(c => [c.id, c])), boards: new Map(r.boards.map(b => [b.id, b])), users: new Map(r.users.map(u => [u.id, u])),
    area: new Map(r.groups.filter(g => g.group === areaName).map(g => [g.id, g.name])), areaName, colOf, timeCols: cols };
}
export const NONE = '~none', MORE = '~more';
export type Val = { key: string; label: string; color?: string | null; sub?: string; cardId?: string; boardId?: string; userId?: string; archived?: boolean };
export function valueOf(f: Fact, dim: Dim, x: Ctx): Val {
  const c = x.cards.get(f.c), b = c && x.boards.get(c.board);
  switch (dim) {
    case 'person': { const u = f.u ? x.users.get(f.u) : null; return { key: f.u ?? NONE, label: u?.name ?? t('report.formerPerson'), userId: f.u ?? undefined }; }
    case 'project': return { key: b?.project ?? NONE, label: b?.projectName ?? '–' };
    case 'board': return { key: c?.board ?? NONE, label: b?.name ?? '–', color: b?.iconBg, boardId: c?.board };
    case 'list': return { key: `${c?.board}|${c?.list}`, label: c?.list ?? '–', sub: b?.name };
    case 'card': return { key: f.c, label: c?.title ?? '–', sub: b?.name, cardId: f.c, boardId: c?.board, color: b?.iconBg, ...(c?.archived ? { archived: true } : {}) };
    case 'area': { const l = c?.labels.find(id => x.area.has(id)); return l ? { key: x.area.get(l)!, label: x.area.get(l)! } : { key: NONE, label: x.areaName ? t('report.noArea', { group: x.areaName }) : '–' }; }
    case 'time': { const k = x.colOf(f.d); return { key: k, label: x.timeCols.find(c2 => c2.key === k)?.label ?? k }; }
  }
}
export type Filters = { board?: string; person?: string; origin?: 'all' | 'timer' | 'manual'; done?: boolean };
export const amount = (f: Fact, fl: Filters) => fl.origin === 'timer' ? f.s - f.m : fl.origin === 'manual' ? f.m : f.s;
export const keep = (f: Fact, fl: Filters, x: Ctx) => { const c = x.cards.get(f.c); return (!fl.board || c?.board === fl.board) && (!fl.person || f.u === fl.person) && (!fl.done || !!c?.done) && amount(f, fl) > 0; };

export type Node = Val & { vals: Record<string, number>; total: number; run: boolean; kids: Node[]; path: Val[] };
export type Pivot = { rows: Node[]; cols: Col[]; totals: Record<string, number>; total: number };
const MAX_COLS = 12;
// Zeilen in bis zu zwei Stufen, Spalten nach einer Dimension (Zeit: feste Spalten des Zeitraums; sonst nach Summe, höchstens 12, Rest „Weitere“)
export function pivot(facts: Fact[], rows: Dim[], col: Dim, x: Ctx, fl: Filters = {}): Pivot {
  const fs = facts.filter(f => keep(f, fl, x));
  let cols: Col[];
  if (col === 'time') cols = x.timeCols;
  else {
    const sums = new Map<string, { v: Val; n: number }>();
    for (const f of fs) { const v = valueOf(f, col, x), e = sums.get(v.key) ?? { v, n: 0 }; e.n += amount(f, fl); sums.set(v.key, e); }
    const order = [...sums.values()].sort((a, b) => (a.v.key === NONE ? 1 : 0) - (b.v.key === NONE ? 1 : 0) || b.n - a.n || a.v.label.localeCompare(b.v.label, LOCALE));
    cols = order.slice(0, MAX_COLS).map(e => ({ key: e.v.key, label: e.v.label }));
    if (order.length > MAX_COLS) cols.push({ key: MORE, label: t('report.more') });
  }
  const colKey = (f: Fact) => { const k = valueOf(f, col, x).key; return col === 'time' || cols.some(c => c.key === k) ? k : MORE; };
  const totals: Record<string, number> = {}; let total = 0;
  const top: Node[] = [];
  const add = (list: Node[], v: Val, path: Val[]) => { let n = list.find(m => m.key === v.key); if (!n) { n = { ...v, vals: {}, total: 0, run: false, kids: [], path }; list.push(n); } return n; };
  for (const f of fs) {
    const a = amount(f, fl), ck = colKey(f); total += a; totals[ck] = (totals[ck] ?? 0) + a;
    let list = top, path: Val[] = [];
    for (const d of rows) { const v = valueOf(f, d, x); path = [...path, v]; const n = add(list, v, path); n.vals[ck] = (n.vals[ck] ?? 0) + a; n.total += a; if (f.r) n.run = true; list = n.kids; }
  }
  const sortN = (ns: Node[], d: Dim | undefined) => { ns.sort((a, b) => d === 'time' ? a.key.localeCompare(b.key) : (a.key === NONE ? 1 : 0) - (b.key === NONE ? 1 : 0) || b.total - a.total || a.label.localeCompare(b.label, LOCALE)); ns.forEach((n, i) => sortN(n.kids, rows[n.path.length])); return ns; };
  return { rows: sortN(top, rows[0]), cols, totals, total };
}

// ---------- Kennzahlen ----------
export function stats(facts: Fact[], x: Ctx, fl: Filters = {}) {
  const fs = facts.filter(f => keep(f, fl, x));
  const total = fs.reduce((a, f) => a + amount(f, fl), 0), manual = fs.reduce((a, f) => a + (fl.origin === 'timer' ? 0 : f.m), 0);
  const days = new Set(fs.map(f => f.d)).size;
  return { total, cards: new Set(fs.map(f => f.c)).size, people: new Set(fs.map(f => f.u).filter(Boolean)).size, boards: new Set(fs.map(f => x.cards.get(f.c)?.board)).size,
    manualShare: total ? manual / total : 0, perDay: days ? total / days : 0, running: fs.some(f => f.r) };
}

// ---------- Anzeige ----------
// Stunden:Minuten (gerundet auf die Minute), „–“ für nichts
export const hm = (sec: number) => { const m = Math.round(sec / 60); return m ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : '–'; };
export const pct = (v: number, of: number) => of ? new Intl.NumberFormat(LOCALE, { style: 'percent', maximumFractionDigits: 0 }).format(v / of) : '–';

// ---------- Nachtragen im Stundenzettel: erste freie Lücke des Tages ab 08:00, die groß genug ist (nicht nach jetzt) ----------
export function findGap(day: Date, minutes: number, busy: { start: number; end: number }[], now = Date.now(), startHour = 8): number | null {
  const d0 = day0(day).getTime(), limit = Math.min(addDays(day0(day), 1).getTime(), now), need = minutes * 60e3;
  let at = d0 + startHour * 3600e3;
  for (const b of [...busy].sort((a, c) => a.start - c.start)) {
    if (b.end <= at) continue;
    if (b.start - at >= need) break;
    at = Math.max(at, b.end);
  }
  at = Math.ceil(at / 60e3) * 60e3; // auf volle Minuten
  return at + need <= limit ? at : null;
}

// ---------- CSV (Excel: UTF-8 mit BOM; Dezimalzeichen der Sprache, bei Dezimalkomma Semikolon als Trenner, sonst Komma – so öffnet Excel die Datei in dieser Sprache richtig) ----------
const DEC = (1.5).toLocaleString(LOCALE).charAt(1) === ',' ? ',' : '.', SEP = DEC === ',' ? ';' : ',';
export const hours = (sec: number) => (Math.round(sec / 3.6) / 1000).toFixed(3).replace('.', DEC).replace(DEC === ',' ? /,?0+$/ : /\.?0+$/, '') || '0';
export function csv(rows: (string | number)[][]) {
  const cell = (v: string | number) => { const s = String(v); return (s.includes(SEP) || /["\n\r]/.test(s)) ? `"${s.replace(/"/g, '""')}"` : s; };
  return '\uFEFF' + rows.map(r => r.map(cell).join(SEP)).join('\r\n') + '\r\n';
}
export function download(name: string, text: string) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
