import { DialogHost, toast } from './dialogs';
import { ErrorBoundary } from './ErrorBoundary';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { fail } from './ui';
import { claimDevice, useSync } from './offline';
import { warmBoard } from './warm';
import { AccountDialog } from './AccountDialog';
import { ShareDialog, dropShared } from './ShareDialog';
import { ProjectDialog, ProjectsDialog } from './ProjectDialog';
import { TimeReport } from './TimeReport';
import { useProjects } from './projects';
import { fromPath, IOS_APP_START, isShare, isTimes, linkedCard, useUI } from './nav';
import { BoardView } from './BoardView';
import { MenuProps, TimesMenu } from './MainMenu';
import { Home } from './Home';
import { ShortcutsDialog } from './ShortcutsDialog';
import { onHelpKey, useShortcuts } from './shortcuts';
import { adoptLang, t } from './texts';
import { SearchDialog, onSearchKey, useSearch } from './Search';

// Rahmen der App: Anmeldeseite, sonst Board, Zeiten oder Startseite mit den Dialogen auf oberster Ebene.
// Bereiche: nav.ts (Adresse ↔ Ansicht), BoardView.tsx (Board), BoardList.tsx (Listen), BoardCard.tsx (Karten), BoardFilter.tsx (Filter), boardDnd.ts (Ziehen), boardCtx.ts, MainMenu.tsx (Hauptmenü), Home.tsx (Startseite)
function SyncBadge() {
  const { online, pending, syncing, failed } = useSync();
  const msg = failed ? t('sync.failed', { n: failed })
    : !online ? `${t('sync.offline')}${pending ? ` · ${t('sync.waiting', { n: pending })}` : ''}`
    : syncing || pending ? t('sync.syncing') : null;
  if (!msg) return null;
  return (
    <div role="status" className={`fixed bottom-4 left-1/2 z-[70] flex max-w-[92vw] -translate-x-1/2 items-center gap-2 rounded-full px-4 py-2 text-sm shadow-xl ${failed ? 'bg-red-600 text-white' : 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'}`}>
      <span className={`h-2 w-2 shrink-0 rounded-full ${failed ? 'bg-white' : !online ? 'bg-amber-400' : 'animate-pulse bg-sky-400'}`} />{msg}
      {failed > 0 && <button className="ml-1 underline" onClick={() => useSync.setState({ failed: 0 })}>{t('common.dismiss')}</button>}
    </div>
  );
}

export default function App() {
  const qc = useQueryClient(), { boardId, share, times, open } = useUI();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api('/me') });
  const boards = useQuery({ queryKey: ['boards'], queryFn: () => api('/boards'), enabled: !!me.data });
  const projects = useProjects(!!me.data);
  const keysHelp = useShortcuts(s => s.open), search = useSearch(s => s.open);
  const [dlg, setDlg] = useState<{ k: 'project'; id: string } | { k: 'projects' } | { k: 'account'; tab?: 'notify' | 'calendar' } | null>(null);
  const create_ = useMutation({ mutationFn: (v: { name: string; projectId: string }) => api('/boards', 'POST', v), onSuccess: b => { qc.invalidateQueries({ queryKey: ['boards'] }); qc.invalidateQueries({ queryKey: ['projects'] }); open(b.id); }, onError: fail });
  const createProject_ = useMutation({ mutationFn: (name: string) => api('/projects', 'POST', { name }), onSuccess: pr => { qc.invalidateQueries({ queryKey: ['projects'] }); setDlg({ k: 'project', id: pr.id }); toast(t('home.projectCreated')); }, onError: fail });
  useEffect(() => { const f = () => qc.setQueryData(['me'], null); addEventListener('pinak:unauth', f); return () => removeEventListener('pinak:unauth', f); }, []);
  useEffect(() => { if (me.data?.id) claimDevice(me.data.id); }, [me.data?.id]);
  useEffect(() => { if (me.data?.id) adoptLang(me.data); }, [me.data?.id, me.data?.lang, me.data?.defaultLang]); // Sprache aus dem Konto (auf einem anderen Gerät gewählt: Neuladen in der neuen Sprache)
  useEffect(() => { if (!me.data) return; addEventListener('keydown', onHelpKey); addEventListener('keydown', onSearchKey); return () => { removeEventListener('keydown', onHelpKey); removeEventListener('keydown', onSearchKey); }; }, [!!me.data]); // Tasten ? (Übersicht der Tastenkürzel) und S (Suche)
  useEffect(() => { boards.data?.forEach((b: any) => warmBoard(b.id)); }, [boards.data]); // alle Boards für die Offline-Nutzung vorladen
  useEffect(() => { // Zeitauswertung ausgeschaltet (TIME_REPORTS): /zeiten öffnet die Startseite
    if (times && me.data && !me.data.timeReports) { history.replaceState(history.state, '', '/'); useUI.setState({ times: false }); }
  }, [times, me.data]);
  // beim ersten Aufruf ohne Board-Link (iOS-App: auch mit, siehe IOS_APP_START) das Standard-Board öffnen, ohne Standard-Board die Startseite: sofort aus dem Gerätespeicher, danach einmal mit dem frischen Stand des Servers abgleichen
  // (auf einem anderen Gerät geändert oder entfernt), solange die Ansicht noch die vom Start ist
  const bootRef = useRef<{ opened: string | null; checked: boolean } | null>(null);
  useEffect(() => {
    if (!me.data || !boards.data) return;
    const ui = useUI.getState(), want = () => { const d = me.data.defaultBoard; return d && boards.data.some((b: any) => b.id === d) ? d : null; };
    if (!bootRef.current) {
      if (ui.share || ui.times || (ui.boardId && !IOS_APP_START)) { bootRef.current = { opened: null, checked: true }; return; }
      const d = want(); bootRef.current = { opened: d, checked: false }; if (d !== ui.boardId) open(d, true);
    }
    const s = bootRef.current;
    if (s.checked || !me.isFetchedAfterMount || !boards.isFetchedAfterMount || me.isFetching || boards.isFetching) return;
    s.checked = true;
    const d = want();
    if (d !== s.opened && ui.boardId === s.opened && !ui.share && !ui.times && !ui.card) open(d, true);
  }, [me.data, boards.data, me.isFetchedAfterMount, boards.isFetchedAfterMount, me.isFetching, boards.isFetching]);
  if (me.isLoading) return null;
  const menuProps: MenuProps | null = me.data ? {
    boards: boards.data ?? [], projects: projects.data ?? [], boardId, me: me.data, open,
    onCreate: (name, projectId) => create_.mutate({ name, projectId }), onCreateProject: n => createProject_.mutate(n), onManage: id => setDlg({ k: 'project', id }), onProjects: () => setDlg({ k: 'projects' }), onAccount: tab => setDlg({ k: 'account', tab }),
  } : null;
  const makeBoard = (name: string, projectId: string) => { setDlg(null); create_.mutate({ name, projectId }); };
  if (!me.data) return (
    <main className="login grid min-h-screen place-items-center p-4">
      <div className="login-blob login-b1" aria-hidden="true" /><div className="login-blob login-b2" aria-hidden="true" /><div className="login-blob login-b3" aria-hidden="true" />
      {[['m1', 'st', 's', 's'], ['m2', 'sti', 'sit', 's'], ['m3', 'si', 'sti']].map(([k, ...cols]) => <div key={k} className={`login-mini login-${k}`} aria-hidden="true">{cols.map((c, i) => <div key={i}>{[...c].map((x, j) => <i key={j} className={x === 'i' ? '' : x} />)}</div>)}</div>)}
      <div className="login-card relative w-full max-w-sm rounded-3xl bg-white/70 p-10 text-center shadow-xl ring-1 ring-black/5 backdrop-blur-xl dark:bg-zinc-900/70 dark:ring-white/10">
        <img src="/icon-192.png" alt="" width={56} height={56} className="mx-auto mb-5 h-14 w-14 rounded-2xl shadow-lg shadow-brand-600/40" />
        <h1 className="text-4xl font-bold tracking-tight">Pinak</h1>
        <p className="mt-2 text-zinc-500 dark:text-zinc-400">{t('login.tagline')}</p>
        {!navigator.onLine && <p className="mt-3 text-sm text-amber-700 dark:text-amber-400">{t('login.offline')}</p>}
        <a href={`/auth/login${fromPath() || isShare() || isTimes() ? `?next=${encodeURIComponent(location.pathname + (linkedCard() ? `?karte=${linkedCard()}` : isTimes() ? location.search : ''))}` : ''}`} className="mt-6 inline-flex items-center gap-2.5 rounded-xl bg-brand-600 px-6 py-3 font-medium text-white shadow-lg shadow-brand-600/30 transition hover:-translate-y-px hover:bg-brand-700"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /><path d="M9 12l2 2 4-4" /></svg>{t('login.button')}</a>
        <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">{t('login.hint')}</p>
      </div>
    </main>
  );
  return (
    <div className="flex h-dvh">
      <main className="min-w-0 flex-1"><ErrorBoundary key={boardId ?? (times ? 'times' : 'home')} area="view" onHome={boardId || times ? () => open(null) : undefined}>{boardId ? <BoardView key={boardId} id={boardId} meId={me.data.id} menu={menuProps!} />
        : times && me.data.timeViews ? <TimeReport header={<TimesMenu {...menuProps!} />} me={me.data} views={me.data.timeViews} onOpenCard={(b, c) => { useUI.setState({ card: c }); open(b); }} />
        : <Home {...menuProps!} />}</ErrorBoundary></main>
      <SyncBadge />
      {dlg?.k === 'project' && <ProjectDialog projectId={dlg.id} meId={me.data.id} reports={!!me.data.timeReports} onClose={() => setDlg(null)} onOpenBoard={bid => open(bid)} onCreateBoard={makeBoard} />}
      {share && <ShareDialog boards={boards.data} defaultBoard={me.data.defaultBoard} onDone={(b, c) => { useUI.setState({ card: c }); open(b, true); }} onClose={() => { dropShared(); history.replaceState(null, '', '/'); useUI.setState({ share: false }); }} />}
      {dlg?.k === 'account' && <AccountDialog me={me.data} tab={dlg.tab} onClose={() => setDlg(null)} />}
      {dlg?.k === 'projects' && <ProjectsDialog meId={me.data.id} canLead={!!me.data.canLead} isAdmin={!!me.data.isAdmin} reports={!!me.data.timeReports} onClose={() => setDlg(null)} onOpenBoard={bid => open(bid)} onCreateBoard={makeBoard} onCreateProject={n => createProject_.mutate(n)} />}
      {keysHelp && <ShortcutsDialog />}
      {search && <SearchDialog />}
      <DialogHost />
    </div>
  );
}
