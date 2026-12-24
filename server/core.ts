// Gemeinsame Bausteine der Routen: Rechte (levelOf, can, guard, Q), Projekte, Sperren, Dateien, Suche und kleine zod-Helfer.
import { unlink, statfs } from 'node:fs/promises';
import { getHeapStatistics } from 'node:v8';
import { sql } from 'drizzle-orm';
import type { PoolClient, Pool } from 'pg';
import { z } from 'zod';
import { pool, AVATAR_COLORS, db } from './db';
import { err } from './texts';
import { bus, app } from './app';
import { MIN_FREE, QUOTA, UPLOADS } from './config';

// Zugriffsstufe (0–3) berechnet die Datenbankfunktion board_level (db.ts): Mitgliedschaft im Board (Betrachter/Bearbeiter), Projektleitung (3) in allen Boards ihres Projekts
// Wer fragt: die Person (uid) und bei Schlüsselzugriff der Schlüssel. Ein Schlüssel hat höchstens Bearbeiter (2) und nur im Projekt des Schlüssels, sonst 0.
type Who = { uid: string; key?: { projectId: string } };
export const KEY_MAX = 2;
// ex: in einer Transaktion deren Verbindung mitgeben (sonst braucht die Prüfung eine zweite Verbindung aus dem Pool, unter Last blockieren sich die Wartenden)
export const levelOf = async (boardId: string, who: Who, ex: Pool | PoolClient = pool) => {
  const r = (await ex.query('SELECT board_level(b.id,$2) AS l, b.project_id FROM boards b WHERE b.id=$1', [boardId, who.uid])).rows[0];
  const l = (r?.l as number) ?? 0;
  return who.key ? (r?.project_id === who.key.projectId ? Math.min(l, KEY_MAX) : 0) : l;
};
export const can = async (boardId: string, who: Who, min = 2, ex?: Pool | PoolClient) => (await levelOf(boardId, who, ex)) >= min;
export const canUser = (boardId: string, uid: string, min = 2) => can(boardId, { uid }, min); // ohne Schlüssel: Rechte einer anderen Person prüfen
export const ROLE_OF = ['', 'viewer', 'editor', 'lead'];
// Karten und Listen im Papierkorb (deleted_at) gibt es für alle Routen außer denen des Papierkorbs nicht (404)
export const boardOfList = async (listId: string) => (await pool.query('SELECT board_id FROM lists WHERE id=$1 AND deleted_at IS NULL', [listId])).rows[0]?.board_id as string | undefined;
export const uuid = z.string().uuid();
export const pid = (req: any) => uuid.parse(req.params.id);

// Boards, in denen eine Person überhaupt etwas sehen kann (Eintrag im Board oder Projektrolle lead): Vorauswahl vor board_level, sonst liefe board_level über alle Boards der Instanz.
// Nur eine Vorauswahl, die Stufe bestimmt weiter board_level (z. B. ruhende Leitung = 0). u = Platzhalter der Person, z. B. '$1'
export const MINE = (u: string) => `(SELECT m.board_id FROM members m WHERE m.user_id=${u} UNION SELECT x.id FROM boards x JOIN project_members pm ON pm.project_id=x.project_id WHERE pm.user_id=${u} AND pm.role='lead')`;
// Ids der Boards mit mindestens Stufe min. OFFSET 0 hält den Planer davon ab, board_level vor die Vorauswahl zu ziehen (er rechnete es sonst doch für alle Boards, geprüft mit EXPLAIN)
export const VISIBLE = (u: string, min: number) => `(SELECT v.id FROM (SELECT x.id, board_level(x.id, ${u}) l FROM boards x WHERE x.id IN ${MINE(u)} OFFSET 0) v WHERE v.l >= ${min})`;

// Lookups einer Karte (und ihrer Teile): Board und ob sie archiviert ist (arch, Schreibschutz in guard). Karten im Papierkorb gibt es hier nicht (404)
export const Q = {
  card: 'SELECT l.board_id b, c.archived_at IS NOT NULL arch FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id=$1 AND c.deleted_at IS NULL',
  list: 'SELECT board_id b FROM lists WHERE id=$1 AND deleted_at IS NULL',
  label: 'SELECT board_id b FROM labels WHERE id=$1',
  labelGroup: 'SELECT board_id b FROM label_groups WHERE id=$1',
  chk: 'SELECT l.board_id b, c.archived_at IS NOT NULL arch FROM checklists k JOIN cards c ON c.id=k.card_id JOIN lists l ON l.id=c.list_id WHERE k.id=$1 AND c.deleted_at IS NULL',
  item: 'SELECT l.board_id b, c.archived_at IS NOT NULL arch FROM checklist_items i JOIN checklists k ON k.id=i.checklist_id JOIN cards c ON c.id=k.card_id JOIN lists l ON l.id=c.list_id WHERE i.id=$1 AND c.deleted_at IS NULL',
  att: 'SELECT l.board_id b, c.archived_at IS NOT NULL arch FROM attachments a JOIN cards c ON c.id=a.card_id JOIN lists l ON l.id=c.list_id WHERE a.id=$1 AND c.deleted_at IS NULL',
};
// Kommentar samt Board, Verfasser und Löschstand (auch gelöschte, für Rückgängig); Kommentare gelöschter Karten gibt es nicht
export const COMMENT = 'SELECT l.board_id b, cm.user_id, cm.deleted_at, c.archived_at IS NOT NULL arch FROM comments cm JOIN cards c ON c.id=cm.card_id JOIN lists l ON l.id=c.list_id WHERE cm.id=$1 AND c.deleted_at IS NULL';
// Archivierte Karten sind nur lesbar: Ab Stufe 2 (ändern) antwortet guard mit 409 „archived“, erst nach der Rechteprüfung (sonst verriete es die Karte).
// Ausnahmen (archived: true) nur für Archivieren, Löschen (→ Papierkorb) und Vorschaubild; so sind neue Karten-Routen automatisch geschützt.
export const ARCHIVED = err('archived');
export const guard = async (req: any, reply: any, q: string, id: string, min = 2, opt: { archived?: boolean } = {}) => {
  const r = (await pool.query(q, [id])).rows[0], b = r?.b as string | undefined;
  if (!b || !(await can(b, req, min))) { reply.code(404).send(err('not-found')); return null; }
  if (r.arch && min >= 2 && !opt.archived) { reply.code(409).send(ARCHIVED); return null; }
  return b;
};
// Änderung und Eintrag in einer Transaktion auf einer eigenen Verbindung (für Routen, die sonst nur pool.query nutzen)
export const inTx = async <T>(fn: (c: PoolClient) => Promise<T>) => {
  const c = await pool.connect();
  try { await c.query('BEGIN'); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
};
// Dateien erst nach erfolgreichem DB-Löschen entfernen (sonst bleiben Zeilen ohne Datei zurück)
export const filesOf = async (col: 'l.board_id' | 'l.id' | 'c.id', id: string) =>
  (await pool.query(`SELECT a.path FROM attachments a JOIN cards c ON c.id=a.card_id JOIN lists l ON l.id=c.list_id WHERE ${col}=$1`, [id])).rows.map(x => x.path as string);
export const rmFiles = (paths: string[]) => Promise.all(paths.flatMap(p => [unlink(p).catch(() => {}), unlink(p + '.thumb').catch(() => {})]));
// Positionen sind Mittelwerte der Nachbarn; werden die Abstände zu klein, die Liste neu durchnummerieren
export const renumber = async (tbl: 'cards' | 'lists', col: 'list_id' | 'board_id', id: string) => {
  const tight = (await pool.query(`SELECT 1 FROM (SELECT pos - lag(pos) OVER (ORDER BY pos, id) d FROM ${tbl} WHERE ${col}=$1) x WHERE d < 0.001 LIMIT 1`, [id])).rowCount;
  if (tight) await pool.query(`UPDATE ${tbl} t SET pos = r.n * 1024 FROM (SELECT id, row_number() OVER (ORDER BY pos, id) n FROM ${tbl} WHERE ${col}=$1) r WHERE t.id = r.id`, [id]);
};
// Avatar-Farbe: gehört der Person (users.color) und gilt in allen Projekten und Boards. Neue Personen bekommen die am wenigsten
// vergebene Position, bei Gleichstand die kleinste (die ersten sind am besten unterscheidbar); sie bleibt für immer.
export const COLOR_SQL = `(SELECT s FROM generate_series(0, ${AVATAR_COLORS - 1}) s LEFT JOIN (SELECT color, count(*) n FROM users GROUP BY color) x ON x.color = s ORDER BY COALESCE(x.n, 0), s LIMIT 1)`;
export const NEXT_AVATAR_COLOR = sql.raw(COLOR_SQL);
// Person ins Board aufnehmen
export const addBoardMember = (c: PoolClient, boardId: string, userId: string, r: string) => c.query(
  `INSERT INTO members(board_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, [boardId, userId, r]);
// Änderungen an den Personen eines Boards nacheinander (Eintrag und Aufräumen der Zuordnungen gehören zusammen)
export const withBoardLock = async <T>(boardId: string, fn: (c: PoolClient) => Promise<T>) => {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('SELECT 1 FROM boards WHERE id=$1 FOR UPDATE', [boardId]);
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
};
export const ok = (reply: any) => reply.code(204).send();
// Zählen und Anlegen gehören zusammen: gleichzeitige Anfragen derselben Person warten hier aufeinander, sonst bestünden alle dieselbe Prüfung einer Höchstzahl.
// Sperre bis zum Ende der Transaktion; name = Bereich, zum Beispiel 'keys'
export const lockFor = (c: { query: PoolClient['query'] }, name: string, id: string) => c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [name + ':' + id]);
export const listsLocked = async (b: string) => !!(await pool.query('SELECT lists_locked FROM boards WHERE id=$1', [b])).rows[0]?.lists_locked;
export const LOCKED = err('lists-locked');
export const role = z.enum(['viewer', 'editor']);
export const nm = z.object({ name: z.string().trim().min(1).max(100) });
export const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
// Position in einer Reihenfolge (Karten, Listen, Labels, Gruppen): begrenzt, sonst ergäbe ein Riesenwert wie 1e308 beim Mittelwert der Nachbarn Infinity und die Reihenfolge ließe sich nicht mehr reparieren
export const posNum = z.number().finite().min(-1e12).max(1e12);
// Farben der Icon-Kachel (Schlüssel wie ICON_BG in web/src/ui.tsx)
export const ICON_BG = ['rot', 'orange', 'bernstein', 'braun', 'limette', 'gruen', 'tuerkis', 'cyan', 'blau', 'indigo', 'violett', 'pink', 'schiefer'] as const;
// Zeiten sieht jede Person nur von sich selbst, die Projektleitung (Stufe 3) alle: null = alle, sonst die eigene Id.
// Schlüssel haben höchstens Stufe 2 und sehen damit nur die Zeiten ihrer Person. Gilt für Board, Karte, /details und Papierkorb.
export const timeOf = (level: number, req: { uid: string }) => level >= 3 ? null : req.uid;
export const IMG_MIMES = `('image/png','image/jpeg','image/gif','image/webp','image/avif')`;
// MIME-Typ eines Anhangs (vom Browser bzw. aus dem Export, ungeprüft): nur die Form typ/untertyp, höchstens 255 Zeichen, sonst application/octet-stream. Er steht später als content-type in Vorschau und Miniatur
export const mimeOf = (m: unknown) => typeof m === 'string' && m.length <= 255 && /^[a-z0-9][\w!#$&^.+-]*\/[a-z0-9][\w!#$&^.+-]*$/i.test(m) ? m.toLowerCase() : 'application/octet-stream';

// ---------- Projekte ----------
// Jedes Board gehört zu einem Projekt. Die Projektleitung (Projektrolle lead UND laut Anmeldedienst in der Gruppe der Projektleiter) legt Boards an, gestaltet sie und bestimmt,
// wer in welchem Board ist; sie ist ohne eigenen Eintrag in allen Boards ihres Projekts. Zum Projekt gehört, wer in mindestens einem seiner Boards ist (keine eigene Mitgliedschaft).
// Eine Leitung ohne Gruppe ruht (wirkt nicht). Administratoren sehen nur die Struktur (Projekte, Leitungen, Personen, Boardnamen) und retten verwaiste Projekte (ohne wirksame Leitung).
export type PCtx = { exists: boolean; inside: boolean; inBoard: boolean; lead: boolean; admin: boolean };
export const projectCtx = async (projectId: string, uid: string): Promise<PCtx> => {
  const r = (await pool.query(`SELECT p.id, pm.role, u.can_lead, u.is_admin, EXISTS (SELECT 1 FROM members m JOIN boards b ON b.id=m.board_id WHERE b.project_id=p.id AND m.user_id=u.id) inboard
    FROM users u LEFT JOIN projects p ON p.id=$1 LEFT JOIN project_members pm ON pm.project_id=p.id AND pm.user_id=u.id AND pm.role='lead' WHERE u.id=$2`, [projectId, uid])).rows[0];
  return { exists: !!r?.id, inside: !!r?.role || !!r?.inboard, inBoard: !!r?.inboard, lead: !!r?.role && !!r?.can_lead, admin: !!r?.is_admin };
};
export const activeLeads = async (projectId: string, c: { query: PoolClient['query'] } = pool) => (await c.query("SELECT u.name FROM project_members pm JOIN users u ON u.id=pm.user_id WHERE pm.project_id=$1 AND pm.role='lead' AND u.can_lead ORDER BY lower(u.name)", [projectId])).rows.map(r => r.name as string);
// sichtbar für alle, die dazugehören, und für Administratoren; 404 für alle anderen
export const projectAccess = async (req: any, reply: any, projectId: string) => {
  const c = await projectCtx(projectId, req.uid);
  if (!c.exists || !(c.inside || c.admin)) { reply.code(404).send(err('not-found')); return null; }
  return c;
};
export const LEAD_ONLY = err('lead-only');
export const MAX_PROJECTS = 50;
export const projectName = z.string().trim().min(1).max(100);
export const lockProject = async <T>(projectId: string, fn: (c: PoolClient) => Promise<T>) => {
  const c = await pool.connect();
  try { await c.query('BEGIN'); await c.query('SELECT 1 FROM projects WHERE id=$1 FOR UPDATE', [projectId]); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
};
// Personen zum Aufnehmen oder Ernennen; Dienstkonten nie (sie verwaltet der Reiter „Anbindungen“)
export const findUser = async (v: { userId?: string; email?: string }) => (await pool.query(v.userId ? 'SELECT id, can_lead FROM users WHERE id=$1 AND service_project IS NULL' : 'SELECT id, can_lead FROM users WHERE lower(email)=lower($1) AND service_project IS NULL LIMIT 2', [v.userId ?? v.email])).rows as { id: string; can_lead: boolean }[];
export const isService = async (uid: string) => !!(await pool.query('SELECT 1 FROM users WHERE id=$1 AND service_project IS NOT NULL', [uid])).rowCount;
export const SERVICE_MANAGED = err('service-managed');
export const userRef = z.object({ email: z.string().email().optional(), userId: uuid.optional() });
export const AMBIGUOUS = err('email-ambiguous'), UNKNOWN = err('user-unknown');
export const likeQ = (req: any) => String(req.query?.q ?? '').trim().slice(0, 100).replace(/[\\%_]/g, (c: string) => '\\' + c); // LIKE-Zeichen maskieren
export const boardsOfProject = async (projectId: string) => (await pool.query('SELECT id FROM boards WHERE project_id=$1', [projectId])).rows.map(r => r.id as string);
// Nach einem Entzug (Board verlassen, aus dem Projekt genommen, Leitung abgegeben): Zuordnungen und laufende Timer der Person in Boards, die sie nicht mehr sieht, beenden (Karten und Zeiten bleiben)
export const dropLeftovers = async (c: PoolClient, uid: string, boardIds: string[]) => {
  const cardsOf = 'SELECT c.id FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id = ANY($2::uuid[]) AND board_level(l.board_id, $1) = 0';
  await c.query(`DELETE FROM card_members WHERE user_id=$1 AND card_id IN (${cardsOf})`, [uid, boardIds]);
  await c.query(`UPDATE time_entries SET ended_at=now() WHERE user_id=$1 AND ended_at IS NULL AND card_id IN (${cardsOf})`, [uid, boardIds]);
  await c.query(`DELETE FROM card_watchers WHERE user_id=$1 AND card_id IN (${cardsOf})`, [uid, boardIds]);
  if ((await c.query(`DELETE FROM notifications WHERE user_id=$1 AND card_id IN (${cardsOf})`, [uid, boardIds])).rowCount) bus.emit('u:' + uid);
};
// Suchwörter (kleingeschrieben, höchstens 10, LIKE-Zeichen maskiert) als Muster '%wort%'; je Wort eine eigene Bedingung ab Parameter first, damit der Trigramm-Index (db.ts) greift
export const searchWords = (q: string) => [...new Set(q.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 10).map(w => '%' + w.replace(/[\\%_]/g, c => '\\' + c) + '%');
// Ein Wort trifft, wenn es in Titel/Beschreibung oder in einem Kommentar der Karte steht; beide Teile nutzen ihren Trigramm-Index
// Wörter unter 3 Zeichen haben keine Trigramme: der Index hilft nicht, die Unterabfrage läse die ganze Tabelle. Sie prüfen deshalb nur die Karten, die übrig bleiben
const shortWord = (pattern: string) => pattern.slice(1, -1).replace(/\\(.)/g, '$1').length < 3;
export const wordsSql = (words: string[], first: number) => words.map((w, i) => shortWord(w)
  ? `AND ((c.title || ' ' || c.plain) ILIKE $${first + i} ESCAPE '\\' OR EXISTS (SELECT 1 FROM comments cm WHERE cm.card_id=c.id AND cm.deleted_at IS NULL AND cm.body ILIKE $${first + i} ESCAPE '\\'))`
  : `AND c.id IN (SELECT x.id FROM cards x WHERE (x.title || ' ' || x.plain) ILIKE $${first + i} ESCAPE '\\'
  UNION SELECT cm.card_id FROM comments cm WHERE cm.deleted_at IS NULL AND cm.body ILIKE $${first + i} ESCAPE '\\')`).join(' ');
// alle Wörter schon in Titel/Beschreibung (sonst kam mindestens eins aus einem Kommentar)
export const directSql = (words: string[], first: number) => words.map((_, i) => `(c.title || ' ' || c.plain) ILIKE $${first + i} ESCAPE '\\'`).join(' AND ') || 'true';
// Suche: eigene, engere Grenze je IP (die Suche im Teilen-Dialog wartet 250 ms nach dem Tippen)
export const SEARCH_LIMIT = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };

// Drizzle-Transaktion (db.transaction); Ex in history.ts nimmt sie oder eine pg-Verbindung
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Belegter Speicher eines Projekts: Anhänge und Hintergrundbilder (Vorschaubilder zählen nicht mit, sie sind höchstens 1 MB groß)
export const usedBy = async (c: { query: PoolClient['query'] }, projectId: string) => Number((await c.query(`SELECT (SELECT COALESCE(sum(a.size),0) FROM attachments a JOIN cards c ON c.id=a.card_id JOIN lists l ON l.id=c.list_id JOIN boards b ON b.id=l.board_id WHERE b.project_id=$1)
  + (SELECT COALESCE(sum(g.size),0) FROM backgrounds g JOIN boards b ON b.id=g.board_id WHERE b.project_id=$1) n`, [projectId])).rows[0].n);
/** Größe in GB als Zahl (unter 1 GB zwei Nachkommastellen, sonst eine); formatiert wird beim Anzeigen in der Sprache der Person (vorher fertiger deutscher Text) */
export const gb = (n: number) => Number((n / 1024 ** 3).toFixed(n < 1024 ** 3 ? 2 : 1));
export const quotaFull = (used: number) => err('quota', { used: gb(used), quota: gb(QUOTA) });
// Platz, den laufende Uploads gleich belegen: zählt in diskFree mit, bis die Freigabe aufgerufen wird. Erst belegen, dann prüfen –
// so sehen gleichzeitige Anfragen die Reserve der anderen (sonst bestünden beide dieselbe Prüfung). null = zu wenig Platz (nichts belegt)
let reserved = 0;
export const claimDisk = async (bytes: number): Promise<(() => void) | null> => {
  reserved += bytes; let done = false;
  const release = () => { if (!done) { done = true; reserved -= bytes; } };
  if ((await diskFree()) < MIN_FREE) { release(); return null; }
  return release;
};
export const diskFree = async () => { try { const s = await statfs(UPLOADS); return s.bavail * s.bsize - reserved; } catch (e) { app.log.warn(e, 'Freier Speicher nicht ermittelbar'); return Infinity; } };
// Zeiterfassung im Projekt des Boards eingeschaltet? (projects.time_tracking; Boards ohne Projekt: an)
export const timeOn = async (b: string): Promise<boolean> => (await pool.query('SELECT COALESCE(p.time_tracking, true) t FROM boards b LEFT JOIN projects p ON p.id=b.project_id WHERE b.id=$1', [b])).rows[0]?.t ?? true;
// Zeitpunkt mit Zeitzone (Zeiteinträge, Kommentare)
export const iso = z.string().datetime({ offset: true });

// ---------- Schwere Antworten ----------
// Ganze Boards, /details, Export und Import halten je Anfrage ein Mehrfaches ihrer Antwort im Speicher; ohne Grenze brachten 150 gleichzeitige Abrufe eines Boards
// mit 2.000 Karten den Prozess zum Absturz (Heap voll). Höchstens HEAVY_SLOTS laufen zugleich (nach der Heap-Grenze: 512 MB Container → 2, 1 GB → 5, höchstens 8),
// weitere warten der Reihe nach bis HEAVY_WAIT_MS (unter der Zeitgrenze der Oberfläche von 8 s), je Person höchstens HEAVY_PER_USER laufend oder wartend.
// Sonst 503 „busy“ mit Retry-After (die Oberfläche wiederholt Lesezugriffe von selbst). Der Platz gilt, bis die Antwort ganz gesendet oder die Verbindung zu ist.
// weight = Anteil der Plätze: Export und Import nehmen alle (laufen allein, Board-Abrufe warten so lange)
export const HEAP_BYTES = getHeapStatistics().heap_size_limit;
export const HEAVY_SLOTS = Math.max(2, Math.min(8, Math.floor(HEAP_BYTES / 1024 ** 2 / 90)));
const HEAVY_PER_USER = 8, HEAVY_QUEUE = 200, HEAVY_WAIT_MS = 5000, HEAVY_HOLD_MS = 120_000;
let heavyUsed = 0;
const heavyWaiting: { w: number; start: () => void }[] = [], heavyPer = new Map<string, number>();
const heavyPump = () => { while (heavyWaiting.length && heavyUsed + heavyWaiting[0].w <= HEAVY_SLOTS) heavyWaiting.shift()!.start(); };
/** Platz belegen (ohne Anfrage, zum Beispiel für die Wiederherstellung im Hintergrund); wartet ohne Zeitgrenze, liefert die Freigabe */
export const heavySlot = (weight = HEAVY_SLOTS) => new Promise<() => void>(go => {
  const w = Math.min(weight, HEAVY_SLOTS); let held = true;
  const release = () => { if (held) { held = false; heavyUsed -= w; heavyPump(); } };
  const start = () => { heavyUsed += w; go(release); };
  if (heavyUsed + w <= HEAVY_SLOTS && !heavyWaiting.length) start(); else heavyWaiting.push({ w, start });
});
export const BUSY = err('busy');
/** Vor einer schweren Antwort aufrufen: false = schon mit 503 beantwortet oder Verbindung weg (dann `return reply`) */
export const heavy = (req: any, reply: any, weight = 1) => new Promise<boolean>(resolve => {
  const uid: string = req.uid ?? '', w = Math.min(weight, HEAVY_SLOTS), mine = heavyPer.get(uid) ?? 0;
  const busy = () => { reply.removeHeader('etag'); reply.code(503).header('retry-after', 2).send(BUSY); resolve(false); };
  // Verbindung schon zu (abgebrochen, während die Route noch Rechte prüfte): close kommt nicht mehr, ein belegter Platz bliebe für immer belegt
  if (reply.raw.destroyed || reply.raw.writableFinished || req.raw.socket?.destroyed) { resolve(false); return; } // nicht req.raw.destroyed: das ist auch nach einem fertig gelesenen Rumpf true (Upload)
  if (mine >= HEAVY_PER_USER || heavyWaiting.length >= HEAVY_QUEUE) { busy(); return; }
  heavyPer.set(uid, mine + 1);
  let state: 'wait' | 'run' | 'end' = 'wait';
  const job = { w, start: () => { if (state !== 'wait') return; state = 'run'; heavyUsed += w; resolve(true); } };
  const end = () => {
    if (state === 'end') return;
    const was = state; state = 'end';
    if (was === 'run') heavyUsed -= w; else { const i = heavyWaiting.indexOf(job); if (i >= 0) heavyWaiting.splice(i, 1); resolve(false); }
    const n = (heavyPer.get(uid) ?? 1) - 1; if (n > 0) heavyPer.set(uid, n); else heavyPer.delete(uid);
    heavyPump();
  };
  reply.raw.once('finish', end); reply.raw.once('close', end);
  // Sicherheitsnetz: kommt nach HEAVY_HOLD_MS weder finish noch close, Platz trotzdem freigeben (sonst sperrte ein übersehener Weg alle Boards und den Export)
  setTimeout(() => { if (state === 'run') { app.log.warn({ url: req.routeOptions?.url }, 'Platz für schwere Antwort nach 2 Minuten ohne Ende freigegeben'); end(); } }, HEAVY_HOLD_MS).unref();
  if (heavyUsed + w <= HEAVY_SLOTS && !heavyWaiting.length) job.start();
  else { heavyWaiting.push(job); setTimeout(() => { if (state === 'wait') { end(); busy(); } }, HEAVY_WAIT_MS).unref(); }
});

// Grenzen der Kommentare (auch für den Papierkorb: gelöschte Kommentare bleiben COMMENT_KEEP_HOURS zum Rückgängigmachen)
export const COMMENT_MAX = 10000, COMMENTS_PER_CARD = 1000, COMMENT_KEEP_HOURS = 24;
