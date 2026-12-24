import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { confirmDialog, toast } from './dialogs';
import { useSync } from './offline';
import { Ico, Label, tintColors, fail, fmtDur, inp } from './ui';
import { LOCALE, t } from './texts';

// Papierkorb eines Boards (Reiter in „Board verwalten“ bzw. „Ansicht anpassen“): wiederherstellen ab Bearbeiter, endgültig löschen und leeren nur die Projektleitung
type Trashed = { id: string; title: string; deletedAt: string; deletedById: string | null; deletedBy: string | null; list: string; listGone: boolean; fromArchive?: boolean; labelIds: string[]; atts: number; chkTotal: number; chkDone: number; timeSec?: number; purgeAt: string };
type Trash = { days: number; total: number; firstList: string | null; cards: Trashed[] };

const muted = 'text-zinc-600 dark:text-zinc-300'; // auf der getönten Zeile (bg-black/5) mindestens zinc-600
const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
function ago(iso: string) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return t('trash.justNow');
  if (s < 3600) return t('trash.minutesAgo', { n: Math.floor(s / 60) });
  if (s < 86400) return t('trash.hoursAgo', { n: Math.floor(s / 3600) });
  const d = Math.round((day(new Date()) - day(new Date(iso))) / 864e5);
  return d <= 1 ? t('trash.yesterday') : t('trash.daysAgo', { n: d });
}
function until(iso: string) {
  const d = Math.round((day(new Date(iso)) - day(new Date())) / 864e5);
  return d <= 0 ? t('trash.today') : d === 1 ? t('trash.tomorrow') : d === 2 ? t('trash.dayAfter') : t('trash.onDate', { date: new Date(iso).toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' }) });
}

export function TrashPanel({ boardId, lead, meId, labels, onOpen }: { boardId: string; lead: boolean; meId?: string; labels: Label[]; onOpen: (cardId: string) => void }) {
  const qc = useQueryClient(), online = useSync(s => s.online), [q, setQ] = useState(''), [busy, setBusy] = useState<string | null>(null);
  const tq = useQuery<Trash>({ queryKey: ['trash', boardId], queryFn: () => api(`/boards/${boardId}/trash`), staleTime: 0 });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['trash', boardId] }); qc.invalidateQueries({ queryKey: ['board', boardId] }); };
  const act = async (id: string, p: Promise<unknown>) => { setBusy(id); try { await p; } catch (e) { fail(e as Error); } finally { setBusy(null); refresh(); } };
  const restore = (c: Trashed) => act(c.id, api<{ listId: string; list: string; archived?: boolean }>(`/cards/${c.id}/restore`, 'POST').then(r => {
    // aus dem Archiv gelöscht: zurück ins Archiv, nicht ins Board
    toast(r.archived ? t('archive.trashRestored', { title: c.title }) : t('trash.restored', { title: c.title, list: r.list }), { label: t('trash.openCard'), run: () => onOpen(c.id) });
  }));
  const purge = async (c: Trashed) => { if (await confirmDialog(t('trash.purgeConfirm', { title: c.title }), { label: t('trash.purge'), danger: true })) act(c.id, api(`/trash/${c.id}`, 'DELETE')); };
  const empty = async () => {
    const n = tq.data?.total ?? 0;
    if (await confirmDialog(t('trash.emptyConfirm', { n }), { label: t('trash.emptyOk'), danger: true })) act('all', api(`/boards/${boardId}/trash`, 'DELETE'));
  };
  if (tq.isPending) return <p className={`mt-4 text-sm ${muted}`}>{t('common.loading')}</p>;
  if (tq.isError) return <p className={`mt-4 text-sm ${muted}`}>{online ? (tq.error as Error).message : t('trash.onlineOnly')}</p>;
  const { days, total, firstList, cards } = tq.data, words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = words.length ? cards.filter(c => words.every(w => c.title.toLowerCase().includes(w))) : cards;
  return (
    <div className="mt-3">
      <p className={`text-sm ${muted}`}>{t('trash.intro', { n: days })}</p>
      {!online && <p className={`mt-2 text-sm ${muted}`}>{t('trash.offline')}</p>}
      {total === 0 ? <p className={`mt-6 text-sm ${muted}`}>{t('trash.isEmpty')}</p> : <>
        {total >= 10 && <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={t('trash.search')} aria-label={t('trash.search')} className={`${inp} mt-4`} />}
        <div className="mt-4 flex items-center justify-between gap-3 text-sm">
          <span className={muted} aria-live="polite">{words.length ? t('trash.shown', { shown: shown.length, total }) : t('common.cards', { n: total })}</span>
          {lead && <button type="button" disabled={!online || !!busy} onClick={empty} className="min-h-11 rounded-lg px-3 text-red-700 transition hover:bg-red-500/10 disabled:opacity-40 dark:text-red-400 sm:min-h-9">{t('trash.empty')}</button>}
        </div>
        <ul className="mt-2 space-y-2">
          {shown.map(c => {
            const ls = c.labelIds.map(id => labels.find(l => l.id === id)).filter((l): l is Label => !!l && !!l.name);
            const extra = [c.atts && t('trash.files', { n: c.atts }), c.chkTotal && t('trash.checklist', { done: c.chkDone, total: c.chkTotal }), c.timeSec && t('trash.tracked', { time: fmtDur(c.timeSec) })].filter(Boolean).join(' · ');
            const who = !c.deletedById ? t('trash.unknown') : c.deletedById === meId ? t('trash.byMe') : c.deletedBy ?? t('trash.unknown');
            return (
              <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-black/5 p-3 text-sm dark:bg-white/5">
                <div className="min-w-0 flex-1 basis-full sm:basis-56">
                  <div className="break-words font-medium">{c.title}</div>
                  <div className={`mt-0.5 text-xs leading-relaxed ${muted}`}>
                    {ls.map(l => { const cc = tintColors(l.color); return <span key={l.id} className="mr-1 inline-block rounded px-1.5 py-px text-[11px] font-medium" style={{ background: cc.bg, color: cc.fg }}>{l.name}</span>; })}
                    {t('trash.from', { list: c.list })}{c.listGone && t('trash.listGone')}{c.fromArchive && ` · ${t('archive.trashFrom')}`} · {t('trash.deletedBy', { who, when: ago(c.deletedAt) })}{extra && ` · ${extra}`}
                  </div>
                  <div className={`mt-0.5 text-xs ${c.listGone && !c.fromArchive ? 'text-amber-800 dark:text-amber-300' : muted}`}>
                    {c.listGone && !c.fromArchive && (firstList ? t('trash.goesTo', { list: firstList }) : t('trash.noList'))}{t('trash.purgeAt', { when: until(c.purgeAt) })}
                  </div>
                </div>
                <button type="button" aria-label={t('trash.restoreNamed', { title: c.title })} disabled={!online || !!busy} onClick={() => restore(c)} className="flex min-h-11 items-center gap-1.5 rounded-lg bg-white px-3 font-medium ring-1 ring-(--field-ring) transition hover:bg-zinc-50 disabled:opacity-40 dark:bg-zinc-800 dark:hover:bg-zinc-700 sm:min-h-9">
                  <Ico n="reset" size={16} />{t('trash.restore')}
                </button>
                {lead && <button type="button" aria-label={t('trash.purgeNamed', { title: c.title })} disabled={!online || !!busy} onClick={() => purge(c)} className="min-h-11 rounded-lg px-3 text-red-700 transition hover:bg-red-500/10 disabled:opacity-40 dark:text-red-400 sm:min-h-9">
                  {t('trash.purge')}
                </button>}
              </li>
            );
          })}
        </ul>
        {total > cards.length && <p className={`mt-2 text-xs ${muted}`}>{t('trash.limited', { n: cards.length })}</p>}
      </>}
    </div>
  );
}
