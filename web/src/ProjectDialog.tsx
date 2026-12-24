import { KeyboardEvent as RKeyboardEvent, useEffect, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { BoardIcon } from './BoardIcon';
import { confirmDialog, toast } from './dialogs';
import { PersonField } from './PersonField';
import { useSync } from './offline';
import { Project, ProjectLead, ProjectPerson, Storage, useProject, useProjects } from './projects';
import { iosApp } from './upload';
import { ImportDialog } from './ImportDialog';
import { ServicesPanel } from './ServicesPanel';
import { AddInput, AddItem, Avatar, CloseBtn, Ico, Modal, btn, closeSafely, danger, fail, h3, inp, tabCls } from './ui';
import { LOCALE, t, tx, type PlainKey } from './texts';

type Tab = 'boards' | 'people' | 'leads' | 'services' | 'settings';
const muted = 'text-zinc-500 dark:text-zinc-400', mutedOnTint = 'text-zinc-600 dark:text-zinc-300'; // auf getönten Flächen (bg-black/5, bg-red-500/5) reicht zinc-500 nicht für 4,5:1
// Größen wie im Server: 1 GB = 1024³ Byte, unter 1 GB in MB
const size = (n: number) => n < 1024 ** 3 ? `${Math.round(n / 1024 ** 2).toLocaleString(LOCALE)} MB` : `${(n / 1024 ** 3).toLocaleString(LOCALE, { maximumFractionDigits: 1 })} GB`;
const ROLE_SHORT: Record<string, PlainKey> = { editor: 'project.editor', viewer: 'project.viewer' };
const boardsText = (bs: { name: string }[]) => t('project.boardsText', { n: bs.length, names: bs.map(b => b.name).join(', ') });

// „Projekt verwalten“: Einstellungen, Boards, Leitung, Mitglieder (wer in welchem Board ist). Für die Projektleitung; Administratoren sehen dieselbe Struktur ohne Änderungsrechte
// (nur Namen der Boards, keine Inhalte) und ernennen bei einem verwaisten Projekt eine neue Leitung.
export function ProjectDialog({ projectId, meId, reports, onClose, onOpenBoard, onCreateBoard }: { projectId: string; meId: string; reports: boolean; onClose: () => void; onOpenBoard: (id: string) => void; onCreateBoard: (name: string, projectId: string) => void }) {
  const qc = useQueryClient(), uid = useId(), q = useProject(projectId), p = q.data;
  const [tabState, setTab] = useState<Tab | null>(null), [name, setName] = useState<string | null>(null);
  const [expFiles, setExpFiles] = useState(true), [expHistory, setExpHistory] = useState(false), online = useSync(s => s.online);
  const reload = () => { qc.invalidateQueries({ queryKey: ['project', projectId] }); qc.invalidateQueries({ queryKey: ['projects'] }); qc.invalidateQueries({ queryKey: ['boards'] }); };
  const run = (x: Promise<unknown>) => x.then(reload).catch(e => { fail(e as Error); reload(); });
  const manager = !!p && (p.lead || p.admin), apiV1 = !!useQuery<any>({ queryKey: ['me'], queryFn: () => api('/me') }).data?.apiV1; // Anbindungen nur mit Schnittstelle v1
  const tabs: [Tab, PlainKey][] = !p ? [] : p.lead ? [['settings', 'project.settings'], ['boards', 'common.boards'], ['leads', 'project.lead'], ['people', 'common.members'], ...(apiV1 ? [['services', 'services.tab'] as [Tab, PlainKey]] : [])] : p.admin ? [['boards', 'common.boards'], ['leads', 'project.lead'], ['people', 'common.members']] : [['boards', 'common.boards']];
  // Öffnet mit dem ersten Reiter; Administratoren landen bei einem verwaisten Projekt gleich im Reiter Leitung
  const tab: Tab = tabs.some(x => x[0] === tabState) ? tabState! : p && !p.lead && p.admin && p.orphaned ? 'leads' : tabs[0]?.[0] ?? 'boards';
  // Startreiter festhalten: ändern sich die Rechte im offenen Dialog (z. B. Administrator ernennt sich selbst), springt der Reiter nicht
  useEffect(() => { if (p && tabState === null) setTab(tab); }, [p, tabState, tab]);
  const onTabKey = (e: RKeyboardEvent) => {
    const i = tabs.findIndex(x => x[0] === tab), d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return;
    e.preventDefault(); const k = tabs[(i + d + tabs.length) % tabs.length][0]; setTab(k); document.getElementById(`${uid}-tab-${k}`)?.focus();
  };
  if (!p) return <Modal onClose={onClose} label={t('common.manageProject')}><p className={muted}>{q.isError ? t('project.gone') : t('common.loading')}</p></Modal>;
  const saveName = () => { const n = (name ?? p.name).trim(); setName(null); if (n && n !== p.name) run(api(`/projects/${projectId}`, 'PATCH', { name: n })); };
  // Zeiterfassung ein/aus; laufende Timer beendet der Server beim Ausschalten (vorher Rückfrage mit der Zahl). Danach alle Boards neu laden (Karten ohne Zeiten)
  const setTime = async (on: boolean) => {
    const n = p.runningTimers;
    if (!on && n && !(await confirmDialog(t('project.timeOffConfirm', { name: p.name, n }), { label: t('project.timeOff') }))) return;
    await run(api(`/projects/${projectId}`, 'PATCH', { timeTracking: on })); qc.invalidateQueries({ queryKey: ['board'] });
  };
  const activeLeads = p.leads.filter(l => l.active).length, canAppoint = p.lead || (p.admin && p.orphaned);
  // Export: erst prüfen (läuft schon einer, Grenze je Stunde), dann als normaler Download (Fortschritt im Browser); in der iPhone-App im Browserfenster, sonst verließe sie die App
  const startExport = async () => {
    try { await api(`/projects/${projectId}/export/check`); } catch (e) { fail(e as Error); return; }
    const a = document.createElement('a'); a.href = `/api/projects/${projectId}/export?attachments=${expFiles ? 1 : 0}&history=${expHistory ? 1 : 0}`;
    if (iosApp()) a.target = '_blank'; else a.download = '';
    document.body.append(a); a.click(); a.remove(); toast(t('project.exportStarted'));
  };

  const removePerson = async (m: ProjectPerson) => {
    const text = t('project.removePersonConfirm', { name: m.name, project: p.name, boards: boardsText(m.boards) });
    if (await confirmDialog(text, { label: t('project.removePerson') })) await run(api(`/projects/${projectId}/people/${m.userId}`, 'DELETE'));
  };
  const removeLead = async (l: ProjectLead) => {
    const mine = l.userId === meId;
    const text = mine ? t('project.giveUpConfirm', { project: p.name }) : t('project.revokeConfirm', { name: l.name, project: p.name });
    if (await confirmDialog(text, { label: mine ? t('project.giveUp') : t('project.revoke') })) { await run(api(`/projects/${projectId}/leads/${l.userId}`, 'DELETE')); if (mine) onClose(); }
  };

  return (
    <Modal onClose={onClose} label={manager ? t('common.manageProject') : t('project.boardsInProject')} scrollKey={tab} head={<>
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0"><h2 className="truncate text-xl font-semibold">{manager ? t('common.manageProject') : t('project.boardsInProject')}</h2><p className={`truncate text-sm ${muted}`}>{p.name}</p></div>
          <CloseBtn onClick={() => closeSafely(onClose)} />
        </div>
        <div role="tablist" aria-label={t('account.tabs')} className="-mx-1 mt-4 flex gap-1 overflow-x-auto px-1 [scrollbar-width:none]" onKeyDown={onTabKey}>
          {tabs.map(([k, label]) => (
            <button key={k} role="tab" id={`${uid}-tab-${k}`} aria-selected={tab === k} aria-controls={`${uid}-panel`} tabIndex={tab === k ? 0 : -1} onClick={() => setTab(k)}
              className={tabCls(tab === k)}>{t(label)}</button>
          ))}
        </div>
      </>}>
      <div role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-tab-${tab}`} className={`pt-2 ${tab === 'leads' && canAppoint ? 'sm:min-h-[26rem]' : ''}`}>{/* Mindesthöhe: die Vorschlagsliste ragt sonst bei wenigen Personen über den Dialogrand und wird abgeschnitten */}
        {tab === 'boards' && <>
          <h3 className={h3}>{t('project.boards', { n: p.boards.length })}</h3>
          <ul className="space-y-1">
            {p.boards.map(b => (
              <li key={b.id}>{p.lead || !p.admin
                ? <button onClick={() => { onClose(); onOpenBoard(b.id); }} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-2 text-left text-sm hover:bg-black/5 dark:hover:bg-white/10"><BoardIcon icon={b.icon} name={b.name} tint={b.iconBg} size={28} /><span className="min-w-0 flex-1 truncate">{b.name}</span><Ico n="chevronRight" size={16} /></button>
                : <div className="flex min-h-11 items-center gap-3 px-2 text-sm"><BoardIcon icon={b.icon} name={b.name} tint={b.iconBg} size={28} /><span className="min-w-0 flex-1 truncate">{b.name}</span></div>}</li>
            ))}
            {p.boards.length === 0 && <li className={`px-2 py-1 text-sm ${muted}`}>{t('project.noBoard')}</li>}
          </ul>
          {!p.lead && p.admin && p.boards.length > 0 && <p className={`mt-2 px-2 text-xs ${muted}`}>{t('project.adminNamesOnly')}</p>}
          {p.canCreateBoards && <div className="mt-3"><AddItem label={t('project.addBoard')} placeholder={t('project.boardName')} onSubmit={n => onCreateBoard(n, projectId)} /></div>}
          {p.lead && <div className={`mt-3 space-y-1 px-2 text-xs ${muted}`}><p>{t('project.peopleViaMembers')}</p><p>{t('project.leadsEverywhere')}</p></div>}
        </>}

        {tab === 'people' && <>
          <h3 className={h3}>{t('project.peopleInBoards', { n: p.people.length })}</h3>
          <ul className="space-y-2">
            {p.people.map(m => (
              <li key={m.userId} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <Avatar name={m.name} id={m.userId} color={m.color} photo={m.avatar} size={30} />
                <div className="min-w-0 flex-1 basis-40">
                  <div className="truncate font-medium">{m.name}{m.userId === meId && ` ${t('common.meMark')}`}</div>
                  <div className={`text-xs ${muted}`}>{m.boards.map(b => `${b.name} (${ROLE_SHORT[b.role] ? t(ROLE_SHORT[b.role]) : b.role})`).join(' · ')}</div>
                </div>
                {p.lead && <button className={danger} aria-label={t('project.removePersonNamed', { name: m.name })} onClick={() => removePerson(m)}>{t('project.removePerson')}</button>}
              </li>
            ))}
            {p.people.length === 0 && <li className={`text-sm ${muted}`}>{t('project.noPeople')}</li>}
          </ul>
          <p className={`mt-4 text-xs ${muted}`}>{t('project.whoBelongs')}</p>
        </>}

        {tab === 'leads' && <>
          {p.orphaned && <p role="status" className="mt-3 rounded-xl bg-amber-500/10 p-3 text-sm text-amber-900 dark:text-amber-100">{t('project.orphaned')}{canAppoint ? ` ${t('project.orphanedAppoint')}` : ''}</p>}
          {canAppoint && <>
            <h3 className={h3}>{t('project.appointTitle')}</h3>
            <PersonField url={s => `/projects/${projectId}/lead-suggestions?q=${encodeURIComponent(s)}`} submitLabel={t('project.appoint')}
              emptyHint={t('project.appointEmpty')}
              onSubmit={async b => { try { await api(`/projects/${projectId}/leads`, 'POST', b); reload(); return true; } catch (e) { fail(e as Error); return false; } }} />
          </>}
          <h3 className={h3}>{t('project.leads', { n: p.leads.length })}</h3>
          <ul className="space-y-2">
            {p.leads.map(l => {
              const last = l.active && activeLeads < 2;
              return (
                <li key={l.userId} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <Avatar name={l.name} id={l.userId} color={l.color} photo={l.avatar} size={30} />
                  <div className="min-w-0 flex-1 basis-40">
                    <div className="truncate font-medium">{l.name}{l.userId === meId && ` ${t('common.meMark')}`}</div>
                    {(p.lead || p.admin) && <div className={`truncate text-xs ${muted}`}>{l.email ?? t('project.noEmail')}</div>}
                    {!l.active && <div className="text-xs text-amber-800 dark:text-amber-200">{t('project.dormant')}</div>}
                  </div>
                  {(p.lead || (l.userId === meId)) && <button className={danger} disabled={last} title={last ? t('project.lastLead') : undefined}
                    aria-label={l.userId === meId ? t('project.giveUpLabel') : t('project.revokeNamed', { name: l.name })} onClick={() => removeLead(l)}>{l.userId === meId ? t('project.giveUp') : t('project.revoke')}</button>}
                </li>
              );
            })}
          </ul>
          <p className={`mt-4 text-xs ${muted}`}>{t('project.leadHint')}{!p.lead && p.admin ? ` ${t('project.leadHintAdmin')}` : ''}</p>
        </>}

        {tab === 'services' && p.lead && <ServicesPanel projectId={projectId} boards={p.boards} />}

        {tab === 'settings' && p.lead && <>
          <h3 className={h3}>{t('project.name')}</h3>
          <input aria-label={t('project.projectName')} value={name ?? p.name} onChange={e => setName(e.target.value)} onBlur={saveName} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setName(null); }} maxLength={100} className={inp} />
          <h3 className={h3}>{t('project.timeTracking')}</h3>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-9"><input type="checkbox" checked={p.timeTracking} onChange={e => setTime(e.target.checked)} aria-describedby={`${uid}-time`} />{t('project.useTime')}</label>
          <p id={`${uid}-time`} className={`mt-1 text-sm ${muted}`}>{t('project.timeHint')}</p>
          {p.timeTracking && reports && <>{/* nur mit eingeschalteter Zeitauswertung (TIME_REPORTS) */}
            <label className="mt-3 flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-9"><input type="checkbox" checked={p.reportPeople} onChange={e => run(api(`/projects/${projectId}`, 'PATCH', { reportPeople: e.target.checked })).then(() => qc.invalidateQueries({ queryKey: ['me'] }))} aria-describedby={`${uid}-people`} />{t('project.reportPeople')}</label>
            <p id={`${uid}-people`} className={`mt-1 text-sm ${muted}`}>{t('project.reportPeopleHint')}</p>
          </>}
          <h3 className={h3}>{t('project.exportTitle')}</h3>
          <p className={`text-sm ${muted}`}>{t('project.exportText')}</p>
          <p className={`mt-1 text-sm ${muted}`}>{t('project.exportPrivacy')}</p>
          <label className="mt-2 flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-9"><input type="checkbox" checked={expFiles} onChange={e => setExpFiles(e.target.checked)} />{p.exportBytes ? t('project.exportFiles', { size: p.exportBytes < 1024 ** 2 ? t('project.underOneMb') : size(p.exportBytes) }) : t('project.exportFilesNone')}</label>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-9"><input type="checkbox" checked={expHistory} onChange={e => setExpHistory(e.target.checked)} />{t('project.exportHistory')}</label>
          <button type="button" className={`${btn} mt-2 min-h-11 sm:min-h-9`} disabled={!online} aria-describedby={online ? undefined : `${uid}-exp-off`} onClick={startExport}>{t('project.exportStart')}</button>
          {!online && <p id={`${uid}-exp-off`} className="mt-1 text-sm text-amber-800 dark:text-amber-200">{t('project.exportOffline')}</p>}
          <div className="mt-6 rounded-2xl border border-red-300/60 bg-red-500/5 p-4 dark:border-red-400/30">
            <h3 className="text-sm font-semibold text-red-700 dark:text-red-300">{t('project.danger')}</h3>
            <p className={`mt-1 text-sm ${mutedOnTint}`}>{p.boards.length ? t('project.hasBoards', { n: p.boards.length }) : t('project.canDelete')}</p>
            <button disabled={p.boards.length > 0} className="mt-3 min-h-11 rounded-lg border border-red-500/40 px-3 text-sm text-red-700 transition hover:bg-red-600 hover:text-white disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-red-700 dark:text-red-400 sm:min-h-0 sm:py-1.5" onClick={async () => { if (await confirmDialog(t('project.deleteConfirm', { name: p.name }))) { try { await api(`/projects/${projectId}`, 'DELETE'); reload(); toast(t('project.deleted')); onClose(); } catch (e) { fail(e as Error); } } }}>{t('project.delete')}</button>
          </div>
        </>}
      </div>
    </Modal>
  );
}

// „Projekte“: für die Projektleitung die eigenen Projekte (anlegen, verwalten), für Administratoren alle (nur Struktur, keine Karteninhalte; verwaiste Projekte retten)
export function ProjectsDialog({ meId, canLead, isAdmin, reports, onClose, onOpenBoard, onCreateBoard, onCreateProject }: { meId: string; canLead: boolean; isAdmin: boolean; reports: boolean; onClose: () => void; onOpenBoard: (id: string) => void; onCreateBoard: (name: string, projectId: string) => void; onCreateProject: (name: string) => void }) {
  const q = useProjects(), [open, setOpen] = useState<string | null>(null), [restore, setRestore] = useState(false);
  if (restore) return <ImportDialog onClose={() => setRestore(false)} onDone={id => { setRestore(false); setOpen(id); }} />;
  if (open) return <ProjectDialog projectId={open} meId={meId} reports={reports} onClose={() => setOpen(null)} onOpenBoard={id => { setOpen(null); onClose(); onOpenBoard(id); }} onCreateBoard={onCreateBoard} />;
  const list: Project[] = (q.data ?? []).filter(pr => isAdmin || pr.lead); // Administratoren sehen alle Projekte, Projektleiter die, die sie leiten
  const low = list.find(pr => pr.storage?.diskLow)?.storage;
  return (
    <Modal onClose={onClose} label={t('common.projects')}>
      <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-semibold">{t('common.projects')}</h2><CloseBtn onClick={() => closeSafely(onClose)} /></div>
      {isAdmin ? <>
        <p className={`mt-1 text-sm ${muted}`}>{t('project.adminIntro')}</p>
        <p className={`mt-2 text-sm ${muted}`}>{t('project.adminNoContent')}</p>
      </> : <p className={`mt-1 text-sm ${muted}`}>{t('project.leadIntro')}</p>}
      {canLead && <div className="mt-4 max-w-sm"><AddInput placeholder={t('home.newProject')} onSubmit={onCreateProject} /></div>}
      {canLead && <button type="button" className={`${btn} mt-2 min-h-11 sm:min-h-9`} onClick={() => setRestore(true)}>{t('restore.open')}</button>}
      {low && <p role="status" className="mt-4 rounded-xl bg-amber-500/15 px-3 py-2.5 text-sm text-amber-900 dark:text-amber-200">{tx('project.diskLow', { head: <strong className="font-semibold">{t('project.diskLowHead')}</strong>, free: size(low.free ?? 0), action: isAdmin ? tx('project.diskLowAdmin', { setting: <code>UPLOAD_MIN_FREE_MB</code> }) : t('project.diskLowLead') })}</p>}
      <h3 className={h3}>{t('project.projects', { n: list.length })}</h3>
      <ul className="space-y-2">
        {list.map(pr => (
          <li key={pr.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-black/5 p-3 text-sm dark:bg-white/5">
            <div className="min-w-0 flex-1 basis-48">
              <div className="truncate font-medium">{pr.name}</div>
              <div className={`text-xs ${mutedOnTint}`}>{t('project.people', { n: pr.memberCount })} · {t('project.boards', { n: pr.boardCount })} · {t('project.timeState', { state: t(pr.timeTracking ? 'project.on' : 'project.off') })}</div>
              <div className={`text-xs ${pr.leads.length ? mutedOnTint : 'text-amber-800 dark:text-amber-200'}`}>{pr.leads.length ? t('project.leadList', { names: pr.leads.join(', ') }) : t('project.noLead')}</div>
              {pr.storage && <StorageLine s={pr.storage} name={pr.name} />}
            </div>
            <button className={`${btn} min-h-11 sm:min-h-9`} onClick={() => setOpen(pr.id)} aria-label={pr.lead ? t('project.manageNamed', { name: pr.name }) : pr.orphaned ? t('project.appointNamed', { name: pr.name }) : t('project.viewNamed', { name: pr.name })}>{pr.lead ? t('project.manage') : pr.orphaned ? t('project.appointTitle') : t('project.view')}</button>
          </li>
        ))}
        {list.length === 0 && <li className={`text-sm ${muted}`}>{t('project.none')}</li>}
      </ul>
    </Modal>
  );
}

// Speicher eines Projekts in der Übersicht: Anteil am Kontingent als Balken; rot ab 90 % des Kontingents, sonst Bernstein, wenn der Server knapper ist
function StorageLine({ s, name }: { s: Storage; name: string }) {
  const share = s.quota ? Math.min(1, s.used / s.quota) : 0, full = !!s.quota && share >= 0.9, warn = full || s.diskLow;
  const tone = full ? 'text-red-700 dark:text-red-300' : s.diskLow ? 'text-amber-800 dark:text-amber-200' : mutedOnTint;
  const free = s.free === null ? '' : `${t(warn ? 'project.freeOnly' : 'project.free', { size: size(s.free) })}${s.diskLow && !full ? t('project.serverFull') : ''}`;
  return (
    <div className="mt-1.5 max-w-sm">
      <div className={`text-xs ${tone}`}>{s.quota ? t('project.usedOf', { used: size(s.used), quota: size(s.quota) }) : t('project.used', { used: size(s.used) })}{free}</div>
      {!!s.quota && <div role="meter" aria-label={t('project.meter', { name })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-valuetext={t('project.meterText', { n: Math.round(share * 100) })} className="mt-1 h-1.5 overflow-hidden rounded-full bg-black/10 dark:bg-white/15">
        <div className={`h-full rounded-full ${full ? 'bg-red-600' : s.diskLow ? 'bg-amber-600' : 'bg-brand-600'}`} style={{ width: `${share * 100}%` }} />
      </div>}
    </div>
  );
}
