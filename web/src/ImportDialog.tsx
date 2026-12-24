import { useEffect, useId, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { toast } from './dialogs';
import { useSync } from './offline';
import { CloseBtn, Modal, btn, closeSafely, fail, h3, inp, primary } from './ui';
import { LOCALE, serverText, t } from './texts';

// Projekt aus Export wiederherstellen (Server routes/imports.ts): ZIP wählen → hochladen (mit Fortschritt) → Vorschau (wer aufgenommen wird, was entfällt) → wiederherstellen.
// Der Server legt immer ein neues Projekt an; das Wiederherstellen läuft im Hintergrund, der Dialog fragt den Stand ab. Nur online.
type Person = { name: string; email: string | null; role: 'lead' | 'editor' | 'viewer'; boards: number; me: boolean; service?: boolean }; // service: Anbindung, entsteht neu ohne Schlüssel
type Preview = { id: string; name: string; exportedAt: string; boards: number; lists: number; cards: number; archived: number; comments: number; attachments: number; bytes: number; times: number; history: number;
  options: { attachments: boolean; history: boolean }; skipped: { files: number; times: number; running: number }; people: Person[]; unknown: { name: string; email: string | null }[];
  problems: Record<string, unknown>[]; historyOff: boolean };
type Step = { k: 'pick' } | { k: 'upload'; pct: number } | { k: 'preview'; p: Preview } | { k: 'run'; p: Preview };
const muted = 'text-zinc-500 dark:text-zinc-400', mutedOnTint = 'text-zinc-600 dark:text-zinc-300';
const size = (n: number) => n < 1024 ** 2 ? t('project.underOneMb') : n < 1024 ** 3 ? `${Math.round(n / 1024 ** 2).toLocaleString(LOCALE)} MB` : `${(n / 1024 ** 3).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} GB`;
const roleText = (p: Person) => p.role === 'lead' ? t('restore.roleLead') : t(p.role === 'editor' ? 'restore.roleEditor' : 'restore.roleViewer', { n: p.boards });

// Hochladen mit Fortschritt (fetch meldet ihn nicht): Ergebnis ist die Vorschau des Servers
function send(f: File, onPct: (n: number) => void, xhr: XMLHttpRequest) {
  return new Promise<Preview>((res, rej) => {
    xhr.open('POST', '/api/imports'); xhr.setRequestHeader('x-requested-with', 'pinak');
    xhr.upload.onprogress = e => e.lengthComputable && onPct(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => { let j: any = null; try { j = JSON.parse(xhr.responseText); } catch { /* keine JSON-Antwort, z. B. vom Proxy */ }
      if (xhr.status === 401) window.dispatchEvent(new Event('pinak:unauth'));
      if (xhr.status >= 200 && xhr.status < 300 && j) res(j); else rej(new Error(serverText(j, t('restore.uploadFailed')))); };
    xhr.onerror = () => rej(new Error(t('restore.uploadFailed')));
    xhr.onabort = () => rej(null);
    const fd = new FormData(); fd.append('file', f); xhr.send(fd);
  });
}

export function ImportDialog({ onClose, onDone }: { onClose: () => void; onDone: (projectId: string) => void }) {
  const qc = useQueryClient(), uid = useId(), online = useSync(s => s.online), file = useRef<HTMLInputElement>(null), xhr = useRef<XMLHttpRequest | null>(null);
  const me = useQuery({ queryKey: ['me'], queryFn: () => api('/me') }), max: number = me.data?.importMax ?? 0;
  const [step, setStep] = useState<Step>({ k: 'pick' }), [name, setName] = useState('');
  const pending = useRef<string | null>(null); // hochgeladen, noch nicht gestartet: beim Schließen verwerfen
  useEffect(() => () => { xhr.current?.abort(); if (pending.current) void api(`/imports/${pending.current}`, 'DELETE').catch(() => {}); }, []);
  const pick = async (f?: File) => {
    if (!f) return;
    if (max && f.size > max) return fail(new Error(t('restore.tooLarge', { size: size(max) })));
    if (pending.current) { void api(`/imports/${pending.current}`, 'DELETE').catch(() => {}); pending.current = null; }
    setStep({ k: 'upload', pct: 0 }); xhr.current = new XMLHttpRequest();
    try { const p = await send(f, pct => setStep({ k: 'upload', pct }), xhr.current); pending.current = p.id; setName(p.name); setStep({ k: 'preview', p }); }
    catch (e) { if (e) fail(e as Error); setStep({ k: 'pick' }); }
    finally { xhr.current = null; }
  };
  const start = async (p: Preview) => {
    setStep({ k: 'run', p });
    try {
      await api(`/imports/${p.id}/run`, 'POST', { name: name.trim() || p.name }); pending.current = null;
      for (;;) {
        await new Promise(r => setTimeout(r, 1000));
        const s = await api<{ state: string; projectId?: string; error?: unknown }>(`/imports/${p.id}`);
        if (s.state === 'done' && s.projectId) {
          for (const k of ['projects', 'boards']) qc.invalidateQueries({ queryKey: [k] });
          toast(t('restore.done')); onDone(s.projectId); return;
        }
        if (s.state === 'failed') throw new Error(serverText(s.error, t('errors.gone')));
      }
    } catch (e) { fail(e as Error); setStep({ k: 'pick' }); }
  };
  const busy = step.k === 'upload' || step.k === 'run';
  return (
    <Modal onClose={busy ? () => {} : onClose} keep={!!busy} label={t('restore.title')}>
      <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-semibold">{t('restore.title')}</h2>{!busy && <CloseBtn onClick={() => closeSafely(onClose)} />}</div>
      <p className={`mt-1 text-sm ${muted}`}>{t('restore.intro')}</p>
      <p className={`mt-1 text-sm ${muted}`}>{t('restore.leadNote')}</p>
      {step.k === 'pick' && <div className="mt-4">
        {!max ? <p className="text-sm text-amber-800 dark:text-amber-200">{t('restore.off')}</p> : <>
          <button type="button" className={`${btn} min-h-11 sm:min-h-9`} disabled={!online} aria-describedby={`${uid}-max`} onClick={() => file.current?.click()}>{t('restore.pick')}</button>
          <input ref={file} type="file" accept=".zip,application/zip" hidden onChange={e => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
          <p id={`${uid}-max`} className={`mt-1 text-sm ${muted}`}>{t('restore.maxSize', { size: size(max) })}</p>
          {!online && <p className="mt-1 text-sm text-amber-800 dark:text-amber-200">{t('restore.offline')}</p>}
        </>}
      </div>}
      {step.k === 'upload' && <div className="mt-4" role="status">
        <p className="text-sm">{step.pct < 100 ? t('restore.uploading') : t('restore.checking')}</p>
        <div role="progressbar" aria-label={t('restore.progress')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={step.pct} className="mt-2 h-2 max-w-sm overflow-hidden rounded-full bg-black/10 dark:bg-white/15">
          <div className="h-full rounded-full bg-brand-600" style={{ width: `${step.pct}%` }} />
        </div>
        {step.pct < 100 && <button type="button" className={`${btn} mt-3 min-h-11 sm:min-h-9`} onClick={() => xhr.current?.abort()}>{t('common.cancel')}</button>}
      </div>}
      {(step.k === 'preview' || step.k === 'run') && <Summary p={step.p} />}
      {step.k === 'preview' && <div className="mt-5">
        <label className="block text-sm font-medium" htmlFor={`${uid}-name`}>{t('restore.name')}</label>
        <input id={`${uid}-name`} className={`${inp} mt-1 max-w-sm`} value={name} maxLength={100} onChange={e => setName(e.target.value)} />
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={!online || step.p.problems.length > 0 || !name.trim()} onClick={() => void start(step.p)}>{t('restore.start')}</button>
          <button type="button" className={`${btn} min-h-11 sm:min-h-9`} onClick={() => file.current?.click()}>{t('restore.pickOther')}</button>
          <input ref={file} type="file" accept=".zip,application/zip" hidden onChange={e => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        {!online && <p className="mt-1 text-sm text-amber-800 dark:text-amber-200">{t('restore.offline')}</p>}
      </div>}
      {step.k === 'run' && <p role="status" className="mt-5 text-sm font-medium">{t('restore.running')}</p>}
    </Modal>
  );
}

// Was entstünde: Zahlen, Personen mit Rolle, Unbekannte, Ausgelassenes, Hindernisse
function Summary({ p }: { p: Preview }) {
  const date = new Date(p.exportedAt).toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' });
  const facts = [t('restore.boards', { n: p.boards }), `${t('restore.cards', { n: p.cards })}${p.archived ? ` (${t('restore.archived', { n: p.archived })})` : ''}`, p.comments && t('restore.comments', { n: p.comments }),
    p.attachments && t('restore.files', { n: p.attachments, size: size(p.bytes) }), p.times && t('restore.times', { n: p.times }), p.history && t('restore.history', { n: p.history })].filter(Boolean);
  const notes = [!p.options.attachments && t('restore.noFiles'), p.skipped.files > 0 && t('restore.skippedFiles', { n: p.skipped.files }), p.skipped.times > 0 && t('restore.skippedTimes', { n: p.skipped.times }),
    p.skipped.running > 0 && t('restore.skippedRunning', { n: p.skipped.running }), p.times > 0 && t('restore.timesTwice'), p.historyOff && p.options.history && t('restore.historyOff')].filter((x): x is string => !!x);
  return (
    <div className="mt-4">
      <p className="text-sm font-medium">{t('restore.summary', { name: p.name, date })}</p>
      <p className={`mt-1 text-sm ${muted}`}>{facts.join(' · ')}</p>
      {p.problems.length > 0 && <div role="alert" className="mt-3 rounded-xl bg-red-500/10 px-3 py-2.5 text-sm text-red-800 dark:text-red-200">
        <p className="font-medium">{t('restore.problems')}</p>
        <ul className="mt-1 list-disc pl-5">{p.problems.map((x, i) => <li key={i}>{serverText(x, '')}</li>)}</ul>
      </div>}
      <h3 className={h3}>{t('restore.people')}</h3>
      <p className={`mb-2 text-sm ${muted}`}>{t('restore.peopleNote')}</p>
      <ul className="space-y-1">{p.people.map((x, i) => <li key={i} className="rounded-lg bg-black/5 px-3 py-2 text-sm dark:bg-white/5">
        <span className="font-medium">{x.name}{x.me && ` ${t('common.meMark')}`}</span> <span className={mutedOnTint}>{x.email && `· ${x.email} `}· {roleText(x)}{x.service && ` · ${t('restore.service')}`}</span>
      </li>)}</ul>
      {p.unknown.length > 0 && <>
        <h3 className={h3}>{t('restore.unknown')}</h3>
        <p className={`mb-2 text-sm ${muted}`}>{t('restore.unknownNote')}</p>
        <ul className="space-y-1">{p.unknown.map((x, i) => <li key={i} className="rounded-lg bg-black/5 px-3 py-2 text-sm dark:bg-white/5"><span className="font-medium">{x.name}</span>{x.email && <span className={mutedOnTint}> · {x.email}</span>}</li>)}</ul>
      </>}
      {notes.length > 0 && <ul className={`mt-3 list-disc space-y-1 pl-5 text-sm ${muted}`}>{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
    </div>
  );
}
