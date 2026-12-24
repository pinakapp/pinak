// Projekte: anlegen, ändern, löschen, Leitung ernennen und entziehen, Personen entfernen.
import { z } from 'zod';
import { pool } from '../db';
import { err } from '../texts';
import { app, notify } from '../app';
import { MIN_FREE, QUOTA } from '../config';
import { diskFree, projectName, MAX_PROJECTS, pid, projectAccess, LEAD_ONLY, boardsOfProject, ok, type PCtx, activeLeads, likeQ, userRef, findUser, AMBIGUOUS, UNKNOWN, lockProject, uuid, dropLeftovers, isService, SERVICE_MANAGED, lockFor } from '../core';

app.get('/api/projects', async req => {
  const rows = (await pool.query(
  `SELECT p.id, p.name, p.time_tracking "timeTracking", (pm.user_id IS NOT NULL AND u.can_lead) lead, CASE WHEN pm.user_id IS NOT NULL THEN 'lead' WHEN ib.x THEN 'member' END "myRole",
          (SELECT count(*)::int FROM project_people x JOIN users xu ON xu.id=x.user_id WHERE x.project_id=p.id AND xu.service_project IS NULL) "memberCount",
          (SELECT count(*)::int FROM boards b WHERE b.project_id=p.id) "boardCount",
          COALESCE((SELECT array_agg(lu.name ORDER BY lower(lu.name)) FROM project_members x JOIN users lu ON lu.id=x.user_id WHERE x.project_id=p.id AND x.role='lead' AND lu.can_lead), '{}') leads,
          CASE WHEN (pm.user_id IS NOT NULL AND u.can_lead) OR u.is_admin THEN (SELECT COALESCE(sum(a.size),0)::bigint FROM attachments a JOIN cards c ON c.id=a.card_id JOIN lists l ON l.id=c.list_id JOIN boards b ON b.id=l.board_id WHERE b.project_id=p.id)
            + (SELECT COALESCE(sum(g.size),0)::bigint FROM backgrounds g JOIN boards b ON b.id=g.board_id WHERE b.project_id=p.id) END used
   FROM projects p JOIN users u ON u.id=$1 LEFT JOIN project_members pm ON pm.project_id=p.id AND pm.user_id=u.id AND pm.role='lead'
   CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM members m JOIN boards b ON b.id=m.board_id WHERE b.project_id=p.id AND m.user_id=u.id) x) ib
   WHERE pm.user_id IS NOT NULL OR ib.x OR u.is_admin ORDER BY lower(p.name), p.id`, [req.uid])).rows;
  const disk = rows.some(p => p.used !== null) ? Math.max(0, (await diskFree()) - MIN_FREE) : Infinity;
  return rows.map(({ used, ...p }) => ({ ...p, orphaned: !p.leads.length, canCreateBoards: !!p.lead, ...(used !== null && { storage: storageOf(Number(used), disk) }) }));
});
// Speicher eines Projekts für die Übersicht (nur Projektleitung und Administratoren): frei = der kleinere Wert aus Rest des Kontingents und Platz auf dem Server (abzüglich UPLOAD_MIN_FREE_MB);
// diskLow = der Server begrenzt stärker als das Kontingent (ohne Kontingent: weniger als 1 GB frei); free null = unbekannt bzw. unbegrenzt
function storageOf(used: number, disk: number) {
  const rest = QUOTA ? Math.max(0, QUOTA - used) : Infinity, free = Math.min(rest, disk);
  return { used, quota: QUOTA, free: Number.isFinite(free) ? free : null, diskLow: QUOTA ? disk < rest : disk < 1024 ** 3 };
}

// Projekt anlegen: wer in der Gruppe der Projektleiter ist; die Person leitet es danach
app.post('/api/projects', async (req, reply) => {
  const { name } = z.object({ name: projectName }).parse(req.body);
  const me = (await pool.query('SELECT can_lead FROM users WHERE id=$1', [req.uid])).rows[0];
  if (!me?.can_lead) return reply.code(403).send(err('projects-lead-group'));
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await lockFor(c, 'projects', req.uid); // zählen und anlegen nacheinander
    if ((await c.query("SELECT count(*)::int n FROM project_members WHERE user_id=$1 AND role='lead'", [req.uid])).rows[0].n >= MAX_PROJECTS) { await c.query('ROLLBACK'); return reply.code(400).send(err('max-projects', { max: MAX_PROJECTS })); }
    const p = (await c.query('INSERT INTO projects(name) VALUES($1) RETURNING id, name', [name])).rows[0];
    await c.query("INSERT INTO project_members(project_id,user_id,role) VALUES($1,$2,'lead')", [p.id, req.uid]);
    await c.query('COMMIT'); return p;
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
});

app.get('/api/projects/:id', async (req, reply) => {
  const id = pid(req), ctx = await projectAccess(req, reply, id); if (!ctx) return;
  const p = (await pool.query('SELECT id, name, time_tracking "timeTracking", report_people "reportPeople" FROM projects WHERE id=$1', [id])).rows[0];
  // laufende Timer im Projekt (für die Rückfrage beim Ausschalten der Zeiterfassung), nur für die Projektleitung
  const runningTimers = ctx.lead ? (await pool.query('SELECT count(*)::int n FROM time_entries t JOIN cards c ON c.id=t.card_id JOIN lists l ON l.id=c.list_id JOIN boards b ON b.id=l.board_id WHERE b.project_id=$1 AND t.ended_at IS NULL', [id])).rows[0].n : 0;
  const all = ctx.lead || ctx.admin;
  // E-Mail-Adressen der Leitungen nur für Projektleitung und Administratoren, wie die Personen des Projekts
  const leads = (await pool.query(`SELECT u.id "userId", u.name, CASE WHEN $2 THEN u.email END email, u.color, u.avatar_sha avatar, u.can_lead active FROM project_members pm JOIN users u ON u.id=pm.user_id WHERE pm.project_id=$1 AND pm.role='lead' ORDER BY u.can_lead DESC, lower(u.name), u.id`, [id, all])).rows;
  // Personen (wer in welchem Board ist) sehen nur Projektleitung und Administratoren; alle anderen sehen nur die Leitungen und ihre eigenen Boards
  const people = all ? (await pool.query(`SELECT u.id "userId", u.name, u.email, u.color, u.avatar_sha avatar, json_agg(json_build_object('id', b.id, 'name', b.name, 'role', m.role) ORDER BY b.created_at, b.id) boards
    FROM members m JOIN boards b ON b.id=m.board_id JOIN users u ON u.id=m.user_id WHERE b.project_id=$1 AND u.service_project IS NULL GROUP BY u.id ORDER BY lower(u.name), u.id`, [id])).rows : [];
  const boardsOf = (await pool.query(`SELECT b.id, b.name, b.icon, b.icon_bg "iconBg", b.bg FROM boards b WHERE b.project_id=$1 AND ($3::boolean OR board_level(b.id, $2) > 0) ORDER BY b.created_at`, [id, req.uid, all])).rows;
  const mine = leads.find(l => l.userId === req.uid);
  // Größe der Dateien für den Export (Anhänge und Hintergrundbild der Boards), nur für die Projektleitung
  const exportBytes = ctx.lead ? Number((await pool.query(`SELECT (SELECT COALESCE(sum(a.size),0) FROM attachments a JOIN cards c ON c.id=a.card_id JOIN lists l ON l.id=c.list_id JOIN boards b ON b.id=l.board_id
    WHERE b.project_id=$1 AND c.deleted_at IS NULL AND l.deleted_at IS NULL) + (SELECT COALESCE(sum(g.size),0) FROM backgrounds g JOIN boards b ON b.id=g.board_id WHERE b.project_id=$1 AND g.user_id IS NULL) n`, [id])).rows[0].n) : null;
  return { ...p, myRole: mine ? 'lead' : ctx.inBoard ? 'member' : null, lead: ctx.lead, admin: ctx.admin, orphaned: !leads.some(l => l.active), canCreateBoards: ctx.lead, leads, people, boards: boardsOf, runningTimers, exportBytes };
});

// Umbenennen, Zeiterfassung ein/aus und Löschen (nur ohne Boards): nur die Projektleitung.
// Ausschalten beendet laufende Timer des Projekts in derselben Transaktion (die Projektzeile ist dabei gesperrt, siehe timer/start); Zeiten bleiben gespeichert
app.patch('/api/projects/:id', async (req, reply) => {
  const id = pid(req), ctx = await projectAccess(req, reply, id); if (!ctx) return;
  if (!ctx.lead) return reply.code(403).send(LEAD_ONLY);
  const p = z.object({ name: projectName.optional(), timeTracking: z.boolean().optional(), reportPeople: z.boolean().optional() }).refine(v => v.name !== undefined || v.timeTracking !== undefined || v.reportPeople !== undefined, 'nichts zu ändern').parse(req.body);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query('UPDATE projects SET name=COALESCE($2, name), time_tracking=COALESCE($3, time_tracking), report_people=COALESCE($4, report_people) WHERE id=$1', [id, p.name ?? null, p.timeTracking ?? null, p.reportPeople ?? null]);
    if (p.timeTracking === false) await c.query('UPDATE time_entries t SET ended_at=now() FROM cards c JOIN lists l ON l.id=c.list_id JOIN boards b ON b.id=l.board_id WHERE c.id=t.card_id AND b.project_id=$1 AND t.ended_at IS NULL', [id]);
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  for (const b of await boardsOfProject(id)) notify(b, p.name !== undefined);
  return ok(reply);
});
app.delete('/api/projects/:id', async (req, reply) => {
  const id = pid(req), ctx = await projectAccess(req, reply, id); if (!ctx) return;
  if (!ctx.lead) return reply.code(403).send(LEAD_ONLY);
  if ((await pool.query('SELECT count(*)::int n FROM boards WHERE project_id=$1', [id])).rows[0].n > 0) return reply.code(409).send(err('project-has-boards'));
  await pool.query('DELETE FROM projects WHERE id=$1', [id]); return ok(reply);
});

// Leitungen: ernennen darf die Projektleitung, ein Administrator nur, solange das Projekt verwaist ist (keine wirksame Leitung). Leiten kann nur, wer in der Gruppe der Projektleiter ist.
const mayAppoint = (ctx: PCtx, orphaned: boolean) => ctx.lead || (ctx.admin && orphaned);
app.get('/api/projects/:id/lead-suggestions', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req, reply) => {
  const id = pid(req), ctx = await projectAccess(req, reply, id); if (!ctx) return;
  if (!mayAppoint(ctx, !(await activeLeads(id)).length)) return reply.code(403).send(LEAD_ONLY);
  const q = likeQ(req);
  return (await pool.query(
    `SELECT u.id, u.name, u.email, u.color, u.avatar_sha avatar FROM users u
     WHERE u.can_lead AND NOT EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id=$1 AND pm.user_id=u.id AND pm.role='lead')
       AND ($2::text = '' OR u.name ILIKE ('%' || $2::text || '%') ESCAPE '\\' OR u.email ILIKE ('%' || $2::text || '%') ESCAPE '\\')
     ORDER BY (u.name ILIKE ($2::text || '%') ESCAPE '\\') DESC, lower(u.name), u.id LIMIT 8`, [id, q])).rows;
});
app.post('/api/projects/:id/leads', async (req, reply) => {
  const id = pid(req), ctx = await projectAccess(req, reply, id); if (!ctx) return;
  const DENIED = err('appoint-lead-only');
  if (!mayAppoint(ctx, !(await activeLeads(id)).length)) return reply.code(403).send(DENIED);
  const v = userRef.refine(x => x.email || x.userId, 'email oder userId').parse(req.body);
  const found = await findUser(v);
  if (found.length > 1) return reply.code(409).send(AMBIGUOUS);
  if (!found[0]) return reply.code(404).send(UNKNOWN);
  if (!found[0].can_lead) return reply.code(409).send(err('not-lead-group'));
  const res = await lockProject(id, async c => {
    if (!mayAppoint(ctx, !(await activeLeads(id, c)).length)) return 403;
    await c.query("INSERT INTO project_members(project_id,user_id,role) VALUES($1,$2,'lead') ON CONFLICT (project_id,user_id) DO UPDATE SET role='lead'", [id, found[0].id]);
    return 204;
  });
  if (res === 403) return reply.code(403).send(DENIED); // in der Zwischenzeit hat jemand anderes das Projekt gerettet
  for (const b of await boardsOfProject(id)) notify(b, true);
  return ok(reply);
});
// Leitung abgeben oder entziehen: die Projektleitung, und jede Leitung für sich selbst. Die letzte wirksame Leitung bleibt (ruhende zählen nicht und lassen sich immer entfernen).
app.delete('/api/projects/:id/leads/:uid', async (req, reply) => {
  const id = pid(req), uid = uuid.parse((req.params as any).uid), ctx = await projectAccess(req, reply, id); if (!ctx) return;
  if (uid !== req.uid && !ctx.lead) return reply.code(403).send(LEAD_ONLY);
  const res = await lockProject(id, async c => {
    const cur = (await c.query("SELECT u.can_lead FROM project_members pm JOIN users u ON u.id=pm.user_id WHERE pm.project_id=$1 AND pm.user_id=$2 AND pm.role='lead'", [id, uid])).rows[0];
    if (!cur) return { code: 404, body: err('not-found') };
    if (cur.can_lead && (await activeLeads(id, c)).length < 2) return { code: 400, body: err('last-lead') };
    await c.query('DELETE FROM project_members WHERE project_id=$1 AND user_id=$2', [id, uid]);
    const bs = (await c.query('SELECT id FROM boards WHERE project_id=$1', [id])).rows.map(r => r.id as string);
    await dropLeftovers(c, uid, bs);
    return { code: 204, bs };
  });
  if (res.code !== 204) return reply.code(res.code).send('body' in res ? res.body : undefined);
  for (const b of res.bs ?? []) notify(b, true);
  return ok(reply);
});

// Aus dem Projekt nehmen = aus allen seinen Boards (Karten und Zeiten bleiben, Zuordnungen und laufende Timer enden). Die Projektleitung, und jede Person für sich selbst.
app.delete('/api/projects/:id/people/:uid', async (req, reply) => {
  const id = pid(req), uid = uuid.parse((req.params as any).uid), ctx = await projectAccess(req, reply, id); if (!ctx) return;
  if (uid !== req.uid && !ctx.lead) return reply.code(403).send(LEAD_ONLY);
  if (await isService(uid)) return reply.code(400).send(SERVICE_MANAGED);
  const gone = await lockProject(id, async c => {
    const bs = (await c.query('DELETE FROM members m USING boards b WHERE m.board_id=b.id AND b.project_id=$1 AND m.user_id=$2 RETURNING b.id', [id, uid])).rows.map(r => r.id as string);
    await dropLeftovers(c, uid, bs);
    return bs;
  });
  if (!gone.length) return reply.code(404).send(err('not-found'));
  for (const b of gone) notify(b, true);
  return ok(reply);
});
