import { useEffect, useRef, useState } from 'react';
import { useBackLayer } from './layers';
import { createPortal } from 'react-dom';
import { Avatar, Card, Ico, Label, LabelGroup, Member, btn, byGroup, danger, useMedia } from './ui';
import { t } from './texts';
import { openSearch } from './Search';
import { searchTerms } from './snippet';

// ---------- Ansichtsfilter (nur im Browser; Zustand in der URL und je Board auf dem Gerät) ----------
export type Filter = { m: string[]; l: string[]; d: string[]; s: string[]; q: string };
type ArrKey = 'm' | 'l' | 'd' | 's';
const EMPTY: Filter = { m: [], l: [], d: [], s: [], q: '' };
const DUE_OPTS = [{ k: 'overdue', t: 'filter.overdue' }, { k: 'today', t: 'filter.today' }, { k: 'week', t: 'filter.week' }, { k: 'nodue', t: 'filter.noDue' }] as const;
const STATUS_OPTS = [{ k: 'open', t: 'filter.open' }, { k: 'done', t: 'common.done' }] as const;
const countFilter = (f: Filter) => f.m.length + f.l.length + f.d.length + f.s.length + (f.q ? 1 : 0);
export const readFilter = (board: string): Filter => {
  const q = new URLSearchParams(location.search), list = (k: string) => q.get(k)?.split(',').filter(Boolean) ?? [];
  if (['m', 'l', 'd', 's', 'q'].some(k => q.has(k))) return { m: list('m'), l: list('l'), d: list('d'), s: list('s'), q: q.get('q') ?? '' };
  try { return { ...EMPTY, ...JSON.parse(localStorage.getItem(`pinak:filter:${board}`) ?? '{}') }; } catch { return EMPTY; }
};
export const writeFilter = (board: string, f: Filter) => {
  const q = new URLSearchParams();
  (['m', 'l', 'd', 's'] as const).forEach(k => f[k].length && q.set(k, f[k].join(',')));
  if (f.q) q.set('q', f.q);
  history.replaceState(history.state, '', location.pathname + (q.toString() ? `?${q}` : '')); // Zustand behalten (Ebene für die Zurück-Taste, layers.ts)
  try { localStorage.setItem(`pinak:filter:${board}`, JSON.stringify(f)); } catch { /* ignorieren */ }
};
const dueMatch = (c: Card, k: string) => {
  if (k === 'nodue') return !c.due;
  if (!c.due || c.dueDone) return false; // überfällig/heute/Woche gelten nur für offene Karten
  const due = new Date(c.due), sod = new Date(), wk = new Date();
  sod.setHours(0, 0, 0, 0); wk.setTime(sod.getTime()); wk.setDate(wk.getDate() + 7);
  if (k === 'overdue') return due < new Date();
  if (k === 'today') return due >= sod && due.getTime() < sod.getTime() + 864e5;
  return due >= sod && due < wk;
};
// Labels: innerhalb einer Gruppe (bzw. der Labels ohne Gruppe) „oder“, zwischen den Gruppen „und“; „Ohne <Gruppe>“ (`none:<id>`, nur exklusive Gruppen)
// zählt zu seiner Gruppe; „Ohne Label“ (`none`, gar kein Label) gilt mit „oder“ zu allem anderen. Ohne Gruppen also wie früher: alles „oder“.
export const labelTest = (sel: string[], labels: Label[], groups: LabelGroup[]) => {
  const gOf = new Map(labels.map(l => [l.id, l.groupId && groups.some(g => g.id === l.groupId) ? l.groupId : ''])), by = new Map<string, string[]>();
  for (const x of sel) if (x !== 'none') { const g = x.startsWith('none:') ? x.slice(5) : gOf.get(x) ?? ''; by.set(g, [...(by.get(g) ?? []), x]); }
  const hit = (c: Card, x: string) => (x.startsWith('none:') ? !c.labelIds.some(i => gOf.get(i) === x.slice(5)) : c.labelIds.includes(x));
  return (c: Card) => !sel.length || (sel.includes('none') && c.labelIds.length === 0) || (by.size > 0 && [...by.values()].every(xs => xs.some(x => hit(c, x))));
};
// innerhalb eines Filters „oder“, zwischen den Filtern „und“
// found: Karten, die der Server zur Suche gefunden hat (ganze Beschreibung, Kommentare); im Browser zählen Titel und Auszug
export const matches = (c: Card, f: Filter, lt: (c: Card) => boolean, found?: Set<string> | null) =>
  (!f.m.length || f.m.some(x => (x === 'none' ? c.memberIds.length === 0 : c.memberIds.includes(x)))) &&
  lt(c) &&
  (!f.d.length || f.d.some(x => dueMatch(c, x))) &&
  (!f.s.length || f.s.some(x => (x === 'done' ? c.dueDone : !c.dueDone))) &&
  (!f.q || (h => searchTerms(f.q).every(w => h.includes(w)))(`${c.title} ${c.excerpt}`.toLowerCase()) || !!found?.has(c.id)); // alle Wörter, wie die Suche im Server

function Opt({ checked, onToggle, children }: { checked: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} onClick={onToggle} className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-black/5 sm:min-h-0 dark:hover:bg-white/10">
      <span className={`grid h-4 w-4 shrink-0 place-items-center rounded border text-[10px] leading-none ${checked ? 'border-brand-600 bg-brand-600 text-white' : 'border-zinc-400/60'}`}>{checked && <Ico n="check" size={10} sw={3.5} />}</span>
      {children}
    </button>
  );
}

// Auswahl je Filterbereich für die Filterliste (FilterPanel)
const noneDot = <span className="h-3 w-6 shrink-0 rounded-full border border-dashed border-zinc-500 bg-white" />;
type FilterProps = { f: Filter; set: (f: Filter) => void; labels: Label[]; groups: LabelGroup[]; members: Member[]; meId: string };
function filterParts({ f, set, labels, groups, members, meId }: FilterProps) {
  const tog = (k: ArrKey, v: string) => set({ ...f, [k]: f[k].includes(v) ? f[k].filter(x => x !== v) : [...f[k], v] });
  return {
    m: <>
      {members.map(m => <Opt key={m.userId} checked={f.m.includes(m.userId)} onToggle={() => tog('m', m.userId)}><Avatar name={m.name} id={m.userId} color={m.color} photo={m.avatar} size={20} /><span className="truncate">{m.name}{m.userId === meId ? ` ${t('common.meMark')}` : ''}</span></Opt>)}
      <Opt checked={f.m.includes('none')} onToggle={() => tog('m', 'none')}><span className="grid h-5 w-5 place-items-center rounded-full border border-dashed border-zinc-400 text-[10px]">∅</span>{t('filter.unassigned')}</Opt>
    </>,
    l: labels.length > 0 && <>
      {byGroup(labels, groups).map(({ g, ls }) => ls.length > 0 && <div key={g?.id ?? ''}>
        {groups.length > 0 && <p className="px-2 pb-0.5 pt-1.5 text-xs text-zinc-600 dark:text-zinc-300">{g ? g.name : t('common.moreLabels')}</p>}
        {g?.exclusive && <Opt checked={f.l.includes(`none:${g.id}`)} onToggle={() => tog('l', `none:${g.id}`)}>{noneDot}<span className="truncate">{t('filter.withoutGroup', { group: g.name })}</span></Opt>}
        {ls.map(l => <Opt key={l.id} checked={f.l.includes(l.id)} onToggle={() => tog('l', l.id)}><span className="h-3 w-6 shrink-0 rounded-full" style={{ background: l.color }} /><span className="truncate">{l.name || t('filter.noName')}</span></Opt>)}
      </div>)}
      {/* „Ohne Label“ gilt für alle Gruppen, deshalb abgesetzt und nicht unter der letzten Gruppe */}
      <div className="mt-1.5 border-t border-zinc-200 pt-1.5 dark:border-zinc-700">
        <Opt checked={f.l.includes('none')} onToggle={() => tog('l', 'none')}>{noneDot}{t('filter.noLabel')}</Opt>
      </div>
    </>,
    d: DUE_OPTS.map(o => <Opt key={o.k} checked={f.d.includes(o.k)} onToggle={() => tog('d', o.k)}>{t(o.t)}</Opt>),
    s: STATUS_OPTS.map(o => <Opt key={o.k} checked={f.s.includes(o.k)} onToggle={() => tog('s', o.k)}>{t(o.t)}</Opt>),
  };
}

// Filter-Symbol in der Kopfzeile (blau mit Zahl aktiver Filter): Suche und alle Filter in einer Auswahlliste, am Desktop unter dem Knopf, am Handy als Sheet von unten.
// „/“ öffnet die Liste mit dem Fokus im Suchfeld (nicht beim Tippen und nicht über einem Dialog).
export function FilterPanel({ tb, tbBase, shown, total, archived, onArchive, ...fp }: FilterProps & { tb: string; tbBase: string; shown: number; total: number; archived: number; onArchive: () => void }) {
  const { f, set, groups } = fp, [open, setOpen] = useState(false), n = countFilter(f), parts = filterParts(fp), mobile = useMedia('(max-width: 639px)');
  const btnRef = useRef<HTMLButtonElement>(null), boxRef = useRef<HTMLDivElement>(null), qRef = useRef<HTMLInputElement>(null);
  const close = () => { setOpen(false); btnRef.current?.focus(); };
  useBackLayer(open, close); // Zurück schließt den Filter
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('[role="dialog"]') || (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault(); setOpen(true); setTimeout(() => qRef.current?.focus());
    };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && close();
    const down = (e: Event) => { if (!mobile && !boxRef.current?.contains(e.target as Node) && !btnRef.current?.contains(e.target as Node)) setOpen(false); }; // am Desktop schließt ein Klick daneben
    addEventListener('keydown', k); addEventListener('pointerdown', down, true);
    return () => { removeEventListener('keydown', k); removeEventListener('pointerdown', down, true); };
  }, [open, mobile]);
  const head = 'px-2 pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400';
  const panel = (
    <div ref={boxRef} role="dialog" aria-label={t('filter.title')} className={mobile
      ? 'anim-sheet absolute inset-x-0 bottom-0 flex max-h-[85dvh] flex-col rounded-t-2xl bg-white text-zinc-900 shadow-2xl dark:bg-zinc-800 dark:text-zinc-100'
      : 'anim-pop absolute right-0 top-full z-30 mt-2 flex max-h-[75vh] w-80 flex-col rounded-xl bg-white text-left text-zinc-900 shadow-2xl ring-1 ring-black/10 dark:bg-zinc-800 dark:text-zinc-100 dark:ring-white/15'}>
      <div className="overflow-y-auto overscroll-contain px-3 pt-3">
        <h2 className="px-2 text-base font-semibold">{t('filter.title')}</h2>
        <label className="mt-3 flex h-11 items-center gap-2 rounded-lg bg-white px-2.5 text-zinc-600 ring-1 ring-(--field-ring) focus-within:ring-2 focus-within:ring-brand-500 sm:h-9 dark:bg-zinc-800 dark:text-zinc-300 dark:focus-within:ring-brand-400">
          <Ico n="search" size={16} />
          <input ref={qRef} autoFocus={!mobile} value={f.q} onChange={e => set({ ...f, q: e.target.value })} placeholder={t('filter.searchPlaceholder')} aria-label={t('filter.search')} className="min-w-0 flex-1 bg-transparent text-sm text-zinc-900 outline-none placeholder:text-zinc-500 dark:text-zinc-100 dark:placeholder:text-zinc-400" />
          {f.q ? <button type="button" aria-label={t('filter.searchClear')} onClick={() => { set({ ...f, q: '' }); qRef.current?.focus(); }} className="-mr-2.5 grid h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-black/5 sm:-mr-1 sm:h-7 sm:w-7 dark:hover:bg-white/10"><Ico n="x" size={14} /></button>
            : !mobile && <kbd aria-hidden="true" title={t('filter.slashKey')} className="rounded px-1.5 font-sans text-[11px] ring-1 ring-(--field-ring)">/</kbd>}
        </label>
        {/* Weiter zur Suche über alle Boards, mit dem Text aus dem Feld */}
        <button type="button" onClick={() => { setOpen(false); openSearch(f.q.trim()); }} className="mt-1 flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-left text-sm font-medium text-brand-700 hover:bg-black/5 sm:min-h-8 dark:text-brand-300 dark:hover:bg-white/10">
          <Ico n="search" size={15} /><span className="min-w-0">{f.q.trim() ? t('filter.searchAllFor', { q: f.q.trim() }) : t('filter.searchAll')}</span><span aria-hidden="true">→</span>
        </button>
        <h3 className={head}>{t('common.members')}</h3>{parts.m}
        {parts.l && <><h3 className={head}>{groups.length ? t('common.traits') : t('common.labels')}</h3>{parts.l}</>}
        <h3 className={head}>{t('common.due')}</h3>{parts.d}
        <h3 className={head}>{t('common.status')}</h3>{parts.s}
        {/* Archiv: für alle Rollen, nur wenn es nicht leer ist */}
        {archived > 0 && <>
          <div className="mx-2 mt-3 h-px bg-black/10 dark:bg-white/10" role="separator" />
          <button type="button" onClick={() => { setOpen(false); onArchive(); }} className="mt-1 flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-black/5 sm:min-h-0 dark:hover:bg-white/10">
            <span className="text-zinc-600 dark:text-zinc-300"><Ico n="archive" size={16} /></span><span className="flex-1">{t('archive.filterEntry', { n: archived })}</span><span className="text-zinc-500 dark:text-zinc-400"><Ico n="chevronRight" size={16} /></span>
          </button>
        </>}
      </div>
      <div className="mt-2 flex items-center gap-2 border-t border-black/5 px-3 pt-2 pb-[max(.75rem,env(safe-area-inset-bottom))] dark:border-white/10">
        <button type="button" disabled={!n} onClick={() => set(EMPTY)} className={`${danger} min-h-11 disabled:opacity-40 sm:min-h-0`}>{t('common.reset')}</button>
        <span role="status" className="ml-auto text-xs tabular-nums text-zinc-600 dark:text-zinc-300">{n > 0 ? t('filter.shown', { shown, total }) : t('common.cards', { n: total })}</span>
        <button type="button" onClick={close} className={`${btn} min-h-11 sm:min-h-0`}>{t('common.finish')}</button>
      </div>
    </div>
  );
  return (
    <div className="relative">
      <button ref={btnRef} type="button" className={n ? `${tbBase} bg-brand-600 text-white hover:bg-brand-700` : tb} title={t('filter.button')} aria-label={n ? t('filter.titleActive', { n }) : t('filter.title')} aria-haspopup="dialog" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        <Ico n="filter" />
        {n > 0 && <span aria-hidden="true" className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-white px-1 text-[11px] font-semibold leading-none text-brand-700 shadow">{n}</span>}
      </button>
      {open && (mobile ? createPortal(<div className="anim-fade fixed inset-0 z-[60] bg-black/30" onMouseDown={e => e.target === e.currentTarget && close()}>{panel}</div>, document.body) : panel)}
    </div>
  );
}
