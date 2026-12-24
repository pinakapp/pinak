import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DndContext, DragEndEvent, DragOverlay, MouseSensor, TouchSensor, useSensor, useSensors, Active, Over } from '@dnd-kit/core';
import { SortableContext, arrayMove, horizontalListSortingStrategy } from '@dnd-kit/sortable';
import { confirmDialog, toast } from './dialogs';
import { ErrorBoundary } from './ErrorBoundary';
import { api } from './api';
import { AddItem, Avatar, Card, Editable, Ico, Label, LabelGroup, List, ListSort, Member, bgOf, btn, cardColors, closeSafely, fail, sortCards, useMedia } from './ui';
import { useTheme } from './theme';
import { useDensity } from './density';
import { useView } from './view';
import { CalendarView } from './CalendarView';
import { CardDialog } from './CardDialog';
import { ArchiveDialog } from './ArchiveDialog';
import { useBackLayer } from './layers';
import { readCard } from './Inbox';
import { ManageDialog } from './ManageDialog';
import { BoardIcon } from './BoardIcon';
import { checkOnline, ops, useSync } from './offline';
import { warmBoard } from './warm';
import { MembersDialog } from './MembersDialog';
import { useProjects } from './projects';
import { useUI } from './nav';
import { useFeedDraft } from './CalendarDialog';
import { CardColors, Dense, DueSoon, MeCtx, Tone } from './boardCtx';
import { collide, isBelow, pointerY } from './boardDnd';
import { CardBody } from './BoardCard';
import { Column, ListTabs } from './BoardList';
import { Filter, FilterPanel, labelTest, matches, readFilter, writeFilter } from './BoardFilter';
import { BoardMenu, MenuProps, mineOf } from './MainMenu';
import { t } from './texts';
import { isLetter } from './shortcuts';
import { SelectionBar } from './SelectionBar';
import { clearSel, selBoard, setMode, useSelection } from './selection';
// Beim Ziehen nur Listen und Board mitscrollen, nie die Seite: Das Board füllt den Bildschirm (h-dvh). In Firefox für Android ist die Seite mit eingeblendeter
// Adressleiste rechnerisch etwas höher als sichtbar, lässt sich aber nicht per Skript scrollen; dnd-kit prüft die Seite zuerst und blieb dort hängen (Liste scrollte nur nach oben).
const AUTO_SCROLL = { canScroll: (el: Element) => el !== document.scrollingElement };

// Kartenfarben als Kontext: bei gleichen Werten dasselbe Objekt, sonst zeichnete jede Karte bei jedem Neuzeichnen des Boards neu (memo hilft gegen Kontexte nicht)
let lastLook: { bg: string | null; fg: string | null; edge: string | null } | null = null;
const sameLook = (l: { bg: string | null; fg: string | null; edge: string | null }) => (lastLook && lastLook.bg === l.bg && lastLook.fg === l.fg && lastLook.edge === l.edge ? lastLook : (lastLook = l));
export function BoardView({ id, meId, menu }: { id: string; meId: string; menu: MenuProps }) {
  const showProject = mineOf(useProjects().data ?? []).length > 1; // Projektname über dem Boardnamen, wenn es mehrere Projekte gibt
  const qc = useQueryClient(), key = ['board', id], open = useUI(s => s.open);
  const [cardId, setCardId] = useState<string | null>(() => useUI.getState().card), [manage, setManage] = useState(false), [people, setPeople] = useState(false);
  const [archive, setArchive] = useState<{ list?: string } | null>(null); // Dialog „Archiv“, list = vorgewählte Liste
  const [filter, setFilterRaw] = useState<Filter>(() => readFilter(id)), [pinned, setPinned] = useState<Set<string>>(new Set());
  useEffect(() => writeFilter(id, filter), [filter]);
  const setFilter = (f: Filter) => { setFilterRaw(f); setPinned(new Set()); clearSel(true); }; // Mehrfachauswahl: ein anderer Filter hebt die Auswahl auf (sonst änderte sie Ausgeblendetes)
  useEffect(() => { selBoard(id); return () => selBoard(null); }, [id]); // Auswahl gilt nur im offenen Board
  const picking = useSelection(s => s.mode), selOn = useSelection(s => s.mode || s.ids.size > 0);
  // Suche im Filter: der Browser filtert sofort (Titel, Auszug), der Server liefert dazu die Karten, auf die die Wörter in der ganzen Beschreibung oder in Kommentaren passen (offline nur der Browser)
  const sq = filter.q.trim(), online = useSync(s => s.online), [found, setFound] = useState<Set<string> | null>(null);
  useEffect(() => {
    setFound(null);
    if (sq.length < 2 || !online) return;
    let off = false; const h = setTimeout(() => api<string[]>(`/boards/${id}/search?q=${encodeURIComponent(sq)}`).then(r => { if (!off) setFound(new Set(r)); }).catch(() => {}), 300);
    return () => { off = true; clearTimeout(h); };
  }, [sq, id, online]);
  const [activeId, setActiveId] = useState<string | null>(null), [overId, setOverId] = useState<string | null>(null), [after, setAfter] = useState(false);
  useEffect(() => { if (useUI.getState().card) useUI.setState({ card: null }); }, []);
  // Karte aus einer Benachrichtigung bei schon offenem Board
  useEffect(() => useUI.subscribe(s => { if (s.card && s.boardId === id) { setCardId(s.card); useUI.setState({ card: null }); } }), [id]);
  // geöffnete Karte: ihre Benachrichtigungen gelten als gelesen (auch auf anderem Weg geöffnet)
  useEffect(() => { if (cardId) readCard(qc, cardId); }, [cardId]);
  const q = useQuery({ queryKey: key, queryFn: () => api(`/boards/${id}`) });
  useEffect(() => { if (q.data) document.title = `${q.data.board.name} · Pinak`; return () => { document.title = 'Pinak'; }; }, [q.data?.board?.name]);
  const inv = () => qc.invalidateQueries({ queryKey: key });
  const run = (p: Promise<any>) => p.then(inv).catch(fail);
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }));
  useEffect(() => {
    // „board“: auch Name, Icon, Hintergrund oder Mitglieder geändert, nur dann die Boardliste neu laden (der Server bündelt Meldungen, höchstens etwa 4 pro Sekunde)
    // „inbox“: nur die Benachrichtigungen dieser Person haben sich geändert (Board und Karten bleiben)
    const all = () => { inv(); qc.invalidateQueries({ queryKey: ['card'] }); qc.invalidateQueries({ queryKey: ['trash', id] }); qc.invalidateQueries({ queryKey: ['archive', id] }); };
    // Änderungen von außen: jede Meldung lädt das ganze Board. Große Boards höchstens alle n ms (1 ms je Karte ab 1.000 Karten, höchstens 5 s; bei 5.000 Karten und
    // einer Änderung alle 2 s war der Hauptthread sonst zu 81 % belegt), in einem nicht sichtbaren Tab erst beim Zurückkehren; Meldungen dazwischen ergeben ein Neuladen am Ende
    let last = 0, later: ReturnType<typeof setTimeout> | undefined, missed = false;
    const reload = () => { later = undefined; last = Date.now(); all(); warmBoard(id, false, true); };
    const refresh = () => {
      if (document.visibilityState === 'hidden') { missed = true; return; }
      const n = ((qc.getQueryData(key) as any)?.cards?.length ?? 0) as number, gap = n < 1000 ? 0 : Math.min(5000, n), wait = last + gap - Date.now();
      if (wait <= 0) reload(); else later ??= setTimeout(reload, wait);
    };
    const shown = () => { if (document.visibilityState === 'visible' && missed) { missed = false; refresh(); } };
    document.addEventListener('visibilitychange', shown);
    // Herzschlag: der Server sendet alle SSE_PING_MS ein „ping“ mit dem Takt. Bleibt es zweimal aus, hängt die Verbindung (Zug-WLAN im Tunnel meldet keinen Fehler):
    // Verbindung prüfen (offline → Warteschlange, Test alle 15 s) und neu aufbauen, sobald der Server wieder erreichbar ist; nach einem neuen Aufbau den Stand nachladen
    let es: EventSource | null = null, dog: ReturnType<typeof setTimeout> | undefined, every = 25000, opened = false, stale = false;
    const watch = () => { clearTimeout(dog); dog = setTimeout(async () => { stale = true; if (await checkOnline()) connect(); }, 2 * every + 5000); };
    const connect = () => {
      es?.close(); stale = false;
      es = new EventSource(`/api/boards/${id}/events`);
      es.onopen = () => { if (opened) { all(); warmBoard(id, true, true); } opened = true; watch(); };
      es.addEventListener('ping', e => { const n = Number(e.data); if (n > 0) every = n; watch(); });
      es.onmessage = e => { watch(); if (e.data === 'inbox') { qc.invalidateQueries({ queryKey: ['notifications'] }); return; } if (e.data === 'board') qc.invalidateQueries({ queryKey: ['boards'] }); refresh(); };
    };
    connect();
    const off = useSync.subscribe((s, prev) => { if (s.online && !prev.online && stale) connect(); });
    return () => { clearTimeout(dog); clearTimeout(later); off(); es?.close(); document.removeEventListener('visibilitychange', shown); };
  }, [id]);
  useEffect(() => { if (q.isError && (q.error as any)?.status === 404) { open(null, true); qc.invalidateQueries({ queryKey: ['boards'] }); } }, [q.isError]);
  useBackLayer(!!cardId, () => closeSafely(() => setCardId(null))); // Zurück-Taste schließt nur die Karte (auch in der Android-App)
  // Karte aus einem Link: gehört sie nach dem frischen Laden nicht zu diesem Board, nicht öffnen (gelöschte oder fremde Karten meldet der Kartendialog selbst);
  // archivierte Karten dieses Boards öffnen nur lesend
  const linked = useRef(cardId);
  useEffect(() => {
    if (!linked.current || q.isFetching || !q.isFetchedAfterMount || !q.data) return;
    const c = linked.current; linked.current = null;
    if (cardId !== c || q.data.cards.some((x: Card) => x.id === c)) return;
    qc.fetchQuery<any>({ queryKey: ['card', c], queryFn: () => api(`/cards/${c}`) }).then(d => { if (!d?.card?.archivedAt || d.card.boardId !== id) throw 0; })
      .catch(() => { setCardId(x => (x === c ? null : x)); toast(t('board.cardMissing')); });
  }, [q.isFetching]);
  const { dark } = useTheme(), mobile = useMedia('(max-width: 639px)'), scroll = useRef<HTMLDivElement>(null);
  const [density, setDensity] = useDensity(id), dense = density === 'compact';
  const [view, setView] = useView(id), cal = view === 'calendar'; // Board oder Kalender, nur auf diesem Gerät
  useEffect(() => { if (cal) clearSel(); }, [cal]); // Auswahl nur in der Board-Ansicht
  // Taste K schaltet die Kartendichte um (nicht in Feldern, nicht über Dialogen, nicht mit Strg/⌘/Alt, nicht beim Gedrückthalten; wie „/“ für die Filter)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!isLetter(e, 'k') || e.ctrlKey || e.metaKey || e.altKey || e.repeat || document.querySelector('[role="dialog"]') || (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable="true"]')) return;
      e.preventDefault(); setDensity(dense ? 'normal' : 'compact'); toast(dense ? t('board.densityNormal') : t('board.densityCompact'));
    };
    addEventListener('keydown', key); return () => removeEventListener('keydown', key);
  }, [id, dense]);
  // Meine Ansicht: 'board' = ein Scrollbereich für alle Listen (nur Desktop), sonst (Standard) scrollt jede Liste für sich
  const shared = !mobile && q.data?.prefs?.scroll === 'board';
  // Desktop mit gemeinsamem Scrollbereich: Schatten unter den festen Listenköpfen, sobald Karten darunter durchlaufen
  useEffect(() => {
    const el = scroll.current; if (!shared || !el) return;
    const f = () => { if (el.scrollTop > 0) el.dataset.stuck = ''; else delete el.dataset.stuck; };
    f(); el.addEventListener('scroll', f, { passive: true });
    return () => el.removeEventListener('scroll', f);
  }, [shared, !!q.data, cal]);
  // Desktop: mit der Maus am Hintergrund oder auf einer Liste ziehen verschiebt ein breites Board waagrecht (nicht auf Karten, Knöpfen, Feldern und der Scrollleiste).
  // Erst ab 4 px Bewegung, damit ein Klick (z. B. auf den Listennamen) ein Klick bleibt; der Klick nach dem Verschieben wird verschluckt.
  useEffect(() => {
    const el = scroll.current; if (mobile || !el) return;
    let id = -1, x0 = 0, l0 = 0, on = false;
    const down = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      if (e.pointerType !== 'mouse' || e.button !== 0 || el.scrollWidth <= el.clientWidth || e.clientY - r.top >= el.clientHeight || e.clientX - r.left >= el.clientWidth
        || (e.target as Element).closest('[role="group"], button, a, input, textarea, select, [contenteditable="true"]')) return;
      if (!(e.target as Element).closest('section[data-list]')) { // freier Hintergrund: gar keine Textauswahl beginnen
        e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur?.(); // preventDefault verhindert auch den Fokuswechsel; ohne blur blieben offene Felder (AddItem) offen
      }
      id = e.pointerId; x0 = e.clientX; l0 = el.scrollLeft; on = false;
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== id) return;
      if (!on && Math.abs(e.clientX - x0) < 4) return;
      if (!on) { on = true; el.setPointerCapture(id); el.dataset.panning = ''; getSelection()?.removeAllRanges(); }
      el.scrollLeft = l0 - (e.clientX - x0);
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== id) return; id = -1;
      if (!on) return; on = false; delete el.dataset.panning;
      const eat = (ev: MouseEvent) => { ev.stopPropagation(); ev.preventDefault(); }; // der Klick folgt direkt auf pointerup, danach nicht mehr schlucken
      addEventListener('click', eat, { capture: true, once: true }); setTimeout(() => removeEventListener('click', eat, { capture: true }), 0);
    };
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    return () => { el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
  }, [mobile, shared, !!q.data, cal]);
  const data = q.data;
  // „Bald fällig“: ein Wecker auf den nächsten Farbwechsel einer offenen Karte (gelb ab hours vor der Fälligkeit, rot ab der Fälligkeit) statt eines Takts für alle
  const soonH: number = data?.dueSoon?.hours ?? 48, [tick, setTick] = useState(0);
  useEffect(() => {
    if (!data) return;
    const now = Date.now(), h = soonH * 36e5; let next = Infinity;
    for (const c of data.cards as Card[]) { if (!c.due || c.dueDone) continue; const d = Date.parse(c.due); for (const x of [d - h, d]) if (x > now && x < next) next = x; }
    // um Mitternacht wechseln Gestern/Heute/Morgen auf den Karten (fmtDue)
    if ((data.cards as Card[]).some(c => c.due)) { const m = new Date(); m.setHours(24, 0, 0, 0); next = Math.min(next, m.getTime()); }
    if (next === Infinity) return;
    const tm = setTimeout(() => setTick(n => n + 1), Math.min(next - now + 250, 2 ** 31 - 1)); return () => clearTimeout(tm);
  }, [data, soonH, tick]);
  const dueSoon = useMemo(() => ({ hours: soonH, tick }), [soonH, tick]);
  // stabile Werte für die Karten (memo in BoardCard.tsx): Personenliste nur neu, wenn sich die Mitglieder ändern; Handler über eine Referenz;
  const everyone: Member[] = useMemo(() => data ? [...data.members].sort((a: Member, b: Member) => (a.userId === meId ? -1 : b.userId === meId ? 1 : 0)) : [], [data?.members, meId]);
  const members = useMemo(() => everyone.filter(m => !m.service), [everyone]);
  const taskRef = useRef<(taskId: string, done: boolean) => void>(() => {}), onTaskStable = useCallback((taskId: string, done: boolean) => taskRef.current(taskId, done), []);
  if (!data) return <p className="p-6 text-zinc-500 dark:text-zinc-400">{t('common.loading')}</p>;
  const cards: Card[] = data.cards, lists: List[] = data.lists, canEdit = data.role !== 'viewer', lead = data.role === 'lead';
  // der angemeldete Benutzer steht überall an erster Stelle
  // everyone mit Dienstkonten (nur für „Personen im Board“); members ohne sie: Filter, Zuordnen, Erwähnen, Kopfzeile (Dienstkonten lassen sich nicht zuordnen)
  const locked = !!data.board.listsLocked, listEdit = lead && !locked; // Listen gestaltet die Projektleitung; das Schloss schützt zusätzlich vor versehentlichen Änderungen
  const lw: number = data.prefs?.listWidth ?? 288;
  const sortOf = (l: string): ListSort | null => data.prefs?.listSort?.[l] ?? null;
  // eigene Farben (Meine Ansicht) gehen vor: leer = wie das Board, 'none' = Standard ohne Farbe; die Projektleitung sieht immer die Farben für alle
  const pb: string | null = lead ? null : data.prefs?.bg ?? null, pc: string | null = lead ? null : data.prefs?.cardBg ?? null;
  const bg: string | null = pb ? (pb === 'none' ? null : pb) : data.board.bg;
  const bgImg: string | null = (pb === 'image' ? data.prefs?.bgImage : pb ? null : data.board.bgImage) ?? null, bgCss = bgOf(bg, dark, bgImg), def = !!bgCss; // eigenes Bild oder das des Boards
  const look = pc ? cardColors(pc === 'none' ? null : pc, null, dark) : cardColors(data.board.cardBg, data.board.cardFg, dark);
  // Glas nur mit Hintergrundbild; eigene Wahl vor der Vorgabe des Boards, die Projektleitung sieht immer die Vorgabe (wie bei den Farben)
  const glass = bg === 'image' && !!bgImg && ((lead ? null : data.prefs?.listStyle) ?? data.board.listStyle) === 'glass';
  // Hell/Dunkel folgt dem Theme; ein gewählter Hintergrund ist auch im hellen Modus kräftig, darauf steht weiße Schrift
  const tone: Tone = dark || !!def ? 'dark' : 'light';
  const hb = tone === 'dark' ? 'rounded-lg bg-white/15 px-3 py-1.5 text-sm text-white transition hover:bg-white/25' : tone === 'light' ? 'rounded-lg bg-black/5 px-3 py-1.5 text-sm text-zinc-800 transition hover:bg-black/10' : btn;
  // Kopfzeile ohne Behälter um die Knopfgruppen: Symbole stehen frei, Fläche nur beim Darüberfahren und für gewählte Zustände (sel)
  const grp = tone === 'dark' ? 'text-white' : tone === 'light' ? 'text-zinc-800' : '';
  const hov = tone === 'dark' ? 'hover:bg-white/20' : tone === 'light' ? 'hover:bg-black/5' : 'hover:bg-black/5 dark:hover:bg-white/10';
  const sel = tone === 'dark' ? 'bg-white/25 text-white' : tone === 'light' ? 'bg-black/[.07] text-zinc-900' : 'bg-black/[.07] dark:bg-white/15';
  const tbBase = 'relative grid h-11 w-11 place-items-center rounded-lg transition disabled:cursor-default sm:h-9 sm:w-9';
  const tb = `${tbBase} ${hov}`;
  const toneText = tone === 'dark' ? 'text-white' : tone === 'light' ? 'text-zinc-900' : '';
  // Filter auf bekannte Mitglieder/Labels beschränken (gelöschte Einträge dürfen nichts ausblenden; „Ohne Label“ nur, wenn es Labels gibt;
  // „Ohne <Gruppe>“ nur, solange die Gruppe exklusiv ist und Labels hat, wie im Filter angeboten)
  const lgroups: LabelGroup[] = data.labelGroups ?? [];
  const lOk = (x: string) => x === 'none' ? data.labels.length > 0
    : x.startsWith('none:') ? lgroups.some(g => g.id === x.slice(5) && g.exclusive) && data.labels.some((l: Label) => l.groupId === x.slice(5))
    : data.labels.some((l: Label) => l.id === x);
  const ef: Filter = { m: filter.m.filter(x => x === 'none' || members.some(m => m.userId === x)), l: filter.l.filter(lOk), d: filter.d, s: filter.s, q: filter.q };
  const lt = labelTest(ef.l, data.labels, lgroups);
  const visible = cards.filter(c => pinned.has(c.id) || matches(c, ef, lt, found));
  // neu angelegte Karten bleiben sichtbar, auch wenn sie den Filter nicht erfüllen
  const addCard = (listId: string, title: string, top = false) => {
    const before = new Set(cards.map(c => c.id)), p = ops.addCard(id, listId, title, undefined, top);
    const fresh = ((qc.getQueryData(key) as any)?.cards ?? []).find((c: Card) => !before.has(c.id));
    if (fresh) setPinned(s => new Set(s).add(fresh.id));
    run(p);
  };
  const activeCard = cards.find(c => c.id === activeId) ?? null;
  const overList = overId ? (cards.find(c => c.id === overId)?.listId ?? (lists.some(l => l.id === overId) ? overId : null)) : null;
  const onTask = (taskId: string, done: boolean) => run(ops.toggleTask(id, taskId, done)); taskRef.current = onTask;
  const clear = () => { setActiveId(null); setOverId(null); setAfter(false); };
  const track = (a: Active, o: Over | null, py: number | null) => { const oid = o ? String(o.id) : null, af = isBelow(a, o, py); setOverId(p => (p === oid ? p : oid)); setAfter(p => (p === af ? p : af)); };

  function onDragEnd(ev: DragEndEvent) {
    const { active, over } = ev;
    clear();
    if (active.data.current?.type === 'list') {
      if (!over || !listEdit || over.id === active.id) return;
      const oi = lists.findIndex(l => l.id === active.id), ni = lists.findIndex(l => l.id === over.id);
      if (oi < 0 || ni < 0) return;
      const re = arrayMove(lists, oi, ni), prev = re[ni - 1]?.pos ?? 0, next = re[ni + 1]?.pos ?? prev + 2048;
      ops.moveList(id, String(active.id), (prev + next) / 2).catch(fail);
      return;
    }
    if (!over || !canEdit || over.id === active.id) return; // über der eigenen Position loslassen: nichts ändern
    const card = cards.find(c => c.id === active.id)!, overCard = cards.find(c => c.id === over.id);
    const listId = overCard ? overCard.listId : String(over.id);
    if (!overCard && !lists.some(l => l.id === listId)) return;
    const col = cards.filter(c => c.listId === listId && c.id !== card.id).sort((a, b) => a.pos - b.pos);
    // sortierte Liste: darin nicht umsortieren; hineingezogene Karten kommen in der eigenen Reihenfolge ans Ende und erscheinen an ihrem Platz nach Fälligkeit
    if (sortOf(listId)) { if (card.listId === listId) { toast(t('list.sortedHint')); return; } ops.patchCard(id, card.id, { listId, pos: (col.at(-1)?.pos ?? 0) + 1024 }).catch(fail); return; }
    let idx = overCard ? col.findIndex(c => c.id === over.id) : col.length;
    if (overCard && (card.listId === listId ? card.pos < overCard.pos : isBelow(active, over, pointerY(ev)))) idx++;
    const prev = col[idx - 1]?.pos ?? 0, next = col[idx]?.pos ?? prev + 2048;
    ops.patchCard(id, card.id, { listId, pos: (prev + next) / 2 }).catch(fail);
  }

  // Alle Karten einer Liste archivieren (nur Projektleitung, nur online): Rückfrage mit der Zahl, auch der vom Filter ausgeblendeten; „Rückgängig“ holt genau diese zurück
  const archiveList = async (l: List, shown: number) => {
    const n = cards.filter(c => c.listId === l.id).length, hidden = n - shown;
    if (!useSync.getState().online) { toast(t('archive.onlineOnly')); return; }
    const text = t('archive.listConfirmText', { n }) + (hidden > 0 ? ` ${t('archive.listConfirmHidden', { n: hidden })}` : '');
    if (!(await confirmDialog(text, { title: t('archive.listConfirm', { n }), label: t('archive.archive'), danger: false }))) return;
    try {
      const r = await api<{ batch: string | null; n: number }>(`/lists/${l.id}/archive`, 'POST');
      inv();
      if (r.batch) toast(t('archive.listDone', { n: r.n }), { label: t('common.undo'), run: () => { api(`/boards/${id}/unarchive`, 'POST', { batch: r.batch }).then(inv).catch(fail); } });
    } catch (e) { fail(e as Error); }
  };
  const columns = <>
    <SortableContext items={lists.map(l => l.id)} strategy={horizontalListSortingStrategy}>
    {lists.map(l => (
      <Column key={l.id} l={l} labels={data.labels} members={members} canEdit={canEdit} canEditList={listEdit} width={mobile ? 'calc(100vw - 2rem)' : lw} tone={tone} shared={shared} glass={glass} cards={sortCards(visible.filter(c => c.listId === l.id), sortOf(l.id))} sort={sortOf(l.id)} onSort={s => run(ops.setListSort(id, l.id, s))} total={cards.filter(c => c.listId === l.id).length}
        active={!!activeCard} target={!!activeCard && overList === l.id} ghost={!!activeCard && overList === l.id && activeCard.listId !== l.id && !sortOf(l.id)} overId={overId} after={after}
        onAdd={(title, top) => addCard(l.id, title, top)} onRename={name => run(ops.renameList(id, l.id, name))} onDone={done => run(ops.setListDone(id, l.id, done))}
        onDelete={() => run(ops.deleteList(id, l.id))} onOpen={setCardId} onTask={onTaskStable} lead={lead} onArchiveAll={shown => archiveList(l, shown)} onShowArchive={() => setArchive({ list: l.id })} />
    ))}
    </SortableContext>
    {listEdit && <div className="shrink-0 snap-center self-start" style={{ width: mobile ? 'calc(100vw - 2rem)' : lw }}><AddItem label={t('list.add')} placeholder={t('list.name')} tone={tone} onSubmit={name => run(ops.addList(id, name))} /></div>}
  </>;

  return (
    <MeCtx.Provider value={meId}><CardColors.Provider value={sameLook(look)}><Dense.Provider value={dense}><DueSoon.Provider value={dueSoon}>
      <div className={`flex h-full flex-col ${glass ? 'glass' : ''}`} style={def ? { background: bgCss } : undefined}>
        {/* Desktop: Hauptmenü in einer eigenen Spalte links, rechts davon die Kopfzeile; Handy: Menü rechts in der Kopfzeile. Filter und Suche hinter dem Filter-Symbol (FilterPanel) */}
        <div className={`shrink-0 sm:flex sm:items-start ${toneText}`}>
        {!mobile && <div className="flex shrink-0 items-center gap-2.5 pl-6 pt-5"><BoardMenu {...menu} tone={tone} /></div>}
        <div className="min-w-0 flex-1">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 pb-1 pt-3 sm:pb-0 sm:pl-4 sm:pr-6 sm:pt-5">
          <div className="flex min-w-0 flex-1 basis-full items-center gap-2.5 sm:min-h-12 sm:basis-auto">
          {mobile && <BoardMenu {...menu} tone={tone} />}
          <BoardIcon icon={data.board.icon} name={data.board.name} tint={data.board.iconBg} size={showProject && data.project ? 36 : 28} />{/* mit Projektname so hoch wie der Textblock */}
          <div className="flex min-w-0 flex-1 flex-col sm:flex-none">
          {showProject && data.project && <span className="truncate text-xs font-medium leading-none">{data.project.name}</span>}
          <h1 className="min-w-0 truncate text-xl font-semibold tracking-tight"><Editable value={data.board.name} disabled={!lead} onSave={name => { qc.setQueryData(['boards'], (d: any) => d?.map((b: any) => (b.id === id ? { ...b, name } : b))); run(api(`/boards/${id}`, 'PATCH', { name }).then(() => qc.invalidateQueries({ queryKey: ['boards'] })).catch(e => { qc.invalidateQueries({ queryKey: ['boards'] }); throw e; })); }} /></h1>
          </div>
          {mobile && <button className={cal ? `${tbBase} shrink-0 bg-brand-600 text-white` : `${tb} shrink-0`} aria-label={t('common.calendar')} aria-pressed={cal} title={cal ? t('board.backToBoard') : t('common.calendar')} onClick={() => setView(cal ? 'board' : 'calendar')}><Ico n="calendar" /></button>}
          </div>
          <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end sm:gap-3">
            {!mobile && <div role="group" aria-label={t('board.view')} className={`flex items-center gap-1 rounded-xl p-1 ${grp}`}>
              {([['board', 'columns', t('common.board')], ['calendar', 'calendar', t('common.calendar')]] as const).map(([v, ic, label]) => (
                <button key={v} aria-pressed={view === v} onClick={() => setView(v)} className={`flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium transition ${view === v ? sel : hov}`}><Ico n={ic} size={18} />{label}</button>
              ))}
            </div>}
            {data.role === 'viewer' && <span className="text-xs opacity-70">{t('board.readOnly')}</span>}
            {/* Ansicht: persönliche Einstellungen (das Standard-Board steht unter „Beim Start“ in Ansicht anpassen/Darstellung) */}
            <div className={`flex items-center gap-1 rounded-xl p-1 ${grp}`}>
              <FilterPanel f={ef} set={setFilter} labels={data.labels} groups={data.labelGroups ?? []} members={members} meId={meId} tb={tb} tbBase={tbBase} shown={visible.length} total={cards.length} archived={data.archived ?? 0} onArchive={() => setArchive({})} />
              {/* Mehrfachauswahl: Auswahlmodus, in derselben Fläche wie der Filter; nur ab Bearbeiter und nur in der Board-Ansicht */}
              {canEdit && !cal && <button className={picking ? `${tbBase} ${sel}` : tb} aria-pressed={picking} aria-label={t('select.button')} title={t('select.buttonHint')} onClick={() => setMode(!picking)}><Ico n="squareCheck" /></button>}
            </div>
            {/* Zusammenarbeit: Mitglieder als Avatare */}
            <button className={`flex h-[52px] items-center gap-1.5 rounded-xl px-3 transition sm:h-11 sm:px-2.5 ${grp} ${hov}`} onClick={() => setPeople(true)}>
              <span className="sr-only">{t('board.membersSr', { n: members.length })}</span>
              <span className="flex -space-x-2" aria-hidden="true">{members.slice(0, 4).map(m => <Avatar key={m.userId} name={m.name} id={m.userId} color={m.color} photo={m.avatar} size={mobile ? 34 : 28} />)}</span>
              {members.length > 4 && <span className="text-xs font-medium tabular-nums" aria-hidden="true">+{members.length - 4}</span>}
            </button>
            {/* Board-Einstellungen */}
            <div className={`flex items-center gap-1 rounded-xl p-1 ${grp}`}>
              <button className={tb} title={lead ? t('common.manageBoard') : t('common.adjustView')} aria-label={lead ? t('common.manageBoard') : t('common.adjustView')} onClick={() => setManage(true)}><Ico n="sliders" /></button>
              {lead && <button className={locked ? `${tbBase} bg-brand-600 text-white hover:bg-brand-700` : tb} aria-pressed={locked} title={locked ? t('board.unlockLists') : t('board.lockLists')} aria-label={t('board.lockLists')}
                onClick={() => run(api(`/boards/${id}`, 'PATCH', { listsLocked: !locked }))}><Ico n={locked ? 'lock' : 'unlock'} /></button>}
            </div>
          </div>
        </header>
        </div>
        </div>
        {cal ? <CalendarView cards={visible} lists={lists} labels={data.labels} canEdit={canEdit} mobile={mobile} filtered={visible.length !== cards.length} onOpen={setCardId}
          onDue={(cid, due) => ops.patchCard(id, cid, { due }).catch(e => { fail(e); throw e; })}
          onSubscribe={menu.me.calendarFeeds ? () => { useFeedDraft.setState({ boardId: id, name: data.board.name }); menu.onAccount('calendar'); } : undefined} /> :
        <DndContext sensors={sensors} autoScroll={AUTO_SCROLL} collisionDetection={collide} onDragStart={e => setActiveId(String(e.active.id))} onDragMove={e => track(e.active, e.over, pointerY(e))} onDragCancel={clear} onDragEnd={onDragEnd}>
          {mobile && <ListTabs lists={lists} sorts={data.prefs?.listSort ?? {}} counts={Object.fromEntries(lists.map(l => [l.id, visible.filter(c => c.listId === l.id).length]))} totals={Object.fromEntries(lists.map(l => [l.id, data.cards.filter((c: Card) => c.listId === l.id).length]))} scroll={scroll} tone={tone} />}
          {/* shared (Desktop, Meine Ansicht): ein Scrollbereich für alle Listen (beide Richtungen), innen eine Zeile so hoch wie die längste Liste, damit jeder Listenkopf oben stehen bleibt;
              sonst scrollt jede Liste für sich (Desktop nebeneinander, Handy seitenweise) */}
          {!shared ? <div ref={scroll} className={`flex flex-1 items-start overflow-x-auto ${mobile ? `gap-3 px-4 ${selOn ? 'pb-36' : 'pb-4'} pt-2 ${activeCard ? '' : 'snap-x snap-mandatory'}` : `min-h-0 gap-4 px-6 ${selOn ? 'pb-24' : 'pb-6'} pt-4 data-panning:cursor-grabbing data-panning:select-none`}`}>
            {columns}
          </div> : <div ref={scroll} data-board-scroll className="group/board mt-4 min-h-0 flex-1 overflow-auto data-panning:cursor-grabbing data-panning:select-none">{/* Abstand zur Kopfzeile außerhalb, damit er beim Scrollen gleich bleibt */}
            <div className={`flex min-h-full w-max items-stretch gap-4 px-6 ${selOn ? 'pb-24' : 'pb-6'}`}>
              {columns}
            </div>
          </div>}
          <DragOverlay dropAnimation={{ duration: 180, easing: 'ease' }}>
            {activeCard && <CardBody c={activeCard} labels={data.labels} members={members} canEdit={false} lifted className="rotate-3 cursor-grabbing" />}
          </DragOverlay>
        </DndContext>}
        {!cal && canEdit && <SelectionBar boardId={id} cards={visible} lists={lists} members={members} mobile={mobile} />}
        {archive && <ArchiveDialog boardId={id} boardName={data.board.name} icon={data.board.icon ?? null} iconBg={data.board.iconBg ?? null} labels={data.labels} meId={meId} lead={lead} canEdit={canEdit}
          list={archive.list} hidden={!!cardId} onOpen={setCardId} onClose={() => setArchive(null)} />}
        {/* onOpenCard: erst das Board wechseln, sonst übernimmt das offene Board (useUI.subscribe) die Karte */}
        {cardId && <ErrorBoundary key={cardId} area="card" onClose={() => setCardId(null)}><CardDialog id={cardId} boardId={id} labels={data.labels} groups={data.labelGroups ?? []} members={members} meId={meId} lead={lead} canEdit={canEdit} time={data.timeTracking ?? true} onClose={() => setCardId(null)} onOpenCard={(b, c) => { if (b !== id) open(b); useUI.setState({ card: c }); }} /></ErrorBoundary>}
        {manage && <ManageDialog boardId={id} role={data.role} labels={data.labels} groups={data.labelGroups ?? []} bg={data.board.bg} myBg={pb} myCardBg={pc} bgImage={data.board.bgImage ?? null} myBgImage={data.prefs?.bgImage ?? null} icon={data.board.icon ?? null} iconBg={data.board.iconBg ?? null} cardBg={data.board.cardBg} cardFg={data.board.cardFg} listWidth={lw} scroll={data.prefs?.scroll === 'board' ? 'board' : 'list'} listStyle={data.board.listStyle ?? null} archiveDays={data.board.archiveDays ?? null} dueSoonHours={data.board.dueSoonHours ?? null} dueSoonStandard={data.dueSoon?.standard ?? 48} myListStyle={data.prefs?.listStyle ?? null} boardName={data.board.name} meId={meId} onOpenCard={c => { setManage(false); setCardId(c); }} onDelete={() => api(`/boards/${id}`, 'DELETE').then(() => { open(null); qc.invalidateQueries({ queryKey: ['boards'] }); }).catch(fail)} onClose={() => setManage(false)} />}
        {people && <MembersDialog boardId={id} role={data.role} members={everyone} meId={meId} projectId={data.project?.id} onClose={() => setPeople(false)} />}
      </div>
    </DueSoon.Provider></Dense.Provider></CardColors.Provider></MeCtx.Provider>
  );
}
