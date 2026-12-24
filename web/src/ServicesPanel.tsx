import { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { confirmDialog, toast } from './dialogs';
import { Avatar, btn, fail, h3, inp } from './ui';
import { LOCALE, t, type PlainKey } from './texts';

// Reiter „Anbindungen“ in „Projekt verwalten“: Dienstkonten für andere Systeme (Schnittstelle v1). Nur die Projektleitung; je Anbindung Boards mit Rolle und höchstens ein Schlüssel.
type Svc = { id: string; name: string; color: number | null; createdAt: string; createdBy: string | null; boards: { id: string; name: string; role: 'viewer' | 'editor' }[];
  key: { id: string; prefix: string; expiresAt: string | null; canDelete: boolean; lastUsedAt: string | null; createdAt: string; expired: boolean } | null };
type Info = { enabled: boolean; max: number; items: Svc[] };
type Roles = Record<string, '' | 'viewer' | 'editor'>;
const muted = 'text-zinc-500 dark:text-zinc-400', mutedOnTint = 'text-zinc-600 dark:text-zinc-300';
const DAYS: [number, PlainKey][] = [[30, 'apiKeys.days30'], [90, 'apiKeys.days90'], [180, 'apiKeys.days180'], [365, 'apiKeys.year'], [0, 'apiKeys.unlimited']];
const day = (iso: string) => new Date(iso).toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' });
const soon = (k: Svc['key']) => !!k?.expiresAt && !k.expired && new Date(k.expiresAt).getTime() - Date.now() < 14 * 864e5;
const rolesOf = (s?: Svc): Roles => Object.fromEntries((s?.boards ?? []).map(b => [b.id, b.role]));
const boardsOf = (r: Roles) => Object.entries(r).filter(([, v]) => v).map(([boardId, role]) => ({ boardId, role }));
const label = 'mb-1 block text-xs font-medium ' + muted;
// rote Knöpfe auf der getönten Zeile (bg-black/5): red-700 statt red-600 aus danger, sonst unter 4,5:1
const dangerOnTint = 'min-h-11 rounded-lg px-3 py-1.5 text-sm text-red-700 transition hover:bg-red-500/10 sm:min-h-9 dark:text-red-300';

export function ServicesPanel({ projectId, boards }: { projectId: string; boards: { id: string; name: string }[] }) {
  const qc = useQueryClient(), uid = useId(), q = useQuery({ queryKey: ['services', projectId], queryFn: () => api<Info>(`/projects/${projectId}/services`) });
  const [name, setName] = useState(''), [roles, setRoles] = useState<Roles>({}), [busy, setBusy] = useState(false), [keyFor, setKeyFor] = useState<string | null>(null);
  const reload = () => { qc.invalidateQueries({ queryKey: ['services', projectId] }); qc.invalidateQueries({ queryKey: ['board'] }); };
  const info = q.data, full = !!info && info.items.length >= info.max;
  const create = async () => {
    if (busy || !name.trim()) return; setBusy(true);
    try { const r = await api<{ id: string }>(`/projects/${projectId}/services`, 'POST', { name: name.trim(), boards: boardsOf(roles) }); toast(t('services.createdToast', { name: name.trim() })); setName(''); setRoles({}); setKeyFor(r.id); reload(); }
    catch (e) { fail(e as Error); } finally { setBusy(false); }
  };
  return (
    <>
      <p className={`mt-1 text-sm ${muted}`}>{t('services.intro')}</p>
      {q.isError && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{t('services.loadError')}</p>}
      {info && !info.enabled && <p role="status" className="mt-3 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-200">{t('services.off')}</p>}
      {info?.enabled && <>
        <h3 className={h3}>{t('services.new')}</h3>
        {full ? <p className={`text-sm ${muted}`}>{t('services.full', { max: info.max })}</p> : (
          <form className="space-y-3" onSubmit={e => { e.preventDefault(); create(); }}>
            <div><label htmlFor={`${uid}-name`} className={label}>{t('services.name')}</label><input id={`${uid}-name`} className={inp} value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder={t('services.namePlaceholder')} /></div>
            <BoardRoles boards={boards} roles={roles} onChange={setRoles} />
            <button type="submit" disabled={busy || !name.trim()} className="min-h-11 rounded-xl bg-brand-600 px-4 text-sm font-medium text-white transition hover:bg-brand-700 disabled:opacity-50 sm:min-h-9">{t('services.create')}</button>
          </form>
        )}
      </>}
      <h3 className={h3}>{t('services.list', { n: info?.items.length ?? 0 })}</h3>
      <ul className="space-y-2">
        {info?.items.map(s => <ServiceRow key={s.id} s={s} boards={boards} enabled={info.enabled} openKey={keyFor === s.id} onKey={v => setKeyFor(v ? s.id : null)} reload={reload} />)}
        {info && info.items.length === 0 && <li className={`text-sm ${muted}`}>{t('services.none')}</li>}
        {!info && !q.isError && <li className={`text-sm ${muted}`}>{t('common.loading')}</li>}
      </ul>
      <p className={`mt-4 text-xs ${muted}`}>{t('services.hint')}</p>
    </>
  );
}

// Boards des Projekts mit Rolle („Kein Zugriff“, Betrachter, Bearbeiter)
function BoardRoles({ boards, roles, onChange }: { boards: { id: string; name: string }[]; roles: Roles; onChange: (r: Roles) => void }) {
  const uid = useId();
  if (!boards.length) return <p className={`text-sm ${muted}`}>{t('services.noBoards')}</p>;
  return (
    <fieldset>
      <legend className={label}>{t('services.boards')}</legend>
      <ul className="space-y-1.5">
        {boards.map(b => (
          <li key={b.id} className="flex items-center gap-3 text-sm">
            <label htmlFor={`${uid}-${b.id}`} className="min-w-0 flex-1 truncate">{b.name}</label>
            <select id={`${uid}-${b.id}`} className={`${inp} !w-auto`} value={roles[b.id] ?? ''} onChange={e => onChange({ ...roles, [b.id]: e.target.value as Roles[string] })}>
              <option value="">{t('services.noAccess')}</option><option value="viewer">{t('project.viewer')}</option><option value="editor">{t('project.editor')}</option>
            </select>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}

function ServiceRow({ s, boards, enabled, openKey, onKey, reload }: { s: Svc; boards: { id: string; name: string }[]; enabled: boolean; openKey: boolean; onKey: (open: boolean) => void; reload: () => void }) {
  const uid = useId(), [edit, setEdit] = useState(false), [name, setName] = useState(s.name), [roles, setRoles] = useState<Roles>(rolesOf(s));
  const [days, setDays] = useState(365), [canDelete, setCanDelete] = useState(false), [fresh, setFresh] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const k = s.key, warn = !k || k.expired || soon(k);
  const keyLine = !k ? t('services.noKey') : k.expired ? t('services.keyExpired', { prefix: k.prefix, date: day(k.expiresAt!) })
    : `${t('services.keyActive', { prefix: k.prefix })}${k.expiresAt ? t('apiKeys.expiresOn', { date: day(k.expiresAt) }) : t('apiKeys.noExpiry')}${k.canDelete ? t('apiKeys.mayDelete') : ''}`;
  const save = async () => {
    if (busy || !name.trim()) return; setBusy(true);
    try { await api(`/services/${s.id}`, 'PATCH', { name: name.trim(), boards: boardsOf(roles) }); setEdit(false); reload(); } catch (e) { fail(e as Error); } finally { setBusy(false); }
  };
  const makeKey = async () => {
    if (busy) return;
    if (k && !k.expired && !(await confirmDialog(t('services.replaceConfirm', { name: s.name }), { label: t('services.makeKey') }))) return;
    setBusy(true);
    try { const r = await api<{ key: string }>(`/services/${s.id}/key`, 'POST', { days: days || null, canDelete }); setFresh(r.key); onKey(false); reload(); } catch (e) { fail(e as Error); } finally { setBusy(false); }
  };
  const revoke = async () => {
    if (!(await confirmDialog(t('services.revokeConfirm', { name: s.name }), { label: t('services.revoke'), danger: true }))) return;
    api(`/services/${s.id}/key`, 'DELETE').then(() => { toast(t('services.revokedToast', { name: s.name })); setFresh(null); reload(); }).catch(e => { fail(e as Error); reload(); });
  };
  const remove = async () => {
    if (!(await confirmDialog(t('services.removeConfirm', { name: s.name }), { label: t('services.remove'), danger: true }))) return;
    api(`/services/${s.id}`, 'DELETE').then(() => { toast(t('services.removedToast', { name: s.name })); reload(); }).catch(e => { fail(e as Error); reload(); });
  };
  const copy = () => navigator.clipboard?.writeText(fresh!).then(() => toast(t('apiKeys.copied')), () => toast(t('apiKeys.copyFailed')));
  return (
    <li className="rounded-xl bg-black/5 p-3 text-sm dark:bg-white/5">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <Avatar name={s.name} id={s.id} color={s.color} size={30} service />
        <div className="min-w-0 flex-1 basis-48">
          <div className="truncate font-medium">{s.name}</div>
          <div className={`text-xs ${mutedOnTint}`}>{s.boards.length ? s.boards.map(b => `${b.name} (${t(b.role === 'editor' ? 'project.editor' : 'project.viewer')})`).join(' · ') : t('services.noBoardAccess')}</div>
          <div className={`text-xs ${warn ? 'text-amber-800 dark:text-amber-200' : mutedOnTint}`}>{keyLine}</div>
          {k && <div className={`text-xs ${mutedOnTint}`}>{k.lastUsedAt ? t('apiKeys.lastUsed', { date: day(k.lastUsedAt) }) : t('apiKeys.neverUsed')}</div>}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className={`${btn} min-h-11 sm:min-h-9`} aria-expanded={edit} onClick={() => { setEdit(!edit); setName(s.name); setRoles(rolesOf(s)); }} aria-label={t('services.editNamed', { name: s.name })}>{t('services.edit')}</button>
        {enabled && <button type="button" className={`${btn} min-h-11 sm:min-h-9`} aria-expanded={openKey} onClick={() => onKey(!openKey)} aria-label={t('services.newKeyNamed', { name: s.name })}>{t('services.newKey')}</button>}
        {k && !k.expired && <button type="button" className={dangerOnTint} onClick={revoke} aria-label={t('services.revokeNamed', { name: s.name })}>{t('services.revoke')}</button>}
        <button type="button" className={dangerOnTint} onClick={remove} aria-label={t('services.removeNamed', { name: s.name })}>{t('services.remove')}</button>
      </div>
      {edit && (
        <form className="mt-3 space-y-3" onSubmit={e => { e.preventDefault(); save(); }}>
          <div><label htmlFor={`${uid}-name`} className={label}>{t('services.name')}</label><input id={`${uid}-name`} className={inp} value={name} maxLength={60} onChange={e => setName(e.target.value)} /></div>
          <BoardRoles boards={boards} roles={roles} onChange={setRoles} />
          <div className="flex gap-2"><button type="submit" disabled={busy || !name.trim()} className={`${btn} min-h-11 sm:min-h-9`}>{t('services.save')}</button><button type="button" className={`${btn} min-h-11 sm:min-h-9`} onClick={() => setEdit(false)}>{t('common.cancel')}</button></div>
        </form>
      )}
      {openKey && (
        <form className="mt-3 space-y-3" onSubmit={e => { e.preventDefault(); makeKey(); }}>
          <div><label htmlFor={`${uid}-days`} className={label}>{t('apiKeys.validFor')}</label><select id={`${uid}-days`} className={inp} value={days} aria-describedby={`${uid}-days-hint`} onChange={e => setDays(Number(e.target.value))}>{DAYS.map(([d, l]) => <option key={d} value={d}>{t(l)}</option>)}</select></div>
          <p id={`${uid}-days-hint`} className={`text-xs ${muted}`}>{days === 0 ? t('services.unlimitedHint') : t('services.warnHint')}</p>
          <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-0"><input type="checkbox" className="h-4 w-4" checked={canDelete} onChange={e => setCanDelete(e.target.checked)} />{t('apiKeys.allowDelete')}</label>
          <button type="submit" disabled={busy} className="min-h-11 rounded-xl bg-brand-600 px-4 text-sm font-medium text-white transition hover:bg-brand-700 disabled:opacity-50 sm:min-h-9">{t('services.makeKey')}</button>
        </form>
      )}
      {fresh && (
        <div role="status" className="mt-3 rounded-xl bg-green-600/10 p-3 text-sm">
          <p className="font-medium">{t('services.keyCreated', { name: s.name })}</p>
          <div className="mt-2 flex gap-2"><input readOnly aria-label={t('apiKeys.newKey')} className={`${inp} font-mono`} value={fresh} onFocus={e => e.currentTarget.select()} /><button type="button" className={`${btn} min-h-11 shrink-0 sm:min-h-9`} onClick={copy}>{t('apiKeys.copy')}</button></div>
        </div>
      )}
    </li>
  );
}
