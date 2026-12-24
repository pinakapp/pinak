import { ReactNode, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { says } from './History';
import { useSync } from './offline';
import { dayKey, dayLabel, hm } from './TimeTracker';
import { Avatar, Ico, btn, fail } from './ui';
import { LOCALE, t, tx } from './texts';

// Benachrichtigungen: Eintrag ganz oben im Hauptmenü, Zahl der ungelesenen am Menüknopf.
// Eigener Abfrage-Schlüssel ['notifications', …], nie unter ['card'] (setQueriesData({ queryKey: ['card'] }) träfe sonst auch diese Daten).
export type Note = {
  id: string; kind: string; data: Record<string, any>; count: number; at: string; read: boolean; cardId: string | null; commentId: string | null;
  actorId: string | null; name: string | null; color?: number | null; avatar?: string | null; service?: boolean; keyName: string | null;
  title: string | null; gone: boolean; list: string | null; boardId: string | null; board: string | null;
};
type DueCard = { id: string; title: string; due: string; boardId: string; board: string; list: string; overdue: boolean };
export type OpenNote = (boardId: string, cardId: string, commentId?: string | null) => void;

// Zahl der ungelesenen: per SSE des offenen Boards (data: inbox) neu geladen, sonst beim Fokus und jede Minute, solange das Fenster sichtbar ist;
// ?seen=1 sagt dem Server dabei, dass Pinak gerade sichtbar offen ist (dann kein Push)
export const useUnread = (on: boolean) => useQuery<{ unread: number }>({
  queryKey: ['notifications', 'count'], queryFn: () => api(`/notifications/count${document.visibilityState === 'visible' ? '?seen=1' : ''}`), enabled: on, staleTime: 10_000,
  refetchOnWindowFocus: true, refetchInterval: () => (document.visibilityState === 'visible' ? 60_000 : false),
}).data?.unread ?? 0;
export const unreadNow = (qc: ReturnType<typeof useQueryClient>) => (qc.getQueryData<{ unread: number }>(['notifications', 'count'])?.unread ?? 0);
export const readCard = (qc: ReturnType<typeof useQueryClient>, cardId: string) => {
  if (!unreadNow(qc)) return;
  api('/notifications/read', 'POST', { cardId }).then(() => qc.invalidateQueries({ queryKey: ['notifications'] })).catch(() => { /* offline: bleibt ungelesen */ });
};

const small = 'text-xs text-zinc-600 dark:text-zinc-300'; // auch auf der getönten Fläche ungelesener Meldungen ≥ 4,5:1
const Who = ({ children }: { children: ReactNode }) => <b className="font-semibold text-zinc-900 dark:text-zinc-100">{children}</b>;
const CHANGE = new Set(['move', 'done', 'due', 'title', 'deleted', 'restored']);
const BADGE: Record<string, string> = { mention: 'at', comment: 'message', member: 'user', move: 'arrowRight', done: 'checkSquare', due: 'calendar', title: 'pencil', deleted: 'trash', restored: 'undo' };
const dueText = (iso: string) => new Date(iso).toLocaleString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// Satz zur Meldung (die Karte steht darüber); Änderungen mit denselben Texten wie im Verlauf
function sentence(n: Note): ReactNode {
  const who = <Who>{n.name ?? t('common.formerPerson')}</Who>;
  switch (n.kind) {
    case 'mention': return tx('inbox.mentioned', { who });
    case 'comment': return <>{tx('inbox.commented', { who })}{n.count > 1 && <span className={small}> ({t('inbox.moreComments', { n: n.count - 1 })})</span>}</>;
    case 'member': return n.count > 1 ? tx('inbox.assignedMany', { who, n: n.count }) : tx('inbox.assigned', { who }); // mehrere Karten auf einmal
    default: return <>{who} {says({ id: n.id, at: n.at, kind: n.kind, cause: null, data: n.data, userId: n.actorId, name: n.name ?? '', keyName: n.keyName }, true)}</>;
  }
}
// aufeinanderfolgende Änderungen derselben Person an derselben Karte innerhalb von 15 Minuten als eine Zeile (wie im Verlauf)
type Row = { key: string; items: Note[] };
function rowsOf(ns: Note[]): Row[] {
  const out: Row[] = [];
  for (const n of ns) {
    const r = out[out.length - 1], f = r?.items[0];
    if (r && CHANGE.has(n.kind) && CHANGE.has(f.kind) && f.cardId === n.cardId && f.actorId === n.actorId && f.keyName === n.keyName && f.read === n.read
      && new Date(f.at).getTime() - new Date(n.at).getTime() <= 15 * 60_000) r.items.push(n);
    else out.push({ key: n.id, items: [n] });
  }
  return out;
}

function Pic({ n }: { n: Note }) {
  if (n.kind === 'due_digest' || n.kind === 'service_key') return <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300"><Ico n={n.kind === 'service_key' ? 'plug' : 'clock'} size={18} /></span>;
  if (n.kind === 'feed_client') return <span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-100 text-brand-800 dark:bg-brand-500/20 dark:text-brand-200"><Ico n="calendarPlus" size={18} /></span>;
  return (
    <span className="relative h-9 w-9 shrink-0">
      <Avatar name={n.name ?? '?'} id={n.actorId ?? n.id} color={n.color} photo={n.avatar} size={36} service={n.service} />
      <span aria-hidden="true" className="absolute -bottom-1 -right-1 grid h-5 w-5 place-items-center rounded-full bg-white text-zinc-700 shadow-sm ring-2 ring-white dark:bg-zinc-700 dark:text-zinc-100 dark:ring-zinc-900"><Ico n={BADGE[n.kind] ?? 'bell'} size={12} sw={2.4} /></span>
    </span>
  );
}
const Unread = () => <><span aria-hidden="true" className="mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full bg-brand-600 dark:bg-brand-400" /><span className="sr-only">{t('inbox.unreadSr')}</span></>;

function Entry({ r, onOpen, onRead }: { r: Row; onOpen: OpenNote; onRead: (ids: string[]) => void }) {
  const [open, setOpen] = useState(false), n = r.items[0], unread = r.items.some(x => !x.read);
  const tone = `flex w-full gap-3 rounded-xl px-2 py-2.5 text-left ${unread ? 'bg-brand-50 dark:bg-brand-500/10' : ''}`;
  // Schlüssel einer Anbindung läuft bald ab: ohne Karte, Hinweis auf den Reiter „Anbindungen“
  // Kalender-Abo zum ersten Mal von einer App abgerufen: ohne Karte; beim allerersten Abruf als Bestätigung, sonst mit Hinweis auf eine neue Adresse
  if (n.kind === 'feed_client') return (
    <li><button type="button" className={tone} onClick={() => { if (!n.read) onRead([n.id]); }}>
      <Pic n={n} />
      <span className="min-w-0 flex-1 text-sm leading-snug text-zinc-700 dark:text-zinc-200">
        <span className="block font-semibold text-zinc-900 dark:text-zinc-100">{t('inbox.feedTitle', { name: n.data.feed ?? '' })}</span>
        <span className="block">{t(n.data.first ? 'inbox.feedFirst' : 'inbox.feedNew', { app: n.data.app ?? '' })}</span>
        <span className={`mt-1 block ${small}`}>{hm(n.at)}</span>
      </span>
      {unread && <Unread />}
    </button></li>
  );
  if (n.kind === 'service_key') return (
    <li><button type="button" className={tone} onClick={() => { if (!n.read) onRead([n.id]); }}>
      <Pic n={n} />
      <span className="min-w-0 flex-1 text-sm leading-snug text-zinc-700 dark:text-zinc-200">
        <span className="block font-semibold text-zinc-900 dark:text-zinc-100">{t('inbox.serviceKeyTitle', { name: n.data.service ?? '' })}</span>
        <span className="block">{t('inbox.serviceKey', { project: n.data.project ?? '', date: new Date(n.data.expiresAt).toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' }) })}</span>
        <span className={`mt-1 block ${small}`}>{hm(n.at)}</span>
      </span>
      {unread && <Unread />}
    </button></li>
  );
  if (n.kind === 'due_digest') {
    const d = n.data, cards: DueCard[] = d.cards ?? [];
    const n_ = (k: number) => t('common.cards', { n: k });
    const head = [d.today ? t('inbox.dueToday', { cards: n_(d.today) }) : '', d.overdue ? t('inbox.overdue', { cards: n_(d.overdue) }) : ''].filter(Boolean).join(' · ');
    return (
      <li className={tone}>
        <Pic n={n} />
        <div className="min-w-0 flex-1 text-sm leading-snug text-zinc-700 dark:text-zinc-200">
          <button type="button" aria-expanded={open} onClick={() => { setOpen(!open); if (!n.read) onRead([n.id]); }} className="-ml-1 flex min-h-11 w-full items-center gap-1 rounded px-1 text-left font-semibold text-zinc-900 sm:min-h-0 dark:text-zinc-100">
            <span className="min-w-0 flex-1">{head}</span><span className={`transition-transform ${open ? 'rotate-180' : ''}`}><Ico n="chevron" size={16} /></span>
          </button>
          {open && <ul className="mt-1 space-y-1 border-l-2 border-black/10 pl-3 dark:border-white/10">
            {cards.map(c => <li key={c.id}><a href={`/b/${c.boardId}?karte=${c.id}`} onClick={e => { e.preventDefault(); onOpen(c.boardId, c.id); }} className="block rounded py-1 hover:underline">
              <span className="font-medium text-zinc-900 dark:text-zinc-100">{c.title}</span>{c.overdue && <span className="text-red-700 dark:text-red-300">{t('inbox.overdueMark')}</span>}
              <span className={`block ${small}`}>{c.board} · {c.list} · {dueText(c.due)}</span></a></li>)}
          </ul>}
          <span className={`mt-1 block ${small}`}>{t('inbox.digest', { time: hm(n.at) })}</span>
        </div>
        {unread && <Unread />}
      </li>
    );
  }
  const body = (
    <>
      <Pic n={n} />
      <span className="min-w-0 flex-1 text-sm leading-snug text-zinc-700 dark:text-zinc-200">
        <span className="block truncate font-semibold text-zinc-900 dark:text-zinc-100">{n.kind === 'member' && n.count > 1 ? t('inbox.andMore', { title: n.title ?? t('inbox.card'), n: n.count - 1 }) : n.title ?? t('inbox.card')}</span>
        {r.items.length > 1 ? <span className="block"><Who>{n.name ?? t('common.formerPerson')}</Who> {t('history.changes', { n: r.items.length })}</span> : <span className="block">{sentence(n)}</span>}
        {n.data.excerpt && <span className="mt-1 line-clamp-2 block rounded-lg bg-black/5 px-2 py-1 text-zinc-600 [overflow-wrap:anywhere] dark:bg-white/5 dark:text-zinc-300">{n.data.excerpt}</span>}
        {n.keyName && <span className={`block ${small}`}>{t('history.viaKey', { name: n.keyName })}</span>}
        <span className={`mt-1 block truncate ${small}`}>{n.gone ? t('inbox.cardDeleted') : `${n.board} · ${n.list}`} · {hm(n.at)}</span>
      </span>
      {unread && <Unread />}
    </>
  );
  return (
    <li>
      {n.gone || !n.boardId || !n.cardId
        ? <div className={tone}>{body}</div>
        : <a href={`/b/${n.boardId}?karte=${n.cardId}`} onClick={e => { e.preventDefault(); onOpen(n.boardId!, n.cardId!, n.commentId); }} className={`${tone} transition hover:bg-black/5 dark:hover:bg-white/10`}>{body}</a>}
      {r.items.length > 1 && (
        <div className="pl-14 pr-2">
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${small} -mt-1 flex min-h-11 items-center gap-1 sm:min-h-8`}>{open ? t('inbox.less') : t('inbox.showChanges')}<span className={`transition-transform ${open ? 'rotate-180' : ''}`}><Ico n="chevron" size={14} /></span></button>
          {open && <ul className="mb-2 space-y-1 border-l-2 border-black/10 pl-3 text-sm text-zinc-700 dark:border-white/10 dark:text-zinc-200">{r.items.map(x => <li key={x.id}>{sentence(x)}</li>)}</ul>}
        </div>
      )}
    </li>
  );
}

export function Inbox({ onOpen, onBack, onSettings }: { onOpen: OpenNote; onBack: () => void; onSettings: () => void }) {
  const qc = useQueryClient(), online = useSync(s => s.online);
  const [limit, setLimit] = useState(30), [unreadOnly, setUnreadOnly] = useState(true);
  // Hier gelesen (Zusammenfassung aufgeklappt): bleibt unter „Ungelesen“ stehen, bis die Liste zu ist oder der Filter wechselt (sonst verschwand sie beim Aufklappen)
  const [stay, setStay] = useState<Note[]>([]);
  useEffect(() => setStay([]), [unreadOnly]);
  const q = useQuery<{ items: Note[]; more: boolean; unread: number }>({ queryKey: ['notifications', 'list', limit, unreadOnly], queryFn: () => api(`/notifications?limit=${limit}${unreadOnly ? '&unread=1' : ''}`), placeholderData: p => p });
  const inv = () => qc.invalidateQueries({ queryKey: ['notifications'] });
  const read = (body: object) => api('/notifications/read', 'POST', body).then(inv).catch(fail);
  const unread = q.data?.unread ?? 0, fetched = q.data?.items ?? [];
  const items = unreadOnly && stay.length ? [...fetched, ...stay.filter(s => !fetched.some(x => x.id === s.id))].sort((x, y) => y.at.localeCompare(x.at)) : fetched;
  const readHere = (ids: string[]) => { setStay(s => [...s, ...items.filter(x => ids.includes(x.id)).map(x => ({ ...x, read: true }))]); read({ ids }); };
  const groups: { key: string; label: string; rows: Row[] }[] = [];
  for (const r of rowsOf(items)) { const k = dayKey(r.items[0].at), g = groups.find(x => x.key === k); if (g) g.rows.push(r); else groups.push({ key: k, label: dayLabel(r.items[0].at), rows: [r] }); }
  const icoBtn = 'grid h-11 w-11 shrink-0 place-items-center rounded-lg text-zinc-600 transition hover:bg-black/5 sm:h-9 sm:w-9 dark:text-zinc-300 dark:hover:bg-white/10';
  const chip = (on: boolean) => `h-11 rounded-full px-3 text-sm font-medium transition sm:h-9 ${on ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900' : 'text-zinc-700 ring-1 ring-black/15 hover:bg-black/5 dark:text-zinc-200 dark:ring-white/20 dark:hover:bg-white/10'}`;
  return (
    <>
      <div className="flex items-center gap-1">
        <button type="button" aria-label={t('inbox.back')} onClick={onBack} className={`${icoBtn} -ml-2`}><Ico n="chevronLeft" size={20} /></button>
        <h2 tabIndex={-1} data-inbox-head className="flex-1 text-base font-semibold outline-none">{t('common.notifications')}</h2>
        <button type="button" disabled={!unread || !online} onClick={() => read({ all: true })} className="min-h-11 rounded-lg px-2 text-sm font-medium text-brand-700 transition hover:bg-brand-50 disabled:opacity-50 sm:min-h-9 dark:text-brand-300 dark:hover:bg-white/10">{t('inbox.allRead')}</button>
        <button type="button" aria-label={t('inbox.settings')} title={t('inbox.settingsShort')} onClick={onSettings} className={icoBtn}><Ico n="sliders" size={18} /></button>
      </div>
      <div role="group" aria-label={t('inbox.show')} className="-mt-1 flex gap-1">
        <button type="button" aria-pressed={unreadOnly} onClick={() => setUnreadOnly(true)} className={chip(unreadOnly)}>{t('inbox.unread', { n: unread })}</button>
        <button type="button" aria-pressed={!unreadOnly} onClick={() => setUnreadOnly(false)} className={chip(!unreadOnly)}>{t('inbox.all')}</button>
      </div>
      <div className="-mx-2">
        {!q.data && <p className="px-2 text-sm text-zinc-600 dark:text-zinc-300">{q.isError ? (online ? t('inbox.loadError') : t('inbox.onlineOnly')) : t('inbox.loading')}</p>}
        {q.data && !items.length && <p className="px-2 text-sm text-zinc-600 dark:text-zinc-300">{unreadOnly ? t('inbox.noneUnread') : t('inbox.empty')}</p>}
        {groups.map(g => (
          <div key={g.key}>
            <h3 className="px-2 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-zinc-500 first:pt-0 dark:text-zinc-400">{g.label}</h3>
            <ul className="flex flex-col gap-0.5">{g.rows.map(r => <Entry key={r.key} r={r} onOpen={onOpen} onRead={readHere} />)}</ul>
          </div>
        ))}
        {q.data?.more && <button type="button" className={`${btn} mx-2 mt-2 min-h-11 sm:min-h-9`} onClick={() => setLimit(limit + 50)}>{t('inbox.older')}</button>}
        {q.data && <p className={`px-2 pt-3 ${small}`}>{t('inbox.retention')}</p>}
      </div>
    </>
  );
}
