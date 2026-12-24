import { AddInput, Ico, useMedia } from './ui';
import { useTheme } from './theme';
import { BoardIcon } from './BoardIcon';
import { BoardMenu, MenuBoard, MenuProps, groupedOf, manageBtn, mineOf } from './MainMenu';
import { t } from './texts';
import { openSearch } from './Search';

// Startseite ohne geöffnetes Board: die Boards als Kacheln, nach Projekten gegliedert (wie im Menü)
export function Home(p: MenuProps) {
  const { dark } = useTheme();
  const mine = mineOf(p.projects), grouped = groupedOf(mine), desktop = useMedia('(min-width: 640px)');
  const tile = (b: MenuBoard) => (
    <button key={b.id} onClick={() => p.open(b.id)} className="surface-card flex min-h-20 items-center gap-3 bg-white p-4 text-left text-zinc-900 transition card-hover dark:bg-zinc-800 dark:text-zinc-100">
      <BoardIcon icon={b.icon} name={b.name} tint={b.iconBg} size={40} />
      <span className="min-w-0 flex-1 truncate font-semibold">{b.name}</span>
      {p.me.defaultBoard === b.id && <span className="text-amber-500" title={t('common.defaultBoard')}><Ico n="star" size={16} fill="currentColor" /></span>}
    </button>
  );
  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <header className="flex items-center gap-2.5 px-3 pt-3 sm:px-6 sm:pt-5"><BoardMenu {...p} tone={dark ? 'dark' : 'light'} /><h1 className="flex-1 text-xl font-semibold tracking-tight sm:flex-none">{t('common.boards')}</h1></header>
      <div className="flex flex-col gap-6 p-4 sm:p-6">
        {/* Suche über alle Boards: sieht aus wie ein Feld, öffnet den Suchdialog */}
        {p.boards.length > 0 && <button type="button" onClick={() => openSearch()} aria-keyshortcuts={desktop ? 's' : undefined}
          className="-mb-2 flex h-12 w-full max-w-xl items-center gap-2.5 rounded-xl bg-white px-3.5 text-left text-base text-zinc-500 ring-1 ring-(--field-ring) transition hover:ring-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
          <Ico n="search" size={20} /><span className="min-w-0 flex-1 truncate">{t('search.home')}</span>
          {desktop && <kbd aria-hidden="true" className="rounded px-1.5 font-sans text-[11px] ring-1 ring-(--field-ring)">S</kbd>}
        </button>}
        {mine.length === 0 && (
          <p role="status" className="max-w-xl rounded-2xl bg-white/70 p-4 text-sm text-zinc-700 dark:bg-zinc-900/60 dark:text-zinc-200">
            {p.me.canLead ? t('home.noProjectLead') : t('home.noBoard')}
          </p>
        )}
        {mine.map(pr => {
          const bs = p.boards.filter(b => b.projectId === pr.id);
          return (
            <section key={pr.id} aria-label={grouped ? pr.name : t('common.boards')}>
              {grouped && <div className="mb-2 flex items-center gap-1"><h2 className="min-w-0 truncate text-sm font-semibold">{pr.name}</h2>{pr.lead && manageBtn(pr, () => p.onManage(pr.id))}</div>}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {bs.map(tile)}
                {pr.canCreateBoards && <div className="flex min-h-20 items-center"><div className="w-full"><AddInput placeholder={t('home.newBoard')} onSubmit={n => p.onCreate(n, pr.id)} /></div></div>}
              </div>
            </section>
          );
        })}
        {p.me.canLead && mine.length === 0 && <div className="max-w-sm"><AddInput placeholder={t('home.newProject')} onSubmit={p.onCreateProject} /></div>}
        {(p.me.isAdmin || p.me.canLead) && <div><button onClick={p.onProjects} className="flex min-h-11 items-center gap-2 rounded-xl bg-white/70 px-3 text-sm font-medium text-zinc-800 hover:bg-white dark:bg-zinc-900/60 dark:text-zinc-100 dark:hover:bg-zinc-900"><Ico n="folderKanban" size={18} />{t('common.projects')}</button></div>}
      </div>
    </div>
  );
}
