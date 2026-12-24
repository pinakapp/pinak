import { ReactNode, useEffect, useId, useRef, useState } from 'react';
import { api } from './api';
import { toast } from './dialogs';
import { Avatar, btn, inp } from './ui';
import { t } from './texts';

export type Cand = { id: string; name: string; email: string | null; color?: number | null; avatar?: string | null; inProject?: boolean };
export type PersonPayload = { userId?: string; email?: string; role?: string };

// Eingabefeld mit Vorschlägen (ARIA-Combobox): Name oder E-Mail tippen, mit Pfeiltasten/Enter oder per Tippen wählen; dazu eine Rolle.
// Gemeinsam für „Person ins Board aufnehmen“ und „Leitung ernennen“ (ohne Rollen: kein Auswahlfeld). onSubmit meldet true, wenn es geklappt hat (dann wird das Feld geleert).
export function PersonField({ url, roles, defaultRole, submitLabel = t('person.submit'), emptyHint, onSubmit }: {
  url: (q: string) => string; roles?: [string, string][]; defaultRole?: string; submitLabel?: string; emptyHint?: ReactNode; onSubmit: (p: PersonPayload) => Promise<boolean>;
}) {
  const [text, setText] = useState(''), [picked, setPicked] = useState<Cand | null>(null), [opts, setOpts] = useState<Cand[]>([]), [loaded, setLoaded] = useState(false);
  const [open, setOpen] = useState(false), [act, setAct] = useState(0), [role, setRole] = useState(defaultRole ?? ''), [busy, setBusy] = useState(false);
  const seq = useRef(0), input = useRef<HTMLInputElement>(null), lid = useId(), urlRef = useRef(url);
  urlRef.current = url;
  useEffect(() => {
    if (!open || picked) return;
    const n = ++seq.current;
    const t = setTimeout(() => api(urlRef.current(text.trim()))
      .then((r: Cand[]) => { if (n === seq.current) { setOpts(r); setAct(0); setLoaded(true); } })
      .catch(() => { if (n === seq.current) { setOpts([]); setLoaded(false); } }), 150);
    return () => clearTimeout(t);
  }, [text, open, picked]);
  const pick = (c: Cand) => { setPicked(c); setText(c.name); setOpen(false); input.current?.focus(); };
  const edit = (v: string) => { setText(v); setPicked(null); setOpen(true); setLoaded(false); };
  const submit = async () => {
    const email = text.trim(), payload = picked ? { userId: picked.id } : /^\S+@\S+\.\S+$/.test(email) ? { email } : null;
    if (!payload) { toast(t('person.pick')); return; }
    setBusy(true);
    if (await onSubmit({ ...payload, ...(roles?.length ? { role } : {}) })) { setText(''); setPicked(null); setOpts([]); setLoaded(false); setOpen(false); input.current?.focus(); }
    setBusy(false);
  };
  const showList = open && !picked && opts.length > 0;
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setAct(a => Math.min(a + 1, Math.max(opts.length - 1, 0))); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setAct(a => Math.max(a - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (showList && opts[act]) pick(opts[act]); else submit(); }
    else if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); } // schließt nur die Liste, nicht den Dialog
  };
  return (
    <form className="flex flex-col gap-2 sm:flex-row" onSubmit={e => { e.preventDefault(); submit(); }}>
      <div className="relative min-w-0 flex-1">
        <input ref={input} value={text} onChange={e => edit(e.target.value)} onFocus={() => setOpen(true)} onBlur={() => setOpen(false)} onKeyDown={onKey}
          role="combobox" aria-expanded={showList} aria-controls={lid} aria-autocomplete="list" aria-activedescendant={showList ? `${lid}-${act}` : undefined} aria-label={t('person.search')}
          autoComplete="off" placeholder={t('person.searchPlaceholder')} className={inp} />
        {picked && <p className="mt-1 truncate px-1 text-xs text-zinc-500 dark:text-zinc-400">{picked.email ?? t('person.noEmail')}</p>}
        {showList && (
          <ul id={lid} role="listbox" aria-label={t('person.suggestions')} className="absolute inset-x-0 top-full z-20 mt-1 max-h-64 overflow-y-auto rounded-xl bg-white p-1 text-zinc-900 shadow-xl ring-1 ring-black/10 dark:bg-zinc-800 dark:text-zinc-100 dark:ring-white/15">
            {opts.map((o, i) => (
              <li key={o.id} id={`${lid}-${i}`} role="option" aria-selected={i === act} onMouseDown={e => { e.preventDefault(); pick(o); }} onMouseEnter={() => setAct(i)}
                className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 text-sm ${i === act ? 'bg-brand-600 text-white' : ''}`}>
                <Avatar name={o.name} id={o.id} color={o.color} photo={o.avatar} size={26} />
                <span className="min-w-0"><span className="block truncate font-medium">{o.name}</span><span className={`block truncate text-xs ${i === act ? 'text-brand-50' : 'text-zinc-500 dark:text-zinc-400'}`}>{o.email ?? t('person.noEmail')}{o.inProject === false && t('person.notInProject')}</span></span>
              </li>
            ))}
          </ul>
        )}
        {open && !picked && loaded && opts.length === 0 && <p role="status" className="absolute inset-x-0 top-full z-20 mt-1 rounded-xl bg-white p-3 text-sm text-zinc-600 shadow-xl ring-1 ring-black/10 dark:bg-zinc-800 dark:text-zinc-300 dark:ring-white/15">{emptyHint ?? t('person.empty')}</p>}
      </div>
      {!!roles?.length && <select value={role} onChange={e => setRole(e.target.value)} aria-label={t('person.role')} className={`${inp} sm:!w-auto`}>{roles.map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>}
      <button disabled={busy || (!picked && !text.trim())} className={`${btn} min-h-11 disabled:opacity-50 sm:min-h-0`}>{submitLabel}</button>
    </form>
  );
}
