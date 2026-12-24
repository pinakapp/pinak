import { checkOnline, flush, net, setOnline, TIMEOUT, useSync } from './offline';
import { serverText, t } from './texts';

export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  // erst eigene Änderungen senden, sonst überschreibt der Serverstand sie (gilt Pinak als offline, erst kurz prüfen statt auf jede Änderung zu warten)
  if (method === 'GET' && useSync.getState().pending > 0 && (useSync.getState().online || await checkOnline())) await flush();
  let r: Response;
  // Server ausgelastet oder Datenbank kurz weg (503): Lesen bis zu zweimal nach Retry-After (höchstens 3 s) wiederholen, Schreiben nicht (die Warteschlange übernimmt das)
  for (let attempt = 0; ; attempt++) {
    try {
      // Zeitgrenze: Lesen nach 8 s, Schreiben (nur online, zum Beispiel Karte kopieren mit Anhängen) nach 30 s
      r = await net('/api' + path, {
        method, credentials: 'same-origin',
        headers: { 'x-requested-with': 'pinak', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      }, method === 'GET' ? TIMEOUT : 30000);
    } catch {
      throw Object.assign(new Error(t('errors.offline')), { status: 0 });
    }
    if (r.status !== 503 || method !== 'GET' || attempt >= 2) break;
    await new Promise(go => setTimeout(go, Math.min(Number(r.headers.get('retry-after')) || 1, 3) * 1000));
  }
  setOnline(true);
  if (!r.ok) {
    if (r.status === 401) window.dispatchEvent(new Event('pinak:unauth'));
    const j = await r.json().catch(() => ({}));
    throw Object.assign(new Error(serverText(j, r.status === 404 ? t('errors.gone') : r.statusText)), { status: r.status, data: j });
  }
  return r.status === 204 ? (undefined as T) : r.json();
}
