import { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { confirmDialog, toast } from './dialogs';
import { useProjects } from './projects';
import { btn, fail, h3, Ico, inp } from './ui';
import { LOCALE, t, type PlainKey as TextKey } from './texts';

type Key = { id: string; name: string; prefix: string; projectId: string; projectName: string; canDelete: boolean; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; createdAt: string; status: 'active' | 'expired' | 'revoked'; hideAt: string | null };
type KeysInfo = { enabled: boolean; locked: boolean; checkMinutes: number; graceMinutes: number; keys: Key[] };
const muted = 'text-zinc-500 dark:text-zinc-400', mutedOnTint = 'text-zinc-600 dark:text-zinc-300';
const DAYS: [number, TextKey][] = [[30, 'apiKeys.days30'], [90, 'apiKeys.days90'], [180, 'apiKeys.days180'], [365, 'apiKeys.year'], [0, 'apiKeys.unlimited']]; // 0 = ohne Ablaufdatum (an den Server als null)
const day = (iso: string) => new Date(iso).toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' });
const STATUS = { active: 'apiKeys.active', expired: 'apiKeys.expired', revoked: 'apiKeys.revoked' } as const;

// Reiter „API-Schlüssel“ in „Mein Konto“: eigene Schlüssel erstellen und widerrufen. Ein Schlüssel handelt als die Person selbst, gilt für ein Projekt und hat höchstens die Stufe Bearbeiter.
export function KeysPanel() {
  const qc = useQueryClient(), uid = useId(), projects = useProjects(), q = useQuery({ queryKey: ['keys'], queryFn: () => api<KeysInfo>('/keys') });
  const [name, setName] = useState(''), [projectId, setProjectId] = useState(''), [days, setDays] = useState(90), [canDelete, setCanDelete] = useState(false), [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<{ name: string; key: string } | null>(null), [oldOpen, setOldOpen] = useState(false);
  const mine = (projects.data ?? []).filter(p => p.myRole), pid = mine.find(p => p.id === projectId)?.id ?? mine[0]?.id ?? '';
  const info = q.data, reload = () => qc.invalidateQueries({ queryKey: ['keys'] });
  // gültige oben; abgelaufene und widerrufene bleiben zur Fehlersuche sichtbar, aber eingeklappt
  const active = (info?.keys ?? []).filter(k => k.status === 'active'), old = (info?.keys ?? []).filter(k => k.status !== 'active');
  const create = async () => {
    if (busy || !name.trim() || !pid) return; setBusy(true);
    try { const r = await api<{ key: string }>('/keys', 'POST', { name: name.trim(), projectId: pid, days: days || null, canDelete }); setFresh({ name: name.trim(), key: r.key }); setName(''); setCanDelete(false); reload(); }
    catch (e) { fail(e as Error); } finally { setBusy(false); }
  };
  const revoke = async (k: Key) => {
    if (!(await confirmDialog(t('apiKeys.revokeConfirm', { name: k.name }), { label: t('apiKeys.revoke'), danger: true }))) return;
    api(`/keys/${k.id}`, 'DELETE').then(() => { toast(t('apiKeys.revokedToast', { name: k.name })); reload(); }).catch(e => { fail(e as Error); reload(); });
  };
  const copy = () => navigator.clipboard?.writeText(fresh!.key).then(() => toast(t('apiKeys.copied')), () => toast(t('apiKeys.copyFailed')));
  const label = 'mb-1 block text-xs font-medium ' + muted;
  return (
    <>
      <p className={`mt-1 text-sm ${muted}`}>{t('apiKeys.intro')}</p>
      {q.isError && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{t('apiKeys.loadError')}</p>}
      {info && !info.enabled && <p role="status" className="mt-3 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">{t('apiKeys.disabled')}</p>}
      {info?.enabled && info.locked && <p role="status" className="mt-3 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">{t('apiKeys.locked')}</p>}

      {info?.enabled && (
        <>
          <h3 className={h3}>{t('apiKeys.new')}</h3>
          {mine.length === 0 ? <p className={`text-sm ${muted}`}>{t('apiKeys.noProject')}</p> : (
            <form className="space-y-3" onSubmit={e => { e.preventDefault(); create(); }}>
              <div><label htmlFor={`${uid}-name`} className={label}>{t('apiKeys.name')}</label><input id={`${uid}-name`} className={inp} value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder={t('apiKeys.namePlaceholder')} /></div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div><label htmlFor={`${uid}-project`} className={label}>{t('apiKeys.project')}</label><select id={`${uid}-project`} className={inp} value={pid} onChange={e => setProjectId(e.target.value)}>{mine.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></div>
                <div><label htmlFor={`${uid}-days`} className={label}>{t('apiKeys.validFor')}</label><select id={`${uid}-days`} className={inp} value={days} aria-describedby={days === 0 ? `${uid}-days-hint` : undefined} onChange={e => setDays(Number(e.target.value))}>{DAYS.map(([d, label]) => <option key={d} value={d}>{t(label)}</option>)}</select></div>
              </div>
              {days === 0 && <p id={`${uid}-days-hint`} className={`text-xs ${muted}`}>{t('apiKeys.unlimitedHint')}</p>}
              <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0"><input type="checkbox" className="h-4 w-4" checked={canDelete} onChange={e => setCanDelete(e.target.checked)} />{t('apiKeys.allowDelete')}</label>
              <button type="submit" disabled={busy || !name.trim()} className="min-h-11 rounded-xl bg-brand-600 px-4 text-sm font-medium text-white transition hover:bg-brand-700 disabled:opacity-50 sm:min-h-9">{t('apiKeys.create')}</button>
            </form>
          )}
          {fresh && (
            <div role="status" className="mt-4 rounded-xl bg-green-600/10 p-3 text-sm">
              <p className="font-medium">{t('apiKeys.created', { name: fresh.name })}</p>
              <div className="mt-2 flex gap-2"><input readOnly aria-label={t('apiKeys.newKey')} className={`${inp} font-mono`} value={fresh.key} onFocus={e => e.currentTarget.select()} /><button type="button" className={`${btn} min-h-11 shrink-0 sm:min-h-9`} onClick={copy}>{t('apiKeys.copy')}</button></div>
            </div>
          )}
        </>
      )}

      <h3 className={h3}>{t('apiKeys.mine')}</h3>
      <ul className="space-y-2">
        {active.map(k => <KeyRow key={k.id} k={k} onRevoke={revoke} />)}
        {info && active.length === 0 && <li className={`text-sm ${muted}`}>{old.length ? t('apiKeys.noneValid') : t('apiKeys.none')}</li>}
        {!info && !q.isError && <li className={`text-sm ${muted}`}>{t('common.loading')}</li>}
      </ul>
      {old.length > 0 && (
        <div className="mt-3">
          <button type="button" aria-expanded={oldOpen} aria-controls={`${uid}-old`} onClick={() => setOldOpen(!oldOpen)} className={`-ml-1 flex min-h-11 items-center gap-1.5 rounded-lg px-1 text-left text-sm hover:bg-black/5 sm:min-h-9 dark:hover:bg-white/10 ${mutedOnTint}`}>
            <span className={`transition-transform ${oldOpen ? '' : '-rotate-90'}`}><Ico n="chevron" size={16} /></span>
            {t('apiKeys.old', { n: old.length })}
          </button>
          {oldOpen && <ul id={`${uid}-old`} className="mt-2 space-y-2">{old.map(k => <KeyRow key={k.id} k={k} onRevoke={revoke} />)}</ul>}
        </div>
      )}
    </>
  );
}

function KeyRow({ k, onRevoke }: { k: Key; onRevoke: (k: Key) => void }) {
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-black/5 p-3 text-sm dark:bg-white/5">
      <div className="min-w-0 flex-1 basis-48">
        <div className="truncate font-medium">{k.name} <span className={`font-mono text-xs font-normal ${mutedOnTint}`}>{k.prefix}…</span></div>
        <div className={`text-xs ${mutedOnTint}`}>{k.projectName}{k.canDelete ? t('apiKeys.mayDelete') : ''}</div>
        <div className={`text-xs ${mutedOnTint}`}>{k.status === 'active' ? `${t(STATUS[k.status])}${k.expiresAt ? t('apiKeys.expiresOn', { date: day(k.expiresAt) }) : t('apiKeys.noExpiry')}` : k.status === 'revoked' ? t('apiKeys.revokedOn', { date: day(k.revokedAt!) }) : t('apiKeys.expiredOn', { date: day(k.expiresAt!) })} · {k.lastUsedAt ? t('apiKeys.lastUsed', { date: day(k.lastUsedAt) }) : t('apiKeys.neverUsed')}</div>
        {k.hideAt && <div className={`text-xs ${mutedOnTint}`}>{t('apiKeys.hideOn', { date: day(k.hideAt) })}</div>}
      </div>
      {k.status === 'active' && <button className="min-h-11 rounded-lg px-3 py-1.5 text-sm text-red-700 transition hover:bg-red-500/10 sm:min-h-9 dark:text-red-400" onClick={() => onRevoke(k)} aria-label={t('apiKeys.revokeNamed', { name: k.name })}>{t('apiKeys.revoke')}</button>}
    </li>
  );
}
