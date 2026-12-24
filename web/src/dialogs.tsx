import { useEffect, useId, useRef, useState } from 'react';
import { create } from 'zustand';
import { useBackLayer } from './layers';
import { t } from './texts';

type Choice = { label: string; value: string; primary?: boolean };
export type Picks = { title: string; items: { label: string; value: string }[] };
type Ask = { text: string; label: string; danger: boolean; input?: string; choices?: Choice[]; picks?: Picks; title?: string; resolve: (ok: boolean, value?: string) => void };
type Toast = { id: number; text: string; action?: { label: string; run: () => void } };
const useDlg = create<{ ask: Ask | null; toasts: Toast[] }>(() => ({ ask: null, toasts: [] }));
export const CLIP = 'm21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48'; // Büroklammer (Lucide paperclip)
let closing = false; // Esc soll nach dem Schließen nicht noch darunterliegende Dialoge schließen
export const confirmOpen = () => closing || useDlg.getState().ask !== null;

export function confirmDialog(text: string, opts: { label?: string; danger?: boolean; title?: string } = {}): Promise<boolean> {
  return new Promise(resolve => {
    useDlg.getState().ask?.resolve(false);
    useDlg.setState({ ask: { text, title: opts.title, label: opts.label ?? t('common.delete'), danger: opts.danger ?? true, resolve } });
  });
}
// picks: Liste unter dem Feld (Link auf einen Anhang der Karte); ein Klick darauf liefert ihren Wert wie ein eingetippter
export function promptDialog(text: string, value = '', label = 'OK', picks?: Picks): Promise<string | null> {
  return new Promise(resolve => {
    useDlg.getState().ask?.resolve(false);
    useDlg.setState({ ask: { text, label, danger: false, input: value, picks: picks?.items.length ? picks : undefined, resolve: (ok, v) => resolve(ok ? v ?? '' : null) } });
  });
}
// Auswahl zwischen mehreren Möglichkeiten (z. B. bei einem Bearbeitungskonflikt); null = abgebrochen (Esc, Klick daneben)
export function choiceDialog(title: string, text: string, choices: Choice[]): Promise<string | null> {
  return new Promise(resolve => {
    useDlg.getState().ask?.resolve(false);
    useDlg.setState({ ask: { text, title, label: '', danger: false, choices, resolve: (ok, v) => resolve(ok ? v ?? null : null) } });
  });
}
const answer = (ok: boolean, value?: string) => {
  const a = useDlg.getState().ask; if (!a) return;
  closing = true; setTimeout(() => { closing = false; }, 50);
  useDlg.setState({ ask: null }); a.resolve(ok, value);
};

let tid = 0;
export function toast(text: string, action?: { label: string; run: () => void }) {
  if (!action && useDlg.getState().toasts.some(t => t.text === text && !t.action)) return; // dieselbe Meldung nicht doppelt zeigen
  const id = ++tid;
  useDlg.setState(s => ({ toasts: [...s.toasts.slice(-3), { id, text, action }] }));
  setTimeout(() => useDlg.setState(s => ({ toasts: s.toasts.filter(t => t.id !== id) })), action ? 7000 : 4000);
}

export function DialogHost() {
  const { ask, toasts } = useDlg();
  const ok = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [val, setVal] = useState('');
  const pickId = useId();
  // Zurück-Taste bricht eine Rückfrage ab (wie Esc), darunterliegende Dialoge bleiben offen; eine Auswahl entscheidet nur ein Knopf
  useBackLayer(!!ask, () => useDlg.getState().ask?.choices ? false : answer(false));
  useEffect(() => {
    if (!ask) return;
    setVal(ask.input ?? '');
    (field.current ?? ok.current ?? document.querySelector<HTMLElement>('[role=alertdialog] [data-primary]'))?.focus();
    field.current?.select();
    const f = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!ask.choices) answer(false); } // bei einer Auswahl entscheidet nur ein Knopf
      else if (e.key === 'Enter' && !ask.choices) { e.preventDefault(); e.stopPropagation(); answer(true, field.current?.value); }
    };
    addEventListener('keydown', f, true); return () => removeEventListener('keydown', f, true);
  }, [ask]);
  return (
    <>
      {ask && (
        <div className="fixed inset-0 z-[100] grid place-items-center bg-black/55 p-4" onMouseDown={e => e.target === e.currentTarget && !ask.choices && answer(false)}>
          <div role="alertdialog" aria-modal="true" className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl dark:bg-zinc-900">
            {ask.title && <h2 className="mb-1 text-base font-semibold">{ask.title}</h2>}
            <p className="whitespace-pre-line text-sm text-zinc-800 dark:text-zinc-100">{ask.text}</p>
            {ask.input !== undefined && <input ref={field} value={val} onChange={e => setVal(e.target.value)} aria-label={ask.text} className="mt-3 w-full rounded-xl bg-white/60 px-3 py-2 text-sm text-zinc-900 outline-none ring-1 ring-black/10 focus:ring-2 focus:ring-brand-400 dark:bg-zinc-800/60 dark:text-zinc-100" />}
            {ask.picks && <div role="group" aria-labelledby={pickId} className="mt-4">
              <h3 id={pickId} className="mb-1.5 text-[13px] font-medium text-zinc-600 dark:text-zinc-300">{ask.picks.title}</h3>
              <div className="flex max-h-60 flex-col gap-1 overflow-y-auto">
                {ask.picks.items.map(p => <button key={p.value} type="button" onClick={() => answer(true, p.value)} className="flex min-h-11 items-center gap-2 rounded-xl bg-black/5 px-3 py-2 text-left text-sm outline-none hover:bg-black/10 focus:ring-2 focus:ring-brand-400 sm:min-h-9 dark:bg-white/10 dark:hover:bg-white/20">
                  <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0"><path d={CLIP} /></svg><span className="truncate">{p.label}</span></button>)}
              </div>
            </div>}
            {ask.choices ? (
              <div className="mt-4 flex flex-col gap-2">
                {ask.choices.map(c => <button key={c.value} data-primary={c.primary ? '' : undefined} onClick={() => answer(true, c.value)} className={`min-h-11 rounded-xl px-3 py-2 text-left text-sm outline-none focus:ring-2 focus:ring-brand-400 ${c.primary ? 'bg-brand-600 font-medium text-white hover:bg-brand-700' : 'bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/20'}`}>{c.label}</button>)}
              </div>
            ) : <div className="mt-5 flex justify-end gap-2">
              <button className="rounded-lg bg-black/5 px-3 py-1.5 text-sm hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/20" onClick={() => answer(false)}>{t('common.cancel')}</button>
              <button ref={ok} className={`rounded-lg px-3 py-1.5 text-sm font-medium text-white outline-none focus:ring-2 focus:ring-offset-2 ${ask.danger ? 'bg-red-600 hover:bg-red-700 focus:ring-red-400' : 'bg-brand-600 hover:bg-brand-700 focus:ring-brand-400'}`} onClick={() => answer(true, field.current?.value)}>{ask.label}</button>
            </div>}
          </div>
        </div>
      )}
      <div className="pointer-events-none fixed inset-x-0 z-[110] flex flex-col items-center gap-2 px-4" style={{ bottom: 'var(--toast-bottom, 4rem)' }} aria-live="polite">{/* über der Leiste der Mehrfachauswahl (SelectionBar setzt --toast-bottom) */}
        {toasts.map(m => (
          <div key={m.id} role="status" onClick={() => useDlg.setState(s => ({ toasts: s.toasts.filter(x => x.id !== m.id) }))} className="pointer-events-auto flex max-w-md cursor-pointer items-start gap-3 rounded-xl bg-zinc-900 px-4 py-2.5 text-sm text-white shadow-lg dark:bg-zinc-100 dark:text-zinc-900">
            <span>{m.text}</span>
            {m.action && <button className="-my-1 rounded-lg px-2 py-1 font-semibold underline underline-offset-2 hover:bg-white/10 dark:hover:bg-black/10" onClick={e => { e.stopPropagation(); useDlg.setState(s => ({ toasts: s.toasts.filter(x => x.id !== m.id) })); m.action!.run(); }}>{m.action.label}</button>}
          </div>
        ))}
      </div>
    </>
  );
}
