import { useEffect, useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { toast } from './dialogs';
import { useSync } from './offline';
import { currentSub, disablePush, enablePush, pushSupport, tagOf } from './push';
import { btn, danger, fail, inp } from './ui';
import { LOCALE, t, type PlainKey as Key } from './texts';

// Bereich „Push-Mitteilungen“ im Reiter Benachrichtigungen: dieses Gerät ein/aus, Geräte der Person, Anlässe per Push, Ruhezeit.
// Eigener Abfrage-Schlüssel ['push'] (nicht unter ['notifications'], das SSE-„inbox“ lädt dort alles neu und überschriebe eine gerade getroffene Wahl).
type Quiet = { night: boolean; from: number; to: number; weekend: boolean };
type PushDevice = { id: string; tag: string; browser: string; os: string; createdAt: string; lastOkAt: string | null };
type PushData = { devices: PushDevice[]; off: string[]; quiet: Quiet; gap: number; max: number; maxDevices: number };
const muted = 'text-zinc-500 dark:text-zinc-400', h4 = 'mb-1 mt-4 text-sm font-semibold';
const KINDS: [string, Key][] = [['mention', 'notifyPrefs.mention'], ['member', 'notifyPrefs.member'], ['due', 'notifyPrefs.due']];
const BROWSERS: Record<string, Key> = { chrome: 'push.browser.chrome', firefox: 'push.browser.firefox', safari: 'push.browser.safari', edge: 'push.browser.edge', samsung: 'push.browser.samsung', opera: 'push.browser.opera', other: 'push.browser.other' };
const SYSTEMS: Record<string, Key> = { android: 'push.os.android', ios: 'push.os.ios', windows: 'push.os.windows', macos: 'push.os.macos', linux: 'push.os.linux', chromeos: 'push.os.chromeos', other: 'push.os.other' };
const nameOf = (d: PushDevice) => t('push.device', { browser: t(BROWSERS[d.browser] ?? BROWSERS.other), os: t(SYSTEMS[d.os] ?? SYSTEMS.other) });
const day = (iso: string) => new Date(iso).toLocaleDateString(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' });
const hm = (m: number) => new Date(2000, 0, 1, Math.floor(m / 60), m % 60).toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit' });
const STEPS = Array.from({ length: 48 }, (_, i) => i * 30); // halbstündlich

function TimeSelect({ label, value, disabled, onChange }: { label: string; value: number; disabled: boolean; onChange: (m: number) => void }) {
  const id = useId(), steps = STEPS.includes(value) ? STEPS : [...STEPS, value].sort((a, b) => a - b);
  return (
    <label htmlFor={id} className="flex items-center gap-2 text-sm">
      <span className="w-10 shrink-0">{label}</span>
      <select id={id} className={`${inp} w-28!`} value={value} disabled={disabled} onChange={e => onChange(Number(e.target.value))}>
        {steps.map(m => <option key={m} value={m}>{hm(m)}</option>)}
      </select>
    </label>
  );
}

export function PushPanel({ pushKey, inAppOff }: { pushKey: string; inAppOff: string[] }) {
  const qc = useQueryClient(), online = useSync(s => s.online), support = pushSupport();
  const q = useQuery<PushData>({ queryKey: ['push'], queryFn: () => api('/push') });
  const [mine, setMine] = useState<string | null>(null), [busy, setBusy] = useState(false), [denied, setDenied] = useState(() => support === 'ok' && Notification.permission === 'denied');
  // „dieses Gerät“: Kennung der eigenen Adresse mit der Liste vergleichen
  useEffect(() => { void currentSub().then(s => (s ? tagOf(s.endpoint) : null)).then(setMine).catch(() => setMine(null)); }, [q.data]);
  const d = q.data, here = !!d && !!mine && d.devices.some(x => x.tag === mine), myId = d?.devices.find(x => x.tag === mine)?.id;
  const reload = () => qc.invalidateQueries({ queryKey: ['push'] });
  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try { await fn(); if (done) toast(done); } catch (e) { fail(e as Error); } finally { setBusy(false); void reload(); }
  };
  const on = () => act(async () => { if ((await enablePush(pushKey)) === 'denied') { setDenied(true); throw new Error(t('push.denied')); } }, t('push.enabled'));
  // Anlässe und Ruhezeit mit lokalem Zustand (die Abfrage meldet eine Änderung erst im nächsten Takt, ein Kästchen spränge sonst kurz zurück)
  const [prefs, setPrefs] = useState<Pick<PushData, 'off' | 'quiet'> | null>(null);
  useEffect(() => { if (q.data) setPrefs({ off: q.data.off, quiet: q.data.quiet }); }, [q.data]);
  const save = (next: Pick<PushData, 'off' | 'quiet'>) => {
    setPrefs(next); qc.setQueryData<PushData>(['push'], old => old && { ...old, ...next });
    api('/push/prefs', 'PUT', next).catch(e => { void reload(); fail(e); });
  };
  const setQuiet = (p: Partial<Quiet>) => prefs && save({ off: prefs.off, quiet: { ...prefs.quiet, ...p } });
  const lock = !online || busy;
  return (
    <>
      <h3 className="mb-2 mt-6 text-[13px] font-medium text-zinc-600 dark:text-zinc-300">{t('push.title')}</h3>
      <p className={`text-sm ${muted}`}>{t('push.intro')}</p>
      <div className="mt-3 rounded-xl bg-black/5 p-3 dark:bg-white/10">
        {support === 'unsupported' ? <p className="text-sm text-zinc-600 dark:text-zinc-300">{t('push.unsupported')}</p>
          : support === 'ios-browser' ? <p className="text-sm text-zinc-600 dark:text-zinc-300">{t('push.iosBrowser')}</p>
          : <>
            <p className="text-sm font-medium">{here ? t('push.on') : t('push.off')}</p>
            {denied && !here && <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-300">{t('push.denied')}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              {here ? <>
                <button className={`${btn} min-h-11 sm:min-h-0`} disabled={lock} onClick={() => act(() => api(`/push/devices/${myId}/test`, 'POST'), t('push.testSent'))}>{t('push.test')}</button>
                <button className={`${btn} min-h-11 sm:min-h-0`} disabled={lock} onClick={() => act(disablePush, t('push.disabled'))}>{t('push.disable')}</button>
              </> : <button className="min-h-11 rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-brand-700 disabled:opacity-50 sm:min-h-0" disabled={lock || !d} onClick={on}>{t('push.enable')}</button>}
            </div>
          </>}
        {!online && <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">{t('push.onlineOnly')}</p>}
      </div>
      {!!d?.devices.length && prefs && <>
        <h4 className={h4}>{t('push.devices')}</h4>
        <ul className="flex flex-col">
          {d.devices.map(x => {
            const name = nameOf(x);
            return (
              <li key={x.id} className="flex min-h-11 items-center gap-3 border-b border-black/5 py-2 last:border-0 dark:border-white/10">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm">{x.tag === mine ? t('push.thisDevice', { name }) : name}</span>
                  <span className={`block text-xs ${muted}`}>{x.lastOkAt ? t('push.lastOk', { date: day(x.lastOkAt) }) : t('push.since', { date: day(x.createdAt) })}</span>
                </span>
                <button className={`${danger} min-h-11 sm:min-h-0`} disabled={lock} aria-label={t('push.removeLabel', { name })}
                  onClick={() => act(async () => { if (x.tag === mine) await disablePush(); else await api(`/push/devices/${x.id}`, 'DELETE'); }, t('push.removed'))}>{t('push.remove')}</button>
              </li>
            );
          })}
        </ul>
        <h4 className={h4}>{t('push.kinds')}</h4>
        <div className="flex flex-col">
          {KINDS.map(([k, label]) => {
            const appOff = inAppOff.includes(k);
            return (
              <label key={k} className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
                <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0 accent-brand-600" checked={!appOff && !prefs.off.includes(k)} disabled={appOff || !online}
                  onChange={() => save({ quiet: prefs.quiet, off: prefs.off.includes(k) ? prefs.off.filter(x => x !== k) : [...prefs.off, k] })} />
                <span className="min-w-0"><span className="block text-sm">{t(label)}</span>{appOff && <span className={`block text-xs ${muted}`}>{t('push.kindOffInApp')}</span>}</span>
              </label>
            );
          })}
        </div>
        <p className={`mt-1 text-sm ${muted}`}>{t('push.onlyInApp')}</p>
        <h4 className={h4}>{t('push.quiet')}</h4>
        <label className="flex min-h-11 cursor-pointer items-center gap-3 py-1">
          <input type="checkbox" className="h-5 w-5 shrink-0 accent-brand-600" checked={prefs.quiet.night} disabled={!online} onChange={e => setQuiet({ night: e.target.checked })} />
          <span className="text-sm">{t('push.night')}</span>
        </label>
        <div className="ml-8 flex flex-wrap gap-x-4 gap-y-2">
          <TimeSelect label={t('push.from')} value={prefs.quiet.from} disabled={!online || !prefs.quiet.night} onChange={from => setQuiet({ from })} />
          <TimeSelect label={t('push.to')} value={prefs.quiet.to} disabled={!online || !prefs.quiet.night} onChange={to => setQuiet({ to })} />
        </div>
        <label className="mt-1 flex min-h-11 cursor-pointer items-center gap-3 py-1">
          <input type="checkbox" className="h-5 w-5 shrink-0 accent-brand-600" checked={prefs.quiet.weekend} disabled={!online} onChange={e => setQuiet({ weekend: e.target.checked })} />
          <span className="text-sm">{t('push.weekend')}</span>
        </label>
        <p className={`mt-1 text-sm ${muted}`}>{t('push.quietHint')}</p>
        <p className={`mt-2 text-sm ${muted}`}>{d.gap ? t('push.limits', { gap: d.gap, max: d.max }) : t('push.limitsNoGap', { max: d.max })}</p>
      </>}
    </>
  );
}
