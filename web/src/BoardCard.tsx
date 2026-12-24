// Karte auf dem Board: Inhalt (normal und kompakt), Vorschau der Beschreibung und der Checkliste, ziehbare Hülle
import { CSSProperties, memo, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { api } from './api';
import { useBackLayer } from './layers';
import { Avatar, Card, Ico, Label, Member, chipColors, dueState, fmtDue, fmtDur, safeHtml, textOn, tintColors, tintEdge, useNow } from './ui';
import { useDark } from './theme';
import { CardColors, Dense, DueSoon, MeCtx } from './boardCtx';
import { t } from './texts';
import { isLetter } from './shortcuts';
import { pick as pickCard, useSelection } from './selection';

const stop = (e: React.SyntheticEvent) => e.stopPropagation();

// Schwebendes Feld an einem Auslöser (Beschreibungs- und Checklisten-Vorschau): Darüberfahren öffnet es verzögert (nur mit Maus, nicht beim Ziehen), es lässt sich betreten;
// Zeigerdruck daneben, Scrollen außerhalb und Esc schließen. own: Zeigerdruck auf den Auslöser schließt nicht (dort schaltet der Klick um), Esc gibt den Fokus an ihn zurück.
function usePeek<T extends HTMLElement>(own = false) {
  const ref = useRef<T>(null), pop = useRef<HTMLDivElement>(null), timer = useRef<number>(0);
  const [pos, setPos] = useState<CSSProperties | null>(null);
  const hover = () => matchMedia('(hover: hover)').matches;
  const place = () => {
    const r = ref.current!.getBoundingClientRect(), w = Math.min(Math.max(r.width, 300), 420, innerWidth - 16);
    setPos({ position: 'fixed', left: Math.max(8, Math.min(r.left, innerWidth - w - 8)), width: w, ...(r.bottom + 6 < innerHeight * 0.6 ? { top: r.bottom + 6 } : { bottom: innerHeight - r.top + 6 }) });
  };
  const later = (fn: () => void, ms: number) => { clearTimeout(timer.current); timer.current = window.setTimeout(fn, ms); };
  const enter = (e: React.MouseEvent) => { if (hover() && e.buttons === 0) later(place, 350); }; // nicht beim Ziehen (Taste gedrückt), nicht sofort
  const leave = () => { if (hover()) later(() => setPos(null), 150); };
  const keep = () => clearTimeout(timer.current);
  const close = () => { clearTimeout(timer.current); setPos(null); };
  useEffect(() => () => clearTimeout(timer.current), []);
  useBackLayer(!!pos && !hover(), close); // per Tippen geöffnet: Zurück schließt die Vorschau, beim Darüberfahren mit der Maus kein Verlaufseintrag
  useEffect(() => {
    if (!pos) return;
    const outside = (e: Event) => !pop.current?.contains(e.target as Node) && !(own && ref.current?.contains(e.target as Node));
    const down = (e: Event) => { if (outside(e)) setPos(null); }, scroll = (e: Event) => { if (!pop.current?.contains(e.target as Node)) setPos(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setPos(null); if (own) ref.current?.focus(); } };
    addEventListener('pointerdown', down, true); addEventListener('scroll', scroll, true); addEventListener('keydown', key, true);
    return () => { removeEventListener('pointerdown', down, true); removeEventListener('scroll', scroll, true); removeEventListener('keydown', key, true); };
  }, [pos]);
  return { ref, pop, pos, place, enter, leave, keep, close };
}
// Pfeil zum Aufklappen in der Normalansicht: erst beim Darüberfahren über die Karte oder mit Tastaturfokus; ohne Maus (Touch) immer sichtbar
const REVEAL = 'opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100';
const peekBox = 'z-[80] overflow-hidden rounded-xl bg-white text-zinc-900 shadow-2xl ring-1 ring-black/10 dark:bg-zinc-800 dark:text-zinc-100 dark:ring-white/15';

// Beschreibung auf der Karte: eine Zeile Auszug. Am Desktop zeigt Darüberfahren (mit Verzögerung) eine Vorschau, die man betreten, scrollen und markieren kann (Esc schließt);
// der Pfeil klappt die Beschreibung direkt in der Karte auf (Maus, Tastatur, Handy). Ein Tippen auf die Zeile öffnet wie überall die Karte.
// Inhalt der Vorschau bzw. der aufgeklappten Beschreibung: eigene Komponente, die nur existiert, solange sie zu sehen ist. Vorher abonnierte jede Karte ihre
// Kartendaten (durch das Vorladen für alle im Speicher) und bereinigte bei jeder Änderung an irgendeiner Karte ihre Beschreibung neu – bei 5.000 Karten 1,4 s DOMParser je Klick
function DescBody({ id, onReady }: { id: string; onReady?: () => void }) {
  const q = useQuery({ queryKey: ['card', id], queryFn: () => api(`/cards/${id}`) });
  const html = q.data?.card?.description as string | undefined, clean = useMemo(() => (html ? safeHtml(html) : ''), [html]);
  useEffect(() => { if (html) setTimeout(() => onReady?.(), 0); }, [html]);
  return html ? <div className="rte" style={{ minHeight: 0 }} dangerouslySetInnerHTML={{ __html: clean }} /> : <p className="p-3 text-xs opacity-60">{q.isError ? t('common.offlineUnavailable') : t('common.loading')}</p>;
}
function DescLine({ id, text, compact = false }: { id: string; text: string; compact?: boolean }) {
  const p = usePeek<HTMLDivElement>(), uid = useId();
  const [expanded, setExpanded] = useState(false), [atEnd, setAtEnd] = useState(true);
  // Hinweis „weiter in der Karte“ nur, wenn die Vorschau abgeschnitten ist und noch nicht bis zum Ende gescrollt wurde
  const onScroll = () => { const el = p.pop.current?.firstElementChild as HTMLElement | null; if (el) setAtEnd(el.scrollTop + el.clientHeight >= el.scrollHeight - 2); };
  const toggle = (e: React.SyntheticEvent) => { stop(e); p.close(); setExpanded(v => !v); };
  const size = compact ? 'text-xs' : 'text-[13px]', tone = useContext(CardColors).bg ? '' : 'text-zinc-600 dark:text-zinc-300'; // Auszug grau, auf Kartenfarben in deren Schrift
  return (
    <div className={compact ? 'mt-0.5' : 'mt-2'}>
      <div className="flex items-start gap-1">
        {expanded
          ? <span className={`min-w-0 flex-1 font-medium ${size}`}>{t('card.description')}</span>
          : <div ref={p.ref} className={`min-w-0 flex-1 cursor-zoom-in truncate ${size} ${tone}`} onMouseEnter={e => !expanded && p.enter(e)} onMouseLeave={p.leave}>{text || <em>{t('card.description')}</em>}</div>}
        <button type="button" aria-expanded={expanded} aria-controls={uid} aria-label={expanded ? t('card.descCollapse') : t('card.descExpand')} onPointerDown={stop} onKeyDown={stop} onClick={toggle}
          className={`relative grid h-5 w-5 shrink-0 place-items-center rounded hover:bg-black/10 before:absolute before:-inset-3 before:content-[''] dark:hover:bg-white/10 ${expanded || compact ? '' : REVEAL}`}>
          <svg aria-hidden="true" viewBox="0 0 20 20" fill="currentColor" className={`h-4 w-4 transition-transform ${expanded ? 'rotate-180' : ''}`}><path d="M5.5 7.5 10 12l4.5-4.5z" /></svg>
        </button>
      </div>
      {expanded && <div id={uid} onPointerDown={stop} onClick={stop} onKeyDown={stop} className="mt-1 max-h-64 overflow-y-auto overscroll-contain rounded-lg bg-black/5 text-[13px] dark:bg-white/10"><DescBody id={id} /></div>}
      {p.pos && createPortal(
        <div ref={p.pop} role="region" aria-label={t('card.descPreview')} style={p.pos} onMouseEnter={p.keep} onMouseLeave={p.leave} onClick={stop} onPointerDown={stop} onKeyDown={stop} /* Portal: React-Ereignisse laufen sonst zur Karte (Klick öffnet sie, Zeigerdruck startet Ziehen) */
          className={peekBox}>
          <div className="max-h-[45vh] overflow-y-auto overscroll-contain" onScroll={onScroll}><DescBody id={id} onReady={onScroll} /></div>
          {!atEnd && <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-center bg-gradient-to-t from-white via-white/90 to-transparent pb-1.5 pt-6 text-[11px] text-zinc-600 dark:from-zinc-800 dark:via-zinc-800/90 dark:text-zinc-300">{t('card.descMore')}</div>}
        </div>, document.body)}
    </div>
  );
}

// Checkliste auf der Karte (kompakt und auch normal statt Fortschrittsbalken): Chip „2/5“, grün wenn alles erledigt; der Name beginnt mit dem sichtbaren „2/5“ (WCAG 2.5.3); Darüberfahren (verzögert) oder Klick/Tippen zeigt alle Punkte, dort lässt sich direkt abhaken.
// Zweiter Klick, Klick daneben, Scrollen und Esc schließen; per Tastatur (Enter) springt der Fokus aufs erste Kästchen, Esc gibt ihn an den Chip zurück.
function TaskPeek({ tasks, canEdit, onTask, className }: { tasks: Card['tasks']; canEdit: boolean; onTask?: (id: string, done: boolean) => void; className: string }) {
  const p = usePeek<HTMLButtonElement>(true), uid = useId(), focus = useRef(false);
  const total = tasks.length, done = tasks.filter(t => t.done).length;
  useEffect(() => { if (p.pos && focus.current) { focus.current = false; p.pop.current?.querySelector<HTMLElement>('input:not([disabled])')?.focus(); } }, [p.pos]);
  const click = (e: React.MouseEvent) => { stop(e); if (p.pos) p.close(); else { focus.current = e.detail === 0; p.place(); } };
  return <>
    <button ref={p.ref} type="button" aria-expanded={!!p.pos} aria-controls={p.pos ? uid : undefined} title={t('card.checklist')}
      onPointerDown={stop} onKeyDown={stop} onClick={click} onMouseEnter={e => !p.pos && p.enter(e)} onMouseLeave={p.leave}
      className={`relative tabular-nums before:absolute before:-inset-1.5 before:content-[''] hover:brightness-95 ${className}`}><Ico n="checkSquare" size={12} />{done}/{total}<span className="sr-only"> {t('card.checklistState', { done, total })}</span></button>
    {p.pos && createPortal(
      <div ref={p.pop} id={uid} role="region" aria-label={t('card.checklist')} style={p.pos} onMouseEnter={p.keep} onMouseLeave={p.leave} onClick={stop} onPointerDown={stop} onKeyDown={stop} className={peekBox}>
        <div className="max-h-[45vh] overflow-y-auto overscroll-contain p-3">
          <div className="flex items-center justify-between text-[13px] font-semibold"><span>{t('card.checklist')}</span><span className="tabular-nums text-zinc-600 dark:text-zinc-300">{done}/{total}</span></div>
          <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-black/10 dark:bg-white/10"><div className={`h-full rounded-full transition-all ${done === total ? 'bg-green-500' : 'bg-brand-500'}`} style={{ width: `${(done / total) * 100}%` }} /></div>
          <ul className="mt-2 space-y-0.5">
            {tasks.map(t => (
              <li key={t.id}><label className={`flex min-h-8 items-start gap-2 rounded-md px-1 py-1 text-[13px] ${canEdit ? 'cursor-pointer hover:bg-black/5 dark:hover:bg-white/10' : ''}`}>
                <input type="checkbox" checked={t.done} disabled={!canEdit} onChange={e => onTask?.(t.id, e.target.checked)} className="mt-0.5" />
                <span className={t.done ? 'text-zinc-500 line-through dark:text-zinc-400' : ''}>{t.text}</span></label>
              </li>
            ))}
          </ul>
        </div>
      </div>, document.body)}
  </>;
}

// pick (Mehrfachauswahl): 1 = Kästchen leer (Auswahlmodus), 2 = ausgewählt (Rand in brand-*, Häkchen, hellere Fläche ohne eigene Kartenfarbe)
export function CardBody({ c, labels, members, canEdit, onTask, lifted, pick = 0, className = '' }: { c: Card; labels: Label[]; members: Member[]; canEdit: boolean; onTask?: (id: string, done: boolean) => void; lifted?: boolean; pick?: 0 | 1 | 2; className?: string }) {
  const dense = useContext(Dense), dark = useDark();
  const { bg, fg, edge } = useContext(CardColors), soon = useContext(DueSoon).hours;
  const total = c.tasks.length, done = c.tasks.filter(t => t.done).length;
  const me = useContext(MeCtx), running = c.running.length > 0, mine = c.running.some(r => r.userId === me), now = useNow(running);
  const others = [...new Set(c.running.filter(r => r.userId !== me).map(r => members.find(m => m.userId === r.userId)?.name ?? t('card.someone')))];
  // nicht nur über die Farbe: Tooltip, Screenreader-Text und für „überfällig“ ein eigenes Symbol
  const due = c.dueDone ? 'done' : c.due ? dueState(c.due, soon) : 'plain', dueHint = due === 'late' ? t('card.overdue') : due === 'soon' ? t('card.dueSoon') : undefined;
  const timerHint = mine ? t('card.timerMine') : others.length ? t('card.timerOthers', { names: others.join(', ') }) : undefined;
  const spent = c.timeSec + c.running.reduce((a, r) => a + Math.max(0, (now - Date.parse(r.startedAt)) / 1000), 0);
  const style: CSSProperties = {};
  if (bg) style.background = bg;
  if (fg) style.color = fg; else if (bg) style.color = textOn(bg);
  if (edge) (style as Record<string, string>)['--card-edge'] = edge;
  if (lifted) style.boxShadow = `0 18px 40px rgba(0,0,0,.35)${edge ? `, inset 0 0 0 1px ${edge}` : ''}`;
  // Chip-Farben richten sich nach der Helligkeit der Karte, nicht nach dem Dunkelmodus des Systems
  const chipCls = (k: 'done' | 'late' | 'soon' | 'plain') => {
    const m = {
      default: { done: 'bg-green-500/20 font-medium text-green-800 dark:text-green-300', late: 'bg-red-500/15 font-medium text-red-700 dark:text-red-300', soon: 'bg-amber-400/30 font-medium text-amber-900 dark:bg-amber-400/20 dark:text-amber-200', plain: dense ? 'bg-black/5 text-zinc-600 dark:bg-white/10 dark:text-zinc-300' : 'text-zinc-600 dark:text-zinc-300' },
      light: { done: 'bg-green-700/20 font-semibold text-green-900', late: 'bg-red-600/15 font-semibold text-red-800', soon: 'bg-amber-400/40 font-semibold text-amber-950', plain: dense ? 'bg-black/10 text-zinc-700' : 'text-zinc-700' },
      dark: { done: 'bg-green-400/25 font-semibold text-green-200', late: 'bg-red-400/25 font-semibold text-red-200', soon: 'bg-amber-300/30 font-semibold text-amber-100', plain: dense ? 'bg-white/15 text-zinc-200' : 'text-zinc-200' },
    }[bg ? (textOn(bg) === '#ffffff' ? 'dark' : 'light') : 'default'];
    // Normalansicht ohne besonderen Zustand nur Text ohne Fläche: Farbe fällt nur auf, wenn sie etwas bedeutet; die Kompaktansicht bleibt wie bisher
    return `inline-flex items-center gap-1 rounded-md ${dense ? 'px-1 py-px' : k === 'plain' ? '' : 'px-1.5 py-0.5'} ${m[k]}`;
  };
  const dueChip = (c.due || c.dueDone) && <span title={dueHint} className={`relative ${chipCls(due)}`}>{c.dueDone ? <Ico n="check" size={12} sw={2.5} /> : <Ico n={due === 'late' ? 'alert' : 'clock'} size={12} />}{dueHint && <span className="sr-only">{dueHint}: </span>} {c.due ? fmtDue(c.due) : t('common.done')}</span>;
  const timerChip = (spent > 0 || running) && <span title={timerHint} className={`relative flex items-center gap-1 tabular-nums ${chipCls(mine ? 'late' : 'plain')}`}>{mine && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" />}<Ico n="timer" size={12} />{fmtDur(spent)}{timerHint && <span className="sr-only"> ({timerHint})</span>}</span>;
  // Sprechblase mit Zahl, wenn es Kommentare gibt (nicht nur Symbol: Tooltip und Screenreader-Text)
  const nc = c.comments ?? 0, ncText = t('card.comments', { n: nc });
  const commentChip = nc > 0 && <span className="relative inline-flex items-center gap-1" title={ncText}><Ico n="message" size={12} />{nc}<span className="sr-only"> {ncText}</span></span>;
  // Bilder: immer Symbol mit Anzahl; als Vorschau nur die im Kartendialog „Auf der Karte“ gewählten (c.images, höchstens 4)
  // Vorlage einer wiederkehrenden Karte
  // Erwähnungen im Wiki: Zahl der Seiten, die die Karte erwähnen
  const nr = c.refs ?? 0, nrText = t('card.refs', { n: nr });
  const refChip = nr > 0 && <span className="relative inline-flex items-center gap-1 opacity-80" title={nrText}><Ico n="book" size={12} />{nr}<span className="sr-only"> {nrText}</span></span>;
  const repeatChip = c.repeat && <span className="relative inline-flex items-center" title={t('card.repeat')}><Ico n="repeat" size={12} /><span className="sr-only">{t('card.repeat')}</span></span>;
  const imgChip = c.nimg > 0 && <span className="relative inline-flex items-center gap-1 opacity-80" title={t('card.images')}><Ico n="image" size={12} />{c.nimg}<span className="sr-only"> {t('card.imagesSr', { n: c.nimg })}</span></span>;
  const cardLabels = c.labelIds.map(id => labels.find(x => x.id === id)).filter((l): l is Label => !!l);
  const who = members.filter(m => c.memberIds.includes(m.userId));
  const surface = pick === 2 ? `outline-2 outline-brand-600 dark:outline-brand-400 ${bg ? '' : 'bg-brand-50 dark:bg-slate-800'}` : 'bg-white dark:bg-zinc-800';
  const box = pick > 0 && <span aria-hidden="true" className={`pointer-events-none absolute grid place-items-center rounded-full ${dense ? 'right-1.5 top-1.5 h-[18px] w-[18px]' : 'right-2.5 top-2.5 h-[22px] w-[22px]'} ${pick === 2 ? 'bg-brand-600 text-white dark:bg-brand-500' : 'border-2 border-zinc-400 bg-white dark:border-zinc-500 dark:bg-zinc-800'}`}>{pick === 2 && <Ico n="check" size={dense ? 12 : 14} sw={3} />}</span>;
  if (dense) return (
    <div style={style} className={`surface-card group/card relative ${surface} px-2 py-1.5 text-sm text-zinc-900 dark:text-zinc-100 ${className}`}>{box}
      {cardLabels.length > 0 && (
        <div className="relative mb-1 flex flex-wrap gap-1">
          {cardLabels.map(l => <span key={l.id} title={l.name || t('card.labelNoName')} className="h-1.5 w-8 rounded-full" style={{ background: chipColors(l.color).bg }} />)}
          <span className="sr-only">{t('card.labelsSr', { names: cardLabels.map(l => l.name || t('card.noName')).join(', ') })}</span>
        </div>
      )}
      <p title={c.title} className={`line-clamp-2 break-words text-[13px] font-semibold leading-snug ${pick ? 'pr-6' : ''}`}>{c.title}</p>
      {c.hasDesc && <DescLine id={c.id} text={c.excerpt} compact />}
      {(dueChip || repeatChip || total > 0 || c.nimg > 0 || c.files > 0 || nc > 0 || nr > 0 || timerChip || who.length > 0) && (
        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px]">
          {dueChip}{repeatChip}
          {total > 0 && <TaskPeek tasks={c.tasks} canEdit={canEdit} onTask={onTask} className={chipCls(done === total ? 'done' : 'plain')} />}
          {imgChip}
          {c.files > 0 && <span className="relative inline-flex items-center gap-1 opacity-80" title={t('card.files')}><Ico n="paperclip" size={12} />{c.files}<span className="sr-only"> {t('card.filesSr', { n: c.files })}</span></span>}
          {commentChip}{refChip}
          {timerChip}
          {who.length > 0 && <div className="ml-auto flex -space-x-1">{who.map(m => <Avatar key={m.userId} name={m.name} id={m.userId} color={m.color} photo={m.avatar} size={18} />)}</div>}
        </div>
      )}
    </div>
  );
  // Normalansicht: Titel, getönte Labels mit Namen, Auszug, Bilder und darunter eine Zeile mit allen Angaben (Fälligkeit, Checkliste „☑ 2/3“
  // wie in der Kompaktansicht, Anhänge, Kommentare, Zeit) und rechts den Personen. Farbe nur, wo sie etwas bedeutet (überfällig, bald fällig, erledigt)
  return (
    <div style={style} className={`surface-card group/card relative ${surface} p-3 text-sm text-zinc-900 dark:text-zinc-100 ${className}`}>{box}
      <p className={`break-words text-sm font-medium leading-snug ${pick ? 'pr-7' : ''}`}>{c.title}</p>
      {c.labelIds.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {c.labelIds.map(id => { const l = labels.find(x => x.id === id); if (!l) return null; const k = tintColors(l.color, dark); return <span key={id} className="max-w-full truncate rounded-md px-1.5 py-0.5 text-xs font-medium" style={{ background: k.bg, color: k.fg, boxShadow: bg ? tintEdge(l.color, dark) : undefined }}>{l.name || '\u00a0\u00a0\u00a0\u00a0'}</span>; })}
        </div>
      )}
      {c.hasDesc && <DescLine id={c.id} text={c.excerpt} />}
      {c.images.length > 0 && (
        <div className={`mt-2 grid gap-1 overflow-hidden rounded-lg ${c.images.length > 1 ? 'grid-cols-2' : ''}`}>
          {c.images.map(id => <img key={id} src={`/api/attachments/${id}/thumb`} alt="" loading="lazy" draggable={false} className={`w-full bg-black/5 object-cover ${c.images.length > 1 ? 'h-20' : 'max-h-44'}`} />)}
        </div>
      )}
      {(c.due || c.dueDone || c.repeat || total > 0 || c.nimg > 0 || c.files > 0 || nc > 0 || nr > 0 || spent > 0 || running || who.length > 0) && (
        <div className="mt-2 flex items-center gap-2 text-xs">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
            {dueChip}{repeatChip}
            {total > 0 && <TaskPeek tasks={c.tasks} canEdit={canEdit} onTask={onTask} className={chipCls(done === total ? 'done' : 'plain')} />}
            {imgChip}
            {c.files > 0 && <span className="relative inline-flex items-center gap-1 opacity-80" title={t('card.files')}><Ico n="paperclip" size={12} />{c.files}<span className="sr-only"> {t('card.filesSr', { n: c.files })}</span></span>}
            {commentChip}{refChip}
            {timerChip}
          </div>
          {who.length > 0 && <div className="flex shrink-0 -space-x-1.5 self-end">{who.map(m => <Avatar key={m.userId} name={m.name} id={m.userId} color={m.color} photo={m.avatar} size={22} />)}</div>}
        </div>
      )}
    </div>
  );
}

// memo: eine Karte zeichnet nur neu, wenn sich ihre Daten oder die gemeinsamen Werte ändern. Öffnen eines Dialogs, Filtern und Neuladen des Boards
// (unveränderte Karten behalten dank der Strukturgleichheit von TanStack Query ihr Objekt) zeichneten sonst bei 5.000 Karten jede Karte neu (am Handy 27 s bis zum Dialog).
// Deshalb onOpen mit der Kennung und stabile Handler/Listen aus BoardView
export const SortableCard = memo(function SortableCard({ c, labels, members, canEdit, onOpen, onTask }: { c: Card; labels: Label[]; members: Member[]; canEdit: boolean; onOpen: (id: string) => void; onTask: (id: string, done: boolean) => void }) {
  // Mehrfachauswahl: Strg/⌘ bzw. Umschalt + Klick oder Taste X wählt aus/ab, im Auswahlmodus auch ein einfacher Klick/Tippen (dann kein Ziehen); nur ab Bearbeiter
  const sel = useSelection(s => (s.ids.has(c.id) ? 2 : s.mode ? 1 : 0)), mode = useSelection(s => s.mode) && canEdit;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: c.id, disabled: !canEdit || mode });
  const key = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (mode) pickCard(c.id); else onOpen(c.id); }
    else if (canEdit && isLetter(e, 'x') && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) { e.preventDefault(); pickCard(c.id); }
  };
  const click = (e: React.MouseEvent) => { if (canEdit && (mode || e.ctrlKey || e.metaKey || e.shiftKey)) { e.preventDefault(); pickCard(c.id); } else onOpen(c.id); };
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} {...attributes} {...listeners} aria-disabled={undefined} /* dnd-kit meint „nicht ziehbar“ (Betrachter, Auswahlmodus), die Karte selbst bleibt bedienbar (öffnen, auswählen) */ role="group" tabIndex={0} aria-label={sel === 2 ? t('select.cardSelected', { title: c.title }) : c.title}
      onKeyDown={key} onClick={click} onMouseDown={e => { if (e.shiftKey && canEdit) e.preventDefault(); /* Umschalt + Klick markiert sonst Text */ (listeners as any)?.onMouseDown?.(e); /* Ziehen mit der Maus (dnd-kit) */ }} className={`scroll-mt-14 ${canEdit && !mode ? 'cursor-grab' : 'cursor-pointer'} active:brightness-95`}>
      <CardBody c={c} labels={labels} members={members} canEdit={canEdit} onTask={onTask} pick={canEdit ? sel : 0}
        className={isDragging ? 'opacity-60 shadow-none outline-2 outline-dashed outline-brand-400 [&>*]:invisible' : 'transition-shadow card-hover'} />
    </div>
  );
});
