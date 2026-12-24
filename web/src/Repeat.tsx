import { ReactNode, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { confirmDialog, toast } from './dialogs';
import { useSync } from './offline';
import { DateTimeField } from './DateTimeField';
import { CardSubHead, Ico, Modal, btn, closeSafely, fail, h3, inp, primary } from './ui';
import { LOCALE, t } from './texts';
import { type Rule, local, upcoming, ymd } from './recur';

// Wiederkehrende Karten (Server routes/repeats.ts): Abschnitt „Wiederholen“ im Kartendialog und Dialog zum Einrichten.
// Mit Regel ein Band unter „in Liste …“ statt eines Abschnitts. „Ändern …“ im Band öffnet den Dialog mit den Werten der Regel
// (nach einem Import heißt der Knopf „Fortsetzen …“); schon angelegte Karten bleiben, die Zählung der Runden läuft weiter, außer mit „Zählung neu beginnen“.
// Termine rechnet recur.ts in der Zeitzone des Servers (GET liefert sie mit), die Vorschau zeigt dieselben Termine wie der Lauf. Nur online.
export type Repeat = { rule: Rule; startsAt: string; listId: string | null; dueDays: number | null; dueTime: string | null; whenOpen: 'skip' | 'create'; endsAt: string | null;
  maxRuns: number | null; runs: number; nextAt: string | null; paused: boolean; upcoming: string[] };
type Got = { repeat: Repeat | null; timezone: string };
type List = { id: string; name: string; done?: boolean };
const muted = 'text-sm text-zinc-500 dark:text-zinc-400', label = 'mb-1 block text-sm font-medium';
const weekday = (i: number, long = true) => t(long ? 'date.weekdaysLong' : 'date.weekdays').split(',')[i - 1];
// year = false: Jahr nur, wenn es nicht das laufende ist (Band im Kartendialog)
const yearOf = (d: Date, tz: string) => d.toLocaleString('en', { timeZone: tz, year: 'numeric' });
export const when = (iso: string | Date, tz: string, year = true) => { const d = new Date(iso);
  return d.toLocaleString(LOCALE, { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', ...(year || yearOf(d, tz) !== yearOf(new Date(), tz) ? { year: 'numeric' } : {}), hour: '2-digit', minute: '2-digit' }); };

// Regel als Satz („Alle 2 Wochen am Dienstag, 08:00“)
export function describe(r: Rule, startsAt: string, tz: string) {
  const n = 'every' in r ? r.every : 1, l = local(new Date(startsAt), tz);
  const time = `${String(l.hh).padStart(2, '0')}:${String(l.mm).padStart(2, '0')}`;
  const rule = r.freq === 'day' ? t('repeat.daily', { n }) : r.freq === 'workday' ? t('repeat.workday')
    : r.freq === 'week' ? t('repeat.weekly', { n, days: new Intl.ListFormat(LOCALE).format(r.days.map(d => weekday(d))) })
    : r.freq === 'month' ? ('day' in r ? (r.day === -1 ? t('repeat.monthlyLast', { n }) : t('repeat.monthlyDay', { n, day: r.day }))
      : t('repeat.monthlyNth', { n, nth: r.nth === -1 ? t('repeat.last') : t('repeat.nth').split(',')[r.nth - 1], weekday: weekday(r.weekday) }))
    : t('repeat.yearly', { date: new Date(Date.UTC(2000, r.month - 1, r.day)).toLocaleDateString(LOCALE, { timeZone: 'UTC', day: 'numeric', month: 'long' }) });
  return t('repeat.at', { rule, time });
}

export const useRepeat = (cardId: string) => { const online = useSync(s => s.online); return useQuery<Got>({ queryKey: ['repeat', cardId], queryFn: () => api(`/cards/${cardId}/repeat`), enabled: online }); };

// Band unter „in Liste …“, nur mit Regel (für alle: Regel, nächste Karte; Bearbeiter: ändern bzw. nach einem Import fortsetzen, beenden); ohne Regel steht „Wiederholen …“ unten im Kartendialog
export function RepeatBand({ cardId, boardId, mayEdit, archived, onEdit }: { cardId: string; boardId: string; mayEdit: boolean; archived: boolean; onEdit: () => void }) {
  const qc = useQueryClient(), online = useSync(s => s.online), q = useRepeat(cardId), r = q.data?.repeat, tz = q.data?.timezone ?? 'UTC';
  if (!r) return null;
  const end = async () => {
    if (!(await confirmDialog(t('repeat.endConfirm'), { label: t('repeat.end') }))) return;
    api(`/cards/${cardId}/repeat`, 'DELETE').then(() => { toast(t('repeat.ended')); qc.invalidateQueries({ queryKey: ['repeat', cardId] }); qc.invalidateQueries({ queryKey: ['board', boardId] }); }).catch(fail);
  };
  const off = online ? undefined : t('common.onlineOnly');
  return (
    <div role="group" aria-label={t('repeat.band')} className="mb-1 mt-1 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-black/5 px-3 py-2 text-sm text-zinc-600 dark:bg-white/5 dark:text-zinc-300">
      <Ico n="repeat" size={18} />
      <p className="min-w-0 flex-1 basis-48"><span className="block font-medium text-zinc-900 dark:text-zinc-100">{describe(r.rule, r.startsAt, tz)}</span>
        <span className="block">{r.paused ? t('repeat.paused') : archived ? t('repeat.idle') : r.nextAt ? t('repeat.next', { date: when(r.nextAt, tz, false) }) : t('repeat.over')}</span></p>
      {mayEdit && <span className="flex gap-2">
        {!archived && <button type="button" disabled={!online} title={off} onClick={onEdit} {...(r.paused ? {} : { 'aria-label': t('repeat.editLabel') })}
          className="min-h-11 rounded-lg bg-white px-3 font-medium text-zinc-900 ring-1 ring-(--field-ring) transition hover:bg-zinc-50 disabled:opacity-40 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 sm:min-h-9">{r.paused ? t('repeat.resume') : t('repeat.edit')}</button>}
        <button type="button" disabled={!online} title={off} aria-label={t('repeat.end')} onClick={() => void end()}
          className="min-h-11 rounded-lg px-3 text-red-700 transition hover:bg-red-500/10 disabled:opacity-40 dark:text-red-400 sm:min-h-9">{t('repeat.endShort')}</button>
      </span>}
    </div>
  );
}

function Field({ id, text, children, className = '' }: { id: string; text: string; children: ReactNode; className?: string }) {
  return <div className={className}><label htmlFor={id} className={label}>{text}</label>{children}</div>;
}
function Radio({ name, value, on, set, children }: { name: string; value: string; on: string; set: (v: string) => void; children: ReactNode }) {
  return <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-9"><input type="radio" name={name} value={value} checked={on === value} onChange={() => set(value)} />{children}</label>;
}

// Morgen 8:00 als Vorschlag für die erste Karte
const tomorrow8 = () => { const d = new Date(); d.setDate(d.getDate() + 1); d.setHours(8, 0, 0, 0); return d.toISOString(); };

export function RepeatDialog({ cardId, cardTitle, boardId, lists, cardList, onClose }: { cardId: string; cardTitle: string; boardId: string; lists: List[]; cardList: string; onClose: () => void }) {
  const qc = useQueryClient(), uid = useId(), online = useSync(s => s.online), q = useRepeat(cardId);
  const cur = q.data?.repeat ?? null, tz = q.data?.timezone ?? 'UTC', r0 = cur?.rule;
  const normal = lists.filter(l => !l.done);
  const [start, setStart] = useState(cur?.startsAt ?? tomorrow8());
  const s = ymd(local(new Date(start), tz).day);
  const [freq, setFreq] = useState<Rule['freq']>(r0?.freq ?? 'week');
  const [every, setEvery] = useState(r0 && 'every' in r0 ? r0.every : 1);
  const [days, setDays] = useState<number[]>(r0?.freq === 'week' ? r0.days : [s.wd]);
  const [monthBy, setMonthBy] = useState(r0?.freq === 'month' && 'nth' in r0 ? 'weekday' : 'day');
  const [mday, setMday] = useState(r0?.freq === 'month' && 'day' in r0 ? r0.day : Math.min(s.d, 31));
  const [nth, setNth] = useState(r0?.freq === 'month' && 'nth' in r0 ? r0.nth : Math.min(Math.ceil(s.d / 7), 4));
  const [wday, setWday] = useState(r0?.freq === 'month' && 'nth' in r0 ? r0.weekday : s.wd);
  const [list, setList] = useState(cur?.listId && normal.some(l => l.id === cur.listId) ? cur.listId : normal.some(l => l.id === cardList) ? cardList : normal[0]?.id ?? '');
  const [dueDays, setDueDays] = useState<number | null>(cur?.dueDays ?? null), [dueTime, setDueTime] = useState(cur?.dueTime ?? '17:00');
  const [whenOpen, setWhenOpen] = useState(cur?.whenOpen ?? 'skip');
  const [ending, setEnding] = useState(cur?.endsAt ? 'date' : cur?.maxRuns ? 'runs' : 'never');
  const [endsAt, setEndsAt] = useState(cur?.endsAt ?? null as string | null), [maxRuns, setMaxRuns] = useState(cur?.maxRuns ?? 10);
  const [busy, setBusy] = useState(false), [restart, setRestart] = useState(false);
  const num = (v: string, max: number) => Math.max(1, Math.min(max, Math.floor(Number(v)) || 1));
  const rule: Rule = freq === 'day' ? { freq, every } : freq === 'workday' ? { freq } : freq === 'week' ? { freq, every, days: [...days].sort() }
    : freq === 'month' ? (monthBy === 'day' ? { freq, every, day: mday } : { freq, every, nth, weekday: wday }) : { freq: 'year', month: s.m, day: s.d };
  const until = ending === 'date' && endsAt ? new Date(endsAt) : null;
  // Ändern: angelegte Runden zählen weiter (außer „Zählung neu beginnen“); sind es schon so viele wie das Ende verlangt, endet die Regel beim Speichern
  const made = cur && !restart ? cur.runs : 0, left = ending === 'runs' ? Math.max(0, maxRuns - made) : 5, endsNow = ending === 'runs' && left === 0;
  const preview = freq === 'week' && !days.length ? [] : upcoming(rule, new Date(start), tz, new Date(Math.max(Date.now() + 1, new Date(start).getTime())), 5, until).slice(0, Math.min(5, left));
  const save = async () => {
    setBusy(true);
    try {
      await api(`/cards/${cardId}/repeat`, 'PUT', { rule, startsAt: new Date(start).toISOString(), listId: list, dueDays, dueTime: dueDays === null ? null : dueTime, whenOpen,
        endsAt: ending === 'date' ? endsAt : null, maxRuns: ending === 'runs' ? maxRuns : null, restart: !!cur && ending === 'runs' && restart });
      qc.invalidateQueries({ queryKey: ['repeat', cardId] }); qc.invalidateQueries({ queryKey: ['board', boardId] }); toast(t('repeat.saved')); onClose();
    } catch (e) { fail(e as Error); setBusy(false); }
  };
  const title = !cur ? t('repeat.titleNew') : cur.paused ? t('repeat.titleResume') : t('repeat.titleEdit');
  const times = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
  const unit = freq === 'day' ? 'repeat.everyDay' : freq === 'week' ? 'repeat.everyWeek' : 'repeat.everyMonth';
  return (
    <Modal onClose={busy ? () => {} : onClose} keep={!!busy} label={title}>
      <CardSubHead icon="repeat" title={title} card={cardTitle} close={busy ? undefined : () => closeSafely(onClose)} />
      {!q.data ? <p className={`mt-4 ${muted}`}>{online ? t('common.loading') : t('repeat.onlineOnly')}</p> : <>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field id={`${uid}-freq`} text={t('repeat.freq')}>
          <select id={`${uid}-freq`} className={inp} value={freq} onChange={e => setFreq(e.target.value as Rule['freq'])}>
            <option value="day">{t('repeat.freqDay')}</option><option value="workday">{t('repeat.freqWorkday')}</option><option value="week">{t('repeat.freqWeek')}</option>
            <option value="month">{t('repeat.freqMonth')}</option><option value="year">{t('repeat.freqYear')}</option>
          </select></Field>
        {(freq === 'day' || freq === 'week' || freq === 'month') && <Field id={`${uid}-every`} text={t(unit)}>
          <input id={`${uid}-every`} type="number" inputMode="numeric" className={inp} min={1} max={freq === 'day' ? 365 : freq === 'week' ? 52 : 12} value={every} onChange={e => setEvery(num(e.target.value, freq === 'day' ? 365 : freq === 'week' ? 52 : 12))} /></Field>}
      </div>
      {freq === 'week' && <div className="mt-3" role="group" aria-labelledby={`${uid}-days`}>
        <p id={`${uid}-days`} className={label}>{t('repeat.days')}</p>
        <div className="flex flex-wrap gap-1.5">{[1, 2, 3, 4, 5, 6, 7].map(d => <button key={d} type="button" aria-pressed={days.includes(d)} aria-label={weekday(d)}
          onClick={() => setDays(days.includes(d) ? days.filter(x => x !== d) : [...days, d])}
          className={`h-11 w-11 rounded-lg text-sm font-medium transition sm:h-9 sm:w-10 ${days.includes(d) ? 'bg-brand-600 text-white hover:bg-brand-700' : 'bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/20'}`}>{weekday(d, false)}</button>)}</div>
        {!days.length && <p className="mt-1 text-sm text-amber-800 dark:text-amber-200">{t('repeat.daysNone')}</p>}
      </div>}
      {freq === 'month' && <fieldset className="mt-3"><legend className={label}>{t('repeat.monthBy')}</legend>
        <div className="flex flex-wrap items-center gap-x-3"><Radio name={`${uid}-mby`} value="day" on={monthBy} set={setMonthBy}>{t('repeat.byDay')}</Radio>
          <select aria-label={t('repeat.dayOfMonth')} className={`${inp} !w-auto`} disabled={monthBy !== 'day'} value={mday} onChange={e => setMday(Number(e.target.value))}>
            {Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{t('repeat.dayNum', { n: i + 1 })}</option>)}<option value={-1}>{t('repeat.lastDay')}</option></select></div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1"><Radio name={`${uid}-mby`} value="weekday" on={monthBy} set={setMonthBy}>{t('repeat.byWeekday')}</Radio>
          <select aria-label={t('repeat.which')} className={`${inp} !w-auto`} disabled={monthBy !== 'weekday'} value={nth} onChange={e => setNth(Number(e.target.value))}>
            {t('repeat.nth').split(',').map((x, i) => <option key={i} value={i + 1}>{x}</option>)}<option value={-1}>{t('repeat.last')}</option></select>
          <select aria-label={t('repeat.weekday')} className={`${inp} !w-auto`} disabled={monthBy !== 'weekday'} value={wday} onChange={e => setWday(Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6, 7].map(d => <option key={d} value={d}>{weekday(d)}</option>)}</select></div>
      </fieldset>}
      {freq === 'year' && <p className={`mt-2 ${muted}`}>{t('repeat.yearHint')}</p>}
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div><p className={label} id={`${uid}-start`}>{t('repeat.start')}</p><DateTimeField label={t('repeat.start')} value={start} onChange={v => v && setStart(v)} />
          <p className={`mt-1 ${muted}`}>{t('repeat.startHint', { tz })}</p></div>
        <Field id={`${uid}-list`} text={t('repeat.list')}>
          <select id={`${uid}-list`} className={inp} value={list} onChange={e => setList(e.target.value)}>{normal.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
        <Field id={`${uid}-due`} text={t('repeat.due')}>
          <select id={`${uid}-due`} className={inp} value={dueDays ?? ''} onChange={e => setDueDays(e.target.value === '' ? null : Number(e.target.value))}>
            <option value="">{t('repeat.dueNone')}</option><option value={0}>{t('repeat.dueSame')}</option>
            {[1, 2, 3, 4, 5, 6, 7, 14].map(n => <option key={n} value={n}>{t('repeat.dueDays', { n })}</option>)}</select></Field>
        {dueDays !== null && <Field id={`${uid}-dt`} text={t('repeat.dueTime')}>
          <select id={`${uid}-dt`} className={inp} value={dueTime} onChange={e => setDueTime(e.target.value)}>{times.map(x => <option key={x} value={x}>{x}</option>)}</select></Field>}
      </div>
      <fieldset className="mt-3"><legend className={label}>{t('repeat.whenOpen')}</legend>
        <Radio name={`${uid}-open`} value="skip" on={whenOpen} set={v => setWhenOpen(v as 'skip')}>{t('repeat.skip')}</Radio>
        <Radio name={`${uid}-open`} value="create" on={whenOpen} set={v => setWhenOpen(v as 'create')}>{t('repeat.create')}</Radio>
      </fieldset>
      <fieldset className="mt-2"><legend className={label}>{t('repeat.endLegend')}</legend>
        <Radio name={`${uid}-end`} value="never" on={ending} set={setEnding}>{t('repeat.endNever')}</Radio>
        <Radio name={`${uid}-end`} value="date" on={ending} set={v => { setEnding(v); if (!endsAt) setEndsAt(new Date(new Date(start).getTime() + 90 * 864e5).toISOString()); }}>{t('repeat.endDate')}</Radio>
        {ending === 'date' && <div className="mb-2 pl-6 sm:max-w-xs"><DateTimeField label={t('repeat.endDateLabel')} value={endsAt} onChange={setEndsAt} /></div>}
        <Radio name={`${uid}-end`} value="runs" on={ending} set={setEnding}>{t('repeat.endRuns')}</Radio>
        {ending === 'runs' && <div className="mb-2 pl-6 sm:max-w-40"><label htmlFor={`${uid}-runs`} className="sr-only">{t('repeat.endRunsLabel')}</label>
          <input id={`${uid}-runs`} type="number" inputMode="numeric" min={1} max={1000} className={inp} value={maxRuns} onChange={e => setMaxRuns(num(e.target.value, 1000))} /></div>}
        {ending === 'runs' && !!cur?.runs && <label className="flex min-h-11 cursor-pointer items-center gap-2 pl-6 text-sm sm:min-h-9"><input type="checkbox" className="h-5 w-5 accent-brand-600" checked={restart} onChange={e => setRestart(e.target.checked)} />{t('repeat.restart')}</label>}
      </fieldset>
      <h3 className={h3}>{t('repeat.preview')}</h3>
      {endsNow ? <p className="text-sm text-amber-800 dark:text-amber-200">{t('repeat.endsNow', { n: made })}</p>
        : preview.length ? <ul className="space-y-0.5 text-sm">{preview.map(d => <li key={d.toISOString()}>{when(d, tz)}</li>)}</ul> : <p className="text-sm text-amber-800 dark:text-amber-200">{t('repeat.previewNone')}</p>}
      {cur && <p className={`mt-2 ${muted}`}>{t('repeat.made', { n: cur.runs })} {t('repeat.editNote')}</p>}
      <p className={`mt-3 ${muted}`}>{t('repeat.note')}</p>
      <div className="mt-5 flex flex-wrap gap-2">
        <button type="button" className={primary} disabled={!online || busy || (!preview.length && !endsNow) || !list} onClick={() => void save()}>{t('repeat.save')}</button>
        <button type="button" className={`${btn} min-h-11 sm:min-h-9`} disabled={busy} onClick={() => closeSafely(onClose)}>{t('common.cancel')}</button>
      </div>
      </>}
    </Modal>
  );
}
