// Papierkorb und Archiv (Karten und Listen), dazu die Läufe sweepTrash und sweepArchive.
import { randomUUID } from 'node:crypto';
import { sql, eq } from 'drizzle-orm';
import { z } from 'zod';
import { pool, db } from '../db';
import { cards } from '../schema';
import { err } from '../texts';
import { notify, app } from '../app';
import { TRASH_DAYS, HISTORY_DAYS, KEY_REVOKED_DAYS } from '../config';
import { rmFiles, pid, can, timeOn, timeOf, levelOf, ok, type Tx, guard, Q, uuid, SEARCH_LIMIT, searchWords, wordsSql, COMMENT_KEEP_HOURS } from '../core';
import { logCard, logMany } from '../history';

// ---------- Papierkorb ----------
// Ansehen und Wiederherstellen ab Bearbeiter, endgültig löschen und leeren nur die Projektleitung; nach TRASH_DAYS löscht sweepTrash. Ansehen und Wiederherstellen in KEY_ROUTES, endgültig löschen nicht.
const TRASHED = 'SELECT l.board_id b, c.list_id, l.deleted_at IS NOT NULL list_gone FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id=$1 AND c.deleted_at IS NOT NULL';
// Karten endgültig löschen (Dateien erst nach dem DB-Löschen), dann gelöschte Listen ohne Karten entfernen
const purgeCards = async (where: string, args: unknown[]) => {
  const c = await pool.connect(); let files: string[] = [], boards: string[] = [], n = 0;
  try {
    await c.query('BEGIN');
    const ids = (await c.query(`SELECT c.id, l.board_id FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.deleted_at IS NOT NULL AND ${where} FOR UPDATE OF c`, args)).rows;
    n = ids.length;
    if (n) {
      const cs = ids.map(r => r.id as string); boards = [...new Set(ids.map(r => r.board_id as string))];
      files = (await c.query('SELECT path FROM attachments WHERE card_id = ANY($1::uuid[])', [cs])).rows.map(r => r.path as string);
      await c.query('DELETE FROM cards WHERE id = ANY($1::uuid[])', [cs]);
      await c.query('DELETE FROM lists l WHERE l.deleted_at IS NOT NULL AND l.board_id = ANY($1::uuid[]) AND NOT EXISTS (SELECT 1 FROM cards c WHERE c.list_id=l.id)', [boards]);
    }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  await rmFiles(files); for (const b of boards) notify(b);
  return n;
};
app.get('/api/boards/:id/trash', async (req, reply) => {
  const id = pid(req); if (!(await can(id, req, 1))) return reply.code(404).send(err('not-found'));
  if (!(await can(id, req, 2))) return reply.code(403).send(err('trash-editors'));
  const time = await timeOn(id), who = timeOf(await levelOf(id, req), req);
  const rows = (await pool.query(`SELECT c.id, c.title, c.deleted_at "deletedAt", c.deleted_by "deletedById", du.name "deletedBy", l.name list, l.deleted_at IS NOT NULL "listGone", c.archived_at IS NOT NULL "fromArchive",
      COALESCE((SELECT array_agg(cl.label_id::text) FROM card_labels cl WHERE cl.card_id=c.id), '{}') "labelIds",
      (SELECT count(*)::int FROM attachments a WHERE a.card_id=c.id) atts,
      (SELECT count(*)::int FROM checklists k JOIN checklist_items i ON i.checklist_id=k.id WHERE k.card_id=c.id) "chkTotal",
      (SELECT count(*)::int FROM checklists k JOIN checklist_items i ON i.checklist_id=k.id WHERE k.card_id=c.id AND i.done) "chkDone",
      (SELECT COALESCE(sum(extract(epoch from (t.ended_at-t.started_at))), 0)::int FROM time_entries t WHERE t.card_id=c.id AND t.ended_at IS NOT NULL AND ($3::uuid IS NULL OR t.user_id=$3)) "timeSec",
      c.deleted_at + make_interval(days => $2::int) "purgeAt"
    FROM cards c JOIN lists l ON l.id=c.list_id LEFT JOIN users du ON du.id=c.deleted_by
    WHERE l.board_id=$1 AND c.deleted_at IS NOT NULL ORDER BY c.deleted_at DESC, c.id LIMIT 500`, [id, TRASH_DAYS, who])).rows;
  const first = (await pool.query('SELECT name FROM lists WHERE board_id=$1 AND deleted_at IS NULL ORDER BY pos, id LIMIT 1', [id])).rows[0]?.name ?? null;
  const total = rows.length < 500 ? rows.length : (await pool.query('SELECT count(*)::int n FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id=$1 AND c.deleted_at IS NOT NULL', [id])).rows[0].n;
  return { days: TRASH_DAYS, total, firstList: first, cards: rows.map(({ timeSec, ...r }) => ({ ...r, ...(time ? { timeSec } : {}) })) };
});
// Wiederherstellen: oben in die alte Liste, gibt es sie nicht mehr, in die erste Liste von links; mit Endlisten passt das Häkchen zur Zielliste (wie doneRule)
app.post('/api/cards/:id/restore', async (req, reply) => {
  const id = pid(req), t = (await pool.query(TRASHED, [id])).rows[0];
  if (!t || !(await can(t.b, req))) return reply.code(404).send(err('not-in-trash'));
  const r = await db.transaction(async tx => {
    const cur = (await tx.execute(sql`SELECT c.list_id, c.due_done, l.deleted_at IS NOT NULL gone, l.name list, c.archived_at IS NOT NULL arch FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id=${id} AND c.deleted_at IS NOT NULL FOR UPDATE OF c`)).rows[0] as any;
    if (!cur) return null;
    if (cur.arch) { // aus dem Archiv gelöscht: zurück ins Archiv, Liste und Position bleiben
      await tx.execute(sql`UPDATE cards SET deleted_at=NULL, deleted_by=NULL WHERE id=${id}`);
      await logCard(tx, req, id, { kind: 'restored', data: { list: cur.list, moved: false, archive: true } });
      return { listId: cur.list_id as string, list: cur.list as string, moved: false, archived: true };
    }
    const ls = (await tx.execute(sql`SELECT id, name, done FROM lists WHERE board_id=${t.b} AND deleted_at IS NULL ORDER BY pos, id`)).rows as { id: string; name: string; done: boolean }[];
    const to = cur.gone ? ls[0] : ls.find(l => l.id === cur.list_id);
    if (!to) return { none: true as const };
    const pos = Number(((await tx.execute(sql`SELECT min(pos) m FROM cards WHERE list_id=${to.id} AND deleted_at IS NULL`)).rows[0] as any)?.m ?? 1024) - 1024;
    const set: Record<string, unknown> = { listId: to.id, pos };
    if (cur.gone && ls.some(l => l.done) && to.done !== cur.due_done) Object.assign(set, { dueDone: to.done, doneAt: to.done ? new Date() : null, doneFrom: null });
    await tx.update(cards).set(set).where(eq(cards.id, id));
    await tx.execute(sql`UPDATE cards SET deleted_at=NULL, deleted_by=NULL, returned_at=now() WHERE id=${id}`); // zurück im Board: Frist des automatischen Archivierens neu
    if (cur.gone) await tx.execute(sql`DELETE FROM lists WHERE id=${cur.list_id} AND deleted_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cards WHERE list_id=${cur.list_id})`);
    await logCard(tx, req, id, { kind: 'restored', data: { list: to.name, moved: !!cur.gone } });
    if ('dueDone' in set) await logCard(tx, req, id, { kind: 'done', data: { from: cur.due_done, to: set.dueDone }, cause: 'endlist' });
    return { listId: to.id, list: to.name, moved: !!cur.gone };
  });
  if (!r) return reply.code(404).send(err('not-in-trash'));
  if ('none' in r) return reply.code(409).send(err('no-list'));
  notify(t.b); return r;
});
app.delete('/api/trash/:id', async (req, reply) => {
  const id = pid(req), t = (await pool.query(TRASHED, [id])).rows[0];
  if (!t || !(await can(t.b, req, 2))) return reply.code(404).send(err('not-in-trash'));
  if (!(await can(t.b, req, 3))) return reply.code(403).send(err('purge-lead-only'));
  await purgeCards('c.id=$1', [id]); return ok(reply);
});
app.delete('/api/boards/:id/trash', async (req, reply) => {
  const id = pid(req); if (!(await can(id, req, 2))) return reply.code(404).send(err('not-found'));
  if (!(await can(id, req, 3))) return reply.code(403).send(err('empty-trash-lead-only'));
  await purgeCards('l.board_id=$1', [id]); return ok(reply);
});

// ---------- Archiv ----------
// Archivieren und Zurückholen ab Bearbeiter (auch per Schlüssel/MCP, ohne can_delete); alle Karten einer Liste archivieren und diese Massenaktion zurücknehmen nur die
// Projektleitung (was eine ganze Liste betrifft, macht die Leitung). Archivierte Karten bleiben vollständig erhalten, sind aus dem Board genommen und nur lesbar (guard).
// Keine Benachrichtigungen (TELL kennt die Arten nicht, logMany meldet nie); ein laufender Timer endet beim Archivieren.
const IN_ARCHIVE = 'SELECT l.board_id b FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id=$1 AND c.deleted_at IS NULL AND c.archived_at IS NOT NULL';
const LIST_ARCHIVE_LEAD = err('archive-list-lead-only');
// Position oben in einer Liste (nur Karten im Board zählen)
const topPos = async (tx: Tx, list: string, n = 1) => Number(((await tx.execute(sql`SELECT min(pos) m FROM cards WHERE list_id=${list} AND deleted_at IS NULL AND archived_at IS NULL`)).rows[0] as any)?.m ?? 1024) - 1024 * n;
const uuids = (ids: string[]) => `{${ids.join(',')}}`;
app.post('/api/cards/:id/archive', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id, 2, { archived: true }); if (!b) return;
  await db.transaction(async tx => {
    const r = (await tx.execute(sql`UPDATE cards c SET archived_at=now(), archived_by=${req.uid}, archived_batch=NULL, archived_auto=false FROM lists l
      WHERE c.id=${id} AND l.id=c.list_id AND c.deleted_at IS NULL AND c.archived_at IS NULL RETURNING l.name`)).rows[0] as { name: string } | undefined;
    if (!r) return; // schon archiviert (zweiter Klick, Warteschlange): nichts zu tun
    await tx.execute(sql`UPDATE time_entries SET ended_at=now() WHERE card_id=${id} AND ended_at IS NULL`);
    await logCard(tx, req, id, { kind: 'archived', data: { list: r.name } });
  });
  notify(b); return ok(reply);
});
// Zurückholen: oben in die alte Liste, mit keepPos an die alte Stelle („Rückgängig“ direkt nach dem Archivieren); gibt es die Liste nicht mehr, oben in die erste Liste von links,
// mit Endlisten passt das Häkchen dann zur Zielliste (wie beim Wiederherstellen aus dem Papierkorb). Ohne Liste 409 no-list.
app.post('/api/cards/:id/unarchive', async (req, reply) => {
  const id = pid(req), t = (await pool.query(IN_ARCHIVE, [id])).rows[0];
  if (!t || !(await can(t.b, req))) return reply.code(404).send(err('not-archived'));
  const keep = !!z.object({ keepPos: z.boolean().optional() }).parse(req.body ?? {}).keepPos;
  const r = await db.transaction(async tx => {
    const cur = (await tx.execute(sql`SELECT c.list_id, c.due_done, l.deleted_at IS NOT NULL gone, l.name FROM cards c JOIN lists l ON l.id=c.list_id
      WHERE c.id=${id} AND c.deleted_at IS NULL AND c.archived_at IS NOT NULL FOR UPDATE OF c`)).rows[0] as any;
    if (!cur) return null;
    let to: { id: string; name: string; done?: boolean } = { id: cur.list_id, name: cur.name };
    const set: Record<string, unknown> = {};
    if (cur.gone) {
      const ls = (await tx.execute(sql`SELECT id, name, done FROM lists WHERE board_id=${t.b} AND deleted_at IS NULL ORDER BY pos, id`)).rows as { id: string; name: string; done: boolean }[];
      if (!ls.length) return { none: true as const };
      to = ls[0]; set.listId = to.id;
      if (ls.some(l => l.done) && to.done !== cur.due_done) Object.assign(set, { dueDone: to.done, doneAt: to.done ? new Date() : null, doneFrom: null });
    }
    if (cur.gone || !keep) set.pos = await topPos(tx, to.id);
    if (Object.keys(set).length) await tx.update(cards).set(set).where(eq(cards.id, id));
    await tx.execute(sql`UPDATE cards SET archived_at=NULL, archived_by=NULL, archived_batch=NULL, archived_auto=false, returned_at=now() WHERE id=${id}`);
    if (cur.gone) await tx.execute(sql`DELETE FROM lists WHERE id=${cur.list_id} AND deleted_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cards WHERE list_id=${cur.list_id})`);
    await logCard(tx, req, id, { kind: 'unarchived', data: { list: to.name, moved: !!cur.gone } });
    if ('dueDone' in set) await logCard(tx, req, id, { kind: 'done', data: { from: cur.due_done, to: set.dueDone }, cause: 'endlist' });
    return { listId: to.id, list: to.name, moved: !!cur.gone };
  });
  if (!r) return reply.code(404).send(err('not-archived'));
  if ('none' in r) return reply.code(409).send(err('no-list'));
  notify(t.b); return r;
});
// Alle Karten einer Liste archivieren (nur Projektleitung): eine Kennung (batch) für „Rückgängig“ und „Alle zurückholen …“
app.post('/api/lists/:id/archive', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.list, id, 1); if (!b) return;
  if (!(await can(b, req, 3))) return reply.code(403).send(LIST_ARCHIVE_LEAD);
  const batch = randomUUID();
  const ids = await db.transaction(async tx => {
    await tx.execute(sql`UPDATE time_entries SET ended_at=now() WHERE ended_at IS NULL AND card_id IN (SELECT id FROM cards WHERE list_id=${id} AND deleted_at IS NULL AND archived_at IS NULL)`);
    const ids = (await tx.execute(sql`UPDATE cards SET archived_at=now(), archived_by=${req.uid}, archived_batch=${batch}, archived_auto=false WHERE list_id=${id} AND deleted_at IS NULL AND archived_at IS NULL RETURNING id`)).rows.map((r: any) => r.id as string);
    if (ids.length) await logMany(tx, req, ids, 'archived', 'list', { list: ((await tx.execute(sql`SELECT name FROM lists WHERE id=${id}`)).rows[0] as any)?.name ?? '' });
    return ids;
  });
  notify(b); return { batch: ids.length ? batch : null, n: ids.length };
});
// Massenaktion zurücknehmen (Toast „Rückgängig“ und „Alle zurückholen …“, nur Projektleitung): nur Karten mit dieser Kennung, die noch archiviert und nicht im Papierkorb sind;
// sie behalten ihre Position (sie haben die Liste nie verlassen). Ist die Liste inzwischen gelöscht, kommen sie in ihrer Reihenfolge oben in die erste Liste.
app.post('/api/boards/:id/unarchive', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
  const id = pid(req); if (!(await can(id, req, 1))) return reply.code(404).send(err('not-found'));
  if (!(await can(id, req, 3))) return reply.code(403).send(LIST_ARCHIVE_LEAD);
  const { batch } = z.object({ batch: uuid }).parse(req.body);
  const r = await db.transaction(async tx => {
    const rows = (await tx.execute(sql`SELECT c.id, c.list_id, c.due_done, l.deleted_at IS NOT NULL gone, l.name FROM cards c JOIN lists l ON l.id=c.list_id
      WHERE l.board_id=${id} AND c.archived_batch=${batch} AND c.archived_at IS NOT NULL AND c.deleted_at IS NULL ORDER BY c.pos, c.id FOR UPDATE OF c`)).rows as any[];
    if (!rows.length) return null;
    const gone = rows.filter(x => x.gone), stay = rows.filter(x => !x.gone);
    const ls = gone.length ? (await tx.execute(sql`SELECT id, name, done FROM lists WHERE board_id=${id} AND deleted_at IS NULL ORDER BY pos, id`)).rows as { id: string; name: string; done: boolean }[] : [];
    if (gone.length && !ls.length) return { none: true as const };
    if (gone.length) {
      const to = ls[0], endl = ls.some(l => l.done);
      let pos = await topPos(tx, to.id, gone.length);
      for (const x of gone) {
        const set: Record<string, unknown> = { listId: to.id, pos }; pos += 1024;
        if (endl && to.done !== x.due_done) Object.assign(set, { dueDone: to.done, doneAt: to.done ? new Date() : null, doneFrom: null });
        await tx.update(cards).set(set).where(eq(cards.id, x.id));
      }
    }
    await tx.execute(sql`UPDATE cards SET archived_at=NULL, archived_by=NULL, archived_batch=NULL, archived_auto=false, returned_at=now() WHERE id = ANY(${uuids(rows.map(x => x.id))}::uuid[])`);
    for (const l of new Set(gone.map(x => x.list_id as string))) await tx.execute(sql`DELETE FROM lists WHERE id=${l} AND deleted_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM cards WHERE list_id=${l})`);
    if (stay.length) await logMany(tx, req, stay.map(x => x.id), 'unarchived', 'list', { list: stay[0].name, moved: false });
    if (gone.length) await logMany(tx, req, gone.map(x => x.id), 'unarchived', 'list', { list: ls[0].name, moved: true });
    return { n: rows.length, list: stay.length ? stay[0].name as string : ls[0].name, moved: gone.length };
  });
  if (!r) return reply.code(404).send(err('not-archived'));
  if ('none' in r) return reply.code(409).send(err('no-list'));
  notify(id); return r;
});
// Archiv eines Boards (ab Betrachter): neueste zuerst, 50 je Seite, Suche wie /api/search (Titel, Beschreibung, Kommentare), Filter nach Liste (auch gelöschte);
// lists = Listen mit archivierten Karten (für die Auswahl); lastBatch (nur Projektleitung) = letzte Massenaktion mit noch archivierten Karten
const ARCHIVE_PAGE = 50;
// Automatisch archivieren: erledigte Karten, deren Häkchen (bzw. Rückkehr ins Board) länger als archive_days Tage zurückliegt; ohne done_at nie;
// nie Vorlagen wiederkehrender Karten: sonst ruht die Wiederholung unbemerkt, wenn jemand die Vorlage statt der Runde abhakt
const AUTO_DUE = (days: string) => `c.due_done AND c.done_at IS NOT NULL AND GREATEST(c.done_at, c.returned_at) <= now() - make_interval(days => ${days}) AND c.archived_at IS NULL AND c.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM card_repeats r WHERE r.card_id=c.id)`;
// Zahl für die Rückfrage beim Einschalten (nur Projektleitung): n = so viele kämen jetzt ins Archiv, noDate = abgehakt ohne Zeitpunkt (bleiben)
app.get('/api/boards/:id/archive/preview', async (req, reply) => {
  const id = pid(req); if (!(await can(id, req, 1))) return reply.code(404).send(err('not-found'));
  if (!(await can(id, req, 3))) return reply.code(403).send(err('lead-only'));
  const { days } = z.object({ days: z.coerce.number().pipe(z.union([z.literal(7), z.literal(14), z.literal(30), z.literal(90)])) }).parse(req.query);
  const r = (await pool.query(`SELECT count(*) FILTER (WHERE ${AUTO_DUE('$2::int')})::int n, count(*) FILTER (WHERE c.due_done AND c.done_at IS NULL AND c.archived_at IS NULL AND c.deleted_at IS NULL)::int "noDate"
    FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id=$1`, [id, days])).rows[0];
  return r;
});
// Lauf beim Start, stündlich und beim Einschalten (board): Stapel zu 500 in eigener Transaktion, höchstens 10.000 Karten je Lauf; SKIP LOCKED, damit mehrere Instanzen sich nicht stören.
// archived_by bleibt leer, archived_auto = true; laufende Timer enden; Verlauf „automatisch archiviert“ (cause auto), keine Benachrichtigungen
export async function sweepArchive(board?: string) {
  try {
    for (let i = 0; i < 20; i++) {
      const c = await pool.connect(); let rows: { id: string; board: string; list: string; days: number }[] = [];
      try {
        await c.query('BEGIN');
        rows = (await c.query(`UPDATE cards c SET archived_at=now(), archived_by=NULL, archived_batch=NULL, archived_auto=true FROM lists l, boards b
          WHERE c.id IN (SELECT c.id FROM cards c JOIN lists l ON l.id=c.list_id JOIN boards b ON b.id=l.board_id
            WHERE b.archive_days IS NOT NULL AND ($1::uuid IS NULL OR b.id=$1) AND ${AUTO_DUE('b.archive_days')} ORDER BY c.done_at LIMIT 500 FOR UPDATE OF c SKIP LOCKED)
          AND l.id=c.list_id AND b.id=l.board_id RETURNING c.id, b.id board, l.name list, b.archive_days days`, [board ?? null])).rows;
        if (rows.length) {
          await c.query('UPDATE time_entries SET ended_at=now() WHERE ended_at IS NULL AND card_id = ANY($1::uuid[])', [rows.map(r => r.id)]);
          const groups = new Map<string, typeof rows>(); for (const r of rows) { const k = `${r.list}\u0000${r.days}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(r); }
          for (const g of groups.values()) await logMany(c, {}, g.map(r => r.id), 'archived', 'auto', { list: g[0].list, days: g[0].days });
        }
        await c.query('COMMIT');
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
      for (const b of new Set(rows.map(r => r.board))) notify(b);
      if (rows.length < 500) break;
    }
  } catch (e) { app.log.warn(e, 'Automatisches Archivieren fehlgeschlagen'); }
}
app.get('/api/boards/:id/archive', SEARCH_LIMIT, async (req, reply) => {
  const id = pid(req), level = await levelOf(id, req); if (level < 1) return reply.code(404).send(err('not-found'));
  const p = z.object({ q: z.string().trim().max(200).optional(), list: uuid.optional(), offset: z.coerce.number().int().min(0).max(1_000_000).default(0) }).parse(req.query);
  const words = searchWords(p.q ?? ''), args = [id, p.list ?? null, ...words];
  const W = `FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id=$1 AND c.deleted_at IS NULL AND c.archived_at IS NOT NULL AND ($2::uuid IS NULL OR c.list_id=$2) ${wordsSql(words, 3)}`;
  const rows = (await pool.query(`SELECT c.id, c.title, c.due_done "dueDone", c.archived_at "archivedAt", c.archived_by "archivedById", (SELECT name FROM users WHERE id=c.archived_by) "archivedBy", c.archived_auto "archivedAuto",
      c.list_id "listId", l.name list, l.deleted_at IS NOT NULL "listGone", COALESCE((SELECT array_agg(cl.label_id::text) FROM card_labels cl WHERE cl.card_id=c.id), '{}') "labelIds"
    ${W} ORDER BY c.archived_at DESC, c.id LIMIT ${ARCHIVE_PAGE + 1} OFFSET ${p.offset}`, args)).rows;
  const total = (await pool.query(`SELECT count(*)::int n ${W}`, args)).rows[0].n as number;
  const lists = (await pool.query(`SELECT l.id, l.name, l.deleted_at IS NOT NULL gone, count(*)::int n FROM cards c JOIN lists l ON l.id=c.list_id
    WHERE l.board_id=$1 AND c.deleted_at IS NULL AND c.archived_at IS NOT NULL GROUP BY l.id ORDER BY l.deleted_at IS NOT NULL, l.pos, l.id`, [id])).rows;
  const lastBatch = level < 3 ? null : (await pool.query(`WITH x AS (SELECT c.archived_batch b FROM cards c JOIN lists l ON l.id=c.list_id
      WHERE l.board_id=$1 AND c.archived_batch IS NOT NULL AND c.archived_at IS NOT NULL AND c.deleted_at IS NULL ORDER BY c.archived_at DESC LIMIT 1)
    SELECT x.b batch, count(*)::int n, max(c.archived_at) at, (array_agg(c.archived_by::text))[1] "byId", (array_agg(u.name))[1] "by", (array_agg(l.name ORDER BY c.pos))[1] list
    FROM x JOIN cards c ON c.archived_batch=x.b AND c.archived_at IS NOT NULL AND c.deleted_at IS NULL JOIN lists l ON l.id=c.list_id LEFT JOIN users u ON u.id=c.archived_by GROUP BY x.b`, [id])).rows[0] ?? null;
  return { total, more: rows.length > ARCHIVE_PAGE, cards: rows.slice(0, ARCHIVE_PAGE), lists, lastBatch };
});
// Papierkorb: Karten nach TRASH_DAYS endgültig löschen (in Stapeln, damit keine Abfrage an die Zeitgrenze des Pools stößt)
export const sweepTrash = async () => {
  try { for (let i = 0; i < 50; i++) if (await purgeCards(`c.id IN (SELECT id FROM cards WHERE deleted_at <= now() - make_interval(days => $1::int) ORDER BY deleted_at LIMIT 200)`, [TRASH_DAYS]) < 200) break; } // höchstens 10.000 je Lauf, der Rest in der nächsten Stunde
  catch (e) { app.log.warn(e, 'Aufräumen des Papierkorbs fehlgeschlagen'); }
  // gelöschte Kommentare: Rückgängig braucht nur Sekunden, ein Tag reicht auch für die Warteschlange offline
  try { await pool.query(`DELETE FROM comments WHERE id IN (SELECT id FROM comments WHERE deleted_at <= now() - make_interval(hours => $1::int) LIMIT 10000)`, [COMMENT_KEEP_HOURS]); }
  catch (e) { app.log.warn(e, 'Aufräumen gelöschter Kommentare fehlgeschlagen'); }
  // Verlauf: Einträge älter als CARD_HISTORY_DAYS (bei 0 alle; die Funktion ist dann aus), in Stapeln
  try { for (let i = 0; i < 20; i++) if ((await pool.query(`DELETE FROM card_events WHERE id IN (SELECT id FROM card_events WHERE at <= now() - make_interval(days => $1::int) LIMIT 10000)`, [HISTORY_DAYS])).rowCount! < 10000) break; }
  catch (e) { app.log.warn(e, 'Aufräumen des Verlaufs fehlgeschlagen'); }
  // Benachrichtigungen: gelesene nach 30, ungelesene nach 90 Tagen, höchstens 500 je Person (älteste zuerst)
  try {
    for (let i = 0; i < 20; i++) if ((await pool.query(`DELETE FROM notifications WHERE id IN (SELECT id FROM notifications WHERE (read_at IS NOT NULL AND at <= now() - interval '30 days') OR at <= now() - interval '90 days' LIMIT 10000)`)).rowCount! < 10000) break;
    // nur Personen über der Grenze nummerieren (sonst liefe die Fensterfunktion stündlich über die ganze Tabelle)
    await pool.query(`DELETE FROM notifications WHERE id IN (SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY at DESC, id DESC) r FROM notifications
      WHERE user_id IN (SELECT user_id FROM notifications GROUP BY user_id HAVING count(*) > 500)) x WHERE r > 500 LIMIT 10000)`);
  } catch (e) { app.log.warn(e, 'Aufräumen der Benachrichtigungen fehlgeschlagen'); }
  // API-Schlüssel: ausgeblendete (KEY_REVOKED_DAYS) löschen, sobald weder Verlauf noch Benachrichtigungen auf sie zeigen (beide räumen sich selbst auf)
  try { await pool.query(`DELETE FROM api_keys k WHERE LEAST(k.revoked_at, k.expires_at) + make_interval(days => $1::int) <= now()
    AND NOT EXISTS (SELECT 1 FROM card_events e WHERE e.key_id=k.id) AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.key_id=k.id)`, [KEY_REVOKED_DAYS]); }
  catch (e) { app.log.warn(e, 'Aufräumen der API-Schlüssel fehlgeschlagen'); }
};
