import { useId, useState } from 'react';
import { create } from 'zustand';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { confirmDialog, toast } from './dialogs';
import { useProjects } from './projects';
import { btn, fail, h3, Ico, inp } from './ui';
import { LOCALE, t, tx, type PlainKey } from './texts';

type Feed = { id: string; name: string; prefix: string; projectId: string | null; projectName: string | null; boardId: string | null; boardName: string | null; allDay: boolean; onlyMine: boolean; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; lastAgent: string | null; createdAt: string; emptyUntil: string | null; status: 'active' | 'expired' | 'revoked' };
type FeedsInfo = { enabled: boolean; locked: boolean; revokedDays: number; feeds: Feed[] };
const muted = 'text-zinc-500 dark:text-zinc-400', mutedOnTint = 'text-zinc-600 dark:text-zinc-300';
const MONTHS: [number, PlainKey][] = [[3, 'feeds.months3'], [6, 'feeds.months6'], [12, 'feeds.year'], [0, 'feeds.unlimited']]; // 0 = ohne Ablaufdatum (an den Server als null)
const day = (iso: string) => new Date(iso).toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' });
const time = (iso: string) => new Date(iso).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
const isToday = (iso: string) => new Date(iso).toDateString() === new Date().toDateString();
const used = (f: Feed) => f.lastUsedAt ? `${isToday(f.lastUsedAt) ? t('feeds.usedToday', { time: time(f.lastUsedAt) }) : t('feeds.usedOn', { date: day(f.lastUsedAt) })}${f.lastAgent ? t('feeds.usedBy', { agent: f.lastAgent }) : ''}` : t('feeds.neverUsed');
const webcal = (url: string) => url.replace(/^https?:/, 'webcal:');
type MenuBoard = { id: string; name: string; projectId: string; projectName?: string };
/** Vorbelegung für „Neues Abo“ („Abonnieren …“ in der Kalenderansicht eines Boards): Board und Name; der Reiter übernimmt sie einmal */
export const useFeedDraft = create<{ boardId: string | null; name: string }>(() => ({ boardId: null, name: '' }));
const scopeOf = (f: Feed) => f.boardId ? (f.boardName ?? t('feeds.boardGone')) : (f.projectName ?? t('feeds.allProjects'));

// Reiter „Kalender-Abo“ in „Mein Konto“: geheime Adresse für Kalender-Apps (Fälligkeiten der Karten, die die Person sieht). Aufbau wie „API-Schlüssel“.
export function CalendarPanel() {
  const qc = useQueryClient(), uid = useId(), projects = useProjects(), q = useQuery({ queryKey: ['calendar-feeds'], queryFn: () => api<FeedsInfo>('/calendar-feeds') });
  const boards = useQuery<MenuBoard[]>({ queryKey: ['boards'], queryFn: () => api('/boards') });
  // Umfang: '' = alle Projekte, 'p:<Id>' = ein Projekt, 'b:<Id>' = ein Board; Vorbelegung aus der Kalenderansicht nur beim Öffnen
  const [draft] = useState(() => { const d = useFeedDraft.getState(); useFeedDraft.setState({ boardId: null, name: '' }); return d; });
  const [name, setName] = useState(draft.name), [scope, setScope] = useState(draft.boardId ? `b:${draft.boardId}` : ''), [onlyMine, setOnlyMine] = useState(true), [months, setMonths] = useState(12), [allDay, setAllDay] = useState(false), [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<{ text: string; url: string } | null>(null), [oldOpen, setOldOpen] = useState(false), [helpOpen, setHelpOpen] = useState(false);
  const mine = (projects.data ?? []).filter(p => p.myRole), myBoards = boards.data ?? [];
  const pid = scope.startsWith('p:') && mine.some(p => `p:${p.id}` === scope) ? scope.slice(2) : '', bid = scope.startsWith('b:') && myBoards.some(b => `b:${b.id}` === scope) ? scope.slice(2) : '';
  const info = q.data, reload = () => qc.invalidateQueries({ queryKey: ['calendar-feeds'] });
  const active = (info?.feeds ?? []).filter(f => f.status === 'active'), old = (info?.feeds ?? []).filter(f => f.status !== 'active');
  const create = async () => {
    if (busy || !name.trim()) return; setBusy(true);
    try {
      const r = await api<{ url: string }>('/calendar-feeds', 'POST', { name: name.trim(), projectId: pid || null, boardId: bid || null, onlyMine, allDay, months: months || null });
      setFresh({ text: t('feeds.created', { name: name.trim() }), url: r.url }); setName(''); reload();
    } catch (e) { fail(e as Error); } finally { setBusy(false); }
  };
  const rotate = async (f: Feed) => {
    if (!(await confirmDialog(t('feeds.rotateConfirm', { name: f.name }), { label: t('feeds.rotateOk'), danger: true }))) return;
    try { const r = await api<{ url: string }>(`/calendar-feeds/${f.id}/rotate`, 'POST'); setFresh({ text: t('feeds.rotated', { name: f.name }), url: r.url }); }
    catch (e) { fail(e as Error); } finally { reload(); }
  };
  const revoke = async (f: Feed) => {
    if (!(await confirmDialog(t('feeds.revokeConfirm', { name: f.name }), { label: t('feeds.revoke'), danger: true }))) return;
    api(`/calendar-feeds/${f.id}`, 'DELETE').then(() => { toast(t('feeds.revokedToast', { name: f.name })); reload(); }).catch(e => { fail(e as Error); reload(); });
  };
  const setEvents = (f: Feed, v: boolean) => api(`/calendar-feeds/${f.id}`, 'PATCH', { allDay: v }).then(() => { toast(t('feeds.eventsSaved', { name: f.name })); reload(); }).catch(e => { fail(e as Error); reload(); });
  const copy = () => navigator.clipboard?.writeText(fresh!.url).then(() => toast(t('feeds.copied')), () => toast(t('feeds.copyFailed')));
  const label = 'mb-1 block text-xs font-medium ' + muted;
  return (
    <>
      <p className={`mt-1 text-sm ${muted}`}>{tx('feeds.intro', { secret: <strong className="font-semibold text-zinc-700 dark:text-zinc-200">{t('feeds.introSecret')}</strong> })}</p>
      {q.isError && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{t('feeds.loadError')}</p>}
      {info && !info.enabled && <p role="status" className="mt-3 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">{t('feeds.disabled')}</p>}
      {info?.enabled && info.locked && <p role="status" className="mt-3 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">{t('feeds.locked')}</p>}

      {info?.enabled && (
        <>
          <h3 className={h3}>{t('feeds.new')}</h3>
          <form className="space-y-3" onSubmit={e => { e.preventDefault(); create(); }}>
            <div><label htmlFor={`${uid}-name`} className={label}>{t('feeds.name')}</label><input id={`${uid}-name`} className={inp} value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder={t('feeds.namePlaceholder')} /></div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><label htmlFor={`${uid}-scope`} className={label}>{t('feeds.scope')}</label><select id={`${uid}-scope`} className={inp} value={bid ? `b:${bid}` : pid ? `p:${pid}` : ''} onChange={e => setScope(e.target.value)}>
                <option value="">{t('feeds.allProjects')}</option>
                {mine.length > 0 && <optgroup label={t('feeds.groupProjects')}>{mine.map(p => <option key={p.id} value={`p:${p.id}`}>{p.name}</option>)}</optgroup>}
                {myBoards.length > 0 && <optgroup label={t('feeds.groupBoards')}>{myBoards.map(b => <option key={b.id} value={`b:${b.id}`}>{mine.length > 1 && b.projectName ? `${b.projectName} › ${b.name}` : b.name}</option>)}</optgroup>}
              </select></div>
              <div><label htmlFor={`${uid}-cards`} className={label}>{t('feeds.cards')}</label><select id={`${uid}-cards`} className={inp} value={onlyMine ? 'mine' : 'all'} onChange={e => setOnlyMine(e.target.value === 'mine')}><option value="mine">{t('feeds.onlyMine')}</option><option value="all">{t('feeds.allDue')}</option></select></div>
              <div><label htmlFor={`${uid}-months`} className={label}>{t('feeds.validFor')}</label><select id={`${uid}-months`} className={inp} value={months} onChange={e => setMonths(Number(e.target.value))}>{MONTHS.map(([m, label]) => <option key={m} value={m}>{t(label)}</option>)}</select></div>
              <div><label htmlFor={`${uid}-events`} className={label}>{t('feeds.events')}</label><select id={`${uid}-events`} className={inp} value={allDay ? 'day' : 'time'} onChange={e => setAllDay(e.target.value === 'day')}><option value="time">{t('feeds.timed')}</option><option value="day">{t('feeds.allDay')}</option></select></div>
            </div>
            <button type="submit" disabled={busy || !name.trim()} className="min-h-11 rounded-xl bg-brand-600 px-4 text-sm font-medium text-white transition hover:bg-brand-700 disabled:opacity-50 sm:min-h-9">{t('feeds.create')}</button>
          </form>
          {fresh && (
            <div role="status" className="mt-4 rounded-xl bg-green-600/10 p-3 text-sm">
              <p className="font-medium">{fresh.text}</p>
              <div className="mt-2 flex flex-wrap gap-2 sm:flex-nowrap">
                <input readOnly aria-label={t('feeds.url')} className={`${inp} basis-full font-mono sm:basis-auto`} value={fresh.url} onFocus={e => e.currentTarget.select()} />
                <button type="button" className={`${btn} min-h-11 shrink-0 sm:min-h-9`} onClick={copy}>{t('feeds.copy')}</button>
                <a href={webcal(fresh.url)} className={`${btn} inline-flex min-h-11 shrink-0 items-center sm:min-h-9`}>{t('feeds.openCal')}</a>
              </div>
              <p className={`mt-2 text-xs ${mutedOnTint}`}>{t('feeds.openHint')}</p>
            </div>
          )}
          <div className="mt-3">
            <button type="button" aria-expanded={helpOpen} aria-controls={`${uid}-help`} onClick={() => setHelpOpen(!helpOpen)} className={`-ml-1 flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-left text-sm hover:bg-black/5 sm:min-h-9 dark:hover:bg-white/10 ${mutedOnTint}`}>
              <span className={`transition-transform ${helpOpen ? '' : '-rotate-90'}`}><Ico n="chevron" size={16} /></span>{t('feeds.help')}
            </button>
            {helpOpen && (
              <ul id={`${uid}-help`} className={`mt-1 list-disc space-y-1 pl-5 text-sm ${muted}`}>
                {(['apple', 'google', 'outlook', 'thunderbird', 'android'] as const).map(k => <li key={k}>{tx(`feeds.helpItems.${k}.text`, { app: <b className="font-medium text-zinc-700 dark:text-zinc-200">{t(`feeds.helpItems.${k}.name`)}</b> })}</li>)}
              </ul>
            )}
          </div>
        </>
      )}

      <h3 className={h3}>{t('feeds.mine')}</h3>
      <ul className="space-y-2">
        {active.map(f => <FeedRow key={f.id} f={f} onRotate={rotate} onRevoke={revoke} onEvents={setEvents} />)}
        {info && active.length === 0 && <li className={`text-sm ${muted}`}>{old.length ? t('feeds.noneValid') : t('feeds.none')}</li>}
        {!info && !q.isError && <li className={`text-sm ${muted}`}>{t('common.loading')}</li>}
      </ul>
      {old.length > 0 && (
        <div className="mt-3">
          <button type="button" aria-expanded={oldOpen} aria-controls={`${uid}-old`} onClick={() => setOldOpen(!oldOpen)} className={`-ml-1 flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-left text-sm hover:bg-black/5 sm:min-h-9 dark:hover:bg-white/10 ${mutedOnTint}`}>
            <span className={`transition-transform ${oldOpen ? '' : '-rotate-90'}`}><Ico n="chevron" size={16} /></span>
            {t('feeds.old', { n: old.length })}
          </button>
          {oldOpen && <ul id={`${uid}-old`} className="mt-2 space-y-2">{old.map(f => <FeedRow key={f.id} f={f} onRotate={rotate} onRevoke={revoke} onEvents={setEvents} />)}</ul>}
        </div>
      )}
    </>
  );
}

function FeedRow({ f, onRotate, onRevoke, onEvents }: { f: Feed; onRotate: (f: Feed) => void; onRevoke: (f: Feed) => void; onEvents: (f: Feed, allDay: boolean) => void }) {
  const state = f.status === 'active' ? (f.expiresAt ? t('feeds.activeUntil', { date: day(f.expiresAt) }) : t('feeds.activeForever'))
    : `${f.status === 'revoked' ? t('feeds.revokedOn', { date: day(f.revokedAt!) }) : t('feeds.expiredOn', { date: day(f.expiresAt!) })}${f.emptyUntil && new Date(f.emptyUntil) > new Date() ? t('feeds.emptyUntil', { date: day(f.emptyUntil) }) : ''}`;
  const act = 'min-h-11 rounded-lg px-3 py-1.5 text-sm transition sm:min-h-9';
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-black/5 p-3 text-sm dark:bg-white/5">
      <div className="min-w-0 flex-1 basis-56">
        <div className="truncate font-medium">{f.name} <span className={`font-mono text-xs font-normal ${mutedOnTint}`}>{f.prefix}…</span></div>
        <div className={`text-xs ${mutedOnTint}`}>{scopeOf(f)} · {f.onlyMine ? t('feeds.onlyMineCards') : t('feeds.allCards')} · {f.allDay ? t('feeds.allDayShort') : t('feeds.timedShort')}</div>
        <div className={`text-xs ${mutedOnTint}`}>{state} · {used(f)}</div>
      </div>
      {f.status === 'active' && <div className="flex shrink-0 flex-wrap gap-1">
        <select aria-label={t('feeds.eventsNamed', { name: f.name })} value={f.allDay ? 'day' : 'time'} onChange={e => onEvents(f, e.target.value === 'day')}
          className="min-h-11 rounded-lg bg-white px-2 text-sm ring-1 ring-(--field-ring) sm:min-h-9 dark:bg-zinc-800"><option value="time">{t('feeds.timed')}</option><option value="day">{t('feeds.allDay')}</option></select>
        <button className={`${act} hover:bg-black/5 dark:hover:bg-white/10`} onClick={() => onRotate(f)} aria-label={t('feeds.rotateNamed', { name: f.name })}>{t('feeds.rotate')}</button>
        <button className={`${act} text-red-700 hover:bg-red-500/10 dark:text-red-400`} onClick={() => onRevoke(f)} aria-label={t('feeds.revokeNamed', { name: f.name })}>{t('feeds.revoke')}</button>
      </div>}
    </li>
  );
}
