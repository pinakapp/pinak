// Karten: anlegen (auch Teilen), ändern (mit Endlisten-Regel doneRule), Text anhängen, kopieren, löschen, lesen, suchen; Checklisten, Personen an Karten, Beobachten.
import { eq, sql, and } from 'drizzle-orm';
import { z } from 'zod';
import { pool, db } from '../db';
import { lists, cards } from '../schema';
import { err, errKey } from '../texts';
import { app, clean, notify } from '../app';
import { pid, boardOfList, can, uuid, VISIBLE, SEARCH_LIMIT, searchWords, wordsSql, type Tx, guard, Q, ARCHIVED, renumber, inTx, ok, timeOf, levelOf, timeOn, directSql, canUser, posNum, isService, heavy } from '../core';
import { logCard, nameOf } from '../history';
import { copyCard } from '../copy';
import { markdownToHtml } from '../../web/src/pasteMarkdown'; // format: "markdown" beim Anhängen (MCP append_to_card)
import { mdText, searchTerms, snippetOf } from '../../web/src/snippet'; // Ausschnitt der Suche

// Karte anlegen (top: oben statt am Ende). Statt title geht auch text (Teilen, iPhone-Kurzbefehl): Titel = erste Zeile (lange gekürzt), der Rest bzw. der ganze Text wird Beschreibung
app.post('/api/lists/:id/cards', async (req, reply) => {
  const id = pid(req), b = await boardOfList(id);
  if (!b || !(await can(b, req))) return reply.code(404).send(err('not-found'));
  const p = z.object({ title: z.string().trim().min(1).max(500).optional(), text: z.string().max(20000).optional(), id: uuid.optional(), top: z.boolean().optional(), externalId: z.string().trim().min(1).max(200).optional() }).parse(req.body);
  const split = p.text !== undefined ? splitText(p.text) : null;
  const title = p.title ?? split?.title;
  if (!title) return reply.code(400).send(err('title-missing'));
  const desc = p.title ? (p.text?.replace(/\r\n?/g, '\n').trim() ?? '') : split?.desc ?? '';
  // top: oben in der Liste (Knopf „+“ im Listenkopf), sonst am Ende
  const pos = Number((await pool.query(p.top ? 'SELECT COALESCE(min(pos),1024)-1024 m FROM cards WHERE list_id=$1 AND deleted_at IS NULL' : 'SELECT COALESCE(max(pos),0)+1024 m FROM cards WHERE list_id=$1 AND deleted_at IS NULL', [id])).rows[0].m);
  const l = await db.query.lists.findFirst({ where: eq(lists.id, id) }), done = !!l?.done;
  const c = await db.transaction(async tx => {
    const [c] = await tx.insert(cards).values({ id: p.id, listId: id, title, description: desc ? clean(textHtml(desc)) : '', pos, externalId: p.externalId ?? null, ...(done ? { dueDone: true, doneAt: new Date() } : {}) }).onConflictDoNothing().returning();
    if (c) await logCard(tx, req, c.id, { kind: 'created', data: { list: l?.name ?? '' } });
    return c;
  });
  // Kennung schon vergeben (Warteschlange sendet nach einem Abbruch erneut): nur bestätigen, wenn die Karte in diesem Board liegt; sonst verriete die Antwort fremde Karten
  if (!c && (await pool.query('SELECT l.board_id b FROM cards k JOIN lists l ON l.id=k.list_id WHERE k.id=$1', [p.id])).rows[0]?.b !== b) return reply.code(400).send(err('invalid'));
  notify(b); return c ?? { id: p.id, existed: true }; // existed: nicht neu angelegt (v1 unterscheidet so 201 und 200 atomar)
});
// wie suggest() in ShareDialog.tsx
function splitText(t: string) {
  const lines = t.replace(/\r\n?/g, '\n').trim().split('\n'), i = lines.findIndex(l => l.trim());
  if (i < 0) return null;
  const l = lines[i].trim();
  if (l.length <= 120) return { title: l, desc: lines.slice(i + 1).join('\n').trim() };
  return { title: l.slice(0, 80).replace(/\s+\S*$/, '') + ' …', desc: lines.join('\n') };
}

// Auswahllisten für den iPhone-Kurzbefehl: ein Wörterbuch „Anzeige → Id“, das „Aus Liste auswählen“ direkt anzeigt (nur Boards, in denen man Karten anlegen darf)
const shareKeys = (rows: { k: string; id: string }[]) => { const o: Record<string, string> = {}; for (const r of rows) { let k = r.k, n = 2; while (o[k]) k = `${r.k} (${n++})`; o[k] = r.id; } return o; };
app.get('/api/share/lists', async req => shareKeys((await pool.query(
  `SELECT b.name || ' › ' || l.name k, l.id FROM boards b JOIN lists l ON l.board_id=b.id AND l.deleted_at IS NULL
   WHERE b.id IN ${VISIBLE('$1', 2)} AND ($2::uuid IS NULL OR b.project_id=$2) ORDER BY b.created_at, l.pos`, [req.uid, req.key?.projectId ?? null])).rows));
app.get('/api/share/cards', SEARCH_LIMIT, async req => {
  const words = searchWords(z.object({ q: z.string().trim().max(200).optional() }).parse(req.query).q ?? '');
  return shareKeys((await pool.query(
    `SELECT c.title || ' · ' || b.name || ' › ' || l.name k, c.id FROM boards b JOIN lists l ON l.board_id=b.id JOIN cards c ON c.list_id=l.id AND c.deleted_at IS NULL AND c.archived_at IS NULL
     WHERE b.id IN ${VISIBLE('$1', 2)} AND ($2::uuid IS NULL OR b.project_id=$2) ${wordsSql(words, 3)}
     ORDER BY c.created_at DESC LIMIT 25`, [req.uid, req.key?.projectId ?? null, ...words])).rows);
});
// Endlisten (lists.done): Hat das Board mindestens eine, gehören Liste und Häkchen zusammen. Eine Verschiebung setzt das Häkchen nach der Zielliste;
// nur das Häkchen (ohne listId) verschiebt die Karte: abgehakt oben in die erste Endliste, zurückgenommen oben in die Herkunftsliste (sonst die erste
// normale Liste). Ohne Endliste bleibt das Häkchen frei. done_at merkt sich, wann die Karte erledigt wurde. Zeile gesperrt, damit Liste und Häkchen
// auch bei gleichzeitigen Änderungen zusammenpassen.
export async function doneRule(tx: Tx, board: string, cardId: string, p: { listId?: string; dueDone?: boolean; pos?: number }) {
  const cur = (await tx.execute(sql`SELECT c.list_id, c.due_done, c.done_from, l.done FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id=${cardId} FOR UPDATE OF c`)).rows[0] as any;
  if (!cur) return {};
  const ls = (await tx.execute(sql`SELECT id, done FROM lists WHERE board_id=${board} AND deleted_at IS NULL ORDER BY pos, id`)).rows as { id: string; done: boolean }[];
  const out: { listId?: string; pos?: number; dueDone?: boolean; doneFrom?: string | null; doneAt?: Date | null } = {};
  const top = async (list: string) => Number(((await tx.execute(sql`SELECT min(pos) m FROM cards WHERE list_id=${list} AND id<>${cardId} AND deleted_at IS NULL`)).rows[0] as any)?.m ?? 1024) - 1024;
  const moved = p.listId !== undefined && p.listId !== cur.list_id; // Umsortieren in derselben Liste ändert das Häkchen nicht
  let to = p.listId ?? cur.list_id, done = p.dueDone ?? cur.due_done;
  if (ls.some(l => l.done)) {
    if (moved) done = !!ls.find(l => l.id === p.listId)?.done;
    else if (p.listId === undefined && done && !cur.done) to = ls.find(l => l.done)!.id;
    else if (p.listId === undefined && !done && cur.done) to = ls.find(l => l.id === cur.done_from && !l.done)?.id ?? ls.find(l => !l.done)?.id ?? cur.list_id;
    if (to !== cur.list_id && p.listId === undefined) Object.assign(out, { listId: to, pos: await top(to) });
    const toDone = !!ls.find(l => l.id === to)?.done;
    if (toDone && !cur.done) out.doneFrom = cur.list_id; else if (!toDone) out.doneFrom = null;
  }
  if (done !== cur.due_done) out.doneAt = done ? new Date() : null;
  out.dueDone = done;
  return out;
}

// Grenze für den Body: Beschreibung und Basis bis je 100.000 Zeichen, in UTF-8 und JSON bis zu 3 Bytes je Zeichen (die allgemeine Grenze von 256 KB reichte dafür nicht)
app.patch('/api/cards/:id', { bodyLimit: 1024 * 1024 }, async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id); if (!b) return;
  const p = z.object({ title: z.string().trim().min(1).max(500).optional(), description: z.string().max(100000).optional(), listId: uuid.optional(), pos: posNum.optional(), dueDone: z.boolean().optional(), due: z.string().datetime({ offset: true }).nullable().optional().transform(v => (v === undefined ? undefined : v ? new Date(v) : null)),
    // Wert, auf dem die Änderung beruht (Titel/Beschreibung): weicht der gespeicherte ab, wurde inzwischen von jemand anderem geändert → 409 mit dem aktuellen Stand
    base: z.object({ title: z.string().max(500).optional(), description: z.string().max(100000).optional() }).optional() }).parse(req.body);
  const base = p.base; delete p.base;
  if (p.listId && (await boardOfList(p.listId)) !== b) return reply.code(400).send(err('list-other-board'));
  if (p.description !== undefined) p.description = clean(p.description);
  if (Object.keys(p).length) {
    const asked = { listId: p.listId, dueDone: p.dueDone }; // was die Anfrage wollte (doneRule ergänzt die Folgen)
    const r = await db.transaction(async tx => {
      // Stand vorher für den Verlauf (Zeile gesperrt, doneRule sperrt sie in derselben Transaktion erneut)
      const old = (await tx.execute(sql`SELECT c.title, c.description, c.due, c.due_done, c.list_id, l.name list FROM cards c JOIN lists l ON l.id=c.list_id WHERE c.id=${id} AND c.deleted_at IS NULL FOR UPDATE OF c`)).rows[0] as any;
      if (p.listId !== undefined || p.dueDone !== undefined) Object.assign(p, await doneRule(tx, b, id, p)); // Endlisten: Liste und Häkchen gehören zusammen
      // Vergleich und Schreiben in einer Anweisung (atomar): nur wenn die Basis noch stimmt (Beschreibung wie beim Speichern bereinigt, Titel getrimmt)
      const guardCols = [p.title !== undefined && base?.title !== undefined ? eq(cards.title, base.title.trim()) : undefined, p.description !== undefined && base?.description !== undefined ? eq(cards.description, clean(base.description)) : undefined];
      const r = await tx.update(cards).set(p).where(and(eq(cards.id, id), sql`deleted_at IS NULL AND archived_at IS NULL`, ...guardCols)).returning({ id: cards.id, listId: cards.listId });
      if (r.length && old) {
        if (p.title !== undefined && p.title !== old.title) await logCard(tx, req, id, { kind: 'title', data: { from: old.title, to: p.title } });
        if (p.description !== undefined && p.description !== old.description) await logCard(tx, req, id, { kind: 'desc' });
        const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
        if (p.due !== undefined && iso(p.due) !== iso(old.due)) await logCard(tx, req, id, { kind: 'due', data: { from: iso(old.due), to: iso(p.due) } });
        if (r[0].listId !== old.list_id) {
          const to = ((await tx.execute(sql`SELECT name FROM lists WHERE id=${r[0].listId}`)).rows[0] as any)?.name ?? '';
          await logCard(tx, req, id, { kind: 'move', data: { from: { id: old.list_id, name: old.list }, to: { id: r[0].listId, name: to } }, cause: asked.listId === undefined ? 'endlist' : null });
        }
        if (p.dueDone !== undefined && p.dueDone !== old.due_done) await logCard(tx, req, id, { kind: 'done', data: { from: old.due_done, to: p.dueDone }, cause: asked.dueDone === undefined ? 'endlist' : null });
      }
      return r;
    });
    if (!r.length) {
      const cur = (await pool.query('SELECT title, description, archived_at FROM cards WHERE id=$1 AND deleted_at IS NULL', [id])).rows[0];
      if (!cur) return reply.code(404).send(err('not-found'));
      if (cur.archived_at) return reply.code(409).send(ARCHIVED); // inzwischen archiviert
      const field = p.title !== undefined && base?.title !== undefined && cur.title !== base.title.trim() ? 'title' : 'description';
      return reply.code(409).send(errKey('conflict', { field, current: cur[field] }));
    }
    if (p.pos !== undefined || p.listId) await renumber('cards', 'list_id', r[0].listId);
  }
  notify(b); return reply.code(204).send();
});

// Klartext ans Ende der Beschreibung anhängen (Kurzbefehl am iPhone, Skripte): Pinak wandelt ihn wie der Dialog „In Pinak ablegen“ (toHtml in ShareDialog.tsx)
// in Absätze, Zeilenumbrüche und klickbare Links; mit format "markdown" wie die Beschreibung im MCP (append_to_card). Anhängen in einer Anweisung, darum ohne Basis-Prüfung und ohne 409.
const escHtml = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
export const textHtml = (t: string) => t.split(/\n\s*\n/).map(p => `<p>${p.split('\n').map(l => escHtml(l).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, u => `<a href="${u}">${u}</a>`)).join('<br>')}</p>`).join('');
app.post('/api/cards/:id/text', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id); if (!b) return;
  const p = z.object({ text: z.string().max(20000), format: z.enum(['text', 'markdown']).optional() }).parse(req.body), t = p.text.replace(/\r\n?/g, '\n').trim();
  if (!t) return reply.code(400).send(err('text-missing'));
  const html = clean(p.format === 'markdown' ? markdownToHtml(t) : textHtml(t));
  if (!html) return reply.code(400).send(err('text-missing'));
  const r = await inTx(async c => {
    const r = await c.query('UPDATE cards SET description = description || $2 WHERE id=$1 AND deleted_at IS NULL AND archived_at IS NULL AND length(description) + length($2) <= 100000', [id, html]);
    if (r.rowCount) await logCard(c, req, id, { kind: 'text' });
    return r;
  });
  if (!r.rowCount) return (await pool.query('SELECT 1 FROM cards WHERE id=$1 AND archived_at IS NOT NULL', [id])).rowCount ? reply.code(409).send(ARCHIVED) : reply.code(400).send(err('desc-too-long', { max: 100000 }));
  notify(b); return ok(reply);
});

// Löschen legt die Karte in den Papierkorb (auch per Schlüssel/MCP, dort weiter nur mit can_delete); ein laufender Timer darauf endet.
// Auch archivierte Karten (archived_at bleibt: Wiederherstellen legt sie zurück ins Archiv)
app.delete('/api/cards/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id, 2, { archived: true }); if (!b) return;
  await db.transaction(async tx => {
    const r = await tx.execute(sql`UPDATE cards SET deleted_at=now(), deleted_by=${req.uid} WHERE id=${id} AND deleted_at IS NULL`);
    await tx.execute(sql`UPDATE time_entries SET ended_at=now() WHERE card_id=${id} AND ended_at IS NULL`);
    if (r.rowCount) await logCard(tx, req, id, { kind: 'deleted' });
  });
  notify(b); return reply.code(204).send();
});

// ---------- Kartendetails ----------
// Läuft mein Timer auf einer anderen Karte (eines Boards, in dem ich Mitglied bin), kennt der Dialog deren Titel für den Hinweis beim Start
const runningElsewhere = async (uid: string, cardId: string) => (await pool.query(`SELECT c.id "cardId", c.title FROM time_entries t JOIN cards c ON c.id=t.card_id JOIN lists l ON l.id=c.list_id WHERE board_level(l.board_id, t.user_id) > 0 AND t.user_id=$1 AND t.ended_at IS NULL AND c.id<>$2`, [uid, cardId])).rows[0] ?? null;
// Kommentare mit Person (Konto gelöscht: „Ehemalige Person“), die neuesten zuerst
const COMMENTS_SQL = `SELECT cm.id, cm.card_id, cm.user_id "userId", COALESCE(u.name, 'Ehemalige Person') name, u.color, u.avatar_sha avatar, u.service_project IS NOT NULL service, cm.body, cm.created_at "createdAt", cm.edited_at "editedAt", cm.mentions FROM comments cm LEFT JOIN users u ON u.id=cm.user_id`;
app.get('/api/cards/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id, 1); if (!b) return;
  const q = async (sql: string) => (await pool.query(sql, [id])).rows;
  const [card] = await q('SELECT c.id,c.list_id "listId",l.board_id "boardId",c.title,c.description,c.due,c.due_done "dueDone",c.done_at "doneAt",c.archived_at "archivedAt",c.archived_by "archivedById",au.name "archivedBy",c.archived_auto "archivedAuto",c.external_id "externalId" FROM cards c JOIN lists l ON l.id=c.list_id LEFT JOIN users au ON au.id=c.archived_by WHERE c.id=$1');
  if (!card.archivedAt) { delete card.archivedAt; delete card.archivedById; delete card.archivedBy; delete card.archivedAuto; } // nur archivierte tragen die Felder
  if (!card.externalId) delete card.externalId; // nur Karten aus einem anderen System (Schnittstelle v1)
  const labelIds = (await q('SELECT label_id FROM card_labels WHERE card_id=$1')).map(r => r.label_id);
  const chk = await q('SELECT id,title FROM checklists WHERE card_id=$1 ORDER BY pos');
  const items = await q('SELECT i.id,i.checklist_id "checklistId",i.text,i.done FROM checklist_items i JOIN checklists k ON k.id=i.checklist_id WHERE k.card_id=$1 ORDER BY i.pos');
  const attachments = await q('SELECT id,name,mime,size,on_card "onCard" FROM attachments WHERE card_id=$1 ORDER BY created_at');
  const memberIds = (await q('SELECT user_id FROM card_members WHERE card_id=$1')).map(r => r.user_id);
  const who = timeOf(await levelOf(b, req), req);
  const timeEntries = !(await timeOn(b)) ? [] : (await pool.query('SELECT t.id,t.user_id "userId",u.name,u.color,u.avatar_sha avatar,t.started_at "startedAt",t.ended_at "endedAt",eu.name "editedBy",t.edited_at "editedAt" FROM time_entries t JOIN users u ON u.id=t.user_id LEFT JOIN users eu ON eu.id=t.edited_by WHERE t.card_id=$1 AND ($2::uuid IS NULL OR t.user_id=$2) ORDER BY t.started_at DESC LIMIT 200', [id, who])).rows;
  const comments = await q(`${COMMENTS_SQL} WHERE cm.card_id=$1 AND cm.deleted_at IS NULL ORDER BY cm.created_at DESC, cm.id DESC`);
  const myTimer = req.key ? null : await runningElsewhere(req.uid, id); // Schlüssel: kein Blick auf Karten außerhalb des Projekts
  return { card, labelIds, checklists: chk.map(k => ({ ...k, items: items.filter(i => i.checklistId === k.id) })), attachments, memberIds, timeEntries, comments: comments.map(({ card_id, ...r }) => r), myTimer };
});

// ---------- Suche (Titel, Beschreibung und Kommentare, alle Wörter, Groß-/Kleinschreibung egal; MCP search_cards, v1, Teilen, Zeitauswertung und der Suchdialog) ----------
// Gesucht wird in cards.plain (Klartext der Beschreibung, berechnete Spalte in db.ts: Blockenden und Zeilenumbrüche werden zu Leerzeichen, andere Tags verschwinden, so bleibt <strong>Wo</strong>rt ein Wort)
// Ausschnitt: snippet = Stelle um den Treffer statt der ersten 300 Zeichen (excerpt); bei inComment aus dem neuesten passenden Kommentar (commentBy = Verfasser), sonst aus der Beschreibung;
// fehlt bei Treffern nur im Titel. Die Datenbank liefert nur ein Stück um das längste Wort (Beschreibungen bis 100.000 Zeichen), geschnitten wird hier an Wortgrenzen.
app.get('/api/search', SEARCH_LIMIT, async (req, reply) => {
  // offset/limit (MCP search_cards blättert: fragt 26 an, um zu wissen, ob es weitergeht); höchstens bis Treffer 500
  // archived: include = auch archivierte (mit archived: true, nach den Karten im Board), exclude = nur Karten im Board (Teilen-Dialog), only = nur archivierte
  const p = z.object({ q: z.string().trim().min(1).max(200), boardId: uuid.optional(), offset: z.coerce.number().int().min(0).max(475).default(0), limit: z.coerce.number().int().min(1).max(26).default(25), archived: z.enum(['include', 'exclude', 'only']).default('include') }).parse(req.query);
  const arch = { include: '', exclude: 'AND c.archived_at IS NULL', only: 'AND c.archived_at IS NOT NULL' }[p.archived];
  if (p.boardId && !(await can(p.boardId, req, 1))) return reply.code(404).send(err('not-found'));
  const words = searchWords(p.q), raw = searchTerms(p.q), kw = raw.reduce((a, w) => (w.length > a.length ? w : a), '');
  const K = 4 + words.length, P = K + 1; // $K = längstes Wort (Stelle in der Beschreibung), $P = alle Muster (passender Kommentar)
  return (await pool.query(
    `WITH bs AS (SELECT b.id, b.name, b.created_at, pr.id pid, pr.name pname FROM boards b LEFT JOIN projects pr ON pr.id=b.project_id WHERE b.id IN ${VISIBLE('$1', 1)} AND ($3::uuid IS NULL OR b.id=$3) AND ($2::uuid IS NULL OR b.project_id=$2))
     SELECT x.*, CASE WHEN x."inComment" THEN (SELECT json_build_object('by', u.name, 'body', left(cm.body, 10000)) FROM comments cm LEFT JOIN users u ON u.id=cm.user_id
       WHERE cm.card_id=x.id AND cm.deleted_at IS NULL AND cm.body ILIKE ANY ($${P}::text[]) ORDER BY cm.created_at DESC LIMIT 1) END com
     FROM (SELECT c.id, c.title, bs.name board, bs.id "boardId", bs.pname project, bs.pid "projectId", l.name list, c.excerpt, NOT (${directSql(words, 4)}) "inComment", c.archived_at IS NOT NULL archived,
       strpos(lower(c.plain), $${K}) pos, length(c.plain) plen, CASE WHEN strpos(lower(c.plain), $${K}) > 0 THEN substr(c.plain, greatest(1, strpos(lower(c.plain), $${K}) - 100), 320) END ctx
       FROM bs JOIN lists l ON l.board_id=bs.id JOIN cards c ON c.list_id=l.id AND c.deleted_at IS NULL ${arch}
       WHERE true ${wordsSql(words, 4)}
       ORDER BY c.archived_at IS NOT NULL, bs.created_at, bs.id, l.pos, l.id, c.pos, c.id LIMIT ${p.limit} OFFSET ${p.offset}) x`, [req.uid, req.key?.projectId ?? null, p.boardId ?? null, ...words, kw, words])).rows
    .map(({ inComment, archived, pos, plen, ctx, com, project, projectId, ...r }) => {
      const snippet = inComment && com ? snippetOf(mdText(com.body), raw) : ctx ? snippetOf(ctx, raw, { head: pos - 100 > 1, tail: pos - 100 + 320 <= plen }) : undefined;
      return { ...r, excerpt: r.excerpt || undefined, ...(projectId ? { project, projectId } : {}), ...(snippet ? { snippet } : {}), ...(inComment && com?.by && snippet ? { commentBy: com.by } : {}), ...(inComment ? { inComment: true } : {}), ...(archived ? { archived: true } : {}) };
    });
});
// Suche im Board-Filter: Kennungen aller Karten des Boards (ohne Archiv), auf die die Wörter passen – auch in der ganzen Beschreibung und in Kommentaren.
// Die Oberfläche filtert sofort selbst (Titel und Auszug) und nimmt diese Treffer dazu. Nur mit Sitzung (nicht in KEY_ROUTES).
app.get('/api/boards/:id/search', SEARCH_LIMIT, async (req, reply) => {
  const id = pid(req), q = z.object({ q: z.string().trim().min(1).max(200) }).parse(req.query).q;
  if (!(await can(id, req, 1))) return reply.code(404).send(err('not-found'));
  return (await pool.query(`SELECT c.id FROM lists l JOIN cards c ON c.list_id=l.id AND c.deleted_at IS NULL AND c.archived_at IS NULL WHERE l.board_id=$1 ${wordsSql(searchWords(q), 2)} LIMIT 5000`, [id, ...searchWords(q)])).rows.map(r => r.id as string);
});

// ---------- Alle Karten-Details eines Boards (für die Offline-Nutzung) ----------
app.get('/api/boards/:id/details', async (req, reply) => {
  const id = pid(req), level = await levelOf(id, req);
  if (level < 1) return reply.code(404).send(err('not-found'));
  if (!(await heavy(req, reply))) return reply; // höchstens wenige ganze Boards zugleich im Speicher
  const J = 'JOIN cards c ON c.id=x.card_id JOIN lists l ON l.id=c.list_id WHERE l.board_id=$1 AND c.deleted_at IS NULL AND c.archived_at IS NULL'; // ohne Papierkorb und Archiv
  // nacheinander auf einer Verbindung: das Vorladen aller Boards belegte sonst je Board 8 der 10 Verbindungen im Pool
  const cx = await pool.connect(), qs: [string, unknown[]][] = [
    ['SELECT c.id,c.list_id "listId",l.board_id "boardId",c.title,c.description,c.due,c.due_done "dueDone",c.done_at "doneAt",c.external_id "externalId" FROM cards c JOIN lists l ON l.id=c.list_id WHERE l.board_id=$1 AND c.deleted_at IS NULL AND c.archived_at IS NULL', [id]], // externalId wie GET /api/cards/:id (sonst zeigten vorgeladene Karten „Kennung von außen“ nicht)
    [`SELECT x.card_id,x.label_id FROM card_labels x ${J}`, [id]],
    [`SELECT x.card_id,x.user_id FROM card_members x ${J}`, [id]],
    [`SELECT x.id,x.card_id,x.title FROM checklists x ${J} ORDER BY x.pos`, [id]],
    ['SELECT i.id,i.checklist_id "checklistId",i.text,i.done,k.card_id FROM checklist_items i JOIN checklists k ON k.id=i.checklist_id JOIN cards c ON c.id=k.card_id JOIN lists l ON l.id=c.list_id WHERE l.board_id=$1 AND c.deleted_at IS NULL AND c.archived_at IS NULL ORDER BY i.pos', [id]],
    [`SELECT x.id,x.card_id,x.name,x.mime,x.size,x.on_card "onCard" FROM attachments x ${J} ORDER BY x.created_at`, [id]],
    [`SELECT x.id,x.card_id,x.user_id "userId",u.name,u.color,u.avatar_sha avatar,x.started_at "startedAt",x.ended_at "endedAt",eu.name "editedBy",x.edited_at "editedAt" FROM time_entries x JOIN users u ON u.id=x.user_id LEFT JOIN users eu ON eu.id=x.edited_by ${J} AND ($2::uuid IS NULL OR x.user_id=$2) ORDER BY x.started_at DESC LIMIT 5000`, [id, timeOf(level, req)]],
    // je Karte höchstens die neuesten 50 Kommentare (wie get_card), insgesamt höchstens 10.000: der Kartendialog lädt online ohnehin die Karte selbst
    [`SELECT * FROM (${COMMENTS_SQL.replace('SELECT ', 'SELECT row_number() OVER (PARTITION BY cm.card_id ORDER BY cm.created_at DESC, cm.id DESC) rn, ')} JOIN cards c ON c.id=cm.card_id JOIN lists l ON l.id=c.list_id WHERE l.board_id=$1 AND c.deleted_at IS NULL AND c.archived_at IS NULL AND cm.deleted_at IS NULL) x
      WHERE x.rn <= 50 ORDER BY x."createdAt" DESC, x.id DESC LIMIT 10000`, [id]],
  ];
  const res: any[] = [];
  try { for (const [text, args] of qs) res.push(await cx.query(text, args)); } finally { cx.release(); }
  const [cs, lab, mem, chk, items, att, time, com] = res;
  const mine = req.key ? null : await runningElsewhere(req.uid, '00000000-0000-0000-0000-000000000000'); // mein laufender Timer (egal auf welcher Karte)
  const by = (rows: any[]) => { const m = new Map<string, any[]>(); for (const r of rows) { const a = m.get(r.card_id) ?? []; a.push(r); m.set(r.card_id, a); } return m; };
  const L = by(lab.rows), M = by(mem.rows), K = by(chk.rows), I = by(items.rows), A = by(att.rows), T = by(await timeOn(id) ? time.rows : []), C = by(com.rows);
  for (const card of cs.rows) if (!card.externalId) delete card.externalId; // nur Karten aus einem anderen System
  return cs.rows.map((card: any) => ({
    card, labelIds: (L.get(card.id) ?? []).map(r => r.label_id), memberIds: (M.get(card.id) ?? []).map(r => r.user_id),
    checklists: (K.get(card.id) ?? []).map(k => ({ id: k.id, title: k.title, items: (I.get(card.id) ?? []).filter(i => i.checklistId === k.id).map(({ id, checklistId, text, done }) => ({ id, checklistId, text, done })) })),
    attachments: (A.get(card.id) ?? []).map(({ id, name, mime, size, onCard }) => ({ id, name, mime, size, onCard })),
    timeEntries: (T.get(card.id) ?? []).slice(0, 200).map(({ id, userId, name, startedAt, endedAt, editedBy, editedAt }) => ({ id, userId, name, startedAt, endedAt, editedBy, editedAt })),
    comments: (C.get(card.id) ?? []).map(({ card_id, rn, ...r }) => r),
    myTimer: mine && mine.cardId !== card.id ? mine : null,
  }));
});

// ---------- Checklisten ----------
app.post('/api/cards/:id/checklists', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id); if (!b) return;
  const { title } = z.object({ title: z.string().trim().min(1).max(200) }).parse(req.body);
  await inTx(async c => {
    await c.query('INSERT INTO checklists(card_id,title,pos) VALUES($1,$2,(SELECT COALESCE(max(pos),0)+1024 FROM checklists WHERE card_id=$1))', [id, title]);
    await logCard(c, req, id, { kind: 'checklist', data: { title, on: true } });
  });
  notify(b); return ok(reply);
});
app.delete('/api/checklists/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.chk, id); if (!b) return;
  await inTx(async c => {
    const k = (await c.query('DELETE FROM checklists WHERE id=$1 RETURNING card_id, title', [id])).rows[0];
    if (k) await logCard(c, req, k.card_id, { kind: 'checklist', data: { title: k.title, on: false } });
  });
  notify(b); return ok(reply);
});
app.post('/api/checklists/:id/items', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.chk, id); if (!b) return;
  const { text } = z.object({ text: z.string().trim().min(1).max(500) }).parse(req.body);
  await pool.query('INSERT INTO checklist_items(checklist_id,text,pos) VALUES($1,$2,(SELECT COALESCE(max(pos),0)+1024 FROM checklist_items WHERE checklist_id=$1))', [id, text]);
  notify(b); return ok(reply);
});
app.patch('/api/items/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.item, id); if (!b) return;
  const p = z.object({ text: z.string().trim().min(1).max(500).optional(), done: z.boolean().optional() }).parse(req.body);
  await inTx(async c => {
    const old = (await c.query('SELECT i.done, i.text, k.card_id, k.title FROM checklist_items i JOIN checklists k ON k.id=i.checklist_id WHERE i.id=$1 FOR UPDATE OF i', [id])).rows[0];
    await c.query('UPDATE checklist_items SET text=COALESCE($2,text), done=COALESCE($3,done) WHERE id=$1', [id, p.text ?? null, p.done ?? null]);
    // im Verlauf nur Abhaken, nicht geänderter Text
    if (old && p.done !== undefined && p.done !== old.done) await logCard(c, req, old.card_id, { kind: 'item', data: { id, text: p.text ?? old.text, list: old.title, from: old.done, to: p.done } });
  });
  notify(b); return ok(reply);
});
app.delete('/api/items/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.item, id); if (!b) return;
  await pool.query('DELETE FROM checklist_items WHERE id=$1', [id]); notify(b); return ok(reply);
});

// ---------- Zuordnung ----------
app.put('/api/cards/:id/members/:uid', async (req, reply) => {
  const id = pid(req), uid = uuid.parse((req.params as any).uid), b = await guard(req, reply, Q.card, id); if (!b) return;
  if (!(await canUser(b, uid, 1))) return reply.code(400).send(err('not-member')); // auch die Projektleitung (ohne Eintrag im Board)
  if (await isService(uid)) return reply.code(400).send(err('service-not-assignable')); // Dienstkonten lesen keine Benachrichtigungen (D11)
  await inTx(async c => {
    if ((await c.query('INSERT INTO card_members(card_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, uid])).rowCount) await logCard(c, req, id, { kind: 'member', data: { id: uid, name: await nameOf(c, uid), from: false, to: true } });
  });
  notify(b); return ok(reply);
});
app.delete('/api/cards/:id/members/:uid', async (req, reply) => {
  const id = pid(req), uid = uuid.parse((req.params as any).uid), b = await guard(req, reply, Q.card, id); if (!b) return;
  await inTx(async c => {
    if ((await c.query('DELETE FROM card_members WHERE card_id=$1 AND user_id=$2', [id, uid])).rowCount) await logCard(c, req, id, { kind: 'member', data: { id: uid, name: await nameOf(c, uid), from: true, to: false } });
  });
  notify(b); return ok(reply);
});
// Beobachten: ausdrückliche Wahl, sonst beobachten zugeordnete Personen von selbst (eigene Abfrage, die Kartendaten kommen oft aus dem vorgeladenen Board)
app.get('/api/cards/:id/watch', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id, 1); if (!b) return;
  return { watching: (await pool.query('SELECT COALESCE((SELECT watch FROM card_watchers WHERE card_id=$1 AND user_id=$2), EXISTS (SELECT 1 FROM card_members WHERE card_id=$1 AND user_id=$2)) w', [id, req.uid])).rows[0].w as boolean };
});
// Beobachten an/aus (ab Betrachter); die Wahl bleibt gespeichert, auch das Aus
app.put('/api/cards/:id/watch', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id, 1); if (!b) return;
  const { on } = z.object({ on: z.boolean() }).parse(req.body);
  await pool.query('INSERT INTO card_watchers(card_id,user_id,watch) VALUES($1,$2,$3) ON CONFLICT (card_id,user_id) DO UPDATE SET watch=EXCLUDED.watch', [id, req.uid, on]); return ok(reply);
});

// ---------- Karte kopieren (Kern in copy.ts) ----------
// Bearbeiter in der Quelle (auch archiviert) und im Ziel-Board, auch in anderen Projekten; nur mit Sitzung (nicht in KEY_ROUTES). Ohne Benachrichtigungen.
const COPY_PARTS = z.object({ description: z.boolean(), checklists: z.boolean(), labels: z.boolean(), members: z.boolean(), due: z.boolean(), attachments: z.boolean() });
app.post('/api/cards/:id/copy', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id, 2, { archived: true }); if (!b) return;
  const p = z.object({ title: z.string().trim().min(1).max(500), listId: uuid, position: z.enum(['below', 'top', 'bottom']).default('top'), reopen: z.boolean().default(true), parts: COPY_PARTS }).parse(req.body);
  const target = await boardOfList(p.listId);
  if (!target || !(await can(target, req, 2))) return reply.code(404).send(err('not-found'));
  const r = await copyCard(req, id, p);
  if (!r.ok) return reply.code(r.status).send(r.body);
  notify(target); return { id: r.id, boardId: target };
});
