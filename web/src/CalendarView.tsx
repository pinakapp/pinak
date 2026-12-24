import { KeyboardEvent, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DndContext, DragEndEvent, DragOverlay, MouseSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core';
import { Card, CloseBtn, Ico, Label, List, dueState, fmtDate, useMedia } from './ui';
import { toast } from './dialogs';
import { useBackLayer } from './layers';
import { DueSoon } from './boardCtx';
import { LOCALE, t, type PlainKey } from './texts';

// Kalender je Board: dieselben Karten und Filter wie das Board, nach Fälligkeit. Desktop: Monat (Ziehen auf einen Tag ändert die Fälligkeit, Uhrzeit bleibt)
// oder Agenda; Handy: immer Agenda. Ändern über ops.patchCard (offline in der Warteschlange wie jede Kartenänderung).
type State = 'done' | 'late' | 'soon' | 'plain';
const stateOf = (c: Card, soon: number): State => (c.dueDone ? 'done' : c.due ? dueState(c.due, soon) : 'plain');
// erledigt: gedämpft mit Häkchen, nicht durchgestrichen
const CHIP: Record<State, string> = {
  done: 'bg-black/[.03] text-zinc-600 dark:bg-white/5 dark:text-zinc-400', late: 'bg-red-500/15 text-red-700 dark:text-red-300',
  soon: 'bg-amber-400/30 text-amber-900 dark:bg-amber-400/20 dark:text-amber-200', plain: 'bg-black/5 text-zinc-700 dark:bg-white/10 dark:text-zinc-200',
};
const HINT: Record<State, PlainKey | null> = { done: 'calendar.done', late: 'calendar.overdue', soon: 'calendar.soon', plain: null };
const pad = (n: number) => String(n).padStart(2, '0');
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const time = (iso: string) => new Date(iso).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
const longDay = (d: Date) => d.toLocaleDateString(LOCALE, { weekday: 'long', day: 'numeric', month: 'long', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const WD = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const byDue = (a: Card, b: Card) => (a.due! < b.due! ? -1 : a.due! > b.due! ? 1 : a.pos - b.pos);
const segBtn = (on: boolean) => `min-h-11 rounded-lg px-3 text-sm font-medium transition sm:min-h-8 ${on ? 'bg-white text-brand-700 shadow-sm dark:bg-zinc-700 dark:text-white' : 'text-zinc-700 hover:bg-black/5 dark:text-zinc-200 dark:hover:bg-white/10'}`;
const navBtn = 'grid h-11 w-11 place-items-center rounded-lg text-zinc-700 transition hover:bg-black/5 sm:h-8 sm:w-8 dark:text-zinc-200 dark:hover:bg-white/10';

// onSubscribe: „Abonnieren …“ öffnet Mein Konto → Kalender-Abo mit diesem Board vorbelegt; fehlt, wenn das Kalender-Abo ausgeschaltet ist
export type CalendarProps = { cards: Card[]; lists: List[]; labels: Label[]; canEdit: boolean; mobile: boolean; filtered: boolean; onOpen: (id: string) => void; onDue: (id: string, due: string | null) => Promise<unknown>; onSubscribe?: () => void };

export function CalendarView(p: CalendarProps) {
  const [mode, setMode] = useState<'month' | 'agenda'>('month'), [month, setMonth] = useState(() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth(), 1); });
  // Unter 900 px sind die Tage zu schmal für Titel: dann immer Agenda (wie am Handy); unter 1280 px ist „Ohne Fälligkeit“ ein Knopf mit Panel
  const tight = useMedia('(max-width: 899px)'), roomy = useMedia('(min-width: 1280px)'), [side, setSide] = useState(false);
  const agenda = p.mobile || tight || mode === 'agenda';
  const shift = (k: number) => setMonth(m => new Date(m.getFullYear(), m.getMonth() + k, 1));
  const title = month.toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' });
  const undated = p.cards.filter(c => !c.due && !c.dueDone).length;
  // Karte auf einen Tag gezogen: gleiche Uhrzeit, ohne bisherige Fälligkeit 12:00; danach „Rückgängig“
  const move = (c: Card, day: string) => {
    const [y, mo, d] = day.split('-').map(Number), old = c.due ? new Date(c.due) : null;
    const next = new Date(y, mo - 1, d, old ? old.getHours() : 12, old ? old.getMinutes() : 0).toISOString();
    if (next === c.due) return;
    p.onDue(c.id, next).then(() => toast(t('calendar.moved', { title: c.title, date: fmtDate(next) }), { label: t('common.undo'), run: () => void p.onDue(c.id, c.due) })).catch(() => {});
  };
  return (
    <section aria-label={t('common.calendar')} className="surface-list mx-3 mb-3 mt-1 flex min-h-0 flex-1 flex-col p-3 sm:mx-6 sm:mb-6 sm:mt-4">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {agenda ? <h2 className="mr-auto px-1 text-base font-semibold">{t('calendar.dueCards')}</h2> : <>
          <button className={`${segBtn(false)} ring-1 ring-black/10 dark:ring-white/15`} onClick={() => { const n = new Date(); setMonth(new Date(n.getFullYear(), n.getMonth(), 1)); }}>{t('common.today')}</button>
          <button className={navBtn} aria-label={t('date.prevMonth')} title={t('date.prevMonth')} onClick={() => shift(-1)}><span className="rotate-180"><Ico n="chevronRight" size={18} /></span></button>
          <button className={navBtn} aria-label={t('date.nextMonth')} title={t('date.nextMonth')} onClick={() => shift(1)}><Ico n="chevronRight" size={18} /></button>
          <h2 aria-live="polite" className="mr-auto px-1 text-base font-semibold">{title}</h2>
          {!roomy && <button id="cal-side-btn" aria-expanded={side} aria-controls="cal-side" onClick={() => setSide(!side)} className={`${segBtn(side)} flex items-center gap-1.5 ring-1 ring-black/10 dark:ring-white/15`}>
            {t('calendar.noDue')} <span className="rounded-md bg-black/5 px-1.5 text-xs font-medium tabular-nums dark:bg-white/10">{undated}</span></button>}
        </>}
        {p.onSubscribe && <button title={t('calendar.subscribeLabel')} onClick={p.onSubscribe} className={`${segBtn(false)} flex items-center gap-1.5 ring-1 ring-black/10 dark:ring-white/15`}><Ico n="calendarPlus" size={16} />{t('calendar.subscribe')}</button>}
        {!p.mobile && !tight && <div className="flex gap-0.5 rounded-xl bg-black/5 p-0.5 dark:bg-white/10" role="group" aria-label={t('calendar.mode')}>
          <button className={segBtn(mode === 'month')} aria-pressed={mode === 'month'} onClick={() => setMode('month')}>{t('calendar.month')}</button>
          <button className={segBtn(mode === 'agenda')} aria-pressed={mode === 'agenda'} onClick={() => setMode('agenda')}>{t('calendar.agenda')}</button>
        </div>}
      </div>
      {agenda ? <Agenda {...p} /> : <Month {...p} month={month} onMove={move} roomy={roomy} side={side} setSide={setSide} />}
    </section>
  );
}

// Karten im Panel „+ n weitere“ ziehen unter eigener Id (dieselbe Karte steht evtl. auch in der Zelle)
const cardId = (id: unknown) => String(id).replace(/^more:/, '');
type More = { k: string; d: Date; left: number; top: number; width: number };

function Month({ cards, lists, labels, canEdit, filtered, month, onOpen, onMove, roomy, side, setSide }: CalendarProps & { month: Date; onMove: (c: Card, day: string) => void; roomy: boolean; side: boolean; setSide: (v: boolean) => void }) {
  const [drag, setDrag] = useState<string | null>(null), [more, setMore] = useState<More | null>(null);
  const wrap = useRef<HTMLDivElement>(null), sideRef = useRef<HTMLElement>(null), moreRef = useRef<HTMLDivElement>(null);
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }));
  const first = new Date(month.getFullYear(), month.getMonth(), 1), lead = (first.getDay() + 6) % 7, days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const weeks = Math.ceil((lead + days) / 7), today = dayKey(new Date());
  const cells = Array.from({ length: weeks * 7 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - lead + i));
  const byDay = new Map<string, Card[]>();
  for (const c of [...cards].filter(c => c.due).sort(byDue)) { const k = dayKey(new Date(c.due!)); byDay.set(k, [...(byDay.get(k) ?? []), c]); }
  const undated = cards.filter(c => !c.due && !c.dueDone).sort((a, b) => a.pos - b.pos);
  const color = (c: Card) => labels.find(l => c.labelIds.includes(l.id))?.color;
  const listName = (c: Card) => lists.find(l => l.id === c.listId)?.name ?? '';
  const panel = !roomy && side;
  // Panels (Ohne Fälligkeit, + n weitere) während des Ziehens nur ausblenden, danach schließen; sonst läge das Panel über den Zieltagen
  const end = (e: DragEndEvent) => { setDrag(null); setMore(null); if (!roomy) setSide(false); const c = cards.find(x => x.id === cardId(e.active.id)), k = e.over && String(e.over.id); if (c && k?.startsWith('day:')) onMove(c, k.slice(4)); };
  const active = cards.find(c => c.id === (drag && cardId(drag)));
  const openMore = (k: string, d: Date, el: HTMLElement) => {
    const w = wrap.current!.getBoundingClientRect(), r = el.getBoundingClientRect(), width = Math.max(r.width + 16, 260);
    setMore({ k, d, width, top: Math.max(0, r.top - w.top - 8), left: Math.max(0, Math.min(r.left - w.left - 8, w.width - width)) });
  };
  const closeMore = (refocus = true) => { const k = more?.k; setMore(null); if (refocus && k) requestAnimationFrame(() => wrap.current?.querySelector<HTMLElement>(`[data-day="${k}"] [data-more]`)?.focus()); };
  useEffect(() => { if (more) moreRef.current?.querySelector<HTMLElement>('button')?.focus(); }, [more?.k]);
  useEffect(() => { if (!roomy && side) sideRef.current?.querySelector<HTMLElement>('button')?.focus(); }, [side, roomy]);
  useEffect(() => { setMore(null); }, [month]);
  useBackLayer(!!more, () => closeMore(false)); useBackLayer(panel, () => setSide(false)); // Zurück schließt „+ n weitere“ bzw. die Seitenleiste
  // Klick daneben schließt die Panels
  useEffect(() => {
    if (!more && !panel) return;
    const down = (e: Event) => { const t = e.target as Element;
      if (more && !moreRef.current?.contains(t) && !t.closest?.('[data-more]')) setMore(null);
      if (panel && !sideRef.current?.contains(t) && !t.closest?.('#cal-side-btn')) setSide(false); };
    addEventListener('pointerdown', down, true); return () => removeEventListener('pointerdown', down, true);
  }, [more, panel]);
  const esc = (e: KeyboardEvent, f: () => void) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); f(); } };
  const moreCards = more ? byDay.get(more.k) ?? [] : [];
  return (
    <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={e => setDrag(String(e.active.id))} onDragCancel={() => { setDrag(null); setMore(null); if (!roomy) setSide(false); }} onDragEnd={end}>
      <div ref={wrap} className="relative flex min-h-0 flex-1 gap-3">
        <div className="flex min-w-0 flex-1 flex-col">
          <div aria-hidden="true" className="grid grid-cols-7 gap-1 px-0.5 pb-1 text-xs font-semibold text-zinc-600 dark:text-zinc-300">{WD.map((w, i) => <span key={w} className={`px-1 ${i >= 5 ? 'font-bold text-(--we-fg)' : ''}`}>{w}</span>)}</div>
          <div className="grid min-h-0 flex-1 grid-cols-7 gap-1" style={{ gridTemplateRows: `repeat(${weeks}, minmax(5.5rem, 1fr))` }}>
            {cells.map(d => <Day key={dayKey(d)} d={d} out={d.getMonth() !== month.getMonth()} today={dayKey(d) === today} cards={byDay.get(dayKey(d)) ?? []} canEdit={canEdit} color={color} listName={listName} onOpen={onOpen} moreOpen={more?.k === dayKey(d)} onMore={openMore} />)}
          </div>
        </div>
        {(roomy || side) && <aside id="cal-side" ref={sideRef} aria-labelledby="cal-undated" onKeyDown={roomy ? undefined : e => esc(e, () => { setSide(false); document.getElementById('cal-side-btn')?.focus(); })}
          className={`flex w-60 shrink-0 flex-col gap-2 overflow-y-auto rounded-lg p-2 ${roomy ? 'bg-black/[.03] dark:bg-white/5' : `absolute inset-y-0 right-0 z-20 w-64 bg-zinc-100 shadow-xl ring-1 ring-black/10 dark:bg-zinc-800 dark:ring-white/15 ${drag ? 'invisible' : ''}`}`}>
          <h3 id="cal-undated" className="flex items-center gap-2 px-1 text-sm font-semibold">{t('calendar.noDue')} <span className="rounded-md bg-black/5 px-1.5 text-xs font-medium text-zinc-700 dark:bg-white/10 dark:text-zinc-200">{undated.length}</span></h3>
          <p className="px-1 text-xs text-zinc-600 dark:text-zinc-300">{canEdit ? t('calendar.dragHint') : t('calendar.undatedHint')}</p>
          {undated.map(c => <Chip key={c.id} c={c} canEdit={canEdit} color={color(c)} sub={listName(c)} onOpen={onOpen} big />)}
          {!undated.length && <p className="px-1 text-xs text-zinc-600 dark:text-zinc-300">{filtered ? t('calendar.noneFiltered') : t('calendar.none')}</p>}
        </aside>}
        {more && <div ref={moreRef} role="dialog" aria-label={t('calendar.allOn', { day: longDay(more.d) })} onKeyDown={e => esc(e, closeMore)} style={{ left: more.left, top: more.top, width: more.width }}
          className={`anim-pop absolute z-30 flex max-h-[min(24rem,100%)] flex-col gap-0.5 overflow-y-auto rounded-xl bg-white p-2 shadow-2xl ring-1 ring-black/10 dark:bg-zinc-800 dark:ring-white/15 ${drag ? 'invisible' : ''}`}>
          <div className="mb-1 flex items-center justify-between gap-2 pl-1">
            <h3 className="text-sm font-semibold">{longDay(more.d)}</h3>
            <CloseBtn onClick={() => closeMore()} className="sm:h-8 sm:w-8" />
          </div>
          {moreCards.map(c => <Chip key={c.id} id={`more:${c.id}`} c={c} canEdit={canEdit} color={color(c)} sub={listName(c)} onOpen={onOpen} />)}
        </div>}
      </div>
      <DragOverlay dropAnimation={null}>{active && <div className="w-48 rotate-2 rounded-md bg-white px-2 py-1 text-xs font-medium shadow-lg dark:bg-zinc-800">{active.title}</div>}</DragOverlay>
    </DndContext>
  );
}

function Day({ d, out, today, cards, canEdit, color, listName, onOpen, moreOpen, onMore }: { d: Date; out: boolean; today: boolean; cards: Card[]; canEdit: boolean; color: (c: Card) => string | undefined; listName: (c: Card) => string; onOpen: (id: string) => void; moreOpen: boolean; onMore: (k: string, d: Date, el: HTMLElement) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `day:${dayKey(d)}`, disabled: !canEdit });
  const we = d.getDay() % 6 === 0; // Sa/So im Sandton
  // Passen nicht alle Karten in die Zelle, steht statt der letzten „+ n weitere“ (vorher liefen sie unsichtbar aus der Zelle)
  const box = useRef<HTMLDivElement>(null), cell = useRef<HTMLDivElement | null>(null), [fit, setFit] = useState(99);
  useLayoutEffect(() => {
    const el = box.current; if (!el || !cards.length) return;
    const f = () => { const h = (el.firstElementChild as HTMLElement | null)?.offsetHeight || 20; setFit(Math.max(1, Math.floor((el.clientHeight + 2) / (h + 2)))); };
    const ro = new ResizeObserver(f); ro.observe(el); f(); return () => ro.disconnect();
  }, [cards.length > 0]);
  // Nachbarmonat ohne Fläche, nur feiner Rand (deutlicher absetzen)
  const shown = cards.length > fit ? Math.max(1, fit - 1) : cards.length, rest = cards.length - shown;
  return (
    <div ref={el => { setNodeRef(el); cell.current = el; }} data-day={dayKey(d)} role="group" aria-label={`${longDay(d)}${today ? t('calendar.todaySr') : ''}${cards.length ? `, ${t('common.cards', { n: cards.length })}` : ''}`} aria-current={today ? 'date' : undefined}
      className={`flex min-h-0 flex-col gap-0.5 overflow-hidden rounded-lg p-1 ${isOver ? 'bg-brand-50 outline-2 outline-dashed outline-brand-500 dark:bg-brand-950' : today ? 'bg-brand-50 shadow-sm ring-[1.5px] ring-inset ring-brand-500 dark:bg-brand-950 dark:ring-brand-400' : out ? `ring-1 ring-inset ring-black/[.07] dark:ring-white/[.07] ${we ? 'bg-(--we-out)' : ''}` : we ? 'bg-(--we-cell) shadow-sm' : 'bg-white shadow-sm dark:bg-zinc-800/80'}`}>
      <span aria-hidden="true" className={`grid h-5 min-w-5 shrink-0 place-self-start place-items-center rounded-full px-1 text-xs font-semibold ${today ? 'bg-brand-600 text-white' : out ? 'font-medium text-zinc-600 dark:text-zinc-400' : 'text-zinc-700 dark:text-zinc-200'}`}>{d.getDate() === 1 ? d.toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' }) : d.getDate()}</span>
      <div ref={box} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-hidden">
        {cards.slice(0, shown).map(c => <Chip key={c.id} c={c} canEdit={canEdit} color={color(c)} sub={listName(c)} onOpen={onOpen} />)}
        {rest > 0 && <button data-more aria-expanded={moreOpen} aria-haspopup="dialog" onClick={() => cell.current && onMore(dayKey(d), d, cell.current)}
          className="shrink-0 rounded-md px-1.5 py-0.5 text-left text-xs font-semibold text-zinc-700 hover:bg-black/5 dark:text-zinc-200 dark:hover:bg-white/10">
          {t('calendar.more', { n: rest })}<span className="sr-only">{t('calendar.moreSr', { day: longDay(d) })}</span></button>}
      </div>
    </div>
  );
}

function Chip({ c, id, canEdit, color, sub, onOpen, big = false }: { c: Card; id?: string; canEdit: boolean; color?: string; sub: string; onOpen: (id: string) => void; big?: boolean }) {
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({ id: id ?? c.id, disabled: !canEdit });
  const s = stateOf(c, useContext(DueSoon).hours), hint = HINT[s] && t(HINT[s]);
  const extra = `${hint ? `, ${hint}` : ''}${sub ? t('calendar.listSr', { name: sub }) : ''}`; // nur für Screenreader; der sichtbare Text steht vorn im Namen (WCAG 2.5.3)
  return (
    <button ref={setNodeRef} {...attributes} {...listeners} title={`${c.title}${c.due ? `, ${time(c.due)}` : ''}${extra}`} onClick={() => onOpen(c.id)}
      style={{ borderLeftColor: color ?? 'transparent' }}
      className={`relative flex shrink-0 items-center gap-1 rounded-md border-l-[3px] text-left ${big ? 'min-h-11 bg-white px-2 py-1.5 text-sm shadow-sm sm:min-h-9 dark:bg-zinc-800' : `px-1.5 py-0.5 text-xs ${CHIP[s]}`} ${canEdit ? 'cursor-grab' : 'cursor-pointer'} ${isDragging ? 'opacity-40' : ''}`}>
      {!big && s === 'late' && <Ico n="alert" size={12} />}{!big && s === 'done' && <Ico n="check" size={12} sw={2.5} />}
      <span className={`min-w-0 flex-1 truncate ${s === 'done' ? 'font-normal' : 'font-medium'}`}>{c.title}</span>
      {!big && c.due && <span className="shrink-0 tabular-nums"><span className="sr-only">, </span>{time(c.due)}</span>}
      <span className="sr-only">{extra}</span>
    </button>
  );
}

function Agenda({ cards, lists, labels, filtered, onOpen }: CalendarProps) {
  const [undatedOpen, setUndatedOpen] = useState(false);
  const t0 = startOfDay(new Date()), t1 = new Date(t0.getFullYear(), t0.getMonth(), t0.getDate() + 1).getTime();
  const dated = cards.filter(c => c.due).sort(byDue);
  const late = dated.filter(c => !c.dueDone && new Date(c.due!).getTime() < t0.getTime());
  const days = new Map<string, Card[]>();
  for (const c of dated) if (new Date(c.due!).getTime() >= t0.getTime()) { const k = dayKey(new Date(c.due!)); days.set(k, [...(days.get(k) ?? []), c]); }
  const undated = cards.filter(c => !c.due && !c.dueDone).sort((a, b) => a.pos - b.pos);
  const head = (k: string) => { const d = new Date(`${k}T00:00:00`), ms = d.getTime(); return ms === t0.getTime() ? t('calendar.todayHead', { day: longDay(d) }) : ms === t1 ? t('calendar.tomorrowHead', { day: longDay(d) }) : longDay(d); };
  const item = (late: boolean) => (c: Card) => <AgendaItem key={c.id} c={c} late={late} list={lists.find(l => l.id === c.listId)?.name ?? ''} labels={labels.filter(l => c.labelIds.includes(l.id) && l.name)} onOpen={onOpen} />;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-2"><div className="max-w-3xl">
      {!late.length && !days.size && <p className="px-1 py-4 text-sm text-zinc-600 dark:text-zinc-300">{filtered ? t('calendar.emptyFiltered') : t('calendar.empty')}</p>}
      {late.length > 0 && <section aria-labelledby="ag-late">
        <h3 id="ag-late" className="flex items-center gap-1.5 px-1 pb-1.5 pt-1 text-sm font-semibold text-red-700 dark:text-red-300"><Ico n="alert" size={16} />{t('calendar.lateHead')} <span className="sr-only">:</span><span className="rounded-md bg-red-500/15 px-1.5 text-xs">{late.length}</span></h3>
        <ul className="space-y-1.5">{late.map(item(true))}</ul>
      </section>}
      {[...days].map(([k, cs]) => <section key={k} aria-labelledby={`ag-${k}`} className="mt-3">
        <h3 id={`ag-${k}`} className="px-1 pb-1.5 text-sm font-semibold text-zinc-700 dark:text-zinc-200">{head(k)}</h3>
        <ul className="space-y-1.5">{cs.map(item(false))}</ul>
      </section>)}
      {undated.length > 0 && <div className="mt-4">
        <button aria-expanded={undatedOpen} aria-controls="ag-undated" onClick={() => setUndatedOpen(!undatedOpen)} className="flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-sm font-semibold text-zinc-700 hover:bg-black/5 sm:min-h-9 dark:text-zinc-200 dark:hover:bg-white/10">
          <span className={`transition-transform ${undatedOpen ? '' : '-rotate-90'}`}><Ico n="chevron" size={16} /></span>{t('calendar.noDueCount', { n: undated.length })}
        </button>
        {undatedOpen && <ul id="ag-undated" className="mt-1.5 space-y-1.5">{undated.map(item(false))}</ul>}
      </div>}
    </div></div>
  );
}

// Unter einer Tagesüberschrift genügt die Uhrzeit; unter „Überfällig“ Tag und Uhrzeit (ohne führende Null)
const lateWhen = (iso: string) => { const d = new Date(iso); return d.toLocaleString(LOCALE, { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }), hour: '2-digit', minute: '2-digit' }); };

function AgendaItem({ c, late, list, labels, onOpen }: { c: Card; late: boolean; list: string; labels: Label[]; onOpen: (id: string) => void }) {
  const s = stateOf(c, useContext(DueSoon).hours), hint = HINT[s] && t(HINT[s]);
  return (
    <li>
      <button onClick={() => onOpen(c.id)} className="flex min-h-11 w-full items-start gap-2 rounded-lg bg-white px-3 py-2 text-left shadow-sm transition hover:shadow dark:bg-zinc-800" style={{ borderLeft: `3px solid ${labels[0]?.color ?? 'transparent'}` }}>
        <span className="min-w-0 flex-1">
          <span className={`block ${s === 'done' ? 'font-normal text-zinc-600 dark:text-zinc-400' : 'font-medium'}`}>{c.title}</span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-600 dark:text-zinc-300">
            {c.due && <span className={`relative inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium ${CHIP[s]}`}>{s === 'late' ? <Ico n="alert" size={12} /> : s === 'done' ? <Ico n="check" size={12} sw={2.5} /> : <Ico n="clock" size={12} />}{hint && <span className="sr-only">{hint}: </span>}{late ? lateWhen(c.due) : time(c.due)}</span>}
            {list && <span>{list}</span>}
            {labels.length > 0 && <span>{labels.map(l => l.name).join(', ')}</span>}
            {c.chkTotal > 0 && <span className="tabular-nums">{c.chkDone}/{c.chkTotal}</span>}
          </span>
        </span>
      </button>
    </li>
  );
}
