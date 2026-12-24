// Suche über alle Boards: Dialog mit Treffern aus /api/search (Titel, Beschreibung, Kommentare, alle Projekte, archivierte am Ende),
// offen über Hauptmenü, Startseite, Filter („In allen Boards suchen“) und Taste S. Offline: nur die Boards im Gerätespeicher (Titel und Beschreibung, ohne Kommentare).
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { QueryClient, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { CloseBtn, Ico, Modal, closeSafely, useMedia } from './ui';
import { BoardIcon } from './BoardIcon';
import { useSync } from './offline';
import { useUI } from './nav';
import { isLetter } from './shortcuts';
import { searchTerms, snippetOf } from './snippet';
import { t } from './texts';

export type Hit = { id: string; title: string; board: string; boardId: string; project?: string; projectId?: string; list: string; excerpt?: string; snippet?: string; commentBy?: string; inComment?: boolean; archived?: boolean };
type MenuBoard = { id: string; name: string; icon?: string | null; iconBg?: string | null; projectId?: string; projectName?: string };

/** Dialog offen; q = Suchtext zum Start (aus dem Filter), board = mit „Nur dieses Board“ beginnen */
export const useSearch = create<{ open: boolean; q: string; board: boolean }>(() => ({ open: false, q: '', board: false }));
export const openSearch = (q = '', board = false) => useSearch.setState({ open: true, q, board });
/** Taste S öffnet die Suche: nicht in Feldern, nicht über einem Dialog, nicht mit Strg/⌘/Alt (wie ?, / und K) */
export function onSearchKey(e: KeyboardEvent) {
  if (!isLetter(e, 's') || e.ctrlKey || e.metaKey || e.altKey || e.repeat || document.querySelector('[role="dialog"]') || (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable="true"]')) return;
  e.preventDefault(); openSearch();
}

// HTML der Beschreibung (aus dem Gerätespeicher) als Text, wie cards.plain im Server: Blockenden zu Leerzeichen
const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };
const plainOf = (html: string) => html.replace(/<\/(p|h\d|li|blockquote|pre|tr|td|th)>|<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, k) => ENT[k]);
/** Offline: alle Wörter in Titel oder Beschreibung der Karten aus dem Gerätespeicher (ohne Archiv und Kommentare) */
function localSearch(qc: QueryClient, words: string[], board: string | null): Hit[] {
  const out: Hit[] = [], meta = new Map(((qc.getQueryData(['boards']) ?? []) as MenuBoard[]).map(b => [b.id, b]));
  for (const [key, d] of qc.getQueriesData<any>({ queryKey: ['board'] })) {
    const id = key[1] as string;
    if (key.length !== 2 || !d?.cards || !meta.has(id) || (board && id !== board)) continue;
    const lists = new Map<string, any>(d.lists.map((l: any) => [l.id, l]));
    const cards = [...d.cards].sort((a: any, b: any) => (lists.get(a.listId)?.pos ?? 0) - (lists.get(b.listId)?.pos ?? 0) || a.pos - b.pos);
    for (const c of cards) {
      const desc = plainOf((qc.getQueryData<any>(['card', c.id]))?.card?.description ?? '') || c.excerpt || '', hay = `${c.title} ${desc}`.toLowerCase();
      if (!words.every(w => hay.includes(w))) continue;
      out.push({ id: c.id, title: c.title, board: d.board.name, boardId: id, project: meta.get(id)?.projectName, projectId: meta.get(id)?.projectId, list: lists.get(c.listId)?.name ?? '', snippet: snippetOf(desc, words) });
      if (out.length >= 200) return out;
    }
  }
  return out;
}

const esc = (w: string) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Gefundene Wörter hervorheben (ohne HTML aus dem Text: nur Zeichenketten und <mark>) */
function Marked({ text, words }: { text: string; words: string[] }) {
  if (!words.length) return <>{text}</>;
  const parts = text.split(new RegExp(`(${words.map(esc).join('|')})`, 'gi'));
  return <>{parts.map((p, i) => (i % 2 ? <mark key={i} className="rounded-sm bg-amber-200 px-0.5 text-zinc-900 dark:bg-yellow-400/35 dark:text-zinc-50">{p}</mark> : p))}</>;
}

/** key = Umfang und Suchtext, zu denen die Treffer gehören: Treffer zu einer früheren Eingabe lassen sich nie öffnen */
type State = { key: string; hits: Hit[]; more: boolean; local: boolean; failed: boolean };
const EMPTY: State = { key: '', hits: [], more: false, local: false, failed: false };

export function SearchDialog() {
  const qc = useQueryClient(), init = useSearch.getState(), current = useUI(s => s.boardId), online = useSync(s => s.online), desktop = useMedia('(min-width: 640px)');
  const [q, setQ] = useState(init.q), [onlyBoard, setOnlyBoard] = useState(init.board && !!current), [st, setSt] = useState<State>(EMPTY), [active, setActive] = useState(0);
  const uid = useId(), seq = useRef(0), list = useRef<HTMLUListElement>(null);
  const close = () => useSearch.setState({ open: false });
  const words = useMemo(() => searchTerms(q), [q]), scope = onlyBoard && current ? current : null, text = q.trim(), key = `${scope ?? ''}\n${text}`;
  // bis die Treffer zur aktuellen Eingabe da sind, gibt es keine (auch sofort beim Leeren und beim Wechsel des Umfangs)
  const fresh = st.key === key && text.length >= 2, hits = fresh ? st.hits : [], more = fresh && st.more;
  const boards = (qc.getQueryData(['boards']) ?? []) as MenuBoard[], meta = new Map(boards.map(b => [b.id, b]));
  const manyProjects = new Set(boards.map(b => b.projectId)).size > 1;
  const run = async (offset: number) => {
    const n = ++seq.current;
    if (text.length < 2) { setSt(EMPTY); return; }
    const local = (): State => ({ key, hits: localSearch(qc, words, scope), more: false, local: true, failed: false });
    if (!useSync.getState().online) { setSt(local()); setActive(0); return; }
    try {
      const r: Hit[] = await api(`/search?${new URLSearchParams({ q: text, offset: String(offset), limit: '26', ...(scope ? { boardId: scope } : {}) })}`);
      if (n !== seq.current) return;
      setSt(s => ({ key, hits: offset ? [...s.hits, ...r.slice(0, 25)] : r.slice(0, 25), more: r.length > 25 && offset + 25 <= 475, local: false, failed: false }));
      if (!offset) setActive(0);
    } catch (e) {
      if (n !== seq.current) return;
      setSt((e as { status?: number }).status === 0 ? local() : { ...EMPTY, key, failed: true }); setActive(0);
    }
  };
  useEffect(() => { const h = setTimeout(() => void run(0), 250); return () => clearTimeout(h); }, [text, scope, online]);
  useEffect(() => { list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const go = (h: Hit) => {
    close();
    if (h.boardId !== useUI.getState().boardId) useUI.getState().open(h.boardId); // erst das Board, dann die Karte (sonst übernimmt das offene Board sie)
    useUI.setState({ card: h.id });
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault();
    if (!hits.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive(a => (a + (e.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length); }
    else if (e.key === 'Enter' && !e.nativeEvent.isComposing) go(hits[active] ?? hits[0]);
  };
  const status = text.length < 2 ? t('search.short') : !fresh ? '' : st.failed ? t('search.failed') : !hits.length ? t('search.none')
    : more ? t('search.foundMore', { n: hits.length }) : t('search.found', { n: hits.length });
  const seg = (on: boolean) => `h-11 rounded-lg px-3 text-sm font-medium transition sm:h-8 ${on ? 'bg-white text-brand-700 shadow-sm dark:bg-zinc-700 dark:text-white' : 'text-zinc-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10'}`;
  return (
    <Modal onClose={close} label={t('search.title')} head={<>
      <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-semibold">{t('search.title')}</h2><CloseBtn onClick={() => closeSafely(close)} /></div>
      <div className="mt-3 flex h-12 items-center gap-2 rounded-xl bg-white px-3 text-zinc-600 ring-1 ring-(--field-ring) focus-within:ring-2 focus-within:ring-brand-500 dark:bg-zinc-800 dark:text-zinc-300 dark:focus-within:ring-brand-400">
        <Ico n="search" size={20} />
        <input autoFocus value={q} onChange={e => setQ(e.target.value)} onKeyDown={onKey} placeholder={t('search.placeholder')} aria-label={t('search.field')} enterKeyHint="search" maxLength={200}
          role="combobox" aria-expanded={hits.length > 0} aria-controls={`${uid}-list`} aria-autocomplete="list" aria-activedescendant={hits.length ? `${uid}-o${active}` : undefined}
          className="min-w-0 flex-1 bg-transparent text-base text-zinc-900 outline-none placeholder:text-zinc-500 dark:text-zinc-100 dark:placeholder:text-zinc-400" />
        {q && <button type="button" aria-label={t('search.clear')} onClick={() => setQ('')} className="-mr-2 grid h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-black/5 dark:hover:bg-white/10"><Ico n="x" size={16} /></button>}
      </div>
      {fresh && st.local && <p className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-500/15 dark:text-amber-200">{t('search.offline')}</p>}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        {current ? <div role="group" aria-label={t('search.scope')} className="flex gap-1 rounded-xl bg-zinc-100 p-1 dark:bg-zinc-800">
          <button type="button" aria-pressed={!onlyBoard} onClick={() => setOnlyBoard(false)} className={seg(!onlyBoard)}>{t('search.all')}</button>
          <button type="button" aria-pressed={onlyBoard} onClick={() => setOnlyBoard(true)} className={seg(onlyBoard)}>{t('search.board')}</button>
        </div> : <span />}
        <span role="status" className="text-sm text-zinc-600 dark:text-zinc-300">{status}</span>
      </div>
    </>}>
      {text.length < 2 && <p className="pt-3 text-sm text-zinc-600 dark:text-zinc-300">{t('search.intro')}</p>}
      <ul ref={list} id={`${uid}-list`} role="listbox" aria-label={t('search.results')} className="flex flex-col gap-0.5 pt-2">
        {hits.map((h, i) => {
          const b = meta.get(h.boardId), where = { board: h.board, list: h.list, project: h.project ?? '' };
          const snip = h.snippet ?? (h.inComment ? undefined : h.excerpt);
          return (
            <li key={h.id} id={`${uid}-o${i}`} data-i={i} role="option" aria-selected={i === active} onClick={() => go(h)} onMouseMove={() => i !== active && setActive(i)}
              className={`cursor-pointer rounded-xl px-3 py-2.5 ring-inset ${i === active ? 'bg-brand-50 ring-2 ring-brand-600 dark:bg-brand-500/15 dark:ring-brand-400' : ''}`}>
              <div className="flex items-start gap-2">
                <span className="min-w-0 flex-1 font-semibold text-zinc-900 dark:text-zinc-50"><Marked text={h.title} words={words} /></span>
                {h.inComment && <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-zinc-100 px-1.5 text-xs leading-5 text-zinc-700 dark:bg-zinc-700 dark:text-zinc-200"><Ico n="message" size={12} />{t('search.inComment')}</span>}
                {h.archived && <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-amber-50 px-1.5 text-xs leading-5 text-amber-900 dark:bg-amber-500/15 dark:text-amber-200"><Ico n="archive" size={12} />{t('search.archived')}</span>}
              </div>
              <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[13px] text-zinc-600 dark:text-zinc-300">
                <BoardIcon icon={b?.icon} name={h.board} tint={b?.iconBg} size={18} />
                <span className="min-w-0 truncate">{manyProjects && h.project ? t('search.whereProject', where) : t('search.where', where)}</span>
              </div>
              {snip && <p className="mt-1 line-clamp-2 text-sm text-zinc-600 dark:text-zinc-300"><Marked text={h.commentBy && h.snippet ? t('search.by', { name: h.commentBy, text: h.snippet }) : snip} words={words} /></p>}
            </li>
          );
        })}
      </ul>
      {more && <button type="button" onClick={() => void run(hits.length)} className="mt-2 min-h-11 w-full rounded-xl text-sm font-medium text-brand-700 hover:bg-black/5 dark:text-brand-300 dark:hover:bg-white/10">{t('search.more')}</button>}
      {desktop && hits.length > 0 && <p aria-hidden="true" className="mt-3 text-xs text-zinc-500 dark:text-zinc-400">{t('search.keys')}</p>}
    </Modal>
  );
}
