import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { confirmDialog, toast } from './dialogs';
import { useSync } from './offline';
import { BoardIcon } from './BoardIcon';
import { CloseBtn, Ico, Label, Modal, btn, tintColors, closeSafely, fail, h3, inp } from './ui';
import { LOCALE, t, tx } from './texts';

// Archiv eines Boards: archivierte Karten neueste zuerst, nach Monat der Archivierung, 50 je Seite.
// Lesen ab Betrachter; Zurückholen und Löschen (→ Papierkorb) ab Bearbeiter; die letzte Massenaktion („Alle Karten archivieren …“) holt nur die Projektleitung zurück.
// Eine geöffnete Karte liegt über dem Archiv: solange ist der Dialog ausgeblendet (hidden), Suche und geladene Seiten bleiben, danach geht der Fokus zurück auf die Zeile.
type Archived = { id: string; title: string; dueDone: boolean; archivedAt: string; archivedById: string | null; archivedBy: string | null; archivedAuto?: boolean; listId: string; list: string; listGone: boolean; labelIds: string[] };
type Batch = { batch: string; n: number; at: string; byId: string | null; by: string | null; list: string };
type Page = { total: number; more: boolean; cards: Archived[]; lists: { id: string; name: string; gone: boolean; n: number }[]; lastBatch: Batch | null };

const muted = 'text-zinc-600 dark:text-zinc-300'; // auf der getönten Zeile (bg-black/5) mindestens zinc-600
const dayOf = (iso: string) => new Date(iso).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' });
const monthOf = (iso: string) => new Date(iso).toLocaleDateString(LOCALE, { month: 'long', year: 'numeric' });

export function ArchiveDialog({ boardId, boardName, icon, iconBg, labels, meId, lead, canEdit, list: first, hidden, onOpen, onClose }: {
  boardId: string; boardName: string; icon: string | null; iconBg: string | null; labels: Label[]; meId: string; lead: boolean; canEdit: boolean; list?: string; hidden: boolean;
  onOpen: (cardId: string) => void; onClose: () => void;
}) {
  const qc = useQueryClient(), online = useSync(s => s.online);
  const [q, setQ] = useState(''), [qd, setQd] = useState(''), [list, setList] = useState(first ?? ''), [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { const h = setTimeout(() => setQd(q.trim()), 250); return () => clearTimeout(h); }, [q]);
  const query = useInfiniteQuery<Page>({
    queryKey: ['archive', boardId, qd, list], initialPageParam: 0, staleTime: 0,
    queryFn: ({ pageParam }) => api(`/boards/${boardId}/archive?${new URLSearchParams({ offset: String(pageParam), ...(qd ? { q: qd } : {}), ...(list ? { list } : {}) })}`),
    getNextPageParam: (last, all) => (last.more ? all.reduce((n, p) => n + p.cards.length, 0) : undefined),
  });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['archive', boardId] }); qc.invalidateQueries({ queryKey: ['board', boardId] }); };
  const act = async (key: string, p: Promise<unknown>) => { setBusy(key); try { await p; } catch (e) { fail(e as Error); } finally { setBusy(null); refresh(); } };
  // Fokus zurück auf die Karte, die zuletzt geöffnet war (nach dem Schließen des Kartendialogs)
  const opened = useRef<string | null>(null), box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!hidden && opened.current) setTimeout(() => box.current?.querySelector<HTMLElement>(`[data-card="${opened.current}"]`)?.focus()); }, [hidden]);
  const open = (id: string) => { opened.current = id; onOpen(id); };

  const restore = (c: Archived) => act(c.id, api<{ list: string; moved: boolean }>(`/cards/${c.id}/unarchive`, 'POST', {}).then(r => {
    toast(t(r.moved ? 'archive.restoredMoved' : 'archive.restored', { title: c.title, list: r.list }), { label: t('trash.openCard'), run: () => { onClose(); onOpen(c.id); } });
  }));
  // Löschen ohne Rückfrage (wie im Kartendialog): die Karte kommt in den Papierkorb, „Rückgängig“ legt sie zurück ins Archiv
  const remove = (c: Archived) => act(c.id, api(`/cards/${c.id}`, 'DELETE').then(() => {
    toast(t('cardDialog.deleted', { title: c.title }), { label: t('common.undo'), run: () => { api(`/cards/${c.id}/restore`, 'POST').then(refresh).catch(fail); } });
  }));
  const restoreAll = async (b: Batch) => {
    if (!(await confirmDialog(t('archive.restoreAllConfirm', { n: b.n, list: b.list }), { label: t('archive.restore'), danger: false }))) return;
    act('batch', api<{ n: number }>(`/boards/${boardId}/unarchive`, 'POST', { batch: b.batch }).then(r => toast(t('archive.restoreAllDone', { n: r.n }))));
  };

  if (hidden) return null;
  const pages = query.data?.pages ?? [], head = pages[0], cards = pages.flatMap(p => p.cards);
  const who = (id: string | null, name: string | null) => (id === meId ? t('archive.byMe') : name ?? t('common.formerPerson'));
  const months: { m: string; cs: Archived[] }[] = [];
  for (const c of cards) { const m = monthOf(c.archivedAt); if (months.at(-1)?.m === m) months.at(-1)!.cs.push(c); else months.push({ m, cs: [c] }); }
  const lb = lead ? head?.lastBatch : null;
  return (
    <Modal onClose={onClose} label={t('archive.title')} wide>
      <div ref={box}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3"><BoardIcon icon={icon} name={boardName} tint={iconBg} size={36} /><h2 className="truncate text-xl font-semibold">{t('archive.title')}</h2></div>
        <CloseBtn onClick={() => closeSafely(onClose)} />
      </div>
      <p className={`mt-3 text-sm ${muted}`}>{t('archive.intro')}</p>
      {!online && <p className={`mt-2 text-sm ${muted}`}>{t('archive.offline')}</p>}
      {lb && (
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-brand-500/10 p-3 text-sm ring-1 ring-brand-500/40">
          <span className="min-w-0 flex-1 basis-56">{tx('archive.lastBatch', { head: <b className="font-semibold">{t('archive.lastBatchHead')}</b>, n: lb.n, list: lb.list, who: who(lb.byId, lb.by), date: dayOf(lb.at) })}</span>
          <button type="button" disabled={!online || !!busy} onClick={() => restoreAll(lb)} className="flex min-h-11 items-center gap-1.5 rounded-lg bg-white px-3 font-medium text-zinc-900 ring-1 ring-(--field-ring) transition hover:bg-zinc-50 disabled:opacity-40 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 sm:min-h-9">
            <Ico n="archiveRestore" size={16} />{t('archive.restoreAll')}
          </button>
        </div>
      )}
      <div className="mt-4 flex flex-col gap-2 sm:flex-row">
        <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={t('archive.search')} aria-label={t('archive.search')} className={inp} />
        {(head?.lists.length ?? 0) > 1 || list ? (
          <select value={list} onChange={e => setList(e.target.value)} aria-label={t('archive.list')} className={`${inp} sm:max-w-60`}>
            <option value="">{t('archive.allLists')}</option>
            {head?.lists.map(l => <option key={l.id} value={l.id}>{l.gone ? t('archive.listGone', { name: l.name }) : l.name}</option>)}
          </select>
        ) : null}
      </div>
      {query.isPending ? <p className={`mt-4 text-sm ${muted}`}>{t('common.loading')}</p>
        : query.isError ? <p className={`mt-4 text-sm ${muted}`}>{online ? (query.error as Error).message : t('archive.onlineOnly')}</p>
        : <>
          <p className={`mt-4 text-sm ${muted}`} aria-live="polite">{t('common.cards', { n: head?.total ?? 0 })}</p>
          {cards.length === 0 && <p className={`mt-4 text-sm ${muted}`}>{qd || list ? t('archive.noMatch') : lead ? t('archive.emptyLead') : t('archive.empty')}</p>}
          {months.map(({ m, cs }) => (
            <section key={m}>
              <h3 className={h3}>{m}</h3>
              <ul className="space-y-2">
                {cs.map(c => {
                  const ls = c.labelIds.map(id => labels.find(l => l.id === id)).filter((l): l is Label => !!l && !!l.name);
                  return (
                    <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-black/5 p-3 text-sm dark:bg-white/5">
                      <div className="min-w-0 flex-1 basis-full sm:basis-56">
                        <div className="flex items-start gap-1.5">
                          {c.dueDone && <span className="mt-0.5 shrink-0 text-emerald-700 dark:text-emerald-400"><Ico n="check" size={15} /></span>}
                          <button type="button" data-card={c.id} onClick={() => open(c.id)} className="break-words text-left font-medium hover:underline">
                            {c.dueDone && <span className="sr-only">{t('archive.doneSr')} </span>}{c.title}
                          </button>
                        </div>
                        <div className={`mt-0.5 text-xs leading-relaxed ${muted}`}>
                          {ls.map(l => { const cc = tintColors(l.color); return <span key={l.id} className="mr-1 inline-block rounded px-1.5 py-px text-[11px] font-medium" style={{ background: cc.bg, color: cc.fg }}>{l.name}</span>; })}
                          {t(c.listGone ? 'archive.fromGone' : 'archive.from', { list: c.list })} · {c.archivedAuto ? t('archive.archivedAuto', { date: dayOf(c.archivedAt) }) : c.archivedById ? t('archive.archivedBy', { who: who(c.archivedById, c.archivedBy), date: dayOf(c.archivedAt) }) : t('archive.archivedAt', { date: dayOf(c.archivedAt) })}
                        </div>
                      </div>
                      {canEdit && <>
                        <button type="button" aria-label={t('archive.restoreNamed', { title: c.title })} disabled={!online || !!busy} onClick={() => restore(c)} className="flex min-h-11 items-center gap-1.5 rounded-lg bg-white px-3 font-medium ring-1 ring-(--field-ring) transition hover:bg-zinc-50 disabled:opacity-40 dark:bg-zinc-800 dark:hover:bg-zinc-700 sm:min-h-9">
                          <Ico n="archiveRestore" size={16} />{t('archive.restore')}
                        </button>
                        <button type="button" aria-label={t('archive.deleteNamed', { title: c.title })} disabled={!online || !!busy} onClick={() => remove(c)} className="min-h-11 rounded-lg px-3 text-red-700 transition hover:bg-red-500/10 disabled:opacity-40 dark:text-red-400 sm:min-h-9">
                          {t('archive.delete')}
                        </button>
                      </>}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {query.hasNextPage && <div className="mt-4 text-center"><button type="button" disabled={query.isFetchingNextPage} onClick={() => query.fetchNextPage()} className={`${btn} min-h-11 sm:min-h-9`}>{query.isFetchingNextPage ? t('common.loading') : t('archive.more')}</button></div>}
        </>}
      </div>
    </Modal>
  );
}
