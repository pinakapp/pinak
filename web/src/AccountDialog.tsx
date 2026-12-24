import { KeyboardEvent as RKeyboardEvent, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { toast } from './dialogs';
import { useSync } from './offline';
import { KeysPanel } from './KeysDialog';
import { AppsPanel } from './AppsPanel';
import { CalendarPanel } from './CalendarDialog';
import { PushPanel } from './PushPanel';
import { Avatar, CloseBtn, Ico, Modal, closeSafely, fail, h3, inp, tabCls } from './ui';
import { Theme, THEME_ICON, THEME_LABEL, useTheme } from './theme';
import { LANGS, adoptLang, browserLang, isLang, t, type Lang, type PlainKey as Key } from './texts';

export type AccountMe = { id: string; name: string; email?: string | null; color?: number | null; avatarSha?: string | null; calendarFeeds?: boolean; connectedApps?: boolean; notifications?: boolean; pushKey?: string | null; lang?: string | null; defaultLang?: string | null };
type Tab = 'profile' | 'notify' | 'keys' | 'apps' | 'calendar';
const ALL_TABS: [Tab, Key][] = [['profile', 'account.profile'], ['notify', 'common.notifications'], ['keys', 'account.keys'], ['apps', 'account.apps'], ['calendar', 'account.calendar']];
const muted = 'text-zinc-500 dark:text-zinc-400';

function ThemeSwitch() {
  const { theme, setTheme } = useTheme();
  return (
    <div role="radiogroup" aria-label={t('account.theme')} className="grid grid-cols-3 gap-1 rounded-xl bg-black/5 p-1 dark:bg-white/10">
      {(['system', 'light', 'dark'] as Theme[]).map(x => (
        <button key={x} role="radio" aria-checked={theme === x} onClick={() => setTheme(x)}
          className={`flex min-h-10 items-center justify-center gap-1.5 rounded-lg text-sm transition ${theme === x ? 'bg-white font-medium shadow-sm dark:bg-zinc-700' : 'text-zinc-600 hover:bg-black/5 dark:text-zinc-300 dark:hover:bg-white/10'}`}>
          <Ico n={THEME_ICON[x]} size={16} />{t(THEME_LABEL[x])}
        </button>
      ))}
    </div>
  );
}

// Sprache: gespeichert beim Server (gilt auf allen Geräten und für Push/Abo/Export), danach lädt die Seite in der neuen Sprache neu.
// „Automatisch“ = keine Wahl: Oberfläche nach dem Browser, Server-Texte in DEFAULT_LANGUAGE. Namen der Sprachen in der Sprache selbst (mit `lang`).
function LanguageField({ me }: { me: AccountMe }) {
  const qc = useQueryClient(), uid = useId(), online = useSync(s => s.online), [busy, setBusy] = useState(false);
  const fallback: Lang = isLang(me.defaultLang) ? me.defaultLang : 'de', auto = browserLang() ?? fallback;
  const save = async (v: string) => {
    const lang = isLang(v) ? v : null; setBusy(true);
    try { await api('/me/lang', 'PUT', { lang }); qc.setQueryData(['me'], (m: any) => m && { ...m, lang }); toast(t('account.languageSaved')); adoptLang({ lang, defaultLang: me.defaultLang }); } catch (e) { fail(e as Error); } finally { setBusy(false); }
  };
  return (
    <>
      <h3 className={h3}><label htmlFor={`${uid}-lang`}>{t('account.language')}</label></h3>
      <select id={`${uid}-lang`} className={`${inp} sm:max-w-72`} value={isLang(me.lang) ? me.lang : ''} disabled={!online || busy} onChange={e => save(e.target.value)}>
        <option value="">{t('account.languageAuto', { name: t(`account.langNames.${auto}`) })}</option>
        {(Object.keys(LANGS) as Lang[]).map(l => <option key={l} value={l} lang={l}>{LANGS[l].name}</option>)}
      </select>
      <p className={`mt-2 text-sm ${muted}`}>{t('account.languageHint', { fallback: t(`account.langNames.${fallback}`) })}</p>
    </>
  );
}

// „Mein Konto“ (Namenszeile im Board-Menü): Reiter Profil (mit Farbschema), API-Schlüssel und, wenn eingeschaltet, Kalender-Abo
export function AccountDialog({ me, tab: start, onClose }: { me: AccountMe; tab?: 'notify' | 'calendar'; onClose: () => void }) {
  const uid = useId(), [tab, setTab] = useState<Tab>(start === 'notify' && me.notifications || start === 'calendar' && me.calendarFeeds ? start : 'profile'); // „calendar“ aus der Kalenderansicht eines Boards
  // Kalender-Abo, Benachrichtigungen und verbundene Apps nur, wenn der Server sie eingeschaltet hat (CALENDAR_FEEDS, NOTIFICATIONS, WIKI_URL)
  const TABS = ALL_TABS.filter(([k]) => (k !== 'calendar' || me.calendarFeeds) && (k !== 'notify' || me.notifications) && (k !== 'apps' || me.connectedApps));
  const onTabKey = (e: RKeyboardEvent) => {
    const i = TABS.findIndex(x => x[0] === tab), d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return;
    e.preventDefault(); const k = TABS[(i + d + TABS.length) % TABS.length][0]; setTab(k); document.getElementById(`${uid}-tab-${k}`)?.focus();
  };
  return (
    <Modal onClose={onClose} label={t('account.title')} scrollKey={tab} head={<>
        <div className="flex items-center justify-between gap-3"><h2 className="text-xl font-semibold">{t('account.title')}</h2><CloseBtn onClick={() => closeSafely(onClose)} /></div>
        <div role="tablist" aria-label={t('account.tabs')} className="-mx-1 mt-4 flex gap-1 overflow-x-auto px-1 [scrollbar-width:none]" onKeyDown={onTabKey}>
          {TABS.map(([k, label]) => (
            <button key={k} role="tab" id={`${uid}-tab-${k}`} aria-selected={tab === k} aria-controls={`${uid}-panel`} tabIndex={tab === k ? 0 : -1} onClick={() => setTab(k)}
              className={tabCls(tab === k)}>{t(label)}</button>
          ))}
        </div>
      </>}>
      <div role="tabpanel" id={`${uid}-panel`} aria-labelledby={`${uid}-tab-${tab}`} className="pt-2">
        {tab === 'profile' && (
          <>
            <h3 className={h3}>{t('account.profile')}</h3>
            <div className="flex items-center gap-4">
              <Avatar name={me.name} id={me.id} color={me.color} photo={me.avatarSha} size={64} />
              <div className="min-w-0"><div className="truncate text-lg font-semibold">{me.name}</div>{me.email && <div className={`truncate text-sm ${muted}`}>{me.email}</div>}</div>
            </div>
            <p className={`mt-4 text-sm ${muted}`}>{t('account.profileHint')}</p>
            <h3 className={h3}>{t('account.theme')}</h3>
            <ThemeSwitch />
            <p className={`mt-2 text-sm ${muted}`}>{t('account.themeHint')}</p>
            <LanguageField me={me} />
          </>
        )}
        {tab === 'notify' && me.notifications && <NotifyPanel pushKey={me.pushKey} />}
        {tab === 'keys' && <KeysPanel />}
        {tab === 'apps' && me.connectedApps && <AppsPanel />}
        {tab === 'calendar' && me.calendarFeeds && <CalendarPanel />}
      </div>
    </Modal>
  );
}

// Reiter „Benachrichtigungen“: welche Anlässe eine Meldung in Pinak auslösen (abgeschaltete stehen in notify_prefs.off)
const KINDS: [string, Key, Key | null][] = [
  ['mention', 'notifyPrefs.mention', 'notifyPrefs.mentionHint'],
  ['member', 'notifyPrefs.member', null],
  ['comment', 'notifyPrefs.comment', 'notifyPrefs.commentHint'],
  ['change', 'notifyPrefs.change', 'notifyPrefs.changeHint'],
  ['due', 'notifyPrefs.due', 'notifyPrefs.dueHint'],
];
function NotifyPanel({ pushKey }: { pushKey?: string | null }) {
  const qc = useQueryClient(), online = useSync(s => s.online);
  const q = useQuery<{ off: string[] }>({ queryKey: ['notify-prefs'], queryFn: () => api('/me/notify-prefs') });
  const off = q.data?.off ?? [];
  const toggle = (k: string) => {
    const next = off.includes(k) ? off.filter(x => x !== k) : [...off, k];
    qc.setQueryData(['notify-prefs'], { off: next });
    api('/me/notify-prefs', 'PUT', { off: next }).catch(e => { qc.invalidateQueries({ queryKey: ['notify-prefs'] }); fail(e); });
  };
  return (
    <>
      <h3 className={h3}>{t('notifyPrefs.title')}</h3>
      <div className="flex flex-col">
        {KINDS.map(([k, label, hint]) => (
          <label key={k} className="flex min-h-11 cursor-pointer items-start gap-3 border-b border-black/5 py-2.5 last:border-0 dark:border-white/10">
            <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-brand-600" checked={!off.includes(k)} disabled={!q.data || !online} onChange={() => toggle(k)} />
            <span className="min-w-0"><span className="block text-sm">{t(label)}</span>{hint && <span className={`block text-xs ${muted}`}>{t(hint)}</span>}</span>
          </label>
        ))}
      </div>
      <p className={`mt-3 text-sm ${muted}`}>{t('notifyPrefs.where')}</p>
      <p className={`mt-2 text-sm ${muted}`}>{t('notifyPrefs.watch')}</p>
      {pushKey && q.data && <PushPanel pushKey={pushKey} inAppOff={off} />}
    </>
  );
}
