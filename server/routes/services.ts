// Dienstkonten („Anbindungen“): von der Projektleitung angelegt, gehören zu genau einem Projekt, stehen wie Personen in Boards
// (Rechte über board_level, höchstens Bearbeiter), höchstens ein Schlüssel. Keine Anmeldung, keine Prüfung beim Anmeldedienst: es gelten nur Ablauf und Widerruf.
// Nur mit Sitzung und nur die wirksame Projektleitung (nicht in KEY_ROUTES); nur mit eingeschalteter Schnittstelle v1, denn ihre Schlüssel gelten nur dort.
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { pool } from '../db';
import { err } from '../texts';
import { app, bus, notify } from '../app';
import { API_V1, NOTIFY, hash } from '../config';
import { pid, uuid, projectCtx, LEAD_ONLY, lockProject, dropLeftovers, ok, COLOR_SQL } from '../core';

export const MAX_SERVICES = 10;
const name = z.string().trim().min(1).max(60);
const boardsIn = z.array(z.object({ boardId: uuid, role: z.enum(['viewer', 'editor']) })).max(100);
const OFF = err('services-off');
// Dienstkonto samt Projekt; nur für die wirksame Projektleitung des Projekts (sonst 404 bzw. 403, wie bei Projekten)
const svcOf = async (req: any, reply: any, id: string) => {
  const s = (await pool.query('SELECT id, name, service_project p FROM users WHERE id=$1 AND service_project IS NOT NULL AND service_removed_at IS NULL', [id])).rows[0];
  const ctx = s && await projectCtx(s.p, req.uid);
  if (!s || !ctx?.exists || !ctx.inside) { reply.code(404).send(err('not-found')); return null; }
  if (!ctx.lead) { reply.code(403).send(LEAD_ONLY); return null; }
  return s as { id: string; name: string; p: string };
};
const leadOf = async (req: any, reply: any, projectId: string) => {
  const ctx = await projectCtx(projectId, req.uid);
  if (!ctx.exists || !ctx.inside) { reply.code(404).send(err('not-found')); return false; }
  if (!ctx.lead) { reply.code(403).send(LEAD_ONLY); return false; }
  return true;
};
const nameTaken = async (c: { query: typeof pool.query }, projectId: string, n: string, except?: string) =>
  !!(await c.query('SELECT 1 FROM users WHERE service_project=$1 AND service_removed_at IS NULL AND lower(name)=lower($2) AND id IS DISTINCT FROM $3::uuid', [projectId, n, except ?? null])).rowCount;
// Boards eines Dienstkontos auf genau diese setzen (nur Boards des Projekts); gibt die betroffenen Boards zurück
async function setBoards(c: any, sid: string, projectId: string, want: z.infer<typeof boardsIn>) {
  const ok = new Set((await c.query('SELECT id FROM boards WHERE project_id=$1 AND id = ANY($2::uuid[])', [projectId, want.map(b => b.boardId)])).rows.map((r: any) => r.id));
  const list = want.filter(b => ok.has(b.boardId));
  const before = (await c.query('SELECT m.board_id, m.role FROM members m JOIN boards b ON b.id=m.board_id WHERE m.user_id=$1 AND b.project_id=$2', [sid, projectId])).rows as { board_id: string; role: string }[];
  const gone = before.filter(m => !list.some(b => b.boardId === m.board_id)).map(m => m.board_id);
  if (gone.length) { await c.query('DELETE FROM members WHERE user_id=$1 AND board_id = ANY($2::uuid[])', [sid, gone]); await dropLeftovers(c, sid, gone); }
  for (const b of list) await c.query('INSERT INTO members(board_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT (board_id,user_id) DO UPDATE SET role=EXCLUDED.role', [b.boardId, sid, b.role]);
  const changed = new Set([...gone, ...list.filter(b => before.find(m => m.board_id === b.boardId)?.role !== b.role).map(b => b.boardId)]);
  return [...changed];
}

// Liste für den Reiter „Anbindungen“: Boards mit Rolle, Schlüssel (der jüngste nicht widerrufene) mit Ablauf und letzter Nutzung
app.get('/api/projects/:id/services', async (req, reply) => {
  const id = pid(req); if (!(await leadOf(req, reply, id))) return;
  const items = (await pool.query(`SELECT u.id, u.name, u.color, u.created_at "createdAt", cu.name "createdBy",
      COALESCE((SELECT json_agg(json_build_object('id', b.id, 'name', b.name, 'role', m.role) ORDER BY b.created_at, b.id) FROM members m JOIN boards b ON b.id=m.board_id WHERE m.user_id=u.id AND b.project_id=$1), '[]') boards,
      (SELECT json_build_object('id', k.id, 'prefix', k.prefix, 'expiresAt', k.expires_at, 'canDelete', k.can_delete, 'lastUsedAt', k.last_used_at, 'createdAt', k.created_at, 'expired', k.expires_at IS NOT NULL AND k.expires_at <= now())
        FROM api_keys k WHERE k.user_id=u.id AND k.revoked_at IS NULL ORDER BY k.created_at DESC LIMIT 1) key
    FROM users u LEFT JOIN users cu ON cu.id=u.service_by WHERE u.service_project=$1 AND u.service_removed_at IS NULL ORDER BY lower(u.name), u.id`, [id])).rows;
  return { enabled: API_V1, max: MAX_SERVICES, items };
});
app.post('/api/projects/:id/services', async (req, reply) => {
  const id = pid(req); if (!(await leadOf(req, reply, id))) return;
  if (!API_V1) return reply.code(409).send(OFF);
  const p = z.object({ name, boards: boardsIn.default([]) }).parse(req.body);
  const r = await lockProject(id, async c => {
    if ((await c.query('SELECT count(*)::int n FROM users WHERE service_project=$1 AND service_removed_at IS NULL', [id])).rows[0].n >= MAX_SERVICES) return { code: 400, body: err('max-services', { max: MAX_SERVICES }) };
    if (await nameTaken(c, id, p.name)) return { code: 409, body: err('service-name-taken') };
    const sid = randomUUID();
    await c.query(`INSERT INTO users(id, sub, name, color, service_project, service_by) VALUES($1, $2, $3, ${COLOR_SQL}, $4, $5)`, [sid, 'pinak-service:' + sid, p.name, id, req.uid]);
    return { code: 200, sid, boards: await setBoards(c, sid, id, p.boards) };
  });
  if (r.code !== 200) return reply.code(r.code).send(r.body);
  req.log.info({ service: r.sid, project: id, by: req.uid }, 'Anbindung angelegt');
  for (const b of r.boards!) notify(b, true);
  return { id: r.sid };
});
app.patch('/api/services/:id', async (req, reply) => {
  const s = await svcOf(req, reply, pid(req)); if (!s) return;
  const p = z.object({ name: name.optional(), boards: boardsIn.optional() }).parse(req.body);
  const r = await lockProject(s.p, async c => {
    if (p.name !== undefined && await nameTaken(c, s.p, p.name, s.id)) return { code: 409, body: err('service-name-taken') };
    if (p.name !== undefined) await c.query('UPDATE users SET name=$2 WHERE id=$1', [s.id, p.name]);
    return { code: 204, boards: p.boards ? await setBoards(c, s.id, s.p, p.boards) : [] };
  });
  if (r.code !== 204) return reply.code(r.code).send(r.body);
  const all = p.name !== undefined ? (await pool.query('SELECT board_id FROM members WHERE user_id=$1', [s.id])).rows.map(x => x.board_id as string) : [];
  for (const b of new Set([...r.boards!, ...all])) notify(b, true);
  return ok(reply);
});
// Schlüssel erzeugen: ersetzt den bisherigen sofort (D6: genau einer je Dienstkonto); erscheint nur in dieser Antwort
app.post('/api/services/:id/key', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
  const s = await svcOf(req, reply, pid(req)); if (!s) return;
  if (!API_V1) return reply.code(409).send(OFF);
  const p = z.object({ days: z.number().int().min(1).max(365).nullable().default(365), canDelete: z.boolean().default(false) }).parse(req.body ?? {}); // days null = unbegrenzt (D7)
  const key = 'pk_' + randomBytes(32).toString('base64url');
  const k = await lockProject(s.p, async c => {
    await c.query('UPDATE api_keys SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [s.id]);
    return (await c.query(`INSERT INTO api_keys(user_id,name,key_hash,prefix,project_id,can_delete,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+make_interval(days => $7::int))
      RETURNING id, prefix, expires_at "expiresAt", can_delete "canDelete"`, [s.id, s.name, hash(key), key.slice(0, 7), s.p, p.canDelete, p.days])).rows[0];
  });
  req.log.info({ service: s.id, key: k.id, by: req.uid, days: p.days, canDelete: p.canDelete }, 'Schlüssel einer Anbindung erzeugt');
  return { ...k, key };
});
app.delete('/api/services/:id/key', async (req, reply) => {
  const s = await svcOf(req, reply, pid(req)); if (!s) return;
  const n = (await pool.query('UPDATE api_keys SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [s.id])).rowCount;
  if (!n) return reply.code(404).send(err('not-found'));
  req.log.info({ service: s.id, by: req.uid }, 'Schlüssel einer Anbindung widerrufen');
  return ok(reply);
});
// Entfernen (D13): Schlüssel widerrufen, aus allen Boards nehmen; der Eintrag bleibt, damit Verlauf und Kommentare den Namen behalten
app.delete('/api/services/:id', async (req, reply) => {
  const s = await svcOf(req, reply, pid(req)); if (!s) return;
  const bs = await lockProject(s.p, async c => {
    await c.query('UPDATE api_keys SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [s.id]);
    const bs = (await c.query('DELETE FROM members WHERE user_id=$1 RETURNING board_id', [s.id])).rows.map(r => r.board_id as string);
    await dropLeftovers(c, s.id, bs);
    await c.query('UPDATE users SET service_removed_at=now() WHERE id=$1', [s.id]);
    return bs;
  });
  req.log.info({ service: s.id, by: req.uid }, 'Anbindung entfernt');
  for (const b of bs) notify(b, true);
  return ok(reply);
});

// Warnung vor dem Ablauf (D8): 14 und 3 Tage vorher je eine Benachrichtigung an alle wirksamen Leitungen des Projekts (Inbox, kein Push); stündlich, je Schwelle einmal (api_keys.warned)
export const sweepServiceKeys = async () => {
  if (!NOTIFY || !API_V1) return;
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const due = (await c.query(`SELECT k.id, k.expires_at, u.id sid, u.name, p.id pid, p.name pname, CASE WHEN k.expires_at <= now() + interval '3 days' THEN 3 ELSE 14 END t
      FROM api_keys k JOIN users u ON u.id=k.user_id AND u.service_project IS NOT NULL AND u.service_removed_at IS NULL JOIN projects p ON p.id=u.service_project
      WHERE k.revoked_at IS NULL AND k.expires_at > now() AND k.expires_at <= now() + interval '14 days'
        AND (k.warned IS NULL OR k.warned > CASE WHEN k.expires_at <= now() + interval '3 days' THEN 3 ELSE 14 END) FOR UPDATE OF k SKIP LOCKED`)).rows;
    const told = new Set<string>();
    for (const k of due) {
      const leads = (await c.query("SELECT pm.user_id::text u FROM project_members pm JOIN users lu ON lu.id=pm.user_id WHERE pm.project_id=$1 AND pm.role='lead' AND lu.can_lead", [k.pid])).rows.map(r => r.u as string);
      for (const u of leads) { await c.query(`INSERT INTO notifications(user_id,kind,data) VALUES($1,'service_key',$2::jsonb)`, [u, JSON.stringify({ service: k.name, serviceId: k.sid, project: k.pname, projectId: k.pid, expiresAt: k.expires_at })]); told.add(u); }
      await c.query('UPDATE api_keys SET warned=$2 WHERE id=$1', [k.id, k.t]);
    }
    await c.query('COMMIT');
    for (const u of told) bus.emit('u:' + u);
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); app.log.warn(e, 'Warnung vor dem Ablauf von Schlüsseln der Anbindungen fehlgeschlagen'); } finally { c.release(); }
};
