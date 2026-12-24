import { KeyboardEvent, RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBackLayer } from './layers';
import { CloseBtn, Ico, btn, danger, fmtDate, inp, useMedia } from './ui';
import { t } from './texts';
import { DEFAULT_TIME, TIMES, addDays, addMonths, at, dayKey, hhmmOf, longDate, monthGrid, monthName, parseTime, quickDays, sameDay, shortDay, startOfDay, stepTime, typeTime } from './dateTime';

// Eigene Auswahl für Datum und Uhrzeit, auf allen Geräten gleich: Die nativen Felder sehen je Browser
// anders aus, Chrome auf Android zeigt für datetime-local nur Drehräder. Handy: Sheet von unten, sonst Popover am Feld.
// Gespeichert wird erst mit „Übernehmen“; Esc, ×, Zurück und Klick daneben verwerfen. past = Zeiteinträge (keine Tage nach heute).
type FieldProps = { label: string; value: string | null; onChange: (iso: string | null) => void; disabled?: boolean; clearable?: boolean; past?: boolean; placeholder?: string; pad?: boolean };

export function DateTimeField({ label, value, onChange, disabled, clearable, past, placeholder = t('date.placeholder'), pad }: FieldProps) {
  const [open, setOpen] = useState(false), ref = useRef<HTMLButtonElement>(null);
  const shown = value ? fmtDate(value) : '';
  const close = (refocus = true) => { setOpen(false); if (refocus) ref.current?.focus(); };
  return (
    <>
      <button ref={ref} type="button" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} aria-label={`${label}: ${shown || placeholder}`} onClick={() => setOpen(!open)}
        className={`${inp} flex items-center justify-between gap-2 text-left disabled:opacity-60 ${pad ? 'pr-12 sm:pr-10' : ''}`}>
        <span className={`truncate ${shown ? '' : 'text-zinc-500 dark:text-zinc-400'}`}>{shown || placeholder}</span><Ico n="calendar" size={18} />
      </button>
      {open && <Picker label={label} value={value} past={past} clearable={clearable} anchor={ref} onClose={close} onPick={v => { close(); onChange(v); }} />}
    </>
  );
}

const chip = 'flex h-11 flex-col items-center justify-center rounded-lg text-sm font-medium leading-tight transition sm:h-9 sm:text-[13px]';
const chipOff = 'bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/20';
const chipOn = 'bg-brand-600 text-white hover:bg-brand-700';
const weekdays = () => t('date.weekdays').split(',').map((s, i) => [s, t('date.weekdaysLong').split(',')[i]] as const); // Montag zuerst; Index 5/6 = Wochenende (beim Anzeigen, nicht beim Laden: Sprache)

// Auch ohne Feld nutzbar (Mehrfachauswahl): clearable = „Entfernen“ anbieten, auch wenn value leer ist (die Karten haben verschiedene Fälligkeiten)
export function Picker({ label, value, past, clearable, anchor, onClose, onPick }: { label: string; value: string | null; past?: boolean; clearable?: boolean | 'always'; anchor: RefObject<HTMLButtonElement | null>; onClose: (refocus?: boolean) => void; onPick: (iso: string | null) => void }) {
  const mobile = useMedia('(max-width: 639px)');
  const init = value ? new Date(value) : null, today = startOfDay(new Date());
  const [day, setDay] = useState<Date | null>(init && startOfDay(init));
  const [cursor, setCursor] = useState<Date>(init ? startOfDay(init) : today); // Tag mit Tastaturfokus (roving tabindex)
  const [view, setView] = useState(() => ({ y: (init ?? today).getFullYear(), m: (init ?? today).getMonth() }));
  const [time, setTime] = useState<string | null>(init ? hhmmOf(init) : DEFAULT_TIME);
  const [typed, setTyped] = useState(init && !TIMES.includes(hhmmOf(init)) ? hhmmOf(init) : ''); // Inhalt von „Andere“
  const [typing, setTyping] = useState(false);
  // Tastaturhinweis nur bei Tastaturbedienung: per Tastatur geöffnet (Feld hatte sichtbaren Fokus) oder Taste in der Auswahl
  const [kbd, setKbd] = useState(() => !!anchor.current?.matches(':focus-visible'));
  const box = useRef<HTMLDivElement>(null), timeRef = useRef<HTMLInputElement>(null), before = useRef(time), moveFocus = useRef(false);
  const uid = useId(), ids = { h: `${uid}h`, cap: `${uid}c`, tl: `${uid}t`, hint: `${uid}i` };
  const bad = !!typed && !parseTime(typed);
  const blocked = (d: Date) => !!past && d > today;
  const ok = !!day && !!time && !bad && !blocked(day);
  const apply = () => { if (ok) onPick(at(day!, time!).toISOString()); };

  useBackLayer(true, () => onClose(false));

  useEffect(() => { if (moveFocus.current) { moveFocus.current = false; box.current?.querySelector<HTMLElement>(`[data-day="${dayKey(cursor)}"]`)?.focus(); } }, [cursor, view]);
  // Am Desktop: Klick daneben schließt (ohne zu speichern)
  useEffect(() => {
    if (mobile) return;
    const down = (e: Event) => { const t = e.target as Node; if (!box.current?.contains(t) && !anchor.current?.contains(t)) onClose(false); };
    addEventListener('pointerdown', down, true); return () => removeEventListener('pointerdown', down, true);
  }, [mobile]);

  // Desktop: am Feld ausrichten (im rechten Teil des Fensters rechtsbündig), passt es nicht darunter, darüber; folgt beim Scrollen
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (mobile) return;
    const place = () => {
      const a = anchor.current?.getBoundingClientRect(), b = box.current; if (!a || !b) return;
      const W = b.offsetWidth, H = b.offsetHeight, vw = innerWidth, vh = innerHeight;
      let left = a.left + a.width / 2 > vw / 2 ? a.right - W : a.left; left = Math.max(8, Math.min(left, vw - 8 - W));
      let top = a.bottom + 6; if (top + H > vh - 8) top = a.top - 6 - H >= 8 ? a.top - 6 - H : Math.max(8, vh - 8 - H);
      setPos({ left, top });
    };
    const ro = new ResizeObserver(place); if (box.current) ro.observe(box.current);
    place(); addEventListener('scroll', place, true); addEventListener('resize', place);
    return () => { ro.disconnect(); removeEventListener('scroll', place, true); removeEventListener('resize', place); };
  }, [mobile]);
  // Fokus beim Öffnen auf den gewählten Tag (sonst heute); am Desktop erst, wenn das Popover platziert (sichtbar) ist
  const placed = mobile || !!pos, focused = useRef(false);
  // klappt der Fokus im selben Moment nicht (an der Leiste der Mehrfachauswahl ist das Popover dann noch unsichtbar), in den nächsten Frames noch einmal
  useEffect(() => { if (placed && !focused.current) { focused.current = true; let n = 0; const go = () => { box.current?.querySelector<HTMLElement>(`[data-day="${dayKey(cursor)}"]`)?.focus(); if (!box.current?.contains(document.activeElement) && ++n < 10) requestAnimationFrame(go); }; go(); } }, [placed]);
  // Handy: Sheet bleibt über der Bildschirmtastatur (Chrome und Safari verkleinern dafür nur den sichtbaren Bereich)
  const [vv, setVv] = useState<{ bottom: number; h: number } | null>(null);
  useEffect(() => {
    const v = window.visualViewport; if (!mobile || !v) return;
    const f = () => { setVv({ bottom: Math.max(0, innerHeight - v.height - v.offsetTop), h: v.height }); if (document.activeElement === timeRef.current) box.current?.scrollTo({ top: box.current.scrollHeight }); };
    f(); v.addEventListener('resize', f); v.addEventListener('scroll', f);
    return () => { v.removeEventListener('resize', f); v.removeEventListener('scroll', f); };
  }, [mobile]);

  const go = (d: Date) => { moveFocus.current = true; setCursor(d); setView({ y: d.getFullYear(), m: d.getMonth() }); };
  const month = (n: number) => { const d = addMonths(new Date(view.y, view.m, Math.min(cursor.getDate(), 28)), n); setView({ y: d.getFullYear(), m: d.getMonth() }); setCursor(addMonths(cursor, n)); };
  const pick = (d: Date) => { if (blocked(d)) return; setDay(d); setCursor(d); if (d.getMonth() !== view.m || d.getFullYear() !== view.y) setView({ y: d.getFullYear(), m: d.getMonth() }); };
  const dayKeys = (e: KeyboardEvent, d: Date) => {
    const k = e.key, wd = (d.getDay() + 6) % 7;
    const to = k === 'ArrowLeft' ? addDays(d, -1) : k === 'ArrowRight' ? addDays(d, 1) : k === 'ArrowUp' ? addDays(d, -7) : k === 'ArrowDown' ? addDays(d, 7)
      : k === 'Home' ? addDays(d, -wd) : k === 'End' ? addDays(d, 6 - wd) : k === 'PageUp' ? addMonths(d, e.shiftKey ? -12 : -1) : k === 'PageDown' ? addMonths(d, e.shiftKey ? 12 : 1) : null;
    if (to) { e.preventDefault(); go(to); return; }
    if (k === 'Enter' && !blocked(d)) { e.preventDefault(); setDay(d); if (time && !bad) onPick(at(d, time).toISOString()); } // Enter wählt den Tag und übernimmt
  };
  const panelKeys = (e: KeyboardEvent) => {
    if (!kbd && e.key !== 'Escape' && !(e.target instanceof HTMLInputElement)) setKbd(true);
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); return; } // nicht auch den Kartendialog oder das Formular schließen
    if (e.key !== 'Tab' || !box.current) return; // Fokus bleibt in der Auswahl
    const f = [...box.current.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"]), input')];
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
    else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
  };
  // leer = zurück zum Vorschlag von vorher (oder 12:00)
  const onType = (raw: string) => { const v = typeTime(raw); setTyped(v); setTime(v ? parseTime(v) : before.current && TIMES.includes(before.current) ? before.current : DEFAULT_TIME); };
  const timeKeys = (e: KeyboardEvent) => {
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); const t = stepTime(time, e.key === 'ArrowUp' ? 1 : -1); setTyped(t); setTime(t); }
    else if (e.key === 'Enter') { e.preventDefault(); apply(); }
  };

  const custom = !!typed && !bad && time === parseTime(typed);
  const summary = day ? `${longDate(day)} · ${(!bad && time) || '–'}` : t('date.noDay');
  const body = (
    <div ref={box} role="dialog" aria-modal="true" aria-labelledby={ids.h} onKeyDown={panelKeys}
      style={mobile ? { bottom: vv?.bottom ?? 0, maxHeight: vv ? vv.h - 24 : undefined } : pos ? { left: pos.left, top: pos.top } : { visibility: 'hidden', left: 0, top: 0 }}
      className={mobile
        ? 'anim-sheet absolute inset-x-0 bottom-0 max-h-[92dvh] overflow-y-auto overscroll-contain rounded-t-2xl bg-white px-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] text-zinc-900 shadow-2xl dark:bg-zinc-900 dark:text-zinc-100'
        : 'anim-pop fixed z-[60] max-h-[calc(100vh-16px)] w-[372px] overflow-y-auto rounded-xl bg-white p-3.5 text-zinc-900 shadow-2xl ring-1 ring-black/10 dark:bg-zinc-800 dark:text-zinc-100 dark:ring-white/15'}>
      {mobile && <div aria-hidden="true" className="mx-auto mb-2.5 h-1 w-9 rounded-full bg-zinc-300 dark:bg-zinc-600" />}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={ids.h} className="text-base font-semibold">{label}</h2>
          {/* neutral statt Blau (sah wie ein Link aus); ohne Tag grau */}
          <p aria-live="polite" className={`mt-0.5 text-sm ${day ? 'font-medium text-zinc-900 dark:text-zinc-100' : 'text-zinc-500 dark:text-zinc-400'}`}>{summary}</p>
        </div>
        <CloseBtn onClick={() => onClose()} className="sm:h-9 sm:w-9" />
      </div>
      <div role="group" aria-label={t('date.quick')} className="mt-3 grid grid-cols-4 gap-1.5">
        {quickDays(today, past).map(q => { const on = sameDay(q.day, day); return (
          <button key={q.label} type="button" aria-pressed={on} onClick={() => pick(q.day)} className={`${chip} max-[379px]:text-[13px] ${on ? chipOn : chipOff}`}>
            {q.label}<span className={`text-[11px] font-normal ${on ? 'text-white' : 'text-zinc-600 dark:text-zinc-300'}`}>{shortDay(q.day)}</span>
          </button>); })}
      </div>
      <div className="mt-3 flex items-center justify-between">
        <button type="button" aria-label={t('date.prevMonth')} onClick={() => month(-1)} className="grid h-11 w-11 place-items-center rounded-full text-zinc-600 hover:bg-black/5 sm:h-9 sm:w-9 dark:text-zinc-300 dark:hover:bg-white/10"><span className="rotate-180"><Ico n="chevronRight" size={18} /></span></button>
        <h3 id={ids.cap} aria-live="polite" className="text-[15px] font-semibold">{monthName(view.y, view.m)}</h3>
        <button type="button" aria-label={t('date.nextMonth')} onClick={() => month(1)} className="grid h-11 w-11 place-items-center rounded-full text-zinc-600 hover:bg-black/5 sm:h-9 sm:w-9 dark:text-zinc-300 dark:hover:bg-white/10"><Ico n="chevronRight" size={18} /></button>
      </div>
      <table aria-labelledby={ids.cap} className="mt-1 w-full table-fixed border-separate border-spacing-0 text-center">
        <thead><tr>{weekdays().map(([s, l], i) => <th key={s} scope="col" abbr={l} className={`pb-1 text-xs ${i >= 5 ? 'font-bold text-(--we-fg)' : 'font-medium text-zinc-600 dark:text-zinc-300'}`}>{s}</th>)}</tr></thead>
        <tbody>{Array.from({ length: 6 }, (_, w) => (
          <tr key={w}>{monthGrid(view.y, view.m).slice(w * 7, w * 7 + 7).map(d => {
            // Zeichen einheitlich: gewählt = gefüllt blau, heute = blaue fette Zahl mit Punkt darunter (kein Ring, der sah aus wie „gewählt“)
            const sel = sameDay(d, day), now = sameDay(d, today), out = d.getMonth() !== view.m, we = d.getDay() % 6 === 0;
            // Wochenende: ein Band über Sa+So mit runden Außenecken (Sa links, So rechts)
            const band = !we ? '' : `bg-(--we-band) ${w === 0 ? (d.getDay() === 6 ? 'rounded-tl-[22px] sm:rounded-tl-[17px]' : 'rounded-tr-[22px] sm:rounded-tr-[17px]') : ''} ${w === 5 ? (d.getDay() === 6 ? 'rounded-bl-[22px] sm:rounded-bl-[17px]' : 'rounded-br-[22px] sm:rounded-br-[17px]') : ''}`;
            return (
              <td key={dayKey(d)} className={`p-0 ${band}`}>
                <button type="button" data-day={dayKey(d)} tabIndex={sameDay(d, cursor) ? 0 : -1} disabled={blocked(d)} aria-pressed={sel} aria-current={now ? 'date' : undefined} aria-label={longDate(d)}
                  onClick={() => pick(d)} onKeyDown={e => dayKeys(e, d)}
                  className={`relative mx-auto grid h-11 w-11 place-items-center rounded-full text-[15px] tabular-nums transition disabled:cursor-default disabled:opacity-35 sm:h-8 sm:w-8 sm:text-[13px] ${sel ? 'bg-brand-600 font-semibold text-white hover:bg-brand-700' : `${now ? 'font-bold text-brand-700 dark:text-brand-300' : out ? (we ? 'text-zinc-600 dark:text-zinc-300' : 'text-zinc-500 dark:text-zinc-400') : we ? 'font-medium text-(--we-fg)' : ''} hover:bg-black/5 disabled:hover:bg-transparent dark:hover:bg-white/10`}`}>
                  {d.getDate()}{now && <span aria-hidden="true" className={`absolute bottom-1.5 left-1/2 h-1 w-1 -translate-x-1/2 rounded-full sm:bottom-0.5 ${sel ? 'bg-white' : 'bg-brand-600 dark:bg-brand-300'}`} />}
                </button>
              </td>);
          })}</tr>))}
        </tbody>
      </table>
      <div id={ids.tl} className="mt-3 text-[13px] font-medium text-zinc-600 dark:text-zinc-300">{t('date.time')}</div>
      <div role="group" aria-labelledby={ids.tl} className="mt-1.5 grid grid-cols-[1fr_1fr_1fr_1.35fr] gap-1.5">
        {TIMES.map(x => { const on = !typed && time === x; return <button key={x} type="button" aria-pressed={on} onClick={() => { setTime(x); setTyped(''); }} className={`${chip} tabular-nums ${on ? chipOn : chipOff}`}>{x}</button>; })}
        <label className={`flex h-11 items-center gap-1.5 rounded-lg px-2.5 sm:h-9 ${bad ? 'bg-white ring-2 ring-red-600 dark:bg-zinc-800 dark:ring-red-400' : custom && !typing ? 'bg-brand-600 text-white hover:bg-brand-700' : 'bg-white ring-1 ring-(--field-ring) focus-within:ring-2 focus-within:ring-brand-500 dark:bg-zinc-800 dark:focus-within:ring-brand-400'}`}>
          <Ico n="clock" size={16} />
          <input ref={timeRef} value={typed} onChange={e => onType(e.target.value)} onKeyDown={timeKeys} inputMode="numeric" autoComplete="off" enterKeyHint="done" maxLength={5} placeholder={t('date.other')}
            aria-label={t('date.otherTime')} aria-invalid={bad || undefined} aria-describedby={ids.hint}
            onFocus={() => { before.current = time; setTyping(true); if (mobile) setTimeout(() => box.current?.scrollTo({ top: box.current.scrollHeight }), 350); }}
            onBlur={() => setTyping(false)}
            className={`w-full min-w-0 bg-transparent text-sm font-medium tabular-nums outline-none placeholder:font-normal placeholder:text-zinc-500 dark:placeholder:text-zinc-400 ${custom && !typing && !bad ? 'text-white' : 'text-zinc-900 dark:text-zinc-100'}`} />
        </label>
      </div>
      {/* Hinweis steht immer da (auch ohne Fokus): käme er erst beim Tippen und ginge beim Verlassen, spränge „Übernehmen“ unter dem Finger weg */}
      <p id={ids.hint} className={`mt-1.5 text-xs ${bad ? 'text-red-700 dark:text-red-400' : 'text-zinc-500 dark:text-zinc-400'}`}>{bad ? t('date.badTime') : t('date.typeHint')}</p>
      {!mobile && kbd && <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{t('date.keysHint')}</p>}
      {past && day && blocked(day) && <p className="mt-2 text-xs text-red-700 dark:text-red-400">{t('date.future')}</p>}
      <div className="mt-3 flex items-center gap-2">
        {clearable && (value || clearable === 'always') && <button type="button" onClick={() => onPick(null)} className={`${danger} min-h-11 -ml-2 sm:min-h-9`}>{t('common.remove')}</button>}
        <span className="flex-1" />
        {!mobile && <button type="button" onClick={() => onClose()} className={`${btn} min-h-9`}>{t('common.cancel')}</button>}
        <button type="button" disabled={!ok} onClick={apply} className="min-h-11 rounded-lg bg-brand-600 px-5 text-sm font-semibold text-white transition hover:bg-brand-700 disabled:opacity-50 sm:min-h-9 sm:px-4">{t('common.apply')}</button>
      </div>
    </div>
  );
  return createPortal(mobile ? <div className="anim-fade fixed inset-0 z-[60] bg-black/40" onMouseDown={e => e.target === e.currentTarget && onClose(false)}>{body}</div> : body, document.body);
}
