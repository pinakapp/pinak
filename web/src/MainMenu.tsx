// Hauptmenü (Boards, Benachrichtigungen, Zeiten, Projekte, Konto, Abmelden) und gemeinsame Bausteine für die Startseite
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { confirmDialog } from './dialogs';
import { api } from './api';
import { Avatar, Ico, fail, useMedia } from './ui';
import { useShortcuts } from './shortcuts';
import { useTheme } from './theme';
import { useBackLayer } from './layers';
import { Inbox, OpenNote, useUnread } from './Inbox';
import { disablePush, usePushWatch } from './push';
import { jumpTo } from './Comments';
import { BoardIcon } from './BoardIcon';
import { useSync, wipe } from './offline';
import { TimeViews } from './TimeReport';
import { Project } from './projects';
import { useUI } from './nav';
import { Tone } from './boardCtx';
import { t } from './texts';
import { openSearch } from './Search';

// Version der Oberfläche (beim Bauen eingesetzt); mit `check` zusätzlich Abgleich mit dem Server: eine installierte App (PWA) kann eine ältere Oberfläche aus dem Cache zeigen
function VersionLine({ check = false, className = '' }: { check?: boolean; className?: string }) {
  const q = useQuery({ queryKey: ['version'], queryFn: () => api<{ version: string }>('/version'), enabled: check, staleTime: 30_000, retry: false });
  const srv = q.data?.version, diff = !!srv && srv !== __APP_VERSION__;
  return (
    <p className={`text-center text-xs text-zinc-500 dark:text-zinc-400 ${className}`}>
      {diff ? <span role="status" className="text-amber-800 dark:text-amber-200">{t('version.mismatch', { web: __APP_VERSION__, server: srv })} <button type="button" onClick={() => location.reload()} className="ml-1 rounded-md bg-amber-500/20 px-2 py-1 font-medium hover:bg-amber-500/30">{t('common.reload')}</button></span> : <>{t('version.line', { version: __APP_VERSION__ })}</>}
    </p>
  );
}

async function logout() {
  if (useSync.getState().pending > 0 && !(await confirmDialog(t('menu.logoutConfirm'), { label: t('common.logout') }))) return;
  try { await disablePush(); const { url } = await api('/logout', 'POST'); await wipe(); location.href = url; } catch (e) { fail(e as Error); } // Push auf diesem Gerät gehört zur Person: beim Abmelden austragen
}

export type MenuBoard = { id: string; name: string; icon?: string | null; iconBg?: string | null; bg?: string | null; projectId?: string; projectName?: string };
export type MenuProps = {
  boards: MenuBoard[]; projects: Project[]; boardId: string | null; me: { id: string; name: string; email?: string | null; color?: number | null; avatarSha?: string | null; defaultBoard?: string | null; canLead?: boolean; isAdmin?: boolean; notifications?: boolean; calendarFeeds?: boolean; pushKey?: string | null; timeReports?: boolean; timeViews?: TimeViews | null }; open: (id: string | null) => void;
  onCreate: (name: string, projectId: string) => void; onCreateProject: (name: string) => void; onManage: (projectId: string) => void; onProjects: () => void; onAccount: (tab?: 'notify' | 'calendar') => void;
};
// Projekte der Person (nicht die, die nur für Administratoren sichtbar sind). Überschriften nach Projekt nur, wenn es mehrere gibt oder die Person ein Projekt leitet (sonst sieht alles aus wie ohne Projekte).
export const mineOf = (projects: Project[]) => projects.filter(p => p.myRole);
export const groupedOf = (mine: Project[]) => mine.length > 1 || mine.some(p => p.lead); // die Projektleitung braucht die Projektüberschrift mit dem Knopf „Projekt verwalten“
export const manageBtn = (p: Project, run: () => void) => <button type="button" aria-label={t('common.manageProjectNamed', { name: p.name })} title={t('common.manageProject')} onClick={run} className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-zinc-500 transition hover:bg-black/5 hover:text-zinc-800 sm:h-9 sm:w-9 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100"><Ico n="sliders" size={16} /></button>;

// Board-Wechsel, Darstellung und Abmelden: auf dem Handy ein Sheet von unten, am Desktop ein Menü unter dem Logo
export function BoardMenu({ boards, projects, boardId, me, open, onManage, onProjects, onAccount, tone }: MenuProps & { tone: Tone }) {
  const [show, setShowRaw] = useState(false), [inbox, setInbox] = useState(false);
  const setShow = (v: boolean) => { setShowRaw(v); if (!v) setInbox(false); };
  // Benachrichtigungen: Eintrag ganz oben im Menü, Zahl der ungelesenen am Menüknopf, die Liste im selben Panel (‹ und Zurück-Taste führen zum Menü)
  const unread = useUnread(!!me.notifications), panel = useRef<HTMLDivElement>(null);
  usePushWatch(!!me.pushKey, unread);
  useBackLayer(show, () => setShow(false)); // Zurück schließt das Menü, sonst schließt sich die Android-App
  useBackLayer(show && inbox, () => setInbox(false));
  useEffect(() => { if (!show) return; requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>(inbox ? '[data-inbox-head]' : '[data-inbox-entry]')?.focus()); }, [inbox]);
  const openNote: OpenNote = (b, c, comment) => { setShow(false); jumpTo(comment ?? null); if (b !== boardId) open(b); useUI.setState({ card: c }); }; // erst das Board wechseln (sonst übernimmt das offene Board die Karte)
  // ohne Rahmen und Fläche wie die übrige Kopfzeile; Fläche nur beim Darüberfahren und solange das Menü offen ist
  const pill = tone === 'dark' ? 'text-white hover:bg-white/20 active:bg-white/20 aria-expanded:bg-white/20' : 'text-zinc-900 hover:bg-black/5 active:bg-black/5 aria-expanded:bg-black/[.07] dark:hover:bg-white/10';
  useEffect(() => { if (!show) return; const f = (e: KeyboardEvent) => e.key === 'Escape' && setShow(false); addEventListener('keydown', f); return () => removeEventListener('keydown', f); }, [show]);
  const row = 'flex min-h-11 w-full items-center gap-3 rounded-xl px-2 text-left text-sm transition';
  const mine = mineOf(projects), grouped = groupedOf(mine), desktop = useMedia('(min-width: 640px)'); // Tastenkürzel nur am Desktop (am Handy fehlt meist die Tastatur)
  const boardRow = (b: MenuBoard) => (
    <button key={b.id} onClick={() => { setShow(false); open(b.id); }} aria-current={boardId === b.id}
      className={`${row} ${boardId === b.id ? 'bg-brand-600 text-white' : 'hover:bg-black/5 dark:hover:bg-white/10'}`}>
      <BoardIcon icon={b.icon} name={b.name} tint={b.iconBg} size={28} />
      <span className="min-w-0 flex-1 truncate">{b.name}</span>
      {me.defaultBoard === b.id && <span className={boardId === b.id ? 'text-white' : 'text-amber-500'} title={t('common.defaultBoard')}><Ico n="star" size={14} fill="currentColor" /></span>}
    </button>
  );
  return (
    <>
      {/* Hauptmenü als ein Knopf: am Desktop links mit Logo, „Pinak“ und Pfeil, am Handy rechts nur ☰; die Trennlinie setzt es vom Board ab (Reihenfolge per order) */}
      <button onClick={() => setShow(true)} aria-label={unread ? t('menu.mainUnread', { n: unread }) : t('menu.main')} aria-haspopup="dialog" aria-expanded={show}
        className={`group/menu relative order-2 grid h-11 w-11 shrink-0 place-items-center rounded-lg transition sm:order-[-2] sm:flex sm:h-auto sm:w-auto sm:items-center sm:gap-2.5 sm:py-1.5 sm:pl-1.5 sm:pr-3 ${pill}`}>
        <span aria-hidden="true" className="hidden h-[34px] w-[34px] place-items-center rounded-[9px] bg-brand-600 text-white sm:grid"><svg viewBox="96 97 320 320" width="22" height="22" fill="currentColor">{/* Motiv des App-Symbols (dev/app-icon.mjs) */}<rect x="96" y="122" width="320" height="58" rx="29" /><circle cx="138" cy="151" r="11" className="fill-brand-600" /><circle cx="170" cy="151" r="11" className="fill-brand-600" /><circle cx="202" cy="151" r="11" className="fill-brand-600" /><rect x="136" y="189" width="66" height="98" rx="14" /><rect x="136" y="294" width="66" height="98" rx="14" opacity=".7" /><rect x="310" y="189" width="66" height="63" rx="14" fill="#fbbf24" /><rect x="310" y="259" width="66" height="63" rx="14" opacity=".75" /><rect x="310" y="329" width="66" height="63" rx="14" opacity=".5" /></svg></span>
        <span aria-hidden="true" className="hidden text-base font-semibold sm:inline">Pinak</span>
        <span aria-hidden="true" className="hidden transition-transform group-aria-expanded/menu:rotate-180 motion-reduce:transition-none sm:block"><Ico n="chevron" size={16} sw={2} /></span>
        <span aria-hidden="true" className="sm:hidden"><Ico n="menu" size={22} sw={2.2} /></span>
        {/* Zahl per CSS-Inhalt: steht schon im Namen des Knopfs (sonst passt der sichtbare Text nicht zum Namen, WCAG 2.5.3) */}
        {unread > 0 && <span aria-hidden="true" data-n={unread > 9 ? '9+' : String(unread)} className="absolute -right-1.5 -top-1.5 z-[1] grid h-5 min-w-5 place-items-center rounded-full bg-red-600 px-1 text-[11px] font-bold leading-none text-white ring-2 ring-white after:content-[attr(data-n)] sm:left-[30px] sm:right-auto dark:ring-zinc-900" />}
      </button>
      <span aria-hidden="true" className={`order-1 h-[26px] w-px shrink-0 sm:order-[-1] sm:ml-1.5 ${tone === 'dark' ? 'bg-white/35' : 'bg-black/15'}`} />
      {show && (
        <div className="anim-fade fixed inset-0 z-[60] bg-black/30 sm:bg-transparent" onMouseDown={e => e.target === e.currentTarget && setShow(false)}>
          <div ref={panel} role="dialog" aria-label={inbox ? t('common.notifications') : t('menu.panel')} className={`anim-sheet sm:anim-pop absolute inset-x-0 bottom-0 flex max-h-[85dvh] flex-col gap-3 overflow-y-auto overscroll-contain rounded-t-2xl bg-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-zinc-900 shadow-2xl sm:inset-x-auto sm:bottom-auto sm:left-4 sm:top-14 sm:max-h-[80vh] sm:rounded-2xl [&>*]:shrink-0 sm:ring-1 sm:ring-black/10 dark:bg-zinc-900 dark:text-zinc-100 dark:sm:ring-white/10 ${inbox ? 'sm:w-[400px]' : 'sm:w-80'}`}>
            {inbox ? <Inbox onOpen={openNote} onBack={() => setInbox(false)} onSettings={() => { setShow(false); onAccount('notify'); }} /> : <>
            {/* Suche über alle Boards: oberster Eintrag, in der Kopfzeile ist kein Platz (Handy) */}
            <div className="-mb-1 flex flex-col gap-0.5 border-b border-black/5 pb-2 dark:border-white/10">
              <button onClick={() => { setShow(false); openSearch(); }} aria-keyshortcuts={desktop ? 's' : undefined} className={`${row} hover:bg-black/5 dark:hover:bg-white/10`}>
                <span className="grid h-7 w-7 place-items-center"><Ico n="search" size={18} /></span><span className="min-w-0 flex-1">{t('search.menu')}</span>
                {desktop && <kbd aria-hidden="true" className="mr-1 rounded px-1.5 font-sans text-[11px] text-zinc-500 ring-1 ring-(--field-ring) dark:text-zinc-400">S</kbd>}
              </button>
              {me.notifications && (
                <button data-inbox-entry onClick={() => setInbox(true)} className={`${row} hover:bg-black/5 dark:hover:bg-white/10`}>
                  <span className="grid h-7 w-7 place-items-center"><Ico n="bell" size={18} /></span><span className="min-w-0 flex-1">{t('common.notifications')}</span>
                  {unread > 0 && <span className="rounded-full bg-red-600 px-2 text-xs font-bold leading-5 text-white">{unread}<span className="sr-only"> {t('menu.unreadSr')}</span></span>}
                  <span className="text-zinc-500 dark:text-zinc-400"><Ico n="chevronRight" size={16} /></span>
                </button>
              )}
            </div>
            <nav aria-label={t('common.boards')} className="flex flex-col gap-0.5">
              {grouped
                ? mine.filter(p => p.lead || boards.some(b => b.projectId === p.id)).map(p => (
                  <div key={p.id} className="flex flex-col gap-0.5">
                    <div className="flex items-center gap-1 pl-2 pt-1"><h2 className="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">{p.name}</h2>{p.lead && manageBtn(p, () => { setShow(false); onManage(p.id); })}</div>
                    {boards.filter(b => b.projectId === p.id).map(boardRow)}
                    {!boards.some(b => b.projectId === p.id) && <p className="px-2 py-1 text-sm text-zinc-500 dark:text-zinc-400">{t('menu.noBoard')}{p.lead && ` ${t('menu.noBoardLead')}`}</p>}
                  </div>
                ))
                : boards.map(boardRow)}
              {boards.length === 0 && !grouped && <p className="px-2 py-1 text-sm text-zinc-500 dark:text-zinc-400">{t('menu.noBoard')}</p>}
            </nav>
            <div className="mt-1 flex flex-col gap-0.5 border-t border-black/5 pt-3 dark:border-white/10">
              {(me.timeViews?.mine || !!me.timeViews?.projects.length) && <button onClick={() => { setShow(false); useUI.getState().openTimes(); }} aria-current={useUI.getState().times ? 'page' : undefined} className={`${row} ${useUI.getState().times ? 'bg-brand-600 text-white' : 'hover:bg-black/5 dark:hover:bg-white/10'}`}><span className="grid h-7 w-7 place-items-center"><Ico n="clock" size={18} /></span>{t('report.menu')}</button>}
              {(me.isAdmin || me.canLead) && <button onClick={() => { setShow(false); onProjects(); }} className={`${row} hover:bg-black/5 dark:hover:bg-white/10`}><span className="grid h-7 w-7 place-items-center"><Ico n="folderKanban" size={18} /></span>{t('common.projects')}</button>}
              {desktop && <button onClick={() => { setShow(false); useShortcuts.setState({ open: true }); }} aria-keyshortcuts="?" className={`${row} hover:bg-black/5 dark:hover:bg-white/10`}><span className="grid h-7 w-7 place-items-center"><Ico n="keyboard" size={18} /></span><span className="flex-1">{t('shortcuts.title')}</span><kbd aria-hidden="true" className="mr-1 rounded px-1.5 font-sans text-[11px] text-zinc-500 ring-1 ring-(--field-ring) dark:text-zinc-400">?</kbd></button>}
              <button onClick={() => { setShow(false); onAccount(); }} aria-label={t('menu.account', { name: me.name })} className={`${row} hover:bg-black/5 dark:hover:bg-white/10`}><Avatar name={me.name} id={me.id} color={me.color} photo={me.avatarSha} size={28} /><span className="min-w-0 flex-1 truncate font-medium">{me.name}</span></button>
              <button onClick={logout} className={`${row} hover:bg-black/5 dark:hover:bg-white/10`}><span className="grid h-7 w-7 place-items-center"><Ico n="logout" size={18} /></span>{t('common.logout')}</button>
            </div>
            <VersionLine check className="px-2" />
            </>}
          </div>
        </div>
      )}
    </>
  );
}

// Hauptmenü auf der Seite Zeiten (Ton nach Farbschema wie auf der Startseite)
export function TimesMenu(p: MenuProps) { const { dark } = useTheme(); return <BoardMenu {...p} tone={dark ? 'dark' : 'light'} />; }
