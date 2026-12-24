// Kommentare (mit @-Erwähnungen) und Verlauf einer Karte lesen.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { pool } from '../db';
import { err } from '../texts';
import { app, notify, bus } from '../app';
import { HISTORY_DAYS } from '../config';
import { COMMENT_MAX, pid, guard, Q, uuid, COMMENTS_PER_CARD, iso, inTx, ok, COMMENT, can, ARCHIVED } from '../core';
import { validMentions, tellComment } from '../history';

// ---------- Kommentare ----------
// Klartext mit Zeitstempel je Karte (Zeitleiste im Kartendialog). Schreiben ab Bearbeiter, bearbeiten nur die Person selbst, löschen sie oder die Projektleitung;
// Löschen ist weich (Rückgängig über restore), sweepTrash entfernt gelöschte nach einem Tag. Jede Änderung ruft notify (Zähler auf der Karte, ETag, Echtzeit).
const commentText = (v: string) => {
  const t = v.replace(/\r\n?/g, '\n').trim();
  return !t ? err('comment-empty') : t.length > COMMENT_MAX ? err('comment-too-long', { max: COMMENT_MAX }) : null;
};
// at = Zeitpunkt des Schreibens auf dem Gerät (offline in der Warteschlange): gilt nur, wenn er 2 Minuten bis 7 Tage zurückliegt; sonst die Zeit des Servers (eine falsch gehende Uhr verschiebt so nichts)
const commentAt = (at?: string) => { const t = at ? Date.parse(at) : NaN, age = Date.now() - t; return age > 120e3 && age <= 7 * 864e5 ? new Date(t) : new Date(); };
app.post('/api/cards/:id/comments', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id); if (!b) return;
  const p = z.object({ id: uuid.optional(), body: z.string().max(COMMENT_MAX * 2), at: iso.optional(), mentions: z.array(uuid).max(50).optional() }).parse(req.body);
  const msg = commentText(p.body); if (msg) return reply.code(400).send(msg);
  const cid = p.id ?? randomUUID(), body = p.body.replace(/\r\n?/g, '\n').trim();
  // dieselbe Id noch einmal (Warteschlange sendet nach einem Abbruch erneut): nichts tun; Kommentar, Beobachten und Meldungen in einer Transaktion
  const n = await inTx(async c => {
    const men = await validMentions(c, b, p.mentions);
    const r = await c.query(`INSERT INTO comments(id,card_id,user_id,body,created_at,mentions) SELECT $1,$2,$3,$4,$5,$6::uuid[]
      WHERE (SELECT count(*) FROM comments WHERE card_id=$2 AND deleted_at IS NULL) < ${COMMENTS_PER_CARD} ON CONFLICT (id) DO NOTHING`, [cid, id, req.uid, body, commentAt(p.at), men]);
    if (r.rowCount) await tellComment(c, req, id, cid, body, men, true);
    return r.rowCount;
  });
  if (!n) {
    // Kennung schon vergeben: nur bestätigen, wenn der Kommentar an dieser Karte steht (wie bei Karten und Listen); sonst 400, an der Grenze 409
    const at = p.id ? (await pool.query('SELECT card_id FROM comments WHERE id=$1', [p.id])).rows[0]?.card_id : undefined;
    if (at !== undefined && at !== id) return reply.code(400).send(err('invalid'));
    if (at === undefined) return reply.code(409).send(err('max-comments', { max: COMMENTS_PER_CARD }));
    reply.header('x-pinak-existed', '1'); // schon vorhanden: v1 unterscheidet so 201 und 200 atomar; die Antwort bleibt 204
  }
  notify(b); return ok(reply);
});
// Bearbeiten: nur neu hinzugekommene Erwähnungen melden (mentions fehlt = Erwähnungen unverändert)
app.patch('/api/comments/:id', async (req, reply) => {
  const id = pid(req), cm = (await pool.query(COMMENT, [id])).rows[0];
  if (!cm || cm.deleted_at || !(await can(cm.b, req, 1))) return reply.code(404).send(err('not-found'));
  if (cm.user_id !== req.uid || !(await can(cm.b, req, 2))) return reply.code(403).send(err('comment-own-only'));
  if (cm.arch) return reply.code(409).send(ARCHIVED);
  const p = z.object({ body: z.string().max(COMMENT_MAX * 2), mentions: z.array(uuid).max(50).optional() }).parse(req.body);
  const msg = commentText(p.body); if (msg) return reply.code(400).send(msg);
  const body = p.body.replace(/\r\n?/g, '\n').trim();
  await inTx(async c => {
    const old = (await c.query('SELECT card_id, mentions FROM comments WHERE id=$1 FOR UPDATE', [id])).rows[0];
    const men = p.mentions ? await validMentions(c, cm.b, p.mentions) : old.mentions as string[];
    await c.query(`UPDATE comments SET body=$2, mentions=$3::uuid[], edited_at=CASE WHEN body<>$2 THEN now() ELSE edited_at END WHERE id=$1`, [id, body, men]);
    const added = men.filter(u => !(old.mentions as string[]).includes(u));
    if (added.length) await tellComment(c, req, old.card_id, id, body, added, false);
  });
  notify(cm.b); return ok(reply);
});
// Löschen und Rückgängig: eigene Kommentare ab Bearbeiter, fremde nur die Projektleitung
const mayDropComment = async (cm: any, req: any) => (cm.user_id === req.uid && (await can(cm.b, req, 2))) || (await can(cm.b, req, 3));
app.delete('/api/comments/:id', async (req, reply) => {
  const id = pid(req), cm = (await pool.query(COMMENT, [id])).rows[0];
  if (!cm || cm.deleted_at || !(await can(cm.b, req, 1))) return reply.code(404).send(err('not-found'));
  if (!(await mayDropComment(cm, req))) return reply.code(403).send(err('comment-delete-lead-only'));
  if (cm.arch) return reply.code(409).send(ARCHIVED);
  await pool.query('UPDATE comments SET deleted_at=now() WHERE id=$1 AND deleted_at IS NULL', [id]);
  // ungelesene Meldungen dazu verschwinden (Rückgängig stellt sie nicht wieder her)
  // (Erwähnungen und einzelne Kommentarmeldungen weg; eine gebündelte zählt einen herunter und verliert den Auszug)
  const gone = await pool.query(`DELETE FROM notifications WHERE comment_id=$1 AND read_at IS NULL AND (kind='mention' OR count=1) RETURNING user_id::text`, [id]);
  const less = await pool.query(`UPDATE notifications SET count=count-1, data='{}' WHERE comment_id=$1 AND read_at IS NULL AND kind='comment' AND count>1 RETURNING user_id::text`, [id]);
  for (const r of [...gone.rows, ...less.rows]) bus.emit('u:' + r.user_id);
  notify(cm.b); return ok(reply);
});
app.post('/api/comments/:id/restore', async (req, reply) => {
  const id = pid(req), cm = (await pool.query(COMMENT, [id])).rows[0];
  if (!cm || !(await can(cm.b, req, 1))) return reply.code(404).send(err('not-found'));
  if (!(await mayDropComment(cm, req))) return reply.code(403).send(err('comment-restore-lead-only'));
  if (cm.arch) return reply.code(409).send(ARCHIVED);
  await pool.query('UPDATE comments SET deleted_at=NULL WHERE id=$1', [id]);
  notify(cm.b); return ok(reply);
});

// ---------- Verlauf je Karte ----------
// Lesen ab Betrachter (wie Kommentare), nur mit Sitzung (nicht in KEY_ROUTES, MCP ohne Verlauf). Höchstens HISTORY_MAX Einträge, die neuesten zuerst.
// since = Beginn der Aufzeichnung (ältere Änderungen fehlen), created = Karte angelegt (davor gibt es nichts)
const HISTORY_MAX = 500;
if (HISTORY_DAYS) app.get('/api/cards/:id/history', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.card, id, 1); if (!b) return;
  const rows = (await pool.query(`SELECT e.id::text, e.at, e.kind, e.cause, e.data, e.user_id "userId", COALESCE(u.name, 'Ehemalige Person') name, u.color, u.avatar_sha avatar, u.service_project IS NOT NULL service, k.name "keyName"
    FROM card_events e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN api_keys k ON k.id=e.key_id
    WHERE e.card_id=$1 AND e.at > now() - make_interval(days => $2::int) ORDER BY e.at DESC, e.id DESC LIMIT ${HISTORY_MAX + 1}`, [id, HISTORY_DAYS])).rows;
  const meta = (await pool.query(`SELECT (SELECT done_at FROM app_migrations WHERE name='card-events') since, created_at created FROM cards WHERE id=$1`, [id])).rows[0];
  return { days: HISTORY_DAYS, since: meta?.since ?? null, created: meta?.created ?? null, more: rows.length > HISTORY_MAX, events: rows.slice(0, HISTORY_MAX) };
});
