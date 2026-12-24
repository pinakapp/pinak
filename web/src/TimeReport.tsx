// Zeitauswertung: Seite /zeiten mit „Meine Zeiten“ (Stundenzettel, Liste) und „Projektzeiten“ (Berichte, Anpassen).
// Rechte prüft der Server (/api/time/report, /api/time/entries); die Logik (Zeiträume, Pivot, Lücke, CSV) steckt in timeReport.ts.
import { ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { toast } from './dialogs';
import { at, hhmmOf, parseTime, stepTime, typeTime } from './dateTime';
import { Ico, fail, useMedia } from './ui';
import { LOCALE, t } from './texts';
import { Col, Ctx, Dim, Filters, Node, NONE, Period, Report, TEntry, areaGroups, csv, ctxOf, dayKey, download, findGap, fromKey, hm, hours, pct, pivot, previous, range, rangeLabel, stats, timeCols } from './timeReport';

export type TimeViews = { mine: boolean; projects: { id: string; name: string; people: boolean }[] };
type Props = { header: ReactNode; me: { id: string; name: string }; views: TimeViews; onOpenCard: (boardId: string, cardId: string) => void };

const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;
const PALETTE = ['#2563eb', '#0d9488', '#d97706', '#9333ea', '#e11d48', '#65a30d', '#0891b2', '#64748b'];
const ctl = 'inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-(--field-ring) bg-white px-3 text-sm text-zinc-900 transition hover:bg-zinc-50 sm:min-h-9 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700';
const icoBtn = 'grid h-11 w-11 shrink-0 place-items-center rounded-xl border border-(--field-ring) bg-white text-zinc-800 transition hover:bg-zinc-50 disabled:opacity-40 sm:h-9 sm:w-9 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700';
const panel = 'rounded-2xl bg-white p-3 shadow-sm ring-1 ring-black/5 sm:p-4 dark:bg-zinc-900 dark:ring-white/10';
const muted = 'text-zinc-600 dark:text-zinc-300';
const sel = `${ctl} appearance-none pr-8 bg-[length:16px] bg-[right_0.6rem_center] bg-no-repeat`;
const chev = "bg-[url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%2371717a' stroke-width='2'%3E%3Cpath d='M6 9l6 6 6-6'/%3E%3C/svg%3E\")]";
const Seg = <T extends string>({ label, value, options, onChange, full }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void; full?: boolean }) => (
  <div role="group" aria-label={label} className={`inline-flex overflow-hidden rounded-xl border border-(--field-ring) bg-white text-sm dark:bg-zinc-800 ${full ? 'flex w-full' : ''}`}>
    {options.map(([v, l]) => <button key={v} type="button" aria-pressed={value === v} onClick={() => onChange(v)} className={`min-h-11 px-3 font-medium transition sm:min-h-9 ${full ? 'flex-1' : ''} ${value === v ? 'bg-brand-600 text-white' : 'text-zinc-800 hover:bg-zinc-50 dark:text-zinc-100 dark:hover:bg-zinc-700'}`}>{l}</button>)}
  </div>
);

// ---------- Zustand in der Adresse (Lesezeichen) ----------
type Rep = 'area' | 'board' | 'people' | 'all' | 'custom';
type State = { view: 'me' | 'project'; project: string | null; period: Period; rep: Rep; rows: Dim[]; col: Dim; vals: 'h' | 'pct'; area: string | null; show: 'sheet' | 'list'; fl: Filters };
const DIMS: Dim[] = ['person', 'project', 'board', 'list', 'card', 'area', 'time'];
const PRESETS: Record<Exclude<Rep, 'custom'>, { rows: Dim[]; col: Dim }> = { area: { rows: ['area'], col: 'time' }, board: { rows: ['board', 'card'], col: 'time' }, people: { rows: ['person'], col: 'area' }, all: { rows: ['board'], col: 'time' } };
function readState(views: TimeViews): State {
  const q = new URLSearchParams(location.search), g = (k: string) => q.get(k);
  const view = g('sicht') === 'projekt' && views.projects.length ? 'project' : views.mine ? 'me' : 'project';
  const [kind, off] = (g('zeitraum') ?? '').split(':');
  const period: Period = ['week', 'month', 'year', 'all'].includes(kind) ? { kind: kind as Period['kind'], off: Math.max(-120, Math.min(0, Number(off) || 0)) } : view === 'me' ? { kind: 'week', off: 0 } : { kind: 'month', off: 0 };
  const rep = (['area', 'board', 'people', 'all', 'custom'].includes(g('bericht') ?? '') ? g('bericht') : 'board') as Rep;
  const rows = (g('zeilen') ?? '').split(',').filter((d): d is Dim => DIMS.includes(d as Dim) && d !== 'time').slice(0, 2);
  const col = DIMS.includes(g('spalten') as Dim) ? g('spalten') as Dim : 'time';
  const project = views.projects.find(p => p.id === g('projekt'))?.id ?? views.projects[0]?.id ?? null;
  return { view, project, period: view === 'me' ? { kind: 'week', off: period.kind === 'week' ? period.off : 0 } : period, rep, rows: rows.length ? rows : PRESETS.board.rows, col, vals: g('werte') === 'anteil' ? 'pct' : 'h', area: g('bereich'), show: g('darstellung') === 'liste' ? 'list' : 'sheet',
    fl: { board: g('board') ?? undefined, person: g('person') ?? undefined, origin: (['timer', 'manual'].includes(g('herkunft') ?? '') ? g('herkunft') : 'all') as Filters['origin'], done: g('erledigt') === '1' } };
}
function writeState(s: State) {
  const q = new URLSearchParams();
  if (s.view === 'project') { q.set('sicht', 'projekt'); if (s.project) q.set('projekt', s.project); q.set('bericht', s.rep); if (s.rep === 'custom') { q.set('zeilen', s.rows.join(',')); q.set('spalten', s.col); } if (s.vals === 'pct') q.set('werte', 'anteil'); if (s.area) q.set('bereich', s.area);
    if (s.fl.board) q.set('board', s.fl.board); if (s.fl.person) q.set('person', s.fl.person); if (s.fl.origin && s.fl.origin !== 'all') q.set('herkunft', s.fl.origin); if (s.fl.done) q.set('erledigt', '1'); }
  else if (s.show === 'list') q.set('darstellung', 'liste');
  q.set('zeitraum', `${s.period.kind}:${s.period.off}`);
  history.replaceState(history.state, '', `/zeiten?${q}`);
}

const qs = (o: Record<string, string | undefined | null>) => new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1])).toString();
function useReport(scope: 'me' | 'project', project: string | null, r: { from: Date; to: Date; bucket: string } | null, enabled = true) {
  return useQuery<Report>({ queryKey: ['time', 'report', scope, project, r?.from.toISOString(), r?.to.toISOString(), r?.bucket], enabled: enabled && !!r && (scope === 'me' || !!project),
    queryFn: () => api(`/time/report?${qs({ scope, project: scope === 'project' ? project : null, from: r!.from.toISOString(), to: r!.to.toISOString(), tz: TZ, bucket: r!.bucket })}`) });
}
const fetchEntries = (scope: 'me' | 'project', project: string | null, from: Date, to: Date, card?: string) =>
  api<TEntry[]>(`/time/entries?${qs({ scope, project: scope === 'project' ? project : null, from: from.toISOString(), to: to.toISOString(), tz: TZ, card })}`);

export function TimeReport({ header, me, views, onOpenCard }: Props) {
  const [s, setS] = useState(() => readState(views));
  const set = (p: Partial<State>) => setS(o => ({ ...o, ...p }));
  useEffect(() => writeState(s), [s]);
  const both = views.mine && views.projects.length > 0;
  const projectName = views.projects.find(p => p.id === s.project)?.name ?? '';
  return (
    <div className="times-page flex h-full flex-col overflow-y-auto">
      <header className="flex items-center gap-2.5 px-3 pt-3 sm:px-6 sm:pt-5 print:hidden">{header}<h1 className="flex-1 text-xl font-semibold tracking-tight sm:flex-none">{t('report.title')}</h1></header>
      {!views.mine && !views.projects.length
        ? <p role="status" className="m-4 max-w-xl rounded-2xl bg-white/70 p-4 text-sm text-zinc-700 sm:m-6 dark:bg-zinc-900/60 dark:text-zinc-200">{t('report.nothing')}</p>
        : <div className="flex flex-col gap-3 p-3 sm:gap-4 sm:p-6">
          {both && <div className="print:hidden"><Seg label={t('report.view')} value={s.view} full={false} options={[['me', t('report.mine')], ['project', t('report.projects')]]}
            onChange={v => set({ view: v, period: v === 'me' ? { kind: 'week', off: 0 } : { kind: 'month', off: 0 } })} /></div>}
          {s.view === 'me' ? <MyTimes s={s} set={set} me={me} onOpenCard={onOpenCard} /> : <ProjectTimes s={s} set={set} me={me} views={views} projectName={projectName} onOpenCard={onOpenCard} />}
        </div>}
    </div>
  );
}

// ---------- gemeinsame Teile ----------
function PeriodNav({ period, kinds, onChange }: { period: Period; kinds: Period['kind'][]; onChange: (p: Period) => void }) {
  const opts: [string, string][] = [];
  if (kinds.includes('week')) opts.push(['week:0', t('report.thisWeek')], ['week:-1', t('report.lastWeek')]);
  if (kinds.includes('month')) opts.push(['month:0', t('report.thisMonth')], ['month:-1', t('report.lastMonth')]);
  if (kinds.includes('year')) opts.push(['year:0', t('report.thisYear')]);
  if (kinds.includes('all')) opts.push(['all:0', t('report.sinceStart')]);
  const cur = `${period.kind}:${period.off}`, known = opts.some(o => o[0] === cur);
  return (
    <div className="flex min-w-0 items-center gap-2">
      <button type="button" className={icoBtn} aria-label={t('report.prev')} disabled={period.kind === 'all'} onClick={() => onChange({ ...period, off: period.off - 1 })}><Ico n="chevronLeft" size={18} /></button>
      <select aria-label={t('report.period')} className={`${sel} ${chev} min-w-0 flex-1 sm:flex-none`} value={known ? cur : ''} onChange={e => { const [k, o] = e.target.value.split(':'); onChange({ kind: k as Period['kind'], off: Number(o) }); }}>
        {!known && <option value="">{rangeLabel(period)}</option>}
        {opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
      <button type="button" className={icoBtn} aria-label={t('report.next')} disabled={period.kind === 'all' || period.off >= 0} onClick={() => onChange({ ...period, off: period.off + 1 })}><Ico n="chevronRight" size={18} /></button>
      <span className="hidden whitespace-nowrap text-sm font-semibold sm:inline">{rangeLabel(period)}</span>
    </div>
  );
}
function Menu({ label, icon, items }: { label: string; icon: string; items: { label: string; hint: string; icon: string; run: () => void; disabled?: boolean }[] }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const f = (e: MouseEvent) => !box.current?.contains(e.target as globalThis.Node) && setOpen(false); const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); box.current?.querySelector<HTMLElement>('button')?.focus(); } };
    addEventListener('mousedown', f); addEventListener('keydown', k); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('[role=menuitem]:not([disabled])')?.focus()); return () => { removeEventListener('mousedown', f); removeEventListener('keydown', k); }; }, [open]);
  const move = (e: React.KeyboardEvent) => { if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return; e.preventDefault(); const is = [...box.current!.querySelectorAll<HTMLElement>('[role=menuitem]:not([disabled])')], i = is.indexOf(document.activeElement as HTMLElement); is[(i + (e.key === 'ArrowDown' ? 1 : is.length - 1)) % is.length]?.focus(); };
  return (
    <div ref={box} className="relative print:hidden">
      <button type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} className={ctl}><Ico n={icon} size={16} />{label || <span className="sr-only">{t('report.export')}</span>}<Ico n="chevron" size={14} /></button>
      {open && <div role="menu" onKeyDown={move} className="anim-pop absolute right-0 top-full z-30 mt-1 w-72 rounded-xl bg-white p-1.5 shadow-xl ring-1 ring-black/10 dark:bg-zinc-800 dark:ring-white/10">
        {items.map(it => <button key={it.label} role="menuitem" type="button" disabled={it.disabled} onClick={() => { setOpen(false); it.run(); }} className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10">
          <span className="mt-0.5"><Ico n={it.icon} size={18} /></span><span><span className="block font-medium">{it.label}</span><span className={`block text-xs ${muted}`}>{it.hint}</span></span></button>)}
      </div>}
    </div>
  );
}
const Chev = ({ open }: { open: boolean }) => <span className={`inline-block transition-transform motion-reduce:transition-none ${open ? '' : '-rotate-90'}`}><Ico n="chevron" size={16} /></span>;
const PrintHead = ({ title, lines, me }: { title: string; lines: string[]; me: string }) => (
  <div className="hidden border-b-2 border-black pb-2 print:block">
    <div className="flex items-end justify-between"><h2 className="text-lg font-bold">{title}</h2><b>Pinak</b></div>
    {lines.map(l => <p key={l} className="text-xs">{l}</p>)}
    <p className="text-xs">{t('report.printedBy', { date: new Date().toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' }), name: me })}</p>
  </div>
);
const Loading = ({ q }: { q: { isLoading: boolean; error: unknown } }) => q.isLoading ? <p role="status" className={`text-sm ${muted}`}>{t('report.loading')}</p> : q.error ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">{(q.error as Error).message}</p> : null;
function Compare({ cur, prev, partial, kind }: { cur: number; prev: number | undefined; partial?: boolean; kind: Period['kind'] }) {
  if (prev === undefined || kind === 'all') return null;
  const d = prev ? (cur - prev) / prev : null;
  const label = kind === 'week' ? (partial ? t('report.prevWeekSoFar') : t('report.prevWeek')) : kind === 'month' ? (partial ? t('report.prevMonthSoFar') : t('report.prevMonth')) : (partial ? t('report.prevYearSoFar') : t('report.prevYear'));
  return <span className={`text-xs ${muted}`}>{label}: {hm(prev)}{d !== null && <> · <b className="font-semibold text-zinc-800 dark:text-zinc-100">{d >= 0 ? '+' : '−'}{pct(Math.abs(d), 1)}</b></>}</span>;
}

// ---------- Meine Zeiten: Stundenzettel und Liste ----------
function MyTimes({ s, set, me, onOpenCard }: { s: State; set: (p: Partial<State>) => void; me: { id: string; name: string }; onOpenCard: Props['onOpenCard'] }) {
  const mobile = useMedia('(max-width: 639px)'), qc = useQueryClient();
  const r = range(s.period), prev = previous(s.period);
  const rep = useReport('me', null, r), prevRep = useReport('me', null, prev);
  const entries = useQuery({ queryKey: ['time', 'entries', 'me', r.from.toISOString()], queryFn: () => fetchEntries('me', null, r.from, r.to) });
  const [extra, setExtra] = useState<{ id: string; title: string; board: string; boardName: string }[]>([]);
  const { cols, colOf } = timeCols(s.period, rep.data?.facts ?? []);
  const x = rep.data && ctxOf(rep.data, null, colOf, cols);
  const pv = x && pivot(rep.data!.facts, ['card'], 'time', x);
  const st = x && stats(rep.data!.facts, x), prevTotal = prevRep.data?.facts.reduce((a, f) => a + f.s, 0);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['time'] }); qc.invalidateQueries({ queryKey: ['board'] }); qc.invalidateQueries({ queryKey: ['card'] }); };
  const show = mobile ? 'list' : s.show;
  const rows: Row[] = [
    ...(pv?.rows ?? []).map(n => ({ id: n.key, title: n.label, board: n.boardId!, boardName: n.sub ?? '', vals: n.vals, total: n.total, run: n.run, archived: !!x?.cards.get(n.key)?.archived })),
    ...extra.filter(e => !pv?.rows.some(n => n.key === e.id)).map(e => ({ ...e, vals: {}, total: 0, run: false })),
  ];
  const exportCsv = (kind: 'table' | 'entries') => {
    if (kind === 'table') download(`zeiten-${dayKey(r.from)}.csv`, csv([[t('report.card'), t('report.board'), ...cols.map(c => c.label), t('report.sum')], ...rows.map(w => [w.title, w.boardName, ...cols.map(c => hours(w.vals[c.key] ?? 0)), hours(w.total)]), [t('report.sum'), '', ...cols.map(c => hours(pv?.totals[c.key] ?? 0)), hours(pv?.total ?? 0)]]));
    else entriesCsv(entries.data ?? [], x!, false, `zeiten-eintraege-${dayKey(r.from)}.csv`);
  };
  return <>
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      <PeriodNav period={s.period} kinds={['week']} onChange={p => set({ period: p })} />
      {!mobile && <Seg label={t('report.display')} value={s.show} options={[['sheet', t('report.sheet')], ['list', t('report.list')]]} onChange={v => set({ show: v })} />}
      <span className="flex-1" />
      <Menu label={mobile ? '' : t('report.export')} icon="download" items={[
        { label: t('report.print'), hint: t('report.printHint'), icon: 'printer', run: () => print() },
        { label: t('report.csvTable'), hint: t('report.csvTableHint'), icon: 'file', run: () => exportCsv('table'), disabled: !pv },
        { label: t('report.csvEntries'), hint: t('report.csvEntriesHint'), icon: 'list', run: () => exportCsv('entries'), disabled: !entries.data || !x },
      ]} />
    </div>
    <PrintHead title={t('report.mine')} lines={[rangeLabel(s.period)]} me={me.name} />
    {st && <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
      <span><b className="text-2xl font-semibold tabular-nums">{hm0(st.total)}</b> {t('report.total')}</span>
      <Compare cur={st.total} prev={prevTotal} partial={prev?.partial} kind="week" />
      <span className={muted}>{t('report.cards', { n: st.cards })}</span>
      {st.manualShare > 0 && <span className={muted}>{t('report.manualShare', { pct: pct(st.manualShare, 1) })}</span>}
    </p>}
    <Loading q={rep} />
    {pv && (show === 'sheet'
      ? <Sheet cols={cols} rows={rows} totals={pv.totals} total={pv.total} entries={entries.data ?? []} me={me} refresh={refresh} onOpenCard={onOpenCard} onAdd={c => setExtra(e => [...e, c])} />
      : <DayList cols={cols} entries={entries.data ?? []} x={x!} refresh={refresh} onOpenCard={onOpenCard} />)}
    {rep.data && <p className={`text-xs ${muted}`}>{t('report.mineNote')}{rep.data.trashed > 0 && ` ${t('report.trashed', { time: hm(rep.data.trashed) })}`}</p>}
  </>;
}

// archived: Karte im Archiv, ihre Zeit zählt voll, nachtragen und ändern erst nach dem Zurückholen
type Row = { id: string; title: string; board: string; boardName: string; vals: Record<string, number>; total: number; run: boolean; archived?: boolean };
function Sheet({ cols, rows, totals, total, entries, me, refresh, onOpenCard, onAdd }: { cols: Col[]; rows: Row[]; totals: Record<string, number>; total: number; entries: TEntry[]; me: { id: string }; refresh: () => void; onOpenCard: Props['onOpenCard']; onAdd: (c: { id: string; title: string; board: string; boardName: string }) => void }) {
  const [cell, setCell] = useState<{ card: string; day: string } | null>(null);
  return (
    <div className={`${panel} overflow-x-auto`}>
      <table className="w-full min-w-[720px] border-collapse text-sm tabular-nums">
        <caption className="sr-only">{t('report.sheet')}</caption>
        <thead><tr className={`text-xs ${muted}`}><th scope="col" className="px-2 py-2 text-left font-semibold">{t('report.card')}</th>
          {cols.map(c => <th key={c.key} scope="col" className={`px-2 py-2 text-right font-semibold ${c.today ? 'bg-brand-600/5 text-brand-700 dark:text-brand-300' : ''}`}>{c.label}</th>)}
          <th scope="col" className="px-2 py-2 text-right font-semibold">{t('report.sum')}</th></tr></thead>
        <tbody>
          {rows.map(w => (
            <tr key={w.id} className="border-t border-black/5 dark:border-white/10">
              <th scope="row" className="max-w-[18rem] px-2 py-1.5 text-left font-normal">
                <button type="button" onClick={() => onOpenCard(w.board, w.id)} className="block max-w-full truncate text-left font-medium hover:underline">{w.title}</button>
                <span className={`block truncate text-xs ${muted}`}>{w.boardName}{w.archived && ` · ${t('archive.reportMark')}`}{w.run && <span className="ml-2 font-semibold text-red-700 dark:text-red-400">● {t('report.running')}</span>}</span>
              </th>
              {cols.map((c, i) => <td key={c.key} className={`relative px-1 py-1 text-right ${c.today ? 'bg-brand-600/5' : ''} ${c.future ? 'bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgba(0,0,0,.04)_6px_8px)] dark:bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgba(255,255,255,.05)_6px_8px)]' : ''}`}>
                {!c.future && !(w.archived && !w.vals[c.key]) && <button type="button" aria-haspopup="dialog" aria-expanded={cell?.card === w.id && cell.day === c.key} data-cell-open={cell?.card === w.id && cell.day === c.key ? '' : undefined} data-cell={`${w.id}|${c.key}`}
                  aria-label={t('report.cellLabel', { card: w.title, day: c.label, time: hm(w.vals[c.key] ?? 0) })}
                  onClick={() => setCell(o => o?.card === w.id && o.day === c.key ? null : { card: w.id, day: c.key })}
                  className={`min-h-11 w-full rounded-lg px-2 text-right hover:bg-black/5 sm:min-h-9 dark:hover:bg-white/10 ${w.vals[c.key] ? '' : 'text-zinc-500 dark:text-zinc-400'} ${cell?.card === w.id && cell.day === c.key ? 'ring-2 ring-brand-600' : ''}`}>
                  {w.vals[c.key] ? hm(w.vals[c.key]) : <span className="print:invisible">+</span>}</button>}
                {cell?.card === w.id && cell.day === c.key && <CellPop card={w} day={c.key} dayLabel={c.label} right={i >= 4} anchor={`${w.id}|${c.key}`} entries={entries.filter(e => e.cardId === w.id && dayKey(new Date(e.startedAt)) === c.key)} busy={entries.filter(e => e.userId === me.id)} refresh={refresh} onClose={() => setCell(null)} />}
              </td>)}
              <td className="px-2 py-1 text-right font-semibold">{hm(w.total)}</td>
            </tr>
          ))}
          <tr className="border-t border-black/5 dark:border-white/10"><td colSpan={cols.length + 2} className="px-2 py-1"><AddCard onAdd={onAdd} known={rows.map(r => r.id)} /></td></tr>
        </tbody>
        <tfoot><tr className="border-t-2 border-black/10 font-semibold dark:border-white/15"><th scope="row" className="px-2 py-2 text-left">{t('report.sum')}</th>
          {cols.map(c => <td key={c.key} className={`px-3 py-2 text-right ${c.today ? 'bg-brand-600/5' : ''}`}>{c.future ? '' : hm(totals[c.key] ?? 0)}</td>)}<td className="px-2 py-2 text-right">{hm(total)}</td></tr></tfoot>
      </table>
      <p className={`mt-2 text-xs ${muted} print:hidden`}>{t('report.sheetHint')}</p>
    </div>
  );
}

// Zelle des Stundenzettels: Einträge des Tages (Stift = ändern), schnell nachtragen in die erste freie Lücke ab 08:00, „Andere …“ = Formular
// Als Portal über der Seite, am Zellenknopf ausgerichtet (passt es darunter nicht, darüber); folgt Scrollen und Größe. Esc und × geben den Fokus an die Zelle zurück
function CellPop({ card, day, dayLabel, right, anchor, entries, busy, refresh, onClose: close }: { card: Row; day: string; dayLabel: string; right: boolean; anchor: string; entries: TEntry[]; busy: TEntry[]; refresh: () => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null), [edit, setEdit] = useState<TEntry | 'new' | null>(null), [busyNow, setBusyNow] = useState(false), [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const cellBtn = () => document.querySelector<HTMLElement>(`[data-cell="${anchor}"]`);
  const onClose = (refocus = true) => { const a = cellBtn(); close(); if (refocus) a?.focus(); };
  useLayoutEffect(() => {
    const place = () => { const a = cellBtn(), el = box.current; if (!a || !el) return;
      const r = a.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
      const left = Math.max(8, Math.min(right ? r.right - w : r.left, innerWidth - w - 8));
      const top = r.bottom + 4 + h > innerHeight - 8 && r.top - h - 4 > 8 ? r.top - h - 4 : r.bottom + 4;
      setPos(o => o && o.top === top && o.left === left ? o : { top, left }); };
    place(); const ro = new ResizeObserver(place); if (box.current) ro.observe(box.current);
    addEventListener('scroll', place, true); addEventListener('resize', place);
    return () => { ro.disconnect(); removeEventListener('scroll', place, true); removeEventListener('resize', place); };
  }, []);
  const placed = !!pos; useEffect(() => { if (placed) box.current?.querySelector<HTMLElement>('button')?.focus(); }, [placed]); // erst nach dem Platzieren (versteckt nimmt nichts den Fokus)
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); onClose(); } };
    const m = (e: MouseEvent) => { const el = e.target as HTMLElement; if (!box.current?.contains(el) && !el.closest('[role=dialog], [data-cell-open]')) onClose(false); }; // eigener Zellenknopf schaltet selbst um
    addEventListener('keydown', k); addEventListener('mousedown', m); return () => { removeEventListener('keydown', k); removeEventListener('mousedown', m); };
  }, []);
  const d = fromKey(day), spans = busy.map(e => ({ start: Date.parse(e.startedAt), end: e.endedAt ? Date.parse(e.endedAt) : Date.now() }));
  const quick = async (min: number) => {
    const at = findGap(d, min, spans);
    if (at === null) return toast(t('report.noGap'));
    setBusyNow(true);
    try { await api(`/cards/${card.id}/time-entries`, 'POST', { startedAt: new Date(at).toISOString(), endedAt: new Date(at + min * 60e3).toISOString() }); toast(t('report.added', { time: hm(min * 60), from: new Date(at).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }) })); refresh(); }
    catch (e) { fail(e as Error); } finally { setBusyNow(false); }
  };
  const gap = findGap(d, 60, spans), init = gap !== null ? { start: hhmmOf(new Date(gap)), end: hhmmOf(new Date(gap + 3600e3)) } : { start: '08:00', end: '09:00' };
  const tm = (iso: string) => new Date(iso).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
  return (
    createPortal(<div ref={box} role="dialog" aria-label={t('report.cellDialog', { card: card.title, day: dayLabel })} style={pos ?? { top: 0, left: 0, visibility: 'hidden' }} className="anim-pop fixed z-[55] max-h-[85vh] w-80 max-w-[calc(100vw-16px)] overflow-y-auto rounded-xl bg-white p-3 text-left text-sm shadow-xl ring-1 ring-black/10 print:hidden dark:bg-zinc-800 dark:ring-white/10">
      <div className="mb-2 flex items-start gap-2"><div className="min-w-0 flex-1"><p className="truncate font-semibold">{card.title}</p><p className={`text-xs ${muted}`}>{dayLabel} · {card.boardName}</p></div>
        <button type="button" aria-label={t('common.close')} onClick={() => onClose()} className="grid h-9 w-9 shrink-0 place-items-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10"><Ico n="x" size={16} /></button></div>
      {card.archived ? <>
        <ul className="mb-2 space-y-1">
          {entries.map(e => <li key={e.id} className="flex min-h-9 items-center gap-2 rounded-lg bg-black/5 px-2.5 dark:bg-white/5">
            <span className="flex-1 tabular-nums">{tm(e.startedAt)} – {e.endedAt ? tm(e.endedAt) : t('report.running')}</span>
            <span className="tabular-nums">{hm(((e.endedAt ? Date.parse(e.endedAt) : Date.now()) - Date.parse(e.startedAt)) / 1000)}</span></li>)}
        </ul>
        <p className={`text-xs ${muted}`}>{t('archive.reportLocked')}</p>
      </> : edit ? <DayEntryForm cardId={card.id} day={d} entry={edit === 'new' ? undefined : edit} init={init} onDone={ch => { setEdit(null); if (ch) refresh(); }} /> : <>
        <ul className="mb-2 space-y-1">
          {entries.map(e => <li key={e.id} className="flex min-h-9 items-center gap-2 rounded-lg bg-black/5 pl-2.5 dark:bg-white/5">
            <span className="flex-1 tabular-nums">{tm(e.startedAt)} – {e.endedAt ? tm(e.endedAt) : t('report.running')}{e.manual && <span className={`ml-1.5 text-xs ${muted}`}>{t('report.manual')}</span>}</span>
            <span className="tabular-nums">{hm(((e.endedAt ? Date.parse(e.endedAt) : Date.now()) - Date.parse(e.startedAt)) / 1000)}</span>
            <button type="button" aria-label={t('time.editNamed', { time: tm(e.startedAt) })} onClick={() => setEdit(e)} className="grid h-9 w-9 place-items-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10"><Ico n="pencil" size={15} /></button></li>)}
          {!entries.length && <li className={`text-xs ${muted}`}>{t('report.noEntriesDay')}</li>}
        </ul>
        <div className="grid grid-cols-4 gap-1.5" role="group" aria-label={t('report.quickAdd')}>
          {[15, 30, 60].map(m => <button key={m} type="button" disabled={busyNow} onClick={() => quick(m)} aria-label={t('report.addNamed', { time: hm(m * 60) })} className="min-h-11 rounded-lg ring-1 ring-(--field-ring) font-medium hover:bg-black/5 disabled:opacity-50 sm:min-h-9 dark:hover:bg-white/10">+ {hm(m * 60)}</button>)}
          <button type="button" onClick={() => setEdit('new')} className="min-h-11 rounded-lg ring-1 ring-(--field-ring) font-medium hover:bg-black/5 sm:min-h-9 dark:hover:bg-white/10">{t('report.other')}</button>
        </div>
        <p className={`mt-2 text-xs ${muted}`}>{t('report.gapHint')}</p>
      </>}
    </div>, document.body)
  );
}

// „+ Karte hinzufügen …“: Suche über alle sichtbaren Boards, die Karte erscheint als leere Zeile
function AddCard({ onAdd, known }: { onAdd: (c: { id: string; title: string; board: string; boardName: string }) => void; known: string[] }) {
  const [open, setOpen] = useState(false), [q, setQ] = useState(''), [hits, setHits] = useState<any[]>([]);
  useEffect(() => { if (q.trim().length < 2) { setHits([]); return; } const h = setTimeout(() => api(`/search?${qs({ q, archived: 'exclude' })}`).then(setHits).catch(() => setHits([])), 250); return () => clearTimeout(h); }, [q]);
  if (!open) return <button type="button" onClick={() => setOpen(true)} className="flex min-h-11 items-center gap-1.5 rounded-lg px-1 font-medium text-brand-700 hover:underline sm:min-h-9 dark:text-brand-300 print:hidden"><Ico n="plus" size={16} />{t('report.addCard')}</button>;
  return (
    <div className="max-w-md py-1 print:hidden">
      <input autoFocus aria-label={t('report.searchCard')} placeholder={t('report.searchCard')} value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); } }}
        className="min-h-11 w-full rounded-xl bg-white px-3 text-sm ring-1 ring-(--field-ring) outline-none focus:ring-2 focus:ring-brand-600 sm:min-h-9 dark:bg-zinc-800" />
      <ul className="mt-1 space-y-0.5">{hits.filter(h => !known.includes(h.id)).slice(0, 8).map(h => <li key={h.id}><button type="button" onClick={() => { onAdd({ id: h.id, title: h.title, board: h.boardId, boardName: h.board }); setOpen(false); setQ(''); }} className="flex w-full items-baseline gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-black/5 dark:hover:bg-white/10"><span className="truncate font-medium">{h.title}</span><span className={`truncate text-xs ${muted}`}>{h.board} · {h.list}</span></button></li>)}</ul>
    </div>
  );
}

// Liste je Tag (Handy immer, Desktop wählbar): heute zuerst, nur bis heute
function DayList({ cols, entries, x, refresh, onOpenCard }: { cols: Col[]; entries: TEntry[]; x: Ctx; refresh: () => void; onOpenCard: Props['onOpenCard'] }) {
  const [add, setAdd] = useState<string | null>(null);
  const tm = (iso: string) => new Date(iso).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
  const days = cols.filter(c => !c.future).reverse();
  return <div className="flex flex-col gap-3">
    {days.map(c => {
      const es = entries.filter(e => dayKey(new Date(e.startedAt)) === c.key), sum = es.reduce((a, e) => a + ((e.endedAt ? Date.parse(e.endedAt) : Date.now()) - Date.parse(e.startedAt)) / 1000, 0);
      if (!es.length && !c.today) return null;
      return <section key={c.key} className={panel} aria-label={c.label}>
        <h2 className="flex justify-between border-b border-black/5 pb-2 font-semibold dark:border-white/10"><span>{c.today ? t('report.todayLabel', { day: c.label }) : c.label}</span><span className="tabular-nums">{hm(sum)}</span></h2>
        <ul>{es.map(e => { const card = x.cards.get(e.cardId), b = card && x.boards.get(card.board); return (
          <li key={e.id} className="flex min-h-14 items-center gap-3 border-b border-black/5 last:border-0 dark:border-white/10">
            <span className={`w-24 shrink-0 text-xs tabular-nums ${muted}`}>{tm(e.startedAt)}–{e.endedAt ? tm(e.endedAt) : '…'}</span>
            <span className="min-w-0 flex-1"><button type="button" onClick={() => card && onOpenCard(card.board, card.id)} className="block max-w-full truncate text-left font-medium hover:underline">{card?.title ?? '–'}</button>
              <span className={`block truncate text-xs ${muted}`}>{b?.name}{card?.archived && ` · ${t('archive.reportMark')}`}{e.manual && ` · ${t('report.manual')}`}</span></span>
            {e.endedAt ? <span className="tabular-nums">{hm((Date.parse(e.endedAt) - Date.parse(e.startedAt)) / 1000)}</span> : <span className="text-xs font-semibold text-red-700 dark:text-red-400">● {t('report.running')}</span>}
          </li>); })}</ul>
        {add === c.key ? <ListAdd day={c.key} onDone={() => { setAdd(null); refresh(); }} />
          : <button type="button" onClick={() => setAdd(c.key)} className="mt-1 flex min-h-11 items-center gap-1.5 font-medium text-brand-700 hover:underline dark:text-brand-300 print:hidden"><Ico n="plus" size={16} />{t('report.addTime')}</button>}
      </section>;
    })}
    {!entries.length && <p className={`text-sm ${muted}`}>{t('report.emptyWeek')}</p>}
  </div>;
}
// Nachtragen in der Liste: erst Karte suchen, dann Beginn/Ende
function ListAdd({ day, onDone }: { day: string; onDone: () => void }) {
  const [card, setCard] = useState<{ id: string; title: string } | null>(null), d = fromKey(day);
  if (!card) return <div className="mt-2"><AddCardInline onPick={setCard} onCancel={onDone} /></div>;
  return <div className="mt-2"><p className="mb-1 text-sm font-medium">{card.title}</p><DayEntryForm cardId={card.id} day={d} init={{ start: '09:00', end: '10:00' }} onDone={onDone} /></div>;
}
function AddCardInline({ onPick, onCancel }: { onPick: (c: { id: string; title: string }) => void; onCancel: () => void }) {
  const [q, setQ] = useState(''), [hits, setHits] = useState<any[]>([]);
  useEffect(() => { if (q.trim().length < 2) { setHits([]); return; } const h = setTimeout(() => api(`/search?${qs({ q, archived: 'exclude' })}`).then(setHits).catch(() => setHits([])), 250); return () => clearTimeout(h); }, [q]);
  return <div>
    <input autoFocus aria-label={t('report.searchCard')} placeholder={t('report.searchCard')} value={q} onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); onCancel(); } }} className="min-h-11 w-full rounded-xl bg-white px-3 text-sm ring-1 ring-(--field-ring) outline-none focus:ring-2 focus:ring-brand-600 dark:bg-zinc-800" />
    <ul className="mt-1">{hits.slice(0, 8).map(h => <li key={h.id}><button type="button" onClick={() => onPick(h)} className="flex min-h-11 w-full items-baseline gap-2 rounded-lg px-2 text-left hover:bg-black/5 dark:hover:bg-white/10"><span className="truncate font-medium">{h.title}</span><span className={`truncate text-xs ${muted}`}>{h.board}</span></button></li>)}</ul>
  </div>;
}

// Beginn/Ende an einem festen Tag (Stundenzettel, Liste): nur Uhrzeiten, eingetippt wie in der Datumsauswahl („930“ = 9:30, ↑/↓ = Viertelstunde).
// Ende vor oder gleich Beginn = am Folgetag (Eintrag über Mitternacht); laufender Timer: nur Beginn, Ende erst mit „Timer jetzt beenden“
function TimeInput({ label, value, onChange, id }: { label: string; value: string; onChange: (v: string) => void; id: string }) {
  const bad = !!value && !parseTime(value);
  return (
    <label className="flex flex-col gap-1 text-xs text-zinc-600 dark:text-zinc-300">{label}
      <span className={`flex min-h-11 items-center gap-1.5 rounded-lg bg-white px-2.5 sm:min-h-9 dark:bg-zinc-800 ${bad ? 'ring-2 ring-red-600 dark:ring-red-400' : 'ring-1 ring-(--field-ring) focus-within:ring-2 focus-within:ring-brand-500'}`}>
        <Ico n="clock" size={16} />
        <input id={id} value={value} inputMode="numeric" autoComplete="off" enterKeyHint="done" maxLength={5} aria-invalid={bad || undefined}
          onChange={e => onChange(typeTime(e.target.value))} onBlur={() => { const p = parseTime(value); if (p) onChange(p); }}
          onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); onChange(stepTime(parseTime(value), e.key === 'ArrowUp' ? 1 : -1)); } }}
          className="w-full min-w-0 bg-transparent text-sm font-medium tabular-nums text-zinc-900 outline-none dark:text-zinc-100" />
      </span>
    </label>
  );
}
function DayEntryForm({ cardId, day, entry, init, onDone }: { cardId: string; day: Date; entry?: TEntry; init?: { start: string; end: string }; onDone: (changed: boolean) => void }) {
  const base = entry ? new Date(entry.startedAt) : day, running = !!entry && !entry.endedAt;
  const [start, setStart] = useState(entry ? hhmmOf(new Date(entry.startedAt)) : init?.start ?? '09:00');
  const [end, setEnd] = useState(entry?.endedAt ? hhmmOf(new Date(entry.endedAt)) : init?.end ?? (running ? hhmmOf(new Date()) : '10:00'));
  const [stop, setStop] = useState(false), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const withEnd = !running || stop, s = parseTime(start), e = parseTime(end);
  const next = !!(s && e && withEnd && e <= s);
  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault(); setErr('');
    if (!s || (withEnd && !e)) return setErr(t('report.badTime'));
    const from = at(base, s), to = withEnd ? at(next ? new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1) : base, e!) : null;
    setBusy(true);
    try {
      if (entry) await api(`/time-entries/${entry.id}`, 'PATCH', { startedAt: from.toISOString(), ...(to ? { endedAt: to.toISOString() } : {}) });
      else await api(`/cards/${cardId}/time-entries`, 'POST', { startedAt: from.toISOString(), endedAt: to!.toISOString() });
      onDone(true);
    } catch (x) { setErr((x as Error).message); setBusy(false); }
  };
  const uid = useRef(Math.random().toString(36).slice(2)).current;
  return (
    <form onSubmit={submit} onKeyDown={ev => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); onDone(false); } }} className="space-y-2 rounded-xl bg-black/5 p-3 dark:bg-white/5">
      <p className={`text-xs ${muted}`}>{base.toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
      <div className="grid grid-cols-2 gap-2">
        <TimeInput id={`${uid}-s`} label={t('time.begin')} value={start} onChange={setStart} />
        {withEnd ? <div><TimeInput id={`${uid}-e`} label={next ? t('report.endNextDay') : t('time.end')} value={end} onChange={setEnd} /></div>
          : <label className="flex min-h-11 items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={stop} onChange={ev => setStop(ev.target.checked)} />{t('time.stopNow')}</label>}
      </div>
      {running && stop && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={stop} onChange={ev => setStop(ev.target.checked)} />{t('time.stopNow')}</label>}
      <p className={`text-xs ${muted}`}>{t('report.timeHint')}</p>
      {err && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{err}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="min-h-11 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-60 sm:min-h-9">{entry ? t('common.save') : t('time.enter')}</button>
        <button type="button" onClick={() => onDone(false)} className="min-h-11 rounded-lg bg-black/5 px-3 text-sm hover:bg-black/10 sm:min-h-9 dark:bg-white/10 dark:hover:bg-white/20">{t('common.cancel')}</button>
      </div>
    </form>
  );
}

function entriesCsv(es: TEntry[], x: Ctx, withPerson: boolean, name: string) {
  const d = (iso: string) => new Date(iso), date = (iso: string) => d(iso).toLocaleDateString(LOCALE), time = (iso: string) => d(iso).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
  const areaOf = (cid: string) => { const c = x.cards.get(cid); const l = c?.labels.find(id => x.area.has(id)); return l ? x.area.get(l)! : ''; };
  const head = [t('report.colDate'), t('report.colStart'), t('report.colEnd'), t('report.colHours'), ...(withPerson ? [t('report.person')] : []), t('report.project'), t('report.board'), t('report.list'), t('report.card'), ...(x.areaName ? [x.areaName] : []), t('report.colOrigin'), t('report.colEditedBy')];
  download(name, csv([head, ...es.map(e => { const c = x.cards.get(e.cardId), b = c && x.boards.get(c.board), end = e.endedAt ?? new Date().toISOString();
    return [date(e.startedAt), time(e.startedAt), e.endedAt ? time(e.endedAt) : t('report.running'), hours((Date.parse(end) - Date.parse(e.startedAt)) / 1000), ...(withPerson ? [e.name] : []), b?.projectName ?? '', b?.name ?? '', c?.list ?? '', c?.title ?? '', ...(x.areaName ? [areaOf(e.cardId)] : []), e.manual ? t('report.manual') : t('report.timer'), e.editedBy ?? '']; })]));
}

// ---------- Projektzeiten: Berichte und Anpassen ----------
function ProjectTimes({ s, set, me, views, projectName, onOpenCard }: { s: State; set: (p: Partial<State>) => void; me: { id: string; name: string }; views: TimeViews; projectName: string; onOpenCard: Props['onOpenCard'] }) {
  const mobile = useMedia('(max-width: 639px)');
  const r = range(s.period), prev = previous(s.period);
  const rep = useReport('project', s.project, r), prevRep = useReport('project', s.project, prev);
  const data = rep.data, people = !!data?.people;
  const groups = data ? areaGroups(data) : [], area = groups.includes(s.area ?? '') ? s.area : groups[0] ?? null;
  const { cols: tcols, colOf } = timeCols(s.period, data?.facts ?? []);
  const x = data && ctxOf(data, area, colOf, tcols);
  // Bericht → Zeilen und Spalten; ohne Bereich (keine exklusive Gruppe) fällt „Bereich“ auf „Board“ zurück, ohne Personen auf „Board“
  const fix = (d: Dim): Dim => (d === 'area' && !area) || (d === 'person' && !people) ? 'board' : d;
  const cfg = s.rep === 'custom' ? { rows: s.rows, col: s.col } : PRESETS[s.rep];
  const rows = [...new Set(cfg.rows.map(fix))], col = fix(cfg.col);
  const fl: Filters = { ...s.fl, person: people ? s.fl.person : undefined };
  const pv = x && pivot(data!.facts, rows, col === rows[0] ? 'time' : col, x, fl);
  const st = x && stats(data!.facts, x, fl), prevTotal = prevRep.data && x ? prevRep.data.facts.filter(f => (!fl.board || ctxOf(prevRep.data!, area, colOf, tcols).cards.get(f.c)?.board === fl.board)).reduce((a, f) => a + f.s, 0) : undefined;
  const [chartOpen, setChartOpen] = useState(() => localStorage.getItem('pinak.report.chart') !== '0');
  const toggleChart = () => { setChartOpen(!chartOpen); try { localStorage.setItem('pinak.report.chart', chartOpen ? '0' : '1'); } catch { /* privater Modus */ } };
  const reps: [Rep, string, string][] = [
    ...(groups.length ? [['area', t('report.repArea'), t('report.repAreaSub', { group: area! })] as [Rep, string, string]] : []),
    ['board', t('report.repBoard'), t('report.repBoardSub')],
    ...(people ? [['people', t('report.repPeople'), groups.length ? t('report.repPeopleSub', { group: area! }) : t('report.repPeopleBoardSub')] as [Rep, string, string]] : []),
    ['all', t('report.repAll'), t('report.repAllSub')],
  ];
  const pickRep = (k: Rep) => set({ rep: k, ...(k === 'all' ? { period: { kind: 'all', off: 0 } } : s.period.kind === 'all' ? { period: { kind: 'month', off: 0 } } : {}), ...(k === 'custom' ? { rows, col } : {}) });
  const dimOpts: [Dim, string][] = ([['board', t('report.board')], ['card', t('report.card')], ['list', t('report.list')], ...(area ? [['area', area]] : []), ...(people ? [['person', t('report.person')]] : [])] as [Dim, string][]);
  const colOpts: [Dim, string][] = [['time', t('report.colTime')], ...(area ? [['area', area] as [Dim, string]] : []), ...(people ? [['person', t('report.person')] as [Dim, string]] : []), ['board', t('report.board')]];
  const boards = data?.boards ?? [];
  const nFilter = (fl.board ? 1 : 0) + (fl.person ? 1 : 0) + (fl.origin && fl.origin !== 'all' ? 1 : 0) + (fl.done ? 1 : 0);
  const repName = reps.find(e => e[0] === s.rep)?.[1] ?? t('report.custom');
  const dimLabel = (d: Dim) => d === 'area' ? area ?? '' : d === 'time' ? t('report.colTime') : t(`report.${d}` as 'report.board');
  const exportTable = () => pv && download(`projektzeiten-${dayKey(r.from)}.csv`, csv([[rows.map(dimLabel).join(' ▸ '), ...pv.cols.map(c => c.label), t('report.sum'), t('report.share')],
    ...flatten(pv.rows).map(n => ['  '.repeat(n.path.length - 1) + n.label, ...pv.cols.map(c => hours(n.vals[c.key] ?? 0)), hours(n.total), pct(n.total, pv.total)]),
    [t('report.sum'), ...pv.cols.map(c => hours(pv.totals[c.key] ?? 0)), hours(pv.total), '100 %']]));
  const exportEntries = async () => { try { entriesCsv(await fetchEntries('project', s.project, r.from, r.to), x!, true, `projektzeiten-eintraege-${dayKey(r.from)}.csv`); } catch (e) { fail(e as Error); } };
  return <>
    <div className="flex flex-wrap items-center gap-2 print:hidden">
      {views.projects.length > 1 && <select aria-label={t('report.project')} className={`${sel} ${chev}`} value={s.project ?? ''} onChange={e => set({ project: e.target.value, fl: {}, area: null })}>{views.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
      <PeriodNav period={s.period} kinds={['week', 'month', 'year', 'all']} onChange={p => set({ period: p, ...(s.rep === 'all' && p.kind !== 'all' ? { rep: 'board' } : {}) })} />
      <span className="flex-1" />
      <FilterMenu fl={fl} n={nFilter} boards={boards} users={people ? data?.users ?? [] : []} onChange={f => set({ fl: f })} />
      <Menu label={mobile ? '' : t('report.export')} icon="download" items={[
        { label: t('report.print'), hint: t('report.printHint'), icon: 'printer', run: () => print() },
        { label: t('report.csvTable'), hint: t('report.csvTableHint'), icon: 'file', run: exportTable, disabled: !pv },
        { label: t('report.csvEntries'), hint: people ? t('report.csvEntriesHint') : t('report.peopleOffShort'), icon: 'list', run: exportEntries, disabled: !people || !x },
      ]} />
    </div>
    <div className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1 print:hidden sm:mx-0 sm:flex-wrap sm:px-0" role="group" aria-label={t('report.reports')}>
      {reps.map(([k, l, sub]) => <button key={k} type="button" aria-pressed={s.rep === k} onClick={() => pickRep(k)} className={`flex shrink-0 flex-col items-start justify-center rounded-xl border px-3.5 py-1.5 text-left text-sm font-semibold transition ${s.rep === k ? 'border-brand-600 bg-brand-600/5 ring-1 ring-brand-600' : 'border-(--field-ring) bg-white hover:bg-zinc-50 dark:bg-zinc-800 dark:hover:bg-zinc-700'}`}>{l}<span className={`text-xs font-normal ${muted}`}>{sub}</span></button>)}
      <button type="button" aria-pressed={s.rep === 'custom'} onClick={() => pickRep('custom')} className={`flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 text-sm font-medium transition ${s.rep === 'custom' ? 'border-brand-600 bg-brand-600/5 ring-1 ring-brand-600' : 'border-(--field-ring) bg-white hover:bg-zinc-50 dark:bg-zinc-800 dark:hover:bg-zinc-700'}`}><Ico n="sliders" size={16} />{t('report.custom')}</button>
    </div>
    {(s.rep === 'custom' || (groups.length > 1 && rows.concat(col).includes('area'))) && <div className={`${panel} flex flex-wrap items-center gap-x-4 gap-y-2 print:hidden`}>
      {s.rep === 'custom' && <>
        <label className="flex items-center gap-2 text-sm"><span className={muted}>{t('report.rows')}</span><select className={`${sel} ${chev}`} value={rows[0]} onChange={e => set({ rows: [e.target.value as Dim, ...rows.slice(1).filter(d => d !== e.target.value)], col: col === e.target.value ? 'time' : col })}>{dimOpts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="flex items-center gap-2 text-sm"><span className={muted}>{t('report.thenBy')}</span><select className={`${sel} ${chev}`} value={rows[1] ?? ''} onChange={e => set({ rows: e.target.value ? [rows[0], e.target.value as Dim] : [rows[0]] })}><option value="">—</option>{dimOpts.filter(o => o[0] !== rows[0]).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <label className="flex items-center gap-2 text-sm"><span className={muted}>{t('report.cols')}</span><select className={`${sel} ${chev}`} value={col} onChange={e => set({ col: e.target.value as Dim })}>{colOpts.filter(o => !rows.includes(o[0])).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
        <span className="flex items-center gap-2 text-sm"><span className={muted}>{t('report.values')}</span><Seg label={t('report.values')} value={s.vals} options={[['h', t('report.hours')], ['pct', t('report.share')]]} onChange={v => set({ vals: v })} /></span>
      </>}
      {groups.length > 1 && <label className="flex items-center gap-2 text-sm"><span className={muted}>{t('report.areaGroup')}</span><select className={`${sel} ${chev}`} value={area ?? ''} onChange={e => set({ area: e.target.value })}>{groups.map(g => <option key={g} value={g}>{g}</option>)}</select></label>}
    </div>}
    <PrintHead title={`${t('report.projects')} · ${projectName}`} lines={[`${rangeLabel(s.period)} · ${repName} (${rows.map(dimLabel).join(' ▸ ')} × ${dimLabel(col === rows[0] ? 'time' : col)})`, ...(nFilter ? [t('report.filterCount', { n: nFilter })] : [])]} me={me.name} />
    {!people && data && <p role="note" className="rounded-xl bg-amber-500/15 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">{t('report.peopleOff')}</p>}
    <Loading q={rep} />
    {st && pv && <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
        <Kpi value={hm0(st.total)} label={t('report.total')} extra={<Compare cur={st.total} prev={prevTotal} partial={prev?.partial} kind={s.period.kind} />} />
        {area && rows[0] === 'area' && pv.rows[0] ? <Kpi value={pct(pv.rows[0].total, pv.total)} label={pv.rows[0].label} /> : people ? <Kpi value={String(st.people)} label={t('report.peopleCount')} /> : <Kpi value={String(st.boards)} label={t('report.boardsCount')} />}
        <Kpi value={String(st.cards)} label={t('report.cardsCount')} />
        <Kpi value={pct(st.manualShare, 1)} label={t('report.manualKpi')} />
      </div>
      {area && (() => { const none = pv.rows.find(n => n.key === NONE && rows[0] === 'area'); return none && none.total / pv.total > 0.1 ? <p role="note" className={`text-sm ${muted}`}>{t('report.noAreaHint', { pct: pct(none.total, pv.total), group: area })}</p> : null; })()}
      <section className={`${panel} print:hidden`} aria-label={t('report.chart')}>
        <button type="button" aria-expanded={chartOpen} onClick={toggleChart} className="flex min-h-11 w-full items-center gap-2 text-left font-semibold sm:min-h-9"><span className="flex-1">{t('report.chart')}</span><span className={`text-sm font-normal ${muted}`}>{chartOpen ? t('report.collapse') : t('report.expand')}</span><Chev open={chartOpen} /></button>
        {chartOpen && <Chart pv={pv} time={col === 'time' || col === rows[0]} />}
      </section>
      <section className={panel} aria-label={t('report.table')}>
        {mobile ? <MobileTable pv={pv} vals={s.vals} dots={col === 'time' || col === rows[0]} /> : <PivotTable pv={pv} vals={s.vals} rowTitle={rows.map(dimLabel).join(' ▸ ')} people={people} scope={{ project: s.project, from: r.from, to: r.to }} dots={col === 'time' || col === rows[0]} onOpenCard={onOpenCard} />}
      </section>
      {(data!.trashed > 0 || nFilter > 0) && <p className={`text-xs ${muted}`}>{nFilter > 0 && t('report.filterCount', { n: nFilter })}{data!.trashed > 0 && ` ${t('report.trashed', { time: hm(data!.trashed) })}`}</p>}
      <p className={`hidden text-xs print:block`}>{t('report.printFoot')}</p>
    </>}
  </>;
}
const hm0 = (sec: number) => hm(sec) === '–' ? '0:00' : hm(sec);
const flatten = (ns: Node[]): Node[] => ns.flatMap(n => [n, ...flatten(n.kids)]);
const Kpi = ({ value, label, extra }: { value: string; label: string; extra?: ReactNode }) => <div className={panel}><b className="block text-2xl font-semibold tabular-nums">{value}</b><span className={`block truncate text-sm ${muted}`}>{label}</span>{extra && <span className="block">{extra}</span>}</div>;

function FilterMenu({ fl, n, boards, users, onChange }: { fl: Filters; n: number; boards: { id: string; name: string }[]; users: { id: string; name: string }[]; onChange: (f: Filters) => void }) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!open) return; const f = (e: MouseEvent) => !box.current?.contains(e.target as globalThis.Node) && setOpen(false); const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); } };
    addEventListener('mousedown', f); addEventListener('keydown', k); requestAnimationFrame(() => box.current?.querySelector<HTMLElement>('select')?.focus()); return () => { removeEventListener('mousedown', f); removeEventListener('keydown', k); }; }, [open]);
  const lab = 'flex flex-col gap-1 text-sm';
  return (
    <div ref={box} className="relative">
      <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)} className={`${ctl} ${n ? 'border-brand-600 text-brand-700 dark:text-brand-300' : ''}`}><Ico n="filter" size={16} /><span className="sr-only sm:not-sr-only">{t('report.filter')}</span>{n > 0 && <><span aria-hidden="true" className="rounded-full bg-brand-600 px-1.5 text-xs font-bold leading-5 text-white">{n}</span><span className="sr-only"> {t('report.filterActiveSr', { n })}</span></>}</button>
      {open && <div role="dialog" aria-label={t('report.filter')} className="anim-pop absolute right-0 top-full z-30 mt-1 flex w-72 flex-col gap-3 rounded-xl bg-white p-3 shadow-xl ring-1 ring-black/10 dark:bg-zinc-800 dark:ring-white/10">
        <label className={lab}>{t('report.board')}<select className={`${sel} ${chev}`} value={fl.board ?? ''} onChange={e => onChange({ ...fl, board: e.target.value || undefined })}><option value="">{t('report.allBoards')}</option>{boards.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        {users.length > 0 && <label className={lab}>{t('report.person')}<select className={`${sel} ${chev}`} value={fl.person ?? ''} onChange={e => onChange({ ...fl, person: e.target.value || undefined })}><option value="">{t('report.allPeople')}</option>{users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}</select></label>}
        <label className={lab}>{t('report.colOrigin')}<select className={`${sel} ${chev}`} value={fl.origin ?? 'all'} onChange={e => onChange({ ...fl, origin: e.target.value as Filters['origin'] })}><option value="all">{t('report.originAll')}</option><option value="timer">{t('report.timer')}</option><option value="manual">{t('report.manual')}</option></select></label>
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9"><input type="checkbox" checked={!!fl.done} onChange={e => onChange({ ...fl, done: e.target.checked })} />{t('report.doneOnly')}</label>
        <div className="flex justify-between"><button type="button" disabled={!n} onClick={() => onChange({})} className="rounded-lg px-2 py-1.5 text-sm hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/10">{t('report.reset')}</button><button type="button" onClick={() => setOpen(false)} className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700">{t('report.done')}</button></div>
      </div>}
    </div>
  );
}

// Diagramm (nur Zusatz, aria-hidden; die Tabelle ist die Quelle): Zeitspalten = gestapelte Säulen nach der ersten Zeilenstufe, sonst waagrechte Balken je Zeile
function Chart({ pv, time }: { pv: ReturnType<typeof pivot>; time: boolean }) {
  const top = pv.rows.slice(0, 7), rest = pv.rows.slice(7);
  const series = [...top.map((n, i) => ({ label: n.label, color: PALETTE[i], vals: n.vals, total: n.total })), ...(rest.length ? [{ label: t('report.more'), color: PALETTE[7], total: rest.reduce((a, n) => a + n.total, 0), vals: rest.reduce((a, n) => { for (const k in n.vals) a[k] = (a[k] ?? 0) + n.vals[k]; return a; }, {} as Record<string, number>) }] : [])];
  const legend = <div className={`mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs ${muted}`}>{(time ? series : pv.cols.map((c, i) => ({ label: c.label, color: PALETTE[Math.min(i, 7)] }))).map(sr => <span key={sr.label} className="flex items-center gap-1.5"><i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: sr.color }} />{sr.label}</span>)}</div>;
  if (time) {
    const max = Math.max(1, ...pv.cols.map(c => pv.totals[c.key] ?? 0));
    return <div aria-hidden="true" className="mt-2">
      <div className="flex h-36 items-end gap-1.5 sm:gap-2.5">{pv.cols.map(c => <div key={c.key} className={`flex h-full flex-1 flex-col justify-end gap-0.5 ${c.future ? 'rounded bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgba(0,0,0,.04)_6px_8px)] dark:bg-[repeating-linear-gradient(135deg,transparent_0_6px,rgba(255,255,255,.05)_6px_8px)]' : ''}`}>
        {[...series].reverse().map(sr => sr.vals[c.key] ? <i key={sr.label} className="block rounded-[3px]" style={{ height: `${(sr.vals[c.key] / max) * 100}%`, background: sr.color }} /> : null)}</div>)}</div>
      <div className="mt-1.5 flex gap-1.5 text-center text-[11px] sm:gap-2.5">{pv.cols.map(c => <span key={c.key} className={`flex-1 truncate ${c.today ? 'font-bold text-brand-700 dark:text-brand-300' : muted}`}>{c.label}<br />{c.future ? '–' : hm(pv.totals[c.key] ?? 0)}</span>)}</div>
      {legend}</div>;
  }
  const max = Math.max(1, ...pv.rows.map(n => n.total));
  return <div aria-hidden="true" className="mt-2 flex flex-col gap-1.5">
    {pv.rows.slice(0, 12).map(n => <div key={n.key} className="grid grid-cols-[minmax(0,8rem)_1fr_4rem] items-center gap-3 text-sm">
      <span className="truncate">{n.label}</span>
      <span className="flex h-5 gap-0.5 overflow-hidden rounded" style={{ width: `${(n.total / max) * 100}%` }}>{pv.cols.map((c, i) => n.vals[c.key] ? <i key={c.key} className="block" style={{ flex: n.vals[c.key], background: PALETTE[Math.min(i, 7)] }} /> : null)}</span>
      <b className="text-right tabular-nums">{hm(n.total)}</b></div>)}
    {legend}</div>;
}

function PivotTable({ pv, vals, rowTitle, people, scope, dots, onOpenCard }: { pv: ReturnType<typeof pivot>; vals: 'h' | 'pct'; rowTitle: string; people: boolean; dots: boolean; scope: { project: string | null; from: Date; to: Date }; onOpenCard: Props['onOpenCard'] }) {
  const [open, setOpen] = useState<Set<string>>(() => new Set(pv.rows.slice(0, 1).map(n => n.key)));
  const [ent, setEnt] = useState<Record<string, TEntry[] | 'loading'>>({});
  const id = (n: Node) => n.path.map(v => v.key).join('/');
  const toggle = async (n: Node) => {
    const k = id(n), next = new Set(open); if (next.has(k)) next.delete(k); else next.add(k); setOpen(next);
    if (!n.kids.length && n.cardId && people && !ent[k]) { setEnt(e => ({ ...e, [k]: 'loading' })); try { const es = await fetchEntries('project', scope.project, scope.from, scope.to, n.cardId); const who = n.path.find(v => v.userId)?.userId; setEnt(e => ({ ...e, [k]: es.filter(z => !who || z.userId === who) })); } catch (er) { fail(er as Error); } }
  };
  const cell = (v: number, of: number) => vals === 'h' ? hm(v) : pct(v, of);
  const tm = (iso: string) => new Date(iso).toLocaleString(LOCALE, { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
  const rowsOf = (ns: Node[], depth: number): ReactNode[] => ns.flatMap((n, i) => {
    const k = id(n), canOpen = n.kids.length > 0 || (!!n.cardId && people), isOpen = open.has(k) || (typeof window !== 'undefined' && matchMedia('print').matches);
    const color = dots && depth === 0 ? PALETTE[Math.min(i, 7)] : null;
    return [
      <tr key={k} className={`border-t border-black/5 dark:border-white/10 ${depth === 0 ? 'font-semibold' : ''}`}>
        <th scope="row" className="py-1.5 pr-2 text-left font-[inherit]" style={{ paddingLeft: `${0.5 + depth * 1.5}rem` }}>
          <span className="flex min-w-0 items-center gap-1.5">
            {canOpen ? <button type="button" aria-expanded={open.has(k)} aria-label={open.has(k) ? t('report.collapseNamed', { name: n.label }) : t('report.expandNamed', { name: n.label })} onClick={() => toggle(n)} className="grid h-9 w-7 shrink-0 place-items-center rounded hover:bg-black/5 print:hidden dark:hover:bg-white/10"><Chev open={open.has(k)} /></button> : <span className="w-7 shrink-0" />}
            {color && <i aria-hidden="true" className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: color }} />}
            {n.cardId ? <button type="button" onClick={() => onOpenCard(n.boardId!, n.cardId!)} className="truncate text-left hover:underline">{n.label}</button> : <span className={`truncate ${n.key === NONE ? muted : ''}`}>{n.label}</span>}
            {n.archived && <span className={`shrink-0 text-xs font-normal ${muted}`}>{t('archive.reportMark')}</span>}
            {n.run && <span className="text-xs font-semibold text-red-700 dark:text-red-400">● {t('report.running')}</span>}
          </span>
        </th>
        {pv.cols.map(c => <td key={c.key} className={`px-2 py-1.5 text-right ${c.future ? 'text-zinc-400' : ''}`}>{c.future ? '' : cell(n.vals[c.key] ?? 0, n.total)}</td>)}
        <td className="px-2 py-1.5 text-right font-semibold">{hm(n.total)}</td><td className={`px-2 py-1.5 text-right ${muted}`}>{pct(n.total, pv.total)}</td>
      </tr>,
      ...(isOpen ? (n.kids.length ? rowsOf(n.kids, depth + 1) : ent[k] === 'loading' ? [<tr key={k + '/l'}><td colSpan={pv.cols.length + 3} className={`py-1 pl-16 text-xs ${muted}`}>{t('report.loading')}</td></tr>]
        : (ent[k] || []).map(e => <tr key={e.id} className={`text-xs ${muted}`}><td colSpan={pv.cols.length + 1} className="py-1 pr-2" style={{ paddingLeft: `${2.5 + (depth + 1) * 1.5}rem` }}>{tm(e.startedAt)} – {e.endedAt ? new Date(e.endedAt).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' }) : t('report.running')} · {e.name}{e.manual && ` · ${t('report.manual')}`}{e.editedBy && ` · ${t('time.editedBy', { name: e.editedBy })}`}</td><td className="px-2 py-1 text-right tabular-nums">{hm(((e.endedAt ? Date.parse(e.endedAt) : Date.now()) - Date.parse(e.startedAt)) / 1000)}</td><td /></tr>)) : []),
    ];
  });
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-collapse text-sm tabular-nums">
        <caption className="sr-only">{rowTitle}</caption>
        <thead><tr className={`text-xs ${muted}`}><th scope="col" className="py-2 pl-2 text-left font-semibold">{rowTitle}</th>{pv.cols.map(c => <th key={c.key} scope="col" className={`px-2 py-2 text-right font-semibold ${c.today ? 'text-brand-700 dark:text-brand-300' : ''}`}>{c.label}{c.sub && <span className="block font-normal">{c.sub}</span>}</th>)}<th scope="col" className="px-2 py-2 text-right font-semibold">{t('report.sum')}</th><th scope="col" className="px-2 py-2 text-right font-semibold">{t('report.share')}</th></tr></thead>
        <tbody>{rowsOf(pv.rows, 0)}</tbody>
        <tfoot><tr className="border-t-2 border-black/10 font-semibold dark:border-white/15"><th scope="row" className="py-2 pl-2 text-left">{t('report.sum')}</th>{pv.cols.map(c => <td key={c.key} className="px-2 py-2 text-right">{c.future ? '' : vals === 'h' ? hm(pv.totals[c.key] ?? 0) : pct(pv.totals[c.key] ?? 0, pv.total)}</td>)}<td className="px-2 py-2 text-right">{hm(pv.total)}</td><td className="px-2 py-2 text-right">{pv.total ? '100 %' : '–'}</td></tr></tfoot>
      </table>
      {!pv.rows.length && <p className={`p-3 text-sm ${muted}`}>{t('report.empty')}</p>}
    </div>
  );
}
// Handy: Liste mit Summen, aufgeklappt die Werte je Spalte
function MobileTable({ pv, vals, dots }: { pv: ReturnType<typeof pivot>; vals: 'h' | 'pct'; dots: boolean }) {
  const [open, setOpen] = useState<string | null>(pv.rows[0]?.key ?? null);
  return <ul>
    {pv.rows.map((n, i) => <li key={n.key} className="border-b border-black/5 last:border-0 dark:border-white/10">
      <button type="button" aria-expanded={open === n.key} onClick={() => setOpen(open === n.key ? null : n.key)} className="flex min-h-12 w-full items-center gap-2 text-left">
        <Chev open={open === n.key} />{dots && <i aria-hidden="true" className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: PALETTE[Math.min(i, 7)] }} />}<span className="min-w-0 flex-1 truncate font-semibold">{n.label}</span><b className="tabular-nums">{hm(n.total)}</b></button>
      {open === n.key && <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 pb-3 pl-9 text-sm">{(n.kids.length ? n.kids.map(k => ({ key: k.key, label: k.label, v: k.total })) : pv.cols.filter(c => !c.future).map(c => ({ key: c.key, label: c.label, v: n.vals[c.key] ?? 0 }))).map(e => <div key={e.key} className="contents"><dt className={`truncate ${muted}`}>{e.label}</dt><dd className="text-right tabular-nums">{vals === 'h' ? hm(e.v) : pct(e.v, n.total)}</dd></div>)}</dl>}
    </li>)}
    {!pv.rows.length && <li className={`py-3 text-sm ${muted}`}>{t('report.empty')}</li>}
    <li className="flex justify-between pt-2 font-semibold"><span>{t('report.sum')}</span><span className="tabular-nums">{hm(pv.total)}</span></li>
  </ul>;
}
