// Push-Mitteilungen auf diesem Gerät.
// Abo = Person + Gerät; der Server kennt die Adresse, die Oberfläche erkennt „dieses Gerät“ an einer Kennung (SHA-256 der Adresse, gekürzt), ohne die Adresse zu bekommen.
import { useEffect } from 'react';
import { api } from './api';
import { t } from './texts';

export type PushSupport = 'ok' | 'ios-browser' | 'unsupported';
// iPhone/iPad: Push gibt es nur in der installierten App (Home-Bildschirm), nicht im Safari-Tab
export function pushSupport(): PushSupport {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = (navigator as { standalone?: boolean }).standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (ios && !standalone) return 'ios-browser';
  return 'serviceWorker' in navigator && typeof PushManager !== 'undefined' && typeof Notification !== 'undefined' && window.isSecureContext ? 'ok' : 'unsupported';
}
const reg = () => navigator.serviceWorker.ready;
// ohne Warten auf `ready` (ist kein Service Worker registriert, käme es nie; Abmelden darf daran nie hängen)
const regNow = async () => (pushSupport() === 'ok' ? (await navigator.serviceWorker.getRegistration()) ?? null : null);
export const currentSub = async () => (await regNow())?.pushManager.getSubscription() ?? null;
export async function tagOf(endpoint: string) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint)));
  return [...h].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
}
const keyBytes = (b64: string) => { const s = atob(b64.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b64.length / 4) * 4, '=')); return Uint8Array.from(s, c => c.charCodeAt(0)); };

// Einschalten: Erlaubnis erst nach dem Klick (nie von selbst), dann Abo beim Push-Dienst und beim Server. 'denied' = im Browser blockiert.
// Firefox für Android verlangt für subscribe() eine frische Nutzergeste und liefert ohne sie `null` statt eines Fehlers. Nach der Rückfrage zur Erlaubnis
// ist die Geste meist abgelaufen (Tippen auf „Erlauben“ dauert länger als ihre Frist); dann reicht ein zweites Tippen (Erlaubnis steht, Abo direkt).
export async function enablePush(key: string): Promise<'ok' | 'denied'> {
  const asked = Notification.permission !== 'granted';
  if ((await Notification.requestPermission()) !== 'granted') return 'denied';
  const r = await reg();
  let sub: PushSubscription | null = await r.pushManager.getSubscription();
  // ein Abo mit einem anderen Schlüssel (Schlüssel des Servers gewechselt) gilt nicht mehr
  if (sub && sub.options.applicationServerKey && btoa(String.fromCharCode(...new Uint8Array(sub.options.applicationServerKey))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') !== key.replace(/=+$/, '')) { await sub.unsubscribe(); sub = null; }
  if (!sub) {
    try { sub = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }); }
    catch (e) { console.warn('pushManager.subscribe', e); sub = null; }
  }
  const j = sub?.toJSON();
  if (!j?.endpoint || !j.keys) throw new Error(asked ? t('push.again', { button: t('push.enable') }) : t('push.failed'));
  await api('/push/devices', 'POST', { endpoint: j.endpoint, keys: j.keys, tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
  return 'ok';
}
// Ausschalten bzw. Abmelden: beim Server austragen (solange die Sitzung gilt) und beim Push-Dienst abbestellen
export async function disablePush() {
  const sub = await currentSub().catch(() => null); if (!sub) return;
  await api('/push/forget', 'POST', { endpoint: sub.endpoint }).catch(() => { /* offline: der Dienst meldet das Abo später als ungültig */ });
  await sub.unsubscribe().catch(() => {});
}

// Solange Pinak sichtbar ist, gibt es keinen Push (der Server erfährt das über die Abfrage der Zahl mit ?seen=1); beim Verlassen sofort Bescheid geben.
// Dazu: Zahl am App-Symbol und Mitteilungen zu inzwischen gelesenen Meldungen schließen.
export function usePushWatch(on: boolean, unread: number) {
  useEffect(() => {
    if (!on) return;
    const away = () => { if (document.visibilityState === 'hidden') fetch('/api/push/away', { method: 'POST', keepalive: true, credentials: 'same-origin', headers: { 'x-requested-with': 'pinak' } }).catch(() => {}); };
    document.addEventListener('visibilitychange', away); addEventListener('pagehide', away);
    return () => { document.removeEventListener('visibilitychange', away); removeEventListener('pagehide', away); };
  }, [on]);
  useEffect(() => {
    if (!on || document.visibilityState !== 'visible') return;
    const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    (unread > 0 ? nav.setAppBadge?.(unread) : nav.clearAppBadge?.())?.catch(() => {});
    if (pushSupport() !== 'ok') return;
    void (async () => {
      const shown = await (await regNow())?.getNotifications().catch(() => [] as Notification[]) ?? []; if (!shown.length) return;
      const ids = unread ? new Set((await api<{ ids: string[] }>('/notifications/count?ids=1').catch(() => ({ ids: [] as string[] }))).ids) : new Set<string>();
      for (const n of shown) { const own: string[] = n.data?.ids ?? []; if (!own.some(id => ids.has(id))) n.close(); }
    })();
  }, [on, unread]);
}
