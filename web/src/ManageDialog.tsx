import { KeyboardEvent as RKeyboardEvent, ReactNode, useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DndContext, DragEndEvent, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { api } from './api';
import { ops } from './offline';
import { confirmDialog, toast } from './dialogs';
import { uploadBackground } from './upload';
import { TrashPanel } from './TrashPanel';
import { useTheme } from './theme';
import { Density, useDensity } from './density';
import { BOARD_ICON_GROUPS, BOARD_ICONS, filterIconGroups } from './boardIcons';
import { BoardGlyph, BoardIcon } from './BoardIcon';
import { LANG, t, tx, type PlainKey } from './texts';
// Icon-Gruppen und -Namen in der Sprache der Oberfläche: Gruppen über ihre Stelle in dev/icons/spec.mjs (Texte manage.iconGroups),
// Namen der Icons gibt es nur deutsch (spec.mjs), sonst der englische Name aus Lucide („calendar-check“ → „Calendar check“)
const ICON_GROUPS = ['work', 'finance', 'tech', 'craft', 'creative', 'games', 'education', 'home', 'family', 'food', 'travel', 'health', 'nature', 'other'] as const;
const groupName = (g: { name: string }) => { const k = ICON_GROUPS[BOARD_ICON_GROUPS.findIndex(x => x.name === g.name)]; return k ? t(`manage.iconGroups.${k}`) : g.name; };
const iconName = (i: { key: string; name: string }) => LANG === 'de' ? i.name : i.key.replace(/-\d+$/, '').replace(/-/g, ' ').replace(/^./, c => c.toUpperCase());

import { AddItem, BG, bgOf, byGroup, Card, CARD_TINTS, ICON_BG, cardColors, CloseBtn, Editable, Ico, Label, LabelGroup, Modal, closeSafely, danger, fail, h3, inp, textOn, tabCls } from './ui';

const PALETTE = [['#ef4444', 'colors.red'], ['#f97316', 'colors.orange'], ['#eab308', 'colors.yellow'], ['#22c55e', 'colors.green'], ['#06b6d4', 'colors.cyan'], ['#3b82f6', 'colors.blue'], ['#8b5cf6', 'colors.violet'], ['#ec4899', 'colors.pink']] as const;
const ring = 'ring-2 ring-brand-500 ring-offset-2 dark:ring-offset-zinc-900';
const muted = 'text-zinc-500 dark:text-zinc-400';
// Felder „Standard“ (ohne Farbe) für Hintergrund und Karten
const STD_BG = 'bg-gradient-to-br from-brand-50 to-sky-100 text-zinc-900 dark:from-zinc-800 dark:to-brand-950 dark:text-zinc-100', STD_CARD = 'bg-white text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100';
type Tab = 'look' | 'labels' | 'board' | 'trash';
type Props = { boardId: string; role: string; labels: Label[]; groups: LabelGroup[]; bg: string | null; myBg: string | null; myCardBg: string | null; bgImage: string | null; myBgImage: string | null; icon: string | null; iconBg: string | null; cardBg: string | null; cardFg: string | null; listWidth: number; scroll: Scroll; listStyle: ListStyle | null; myListStyle: ListStyle | null; archiveDays: number | null; dueSoonHours: number | null; dueSoonStandard: number; boardName: string; meId?: string; onOpenCard: (cardId: string) => void; onDelete: () => void; onClose: () => void };

type Scroll = 'list' | 'board';
type ListStyle = 'solid' | 'glass';
const LIST_STYLES: [ListStyle, PlainKey][] = [['solid', 'manage.listSolid'], ['glass', 'manage.listGlass']];
// Listen auf dem Hintergrundbild: Deckend | Glas (Projektleitung für alle), sonst dazu „Vorgabe“ (null = wie das Board); nur angeboten, wenn ein Bild wirkt
function ListStyleRow({ value, preset, onPick }: { value: ListStyle | null; preset?: boolean; onPick: (v: ListStyle | null) => void }) {
  const opts: [ListStyle | null, string][] = [...(preset ? [[null, t('manage.preset')] as [null, string]] : []), ...LIST_STYLES.map(([k, l]) => [k, t(l)] as [ListStyle, string])];
  return (
    <div className="max-w-sm">
      <div role="radiogroup" aria-label={t('manage.lists')} className={`grid gap-1 rounded-xl bg-black/5 p-1 dark:bg-white/10 ${preset ? 'grid-cols-3' : 'grid-cols-2'}`}>
        {opts.map(([k, label]) => (
          <button key={k ?? 'preset'} type="button" role="radio" aria-checked={value === k} onClick={() => value !== k && onPick(k)}
            className={`flex min-h-10 items-center justify-center rounded-lg text-sm transition ${value === k ? 'bg-white font-medium shadow-sm dark:bg-zinc-700' : 'text-zinc-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10'}`}>{label}</button>
        ))}
      </div>
      <p className={`mt-1 text-xs ${muted}`}>{t('manage.listGlassHint')}</p>
    </div>
  );
}
const SCROLLS: [Scroll, PlainKey][] = [['list', 'manage.scrollList'], ['board', 'manage.scrollBoard']];
const DENSITIES: [Density, PlainKey][] = [['normal', 'manage.densityNormal'], ['compact', 'manage.densityCompact']];

function Sect({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return <section><h3 className={h3}>{title}{hint && <span className={`ml-2 font-normal normal-case ${muted}`}>{hint}</span>}</h3>{children}</section>;
}

// Farbreihe: am Desktop eine Zeile ohne Namen (Name im Tooltip und für Screenreader, der gewählte steht in der Überschrift), am Handy umbrechend mit 44 px
const ROW = 'grid grid-cols-7 gap-1.5 sm:flex';
function Dot({ name, on, onPick, style, className = '', children }: { name: string; on: boolean; onPick: () => void; style?: React.CSSProperties; className?: string; children?: ReactNode }) {
  return (
    <button type="button" role="radio" aria-checked={on} aria-label={name} title={name} onClick={() => !on && onPick()} style={style}
      className={`grid h-11 min-w-0 place-items-center rounded-lg border border-black/10 transition hover:scale-[1.06] dark:border-white/15 sm:h-10 sm:flex-1 ${className} ${on ? ring : ''}`}>
      {on ? <Ico n="check" size={16} sw={2.5} /> : children}
    </button>
  );
}
// Eigenes Bild: vorhandenes Bild als wählbares Feld, daneben das gestrichelte Feld zum Hochladen (ein neues ersetzt das alte und wird gleich gewählt)
function ImageDots({ boardId, scope, img, on, onPick }: { boardId: string; scope: 'board' | 'me'; img: string | null; on: boolean; onPick: () => void }) {
  const qc = useQueryClient(), file = useRef<HTMLInputElement>(null), [busy, setBusy] = useState(false);
  const pick = async (f: File | undefined) => {
    if (!f) return; setBusy(true);
    const err = await uploadBackground(boardId, scope, f); setBusy(false);
    if (err) toast(err); else qc.invalidateQueries({ queryKey: ['board', boardId] });
  };
  return <>
    {img && <Dot name={t('manage.ownImage')} on={on} onPick={onPick} style={{ background: `url("/api/backgrounds/${img}") center / cover no-repeat`, color: '#fff' }} />}
    <button type="button" aria-label={img ? t('manage.otherImage') : t('manage.uploadImage')} title={img ? t('manage.otherImage') : t('manage.uploadImageHint')} disabled={busy} onClick={() => file.current?.click()}
      className="grid h-11 min-w-0 place-items-center rounded-lg border-2 border-dashed border-zinc-400 text-zinc-600 transition hover:border-brand-500 hover:text-brand-600 disabled:animate-pulse dark:border-zinc-500 dark:text-zinc-300 sm:h-10 sm:flex-1">
      <Ico n="image" size={18} />
    </button>
    <input ref={file} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={e => { pick(e.target.files?.[0]); e.target.value = ''; }} />
  </>;
}
function RemoveImage({ boardId, scope, img }: { boardId: string; scope: 'board' | 'me'; img: string | null }) {
  const qc = useQueryClient();
  if (!img) return null;
  return <button type="button" className={`${danger} mt-1`} onClick={() => api(`/boards/${boardId}/background?for=${scope}`, 'DELETE').then(() => qc.invalidateQueries({ queryKey: ['board', boardId] })).catch(fail)}>{t('manage.removeImage')}</button>;
}

// Labels gestaltet nur die Projektleitung; andere sehen den Reiter nicht
function LabelRow({ l, open, onToggle, run, groups, onMove }: { l: Label; open: boolean; onToggle: () => void; run: (p: Promise<unknown>) => void; groups: LabelGroup[]; onMove: (gid: string | null) => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: l.id });
  const n = l.uses ?? 0, nm = l.name || t('manage.noName');
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={`rounded-xl ${isDragging ? 'z-10 bg-white shadow-lg dark:bg-zinc-800' : ''}`}>
      <div className="flex min-h-11 items-center gap-2 text-sm">
        <button ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={t('manage.labelMove', { name: nm })} className="grid h-11 w-8 shrink-0 cursor-grab touch-none place-items-center rounded-lg text-zinc-500 hover:bg-black/5 dark:text-zinc-400 dark:hover:bg-white/10"><Ico n="grip" size={16} sw={3} /></button>
        <button type="button" aria-expanded={open} aria-label={t('manage.labelColorChange', { name: nm })} onClick={onToggle} className="grid h-8 w-11 shrink-0 place-items-center rounded-full ring-1 ring-black/10 dark:ring-white/20" style={{ background: l.color }} />
        <Editable value={l.name} onSave={name => run(api(`/labels/${l.id}`, 'PATCH', { name }))} className="min-w-0 flex-1 truncate" />
        <span className={`shrink-0 text-xs tabular-nums ${muted}`}>{l.archived ? t('archive.labelUses', { n, a: l.archived }) : t('common.cards', { n })}</span>{/* uses zählt archivierte Karten mit */}
        {groups.length > 0 && <MoveMenu l={l} groups={groups} onMove={onMove} />}
        <button className="grid h-11 w-9 shrink-0 place-items-center rounded-lg text-zinc-500 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400" aria-label={t('manage.labelDelete', { name: nm })}
          onClick={async () => (await confirmDialog(n ? t('manage.labelDeleteConfirm', { name: l.name, n }) : t('manage.labelDeleteConfirmUnused', { name: l.name }))) && run(api(`/labels/${l.id}`, 'DELETE'))}><Ico n="x" size={16} /></button>
      </div>
      {open && (
        <div role="radiogroup" aria-label={t('manage.labelColor', { name: nm })} className="mb-2 ml-10 grid grid-cols-4 gap-2 sm:grid-cols-8">
          {PALETTE.map(([c, cn]) => <button key={c} role="radio" aria-checked={c === l.color} aria-label={t(cn)} title={t(cn)} onClick={() => run(api(`/labels/${l.id}`, 'PATCH', { color: c }))}
            className={`grid h-11 place-items-center rounded-lg ${c === l.color ? ring : ''}`} style={{ background: c, color: textOn(c) }}>{c === l.color && <Ico n="check" size={18} sw={2.5} />}</button>)}
        </div>
      )}
    </li>
  );
}

// „In andere Gruppe verschieben“: Menü mit den anderen Gruppen und „Ohne Gruppe“ (Pfeiltasten, Esc; wie das Listenmenü)
function MoveMenu({ l, groups, onMove }: { l: Label; groups: LabelGroup[]; onMove: (gid: string | null) => void }) {
  const [open, setOpen] = useState(false), ref = useRef<HTMLDivElement>(null), btnRef = useRef<HTMLButtonElement>(null), mid = useId(), nm = l.name || t('manage.noName');
  const close = (focus = true) => { setOpen(false); if (focus) btnRef.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const down = (e: Event) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener('pointerdown', down, true);
    return () => removeEventListener('pointerdown', down, true);
  }, [open]);
  const keys = (e: RKeyboardEvent) => {
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []), i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); close(); }
    else if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus(); }
    else if (e.key === 'Tab') setOpen(false);
  };
  const targets: [string | null, string][] = [...groups.filter(g => g.id !== l.groupId).map(g => [g.id, g.name] as [string, string]), ...(l.groupId ? [[null, t('manage.noGroup')] as [null, string]] : [])];
  const item = 'flex min-h-11 w-full items-center rounded-lg px-2.5 text-left text-sm outline-offset-[-2px] hover:bg-black/5 focus:bg-black/5 dark:hover:bg-white/10 dark:focus:bg-white/10 sm:min-h-9';
  return (
    <div ref={ref} className="relative shrink-0" onKeyDown={keys}>
      <button ref={btnRef} aria-label={t('manage.labelToGroup', { name: nm })} title={t('manage.toGroup')} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? mid : undefined} onClick={() => setOpen(!open)}
        className={`grid h-11 w-9 place-items-center rounded-lg text-zinc-500 hover:bg-black/5 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100 ${open ? 'bg-black/5 dark:bg-white/10' : ''}`}><Ico n="folderIn" size={16} /></button>
      {open && (
        <div id={mid} role="menu" aria-label={t('manage.moveTo', { name: nm })} className="anim-pop absolute right-0 top-full z-30 mt-1 w-56 rounded-xl bg-white p-1.5 text-zinc-900 shadow-xl ring-1 ring-black/10 dark:bg-zinc-800 dark:text-zinc-100 dark:ring-white/15">
          <p className="px-2.5 pb-1 pt-0.5 text-xs text-zinc-600 dark:text-zinc-300" aria-hidden="true">{t('manage.moveToShort')}</p>
          {targets.map(([gid, name]) => <button key={gid ?? ''} role="menuitem" tabIndex={-1} className={item} onClick={() => { close(); onMove(gid); }}><span className="truncate">{name}</span></button>)}
        </div>
      )}
    </div>
  );
}

// Labels einer Gruppe (oder ohne Gruppe), per Ziehen oder Tastatur sortierbar; pos gilt boardweit, verschoben wird zwischen den Nachbarn in dieser Gruppe
function LabelList({ ls, boardId, groups, openColor, setOpenColor, run, onMove }: { ls: Label[]; boardId: string; groups: LabelGroup[]; openColor: string | null; setOpenColor: (v: string | null) => void; run: (p: Promise<unknown>) => void; onMove: (l: Label, gid: string | null) => void }) {
  const qc = useQueryClient();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const oi = ls.findIndex(l => l.id === active.id), ni = ls.findIndex(l => l.id === over.id); if (oi < 0 || ni < 0) return;
    const re = arrayMove(ls, oi, ni), prev = re[ni - 1]?.pos ?? 0, next = re[ni + 1]?.pos ?? (re[ni - 1]?.pos ?? 0) + 2048, pos = (prev + next) / 2;
    const rank = (l: Label) => { const i = groups.findIndex(g => g.id === l.groupId); return i < 0 ? groups.length : i; }, at = (l: Label) => l.pos ?? Number.MAX_VALUE;
    qc.setQueryData(['board', boardId], (d: any) => d && { ...d, labels: d.labels.map((l: Label) => (l.id === active.id ? { ...l, pos } : l)).sort((a: Label, b: Label) => rank(a) - rank(b) || at(a) - at(b)) });
    api(`/labels/${active.id}`, 'PATCH', { pos }).catch(fail).finally(() => qc.invalidateQueries({ queryKey: ['board', boardId] }));
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={ls.map(l => l.id)} strategy={verticalListSortingStrategy}>
        <ul className="space-y-1">{ls.map(l => <LabelRow key={l.id} l={l} groups={groups} open={openColor === l.id} onToggle={() => setOpenColor(openColor === l.id ? null : l.id)} run={run} onMove={gid => onMove(l, gid)} />)}</ul>
      </SortableContext>
    </DndContext>
  );
}

type GroupProps = { g: LabelGroup; ls: Label[]; boardId: string; groups: LabelGroup[]; openColor: string | null; setOpenColor: (v: string | null) => void; run: (p: Promise<unknown>) => void; onMove: (l: Label, gid: string | null) => void; onExclusive: (g: LabelGroup, v: boolean) => void; onAdd: (name: string, gid: string | null) => void };
function GroupBlock({ g, ls, onExclusive, onAdd, ...rest }: GroupProps) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: g.id });
  const { run } = rest, cid = useId();
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={`rounded-xl border border-black/10 p-2 dark:border-white/15 ${isDragging ? 'z-10 bg-white shadow-lg dark:bg-zinc-800' : ''}`}>
      <div className="flex min-h-11 items-center gap-2">
        <button ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={t('manage.groupMove', { name: g.name })} className="grid h-11 w-8 shrink-0 cursor-grab touch-none place-items-center rounded-lg text-zinc-500 hover:bg-black/5 dark:text-zinc-400 dark:hover:bg-white/10"><Ico n="grip" size={16} sw={3} /></button>
        <Editable value={g.name} onSave={name => name.trim() && run(api(`/label-groups/${g.id}`, 'PATCH', { name }))} className="min-w-0 flex-1 truncate font-semibold" />
        <button className="grid h-11 w-9 shrink-0 place-items-center rounded-lg text-zinc-500 hover:text-red-600 dark:text-zinc-400 dark:hover:text-red-400" aria-label={t('manage.groupDelete', { name: g.name })}
          onClick={async () => (await confirmDialog(ls.length ? t('manage.groupDeleteConfirm', { name: g.name }) : t('manage.groupDeleteConfirmEmpty', { name: g.name }))) && run(api(`/label-groups/${g.id}`, 'DELETE'))}><Ico n="x" size={16} /></button>
      </div>
      <div className="ml-10 space-y-2 pb-1">
        <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9"><input type="checkbox" checked={g.exclusive} onChange={e => onExclusive(g, e.target.checked)} aria-describedby={cid} />{t('manage.exclusive')}</label>
        <p id={cid} className={`-mt-1 text-xs ${muted}`}>{g.exclusive ? t('manage.exclusiveOn') : t('manage.exclusiveOff')}</p>
      </div>
      {ls.length === 0 && <p className={`ml-10 text-sm ${muted}`}>{t('manage.groupEmpty')}</p>}
      <LabelList ls={ls} {...rest} />
      <div className="mt-1"><AddItem label={t('manage.labelAddTo', { name: g.name })} placeholder={t('manage.labelName')} onSubmit={n => onAdd(n, g.id)} /></div>
    </li>
  );
}

export function ManageDialog({ boardId, role, labels, groups, bg, myBg, myCardBg, bgImage, myBgImage, icon, iconBg, cardBg, cardFg, listWidth, scroll, listStyle, myListStyle, archiveDays, dueSoonHours, dueSoonStandard, boardName, meId, onOpenCard, onDelete, onClose }: Props) {
  // Labels, Aussehen für alle und Board gestaltet die Projektleitung (Reiter Board, Darstellung, Labels, Papierkorb); alle anderen heißen „Ansicht anpassen“ mit „Meine Ansicht“,
  // Bearbeiter dazu mit dem Reiter Papierkorb, Betrachter ohne Reiter
  const { dark } = useTheme(), qc = useQueryClient(), lead = role === 'lead', uid = useId(), title = lead ? t('common.manageBoard') : t('common.adjustView');
  const tabs: [Tab, PlainKey][] = lead ? [['board', 'common.board'], ['look', 'manage.look'], ['labels', 'common.labels'], ['trash', 'manage.trash']] : role === 'editor' ? [['look', 'manage.viewTab'], ['trash', 'manage.trash']] : [];
  const [pick, setTab] = useState<Tab>(lead ? 'board' : 'look'), tab: Tab = tabs.some(x => x[0] === pick) ? pick : 'look', [w, setW] = useState(listWidth), [openColor, setOpenColor] = useState<string | null>(null);
  const [iconQ, setIconQ] = useState(''), [iconOpen, setIconOpen] = useState(false), [iconCat, setIconCat] = useState<string | null>(null), [density, setDensity] = useDensity(boardId);
  const [name, setName] = useState(boardName), [confirmDel, setConfirmDel] = useState(false), [typed, setTyped] = useState('');
  const run = (p: Promise<unknown>) => { p.then(() => qc.invalidateQueries({ queryKey: ['board', boardId] })).catch(fail); };
  const patch = (b: object) => run(api(`/boards/${boardId}`, 'PATCH', b));
  const dragging = useRef(false);
  // Standard-Board (öffnet sich beim Start): persönlich, für alle Rollen; Projektleitung im Reiter Board neben dem Namen, sonst in „Ansicht anpassen“
  const me = useQuery<{ defaultBoard?: string | null }>({ queryKey: ['me'], queryFn: () => api('/me') }).data;
  // lokaler Zustand, weil die Query die Änderung erst im nächsten Takt meldet (sonst springt das Kästchen beim Klick kurz zurück)
  const [start, setStartLocal] = useState<string | null | undefined>(undefined), cur = start === undefined ? me?.defaultBoard ?? null : start;
  useEffect(() => setStartLocal(undefined), [me?.defaultBoard]);
  const isStart = cur === boardId;
  const otherStart = !isStart && cur ? (qc.getQueryData(['boards']) as { id: string; name: string }[] | undefined)?.find(b => b.id === cur)?.name : null;
  const setStart = (on: boolean) => { const prev = cur, v = on ? boardId : null, set = (x: string | null) => qc.setQueryData(['me'], (d: any) => d && { ...d, defaultBoard: x });
    setStartLocal(v); set(v); api('/me/default-board', 'PUT', { boardId: v }).catch(e => { setStartLocal(prev); set(prev); fail(e); }); };
  const startSect = (
    <Sect title={t('manage.atStart')}>
      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-9"><input type="checkbox" className="h-5 w-5 shrink-0 accent-brand-600" checked={isStart} disabled={!me} onChange={e => setStart(e.target.checked)} aria-describedby={`${uid}-start`} />{t('manage.openAtStart')}</label>
      <p id={`${uid}-start`} className={`mt-1 text-xs ${muted}`}>{isStart ? t('manage.startIs') : otherStart ? t('manage.startOther', { name: otherStart }) : t('manage.startNone')}</p>
    </Sect>
  );
  const pref = (p: { listWidth?: number; bg?: string | null; cardBg?: string | null; scroll?: Scroll; listStyle?: ListStyle | null }) => { ops.setPrefs(boardId, p).catch(fail); };
  const commitW = (v: number) => { if (v !== listWidth) pref({ listWidth: v }); };
  // So sieht die Person das Board: eigene Farbe vor der des Boards ('none' = Standard)
  const effBg = myBg ? (myBg === 'none' ? null : myBg) : bg, effImg = myBg === 'image' ? myBgImage : myBg ? null : bgImage;
  const boardCard = cardColors(cardBg, cardFg, dark).bg;
  const styleName = (v: ListStyle | null) => t(v === 'glass' ? 'manage.listGlass' : 'manage.listSolid');
  useEffect(() => { if (!dragging.current) setW(listWidth); }, [listWidth]);
  useEffect(() => { if (w === listWidth || dragging.current) return; const h = setTimeout(() => commitW(w), 400); return () => clearTimeout(h); }, [w]);
  const endDrag = (e: { currentTarget: HTMLInputElement }) => { if (!dragging.current) return; dragging.current = false; commitW(+e.currentTarget.value); };
  useEffect(() => setName(boardName), [boardName]);
  // Icon-Auswahl: ohne Suche nur eine Gruppe (Chips), zuerst die des aktuellen Icons; mit Suche Treffer aus allen Gruppen
  const iconGroups = filterIconGroups(iconQ), searching = !!iconQ.trim();
  const cat = BOARD_ICON_GROUPS.find(g => g.name === iconCat) ?? BOARD_ICON_GROUPS.find(g => g.icons.some(i => i.key === icon)) ?? BOARD_ICON_GROUPS[0];
  const saveName = () => { const n = name.trim(); if (!n) { setName(boardName); return; } if (n !== boardName) { api(`/boards/${boardId}`, 'PATCH', { name: n }).then(() => { qc.invalidateQueries({ queryKey: ['board', boardId] }); qc.invalidateQueries({ queryKey: ['boards'] }); }).catch(fail); } };
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const onGroupDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const oi = groups.findIndex(g => g.id === active.id), ni = groups.findIndex(g => g.id === over.id); if (oi < 0 || ni < 0) return;
    const re = arrayMove(groups, oi, ni), prev = re[ni - 1]?.pos ?? 0, next = re[ni + 1]?.pos ?? (re[ni - 1]?.pos ?? 0) + 2048, pos = (prev + next) / 2;
    qc.setQueryData(['board', boardId], (d: any) => d && { ...d, labelGroups: re.map(g => (g.id === active.id ? { ...g, pos } : g)) });
    api(`/label-groups/${active.id}`, 'PATCH', { pos }).catch(fail).finally(() => qc.invalidateQueries({ queryKey: ['board', boardId] }));
  };
  // Exklusiv schalten und Labels in eine exklusive Gruppe verschieben: vorher sagen, wie viele Karten der Server bereinigt (es bleibt das erste Label nach Reihenfolge)
  const cards = (): Card[] => (qc.getQueryData(['board', boardId]) as any)?.cards ?? [];
  const groupOf = (lid: string) => labels.find(l => l.id === lid)?.groupId;
  const onExclusive = async (g: LabelGroup, v: boolean) => {
    const n = v ? cards().filter(c => c.labelIds.filter(x => groupOf(x) === g.id).length > 1).length : 0;
    if (n && !(await confirmDialog(t('manage.exclusiveConfirm', { n, group: g.name }), { label: t('manage.exclusiveConfirmOk') }))) return;
    run(api(`/label-groups/${g.id}`, 'PATCH', { exclusive: v }));
  };
  const onMove = async (l: Label, gid: string | null) => {
    const g = groups.find(x => x.id === gid);
    const n = g?.exclusive ? cards().filter(c => c.labelIds.includes(l.id) && c.labelIds.some(x => x !== l.id && groupOf(x) === g.id)).length : 0;
    if (n && !(await confirmDialog(t('manage.moveConfirm', { n, group: g!.name, name: l.name || t('manage.noName') }), { label: t('manage.moveConfirmOk') }))) return;
    run(api(`/labels/${l.id}`, 'PATCH', { groupId: gid }));
  };
  const onAdd = (n: string, gid: string | null) => run(api(`/boards/${boardId}/labels`, 'POST', { name: n, groupId: gid, color: (PALETTE.find(([c]) => !labels.some(l => l.color === c)) ?? PALETTE[labels.length % PALETTE.length])[0] }));
  const listProps = { boardId, groups, openColor, setOpenColor, run, onMove };
  const free = byGroup(labels, groups).at(-1)!.ls;
  const onTabKey = (e: RKeyboardEvent) => {
    const i = tabs.findIndex(x => x[0] === tab), d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return;
    e.preventDefault(); const k = tabs[(i + d + tabs.length) % tabs.length][0]; setTab(k); document.getElementById(`${uid}-tab-${k}`)?.focus();
  };
  return (
    <Modal onClose={onClose} label={title} scrollKey={tab} head={<>
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3"><BoardIcon icon={icon} name={boardName} tint={iconBg} size={36} /><h2 className="truncate text-xl font-semibold">{title}</h2></div>
          <CloseBtn onClick={() => closeSafely(onClose)} />
        </div>
        {tabs.length > 0 && <div role="tablist" aria-label={t('account.tabs')} className="-mx-1 mt-4 flex gap-1 overflow-x-auto px-1 [scrollbar-width:none]" onKeyDown={onTabKey}>
          {tabs.map(([k, label]) => (
            <button key={k} role="tab" id={`${uid}-tab-${k}`} aria-selected={tab === k} aria-controls={`${uid}-panel`} tabIndex={tab === k ? 0 : -1} onClick={() => setTab(k)}
              className={tabCls(tab === k)}>{t(label)}</button>
          ))}
        </div>}
      </>}>
      <div {...(tabs.length ? { role: 'tabpanel', id: `${uid}-panel`, 'aria-labelledby': `${uid}-tab-${tab}` } : {})} className="pt-2">
        {tab === 'look' && <>
          {lead && <>
            <Sect title={t('manage.background')} hint={t('manage.forAll', { name: bg === 'image' && bgImage ? t('manage.ownImage') : bg && BG[bg] ? t(BG[bg].name) : t('manage.standard') })}>
              <div role="radiogroup" aria-label={t('manage.background')} className={ROW}>
                <Dot name={t('manage.standard')} on={!bg} onPick={() => patch({ bg: null })} className={STD_BG} />
                {Object.entries(BG).map(([k, v]) => <Dot key={k} name={t(v.name)} on={bg === k} onPick={() => patch({ bg: k })} style={{ background: bgOf(k, dark), color: '#fff' }} />)}
                <ImageDots boardId={boardId} scope="board" img={bgImage} on={bg === 'image'} onPick={() => patch({ bg: 'image' })} />
              </div>
              <RemoveImage boardId={boardId} scope="board" img={bgImage} />
            </Sect>
            <Sect title={t('manage.cardColor')} hint={t('manage.forAll', { name: cardBg && CARD_TINTS[cardBg] ? t(CARD_TINTS[cardBg].name) : cardBg ? t('manage.ownColor') : t('manage.standard') })}>
              <div role="radiogroup" aria-label={t('manage.cardColor')} className={ROW}>
                <Dot name={t('manage.standard')} on={!cardBg} onPick={() => patch({ cardBg: null, cardFg: null })} className={STD_CARD} />
                {Object.entries(CARD_TINTS).map(([k, v]) => { const c = dark ? v.d : v.l; return <Dot key={k} name={t(v.name)} on={cardBg === k} onPick={() => patch({ cardBg: k, cardFg: null })} style={{ background: c, color: textOn(c) }} />; })}
                {cardBg && !CARD_TINTS[cardBg] && <Dot name={t('manage.ownColorOld')} on onPick={() => {}} style={{ background: cardBg, color: textOn(cardBg) }} />}
              </div>
            </Sect>
            {bg === 'image' && bgImage && <Sect title={t('manage.lists')} hint={t('manage.forAll', { name: styleName(listStyle) })}>
              <ListStyleRow value={listStyle === 'glass' ? 'glass' : 'solid'} onPick={v => patch({ listStyle: v })} />
            </Sect>}
          </>}
          {/* eigene Farben nur ohne Leitung: die Projektleitung legt die Farben für alle fest und sieht sie selbst so */}
          {!lead && <>
            <Sect title={t('manage.background')} hint={!myBg ? t('manage.preset') : myBg === 'none' ? t('manage.standard') : myBg === 'image' ? t('manage.ownImage') : BG[myBg] && t(BG[myBg].name)}>
              <div role="radiogroup" aria-label={t('manage.myBackground')} className={ROW}>
                <Dot name={t('manage.presetLong')} on={!myBg} onPick={() => pref({ bg: null })} className={bgOf(bg, dark, bgImage) ? 'text-white' : STD_BG} style={bgOf(bg, dark, bgImage) ? { background: bgOf(bg, dark, bgImage) } : undefined}><span className="text-[11px] font-semibold">{t('manage.presetMark')}</span></Dot>
                <Dot name={t('manage.standard')} on={myBg === 'none'} onPick={() => pref({ bg: 'none' })} className={STD_BG} />
                {Object.entries(BG).map(([k, v]) => <Dot key={k} name={t(v.name)} on={myBg === k} onPick={() => pref({ bg: k })} style={{ background: bgOf(k, dark), color: '#fff' }} />)}
                <ImageDots boardId={boardId} scope="me" img={myBgImage} on={myBg === 'image'} onPick={() => pref({ bg: 'image' })} />
              </div>
              <RemoveImage boardId={boardId} scope="me" img={myBgImage} />
            </Sect>
            <Sect title={t('manage.cardColor')} hint={!myCardBg ? t('manage.preset') : myCardBg === 'none' ? t('manage.standard') : CARD_TINTS[myCardBg] && t(CARD_TINTS[myCardBg].name)}>
              <div role="radiogroup" aria-label={t('manage.myCardColor')} className={ROW}>
                <Dot name={t('manage.presetLong')} on={!myCardBg} onPick={() => pref({ cardBg: null })} className={boardCard ? '' : STD_CARD} style={boardCard ? { background: boardCard, color: textOn(boardCard) } : undefined}><span className="text-[11px] font-semibold">{t('manage.presetMark')}</span></Dot>
                <Dot name={t('manage.standard')} on={myCardBg === 'none'} onPick={() => pref({ cardBg: 'none' })} className={STD_CARD} />
                {Object.entries(CARD_TINTS).map(([k, v]) => { const c = dark ? v.d : v.l; return <Dot key={k} name={t(v.name)} on={myCardBg === k} onPick={() => pref({ cardBg: k })} style={{ background: c, color: textOn(c) }} />; })}
              </div>
            </Sect>
            {effBg === 'image' && effImg && <Sect title={t('manage.lists')} hint={myListStyle ? styleName(myListStyle) : t('manage.preset')}>
              <ListStyleRow preset value={myListStyle} onPick={v => pref({ listStyle: v })} />
            </Sect>}
          </>}
          {!lead && startSect}
          <Sect title={t('manage.scroll')} hint={t('manage.onComputer')}>
            <div className="max-w-sm">
              <div role="radiogroup" aria-label={t('manage.scroll')} className="grid grid-cols-2 gap-1 rounded-xl bg-black/5 p-1 dark:bg-white/10">
                {SCROLLS.map(([k, label]) => (
                  <button key={k} type="button" role="radio" aria-checked={scroll === k} onClick={() => scroll !== k && pref({ scroll: k })}
                    className={`flex min-h-10 items-center justify-center rounded-lg text-sm transition ${scroll === k ? 'bg-white font-medium shadow-sm dark:bg-zinc-700' : 'text-zinc-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10'}`}>{t(label)}</button>
                ))}
              </div>
              <p className={`mt-1 text-xs ${muted}`}>{scroll === 'board' ? t('manage.scrollBoardHint') : t('manage.scrollListHint')}</p>
            </div>
          </Sect>
          {/* nur im Browser (density.ts), anders als Scrollen und Listenbreite, die auf dem Server liegen und auf allen Geräten gelten */}
          <Sect title={t('manage.cards')} hint={t('manage.onDevice')}>
            <div className="max-w-sm">
              <div role="radiogroup" aria-label={t('manage.cards')} className="grid grid-cols-2 gap-1 rounded-xl bg-black/5 p-1 dark:bg-white/10">
                {DENSITIES.map(([k, label]) => (
                  <button key={k} type="button" role="radio" aria-checked={density === k} onClick={() => density !== k && setDensity(k)}
                    className={`flex min-h-10 items-center justify-center rounded-lg text-sm transition ${density === k ? 'bg-white font-medium shadow-sm dark:bg-zinc-700' : 'text-zinc-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10'}`}>{t(label)}</button>
                ))}
              </div>
              <p className={`mt-1 text-xs ${muted}`}>{density === 'compact' ? t('manage.compactHint') : t('manage.normalHint')} {t('manage.densityKey')}</p>
            </div>
          </Sect>
          <Sect title={t('manage.listWidth')} hint={t('manage.onComputer')}>
            <div className="max-w-sm">
              <input type="range" min={220} max={480} step={4} value={w} onChange={e => setW(+e.target.value)} onPointerDown={() => { dragging.current = true; }} onPointerUp={endDrag} onPointerCancel={endDrag} onBlur={endDrag} className="h-11 w-full touch-pan-y accent-brand-600 sm:h-6" aria-label={t('manage.listWidth')} />
              <div className={`flex items-center justify-between text-xs ${muted}`}><span>{t('manage.narrow')}</span><span className="tabular-nums">{w} px</span><span>{t('manage.wide')}</span></div>
              {w !== 288 && <button type="button" className={`${danger} mt-1`} onClick={() => setW(288)}>{t('common.reset')}</button>}
            </div>
          </Sect>
        </>}

        {tab === 'trash' && <TrashPanel boardId={boardId} lead={lead} meId={meId} labels={labels} onOpen={onOpenCard} />}
        {tab === 'labels' && (
          <Sect title={t('common.labels')} hint={groups.length ? t('manage.labelsHintGroups') : t('manage.labelsHint')}>
            {groups.length > 0 && <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onGroupDragEnd}>
              <SortableContext items={groups.map(g => g.id)} strategy={verticalListSortingStrategy}>
                <ul className="mb-3 space-y-2">{byGroup(labels, groups).filter(x => x.g).map(({ g, ls }) => <GroupBlock key={g!.id} g={g!} ls={ls} {...listProps} onExclusive={onExclusive} onAdd={onAdd} />)}</ul>
              </SortableContext>
            </DndContext>}
            {groups.length > 0 && <h4 className="mb-1 mt-4 text-sm font-semibold">{t('manage.noGroup')}</h4>}
            {free.length === 0 && <p className={`text-sm ${muted}`}>{groups.length ? t('manage.noFreeLabels') : t('manage.noLabels')}</p>}
            <LabelList ls={free} {...listProps} />
            <div className="mt-3"><AddItem label={t('manage.labelAdd')} placeholder={t('manage.labelName')} onSubmit={n => onAdd(n, null)} /></div>
            <div className="mt-4 border-t border-black/5 pt-3 dark:border-white/10">
              <AddItem label={t('manage.groupAdd')} placeholder={t('manage.groupName')} onSubmit={n => run(api(`/boards/${boardId}/label-groups`, 'POST', { name: n }))} />
              <p className={`mt-1 px-3 text-xs ${muted}`}>{t('manage.groupHint')}</p>
            </div>
          </Sect>
        )}

        {tab === 'board' && <>
          {/* Name und Beim Start nebeneinander (am Handy untereinander); Bearbeiter und Betrachter finden Beim Start in „Ansicht anpassen“ */}
          <div className="grid gap-6 sm:grid-cols-2">
            <Sect title={t('manage.name')}>
              <input value={name} onChange={e => setName(e.target.value)} onBlur={saveName} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setName(boardName); }} maxLength={100} aria-label={t('manage.boardName')} className={inp} />
            </Sect>
            {startSect}
          </div>
          <section className="mt-6">
            <h3 className={h3}>{t('manage.iconColor')}<span className={`ml-2 font-normal normal-case ${muted}`}>{t('manage.iconWhere')}</span></h3>
            <div className="flex items-center gap-3">
              <BoardIcon icon={icon} name={boardName} tint={iconBg} size={48} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{icon && BOARD_ICONS[icon] ? BOARD_ICONS[icon].name : t('manage.initial')}</div>
                {iconBg && ICON_BG[iconBg] && <div className={`text-xs ${muted}`}>{t('manage.tile', { name: t(ICON_BG[iconBg].name) })}</div>}
              </div>
              <button type="button" aria-expanded={iconOpen} aria-controls={`${uid}-icons`} onClick={() => { setIconOpen(!iconOpen); setIconQ(''); setIconCat(null); }}
                className={`min-h-11 shrink-0 rounded-lg px-4 text-sm font-medium transition ${iconOpen ? 'bg-brand-600 text-white hover:bg-brand-700' : 'ring-1 ring-(--field-ring) hover:bg-black/5 dark:hover:bg-white/10'}`}>{iconOpen ? t('common.finish') : t('manage.change')}</button>
            </div>
            {iconOpen && (
              <div id={`${uid}-icons`} className="mt-4 space-y-4 rounded-xl p-3 ring-1 ring-(--field-ring) sm:p-4">
                <div>
                  <div className={`mb-1 text-xs font-medium ${muted}`}>{t('manage.tileColor')}</div>
                  <div role="radiogroup" aria-label={t('manage.iconColorLabel')} className={ROW}>
                    {Object.entries(ICON_BG).map(([k, v]) => <Dot key={k} name={t(v.name)} on={iconBg === k} onPick={() => patch({ iconBg: k })} style={{ background: v.c, color: '#fff' }} />)}
                  </div>
                </div>
                <input type="search" value={iconQ} onChange={e => setIconQ(e.target.value)} onKeyDown={e => { if (e.key === 'Escape' && iconQ) { e.stopPropagation(); setIconQ(''); } }} placeholder={t('manage.iconSearchPlaceholder')} aria-label={t('manage.iconSearch')} autoComplete="off" className={inp} />
                {!searching && (
                  <div role="group" aria-label={t('manage.iconGroup')} className="-mx-1 flex gap-1.5 overflow-x-auto px-1 py-0.5 [scrollbar-width:none]">
                    {BOARD_ICON_GROUPS.map(g => (
                      <button key={g.name} type="button" aria-pressed={g === cat} onClick={() => setIconCat(g.name)}
                        className={`h-11 shrink-0 whitespace-nowrap rounded-full px-3.5 text-sm font-medium transition sm:h-9 ${g === cat ? 'bg-brand-600 text-white' : 'text-zinc-600 ring-1 ring-(--field-ring) hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10'}`}>{groupName(g)}</button>
                    ))}
                  </div>
                )}
                {searching && iconGroups.length === 0 && <p role="status" className={`px-1 text-sm ${muted}`}>{t('manage.iconNone', { q: iconQ.trim() })}</p>}
                <div role="radiogroup" aria-label={t('manage.icon')} className="space-y-3">
                  {(searching ? iconGroups : [cat]).map(g => (
                    <div key={g.name}>
                      {searching && <div className={`mb-1 text-xs font-medium ${muted}`}>{groupName(g)}</div>}
                      <div className="grid grid-cols-6 gap-1 sm:grid-cols-10">
                        {!searching && (
                          <button role="radio" aria-checked={!icon} aria-label={t('manage.initialNoIcon')} title={t('manage.initialNoIcon')} onClick={() => !!icon && patch({ icon: null })}
                            className={`grid h-11 place-items-center rounded-xl transition hover:bg-black/5 dark:hover:bg-white/10 ${!icon ? 'bg-brand-500/10 ring-2 ring-brand-500' : ''}`}>
                            <span className={icon ? 'opacity-60' : ''}><BoardIcon icon={null} name={boardName} tint={iconBg} size={icon ? 28 : 32} /></span>
                          </button>
                        )}
                        {g.icons.map(i => (
                          <button key={i.key} role="radio" aria-checked={icon === i.key} aria-label={iconName(i)} title={iconName(i)} onClick={() => icon !== i.key && patch({ icon: i.key })}
                            className={`grid h-11 place-items-center rounded-xl text-zinc-700 transition hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10 ${icon === i.key ? 'bg-brand-500/10 ring-2 ring-brand-500' : ''}`}>
                            {icon === i.key ? <BoardIcon icon={i.key} name={boardName} tint={iconBg} size={32} /> : <BoardGlyph icon={i.key} size={22} />}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
          <DueSoonSetting boardId={boardId} hours={dueSoonHours} standard={dueSoonStandard} />
          <AutoArchive boardId={boardId} days={archiveDays} />
          <div className="mt-8 border-t border-black/10 dark:border-white/10" />
          <section className="mt-8 rounded-xl border border-red-500/30 bg-red-500/5 p-4">
            <h3 className="text-sm font-semibold text-red-700 dark:text-red-400">{t('manage.danger')}</h3>
            <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-300">{t('manage.dangerHint')}</p>
            {!confirmDel
              ? <button type="button" className="mt-3 min-h-11 rounded-lg border border-red-500/40 px-3 text-sm text-red-700 transition hover:bg-red-600 hover:text-white dark:text-red-400 sm:min-h-0 sm:py-1.5" onClick={() => setConfirmDel(true)}>{t('manage.deleteBoard')}</button>
              : (
                <div className="mt-3 space-y-2">
                  <label className="block text-sm">{tx('manage.confirmName', { name: <b>{boardName}</b> })}
                    <input autoFocus value={typed} onChange={e => setTyped(e.target.value)} className={`${inp} mt-1`} aria-label={t('manage.confirmNameLabel')} />
                  </label>
                  <div className="flex gap-2">
                    <button type="button" disabled={typed.trim() !== boardName.trim()} onClick={onDelete} className="min-h-11 rounded-lg bg-red-600 px-4 text-sm font-medium text-white transition hover:bg-red-500 disabled:opacity-40 sm:min-h-0 sm:py-1.5">{t('manage.deleteForever')}</button>
                    <button type="button" onClick={() => { setConfirmDel(false); setTyped(''); }} className="min-h-11 rounded-lg px-4 text-sm hover:bg-black/5 dark:hover:bg-white/10 sm:min-h-0">{t('common.cancel')}</button>
                  </div>
                </div>
              )}
          </section>
        </>}
      </div>
    </Modal>
  );
}

// „Bald fällig“ (gelb) je Board (nur Projektleitung, Reiter Board): Standard des Servers (DUE_SOON_HOURS, gespeichert null), eigene Stundenzahl
// 1–720 (Zahlenfeld, gespeichert beim Verlassen oder mit Enter, Esc setzt zurück) oder nie (0). Lokaler Zustand wie bei AutoArchive.
type SoonMode = 'standard' | 'custom' | 'never';
const modeOf = (h: number | null): SoonMode => (h == null ? 'standard' : h === 0 ? 'never' : 'custom');
function DueSoonSetting({ boardId, hours, standard }: { boardId: string; hours: number | null; standard: number }) {
  const qc = useQueryClient(), id = useId(), [mode, setMode] = useState<SoonMode>(modeOf(hours)), [n, setN] = useState(String(hours || standard || 48));
  useEffect(() => { setMode(modeOf(hours)); if (hours) setN(String(hours)); }, [hours]);
  const save = async (next: number | null) => {
    try { await api(`/boards/${boardId}`, 'PATCH', { dueSoonHours: next }); toast(t('manage.dueSaved')); }
    catch (e) { setMode(modeOf(hours)); setN(String(hours || standard || 48)); fail(e as Error); }
    finally { qc.invalidateQueries({ queryKey: ['board', boardId] }); }
  };
  const pick = (m: SoonMode) => { setMode(m); if (m === 'standard') void save(null); else if (m === 'never') void save(0); else commit(); };
  const commit = () => {
    const v = Number(n.trim());
    if (!Number.isInteger(v) || v < 1 || v > 720) { toast(t('manage.dueInvalid')); setN(String(hours || standard || 48)); return; }
    if (v !== hours) void save(v);
  };
  return (
    <section className="mt-6">
      <h3 className={h3}>{t('manage.dueTitle')}</h3>
      <label htmlFor={id} className="block text-sm">{t('manage.dueLabel')}</label>
      <select id={id} value={mode} onChange={e => pick(e.target.value as SoonMode)} className={`${inp} mt-1.5 max-w-xs`}>
        <option value="standard">{t('manage.dueStandard', { value: standard ? t('manage.dueBefore', { n: standard }) : t('manage.dueNever') })}</option>
        <option value="custom">{t('manage.dueCustom')}</option>
        <option value="never">{t('manage.dueNever')}</option>
      </select>
      {mode === 'custom' && (
        <label className="mt-2 flex items-center gap-2 text-sm">
          <input type="number" inputMode="numeric" min={1} max={720} step={1} value={n} onChange={e => setN(e.target.value)} onBlur={commit}
            onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setN(String(hours || standard || 48)); } }}
            className={`${inp} w-24!`} />
          <span>{t('manage.dueHours')}</span>
        </label>
      )}
      <p className={`mt-1.5 text-xs ${muted}`}>{t('manage.dueHint')}</p>
    </section>
  );
}

// Automatisch archivieren (nur Projektleitung, Reiter Board): Nie oder nach 7/14/30/90 Tagen seit dem Häkchen. Beim Einschalten fragt Pinak mit der Zahl der Karten,
// die sofort ins Archiv kämen; lokaler Zustand, weil die Board-Abfrage die Änderung erst im nächsten Takt meldet
const AUTO_DAYS = [7, 14, 30, 90] as const;
function AutoArchive({ boardId, days }: { boardId: string; days: number | null }) {
  const qc = useQueryClient(), id = useId(), [v, setV] = useState<number | null>(days), [noDate, setNoDate] = useState(0);
  useEffect(() => setV(days), [days]);
  const pick = async (next: number | null) => {
    try {
      if (next) {
        const p = await api<{ n: number; noDate: number }>(`/boards/${boardId}/archive/preview?days=${next}`);
        setNoDate(p.noDate);
        if (p.n > 0 && !(await confirmDialog(t('archive.autoConfirm', { n: p.n, days: next }), { title: t('archive.autoConfirmTitle', { n: p.n }), label: t('archive.archive'), danger: false }))) return;
      }
      setV(next);
      await api(`/boards/${boardId}`, 'PATCH', { archiveDays: next });
      toast(next ? t('archive.autoOn') : t('archive.autoOff'));
    } catch (e) { setV(days); fail(e as Error); }
    finally { qc.invalidateQueries({ queryKey: ['board', boardId] }); }
  };
  return (
    <section className="mt-6">
      <h3 className={h3}>{t('archive.autoTitle')}</h3>
      <label htmlFor={id} className="block text-sm">{t('archive.autoLabel')}</label>
      <select id={id} value={v ?? ''} onChange={e => pick(e.target.value ? Number(e.target.value) : null)} className={`${inp} mt-1.5 max-w-xs`}>
        <option value="">{t('archive.autoNever')}</option>
        {AUTO_DAYS.map(n => <option key={n} value={n}>{t('archive.autoAfter', { n })}</option>)}
      </select>
      <p className={`mt-1.5 text-xs ${muted}`}>{t('archive.autoHint')}</p>
      {noDate > 0 && <p className={`mt-1 text-xs ${muted}`}>{t('archive.autoNoDate', { n: noDate })}</p>}
    </section>
  );
}
