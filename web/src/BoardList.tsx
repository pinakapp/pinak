// Liste auf dem Board: Kopf mit Menü, Karten, Hinzufügen; am Handy die Reiter mit den Listennamen
import { RefObject, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { confirmDialog } from './dialogs';
import { useBackLayer } from './layers';
import { Card, Editable, Ico, Label, List, ListSort, Member, SORT_TEXT, useMedia } from './ui';
import { Dense, Tone } from './boardCtx';
import { SortableCard } from './BoardCard';
import { t } from './texts';

// Kartenzahl einer Liste als Marke neben dem Namen: wird nie abgeschnitten, hat vollen Kontrast, liest sich nicht als Teil des Titels (Screenreader: „3 Karten“, gefiltert „2 von 5 Karten“)
// Ohne Fläche als grauer Text; auf Glas-Listen bleibt die Fläche (sonst zu wenig Kontrast über dem Bild)
const pill = 'relative inline-flex h-5 shrink-0 items-center rounded-md text-xs tabular-nums';
const PLAIN_PILL = 'px-0.5 text-zinc-600 dark:text-zinc-300';
// Ziehgriff und „+“ im Listenkopf erst beim Darüberfahren oder mit Tastaturfokus in der Kopfzeile; ohne Maus (Touch) immer sichtbar.
// Das Menü „…“ bleibt immer sichtbar
const REVEAL = 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100';
function CountPill({ shown, total, className = PLAIN_PILL }: { shown: number; total: number; className?: string }) {
  const full = shown === total ? t('common.cards', { n: total }) : t('list.countFiltered', { shown, n: total });
  return <span title={full} className={`${pill} ${className}`}><span aria-hidden="true">{shown === total ? total : `${shown}/${total}`}</span><span className="sr-only">{full}</span></span>;
}
// Kennzeichen einer Endliste (Listenkopf, Handy-Reiter): Zielflagge in der Schriftfarbe des Namens, neutral, weil Endlisten auch „Verworfen“ o. Ä. sein können
const DoneMark = ({ label = t('list.finalHint') }: { label?: string }) => (
  <span role="img" aria-label={label} title={t('list.finalHint')} className="shrink-0"><Ico n="flag" size={16} sw={2} /></span>
);

// Menü „…“ im Listenkopf: Endliste ein/aus, Liste löschen (Pfeiltasten, Esc gibt den Fokus an den Knopf zurück)
// Archiv: „Alle Karten archivieren …“ nur die Projektleitung (lead, unabhängig vom Schloss), „Archiv dieser Liste“ alle, sobald Karten der Liste im Archiv liegen
function ListMenu({ l, cards, open: openCards, manage, lead, sort, onSort, onDone, onDelete, onArchiveAll, onShowArchive }: { l: List; cards: number; open: number; manage: boolean; lead: boolean; sort: ListSort | null; onSort: (s: ListSort | null) => void; onDone: (done: boolean) => void; onDelete: () => void; onArchiveAll: () => void; onShowArchive: () => void }) {
  const [open, setOpen] = useState(false), ref = useRef<HTMLDivElement>(null), btnRef = useRef<HTMLButtonElement>(null), mid = useId(), archived = l.archived ?? 0;
  const close = (focus = true) => { setOpen(false); if (focus) btnRef.current?.focus(); };
  useBackLayer(open, () => close(false)); // Zurück schließt das Menü
  useEffect(() => {
    if (!open) return;
    (ref.current?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ?? ref.current?.querySelector<HTMLElement>('[role^="menuitem"]'))?.focus();
    const down = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener('pointerdown', down, true);
    return () => removeEventListener('pointerdown', down, true);
  }, [open]);
  const keys = (e: React.KeyboardEvent) => {
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []), i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus(); }
    else if (e.key === 'Tab') setOpen(false);
  };
  const toggleDone = async () => {
    close();
    if (!l.done && openCards > 0 && !(await confirmDialog(t('list.finalConfirm', { name: l.name, n: openCards }), { label: t('list.finalConfirmOk'), danger: false }))) return;
    onDone(!l.done);
  };
  const item = 'flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm outline-offset-[-2px] hover:bg-black/5 focus:bg-black/5 dark:hover:bg-white/10 dark:focus:bg-white/10 sm:min-h-9';
  return (
    <div ref={ref} className="relative" onKeyDown={keys}>
      <button ref={btnRef} aria-label={t('list.actionsFor', { name: l.name })} title={t('list.actions')} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? mid : undefined} onClick={() => setOpen(!open)}
        className={`grid h-11 w-11 place-items-center rounded-lg transition hover:bg-black/5 dark:hover:bg-white/10 sm:h-7 sm:w-7 ${open ? 'bg-black/5 dark:bg-white/10' : ''}`}><Ico n="more" size={18} sw={3} /></button>
      {open && (
        <div id={mid} role="menu" aria-label={t('list.menu', { name: l.name })} className="anim-pop absolute right-0 top-full z-30 mt-1 w-64 rounded-xl bg-white p-1.5 text-zinc-900 shadow-xl ring-1 ring-black/10 dark:bg-zinc-800 dark:text-zinc-100 dark:ring-white/15">
          <div role="group" aria-labelledby={`${mid}-s`}>
            <div id={`${mid}-s`} className="px-2.5 pb-1 pt-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-600 dark:text-zinc-300">{t('list.sort')}</div>
            {([[null, t('list.sortOwn'), ''], ['due_asc', t('list.sortDueAsc'), 'sortAsc'], ['due_desc', t('list.sortDueDesc'), 'sortDesc']] as const).map(([v, label, icon]) => (
              <button key={label} role="menuitemradio" aria-checked={sort === v} tabIndex={-1} className={item} onClick={() => { close(); if (sort !== v) onSort(v); }}>
                <span className={`grid h-4 w-4 shrink-0 place-items-center rounded-full border ${sort === v ? 'border-brand-600' : 'border-(--field-ring)'}`}>{sort === v && <span className="h-2 w-2 rounded-full bg-brand-600" />}</span>
                <span className="flex-1">{label}</span>{icon && <span className="text-zinc-500 dark:text-zinc-400"><Ico n={icon} size={15} sw={2} /></span>}
              </button>
            ))}
          </div>
          {manage && <>
          <div className="my-1 h-px bg-black/10 dark:bg-white/10" role="separator" />
          <button role="menuitemcheckbox" aria-checked={!!l.done} tabIndex={-1} className={item} onClick={toggleDone}>
            <span className={`grid h-4 w-4 shrink-0 place-items-center rounded border ${l.done ? 'border-brand-600 bg-brand-600 text-white' : 'border-(--field-ring)'}`}>{l.done && <Ico n="check" size={10} sw={3.5} />}</span>
            <span><span className="block">{t('list.useAsFinal')}</span><span className="block text-xs text-zinc-600 dark:text-zinc-300">{t('list.finalShort')}</span></span>
          </button>
          </>}
          {((lead && cards > 0) || archived > 0) && <>
          <div className="my-1 h-px bg-black/10 dark:bg-white/10" role="separator" />
          {lead && cards > 0 && <button role="menuitem" tabIndex={-1} className={item} onClick={() => { close(false); onArchiveAll(); }}><Ico n="archive" size={16} /><span className="flex-1">{t('archive.menuArchiveAll')}</span></button>}
          {archived > 0 && <button role="menuitem" tabIndex={-1} className={item} onClick={() => { close(false); onShowArchive(); }}>
            <span className="text-zinc-600 dark:text-zinc-300"><Ico n="archiveRestore" size={16} /></span><span className="flex-1">{t('archive.menuShow')}</span><span className="text-xs tabular-nums text-zinc-600 dark:text-zinc-300">{archived}</span>
          </button>}
          </>}
          {manage && <>
          <div className="my-1 h-px bg-black/10 dark:bg-white/10" role="separator" />
          <button role="menuitem" tabIndex={-1} className={`${item} text-red-700 dark:text-red-400`} onClick={async () => {
            close();
            // archivierte Karten bleiben beim Löschen der Liste im Archiv (die Rückfrage sagt es)
            const text = (cards ? t('list.deleteConfirm', { name: l.name, n: cards }) : t('list.deleteConfirmEmpty', { name: l.name })) + (archived ? ` ${t('archive.keepsArchive', { n: archived })}` : '');
            if (await confirmDialog(text)) onDelete();
          }}>
            <Ico n="trash" size={16} />{t('list.delete')}
          </button>
          </>}
        </div>
      )}
    </div>
  );
}

// Kennzeichen einer nur für mich sortierten Liste (Listenkopf, Handy-Reiter)
const SortMark = ({ sort, className = 'text-brand-700 dark:text-brand-300' }: { sort: ListSort; className?: string }) => (
  <span role="img" aria-label={t(SORT_TEXT[sort])} title={t(SORT_TEXT[sort])} className={`shrink-0 ${className}`}><Ico n={sort === 'due_asc' ? 'sortAsc' : 'sortDesc'} size={16} sw={2.2} /></span>
);
const noShift = () => null;
// Glas: dunklere Schrift im hellen Schema; die Kartenzahl auf eigener Fläche, hell aufgehellt und dunkel abgedunkelt (sonst über harten Bildstellen nur 4,7 bzw. 3,9:1)
const GLASS_PILL = 'px-1.5 font-medium bg-white/60 text-zinc-900 dark:bg-black/30 dark:text-zinc-100';

// Karte hinzufügen als Entwurfskarte: eine leere Karte an der Stelle, an der die neue landet,
// Titel direkt in Titelschrift, wächst mit (eingefügte Zeilenumbrüche werden Leerzeichen, Titel sind einzeilig). Verhalten wie AddItem:
// Enter mit Titel legt an und lässt die Karte offen (Fokus bleibt), Enter im leeren Feld oder Esc schließt und gibt den Fokus zurück (onClose(true)), Klick daneben schließt ohne Fokus.
// Am Desktop Hinweis „Enter fügt hinzu · Esc schließt“ und kleiner Knopf, am Handy „Abbrechen“ und „Hinzufügen“ als Tippflächen (≥ 44 px)
function DraftCard({ onSubmit, onClose }: { onSubmit: (v: string) => void; onClose: (byKey: boolean) => void }) {
  const [v, setV] = useState(''), ref = useRef<HTMLTextAreaElement>(null), dense = useContext(Dense), touch = useMedia('(max-width: 639px)');
  useEffect(() => { ref.current?.focus(); ref.current?.scrollIntoView({ block: 'nearest' }); }, []);
  useBackLayer(true, () => onClose(false)); // Zurück-Taste schließt die Entwurfskarte, sonst schließt sich die Android-App (kein früherer Verlaufseintrag)
  useLayoutEffect(() => { const e = ref.current; if (e) { e.style.height = 'auto'; e.style.height = `${e.scrollHeight}px`; } }, [v]);
  const submit = () => { const x = v.trim(); if (!x) return; onSubmit(x); setV(''); ref.current?.focus(); };
  return (
    <div onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget as Node) && !v.trim()) onClose(false); }}
      className={`surface-card bg-white text-zinc-900 outline-2 outline-brand-500/60 dark:bg-zinc-800 dark:text-zinc-100 dark:outline-brand-300/70 ${dense ? 'px-2 py-1.5' : 'p-3'}`}>
      <textarea ref={ref} rows={1} value={v} onChange={e => setV(e.target.value.replace(/\s*\n\s*/g, ' '))} placeholder={t('list.cardTitle')} aria-label={t('list.cardTitle')}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); if (v.trim()) submit(); else onClose(true); }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(true); }
        }}
        className={`block w-full resize-none overflow-hidden bg-transparent font-medium leading-snug outline-none placeholder:font-normal placeholder:text-zinc-500 focus-visible:shadow-none dark:placeholder:text-zinc-400 ${dense ? 'text-[13px]' : 'text-sm'}`} />
      <div className="mt-2 flex flex-wrap items-center justify-end gap-x-1 gap-y-1.5">{/* schmale Listen: Hinweis und Knopf brechen um statt überzulaufen */}
        {!touch && <span className="mr-auto text-[11px] text-zinc-600 dark:text-zinc-300">{t('list.addHint')}</span>}
        {touch && <button type="button" onClick={() => onClose(true)} className="h-11 rounded-md px-3 text-sm text-zinc-600 dark:text-zinc-300">{t('common.cancel')}</button>}
        <button type="button" onClick={submit} className="ml-auto h-11 rounded-md bg-black/[.06] px-3.5 text-sm font-medium transition hover:bg-black/10 sm:h-7 sm:px-2.5 sm:text-xs dark:bg-white/10 dark:hover:bg-white/15">{t('person.submit')}</button>
      </div>
    </div>
  );
}

const Ghost = () => <div className={`${useContext(Dense) ? 'h-9' : 'h-14'} rounded-xl border-2 border-dashed border-brand-400/80 bg-brand-500/10`} />;

// shared: Desktop mit „Ganzes Board“ (Meine Ansicht), alle Listen in einem gemeinsamen Scrollbereich; die Spalte wächst mit, der Kopf bleibt oben stehen. Sonst (Standard, und immer am Handy) scrollt jede Liste für sich.
type ColProps = { l: List; cards: Card[]; sort: ListSort | null; onSort: (s: ListSort | null) => void; labels: Label[]; members: Member[]; canEdit: boolean; canEditList: boolean; lead: boolean; width: number | string; total: number; tone: Tone; shared: boolean; glass: boolean; active: boolean; target: boolean; ghost: boolean; overId: string | null; after: boolean; onAdd: (t: string, top?: boolean) => void; onRename: (n: string) => void; onDelete: () => void; onDone: (done: boolean) => void; onOpen: (id: string) => void; onTask: (id: string, done: boolean) => void; onArchiveAll: (shown: number) => void; onShowArchive: () => void };
export function Column({ l, cards, sort, onSort, labels, members, canEdit, canEditList, lead, width, total, tone, shared, glass, active, target, ghost, overId, after, onAdd, onRename, onDelete, onDone, onOpen, onTask, onArchiveAll, onShowArchive }: ColProps) {
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({ id: l.id, data: { type: 'list' }, disabled: { draggable: !canEditList } });
  const [top, setTop] = useState(false), [bottom, setBottom] = useState(false), dense = useContext(Dense), plus = useRef<HTMLButtonElement>(null), addBtn = useRef<HTMLButtonElement>(null); // Entwurfskarte oben (Knopf „+“ im Kopf) bzw. unten
  const base = 'surface-list';
  // Kennungen für SortableContext: dieselbe Liste, solange sich Reihenfolge und Inhalt nicht ändern (eine neue Liste erreicht über den Kontext jede Karte, memo hilft dagegen nicht)
  const idKey = cards.map(c => c.id).join(), ids = useMemo(() => cards.map(c => c.id), [idKey]);
  // Ablageziel deckend getönt: der feste Kopf übernimmt die Fläche (bg-inherit) und verdeckt weiter die Karten darunter
  const look = target ? `${base} ring-2 ring-brand-400 [background:color-mix(in_srgb,var(--list-bg)_72%,var(--color-brand-500))]` : active ? `${base} ring-1 ring-dashed ring-zinc-400/60` : base;
  const openTop = (e: React.MouseEvent<HTMLElement>) => {
    const sec = e.currentTarget.closest('section'); // erst nach oben, damit das Feld direkt unter dem Kopf zu sehen ist
    (shared ? sec?.closest<HTMLElement>('[data-board-scroll]') : sec?.querySelector<HTMLElement>('[data-cards]'))?.scrollTo({ top: 0 });
    setTop(true);
  };
  // leere Liste: kein gestricheltes Feld, nur dieser Knopf; auf Glas nur eine zarte Fläche (hell 10 %, sonst Kontrast unter 4,5:1 über unruhigen Bildern, glass.mjs), deutlicher beim Darüberfahren
  const addButton = <button ref={addBtn} type="button" onClick={() => setBottom(true)}
    className={`flex min-h-11 items-center gap-2 rounded-lg px-3 text-left text-sm transition sm:min-h-9 ${glass ? 'w-full bg-white/10 text-zinc-900 hover:bg-white/40 dark:bg-transparent dark:text-zinc-100 dark:hover:bg-black/25' : 'w-full text-zinc-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10'}`}><Ico n="plus" size={16} />{t('list.addCard')}</button>;
  return (
    <section ref={setNodeRef} data-list={l.id} style={{ transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 30 : undefined, width }} className={`flex shrink-0 snap-center flex-col gap-3 transition ${shared ? 'px-3 pb-3' : 'max-h-full p-3'} ${isDragging ? 'opacity-90 shadow-2xl' : ''} ${look}`}>
      <div className={`group flex items-center gap-1.5 ${shared ? `sticky top-0 z-10 -mx-3 rounded-t-(--r-list) ${glass ? 'group-data-stuck/board:bg-inherit group-data-stuck/board:backdrop-blur-[14px]' : 'bg-inherit'} px-4 pb-1 pt-3 transition-shadow group-data-stuck/board:shadow-[0_6px_8px_-6px_rgb(9_30_66/.35)] dark:group-data-stuck/board:shadow-[0_6px_8px_-6px_rgb(0_0_0/.8)]` : 'px-1'}`}>
        {canEditList && <button ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={t('list.move')} title={t('list.move')} className={`-ml-1 cursor-grab touch-none rounded p-0.5 transition hover:opacity-100! focus-visible:opacity-100! opacity-0 ${glass ? 'group-hover:opacity-70 group-focus-within:opacity-70 [@media(hover:none)]:opacity-70' : 'group-hover:opacity-40 group-focus-within:opacity-40 [@media(hover:none)]:opacity-40'}`}><Ico n="grip" size={16} sw={3} /></button>}
        <div className="flex min-w-0 flex-1 items-center gap-2">
          {l.done && <DoneMark />}
          <h2 className="min-w-0 truncate text-[15px] font-semibold tracking-tight"><Editable value={l.name} disabled={!canEditList} onSave={onRename} /></h2>
          <CountPill shown={cards.length} total={total} {...(glass ? { className: GLASS_PILL } : {})} />
          {sort && <SortMark sort={sort} />}
        </div>
        {canEdit && <button ref={plus} type="button" aria-label={t('list.addCardTopIn', { name: l.name })} title={t('list.addCardTop')} onClick={openTop}
          className={`grid h-11 w-11 shrink-0 place-items-center rounded-lg transition hover:bg-black/5 dark:hover:bg-white/10 sm:h-7 sm:w-7 ${REVEAL}`}><Ico n="plus" size={18} sw={2.2} /></button>}
        <ListMenu l={l} cards={total} open={cards.filter(c => !c.dueDone).length} manage={canEditList} lead={lead} sort={sort} onSort={onSort} onDone={onDone} onDelete={onDelete} onArchiveAll={() => onArchiveAll(cards.length)} onShowArchive={onShowArchive} />
      </div>
      {/* sortierte Liste: beim Ziehen rücken die Karten nicht auseinander, die Reihenfolge ergibt sich aus der Fälligkeit */}
      <SortableContext items={ids} strategy={sort ? noShift : verticalListSortingStrategy}>
        <div data-cards className={`-mx-2 -mb-2 -mt-1 flex ${active || total > 0 ? 'min-h-10' : ''} flex-col ${dense ? 'gap-1' : 'gap-2'} px-2 pb-2 pt-1 ${shared ? '' : 'overflow-y-auto'}`}>{/* Rand für den Kartenschatten, sonst schneidet der Scroll-Bereich ihn ab; Ablagefläche in leeren Listen nur beim Ziehen */}
          {top && canEdit && <DraftCard onSubmit={x => onAdd(x, true)} onClose={k => { setTop(false); if (k) plus.current?.focus(); }} />}
          {cards.map(c => (
            <div key={c.id} className="contents">
              {ghost && overId === c.id && !after && <Ghost />}
              <SortableCard c={c} labels={labels} members={members} canEdit={canEdit} onOpen={onOpen} onTask={onTask} />
              {ghost && overId === c.id && after && <Ghost />}
            </div>
          ))}
          {ghost && overId === l.id && <Ghost />}
          {bottom && canEdit && <DraftCard onSubmit={x => onAdd(x)} onClose={k => { setBottom(false); if (k) requestAnimationFrame(() => addBtn.current?.focus()); }} />}
        </div>
      </SortableContext>
      {canEdit && !bottom && addButton}
    </section>
  );
}

// Reiter mit den Listennamen (nur Handy): zeigt die sichtbare Liste und springt zu einer anderen
export function ListTabs({ lists, sorts, counts, totals, scroll, tone }: { lists: List[]; sorts: Record<string, ListSort>; counts: Record<string, number>; totals: Record<string, number>; scroll: RefObject<HTMLDivElement | null>; tone: Tone }) {
  const [cur, setCur] = useState<string | undefined>(lists[0]?.id), key = lists.map(l => l.id).join();
  useEffect(() => {
    const root = scroll.current; if (!root) return;
    const io = new IntersectionObserver(es => { const best = es.filter(e => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0]; if (best) setCur((best.target as HTMLElement).dataset.list); }, { root, threshold: [0.5, 0.75, 1] });
    root.querySelectorAll('[data-list]').forEach(el => io.observe(el));
    return () => io.disconnect();
  }, [key]);
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  useEffect(() => { document.getElementById(`tab-${cur}`)?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: calm ? 'auto' : 'smooth' }); }, [cur]);
  const go = (id: string) => scroll.current?.querySelector(`[data-list="${id}"]`)?.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', inline: 'center', block: 'nearest' });
  return (
    <div role="tablist" aria-label={t('list.tabs')} className="flex gap-2 overflow-x-auto px-4 pb-1 pt-3 [scrollbar-width:none]">
      {lists.map(l => (
        <button key={l.id} id={`tab-${l.id}`} role="tab" aria-selected={cur === l.id} onClick={() => go(l.id)}
          className={`flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition ${cur === l.id ? 'bg-white text-zinc-900 shadow-sm' : tone === 'dark' ? 'bg-white/15 text-white' : 'bg-black/5 text-zinc-800'}`}>
          {l.done && <DoneMark label={t('common.finalList')} />}<span className="max-w-[10rem] truncate">{l.name}</span><CountPill shown={counts[l.id] ?? 0} total={totals[l.id] ?? counts[l.id] ?? 0} className={cur === l.id ? 'bg-black/5 text-zinc-700' : tone === 'dark' ? 'bg-black/25 text-white' : 'bg-black/10 text-zinc-800'} />{sorts[l.id] && <SortMark sort={sorts[l.id]} className={cur === l.id ? 'text-brand-700' : ''} />}
        </button>
      ))}
    </div>
  );
}
