import { useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { confirmDialog } from './dialogs';
import { PersonField } from './PersonField';
import { Avatar, CloseBtn, Member, Modal, ROLES, ROLE_NAMES, closeSafely, danger, fail, h3, inp } from './ui';
import { t } from './texts';

// Personen im Board: aufnehmen, Rolle ändern und entfernen darf nur die Projektleitung; jede Person darf das Board selbst verlassen.
// Die Projektleitung steht ohne Eintrag in allen Boards ihres Projekts (Rolle „Projektleitung“, nicht änderbar, nicht entfernbar).
export function MembersDialog({ boardId, role, members, meId, projectId, onClose }: { boardId: string; role: string; members: Member[]; meId: string; projectId?: string | null; onClose: () => void }) {
  const qc = useQueryClient(), lead = role === 'lead';
  const reload = () => { qc.invalidateQueries({ queryKey: ['board', boardId] }); qc.invalidateQueries({ queryKey: ['project', projectId] }); };
  const run = (p: Promise<any>) => p.then(reload).catch(fail);
  return (
    <Modal onClose={onClose} label={t('common.members')}>
      <div className="flex items-center justify-between"><h2 className="text-xl font-semibold">{t('common.members')}</h2><CloseBtn onClick={() => closeSafely(onClose)} /></div>
      {lead && <>
        <h3 className={h3}>{t('members.add')}</h3>
        <PersonField url={q => `/boards/${boardId}/member-suggestions?q=${encodeURIComponent(q)}`} roles={Object.entries(ROLES).map(([k, v]) => [k, t(v)])} defaultRole="editor"
          onSubmit={async p => { try { await api(`/boards/${boardId}/members`, 'POST', p); reload(); return true; } catch (e) { fail(e as Error); return false; } }} />
      </>}
      <h3 className={h3}>{t('members.count', { n: members.length })}</h3>
      <ul className="space-y-2 sm:min-h-72">
        {members.map(m => (
          <li key={m.userId} className="flex items-center gap-3 text-sm">
            <Avatar name={m.name} id={m.userId} color={m.color} photo={m.avatar} size={30} service={m.service} />
            <div className="min-w-0 flex-1"><div className="truncate font-medium">{m.name}{m.userId === meId && ` ${t('common.meMark')}`}</div>{m.email && <div className="truncate text-xs text-zinc-500 dark:text-zinc-400">{m.email}</div>}</div>
            {m.service
              ? <span className="shrink-0 px-1 text-xs text-zinc-600 dark:text-zinc-300">{t('members.serviceRole', { role: ROLE_NAMES[m.role] ? t(ROLE_NAMES[m.role]) : m.role })}</span>
              : m.role === 'lead'
              ? <span className="shrink-0 px-1 text-xs font-medium text-zinc-600 dark:text-zinc-300">{t(ROLE_NAMES.lead)}</span>
              : lead
                ? <select aria-label={t('members.roleOf', { name: m.name })} value={m.role} onChange={e => run(api(`/boards/${boardId}/members/${m.userId}`, 'PATCH', { role: e.target.value }))} className={`${inp} !w-auto`}>
                    {Object.entries(ROLES).map(([k, v]) => <option key={k} value={k}>{t(v)}</option>)}
                  </select>
                : <span className="shrink-0 px-1 text-xs text-zinc-600 dark:text-zinc-300">{ROLE_NAMES[m.role] ? t(ROLE_NAMES[m.role]) : m.role}</span>}
            {!m.service && m.role !== 'lead' && (lead || m.userId === meId) && <button className={danger} onClick={async () => (await confirmDialog(m.userId === meId ? t('members.leaveConfirm') : t('members.removeConfirm', { name: m.name }), { label: m.userId === meId ? t('members.leave') : t('members.remove') })) && run(api(`/boards/${boardId}/members/${m.userId}`, 'DELETE'))}>{m.userId === meId ? t('members.leave') : t('members.remove')}</button>}
          </li>
        ))}
      </ul>
      {!lead && <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">{t('members.leadOnly')}</p>}
      {members.some(m => m.service) && <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">{t('members.serviceHint')}</p>}
    </Modal>
  );
}
