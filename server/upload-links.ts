// Upload-Links für MCP: Ein MCP-Client überträgt große Dateien direkt (curl -T), statt sie base64 in den Werkzeugaufruf zu schreiben.
// Ein Link steht für genau eine Datei (Karte, Name, Typ, Größe, sha256) und den Schlüssel, der ihn angelegt hat; beim Upload gilt der Schlüssel erneut (auth.ts).
// Im Arbeitsspeicher wie die übrigen Grenzen (ein Prozess): nach einem Neustart holt der Client einen neuen Link.
import { randomBytes, createHash } from 'node:crypto';

export const LINK_MINUTES = 15, LINK_TRIES = 3, LINKS_PER_KEY = 5;
// Laufende Übertragung: höchstens 15 Minuten insgesamt und 60 s ohne Daten, höchstens 20 gleichzeitig in der Instanz
export const STREAM_MAX_MS = LINK_MINUTES * 60_000, STREAM_IDLE_MS = 60_000, STREAMS_MAX = 20;
export type UploadLink = { keyId: string; cardId: string; name: string; mime: string; size: number; sha256: string; expires: number; tries: number; busy: boolean; used: boolean };

const links = new Map<string, UploadLink>(); // Hash des Tokens -> Link
const digest = (t: string) => createHash('sha256').update(t).digest('hex');
const alive = (l: UploadLink) => l.expires > Date.now() && l.tries < LINK_TRIES;
setInterval(() => { for (const [h, l] of links) if (!alive(l) && !l.busy) links.delete(h); }, 60_000).unref();

/** Offene Links eines Schlüssels: gültige und solche, über die noch übertragen wird (auch wenn sie inzwischen abgelaufen sind) */
export const openLinks = (keyId: string) => [...links.values()].filter(l => l.keyId === keyId && (alive(l) || l.busy)).length;
/** Laufende Übertragungen in der Instanz */
export const busyLinks = () => [...links.values()].filter(l => l.busy).length;
/** Link noch verwendbar? Der Hook in auth.ts hat ihn vor seinen await gefunden; inzwischen kann eine andere Anfrage ihn verbraucht haben */
export const usable = (l: UploadLink) => !l.used && alive(l);
/** Neuer Link; liefert das Token (pu_ + 43 Zeichen), gespeichert wird nur sein Hash */
export function createLink(l: Omit<UploadLink, 'expires' | 'tries' | 'busy' | 'used'>): { token: string; expires: Date } {
  const token = 'pu_' + randomBytes(32).toString('base64url'), expires = Date.now() + LINK_MINUTES * 60_000;
  links.set(digest(token), { ...l, expires, tries: 0, busy: false, used: false });
  return { token, expires: new Date(expires) };
}
/** Gültiger Link zum Token (sonst undefined: unbekannt, abgelaufen, verbraucht oder ausgeschöpft) */
export const findLink = (token: unknown) => {
  if (typeof token !== 'string' || !/^pu_[\w-]{43}$/.test(token)) return undefined;
  const l = links.get(digest(token)); return l && alive(l) ? l : undefined;
};
/** Erfolgreich hochgeladen: Link verbraucht */
export const useLink = (l: UploadLink) => { l.used = true; for (const [h, x] of links) if (x === l) links.delete(h); };
