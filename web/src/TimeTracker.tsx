import { useEffect, useState } from 'react';
import { useSync } from './offline';
import { api } from './api';
import { confirmDialog, toast } from './dialogs';
import { Avatar, Ico, btn, fmtDur, h3, useNow } from './ui';
import { DateTimeField } from './DateTimeField';
import { LOCALE, t } from './texts';

// editedBy/editedAt: Vermerk, wenn die Projektleitung den Eintrag einer anderen Person geändert oder für sie nachgetragen hat
export type Entry = { id: string; userId: string; name: string; color?: number | null; avatar?: string | null; startedAt: string; endedAt: string | null; editedBy?: string | null; editedAt?: string | null };
type Run = (p: Promise<any>) => void;
export type EditId = string | 'new' | null;

const STALE_SEC = 12 * 3600; // ein Timer, der so lange läuft, wurde wohl vergessen
// Dauer für die Liste: „1 Std 20 Min“, „10 Min“ (Sekunden nur in der laufenden Anzeige oben)
const fmtHM = (sec: number) => { const m = Math.floor(sec / 60); return m < 1 ? t('time.lessMin') : m < 60 ? t('time.min', { m }) : m % 60 ? t('time.hoursMin', { h: Math.floor(m / 60), m: m % 60 }) : t('time.hours', { h: Math.floor(m / 60) }); };
// Gesamtzeit wie eine Digitaluhr: h:mm groß, Sekunden klein und ohne Doppelpunkt abgesetzt
const hhmm = (sec: number) => { sec = Math.max(0, Math.floor(sec)); return `${Math.floor(sec / 3600)}:${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}`; };
const ss = (sec: number) => String(Math.max(0, Math.floor(sec)) % 60).padStart(2, '0');
export const hm = (iso: string) => new Date(iso).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
export const dayKey = (iso: string) => new Date(iso).toLocaleDateString('sv-SE'); // JJJJ-MM-TT in Ortszeit
export const dayLabel = (iso: string) => {
  const d = new Date(iso), now = new Date(), y = new Date(now.getTime() - 864e5);
  if (d.toDateString() === now.toDateString()) return t('common.today');
  if (d.toDateString() === y.toDateString()) return t('common.yesterday');
  return d.toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
};
const useDur = (entries: Entry[]) => {
  const now = useNow(entries.some(e => !e.endedAt));
  return (e: Entry) => Math.max(0, ((e.endedAt ? Date.parse(e.endedAt) : now) - Date.parse(e.startedAt)) / 1000);
};

// Rechte Spalte: Gesamtzeit, Start/Stopp, Hinweise
// Ohne erfasste Zeit nur ein ruhiger Start-Knopf (keine Uhr); „+ Zeit nachtragen“ steht immer hier, onShow (Desktop) zeigt die Einträge in der linken Spalte
// Ohne Leitung liefert der Server nur die eigenen Einträge: dann „meine Zeit“ statt „gesamt“
export function TimerPanel({ cardId, entries, meId, canEdit, lead = false, run, onFix, onAdd, onShow, elsewhere }: { cardId: string; entries: Entry[]; meId: string; canEdit: boolean; lead?: boolean; run: Run; onFix: (id: string) => void; onAdd: () => void; onShow?: () => void; elsewhere?: { cardId: string; title: string } | null }) {
  const dur = useDur(entries), online = useSync(s => s.online);
  const mine = entries.find(e => e.userId === meId && !e.endedAt);
  const totals = new Map<string, { name: string; color?: number | null; avatar?: string | null; sec: number }>();
  entries.forEach(e => totals.set(e.userId, { name: e.name, color: e.color, avatar: e.avatar, sec: (totals.get(e.userId)?.sec ?? 0) + dur(e) }));
  const all = [...totals.values()].reduce((a, x) => a + x.sec, 0);
  const stale = mine && dur(mine) > STALE_SEC;

  const empty = entries.length === 0;
  const start = <button disabled={!online} className={empty ? `${btn} flex min-h-11 items-center gap-2 font-medium disabled:opacity-50 sm:min-h-9` : 'mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-brand-600 px-4 text-sm font-medium text-white transition hover:bg-brand-700 disabled:opacity-50'} onClick={() => run(api(`/cards/${cardId}/timer/start`, 'POST'))}><svg aria-hidden="true" viewBox="0 0 24 24" width={empty ? 12 : 14} height={empty ? 12 : 14} fill="currentColor"><path d="M6 4l14 8-14 8z" /></svg>{t('time.start')}</button>;
  const link = 'min-h-11 rounded-lg px-1.5 text-sm text-zinc-600 transition hover:bg-black/5 hover:text-zinc-900 disabled:opacity-50 sm:min-h-9 dark:text-zinc-300 dark:hover:bg-white/10 dark:hover:text-zinc-100';
  const add = canEdit && <button disabled={!online} className={link} onClick={onAdd}>{t('time.add')}</button>;

  return (
    <div>
      {empty ? <>
        <p className="mb-2 text-xs text-zinc-600 dark:text-zinc-300">{t('time.empty')}</p>
        <div className="-ml-1.5 flex flex-wrap items-center gap-x-1 gap-y-1">{canEdit && <span className="ml-1.5">{start}</span>}{add}</div>
      </> : <>
      <div className="flex items-baseline gap-2">
        <span className={mine ? 'text-red-700 dark:text-red-400' : ''}>
          <span className="sr-only">{fmtDur(all)}</span>
          <span aria-hidden="true" className="clock text-3xl">{hhmm(all)}</span><span aria-hidden="true" className="clock ml-[.15em] text-lg">{ss(all)}</span>
        </span>
        <span className="text-xs text-zinc-600 dark:text-zinc-300">{lead ? t('time.total') : t('time.mine')}</span>
      </div>
      <p className="mt-0.5 min-h-4 text-xs text-zinc-600 dark:text-zinc-300">
        {mine && <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-600" />{t('time.runningSince', { time: hm(mine.startedAt) })}</span>}
      </p>
      {(canEdit || mine) && (mine // den eigenen laufenden Timer darf man immer stoppen, auch als Betrachter
        ? <button disabled={!online} className="mt-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-red-700 px-4 text-sm font-medium text-white transition hover:bg-red-600 disabled:opacity-50" onClick={() => run(api(`/cards/${cardId}/timer/stop`, 'POST'))}><svg aria-hidden="true" viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2" /></svg>{t('time.stop')}</button>
        : start)}
      {(add || onShow) && <div className="-ml-1.5 mt-1 flex flex-wrap items-center gap-x-1">{onShow && <button className={link} aria-label={t('time.showEntries', { n: entries.length })} onClick={onShow}>{t('time.entries', { n: entries.length })}</button>}{add}</div>}
      </>}
      {canEdit && !online && <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-300">{t('time.offline')}</p>}
      {canEdit && online && !mine && elsewhere && <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-300">{t('time.elsewhere', { title: elsewhere.title })}</p>}
      {stale && (
        <div role="note" className="mt-2 rounded-xl bg-amber-500/15 p-2.5 text-xs text-amber-900 dark:text-amber-200">
          {t('time.stale', { when: new Date(mine.startedAt).toLocaleString(LOCALE, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) })}
          {canEdit && <button className="mt-1.5 block min-h-9 rounded-lg bg-amber-500/25 px-3 font-medium hover:bg-amber-500/35" onClick={() => onFix(mine.id)}>{t('time.fixEnd')}</button>}
        </div>
      )}
      {totals.size > 1 && (
        <div className="mt-3 space-y-1 text-sm">
          {[...totals.entries()].map(([uid, x]) => <span key={uid} className="flex items-center gap-2"><Avatar name={x.name} id={uid} color={x.color} photo={x.avatar} size={20} /><span className="min-w-0 flex-1 truncate">{x.name}</span><b className="tabular-nums">{fmtDur(x.sec)}</b></span>)}
        </div>
      )}
    </div>
  );
}

// Zusammenfassung für den eingeklappten Bereich am Handy: Gesamtzeit, roter Punkt, wenn der eigene Timer läuft
export function TimeSum({ entries, meId }: { entries: Entry[]; meId: string }) {
  const dur = useDur(entries), all = entries.reduce((a, e) => a + dur(e), 0), mine = entries.some(e => e.userId === meId && !e.endedAt);
  return <span className="flex items-center gap-1.5 tabular-nums">{all ? fmtHM(all) : t('common.none')}{mine && <><span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-600" /><span className="sr-only">, {t('time.mineSr')}</span></>}</span>;
}

// Linke Spalte: Einträge nach Tag, bearbeiten, nachtragen, löschen (mit Rückgängig)
// Klappzustand der Einträge (Desktop, linke Spalte), im Browser gemerkt; liegt im Kartendialog, damit „… Einträge anzeigen“ rechts ihn öffnen kann
export function useTimeOpen() {
  const [open, setOpenRaw] = useState(() => { try { return localStorage.getItem('pinak.timeOpen') === '1'; } catch { return false; } });
  const setOpen = (v: boolean) => { setOpenRaw(v); try { localStorage.setItem('pinak.timeOpen', v ? '1' : '0'); } catch { /* privater Modus */ } };
  return [open, setOpen, setOpenRaw] as const;
}

// Einträge nach Tag, bearbeiten, nachtragen (Formular), löschen (mit Rückgängig). Desktop: eigener Bereich links, einklappbar, ohne Einträge unsichtbar;
// embedded (Handy, im Bereich „Zeit“ unter dem Timer): ohne eigene Überschrift, immer offen
export function TimeEntries({ cardId, entries, meId, canEdit, lead, run, editId, setEditId, fix, toggle, embedded = false }: { cardId: string; entries: Entry[]; meId: string; canEdit: boolean; lead: boolean; run: Run; editId: EditId; setEditId: (id: EditId) => void; fix: boolean; toggle?: ReturnType<typeof useTimeOpen>; embedded?: boolean }) {
  const dur = useDur(entries);
  const [stored, setOpen, setOpenRaw] = toggle ?? [true, () => {}, () => {}];
  const open = embedded || stored;
  useEffect(() => { if (editId) setOpenRaw(true); }, [editId]); // beim Bearbeiten/Nachtragen aufklappen
  const online = useSync(s => s.online);
  const myRun = entries.some(e => e.userId === meId && !e.endedAt);
  const multi = new Set(entries.map(e => e.userId)).size > 1;
  const days: { key: string; label: string; items: Entry[] }[] = [];
  entries.forEach(e => { const k = dayKey(e.startedAt); const g = days.find(d => d.key === k); if (g) g.items.push(e); else days.push({ key: k, label: dayLabel(e.startedAt), items: [e] }); });

  const remove = async (e: Entry) => {
    if (!e.endedAt) { if (!(await confirmDialog(t('time.discardConfirm'), { label: t('time.discard') }))) return; run(api(`/time-entries/${e.id}`, 'DELETE')); return; }
    run(api(`/time-entries/${e.id}`, 'DELETE').then(() => toast(t('time.deleted', { from: hm(e.startedAt), to: hm(e.endedAt!) }), {
      label: t('common.undo'), run: () => run(api(`/cards/${cardId}/time-entries`, 'POST', { startedAt: e.startedAt, endedAt: e.endedAt, userId: e.userId })),
    })));
  };

  if (!entries.length && editId !== 'new') return null;
  return (
    <section id="zeiteintraege" className={embedded ? 'mt-4' : ''}>
      {!embedded && <div className={`mb-2 mt-5 flex items-center gap-2`}>
        <h3 className={`${h3} !m-0 min-w-0 flex-1`}>
          <button type="button" aria-expanded={open} aria-controls="zeiteintraege-inhalt" onClick={() => setOpen(!open)} className="-ml-1 flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-left hover:bg-black/5 sm:min-h-9 dark:hover:bg-white/10">
            <span className={`transition-transform ${open ? '' : '-rotate-90'}`}><Ico n="chevron" size={16} /></span>
            {t('time.entriesTitle')} <span className="font-normal normal-case">({entries.length})</span>
            {myRun && <span aria-label={t('time.mineSr')} className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-600" />}
          </button>
        </h3>
      </div>}
      {open && <div id="zeiteintraege-inhalt">
      {editId === 'new' && <EntryForm cardId={cardId} run={run} onDone={() => setEditId(null)} />}
      <div className="space-y-3">
        {days.map(d => (
          <div key={d.key}>
            <div className="mb-1 flex items-baseline justify-between px-1 text-xs font-medium text-zinc-600 dark:text-zinc-300"><span>{d.label}</span><span className="tabular-nums">{fmtHM(d.items.reduce((a, e) => a + dur(e), 0))}</span></div>
            <ul className="space-y-1">
              {d.items.map(e => {
                const mayEdit = canEdit && (e.userId === meId || lead); // fremde Einträge nur die Projektleitung
                if (editId === e.id) return <li key={e.id}><EntryForm cardId={cardId} entry={e} fix={fix} run={run} onDone={() => setEditId(null)} /></li>;
                return (
                  <li key={e.id} className="flex min-h-11 items-center gap-2 rounded-lg bg-black/5 pl-3 text-sm sm:min-h-9 dark:bg-white/5">
                    {multi && <Avatar name={e.name} id={e.userId} color={e.color} photo={e.avatar} size={18} />}
                    <span className="min-w-0 flex-1 truncate">
                      {multi && <span className="mr-1.5 text-xs text-zinc-600 dark:text-zinc-300">{e.name}</span>}
                      <span className="tabular-nums">{hm(e.startedAt)} – {e.endedAt ? <>{hm(e.endedAt)}{dayKey(e.endedAt) !== dayKey(e.startedAt) && <sup className="ml-0.5 text-[10px]">+1</sup>}</> : <b className={e.userId === meId ? 'text-red-700 dark:text-red-400' : 'text-zinc-600 dark:text-zinc-300'}>{t('time.running')}</b>}</span>
                      {e.editedBy && <span className="block truncate text-xs text-zinc-600 dark:text-zinc-300" title={e.editedAt ? t('time.editedAt', { date: new Date(e.editedAt).toLocaleString(LOCALE, { dateStyle: 'short', timeStyle: 'short' }) }) : undefined}>{t('time.editedBy', { name: e.editedBy })}</span>}
                    </span>
                    <span className="shrink-0 tabular-nums text-zinc-700 dark:text-zinc-200">{fmtHM(dur(e))}</span>
                    {mayEdit ? <>
                      <button disabled={!online} aria-label={t('time.editNamed', { time: hm(e.startedAt) })} title={t('common.edit')} className="grid disabled:opacity-40 h-11 w-9 shrink-0 place-items-center rounded-lg text-zinc-600 hover:bg-black/5 hover:text-brand-700 sm:h-9 dark:text-zinc-300 dark:hover:bg-white/10 dark:hover:text-brand-300" onClick={() => setEditId(e.id)}><Ico n="pencil" size={16} /></button>
                      <button disabled={!online} aria-label={t('time.deleteNamed', { time: hm(e.startedAt) })} title={t('common.delete')} className="mr-1 grid disabled:opacity-40 h-11 w-9 shrink-0 place-items-center rounded-lg text-zinc-600 hover:bg-black/5 hover:text-red-700 sm:h-9 dark:text-zinc-300 dark:hover:bg-white/10 dark:hover:text-red-400" onClick={() => remove(e)}><Ico n="trash" size={16} /></button>
                    </> : <span className="w-3" />}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
      </div>}
    </section>
  );
}

// Nachtragen (entry fehlt) oder Korrigieren. Beginn und Ende sind immer gefüllt und laufen über die eigene Auswahl (DateTimeField, ohne Tage nach heute).
// init: vorbelegter Beginn/Ende beim Nachtragen (Stundenzettel der Zeitauswertung), sonst die letzte Stunde
export function EntryForm({ cardId, entry, fix = false, run, onDone, init }: { cardId: string; entry?: Pick<Entry, 'id' | 'startedAt' | 'endedAt'>; fix?: boolean; run: Run; onDone: () => void; init?: { start: string; end: string } }) {
  const nowIso = () => { const d = new Date(); d.setSeconds(0, 0); return d.toISOString(); };
  const running = !!entry && !entry.endedAt;
  const [start, setStart] = useState(() => entry?.startedAt ?? init?.start ?? new Date(Date.parse(nowIso()) - 3600e3).toISOString());
  const [end, setEnd] = useState(() => entry?.endedAt ?? init?.end ?? nowIso());
  const [stop, setStop] = useState(fix); // laufenden Timer beenden
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const withEnd = !running || stop;
  const submit = async () => {
    setErr('');
    if (!start || (withEnd && !end)) return setErr(t('time.needBoth'));
    if (withEnd && !(new Date(end) > new Date(start))) return setErr(t('time.endAfterStart'));
    setBusy(true);
    try {
      if (!entry) await api(`/cards/${cardId}/time-entries`, 'POST', { startedAt: start, endedAt: end });
      else await api(`/time-entries/${entry.id}`, 'PATCH', { startedAt: start, ...(withEnd ? { endedAt: end } : {}) });
      run(Promise.resolve()); onDone();
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };
  const lab = 'flex flex-col gap-1 text-xs text-zinc-600 dark:text-zinc-300';
  return (
    <form className="mb-2 space-y-2 rounded-xl bg-black/5 p-3 dark:bg-white/5" onSubmit={e => { e.preventDefault(); submit(); }} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); onDone(); } }}>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className={lab}><span aria-hidden="true">{t('time.begin')}</span><DateTimeField label={t('time.begin')} value={start} past onChange={v => v && setStart(v)} /></div>
        {running && <label className="flex min-h-11 items-center gap-2 self-end text-sm sm:min-h-9"><input type="checkbox" checked={stop} onChange={e => setStop(e.target.checked)} />{t('time.stopNow')}</label>}
        {withEnd && <div className={lab}><span aria-hidden="true">{t('time.end')}</span><DateTimeField label={t('time.end')} value={end} past onChange={v => v && setEnd(v)} /></div>}
      </div>
      {err && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{err}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="min-h-11 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-60 sm:min-h-9">{entry ? t('common.save') : t('time.enter')}</button>
        <button type="button" className={`${btn} min-h-11 sm:min-h-9`} onClick={onDone}>{t('common.cancel')}</button>
      </div>
    </form>
  );
}
