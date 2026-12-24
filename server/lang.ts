// Sprache der Texte, die der Server selbst ausliefert: Wahl der Person (users.lang),
// bei Antworten an den Browser sonst Accept-Language, sonst DEFAULT_LANGUAGE. Push und Kalender-Abo kennen keinen Browser: Wahl der Person, sonst DEFAULT_LANGUAGE.
import { DEFAULT_LANG } from './config';
import { pool } from './db';
import { LANGS, TEXTS, type Lang } from './texts';

export const isLang = (v: unknown): v is Lang => typeof v === 'string' && (LANGS as string[]).includes(v);
/** erste unterstützte Sprache aus Accept-Language (nach q, bei Gleichstand nach Reihenfolge; nur der Hauptteil: „en-GB“ → „en“) */
export function acceptLang(h: unknown): Lang | null {
  const v = Array.isArray(h) ? h.join(',') : typeof h === 'string' ? h : '';
  return v.split(',').slice(0, 20).map((p, i) => {
    const [tag, ...ps] = p.trim().split(';'), q = ps.map(x => x.trim()).find(x => x.startsWith('q='));
    return { l: tag.trim().toLowerCase().split('-')[0], q: q ? Number(q.slice(2)) : 1, i };
  }).filter(x => x.l && x.q > 0).sort((a, b) => b.q - a.q || a.i - b.i).map(x => x.l).find(isLang) ?? null;
}
/** Texte einer Sprache; unbekannt oder leer = DEFAULT_LANGUAGE */
export const tr = (lang?: string | null) => TEXTS[isLang(lang) ? lang : DEFAULT_LANG];
export const langCode = (lang?: string | null): Lang => isLang(lang) ? lang : DEFAULT_LANG;
/** gewählte Sprache der Person (null = keine Wahl oder nicht mehr vorhanden) */
export const langOfUser = async (uid: string): Promise<Lang | null> => { const v = (await pool.query('SELECT lang FROM users WHERE id=$1', [uid])).rows[0]?.lang; return isLang(v) ? v : null; };
/** Sprache für eine Antwort an den Browser der angemeldeten Person */
export const reqLang = async (req: { uid?: string; headers: Record<string, unknown> }): Promise<Lang> => (req.uid ? await langOfUser(req.uid) : null) ?? acceptLang(req.headers['accept-language']) ?? DEFAULT_LANG;
