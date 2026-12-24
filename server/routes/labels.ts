// Labels und Label-Gruppen (Regel „nur ein Label“ unter withLabelLock).
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { pool } from '../db';
import { err } from '../texts';
import { app, notify } from '../app';
import { pid, can, LEAD_ONLY, color, uuid, guard, Q, ok, inTx, posNum } from '../core';
import { logCard } from '../history';

// ---------- Labels (anlegen, ändern, löschen: nur die Projektleitung; an Karten setzen: ab Bearbeiter) ----------
// Label-Gruppen: aus einer exklusiven Gruppe trägt eine Karte höchstens ein Label. Alle Änderungen, die das berühren (Label an Karte setzen,
// Gruppe exklusiv schalten, Label in eine Gruppe verschieben), laufen nacheinander unter der Sperre des Boards (FOR NO KEY UPDATE stört Anlegen von Listen/Karten nicht)
const withLabelLock = async <T>(boardId: string, fn: (c: PoolClient) => Promise<T>) => {
  const c = await pool.connect();
  try { await c.query('BEGIN'); await c.query('SELECT 1 FROM boards WHERE id=$1 FOR NO KEY UPDATE', [boardId]); const r = await fn(c); await c.query('COMMIT'); return r; }
  catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
};
// Karten mit mehreren Labels einer exklusiven Gruppe behalten das erste nach Reihenfolge (wie angezeigt)
const pruneGroup = (c: PoolClient, gid: string) => c.query(`DELETE FROM card_labels cl USING (SELECT x.card_id, x.label_id, row_number() OVER (PARTITION BY x.card_id ORDER BY l.pos NULLS LAST, l.name, l.id) n
  FROM card_labels x JOIN labels l ON l.id=x.label_id JOIN label_groups g ON g.id=l.group_id WHERE g.id=$1 AND g.exclusive) r WHERE r.n > 1 AND cl.card_id=r.card_id AND cl.label_id=r.label_id`, [gid]);
const groupOf = async (gid: string | null | undefined, board: string) => !gid || (await pool.query('SELECT 1 FROM label_groups WHERE id=$1 AND board_id=$2', [gid, board])).rowCount;
const WRONG_GROUP = err('group-other-board');
app.post('/api/boards/:id/labels', async (req, reply) => {
  const id = pid(req); if (!(await can(id, req, 1))) return reply.code(404).send(err('not-found'));
  if (!(await can(id, req, 3))) return reply.code(403).send(LEAD_ONLY);
  const p = z.object({ name: z.string().trim().max(50), color, groupId: uuid.nullable().optional() }).parse(req.body);
  if (!(await groupOf(p.groupId, id))) return reply.code(400).send(WRONG_GROUP);
  const r = await pool.query('INSERT INTO labels(board_id,name,color,pos,group_id) VALUES($1,$2,$3,(SELECT COALESCE(max(pos),0)+1024 FROM labels WHERE board_id=$1),$4) RETURNING id', [id, p.name, p.color, p.groupId ?? null]);
  notify(id); return r.rows[0];
});
app.patch('/api/labels/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.label, id, 1); if (!b) return;
  if (!(await can(b, req, 3))) return reply.code(403).send(LEAD_ONLY);
  const p = z.object({ name: z.string().trim().max(50).optional(), color: color.optional(), pos: posNum.optional(), groupId: uuid.nullable().optional() }).parse(req.body);
  if (!(await groupOf(p.groupId, b))) return reply.code(400).send(WRONG_GROUP);
  await withLabelLock(b, async c => {
    await c.query('UPDATE labels SET name=COALESCE($2,name), color=COALESCE($3,color), pos=COALESCE($4,pos) WHERE id=$1', [id, p.name ?? null, p.color ?? null, p.pos ?? null]);
    if (p.groupId === undefined) return;
    // in eine andere Gruppe: ans Ende, und in einer exklusiven Gruppe behalten Karten das erste Label
    const r = await c.query(`UPDATE labels SET group_id=$2::uuid, pos=CASE WHEN $3::float8 IS NULL THEN (SELECT COALESCE(max(pos),0)+1024 FROM labels WHERE board_id=$4) ELSE pos END WHERE id=$1 AND group_id IS DISTINCT FROM $2::uuid RETURNING id`, [id, p.groupId, p.pos ?? null, b]);
    if (r.rowCount && p.groupId) await pruneGroup(c, p.groupId);
  });
  notify(b); return ok(reply);
});
app.delete('/api/labels/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.label, id, 1); if (!b) return;
  if (!(await can(b, req, 3))) return reply.code(403).send(LEAD_ONLY);
  await pool.query('DELETE FROM labels WHERE id=$1', [id]); notify(b); return ok(reply);
});
app.post('/api/boards/:id/label-groups', async (req, reply) => {
  const id = pid(req); if (!(await can(id, req, 1))) return reply.code(404).send(err('not-found'));
  if (!(await can(id, req, 3))) return reply.code(403).send(LEAD_ONLY);
  const p = z.object({ name: z.string().trim().min(1).max(50), exclusive: z.boolean().optional() }).parse(req.body);
  const r = await withLabelLock(id, async c => {
    if ((await c.query('SELECT count(*)::int n FROM label_groups WHERE board_id=$1', [id])).rows[0].n >= 20) return null;
    return (await c.query('INSERT INTO label_groups(board_id,name,exclusive,pos) VALUES($1,$2,$3,(SELECT COALESCE(max(pos),0)+1024 FROM label_groups WHERE board_id=$1)) RETURNING id', [id, p.name, p.exclusive ?? false])).rows[0];
  });
  if (!r) return reply.code(409).send(err('max-groups', { max: 20 }));
  notify(id); return r;
});
app.patch('/api/label-groups/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.labelGroup, id, 1); if (!b) return;
  if (!(await can(b, req, 3))) return reply.code(403).send(LEAD_ONLY);
  const p = z.object({ name: z.string().trim().min(1).max(50).optional(), exclusive: z.boolean().optional(), pos: posNum.optional() }).parse(req.body);
  await withLabelLock(b, async c => {
    await c.query('UPDATE label_groups SET name=COALESCE($2,name), exclusive=COALESCE($3,exclusive), pos=COALESCE($4,pos) WHERE id=$1', [id, p.name ?? null, p.exclusive ?? null, p.pos ?? null]);
    if (p.exclusive) await pruneGroup(c, id);
  });
  notify(b); return ok(reply);
});
app.delete('/api/label-groups/:id', async (req, reply) => {
  const id = pid(req), b = await guard(req, reply, Q.labelGroup, id, 1); if (!b) return;
  if (!(await can(b, req, 3))) return reply.code(403).send(LEAD_ONLY);
  await pool.query('DELETE FROM label_groups WHERE id=$1', [id]); notify(b); return ok(reply); // Labels bleiben, ohne Gruppe (ON DELETE SET NULL)
});
app.put('/api/cards/:id/labels/:lid', async (req, reply) => {
  const id = pid(req), lid = uuid.parse((req.params as any).lid), b = await guard(req, reply, Q.card, id); if (!b) return;
  const done = await withLabelLock(b, async c => {
    const l = (await c.query('SELECT l.group_id g, COALESCE(g.exclusive, false) x, l.name, l.color FROM labels l LEFT JOIN label_groups g ON g.id=l.group_id WHERE l.id=$1 AND l.board_id=$2', [lid, b])).rows[0];
    if (!l) return false;
    if (l.x) { // exklusiv: ersetzt das bisherige Label der Gruppe
      const gone = (await c.query('DELETE FROM card_labels cl USING labels l WHERE l.id=cl.label_id AND cl.card_id=$1 AND l.group_id=$2 AND l.id<>$3 RETURNING l.id, l.name, l.color', [id, l.g, lid])).rows;
      for (const x of gone) await logCard(c, req, id, { kind: 'label', data: { id: x.id, name: x.name, color: x.color, from: true, to: false } });
    }
    if ((await c.query('INSERT INTO card_labels(card_id,label_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [id, lid])).rowCount) await logCard(c, req, id, { kind: 'label', data: { id: lid, name: l.name, color: l.color, from: false, to: true } });
    return true;
  });
  if (!done) return reply.code(400).send(err('label-other-board'));
  notify(b); return ok(reply);
});
app.delete('/api/cards/:id/labels/:lid', async (req, reply) => {
  const id = pid(req), lid = uuid.parse((req.params as any).lid), b = await guard(req, reply, Q.card, id); if (!b) return;
  await inTx(async c => {
    const x = (await c.query('DELETE FROM card_labels cl USING labels l WHERE l.id=cl.label_id AND cl.card_id=$1 AND cl.label_id=$2 RETURNING l.name, l.color', [id, lid])).rows[0];
    if (x) await logCard(c, req, id, { kind: 'label', data: { id: lid, name: x.name, color: x.color, from: true, to: false } });
  });
  notify(b); return ok(reply);
});
