import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { confirmDialog, toast } from './dialogs';
import { fail, h3 } from './ui';
import { LOCALE, t } from './texts';

type ConnectedApp = { id: string; client: string; url: string; createdAt: string; lastUsedAt: string | null };
const muted = 'text-zinc-500 dark:text-zinc-400', mutedOnTint = 'text-zinc-600 dark:text-zinc-300';
const day = (iso: string) => new Date(iso).toLocaleDateString(LOCALE, { day: '2-digit', month: '2-digit', year: 'numeric' });
const NAME: Record<string, string> = { wiki: 'Wiki' }; // in allen Sprachen gleich

// Reiter „Verbundene Apps“ in „Mein Konto“ (nur mit WIKI_URL): Apps, denen ich per Zustimmung das Lesen erlaubt habe; Trennen löscht die Zustimmung samt Schlüsseln
export function AppsPanel() {
  const qc = useQueryClient(), q = useQuery({ queryKey: ['apps'], queryFn: () => api<{ apps: ConnectedApp[] }>('/apps'), refetchOnMount: 'always' });
  const disconnect = async (a: ConnectedApp) => {
    const name = NAME[a.client] ?? a.client;
    if (!(await confirmDialog(t('apps.disconnectConfirm', { name }), { label: t('apps.disconnect'), danger: true }))) return;
    api(`/apps/${a.id}`, 'DELETE').then(() => toast(t('apps.disconnected', { name })), e => fail(e as Error)).finally(() => qc.invalidateQueries({ queryKey: ['apps'] }));
  };
  const apps = q.data?.apps ?? [];
  return (
    <>
      <p className={`mt-1 text-sm ${muted}`}>{t('apps.intro')}</p>
      {q.isError && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{t('apps.loadError')}</p>}
      <h3 className={h3}>{t('account.apps')}</h3>
      <ul className="space-y-2">
        {apps.map(a => {
          const name = NAME[a.client] ?? a.client;
          return (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-black/5 p-3 text-sm dark:bg-white/5">
              <div className="min-w-0 flex-1 basis-48">
                <div className="truncate font-medium">{name} <span className={`text-xs font-normal ${mutedOnTint}`}>{a.url.replace(/^https?:\/\//, '')}</span></div>
                <div className={`text-xs ${mutedOnTint}`}>{t('apps.connectedOn', { date: day(a.createdAt) })} · {a.lastUsedAt ? t('apps.lastUsed', { date: day(a.lastUsedAt) }) : t('apps.neverUsed')}</div>
              </div>
              <button className="min-h-11 rounded-lg px-3 py-1.5 text-sm text-red-700 transition hover:bg-red-500/10 sm:min-h-9 dark:text-red-400" onClick={() => disconnect(a)} aria-label={t('apps.disconnectNamed', { name })}>{t('apps.disconnect')}</button>
            </li>
          );
        })}
        {q.data && apps.length === 0 && <li className={`text-sm ${muted}`}>{t('apps.none')}</li>}
        {!q.data && !q.isError && <li className={`text-sm ${muted}`}>{t('common.loading')}</li>}
      </ul>
      <p className={`mt-3 text-sm ${muted}`}>{t('apps.how')}</p>
    </>
  );
}
